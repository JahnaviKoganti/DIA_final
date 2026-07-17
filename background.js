importScripts('config.js');
const GEMINI_MODEL     = "gemini-2.5-flash";   // switched to 2.0 — less overloaded
const GEMINI_URL       = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`;

const OPENROUTER_URL     = "https://openrouter.ai/api/v1/chat/completions";
const OPENROUTER_MODEL   = "nvidia/nemotron-nano-12b-v2-vl:free";

const VISION_PROMPT = (
  "You are a Vision Analysis Agent. Look at this website screenshot. " +
  "Identify the TOP 10 most important UI elements only: main buttons, search bars, navigation links, login fields. " +
  "For EACH element estimate its CENTER position as a percentage from 0 to 100. " +
  "x=0 is the LEFT edge of the image, x=100 is the RIGHT edge. " +
  "y=0 is the TOP edge of the image, y=100 is the BOTTOM edge. " +
  "x and y are the CENTER point of the element. " +
  "w is the element width as % of total image width. h is element height as % of total image height. " +
  "Be as precise as possible. A navbar item near the top should have y between 2 and 8. " +
  "A search bar in the middle of the page should have y around 50. " +
  "IMPORTANT: x and y MUST be between 0 and 100. Keep labels short under 20 characters. " +
  "Return ONLY a raw valid JSON object, absolutely no markdown, no backticks, no extra text: " +
  '{"pageTitle":"page description","elements":[{"type":"button","label":"Sign In","x":85,"y":5,"w":8,"h":4}],"summary":"one sentence"}'
);

const INSTRUCTION_PROMPT = (
  "You are a Plain English Instruction Agent helping elderly or low-literacy users understand websites. " +
  "You will receive a JSON description of a webpage. Write friendly simple numbered steps a grandparent could follow. " +
  "Use simple words only. No jargon. Refer to buttons by label or colour. " +
  "Number steps clearly like: 1. Do this. 2. Then do that. Be warm and reassuring. Maximum 8 steps. " +
  "End with one short reassurance sentence on its own line. Return plain text only, no JSON, no markdown."
);

const SECURITY_PROMPT = (
  "You are a Security and Dark Pattern Detection Agent protecting vulnerable users from scams. " +
  "Analyse the webpage JSON for threats. " +
  "Return ONLY raw valid JSON, no markdown, no backticks: " +
  '{"riskLevel":"safe|low|medium|high",' +
  '"flags":[{"type":"scam|dark_pattern|warning","description":"plain English description"}],' +
  '"trustSignals":["positive trust indicators"],' +
  '"verdict":"one plain English sentence about whether this page is safe"}'
);

// ── MESSAGE LISTENER ──────────────────────────────────────────
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

  if (message.action === "take_screenshot") {
    chrome.tabs.captureVisibleTab(null, { format: "png", quality: 100 }, (dataUrl) => {
      if (chrome.runtime.lastError) {
        sendResponse({ error: chrome.runtime.lastError.message });
      } else {
        sendResponse({ screenshot: dataUrl });
      }
    });
    return true;
  }

  if (message.action === "run_analysis") {
    runFullAnalysis(message.screenshot)
      .then(result => sendResponse({ success: true, ...result }))
      .catch(err   => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.action === "inject_content") {
    ensureContentScript(message.tabId)
      .then(() => sendResponse({ success: true }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

});

// ── INJECT CONTENT SCRIPT IF NOT ALREADY THERE ───────────────
async function ensureContentScript(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { action: "ping" });
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    await chrome.scripting.insertCSS({ target: { tabId }, files: ["content.css"] });
  }
}

// ── FULL ANALYSIS PIPELINE ────────────────────────────────────
async function runFullAnalysis(screenshotDataUrl) {
  const base64Image = screenshotDataUrl.split(",")[1];
  const visionRaw   = await callWithImage(VISION_PROMPT, base64Image);
  const instructRaw = await callTextOnly(
    INSTRUCTION_PROMPT,
    "Here is the page analysis:\n\n" + visionRaw + "\n\nWrite simple step-by-step instructions."
  );
  const securityRaw = await callTextOnly(
    SECURITY_PROMPT,
    "Here is the page analysis:\n\n" + visionRaw + "\n\nCheck for scams and dark patterns."
  );
  return { vision: visionRaw, instruction: instructRaw, security: securityRaw };
}

// ── SMART CALLER: tries Gemini first, falls back to OpenRouter ─
async function callWithImage(prompt, base64Image) {
  try {
    console.log("Trying Gemini for vision...");
    return await callGeminiWithImage(prompt, base64Image);
  } catch (err) {
    console.warn("Gemini failed, switching to OpenRouter:", err.message);
    return await callOpenRouterWithImage(prompt, base64Image);
  }
}

async function callTextOnly(systemPrompt, userText) {
  try {
    console.log("Trying Gemini for text...");
    return await callGeminiText(systemPrompt, userText);
  } catch (err) {
    console.warn("Gemini failed, switching to OpenRouter:", err.message);
    return await callOpenRouterText(systemPrompt, userText);
  }
}

// ── GEMINI WITH IMAGE ─────────────────────────────────────────
async function callGeminiWithImage(prompt, base64Image) {
  const body = {
    contents: [{
      role: "user",
      parts: [
        { text: prompt },
        { inline_data: { mime_type: "image/png", data: base64Image } }
      ]
    }],
    generationConfig: { temperature: 0.2, maxOutputTokens: 4000 }
  };

  const res = await fetch(GEMINI_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Gemini error ${res.status}`);
  }

  const data = await res.json();
  let text = data.candidates?.[0]?.content?.parts?.[0]?.text || "";
  return cleanJson(text);
}

// ── GEMINI TEXT ONLY ──────────────────────────────────────────
async function callGeminiText(systemPrompt, userText) {
  const body = {
    contents: [{
      role: "user",
      parts: [{ text: systemPrompt + "\n\n" + userText }]
    }],
    generationConfig: { temperature: 0.4, maxOutputTokens: 1000 }
  };

  const res = await fetch(GEMINI_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Gemini error ${res.status}`);
  }

  const data = await res.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text || "";
}

// ── OPENROUTER WITH IMAGE (fallback) ─────────────────────────
async function callOpenRouterWithImage(prompt, base64Image) {
  const body = {
    model: OPENROUTER_MODEL,
    messages: [{
      role: "user",
      content: [
        { type: "text", text: prompt },
        { type: "image_url", image_url: { url: `data:image/png;base64,${base64Image}` } }
      ]
    }],
    max_tokens: 4000,
    temperature: 0.2
  };

  const res = await fetch(OPENROUTER_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${OPENROUTER_API_KEY}`,
      "HTTP-Referer": "chrome-extension://digital-inclusion-assistant",
      "X-Title": "Digital Inclusion Assistant"
    },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `OpenRouter error ${res.status}`);
  }

  const data = await res.json();
  let text = data.choices?.[0]?.message?.content || "";
  return cleanJson(text);
}

// ── OPENROUTER TEXT ONLY (fallback) ──────────────────────────
async function callOpenRouterText(systemPrompt, userText) {
  const body = {
    model: OPENROUTER_MODEL,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user",   content: userText }
    ],
    max_tokens: 1000,
    temperature: 0.4
  };

  const res = await fetch(OPENROUTER_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${OPENROUTER_API_KEY}`,
      "HTTP-Referer": "chrome-extension://digital-inclusion-assistant",
      "X-Title": "Digital Inclusion Assistant"
    },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `OpenRouter error ${res.status}`);
  }

  const data = await res.json();
  return data.choices?.[0]?.message?.content || "";
}

// ── SHARED HELPER ─────────────────────────────────────────────
function cleanJson(text) {
  text = text.trim();
  text = text.replace(/^```json\s*/i, "");
  text = text.replace(/^```\s*/i, "");
  text = text.replace(/\s*```$/i, "");
  text = text.trim();
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (jsonMatch) text = jsonMatch[0];
  return text;
}
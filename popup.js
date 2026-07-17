let currentResults  = null;
let overlayActive   = false;
let isSpeaking      = false;

const analyseBtn      = document.getElementById("analyseBtn");
const screenshotThumb = document.getElementById("screenshotThumb");
const readAloudBtn    = document.getElementById("readAloudBtn");
const showOverlayBtn  = document.getElementById("showOverlayBtn");
const voiceBar        = document.getElementById("voiceBar");
const voiceStop       = document.getElementById("voiceStop");

// ── INIT ──────────────────────────────────────────────────────
document.addEventListener("DOMContentLoaded", () => {
  analyseBtn.addEventListener("click", runAnalysis);
  document.querySelectorAll(".tab").forEach(t => t.addEventListener("click", () => switchTab(t.dataset.tab)));
  document.getElementById("resetBtn").addEventListener("click", resetToIdle);
  document.getElementById("errorResetBtn").addEventListener("click", resetToIdle);
  readAloudBtn.addEventListener("click", readResultsAloud);
  showOverlayBtn.addEventListener("click", toggleOverlay);
  voiceStop.addEventListener("click", stopSpeech);
});

// ── MAIN ANALYSIS ─────────────────────────────────────────────
async function runAnalysis() {
  analyseBtn.disabled = true;
  showState("progress");
  resetProgress();

  try {
    setStepActive(1);
    const screenshot = await takeScreenshot();

    screenshotThumb.src = screenshot;
    screenshotThumb.classList.add("visible");

    setStepActive(2);
    await delay(300);
    setStepActive(3);

    const result = await sendMessage({ action: "run_analysis", screenshot });
    if (!result.success) throw new Error(result.error);

    setStepDone(1); setStepDone(2); setStepDone(3);
    await delay(400);

    currentResults = result;
    renderVision(result.vision);
    renderInstruction(result.instruction);
    renderSecurity(result.security);

    showState("results");

    await delay(600);
    readResultsAloud();

  } catch (err) {
    let msg = err.message || "Unknown error";
    if (msg.includes("401") || msg.includes("API_KEY")) {
      msg = "Invalid API key. Open background.js and paste your real Gemini API key.";
    } else if (msg.includes("404")) {
      msg = "Gemini model not found. Check the model name in background.js.";
    }
    document.getElementById("errorMsg").textContent = msg;
    showState("error");
  } finally {
    analyseBtn.disabled = false;
  }
}

// ── SCREENSHOT ────────────────────────────────────────────────
function takeScreenshot() {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ action: "take_screenshot" }, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (res.error) return reject(new Error(res.error));
      resolve(res.screenshot);
    });
  });
}

function sendMessage(msg) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(msg, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(res);
    });
  });
}

// ── VOICE ASSISTANT ───────────────────────────────────────────
async function readResultsAloud() {
  if (!currentResults) return;

  // Fix browser bug — cancel then wait before speaking
  window.speechSynthesis.cancel();
  await delay(300);

  isSpeaking = true;
  voiceBar.style.display   = "flex";
  readAloudBtn.textContent = "🔊 Reading…";

  const visionData   = safeJson(currentResults.vision);
  const securityData = safeJson(currentResults.security);
  const elements     = visionData?.elements || [];

  // Build segments — each tied to an element index for sync
  const segments = [];

  if (visionData) {
    segments.push({
      text: `I am looking at ${visionData.pageTitle}. ${visionData.summary}.`,
      elementIndex: -1
    });
  }

  const lines = currentResults.instruction.split("\n").filter(l => l.trim());
  let stepNum = 0;
  lines.forEach(line => {
    const match = line.trim().match(/^(\d+)[.)]\s+(.+)/);
    if (match) {
      segments.push({ text: `Step ${stepNum + 1}. ${match[2]}.`, elementIndex: stepNum });
      stepNum++;
    }
  });

  if (securityData) {
    segments.push({ text: `Safety check. ${securityData.verdict}`, elementIndex: -1 });
    if (securityData.riskLevel === "high") {
      segments.push({ text: `Warning! This page has been flagged as high risk. Please be very careful.`, elementIndex: -1 });
      securityData.flags?.forEach(f => {
        segments.push({ text: f.description, elementIndex: -1 });
      });
    } else if (securityData.riskLevel === "medium") {
      segments.push({ text: `Please be cautious on this page.`, elementIndex: -1 });
    } else {
      segments.push({ text: `This page appears to be safe.`, elementIndex: -1 });
    }
  }

  await speakSegments(segments, elements);
  stopSpeech();
}

async function speakSegments(segments, elements) {
  const voices    = window.speechSynthesis.getVoices();
  const preferred = voices.find(v =>
    v.lang.startsWith("en") && (
      v.name.includes("Google") ||
      v.name.includes("Samantha") ||
      v.name.includes("Natural")
    )
  ) || voices.find(v => v.lang.startsWith("en")) || voices[0];

  for (let i = 0; i < segments.length; i++) {
    if (!isSpeaking) break;

    const seg = segments[i];

    // Highlight matching element on page while speaking
    if (overlayActive && seg.elementIndex >= 0 && seg.elementIndex < elements.length) {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      chrome.tabs.sendMessage(tab.id, { action: "highlight_element", index: seg.elementIndex });
    }

    await speakOne(seg.text, preferred);
    await delay(150);
  }

  // Clear last highlight
  if (overlayActive) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    chrome.tabs.sendMessage(tab.id, { action: "clear_highlight" });
  }
}

function speakOne(text, voice) {
  return new Promise((resolve) => {
    const u     = new SpeechSynthesisUtterance(text);
    u.rate      = 0.88;
    u.pitch     = 1.0;
    u.volume    = 1.0;
    if (voice) u.voice = voice;
    u.onend     = () => resolve();
    u.onerror   = () => resolve();
    window.speechSynthesis.speak(u);
  });
}

function stopSpeech() {
  isSpeaking = false;
  window.speechSynthesis.cancel();
  voiceBar.style.display   = "none";
  readAloudBtn.textContent = "🔊 Read Aloud";
}

// ── OVERLAY ───────────────────────────────────────────────────
async function toggleOverlay() {
  if (!currentResults) return;

  // Parse vision data directly without safeJson first
  let visionData = null;
  try {
    let raw = currentResults.vision || "";
    // Strip any markdown
    raw = raw.replace(/^```json\s*/i, "");
    raw = raw.replace(/^```\s*/i, "");
    raw = raw.replace(/\s*```$/i, "");
    raw = raw.trim();
    // Extract JSON object
    const match = raw.match(/\{[\s\S]*\}/);
    if (match) visionData = JSON.parse(match[0]);
  } catch(e) {
    alert("JSON parse error: " + e.message);
    return;
  }

  if (!visionData || !visionData.elements || visionData.elements.length === 0) {
    alert("Parsed OK but no elements found. Elements: " + JSON.stringify(visionData?.elements));
    return;
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab.url ||
      tab.url.startsWith("chrome://") ||
      tab.url.startsWith("chrome-extension://") ||
      tab.url.startsWith("edge://")) {
    alert("CoPilot can't draw overlays on browser system pages.");
    return;
  }

  const injected = await sendMessage({ action: "inject_content", tabId: tab.id });
  if (!injected.success) {
    alert("Could not inject overlay: " + injected.error);
    return;
  }

  await delay(200);

  if (!overlayActive) {
    chrome.tabs.sendMessage(tab.id, {
      action: "draw_overlay",
      elements: visionData.elements
    }, (res) => {
      if (chrome.runtime.lastError) {
        alert("Draw overlay failed: " + chrome.runtime.lastError.message);
        return;
      }
      overlayActive = true;
      showOverlayBtn.textContent = "👁️ Hide Overlay";
      showOverlayBtn.classList.add("active");
    });
  } else {
    chrome.tabs.sendMessage(tab.id, { action: "clear_overlay" });
    overlayActive = false;
    showOverlayBtn.textContent = "👁️ Show on Page";
    showOverlayBtn.classList.remove("active");
  }
}

// ── RENDER ────────────────────────────────────────────────────
function renderVision(text) {
  const container = document.getElementById("tab-vision");
  const data = safeJson(text);
  if (!data) { container.innerHTML = `<p>${escHtml(text)}</p>`; return; }

  const typeClass = { button:"button", input:"input", link:"link", text:"text", checkbox:"checkbox", dropdown:"input" };
  const icons     = { button:"🟢", input:"✏️", link:"🔗", text:"📄", checkbox:"☑️", dropdown:"▼", image:"🖼️" };

  let html = `<div class="section-label">Page Identified</div>`;
  html    += `<p style="color:var(--text);font-weight:600;font-size:0.82rem;margin-bottom:4px;">${escHtml(data.pageTitle||"")}</p>`;
  html    += `<p style="font-size:0.76rem;margin-bottom:10px;">${escHtml(data.summary||"")}</p>`;
  html    += `<div class="section-label">Elements (${(data.elements||[]).length})</div>`;
  html    += `<div class="el-tags">`;
  (data.elements||[]).forEach(el => {
    html += `<span class="el-tag ${typeClass[el.type]||""}">${icons[el.type]||"•"} ${escHtml(el.label)}</span>`;
  });
  html += `</div>`;
  container.innerHTML = html;
}

function renderInstruction(text) {
  const container = document.getElementById("tab-instruction");
  const lines = text.split("\n").filter(l => l.trim());
  let html = ""; let stepNum = 0; let inSteps = false;

  lines.forEach(line => {
    const trimmed = line.trim();
    const match   = trimmed.match(/^(\d+)[.)]\s+(.+)/);
    if (match) {
      inSteps = true; stepNum++;
      html += `<div class="step-item fade-in">
        <div class="step-num">${stepNum}</div>
        <div class="step-text">${escHtml(match[2])}</div>
      </div>`;
    } else if (trimmed && !inSteps) {
      html += `<p style="margin-bottom:7px;color:var(--text);font-size:0.80rem;">${escHtml(trimmed)}</p>`;
    } else if (trimmed && inSteps) {
      html += `<p style="margin-top:7px;padding:7px 9px;background:var(--blue-glow);border:1px solid rgba(59,158,255,0.15);border-radius:7px;font-size:0.76rem;color:var(--blue);">💙 ${escHtml(trimmed)}</p>`;
    }
  });

  container.innerHTML = html || `<p>${escHtml(text)}</p>`;
}

function renderSecurity(text) {
  const container = document.getElementById("tab-security");
  const data = safeJson(text);
  if (!data) { container.innerHTML = `<p>${escHtml(text)}</p>`; return; }

  const riskMap = {
    safe:   { bg:"rgba(0,217,126,0.10)",  border:"rgba(0,217,126,0.25)",  color:"#00d97e", label:"✅ Safe" },
    low:    { bg:"rgba(255,184,48,0.10)", border:"rgba(255,184,48,0.25)", color:"#ffb830", label:"⚠️ Low Risk" },
    medium: { bg:"rgba(255,130,0,0.10)",  border:"rgba(255,130,0,0.25)",  color:"#ff8200", label:"⚠️ Medium Risk" },
    high:   { bg:"rgba(255,92,92,0.10)",  border:"rgba(255,92,92,0.25)",  color:"#ff5c5c", label:"🚨 High Risk" },
  };
  const risk = riskMap[data.riskLevel] || riskMap.safe;

  let html = `<div class="risk-badge" style="background:${risk.bg};border-color:${risk.border};color:${risk.color};">Risk: ${risk.label}</div>`;
  html    += `<div class="verdict-text">${escHtml(data.verdict||"")}</div>`;

  if (data.flags?.length > 0) {
    html += `<div class="section-label">⚠️ Issues Found</div>`;
    data.flags.forEach(f => {
      html += `<div class="flag-item"><span class="flag-dot">●</span><span><strong>${escHtml(capitalize(f.type.replace("_"," ")))}: </strong>${escHtml(f.description)}</span></div>`;
    });
  } else {
    html += `<div class="safe-box">✅ No scam indicators or dark patterns detected.</div>`;
  }

  if (data.trustSignals?.length > 0) {
    html += `<div class="section-label" style="margin-top:8px;">✅ Trust Signals</div>`;
    data.trustSignals.forEach(s => { html += `<div class="trust-item">✔ ${escHtml(s)}</div>`; });
  }

  container.innerHTML = html;
}

// ── HELPERS ───────────────────────────────────────────────────
function showState(s) {
  document.getElementById("idleState").style.display     = s==="idle"     ? "block":"none";
  document.getElementById("progressState").style.display = s==="progress" ? "block":"none";
  document.getElementById("resultsState").style.display  = s==="results"  ? "block":"none";
  document.getElementById("errorState").style.display    = s==="error"    ? "block":"none";
}

function resetToIdle() {
  stopSpeech();
  currentResults = null;
  overlayActive  = false;
  showState("idle");
  resetProgress();
  screenshotThumb.src = "";
  screenshotThumb.classList.remove("visible");
  ["tab-vision","tab-instruction","tab-security"].forEach(id => {
    document.getElementById(id).innerHTML = "";
  });
  showOverlayBtn.textContent = "👁️ Show on Page";
  showOverlayBtn.classList.remove("active");
  switchTab("vision");
}

function resetProgress() {
  for (let i = 1; i <= 3; i++) {
    document.getElementById(`ps${i}`).classList.remove("active","done");
    document.getElementById(`pb${i}`).innerHTML = "";
  }
}

function setStepActive(num) {
  for (let i = 1; i < num; i++) {
    document.getElementById(`ps${i}`).classList.remove("active");
    document.getElementById(`ps${i}`).classList.add("done");
    document.getElementById(`pb${i}`).innerHTML = "✓";
  }
  document.getElementById(`ps${num}`).classList.add("active");
  document.getElementById(`pb${num}`).innerHTML = `<div class="spinner"></div>`;
}

function setStepDone(num) {
  document.getElementById(`ps${num}`).classList.remove("active");
  document.getElementById(`ps${num}`).classList.add("done");
  document.getElementById(`pb${num}`).innerHTML = "✓";
}

function switchTab(name) {
  document.querySelectorAll(".tab").forEach(t => {
    t.classList.toggle("active", t.dataset.tab === name);
  });
  document.querySelectorAll(".tab-content").forEach(c => {
    c.style.display = c.id === `tab-${name}` ? "block" : "none";
  });
}

function safeJson(text) {
  if (!text) return null;

  let clean = text.trim();
  clean = clean.replace(/^```json\s*/i, "");
  clean = clean.replace(/^```\s*/i, "");
  clean = clean.replace(/\s*```$/i, "");
  clean = clean.trim();

  // Try direct parse first
  try { return JSON.parse(clean); } catch {}

  // Try extracting JSON object
  try {
    const match = clean.match(/\{[\s\S]*\}/);
    if (match) return JSON.parse(match[0]);
  } catch {}

  // Try repairing truncated JSON — close any open brackets
  try {
    let repairing = clean;
    // Count open vs closed braces and brackets
    const openBraces    = (repairing.match(/\{/g) || []).length;
    const closeBraces   = (repairing.match(/\}/g) || []).length;
    const openBrackets  = (repairing.match(/\[/g) || []).length;
    const closeBrackets = (repairing.match(/\]/g) || []).length;

    // Remove trailing incomplete element (cut off mid-string)
    repairing = repairing.replace(/,\s*\{[^}]*$/, "");
    repairing = repairing.replace(/,\s*"[^"]*$/, "");

    // Close any open arrays and objects
    for (let i = 0; i < (openBrackets - closeBrackets); i++) repairing += "]";
    for (let i = 0; i < (openBraces - closeBraces); i++)    repairing += "}";

    return JSON.parse(repairing);
  } catch {}

  return null;
}

function escHtml(str) {
  return String(str)
    .replace(/&/g,"&amp;").replace(/</g,"&lt;")
    .replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}

function capitalize(str) { return str.charAt(0).toUpperCase() + str.slice(1); }
function delay(ms) { return new Promise(r => setTimeout(r, ms)); }
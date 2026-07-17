let overlayContainer = null;
let isOverlayVisible = false;
let activeHighlight  = null;

// ── MESSAGE LISTENER ──────────────────────────────────────────
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

  if (message.action === "ping") {
    sendResponse({ alive: true });
    return true;
  }

  if (message.action === "draw_overlay") {
    drawOverlay(message.elements);
    sendResponse({ success: true });
    return true;
  }

  if (message.action === "clear_overlay") {
    clearOverlay();
    sendResponse({ success: true });
    return true;
  }

  if (message.action === "highlight_element") {
    highlightElement(message.index);
    sendResponse({ success: true });
    return true;
  }

  if (message.action === "clear_highlight") {
    clearActiveHighlight();
    sendResponse({ success: true });
    return true;
  }

});

// ── DRAW OVERLAY ──────────────────────────────────────────────
function drawOverlay(elements) {
  clearOverlay();

  overlayContainer = document.createElement("div");
  overlayContainer.id = "copilot-overlay";
  document.body.appendChild(overlayContainer);

  const W = window.innerWidth;
  const H = window.innerHeight;
  const scrollY = window.scrollY;

  const colors = {
    button:   { border:"#00e5c0", glow:"rgba(0,229,192,0.30)",   bg:"rgba(0,229,192,0.08)",   text:"#060d1a" },
    input:    { border:"#ffb830", glow:"rgba(255,184,48,0.30)",  bg:"rgba(255,184,48,0.08)",  text:"#060d1a" },
    link:     { border:"#3b9eff", glow:"rgba(59,158,255,0.30)",  bg:"rgba(59,158,255,0.08)",  text:"#060d1a" },
    checkbox: { border:"#ff5c5c", glow:"rgba(255,92,92,0.30)",   bg:"rgba(255,92,92,0.08)",   text:"#ffffff" },
    dropdown: { border:"#ffb830", glow:"rgba(255,184,48,0.30)",  bg:"rgba(255,184,48,0.08)",  text:"#060d1a" },
    text:     { border:"#a78bfa", glow:"rgba(167,139,250,0.25)", bg:"rgba(167,139,250,0.06)", text:"#060d1a" },
    other:    { border:"#3b9eff", glow:"rgba(59,158,255,0.30)",  bg:"rgba(59,158,255,0.08)",  text:"#060d1a" },
  };

  const icons = {
    button:"🟢", input:"✏️", link:"🔗",
    text:"📄", checkbox:"☑️", dropdown:"▼", other:"•"
  };

elements.forEach((el, index) => {
    const c = colors[el.type] || colors.other;

    // Try to find the real DOM element first
    const domEl = findElementInDOM(el.label);
    
    let cx, cy, w, h;

    if (domEl) {
      // Use exact DOM position — pixel perfect!
      const rect = domEl.getBoundingClientRect();
      cx = rect.left + rect.width / 2;
      cy = rect.top + rect.height / 2 + scrollY;
      w  = Math.max(rect.width + 10, 80);
      h  = Math.max(rect.height + 6, 28);
    } else {
      // Fallback to AI coordinates if DOM match not found
      let xPct = Math.min(Math.max(parseFloat(el.x) || 50, 0), 100);
      let yPct = Math.min(Math.max(parseFloat(el.y) || 50, 0), 100);
      let wPct = parseFloat(el.w) || 15;
      let hPct = parseFloat(el.h) || 5;
      cx = (xPct / 100) * W;
      cy = (yPct / 100) * H + scrollY;
      w  = Math.max((wPct / 100) * W, 80);
      h  = Math.max((hPct / 100) * H, 28);
    }

    const left = Math.min(Math.max(cx - w / 2, 0), W - w);
    const top  = Math.max(cy - h / 2, scrollY);

    const box = document.createElement("div");
    box.className     = "copilot-box";
    box.dataset.index = index;
    box.style.cssText = `
      left:       ${left}px;
      top:        ${top}px;
      width:      ${w}px;
      height:     ${h}px;
      border:     2px solid ${c.border};
      box-shadow: 0 0 0 1px ${c.border}44, 0 0 16px ${c.glow};
      background: ${c.bg};
      animation-delay: ${index * 0.04}s;
    `;

    const label = document.createElement("div");
    label.className     = "copilot-label";
    label.style.cssText = `background:${c.border}; color:${c.text};`;
    label.textContent   = `${icons[el.type] || "•"} ${el.label}`;

    box.appendChild(label);
    overlayContainer.appendChild(box);
  });

  const btn       = document.createElement("div");
  btn.id          = "copilot-dismiss";
  btn.textContent = "✕ Close Overlay";
  btn.onclick     = clearOverlay;
  overlayContainer.appendChild(btn);

  isOverlayVisible = true;
}
function findElementInDOM(label) {
  const searchText = label.toLowerCase().replace(/[^a-z0-9\s]/g, "").trim();
  
  // All interactive elements worth searching
  const candidates = document.querySelectorAll(
    'a, button, input, select, textarea, [role="button"], [role="link"], [role="searchbox"], nav, [onclick]'
  );

  for (const el of candidates) {
    const text = (
      el.innerText || 
      el.value || 
      el.placeholder || 
      el.getAttribute("aria-label") || 
      el.getAttribute("title") || 
      el.getAttribute("alt") || ""
    ).toLowerCase().replace(/[^a-z0-9\s]/g, "").trim();

    if (text && searchText && (
      text.includes(searchText) || 
      searchText.includes(text)
    )) {
      return el;
    }
  }
  return null;
}
// ── HIGHLIGHT ONE ELEMENT ─────────────────────────────────────
function highlightElement(index) {
  clearActiveHighlight();
  const box = overlayContainer?.querySelector(`[data-index="${index}"]`);
  if (box) {
    box.classList.add("copilot-active");
    box.scrollIntoView({ behavior: "smooth", block: "center" });
    activeHighlight = box;
  }
}

function clearActiveHighlight() {
  if (activeHighlight) {
    activeHighlight.classList.remove("copilot-active");
    activeHighlight = null;
  }
}

// ── CLEAR OVERLAY ─────────────────────────────────────────────
function clearOverlay() {
  if (overlayContainer) {
    overlayContainer.remove();
    overlayContainer = null;
  }
  isOverlayVisible = false;
  activeHighlight  = null;
}
// ============================================================
// coo-markup-panel.js - issue screenshot markup editor (P13, B4)
// ------------------------------------------------------------
// A modal over the page (IFCScope stays visible behind a light backdrop):
// title row, the issue screenshot, and at the bottom a toolbar in the 3D
// viewer's style (.viewer-btn icons: cloud, arrow, check, cross, text,
// undo, clear) beside Skip / Apply. B8: tools moved from a top row, which
// users did not notice, to the bottom like the viewer.
//
//   openMarkupEditor({ image, shapes }) -> Promise<result | null>
//     image:  data URL, URL, <img>, <canvas> or ImageBitmap
//     shapes: earlier markup to continue (coo-markup.js shape list); then
//             Apply is allowed with every shape removed (back to the image)
//     result: { png: Uint8Array, dataUrl, shapes, width, height }
//             the screenshot with the markup, at most 1600 px wide (D20)
//     null:   Skip, Esc, or a newer editor opened over this one
//
// Owns only its overlay: nothing is saved here. The caller decides what
// Apply changes (B5 writes the PNG into the issue viewpoint).
// Drawing rules and shapes: coo-markup.js. Input: pointer events, so
// mouse, pen and touch behave the same (tablet: 48 px buttons).
// Keys: Esc = Skip (or closes an open note), Ctrl/Cmd+Z = undo.
// Loading the module touches no DOM (tests import it in Node).
// ============================================================

import { createHistory, draw, flatten, makeShape, outputSize, strokeWidthFor, MARKUP_TOOLS } from "./coo-markup.js";
import { t } from "./coo-bcf-shared.js";

export const MARKUP_PANEL_BUILD = 3; // 3: modal card, tools in a bottom toolbar like the 3D viewer's; 2: re-edit may Apply with no shape left (restores the original); 1: editor
const ROOT_ID = "coo-markup-editor";
const STYLE_ID = "coo-markup-style";
const DRAG_TOOLS = new Set(["cloud", "arrow"]);
const CLICK_SLOP = 10;   // px a click may move and still count as a click

// UI text: page dictionary (lang/en/ifcscope.js), English fallback
export const MARKUP_TEXT = {
  title: ["issMarkupTitle", "Mark up the screenshot"],
  hint: ["issMarkupHint", "Drag for a cloud or an arrow. Click for a check, a cross or a note."],
  tools: ["issMarkupTools", "Markup tools"],
  cloud: ["issMarkupCloud", "Cloud"],
  arrow: ["issMarkupArrow", "Arrow"],
  check: ["issMarkupCheck", "Check"],
  cross: ["issMarkupCross", "Cross"],
  text: ["issMarkupText", "Text"],
  undo: ["issMarkupUndo", "Undo"],
  clear: ["issMarkupClear", "Clear"],
  skip: ["issMarkupSkip", "Skip"],
  skipTip: ["issMarkupSkipTip", "Keep the plain screenshot"],
  apply: ["issMarkupApply", "Apply"],
  applyTip: ["issMarkupApplyTip", "Use the marked-up image as the issue screenshot"],
  notePh: ["issMarkupNotePh", "Type a note, then Enter"],
};
const say = (k) => t(MARKUP_TEXT[k][0], MARKUP_TEXT[k][1]);
const ICONS = { cloud: "cloud", arrow: "move-up-right", check: "check", cross: "x", text: "type", undo: "undo-2", clear: "trash-2" };

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ---------------- geometry (pure, tested) ----------------
// largest size of the image inside the box, same ratio, never enlarged
export function fitSize(w, h, boxW, boxH) {
  const s = Math.max(0, Math.min(1, boxW / w, boxH / h));
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}
// pointer position -> image pixels, kept on the image
export function clientToImage(clientX, clientY, rect, imgW, imgH) {
  const clamp = (v, max) => Math.min(max, Math.max(0, v));
  return {
    x: clamp(((clientX - rect.left) / rect.width) * imgW, imgW),
    y: clamp(((clientY - rect.top) / rect.height) * imgH, imgH),
  };
}

// ---------------- styles (injected once) ----------------
const CSS = `
/* backdrop + card; the tool buttons are the viewer's own .viewer-btn
   (src/style.css, dark via [data-viewer-theme] in src/viewer-theme.css) */
#${ROOT_ID}{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:40px;background:rgba(15,23,42,.45);font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif}
#${ROOT_ID} .cmk-card{display:flex;flex-direction:column;width:min(1000px,100%);height:min(760px,100%);background:#fff;color:#0f172a;border:1px solid #e2e8f0;border-radius:10px;box-shadow:0 24px 60px rgba(15,23,42,.35);overflow:hidden}
#${ROOT_ID} .cmk-head{display:flex;align-items:center;gap:12px;padding:8px 8px 8px 16px;border-bottom:1px solid #e2e8f0}
#${ROOT_ID} .cmk-title{font-weight:700;font-size:14px;white-space:nowrap}
#${ROOT_ID} .cmk-hint{flex:1;min-width:0;color:#64748b;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#${ROOT_ID} .cmk-stage{position:relative;flex:1;min-height:0;display:flex;align-items:center;justify-content:center;padding:12px;background:#f1f5f9;overflow:hidden}
#${ROOT_ID} .cmk-canvas{touch-action:none;cursor:crosshair;background:#fff;box-shadow:0 2px 10px rgba(15,23,42,.25)}
#${ROOT_ID} .cmk-canvas.cmk-text-tool{cursor:text}
#${ROOT_ID} .cmk-note{position:absolute;width:220px;padding:4px 6px;border:2px solid #dc2626;border-radius:4px;background:#fff;color:#0f172a;font:600 14px system-ui,sans-serif}
#${ROOT_ID} .cmk-foot{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:12px;padding:10px 12px;border-top:1px solid #e2e8f0}
#${ROOT_ID} .cmk-toolbar{grid-column:2;display:flex;gap:4px;padding:4px;background:#fff;border:1px solid #e2e8f0;border-radius:6px;box-shadow:0 2px 8px rgba(0,0,0,.08)}
#${ROOT_ID} .cmk-sep{width:1px;margin:4px 2px;background:#e2e8f0}
#${ROOT_ID} .viewer-btn:disabled{opacity:.4;cursor:default}
#${ROOT_ID} .viewer-btn svg{width:16px;height:16px}
#${ROOT_ID} .cmk-actions{grid-column:3;justify-self:end;display:flex;gap:8px}
#${ROOT_ID} .cmk-text-btn{min-height:32px;padding:4px 14px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#334155;font:600 12px system-ui,sans-serif;cursor:pointer}
#${ROOT_ID} .cmk-text-btn:hover:not(:disabled){border-color:#94a3b8;background:#f8fafc}
#${ROOT_ID} .cmk-text-btn.cmk-apply{background:#2563eb;border-color:#2563eb;color:#fff}
#${ROOT_ID} .cmk-text-btn.cmk-apply:hover:not(:disabled){background:#1d4ed8;border-color:#1d4ed8}
#${ROOT_ID} .cmk-text-btn:disabled{opacity:.4;cursor:default}
#${ROOT_ID} :is(.viewer-btn,.cmk-text-btn):focus-visible{outline:2px solid #3b82f6;outline-offset:1px}
html.dark #${ROOT_ID} .cmk-card{background:#262626;color:#f5f5f5;border-color:#404040}
html.dark #${ROOT_ID} :is(.cmk-head,.cmk-foot){border-color:#404040}
html.dark #${ROOT_ID} .cmk-hint{color:#a3a3a3}
html.dark #${ROOT_ID} .cmk-stage{background:#171717}
html.dark #${ROOT_ID} .cmk-toolbar{background:#262626;border-color:#404040;box-shadow:none}
html.dark #${ROOT_ID} .cmk-sep{background:#404040}
html.dark #${ROOT_ID} .cmk-text-btn{background:#262626;border-color:#525252;color:#e5e5e5}
html.dark #${ROOT_ID} .cmk-text-btn:hover:not(:disabled){background:#404040;border-color:#737373}
html.dark #${ROOT_ID} .cmk-text-btn.cmk-apply{background:#2563eb;border-color:#2563eb;color:#fff}
html.dark #${ROOT_ID} .cmk-note{background:#171717;color:#f5f5f5}
/* tablet: 48 px touch targets, pill buttons like the tablet toolbar */
html.viewer-tablet #${ROOT_ID} .viewer-btn{min-width:48px;height:48px;border-radius:999px}
html.viewer-tablet #${ROOT_ID} .cmk-text-btn{min-height:48px;padding:6px 18px;border-radius:999px}
/* narrow screens: card fills the window, toolbar and actions stack */
@media (max-width:720px){
#${ROOT_ID}{padding:8px}
#${ROOT_ID} .cmk-hint{display:none}
#${ROOT_ID} .cmk-foot{grid-template-columns:1fr;justify-items:center}
#${ROOT_ID} .cmk-toolbar,#${ROOT_ID} .cmk-actions{grid-column:1;justify-self:center}
#${ROOT_ID} .cmk-toolbar{flex-wrap:wrap;justify-content:center}
}
`;
function ensureStyle(doc) {
  if (doc.getElementById(STYLE_ID)) return;
  const s = doc.createElement("style");
  s.id = STYLE_ID;
  s.textContent = CSS;
  doc.head.appendChild(s);
}

// any image source -> something drawImage accepts, with its natural size
async function loadImage(src, doc) {
  if (!src) return null;
  if (typeof src !== "string") return (src.naturalWidth || src.width) ? src : null;
  const img = doc.createElement("img");
  img.decoding = "async";
  img.src = src;
  try { await img.decode(); } catch { return null; }
  return img.naturalWidth ? img : null;
}

// ---------------- editor ----------------
let active = null;      // { finish(result) } of the open editor
let openSeq = 0;

export async function openMarkupEditor(opts = {}) {
  const doc = opts.doc || document;
  const win = doc.defaultView || window;
  const seq = ++openSeq;
  if (active) active.finish(null);   // one editor at a time
  const img = await loadImage(opts.image, doc);
  if (seq !== openSeq) return null;  // a newer request took over while loading
  if (!img) { console.warn("[coo-markup] no screenshot to mark up"); return null; }
  ensureStyle(doc);
  return new Promise((resolve) => { active = buildEditor(doc, win, img, opts.shapes || [], resolve); });
}

function buildEditor(doc, win, img, initialShapes, resolve) {
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const size = strokeWidthFor(iw, ih);
  const history = createHistory(initialShapes);
  // re-editing: Apply with every shape removed gives back the clean original
  const reEdit = history.shapes().length > 0;
  let tool = "cloud";
  let drag = null;     // { id, a, cx, cy, preview } while a pointer is down
  let note = null;     // the open text field (text tool)
  let scale = 1;       // image pixels -> canvas pixels
  let busy = false;
  let done = false;
  const returnFocus = doc.activeElement;

  // icon buttons in the viewer's style; tools carry data-tool +
  // aria-pressed (+ .active, the viewer's pressed look), the others data-act
  const iconButton = (key, icon = ICONS[key]) => `<button type="button" class="viewer-btn"
      title="${esc(say(key))}" aria-label="${esc(say(key))}" ${MARKUP_TOOLS.includes(key) ? `data-tool="${key}" aria-pressed="false"` : `data-act="${key}"`}>
      <i data-lucide="${icon}"></i></button>`;
  const root = doc.createElement("div");
  root.id = ROOT_ID;
  root.innerHTML = `
    <div class="cmk-card" role="dialog" aria-modal="true" aria-label="${esc(say("title"))}" data-viewer-theme>
      <div class="cmk-head">
        <span class="cmk-title">${esc(say("title"))}</span>
        <span class="cmk-hint">${esc(say("hint"))}</span>
        <button type="button" class="viewer-btn" data-act="skip" title="${esc(say("skipTip"))}" aria-label="${esc(say("skip"))}"><i data-lucide="x"></i></button>
      </div>
      <div class="cmk-stage"><canvas class="cmk-canvas"></canvas></div>
      <div class="cmk-foot">
        <div class="cmk-toolbar" role="toolbar" aria-label="${esc(say("tools"))}">
          ${MARKUP_TOOLS.map((k) => iconButton(k)).join("")}
          <span class="cmk-sep" aria-hidden="true"></span>
          ${iconButton("undo")}${iconButton("clear")}
        </div>
        <div class="cmk-actions">
          <button type="button" class="cmk-text-btn" data-act="skip" title="${esc(say("skipTip"))}">${esc(say("skip"))}</button>
          <button type="button" class="cmk-text-btn cmk-apply" data-act="apply" title="${esc(say("applyTip"))}">${esc(say("apply"))}</button>
        </div>
      </div>
    </div>`;
  doc.body.appendChild(root);
  try { win.lucide?.createIcons?.(); } catch { /* icons are decoration */ }
  const $ = (s) => root.querySelector(s);
  const stage = $(".cmk-stage");
  const canvas = $(".cmk-canvas");
  const ctx = canvas.getContext("2d");

  // ---- drawing ----
  function layout() {
    const box = stage.getBoundingClientRect();
    const fit = fitSize(iw, ih, box.width - 32, box.height - 32);
    const dpr = win.devicePixelRatio || 1;
    canvas.style.width = fit.width + "px";
    canvas.style.height = fit.height + "px";
    canvas.width = Math.round(fit.width * dpr);   // sharp on high-density screens
    canvas.height = Math.round(fit.height * dpr);
    scale = canvas.width / iw;
    paint();
  }
  function paint() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const list = history.shapes();
    if (drag?.preview) list.push(drag.preview);
    draw(ctx, list, scale);
    syncButtons();
  }
  function syncButtons() {
    const any = history.shapes().length > 0;
    root.querySelectorAll("[data-tool]").forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset.tool === tool));
      b.classList.toggle("active", b.dataset.tool === tool);
    });
    $('[data-act="undo"]').disabled = !history.canUndo();
    $('[data-act="clear"]').disabled = !any;
    $('[data-act="apply"]').disabled = (!any && !reEdit) || busy;   // nothing drawn on a new markup: Skip keeps the screenshot
    canvas.classList.toggle("cmk-text-tool", tool === "text");
  }

  // ---- text note: a field at the click, Enter places it ----
  function openNote(at, clientX, clientY) {
    closeNote(false);
    const box = stage.getBoundingClientRect();
    note = doc.createElement("input");
    note.className = "cmk-note";
    note.type = "text";
    note.maxLength = 80;
    note.placeholder = say("notePh");
    note.style.left = Math.max(4, Math.min(box.width - 228, clientX - box.left)) + "px";
    note.style.top = Math.max(4, Math.min(box.height - 36, clientY - box.top)) + "px";
    note.__at = at;
    note.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); closeNote(true); }
      else if (e.key === "Escape") { e.preventDefault(); closeNote(false); }
    });
    note.addEventListener("blur", () => closeNote(true));
    stage.appendChild(note);
    note.focus();
  }
  function closeNote(keep) {
    if (!note) return;
    const el = note;
    note = null;   // first: blur fires again on removal
    const sh = keep ? makeShape("text", el.__at, null, { size, text: el.value }) : null;
    el.remove();
    if (sh) history.add(sh);
    paint();
  }

  // ---- pointer input (mouse, pen, touch) ----
  const toImg = (e) => clientToImage(e.clientX, e.clientY, canvas.getBoundingClientRect(), iw, ih);
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || drag) return;
    e.preventDefault();
    closeNote(true);
    try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    drag = { id: e.pointerId, a: toImg(e), cx: e.clientX, cy: e.clientY, preview: null };
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id || !DRAG_TOOLS.has(tool)) return;
    drag.preview = makeShape(tool, drag.a, toImg(e), { size });
    paint();
  });
  canvas.addEventListener("pointerup", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (DRAG_TOOLS.has(tool)) {
      const sh = makeShape(tool, d.a, toImg(e), { size });
      if (sh) history.add(sh);
    } else if (Math.hypot(e.clientX - d.cx, e.clientY - d.cy) <= CLICK_SLOP) {
      if (tool === "text") openNote(d.a, d.cx, d.cy);
      else history.add(makeShape(tool, d.a, null, { size }));
    }
    paint();
  });
  canvas.addEventListener("pointercancel", () => { drag = null; paint(); });
  // the overlay sits over the viewer: no pointer event may reach page-level listeners
  for (const ev of ["pointerdown", "pointerup", "pointermove", "click", "dblclick", "wheel", "contextmenu"])
    root.addEventListener(ev, (e) => e.stopPropagation());

  // ---- toolbar ----
  root.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.disabled) return;
    if (b.dataset.tool) { closeNote(true); tool = b.dataset.tool; paint(); return; }
    switch (b.dataset.act) {
      case "undo": closeNote(false); history.undo(); paint(); break;
      case "clear": closeNote(false); history.clear(); paint(); break;
      case "skip": finish(null); break;
      case "apply": apply(); break;
    }
  });

  // ---- keys (window capture: the viewer's shortcuts stay off while open) ----
  function onKey(e) {
    if (note && e.target === note) return;   // the note field handles its own keys
    e.stopPropagation();
    if (e.key === "Escape") { e.preventDefault(); finish(null); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); history.undo(); paint(); return; }
    if (e.key === "Tab") {
      // keep focus inside the dialog
      const items = [...root.querySelectorAll("button:not(:disabled)")];
      if (!items.length) return;
      const i = items.indexOf(doc.activeElement);
      const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i + 1) % items.length;
      e.preventDefault();
      items[next].focus();
    }
  }
  win.addEventListener("keydown", onKey, true);

  let ro = null;
  if (typeof win.ResizeObserver === "function") { ro = new win.ResizeObserver(() => layout()); ro.observe(stage); }
  else win.addEventListener("resize", layout);

  // ---- Apply: screenshot + markup as one PNG ----
  async function apply() {
    if (busy) return;
    closeNote(true);
    const shapes = history.shapes();
    if (!shapes.length && !reEdit) return;
    busy = true;
    syncButtons();
    try {
      const out = outputSize(iw, ih);
      const c = doc.createElement("canvas");
      c.width = out.width;
      c.height = out.height;
      flatten(c.getContext("2d"), img, shapes, out);
      const blob = await new Promise((r) => c.toBlob(r, "image/png"));
      if (!blob) throw new Error("PNG encoding failed");
      const png = new Uint8Array(await blob.arrayBuffer());
      finish({ png, dataUrl: c.toDataURL("image/png"), shapes, width: out.width, height: out.height });
    } catch (err) {
      console.warn("[coo-markup] apply failed", err);
      busy = false;
      syncButtons();
    }
  }

  function finish(result) {
    if (done) return;
    done = true;
    closeNote(false);
    win.removeEventListener("keydown", onKey, true);
    if (ro) ro.disconnect(); else win.removeEventListener("resize", layout);
    root.remove();
    if (active === handle) active = null;
    try { returnFocus?.focus?.({ preventScroll: true }); } catch { /* element gone */ }
    resolve(result);
  }

  const handle = { finish };
  layout();
  $(`[data-tool="${tool}"]`)?.focus();
  return handle;
}

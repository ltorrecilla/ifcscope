// ============================================================
// coo-position.js — Model position panel (repositioning). COO_BUILD 1
//
// Left dock (same geometry/styling as the Clash review dock) opened from
// Settings > Models ("Reposition models…" / "Fix position") or the
// far-away notice. Lets the user move and rotate a loaded model so
// federated models share one coordinate frame. Layout, top to bottom:
// header (back to Models when opened from there), model, quick placement
// (copy another model's pose), interactive tools (gizmo, Move - Corner,
// Align - 2 faces), coordinates (+ scale under Advanced), align models
// (place next to main, Align by Pyramid with the pair as two badges), and a
// fixed footer (hint, Reset, Apply).
// All scene work goes through window.__cooPose (main.js); persistence
// goes through window.__cooProject (expectedModels entry of the file,
// exported with the project workbook).
//
// Copy from: copies x, y, z and rot of another repositioned model; scale
// stays (a unit fix belongs to each file). Exact only when both files
// share the same native IFC coordinates (usual for one planner).
//
// Frame: the panel speaks IFC (metres, plan rotation in degrees about
// IFC Z, pivot = IFC origin). main.js owns the IFC<->scene conversion.
//
// Two-point alignment ("Rotation - 2 points"): pick A then B along an
// edge of the model to move, then C then D along the goal edge. Only the
// plan direction of AB vs CD drives the rotation (never a tilt); A lands
// on C; the elevation difference becomes plain Z translation. If AB and
// CD were clicked in opposite directions the result is offered with a
// "Flip 180" follow-up instead of guessing.
//
// Align by Pyramid: the model's Pyramid (coordination point object, found
// in the IFC text by coo-pyramid.js) is moved onto the main model's Pyramid.
// Translation only; the pick lists show when either side has a choice
// (always asked, best pair preselected). Offered only when the moved model
// would join the main group (__cooPose.pyramidPlan checks it on paper).
//
// Bridges consumed: __cooPose, __cooModels, __cooProject, XLSX (export).
// Bridges exposed:  __cooTogglePosition(id?, { from }?) -> boolean (dock open state;
//                     id = open on that model; from "models" = show the back button).
//                   __cooExportProjectConfig() -> message (download the project workbook).
// ============================================================

import { pairPyramids } from "./coo-pyramid.js";

export const COO_BUILD = 10; // v10: Align by Pyramid ("Align models" section after Coordinates, with Place next to main model; pair as two badges; pair picker, XY only, height and rotation notes, on-paper landing check); v9: back to Settings > Models, Copy from (pose of another model), sectioned layout with fixed Apply footer, export moved to Settings > Models; v8: scoped viewer theme; v7: Scale field + unit-fix presets (pose scale); v6: __cooTogglePosition(id) opens on a given model (far-away notice); v5: claims the shared left-dock slot;  v4: Move - Corner (snapped point-to-point translation), button layout;  v3: face alignment defaults to SAME direction (flip mates); v2: staged edits (persist on Apply only), 2-face alignment, auto-close on section change

// ---------------- pure math (harnessed) ----------------
const DEG = 180 / Math.PI;
function norm180(deg) {
  let d = deg % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}
function rot2(x, y, deg) {
  const r = deg / DEG, c = Math.cos(r), s = Math.sin(r);
  return [x * c - y * s, x * s + y * c];
}
/**
 * Two-point plan alignment in IFC terms.
 * pose: current {x,y,z,rot} of the moving model.
 * A,B: points on the moving model (IFC frame, current placement).
 * C,D: points on the target. Returns { pose, dtheta, opposite } or null
 * when a direction is degenerate (points too close in plan).
 */
export function solveTwoPoint(pose, A, B, C, D, { flip = false } = {}) {
  const p = { x: +pose?.x || 0, y: +pose?.y || 0, z: +pose?.z || 0, rot: +pose?.rot || 0 };
  const v1 = [B.x - A.x, B.y - A.y];
  const v2 = [D.x - C.x, D.y - C.y];
  const l1 = Math.hypot(v1[0], v1[1]), l2 = Math.hypot(v2[0], v2[1]);
  if (l1 < 1e-6 || l2 < 1e-6) return null;
  let dtheta = norm180((Math.atan2(v2[1], v2[0]) - Math.atan2(v1[1], v1[0])) * DEG);
  if (flip) dtheta = norm180(dtheta + 180);
  const opposite = (v1[0] * v2[0] + v1[1] * v2[1]) / (l1 * l2) < 0;
  // local (data-space) coordinates of A under the current pose
  const [lx, ly] = rot2(A.x - p.x, A.y - p.y, -p.rot);
  const lz = A.z - p.z;
  const rot = norm180(p.rot + dtheta);
  const [rx, ry] = rot2(lx, ly, rot);
  const r6 = (v) => Math.round(v * 1e6) / 1e6;
  return {
    // scale unchanged: A-p already carries it (s x local), so the solve holds
    pose: { x: r6(C.x - rx), y: r6(C.y - ry), z: r6(C.z - lz), rot: r6(rot), scale: +pose?.scale > 0 ? +pose.scale : 1 },
    dtheta: r6(dtheta),
    opposite,
  };
}

/**
 * Two-face plan alignment: the source face normal ends up pointing the
 * SAME direction as the target face normal. flip mates them (opposite,
 * flush walls) instead. A,C: picked points; n1,n2: unit normals (IFC
 * frame). Near-horizontal faces (plan projection < 0.2) are rejected —
 * a floor cannot drive a plan rotation.
 */
export function solveTwoFace(pose, A, n1, C, n2, { flip = false } = {}) {
  if (!n1 || !n2) return null;
  const p1 = [n1.x, n1.y], p2 = [n2.x, n2.y];
  const l1 = Math.hypot(p1[0], p1[1]), l2 = Math.hypot(p2[0], p2[1]);
  if (l1 < 0.2 || l2 < 0.2) return null;
  let dtheta = norm180((Math.atan2(p2[1], p2[0]) - Math.atan2(p1[1], p1[0])) * DEG);
  if (flip) dtheta = norm180(dtheta + 180);
  const p = { x: +pose?.x || 0, y: +pose?.y || 0, z: +pose?.z || 0, rot: +pose?.rot || 0 };
  const [lx, ly] = rot2(A.x - p.x, A.y - p.y, -p.rot);
  const lz = A.z - p.z;
  const rot = norm180(p.rot + dtheta);
  const [rx, ry] = rot2(lx, ly, rot);
  const r6 = (v) => Math.round(v * 1e6) / 1e6;
  return {
    pose: { x: r6(C.x - rx), y: r6(C.y - ry), z: r6(C.z - lz), rot: r6(rot), scale: +pose?.scale > 0 ? +pose.scale : 1 },
    dtheta: r6(dtheta),
    opposite: false,
  };
}

// ---------------- panel ----------------
const NUM = (v) => {
  const n = Number(String(v ?? "").replace(",", "."));
  return Number.isFinite(n) ? n : 0;
};
// i18n: window.t (common.js) with the English text as fallback
const tt = (k, fb, v) =>
  typeof window !== "undefined" && typeof window.t === "function"
    ? window.t(k, fb, v)
    : v ? String(fb).replace(/\{(\w+)\}/g, (m, x) => (v[x] != null ? String(v[x]) : m)) : fb;
const escH = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (v) => (Math.abs(v) < 1e-9 ? "0" : String(Math.round(v * 1000) / 1000));
const ZERO_POSE = Object.freeze({ x: 0, y: 0, z: 0, rot: 0, scale: 1 }); // native placement
// Repositioned-model marker; Settings > Models (main.js) uses the same symbol.
export const REPOSITIONED_MARK = "✥"; // ✥ (four teardrop-spoked asterisk)

// Section caption inside the dock body
const secTitle = (key, fb) =>
  `<div class="text-[10px] font-semibold uppercase tracking-wide text-slate-400" data-i18n="${key}">${escH(tt(key, fb))}</div>`;
// Teal outline action button (interactive picking tools)
const toolBtn = (attr, key, fb, tipKey, tipFb) =>
  `<button ${attr} class="flex-1 px-2 py-1.5 rounded border border-teal-300 text-teal-700 font-semibold hover:bg-teal-50" title="${escH(tt(tipKey, tipFb))}" data-i18n-title="${tipKey}" data-i18n="${key}">${escH(tt(key, fb))}</button>`;

// Builds the dock once: header, scrollable body, fixed footer.
function ensureDock() {
  let el = document.getElementById("coo-pos-dock");
  if (el) return el;
  el = document.createElement("div");
  el.id = "coo-pos-dock";
  el.setAttribute("data-viewer-theme", "");
  el.setAttribute("data-viewer-data-theme", "");
  el.setAttribute("data-viewer-coordination-theme", "");
  el.className = "clash-nav-popup closed";
  el.innerHTML = `
    <div class="properties-popup-header shrink-0">
      <div class="flex items-center gap-2 min-w-0">
        <button data-back class="hidden prop-popup-close" title="${escH(tt("posBackTip", "Back to Settings > Models. Unsaved moves are discarded."))}" data-i18n-title="posBackTip" aria-label="${escH(tt("posBackTip", "Back to Settings > Models. Unsaved moves are discarded."))}" data-i18n-aria="posBackTip"><i data-lucide="arrow-left" class="w-4 h-4"></i></button>
        <span class="text-sm font-bold text-slate-800 truncate" data-i18n="posTitle">${escH(tt("posTitle", "Model position"))}</span>
      </div>
      <button data-close title="${escH(tt("posClose", "Close"))}" data-i18n-title="posClose" class="prop-popup-close"><i data-lucide="x" class="w-4 h-4"></i></button>
    </div>
    <div class="flex-1 min-h-0 overflow-y-auto px-3 py-2 space-y-3 text-[11px]">
      <label class="block">
        <span class="text-slate-500 font-medium" data-i18n="posModel">${escH(tt("posModel", "Model"))}</span>
        <span data-dirty class="hidden ml-1 px-1 rounded bg-amber-100 text-amber-800 font-semibold" data-i18n="posUnsaved">${escH(tt("posUnsaved", "Unsaved"))}</span>
        <select data-model class="mt-0.5 w-full px-2 py-1.5 border border-slate-200 rounded text-xs bg-white"></select>
      </label>
      <div class="space-y-1.5">
        ${secTitle("posSecPlace", "Quick placement")}
        <select data-copy class="w-full px-2 py-1.5 border border-slate-200 rounded text-xs bg-white" title="${escH(tt("posCopyTip", "Copy X, Y, Z and rotation from a repositioned model. Exact when both files share the same native coordinates. Scale is kept."))}" data-i18n-title="posCopyTip"></select>
      </div>
      <div class="space-y-1.5">
        ${secTitle("posSecInteractive", "Interactive")}
        <div class="flex items-center gap-1.5">
          <span class="text-slate-500" data-i18n="posGizmo">${escH(tt("posGizmo", "Gizmo"))}</span>
          <div class="flex rounded border border-slate-200 overflow-hidden w-max" title="${escH(tt("posGizmoTip", "Gizmo mode"))}" data-i18n-title="posGizmoTip">
            <button data-gmode="translate" class="px-2 py-0.5" data-i18n="posMove">${escH(tt("posMove", "Move"))}</button>
            <button data-gmode="rotate" class="px-2 py-0.5 border-l border-slate-200" data-i18n="posRotate">${escH(tt("posRotate", "Rotate"))}</button>
          </div>
        </div>
        <div class="flex items-center gap-1.5">
          ${toolBtn("data-corner", "posCorner", "Move - Corner", "posCornerTip", "Pick a corner on this model, then the goal corner. Translation only; corners snap while hovering.")}
          ${toolBtn("data-twopt", "posTwoPt", "Align - 2 faces", "posTwoPtTip", "Pick a face on this model, then the goal face. The model rotates in plan so the faces align; the picked points meet. Vertical-ish faces only.")}
        </div>
      </div>
      <div class="space-y-1.5">
        ${secTitle("posSecCoords", "Coordinates")}
        <div class="grid grid-cols-4 gap-1.5">
          ${["x", "y", "z"].map((k) => `
          <label class="flex flex-col gap-0.5 min-w-0">
            <span class="text-slate-500">${k.toUpperCase()} (m)</span>
            <input data-f="${k}" type="number" step="0.001" class="w-full px-1.5 py-1 border border-slate-200 rounded text-right text-xs">
          </label>`).join("")}
          <label class="flex flex-col gap-0.5 min-w-0">
            <span class="text-slate-500" data-i18n="posRotZ">${escH(tt("posRotZ", "Rot Z (°)"))}</span>
            <input data-f="rot" type="number" step="0.01" class="w-full px-1.5 py-1 border border-slate-200 rounded text-right text-xs">
          </label>
        </div>
        <details data-advanced class="group">
          <summary class="cursor-pointer text-slate-500 select-none flex items-center gap-1"><span class="inline-block transition-transform group-open:rotate-90">&#9656;</span><span data-i18n="posAdvanced">${escH(tt("posAdvanced", "Advanced: scale"))}</span></summary>
          <div class="flex items-end gap-1.5 mt-1.5">
            <label class="flex flex-col gap-0.5 w-24 shrink-0">
              <span class="text-slate-500" data-i18n="posScale">${escH(tt("posScale", "Scale"))}</span>
              <input data-f="scale" type="number" step="any" min="0" class="w-full px-1.5 py-1 border border-slate-200 rounded text-right text-xs">
            </label>
            <select data-scale-preset class="flex-1 min-w-0 px-1.5 py-1 border border-slate-200 rounded text-xs bg-white" title="${escH(tt("posScaleTip", "Wrong length unit in the file: scale the model about its IFC origin"))}" data-i18n-title="posScaleTip">
              <option value="">${escH(tt("posScaleUnit", "Unit fix…"))}</option>
              <option value="1">×1</option>
              <option value="0.001">×0.001 (mm → m)</option>
              <option value="0.01">×0.01 (cm → m)</option>
              <option value="0.1">×0.1 (dm → m)</option>
              <option value="10">×10</option>
              <option value="100">×100</option>
              <option value="1000">×1000 (m → mm)</option>
              <option value="0.3048">×0.3048 (ft → m)</option>
              <option value="0.0254">×0.0254 (in → m)</option>
            </select>
          </div>
        </details>
      </div>
      <div class="space-y-1.5">
        ${secTitle("posSecAlign", "Align models")}
        <button data-view class="w-full px-2 py-1.5 rounded border border-slate-300 text-slate-600 hover:bg-slate-50" title="${escH(tt("posViewTip", "Place this model beside the main model, on the same base level, on the right as seen from the camera. Then refine with Move - Corner."))}" data-i18n-title="posViewTip" data-i18n="posView">${escH(tt("posView", "Place next to main model"))}</button>
        <div data-pyr class="space-y-1.5">
          <button data-pyr-align class="w-full px-2 py-1.5 rounded border border-slate-300 text-slate-600 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-1.5">
            <span data-pyr-spin class="v3d-spinner shrink-0" style="display:none"></span>
            <span data-i18n="posAlignPyramid">${escH(tt("posAlignPyramid", "Align by Pyramid"))}</span>
          </button>
          <div data-pyr-pick class="hidden space-y-1">
            <label class="flex items-center gap-1.5 min-w-0">
              <span class="w-11 shrink-0 text-slate-500" data-i18n="posPyramidOrigin">${escH(tt("posPyramidOrigin", "Origin"))}</span>
              <select data-pyr-model class="flex-1 min-w-0 px-2 py-1 border border-slate-200 rounded text-xs bg-white" title="${escH(tt("posPyramidFromTip", "Pyramid of this model"))}" data-i18n-title="posPyramidFromTip"></select>
            </label>
            <label class="flex items-center gap-1.5 min-w-0">
              <span class="w-11 shrink-0 text-slate-500" data-i18n="posPyramidGoal">${escH(tt("posPyramidGoal", "Goal"))}</span>
              <select data-pyr-main class="flex-1 min-w-0 px-2 py-1 border border-slate-200 rounded text-xs bg-white" title="${escH(tt("posPyramidToTip", "Goal Pyramid"))}" data-i18n-title="posPyramidToTip"></select>
            </label>
          </div>
          <label class="flex items-center gap-1.5 text-slate-600 select-none">
            <input data-pyr-xy type="checkbox">
            <span data-i18n="posPyramidXYOnly">${escH(tt("posPyramidXYOnly", "Plan position only (XY)"))}</span>
          </label>
          <div class="space-y-1">
            <div data-pyr-pair class="hidden space-y-1"></div>
            <div data-pyr-info class="text-slate-500 whitespace-pre-line"></div>
          </div>
        </div>
      </div>
    </div>
    <div class="shrink-0 border-t border-slate-200 px-3 py-2 space-y-1.5 text-[11px]">
      <div class="flex items-center gap-1.5">
        <div data-hint class="flex-1 text-slate-600 min-h-[16px]"></div>
        <button data-flip class="hidden px-2 py-1 rounded border border-amber-300 text-amber-700 font-semibold hover:bg-amber-50" title="${escH(tt("posFlipTip", "Rotate the result by 180° (align facing walls instead of parallel ones)"))}" data-i18n-title="posFlipTip" data-i18n="posFlip">${escH(tt("posFlip", "Flip 180"))}</button>
        <button data-pickcancel class="hidden px-2 py-1 rounded border border-slate-300 text-slate-600 hover:bg-slate-50" data-i18n="btnCancel">${escH(tt("btnCancel", "Cancel"))}</button>
      </div>
      <div class="flex items-center gap-1.5">
        <button data-reset class="px-2 py-1.5 rounded border border-slate-300 text-slate-600 hover:bg-slate-50 hover:text-red-700" title="${escH(tt("posResetTip", "Back to the model's native placement"))}" data-i18n-title="posResetTip" data-i18n="posReset">${escH(tt("posReset", "Reset"))}</button>
        <button data-apply class="flex-1 px-2 py-1.5 rounded bg-blue-600 text-white font-semibold hover:bg-blue-700 disabled:opacity-40" data-i18n="posApply">${escH(tt("posApply", "Apply"))}</button>
      </div>
      <p class="text-slate-400 leading-snug" data-i18n="posFooter">${escH(tt("posFooter", "Moves are previews until Apply. Closing discards them."))}</p>
    </div>`;
  document.body.appendChild(el);
  // header icons (Lucide, same button style as the Settings close)
  try { window.lucide?.createIcons?.(); } catch (err) { console.warn("[coo] position icons failed", err); }
  return el;
}

/**
 * Downloads the project workbook (INFO, EXPECTED MODELS with poses,
 * CONTACTS). Called from Settings > Models. Returns a status message.
 */
export function exportProjectConfig() {
  const cp = window.__cooProject;
  const XLSX = window.XLSX;
  if (!XLSX || !cp?.currentName) return tt("posHintNoProject", "No project open yet.");
  try {
    const wb = cp.exportProjectWorkbook(XLSX);
    if (!wb) return tt("posHintExportFailed", "Export failed.");
    const info = cp.getInfo?.() || {};
    const stem = String(info.number || cp.currentName || "project").replace(/[^\w.-]+/g, "_");
    XLSX.writeFile(wb, `${stem}_project.xlsx`);
    return tt("posHintExported", "Project configuration exported.");
  } catch (err) {
    return tt("posHintExportFailedMsg", "Export failed: {msg}", { msg: err?.message || err });
  }
}

export function initCooPosition() {
  if (window.__cooTogglePosition) return window.__cooTogglePosition;
  const dock = ensureDock();
  const $ = (s) => dock.querySelector(s);
  const sel = $("[data-model]");
  const hint = $("[data-hint]");
  const flipBtn = $("[data-flip]");
  const cancelBtn = $("[data-pickcancel]");
  const copySel = $("[data-copy]");
  const applyBtn = $("[data-apply]");
  const backBtn = $("[data-back]");
  const dirtyBadge = $("[data-dirty]");
  let currentId = null;
  let origin = null; // "models" when opened from Settings > Models (back target)
  let gmode = "translate";
  let lastAlign = null; // { A, n1, C, n2, basePose } for Flip 180
  let picking = false;
  let baseline = null; // persisted pose of currentId when selected (discard target)

  const posesDiffer = (a, b) => {
    if (!a || !b) return !!a !== !!b;
    const sc = (p) => (+p.scale > 0 ? +p.scale : 1);
    return ["x", "y", "z", "rot"].some((k) => Math.abs((+a[k] || 0) - (+b[k] || 0)) > 1e-6) || Math.abs(sc(a) - sc(b)) > 1e-9;
  };
  // unsaved preview -> back to the last persisted pose
  const discardStaged = () => {
    if (!currentId || !baseline) return;
    const now = window.__cooPose?.get?.(currentId);
    if (now && posesDiffer(now, baseline)) window.__cooPose?.stage?.(currentId, baseline);
  };

  const isOpen = () => !dock.classList.contains("closed");
  const setHint = (t) => { hint.textContent = t || ""; };
  const syncBtn = () => {
    const b = document.getElementById("coo-btn-position");
    if (b) b.toggleAttribute("active", isOpen());
  };
  const models = () => window.__cooModels?.list?.() || [];

  // Saved pose differs from the native placement (move, rotation or scale).
  // The current model is judged by its baseline, so a preview does not mark it.
  function isRepositioned(id) {
    const p = id === currentId && baseline ? baseline : window.__cooPose?.get?.(id);
    return !!p && posesDiffer(p, ZERO_POSE);
  }
  // Native <option> holds text only: the marker is a Unicode symbol.
  function modelLabel(m) {
    return `${isRepositioned(m.id) ? REPOSITIONED_MARK + " " : ""}[${m.tag || "-"}] - ${m.fileName || m.id}`;
  }
  function renderModelLabels() {
    for (const o of sel.options) {
      const m = models().find((x) => x.id === o.value);
      if (m) o.textContent = modelLabel(m);
    }
  }
  function renderModels() {
    const list = models();
    const prev = currentId;
    sel.innerHTML = "";
    for (const m of list) {
      const o = document.createElement("option");
      o.value = m.id;
      o.textContent = modelLabel(m);
      sel.appendChild(o);
    }
    if (!list.length) { currentId = null; return; }
    const keep = list.find((m) => m.id === prev) || list.find((m) => m.active) || list[0];
    currentId = keep.id;
    sel.value = currentId;
  }
  function renderFields() {
    const p = currentId ? window.__cooPose?.get?.(currentId) : null;
    for (const k of ["x", "y", "z", "rot", "scale"]) {
      const inp = $(`[data-f="${k}"]`);
      const v = k === "scale" ? (p ? (+p.scale > 0 ? +p.scale : 1) : null) : p?.[k];
      if (inp && document.activeElement !== inp) {
        inp.value = p ? (k === "scale" ? String(v) : fmt(v)) : "";
        inp.dataset.shown = inp.value; // typed edits are detected against this
      }
      if (inp) inp.disabled = !p;
    }
    const sp = $("[data-scale-preset]");
    if (sp) { sp.value = ""; sp.disabled = !p; }
    dock.querySelectorAll("[data-reset],[data-view],[data-twopt],[data-corner]")
      .forEach((b) => { b.disabled = !currentId; });
    renderCopy();
    renderDirty();
    renderModelLabels();
  }
  // Unsaved = a staged preview differs from the persisted pose, or a field
  // was typed into without Apply. Drives the badge and the Apply button.
  function isDirty() {
    if (!currentId) return false;
    const now = window.__cooPose?.get?.(currentId);
    if (baseline && now && posesDiffer(now, baseline)) return true;
    return [...dock.querySelectorAll("[data-f]")].some((inp) => inp.value !== (inp.dataset.shown ?? inp.value));
  }
  function renderDirty() {
    const dirty = isDirty();
    dirtyBadge.classList.toggle("hidden", !dirty);
    applyBtn.disabled = !dirty;
  }
  // "Copy from" lists the other loaded models that were moved or rotated
  // (a scale-only unit fix has no position worth copying).
  function renderCopy() {
    const moved = models().filter((m) => {
      const p = m.id !== currentId && window.__cooPose?.get?.(m.id);
      return p && posesDiffer({ ...p, scale: 1 }, ZERO_POSE);
    });
    const head = moved.length ? tt("posCopyFrom", "Copy position from…") : tt("posCopyNone", "Copy from: no repositioned model yet");
    copySel.innerHTML = `<option value="">${escH(head)}</option>` +
      moved.map((m) => `<option value="${escH(m.id)}">${escH(`[${m.tag || "-"}] - ${m.fileName || m.id}`)}</option>`).join("");
    copySel.value = "";
    copySel.disabled = !currentId || !moved.length;
  }
  function renderBack() {
    backBtn.classList.toggle("hidden", origin !== "models");
  }
  function renderGmode() {
    dock.querySelectorAll("[data-gmode]").forEach((b) => {
      const on = b.dataset.gmode === gmode;
      b.classList.toggle("bg-slate-800", on);
      b.classList.toggle("text-white", on);
    });
  }
  function readFields() {
    const p = {};
    for (const k of ["x", "y", "z", "rot"]) p[k] = NUM($(`[data-f="${k}"]`)?.value);
    const s = NUM($(`[data-f="scale"]`)?.value);
    p.scale = s > 0 ? s : 1;
    return p;
  }
  function attachGizmo() {
    if (!isOpen()) return;
    window.__cooPose?.gizmo?.(currentId || null, gmode);
  }
  function selectModel(id) {
    discardStaged(); // switching models drops the previous model's preview
    currentId = id || null;
    baseline = currentId ? window.__cooPose?.get?.(currentId) : null;
    if (sel.value !== String(currentId || "")) sel.value = currentId || "";
    lastAlign = null;
    flipBtn.classList.add("hidden");
    renderFields();
    attachGizmo();
    refreshPyramids();
  }

  // ---- open / close ----
  // opts.from: "models" shows the back button (return to Settings > Models)
  const open = (opts) => {
    origin = opts?.from === "models" ? "models" : null;
    renderBack();
    document.getElementById("nav-viewer")?.click();
    // one left panel at a time: closes Settings / Clash review if open.
    // NOTE: claim BEFORE removing "closed" — showSection (triggered by the
    // nav click above) closes the current dock holder, so claiming first
    // would get this panel closed by its own opening sequence.
    window.__leftDock?.claim?.("position", close);
    dock.classList.remove("closed");
    renderModels();
    baseline = currentId ? window.__cooPose?.get?.(currentId) : null;
    renderGmode();
    renderFields();
    attachGizmo();
    setHint(currentId ? tt("posHintPreview", "Moves are previews. Apply to save.") : tt("posHintLoad", "Load a model first."));
    syncBtn();
    refreshPyramids();
  };
  const close = () => {
    if (picking) cancelPick();
    discardStaged(); // only Apply persists; leaving the panel reverts
    dock.classList.add("closed");
    window.__cooPose?.gizmo?.(null);
    window.__leftDock?.release?.("position");
    renderFields();
    syncBtn();
  };
  // leaving the viewer (any other module/section) closes and discards
  const viewerSection = document.getElementById("viewer-3d-section");
  if (viewerSection && "MutationObserver" in window) {
    const hiddenNow = () =>
      viewerSection.classList.contains("hidden") ||
      viewerSection.style.display === "none";
    new window.MutationObserver(() => {
      if (isOpen() && hiddenNow()) close();
    }).observe(viewerSection, { attributes: true, attributeFilter: ["class", "style"] });
  }
  // id: open (or stay open) on that model, e.g. from the far-away notice
  window.__cooTogglePosition = (id, opts) => {
    if (id) {
      if (!isOpen()) open(opts);
      if (models().some((m) => m.id === id) && currentId !== id) selectModel(id);
      setHint(tt("posHintPreview", "Moves are previews. Apply to save."));
      return true;
    }
    if (isOpen()) { close(); return false; }
    open(opts);
    return true;
  };
  window.__cooExportProjectConfig = exportProjectConfig;

  // ---- two-point alignment ----
  function cancelPick() {
    picking = false;
    window.__cooPose?.pickCancel?.();
    cancelBtn.classList.add("hidden");
    setHint(tt("posHintAlignCancelled", "Alignment cancelled."));
    attachGizmo();
  }
  async function twoFace() {
    if (!currentId || picking) return;
    const pose = window.__cooPose;
    if (!pose?.pickPoints) { setHint(tt("posHintNoPick", "Picking unavailable.")); return; }
    picking = true;
    lastAlign = null;
    flipBtn.classList.add("hidden");
    cancelBtn.classList.remove("hidden");
    try {
      setHint(tt("posHintPickFace", "Pick a face on the model to move."));
      const [srcHit] = await pose.pickPoints(1);
      if (!picking) return;
      setHint(tt("posHintGoalFace", "Pick the goal face."));
      const [dstHit] = await pose.pickPoints(1);
      if (!picking) return;
      if (!srcHit?.normal || !dstHit?.normal) { setHint(tt("posHintNoNormal", "No face normal at that pick, try again.")); return; }
      const basePose = pose.get(currentId);
      lastAlign = { A: srcHit.ifc, n1: srcHit.normal, C: dstHit.ifc, n2: dstHit.normal, basePose };
      applyAlign(false);
    } catch (err) {
      if (picking) setHint(err?.message === "escape" ? tt("posHintAlignCancelled", "Alignment cancelled.") : tt("posHintAlignFailed", "Alignment failed: {msg}", { msg: err?.message || err }));
    } finally {
      picking = false;
      cancelBtn.classList.add("hidden");
      attachGizmo();
    }
  }
  async function moveCorner() {
    if (!currentId || picking) return;
    const pose = window.__cooPose;
    if (!pose?.pickPoints) { setHint(tt("posHintNoPick", "Picking unavailable.")); return; }
    picking = true;
    lastAlign = null;
    flipBtn.classList.add("hidden");
    cancelBtn.classList.remove("hidden");
    try {
      setHint(tt("posHintPickCorner", "Pick a corner on the model to move (corners snap)."));
      const [srcHit] = await pose.pickPoints(1, { snap: true });
      if (!picking) return;
      setHint(tt("posHintGoalCorner", "Pick the goal corner."));
      const [dstHit] = await pose.pickPoints(1, { snap: true });
      if (!picking) return;
      const base = pose.get(currentId);
      const r6 = (v) => Math.round(v * 1e6) / 1e6;
      pose.stage(currentId, {
        x: r6(base.x + (dstHit.ifc.x - srcHit.ifc.x)),
        y: r6(base.y + (dstHit.ifc.y - srcHit.ifc.y)),
        z: r6(base.z + (dstHit.ifc.z - srcHit.ifc.z)),
        rot: base.rot,
        scale: base.scale,
      });
      renderFields();
      setHint(tt("posHintCornerMoved", "Corner moved onto the goal (preview). Apply to save."));
    } catch (err) {
      if (picking) setHint(err?.message === "escape" ? tt("posHintMoveCancelled", "Move cancelled.") : tt("posHintMoveFailed", "Move failed: {msg}", { msg: err?.message || err }));
    } finally {
      picking = false;
      cancelBtn.classList.add("hidden");
      attachGizmo();
    }
  }
  function applyAlign(flip) {
    if (!lastAlign || !currentId) return;
    const { A, n1, C, n2, basePose } = lastAlign;
    const res = solveTwoFace(basePose, A, n1, C, n2, { flip });
    if (!res) { setHint(tt("posHintHorizontal", "Faces too horizontal for a plan rotation, pick vertical faces.")); return; }
    window.__cooPose.stage(currentId, res.pose); // preview; Apply saves
    renderFields();
    setHint(tt("posHintRotated", "Rotated {deg}° to align the faces (preview). Apply to save.", { deg: fmt(res.dtheta) }));
    flipBtn.classList.remove("hidden");
    flipBtn.dataset.flipped = flip ? "1" : "";
  }

  // ---- Align by Pyramid ----
  const pyrBtn = $("[data-pyr-align]");
  const pyrPick = $("[data-pyr-pick]");
  const pyrModelSel = $("[data-pyr-model]");
  const pyrMainSel = $("[data-pyr-main]");
  const pyrXY = $("[data-pyr-xy]");
  const pyrInfo = $("[data-pyr-info]");
  const pyrPair = $("[data-pyr-pair]");
  const pyrSpin = $("[data-pyr-spin]");
  // one Pyramid as a badge on its own line: discipline tag, then the name
  const pyrBadge = (tag, name, tip) =>
    `<div class="min-w-0"><span class="inline-flex max-w-full items-center gap-1 px-1.5 py-0.5 rounded border border-slate-200 bg-slate-100 text-slate-700" title="${escH(tip)}">` +
    `<span class="font-semibold shrink-0">[${escH(tag || "-")}]</span><span class="truncate">${escH(name)}</span></span></div>`;
  // The picked pair as badges. Off since the Origin / Goal lists show the
  // same; kept for a later use (set SHOW_PAIR_BADGES to bring them back).
  const SHOW_PAIR_BADGES = false;
  const renderPair = (mine, target) => {
    pyrPair.classList.toggle("hidden", !SHOW_PAIR_BADGES || !mine || !target);
    pyrPair.innerHTML = mine && target
      ? pyrBadge(models().find((m) => m.id === currentId)?.tag, mine.name, tt("posPyramidFromTip", "Pyramid of this model")) +
        pyrBadge(target.tag, target.p.name, tt("posPyramidToTip", "Goal Pyramid"))
      : "";
  };
  // busy: spinner in the button while Pyramids are scanned (background worker)
  const pyrBusy = (on) => { pyrSpin.style.display = on ? "inline-block" : "none"; };
  const fmtLen = (m) => {
    const a = Math.abs(m);
    return a >= 1000 ? (m / 1000).toFixed(2) + " km" : a >= 1 ? m.toFixed(2) + " m" : (m * 100).toFixed(1) + " cm";
  };
  // pyr.mine: this model's Pyramids; pyr.targets: [{ modelId, label, p }]
  // over the other models (main model first); pyr.plan: last planned move
  const pyr = { scanToken: 0, planToken: 0, mine: [], targets: [], plan: null, reason: "" };
  const pyrOff = (reason) => {
    pyr.plan = null;
    pyr.reason = reason || "";
    pyrBtn.disabled = true;
    pyrBtn.title = pyr.reason || tt("posAlignPyramidTip", "Move this model so its Pyramid matches the main model's Pyramid.");
    pyrInfo.textContent = pyr.reason;
    renderPair(null, null);
  };
  const targetOf = () => pyr.targets[Number(pyrMainSel.value)] || null;
  const mineOf = () => pyr.mine.find((p) => String(p.id) === pyrModelSel.value) || null;

  // rescan both sides (cached by the bridge), rebuild the pick lists
  async function refreshPyramids() {
    const token = ++pyr.scanToken;
    pyr.planToken++; // a plan still running belongs to the old lists
    if (!isOpen() || !currentId || !window.__cooPose?.pyramids) { pyrBusy(false); pyrOff(""); return; }
    pyrOff(tt("posPyramidLooking", "Looking for Pyramids..."));
    pyrPick.classList.add("hidden"); // back once this model's pair is known
    pyrBusy(true);
    const others = models().filter((m) => m.id !== currentId && m.visible !== false);
    // the main model (active) leads the target list
    others.sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0));
    let mine, theirs;
    try {
      [mine, ...theirs] = await Promise.all([currentId, ...others.map((m) => m.id)].map((id) => window.__cooPose.pyramids(id)));
    } finally {
      if (token === pyr.scanToken) pyrBusy(false);
    }
    if (token !== pyr.scanToken) return;
    pyr.mine = mine.pyramids || [];
    pyr.targets = [];
    others.forEach((m, i) => {
      for (const p of theirs[i].pyramids || []) pyr.targets.push({ modelId: m.id, tag: m.tag, label: `[${m.tag || "-"}]-${p.name}`, p });
    });
    if (mine.status === "noifc") { pyrOff(tt("posPyramidNoIfc", "No IFC source to scan")); return; }
    if (!pyr.mine.length) { pyrOff(tt("posPyramidNoneModel", "No Pyramid in this model")); return; }
    if (!pyr.targets.length) { pyrOff(tt("posPyramidNoneMain", "No Pyramid in main model")); return; }
    // default pair: within the first target model (the main one)
    const firstModel = pyr.targets[0].modelId;
    const pair = pairPyramids(pyr.mine, pyr.targets.filter((t) => t.modelId === firstModel).map((t) => t.p));
    const myTag = models().find((m) => m.id === currentId)?.tag || "-";
    pyrModelSel.innerHTML = pyr.mine.map((p) => `<option value="${p.id}">${escH(`[${myTag}]-${p.name}`)}</option>`).join("");
    pyrMainSel.innerHTML = pyr.targets.map((t, i) => `<option value="${i}">${escH(t.label)}</option>`).join("");
    pyrModelSel.value = String(pair.model.id);
    pyrMainSel.value = String(pyr.targets.findIndex((t) => t.modelId === firstModel && t.p === pair.main));
    // Origin / Goal always shown once a pair exists: they name the pair, and
    // a choice on either side is always asked (best pair preselected)
    pyrPick.classList.remove("hidden");
    await planPyramids();
  }

  // plan the move for the picked pair; enable only when it lands on paper
  async function planPyramids() {
    const token = ++pyr.planToken;
    const mine = mineOf(), target = targetOf();
    if (!currentId || !mine || !target) return;
    let plan;
    try {
      plan = await window.__cooPose.pyramidPlan(currentId, {
        pyramidId: mine.id, targetId: target.modelId, targetPyramidId: target.p.id, xyOnly: pyrXY.checked,
      });
    } catch (err) {
      // a failed plan must not leave an old move enabled
      console.warn("[coo] Pyramid plan failed", err);
      if (token === pyr.planToken) pyrOff(tt("posHintAlignFailed", "Alignment failed: {msg}", { msg: err?.message || err }));
      return;
    }
    if (token !== pyr.planToken) return;
    if (!plan || plan.error) { pyrOff(tt("posPyramidNoneMain", "No Pyramid in main model")); return; }
    pyr.plan = plan;
    // under the pair badges: height and rotation differences
    const lines = [tt("posPyramidDz", "Height difference: {d}", { d: fmtLen(plan.dz) })];
    if (plan.rotWarn) lines.push(tt("posPyramidRotWarn", "Rotation differs by {a}°. Not corrected.", { a: fmt(plan.rotDiff) }));
    if (!plan.lands) {
      pyrOff(tt("posPyramidStillFar", "Pyramids found, but the model would still be far away"));
      renderPair(mine, target);
      pyrInfo.textContent = lines.concat(pyr.reason).join("\n");
      return;
    }
    pyr.reason = "";
    pyrBtn.disabled = false;
    pyrBtn.title = tt("posAlignPyramidTip", "Move this model so its Pyramid matches the main model's Pyramid.");
    renderPair(mine, target);
    pyrInfo.textContent = lines.join("\n");
  }

  function alignByPyramid() {
    const plan = pyr.plan;
    if (!currentId || !plan || !plan.lands) return;
    window.__cooPose.stage(currentId, plan.pose); // preview; Apply saves
    renderFields();
    const msg = tt("posPyramidMoved", "Moved {d} to match the Pyramids (preview). Apply to save.", { d: fmtLen(plan.distance) });
    setHint(plan.rotWarn ? msg + " " + tt("posPyramidRotWarn", "Rotation differs by {a}°. Not corrected.", { a: fmt(plan.rotDiff) }) : msg);
  }

  // ---- wiring ----
  pyrBtn.addEventListener("click", alignByPyramid);
  pyrModelSel.addEventListener("change", planPyramids);
  pyrMainSel.addEventListener("change", planPyramids);
  pyrXY.addEventListener("change", planPyramids);
  window.addEventListener("coo-pyramid-keywords", () => { if (isOpen()) refreshPyramids(); });
  $("[data-close]").addEventListener("click", close);
  sel.addEventListener("change", () => selectModel(sel.value));
  dock.querySelectorAll("[data-gmode]").forEach((b) => b.addEventListener("click", () => {
    gmode = b.dataset.gmode;
    renderGmode();
    window.__cooPose?.gizmoMode?.(gmode);
  }));
  applyBtn.addEventListener("click", () => {
    if (!currentId) return;
    const p = window.__cooPose?.set?.(currentId, readFields()); // persists
    baseline = p || readFields();
    // a focused field keeps its typed text: mark it as saved too
    dock.querySelectorAll("[data-f]").forEach((inp) => { inp.dataset.shown = inp.value; });
    renderFields();
    setHint(tt("posHintSaved", "Position saved to the project."));
  });
  $("[data-reset]").addEventListener("click", () => {
    if (!currentId) return;
    window.__cooPose?.stage?.(currentId, { x: 0, y: 0, z: 0, rot: 0, scale: 1 }); // preview
    renderFields();
    setHint(tt("posHintNative", "Native placement (preview). Apply to save."));
  });
  $("[data-view]").addEventListener("click", () => {
    if (!currentId) return;
    const r = window.__cooPose?.moveIntoView?.(currentId);
    renderFields();
    setHint(r ? tt("posHintInView", "Placed next to the main model (preview). Refine with Move - Corner, then Apply.") : tt("posHintNothing", "Nothing to align to yet."));
  });
  // unit fix: preview the scale (Apply saves), position kept
  $("[data-scale-preset]").addEventListener("change", (e) => {
    const v = Number(e.target.value);
    if (!currentId || !(v > 0)) return;
    const cur = window.__cooPose?.get?.(currentId) || {};
    window.__cooPose?.stage?.(currentId, { ...cur, scale: v });
    renderFields();
    setHint(tt("posHintScaled", "Scaled ×{s} (preview). Apply to save.", { s: v }));
  });
  $("[data-twopt]").addEventListener("click", twoFace);
  $("[data-corner]").addEventListener("click", moveCorner);
  cancelBtn.addEventListener("click", cancelPick);
  flipBtn.addEventListener("click", () => applyAlign(flipBtn.dataset.flipped !== "1"));
  dock.querySelectorAll("[data-f]").forEach((inp) => {
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") applyBtn.click();
    });
    inp.addEventListener("input", renderDirty);
  });
  // back to Settings > Models; leaving discards unsaved moves like close
  backBtn.addEventListener("click", () => {
    close();
    window.__openModelsSettings?.();
  });
  // copy another model's pose (preview; Apply saves). Scale stays: a unit
  // fix belongs to this file, and the pivot is each file's IFC origin.
  copySel.addEventListener("change", () => {
    const srcId = copySel.value;
    if (!currentId || !srcId) return;
    const src = window.__cooPose?.get?.(srcId);
    const cur = window.__cooPose?.get?.(currentId) || {};
    if (!src) return;
    window.__cooPose?.stage?.(currentId, { x: src.x, y: src.y, z: src.z, rot: src.rot, scale: +cur.scale > 0 ? +cur.scale : 1 });
    const name = models().find((m) => m.id === srcId)?.fileName || srcId;
    renderFields();
    setHint(tt("posHintCopied", "Position copied from {name} (preview). Apply to save.", { name }));
  });
  // dynamic option labels are not covered by the data-i18n pass
  document.addEventListener("languageLoaded", () => { if (isOpen()) { renderCopy(); refreshPyramids(); } });

  // live + committed pose changes from the gizmo / other callers
  window.addEventListener("coo-pose-live", (e) => {
    if (!isOpen() || !e.detail || e.detail.id !== currentId) return;
    const p = e.detail.pose;
    for (const k of ["x", "y", "z", "rot"]) {
      const inp = $(`[data-f="${k}"]`);
      if (inp && document.activeElement !== inp) { inp.value = fmt(p[k]); inp.dataset.shown = inp.value; }
    }
  });
  window.addEventListener("coo-pose-changed", () => {
    if (!isOpen()) return;
    renderFields();
    if (mineOf() && targetOf()) planPyramids(); // any pose change moves a Pyramid
  });
  window.addEventListener("coo-models-changed", () => {
    if (!isOpen()) return;
    renderModels();
    renderFields();
    attachGizmo();
    refreshPyramids();
  });

  return window.__cooTogglePosition;
}

if (typeof window !== "undefined" && typeof document !== "undefined" && !window.__cooPositionNoAuto) {
  try { initCooPosition(); } catch (err) { console.warn("[coo] position panel init failed", err); }
}

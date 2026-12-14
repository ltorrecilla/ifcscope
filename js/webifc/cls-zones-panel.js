// ============================================================
// cls-zones-panel.js - clash zones: the Zones card of the clash panel
// ------------------------------------------------------------
// Zones plan S3 (.claude/cls-zones-plan.md). One collapsible card under
// Priority weights (cre-* card style, cls-rules-editor.js):
//   - note when this browser cannot edit (members, packs, tablet) or
//     keeps zones locally (no project)
//   - Show zones switch, New zone, From section box, From selection
//     (+ margin)
//   - one row per zone: colour (classifier palette), name, show / hide, edit (face
//     dots in the view), duplicate, delete
//   - Run scope (S4): Whole model / Selected zones, a tick per zone row.
//     The clash run reads it through the returned scope(); a change
//     fires "cls-zone-scope-changed" (the run card shows the scope).
//
// State: the zone list belongs to cls-zone-share.js (passed in). Display
// choices (Show zones, hidden zones, margin) are this browser's own
// (localStorage). The viewer draws through window.__clsZonesView
// (src/main.js) and reports face drags back with "cls-zone-edited" and
// the end of editing with "cls-zone-edit-end".
// ============================================================

import { ZONE_PALETTE, zoneGeometryFromScene, zoneGeometryAround } from "./cls-zones.js";
import { cdeToast } from "./coo-cde.js";

export const CLS_ZONES_PANEL_BUILD = 4; // v4: zones of the focused clash always drawn ("cls-zone-focus"); v3: colour from the classifier palette (classifier-color-* styles) instead of a free colour input; v2: run scope (Whole model / Selected zones, ticks); v1: first version (zones plan S3)

const SHOWN_KEY = "cls.zonesShown";
const HIDDEN_KEY = "cls.zonesHidden";
const MARGIN_KEY = "cls.zoneMargin";
const SCOPE_KEY = "cls.zoneScope"; // { mode: "all" | "zones", ids: [zone id] }
const STYLE_ID = "cls-zones-style";
const CSS = `
.cre-zone-row{align-items:center}
.cre-zone-row .classifier-color-picker{flex:none}
span.classifier-color-trigger{cursor:default}
.cre-zone-name{flex:1;min-width:0}
span.cre-zone-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cre-zone-tools{justify-content:flex-start;flex-wrap:wrap;border-top:1px solid #f1f5f9}
.cre-zone-show{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:#334155;margin-right:auto;cursor:pointer}
.cre-zone-show .cre-switch{margin:0}
.cre-zone-margin{display:inline-flex;align-items:center;gap:4px;font-size:11px;color:#475569}
.cre-zone-margin .cre-num{width:56px}
.cre-icon-btn.cre-zone-on{color:#2563eb}
.cre-zone-scope{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:8px 12px;font-size:12px;color:#334155;border-top:1px solid #f1f5f9}
.cre-zone-scope .cre-opt-label{margin-right:4px}
.cre-zone-tick{flex:none;width:14px;height:14px;margin:0;accent-color:#0f172a;cursor:pointer}
html.dark .cre-zone-scope{color:#e5e5e5;border-color:#404040}
html.dark .cre-zone-tick{accent-color:#60a5fa}
html.dark .cre-zone-tools{border-color:#404040}
html.dark .cre-zone-show,html.dark .cre-zone-margin{color:#d4d4d4}
html.dark .cre-icon-btn.cre-zone-on{color:#60a5fa}
`;
function ensureStyle() {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const s = document.createElement("style");
  s.id = STYLE_ID;
  s.textContent = CSS;
  document.head.appendChild(s);
}

const readJson = (k, d) => {
  try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch { return d; }
};

/**
 * opts: { body, sum, share (cls-zone-share api), t(key, fallback, vars), esc(s) }
 * Returns { render(), scope() }.
 */
export function initClsZonesPanel({ body, sum, share, t, esc }) {
  if (!body || !share) return { render() { }, scope: () => ({ mode: "all", zones: [] }) };
  ensureStyle();
  const view = () => window.__clsZonesView || null;
  const toast = (msg, kind = "info") => cdeToast(msg, kind);

  let shown = localStorage.getItem(SHOWN_KEY) !== "0";
  const hidden = new Set(readJson(HIDDEN_KEY, []).map(String));
  let margin = Number(localStorage.getItem(MARGIN_KEY));
  if (!Number.isFinite(margin) || margin < 0) margin = 0.5;
  let editingId = null;
  let paletteId = null; // zone whose colour palette is open
  let renderLater = false;
  const scopeRaw = readJson(SCOPE_KEY, {});
  let scopeMode = scopeRaw && scopeRaw.mode === "zones" ? "zones" : "all";
  const scopeIds = new Set((scopeRaw && Array.isArray(scopeRaw.ids) ? scopeRaw.ids : []).map(String));
  function saveScope() {
    localStorage.setItem(SCOPE_KEY, JSON.stringify({ mode: scopeMode, ids: [...scopeIds] }));
    window.dispatchEvent(new CustomEvent("cls-zone-scope-changed"));
  }
  /** The run scope now: { mode: "all" } or { mode: "zones", zones: [ticked zones] }. */
  function scope() {
    if (scopeMode !== "zones") return { mode: "all", zones: [] };
    return { mode: "zones", zones: share.list().filter((z) => scopeIds.has(z.id)) };
  }

  // ---- viewer ----
  // zones of the focused clash (cls-panel.js "cls-zone-focus"): drawn even
  // when hidden or with Show zones off
  let focusIds = [];
  function push() {
    view()?.setZones?.(share.list(), { shown, hidden: [...hidden], focus: focusIds });
  }
  function setEditing(id) {
    editingId = id || null;
    view()?.setEditing?.(editingId);
    render();
  }

  // ---- new zones ----
  async function createFrom(kind) {
    const v = view();
    if (!v) return;
    const offset = v.projectOffset?.() || null;
    let geometry = null;
    if (kind === "section") {
      const box = v.sectionBox?.();
      if (!box) { toast(t("clsZoneFromSectionNone", "No section box. Create one first."), "warn"); return; }
      geometry = zoneGeometryFromScene(box, offset);
    } else if (kind === "selection") {
      const boxes = await v.selectionBoxes?.();
      if (!boxes || !boxes.length) { toast(t("clsZoneFromSelectionNone", "Select at least one element first."), "warn"); return; }
      // turned like the building grid, as the section box
      const mb = await v.modelBox?.();
      const rot = mb ? zoneGeometryFromScene(mb, offset)?.rot || 0 : 0;
      geometry = zoneGeometryAround(boxes, { offset, rot, margin });
    } else {
      const mb = await v.modelBox?.();
      if (!mb) { toast(t("clsZoneNoModel", "Load a model first."), "warn"); return; }
      geometry = zoneGeometryFromScene(mb, offset);
    }
    if (!geometry) return;
    const z = share.create(geometry);
    if (z) setEditing(z.id); // stretch it right away
  }

  // ---- rendering ----
  const icon = (name, cls = "") => `<i data-lucide="${name}" class="pointer-events-none ${cls}" style="width:14px;height:14px"></i>`;
  function rowHtml(z, edit) {
    const isHidden = hidden.has(z.id);
    const isEditing = z.id === editingId;
    // the classifier colour picker (classifier-color-* in src/style.css)
    const tip = esc(t("clsZoneColourTip", "Outline colour of this zone"));
    const options = paletteId === z.id
      ? `<div class="classifier-color-palette" role="listbox">${ZONE_PALETTE.map((c) =>
        `<button type="button" data-zcolor="${c}" class="classifier-color-option${c === z.color ? " selected" : ""}" style="--classifier-color:${c}" title="${c}" aria-label="${c}"></button>`).join("")}</div>`
      : "";
    const swatch = `<div class="classifier-color-picker">${edit.ok
      ? `<button type="button" data-zpalette class="classifier-color-trigger" style="--classifier-color:${esc(z.color)}" title="${tip}" aria-label="${tip}"></button>`
      : `<span class="classifier-color-trigger" style="--classifier-color:${esc(z.color)}"></span>`}${options}</div>`;
    const name = edit.ok
      ? `<input type="text" data-zname value="${esc(z.name)}" maxlength="120" class="cre-input cre-zone-name" title="${esc(t("clsZoneNameTip", "Zone name, shared with the project"))}" aria-label="${esc(t("clsZoneName", "Name"))}">`
      : `<span class="cre-name cre-zone-name" title="${esc(z.name)}">${esc(z.name)}</span>`;
    const tools = [
      `<button type="button" data-zvis class="cre-icon-btn" title="${esc(t("clsZoneVisibleTip", "Show or hide this zone"))}">${icon(isHidden ? "eye-off" : "eye")}</button>`,
    ];
    if (edit.ok) {
      tools.push(isEditing
        ? `<button type="button" data-zedit class="cre-btn cre-btn-primary">${icon("check")}${esc(t("clsZoneDone", "Done"))}</button>`
        : `<button type="button" data-zedit class="cre-icon-btn" title="${esc(t("clsZoneEditTip", "Show handles to stretch this zone"))}">${icon("pencil")}</button>`);
      tools.push(`<button type="button" data-zdup class="cre-icon-btn" title="${esc(t("clsZoneDuplicate", "Duplicate"))}">${icon("copy")}</button>`);
      tools.push(`<button type="button" data-zdel class="cre-icon-btn" title="${esc(t("clsZoneDelete", "Delete"))}">${icon("trash-2")}</button>`);
    }
    const tick = scopeMode === "zones"
      ? `<input type="checkbox" data-ztick class="cre-zone-tick"${scopeIds.has(z.id) ? " checked" : ""} title="${esc(t("clsZoneScopeTip", "Selected zones: only elements touching a ticked zone are checked"))}">`
      : "";
    return `<div class="cre-row cre-zone-row${isEditing ? " cre-editing" : ""}" data-zid="${esc(z.id)}">${tick}${swatch}${name}${tools.join("")}</div>` +
      (isEditing ? `<div class="cre-hint">${esc(t("clsZoneEditHint", "Drag a dot to move a face. Press Esc or Done to finish."))}</div>` : "");
  }

  function render() {
    // never rebuild under a name being typed: once it loses focus
    const a = document.activeElement;
    if (a && body.contains(a) && a.matches?.("[data-zname]")) { renderLater = true; return; }
    renderLater = false;
    const zones = share.list();
    const edit = share.canEdit();
    if (paletteId && (!edit.ok || !zones.some((z) => z.id === paletteId))) paletteId = null;
    if (editingId && (!edit.ok || !zones.some((z) => z.id === editingId))) {
      editingId = null;
      view()?.setEditing?.(null);
    }
    if (sum) sum.textContent = `(${zones.length})`;
    const hasView = !!view();
    const create = edit.ok ? `
        <button type="button" data-znew class="cre-btn" title="${esc(t("clsZoneNewTip", "Create a zone around the loaded models"))}"${hasView ? "" : " disabled"}>${icon("plus")}${esc(t("clsZoneNew", "New zone"))}</button>
        <button type="button" data-zsection class="cre-btn" title="${esc(t("clsZoneFromSectionTip", "Create a zone with the size of the current section box"))}"${hasView ? "" : " disabled"}>${icon("box")}${esc(t("clsZoneFromSection", "From section box"))}</button>
        <button type="button" data-zselection class="cre-btn" title="${esc(t("clsZoneFromSelectionTip", "Create a zone around the selected elements"))}"${hasView ? "" : " disabled"}>${icon("box-select")}${esc(t("clsZoneFromSelection", "From selection"))}</button>
        <label class="cre-zone-margin">${esc(t("clsZoneMargin", "Margin"))}<input type="number" data-zmargin min="0" step="0.1" value="${margin}" class="cre-input cre-num">m</label>` : "";
    body.innerHTML = `
      ${edit.text ? `<p class="cre-note">${esc(edit.text)}</p>` : ""}
      <p class="cre-hint">${esc(t("clsZonesHint", "Limit a run to boxes in the model. Every element touching a zone is checked, hidden ones included."))}</p>
      ${zones.length ? `<div class="cre-zone-scope">
        <span class="cre-opt-label">${esc(t("clsZoneScope", "Run scope"))}</span>
        <button type="button" data-zscope="all" class="cre-chip${scopeMode === "all" ? " cre-on" : ""}">${esc(t("clsZoneScopeAll", "Whole model"))}</button>
        <button type="button" data-zscope="zones" class="cre-chip${scopeMode === "zones" ? " cre-on" : ""}" title="${esc(t("clsZoneScopeTip", "Selected zones: only elements touching a ticked zone are checked"))}">${esc(t("clsZoneScopeZones", "Selected zones"))}</button>
      </div>` : ""}
      <div class="cre-tools cre-zone-tools">
        <label class="cre-zone-show" title="${esc(t("clsZonesShowTip", "Show or hide every zone outline in the view"))}">
          <input type="checkbox" role="switch" data-zshow class="cre-switch"${shown ? " checked" : ""}>${esc(t("clsZonesShow", "Show zones"))}
        </label>${create}
      </div>
      ${zones.length ? zones.map((z) => rowHtml(z, edit)).join("") : `<div class="cre-none">${esc(t("clsZonesNone", "No zones yet. Create one, or run the whole model."))}</div>`}`;
    window.lucide?.createIcons?.();
  }

  // ---- input ----
  const zoneOf = (el) => share.get(el.closest("[data-zid]")?.dataset.zid);
  body.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.disabled) return;
    if (b.matches("[data-zscope]")) {
      scopeMode = b.dataset.zscope === "zones" ? "zones" : "all";
      saveScope();
      render();
      return;
    }
    if (b.matches("[data-znew]")) { createFrom("model").catch((err) => console.warn("[cls-zones] new zone", err)); return; }
    if (b.matches("[data-zsection]")) { createFrom("section").catch((err) => console.warn("[cls-zones] section zone", err)); return; }
    if (b.matches("[data-zselection]")) { createFrom("selection").catch((err) => console.warn("[cls-zones] selection zone", err)); return; }
    const z = zoneOf(b);
    if (!z) return;
    if (b.matches("[data-zpalette]")) {
      paletteId = paletteId === z.id ? null : z.id;
      render();
      return;
    }
    if (b.matches("[data-zcolor]")) {
      paletteId = null;
      if (b.dataset.zcolor !== z.color) share.save({ ...z, color: b.dataset.zcolor });
      render();
      return;
    }
    if (b.matches("[data-zvis]")) {
      if (hidden.has(z.id)) hidden.delete(z.id); else hidden.add(z.id);
      localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hidden]));
      push();
      render();
    } else if (b.matches("[data-zedit]")) {
      setEditing(editingId === z.id ? null : z.id);
    } else if (b.matches("[data-zdup]")) {
      share.duplicate(z.id);
    } else if (b.matches("[data-zdel]")) {
      if (!window.confirm(t("clsZoneDeleteConfirm", "Delete the zone \"{name}\"? Earlier runs keep their results.", { name: z.name }))) return;
      if (editingId === z.id) setEditing(null);
      share.remove(z.id);
    }
  });
  body.addEventListener("change", (e) => {
    const el = e.target;
    if (el.matches("[data-zshow]")) {
      shown = el.checked;
      localStorage.setItem(SHOWN_KEY, shown ? "1" : "0");
      push();
      return;
    }
    if (el.matches("[data-zmargin]")) {
      const v = Number(el.value);
      margin = Number.isFinite(v) && v >= 0 ? v : margin;
      localStorage.setItem(MARGIN_KEY, String(margin));
      return;
    }
    const z = zoneOf(el);
    if (!z) return;
    if (el.matches("[data-ztick]")) {
      if (el.checked) scopeIds.add(z.id); else scopeIds.delete(z.id);
      saveScope();
      return;
    }
    if (el.matches("[data-zname]")) {
      const name = el.value.trim();
      if (name && name !== z.name) share.save({ ...z, name });
      else el.value = z.name;
    }
  });
  // an open palette closes on a click elsewhere or Esc
  const closePalette = () => { if (paletteId) { paletteId = null; render(); } };
  document.addEventListener("pointerdown", (e) => {
    if (paletteId && !e.target.closest?.(".cre-zone-row .classifier-color-picker")) closePalette();
  }, true);
  body.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && paletteId) { e.stopPropagation(); closePalette(); return; }
    if (e.key === "Enter" && e.target.matches?.("[data-zname]")) e.target.blur();
  });
  body.addEventListener("focusout", () => {
    if (renderLater) setTimeout(render, 0);
  });

  // the run card shows the scope: zone names and ticks follow the list
  window.addEventListener("cls-zones-changed", () => { push(); render(); window.dispatchEvent(new CustomEvent("cls-zone-scope-changed")); });
  window.addEventListener("cls-zone-edited", (e) => {
    const { id, geometry } = e.detail || {};
    const z = share.get(id);
    if (z && geometry) share.save({ ...z, ...geometry });
  });
  window.addEventListener("cls-zone-focus", (e) => {
    const ids = Array.isArray(e.detail?.ids) ? e.detail.ids.map(String) : [];
    if (ids.join("|") === focusIds.join("|")) return;
    focusIds = ids;
    push();
  });
  window.addEventListener("cls-zone-edit-end", () => { editingId = null; render(); });
  document.addEventListener("languageLoaded", render);
  // tablet switch: editing ends, the note changes
  const isTablet = () => document.documentElement.classList.contains("viewer-tablet");
  let wasTablet = isTablet();
  new MutationObserver(() => {
    if (isTablet() === wasTablet) return; // theme and other class changes: nothing to do
    wasTablet = isTablet();
    render();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

  push();
  render();
  return { render, scope };
}

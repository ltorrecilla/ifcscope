// ============================================================
// qcp-auditviewer.js — 3D bridge + non-compliance highlight
// ============================================================
// The ONLY engine-coupled module. Two jobs:
//
//   1. Bridge. Build GlobalId <-> Fragments localId after a model
//      loads (the text parser's #id is the STEP line number, not the
//      Fragments localId, so GlobalId is the only stable key).
//
//   2. Highlight non-compliant elements by category color. Preferred:
//      the host's element overlay (see-through fill, model never painted;
//      P12, 2026-11-26), handed over as `overlay`. Fallback when the host
//      gives none or the model lacks draw chunks: model.setColor() /
//      resetColor(). Colors distinguish IDS failures from QCheck
//      error/warning/info; one color per element, IDS first.
//
// DESIGN RULE: the audit must survive without this module. Every
// engine touch is capability-guarded.
//
// INJECTION (no hard engine imports — main.js owns the engine):
//   new QcpAuditViewer({ components, world, model, THREE, OBC, OBF, overlay })
//   overlay (optional, main.js auditOverlayBridge):
//     { canShow(model), show(model, groups, colors), clearModel(model) }
//
// PUBLIC API
//   await buildBridge(localIds?)
//   setSeverityColors({ids,qcError,qcWarning,qcInfo})
//   await showFailing(failingGuids, byCategory, targets?) // store + color
//   registryId()                             // __cooModels id of the bound model
//   await showOnlySeverity(sev)              // 'none' clears, anything else colors
//   setHighlightEnabled(bool)                // toggle the coloring on/off
//   setOutlinerEnabled(bool)                 // alias of setHighlightEnabled (legacy)
//   setOverlay(overlay)                      // host overlay bridge, or null
//   await repaint()                          // redraw results (paint style changed)
//   await focus(guid, {fit})
//   clear()
//   dispose()
//
//   failingGuids = { error:string[], warning:string[], info:string[] }
//   targets      = { ids, qcError, qcWarning, qcInfo }: [{ expressId, guid, className }]
//                  (preferred: keeps objects with duplicate or missing GlobalIds)
//
// MODEL BINDING: results belong to the model bound with setModel(). Paint,
// reset and selection always act on that model, even after the user makes
// another model active.
// ============================================================

const DEFAULT_COLORS = {
  error: "#ef4444",   // red
  warning: "#f59e0b", // amber
  info: "#38bdf8",    // sky
};

export class QcpAuditViewer {
  constructor({ components, world, model = null, THREE, OBC, OBF, selectById = null, overlay = null } = {}) {
    this.components = components;
    this.world = world;
    this.model = model;
    this.THREE = THREE;
    this.OBC = OBC;
    this.OBF = OBF;
    this._selectById = selectById; // host selection fn: (localId, source, opts) => void
    this._overlay = overlay;       // host element overlay bridge (preferred paint path)
    this._overlayModel = null;     // the model our overlay fill is shown on
    this._paintQueue = Promise.resolve(); // serialises _paint() calls
    this._clearGen = 0;            // bumped by clear(); a paint started before it gives way

    this.colors = { ...DEFAULT_COLORS };
    // 4-category outliner colors: IDS + the 3 QCheck severities
    this.catColors = {
      ids: "#ef4444",      // red  — IDS failures
      qcError: "#f97316",  // orange — QCheck error
      qcWarning: "#eab308", // yellow — QCheck warning
      qcInfo: "#3b82f6",   // blue — QCheck info
    };

    this.guidToLocal = new Map();
    this.localToGuid = new Map();

    this._coloredIds = new Set();   // localIds currently colored by us
    this._paintModel = null;        // the model those ids were colored on
    this._targetIds = null;         // resolved targets: { ids, qcError, qcWarning, qcInfo } -> localIds
    this._lastFailing = null;       // { error:[], warning:[], info:[] }
    this._lastByCategory = null;    // { ids, qcError, qcWarning, qcInfo }
    this._highlightOn = true;

    this._log = (m, l = "log") => console[l === "error" ? "error" : l === "warn" ? "warn" : "log"](`[qcp_viewer] ${m}`);
  }

  // Bind another model. The previous model's paint is removed first.
  setModel(model) {
    this.clear();
    this.model = model;
    this.guidToLocal.clear();
    this.localToGuid.clear();
    this._coloredIds.clear();
    this._targetIds = null;
  }

  // The model this bridge reads and paints: the one bound with setModel().
  // The engine-ready event can hand over a reference that lacks the colour
  // methods, so another object with the SAME modelId (the live current model
  // or a FragmentsManager entry) may stand in for a missing capability.
  // A different model never does: local ids only mean something inside their
  // own model, and the active model can change while results stay bound here.
  // With no bound model, the live current model is used (legacy behaviour).
  _model(capability = null) {
    const candidates = [];
    const st = typeof window !== "undefined" ? window.viewerState || window.__appState : null;
    if (st && st.currentModel) candidates.push(st.currentModel);
    try {
      const fm = this.components?.get?.(this.OBC.FragmentsManager);
      if (fm?.list && typeof fm.list[Symbol.iterator] === "function") {
        for (const [, m] of fm.list) if (m) candidates.push(m);
      }
    } catch (e) { /* ignore */ }
    const sameModel = (m) => m && m !== this.model && m.modelId != null && m.modelId === this.model.modelId;
    const pool = this.model ? [this.model, ...candidates.filter(sameModel)] : candidates;
    if (!capability) return pool[0] || null;
    return pool.find((m) => typeof m[capability] === "function") || pool[0] || null;
  }

  // ---------------- rule results in 3D ----------------
  // Local ids of failing objects in the bound model (verified, see _resolveTargets).
  async localIdsForTargets(list) {
    const resolved = await this._resolveTargets({ list: list || [] });
    return resolved.list;
  }

  // Local ids in ANY loaded model (federation): express id verified by IFC
  // class and GlobalId, then the GlobalId lookup. No cache: a one-off.
  async _resolveInModel(model, list) {
    if (!model || !list?.length) return [];
    if (model === this.model) return this.localIdsForTargets(list);
    const unwrap = (v) => (v && typeof v === "object" && "value" in v ? v.value : v);
    const out = [];
    const rest = [];
    try {
      for (let i = 0; i < list.length; i += 1000) {
        const chunk = list.slice(i, i + 1000);
        const data = await model.getItemsData(chunk.map((t) => t.expressId), { attributesDefault: false, attributes: ["GlobalId"] });
        chunk.forEach((t, j) => {
          const item = Array.isArray(data) && data.length === chunk.length ? data[j] : null;
          const ok = item && String(unwrap(item._category) || "").toUpperCase() === t.className && (!t.guid || unwrap(item.GlobalId) === t.guid);
          if (ok) out.push(t.expressId); else rest.push(t);
        });
      }
    } catch (err) { rest.push(...list.filter((t) => !out.includes(t.expressId))); }
    const guids = rest.filter((t) => t.guid).map((t) => t.guid);
    if (guids.length && typeof model.getLocalIdsByGuids === "function") {
      try {
        const ids = await model.getLocalIdsByGuids(guids);
        for (const id of ids || []) if (id !== null && id !== undefined) out.push(Number(id));
      } catch (err) { /* unresolved objects stay unshown */ }
    }
    return out;
  }

  // Show only these objects: groups [{ modelId, targets }] across models.
  async isolateGroups(groups) {
    const ext = typeof window !== "undefined" ? window.__extViewer : null;
    const reg = typeof window !== "undefined" ? window.__cooModels : null;
    if (!ext?.isolate || !reg?.raw) return false;
    const out = [];
    for (const g of groups || []) {
      const ids = await this._resolveInModel(reg.raw(g.modelId)?.model, g.targets);
      if (ids.length) out.push({ modelId: g.modelId, localIds: ids });
    }
    if (!out.length) return false;
    await ext.isolate(out);
    return true;
  }

  // Select one model's objects: that model becomes active, then the host
  // selection takes the ids (selection covers one model at a time).
  async selectGroup(group) {
    const sel = this._selectById || (typeof window !== "undefined" ? window.selectByExpressID : null);
    const reg = typeof window !== "undefined" ? window.__cooModels : null;
    if (!group || typeof sel !== "function" || !reg?.raw) return false;
    const ids = await this._resolveInModel(reg.raw(group.modelId)?.model, group.targets);
    if (!ids.length) return false;
    const active = reg.list().find((m) => m.active);
    if (!active || active.id !== group.modelId) { reg.setActive(group.modelId); await reg.activeSettled?.(); }
    await sel(ids, "qcp", { fit: true });
    return true;
  }

  // Undo isolateGroups: every model shows all its elements again.
  async showAllModels() {
    const ext = typeof window !== "undefined" ? window.__extViewer : null;
    if (ext?.showAll) await ext.showAll();
  }

  // Registry id (window.__cooModels) of the bound model, or null.
  registryId() {
    const reg = typeof window !== "undefined" ? window.__cooModels : null;
    if (!this.model || !reg?.list || !reg?.raw) return null;
    for (const entry of reg.list()) {
      const m = reg.raw(entry.id)?.model;
      if (m && (m === this.model || (m.modelId != null && m.modelId === this.model.modelId))) return entry.id;
    }
    return null;
  }

  // Host selection acts on the ACTIVE model. Make the bound model active
  // first, so a table row never selects the same local id in another model.
  // The switch resets the selection asynchronously: wait for it to finish.
  async _activateBoundModel() {
    const reg = typeof window !== "undefined" ? window.__cooModels : null;
    const id = this.registryId();
    if (!id || !reg?.setActive) return;
    const active = reg.list().find((m) => m.active);
    if (active && active.id === id) return;
    reg.setActive(id);
    await reg.activeSettled?.();
  }

  get modelId() {
    const m = this._model("setColor") || this._model("getItemsData") || this.model;
    return m ? (m.modelId ?? m.id) : null;
  }

  // ---------------- bridge ----------------
  // Capability check only. Actual GUID->localId mapping is lazy (done in
  // _ensureMapped when we know which GUIDs we need), using the model's
  // getLocalIdsByGuids API — the correct path. getItemsData enumeration is a
  // fallback for builds that lack the GUID API.
  async buildBridge() {
    const model = this._model("getLocalIdsByGuids") || this._model("getItemsData");
    if (!model) { this._log("buildBridge: no model", "warn"); return false; }
    this._hasGuidApi = typeof model.getLocalIdsByGuids === "function";
    this._log(`bridge ready (getLocalIdsByGuids: ${this._hasGuidApi})`);
    return true;
  }

  // Map the given GUIDs to localIds on demand. Prefer getLocalIdsByGuids;
  // fall back to a full getItemsData enumeration.
  async _ensureMapped(guids) {
    const need = (guids || []).filter((g) => g && !this.guidToLocal.has(g));
    if (!need.length) return;

    const model = this._model("getLocalIdsByGuids");
    if (model && typeof model.getLocalIdsByGuids === "function") {
      try {
        const locals = await model.getLocalIdsByGuids(need);
        let n = 0;
        need.forEach((g, i) => {
          const id = locals ? locals[i] : null;
          if (id !== null && id !== undefined && Number.isFinite(Number(id))) {
            this.guidToLocal.set(g, Number(id));
            this.localToGuid.set(Number(id), g);
            n++;
          }
        });
        this._log(`mapped ${n}/${need.length} guids via getLocalIdsByGuids (total ${this.guidToLocal.size})`);
        if (n > 0) return;
      } catch (err) { this._log(`getLocalIdsByGuids failed: ${err.message}`, "warn"); }
    }
    // fallback: enumerate everything via getItemsData and read GlobalId
    await this._buildBridgeByEnumeration();
  }

  async _buildBridgeByEnumeration() {
    const model = this._model("getItemsData");
    if (!model || typeof model.getItemsData !== "function") return false;
    try {
      const ids = await this._enumerateLocalIds();
      if (!ids || !ids.length) { this._log("enumeration: no localIds", "warn"); return false; }
      const CHUNK = 1000;
      for (let i = 0; i < ids.length; i += CHUNK) {
        const chunk = ids.slice(i, i + CHUNK);
        const data = await model.getItemsData(chunk, { attributesDefault: true });
        for (let j = 0; j < chunk.length; j++) {
          const guid = this._readGuid(data[j]);
          if (guid) { this.guidToLocal.set(guid, chunk[j]); this.localToGuid.set(chunk[j], guid); }
        }
      }
      this._log(`enumeration bridge: ${this.guidToLocal.size} guids mapped`);
      return this.guidToLocal.size > 0;
    } catch (err) {
      this._log(`enumeration bridge failed: ${err.message}`, "error");
      return false;
    }
  }

  // Enumerate every localId via the same call main.js uses.
  async _enumerateLocalIds() {
    const model = this._model("getItemsOfCategories") || this._model("getItemsData");
    if (!model) return [];
    try {
      if (typeof model.getItemsOfCategories === "function") {
        const items = await model.getItemsOfCategories([/^IFC/i]);
        const out = new Set();
        for (const arr of Object.values(items || {})) {
          for (const id of arr || []) { const n = Number(id); if (Number.isFinite(n)) out.add(n); }
        }
        if (out.size) return [...out];
      }
    } catch (e) { /* fall through */ }
    try {
      if (typeof model.getLocalIds === "function") {
        const ids = await model.getLocalIds();
        if (ids && ids.length) return ids.map(Number);
      }
    } catch (e) { /* ignore */ }
    this._log("_enumerateLocalIds: no enumeration API", "warn");
    return [];
  }

  // Robustly unwrap GlobalId from a getItemsData item (same shape main.js reads).
  _readGuid(item) {
    if (!item) return null;
    const unwrap = (v) => {
      if (v == null) return null;
      if (typeof v === "object") return v.value ?? v.Value ?? v.NominalValue ?? null;
      return v;
    };
    let g = unwrap(item.GlobalId) ?? unwrap(item.globalId) ?? unwrap(item._guid) ?? unwrap(item.guid);
    if (g) return String(g);
    const attrs = item.Attributes || item.attributes;
    if (Array.isArray(attrs)) {
      for (const a of attrs) {
        const name = (a?.Name || a?.name || "").toString();
        if (/globalid/i.test(name) || /^_?guid$/i.test(name)) {
          const v = unwrap(a?.Value ?? a?.value ?? a?.NominalValue);
          if (v) return String(v);
        }
      }
    }
    return null;
  }

  _localIdsFor(guids) {
    const out = [];
    (guids || []).forEach((g) => { const id = this.guidToLocal.get(g); if (id !== undefined) out.push(id); });
    return out;
  }

  setSeverityColors(c = {}) {
    this.catColors = { ...this.catColors, ...c };
    this.colors = { ...this.colors, ...c };
    if (this._lastFailing || this._lastByCategory) this._paint();
  }

  // ---------------- highlight ----------------
  // failingGuids: { error, warning, info } (severity, for the setColor fill)
  // byCategory:   { ids, qcError, qcWarning, qcInfo } (for the 4-color outliner)
  async showFailing(failingGuids = {}, byCategory = null, targets = null) {
    this._targetIds = targets ? await this._resolveTargets(targets) : null;
    this._lastFailing = {
      error: failingGuids.error || [],
      warning: failingGuids.warning || [],
      info: failingGuids.info || [],
    };
    this._lastByCategory = byCategory || null;
    const all = [
      ...this._lastFailing.error, ...this._lastFailing.warning, ...this._lastFailing.info,
      ...(byCategory ? [...byCategory.ids, ...byCategory.qcError, ...byCategory.qcWarning, ...byCategory.qcInfo] : []),
    ];
    if (!this._targetIds) await this._ensureMapped(all);
    await this._paint();
  }

  // Failing objects -> local ids of the bound model. The express id is used
  // when the model holds an item of the same IFC class at that id (and the
  // same GlobalId, when the text model has one). That keeps objects whose
  // GlobalId is duplicated or missing. Unverified objects fall back to the
  // GlobalId lookup, which resolves one object per GlobalId; the rest stay
  // unpainted rather than colouring a wrong element.
  async _resolveTargets(targets) {
    const byExpress = new Map();
    for (const list of Object.values(targets)) for (const t of list || []) byExpress.set(t.expressId, t);
    const verified = new Set();
    const model = this._model("getItemsData");
    const unwrap = (v) => (v && typeof v === "object" && "value" in v ? v.value : v);
    if (model && typeof model.getItemsData === "function") {
      const ids = [...byExpress.keys()];
      const CHUNK = 1000;
      for (let i = 0; i < ids.length; i += CHUNK) {
        const chunk = ids.slice(i, i + CHUNK);
        try {
          const data = await model.getItemsData(chunk, { attributesDefault: false, attributes: ["GlobalId"] });
          if (!Array.isArray(data) || data.length !== chunk.length) continue;
          chunk.forEach((id, j) => {
            const item = data[j], t = byExpress.get(id);
            const local = unwrap(item?._localId);
            const category = String(unwrap(item?._category) || "").toUpperCase();
            if (!item || (local != null && Number(local) !== id) || category !== t.className) return;
            if (t.guid && unwrap(item.GlobalId) !== t.guid) return;
            verified.add(id);
          });
        } catch (err) { this._log(`express id check failed: ${err.message}`, "warn"); }
      }
    }
    const byGuid = [...byExpress.values()].filter((t) => !verified.has(t.expressId) && t.guid).map((t) => t.guid);
    if (byGuid.length) await this._ensureMapped(byGuid);
    const out = {};
    for (const [category, list] of Object.entries(targets)) {
      out[category] = (list || [])
        .map((t) => (verified.has(t.expressId) ? t.expressId : this.guidToLocal.get(t.guid)))
        .filter((id) => id !== undefined && id !== null);
    }
    return out;
  }

  setHighlightEnabled(on) { this._highlightOn = !!on; return this._paint(); }
  // Redraw the current results, e.g. after the host switched paint style.
  repaint() { return this._paint(); }
  // kept for API compatibility — now just toggles the coloring on/off
  setOutlinerEnabled(on) { return this.setHighlightEnabled(on); }

  // Host overlay bridge (main.js). Swapping it removes our current fill first.
  setOverlay(overlay) {
    if (overlay === this._overlay) return;
    this._clearOverlay();
    this._overlay = overlay || null;
  }
  get overlay() { return this._overlay; }

  _clearOverlay() {
    if (!this._overlayModel) return;
    try { this._overlay?.clearModel?.(this._overlayModel); } catch (e) { /* model gone */ }
    this._overlayModel = null;
  }

  // Remove our colours: the overlay fill and any setColor paint.
  // Returns true when model colours were reset (fragments need an update).
  async _resetAll() {
    this._clearOverlay();
    const model = this._paintModel || this._model("resetColor");
    const hadPaint = this._coloredIds.size > 0;
    if (hadPaint && model && typeof model.resetColor === "function") {
      try { await model.resetColor([...this._coloredIds]); } catch (e) { /* ignore */ }
    }
    this._coloredIds.clear();
    this._paintModel = null;
    return hadPaint;
  }

  // Paints run one at a time (Q4, 2026-11-30): inspections publish back to
  // back, and overlapping paints could clear a fill another paint was still
  // drawing. Each call waits for the previous one, so the last call wins.
  _paint() {
    const run = () => this._paintNow();
    this._paintQueue = this._paintQueue.then(run, run);
    return this._paintQueue;
  }

  // Show non-compliant elements by category: overlay first, setColor
  // fallback. Fragments are updated only when the model's colours changed.
  async _paintNow() {
    let touched = await this._resetAll();
    if (this._highlightOn && (this._targetIds || this.guidToLocal.size > 0)) {
      const buckets = this._buckets();
      if (!(await this._paintOverlay(buckets))) touched = (await this._paintSetColor(buckets)) || touched;
    }
    if (touched) this._update();
  }

  // [hex, localIds] in priority order, each element in one bucket only:
  // IDS (red) > QCheck error > warning > info.
  _buckets() {
    const c = this.catColors;
    const toLocal = (guids) => (guids || []).map((g) => this.guidToLocal.get(g)).filter((id) => id !== undefined);
    let buckets;
    if (this._targetIds) {
      const t = this._targetIds;
      buckets = [[c.ids, t.ids], [c.qcError, t.qcError], [c.qcWarning, t.qcWarning], [c.qcInfo, t.qcInfo]];
    } else if (this._lastByCategory) {
      buckets = [
        [c.ids, toLocal(this._lastByCategory.ids)],
        [c.qcError, toLocal(this._lastByCategory.qcError)],
        [c.qcWarning, toLocal(this._lastByCategory.qcWarning)],
        [c.qcInfo, toLocal(this._lastByCategory.qcInfo)],
      ];
    } else {
      const failing = this._lastFailing || {};
      buckets = [
        [this.colors.error, toLocal(failing.error)],
        [this.colors.warning, toLocal(failing.warning)],
        [this.colors.info, toLocal(failing.info)],
      ];
    }
    const seen = new Set();
    return buckets.map(([hex, localIds]) => [hex, (localIds || []).filter((id) => !seen.has(id) && seen.add(id))]);
  }

  // See-through fill via the host overlay. False when unavailable or failed,
  // so the caller falls back to setColor.
  async _paintOverlay(buckets) {
    const overlay = this._overlay;
    const model = this._model("getItemDrawChunks");
    if (!overlay?.show || !overlay.canShow?.(model)) return false;
    const gen = this._clearGen;
    try {
      await overlay.show(model, buckets.map(([, ids]) => ids), buckets.map(([hex]) => hex));
      // clear() ran while the fill was being built: take it down again
      if (gen !== this._clearGen) {
        try { overlay.clearModel?.(model); } catch (e) { /* model gone */ }
        return true;
      }
      this._overlayModel = model;
      const n = buckets.reduce((sum, [, ids]) => sum + ids.length, 0);
      this._log(`overlay shows ${n} element(s)`);
      return true;
    } catch (err) {
      this._log(`overlay failed, falling back to setColor: ${err.message}`, "warn");
      try { overlay.clearModel?.(model); } catch (e) { /* ignore */ }
      return false;
    }
  }

  // Fallback: color the model itself. Returns true when anything was painted.
  async _paintSetColor(buckets) {
    const model = this._model("setColor");
    if (!model || typeof model.setColor !== "function") { this._log("setColor unavailable on model", "warn"); return false; }
    for (const [hex, ids] of buckets) {
      if (!ids.length) continue;
      try {
        await model.setColor(ids, new this.THREE.Color(hex));
        ids.forEach((id) => this._coloredIds.add(id));
        this._paintModel = model;
      } catch (err) { this._log(`setColor failed: ${err.message}`, "error"); }
    }
    this._log(`colored ${this._coloredIds.size} element(s)`);
    return this._coloredIds.size > 0;
  }

  async showOnlySeverity(sev) {
    this._highlightOn = sev !== "none";
    return this._paint();
  }

  // ---------------- focus a single element ----------------
  async focus(guid, { fit = true } = {}) {
    const id = this.guidToLocal.get(guid);
    if (id === undefined) { this._log(`focus: ${guid} not in bridge`, "warn"); return; }
    if (fit) await this._fitTo([id]);
    this._update();
  }
  async _fitTo(localIds) {
    const model = this._model("getItemsBoundingBoxes");
    if (!model || !this.world) return;
    try {
      if (typeof model.getItemsBoundingBoxes === "function" && this.world.camera?.controls?.fitToBox) {
        const boxes = await model.getItemsBoundingBoxes(localIds);
        const THREE = this.THREE;
        const box = new THREE.Box3();
        (boxes || []).forEach((b) => {
          if (b?.min && b?.max) {
            box.expandByPoint(new THREE.Vector3(b.min.x, b.min.y, b.min.z));
            box.expandByPoint(new THREE.Vector3(b.max.x, b.max.y, b.max.z));
          }
        });
        if (!box.isEmpty()) await this.world.camera.controls.fitToBox(box, true);
      }
    } catch (err) { this._log(`fit failed: ${err.message}`, "warn"); }
  }

  // ---------------- selection sync (explorer -> 3D) ----------------
  setSelectById(fn) { this._selectById = fn; }

  async selectByGuid(guid) {
    await this._ensureMapped([guid]);
    const id = this.guidToLocal.get(guid);
    if (id === undefined) { this._log(`select: ${guid} not in bridge`, "warn"); return false; }
    // Prefer the host app's own selection so tree, properties and edges stay in sync.
    const sel = this._selectById || (typeof window !== "undefined" ? window.selectByExpressID : null);
    if (typeof sel === "function") {
      await this._activateBoundModel();
      try {
        await sel(id, "qcp", { fit: true });
        return true;
      }
      catch (e) { this._log(`host select failed: ${e.message}`, "warn"); }
    }
    // Fallback (no host selection available): just frame the element.
    await this._fitTo([id]); this._update();
    return true;
  }

  // Bulk selection by GlobalIds (checkbox multi-select). Empty list
  // clears the host selection. No camera fit - bulk changes would jump.
  async selectByGuids(guids) {
    const sel = this._selectById || (typeof window !== "undefined" ? window.selectByExpressID : null);
    if (typeof sel !== "function") return false;
    const list = Array.isArray(guids) ? guids : [];
    if (!list.length) { try { await sel(null, "qcp"); } catch (e) { /* ignore */ } return true; }
    await this._ensureMapped(list);
    const ids = list.map((g) => this.guidToLocal.get(g)).filter((id) => id !== undefined);
    await this._activateBoundModel();
    try { await sel(ids, "qcp", { fit: false }); return true; }
    catch (e) { this._log(`bulk select failed: ${e.message}`, "warn"); return false; }
  }

  // localId -> GlobalId (for 3D -> table sync)
  async guidForLocalId(localId) {
    const cached = this.localToGuid.get(Number(localId));
    if (cached) return cached;
    const model = this._model("getGuidsByLocalIds");
    if (model && typeof model.getGuidsByLocalIds === "function") {
      try {
        const guids = await model.getGuidsByLocalIds([Number(localId)]);
        const g = guids && guids[0];
        if (g) { this.localToGuid.set(Number(localId), g); this.guidToLocal.set(g, Number(localId)); return g; }
      } catch (e) { /* ignore */ }
    }
    return null;
  }

  // ---------------- diagnostics ----------------
  async diagnose(failingGuids = null) {
    const cm = this._model("setColor");
    const dm = this._model("getItemsData");
    const st = typeof window !== "undefined" ? window.viewerState || window.__appState : null;
    const log = (k, v) => console.log(`  ${k}:`, v);
    console.group("%c[qcp] viewer diagnose", "color:#2563eb;font-weight:bold");
    log("window.viewerState present", !!st);
    log("live currentModel present", !!(st && st.currentModel));
    log("color model has setColor", typeof cm?.setColor === "function");
    log("color model has resetColor", typeof cm?.resetColor === "function");
    log("color model has highlight", typeof cm?.highlight === "function");
    log("overlay bridge present", !!this._overlay);
    log("overlay can show bound model", !!this._overlay?.canShow?.(this._model("getItemDrawChunks")));
    log("color model has getLocalIdsByGuids", typeof cm?.getLocalIdsByGuids === "function");
    log("color model id", cm?.modelId ?? cm?.id ?? "(none)");
    log("data model has getItemsData", typeof dm?.getItemsData === "function");
    log("data model has getItemsOfCategories", typeof dm?.getItemsOfCategories === "function");
    if (failingGuids) {
      const fail = [...(failingGuids.error || []), ...(failingGuids.warning || []), ...(failingGuids.info || [])];
      log("failing GUIDs total", fail.length);
      log("failing GUIDs sample", fail.slice(0, 5));
      await this._ensureMapped(fail); // map them now
      const matched = fail.filter((g) => this.guidToLocal.has(g));
      log("failing GUIDs matched after mapping", `${matched.length} / ${fail.length}`);
    }
    log("bridge size (guid->local)", this.guidToLocal.size);
    log("sample bridge GUIDs", [...this.guidToLocal.keys()].slice(0, 5));
    const ids = [...this.guidToLocal.values()].slice(0, 8);
    if (cm && typeof cm.setColor === "function" && ids.length) {
      try {
        await cm.setColor(ids, new this.THREE.Color("#ff00ff"));
        this._update();
        log("TEST PAINT", `colored ${ids.length} elements MAGENTA — if you see magenta in 3D, setColor works`);
      } catch (e) { log("TEST PAINT failed", e.message); }
    } else { log("TEST PAINT skipped", "no setColor or empty bridge"); }
    console.groupEnd();
  }

  // ---------------- clear / update / dispose ----------------
  clear() {
    this._clearGen++;
    this._clearOverlay();
    const model = this._paintModel || this._model("resetColor");
    const hadPaint = this._coloredIds.size > 0;
    if (model && hadPaint && typeof model.resetColor === "function") {
      try { model.resetColor([...this._coloredIds]); } catch (e) { /* ignore */ }
    }
    this._coloredIds.clear();
    this._paintModel = null;
    if (hadPaint) this._update(); // the overlay redraws on its own
  }

  _update() {
    try {
      if (typeof window !== "undefined" && typeof window.__updateFragments === "function") {
        window.__updateFragments(true);
        return;
      }
      const fm = this.components?.get?.(this.OBC.FragmentsManager);
      fm?.core?.update?.(true);
    } catch (e) { /* ignore */ }
  }

  dispose() {
    this.clear();
    this.guidToLocal.clear();
    this.localToGuid.clear();
    this._lastFailing = null;
    this._targetIds = null;
  }
}

// ============================================================
// js/webifc/aln-view.js - Structure check: the 3D views (P10 A7)
// ------------------------------------------------------------
// Views (plan .claude/p10-structure-check-plan.md, slice A7):
//   arc      ARC model only; missing red, hosts of opening findings yellow.
//            With the run's list of compared elements (setData opts.arcKeep,
//            aln-check.js stats.arcCheckedIds) only those stay visible
//            (load-bearing, or LoadBearing not set): the rest of ARC is
//            hidden with the model's setVisible (aggregate parts kept with
//            their parent); elements the user hid stay
//            hidden. Leaving the view gives the viewer its own visibility
//            back (bridge.restoreVisibility, as Model Insights does).
//   str      STR model only; extra green, hosts of opening findings yellow
//   overlap  both ghosted; missing red (ARC), extra green (STR), opening
//            hosts yellow (ARC host, else STR host)
// Opening boxes are drawn as outlines (openings have no geometry of their
// own in the viewer): missing red from the ARC opening, extra and MEP
// provision green from the STR opening, moved and resized yellow from
// both. Only the boxes of the shown models are drawn.
//
// Like Compare (coo-diff-view.js): other loaded models are scene-hidden
// while a view is shown, models the user hid stay hidden; clear() resets
// the paint, shows the hidden models again, removes the outlines and
// frees the paint owner ("structure"). Camera and selection are never
// touched by a view; focus() moves the camera on request.
//
// Outline placement: a finding's mark is in raw IFC metres (aln-check.js
// openingMark). The opening goes where its host is in the viewer: host
// box centre (getBoxes) + the opening's offset from the host centre,
// turned from IFC axes (Z up) to scene axes (Y up). So viewer offsets and
// moved models need no mapping. A model turned in the viewer (pose with
// a rotation) would place outlines off; elements are still painted right.
//
// Contract: no DOM. createStructureView takes the viewer bridge
// (window.__cooModels), the paint owner (window.__paintOwner), the outline
// layer (window.__alnMarks: set(zones), clear()) and the project offset
// getter; the caller registers view.pickGuard on window.__pickGuard.
// Pure helpers: planStructureView, placeMark, sceneBoxOfZone, ALN_COLORS.
// ============================================================

import { ifcToScene } from "./coo-axes.js";
import { zoneGeometryFromScene, zoneToScene } from "./cls-zones.js";

export const ALN_VIEW_BUILD = 4; // v4: Architecture view isolates the compared ARC elements (setData opts.arcKeep, isolated()); v3: v3: markerOf(finding) and focus(f, { camera: false }) for issues (P10 A9); v2: focus() paints a missing / extra element blue, the previous one gets its colour back (P10 A8 review walk); v1: first version (P10 A7)
export const ALN_FOCUS_COLOR = "#2563eb";

export const ALN_VIEWS = Object.freeze(["arc", "str", "overlap"]);
// red / green / yellow (plan A7); blue stays the selection colour
export const ALN_COLORS = Object.freeze({ missing: "#dc2626", extra: "#16a34a", opening: "#eab308" });

const OPENING_KINDS = new Set(["opening-missing", "opening-extra", "opening-provision", "opening-moved", "opening-resized"]);
const markColor = (kind) => (kind === "opening-missing" ? ALN_COLORS.missing
  : kind === "opening-extra" || kind === "opening-provision" ? ALN_COLORS.extra
    : ALN_COLORS.opening);

/**
 * What a view shows and paints, by GlobalId. findings: store records
 * ({ key, kind, a, b }). Returns {
 *   show:  ["arc"] | ["str"] | ["arc", "str"],
 *   ghost: sides ghosted first (overlap),
 *   paint: [{ side, guids, color }]   in order: later paint wins
 *   marks: [{ side, key, color, mark, host }]
 *   pickable: null (every element of a shown side) | { arc: guids, str: guids }
 * }
 */
export function planStructureView(view, findings) {
  if (!ALN_VIEWS.includes(view)) throw new Error(`unknown structure view: ${view}`);
  const show = view === "arc" ? ["arc"] : view === "str" ? ["str"] : ["arc", "str"];
  const on = new Set(show);
  const hosts = { arc: new Set(), str: new Set() };
  const missing = new Set(), extra = new Set();
  const marks = [];
  for (const f of findings || []) {
    if (!f) continue;
    if (f.kind === "missing" && f.a?.guid) missing.add(f.a.guid);
    else if (f.kind === "extra" && f.b?.guid) extra.add(f.b.guid);
    else if (OPENING_KINDS.has(f.kind)) {
      // overlap: one yellow host is enough, the ARC one when there is one
      if (f.a?.host && on.has("arc")) hosts.arc.add(f.a.host);
      if (f.b?.host && on.has("str") && !(view === "overlap" && f.a?.host)) hosts.str.add(f.b.host);
      const color = markColor(f.kind);
      if (f.a?.mark && f.a.host && on.has("arc")) marks.push({ side: "arc", key: f.key, color, mark: f.a.mark, host: f.a.host });
      if (f.b?.mark && f.b.host && on.has("str")) marks.push({ side: "str", key: f.key, color, mark: f.b.mark, host: f.b.host });
    }
  }
  const paint = [];
  if (on.has("arc") && hosts.arc.size) paint.push({ side: "arc", guids: [...hosts.arc], color: ALN_COLORS.opening });
  if (on.has("str") && hosts.str.size) paint.push({ side: "str", guids: [...hosts.str], color: ALN_COLORS.opening });
  if (on.has("arc") && missing.size) paint.push({ side: "arc", guids: [...missing], color: ALN_COLORS.missing });
  if (on.has("str") && extra.size) paint.push({ side: "str", guids: [...extra], color: ALN_COLORS.extra });
  const pickable = view === "overlap"
    ? { arc: [...missing, ...hosts.arc], str: [...extra, ...hosts.str] }
    : null;
  return { show, ghost: view === "overlap" ? show : [], paint, marks, pickable };
}

/**
 * Zone-shaped outline (cls-zones.js geometry, project coordinates) for one
 * mark. hostBox: the host's scene box { min, max } ({x,y,z} each).
 * offset: the project offset or null. Returns null when it cannot place.
 */
export function placeMark(mark, hostBox, offset, { id = "", color = ALN_COLORS.opening } = {}) {
  if (!mark?.c || !mark?.hc || !hostBox?.min || !hostBox?.max) return null;
  const sc = {
    x: (hostBox.min.x + hostBox.max.x) / 2,
    y: (hostBox.min.y + hostBox.max.y) / 2,
    z: (hostBox.min.z + hostBox.max.z) / 2,
  };
  const d = ifcToScene({ x: mark.c[0] - mark.hc[0], y: mark.c[1] - mark.hc[1], z: mark.c[2] - mark.hc[2] });
  const axes = (mark.ax || []).map((a) => ifcToScene({ x: a[0], y: a[1], z: a[2] }));
  // a box thinner than 2 cm would vanish: keep a 1 cm half size
  const half = (mark.half || []).map((h) => Math.max(Number(h) || 0, 0.01));
  const g = zoneGeometryFromScene({ center: { x: sc.x + d.x, y: sc.y + d.y, z: sc.z + d.z }, axes, half }, offset);
  return g ? { id, color, name: "", ...g } : null;
}

async function allLocalIds(model) {
  const cats = await model.getItemsOfCategories([/^IFC/i]);
  return Object.values(cats || {}).flat();
}

// GlobalIds -> Map(guid -> localId) for one model
async function guidMap(model, guids, onError) {
  const out = new Map();
  if (!guids.length || typeof model?.getLocalIdsByGuids !== "function") return out;
  try {
    const res = await model.getLocalIdsByGuids(guids);
    (res || []).forEach((v, i) => { if (v !== null && v !== undefined) out.set(guids[i], v); });
  } catch (err) { onError(err); }
  return out;
}

/** Scene box { min, max } around a zone-shaped outline. */
export function sceneBoxOfZone(zone, offset) {
  const sz = zoneToScene(zone, offset);
  const ext = ["x", "y", "z"].map((k) => sz.u.reduce((acc, u, i) => acc + Math.abs(u[k]) * sz.e[i], 0));
  return {
    min: { x: sz.c.x - ext[0], y: sz.c.y - ext[1], z: sz.c.z - ext[2] },
    max: { x: sz.c.x + ext[0], y: sz.c.y + ext[1], z: sz.c.z + ext[2] },
  };
}

const boxOf = (b) => (b ? { min: { x: b.min.x, y: b.min.y, z: b.min.z }, max: { x: b.max.x, y: b.max.y, z: b.max.z } } : null);

/**
 * @param {{ bridge: object, paintOwner?: object, marks?: object,
 *           getOffset?: () => object|null,
 *           onReleased?: () => void, onError?: (err: unknown) => void }} deps
 */
export function createStructureView({ bridge, paintOwner, marks, getOffset = () => null, onReleased = () => {}, onError = (err) => console.warn("[aln-view]", err) }) {
  let roles = null;        // { arc: modelEntryId, str: modelEntryId }
  let findings = [];
  let arcKeep = null;      // GlobalIds the Architecture view keeps, or null
  let isolated = 0;        // ARC elements kept by the current isolation (0 = none)
  let view = null;
  let painted = new Map(); // model -> Set(localIds)
  let hidden = new Set();  // model entry ids we scene-hid
  let shown = new Set();   // models of the current view
  let pickable = null;     // Map(model -> Set) or null
  let placed = [];         // zones drawn: [{ id(key/side), side, key, box }]
  let ids = null;          // { arc: Map(guid -> localId), str: Map } for the shown findings
  let focusKey = "";
  let base = new Map();    // model -> Map(localId -> material) as painted by the view
  let focusEls = [];       // [{ model, lid }] painted blue by focus()
  let queue = Promise.resolve();
  let seq = 0;
  const allCache = new Map(); // model -> Promise(localIds)

  const enqueue = (job) => {
    const p = queue.then(job, job);
    queue = p.catch(() => { });
    return p;
  };
  const models = () => {
    if (!roles) return null;
    const arc = bridge.raw?.(roles.arc)?.model;
    const str = bridge.raw?.(roles.str)?.model;
    return arc && str ? { arc, str } : null;
  };
  const everyId = (model) => {
    if (!allCache.has(model)) allCache.set(model, allLocalIds(model).catch((err) => { onError(err); return []; }));
    return allCache.get(model);
  };
  const material = (p) => p.ghost
    ? bridge.ghostMaterial?.(0.05) || { color: "#94a3b8", opacity: 0.05, transparent: true, renderedFaces: 1, depthTest: true, depthWrite: false }
    : bridge.material?.({ color: p.color, opacity: 1, transparent: false, renderedFaces: 1, depthTest: true, depthWrite: true })
      || { color: p.color, opacity: 1, transparent: false, renderedFaces: 1 };

  async function unpaint() {
    for (const [model, set] of painted) {
      if (!set.size) continue;
      try {
        if (typeof model.resetHighlight === "function") await model.resetHighlight([...set]);
        await model.resetColor?.([...set]);
      } catch (err) { onError(err); }
    }
    painted = new Map();
  }
  function setHidden(desired) {
    for (const id of hidden) {
      if (desired.has(id)) continue;
      try { bridge.setSceneHidden?.(id, false); } catch (err) { onError(err); }
    }
    const next = new Set();
    for (const id of desired) {
      if (hidden.has(id)) { next.add(id); continue; }
      try { if (bridge.setSceneHidden?.(id, true)) next.add(id); } catch (err) { onError(err); }
    }
    hidden = next;
  }
  const drawMarks = () => {
    try {
      marks?.set?.(placed.map((p) => ({ ...p.zone, color: p.key === focusKey ? ALN_FOCUS_COLOR : p.zone.color })));
    } catch (err) { onError(err); }
  };
  // the viewer's own visibility back after an isolation
  async function unisolate() {
    if (!isolated) return;
    isolated = 0;
    try { await bridge.restoreVisibility?.(); } catch (err) { onError(err); }
  }
  // Only the compared ARC elements (and every finding element) visible;
  // what the viewer already hides stays hidden. Returns the count kept.
  async function isolateArc(model, keepIds) {
    if (typeof model?.setVisible !== "function") return 0;
    // aggregates (a stair of flights, a roof of slabs) have no geometry of
    // their own: their parts must stay visible too (a few levels down)
    const keep = new Set(keepIds);
    let next = [...keep];
    for (let depth = 0; depth < 4 && next.length && typeof model.getItemsChildren === "function"; depth++) {
      let kids = [];
      try { kids = (await model.getItemsChildren(next)) || []; } catch (err) { onError(err); break; }
      next = kids.filter((id) => !keep.has(id));
      for (const id of next) keep.add(id);
    }
    let ids = [...keep];
    const vis = bridge.visibilityOf?.(roles.arc);
    if (vis?.hiddenAll) ids = [];
    else if (vis) ids = ids.filter((id) => (!vis.keep || vis.keep.has(id)) && !vis.hide?.has(id));
    try {
      await model.setVisible(undefined, false);
      if (ids.length) await model.setVisible(ids, true);
    } catch (err) { onError(err); return 0; }
    return ids.length || -1; // -1: isolated, nothing left to show
  }
  async function teardown() {
    await unpaint();
    await unisolate();
    setHidden(new Set());
    try { marks?.clear?.(); } catch (err) { onError(err); }
    view = null; shown = new Set(); pickable = null; placed = []; ids = null; focusKey = "";
    base = new Map(); focusEls = [];
    bridge.refresh?.();
  }
  const releasedByOwner = () => enqueue(async () => {
    seq++;
    if (view === null && !painted.size && !hidden.size && !isolated) return;
    await teardown();
    onReleased();
  });

  // the focused missing / extra element blue, the one before back to its paint
  async function refocusElements(f) {
    const m = models();
    for (const { model, lid } of focusEls) {
      const mat = base.get(model)?.get(lid);
      try {
        if (mat) await model.highlight([lid], mat);
        else if (typeof model.resetHighlight === "function") await model.resetHighlight([lid]);
      } catch (err) { onError(err); }
    }
    focusEls = [];
    if (!m || !f || (f.kind !== "missing" && f.kind !== "extra")) return;
    const side = f.kind === "missing" ? "arc" : "str";
    const e = side === "arc" ? f.a : f.b;
    const lid = e ? ids?.[side]?.get(e.guid) : undefined;
    if (lid === undefined || !shown.has(m[side]) || typeof m[side].highlight !== "function") return;
    try {
      await m[side].highlight([lid], material({ color: ALN_FOCUS_COLOR }));
      const set = painted.get(m[side]) || new Set();
      set.add(lid);
      painted.set(m[side], set);
      focusEls = [{ model: m[side], lid }];
    } catch (err) { onError(err); }
  }

  async function apply(v, mySeq) {
    const m = models();
    if (!m) return false;
    const plan = planStructureView(v, findings);
    // GlobalIds of everything painted, outlined (hosts) or focusable
    const want = { arc: new Set(), str: new Set() };
    for (const p of plan.paint) for (const g of p.guids) want[p.side].add(g);
    for (const k of plan.marks) want[k.side].add(k.host);
    for (const f of findings) {
      if (f.a?.guid) want.arc.add(f.a.host || f.a.guid);
      if (f.b?.guid) want.str.add(f.b.host || f.b.guid);
    }
    const isolating = v === "arc" && Array.isArray(arcKeep) && arcKeep.length > 0;
    const keepGuids = isolating ? new Set([...arcKeep, ...want.arc]) : null;
    const [arcIds, strIds, keepMap] = await Promise.all([
      guidMap(m.arc, [...want.arc], onError),
      guidMap(m.str, [...want.str], onError),
      isolating ? guidMap(m.arc, [...keepGuids], onError) : Promise.resolve(null),
    ]);
    const all = plan.ghost.length
      ? Object.fromEntries(await Promise.all(plan.ghost.map(async (s) => [s, await everyId(m[s])])))
      : {};
    // outlines: host boxes in the viewer
    const zones = [];
    const byHost = { arc: new Map(), str: new Map() };
    for (const k of plan.marks) {
      const lid = (k.side === "arc" ? arcIds : strIds).get(k.host);
      if (lid === undefined) continue;
      const list = byHost[k.side].get(lid) || [];
      list.push(k);
      byHost[k.side].set(lid, list);
    }
    for (const side of ["arc", "str"]) {
      const lids = [...byHost[side].keys()];
      if (!lids.length || typeof m[side].getBoxes !== "function") continue;
      let boxes = [];
      try { boxes = (await m[side].getBoxes(lids)) || []; } catch (err) { onError(err); }
      lids.forEach((lid, i) => {
        const hb = boxOf(boxes[i]);
        if (!hb) return;
        for (const k of byHost[side].get(lid)) {
          const zone = placeMark(k.mark, hb, getOffset(), { id: `${side}|${k.key}`, color: k.color });
          if (zone) zones.push({ side, key: k.key, zone });
        }
      });
    }
    if (mySeq !== seq) return false; // a newer show or clear came in
    await paintOwner?.claim?.("structure", releasedByOwner, { repaint: () => enqueue(() => (view ? apply(view, seq) : false)) });
    await unpaint();
    const showIds = new Set(plan.show.map((s) => roles[s]));
    const desired = new Set();
    for (const e of bridge.list?.() || []) {
      if (showIds.has(e.id)) continue;
      if (e.visible !== false || hidden.has(e.id)) desired.add(e.id);
    }
    setHidden(desired);
    if (isolating) {
      // re-isolating needs no restore: the first setVisible resets the model
      isolated = await isolateArc(m.arc, keepMap.values());
    } else {
      await unisolate();
    }
    const mapOf = { arc: arcIds, str: strIds };
    const steps = [
      ...plan.ghost.map((s) => ({ side: s, ids: all[s] || [], ghost: true })),
      ...plan.paint.map((p) => ({ side: p.side, ids: p.guids.map((g) => mapOf[p.side].get(g)).filter((x) => x !== undefined), color: p.color })),
    ];
    base = new Map();
    focusEls = [];
    for (const p of steps) {
      const model = m[p.side];
      if (!p.ids.length || typeof model.highlight !== "function") continue;
      try {
        const mat = material(p);
        await model.highlight(p.ids, mat);
        const bm = base.get(model) || new Map();
        for (const id of p.ids) bm.set(id, mat);
        base.set(model, bm);
        const set = painted.get(model) || new Set();
        for (const id of p.ids) set.add(id);
        painted.set(model, set);
      } catch (err) { onError(err); }
    }
    view = v;
    ids = mapOf;
    placed = zones;
    drawMarks();
    shown = new Set(plan.show.map((s) => m[s]));
    pickable = plan.pickable
      ? new Map(Object.entries(plan.pickable).map(([s, list]) => [m[s], new Set(list.map((g) => mapOf[s].get(g)).filter((x) => x !== undefined))]))
      : null;
    bridge.refresh?.();
    return true;
  }

  return {
    /** Models of the check (entry ids from __cooModels.list()) and the findings to show. */
    setData(nextRoles, nextFindings, { arcKeep: keep = null } = {}) {
      const changed = !roles || !nextRoles || roles.arc !== nextRoles?.arc || roles.str !== nextRoles?.str;
      roles = nextRoles || null;
      findings = Array.isArray(nextFindings) ? nextFindings : [];
      arcKeep = Array.isArray(keep) ? keep : null;
      if (changed) allCache.clear();
    },
    /** Show "arc" | "str" | "overlap" with the current data. Resolves true when applied. */
    show(v) {
      if (!ALN_VIEWS.includes(v)) return Promise.reject(new Error(`unknown structure view: ${v}`));
      const mySeq = ++seq;
      return enqueue(() => (mySeq === seq ? apply(v, mySeq) : false));
    },
    /** View off: paint reset, hidden models back, outlines gone, owner free. */
    clear() {
      seq++;
      return enqueue(async () => {
        const had = view !== null || painted.size || hidden.size || isolated;
        await teardown();
        if (had) paintOwner?.release?.("structure");
      });
    },
    current: () => view,
    /** ARC elements the Architecture view keeps visible: count, -1 none left, 0 not isolating. */
    isolated: () => isolated,
    /**
     * Scene point for an issue marker: the opening outline centre, else
     * the centre of the element (or host) on a shown side; null if none.
     */
    markerOf(f) {
      return enqueue(async () => {
        if (!view || !f) return null;
        const z = placed.find((p) => p.key === f.key);
        if (z) {
          const b = sceneBoxOfZone(z.zone, getOffset());
          return { x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2, z: (b.min.z + b.max.z) / 2 };
        }
        const m = models();
        for (const side of ["arc", "str"]) {
          const e = side === "arc" ? f.a : f.b;
          const lid = e ? ids?.[side]?.get(e.host || e.guid) : undefined;
          if (lid === undefined || !m || !shown.has(m[side]) || typeof m[side].getBoxes !== "function") continue;
          try {
            const [bx] = (await m[side].getBoxes([lid])) || [];
            if (bx) return { x: (bx.min.x + bx.max.x) / 2, y: (bx.min.y + bx.max.y) / 2, z: (bx.min.z + bx.max.z) / 2 };
          } catch (err) { onError(err); }
        }
        return null;
      });
    },
    /**
     * Camera to one finding: the opening outline when drawn, else the
     * element (or host) on a shown side. Marks the outline blue.
     * opts.camera false: mark only, the camera stays (issue reopen).
     * Resolves true when the camera moved.
     */
    focus(f, { camera = true } = {}) {
      return enqueue(async () => {
        if (!view || !f) return false;
        focusKey = f.key;
        drawMarks();
        await refocusElements(f);
        if (!camera) return false;
        const z = placed.find((p) => p.key === f.key);
        if (z && typeof bridge.fitToBox === "function") {
          try { return !!bridge.fitToBox(sceneBoxOfZone(z.zone, getOffset()), 1.5); } catch (err) { onError(err); }
        }
        for (const side of view === "str" ? ["str"] : view === "arc" ? ["arc"] : ["arc", "str"]) {
          const e = side === "arc" ? f.a : f.b;
          const lid = e ? ids?.[side]?.get(e.host || e.guid) : undefined;
          if (lid !== undefined) return !!(await bridge.focus?.(roles[side], [lid]));
        }
        return false;
      });
    },
    /** For window.__pickGuard.set("structure", ...). */
    pickGuard: {
      active: () => view !== null,
      allow: (model, localId) => {
        if (!shown.has(model)) return false;
        if (!pickable) return true;
        return !!pickable.get(model)?.has(Number(localId));
      },
    },
  };
}

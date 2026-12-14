// ============================================================
// coo-diff-view.js — Compare models: the three 3D views (P9 C5)
// ------------------------------------------------------------
// Views (plan .claude/p9-model-compare-plan.md, Goal table):
//   a        A only, own colours; removed and modified painted
//   b        B only, own colours; added and modified painted
//   overlap  A and B ghosted; removed (A), added (B), modified (B version)
// Other loaded models are scene-hidden while a view is shown (D12); models
// the user already hid stay as they are. clear() resets the paint, shows
// the scene-hidden models again and frees the paint owner; the camera and
// the selection are never touched (D84).
//
// The diff runs once (coo-diff-run.js); a view switch only repaints.
// GlobalId to localId lookups are cached per run. Colours come from the
// colour scheme the user picked (D89), kept per browser.
//
// Contract: no DOM. createDiffView takes the viewer bridge
// (window.__cooModels), the paint owner (window.__paintOwner) and a
// storage (localStorage); the caller registers view.pickGuard on the shared
// pick guard (window.__pickGuard, C3). Pure helpers: DIFF_SCHEMES,
// schemeById, loadSchemeId, saveSchemeId, planView.
// ============================================================

export const DIFF_VIEW_BUILD = 2; // v2: schemes DACH (was Swiss, modified blue), US NCS, UK (P9 U7); v1: first version (P9 C5)

// D89 colour schemes. nameKey for the picker (C7); hex follows the clash tones.
export const DIFF_SCHEMES = Object.freeze([
  Object.freeze({ id: "swiss-standard", nameKey: "diffSchemeDefault", name: "Default", removed: "#dc2626", added: "#14b8a6", modified: "#f59e0b" }),
  // U7: "Swiss" renamed DACH, modified blue (was violet); id kept for stored choices
  Object.freeze({ id: "swiss", nameKey: "diffSchemeDach", name: "DACH", removed: "#f59e0b", added: "#ef4444", modified: "#2563eb" }),
  Object.freeze({ id: "us-ncs", nameKey: "diffSchemeUsNcs", name: "US NCS", removed: "#dc2626", added: "#2563eb", modified: "#f59e0b" }),
  Object.freeze({ id: "uk", nameKey: "diffSchemeUk", name: "UK", removed: "#dc2626", added: "#2563eb", modified: "#f59e0b" }),
]);
export const SCHEME_KEY = "liteaeco.compare.scheme";
export const DIFF_VIEWS = Object.freeze(["a", "b", "overlap"]);

export function schemeById(id) {
  return DIFF_SCHEMES.find((s) => s.id === id) || DIFF_SCHEMES[0];
}
export function loadSchemeId(storage) {
  try { return schemeById(storage?.getItem?.(SCHEME_KEY)).id; } catch { return DIFF_SCHEMES[0].id; }
}
export function saveSchemeId(storage, id) {
  try { storage?.setItem?.(SCHEME_KEY, schemeById(id).id); } catch { /* storage blocked */ }
}

/**
 * What a view shows and paints. ids: { allA, allB, remA, addB, modA, modB }.
 * Returns { show: sides, paint: [{ side, ids, color } | { side, ids, ghost }],
 * pickable: null (every element of a shown side) | { A, B } id lists }.
 */
export function planView(view, ids, scheme) {
  if (view === "a") {
    return {
      show: ["A"],
      paint: [{ side: "A", ids: ids.remA, color: scheme.removed }, { side: "A", ids: ids.modA, color: scheme.modified }],
      pickable: null,
    };
  }
  if (view === "b") {
    return {
      show: ["B"],
      paint: [{ side: "B", ids: ids.addB, color: scheme.added }, { side: "B", ids: ids.modB, color: scheme.modified }],
      pickable: null,
    };
  }
  if (view === "overlap") {
    // the A version of a modified element sits where the B version is:
    // it stays ghosted, the B version carries the colour
    return {
      show: ["A", "B"],
      paint: [
        { side: "A", ids: ids.allA, ghost: true },
        { side: "B", ids: ids.allB, ghost: true },
        { side: "A", ids: ids.remA, color: scheme.removed },
        { side: "B", ids: ids.addB, color: scheme.added },
        { side: "B", ids: ids.modB, color: scheme.modified },
      ],
      pickable: { A: ids.remA, B: [...ids.addB, ...ids.modB] },
    };
  }
  throw new Error(`unknown compare view: ${view}`);
}

async function allLocalIds(model) {
  const cats = await model.getItemsOfCategories([/^IFC/i]);
  return Object.values(cats || {}).flat();
}

async function guidsToLocal(model, guids, onError) {
  if (!guids.length || typeof model.getLocalIdsByGuids !== "function") return [];
  try {
    const res = await model.getLocalIdsByGuids(guids);
    return (res || []).filter((v) => v !== null && v !== undefined);
  } catch (err) {
    onError(err);
    return [];
  }
}

/**
 * @param {{ bridge: object, paintOwner?: object, storage?: object,
 *           onReleased?: () => void, onError?: (err: unknown) => void }} deps
 */
export function createDiffView({ bridge, paintOwner, storage, onReleased = () => {}, onError = (err) => console.warn("[coo-diff-view]", err) }) {
  let run = null;        // { report, idA, idB, ids: Promise|null, all: Promise|null }
  let view = null;       // current view or null
  let painted = new Map(); // model -> Set(ids) carrying our highlight
  let hidden = new Set();  // model entry ids we scene-hid
  let shown = new Set();   // models of the current view
  let pickable = null;     // Map(model -> Set) or null
  let schemeId = loadSchemeId(storage);
  let queue = Promise.resolve();
  let seq = 0;

  const enqueue = (job) => {
    const p = queue.then(job, job);
    queue = p.catch(() => { }); // keep the queue alive; the caller still gets the rejection from p
    return p;
  };

  const models = () => {
    if (!run) return null;
    const a = bridge.raw?.(run.idA)?.model;
    const b = bridge.raw?.(run.idB)?.model;
    return a && b ? { A: a, B: b } : null;
  };

  // changed ids, once per run
  const changedIds = (m) => {
    if (!run.ids) {
      const r = run.report;
      const mod = r.modified.map((e) => e.guid);
      run.ids = Promise.all([
        guidsToLocal(m.A, r.removed.map((e) => e.guid), onError),
        guidsToLocal(m.B, r.added.map((e) => e.guid), onError),
        guidsToLocal(m.A, mod, onError),
        guidsToLocal(m.B, mod, onError),
      ]).then(([remA, addB, modA, modB]) => ({ remA, addB, modA, modB }));
    }
    return run.ids;
  };
  // every element, once per run (Overlap only)
  const everyId = (m) => {
    if (!run.all) run.all = Promise.all([allLocalIds(m.A), allLocalIds(m.B)]).then(([allA, allB]) => ({ allA, allB }));
    return run.all;
  };

  const material = (p) => p.ghost
    ? bridge.ghostMaterial?.(0.05) || { color: "#94a3b8", opacity: 0.05, transparent: true, renderedFaces: 1, depthTest: true, depthWrite: false }
    : bridge.material?.({ color: p.color, opacity: 1, transparent: false, renderedFaces: 1, depthTest: true, depthWrite: true })
      || { color: p.color, opacity: 1, transparent: false, renderedFaces: 1 };

  async function unpaint() {
    for (const [model, ids] of painted) {
      if (!ids.size) continue;
      try {
        if (typeof model.resetHighlight === "function") await model.resetHighlight([...ids]);
        await model.resetColor?.([...ids]);
      } catch (err) { onError(err); } // disposed model
    }
    painted = new Map();
  }

  function setHidden(desired) {
    for (const id of hidden) {
      if (desired.has(id)) continue;
      try { bridge.setSceneHidden?.(id, false); } catch (err) { onError(err); } // unloaded model
    }
    const next = new Set();
    for (const id of desired) {
      if (hidden.has(id)) { next.add(id); continue; }
      try { if (bridge.setSceneHidden?.(id, true)) next.add(id); } catch (err) { onError(err); }
    }
    hidden = next;
  }

  async function teardown() {
    await unpaint();
    setHidden(new Set());
    view = null;
    shown = new Set();
    pickable = null;
    bridge.refresh?.();
  }

  // another painter took over: compare is gone
  const releasedByOwner = () => enqueue(async () => {
    seq++;
    if (view === null && !painted.size && !hidden.size) return;
    await teardown();
    onReleased();
  });

  async function apply(v, mySeq) {
    const m = models();
    if (!m) return false;
    const ids = { ...(await changedIds(m)), ...(v === "overlap" ? await everyId(m) : { allA: [], allB: [] }) };
    if (mySeq !== seq) return false; // a newer show or clear came in
    const plan = planView(v, ids, schemeById(schemeId));
    await paintOwner?.claim?.("compare", releasedByOwner, { repaint: () => enqueue(() => (view ? apply(view, seq) : false)) });
    await unpaint();
    const sideId = { A: run.idA, B: run.idB };
    const showIds = new Set(plan.show.map((s) => sideId[s]));
    const desired = new Set();
    for (const e of bridge.list?.() || []) {
      if (showIds.has(e.id)) continue;
      if (e.visible !== false || hidden.has(e.id)) desired.add(e.id);
    }
    setHidden(desired);
    for (const p of plan.paint) {
      const model = m[p.side];
      if (!p.ids.length || typeof model.highlight !== "function") continue;
      try {
        await model.highlight(p.ids, material(p));
        const set = painted.get(model) || new Set();
        for (const id of p.ids) set.add(id);
        painted.set(model, set);
      } catch (err) { onError(err); }
    }
    view = v;
    shown = new Set(plan.show.map((s) => m[s]));
    pickable = plan.pickable
      ? new Map(Object.entries(plan.pickable).map(([s, list]) => [m[s], new Set(list)]))
      : null;
    bridge.refresh?.();
    return true;
  }

  return {
    /** New compare result; the shown view (if any) is repainted with it. */
    setRun(report, idA, idB) {
      run = report ? { report, idA, idB, ids: null, all: null } : null;
    },
    /** Show view "a" | "b" | "overlap". Resolves true when it was applied. */
    show(v) {
      if (!DIFF_VIEWS.includes(v)) return Promise.reject(new Error(`unknown compare view: ${v}`));
      const mySeq = ++seq;
      return enqueue(() => (mySeq === seq ? apply(v, mySeq) : false));
    },
    /** Compare off: paint reset, hidden models back, paint owner free. */
    clear() {
      seq++;
      return enqueue(async () => {
        await teardown();
        paintOwner?.release?.("compare");
      });
    },
    current: () => view,
    scheme: () => schemeById(schemeId),
    /** Pick a colour scheme (kept per browser); the shown view repaints. */
    setScheme(id) {
      schemeId = schemeById(id).id;
      saveSchemeId(storage, schemeId);
      return view ? this.show(view) : Promise.resolve(false);
    },
    /** For window.__pickGuard.set("compare", ...). */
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

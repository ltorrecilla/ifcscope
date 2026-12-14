// ============================================================
// js/webifc/aln-pair.js - Structure check: pair ARC and STR elements by
// position (P10 A3)
// ------------------------------------------------------------
// Pure. Elements come from aln-ifc.js readStructureModel (both read in one
// building frame: tbox = box turned to the building grid, so walls of a
// rotated building are thin boxes, not diagonal bands).
//
// pairElements(arcElements, strElements, opts) -> {
//   pairs:   [{ arc, str, share }]        guids; many-to-many
//   missing: [{ guid, cls, assumed }]     checked ARC element, no STR partner
//   extra:   [{ guid, cls }]              STR element, no ARC partner
//   counts:  { arc, arcChecked, arcAssumed, arcSkipped, str, unboxedArc,
//              unboxedStr, pairs, missing, extra }
// }
// Two elements pair when their turned boxes share at least opts.share of
// the smaller box's volume. Touching faces share nothing; a structural
// core inside an architectural wall shares all of its own volume.
//
// Which ARC elements must have structure (D101, D10):
//   LoadBearing true -> checked; missing (not set) -> checked, "assumed";
//   false -> skipped, except walls when the wall switch is off
//   (opts.onlyLoadBearingWalls false: every ARC wall is checked).
// An STR element may meet ANY ARC candidate element, whatever its flag
// (D102): only the ARC side is filtered.
// Elements without a box cannot be placed: counted, never a finding.
// ============================================================

export const ALN_PAIR_BUILD = 1; // v1: first version (P10 A3)

// Share of the smaller box that two elements must have in common. Tuned on
// the three test pairs (plan, "A3 results").
export const ALN_SHARE = 0.3;
const WALLS = new Set(["IFCWALL", "IFCWALLSTANDARDCASE", "IFCWALLELEMENTEDCASE"]);
const MIN_DIM = 0.001; // m: a flat box still has a volume

// "checked" | "assumed" | "skipped"
export function arcCheckState(element, { onlyLoadBearingWalls = true } = {}) {
  if (WALLS.has(element.cls) && !onlyLoadBearingWalls) return element.loadBearing === null ? "assumed" : "checked";
  if (element.loadBearing === true) return "checked";
  if (element.loadBearing === false) return "skipped";
  return "assumed";
}

const volume = (b) => Math.max(b.max[0] - b.min[0], MIN_DIM) * Math.max(b.max[1] - b.min[1], MIN_DIM) * Math.max(b.max[2] - b.min[2], MIN_DIM);
function common(a, b) {
  let v = 1;
  for (let i = 0; i < 3; i++) {
    const d = Math.min(a.max[i], b.max[i]) - Math.max(a.min[i], b.min[i]);
    if (d < 0) return 0;
    v *= Math.max(d, MIN_DIM);
  }
  return v;
}
// share of the smaller box that a and b have in common (0..1)
export function boxShare(a, b) {
  const c = common(a, b);
  return c ? c / Math.min(volume(a), volume(b)) : 0;
}

// Plan grid over boxes (items with a tbox): cell -> indexes; near(box)
// gives the indexes of items in the cells it covers. Also used by
// aln-openings.js. Large elements (slabs) cover many
// cells; the cell size follows the median element so walls stay in few.
export function planGrid(items) {
  const sizes = items.map((it) => Math.max(it.tbox.max[0] - it.tbox.min[0], it.tbox.max[1] - it.tbox.min[1])).sort((a, b) => a - b);
  const cell = Math.min(10, Math.max(1, sizes[Math.floor(sizes.length / 2)] || 1));
  const cells = new Map();
  const range = (b) => [Math.floor(b.min[0] / cell), Math.floor(b.max[0] / cell), Math.floor(b.min[1] / cell), Math.floor(b.max[1] / cell)];
  items.forEach((it, i) => {
    const [x0, x1, y0, y1] = range(it.tbox);
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) {
        const k = x + "," + y;
        let list = cells.get(k);
        if (!list) cells.set(k, (list = []));
        list.push(i);
      }
  });
  return {
    near(b) {
      const out = new Set();
      const [x0, x1, y0, y1] = range(b);
      for (let x = x0; x <= x1; x++)
        for (let y = y0; y <= y1; y++) for (const i of cells.get(x + "," + y) || []) out.add(i);
      return out;
    },
  };
}

export function pairElements(arcElements, strElements, opts = {}) {
  const share = opts.share ?? ALN_SHARE;
  const arc = arcElements.filter((e) => e.tbox);
  const str = strElements.filter((e) => e.tbox);
  const grid = planGrid(arc);

  const pairs = [];
  const arcHit = new Set(), strHit = new Set();
  for (const s of str) {
    for (const i of grid.near(s.tbox)) {
      const a = arc[i];
      const sh = boxShare(a.tbox, s.tbox);
      if (sh < share) continue;
      pairs.push({ arc: a.guid, str: s.guid, share: Math.round(sh * 1000) / 1000 });
      arcHit.add(a.guid);
      strHit.add(s.guid);
    }
  }

  const missing = [];
  const checked = []; // ARC GlobalIds the check compares (checked + assumed)
  let arcChecked = 0, arcAssumed = 0, arcSkipped = 0;
  for (const a of arcElements) {
    const state = arcCheckState(a, opts);
    if (state === "skipped") { arcSkipped++; continue; }
    if (state === "assumed") arcAssumed++;
    arcChecked++;
    checked.push(a.guid);
    if (a.tbox && !arcHit.has(a.guid)) missing.push({ guid: a.guid, cls: a.cls, assumed: state === "assumed" });
  }
  const extra = str.filter((s) => !strHit.has(s.guid)).map((s) => ({ guid: s.guid, cls: s.cls }));

  return {
    pairs, missing, extra, checked,
    counts: {
      arc: arcElements.length, arcChecked, arcAssumed, arcSkipped, str: strElements.length,
      unboxedArc: arcElements.length - arc.length, unboxedStr: strElements.length - str.length,
      pairs: pairs.length, missing: missing.length, extra: extra.length,
    },
  };
}

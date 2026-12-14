// ============================================================
// js/webifc/aln-openings.js - Structure check: compare the openings of
// paired hosts (P10 A4)
// ------------------------------------------------------------
// Pure. Openings come from aln-ifc.js readStructureModel (box, tbox in the
// building frame, w / h / d and axes in the host frame, sliver, provision);
// pairs from aln-pair.js pairElements.
//
// compareOpenings(arc, str, pairing, opts) -> {        arc / str = models
//                                                       ({ elements, openings })
//   matches:  [{ arc, str, arcHost, strHost, shift, along, up, dw, dh, edges }]
//   findings: [{ kind, key, arcHost, arcOpening, strHost, strOpening,
//                shift, along, up, dw, dh, edges, arcSize, strSize, provision }]
//   counts:   { arc, strOps, arcChecked, strChecked, slivers, rehostedArc,
//               rehostedStr, matched, covered, twins, gaps, missing, extra,
//               provision, moved, resized }
// }
//
// Host = where the opening is. Exports name a wrong host for some
// openings (A4: STR M_4 19 of 117, ARC Labor 509 of 5098 lie outside the
// wall their IfcRelVoidsElement names). An opening that does not touch its
// named host is given the element it lies in (effectiveHosts); findings
// show that host.
//
// Which openings take part:
//   ARC: openings of an ARC host that has an STR partner, whatever its
//     LoadBearing flag (STR built the host, so its openings matter). A host
//     missing in STR is one finding already, its openings add none.
//   STR: openings of an STR host that has an ARC partner (an extra STR
//     element is one finding already).
//   Slivers (w or h under opts.minOpening, D117) on both sides: ignored.
//
// Match (D107): an ARC opening may match an STR opening of any STR host
// paired with its ARC host. Candidates are pairs whose turned boxes touch
// within the tolerance, after dropping the through-host axis (an ARC wall
// is thicker than its STR core). One-to-one, nearest centres first. An
// ARC opening left over that lies inside an already matched STR opening
// (one STR hole for two ARC doors) is "covered": no finding. A matched ARC
// opening inside an STR void of ALN_VOID_RATIO times its area or more (a
// shaft or stair well) is "covered" too (v2). An opening
// left over that is the twin of a matched one on its own side (same place
// and size within the tolerance: STR puts a provision opening on top of
// the wall opening, A4) is a "twin": no finding.
//
// Gaps: a one-sided opening where the other model has no material (less
// than half of the opening box, shrunk 10 mm, inside its elements) is a
// "gap": no finding. STR often leaves a door as a gap between two walls
// instead of an opening (A4: M_4 17 of 35 ARC openings without a match).
//
// Per match, in the ARC host frame (through-host axis ignored):
//   shift = centre distance; along / up = its components (walls: along the
//   wall and vertical; slabs: plan X and Y); dw / dh = STR minus ARC size;
//   edges = { start, end, bottom, top }: how far each STR edge lies from
//   the ARC edge (+ = towards the end / top).
// Finding kinds (D115, D118):
//   opening-missing   ARC opening, no STR match
//   opening-extra     STR opening, no ARC match
//   opening-provision STR opening, no ARC match, holds an MEP provision
//   opening-moved     both edges of one direction shifted the same way,
//                     each by more than the tolerance (dw, dh carried along)
//   opening-resized   otherwise, any edge off by more than the tolerance
//                     (one edge only, e.g. a door measured from another
//                     floor level, is a size change, not a move)
// Keys: "<hostGuid>#<openingGuid>" of the ARC side when there is one,
// else of the STR side (D115).
// ============================================================

import { planGrid } from "./aln-pair.js";

export const ALN_OPENINGS_BUILD = 2; // v2: an ARC opening inside an STR void of 4x its area or more is covered, not resized (P10 A6 browser check: 1 x 2 m against 31 x 11 m); v1: first version (P10 A4)
export const ALN_VOID_RATIO = 4;

export const ALN_MIN_TOLERANCE = 0.02; // m, D8: also the minimum
export const ALN_SLIVER = 0.05; // m, D117 default

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mid = (b) => [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
const r4 = (v) => Math.round(v * 10000) / 10000 || 0; // no -0

export function effectiveTolerance(t) {
  return Number.isFinite(t) && t > ALN_MIN_TOLERANCE ? t : ALN_MIN_TOLERANCE;
}

// centre offset of STR against ARC, in the ARC opening's host frame
export function openingOffset(arcOp, strOp) {
  const d = sub(mid(strOp.box), mid(arcOp.box));
  const [u, v] = arcOp.axes || [[1, 0, 0], [0, 0, 1]];
  const along = dot(d, u), up = dot(d, v);
  return { along, up, shift: Math.hypot(along, up) };
}

// do two openings touch, through-host axis ignored? (turned boxes; a wall
// host's through axis is a plan axis, so the 2D test uses the plan
// direction along the wall and the vertical)
function touches(arcOp, strOp, tol) {
  const { along, up } = openingOffset(arcOp, strOp);
  return Math.abs(along) <= (arcOp.w + strOp.w) / 2 + tol && Math.abs(up) <= (arcOp.h + strOp.h) / 2 + tol;
}
// is a inside b (host frame, through axis ignored) within tol?
function inside(a, b, tol) {
  const { along, up } = openingOffset(b, a);
  return Math.abs(along) + a.w / 2 <= b.w / 2 + tol && Math.abs(up) + a.h / 2 <= b.h / 2 + tol;
}

const touchBox = (p, q, g) => p.min[0] - g <= q.max[0] && q.min[0] - g <= p.max[0] && p.min[1] - g <= q.max[1] && q.min[1] - g <= p.max[1] && p.min[2] - g <= q.max[2] && q.min[2] - g <= p.max[2];
const HOST_GAP = 0.05; // m: an opening this close to its named host is in it
// Map opening guid -> host guid: the named host when the opening touches
// it, else the element (same class first) the opening overlaps most.
export function effectiveHosts(model) {
  const els = (model.elements || []).filter((e) => e.tbox);
  const byGuid = new Map(els.map((e) => [e.guid, e]));
  const out = new Map();
  let rehosted = 0;
  for (const o of model.openings || []) {
    const named = byGuid.get(o.host);
    if (!o.tbox || !named || touchBox(o.tbox, named.tbox, HOST_GAP)) { out.set(o.guid, o.host); continue; }
    let best = null, bestScore = 0;
    for (const e of els) {
      if (!touchBox(o.tbox, e.tbox, 0)) continue;
      let v = 1;
      for (let i = 0; i < 3; i++) v *= Math.max(Math.min(o.tbox.max[i], e.tbox.max[i]) - Math.max(o.tbox.min[i], e.tbox.min[i]), 0.001);
      const score = v * (e.cls === named.cls ? 10 : 1);
      if (score > bestScore) { bestScore = score; best = e; }
    }
    if (best) rehosted++;
    out.set(o.guid, best ? best.guid : o.host);
  }
  return { hostOf: out, rehosted };
}

export function compareOpenings(arc, str, pairing, opts = {}) {
  const tol = effectiveTolerance(opts.tolerance);
  const minOpening = Number.isFinite(opts.minOpening) ? opts.minOpening : ALN_SLIVER;
  const isSliver = (o) => o.w < minOpening || o.h < minOpening;
  const arcHosts = effectiveHosts(arc), strHosts = effectiveHosts(str);
  const arcOpenings = (arc.openings || []).map((o) => ({ ...o, host: arcHosts.hostOf.get(o.guid) }));
  const strOpenings = (str.openings || []).map((o) => ({ ...o, host: strHosts.hostOf.get(o.guid) }));

  // host partners from the element pairs (D107)
  const partners = new Map(), strPaired = new Set();
  for (const p of pairing.pairs || []) {
    if (!partners.has(p.arc)) partners.set(p.arc, new Set());
    partners.get(p.arc).add(p.str);
    strPaired.add(p.str);
  }
  let slivers = 0;
  const arcOps = arcOpenings.filter((o) => partners.has(o.host) && (isSliver(o) ? (slivers++, false) : true));
  const strOps = strOpenings.filter((o) => strPaired.has(o.host) && (isSliver(o) ? (slivers++, false) : true));
  const strByHost = new Map();
  for (const o of strOps) {
    if (!strByHost.has(o.host)) strByHost.set(o.host, []);
    strByHost.get(o.host).push(o);
  }

  // candidates, nearest first; one-to-one
  const cands = [];
  for (const a of arcOps)
    for (const sh of partners.get(a.host))
      for (const s of strByHost.get(sh) || []) if (touches(a, s, tol)) cands.push({ a, s, d: openingOffset(a, s).shift });
  cands.sort((p, q) => p.d - q.d);
  const arcTaken = new Map(), strTaken = new Map();
  for (const c of cands) {
    if (arcTaken.has(c.a) || strTaken.has(c.s)) continue;
    arcTaken.set(c.a, c.s);
    strTaken.set(c.s, c.a);
  }
  // covered: one STR hole for several ARC openings
  let covered = 0;
  const coveredSet = new Set();
  for (const c of cands) {
    if (arcTaken.has(c.a) || coveredSet.has(c.a) || !strTaken.has(c.s)) continue;
    if (inside(c.a, c.s, tol)) { coveredSet.add(c.a); covered++; }
  }

  // twins: same place and size as a matched opening of the same side
  const twinOf = (o, taken, pool) => pool.some((q) => q !== o && taken.has(q) && q.host === o.host
    && openingOffset(q, o).shift <= tol && Math.abs(q.w - o.w) <= tol && Math.abs(q.h - o.h) <= tol);
  const arcTwins = new Set(arcOps.filter((o) => !arcTaken.has(o) && !coveredSet.has(o) && twinOf(o, arcTaken, arcOps)));
  const strTwins = new Set(strOps.filter((o) => !strTaken.has(o) && twinOf(o, strTaken, strByHost.get(o.host) || [])));

  // material of a model inside an opening box (0..1, summed over elements)
  const GAP_SHRINK = 0.01, GAP_SHARE = 0.5;
  const materialIn = (els) => {
    const items = els.filter((e) => e.tbox);
    const grid = items.length ? planGrid(items) : null;
    return (o) => {
      if (!grid) return 0;
      const g = [0, 1, 2].map((i) => Math.min(GAP_SHRINK, (o.tbox.max[i] - o.tbox.min[i]) / 4));
      const b = { min: o.tbox.min.map((v, i) => v + g[i]), max: o.tbox.max.map((v, i) => v - g[i]) };
      const vol = [0, 1, 2].reduce((v, i) => v * Math.max(b.max[i] - b.min[i], 0.001), 1);
      let sum = 0;
      for (const i of grid.near(b)) {
        const e = items[i].tbox;
        let c = 1;
        for (let k = 0; k < 3; k++) {
          const d = Math.min(b.max[k], e.max[k]) - Math.max(b.min[k], e.min[k]);
          if (d <= 0) { c = 0; break; }
          c *= d;
        }
        sum += c;
      }
      return Math.min(1, sum / vol);
    };
  };
  const strMaterial = materialIn(str.elements || []), arcMaterial = materialIn(arc.elements || []);
  let gaps = 0;

  const findings = [], matches = [];
  const size = (o) => ({ w: r4(o.w), h: r4(o.h), d: r4(o.d), round: !!o.round });
  let moved = 0, resized = 0;
  for (const [a, s] of arcTaken) {
    const off = openingOffset(a, s);
    // a small ARC opening inside a large STR void (shaft, stair well): STR
    // has no slab there at all, a gap rather than a size change
    if (s.w * s.h >= ALN_VOID_RATIO * a.w * a.h && inside(a, s, tol)) {
      covered++;
      matches.push({ arc: a.guid, str: s.guid, arcHost: a.host, strHost: s.host, shift: r4(off.shift), along: r4(off.along), up: r4(off.up), dw: r4(s.w - a.w), dh: r4(s.h - a.h), edges: null, covered: true });
      continue;
    }
    const dw = s.w - a.w, dh = s.h - a.h;
    const edges = { start: r4(off.along - dw / 2), end: r4(off.along + dw / 2), bottom: r4(off.up - dh / 2), top: r4(off.up + dh / 2) };
    const m = { arc: a.guid, str: s.guid, arcHost: a.host, strHost: s.host, shift: r4(off.shift), along: r4(off.along), up: r4(off.up), dw: r4(dw), dh: r4(dh), edges };
    matches.push(m);
    const shifted = (p, q) => Math.sign(p) === Math.sign(q) && Math.min(Math.abs(p), Math.abs(q)) > tol;
    let kind = "";
    if (shifted(edges.start, edges.end) || shifted(edges.bottom, edges.top)) { kind = "opening-moved"; moved++; }
    else if (Object.values(edges).some((v) => Math.abs(v) > tol)) { kind = "opening-resized"; resized++; }
    if (kind) findings.push({ kind, key: a.host + "#" + a.guid, arcHost: a.host, arcOpening: a.guid, strHost: s.host, strOpening: s.guid, shift: m.shift, along: m.along, up: m.up, dw: m.dw, dh: m.dh, edges, arcSize: size(a), strSize: size(s), provision: s.provision || "" });
  }
  let missing = 0, arcChecked = 0;
  for (const a of arcOps) {
    arcChecked++;
    if (arcTaken.has(a) || coveredSet.has(a) || arcTwins.has(a)) continue;
    if (strMaterial(a) < GAP_SHARE) { gaps++; continue; }
    missing++;
    findings.push({ kind: "opening-missing", key: a.host + "#" + a.guid, arcHost: a.host, arcOpening: a.guid, strHost: "", strOpening: "", arcSize: size(a), strSize: null, provision: "" });
  }
  let extra = 0, provision = 0;
  for (const s of strOps) {
    if (strTaken.has(s) || strTwins.has(s)) continue;
    if (arcMaterial(s) < GAP_SHARE) { gaps++; continue; }
    const kind = s.provision ? "opening-provision" : "opening-extra";
    if (s.provision) provision++; else extra++;
    findings.push({ kind, key: s.host + "#" + s.guid, arcHost: "", arcOpening: "", strHost: s.host, strOpening: s.guid, arcSize: null, strSize: size(s), provision: s.provision || "" });
  }

  return {
    matches, findings,
    counts: { arc: arcOpenings.length, strOps: strOpenings.length, arcChecked, strChecked: strOps.length, slivers, rehostedArc: arcHosts.rehosted, rehostedStr: strHosts.rehosted, matched: arcTaken.size, covered, twins: arcTwins.size + strTwins.size, gaps, missing, extra, provision, moved, resized },
  };
}

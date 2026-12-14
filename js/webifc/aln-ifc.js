// ============================================================
// js/webifc/aln-ifc.js - Structure check: read one IFC text (P10 A1)
// ------------------------------------------------------------
// Pure: text in, plain data out. No DOM, no engine, no window, so the
// same code runs in a worker, on the page and in Node tests.
//
// readStructureModel(text, opts) -> {
//   lengthScale,                 metres per file length unit
//   storeys:   [{ id, guid, name, elevation, z }]            sorted by z
//   gridAngle,                 building grid (deg, 0-90): opts.gridAngle or
//                              measured on the walls (wallGridAngle)
//   elements:  [{ id, guid, cls, name, storey, loadBearing, box, tbox }]
//              candidate classes only (D10); storey = storey guid or "";
//              loadBearing true / false / null (not set: "assumed", D101);
//              box from the text body or null (opts.elementBoxes false: none);
//              tbox = the same in the building frame (turner(gridAngle))
//   openings:  [{ id, guid, host, hostCls, box, centre, w, h, d,
//                 frame, axes [w, h, through unit vectors], round, sliver,
//                 provision, type, tbox }]
//              openings of candidate hosts only;
//              box = { min:[x,y,z], max:[x,y,z] } in world metres (raw
//              IFC coordinates, no viewer rebase: A3 maps them);
//              w, h, d in the host frame (see hostSizes);
//              sliver: w or h under opts.minOpening (D117);
//              provision: name of a provision proxy inside it, or "" (D118)
//   stats:     { voids, openings, noGeometry, otherHosts, provisions,
//                provisionsInOpening, slivers, round }
// }
//
// Geometry read from text: placement chains (IfcLocalPlacement,
// IfcAxis2Placement2D/3D), extruded solids (polyline, indexed polycurve,
// composite curve, circle, rectangle outlines), polygonal and triangulated
// face sets, faceted breps, mapped items, boolean results (first operand).
// Only boxes and sizes are needed, so curves are reduced to their points
// (a circle to its bounding square).
// ============================================================

export const ALN_BUILD = 4; // v4: openings carry their host axes (P10 A4); v3: building grid angle + turned boxes (tbox) for elements and openings (P10 A3); v2: element boxes from the text (P10 A2: bands and Node tests); v1: first version (P10 A1)

// D10 candidate classes, with the IFC2x3 / IFC4 subtypes that carry them.
export const ALN_CANDIDATE_CLASSES = Object.freeze([
  "IFCWALL", "IFCWALLSTANDARDCASE", "IFCWALLELEMENTEDCASE",
  "IFCSLAB", "IFCSLABSTANDARDCASE", "IFCSLABELEMENTEDCASE",
  "IFCCOLUMN", "IFCCOLUMNSTANDARDCASE",
  "IFCBEAM", "IFCBEAMSTANDARDCASE",
  "IFCFOOTING", "IFCROOF",
  "IFCSTAIR", "IFCSTAIRFLIGHT", "IFCRAMP", "IFCRAMPFLIGHT",
]);
// Hosts whose openings are measured in plan (w, h along the host X / Y,
// d through the host's thickness, vertical). All other hosts are measured
// like walls: w along the host X, h vertical, d through.
const PLAN_HOSTS = new Set(["IFCSLAB", "IFCSLABSTANDARDCASE", "IFCSLABELEMENTEDCASE", "IFCROOF", "IFCFOOTING"]);

export const ALN_MIN_OPENING = 0.05; // m, D117: smaller width or height = sliver
export const ALN_PROVISION_RE = /^ASP - /; // D118: provision proxy names (STR)
const PROVISION_GROW = 0.02; // m, a provision centre may sit this far outside its opening

// ------------------------------------------------------------
// STEP index: entity ranges into the text, parsed on demand.
// Statements split on top-level ';' outside strings and comments, so
// entities written over several lines work as well as Revit's one-liners.
// ------------------------------------------------------------
const HEAD_RE = /^\s*#(\d+)\s*=\s*([A-Za-z0-9_]+)\s*\(/;

export function indexStep(text) {
  const byId = new Map(); // id -> [type, argsStart, argsEnd]
  const byType = new Map(); // TYPE -> [ids]
  const data = text.indexOf("DATA;");
  let start = data < 0 ? 0 : data + 5;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 39) inString = false; // '' inside a string reads as close + open: same result
      continue;
    }
    if (c === 39) { inString = true; continue; }
    if (c === 47 && text.charCodeAt(i + 1) === 42) { // /* comment */
      const end = text.indexOf("*/", i + 2);
      const leading = text.slice(start, i).trim() === "";
      i = end < 0 ? text.length : end + 1;
      if (leading) start = i + 1; // a comment before "#id=" is not part of the entity
      continue;
    }
    if (c !== 59) continue; // ';'
    const head = HEAD_RE.exec(text.slice(start, Math.min(i, start + 120)));
    if (head) {
      const type = head[2].toUpperCase();
      const argsStart = start + head[0].length;
      const argsEnd = text.lastIndexOf(")", i);
      const id = Number(head[1]);
      byId.set(id, [type, argsStart, argsEnd]);
      let list = byType.get(type);
      if (!list) byType.set(type, (list = []));
      list.push(id);
    }
    start = i + 1;
  }
  const argCache = new Map();
  return {
    size: byId.size,
    type: (id) => byId.get(id)?.[0] || "",
    ids: (type) => byType.get(type) || [],
    raw: (id) => { const e = byId.get(id); return e ? text.slice(e[1], e[2]) : ""; },
    // top-level arguments of entity #id, as strings
    args(id) {
      let a = argCache.get(id);
      if (!a) {
        const e = byId.get(id);
        a = e ? splitArgs(text, e[1], e[2]) : [];
        argCache.set(id, a);
      }
      return a;
    },
  };
}

// Split "a,(b,c),'d,e'" on top-level commas.
function splitArgs(text, from, to) {
  const out = [];
  let depth = 0, inString = false, s = from;
  for (let i = from; i < to; i++) {
    const c = text.charCodeAt(i);
    if (inString) { if (c === 39) inString = false; continue; }
    if (c === 39) inString = true;
    else if (c === 40) depth++;
    else if (c === 41) depth--;
    else if (c === 44 && depth === 0) { out.push(text.slice(s, i).trim()); s = i + 1; }
  }
  out.push(text.slice(s, to).trim());
  return out;
}

const refOf = (v) => (v && v[0] === "#" ? Number(v.slice(1)) : null);
const refsOf = (v) => (String(v || "").match(/#\d+/g) || []).map((r) => Number(r.slice(1)));
const numbersOf = (v) => (String(v || "").match(/-?\d+(?:\.\d*)?(?:[eE][-+]?\d+)?/g) || []).map(Number);
// tuples of a nested list: "((1.,2.),(3.,4.))" -> [[1,2],[3,4]]
const tuplesOf = (v) => [...String(v || "").matchAll(/\(([^()]*)\)/g)].map((m) => numbersOf(m[1]));
function strOf(v) {
  if (!v || v[0] !== "'") return "";
  return v.slice(1, -1).replace(/''/g, "'");
}

// ------------------------------------------------------------
// Frames: { x, y, z, o } (axes may carry a scale), world = o + x*a + y*b + z*c
// ------------------------------------------------------------
const IDENTITY = Object.freeze({ x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], o: [0, 0, 0] });
const unit = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const apply = (f, p) => [0, 1, 2].map((i) => f.o[i] + f.x[i] * p[0] + f.y[i] * p[1] + f.z[i] * (p[2] || 0));
const applyDir = (f, v) => [0, 1, 2].map((i) => f.x[i] * v[0] + f.y[i] * v[1] + f.z[i] * v[2]);
const compose = (p, c) => ({ x: applyDir(p, c.x), y: applyDir(p, c.y), z: applyDir(p, c.z), o: apply(p, c.o) });

// ------------------------------------------------------------
export function readStructureModel(text, opts = {}) {
  const minOpening = opts.minOpening ?? ALN_MIN_OPENING;
  const provisionRe = opts.provisionRe || ALN_PROVISION_RE;
  const candidates = new Set(opts.classes || ALN_CANDIDATE_CLASSES);
  const ix = indexStep(text);
  const A = (id) => ix.args(id);
  const scale = lengthScale(ix);

  // ---- placements (cached; coordinates scaled to metres) ----
  const point = (id) => { const n = numbersOf(A(id)[0]).map((v) => v * scale); while (n.length < 3) n.push(0); return n; };
  const direction = (id) => { const n = numbersOf(A(id)[0]); while (n.length < 3) n.push(0); return n; };
  function axisFrame(id) {
    if (!id) return IDENTITY;
    const t = ix.type(id), a = A(id);
    const o = point(refOf(a[0]));
    if (t === "IFCAXIS2PLACEMENT2D") {
      const xd = refOf(a[1]) ? unit(direction(refOf(a[1]))) : [1, 0, 0];
      return { x: [xd[0], xd[1], 0], y: [-xd[1], xd[0], 0], z: [0, 0, 1], o };
    }
    const z = refOf(a[1]) ? unit(direction(refOf(a[1]))) : [0, 0, 1];
    let x = refOf(a[2]) ? unit(direction(refOf(a[2]))) : Math.abs(z[2]) > 0.9999 ? [1, 0, 0] : unit(cross([0, 0, 1], z));
    const y = unit(cross(z, x));
    x = cross(y, z);
    return { x, y, z, o };
  }
  const placeCache = new Map();
  function placement(id) {
    if (!id || ix.type(id) !== "IFCLOCALPLACEMENT") return IDENTITY;
    let f = placeCache.get(id);
    if (f) return f;
    placeCache.set(id, IDENTITY); // guards a cyclic file
    const a = A(id);
    f = compose(placement(refOf(a[0])), axisFrame(refOf(a[1])));
    placeCache.set(id, f);
    return f;
  }
  // IfcCartesianTransformationOperator3D(Axis1, Axis2, LocalOrigin, Scale, Axis3[, Scale2, Scale3])
  function operatorFrame(id) {
    const a = A(id);
    const s1 = a[3] && a[3] !== "$" ? Number(a[3]) : 1;
    const s2 = a[5] && a[5] !== "$" ? Number(a[5]) : s1;
    const s3 = a[6] && a[6] !== "$" ? Number(a[6]) : s1;
    const z = refOf(a[4]) ? unit(direction(refOf(a[4]))) : [0, 0, 1];
    let x = refOf(a[0]) ? unit(direction(refOf(a[0]))) : [1, 0, 0];
    x = unit([x[0] - z[0] * dot(x, z), x[1] - z[1] * dot(x, z), x[2] - z[2] * dot(x, z)]);
    const y = refOf(a[1]) ? unit(direction(refOf(a[1]))) : cross(z, x);
    const sc = (v, s) => v.map((c) => c * s);
    return { x: sc(x, s1), y: sc(y, s2), z: sc(z, s3), o: point(refOf(a[2])) };
  }

  // ---- outlines and solids -> world points ----
  function curvePoints(id) {
    const t = ix.type(id), a = A(id);
    switch (t) {
      case "IFCPOLYLINE": return refsOf(a[0]).map(point);
      case "IFCINDEXEDPOLYCURVE": {
        const pts = tuplesOf(A(refOf(a[0]))[0]).map((p) => p.map((v) => v * scale));
        if (!a[1] || a[1] === "$") return pts;
        // segments: IFCLINEINDEX((1,2,...)) keeps its points; IFCARCINDEX((i,j,k))
        // is sampled along the arc (Revit writes round openings as two arcs)
        const out = [];
        for (const m of a[1].matchAll(/IFC(LINE|ARC)INDEX\(\(([^()]*)\)\)/gi)) {
          const idx = numbersOf(m[2]).map((k) => pts[k - 1]).filter(Boolean);
          if (m[1].toUpperCase() === "ARC" && idx.length === 3) out.push(...arcPoints(idx[0], idx[1], idx[2]));
          else out.push(...idx);
        }
        return out.length ? out : pts;
      }
      case "IFCCOMPOSITECURVE": return refsOf(a[0]).flatMap((seg) => curvePoints(refOf(A(seg)[2])) || []);
      case "IFCTRIMMEDCURVE": return curvePoints(refOf(a[0]));
      case "IFCCIRCLE": case "IFCELLIPSE": {
        const f = axisFrame(refOf(a[0]));
        const r1 = Number(a[1]) * scale, r2 = a[2] ? Number(a[2]) * scale : r1;
        return [[-r1, -r2], [r1, -r2], [r1, r2], [-r1, r2]].map((p) => apply(f, [p[0], p[1], 0]));
      }
      default: return null;
    }
  }
  // returns { pts (profile plane, z = 0), round }
  function profile(id) {
    const t = ix.type(id), a = A(id);
    if (t === "IFCARBITRARYCLOSEDPROFILEDEF" || t === "IFCARBITRARYPROFILEDEFWITHVOIDS") {
      const pts = curvePoints(refOf(a[2]));
      return pts && { pts, round: isRound(pts) };
    }
    if (t === "IFCRECTANGLEPROFILEDEF" || t === "IFCROUNDEDRECTANGLEPROFILEDEF") {
      const f = axisFrame(refOf(a[2]));
      const w = (Number(a[3]) * scale) / 2, h = (Number(a[4]) * scale) / 2;
      return { pts: [[-w, -h], [w, -h], [w, h], [-w, h]].map((p) => apply(f, [p[0], p[1], 0])), round: false };
    }
    if (t === "IFCCIRCLEPROFILEDEF" || t === "IFCCIRCLEHOLLOWPROFILEDEF") {
      const f = axisFrame(refOf(a[2]));
      const r = Number(a[3]) * scale;
      return { pts: [[-r, -r], [r, -r], [r, r], [-r, r]].map((p) => apply(f, [p[0], p[1], 0])), round: true };
    }
    return null;
  }
  // each item: { pts: world points, round }
  function itemGeometry(id, frame, depth = 0) {
    if (depth > 8) return null;
    const t = ix.type(id), a = A(id);
    switch (t) {
      case "IFCEXTRUDEDAREASOLID": {
        const prof = profile(refOf(a[0]));
        if (!prof) return null;
        const pos = compose(frame, axisFrame(refOf(a[1])));
        const dir = unit(direction(refOf(a[2])));
        const len = Number(a[3]) * scale;
        const pts = [];
        for (const p of prof.pts) {
          pts.push(apply(pos, [p[0], p[1], 0]));
          pts.push(apply(pos, [p[0] + dir[0] * len, p[1] + dir[1] * len, dir[2] * len]));
        }
        return { pts, round: prof.round };
      }
      case "IFCPOLYGONALFACESET": case "IFCTRIANGULATEDFACESET":
        return { pts: tuplesOf(A(refOf(a[0]))[0]).map((p) => apply(frame, p.map((v) => v * scale))), round: false };
      case "IFCFACETEDBREP": {
        const loops = [];
        for (const face of refsOf(A(refOf(a[0]))[0]))
          for (const bound of refsOf(A(face)[0])) {
            const loop = refOf(A(bound)[0]);
            if (ix.type(loop) === "IFCPOLYLOOP") loops.push(...refsOf(A(loop)[0]));
          }
        return loops.length ? { pts: loops.map((p) => apply(frame, point(p))), round: false } : null;
      }
      case "IFCMAPPEDITEM": {
        const map = A(refOf(a[0])); // IfcRepresentationMap(MappingOrigin, MappedRepresentation)
        const target = compose(frame, operatorFrame(refOf(a[1])));
        return representationGeometry(refOf(map[1]), compose(target, axisFrame(refOf(map[0]))), depth + 1);
      }
      case "IFCBOOLEANRESULT": case "IFCBOOLEANCLIPPINGRESULT":
        return itemGeometry(refOf(a[1]), frame, depth + 1);
      default:
        return null;
    }
  }
  function representationGeometry(repId, frame, depth = 0) {
    const pts = [];
    let round = false;
    for (const item of refsOf(A(repId)[3])) {
      const g = itemGeometry(item, frame, depth);
      if (!g) continue;
      for (const p of g.pts) pts.push(p);
      round = round || g.round;
    }
    return pts.length ? { pts, round } : null;
  }
  // Body geometry of a product (IfcProduct: ..., ObjectPlacement [5], Representation [6])
  function productGeometry(id) {
    const a = A(id);
    const frame = placement(refOf(a[5]));
    const shape = refOf(a[6]);
    if (!shape) return null;
    const reps = refsOf(A(shape)[2]);
    const pick = reps.find((r) => strOf(A(r)[1]) === "Body") || reps.find((r) => /^Body/.test(strOf(A(r)[1]))) || reps[0];
    const g = pick && representationGeometry(pick, frame);
    return g ? { ...g, frame } : null;
  }

  // ---- storeys ----
  const storeys = ix.ids("IFCBUILDINGSTOREY").map((id) => {
    const a = A(id);
    const elevation = a[9] && a[9] !== "$" ? Number(a[9]) * scale : null;
    return { id, guid: strOf(a[0]), name: strOf(a[2]), elevation, z: placement(refOf(a[5])).o[2] };
  }).sort((p, q) => p.z - q.z);
  const storeyGuidOf = new Map(storeys.map((s) => [s.id, s.guid]));

  // element -> storey: contained directly, or through its aggregate parent
  const containerOf = new Map();
  for (const rel of ix.ids("IFCRELCONTAINEDINSPATIALSTRUCTURE")) {
    const a = A(rel);
    const s = refOf(a[5]);
    if (storeyGuidOf.has(s)) for (const e of refsOf(a[4])) containerOf.set(e, storeyGuidOf.get(s));
  }
  const parentOf = new Map();
  const partsOf = new Map();
  for (const rel of ix.ids("IFCRELAGGREGATES")) {
    const a = A(rel);
    const parent = refOf(a[4]);
    for (const c of refsOf(a[5])) parentOf.set(c, parent);
    partsOf.set(parent, [...(partsOf.get(parent) || []), ...refsOf(a[5])]);
  }
  const storeyOf = (id) => {
    for (let cur = id, n = 0; cur && n < 8; cur = parentOf.get(cur), n++)
      if (containerOf.has(cur)) return containerOf.get(cur);
    return "";
  };

  // ---- LoadBearing: instance property sets, then type property sets ----
  const lbOfProp = new Map();
  for (const id of ix.ids("IFCPROPERTYSINGLEVALUE")) {
    const a = A(id);
    if (strOf(a[0]) !== "LoadBearing") continue;
    if (/\.T\./.test(a[2])) lbOfProp.set(id, true);
    else if (/\.F\./.test(a[2])) lbOfProp.set(id, false);
  }
  const lbOfPset = new Map();
  for (const id of ix.ids("IFCPROPERTYSET")) {
    for (const p of refsOf(A(id)[4])) if (lbOfProp.has(p)) lbOfPset.set(id, lbOfProp.get(p));
  }
  const loadBearing = new Map();
  for (const rel of ix.ids("IFCRELDEFINESBYPROPERTIES")) {
    const a = A(rel);
    const pset = refOf(a[5]);
    if (lbOfPset.has(pset)) for (const e of refsOf(a[4])) loadBearing.set(e, lbOfPset.get(pset));
  }
  for (const rel of ix.ids("IFCRELDEFINESBYTYPE")) {
    const a = A(rel);
    const type = refOf(a[5]);
    let lb = null;
    for (const p of refsOf(A(type)[5])) if (lbOfPset.has(p)) lb = lbOfPset.get(p);
    if (lb === null) continue;
    for (const e of refsOf(a[4])) if (!loadBearing.has(e)) loadBearing.set(e, lb);
  }

  // ---- building grid: main direction of the walls (degrees, 0 to 90) ----
  // opts.gridAngle wins (the STR read takes the ARC angle, so both models
  // share one frame); else measured on this model's walls.
  const gridAngle = Number.isFinite(opts.gridAngle) ? opts.gridAngle : wallGridAngle(
    ["IFCWALL", "IFCWALLSTANDARDCASE", "IFCWALLELEMENTEDCASE"].flatMap((t) => ix.ids(t)).map((id) => placement(refOf(A(id)[5])).x));
  const turn = turner(gridAngle);

  // { box, tbox } of a product: its body, or its parts for an aggregate
  // (a stair of flights, a roof of slabs)
  function bodyBoxes(id, depth = 0) {
    const g = productGeometry(id);
    if (g) return { box: boxOf(g.pts), tbox: boxOf(g.pts.map(turn)) };
    if (depth > 4) return null;
    const parts = (partsOf.get(id) || []).map((p) => bodyBoxes(p, depth + 1)).filter(Boolean);
    if (!parts.length) return null;
    return { box: boxOf(parts.flatMap((b) => [b.box.min, b.box.max])), tbox: boxOf(parts.flatMap((b) => [b.tbox.min, b.tbox.max])) };
  }

  // ---- elements ----
  const elements = [];
  for (const cls of candidates)
    for (const id of ix.ids(cls)) {
      const a = A(id);
      const b = opts.elementBoxes === false ? null : bodyBoxes(id);
      elements.push({ id, guid: strOf(a[0]), cls, name: strOf(a[2]), storey: storeyOf(id), loadBearing: loadBearing.has(id) ? loadBearing.get(id) : null, box: b ? b.box : null, tbox: b ? b.tbox : null });
    }
  elements.sort((p, q) => p.id - q.id);

  // ---- openings of candidate hosts ----
  const stats = { voids: 0, openings: 0, noGeometry: 0, otherHosts: 0, provisions: 0, provisionsInOpening: 0, slivers: 0, round: 0 };
  const openings = [];
  for (const rel of ix.ids("IFCRELVOIDSELEMENT")) {
    stats.voids++;
    const a = A(rel);
    const host = refOf(a[4]), op = refOf(a[5]);
    const hostCls = ix.type(host);
    if (!candidates.has(hostCls)) { stats.otherHosts++; continue; }
    const g = productGeometry(op);
    if (!g) { stats.noGeometry++; continue; }
    const box = boxOf(g.pts);
    const hostFrame = placement(refOf(A(host)[5]));
    const plan = PLAN_HOSTS.has(hostCls);
    const size = hostSizes(g.pts, hostFrame, plan);
    const sliver = size.w < minOpening || size.h < minOpening;
    // round: a circle outline, or a face set (cylinder) that looks round
    // seen through the host
    const axes = hostAxes(hostFrame, plan).map((a) => a.map((c) => Math.round(c * 1e6) / 1e6));
    const [u, v] = axes;
    const round = g.round || isRound(uniquePoints(g.pts.map((p) => [dot(p, u), dot(p, v)])));
    if (sliver) stats.slivers++;
    if (round) stats.round++;
    openings.push({
      id: op, guid: strOf(A(op)[0]), host: strOf(A(host)[0]), hostCls,
      box, tbox: boxOf(g.pts.map(turn)), centre: centreOf(box), ...size, axes, round, sliver, provision: "",
      // IFC4 PredefinedType (OPENING, RECESS, ...); IFC2x3 has none. Kept for
      // A4: Revit marks through-holes as RECESS too, so it is not a filter.
      type: (A(op)[8] || "").replace(/\./g, "").replace("$", ""),
    });
  }
  stats.openings = openings.length;

  // ---- provision proxies inside an opening (D118) ----
  for (const id of ix.ids("IFCBUILDINGELEMENTPROXY")) {
    const name = strOf(A(id)[2]);
    if (!provisionRe.test(name)) continue;
    stats.provisions++;
    const g = productGeometry(id);
    if (!g) continue;
    const c = centreOf(boxOf(g.pts));
    const hit = openings.find((o) => c.every((v, i) => v >= o.box.min[i] - PROVISION_GROW && v <= o.box.max[i] + PROVISION_GROW));
    if (!hit) continue;
    stats.provisionsInOpening++;
    if (!hit.provision) hit.provision = name.split(":")[0];
  }

  return { lengthScale: scale, gridAngle, storeys, elements, openings, stats };
}

// metres per length unit: IFCSIUNIT(*,.LENGTHUNIT.,prefix,.METRE.) or a
// conversion based unit (foot, inch)
function lengthScale(ix) {
  const PREFIX = { EXA: 1e18, PETA: 1e15, TERA: 1e12, GIGA: 1e9, MEGA: 1e6, KILO: 1e3, HECTO: 1e2, DECA: 1e1, DECI: 1e-1, CENTI: 1e-2, MILLI: 1e-3, MICRO: 1e-6, NANO: 1e-9 };
  for (const id of ix.ids("IFCUNITASSIGNMENT")) {
    for (const u of refsOf(ix.args(id)[0])) {
      const t = ix.type(u), a = ix.args(u);
      if (t === "IFCSIUNIT" && a[1] === ".LENGTHUNIT.") {
        const p = (a[2] || "").replace(/\./g, "");
        return PREFIX[p] || 1;
      }
      if (t === "IFCCONVERSIONBASEDUNIT" && a[1] === ".LENGTHUNIT.") {
        const m = ix.args(refOf(a[3])); // IfcMeasureWithUnit(value, unit)
        const v = numbersOf(m[0])[0];
        const base = ix.args(refOf(m[1]));
        const p = (base[2] || "").replace(/\./g, "");
        if (v) return v * (PREFIX[p] || 1);
      }
    }
  }
  return 1;
}

// Building grid angle from wall X axes: angles folded into 0..90 degrees,
// the fullest 0.5 degree bin (with its neighbours) wins, refined by the
// mean of the angles within 1 degree of it. No walls: 0.
export function wallGridAngle(axes) {
  const angles = [];
  for (const x of axes) {
    if (Math.hypot(x[0], x[1]) < 0.5) continue; // vertical axis: no plan direction
    const a = (Math.atan2(x[1], x[0]) * 180) / Math.PI;
    angles.push(((a % 90) + 90) % 90);
  }
  if (!angles.length) return 0;
  const bins = new Array(180).fill(0);
  for (const a of angles) bins[Math.floor(a * 2) % 180]++;
  let best = 0, bestN = -1;
  for (let i = 0; i < 180; i++) {
    const n = bins[(i + 179) % 180] + bins[i] + bins[(i + 1) % 180];
    if (n > bestN) { bestN = n; best = i; }
  }
  const centre = best / 2 + 0.25;
  // mean on a circle of period 90 degrees (angle x 4), near the winning bin
  let sx = 0, sy = 0;
  for (const a of angles) {
    const d = Math.abs((((a - centre) % 90) + 135) % 90 - 45);
    if (d > 1) continue;
    const r = (a * 4 * Math.PI) / 180;
    sx += Math.cos(r); sy += Math.sin(r);
  }
  const mean = (Math.atan2(sy, sx) * 180) / Math.PI / 4;
  const out = ((mean % 90) + 90) % 90;
  return out > 89.995 ? 0 : out;
}

// Point into the building frame: turned by -angle about the vertical axis.
export function turner(angleDeg) {
  const r = (angleDeg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  return (p) => [p[0] * c + p[1] * s, -p[0] * s + p[1] * c, p[2]];
}

function boxOf(pts) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of pts)
    for (let i = 0; i < 3; i++) {
      if (p[i] < min[i]) min[i] = p[i];
      if (p[i] > max[i]) max[i] = p[i];
    }
  return { min, max };
}
const centreOf = (b) => [0, 1, 2].map((i) => (b.min[i] + b.max[i]) / 2);

// Opening size in its host's frame. Walls (and beams, columns): w along
// the host X (the wall axis in Revit and most exporters), h vertical,
// d along the host Y (through the wall). Plan hosts (slabs, roofs,
// footings): w along X, h along Y, d vertical.
export function hostSizes(pts, hostFrame, plan) {
  const [u, v, through] = hostAxes(hostFrame, plan);
  const span = (dir) => {
    let lo = Infinity, hi = -Infinity;
    for (const p of pts) { const s = dot(p, dir); if (s < lo) lo = s; if (s > hi) hi = s; }
    return hi - lo;
  };
  return { w: span(u), h: span(v), d: span(through), frame: plan ? "plan" : "wall" };
}

// [w axis, h axis, through axis] of a host. Walls: X, world Z, and the
// horizontal normal (a tilted wall Y is not used). Plan hosts: X, Y, Z.
function hostAxes(hostFrame, plan) {
  const ax = unit(hostFrame.x);
  if (plan) return [ax, unit(hostFrame.y), [0, 0, 1]];
  const az = [0, 0, 1];
  return [ax, az, unit(cross(az, ax))];
}

// 2D arc from p1 through p2 to p3, sampled every 5 degrees or less
// (endpoints included). Collinear points come back as they are.
function arcPoints(p1, p2, p3) {
  const [ax, ay] = p1, [bx, by] = p2, [cx, cy] = p3;
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-12) return [p1, p2, p3];
  const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  const r = Math.hypot(ax - ux, ay - uy);
  const ang = (x, y) => Math.atan2(y - uy, x - ux);
  const t1 = ang(ax, ay);
  const norm = (t) => { let v = t - t1; while (v < 0) v += 2 * Math.PI; return v; };
  let t2 = norm(ang(bx, by)), t3 = norm(ang(cx, cy));
  // walk the way that passes p2
  const dir = t2 <= t3 ? 1 : -1;
  const sweep = dir > 0 ? t3 : 2 * Math.PI - t3;
  const n = Math.max(2, Math.ceil(sweep / (Math.PI / 36)));
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = t1 + (dir * sweep * i) / n;
    out.push([ux + r * Math.cos(t), uy + r * Math.sin(t)]);
  }
  return out;
}

// 2D points without repeats (millimetre grid)
function uniquePoints(pts) {
  const seen = new Map();
  for (const p of pts) seen.set(Math.round(p[0] * 1000) + "," + Math.round(p[1] * 1000), p);
  return [...seen.values()];
}

// An outline is round when it has many points, all about as far from
// their centroid (Revit writes circles as 70+ point polylines).
function isRound(pts) {
  if (pts.length < 12) return false;
  const c = [0, 1].map((i) => pts.reduce((s, p) => s + p[i], 0) / pts.length);
  const r = pts.map((p) => Math.hypot(p[0] - c[0], p[1] - c[1]));
  const lo = Math.min(...r), hi = Math.max(...r);
  return lo > 0 && hi / lo < 1.1;
}

// ------------------------------------------------------------
// Both models from files (worker and page fallback). Reads one file at a
// time and drops its text before the next, so the peak is one parse.
// arcFile, strFile: File or Blob with text(). onProgress({ phase: "arc" |
// "str", fileName }). Returns { arc, str } (readStructureModel results,
// each with fileName).
// ------------------------------------------------------------
export async function readStructureFiles(arcFile, strFile, { onProgress, ...opts } = {}) {
  const one = async (file, phase, extra) => {
    try { onProgress?.({ phase, fileName: file?.name || "" }); } catch { /* UI only */ }
    const model = readStructureModel(await file.text(), extra ? { ...opts, ...extra } : opts);
    return { fileName: file?.name || "", ...model };
  };
  const arc = await one(arcFile, "arc");
  // one building frame for both: the STR read uses the ARC grid angle
  const str = await one(strFile, "str", Number.isFinite(opts.gridAngle) ? null : { gridAngle: arc.gridAngle });
  return { arc, str };
}

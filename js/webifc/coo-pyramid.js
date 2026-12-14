// coo-pyramid.js: Pyramids (coordination point objects) in IFC text,
// pairing between two models, and the pose that makes them meet.
//
// Role:     "Align by Pyramid" in the model position dock. A Pyramid is the
//           marker object planners place at the shared project point. Found
//           in the IFC text, so it works before and without 3D picking.
// Contract: pure, no THREE, no DOM. Placement chains and length units come
//           from qcp-placement.js (the audit's own resolver).
// Frames:   world positions are IFC axes (Z up), metres, as written in the
//           file (before any georeference rebase). main.js maps them into the
//           scene through each model's transform.
//
// Candidates, best first (score):
//   site      IfcSite with its own geometry that is not the root site
//   name      IfcBuildingElementProxy with a keyword in Name, ObjectType or
//             Description
//   layer     IfcBuildingElementProxy whose representation sits on a
//             presentation layer named with a keyword (mapped items followed)
//   property  IfcBuildingElementProxy with a keyword in a property value
// A name bonus prefers a project base point over a survey point.

import { parseArgs, refId, refList, unquote } from "./qcp-ifctext.js";
import { placementIndex } from "./qcp-placement.js";

export const COO_PYRAMID_BUILD = 2; // v2: header-only index, arguments read on demand (about 4x faster; worker-safe imports); v1: first version (positioning plan Part 2)

export const DEFAULT_PYRAMID_KEYWORDS = Object.freeze([
  "ifcsite", "pyramid", "pyramide", "coordination", "koordination",
  "nullpunkt", "projektnullpunkt", "vermessungspunkt", "survey point", "base point",
]);

// Rotations that differ by more than this (degrees) get a warning.
export const PYRAMID_ROT_TOLERANCE = 0.5;

const SOURCE_SCORE = { site: 400, name: 300, layer: 200, property: 100 };
const NAME_BONUS = [
  ["projektnullpunkt", 30], ["project base point", 30], ["base point", 25], ["nullpunkt", 25],
  ["vermessungspunkt", 10], ["survey point", 10],
];
const PROXY = "IFCBUILDINGELEMENTPROXY";

/** Keyword list from user text (comma, semicolon or line separated). Empty = defaults. */
export function parseKeywords(text) {
  const list = String(text ?? "").split(/[,;\n]/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  return list.length ? [...new Set(list)] : [...DEFAULT_PYRAMID_KEYWORDS];
}

// Entity index without splitting the whole file: one native regex pass over
// the headers "#12 = IFCTYPE(" keeps each id's type and where its arguments
// start. Arguments are cut out (quotes and nesting respected) and parsed
// only for the ids that are read, once each.
// -> { entities: Map(id -> { id, type, start }), argsOf(id) -> string[] }
function indexEntities(text) {
  const entities = new Map();
  const header = /#(\d+)\s*=\s*([A-Za-z0-9_]+)\s*\(/g;
  let m;
  while ((m = header.exec(text))) {
    // a header starts a statement: only blanks back to ";" or the line start
    let i = m.index - 1;
    while (i >= 0 && (text[i] === " " || text[i] === "\t" || text[i] === "\r")) i--;
    if (i >= 0 && text[i] !== ";" && text[i] !== "\n") continue;
    entities.set(Number(m[1]), { id: Number(m[1]), type: m[2].toUpperCase(), start: header.lastIndex });
  }
  const argsText = (start) => {
    let depth = 0, inString = false;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (c === "'") inString = !inString;
      else if (!inString) {
        if (c === "(") depth++;
        else if (c === ")" && depth-- === 0) return text.slice(start, i);
      }
    }
    return text.slice(start);
  };
  const parsed = new Map();
  const argsOf = (id) => {
    if (!parsed.has(id)) {
      const e = entities.get(id);
      parsed.set(id, e ? parseArgs(argsText(e.start)) : []);
    }
    return parsed.get(id);
  };
  // first argument is "$" (a root placement), read without parsing the rest
  const firstArgIsUnset = (id) => {
    const e = entities.get(id);
    if (!e) return false;
    let i = e.start;
    while (text[i] === " " || text[i] === "\t" || text[i] === "\r" || text[i] === "\n") i++;
    return text[i] === "$";
  };
  return { entities, argsOf, firstArgIsUnset };
}

const pushTo = (map, key, value) => {
  if (key == null) return;
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
};
const round = (v, d = 1e6) => Math.round(v * d) / d;

/**
 * Pyramids of one IFC file.
 *   text            the IFC file as latin1 text
 *   opts.keywords   lower-case keywords (default DEFAULT_PYRAMID_KEYWORDS)
 *   opts.farLimit   metres: a root placement this far was moved by the byte
 *                   rebase (ifc-convert.js LARGE_COORD_LIMIT)
 * Returns { pyramids, farRoot, units, skipped }:
 *   pyramids  [{ id, globalId, name, type, source, sources, keyword, score,
 *              world:{x,y,z}, xDir }] best first; world in IFC axes, metres,
 *              xDir in degrees about Z
 *   farRoot   true when a root placement is beyond farLimit (bytes rebased)
 *   units     null, or why the length unit could not be resolved
 *   skipped   candidates whose placement could not be resolved
 */
export function scanPyramids(text, { keywords = DEFAULT_PYRAMID_KEYWORDS, farLimit = Infinity } = {}) {
  const { entities, argsOf, firstArgIsUnset } = indexEntities(String(text || ""));
  const words = (keywords || []).map((k) => String(k).toLowerCase()).filter(Boolean);
  const keywordIn = (...values) => {
    const s = values.map((v) => unquote(v) || "").join(" ").toLowerCase();
    return words.find((k) => s.includes(k)) || null;
  };

  // one pass: relationships needed below, sites and proxies. Only these
  // types have their arguments parsed (most of a file is geometry).
  const rootSites = new Set(), sites = [], proxies = [];
  const shapesOfRep = new Map(), productsOfShape = new Map(), repsOfItem = new Map();
  const mapsOfRep = new Map(), itemsOfMap = new Map();
  const layers = [], propertyRels = [], localPlacements = [];
  for (const [id, e] of entities) {
    switch (e.type) {
      case "IFCRELAGGREGATES": {
        const a = argsOf(id);
        if (entities.get(refId(a[4]))?.type === "IFCPROJECT")
          for (const r of refList(a[5])) if (entities.get(r)?.type === "IFCSITE") rootSites.add(r);
        break;
      }
      case "IFCPRODUCTDEFINITIONSHAPE":
        for (const r of refList(argsOf(id)[2])) pushTo(shapesOfRep, r, id);
        break;
      case "IFCSHAPEREPRESENTATION":
        for (const it of refList(argsOf(id)[3])) pushTo(repsOfItem, it, id);
        break;
      case "IFCREPRESENTATIONMAP":
        pushTo(mapsOfRep, refId(argsOf(id)[1]), id);
        break;
      case "IFCMAPPEDITEM":
        pushTo(itemsOfMap, refId(argsOf(id)[0]), id);
        break;
      case "IFCPRESENTATIONLAYERASSIGNMENT":
      case "IFCPRESENTATIONLAYERWITHSTYLE":
        layers.push(id);
        break;
      case "IFCRELDEFINESBYPROPERTIES":
        propertyRels.push(id);
        break;
      case "IFCLOCALPLACEMENT":
        localPlacements.push(id);
        break;
      case "IFCSITE":
        sites.push(id);
        pushTo(productsOfShape, refId(argsOf(id)[6]), id);
        break;
      case PROXY:
        proxies.push(id);
        pushTo(productsOfShape, refId(argsOf(id)[6]), id);
        break;
    }
  }

  const found = new Map(); // id -> { sources:Set, keyword }
  const add = (id, source, keyword) => {
    if (!found.has(id)) found.set(id, { sources: new Set(), keyword });
    found.get(id).sources.add(source);
  };

  for (const id of sites) {
    const a = argsOf(id);
    if (a[6] && a[6] !== "$" && !rootSites.has(id)) add(id, "site", keywordIn(a[2], a[4]));
  }
  for (const id of proxies) {
    const a = argsOf(id);
    const k = keywordIn(a[2], a[3], a[4]);
    if (k) add(id, "name", k);
  }

  // layer -> representations (also through mapped items) -> proxies
  const proxiesOfRep = (rep, depth = 0) => {
    const out = [];
    for (const shape of shapesOfRep.get(rep) || [])
      for (const p of productsOfShape.get(shape) || []) if (entities.get(p)?.type === PROXY) out.push(p);
    if (depth < 3)
      for (const map of mapsOfRep.get(rep) || [])
        for (const item of itemsOfMap.get(map) || [])
          for (const outer of repsOfItem.get(item) || []) out.push(...proxiesOfRep(outer, depth + 1));
    return out;
  };
  for (const id of layers) {
    const a = argsOf(id);
    const k = keywordIn(a[0]);
    if (!k) continue;
    for (const item of refList(a[2])) {
      const reps = entities.get(item)?.type === "IFCSHAPEREPRESENTATION" ? [item] : repsOfItem.get(item) || [];
      for (const rep of reps) for (const p of proxiesOfRep(rep)) add(p, "layer", k);
    }
  }

  // property values of proxies only (a keyword in any element's data is noise)
  for (const id of proxies.length ? propertyRels : []) {
    const a = argsOf(id);
    const related = refList(a[4]).filter((o) => entities.get(o)?.type === PROXY);
    if (!related.length) continue;
    const pset = refId(a[5]);
    if (entities.get(pset)?.type !== "IFCPROPERTYSET") continue;
    for (const prop of refList(argsOf(pset)[4])) {
      if (entities.get(prop)?.type !== "IFCPROPERTYSINGLEVALUE") continue;
      const value = /'(.*)'/.exec(argsOf(prop)[2] || "")?.[0];
      const k = value ? keywordIn(value) : null;
      if (k) for (const p of related) add(p, "property", k);
    }
  }

  const placements = placementIndex(entities, argsOf);
  const pyramids = [], skipped = [];
  for (const [id, f] of found) {
    const e = entities.get(id), a = argsOf(id);
    const name = unquote(a[2]) || unquote(a[4]) || `${e.type} #${id}`;
    const at = placements.originOf(id);
    if (!at.origin) { skipped.push({ id, name, reason: at.message || "no placement" }); continue; }
    const sources = [...f.sources].sort((x, y) => SOURCE_SCORE[y] - SOURCE_SCORE[x]);
    const label = `${unquote(a[2])} ${unquote(a[4])}`.toLowerCase();
    const bonus = NAME_BONUS.find(([k]) => label.includes(k))?.[1] || 0;
    const [x, y, z] = at.origin;
    pyramids.push({
      id, globalId: unquote(a[0]), name, type: e.type,
      source: sources[0], sources, keyword: f.keyword,
      score: SOURCE_SCORE[sources[0]] + bonus,
      world: { x: round(x), y: round(y), z: round(z) },
      xDir: round((Math.atan2(at.xAxis[1], at.xAxis[0]) * 180) / Math.PI, 1e4),
    });
  }
  pyramids.sort((p, q) => q.score - p.score || p.name.localeCompare(q.name));

  // byte rebase test, same rule as ifc-convert.js: a root placement point
  // farther than farLimit in plan (file units -> metres)
  let farRoot = false;
  if (!placements.units.status && Number.isFinite(farLimit)) {
    for (const id of localPlacements) {
      if (!firstArgIsUnset(id)) continue;
      const point = argsOf(refId(argsOf(refId(argsOf(id)[1]))[0]))[0] || "";
      const [px, py] = point.replace(/[()]/g, "").split(",").map(Number);
      if (Math.hypot(px, py) * placements.units.scale >= farLimit) { farRoot = true; break; }
    }
  }
  return { pyramids, farRoot, units: placements.units.status ? placements.units.message : null, skipped };
}

const normName = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Default pair: same name (best scored first), else both top-scored.
 * modelList, mainList: scanPyramids().pyramids. -> { model, main, byName } | null
 */
export function pairPyramids(modelList, mainList) {
  if (!modelList?.length || !mainList?.length) return null;
  for (const m of modelList) {
    const t = normName(m.name) && mainList.find((x) => normName(x.name) === normName(m.name));
    if (t) return { model: m, main: t, byName: true };
  }
  return { model: modelList[0], main: mainList[0], byName: false };
}

/** a - b in degrees, folded to (-180, 180]. */
export function angleDiff(a, b) {
  let d = ((+a || 0) - (+b || 0)) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

/**
 * Pose that moves the model so its Pyramid meets the main Pyramid.
 * Translation only (one point cannot define a rotation).
 *   pose         current pose of the model {x,y,z,rot,scale} (IFC terms)
 *   modelPoint   where the model's Pyramid is now (IFC axes, shared frame)
 *   mainPoint    where the main model's Pyramid is now (same frame)
 *   opts.xyOnly  keep the height (plan position only)
 * -> { pose, delta:{x,y,z}, distance, dz }  dz = height difference before
 *    the move, also when xyOnly keeps it
 */
export function pyramidPose(pose, modelPoint, mainPoint, { xyOnly = false } = {}) {
  const dz = (+mainPoint.z || 0) - (+modelPoint.z || 0);
  const delta = {
    x: (+mainPoint.x || 0) - (+modelPoint.x || 0),
    y: (+mainPoint.y || 0) - (+modelPoint.y || 0),
    z: xyOnly ? 0 : dz,
  };
  const p = { x: +pose?.x || 0, y: +pose?.y || 0, z: +pose?.z || 0, rot: +pose?.rot || 0, scale: +pose?.scale > 0 ? +pose.scale : 1 };
  return {
    pose: { ...p, x: round(p.x + delta.x), y: round(p.y + delta.y), z: round(p.z + delta.z) },
    delta,
    distance: Math.hypot(delta.x, delta.y, delta.z),
    dz,
  };
}

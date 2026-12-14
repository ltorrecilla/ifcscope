// ============================================================
// coo-diff.js — Coordination: model A/B diff core (pure, no DOM)
// ------------------------------------------------------------
// Compares two IFC models by GlobalId:
//   added    — in B, not in A
//   removed  — in A, not in B
//   modified — in both, but the ref-free SIGNATURE differs
//
// Signature design (critical): STEP entity ids (#123) renumber on
// every export, so anything containing references is useless for
// comparison. A signature therefore holds only:
//   - the IFC class
//   - direct string attributes (Name, Description, ObjectType,
//     Tag / LongName) via getDirectAttributes
//   - pset/quantity property VALUES ("Pset:::Prop=value"), sorted
// Geometry / placement changes are NOT detected here (D7, later).
//
// P9 (C1, 2026-12-10): one parse per model gives the signatures and
// the spatial tree (buildModelIndex); changes carry a placeholder flag
// (D85: Revit writes empty / 'UNDEFINED' / the property name as value);
// elementRows aligns A and B properties for the Element tab; guidChurn
// warns when an exporter regenerated the GlobalIds.
// The panel lives in coo-diff-panel.js (page and dock, coo-diff-boot.js),
// the 3D views in coo-diff-view.js.
//
// Memory: the parsed text model is dropped after indexing; only
// signatures (every property line per element) and the tree stay.
// ============================================================

import { parseIfc, parseArgs, getPropertiesFromPset, getDirectAttributes } from "./qcp-ifctext.js";

export const COO_BUILD = 4; // v4: pure core (dialog + paint moved out; that dialog became coo-diff-panel.js / coo-diff-view.js in P9 C5-C6), spatial tree, placeholder flags, element rows, GlobalId churn, isType (D90), progress phases (C1b); v3: compare paint takes the shared paint owner; v2: scoped viewer theme

// entity types that carry a GlobalId but are not comparable products
const SKIP_TYPES = new Set([
  "IFCPROJECT",
  "IFCPROPERTYSET",
  "IFCELEMENTQUANTITY",
  "IFCPROPERTYSETDEFINITIONSET",
]);

// Property and quantity entities start with a quoted Name, which looked
// like a GlobalId when it had 22 characters ("Base Offset From Level");
// IfcPropertySetDefinition subtypes (door / window lining and panel
// properties) carry a GlobalId but are not elements. Fixed in P9 C1.
const NOT_ELEMENT = /^IFCPROPERTY|^IFCQUANTITY|^IFCCOMPLEXPROPERTY|PROPERTIES$/;
// IFC GlobalId: 22 characters of the IFC base64 alphabet
const GLOBAL_ID = /^'[0-9A-Za-z_$]{22}'$/;

function isComparable(ent) {
  if (!ent?.type) return false;
  if (ent.type.startsWith("IFCREL")) return false;
  if (SKIP_TYPES.has(ent.type) || NOT_ELEMENT.test(ent.type)) return false;
  // must have a GlobalId as first arg
  const a0 = parseArgs(ent.argsString)[0];
  return !!(a0 && GLOBAL_ID.test(a0));
}

// "(#1,#2)" or "#5" -> [1, 2] / [5]
const refIds = (s) =>
  String(s || "")
    .replace(/[()]/g, "")
    .split(",")
    .map((x) => parseInt(x.replace(/[^0-9]/g, "")))
    .filter((n) => !isNaN(n));

// ------------------------------------------------------------
// signature map: guid -> { cls, name, sig, lines }
// sig = stable string of direct attrs + pset values (ref-free)
// ------------------------------------------------------------
function signaturesOf({ entities, allRels }) {
  // element id -> ["Pset:::Prop=value", ...] gathered from the rels
  const propLines = new Map();
  for (const relId of allRels) {
    const rel = entities.get(relId);
    if (!rel) continue;
    const args = parseArgs(rel.argsString);
    if (args.length < 6) continue;
    const relatedIds = refIds(args[4]);
    const rootRef = entities.get(refIds(args[5])[0]);
    const psets = [];
    if (rootRef) {
      if (rootRef.type === "IFCPROPERTYSET" || rootRef.type === "IFCELEMENTQUANTITY") {
        psets.push(rootRef);
      } else if (rootRef.type === "IFCPROPERTYSETDEFINITIONSET") {
        const setArgs = parseArgs(rootRef.argsString);
        if (setArgs.length >= 1) {
          for (const id of refIds(setArgs[0])) {
            const inner = entities.get(id);
            if (inner && (inner.type === "IFCPROPERTYSET" || inner.type === "IFCELEMENTQUANTITY"))
              psets.push(inner);
          }
        }
      }
    }
    if (!psets.length) continue;
    const lines = [];
    for (const ps of psets) {
      const psArgs = parseArgs(ps.argsString);
      const psName = psArgs[2] ? psArgs[2].replace(/^'|'$/g, "") : "";
      const props = getPropertiesFromPset(ps, psName, entities);
      for (const [k, v] of Object.entries(props)) lines.push(`${k}=${v}`);
    }
    if (!lines.length) continue;
    for (const rid of relatedIds) {
      if (!propLines.has(rid)) propLines.set(rid, []);
      propLines.get(rid).push(...lines);
    }
  }

  const out = new Map(); // guid -> { cls, name, sig, lines }
  for (const [id, ent] of entities) {
    if (!isComparable(ent)) continue;
    const direct = getDirectAttributes(ent);
    const guid = direct["Attributes:::GlobalId"];
    if (!guid) continue;
    const name = direct["Attributes:::Name"] || "";
    const lines = [];
    for (const [k, v] of Object.entries(direct)) {
      if (k === "Attributes:::GlobalId") continue;
      lines.push(`${k}=${v}`);
    }
    lines.push(...(propLines.get(id) || []));
    lines.sort();
    out.set(guid, { cls: ent.type, name, sig: lines.join("\u001E"), lines });
  }
  return out;
}

// ------------------------------------------------------------
// Spatial tree for the Tree tab, keyed by GlobalId:
//   IfcRelAggregates (4 RelatingObject, 5 RelatedObjects)
//   IfcRelContainedInSpatialStructure (4 RelatedElements, 5 RelatingStructure)
// -> { roots: [guid], nodes: Map(guid -> { cls, name, children: [guid] }),
//      unplaced: [guid] }  (compared elements reached by neither rel,
//      e.g. openings, which hang on IfcRelVoidsElement)
// ------------------------------------------------------------
function spatialTreeOf({ entities }, signatures) {
  const guidOfId = new Map();
  const nodes = new Map();
  const nodeOf = (id) => {
    if (guidOfId.has(id)) return guidOfId.get(id);
    const ent = entities.get(id);
    if (!ent) return null;
    const direct = getDirectAttributes(ent);
    const guid = direct["Attributes:::GlobalId"];
    if (!guid) return null;
    guidOfId.set(id, guid);
    if (!nodes.has(guid)) nodes.set(guid, { cls: ent.type, name: direct["Attributes:::Name"] || "", children: [] });
    return guid;
  };
  const hasParent = new Set();
  const link = (parentId, childIds) => {
    const p = nodeOf(parentId);
    if (!p) return;
    for (const cid of childIds) {
      const c = nodeOf(cid);
      if (!c || hasParent.has(c) || c === p) continue; // first parent wins
      hasParent.add(c);
      nodes.get(p).children.push(c);
    }
  };
  for (const ent of entities.values()) {
    if (ent.type === "IFCRELAGGREGATES") {
      const a = parseArgs(ent.argsString);
      link(refIds(a[4])[0], refIds(a[5]));
    } else if (ent.type === "IFCRELCONTAINEDINSPATIALSTRUCTURE") {
      const a = parseArgs(ent.argsString);
      link(refIds(a[5])[0], refIds(a[4]));
    }
  }
  const roots = [...nodes.keys()].filter((g) => !hasParent.has(g));
  // the project first; other roots (loose aggregates) after it
  roots.sort((x, y) => (nodes.get(y).cls === "IFCPROJECT") - (nodes.get(x).cls === "IFCPROJECT"));
  const placed = new Set();
  const walk = (g) => { placed.add(g); for (const c of nodes.get(g).children) walk(c); };
  roots.forEach(walk);
  const unplaced = [...signatures.keys()].filter((g) => !placed.has(g));
  return { roots, nodes, unplaced };
}

/** One parse of an IFC text: { signatures, tree }. */
export function buildModelIndex(ifcText) {
  const model = parseIfc(ifcText);
  const signatures = signaturesOf(model);
  return { signatures, tree: spatialTreeOf(model, signatures) };
}

/** Signatures only (kept for callers of the pre-P9 API). */
export function buildSignatures(ifcText) {
  return signaturesOf(parseIfc(ifcText));
}

// ------------------------------------------------------------
// Placeholders (D85). Revit fills unused parameters with an empty
// value, 'UNDEFINED', or the parameter's own name; a property missing
// on one side counts as empty. A change between two placeholders is
// noise and hidden by default in the panel.
// ------------------------------------------------------------
export function isPlaceholderValue(value, propName) {
  if (value == null) return true;
  const v = String(value).trim();
  return v === "" || v === "$" || v.toUpperCase() === "UNDEFINED" || (propName != null && v === String(propName));
}

// "Set:::Prop" -> ["Set", "Prop"]; direct attributes use the set "Attributes"
const splitPath = (p) => {
  const i = p.indexOf(":::");
  return i < 0 ? ["", p] : [p.slice(0, i), p.slice(i + 3)];
};

// "Set:::Prop=value" lines -> Map(path -> value); the first "=" splits
const linesToMap = (lines) => {
  const m = new Map();
  for (const l of lines || []) {
    const i = l.indexOf("=");
    m.set(l.slice(0, i), l.slice(i + 1));
  }
  return m;
};

// ------------------------------------------------------------
// Type objects (IfcWallType, IFC2x3 IfcWindowStyle / IfcDoorStyle...)
// have GlobalIds and are compared, but have no shape and no place in
// the spatial tree. Entries carry isType; the panel shows them only
// with its "Types" filter, off by default (D90).
// ------------------------------------------------------------
export function isTypeObject(cls) {
  return /TYPE$|STYLE$|^IFCTYPE/.test(String(cls || ""));
}

// ------------------------------------------------------------
// compare two signature maps
// changes per modified element: [{ path, a, b, placeholder }], capped
// at DIFF_CHANGE_CAP; changeCount and placeholderOnly cover them all
// ------------------------------------------------------------
export const DIFF_CHANGE_CAP = 25;

export function compareSignatures(sigA, sigB) {
  const added = [];
  const removed = [];
  const modified = [];
  let unchanged = 0;

  for (const [guid, b] of sigB) {
    const a = sigA.get(guid);
    if (!a) {
      added.push({ guid, cls: b.cls, name: b.name, isType: isTypeObject(b.cls) });
      continue;
    }
    // the class is part of the identity check (header comment; before
    // C1 a class change with equal values counted as unchanged)
    if (a.sig === b.sig && a.cls === b.cls) {
      unchanged++;
      continue;
    }
    const ma = linesToMap(a.lines);
    const mb = linesToMap(b.lines);
    const changes = [];
    let changeCount = 0;
    let placeholderOnly = true;
    for (const p of new Set([...ma.keys(), ...mb.keys()])) {
      const va = ma.has(p) ? ma.get(p) : null;
      const vb = mb.has(p) ? mb.get(p) : null;
      if (va === vb) continue;
      const prop = splitPath(p)[1];
      const placeholder = isPlaceholderValue(va, prop) && isPlaceholderValue(vb, prop);
      if (!placeholder) placeholderOnly = false;
      changeCount++;
      if (changes.length < DIFF_CHANGE_CAP) changes.push({ path: p, a: va, b: vb, placeholder });
    }
    // the class itself changed (same GlobalId, new entity type)
    if (a.cls !== b.cls) {
      placeholderOnly = false;
      changeCount++;
      if (changes.length < DIFF_CHANGE_CAP) changes.unshift({ path: "Attributes:::Class", a: a.cls, b: b.cls, placeholder: false });
    }
    modified.push({
      guid,
      cls: b.cls,
      isType: isTypeObject(b.cls),
      name: b.name || a.name,
      nameA: a.name,
      nameB: b.name,
      changes,
      changeCount,
      truncated: changeCount > changes.length,
      placeholderOnly,
    });
  }

  for (const [guid, a] of sigA) {
    if (!sigB.has(guid)) removed.push({ guid, cls: a.cls, name: a.name, isType: isTypeObject(a.cls) });
  }

  const byCls = (arr) => {
    const m = {};
    for (const e of arr) m[e.cls] = (m[e.cls] || 0) + 1;
    return m;
  };

  return {
    added,
    removed,
    modified,
    counts: {
      added: added.length,
      removed: removed.length,
      modified: modified.length,
      modifiedReal: modified.filter((e) => !e.placeholderOnly).length,
      types: [added, removed, modified].reduce((n, arr) => n + arr.filter((e) => e.isType).length, 0),
      unchanged,
    },
    byClass: {
      added: byCls(added),
      removed: byCls(removed),
      modified: byCls(modified),
    },
  };
}

// ------------------------------------------------------------
// GlobalId churn: share of elements that exist on one side only.
// Above GUID_CHURN_WARN the exporter probably regenerated the
// GlobalIds and the diff is mostly removed + added (panel warns).
// ------------------------------------------------------------
export const GUID_CHURN_WARN = 0.5;

export function guidChurn(report) {
  const { added = 0, removed = 0, modified = 0, unchanged = 0 } = report?.counts || {};
  const total = added + removed + modified + unchanged;
  return total ? (added + removed) / total : 0;
}

// ------------------------------------------------------------
// Element tab: A and B properties of one element, aligned.
// a, b: signature entries ({ lines }) or undefined for a missing side.
// -> [{ set, prop, path, a, b, changed, placeholder }] sorted by set,
//    "Attributes" first, then property; a / b null where absent.
//    changed only when both sides exist and the values differ.
// ------------------------------------------------------------
export function elementRows(a, b) {
  const ma = a ? linesToMap(a.lines) : new Map();
  const mb = b ? linesToMap(b.lines) : new Map();
  const both = !!(a && b);
  const rows = [];
  for (const path of new Set([...ma.keys(), ...mb.keys()])) {
    const [set, prop] = splitPath(path);
    const va = ma.has(path) ? ma.get(path) : null;
    const vb = mb.has(path) ? mb.get(path) : null;
    const changed = both && va !== vb;
    rows.push({
      set, prop, path, a: va, b: vb, changed,
      placeholder: changed && isPlaceholderValue(va, prop) && isPlaceholderValue(vb, prop),
    });
  }
  const rank = (s) => (s === "Attributes" ? 0 : 1);
  rows.sort((x, y) => rank(x.set) - rank(y.set) || x.set.localeCompare(y.set) || x.prop.localeCompare(y.prop));
  return rows;
}

// ------------------------------------------------------------
// full pipeline for two File objects (memory-conscious: one
// parsed model at a time, only signatures and trees retained)
// -> compareSignatures report + a / b: { fileName, elements,
//    signatures, tree }
// onProgress({ phase: "a" | "b" | "compare", fileName? }): the page
// turns phases into translated text (C1b; before: English strings).
// Runs in coo-diff.worker.js; coo-diff-run.js is the page side.
// ------------------------------------------------------------
export async function diffModelFiles(fileA, fileB, { onProgress } = {}) {
  onProgress?.({ phase: "a", fileName: fileA.name });
  const ia = buildModelIndex(await fileA.text());
  onProgress?.({ phase: "b", fileName: fileB.name });
  const ib = buildModelIndex(await fileB.text());
  onProgress?.({ phase: "compare" });
  const report = compareSignatures(ia.signatures, ib.signatures);
  report.a = { fileName: fileA.name, elements: ia.signatures.size, signatures: ia.signatures, tree: ia.tree };
  report.b = { fileName: fileB.name, elements: ib.signatures.size, signatures: ib.signatures, tree: ib.tree };
  return report;
}

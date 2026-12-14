// js/webifc/prp-write-core.js
// Writer core of IFCScope P21 (Add properties). Pure: STEP entity strings
// in, replaced and new STEP lines out; no DOM, no worker messages.
// Built from psetInject / psetApply of js/ifc/ifc-pset-worker.js (Property
// Manager, worker protocol 12) on 2026-12-09. js/ifc/ belongs to the
// Property Manager and is never edited from IFCScope: port wanted fixes
// here by hand.
// Changes against the Property Manager:
// - targets single elements, matched by GlobalId, Element ID only as a
//   fallback (D67); values land on the occurrence, never the type (D68);
// - problems are listed per change (not found, duplicate GlobalId, locked,
//   invalid value, two sets with one name) instead of stopping the save;
// - a set shared with elements outside the target is split (D73): the
//   targets get their own copy, the others keep the original;
// - existing values can be kept instead of overwritten (D71);
// - text outside the Basic Multilingual Plane is written as UTF-16
//   surrogate pairs (the Property Manager wrote 5 hex digits in \X2\);
//   decoding also turns a doubled backslash back into one.

import { parseEntity, splitStepAttributes, newIfcGuid } from "./ifc-merge-step-reader.js";

export const PRP_BUILD = 1;
export const PRP_TYPES = Object.freeze(["IFCLABEL", "IFCTEXT", "IFCBOOLEAN", "IFCINTEGER", "IFCREAL"]);

const NUMERIC_TYPES = /^(IFCREAL|IFCINTEGER|IFC[A-Z]*MEASURE|IFCNUMERICMEASURE|IFCCOUNTMEASURE|IFCPOSITIVE[A-Z]*)$/;
const BOOL_TYPES = /^(IFCBOOLEAN|IFCLOGICAL)$/;
const NOT_A_PRODUCT = /^IFC(REL|PROPERTY|ELEMENTQUANTITY|OWNERHISTORY)|(TYPE|STYLE)$/;

// ---------- STEP text ----------

// STEP string -> text: '' -> ', \\ -> \, \X2\..\X0\ (UTF-16), \X\HH (Latin-1).
export function decodeIfcString(s) {
  if (!s || (s.indexOf("\\") === -1 && s.indexOf("''") === -1)) return s;
  return s.replace(/\\X2\\([0-9A-Fa-f]+)\\X0\\|\\X\\([0-9A-Fa-f]{2})|\\\\|''/g, (m, x2, x) => {
    if (x2) {
      let r = "";
      for (let i = 0; i + 4 <= x2.length; i += 4) r += String.fromCharCode(parseInt(x2.substr(i, 4), 16));
      return r;
    }
    if (x) return String.fromCharCode(parseInt(x, 16));
    return m === "''" ? "'" : "\\";
  });
}

// Text -> STEP string body: doubles apostrophes and backslashes, writes
// non-ASCII and control characters as \X2\ UTF-16 code units.
export function encodeIfcString(s) {
  const str = String(s);
  let out = "", x2 = false;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c > 126 || c < 32) {
      if (!x2) { out += "\\X2\\"; x2 = true; }
      out += c.toString(16).toUpperCase().padStart(4, "0");
    } else {
      if (x2) { out += "\\X0\\"; x2 = false; }
      if (c === 39) out += "''";
      else if (c === 92) out += "\\\\";
      else out += str[i];
    }
  }
  if (x2) out += "\\X0\\";
  return out;
}

function unq(a) {
  if (!a || a === "$") return null;
  const t = a.trim();
  return (t.length >= 2 && t[0] === "'" && t[t.length - 1] === "'") ? decodeIfcString(t.slice(1, -1)) : t;
}

// IfcRoot entities start with a quoted 22-character GlobalId.
function isRootedEntity(p) {
  return p.content.charCodeAt(0) === 39 && p.content.charCodeAt(23) === 39 && p.content.charCodeAt(24) === 44;
}

const fmtReal = (n) => { const s = String(n); return /[.eE]/.test(s) ? s : s + "."; };
function isNumericString(val) {
  if (typeof val === "number") return Number.isFinite(val);
  if (typeof val !== "string") return false;
  const t = val.trim();
  if (t === "" || /^[-+]?0\d/.test(t)) return false; // keep "0042" as text
  return !isNaN(t) && !isNaN(parseFloat(t));
}

// Value without a type (Excel, External Data) -> IFC type and literal.
export function inferValue(val) {
  if (val === true || String(val).trim().toLowerCase() === "true") return { type: "IFCBOOLEAN", literal: ".T." };
  if (val === false || String(val).trim().toLowerCase() === "false") return { type: "IFCBOOLEAN", literal: ".F." };
  if (isNumericString(val)) {
    const n = Number(val);
    return Number.isInteger(n) ? { type: "IFCINTEGER", literal: String(n) } : { type: "IFCREAL", literal: fmtReal(n) };
  }
  return { type: "IFCLABEL", literal: `'${encodeIfcString(String(val))}'` };
}

// Value with a chosen type (By hand) -> literal, or null when it does not fit.
export function explicitLiteral(type, value) {
  const s = String(value ?? "").trim();
  if (type === "IFCBOOLEAN") {
    if (!/^(true|false|1|0|t|f)$/i.test(s)) return null;
    return /^(true|1|t)$/i.test(s) ? ".T." : ".F.";
  }
  if (type === "IFCINTEGER") return s !== "" && Number.isSafeInteger(Number(s)) ? String(Number(s)) : null;
  if (type === "IFCREAL") return s !== "" && Number.isFinite(Number(s)) ? fmtReal(Number(s)) : null;
  if (type === "IFCLABEL" || type === "IFCTEXT") return `'${encodeIfcString(String(value))}'`;
  return null;
}

// Literal for an existing typed value; keeps the old type, null when the value does not fit.
function literalForType(type, oldInner, val) {
  const hasQuotes = oldInner.startsWith("'") && oldInner.endsWith("'");
  if (hasQuotes) return `'${encodeIfcString(String(val))}'`;
  if (BOOL_TYPES.test(type)) {
    const s = String(val).trim().toLowerCase();
    if (s === "true" || s === "t" || s === ".t." || s === "1" || val === true) return ".T.";
    if (s === "false" || s === "f" || s === ".f." || s === "0" || val === false) return ".F.";
    if (type === "IFCLOGICAL" && (s === "u" || s === "unknown" || s === ".u.")) return ".U.";
    return null;
  }
  if (NUMERIC_TYPES.test(type) || /^[-+]?\d/.test(oldInner)) {
    if (!isNumericString(val)) return null;
    const n = Number(val);
    return (type === "IFCINTEGER" || type === "IFCCOUNTMEASURE") ? String(Math.trunc(n)) : fmtReal(n);
  }
  return /^\.[A-Z_]+\.$/.test(String(val)) ? String(val) : null;
}

// Typed literal inner text -> display value ("first", "0.5", "true").
function plainValue(inner) {
  if (inner === ".T.") return "true";
  if (inner === ".F.") return "false";
  if (inner === ".U.") return "unknown";
  return unq(inner) ?? "";
}

// ---------- Index ----------

// Index of one loaded model: what the plan needs to find elements, sets and
// properties. entities: raw STEP records ("#12= IFCWALL(...);"), maxId: highest id.
export function indexModel(entities, maxId) {
  const entIndex = new Map();       // id -> entity array index
  const guidIds = new Map();        // GlobalId -> [id] (products only)
  const productClass = new Map();   // id -> IFC class (products only)
  const psets = new Map();          // psetId -> { name, propRefs: [id], a: attrs }
  const rels = new Map();           // relId -> { objIds: [id], defs: [id] }
  const typeSetLinks = [];          // [objId, [psetId]] from HasPropertySets
  let ownerHistoryId = null;
  for (let i = 0; i < entities.length; i++) {
    const p = parseEntity(entities[i]);
    if (!p) continue;
    entIndex.set(p.id, i);
    const T = p.type;
    if (T === "IFCOWNERHISTORY") { if (ownerHistoryId === null) ownerHistoryId = p.id; continue; }
    if (T === "IFCPROPERTYSET") {
      const a = splitStepAttributes(p.content);
      psets.set(p.id, { name: unq(a[2]) || "", propRefs: ((a[4] || "").match(/#\d+/g) || []).map((x) => x.slice(1)) });
      continue;
    }
    if (T === "IFCRELDEFINESBYPROPERTIES") {
      const a = splitStepAttributes(p.content);
      rels.set(p.id, { objIds: ((a[4] || "").match(/#\d+/g) || []).map((x) => x.slice(1)),
        defs: ((a[5] || "").match(/#\d+/g) || []).map((x) => x.slice(1)) });
      continue;
    }
    if (!isRootedEntity(p) || T.startsWith("IFCREL")) continue;
    if (!NOT_A_PRODUCT.test(T)) {
      productClass.set(p.id, T);
      const g = p.content.slice(1, 23);
      const list = guidIds.get(g);
      if (list) list.push(p.id); else guidIds.set(g, [p.id]);
    } else if (!T.startsWith("IFCPROPERTY")) {
      const refs = (splitStepAttributes(p.content)[5] || "").trim();
      if (refs.startsWith("(")) typeSetLinks.push([p.id, (refs.match(/#\d+/g) || []).map((x) => x.slice(1))]);
    }
  }

  // Element -> set name -> set id; owners per set; two sets with one name.
  const links = new Map(), owners = new Map(), ambiguous = new Set(), relsByPset = new Map();
  const link = (objId, psetId) => {
    const ps = psets.get(psetId);
    if (!ps || !ps.name) return;
    let m = links.get(objId);
    if (!m) links.set(objId, (m = new Map()));
    if (m.has(ps.name) && m.get(ps.name) !== psetId) ambiguous.add(objId + "\u0000" + ps.name);
    m.set(ps.name, psetId);
    if (!owners.has(psetId)) owners.set(psetId, new Set());
    owners.get(psetId).add(objId);
  };
  for (const [relId, rel] of rels) for (const d of rel.defs) {
    if (!relsByPset.has(d)) relsByPset.set(d, []);
    relsByPset.get(d).push(relId);
    for (const o of rel.objIds) link(o, d);
  }
  for (const [objId, ids] of typeSetLinks) if (ids.length && ids.every((id) => psets.has(id))) for (const id of ids) link(objId, id);

  const propParents = new Map();
  for (const [psetId, ps] of psets) for (const pr of ps.propRefs) {
    if (!propParents.has(pr)) propParents.set(pr, new Set());
    propParents.get(pr).add(psetId);
  }
  const rawOf = (id) => { const i = entIndex.get(String(id)); return i === undefined ? null : entities[i]; };
  const propCache = new Map();
  // Property name -> property id of one set (parsed on demand).
  const psetProps = (psetId) => {
    if (propCache.has(psetId)) return propCache.get(psetId);
    const m = new Map();
    for (const pr of psets.get(psetId)?.propRefs || []) {
      const p = parseEntity(rawOf(pr) || "");
      const n = p && unq(splitStepAttributes(p.content)[0]);
      if (n && !m.has(n)) m.set(n, pr);
    }
    propCache.set(psetId, m);
    return m;
  };
  return { entities, entIndex, maxId, ownerHistoryId, guidIds, productClass, psets, rels, relsByPset,
    links, owners, ambiguous, propParents, rawOf, psetProps };
}

// ---------- Plan (precheck) ----------

// Element id of a change, or a reason it has none.
function resolveElement(index, change) {
  const guid = String(change.guid ?? "").trim();
  const hint = change.expressId == null ? null : String(change.expressId);
  if (guid) {
    const ids = index.guidIds.get(guid) || [];
    if (!ids.length) return { reason: "not-found" };
    if (ids.length === 1) return { id: ids[0] };
    return hint && ids.includes(hint) ? { id: hint } : { reason: "duplicate", guid };
  }
  if (hint && index.productClass.has(hint)) return { id: hint };
  return { reason: "not-found" };
}

// Import check (Excel, R4): one result per change, in order, without a plan.
// { status: "ok", elementId, ifcClass } | { status: "not-found" | "duplicate"
// | "locked" | "invalid", reason? }. Same element rules as planChanges.
export function matchChanges(index, changes, rules) {
  return (changes || []).map((change) => {
    const pset = String(change.pset ?? "").trim(), name = String(change.name ?? "").trim();
    if (!pset || !name) return { status: "invalid", reason: "empty-name" };
    const reason = rules.lockReason(pset, name);
    if (reason) return { status: "locked", reason };
    const el = resolveElement(index, change);
    if (el.reason === "duplicate") return { status: "duplicate" };
    if (!el.id) return { status: "not-found" };
    if (change.value === "" || change.value == null) return { status: "invalid", reason: "empty-value" };
    return { status: "ok", elementId: Number(el.id), ifcClass: index.productClass.get(el.id) || "" };
  });
}

// Changes -> plan: what each change will do, and everything to show before
// the save (existing values, shared sets, refusals). Nothing is written.
// change: { guid, expressId, pset, name, value, type?, source? }
export function planChanges(index, changes, rules) {
  const plan = { items: [], existing: [], shared: [], notFound: [], duplicateGuid: [], locked: [], invalid: [], ambiguous: [] };
  const byKey = new Map();
  for (const change of changes) {
    const pset = String(change.pset ?? "").trim(), name = String(change.name ?? "").trim();
    if (!pset || !name) { plan.invalid.push({ change, reason: "empty-name" }); continue; }
    const reason = rules.lockReason(pset, name);
    if (reason) { plan.locked.push({ change, reason }); continue; }
    const el = resolveElement(index, change);
    if (el.reason === "duplicate") { if (!plan.duplicateGuid.includes(el.guid)) plan.duplicateGuid.push(el.guid); continue; }
    if (!el.id) { plan.notFound.push({ change }); continue; }
    if (change.value === "" || change.value == null) { plan.invalid.push({ change, reason: "empty-value" }); continue; }
    let typed;
    if (change.type) {
      if (!PRP_TYPES.includes(change.type)) { plan.invalid.push({ change, reason: "type" }); continue; }
      const literal = explicitLiteral(change.type, change.value);
      if (literal === null) { plan.invalid.push({ change, reason: "value" }); continue; }
      typed = { type: change.type, literal };
    } else typed = inferValue(change.value);
    if (index.ambiguous.has(el.id + "\u0000" + pset)) { plan.ambiguous.push({ change, elementId: el.id }); continue; }

    const item = { key: `${el.id}|${pset}|${name}`, change, elementId: el.id, pset, name,
      newType: typed.type, literal: typed.literal, status: "new-set", psetId: null, propId: null };
    const psetId = index.links.get(el.id)?.get(pset) || null;
    if (psetId) {
      item.psetId = psetId;
      const propId = index.psetProps(psetId).get(name) || null;
      if (!propId) item.status = "append";
      else {
        const over = overwriteArg(index.rawOf(propId), change.value);
        if (!over) { plan.invalid.push({ change, reason: "kind" }); continue; }
        Object.assign(item, { propId, status: over.same ? "same" : "overwrite", newArg: over.arg,
          oldType: over.oldType, newType: over.newType, oldValue: over.oldValue,
          typeChange: over.oldType !== over.newType ? `${over.oldType} -> ${over.newType}` : null });
      }
    }
    // The same element, set and name twice: the last value wins, first place kept.
    const prev = byKey.get(item.key);
    if (prev) plan.items[plan.items.indexOf(prev)] = item; else plan.items.push(item);
    byKey.set(item.key, item);
  }
  for (const it of plan.items) if (it.status === "overwrite") {
    plan.existing.push({ key: it.key, elementId: it.elementId, pset: it.pset, name: it.name,
      oldValue: it.oldValue, newValue: String(it.change.value), oldType: it.oldType, newType: it.newType, typeChange: it.typeChange });
  }
  for (const s of sharedSets(index, plan.items, () => false)) if (s.split) plan.shared.push(s);
  return plan;
}

// Plan -> small structured-clone summary for the page (counts, the existing
// values for the conflict dialog, refusals grouped, long lists capped).
export function planSummary(plan, cap = 200) {
  const counts = { newSet: 0, append: 0, overwrite: 0, same: 0 };
  const key = { "new-set": "newSet", append: "append", overwrite: "overwrite", same: "same" };
  const elements = new Set(), bySource = {};
  for (const it of plan.items) {
    counts[key[it.status]]++;
    elements.add(it.elementId);
    if (it.status === "same") continue;
    const src = it.change.source || "hand";
    bySource[src] = (bySource[src] || 0) + 1;
  }
  const capped = (list, map) => ({ count: list.length, list: list.slice(0, cap).map(map) });
  const grouped = (list, keyOf) => {
    const m = new Map();
    for (const x of list) {
      const g = keyOf(x), k = JSON.stringify(g);
      if (m.has(k)) m.get(k).count++; else m.set(k, { ...g, count: 1 });
    }
    return [...m.values()];
  };
  const ref = (c) => ({ guid: c.guid || "", expressId: c.expressId ?? null, pset: c.pset, name: c.name });
  return {
    counts, elements: elements.size, bySource,
    existing: plan.existing,
    shared: plan.shared.map((s) => ({ name: s.name, targets: s.targets.length, others: s.others.length,
      copies: s.groups.length - (s.keepFirst ? 1 : 0) })),
    notFound: capped(plan.notFound, (n) => ref(n.change)),
    duplicateGuid: capped(plan.duplicateGuid, (g) => g),
    locked: grouped(plan.locked, (l) => ({ pset: l.change.pset, name: l.change.name, reason: l.reason })),
    invalid: grouped(plan.invalid, (l) => ({ pset: String(l.change.pset ?? ""), name: String(l.change.name ?? ""), reason: l.reason })),
    ambiguous: grouped(plan.ambiguous, (a) => ({ pset: a.change.pset })),
  };
}

// New value argument for an existing IfcPropertySingleValue, or null for other kinds.
function overwriteArg(raw, value) {
  const p = raw && parseEntity(raw);
  if (!p || p.type !== "IFCPROPERTYSINGLEVALUE") return null;
  const args = splitStepAttributes(p.content);
  if (args.length < 3) return null;
  const mm = args[2].match(/^([A-Z0-9_]+)\((.*)\)$/);
  let arg, oldType = mm ? mm[1] : null, newType;
  if (mm) {
    const lit = literalForType(mm[1], mm[2], value);
    if (lit === null) { const inf = inferValue(value); arg = `${inf.type}(${inf.literal})`; newType = inf.type; }
    else { arg = `${mm[1]}(${lit})`; newType = mm[1]; }
  } else { const inf = inferValue(value); arg = `${inf.type}(${inf.literal})`; newType = inf.type; }
  return { arg, same: args[2] === arg, oldType, newType, oldValue: mm ? plainValue(mm[2]) : plainValue(args[2]) };
}

// Sets touched by active items, with the split decision (D73): a set is
// edited in place when every owner is a target and all get the same
// changes; otherwise targets are grouped by identical changes and copied.
function sharedSets(index, items, isKept) {
  const bySet = new Map();
  for (const it of items) {
    if (!it.psetId || it.status === "same" || (it.status === "overwrite" && isKept(it))) continue;
    if (!bySet.has(it.psetId)) bySet.set(it.psetId, new Map());
    const perEl = bySet.get(it.psetId);
    if (!perEl.has(it.elementId)) perEl.set(it.elementId, []);
    perEl.get(it.elementId).push(it);
  }
  const out = [];
  for (const [psetId, perEl] of bySet) {
    const groups = new Map();
    for (const [elId, list] of perEl) {
      const sig = JSON.stringify(list.map((i) => [i.name, i.newArg || `${i.newType}(${i.literal})`]).sort());
      if (!groups.has(sig)) groups.set(sig, { elements: [], items: list });
      groups.get(sig).elements.push(elId);
    }
    const owners = index.owners.get(psetId) || new Set();
    const others = [...owners].filter((o) => !perEl.has(o));
    const split = others.length > 0 || groups.size > 1;
    out.push({ psetId, name: index.psets.get(psetId)?.name || "", targets: [...perEl.keys()], others,
      groups: [...groups.values()], split, keepFirst: split && others.length === 0 });
  }
  return out;
}

// ---------- Write ----------

// Plan -> replaced lines (modificationsMap: id -> raw) and new lines.
// opts.keepExisting: true or a Set of item keys whose existing value stays.
// opts.newGuid: GlobalId generator (tests pass a seeded one).
export function writeChanges(index, plan, opts = {}) {
  const newGuid = opts.newGuid || newIfcGuid;
  const keep = opts.keepExisting;
  const isKept = (it) => keep === true || (keep instanceof Set && keep.has(it.key));
  const OH = index.ownerHistoryId ? `#${index.ownerHistoryId}` : "$";
  const mods = new Map(), generated = [], psetAdds = new Map(), psetSwaps = new Map();
  const relObjs = new Map();
  let maxId = index.maxId;
  const stats = { written: 0, overwritten: 0, appended: 0, newProps: 0, newSets: 0, splitSets: 0, typeChanges: 0, kept: 0 };
  const rawOf = (id) => mods.get(id) ?? index.rawOf(id);
  const propLine = (id, name, arg) => `#${id}= IFCPROPERTYSINGLEVALUE('${encodeIfcString(name)}',$,${arg},$);`;
  const withArg = (raw, arg) => {
    const p = parseEntity(raw);
    const a = splitStepAttributes(p.content);
    a[2] = arg;
    return `#${p.id}= ${p.typeRaw}(${a.join(",")});`;
  };

  const sets = sharedSets(index, plan.items, isKept);
  const splitOf = new Map(sets.filter((s) => s.split).map((s) => [s.psetId, s]));
  // Elements of the first group stay on the original set when no owner is left out.
  const inPlace = (it) => {
    const s = splitOf.get(it.psetId);
    return !s || (s.keepFirst && s.groups[0].elements.includes(it.elementId));
  };

  // Pass 1, in change order: overwrite and append in sets edited in place.
  const newSetNeeds = new Map(); // set name -> Map elementId -> [item]
  for (const it of plan.items) {
    if (it.status === "same") continue;
    if (it.status === "overwrite" && isKept(it)) { stats.kept++; continue; }
    if (it.status === "new-set") {
      if (!newSetNeeds.has(it.pset)) newSetNeeds.set(it.pset, new Map());
      const m = newSetNeeds.get(it.pset);
      if (!m.has(it.elementId)) m.set(it.elementId, []);
      m.get(it.elementId).push(it);
      continue;
    }
    if (!inPlace(it)) continue;
    if (it.status === "overwrite") {
      if ((index.propParents.get(it.propId)?.size || 0) > 1) {
        // The property is also in another set: write a new one for this set only.
        maxId++;
        generated.push(withArg(rawOf(it.propId), it.newArg).replace(/^#\d+=/, `#${maxId}=`));
        if (!psetSwaps.has(it.psetId)) psetSwaps.set(it.psetId, new Map());
        psetSwaps.get(it.psetId).set(it.propId, String(maxId));
      } else mods.set(it.propId, withArg(rawOf(it.propId), it.newArg));
      stats.overwritten++;
      if (it.typeChange) stats.typeChanges++;
    } else {
      maxId++;
      generated.push(propLine(maxId, it.name, `${it.newType}(${it.literal})`));
      if (!psetAdds.has(it.psetId)) psetAdds.set(it.psetId, []);
      psetAdds.get(it.psetId).push(`#${maxId}`);
      stats.appended++;
    }
    stats.written++;
  }

  // Pass 2: new sets, one per set name and group of elements with equal values.
  for (const [psetName, perEl] of newSetNeeds) {
    const groups = new Map();
    for (const [elId, list] of perEl) {
      const sig = JSON.stringify(list.map((i) => [i.name, i.newType, i.literal]));
      if (!groups.has(sig)) groups.set(sig, { elements: [], items: list });
      groups.get(sig).elements.push(elId);
    }
    for (const g of groups.values()) {
      const propIds = [];
      for (const it of g.items) {
        maxId++;
        generated.push(propLine(maxId, it.name, `${it.newType}(${it.literal})`));
        propIds.push(`#${maxId}`);
      }
      maxId++;
      const psetId = maxId;
      generated.push(`#${psetId}= IFCPROPERTYSET('${newGuid()}',${OH},'${encodeIfcString(psetName)}',$,(${propIds.join(",")}));`);
      maxId++;
      generated.push(`#${maxId}= IFCRELDEFINESBYPROPERTIES('${newGuid()}',${OH},$,$,(${g.elements.map((e) => "#" + e).join(",")}),#${psetId});`);
      stats.newSets++;
      stats.newProps += g.items.length;
      stats.written += g.items.length * g.elements.length;
    }
  }

  // Pass 3: split shared sets (D73): copy the set and its properties for each group.
  for (const s of splitOf.values()) {
    const orig = parseEntity(index.rawOf(s.psetId));
    const oa = splitStepAttributes(orig.content);
    s.groups.forEach((g, gi) => {
      if (gi === 0 && s.keepFirst) return;
      const byName = new Map(g.items.map((i) => [i.name, i]));
      const propIds = [];
      for (const pr of index.psets.get(s.psetId).propRefs) {
        const raw = rawOf(pr);
        const p = raw && parseEntity(raw);
        if (!p) continue;
        const name = unq(splitStepAttributes(p.content)[0]);
        const it = byName.get(name);
        maxId++;
        let line = `#${maxId}= ${p.typeRaw}(${p.content});`;
        if (it && it.status === "overwrite") {
          line = withArg(line, it.newArg);
          stats.overwritten++;
          if (it.typeChange) stats.typeChanges++;
          stats.written += g.elements.length;
        }
        generated.push(line);
        propIds.push(`#${maxId}`);
      }
      for (const it of g.items) if (it.status === "append") {
        maxId++;
        generated.push(propLine(maxId, it.name, `${it.newType}(${it.literal})`));
        propIds.push(`#${maxId}`);
        stats.appended++;
        stats.written += g.elements.length;
      }
      maxId++;
      const copyId = maxId;
      generated.push(`#${copyId}= ${orig.typeRaw}('${newGuid()}',${oa[1]},${oa[2]},${oa[3]},(${propIds.join(",")}));`);
      maxId++;
      generated.push(`#${maxId}= IFCRELDEFINESBYPROPERTIES('${newGuid()}',${OH},$,$,(${g.elements.map((e) => "#" + e).join(",")}),#${copyId});`);
      // Take the group off the original relations; other sets of a relation follow them.
      const moved = new Set(g.elements);
      for (const relId of index.relsByPset.get(s.psetId) || []) {
        const rel = index.rels.get(relId);
        const cur = relObjs.get(relId) || rel.objIds;
        const gone = cur.filter((o) => moved.has(o));
        if (!gone.length) continue;
        relObjs.set(relId, cur.filter((o) => !moved.has(o)));
        const rest = rel.defs.filter((d) => d !== s.psetId);
        if (rest.length) {
          maxId++;
          const defs = rest.length === 1 ? `#${rest[0]}` : `(${rest.map((d) => "#" + d).join(",")})`;
          generated.push(`#${maxId}= IFCRELDEFINESBYPROPERTIES('${newGuid()}',${OH},$,$,(${gone.map((e) => "#" + e).join(",")}),${defs});`);
        }
      }
      stats.splitSets++;
    });
  }

  // Set property lists: appended refs and swapped shared properties.
  for (const psetId of new Set([...psetAdds.keys(), ...psetSwaps.keys()])) {
    const p = parseEntity(rawOf(psetId));
    const a = splitStepAttributes(p.content);
    const swaps = psetSwaps.get(psetId) || new Map();
    const cur = (a[4] || "$").trim();
    let refs = cur.startsWith("(") ? cur.slice(1, -1).trim() : "";
    if (swaps.size) refs = refs.split(",").map((r) => { const id = r.trim().slice(1); return swaps.has(id) ? "#" + swaps.get(id) : r.trim(); }).join(",");
    const adds = psetAdds.get(psetId) || [];
    a[4] = "(" + (refs ? refs + (adds.length ? "," : "") : "") + adds.join(",") + ")";
    mods.set(psetId, `#${p.id}= ${p.typeRaw}(${a.join(",")});`);
  }
  for (const [relId, objIds] of relObjs) {
    const p = parseEntity(rawOf(relId));
    const a = splitStepAttributes(p.content);
    a[4] = `(${objIds.map((o) => "#" + o).join(",")})`;
    mods.set(relId, `#${p.id}= ${p.typeRaw}(${a.join(",")});`);
  }
  return { modificationsMap: mods, generatedLines: generated, stats, maxId };
}

// ---------- Output ----------

const safeComment = (s) => String(s).replace(/\*\//g, "* /").replace(/[\r\n]+/g, " ");

// Banner comment after the header, same layout as the Property Manager.
function bannerText(banner) {
  const lines = ["* IFC Operations with liteAECO.com", `* Action: ${banner.actionLabel}`, `* Module: ${banner.moduleName}`];
  if (banner.lines?.length) { lines.push("*"); for (const l of banner.lines) lines.push("* " + safeComment(l)); }
  return "/******************************************************\n" + lines.join("\n") + "\n*******************************************************/";
}

// model: { header, footer, entities } from streamStepFile; written: writeChanges
// result -> new file text, one chunk (string) at a time, so the worker can
// encode and drop each chunk (memory on big models).
export function* iterOutput(model, written, banner) {
  yield model.header.replace(/\/\*[\s\S]*?\*\//g, "").trim() + "\n\n" + bannerText(banner) + "\nDATA;\n";
  let lines = [];
  for (const raw of model.entities) {
    const p = parseEntity(raw);
    if (!p) continue;
    lines.push(written.modificationsMap.get(p.id) ?? raw);
    if (lines.length >= 50000) { yield lines.join("\n") + "\n"; lines = []; }
  }
  for (const raw of written.generatedLines) {
    lines.push(raw);
    if (lines.length >= 50000) { yield lines.join("\n") + "\n"; lines = []; }
  }
  if (lines.length) yield lines.join("\n") + "\n";
  yield model.footer;
}

// Same output as one array of chunks (tests, small files).
export function buildOutput(model, written, banner) {
  return [...iterOutput(model, written, banner)];
}

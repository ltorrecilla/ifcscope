// ============================================================
// ins-collect.js: Model Insights data collection (P4 S1)
// ============================================================
// Reads one loaded model from the fragments engine into plain records.
// No DOM; the engine model is passed in (feature modules never import
// main.js; ins-boot gets models through window.__cooModels).
//
//   collectModel(model, { file, chunkSize, onProgress, isCancelled, onlyIds })
//     -> { units, storeys, types, materials, elements, stats } | null
//   scanModel(model) -> { classes: Map(category -> ids), total, ms }
//   collectCustom(model, { classes, file, chunkSize, onProgress, onChunk,
//     isCancelled }) -> { units, storeys, types, elements, stats } | null
//     (P20 C1) every instance of the given classes, with or without
//     geometry; every set read; text, numbers and booleans kept with
//     their IFC value type (flattenCustom)
//     (S6b) element ids per IFC class, items with geometry only, from
//     the engine's category index: no property read, so it is fast
//
// Output (all plain data, local ids of THIS model only):
//   units      unitScales() result + source ("model" | "ifc-text")
//   storeys    Map(storeyId -> { name, elevation })
//   types      Map(typeId -> { id, category, name, qto, psets, materialIds })
//   materials  Map(id -> materialDefinition())
//   elements   [{ id, guid, category, name, objectType, storeyId, parentId,
//                 typeId, qto, psets, materialIds, classifications }]
//
// Elements are read in two steps (2026-12-07): references first, then
// only the quantity sets, the property sets the rules use and each type
// once; other property sets are not read.
//
// Collection never decides: duplicate quantities and odd values are kept
// as found (quantity rules live in ins-quantities.js, S2). Elements are
// the items with geometry; assembly parents without geometry (curtain
// walls, stairs) appear only as parentId of their parts.
// ============================================================

import { unitsFromProjectItem, unitsFromIfcText, unitScales, needsTextFallback } from "./ins-units.js";
import { assemblyParents, scopeOf } from "./ins-aggregate.js";
import { isVendorSet } from "./ins-quantities.js";
import { mepKindOf, realLengthSource, SEGMENT_KINDS } from "./ins-mep.js";

export { INS_BUILD } from "./ins-units.js";

const v = (attr) => (attr && typeof attr === "object" && "value" in attr ? attr.value : attr);
const cat = (item) => String(v(item?._category) || "").toUpperCase();
const lid = (item) => {
  const n = Number(v(item?._localId));
  return Number.isFinite(n) ? n : null;
};
const text = (attr) => {
  const s = v(attr);
  return s == null || s === "" ? null : String(s);
};

// spatial containers: they hold elements but are not elements themselves
const SPATIAL = /^IFC(PROJECT|SITE|BUILDING|BUILDINGSTOREY|SPACE|FACILITY|FACILITYPART|BRIDGE|BRIDGEPART|ROAD|ROADPART|RAILWAY|RAILWAYPART|MARINEFACILITY|MARINEPART|EXTERNALSPATIALELEMENT|SPATIALZONE)$/;

/**
 * Walks getSpatialStructure() once. Category group nodes (localId null)
 * name the category of the items below them. Returns
 * { byId: Map(id -> { category, storeyId, parentId }), storeyIds }.
 * parentId = nearest element ancestor (assembly parts); spaces pass
 * their storey down and are never parents.
 */
export function indexSpatialTree(tree) {
  const byId = new Map();
  const storeyIds = [];
  const stack = [{ node: tree, groupCat: "", storeyId: null, parentId: null }];
  while (stack.length) {
    const { node, groupCat, storeyId, parentId } = stack.pop();
    if (!node) continue;
    let nextGroup = "";
    let nextStorey = storeyId;
    let nextParent = parentId;
    if (node.localId == null) {
      nextGroup = String(node.category || "").toUpperCase();
      nextStorey = storeyId;
    } else {
      const id = Number(node.localId);
      const category = String(node.category || groupCat || "").toUpperCase();
      if (category === "IFCBUILDINGSTOREY") {
        storeyIds.push(id);
        nextStorey = id;
      } else if (category === "IFCSPACE") {
        byId.set(id, { category, storeyId, parentId: null });
      } else if (!SPATIAL.test(category)) {
        byId.set(id, { category, storeyId, parentId });
        nextParent = id;
      }
    }
    const kids = node.children || [];
    for (let i = kids.length - 1; i >= 0; i--) {
      stack.push({ node: kids[i], groupCat: nextGroup, storeyId: nextStorey, parentId: nextParent });
    }
  }
  return { byId, storeyIds };
}

const QTY_KIND = {
  IFCQUANTITYLENGTH: ["length", "LengthValue"],
  IFCQUANTITYAREA: ["area", "AreaValue"],
  IFCQUANTITYVOLUME: ["volume", "VolumeValue"],
  IFCQUANTITYWEIGHT: ["mass", "WeightValue"],
  IFCQUANTITYCOUNT: ["count", "CountValue"],
  IFCQUANTITYTIME: ["time", "TimeValue"],
};

function readQuantitySet(item) {
  const quantities = [];
  for (const q of item?.Quantities || []) {
    const kind = QTY_KIND[cat(q)];
    if (!kind) continue; // complex quantities: not used in v1
    const value = Number(v(q[kind[1]]));
    if (!Number.isFinite(value)) continue;
    quantities.push({ name: text(q.Name), kind: kind[0], value });
  }
  return { set: text(item?.Name), quantities };
}

// Text kept for the MEP view (S6c.1): system and size, by property name
const KEEP_TEXT = /^(system ?name|system ?type|system ?classification|size|nominal ?size)$/i;

// Numeric property values: measures, numbers, and text that starts like a
// number ("1,85 m²"); text is parsed later by the quantity rules. Plus the
// few text values the MEP view groups by (KEEP_TEXT).
function readNumericProps(item) {
  const props = [];
  for (const p of item?.HasProperties || []) {
    const raw = p?.NominalValue;
    const value = v(raw);
    const type = raw && typeof raw === "object" ? raw.type || null : null;
    const name = text(p.Name);
    if (typeof value === "number" && Number.isFinite(value)) props.push({ name, value, type });
    else if (typeof value === "string" && (/^\s*[-+]?\d/.test(value) || KEEP_TEXT.test(name || ""))) props.push({ name, value, type });
  }
  return props;
}

function readDefinitions(list, out) {
  for (const def of list || []) {
    const c = cat(def);
    if (c === "IFCELEMENTQUANTITY") out.qto.push(readQuantitySet(def));
    else if (c === "IFCPROPERTYSET") {
      const props = readNumericProps(def);
      if (props.length) out.psets.push({ set: text(def.Name), props });
    }
  }
}

const isTypeObject = (c) => /TYPE$|STYLE$/.test(c);

function readType(item, types, materialIds) {
  const id = lid(item);
  if (id == null) return null;
  if (!types.has(id)) {
    const type = { id, category: cat(item), name: text(item.Name), qto: [], psets: [], materialIds: [] };
    readDefinitions(item.HasPropertySets, type);
    for (const a of item.HasAssociations || []) {
      const mid = lid(a);
      if (mid != null && /^IFCMATERIAL/.test(cat(a))) { type.materialIds.push(mid); materialIds.add(mid); }
    }
    types.set(id, type);
  }
  return id;
}

/**
 * One element record from a getItemsData item read with IsDefinedBy,
 * IsTypedBy and HasAssociations. Type objects go into `types` once;
 * material definition ids are added to `materialIds` for a second read.
 */
export function flattenElement(item, { index = null, types, materialIds }) {
  const id = lid(item);
  const where = index?.byId?.get(id);
  const rec = {
    id,
    guid: text(item?._guid),
    category: cat(item) || where?.category || "",
    name: text(item?.Name),
    objectType: text(item?.ObjectType),
    storeyId: where ? where.storeyId : null,
    parentId: where ? where.parentId : null,
    typeId: null,
    qto: [],
    psets: [],
    materialIds: [],
    classifications: [],
  };
  for (const t of item?.IsTypedBy || []) rec.typeId = readType(t, types, materialIds) ?? rec.typeId;
  for (const def of item?.IsDefinedBy || []) {
    if (isTypeObject(cat(def))) rec.typeId = rec.typeId ?? readType(def, types, materialIds);
  }
  readDefinitions(item?.IsDefinedBy, rec);
  for (const a of item?.HasAssociations || []) {
    const c = cat(a);
    if (c === "IFCCLASSIFICATIONREFERENCE") {
      rec.classifications.push({ code: text(a.Identification) ?? text(a.ItemReference), name: text(a.Name) });
    } else if (/^IFCMATERIAL/.test(c)) {
      const mid = lid(a);
      if (mid != null) { rec.materialIds.push(mid); materialIds.add(mid); }
    }
  }
  return rec;
}

const firstName = (list) => text((list || [])[0]?.Name);

/**
 * Plain material definition from a getItemsData item read with
 * MaterialLayers / MaterialConstituents / MaterialProfiles / Materials /
 * ForLayerSet / ForProfileSet relations. Usages point to their set (ref).
 * Thicknesses stay in the model's length unit; fractions as declared
 * (null when missing: those stay unallocated, roadmap rule).
 */
export function materialDefinition(item) {
  const id = lid(item);
  const c = cat(item);
  if (c === "IFCMATERIALLAYERSETUSAGE") return { id, kind: "usage", ref: lid((item.ForLayerSet || [])[0]) };
  if (c === "IFCMATERIALPROFILESETUSAGE" || c === "IFCMATERIALPROFILESETUSAGETAPERING") {
    return { id, kind: "usage", ref: lid((item.ForProfileSet || [])[0]) };
  }
  if (c === "IFCMATERIALLAYERSET") {
    return {
      id, kind: "layers", name: text(item.LayerSetName),
      parts: (item.MaterialLayers || []).map((l) => ({
        material: firstName(l.Material) ?? text(l.Name),
        thickness: Number.isFinite(Number(v(l.LayerThickness))) ? Number(v(l.LayerThickness)) : null,
      })),
    };
  }
  if (c === "IFCMATERIALCONSTITUENTSET") {
    return {
      id, kind: "constituents", name: text(item.Name),
      parts: (item.MaterialConstituents || []).map((k) => {
        const f = Number(v(k.Fraction));
        return { material: firstName(k.Material) ?? text(k.Name), fraction: Number.isFinite(f) && v(k.Fraction) != null ? f : null, category: text(k.Category) };
      }),
    };
  }
  if (c === "IFCMATERIALPROFILESET") {
    return { id, kind: "profiles", name: text(item.Name), parts: (item.MaterialProfiles || []).map((p) => ({ material: firstName(p.Material) ?? text(p.Name) })) };
  }
  if (c === "IFCMATERIALLIST") {
    return { id, kind: "list", name: null, parts: (item.Materials || []).map((m) => ({ material: text(m.Name) })) };
  }
  return { id, kind: "material", name: text(item?.Name) };
}

const MATERIAL_RELATIONS = {
  MaterialLayers: { attributes: true, relations: true },
  MaterialConstituents: { attributes: true, relations: true },
  MaterialProfiles: { attributes: true, relations: true },
  Materials: { attributes: true, relations: false },
  // attributes on: without them the engine drops the nested _localId
  ForLayerSet: { attributes: true, relations: false },
  ForProfileSet: { attributes: true, relations: false },
};


// attributesDefault true everywhere: an attribute list also filters the
// nested items, which then lose LengthValue / NominalValue (seen on
// Ifc4_Revit_ARC).
// Read speed (2026-12-07): reading every property set of every element
// made Labor (22,868 elements, 81,869 sets) take 342 s. Two steps instead:
// the elements with their definitions as references only, then once each
// the quantity sets, the property sets the rules use and the types (34 s,
// same rows). The engine returns every item for an empty id list: never
// call getItemsData([]).
const ELEMENT_REFS = {
  attributesDefault: true,
  relations: {
    IsDefinedBy: { attributes: true, relations: false },
    IsTypedBy: { attributes: true, relations: false },
    HasAssociations: { attributes: true, relations: false },
  },
};
const SET_READ = {
  attributesDefault: true,
  relations: { HasProperties: { attributes: true, relations: false }, Quantities: { attributes: true, relations: false } },
};
const TYPE_READ = {
  attributesDefault: true,
  relations: { HasPropertySets: { attributes: true, relations: true }, HasAssociations: { attributes: true, relations: false } },
};

// property sets read: the quantity rules' vendor sets (ins-quantities),
// Revit dimension sets (S6c segment length) and the sets holding MEP
// system and size names (S6c; Revit also writes "Size" in its "Other" and
// "Text" sets) and quantities written as property sets ("Pset_Quantity*",
// "Qto_*", S6f); quantity sets and types are always read
const READ_SET = /dimensions$|mechanical|electrical|plumbing|piping|system|segment|fitting|terminal|distribution|other$|^text$|^pset_quantity|^qto_/i;
const wantedSet = (name) => isVendorSet(name) || READ_SET.test(String(name || ""));

/** Reads items by id in chunks; an empty list reads nothing. */
async function readByIds(model, ids, opts, chunkSize) {
  const out = [];
  for (let i = 0; i < ids.length; i += chunkSize) out.push(...((await model.getItemsData(ids.slice(i, i + chunkSize), opts)) || []));
  return out;
}

/**
 * One chunk of elements in two steps; definitions are swapped in for their
 * references, so flattenElement sees the same shape as a full read.
 * typeCache: Map(typeId -> type item), shared by all chunks.
 */
async function readElements(model, ids, typeCache, chunkSize, wanted = wantedSet) {
  if (!ids.length) return [];
  const items = (await model.getItemsData(ids, ELEMENT_REFS)) || [];
  const setIds = new Set();
  const typeIds = new Set();
  for (const item of items) {
    for (const d of item?.IsDefinedBy || []) {
      const id = lid(d);
      if (id == null) continue;
      const c = cat(d);
      if (isTypeObject(c)) { if (!typeCache.has(id)) typeIds.add(id); }
      else if (c === "IFCELEMENTQUANTITY" || (c === "IFCPROPERTYSET" && wanted(text(d.Name)))) setIds.add(id);
    }
    for (const d of item?.IsTypedBy || []) {
      const id = lid(d);
      if (id != null && !typeCache.has(id)) typeIds.add(id);
    }
  }
  const sets = new Map();
  for (const d of await readByIds(model, [...setIds], SET_READ, chunkSize)) sets.set(lid(d), d);
  for (const d of await readByIds(model, [...typeIds], TYPE_READ, chunkSize)) typeCache.set(lid(d), d);
  for (const item of items) {
    if (!item) continue;
    item.IsDefinedBy = (item.IsDefinedBy || []).map((d) => (isTypeObject(cat(d)) ? typeCache.get(lid(d)) : sets.get(lid(d)))).filter(Boolean);
    item.IsTypedBy = (item.IsTypedBy || []).map((d) => typeCache.get(lid(d))).filter(Boolean);
  }
  return items;
}

const yieldToPage = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * S6g (D34.9): box size in metres ({ long, short, diag }) for MEP segments whose
 * length is only a number without unit, so ins-mep can check the unit.
 * Only those elements; an engine without getBoxes leaves them without box.
 */
async function readSegmentBoxes(model, elements, types, chunkSize) {
  if (typeof model?.getBoxes !== "function") return;
  const need = elements.filter((e) => {
    const type = e.typeId != null ? types.get(e.typeId) : null;
    return SEGMENT_KINDS.has(mepKindOf(e.category, type?.category)) && realLengthSource(e, type);
  });
  for (let i = 0; i < need.length; i += chunkSize) {
    const part = need.slice(i, i + chunkSize);
    let boxes = [];
    try { boxes = (await model.getBoxes(part.map((e) => e.id))) || []; } catch (err) { return; }
    part.forEach((e, k) => {
      const b = boxes[k];
      if (!b?.min || !b?.max) return;
      const d = ["x", "y", "z"].map((a) => Math.abs(b.max[a] - b.min[a]));
      if (d.every(Number.isFinite)) e.box = { long: Math.max(...d), short: Math.min(...d), diag: Math.hypot(...d) };
    });
  }
}

/** Units of one model: fragments first, IFC text only when needed (F3). */
export async function readModelUnits(model, file = null) {
  let found = { list: [], unknown: 0 };
  try {
    const projects = (await model.getItemsOfCategories([/^IFCPROJECT$/]))?.IFCPROJECT || [];
    if (projects.length) {
      // attributesDefault true: with false the nested unit items come back
      // without UnitType / Prefix / Name
      const [project] = await model.getItemsData(projects.slice(0, 1), {
        attributesDefault: true,
        relations: { UnitsInContext: { attributes: true, relations: true } },
      });
      found = unitsFromProjectItem(project);
    }
  } catch (err) { /* no project item: units stay unknown */ }
  const scales = unitScales(found.list);
  if (needsTextFallback(scales, found.unknown) && typeof file?.text === "function") {
    try {
      const fromText = unitScales(unitsFromIfcText(await file.text()).list);
      return { ...fromText, source: "ifc-text" };
    } catch (err) { /* unreadable file: keep the fragments result */ }
  }
  return { ...scales, source: "model" };
}

/** Storey names and elevations: Map(storeyId -> { name, elevation }). */
async function readStoreys(model, storeyIds) {
  const storeys = new Map();
  if (!storeyIds?.length) return storeys;
  try {
    const items = await model.getItemsData(storeyIds, { attributesDefault: false, attributes: ["Name", "Elevation"] });
    for (const s of items || []) {
      const id = lid(s);
      if (id == null) continue;
      const elevation = Number(v(s.Elevation));
      storeys.set(id, { name: text(s.Name), elevation: Number.isFinite(elevation) ? elevation : null });
    }
  } catch (err) { /* storey names unavailable */ }
  return storeys;
}

/**
 * Element ids per IFC class (items with geometry only). Reads only the
 * engine's category index, the spatial tree and the storey names, never
 * element properties. Class names upper case.
 * -> { classes: Map(class -> ids), elements: Map(id -> { storeyId, scope }),
 *      storeys: Map(storeyId -> { name, elevation }), total, ms }
 */
export async function scanModel(model) {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  // S6b+3: storey and scope per element, from the spatial tree only
  let index = { byId: new Map(), storeyIds: [] };
  try { index = indexSpatialTree(await model.getSpatialStructure()); } catch (err) { /* no tree: no storeys */ }
  const storeys = await readStoreys(model, index.storeyIds);
  const parents = assemblyParents(index.byId.values());
  const elements = new Map();
  const geometry = new Set(await model.getItemsIdsWithGeometry());
  const categories = (await model.getCategories()) || [];
  const escape = (c) => String(c).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const byCat = categories.length
    ? (await model.getItemsOfCategories(categories.map((c) => new RegExp(`^${escape(c)}$`)))) || {}
    : {};
  const classes = new Map();
  let total = 0;
  for (const [category, ids] of Object.entries(byCat)) {
    const list = (ids || []).filter((id) => geometry.has(id));
    if (!list.length) continue;
    const key = category.toUpperCase();
    classes.set(key, (classes.get(key) || []).concat(list));
    total += list.length;
    for (const id of list) {
      elements.set(id, { storeyId: index.byId.get(id)?.storeyId ?? null, scope: scopeOf({ id, category: key }, parents) });
    }
  }
  const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
  return { classes, elements, storeys, total, ms: Math.round(t1 - t0) };
}

// Material definitions by id into `materials`: sets and usages, usages
// then their sets (up to three rounds). `asked` keeps ids already read.
async function readMaterials(model, ids, materials, asked, chunkSize) {
  let pending = ids.filter((id) => !asked.has(id));
  for (let round = 0; round < 3 && pending.length; round++) {
    for (const id of pending) asked.add(id);
    const next = [];
    for (let i = 0; i < pending.length; i += chunkSize) {
      const items = await model.getItemsData(pending.slice(i, i + chunkSize), { attributesDefault: true, relations: MATERIAL_RELATIONS });
      for (const item of items || []) {
        const def = materialDefinition(item);
        if (def.id == null) continue;
        materials.set(def.id, def);
        if (def.kind === "usage" && def.ref != null && !asked.has(def.ref)) next.push(def.ref);
      }
    }
    pending = [...new Set(next)];
  }
}

/**
 * Collects one model. Reads elements in chunks and yields to the page
 * between them. isCancelled() is asked between chunks: true -> null.
 * onChunk(partial) (S6h): after each chunk, the data read so far with
 * its materials and boxes: { units, storeys, types, materials, elements,
 * done, total }. Live objects: read them, do not change them.
 */
export async function collectModel(model, { file = null, chunkSize = 500, onProgress = null, onChunk = null, isCancelled = () => false, onlyIds = null } = {}) {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const units = await readModelUnits(model, file);

  let index = { byId: new Map(), storeyIds: [] };
  try { index = indexSpatialTree(await model.getSpatialStructure()); } catch (err) { /* no tree: no storeys */ }
  const storeys = await readStoreys(model, index.storeyIds);

  // onlyIds (S6b): the elements of one discipline, from scanModel
  const ids = Array.isArray(onlyIds) ? onlyIds : await model.getItemsIdsWithGeometry();
  const types = new Map();
  const typeCache = new Map();
  const materialIds = new Set();
  const materials = new Map();
  const asked = new Set();
  const elements = [];
  // per chunk: elements, then their segment boxes and materials, so a
  // partial result is complete for what it holds (S6h)
  for (let i = 0; i < ids.length; i += chunkSize) {
    if (isCancelled()) return null;
    const items = await readElements(model, ids.slice(i, i + chunkSize), typeCache, chunkSize);
    const chunk = [];
    for (const item of items || []) if (item) chunk.push(flattenElement(item, { index, types, materialIds }));
    await readSegmentBoxes(model, chunk, types, chunkSize);
    await readMaterials(model, [...materialIds], materials, asked, chunkSize);
    for (const e of chunk) elements.push(e);
    const done = Math.min(i + chunkSize, ids.length);
    onProgress?.(done, ids.length);
    onChunk?.({ units, storeys, types, materials, elements, done, total: ids.length });
    await yieldToPage();
  }
  if (isCancelled()) return null;

  const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
  return {
    units,
    storeys,
    types,
    materials,
    elements,
    stats: {
      elements: elements.length,
      withQto: elements.filter((e) => e.qto.length || types.get(e.typeId)?.qto.length).length,
      withMaterial: elements.filter((e) => e.materialIds.length || types.get(e.typeId)?.materialIds.length).length,
      types: types.size,
      materials: materials.size,
      ms: Math.round(t1 - t0),
    },
  };
}

// ---------- P20 C1: Custom view read ----------

// Attributes the Custom view can group by (D46)
export const CUSTOM_ATTRS = ["Name", "LongName", "ObjectType", "Description", "Tag", "PredefinedType"];

const plain = (raw) => {
  const x = v(raw);
  return x === "" || x == null ? null : x;
};

// Property values of one set: single values and enumerations (joined);
// quantities with their kind. Empty values are left out (D49: missing).
function customProps(def, out) {
  const c = cat(def);
  const set = text(def?.Name);
  if (c === "IFCELEMENTQUANTITY") {
    for (const q of def?.Quantities || []) {
      const kind = QTY_KIND[cat(q)];
      if (!kind) continue;
      const value = Number(v(q[kind[1]]));
      if (Number.isFinite(value)) out.push({ set, name: text(q.Name), value, type: cat(q), qty: kind[0] });
    }
    return;
  }
  if (c !== "IFCPROPERTYSET") return;
  for (const p of def?.HasProperties || []) {
    const name = text(p?.Name);
    if (Array.isArray(p?.EnumerationValues)) {
      const list = p.EnumerationValues.map(plain).filter((x) => x != null);
      if (list.length) out.push({ set, name, value: list.map(String).join(", "), type: p.EnumerationValues[0]?.type || null, qty: null });
      continue;
    }
    const raw = p?.NominalValue;
    const value = plain(raw);
    if (value == null) continue;
    if (typeof value === "number" && !Number.isFinite(value)) continue;
    out.push({ set, name, value, type: raw && typeof raw === "object" ? raw.type || null : null, qty: null });
  }
}

function customType(item, types) {
  const id = lid(item);
  if (id == null) return null;
  if (!types.has(id)) {
    const props = [];
    for (const def of item.HasPropertySets || []) customProps(def, props);
    types.set(id, { id, category: cat(item), name: text(item.Name), props });
  }
  return id;
}

/**
 * One Custom view record from an element read with its sets and type
 * (same shape readElements gives). Type properties go into `types` once.
 */
export function flattenCustom(item, { index = null, types }) {
  const id = lid(item);
  const where = index?.byId?.get(id);
  const attrs = {};
  for (const a of CUSTOM_ATTRS) attrs[a] = text(item?.[a]);
  const rec = { id, guid: text(item?._guid), category: cat(item) || where?.category || "", attrs, storeyId: where ? where.storeyId : null, typeId: null, props: [] };
  for (const t of item?.IsTypedBy || []) rec.typeId = customType(t, types) ?? rec.typeId;
  for (const def of item?.IsDefinedBy || []) {
    if (isTypeObject(cat(def))) rec.typeId = rec.typeId ?? customType(def, types);
    else customProps(def, rec.props);
  }
  return rec;
}

const anySet = () => true;

/**
 * Custom view read of one model (D47): every instance of `classes` (IFC
 * class names, any case), in chunks with partial results like
 * collectModel. No class or no match reads nothing.
 */
export async function collectCustom(model, { classes = [], file = null, chunkSize = 500, onProgress = null, onChunk = null, isCancelled = () => false } = {}) {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const wanted = [...new Set((classes || []).map((c) => String(c).toUpperCase()).filter(Boolean))];
  const units = await readModelUnits(model, file);
  let index = { byId: new Map(), storeyIds: [] };
  try { index = indexSpatialTree(await model.getSpatialStructure()); } catch (err) { /* no tree: no storeys */ }
  const storeys = await readStoreys(model, index.storeyIds);

  const escape = (c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const byCat = wanted.length ? (await model.getItemsOfCategories(wanted.map((c) => new RegExp(`^${escape(c)}$`, "i")))) || {} : {};
  const ids = [...new Set(Object.values(byCat).flat())];
  const types = new Map();
  const typeCache = new Map();
  const elements = [];
  for (let i = 0; i < ids.length; i += chunkSize) {
    if (isCancelled()) return null;
    const items = await readElements(model, ids.slice(i, i + chunkSize), typeCache, chunkSize, anySet);
    for (const item of items || []) if (item) elements.push(flattenCustom(item, { index, types }));
    const done = Math.min(i + chunkSize, ids.length);
    onProgress?.(done, ids.length);
    onChunk?.({ units, storeys, types, elements, done, total: ids.length });
    await yieldToPage();
  }
  if (isCancelled()) return null;
  const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
  return { units, storeys, types, elements, stats: { elements: elements.length, types: types.size, ms: Math.round(t1 - t0) } };
}

// ============================================================
// cls-store.js — Clash detection: sets, statuses, persistence (C2)
// ------------------------------------------------------------
// A ClashSet is one tested model PAIR (keyed by the sorted file
// name pair) carrying its tolerance, the model fingerprints it
// was run against, and its clash records.
//
// Merge semantics (the workflow core):
//   - re-running a pair merges BY CLASH KEY (guid pair):
//       existing record found again -> geometry refreshed,
//         STATUS SURVIVES (Accepted stays Accepted)
//       record no longer found      -> status = Resolved (kept,
//         greyed in the UI, never deleted)
//       Resolved record reappears   -> status = New (regression)
//   - fingerprints (size + lastModified per model) detect stale
//     results: "model changed — re-run".
//
// Persistence: IndexedDB "liteaeco-cls", one record per project
// (coo-bcf pattern), debounced after every mutation.
//
// Shared decisions (M3.2): every human status/comment change is also a
// PENDING decision until cls-decisions.js publishes it as a
// clash.decision log event. Decisions from the log are replayed with
// replayDecisions() (pure, node-testable):
//   - a clash with a pending local edit is never touched
//   - a vanished clash (store status Resolved) keeps its decision
//     dormant; it applies again when the clash reappears
//   - a human "Resolved" is not replayed onto a re-found clash (the
//     geometry contradicts it); its comment is
// Pure helpers (mergeClashes, setCounts) are node-testable.
//
// Finding kinds (P10 Structure check, D115 / D116, v14): a record may
// carry kind ("clash" when absent: every record before v14). Structure
// check findings ("missing", "extra", "opening-*") live in their OWN sets
// (listStructureSets), keyed by ARC file + STR file in role order, so
// listSets() and its callers (matrix, relationships, Excel) only ever see
// clash sets. Their keys start with "aln:" (ALN_KEY_PREFIX); status,
// comment and decision calls pick the set map by that prefix. Statuses are
// the clash statuses. One-sided findings keep the present side in a or b,
// the other null. A re-found structure finding takes all its data from
// the new run (its kind may change, e.g. moved -> resized) and keeps
// status, comment, number and human / rule marks.
// ============================================================

import { applyRules, rulesFromStored, cleanRuleList, countRuleMatches } from "./cls-rules.js";
import { severityOf, weightsFromStored, cleanWeightList, countWeightMatches } from "./cls-severity.js";
import { cleanViewList } from "./cls-views.js";
import { cleanLastRun, newerLastRun } from "./cls-last-run.js";
import { parseNameTerms } from "./cls-names.js";

export const CLS_BUILD = 16; // v16: clash within one model (.claude/cls-self-clash-plan.md S4): project setting selfClash + setSelfClash(), set.selfRules recorded per pair; v15: excluded names (.claude/cls-excluded-names-plan.md E2): project setting excludedNames + setExcludedNames(), set.excludedNames recorded by mergeRun; v14: finding kinds + structure check sets (P10 A5: kind, ALN_KEY_PREFIX, listStructureSets / mergeStructureRun, kindCounts, structure keys in status / comment / decisions); v13: scoped runs (mergeRun scope: clashes outside the zones keep their status, delta.outside; set.scope signature); v12: quiet run merges (mergeRun quiet option: redraw <= every 2 s, save <= every 30 s) + flushRun; v11: mergeRun stores the exclusions the run really used (runResult.excluded); v10: IFCSITE in CLS_NON_3D (survey / base point markers are not clash-tested); v9: element-box cache key v4 (project offset + frame tag really in the key); v8: settings.lastRun (whole-run record: getLastRun / setLastRun, shared via snapshotSource / ingestSets, cleared by clearAll); v7: saved user views (settings.views, getViews / setViewList); v6: class-pair weights (settings.weights, project weights read-only), cached severityOf; v5: editable rule lists (setRuleList), project rule file (setProjectRules, read-only), live counts; v4: status "Expected" + expected-clash rules (cls-rules.js), c.human / c.rule; v3: federation-scoped record key (project mode); v2: set.transform (relative pose signature of the run)

// "Expected": set by an expected-clash rule (c.rule = rule id) or by a
// human. Closed like Accepted: never counted as open.
export const CLS_STATUSES = ["New", "Active", "Accepted", "Expected", "Resolved"];

// Finding kinds (D115, D118). "clash" is the default of every record
// without a kind.
export const CLS_FINDING_KINDS = ["clash", "missing", "extra", "opening-missing", "opening-extra", "opening-provision", "opening-moved", "opening-resized"];
export const ALN_KEY_PREFIX = "aln:";
export function findingKindOf(c) {
  return (c && c.kind) || "clash";
}
export function isStructureKey(key) {
  return String(key || "").startsWith(ALN_KEY_PREFIX);
}
// Structure set key: ARC file and STR file in ROLE order (a swap of the
// two roles is another check, D106). splitPairKey gives { a: arc, b: str }.
export function structureKeyOf(arcFile, strFile) {
  return String(arcFile) + "\u001F" + String(strFile);
}
// what a re-found structure finding keeps from its stored record
const STRUCTURE_KEEP = ["status", "comment", "createdAt", "num", "human", "rule"];

// Human decision marks (step 3): every status a person sets, imports or
// receives from the shared log sets c.human and drops c.rule, so rules
// never override a person. Rule marks (c.rule) are derived, never shared.
function markHuman(c) {
  c.human = true;
  delete c.rule;
}

const DB_NAME = "liteaeco-cls";
const DB_VERSION = 2;
const STORE = "projects";
const STORE_EL = "elements"; // packed element boxes, keyed by model fingerprint

// ------------------------------------------------------------
// pure helpers
// ------------------------------------------------------------
// Classes with no clashable 3D body: hidden from the exclusion list and
// ALWAYS skipped by the run, independent of user exclusions.
export const CLS_NON_3D = new Set([
  "IFCANNOTATION",
  "IFCGRID",
  "IFCGRIDAXIS",
  "IFCALIGNMENT",
  "IFCALIGNMENTSEGMENT",
  "IFCREFERENT",
  "IFCVIRTUALELEMENT",
  "IFCPROJECT",
  "IFCPROJECTIONELEMENT",
  "IFCSITEGEOMETRY",
  "IFCBUILDING",
  "IFCBUILDINGSTOREY",
  "IFCSPATIALZONE",
  // Site geometry is survey / base point markers or terrain, not a
  // coordinated element. Markers at the origin in every model also made
  // every model extent overlap, so no pair could ever count as apart.
  "IFCSITE",
]);
// TRUE 3D element test (mirrors the qcp/ext class dropdowns): fragments
// categories also contain type objects (IFC*TYPE), styles, relationships
// and property definitions - none of those are clashable geometry.
export function isClashableClass(name) {
  const n = String(name || "").toUpperCase();
  if (!n.startsWith("IFC")) return false;
  if (CLS_NON_3D.has(n)) return false;
  if (/TYPE$/.test(n)) return false;      // IFCCOVERINGTYPE etc: type definitions, not instances
  if (/STYLE$/.test(n)) return false;     // presentation styles
  if (/^IFCREL/.test(n)) return false;    // relationships
  if (/^IFCPROPERTY/.test(n)) return false;
  if (/^IFCQUANTITY/.test(n)) return false;
  if (/^IFCELEMENTQUANTITY/.test(n)) return false;
  if (/^IFCMATERIAL/.test(n)) return false;
  if (/^IFCPRESENTATION/.test(n)) return false;
  if (/^IFCGEOMETRIC/.test(n)) return false;
  if (/^IFCREPRESENTATION/.test(n)) return false;
  if (/^IFCCLASSIFICATION/.test(n)) return false;
  if (/^IFCOWNER/.test(n) || /^IFCPERSON/.test(n) || /^IFCORGANIZATION/.test(n)) return false;
  if (/^IFCUNIT/.test(n) || /^IFCSIUNIT/.test(n)) return false;
  return true;
}

export function pairKeyOf(fileA, fileB) {
  return fileA < fileB ? fileA + "\u001F" + fileB : fileB + "\u001F" + fileA;
}
export function splitPairKey(pairKey) {
  const [a, b] = String(pairKey).split("\u001F");
  return { a, b };
}

// Record scope in project mode: a federation (.ltf) keeps its own clash
// record. Scratch mode and single-model project opens stay project-wide.
export const FED_SEP = "|fed:";
export function fedScopeSuffix(win) {
  const w = win || (typeof window !== "undefined" ? window : null);
  const c = w && w.__cdeCtx;
  if (!c || c.kind !== "federation") return "";
  return FED_SEP + String((c.ltf && c.ltf.id) || c.openRel || "federation");
}

export function modelFingerprint(meta) {
  return {
    fileName: meta?.fileName || meta?.name || "",
    size: meta?.size ?? null,
    lastModified: meta?.lastModified ?? null,
  };
}

export function fingerprintsMatch(fp, meta) {
  if (!fp || !meta) return false;
  return (
    fp.fileName === (meta.fileName || meta.name || "") &&
    (fp.size ?? null) === (meta.size ?? null) &&
    (fp.lastModified ?? null) === (meta.lastModified ?? null)
  );
}

// existing: Map(key -> record) | plain object; found: engine clash array
// inScope(record) (zones plan S4, optional): false for a stored clash the
// run did not test (an element outside its zones); such a clash keeps its
// status and counts as delta.outside instead of turning Resolved.
// returns { merged: Map, delta: {added, kept, resolved, revived, outside} }
export function mergeClashes(existing, found, inScope = null) {
  const prev =
    existing instanceof Map
      ? existing
      : new Map(Object.entries(existing || {}));
  const merged = new Map();
  const delta = { added: 0, kept: 0, resolved: 0, revived: 0, outside: 0 };
  const now = Date.now();

  for (const c of found) {
    const old = prev.get(c.key);
    if (!old) {
      merged.set(c.key, {
        ...c,
        status: "New",
        comment: "",
        createdAt: now,
        updatedAt: now,
      });
      delta.added++;
    } else if (findingKindOf(c) !== "clash") {
      // structure finding: data from the new run, decisions from the store
      const revived = old.status === "Resolved";
      const rec = { ...c, updatedAt: now };
      for (const k of STRUCTURE_KEEP) if (old[k] !== undefined) rec[k] = old[k];
      if (revived) { rec.status = "New"; delete rec.human; delete rec.rule; }
      merged.set(c.key, rec);
      revived ? delta.revived++ : delta.kept++;
    } else {
      const revived = old.status === "Resolved";
      merged.set(c.key, {
        ...old,
        // geometry refreshed from the new run
        a: c.a,
        b: c.b,
        depth: c.depth,
        volume: c.volume,
        center: c.center,
        method: c.method,
        box: c.box,
        // relation follows the new run; a run without it (box-only
        // result) clears a stale one instead of keeping the old value
        relation: c.relation,
        inner: c.inner,
        status: revived ? "New" : old.status,
        updatedAt: now,
      });
      if (revived) {
        // the system reset the status: no human or rule decision applies
        const r = merged.get(c.key);
        delete r.human;
        delete r.rule;
      }
      revived ? delta.revived++ : delta.kept++;
    }
  }

  // everything not found again is resolved (kept for the record), unless
  // a scoped run never looked at it
  for (const [key, old] of prev) {
    if (merged.has(key)) continue;
    if (inScope && !inScope(old)) {
      merged.set(key, old);
      if (old.status !== "Resolved") delta.outside++;
      continue;
    }
    if (old.status !== "Resolved") delta.resolved++;
    merged.set(key, { ...old, status: "Resolved", updatedAt: now });
  }

  return { merged, delta };
}

// sets: iterable of ClashSet; decisions: {clashKey: {status?, comment?}}
// pending: Set|Map of clashKeys with unpublished local edits.
// Returns the number of clashes changed.
export function replayDecisions(sets, decisions, pending) {
  if (!decisions) return 0;
  let changed = 0;
  const now = Date.now();
  for (const set of sets) {
    for (const c of set.clashes.values()) {
      const d = Object.prototype.hasOwnProperty.call(decisions, c.key) ? decisions[c.key] : null;
      if (!d) continue;
      if (pending && pending.has(c.key)) continue;     // unsaved local edit wins
      if (c.status === "Resolved") continue;           // vanished: dormant
      let hit = false;
      if (typeof d.status === "string" && d.status !== "Resolved" && CLS_STATUSES.includes(d.status)) {
        // a team decision is a human decision, changed or not
        if (!c.human || c.rule) { markHuman(c); hit = true; }
        if (c.status !== d.status) { c.status = d.status; hit = true; }
      }
      if (typeof d.comment === "string" && (c.comment || "") !== d.comment) {
        c.comment = d.comment; hit = true;
      }
      if (hit) { c.updatedAt = now; changed++; }
    }
  }
  return changed;
}

export function setCounts(set) {
  const counts = { total: 0, New: 0, Active: 0, Accepted: 0, Expected: 0, Resolved: 0 };
  for (const c of set.clashes.values()) {
    counts.total++;
    if (counts[c.status] != null) counts[c.status]++;
  }
  counts.open = counts.New + counts.Active;
  return counts;
}

// Per finding kind: { kind: { total, open, New, Active, Accepted,
// Expected, Resolved } } (setCounts stays as it was for clash sets).
export function kindCounts(set) {
  const out = {};
  for (const c of set.clashes.values()) {
    const k = findingKindOf(c);
    const o = out[k] || (out[k] = { total: 0, open: 0, New: 0, Active: 0, Accepted: 0, Expected: 0, Resolved: 0 });
    o.total++;
    if (o[c.status] != null) o[c.status]++;
    if (c.status === "New" || c.status === "Active") o.open++;
  }
  return out;
}

// ------------------------------------------------------------
// serialization
// ------------------------------------------------------------
function serializeSet(set) {
  return { ...set, clashes: [...set.clashes.values()] };
}
function deserializeSet(raw) {
  return {
    ...raw,
    clashes: new Map((raw.clashes || []).map((c) => [c.key, c])),
  };
}

// ------------------------------------------------------------
// IndexedDB (coo-bcf pattern)
// ------------------------------------------------------------
function openDb() {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE))
        req.result.createObjectStore(STORE);
      if (!req.result.objectStoreNames.contains(STORE_EL))
        req.result.createObjectStore(STORE_EL);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}
async function dbGet(key, storeName = STORE) {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction(storeName, "readonly").objectStore(storeName).get(key);
    tx.onsuccess = () => resolve(tx.result || null);
    tx.onerror = () => resolve(null);
  });
}
async function dbDel(key, storeName = STORE) {
  const db = await openDb();
  if (!db) return;
  return new Promise((res) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => res();
    tx.onerror = () => res();
  });
}
async function dbKeys(storeName = STORE) {
  const db = await openDb();
  if (!db) return [];
  return new Promise((resolve) => {
    const rq = db.transaction(storeName, "readonly").objectStore(storeName).getAllKeys();
    rq.onsuccess = () => resolve(rq.result || []);
    rq.onerror = () => resolve([]);
  });
}
async function dbPut(key, value, storeName = STORE) {
  const db = await openDb();
  if (!db) return false;
  return new Promise((resolve) => {
    const tx = db.transaction(storeName, "readwrite").objectStore(storeName).put(value, key);
    tx.onsuccess = () => resolve(true);
    tx.onerror = () => resolve(false);
  });
}

// ------------------------------------------------------------
// element cache: collecting 70k boxes per model is the expensive
// part of a run. Packed into typed arrays (~24 bytes/box instead
// of a fat JS object) and keyed by the model FINGERPRINT, so a
// given model version is collected once — ever, across sessions.
// A re-exported model has a new fingerprint and simply misses.
// ------------------------------------------------------------
export function elementFpKey(meta, offset, frame = "") {
  // Key bound to the ACTIVE PROJECT OFFSET, mirroring the fragments cache.
  // Boxes are collected from fragments whose coordinates depend on the
  // offset the file was converted with; entries collected under a
  // different (auto-derived) offset live in a displaced frame and produce
  // phantom overlaps against correctly-framed models. Binding the key
  // makes such entries miss and recollect. Offset rounded to mm so float
  // noise cannot fragment the key space.
  // offset: [x,y,z] | null. frame: the box frame tag of the engine ("f2").
  // v4: v3 keys held "off:none" for every entry (the panel passed a string,
  // not the array), so the offset never took part; v4 retires them once.
  const fp = modelFingerprint(meta);
  const off =
    Array.isArray(offset) && offset.length === 3
      ? offset.map((v) => (Math.round(v * 1000) / 1000).toString()).join(",")
      : "none";
  return `v4::${fp.fileName}::${fp.size}::${fp.lastModified}::off:${off}::${frame || "f0"}`;
}

export function packItems(items) {
  const n = items.length;
  const ids = new Int32Array(n);
  const boxes = new Float32Array(n * 6);
  const clsIdx = new Int16Array(n);
  const storeyIdx = new Int16Array(n);
  const clsDict = [], storeyDict = [];
  const clsMap = new Map(), storeyMap = new Map();
  const guids = new Array(n), names = new Array(n), types = new Array(n);
  const dict = (map, arr, v) => {
    let i = map.get(v);
    if (i === undefined) { i = arr.length; arr.push(v); map.set(v, i); }
    return i;
  };
  for (let i = 0; i < n; i++) {
    const it = items[i];
    ids[i] = it.localId;
    const b = it.box;
    boxes[i * 6] = b.min.x; boxes[i * 6 + 1] = b.min.y; boxes[i * 6 + 2] = b.min.z;
    boxes[i * 6 + 3] = b.max.x; boxes[i * 6 + 4] = b.max.y; boxes[i * 6 + 5] = b.max.z;
    clsIdx[i] = dict(clsMap, clsDict, it.cls || "");
    storeyIdx[i] = dict(storeyMap, storeyDict, it.storey || "");
    guids[i] = it.guid || "";
    names[i] = it.name || "";
    types[i] = it.type || "";
  }
  return {
    n, ids, boxes, clsIdx, clsDict, storeyIdx, storeyDict,
    guids: guids.join("\u001F"),
    names: names.join("\u001F"),
    types: types.join("\u001F"),
  };
}

export function unpackItems(p) {
  const out = new Array(p.n);
  const guids = p.guids ? p.guids.split("\u001F") : [];
  const names = p.names ? p.names.split("\u001F") : [];
  const types = p.types ? p.types.split("\u001F") : [];
  for (let i = 0; i < p.n; i++) {
    out[i] = {
      localId: p.ids[i],
      guid: guids[i] || null,
      cls: p.clsDict[p.clsIdx[i]] || "",
      name: names[i] || "",
      type: types[i] || "",
      storey: p.storeyDict ? p.storeyDict[p.storeyIdx?.[i]] || "" : "",
      box: {
        min: { x: p.boxes[i * 6], y: p.boxes[i * 6 + 1], z: p.boxes[i * 6 + 2] },
        max: { x: p.boxes[i * 6 + 3], y: p.boxes[i * 6 + 4], z: p.boxes[i * 6 + 5] },
      },
    };
  }
  return out;
}

export async function cachedElementsGet(meta, offset, frame) {
  try {
    const rec = await dbGet(elementFpKey(meta, offset, frame), STORE_EL);
    return rec ? unpackItems(rec) : null;
  } catch (e) {
    return null;
  }
}
export async function cachedElementsPut(meta, offset, items, frame) {
  try {
    return await dbPut(elementFpKey(meta, offset, frame), packItems(items), STORE_EL);
  } catch (e) {
    return false;
  }
}

// ------------------------------------------------------------
// store singleton
// ------------------------------------------------------------
let store = null;

export function getClsStore() {
  return store;
}

export function initClsStore() {
  if (store) return store;

  const sets = new Map(); // pairKey -> ClashSet
  const alnSets = new Map(); // structureKeyOf(arc, str) -> structure check set (v14)
  // the set a status / comment call means: structure keys live apart
  const setFor = (pairKey, clashKey) => (isStructureKey(clashKey) ? alnSets : sets).get(pairKey);
  const allSets = () => [...sets.values(), ...alnSets.values()];
  // project-level run settings; rules = rule list (step 4) or the step 3
  // {ruleId: on} map, read through rulesFromStored()
  // excludedNames: name / type terms left out of a run (cls-names.js);
  // a record saved before E2 has none, which means none
  // selfClash: test each model against itself too (S4); missing = off
  let settings = { excludedClasses: [], excludedNames: [], selfClash: false, exclDefaultsApplied: false, clashSeq: 0, rules: {} };
  let loadedProjectKey = null;
  let saveTimer = null;

  const emit = () => window.dispatchEvent(new CustomEvent("cls-changed"));

  // ---- shared decisions (M3.2) ----
  // clashKey -> {clashKey, pairKey, num, status?, comment?}
  const pending = new Map();
  let decisions = null;   // last map from the log, re-applied after runs/loads
  function markPending(pairKey, c, field, value) {
    const cur = pending.get(c.key) || { clashKey: c.key, pairKey, num: c.num || 0 };
    if (c.kind && c.kind !== "clash") cur.kind = c.kind; // context for the log (v14)
    cur[field] = value;
    pending.set(c.key, cur);
  }
  const emitPending = () => window.dispatchEvent(new CustomEvent("cls-decisions-pending", { detail: { count: pending.size } }));
  function reapply() {
    const n = decisions ? replayDecisions(allSets(), decisions, pending) : 0;
    return n + applyRulesTo(sets.values());
  }

  // ---- expected-clash rules (steps 3-4) ----
  // Rules run after every load, run, snapshot adoption and decision
  // replay, so a human decision always lands first and wins.
  // Source: the project's rule file when the panel hands one over
  // (opened from project-core, read-only here), else this record's own
  // list (settings.rules: step 4 array, or the step 3 on/off map).
  const tagOfModel = (fileName) =>
    (window.__cooModels?.list?.() || []).find((m) => m.fileName === fileName)?.tag || "";
  let projectRules = null; // rule list from .liteaeco/clash-rules.json, or null
  let lastRuleResult = { changed: 0, marked: 0, cleared: 0, byRule: {} };
  const currentRules = () => projectRules || rulesFromStored(settings.rules);
  function applyRulesTo(setList) {
    lastRuleResult = applyRules(setList, currentRules(), tagOfModel);
    return lastRuleResult.changed;
  }
  function reapplyAllRules() {
    const n = applyRulesTo(sets.values());
    scheduleSave();
    emit();
    return n;
  }

  // ---- class-pair weights / priority (step 5) ----
  // Same sources as the rules: the project file when the panel hands one
  // over (read-only), else this record's own list (settings.weights).
  // Severity is cached per clash object; sevVersion invalidates the cache
  // when weights, model tags or the project change.
  let projectWeights = null;
  let weightsCache = null;
  let sevVersion = 0;
  const sevCache = new WeakMap(); // clash -> { v, sev }
  const currentWeights = () => weightsCache || (weightsCache = projectWeights || weightsFromStored(settings.weights));
  function weightsChanged() {
    weightsCache = null;
    sevVersion++;
  }
  function severityOfClash(c, set) {
    const hit = sevCache.get(c);
    if (hit && hit.v === sevVersion) return hit.sev;
    const tags = set ? { a: tagOfModel(set.sideA), b: tagOfModel(set.sideB) } : {};
    const sev = severityOf(c, currentWeights(), tags);
    sevCache.set(c, { v: sevVersion, sev });
    return sev;
  }

  // Project mode: one record per FEDERATION ("project:<name>|fed:<ltf id>").
  // Federations of the same project never share pairs, numbers or settings.
  function projectKey() {
    return (
      (window.__cooProject?.sessionKey?.() ||
        "file:" + (window.__pendingIfcFile?.name || "default")) + fedScopeSuffix()
    );
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 800);
  }

  // ---- quiet run merges ----
  // A matrix run merges one pair after another. A cls-changed per pair
  // redrew the clash panel (N x N matrix, list, dashboard) and the
  // relationships panel every time, and the 800 ms save debounce either
  // never fired on fast pairs (a crash lost the whole run) or rewrote every
  // set after each slow pair. Quiet merges redraw at most every RUN_EMIT_MS
  // and save at most every RUN_SAVE_MS; flushRun() closes the batch.
  const RUN_EMIT_MS = 2000;
  const RUN_SAVE_MS = 30000;
  let runEmitTimer = null, runSaveTimer = null, runDirty = false;
  function quietChanged() {
    runDirty = true;
    if (!runEmitTimer) runEmitTimer = setTimeout(() => { runEmitTimer = null; emit(); }, RUN_EMIT_MS);
    if (!runSaveTimer) runSaveTimer = setTimeout(() => { runSaveTimer = null; saveNow(); }, RUN_SAVE_MS);
  }
  async function saveNow() {
    try {
      await dbPut(projectKey(), {
        sets: [...sets.values()].map(serializeSet),
        alnSets: [...alnSets.values()].map(serializeSet),
        settings,
        savedAt: Date.now(),
      });
    } catch (err) {
      console.warn("[cls] persist failed", err);
    }
  }
  async function loadForProject() {
    const key = projectKey();
    if (key === loadedProjectKey) return;
    loadedProjectKey = key;
    sets.clear();
    alnSets.clear();
    const rec = await dbGet(key);
    settings = { excludedClasses: [], excludedNames: [], selfClash: false, exclDefaultsApplied: false, clashSeq: 0, rules: {}, ...(rec?.settings || {}) };
    settings.excludedNames = parseNameTerms(settings.excludedNames);
    settings.selfClash = settings.selfClash === true;
    for (const raw of rec?.sets || []) {
      const s = deserializeSet(raw);
      sets.set(s.pairKey, s);
    }
    for (const raw of rec?.alnSets || []) {
      const s = deserializeSet(raw);
      alnSets.set(s.pairKey, s);
    }
    // legacy records: clashes saved before numbering get IDs now, in a
    // stable order (creation time, then key), continuing the sequence
    {
      let maxNum = settings.clashSeq || 0;
      const missing = [];
      for (const s of allSets())
        for (const c of s.clashes.values()) {
          if (c.num) maxNum = Math.max(maxNum, c.num);
          else missing.push(c);
        }
      if (missing.length) {
        missing.sort((x, y) => (x.createdAt || 0) - (y.createdAt || 0) || String(x.key).localeCompare(String(y.key)));
        for (const c of missing) c.num = ++maxNum;
        settings.clashSeq = maxNum;
        scheduleSave();
      } else {
        settings.clashSeq = maxNum;
      }
    }
    weightsChanged(); // another record: its own weights
    if (reapply()) scheduleSave();
    emit();
  }
  // Project rename: the in-memory state is already the current project;
  // only the persistence key changed. Adopt the new key synchronously
  // (so the follow-up "coo-project-changed" load is a no-op), then move
  // the stored record old -> new in the background.
  window.addEventListener("coo-project-renamed", (e) => {
    const { oldKey, newKey } = e.detail || {};
    if (!oldKey || !newKey) return;
    // federation records carry a suffix: re-key the project record AND
    // every federation record of the renamed project
    if (loadedProjectKey === oldKey) loadedProjectKey = newKey;
    else if (loadedProjectKey && loadedProjectKey.startsWith(oldKey + FED_SEP))
      loadedProjectKey = newKey + loadedProjectKey.slice(oldKey.length);
    (async () => {
      try {
        const keys = (await dbKeys()).filter((k) => k === oldKey || String(k).startsWith(oldKey + FED_SEP));
        for (const k of keys) {
          const nk = newKey + String(k).slice(oldKey.length);
          const rec = await dbGet(k);
          if (rec && !(await dbGet(nk))) {
            await dbPut(nk, rec);
            await dbDel(k);
          }
        }
      } catch (err) {
        console.warn("[cls-store] rename re-key failed", err);
      }
    })();
  });
  // The latest project load, awaitable: loadForProject() CLEARS the sets
  // first, so anything that ingests into the store (shared snapshots)
  // must wait for it, or its work is wiped a moment later.
  let loading = loadForProject();
  window.addEventListener("coo-project-changed", () => { loading = loadForProject(); });
  // discipline tags arrive with the models (IFC2x3 family fallback):
  // re-apply rules once models are known
  window.addEventListener("coo-models-changed", () => {
    sevVersion++; // tags feed the weights too
    if (applyRulesTo(sets.values())) { scheduleSave(); emit(); }
  });

  const api = {
    ready: () => loading,
    listSets: () => [...sets.values()],
    getSet: (pairKey) => sets.get(pairKey) || null,
    // structure check sets (v14): never part of listSets()
    listStructureSets: () => [...alnSets.values()],
    getStructureSet: (pairKey) => alnSets.get(pairKey) || null,
    structureKeyOf,
    structureCounts(pairKey) {
      const set = alnSets.get(pairKey);
      return set ? { ...setCounts(set), kinds: kindCounts(set) } : null;
    },
    // forget one structure set (or all of them)
    clearStructure(pairKey = null) {
      if (pairKey) alnSets.delete(pairKey);
      else alnSets.clear();
      scheduleSave();
      emit();
    },
    pairKeyOf,
    splitPairKey,

    // project-level settings
    getSettings: () => ({ ...settings, excludedClasses: [...settings.excludedClasses], excludedNames: [...(settings.excludedNames || [])] }),
    // name / type terms (text or list), cleaned by cls-names.js; unlike the
    // classes there is no seeded default, so exclDefaultsApplied is untouched
    setExcludedNames(list) {
      const next = parseNameTerms(list);
      if (next.join(",") === (settings.excludedNames || []).join(",")) return;
      settings.excludedNames = next;
      scheduleSave();
      emit();
    },
    // clash within one model (Advanced options switch, off by default)
    setSelfClash(on) {
      const next = on === true;
      if (next === (settings.selfClash === true)) return;
      settings.selfClash = next;
      scheduleSave();
      emit();
    },
    setExcludedClasses(list) {
      settings.excludedClasses = [...new Set((list || []).map(String))].sort();
      // any write settles the defaults question for this project: the
      // seed must never override a later user choice (even "clear all")
      settings.exclDefaultsApplied = true;
      scheduleSave();
      emit();
    },

    // expected-clash rules: the effective list with the number of clashes
    // each rule currently marks Expected
    getRules() {
      const count = {};
      for (const s of sets.values())
        for (const c of s.clashes.values())
          if (c.rule && c.status === "Expected") count[c.rule] = (count[c.rule] || 0) + 1;
      return currentRules().map((r) => ({ ...r, hits: count[r.id] || 0 }));
    },
    // one rule of the current list (no counting: cheap, for row labels)
    ruleById: (id) => currentRules().find((r) => r.id === id) || null,
    // true while the project's rule file drives the rules (read-only here)
    rulesFromProject: () => !!projectRules,
    // switch one rule of this record's own list. Returns changed count.
    setRuleOn(id, on) {
      if (projectRules) return 0;
      const list = currentRules();
      const r = list.find((x) => x.id === id);
      if (!r) return 0;
      r.on = !!on;
      settings.rules = list;
      return reapplyAllRules();
    },
    // replace this record's own list (standalone editor). Returns changed count.
    setRuleList(list) {
      if (projectRules) return 0;
      settings.rules = cleanRuleList(list);
      return reapplyAllRules();
    },
    // project rule file (project-core) on / off: null = back to own list
    setProjectRules(list) {
      projectRules = Array.isArray(list) ? cleanRuleList(list) : null;
      return reapplyAllRules();
    },
    // live count for the editor: clashes a draft rule would mark now
    countRuleMatches(rule) {
      return countRuleMatches(sets.values(), rule, tagOfModel);
    },

    // ---- class-pair weights (step 5) ----
    // priority of one clash: { priority, base, weight, row, rank }
    severityOf: (c, set) => severityOfClash(c, set),
    // the effective weight rows with how many open clashes each one sets
    // ---- saved views (step 6): this record's user views ----
    getViews() {
      return cleanViewList(settings.views);
    },
    setViewList(list) {
      settings.views = cleanViewList(list);
      scheduleSave();
      emit();
      return settings.views;
    },

    getWeights() {
      const list = currentWeights();
      const count = {};
      for (const s of sets.values())
        for (const c of s.clashes.values()) {
          if (c.status === "Resolved") continue;
          const row = severityOfClash(c, s).row;
          if (row) count[row.id] = (count[row.id] || 0) + 1;
        }
      return list.map((w) => ({ ...w, hits: count[w.id] || 0 }));
    },
    weightsFromProject: () => !!projectWeights,
    setWeightList(list) {
      if (projectWeights) return false;
      settings.weights = cleanWeightList(list);
      weightsChanged();
      scheduleSave();
      emit();
      return true;
    },
    setProjectWeights(list) {
      projectWeights = Array.isArray(list) ? cleanWeightList(list) : null;
      weightsChanged();
      emit();
    },
    countWeightMatches(row) {
      return countWeightMatches(sets.values(), row, tagOfModel);
    },

    // wipe every stored pair for this project (Force re-run "clear all")
    clearAll() {
      sets.clear();
      delete settings.lastRun; // the results it described are gone
      scheduleSave();
      emit();
    },

    // batch status change (one save, one emit) — filter-wide accept
    setStatusMany(rows, status) {
      if (!CLS_STATUSES.includes(status)) return 0;
      let n = 0;
      const now = Date.now();
      for (const r of rows || []) {
        const c = setFor(r.pairKey, r.clashKey)?.clashes.get(r.clashKey);
        if (!c || c.status === "Resolved" || c.status === status) continue;
        c.status = status;
        markHuman(c);
        c.updatedAt = now;
        markPending(r.pairKey, c, "status", status);
        n++;
      }
      if (n) { scheduleSave(); emit(); emitPending(); }
      return n;
    },

    // record a finished engine run for a pair. quiet: part of a run batch
    // (redraw and save throttled, see quietChanged; end with flushRun)
    mergeRun(metaA, metaB, runResult, { quiet = false } = {}) {
      const fpA = modelFingerprint(metaA);
      const fpB = modelFingerprint(metaB);
      const pairKey = pairKeyOf(fpA.fileName, fpB.fileName);
      const prev = sets.get(pairKey);
      // scoped run (zones): only clashes between two tested elements may
      // resolve. scope.a / scope.b: scopeKeyOf() keys of the run's sides;
      // a stored record's sides follow THIS run's sides (sideA)
      const scope = runResult.scope || null;
      let inScope = null;
      if (scope && scope.a && scope.b) {
        const swapped = !!prev && prev.sideA === fpB.fileName && fpA.fileName !== fpB.fileName;
        const key = (e) => (e && e.guid ? String(e.guid) : "#" + (e ? e.localId : ""));
        inScope = (c) => {
          const ea = swapped ? c.b : c.a, eb = swapped ? c.a : c.b;
          return scope.a.has(key(ea)) && scope.b.has(key(eb));
        };
      }
      const { merged, delta } = mergeClashes(
        prev?.clashes || new Map(),
        runResult.clashes || [],
        inScope,
      );
      const set = {
        pairKey,
        // fingerprints stored in pair-key order for stable comparison
        modelA: fpA.fileName <= fpB.fileName ? fpA : fpB,
        modelB: fpA.fileName <= fpB.fileName ? fpB : fpA,
        // clash records keep RUN order (c.a belongs to sideA): consumers
        // like Model Relationships must map sides by THESE, not by the
        // sorted pairKey (run order follows the locale-sorted matrix)
        sideA: fpA.fileName,
        sideB: fpB.fileName,
        tolerance: runResult.tolerance,
        engine: runResult.engine || 1,
        skipPairs: runResult.skipPairs || "",
        // relative pose B -> A of the run ("" = unmoved); the panel's
        // skip-unchanged rule compares it so a repositioned model reruns
        transform: runResult.transform || "",
        // classes the run really skipped (sorted): the panel's skip-unchanged
        // rule compares them with the current choice. Older callers that do
        // not pass them fall back to the stored project setting.
        excluded: Array.isArray(runResult.excluded)
          ? [...new Set(runResult.excluded.map(String))].sort()
          : [...settings.excludedClasses],
        // name / type terms the run really applied (sorted, "" list = none).
        // Callers that do not pass them did not filter by name: record none
        // (not the project setting), so the skip rule reruns the pair.
        excludedNames: parseNameTerms(runResult.excludedNames || []),
        // self pair (one model against itself): the self rules signature
        // of the run (cls-self.js selfRulesSig); "" = model against model
        selfRules: typeof runResult.selfRules === "string" ? runResult.selfRules : "",
        ranAt: Date.now(),
        // zones of the run ("" = whole model): the panel's skip rule
        // reruns a scoped pair for a whole run (cls-zones.js zoneScopeSig)
        scope: scope && scope.sig ? String(scope.sig) : "",
        stats: runResult.stats || null,
        clashes: merged,
      };
      // tracking IDs: every clash gets a permanent project-wide number
      // the first time it appears; re-found clashes keep theirs
      for (const c of merged.values()) {
        if (!c.num) c.num = ++settings.clashSeq;
      }
      sets.set(pairKey, set);
      replayDecisions([set], decisions, pending);   // re-found clashes get the team's decisions
      applyRulesTo([set]);                          // then expected-clash rules
      const rules = { marked: lastRuleResult.marked, cleared: lastRuleResult.cleared };
      if (quiet) quietChanged();
      else { scheduleSave(); emit(); }
      return { pairKey, delta, counts: setCounts(set), rules };
    },

    /* Structure check run (P10, v14). arc / str: model metas (role order,
     * D106); result: { findings: [{ key ("aln:..."), kind, a, b, ... }],
     * tolerance, options, stats }. Keys without the prefix get it. Statuses,
     * comments and numbers survive by key, like clash reruns; team
     * decisions are replayed; expected-clash rules do not apply. */
    mergeStructureRun(metaArc, metaStr, result = {}) {
      const fpArc = modelFingerprint(metaArc), fpStr = modelFingerprint(metaStr);
      const pairKey = structureKeyOf(fpArc.fileName, fpStr.fileName);
      const prev = alnSets.get(pairKey);
      const found = [];
      for (const f of result.findings || []) {
        if (!f || !f.key) continue;
        const key = isStructureKey(f.key) ? f.key : ALN_KEY_PREFIX + f.key;
        found.push({ ...f, key, kind: CLS_FINDING_KINDS.includes(f.kind) && f.kind !== "clash" ? f.kind : "missing", a: f.a || null, b: f.b || null });
      }
      const { merged, delta } = mergeClashes(prev?.clashes || new Map(), found);
      const set = {
        pairKey,
        mode: "structure",
        arc: fpArc,
        str: fpStr,
        sideA: fpArc.fileName,
        sideB: fpStr.fileName,
        tolerance: result.tolerance,
        options: result.options || null,
        ranAt: Date.now(),
        stats: result.stats || null,
        clashes: merged,
      };
      for (const c of merged.values()) if (!c.num) c.num = ++settings.clashSeq;
      alnSets.set(pairKey, set);
      replayDecisions([set], decisions, pending);
      scheduleSave();
      emit();
      return { pairKey, delta, counts: { ...setCounts(set), kinds: kindCounts(set) } };
    },
    isStructureStale(pairKey, metaByFileName) {
      const set = alnSets.get(pairKey);
      if (!set) return false;
      const curA = metaByFileName?.[set.arc.fileName];
      const curS = metaByFileName?.[set.str.fileName];
      if (!curA || !curS) return false;
      return !fingerprintsMatch(set.arc, curA) || !fingerprintsMatch(set.str, curS);
    },

    // End a run batch: one cls-changed and one save now, when quiet merges
    // happened. Resolves when the save is written.
    flushRun() {
      if (!runDirty) return Promise.resolve();
      runDirty = false;
      clearTimeout(runEmitTimer); runEmitTimer = null;
      clearTimeout(runSaveTimer); runSaveTimer = null;
      emit();
      return saveNow();
    },

    /* Shared results (project mode, M3): adopt sets decoded from a folder
     * snapshot. Per pair, the NEWER run wins, so a local run made after
     * the snapshot is never overwritten by an older shared one. clashSeq
     * only ever grows, so tracking numbers never collide across machines.
     * Returns the number of sets adopted. */
    ingestSets(incoming, { clashSeq = 0, lastRun = null } = {}) {
      let adopted = 0;
      for (const s of incoming || []) {
        if (!s || !s.pairKey || !(s.clashes instanceof Map || Array.isArray(s.clashes))) continue;
        const local = sets.get(s.pairKey);
        if (local && (local.ranAt || 0) >= (s.ranAt || 0)) continue;
        const clashes = s.clashes instanceof Map ? s.clashes : new Map(s.clashes.map((c) => [c.key, c]));
        sets.set(s.pairKey, { ...s, clashes });
        for (const c of clashes.values()) if ((c.num || 0) > (settings.clashSeq || 0)) settings.clashSeq = c.num;
        adopted++;
      }
      if (clashSeq > (settings.clashSeq || 0)) settings.clashSeq = clashSeq;
      // the shared "Last run" line follows the same newer-wins rule, on
      // its own: a newer shared run can coexist with newer local pairs
      const run = newerLastRun(settings.lastRun, lastRun);
      const runChanged = !!run && run.at !== cleanLastRun(settings.lastRun)?.at;
      if (runChanged) settings.lastRun = run;
      if (adopted) { reapply(); scheduleSave(); emit(); }
      else if (runChanged) { scheduleSave(); emit(); }
      return adopted;
    },

    /* Serialized sets + seq, the input of the shared snapshot. */
    snapshotSource() {
      return {
        sets: [...sets.values()].map(serializeSet),
        clashSeq: settings.clashSeq || 0,
        lastRun: cleanLastRun(settings.lastRun),
      };
    },

    /* Whole-run record ("Last run" line, cls-last-run.js), saved with the
     * results of this record. null when no run was recorded yet. */
    getLastRun: () => cleanLastRun(settings.lastRun),
    setLastRun(run) {
      const r = cleanLastRun(run);
      if (!r) return null;
      settings.lastRun = r;
      scheduleSave();
      emit();
      return r;
    },

    setStatus(pairKey, clashKey, status) {
      const set = setFor(pairKey, clashKey);
      const c = set?.clashes.get(clashKey);
      if (!c || !CLS_STATUSES.includes(status)) return false;
      if (c.status === status) return true;
      c.status = status;
      markHuman(c);
      c.updatedAt = Date.now();
      markPending(pairKey, c, "status", status);
      scheduleSave();
      emit();
      emitPending();
      return true;
    },
    setComment(pairKey, clashKey, comment) {
      const set = setFor(pairKey, clashKey);
      const c = set?.clashes.get(clashKey);
      if (!c) return false;
      const next = String(comment || "");
      if ((c.comment || "") === next) return true;
      c.comment = next;
      c.updatedAt = Date.now();
      markPending(pairKey, c, "comment", next);
      scheduleSave();
      emit();
      emitPending();
      return true;
    },

    counts: (pairKey) => {
      const set = sets.get(pairKey);
      return set ? setCounts(set) : null;
    },

    // stale when the loaded file's fingerprint differs from the run's
    isStale(pairKey, metaByFileName) {
      const set = sets.get(pairKey);
      if (!set) return false;
      const curA = metaByFileName?.[set.modelA.fileName];
      const curB = metaByFileName?.[set.modelB.fileName];
      if (!curA || !curB) return false; // model not loaded: no verdict
      return (
        !fingerprintsMatch(set.modelA, curA) ||
        !fingerprintsMatch(set.modelB, curB)
      );
    },

    // Excel import (C5): apply status/comment by pairKey + clashKey
    applyImportedStatuses(rows) {
      let applied = 0, unknown = 0;
      for (const r of rows || []) {
        const set = setFor(r.pairKey, r.clashKey);
        const c = set?.clashes.get(r.clashKey);
        if (!c) { unknown++; continue; }
        // only real changes become decisions (one event per changed clash)
        if (r.status && CLS_STATUSES.includes(r.status) && c.status !== r.status) {
          c.status = r.status;
          markHuman(c);
          markPending(r.pairKey, c, "status", r.status);
        }
        if (r.comment != null && (c.comment || "") !== String(r.comment)) {
          c.comment = String(r.comment);
          markPending(r.pairKey, c, "comment", c.comment);
        }
        c.updatedAt = Date.now();
        applied++;
      }
      if (applied) { scheduleSave(); emit(); if (pending.size) emitPending(); }
      return { applied, unknown };
    },

    /* ---- shared decisions (M3.2), driven by cls-decisions.js ---- */
    pendingCount: () => pending.size,
    // hand the unpublished edits to the publisher; they leave the queue
    takePending() {
      const out = [...pending.values()].map((d) => ({ ...d }));
      pending.clear();
      return out;
    },
    // publish failed: put them back unless a newer local edit replaced them
    restorePending(items) {
      for (const it of items || []) {
        if (!it || !it.clashKey) continue;
        const cur = pending.get(it.clashKey);
        pending.set(it.clashKey, cur ? { ...it, ...cur } : { ...it });
      }
      if (pending.size) emitPending();
    },
    // decisions map from the log (state.clash.decisions): keep + replay
    applyDecisions(map) {
      decisions = map || null;
      const n = reapply();
      if (n) { scheduleSave(); emit(); }
      return n;
    },

    saveNow,
  };

  store = api;
  window.__clsStore = api;
  return api;
}

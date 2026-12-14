// ==========================================
// liteAECO - CLASH RESULTS SNAPSHOT (M3)
// save as js/webifc/cls-snapshot.js
// ------------------------------------------
// Pure codec for sharing clash RESULTS through
// the project folder, the same way frags are
// shared: disposable, regenerable, keyed by
// the exact inputs that produced them.
//
//   signatureOf(federationId, fingerprints)
//   encodeSnapshot(sets, meta)   -> compact object
//   decodeSnapshot(obj)          -> sets ready for the store
//
// Why compact: a Duplex run is ~2000 clashes.
// Serialized verbatim that is ~1.5 MB of
// repeated key names and 15-digit floats.
// Three cheap tricks cut it by ~4x:
//   1. rows as ARRAYS, not objects (no key
//      names repeated per clash)
//   2. a string DICTIONARY for class, name,
//      type and storey (a few dozen distinct
//      values across thousands of rows)
//   3. ROUNDING: coordinates to mm, depth to
//      0.1 mm, volume to 6 decimals
//
// Relation (engine v17) and the detection
// method ride as small codes in optional
// trailing columns, so snapshot format v1
// stays readable both ways.
//
// Set fields ride as they are; `scope` (zones
// plan S4, "" = whole model) is optional, older
// readers ignore it.
//
// Dropped on purpose:
//   localId  - re-resolved from the GUID on
//              load (resolveManyLocalIds trusts
//              guid over a stale localId)
//   key      - recomputed as sortedPairKey
// ==========================================

import { sortedPairKey } from "./cls-engine.js";
import { cleanLastRun } from "./cls-last-run.js";

export const CLS_SNAPSHOT_VERSION = 1;

// row column order (documented once, used by both directions)
const C = {
  GUID_A: 0, GUID_B: 1,
  CLS_A: 2, CLS_B: 3,
  NAME_A: 4, NAME_B: 5,
  TYPE_A: 6, TYPE_B: 7,
  STOREY_A: 8, STOREY_B: 9,
  DEPTH: 10, VOLUME: 11,
  CX: 12, CY: 13, CZ: 14,
  BX0: 15, BY0: 16, BZ0: 17, BX1: 18, BY1: 19, BZ1: 20,
  NUM: 21, STATUS: 22, COMMENT: 23,
  RELATION: 24, // optional trailing column (engine v17), see REL_CODES
  RULE: 25,     // optional: id of the expected-clash rule that set "Expected" (dictionary)
  METHOD: 26,   // optional: detection method code, see METHOD_CODES (2026-11-21)
};
// minimum row length: rows written before RELATION existed stay readable,
// and older readers ignore the extra trailing column
const ROW_LEN = 24;
const ROW_LEN_REL = 27; // rows written now: RELATION, RULE and METHOD included

// clash relation <-> compact code; 0 = unknown (box-only or old run)
const REL_CODES = [
  null,
  { relation: "crossing" },
  { relation: "embedded", inner: "a" },
  { relation: "embedded", inner: "b" },
  { relation: "duplicate" },
];
function relationCode(c) {
  if (c.relation === "crossing") return 1;
  if (c.relation === "embedded") return c.inner === "a" ? 2 : c.inner === "b" ? 3 : 0;
  if (c.relation === "duplicate") return 4;
  return 0;
}

// detection method <-> code; 0 = not stored (snapshot written before
// the column existed). "tri" = triangle-verified, "box" = box only.
const METHOD_CODES = [null, "tri", "box"];
const methodCode = (c) => (c.method === "tri" ? 1 : c.method === "box" ? 2 : 0);
// older rows: a stored relation only comes from a triangle verdict
// (box-only results never carry one), so it implies "tri"
function methodOf(row, rel) {
  const m = row.length > C.METHOD ? METHOD_CODES[row[C.METHOD]] : null;
  if (m) return m;
  return rel ? "tri" : undefined;
}

const r3 = (v) => (Number.isFinite(v) ? Math.round(v * 1e3) / 1e3 : 0);        // mm
const r4 = (v) => (Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : 0);        // 0.1 mm
const r6 = (v) => (Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : 0);

/** Stable id for "these model versions in this federation". */
export function signatureOf(federationId, fingerprints) {
  const fps = (fingerprints || []).map((f) => String(f || "")).filter(Boolean).sort();
  return String(federationId || "nofed") + "-" + fps.join("-");
}

/** Short, filename-safe key derived from the signature (no crypto needed). */
export function signatureKey(federationId, fingerprints) {
  const sig = signatureOf(federationId, fingerprints);
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < sig.length; i++) {
    const ch = sig.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 16777619) >>> 0;
    h2 = Math.imul(h2 + ch + 0x9e3779b9, 2654435761) >>> 0;
  }
  const fed = String(federationId || "fed").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 26) || "fed";
  return fed + "-" + (h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0"));
}

class Dict {
  constructor() { this.list = []; this.index = new Map(); }
  put(s) {
    const v = s == null ? "" : String(s);
    if (v === "") return -1;                       // -1 = empty, never stored
    let i = this.index.get(v);
    if (i === undefined) { i = this.list.length; this.list.push(v); this.index.set(v, i); }
    return i;
  }
}
const take = (dict, i) => (i == null || i < 0 ? "" : (dict[i] ?? ""));

/**
 * sets: the store's serialized sets ({...set, clashes: [...]}) .
 * meta: { federationId, federationName, fingerprints, by, projectOffsetNote, lastRun }
 */
export function encodeSnapshot(sets, meta = {}) {
  const dict = new Dict();
  const out = {
    v: CLS_SNAPSHOT_VERSION,
    federationId: meta.federationId || "",
    federationName: meta.federationName || "",
    fingerprints: (meta.fingerprints || []).slice(),
    signature: signatureOf(meta.federationId, meta.fingerprints),
    by: meta.by || "",
    savedAt: new Date().toISOString(),
    clashSeq: meta.clashSeq || 0,
    // optional whole-run record ("Last run" line); readers that predate
    // it ignore the field, so the format version stays 1
    ...(cleanLastRun(meta.lastRun) ? { lastRun: cleanLastRun(meta.lastRun) } : {}),
    sets: [],
  };
  for (const s of sets || []) {
    const rows = [];
    for (const c of s.clashes || []) {
      const row = new Array(ROW_LEN_REL).fill(0);
      row[C.GUID_A] = c.a?.guid || "";
      row[C.GUID_B] = c.b?.guid || "";
      row[C.CLS_A] = dict.put(c.a?.cls);
      row[C.CLS_B] = dict.put(c.b?.cls);
      row[C.NAME_A] = dict.put(c.a?.name);
      row[C.NAME_B] = dict.put(c.b?.name);
      row[C.TYPE_A] = dict.put(c.a?.type);
      row[C.TYPE_B] = dict.put(c.b?.type);
      row[C.STOREY_A] = dict.put(c.a?.storey);
      row[C.STOREY_B] = dict.put(c.b?.storey);
      row[C.DEPTH] = r4(c.depth);
      row[C.VOLUME] = r6(c.volume);
      row[C.CX] = r3(c.center?.[0] ?? c.center?.x);
      row[C.CY] = r3(c.center?.[1] ?? c.center?.y);
      row[C.CZ] = r3(c.center?.[2] ?? c.center?.z);
      const mn = c.box?.min || {}, mx = c.box?.max || {};
      row[C.BX0] = r3(mn[0] ?? mn.x); row[C.BY0] = r3(mn[1] ?? mn.y); row[C.BZ0] = r3(mn[2] ?? mn.z);
      row[C.BX1] = r3(mx[0] ?? mx.x); row[C.BY1] = r3(mx[1] ?? mx.y); row[C.BZ1] = r3(mx[2] ?? mx.z);
      row[C.NUM] = c.num || 0;
      row[C.STATUS] = dict.put(c.status);
      row[C.COMMENT] = dict.put(c.comment);
      row[C.RELATION] = relationCode(c);
      row[C.RULE] = dict.put(c.rule);
      row[C.METHOD] = methodCode(c);
      rows.push(row);
    }
    out.sets.push({
      pairKey: s.pairKey, sideA: s.sideA, sideB: s.sideB,
      modelA: s.modelA, modelB: s.modelB,
      tolerance: s.tolerance, engine: s.engine, skipPairs: s.skipPairs || "",
      transform: s.transform || "", excluded: s.excluded || [],
      // name / type terms of the run (cls-names.js); missing = none
      excludedNames: Array.isArray(s.excludedNames) ? s.excludedNames : [],
      // self rules signature of a self pair (cls-self.js); missing = ""
      selfRules: typeof s.selfRules === "string" ? s.selfRules : "",
      // zone run signature (cls-zones.js zoneScopeSig, "" = whole model):
      // without it a whole run would skip a pair checked in zones only
      scope: typeof s.scope === "string" ? s.scope : "",
      ranAt: s.ranAt || 0, stats: s.stats || null,
      rows,
    });
  }
  out.dict = dict.list;
  return out;
}

/** -> { sets: [store-shaped sets], meta } ; null when unusable. */
export function decodeSnapshot(obj) {
  if (!obj || typeof obj !== "object") return null;
  if (obj.v !== CLS_SNAPSHOT_VERSION) return null;      // other format: recompute
  if (!Array.isArray(obj.sets) || !Array.isArray(obj.dict)) return null;
  const dict = obj.dict;
  const sets = [];
  for (const s of obj.sets) {
    if (!s || !s.pairKey || !Array.isArray(s.rows)) continue;
    const clashes = [];
    for (const row of s.rows) {
      if (!Array.isArray(row) || row.length < ROW_LEN) continue;
      const ga = row[C.GUID_A], gb = row[C.GUID_B];
      if (!ga || !gb) continue;                          // identity is mandatory
      const rel = REL_CODES[row[C.RELATION]] || null;
      const rule = row.length > C.RULE ? take(dict, row[C.RULE]) : "";
      const method = methodOf(row, rel);
      clashes.push({
        ...(rel || {}),
        ...(method ? { method } : {}),
        ...(rule ? { rule } : {}),
        key: sortedPairKey(ga, gb),
        a: { guid: ga, cls: take(dict, row[C.CLS_A]), name: take(dict, row[C.NAME_A]), type: take(dict, row[C.TYPE_A]), storey: take(dict, row[C.STOREY_A]) },
        b: { guid: gb, cls: take(dict, row[C.CLS_B]), name: take(dict, row[C.NAME_B]), type: take(dict, row[C.TYPE_B]), storey: take(dict, row[C.STOREY_B]) },
        depth: row[C.DEPTH], volume: row[C.VOLUME],
        center: [row[C.CX], row[C.CY], row[C.CZ]],
        box: { min: [row[C.BX0], row[C.BY0], row[C.BZ0]], max: [row[C.BX1], row[C.BY1], row[C.BZ1]] },
        num: row[C.NUM] || 0,
        status: take(dict, row[C.STATUS]) || "New",
        comment: take(dict, row[C.COMMENT]),
      });
    }
    sets.push({
      pairKey: s.pairKey, sideA: s.sideA, sideB: s.sideB,
      modelA: s.modelA, modelB: s.modelB,
      tolerance: s.tolerance, engine: s.engine, skipPairs: s.skipPairs || "",
      transform: s.transform || "", excluded: s.excluded || [],
      // name / type terms of the run (cls-names.js); missing = none
      excludedNames: Array.isArray(s.excludedNames) ? s.excludedNames : [],
      // self rules signature of a self pair (cls-self.js); missing = ""
      selfRules: typeof s.selfRules === "string" ? s.selfRules : "",
      // zone run signature (cls-zones.js zoneScopeSig, "" = whole model):
      // without it a whole run would skip a pair checked in zones only
      scope: typeof s.scope === "string" ? s.scope : "",
      ranAt: s.ranAt || 0, stats: s.stats || null,
      clashes,
    });
  }
  if (!sets.length) return null;
  return {
    sets,
    meta: {
      federationId: obj.federationId || "", federationName: obj.federationName || "",
      fingerprints: obj.fingerprints || [], signature: obj.signature || "",
      by: obj.by || "", savedAt: obj.savedAt || "", clashSeq: obj.clashSeq || 0,
      lastRun: cleanLastRun(obj.lastRun),
    },
  };
}

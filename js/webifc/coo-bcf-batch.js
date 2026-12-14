// ============================================================
// js/webifc/coo-bcf-batch.js - issue link and batch rules (P10 A10)
// ------------------------------------------------------------
// Pure helpers for creating issues from code. No DOM, no engine: the
// issue core (coo-bcf.js) wraps them, and Node tests run them directly.
//
//   clashLinkOf(src)  the clash link kept in an issue's context:
//                     { pairKey, clashKey, engine, kind?, clashKeys? }.
//                     clashKey is always the first key, so older readers
//                     (reopen, issue index) keep working; clashKeys lists
//                     every finding of a grouped issue (D109).
//   linkKeysOf(link)  every finding key of a link (clashKeys or clashKey).
//   runTopicBatch(items, hooks)  creates issues one after another:
//                     a rights check once, prepare (set the view) and
//                     create per item, progress, Stop between items. A
//                     stop or a failure keeps what was created so far.
// ============================================================

export const BCF_BATCH_BUILD = 1; // v1: first version (P10 A10)

/** The clash link of an issue, or null when src names no finding. */
export function clashLinkOf(src) {
  if (!src || typeof src !== "object" || !src.pairKey) return null;
  const keys = [];
  for (const k of Array.isArray(src.clashKeys) ? src.clashKeys : []) {
    if (typeof k === "string" && k && !keys.includes(k)) keys.push(k);
  }
  const first = (typeof src.clashKey === "string" && src.clashKey) || keys[0] || "";
  if (!first) return null;
  if (!keys.includes(first)) keys.unshift(first);
  const out = { pairKey: String(src.pairKey), clashKey: first, engine: src.engine ?? null };
  if (typeof src.kind === "string" && src.kind && src.kind !== "clash") out.kind = src.kind;
  if (keys.length > 1) out.clashKeys = keys;
  return out;
}

/** Every finding key of a link: clashKeys when grouped, else clashKey. */
export function linkKeysOf(link) {
  if (!link?.clashKey) return [];
  return Array.isArray(link.clashKeys) && link.clashKeys.length ? link.clashKeys.slice() : [link.clashKey];
}

/**
 * Create issues one after another.
 * items: [{ fields, ... }] (fields as createTopic takes them).
 * hooks:
 *   canWrite() -> true | string    rights, asked once before the first item
 *   prepare(item, i) -> Promise    optional: set the view for this item
 *   create(fields) -> Promise<topic | null>
 *   signal                         optional AbortSignal: Stop between items
 *   onProgress({ done, total, created, failed })
 * Resolves { created: [topic], failed: [{ index, error }], stopped,
 *            refused: string | null }.
 * A refusal (rights) creates nothing. A null from create counts as failed
 * and ends the batch: the core refuses the rest the same way.
 */
export async function runTopicBatch(items, hooks = {}) {
  const list = Array.isArray(items) ? items : [];
  const out = { created: [], failed: [], stopped: false, refused: null };
  const right = typeof hooks.canWrite === "function" ? hooks.canWrite() : true;
  if (right !== true) { out.refused = String(right || "refused"); return out; }
  const report = (done) => {
    try { hooks.onProgress?.({ done, total: list.length, created: out.created.length, failed: out.failed.length }); }
    catch { /* a progress view must not stop the batch */ }
  };
  report(0);
  for (let i = 0; i < list.length; i++) {
    if (hooks.signal?.aborted) { out.stopped = true; break; }
    const item = list[i];
    try {
      if (hooks.prepare) await hooks.prepare(item, i);
      if (hooks.signal?.aborted) { out.stopped = true; break; }
      const topic = await hooks.create(item.fields || item);
      if (!topic) { out.failed.push({ index: i, error: "refused" }); report(i + 1); break; }
      out.created.push(topic);
    } catch (error) {
      out.failed.push({ index: i, error });
    }
    report(i + 1);
  }
  return out;
}

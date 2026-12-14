// ============================================================
// js/webifc/cls-review.js - Review walk core, both modes (P10 A8)
// ------------------------------------------------------------
// Pure, node-testable. Shared by the Clash review dock (cls-panel.js) and
// the Structure review dock (aln-review.js):
//
//   isReviewed(rec, issue)        a person decided: Accepted / Expected,
//                                 a status set by hand, or an issue raised
//   reviewProgress(recs, issueOf) { reviewed, total } over the records that
//                                 are not Resolved ("reviewed X of Y")
//   stepPos(pos, len, delta)      wrap-around step
//   nextOpen(rows, from, issueOf) first row from `from` (wrapping) that is
//                                 not reviewed, or -1
//   reviewKeyAction(event)        "next" | "prev" | "accept" | "issue" |
//                                 "skip" | null (typing and modifier keys
//                                 are left alone)
//   issueIndex(topics, contextOf(guid), isClosed(topic))
//                                 Map("pairKey\u001FclashKey" -> { open,
//                                 total }) from the issue contexts: the
//                                 issue link lives in the topic context
//                                 (coo-bcf.js captureContext), not in the
//                                 clash store
//   issueKeyOf(pairKey, clashKey) the index key
//
// rows / recs: store records ({ key, status, human }); rows may also be
// { set, c } pairs (clash dock): recOf() takes either.
// ============================================================

export const CLS_REVIEW_BUILD = 2; // v2: issueIndex counts every finding of a grouped issue (clashKeys, P10 A10); v1: first version (P10 A8)

const DECIDED = new Set(["Accepted", "Expected"]);
const SEP = "\u001F";

export const issueKeyOf = (pairKey, clashKey) => `${pairKey}${SEP}${clashKey}`;
const recOf = (row) => (row && row.c && row.set ? row.c : row);

export function isReviewed(rec, issue = null) {
  if (!rec) return false;
  if (DECIDED.has(rec.status)) return true;
  if (rec.human === true && rec.status !== "New") return true;
  return !!(issue && issue.total > 0);
}

export function reviewProgress(recs, issueOf = () => null) {
  let reviewed = 0, total = 0;
  for (const row of recs || []) {
    const rec = recOf(row);
    if (!rec || rec.status === "Resolved") continue;
    total++;
    if (isReviewed(rec, issueOf(row))) reviewed++;
  }
  return { reviewed, total };
}

export function stepPos(pos, len, delta) {
  if (!len) return -1;
  const p = Number.isInteger(pos) && pos >= 0 ? pos : (delta < 0 ? 0 : -1);
  return (((p + delta) % len) + len) % len;
}

export function nextOpen(rows, from = 0, issueOf = () => null) {
  const n = rows?.length || 0;
  for (let k = 0; k < n; k++) {
    const i = (((from + k) % n) + n) % n;
    const rec = recOf(rows[i]);
    if (rec && rec.status !== "Resolved" && !isReviewed(rec, issueOf(rows[i]))) return i;
  }
  return -1;
}

const TYPING = /^(INPUT|TEXTAREA|SELECT)$/;
export function reviewKeyAction(e) {
  if (!e || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return null;
  const tg = e.target;
  if (tg && (TYPING.test(tg.tagName || "") || tg.isContentEditable)) return null;
  switch (e.key) {
    case "ArrowRight": return "next";
    case "ArrowLeft": return "prev";
    case "a": case "A": return "accept";
    case "i": case "I": return "issue";
    case "s": case "S": return "skip";
    default: return null;
  }
}

export function issueIndex(topics, contextOf, isClosed = () => false) {
  const out = new Map();
  for (const tp of topics || []) {
    const guid = tp?.guid || tp?.Guid || "";
    if (!guid) continue;
    let c = null;
    try { c = contextOf?.(guid)?.clash || null; } catch { c = null; }
    if (!c?.pairKey || !c?.clashKey) continue;
    let closed = false;
    try { closed = !!isClosed(tp); } catch { closed = false; }
    // a grouped issue (D109) links every finding it lists
    const keys = Array.isArray(c.clashKeys) && c.clashKeys.length ? new Set(c.clashKeys) : new Set([c.clashKey]);
    for (const key of keys) {
      const k = issueKeyOf(c.pairKey, key);
      const e = out.get(k) || { open: 0, total: 0 };
      e.total++;
      if (!closed) e.open++;
      out.set(k, e);
    }
  }
  return out;
}

/** issueIndex from the live issue core (window.__cooBcf), or an empty map. */
export function liveIssueIndex(core = (typeof window !== "undefined" ? window.__cooBcf : null)) {
  if (!core?.topics) return new Map();
  try {
    return issueIndex(core.topics(), (g) => core.contextOf?.(g), (tp) => core.isClosed?.(tp));
  } catch {
    return new Map();
  }
}

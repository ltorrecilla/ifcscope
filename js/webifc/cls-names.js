// ==========================================
// liteAECO - CLASH EXCLUDED NAMES (pure core)
// save as js/webifc/cls-names.js
// ------------------------------------------
// Plan: .claude/cls-excluded-names-plan.md (E1, decisions D2-D3).
// Elements whose Name or Type (ObjectType) matches one of the user's
// terms are left out of a clash run, on both sides, like excluded
// classes. No DOM, no I/O: the panel reads the text field, the store
// keeps the terms per project, the run filter calls the matcher.
//
// Term syntax (D3):
//   - terms are separated by comma, semicolon or new line
//   - not case-sensitive; surrounding spaces are dropped
//   - a plain term matches when the text CONTAINS it ("bogen")
//   - "*" is a wildcard and anchors the term to the whole text:
//     "temp*" = starts with temp, "*-old" = ends with -old,
//     "beam*b" = starts with beam and ends with b
//   - every other character is literal (no regular expressions)
//   - empty terms are dropped, duplicates removed, result sorted
// ==========================================

export const CLS_NAMES_BUILD = 1; // v1: parse, signature, Name-or-Type matcher

const MAX_TERMS = 200;
const MAX_TERM_LEN = 200;

/** Text field (or stored list) -> clean sorted unique lower-case terms. */
export function parseNameTerms(input) {
  const parts = Array.isArray(input) ? input : String(input ?? "").split(/[,;\r\n]+/);
  const out = new Set();
  for (const p of parts) {
    // a run of "*" is one wildcard; a term made only of "*" would match
    // everything, so it is dropped
    const term = String(p ?? "").trim().toLowerCase().replace(/\*+/g, "*").slice(0, MAX_TERM_LEN);
    if (!term || term === "*") continue;
    out.add(term);
    if (out.size >= MAX_TERMS) break;
  }
  return [...out].sort();
}

/** Stable text for the skip-unchanged rule and the cache keys ("" = none). */
export function nameTermsSig(terms) {
  return parseNameTerms(terms).join(",");
}

/** Terms for the text field (what the user sees after a save). */
export function nameTermsText(terms) {
  return parseNameTerms(terms).join(", ");
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * terms -> (item) => true when the item's name or type matches a term.
 * item: { name?, type? } (clash engine element). No terms = null, so a
 * caller can skip the check entirely.
 */
export function makeNameMatcher(terms) {
  const list = parseNameTerms(terms);
  if (!list.length) return null;
  const plain = [];
  const wild = [];
  for (const t of list) {
    if (t.includes("*")) wild.push(new RegExp("^" + t.split("*").map(escapeRe).join(".*") + "$", "s"));
    else plain.push(t);
  }
  const hit = (text) => {
    if (!text) return false;
    const s = String(text).toLowerCase();
    for (const p of plain) if (s.includes(p)) return true;
    for (const re of wild) if (re.test(s)) return true;
    return false;
  };
  return (item) => hit(item?.name) || hit(item?.type);
}

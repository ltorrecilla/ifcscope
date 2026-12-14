// ============================================================
// js/webifc/cls-issues.js - issues for many findings at once (P10 A10b)
// ------------------------------------------------------------
// Pure rules behind "Create issues" in both modes of Clash Detection; the
// dialog is cls-issues-ui.js, issue creation is window.__cooBcf.createTopics
// (coo-bcf.js). No DOM, no engine: Node tests run this file directly.
//
//   planIssues(rows, opts)  rows [{ set, c }] -> issues to make, grouped
//                           (D109), and what was left out and why:
//                           decided (Accepted / Expected / Resolved),
//                           linked (an open issue already lists it; a
//                           second click makes nothing), provision (MEP
//                           provision in STR, D118, unless asked).
//   issueFields(group, h)   title, description, selection, link, label of
//                           one issue (one finding: the caller's own text).
//   defaultAssignee(people, mode)  D113: the structural engineer of the
//                           project people for Structure check; "" else.
//   statusMap(set) / vanishedIssues(...)  D111: issues whose findings all
//                           turned Resolved in the latest run get a note.
// ============================================================

import { linkKeysOf } from "./coo-bcf-batch.js";

export const CLS_ISSUES_BUILD = 1; // v1: first version (P10 A10b)

// grouping per mode; the first is the default (D109)
export const ISSUE_GROUPINGS = {
  structure: ["host", "finding", "storey"],
  clash: ["clash", "element"],
};
const DECIDED = new Set(["Accepted", "Expected", "Resolved"]);
const MAX_LISTED = 40; // findings listed in a grouped issue's text

/** Group key of one finding (the set's pair always splits groups). */
export function groupKeyOf(mode, grouping, set, c) {
  const pre = String(set?.pairKey || "") + "\u001E";
  if (mode === "structure") {
    if (grouping === "finding") return pre + c.key;
    if (grouping === "storey") return pre + "band:" + (c.band ?? "");
    // host (default): the wall or slab an opening sits in; an element
    // finding is its own host
    const side = c.a || c.b || {};
    return pre + "host:" + (side.host || side.guid || c.key);
  }
  if (grouping === "element") return pre + "el:" + (c.a?.guid || c.a?.id || c.key);
  return pre + c.key;
}

/**
 * Issues to make from the listed findings.
 * opts: { mode: "structure" | "clash", grouping, issueOf(set, c) ->
 *         { open, total } | null, includeProvision }
 * Returns { groups: [{ key, set, rows: [c] }], findings, skipped:
 *           { decided, linked, provision } } in list order.
 */
export function planIssues(rows, opts = {}) {
  const mode = opts.mode === "structure" ? "structure" : "clash";
  const grouping = ISSUE_GROUPINGS[mode].includes(opts.grouping) ? opts.grouping : ISSUE_GROUPINGS[mode][0];
  const skipped = { decided: 0, linked: 0, provision: 0 };
  const byKey = new Map();
  let findings = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    const set = row?.set, c = row?.c;
    if (!set || !c?.key) continue;
    if (DECIDED.has(c.status)) { skipped.decided++; continue; }
    if (mode === "structure" && c.kind === "opening-provision" && !opts.includeProvision) { skipped.provision++; continue; }
    let linked = null;
    try { linked = opts.issueOf ? opts.issueOf(set, c) : null; } catch { linked = null; }
    if (linked && linked.open > 0) { skipped.linked++; continue; }
    findings++;
    const key = groupKeyOf(mode, grouping, set, c);
    const g = byKey.get(key) || { key, set, rows: [] };
    g.rows.push(c);
    byKey.set(key, g);
  }
  return { mode, grouping, groups: [...byKey.values()], findings, skipped };
}

/**
 * Fields for createTopic of one group.
 * h: { mode, single(set, c) -> { title, description } (the one-finding
 *      text of the mode), t(key, fallback, vars), nameOf(c) (element or
 *      host name for a grouped title), labels: [], assignedTo }
 */
export function issueFields(group, h) {
  const { set, rows } = group;
  const t = h.t || ((k, fb, v) => String(fb).replace(/\{(\w+)\}/g, (m, x) => (v && v[x] != null ? String(v[x]) : m)));
  let title, description;
  if (rows.length === 1) {
    ({ title, description } = h.single(set, rows[0]));
  } else {
    const name = (h.nameOf && h.nameOf(rows[0])) || "";
    title = h.mode === "structure"
      ? t("clsIssuesGroupAln", "Structure check: {n} findings, {name}", { n: rows.length, name })
      : t("clsIssuesGroupCls", "{n} clashes, {name}", { n: rows.length, name });
    const lines = rows.slice(0, MAX_LISTED).map((c) => "- " + h.single(set, c).title);
    if (rows.length > MAX_LISTED) lines.push(t("clsIssuesMore", "... and {n} more", { n: rows.length - MAX_LISTED }));
    description = lines.join("\n");
  }
  const selection = [];
  for (const c of rows) for (const side of [c.a, c.b]) {
    if (side?.guid && !selection.includes(side.guid)) selection.push(side.guid);
  }
  const clash = { pairKey: set.pairKey, engine: set.engine || null };
  if (rows.length > 1) clash.clashKeys = rows.map((c) => c.key);
  else clash.clashKey = rows[0].key;
  if (h.mode === "structure" && rows[0].kind) clash.kind = rows[0].kind;
  const fields = { title, description, selection, clash, labels: Array.isArray(h.labels) ? h.labels.slice() : [] };
  if (h.assignedTo) fields.assignedTo = h.assignedTo;
  return fields;
}

const STR_TAG = /^(str|stru|struct|structure|structural|twp|tw|estr|tragwerk)$/i;
const STR_ROLE = /struct|tragwerk|statik|estructur|structur/i;
/**
 * D113: who gets Structure check issues by default: the first project
 * person tagged structural (discipline / team STR, or a structural role).
 * people: [{ name, mail, role?, disciplines?, teams? }]. Clash mode: "".
 */
export function defaultAssignee(people, mode) {
  if (mode !== "structure") return "";
  for (const p of Array.isArray(people) ? people : []) {
    if (!p) continue;
    const tags = [...(p.disciplines || []), ...(p.teams || [])].map(String);
    if (tags.some((x) => STR_TAG.test(x.trim())) || STR_ROLE.test(String(p.role || ""))) return p.mail || p.name || "";
  }
  return "";
}

/** key -> status of a set, taken before a run (for vanishedIssues). */
export function statusMap(set) {
  const out = new Map();
  for (const [k, c] of set?.clashes || []) out.set(k, c?.status);
  return out;
}

/**
 * D111: open issues linked to this set whose findings are all Resolved
 * now, with at least one that was open before this run. A finding that
 * was already Resolved does not note again, so each vanish notes once.
 * Returns topic GUIDs.
 */
export function vanishedIssues({ topics, contextOf, isClosed, set, before }) {
  const out = [];
  if (!set?.pairKey || !before) return out;
  for (const tp of topics || []) {
    const guid = tp?.guid;
    if (!guid) continue;
    let closed = false;
    try { closed = !!isClosed?.(tp); } catch { closed = false; }
    if (closed) continue;
    let link = null;
    try { link = contextOf?.(guid)?.clash || null; } catch { link = null; }
    if (!link || link.pairKey !== set.pairKey) continue;
    const keys = linkKeysOf(link);
    if (!keys.length) continue;
    const allGone = keys.every((k) => (set.clashes.get(k)?.status ?? "Resolved") === "Resolved");
    const justGone = keys.some((k) => before.has(k) && before.get(k) !== "Resolved");
    if (allGone && justGone) out.push(guid);
  }
  return out;
}

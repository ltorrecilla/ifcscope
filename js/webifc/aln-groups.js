// ============================================================
// js/webifc/aln-groups.js - Structure check: three review groups (P10 U1,
// D119)
// ------------------------------------------------------------
// Pure. People review the big changes first: structure, then penetrations,
// small details last. The seven finding kinds fold into three groups for
// the first view (tiles, group filter). The kinds stay everywhere else
// (store, list, review card, Excel).
//
// ALN_GROUPS: [{ key, kinds, labelKey, label }] in review order
//   structure     missing, extra
//   penetrations  opening-missing, opening-extra, opening-provision
//   details       opening-moved, opening-resized
// groupOf(kind) -> group key, or "" for an unknown kind
// groupCounts(records) -> { structure: { open, total }, ... } every group
//   present; open = New or Active (overviewTable rule in aln-check.js);
//   unknown kinds are not counted
// defaultGroup(counts) -> the first group (review order) with an open
//   finding, else "" (all groups): the list never opens empty on a group
//   when another group still has work (D119, "Structure first")
// ============================================================

export const ALN_GROUPS_BUILD = 1; // v1: first version (P10 U1)

export const ALN_GROUPS = Object.freeze([
  Object.freeze({ key: "structure", kinds: Object.freeze(["missing", "extra"]), labelKey: "alnGroupStructure", label: "Structure" }),
  Object.freeze({ key: "penetrations", kinds: Object.freeze(["opening-missing", "opening-extra", "opening-provision"]), labelKey: "alnGroupPenetrations", label: "Penetrations" }),
  Object.freeze({ key: "details", kinds: Object.freeze(["opening-moved", "opening-resized"]), labelKey: "alnGroupDetails", label: "Details" }),
]);

const GROUP_OF = new Map(ALN_GROUPS.flatMap((g) => g.kinds.map((k) => [k, g.key])));

export function groupOf(kind) {
  return GROUP_OF.get(kind) || "";
}

export function groupCounts(records) {
  const out = {};
  for (const g of ALN_GROUPS) out[g.key] = { open: 0, total: 0 };
  for (const r of records || []) {
    const c = out[groupOf(r?.kind)];
    if (!c) continue;
    c.total++;
    if (r.status === "New" || r.status === "Active") c.open++;
  }
  return out;
}

export function defaultGroup(counts) {
  for (const g of ALN_GROUPS) if (counts?.[g.key]?.open > 0) return g.key;
  return "";
}

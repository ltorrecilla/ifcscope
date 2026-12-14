// qcp-addcols.js: new property columns for the Attributes Explorer (P21 N1).
//
// Role:     decides whether a new "set + property" column may be added to
//           the explorer table, and keeps the added columns per IFC class
//           until the table is saved or the model changes.
// Rules:    protection from prp-rules.js (D74: Property Manager locks,
//           values allowed in Pset_*Common). Direct attributes are not a
//           property set. Federated tables stay read-only.
// Pure:     no DOM; qcp-audittable.js owns the columns on screen.
//
//   newColumnProblem({ pset, name, columns, evidenceCols, federated }, rules)
//     -> null | "federated" | "names" | "attributes" | "set" | "name" | "exists"
//   createAddedColumns() -> { add, remove, has, list, clear }

import { PRP_RULES } from "./prp-rules.js";

export const QCP_ADDCOLS_BUILD = 1;

const ATTR_PSET = "Attributes"; // qcp-ifctext DIRECT_ATTR_PSET

export const columnKey = (pset, name) => `${String(pset ?? "").trim()}:::${String(name ?? "").trim()}`;

export function newColumnProblem({ pset, name, columns = [], evidenceCols = [], federated = false } = {}, rules = PRP_RULES) {
  if (federated) return "federated";
  const p = String(pset ?? "").trim(), n = String(name ?? "").trim();
  if (!p || !n || p.includes(":::") || n.includes(":::")) return "names";
  if (p.toLowerCase() === ATTR_PSET.toLowerCase()) return "attributes";
  const lock = rules.lockReason(p, n);
  if (lock) return lock;
  // A column the rules show as "not in model" may become a real one.
  const key = columnKey(p, n).toUpperCase();
  const missing = new Set([...evidenceCols].map((c) => String(c).toUpperCase()));
  if (columns.some((c) => String(c).toUpperCase() === key && !missing.has(key))) return "exists";
  return null;
}

// Added columns per IFC class (upper case), in the order they were added.
export function createAddedColumns() {
  const byClass = new Map();
  const cls = (c) => String(c || "").toUpperCase();
  return {
    add(className, key) {
      const list = byClass.get(cls(className)) || [];
      if (!list.includes(key)) list.push(key);
      byClass.set(cls(className), list);
    },
    remove(className, key) {
      const list = (byClass.get(cls(className)) || []).filter((k) => k !== key);
      if (list.length) byClass.set(cls(className), list); else byClass.delete(cls(className));
    },
    has(className, key) { return (byClass.get(cls(className)) || []).includes(key); },
    list(className) { return [...(byClass.get(cls(className)) || [])]; },
    clear() { byClass.clear(); },
  };
}

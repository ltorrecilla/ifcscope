// ============================================================
// js/webifc/ifc-merge-plan.js - pure rules of the merged IFC export (P19)
// ------------------------------------------------------------
// No DOM, no workers: used by ifc-merge-run.js and exp-panel.js, tested in
// tests/ifc-merge-plan.test.cjs.
//   planMerge(jobs, activeId) -> { parent, order }   throws MergeRefusal
//     jobs: [{ modelId, fileName, schema, pose }]; parent = active model,
//     else the first one, always with pose scale 1 (D41, D55); mixed
//     schemas refused (D43)
//   mergeExportName(parentFileName) -> "<parent>_merged_<yyyymmdd>.ifc"
//   mergeOptions(level) -> { child, master, finalize }  Merger presets (D60)
//   poseScaleOf(job) -> pose scale, 1 when unset
//   tt(key, english, vars) -> window.t or the English text
// ============================================================

// i18n: window.t (common.js) with the English text as fallback
export const tt = (k, fb, v) =>
  typeof window !== "undefined" && typeof window.t === "function"
    ? window.t(k, fb, v)
    : v ? String(fb).replace(/\{(\w+)\}/g, (m, x) => (v[x] != null ? String(v[x]) : m)) : fb;

// A reason the merge cannot start; message is already translated.
export class MergeRefusal extends Error {
  constructor(code, message, files = []) {
    super(message);
    this.code = code;
    this.files = files;
  }
}

export const poseScaleOf = (job) => (+job.pose?.scale > 0 ? +job.pose.scale : 1);

// jobs: [{ modelId, fileName, schema, pose }] in list order.
// Parent (D41): the active model, else the first one; it must have scale 1
// because only children are scaled by the merge worker (D55).
export function planMerge(jobs, activeId) {
  if (jobs.length < 2) throw new MergeRefusal("count", tt("expMergeNeedsTwo", "Choose at least two models to merge."));
  const schemas = [...new Set(jobs.map((j) => String(j.schema || "").toUpperCase()).filter(Boolean))];
  if (schemas.length > 1) {
    const list = jobs.map((j) => `${j.fileName} (${j.schema || "?"})`).join(", ");
    throw new MergeRefusal("schema", tt("expMergeMixedSchema", "Models use different IFC schemas and cannot be merged: {list}.", { list }), jobs.map((j) => j.fileName));
  }
  const unscaled = jobs.filter((j) => Math.abs(poseScaleOf(j) - 1) < 1e-9);
  if (!unscaled.length) throw new MergeRefusal("scale", tt("expMergeAllScaled", "Every model is scaled. Set one model back to scale 1, it becomes the main model."));
  const parent = unscaled.find((j) => j.modelId === activeId) || unscaled[0];
  return { parent, order: [parent, ...jobs.filter((j) => j !== parent)] };
}

function dateTag() {
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}
export function mergeExportName(parentFileName) {
  const stem = String(parentFileName || "model").replace(/\.(ifc|ifczip|frag)$/i, "");
  return `${stem}_merged_${dateTag()}.ifc`;
}

// Merger options. Spatial merge fixed by D41; Optimize = the Merger page's
// own Low / Medium / High presets (D60), "none" = no optimisation.
export function mergeOptions(level = "none") {
  const on = level !== "none";
  const geo = level === "medium" || level === "high";
  const high = level === "high";
  const child = {
    optSite: "merge", optBuilding: "merge", optStorey: "name", optMeta: "keep",
    optMergeDuplicateStoreys: high, optDedupColors: on, optFloatPrecision: false, floatPrecisionVal: 6,
    optResourceDedup: on, optDeepCompress: false, optStripPsets: false, optStripPresentation: high,
  };
  return {
    child,
    master: { ...child, optLevel: on ? level : "none" },
    finalize: {
      optLevel: on ? level : "none", optDedupColors: on, optFloatPrecision: false, floatPrecisionVal: 6,
      optStripPresentation: high, optRemoveEmptyStoreys: true, optMergeDuplicateStoreys: high,
      optGeometryDedup: geo, optRenumber: on, optCompactFormat: on, guidRepair: "fix",
    },
  };
}

// Names of the chosen models with nothing to export (scope found no ids,
// e.g. hidden whole under Visible only), and the result line naming them
// (D66). resolved: resolveScope() rows; extra: names already skipped by a
// caller. "" when none.
export function skippedNames(resolved, extra = []) {
  const names = [...extra];
  for (const r of resolved || []) if (!r.localIds?.length && !names.includes(r.fileName)) names.push(r.fileName);
  return names;
}
export function skippedNote(names) {
  return names?.length ? " · " + tt("expSkippedEmpty", "skipped, nothing to export: {list}", { list: names.join(", ") }) : "";
}

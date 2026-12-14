// ============================================================
// js/webifc/aln.worker.js - Structure check: read both IFC texts off the
// page thread (P10 A1b)
// ------------------------------------------------------------
// One run per worker: reads the ARC file, then the STR file, with the pure
// reader (aln-ifc.js readStructureFiles). The page terminates the worker to
// cancel and after the result.
//
// in : { action: "run", arc: File|Blob, str: File|Blob, nameArc?, nameStr?, opts? }
//      opts: readStructureModel options (minOpening, provisionRe, classes)
// out: { type: "ready", proto }
//      { type: "progress", phase: "arc" | "str", fileName }
//      { type: "result", models: { arc, str }, ms }
//      { type: "error", msg }
// ============================================================

import { readStructureFiles } from "./aln-ifc.js";

export const ALN_WORKER_PROTO = 1;

// a Blob from postMessage may lose its name: the page sends it along
const named = (file, name) => (name && !file.name ? Object.assign(file, { name }) : file);

self.onmessage = async (e) => {
  const d = e.data || {};
  if (d.action !== "run") return;
  try {
    const t = performance.now();
    const models = await readStructureFiles(named(d.arc, d.nameArc), named(d.str, d.nameStr), {
      ...(d.opts || {}),
      onProgress: (p) => self.postMessage({ type: "progress", ...p }),
    });
    self.postMessage({ type: "result", models, ms: Math.round(performance.now() - t) });
  } catch (err) {
    self.postMessage({ type: "error", msg: String(err?.message || err) });
  }
};

// a real worker announces itself; the Node test harness sends ready itself
if (typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) {
  self.postMessage({ type: "ready", proto: ALN_WORKER_PROTO });
}

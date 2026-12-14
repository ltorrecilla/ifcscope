// ============================================================
// js/webifc/coo-diff.worker.js - Compare models off the page thread (P9 C1b)
// ------------------------------------------------------------
// One run per worker: reads both IFC files, indexes them one after the
// other (peak memory of one parse at a time) and compares them with the
// pure core (coo-diff.js diffModelFiles). The page terminates the worker
// to cancel and after the result.
//
// in : { action: "run", fileA: File|Blob, fileB: File|Blob, nameA?, nameB? }
// out: { type: "ready", proto }
//      { type: "progress", phase: "a" | "b" | "compare", fileName? }
//      { type: "result", report, ms }   (Maps survive structured clone)
//      { type: "error", msg }
// ============================================================

import { diffModelFiles } from "./coo-diff.js";

export const DIFF_WORKER_PROTO = 1;

// a Blob from postMessage may lose its name: the page sends it along
const named = (file, name) => (name && !file.name ? Object.assign(file, { name }) : file);

self.onmessage = async (e) => {
  const d = e.data || {};
  if (d.action !== "run") return;
  try {
    const t = performance.now();
    const report = await diffModelFiles(named(d.fileA, d.nameA), named(d.fileB, d.nameB), {
      onProgress: (p) => self.postMessage({ type: "progress", ...p }),
    });
    self.postMessage({ type: "result", report, ms: Math.round(performance.now() - t) });
  } catch (err) {
    self.postMessage({ type: "error", msg: String(err?.message || err) });
  }
};

// a real worker announces itself; the Node test harness sends ready itself
if (typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) {
  self.postMessage({ type: "ready", proto: DIFF_WORKER_PROTO });
}

// ============================================================
// js/webifc/aln-run.js - page side of the structure check reader (P10 A1b)
// ------------------------------------------------------------
// readModels(arcFile, strFile, { onProgress, signal, workerFactory, opts })
//   -> Promise<{ arc, str }> (aln-ifc.js readStructureFiles result)
// One worker per run, terminated after the result, on abort or on error.
// signal.abort() rejects with an AbortError. Without Worker support (or in
// Node) the reader runs on the page thread, same result.
// onProgress({ phase: "arc" | "str", fileName }).
// No DOM; the caller owns the UI.
// ============================================================

import { readStructureFiles } from "./aln-ifc.js";

export const ALN_WORKER_PROTO = 1; // aln.worker.js ALN_WORKER_PROTO

// i18n: window.t (common.js) with the English text as fallback
const tt = (k, fb, v) =>
  typeof window !== "undefined" && typeof window.t === "function"
    ? window.t(k, fb, v)
    : v ? String(fb).replace(/\{(\w+)\}/g, (m, x) => (v[x] != null ? String(v[x]) : m)) : fb;

function defaultWorkerFactory() {
  return new Worker(new URL("./aln.worker.js", import.meta.url), { type: "module" });
}

const abortError = () => {
  const e = new Error(tt("alnCancelled", "Structure check cancelled."));
  e.name = "AbortError";
  return e;
};

export function readModels(arcFile, strFile, { onProgress, signal, workerFactory, opts } = {}) {
  if (signal?.aborted) return Promise.reject(abortError());
  const factory = workerFactory || (typeof Worker === "function" ? defaultWorkerFactory : null);
  if (!factory) return readStructureFiles(arcFile, strFile, { ...(opts || {}), onProgress });

  return new Promise((resolve, reject) => {
    const w = factory();
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      signal?.removeEventListener?.("abort", onAbort);
      try { w.terminate(); } catch { /* already gone */ }
      fn(value);
    };
    const onAbort = () => finish(reject, abortError());
    signal?.addEventListener?.("abort", onAbort);

    w.onmessage = (e) => {
      const d = e.data || {};
      if (d.type === "ready") {
        if (d.proto !== ALN_WORKER_PROTO) {
          finish(reject, new Error(tt("alnWorkerProto", "Structure check reader protocol {got}, expected {want}.", { got: d.proto, want: ALN_WORKER_PROTO })));
          return;
        }
        w.postMessage({ action: "run", arc: arcFile, str: strFile, nameArc: arcFile?.name, nameStr: strFile?.name, opts: opts || {} });
      } else if (d.type === "progress") {
        try { onProgress?.({ phase: d.phase, fileName: d.fileName }); } catch { /* UI only */ }
      } else if (d.type === "result") {
        finish(resolve, d.models);
      } else if (d.type === "error") {
        finish(reject, new Error(d.msg || tt("alnWorkerFailed", "Structure check failed.")));
      }
    };
    w.onerror = (ev) => {
      ev?.preventDefault?.();
      finish(reject, new Error(ev?.message || tt("alnWorkerCrash", "The structure check stopped (out of memory?).")));
    };
  });
}

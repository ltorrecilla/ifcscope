// ============================================================
// js/webifc/coo-diff-run.js - page side of the compare worker (P9 C1b)
// ------------------------------------------------------------
// runDiff(fileA, fileB, { onProgress, signal, workerFactory })
//   -> Promise<report> (coo-diff.js diffModelFiles report)
// One worker per run, terminated after the result, on abort or on error.
// signal.abort() rejects with an AbortError. Without Worker support (or in
// Node) the core runs on the page thread, same report.
// onProgress({ phase: "a" | "b" | "compare", fileName? }).
// No DOM; the caller owns the UI.
// ============================================================

import { diffModelFiles } from "./coo-diff.js";

export const DIFF_WORKER_PROTO = 1; // coo-diff.worker.js DIFF_WORKER_PROTO

// i18n: window.t (common.js) with the English text as fallback
const tt = (k, fb, v) =>
  typeof window !== "undefined" && typeof window.t === "function"
    ? window.t(k, fb, v)
    : v ? String(fb).replace(/\{(\w+)\}/g, (m, x) => (v[x] != null ? String(v[x]) : m)) : fb;

function defaultWorkerFactory() {
  return new Worker(new URL("./coo-diff.worker.js", import.meta.url), { type: "module" });
}

const abortError = () => {
  const e = new Error(tt("diffCancelled", "Compare cancelled."));
  e.name = "AbortError";
  return e;
};

export function runDiff(fileA, fileB, { onProgress, signal, workerFactory } = {}) {
  if (signal?.aborted) return Promise.reject(abortError());
  const factory = workerFactory || (typeof Worker === "function" ? defaultWorkerFactory : null);
  if (!factory) return diffModelFiles(fileA, fileB, { onProgress });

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
        if (d.proto !== DIFF_WORKER_PROTO) {
          finish(reject, new Error(tt("diffWorkerProto", "Compare worker protocol {got}, expected {want}.", { got: d.proto, want: DIFF_WORKER_PROTO })));
          return;
        }
        w.postMessage({ action: "run", fileA, fileB, nameA: fileA?.name, nameB: fileB?.name });
      } else if (d.type === "progress") {
        try { onProgress?.({ phase: d.phase, fileName: d.fileName }); } catch { /* UI only */ }
      } else if (d.type === "result") {
        finish(resolve, d.report);
      } else if (d.type === "error") {
        finish(reject, new Error(d.msg || tt("diffWorkerFailed", "Compare failed.")));
      }
    };
    w.onerror = (ev) => {
      ev?.preventDefault?.();
      finish(reject, new Error(ev?.message || tt("diffWorkerCrash", "The compare stopped (out of memory?).")));
    };
  });
}

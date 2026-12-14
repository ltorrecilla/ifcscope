// coo-pyramid.worker.js: runs the Pyramid scan (coo-pyramid.js) off the
// page thread, so a large IFC never freezes the viewer.
//
// Message in:  { job, file: File|Blob, keywords: string[], farLimit: number }
// Message out: { job, ok: true, result, ms } | { job, ok: false, message }
// One job at a time per message; main.js keeps the job ids and the cache.

import { scanPyramids } from "./coo-pyramid.js";

self.onmessage = async (e) => {
  const { job, file, keywords, farLimit } = e.data || {};
  try {
    const t = performance.now();
    const text = new TextDecoder("latin1").decode(await file.arrayBuffer());
    const result = scanPyramids(text, { keywords, farLimit });
    self.postMessage({ job, ok: true, result, ms: Math.round(performance.now() - t) });
  } catch (err) {
    self.postMessage({ job, ok: false, message: String(err?.message || err) });
  }
};

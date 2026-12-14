// ============================================================
// js/webifc/prp-run.js - "Add properties" runner, main-thread side (P21)
// ------------------------------------------------------------
// Opens a writer session on the source IFC of one model (prp.worker.js),
// runs the precheck for the conflict dialog, commits the new file and
// hands it to the shared delivery (download or the model's project folder,
// ifc-extract.js deliverIfcFiles). The source file is never replaced (D69).
//
//   propertiesFileName(fileName, date) -> "<model>_props_<yyyymmdd>.ifc"
//   sourceFileOf(modelId, coo) -> File; PrpRefusal "no-model" | "no-source"
//     (.frag-only models have no IFC text to write into)
//   openPropertySession(modelId, { token, onProgress(p 0..1, phase), coo, workerFactory })
//     -> session { info, precheck(changes) -> summary, match(changes) -> results,
//                  commit({ keepExisting, date }) -> file, close() }
//     token.cancelled = true terminates the worker (PrpRefusal "cancelled").
//     commit closes the session; so does close().
//   deliverPropertiesFile(file, dest "download" | "project", progress)
//
// Reads: __cooModels.raw / list. Writes nothing in the viewer.
// ============================================================

export const PRP_RUN_BUILD = 2; // v2: session.match (Excel import, R4)
export const PRP_WORKER_PROTO = 2; // prp.worker.js PRP_WORKER_PROTO

const tt = (k, fb, v) =>
  typeof window !== "undefined" && typeof window.t === "function"
    ? window.t(k, fb, v)
    : v ? String(fb).replace(/\{(\w+)\}/g, (m, x) => (v[x] != null ? String(v[x]) : m)) : fb;

// A reason the save cannot go on; message is already translated.
export class PrpRefusal extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = "PrpRefusal";
    this.code = code;
  }
}

function dateTag(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

// D69: a new name next to the source, never the source name.
export function propertiesFileName(fileName, date = new Date()) {
  const stem = String(fileName || "").replace(/\.(ifc|frag|ifczip)$/i, "") || "model";
  return `${stem}_props_${dateTag(date)}.ifc`;
}

// The loaded IFC File of a model, or a refusal with a code.
export function sourceFileOf(modelId, coo = globalThis.window?.__cooModels) {
  const raw = coo?.raw?.(modelId);
  if (!raw) throw new PrpRefusal("no-model", tt("prpNoModel", "Pick a model first."));
  const f = raw.file;
  if (!f || !/\.ifc$/i.test(String(f.name || ""))) {
    const model = coo.list?.().find((m) => m.id === modelId)?.fileName || f?.name || String(modelId);
    throw new PrpRefusal("no-source", tt("prpNoSource", "{model} has no IFC file in this session. Load the IFC file to add properties.", { model }));
  }
  return f;
}

function defaultWorkerFactory() {
  return new Worker(new URL("./prp.worker.js", import.meta.url), { type: "module" });
}

// Request / response client for one writer worker. call() rejects when the
// token is cancelled or the worker dies; terminate() frees the worker once.
function createWorkerClient(token, factory, onProgress) {
  const w = factory();
  const pending = new Map();
  let seq = 0, dead = null, gone = false;
  let readyOk, readyFail;
  const ready = new Promise((res, rej) => { readyOk = res; readyFail = rej; });
  ready.catch(() => { /* reported through call() */ });
  // Stop for good: open calls reject, the worker is terminated once.
  const failAll = (err) => {
    dead = dead || err;
    for (const p of pending.values()) p.reject(dead);
    pending.clear();
    readyFail(dead);
    clearInterval(poll);
    if (gone) return;
    gone = true;
    try { w.terminate(); } catch { /* already gone */ }
  };
  const terminate = () => failAll(new PrpRefusal("closed", tt("prpClosed", "This save was closed. Start it again.")));
  const poll = setInterval(() => {
    if (token.cancelled) failAll(new PrpRefusal("cancelled", tt("prpCancelled", "Cancelled.")));
  }, 100);
  w.onmessage = (e) => {
    const d = e.data || {};
    if (d.type === "ready") {
      if (d.proto !== PRP_WORKER_PROTO) {
        failAll(new Error(tt("prpWorkerProto", "Property writer protocol {got}, expected {want}.", { got: d.proto, want: PRP_WORKER_PROTO })));
      } else readyOk();
      return;
    }
    if (d.type === "progress") { try { onProgress?.(d.p, d.phase); } catch { /* UI only */ } return; }
    const p = pending.get(d.reqId);
    if (!p) return;
    pending.delete(d.reqId);
    if (d.type === "error") p.reject(new Error(d.msg || "Property writer failed.")); else p.resolve(d);
  };
  w.onerror = (ev) => {
    ev?.preventDefault?.();
    failAll(new Error(ev?.message || tt("prpWorkerCrash", "The property writer stopped (out of memory?).")));
  };
  // A cancel wins over a result that arrives before the next poll.
  const checkCancel = () => {
    if (token.cancelled) failAll(new PrpRefusal("cancelled", tt("prpCancelled", "Cancelled.")));
    if (dead) throw dead;
  };
  const call = async (action, payload = {}) => {
    await ready;
    checkCancel();
    const reqId = ++seq;
    const result = await new Promise((resolve, reject) => {
      pending.set(reqId, { resolve, reject });
      w.postMessage({ action, reqId, ...payload });
    });
    checkCancel();
    return result;
  };
  return { call, terminate };
}

// Writer session on the source IFC of one model (see header).
export async function openPropertySession(modelId, hooks = {}) {
  const coo = hooks.coo || globalThis.window?.__cooModels;
  const file = sourceFileOf(modelId, coo);
  const token = hooks.token || { cancelled: false };
  const client = createWorkerClient(token, hooks.workerFactory || defaultWorkerFactory, hooks.onProgress);
  let info;
  try {
    const r = await client.call("load", { file, fileName: file.name });
    info = { schema: r.schema, maxId: r.maxId, entityCount: r.entityCount, sizeBytes: r.sizeBytes };
  } catch (err) {
    client.terminate();
    throw err;
  }
  let summary = null;
  const session = {
    modelId, file, info, closed: false,
    async precheck(changes) {
      guard();
      summary = (await client.call("precheck", { changes })).summary;
      return summary;
    },
    // Excel import report: one result per change (prp-write-core matchChanges).
    async match(changes) {
      guard();
      return (await client.call("match", { changes })).results;
    },
    // keepExisting: false (overwrite, D71 default), true, or [existing.key]
    async commit({ keepExisting = false, date = new Date() } = {}) {
      guard();
      const r = await client.call("commit", { keepExisting });
      session.close();
      const stats = { ...r.stats, bytes: r.bytes };
      return {
        modelId, source: file, name: propertiesFileName(file.name, date),
        bytes: new Blob(r.parts, { type: "application/x-step" }), stats,
        options: { properties: true },
        // project log entry (ifc-extract.js saveToProject adds source path + fingerprint)
        event: { type: "model.properties", payload: {
          written: stats.written, overwritten: stats.overwritten, appended: stats.appended,
          newSets: stats.newSets, splitSets: stats.splitSets, kept: stats.kept, typeChanges: stats.typeChanges,
          bySource: summary?.bySource || {} } },
      };
    },
    close() {
      if (session.closed) return;
      session.closed = true;
      client.terminate();
    },
  };
  function guard() {
    if (session.closed) throw new PrpRefusal("closed", tt("prpClosed", "This save was closed. Start it again."));
  }
  return session;
}

// Download, or save next to the source model in the project folder (with
// a download fallback); same delivery as the IFC export.
export async function deliverPropertiesFile(file, dest, progress = () => {}) {
  const { deliverIfcFiles } = await import("./ifc-extract.js");
  return deliverIfcFiles([file], { ifcDest: dest }, progress);
}

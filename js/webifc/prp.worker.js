// ============================================================
// js/webifc/prp.worker.js - "Add properties" writer worker (P21)
// ------------------------------------------------------------
// One session per worker: the source IFC text of one model, its index and
// the last precheck plan. The page terminates the worker to cancel; a
// commit or "close" also drops the session (memory on big models).
//
// in : { action, reqId, ... }, answered in order of arrival
//   load     { file: File|Blob, fileName }
//            -> { schema, maxId, entityCount, sizeBytes }
//   precheck { changes: [{ guid, expressId, pset, name, value, type?, source? }] }
//            -> { summary } (prp-write-core planSummary)
//   match    { changes } -> { results: [{ status, elementId?, ifcClass?, reason? }] }
//            (Excel import report, R4; the session and its plan stay)
//   commit   { keepExisting: true | false | [item key] }
//            -> { parts: [ArrayBuffer] (transferred), bytes, stats }
//   close    -> { ok }
// out: { type:"ready", proto }
//      { type:"progress", reqId, p (0..1), phase: read|index|check|write }
//      { type:"result", reqId, ... } | { type:"error", reqId, msg }
// ============================================================

import { streamStepFile, getSchema } from "./ifc-merge-step-reader.js";
import { indexModel, matchChanges, planChanges, planSummary, writeChanges, iterOutput } from "./prp-write-core.js";
import { PRP_RULES } from "./prp-rules.js";

export const PRP_WORKER_PROTO = 2; // v2: match action (R4)

let session = null;

const progress = (reqId, p, phase) => self.postMessage({ type: "progress", reqId, p, phase });
const fmtMB = (bytes) => (bytes / 1048576).toFixed(2) + " MB";

async function load(d) {
  session = null;
  const fileName = d.fileName || d.file?.name || "model.ifc";
  progress(d.reqId, 0, "read");
  const m = await streamStepFile(d.file, {
    collectEntities: true, name: fileName,
    onProgress: (done, total) => progress(d.reqId, total ? done / total : 0, "read"),
  });
  progress(d.reqId, 0, "index");
  const index = indexModel(m.entities, m.maxId);
  progress(d.reqId, 1, "index");
  session = { model: m, index, fileName, size: d.file.size, plan: null };
  return { schema: getSchema(m.header), maxId: m.maxId, entityCount: m.entities.length, sizeBytes: d.file.size };
}

function needSession() {
  if (!session) throw new Error("Load an IFC model first.");
  return session;
}

async function precheck(d) {
  const s = needSession();
  progress(d.reqId, 0, "check");
  s.plan = planChanges(s.index, d.changes || [], PRP_RULES);
  progress(d.reqId, 1, "check");
  return { summary: planSummary(s.plan) };
}

async function match(d) {
  const s = needSession();
  progress(d.reqId, 0, "check");
  const results = matchChanges(s.index, d.changes || [], PRP_RULES);
  progress(d.reqId, 1, "check");
  return { results };
}

async function commit(d) {
  const s = needSession();
  if (!s.plan) throw new Error("Run the check first.");
  const keep = d.keepExisting === true ? true : Array.isArray(d.keepExisting) ? new Set(d.keepExisting) : false;
  progress(d.reqId, 0, "write");
  const written = writeChanges(s.index, s.plan, { keepExisting: keep });
  const banner = { actionLabel: "Properties added", moduleName: "IFCScope Add properties", lines: [
    `Date: ${new Date().toISOString().slice(0, 19).replace("T", " ")} UTC`,
    `Source file: ${s.fileName} (${fmtMB(s.size)})`] };
  const encoder = new TextEncoder();
  const parts = [];
  let bytes = 0;
  const total = s.model.entities.length || 1;
  let done = 0;
  for (const chunk of iterOutput(s.model, written, banner)) {
    const buf = encoder.encode(chunk).buffer;
    parts.push(buf);
    bytes += buf.byteLength;
    done += 50000;
    progress(d.reqId, Math.min(0.99, done / total), "write");
  }
  session = null; // the file is written; free the source text
  progress(d.reqId, 1, "write");
  return { parts, bytes, stats: written.stats };
}

async function close() {
  session = null;
  return { ok: true };
}

const ACTIONS = { load, precheck, match, commit, close };

// One request at a time, so a new load cannot race a running commit.
let requests = Promise.resolve();
self.onmessage = ({ data }) => {
  requests = requests.then(async () => {
    try {
      const action = ACTIONS[data?.action];
      if (!action) throw new Error("Unsupported property action: " + data?.action);
      const result = await action(data);
      self.postMessage({ type: "result", reqId: data.reqId, ...result }, result.parts || []);
    } catch (error) {
      self.postMessage({ type: "error", reqId: data?.reqId, msg: String(error?.message || error) });
    }
  });
  return requests;
};

self.postMessage({ type: "ready", proto: PRP_WORKER_PROTO });

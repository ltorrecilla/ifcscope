// ============================================================
// js/webifc/ifc-merge-run.js - one merged IFC of several models (P19)
// ------------------------------------------------------------
// Main-thread runner for the 3D Export IFC tab, "One merged file".
// Per model, strictly one after the other (memory, D59):
//   extract the subset (ifc-extract.worker.js) with the viewer pose written
//   into its placements (ifc-pose-place.js) -> hand the bytes to the merge
//   worker (ifc-merge.worker.js, copy of the Merger worker, protocol 13):
//   first model = master, the others childLoad / childGraft / graft.
// Then finalize (optional Optimize preset, D60) and deliver like the
// per-model export (download or the parent's project folder).
//
// Pure parts (parent choice, refusals, Merger options, file name) live in
// ifc-merge-plan.js.
//   runMergedIfcExport(cfg, { onProgress(pct, text), token })
//     -> { files, stats }; cfg as runIfcExport plus ifcOptimize
//        ("none" | "low" | "medium" | "high")
// Reads: __cooModels (list, raw), __cooPose.frame. Writes nothing in the
// viewer. Cancel: token.cancelled = true aborts and terminates the workers.
// ============================================================

import { resolveScope } from "./exp-collect.js";
import { extractInWorker, deliverIfcFiles, runIfcExport } from "./ifc-extract.js";
import { planMerge, mergeExportName, mergeOptions, poseScaleOf, tt, skippedNames, skippedNote } from "./ifc-merge-plan.js";

export const IFC_MERGE_RUN_BUILD = 1;
export const MERGE_WORKER_PROTO = 13; // ifc-merge.worker.js WORKER_PROTO

// Request / response client for one merge worker. Log lines go to onLog.
// call() rejects when the token is cancelled; terminate() frees the worker.
function createMergeWorker(token, onLog) {
  const w = new Worker(new URL("./ifc-merge.worker.js", import.meta.url), { type: "module" });
  const pending = new Map();
  let seq = 0, dead = null;
  let readyOk, readyFail;
  const ready = new Promise((res, rej) => { readyOk = res; readyFail = rej; });
  const failAll = (err) => {
    dead = dead || err;
    for (const p of pending.values()) p.reject(err);
    pending.clear();
    readyFail(err);
  };
  const poll = setInterval(() => { if (token.cancelled) failAll(new Error(tt("expCancelled", "Export cancelled."))); }, 100);
  w.onmessage = (e) => {
    const d = e.data || {};
    if (d.type === "ready") {
      if (d.proto !== MERGE_WORKER_PROTO) failAll(new Error(`Merge worker protocol ${d.proto}, expected ${MERGE_WORKER_PROTO}.`));
      else readyOk();
      return;
    }
    if (d.type === "log") { onLog?.(d.msg, !!d.warn); return; }
    const p = pending.get(d.reqId);
    if (!p) return;
    pending.delete(d.reqId);
    if (d.type === "error") p.reject(new Error(d.msg || "IFC merge failed")); else p.resolve(d);
  };
  w.onerror = (ev) => {
    ev.preventDefault?.();
    failAll(new Error(ev?.message || "IFC merge worker crashed (out of memory?)"));
  };
  return {
    async call(action, payload) {
      await ready;
      if (dead) throw dead;
      return new Promise((resolve, reject) => {
        const reqId = ++seq;
        pending.set(reqId, { resolve, reject });
        w.postMessage({ action, reqId, ...payload });
      });
    },
    // frees the coordinator's scratch storage (OPFS) even after a cancel;
    // waits at most 2 s, then the caller terminates the worker anyway
    abort() {
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, 2000);
        pending.set(-1, { resolve: () => { clearTimeout(timer); resolve(); }, reject: () => { clearTimeout(timer); resolve(); } });
        try { w.postMessage({ action: "abort", reqId: -1 }); } catch { clearTimeout(timer); resolve(); }
      });
    },
    terminate() { clearInterval(poll); try { w.terminate(); } catch { /* gone */ } },
  };
}

// The Merger's threshold for disk-backed scratch storage (OPFS).
function scratchThreshold() {
  const gb = Math.min(8, Math.max(1, (typeof navigator !== "undefined" && navigator.deviceMemory) || 8));
  return Math.round(gb * 20) * 1048576;
}

export async function runMergedIfcExport(cfg, hooks = {}) {
  const token = hooks.token || { cancelled: false };
  const progress = (pct, text) => hooks.onProgress?.(Math.max(0, Math.min(100, pct)), text);
  const t0 = performance.now();
  const coo = window.__cooModels;
  const listed = new Map((coo?.list?.() || []).map((m) => [m.id, m]));
  const activeId = [...listed.values()].find((m) => m.active)?.id;

  progress(0, tt("expResolving", "Resolving scope…"));
  const scoped = await resolveScope(cfg);
  const resolved = scoped.filter((r) => r.localIds.length);
  // chosen models with nothing to export are named in the result (D66)
  const skipped = skippedNames(scoped);
  if (!resolved.length) throw new Error(tt("expNothingMatches", "Nothing matches this scope."));
  // only one model has elements in this scope: a plain export of it
  if (resolved.length === 1) return runIfcExport({ ...cfg, modelIds: [resolved[0].modelId], skippedNames: skipped }, hooks);
  const jobs = resolved.map((r) => ({
    ...r,
    schema: listed.get(r.modelId)?.schema || "",
    pose: window.__cooPose?.frame?.(r.modelId)?.pose || null,
    frame: window.__cooPose?.frame?.(r.modelId) || null,
    source: coo?.raw?.(r.modelId)?.file || null,
  }));
  for (const j of jobs) {
    if (!j.source || !/\.ifc$/i.test(j.source.name || "")) throw new Error(tt("expNoIfcSource", "No IFC source for {list} (loaded from .frag).", { list: j.fileName }));
  }
  const { parent, order } = planMerge(jobs, activeId);

  const options = {
    props: cfg.ifcProps !== false,
    materials: cfg.ifcMaterials !== false,
    types: cfg.ifcTypes !== false,
    hosts: !!cfg.ifcHosts,
    keepGuids: cfg.ifcKeepGuids !== false,
  };
  const level = ["low", "medium", "high"].includes(cfg.ifcOptimize) ? cfg.ifcOptimize : "none";
  const mo = mergeOptions(level);
  const useScratchDisk = order.reduce((n, j) => n + (j.source.size || 0), 0) >= scratchThreshold();
  const log = (msg, warn) => (warn ? console.warn : console.info)("[ifc-merge] " + msg);
  const n = order.length;
  const name = mergeExportName(parent.source.name);
  const perModel = [];
  const workers = [];
  let master = null, maxId = 0, merged = null;
  try {
    const coord = createMergeWorker(token, log);
    workers.push(coord);
    for (let i = 0; i < n; i++) {
      if (token.cancelled) throw new Error(tt("expCancelled", "Export cancelled."));
      const job = order[i];
      const span = 85 / n, base = i * span;
      progress(base, tt("expMergeReading", "Reading {file} ({i}/{n})…", { file: job.source.name, i: i + 1, n }));
      let bytes;
      try { bytes = await job.source.arrayBuffer(); }
      catch { throw new Error(tt("expSourceGone", "{file}: the source file can no longer be read (moved or changed on disk?). Reload the model.", { file: job.source.name })); }
      let guids = null;
      try { guids = await job.model.getGuidsByLocalIds(job.localIds); } catch { guids = null; }
      const res = await extractInWorker(bytes, job.localIds, { ...options, guids, outName: name, poseFrame: job.frame }, {
        token,
        onProgress: (p, phase) => progress(base + p * span * 0.6, `${phase} ${i + 1}/${n} · ${Math.round(p * 100)}%`),
      });
      bytes = null;
      const blob = new Blob([res.bytes]);
      perModel.push({ fileName: job.fileName, elements: res.stats.selected, byClass: res.stats.byClass, pose: res.stats.pose || null, scale: poseScaleOf(job), dangling: res.stats.dangling || 0 });
      progress(base + span * 0.7, tt("expMergeAdding", "Merging {file} ({i}/{n})…", { file: job.fileName, i: i + 1, n }));
      if (i === 0) {
        master = await coord.call("master", { file: blob, fileName: job.source.name, options: { ...mo.master, useScratchDisk } });
        maxId = master.maxId;
        continue;
      }
      const child = createMergeWorker(token, log);
      workers.push(child);
      try {
        const loaded = await child.call("childLoad", { file: blob, fileName: job.source.name, schema1: master.schema, options: mo.child });
        const offset = maxId + 10000;
        maxId = offset + loaded.maxId;
        const r = await child.call("childGraft", { offset, units1: master.units, pTrees: master.pTrees, options: { ...mo.child, extraScale: poseScaleOf(job) } });
        perModel[i].unitScale = r.scaleFactor;
        await coord.call("graft", { blob: r.blob, fileName: r.fileName, fileSize: blob.size, contextIds: r.contextIds || [] });
      } finally {
        child.terminate();
      }
    }
    progress(88, level === "none" ? tt("expMergeFinishing", "Writing the merged file…") : tt("expMergeOptimizing", "Optimizing and writing the merged file…"));
    const fin = await coord.call("finalize", { options: { ...mo.finalize, useScratchDisk } });
    merged = new Uint8Array(await fin.blob.arrayBuffer());
  } catch (err) {
    if (master) await workers[0]?.abort();
    throw err;
  } finally {
    for (const w of workers) w.terminate();
  }

  // one file, delivered like the per-model export (parent's folder)
  const byClass = {};
  for (const m of perModel) for (const [k, v] of Object.entries(m.byClass || {})) byClass[k] = (byClass[k] || 0) + v;
  const elements = perModel.reduce((a, m) => a + (m.elements || 0), 0);
  const file = {
    name, bytes: merged, source: parent.source, options: { ...options, merged: true, optimize: level }, modelId: parent.modelId,
    stats: { selected: elements, byClass, bytesOut: merged.length, missing: 0, dangling: perModel.reduce((a, m) => a + m.dangling, 0) },
    sources: order.map((j) => j.source.name),
  };
  const { saved, fallback, toProject } = await deliverIfcFiles([file], cfg, progress);
  const stats = {
    files: [file.rel || file.name], saved, downloaded: toProject ? fallback.length : 1,
    elements, bytes: merged.length, parent: parent.fileName, perModel, optimize: level,
    skipped,
    ms: Math.round(performance.now() - t0),
  };
  const where = saved.length ? " · " + tt("expSavedToProject", "saved to project") : "";
  progress(100, tt("expMergeDone", "Done · {m} models in one file · {e} elements · {mb} MB", { m: n, e: elements.toLocaleString(), mb: (merged.length / 1048576).toFixed(1) }) + where + skippedNote(skipped));
  console.info("[ifc-merge] export done", stats);
  return { files: [file], stats };
}

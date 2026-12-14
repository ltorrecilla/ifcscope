// ============================================================
// cls-zone-share.js - clash zones: state owner and project sharing
// ------------------------------------------------------------
// Owns the zone list of the open project (zones plan S2,
// .claude/cls-zones-plan.md). Zones are PROJECT-wide, not per
// federation, so they do not live in the clash store record (one record
// per federation).
//
// Sources, by mode:
//   project  log events clash.zone / clash.zone.delete, reduced by
//            liteaeco-ltc.js reduceZones (ctx.zones on open, re-read on
//            focus). Only admins write: edit -> pending -> 2 s quiet (or
//            Ctrl+S) -> one append batch, like cls-decisions.js.
//   pack     manifest copy (ctx.zones), read-only.
//   local    no project (scratch): this browser only (localStorage, per
//            project session key).
// Tablet mode: read-only everywhere (handles need a mouse).
//
// Concurrent admins: a pending edit that another admin overtook (shared
// rev past the edit's base rev) is dropped on refresh; their version is
// shown and a toast says so (settlePendingZones).
//
// Out: "cls-zones-changed" { zones, mode, edit: {ok, reason} } on window
// after every change. Feature modules use the returned api; main.js
// draws from the event (S3).
// ============================================================

import {
  cleanZone, cleanZoneList, newZoneId, paletteColor, zoneEvents,
  applyPendingZones, settlePendingZones, ZONE_MAX,
} from "./cls-zones.js";

export const CLS_ZONE_SHARE_BUILD = 1; // v1: first version (zones plan S2)
export const FLUSH_MS = 2000;
export const REFRESH_MS = 10000;
const DIRTY_REASON = "clash-zones";
const LOCAL_PREFIX = "liteaeco.cls.zones:";

/**
 * opts (injectable for the node harness):
 *   { win, doc, storage, t(key, fallback, vars), log(text, cls),
 *     toast(msg, kind), isTablet(), setTimeout, clearTimeout, now, rand }
 */
export function initClsZoneShare(opts = {}) {
  const win = opts.win || window;
  const doc = opts.doc || (win && win.document);
  const storage = opts.storage !== undefined ? opts.storage : (win && win.localStorage) || null;
  const t = opts.t || ((k, f, v) => String(f).replace(/\{(\w+)\}/g, (m, x) => (v && v[x] != null ? String(v[x]) : m)));
  const log = opts.log || (() => { });
  const toast = opts.toast || ((m, k) => { const c = ctxOf(); if (c && typeof c.toast === "function") c.toast(m, k); });
  const isTablet = opts.isTablet || (() => !!(doc && doc.documentElement && doc.documentElement.classList.contains("viewer-tablet")));
  const setT = opts.setTimeout || ((f, ms) => setTimeout(f, ms));
  const clearT = opts.clearTimeout || ((h) => clearTimeout(h));
  const now = opts.now || (() => Date.now());
  const rand = opts.rand || Math.random;

  const ctxOf = () => win.__cdeCtx || null;
  const ltcOf = () => (win.liteAECO && win.liteAECO.ltc) || null;
  const dirty = (on) => {
    const d = win.__appDirty;
    if (d) d[on ? "set" : "clear"](DIRTY_REASON);
  };

  let remote = [];          // shared (or local) list, cleaned
  let pending = new Map();  // id -> { id, zone | deleted, baseRev }
  let loadedKey = null;
  let timer = null;
  let flushing = null;
  let lastRefresh = 0;

  function mode() {
    const c = ctxOf();
    if (!c) return "local";
    return c.pack ? "pack" : "project";
  }
  function localKey() {
    const k = (win.__cooProject && typeof win.__cooProject.sessionKey === "function" && win.__cooProject.sessionKey()) || "default";
    return LOCAL_PREFIX + k;
  }
  function scopeKey() {
    const c = ctxOf();
    return c ? "ctx:" + (c.guid || "") : "local:" + localKey();
  }

  /** May this browser change zones now? { ok, reason, text } */
  function canEdit() {
    if (isTablet()) return { ok: false, reason: "tablet", text: t("clsZonesTabletReadOnly", "Zones can be edited on desktop only.") };
    const m = mode();
    if (m === "local") return { ok: true, reason: "local", text: t("clsZonesLocalOnly", "Zones are saved in this browser only. Open a project to share them.") };
    if (m === "pack") return { ok: false, reason: "pack", text: t("clsZonesPackReadOnly", "Zones come from the coordination pack and cannot be changed here.") };
    const c = ctxOf();
    if (c.readOnly || !c.isAdmin) return { ok: false, reason: "admin", text: t("clsZonesAdminOnly", "Zones are shared with the project. Only project admins can change them.") };
    return { ok: true, reason: "admin", text: "" };
  }

  function list() {
    return cleanZoneList(applyPendingZones(remote, pending));
  }
  function get(id) {
    return list().find((z) => z.id === id) || null;
  }
  function emit() {
    win.dispatchEvent(new win.CustomEvent("cls-zones-changed", { detail: { zones: list(), mode: mode(), edit: canEdit() } }));
  }

  // ---- loading ----
  function readLocal() {
    try {
      const raw = storage && storage.getItem(localKey());
      return raw ? cleanZoneList(JSON.parse(raw)) : [];
    } catch (e) {
      console.warn("[cls-zones] local zones unreadable", e);
      return [];
    }
  }
  function writeLocal() {
    try {
      if (storage) storage.setItem(localKey(), JSON.stringify(remote));
    } catch (e) {
      log("[zones] not saved in this browser: " + (e && e.message ? e.message : e), "text-red-600");
    }
  }
  // the open project / pack / scratch session: adopt its zones once
  function load(force = false) {
    const key = scopeKey();
    if (!force && key === loadedKey) return false;
    if (loadedKey !== null && pending.size) {
      log("[zones] " + pending.size + " unsaved zone change(s) dropped: the project changed.", "text-amber-600");
    }
    loadedKey = key;
    pending = new Map();
    if (timer) { clearT(timer); timer = null; }
    dirty(false);
    const c = ctxOf();
    remote = c ? cleanZoneList(Array.isArray(c.zones) ? c.zones : []) : readLocal();
    lastRefresh = now();
    emit();
    return true;
  }

  // ---- editing ----
  // Returns the saved zone, or null (not allowed / invalid).
  function save(zone) {
    if (!canEdit().ok) return null;
    const current = get(zone && zone.id);
    const p = pending.get(zone && zone.id);
    const baseRev = p ? p.baseRev : (current ? current.rev || 0 : 0);
    if (!current && list().length >= ZONE_MAX) return null;
    const draft = { ...current, ...zone, rev: (current ? current.rev || 0 : 0) + 1 };
    delete draft.by; // the log entry names the editor; a stale name would mislead
    delete draft.at;
    const z = cleanZone(draft, list().length);
    if (!z) return null;
    if (mode() === "local") {
      const i = remote.findIndex((x) => x.id === z.id);
      if (i >= 0) remote[i] = z; else remote.push(z);
      writeLocal();
    } else {
      pending.set(z.id, { id: z.id, zone: z, baseRev });
      dirty(true);
      schedule();
    }
    emit();
    return z;
  }
  /** New zone from geometry { center, halfSizes, rot }; name and colour default. */
  function create(geometry, { name = "", color = "" } = {}) {
    const n = list().length;
    return save({
      ...geometry,
      id: newZoneId(rand),
      name: name || t("clsZoneDefaultName", "Zone {n}", { n: n + 1 }),
      color: color || paletteColor(n),
      rev: 0,
    });
  }
  function duplicate(id) {
    const src = get(id);
    if (!src) return null;
    return create(
      { center: src.center, halfSizes: src.halfSizes, rot: src.rot },
      { name: t("clsZoneDuplicateName", "{name} copy", { name: src.name }) },
    );
  }
  function remove(id) {
    if (!canEdit().ok) return false;
    const current = get(id);
    if (!current) return false;
    if (mode() === "local") {
      remote = remote.filter((z) => z.id !== id);
      writeLocal();
    } else if (!remote.some((z) => z.id === id)) {
      pending.delete(id); // never published: nothing to delete in the log
      if (!pending.size) dirty(false);
    } else {
      const p = pending.get(id);
      pending.set(id, { id, deleted: true, name: current.name, baseRev: p ? p.baseRev : current.rev || 0 });
      dirty(true);
      schedule();
    }
    emit();
    return true;
  }

  // ---- publishing (project mode, admins) ----
  function schedule() {
    if (timer) clearT(timer);
    timer = setT(() => { timer = null; flush(); }, FLUSH_MS);
  }
  async function flush() {
    if (flushing) return flushing;
    const c = ctxOf();
    if (!c || mode() !== "project" || typeof c.appendEvents !== "function") return 0;
    if (timer) { clearT(timer); timer = null; }
    if (!pending.size) { dirty(false); return 0; }
    if (c.readOnly || !c.isAdmin) {
      // admin rights gone meanwhile: the edits are not shared. A tablet
      // switch alone keeps them (they were made with rights).
      pending = new Map();
      dirty(false);
      emit();
      return 0;
    }
    const batch = pending;
    pending = new Map();
    flushing = (async () => {
      try {
        const events = zoneEvents([...batch.values()].map((p) => (p.deleted ? { deleteId: p.id } : { zone: p.zone })));
        await c.appendEvents(events);
        // the shared list now holds them, in place (log order = first save)
        const at = new Date(now()).toISOString();
        for (const p of batch.values()) {
          const i = remote.findIndex((z) => z.id === p.id);
          if (p.deleted) { if (i >= 0) remote.splice(i, 1); continue; }
          const z = { ...p.zone, by: c.author || "", at };
          if (i >= 0) remote[i] = z; else remote.push(z);
        }
        toast(t("clsZonesSaved", "{n} zone change(s) saved", { n: events.length }), "info");
        return events.length;
      } catch (err) {
        // put them back under any edit made since (newer edits win)
        for (const [id, p] of batch) if (!pending.has(id)) pending.set(id, p);
        log(t("clsZonesSaveFailed", "Zones not saved: {msg}. Retrying on the next change or Ctrl+S.", { msg: (err && err.message) || err }), "text-red-600");
        return 0;
      } finally {
        flushing = null;
        dirty(pending.size > 0);
        emit();
      }
    })();
    const n = await flushing;
    if (n && pending.size && !timer) schedule();
    return n;
  }

  // ---- refresh (project mode): other admins may have changed zones ----
  async function refresh(force = false) {
    const c = ctxOf();
    const cde = win.liteAECO && win.liteAECO.cde;
    const L = ltcOf();
    if (!c || mode() !== "project" || !cde || typeof cde.readLog !== "function") return false;
    if (!L || typeof L.reduceZones !== "function") return false; // stale cached liteaeco-ltc.js
    const tm = now();
    if (!force && tm - lastRefresh < REFRESH_MS) return false;
    lastRefresh = tm;
    let events;
    try { events = (await cde.readLog(c.handle)).events || []; }
    catch (err) { console.warn("[cls-zones] refresh failed", err); return false; }
    if (scopeKey() !== loadedKey) return false; // the project changed meanwhile
    remote = cleanZoneList(L.reduceZones(events));
    c.zones = remote;
    const { kept, conflicts } = settlePendingZones(remote, pending);
    pending = kept;
    dirty(pending.size > 0);
    for (const x of conflicts) {
      toast(t("clsZoneConflict", "{who} changed \"{name}\" meanwhile. Their version is shown.", { who: x.by || "?", name: x.name }), "warn");
    }
    emit();
    return true;
  }

  win.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || String(e.key).toLowerCase() !== "s") return;
    if (mode() !== "project") return;
    flush();
  });
  win.addEventListener("focus", () => { refresh().catch(() => { }); });
  if (doc && doc.addEventListener) {
    doc.addEventListener("visibilitychange", () => {
      if (doc.visibilityState === "hidden") flush();
      else refresh().catch(() => { });
    });
  }
  // the panel can open before the project handoff finished
  win.addEventListener("coo-models-changed", () => { load(); });
  win.addEventListener("coo-project-changed", () => { load(); });
  load(true);

  return {
    list, get, mode, canEdit, create, save, duplicate, remove,
    flush, refresh, reload: () => load(true),
    pendingCount: () => pending.size,
  };
}

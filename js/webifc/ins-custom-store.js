// ============================================================
// ins-custom-store.js: Model Insights Custom view setups (P20 C3)
// ------------------------------------------------------------
// Saved setups (D51), by mode:
//   project  log events insights.setup / insights.setup.delete, reduced
//            by liteaeco-ltc.js reduceInsightSetups (ctx.insightSetups on
//            open, re-read on focus). Members with write access save; a
//            save is one append, written at once (no pending queue).
//   pack     manifest copy (ctx.insightSetups), read-only.
//   local    no project: this browser only (localStorage, per project
//            session key).
// Tablet mode: setups can be used, not changed (D52).
//
// Out: "ins-setups-changed" { setups, mode, edit } on window after every
// change.
// ============================================================

import { cleanSetup } from "./ins-custom.js";

export const INS_CUSTOM_STORE_BUILD = 1; // v1: first version (P20 C3)
export const SETUP_EVENT = "insights.setup";
export const SETUP_DELETE_EVENT = "insights.setup.delete";
export const REFRESH_MS = 10000;
const LOCAL_PREFIX = "liteaeco.ins.setups:";

/**
 * opts (injectable for the node harness):
 *   { win, doc, storage, t(key, fallback, vars), isTablet(), now, rand }
 */
export function initInsCustomStore(opts = {}) {
  const win = opts.win || window;
  const doc = opts.doc !== undefined ? opts.doc : (win && win.document);
  const storage = opts.storage !== undefined ? opts.storage : (win && win.localStorage) || null;
  const t = opts.t || ((k, f, v) => String(f).replace(/\{(\w+)\}/g, (m, x) => (v && v[x] != null ? String(v[x]) : m)));
  const isTablet = opts.isTablet || (() => !!(doc && doc.documentElement && doc.documentElement.classList.contains("viewer-tablet")));
  const now = opts.now || (() => Date.now());
  const rand = opts.rand || Math.random;

  const ctxOf = () => win.__cdeCtx || null;
  const ltcOf = () => (win.liteAECO && win.liteAECO.ltc) || null;

  let setups = [];
  let loadedKey = null;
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
  const keep = (list) => (Array.isArray(list) ? list : [])
    .map((s) => { const c = cleanSetup(s); return c && c.id ? Object.assign(c, s.by ? { by: s.by } : {}, s.at ? { at: s.at } : {}) : null; })
    .filter(Boolean);

  /** May this browser save setups now? { ok, reason, text } */
  function canEdit() {
    if (isTablet()) return { ok: false, reason: "tablet", text: t("insSetupTablet", "Setups can be changed on desktop only.") };
    const m = mode();
    if (m === "local") return { ok: true, reason: "local", text: t("insSetupLocal", "Setups are saved in this browser only. Open a project to share them.") };
    if (m === "pack") return { ok: false, reason: "pack", text: t("insSetupPack", "Setups come from the coordination pack and cannot be changed here.") };
    if (ctxOf().readOnly) return { ok: false, reason: "readonly", text: t("insSetupReadOnly", "You can use the project's setups but not change them.") };
    return { ok: true, reason: "project", text: "" };
  }

  const list = () => setups.slice();
  function emit() {
    if (typeof win.CustomEvent !== "function") return;
    win.dispatchEvent(new win.CustomEvent("ins-setups-changed", { detail: { setups: list(), mode: mode(), edit: canEdit() } }));
  }

  function readLocal() {
    try {
      const raw = storage && storage.getItem(localKey());
      return raw ? keep(JSON.parse(raw)) : [];
    } catch (e) {
      console.warn("[ins-setups] local setups unreadable", e);
      return [];
    }
  }
  function writeLocal() {
    if (!storage) return;
    storage.setItem(localKey(), JSON.stringify(setups));
  }
  /** The open project / pack / scratch session: adopt its setups once. */
  function load(force = false) {
    const key = scopeKey();
    if (!force && key === loadedKey) return false;
    loadedKey = key;
    const c = ctxOf();
    setups = c ? keep(c.insightSetups) : readLocal();
    emit();
    return true;
  }

  const newId = () => "s" + now().toString(36) + Math.floor(rand() * 1e8).toString(36);
  const fail = (reason, text) => ({ ok: false, reason, text });

  /** Save one setup (new or by id). -> { ok, setup } | { ok: false, reason, text } */
  async function save(setup) {
    load();
    const edit = canEdit();
    if (!edit.ok) return fail(edit.reason, edit.text);
    const clean = cleanSetup(setup);
    if (!clean) return fail("invalid", t("insSetupInvalid", "Pick at least one class and a group field."));
    clean.id = clean.id || newId();
    if (mode() === "project") {
      const c = ctxOf();
      const payload = { ...clean };
      delete payload.id; // the event target is the id
      try {
        await c.appendEvents([{ type: SETUP_EVENT, target: clean.id, payload: { setup: payload } }]);
      } catch (err) {
        return fail("failed", t("insSetupSaveFailed", "Setup not saved: {msg}", { msg: (err && err.message) || err }));
      }
      Object.assign(clean, { by: c.author || "", at: new Date(now()).toISOString() });
    }
    const i = setups.findIndex((s) => s.id === clean.id);
    const prev = setups.slice();
    if (i >= 0) setups[i] = clean; else setups.push(clean);
    if (mode() === "local") {
      try { writeLocal(); } catch (err) {
        setups = prev;
        return fail("failed", t("insSetupSaveFailed", "Setup not saved: {msg}", { msg: (err && err.message) || err }));
      }
    } else ctxOf().insightSetups = setups.slice();
    emit();
    return { ok: true, setup: clean };
  }

  /** Delete one setup by id. -> { ok } | { ok: false, reason, text } */
  async function remove(id) {
    load();
    const edit = canEdit();
    if (!edit.ok) return fail(edit.reason, edit.text);
    if (!setups.some((s) => s.id === id)) return { ok: true };
    if (mode() === "project") {
      try {
        await ctxOf().appendEvents([{ type: SETUP_DELETE_EVENT, target: String(id), payload: {} }]);
      } catch (err) {
        return fail("failed", t("insSetupDeleteFailed", "Setup not deleted: {msg}", { msg: (err && err.message) || err }));
      }
    }
    setups = setups.filter((s) => s.id !== id);
    if (mode() === "local") { try { writeLocal(); } catch (err) { /* removed for this session */ } }
    else ctxOf().insightSetups = setups.slice();
    emit();
    return { ok: true };
  }

  /** Project mode: re-read the log (other members' setups). */
  async function refresh(force = false) {
    const c = ctxOf();
    const cde = win.liteAECO && win.liteAECO.cde;
    const L = ltcOf();
    if (!c || mode() !== "project" || !cde || typeof cde.readLog !== "function") return false;
    if (!L || typeof L.reduceInsightSetups !== "function") return false; // stale cached liteaeco-ltc.js
    const tm = now();
    if (!force && tm - lastRefresh < REFRESH_MS) return false;
    lastRefresh = tm;
    load();
    const key = loadedKey;
    let events;
    try { events = (await cde.readLog(c.handle)).events || []; }
    catch (err) { console.warn("[ins-setups] refresh failed", err); return false; }
    if (scopeKey() !== key) return false; // the project changed meanwhile
    setups = keep(L.reduceInsightSetups(events));
    c.insightSetups = setups.slice();
    emit();
    return true;
  }

  if (win.addEventListener) {
    win.addEventListener("focus", () => { refresh().catch(() => { }); });
    win.addEventListener("coo-models-changed", () => { load(); });
    win.addEventListener("coo-project-changed", () => { load(); });
  }
  load(true);

  return { list, mode, canEdit, save, remove, refresh, load };
}

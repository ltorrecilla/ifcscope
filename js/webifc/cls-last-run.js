// ============================================================
// cls-last-run.js — Clash detection: "Last run" record and text
// ------------------------------------------------------------
// Pure helpers (no DOM, node-testable) shared by the panel strip,
// the store, the shared snapshot and the Excel INFO sheet.
//
// A last-run record describes ONE run of the detection queue:
//   { at, ms, pairs, done, clashes, added, resolved,
//     skipped, failed, cancelled[, zones] }
//   zones = [{ id, rev, name }] when the run was limited to zones
//   (cls-zones.js zoneScopeRecord); absent for a whole-model run.
//   names = ["term", …] excluded name / type terms of the run
//   (cls-names.js); absent when none.
//   selfPairs = queued pairs of a model against itself (clash within
//   one model); absent when none.
//   at   = start time (epoch ms), ms = wall-clock duration,
//   pairs = queued pairs, done = pairs finished before a cancel.
// The store keeps it in its settings; the snapshot carries it so
// the next coordinator sees when the shared results were made.
// ============================================================

export const CLS_LAST_RUN_BUILD = 4; // v4: self pairs of the run (selfPairs, "{n} within a model" in the line); v3: excluded name terms of the run (record + "excluded names: …" in the line); v2: zones of a scoped run (record + "zones: …" in the line); v1: record, duration and date formatting, line text

// Default text resolver: English fallback with {name} placeholders.
// Callers with a page dictionary pass their own t(key, fallback, vars).
function plainText(key, fallback, vars) {
  return String(fallback).replace(/\{(\w+)\}/g, (m, x) => (vars && vars[x] != null ? String(vars[x]) : m));
}

const count = (v) => (Number.isFinite(+v) && +v > 0 ? Math.round(+v) : 0);

/* Normalize a stored or decoded record. Returns null when it carries no
 * usable start time, so callers can treat "no record" uniformly. */
export function cleanLastRun(raw) {
  if (!raw || typeof raw !== "object" || !(+raw.at > 0)) return null;
  const pairs = count(raw.pairs);
  return {
    at: +raw.at,
    ms: count(raw.ms),
    pairs,
    done: raw.done == null ? pairs : count(raw.done),
    clashes: count(raw.clashes),
    added: count(raw.added),
    resolved: count(raw.resolved),
    skipped: count(raw.skipped),
    failed: count(raw.failed),
    cancelled: !!raw.cancelled,
    ...(Array.isArray(raw.zones) && raw.zones.length ? {
      zones: raw.zones.slice(0, 100).filter((z) => z && z.id).map((z) => ({
        id: String(z.id).slice(0, 60), rev: count(z.rev), name: String(z.name || "").slice(0, 120),
      })),
    } : {}),
    ...(Array.isArray(raw.names) && raw.names.length ? {
      names: raw.names.slice(0, 200).map((x) => String(x).slice(0, 200)).filter(Boolean),
    } : {}),
    ...(count(raw.selfPairs) ? { selfPairs: count(raw.selfPairs) } : {}),
  };
}

/* The newer of two records (by start time); either may be null. */
export function newerLastRun(a, b) {
  const x = cleanLastRun(a), y = cleanLastRun(b);
  if (!x) return y;
  if (!y) return x;
  return y.at > x.at ? y : x;
}

/* Duration for people: "42.3 s" below one minute, "3 min 12 s" below
 * one hour, "1 h 05 min" above. */
export function formatRunDuration(ms) {
  const s = Math.max(0, +ms || 0) / 1000;
  if (s < 60) return s.toFixed(1) + " s";
  const whole = Math.round(s);
  if (whole < 3600) return `${Math.floor(whole / 60)} min ${whole % 60} s`;
  const min = Math.floor(whole / 60);
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min`;
}

/* Fixed date for the line and the Excel sheet: "2026.11.24 14:22",
 * local time, independent of the browser locale. */
export function formatRunDate(at) {
  const d = new Date(+at);
  if (!(+at > 0) || Number.isNaN(d.getTime())) return "";
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* The run part after the date, e.g.
 *   "12 pairs · 348 clashes (+21 new, 5 resolved) · 3 min 12 s"
 * with "· 2 skipped" / "· 1 failed" when present, and
 *   "cancelled after 4/12 pairs · …" for a cancelled run. */
export function lastRunDetail(run, t = plainText) {
  const r = cleanLastRun(run);
  if (!r) return "";
  const parts = [
    r.cancelled
      ? t("clsLastRunCancelled", "cancelled after {done}/{n} pairs", { done: r.done, n: r.pairs })
      : r.pairs === 1
        ? t("clsLastRunPair", "1 pair", { n: 1 })
        : t("clsLastRunPairs", "{n} pairs", { n: r.pairs }),
    t("clsLastRunClashes", "{c} clashes (+{added} new, {resolved} resolved)", { c: r.clashes, added: r.added, resolved: r.resolved }),
  ];
  if (r.zones && r.zones.length) parts.push(t("clsLastRunZones", "zones: {names}", { names: r.zones.map((z) => z.name || z.id).join(", ") }));
  if (r.selfPairs) parts.push(t("clsLastRunSelf", "{n} within a model", { n: r.selfPairs }));
  if (r.names && r.names.length) parts.push(t("clsLastRunNames", "excluded names: {names}", { names: r.names.join(", ") }));
  if (r.skipped) parts.push(t("clsLastRunSkipped", "{n} skipped", { n: r.skipped }));
  if (r.failed) parts.push(t("clsLastRunFailed", "{n} failed", { n: r.failed }));
  parts.push(formatRunDuration(r.ms));
  return parts.join(" · ");
}

/* Whole line: "Last run: <date> - <detail>". With no record but a known
 * date (older results: newest pair ranAt) the line is the date alone.
 * Returns "" when nothing is known. */
export function lastRunLine(run, t = plainText, fallbackAt = 0) {
  const r = cleanLastRun(run);
  const date = formatRunDate(r ? r.at : fallbackAt);
  if (!date) return "";
  const head = t("clsLastRun", "Last run:") + " " + date;
  return r ? head + " - " + lastRunDetail(r, t) : head;
}

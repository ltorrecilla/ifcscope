// ============================================================
// js/webifc/aln-review.js - Structure check: the review walk dock (P10 A8)
// ------------------------------------------------------------
// A left dock over the 3D viewer, built like the Clash review dock
// (cls-panel.js ensureClashDock: same .clash-nav-popup look, same left
// dock slot, so one dock at a time). It walks the findings the Structure
// check list shows, in the list order (D108: storey bottom up, then kind,
// then number). Per step the 3D view (aln-view.js) frames the finding:
// opening outline or element blue.
//
// Card per kind: kind, status, storey, class, element, measure, both
// GlobalIds, "assumed", linked issues. Decide: Accept (moves on), Raise
// issue (the issue form, prefilled per kind, label "Structure check",
// marker at the finding, linked with the kind (A9); the walk stays), Skip
// (moves on, no decision). Comment saved on change. Keys (cls-review.js):
// Left / Right step, A accept, I issue, S skip. "Reviewed X of Y" counts
// the findings of the check that are not Resolved (cls-review.js rule),
// whatever the list filter.
// View-only projects (clsSeeOnly): no Accept, no comment, no issue.
//
// Contract: initAlnReview(deps) -> { open(startKey?), close(), isOpen(),
// refresh() }. deps (from aln-panel.js):
//   rows()          the listed findings (store records), list order
//   set()           the structure set of the picked pair, or null
//   view()          aln-view.js controller with a view shown, or null
//                   (it turns a view on when none is)
//   bandName(key), kindLabel(kind), measure(rec), clsLabel(cls)
//   seeOnly()       view-only project
//   onDecided()     after a status or comment change
// ============================================================

import { reviewProgress, stepPos, nextOpen, reviewKeyAction, liveIssueIndex, issueKeyOf } from "./cls-review.js";
import { getClsStore } from "./cls-store.js";
import { ALN_COLORS } from "./aln-view.js";
import { issueDraft, ALN_ISSUE_LABEL } from "./aln-check.js";

export const ALN_REVIEW_BUILD = 3; // v3: window "aln-review-toggled" { open } (toolbar Clash Review state, P10 A9b); v2: issue text per kind (aln-check.js issueDraft), label "Structure check", marker at the finding (P10 A9); v1: first version (P10 A8)

function t(key, fallback, vars) {
  const d = (typeof window !== "undefined" && window.BASE_PAGE) || {};
  let v = d[key] || fallback;
  if (typeof v === "function") return v(vars);
  if (vars) v = String(v).replace(/\{(\w+)\}/g, (m, x) => (vars[x] != null ? String(vars[x]) : m));
  return v;
}
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const KIND_COLOR = {
  missing: ALN_COLORS.missing, extra: ALN_COLORS.extra,
  "opening-missing": ALN_COLORS.missing, "opening-extra": ALN_COLORS.extra, "opening-provision": ALN_COLORS.extra,
  "opening-moved": ALN_COLORS.opening, "opening-resized": ALN_COLORS.opening,
};

function ensureDock() {
  let el = document.getElementById("aln-review-dock");
  if (el) return el;
  el = document.createElement("div");
  el.id = "aln-review-dock";
  el.setAttribute("data-viewer-theme", "");
  el.setAttribute("data-viewer-data-theme", "");
  el.setAttribute("data-viewer-coordination-theme", "");
  el.className = "clash-nav-popup closed";
  el.innerHTML = `
    <div class="properties-popup-header shrink-0">
      <span class="text-sm font-bold text-slate-800" data-i18n="alnReview">${esc(t("alnReview", "Structure review"))}</span>
      <button data-close title="${esc(t("alnReviewClose", "Close the review"))}" data-i18n-title="alnReviewClose"
        class="text-slate-400 hover:text-slate-700 text-lg leading-none">&times;</button>
    </div>
    <div class="px-3 py-2 border-b border-slate-100 shrink-0 space-y-2">
      <div class="flex items-center gap-1.5">
        <button data-prev class="px-2 py-1.5 rounded border border-slate-300 text-slate-600 hover:bg-slate-50 text-sm" title="${esc(t("alnReviewPrevTip", "Previous (Left arrow)"))}" data-i18n-title="alnReviewPrevTip">&lsaquo;</button>
        <button data-next class="px-2 py-1.5 rounded border border-slate-300 text-slate-600 hover:bg-slate-50 text-sm" title="${esc(t("alnReviewNextTip", "Next (Right arrow)"))}" data-i18n-title="alnReviewNextTip">&rsaquo;</button>
        <button data-accept class="flex-1 px-2 py-1.5 rounded border border-emerald-300 text-emerald-700 font-semibold hover:bg-emerald-50 disabled:opacity-40 disabled:cursor-not-allowed text-sm" title="${esc(t("alnReviewAcceptTip", "Accept and go on (A)"))}" data-i18n-title="alnReviewAcceptTip" data-i18n="clsAccept">${esc(t("clsAccept", "Accept"))}</button>
        <button data-raise class="flex-1 px-2 py-1.5 rounded border border-blue-300 text-blue-700 font-semibold hover:bg-blue-50 disabled:opacity-40 disabled:cursor-not-allowed text-sm" title="${esc(t("alnReviewIssueTip", "Create an issue linked to this finding (I)"))}" data-i18n-title="alnReviewIssueTip" data-i18n="clsRaise">${esc(t("clsRaise", "Raise issue"))}</button>
        <button data-skip class="flex-1 px-2 py-1.5 rounded border border-slate-300 text-slate-600 hover:bg-slate-50 text-sm" title="${esc(t("alnReviewSkipTip", "Go on without a decision (S)"))}" data-i18n-title="alnReviewSkipTip" data-i18n="alnReviewSkip">${esc(t("alnReviewSkip", "Skip"))}</button>
      </div>
      <div data-label class="text-[11px] text-slate-600 font-medium text-center min-h-[16px]"></div>
      <div class="h-1.5 rounded bg-slate-100 overflow-hidden"><div data-bar class="h-full bg-emerald-500" style="width:0%"></div></div>
    </div>
    <div data-card class="flex-1 min-h-0 overflow-y-auto px-3 py-2 text-[11px] space-y-2"></div>
    <div class="px-3 py-2 border-t border-slate-100 shrink-0 space-y-1">
      <textarea data-comment rows="2" class="w-full px-2 py-1 border border-slate-200 rounded text-[11px] bg-white" placeholder="${esc(t("alnReviewComment", "Comment"))}" data-i18n-placeholder="alnReviewComment"></textarea>
      <div class="text-[10px] text-slate-400" data-i18n="alnReviewKeys">${esc(t("alnReviewKeys", "Keys: Left / Right step, A accept, I issue, S skip"))}</div>
    </div>`;
  // the 3D canvas must not see pointer events over the dock
  ["pointerdown", "pointerup", "pointermove", "wheel", "click", "dblclick", "mousedown", "mouseup", "mousemove", "contextmenu", "touchstart", "touchmove"]
    .forEach((ev) => el.addEventListener(ev, (e) => e.stopPropagation()));
  document.body.appendChild(el);
  return el;
}

export function initAlnReview(deps) {
  const dock = ensureDock();
  const $ = (s) => dock.querySelector(s);
  let rows = [];
  let pos = -1;
  let curKey = "";

  const store = () => getClsStore() || window.__clsStore || null;
  const isOpen = () => !dock.classList.contains("closed");
  const current = () => {
    const set = deps.set();
    return set && curKey ? set.clashes.get(curKey) || null : null;
  };
  const issues = () => {
    const set = deps.set();
    const ix = liveIssueIndex();
    return { set, ix, of: (r) => (set ? ix.get(issueKeyOf(set.pairKey, r.key)) || null : null) };
  };

  function reload() {
    rows = deps.rows() || [];
    pos = curKey ? rows.findIndex((r) => r.key === curKey) : -1;
  }

  function render() {
    const set = deps.set();
    const rec = current();
    const { of } = issues();
    // over the whole check, not the list: a decided finding may leave the
    // list (status filter "Open") and must still count
    const prog = reviewProgress(set ? [...set.clashes.values()] : [], of);
    $("[data-bar]").style.width = prog.total ? `${Math.round((prog.reviewed / prog.total) * 100)}%` : "0%";
    const seeOnly = deps.seeOnly();
    for (const sel of ["[data-accept]", "[data-raise]"]) $(sel).disabled = seeOnly || !rec;
    const ta = $("[data-comment]");
    ta.disabled = seeOnly || !rec;
    if (document.activeElement !== ta) ta.value = rec?.comment || "";
    const lab = $("[data-label]");
    const reviewed = t("alnReviewProgress", "Reviewed {n} of {total}", { n: prog.reviewed, total: prog.total });
    if (!set || !rows.length) {
      lab.textContent = reviewed;
      $("[data-card]").innerHTML = `<p class="text-slate-500">${esc(t("alnReviewEmpty", "No finding in the list. Change the filters in Structure check."))}</p>`;
      return;
    }
    lab.textContent = rec
      ? `#${rec.num || "?"} · ${pos >= 0 ? `${pos + 1}/${rows.length}` : t("alnReviewNotListed", "not listed")} · ${reviewed}`
      : reviewed;
    if (!rec) { $("[data-card]").innerHTML = ""; return; }
    const iss = of(rec);
    const line = (k, fb, v, mono = false) => v ? `<div class="flex gap-2"><span class="w-20 shrink-0 text-slate-400">${esc(t(k, fb))}</span><span class="min-w-0 break-all${mono ? " font-mono text-[10px]" : ""}">${esc(v)}</span></div>` : "";
    const sideText = (e) => (e ? (e.host ? `${e.hostName || e.host}` : e.name || e.guid) : "");
    const guidText = (e) => (e ? (e.host ? `${e.guid} (${t("alnReviewIn", "in")} ${e.host})` : e.guid) : "");
    $("[data-card]").innerHTML = `
      <div class="flex items-center gap-2 text-[12px] font-semibold text-slate-800">
        <span class="aln-swatch" style="background:${KIND_COLOR[rec.kind] || "#94a3b8"}"></span>${esc(deps.kindLabel(rec.kind))}
        <span class="ml-auto text-[11px] font-normal text-slate-500">${esc(t("alnStatus" + rec.status, rec.status))}</span>
      </div>
      ${rec.assumed ? `<div class="px-2 py-1 rounded bg-amber-50 text-amber-700 border border-amber-200">${esc(t("alnAssumedTip", "LoadBearing is not set in the ARC model: checked as load-bearing."))}</div>` : ""}
      <div class="space-y-1">
        ${line("alnStorey", "Storey", deps.bandName(rec.band))}
        ${line("alnColClass", "Class", deps.clsLabel(rec.cls))}
        ${line("alnColMeasure", "Measure", deps.measure(rec))}
        ${line("alnArc", "Architecture", sideText(rec.a))}
        ${line("alnReviewArcId", "ARC GlobalId", guidText(rec.a), true)}
        ${line("alnStr", "Structure", sideText(rec.b))}
        ${line("alnReviewStrId", "STR GlobalId", guidText(rec.b), true)}
        ${line("alnReviewIssues", "Issues", iss ? t("alnReviewIssueCount", "{open} open, {total} in all", { open: iss.open, total: iss.total }) : "")}
      </div>`;
  }

  async function goTo(p) {
    reload();
    if (!rows.length) { curKey = ""; pos = -1; render(); return; }
    pos = stepPos(p - 1, rows.length, 1); // p itself, wrapped
    curKey = rows[pos].key;
    render();
    const v = await deps.view();
    if (v && isOpen()) await v.focus(rows[pos]).catch((err) => console.warn("[aln] review focus failed", err));
  }
  const step = (delta) => { reload(); return goTo(stepPos(pos, rows.length, delta)); };

  // a decision: the walk goes on to the next open finding after this one.
  // was = the position before the decision (the store event may already
  // have reloaded the list without the decided finding)
  async function decided(was) {
    deps.onDecided?.();
    reload();
    const { of } = issues();
    const from = pos >= 0 ? pos + 1 : Math.max(was, 0);
    const n = nextOpen(rows, from, of);
    await goTo(n >= 0 ? n : (pos >= 0 ? pos + 1 : from));
  }

  async function act(what) {
    const rec = current();
    const set = deps.set();
    if (what === "next" || what === "skip") return step(1);
    if (what === "prev") return step(-1);
    if (!rec || !set || deps.seeOnly()) return;
    if (what === "accept") {
      const was = pos;
      store()?.setStatus(set.pairKey, rec.key, "Accepted");
      return decided(was);
    }
    if (what === "issue") {
      const draft = issueDraft(rec, {
        t, kindLabel: deps.kindLabel, bandName: deps.bandName, measure: deps.measure, clsLabel: deps.clsLabel, pairKey: set.pairKey,
      });
      let marker = null;
      try { marker = (await (await deps.view())?.markerOf?.(rec)) || null; } catch (err) { console.warn("[aln] issue marker failed", err); }
      window.dispatchEvent(new CustomEvent("coo-bcf-new-from-clash", {
        detail: { ...draft, marker, labels: [ALN_ISSUE_LABEL], clash: { pairKey: set.pairKey, clashKey: rec.key, engine: null, kind: rec.kind } },
      }));
    }
  }

  // the toolbar's Clash Review button shows the walk as on / off
  const toggled = (open) => window.dispatchEvent(new CustomEvent("aln-review-toggled", { detail: { open } }));
  function closeForSlot() {
    if (!isOpen()) return;
    dock.classList.add("closed");
    toggled(false);
  }
  function open(startKey = "") {
    window.__leftDock?.claim?.("structure-review", closeForSlot);
    dock.classList.remove("closed");
    toggled(true);
    reload();
    let p = startKey ? rows.findIndex((r) => r.key === startKey) : -1;
    if (p < 0) p = nextOpen(rows, 0, issues().of);
    return goTo(p < 0 ? 0 : p);
  }
  function close() {
    if (!isOpen()) return;
    dock.classList.add("closed");
    window.__leftDock?.release?.("structure-review");
    toggled(false);
  }

  dock.addEventListener("click", (e) => {
    if (e.target.closest("[data-close]")) { close(); return; }
    if (e.target.closest("[data-prev]")) { act("prev"); return; }
    if (e.target.closest("[data-next]")) { act("next"); return; }
    if (e.target.closest("[data-skip]")) { act("skip"); return; }
    if (e.target.closest("[data-accept]")) { act("accept"); return; }
    if (e.target.closest("[data-raise]")) { act("issue"); return; }
  });
  $("[data-comment]").addEventListener("change", (e) => {
    const rec = current(), set = deps.set();
    if (!rec || !set || deps.seeOnly()) return;
    store()?.setComment(set.pairKey, rec.key, e.target.value);
    deps.onDecided?.();
  });
  document.addEventListener("keydown", (e) => {
    if (!isOpen()) return;
    const a = reviewKeyAction(e);
    if (!a) return;
    e.preventDefault();
    act(a);
  });
  window.addEventListener("cls-changed", () => { if (isOpen()) { reload(); render(); } });
  window.addEventListener("coo-bcf-changed", () => { if (isOpen()) render(); });
  document.addEventListener("languageLoaded", () => {
    if (typeof window.applyI18n === "function") window.applyI18n(dock);
    if (isOpen()) render();
  });

  return { open, close, isOpen, refresh: () => { if (isOpen()) { reload(); render(); } } };
}

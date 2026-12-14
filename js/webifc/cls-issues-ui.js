// ============================================================
// js/webifc/cls-issues-ui.js - "Create issues" dialog (P10 A10b)
// ------------------------------------------------------------
// One dialog for both modes of Clash Detection (D112 R1): the listed
// findings are grouped (cls-issues.js), a preview shows how many issues,
// their titles and what is left out; nothing is written before Create.
// Create opens the 3D viewer, then per issue: the mode sets the view
// (prepare), the issue core captures camera, snapshot and selection
// (window.__cooBcf.createTopics, coo-bcf.js). Progress and Stop; a stop
// keeps the issues made so far. Rights: the caller disables the button
// for view-only access (D9); the issue core refuses without the project
// write right (D110).
//
// noteVanishedIssues(set, before) -> Promise<number>: D111, after a run
//   merge: a comment "Not found in the run of <date>" on each open issue
//   whose findings all vanished in that run (cls-issues.js vanishedIssues);
//   status unchanged, closing stays a user click. before: statusMap(set)
//   taken before the merge. Needs the project write right; else none.
//
// openIssueBatch(opts) -> Promise<{ created, stopped } | null>
//   opts: { mode, rows() -> [{ set, c }], issueOf(set, c), single(set, c)
//           -> { title, description }, nameOf(c), labels: [],
//           prepare(group) -> Promise, markerOf(group) -> Promise<{x,y,z}|null>,
//           people() -> [person] }
// ============================================================

import { planIssues, issueFields, defaultAssignee, vanishedIssues, ISSUE_GROUPINGS } from "./cls-issues.js";

export const CLS_ISSUES_UI_BUILD = 1; // v1: first version (P10 A10b)

const PREVIEW_MAX = 30;
const GROUPING_LABEL = {
  host: ["clsIssuesByHost", "One per host element (wall, slab)"],
  finding: ["clsIssuesByFinding", "One per finding"],
  storey: ["clsIssuesByStorey", "One per storey"],
  clash: ["clsIssuesByClash", "One per clash"],
  element: ["clsIssuesByElement", "One per element (A side)"],
};

function t(key, fallback, vars) {
  const d = (typeof window !== "undefined" && window.BASE_PAGE) || {};
  let v = d[key] || fallback;
  if (vars) v = String(v).replace(/\{(\w+)\}/g, (m, x) => (vars[x] != null ? String(vars[x]) : m));
  return v;
}
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// The 3D canvas has no size until the viewer section is laid out again
// (a switch from the Clash page): a snapshot taken before reads nothing.
// Waits for a sized canvas (at most 5 s). Timers, not animation frames:
// a hidden or background tab gets about one frame per second.
async function viewerReady() {
  for (let i = 0; i < 50; i++) {
    const c = document.querySelector("#three-container canvas, #viewer-3d-section canvas");
    if (c && c.width > 0 && c.height > 0 && c.clientWidth > 0) break;
    await wait(100);
  }
  await wait(100);
}
// Framing a finding moves the camera smoothly (camera-controls). The
// snapshot needs the end of that move: the controls are stepped to rest
// with a long time step instead of waiting for animation frames, then the
// models get a moment to refresh for the new view.
async function cameraSettled() {
  const controls = window.__cooBcfCtx?.world?.camera?.controls;
  if (controls && typeof controls.update === "function") {
    try { for (let i = 0; i < 30 && controls.active; i++) controls.update(1); }
    catch (err) { console.warn("[cls-issues] camera settle failed", err); }
  }
  await wait(150);
}

function peopleOptions(people) {
  return (people || []).filter((p) => p && (p.mail || p.name))
    .map((p) => `<option value="${esc(p.mail || p.name)}">${esc((p.name || p.mail) + (p.company ? " - " + p.company : ""))}</option>`).join("");
}

export function openIssueBatch(opts) {
  const core = window.__cooBcf;
  if (!core?.createTopics) {
    window.dispatchEvent(new CustomEvent("coo-bcf-notice", { detail: { message: t("clsIssuesNoCore", "Issues are not available yet. Try again in a moment.") } }));
    return Promise.resolve(null);
  }
  const mode = opts.mode === "structure" ? "structure" : "clash";
  const groupings = ISSUE_GROUPINGS[mode];
  const people = (() => { try { return opts.people?.() || []; } catch { return []; } })();
  let grouping = groupings[0];
  let includeProvision = false;
  let plan = null;

  return new Promise((resolve) => {
    const wrap = document.createElement("div");
    wrap.setAttribute("data-viewer-theme", "");
    wrap.setAttribute("data-viewer-data-theme", "");
    wrap.setAttribute("data-viewer-coordination-theme", "");
    wrap.setAttribute("data-cls-issues", "");
    wrap.className = "fixed inset-0 z-[200] flex items-center justify-center bg-slate-900/40";
    wrap.innerHTML = `
      <div class="bg-white rounded-xl shadow-2xl border border-slate-200 max-w-lg w-full p-5 space-y-3 text-sm" role="dialog" aria-modal="true" aria-labelledby="cls-issues-title">
        <p id="cls-issues-title" class="font-bold text-slate-800">${esc(t("clsIssuesTitle", "Create issues"))}</p>
        <p class="text-xs text-slate-500">${esc(t("clsIssuesIntro", "From the findings listed now. Nothing is written before you press Create."))}</p>
        <div data-setup class="space-y-2 text-xs">
          <label class="flex items-center gap-2"><span class="w-24 text-slate-600 font-semibold">${esc(t("clsIssuesGrouping", "Grouping"))}</span>
            <select data-grouping class="cre-input" style="width:auto">${groupings.map((g) => `<option value="${g}">${esc(t(GROUPING_LABEL[g][0], GROUPING_LABEL[g][1]))}</option>`).join("")}</select></label>
          <label class="flex items-center gap-2"><span class="w-24 text-slate-600 font-semibold">${esc(t("clsIssuesAssignee", "Assigned to"))}</span>
            <input data-assignee list="cls-issues-people" class="cre-input" style="width:240px" placeholder="${esc(t("clsIssuesNobody", "Unassigned"))}" value="${esc(defaultAssignee(people, mode))}"/>
            <datalist id="cls-issues-people">${peopleOptions(people)}</datalist></label>
          ${mode === "structure" ? `<label class="flex items-center gap-2 cursor-pointer"><input type="checkbox" data-provision/><span class="text-slate-600">${esc(t("clsIssuesProvision", "Include MEP provisions in STR"))}</span></label>` : ""}
        </div>
        <div data-summary class="text-xs text-slate-700"></div>
        <ol data-preview class="max-h-56 overflow-auto text-[11px] text-slate-600 list-decimal pl-5 space-y-0.5 border border-slate-100 rounded p-2"></ol>
        <div data-progress class="hidden space-y-1">
          <div class="h-1.5 rounded bg-slate-100 overflow-hidden"><div data-bar class="h-full bg-blue-600" style="width:0%"></div></div>
          <div data-ptext class="text-[11px] text-slate-500" role="status"></div>
        </div>
        <div class="flex justify-end gap-2 pt-1">
          <button data-cancel class="px-3 py-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-50">${esc(t("btnCancel", "Cancel"))}</button>
          <button data-stop class="hidden px-3 py-1.5 rounded border border-red-300 text-red-700 hover:bg-red-50">${esc(t("clsIssuesStop", "Stop"))}</button>
          <button data-create class="px-3 py-1.5 rounded bg-blue-600 text-white font-semibold hover:bg-blue-700 disabled:opacity-40"></button>
        </div>
      </div>`;
    const $ = (s) => wrap.querySelector(s);
    let running = null, result = null;

    function refresh() {
      plan = planIssues(opts.rows(), { mode, grouping, issueOf: opts.issueOf, includeProvision });
      const n = plan.groups.length;
      const sk = plan.skipped;
      const left = [];
      if (sk.decided) left.push(t("clsIssuesSkipDecided", "{n} decided", { n: sk.decided }));
      if (sk.linked) left.push(t("clsIssuesSkipLinked", "{n} with an open issue", { n: sk.linked }));
      if (sk.provision) left.push(t("clsIssuesSkipProvision", "{n} MEP provisions", { n: sk.provision }));
      $("[data-summary]").innerHTML =
        `<b>${esc(t("clsIssuesCount", "Issues: {n}, from {m} findings.", { n, m: plan.findings }))}</b>` +
        (left.length ? ` <span class="text-slate-500">${esc(t("clsIssuesLeftOut", "Left out: {list}.", { list: left.join(", ") }))}</span>` : "");
      const titles = plan.groups.slice(0, PREVIEW_MAX).map((g) => fieldsOf(g).title);
      $("[data-preview]").innerHTML = titles.map((x) => `<li>${esc(x)}</li>`).join("") +
        (n > PREVIEW_MAX ? `<li class="list-none text-slate-400">${esc(t("clsIssuesMore", "... and {n} more", { n: n - PREVIEW_MAX }))}</li>` : "");
      $("[data-preview]").classList.toggle("hidden", !n);
      const btn = $("[data-create]");
      btn.textContent = t("clsIssuesCreate", "Create issues ({n})", { n });
      btn.disabled = !n;
    }
    function fieldsOf(group) {
      return issueFields(group, {
        mode, t, single: opts.single, nameOf: opts.nameOf, labels: opts.labels || [],
        assignedTo: ($("[data-assignee]")?.value || "").trim(),
      });
    }
    function finish(v) { wrap.remove(); document.removeEventListener("keydown", onKey, true); resolve(v); }
    function onKey(e) { if (e.key === "Escape" && !running) { e.stopPropagation(); finish(result); } }

    async function create() {
      if (!plan?.groups.length) return;
      const items = plan.groups.map((g) => ({ group: g, fields: fieldsOf(g) }));
      for (const el of wrap.querySelectorAll("[data-setup] select, [data-setup] input")) el.disabled = true;
      $("[data-create]").classList.add("hidden");
      $("[data-cancel]").classList.add("hidden");
      $("[data-stop]").classList.remove("hidden");
      $("[data-progress]").classList.remove("hidden");
      wrap.classList.replace("bg-slate-900/40", "bg-slate-900/10"); // the view under it is what each issue shows
      running = new AbortController();
      // snapshots need the live 3D view
      document.getElementById("nav-viewer")?.click();
      await viewerReady();
      const t0 = performance.now();
      const res = await core.createTopics(items, {
        signal: running.signal,
        prepare: async (item) => {
          await opts.prepare(item.group);
          await cameraSettled();
          try { item.fields.marker = (await opts.markerOf?.(item.group)) || null; } catch { item.fields.marker = null; }
        },
        onProgress: ({ done, total, created }) => {
          $("[data-bar]").style.width = (total ? Math.round((done / total) * 100) : 100) + "%";
          $("[data-ptext]").textContent = t("clsIssuesProgress", "{done} of {total} done, {created} created", { done, total, created });
        },
      });
      const ms = performance.now() - t0;
      console.info(`[cls-issues] ${res.created.length} issues in ${Math.round(ms)} ms (${res.created.length ? Math.round(ms / res.created.length) : 0} ms each), stopped ${res.stopped}, failed ${res.failed.length}`);
      for (const f of res.failed) console.warn("[cls-issues] issue failed", f.index, f.error);
      running = null;
      result = { created: res.created.length, stopped: res.stopped };
      const parts = [res.refused
        ? t("clsIssuesRefused", "No issues created: {why}", { why: res.refused })
        : t("clsIssuesDone", "Issues created: {n}.", { n: res.created.length })];
      if (res.stopped) parts.push(t("clsIssuesStopped", "Stopped."));
      if (res.failed.length) parts.push(t("clsIssuesFailed", "Failed: {n} (see the console).", { n: res.failed.length }));
      $("[data-ptext]").textContent = parts.join(" ");
      $("[data-stop]").classList.add("hidden");
      const close = $("[data-cancel]");
      close.textContent = t("clsIssuesClose", "Close");
      close.classList.remove("hidden");
    }

    wrap.addEventListener("click", (e) => {
      if (e.target.closest("[data-create]")) { create().catch((err) => { console.warn("[cls-issues] batch failed", err); running = null; finish(result); }); return; }
      if (e.target.closest("[data-stop]")) { running?.abort(); return; }
      if (e.target.closest("[data-cancel]") || (e.target === wrap && !running)) finish(result);
    });
    wrap.addEventListener("change", (e) => {
      if (e.target.matches("[data-grouping]")) grouping = e.target.value;
      else if (e.target.matches("[data-provision]")) includeProvision = e.target.checked;
      else if (!e.target.matches("[data-assignee]")) return;
      refresh();
    });
    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(wrap);
    refresh();
    $("[data-grouping]").focus();
  });
}

export async function noteVanishedIssues(set, before) {
  const core = typeof window !== "undefined" ? window.__cooBcf : null;
  if (!core?.addComment || !set || !before) return 0;
  let guids = [];
  try {
    guids = vanishedIssues({ topics: core.topics(), contextOf: core.contextOf, isClosed: core.isClosed, set, before });
  } catch (err) { console.warn("[cls-issues] rerun notes failed", err); return 0; }
  if (!guids.length || (core.canWrite && !core.canWrite())) return 0;
  const date = new Date(set.ranAt || Date.now()).toLocaleString();
  let n = 0;
  for (const g of guids) {
    try { if (await core.addComment(g, t("clsIssueNotFound", "Not found in the run of {date}.", { date }))) n++; }
    catch (err) { console.warn("[cls-issues] rerun note failed", g, err); }
  }
  return n;
}

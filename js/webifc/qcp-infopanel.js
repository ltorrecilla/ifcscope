// qcp-infopanel.js: quality findings in the element properties panel.
//
// Role:     shows the IDS and QCheck findings of the selected element at
//           the top of the properties panels main.js renders
//           (#prop-popup-content, #tree-prop-content).
// Contract: main.js rewrites those hosts on every selection; this module
//           never patches it. Like ext-infopanel, it listens for
//           qcp-selection, waits a microtask, then prepends one section. A
//           MutationObserver re-adds it when the host is rewritten again.
// Reads:    audit.evidence (qcp-evidence) and audit.viewer.registryId().
//           Findings show only for the model the audit is bound to. The
//           selection's local id is matched to the express id; when both
//           GlobalIds are known they must agree as well.
// Listens:  qcp-selection, qcp-evidence-changed, languageLoaded (page lifetime).

import { findingsFor } from "./qcp-evidence.js";

export const QCP_INFOPANEL_BUILD = 2; // v2: model-qualified lookup, federated evidence (P3b)
// v1: first version (IFCScope P3)

const HOST_IDS = ["prop-popup-content", "tree-prop-content"];
const MARK = "data-qcp-findings";
const tt = (k, fb, v) =>
  typeof window !== "undefined" && typeof window.t === "function"
    ? window.t(k, fb, v)
    : v ? String(fb).replace(/\{(\w+)\}/g, (m, x) => (v[x] != null ? String(v[x]) : m)) : fb;
const esc = (s) => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const SEVERITY_COLOR = { error: "#dc2626", warning: "#d97706", info: "#0284c7" };

export function initQcpInfoPanel(audit) {
  let current = null; // { modelId, item: { localId, guid } } of the last selected element
  let pending = false;
  const hosts = HOST_IDS.map((id) => document.getElementById(id)).filter(Boolean);
  if (!hosts.length) return null;
  const observer = new MutationObserver(() => schedule());
  const observe = () => hosts.forEach((h) => observer.observe(h, { childList: true }));

  // Findings of the selected element, looked up by model id + express id:
  // a selection in a model the evidence does not cover finds nothing.
  function findings() {
    const ev = audit.evidence;
    if (!ev || !current) return [];
    const { localId, guid } = current.item;
    return findingsFor(ev, current.modelId || ev.modelId, localId).filter((f) => !f.guid || !guid || f.guid === guid);
  }

  function sectionHtml(list) {
    const rows = list.map((f) => {
      const target = f.target && f.target !== "_globalId" ? String(f.target).replace(":::", " / ") : "";
      const observed = f.observed !== undefined && f.observed !== null && f.observed !== "" ? ` (${esc(f.observed)})` : "";
      const tag = f.source === "ids" ? "IDS" : "QCheck";
      return `<div class="prop-row">` +
        `<div class="prop-key" title="${esc(f.ruleLabel)}"><span style="color:${SEVERITY_COLOR[f.severity] || SEVERITY_COLOR.error};font-weight:700">${esc(tag)}</span> ${esc(f.ruleLabel)}</div>` +
        `<div class="prop-val" title="${esc(f.message)}">${target ? esc(target) + ": " : ""}${esc(f.message || f.status)}${observed}</div></div>`;
    }).join("");
    return `<div class="prop-section" ${MARK}="1"><div class="prop-section-title">` +
      `${esc(tt("qcpFindingsTitle", "Quality findings"))} <span class="text-slate-400 font-normal">(${list.length})</span></div>` +
      `<div class="prop-section-body">${rows}</div></div>`;
  }

  // Idempotent: a host already showing the same findings first is left
  // untouched, so this observer and ext-infopanel's never trigger each other.
  function inject() {
    observer.disconnect();
    try {
      const list = findings();
      const signature = list.map((f) => `${f.ruleKey}|${f.target}|${f.status}`).join(";") + `@${tt("qcpFindingsTitle", "Quality findings")}`;
      for (const host of hosts) {
        // the External tab of ext-infopanel owns the host while it is active
        const bar = host.id === "prop-popup-content" ? "prop-popup-tabs" : "tree-prop-tabs";
        const show = list.length && host.childElementCount && !document.querySelector(`#${bar} [data-ext-tab].active`);
        const existing = host.querySelector(`[${MARK}]`);
        if (show && existing && existing.getAttribute(MARK) === signature && host.firstElementChild === existing) continue;
        if (!show && !existing) continue;
        host.querySelectorAll(`[${MARK}]`).forEach((n) => n.remove());
        if (show) {
          host.insertAdjacentHTML("afterbegin", sectionHtml(list));
          host.firstElementChild.setAttribute(MARK, signature);
        }
      }
    } finally {
      observe();
    }
  }
  function schedule() {
    if (pending) return;
    pending = true;
    queueMicrotask(() => { pending = false; inject(); });
  }

  window.addEventListener("qcp-selection", (e) => {
    const d = e.detail || {};
    const ids = Array.isArray(d.localIds) ? d.localIds : [];
    if (!ids.length) { current = null; schedule(); return; }
    const localId = Number(ids.at(-1));
    const item = (d.items || []).find((it) => Number(it.localId) === localId);
    current = { modelId: d.modelId || null, item: { localId, guid: item?.guid || null } };
    schedule();
  });
  window.addEventListener("qcp-evidence-changed", schedule);
  document.addEventListener("languageLoaded", schedule);
  observe();
  return { refresh: schedule };
}

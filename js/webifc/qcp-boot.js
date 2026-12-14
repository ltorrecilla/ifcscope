// qcp-boot.js: page controller of the audit features (Quality Report and
// Attributes Explorer).
//
// Role: creates the QcpAudit controller and wires it to the page: engine
// attach, 3D selection to table rows, model scope menu, section switching,
// class and Pset menus, rules loading, toolbar, edit mode, exports, saving the
// audited IFC, and the explorer docked under the 3D viewer.
// Contract: call initQcpBoot({ log }) once, before main.js runs, so the
// engine-ready listener is in place before the first model loads.
// Input:    log(message, type), the loader-screen log of the page.
// Returns:  { audit, ensureParsed }. External Data uses both.
// Exposes:  window.qcpAudit, window.jumpToClass(className).
// Reads:    window.__cooModels, window.__pendingIfcFile, window.Tabulator.
// State:    private to initQcpBoot. Scope: qcpScopeIds, qcpScopeUser,
//           qcpModelsMenu. Table: selectedPsets, rulesActive, qcheckActive,
//           editActive, issuesOnly, editWarnShown. Dock: explorerDocked,
//           outlinerOn.
// Listens:  qcp-engine-ready, qcp-selection, coo-active-model,
//           qcp-audit-style-changed (repaint, P12b),
//           viewer-mode-changed, languageLoaded, document click and keydown,
//           window pointer events (dock resize); one MutationObserver on the
//           three built-in sections. All for the page lifetime.
// Rule:     one model in scope gives the editable table; two or more give the
//           federated read-only table.

import { QcpAudit } from './qcp-audit.js';
import { matchingKeys, evidenceKey } from './qcp-evidence.js';
import { setScrollLock, enterAuditLayout, hideAppSections, isVisible } from './viewer-layout.js';

export const QCP_BOOT_BUILD = 10; // v10: close button next to the search box while the explorer is docked (#qcp-dock-close); v9: a load next to other models keeps the explorer's 3D bridge on its parsed model; without text it follows the active model (P22 A3); v8: the explorer dock claims the shared bottom slot (window.__bottomDock, P9 C2); v7: save reports new values (P21 N4); v6: Import Excel (P21 N3); v5: Add property button (P21 N1); v4: federated checks start after the scope scan; findings keyed by model
// v3: rule results, findings filter, per-file rules removal, properties findings
// v2: rules picker rejects safely, 3D bridge bound to the parsed model
// v1: moved out of the page, no behaviour change

const $ = (id) => document.getElementById(id);
// UI text: window.t from common.js (current language, English fallback)
const i18n = (key, fallback, vars) => (typeof window.t === 'function' ? window.t(key, fallback, vars) : fallback);

// Create the audit controller and wire every audit control of the page.
export function initQcpBoot({ log }) {
  // ---- controller (table -> #tabulator-grid; dashboard uses the static board) ----
  const audit = new QcpAudit({
    tableMount: $('tabulator-grid'),
    dashboardMount: null, // static board (#quality-report-section) is filled by id
    Tabulator: window.Tabulator,
    onStatus: (m) => { const s = $('dashboard-loader-text'); if (s) s.textContent = m; },
    onClassesLoaded: (classes) => {
      const sel = $('tbClassSelect');
      if (!sel) return;
      sel.innerHTML = '<option value="" disabled selected>Select an IFC Class...</option>' +
        classes.map((c) => `<option value="${c.name}">${c.name} (${c.count} instances)</option>`).join('');
    },
    onDirtyChange: (dirty) => { if ($('btnSaveTableIfc')) $('btnSaveTableIfc').disabled = !dirty; },
    onHistoryChange: ({ canUndo, canRedo }) => {
      if ($('btnUndo')) $('btnUndo').disabled = !canUndo;
      if ($('btnRedo')) $('btnRedo').disabled = !canRedo;
    },
  });
  window.qcpAudit = audit;

  // ---- 3D engine hook (main.js dispatches after Fragments loads) ----
  // window.dispatchEvent(new CustomEvent('qcp-engine-ready',{detail:{components,world,THREE,OBC,OBF,model}}))
  // A load NEXT TO other models (coordination queue, P22 Add models) must
  // not move the 3D bridge of an explorer that already parsed a model: it
  // stays on the model of its text, found by file name (P22 A3). Only an
  // explorer without text, or whose model is gone, takes the loaded model.
  window.addEventListener('qcp-engine-ready', async (e) => {
    try {
      const detail = e.detail || {};
      if (audit.model && detail.model) {
        audit.attachViewer({ ...detail, model: null });
        if (!(await bindAuditViewer())) { audit.setFragmentsModel(detail.model); await audit.buildViewerBridge(); }
      } else {
        audit.attachViewer(detail);
        if (detail.model) { audit.setFragmentsModel(detail.model); await audit.buildViewerBridge(); }
        else if (audit.model) await bindAuditViewer();
      }
      renderQcpModelsLabel();
    } catch (err) { console.warn('[qcp] viewer attach failed', err); }
  });

  // Bind the 3D bridge to the fragments model whose IFC text the audit parsed.
  // Results then paint and select in that model only, whichever model is
  // active later. Unknown model (no registry entry yet): stays unbound.
  async function bindAuditViewer() {
    const reg = window.__cooModels;
    if (!audit.viewer || !reg?.list || !reg?.raw) return false;
    const entries = reg.list();
    const f = window.__pendingIfcFile;
    const entry = (f && audit.fileName === f.name && entries.find((m) => reg.raw(m.id)?.file === f))
      || entries.find((m) => m.fileName === audit.fileName);
    const model = entry && reg.raw(entry.id)?.model;
    if (!model) return false;
    audit.setFragmentsModel(model);
    return audit.buildViewerBridge();
  }

  // ---- paint style (main.js Settings: see-through vs solid colours) ----
  window.addEventListener('qcp-audit-style-changed', () => audit.repaint3D());

  // ---- 3D viewer -> explorer row sync ----
  // main.js should dispatch on selection:
  //   window.dispatchEvent(new CustomEvent('qcp-selection',{detail:{localIds: state.selectedExpressIDs}}))
  window.addEventListener('qcp-selection', (e) => {
    const ids = e.detail && (e.detail.localIds || e.detail.ids);
    if (ids) audit.onExternalSelect(Array.isArray(ids) ? ids : [ids], e.detail.modelId || null);
  });

  // ---- model scope (multi-select, mirrors the External Data panel) ----
  // One entry per loaded model from the coordination registry. DEFAULT:
  // every model sharing the ACTIVE model's discipline tag (an ARC table
  // must not silently mix STR "doors"). 1 model in scope = normal
  // editable explorer; 2+ = federated read-only view with a Model column.
  let qcpScopeIds = null;      // null = auto (discipline default); [registryId]
  let qcpScopeUser = false;    // true once the user commits a choice
  let qcpModelsMenu = null;

  function qcpEntries() {
    return (window.__cooModels?.list?.() || []).map((m) => ({
      id: m.id,
      label: m.fileName + (m.tag ? ' [' + String(m.tag).toUpperCase() + ']' : ''),
      fileName: m.fileName,
      tag: String(m.tag || '').toUpperCase(),
      active: !!m.active,
    }));
  }
  function qcpDefaultScope(entries) {
    if (entries.length < 2) return entries.map((e) => e.id);
    const act = entries.find((e) => e.active) || entries[0];
    const same = entries.filter((e) => e.tag === act.tag).map((e) => e.id);
    return same.length ? same : entries.map((e) => e.id);
  }
  function qcpCurrentScope(entries) {
    if (qcpScopeUser && Array.isArray(qcpScopeIds)) {
      const valid = qcpScopeIds.filter((id) => entries.some((e) => e.id === id));
      if (valid.length) return valid;
    }
    return qcpDefaultScope(entries);
  }
  function renderQcpModelsLabel() {
    const lbl = $('qcp-models-label');
    if (!lbl) return;
    const entries = qcpEntries();
    if (!entries.length) {
      const f = window.__pendingIfcFile;
      lbl.textContent = (f && f.name) || audit.fileName || i18n('tbNoModel', 'No model');
      return;
    }
    const scope = qcpCurrentScope(entries);
    if (entries.length === 1) { lbl.textContent = entries[0].label; return; }
    lbl.textContent = scope.length === entries.length
      ? i18n('tbAllModelsN', 'All models ({n})', { n: entries.length })
      : i18n('tbNOfModels', '{n}/{total} models', { n: scope.length, total: entries.length });
  }
  document.addEventListener('languageLoaded', () => renderQcpModelsLabel());
  // The menu stays open while models are ticked (same as the Pset menu).
  // The scope is applied ONCE, when the menu closes (outside click, the
  // button again, Esc): every change can re-parse whole IFC files, so one
  // reload per click would be slow. The label follows every click.
  function closeQcpModelsMenu() {
    if (!qcpModelsMenu) return;
    const menu = qcpModelsMenu;
    qcpModelsMenu = null;
    menu.remove();
    if (closeQcpModelsMenu._outside) {
      document.removeEventListener('mousedown', closeQcpModelsMenu._outside);
      closeQcpModelsMenu._outside = null;
    }
    if (closeQcpModelsMenu._key) {
      document.removeEventListener('keydown', closeQcpModelsMenu._key, true);
      closeQcpModelsMenu._key = null;
    }
    const pending = menu.__pending;
    if (pending) {
      qcpScopeUser = true;
      qcpScopeIds = pending.length ? pending : menu.__allIds; // nothing ticked = all
      applyQcpScope().catch((err) => console.warn('[qcp] scope apply failed', err));
    }
    renderQcpModelsLabel();
  }
  function openQcpModelsMenu() {
    if (qcpModelsMenu) { closeQcpModelsMenu(); return; }
    const entries = qcpEntries();
    const btn = $('qcp-models-btn');
    if (!btn || !entries.length) return;
    const allIds = entries.map((e) => e.id);
    const start = qcpCurrentScope(entries);
    const picked = new Set(start);
    const menu = document.createElement('div');
    menu.dataset.viewerTheme = '';
    menu.dataset.viewerDataTheme = '';
    menu.className = 'fixed z-[300] w-64 max-h-72 overflow-y-auto scrollbar-thin bg-white border border-slate-300 rounded-md shadow-xl p-1.5 text-xs flex flex-col gap-0.5';
    menu.__allIds = allIds;
    menu.__pending = null;
    const boxes = new Map();
    const mkRow = (label, bold) => {
      const row = document.createElement('label');
      row.className = 'flex items-center gap-2 px-1.5 py-1 hover:bg-slate-50 rounded cursor-pointer' + (bold ? ' font-semibold border-b border-slate-100' : '');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.className = 'accent-blue-600 shrink-0';
      const span = document.createElement('span');
      span.className = 'truncate'; span.textContent = label;
      row.appendChild(box); row.appendChild(span);
      menu.appendChild(row);
      return box;
    };
    const allBox = mkRow(i18n('tbAllModels', 'All models'), true);
    // ticks, the "All models" state and the button label follow every click
    const sync = () => {
      for (const [id, b] of boxes) b.checked = picked.has(id);
      allBox.checked = picked.size === allIds.length;
      allBox.indeterminate = picked.size > 0 && picked.size < allIds.length;
      const same = picked.size === start.length && start.every((id) => picked.has(id));
      menu.__pending = same ? null : allIds.filter((id) => picked.has(id));
      const lbl = $('qcp-models-label');
      if (lbl) lbl.textContent = picked.size === allIds.length
        ? i18n('tbAllModelsN', 'All models ({n})', { n: allIds.length })
        : i18n('tbNOfModels', '{n}/{total} models', { n: picked.size, total: allIds.length });
    };
    allBox.addEventListener('change', () => {
      picked.clear();
      if (allBox.checked) allIds.forEach((id) => picked.add(id));
      sync();
    });
    for (const e of entries) {
      const box = mkRow(e.label, false);
      boxes.set(e.id, box);
      box.addEventListener('change', () => {
        if (box.checked) picked.add(e.id); else picked.delete(e.id);
        sync();
      });
    }
    sync();
    document.body.appendChild(menu);
    const r = btn.getBoundingClientRect();
    menu.style.top = (r.bottom + 4) + 'px';
    menu.style.left = Math.min(r.left, window.innerWidth - 270) + 'px';
    qcpModelsMenu = menu;
    setTimeout(() => {
      if (qcpModelsMenu !== menu) return; // closed again meanwhile
      closeQcpModelsMenu._outside = (ev) => {
        if (ev.target?.closest?.('[data-theme-toggle], #theme-toggle')) return;
        if (qcpModelsMenu && !qcpModelsMenu.contains(ev.target) && !btn.contains(ev.target)) closeQcpModelsMenu();
      };
      closeQcpModelsMenu._key = (ev) => { if (ev.key === 'Escape') closeQcpModelsMenu(); };
      document.addEventListener('mousedown', closeQcpModelsMenu._outside);
      document.addEventListener('keydown', closeQcpModelsMenu._key, true);
    }, 0);
  }
  $('qcp-models-btn') && $('qcp-models-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    openQcpModelsMenu();
  });

  // Applies the current scope: 1 model = single editable mode (that model
  // becomes ACTIVE); 2+ = federated read-only, models parsed sequentially.
  async function applyQcpScope() {
    const entries = qcpEntries();
    const scope = qcpCurrentScope(entries);
    renderQcpModelsLabel();
    if (!entries.length) return; // no coordination registry: plain single-file mode
    const scoped = entries.filter((e) => scope.includes(e.id));
    if (scoped.length <= 1) {
      const one = scoped[0] || entries.find((e) => e.active) || entries[0];
      audit.setFederationScope(null);
      if (one && window.__cooModels) window.__cooModels.setActive(one.id);
      await ensureParsed();
      if (audit.currentClass) { audit.showClass(audit.currentClass, currentPsets()); showTable(); }
      return;
    }
    // federated: hand File objects to the audit layer (sequential parses)
    const fedEntries = scoped.map((e) => {
      const raw = window.__cooModels?.raw?.(e.id);
      return { id: e.id, label: e.fileName, file: raw?.file || null };
    }).filter((e) => e.file);
    if (fedEntries.length < 2) {
      log('Federated view needs the original files of at least 2 models.', 'warn');
      return;
    }
    audit.setFederationScope(fedEntries);
    $('dashboard-loader') && $('dashboard-loader').classList.replace('hidden', 'flex');
    try {
      await audit.ensureFederationScan((m) => {
        const s = $('dashboard-loader-text'); if (s) s.textContent = m;
        log(m);
      });
    } finally {
      $('dashboard-loader') && $('dashboard-loader').classList.replace('flex', 'hidden');
    }
    // checks run per model in the background; surfaces update when merged
    if (audit.ruleSet) audit.refreshFederated().catch((err) => console.warn('[qcp] federated check failed', err));
    // class dropdown = union across the scope
    const classes = audit.getClasses();
    const sel = $('tbClassSelect');
    if (sel) {
      const keep = audit.currentClass && classes.some((c) => c.name === audit.currentClass) ? audit.currentClass : '';
      sel.innerHTML = '<option value="" disabled ' + (keep ? '' : 'selected') + '>Select an IFC Class...</option>' +
        classes.map((c) => `<option value="${c.name}" ${c.name === keep ? 'selected' : ''}>${c.name} (${c.count} instances)</option>`).join('');
    }
    // read-only in federation: drop edit mode if it was on
    if (editActive) { $('btnToggleEdit') && $('btnToggleEdit').click(); }
    if (audit.currentClass && classes.some((c) => c.name === audit.currentClass)) {
      buildPsetMenu(audit.currentClass);
      await audit.showClass(audit.currentClass, currentPsets());
      showTable();
      log('Federated explorer: ' + fedEntries.length + ' models, read-only.', 'info');
    } else {
      log('Federated explorer active (' + fedEntries.length + ' models). Pick an IFC Class.', 'info');
    }
  }

  // active model changed anywhere (models panel, select): the parsed text
  // belongs to the previous model — drop it, reparse lazily on next use
  window.addEventListener('coo-active-model', (e) => {
    const f = e.detail?.file;
    if (audit.model && f && audit.fileName !== f.name) {
      audit.model = null; // discard old text model (memory + correctness)
    }
    // no parsed text: the bridge follows the active model, the one the
    // explorer parses next (a queue's last load no longer keeps it, P22 A3)
    const m = e.detail?.model;
    if (!audit.model && m && audit.viewer && audit.viewer.model !== m) {
      audit.setFragmentsModel(m);
      audit.buildViewerBridge().catch((err) => console.warn('[qcp] bridge rebind failed', err));
    }
    renderQcpModelsLabel();
  });

  async function ensureParsed() {
    const f = window.__pendingIfcFile;
    // parsed AND still the active model's text -> reuse
    if (audit.model && (!f || audit.fileName === f.name)) return true;
    if (!f) return !!audit.model;
    log('Parsing IFC structure: ' + f.name + '…');
    await audit.loadIfcText(await f.text(), f.name);
    await bindAuditViewer();
    log('Parse complete.', 'success');
    renderQcpModelsLabel();
    // explorer tools that don't need a rules file
    ['btnToggleEdit', 'btnExportMenu', 'btnClearFilters', 'btnFilterIssues', 'btnRunIntegrity'].forEach((id) => { if ($(id)) $(id).disabled = false; });
    return true;
  }

  // ============ VIEW MANAGER ============
  // Aligns with main.js: it shows intro via inline display, and viewer/tree
  // via the `hidden` class, and owns layout (setLayoutForFullscreen/Standard).
  // So we hide its sections the SAME way (never inline display on viewer/tree),
  // and on return we touch ONLY our audit views + scroll lock, main.js
  // restores its sections and layout itself.
  const auditNavs = ['nav-quality', 'nav-explorer'];
  const appNavs = ['nav-setup', 'nav-tree', 'nav-viewer'];

  function hideAuditViews() {
    ['quality-report-section', 'editorSection', 'compact-toolbar'].forEach((id) => {
      const el = $(id); if (!el) return;
      el.style.display = 'none'; el.classList.add('hidden'); el.classList.remove('flex');
    });
    auditNavs.forEach((id) => $(id) && $(id).classList.remove('active'));
    if (window.__extHideSection) window.__extHideSection();
  }

  async function showQuality() {
    if ($('nav-quality') && $('nav-quality').disabled) return;
    if (!(await ensureParsed())) return;
    hideAppSections();
    enterAuditLayout();
    setScrollLock(false);
    const tb = $('compact-toolbar'); tb.style.display = 'none'; tb.classList.add('hidden'); tb.classList.remove('flex');
    const ed = $('editorSection'); ed.style.display = 'none'; ed.classList.add('hidden'); ed.classList.remove('flex');
    const qs = $('quality-report-section'); qs.classList.remove('hidden'); qs.classList.add('flex'); qs.style.display = 'flex';
    appNavs.forEach((id) => $(id) && $(id).classList.remove('active'));
    $('nav-explorer') && $('nav-explorer').classList.remove('active');
    $('nav-quality') && $('nav-quality').classList.add('active');
    if (window.lucide) window.lucide.createIcons();
  }

  async function showExplorer() {
    if ($('nav-explorer') && $('nav-explorer').disabled) return;
    if (!(await ensureParsed())) return;
    hideAppSections();
    enterAuditLayout();
    setScrollLock(true);
    const qs = $('quality-report-section'); qs.style.display = 'none'; qs.classList.add('hidden'); qs.classList.remove('flex');
    const tb = $('compact-toolbar'); tb.classList.remove('hidden'); tb.classList.add('flex'); tb.style.display = 'flex';
    $('qcp-dock-close')?.classList.add('hidden'); // full page: no dock close button
    const ed = $('editorSection'); ed.classList.remove('hidden', 'qcp-dock'); ed.classList.add('flex'); ed.style.display = 'flex';
    appNavs.forEach((id) => $(id) && $(id).classList.remove('active'));
    $('nav-quality') && $('nav-quality').classList.remove('active');
    $('nav-explorer') && $('nav-explorer').classList.add('active');
    requestAnimationFrame(() => audit.table.resize());
    if (window.lucide) window.lucide.createIcons();
  }

  $('nav-quality') && $('nav-quality').addEventListener('click', showQuality);
  $('nav-explorer') && $('nav-explorer').addEventListener('click', showExplorer);
  $('open-explorer-btn') && $('open-explorer-btn').addEventListener('click', () => { log('Opening Attributes Explorer…'); showExplorer(); });
  // Returning to a built-in tab: just unlock scroll. The MutationObserver
  // (defined below) hides the audit views when main.js reveals its section.
  appNavs.forEach((id) => $(id) && $(id).addEventListener('click', () => setScrollLock(false)));

  // jump from a dashboard class bar straight into the explorer for that class
  window.jumpToClass = (cName) => {
    showExplorer().then(() => {
      const sel = $('tbClassSelect');
      if (sel) { sel.value = cName; }
      audit.showClass(cName, currentPsets());
      showTable();
    });
  };

  // ============ EXPLORER TABLE PLUMBING ============
  function showTable() {
    const tc = $('table-container'); const ph = $('editor-placeholder');
    if (tc) { tc.style.display = 'flex'; }
    if (ph) ph.style.display = 'none';
    requestAnimationFrame(() => audit.table.resize());
  }

  // ---- Pset multi-select menu ----
  let selectedPsets = ['ALL'];
  function currentPsets() { return selectedPsets.includes('ALL') ? ['ALL'] : selectedPsets.slice(); }
  function buildPsetMenu(cName) {
    const menu = $('tbPsetMenu'); if (!menu) return;
    const psets = audit.getPsetsForClass(cName);
    selectedPsets = ['ALL'];
    const row = (val, label, checked) =>
      `<label class="flex items-center gap-2 px-2 py-1 hover:bg-slate-50 rounded cursor-pointer">
         <input type="checkbox" class="qcp-pset-cb accent-blue-600" value="${val}" ${checked ? 'checked' : ''}> <span class="truncate">${label}</span>
       </label>`;
    menu.innerHTML = row('ALL', 'All Psets', true) + psets.map((p) => row(p, p, false)).join('');
    $('tbPsetBtnText').textContent = i18n('tbAllPsets', 'All Psets');
    menu.querySelectorAll('.qcp-pset-cb').forEach((cb) => cb.addEventListener('change', onPsetChange));
  }
  function onPsetChange(e) {
    const menu = $('tbPsetMenu');
    const all = menu.querySelector('.qcp-pset-cb[value="ALL"]');
    if (e.target.value === 'ALL' && e.target.checked) {
      menu.querySelectorAll('.qcp-pset-cb').forEach((cb) => { if (cb.value !== 'ALL') cb.checked = false; });
      selectedPsets = ['ALL'];
    } else {
      if (all) all.checked = false;
      selectedPsets = Array.from(menu.querySelectorAll('.qcp-pset-cb:checked')).map((cb) => cb.value).filter((v) => v !== 'ALL');
      if (selectedPsets.length === 0) { if (all) all.checked = true; selectedPsets = ['ALL']; }
    }
    renderPsetBtnText();
    const c = $('tbClassSelect').value;
    if (c) { audit.showClass(c, currentPsets()); showTable(); }
  }
  function renderPsetBtnText() {
    const el = $('tbPsetBtnText');
    if (!el) return;
    el.textContent = selectedPsets.includes('ALL')
      ? i18n('tbAllPsets', 'All Psets')
      : i18n('tbNPsets', '{n} Pset(s)', { n: selectedPsets.length });
  }
  document.addEventListener('languageLoaded', () => { if (typeof selectedPsets !== 'undefined' && !selectedPsets.includes('ALL')) renderPsetBtnText(); });
  $('tbPsetBtn') && $('tbPsetBtn').addEventListener('click', () => $('tbPsetMenu').classList.toggle('hidden'));
  document.addEventListener('click', (e) => {
    if (e.target?.closest?.('[data-theme-toggle], #theme-toggle')) return;
    const w = $('tbPsetWrapper'); if (w && !w.contains(e.target)) $('tbPsetMenu').classList.add('hidden');
    const em = $('exportMenuOptions'); const eb = $('btnExportMenu');
    if (em && eb && !eb.parentElement.contains(e.target)) em.classList.add('hidden');
    const ab = $('btnAddProperty');
    if (ab && !ab.parentElement.contains(e.target)) closeAddProperty();
  });

  // ---- class select ----
  $('tbClassSelect') && $('tbClassSelect').addEventListener('change', (e) => {
    const c = e.target.value; if (!c) return;
    buildPsetMenu(c);
    audit.showClass(c, currentPsets());
    showTable();
  });

  // ---- rules ----
  // A rejected file leaves the loaded rules and results unchanged (the audit
  // only commits a validated rule set). The overlay always closes, the reason
  // is shown, and the input is cleared so the same file can be chosen again.
  $('rulesInput') && $('rulesInput').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    if (!(await ensureParsed())) return;
    $('dashboard-loader') && $('dashboard-loader').classList.replace('hidden', 'flex');
    try {
      await audit.loadRulesFile(f);
    } catch (err) {
      log(i18n('qcpStRulesFailed', 'Rules load failed: {msg}', { msg: err.message }), 'error');
      qcpAcknowledge(err.message, i18n('qcpRulesRejectedTitle', 'Rules file not loaded'), i18n('qcpOk', 'OK'));
      return;
    } finally {
      $('dashboard-loader') && $('dashboard-loader').classList.replace('flex', 'hidden');
    }
    const enable = (id) => { if ($(id)) $(id).disabled = false; };
    ['btnRunGlobalInspection', 'btnToggleRules', 'btnToggleQCheck', 'btnExportMenu', 'btnClearFilters', 'btnToggleEdit'].forEach(enable);
    syncRulesUi();
    const c = $('tbClassSelect').value; if (c) { audit.showClass(c, currentPsets()); showTable(); }
  });

  // Rules button label and status badges follow the loaded rules.
  function syncRulesUi() {
    const rs = audit.ruleSet;
    if ($('tbRulesText')) $('tbRulesText').textContent = rs ? rs.format : i18n('tbLoadRules', 'Load Rules');
    if ($('editor-rules-status')) $('editor-rules-status').classList.toggle('hidden', !rs);
    // legacy rows or a versioned companion both count as QCheck rules
    const hasQcheck = !!(rs && (rs.qcheckRules?.length || rs.companion));
    if ($('editor-qcheck-status')) $('editor-qcheck-status').classList.toggle('hidden', !hasQcheck);
  }

  // ---- Quality Report rule rows (rendered by qcp-dashboard ruleResultsHtml) ----
  // Class chip: open the explorer on that class, filtered to the rule.
  // Select / Isolate: the rule's failing objects in 3D. x: remove one rules file.
  $('quality-report-section') && $('quality-report-section').addEventListener('click', (e) => {
    const clear = e.target.closest('[data-rules-clear]');
    if (clear) { audit.clearRules(clear.dataset.rulesClear); syncRulesUi(); applyFindingsFilter(); return; }
    const row = e.target.closest('[data-rule-key]');
    if (!row) return;
    const cls = e.target.closest('[data-rule-class]');
    const act = e.target.closest('[data-rule-act]');
    if (cls) showRuleInExplorer(row.dataset.ruleKey, cls.dataset.ruleClass);
    else if (act) audit.showRuleIn3D(row.dataset.ruleKey, act.dataset.ruleAct).catch((err) => console.warn('[qcp] rule 3D action failed', err));
  });

  async function showRuleInExplorer(ruleKey, className) {
    await showExplorer();
    const sel = $('tbClassSelect');
    if (sel) sel.value = className;
    buildPsetMenu(className);
    await audit.showClass(className, currentPsets());
    showTable();
    findingsSel = { sources: [], severities: [], ruleKeys: [ruleKey] };
    applyFindingsFilter();
  }

  // ---- Findings filter (explorer toolbar) ----
  // Rows limited to objects with findings of the ticked sources, severities
  // and rules. Nothing ticked = no filter. Lives until cleared or replaced.
  let findingsSel = { sources: [], severities: [], ruleKeys: [] };
  let findingsMenu = null;
  const findingsActive = () => !!(findingsSel.sources.length || findingsSel.severities.length || findingsSel.ruleKeys.length);
  function applyFindingsFilter() {
    const ev = audit.evidence;
    // rules that no longer exist (new rules file) drop out of the filter
    if (ev) findingsSel.ruleKeys = findingsSel.ruleKeys.filter((k) => ev.rules.some((r) => r.key === k));
    const active = findingsActive() && !!ev;
    const ids = active ? matchingKeys(ev, findingsSel) : null;
    audit.table.setEvidenceFilter(ids, active ? 'findings' : '');
    const btn = $('btnFindings');
    if (btn) {
      btn.disabled = !(ev && ev.rules.length);
      paintToggle(btn, active);
    }
    if ($('tbFindingsText')) $('tbFindingsText').textContent = active
      ? i18n('qcpFindingsCount', 'Findings ({n})', { n: ids.size })
      : i18n('tbFindings', 'Findings');
  }
  window.addEventListener('qcp-evidence-changed', () => {
    applyFindingsFilter();
    if (findingsMenu) { closeFindingsMenu(); }
  });
  // Findings menu position (Q1, 2026-11-30): below the button when it fits,
  // otherwise on the side with more room, never taller than that room, so the
  // actions at its bottom stay reachable on short windows (it scrolls inside).
  function findingsMenuPlacement(btnRect, contentHeight, viewportHeight) {
    const GAP = 4, EDGE = 8, CAP = 384; // CAP = the menu's max-h-96
    const below = viewportHeight - btnRect.bottom - GAP - EDGE;
    const above = btnRect.top - GAP - EDGE;
    const wanted = Math.min(contentHeight, CAP);
    if (wanted <= below || below >= above) {
      return { top: btnRect.bottom + GAP, maxHeight: Math.max(0, Math.min(CAP, below)) };
    }
    const maxHeight = Math.min(CAP, above);
    return { top: btnRect.top - GAP - Math.min(wanted, maxHeight), maxHeight };
  }
  function closeFindingsMenu() {
    if (!findingsMenu) return;
    findingsMenu.remove();
    findingsMenu = null;
    document.removeEventListener('mousedown', closeFindingsMenu._outside);
  }
  function openFindingsMenu() {
    if (findingsMenu) { closeFindingsMenu(); return; }
    const ev = audit.evidence;
    const btn = $('btnFindings');
    if (!ev || !btn) return;
    const menu = document.createElement('div');
    menu.dataset.viewerTheme = '';
    menu.dataset.viewerDataTheme = '';
    menu.className = 'fixed z-[300] w-80 max-h-96 overflow-y-auto scrollbar-thin bg-white border border-slate-300 rounded-md shadow-xl p-1.5 text-xs flex flex-col gap-0.5';
    const head = (text) => { const h = document.createElement('div'); h.className = 'px-1.5 pt-1.5 pb-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-400'; h.textContent = text; menu.appendChild(h); };
    const box = (group, value, label) => {
      const row = document.createElement('label');
      row.className = 'flex items-center gap-2 px-1.5 py-1 hover:bg-slate-50 rounded cursor-pointer';
      const input = document.createElement('input');
      input.type = 'checkbox'; input.className = 'accent-blue-600 shrink-0';
      input.checked = findingsSel[group].includes(value);
      input.addEventListener('change', () => {
        const set = new Set(findingsSel[group]);
        if (input.checked) set.add(value); else set.delete(value);
        findingsSel = { ...findingsSel, [group]: [...set] };
        applyFindingsFilter();
      });
      const span = document.createElement('span'); span.className = 'truncate'; span.textContent = label; span.title = label;
      row.appendChild(input); row.appendChild(span); menu.appendChild(row);
    };
    const counts = (pred) => new Set(ev.findings.filter(pred).map((f) => evidenceKey(f.modelId, f.expressId))).size;
    head(i18n('qcpFindingsSource', 'Source'));
    box('sources', 'ids', 'IDS (' + counts((f) => f.source === 'ids') + ')');
    box('sources', 'qcheck', 'QCheck (' + counts((f) => f.source === 'qcheck') + ')');
    head(i18n('qcpFindingsSeverity', 'Severity'));
    for (const [sev, key, fb] of [['error', 'qcpSeverityError', 'Error'], ['warning', 'qcpSeverityWarning', 'Warning'], ['info', 'qcpSeverityInfo', 'Info']])
      box('severities', sev, i18n(key, fb) + ' (' + counts((f) => f.severity === sev) + ')');
    head(i18n('qcpFindingsRules', 'Rules'));
    for (const rule of ev.rules.filter((r) => r.elementCount))
      box('ruleKeys', rule.key, (rule.source === 'ids' ? 'IDS · ' : 'QCheck · ') + rule.label + ' (' + rule.elementCount + ')');
    const actions = document.createElement('div');
    actions.className = 'flex flex-wrap gap-1 border-t border-slate-100 mt-1 pt-1.5 px-1';
    const action = (label, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'px-2 py-1 rounded border border-slate-300 hover:border-accent hover:text-accent'; b.textContent = label; b.addEventListener('click', fn); actions.appendChild(b); };
    action(i18n('qcpFindingsIsolate', 'Isolate in 3D'), () => { audit.viewer?.isolateGroups(audit.filterGroups(findingsSel)); });
    action(i18n('qcpFindingsShowAll', 'Show all in 3D'), () => { audit.viewer?.showAllModels(); });
    action(i18n('qcpFindingsClear', 'Clear'), () => { findingsSel = { sources: [], severities: [], ruleKeys: [] }; applyFindingsFilter(); closeFindingsMenu(); });
    menu.appendChild(actions);
    document.body.appendChild(menu);
    const rect = btn.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8)) + 'px';
    const place = findingsMenuPlacement(rect, menu.scrollHeight, window.innerHeight);
    menu.style.top = place.top + 'px';
    menu.style.maxHeight = place.maxHeight + 'px';
    findingsMenu = menu;
    closeFindingsMenu._outside = (e) => { if (!menu.contains(e.target) && !btn.contains(e.target)) closeFindingsMenu(); };
    setTimeout(() => document.addEventListener('mousedown', closeFindingsMenu._outside), 0);
  }
  $('btnFindings') && $('btnFindings').addEventListener('click', (e) => { e.stopPropagation(); openFindingsMenu(); });

  // Findings in the properties panel of the selected element.
  import('./qcp-infopanel.js')
    .then((m) => m.initQcpInfoPanel(audit))
    .catch((err) => console.warn('[qcp] findings panel unavailable', err));

  $('btnRunGlobalInspection') && $('btnRunGlobalInspection').addEventListener('click', () => {
    $('dashboard-loader') && $('dashboard-loader').classList.replace('hidden', 'flex');
    requestAnimationFrame(() => {
      audit.rerunInspection(); // re-apply current rules + run the full analysis
      $('dashboard-loader') && $('dashboard-loader').classList.replace('flex', 'hidden');
    });
  });

  // Spatial Integrity card, rules-free analysis (no IDS / QCheck needed).
  $('btnRunIntegrity') && $('btnRunIntegrity').addEventListener('click', async () => {
    const btn = $('btnRunIntegrity');
    btn.disabled = true;
    $('dashboard-loader') && $('dashboard-loader').classList.replace('hidden', 'flex');
    try {
      if (await ensureParsed()) audit.runIntegrityOnly();
    } catch (err) {
      console.warn('[qcp] integrity analysis failed', err);
    }
    $('dashboard-loader') && $('dashboard-loader').classList.replace('flex', 'hidden');
    btn.disabled = false;
  });

  // ---- toolbar controls ----
  $('global-search') && $('global-search').addEventListener('input', (e) => audit.table.setSearch(e.target.value));
  $('btnClearFilters') && $('btnClearFilters').addEventListener('click', () => {
    audit.table.clearFilters();
    findingsSel = { sources: [], severities: [], ruleKeys: [] };
    applyFindingsFilter();
    if ($('global-search')) $('global-search').value = '';
    if (issuesOnly) { issuesOnly = false; audit.table.setFilterIssuesOnly(false); paintToggle($('btnFilterIssues'), false); }
  });
  $('btnUndo') && $('btnUndo').addEventListener('click', () => audit.undo());
  $('btnRedo') && $('btnRedo').addEventListener('click', () => audit.redo());

  // Keyboard undo/redo. Only acts in edit mode and never while focus is in a
  // text field or an open cell editor (so native text undo keeps working).
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    if (!audit || !audit.table || !audit.table.editable) return;
    const t = e.target, tag = t && t.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable)) return;
    const k = (e.key || '').toLowerCase();
    if (k === 'z' && !e.shiftKey) {
      if ($('btnUndo') && !$('btnUndo').disabled) { e.preventDefault(); audit.undo(); }
    } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
      if ($('btnRedo') && !$('btnRedo').disabled) { e.preventDefault(); audit.redo(); }
    }
  });

  // Acknowledge modal: blocks until the user clicks the button (or Enter/Esc).
  let editWarnShown = false;
  function qcpAcknowledge(msg, title = 'Notice', btnLabel = 'I understand') {
    let ov = $('qcp-modal');
    if (!ov) {
      ov = document.createElement('div');
      ov.id = 'qcp-modal';
      ov.dataset.viewerTheme = '';
      ov.dataset.viewerDataTheme = '';
      ov.className = 'fixed inset-0 z-[9999] hidden items-center justify-center bg-black/40 backdrop-blur-sm';
      ov.innerHTML =
        '<div role="dialog" aria-modal="true" aria-labelledby="qcp-modal-title" class="w-[min(92vw,420px)] bg-white rounded-xl shadow-2xl border border-slate-200 p-5">' +
        '<div class="flex items-start gap-3">' +
        '<div class="shrink-0 mt-0.5 w-9 h-9 rounded-full bg-amber-50 flex items-center justify-center"><i data-lucide="alert-triangle" class="w-5 h-5 text-amber-500"></i></div>' +
        '<div class="flex-1 min-w-0"><h3 id="qcp-modal-title" class="text-sm font-semibold text-slate-800"></h3><p id="qcp-modal-msg" class="mt-1 text-[13px] leading-relaxed text-slate-600 whitespace-pre-line"></p></div>' +
        '</div>' +
        '<div class="mt-5 flex justify-end"><button id="qcp-modal-ok" class="px-4 py-2 rounded-lg bg-accent text-white text-sm font-medium hover:opacity-90 transition">' + btnLabel + '</button></div>' +
        '</div>';
      document.body.appendChild(ov);
    }
    $('qcp-modal-title').textContent = title;
    $('qcp-modal-msg').textContent = msg;
    $('qcp-modal-ok').textContent = btnLabel;
    if (window.lucide) window.lucide.createIcons();
    const onKey = (e) => {
      if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    };
    const close = () => {
      ov.classList.add('hidden'); ov.classList.remove('flex');
      document.removeEventListener('keydown', onKey, true);
    };
    $('qcp-modal-ok').onclick = close;
    ov.classList.remove('hidden'); ov.classList.add('flex');
    document.addEventListener('keydown', onKey, true);
    setTimeout(() => { const b = $('qcp-modal-ok'); if (b) b.focus(); }, 0);
  }

  let rulesActive = true, qcheckActive = true, editActive = false, issuesOnly = false;
  function paintToggle(btn, on) { if (!btn) return; btn.classList.toggle('bg-accent', on); btn.classList.toggle('text-white', on); btn.classList.toggle('border-accent', on); }
  $('btnToggleRules') && $('btnToggleRules').addEventListener('click', () => { rulesActive = !rulesActive; audit.setRulesActive(rulesActive); paintToggle($('btnToggleRules'), rulesActive); });
  $('btnToggleQCheck') && $('btnToggleQCheck').addEventListener('click', () => { qcheckActive = !qcheckActive; audit.setQcheckActive(qcheckActive); paintToggle($('btnToggleQCheck'), qcheckActive); });
  paintToggle($('btnToggleRules'), true); paintToggle($('btnToggleQCheck'), true);

  document.addEventListener('languageLoaded', () => {
    const tx = $('textToggleEdit');
    if (tx && editActive) tx.textContent = i18n('tbEditing', 'Editing');
  });
  $('btnToggleEdit') && $('btnToggleEdit').addEventListener('click', () => {
    editActive = !editActive; audit.setEditable(editActive);
    const ic = $('iconToggleEditWrapper'), tx = $('textToggleEdit');
    if (ic) ic.innerHTML = `<i data-lucide="${editActive ? 'lock-open' : 'lock'}" class="w-4 h-4 mr-1.5 ${editActive ? 'text-accent' : 'text-slate-400'}"></i>`;
    if (tx) tx.textContent = editActive ? i18n('tbEditing', 'Editing') : i18n('tbEdit', 'Edit');
    if ($('btnAddProperty')) $('btnAddProperty').disabled = !editActive;
    if ($('btnImportExcel')) $('btnImportExcel').disabled = !editActive;
    if (!editActive) closeAddProperty();
    if (window.lucide) window.lucide.createIcons();
    if (editActive && !editWarnShown) {
      editWarnShown = true;
      qcpAcknowledge('Table edits are not reflected in the 3D viewer. Save the audited IFC and load it again to see the changes in 3D.', 'Edit mode enabled');
    }
  });

  // ---- P21: Add property (new column in the current class, edit mode only) ----
  const ADD_PROBLEMS = {
    'no-class': ['tbAddPropertyNoClass', 'Pick an IFC class first.'],
    federated: ['tbAddPropertyFederated', 'Several models are shown, so the table is read-only.'],
    names: ['tbAddPropertyNames', 'Enter a property set and a property name.'],
    attributes: ['tbAddPropertyAttributes', 'Attributes are fixed by the IFC schema. Use a property set.'],
    set: ['tbAddPropertyLockedSet', 'This property set is protected (quantities and similar sets).'],
    name: ['tbAddPropertyLockedName', 'This property name is protected (geometry, levels and similar names).'],
    exists: ['tbAddPropertyExists', 'This column is already in the table.'],
  };
  function addPropertyMsg(text) {
    const m = $('addPropertyMsg'); if (!m) return;
    m.textContent = text || ''; m.classList.toggle('hidden', !text);
  }
  function closeAddProperty() {
    const menu = $('addPropertyMenu'); if (menu) menu.classList.add('hidden');
    addPropertyMsg('');
  }
  function openAddProperty() {
    const menu = $('addPropertyMenu'); if (!menu) return;
    const cols = audit.table?.state?.columns || [];
    const sets = [...new Set(cols.filter((c) => c.includes(':::')).map((c) => c.split(':::')[0]))]
      .filter((p) => p !== 'Attributes').sort((a, b) => a.localeCompare(b));
    const list = $('addPropertySetList');
    if (list) list.innerHTML = sets.map((p) => `<option value="${p.replace(/"/g, '&quot;')}"></option>`).join('');
    addPropertyMsg('');
    menu.classList.remove('hidden');
    setTimeout(() => $('addPropertySet')?.focus(), 0);
  }
  function submitAddProperty() {
    const pset = $('addPropertySet')?.value || '', name = $('addPropertyName')?.value || '';
    const res = audit.table ? audit.table.addColumn(pset, name) : { problem: 'no-class' };
    if (res.problem) { addPropertyMsg(i18n(...(ADD_PROBLEMS[res.problem] || ['tbAddPropertyNames', res.problem]))); return; }
    $('addPropertyName').value = '';
    closeAddProperty();
    log(i18n('tbAddPropertyDone', 'New column {key}. It is written when you save.', { key: res.key.replace(':::', '.') }), 'info');
  }
  $('btnAddProperty') && $('btnAddProperty').addEventListener('click', (e) => {
    e.stopPropagation();
    if ($('addPropertyMenu').classList.contains('hidden')) openAddProperty(); else closeAddProperty();
  });
  $('addPropertyOk') && $('addPropertyOk').addEventListener('click', submitAddProperty);
  $('addPropertyCancel') && $('addPropertyCancel').addEventListener('click', closeAddProperty);
  $('addPropertyMenu') && $('addPropertyMenu').addEventListener('keydown', (e) => {
    e.stopPropagation(); // typing never reaches the table or viewer shortcuts
    if (e.key === 'Enter') { e.preventDefault(); submitAddProperty(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeAddProperty(); }
  });

  // ---- P21 N3: Import Excel (values land in the table as one undo step) ----
  const LOCK_REASON = {
    attributes: ['tbImportLockAttributes', 'attributes'], set: ['tbImportLockSet', 'protected set'],
    name: ['tbImportLockName', 'protected name'],
  };
  function importReportText(r, applied, cls) {
    const out = [i18n('tbImportFound', 'Rows found in {cls}: {matched} of {elements}.', { matched: r.matched, elements: r.elements, cls })];
    out.push(applied
      ? i18n('tbImportApplied', 'Values set: {values} on {changed} elements. New columns: {cols}. Undo reverts the import.', { values: applied, changed: r.changedElements, cols: r.newColumns })
      : i18n('tbImportNothing', 'No value differs from the table.'));
    if (r.otherClass) out.push(i18n('tbImportOtherClass', 'Rows of another class: {n}. Pick that class and import again.', { n: r.otherClass }));
    if (r.notFound.length) out.push(i18n('tbImportNotFound', 'Rows not in this model: {n}.', { n: r.notFound.length }));
    if (r.duplicate.length) out.push(i18n('tbImportDuplicate', 'Rows skipped, Global ID used twice and no Element ID: {n}.', { n: r.duplicate.length }));
    if (r.noId) out.push(i18n('tbImportNoId', 'Rows skipped, no Global ID or Element ID: {n}.', { n: r.noId }));
    if (r.lockedColumns.length) {
      const list = r.lockedColumns.map((c) => `${c.pset}.${c.name} (${i18n(...(LOCK_REASON[c.reason] || ['tbImportLockSet', c.reason]))})`).join(', ');
      out.push(i18n('tbImportLocked', 'Changed values in protected columns, not imported: {list}.', { list }));
    }
    if (r.skippedSheets.length) out.push(i18n('tbImportSkipped', 'Sheets without Global ID or Element ID: {list}.', { list: r.skippedSheets.join(', ') }));
    return out.join('\n');
  }
  async function importExcel(file) {
    const title = i18n('tbImportTitle', 'Import Excel');
    const ok = i18n('qcpOk', 'OK');
    try {
      const XLSX = globalThis.XLSX;
      const t = audit.table;
      if (!XLSX) throw new Error(i18n('tbImportNoReader', 'The Excel reader is not loaded.'));
      if (!t?.state?.className) throw new Error(i18n('tbAddPropertyNoClass', 'Pick an IFC class first.'));
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const plan = t.planImport(wb, XLSX);
      if (!plan) throw new Error(i18n('tbAddPropertyFederated', 'Several models are shown, so the table is read-only.'));
      const applied = t.applyImport(plan);
      const text = importReportText(plan.report, applied, t.state.className);
      log(`${file.name}: ${text.split('\n').slice(0, 2).join(' ')}`, applied ? 'info' : 'warn');
      qcpAcknowledge(text, title, ok);
    } catch (err) {
      qcpAcknowledge(i18n('tbImportFailed', 'The file could not be read: {msg}', { msg: err?.message || String(err) }), title, ok);
    }
  }
  $('btnImportExcel') && $('btnImportExcel').addEventListener('click', () => { if (editActive) $('importExcelInput')?.click(); });
  $('importExcelInput') && $('importExcelInput').addEventListener('change', (e) => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (f) importExcel(f);
  });

  $('btnFilterIssues') && $('btnFilterIssues').addEventListener('click', () => {
    issuesOnly = !issuesOnly; audit.table.setFilterIssuesOnly(issuesOnly); paintToggle($('btnFilterIssues'), issuesOnly);
  });

  // ---- export ----
  $('btnExportMenu') && $('btnExportMenu').addEventListener('click', (e) => { e.stopPropagation(); $('exportMenuOptions').classList.toggle('hidden'); });
  document.querySelectorAll('.export-format-btn').forEach((b) => b.addEventListener('click', () => {
    const fmt = b.dataset.format; $('exportMenuOptions').classList.add('hidden');
    const base = (audit.fileName || 'audit').replace(/\.ifc$/i, '');
    if (fmt === 'csv') audit.downloadCsv(`${base}.csv`);
    else audit.downloadXlsx(`${base}.${fmt}`); // xlsx / ods via SheetJS
  }));

  $('btnSaveTableIfc') && $('btnSaveTableIfc').addEventListener('click', () => {
    try {
      const base = (audit.fileName || 'model').replace(/\.ifc$/i, '');
      const text = audit.getModifiedIfc();
      if (!text) {
        const t = audit.table;
        const diag =
          'audit.model: ' + (audit.model ? 'set' : 'NULL') +
          ' | table.model: ' + (t && t.model ? 'set' : 'NULL') +
          ' | statements: ' + (t && t.model && t.model.statements ? t.model.statements.length : 'MISSING') +
          ' | entities: ' + (t && t.model && t.model.entities ? t.model.entities.size : 'n/a') +
          ' | edits: ' + (t && t.modifications ? t.modifications.size : 'n/a');
        console.warn('[qcp save] no IFC ->', diag);
        alert('No IFC available to export.\n\nState: ' + diag);
        return;
      }
      const blob = new Blob([text], { type: 'application/x-step' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = `${base}_audited.ifc`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      // P21 N4: new values the writer could not place (wrong value for the type, two sets with one name)
      const added = audit.table?.lastAdditionReport;
      if (added?.written) log(i18n('tbSaveAdded', 'New values written: {n}.', { n: added.written }), 'info');
      if (added?.refused?.length) {
        const list = added.refused.slice(0, 8).map((r) => `#${r.elementId ?? '?'} ${r.pset}.${r.name}`).join(', ');
        const more = added.refused.length > 8 ? ' ...' : '';
        qcpAcknowledge(i18n('tbSaveRefused', 'New values not written: {n} ({list}). Check the value fits the property type.', { n: added.refused.length, list: list + more }),
          i18n('tbSaveRefusedTitle', 'Some new values were not saved'), i18n('qcpOk', 'OK'));
      }
    } catch (err) {
      console.error('[qcp] save failed', err);
      alert('Save failed: ' + (err && err.message ? err.message : err));
    }
  });

  // ============ 3D VIEWER: DOCKED EXPLORER + HIGHLIGHT TOGGLE ============
  let explorerDocked = false;
  let outlinerOn = true;
  // Dock state and the shared bottom slot (P9 C2): docking claims the slot,
  // another panel's claim runs undockForOther, undocking releases it.
  // Returns the claim: it settles once the previous panel has undocked.
  function setExplorerDocked(on) {
    explorerDocked = on;
    $('qcp-btn-explorer-dock')?.classList.toggle('active', on);
    if (on) return Promise.resolve(window.__bottomDock?.claim?.('explorer', undockForOther));
    window.__bottomDock?.release?.('explorer');
    return Promise.resolve();
  }
  function undockForOther() {
    if (!explorerDocked) return;
    setExplorerDocked(false);
    if (viewerActive()) clearDock();
  }
  window.addEventListener('viewer-mode-changed', () => {
    hideAuditViews();
    setScrollLock(false);
    setExplorerDocked(false);
    $('editorSection')?.classList.remove('qcp-dock');
    $('qcp-btn-explorer-dock')?.removeAttribute('active');
  });

  const viewerActive = () => isVisible($('viewer-3d-section'));

  async function ensureExplorerClass() {
    if (!(await ensureParsed())) return;
    if (!audit.currentClass) {
      const sel = $('tbClassSelect');
      const opt = sel && Array.from(sel.options).find((o) => o.value);
      if (opt) { sel.value = opt.value; buildPsetMenu(opt.value); audit.showClass(opt.value, currentPsets()); }
    }
    showTable();
  }
  async function applyDock() {
    const tb = $('compact-toolbar'), ed = $('editorSection');
    if (tb) { tb.classList.remove('hidden'); tb.classList.add('flex'); tb.style.display = 'flex'; }
    if (ed) { ed.classList.remove('hidden'); ed.classList.add('flex'); ed.style.display = 'flex'; ed.classList.add('qcp-dock'); }
    $('qcp-dock-close')?.classList.remove('hidden'); // docked only, never on the full page
    renderQcpModelsLabel();
    await ensureExplorerClass();
    requestAnimationFrame(() => { audit.table.resize(); window.dispatchEvent(new Event('resize')); });
  }
  function clearDock() {
    const tb = $('compact-toolbar'), ed = $('editorSection');
    if (ed) { ed.classList.remove('qcp-dock'); ed.style.display = 'none'; ed.classList.add('hidden'); ed.classList.remove('flex'); }
    if (tb) { tb.style.display = 'none'; tb.classList.add('hidden'); tb.classList.remove('flex'); }
    $('qcp-dock-close')?.classList.add('hidden');
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  }

  // Robust hide: whenever a built-in section becomes visible, hide the
  // dashboard always, and the explorer unless it's intentionally docked
  // under the 3D viewer. Decoupled from main.js listener ordering.
  const observed = ['top-intro-section', 'viewer-3d-section', 'tree-inspector-section'].map((id) => $(id)).filter(Boolean);
  if (observed.length && 'MutationObserver' in window) {
    const obs = new MutationObserver(() => {
      if (!(isVisible($('top-intro-section')) || isVisible($('viewer-3d-section')) || isVisible($('tree-inspector-section')))) return;
      const qs = $('quality-report-section');
      if (qs) { qs.style.display = 'none'; qs.classList.add('hidden'); qs.classList.remove('flex'); }
      $('nav-quality') && $('nav-quality').classList.remove('active');
      $('nav-explorer') && $('nav-explorer').classList.remove('active');
      if (viewerActive() && explorerDocked) applyDock();
      else clearDock();
    });
    observed.forEach((el) => obs.observe(el, { attributes: true, attributeFilter: ['class', 'style'] }));
  }

  $('qcp-btn-explorer-dock') && $('qcp-btn-explorer-dock').addEventListener('click', async () => {
    const on = !explorerDocked;
    // the previous bottom panel undocks before this one takes the space
    await setExplorerDocked(on);
    if (viewerActive() && explorerDocked === on) { on ? applyDock() : clearDock(); }
  });

  // close button of the docked explorer: same as turning the dock button off
  $('qcp-dock-close')?.addEventListener('click', () => {
    if (!explorerDocked) return;
    setExplorerDocked(false);
    clearDock();
  });

  $('qcp-btn-outliner') && $('qcp-btn-outliner').addEventListener('click', () => {
    outlinerOn = !outlinerOn;
    $('qcp-btn-outliner').classList.toggle('active', outlinerOn);
    audit.setHighlight3D(outlinerOn); // show/hide non-compliant element coloring
  });
  $('qcp-btn-outliner') && $('qcp-btn-outliner').classList.add('active'); // default on

  // ---- docked explorer: drag-to-resize height ----
  (function () {
    const handle = $('qcp-dock-resizer'), ed = $('editorSection');
    if (!handle || !ed) return;
    let startY = 0, startH = 0, dragging = false;
    handle.addEventListener('pointerdown', (e) => {
      if (!ed.classList.contains('qcp-dock')) return;
      dragging = true; startY = e.clientY; startH = ed.getBoundingClientRect().height;
      try { handle.setPointerCapture(e.pointerId); } catch (_) { }
      e.preventDefault();
    });
    window.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const h = Math.max(160, Math.min(window.innerHeight * 0.85, startH + (startY - e.clientY)));
      ed.style.setProperty('--qcp-dock-h', h + 'px');
    });
    window.addEventListener('pointerup', (e) => {
      if (!dragging) return;
      dragging = false;
      try { handle.releasePointerCapture(e.pointerId); } catch (_) { }
      requestAnimationFrame(() => { audit.table.resize(); window.dispatchEvent(new Event('resize')); });
    });
  })();

  return { audit, ensureParsed };
}

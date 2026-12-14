// coo-boot.js: page controller of the coordination features.
//
// Role: starts the coordination data layers and wires the Issue Management,
// Model Coordination (clash) and Model Relationships sections to the page.
// Contract: two calls, each once.
//   startCooLayers()   at page start, before External Data loads. main.js
//                      reads window.__cooProject, so the project layer goes first.
//   initCooSections()  after the markup exists. It does not need External
//                      Data: the page calls it whether or not that started.
// Exposes:  window.__issuesHideSection, __clsHideSection, __relHideSection
//           (main.js calls them when it shows a built-in section).
// Reads:    window.__extHideSection (optional), __openModelsSettings,
//           __clsToggleReview, lucide; clashSection.__clsMode (P10 A9b:
//           Clash Review opens the Structure review in Structure check
//           mode). Starts aln-dock.js (Structure check bottom panel).
// State:    private to initCooSections: issuesBoardInit, clashInit, relInit
//           (each panel module is loaded on first use).
// Listens:  clicks on nav and toolbar buttons; two MutationObservers on the
//           three built-in sections. All for the page lifetime.
// Rule:     a failing layer or panel import is logged and never stops the rest.

import { initCooProjectPanel } from './coo-project-panel.js';
import { setScrollLock, enterAuditLayout, hideAppSections, hideAuditPeers, isVisible } from './viewer-layout.js';
import { initAlnDock } from './aln-dock.js';

export const COO_BOOT_BUILD = 3; // v3: Clash Review follows the Clash / Structure check mode; Structure check bottom panel (aln-dock.js, P10 A9b); v2: no longer needs External Data to have started; v1: moved out of the page, no behaviour change

const $ = (id) => document.getElementById(id);

// Start the coordination data layers. Each one loads on its own.
export function startCooLayers() {
  // coordination: project layer first (main.js reads window.__cooProject)
  import('./coo-project.js')
    .then((m) => m.initCooProjects())
    .catch((err) => { console.warn('[coo] project layer init failed', err); return null; });

  // coordination: BCF data core (persistence + queries); the docked
  // panel (coo-bcf-panel.js) and the Issue Management section
  // (coo-bcf-board.js) render on top of it
  import('./coo-bcf.js')
    .then((m) => {
      const tryInit = (n) => {
        if (m.initBcfCore()) return;
        if (n < 20) setTimeout(() => tryInit(n + 1), 500);
        else console.warn('[coo] bcf core: engine context never became ready');
      };
      tryInit(0);
    })
    .catch((err) => console.warn('[coo] bcf module init failed', err));

  // issue management: docked right panel in the 3D viewer
  import('./coo-bcf-panel.js')
    .then((m) => m.initBcfDock({ buttonId: 'coo-btn-bcf' }))
    .catch((err) => console.warn('[coo] bcf dock init failed', err));

  // Model Compare (coo-btn-diff, nav-compare, window.__cooDiff) is wired by
  // coo-diff-boot.js since P9 C6.

  // coordination: model position panel (left dock; opened from
  // Settings > Models > "Reposition models" — no toolbar button)
  import('./coo-position.js')
    .catch((err) => console.warn('[coo] position module init failed', err));

  // coordination: loaded-models panel (independent of the ext overlay)
  // "Loaded models" button opens the Settings modal on the Models tab
  // (the models list now lives inside Settings, reusing its centered panel)
  {
    const mb = document.getElementById('v3d-btn-models');
    mb && mb.addEventListener('click', () => window.__openModelsSettings?.());
  }
}

// Wire the Issues, Clash and Relationships sections and the project block.
export function initCooSections() {
  const navExt = $('nav-external');

  // ---- Issue Management section (BCF board) ----
  const navIssuesBtn = $('nav-issues');
  const issuesSection = $('issuesSection');
  let issuesBoardInit = false;
  function hideIssuesSection() {
    if (!issuesSection) return;
    issuesSection.classList.add('hidden');
    issuesSection.classList.remove('flex');
    issuesSection.style.display = '';
    navIssuesBtn && navIssuesBtn.classList.remove('active');
  }
  window.__issuesHideSection = hideIssuesSection;
  async function showIssues() {
    if (!navIssuesBtn || navIssuesBtn.disabled || !issuesSection) return;
    hideAppSections();
    enterAuditLayout();
    setScrollLock(true);
    hideAuditPeers();
    if (window.__extHideSection) window.__extHideSection();
    if (window.__clsHideSection) window.__clsHideSection();
    if (window.__relHideSection) window.__relHideSection();
    if (!issuesBoardInit) {
      issuesBoardInit = true;
      try {
        const m = await import('./coo-bcf-board.js');
        m.initBcfBoard(issuesSection);
      } catch (err) { console.warn('[coo] issue board init failed', err); }
    }
    // issues may have been created/edited since the last visit
    if (issuesSection.__bcfBoardRender) issuesSection.__bcfBoardRender();
    issuesSection.classList.remove('hidden');
    issuesSection.classList.add('flex');
    issuesSection.style.display = 'flex';
    ['nav-setup', 'nav-tree', 'nav-viewer', 'nav-quality', 'nav-explorer', 'nav-external']
      .forEach((id) => $(id) && $(id).classList.remove('active'));
    navIssuesBtn.classList.add('active');
    if (window.lucide) window.lucide.createIcons();
  }
  navIssuesBtn && navIssuesBtn.addEventListener('click', showIssues);

  // ---- Project information + contacts (setup page block) ----
  initCooProjectPanel();

  // ---- Model Coordination section (clash matrix) ----
  const navClashBtn = $('nav-clash');
  const clashSection = $('clashSection');
  let clashInit = false;
  async function ensureClashPanel() {
    if (clashInit) return;
    clashInit = true;
    try {
      const m = await import('./cls-panel.js');
      m.initClsPanel(clashSection);
    } catch (err) { console.warn('[cls] panel init failed', err); }
  }
  function hideClashSection() {
    if (!clashSection) return;
    clashSection.classList.add('hidden');
    clashSection.classList.remove('flex');
    clashSection.style.display = '';
    navClashBtn && navClashBtn.classList.remove('active');
  }
  window.__clsHideSection = hideClashSection;
  async function showClash() {
    if (!navClashBtn || navClashBtn.disabled || !clashSection) return;
    hideAppSections();
    enterAuditLayout();
    setScrollLock(true);
    hideAuditPeers();
    if (window.__extHideSection) window.__extHideSection();
    if (window.__issuesHideSection) window.__issuesHideSection();
    if (window.__relHideSection) window.__relHideSection();
    await ensureClashPanel();
    if (clashSection.__clsPanelRender) clashSection.__clsPanelRender();
    clashSection.classList.remove('hidden');
    clashSection.classList.add('flex');
    clashSection.style.display = 'flex';
    ['nav-setup', 'nav-tree', 'nav-viewer', 'nav-quality', 'nav-explorer', 'nav-external', 'nav-issues', 'nav-rel']
      .forEach((id) => $(id) && $(id).classList.remove('active'));
    navClashBtn.classList.add('active');
    if (window.lucide) window.lucide.createIcons();
  }
  navClashBtn && navClashBtn.addEventListener('click', showClash);

  // ---- Model Relationships section ----
  const navRelBtn = $('nav-rel');
  const relSection = $('relSection');
  let relInit = false;
  async function ensureRelPanel() {
    if (relInit) return;
    relInit = true;
    try {
      const m = await import('./rel-panel.js');
      m.initRelPanel(relSection);
    } catch (err) { console.warn('[rel] panel init failed', err); }
  }
  function hideRelSection() {
    if (!relSection) return;
    relSection.classList.add('hidden');
    relSection.classList.remove('flex');
    relSection.style.display = '';
    navRelBtn && navRelBtn.classList.remove('active');
  }
  window.__relHideSection = hideRelSection;
  async function showRel() {
    if (!navRelBtn || navRelBtn.disabled || !relSection) return;
    hideAppSections();
    enterAuditLayout();
    setScrollLock(true);
    hideAuditPeers();
    if (window.__extHideSection) window.__extHideSection();
    if (window.__issuesHideSection) window.__issuesHideSection();
    if (window.__clsHideSection) window.__clsHideSection();
    await ensureRelPanel();
    if (relSection.__relPanelRender) relSection.__relPanelRender();
    relSection.classList.remove('hidden');
    relSection.classList.add('flex');
    relSection.style.display = 'flex';
    ['nav-setup', 'nav-tree', 'nav-viewer', 'nav-quality', 'nav-explorer', 'nav-external', 'nav-issues', 'nav-clash']
      .forEach((id) => $(id) && $(id).classList.remove('active'));
    navRelBtn.classList.add('active');
    if (window.lucide) window.lucide.createIcons();
  }
  navRelBtn && navRelBtn.addEventListener('click', showRel);

  // toolbar toggle for the Clash Review left panel (Additional tools)
  const clsReviewBtn = $('cls-btn-review');
  if (clsReviewBtn) {
    clsReviewBtn.addEventListener('click', async () => {
      document.getElementById('v3d-tools-menu')?.classList.add('closed');
      await ensureClashPanel(); // panel may not have been opened yet
      // Structure check mode: the same button walks the findings (A9b)
      const modeApi = clashSection?.__clsMode;
      if (modeApi?.mode?.() === 'structure') {
        const panel = await modeApi.structurePanel();
        const on = panel ? await panel.toggleReview().catch((err) => { console.warn('[aln] review failed', err); return false; }) : false;
        clsReviewBtn.toggleAttribute('active', !!on);
        return;
      }
      const on = await (window.__clsToggleReview ? window.__clsToggleReview() : Promise.resolve(false));
      clsReviewBtn.toggleAttribute('active', !!on);
    });
    window.addEventListener('aln-review-toggled', (e) => clsReviewBtn.toggleAttribute('active', !!e.detail?.open));
  }
  // Structure check bottom panel (Additional tools, P10 A9b)
  try { initAlnDock({ ensureClashPanel, clashSection }); } catch (err) { console.warn('[aln] bottom panel failed to start', err); }
  {
    const builtins = ['top-intro-section', 'viewer-3d-section', 'tree-inspector-section']
      .map((id) => $(id)).filter(Boolean);
    if (builtins.length && 'MutationObserver' in window) {
      const obs = new MutationObserver(() => {
        if (builtins.some((el) => isVisible(el))) { hideClashSection(); hideRelSection(); }
      });
      builtins.forEach((el) => obs.observe(el, { attributes: true, attributeFilter: ['class', 'style'] }));
    }
    ['nav-quality', 'nav-explorer'].forEach((id) => $(id) &&
      $(id).addEventListener('click', () => { hideClashSection(); hideRelSection(); }));
    navExt && navExt.addEventListener('click', () => { hideClashSection(); hideRelSection(); });
    navIssuesBtn && navIssuesBtn.addEventListener('click', () => { hideClashSection(); hideRelSection(); });
  }
  // any built-in tab reappearing hides the board (same observer trick)
  {
    const builtins = ['top-intro-section', 'viewer-3d-section', 'tree-inspector-section']
      .map((id) => $(id)).filter(Boolean);
    if (builtins.length && 'MutationObserver' in window) {
      const obs = new MutationObserver(() => {
        if (builtins.some((el) => isVisible(el))) hideIssuesSection();
      });
      builtins.forEach((el) => obs.observe(el, { attributes: true, attributeFilter: ['class', 'style'] }));
    }
    ['nav-quality', 'nav-explorer'].forEach((id) => $(id) &&
      $(id).addEventListener('click', () => hideIssuesSection()));
    navExt && navExt.addEventListener('click', () => hideIssuesSection());
  }
}

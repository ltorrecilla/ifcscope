// ins-boot.js: page controller of Model Insights (P4 S5).
//
// Role: wires the two entries of Model Insights (D28) to one panel:
//   nav-insights      left-nav section, the dashboard on its own ("page")
//   ins-btn-dock      Additional tools item, bottom panel over the 3D view ("dock")
// Both use #insightsSection and the same ins-panel.js instance, so a
// switch keeps filters and collected data. Hidden on tablet (CSS in
// ins-panel.js) and undocked when tablet mode starts.
// Contract: initInsBoot() once, after the markup exists (viewer-boot.js,
//           after initCooSections). The panel module loads on first use.
// Exposes:  window.__insHideSection(which) for main.js showSection(): keeps
//           the dock when `which` is "viewer", hides everything else.
// Reads:    window.__cooModels (list, raw), __extHideSection,
//           __issuesHideSection, __clsHideSection, __relHideSection, lucide.
// 3D:       "Show in 3D" (page) opens the viewer, docks the panel and
//           isolates the filtered elements (ins-panel.js owns the isolation).
// Rule:     one bottom panel at a time through the shared slot
//           window.__bottomDock (P9 C2): docking Insights claims it (the
//           previous panel undocks), another claim undocks Insights.
//           A failed panel import marks both entries unavailable and never
//           stops the page.

import { setScrollLock, enterAuditLayout, hideAppSections, hideAuditPeers, isVisible } from './viewer-layout.js';

export { INS_BUILD } from './ins-units.js';

const $ = (id) => document.getElementById(id);

// UI text: page dictionary, English fallback.
function t(key, fallback) {
  const d = window.BASE_PAGE || {};
  return d[key] || fallback;
}

export function initInsBoot() {
  const navBtn = $('nav-insights');
  const section = $('insightsSection');
  const mount = $('ins-panel-mount');
  const dockBtn = $('ins-btn-dock');
  if (!section || !mount) return;

  let panel = null;
  let loading = null;
  let docked = false;

  // Load and build the panel once. Returns null when the module failed.
  function ensurePanel() {
    if (panel) return Promise.resolve(panel);
    if (!loading) {
      loading = import('./ins-panel.js')
        .then((m) => {
          panel = m.initInsPanel(mount, {
            listModels: () => window.__cooModels?.list?.() || [],
            rawModel: (id) => window.__cooModels?.raw?.(id) || null,
          });
          return panel;
        })
        .catch((err) => {
          console.error('[ins] Model Insights failed to load; the rest of the page continues.', err);
          markUnavailable();
          return null;
        });
    }
    return loading;
  }

  function markUnavailable() {
    const why = t('insUnavailable', 'Model Insights failed to load. Reload the page.');
    for (const btn of [navBtn, dockBtn]) {
      if (!btn) continue;
      btn.dataset.unavailable = '1';
      btn.dataset.i18nTitle = 'insUnavailable';
      btn.title = why;
      btn.disabled = true;
    }
  }

  function setDockButton(on) {
    if (!dockBtn) return;
    dockBtn.classList.toggle('active', on);
    dockBtn.toggleAttribute('active', on);
    dockBtn.setAttribute('aria-checked', on ? 'true' : 'false');
  }

  // Hide the section in both layouts. The panel keeps its state.
  function hideSection() {
    section.classList.add('hidden');
    section.classList.remove('flex', 'ins-dock');
    section.style.display = '';
    navBtn && navBtn.classList.remove('active');
    if (docked) {
      docked = false;
      setDockButton(false);
      window.__bottomDock?.release?.('insights');
      requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    }
    panel && panel.hide();
  }
  // main.js showSection(): the dock stays when the viewer is shown.
  window.__insHideSection = (which) => {
    try {
      if (which === 'viewer' && docked) return;
      hideSection();
    } catch (err) { console.warn('[ins] hide failed', err); }
  };

  // Left-nav entry: full section, same contract as the coordination sections.
  async function showPage() {
    if (!navBtn || navBtn.disabled) return;
    hideSection();
    hideAppSections();
    enterAuditLayout();
    setScrollLock(true);
    hideAuditPeers();
    window.__issuesHideSection?.();
    window.__clsHideSection?.();
    window.__relHideSection?.();
    const p = await ensurePanel();
    if (!p) return;
    p.setLayout('page');
    section.classList.remove('hidden', 'ins-dock');
    section.classList.add('flex');
    section.style.display = 'flex';
    document.querySelectorAll('#app-sidebar nav .tab-btn').forEach((b) => b !== navBtn && b.classList.remove('active'));
    navBtn.classList.add('active');
    p.show();
    window.lucide?.createIcons?.();
  }
  navBtn && navBtn.addEventListener('click', showPage);

  // Additional tools entry: bottom panel under the live 3D view.
  async function dock() {
    if (!isVisible($('viewer-3d-section'))) return;
    // the previous bottom panel undocks first; a later claim undocks us
    await window.__bottomDock?.claim?.('insights', () => { if (docked) hideSection(); });
    const p = await ensurePanel();
    if (!p) return;
    docked = true;
    setDockButton(true);
    p.setLayout('dock');
    section.classList.remove('hidden');
    section.classList.add('flex', 'ins-dock');
    section.style.display = 'flex';
    p.show();
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  }
  if (dockBtn) {
    dockBtn.addEventListener('click', () => {
      if (dockBtn.disabled) return;
      if (docked) hideSection(); else dock();
    });
  }
  section.addEventListener('ins-close', () => hideSection());
  // page layout "Show in 3D": open the viewer, dock the panel, isolate
  section.addEventListener('ins-show-3d', async () => {
    $('nav-viewer')?.click();
    await dock();
    if (docked) panel?.show3d();
  });

  // any other nav entry hides the page layout; only the 3D viewer keeps the dock
  document.querySelectorAll('#app-sidebar nav .tab-btn').forEach((b) => {
    if (b === navBtn) return;
    b.addEventListener('click', () => {
      if (b.disabled) return;
      if (docked && b.id === 'nav-viewer') return;
      if (isVisible(section)) hideSection();
    });
  });
  // tablet mode: no Insights in v1
  window.addEventListener('viewer-mode-changed', (e) => {
    if (e.detail?.tablet) hideSection();
  });

  // drag the top edge to resize the dock (same mechanics as the ext dock)
  const handle = $('ins-dock-resizer');
  if (handle) {
    let startY = 0, startH = 0, dragging = false;
    handle.addEventListener('pointerdown', (e) => {
      if (!section.classList.contains('ins-dock')) return;
      dragging = true; startY = e.clientY; startH = section.getBoundingClientRect().height;
      try { handle.setPointerCapture(e.pointerId); } catch (_) { /* not capturable */ }
      e.preventDefault();
    });
    window.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const h = Math.max(160, Math.min(window.innerHeight * 0.85, startH + (startY - e.clientY)));
      section.style.setProperty('--ins-dock-h', h + 'px');
    });
    window.addEventListener('pointerup', (e) => {
      if (!dragging) return;
      dragging = false;
      try { handle.releasePointerCapture(e.pointerId); } catch (_) { /* released */ }
      window.dispatchEvent(new Event('resize'));
    });
  }
}

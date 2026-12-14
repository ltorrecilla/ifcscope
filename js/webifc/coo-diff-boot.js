// coo-diff-boot.js: page controller of Model Compare (P9 C6).
//
// Role: wires the two entries of Model Compare (D91, Insights pattern) to
//       one panel:
//   nav-compare   left-nav section, the compare on its own ("page")
//   coo-btn-diff  Additional tools item, bottom panel over the 3D view ("dock")
// Both use #compareSection and the same coo-diff-panel.js instance, so a
// switch keeps the run and its list. The 3D colours show only while docked;
// closing clears them (D84: original colours, hidden models back, camera
// kept). Hidden on tablet.
// Contract: initDiffBoot() once, after the markup exists (viewer-boot.js,
//           after initInsBoot). The panel module loads on first use.
// Exposes:  window.__cmpHideSection(which) for main.js showSection(): keeps
//           the dock when `which` is "viewer", hides everything else.
//           window.__cooDiff { openPage, openDock, close, diffView }.
// Reads:    window.__cooModels, __bottomDock, __issuesHideSection,
//           __clsHideSection, __relHideSection, lucide; event
//           coo-models-changed (nav enabled with two or more models).
// Rule:     one bottom panel at a time through window.__bottomDock (C2).
//           A failed panel import marks both entries unavailable and never
//           stops the page.

import { setScrollLock, enterAuditLayout, hideAppSections, hideAuditPeers, isVisible } from './viewer-layout.js';

export const DIFF_BOOT_BUILD = 7; // v7: close button grey in dark (as .ins-x); v6: checkboxes as in the Classifier, light and dark (P9 U5); v5: Overview kind cards (P9 U4b); v4: Element cards like the inspector Element Properties, kind badges (P9 U4); v3: Tree and Element tab styles like the Structure Inspector (P9 U2, U3); v2: panel header styles like Model Insights (cmp-* classes, P9 U1); v1: nav page + Additional tools dock on #compareSection (P9 C6)

/** Left-nav state: enabled with two or more loaded models, else a reason key. */
export function compareNavState(models) {
  const n = Array.isArray(models) ? models.length : 0;
  return n >= 2 ? { enabled: true, titleKey: null } : { enabled: false, titleKey: 'diffNeedTwo' };
}

/** main.js showSection(which): only the 3D viewer keeps the dock. */
export function keepOnShowSection(which, mode) {
  return which === 'viewer' && mode === 'dock';
}

const $ = (id) => document.getElementById(id);

// UI text: page dictionary, English fallback.
function t(key, fallback) {
  const d = (typeof window !== 'undefined' && window.BASE_PAGE) || {};
  return d[key] || fallback;
}

const NEED_TWO = 'Load at least two models (IFC Coordination mode) to compare.';

// Dock layout, resizer, tablet and dark rules (always loaded, so the tablet
// rule holds before the panel exists). U1: the panel header copies the
// Model Insights look (ins-panel.js .ins-head / .ins-btn / .ins-modes /
// .ins-x values) as its own cmp-* classes: the Insights CSS is only
// injected once Insights opens, so it cannot be borrowed.
const CSS = `
.cmp-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:14px 20px 6px;color:#0f172a;font-size:13px}
.cmp-setup{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:4px 20px 10px;font-size:12px;border-bottom:1px solid #e2e8f0}
.cmp-layout-dock .cmp-head{padding:8px 12px 4px}
.cmp-layout-dock .cmp-setup{padding:2px 12px 8px}
.cmp-title{font-size:16px;font-weight:700}
.cmp-layout-dock .cmp-title{font-size:14px}
.cmp-sub{color:#64748b;font-size:12px}
.cmp-spacer{flex:1}
.cmp-side{font-weight:700;color:#64748b}
.cmp-btn{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#334155;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap}
.cmp-btn:hover:not(:disabled){border-color:#94a3b8;background:#f8fafc}
.cmp-btn:disabled{opacity:.5;cursor:default}
.cmp-btn svg{width:14px;height:14px}
.cmp-primary{border-color:#2563eb;background:#2563eb;color:#fff}
.cmp-primary:hover:not(:disabled){border-color:#1d4ed8;background:#1d4ed8}
.cmp-x{display:inline-flex;align-items:center;justify-content:center;padding:2px;border:none;background:transparent;color:#94a3b8;cursor:pointer}
.cmp-x:hover{color:#475569}
.cmp-x svg{width:16px;height:16px}
.cmp-seg{display:inline-flex;border:1px solid #cbd5e1;border-radius:6px;overflow:hidden}
.cmp-seg button{border:0;border-right:1px solid #cbd5e1;background:#fff;color:#334155;font-size:12px;font-weight:600;padding:4px 10px;cursor:pointer;white-space:nowrap}
.cmp-seg button:last-child{border-right:0}
.cmp-seg button:hover:not(:disabled){background:#f8fafc}
.cmp-seg button.cmp-on{background:#eff6ff;color:#1d4ed8}
.cmp-seg button:disabled{opacity:.5;cursor:default}
.cmp-select{padding:4px 8px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#334155;font-size:12px;font-weight:600;min-width:0}
.cmp-model{width:16rem;max-width:32vw}
.cmp-panel .hidden{display:none}
html.dark .cmp-head{color:#f5f5f5}
html.dark .cmp-setup{border-color:#404040}
html.dark :is(.cmp-sub,.cmp-side){color:#a3a3a3}
html.ifc-viewer-app.dark #compareSection :is(.cmp-btn,.cmp-seg button,.cmp-select){background:#262626;color:#e5e5e5;border-color:#404040;opacity:1}
html.ifc-viewer-app.dark #compareSection :is(.cmp-btn,.cmp-seg button):hover:not(:disabled){background:#1f1f1f}
html.ifc-viewer-app.dark #compareSection :is(.cmp-btn,.cmp-seg button):disabled{opacity:.5}
html.ifc-viewer-app.dark #compareSection .cmp-seg{border-color:#404040}
html.ifc-viewer-app.dark #compareSection .cmp-seg button.cmp-on{background:#1e293b;color:#93c5fd}
html.ifc-viewer-app.dark #compareSection .cmp-primary{background:#2563eb;border-color:#2563eb;color:#fff}
html.ifc-viewer-app.dark #compareSection .cmp-primary:hover:not(:disabled){background:#1d4ed8}
html.dark .cmp-x{color:#a3a3a3}
html.dark .cmp-x:hover{color:#e5e5e5}
/* U2 Tree tab: Structure Inspector look (rows use its global .tree-* classes) */
.cmp-trees{display:grid;grid-template-columns:1fr 1fr;min-height:0}
.cmp-tree-col{display:flex;flex-direction:column;min-height:0;min-width:0}
.cmp-tree-col+.cmp-tree-col{border-left:1px solid #e2e8f0}
.cmp-band{display:flex;flex-direction:column;align-items:center;gap:2px;padding:8px 16px;background:#f8fafc;border-bottom:1px solid #e2e8f0;flex-shrink:0}
.cmp-band-title{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;color:#334155}
.cmp-band-title svg{width:16px;height:16px;color:#94a3b8}
.cmp-band-sub{font-size:12px;color:#64748b;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cmp-tree-pane{flex:1;min-height:0;overflow:auto;padding:8px 12px;background:#fff}
.cmp-tree-row{cursor:pointer}
.cmp-tree-row.cmp-changed .tree-name{font-weight:600}
.cmp-tree-row .cmp-below{margin-left:auto}
.cmp-foot{display:flex;align-items:center;gap:8px;padding:6px 10px;background:#f1f5f9;border-top:1px solid #e2e8f0;flex-shrink:0}
.cmp-foot-btn{width:24px;height:24px;display:inline-flex;align-items:center;justify-content:center;border:1px solid #cbd5e1;border-radius:4px;background:#fff;color:#475569;cursor:pointer}
.cmp-foot-btn:hover{color:#0f172a;border-color:#64748b}
.cmp-foot-btn svg{width:12px;height:12px}
/* U3 Element tab: header + two aligned cards */
.cmp-el-pane{background:#fff}
.cmp-el-head{display:flex;align-items:flex-start;gap:12px;padding:14px 20px 12px;border-bottom:1px solid #e2e8f0}
.cmp-el-name{font-size:20px;font-weight:700;line-height:1.2;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cmp-el-sub{margin-top:6px;font-size:11px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#64748b;word-break:break-all}
.cmp-badge{flex-shrink:0;padding:4px 10px;border:1px solid #cbd5e1;border-radius:6px;font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:#475569}
.cmp-el-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 20px}
.cmp-cards{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);column-gap:20px;padding:0 20px 16px}
/* U4: cards like the Structure Inspector's Element Properties */
.cmp-banner{display:flex;align-items:center;gap:6px;margin-bottom:10px;padding:4px 8px;border-radius:4px;background:#f1f5f9;font-size:10px;color:#64748b;min-width:0}
.cmp-banner-side{font-weight:600;text-transform:uppercase;white-space:nowrap}
.cmp-banner-file{font-weight:500;color:#334155;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cmp-el-class{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#2563eb;margin-bottom:6px}
.cmp-cell{min-width:0;background:#fff;border-left:1px solid #e2e8f0;border-right:1px solid #e2e8f0}
.cmp-sec-open{border-top:1px solid #e2e8f0;border-radius:3px 3px 0 0}
.cmp-sec-end{height:6px;border-bottom:1px solid #e2e8f0;border-radius:0 0 3px 3px}
.cmp-sec-end-folded{height:0}
.cmp-gap{height:14px}
.cmp-prop-row{display:grid;grid-template-columns:40% 60%;gap:12px;padding:6px 14px;font-size:12px;border-bottom:1px solid #f1f5f9}
.cmp-prop-key{color:#64748b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cmp-prop-val{color:#1e293b;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cmp-prop-empty,.cmp-prop-missing{color:#94a3b8;font-style:italic;font-weight:400}
.cmp-prop-missing{grid-column:1/-1}
.cmp-prop-changed{box-shadow:inset 3px 0 0 var(--cmp-ch);background:color-mix(in srgb,var(--cmp-ch) 12%,#fff)}
.cmp-prop-changed .cmp-prop-val{color:color-mix(in srgb,var(--cmp-ch) 70%,#000)}
.cmp-prop-set{display:flex;align-items:center;gap:6px;width:100%;padding:8px 14px;background:#e2e8f0;border-bottom:1px solid #cbd5e1;text-align:left;font-size:12px;font-weight:700;color:#1e293b;cursor:pointer}
.cmp-prop-set .cmp-caret{font-size:10px;color:#475569;transition:transform .15s}
.cmp-prop-set.cmp-folded .cmp-caret{transform:rotate(-90deg)}
.cmp-prop-set.cmp-folded{border-bottom:0}
.cmp-prop-set-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cmp-prop-set-count{color:#94a3b8;font-weight:400}
.cmp-prop-set-n{margin-left:auto;padding:0 7px;border-radius:999px;font-size:11px;font-weight:700}
/* U5: checkboxes as in the Classifier (.settings-check): black box and
   white tick; dark like viewer-theme.css (surface box, blue when ticked) */
.cmp-panel input[type="checkbox"]{appearance:none;-webkit-appearance:none;flex-shrink:0;width:14px;height:14px;margin:0;border:1.5px solid #111827;border-radius:3px;background:#fff;cursor:pointer;vertical-align:middle;transition:background-color .12s ease}
.cmp-panel input[type="checkbox"]:checked{background-color:#111827;border-color:#111827;background-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23ffffff' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'><polyline points='3,8 7,12 13,4'/></svg>");background-repeat:no-repeat;background-position:center;background-size:11px 11px}
.cmp-panel input[type="checkbox"]:focus-visible{outline:2px solid #2563eb;outline-offset:2px}
html.ifc-viewer-app.dark #compareSection input[type="checkbox"]{background-color:var(--viewer-ui-surface,#262626);border-color:var(--viewer-ui-muted,#737373)}
html.ifc-viewer-app.dark #compareSection input[type="checkbox"]:checked{background-color:#2563eb;border-color:#60a5fa}
/* U4b: Overview kind groups as cards like the Element cards; band in the kind colour */
.cmp-kind-card{margin-bottom:14px;border:1px solid #e2e8f0;border-radius:4px;background:#fff;overflow:hidden}
.cmp-kind-head{display:flex;align-items:center;gap:8px;padding:8px 12px;background:color-mix(in srgb,var(--k) 16%,#fff);border-bottom:1px solid color-mix(in srgb,var(--k) 35%,#e2e8f0);box-shadow:inset 3px 0 0 var(--k);font-size:12px;font-weight:700;color:color-mix(in srgb,var(--k) 70%,#000)}
.cmp-kind-n{margin-left:auto;padding:0 7px;border-radius:999px;background:var(--k);color:#fff;font-size:11px}
html.dark .cmp-kind-card{background:#262626;border-color:#404040}
html.dark .cmp-kind-head{background:color-mix(in srgb,var(--k) 20%,#262626);border-bottom-color:color-mix(in srgb,var(--k) 40%,#404040);color:color-mix(in srgb,var(--k) 70%,#fff)}
html.dark .cmp-banner{background:var(--viewer-ui-hover,#2a2a2a);color:#a3a3a3}
html.dark .cmp-banner-file{color:#e5e5e5}
html.dark .cmp-el-class{color:#93c5fd}
html.dark .cmp-prop-set{background:var(--viewer-ui-hover,#2a2a2a);border-color:var(--viewer-ui-control-border,#525252);color:#f5f5f5}
html.dark .cmp-prop-set .cmp-caret{color:var(--viewer-ui-secondary,#a3a3a3)}
html.dark .cmp-prop-set-count{color:#a3a3a3}
html.dark :is(.cmp-sec-open,.cmp-sec-end){border-color:#404040}
html.dark .cmp-tree-col+.cmp-tree-col{border-color:#404040}
html.dark :is(.cmp-band,.cmp-foot){background:#1f1f1f;border-color:#404040}
html.dark .cmp-band-title{color:#e5e5e5}
html.dark :is(.cmp-band-sub,.cmp-el-sub,.cmp-prop-key){color:#a3a3a3}
html.dark :is(.cmp-tree-pane,.cmp-el-pane){background:#171717}
html.ifc-viewer-app.dark #compareSection .cmp-foot-btn{background:#262626;border-color:#404040;color:#d4d4d4}
html.dark .cmp-el-head{border-color:#404040}
html.dark .cmp-el-name{color:#f5f5f5}
html.dark .cmp-badge{border-color:#525252;color:#d4d4d4}
html.dark .cmp-cell{background:#262626;border-color:#404040}
html.dark .cmp-prop-row{border-bottom-color:#333}
html.dark .cmp-prop-val{color:#e5e5e5}
html.dark .cmp-prop-changed{background:color-mix(in srgb,var(--cmp-ch) 18%,#262626)}
html.dark .cmp-prop-changed .cmp-prop-val{color:color-mix(in srgb,var(--cmp-ch) 75%,#fff)}
#compareSection.cmp-dock{flex:0 0 var(--cmp-dock-h,42vh)!important;height:var(--cmp-dock-h,42vh)!important;min-height:160px;max-height:85vh;border-top:2px solid #cbd5e1}
#cmp-dock-resizer{display:none}
#compareSection.cmp-dock #cmp-dock-resizer{display:block;position:absolute;top:-3px;left:0;right:0;height:8px;cursor:ns-resize;z-index:80;background:transparent}
#compareSection.cmp-dock #cmp-dock-resizer:hover{background:rgba(79,70,229,.25)}
.viewer-tablet #compareSection,.viewer-tablet #coo-btn-diff,.viewer-tablet #nav-compare{display:none!important}
html.dark #compareSection{background:var(--viewer-ui-surface,#171717);border-color:var(--viewer-ui-border,#404040)}
html.dark #compareSection.cmp-dock{border-top-color:#404040}
`;

export function initDiffBoot() {
  const navBtn = $('nav-compare');
  const section = $('compareSection');
  const mount = $('cmp-panel-mount');
  const dockBtn = $('coo-btn-diff');
  if (!section || !mount) return;

  if (!$('cmp-boot-css')) {
    const st = document.createElement('style');
    st.id = 'cmp-boot-css';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  let panel = null;
  let panelMod = null;
  let loading = null;
  let mode = null; // 'page' | 'dock' | null

  function ensurePanel() {
    if (panel) return Promise.resolve(panel);
    if (!loading) {
      loading = import('./coo-diff-panel.js')
        .then((m) => {
          panelMod = m;
          panel = m.initDiffPanel(mount, {
            bridge: window.__cooModels,
            onClose: () => hideSection(),
            onShow3d: showIn3d,
          });
          return panel;
        })
        .catch((err) => {
          console.error('[cmp] Model Compare failed to load; the rest of the page continues.', err);
          markUnavailable();
          return null;
        });
    }
    return loading;
  }

  function markUnavailable() {
    const why = t('diffUnavailable', 'Model Compare failed to load. Reload the page.');
    for (const btn of [navBtn, dockBtn]) {
      if (!btn) continue;
      btn.dataset.unavailable = '1';
      btn.dataset.i18nTitle = 'diffUnavailable';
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

  // Hide the section in both layouts. clear: compare closed, 3D colours off
  // (D84). A page / dock switch passes clear: false.
  function hideSection({ clear = true } = {}) {
    section.classList.add('hidden');
    section.classList.remove('flex', 'cmp-dock');
    section.style.display = '';
    navBtn && navBtn.classList.remove('active');
    if (mode === 'dock') {
      setDockButton(false);
      window.__bottomDock?.release?.('compare');
      requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    }
    mode = null;
    if (clear && panel) panel.clearView().catch((err) => console.warn('[cmp] clear failed', err));
  }
  window.__cmpHideSection = (which) => {
    try {
      if (!mode || keepOnShowSection(which, mode)) return;
      hideSection();
    } catch (err) { console.warn('[cmp] hide failed', err); }
  };

  // Left-nav entry: full section, same contract as the coordination sections.
  async function showPage() {
    if (!navBtn || navBtn.disabled) return;
    hideSection({ clear: false }); // from the dock: keep the run and its colours
    hideAppSections();
    enterAuditLayout();
    setScrollLock(true);
    hideAuditPeers();
    window.__issuesHideSection?.();
    window.__clsHideSection?.();
    window.__relHideSection?.();
    const p = await ensurePanel();
    if (!p) return;
    section.classList.remove('hidden', 'cmp-dock');
    section.classList.add('flex');
    section.style.display = 'flex';
    document.querySelectorAll('#app-sidebar nav .tab-btn').forEach((b) => b !== navBtn && b.classList.remove('active'));
    navBtn.classList.add('active');
    mode = 'page';
    await p.setLayout('page');
    p.show();
  }
  navBtn && navBtn.addEventListener('click', showPage);

  // Additional tools entry: bottom panel under the live 3D view.
  async function dock() {
    if (!isVisible($('viewer-3d-section'))) return false;
    // the previous bottom panel undocks first; a later claim undocks us
    await window.__bottomDock?.claim?.('compare', () => { if (mode === 'dock') hideSection(); });
    const p = await ensurePanel();
    if (!p) return false;
    mode = 'dock';
    setDockButton(true);
    section.classList.remove('hidden');
    section.classList.add('flex', 'cmp-dock');
    section.style.display = 'flex';
    p.show();
    await p.setLayout('dock'); // paints the latest run (Overlap)
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    return true;
  }
  if (dockBtn) {
    dockBtn.addEventListener('click', () => {
      if (dockBtn.disabled) return;
      document.getElementById('v3d-tools-menu')?.classList.add('closed');
      if (mode === 'dock') hideSection(); else dock();
    });
  }
  // page row click: open the viewer, dock, then the panel frames (D13)
  async function showIn3d() {
    $('nav-viewer')?.click();
    return dock();
  }

  // any other nav entry hides the page; only the 3D viewer keeps the dock
  document.querySelectorAll('#app-sidebar nav .tab-btn').forEach((b) => {
    if (b === navBtn) return;
    b.addEventListener('click', () => {
      if (b.disabled || !mode) return;
      if (mode === 'dock' && b.id === 'nav-viewer') return;
      hideSection();
    });
  });
  // tablet mode: no compare
  window.addEventListener('viewer-mode-changed', (e) => {
    if (e.detail?.tablet && mode) hideSection();
  });

  // nav enabled with two or more models (D91)
  function syncNav() {
    const st = compareNavState(window.__cooModels?.list?.() || []);
    if (navBtn && !navBtn.dataset.unavailable) {
      navBtn.disabled = !st.enabled;
      if (st.enabled) {
        navBtn.removeAttribute('title');
        delete navBtn.dataset.i18nTitle;
      } else {
        navBtn.dataset.i18nTitle = st.titleKey;
        navBtn.title = t(st.titleKey, NEED_TWO);
      }
    }
    if (!st.enabled && mode === 'page') hideSection();
    panel?.refreshModels();
  }
  window.addEventListener('coo-models-changed', syncNav);
  syncNav();

  // drag the top edge to resize the dock (same mechanics as the ins dock)
  const handle = $('cmp-dock-resizer');
  if (handle) {
    let startY = 0, startH = 0, dragging = false;
    handle.addEventListener('pointerdown', (e) => {
      if (!section.classList.contains('cmp-dock')) return;
      dragging = true; startY = e.clientY; startH = section.getBoundingClientRect().height;
      try { handle.setPointerCapture(e.pointerId); } catch (_) { /* not capturable */ }
      e.preventDefault();
    });
    window.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const h = Math.max(160, Math.min(window.innerHeight * 0.85, startH + (startY - e.clientY)));
      section.style.setProperty('--cmp-dock-h', h + 'px');
    });
    window.addEventListener('pointerup', (e) => {
      if (!dragging) return;
      dragging = false;
      try { handle.releasePointerCapture(e.pointerId); } catch (_) { /* released */ }
      window.dispatchEvent(new Event('resize'));
    });
  }

  window.__cooDiff = {
    openPage: showPage,
    openDock: dock,
    close: () => hideSection(),
    diffView: () => panelMod?.diffView?.() || null,
  };
}

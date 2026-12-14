import { defineConfig } from 'vite';

// Built page: tools/ifcscope.html (was ifc-viewer-audit.html until 2026-11-18,
// ifc-audit.html until 2026-09).
// Deployed under root/: the page in root/tools/, its code in root/src/.
// root/src/ holds the 3D viewer's files ONLY. The Project Hub's issues module
// is a separate build (vite.hub.config.js -> root/js/hub/hub-bcf-bundle.js),
// run by "npm run build" right after this one.
//   - page entry + chunks + css are HASHED: a deploy can never be masked
//     by a browser that cached an older copy under the same name.
//     Delete the old root/src/ifc_viewer_audit-* files when you copy dist/.
//   - other assets (wasm, cls-worker.js, icons) keep plain names: code
//     builds their URLs at runtime.
//   - workers are built as .js, NOT .mjs: the server sends .mjs as
//     application/octet-stream and browsers refuse module workers with
//     that type (IFC export failed; encode/convert fell back to the main
//     thread). Delete the old root/src/worker-*.mjs files when you copy dist/.
//   - assetsDir 'src': anything Vite names by its own default (a nested
//     worker, for example) lands in src/ too, never in a stray assets/.
const PAGE = 'ifc-scope';

export default defineConfig({
  base: '/',
  // Keep the gizmo on the same Timer implementation in dev and production.
  optimizeDeps: { include: ['three-mesh-bvh'], exclude: ['three-viewport-gizmo'] },
  plugins: [{
    name: 'viewport-gizmo-timer',
    enforce: 'pre',
    transform: {
      filter: { id: /\/three-viewport-gizmo\/dist\/three-viewport-gizmo\.js(?:\?.*)?$/ },
      handler(code) {
        // Gizmo 2.2.0 starts a clock per axis snap. Timer resets at the
        // same point and needs one explicit update per animation step.
        return code.replace('Clock as ', 'Timer as ')
          .replace('this._clock.start()', 'this._clock.reset()')
          .replace('this._clock.getDelta()', 'this._clock.update().getDelta()');
      },
    },
  }],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    cssCodeSplit: false,
    assetsDir: 'src', // CHANGED: default was 'assets'
    rollupOptions: {
      input: { [PAGE]: 'tools/ifcscope.html' },
      output: {
        entryFileNames: `src/${PAGE}-script.js`,
        chunkFileNames: `src/${PAGE}-[name].js`,
        assetFileNames: (info) => {
          const n = info.names?.[0] || info.name || '';
          if (n.endsWith('.css')) return `src/${PAGE}-style.css`; //[cite: 1]
          return 'src/[name][extname]'; //[cite: 1]
        },
      },
    },
  },
  worker: {
    format: 'es',
    rollupOptions: {
      output: {
        entryFileNames: 'src/worker-[name].js', // CHANGED: .mjs -> .js
        chunkFileNames: 'src/worker-[name].js', // CHANGED: .mjs -> .js
        assetFileNames: 'src/worker-[name][extname]',
      },
    },
  },
});

// Add models to a loaded scene (P22 A1, 2026-12-12).
//
// Decides which picked files may join the scene and why the others are
// skipped. Pure core, no DOM and no engine: main.js injects its own model
// id rule (getModelIdForFile) and file check (isSupportedModelFile), then
// loads only `toLoad` (see addModelsToViewer in main.js).
//
// Skip reasons (D94):
//   same-file    this exact file (same id) is loaded or already picked
//   same-name    another file with that name is loaded or picked; poses,
//                disciplines and project records key by file name, so the
//                user unloads the loaded version first
//   unsupported  not a model file the viewer reads

/**
 * @param {Array<{ name: string }>|null} files picked files, in pick order
 * @param {Array<{ id: string, fileName: string }>|null} loaded registry entries
 * @param {{ idOf: (file: object) => string, isSupported: (file: object) => boolean }} rules
 * @returns {{ toLoad: object[], skipped: Array<{ name: string, reason: string }> }}
 */
export function planModelAdd(files, loaded, { idOf, isSupported }) {
  const ids = new Set();
  const names = new Set();
  for (const m of loaded || []) {
    if (m?.id) ids.add(m.id);
    if (m?.fileName) names.add(nameKey(m.fileName));
  }

  const toLoad = [];
  const skipped = [];
  for (const file of files || []) {
    if (!file) continue;
    const name = file.name || "";
    let reason = "";
    if (!isSupported(file)) reason = "unsupported";
    else if (ids.has(idOf(file))) reason = "same-file";
    else if (names.has(nameKey(name))) reason = "same-name";
    if (reason) {
      skipped.push({ name, reason });
      continue;
    }
    // picked files also block later duplicates in the same pick
    ids.add(idOf(file));
    names.add(nameKey(name));
    toLoad.push(file);
  }
  return { toLoad, skipped };
}

// File names compare without case (Windows file systems ignore it).
function nameKey(name) {
  return String(name).toLowerCase();
}

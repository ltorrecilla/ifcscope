// What the viewer shows of one model (P19 Release 2, D63, 2026-12-09).
//
// One rule for every place that needs it: the screen refresh, the section
// fill, section picking and the export bridge. Before this, each place
// worked it out its own way and non-active models ignored user hides and
// toolbar isolation.
//
// Pure core, no DOM and no engine. main.js reads its live state into the
// input below (visibilityInputOf) and applies the answer.

/**
 * Visibility of one model.
 *
 * @param {{
 *   shown?: boolean,                    // eye on and Models checkbox on
 *   classifier?: Set<number>|null,      // ids the classifier keeps; null = no restriction
 *   filterIsolation?: Set<number>|null, // this model's share of a filter isolation; null/undefined = none running
 *   toolbarIsolation?: Iterable<number>|null, // isolated ids, only when THIS model owns the toolbar isolation
 *   spaceIds?: Iterable<number>|null,   // spaces hidden by default on this model
 *   userHidden?: Iterable<number>|null, // ids the user hid on this model
 * }} input
 * @returns {{ hiddenAll: boolean, keep: Set<number>|null, hide: Set<number> }}
 *   hiddenAll: nothing of the model is shown.
 *   keep: only these ids may show (null = every id). Always a new Set.
 *   hide: ids hidden on top of keep (spaces, user hides). Always a new Set.
 */
export function visibilityFor(input = {}) {
  if (input.shown === false) return { hiddenAll: true, keep: new Set(), hide: new Set() };

  let keep = input.classifier instanceof Set ? new Set(input.classifier) : null;

  // a running filter isolation wins over the toolbar one (as in the viewer)
  if (input.filterIsolation instanceof Set) {
    keep = keep ? intersect(keep, input.filterIsolation) : new Set(input.filterIsolation);
  } else if (input.toolbarIsolation) {
    const iso = new Set(input.toolbarIsolation);
    // an empty toolbar isolation restricts nothing (viewer behaviour)
    if (iso.size) keep = keep ? intersect(keep, iso) : iso;
  }

  const hide = new Set();
  for (const id of input.spaceIds || []) hide.add(Number(id));
  for (const id of input.userHidden || []) hide.add(Number(id));
  return { hiddenAll: false, keep, hide };
}

/**
 * The ids of `ids` that are shown under `view` (from visibilityFor).
 * Ids are compared as numbers.
 */
export function shownIds(ids, view) {
  if (!view) return [...ids];
  if (view.hiddenAll) return [];
  const out = [];
  for (const raw of ids) {
    const id = Number(raw);
    if (view.keep && !view.keep.has(id)) continue;
    if (view.hide.has(id)) continue;
    out.push(raw);
  }
  return out;
}

function intersect(a, b) {
  const out = new Set();
  for (const id of a) if (b.has(id)) out.add(id);
  return out;
}

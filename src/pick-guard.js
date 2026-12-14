// Shared pick guard (P9 C3, 2026-12-10).
//
// Tools that restrict what may be picked in 3D register a guard: clash
// review (only the clashed elements), later compare Overlap (ghosts not
// pickable). main.js asks this one bridge at every pick and selection
// gate instead of the former clash-only globals (__clsPickGuard,
// __clsPickActive).
//
// Pure core, no DOM and no engine: main.js creates one guard and exposes it
// as window.__pickGuard. A feature module that loads before main.js pushes
// [owner, guard] onto window.__pendingPickGuards; createPickGuard adopts them.
//
// guard = { active(): boolean, allow(model, localId: number): boolean }
//   active   true while the tool restricts picking (main.js then picks
//            through all hits, see cls-pick.js nearestAllowedHit)
//   allow    asked only while active; every active guard must allow
// A guard that throws counts as inactive / allowing: a broken tool must
// never block selection. onError reports it.

/**
 * @param {{ onError?: (err: unknown, owner: string) => void,
 *           pending?: Array<[string, { active: () => boolean, allow: (model: unknown, localId: number) => boolean }]> }} [opts]
 */
export function createPickGuard({ onError = () => {}, pending = [] } = {}) {
  const guards = new Map(); // owner -> guard

  const isActive = (owner, g) => {
    try { return !!g.active(); } catch (err) { onError(err, owner); return false; }
  };

  const api = {
    /** Register or replace the guard of `owner`. */
    set(owner, guard) {
      if (!owner || !guard || typeof guard.active !== "function" || typeof guard.allow !== "function") return;
      guards.set(owner, guard);
    },
    /** Remove the guard of `owner` (no-op when absent). */
    clear(owner) { guards.delete(owner); },
    /** Registered owners, in registration order. */
    owners: () => [...guards.keys()],
    /** True while any registered guard restricts picking. */
    active() {
      for (const [owner, g] of guards) if (isActive(owner, g)) return true;
      return false;
    },
    /** May this element of this model be picked? */
    allow(model, localId) {
      const id = Number(localId);
      for (const [owner, g] of guards) {
        if (!isActive(owner, g)) continue;
        let ok = true;
        try { ok = !!g.allow(model, id); } catch (err) { onError(err, owner); ok = true; }
        if (!ok) return false;
      }
      return true;
    },
  };

  // guards registered before this bridge existed
  while (pending.length) {
    const [owner, guard] = pending.shift();
    api.set(owner, guard);
  }
  return api;
}

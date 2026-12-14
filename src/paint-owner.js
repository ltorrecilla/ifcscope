// One painter at a time (classifier speed plan S7, 2026-12-07).
//
// Tools that colour elements (classifier, Filter, External Data, clash,
// compare) share one highlight slot per element in the engine. The user
// rule: colours of two tools never mix. When a tool paints, the tool that
// painted before switches off: its release() clears its paint and resets
// its panel. Closing a tool leaves the model plain; nothing is restored.
//
// Pure core, no DOM and no engine: main.js creates one owner, exposes it
// as window.__paintOwner and turns onChange into the
// `paint-owner-changed` event. Selection is not an owner (it stays on top).
//
// Repaint (P9 C4, 2026-12-10): an owner may pass { repaint } with its claim.
// An active-model switch can re-stream tiles with their original materials;
// main.js then calls repaint(), which runs the current owner's repaint.

/**
 * @param {{ onChange?: (owner: string|null, previous: string|null) => void,
 *           onError?: (err: unknown, owner: string) => void }} [hooks]
 */
export function createPaintOwner({ onChange = () => {}, onError = () => {} } = {}) {
  let current = null; // { owner, release, repaint }

  const notify = (owner, previous) => {
    try { onChange(owner, previous); } catch (err) { onError(err, owner || previous || ""); }
  };

  return {
    /** Name of the current painter, or null when the model is plain. */
    current: () => (current ? current.owner : null),

    /**
     * `owner` is about to paint. A different current painter is replaced
     * first and its release runs (awaited). The new owner is set before the
     * old release runs, so a release that calls release(itsOwner) is a no-op.
     * Same owner again: only the callbacks passed are updated.
     * opts.repaint: re-applies this owner's paint after a model switch.
     */
    async claim(owner, release, { repaint } = {}) {
      if (!owner) return;
      if (current && current.owner === owner) {
        if (typeof release === "function") current.release = release;
        if (typeof repaint === "function") current.repaint = repaint;
        return;
      }
      const previous = current;
      current = {
        owner,
        release: typeof release === "function" ? release : null,
        repaint: typeof repaint === "function" ? repaint : null,
      };
      notify(owner, previous ? previous.owner : null);
      if (previous?.release) {
        try { await previous.release(); } catch (err) { onError(err, previous.owner); }
      }
    },

    /**
     * Re-apply the current owner's paint. Resolves true when a repaint ran
     * (even if it failed: onError reports it), false when there is none.
     */
    async repaint() {
      const c = current;
      if (!c?.repaint) return false;
      try { await c.repaint(); } catch (err) { onError(err, c.owner); }
      return true;
    },

    /** `owner` has cleared its own paint. No-op unless it is the current owner. */
    release(owner) {
      if (!current || current.owner !== owner) return;
      current = null;
      notify(null, owner);
    },
  };
}

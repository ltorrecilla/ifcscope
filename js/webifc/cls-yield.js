// ============================================================
// cls-yield.js - Clash detection: yield the main thread between
// chunks of a run.
// ------------------------------------------------------------
// Visible page: setTimeout, so the page can paint between chunks.
// Hidden page (tab in the background, window minimised): Chrome clamps
// timers to at least 1 s, and to once a minute after 5 minutes hidden,
// which stretched every yield of a background run. A MessageChannel
// message is not throttled, and a hidden page needs no paint.
// Pure and dependency-free; safe where document is missing.
// ============================================================

export const CLS_YIELD_BUILD = 1;

const channel = typeof MessageChannel === "function" ? new MessageChannel() : null;
const waiting = []; // resolvers, one per posted message, in order
// node only (ref / unref are missing in browsers): the port keeps the
// process alive while a yield waits, and lets a node test of the pure
// engine modules exit otherwise
if (channel) {
  channel.port1.onmessage = () => {
    waiting.shift()?.();
    if (!waiting.length) channel.port1.unref?.();
  };
  channel.port1.unref?.();
  channel.port2.unref?.();
}

function pageHidden() {
  return typeof document !== "undefined" && document.hidden === true;
}

/**
 * Resolve after giving the event loop a turn.
 * ms: pause when visible (a paint / garbage-collection window);
 * ignored when hidden, where the next turn comes without throttling.
 */
export function yieldToHost(ms = 0) {
  if (channel && pageHidden()) {
    return new Promise((resolve) => {
      waiting.push(resolve);
      channel.port1.ref?.();
      channel.port2.postMessage(0);
    });
  }
  return new Promise((resolve) => setTimeout(resolve, ms));
}

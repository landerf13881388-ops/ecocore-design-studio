/**
 * The open/save overlay must be perceptible even when the underlying task
 * finishes in a few milliseconds (native atomic writes are fast): a loader
 * that flashes for one frame reads as a glitch, not as feedback. Real runs
 * hold the overlay for a beat; tests skip the wait entirely so suites stay
 * fast and deterministic.
 */

const REAL_MIN_VISIBLE_MS = 750;

function minVisibleMs(): number {
  return import.meta.env.MODE === 'test' ? 0 : REAL_MIN_VISIBLE_MS;
}

/** Milliseconds the overlay should still stay up for a task started at `startedAt`. */
export function remainingLoaderDelay(startedAt: number, now = Date.now(), minMs = minVisibleMs()): number {
  return Math.max(0, minMs - (now - startedAt));
}

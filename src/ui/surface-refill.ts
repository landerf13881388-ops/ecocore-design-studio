/**
 * v52.5 — progressive image-surface refill driver.
 *
 * The painter's per-pass time budget (painter.ts) means a single frame never
 * resamples more than a few images; when a paint pass ends with stale or
 * deferred surfaces it reports so through `imageSurfaceRefillPending()`. This
 * module turns that signal into a bounded repaint loop: each animation frame
 * paints once more (building a few more surfaces inside the budget) until
 * every visible image is sharp again — progressive sharpening like Figma,
 * instead of the v52.4 behaviour where the settle frame paid for up to 8
 * high-quality resamples plus dozens of full-resolution direct draws at once
 * (the ≥100 ms wheel-zoom freeze measured by the on-device benchmark).
 *
 * Pure bookkeeping with injected scheduler/driver so the loop's contract is
 * unit-testable without a canvas, exactly like `queueCoalescedPaint`.
 */

/** Signals the loop polls; in production these are painter.ts exports. */
export interface SurfaceRefillDriver {
  /** True while the last paint left stale/deferred image surfaces. */
  isPending(): boolean;
  /** True while a zoom gesture is live — surfaces must stay soft, not rebuild. */
  isGestureLive(): boolean;
}

/** rAF-shaped scheduling, injectable for tests. */
export interface SurfaceRefillScheduler {
  schedule(callback: () => void): number;
  cancel(handle: number): void;
}

/** Loop bookkeeping owned by the caller (one per stage, held in a ref). */
export interface SurfaceRefillState {
  frame: number | null;
  steps: number;
}

/**
 * Hard stop: at 60 fps this is ~5 s of background sharpening — enough for a
 * 512-entry cache refilling one surface per frame on the slowest GPU we
 * support, while guaranteeing a stuck `isPending` (e.g. a crop-thrashing
 * document) can never keep the loop alive forever.
 */
export const SURFACE_REFILL_MAX_STEPS = 300;

/**
 * Starts (or joins) the refill loop after a paint that left pending surfaces.
 * No-op when nothing is pending, a zoom gesture is live (the wheel settle
 * timer owns that moment), or a loop is already scheduled — so callers can
 * invoke it freely after every paint.
 */
export function startSurfaceRefill(
  state: SurfaceRefillState,
  driver: SurfaceRefillDriver,
  scheduler: SurfaceRefillScheduler,
  paint: () => void,
): void {
  if (state.frame !== null) return;
  if (!driver.isPending()) return;
  if (driver.isGestureLive()) return;
  const step = (): void => {
    state.frame = null;
    paint();
    state.steps += 1;
    if (
      state.steps < SURFACE_REFILL_MAX_STEPS &&
      driver.isPending() &&
      !driver.isGestureLive()
    ) {
      state.frame = scheduler.schedule(step);
    } else {
      state.steps = 0;
    }
  };
  state.frame = scheduler.schedule(step);
}

/** Cancels a scheduled refill step (unmount, or a fresh gesture taking over). */
export function stopSurfaceRefill(
  state: SurfaceRefillState,
  scheduler: SurfaceRefillScheduler,
): void {
  if (state.frame !== null) scheduler.cancel(state.frame);
  state.frame = null;
  state.steps = 0;
}

import { describe, expect, it } from 'vitest';
import {
  startSurfaceRefill,
  stopSurfaceRefill,
  SURFACE_REFILL_MAX_STEPS,
  type SurfaceRefillDriver,
  type SurfaceRefillScheduler,
  type SurfaceRefillState,
} from './surface-refill';

/**
 * v52.5 — the progressive refill loop is pure bookkeeping over injected
 * scheduler/driver hooks, so its contract is testable with a hand-driven
 * fake rAF, exactly like queueCoalescedPaint's tests.
 */
describe('surface refill loop', () => {
  function makeHarness(pendingSequence: readonly boolean[]): {
    state: SurfaceRefillState;
    scheduler: SurfaceRefillScheduler;
    driver: SurfaceRefillDriver;
    paint: () => void;
    paints: () => number;
    runScheduled: () => void;
    scheduledCount: () => number;
    cancelled: () => number[];
  } {
    const state: SurfaceRefillState = { frame: null, steps: 0 };
    const callbacks = new Map<number, () => void>();
    let nextHandle = 1;
    const cancelled: number[] = [];
    let paints = 0;
    let pendingIndex = 0;
    let scheduled = 0;
    const scheduler: SurfaceRefillScheduler = {
      schedule: (callback) => {
        const handle = nextHandle;
        nextHandle += 1;
        scheduled += 1;
        callbacks.set(handle, callback);
        return handle;
      },
      cancel: (handle) => {
        cancelled.push(handle);
        callbacks.delete(handle);
      },
    };
    let gestureLive = false;
    const driver: SurfaceRefillDriver = {
      isPending: () => {
        // Cycles through the scripted sequence, then keeps the last value.
        const value = pendingSequence[Math.min(pendingIndex, pendingSequence.length - 1)] ?? false;
        pendingIndex += 1;
        return value;
      },
      isGestureLive: () => gestureLive,
    };
    return {
      state,
      scheduler,
      driver,
      paint: () => {
        paints += 1;
      },
      paints: () => paints,
      runScheduled: () => {
        const callback = callbacks.get(nextHandle - 1);
        if (callback !== undefined) callback();
      },
      scheduledCount: () => scheduled,
      cancelled: () => cancelled,
      setGestureLive: (value: boolean) => {
        gestureLive = value;
      },
    } as ReturnType<typeof makeHarness>;
  }

  it('paints once per frame until the pending signal clears', () => {
    const harness = makeHarness([true, true, true, false]);
    startSurfaceRefill(harness.state, harness.driver, harness.scheduler, harness.paint);
    expect(harness.scheduledCount()).toBe(1);
    expect(harness.paints()).toBe(0);

    harness.runScheduled(); // step 1: paints, still pending → reschedules
    expect(harness.paints()).toBe(1);
    expect(harness.scheduledCount()).toBe(2);

    harness.runScheduled(); // step 2: paints, still pending → reschedules
    expect(harness.paints()).toBe(2);

    harness.runScheduled(); // step 3: paints, pending now false → stops
    expect(harness.paints()).toBe(3);
    expect(harness.scheduledCount()).toBe(3);
    expect(harness.state.frame).toBeNull();
    expect(harness.state.steps).toBe(0);
  });

  it('does nothing when no surfaces are pending', () => {
    const harness = makeHarness([false]);
    startSurfaceRefill(harness.state, harness.driver, harness.scheduler, harness.paint);
    expect(harness.scheduledCount()).toBe(0);
    expect(harness.paints()).toBe(0);
  });

  it('never starts while a zoom gesture is live — the settle timer owns that', () => {
    const harness = makeHarness([true]);
    (harness as unknown as { setGestureLive: (v: boolean) => void }).setGestureLive(true);
    startSurfaceRefill(harness.state, harness.driver, harness.scheduler, harness.paint);
    expect(harness.scheduledCount()).toBe(0);
    expect(harness.paints()).toBe(0);
  });

  it('stops mid-loop when a gesture goes live', () => {
    const harness = makeHarness([true, true]);
    startSurfaceRefill(harness.state, harness.driver, harness.scheduler, harness.paint);
    harness.runScheduled(); // step 1 → rescheduled
    expect(harness.scheduledCount()).toBe(2);
    (harness as unknown as { setGestureLive: (v: boolean) => void }).setGestureLive(true);
    harness.runScheduled(); // step 2: gesture live → no reschedule
    expect(harness.paints()).toBe(2);
    expect(harness.scheduledCount()).toBe(2);
    expect(harness.state.frame).toBeNull();
  });

  it('is single-flight: a second start while scheduled joins, never doubles', () => {
    const harness = makeHarness([true, false]);
    startSurfaceRefill(harness.state, harness.driver, harness.scheduler, harness.paint);
    startSurfaceRefill(harness.state, harness.driver, harness.scheduler, harness.paint);
    expect(harness.scheduledCount()).toBe(1);
    harness.runScheduled();
    expect(harness.paints()).toBe(1);
  });

  it('hard-stops after the step cap even if pending never clears', () => {
    const harness = makeHarness([true]);
    startSurfaceRefill(harness.state, harness.driver, harness.scheduler, harness.paint);
    for (let index = 0; index < SURFACE_REFILL_MAX_STEPS; index += 1) {
      harness.runScheduled();
    }
    expect(harness.paints()).toBe(SURFACE_REFILL_MAX_STEPS);
    expect(harness.state.frame).toBeNull();
    // A stuck pending signal cannot resurrect the loop on its own; a fresh
    // start after the cap begins a new bounded cycle.
    startSurfaceRefill(harness.state, harness.driver, harness.scheduler, harness.paint);
    expect(harness.scheduledCount()).toBe(SURFACE_REFILL_MAX_STEPS + 1);
  });

  it('stopSurfaceRefill cancels the scheduled frame and resets the step count', () => {
    const harness = makeHarness([true]);
    startSurfaceRefill(harness.state, harness.driver, harness.scheduler, harness.paint);
    const handle = harness.state.frame;
    expect(handle).not.toBeNull();
    stopSurfaceRefill(harness.state, harness.scheduler);
    expect(harness.state.frame).toBeNull();
    expect(harness.cancelled()).toContain(handle);
    expect(harness.paints()).toBe(0);
  });
});

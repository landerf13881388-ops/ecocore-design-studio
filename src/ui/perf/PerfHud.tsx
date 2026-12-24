import { memo, useEffect, useRef } from 'react';
import { readLastRenderDurationMs } from '../../engine/render/painter';

/**
 * v52.4 — live performance HUD.
 *
 * A permanent little readout for REAL work (not the benchmark): fps, current
 * frame time, the worst frame in the last few seconds, and long-task count.
 * The point is capture-in-the-act: when the app "suddenly lags", the number
 * next to that moment tells us whether the frame pipeline dropped (paint
 * cost) or the main thread went away (long task — script, not raster).
 *
 * v52.9 adds "paint ms" — the wall-clock duration of the LAST renderDocument
 * pass. Together with the frame delta it splits any slow moment into
 * "the canvas paint itself is expensive" (paint ≈ frame ms) vs "the main
 * thread was busy elsewhere" (paint ≪ frame ms — React, parse, IPC). That
 * split is what the load-window screenshot (6 fps / 158 ms / worst 351 ms)
 * could not tell us on its own.
 *
 * Rendering hygiene: the numbers are written straight into DOM text nodes on
 * the rAF tick. React renders this component exactly once per enable.
 */

const HUD_WINDOW_MS = 4000;
const HUD_LONG_TASK_WINDOW_MS = 10000;

interface LongTaskPulse {
  readonly at: number;
  readonly durationMs: number;
}

export const PerfHud = memo(function PerfHud({ enabled }: { readonly enabled: boolean }) {
  const fpsRef = useRef<HTMLSpanElement | null>(null);
  const frameRef = useRef<HTMLSpanElement | null>(null);
  const worstRef = useRef<HTMLSpanElement | null>(null);
  const paintRef = useRef<HTMLSpanElement | null>(null);
  const tasksRef = useRef<HTMLSpanElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!enabled) return undefined;
    let handle = 0;
    let last = performance.now();
    const samples: LongTaskPulse[] = [];
    const pulses: LongTaskPulse[] = [];

    let observer: PerformanceObserver | null = null;
    try {
      observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.entryType === 'longtask') {
            pulses.push({ at: performance.now(), durationMs: entry.duration });
          }
        }
      });
      observer.observe({ type: 'longtask', buffered: false });
    } catch {
      observer = null;
    }

    const loop = (): void => {
      const now = performance.now();
      const delta = now - last;
      last = now;
      if (delta > 0 && fpsRef.current !== null) {
        fpsRef.current.textContent = `${(1000 / delta).toFixed(0)}`;
      }
      if (frameRef.current !== null) {
        frameRef.current.textContent = `${delta.toFixed(1)}`;
      }
      samples.push({ at: now, durationMs: delta });
      while (samples.length > 0 && samples[0]!.at < now - HUD_WINDOW_MS) {
        samples.shift();
      }
      if (worstRef.current !== null) {
        const worst = samples.reduce((max, sample) => Math.max(max, sample.durationMs), 0);
        worstRef.current.textContent = `${worst.toFixed(0)}`;
      }
      if (paintRef.current !== null) {
        const paintMs = readLastRenderDurationMs();
        paintRef.current.textContent = Number.isFinite(paintMs) && paintMs > 0
          ? paintMs.toFixed(1)
          : '—';
      }
      while (pulses.length > 0 && pulses[0]!.at < now - HUD_LONG_TASK_WINDOW_MS) {
        pulses.shift();
      }
      if (tasksRef.current !== null) {
        tasksRef.current.textContent = `${pulses.length}`;
      }
      if (rootRef.current !== null) {
        const fps = delta > 0 ? 1000 / delta : 0;
        rootRef.current.dataset.tone = fps >= 50 ? 'good' : fps >= 30 ? 'ok' : 'bad';
        rootRef.current.dataset.spike = samples.some((sample) => sample.durationMs > 100) ? 'yes' : 'no';
      }
      handle = window.requestAnimationFrame(loop);
    };
    handle = window.requestAnimationFrame(loop);
    return () => {
      window.cancelAnimationFrame(handle);
      observer?.disconnect();
    };
  }, [enabled]);

  if (!enabled) return null;
  return (
    <div className="perf-hud" ref={rootRef} data-testid="perf-hud" data-tone="good" data-spike="no">
      <span className="perf-hud-metric">
        <b ref={fpsRef}>—</b> fps
      </span>
      <span className="perf-hud-metric">
        <b ref={frameRef}>—</b> ms
      </span>
      <span className="perf-hud-metric">
        worst <b ref={worstRef}>—</b> ms
      </span>
      <span className="perf-hud-metric">
        paint <b ref={paintRef}>—</b> ms
      </span>
      <span className="perf-hud-metric">
        LT <b ref={tasksRef}>0</b>/10s
      </span>
    </div>
  );
});

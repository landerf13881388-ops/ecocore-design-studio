// v51.5: terminal echo — the report also lands in the launcher terminal.
import type { DeferredHydrationReport } from '../engine/assets/asset-store';
import { emitTraceLine } from '../engine/document/trace-echo';

export type OpenTraceStage = 'read' | 'parse' | 'hydrate';

export interface OpenTrace {
  readonly id: string;
  begin: (stage: OpenTraceStage) => void;
  end: (stage: OpenTraceStage) => void;
  record: (stage: OpenTraceStage, durationMs: number) => void;
  finish: (file: string) => void;
  /**
   * v51.7: the background hydration pump's ONE aggregate line. The pump's
   * silent sibling reader retired the per-asset native-range lines, so this
   * report is the only hydration story the terminal tells. It fires AFTER
   * finish() by design (hydration never gates the open), so — unlike
   * begin/end/record — this method stays valid past finish.
   */
  hydration: (report: DeferredHydrationReport) => void;
}

let nextTraceNumber = 1;
let hasStartedOpen = false;

/**
 * v52.12: the last finished open's reports, retained so the diagnostics
 * bundle can embed the load-phase story (read/parse/hydrate timings) without
 * the user having to copy terminal lines. Never accumulates — one slot.
 */
let lastFinishReport: unknown = null;
let lastHydrationPayload: unknown = null;

export interface LastOpenTraceReports {
  /** The `finish()` aggregate: id/file/cold/totalMs/stagesMs. */
  readonly finish: unknown;
  /** The hydration pump's aggregate: assets/hydrated/failed/bytes/durationMs. */
  readonly hydration: unknown;
}

/** Returns the last open's reports, or null when no open has finished yet. */
export function getLastOpenTraceReports(): LastOpenTraceReports | null {
  if (lastFinishReport === null && lastHydrationPayload === null) return null;
  return { finish: lastFinishReport, hydration: lastHydrationPayload };
}

function traceNow(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now();
}

/**
 * v51.3: OpenTrace — the open path's counterpart of SaveTrace. A future
 * feature can silently push a 115-image Open back over a second again, so
 * the under-overlay phases are measured and reported in ONE console line
 * that can be pasted straight into a bug report. Like SaveTrace, this
 * intentionally records data only; it never selects or alters an open path.
 */
export function createOpenTrace(): OpenTrace {
  const id = `${Date.now()}-${nextTraceNumber++}`;
  const cold = !hasStartedOpen;
  hasStartedOpen = true;
  const active = new Map<OpenTraceStage, number>();
  const durations = new Map<OpenTraceStage, number>();
  const measuredDurations = new Map<OpenTraceStage, number>();
  const startedAt = traceNow();
  let finished = false;

  const begin = (stage: OpenTraceStage): void => {
    if (finished || active.has(stage)) return;
    active.set(stage, traceNow());
  };

  const end = (stage: OpenTraceStage): void => {
    if (finished) return;
    const started = active.get(stage);
    if (started === undefined) return;
    durations.set(stage, (durations.get(stage) ?? 0) + traceNow() - started);
    active.delete(stage);
  };

  const record = (stage: OpenTraceStage, durationMs: number): void => {
    if (finished || !Number.isFinite(durationMs) || durationMs < 0) return;
    measuredDurations.set(stage, durationMs);
  };

  return {
    id,
    begin,
    end,
    record,
    hydration: (report: DeferredHydrationReport) => {
      // v52.12: retain for the diagnostics bundle (single slot, overwritten).
      lastHydrationPayload = report;
      emitTraceLine('[Studio][OpenTrace]', {
        id,
        stage: 'hydrate',
        assets: report.assets,
        hydrated: report.hydrated,
        failed: report.failed,
        bytes: report.bytes,
        // v51.8: the priority set's story — how many of the document-order
        // ids the pump ran first, and how long they took to settle (the
        // "visible canvas ready" number, vs durationMs = the whole pump).
        ...(report.priorityMs === undefined
          ? {}
          : { priorityAssets: report.priorityAssets, priorityMs: report.priorityMs }),
        durationMs: Number(report.durationMs.toFixed(2)),
      });
    },
    finish: (file: string) => {
      if (finished) return;
      finished = true;
      // Abandoned stages (an error path left one open) still count toward
      // their stage so the report never hides time that was spent.
      for (const [stage, started] of active) {
        durations.set(stage, (durations.get(stage) ?? 0) + traceNow() - started);
      }
      active.clear();
      const report = {
        id,
        file,
        cold,
        totalMs: Number((traceNow() - startedAt).toFixed(2)),
        stagesMs: Object.fromEntries(
          [...new Set([...durations.keys(), ...measuredDurations.keys()])].map((stage) => {
            const duration = measuredDurations.get(stage) ?? durations.get(stage) ?? 0;
            return [stage, Number(duration.toFixed(2))];
          }),
        ),
      };
      // v52.12: retain for the diagnostics bundle (single slot, overwritten).
      lastFinishReport = report;
      // v51.5: emitTraceLine also forwards a single-line rendering to the
      // terminal sink installed by App.tsx (see trace-echo.ts).
      emitTraceLine('[Studio][OpenTrace]', report);
    },
  };
}

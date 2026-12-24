// v51.5: terminal echo (see trace-echo.ts) — engine stays runtime-agnostic.
import { emitTraceLine } from './trace-echo';

export type SaveTraceStage =
  | 'serialize'
  | 'crc'
  | 'zip'
  | 'bytes'
  | 'tauri-invoke'
  | 'native-write'
  | 'browser-write';

type MarkPhase = 'start' | 'end';

export interface SaveTrace {
  readonly id: string;
  readonly label: string;
  readonly cold: boolean;
  mark: (stage: SaveTraceStage, phase: MarkPhase) => void;
  record: (stage: SaveTraceStage, durationMs: number) => void;
  finish: () => void;
}

let nextTraceNumber = 1;
let hasStartedSave = false;

function traceNow(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now();
}

function markPerformance(name: string): void {
  if (typeof performance !== 'undefined' && typeof performance.mark === 'function') {
    performance.mark(name);
  }
}

/**
 * Development instrumentation for measuring the existing Save pipeline.
 * It intentionally records data only; it does not select or alter a Save path.
 * `cold` labels the first instrumented Save attempt in this app/module session.
 */
export function createSaveTrace(label: string): SaveTrace {
  const id = `${Date.now()}-${nextTraceNumber++}`;
  const cold = !hasStartedSave;
  hasStartedSave = true;
  const prefix = `studio.save.${id}`;
  const active = new Map<SaveTraceStage, number>();
  const durations = new Map<SaveTraceStage, number>();
  const measuredDurations = new Map<SaveTraceStage, number>();
  const startedAt = traceNow();
  let finished = false;

  const mark = (stage: SaveTraceStage, phase: MarkPhase): void => {
    const markName = `${prefix}.${stage}.${phase}.${Math.round(traceNow() * 1000)}`;
    markPerformance(markName);
    if (phase === 'start') {
      active.set(stage, traceNow());
      return;
    }
    const started = active.get(stage);
    if (started === undefined) return;
    durations.set(stage, (durations.get(stage) ?? 0) + traceNow() - started);
    active.delete(stage);
  };

  const record = (stage: SaveTraceStage, durationMs: number): void => {
    if (Number.isFinite(durationMs) && durationMs >= 0) {
      measuredDurations.set(stage, durationMs);
    }
  };

  return {
    id,
    label,
    cold,
    mark,
    record,
    finish: () => {
      if (finished) return;
      finished = true;
      const endedAt = traceNow();
      markPerformance(`${prefix}.total.end.${Math.round(endedAt * 1000)}`);
      const report = {
        id,
        label,
        cold,
        totalMs: Number((endedAt - startedAt).toFixed(2)),
        stagesMs: Object.fromEntries(
          [...new Set([...durations.keys(), ...measuredDurations.keys()])].map((stage) => {
            const duration = measuredDurations.get(stage) ?? durations.get(stage) ?? 0;
            return [stage, Number(duration.toFixed(2))];
          }),
        ),
      };
      // v51.5: also echoed into the launcher terminal when the UI installed
      // a sink — the user watches the terminal, not the DevTools console.
      emitTraceLine('[Studio][SaveTrace]', report);
    },
  };
}

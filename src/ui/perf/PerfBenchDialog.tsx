import { memo, useEffect, useRef, useState } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import type { DocumentStore } from '../../engine/document/store';
import type { NodeId } from '../../engine/scene/ids';
import { createFrame, createImage } from '../../engine/scene/factory';
import { centerOn, createCamera, panByScreen, worldToScreen, type Camera } from '../../engine/viewport/camera';
import { isTauriRuntime } from '../../shell/native-project-file';
import type { Tool } from '../tool';
import type { CanvasStageHandle } from '../CanvasStage';
import {
  BENCH_APP_VERSION,
  BENCH_PRESETS,
  collectDeviceInfo,
  computeFrameStats,
  findBenchPreset,
  formatReportText,
  planBenchScene,
  summarizeFindings,
  type BenchReport,
  type BenchScenePlan,
  type DeviceInfo,
  type ScenarioLongTaskEntry,
  type ScenarioResult,
  type ScenarioSurfaceStats,
} from './bench-core';
import { clearImageCache, readImageSurfaceStats, type ImageSurfaceStats } from '../../engine/render/painter';
import { emitTraceLine } from '../../engine/document/trace-echo';
import { downloadTextFile, timestampSlug as sharedTimestampSlug } from '../download';

/**
 * v52.4 — the on-device half of the performance benchmark.
 *
 * Why this exists: every headless probe of the lag reports came back green
 * (M6C_CHROMIUM_BENCHMARK.md), because the sandbox lacks the user's GPU,
 * compositor and real window. This dialog runs INSIDE the real app — real
 * React shell, real wheel handler, real pointer pipeline, real painter —
 * drives it with synthetic input at display rate, and produces a report the
 * user can send back as a file.
 *
 * Measurement rules the implementation must keep:
 *   1. No React state changes while a scenario is measuring (a re-render of
 *      this dialog would pollute the very numbers it reports). Live progress
 *      is written straight into DOM nodes through refs.
 *   2. Scenario input goes through the app's REAL entry points: camera via
 *      the shell's setCamera, wheel via dispatched WheelEvents on the stage
 *      canvas, drags via dispatched PointerEvents.
 *   3. The rAF monitor adds exactly one callback per frame — itself.
 */

const SCENARIO_COOLDOWN_MS = 700;
const DECODE_SETTLE_MS = 2500;
const PHOTO_JPEG_QUALITY = 0.88;

interface PhotoAsset {
  readonly assetId: string;
  readonly mime: string;
  readonly byteLength: number;
}

export interface PerfBenchDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly store: DocumentStore;
  /** Always-fresh camera readout (the shell re-renders per camera change). */
  readonly cameraRef: MutableRefObject<Camera>;
  readonly onCameraChange: (camera: Camera) => void;
  readonly tool: Tool;
  readonly onToolChange: (tool: Tool) => void;
  readonly onSelectionChange: (ids: NodeId[]) => void;
  readonly canvasStageRef: RefObject<CanvasStageHandle | null>;
  readonly hudEnabled: boolean;
  readonly onHudToggle: (enabled: boolean) => void;
  readonly onNotify?: (message: string) => void;
}

type Phase = 'idle' | 'running' | 'done';

interface BenchSceneState {
  readonly plan: BenchScenePlan;
  readonly frameIds: readonly NodeId[];
  readonly imageIds: readonly NodeId[];
}

/* ── Instrumentation ───────────────────────────────────────────────────── */

class FrameMonitor {
  private deltas: number[] = [];
  private last = 0;
  private handle = 0;
  private startedAt = 0;
  private onTick: ((elapsedMs: number, deltaMs: number) => void) | null = null;

  start(onTick: (elapsedMs: number, deltaMs: number) => void): void {
    this.deltas = [];
    this.onTick = onTick;
    this.last = performance.now();
    this.startedAt = this.last;
    const loop = (): void => {
      const now = performance.now();
      const delta = now - this.last;
      this.last = now;
      this.deltas.push(delta);
      this.onTick?.(now - this.startedAt, delta);
      this.handle = window.requestAnimationFrame(loop);
    };
    this.handle = window.requestAnimationFrame(loop);
  }

  stop(): number[] {
    window.cancelAnimationFrame(this.handle);
    // If the final frame was blocked, no rAF callback may arrive after the
    // block before the scenario timer stops the monitor. Record the open tail
    // explicitly; otherwise a terminal freeze can disappear from max/jank.
    const now = performance.now();
    const finalDelta = now - this.last;
    if (this.last > 0 && Number.isFinite(finalDelta) && finalDelta > 0) {
      this.deltas.push(finalDelta);
    }
    this.onTick = null;
    return this.deltas;
  }
}

class LongTaskTracker {
  private observer: PerformanceObserver | null = null;
  private observerAvailable = false;
  private durations: number[] = [];
  private entries: ScenarioLongTaskEntry[] = [];
  private startedAt = 0;

  private consume(entries: readonly PerformanceEntry[]): void {
    for (const entry of entries) {
      if (entry.entryType !== 'longtask') continue;
      this.durations.push(entry.duration);
      // v52.6: WHEN the task started (relative to the scenario) is the
      // datum that pinpoints the phase — zoom-in sweep, rung crossing or
      // pinned-at-extreme. Capped so a pathological run can't bloat the
      // report.
      if (this.entries.length < 32) {
        this.entries.push({
          startMs: Math.max(0, entry.startTime - this.startedAt),
          durationMs: entry.duration,
        });
      }
    }
  }

  start(): void {
    this.durations = [];
    this.entries = [];
    this.observerAvailable = false;
    this.startedAt =
      typeof performance !== 'undefined' ? performance.now() : 0;
    if (typeof PerformanceObserver === 'undefined') return;
    try {
      this.observer = new PerformanceObserver((list) => {
        this.consume(list.getEntries());
      });
      this.observer.observe({ type: 'longtask', buffered: false });
      this.observerAvailable = true;
    } catch {
      // Long-task reporting is best-effort: WebView2 has it, tests may not.
      this.observer = null;
    }
  }

  stop(): {
    longTasks: number;
    longTaskTotalMs: number;
    longTaskMaxMs: number;
    longTaskEntries: ScenarioLongTaskEntry[];
    longTaskObserverAvailable: boolean;
  } {
    // PerformanceObserver delivery is asynchronous. Drain records that have
    // already been produced before disconnecting; otherwise a task ending at
    // the scenario boundary can be silently omitted from the report.
    if (this.observer !== null) {
      this.consume(this.observer.takeRecords());
      this.observer.disconnect();
    }
    this.observer = null;
    const total = this.durations.reduce((sum, value) => sum + value, 0);
    const max = this.durations.reduce((max, value) => Math.max(max, value), 0);
    return {
      longTasks: this.durations.length,
      longTaskTotalMs: total,
      longTaskMaxMs: max,
      longTaskEntries: this.entries,
      longTaskObserverAvailable: this.observerAvailable,
    };
  }
}

function readHeap(): number | null {
  const memory = (performance as unknown as { memory?: { usedJSHeapSize?: number } }).memory;
  return typeof memory?.usedJSHeapSize === 'number' ? memory.usedJSHeapSize : null;
}

/** v52.6: painter image-surface deltas across one scenario. */
function surfaceDelta(
  before: ImageSurfaceStats,
  after: ImageSurfaceStats,
): ScenarioSurfaceStats {
  return {
    builds: Math.max(0, after.totalBuilds - before.totalBuilds),
    gestureBuilds: Math.max(
      0,
      after.totalBuildsDuringGesture - before.totalBuildsDuringGesture,
    ),
    // This is the last-pass value; the build count above is the scenario
    // delta. Keeping the scopes distinct prevents a previous pass's global
    // maximum from being attributed to the current scenario.
    buildMaxMs: after.lastPassBuildMaxMs,
    evictions: Math.max(0, after.totalEvictions - before.totalEvictions),
    staleServed: after.lastPassStaleServed,
    deferred: after.lastPassDeferred,
    directDraws: after.lastPassDirectDraws,
    thumbServed: after.lastPassThumbServed,
    coldStanddowns: after.lastPassColdStanddowns,
    imagePlaceholders: after.lastPassImagePlaceholders,
    surfaceDemand: after.lastPassDemand,
    cacheEntries: after.cacheEntries,
    cacheBytes: after.cacheBytes,
  };
}

/**
 * The per-scenario telemetry line. "0 builds · 0 evictions" during a wheel
 * sweep is the v52.6 health signature; any surviving freeze with those
 * numbers exonerates the surface path and points at GC/driver/React instead.
 * v52.8 adds the thumb count: a healthy zoom sweep now reads high thumb
 * serves with 0 direct draws (the 256px tier replaced the full-res scans).
 * v52.10 adds cold stand-downs: a healthy gesture reads standdowns > 0 with
 * direct ≤ 1 — the metered first-sample budget holding the line.
 */
function surfaceNote(stats: ScenarioSurfaceStats): string {
  const mb = (bytes: number): string => `${(bytes / 1048576).toFixed(0)} MB`;
  return (
    `surfaces: ${stats.builds} builds (${stats.gestureBuilds ?? 0} during gesture; ` +
    `last-pass max ${stats.buildMaxMs.toFixed(1)} ms) · ` +
    `${stats.evictions} evictions · last pass: ${stats.staleServed} stale, ` +
    `${stats.deferred} deferred, ${stats.directDraws} direct, ${stats.thumbServed} thumb, ` +
    `${stats.coldStanddowns} cold-standdown, ${stats.imagePlaceholders ?? 0} placeholders, ` +
    `${stats.surfaceDemand ?? 0} demand · ` +
    `cache ${stats.cacheEntries} @ ${mb(stats.cacheBytes)}`
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/* ── Device probe: moved to bench-core in v52.12 — shared with the
 * diagnostics bundle so both reports self-identify identically. ───────── */

/* ── Photo generation ─────────────────────────────────────────────────── */

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A deterministic "photo": gradient sky, soft blobs, stripes and a dense
 * speckle pass. The speckle matters — flat gradients compress to a JPEG of a
 * few KB and exercise none of the decode/raster cost real photos carry.
 */
async function generatePhotoBlob(width: number, height: number, seed: number): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('2D canvas unavailable');
  const rand = mulberry32(seed);
  const hue = Math.floor(rand() * 360);
  const gradient = ctx.createLinearGradient(0, 0, width * 0.3, height);
  gradient.addColorStop(0, `hsl(${hue} 72% 64%)`);
  gradient.addColorStop(1, `hsl(${(hue + 45) % 360} 66% 28%)`);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
  for (let index = 0; index < 9; index += 1) {
    ctx.fillStyle = `hsla(${(hue + index * 37) % 360} 82% 55% 0.35)`;
    ctx.beginPath();
    ctx.arc(rand() * width, rand() * height, 40 + rand() * Math.min(width, height) / 6, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 0.22;
  for (let index = 0; index < 7; index += 1) {
    ctx.fillStyle = `hsl(${(hue + 180 + index * 11) % 360} 90% 60%)`;
    ctx.fillRect(rand() * width, 0, 12 + rand() * 70, height);
  }
  ctx.globalAlpha = 1;
  const speckles = Math.floor((width * height) / 900);
  for (let index = 0; index < speckles; index += 1) {
    ctx.fillStyle = `hsla(0 0% ${Math.floor(rand() * 100)}% / ${0.25 + rand() * 0.5})`;
    ctx.fillRect(rand() * width, rand() * height, 2, 2);
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob === null ? reject(new Error('JPEG encode failed')) : resolve(blob)),
      'image/jpeg',
      PHOTO_JPEG_QUALITY,
    );
  });
}

/* ── Scene placement ───────────────────────────────────────────────────── */

/** Where the bench scene starts: to the right of every root-level artboard. */
function benchSceneOrigin(store: DocumentStore): { x: number; y: number } {
  let maxX = 0;
  let foundAny = false;
  for (const node of Object.values(store.nodes)) {
    if (node.parent !== store.rootId || node.type !== 'frame' || !node.isArtboard) continue;
    foundAny = true;
    maxX = Math.max(maxX, node.position.x + node.size.width);
  }
  return { x: foundAny ? maxX + 400 : 0, y: 0 };
}

function findStageCanvas(): HTMLCanvasElement | null {
  return document.querySelector<HTMLCanvasElement>('canvas.stage-canvas');
}

function timestampSlug(): string {
  // v52.12: shared helper (now second-precise); thin alias keeps call sites.
  return sharedTimestampSlug();
}

const ABORTED = Symbol('bench-aborted');

/* ── Dialog ────────────────────────────────────────────────────────────── */

export const PerfBenchDialog = memo(function PerfBenchDialog({
  open,
  onClose,
  store,
  cameraRef,
  onCameraChange,
  tool,
  onToolChange,
  onSelectionChange,
  canvasStageRef,
  hudEnabled,
  onHudToggle,
  onNotify,
}: PerfBenchDialogProps) {
  const [presetId, setPresetId] = useState('heavy');
  const [phase, setPhase] = useState<Phase>('idle');
  const [report, setReport] = useState<BenchReport | null>(null);
  const [scene, setScene] = useState<BenchSceneState | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Incremented per run AND on close/unmount — every await checks it. */
  const runTokenRef = useRef(0);
  const monitorRef = useRef<FrameMonitor | null>(null);
  const longTaskRef = useRef<LongTaskTracker | null>(null);
  const scenarioLabelRef = useRef<HTMLSpanElement | null>(null);
  const liveFpsRef = useRef<HTMLSpanElement | null>(null);
  const progressFillRef = useRef<HTMLDivElement | null>(null);

  // Closing the dialog (or unmounting it) aborts a live run: the runner's
  // next await throws ABORTED and the finally block stops all instruments.
  useEffect(
    () => () => {
      runTokenRef.current += 1;
      monitorRef.current?.stop();
      longTaskRef.current?.stop();
    },
    [],
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        runTokenRef.current += 1;
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const setLiveScenario = (label: string): void => {
    if (scenarioLabelRef.current !== null) scenarioLabelRef.current.textContent = label;
  };

  const setProgress = (fraction: number): void => {
    if (progressFillRef.current !== null) {
      progressFillRef.current.style.width = `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%`;
    }
  };

  const removeScene = (): void => {
    if (scene === null) return;
    // Frames first: their descendants go with them. But a photo the drag
    // scenario hauled OUT of its frame now lives on the pasteboard (the
    // move reparents it) — sweep the image ids afterwards so no orphan
    // benchmark content survives the cleanup.
    for (const frameId of scene.frameIds) {
      if (store.getNode(frameId) !== undefined) store.remove(frameId, 'Remove benchmark scene');
    }
    for (const imageId of scene.imageIds) {
      if (store.getNode(imageId) !== undefined) store.remove(imageId, 'Remove benchmark scene');
    }
    setScene(null);
    onSelectionChange([]);
    canvasStageRef.current?.fitArtboards();
  };

  const runBenchmark = (): void => {
    if (phase === 'running') return;
    const token = runTokenRef.current + 1;
    runTokenRef.current = token;
    const isAlive = (): boolean => runTokenRef.current === token;

    const preset = findBenchPreset(presetId);
    const plan = planBenchScene(preset, benchSceneOrigin(store).x, 0);
    const monitor = new FrameMonitor();
    const longTasks = new LongTaskTracker();
    monitorRef.current = monitor;
    longTaskRef.current = longTasks;
    const startedAtIso = new Date().toISOString();
    const scenarios: ScenarioResult[] = [];

    const check = (): void => {
      if (!isAlive()) throw ABORTED;
    };
    const wait = async (ms: number): Promise<void> => {
      await sleep(ms);
      check();
    };
    const timedScenario = async (
      id: string,
      label: string,
      durationMs: number,
      onTick: (elapsedMs: number, deltaMs: number) => void,
      notes: readonly string[] = [],
    ): Promise<void> => {
      setLiveScenario(label);
      await wait(SCENARIO_COOLDOWN_MS);
      const heapStart = readHeap();
      const surfacesBefore = readImageSurfaceStats();
      longTasks.start();
      monitor.start((elapsed, delta) => {
        if (liveFpsRef.current !== null && delta > 0) {
          liveFpsRef.current.textContent = `${(1000 / delta).toFixed(0)} fps`;
        }
        onTick(elapsed, delta);
      });
      await wait(durationMs);
      const deltas = monitor.stop();
      const taskStats = longTasks.stop();
      const surfacesAfter = readImageSurfaceStats();
      const surfaceStats = surfaceDelta(surfacesBefore, surfacesAfter);
      scenarios.push({
        id,
        label,
        durationMs,
        ...computeFrameStats(deltas),
        ...taskStats,
        ...(taskStats.longTaskEntries.length > 0
          ? { longTaskEntries: taskStats.longTaskEntries }
          : {}),
        surfaceStats,
        heapStartBytes: heapStart,
        heapEndBytes: readHeap(),
        notes: [
          ...notes,
          surfaceNote(surfaceStats),
        ],
      });
    };

    setPhase('running');
    setReport(null);
    setError(null);
    setScene(null);
    setProgress(0.02);

    void (async () => {
      try {
        /* 1 — build the stress scene through the REAL import pipeline. */
        // v52.14: bound each run's image state. Every run registers 72 fresh
        // blobs (768 MB decoded) and the painter caches are keyed by object
        // URL with no eviction — three runs in one session ended up holding
        // gigabytes of decoded RGBA next to the open document, and every
        // interaction slowed 1.5-2.5x on the shared-memory iGPU. Dropping
        // decoded images, thumbs and resampled surfaces here keeps every run
        // comparable; live content re-decodes through the thumb pipeline.
        clearImageCache();
        setLiveScenario('Building scene');
        const assets: PhotoAsset[] = [];
        const generationStart = performance.now();
        for (let index = 0; index < plan.images.length; index += 1) {
          check();
          const blob = await generatePhotoBlob(
            preset.photoWidth,
            preset.photoHeight,
            index + 1,
          );
          const metadata = await store.assetStore.register(blob, {
            mime: 'image/jpeg',
            width: preset.photoWidth,
            height: preset.photoHeight,
          });
          assets.push({
            assetId: metadata.assetId,
            mime: metadata.mime,
            byteLength: metadata.byteLength,
          });
          setProgress(0.02 + (0.28 * (index + 1)) / plan.images.length);
        }
        const registerMs = performance.now() - generationStart;
        const frameIds: NodeId[] = [];
        const imageIds: NodeId[] = [];
        const addStart = performance.now();
        store.transact('Benchmark scene', () => {
          for (const frameSlot of plan.frames) {
            const frame = store.add(
              createFrame({
                name: `Bench frame ${frameSlot.index + 1}`,
                position: { x: frameSlot.x, y: frameSlot.y },
                size: { width: frameSlot.width, height: frameSlot.height },
                fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
                isArtboard: true,
                clipsContent: true,
              }),
              store.rootId,
              undefined,
              'Benchmark scene',
            );
            frameIds.push(frame.id);
          }
          for (const slot of plan.images) {
            const asset = assets[slot.index]!;
            const image = store.add(
              createImage({
                name: `Bench photo ${slot.index + 1}`,
                src: '',
                assetId: asset.assetId,
                assetMetadata: {
                  mime: asset.mime,
                  byteLength: asset.byteLength,
                  width: preset.photoWidth,
                  height: preset.photoHeight,
                },
                position: { x: slot.localX, y: slot.localY },
                size: { width: slot.width, height: slot.height },
                fit: 'cover',
              }),
              frameIds[slot.frameIndex]!,
              undefined,
              'Benchmark scene',
            );
            imageIds.push(image.id);
          }
        });
        const addMs = performance.now() - addStart;
        setScene({ plan, frameIds, imageIds });
        setProgress(0.32);
        scenarios.push({
          id: 'setup',
          label: 'Scene build (asset register + nodes)',
          durationMs: registerMs + addMs,
          ...computeFrameStats([]),
          longTasks: 0,
          longTaskTotalMs: 0,
          longTaskMaxMs: 0,
          heapStartBytes: null,
          heapEndBytes: readHeap(),
          notes: [
            `${plan.images.length} photos registered in ${registerMs.toFixed(0)} ms (${(plan.decodedBitmapBytes / 1048576).toFixed(0)} MB decoded RGBA)`,
            `nodes added in ${addMs.toFixed(0)} ms (one history entry)`,
          ],
        });

        /* 2 — frame the whole scene like a fresh document would. */
        canvasStageRef.current?.fitArtboards();
        await wait(400);

        /* 3 — decode cascade: images painting in as they decode. */
        await timedScenario(
          'decode-settle',
          'Decode settle',
          DECODE_SETTLE_MS,
          () => {},
          ['informational — first paints while photos decode'],
        );
        setProgress(0.42);

        /* 4 — idle baseline. */
        await timedScenario('idle', 'Idle', 3000, () => {});
        setProgress(0.5);

        /* 5 — programmatic pan through the shell camera (the exact state
           path a space-drag or hand tool drives). */
        await timedScenario('pan', 'Pan (camera)', 4000, (elapsed) => {
          const wobble = Math.sin((elapsed / 4000) * Math.PI * 6);
          const vertical = Math.cos((elapsed / 4000) * Math.PI * 4);
          onCameraChange(
            panByScreen(cameraRef.current, { x: -14 * wobble, y: -9 * vertical }),
          );
        });
        setProgress(0.6);

        /* 6 — wheel pan through the REAL wheel listener on the canvas. */
        const canvas = findStageCanvas();
        if (canvas === null) throw new Error('Stage canvas not found');
        const rect = canvas.getBoundingClientRect();
        const dispatchWheel = (deltaX: number, deltaY: number, ctrl: boolean): void => {
          canvas.dispatchEvent(
            new WheelEvent('wheel', {
              bubbles: true,
              cancelable: true,
              clientX: rect.left + rect.width / 2,
              clientY: rect.top + rect.height / 2,
              deltaX,
              deltaY,
              ctrlKey: ctrl,
            }),
          );
        };
        /** v52.9: wheel event at an explicit canvas-local point (zoom anchors). */
        const dispatchWheelAt = (
          localX: number,
          localY: number,
          deltaX: number,
          deltaY: number,
          ctrl: boolean,
        ): void => {
          canvas.dispatchEvent(
            new WheelEvent('wheel', {
              bubbles: true,
              cancelable: true,
              clientX: rect.left + localX,
              clientY: rect.top + localY,
              deltaX,
              deltaY,
              ctrlKey: ctrl,
            }),
          );
        };
        await timedScenario('wheel-pan', 'Wheel pan', 3000, (elapsed) => {
          const sweep = Math.sin((elapsed / 3000) * Math.PI * 5);
          dispatchWheel(90 * sweep, 0, false);
        });
        setProgress(0.7);

        /* 7 — ctrl+wheel zoom at an off-centre anchor (exercises the
           anchored zoom math AND the painter's resample fast path). */
        // Fire on the first measured rAF, not five frames later. This keeps
        // the initial pre-gesture paint outside the zoom scenario's surface
        // delta; the event count remains display-rate independent for the
        // existing every-fifth-frame schedule.
        let zoomTick = 4;
        let wheelEvents = 0;
        await timedScenario('wheel-zoom', 'Wheel zoom (ctrl)', 4000, (elapsed) => {
          zoomTick += 1;
          if (zoomTick % 5 !== 0) return; // ~12 events/s, like a real wheel
          wheelEvents += 1;
          const direction = Math.floor(elapsed / 1000) % 2 === 0 ? -1 : 1;
          canvas.dispatchEvent(
            new WheelEvent('wheel', {
              bubbles: true,
              cancelable: true,
              clientX: rect.left + rect.width * 0.3,
              clientY: rect.top + rect.height * 0.28,
              deltaX: 0,
              deltaY: 60 * direction,
              ctrlKey: true,
            }),
          );
        });
        // The event count is only final once the scenario is over — patch it
        // into the just-recorded result (notes are frozen inside the entry).
        const wheelZoomResult = scenarios[scenarios.length - 1];
        if (wheelZoomResult !== undefined && wheelZoomResult.id === 'wheel-zoom') {
          scenarios[scenarios.length - 1] = {
            ...wheelZoomResult,
            notes: [
              ...wheelZoomResult.notes,
              `${wheelEvents} ctrl+wheel events (±60 deltaY, direction flipping each second)`,
            ],
          };
        }
        setProgress(0.8);

        /* 7b — the user's own repro, automated (v52.9 rewrite): zoom ONTO a
           real photo, then pan across its pixels. The v52.7-v52.8 build parked
           the camera at MAX_ZOOM anchored on whatever point the previous
           sweep converged to — usually empty pasteboard — so every pass drew
           ZERO images and the scenario measured a blank canvas (both v52.8
           on-device reports: last-pass counters all 0, "117-120 fps"). It now
           (1) re-centres on the drag photo at 0.5×, (2) ctrl+wheel zooms onto
           the photo's LIVE screen point until ~8× — the deep zoom band where
           pan re-samples the photo's full-res texture — and (3) wheel-pans
           across it with real per-notch deltas. The v52.7 contract still
           applies: a moving camera must measure ZERO surface builds. */
        const zoomPanSlot = plan.images[Math.floor(plan.images.length / 2)] ?? plan.images[0]!;
        const zoomPanFrame = plan.frames[zoomPanSlot.frameIndex]!;
        const zoomPanWorldCentre = {
          x: zoomPanFrame.x + zoomPanSlot.localX + zoomPanSlot.width / 2,
          y: zoomPanFrame.y + zoomPanSlot.localY + zoomPanSlot.height / 2,
        };
        const savedCamera = cameraRef.current;
        const DEEP_ZOOM_TARGET = 8;
        // Deterministic entry state: the photo centred at 0.5×, so the zoom
        // burst crosses the src/2 → src×4 band on real pixels every run.
        onCameraChange(
          createCamera({
            zoom: 0.5,
            x: zoomPanWorldCentre.x - rect.width,
            y: zoomPanWorldCentre.y - rect.height,
          }),
        );
        await wait(400);
        // Start the deep-zoom input on the first measured frame. If the
        // first event waits five frames, an initial settled paint can be
        // misattributed to "mid-motion" surface work.
        let zoomPanTick = 4;
        let zoomPanEvents = 0;
        await timedScenario('zoom-pan-max', 'Deep zoom on photo, then pan', 3600, (elapsed) => {
          zoomPanTick += 1;
          if (zoomPanTick % 5 !== 0) return; // ~12-24 events/s, like a real wheel
          zoomPanEvents += 1;
          if (elapsed < 900) {
            // Zoom-in burst onto the photo's live screen point: stops once the
            // deep-zoom target is reached so the pan phase always runs at ~8×.
            if (cameraRef.current.zoom >= DEEP_ZOOM_TARGET) return;
            const anchor = worldToScreen(cameraRef.current, zoomPanWorldCentre);
            dispatchWheelAt(
              Math.min(rect.width, Math.max(0, anchor.x)),
              Math.min(rect.height, Math.max(0, anchor.y)),
              0,
              -60,
              true,
            );
          } else {
            const t = (elapsed - 900) / 2700;
            dispatchWheel(110 * Math.sin(t * Math.PI * 4), 70 * Math.cos(t * Math.PI * 4), false);
          }
        });
        const zoomPanMaxResult = scenarios[scenarios.length - 1];
        if (zoomPanMaxResult !== undefined && zoomPanMaxResult.id === 'zoom-pan-max') {
          scenarios[scenarios.length - 1] = {
            ...zoomPanMaxResult,
            notes: [
              ...zoomPanMaxResult.notes,
              `${zoomPanEvents} wheel events (zoom onto photo centre to ~${DEEP_ZOOM_TARGET}x, then 2.7 s pan across its pixels)`,
            ],
          };
        }
        // Restore the camera so the drag/select baselines below stay put.
        onCameraChange(savedCamera);
        await wait(400);

        /* 8 — real pointer drag of a photo through the full gesture
           pipeline (hit test, transaction, coalesced paints). */
        const dragSlot = plan.images[Math.floor(plan.images.length / 2)] ?? plan.images[0]!;
        const dragFrame = plan.frames[dragSlot.frameIndex]!;
        const worldCentre = {
          x: dragFrame.x + dragSlot.localX + dragSlot.width / 2,
          y: dragFrame.y + dragSlot.localY + dragSlot.height / 2,
        };
        onCameraChange(centerOn(cameraRef.current, worldCentre, { width: rect.width, height: rect.height }));
        await wait(500);
        const previousTool = tool;
        if (previousTool !== 'select') onToolChange('select');
        await wait(200);
        const pointerBase = worldToScreen(cameraRef.current, worldCentre);
        const dispatchPointer = (
          type: 'pointerdown' | 'pointermove' | 'pointerup',
          dx: number,
          dy: number,
        ): void => {
          canvas.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              cancelable: true,
              pointerId: 4242,
              pointerType: 'mouse',
              isPrimary: true,
              button: type === 'pointermove' ? -1 : 0,
              buttons: type === 'pointerup' ? 0 : 1,
              clientX: rect.left + pointerBase.x + dx,
              clientY: rect.top + pointerBase.y + dy,
            }),
          );
        };
        dispatchPointer('pointerdown', 0, 0);
        await timedScenario('drag-image', 'Drag photo', 4000, (elapsed) => {
          const angle = (elapsed / 4000) * Math.PI * 5;
          dispatchPointer('pointermove', Math.cos(angle) * 55, Math.sin(angle) * 40);
        });
        dispatchPointer('pointerup', 0, 0);
        if (previousTool !== 'select') onToolChange(previousTool);
        setProgress(0.88);

        /* 9 — selection storm: every bench photo selected once, then cleared
           once — the panel/overlay re-render cost of a big selection. */
        let selectionMark = 0;
        await timedScenario(
          'select-all',
          'Select all photos',
          3000,
          (elapsed) => {
            if (selectionMark === 0 && elapsed >= 200) {
              selectionMark = 1;
              onSelectionChange([...imageIds]);
            } else if (selectionMark === 1 && elapsed >= 2000) {
              selectionMark = 2;
              onSelectionChange([]);
            }
          },
          [`${imageIds.length} nodes selected mid-scenario`],
        );
        setProgress(0.94);

        /* 10 — undo/redo of the drag and the scene transaction. */
        let lastUndoRedoStep = -1;
        await timedScenario(
          'undo-redo',
          'Undo / redo',
          3200,
          (elapsed) => {
            const step = Math.floor(elapsed / 800);
            // The old elapsed%800 window fired the same undo/redo operation on
            // several consecutive rAFs (roughly five times at 120 Hz), which
            // polluted this scenario with duplicate history work. One action
            // per 800 ms boundary is the intended workload.
            if (step === lastUndoRedoStep) return;
            lastUndoRedoStep = step;
            if (step % 2 === 0) store.undo();
            else store.redo();
          },
          ['undo restores the drag, redo restores the scene'],
        );
        setProgress(1);

        const finalReport: BenchReport = {
          appVersion: BENCH_APP_VERSION,
          presetId: preset.id,
          presetLabel: preset.label,
          startedAtIso,
          device: collectDeviceInfo(),
          scenarios,
        };
        // The same one-line terminal path used by SaveTrace/OpenTrace makes
        // the completed benchmark visible in a real Tauri terminal. This is
        // reporting only: the benchmark data and Save/painter algorithms do
        // not change, and browser/tests still receive the normal console echo.
        emitTraceLine('[Studio][BenchReport]', finalReport);
        setLiveScenario('Done');
        setReport(finalReport);
        setPhase('done');
      } catch (thrown) {
        monitor.stop();
        longTasks.stop();
        if (thrown === ABORTED) return;
        const message = thrown instanceof Error ? thrown.message : String(thrown);
        setError(message);
        setPhase('idle');
        onNotify?.(`Benchmark failed: ${message}`);
      }
    })();
  };

  const downloadJson = (): void => {
    if (report === null) return;
    downloadTextFile(
      `studio-bench-${report.presetId}-${timestampSlug()}.json`,
      JSON.stringify(report, null, 2),
      'application/json',
    );
  };

  const downloadText = (): void => {
    if (report === null) return;
    downloadTextFile(
      `studio-bench-${report.presetId}-${timestampSlug()}.txt`,
      formatReportText(report),
      'text/plain',
    );
  };

  const copyText = (): void => {
    if (report === null) return;
    const text = formatReportText(report);
    void navigator.clipboard
      .writeText(text)
      .then(() => onNotify?.('Benchmark report copied to clipboard.'))
      .catch(() => onNotify?.('Clipboard copy was blocked — use Download .txt instead.'));
  };

  if (!open) return null;
  const preset = findBenchPreset(presetId);
  const findings = report === null ? [] : summarizeFindings(report);

  return (
    <div className="perf-bench" role="dialog" aria-label="Performance benchmark" data-testid="perf-bench">
      <header className="perf-bench-head">
        <span>Performance benchmark</span>
        <button
          type="button"
          className="palette-row-close"
          aria-label="Close benchmark"
          title="Close"
          onClick={() => {
            runTokenRef.current += 1;
            onClose();
          }}
        >
          ×
        </button>
      </header>

      <div className="perf-bench-body">
        <label className="perf-bench-field">
          <span className="perf-bench-label">Stress preset</span>
          <select
            aria-label="Benchmark preset"
            value={presetId}
            disabled={phase === 'running'}
            onChange={(event) => setPresetId(event.target.value)}
          >
            {BENCH_PRESETS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>

        <p className="perf-bench-hint">
          Runs inside this document: {preset.artboards} frames × {preset.imagesPerArtboard} photos
          ({(planBenchScene(preset).decodedBitmapBytes / 1048576).toFixed(0)} MB decoded). Best in a
          fresh New document (Ctrl+N).
        </p>

        {phase !== 'running' ? (
          <button
            type="button"
            className="perf-bench-run"
            onClick={runBenchmark}
            data-testid="perf-bench-run"
          >
            Run benchmark
          </button>
        ) : (
          <div className="perf-bench-live" data-testid="perf-bench-live">
            <div className="perf-bench-progress">
              <div ref={progressFillRef} className="perf-bench-progress-fill" />
            </div>
            <div className="perf-bench-live-row">
              <span ref={scenarioLabelRef}>Starting…</span>
              <span ref={liveFpsRef} className="perf-bench-fps">
                — fps
              </span>
            </div>
            <button
              type="button"
              className="perf-bench-stop"
              onClick={() => {
                runTokenRef.current += 1;
              }}
            >
              Stop
            </button>
          </div>
        )}

        {error === null ? null : <p className="perf-bench-error">Error: {error}</p>}

        {report === null ? null : (
          <div className="perf-bench-results" data-testid="perf-bench-results">
            <table className="perf-bench-table">
              <thead>
                <tr>
                  <th>scenario</th>
                  <th>fps</th>
                  <th>p95 ms</th>
                  <th>max ms</th>
                  <th>j32</th>
                  <th>j100</th>
                  <th>LT</th>
                </tr>
              </thead>
              <tbody>
                {report.scenarios.map((scenario) => (
                  <tr key={scenario.id}>
                    <td>{scenario.id}</td>
                    <td>{scenario.frames > 0 ? scenario.fpsAvg.toFixed(0) : '—'}</td>
                    <td>{scenario.p95Ms.toFixed(1)}</td>
                    <td>{scenario.maxMs.toFixed(1)}</td>
                    <td>{scenario.jank32}</td>
                    <td>{scenario.jank100}</td>
                    <td>{scenario.longTasks}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ul className="perf-bench-findings">
              {findings.map((finding) => (
                <li key={finding.text} className={`perf-finding-${finding.severity}`}>
                  {finding.text}
                </li>
              ))}
            </ul>
            <div className="perf-bench-actions">
              <button type="button" onClick={downloadText}>
                Download .txt
              </button>
              <button type="button" onClick={downloadJson}>
                Download .json
              </button>
              <button type="button" onClick={copyText}>
                Copy report
              </button>
              {scene === null ? null : (
                <button type="button" onClick={removeScene}>
                  Remove bench scene
                </button>
              )}
            </div>
          </div>
        )}

        <label className="perf-bench-field perf-bench-hud-toggle">
          <input
            type="checkbox"
            checked={hudEnabled}
            onChange={(event) => onHudToggle(event.target.checked)}
          />
          <span>Live Perf HUD (FPS on canvas)</span>
        </label>
      </div>
    </div>
  );
});

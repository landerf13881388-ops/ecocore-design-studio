/**
 * v52.4 — Performance benchmark core (pure logic, no DOM).
 *
 * The M6c lag investigation (M6C_LAG_REPRODUCTION_OPEN.md) closed with a hard
 * finding: the headless Chromium probe could NOT reproduce the user-reported
 * drag/zoom lag, because a headless sandbox has neither their GPU/driver, nor
 * their compositor/vsync, nor the real React/UI overlay stack. The required
 * evidence was always "run it on the user's machine, in a real window".
 *
 * This module is the pure half of that tool: scene planning, frame statistics,
 * verdict heuristics and report formatting. The DOM half (rAF monitor,
 * synthetic input drivers, the dialog) lives in PerfBenchDialog.tsx. Keeping
 * the maths here means the numbers the user reads in a report are the SAME
 * numbers unit-tested in bench-core.test.ts.
 */
import { isTauriRuntime } from '../../shell/native-project-file';

/** Bumped together with the shipped version so reports self-identify. */
export const BENCH_APP_VERSION = '0.1.0-beta.1';

/** Hard acceptance budgets used by the on-device report, not just advisory FPS heuristics. */
export const HARD_LONG_TASK_MS = 50;
export const HARD_FRAME_GAP_MS = 100;

/* ── v52.12: device probe (moved here from PerfBenchDialog so the bench
 * report and the diagnostics bundle share ONE implementation) ─────────── */

export function webglRenderer(): string | null {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl');
    if (gl === null) return null;
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const value = debug !== null
      ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
      : gl.getParameter(gl.RENDERER);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return String(value);
  } catch {
    return null;
  }
}

export function collectDeviceInfo(): DeviceInfo {
  const nav = navigator as Navigator & { deviceMemory?: number; userAgentData?: { platform?: string } };
  let gpu: string | null = null;
  try {
    gpu = webglRenderer();
  } catch {
    gpu = null;
  }
  return {
    userAgent: nav.userAgent,
    platform: nav.userAgentData?.platform ?? nav.platform ?? 'unknown',
    threads: typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : null,
    deviceMemoryGB: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
    devicePixelRatio: typeof window.devicePixelRatio === 'number' ? window.devicePixelRatio : null,
    screen: typeof screen !== 'undefined' ? `${window.screen.width}×${window.screen.height}` : null,
    viewport:
      typeof window !== 'undefined' ? `${window.innerWidth}×${window.innerHeight}` : null,
    gpu,
    runtime: isTauriRuntime() ? 'Tauri WebView (desktop app)' : 'Browser tab',
  };
}

export interface BenchPreset {
  readonly id: string;
  readonly label: string;
  readonly artboards: number;
  readonly imagesPerArtboard: number;
  readonly photoWidth: number;
  readonly photoHeight: number;
}

/**
 * Stress presets sized after the user's own words: "when the artboards are
 * full of pictures (4 or 8 of them) the app lags". Photos are generated at
 * real camera output scales — the decoded RGBA bitmap, not the JPEG file
 * size, is what the rasterizer pays for per frame.
 */
export const BENCH_PRESETS: readonly BenchPreset[] = [
  {
    id: 'light',
    label: 'Light · 2 frames × 6 photos (1024px)',
    artboards: 2,
    imagesPerArtboard: 6,
    photoWidth: 1024,
    photoHeight: 683,
  },
  {
    id: 'heavy',
    label: 'Heavy · 4 frames × 9 photos (2048px)',
    artboards: 4,
    imagesPerArtboard: 9,
    photoWidth: 2048,
    photoHeight: 1365,
  },
  {
    id: 'extreme',
    label: 'Extreme · 8 frames × 9 photos (2048px)',
    artboards: 8,
    imagesPerArtboard: 9,
    photoWidth: 2048,
    photoHeight: 1365,
  },
];

export function findBenchPreset(id: string): BenchPreset {
  return BENCH_PRESETS.find((preset) => preset.id === id) ?? BENCH_PRESETS[1]!;
}

/* ── Scene plan ────────────────────────────────────────────────────────── */

/** Frame + image grid geometry — mirrors a hand-built photo collage. */
const FRAME_WIDTH = 1440;
const FRAME_HEIGHT = 1024;
const GRID_COLUMNS = 3;
const GRID_MARGIN = 48;
const GRID_GAP = 24;
const FRAME_GAP = 160;

export interface BenchFrameSlot {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface BenchImageSlot {
  /** Global index across the whole scene (also the photo's RNG seed). */
  readonly index: number;
  readonly frameIndex: number;
  /** Position local to the owning frame. */
  readonly localX: number;
  readonly localY: number;
  readonly width: number;
  readonly height: number;
}

export interface BenchScenePlan {
  readonly preset: BenchPreset;
  readonly frames: readonly BenchFrameSlot[];
  readonly images: readonly BenchImageSlot[];
  /** Decoded RGBA bytes the painter may hold when every photo is on screen. */
  readonly decodedBitmapBytes: number;
}

/**
 * Lays the stress scene out on the pasteboard starting at `originX` (the
 * dialog places it to the right of any existing root-level artboards). The
 * grid is always 3 columns — 6 photos fill two rows, 9 fill three — so cell
 * size is stable between presets and the panning amplitude means something.
 */
export function planBenchScene(preset: BenchPreset, originX = 0, originY = 0): BenchScenePlan {
  const cellWidth = (FRAME_WIDTH - GRID_MARGIN * 2 - GRID_GAP * (GRID_COLUMNS - 1)) / GRID_COLUMNS;
  const rows = Math.ceil(preset.imagesPerArtboard / GRID_COLUMNS);
  const cellHeight = (FRAME_HEIGHT - GRID_MARGIN * 2 - GRID_GAP * (rows - 1)) / rows;

  const frames: BenchFrameSlot[] = [];
  const images: BenchImageSlot[] = [];
  let photoIndex = 0;
  for (let frameIndex = 0; frameIndex < preset.artboards; frameIndex += 1) {
    frames.push({
      index: frameIndex,
      x: originX + frameIndex * (FRAME_WIDTH + FRAME_GAP),
      y: originY,
      width: FRAME_WIDTH,
      height: FRAME_HEIGHT,
    });
    for (let slot = 0; slot < preset.imagesPerArtboard; slot += 1) {
      const column = slot % GRID_COLUMNS;
      const row = Math.floor(slot / GRID_COLUMNS);
      images.push({
        index: photoIndex,
        frameIndex,
        localX: GRID_MARGIN + column * (cellWidth + GRID_GAP),
        localY: GRID_MARGIN + row * (cellHeight + GRID_GAP),
        width: cellWidth,
        height: cellHeight,
      });
      photoIndex += 1;
    }
  }
  return {
    preset,
    frames,
    images,
    decodedBitmapBytes: photoIndex * preset.photoWidth * preset.photoHeight * 4,
  };
}

/* ── Frame statistics ──────────────────────────────────────────────────── */

export interface FrameStats {
  readonly frames: number;
  readonly avgMs: number;
  readonly fpsAvg: number;
  readonly fpsMin: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly maxMs: number;
  /** Frames slower than 32 ms — a dropped 30 fps frame. */
  readonly jank32: number;
  /** Frames slower than 100 ms — a visible freeze. */
  readonly jank100: number;
}

const EMPTY_STATS: FrameStats = {
  frames: 0,
  avgMs: 0,
  fpsAvg: 0,
  fpsMin: 0,
  p50Ms: 0,
  p95Ms: 0,
  p99Ms: 0,
  maxMs: 0,
  jank32: 0,
  jank100: 0,
};

function percentile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.max(1, Math.ceil(fraction * sorted.length));
  return sorted[rank - 1] ?? 0;
}

/**
 * Turns raw rAF-to-rAF deltas into the report's numbers. Nearest-rank
 * percentiles (the value AT the rank, not interpolated) — the conservative
 * choice for "how bad was the 95th percentile frame really".
 */
export function computeFrameStats(deltas: readonly number[]): FrameStats {
  const clean = deltas.filter((value) => Number.isFinite(value) && value > 0);
  if (clean.length === 0) return { ...EMPTY_STATS };
  const sorted = [...clean].sort((a, b) => a - b);
  const total = clean.reduce((sum, value) => sum + value, 0);
  const avgMs = total / clean.length;
  const maxMs = sorted[sorted.length - 1] ?? 0;
  return {
    frames: clean.length,
    avgMs,
    fpsAvg: avgMs > 0 ? 1000 / avgMs : 0,
    fpsMin: maxMs > 0 ? 1000 / maxMs : 0,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    p99Ms: percentile(sorted, 0.99),
    maxMs,
    jank32: clean.filter((value) => value > 32).length,
    jank100: clean.filter((value) => value > 100).length,
  };
}

/* ── Report model ─────────────────────────────────────────────────────── */

export interface DeviceInfo {
  readonly userAgent: string;
  readonly platform: string;
  readonly threads: number | null;
  readonly deviceMemoryGB: number | null;
  readonly devicePixelRatio: number | null;
  readonly screen: string | null;
  readonly viewport: string | null;
  readonly gpu: string | null;
  readonly runtime: string;
}

export interface ScenarioLongTaskEntry {
  /** Milliseconds into the scenario when the long task STARTED. */
  readonly startMs: number;
  readonly durationMs: number;
}

/** v52.6: image-surface subsystem deltas for one scenario (painter.ts telemetry). */
export interface ScenarioSurfaceStats {
  /** Total surface builds during the scenario. */
  readonly builds: number;
  /** Builds that occurred while the camera gesture window was live. */
  readonly gestureBuilds?: number;
  /** Last paint pass build max; the build count is the scenario delta. */
  readonly buildMaxMs: number;
  readonly evictions: number;
  readonly staleServed: number;
  readonly deferred: number;
  readonly directDraws: number;
  /** v52.8: images composited from their 256px thumb in the scenario's last pass. */
  readonly thumbServed: number;
  /** v52.10: cold textures stood down (thumb/placeholder) in the scenario's last pass. */
  readonly coldStanddowns: number;
  /** v52.19: dark checker placeholders in the scenario's last pass. */
  readonly imagePlaceholders?: number;
  /** v52.6: distinct images that requested a surface in the last pass. */
  readonly surfaceDemand?: number;
  readonly cacheEntries: number;
  readonly cacheBytes: number;
}

export interface ScenarioResult extends FrameStats {
  readonly id: string;
  readonly label: string;
  readonly durationMs: number;
  /** PerformanceObserver long tasks during the scenario. */
  readonly longTasks: number;
  readonly longTaskTotalMs: number;
  readonly longTaskMaxMs: number;
  /** False means the long-task budget was not measurable for this scenario. */
  readonly longTaskObserverAvailable?: boolean;
  /** v52.6: when each long task started and how long it ran (JSON only, capped). */
  readonly longTaskEntries?: readonly ScenarioLongTaskEntry[];
  /** v52.6: painter image-surface deltas across the scenario (JSON + note). */
  readonly surfaceStats?: ScenarioSurfaceStats;
  readonly heapStartBytes: number | null;
  readonly heapEndBytes: number | null;
  /** Free-form extra lines (setup timings, skipped markers…). */
  readonly notes: readonly string[];
}

export interface BenchReport {
  readonly appVersion: string;
  readonly presetId: string;
  readonly presetLabel: string;
  readonly startedAtIso: string;
  readonly device: DeviceInfo;
  readonly scenarios: readonly ScenarioResult[];
}

/* ── Verdict heuristics ────────────────────────────────────────────────── */

export interface BenchFinding {
  /** BAD = clear bottleneck signal, WARN = suspicious, OK = passed. */
  readonly severity: 'bad' | 'warn' | 'ok';
  readonly text: string;
}

const MS_60FPS = 20;
const MS_30FPS = 33.4;

function hiddenWindowFinding(scenario: ScenarioResult): BenchFinding | null {
  if (scenario.frames < 10 && scenario.durationMs > 500) {
    return {
      severity: 'warn',
      text: `${scenario.label}: almost no frames recorded (${scenario.frames}) — the window was likely hidden or backgrounded during the run.`,
    };
  }
  return null;
}

function paceVerdict(scenario: ScenarioResult, target: string): BenchFinding {
  // 20 ms, not 16.7: on a 60 Hz display the frame budget IS 16.7 ms, so a
  // p95 of 16.8-18 ms is normal pacing, not a miss — flagging it taught
  // nothing and buried the real signals under noise.
  if (scenario.p95Ms > MS_30FPS) {
    return {
      severity: 'bad',
      text: `${scenario.label}: p95 ${scenario.p95Ms.toFixed(1)} ms misses even the 30 fps target (${target}).`,
    };
  }
  if (scenario.p95Ms > MS_60FPS) {
    return {
      severity: 'warn',
      text: `${scenario.label}: p95 ${scenario.p95Ms.toFixed(1)} ms misses the 60 fps target (${target}).`,
    };
  }
  return {
    severity: 'ok',
    text: `${scenario.label}: p95 ${scenario.p95Ms.toFixed(1)} ms — inside the ${target}.`,
  };
}

/**
 * The "read this first" section. Each heuristic maps to a concrete code path
 * (painter resample budget, wheel rAF flush, React re-render storm, decode
 * cascade) so the next fix has a place to start, not just a number.
 */
export function summarizeFindings(report: BenchReport): readonly BenchFinding[] {
  const findings: BenchFinding[] = [];
  const byId = new Map(report.scenarios.map((scenario) => [scenario.id, scenario]));
  const pan = byId.get('pan');
  const wheelZoom = byId.get('wheel-zoom');
  const drag = byId.get('drag-image');
  const idle = byId.get('idle');
  const decode = byId.get('decode-settle');

  if (pan !== undefined) {
    findings.push(paceVerdict(pan, 'whole-shell re-render per pan step'));
    const hidden = hiddenWindowFinding(pan);
    if (hidden !== null) findings.push(hidden);
  }
  if (wheelZoom !== undefined) {
    if (wheelZoom.jank100 > 0) {
      const surfaces = wheelZoom.surfaceStats;
      if (surfaces !== undefined && surfaces.builds === 0 && surfaces.evictions === 0) {
        findings.push({
          severity: 'bad',
          text: `Wheel zoom froze ≥100 ms ${wheelZoom.jank100}× with ZERO surface builds and ZERO evictions — the freeze is NOT the painter surface path. v52.10 meters every cold first direct sample (direct should read ≤1, standdowns high); if direct > 1 shipped anyway, attach the .json. Otherwise check the long-task entries (GC / driver / React) and report both files.`,
        });
      } else {
        findings.push({
          severity: 'bad',
          text: `Wheel zoom froze ≥100 ms ${wheelZoom.jank100}× — surfaces: ${surfaces?.builds ?? '?'} builds (max ${surfaces?.buildMaxMs.toFixed(1) ?? '?'} ms), ${surfaces?.evictions ?? '?'} evictions. Attach the .json: long-task start times pinpoint the phase.`,
        });
      }
    } else if (
      wheelZoom.longTasks > 0 &&
      wheelZoom.surfaceStats !== undefined &&
      wheelZoom.surfaceStats.builds === 0 &&
      wheelZoom.surfaceStats.evictions === 0
    ) {
      // v52.6 on-device data: sub-100 ms stalls with a clean surface path were
      // the deep-minification mip stall + GC churn — exactly what v52.7's
      // thumbnails and allocation-lean draw plans target. If this survives,
      // the long-task start times still say which sweep phase it is.
      findings.push({
        severity: 'warn',
        text: `Wheel zoom had ${wheelZoom.longTasks} stall(s) under 100 ms (max ${wheelZoom.longTaskMaxMs.toFixed(0)} ms) with ZERO builds/evictions — outside the surface path (mip/GC side). The .json start times say which sweep phase.`,
      });
    } else if (wheelZoom.jank32 > 5) {
      findings.push({
        severity: 'warn',
        text: `Wheel zoom dropped ${wheelZoom.jank32} frames below 30 fps — resampling is close to the budget.`,
      });
    } else {
      findings.push({ severity: 'ok', text: 'Wheel zoom: no resample freezes detected.' });
    }
  }
  const zoomPanMax = byId.get('zoom-pan-max');
  if (zoomPanMax !== undefined) {
    findings.push(paceVerdict(zoomPanMax, 'deep-zoom pan across a real photo (build-deferred fast path)'));
    const surfaces = zoomPanMax.surfaceStats;
    if (surfaces !== undefined) {
      // `builds` spans the whole scenario, while `gestureBuilds` tells us
      // whether a build actually happened during the protected camera window.
      // A settled refill build is expected and must not be mislabeled as a
      // live-gesture violation.
      const gestureBuilds = surfaces.gestureBuilds ?? surfaces.builds;
      if (gestureBuilds > 0) {
        findings.push({
          severity: 'bad',
          text: `Deep-zoom pan built ${gestureBuilds} image surface(s) DURING THE GESTURE — the pan fast path is not holding (v52.7 contract: a moving camera never builds).`,
        });
      } else if (surfaces.builds > 0) {
        findings.push({
          severity: 'ok',
          text: `Deep-zoom pan built ${surfaces.builds} settled surface(s) after the gesture window; no live-gesture build was recorded.`,
        });
      }
    }
    if (
      surfaces !== undefined &&
      surfaces.directDraws === 0 &&
      surfaces.thumbServed === 0 &&
      surfaces.staleServed === 0 &&
      (surfaces.gestureBuilds ?? 0) === 0 &&
      (surfaces.surfaceDemand ?? 0) === 0 &&
      (surfaces.imagePlaceholders ?? 0) > 0
    ) {
      findings.push({
        severity: 'warn',
        text: 'Deep-zoom pan ended with no image pixels in the last pass (placeholders were served); report both files so the anchor can be tuned.',
      });
    }
    if (zoomPanMax.longTaskMaxMs > 100) {
      findings.push({
        severity: 'bad',
        text: `Deep-zoom pan blocked the main thread up to ${zoomPanMax.longTaskMaxMs.toFixed(0)} ms — attach the .json (long-task start times pinpoint the phase).`,
      });
    }
  }
  if (drag !== undefined) {
    findings.push(paceVerdict(drag, 'drag move path (store transaction + coalesced paint)'));
    if (drag.longTaskMaxMs > 100) {
      findings.push({
        severity: 'bad',
        text: `Image drag blocked the main thread up to ${drag.longTaskMaxMs.toFixed(0)} ms — check history/serialize work on the move path.`,
      });
    }
  }
  if (idle !== undefined && idle.frames >= 10) {
    if (idle.fpsAvg < 45) {
      findings.push({
        severity: 'warn',
        text: `Idle runs at ${idle.fpsAvg.toFixed(1)} fps — something repaints or schedules while the scene should be still.`,
      });
    } else {
      findings.push({ severity: 'ok', text: `Idle baseline ${idle.fpsAvg.toFixed(1)} fps (display pacing only).` });
    }
  }
  if (decode !== undefined && decode.longTaskMaxMs > 200) {
    findings.push({
      severity: 'warn',
      text: `The decode cascade after import blocked up to ${decode.longTaskMaxMs.toFixed(0)} ms per task.`,
    });
  }
  // Hard project budgets: the older FPS findings above are diagnostic
  // heuristics, not acceptance criteria. Keep these explicit so a 57 ms
  // long task cannot be presented as an otherwise-green report merely because
  // it did not cross the older 100/250 ms warning thresholds.
  for (const scenario of report.scenarios) {
    if (scenario.longTaskObserverAvailable === false) {
      findings.push({
        severity: 'bad',
        text: `${scenario.label}: Long Task observer unavailable; the ${HARD_LONG_TASK_MS} ms budget is unverified.`,
      });
    }
    if (scenario.longTaskMaxMs > HARD_LONG_TASK_MS) {
      findings.push({
        severity: 'bad',
        text: `${scenario.label}: long task max ${scenario.longTaskMaxMs.toFixed(1)} ms exceeds the ${HARD_LONG_TASK_MS} ms hard budget.`,
      });
    }
    if (scenario.maxMs > HARD_FRAME_GAP_MS || scenario.jank100 > 0) {
      findings.push({
        severity: 'bad',
        text: `${scenario.label}: frame gap max ${scenario.maxMs.toFixed(1)} ms exceeds the ${HARD_FRAME_GAP_MS} ms UI-response proxy budget (${scenario.jank100} frames over 100 ms).`,
      });
    }
  }

  const worstLongTask = report.scenarios.reduce(
    (max, scenario) => Math.max(max, scenario.longTaskMaxMs),
    0,
  );
  if (worstLongTask > 250) {
    findings.push({
      severity: 'bad',
      text: `Longest main-thread block across the run: ${worstLongTask.toFixed(0)} ms (input feels dead during blocks like this).`,
    });
  }
  const bad = findings.filter((finding) => finding.severity === 'bad').length;
  if (bad === 0) {
    findings.push({
      severity: 'ok',
      text: 'No hard bottleneck in these scenarios — if lag is still felt in real work, note the Perf HUD state when it happens.',
    });
  } else {
    findings.push({
      severity: 'bad',
      text: `${bad} hard bottleneck signal(s) above — attach studio-bench-*.json when reporting.`,
    });
  }
  return findings;
}

/* ── Report formatting ─────────────────────────────────────────────────── */

function pad(text: string, width: number): string {
  return text.length >= width ? text.slice(0, width) : text + ' '.repeat(width - text.length);
}

function scenarioLine(scenario: ScenarioResult): string {
  const heapDelta =
    scenario.heapStartBytes !== null && scenario.heapEndBytes !== null
      ? `${((scenario.heapEndBytes - scenario.heapStartBytes) / 1048576).toFixed(0)}MB`
      : '—';
  return [
    pad(scenario.id, 14),
    pad(scenario.frames > 0 ? scenario.fpsAvg.toFixed(0) : '—', 7),
    pad(scenario.frames > 0 ? scenario.fpsMin.toFixed(0) : '—', 7),
    pad(scenario.p50Ms.toFixed(1), 7),
    pad(scenario.p95Ms.toFixed(1), 7),
    pad(scenario.p99Ms.toFixed(1), 7),
    pad(scenario.maxMs.toFixed(1), 8),
    pad(String(scenario.jank32), 6),
    pad(String(scenario.jank100), 6),
    pad(String(scenario.longTasks), 5),
    heapDelta,
  ].join('');
}

const TABLE_HEADER = [
  pad('scenario', 14),
  pad('fpsAvg', 7),
  pad('fpsMin', 7),
  pad('p50ms', 7),
  pad('p95ms', 7),
  pad('p99ms', 7),
  pad('maxms', 8),
  pad('j32', 6),
  pad('j100', 6),
  pad('LT', 5),
  'heap',
].join('');

/**
 * Fixed-width plain-text report — survives copy/paste into a chat window
 * with no markdown mangling. The JSON twin carries the same data losslessly.
 */
export function formatReportText(report: BenchReport): string {
  const lines: string[] = [];
  lines.push(`Studio Performance Benchmark — ${report.appVersion}`);
  lines.push(`Started: ${report.startedAtIso}`);
  lines.push(`Preset: ${report.presetLabel} (${report.presetId})`);
  const device = report.device;
  lines.push(`Runtime: ${device.runtime}`);
  lines.push(
    `Platform: ${device.platform} · threads ${device.threads ?? '?'} · memory ${device.deviceMemoryGB ?? '?'} GB`,
  );
  lines.push(
    `DPR ${device.devicePixelRatio ?? '?'} · screen ${device.screen ?? '?'} · viewport ${device.viewport ?? '?'}`,
  );
  lines.push(`GPU: ${device.gpu ?? 'unavailable'}`);
  lines.push('');
  lines.push(TABLE_HEADER);
  for (const scenario of report.scenarios) {
    lines.push(scenarioLine(scenario));
    for (const note of scenario.notes) lines.push(`    · ${note}`);
  }
  lines.push('');
  lines.push('Findings:');
  for (const finding of summarizeFindings(report)) {
    const tag =
      finding.severity === 'bad' ? '[BAD] ' : finding.severity === 'warn' ? '[WARN]' : '[OK]  ';
    lines.push(`  ${tag} ${finding.text}`);
  }
  lines.push('');
  lines.push('j32/j100 = frames slower than 32/100 ms · LT = long tasks >50 ms · heap = JS heap delta');
  lines.push('surfaces note = image-surface builds / evictions / stale-soft serves per scenario (v52.6 telemetry)');
  lines.push('cold-standdown = cold textures held on a thumb/placeholder this pass (v52.10 metered warm-up);');
  lines.push('  a healthy wheel zoom reads builds 0, direct ≤1, standdowns high.');
  lines.push('zoom-pan-max = the on-device "pan at deep zoom lags" repro, v52.9 rewrite: it now');
  lines.push('  zooms ONTO a real photo (~8x) and pans across its pixels — live-gesture builds must stay 0;');
  lines.push('  settled refill builds are reported separately and are not a live-gesture violation.');
  lines.push('Send BOTH this .txt and the .json file when reporting results.');
  return lines.join('\n');
}

import { describe, expect, it } from 'vitest';
import {
  BENCH_APP_VERSION,
  BENCH_PRESETS,
  computeFrameStats,
  findBenchPreset,
  formatReportText,
  planBenchScene,
  summarizeFindings,
  type BenchReport,
  type ScenarioResult,
} from './bench-core';

function scenario(overrides: Partial<ScenarioResult> & { id: string }): ScenarioResult {
  return {
    label: overrides.id,
    durationMs: 3000,
    frames: 180,
    avgMs: 16.6,
    fpsAvg: 60,
    fpsMin: 30,
    p50Ms: 16.6,
    p95Ms: 16.6,
    p99Ms: 16.6,
    maxMs: 33,
    jank32: 0,
    jank100: 0,
    longTasks: 0,
    longTaskTotalMs: 0,
    longTaskMaxMs: 0,
    heapStartBytes: null,
    heapEndBytes: null,
    notes: [],
    ...overrides,
  };
}

function report(scenarios: readonly ScenarioResult[]): BenchReport {
  return {
    appVersion: BENCH_APP_VERSION,
    presetId: 'heavy',
    presetLabel: BENCH_PRESETS[1]!.label,
    startedAtIso: '2026-11-05T12:00:00.000Z',
    device: {
      userAgent: 'test-agent',
      platform: 'Win32',
      threads: 16,
      deviceMemoryGB: 32,
      devicePixelRatio: 1.25,
      screen: '2560×1600',
      viewport: '1600×900',
      gpu: 'Test GPU',
      runtime: 'Tauri WebView (desktop app)',
    },
    scenarios,
  };
}

describe('bench-core frame statistics', () => {
  it('computes averages, percentiles and jank counts from rAF deltas', () => {
    // 8 frames of 16.7 plus one 200 ms freeze and one 40 ms hiccup.
    const deltas = [...Array(8).fill(16.7), 200, 40];
    const stats = computeFrameStats(deltas);
    expect(stats.frames).toBe(10);
    expect(stats.maxMs).toBe(200);
    expect(stats.jank32).toBe(2);
    expect(stats.jank100).toBe(1);
    // nearest-rank p50 of the sorted list (16.7 ×8, 40, 200): rank 5 → 16.7
    expect(stats.p50Ms).toBeCloseTo(16.7, 5);
    // p95 rank 10 (ceil(9.5)) → the 200 ms freeze
    expect(stats.p95Ms).toBe(200);
    expect(stats.fpsAvg).toBeCloseTo(1000 / (deltas.reduce((a, b) => a + b, 0) / 10), 5);
    expect(stats.fpsMin).toBeCloseTo(5, 3);
  });

  it('ignores non-finite and non-positive deltas', () => {
    const stats = computeFrameStats([16.7, Number.NaN, 0, -5, Infinity, 16.7]);
    expect(stats.frames).toBe(2);
    expect(stats.avgMs).toBeCloseTo(16.7, 5);
  });

  it('returns a zeroed shape for an empty run', () => {
    const stats = computeFrameStats([]);
    expect(stats.frames).toBe(0);
    expect(stats.p95Ms).toBe(0);
    expect(stats.jank32).toBe(0);
    expect(stats.fpsAvg).toBe(0);
  });
});

describe('bench-core scene plan', () => {
  it('sizes the grid after the preset (8 frames × 9 photos = 72 slots)', () => {
    const extreme = findBenchPreset('extreme');
    const plan = planBenchScene(extreme, 1000, 50);
    expect(plan.frames).toHaveLength(8);
    expect(plan.images).toHaveLength(72);
    expect(plan.frames[0]!.x).toBe(1000);
    expect(plan.frames[0]!.y).toBe(50);
    // 1600 pitch between frames (1440 wide + 160 gap)
    expect(plan.frames[1]!.x - plan.frames[0]!.x).toBe(1600);
    // decoded RGBA estimate: 72 photos × 2048 × 1365 × 4 bytes
    expect(plan.decodedBitmapBytes).toBe(72 * 2048 * 1365 * 4);
  });

  it('keeps every photo inside its frame with no overlapping cells', () => {
    for (const preset of BENCH_PRESETS) {
      const plan = planBenchScene(preset);
      const perFrame = new Map<number, { x: number; y: number; w: number; h: number }[]>();
      for (const slot of plan.images) {
        const frame = plan.frames[slot.frameIndex]!;
        expect(slot.localX).toBeGreaterThanOrEqual(0);
        expect(slot.localY).toBeGreaterThanOrEqual(0);
        expect(slot.localX + slot.width).toBeLessThanOrEqual(frame.width);
        expect(slot.localY + slot.height).toBeLessThanOrEqual(frame.height);
        const cells = perFrame.get(slot.frameIndex) ?? [];
        for (const cell of cells) {
          const separated =
            slot.localX + slot.width <= cell.x ||
            cell.x + cell.w <= slot.localX ||
            slot.localY + slot.height <= cell.y ||
            cell.y + cell.h <= slot.localY;
          expect(separated).toBe(true);
        }
        cells.push({ x: slot.localX, y: slot.localY, w: slot.width, h: slot.height });
        perFrame.set(slot.frameIndex, cells);
      }
      expect(perFrame.size).toBe(preset.artboards);
      for (const slot of plan.images) {
        expect(plan.frames[slot.frameIndex]).toBeDefined();
      }
    }
  });

  it('falls back to the heavy preset for unknown ids', () => {
    expect(findBenchPreset('nope').id).toBe('heavy');
    expect(findBenchPreset('extreme').id).toBe('extreme');
  });
});

describe('bench-core verdicts', () => {
  it('flags a laggy pan as BAD and carries the surface counters on zoom freezes', () => {
    const findings = summarizeFindings(
      report([
        scenario({ id: 'idle', frames: 180, fpsAvg: 60 }),
        scenario({ id: 'pan', p95Ms: 48.2, jank32: 40 }),
        scenario({
          id: 'wheel-zoom',
          jank32: 12,
          jank100: 3,
          surfaceStats: {
            builds: 11,
            buildMaxMs: 38.4,
            evictions: 6,
            staleServed: 40,
            deferred: 9,
            directDraws: 72,
            thumbServed: 0,
            coldStanddowns: 0,
            cacheEntries: 66,
            cacheBytes: 210 * 1048576,
          },
        }),
        scenario({ id: 'drag-image', p95Ms: 15, longTaskMaxMs: 40 }),
      ]),
    );
    const text = findings.map((finding) => finding.text).join('\n');
    expect(text).toContain('pan');
    expect(text).toContain('30 fps target');
    expect(text).toContain('Wheel zoom froze');
    expect(text).toContain('11 builds');
    expect(text).toContain('6 evictions');
    expect(findings.some((finding) => finding.severity === 'bad')).toBe(true);
  });

  it('a zoom freeze with ZERO builds and evictions exonerates the surface path', () => {
    // The v52.6 diagnosis split: with the gesture defer + fair share in force,
    // a surviving freeze whose counters are all zero cannot be the painter's
    // surface work — the finding must say so and point at GC/driver/React.
    const findings = summarizeFindings(
      report([
        scenario({
          id: 'wheel-zoom',
          jank32: 4,
          jank100: 1,
          surfaceStats: {
            builds: 0,
            buildMaxMs: 0,
            evictions: 0,
            staleServed: 64,
            deferred: 8,
            directDraws: 8,
            thumbServed: 0,
            coldStanddowns: 0,
            cacheEntries: 72,
            cacheBytes: 96 * 1048576,
          },
        }),
      ]),
    );
    const text = findings.map((finding) => finding.text).join('\n');
    expect(text).toContain('ZERO surface builds');
    expect(text).toContain('NOT the painter surface path');
    // v52.10: the finding now points at the metered cold-sample path.
    expect(text).toContain('v52.10 meters every cold first direct sample');
    expect(findings.some((finding) => finding.severity === 'bad')).toBe(true);
  });

  it('passes a healthy run with no BAD findings', () => {
    const findings = summarizeFindings(
      report([
        scenario({ id: 'idle', frames: 180, fpsAvg: 60 }),
        // 17 ms p95 is NORMAL pacing on a 60 Hz display — not a miss.
        scenario({ id: 'pan', p95Ms: 17.2 }),
        scenario({ id: 'wheel-zoom', jank32: 1, jank100: 0 }),
        scenario({ id: 'drag-image', p95Ms: 14.9 }),
      ]),
    );
    expect(findings.every((finding) => finding.severity !== 'bad')).toBe(true);
    expect(findings.some((finding) => finding.severity === 'ok')).toBe(true);
    // A 60 Hz-normal pan must not even WARN.
    const panFinding = findings.find((finding) => finding.text.startsWith('pan'));
    expect(panFinding?.severity).toBe('ok');
  });

  it('warns when a scenario recorded almost no frames (hidden window)', () => {
    const findings = summarizeFindings(
      report([scenario({ id: 'pan', frames: 3, durationMs: 4000 })]),
    );
    expect(findings.some((finding) => finding.text.includes('hidden'))).toBe(true);
  });

  it('flags sub-100 ms zoom stalls with a clean surface path as mip/GC-side (v52.7)', () => {
    // The v52.6 on-device shape: two 58-92 ms long tasks, builds 0,
    // evictions 0 — no j100, so the freeze rule stays silent and the new
    // residual rule must say where to look next instead.
    const findings = summarizeFindings(
      report([
        scenario({
          id: 'wheel-zoom',
          jank32: 3,
          jank100: 0,
          longTasks: 2,
          longTaskTotalMs: 150,
          longTaskMaxMs: 92,
          surfaceStats: {
            builds: 0,
            buildMaxMs: 0,
            evictions: 0,
            staleServed: 900,
            deferred: 0,
            directDraws: 72,
            thumbServed: 0,
            coldStanddowns: 0,
            cacheEntries: 24,
            cacheBytes: 12 * 1048576,
          },
        }),
      ]),
    );
    const text = findings.map((finding) => finding.text).join('\n');
    expect(text).toContain('under 100 ms');
    expect(text).toContain('ZERO builds/evictions');
    expect(text).toContain('mip/GC');
    expect(text).toContain('long task max 92.0 ms exceeds the 50 ms hard budget');
    expect(findings.some((finding) => finding.severity === 'bad')).toBe(true);
  });

  it('refuses to call the run green when Long Task observation is unavailable', () => {
    const findings = summarizeFindings(
      report([
        scenario({ id: 'wheel-zoom', longTaskObserverAvailable: false }),
      ]),
    );
    const text = findings.map((finding) => finding.text).join('\n');
    expect(text).toContain('Long Task observer unavailable');
    expect(findings.some((finding) => finding.severity === 'bad')).toBe(true);
  });

  it('flags the hard long-task budget even below the older 100/250 ms heuristics', () => {
    const findings = summarizeFindings(
      report([
        scenario({ id: 'undo-redo', longTasks: 1, longTaskMaxMs: 57 }),
      ]),
    );
    const text = findings.map((finding) => finding.text).join('\n');
    expect(text).toContain('long task max 57.0 ms exceeds the 50 ms hard budget');
    expect(findings.some((finding) => finding.severity === 'bad')).toBe(true);
  });

  it('flags a frame gap over the 100 ms UI-response proxy budget', () => {
    const findings = summarizeFindings(
      report([
        scenario({ id: 'drag-image', maxMs: 101, jank100: 1 }),
      ]),
    );
    const text = findings.map((finding) => finding.text).join('\n');
    expect(text).toContain('frame gap max 101.0 ms exceeds the 100 ms UI-response proxy budget');
    expect(findings.some((finding) => finding.severity === 'bad')).toBe(true);
  });

  it('demands zero surface builds while panning at max zoom (v52.7 contract)', () => {
    const findings = summarizeFindings(
      report([
        scenario({
          id: 'zoom-pan-max',
          p95Ms: 10.2,
          surfaceStats: {
            builds: 4,
            buildMaxMs: 9.5,
            evictions: 0,
            staleServed: 0,
            deferred: 30,
            directDraws: 40,
            thumbServed: 0,
            coldStanddowns: 0,
            cacheEntries: 24,
            cacheBytes: 12 * 1048576,
          },
        }),
      ]),
    );
    const text = findings.map((finding) => finding.text).join('\n');
    expect(text).toContain('DURING THE GESTURE');
    expect(text).toContain('4 image surface(s)');
    expect(findings.some((finding) => finding.severity === 'bad')).toBe(true);
  });

  it('passes zoom-pan-max when the pan fast path holds (zero builds)', () => {
    const findings = summarizeFindings(
      report([
        scenario({
          id: 'zoom-pan-max',
          p95Ms: 10.2,
          surfaceStats: {
            builds: 0,
            buildMaxMs: 0,
            evictions: 0,
            staleServed: 0,
            deferred: 40,
            directDraws: 66,
            thumbServed: 0,
            coldStanddowns: 0,
            cacheEntries: 24,
            cacheBytes: 12 * 1048576,
          },
        }),
      ]),
    );
    expect(findings.some((finding) => finding.text.includes('DURING THE GESTURE'))).toBe(false);
    expect(findings.some((finding) => finding.severity === 'bad')).toBe(false);
  });

  it('does not call a settled refill build a live-gesture violation', () => {
    const findings = summarizeFindings(
      report([
        scenario({
          id: 'zoom-pan-max',
          surfaceStats: {
            builds: 1,
            gestureBuilds: 0,
            buildMaxMs: 0,
            evictions: 0,
            staleServed: 0,
            deferred: 0,
            directDraws: 0,
            thumbServed: 0,
            coldStanddowns: 0,
            surfaceDemand: 1,
            imagePlaceholders: 0,
            cacheEntries: 15,
            cacheBytes: 25 * 1048576,
          },
        }),
      ]),
    );
    const text = findings.map((finding) => finding.text).join('\n');
    expect(text).toContain('settled surface(s)');
    expect(text).not.toContain('DURING THE GESTURE');
    expect(findings.some((finding) => finding.severity === 'bad')).toBe(false);
  });
});

describe('bench-core report formatting', () => {
  it('renders a fixed-width table with every scenario and no NaN/undefined', () => {
    const text = formatReportText(
      report([
        scenario({
          id: 'setup',
          frames: 0,
          notes: ['36 photos registered in 900 ms (189 MB decoded RGBA)'],
        }),
        scenario({ id: 'pan', p95Ms: 48.2, jank32: 9, longTasks: 2, longTaskMaxMs: 120 }),
      ]),
    );
    expect(text).toContain(BENCH_APP_VERSION);
    expect(text).toContain('heavy');
    expect(text).toContain('setup');
    expect(text).toContain('pan');
    expect(text).toContain('36 photos registered');
    expect(text).toContain('Findings:');
    expect(text).toContain('[BAD] ');
    expect(text).not.toContain('NaN');
    expect(text).not.toContain('undefined');
    // heap columns render a dash when the heap API is absent
    expect(text.split('\n').some((line) => line.includes('setup') && line.includes('—'))).toBe(
      true,
    );
  });

  it('renders heap deltas in MB when heap numbers exist', () => {
    const text = formatReportText(
      report([
        scenario({ id: 'pan', heapStartBytes: 1048576 * 100, heapEndBytes: 1048576 * 175 }),
      ]),
    );
    expect(text).toContain('75MB');
  });
});

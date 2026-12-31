import type {
  MotionChannelKeyframe,
  MotionChannelTrack,
  MotionPropertyChannel,
  MotionSpringConfig,
} from '../engine';
import {
  defaultBezierForEasing,
  evaluateCubicBezier,
  evaluateSpringPhysics,
} from '../engine';

export const CHANNEL_COLORS: Readonly<Record<MotionPropertyChannel, string>> = {
  x: '#ef4444',
  y: '#22c55e',
  width: '#3b82f6',
  height: '#06b6d4',
  rotation: '#f59e0b',
  opacity: '#a855f7',
  cornerRadius: '#14b8a6',
  fill: '#ec4899',
  stroke: '#f43f5e',
  strokeWidth: '#fb7185',
  shadow: '#8b5cf6',
  layerBlur: '#38bdf8',
  backgroundBlur: '#2dd4bf',
  path: '#eab308',
  textReveal: '#34d399',
  letterSpacing: '#60a5fa',
  trimStart: '#0ea5e9',
  trimEnd: '#22d3ee',
  trimOffset: '#38bdf8',
};

export function channelAccentColor(channel: MotionPropertyChannel): string {
  return CHANNEL_COLORS[channel] ?? '#a78bfa';
}

export function isNumericChannel(channel: MotionPropertyChannel): boolean {
  return (
    channel === 'x' ||
    channel === 'y' ||
    channel === 'width' ||
    channel === 'height' ||
    channel === 'rotation' ||
    channel === 'opacity' ||
    channel === 'cornerRadius' ||
    channel === 'strokeWidth' ||
    channel === 'layerBlur' ||
    channel === 'backgroundBlur' ||
    channel === 'textReveal' ||
    channel === 'letterSpacing'
  );
}

/**
 * Extracts a plot-friendly numeric scalar for a keyframe.
 * Opacity is scaled to 0..100 for readable percentage display.
 * Non-numeric channels (fill/shadow/path) map monotonically 0..100 across keyframes
 * so their easing/spring curves remain directly sculptable in the F-Curve viewport.
 */
export function keyframePlotValue(
  kf: MotionChannelKeyframe,
  channel: MotionPropertyChannel,
  index: number,
  total: number,
): number {
  if (typeof kf.value === 'number' && Number.isFinite(kf.value)) {
    return channel === 'opacity' ? kf.value * 100 : kf.value;
  }
  if (total <= 1) return 0;
  return (index / (total - 1)) * 100;
}

export interface CurvePoint {
  readonly timeMs: number;
  readonly plotValue: number;
}

export interface TrackPlotRange {
  readonly min: number;
  readonly max: number;
}

export function computeTrackValueRange(track: MotionChannelTrack): TrackPlotRange {
  const kfs = track.keyframes;
  if (kfs.length === 0) return { min: 0, max: 100 };
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < kfs.length; i++) {
    const v = keyframePlotValue(kfs[i]!, track.channel, i, kfs.length);
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 100 };
  if (Math.abs(max - min) < 1e-4) {
    return { min: min - 10, max: max + 10 };
  }
  return { min, max };
}

export function normalizePlotValue(val: number, range: TrackPlotRange): number {
  const span = range.max - range.min;
  if (Math.abs(span) < 1e-6) return 0.5;
  return (val - range.min) / span;
}

export function getKeyframeBezier(
  kf: MotionChannelKeyframe,
): readonly [number, number, number, number] {
  if (kf.bezier !== undefined) return kf.bezier;
  return defaultBezierForEasing(kf.easing ?? 'ease-in-out');
}

export function getKeyframeSpring(kf: MotionChannelKeyframe): MotionSpringConfig {
  return kf.spring ?? { stiffness: 260, damping: 24, mass: 1 };
}

export function isKeyframeSpring(kf: MotionChannelKeyframe): boolean {
  return kf.easing === 'spring' || kf.spring !== undefined;
}

/**
 * Evaluates a full track's F-curve across every segment (plus flat hold extensions
 * before the first and after the last keyframe within [0, timelineMaxMs]).
 */
export function sampleTrackCurve(
  track: MotionChannelTrack,
  timelineMaxMs: number,
  samplesPerSegment = 44,
): readonly CurvePoint[] {
  const kfs = track.keyframes;
  if (kfs.length === 0) return [];
  const total = kfs.length;
  const pts: CurvePoint[] = [];

  const firstVal = keyframePlotValue(kfs[0]!, track.channel, 0, total);
  if (kfs[0]!.timeMs > 0) {
    pts.push({ timeMs: 0, plotValue: firstVal });
  }
  pts.push({ timeMs: kfs[0]!.timeMs, plotValue: firstVal });

  for (let i = 1; i < total; i++) {
    const prev = kfs[i - 1]!;
    const curr = kfs[i]!;
    const v0 = keyframePlotValue(prev, track.channel, i - 1, total);
    const v1 = keyframePlotValue(curr, track.channel, i, total);
    const segMs = Math.max(1, curr.timeMs - prev.timeMs);
    const durSec = Math.max(0.05, segMs / 1000);
    const springMode = isKeyframeSpring(curr);
    const springCfg = getKeyframeSpring(curr);
    const bezier = getKeyframeBezier(curr);

    for (let s = 1; s <= samplesPerSegment; s++) {
      const u = s / samplesPerSegment;
      const eased = springMode
        ? evaluateSpringPhysics(springCfg, u, durSec)
        : evaluateCubicBezier(bezier[0], bezier[1], bezier[2], bezier[3], u);
      pts.push({
        timeMs: prev.timeMs + u * segMs,
        plotValue: v0 + (v1 - v0) * eased,
      });
    }
  }

  const last = kfs[total - 1]!;
  const lastVal = keyframePlotValue(last, track.channel, total - 1, total);
  if (last.timeMs < timelineMaxMs) {
    pts.push({ timeMs: timelineMaxMs, plotValue: lastVal });
  }
  return pts;
}

/**
 * Evaluates a track's plotValue at an exact playhead timestamp for live intersection dots.
 */
export function evaluateTrackPlotAt(
  track: MotionChannelTrack,
  timeMs: number,
): number | null {
  const kfs = track.keyframes;
  if (kfs.length === 0) return null;
  const total = kfs.length;
  if (timeMs <= kfs[0]!.timeMs) {
    return keyframePlotValue(kfs[0]!, track.channel, 0, total);
  }
  const last = kfs[total - 1]!;
  if (timeMs >= last.timeMs) {
    return keyframePlotValue(last, track.channel, total - 1, total);
  }
  for (let i = 1; i < total; i++) {
    const prev = kfs[i - 1]!;
    const curr = kfs[i]!;
    if (timeMs <= curr.timeMs) {
      const segMs = Math.max(1, curr.timeMs - prev.timeMs);
      const u = Math.max(0, Math.min(1, (timeMs - prev.timeMs) / segMs));
      const v0 = keyframePlotValue(prev, track.channel, i - 1, total);
      const v1 = keyframePlotValue(curr, track.channel, i, total);
      const durSec = Math.max(0.05, segMs / 1000);
      const eased = isKeyframeSpring(curr)
        ? evaluateSpringPhysics(getKeyframeSpring(curr), u, durSec)
        : evaluateCubicBezier(...getKeyframeBezier(curr), u);
      return v0 + (v1 - v0) * eased;
    }
  }
  return keyframePlotValue(last, track.channel, total - 1, total);
}

/**
 * Maps a normalized Bezier handle (bx in [0..1], by in [-0.6..1.6]) to segment-space
 * timeMs and plotValue, gracefully handling flat segments (v1 === v0) via a synthetic
 * visual offset so tangent handles stay draggable even on equal-value holds.
 */
export function bezierHandleToSegmentSpace(
  t0: number,
  t1: number,
  v0: number,
  v1: number,
  bx: number,
  by: number,
  fallbackSpan: number,
): { readonly timeMs: number; readonly plotValue: number } {
  const dt = Math.max(1, t1 - t0);
  const dv = Math.abs(v1 - v0) > 1e-4 ? v1 - v0 : Math.max(1, fallbackSpan * 0.25);
  return {
    timeMs: t0 + bx * dt,
    plotValue: v0 + by * dv,
  };
}

export function segmentSpaceToBezierHandle(
  t0: number,
  t1: number,
  v0: number,
  v1: number,
  timeMs: number,
  plotValue: number,
  fallbackSpan: number,
): readonly [number, number] {
  const dt = Math.max(1, t1 - t0);
  const dv = Math.abs(v1 - v0) > 1e-4 ? v1 - v0 : Math.max(1, fallbackSpan * 0.25);
  const bx = Math.max(0, Math.min(1, (timeMs - t0) / dt));
  const by = Math.max(-0.6, Math.min(1.6, (plotValue - v0) / dv));
  return [Math.round(bx * 100) / 100, Math.round(by * 100) / 100];
}

export interface SpeedCurvePoint {
  readonly timeMs: number;
  readonly speed: number;
}

export interface SpeedInfluence {
  readonly outInfluence: number;
  readonly inInfluence: number;
}

function clampInfluence(v: number): number {
  if (!Number.isFinite(v)) return 0.33;
  return Math.max(0.05, Math.min(0.95, Math.round(v * 100) / 100));
}

/**
 * Maps a Cubic-Bezier tuple to After Effects Speed Graph outgoing/incoming
 * horizontal influence percentages (0.05..0.95).
 */
export function bezierToSpeedInfluence(
  bezier: readonly [number, number, number, number],
): SpeedInfluence {
  return {
    outInfluence: clampInfluence(bezier[0]),
    inInfluence: clampInfluence(1 - bezier[2]),
  };
}

/**
 * Converts AE Speed Graph outgoing/incoming influence handles back to a flat-tangent
 * Cubic-Bezier tuple [outInfluence, 0, 1 - inInfluence, 1].
 */
export function speedInfluenceToBezier(
  outInfluence: number,
  inInfluence: number,
): readonly [number, number, number, number] {
  const outInf = clampInfluence(outInfluence);
  const inInf = clampInfluence(inInfluence);
  const x2 = Math.round((1 - inInf) * 100) / 100;
  return [outInf, 0, x2, 1];
}

function evalSegmentProgress(
  curr: MotionChannelKeyframe,
  u: number,
  durSec: number,
): number {
  const clamped = Math.max(0, Math.min(1, u));
  if (isKeyframeSpring(curr)) {
    return evaluateSpringPhysics(getKeyframeSpring(curr), clamped, durSec);
  }
  const b = getKeyframeBezier(curr);
  return evaluateCubicBezier(b[0], b[1], b[2], b[3], clamped);
}

/**
 * Computes instantaneous speed |dv/dt| (in plot-units per second) across every segment
 * of a channel track, suitable for After Effects-style Speed Graph plotting.
 */
export function sampleTrackSpeedCurve(
  track: MotionChannelTrack,
  timelineMaxMs: number,
  samplesPerSegment = 48,
): readonly SpeedCurvePoint[] {
  const kfs = track.keyframes;
  if (kfs.length < 2) return [];
  const total = kfs.length;
  const pts: SpeedCurvePoint[] = [];

  if (kfs[0]!.timeMs > 0) {
    pts.push({ timeMs: 0, speed: 0 });
    pts.push({ timeMs: kfs[0]!.timeMs, speed: 0 });
  }

  const eps = 1e-3;
  for (let i = 1; i < total; i++) {
    const prev = kfs[i - 1]!;
    const curr = kfs[i]!;
    const v0 = keyframePlotValue(prev, track.channel, i - 1, total);
    const v1 = keyframePlotValue(curr, track.channel, i, total);
    const segMs = Math.max(1, curr.timeMs - prev.timeMs);
    const durSec = Math.max(0.02, segMs / 1000);
    const deltaV = Math.abs(v1 - v0);

    for (let s = 0; s <= samplesPerSegment; s++) {
      const u = s / samplesPerSegment;
      const u0 = Math.max(0, u - eps);
      const u1 = Math.min(1, u + eps);
      const du = Math.max(1e-5, u1 - u0);
      const p0 = evalSegmentProgress(curr, u0, durSec);
      const p1 = evalSegmentProgress(curr, u1, durSec);
      const dpdu = Math.abs(p1 - p0) / du;
      const speed = (deltaV * dpdu) / durSec;
      pts.push({
        timeMs: prev.timeMs + u * segMs,
        speed: Number.isFinite(speed) ? speed : 0,
      });
    }
  }

  const last = kfs[total - 1]!;
  if (last.timeMs < timelineMaxMs) {
    pts.push({ timeMs: last.timeMs, speed: 0 });
    pts.push({ timeMs: timelineMaxMs, speed: 0 });
  }
  return pts;
}

/**
 * Evaluates instantaneous speed |dv/dt| (units/sec) at a specific timestamp.
 */
export function evaluateTrackSpeedAt(
  track: MotionChannelTrack,
  timeMs: number,
): number | null {
  const kfs = track.keyframes;
  if (kfs.length < 2) return null;
  if (timeMs < kfs[0]!.timeMs || timeMs > kfs[kfs.length - 1]!.timeMs) return 0;
  const total = kfs.length;
  const eps = 1e-3;
  for (let i = 1; i < total; i++) {
    const prev = kfs[i - 1]!;
    const curr = kfs[i]!;
    if (timeMs <= curr.timeMs) {
      const segMs = Math.max(1, curr.timeMs - prev.timeMs);
      const durSec = Math.max(0.02, segMs / 1000);
      const u = Math.max(0, Math.min(1, (timeMs - prev.timeMs) / segMs));
      const u0 = Math.max(0, u - eps);
      const u1 = Math.min(1, u + eps);
      const du = Math.max(1e-5, u1 - u0);
      const p0 = evalSegmentProgress(curr, u0, durSec);
      const p1 = evalSegmentProgress(curr, u1, durSec);
      const v0 = keyframePlotValue(prev, track.channel, i - 1, total);
      const v1 = keyframePlotValue(curr, track.channel, i, total);
      const speed = (Math.abs(v1 - v0) * (Math.abs(p1 - p0) / du)) / durSec;
      return Number.isFinite(speed) ? speed : 0;
    }
  }
  return 0;
}

/**
 * Samples instantaneous velocity (%/sec) for a preset block curve over [0, timelineMaxMs].
 */
export function samplePresetBlockSpeedCurve(
  startMs: number,
  endMs: number,
  evalCurve: (rawT: number) => number,
  timelineMaxMs: number,
  samples = 48,
): readonly SpeedCurvePoint[] {
  const span = Math.max(1, endMs - startMs);
  const durSec = Math.max(0.02, span / 1000);
  const pts: SpeedCurvePoint[] = [];
  if (startMs > 0) {
    pts.push({ timeMs: 0, speed: 0 });
    pts.push({ timeMs: startMs, speed: 0 });
  }
  const eps = 1e-3;
  for (let s = 0; s <= samples; s++) {
    const u = s / samples;
    const u0 = Math.max(0, u - eps);
    const u1 = Math.min(1, u + eps);
    const du = Math.max(1e-5, u1 - u0);
    const dpdu = Math.abs(evalCurve(u1) - evalCurve(u0)) / du;
    const speed = (100 * dpdu) / durSec;
    pts.push({
      timeMs: startMs + u * span,
      speed: Number.isFinite(speed) ? speed : 0,
    });
  }
  if (endMs < timelineMaxMs) {
    pts.push({ timeMs: endMs, speed: 0 });
    pts.push({ timeMs: timelineMaxMs, speed: 0 });
  }
  return pts;
}

export function computeSpeedMax(
  curves: readonly (readonly SpeedCurvePoint[])[],
): number {
  let maxSpeed = 0;
  for (const pts of curves) {
    for (const pt of pts) {
      if (pt.speed > maxSpeed) maxSpeed = pt.speed;
    }
  }
  return Math.max(10, maxSpeed * 1.18);
}


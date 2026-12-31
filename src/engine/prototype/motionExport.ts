import type { NodeId } from '../scene/ids';
import type { DropShadowEffect, GradientPaint, PathContour, SceneNode, TextNode } from '../scene/node';
import { linearAngleDeg, sortedGradientStops, stopCss } from '../scene/paint';
import type { NodeMap } from '../scene/scene';
import type { MotionClip, MotionLayerBar } from './motion';
import { clipDurationMs, motionDurationMs, resolveClipPlaybackRate } from './motion';
import { computeContoursLength, resolveTrimDashPattern } from '../scene/path';
import type { MotionChannelKeyframe, MotionChannelTrack } from './channelMotion';
import {
  channelTracksDurationMs,
  defaultBezierForEasing,
  evaluateSpringPhysics,
  extractChannelValue,
  getSpatialTangentsAtTime,
  isGradientPaintValue,
  sampleChannelTrackAtTime,
  sampleSpatialPositionAndTangent,
  sortChannelKeyframes,
  trackHasSpatialHandles,
} from './channelMotion';
import { buildPresetBlockKeyframes, presetBlocksDurationMs } from './motionPresets';

const DEFAULT_SPRING = { stiffness: 300, damping: 24, mass: 1 } as const;

function slugifyName(name: string, fallback: string): string {
  const clean = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean.length > 0 ? clean : fallback;
}

function round2(n: number): number {
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function finiteNum(n: number, fallback = 0): number {
  return Number.isFinite(n) ? n : fallback;
}

function isCustomAnchor(
  anchor: { readonly x: number; readonly y: number } | undefined,
): anchor is { readonly x: number; readonly y: number } {
  return (
    anchor !== undefined &&
    Number.isFinite(anchor.x) &&
    Number.isFinite(anchor.y) &&
    (Math.abs(anchor.x - 0.5) > 0.001 || Math.abs(anchor.y - 0.5) > 0.001)
  );
}

function formatTransformOriginPct(anchor: { readonly x: number; readonly y: number }): string {
  return `${round2(anchor.x * 100)}% ${round2(anchor.y * 100)}%`;
}

function expandTimesForSpatialAndOrient(
  baseTimes: readonly number[],
  xTrack: MotionChannelTrack | undefined,
  yTrack: MotionChannelTrack | undefined,
  autoOrient: boolean,
): number[] {
  const hasSpatial = trackHasSpatialHandles(xTrack, yTrack);
  if ((!hasSpatial && !autoOrient) || (xTrack === undefined && yTrack === undefined)) {
    return [...baseTimes];
  }
  const timeSet = new Set<number>(baseTimes);
  const posTimesSet = new Set<number>();
  xTrack?.keyframes.forEach((k) => posTimesSet.add(k.timeMs));
  yTrack?.keyframes.forEach((k) => posTimesSet.add(k.timeMs));
  const posTimes = [...posTimesSet].sort((a, b) => a - b);
  const steps = 8;
  for (let i = 0; i < posTimes.length - 1; i++) {
    const t0 = posTimes[i]!;
    const t1 = posTimes[i + 1]!;
    if (t1 <= t0) continue;
    for (let s = 1; s < steps; s++) {
      timeSet.add(round2(t0 + ((t1 - t0) * s) / steps));
    }
  }
  return [...timeSet].sort((a, b) => a - b);
}

function sampleMotionPositionAndOrient(
  xTrack: MotionChannelTrack | undefined,
  yTrack: MotionChannelTrack | undefined,
  baseX: number,
  baseY: number,
  ms: number,
  autoOrient: boolean,
): { readonly x: number; readonly y: number; readonly orientRad: number } {
  const hasSpatial = trackHasSpatialHandles(xTrack, yTrack);
  if (hasSpatial) {
    const sp = sampleSpatialPositionAndTangent(xTrack, yTrack, baseX, baseY, ms);
    if (sp !== null) {
      const mag = Math.hypot(sp.dx, sp.dy);
      const tangentRad = mag > 1e-4 ? Math.atan2(sp.dy, sp.dx) : 0;
      return {
        x: finiteNum(sp.x, baseX),
        y: finiteNum(sp.y, baseY),
        orientRad: autoOrient && Number.isFinite(tangentRad) ? tangentRad : 0,
      };
    }
  }
  const sx = xTrack !== undefined ? sampleChannelTrackAtTime(xTrack, ms) : baseX;
  const sy = yTrack !== undefined ? sampleChannelTrackAtTime(yTrack, ms) : baseY;
  const x = typeof sx === 'number' && Number.isFinite(sx) ? sx : baseX;
  const y = typeof sy === 'number' && Number.isFinite(sy) ? sy : baseY;
  let orientRad = 0;
  if (autoOrient && (xTrack !== undefined || yTrack !== undefined)) {
    const dt = 2;
    const xPrev = xTrack !== undefined ? sampleChannelTrackAtTime(xTrack, Math.max(0, ms - dt)) : baseX;
    const yPrev = yTrack !== undefined ? sampleChannelTrackAtTime(yTrack, Math.max(0, ms - dt)) : baseY;
    const xNext = xTrack !== undefined ? sampleChannelTrackAtTime(xTrack, ms + dt) : baseX;
    const yNext = yTrack !== undefined ? sampleChannelTrackAtTime(yTrack, ms + dt) : baseY;
    const vx = (typeof xNext === 'number' ? xNext : x) - (typeof xPrev === 'number' ? xPrev : x);
    const vy = (typeof yNext === 'number' ? yNext : y) - (typeof yPrev === 'number' ? yPrev : y);
    if (Math.hypot(vx, vy) > 1e-4) {
      orientRad = Math.atan2(vy, vx);
    }
  }
  return { x, y, orientRad };
}

function isDropShadowVal(v: unknown): v is DropShadowEffect {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && 'blur' in v;
}

function isPathContoursVal(v: unknown): v is readonly PathContour[] {
  return Array.isArray(v);
}

/**
 * Serializes EcoCore `PathContour[]` (whose `handleIn`/`handleOut` are stored in absolute
 * path-local coordinates) to an SVG path `d` attribute string.
 */
function contoursToSvgPathD(contours: readonly PathContour[]): string {
  const parts: string[] = [];
  for (const contour of contours) {
    const pts = contour.points;
    if (pts.length === 0) continue;
    const p0 = pts[0]!;
    parts.push(`M ${round2(p0.x)} ${round2(p0.y)}`);
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1]!;
      const curr = pts[i]!;
      if (prev.handleOut !== undefined || curr.handleIn !== undefined) {
        const c1 = prev.handleOut ?? { x: prev.x, y: prev.y };
        const c2 = curr.handleIn ?? { x: curr.x, y: curr.y };
        parts.push(
          `C ${round2(c1.x)} ${round2(c1.y)}, ${round2(c2.x)} ${round2(c2.y)}, ${round2(curr.x)} ${round2(curr.y)}`,
        );
      } else {
        parts.push(`L ${round2(curr.x)} ${round2(curr.y)}`);
      }
    }
    if (contour.closed && pts.length > 1) {
      const last = pts[pts.length - 1]!;
      if (last.handleOut !== undefined || p0.handleIn !== undefined) {
        const c1 = last.handleOut ?? { x: last.x, y: last.y };
        const c2 = p0.handleIn ?? { x: p0.x, y: p0.y };
        parts.push(
          `C ${round2(c1.x)} ${round2(c1.y)}, ${round2(c2.x)} ${round2(c2.y)}, ${round2(p0.x)} ${round2(p0.y)}`,
        );
      }
      parts.push('Z');
    }
  }
  return parts.join(' ');
}

function formatDropShadowCss(ss: DropShadowEffect): string | null {
  if (!ss.visible || !Number.isFinite(ss.opacity) || ss.opacity <= 0.002) return null;
  const sx = Number.isFinite(ss.x) ? Math.round(ss.x) : 0;
  const sy = Number.isFinite(ss.y) ? Math.round(ss.y) : 0;
  const sb = Number.isFinite(ss.blur) ? Math.max(0, Math.round(ss.blur)) : 0;
  return `${sx}px ${sy}px ${sb}px ${colorWithAlphaCss(ss.color, ss.opacity)}`;
}

function formatBlurCss(radius: number): string {
  const px = Number.isFinite(radius) ? Math.max(0, Math.round(radius * 10) / 10) : 0;
  return px > 0.05 ? `blur(${px}px)` : 'none';
}

function formatTextRevealClipPath(pctRaw: number, rtl: boolean): string {
  const pct = Number.isFinite(pctRaw) ? Math.max(0, Math.min(100, pctRaw)) : 100;
  const hiddenPct = round2(100 - pct);
  if (hiddenPct <= 0.05) return 'inset(0 0% 0 0)';
  return rtl ? `inset(0 0 0 ${hiddenPct}%)` : `inset(0 ${hiddenPct}% 0 0)`;
}

function isNodeRtlText(node: SceneNode | undefined): boolean {
  if (node?.type !== 'text') return false;
  if (node.textDirection === 'rtl') return true;
  if (node.textDirection === 'ltr') return false;
  return /[\u0591-\u07FF\uFB1D-\uFDFD\uFE70-\uFEFC]/.test(node.text);
}

function sanitizeJsxComment(text: string): string {
  return text.replace(/\*\//g, '* /').replace(/[\r\n]+/g, ' ').trim();
}

function hasExplicitReverseData(clip: MotionClip): boolean {
  return (
    (clip.reverseChannelTracks !== undefined && clip.reverseChannelTracks.some((t) => t.muted !== true && t.keyframes.length > 0)) ||
    (clip.reversePresetBlocks !== undefined && clip.reversePresetBlocks.some((b) => b.muted !== true)) ||
    (clip.reverseKeyframes !== undefined && clip.reverseKeyframes.length >= 2)
  );
}

function resolveBoxShadowCss(
  liveNode: SceneNode | undefined,
  ms: number,
  strokeTrack: MotionChannelTrack | undefined,
  strokeWidthTrack: MotionChannelTrack | undefined,
  shadowTrack: MotionChannelTrack | undefined,
  isOutsideStroke: boolean,
): string | null {
  let outsideStrokeRingCss: string | null = null;
  if (isOutsideStroke && (strokeTrack !== undefined || strokeWidthTrack !== undefined)) {
    const rawStrokeColor =
      strokeTrack !== undefined
        ? sampleChannelTrackAtTime(strokeTrack, ms)
        : liveNode?.strokes[0]?.color ?? '#FFFFFF';
    const rawStrokeWidth =
      strokeWidthTrack !== undefined
        ? sampleChannelTrackAtTime(strokeWidthTrack, ms)
        : liveNode?.strokes[0]?.width ?? 1;
    const strokeColorCss =
      typeof rawStrokeColor === 'string'
        ? applyNodeStrokeOpacity(rawStrokeColor, liveNode)
        : null;
    const strokeWidthNum =
      typeof rawStrokeWidth === 'number' && Number.isFinite(rawStrokeWidth)
        ? Math.max(0, round2(rawStrokeWidth))
        : null;
    if (strokeColorCss !== null) {
      const ringW = strokeWidthNum ?? Math.max(0, liveNode?.strokes[0]?.width ?? 1);
      outsideStrokeRingCss = ringW > 0 ? `0 0 0 ${ringW}px ${strokeColorCss}` : null;
    }
  }
  let dropShadowPart: string | null = null;
  if (shadowTrack !== undefined) {
    const ss = sampleChannelTrackAtTime(shadowTrack, ms);
    if (isDropShadowVal(ss)) {
      dropShadowPart = formatDropShadowCss(ss);
    }
  } else if (liveNode?.effects?.dropShadow !== undefined) {
    dropShadowPart = formatDropShadowCss(liveNode.effects.dropShadow);
  }
  const parts = [outsideStrokeRingCss, dropShadowPart].filter(
    (p): p is string => p !== null && p.length > 0,
  );
  return parts.length > 0 ? parts.join(', ') : 'none';
}

function parseColorToRgba255(raw: string): readonly [number, number, number, number] | null {
  const s = raw.trim();
  if (s.startsWith('#')) {
    const clean = s.slice(1);
    if (clean.length === 3 || clean.length === 4) {
      const r = parseInt(clean[0]! + clean[0]!, 16);
      const g = parseInt(clean[1]! + clean[1]!, 16);
      const b = parseInt(clean[2]! + clean[2]!, 16);
      const a = clean.length === 4 ? parseInt(clean[3]! + clean[3]!, 16) / 255 : 1;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
        return [r, g, b, Math.max(0, Math.min(1, a))];
      }
    } else if (clean.length === 6 || clean.length === 8) {
      const r = parseInt(clean.slice(0, 2), 16);
      const g = parseInt(clean.slice(2, 4), 16);
      const b = parseInt(clean.slice(4, 6), 16);
      const a = clean.length === 8 ? parseInt(clean.slice(6, 8), 16) / 255 : 1;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
        return [r, g, b, Math.max(0, Math.min(1, a))];
      }
    }
    return null;
  }
  const rgbMatch = s.match(/^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i);
  if (rgbMatch !== null) {
    const r = Math.max(0, Math.min(255, Number(rgbMatch[1])));
    const g = Math.max(0, Math.min(255, Number(rgbMatch[2])));
    const b = Math.max(0, Math.min(255, Number(rgbMatch[3])));
    const a = rgbMatch[4] !== undefined ? Math.max(0, Math.min(1, Number(rgbMatch[4]))) : 1;
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
      return [r, g, b, a];
    }
  }
  if (s.toLowerCase() === 'transparent') return [0, 0, 0, 0];
  if (s.toLowerCase() === 'black') return [0, 0, 0, 1];
  if (s.toLowerCase() === 'white') return [255, 255, 255, 1];
  return null;
}

function lottieShapeFromContour(
  contour: PathContour,
  cx: number,
  cy: number,
): {
  readonly i: readonly (readonly [number, number])[];
  readonly o: readonly (readonly [number, number])[];
  readonly v: readonly (readonly [number, number])[];
  readonly c: boolean;
} {
  const v: [number, number][] = [];
  const i: [number, number][] = [];
  const o: [number, number][] = [];
  for (const pt of contour.points) {
    const px = finiteNum(pt.x);
    const py = finiteNum(pt.y);
    v.push([round2(px - cx), round2(py - cy)]);
    i.push(
      pt.handleIn !== undefined
        ? [round2(finiteNum(pt.handleIn.x) - px), round2(finiteNum(pt.handleIn.y) - py)]
        : [0, 0],
    );
    o.push(
      pt.handleOut !== undefined
        ? [round2(finiteNum(pt.handleOut.x) - px), round2(finiteNum(pt.handleOut.y) - py)]
        : [0, 0],
    );
  }
  return { i, o, v, c: Boolean(contour.closed) };
}

function resolveColorValueString(v: unknown, fallback = '#7C5CFF'): string {
  if (typeof v === 'string' && v.trim().length > 0) return v;
  if (v !== null && v !== undefined && isGradientPaintValue(v as never)) {
    return (v as GradientPaint).stops[0]?.color ?? fallback;
  }
  return fallback;
}

function buildCssSpringLinear(
  spring: { readonly stiffness: number; readonly damping: number; readonly mass: number },
  durationMs: number,
  samples = 24,
): string {
  const pts: string[] = [];
  const dur = Math.max(100, durationMs);
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const raw = i === 0 ? 0 : i === samples ? 1 : evaluateSpringPhysics(spring, t, dur / 1000);
    const val = Math.round(raw * 1000) / 1000;
    pts.push(String(val));
  }
  return `linear(${pts.join(', ')})`;
}

function formatCssTimingFunction(
  kf: MotionChannelKeyframe | undefined,
  durationMs = 400,
): string {
  if (kf === undefined) return 'ease-out';
  if (kf.bezier !== undefined) {
    const [x1, y1, x2, y2] = kf.bezier;
    return `cubic-bezier(${x1.toFixed(3)}, ${y1.toFixed(3)}, ${x2.toFixed(3)}, ${y2.toFixed(3)})`;
  }
  if (kf.spring !== undefined) {
    return buildCssSpringLinear(kf.spring, durationMs);
  }
  switch (kf.easing) {
    case 'linear':
      return 'linear';
    case 'ease-in':
      return 'ease-in';
    case 'ease-out':
      return 'ease-out';
    case 'ease-in-out':
      return 'ease-in-out';
    case 'spring':
      return buildCssSpringLinear(DEFAULT_SPRING, durationMs);
  }
}

function formatCssGradient(paint: GradientPaint): string {
  const stops = sortedGradientStops(paint.stops)
    .map((s) => `${stopCss(s)} ${Math.round(s.position * 1000) / 10}%`)
    .join(', ');
  if (paint.gradient.type === 'radial') {
    const cx = Math.round(paint.gradient.center.x * 1000) / 10;
    const cy = Math.round(paint.gradient.center.y * 1000) / 10;
    return `radial-gradient(circle at ${cx}% ${cy}%, ${stops})`;
  }
  const rawDeg = linearAngleDeg(paint.gradient, { width: 100, height: 100 }) + 90;
  const deg = Math.round((((rawDeg % 360) + 360) % 360) * 10) / 10;
  return `linear-gradient(${deg}deg, ${stops})`;
}

function collectClipDurationMs(clip: MotionClip, track: 'forward' | 'reverse' = 'forward'): number {
  if (track === 'reverse') {
    return Math.max(
      100,
      clip.reverseDurationMs ?? 0,
      clipDurationMs(clip, 'reverse'),
      channelTracksDurationMs(clip.reverseChannelTracks),
      presetBlocksDurationMs(clip.reversePresetBlocks),
      motionDurationMs(clip.reverseKeyframes ?? []),
    );
  }
  return Math.max(
    100,
    clip.durationMs ?? 0,
    clipDurationMs(clip, 'forward'),
    channelTracksDurationMs(clip.channelTracks),
    presetBlocksDurationMs(clip.presetBlocks),
    motionDurationMs(clip.keyframes),
  );
}

/**
 * Combines explicit `channelTracks` with compiled tracks derived from unmuted `presetBlocks`
 * so CSS `@keyframes` and Lottie v5.7 exports faithfully reproduce DaVinci Preset Clips.
 */
function resolveExportChannelTracks(
  nodes: NodeMap,
  clip: MotionClip,
  track: 'forward' | 'reverse' = 'forward',
): readonly MotionChannelTrack[] {
  const rawTracks = track === 'reverse' ? clip.reverseChannelTracks : clip.channelTracks;
  const rawBlocks = track === 'reverse' ? clip.reversePresetBlocks : clip.presetBlocks;
  const baseTracks = (rawTracks ?? []).filter(
    (tr) => tr.muted !== true && tr.keyframes.length > 0,
  );
  const blocks = (rawBlocks ?? []).filter((b) => b.muted !== true);
  if (blocks.length === 0) return baseTracks;

  const merged: MotionChannelTrack[] = [...baseTracks];
  for (const blk of blocks) {
    const baseNode = nodes[blk.nodeId];
    if (baseNode === undefined) continue;
    const specs = buildPresetBlockKeyframes(blk, baseNode, clip.trigger);
    const byChannel = new Map<string, MotionChannelKeyframe[]>();
    for (const s of specs) {
      const list = byChannel.get(s.channel) ?? [];
      if (s.timeMs > 0 && s.seedBaseValue !== undefined && list.length === 0) {
        list.push({
          id: `${blk.id}-${s.channel}-seed`,
          timeMs: 0,
          value: s.seedBaseValue,
          easing: 'linear',
        });
      }
      list.push({
        id: `${blk.id}-${s.channel}-${s.timeMs}`,
        timeMs: s.timeMs,
        value: s.value,
        easing: s.easing ?? blk.easing,
        ...(s.bezier !== undefined ? { bezier: s.bezier } : {}),
        ...(s.spring !== undefined ? { spring: s.spring } : {}),
      });
      byChannel.set(s.channel, list);
    }
    for (const [channel, kfs] of byChannel.entries()) {
      const existingIdx = merged.findIndex(
        (t) => t.nodeId === blk.nodeId && t.channel === channel,
      );
      if (existingIdx < 0) {
        merged.push({
          id: `pblk-exp-${blk.id}-${channel}`,
          nodeId: blk.nodeId,
          channel: channel as MotionChannelTrack['channel'],
          keyframes: sortChannelKeyframes(kfs),
        });
      }
    }
  }
  return merged;
}

function groupClipTracksByNode(
  nodes: NodeMap,
  clip: MotionClip,
  track: 'forward' | 'reverse',
): Map<NodeId, MotionChannelTrack[]> {
  const tracks = resolveExportChannelTracks(nodes, clip, track);
  const byNode = new Map<NodeId, MotionChannelTrack[]>();
  for (const tr of tracks) {
    if (tr.muted === true || tr.keyframes.length === 0) continue;
    const list = byNode.get(tr.nodeId) ?? [];
    list.push(tr);
    byNode.set(tr.nodeId, list);
  }

  const snapshotKfs = track === 'reverse' ? (clip.reverseKeyframes ?? []) : clip.keyframes;
  if (byNode.size === 0 && snapshotKfs.length >= 2) {
    const first = snapshotKfs[0]!;
    for (const [id, firstNode] of Object.entries(first.nodes)) {
      const synthetic: MotionChannelTrack[] = [];
      for (const ch of ['x', 'y', 'width', 'height', 'rotation', 'opacity', 'fill', 'stroke', 'strokeWidth', 'cornerRadius', 'trimStart', 'trimEnd', 'trimOffset'] as const) {
        if (ch === 'cornerRadius' && (firstNode.type === 'ellipse' || firstNode.type === 'path')) continue;
        if ((ch === 'trimStart' || ch === 'trimEnd' || ch === 'trimOffset') && firstNode.type !== 'path') continue;
        const kfs: MotionChannelKeyframe[] = [];
        let changed = false;
        const v0 = extractChannelValue(firstNode, ch);
        for (const kf of snapshotKfs) {
          const n = kf.nodes[id];
          if (n === undefined) continue;
          const v = extractChannelValue(n, ch);
          if (v === null) continue;
          if (v0 !== null && JSON.stringify(v) !== JSON.stringify(v0)) changed = true;
          kfs.push({ id: `${kf.id}-${ch}`, timeMs: kf.timeMs, value: v, easing: kf.easing });
        }
        if (changed && kfs.length >= 2) {
          synthetic.push({ id: `syn-${track}-${id}-${ch}`, nodeId: id, channel: ch, keyframes: kfs });
        }
      }
      if (synthetic.length > 0) byNode.set(id, synthetic);
    }
  }
  return byNode;
}

function mirrorTracksForReverse(
  forwardTracks: readonly MotionChannelTrack[],
  durationMs: number,
): readonly MotionChannelTrack[] {
  return forwardTracks.map((tr) => {
    const sorted = sortChannelKeyframes(tr.keyframes);
    const mirrored: MotionChannelKeyframe[] = [];
    for (let i = sorted.length - 1; i >= 0; i -= 1) {
      const kf = sorted[i]!;
      const nextSource = sorted[i + 1];
      mirrored.push({
        id: `${kf.id}-rev`,
        timeMs: Math.max(0, Math.round((durationMs - kf.timeMs) * 100) / 100),
        value: kf.value,
        easing: nextSource?.easing ?? kf.easing,
        ...(nextSource?.bezier !== undefined
          ? { bezier: nextSource.bezier }
          : kf.bezier !== undefined
            ? { bezier: kf.bezier }
            : {}),
        ...(nextSource?.spring !== undefined
          ? { spring: nextSource.spring }
          : kf.spring !== undefined
            ? { spring: kf.spring }
            : {}),
      });
    }
    return {
      ...tr,
      id: `${tr.id}-rev`,
      keyframes: sortChannelKeyframes(mirrored),
    };
  });
}

function applyNodeFillOpacity(color: string, liveNode: SceneNode | undefined): string {
  if (!liveNode || liveNode.type === 'text' || liveNode.fills.length === 0) {
    return color;
  }
  const alpha = liveNode.fills[0]?.opacity ?? 1;
  if (alpha < 0.999 && color.trim().startsWith('#')) {
    return colorWithAlphaCss(color, alpha);
  }
  return color;
}

function applyNodeStrokeOpacity(color: string, _liveNode: SceneNode | undefined): string {
  return color;
}

function buildKeyframesCssBlock(
  animName: string,
  nodeTracks: readonly MotionChannelTrack[],
  durationMs: number,
  liveNode: SceneNode | undefined,
  inMs: number,
  outMs: number,
  hasTrimRange: boolean,
  autoOrient = false,
): {
  readonly keyframesCss: string | null;
  readonly pathFillKeyframesCss: string | null;
  readonly timingFn: string;
} {
  const timeSet = new Set<number>([0, durationMs]);
  if (hasTrimRange) {
    if (inMs > 0) {
      timeSet.add(Math.max(0, inMs - 1));
      timeSet.add(inMs);
    }
    if (outMs < durationMs) {
      timeSet.add(outMs);
      timeSet.add(Math.min(durationMs, outMs + 1));
    }
  }
  for (const tr of nodeTracks) {
    for (const kf of tr.keyframes) timeSet.add(kf.timeMs);
  }
  const baseX = liveNode?.position.x ?? 0;
  const baseY = liveNode?.position.y ?? 0;
  const xTrack = nodeTracks.find((t) => t.channel === 'x');
  const yTrack = nodeTracks.find((t) => t.channel === 'y');
  const rotTrack = nodeTracks.find((t) => t.channel === 'rotation');
  const wTrack = nodeTracks.find((t) => t.channel === 'width');
  const hTrack = nodeTracks.find((t) => t.channel === 'height');
  const opTrack = nodeTracks.find((t) => t.channel === 'opacity');
  const fillTrack = nodeTracks.find((t) => t.channel === 'fill');
  const strokeTrack = nodeTracks.find((t) => t.channel === 'stroke');
  const strokeWidthTrack = nodeTracks.find((t) => t.channel === 'strokeWidth');
  const radTrack = nodeTracks.find((t) => t.channel === 'cornerRadius');
  const shadowTrack = nodeTracks.find((t) => t.channel === 'shadow');
  const layerBlurTrack = nodeTracks.find((t) => t.channel === 'layerBlur');
  const bgBlurTrack = nodeTracks.find((t) => t.channel === 'backgroundBlur');
  const letterSpacingTrack = nodeTracks.find((t) => t.channel === 'letterSpacing');
  const textRevealTrack = nodeTracks.find((t) => t.channel === 'textReveal');
  const trimStartTrack = nodeTracks.find((t) => t.channel === 'trimStart');
  const trimEndTrack = nodeTracks.find((t) => t.channel === 'trimEnd');
  const trimOffsetTrack = nodeTracks.find((t) => t.channel === 'trimOffset');
  const hasPathTrim =
    liveNode?.type === 'path' &&
    (trimStartTrack !== undefined ||
      trimEndTrack !== undefined ||
      trimOffsetTrack !== undefined ||
      liveNode.trimStart !== undefined ||
      liveNode.trimEnd !== undefined ||
      liveNode.trimOffset !== undefined);
  const pathTotalLen = liveNode?.type === 'path' ? computeContoursLength(liveNode.contours) : 0;

  const times = expandTimesForSpatialAndOrient(
    [...timeSet].sort((a, b) => a - b),
    xTrack,
    yTrack,
    autoOrient,
  );
  const isOutsideStroke =
    liveNode !== undefined &&
    liveNode.type !== 'path' &&
    liveNode.type !== 'text' &&
    liveNode.strokes[0]?.align === 'outside';
  const isRtl = isNodeRtlText(liveNode);

  const keyframeLines: string[] = [];
  const pathFillKeyframeLines: string[] = [];
  for (let tIdx = 0; tIdx < times.length; tIdx += 1) {
    const ms = times[tIdx]!;
    const nextMs = times[tIdx + 1];
    const pct = Math.round((ms / durationMs) * 1000) / 10;
    const decls: string[] = [];
    const transforms: string[] = [];

    if (hasTrimRange) {
      const isVisibleAtMs = ms >= inMs && ms <= outMs;
      decls.push(`    visibility: ${isVisibleAtMs ? 'visible' : 'hidden'};`);
    }

    let orientRad = 0;
    if (xTrack !== undefined || yTrack !== undefined) {
      const sp = sampleMotionPositionAndOrient(xTrack, yTrack, baseX, baseY, ms, autoOrient);
      orientRad = sp.orientRad;
      const dx = Math.round((sp.x - baseX) * 100) / 100;
      const dy = Math.round((sp.y - baseY) * 100) / 100;
      transforms.push(`translate(${dx}px, ${dy}px)`);
    }
    if (rotTrack !== undefined || (autoOrient && (xTrack !== undefined || yTrack !== undefined))) {
      const sr = rotTrack !== undefined ? sampleChannelTrackAtTime(rotTrack, ms) : (liveNode?.rotation ?? 0);
      const baseRot = typeof sr === 'number' && Number.isFinite(sr) ? sr : 0;
      const deg = Math.round((((baseRot + orientRad) * 180) / Math.PI) * 100) / 100;
      transforms.push(`rotate(${deg}deg)`);
    }
    if (transforms.length > 0) {
      decls.push(`    transform: ${transforms.join(' ')};`);
    }
    if (wTrack !== undefined) {
      const sw = sampleChannelTrackAtTime(wTrack, ms);
      if (typeof sw === 'number') decls.push(`    width: ${Math.round(sw * 100) / 100}px;`);
    }
    if (hTrack !== undefined) {
      const sh = sampleChannelTrackAtTime(hTrack, ms);
      if (typeof sh === 'number') decls.push(`    height: ${Math.round(sh * 100) / 100}px;`);
    }
    if (opTrack !== undefined) {
      const so = sampleChannelTrackAtTime(opTrack, ms);
      if (typeof so === 'number') decls.push(`    opacity: ${Math.round(so * 1000) / 1000};`);
    }
    const pathPaintDecls: string[] = [];
    if (fillTrack !== undefined) {
      const sf = sampleChannelTrackAtTime(fillTrack, ms);
      if (typeof sf === 'string') {
        if (liveNode?.type === 'text') {
          decls.push(`    color: ${sf};`);
        } else if (liveNode?.type === 'path') {
          pathPaintDecls.push(`    fill: ${applyNodeFillOpacity(sf, liveNode)};`);
        } else {
          decls.push(`    background-image: none;`);
          decls.push(`    background-color: ${applyNodeFillOpacity(sf, liveNode)};`);
        }
      } else if (sf !== null && isGradientPaintValue(sf) && liveNode?.type !== 'path') {
        decls.push(`    background-image: ${formatCssGradient(sf)};`);
      }
    }
    let outsideStrokeRingCss: string | null = null;
    if (strokeTrack !== undefined || strokeWidthTrack !== undefined) {
      const rawStrokeColor =
        strokeTrack !== undefined
          ? sampleChannelTrackAtTime(strokeTrack, ms)
          : liveNode?.strokes[0]?.color ?? '#FFFFFF';
      const rawStrokeWidth =
        strokeWidthTrack !== undefined
          ? sampleChannelTrackAtTime(strokeWidthTrack, ms)
          : liveNode?.strokes[0]?.width ?? 1;
      const strokeColorCss =
        typeof rawStrokeColor === 'string'
          ? applyNodeStrokeOpacity(rawStrokeColor, liveNode)
          : null;
      const strokeWidthNum =
        typeof rawStrokeWidth === 'number' && Number.isFinite(rawStrokeWidth)
          ? Math.max(0, Math.round(rawStrokeWidth * 100) / 100)
          : null;
      if (liveNode?.type === 'path') {
        if (strokeColorCss !== null) {
          pathPaintDecls.push(`    stroke: ${strokeColorCss};`);
        }
        if (strokeWidthNum !== null) {
          pathPaintDecls.push(`    stroke-width: ${strokeWidthNum}px;`);
        }
      } else if (liveNode?.type !== 'text') {
        if (isOutsideStroke && strokeColorCss !== null) {
          const ringW = strokeWidthNum ?? Math.max(0, liveNode?.strokes[0]?.width ?? 1);
          outsideStrokeRingCss = ringW > 0 ? `0 0 0 ${ringW}px ${strokeColorCss}` : null;
        } else {
          if (strokeColorCss !== null || strokeWidthNum !== null) {
            decls.push(`    border-style: solid;`);
          }
          if (strokeColorCss !== null) {
            decls.push(`    border-color: ${strokeColorCss};`);
          }
          if (strokeWidthNum !== null) {
            decls.push(`    border-width: ${strokeWidthNum}px;`);
          }
        }
      }
    }
    if (radTrack !== undefined && liveNode?.type !== 'ellipse' && liveNode?.type !== 'path') {
      const sr = sampleChannelTrackAtTime(radTrack, ms);
      if (typeof sr === 'number') decls.push(`    border-radius: ${Math.round(sr * 100) / 100}px;`);
    }
    if (shadowTrack !== undefined || (isOutsideStroke && (strokeTrack !== undefined || strokeWidthTrack !== undefined))) {
      let dropShadowPart: string | null = null;
      if (shadowTrack !== undefined) {
        const ss = sampleChannelTrackAtTime(shadowTrack, ms);
        if (typeof ss === 'object' && ss !== null && !Array.isArray(ss) && 'blur' in ss) {
          dropShadowPart =
            ss.visible && ss.opacity > 0.002
              ? `${Math.round(ss.x)}px ${Math.round(ss.y)}px ${Math.round(ss.blur)}px ${colorWithAlphaCss(ss.color, ss.opacity)}`
              : null;
        }
      } else if (liveNode?.effects?.dropShadow?.visible && liveNode.effects.dropShadow.opacity > 0.002) {
        const ds = liveNode.effects.dropShadow;
        dropShadowPart = `${Math.round(ds.x)}px ${Math.round(ds.y)}px ${Math.round(ds.blur)}px ${colorWithAlphaCss(ds.color, ds.opacity)}`;
      }
      const shadowParts = [outsideStrokeRingCss, dropShadowPart].filter(
        (p): p is string => p !== null && p.length > 0,
      );
      decls.push(shadowParts.length > 0 ? `    box-shadow: ${shadowParts.join(', ')};` : `    box-shadow: none;`);
    }
    if (layerBlurTrack !== undefined) {
      const lb = sampleChannelTrackAtTime(layerBlurTrack, ms);
      if (typeof lb === 'number') {
        const px = Math.max(0, Math.round(lb * 10) / 10);
        decls.push(px > 0.05 ? `    filter: blur(${px}px);` : `    filter: none;`);
      }
    }
    if (bgBlurTrack !== undefined) {
      const bb = sampleChannelTrackAtTime(bgBlurTrack, ms);
      if (typeof bb === 'number') {
        decls.push(`    backdrop-filter: ${formatBlurCss(bb)};`);
      }
    }
    if (letterSpacingTrack !== undefined && liveNode?.type === 'text') {
      const ls = sampleChannelTrackAtTime(letterSpacingTrack, ms);
      if (typeof ls === 'number' && Number.isFinite(ls)) {
        decls.push(`    letter-spacing: ${round2(ls)}px;`);
      }
    }
    if (textRevealTrack !== undefined && liveNode?.type === 'text') {
      const trVal = sampleChannelTrackAtTime(textRevealTrack, ms);
      if (typeof trVal === 'number') {
        decls.push(`    clip-path: ${formatTextRevealClipPath(trVal, isRtl)};`);
      }
    }
    if (hasPathTrim && liveNode?.type === 'path') {
      const tsRaw = trimStartTrack !== undefined ? sampleChannelTrackAtTime(trimStartTrack, ms) : (liveNode.trimStart ?? 0);
      const teRaw = trimEndTrack !== undefined ? sampleChannelTrackAtTime(trimEndTrack, ms) : (liveNode.trimEnd ?? 100);
      const toRaw = trimOffsetTrack !== undefined ? sampleChannelTrackAtTime(trimOffsetTrack, ms) : (liveNode.trimOffset ?? 0);
      const trim = resolveTrimDashPattern(
        pathTotalLen,
        typeof tsRaw === 'number' ? tsRaw : 0,
        typeof teRaw === 'number' ? teRaw : 100,
        typeof toRaw === 'number' ? toRaw : 0,
      );
      if (trim.mode === 'full') {
        pathPaintDecls.push(`    stroke-dasharray: none;`);
        pathPaintDecls.push(`    stroke-dashoffset: 0px;`);
      } else {
        pathPaintDecls.push(`    stroke-dasharray: ${round2(trim.dashArray[0])}px ${round2(trim.dashArray[1])}px;`);
        pathPaintDecls.push(`    stroke-dashoffset: ${round2(trim.dashOffset)}px;`);
      }
    }
    let segTimingDecl: string | null = null;
    if (nextMs !== undefined) {
      const segSpan = Math.max(50, nextMs - ms);
      const startHold = nodeTracks.some((tr) =>
        tr.keyframes.some((k) => Math.abs(k.timeMs - ms) <= 2 && k.hold === true),
      );
      if (startHold) {
        segTimingDecl = `    animation-timing-function: steps(1, end);`;
      } else {
        const segCandidates: MotionChannelKeyframe[] = [];
        for (const tr of nodeTracks) {
          const match = tr.keyframes.find((k) => Math.abs(k.timeMs - nextMs) <= 2);
          if (match !== undefined) segCandidates.push(match);
        }
        const segKf =
          segCandidates.find((k) => k.spring !== undefined || k.bezier !== undefined) ??
          segCandidates[0];
        if (segKf !== undefined) {
          segTimingDecl = `    animation-timing-function: ${formatCssTimingFunction(segKf, segSpan)};`;
        }
      }
    }
    if (decls.length > 0) {
      const stopDecls = segTimingDecl ? [...decls, segTimingDecl] : decls;
      keyframeLines.push(`  ${pct}% {\n${stopDecls.join('\n')}\n  }`);
    }
    if (pathPaintDecls.length > 0) {
      const stopDecls = segTimingDecl ? [...pathPaintDecls, segTimingDecl] : pathPaintDecls;
      pathFillKeyframeLines.push(`  ${pct}% {\n${stopDecls.join('\n')}\n  }`);
    }
  }

  const firstEasingKf =
    nodeTracks
      .flatMap((t) => t.keyframes.slice(1))
      .find((k) => k.spring !== undefined || k.easing === 'spring' || k.bezier !== undefined) ??
    nodeTracks[0]?.keyframes[1] ??
    nodeTracks[0]?.keyframes[0];
  const timingFn = formatCssTimingFunction(firstEasingKf, durationMs);
  return {
    keyframesCss:
      keyframeLines.length > 0
        ? `@keyframes ${animName} {\n${keyframeLines.join('\n')}\n}`
        : null,
    pathFillKeyframesCss:
      pathFillKeyframeLines.length > 0
        ? `@keyframes ${animName}-path-fill {\n${pathFillKeyframeLines.join('\n')}\n}`
        : null,
    timingFn,
  };
}

export interface ExportedMotionClipCss {
  readonly clipId: string;
  readonly clipKey: string;
  readonly clipName: string;
  readonly ownerNodeId: NodeId;
  readonly triggerTargetIds: readonly NodeId[];
  readonly trigger: MotionClip['trigger'];
  readonly mode: MotionClip['mode'];
  readonly hasReverse: boolean;
  readonly layerClasses: ReadonlyMap<NodeId, string>;
  readonly css: string;
}

/**
 * Generates bidirectional CSS `@keyframes` and interactive state-driven rules (Forward + Return/Reverse)
 * for an EcoMotion clip, preserving custom `reverseChannelTracks` / `reverseKeyframes` / `reversePresetBlocks`
 * or mirroring forward tracks smoothly for interactive toggle/hover/press playback.
 */
function isDescendantOrSelfOfAny(
  nodes: NodeMap,
  candidateId: NodeId,
  ancestorIds: ReadonlySet<NodeId>,
): boolean {
  let cur: NodeId | null | undefined = candidateId;
  let guard = 0;
  while (cur && guard < 32) {
    if (ancestorIds.has(cur)) return true;
    cur = nodes[cur]?.parent;
    guard += 1;
  }
  return false;
}

function sanitizeInteractiveOpacityTrack(
  tracks: readonly MotionChannelTrack[],
  restOpacity: number,
  options: { readonly isAutoMirroredReverse: boolean },
): readonly MotionChannelTrack[] {
  if (restOpacity <= 0.05) return tracks;
  return tracks.map((tr) => {
    if (tr.channel !== 'opacity' || tr.keyframes.length === 0) return tr;
    const sorted = sortChannelKeyframes(tr.keyframes);
    const firstVal = typeof sorted[0]?.value === 'number' ? sorted[0].value : restOpacity;
    const lastKf = sorted[sorted.length - 1]!;
    const lastVal = typeof lastKf.value === 'number' ? lastKf.value : restOpacity;

    // Auto-mirrored reverse of an entrance preset (pop-in / fade-in / slide-up):
    // Forward started near 0 and revealed to restOpacity, so mirrored reverse would end at 0.
    // On a self-triggered interactive control (button), keep it visible after toggle off.
    if (options.isAutoMirroredReverse && firstVal >= 0.2 && lastVal <= 0.08) {
      return {
        ...tr,
        keyframes: sorted.map((kf, idx) => {
          const v = typeof kf.value === 'number' ? kf.value : restOpacity;
          if (idx === sorted.length - 1) {
            return { ...kf, value: restOpacity };
          }
          if (v <= 0.1) {
            return { ...kf, value: Math.min(restOpacity, 0.72) };
          }
          return kf;
        }),
      };
    }

    // Forward fade-out / opacity collapse on a directly clicked/triggered control:
    // Keep the interactive control visible (>= 0.5) instead of vanishing to opacity: 0.
    if (!options.isAutoMirroredReverse && lastVal <= 0.05 && firstVal >= 0.2) {
      return {
        ...tr,
        keyframes: sorted.map((kf, idx) => {
          const v = typeof kf.value === 'number' ? kf.value : restOpacity;
          if (idx === sorted.length - 1 || v <= 0.05) {
            return { ...kf, value: Math.min(restOpacity, Math.max(0.5, restOpacity * 0.5)) };
          }
          return kf;
        }),
      };
    }

    return tr;
  });
}

export function exportMotionClipCssDetailed(
  nodes: NodeMap,
  rootId: NodeId,
  clip: MotionClip,
  options?: { readonly clipKeySuffix?: string; readonly stateDrivenInteractive?: boolean },
): ExportedMotionClipCss | null {
  const durationMs = collectClipDurationMs(clip, 'forward');
  const clipSlug = slugifyName(clip.name, 'clip');
  const clipKey = options?.clipKeySuffix ? `${clipSlug}-${options.clipKeySuffix}` : clipSlug;
  const forwardByNode = groupClipTracksByNode(nodes, clip, 'forward');
  const explicitReverseByNode = groupClipTracksByNode(nodes, clip, 'reverse');

  const allAnimatedNodeIds = new Set<NodeId>([
    ...forwardByNode.keys(),
    ...explicitReverseByNode.keys(),
  ]);
  if (allAnimatedNodeIds.size === 0) return null;

  const visibleAnimatedNodeIds = [...allAnimatedNodeIds].filter(
    (nodeId) => clip.layerBars?.[nodeId]?.hidden !== true,
  );
  if (visibleAnimatedNodeIds.length === 0) return null;

  const hasExplicitReverse = explicitReverseByNode.size > 0;
  const isInteractive = clip.trigger !== 'auto';
  const hasReverse =
    hasExplicitReverse ||
    clip.mode === 'toggle' ||
    clip.trigger === 'hover' ||
    clip.trigger === 'press';
  const reverseDurationMs = hasExplicitReverse
    ? collectClipDurationMs(clip, 'reverse')
    : durationMs;

  const iteration =
    clip.mode === 'loop' || clip.mode === 'ping-pong' ? 'infinite' : '1';
  const direction = clip.mode === 'ping-pong' ? 'alternate' : 'normal';
  const stateDriven = options?.stateDrivenInteractive === true && isInteractive;

  const ownerNode = nodes[rootId];
  const ownerIsArtboard = ownerNode?.type === 'frame' && ownerNode.isArtboard;
  let triggerTargetIds: NodeId[];
  if (clip.hitTargetNodeId && nodes[clip.hitTargetNodeId]) {
    triggerTargetIds = [clip.hitTargetNodeId];
  } else if (!ownerIsArtboard && ownerNode) {
    triggerTargetIds = [rootId];
  } else {
    triggerTargetIds = [...visibleAnimatedNodeIds];
  }
  const triggerTargetSet = new Set<NodeId>(triggerTargetIds);

  const blocks: string[] = [
    `/* EcoMotion CSS Export — Clip: ${clip.name} (${Math.round(durationMs)}ms · ${clip.trigger} · ${clip.mode}${hasReverse ? ' · forward + reverse' : ''}) */`,
  ];
  const layerClasses = new Map<NodeId, string>();

  for (const nodeId of visibleAnimatedNodeIds) {
    const bar: MotionLayerBar | undefined = clip.layerBars?.[nodeId];
    const inMs = bar !== undefined ? Math.max(0, Math.min(durationMs, bar.inMs)) : 0;
    const outMs = bar !== undefined ? Math.max(inMs, Math.min(durationMs, bar.outMs)) : durationMs;
    // Never emit `visibility: hidden` outside [inMs, outMs] for state-driven interactive controls in EcoCode,
    // otherwise buttons become hidden as soon as the click/hover/press keyframe animation completes.
    const hasTrimRange = !stateDriven && (inMs > 0 || outMs < durationMs);

    const liveNode = nodes[nodeId];
    const layerSlug = slugifyName(liveNode?.name ?? nodeId, nodeId);
    const animName = `ecomotion-${clipKey}-${layerSlug}`;
    layerClasses.set(nodeId, animName);

    const rawFwdTracks = forwardByNode.get(nodeId) ?? [];
    const rawRevTracks =
      explicitReverseByNode.get(nodeId) ??
      (hasReverse && rawFwdTracks.length > 0 ? mirrorTracksForReverse(rawFwdTracks, durationMs) : []);

    const isTriggerControl =
      stateDriven && isDescendantOrSelfOfAny(nodes, nodeId, triggerTargetSet);
    const restOpacity = liveNode?.opacity ?? 1;
    const fwdTracks =
      isTriggerControl && !hasExplicitReverse
        ? sanitizeInteractiveOpacityTrack(rawFwdTracks, restOpacity, {
            isAutoMirroredReverse: false,
          })
        : rawFwdTracks;
    const revTracks =
      isTriggerControl && !hasExplicitReverse && rawRevTracks.length > 0
        ? sanitizeInteractiveOpacityTrack(rawRevTracks, restOpacity, {
            isAutoMirroredReverse: true,
          })
        : rawRevTracks;

    const rootComment = nodeId === rootId ? ' /* root */' : '';
    const customOriginCss = isCustomAnchor(bar?.anchorPoint)
      ? `\n  transform-origin: ${formatTransformOriginPct(bar.anchorPoint)};`
      : '';
    const nodeAutoOrient = bar?.autoOrient === true;
    const nodeBlocks: string[] = [];

    const rate = resolveClipPlaybackRate(clip);
    const cssFwdDurMs = Math.max(10, Math.round(durationMs / rate));
    const cssRevDurMs = Math.max(10, Math.round(reverseDurationMs / rate));

    if (fwdTracks.length > 0) {
      const fwd = buildKeyframesCssBlock(
        animName,
        fwdTracks,
        durationMs,
        liveNode,
        inMs,
        outMs,
        hasTrimRange,
        nodeAutoOrient,
      );
      if (fwd.keyframesCss !== null) {
        nodeBlocks.push(fwd.keyframesCss);
        if (stateDriven) {
          nodeBlocks.push(
            `[data-motion-${clipKey}="forward"] .${animName},\n.${animName}[data-motion-${clipKey}="forward"] {${rootComment}${customOriginCss}\n  animation: ${animName} ${cssFwdDurMs}ms ${fwd.timingFn} ${iteration} ${direction} both;\n}`,
          );
        } else {
          nodeBlocks.push(
            `.${animName} {${rootComment}${customOriginCss}\n  animation: ${animName} ${cssFwdDurMs}ms ${fwd.timingFn} ${iteration} ${direction} both;\n}`,
          );
        }
      } else if (customOriginCss.length > 0 && fwd.pathFillKeyframesCss !== null) {
        nodeBlocks.push(`.${animName} {${rootComment}${customOriginCss}\n}`);
      }
      if (fwd.pathFillKeyframesCss !== null) {
        nodeBlocks.push(fwd.pathFillKeyframesCss);
        if (stateDriven) {
          nodeBlocks.push(
            `[data-motion-${clipKey}="forward"] .${animName} > path,\n.${animName}[data-motion-${clipKey}="forward"] > path {\n  animation: ${animName}-path-fill ${cssFwdDurMs}ms ${fwd.timingFn} ${iteration} ${direction} both;\n}`,
          );
        } else {
          nodeBlocks.push(
            `.${animName} > path {\n  animation: ${animName}-path-fill ${cssFwdDurMs}ms ${fwd.timingFn} ${iteration} ${direction} both;\n}`,
          );
        }
      }
    }

    if (hasReverse && revTracks.length > 0) {
      const revAnimName = `${animName}-reverse`;
      const rev = buildKeyframesCssBlock(
        revAnimName,
        revTracks,
        reverseDurationMs,
        liveNode,
        0,
        reverseDurationMs,
        false,
        nodeAutoOrient,
      );
      if (rev.keyframesCss !== null) {
        nodeBlocks.push(rev.keyframesCss);
        if (stateDriven) {
          nodeBlocks.push(
            `[data-motion-${clipKey}="reverse"] .${animName},\n.${animName}[data-motion-${clipKey}="reverse"] {${customOriginCss}\n  animation: ${revAnimName} ${cssRevDurMs}ms ${rev.timingFn} 1 normal both;\n}`,
          );
        } else {
          nodeBlocks.push(
            `.${revAnimName} {${customOriginCss}\n  animation: ${revAnimName} ${cssRevDurMs}ms ${rev.timingFn} 1 normal both;\n}`,
          );
        }
      }
      if (rev.pathFillKeyframesCss !== null) {
        nodeBlocks.push(rev.pathFillKeyframesCss);
        if (stateDriven) {
          nodeBlocks.push(
            `[data-motion-${clipKey}="reverse"] .${animName} > path,\n.${animName}[data-motion-${clipKey}="reverse"] > path {\n  animation: ${revAnimName}-path-fill ${cssRevDurMs}ms ${rev.timingFn} 1 normal both;\n}`,
          );
        } else {
          nodeBlocks.push(
            `.${revAnimName} > path {\n  animation: ${revAnimName}-path-fill ${cssRevDurMs}ms ${rev.timingFn} 1 normal both;\n}`,
          );
        }
      }
    }

    if (nodeBlocks.length > 0) {
      blocks.push(nodeBlocks.join('\n\n'));
    }
  }

  return {
    clipId: clip.id,
    clipKey,
    clipName: clip.name,
    ownerNodeId: rootId,
    triggerTargetIds,
    trigger: clip.trigger,
    mode: clip.mode,
    hasReverse,
    layerClasses,
    css: blocks.join('\n\n') + '\n',
  };
}

/**
 * Generates clean, production-ready CSS `@keyframes` and helper classes from an EcoMotion clip.
 * Supports non-destructive `channelTracks` + `presetBlocks` (forward + reverse) and gracefully falls back to snapshot keyframes.
 */
export function exportMotionToCssKeyframes(
  nodes: NodeMap,
  rootId: NodeId,
  clip: MotionClip,
): string {
  const detailed = exportMotionClipCssDetailed(nodes, rootId, clip, {
    stateDrivenInteractive: false,
  });
  if (detailed === null) {
    return `/* EcoMotion "${clip.name}" — no animated channels yet */\n`;
  }
  return detailed.css;
}

/** Converts a hex color + opacity (0..1) into valid CSS `rgba(r, g, b, a)` so shadow alpha is preserved. */
export function colorWithAlphaCss(color: string, opacity: number): string {
  const alpha = Math.max(0, Math.min(1, Math.round(opacity * 1000) / 1000));
  const trimmed = color.trim();
  if (trimmed.startsWith('#')) {
    const clean = trimmed.slice(1);
    if (clean.length === 6) {
      const r = parseInt(clean.slice(0, 2), 16);
      const g = parseInt(clean.slice(2, 4), 16);
      const b = parseInt(clean.slice(4, 6), 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
      }
    } else if (clean.length === 3) {
      const r = parseInt(clean[0]! + clean[0]!, 16);
      const g = parseInt(clean[1]! + clean[1]!, 16);
      const b = parseInt(clean[2]! + clean[2]!, 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
      }
    }
  }
  return trimmed;
}

// ------------------------------------------------------------------ Lottie v5.7 JSON Export

function hexToLottieRgba(hex: string): readonly [number, number, number, number] {
  const parsed = parseColorToRgba255(hex);
  if (parsed !== null) {
    return [
      Math.round((parsed[0] / 255) * 1000) / 1000,
      Math.round((parsed[1] / 255) * 1000) / 1000,
      Math.round((parsed[2] / 255) * 1000) / 1000,
      Math.round(parsed[3] * 1000) / 1000,
    ];
  }
  return [0.486, 0.361, 1, 1];
}

function lottieBezierTangents(kf: MotionChannelKeyframe | undefined): {
  readonly o: { readonly x: readonly number[]; readonly y: readonly number[] };
  readonly i: { readonly x: readonly number[]; readonly y: readonly number[] };
} {
  const [x1, y1, x2, y2] =
    kf?.bezier !== undefined
      ? kf.bezier
      : defaultBezierForEasing(kf?.easing ?? 'ease-out');
  const cx1 = Math.max(0, Math.min(1, finiteNum(x1, 0.16)));
  const cx2 = Math.max(0, Math.min(1, finiteNum(x2, 0.3)));
  return {
    o: { x: [cx1], y: [finiteNum(y1, 1)] },
    i: { x: [cx2], y: [finiteNum(y2, 1)] },
  };
}

export interface LottieMarkerJson {
  readonly tm: number;
  readonly cm: string;
  readonly dr: number;
}

export interface LottieAnimationJson {
  readonly v: string;
  readonly fr: number;
  readonly ip: number;
  readonly op: number;
  readonly w: number;
  readonly h: number;
  readonly nm: string;
  readonly ddd: 0;
  readonly assets: readonly [];
  readonly layers: readonly Record<string, unknown>[];
  readonly markers?: readonly LottieMarkerJson[];
}

/**
 * Exports an EcoMotion clip to a valid **Lottie v5.7 JSON** animation document
 * with animated shape layers (`rc`/`el`/`sh`), text layers (`ty: 5`), keyframed
 * Position / Scale / Rotation / Opacity / Fill / Stroke / Corner Radius / Path Morph,
 * Trim Paths (`ty: 'tm'`), Hold keyframes (`h: 1`), markers, and Bézier curves.
 */
export function exportMotionToLottieJson(
  nodes: NodeMap,
  rootId: NodeId,
  clip: MotionClip,
  options: { readonly fps?: number } = {},
): LottieAnimationJson {
  const fps = Math.max(12, Math.min(120, Math.round(finiteNum(options.fps ?? 60, 60))));
  const rate = resolveClipPlaybackRate(clip);
  const durationMs = collectClipDurationMs(clip);
  const totalFrames = Math.max(1, Math.round((durationMs / 1000 / rate) * fps));
  const rootNode = nodes[rootId];
  const compW = Math.max(1, Math.round(finiteNum(rootNode?.size.width ?? 400, 400)));
  const compH = Math.max(1, Math.round(finiteNum(rootNode?.size.height ?? 300, 300)));
  const tracks = resolveExportChannelTracks(nodes, clip);

  // Collect layers inside rootId (either keyed layers or all visible direct/nested shapes).
  const layerIds = new Set<NodeId>();
  for (const tr of tracks) {
    if (tr.muted !== true && nodes[tr.nodeId] !== undefined) layerIds.add(tr.nodeId);
  }
  if (layerIds.size === 0 && rootNode !== undefined) {
    for (const cid of rootNode.children) {
      if (nodes[cid] !== undefined) layerIds.add(cid);
    }
    if (layerIds.size === 0) layerIds.add(rootId);
  }

  const msToFrame = (ms: number) => round2((finiteNum(ms) / 1000 / rate) * fps);
  const layers: Record<string, unknown>[] = [];
  let ind = 1;

  for (const nodeId of layerIds) {
    const bar: MotionLayerBar | undefined = clip.layerBars?.[nodeId];
    if (bar?.hidden === true) continue;
    const node: SceneNode | undefined = nodes[nodeId];
    if (node === undefined) continue;
    const layerIp = bar !== undefined ? msToFrame(Math.max(0, bar.inMs)) : 0;
    const layerOp =
      bar !== undefined ? msToFrame(Math.max(bar.inMs, Math.min(durationMs, bar.outMs))) : totalFrames;
    const nodeTracks = tracks.filter((t) => t.nodeId === nodeId && t.muted !== true);
    const xTr = nodeTracks.find((t) => t.channel === 'x');
    const yTr = nodeTracks.find((t) => t.channel === 'y');
    const rotTr = nodeTracks.find((t) => t.channel === 'rotation');
    const opTr = nodeTracks.find((t) => t.channel === 'opacity');
    const fillTr = nodeTracks.find((t) => t.channel === 'fill');
    const strokeTr = nodeTracks.find((t) => t.channel === 'stroke');
    const strokeWidthTr = nodeTracks.find((t) => t.channel === 'strokeWidth');
    const radTr = nodeTracks.find((t) => t.channel === 'cornerRadius');
    const pathTr = nodeTracks.find((t) => t.channel === 'path');
    const letterSpacingTr = nodeTracks.find((t) => t.channel === 'letterSpacing');
    const textRevealTr = nodeTracks.find((t) => t.channel === 'textReveal');
    const wTr = nodeTracks.find((t) => t.channel === 'width');
    const hTr = nodeTracks.find((t) => t.channel === 'height');

    const w = Math.max(1, finiteNum(node.size.width, 1));
    const h = Math.max(1, finiteNum(node.size.height, 1));
    const posX = finiteNum(node.position.x);
    const posY = finiteNum(node.position.y);
    const customAnchor = isCustomAnchor(bar?.anchorPoint) ? bar.anchorPoint : null;
    const anchorOffX = customAnchor ? round2(customAnchor.x * w - w / 2) : 0;
    const anchorOffY = customAnchor ? round2(customAnchor.y * h - h / 2) : 0;
    const aoFlag = bar?.autoOrient === true ? 1 : 0;
    const trimStartTr = nodeTracks.find((t) => t.channel === 'trimStart');
    const trimEndTr = nodeTracks.find((t) => t.channel === 'trimEnd');
    const trimOffsetTr = nodeTracks.find((t) => t.channel === 'trimOffset');

    // Position keyframes (Lottie shape geometry is centered around [0,0], so shift anchor & position together for custom pivots).
    let posProp: Record<string, unknown>;
    if (xTr !== undefined || yTr !== undefined) {
      const stopSet = new Set<number>([0]);
      xTr?.keyframes.forEach((k) => stopSet.add(k.timeMs));
      yTr?.keyframes.forEach((k) => stopSet.add(k.timeMs));
      const stops = [...stopSet].sort((a, b) => a - b);
      const kList = stops.map((ms, idx) => {
        const sx = xTr !== undefined ? sampleChannelTrackAtTime(xTr, ms) : posX;
        const sy = yTr !== undefined ? sampleChannelTrackAtTime(yTr, ms) : posY;
        const cx = (typeof sx === 'number' && Number.isFinite(sx) ? sx : posX) + w / 2 + anchorOffX;
        const cy = (typeof sy === 'number' && Number.isFinite(sy) ? sy : posY) + h / 2 + anchorOffY;
        const nextMs = stops[idx + 1];
        const nextKf =
          nextMs !== undefined
            ? xTr?.keyframes.find((k) => k.timeMs === nextMs) ??
              yTr?.keyframes.find((k) => k.timeMs === nextMs)
            : undefined;
        const isHold =
          idx < stops.length - 1 &&
          (xTr?.keyframes.some((k) => Math.abs(k.timeMs - ms) <= 2 && k.hold === true) ||
            yTr?.keyframes.some((k) => Math.abs(k.timeMs - ms) <= 2 && k.hold === true));
        let spatialTangents: Record<string, unknown> = {};
        if (!isHold && idx < stops.length - 1 && nextMs !== undefined && trackHasSpatialHandles(xTr, yTr)) {
          const curSp = getSpatialTangentsAtTime(xTr, yTr, ms);
          const nxtSp = getSpatialTangentsAtTime(xTr, yTr, nextMs);
          spatialTangents = {
            to: [round2(curSp.spatialOut?.x ?? 0), round2(curSp.spatialOut?.y ?? 0), 0],
            ti: [round2(nxtSp.spatialIn?.x ?? 0), round2(nxtSp.spatialIn?.y ?? 0), 0],
          };
        }
        return {
          t: msToFrame(ms),
          s: [round2(cx), round2(cy), 0],
          ...(idx < stops.length - 1
            ? isHold
              ? { h: 1 }
              : { ...lottieBezierTangents(nextKf), ...spatialTangents }
            : {}),
        };
      });
      posProp = { a: 1, k: kList };
    } else {
      posProp = { a: 0, k: [round2(posX + w / 2 + anchorOffX), round2(posY + h / 2 + anchorOffY), 0] };
    }

    // Rotation keyframes (degrees).
    let rotProp: Record<string, unknown>;
    if (rotTr !== undefined && rotTr.keyframes.length >= 2) {
      const sorted = sortChannelKeyframes(rotTr.keyframes);
      rotProp = {
        a: 1,
        k: sorted.map((kf, idx) => ({
          t: msToFrame(kf.timeMs),
          s: [round2(((typeof kf.value === 'number' ? finiteNum(kf.value) : 0) * 180) / Math.PI)],
          ...(idx < sorted.length - 1 ? (kf.hold === true ? { h: 1 } : lottieBezierTangents(sorted[idx + 1])) : {}),
        })),
      };
    } else {
      rotProp = { a: 0, k: round2((finiteNum(node.rotation) * 180) / Math.PI) };
    }

    // Opacity keyframes (0..100).
    let opProp: Record<string, unknown>;
    if (opTr !== undefined && opTr.keyframes.length >= 2) {
      const sorted = sortChannelKeyframes(opTr.keyframes);
      opProp = {
        a: 1,
        k: sorted.map((kf, idx) => ({
          t: msToFrame(kf.timeMs),
          s: [Math.max(0, Math.min(100, Math.round((typeof kf.value === 'number' ? finiteNum(kf.value, 1) : 1) * 100)))],
          ...(idx < sorted.length - 1 ? (kf.hold === true ? { h: 1 } : lottieBezierTangents(sorted[idx + 1])) : {}),
        })),
      };
    } else {
      opProp = { a: 0, k: Math.max(0, Math.min(100, Math.round(finiteNum(node.opacity, 1) * 100))) };
    }

    // Scale keyframes (percentage relative to resting width/height).
    let scaleProp: Record<string, unknown>;
    if (
      (wTr !== undefined && wTr.keyframes.length >= 2) ||
      (hTr !== undefined && hTr.keyframes.length >= 2)
    ) {
      const stopSet = new Set<number>([0]);
      wTr?.keyframes.forEach((k) => stopSet.add(k.timeMs));
      hTr?.keyframes.forEach((k) => stopSet.add(k.timeMs));
      const stops = [...stopSet].sort((a, b) => a - b);
      const kList = stops.map((ms, idx) => {
        const sw = wTr !== undefined ? sampleChannelTrackAtTime(wTr, ms) : w;
        const sh = hTr !== undefined ? sampleChannelTrackAtTime(hTr, ms) : h;
        const sx = round2(((typeof sw === 'number' && Number.isFinite(sw) ? sw : w) / w) * 100);
        const sy = round2(((typeof sh === 'number' && Number.isFinite(sh) ? sh : h) / h) * 100);
        const nextMs = stops[idx + 1];
        const nextKf =
          nextMs !== undefined
            ? wTr?.keyframes.find((k) => k.timeMs === nextMs) ??
              hTr?.keyframes.find((k) => k.timeMs === nextMs)
            : undefined;
        const isScaleHold =
          idx < stops.length - 1 &&
          (wTr?.keyframes.some((k) => Math.abs(k.timeMs - ms) <= 2 && k.hold === true) ||
            hTr?.keyframes.some((k) => Math.abs(k.timeMs - ms) <= 2 && k.hold === true));
        return {
          t: msToFrame(ms),
          s: [sx, sy, 100],
          ...(idx < stops.length - 1
            ? isScaleHold
              ? { h: 1 }
              : lottieBezierTangents(nextKf)
            : {}),
        };
      });
      scaleProp = { a: 1, k: kList };
    } else {
      scaleProp = { a: 0, k: [100, 100, 100] };
    }

    const ksBase = {
      o: opProp,
      r: rotProp,
      p: posProp,
      a: { a: 0, k: [anchorOffX, anchorOffY, 0] },
      s: scaleProp,
    };

    // Text layer (`ty: 5`) with native Lottie `t.d.k` document keyframes for color / tracking / textReveal.
    if (node.type === 'text') {
      const textNode = node as TextNode;
      const justification = textNode.textAlign === 'right' ? 1 : textNode.textAlign === 'center' ? 2 : 0;
      const fontSize = Math.max(1, round2(finiteNum(textNode.fontSize, 16)));
      const lineHeight = round2(Math.max(1, fontSize * finiteNum(textNode.lineHeight, 1.2)));
      const buildTextDoc = (ms: number) => {
        const rawColor = fillTr !== undefined ? sampleChannelTrackAtTime(fillTr, ms) : textNode.color;
        const rgba = hexToLottieRgba(resolveColorValueString(rawColor, textNode.color || '#000000'));
        const rawLs = letterSpacingTr !== undefined ? sampleChannelTrackAtTime(letterSpacingTr, ms) : textNode.letterSpacing;
        const lsPx = typeof rawLs === 'number' && Number.isFinite(rawLs) ? rawLs : finiteNum(textNode.letterSpacing, 0);
        const tracking = Math.round((lsPx / fontSize) * 1000);
        let displayedText = textNode.text;
        if (textRevealTr !== undefined) {
          const rv = sampleChannelTrackAtTime(textRevealTr, ms);
          if (typeof rv === 'number' && Number.isFinite(rv)) {
            const pct = Math.max(0, Math.min(100, rv));
            const chars = Array.from(textNode.text);
            displayedText = pct >= 99.9 ? textNode.text : chars.slice(0, Math.round((chars.length * pct) / 100)).join('');
          }
        }
        return {
          s: fontSize,
          f: textNode.fontFamily || 'Inter',
          t: displayedText,
          j: justification,
          tr: tracking,
          lh: lineHeight,
          ls: 0,
          fc: [rgba[0], rgba[1], rgba[2]],
        };
      };

      const docStopSet = new Set<number>([0]);
      if (textRevealTr !== undefined && textRevealTr.keyframes.length >= 2) {
        const sortedRv = sortChannelKeyframes(textRevealTr.keyframes);
        const rvStart = sortedRv[0]!.timeMs;
        const rvEnd = sortedRv[sortedRv.length - 1]!.timeMs;
        const charCount = Math.max(1, Array.from(textNode.text).length);
        const steps = Math.min(charCount, 24);
        for (let i = 0; i <= steps; i++) {
          docStopSet.add(round2(rvStart + ((rvEnd - rvStart) * i) / steps));
        }
      }
      letterSpacingTr?.keyframes.forEach((k) => docStopSet.add(k.timeMs));
      fillTr?.keyframes.forEach((k) => docStopSet.add(k.timeMs));
      const docStops = [...docStopSet].sort((a, b) => a - b);

      layers.push({
        ddd: 0,
        ind: ind++,
        ty: 5,
        nm: node.name,
        sr: 1,
        ks: ksBase,
        ao: aoFlag,
        t: {
          d: {
            k: docStops.map((ms) => ({
              t: msToFrame(ms),
              s: buildTextDoc(ms),
            })),
          },
          p: {},
          m: { g: 1, a: { a: 0, k: [0, 0] } },
          a: [],
        },
        ip: layerIp,
        op: Math.max(layerIp + 1, layerOp),
        st: 0,
        bm: 0,
      });
      continue;
    }

    // Fill color (animated or static; gradients export using their primary stop color in Lottie v5.7).
    const baseFillHex = extractChannelValue(node, 'fill');
    const hasFillPaint = node.fills.length > 0 || fillTr !== undefined;
    let fillColorProp: Record<string, unknown>;
    if (fillTr !== undefined && fillTr.keyframes.length >= 2) {
      const sorted = sortChannelKeyframes(fillTr.keyframes);
      fillColorProp = {
        a: 1,
        k: sorted.map((kf, idx) => ({
          t: msToFrame(kf.timeMs),
          s: hexToLottieRgba(resolveColorValueString(kf.value)),
          ...(idx < sorted.length - 1 ? (kf.hold === true ? { h: 1 } : lottieBezierTangents(sorted[idx + 1])) : {}),
        })),
      };
    } else {
      fillColorProp = {
        a: 0,
        k: hexToLottieRgba(resolveColorValueString(baseFillHex)),
      };
    }

    const baseFillOpacityPct = hasFillPaint
      ? Math.max(0, Math.min(100, Math.round(finiteNum(node.fills[0]?.opacity ?? 1, 1) * 100)))
      : 0;

    // Shape primitives (`sh` for PathNode with optional morph keyframes, `el` for ellipse, `rc` for rect/frame).
    const shapeItems: Record<string, unknown>[] = [];
    if (node.type === 'path') {
      const cx = w / 2;
      const cy = h / 2;
      const baseContours = node.contours.length > 0 ? node.contours : [{ points: node.points, closed: node.closed }];
      const sortedPathKfs = pathTr !== undefined ? sortChannelKeyframes(pathTr.keyframes) : [];
      const contourCount = baseContours.length;
      for (let ci = 0; ci < contourCount; ci++) {
        const baseContour = baseContours[ci]!;
        const canMorph =
          sortedPathKfs.length >= 2 &&
          sortedPathKfs.every((kf) => {
            if (!isPathContoursVal(kf.value)) return false;
            const c = kf.value[ci];
            return c !== undefined && c.points.length === baseContour.points.length && c.points.length > 0;
          });
        const ksShape: Record<string, unknown> = canMorph
          ? {
              a: 1,
              k: sortedPathKfs.map((kf, idx) => {
                const c = (kf.value as readonly PathContour[])[ci]!;
                return {
                  t: msToFrame(kf.timeMs),
                  s: [lottieShapeFromContour(c, cx, cy)],
                  ...(idx < sortedPathKfs.length - 1
                    ? kf.hold === true
                      ? { h: 1 }
                      : lottieBezierTangents(sortedPathKfs[idx + 1])
                    : {}),
                };
              }),
            }
          : {
              a: 0,
              k: lottieShapeFromContour(baseContour, cx, cy),
            };
        shapeItems.push({
          ty: 'sh',
          nm: contourCount > 1 ? `Path ${ci + 1}` : 'Path',
          ks: ksShape,
        });
      }
    } else if (node.type === 'ellipse') {
      shapeItems.push({
        ty: 'el',
        nm: 'Ellipse',
        p: { a: 0, k: [0, 0] },
        s: { a: 0, k: [w, h] },
      });
    } else {
      let radiusProp: Record<string, unknown>;
      if (radTr !== undefined && radTr.keyframes.length >= 2) {
        const sorted = sortChannelKeyframes(radTr.keyframes);
        radiusProp = {
          a: 1,
          k: sorted.map((kf, idx) => ({
            t: msToFrame(kf.timeMs),
            s: [Math.max(0, round2(typeof kf.value === 'number' ? finiteNum(kf.value) : 0))],
            ...(idx < sorted.length - 1 ? (kf.hold === true ? { h: 1 } : lottieBezierTangents(sorted[idx + 1])) : {}),
          })),
        };
      } else {
        radiusProp = { a: 0, k: Math.max(0, round2(finiteNum(node.cornerRadius))) };
      }
      shapeItems.push({
        ty: 'rc',
        nm: 'Rectangle',
        p: { a: 0, k: [0, 0] },
        s: { a: 0, k: [w, h] },
        r: radiusProp,
      });
    }

    // Native Lottie Trim Paths modifier (`ty: 'tm'`) for PathNode before stroke.
    if (
      node.type === 'path' &&
      (trimStartTr !== undefined ||
        trimEndTr !== undefined ||
        trimOffsetTr !== undefined ||
        node.trimStart !== undefined ||
        node.trimEnd !== undefined ||
        node.trimOffset !== undefined)
    ) {
      const buildScalarProp = (
        tr: MotionChannelTrack | undefined,
        fallback: number,
        minVal?: number,
        maxVal?: number,
      ): Record<string, unknown> => {
        const clamp = (v: number) => {
          let n = finiteNum(v, fallback);
          if (minVal !== undefined) n = Math.max(minVal, n);
          if (maxVal !== undefined) n = Math.min(maxVal, n);
          return round2(n);
        };
        if (tr !== undefined && tr.keyframes.length >= 2) {
          const sorted = sortChannelKeyframes(tr.keyframes);
          return {
            a: 1,
            k: sorted.map((kf, idx) => ({
              t: msToFrame(kf.timeMs),
              s: [clamp(typeof kf.value === 'number' ? kf.value : fallback)],
              ...(idx < sorted.length - 1 ? (kf.hold === true ? { h: 1 } : lottieBezierTangents(sorted[idx + 1])) : {}),
            })),
          };
        }
        return { a: 0, k: clamp(fallback) };
      };
      shapeItems.push({
        ty: 'tm',
        nm: 'Trim Paths',
        s: buildScalarProp(trimStartTr, node.trimStart ?? 0, 0, 100),
        e: buildScalarProp(trimEndTr, node.trimEnd ?? 100, 0, 100),
        o: buildScalarProp(trimOffsetTr, node.trimOffset ?? 0),
        m: 1,
      });
    }

    // Stroke item (`st`) when stroke exists or is animated.
    const baseStroke = node.strokes[0];
    const hasStroke =
      strokeTr !== undefined ||
      strokeWidthTr !== undefined ||
      (baseStroke !== undefined && finiteNum(baseStroke.width, 0) > 0);
    if (hasStroke) {
      let strokeColorProp: Record<string, unknown>;
      if (strokeTr !== undefined && strokeTr.keyframes.length >= 2) {
        const sorted = sortChannelKeyframes(strokeTr.keyframes);
        strokeColorProp = {
          a: 1,
          k: sorted.map((kf, idx) => ({
            t: msToFrame(kf.timeMs),
            s: hexToLottieRgba(resolveColorValueString(kf.value, baseStroke?.color ?? '#FFFFFF')),
            ...(idx < sorted.length - 1 ? (kf.hold === true ? { h: 1 } : lottieBezierTangents(sorted[idx + 1])) : {}),
          })),
        };
      } else {
        strokeColorProp = {
          a: 0,
          k: hexToLottieRgba(resolveColorValueString(baseStroke?.color ?? '#FFFFFF', '#FFFFFF')),
        };
      }
      let strokeWidthProp: Record<string, unknown>;
      if (strokeWidthTr !== undefined && strokeWidthTr.keyframes.length >= 2) {
        const sorted = sortChannelKeyframes(strokeWidthTr.keyframes);
        strokeWidthProp = {
          a: 1,
          k: sorted.map((kf, idx) => ({
            t: msToFrame(kf.timeMs),
            s: [Math.max(0, round2(typeof kf.value === 'number' ? finiteNum(kf.value) : 0))],
            ...(idx < sorted.length - 1 ? (kf.hold === true ? { h: 1 } : lottieBezierTangents(sorted[idx + 1])) : {}),
          })),
        };
      } else {
        strokeWidthProp = { a: 0, k: Math.max(0, round2(finiteNum(baseStroke?.width ?? 1, 1))) };
      }
      shapeItems.push({
        ty: 'st',
        nm: 'Stroke',
        c: strokeColorProp,
        o: { a: 0, k: 100 },
        w: strokeWidthProp,
        lc: 2,
        lj: 2,
        ml: 4,
      });
    }

    shapeItems.push(
      {
        ty: 'fl',
        nm: 'Fill',
        c: fillColorProp,
        o: { a: 0, k: baseFillOpacityPct },
        r: 1,
      },
      {
        ty: 'tr',
        p: { a: 0, k: [0, 0] },
        a: { a: 0, k: [0, 0] },
        s: { a: 0, k: [100, 100] },
        r: { a: 0, k: 0 },
        o: { a: 0, k: 100 },
      },
    );

    layers.push({
      ddd: 0,
      ind: ind++,
      ty: 4,
      nm: node.name,
      sr: 1,
      ks: ksBase,
      ao: aoFlag,
      shapes: [
        {
          ty: 'gr',
          nm: node.name,
          it: shapeItems,
        },
      ],
      ip: layerIp,
      op: Math.max(layerIp + 1, layerOp),
      st: 0,
      bm: 0,
    });
  }

  const markers =
    clip.markers !== undefined && clip.markers.length > 0
      ? clip.markers.map((m) => ({
          tm: msToFrame(m.timeMs),
          cm: m.label,
          dr: 0,
        }))
      : undefined;

  return {
    v: '5.7.4',
    fr: fps,
    ip: 0,
    op: totalFrames,
    w: compW,
    h: compH,
    nm: clip.name,
    ddd: 0,
    assets: [],
    layers,
    ...(markers !== undefined ? { markers } : {}),
  };
}

// ------------------------------------------------------------------ Zero-Dependency GIF89a Encoder

/**
 * Pure-TypeScript GIF89a animated GIF encoder (6×6×6 RGB cube + 40-step grayscale 256-color
 * global palette + variable-width LZW compression + Netscape 2.0 infinite loop).
 * Works completely offline in both browser and Node unit tests with zero external packages.
 */
export function encodeGif89a(
  frames: readonly Uint8ClampedArray[],
  width: number,
  height: number,
  delayCentiseconds = 4,
): Uint8Array {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const delay = Math.max(2, Math.min(65535, Math.round(delayCentiseconds)));

  // Build deterministic 256-entry palette: 216 RGB 6×6×6 cube + 40 grayscale ramps.
  const palette = new Uint8Array(256 * 3);
  let pIdx = 0;
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) {
        palette[pIdx++] = Math.round((r * 255) / 5);
        palette[pIdx++] = Math.round((g * 255) / 5);
        palette[pIdx++] = Math.round((b * 255) / 5);
      }
    }
  }
  for (let i = 0; i < 40; i++) {
    const v = Math.round((i * 255) / 39);
    palette[pIdx++] = v;
    palette[pIdx++] = v;
    palette[pIdx++] = v;
  }

  const quantizePixel = (r: number, g: number, b: number): number => {
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    if (maxC - minC <= 6) {
      return 216 + Math.min(39, Math.round((r * 39) / 255));
    }
    const rq = Math.min(5, Math.round((r * 5) / 255));
    const gq = Math.min(5, Math.round((g * 5) / 255));
    const bq = Math.min(5, Math.round((b * 5) / 255));
    return rq * 36 + gq * 6 + bq;
  };

  const out: number[] = [];
  const pushStr = (s: string) => {
    for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
  };
  const pushU16 = (v: number) => {
    out.push(v & 0xff, (v >> 8) & 0xff);
  };

  // Header + Logical Screen Descriptor (Global Color Table = 256 colors -> 0xF7)
  pushStr('GIF89a');
  pushU16(w);
  pushU16(h);
  out.push(0xf7, 0x00, 0x00);
  for (let i = 0; i < palette.length; i++) out.push(palette[i]!);

  // NETSCAPE2.0 Infinite Loop Application Extension
  out.push(0x21, 0xff, 0x0b);
  pushStr('NETSCAPE2.0');
  out.push(0x03, 0x01, 0x00, 0x00, 0x00);

  // LZW encoder for one indexed frame (minCodeSize = 8)
  const writeLzwFrame = (indices: Uint8Array) => {
    const minCodeSize = 8;
    const clearCode = 1 << minCodeSize; // 256
    const eoiCode = clearCode + 1; // 257
    out.push(minCodeSize);

    const subBlock: number[] = [];
    let bitBuf = 0;
    let bitCount = 0;

    const flushSubBlock = () => {
      if (subBlock.length === 0) return;
      out.push(subBlock.length);
      for (let i = 0; i < subBlock.length; i++) out.push(subBlock[i]!);
      subBlock.length = 0;
    };

    const emitCode = (code: number, size: number) => {
      bitBuf |= code << bitCount;
      bitCount += size;
      while (bitCount >= 8) {
        subBlock.push(bitBuf & 0xff);
        if (subBlock.length === 255) flushSubBlock();
        bitBuf >>= 8;
        bitCount -= 8;
      }
    };

    let codeSize = minCodeSize + 1;
    let nextCode = eoiCode + 1;
    const dict = new Map<number, number>();
    emitCode(clearCode, codeSize);

    if (indices.length > 0) {
      let prefix = indices[0]!;
      for (let i = 1; i < indices.length; i++) {
        const k = indices[i]!;
        const key = (prefix << 8) | k;
        const found = dict.get(key);
        if (found !== undefined) {
          prefix = found;
        } else {
          emitCode(prefix, codeSize);
          if (nextCode < 4096) {
            dict.set(key, nextCode++);
            if (nextCode > 1 << codeSize && codeSize < 12) {
              codeSize++;
            }
          } else {
            emitCode(clearCode, codeSize);
            dict.clear();
            codeSize = minCodeSize + 1;
            nextCode = eoiCode + 1;
          }
          prefix = k;
        }
      }
      emitCode(prefix, codeSize);
    }

    emitCode(eoiCode, codeSize);
    if (bitCount > 0) {
      subBlock.push(bitBuf & 0xff);
    }
    flushSubBlock();
    out.push(0x00); // Block terminator
  };

  for (const rgba of frames) {
    // Graphic Control Extension
    out.push(0x21, 0xf9, 0x04, 0x04);
    pushU16(delay);
    out.push(0x00, 0x00);

    // Image Descriptor
    out.push(0x2c);
    pushU16(0);
    pushU16(0);
    pushU16(w);
    pushU16(h);
    out.push(0x00);

    const indexed = new Uint8Array(w * h);
    for (let i = 0, px = 0; px < indexed.length; i += 4, px++) {
      indexed[px] = quantizePixel(rgba[i] ?? 0, rgba[i + 1] ?? 0, rgba[i + 2] ?? 0);
    }
    writeLzwFrame(indexed);
  }

  out.push(0x3b); // GIF Trailer
  return new Uint8Array(out);
}

// ------------------------------------------------------------------ Production Motion (React) & GSAP Exporters

function toPascalIdent(raw: string, fallback: string): string {
  const parts = raw
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return fallback;
  const joined = parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');
  return /^[0-9]/.test(joined) ? `${fallback}${joined}` : joined;
}

function round3(n: number): number {
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0;
}

function collectExportNodeTracks(
  nodes: NodeMap,
  clip: MotionClip,
  track: 'forward' | 'reverse' = 'forward',
): Map<NodeId, MotionChannelTrack[]> {
  const byNode = groupClipTracksByNode(nodes, clip, track);
  const filtered = new Map<NodeId, MotionChannelTrack[]>();
  for (const [nodeId, list] of byNode.entries()) {
    if (clip.layerBars?.[nodeId]?.hidden === true) continue;
    filtered.set(nodeId, list);
  }
  return filtered;
}

function resolvePrimaryTransition(
  nodeTracks: readonly MotionChannelTrack[],
): {
  readonly isSpring: boolean;
  readonly spring: { readonly stiffness: number; readonly damping: number; readonly mass: number };
  readonly bezier: readonly [number, number, number, number];
} {
  const targetKf =
    nodeTracks
      .flatMap((t) => t.keyframes.slice(1))
      .find((k) => k.spring !== undefined || k.easing === 'spring' || k.bezier !== undefined) ??
    nodeTracks[0]?.keyframes[1] ??
    nodeTracks[0]?.keyframes[0];
  if (targetKf !== undefined && (targetKf.spring !== undefined || targetKf.easing === 'spring')) {
    return {
      isSpring: true,
      spring: targetKf.spring ?? DEFAULT_SPRING,
      bezier: [0.33, 0, 0.67, 1],
    };
  }
  const bezier =
    targetKf?.bezier !== undefined
      ? targetKf.bezier
      : defaultBezierForEasing(targetKf?.easing ?? 'ease-in-out');
  return {
    isSpring: false,
    spring: DEFAULT_SPRING,
    bezier,
  };
}

function buildFramerSampledState(
  liveNode: SceneNode | undefined,
  nodeTracks: readonly MotionChannelTrack[],
  stops: readonly number[],
  x0: number,
  y0: number,
  autoOrient = false,
): {
  readonly initialObj: Record<string, unknown>;
  readonly animateObj: Record<string, unknown>;
  readonly pathInitial: Record<string, unknown>;
  readonly pathAnimate: Record<string, unknown>;
  readonly hasPathProps: boolean;
} {
  const xTrack = nodeTracks.find((t) => t.channel === 'x');
  const yTrack = nodeTracks.find((t) => t.channel === 'y');
  const rotTrack = nodeTracks.find((t) => t.channel === 'rotation');
  const opTrack = nodeTracks.find((t) => t.channel === 'opacity');
  const wTrack = nodeTracks.find((t) => t.channel === 'width');
  const hTrack = nodeTracks.find((t) => t.channel === 'height');
  const radTrack = nodeTracks.find((t) => t.channel === 'cornerRadius');
  const fillTrack = nodeTracks.find((t) => t.channel === 'fill');
  const strokeTrack = nodeTracks.find((t) => t.channel === 'stroke');
  const strokeWidthTrack = nodeTracks.find((t) => t.channel === 'strokeWidth');
  const shadowTrack = nodeTracks.find((t) => t.channel === 'shadow');
  const layerBlurTrack = nodeTracks.find((t) => t.channel === 'layerBlur');
  const bgBlurTrack = nodeTracks.find((t) => t.channel === 'backgroundBlur');
  const letterSpacingTrack = nodeTracks.find((t) => t.channel === 'letterSpacing');
  const textRevealTrack = nodeTracks.find((t) => t.channel === 'textReveal');
  const pathTrack = nodeTracks.find((t) => t.channel === 'path');
  const trimStartTrack = nodeTracks.find((t) => t.channel === 'trimStart');
  const trimEndTrack = nodeTracks.find((t) => t.channel === 'trimEnd');
  const trimOffsetTrack = nodeTracks.find((t) => t.channel === 'trimOffset');

  const isOutsideStroke =
    liveNode !== undefined &&
    liveNode.type !== 'path' &&
    liveNode.type !== 'text' &&
    liveNode.strokes[0]?.align === 'outside';
  const isRtl = isNodeRtlText(liveNode);

  const initialObj: Record<string, unknown> = {};
  const animateObj: Record<string, unknown> = {};
  const pathInitial: Record<string, unknown> = {};
  const pathAnimate: Record<string, unknown> = {};

  const assignValues = (
    targetInit: Record<string, unknown>,
    targetAnim: Record<string, unknown>,
    key: string,
    vals: readonly unknown[] | null,
  ) => {
    if (vals === null || vals.length === 0) return;
    targetInit[key] = vals[0];
    targetAnim[key] = vals.length <= 2 ? vals[vals.length - 1] : vals;
  };

  const sampleScalar = (
    tr: MotionChannelTrack | undefined,
    transform: (v: number) => number,
  ): number[] | null => {
    if (tr === undefined) return null;
    return stops.map((ms) => {
      const s = sampleChannelTrackAtTime(tr, ms);
      return typeof s === 'number' && Number.isFinite(s) ? round3(transform(s)) : 0;
    });
  };

  const hasSpatial = trackHasSpatialHandles(xTrack, yTrack);
  if (xTrack !== undefined || yTrack !== undefined) {
    if (hasSpatial || autoOrient) {
      const sampledPts = stops.map((ms) =>
        sampleMotionPositionAndOrient(xTrack, yTrack, x0, y0, ms, autoOrient),
      );
      if (xTrack !== undefined) {
        assignValues(initialObj, animateObj, 'x', sampledPts.map((p) => round3(p.x - x0)));
      }
      if (yTrack !== undefined) {
        assignValues(initialObj, animateObj, 'y', sampledPts.map((p) => round3(p.y - y0)));
      }
      if (autoOrient) {
        const rotVals = stops.map((ms, idx) => {
          const baseR = rotTrack !== undefined ? sampleChannelTrackAtTime(rotTrack, ms) : (liveNode?.rotation ?? 0);
          const r = typeof baseR === 'number' && Number.isFinite(baseR) ? baseR : 0;
          return round3(((r + sampledPts[idx]!.orientRad) * 180) / Math.PI);
        });
        assignValues(initialObj, animateObj, 'rotate', rotVals);
      } else {
        assignValues(initialObj, animateObj, 'rotate', sampleScalar(rotTrack, (v) => (v * 180) / Math.PI));
      }
    } else {
      assignValues(initialObj, animateObj, 'x', sampleScalar(xTrack, (v) => v - x0));
      assignValues(initialObj, animateObj, 'y', sampleScalar(yTrack, (v) => v - y0));
      assignValues(initialObj, animateObj, 'rotate', sampleScalar(rotTrack, (v) => (v * 180) / Math.PI));
    }
  } else {
    assignValues(initialObj, animateObj, 'rotate', sampleScalar(rotTrack, (v) => (v * 180) / Math.PI));
  }
  assignValues(initialObj, animateObj, 'opacity', sampleScalar(opTrack, (v) => v));
  assignValues(initialObj, animateObj, 'width', sampleScalar(wTrack, (v) => v));
  assignValues(initialObj, animateObj, 'height', sampleScalar(hTrack, (v) => v));
  if (liveNode?.type !== 'ellipse' && liveNode?.type !== 'path') {
    assignValues(initialObj, animateObj, 'borderRadius', sampleScalar(radTrack, (v) => v));
  }

  // Fill (solid + gradient + text color + path SVG fill).
  if (fillTrack !== undefined) {
    if (liveNode?.type === 'text') {
      const vals = stops.map((ms) => {
        const s = sampleChannelTrackAtTime(fillTrack, ms);
        return typeof s === 'string' ? s : resolveColorValueString(s, liveNode.color || '#000000');
      });
      assignValues(initialObj, animateObj, 'color', vals);
    } else if (liveNode?.type === 'path') {
      const vals = stops.map((ms) => {
        const s = sampleChannelTrackAtTime(fillTrack, ms);
        return typeof s === 'string' ? applyNodeFillOpacity(s, liveNode) : resolveColorValueString(s);
      });
      assignValues(pathInitial, pathAnimate, 'fill', vals);
    } else {
      const hasGradient = stops.some((ms) => {
        const s = sampleChannelTrackAtTime(fillTrack, ms);
        return s !== null && isGradientPaintValue(s);
      });
      if (hasGradient) {
        const gradVals = stops.map((ms) => {
          const s = sampleChannelTrackAtTime(fillTrack, ms);
          return s !== null && isGradientPaintValue(s) ? formatCssGradient(s) : 'none';
        });
        assignValues(initialObj, animateObj, 'backgroundImage', gradVals);
      }
      const hasSolid = stops.some((ms) => typeof sampleChannelTrackAtTime(fillTrack, ms) === 'string');
      if (hasSolid) {
        const bgVals = stops.map((ms) => {
          const s = sampleChannelTrackAtTime(fillTrack, ms);
          if (typeof s === 'string') return applyNodeFillOpacity(s, liveNode);
          return s !== null && isGradientPaintValue(s)
            ? applyNodeFillOpacity(s.stops[0]?.color ?? '#7C5CFF', liveNode)
            : 'transparent';
        });
        assignValues(initialObj, animateObj, 'backgroundColor', bgVals);
      }
    }
  }

  // Stroke / strokeWidth (path SVG stroke vs border vs outside ring boxShadow).
  if (strokeTrack !== undefined || strokeWidthTrack !== undefined) {
    if (liveNode?.type === 'path') {
      if (strokeTrack !== undefined) {
        const vals = stops.map((ms) => {
          const s = sampleChannelTrackAtTime(strokeTrack, ms);
          return typeof s === 'string' ? applyNodeStrokeOpacity(s, liveNode) : liveNode.strokes[0]?.color ?? '#FFFFFF';
        });
        assignValues(pathInitial, pathAnimate, 'stroke', vals);
      }
      if (strokeWidthTrack !== undefined) {
        const vals = stops.map((ms) => {
          const s = sampleChannelTrackAtTime(strokeWidthTrack, ms);
          return typeof s === 'number' && Number.isFinite(s) ? Math.max(0, round3(s)) : 0;
        });
        assignValues(pathInitial, pathAnimate, 'strokeWidth', vals);
      }
    } else if (liveNode?.type !== 'text' && !isOutsideStroke) {
      initialObj['borderStyle'] = 'solid';
      animateObj['borderStyle'] = 'solid';
      if (strokeTrack !== undefined) {
        const vals = stops.map((ms) => {
          const s = sampleChannelTrackAtTime(strokeTrack, ms);
          return typeof s === 'string' ? applyNodeStrokeOpacity(s, liveNode) : liveNode?.strokes[0]?.color ?? '#FFFFFF';
        });
        assignValues(initialObj, animateObj, 'borderColor', vals);
      }
      if (strokeWidthTrack !== undefined) {
        const vals = stops.map((ms) => {
          const s = sampleChannelTrackAtTime(strokeWidthTrack, ms);
          return typeof s === 'number' && Number.isFinite(s) ? Math.max(0, round3(s)) : 0;
        });
        assignValues(initialObj, animateObj, 'borderWidth', vals);
      }
    }
  }

  // Shadow (merged cleanly with outside stroke ring when both apply).
  if (shadowTrack !== undefined || (isOutsideStroke && (strokeTrack !== undefined || strokeWidthTrack !== undefined))) {
    const vals = stops.map(
      (ms) => resolveBoxShadowCss(liveNode, ms, strokeTrack, strokeWidthTrack, shadowTrack, isOutsideStroke) ?? 'none',
    );
    assignValues(initialObj, animateObj, 'boxShadow', vals);
  }

  if (layerBlurTrack !== undefined) {
    const vals = stops.map((ms) => {
      const lb = sampleChannelTrackAtTime(layerBlurTrack, ms);
      return formatBlurCss(typeof lb === 'number' ? lb : 0);
    });
    assignValues(initialObj, animateObj, 'filter', vals);
  }
  if (bgBlurTrack !== undefined) {
    const vals = stops.map((ms) => {
      const bb = sampleChannelTrackAtTime(bgBlurTrack, ms);
      return formatBlurCss(typeof bb === 'number' ? bb : 0);
    });
    assignValues(initialObj, animateObj, 'backdropFilter', vals);
  }

  if (letterSpacingTrack !== undefined && liveNode?.type === 'text') {
    assignValues(initialObj, animateObj, 'letterSpacing', sampleScalar(letterSpacingTrack, (v) => v));
  }
  if (textRevealTrack !== undefined && liveNode?.type === 'text') {
    const vals = stops.map((ms) => {
      const rv = sampleChannelTrackAtTime(textRevealTrack, ms);
      return formatTextRevealClipPath(typeof rv === 'number' ? rv : 100, isRtl);
    });
    assignValues(initialObj, animateObj, 'clipPath', vals);
  }

  if (pathTrack !== undefined && liveNode?.type === 'path') {
    const vals = stops.map((ms) => {
      const p = sampleChannelTrackAtTime(pathTrack, ms);
      return isPathContoursVal(p) ? contoursToSvgPathD(p) : contoursToSvgPathD(liveNode.contours);
    });
    assignValues(pathInitial, pathAnimate, 'd', vals);
  }
  if (
    liveNode?.type === 'path' &&
    (trimStartTrack !== undefined ||
      trimEndTrack !== undefined ||
      trimOffsetTrack !== undefined ||
      liveNode.trimStart !== undefined ||
      liveNode.trimEnd !== undefined ||
      liveNode.trimOffset !== undefined)
  ) {
    const lenVals: number[] = [];
    const offVals: number[] = [];
    for (const ms of stops) {
      const tsRaw = trimStartTrack !== undefined ? sampleChannelTrackAtTime(trimStartTrack, ms) : (liveNode.trimStart ?? 0);
      const teRaw = trimEndTrack !== undefined ? sampleChannelTrackAtTime(trimEndTrack, ms) : (liveNode.trimEnd ?? 100);
      const toRaw = trimOffsetTrack !== undefined ? sampleChannelTrackAtTime(trimOffsetTrack, ms) : (liveNode.trimOffset ?? 0);
      const s = Math.max(0, Math.min(100, typeof tsRaw === 'number' && Number.isFinite(tsRaw) ? tsRaw : 0));
      const e = Math.max(0, Math.min(100, typeof teRaw === 'number' && Number.isFinite(teRaw) ? teRaw : 100));
      const startPct = Math.min(s, e);
      const endPct = Math.max(s, e);
      const normOff = (((typeof toRaw === 'number' && Number.isFinite(toRaw) ? toRaw : 0) % 360) + 360) % 360;
      lenVals.push(round3((endPct - startPct) / 100));
      offVals.push(round3(startPct / 100 + normOff / 360));
    }
    assignValues(pathInitial, pathAnimate, 'pathLength', lenVals);
    assignValues(pathInitial, pathAnimate, 'pathOffset', offVals);
  }

  return {
    initialObj,
    animateObj,
    pathInitial,
    pathAnimate,
    hasPathProps: Object.keys(pathInitial).length > 0 || Object.keys(pathAnimate).length > 0,
  };
}

function buildFramerTransitionObject(
  nodeTracks: readonly MotionChannelTrack[],
  stops: readonly number[],
  startMs: number,
  spanMs: number,
  inMs: number,
  mode: MotionClip['mode'],
  rate = 1,
): string {
  const safeRate = Math.max(0.1, Math.min(5, finiteNum(rate, 1)));
  const trInfo = resolvePrimaryTransition(nodeTracks);
  const transitionObj: Record<string, unknown> = trInfo.isSpring
    ? {
        type: 'spring',
        stiffness: Math.round(finiteNum(trInfo.spring.stiffness, DEFAULT_SPRING.stiffness)),
        damping: Math.round(finiteNum(trInfo.spring.damping, DEFAULT_SPRING.damping)),
        mass: round3(Math.max(0.05, finiteNum(trInfo.spring.mass, DEFAULT_SPRING.mass))),
      }
    : {
        duration: round3(spanMs / safeRate / 1000),
        ease: [
          round3(trInfo.bezier[0]),
          round3(trInfo.bezier[1]),
          round3(trInfo.bezier[2]),
          round3(trInfo.bezier[3]),
        ],
      };

  if (inMs > 0) transitionObj['delay'] = round3(inMs / safeRate / 1000);
  if (stops.length > 2 && !trInfo.isSpring) {
    const safeSpan = Math.max(1, spanMs);
    transitionObj['times'] = stops.map((ms) =>
      Math.max(0, Math.min(1, round3((ms - startMs) / safeSpan))),
    );
  }
  if (mode === 'loop' || mode === 'ping-pong') {
    transitionObj['repeat'] = 'Infinity';
    if (mode === 'ping-pong') transitionObj['repeatType'] = 'reverse';
  }
  return JSON.stringify(transitionObj).replace('"Infinity"', 'Infinity');
}

/**
 * Generates clean, production-ready React TypeScript code using `motion/react`
 * with exact keyframe arrays across all 16 EcoMotion channels, cubic-bezier / spring
 * physics transitions, trigger mapping (`animate` / `whileHover` / `whileTap`),
 * custom Return (`reverse`) track variants, and Layer In/Out timing.
 */
export function exportMotionToFramerMotion(
  nodes: NodeMap,
  _rootId: NodeId,
  clip: MotionClip,
): string {
  const durationMs = collectClipDurationMs(clip);
  const byNode = collectExportNodeTracks(nodes, clip, 'forward');
  const revByNode = collectExportNodeTracks(nodes, clip, 'reverse');
  const hasExplicitReverse =
    hasExplicitReverseData(clip) &&
    revByNode.size > 0 &&
    (clip.trigger === 'click' || clip.mode === 'toggle');
  const reverseDurationMs = hasExplicitReverse ? collectClipDurationMs(clip, 'reverse') : durationMs;

  const baseName = toPascalIdent(clip.name, 'Clip');
  const compName = baseName.endsWith('Motion') ? baseName : `${baseName}Motion`;

  if (byNode.size === 0) {
    return `// EcoMotion "${clip.name}" — no animated channels yet\nimport { motion } from 'motion/react';\n\nexport function ${compName}() {\n  return <motion.div />;\n}\n`;
  }

  const lines: string[] = [
    `// EcoMotion Motion (React) Export — Clip: ${clip.name} (${Math.round(durationMs)}ms · ${clip.trigger} · ${clip.mode}${hasExplicitReverse ? ` · return ${Math.round(reverseDurationMs)}ms` : ''})`,
  ];
  if (hasExplicitReverse) {
    lines.push(`import { useState } from 'react';`);
  }
  lines.push(`import { motion } from 'motion/react';`);
  lines.push(``);
  lines.push(`export function ${compName}() {`);
  if (hasExplicitReverse) {
    lines.push(`  const [isOpen, setIsOpen] = useState(false);`);
    lines.push(`  return (`);
    lines.push(`    <div className="relative" onClick={() => setIsOpen((v) => !v)}>`);
  } else {
    lines.push(`  return (`);
    lines.push(`    <div className="relative">`);
  }

  const propTarget =
    clip.trigger === 'hover' ? 'whileHover' : clip.trigger === 'press' ? 'whileTap' : 'animate';

  const allNodeIds = new Set<NodeId>([...byNode.keys(), ...(hasExplicitReverse ? revByNode.keys() : [])]);

  for (const nodeId of allNodeIds) {
    const nodeTracks = byNode.get(nodeId) ?? [];
    const revTracks = hasExplicitReverse ? (revByNode.get(nodeId) ?? []) : [];
    const liveNode = nodes[nodeId];
    const layerName = liveNode?.name ?? nodeId;
    const safeComment = sanitizeJsxComment(layerName);
    const slug = slugifyName(layerName, nodeId);
    const bar = clip.layerBars?.[nodeId];
    const inMs = bar !== undefined ? Math.max(0, bar.inMs) : 0;
    const outMs = bar !== undefined ? Math.max(inMs, Math.min(durationMs, bar.outMs)) : durationMs;

    const nodeAutoOrient = bar?.autoOrient === true;
    const originStyleProp = isCustomAnchor(bar?.anchorPoint)
      ? `style={{ transformOrigin: ${JSON.stringify(formatTransformOriginPct(bar.anchorPoint))} }}`
      : null;

    const rate = resolveClipPlaybackRate(clip);
    const collectStops = (tracks: readonly MotionChannelTrack[], fallbackEnd: number) => {
      const timeSet = new Set<number>();
      for (const tr of tracks) {
        for (const kf of tr.keyframes) timeSet.add(kf.timeMs);
      }
      if (timeSet.size === 0) {
        timeSet.add(inMs);
        timeSet.add(Math.max(inMs, fallbackEnd));
      }
      const baseSorted = [...timeSet].sort((a, b) => a - b);
      // Duplicate pre-jump stop for Hold (step) keyframes so React holds visually before snapping.
      const withHolds = new Set<number>(baseSorted);
      for (let i = 0; i < baseSorted.length - 1; i++) {
        const t0 = baseSorted[i]!;
        const t1 = baseSorted[i + 1]!;
        const hasHoldAtT0 = tracks.some((tr) =>
          tr.keyframes.some((k) => Math.abs(k.timeMs - t0) <= 2 && k.hold === true),
        );
        if (hasHoldAtT0 && t1 - t0 > 2) {
          withHolds.add(t1 - 1);
        }
      }
      const xTr = tracks.find((t) => t.channel === 'x');
      const yTr = tracks.find((t) => t.channel === 'y');
      const stops = expandTimesForSpatialAndOrient(
        [...withHolds].sort((a, b) => a - b),
        xTr,
        yTr,
        nodeAutoOrient,
      );
      const startMs = Math.min(stops[0] ?? 0, inMs);
      const endMs = Math.max(stops[stops.length - 1] ?? fallbackEnd, startMs + 50);
      return { stops, startMs, spanMs: Math.max(50, endMs - startMs) };
    };

    const fwdTiming = collectStops(nodeTracks, outMs);
    const baseX = finiteNum(liveNode?.position.x ?? 0);
    const baseY = finiteNum(liveNode?.position.y ?? 0);
    const fwdXTrack = nodeTracks.find((t) => t.channel === 'x');
    const fwdYTrack = nodeTracks.find((t) => t.channel === 'y');
    const x0 =
      fwdXTrack !== undefined && typeof sortChannelKeyframes(fwdXTrack.keyframes)[0]?.value === 'number'
        ? finiteNum(sortChannelKeyframes(fwdXTrack.keyframes)[0]!.value as number, baseX)
        : baseX;
    const y0 =
      fwdYTrack !== undefined && typeof sortChannelKeyframes(fwdYTrack.keyframes)[0]?.value === 'number'
        ? finiteNum(sortChannelKeyframes(fwdYTrack.keyframes)[0]!.value as number, baseY)
        : baseY;

    const fwdState = buildFramerSampledState(liveNode, nodeTracks, fwdTiming.stops, x0, y0, nodeAutoOrient);
    const fwdTransitionStr = buildFramerTransitionObject(
      nodeTracks.length > 0 ? nodeTracks : revTracks,
      fwdTiming.stops,
      fwdTiming.startMs,
      fwdTiming.spanMs,
      inMs,
      clip.mode,
      rate,
    );

    const revTiming = hasExplicitReverse && revTracks.length > 0 ? collectStops(revTracks, reverseDurationMs) : null;
    const revState =
      revTiming !== null ? buildFramerSampledState(liveNode, revTracks, revTiming.stops, x0, y0, nodeAutoOrient) : null;
    const revTransitionStr =
      revTiming !== null
        ? buildFramerTransitionObject(revTracks, revTiming.stops, revTiming.startMs, revTiming.spanMs, 0, 'once', rate)
        : null;

    const hasTextContent = liveNode?.type === 'text' && liveNode.text.length > 0;
    const trimLabel = inMs > 0 || outMs < durationMs ? ` (${Math.round(inMs)}ms–${Math.round(outMs)}ms)` : '';
    lines.push(`      {/* ${safeComment}${trimLabel} */}`);

    if (liveNode?.type === 'path') {
      const svgW = Math.max(1, round2(finiteNum(liveNode.size.width, 1)));
      const svgH = Math.max(1, round2(finiteNum(liveNode.size.height, 1)));
      const baseD = contoursToSvgPathD(liveNode.contours);
      const pathInit = Object.keys(fwdState.pathInitial).length > 0 ? fwdState.pathInitial : { d: baseD };
      const pathAnim = Object.keys(fwdState.pathAnimate).length > 0 ? fwdState.pathAnimate : { d: baseD };
      const pathFill = liveNode.fills[0]?.type === 'solid' ? applyNodeFillOpacity(liveNode.fills[0].color, liveNode) : 'none';
      const pathStroke = liveNode.strokes[0]?.color ?? 'none';
      const pathStrokeW = liveNode.strokes[0]?.width ?? 0;

      lines.push(`      <motion.svg`);
      lines.push(`        data-layer="${slug}"`);
      lines.push(`        width={${svgW}}`);
      lines.push(`        height={${svgH}}`);
      lines.push(`        viewBox="0 0 ${svgW} ${svgH}"`);
      lines.push(`        fill="none"`);
      if (originStyleProp !== null) lines.push(`        ${originStyleProp}`);
      if (hasExplicitReverse && revState !== null && revTransitionStr !== null) {
        const variants = `{ forward: ${JSON.stringify({ ...fwdState.animateObj, transition: '__FWD_TR__' }).replace('"__FWD_TR__"', fwdTransitionStr)}, reverse: ${JSON.stringify({ ...revState.animateObj, transition: '__REV_TR__' }).replace('"__REV_TR__"', revTransitionStr)} }`;
        lines.push(`        initial={${JSON.stringify(fwdState.initialObj)}}`);
        lines.push(`        variants={${variants}}`);
        lines.push(`        animate={isOpen ? 'forward' : 'reverse'}`);
      } else {
        lines.push(`        initial={${JSON.stringify(fwdState.initialObj)}}`);
        lines.push(`        ${propTarget}={${JSON.stringify(fwdState.animateObj)}}`);
        lines.push(`        transition={${fwdTransitionStr}}`);
      }
      lines.push(`      >`);
      lines.push(`        <motion.path`);
      lines.push(`          d=${JSON.stringify(baseD)}`);
      if (!('fill' in pathInit)) lines.push(`          fill=${JSON.stringify(pathFill)}`);
      if (!('stroke' in pathInit) && pathStroke !== 'none') lines.push(`          stroke=${JSON.stringify(pathStroke)}`);
      if (!('strokeWidth' in pathInit) && pathStrokeW > 0) lines.push(`          strokeWidth={${pathStrokeW}}`);
      if (hasExplicitReverse && revState !== null && revTransitionStr !== null && (Object.keys(revState.pathAnimate).length > 0 || fwdState.hasPathProps)) {
        const revPathTarget = Object.keys(revState.pathAnimate).length > 0 ? revState.pathAnimate : pathInit;
        const pVariants = `{ forward: ${JSON.stringify({ ...pathAnim, transition: '__FWD_TR__' }).replace('"__FWD_TR__"', fwdTransitionStr)}, reverse: ${JSON.stringify({ ...revPathTarget, transition: '__REV_TR__' }).replace('"__REV_TR__"', revTransitionStr)} }`;
        lines.push(`          initial={${JSON.stringify(pathInit)}}`);
        lines.push(`          variants={${pVariants}}`);
        lines.push(`          animate={isOpen ? 'forward' : 'reverse'}`);
      } else if (fwdState.hasPathProps) {
        lines.push(`          initial={${JSON.stringify(pathInit)}}`);
        lines.push(`          ${propTarget}={${JSON.stringify(pathAnim)}}`);
        lines.push(`          transition={${fwdTransitionStr}}`);
      }
      lines.push(`        />`);
      lines.push(`      </motion.svg>`);
      continue;
    }

    lines.push(`      <motion.div`);
    lines.push(`        data-layer="${slug}"`);
    if (originStyleProp !== null) lines.push(`        ${originStyleProp}`);
    if (hasExplicitReverse && revState !== null && revTransitionStr !== null) {
      const variants = `{ forward: ${JSON.stringify({ ...fwdState.animateObj, transition: '__FWD_TR__' }).replace('"__FWD_TR__"', fwdTransitionStr)}, reverse: ${JSON.stringify({ ...revState.animateObj, transition: '__REV_TR__' }).replace('"__REV_TR__"', revTransitionStr)} }`;
      lines.push(`        initial={${JSON.stringify(fwdState.initialObj)}}`);
      lines.push(`        variants={${variants}}`);
      lines.push(`        animate={isOpen ? 'forward' : 'reverse'}`);
    } else {
      lines.push(`        initial={${JSON.stringify(fwdState.initialObj)}}`);
      lines.push(`        ${propTarget}={${JSON.stringify(fwdState.animateObj)}}`);
      lines.push(`        transition={${fwdTransitionStr}}`);
    }
    if (hasTextContent) {
      lines.push(`      >`);
      lines.push(`        {${JSON.stringify(liveNode.text)}}`);
      lines.push(`      </motion.div>`);
    } else {
      lines.push(`      />`);
    }
  }

  lines.push(`    </div>`);
  lines.push(`  );`);
  lines.push(`}`);
  return lines.join('\n') + '\n';
}

function formatGsapEase(kf: MotionChannelKeyframe | undefined): string {
  if (kf === undefined) return 'power2.inOut';
  if (kf.spring !== undefined || kf.easing === 'spring') {
    return 'elastic.out(1, 0.45)';
  }
  if (kf.bezier !== undefined) {
    const [x1, y1, x2, y2] = kf.bezier;
    return `cubic-bezier(${x1.toFixed(2)}, ${y1.toFixed(2)}, ${x2.toFixed(2)}, ${y2.toFixed(2)})`;
  }
  switch (kf.easing) {
    case 'linear':
      return 'none';
    case 'ease-in':
      return 'power2.in';
    case 'ease-out':
      return 'power2.out';
    case 'ease-in-out':
      return 'power2.inOut';
  }
}

function appendGsapTrackBody(
  lines: string[],
  nodes: NodeMap,
  clip: MotionClip,
  byNode: Map<NodeId, MotionChannelTrack[]>,
  durationMs: number,
  applyLayerBars: boolean,
): void {
  let rvSeq = 0;
  for (const [nodeId, nodeTracks] of byNode.entries()) {
    const liveNode = nodes[nodeId];
    const layerName = liveNode?.name ?? nodeId;
    const selector = `[data-layer="${slugifyName(layerName, slugifyName(nodeId, 'layer'))}"]`;
    const bar = clip.layerBars?.[nodeId];
    const inMs = applyLayerBars && bar !== undefined ? Math.max(0, bar.inMs) : 0;
    const outMs =
      applyLayerBars && bar !== undefined ? Math.max(inMs, Math.min(durationMs, bar.outMs)) : durationMs;

    const timeSet = new Set<number>();
    for (const tr of nodeTracks) {
      for (const kf of tr.keyframes) timeSet.add(kf.timeMs);
    }
    const stops = [...timeSet].sort((a, b) => a - b);
    if (stops.length < 2) continue;

    const xTrack = nodeTracks.find((t) => t.channel === 'x');
    const yTrack = nodeTracks.find((t) => t.channel === 'y');
    const rotTrack = nodeTracks.find((t) => t.channel === 'rotation');
    const opTrack = nodeTracks.find((t) => t.channel === 'opacity');
    const wTrack = nodeTracks.find((t) => t.channel === 'width');
    const hTrack = nodeTracks.find((t) => t.channel === 'height');
    const radTrack = nodeTracks.find((t) => t.channel === 'cornerRadius');
    const fillTrack = nodeTracks.find((t) => t.channel === 'fill');
    const strokeTrack = nodeTracks.find((t) => t.channel === 'stroke');
    const strokeWidthTrack = nodeTracks.find((t) => t.channel === 'strokeWidth');
    const shadowTrack = nodeTracks.find((t) => t.channel === 'shadow');
    const layerBlurTrack = nodeTracks.find((t) => t.channel === 'layerBlur');
    const bgBlurTrack = nodeTracks.find((t) => t.channel === 'backgroundBlur');
    const letterSpacingTrack = nodeTracks.find((t) => t.channel === 'letterSpacing');
    const textRevealTrack = nodeTracks.find((t) => t.channel === 'textReveal');
    const pathTrack = nodeTracks.find((t) => t.channel === 'path');
    const trimStartTrack = nodeTracks.find((t) => t.channel === 'trimStart');
    const trimEndTrack = nodeTracks.find((t) => t.channel === 'trimEnd');
    const trimOffsetTrack = nodeTracks.find((t) => t.channel === 'trimOffset');
    const nodeAutoOrient = bar?.autoOrient === true;
    const hasPathTrim =
      liveNode?.type === 'path' &&
      (trimStartTrack !== undefined ||
        trimEndTrack !== undefined ||
        trimOffsetTrack !== undefined ||
        liveNode.trimStart !== undefined ||
        liveNode.trimEnd !== undefined ||
        liveNode.trimOffset !== undefined);
    const pathTotalLen = liveNode?.type === 'path' ? computeContoursLength(liveNode.contours) : 0;

    const expandedStops = expandTimesForSpatialAndOrient(stops, xTrack, yTrack, nodeAutoOrient);

    const isOutsideStroke =
      liveNode !== undefined &&
      liveNode.type !== 'path' &&
      liveNode.type !== 'text' &&
      liveNode.strokes[0]?.align === 'outside';

    const fillHasGradient =
      fillTrack !== undefined &&
      liveNode?.type !== 'path' &&
      liveNode?.type !== 'text' &&
      stops.some((ms) => {
        const s = sampleChannelTrackAtTime(fillTrack, ms);
        return s !== null && isGradientPaintValue(s);
      });

    const baseX = finiteNum(liveNode?.position.x ?? 0);
    const baseY = finiteNum(liveNode?.position.y ?? 0);
    const x0 =
      xTrack !== undefined && typeof sortChannelKeyframes(xTrack.keyframes)[0]?.value === 'number'
        ? finiteNum(sortChannelKeyframes(xTrack.keyframes)[0]!.value as number, baseX)
        : baseX;
    const y0 =
      yTrack !== undefined && typeof sortChannelKeyframes(yTrack.keyframes)[0]?.value === 'number'
        ? finiteNum(sortChannelKeyframes(yTrack.keyframes)[0]!.value as number, baseY)
        : baseY;

    const buildVarsAt = (ms: number): Record<string, unknown> => {
      const vars: Record<string, unknown> = {};
      if (xTrack !== undefined || yTrack !== undefined) {
        const sp = sampleMotionPositionAndOrient(xTrack, yTrack, baseX, baseY, ms, nodeAutoOrient);
        if (xTrack !== undefined) vars['x'] = round3(sp.x - x0);
        if (yTrack !== undefined) vars['y'] = round3(sp.y - y0);
        if (rotTrack !== undefined || nodeAutoOrient) {
          const sr = rotTrack !== undefined ? sampleChannelTrackAtTime(rotTrack, ms) : (liveNode?.rotation ?? 0);
          const baseRot = typeof sr === 'number' && Number.isFinite(sr) ? sr : 0;
          vars['rotation'] = round3(((baseRot + sp.orientRad) * 180) / Math.PI);
        }
      } else if (rotTrack !== undefined) {
        const s = sampleChannelTrackAtTime(rotTrack, ms);
        if (typeof s === 'number') vars['rotation'] = round3((s * 180) / Math.PI);
      }
      if (opTrack !== undefined) {
        const s = sampleChannelTrackAtTime(opTrack, ms);
        if (typeof s === 'number') vars['opacity'] = round3(s);
      }
      if (wTrack !== undefined) {
        const s = sampleChannelTrackAtTime(wTrack, ms);
        if (typeof s === 'number') vars['width'] = round3(s);
      }
      if (hTrack !== undefined) {
        const s = sampleChannelTrackAtTime(hTrack, ms);
        if (typeof s === 'number') vars['height'] = round3(s);
      }
      if (radTrack !== undefined && liveNode?.type !== 'ellipse' && liveNode?.type !== 'path') {
        const s = sampleChannelTrackAtTime(radTrack, ms);
        if (typeof s === 'number') vars['borderRadius'] = round3(s);
      }
      if (fillTrack !== undefined && liveNode?.type !== 'path') {
        const s = sampleChannelTrackAtTime(fillTrack, ms);
        if (typeof s === 'string') {
          if (liveNode?.type === 'text') {
            vars['color'] = s;
          } else {
            if (fillHasGradient) vars['backgroundImage'] = 'none';
            vars['backgroundColor'] = applyNodeFillOpacity(s, liveNode);
          }
        } else if (s !== null && isGradientPaintValue(s)) {
          vars['backgroundImage'] = formatCssGradient(s);
        }
      }
      if (
        (strokeTrack !== undefined || strokeWidthTrack !== undefined) &&
        liveNode?.type !== 'path' &&
        liveNode?.type !== 'text' &&
        !isOutsideStroke
      ) {
        const scRaw =
          strokeTrack !== undefined
            ? sampleChannelTrackAtTime(strokeTrack, ms)
            : liveNode?.strokes[0]?.color ?? '#FFFFFF';
        const swRaw =
          strokeWidthTrack !== undefined
            ? sampleChannelTrackAtTime(strokeWidthTrack, ms)
            : liveNode?.strokes[0]?.width ?? 1;
        const sc = typeof scRaw === 'string' ? applyNodeStrokeOpacity(scRaw, liveNode) : null;
        const sw = typeof swRaw === 'number' && Number.isFinite(swRaw) ? Math.max(0, round3(swRaw)) : null;
        if (sc !== null) vars['borderColor'] = sc;
        if (sw !== null) vars['borderWidth'] = sw;
      }
      if (shadowTrack !== undefined || (isOutsideStroke && (strokeTrack !== undefined || strokeWidthTrack !== undefined))) {
        const bs = resolveBoxShadowCss(liveNode, ms, strokeTrack, strokeWidthTrack, shadowTrack, isOutsideStroke);
        if (bs !== null) vars['boxShadow'] = bs;
      }
      if (layerBlurTrack !== undefined) {
        const lb = sampleChannelTrackAtTime(layerBlurTrack, ms);
        if (typeof lb === 'number') vars['filter'] = formatBlurCss(lb);
      }
      if (bgBlurTrack !== undefined) {
        const bb = sampleChannelTrackAtTime(bgBlurTrack, ms);
        if (typeof bb === 'number') vars['backdropFilter'] = formatBlurCss(bb);
      }
      if (letterSpacingTrack !== undefined && liveNode?.type === 'text') {
        const ls = sampleChannelTrackAtTime(letterSpacingTrack, ms);
        if (typeof ls === 'number' && Number.isFinite(ls)) vars['letterSpacing'] = round3(ls);
      }
      return vars;
    };

    const buildPathPaintAt = (ms: number): Record<string, unknown> | null => {
      if (liveNode?.type !== 'path') return null;
      const pv: Record<string, unknown> = {};
      if (fillTrack !== undefined) {
        const s = sampleChannelTrackAtTime(fillTrack, ms);
        if (typeof s === 'string') pv['fill'] = applyNodeFillOpacity(s, liveNode);
      }
      if (strokeTrack !== undefined) {
        const s = sampleChannelTrackAtTime(strokeTrack, ms);
        if (typeof s === 'string') pv['stroke'] = applyNodeStrokeOpacity(s, liveNode);
      }
      if (strokeWidthTrack !== undefined) {
        const s = sampleChannelTrackAtTime(strokeWidthTrack, ms);
        if (typeof s === 'number' && Number.isFinite(s)) pv['strokeWidth'] = Math.max(0, round3(s));
      }
      if (pathTrack !== undefined) {
        const p = sampleChannelTrackAtTime(pathTrack, ms);
        if (isPathContoursVal(p)) {
          pv['attr'] = { d: contoursToSvgPathD(p) };
        }
      }
      if (hasPathTrim && liveNode.type === 'path') {
        const tsRaw = trimStartTrack !== undefined ? sampleChannelTrackAtTime(trimStartTrack, ms) : (liveNode.trimStart ?? 0);
        const teRaw = trimEndTrack !== undefined ? sampleChannelTrackAtTime(trimEndTrack, ms) : (liveNode.trimEnd ?? 100);
        const toRaw = trimOffsetTrack !== undefined ? sampleChannelTrackAtTime(trimOffsetTrack, ms) : (liveNode.trimOffset ?? 0);
        const trim = resolveTrimDashPattern(
          pathTotalLen,
          typeof tsRaw === 'number' ? tsRaw : 0,
          typeof teRaw === 'number' ? teRaw : 100,
          typeof toRaw === 'number' ? toRaw : 0,
        );
        if (trim.mode === 'full') {
          pv['strokeDasharray'] = 'none';
          pv['strokeDashoffset'] = 0;
        } else {
          pv['strokeDasharray'] = `${round2(trim.dashArray[0])} ${round2(trim.dashArray[1])}`;
          pv['strokeDashoffset'] = round2(trim.dashOffset);
        }
      }
      return Object.keys(pv).length > 0 ? pv : null;
    };

    lines.push(`  // Layer: ${sanitizeJsxComment(layerName)}`);
    if (isCustomAnchor(bar?.anchorPoint)) {
      lines.push(
        `  tl.set(q('${selector}'), { transformOrigin: ${JSON.stringify(formatTransformOriginPct(bar.anchorPoint))} }, 0);`,
      );
    }
    if (inMs > 0) {
      lines.push(`  tl.set(q('${selector}'), { autoAlpha: 0 }, 0);`);
      lines.push(`  tl.set(q('${selector}'), { autoAlpha: 1 }, ${round3(inMs / 1000)});`);
    }

    const startVars = buildVarsAt(expandedStops[0]!);
    if (Object.keys(startVars).length > 0) {
      lines.push(`  tl.set(q('${selector}'), ${JSON.stringify(startVars)}, ${round3(expandedStops[0]! / 1000)});`);
    }
    const startPathPaint = buildPathPaintAt(expandedStops[0]!);
    if (startPathPaint !== null) {
      lines.push(`  tl.set(q('${selector} path'), ${JSON.stringify(startPathPaint)}, ${round3(expandedStops[0]! / 1000)});`);
    }

    if (textRevealTrack !== undefined && liveNode?.type === 'text') {
      const rvId = `${slugifyName(layerName, 'text').replace(/-/g, '_')}_${rvSeq++}`;
      const stateVar = `__reveal_${rvId}`;
      const charsVar = `__chars_${rvId}`;
      const startPctRaw = sampleChannelTrackAtTime(textRevealTrack, stops[0]!);
      const startPct = typeof startPctRaw === 'number' && Number.isFinite(startPctRaw) ? Math.max(0, Math.min(100, startPctRaw)) : 100;
      lines.push(`  const ${charsVar} = Array.from(${JSON.stringify(liveNode.text)});`);
      lines.push(`  const ${stateVar} = { p: ${round2(startPct)} };`);
      lines.push(
        `  const apply_${rvId} = () => { const el = q('${selector}'); if (el && typeof el !== 'string') el.textContent = ${charsVar}.slice(0, Math.round((${charsVar}.length * ${stateVar}.p) / 100)).join(''); };`,
      );
      lines.push(`  tl.call(apply_${rvId}, [], ${round3(stops[0]! / 1000)});`);
      const isTrackHoldCovering = (tr: MotionChannelTrack | undefined, ms: number): boolean => {
        if (tr === undefined || tr.keyframes.length === 0) return false;
        const sorted = sortChannelKeyframes(tr.keyframes);
        let active: MotionChannelKeyframe | undefined;
        for (const k of sorted) {
          if (k.timeMs <= ms + 2) active = k;
          else break;
        }
        return active?.hold === true;
      };
      for (let i = 1; i < stops.length; i++) {
        const prevMs = stops[i - 1]!;
        const currMs = stops[i]!;
        const segDurSec = round3(Math.max(0.01, (currMs - prevMs) / 1000));
        const rvKf = textRevealTrack.keyframes.find((k) => Math.abs(k.timeMs - currMs) <= 2);
        const endPctRaw = sampleChannelTrackAtTime(textRevealTrack, currMs);
        const endPct = typeof endPctRaw === 'number' && Number.isFinite(endPctRaw) ? Math.max(0, Math.min(100, endPctRaw)) : 100;
        if (isTrackHoldCovering(textRevealTrack, prevMs)) {
          lines.push(`  tl.set(${stateVar}, { p: ${round2(endPct)} }, ${round3(currMs / 1000)});`);
          lines.push(`  tl.call(apply_${rvId}, [], ${round3(currMs / 1000)});`);
        } else {
          lines.push(
            `  tl.to(${stateVar}, { p: ${round2(endPct)}, duration: ${segDurSec}, ease: ${JSON.stringify(formatGsapEase(rvKf))}, onUpdate: apply_${rvId} }, ${round3(prevMs / 1000)});`,
          );
        }
      }
    }

    const isChannelHoldAt = (tracks: readonly (MotionChannelTrack | undefined)[], ms: number): boolean =>
      tracks.some((tr) => {
        if (tr === undefined || tr.keyframes.length === 0) return false;
        const sorted = sortChannelKeyframes(tr.keyframes);
        let active: MotionChannelKeyframe | undefined;
        for (const k of sorted) {
          if (k.timeMs <= ms + 2) active = k;
          else break;
        }
        return active?.hold === true;
      });

    const splitVarsByHold = (
      vars: Record<string, unknown>,
      prevMs: number,
      keyTracksMap: Readonly<Record<string, readonly (MotionChannelTrack | undefined)[]>>,
    ): { holdVars: Record<string, unknown>; smoothVars: Record<string, unknown> } => {
      const holdVars: Record<string, unknown> = {};
      const smoothVars: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(vars)) {
        const owners = keyTracksMap[k] ?? [];
        if (owners.length > 0 && isChannelHoldAt(owners, prevMs)) {
          holdVars[k] = v;
        } else {
          smoothVars[k] = v;
        }
      }
      return { holdVars, smoothVars };
    };

    const gsapKeyOwners: Readonly<Record<string, readonly (MotionChannelTrack | undefined)[]>> = {
      x: [xTrack],
      y: [yTrack],
      rotation: nodeAutoOrient ? [rotTrack, xTrack, yTrack] : [rotTrack],
      opacity: [opTrack],
      width: [wTrack],
      height: [hTrack],
      borderRadius: [radTrack],
      color: [fillTrack],
      backgroundColor: [fillTrack],
      backgroundImage: [fillTrack],
      borderColor: [strokeTrack],
      borderWidth: [strokeWidthTrack],
      boxShadow: isOutsideStroke ? [shadowTrack, strokeTrack, strokeWidthTrack] : [shadowTrack],
      filter: [layerBlurTrack],
      backdropFilter: [bgBlurTrack],
      letterSpacing: [letterSpacingTrack],
    };

    const gsapPathKeyOwners: Readonly<Record<string, readonly (MotionChannelTrack | undefined)[]>> = {
      fill: [fillTrack],
      stroke: [strokeTrack],
      strokeWidth: [strokeWidthTrack],
      attr: [pathTrack],
      strokeDasharray: [trimStartTrack, trimEndTrack, trimOffsetTrack],
      strokeDashoffset: [trimStartTrack, trimEndTrack, trimOffsetTrack],
    };

    for (let i = 1; i < expandedStops.length; i++) {
      const prevMs = expandedStops[i - 1]!;
      const currMs = expandedStops[i]!;
      const segDurSec = round3(Math.max(0.01, (currMs - prevMs) / 1000));
      const segKf = nodeTracks
        .map((tr) => tr.keyframes.find((k) => Math.abs(k.timeMs - currMs) <= 2))
        .find((k) => k !== undefined);
      const currVars = buildVarsAt(currMs);
      if (Object.keys(currVars).length > 0) {
        const { holdVars, smoothVars } = splitVarsByHold(currVars, prevMs, gsapKeyOwners);
        if (Object.keys(holdVars).length > 0) {
          lines.push(`  tl.set(q('${selector}'), ${JSON.stringify(holdVars)}, ${round3(currMs / 1000)});`);
        }
        if (Object.keys(smoothVars).length > 0) {
          const toVars = {
            ...smoothVars,
            duration: segDurSec,
            ease: expandedStops.length > stops.length ? 'none' : formatGsapEase(segKf),
          };
          lines.push(`  tl.to(q('${selector}'), ${JSON.stringify(toVars)}, ${round3(prevMs / 1000)});`);
        }
      }
      const currPathPaint = buildPathPaintAt(currMs);
      if (currPathPaint !== null) {
        const { holdVars, smoothVars } = splitVarsByHold(currPathPaint, prevMs, gsapPathKeyOwners);
        if (Object.keys(holdVars).length > 0) {
          lines.push(`  tl.set(q('${selector} path'), ${JSON.stringify(holdVars)}, ${round3(currMs / 1000)});`);
        }
        if (Object.keys(smoothVars).length > 0) {
          const toPathVars = {
            ...smoothVars,
            duration: segDurSec,
            ease: formatGsapEase(segKf),
          };
          lines.push(`  tl.to(q('${selector} path'), ${JSON.stringify(toPathVars)}, ${round3(prevMs / 1000)});`);
        }
      }
    }

    if (outMs < durationMs) {
      lines.push(`  tl.set(q('${selector}'), { autoAlpha: 0 }, ${round3(outMs / 1000)});`);
    }
    lines.push(``);
  }
}

/**
 * Generates clean, production-ready GSAP 3 Timeline TypeScript code honoring
 * Layer In/Out visibility (`autoAlpha`), per-segment offsets, all 16 EcoMotion channels
 * (transforms, gradients, stroke/outside rings, shadow, blurs, letterSpacing,
 * UTF-16-safe textReveal, path morphing), and optional custom Return (`reverse`) timeline.
 */
export function exportMotionToGsapTimeline(
  nodes: NodeMap,
  _rootId: NodeId,
  clip: MotionClip,
): string {
  const durationMs = collectClipDurationMs(clip);
  const byNode = collectExportNodeTracks(nodes, clip, 'forward');
  const revByNode = collectExportNodeTracks(nodes, clip, 'reverse');
  const hasExplicitReverse = hasExplicitReverseData(clip) && revByNode.size > 0;
  const baseIdent = toPascalIdent(clip.name, 'Clip');
  const fnName = `create${baseIdent}Timeline`;

  if (byNode.size === 0 && !hasExplicitReverse) {
    return `// EcoMotion "${clip.name}" — no animated channels yet\nimport gsap from 'gsap';\n\nexport function ${fnName}() {\n  return gsap.timeline();\n}\n`;
  }

  const repeatCfg =
    clip.mode === 'loop'
      ? '{ repeat: -1 }'
      : clip.mode === 'ping-pong'
        ? '{ repeat: -1, yoyo: true }'
        : '{}';

  const rate = resolveClipPlaybackRate(clip);
  const lines: string[] = [
    `// EcoMotion GSAP Timeline Export — Clip: ${clip.name} (${Math.round(durationMs)}ms · ${clip.trigger} · ${clip.mode}${Math.abs(rate - 1) > 0.001 ? ` · ${round2(rate)}x` : ''}${hasExplicitReverse ? ` · return ${Math.round(collectClipDurationMs(clip, 'reverse'))}ms` : ''})`,
    `import gsap from 'gsap';`,
    ``,
    `export function ${fnName}(scope?: HTMLElement | null) {`,
    `  const tl = gsap.timeline(${repeatCfg});`,
    `  const q = (sel: string) => (scope ? scope.querySelector(sel) : sel);`,
    ``,
  ];

  if (Math.abs(rate - 1) > 0.001) {
    lines.push(`  tl.timeScale(${round3(rate)});`);
  }
  if (clip.markers !== undefined && clip.markers.length > 0) {
    for (const m of clip.markers) {
      lines.push(`  tl.addLabel(${JSON.stringify(m.label)}, ${round3(m.timeMs / 1000)});`);
    }
    lines.push(``);
  }

  appendGsapTrackBody(lines, nodes, clip, byNode, durationMs, true);
  lines.push(`  return tl;`);
  lines.push(`}`);

  if (hasExplicitReverse) {
    const revDurMs = collectClipDurationMs(clip, 'reverse');
    const revFnName = `create${baseIdent}ReverseTimeline`;
    lines.push(``);
    lines.push(`export function ${revFnName}(scope?: HTMLElement | null) {`);
    lines.push(`  const tl = gsap.timeline({});`);
    lines.push(`  const q = (sel: string) => (scope ? scope.querySelector(sel) : sel);`);
    lines.push(``);
    if (Math.abs(rate - 1) > 0.001) {
      lines.push(`  tl.timeScale(${round3(rate)});`);
    }
    appendGsapTrackBody(lines, nodes, clip, revByNode, revDurMs, false);
    lines.push(`  return tl;`);
    lines.push(`}`);
  }

  return lines.join('\n') + '\n';
}


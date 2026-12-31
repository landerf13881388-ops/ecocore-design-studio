import { createId } from '../scene/ids';
import type { NodeId } from '../scene/ids';
import type {
  DropShadowEffect,
  GradientPaint,
  GradientStop,
  PathContour,
  PathNode,
  SceneNode,
  TextNode,
} from '../scene/node';
import { withPathMirrors } from '../scene/node';
import { sampleGradientColor, sortedGradientStops } from '../scene/paint';
import type { NodeMap } from '../scene/scene';
import type { NodePatch } from '../document/store';
import type { PrototypeEasing } from './prototype';
import { evaluateEasing, interpolatePathContours } from './prototype';

/**
 * Non-destructive Property Channels supported by EcoMotion (Phase 3 / v66.0-P3).
 * Keyframes store ONLY these explicit animated channels per layer so Design changes
 * to any non-animated property (fill, size, border radius, etc.) are NEVER overwritten.
 */
export type MotionPropertyChannel =
  | 'x'
  | 'y'
  | 'width'
  | 'height'
  | 'rotation'
  | 'opacity'
  | 'fill'
  | 'stroke'
  | 'strokeWidth'
  | 'cornerRadius'
  | 'shadow'
  | 'layerBlur'
  | 'backgroundBlur'
  | 'path'
  | 'textReveal'
  | 'letterSpacing'
  | 'trimStart'
  | 'trimEnd'
  | 'trimOffset';

export const MOTION_PROPERTY_CHANNELS: readonly MotionPropertyChannel[] = [
  'x',
  'y',
  'width',
  'height',
  'rotation',
  'opacity',
  'fill',
  'stroke',
  'strokeWidth',
  'cornerRadius',
  'shadow',
  'layerBlur',
  'backgroundBlur',
  'path',
  'textReveal',
  'letterSpacing',
  'trimStart',
  'trimEnd',
  'trimOffset',
];

export const MOTION_CHANNEL_LABELS: Readonly<Record<MotionPropertyChannel, string>> = {
  x: 'Position X',
  y: 'Position Y',
  width: 'Width',
  height: 'Height',
  rotation: 'Rotation',
  opacity: 'Opacity',
  fill: 'Fill Color',
  stroke: 'Stroke Color',
  strokeWidth: 'Stroke Width',
  cornerRadius: 'Radius',
  shadow: 'Shadow',
  layerBlur: 'Layer Blur',
  backgroundBlur: 'Background Blur',
  path: 'Vector Path',
  textReveal: 'Auto-Type Reveal',
  letterSpacing: 'Letter Spacing',
  trimStart: 'Trim Start',
  trimEnd: 'Trim End',
  trimOffset: 'Trim Offset',
};

export interface MotionSpringConfig {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
}

export const MOTION_SPRING_PRESETS: readonly {
  readonly id: string;
  readonly label: string;
  readonly config: MotionSpringConfig;
}[] = [
  { id: 'gentle', label: 'Gentle', config: { stiffness: 120, damping: 14, mass: 1 } },
  { id: 'snappy', label: 'Snappy', config: { stiffness: 320, damping: 24, mass: 1 } },
  { id: 'bouncy', label: 'Bouncy', config: { stiffness: 280, damping: 12, mass: 1 } },
  { id: 'stiff', label: 'Stiff', config: { stiffness: 520, damping: 32, mass: 1 } },
];

export const MOTION_BEZIER_PRESETS: readonly {
  readonly id: string;
  readonly label: string;
  readonly bezier: readonly [number, number, number, number];
}[] = [
  { id: 'linear', label: 'Linear', bezier: [0, 0, 1, 1] },
  { id: 'ease-out', label: 'Ease Out', bezier: [0.16, 1, 0.3, 1] },
  { id: 'ease-in-out', label: 'Ease In-Out', bezier: [0.65, 0, 0.35, 1] },
  { id: 'ease-in', label: 'Ease In', bezier: [0.7, 0, 0.84, 0] },
  { id: 'overshoot', label: 'Overshoot', bezier: [0.34, 1.56, 0.64, 1] },
  { id: 'anticipate', label: 'Anticipate', bezier: [0.68, -0.55, 0.27, 1.55] },
];

export type MotionChannelValue =
  | number
  | string
  | GradientPaint
  | DropShadowEffect
  | readonly PathContour[];

/** Single keyframe on one property channel of one layer. */
export interface MotionChannelKeyframe {
  readonly id: string;
  /** Timestamp along the clip in milliseconds (>= 0). */
  readonly timeMs: number;
  /** Value for this channel only (never a full node snapshot). */
  readonly value: MotionChannelValue;
  /** Standard easing fallback when neither custom `bezier` nor `spring` is specified. */
  readonly easing: PrototypeEasing;
  /** Optional custom cubic-bezier control points `[x1, y1, x2, y2]` edited in Graph Editor. */
  readonly bezier?: readonly [number, number, number, number] | undefined;
  /** Optional spring physics parameters edited in Graph Editor. */
  readonly spring?: MotionSpringConfig | undefined;
  /** Optional incoming spatial cubic-bezier tangent offset (px relative to keyframe X/Y). */
  readonly spatialIn?: { readonly x: number; readonly y: number } | undefined;
  /** Optional outgoing spatial cubic-bezier tangent offset (px relative to keyframe X/Y). */
  readonly spatialOut?: { readonly x: number; readonly y: number } | undefined;
  /** When true, holds this keyframe's value constant until the next keyframe (step interpolation). */
  readonly hold?: boolean | undefined;
}

/** One animated property channel belonging to a single layer inside a clip. */
export interface MotionChannelTrack {
  readonly id: string;
  readonly nodeId: NodeId;
  readonly channel: MotionPropertyChannel;
  /** Keyframes sorted ascending by `timeMs`. */
  readonly keyframes: readonly MotionChannelKeyframe[];
  readonly muted?: boolean | undefined;
}

/**
 * Evaluates a CSS/After-Effects cubic-bezier timing function `(x1, y1, x2, y2)` at normalized
 * progress `x` in `[0, 1]`. Supports overshoot/anticipation (`y1`/`y2` outside `[0, 1]`).
 */
export function evaluateCubicBezier(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x: number,
): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const cx1 = Math.max(0, Math.min(1, x1));
  const cx2 = Math.max(0, Math.min(1, x2));
  if (cx1 === y1 && cx2 === y2) return x;

  const sampleCurve = (p1: number, p2: number, t: number): number => {
    const u = 1 - t;
    return 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t;
  };
  const sampleDerivX = (t: number): number => {
    const u = 1 - t;
    return 3 * u * u * cx1 + 6 * u * t * (cx2 - cx1) + 3 * t * t * (1 - cx2);
  };

  // Newton-Raphson with bounded binary search fallback for exact convergence.
  let t = x;
  for (let i = 0; i < 6; i++) {
    const err = sampleCurve(cx1, cx2, t) - x;
    if (Math.abs(err) < 1e-6) break;
    const d = sampleDerivX(t);
    if (Math.abs(d) < 1e-6) break;
    t = Math.max(0, Math.min(1, t - err / d));
  }
  if (Math.abs(sampleCurve(cx1, cx2, t) - x) > 1e-5) {
    let lo = 0;
    let hi = 1;
    t = x;
    for (let i = 0; i < 14; i++) {
      const val = sampleCurve(cx1, cx2, t);
      if (Math.abs(val - x) < 1e-6) break;
      if (val < x) lo = t;
      else hi = t;
      t = (lo + hi) * 0.5;
    }
  }
  return sampleCurve(y1, y2, t);
}

/**
 * Evaluates an analytical damped harmonic oscillator spring (`stiffness`, `damping`, `mass`)
 * at normalized progress `t` in `[0, 1]` over a characteristic settling window.
 * Produces authentic overshoot for underdamped springs (`zeta < 1`) and smooth settling for
 * critically/overdamped springs (`zeta >= 1`), guaranteed to start at `0` and end at `1`.
 */
export function evaluateSpringPhysics(
  config: MotionSpringConfig,
  t: number,
  durationSec = 0.65,
): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const k = Math.max(10, Math.min(2000, config.stiffness));
  const c = Math.max(1, Math.min(200, config.damping));
  const m = Math.max(0.1, Math.min(20, config.mass));

  const omega0 = Math.sqrt(k / m);
  const zeta = c / (2 * Math.sqrt(k * m));
  const time = t * Math.max(0.15, durationSec);

  let raw: number;
  if (zeta < 1) {
    const omegaD = omega0 * Math.sqrt(1 - zeta * zeta);
    const decay = Math.exp(-zeta * omega0 * time);
    raw =
      1 -
      decay *
        (Math.cos(omegaD * time) + ((zeta * omega0) / omegaD) * Math.sin(omegaD * time));
  } else if (Math.abs(zeta - 1) < 1e-4) {
    const decay = Math.exp(-omega0 * time);
    raw = 1 - decay * (1 + omega0 * time);
  } else {
    const s = Math.sqrt(zeta * zeta - 1);
    const r1 = -omega0 * (zeta - s);
    const r2 = -omega0 * (zeta + s);
    const c2 = r1 / (r1 - r2);
    const c1 = 1 - c2;
    raw = 1 - (c1 * Math.exp(r1 * time) + c2 * Math.exp(r2 * time));
  }

  // Smoothly blend the final 4% into exact 1.0 so settled values have zero residual drift.
  if (t > 0.96) {
    const tail = (t - 0.96) / 0.04;
    return raw + (1 - raw) * tail;
  }
  return raw;
}

/** Evaluates a keyframe's curve (`spring` -> `bezier` -> built-in `easing`). */
export function evaluateChannelKeyframeCurve(
  kf: MotionChannelKeyframe,
  rawT: number,
  segmentDurationMs = 300,
): number {
  if (rawT <= 0) return 0;
  if (rawT >= 1) return 1;
  if (kf.spring !== undefined) {
    return evaluateSpringPhysics(kf.spring, rawT, Math.max(0.2, segmentDurationMs / 1000));
  }
  if (kf.bezier !== undefined) {
    return evaluateCubicBezier(kf.bezier[0], kf.bezier[1], kf.bezier[2], kf.bezier[3], rawT);
  }
  return evaluateEasing(kf.easing, rawT);
}

/** Default cubic-bezier representation for a built-in `PrototypeEasing` preset. */
export function defaultBezierForEasing(
  easing: PrototypeEasing,
): readonly [number, number, number, number] {
  switch (easing) {
    case 'linear':
      return [0, 0, 1, 1];
    case 'ease-in':
      return [0.42, 0, 1, 1];
    case 'ease-out':
      return [0, 0, 0.58, 1];
    case 'ease-in-out':
      return [0.42, 0, 0.58, 1];
    case 'spring':
      return [0.34, 1.45, 0.64, 1];
  }
}

// ------------------------------------------------------------------ Color & Value Helpers

function parseHexRgba(input: string): readonly [number, number, number, number] | null {
  const s = input.trim();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0]! + hex[0]!, 16);
      const g = parseInt(hex[1]! + hex[1]!, 16);
      const b = parseInt(hex[2]! + hex[2]!, 16);
      return Number.isNaN(r) ? null : [r, g, b, 1];
    }
    if (hex.length === 6) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return Number.isNaN(r) ? null : [r, g, b, 1];
    }
    if (hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = parseInt(hex.slice(6, 8), 16) / 255;
      return Number.isNaN(r) ? null : [r, g, b, a];
    }
  }
  const rgbaMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(
    s,
  );
  if (rgbaMatch !== null) {
    return [
      Number(rgbaMatch[1]),
      Number(rgbaMatch[2]),
      Number(rgbaMatch[3]),
      rgbaMatch[4] === undefined ? 1 : Number(rgbaMatch[4]),
    ];
  }
  return null;
}

function formatHexRgba(r: number, g: number, b: number, a: number): string {
  const clampByte = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  const toHex = (n: number) => clampByte(n).toString(16).padStart(2, '0').toUpperCase();
  const alpha = Math.max(0, Math.min(1, a));
  if (alpha >= 0.996) {
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  }
  return `rgba(${clampByte(r)}, ${clampByte(g)}, ${clampByte(b)}, ${Math.round(alpha * 1000) / 1000})`;
}

export function lerpColorString(from: string, to: string, t: number): string {
  const a = parseHexRgba(from);
  const b = parseHexRgba(to);
  if (a === null || b === null) return t < 0.5 ? from : to;
  return formatHexRgba(
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
    a[3] + (b[3] - a[3]) * t,
  );
}

export function cloneChannelValue(value: MotionChannelValue): MotionChannelValue {
  if (typeof value === 'number' || typeof value === 'string') return value;
  return JSON.parse(JSON.stringify(value)) as MotionChannelValue;
}

export function isGradientPaintValue(v: MotionChannelValue): v is GradientPaint {
  return (
    typeof v === 'object' &&
    v !== null &&
    !Array.isArray(v) &&
    'type' in v &&
    v.type === 'gradient' &&
    'stops' in v &&
    'gradient' in v
  );
}

function isDropShadowValue(v: MotionChannelValue): v is DropShadowEffect {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && 'blur' in v;
}

function isPathContoursValue(v: MotionChannelValue): v is readonly PathContour[] {
  return Array.isArray(v);
}

function solidToMatchingGradient(color: string, template: GradientPaint): GradientPaint {
  const parsed = parseHexRgba(color);
  const hex =
    parsed !== null ? formatHexRgba(parsed[0], parsed[1], parsed[2], 1) : '#7C5CFF';
  const alpha = parsed !== null ? parsed[3] : 1;
  return {
    type: 'gradient',
    opacity: template.opacity,
    gradient: JSON.parse(JSON.stringify(template.gradient)),
    stops: [
      { position: 0, color: hex, alpha },
      { position: 1, color: hex, alpha },
    ],
  };
}

/** Smoothly interpolates two `GradientPaint` values (gradient geometry, opacity, and stops). */
export function lerpGradientPaint(
  from: GradientPaint,
  to: GradientPaint,
  t: number,
): GradientPaint {
  const ct = Math.max(0, Math.min(1, t));
  if (ct <= 0) return JSON.parse(JSON.stringify(from)) as GradientPaint;
  if (ct >= 1) return JSON.parse(JSON.stringify(to)) as GradientPaint;

  const fromStops = sortedGradientStops(from.stops);
  const toStops = sortedGradientStops(to.stops);
  let stops: GradientStop[];
  if (fromStops.length === toStops.length && fromStops.length >= 2) {
    stops = fromStops.map((fs, i) => {
      const ts = toStops[i]!;
      return {
        position: Math.max(0, Math.min(1, fs.position + (ts.position - fs.position) * ct)),
        color: lerpColorString(fs.color, ts.color, ct),
        alpha: Math.max(0, Math.min(1, fs.alpha + (ts.alpha - fs.alpha) * ct)),
      };
    });
  } else {
    const posSet = new Set<number>([0, 1]);
    for (const s of fromStops) posSet.add(Math.round(s.position * 1000) / 1000);
    for (const s of toStops) posSet.add(Math.round(s.position * 1000) / 1000);
    const positions = [...posSet].sort((a, b) => a - b);
    stops = positions.map((pos) => {
      const a = sampleGradientColor(fromStops, pos);
      const b = sampleGradientColor(toStops, pos);
      return {
        position: pos,
        color: lerpColorString(a.color, b.color, ct),
        alpha: Math.max(0, Math.min(1, a.alpha + (b.alpha - a.alpha) * ct)),
      };
    });
  }

  let gradient = ct < 0.5 ? from.gradient : to.gradient;
  if (from.gradient.type === 'linear' && to.gradient.type === 'linear') {
    gradient = {
      type: 'linear',
      start: {
        x: from.gradient.start.x + (to.gradient.start.x - from.gradient.start.x) * ct,
        y: from.gradient.start.y + (to.gradient.start.y - from.gradient.start.y) * ct,
      },
      end: {
        x: from.gradient.end.x + (to.gradient.end.x - from.gradient.end.x) * ct,
        y: from.gradient.end.y + (to.gradient.end.y - from.gradient.end.y) * ct,
      },
    };
  } else if (from.gradient.type === 'radial' && to.gradient.type === 'radial') {
    gradient = {
      type: 'radial',
      center: {
        x: from.gradient.center.x + (to.gradient.center.x - from.gradient.center.x) * ct,
        y: from.gradient.center.y + (to.gradient.center.y - from.gradient.center.y) * ct,
      },
      radius: Math.max(0.01, from.gradient.radius + (to.gradient.radius - from.gradient.radius) * ct),
    };
  }

  return {
    type: 'gradient',
    opacity: Math.max(0, Math.min(1, from.opacity + (to.opacity - from.opacity) * ct)),
    gradient,
    stops,
  };
}

/** Extracts the live Design value of a single `channel` from `node` (returns `null` if not applicable). */
export function extractChannelValue(
  node: SceneNode,
  channel: MotionPropertyChannel,
): MotionChannelValue | null {
  switch (channel) {
    case 'x':
      return node.position.x;
    case 'y':
      return node.position.y;
    case 'width':
      return node.size.width;
    case 'height':
      return node.size.height;
    case 'rotation':
      return node.rotation;
    case 'opacity':
      return node.opacity;
    case 'cornerRadius':
      return node.cornerRadius;
    case 'fill': {
      if (node.type === 'text') return node.color.toUpperCase();
      const primary = node.fills[0];
      if (primary !== undefined && primary.type === 'gradient') {
        return JSON.parse(JSON.stringify(primary)) as GradientPaint;
      }
      if (primary !== undefined && primary.type === 'solid') {
        return primary.color.toUpperCase();
      }
      const solid = node.fills.find((f) => f.type === 'solid');
      if (solid !== undefined && solid.type === 'solid') return solid.color.toUpperCase();
      return '#7C5CFF';
    }
    case 'stroke': {
      if (node.type === 'text' || node.type === 'group') return null;
      const primary = node.strokes[0];
      if (primary !== undefined) return primary.color.toUpperCase();
      return '#FFFFFF';
    }
    case 'strokeWidth': {
      if (node.type === 'text' || node.type === 'group') return null;
      return node.strokes[0]?.width ?? 0;
    }
    case 'shadow': {
      const ds = node.effects?.dropShadow;
      if (ds !== undefined) return { ...ds };
      return { color: '#000000', opacity: 0, x: 0, y: 4, blur: 0, visible: false };
    }
    case 'layerBlur': {
      const lb = node.effects?.layerBlur;
      return lb !== undefined && lb.visible ? Math.max(0, lb.radius) : 0;
    }
    case 'backgroundBlur': {
      const bb = node.effects?.backgroundBlur;
      return bb !== undefined && bb.visible ? Math.max(0, bb.radius) : 0;
    }
    case 'path': {
      if (node.type !== 'path') return null;
      return JSON.parse(JSON.stringify(node.contours)) as readonly PathContour[];
    }
    case 'textReveal': {
      if (node.type !== 'text') return null;
      return 100;
    }
    case 'letterSpacing': {
      if (node.type !== 'text') return null;
      return node.letterSpacing;
    }
    case 'trimStart': {
      if (node.type !== 'path') return null;
      return node.trimStart ?? 0;
    }
    case 'trimEnd': {
      if (node.type !== 'path') return null;
      return node.trimEnd ?? 100;
    }
    case 'trimOffset': {
      if (node.type !== 'path') return null;
      return node.trimOffset ?? 0;
    }
  }
}

function preservePathMirrors(node: SceneNode): SceneNode {
  if (node.type !== 'path') return node;
  return withPathMirrors(node as Omit<PathNode, 'points' | 'closed'>);
}

/** Applies ONLY a single `channel` value onto `node`, leaving every other Design property untouched! */
export function applyChannelValue(
  node: SceneNode,
  channel: MotionPropertyChannel,
  value: MotionChannelValue,
): SceneNode {
  switch (channel) {
    case 'x':
      if (typeof value !== 'number') return node;
      return preservePathMirrors({ ...node, position: { ...node.position, x: value } });
    case 'y':
      if (typeof value !== 'number') return node;
      return preservePathMirrors({ ...node, position: { ...node.position, y: value } });
    case 'width':
      if (typeof value !== 'number') return node;
      return preservePathMirrors({ ...node, size: { ...node.size, width: Math.max(0, value) } });
    case 'height':
      if (typeof value !== 'number') return node;
      return preservePathMirrors({ ...node, size: { ...node.size, height: Math.max(0, value) } });
    case 'rotation':
      if (typeof value !== 'number') return node;
      return preservePathMirrors({ ...node, rotation: value });
    case 'opacity':
      if (typeof value !== 'number') return node;
      return preservePathMirrors({ ...node, opacity: Math.max(0, Math.min(1, value)) });
    case 'cornerRadius':
      if (typeof value !== 'number') return node;
      return preservePathMirrors({ ...node, cornerRadius: Math.max(0, value) });
    case 'fill': {
      if (isGradientPaintValue(value)) {
        if (node.type === 'text') {
          const fallbackHex = value.stops[0]?.color ?? '#7C5CFF';
          return { ...node, color: fallbackHex } as TextNode;
        }
        const clonedGrad = JSON.parse(JSON.stringify(value)) as GradientPaint;
        if (node.fills.length === 0) {
          return preservePathMirrors({ ...node, fills: [clonedGrad] });
        }
        return preservePathMirrors({
          ...node,
          fills: [clonedGrad, ...node.fills.slice(1)],
        });
      }
      if (typeof value !== 'string') return node;
      if (node.type === 'text') {
        return { ...node, color: value } as TextNode;
      }
      if (node.fills.length === 0) {
        return preservePathMirrors({
          ...node,
          fills: [{ type: 'solid', color: value, opacity: 1 }],
        });
      }
      const first = node.fills[0]!;
      const nextFirst =
        first.type === 'solid'
          ? { ...first, color: value }
          : { type: 'solid' as const, color: value, opacity: first.opacity ?? 1 };
      return preservePathMirrors({ ...node, fills: [nextFirst, ...node.fills.slice(1)] });
    }
    case 'stroke': {
      if (typeof value !== 'string' || node.type === 'text' || node.type === 'group') return node;
      if (node.strokes.length === 0) {
        return preservePathMirrors({
          ...node,
          strokes: [{ color: value, width: 2, align: 'center' }],
        });
      }
      const first = node.strokes[0]!;
      return preservePathMirrors({
        ...node,
        strokes: [{ ...first, color: value }, ...node.strokes.slice(1)],
      });
    }
    case 'strokeWidth': {
      if (typeof value !== 'number' || node.type === 'text' || node.type === 'group') return node;
      const width = Math.max(0, value);
      if (node.strokes.length === 0) {
        if (width <= 0.01) return node;
        return preservePathMirrors({
          ...node,
          strokes: [{ color: '#FFFFFF', width, align: 'center' }],
        });
      }
      const first = node.strokes[0]!;
      return preservePathMirrors({
        ...node,
        strokes: [{ ...first, width }, ...node.strokes.slice(1)],
      });
    }
    case 'shadow': {
      if (!isDropShadowValue(value)) return node;
      const nextEffects = {
        ...(node.effects ?? {}),
        dropShadow: { ...value },
      };
      return preservePathMirrors({ ...node, effects: nextEffects });
    }
    case 'layerBlur': {
      if (typeof value !== 'number') return node;
      const radius = Math.max(0, value);
      const nextEffects = {
        ...(node.effects ?? {}),
        layerBlur: { radius, visible: radius > 0.05 },
      };
      return preservePathMirrors({ ...node, effects: nextEffects });
    }
    case 'backgroundBlur': {
      if (typeof value !== 'number') return node;
      const radius = Math.max(0, value);
      const prevBg = node.effects?.backgroundBlur;
      const nextEffects = {
        ...(node.effects ?? {}),
        backgroundBlur: {
          ...(prevBg ?? {}),
          radius,
          visible: radius > 0.05,
        },
      };
      return preservePathMirrors({ ...node, effects: nextEffects });
    }
    case 'path': {
      if (node.type !== 'path' || !isPathContoursValue(value)) return node;
      return withPathMirrors({
        ...node,
        contours: JSON.parse(JSON.stringify(value)) as readonly PathContour[],
      } as Omit<PathNode, 'points' | 'closed'>);
    }
    case 'textReveal': {
      if (node.type !== 'text' || typeof value !== 'number') return node;
      const pct = Math.max(0, Math.min(100, value));
      if (pct >= 99.9) return node;
      const chars = Array.from(node.text);
      const visibleCount = Math.round((chars.length * pct) / 100);
      return { ...node, text: chars.slice(0, visibleCount).join('') } as TextNode;
    }
    case 'letterSpacing': {
      if (node.type !== 'text' || typeof value !== 'number') return node;
      return { ...node, letterSpacing: value } as TextNode;
    }
    case 'trimStart': {
      if (node.type !== 'path' || typeof value !== 'number') return node;
      return { ...node, trimStart: Math.max(0, Math.min(100, value)) } as PathNode;
    }
    case 'trimEnd': {
      if (node.type !== 'path' || typeof value !== 'number') return node;
      return { ...node, trimEnd: Math.max(0, Math.min(100, value)) } as PathNode;
    }
    case 'trimOffset': {
      if (node.type !== 'path' || typeof value !== 'number') return node;
      return { ...node, trimOffset: Number.isFinite(value) ? value : 0 } as PathNode;
    }
  }
}

/** Interpolates two channel values cleanly (supports spring overshoot on numeric channels!). */
export function interpolateChannelValues(
  channel: MotionPropertyChannel,
  from: MotionChannelValue,
  to: MotionChannelValue,
  easedT: number,
): MotionChannelValue {
  if (typeof from === 'number' && typeof to === 'number') {
    if (channel === 'textReveal' || channel === 'trimStart' || channel === 'trimEnd') {
      const f = Math.max(0, Math.min(100, from));
      const t = Math.max(0, Math.min(100, to));
      return Math.max(0, Math.min(100, f + (t - f) * easedT));
    }
    const v = from + (to - from) * easedT;
    if (channel === 'opacity') return Math.max(0, Math.min(1, v));
    if (
      channel === 'width' ||
      channel === 'height' ||
      channel === 'cornerRadius' ||
      channel === 'strokeWidth' ||
      channel === 'layerBlur' ||
      channel === 'backgroundBlur'
    ) {
      return Math.max(0, v);
    }
    return v;
  }
  if (channel === 'stroke' && typeof from === 'string' && typeof to === 'string') {
    const ct = Math.max(0, Math.min(1, easedT));
    return lerpColorString(from, to, ct);
  }
  if (channel === 'fill') {
    const ct = Math.max(0, Math.min(1, easedT));
    if (typeof from === 'string' && typeof to === 'string') {
      return lerpColorString(from, to, ct);
    }
    if (isGradientPaintValue(from) && isGradientPaintValue(to)) {
      return lerpGradientPaint(from, to, ct);
    }
    if (typeof from === 'string' && isGradientPaintValue(to)) {
      if (ct <= 0) return from.toUpperCase();
      return lerpGradientPaint(solidToMatchingGradient(from, to), to, ct);
    }
    if (isGradientPaintValue(from) && typeof to === 'string') {
      if (ct >= 1) return to.toUpperCase();
      return lerpGradientPaint(from, solidToMatchingGradient(to, from), ct);
    }
  }
  if (channel === 'shadow' && isDropShadowValue(from) && isDropShadowValue(to)) {
    const ct = Math.max(0, Math.min(1, easedT));
    const fromOp = from.visible ? from.opacity : 0;
    const toOp = to.visible ? to.opacity : 0;
    const opacity = Math.max(0, Math.min(1, fromOp + (toOp - fromOp) * ct));
    return {
      color: lerpColorString(from.color, to.color, ct),
      opacity,
      x: from.x + (to.x - from.x) * easedT,
      y: from.y + (to.y - from.y) * easedT,
      blur: Math.max(0, from.blur + (to.blur - from.blur) * easedT),
      visible: opacity > 0.002 || (from.visible && to.visible),
    };
  }
  if (channel === 'path' && isPathContoursValue(from) && isPathContoursValue(to)) {
    return interpolatePathContours(from, to, Math.max(0, Math.min(1, easedT)));
  }
  return easedT < 0.5 ? cloneChannelValue(from) : cloneChannelValue(to);
}

/** Sorts a channel's keyframes ascending by `timeMs`. */
export function sortChannelKeyframes(
  keyframes: readonly MotionChannelKeyframe[],
): readonly MotionChannelKeyframe[] {
  let alreadySorted = true;
  let prevTime = -1;
  for (let i = 0; i < keyframes.length; i++) {
    const t = keyframes[i]!.timeMs;
    if (t < 0 || !Number.isInteger(t) || t < prevTime) {
      alreadySorted = false;
      break;
    }
    prevTime = t;
  }
  if (alreadySorted) return keyframes;
  return [...keyframes]
    .map((kf) => ({ ...kf, timeMs: Math.max(0, Math.round(kf.timeMs)) }))
    .sort((a, b) => a.timeMs - b.timeMs);
}

/** Maximum timestamp across all channel tracks in a clip. */
export function channelTracksDurationMs(tracks: readonly MotionChannelTrack[] | undefined): number {
  if (tracks === undefined || tracks.length === 0) return 0;
  let maxMs = 0;
  for (const track of tracks) {
    for (const kf of track.keyframes) {
      if (kf.timeMs > maxMs) maxMs = kf.timeMs;
    }
  }
  return maxMs;
}

/** Samples a single `MotionChannelTrack` at `timeMs`. */
export function sampleChannelTrackAtTime(
  track: MotionChannelTrack,
  timeMs: number,
  ignoreEasing = false,
): MotionChannelValue | null {
  if (track.keyframes.length === 0) return null;
  const sorted = sortChannelKeyframes(track.keyframes);
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  if (sorted.length === 1 || timeMs <= first.timeMs) {
    return cloneChannelValue(first.value);
  }
  if (timeMs >= last.timeMs) {
    return cloneChannelValue(last.value);
  }
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    if (timeMs >= a.timeMs && timeMs <= b.timeMs) {
      const span = b.timeMs - a.timeMs;
      if (span <= 0) return cloneChannelValue(b.value);
      if (a.hold === true && timeMs < b.timeMs) {
        return cloneChannelValue(a.value);
      }
      const rawT = (timeMs - a.timeMs) / span;
      const easedT = ignoreEasing ? rawT : evaluateChannelKeyframeCurve(b, rawT, span);
      return interpolateChannelValues(track.channel, a.value, b.value, easedT);
    }
  }
  return cloneChannelValue(last.value);
}

/**
 * Evaluates a set of non-destructive `MotionChannelTrack`s at `timeMs` and overlays ONLY
 * the explicitly keyed channels onto `sceneNodes`.
 *
 * - Every un-keyed property (and every un-keyed layer) passes through 100% live from Design!
 * - For the animated `rootId` itself, `x` and `y` channels apply as delta relative to the
 *   first keyframe so moving/duplicating an animated component anywhere on an artboard never
 *   snaps it back to its authored origin.
 */
export function evaluateChannelTracksAtTime(
  sceneNodes: NodeMap,
  rootId: NodeId,
  tracks: readonly MotionChannelTrack[],
  timeMs: number,
  options: {
    readonly ignoreEasing?: boolean;
    readonly relativeRootPosition?: boolean;
    /**
     * When true (used for secondary interactive overlay clips like `hover`/`press`
     * layered on top of an already-animated base clip like `click`/`auto`), numeric
     * transform channels (`x`, `y`, `width`, `height`, `rotation`) blend additively
     * as `current + (sampled - firstKeyframeValue)` so hovering a Click-toggled knob
     * scales/lifts in place instead of snapping back to its Design coordinates!
     */
    readonly additiveTransformOverlay?: boolean;
    /**
     * When true (live Present / EcoFlow playback on forward interactive clips),
     * if the user later moved or flipped an animated layer in Design so its live
     * resting value differs from the authored 0ms keyframe, smoothly anchor the
     * animation to the live Design value (inverting the delta if Design now sits
     * on the clip's end value, or offsetting by delta otherwise) so clicking never
     * causes a jarring snap/reset glitch!
     */
    readonly anchorToDesign?: boolean;
    /**
     * Explicit origin values for `rootId`'s `x`/`y` when evaluating a `reverse` (Return) track
     * so root delta offsets against the Forward resting start instead of the Return start pose.
     */
    readonly relativeRootOrigin?: Readonly<Partial<Record<'x' | 'y', number>>> | undefined;
    /** When true, falls back to the track's final keyframe (destination back to rest) for root `x`/`y`. */
    readonly isReverseTrack?: boolean;
  } = {},
): NodeMap {
  if (tracks.length === 0) return sceneNodes;
  let mutated = false;
  const result: Record<NodeId, SceneNode> = { ...sceneNodes };
  const relativeRoot = options.relativeRootPosition !== false;
  const additiveOverlay = options.additiveTransformOverlay === true;
  const anchorToDesign = options.anchorToDesign === true;
  const relativeRootOrigin = options.relativeRootOrigin;
  const isReverseTrack = options.isReverseTrack === true;

  // Pre-compute curved Spatial Bezier positions when a layer carries non-zero spatialIn/spatialOut handles.
  const tracksByNode = new Map<NodeId, MotionChannelTrack[]>();
  for (const tr of tracks) {
    if (tr.muted === true || tr.keyframes.length === 0) continue;
    const list = tracksByNode.get(tr.nodeId) ?? [];
    list.push(tr);
    tracksByNode.set(tr.nodeId, list);
  }
  const spatialPosByNode = new Map<NodeId, { readonly x: number; readonly y: number; readonly originX: number; readonly originY: number }>();
  for (const [nid, nodeTracks] of tracksByNode.entries()) {
    const current = result[nid];
    if (current === undefined) continue;
    const xTr = nodeTracks.find((t) => t.channel === 'x');
    const yTr = nodeTracks.find((t) => t.channel === 'y');
    if (xTr === undefined && yTr === undefined) continue;
    if (!trackHasSpatialHandles(xTr, yTr)) continue;
    const sp = sampleSpatialPositionAndTangent(
      xTr,
      yTr,
      timeMs,
      current.position.x,
      current.position.y,
      options.ignoreEasing === true,
    );
    if (sp !== null && sp.hasCurve) {
      const xSorted = xTr !== undefined ? sortChannelKeyframes(xTr.keyframes) : [];
      const ySorted = yTr !== undefined ? sortChannelKeyframes(yTr.keyframes) : [];
      const originX =
        relativeRootOrigin?.x ??
        (isReverseTrack ? xSorted[xSorted.length - 1]?.value : xSorted[0]?.value);
      const originY =
        relativeRootOrigin?.y ??
        (isReverseTrack ? ySorted[ySorted.length - 1]?.value : ySorted[0]?.value);
      spatialPosByNode.set(nid, {
        x: sp.x,
        y: sp.y,
        originX: typeof originX === 'number' ? originX : current.position.x,
        originY: typeof originY === 'number' ? originY : current.position.y,
      });
    }
  }

  for (const track of tracks) {
    if (track.muted === true || track.keyframes.length === 0) continue;
    const current = result[track.nodeId];
    if (current === undefined) continue;
    const spOverride =
      (track.channel === 'x' || track.channel === 'y') ? spatialPosByNode.get(track.nodeId) : undefined;
    const sampled =
      spOverride !== undefined
        ? (track.channel === 'x' ? spOverride.x : spOverride.y)
        : sampleChannelTrackAtTime(track, timeMs, options.ignoreEasing === true);
    if (sampled === null) continue;

    let appliedValue: MotionChannelValue = sampled;
    const isTransformNumeric =
      typeof sampled === 'number' &&
      (track.channel === 'x' ||
        track.channel === 'y' ||
        track.channel === 'width' ||
        track.channel === 'height' ||
        track.channel === 'rotation');

    if (additiveOverlay && isTransformNumeric) {
      const firstVal = sortChannelKeyframes(track.keyframes)[0]?.value;
      if (typeof firstVal === 'number') {
        const delta = sampled - firstVal;
        const baseVal =
          track.channel === 'x'
            ? current.position.x
            : track.channel === 'y'
              ? current.position.y
              : track.channel === 'width'
                ? current.size.width
                : track.channel === 'height'
                  ? current.size.height
                  : current.rotation;
        appliedValue =
          track.channel === 'width' || track.channel === 'height'
            ? Math.max(0, baseVal + delta)
            : baseVal + delta;
      }
    } else if (
      relativeRoot &&
      track.nodeId === rootId &&
      (track.channel === 'x' || track.channel === 'y') &&
      typeof sampled === 'number'
    ) {
      const sorted = sortChannelKeyframes(track.keyframes);
      const explicitOrigin = relativeRootOrigin?.[track.channel];
      const fallbackOrigin = isReverseTrack
        ? sorted[sorted.length - 1]?.value
        : sorted[0]?.value;
      const originVal = typeof explicitOrigin === 'number' ? explicitOrigin : fallbackOrigin;
      if (typeof originVal === 'number') {
        const baseCoord = track.channel === 'x' ? current.position.x : current.position.y;
        appliedValue = baseCoord + (sampled - originVal);
      }
    } else if (anchorToDesign && isTransformNumeric) {
      const sorted = sortChannelKeyframes(track.keyframes);
      const firstVal = sorted[0]?.value;
      const lastVal = sorted[sorted.length - 1]?.value;
      if (typeof firstVal === 'number' && typeof lastVal === 'number') {
        const baseVal =
          track.channel === 'x'
            ? current.position.x
            : track.channel === 'y'
              ? current.position.y
              : track.channel === 'width'
                ? current.size.width
                : track.channel === 'height'
                  ? current.size.height
                  : current.rotation;
        const driftFromStart = Math.abs(baseVal - firstVal);
        if (driftFromStart > 1.5) {
          const span = Math.abs(lastVal - firstVal);
          const nearEnd = span > 2 && Math.abs(baseVal - lastVal) <= Math.max(2, span * 0.15);
          const delta = sampled - firstVal;
          const nextVal = nearEnd ? baseVal - delta : baseVal + delta;
          appliedValue =
            track.channel === 'width' || track.channel === 'height'
              ? Math.max(0, nextVal)
              : nextVal;
        }
      }
    }

    result[track.nodeId] = applyChannelValue(current, track.channel, appliedValue);
    mutated = true;
  }

  return mutated ? result : sceneNodes;
}

// ------------------------------------------------------------------ Auto-Key Diff Engine

export interface ChannelDiffEntry {
  readonly nodeId: NodeId;
  readonly channel: MotionPropertyChannel;
  readonly beforeValue: MotionChannelValue;
  readonly afterValue: MotionChannelValue;
}

function channelValuesEqual(a: MotionChannelValue | null, b: MotionChannelValue | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (typeof a === 'number' && typeof b === 'number') {
    return Math.abs(a - b) < 1e-4;
  }
  if (typeof a === 'string' && typeof b === 'string') {
    return a.trim().toLowerCase() === b.trim().toLowerCase();
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Compares `beforeNode` and `afterNode` and returns ONLY the property channels that actually
 * changed — powering true After Effects / Blender Auto-Key recording!
 */
export function diffNodeToChannelPatches(
  beforeNode: SceneNode,
  afterNode: SceneNode,
): readonly ChannelDiffEntry[] {
  const diffs: ChannelDiffEntry[] = [];
  for (const channel of MOTION_PROPERTY_CHANNELS) {
    const beforeVal = extractChannelValue(beforeNode, channel);
    const afterVal = extractChannelValue(afterNode, channel);
    if (beforeVal === null || afterVal === null) continue;
    if (!channelValuesEqual(beforeVal, afterVal)) {
      diffs.push({
        nodeId: afterNode.id,
        channel,
        beforeValue: cloneChannelValue(beforeVal),
        afterValue: cloneChannelValue(afterVal),
      });
    }
  }
  return diffs;
}

const RETURN_TO_REST_CHANNELS_BY_LABEL: Readonly<
  Record<string, readonly MotionPropertyChannel[]>
> = {
  Move: ['x', 'y'],
  Resize: ['x', 'y', 'width', 'height'],
  Scale: ['x', 'y', 'width', 'height'],
  Rotate: ['rotation'],
  'Change corner radius': ['cornerRadius'],
  'Edit path': ['path'],
  'Insert anchor': ['path'],
  'Delete anchor': ['path'],
  'Toggle anchor': ['path'],
  'Change Line': ['x', 'y', 'width', 'height', 'rotation'],
};

/** Maps store NodePatch field names to the EcoMotion property channels they write. */
export function patchFieldsToMotionChannels(
  fields: readonly string[],
): ReadonlySet<MotionPropertyChannel> {
  const out = new Set<MotionPropertyChannel>();
  for (const field of fields) {
    switch (field) {
      case 'position':
        out.add('x');
        out.add('y');
        break;
      case 'size':
        out.add('width');
        out.add('height');
        break;
      case 'rotation':
        out.add('rotation');
        break;
      case 'opacity':
        out.add('opacity');
        break;
      case 'fill':
      case 'fills':
      case 'color':
        out.add('fill');
        break;
      case 'strokes':
        out.add('stroke');
        out.add('strokeWidth');
        break;
      case 'letterSpacing':
        out.add('letterSpacing');
        break;
      case 'cornerRadius':
      case 'cornerRadii':
        out.add('cornerRadius');
        break;
      case 'effects':
        out.add('shadow');
        out.add('layerBlur');
        out.add('backgroundBlur');
        break;
      case 'contours':
      case 'points':
      case 'closed':
        out.add('path');
        break;
      case 'trimStart':
        out.add('trimStart');
        break;
      case 'trimEnd':
        out.add('trimEnd');
        break;
      case 'trimOffset':
        out.add('trimOffset');
        break;
      default:
        break;
    }
  }
  return out;
}

export interface AutoKeyChannelPlan {
  readonly channelsToKey: readonly ChannelDiffEntry[];
  readonly channelsToRestore: readonly MotionPropertyChannel[];
}

/**
 * Pure Auto-Key planner for EcoMotion mutations:
 * - When `writtenFields` is provided (all store update/updateMany/setPositions commits),
 *   evaluates ONLY the channels actually written by the gesture against the live evaluated
 *   `prevRenderNode` at `playheadMs` — preventing partial writes (such as Bezier handle edits
 *   or single-node rotations) from ever falsely keying untouched resting Design axes back to 0ms.
 * - Prevents spurious keyframes on axes carried along unchanged from `prevRenderNode` (e.g.
 *   dragging the right anchor of an X-animated shape keeps `Position X` untouched), while still
 *   restoring resting Design for any animated channel temporarily overwritten by the gesture.
 * - Detects returning any written channel back onto its exact resting Design value at `> 0ms`.
 * - Records changed channels at BOTH `0ms` and `> 0ms` when `autoKeyArmed` is true.
 */
export function computeAutoKeyChannelPlan(params: {
  readonly prevNode: SceneNode;
  readonly nextNode: SceneNode;
  readonly prevRenderNode?: SceneNode | undefined;
  readonly writtenFields?: readonly string[] | undefined;
  readonly baseLabel: string;
  readonly playheadMs: number;
  readonly autoKeyArmed: boolean;
  readonly animatedChannels: ReadonlySet<MotionPropertyChannel>;
  /** Active timeline track (`forward` vs `reverse`). Return edits MUST always restore resting Design even at 0ms. */
  readonly track?: 'forward' | 'reverse' | undefined;
}): AutoKeyChannelPlan {
  const {
    prevNode,
    nextNode,
    prevRenderNode,
    writtenFields,
    baseLabel,
    playheadMs,
    autoKeyArmed,
    animatedChannels,
    track = 'forward',
  } = params;

  const isReverse = track === 'reverse';
  const evalNode =
    (playheadMs > 0 || isReverse) && prevRenderNode !== undefined ? prevRenderNode : prevNode;
  const channelsToKey: ChannelDiffEntry[] = [];
  const channelsToRestore: MotionPropertyChannel[] = [];

  if (writtenFields !== undefined) {
    const writtenChannels = patchFieldsToMotionChannels(writtenFields);
    for (const ch of MOTION_PROPERTY_CHANNELS) {
      if (!writtenChannels.has(ch)) continue;
      const baseVal = extractChannelValue(prevNode, ch);
      const evalVal = extractChannelValue(evalNode, ch);
      const nextVal = extractChannelValue(nextNode, ch);
      if (baseVal === null || evalVal === null || nextVal === null) continue;

      const changedFromEval = !channelValuesEqual(evalVal, nextVal);
      const differsFromBase = !channelValuesEqual(baseVal, nextVal);
      const isAlreadyAnimated = animatedChannels.has(ch);

      if (playheadMs <= 0 && !isReverse) {
        if (changedFromEval && (isAlreadyAnimated || autoKeyArmed)) {
          channelsToKey.push({
            nodeId: nextNode.id,
            channel: ch,
            beforeValue: cloneChannelValue(baseVal),
            afterValue: cloneChannelValue(nextVal),
          });
        }
      } else if (changedFromEval) {
        if (isAlreadyAnimated || autoKeyArmed) {
          channelsToKey.push({
            nodeId: nextNode.id,
            channel: ch,
            beforeValue: cloneChannelValue(baseVal),
            afterValue: cloneChannelValue(nextVal),
          });
          channelsToRestore.push(ch);
        } else if (isReverse && differsFromBase) {
          // Unarmed drag on Return track must never silently mutate resting artboard coordinates.
          channelsToRestore.push(ch);
        }
      } else if (differsFromBase && isAlreadyAnimated) {
        // Gesture carried an unchanged evaluated value (e.g. refitPathBox passing evaluated X)
        // into the resting store — restore resting Design without keying a redundant keyframe.
        channelsToRestore.push(ch);
      }
    }
    return { channelsToKey, channelsToRestore };
  }

  // Fallback path when caller does not supply `writtenFields` (e.g. expanded layout commits or legacy tests)
  const nodeDiffs: ChannelDiffEntry[] = [];
  for (const d of diffNodeToChannelPatches(prevNode, nextNode)) {
    const evalVal = extractChannelValue(evalNode, d.channel);
    if (playheadMs > 0 && evalVal !== null && channelValuesEqual(evalVal, d.afterValue)) {
      if (animatedChannels.has(d.channel)) {
        channelsToRestore.push(d.channel);
      }
      continue;
    }
    nodeDiffs.push(d);
  }

  // Handle dragging/resizing/rotating/morphing back onto the exact resting Design value at playhead > 0ms
  if (playheadMs > 0 && prevRenderNode !== undefined) {
    const candidateChannels = RETURN_TO_REST_CHANNELS_BY_LABEL[baseLabel];
    if (candidateChannels !== undefined) {
      for (const ch of candidateChannels) {
        if (nodeDiffs.some((d) => d.channel === ch)) continue;
        const prevRenderVal = extractChannelValue(prevRenderNode, ch);
        const nextVal = extractChannelValue(nextNode, ch);
        const baseVal = extractChannelValue(prevNode, ch);
        if (prevRenderVal === null || nextVal === null || baseVal === null) continue;
        if (!channelValuesEqual(prevRenderVal, nextVal)) {
          nodeDiffs.push({
            nodeId: nextNode.id,
            channel: ch,
            beforeValue: cloneChannelValue(baseVal),
            afterValue: cloneChannelValue(nextVal),
          });
        }
      }
    }
  }

  for (const d of nodeDiffs) {
    const isAlreadyAnimated = animatedChannels.has(d.channel);
    if (playheadMs <= 0 && !isReverse) {
      if (isAlreadyAnimated || autoKeyArmed) {
        channelsToKey.push(d);
      }
    } else if (isAlreadyAnimated || autoKeyArmed) {
      channelsToKey.push(d);
      channelsToRestore.push(d.channel);
    } else if (isReverse) {
      channelsToRestore.push(d.channel);
    }
  }

  return { channelsToKey, channelsToRestore };
}

/**
 * Builds a surgical resting-state restoration patch ONLY for `channels`, preserving any
 * sibling Design edits on un-restored axes (e.g. restoring `x` without clobbering `y`,
 * restoring `TextNode.color` for `fill`, and restoring `PathNode.points` alongside `contours`).
 */
export function buildRestingPatchForChannels(
  prevNode: SceneNode,
  nextNode: SceneNode,
  channels: readonly MotionPropertyChannel[],
): NodePatch {
  const chSet = new Set(channels);
  const patch: Record<string, unknown> = {};

  if (chSet.has('x') || chSet.has('y')) {
    patch.position = {
      x: chSet.has('x') ? prevNode.position.x : nextNode.position.x,
      y: chSet.has('y') ? prevNode.position.y : nextNode.position.y,
    };
  }
  if (chSet.has('width') || chSet.has('height')) {
    patch.size = {
      width: chSet.has('width') ? prevNode.size.width : nextNode.size.width,
      height: chSet.has('height') ? prevNode.size.height : nextNode.size.height,
    };
  }
  if (chSet.has('rotation')) {
    patch.rotation = prevNode.rotation;
  }
  if (chSet.has('opacity')) {
    patch.opacity = prevNode.opacity;
  }
  if (chSet.has('fill')) {
    if (prevNode.type === 'text') {
      patch.color = prevNode.color;
    } else {
      if ('fill' in prevNode) patch.fill = prevNode.fill;
      if ('fills' in prevNode) patch.fills = prevNode.fills;
    }
  }
  if (chSet.has('cornerRadius')) {
    if ('cornerRadius' in prevNode) patch.cornerRadius = prevNode.cornerRadius;
    if ('cornerRadii' in prevNode) patch.cornerRadii = prevNode.cornerRadii;
  }
  if (chSet.has('shadow') || chSet.has('layerBlur') || chSet.has('backgroundBlur')) {
    const nextEffects: Record<string, unknown> = { ...(nextNode.effects ?? {}) };
    if (chSet.has('shadow')) {
      if (prevNode.effects?.dropShadow !== undefined) {
        nextEffects.dropShadow = prevNode.effects.dropShadow;
      } else {
        delete nextEffects.dropShadow;
      }
    }
    if (chSet.has('layerBlur')) {
      if (prevNode.effects?.layerBlur !== undefined) {
        nextEffects.layerBlur = prevNode.effects.layerBlur;
      } else {
        delete nextEffects.layerBlur;
      }
    }
    if (chSet.has('backgroundBlur')) {
      if (prevNode.effects?.backgroundBlur !== undefined) {
        nextEffects.backgroundBlur = prevNode.effects.backgroundBlur;
      } else {
        delete nextEffects.backgroundBlur;
      }
    }
    patch.effects = Object.keys(nextEffects).length > 0 ? nextEffects : undefined;
  }
  if (chSet.has('stroke') || chSet.has('strokeWidth')) {
    if (chSet.has('stroke') && chSet.has('strokeWidth')) {
      patch.strokes = prevNode.strokes;
    } else if (prevNode.strokes.length === 0) {
      patch.strokes = prevNode.strokes;
    } else {
      const prevFirst = prevNode.strokes[0]!;
      const nextFirst = nextNode.strokes[0] ?? prevFirst;
      patch.strokes = [
        {
          ...nextFirst,
          color: chSet.has('stroke') ? prevFirst.color : nextFirst.color,
          width: chSet.has('strokeWidth') ? prevFirst.width : nextFirst.width,
        },
        ...nextNode.strokes.slice(1),
      ];
    }
  }
  if (chSet.has('letterSpacing') && prevNode.type === 'text') {
    patch.letterSpacing = prevNode.letterSpacing;
  }
  if (chSet.has('path') && prevNode.type === 'path') {
    patch.contours = prevNode.contours;
    if (prevNode.contours[0] !== undefined) {
      patch.points = prevNode.contours[0].points;
    }
  }

  return patch as NodePatch;
}

// ------------------------------------------------------------------ Immutable Track Mutations

/**
 * Inserts or updates a keyframe at `timeMs` (snapping within 5ms to existing keyframe)
 * on `(nodeId, channel)`. If creating a brand-new track at `timeMs > 0` and `seedBaseValue`
 * is provided, seeds a base keyframe at `0ms` automatically so motion interpolates immediately!
 */
export function upsertChannelKeyframe(
  tracks: readonly MotionChannelTrack[],
  params: {
    readonly nodeId: NodeId;
    readonly channel: MotionPropertyChannel;
    readonly timeMs: number;
    readonly value: MotionChannelValue;
    readonly easing?: PrototypeEasing;
    readonly bezier?: readonly [number, number, number, number];
    readonly spring?: MotionSpringConfig;
    readonly spatialIn?: { readonly x: number; readonly y: number };
    readonly spatialOut?: { readonly x: number; readonly y: number };
    readonly hold?: boolean;
    readonly seedBaseValue?: MotionChannelValue;
    /** Optional return-anchor timestamp (> timeMs) to preserve an already-authored end pose. */
    readonly seedReturnTimeMs?: number;
  },
): { readonly tracks: readonly MotionChannelTrack[]; readonly keyframeId: string } {
  const timeMs = Math.max(0, Math.round(params.timeMs));
  const existingIdx = tracks.findIndex(
    (t) => t.nodeId === params.nodeId && t.channel === params.channel,
  );

  if (existingIdx < 0) {
    const nextKfs: MotionChannelKeyframe[] = [];
    if (timeMs > 0 && params.seedBaseValue !== undefined) {
      nextKfs.push({
        id: createId('ckf'),
        timeMs: 0,
        value: cloneChannelValue(params.seedBaseValue),
        easing: 'ease-out',
      });
    }
    const createdId = createId('ckf');
    nextKfs.push({
      id: createdId,
      timeMs,
      value: cloneChannelValue(params.value),
      easing: params.easing ?? 'ease-out',
      ...(params.bezier !== undefined ? { bezier: params.bezier } : {}),
      ...(params.spring !== undefined ? { spring: params.spring } : {}),
      ...(params.spatialIn !== undefined ? { spatialIn: params.spatialIn } : {}),
      ...(params.spatialOut !== undefined ? { spatialOut: params.spatialOut } : {}),
      ...(params.hold === true ? { hold: true } : {}),
    });
    if (
      timeMs > 0 &&
      params.seedBaseValue !== undefined &&
      params.seedReturnTimeMs !== undefined &&
      params.seedReturnTimeMs > timeMs + 5
    ) {
      nextKfs.push({
        id: createId('ckf'),
        timeMs: Math.round(params.seedReturnTimeMs),
        value: cloneChannelValue(params.seedBaseValue),
        easing: 'ease-out',
      });
    } else if (
      timeMs === 0 &&
      params.seedBaseValue !== undefined &&
      params.seedReturnTimeMs !== undefined &&
      params.seedReturnTimeMs > 5 &&
      !channelValuesEqual(params.value, params.seedBaseValue)
    ) {
      // Authoring a brand-new Return (reverse) channel track at 0ms automatically seeds its
      // resting destination keyframe at `seedReturnTimeMs` so the layer never stays trapped!
      nextKfs.push({
        id: createId('ckf'),
        timeMs: Math.round(params.seedReturnTimeMs),
        value: cloneChannelValue(params.seedBaseValue),
        easing: 'ease-out',
      });
    }
    const newTrack: MotionChannelTrack = {
      id: createId('trk'),
      nodeId: params.nodeId,
      channel: params.channel,
      keyframes: sortChannelKeyframes(nextKfs),
    };
    return { tracks: [...tracks, newTrack], keyframeId: createdId };
  }

  const target = tracks[existingIdx]!;
  const near = target.keyframes.find((k) => Math.abs(k.timeMs - timeMs) <= 5);
  let keyframeId: string;
  let nextKfs: readonly MotionChannelKeyframe[];
  if (near !== undefined) {
    keyframeId = near.id;
    nextKfs = sortChannelKeyframes(
      target.keyframes.map((k) =>
        k.id !== near.id
          ? k
          : {
              ...k,
              timeMs,
              value: cloneChannelValue(params.value),
              ...(params.easing !== undefined ? { easing: params.easing } : {}),
              ...(params.bezier !== undefined ? { bezier: params.bezier } : {}),
              ...(params.spring !== undefined ? { spring: params.spring } : {}),
              ...(params.spatialIn !== undefined ? { spatialIn: params.spatialIn } : {}),
              ...(params.spatialOut !== undefined ? { spatialOut: params.spatialOut } : {}),
              ...(params.hold !== undefined
                ? params.hold
                  ? { hold: true }
                  : { hold: undefined }
                : {}),
            },
      ),
    );
  } else {
    keyframeId = createId('ckf');
    nextKfs = sortChannelKeyframes([
      ...target.keyframes,
      {
        id: keyframeId,
        timeMs,
        value: cloneChannelValue(params.value),
        easing: params.easing ?? 'ease-out',
        ...(params.bezier !== undefined ? { bezier: params.bezier } : {}),
        ...(params.spring !== undefined ? { spring: params.spring } : {}),
        ...(params.spatialIn !== undefined ? { spatialIn: params.spatialIn } : {}),
        ...(params.spatialOut !== undefined ? { spatialOut: params.spatialOut } : {}),
        ...(params.hold === true ? { hold: true } : {}),
      },
    ]);
  }

  const updated = tracks.map((t, i) => (i === existingIdx ? { ...t, keyframes: nextKfs } : t));
  return { tracks: updated, keyframeId };
}

// ------------------------------------------------------------------ Spatial Bezier & Pivot Helpers

function isNonZeroVec(v: { readonly x: number; readonly y: number } | undefined): boolean {
  return v !== undefined && (Math.abs(v.x) > 0.01 || Math.abs(v.y) > 0.01);
}

/** Returns true when either `xTrack` or `yTrack` carries a non-zero spatial Bezier handle. */
export function trackHasSpatialHandles(
  xTrack: MotionChannelTrack | undefined,
  yTrack: MotionChannelTrack | undefined,
): boolean {
  const check = (tr: MotionChannelTrack | undefined) =>
    tr !== undefined && tr.keyframes.some((k) => isNonZeroVec(k.spatialIn) || isNonZeroVec(k.spatialOut));
  return check(xTrack) || check(yTrack);
}

/** Resolves the spatial in/out handle offsets stored at `timeMs` (checking `xTrack` first, then `yTrack`). */
export function getSpatialTangentsAtTime(
  xTrack: MotionChannelTrack | undefined,
  yTrack: MotionChannelTrack | undefined,
  timeMs: number,
): {
  readonly spatialIn?: { readonly x: number; readonly y: number } | undefined;
  readonly spatialOut?: { readonly x: number; readonly y: number } | undefined;
} {
  const xKf = xTrack?.keyframes.find((k) => Math.abs(k.timeMs - timeMs) <= 2);
  const yKf = yTrack?.keyframes.find((k) => Math.abs(k.timeMs - timeMs) <= 2);
  return {
    spatialIn: xKf?.spatialIn ?? yKf?.spatialIn,
    spatialOut: xKf?.spatialOut ?? yKf?.spatialOut,
  };
}

/**
 * Evaluates a cubic spatial Bézier segment `B(u)` and its exact analytical tangent `B'(u)`
 * between `p0` and `p3` using relative handle offsets `outTan` (from `p0`) and `inTan` (from `p3`).
 */
export function evaluateSpatialBezierSegment(
  p0: { readonly x: number; readonly y: number },
  p3: { readonly x: number; readonly y: number },
  outTan: { readonly x: number; readonly y: number } | undefined,
  inTan: { readonly x: number; readonly y: number } | undefined,
  u: number,
): { readonly x: number; readonly y: number; readonly dx: number; readonly dy: number } {
  const t = Number.isFinite(u) ? u : 0;
  const om = 1 - t;
  const p1x = p0.x + (outTan?.x ?? 0);
  const p1y = p0.y + (outTan?.y ?? 0);
  const p2x = p3.x + (inTan?.x ?? 0);
  const p2y = p3.y + (inTan?.y ?? 0);

  const x =
    om * om * om * p0.x +
    3 * om * om * t * p1x +
    3 * om * t * t * p2x +
    t * t * t * p3.x;
  const y =
    om * om * om * p0.y +
    3 * om * om * t * p1y +
    3 * om * t * t * p2y +
    t * t * t * p3.y;

  const dx =
    3 * om * om * (p1x - p0.x) +
    6 * om * t * (p2x - p1x) +
    3 * t * t * (p3.x - p2x);
  const dy =
    3 * om * om * (p1y - p0.y) +
    6 * om * t * (p2y - p1y) +
    3 * t * t * (p3.y - p2y);

  return { x, y, dx, dy };
}

/**
 * Samples a layer's combined `(x, y)` position AND exact trajectory tangent `(dx, dy)` at `timeMs`.
 * Automatically honors spatial Bézier handles (`spatialIn` / `spatialOut`) when present.
 */
export function sampleSpatialPositionAndTangent(
  xTrack: MotionChannelTrack | undefined,
  yTrack: MotionChannelTrack | undefined,
  timeMs: number,
  fallbackX: number,
  fallbackY: number,
  ignoreEasing = false,
): {
  readonly x: number;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
  readonly hasCurve: boolean;
} | null {
  if (xTrack === undefined && yTrack === undefined) return null;
  const stopSet = new Set<number>();
  xTrack?.keyframes.forEach((k) => stopSet.add(k.timeMs));
  yTrack?.keyframes.forEach((k) => stopSet.add(k.timeMs));
  const stops = [...stopSet].sort((a, b) => a - b);
  if (stops.length === 0) return null;

  const sampleLinearAxis = (tr: MotionChannelTrack | undefined, ms: number, fb: number): number => {
    if (tr === undefined) return fb;
    const v = sampleChannelTrackAtTime(tr, ms, ignoreEasing);
    return typeof v === 'number' && Number.isFinite(v) ? v : fb;
  };

  if (stops.length === 1) {
    const t0 = stops[0]!;
    return {
      x: sampleLinearAxis(xTrack, t0, fallbackX),
      y: sampleLinearAxis(yTrack, t0, fallbackY),
      dx: 0,
      dy: 0,
      hasCurve: false,
    };
  }

  const firstMs = stops[0]!;
  const lastMs = stops[stops.length - 1]!;
  let segIdx = 0;
  if (timeMs <= firstMs) {
    segIdx = 0;
  } else if (timeMs >= lastMs) {
    segIdx = stops.length - 2;
  } else {
    for (let i = 0; i < stops.length - 1; i++) {
      if (timeMs >= stops[i]! && timeMs <= stops[i + 1]!) {
        segIdx = i;
        break;
      }
    }
  }

  const t0 = stops[segIdx]!;
  const t1 = stops[segIdx + 1]!;
  const p0 = { x: sampleLinearAxis(xTrack, t0, fallbackX), y: sampleLinearAxis(yTrack, t0, fallbackY) };
  const p3 = { x: sampleLinearAxis(xTrack, t1, fallbackX), y: sampleLinearAxis(yTrack, t1, fallbackY) };
  const startKfX = xTrack?.keyframes.find((k) => Math.abs(k.timeMs - t0) <= 2);
  const startKfY = yTrack?.keyframes.find((k) => Math.abs(k.timeMs - t0) <= 2);
  if ((startKfX?.hold === true || startKfY?.hold === true) && timeMs < t1) {
    return {
      x: p0.x,
      y: p0.y,
      dx: 0,
      dy: 0,
      hasCurve: false,
    };
  }
  const tan0 = getSpatialTangentsAtTime(xTrack, yTrack, t0);
  const tan1 = getSpatialTangentsAtTime(xTrack, yTrack, t1);
  const hasCurve = isNonZeroVec(tan0.spatialOut) || isNonZeroVec(tan1.spatialIn);

  const span = Math.max(1e-6, t1 - t0);
  const rawT = Math.max(0, Math.min(1, (timeMs - t0) / span));
  const endKf =
    xTrack?.keyframes.find((k) => Math.abs(k.timeMs - t1) <= 2) ??
    yTrack?.keyframes.find((k) => Math.abs(k.timeMs - t1) <= 2);
  const easedU =
    ignoreEasing || endKf === undefined
      ? rawT
      : evaluateChannelKeyframeCurve(endKf, rawT, span);

  if (!hasCurve) {
    return {
      x: sampleLinearAxis(xTrack, timeMs, fallbackX),
      y: sampleLinearAxis(yTrack, timeMs, fallbackY),
      dx: p3.x - p0.x,
      dy: p3.y - p0.y,
      hasCurve: false,
    };
  }

  const res = evaluateSpatialBezierSegment(p0, p3, tan0.spatialOut, tan1.spatialIn, easedU);
  return { ...res, hasCurve: true };
}

/**
 * Compensates `node.position` so rotating `node` by `node.rotation` pivots EXACTLY around
 * normalized `anchorPoint` (`0..1`, where `{ x: 0.5, y: 0.5 }` is the box center used by `localMatrix`).
 */
export function applyPivotRotationCompensation(
  node: SceneNode,
  anchorPoint: { readonly x: number; readonly y: number } | undefined,
): SceneNode {
  if (anchorPoint === undefined) return node;
  const ax = Number.isFinite(anchorPoint.x) ? anchorPoint.x : 0.5;
  const ay = Number.isFinite(anchorPoint.y) ? anchorPoint.y : 0.5;
  if (Math.abs(ax - 0.5) < 1e-4 && Math.abs(ay - 0.5) < 1e-4) return node;
  const theta = node.rotation;
  if (!Number.isFinite(theta) || Math.abs(theta) < 1e-6) return node;

  const ox = (ax - 0.5) * node.size.width;
  const oy = (ay - 0.5) * node.size.height;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const rotOx = ox * cos - oy * sin;
  const rotOy = ox * sin + oy * cos;
  return {
    ...node,
    position: {
      x: node.position.x + (ox - rotOx),
      y: node.position.y + (oy - rotOy),
    },
  };
}

/** Removes a single keyframe from a channel track (drops the track if 0 keyframes remain). */
export function removeChannelKeyframe(
  tracks: readonly MotionChannelTrack[],
  trackId: string,
  keyframeId: string,
): readonly MotionChannelTrack[] {
  return removeChannelKeyframes(tracks, [{ trackId, keyframeId }]);
}

/** Removes a batch of keyframes across one or more channel tracks atomically (drops empty tracks). */
export function removeChannelKeyframes(
  tracks: readonly MotionChannelTrack[],
  items: readonly { readonly trackId: string; readonly keyframeId: string }[],
): readonly MotionChannelTrack[] {
  if (items.length === 0) return tracks;
  const byTrack = new Map<string, Set<string>>();
  for (const item of items) {
    let set = byTrack.get(item.trackId);
    if (set === undefined) {
      set = new Set();
      byTrack.set(item.trackId, set);
    }
    set.add(item.keyframeId);
  }
  const out: MotionChannelTrack[] = [];
  for (const t of tracks) {
    const doomed = byTrack.get(t.id);
    if (doomed === undefined) {
      out.push(t);
      continue;
    }
    const remaining = t.keyframes.filter((k) => !doomed.has(k.id));
    if (remaining.length > 0) {
      out.push({ ...t, keyframes: remaining });
    }
  }
  return out;
}

/**
 * Shifts a multi-selected batch of keyframes (`baseTimes` keyed by `${trackId}::${keyframeId}`)
 * by the same clamped `deltaMs` (earliest selected keyframe never goes below `0ms`).
 */
export function shiftChannelKeyframes(
  tracks: readonly MotionChannelTrack[],
  baseTimes: Readonly<Record<string, number>>,
  deltaMs: number,
  snapStep = 10,
): readonly MotionChannelTrack[] {
  const entries = Object.entries(baseTimes);
  if (entries.length === 0) return tracks;
  let minBase = Infinity;
  for (const [, t] of entries) {
    if (t < minBase) minBase = t;
  }
  if (!Number.isFinite(minBase)) return tracks;
  const snappedDelta = Math.round(deltaMs / snapStep) * snapStep;
  const clampedDelta = Math.max(-minBase, snappedDelta);
  return tracks.map((tr) => {
    let touched = false;
    const nextKfs = tr.keyframes.map((kf) => {
      const base = baseTimes[`${tr.id}::${kf.id}`];
      if (base === undefined) return kf;
      touched = true;
      return {
        ...kf,
        timeMs: Math.max(0, Math.round(base + clampedDelta)),
      };
    });
    return touched ? { ...tr, keyframes: sortChannelKeyframes(nextKfs) } : tr;
  });
}

/** Updates timing, value, or curve (`easing` / `bezier` / `spring`) on an existing channel keyframe. */
export function updateChannelKeyframe(
  tracks: readonly MotionChannelTrack[],
  trackId: string,
  keyframeId: string,
  patch: {
    readonly timeMs?: number;
    readonly value?: MotionChannelValue;
    readonly easing?: PrototypeEasing;
    readonly bezier?: readonly [number, number, number, number] | null;
    readonly spring?: MotionSpringConfig | null;
  },
): readonly MotionChannelTrack[] {
  return tracks.map((t) => {
    if (t.id !== trackId) return t;
    const nextKfs = sortChannelKeyframes(
      t.keyframes.map((k) => {
        if (k.id !== keyframeId) return k;
        const { bezier: prevBezier, spring: prevSpring, ...rest } = k;
        const nextBezier =
          patch.bezier === null
            ? undefined
            : patch.bezier !== undefined
              ? patch.bezier
              : patch.spring !== undefined && patch.spring !== null
                ? undefined
                : prevBezier;
        const nextSpring =
          patch.spring === null
            ? undefined
            : patch.spring !== undefined
              ? patch.spring
              : patch.bezier !== undefined && patch.bezier !== null
                ? undefined
                : prevSpring;
        return {
          ...rest,
          ...(patch.timeMs !== undefined ? { timeMs: Math.max(0, Math.round(patch.timeMs)) } : {}),
          ...(patch.value !== undefined ? { value: cloneChannelValue(patch.value) } : {}),
          ...(patch.easing !== undefined ? { easing: patch.easing } : {}),
          ...(nextBezier !== undefined ? { bezier: nextBezier } : {}),
          ...(nextSpring !== undefined ? { spring: nextSpring } : {}),
        };
      }),
    );
    return { ...t, keyframes: nextKfs };
  });
}

/** Remaps `nodeId` references on channel tracks when duplicating an animated component/artboard. */
export function remapChannelTracksIds(
  tracks: readonly MotionChannelTrack[] | undefined,
  remap: ReadonlyMap<NodeId, NodeId>,
): readonly MotionChannelTrack[] | undefined {
  if (tracks === undefined) return undefined;
  return tracks.map((t) => ({
    ...t,
    id: createId('trk'),
    nodeId: remap.get(t.nodeId) ?? t.nodeId,
    keyframes: t.keyframes.map((kf) => ({
      ...kf,
      id: createId('ckf'),
      value: cloneChannelValue(kf.value),
    })),
  }));
}

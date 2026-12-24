import {
  IDENTITY,
  applyToPoint,
  compose,
  multiply,
  scaling,
  type Matrix,
} from '../math/matrix';
import type { Rect } from '../math/rect';
import type { Vec2 as Point } from '../math/vec2';
import { createId, type NodeId } from '../scene/ids';
import {
  createEllipse,
  createGroup,
  createImage,
  createLine,
  createPath,
  createRect,
  createText,
} from '../scene/factory';
import type { PathContour, PathPoint, SceneNode, TextAutoSize } from '../scene/node';

/**
 * SVG import: turns a parsed SVG document into native scene nodes.
 *
 * Supported: rect/circle/ellipse, line, polyline/polygon, path (M L H V C S Q
 * T A Z, absolute and relative), text (plain + tspans as lines), embedded
 * raster images (data URLs), groups (flattened through their transforms) and
 * the core presentation attributes (fill, stroke, opacity, font). Gradients,
 * filters, masks and CSS classes are not supported yet; unsupported elements
 * are counted and reported through `warnings` instead of failing the import.
 */

export interface SvgImportResult {
  /** Every generated node, keyed by id (includes the wrapper group). */
  readonly nodes: Record<NodeId, SceneNode>;
  /** Top-level ids to add under the target parent. */
  readonly roots: readonly NodeId[];
  /** Intrinsic size from width/height or the viewBox. */
  readonly width: number;
  readonly height: number;
  readonly warnings: readonly string[];
}

export class SvgImportError extends Error {}

interface SvgStyle {
  fill: string | null;
  fillOpacity: number;
  stroke: string | null;
  strokeWidth: number;
  strokeOpacity: number;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  textAnchor: 'start' | 'middle' | 'end';
}

const DEFAULT_STYLE: SvgStyle = {
  fill: null,
  fillOpacity: 1,
  stroke: null,
  strokeWidth: 1,
  strokeOpacity: 1,
  fontFamily: 'Inter, system-ui, sans-serif',
  fontSize: 16,
  fontWeight: 400,
  textAnchor: 'start',
};

const SKIPPED_TAGS = new Set([
  'defs',
  'clippath',
  'mask',
  'marker',
  'pattern',
  'style',
  'title',
  'desc',
  'metadata',
  'script',
  'symbol',
]);

const NAMED_COLORS: Readonly<Record<string, string>> = Object.freeze({
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff',
  yellow: '#ffff00', orange: '#ffa500', purple: '#800080', pink: '#ffc0cb', gray: '#808080',
  grey: '#808080', silver: '#c0c0c0', gold: '#ffd700', cyan: '#00ffff', aqua: '#00ffff',
  magenta: '#ff00ff', fuchsia: '#ff00ff', teal: '#008080', navy: '#000080', maroon: '#800000',
  olive: '#808000', lime: '#00ff00', indigo: '#4b0082', violet: '#ee82ee', brown: '#a52a2a',
  beige: '#f5f5dc', coral: '#ff7f50', crimson: '#dc143c', salmon: '#fa8072', tan: '#d2b48c',
  khaki: '#f0e68c', plum: '#dda0dd', orchid: '#da70d6', turquoise: '#40e0d0', chocolate: '#d2691e',
  tomato: '#ff6347', darkgray: '#a9a9a9', darkgrey: '#a9a9a9', darkblue: '#00008b',
  darkgreen: '#006400', darkred: '#8b0000', lightgray: '#d3d3d3', lightgrey: '#d3d3d3',
  lightblue: '#add8e6', lightgreen: '#90ee90', skyblue: '#87ceeb', steelblue: '#4682b4',
  slateblue: '#6a5acd', slategray: '#708090', whitesmoke: '#f5f5f5', ivory: '#fffff0',
});

/** Parses any CSS color the studio understands; returns hex + alpha. */
export function parseCssColor(input: string): { readonly hex: string; readonly alpha: number } | null {
  const value = input.trim().toLowerCase();
  if (value.length === 0 || value === 'none' || value === 'transparent') return null;

  const hexMatch = /^#([0-9a-f]{3,8})$/.exec(value);
  if (hexMatch !== null) {
    const hex = hexMatch[1] ?? '';
    if (hex.length === 3) {
      return { hex: `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`, alpha: 1 };
    }
    if (hex.length === 6) return { hex: `#${hex}`, alpha: 1 };
    if (hex.length === 4) {
      return {
        hex: `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`,
        alpha: parseInt(`${hex[3]}${hex[3]}`, 16) / 255,
      };
    }
    if (hex.length === 8) {
      return {
        hex: `#${hex.slice(0, 6)}`,
        alpha: parseInt(hex.slice(6, 8), 16) / 255,
      };
    }
    return null;
  }

  const rgbMatch = /^rgba?\(([^)]+)\)$/.exec(value);
  if (rgbMatch !== null) {
    const parts = (rgbMatch[1] ?? '').split(',').map((part) => part.trim());
    if (parts.length !== 3 && parts.length !== 4) return null;
    if (parts.some((p) => p.length === 0 || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(p))) return null;
    const clamp = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));
    const r = Number.parseFloat(parts[0]!);
    const g = Number.parseFloat(parts[1]!);
    const b = Number.parseFloat(parts[2]!);
    const a = parts[3] === undefined ? 1 : Number.parseFloat(parts[3]);
    if (![r, g, b, a].every(Number.isFinite)) return null;
    const toHex = (v: number): string => clamp(v).toString(16).padStart(2, '0');
    return {
      hex: `#${toHex(r)}${toHex(g)}${toHex(b)}`,
      alpha: Math.max(0, Math.min(1, a)),
    };
  }

  const named = NAMED_COLORS[value];
  if (named !== undefined) return { hex: named, alpha: 1 };

  // Browser fallback understands every CSS color; unavailable in node tests.
  if (typeof document !== 'undefined') {
    try {
      const probe = document.createElement('canvas').getContext('2d');
      if (probe !== null) {
        probe.fillStyle = '#000000';
        probe.fillStyle = input;
        const normalized = probe.fillStyle;
        if (typeof normalized === 'string' && normalized.startsWith('#')) {
          return { hex: normalized.slice(0, 7), alpha: 1 };
        }
        const rgbaMatch = /^rgba?\(([^)]+)\)$/.exec(normalized);
        if (rgbaMatch !== null) return parseCssColor(rgbaMatch[0]);
      }
    } catch {
      // Fall through to the rejection below.
    }
  }
  return null;
}

function parseLength(raw: string | null | undefined, fallback = 0): number {
  if (raw === null || raw === undefined) return fallback;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : fallback;
}

/** Parses an SVG `transform` attribute into a matrix (SVG compose order). */
export function parseTransformAttribute(raw: string | null | undefined): Matrix {
  if (raw === null || raw === undefined || raw.trim().length === 0) return IDENTITY;
  let result = IDENTITY;
  const pattern = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw)) !== null) {
    const name = match[1] ?? '';
    const args = (match[2] ?? '')
      .split(/[\s,]+/)
      .filter((part) => part.length > 0)
      .map(Number);
    const num = (index: number, fallback = 0): number => {
      const value = args[index];
      return value !== undefined && Number.isFinite(value) ? value : fallback;
    };
    let local = IDENTITY;
    if (name === 'matrix' && args.length >= 6) {
      local = { a: num(0, 1), b: num(1), c: num(2), d: num(3, 1), e: num(4), f: num(5) };
    } else if (name === 'translate') {
      local = compose(translationOf(num(0), num(1)));
    } else if (name === 'scale') {
      const sx = num(0, 1);
      local = { a: sx, b: 0, c: 0, d: args.length > 1 ? num(1, sx) : sx, e: 0, f: 0 };
    } else if (name === 'rotate') {
      const angle = (num(0) * Math.PI) / 180;
      const cx = args.length > 2 ? num(1) : 0;
      const cy = args.length > 2 ? num(2) : 0;
      const rad = { a: Math.cos(angle), b: Math.sin(angle), c: -Math.sin(angle), d: Math.cos(angle), e: 0, f: 0 };
      local =
        cx === 0 && cy === 0
          ? rad
          : compose(translationOf(cx, cy), rad, translationOf(-cx, -cy));
    } else if (name === 'skewX') {
      const t = Math.tan((num(0) * Math.PI) / 180);
      local = { a: 1, b: 0, c: t, d: 1, e: 0, f: 0 };
    } else if (name === 'skewY') {
      const t = Math.tan((num(0) * Math.PI) / 180);
      local = { a: 1, b: t, c: 0, d: 1, e: 0, f: 0 };
    }
    // SVG applies each function left to right on the coordinate system.
    result = multiply(local, result);
  }
  return result;
}

function translationOf(tx: number, ty: number): Matrix {
  return { a: 1, b: 0, c: 0, d: 1, e: tx, f: ty };
}

/** Scale/rotation decomposition of an affine transform without skew. */
interface LinearDecomposition {
  readonly rotation: number;
  readonly scaleX: number;
  readonly scaleY: number;
}

function decompose(matrix: Matrix): LinearDecomposition {
  return {
    rotation: Math.atan2(matrix.b, matrix.a),
    scaleX: Math.hypot(matrix.a, matrix.b),
    scaleY: Math.hypot(matrix.c, matrix.d) * (matrix.a * matrix.d - matrix.b * matrix.c < 0 ? -1 : 1),
  };
}

/** Places a local box (x, y, w, h) through `matrix` into node placement. */
function placementFor(
  matrix: Matrix,
  box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): { position: Point; size: { width: number; height: number }; rotation: number } {
  const { rotation, scaleX, scaleY } = decompose(matrix);
  const width = Math.abs(box.width * scaleX);
  const height = Math.abs(box.height * scaleY);
  const center = applyToPoint(matrix, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  return {
    position: { x: center.x - width / 2, y: center.y - height / 2 },
    size: { width: Math.max(0.01, width), height: Math.max(0.01, height) },
    rotation,
  };
}

function attrs(element: Element): Record<string, string> {
  const result: Record<string, string> = {};
  for (const attribute of Array.from(element.attributes)) {
    result[attribute.name.toLowerCase()] = attribute.value;
  }
  return result;
}

function paintsFromStyle(
  style: SvgStyle,
  extraOpacity: number,
): { fills: SceneNode['fills']; strokes: SceneNode['strokes']; opacity: number } {
  const fills: { type: 'solid'; color: string; opacity: number }[] = [];
  const strokes: { color: string; width: number; align: 'center' }[] = [];
  if (style.fill !== null && style.fill !== 'none') {
    const color = parseCssColor(style.fill);
    if (color !== null) {
      fills.push({
        type: 'solid',
        color: color.hex,
        opacity: Math.max(0, Math.min(1, color.alpha * style.fillOpacity)),
      });
    }
  }
  if (style.stroke !== null && style.stroke !== 'none' && style.strokeWidth > 0) {
    const color = parseCssColor(style.stroke);
    if (color !== null) {
      strokes.push({
        color: color.hex,
        width: Math.max(0.05, style.strokeWidth),
        align: 'center',
      });
    }
  }
  return { fills, strokes, opacity: Math.max(0, Math.min(1, extraOpacity)) };
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

interface Builder {
  nodes: Record<NodeId, SceneNode>;
  roots: NodeId[];
  warnings: string[];
  skipped: number;
}

function addNode(builder: Builder, node: SceneNode): void {
  builder.nodes[node.id] = node;
}

function axisStyle(element: Element, style: SvgStyle): SvgStyle {
  const own = attrs(element);
  const next: Mutable<SvgStyle> = { ...style };
  const fill = own['fill'];
  if (fill !== undefined) next.fill = fill;
  if (own['fill-opacity'] !== undefined) {
    const value = Number.parseFloat(own['fill-opacity']);
    if (Number.isFinite(value)) next.fillOpacity = Math.max(0, Math.min(1, value));
  }
  const stroke = own['stroke'];
  if (stroke !== undefined) next.stroke = stroke;
  if (own['stroke-width'] !== undefined) {
    const value = Number.parseFloat(own['stroke-width']);
    if (Number.isFinite(value)) next.strokeWidth = value;
  }
  if (own['stroke-opacity'] !== undefined) {
    const value = Number.parseFloat(own['stroke-opacity']);
    if (Number.isFinite(value)) next.strokeOpacity = Math.max(0, Math.min(1, value));
  }
  if (own['font-family'] !== undefined) next.fontFamily = own['font-family'].replace(/["']/g, '');
  if (own['font-size'] !== undefined) {
    const raw = own['font-size'];
    if (raw.endsWith('%')) {
      const factor = Number.parseFloat(raw) / 100;
      if (Number.isFinite(factor)) next.fontSize = style.fontSize * factor;
    } else if (raw.endsWith('em')) {
      const factor = Number.parseFloat(raw);
      if (Number.isFinite(factor)) next.fontSize = style.fontSize * factor;
    } else if (raw.endsWith('pt')) {
      const value = Number.parseFloat(raw);
      if (Number.isFinite(value)) next.fontSize = value * 1.3333;
    } else {
      const value = Number.parseFloat(raw);
      if (Number.isFinite(value)) next.fontSize = value;
    }
  }
  if (own['font-weight'] !== undefined) {
    const raw = own['font-weight'].trim();
    const weight = raw === 'bold' ? 700 : raw === 'normal' ? 400 : Number.parseInt(raw, 10);
    if (Number.isFinite(weight)) next.fontWeight = weight;
  }
  if (own['text-anchor'] !== undefined) {
    const anchor = own['text-anchor'].trim();
    if (anchor === 'middle') next.textAnchor = 'middle';
    else if (anchor === 'end') next.textAnchor = 'end';
    else next.textAnchor = 'start';
  }
  return next;
}

function elementOpacity(element: Element): number {
  const raw = attrs(element)['opacity'];
  if (raw === undefined) return 1;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
}

// ── path data ─────────────────────────────────────────────────────────────

interface ParsedContour {
  readonly points: PathPoint[];
  readonly closed: boolean;
}

function flag(raw: string | undefined): number {
  return raw === '1' ? 1 : 0;
}

/** Converts endpoint arcs to cubic Béziers (≤90° per segment). */
function pushArcSegments(
  points: MutablePathPoint[],
  from: Point,
  rx0: number,
  ry0: number,
  angleDeg: number,
  largeArc: number,
  sweep: number,
  to: Point,
): void {
  let rx = Math.abs(rx0);
  let ry = Math.abs(ry0);
  if (rx === 0 || ry === 0 || (from.x === to.x && from.y === to.y)) {
    points.push({ x: to.x, y: to.y });
    return;
  }
  const phi = (angleDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx2 = (from.x - to.x) / 2;
  const dy2 = (from.y - to.y) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;
  let rxScale = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (rxScale > 1) {
    const sqrtScale = Math.sqrt(rxScale);
    rx *= sqrtScale;
    ry *= sqrtScale;
    rxScale = 1;
  }
  const sign = largeArc !== sweep ? 1 : -1;
  const numerator = rxScale > 0 ? (rx * rx * ry * ry) - (rx * rx * y1p * y1p) - (ry * ry * x1p * x1p) : 0;
  const denominator = (rx * rx * y1p * y1p) + (ry * ry * x1p * x1p);
  const coefficient = denominator === 0 ? 0 : sign * Math.sqrt(Math.max(0, numerator / denominator));
  const cxp = (coefficient * rx * y1p) / ry;
  const cyp = (-coefficient * ry * x1p) / rx;
  const cx = cosPhi * cxp - sinPhi * cyp + (from.x + to.x) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (from.y + to.y) / 2;

  const theta1 = Math.atan2((y1p - cyp) / ry, (x1p - cxp) / rx);
  const theta2 = Math.atan2((-y1p - cyp) / ry, (-x1p - cxp) / rx);
  let delta = theta2 - theta1;
  if (sweep === 0 && delta > 0) delta -= 2 * Math.PI;
  if (sweep === 1 && delta < 0) delta += 2 * Math.PI;
  const segments = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2)));
  const k = (4 / 3) * Math.tan(delta / (4 * segments));
  let angle = theta1;
  let x = from.x;
  let y = from.y;
  for (let index = 0; index < segments; index += 1) {
    const nextAngle = theta1 + (delta * (index + 1)) / segments;
    const cos1 = Math.cos(angle);
    const sin1 = Math.sin(angle);
    const cos2 = Math.cos(nextAngle);
    const sin2 = Math.sin(nextAngle);
    const e1x = cosPhi * rx * cos2 - sinPhi * ry * sin2 + cx;
    const e1y = sinPhi * rx * cos2 + cosPhi * ry * sin2 + cy;
    const d1x = k * (-cosPhi * rx * sin1 - sinPhi * ry * cos1);
    const d1y = k * (-sinPhi * rx * sin1 + cosPhi * ry * cos1);
    const d2x = k * (cosPhi * rx * sin2 + sinPhi * ry * cos2);
    const d2y = k * (sinPhi * rx * sin2 - cosPhi * ry * cos2);
    const last = points[points.length - 1];
    if (last !== undefined) {
      last.handleOut = { x: x + d1x, y: y + d1y };
    }
    points.push({
      x: e1x,
      y: e1y,
      handleIn: { x: e1x + d2x, y: e1y + d2y },
    });
    angle = nextAngle;
    x = e1x;
    y = e1y;
  }
}

type MutablePathPoint = {
  x: number;
  y: number;
  handleIn?: Point;
  handleOut?: Point;
};

/** Parses an SVG path `d` into engine contours (absolute, pre-transform). */
export function parsePathData(d: string): ParsedContour[] {
  const tokens = d.match(/[a-zA-Z]|-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? [];
  const contours: ParsedContour[] = [];
  let current: MutablePathPoint[] = [];
  let closed = false;
  let cursor: Point = { x: 0, y: 0 };
  let start: Point = { x: 0, y: 0 };
  let lastControl: Point | null = null;
  let lastQuad: Point | null = null;
  let index = 0;
  const peek = (): string | undefined => tokens[index];
  const nextNumber = (): number => {
    const raw = tokens[index];
    index += 1;
    const value = Number.parseFloat(raw ?? '');
    return Number.isFinite(value) ? value : 0;
  };
  const flush = (): void => {
    if (current.length >= 2) contours.push({ points: current, closed });
    else if (current.length === 1) contours.push({ points: current, closed: false });
    current = [];
    closed = false;
  };
  const ensureStart = (): void => {
    if (current.length === 0) {
      current.push({ x: cursor.x, y: cursor.y });
    }
  };

  while (index < tokens.length) {
    const command = peek();
    if (command === undefined) break;
    if (/[a-zA-Z]/.test(command)) {
      index += 1;
      const absolute = command === command.toUpperCase();
      const lower = command.toLowerCase();
      const rel = (value: number, base: number): number => (absolute ? value : base + value);
      const point = (x: number, y: number): Point => ({
        x: rel(x, cursor.x),
        y: rel(y, cursor.y),
      });
      switch (lower) {
        case 'm': {
          flush();
          const x = nextNumber();
          const y = nextNumber();
          cursor = point(x, y);
          start = { ...cursor };
          current.push({ x: cursor.x, y: cursor.y });
          // Subsequent pairs are implicit line-tos.
          while (index < tokens.length && !/[a-zA-Z]/.test(tokens[index] ?? '')) {
            const lx = nextNumber();
            const ly = nextNumber();
            cursor = point(lx, ly);
            current.push({ x: cursor.x, y: cursor.y });
          }
          break;
        }
        case 'l': {
          do {
            const x = nextNumber();
            const y = nextNumber();
            cursor = point(x, y);
            ensureStart();
            current.push({ x: cursor.x, y: cursor.y });
            lastControl = null;
            lastQuad = null;
          } while (index < tokens.length && !/[a-zA-Z]/.test(tokens[index] ?? ''));
          break;
        }
        case 'h':
        case 'v': {
          do {
            const value = nextNumber();
            cursor =
              lower === 'h'
                ? { x: rel(value, cursor.x), y: cursor.y }
                : { x: cursor.x, y: rel(value, cursor.y) };
            ensureStart();
            current.push({ x: cursor.x, y: cursor.y });
            lastControl = null;
            lastQuad = null;
          } while (index < tokens.length && !/[a-zA-Z]/.test(tokens[index] ?? ''));
          break;
        }
        case 'c': {
          do {
            const x1 = nextNumber();
            const y1 = nextNumber();
            const x2 = nextNumber();
            const y2 = nextNumber();
            const x = nextNumber();
            const y = nextNumber();
            const c1 = point(x1, y1);
            const c2 = point(x2, y2);
            cursor = point(x, y);
            ensureStart();
            const last = current[current.length - 1];
            if (last !== undefined) last.handleOut = c1;
            current.push({ x: cursor.x, y: cursor.y, handleIn: c2 });
            lastControl = c2;
            lastQuad = null;
          } while (index < tokens.length && !/[a-zA-Z]/.test(tokens[index] ?? ''));
          break;
        }
        case 's': {
          do {
            const x2 = nextNumber();
            const y2 = nextNumber();
            const x = nextNumber();
            const y = nextNumber();
            const c1 =
              lastControl !== null
                ? { x: 2 * cursor.x - lastControl.x, y: 2 * cursor.y - lastControl.y }
                : { ...cursor };
            const c2 = point(x2, y2);
            cursor = point(x, y);
            ensureStart();
            const last = current[current.length - 1];
            if (last !== undefined) last.handleOut = c1;
            current.push({ x: cursor.x, y: cursor.y, handleIn: c2 });
            lastControl = c2;
            lastQuad = null;
          } while (index < tokens.length && !/[a-zA-Z]/.test(tokens[index] ?? ''));
          break;
        }
        case 'q': {
          do {
            const qx = nextNumber();
            const qy = nextNumber();
            const x = nextNumber();
            const y = nextNumber();
            const quad = point(qx, qy);
            const to = point(x, y);
            const c1 = {
              x: cursor.x + (2 / 3) * (quad.x - cursor.x),
              y: cursor.y + (2 / 3) * (quad.y - cursor.y),
            };
            const c2 = {
              x: to.x + (2 / 3) * (quad.x - to.x),
              y: to.y + (2 / 3) * (quad.y - to.y),
            };
            ensureStart();
            const last = current[current.length - 1];
            if (last !== undefined) last.handleOut = c1;
            current.push({ x: to.x, y: to.y, handleIn: c2 });
            cursor = to;
            lastQuad = quad;
            lastControl = null;
          } while (index < tokens.length && !/[a-zA-Z]/.test(tokens[index] ?? ''));
          break;
        }
        case 't': {
          do {
            const x = nextNumber();
            const y = nextNumber();
            const to = point(x, y);
            const quad: Point =
              lastQuad !== null
                ? { x: 2 * cursor.x - lastQuad.x, y: 2 * cursor.y - lastQuad.y }
                : { ...cursor };
            const c1 = {
              x: cursor.x + (2 / 3) * (quad.x - cursor.x),
              y: cursor.y + (2 / 3) * (quad.y - cursor.y),
            };
            const c2 = {
              x: to.x + (2 / 3) * (quad.x - to.x),
              y: to.y + (2 / 3) * (quad.y - to.y),
            };
            ensureStart();
            const last = current[current.length - 1];
            if (last !== undefined) last.handleOut = c1;
            current.push({ x: to.x, y: to.y, handleIn: c2 });
            cursor = to;
            lastQuad = quad;
            lastControl = null;
          } while (index < tokens.length && !/[a-zA-Z]/.test(tokens[index] ?? ''));
          break;
        }
        case 'a': {
          do {
            const rx = nextNumber();
            const ry = nextNumber();
            const rotation = nextNumber();
            const large = flag(tokens[index]);
            index += 1;
            const sweep = flag(tokens[index]);
            index += 1;
            const x = nextNumber();
            const y = nextNumber();
            const to = point(x, y);
            ensureStart();
            pushArcSegments(current, cursor, rx, ry, rotation, large, sweep, to);
            cursor = to;
            lastControl = null;
            lastQuad = null;
          } while (index < tokens.length && !/[a-zA-Z]/.test(tokens[index] ?? ''));
          break;
        }
        case 'z': {
          closed = true;
          cursor = { ...start };
          flush();
          break;
        }
        default:
          index += 1;
          break;
      }
    } else {
      index += 1;
    }
  }
  flush();
  return contours;
}

function contoursThroughCtm(contours: ParsedContour[], matrix: Matrix): ParsedContour[] {
  const mapPoint = (point: PathPoint): PathPoint => {
    const mapped = applyToPoint(matrix, point);
    return {
      x: mapped.x,
      y: mapped.y,
      ...(point.handleIn === undefined
        ? {}
        : { handleIn: applyToPoint(matrix, point.handleIn) }),
      ...(point.handleOut === undefined
        ? {}
        : { handleOut: applyToPoint(matrix, point.handleOut) }),
    };
  };
  return contours.map((contour) => ({ points: contour.points.map(mapPoint), closed: contour.closed }));
}

function normalizedPathNode(
  contours: ParsedContour[],
  base: { name: string; fills: SceneNode['fills']; strokes: SceneNode['strokes']; opacity: number },
): SceneNode {
  const values: Point[] = [];
  for (const contour of contours) {
    for (const segment of contour.points) {
      values.push({ x: segment.x, y: segment.y });
      if (segment.handleIn !== undefined) values.push(segment.handleIn);
      if (segment.handleOut !== undefined) values.push(segment.handleOut);
    }
  }
  const minX = Math.min(...values.map((point) => point.x));
  const minY = Math.min(...values.map((point) => point.y));
  const maxX = Math.max(...values.map((point) => point.x));
  const maxY = Math.max(...values.map((point) => point.y));
  const width = Math.max(0.01, maxX - minX);
  const height = Math.max(0.01, maxY - minY);
  const mapped: PathContour[] = contours.map((contour) => ({
    closed: contour.closed,
    points: contour.points.map((point) => ({
      x: point.x - minX,
      y: point.y - minY,
      ...(point.handleIn === undefined
        ? {}
        : { handleIn: { x: point.handleIn.x - minX, y: point.handleIn.y - minY } }),
      ...(point.handleOut === undefined
        ? {}
        : { handleOut: { x: point.handleOut.x - minX, y: point.handleOut.y - minY } }),
    })),
  }));
  const first = mapped[0];
  return createPath({
    name: base.name,
    position: { x: minX, y: minY },
    size: { width, height },
    contours: mapped,
    ...(first === undefined ? {} : { points: first.points, closed: first.closed }),
    fills: base.fills,
    strokes: base.strokes,
    opacity: base.opacity,
  });
}

function measureTextWidth(text: string, fontFamily: string, fontSize: number, fontWeight: number): number {
  if (typeof document !== 'undefined') {
    try {
      const probe = document.createElement('canvas').getContext('2d');
      if (probe !== null) {
        probe.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
        return probe.measureText(text).width;
      }
    } catch {
      // Fall through to the estimate.
    }
  }
  return text.length * fontSize * 0.55;
}

function textContentOf(element: Element): { lines: string[] } {
  const lines: string[] = [];
  let current = '';
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      current += node.textContent ?? '';
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const elementNode = node as Element;
    if (elementNode.tagName.toLowerCase() === 'tspan') {
      if (current.trim().length > 0) lines.push(current.trim());
      current = elementNode.textContent ?? '';
      return;
    }
    for (const child of Array.from(node.childNodes)) walk(child);
  };
  for (const child of Array.from(element.childNodes)) walk(child);
  if (current.trim().length > 0) lines.push(current.trim());
  return { lines: lines.filter((line) => line.length > 0) };
}

function walkElement(
  element: Element,
  parentMatrix: Matrix,
  parentStyle: SvgStyle,
  inheritedOpacity: number,
  builder: Builder,
): NodeId[] {
  const tag = element.tagName.toLowerCase();
  if (SKIPPED_TAGS.has(tag)) return [];
  if (tag === 'use' || tag === 'foreignobject') {
    builder.skipped += 1;
    return [];
  }

  const own = attrs(element);
  const style = axisStyle(element, parentStyle);
  const matrix = multiply(parseTransformAttribute(own['transform']), parentMatrix);
  const opacity = inheritedOpacity * elementOpacity(element);
  const paints = paintsFromStyle(style, 1);

  const finish = (node: SceneNode): NodeId[] => {
    addNode(builder, node);
    return [node.id];
  };
  const walkChildren = (): NodeId[] => {
    const created: NodeId[] = [];
    for (const child of Array.from(element.children)) {
      created.push(...walkElement(child, matrix, style, opacity, builder));
    }
    return created;
  };

  switch (tag) {
    case 'svg':
    case 'g': {
      return walkChildren();
    }
    case 'a': {
      return walkChildren();
    }
    case 'rect': {
      const width = parseLength(own['width']);
      const height = parseLength(own['height']);
      if (width <= 0 || height <= 0) {
        builder.skipped += 1;
        return [];
      }
      const x = parseLength(own['x']);
      const y = parseLength(own['y']);
      const rx = own['rx'] !== undefined ? parseLength(own['rx']) : own['ry'] !== undefined ? parseLength(own['ry']) : 0;
      const ry = own['ry'] !== undefined ? parseLength(own['ry']) : rx;
      const placement = placementFor(matrix, { x, y, width, height });
      // rx/ry live in the rect's local units; the placement scale must apply
      // to them too, or an SVG scaled on import keeps its old corner radii
      // (export at 2x then import: 20 becomes 40). Non-uniform scales get the
      // geometric mean, the closest single-radius match to elliptical arcs.
      const { scaleX, scaleY } = decompose(matrix);
      const unitScale = Math.sqrt(Math.abs(scaleX * scaleY));
      const scaledRx = rx * unitScale;
      const scaledRy = ry * unitScale;
      return finish(
        createRect({
          name: 'Rectangle',
          position: placement.position,
          size: placement.size,
          rotation: placement.rotation,
          cornerRadius: Math.max(0, Math.min(scaledRx, scaledRy, Math.min(placement.size.width, placement.size.height) / 2)),
          fills: paints.fills,
          strokes: paints.strokes,
          opacity,
        }),
      );
    }
    case 'circle':
    case 'ellipse': {
      const rx = tag === 'circle' ? parseLength(own['r']) : parseLength(own['rx']);
      const ry = tag === 'circle' ? parseLength(own['r']) : parseLength(own['ry']);
      if (rx <= 0 || ry <= 0) {
        builder.skipped += 1;
        return [];
      }
      const cx = parseLength(own['cx']);
      const cy = parseLength(own['cy']);
      const placement = placementFor(matrix, { x: cx - rx, y: cy - ry, width: rx * 2, height: ry * 2 });
      return finish(
        createEllipse({
          name: 'Ellipse',
          position: placement.position,
          size: placement.size,
          rotation: placement.rotation,
          fills: paints.fills,
          strokes: paints.strokes,
          opacity,
        }),
      );
    }
    case 'line': {
      const a = applyToPoint(matrix, { x: parseLength(own['x1']), y: parseLength(own['y1']) });
      const b = applyToPoint(matrix, { x: parseLength(own['x2']), y: parseLength(own['y2']) });
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (!(length > 0)) {
        builder.skipped += 1;
        return [];
      }
      const strokeColor = style.stroke !== null ? parseCssColor(style.stroke) : null;
      const strokeWidth = Math.max(0.05, style.strokeWidth);
      return finish(
        createLine({
          name: 'Line',
          position: { x: (a.x + b.x) / 2 - length / 2, y: (a.y + b.y) / 2 - strokeWidth / 2 },
          size: { width: length, height: strokeWidth },
          rotation: Math.atan2(b.y - a.y, b.x - a.x),
          strokes:
            strokeColor === null
              ? []
              : [
                  {
                    color: strokeColor.hex,
                    width: strokeWidth,
                    align: 'center',
                  },
                ],
          fills: [],
          opacity,
        }),
      );
    }
    case 'polyline':
    case 'polygon': {
      const raw = (own['points'] ?? '').trim();
      const numbers = raw.split(/[\s,]+/).filter((part) => part.length > 0).map(Number.parseFloat);
      const points: Point[] = [];
      for (let i = 0; i + 1 < numbers.length; i += 2) {
        const x = numbers[i];
        const y = numbers[i + 1];
        if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) continue;
        points.push(applyToPoint(matrix, { x, y }));
      }
      if (points.length < 2) {
        builder.skipped += 1;
        return [];
      }
      return finish(
        normalizedPathNode(
          [{ points, closed: tag === 'polygon' }],
          { name: 'Vector', fills: paints.fills, strokes: paints.strokes, opacity },
        ),
      );
    }
    case 'path': {
      const contours = contoursThroughCtm(parsePathData(own['d'] ?? ''), matrix);
      if (contours.length === 0) {
        builder.skipped += 1;
        return [];
      }
      return finish(
        normalizedPathNode(contours, {
          name: 'Vector',
          fills: paints.fills,
          strokes: paints.strokes,
          opacity,
        }),
      );
    }
    case 'text': {
      const { lines } = textContentOf(element);
      if (lines.length === 0) {
        builder.skipped += 1;
        return [];
      }
      const anchor = style.textAnchor;
      const anchorWidth =
        anchor === 'start'
          ? Math.max(...lines.map((line) => measureTextWidth(line, style.fontFamily, style.fontSize, style.fontWeight)))
          : 200;
      const x = parseLength(own['x']);
      const y = parseLength(own['y']);
      const baselineShift = style.fontSize * 0.8;
      const localAnchorX = anchor === 'middle' ? anchorWidth / 2 : anchor === 'end' ? anchorWidth : 0;
      const origin = applyToPoint(matrix, { x: x - localAnchorX, y: y - baselineShift });
      const fill = style.fill !== null ? parseCssColor(style.fill) : null;
      return finish(
        createText({
          name: 'Text',
          position: origin,
          size: { width: Math.max(8, anchorWidth), height: lines.length * style.fontSize * 1.4 },
          text: lines.join('\n'),
          autoSize: 'auto-width' as TextAutoSize,
          fontFamily: style.fontFamily,
          fontSize: style.fontSize,
          fontWeight: style.fontWeight,
          lineHeight: 1.4,
          letterSpacing: 0,
          textAlign: anchor === 'middle' ? 'center' : anchor === 'end' ? 'right' : 'left',
          color: fill === null ? '#1A1A1A' : fill.hex,
          opacity,
        }),
      );
    }
    case 'image': {
      const href = own['href'] ?? own['xlink:href'] ?? '';
      if (href.length === 0 || href.startsWith('#')) {
        builder.skipped += 1;
        return [];
      }
      const width = parseLength(own['width'], 160);
      const height = parseLength(own['height'], 160);
      const placement = placementFor(matrix, { x: parseLength(own['x']), y: parseLength(own['y']), width, height });
      return finish(
        createImage({
          name: 'Image',
          position: placement.position,
          size: placement.size,
          rotation: placement.rotation,
          src: href,
          fit: 'cover',
          opacity,
        }),
      );
    }
    default: {
      builder.skipped += 1;
      builder.warnings.push(`Unsupported SVG element skipped: <${tag}>`);
      return [];
    }
  }
}

export function parseSvgToScene(svgText: string, fallbackName = 'SVG'): SvgImportResult {
  if (typeof DOMParser === 'undefined') {
    throw new SvgImportError('SVG parsing is unavailable in this environment.');
  }
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const parseError = doc.querySelector('parsererror');
  if (parseError !== null || doc.documentElement === null) {
    throw new SvgImportError('This file is not a valid SVG document.');
  }
  const root = doc.documentElement;
  if (root.tagName.toLowerCase() !== 'svg') {
    throw new SvgImportError('This file is not a valid SVG document.');
  }

  const viewBoxRaw = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number.parseFloat);
  const vbWidth = viewBoxRaw.length === 4 ? viewBoxRaw[2] ?? 0 : 0;
  const vbHeight = viewBoxRaw.length === 4 ? viewBoxRaw[3] ?? 0 : 0;
  const width = parseLength(root.getAttribute('width'), vbWidth > 0 ? vbWidth : 300);
  const height = parseLength(root.getAttribute('height'), vbHeight > 0 ? vbHeight : 300);

  const builder: Builder = { nodes: {}, roots: [], warnings: [], skipped: 0 };
  const style: SvgStyle = { ...DEFAULT_STYLE };
  // Root <svg> x/y offsets the viewBox origin, and a viewBox whose units
  // differ from the declared width/height scales the content (e.g. Figma
  // exports "width=512 height=512 viewBox='0 0 256 256'"). Honour both so an
  // imported file lands at the size the exporter declared.
  let rootMatrix = translationOf(
    parseLength(root.getAttribute('x')),
    parseLength(root.getAttribute('y')),
  );
  if (vbWidth > 0 && vbHeight > 0 && Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
    rootMatrix = multiply(rootMatrix, scaling(width / vbWidth, height / vbHeight));
  }
  for (const child of Array.from(root.children)) {
    builder.roots.push(...walkElement(child, rootMatrix, style, 1, builder));
  }

  if (builder.roots.length === 0) {
    throw new SvgImportError('No drawable SVG content was found.');
  }

  if (builder.roots.length > 1) {
    const name = fallbackName.trim().length > 0 ? fallbackName.trim() : 'SVG';
    // Copy: the factory keeps the array reference, and the splice below must
    // not mutate the group's own child list into containing itself.
    const group = createGroup({ name, children: [...builder.roots] });
    for (const rootId of builder.roots) {
      const node = builder.nodes[rootId];
      if (node !== undefined) builder.nodes[rootId] = { ...node, parent: group.id };
    }
    builder.nodes[group.id] = group;
    builder.roots.splice(0, builder.roots.length, group.id);
  }

  return {
    nodes: builder.nodes,
    roots: [...builder.roots],
    width: width > 0 ? width : vbWidth,
    height: height > 0 ? height : vbHeight,
    warnings: builder.warnings,
  };
}

/** Union bounds of the imported content, for viewport-aware placement. */
export function svgContentBounds(result: SvgImportResult): Rect | null {
  const boxes: Rect[] = [];
  for (const node of Object.values(result.nodes)) {
    // Groups carry default boxes; only the drawn content defines the bounds.
    if (node.type === 'group') continue;
    boxes.push({
      x: node.position.x,
      y: node.position.y,
      width: node.size.width,
      height: node.size.height,
    });
  }
  if (boxes.length === 0) return null;
  const minX = Math.min(...boxes.map((box) => box.x));
  const minY = Math.min(...boxes.map((box) => box.y));
  const maxX = Math.max(...boxes.map((box) => box.x + box.width));
  const maxY = Math.max(...boxes.map((box) => box.y + box.height));
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

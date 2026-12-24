import type { PathContour, PathPoint } from './node';

/**
 * v36.7 parametric shapes. The Shapes flyout in the toolbar stamps these on
 * drag; every non-rect/ellipse kind is a closed `path` node, so rendering,
 * hit-testing, resize, rotate, boolean ops, undo and SVG export all ride the
 * existing path pipeline — zero new node types, zero persistence changes.
 *
 * Contours are generated in the node's local space (`0..width`, `0..height`)
 * from unit-space prototypes, so a shape always fills exactly the box the
 * user dragged. Bézier handles are ABSOLUTE local points (the same contract
 * `pathSegments` consumes), which makes resize-scaling free: the generic
 * path scale math just works.
 */
export type ShapeKind =
  | 'rectangle'
  | 'rounded-rectangle'
  | 'ellipse'
  | 'diamond'
  | 'triangle'
  | 'triangle-down'
  | 'parallelogram'
  | 'trapezoid'
  | 'pentagon'
  | 'hexagon'
  | 'octagon'
  | 'star'
  | 'cross'
  | 'arrow-right'
  | 'arrow-left'
  | 'bent-arrow'
  | 'speech-bubble'
  | 'cylinder'
  | 'flag';

/** How a kind materialises when stamped on the canvas. */
export type ShapeNodeKind = 'rect' | 'rounded-rect' | 'ellipse' | 'path';

export interface ShapeDef {
  readonly kind: ShapeKind;
  /** Menu tooltip. */
  readonly title: string;
  /** Layer name stamped on creation. */
  readonly name: string;
  readonly node: ShapeNodeKind;
}

/** Flyout order mirrors the reference grid: basics, polygons, arrows, fun. */
export const SHAPE_DEFS: readonly ShapeDef[] = Object.freeze([
  { kind: 'rectangle', title: 'Rectangle', name: 'Rectangle', node: 'rect' },
  { kind: 'rounded-rectangle', title: 'Rounded rectangle', name: 'Rectangle', node: 'rounded-rect' },
  { kind: 'ellipse', title: 'Ellipse', name: 'Ellipse', node: 'ellipse' },
  { kind: 'diamond', title: 'Diamond', name: 'Diamond', node: 'path' },
  { kind: 'triangle', title: 'Triangle', name: 'Triangle', node: 'path' },
  { kind: 'triangle-down', title: 'Inverted triangle', name: 'Triangle', node: 'path' },
  { kind: 'parallelogram', title: 'Parallelogram', name: 'Parallelogram', node: 'path' },
  { kind: 'trapezoid', title: 'Trapezoid', name: 'Trapezoid', node: 'path' },
  { kind: 'pentagon', title: 'Pentagon', name: 'Pentagon', node: 'path' },
  { kind: 'hexagon', title: 'Hexagon', name: 'Hexagon', node: 'path' },
  { kind: 'octagon', title: 'Octagon', name: 'Octagon', node: 'path' },
  { kind: 'star', title: 'Star', name: 'Star', node: 'path' },
  { kind: 'cross', title: 'Cross', name: 'Cross', node: 'path' },
  { kind: 'arrow-right', title: 'Arrow right', name: 'Arrow', node: 'path' },
  { kind: 'arrow-left', title: 'Arrow left', name: 'Arrow', node: 'path' },
  { kind: 'bent-arrow', title: 'Bent arrow', name: 'Bent arrow', node: 'path' },
  { kind: 'speech-bubble', title: 'Speech bubble', name: 'Speech bubble', node: 'path' },
  { kind: 'cylinder', title: 'Cylinder', name: 'Cylinder', node: 'path' },
  { kind: 'flag', title: 'Flag', name: 'Flag', node: 'path' },
]);

const DEF_BY_KIND: ReadonlyMap<ShapeKind, ShapeDef> = new Map(
  SHAPE_DEFS.map((def) => [def.kind, def]),
);

export function isShapeKind(value: unknown): value is ShapeKind {
  return typeof value === 'string' && DEF_BY_KIND.has(value as ShapeKind);
}

export function shapeDef(kind: ShapeKind): ShapeDef {
  const def = DEF_BY_KIND.get(kind);
  if (def === undefined) throw new RangeError(`Unknown shape kind: ${kind}`);
  return def;
}

/** Layer name stamped for a kind (arrows share "Arrow" like Figma). */
export function shapeLabel(kind: ShapeKind): string {
  return shapeDef(kind).name;
}

/** True when the kind stamps a closed path node instead of a rect/ellipse. */
export function isPathShapeKind(kind: ShapeKind): boolean {
  return shapeDef(kind).node === 'path';
}

/* ------------------------------------------------------------------ */
/* Geometry helpers                                                    */
/* ------------------------------------------------------------------ */

/** Unit-circle cubic constant — the standard Bézier arc approximation. */
const KAPPA = 0.5522847498307936;

type UnitPoint = readonly [number, number];

function unit(points: readonly UnitPoint[]): [number, number][] {
  return points.map(([x, y]) => [x, y]);
}

/** Scales unit-space points into the node's local box (no handles yet). */
function scalePoints(points: readonly [number, number][], width: number, height: number): PathPoint[] {
  return points.map(([x, y]) => ({ x: x * width, y: y * height }));
}

/**
 * Stretches a unit prototype so it exactly fills 0..1 on both axes —
 * polygons inscribed in the unit circle would otherwise leave dead margins
 * when the user drags a tall or wide box (Figma stretches too).
 */
function fillUnit(points: readonly [number, number][]): [number, number][] {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const sx = maxX - minX;
  const sy = maxY - minY;
  return points.map(([x, y]) => [
    sx === 0 ? 0.5 : (x - minX) / sx,
    sy === 0 ? 0.5 : (y - minY) / sy,
  ]);
}

/**
 * Regular n-gon, stretched to fill the unit box. Odd n and hexagons get a
 * vertex at the top; squares-and-multiples (octagon) get a flat top edge —
 * its two top vertices straddle −90° so they land on the same height,
 * matching what design tools draw by default.
 */
function regularPolygon(sides: number): [number, number][] {
  const start =
    -Math.PI / 2 - (sides % 4 === 0 ? Math.PI / sides : 0);
  const raw: [number, number][] = [];
  for (let index = 0; index < sides; index += 1) {
    const angle = start + (index * 2 * Math.PI) / sides;
    raw.push([0.5 + 0.5 * Math.cos(angle), 0.5 + 0.5 * Math.sin(angle)]);
  }
  return fillUnit(raw);
}

/** Five-point star: the classic {5/2} pentagram radii, filled to the box. */
function starPoints(): [number, number][] {
  const outer = 0.5;
  const inner = outer * (Math.cos((2 * Math.PI) / 5) / Math.cos(Math.PI / 5));
  const raw: [number, number][] = [];
  for (let index = 0; index < 10; index += 1) {
    const angle = -Math.PI / 2 + (index * Math.PI) / 5;
    const radius = index % 2 === 0 ? outer : inner;
    raw.push([0.5 + radius * Math.cos(angle), 0.5 + radius * Math.sin(angle)]);
  }
  return fillUnit(raw);
}

function mirrorX(points: readonly [number, number][]): [number, number][] {
  return points.map(([x, y]) => [1 - x, y]);
}

/**
 * Rounded-polygon emission. Every vertex with `radii[i] > 0` becomes an arc
 * pair: the walk leaves the incoming edge at `S` (handle out, tangent
 * preserved) and lands on the outgoing edge at `E` (handle in), leaving the
 * remaining edge segments perfectly straight. Radii clamp to half the
 * shorter adjacent edge so arcs can never overlap.
 */
function roundedContour(
  corners: readonly { readonly x: number; readonly y: number }[],
  radii: readonly number[],
): PathPoint[] {
  const count = corners.length;
  const emitted: PathPoint[] = [];
  for (let index = 0; index < count; index += 1) {
    const corner = corners[index];
    const prev = corners[(index - 1 + count) % count];
    const next = corners[(index + 1) % count];
    if (corner === undefined || prev === undefined || next === undefined) continue;
    const requested = radii[index] ?? 0;
    const back = Math.hypot(prev.x - corner.x, prev.y - corner.y);
    const forward = Math.hypot(next.x - corner.x, next.y - corner.y);
    const radius = Math.min(requested, back * 0.45, forward * 0.45);
    if (radius <= 0) {
      emitted.push({ x: corner.x, y: corner.y });
      continue;
    }
    const toPrev = { x: (prev.x - corner.x) / back, y: (prev.y - corner.y) / back };
    const toNext = { x: (next.x - corner.x) / forward, y: (next.y - corner.y) / forward };
    const start = { x: corner.x + toPrev.x * radius, y: corner.y + toPrev.y * radius };
    const end = { x: corner.x + toNext.x * radius, y: corner.y + toNext.y * radius };
    emitted.push({
      x: start.x,
      y: start.y,
      handleOut: {
        x: start.x - toPrev.x * KAPPA * radius,
        y: start.y - toPrev.y * KAPPA * radius,
      },
    });
    emitted.push({
      x: end.x,
      y: end.y,
      handleIn: {
        x: end.x - toNext.x * KAPPA * radius,
        y: end.y - toNext.y * KAPPA * radius,
      },
    });
  }
  return emitted;
}

/* ------------------------------------------------------------------ */
/* Kind prototypes (unit space)                                        */
/* ------------------------------------------------------------------ */

const PROTOTYPES: Partial<Record<ShapeKind, readonly [number, number][]>> = {
  diamond: [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]],
  triangle: [[0.5, 0], [1, 1], [0, 1]],
  'triangle-down': [[0, 0], [1, 0], [0.5, 1]],
  parallelogram: [[0.25, 0], [1, 0], [0.75, 1], [0, 1]],
  trapezoid: [[0.28, 0], [0.72, 0], [1, 1], [0, 1]],
  cross: [
    [1 / 3, 0], [2 / 3, 0], [2 / 3, 1 / 3], [1, 1 / 3], [1, 2 / 3], [2 / 3, 2 / 3],
    [2 / 3, 1], [1 / 3, 1], [1 / 3, 2 / 3], [0, 2 / 3], [0, 1 / 3], [1 / 3, 1 / 3],
  ],
  // Shaft along the bottom, head pointing up at the bend — a right-angle arrow.
  'bent-arrow': [
    [0, 0.56], [0.33, 0.56], [0.33, 0.3], [0.2, 0.3], [0.44, 0.02], [0.68, 0.3],
    [0.55, 0.3], [0.55, 0.78], [0, 0.78],
  ],
};

const POLYGON_SIDES: Partial<Record<ShapeKind, number>> = {
  pentagon: 5,
  hexagon: 6,
  octagon: 8,
};

function arrowRightPoints(): [number, number][] {
  return unit([
    [0, 1 / 3], [0.5, 1 / 3], [0.5, 0], [1, 0.5], [0.5, 1], [0.5, 2 / 3], [0, 2 / 3],
  ]);
}

/* ------------------------------------------------------------------ */
/* Curved kinds (computed directly in local units)                     */
/* ------------------------------------------------------------------ */

/** Rounded rect body plus a bottom-left tail — corners stay truly round. */
function speechBubbleContour(width: number, height: number): PathContour {
  const bodyH = height * 0.72;
  const radius = Math.min(width, bodyH) * 0.14;
  const corners = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: bodyH },
    { x: width * 0.36, y: bodyH },
    { x: width * 0.2, y: height },
    { x: width * 0.14, y: bodyH },
    { x: 0, y: bodyH },
  ];
  const radii = [radius, radius, radius, 0, 0, 0, radius];
  return { points: roundedContour(corners, radii), closed: true };
}

/** Two elliptical caps joined by straight sides — the classic database drum. */
function cylinderContour(width: number, height: number): PathContour {
  const b = Math.min(height * 0.25, width * 0.5); // cap semi-height
  const a = width / 2; // cap semi-width
  const cx = a;
  const kb = KAPPA * b;
  const ka = KAPPA * a;
  const points: PathPoint[] = [
    // Top cap, left → right over the crown.
    { x: 0, y: b, handleOut: { x: 0, y: b - kb } },
    {
      x: cx,
      y: 0,
      handleIn: { x: cx - ka, y: 0 },
      handleOut: { x: cx + ka, y: 0 },
    },
    { x: width, y: b, handleIn: { x: width, y: b - kb } },
    // Right side, straight down.
    { x: width, y: height - b },
    // Bottom cap, right → left under the belly (same winding as the top).
    {
      x: cx,
      y: height,
      handleIn: { x: cx + ka, y: height },
      handleOut: { x: cx - ka, y: height },
    },
    { x: 0, y: height - b, handleIn: { x: 0, y: height - b + kb } },
  ];
  return { points, closed: true };
}

/** Banner whose right edge swings in one S-curve — everything inside the box. */
function flagContour(width: number, height: number): PathContour {
  const edge = width * 0.82;
  const points: PathPoint[] = [
    { x: 0, y: 0 },
    { x: edge, y: 0, handleOut: { x: width * 0.97, y: height * 0.3 } },
    { x: edge, y: height, handleIn: { x: width * 0.67, y: height * 0.7 } },
    { x: 0, y: height },
  ];
  return { points, closed: true };
}

/**
 * Contours for a path-materialised kind, in node-local units exactly filling
 * `width × height`. Rectangle/ellipse kinds throw — they must stamp their
 * native node types instead (see `isPathShapeKind`).
 */
export function shapeContours(kind: ShapeKind, width: number, height: number): readonly PathContour[] {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const prototype = PROTOTYPES[kind];
  if (prototype !== undefined) {
    return [{ points: scalePoints(prototype, w, h), closed: true }];
  }
  if (kind === 'arrow-right') {
    return [{ points: scalePoints(arrowRightPoints(), w, h), closed: true }];
  }
  if (kind === 'arrow-left') {
    return [{ points: scalePoints(mirrorX(arrowRightPoints()), w, h), closed: true }];
  }
  if (kind === 'star') {
    return [{ points: scalePoints(starPoints(), w, h), closed: true }];
  }
  const sides = POLYGON_SIDES[kind];
  if (sides !== undefined) {
    return [{ points: scalePoints(regularPolygon(sides), w, h), closed: true }];
  }
  if (kind === 'speech-bubble') return [speechBubbleContour(w, h)];
  if (kind === 'cylinder') return [cylinderContour(w, h)];
  if (kind === 'flag') return [flagContour(w, h)];
  throw new RangeError(`Shape kind ${kind} is not a path shape`);
}

/**
 * SVG path data for a kind's glyph, drawn into a `size × size` viewBox with a
 * small inset — the flyout icons are the EXACT geometry the tool stamps, so
 * the menu teaches the truth. Rectangle/ellipse kinds emit primitive shapes.
 */
export function shapeGlyphPath(kind: ShapeKind, size: number, inset = 2): string {
  const box = size - inset * 2;
  if (kind === 'ellipse') {
    const r = box / 2;
    const c = inset + r;
    return `M ${inset} ${c} a ${r} ${r} 0 1 0 ${box} 0 a ${r} ${r} 0 1 0 ${-box} 0 Z`;
  }
  if (kind === 'rectangle' || kind === 'rounded-rectangle') {
    const x0 = inset;
    const y0 = inset;
    const x1 = inset + box;
    const y1 = inset + box;
    const r = kind === 'rounded-rectangle' ? box * 0.18 : 0;
    if (r <= 0) return `M ${x0} ${y0} H ${x1} V ${y1} H ${x0} Z`;
    const arc = `A ${round2(r)} ${round2(r)} 0 0 1`;
    return [
      `M ${round2(x0 + r)} ${y0}`,
      `H ${round2(x1 - r)}`, `${arc} ${x1} ${round2(y0 + r)}`,
      `V ${round2(y1 - r)}`, `${arc} ${round2(x1 - r)} ${y1}`,
      `H ${round2(x0 + r)}`, `${arc} ${x0} ${round2(y1 - r)}`,
      `V ${round2(y0 + r)}`, `${arc} ${round2(x0 + r)} ${y0}`,
      'Z',
    ].join(' ');
  }
  const contours = shapeContours(kind, box, box);
  const contour = contours[0];
  if (contour === undefined) return '';
  const parts: string[] = [];
  const points = contour.points;
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    if (point === undefined) continue;
    const x = point.x + inset;
    const y = point.y + inset;
    if (index === 0) {
      parts.push(`M ${round2(x)} ${round2(y)}`);
      continue;
    }
    const prev = points[index - 1];
    if (prev === undefined) continue;
    if (prev.handleOut !== undefined || point.handleIn !== undefined) {
      const c1 = prev.handleOut ?? { x: prev.x, y: prev.y };
      const c2 = point.handleIn ?? { x: point.x, y: point.y };
      parts.push(
        `C ${round2(c1.x + inset)} ${round2(c1.y + inset)} ${round2(c2.x + inset)} ${round2(c2.y + inset)} ${round2(x)} ${round2(y)}`,
      );
    } else {
      parts.push(`L ${round2(x)} ${round2(y)}`);
    }
  }
  parts.push('Z');
  return parts.join(' ');
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

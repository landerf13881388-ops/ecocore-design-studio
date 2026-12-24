import { applyToPoint } from '../math/matrix';
import type { Vec2 } from '../math/vec2';
import type { EllipseNode, PathContour, PathNode, PathPoint, RectNode } from '../scene/node';
import { resolveBoxedCornerRadii } from '../input/corner';
import { pathSegments, type PathSegment } from '../scene/path';

/** Cubic control distance that approximates one quarter of a circle. */
const QUARTER_CIRCLE_KAPPA = (4 / 3) * Math.tan(Math.PI / 8);
const DEFAULT_FLATTEN_TOLERANCE = 0.5;
const DEFAULT_MAX_FLATTEN_DEPTH = 12;

export interface AdaptiveFlattenOptions {
  /** Maximum distance, in local units, between a cubic and its polyline. */
  readonly tolerance?: number;
  /** Recursion guard for pathological or adversarial cubic handles. */
  readonly maxDepth?: number;
}

export type PolygonPoint = [number, number];
export type PolygonRing = PolygonPoint[];
export type Polygon = PolygonRing[];
export type MultiPolygon = Polygon[];

export type BooleanInputNode = RectNode | EllipseNode | PathNode;
type BooleanGeometryNode =
  | Pick<RectNode, 'type' | 'size' | 'cornerRadius' | 'cornerRadii'>
  | Pick<EllipseNode, 'type' | 'size' | 'cornerRadius'>
  | Pick<PathNode, 'type' | 'size' | 'cornerRadius' | 'contours'>;

function flattenTolerance(options: AdaptiveFlattenOptions): number {
  return Number.isFinite(options.tolerance) && (options.tolerance ?? 0) > 0
    ? (options.tolerance as number)
    : DEFAULT_FLATTEN_TOLERANCE;
}

function flattenDepth(options: AdaptiveFlattenOptions): number {
  const requested = options.maxDepth ?? DEFAULT_MAX_FLATTEN_DEPTH;
  return Math.max(1, Math.min(18, Math.trunc(Number.isFinite(requested) ? requested : DEFAULT_MAX_FLATTEN_DEPTH)));
}

/**
 * Converts a RectNode's actual local fill geometry into one closed contour.
 * A rounded rectangle is eight anchors: four straight edge endpoints and four
 * quarter-arc endpoints. The arc endpoints carry cubic handles, so Boolean
 * input normalization does not silently replace a rounded rectangle with an
 * axis-aligned sharp box.
 */
export function roundedRectContour(
  node: Pick<RectNode, 'size' | 'cornerRadius' | 'cornerRadii'>,
): PathContour {
  const width = node.size.width;
  const height = node.size.height;
  const radii = resolveBoxedCornerRadii(
    width,
    height,
    node.cornerRadii ?? [node.cornerRadius, node.cornerRadius, node.cornerRadius, node.cornerRadius],
  );
  const [tl, tr, br, bl] = radii;
  if (tl === 0 && tr === 0 && br === 0 && bl === 0) {
    return {
      closed: true,
      points: [
        { x: 0, y: 0 },
        { x: width, y: 0 },
        { x: width, y: height },
        { x: 0, y: height },
      ],
    };
  }

  // Eight anchors: each corner's quarter-arc endpoints carry cubic handles
  // sized from that corner's own radius (kappa = r * QUARTER_CIRCLE_KAPPA).
  const kap = (r: number): number => r * QUARTER_CIRCLE_KAPPA;
  return {
    closed: true,
    points: [
      { x: tl, y: 0, handleIn: { x: tl - kap(tl), y: 0 } },
      {
        x: width - tr,
        y: 0,
        handleOut: { x: width - tr + kap(tr), y: 0 },
      },
      {
        x: width,
        y: tr,
        handleIn: { x: width, y: tr - kap(tr) },
      },
      { x: width, y: height - br, handleOut: { x: width, y: height - br + kap(br) } },
      {
        x: width - br,
        y: height,
        handleIn: { x: width - br + kap(br), y: height },
      },
      { x: bl, y: height, handleOut: { x: bl - kap(bl), y: height } },
      {
        x: 0,
        y: height - bl,
        handleIn: { x: 0, y: height - bl + kap(bl) },
      },
      { x: 0, y: tl, handleOut: { x: 0, y: tl - kap(tl) } },
    ],
  };
}

function midpoint(a: Vec2, b: Vec2): Vec2 {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function lineDistance(point: Vec2, start: Vec2, end: Vec2): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return Math.hypot(point.x - start.x, point.y - start.y);
  return Math.abs(dy * point.x - dx * point.y + end.x * start.y - end.y * start.x) / length;
}

function cubicFlatness(segment: PathSegment): number {
  if (segment.control1 === undefined && segment.control2 === undefined) return 0;
  const control1 = segment.control1 ?? segment.from;
  const control2 = segment.control2 ?? segment.to;
  return Math.max(
    lineDistance(control1, segment.from, segment.to),
    lineDistance(control2, segment.from, segment.to),
  );
}

function splitCubic(segment: PathSegment): [PathSegment, PathSegment] {
  const control1 = segment.control1 ?? segment.from;
  const control2 = segment.control2 ?? segment.to;
  const leftControl = midpoint(segment.from, control1);
  const rightControl = midpoint(control2, segment.to);
  const middle = midpoint(leftControl, rightControl);
  const centreLeft = midpoint(leftControl, middle);
  const centreRight = midpoint(middle, rightControl);
  return [
    {
      from: segment.from,
      to: middle,
      control1: leftControl,
      control2: centreLeft,
    },
    {
      from: middle,
      to: segment.to,
      control1: centreRight,
      control2: rightControl,
    },
  ];
}

/** Adaptive cubic-to-polyline flattening used at the Boolean boundary. */
export function flattenBooleanSegment(
  segment: PathSegment,
  options: AdaptiveFlattenOptions = {},
): readonly Vec2[] {
  if (segment.control1 === undefined && segment.control2 === undefined) {
    return [segment.from, segment.to];
  }
  const tolerance = flattenTolerance(options);
  const maxDepth = flattenDepth(options);
  const result: Vec2[] = [segment.from];
  const visit = (current: PathSegment, depth: number): void => {
    if (depth >= maxDepth || cubicFlatness(current) <= tolerance) {
      result.push(current.to);
      return;
    }
    const [left, right] = splitCubic(current);
    visit(left, depth + 1);
    visit(right, depth + 1);
  };
  visit(segment, 0);
  return result;
}

function samePoint(a: Vec2, b: Vec2): boolean {
  return a.x === b.x && a.y === b.y;
}

/** Flattens a closed PathContour and removes the duplicate closing point. */
export function flattenBooleanContour(
  contour: PathContour,
  options: AdaptiveFlattenOptions = {},
): readonly Vec2[] {
  if (!contour.closed || contour.points.length < 3) return [];
  const result: Vec2[] = [];
  for (const segment of pathSegments(contour.points, true)) {
    const flattened = flattenBooleanSegment(segment, options);
    if (result.length === 0) result.push(...flattened);
    else result.push(...flattened.slice(1));
  }
  if (result.length > 1 && samePoint(result[0]!, result[result.length - 1]!)) result.pop();
  return result.length >= 3 ? result : [];
}

/** Converts an ellipse to an adaptive polygon in the node's local coordinates. */
export function ellipseContour(
  node: Pick<EllipseNode, 'size'>,
  options: AdaptiveFlattenOptions = {},
): PathContour {
  const width = node.size.width;
  const height = node.size.height;
  const radius = Math.max(width, height) / 2;
  const tolerance = flattenTolerance(options);
  const angleStep = radius === 0 ? Math.PI / 2 : 2 * Math.acos(Math.max(-1, 1 - tolerance / radius));
  const segments = Math.max(16, Math.min(2048, Math.ceil((Math.PI * 2) / Math.max(angleStep, Math.PI / 1024))));
  const points: PathPoint[] = [];
  for (let index = 0; index < segments; index += 1) {
    const angle = (index / segments) * Math.PI * 2;
    points.push({
      x: width / 2 + (width / 2) * Math.cos(angle),
      y: height / 2 + (height / 2) * Math.sin(angle),
    });
  }
  return { closed: true, points };
}

/**
 * v37: converts an ellipse into a four-anchor closed Bézier contour — the
 * classic kappa quarter-circle approximation (the same constant the cylinder
 * cap uses), so "convert to vector" hands the node editor four draggable
 * anchors instead of the polygonised Boolean flatten. The rendered oval is
 * visually identical to the parametric ellipse.
 */
export function bezierEllipseContour(node: Pick<EllipseNode, 'size'>): PathContour {
  const width = Math.max(1, node.size.width);
  const height = Math.max(1, node.size.height);
  const cx = width / 2;
  const cy = height / 2;
  const ka = cx * QUARTER_CIRCLE_KAPPA;
  const kb = cy * QUARTER_CIRCLE_KAPPA;
  return {
    closed: true,
    points: [
      // Left → top → right → bottom, clockwise in y-down local space. Every
      // anchor carries a mirrored handle pair so the oval stays smooth when
      // the user drags any single anchor.
      { x: 0, y: cy, handleIn: { x: 0, y: cy + kb }, handleOut: { x: 0, y: cy - kb } },
      { x: cx, y: 0, handleIn: { x: cx - ka, y: 0 }, handleOut: { x: cx + ka, y: 0 } },
      {
        x: width,
        y: cy,
        handleIn: { x: width, y: cy - kb },
        handleOut: { x: width, y: cy + kb },
      },
      {
        x: cx,
        y: height,
        handleIn: { x: cx + ka, y: height },
        handleOut: { x: cx - ka, y: height },
      },
    ],
  };
}

/** Converts any supported Boolean input node to local polygon rings. */
export function nodeLocalBooleanRings(
  node: BooleanGeometryNode,
  options: AdaptiveFlattenOptions = {},
): readonly (readonly Vec2[])[] {
  if (node.type === 'rect') {
    return [flattenBooleanContour(roundedRectContour(node), options)];
  }
  if (node.type === 'ellipse') {
    return [flattenBooleanContour(ellipseContour(node, options), options)];
  }
  if (node.type === 'path') {
    return node.contours
      .filter((contour) => contour.closed)
      .map((contour) => flattenBooleanContour(contour, options))
      .filter((ring) => ring.length >= 3);
  }
  return [];
}

function signedArea(ring: readonly Vec2[]): number {
  let area = 0;
  for (let index = 0; index < ring.length; index += 1) {
    const current = ring[index]!;
    const next = ring[(index + 1) % ring.length]!;
    area += current.x * next.y - next.x * current.y;
  }
  return area / 2;
}

function pointOnSegment(point: Vec2, a: Vec2, b: Vec2): boolean {
  const cross = (point.x - a.x) * (b.y - a.y) - (point.y - a.y) * (b.x - a.x);
  if (Math.abs(cross) > 1e-9) return false;
  return (
    point.x >= Math.min(a.x, b.x) - 1e-9 &&
    point.x <= Math.max(a.x, b.x) + 1e-9 &&
    point.y >= Math.min(a.y, b.y) - 1e-9 &&
    point.y <= Math.max(a.y, b.y) + 1e-9
  );
}

function pointInRing(point: Vec2, ring: readonly Vec2[]): boolean {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const current = ring[index]!;
    const prior = ring[previous]!;
    if (pointOnSegment(point, prior, current)) return true;
    const crosses = (current.y > point.y) !== (prior.y > point.y);
    if (crosses && point.x < ((prior.x - current.x) * (point.y - current.y)) / (prior.y - current.y) + current.x) {
      inside = !inside;
    }
  }
  return inside;
}

interface RingInfo {
  readonly points: readonly Vec2[];
  readonly area: number;
  readonly parent: number | undefined;
  readonly windingBefore: number;
  readonly windingAfter: number;
}

/**
 * Groups PathNode contours into polygon-clipping polygons while preserving
 * nonzero-winding holes. A nested contour becomes a hole only when its signed
 * winding cancels the winding accumulated by its ancestors; a contour nested
 * inside that hole becomes a new filled island.
 */
export function ringsToMultiPolygon(rings: readonly (readonly Vec2[])[]): MultiPolygon {
  const usable = rings
    .map((points) => points.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y)))
    .filter((points) => points.length >= 3 && Math.abs(signedArea(points)) > 1e-9);
  const areas = usable.map((points) => signedArea(points));
  const parents = usable.map((ring, index) => {
    const sample = ring[0]!;
    let parent: number | undefined;
    let parentArea = Number.POSITIVE_INFINITY;
    for (let candidate = 0; candidate < usable.length; candidate += 1) {
      if (candidate === index || Math.abs(areas[candidate]!) <= Math.abs(areas[index]!)) continue;
      if (pointInRing(sample, usable[candidate]!)) {
        const candidateArea = Math.abs(areas[candidate]!);
        if (candidateArea < parentArea) {
          parent = candidate;
          parentArea = candidateArea;
        }
      }
    }
    return parent;
  });

  const infos: RingInfo[] = usable.map((points, index) => {
    const chain: number[] = [];
    let current = parents[index];
    while (current !== undefined) {
      chain.push(current);
      current = parents[current];
    }
    const windingBefore = chain.reduce((sum, ancestor) => sum + Math.sign(areas[ancestor]!), 0);
    return {
      points,
      area: areas[index]!,
      parent: parents[index],
      windingBefore,
      windingAfter: windingBefore + Math.sign(areas[index]!),
    };
  });

  const isOuter = infos.map((info) => info.windingAfter !== 0);
  const polygons: MultiPolygon = [];
  const polygonForOuter = new Map<number, Polygon>();
  for (let index = 0; index < infos.length; index += 1) {
    if (!isOuter[index]) continue;
    const info = infos[index]!;
    const polygon: Polygon = [info.points.map((point) => [point.x, point.y])];
    polygons.push(polygon);
    polygonForOuter.set(index, polygon);
  }

  for (let index = 0; index < infos.length; index += 1) {
    if (isOuter[index]) continue;
    let owner = infos[index]!.parent;
    while (owner !== undefined && !isOuter[owner]) owner = infos[owner]!.parent;
    const polygon = owner === undefined ? undefined : polygonForOuter.get(owner);
    if (polygon !== undefined) {
      polygon.push(infos[index]!.points.map((point) => [point.x, point.y]));
    }
  }
  return polygons;
}

/** Converts one supported node to polygon-clipping's MultiPolygon shape. */
export function nodeToMultiPolygon(
  node: BooleanInputNode,
  options: AdaptiveFlattenOptions = {},
): MultiPolygon {
  return ringsToMultiPolygon(nodeLocalBooleanRings(node, options));
}

/** Transforms every point in a MultiPolygon without changing its ring topology. */
export function transformMultiPolygon(
  geometry: MultiPolygon,
  transform: (point: Vec2) => Vec2,
): MultiPolygon {
  return geometry.map((polygon) =>
    polygon.map((ring) => ring.map(([x, y]) => {
      const point = transform({ x, y });
      return [point.x, point.y];
    })),
  );
}

/** Returns the axis-aligned bounds of polygon-clipping output. */
export function multiPolygonBounds(geometry: MultiPolygon): {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
} | null {
  const values: Vec2[] = [];
  for (const polygon of geometry) {
    for (const ring of polygon) {
      for (const [x, y] of ring) values.push({ x, y });
    }
  }
  if (values.length === 0) return null;
  return {
    minX: Math.min(...values.map((point) => point.x)),
    minY: Math.min(...values.map((point) => point.y)),
    maxX: Math.max(...values.map((point) => point.x)),
    maxY: Math.max(...values.map((point) => point.y)),
  };
}

/** Converts polygon-clipping output rings into canonical PathContours. */
export function multiPolygonToContours(geometry: MultiPolygon): readonly PathContour[] {
  const contours: PathContour[] = [];
  for (const polygon of geometry) {
    for (const ring of polygon) {
      const points = ring.map(([x, y]) => ({ x, y }));
      if (points.length > 1 && samePoint(points[0]!, points[points.length - 1]!)) points.pop();
      if (points.length >= 3 && Math.abs(signedArea(points)) > 1e-9) {
        contours.push({ points, closed: true });
      }
    }
  }
  return contours;
}

/** Useful for tests and adapters that need one local point transformed. */
export function transformPoint(transform: import('../math/matrix').Matrix, point: Vec2): Vec2 {
  return applyToPoint(transform, point);
}

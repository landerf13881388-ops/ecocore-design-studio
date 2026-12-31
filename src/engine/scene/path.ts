import type { Rect } from '../math/rect';
import type { Vec2 } from '../math/vec2';
import type { PathContour, PathNode, PathPoint } from './node';

export interface PathSegment {
  readonly from: Vec2;
  readonly to: Vec2;
  readonly control1?: Vec2;
  readonly control2?: Vec2;
}

function copyPoint(point: Vec2): Vec2 {
  return { x: point.x, y: point.y };
}

/** Expands the ordered points into line or cubic segments, including closure. */
export function pathSegments(points: readonly PathPoint[], closed: boolean): readonly PathSegment[] {
  if (points.length < 2) return [];
  const result: PathSegment[] = [];
  const count = closed ? points.length : points.length - 1;
  for (let index = 0; index < count; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    if (current === undefined || next === undefined) continue;
    const control1 = current.handleOut === undefined ? undefined : copyPoint(current.handleOut);
    const control2 = next.handleIn === undefined ? undefined : copyPoint(next.handleIn);
    result.push({
      from: { x: current.x, y: current.y },
      to: { x: next.x, y: next.y },
      ...(control1 === undefined && control2 === undefined
        ? {}
        : {
            control1: control1 ?? { x: current.x, y: current.y },
            control2: control2 ?? { x: next.x, y: next.y },
          }),
    });
  }
  return result;
}

export function cubicPoint(segment: PathSegment, t: number): Vec2 {
  const c1 = segment.control1 ?? segment.from;
  const c2 = segment.control2 ?? segment.to;
  const inverse = 1 - t;
  return {
    x:
      inverse * inverse * inverse * segment.from.x +
      3 * inverse * inverse * t * c1.x +
      3 * inverse * t * t * c2.x +
      t * t * t * segment.to.x,
    y:
      inverse * inverse * inverse * segment.from.y +
      3 * inverse * inverse * t * c1.y +
      3 * inverse * t * t * c2.y +
      t * t * t * segment.to.y,
  };
}

/** A conservative local path bounds including every contour and Bézier handle. */
export function pathLocalBounds(node: Pick<PathNode, 'contours'>): Rect | null {
  const values: Vec2[] = [];
  for (const contour of node.contours) {
    for (const segment of pathSegments(contour.points, contour.closed)) {
      values.push(segment.from, segment.to);
      if (segment.control1 !== undefined) values.push(segment.control1);
      if (segment.control2 !== undefined) values.push(segment.control2);
    }
  }
  if (values.length === 0) return null;
  const minX = Math.min(...values.map((point) => point.x));
  const minY = Math.min(...values.map((point) => point.y));
  const maxX = Math.max(...values.map((point) => point.x));
  const maxY = Math.max(...values.map((point) => point.y));
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function distanceToSegment(point: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return Math.hypot(point.x - a.x, point.y - a.y);
  const t = Math.max(
    0,
    Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared),
  );
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
}

/** Flattens a segment for hit-testing and point-in-fill without touching Canvas. */
export function flattenPathSegment(segment: PathSegment, steps = 20): readonly Vec2[] {
  const safeSteps = Math.max(1, Math.trunc(steps));
  const points: Vec2[] = [];
  for (let index = 0; index <= safeSteps; index += 1) {
    points.push(cubicPoint(segment, index / safeSteps));
  }
  return points;
}

/** Winding number for one closed contour; nonzero matches Canvas's default fill rule. */
function contourWindingNumber(point: Vec2, polygon: readonly Vec2[]): number {
  let winding = 0;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const current = polygon[index];
    const prior = polygon[previous];
    if (current === undefined || prior === undefined) continue;
    if (prior.y <= point.y) {
      if (current.y > point.y && (current.x - prior.x) * (point.y - prior.y) - (point.x - prior.x) * (current.y - prior.y) > 0) {
        winding += 1;
      }
    } else if (
      current.y <= point.y &&
      (current.x - prior.x) * (point.y - prior.y) - (point.x - prior.x) * (current.y - prior.y) < 0
    ) {
      winding -= 1;
    }
  }
  return winding;
}

/**
 * Tests a local point against path ink and, for closed filled contours, the
 * nonzero interior. Curves are flattened deterministically; the engine never
 * depends on a DOM Path2D implementation for hit-testing.
 */
export function hitPath(
  node: Pick<PathNode, 'contours' | 'fills' | 'strokes'>,
  point: Vec2,
  tolerance = 0,
): boolean {
  if (node.contours.length === 0) return false;
  let nearest = Number.POSITIVE_INFINITY;
  let winding = 0;
  for (const contour of node.contours) {
    const segments = pathSegments(contour.points, contour.closed);
    const polygon: Vec2[] = [];
    for (const segment of segments) {
      const flattened = flattenPathSegment(segment);
      if (polygon.length === 0) polygon.push(...flattened);
      else polygon.push(...flattened.slice(1));
      for (let index = 1; index < flattened.length; index += 1) {
        const a = flattened[index - 1];
        const b = flattened[index];
        if (a !== undefined && b !== undefined) {
          nearest = Math.min(nearest, distanceToSegment(point, a, b));
        }
      }
    }
    if (contour.closed && node.fills.length > 0) {
      winding += contourWindingNumber(point, polygon);
    }
  }
  const strokeWidth = node.strokes[0]?.width ?? 0;
  if (strokeWidth > 0 && nearest <= strokeWidth / 2 + tolerance) return true;
  return node.fills.length > 0 && winding !== 0;
}

/** Returns the first contour for legacy single-contour editing surfaces. */
export function firstPathContour(node: Pick<PathNode, 'contours'>): PathContour | undefined {
  return node.contours[0];
}

const contoursLengthCache = new WeakMap<object, number>();

/**
 * Estimates total arc length across all path contours (linear + cubic Bézier),
 * cached by contours array reference for zero per-frame allocation in Canvas2D.
 */
export function computeContoursLength(contours: readonly PathContour[], stepsPerCubic = 16): number {
  const cached = contoursLengthCache.get(contours);
  if (cached !== undefined && stepsPerCubic === 16) return cached;
  let total = 0;
  const safeSteps = Math.max(4, Math.trunc(stepsPerCubic));
  for (const contour of contours) {
    const segments = pathSegments(contour.points, contour.closed);
    for (const seg of segments) {
      if (seg.control1 === undefined && seg.control2 === undefined) {
        total += Math.hypot(seg.to.x - seg.from.x, seg.to.y - seg.from.y);
      } else {
        let prev = seg.from;
        for (let i = 1; i <= safeSteps; i += 1) {
          const pt = cubicPoint(seg, i / safeSteps);
          total += Math.hypot(pt.x - prev.x, pt.y - prev.y);
          prev = pt;
        }
      }
    }
  }
  const safeTotal = Number.isFinite(total) && total > 0 ? total : 0;
  if (stepsPerCubic === 16) contoursLengthCache.set(contours, safeTotal);
  return safeTotal;
}

export interface TrimDashPattern {
  readonly mode: 'full' | 'empty' | 'trimmed';
  readonly dashArray: readonly [number, number];
  readonly dashOffset: number;
}

/**
 * Converts Trim Paths parameters (`start`, `end` in `0..100`, `offset` in degrees)
 * into deterministic Canvas2D/CSS/SVG stroke-dasharray & stroke-dashoffset values.
 */
export function resolveTrimDashPattern(
  totalLength: number,
  rawStart = 0,
  rawEnd = 100,
  rawOffsetDeg = 0,
): TrimDashPattern {
  const len = Number.isFinite(totalLength) && totalLength > 0 ? totalLength : 0;
  const sClamped = Math.max(0, Math.min(100, Number.isFinite(rawStart) ? rawStart : 0));
  const eClamped = Math.max(0, Math.min(100, Number.isFinite(rawEnd) ? rawEnd : 100));
  const startPct = Math.min(sClamped, eClamped);
  const endPct = Math.max(sClamped, eClamped);
  const offsetDeg = Number.isFinite(rawOffsetDeg) ? rawOffsetDeg : 0;

  if (startPct <= 0.001 && endPct >= 99.999) {
    return { mode: 'full', dashArray: [len, 0], dashOffset: 0 };
  }
  if (len <= 0.001 || endPct - startPct <= 0.001) {
    return { mode: 'empty', dashArray: [0, Math.max(1, len)], dashOffset: 0 };
  }

  const visibleLen = ((endPct - startPct) / 100) * len;
  const gapLen = Math.max(0, len - visibleLen) + len * 0.01;
  const normalizedOffset = ((offsetDeg % 360) + 360) % 360;
  const shift = (startPct / 100 + normalizedOffset / 360) * len;
  // Positive dash shifts backwards so subtracting `shift` advances start along path.
  const dashOffset = -(shift % len);

  return {
    mode: 'trimmed',
    dashArray: [visibleLen, Math.max(0.01, gapLen)],
    dashOffset: Number.isFinite(dashOffset) ? dashOffset : 0,
  };
}


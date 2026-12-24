import type { Vec2 } from './vec2';
import type { Rect } from './rect';

/**
 * A 2D affine transform stored in column-major SVG/Canvas order:
 *
 *     | a  c  e |
 *     | b  d  f |
 *     | 0  0  1 |
 *
 *   x' = a * x + c * y + e
 *   y' = b * x + d * y + f
 *
 * This is the exact layout expected by `CanvasRenderingContext2D.transform`.
 */
export interface Matrix {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

export const IDENTITY: Matrix = Object.freeze({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });

export function identity(): Matrix {
  return IDENTITY;
}

export function translation(tx: number, ty: number): Matrix {
  return { a: 1, b: 0, c: 0, d: 1, e: tx, f: ty };
}

export function rotation(radians: number): Matrix {
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 };
}

export function scaling(sx: number, sy: number = sx): Matrix {
  return { a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 };
}

/** Returns `a` followed by `b` (i.e. the matrix product `b * a`). */
export function multiply(a: Matrix, b: Matrix): Matrix {
  return {
    a: b.a * a.a + b.c * a.b,
    b: b.b * a.a + b.d * a.b,
    c: b.a * a.c + b.c * a.d,
    d: b.b * a.c + b.d * a.d,
    e: b.a * a.e + b.c * a.f + b.e,
    f: b.b * a.e + b.d * a.f + b.f,
  };
}

/** Composes matrices left-to-right, applying the first one first. */
export function compose(...matrices: Matrix[]): Matrix {
  return matrices.reduce<Matrix>((acc, m) => multiply(acc, m), IDENTITY);
}

export function determinant(m: Matrix): number {
  return m.a * m.d - m.b * m.c;
}

export function invert(m: Matrix): Matrix | null {
  const det = determinant(m);
  if (det === 0) return null;
  const inv = 1 / det;
  return {
    a: m.d * inv,
    b: -m.b * inv,
    c: -m.c * inv,
    d: m.a * inv,
    e: (m.c * m.f - m.d * m.e) * inv,
    f: (m.b * m.e - m.a * m.f) * inv,
  };
}

export function applyToPoint(m: Matrix, p: Vec2): Vec2 {
  return {
    x: m.a * p.x + m.c * p.y + m.e,
    y: m.b * p.x + m.d * p.y + m.f,
  };
}

/** Applies only the linear part, ignoring translation — useful for directions. */
export function applyToVector(m: Matrix, v: Vec2): Vec2 {
  return {
    x: m.a * v.x + m.c * v.y,
    y: m.b * v.x + m.d * v.y,
  };
}

/** The axis-aligned bounding box of `r` after being transformed by `m`. */
export function transformRect(m: Matrix, r: Rect): Rect {
  const pts = [
    applyToPoint(m, { x: r.x, y: r.y }),
    applyToPoint(m, { x: r.x + r.width, y: r.y }),
    applyToPoint(m, { x: r.x + r.width, y: r.y + r.height }),
    applyToPoint(m, { x: r.x, y: r.y + r.height }),
  ] as const;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * On-screen size of a `width × height` rect under an affine map, as a plain
 * `{ width, height }` pair — the closed form of `transformRect`'s extents for
 * an axis-aligned rect (`w·|a| + h·|c|`, `w·|b| + h·|d|`).
 *
 * v52.7: the painter's image path sizes its display-resolution surfaces per
 * image per frame; at far zoom-out 72 visible photos × 120 paints/s turned
 * transformRect's six short-lived objects (4 points + array + rect) into
 * ~15 MB of garbage per 4 s zoom sweep — the residual GC stalls the v52.6
 * report caught with zero builds and zero evictions. Translation is ignored
 * by construction: extents never depend on `e`/`f`.
 */
export function rectExtents(
  m: Matrix,
  width: number,
  height: number,
): { width: number; height: number } {
  return {
    width: width * Math.abs(m.a) + height * Math.abs(m.c),
    height: width * Math.abs(m.b) + height * Math.abs(m.d),
  };
}

/** Round-trips through a matrix, returning `null` for singular transforms. */
export function toInversePoint(m: Matrix, p: Vec2): Vec2 | null {
  const inv = invert(m);
  return inv === null ? null : applyToPoint(inv, p);
}

export function matrixEquals(a: Matrix, b: Matrix, epsilon = 1e-6): boolean {
  return (
    Math.abs(a.a - b.a) <= epsilon &&
    Math.abs(a.b - b.b) <= epsilon &&
    Math.abs(a.c - b.c) <= epsilon &&
    Math.abs(a.d - b.d) <= epsilon &&
    Math.abs(a.e - b.e) <= epsilon &&
    Math.abs(a.f - b.f) <= epsilon
  );
}

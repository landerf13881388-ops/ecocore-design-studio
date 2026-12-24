import { describe, expect, it } from 'vitest';
import { add, cross, distance, length, normalize, rotate, rotateAround, scale, sub, vec2Equals, type Vec2 } from './vec2';
import {
  bottom,
  center,
  containsPoint,
  intersects,
  intersection,
  inflate,
  rect,
  rectEquals,
  rectFromPoints,
  union,
} from './rect';
import {
  applyToPoint,
  compose,
  IDENTITY,
  invert,
  matrixEquals,
  multiply,
  rectExtents,
  rotation,
  scaling,
  transformRect,
  translation,
} from './matrix';

const close = (a: Vec2, b: Vec2) => expect(vec2Equals(a, b, 1e-9)).toBe(true);

describe('vec2', () => {
  it('adds and subtracts', () => {
    close(add({ x: 1, y: 2 }, { x: 3, y: 4 }), { x: 4, y: 6 });
    close(sub({ x: 3, y: 4 }, { x: 1, y: 2 }), { x: 2, y: 2 });
  });

  it('computes length and normalises', () => {
    expect(length({ x: 3, y: 4 })).toBe(5);
    close(normalize({ x: 0, y: 5 }), { x: 0, y: 1 });
    close(normalize({ x: 0, y: 0 }), { x: 0, y: 0 });
  });

  it('computes distance and cross product', () => {
    expect(distance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
    expect(cross({ x: 1, y: 0 }, { x: 0, y: 1 })).toBe(1);
  });

  it('scales', () => {
    close(scale({ x: 2, y: -3 }, 2), { x: 4, y: -6 });
  });

  it('rotates by 90 degrees', () => {
    close(rotate({ x: 1, y: 0 }, Math.PI / 2), { x: 0, y: 1 });
  });

  it('rotates around an arbitrary origin', () => {
    close(rotateAround({ x: 2, y: 1 }, { x: 1, y: 1 }, Math.PI / 2), { x: 1, y: 2 });
  });

  it('treats nearly equal vectors as equal', () => {
    expect(vec2Equals({ x: 1, y: 1 }, { x: 1 + 1e-12, y: 1 })).toBe(true);
    expect(vec2Equals({ x: 1, y: 1 }, { x: 1.5, y: 1 })).toBe(false);
  });
});

describe('rect', () => {
  const r = rect(10, 20, 100, 50);

  it('reports edges and centre', () => {
    expect(bottom(r)).toBe(70);
    close(center(r), { x: 60, y: 45 });
  });

  it('builds from two arbitrary points', () => {
    expect(rectEquals(rectFromPoints({ x: 10, y: 10 }, { x: 0, y: 0 }), rect(0, 0, 10, 10))).toBe(true);
  });

  it('tests point containment including edges', () => {
    expect(containsPoint(r, { x: 10, y: 20 })).toBe(true);
    expect(containsPoint(r, { x: 110, y: 70 })).toBe(true);
    expect(containsPoint(r, { x: 111, y: 70 })).toBe(false);
  });

  it('detects intersection and computes the overlap', () => {
    expect(intersects(r, rect(50, 50, 100, 100))).toBe(true);
    expect(intersects(r, rect(500, 500, 10, 10))).toBe(false);
    expect(rectEquals(intersection(r, rect(50, 50, 100, 100))!, rect(50, 50, 60, 20))).toBe(true);
    expect(intersection(r, rect(500, 500, 10, 10))).toBeNull();
  });

  it('unions and inflates', () => {
    expect(rectEquals(union(rect(0, 0, 10, 10), rect(20, 20, 10, 10)), rect(0, 0, 30, 30))).toBe(true);
    expect(rectEquals(inflate(rect(0, 0, 10, 10), 5), rect(-5, -5, 20, 20))).toBe(true);
  });
});

describe('matrix', () => {
  it('keeps the identity neutral', () => {
    expect(matrixEquals(multiply(IDENTITY, IDENTITY), IDENTITY)).toBe(true);
    close(applyToPoint(IDENTITY, { x: 7, y: 9 }), { x: 7, y: 9 });
  });

  it('applies the first matrix of multiply() first', () => {
    // translate(10) then scale(2): (1 + 10) * 2 === 22
    const m = multiply(translation(10, 0), scaling(2, 2));
    close(applyToPoint(m, { x: 1, y: 0 }), { x: 22, y: 0 });
  });

  it('compose() matches nested multiply()', () => {
    const t = translation(5, 5);
    const r = rotation(Math.PI / 3);
    const s = scaling(3, 2);
    expect(matrixEquals(compose(t, r, s), multiply(multiply(t, r), s))).toBe(true);
  });

  it('rotates about the origin', () => {
    close(applyToPoint(rotation(Math.PI / 2), { x: 1, y: 0 }), { x: 0, y: 1 });
  });

  it('inverts and round-trips', () => {
    const m = compose(translation(12, -4), rotation(0.7), scaling(2, 3));
    const inv = invert(m);
    expect(inv).not.toBeNull();
    close(applyToPoint(inv!, applyToPoint(m, { x: 3, y: -2 })), { x: 3, y: -2 });
  });

  it('returns null for singular matrices', () => {
    expect(invert(scaling(0, 1))).toBeNull();
  });

  it('computes the axis-aligned bounds of a rotated rect', () => {
    // A 100x100 square rotated 45deg has a bounding box of side 100*sqrt(2).
    // rotate about the square's centre (50, 50): move origin to the pivot, rotate, move back
    const m = compose(translation(-50, -50), rotation(Math.PI / 4), translation(50, 50));
    const bounds = transformRect(m, rect(0, 0, 100, 100));
    expect(bounds.width).toBeCloseTo(Math.SQRT2 * 100, 6);
    expect(bounds.height).toBeCloseTo(Math.SQRT2 * 100, 6);
    close(center(bounds), { x: 50, y: 50 });
  });

  it('rectExtents matches transformRect for every affine map (v52.7 painter parity)', () => {
    // The painter sizes image surfaces from rectExtents instead of
    // transformRect — the closed form must be EXACT for axis-aligned rects
    // under translation, rotation, scale, shear and any composition, or
    // surface targets would silently drift from the v52.6 behaviour.
    const samples = [
      IDENTITY,
      translation(37, -11),
      scaling(2.5, 0.4),
      rotation(Math.PI / 7),
      rotation(-2.1),
      compose(translation(9, -3), rotation(0.9), scaling(1.25, 3)),
      // Shear (a,d != identity diagonals with b,c off): transformRect and
      // the closed form must still agree — both are exact for affine maps.
      { a: 1.5, b: 0.75, c: -0.5, d: 2, e: 13, f: -7 },
      { a: -2, b: 1, c: 1, d: -3, e: 0, f: 0 },
    ] as const;
    const sizes = [
      { width: 1, height: 1 },
      { width: 240, height: 160 },
      { width: 432, height: 301.33 },
      { width: 2048, height: 1365 },
    ] as const;
    for (const m of samples) {
      for (const size of sizes) {
        const bounds = transformRect(m, rect(0, 0, size.width, size.height));
        const extents = rectExtents(m, size.width, size.height);
        expect(extents.width).toBeCloseTo(bounds.width, 9);
        expect(extents.height).toBeCloseTo(bounds.height, 9);
      }
    }
  });
});

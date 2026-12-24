import { describe, expect, it } from 'vitest';
import {
  SHAPE_DEFS,
  isPathShapeKind,
  isShapeKind,
  shapeContours,
  shapeDef,
  shapeGlyphPath,
  shapeLabel,
} from './shapes';
import type { PathPoint } from './node';

/**
 * v36.7 parametric shapes: every flyout entry must produce a closed,
 * in-box contour that rides the existing path node pipeline.
 */

function collectPoints(points: readonly PathPoint[]): { x: number; y: number }[] {
  const all: { x: number; y: number }[] = [];
  for (const point of points) {
    all.push({ x: point.x, y: point.y });
    if (point.handleIn !== undefined) all.push(point.handleIn);
    if (point.handleOut !== undefined) all.push(point.handleOut);
  }
  return all;
}

describe('shape catalogue', () => {
  it('lists 19 unique kinds with unique titles and labels', () => {
    expect(SHAPE_DEFS).toHaveLength(19);
    const kinds = new Set(SHAPE_DEFS.map((def) => def.kind));
    expect(kinds.size).toBe(19);
    const titles = new Set(SHAPE_DEFS.map((def) => def.title));
    expect(titles.size).toBe(19);
  });

  it('classifies nodes: rect kinds native, everything else a path', () => {
    expect(shapeDef('rectangle').node).toBe('rect');
    expect(shapeDef('rounded-rectangle').node).toBe('rounded-rect');
    expect(shapeDef('ellipse').node).toBe('ellipse');
    for (const def of SHAPE_DEFS) {
      if (def.node === 'path') expect(isPathShapeKind(def.kind)).toBe(true);
      else expect(isPathShapeKind(def.kind)).toBe(false);
    }
  });

  it('guards unknown kinds and names arrows like Figma does', () => {
    expect(isShapeKind('star')).toBe(true);
    expect(isShapeKind('wedge')).toBe(false);
    expect(isShapeKind(null)).toBe(false);
    expect(shapeLabel('arrow-right')).toBe('Arrow');
    expect(shapeLabel('arrow-left')).toBe('Arrow');
    expect(shapeLabel('rounded-rectangle')).toBe('Rectangle');
    expect(shapeLabel('pentagon')).toBe('Pentagon');
  });
});

describe('shapeContours geometry', () => {
  it('stamps a triangle that fills exactly the dragged box', () => {
    const [contour] = shapeContours('triangle', 120, 60);
    expect(contour).toBeDefined();
    expect(contour?.closed).toBe(true);
    expect(contour?.points).toHaveLength(3);
    expect(contour?.points[0]).toEqual({ x: 60, y: 0 });
    expect(contour?.points[1]).toEqual({ x: 120, y: 60 });
    expect(contour?.points[2]).toEqual({ x: 0, y: 60 });
  });

  it('stretches polygons to the box on both axes (hexagon)', () => {
    const [contour] = shapeContours('hexagon', 200, 100);
    expect(contour?.points).toHaveLength(6);
    const xs = contour?.points.map((point) => point.x) ?? [];
    const ys = contour?.points.map((point) => point.y) ?? [];
    expect(Math.min(...xs)).toBeCloseTo(0, 6);
    expect(Math.max(...xs)).toBeCloseTo(200, 6);
    expect(Math.min(...ys)).toBeCloseTo(0, 6);
    expect(Math.max(...ys)).toBeCloseTo(100, 6);
    // Pointy top, flat sides — the design-tool default.
    const apex = contour?.points[0];
    expect(apex?.x).toBeCloseTo(100, 6);
    expect(apex?.y).toBeCloseTo(0, 6);
  });

  it('gives the octagon a flat top edge', () => {
    const [contour] = shapeContours('octagon', 100, 100);
    const ys = contour?.points.map((point) => point.y) ?? [];
    expect(ys.filter((y) => y === 0)).toHaveLength(2);
  });

  it('draws a 10-point star', () => {
    const [contour] = shapeContours('star', 100, 100);
    expect(contour?.points).toHaveLength(10);
    expect(contour?.closed).toBe(true);
    for (const point of collectPoints(contour?.points ?? [])) {
      expect(point.x).toBeGreaterThanOrEqual(-0.001);
      expect(point.x).toBeLessThanOrEqual(100.001);
      expect(point.y).toBeGreaterThanOrEqual(-0.001);
      expect(point.y).toBeLessThanOrEqual(100.001);
    }
  });

  it('mirrors the left arrow from the right arrow', () => {
    const [right] = shapeContours('arrow-right', 100, 60);
    const [left] = shapeContours('arrow-left', 100, 60);
    expect(right?.points).toHaveLength(7);
    expect(left?.points).toHaveLength(7);
    expect(left?.points[0]?.x).toBe(100);
    expect(right?.points[0]?.x).toBe(0);
  });

  it('keeps the bent-arrow outline closed with nine corners', () => {
    const [contour] = shapeContours('bent-arrow', 100, 100);
    expect(contour?.points).toHaveLength(9);
    expect(contour?.closed).toBe(true);
  });

  it('rounds the speech-bubble body and keeps the tail sharp', () => {
    const [contour] = shapeContours('speech-bubble', 200, 140);
    expect(contour?.closed).toBe(true);
    const points = contour?.points ?? [];
    // 4 rounded corners emit arc pairs, 3 tail corners stay single points.
    expect(points).toHaveLength(11);
    const withHandles = points.filter(
      (point) => point.handleIn !== undefined || point.handleOut !== undefined,
    );
    expect(withHandles.length).toBeGreaterThanOrEqual(8);
    for (const point of collectPoints(points)) {
      expect(point.x).toBeGreaterThanOrEqual(-0.001);
      expect(point.x).toBeLessThanOrEqual(200.001);
      expect(point.y).toBeGreaterThanOrEqual(-0.001);
      expect(point.y).toBeLessThanOrEqual(140.001);
    }
  });

  it('builds the cylinder from two elliptical caps inside the box', () => {
    const [contour] = shapeContours('cylinder', 120, 200);
    expect(contour?.closed).toBe(true);
    const points = contour?.points ?? [];
    expect(points).toHaveLength(6);
    const xs = points.map((point) => point.x);
    expect(Math.min(...xs)).toBe(0);
    expect(Math.max(...xs)).toBe(120);
    const ys = points.map((point) => point.y);
    expect(Math.min(...ys)).toBe(0);
    expect(Math.max(...ys)).toBe(200);
  });

  it('waves the flag edge without leaving the box', () => {
    const [contour] = shapeContours('flag', 160, 100);
    expect(contour?.closed).toBe(true);
    expect(contour?.points).toHaveLength(4);
    for (const point of collectPoints(contour?.points ?? [])) {
      expect(point.x).toBeLessThanOrEqual(160.001);
      expect(point.y).toBeGreaterThanOrEqual(-0.001);
      expect(point.y).toBeLessThanOrEqual(100.001);
    }
  });

  it('refuses to fake native kinds as paths', () => {
    expect(() => shapeContours('rectangle', 10, 10)).toThrow(RangeError);
    expect(() => shapeContours('ellipse', 10, 10)).toThrow(RangeError);
    expect(() => shapeContours('rounded-rectangle', 10, 10)).toThrow(RangeError);
  });

  it('degenerate boxes still produce a visible contour', () => {
    const [contour] = shapeContours('diamond', 0, 0);
    expect(contour?.closed).toBe(true);
    expect(contour?.points.length).toBeGreaterThan(2);
  });
});

describe('shapeGlyphPath (flyout icons)', () => {
  it('emits path data for polygon kinds', () => {
    const d = shapeGlyphPath('triangle', 24);
    expect(d).toMatch(/^M /);
    expect(d).toContain('L ');
    expect(d.endsWith('Z')).toBe(true);
  });

  it('emits cubic data for curved kinds', () => {
    const d = shapeGlyphPath('speech-bubble', 24);
    expect(d).toContain('C ');
  });

  it('emits primitives for the rect and ellipse kinds', () => {
    expect(shapeGlyphPath('rectangle', 24)).toContain('H ');
    expect(shapeGlyphPath('rounded-rectangle', 24)).toContain('A ');
    expect(shapeGlyphPath('ellipse', 24)).toContain('a ');
  });
});

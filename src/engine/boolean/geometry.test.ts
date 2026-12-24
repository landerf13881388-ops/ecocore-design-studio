import { describe, expect, it } from 'vitest';
import { createRect } from '../scene/factory';
import { roundedRectContour } from './geometry';

describe('Boolean input geometry', () => {
  it('converts a rounded RectNode to a cubic rounded contour, not a raw box', () => {
    const node = createRect({
      size: { width: 120, height: 80 },
      cornerRadius: 16,
    });
    const contour = roundedRectContour(node);

    expect(contour.closed).toBe(true);
    expect(contour.points).toHaveLength(8);
    expect(contour.points).not.toEqual([
      { x: 0, y: 0 },
      { x: 120, y: 0 },
      { x: 120, y: 80 },
      { x: 0, y: 80 },
    ]);
    expect(contour.points.some((point) => point.handleIn !== undefined)).toBe(true);
    expect(contour.points.some((point) => point.handleOut !== undefined)).toBe(true);
    for (const point of contour.points) {
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(120);
      expect(point.y).toBeGreaterThanOrEqual(0);
      expect(point.y).toBeLessThanOrEqual(80);
    }
  });

  it('keeps a sharp rectangle as four straight points when the radius is zero', () => {
    const contour = roundedRectContour(createRect({ size: { width: 120, height: 80 }, cornerRadius: 0 }));
    expect(contour.points).toEqual([
      { x: 0, y: 0 },
      { x: 120, y: 0 },
      { x: 120, y: 80 },
      { x: 0, y: 80 },
    ]);
    expect(contour.points.every((point) => point.handleIn === undefined && point.handleOut === undefined)).toBe(
      true,
    );
  });
});

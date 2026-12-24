import { describe, expect, it } from 'vitest';
import type { GradientPaint, SolidPaint } from './node';
import {
  DEFAULT_LINEAR_GRADIENT,
  DEFAULT_RADIAL_GRADIENT,
  gradientFromSolid,
  gradientPreviewCss,
  linearAngleDeg,
  linearEndpointsFromAngleDeg,
  nodeFill,
  nodeFillPatch,
  paintSwatchCss,
  sampleGradientColor,
  solidFromPaint,
  sortedGradientStops,
  stopCss,
} from './paint';
import { createEllipse, createRect, createText } from './factory';
import { resetIdCounter } from './ids';

beforeEach(() => {
  resetIdCounter(0);
});

const solid: SolidPaint = { type: 'solid', color: '#FF0000', opacity: 1 };

function gradientWith(stops: GradientPaint['stops']): GradientPaint {
  return { type: 'gradient', opacity: 1, gradient: { ...DEFAULT_LINEAR_GRADIENT }, stops };
}

describe('gradient model helpers', () => {
  it('converts a solid to a pixel-identical gradient and back', () => {
    const converted = gradientFromSolid(solid);
    expect(converted.type).toBe('gradient');
    expect(converted.opacity).toBe(1);
    expect(converted.gradient).toEqual(DEFAULT_LINEAR_GRADIENT);
    expect(converted.stops.every((stop) => stop.color === '#FF0000')).toBe(true);

    const back = solidFromPaint(converted);
    expect(back).toEqual(solid);
  });

  it('folds the first stop alpha and paint opacity into the collapsed solid', () => {
    const paint = gradientWith([
      { position: 0, color: '#00FF00', alpha: 0.5 },
      { position: 1, color: '#FF00FF', alpha: 1 },
    ]);
    const collapsed = solidFromPaint({ ...paint, opacity: 0.8 });
    expect(collapsed.color).toBe('#00FF00');
    expect(collapsed.opacity).toBeCloseTo(0.4);
  });

  it('sorts stops by position without mutating the input', () => {
    const stops = [
      { position: 1, color: '#FFFFFF', alpha: 1 },
      { position: 0, color: '#000000', alpha: 1 },
    ];
    const sorted = sortedGradientStops(stops);
    expect(sorted.map((stop) => stop.position)).toEqual([0, 1]);
    expect(stops[0]?.position).toBe(1);
  });

  it('renders stop colours with alpha as rgba', () => {
    expect(stopCss({ position: 0, color: '#FF0000', alpha: 1 })).toBe('rgba(255, 0, 0, 1)');
    expect(stopCss({ position: 0, color: '#00FF00', alpha: 0.25 })).toBe('rgba(0, 255, 0, 0.25)');
  });

  it('builds a CSS preview gradient from the sorted stops', () => {
    const css = gradientPreviewCss([
      { position: 1, color: '#FFFFFF', alpha: 1 },
      { position: 0, color: '#000000', alpha: 1 },
    ]);
    expect(css).toBe('linear-gradient(90deg, rgba(0, 0, 0, 1) 0%, rgba(255, 255, 255, 1) 100%)');
  });

  it('keeps the swatch CSS a solid colour for solids', () => {
    expect(paintSwatchCss(solid)).toBe('rgb(255, 0, 0)');
    expect(paintSwatchCss(gradientFromSolid(solid))).toContain('linear-gradient(90deg');
  });

  it('interpolates the colour at a clicked position between neighbours', () => {
    const stops = [
      { position: 0, color: '#000000', alpha: 1 },
      { position: 1, color: '#FFFFFF', alpha: 1 },
    ];
    expect(sampleGradientColor(stops, 0.5).color).toBe('#808080');
    // Beyond the end stops the edge colours hold (pad spread).
    expect(sampleGradientColor(stops, -1).color).toBe('#000000');
    expect(sampleGradientColor(stops, 2).color).toBe('#FFFFFF');
    expect(sampleGradientColor(stops, 0.25).alpha).toBe(1);
  });

  it('interpolates alpha alongside colour', () => {
    const stops = [
      { position: 0, color: '#000000', alpha: 0 },
      { position: 1, color: '#000000', alpha: 1 },
    ];
    expect(sampleGradientColor(stops, 0.5).alpha).toBeCloseTo(0.5);
  });
});

describe('linear gradient angle', () => {
  it('reads 0° for the default left-to-right gradient on any box', () => {
    expect(linearAngleDeg(DEFAULT_LINEAR_GRADIENT, { width: 200, height: 100 })).toBe(0);
  });

  it('reads a true 90° through the node height', () => {
    const endpoints = linearEndpointsFromAngleDeg(90, { width: 200, height: 100 });
    expect(Math.round(linearAngleDeg({ type: 'linear', ...endpoints }, { width: 200, height: 100 })))
      .toBe(90);
  });

  it('round-trips 45° on a non-square box as a 45° screen line', () => {
    const size = { width: 200, height: 100 };
    const endpoints = linearEndpointsFromAngleDeg(45, size);
    const readBack = linearAngleDeg({ type: 'linear', ...endpoints }, size);
    expect(Math.round(readBack)).toBe(45);
    // The line still spans the box: fractions reach (or exceed) 0..1.
    expect(endpoints.start.x).toBeLessThanOrEqual(0.5);
    expect(endpoints.end.x).toBeGreaterThanOrEqual(0.5);
    expect(endpoints.start.y).toBeLessThanOrEqual(0.5);
    expect(endpoints.end.y).toBeGreaterThanOrEqual(0.5);
  });

  it('falls back to the default horizontal for degenerate boxes', () => {
    const endpoints = linearEndpointsFromAngleDeg(45, { width: 0, height: 100 });
    expect(endpoints).toEqual({ start: DEFAULT_LINEAR_GRADIENT.start, end: DEFAULT_LINEAR_GRADIENT.end });
  });

  it('keeps the radial default reaching exactly to the corners', () => {
    // radius 0.5 × diagonal = corner distance from centre.
    expect(DEFAULT_RADIAL_GRADIENT.radius).toBe(0.5);
  });
});

describe('node fill integration', () => {
  it('reports a gradient fill from nodeFill and patches it through fills', () => {
    const rect = createRect({ id: 'rect', fills: [gradientFromSolid(solid)] });
    const fill = nodeFill(rect);
    expect(fill?.type).toBe('gradient');
    const patch = nodeFillPatch(rect, solid);
    expect(patch.fills).toEqual([solid]);
  });

  it('defensively maps a gradient on text to its first stop colour', () => {
    const text = createText({ id: 'text', color: '#123456' });
    const patch = nodeFillPatch(text, gradientFromSolid(solid));
    expect(patch.color).toBe('#FF0000');
  });

  it('keeps ellipse gradient fills in the fill slot', () => {
    const ellipse = createEllipse({ id: 'ellipse', fills: [gradientFromSolid(solid)] });
    expect(nodeFill(ellipse)?.type).toBe('gradient');
  });
});

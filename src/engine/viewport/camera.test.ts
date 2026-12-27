import { describe, expect, it } from 'vitest';
import { center, rect } from '../math/rect';
import { vec2Equals } from '../math/vec2';
import {
  cameraEquals,
  cameraMatrix,
  centerOn,
  clampZoom,
  createCamera,
  fitToRect,
  interpolateCamera,
  MAX_ZOOM,
  MIN_ZOOM,
  panByScreen,
  screenToWorld,
  visibleWorldRect,
  worldToScreen,
  zoomAt,
  zoomTo,
} from './camera';
import { applyToPoint } from '../math/matrix';

describe('camera', () => {
  it('round-trips between screen and world space', () => {
    const cam = createCamera({ x: 30, y: -12, zoom: 2.5 });
    const screen = { x: 411, y: 233 };
    expect(vec2Equals(screenToWorld(cam, worldToScreen(cam, screen)), screen)).toBe(true);
  });

  it('matches cameraMatrix to worldToScreen', () => {
    const cam = createCamera({ x: -40, y: 90, zoom: 1.75 });
    const world = { x: 12, y: 34 };
    expect(vec2Equals(applyToPoint(cameraMatrix(cam), world), worldToScreen(cam, world))).toBe(true);
  });

  it('pans by screen delta scaled by zoom', () => {
    const cam = createCamera({ x: 0, y: 0, zoom: 2 });
    expect(panByScreen(cam, { x: 10, y: -4 })).toEqual({ x: -5, y: 2, zoom: 2 });
  });

  it('keeps the anchored point perfectly still while zooming', () => {
    const cam = createCamera({ x: 10, y: 20, zoom: 2 });
    const anchor = { x: 300, y: 150 };
    const before = screenToWorld(cam, anchor);
    for (const factor of [1.5, 0.4, 3, 0.1]) {
      const zoomed = zoomAt(cam, anchor, factor);
      expect(vec2Equals(screenToWorld(zoomed, anchor), before, 1e-9)).toBe(true);
    }
  });

  it('clamps zoom to the supported range', () => {
    expect(clampZoom(1000)).toBe(MAX_ZOOM);
    expect(clampZoom(0.0000001)).toBe(MIN_ZOOM);
    const cam = createCamera({ zoom: 1 });
    expect(zoomAt(cam, { x: 0, y: 0 }, 10000).zoom).toBe(MAX_ZOOM);
    expect(zoomTo(cam, 0, { x: 0, y: 0 }).zoom).toBe(MIN_ZOOM);
  });

  it('fits bounds into the viewport and centres them', () => {
    const bounds = rect(0, 0, 100, 100);
    const viewport = { width: 800, height: 600 };
    const cam = fitToRect(bounds, viewport, 0);
    expect(cam.zoom).toBeCloseTo(6, 6);
    expect(vec2Equals(worldToScreen(cam, center(bounds)), { x: 400, y: 300 }, 1e-9)).toBe(true);
  });

  it('returns the default camera for degenerate inputs', () => {
    expect(cameraEquals(fitToRect(rect(0, 0, 0, 0), { width: 800, height: 600 }), createCamera())).toBe(true);
    expect(cameraEquals(fitToRect(rect(0, 0, 10, 10), { width: 0, height: 0 }), createCamera())).toBe(true);
  });

  it('reports the visible world rectangle', () => {
    const cam = createCamera({ x: 0, y: 0, zoom: 2 });
    expect(visibleWorldRect(cam, { width: 800, height: 600 })).toEqual({
      x: 0,
      y: 0,
      width: 400,
      height: 300,
    });
  });

  it('centres a world point without changing zoom', () => {
    const cam = createCamera({ zoom: 4 });
    const centred = centerOn(cam, { x: 100, y: 100 }, { width: 400, height: 400 });
    expect(vec2Equals(worldToScreen(centred, { x: 100, y: 100 }), { x: 200, y: 200 })).toBe(true);
    expect(centred.zoom).toBe(4);
  });

  it('interpolates world center linearly and zoom in log-space', () => {
    const viewport = { width: 800, height: 600 };
    const from = centerOn(createCamera({ zoom: 1 }), { x: 0, y: 0 }, viewport);
    const to = centerOn(createCamera({ zoom: 4 }), { x: 1000, y: 200 }, viewport);
    expect(interpolateCamera(from, to, viewport, 0)).toBe(from);
    expect(interpolateCamera(from, to, viewport, 1)).toBe(to);
    expect(interpolateCamera(from, to, viewport, -0.5)).toBe(from);
    expect(interpolateCamera(from, to, viewport, 1.5)).toBe(to);
    const mid = interpolateCamera(from, to, viewport, 0.5);
    expect(mid.zoom).toBeCloseTo(2, 6);
    const midCenter = screenToWorld(mid, { x: viewport.width / 2, y: viewport.height / 2 });
    expect(midCenter.x).toBeCloseTo(500, 6);
    expect(midCenter.y).toBeCloseTo(100, 6);
  });
});

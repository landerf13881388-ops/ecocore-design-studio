import { compose, scaling, translation, type Matrix } from '../math/matrix';
import type { Rect } from '../math/rect';
import type { Vec2 } from '../math/vec2';

export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

/**
 * Maps world space to screen space.
 *
 * `x`/`y` is the world coordinate currently sitting at the viewport's top-left
 * corner, and `zoom` is the uniform scale factor. Keeping the camera as three
 * plain numbers (rather than a matrix) makes panning exact, avoids accumulating
 * floating-point drift, and keeps the value trivially serialisable.
 */
export interface Camera {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 256;

export function createCamera(overrides: Partial<Camera> = {}): Camera {
  const { x = 0, y = 0, zoom = 1 } = overrides;
  // A NaN/Infinity camera poisons every coordinate conversion, and a zero or
  // negative zoom divides by zero in screenToWorld — so degenerate inputs fall
  // back to the defaults instead of building a broken camera.
  return {
    x: Number.isFinite(x) ? x : 0,
    y: Number.isFinite(y) ? y : 0,
    zoom: Number.isFinite(zoom) && zoom > 0 ? zoom : 1,
  };
}

export function clampZoom(zoom: number, min = MIN_ZOOM, max = MAX_ZOOM): number {
  return Math.min(max, Math.max(min, zoom));
}

/** World -> screen transform, suitable for `CanvasRenderingContext2D.setTransform`. */
export function cameraMatrix(camera: Camera): Matrix {
  return compose(translation(-camera.x, -camera.y), scaling(camera.zoom));
}

export function worldToScreen(camera: Camera, point: Vec2): Vec2 {
  return { x: (point.x - camera.x) * camera.zoom, y: (point.y - camera.y) * camera.zoom };
}

export function screenToWorld(camera: Camera, point: Vec2): Vec2 {
  return { x: point.x / camera.zoom + camera.x, y: point.y / camera.zoom + camera.y };
}

/** Converts a screen-space displacement to its world-space equivalent. */
export function screenDeltaToWorld(camera: Camera, delta: Vec2): Vec2 {
  return { x: delta.x / camera.zoom, y: delta.y / camera.zoom };
}

/** Drags the content by a screen-space delta. */
export function panByScreen(camera: Camera, delta: Vec2): Camera {
  return { ...camera, x: camera.x - delta.x / camera.zoom, y: camera.y - delta.y / camera.zoom };
}

/** Drags the content by a world-space delta. */
export function panByWorld(camera: Camera, delta: Vec2): Camera {
  return { ...camera, x: camera.x - delta.x, y: camera.y - delta.y };
}

/**
 * Scales by `factor` while keeping the world point under `anchor` (a screen
 * coordinate) perfectly still — the behaviour that makes scroll-wheel zoom feel
 * anchored to the cursor.
 */
export function zoomAt(
  camera: Camera,
  anchor: Vec2,
  factor: number,
  min = MIN_ZOOM,
  max = MAX_ZOOM,
): Camera {
  const zoom = clampZoom(camera.zoom * factor, min, max);
  if (zoom === camera.zoom) return camera;
  const world = screenToWorld(camera, anchor);
  return { zoom, x: world.x - anchor.x / zoom, y: world.y - anchor.y / zoom };
}

/** Sets an absolute zoom level, anchored at `anchor`. */
export function zoomTo(camera: Camera, zoom: number, anchor: Vec2): Camera {
  return zoomAt(camera, anchor, clampZoom(zoom) / camera.zoom);
}

/** Places a world point at the centre of the viewport without changing zoom. */
export function centerOn(camera: Camera, world: Vec2, viewport: ViewportSize): Camera {
  return {
    zoom: camera.zoom,
    x: world.x - viewport.width / (2 * camera.zoom),
    y: world.y - viewport.height / (2 * camera.zoom),
  };
}

/** The world-space rectangle currently visible in `viewport`. */
export function visibleWorldRect(camera: Camera, viewport: ViewportSize): Rect {
  const topLeft = screenToWorld(camera, { x: 0, y: 0 });
  const bottomRight = screenToWorld(camera, { x: viewport.width, y: viewport.height });
  return {
    x: topLeft.x,
    y: topLeft.y,
    width: bottomRight.x - topLeft.x,
    height: bottomRight.y - topLeft.y,
  };
}

/** A camera that frames `bounds` inside `viewport` with uniform padding. */
export function fitToRect(
  bounds: Rect,
  viewport: ViewportSize,
  padding = 48,
  min = MIN_ZOOM,
  max = MAX_ZOOM,
): Camera {
  if (
    bounds.width <= 0 ||
    bounds.height <= 0 ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    return createCamera();
  }
  const availableWidth = Math.max(1, viewport.width - padding * 2);
  const availableHeight = Math.max(1, viewport.height - padding * 2);
  const zoom = clampZoom(
    Math.min(availableWidth / bounds.width, availableHeight / bounds.height),
    min,
    max,
  );
  const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  return {
    zoom,
    x: center.x - viewport.width / (2 * zoom),
    y: center.y - viewport.height / (2 * zoom),
  };
}

export function cameraEquals(a: Camera, b: Camera, epsilon = 1e-9): boolean {
  return (
    Math.abs(a.x - b.x) <= epsilon &&
    Math.abs(a.y - b.y) <= epsilon &&
    Math.abs(a.zoom - b.zoom) <= epsilon
  );
}

/**
 * Smoothly interpolates between two cameras for a viewport glide.
 * Interpolates world center linearly and zoom in log-space so the target
 * tracks straight across the viewport without curving or wobbling.
 */
export function interpolateCamera(
  from: Camera,
  to: Camera,
  viewport: ViewportSize,
  progress: number,
): Camera {
  const t = Math.max(0, Math.min(1, progress));
  if (t <= 0) return from;
  if (t >= 1) return to;
  const fromZoom = Math.max(MIN_ZOOM, from.zoom);
  const toZoom = Math.max(MIN_ZOOM, to.zoom);
  const zoom =
    Math.abs(toZoom - fromZoom) <= 1e-6
      ? toZoom
      : fromZoom * Math.pow(toZoom / fromZoom, t);
  const fromCx = from.x + viewport.width / (2 * fromZoom);
  const fromCy = from.y + viewport.height / (2 * fromZoom);
  const toCx = to.x + viewport.width / (2 * toZoom);
  const toCy = to.y + viewport.height / (2 * toZoom);
  const cx = fromCx + (toCx - fromCx) * t;
  const cy = fromCy + (toCy - fromCy) * t;
  return {
    zoom,
    x: cx - viewport.width / (2 * zoom),
    y: cy - viewport.height / (2 * zoom),
  };
}

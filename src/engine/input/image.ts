import type { Size } from '../scene/node';

export type ImageFit = 'fill' | 'contain' | 'cover';

export const DEFAULT_IMPORTED_IMAGE_SIZE: Size = { width: 320, height: 200 };
export const MAX_IMPORTED_IMAGE_WIDTH = 640;
export const MAX_IMPORTED_IMAGE_HEIGHT = 480;

/**
 * Keeps an imported bitmap at a useful initial size without upscaling small
 * images. The returned dimensions are document units, not CSS pixels.
 */
export function fitImportedImageSize(
  naturalWidth: number,
  naturalHeight: number,
  maxWidth = MAX_IMPORTED_IMAGE_WIDTH,
  maxHeight = MAX_IMPORTED_IMAGE_HEIGHT,
): Size {
  if (
    !Number.isFinite(naturalWidth) ||
    !Number.isFinite(naturalHeight) ||
    naturalWidth <= 0 ||
    naturalHeight <= 0 ||
    !Number.isFinite(maxWidth) ||
    !Number.isFinite(maxHeight) ||
    maxWidth <= 0 ||
    maxHeight <= 0
  ) {
    return { ...DEFAULT_IMPORTED_IMAGE_SIZE };
  }
  const scale = Math.min(1, maxWidth / naturalWidth, maxHeight / naturalHeight);
  return {
    width: Math.max(1, naturalWidth * scale),
    height: Math.max(1, naturalHeight * scale),
  };
}

export interface ImageDrawPlan {
  readonly sourceX: number;
  readonly sourceY: number;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly destinationX: number;
  readonly destinationY: number;
  readonly destinationWidth: number;
  readonly destinationHeight: number;
}

/**
 * Mutable twin of `ImageDrawPlan` for the reusable-scratch drawing variant
 * below: the painter fills one preallocated plan per image instead of
 * allocating a fresh object per image per frame (v52.7 GC-pressure fix).
 */
export interface MutableImageDrawPlan {
  sourceX: number;
  sourceY: number;
  sourceWidth: number;
  sourceHeight: number;
  destinationX: number;
  destinationY: number;
  destinationWidth: number;
  destinationHeight: number;
}

/**
 * Resolves the crop/letterbox geometry for drawing a bitmap into an image
 * node. This is pure so contain/cover behaviour is testable without Canvas2D.
 *
 * `out` (v52.7) writes the same result into a caller-owned scratch object
 * instead of allocating — the values are consumed synchronously by the draw
 * that requested them, so reuse is safe.
 */
export function imageDrawPlan(
  naturalWidth: number,
  naturalHeight: number,
  boxWidth: number,
  boxHeight: number,
  fit: ImageFit,
  out?: MutableImageDrawPlan,
): ImageDrawPlan {
  const target = out ?? {
    sourceX: 0,
    sourceY: 0,
    sourceWidth: 0,
    sourceHeight: 0,
    destinationX: 0,
    destinationY: 0,
    destinationWidth: 0,
    destinationHeight: 0,
  };
  const sourceWidth = Math.max(1, naturalWidth);
  const sourceHeight = Math.max(1, naturalHeight);
  const width = Math.max(0, boxWidth);
  const height = Math.max(0, boxHeight);

  if (fit === 'fill' || sourceWidth === 0 || sourceHeight === 0 || width === 0 || height === 0) {
    target.sourceX = 0;
    target.sourceY = 0;
    target.sourceWidth = sourceWidth;
    target.sourceHeight = sourceHeight;
    target.destinationX = 0;
    target.destinationY = 0;
    target.destinationWidth = width;
    target.destinationHeight = height;
    return target;
  }

  const scale = fit === 'contain'
    ? Math.min(width / sourceWidth, height / sourceHeight)
    : Math.max(width / sourceWidth, height / sourceHeight);
  const drawnWidth = sourceWidth * scale;
  const drawnHeight = sourceHeight * scale;

  if (fit === 'contain') {
    target.sourceX = 0;
    target.sourceY = 0;
    target.sourceWidth = sourceWidth;
    target.sourceHeight = sourceHeight;
    target.destinationX = (width - drawnWidth) / 2;
    target.destinationY = (height - drawnHeight) / 2;
    target.destinationWidth = drawnWidth;
    target.destinationHeight = drawnHeight;
    return target;
  }

  target.sourceX = (sourceWidth - width / scale) / 2;
  target.sourceY = (sourceHeight - height / scale) / 2;
  target.sourceWidth = width / scale;
  target.sourceHeight = height / scale;
  target.destinationX = 0;
  target.destinationY = 0;
  target.destinationWidth = width;
  target.destinationHeight = height;
  return target;
}

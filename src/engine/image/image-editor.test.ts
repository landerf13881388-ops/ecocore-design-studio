import { describe, expect, it } from 'vitest';
import {
  DEFAULT_IMAGE_EDIT_STATE,
  FULL_CROP,
  IMAGE_FILTER_PRESETS,
  applyPixelEdits,
  clampNormalizedRect,
  computeCropRectForAspect,
  computeDisplayDimensionsForCrop,
  computeOutputDimensions,
  computeProxyDimensions,
  isDefaultImageEditState,
  resolveOutputFormat,
  rotateLeft,
  rotateRight,
} from './image-editor';

describe('image-editor engine', () => {
  it('detects default image edit state as unchanged', () => {
    expect(isDefaultImageEditState(DEFAULT_IMAGE_EDIT_STATE)).toBe(true);
    expect(
      isDefaultImageEditState({
        ...DEFAULT_IMAGE_EDIT_STATE,
        adjustments: { ...DEFAULT_IMAGE_EDIT_STATE.adjustments, contrast: 10 },
      }),
    ).toBe(false);
    expect(
      isDefaultImageEditState({ ...DEFAULT_IMAGE_EDIT_STATE, filterId: 'vivid' }),
    ).toBe(false);
    expect(
      isDefaultImageEditState({ ...DEFAULT_IMAGE_EDIT_STATE, rotate: 90 }),
    ).toBe(false);
  });

  it('keeps rotation, proxy scaling, and crop output dimensions exact', () => {
    expect(rotateRight(0)).toBe(90);
    expect(rotateRight(270)).toBe(0);
    expect(rotateLeft(0)).toBe(270);
    expect(rotateLeft(90)).toBe(0);

    expect(computeProxyDimensions(4000, 2000, 1440)).toEqual({ width: 1440, height: 720 });
    expect(computeProxyDimensions(800, 600, 1440)).toEqual({ width: 800, height: 600 });

    expect(computeOutputDimensions(1000, 500, 90, FULL_CROP)).toEqual({ width: 500, height: 1000 });
    expect(
      computeOutputDimensions(1000, 500, 0, { x: 0.25, y: 0.2, width: 0.5, height: 0.6 }),
    ).toEqual({ width: 500, height: 300 });
  });

  it('centers aspect crop rects correctly and clamps bounds', () => {
    const sq = computeCropRectForAspect(1600, 800, 1);
    expect(Math.abs(sq.width - 0.5)).toBeLessThan(0.001);
    expect(Math.abs(sq.x - 0.25)).toBeLessThan(0.001);
    expect(sq.height).toBe(1);

    const clamped = clampNormalizedRect({ x: 0.9, y: 0.9, width: 0.5, height: 0.5 });
    expect(clamped).toEqual({ x: 0.5, y: 0.5, width: 0.5, height: 0.5 });
  });

  it('adjusts display size proportionally after crop/rotation', () => {
    expect(computeDisplayDimensionsForCrop(400, 200, 1600, 800, 1600, 800)).toEqual({
      width: 400,
      height: 200,
    });
    expect(computeDisplayDimensionsForCrop(400, 200, 1600, 800, 800, 800)).toEqual({
      width: 200,
      height: 200,
    });
  });

  it('modifies brightness, grayscale filters, and transparent cutouts deterministically', () => {
    const px = new Uint8ClampedArray([
      100, 150, 200, 255,
      200, 100, 50, 255,
      120, 120, 120, 255,
      40, 80, 160, 255,
    ]);
    applyPixelEdits(px, 2, 2, {
      ...DEFAULT_IMAGE_EDIT_STATE,
      adjustments: { ...DEFAULT_IMAGE_EDIT_STATE.adjustments, brightness: 40 },
    });
    expect(px[0]!).toBeGreaterThan(100);
    expect(px[1]!).toBeGreaterThan(150);
    expect(px[2]!).toBeGreaterThan(200);
    expect(px[3]).toBe(255);

    // Black & white filter collapses R/G/B channels
    const bw = new Uint8ClampedArray([255, 0, 0, 255]);
    applyPixelEdits(bw, 1, 1, {
      ...DEFAULT_IMAGE_EDIT_STATE,
      filterId: 'bw',
      filterIntensity: 100,
    });
    expect(bw[0]).toBe(bw[1]);
    expect(bw[1]).toBe(bw[2]);

    // Cutout sets alpha to 0 inside the cutout region only
    const cut = new Uint8ClampedArray([
      255, 255, 255, 255,
      255, 255, 255, 255,
      255, 255, 255, 255,
      255, 255, 255, 255,
    ]);
    applyPixelEdits(cut, 2, 2, {
      ...DEFAULT_IMAGE_EDIT_STATE,
      cutouts: [{ x: 0, y: 0, width: 0.5, height: 0.5 }],
    });
    expect(cut[3]).toBe(0);
    expect(cut[7]).toBe(255);
    expect(cut[11]).toBe(255);
    expect(cut[15]).toBe(255);
  });

  it('validates all filter presets and chooses PNG for cutouts', () => {
    expect(IMAGE_FILTER_PRESETS.length).toBeGreaterThanOrEqual(10);
    expect(
      resolveOutputFormat('image/jpeg', {
        ...DEFAULT_IMAGE_EDIT_STATE,
        cutouts: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.2 }],
      }).format,
    ).toBe('png');
    expect(resolveOutputFormat('image/webp', DEFAULT_IMAGE_EDIT_STATE).format).toBe('webp');
  });
});

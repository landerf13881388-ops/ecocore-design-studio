import { describe, expect, it } from 'vitest';
import {
  DEFAULT_IMAGE_EDIT_STATE,
  FULL_CROP,
  IMAGE_FILTER_PRESETS,
  applyPixelEdits,
  clampNormalizedRect,
  computeAlphaBoundingBox,
  computeAutoAdjustments,
  computeCropRectForAspect,
  computeDisplayDimensionsForCrop,
  computeOutputDimensions,
  computeProxyDimensions,
  isDefaultImageEditState,
  resolveOutputFormat,
  rotateLeft,
  rotateRight,
} from './image-editor';

function fillImage(
  width: number,
  height: number,
  fn: (x: number, y: number) => readonly [number, number, number, number],
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const [r, g, b, a] = fn(x, y);
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
      out[i + 3] = a;
    }
  }
  return out;
}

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

  it('auto-enhances underexposed and overexposed images safely', () => {
    const dark = fillImage(16, 16, (x) => {
      const v = 18 + Math.round((x / 15) * 38);
      return [v, v, v, 255];
    });
    const darkAdj = computeAutoAdjustments(dark, 16, 16);
    expect(darkAdj.exposure).toBeGreaterThan(15);
    expect(darkAdj.shadows).toBeGreaterThan(0);
    expect(darkAdj.saturation).toBe(0);

    const bright = fillImage(16, 16, (x) => {
      const v = 205 + Math.round((x / 15) * 49);
      return [v, v, v, 255];
    });
    const brightAdj = computeAutoAdjustments(bright, 16, 16);
    expect(brightAdj.exposure).toBeLessThan(-10);
    expect(brightAdj.highlights).toBeLessThan(0);
  });

  it('boosts contrast on hazy low-dynamic-range images and keeps balanced scenes calm', () => {
    const hazy = fillImage(16, 16, (x) => {
      const v = 105 + Math.round((x / 15) * 36);
      return [v, v, v, 255];
    });
    const hazyAdj = computeAutoAdjustments(hazy, 16, 16);
    expect(hazyAdj.contrast).toBeGreaterThan(15);

    const balanced = fillImage(16, 16, (x) => {
      const v = 18 + Math.round((x / 15) * 214);
      return [v, v, v, 255];
    });
    const balancedAdj = computeAutoAdjustments(balanced, 16, 16);
    expect(Math.abs(balancedAdj.exposure)).toBeLessThanOrEqual(8);
    expect(Math.abs(balancedAdj.contrast)).toBeLessThanOrEqual(5);
    expect(balancedAdj.temperature).toBe(0);
    expect(balancedAdj.tint).toBe(0);
  });

  it('corrects warm and green color casts conservatively', () => {
    const warm = fillImage(16, 16, (x) => {
      const base = 70 + Math.round((x / 15) * 110);
      return [Math.min(255, base + 22), base + 4, Math.max(0, base - 22), 255];
    });
    const warmAdj = computeAutoAdjustments(warm, 16, 16);
    expect(warmAdj.temperature).toBeLessThan(-8);

    const greenCast = fillImage(16, 16, (x) => {
      const base = 70 + Math.round((x / 15) * 110);
      return [Math.max(0, base - 10), Math.min(255, base + 22), Math.max(0, base - 10), 255];
    });
    const greenAdj = computeAutoAdjustments(greenCast, 16, 16);
    expect(greenAdj.tint).toBeGreaterThan(8);
  });

  it('lifts vibrance on muted scenes without pushing already vivid images', () => {
    const muted = fillImage(16, 16, (x, y) => {
      const base = 60 + Math.round((x / 15) * 120);
      return y % 2 === 0 ? [base + 14, base + 4, base - 8, 255] : [base - 8, base + 12, base + 6, 255];
    });
    const mutedAdj = computeAutoAdjustments(muted, 16, 16);
    expect(mutedAdj.vibrance).toBeGreaterThan(5);
    expect(mutedAdj.saturation).toBe(0);

    const vivid = fillImage(16, 16, (x, y) =>
      (x + y) % 2 === 0 ? [255, 20, 40, 255] : [20, 220, 255, 255],
    );
    const vividAdj = computeAutoAdjustments(vivid, 16, 16);
    expect(vividAdj.vibrance).toBeLessThanOrEqual(0);
  });

  it('ignores transparent background pixels during analysis', () => {
    // 80% pure black transparent background + 20% bright subject
    const cutout = fillImage(20, 20, (x, y) => {
      if (x >= 8 && x < 12 && y >= 0 && y < 20) {
        return [225, 225, 225, 255];
      }
      return [0, 0, 0, 0];
    });
    const adj = computeAutoAdjustments(cutout, 20, 20);
    // Subject is bright, so exposure must NOT lift upward due to transparent black pixels
    expect(adj.exposure).toBeLessThan(0);

    const allTransparent = fillImage(8, 8, () => [0, 0, 0, 0]);
    expect(computeAutoAdjustments(allTransparent, 8, 8)).toEqual(
      DEFAULT_IMAGE_EDIT_STATE.adjustments,
    );
  });

  it('protects low-key moody portraits using center-weighted metering', () => {
    // Dark studio backdrop with a well-lit warm subject centered
    const w = 32;
    const h = 32;
    const portrait = fillImage(w, h, (x, y) => {
      const dx = (x - w / 2) / (w / 2);
      const dy = (y - h / 2) / (h / 2);
      if (dx * dx + dy * dy < 0.16) {
        return [178, 138, 114, 255]; // natural skin tone in center
      }
      return [18, 20, 26, 255]; // moody dark backdrop
    });
    const adj = computeAutoAdjustments(portrait, w, h);
    // Must NOT massively overexpose the already well-lit center subject
    expect(adj.exposure).toBeLessThanOrEqual(20);
    expect(Math.abs(adj.brightness)).toBeLessThanOrEqual(12);
    expect(adj.temperature).toBeGreaterThanOrEqual(-12);
  });

  it('preserves golden sunset warmth and protects bright specular sun core', () => {
    const w = 32;
    const h = 24;
    const sunset = fillImage(w, h, (x, y) => {
      const ny = y / (h - 1);
      const sunDx = (x - w * 0.5) / w;
      const sunDy = (y - h * 0.38) / h;
      const sunDist = Math.hypot(sunDx, sunDy);
      if (sunDist < 0.12) return [255, 248, 224, 255]; // bright sun core
      if (ny < 0.55) {
        // Rich golden/amber sunset sky
        const t = ny / 0.55;
        return [Math.round(90 + 150 * t), Math.round(52 + 80 * t), Math.round(35 + 20 * t), 255];
      }
      // Dark silhouetted foreground
      return [28, 20, 18, 255];
    });
    const adj = computeAutoAdjustments(sunset, w, h);
    // No ugly Exposure + Brightness double-lifting
    expect(Math.abs(adj.brightness)).toBeLessThanOrEqual(12);
    expect(adj.exposure).toBeLessThanOrEqual(20);
    // Do NOT strip away intentional golden warmth with aggressive negative temperature
    expect(adj.temperature).toBeGreaterThanOrEqual(-12);
    // Should protect/recover highlights gently
    expect(adj.highlights).toBeLessThanOrEqual(0);
  });

  it('keeps high-key white studio scenes bright without turning them murky gray', () => {
    const w = 32;
    const h = 32;
    const studio = fillImage(w, h, (x, y) => {
      const dx = (x - w / 2) / (w / 2);
      const dy = (y - h / 2) / (h / 2);
      if (dx * dx + dy * dy < 0.12) {
        return [122, 130, 148, 255]; // product in center
      }
      return [248, 249, 250, 255]; // clean white backdrop
    });
    const adj = computeAutoAdjustments(studio, w, h);
    expect(adj.exposure).toBeGreaterThanOrEqual(-14);
    expect(Math.abs(adj.brightness)).toBeLessThanOrEqual(12);
  });

  it('computes a tight normalized alpha bounding box with optional padding', () => {
    const w = 100;
    const h = 100;
    const buf = new Uint8ClampedArray(w * h * 4);
    // Subject box: x=[30..69], y=[20..79] (40x60)
    for (let y = 20; y < 80; y += 1) {
      for (let x = 30; x < 70; x += 1) {
        const i = (y * w + x) * 4;
        buf[i] = 200;
        buf[i + 1] = 100;
        buf[i + 2] = 50;
        buf[i + 3] = 255;
      }
    }
    const tight = computeAlphaBoundingBox(buf, w, h, 16, 0);
    expect(tight).toEqual({ x: 0.3, y: 0.2, width: 0.4, height: 0.6 });

    const padded = computeAlphaBoundingBox(buf, w, h, 16, 5);
    expect(padded).not.toBeNull();
    expect(padded!.x).toBeLessThan(0.3);
    expect(padded!.y).toBeLessThan(0.2);
    expect(padded!.width).toBeGreaterThan(0.4);
    expect(padded!.height).toBeGreaterThan(0.6);

    // Fully transparent returns null
    const empty = new Uint8ClampedArray(20 * 20 * 4);
    expect(computeAlphaBoundingBox(empty, 20, 20)).toBeNull();
  });
});

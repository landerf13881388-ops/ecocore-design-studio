import assert from 'node:assert/strict';
import test from 'node:test';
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

test('default image edit state is detected as unchanged', () => {
  assert.equal(isDefaultImageEditState(DEFAULT_IMAGE_EDIT_STATE), true);
  assert.equal(
    isDefaultImageEditState({
      ...DEFAULT_IMAGE_EDIT_STATE,
      adjustments: { ...DEFAULT_IMAGE_EDIT_STATE.adjustments, contrast: 10 },
    }),
    false,
  );
  assert.equal(
    isDefaultImageEditState({ ...DEFAULT_IMAGE_EDIT_STATE, filterId: 'vivid' }),
    false,
  );
  assert.equal(
    isDefaultImageEditState({ ...DEFAULT_IMAGE_EDIT_STATE, rotate: 90 }),
    false,
  );
});

test('rotation, proxy scaling, and crop output dimensions remain exact', () => {
  assert.equal(rotateRight(0), 90);
  assert.equal(rotateRight(270), 0);
  assert.equal(rotateLeft(0), 270);
  assert.equal(rotateLeft(90), 0);

  assert.deepEqual(computeProxyDimensions(4000, 2000, 1440), { width: 1440, height: 720 });
  assert.deepEqual(computeProxyDimensions(800, 600, 1440), { width: 800, height: 600 });

  assert.deepEqual(computeOutputDimensions(1000, 500, 90, FULL_CROP), { width: 500, height: 1000 });
  assert.deepEqual(
    computeOutputDimensions(1000, 500, 0, { x: 0.25, y: 0.2, width: 0.5, height: 0.6 }),
    { width: 500, height: 300 },
  );
});

test('aspect crop rects center correctly and clamp bounds', () => {
  const sq = computeCropRectForAspect(1600, 800, 1);
  assert.equal(Math.abs(sq.width - 0.5) < 0.001, true);
  assert.equal(Math.abs(sq.x - 0.25) < 0.001, true);
  assert.equal(sq.height, 1);

  const clamped = clampNormalizedRect({ x: 0.9, y: 0.9, width: 0.5, height: 0.5 });
  assert.equal(clamped.x, 0.5);
  assert.equal(clamped.y, 0.5);
  assert.equal(clamped.width, 0.5);
  assert.equal(clamped.height, 0.5);
});

test('display size adjusts proportionally after crop/rotation', () => {
  assert.deepEqual(computeDisplayDimensionsForCrop(400, 200, 1600, 800, 1600, 800), {
    width: 400,
    height: 200,
  });
  assert.deepEqual(computeDisplayDimensionsForCrop(400, 200, 1600, 800, 800, 800), {
    width: 200,
    height: 200,
  });
});

test('pixel edits modify brightness, grayscale filters, and transparent cutouts deterministically', () => {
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
  assert.ok(px[0]! > 100 && px[1]! > 150 && px[2]! > 200);
  assert.equal(px[3], 255);

  // Black & white filter collapses R/G/B channels
  const bw = new Uint8ClampedArray([255, 0, 0, 255]);
  applyPixelEdits(bw, 1, 1, {
    ...DEFAULT_IMAGE_EDIT_STATE,
    filterId: 'bw',
    filterIntensity: 100,
  });
  assert.equal(bw[0], bw[1]);
  assert.equal(bw[1], bw[2]);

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
  assert.equal(cut[3], 0);
  assert.equal(cut[7], 255);
  assert.equal(cut[11], 255);
  assert.equal(cut[15], 255);
});

test('all filter presets are valid and output format chooses PNG for cutouts', () => {
  assert.ok(IMAGE_FILTER_PRESETS.length >= 10);
  assert.equal(
    resolveOutputFormat('image/jpeg', {
      ...DEFAULT_IMAGE_EDIT_STATE,
      cutouts: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.2 }],
    }).format,
    'png',
  );
  assert.equal(resolveOutputFormat('image/webp', DEFAULT_IMAGE_EDIT_STATE).format, 'webp');
});

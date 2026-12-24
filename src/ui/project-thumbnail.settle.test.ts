// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * v52.20 regression suite for the Start Center capture's settle loop.
 *
 * The old loop read its `assetChanged` flag synchronously right after each
 * render — real image decodes resolve asynchronously, so the flag was always
 * false, the capture encoded after the FIRST pass, and a save right after an
 * open (or after the byte budget evicted the full-res inventory) produced a
 * Start Center card with one of six images. These tests mock the raster and
 * the painter's per-pass stats and pin the new contract:
 *
 *  - the capture re-renders while the pass painted image placeholders, with a
 *    REAL delay between passes, and encodes once placeholders drain;
 *  - the render runs with `progressiveImageSurfaces: true` (no full-res
 *    decode stampede per save);
 *  - placeholders that never drain still encode, bounded by the deadline.
 */

const mocks = vi.hoisted(() => {
  return {
    /** Placeholder counts served per render pass, in order. */
    placeholderQueue: [] as number[],
    /** When true, EVERY pass reports placeholders (never drains). */
    placeholderForever: false,
    rasterCalls: 0,
    lastRenderOptions: null as Record<string, unknown> | null,
  };
});

vi.mock('../engine/render/painter', () => ({
  readImageSurfaceStats: () => ({
    lastPassImagePlaceholders: mocks.placeholderForever
      ? 3
      : mocks.placeholderQueue.length > 0
        ? (mocks.placeholderQueue.shift() as number)
        : 0,
  }),
}));

vi.mock('../engine/export/raster', () => ({
  renderExportToCanvas: (params: Record<string, unknown>) => {
    mocks.rasterCalls += 1;
    mocks.lastRenderOptions = params;
    return {
      toBlob: (callback: (blob: Blob | null) => void) => {
        callback(new Blob(['jpeg-bytes'], { type: 'image/jpeg' }));
      },
    };
  },
}));

import { captureProjectThumbnail, setThumbnailSettleTimingForTests } from './project-thumbnail';

const source = {
  nodes: {
    board: {
      id: 'board',
      type: 'frame',
      name: 'Board',
      isArtboard: true,
      parent: 'root',
      children: [],
      position: { x: 0, y: 0 },
      size: { width: 800, height: 600 },
      rotation: 0,
    },
  },
  rootId: 'root',
  artboards: ['board'],
} as never;

beforeEach(() => {
  mocks.placeholderQueue = [];
  mocks.placeholderForever = false;
  mocks.rasterCalls = 0;
  mocks.lastRenderOptions = null;
  setThumbnailSettleTimingForTests(0, 8);
});

afterEach(() => {
  setThumbnailSettleTimingForTests(null, null);
});

describe('captureProjectThumbnail settle loop (v52.20)', () => {
  it('renders progressively and keeps re-rendering until placeholders drain', async () => {
    // Pass 1: two images still decoding. Pass 2: one left. Pass 3: clean.
    mocks.placeholderQueue = [2, 1, 0];
    const blob = await captureProjectThumbnail(source);
    expect(blob).not.toBeNull();
    expect(mocks.rasterCalls).toBe(3);
    expect(mocks.lastRenderOptions?.progressiveImageSurfaces).toBe(true);
  });

  it('encodes immediately when the first pass has no placeholders', async () => {
    const blob = await captureProjectThumbnail(source);
    expect(blob).not.toBeNull();
    expect(mocks.rasterCalls).toBe(1);
  });

  it('still encodes (best effort) when placeholders never drain', async () => {
    setThumbnailSettleTimingForTests(0, 5);
    mocks.placeholderForever = true; // every pass keeps painting placeholders
    const blob = await captureProjectThumbnail(source);
    expect(blob).not.toBeNull();
    // 5 renders (the deadline), then the LAST canvas is encoded regardless.
    expect(mocks.rasterCalls).toBe(5);
  });
});

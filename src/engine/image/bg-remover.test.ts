import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BG_REMOVAL_STATE,
  applyBackgroundRemoval,
  computeImageHistogram,
  extractBackgroundSeeds,
  rgbToLab,
} from './bg-remover';
import { DEFAULT_IMAGE_EDIT_STATE, resolveOutputFormat } from './image-editor';

describe('zero-model Background Remover engine', () => {
  it('converts RGB to perceptual CIE Lab accurately', () => {
    const out: [number, number, number] = [0, 0, 0];
    rgbToLab(255, 255, 255, out);
    expect(out[0]).toBeGreaterThan(99);
    expect(Math.abs(out[1])).toBeLessThan(1);
    expect(Math.abs(out[2])).toBeLessThan(1);

    rgbToLab(0, 0, 0, out);
    expect(out[0]).toBeCloseTo(0, 1);

    rgbToLab(255, 0, 0, out);
    expect(out[1]).toBeGreaterThan(60); // Strong positive a* (red)
  });

  it('removes a solid backdrop while preserving a distinct center subject and inner whites', () => {
    // 10x10 pure white background with a solid crimson 4x4 square containing a white inner pixel
    const w = 10;
    const h = 10;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = (y * w + x) * 4;
        const isSubject = x >= 3 && x <= 6 && y >= 3 && y <= 6;
        const isWhiteEye = x === 4 && y === 4;
        if (isSubject && !isWhiteEye) {
          data[i] = 200;
          data[i + 1] = 20;
          data[i + 2] = 40;
          data[i + 3] = 255;
        } else {
          data[i] = 255;
          data[i + 1] = 255;
          data[i + 2] = 255;
          data[i + 3] = 255;
        }
      }
    }

    const seeds = extractBackgroundSeeds(data, w, h);
    expect(seeds.length).toBeGreaterThanOrEqual(1);
    expect(seeds[0]!.L).toBeGreaterThan(95);

    applyBackgroundRemoval(data, w, h, {
      ...DEFAULT_BG_REMOVAL_STATE,
      enabled: true,
      mode: 'connected',
      tolerance: 25,
      softness: 10,
      feather: 0,
      defringe: 0,
      removeInnerHoles: false,
    });

    // Outer corner must be transparent
    expect(data[3]).toBe(0);
    // Subject body must stay opaque
    expect(data[(5 * w + 5) * 4 + 3]).toBe(255);
    // Inner white pixel (protected in connected mode with removeInnerHoles=false!)
    expect(data[(4 * w + 4) * 4 + 3]).toBe(255);
  });

  it('removes interior matching pixels in global mode or when removeInnerHoles is enabled', () => {
    const w = 8;
    const h = 8;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = (y * w + x) * 4;
        const isRing = x >= 2 && x <= 5 && y >= 2 && y <= 5 && !(x === 3 && y === 3);
        if (isRing) {
          data[i] = 20;
          data[i + 1] = 80;
          data[i + 2] = 220;
          data[i + 3] = 255;
        } else {
          data[i] = 250;
          data[i + 1] = 250;
          data[i + 2] = 250;
          data[i + 3] = 255;
        }
      }
    }

    applyBackgroundRemoval(data, w, h, {
      ...DEFAULT_BG_REMOVAL_STATE,
      enabled: true,
      mode: 'global',
      tolerance: 22,
      softness: 5,
      feather: 0,
    });

    expect(data[3]).toBe(0); // outer bg
    expect(data[(3 * w + 3) * 4 + 3]).toBe(0); // inner hole removed!
    expect(data[(2 * w + 2) * 4 + 3]).toBe(255); // ring preserved!
  });

  it('applies manual Keep and Erase refinement strokes deterministically', () => {
    const w = 10;
    const h = 10;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h * 4; i += 4) {
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = 255;
    }

    applyBackgroundRemoval(data, w, h, {
      ...DEFAULT_BG_REMOVAL_STATE,
      enabled: true,
      tolerance: 30,
      feather: 0,
      strokes: [
        {
          kind: 'keep',
          radius: 0.25,
          points: [{ x: 0.5, y: 0.5 }],
        },
      ],
    });

    // Corner erased by bg removal, center restored by keep brush
    expect(data[3]).toBe(0);
    expect(data[(5 * w + 5) * 4 + 3]).toBeGreaterThan(200);
  });

  it('forces PNG output format when background removal is active and computes histogram bins', () => {
    expect(
      resolveOutputFormat('image/jpeg', {
        ...DEFAULT_IMAGE_EDIT_STATE,
        bgRemoval: { ...DEFAULT_BG_REMOVAL_STATE, enabled: true },
      }).format,
    ).toBe('png');

    const buf = new Uint8ClampedArray([
      0, 0, 0, 255,
      128, 128, 128, 255,
      255, 0, 0, 255,
    ]);
    const hist = computeImageHistogram(buf, 3, 1, 16);
    expect(hist.r.length).toBe(16);
    expect(hist.maxVal).toBeGreaterThanOrEqual(1);
  });

  it('supports standalone Erase and Keep brush strokes even when auto BG removal is disabled', () => {
    const w = 12;
    const h = 12;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h * 4; i += 4) {
      data[i] = 40;
      data[i + 1] = 120;
      data[i + 2] = 220;
      data[i + 3] = 255;
    }

    const strokes = [
      { kind: 'erase' as const, radius: 0.3, points: [{ x: 0.5, y: 0.5 }] },
      { kind: 'keep' as const, radius: 0.14, points: [{ x: 0.5, y: 0.5 }] },
    ];
    applyBackgroundRemoval(data, w, h, {
      ...DEFAULT_BG_REMOVAL_STATE,
      enabled: false,
      strokes,
    });

    // Outer corner untouched
    expect(data[3]).toBe(255);
    // Ring around center erased
    expect(data[(3 * w + 5) * 4 + 3]).toBeLessThan(160);
    // Center restored by Keep brush
    expect(data[(6 * w + 6) * 4 + 3]).toBeGreaterThan(220);

    // Output format resolves to PNG when standalone strokes exist
    expect(
      resolveOutputFormat('image/jpeg', {
        ...DEFAULT_IMAGE_EDIT_STATE,
        bgRemoval: { ...DEFAULT_BG_REMOVAL_STATE, enabled: false, strokes },
      }).format,
    ).toBe('png');
  });

  it('stops edge-aware flood fill at a visible seam without leaking into a light subject', () => {
    // Soft off-white background (242) with a light beige/cream subject (212, 200, 190) in center
    const w = 16;
    const h = 16;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = (y * w + x) * 4;
        const inSubject = x >= 5 && x <= 10 && y >= 5 && y <= 10;
        if (inSubject) {
          data[i] = 212;
          data[i + 1] = 200;
          data[i + 2] = 190;
        } else {
          data[i] = 242;
          data[i + 1] = 242;
          data[i + 2] = 244;
        }
        data[i + 3] = 255;
      }
    }

    applyBackgroundRemoval(data, w, h, {
      ...DEFAULT_BG_REMOVAL_STATE,
      enabled: true,
      mode: 'connected',
      tolerance: 18,
      softness: 20,
      feather: 0,
      defringe: 0,
    });

    expect(data[3]).toBe(0); // outer background removed
    expect(data[(7 * w + 7) * 4 + 3]).toBe(255); // light subject preserved!
  });

  it('keeps full alpha safely when engine is smart and external semantic mask is missing', async () => {
    const { refineExternalBgMatte } = await import('./bg-remover');
    const w = 6;
    const h = 6;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h * 4; i += 4) {
      data[i] = 15;
      data[i + 1] = 18;
      data[i + 2] = 24;
      data[i + 3] = 255;
    }

    applyBackgroundRemoval(data, w, h, {
      ...DEFAULT_BG_REMOVAL_STATE,
      enabled: true,
      engine: 'smart',
    });

    // Without externalAlpha, dark portrait pixels must stay fully opaque
    for (let i = 0; i < w * h; i += 1) {
      expect(data[i * 4 + 3]).toBe(255);
    }

    // With an external semantic alpha mask, refineExternalBgMatte preserves subject & feathers edge
    const extAlpha = new Uint8Array(w * h);
    for (let y = 2; y <= 3; y += 1) {
      for (let x = 2; x <= 3; x += 1) {
        extAlpha[y * w + x] = 255;
      }
    }
    const { createBgWorkspaceBuffers } = await import('./bg-remover');
    const ws = createBgWorkspaceBuffers(w, h);
    refineExternalBgMatte(
      extAlpha,
      w,
      h,
      { ...DEFAULT_BG_REMOVAL_STATE, enabled: true, engine: 'smart', edgeShift: 0, feather: 0 },
      ws,
    );
    expect(ws.alpha[0]).toBe(0);
    expect(ws.alpha[2 * w + 2]).toBe(255);
  });
});

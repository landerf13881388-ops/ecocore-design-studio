import { describe, expect, it } from 'vitest';
import {
  aspectLabel,
  computeArtboardPreviewRect,
  megapixelsLabel,
  orientationLabel,
} from './new-document-preview';

describe('new-document preview geometry', () => {
  it('preserves aspect ratios and fits inside stage bounds across orientations', () => {
    const desktop = computeArtboardPreviewRect(1920, 1080);
    const uhd = computeArtboardPreviewRect(3840, 2160);
    const mobile = computeArtboardPreviewRect(1080, 1920);
    const social = computeArtboardPreviewRect(1080, 1080);

    expect(desktop.width).toBeGreaterThan(desktop.height);
    expect(uhd.width).toBeGreaterThan(desktop.width);
    expect(uhd.height).toBeGreaterThan(desktop.height);
    expect(mobile.height).toBeGreaterThan(mobile.width);
    expect(social.width).toBe(social.height);

    expect(uhd.width).toBeLessThanOrEqual(246);
    expect(uhd.height).toBeLessThanOrEqual(174);
    expect(mobile.height).toBeLessThanOrEqual(174);
    expect(desktop.width / desktop.height).toBeCloseTo(16 / 9, 1);
    expect(mobile.width / mobile.height).toBeCloseTo(9 / 16, 1);
  });

  it('clamps extreme aspect ratios cleanly and falls back for invalid numbers', () => {
    const ultraWide = computeArtboardPreviewRect(16000, 100);
    expect(ultraWide.height).toBeGreaterThanOrEqual(18);
    expect(ultraWide.width).toBeLessThanOrEqual(246);

    expect(computeArtboardPreviewRect(0, 1080)).toEqual({ width: 160, height: 100 });
    expect(computeArtboardPreviewRect(Number.NaN, 100)).toEqual({ width: 160, height: 100 });
  });

  it('formats aspect ratios, orientations, and pixel counts cleanly', () => {
    expect(aspectLabel(1920, 1080)).toBe('16:9');
    expect(aspectLabel(1080, 1080)).toBe('1:1');
    expect(aspectLabel(1200, 628)).toBe('1.91:1');
    expect(orientationLabel(1920, 1080)).toBe('Landscape');
    expect(orientationLabel(1080, 1920)).toBe('Portrait');
    expect(orientationLabel(1080, 1080)).toBe('Square');
    expect(megapixelsLabel(1920, 1080)).toBe('2.07 MP');
  });
});

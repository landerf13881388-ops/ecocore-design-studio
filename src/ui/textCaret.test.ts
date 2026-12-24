import { describe, expect, it } from 'vitest';
import { createCamera, worldToScreen } from '../engine';
import { caretKeepInViewPan, caretLineIndex } from './textCaret';

const VIEW = { width: 1280, height: 800 };
const MARGIN = 96;

describe('caretKeepInViewPan', () => {
  it('returns null while the caret already sits inside the keep-out margin', () => {
    const camera = createCamera({ x: 0, y: 0, zoom: 1 });
    expect(
      caretKeepInViewPan(camera, VIEW, { x: 500, y: 300 }, { x: 500, y: 320 }, MARGIN),
    ).toBeNull();
  });

  it('returns null when the viewport is not measurable (jsdom, hidden stage)', () => {
    const camera = createCamera();
    expect(caretKeepInViewPan(camera, { width: 0, height: 0 }, { x: 0, y: 0 }, { x: 0, y: 20 })).toBeNull();
    expect(caretKeepInViewPan(camera, { width: 100, height: 0 }, { x: 0, y: 0 }, { x: 0, y: 20 })).toBeNull();
  });

  it('pans the minimum distance that brings a below-viewport caret to the bottom margin', () => {
    const camera = createCamera({ x: 0, y: 0, zoom: 1 });
    const top = { x: 500, y: 1000 };
    const bottom = { x: 500, y: 1020 };
    const panned = caretKeepInViewPan(camera, VIEW, top, bottom, MARGIN);
    expect(panned).not.toBeNull();
    if (panned === null) throw new Error('no pan');
    // The caret line's bottom edge lands exactly on the margin line, the
    // camera never zooms, and nothing else about the view moves.
    expect(worldToScreen(panned, bottom).y).toBeCloseTo(VIEW.height - MARGIN, 9);
    expect(worldToScreen(panned, top).y).toBeCloseTo(VIEW.height - MARGIN - 20, 9);
    expect(panned.zoom).toBe(camera.zoom);
    expect(panned.x).toBe(camera.x);
  });

  it('pans up for a caret scrolled above the viewport', () => {
    const camera = createCamera({ x: 0, y: 0, zoom: 1 });
    const top = { x: 500, y: -300 };
    const bottom = { x: 500, y: -280 };
    const panned = caretKeepInViewPan(camera, VIEW, top, bottom, MARGIN);
    expect(panned).not.toBeNull();
    if (panned === null) throw new Error('no pan');
    expect(worldToScreen(panned, top).y).toBeCloseTo(MARGIN, 9);
    expect(panned.zoom).toBe(camera.zoom);
  });

  it('scales the pan by zoom (world delta, not screen delta)', () => {
    const camera = createCamera({ x: 0, y: 0, zoom: 0.5 });
    const top = { x: 500, y: 2000 };
    const bottom = { x: 500, y: 2040 };
    const panned = caretKeepInViewPan(camera, VIEW, top, bottom, MARGIN);
    expect(panned).not.toBeNull();
    if (panned === null) throw new Error('no pan');
    // Screen bottom (2040 × 0.5 = 1020) must land on 800 - 96 regardless of
    // the zoom level.
    expect(worldToScreen(panned, bottom).y).toBeCloseTo(VIEW.height - MARGIN, 9);
  });

  it('pans horizontally for a caret beyond the right edge (auto-width tail)', () => {
    const camera = createCamera({ x: 0, y: 0, zoom: 1 });
    const top = { x: 2000, y: 100 };
    const bottom = { x: 2400, y: 120 };
    const panned = caretKeepInViewPan(camera, VIEW, top, bottom, MARGIN);
    expect(panned).not.toBeNull();
    if (panned === null) throw new Error('no pan');
    expect(worldToScreen(panned, bottom).x).toBeCloseTo(VIEW.width - MARGIN, 9);
    expect(panned.y).toBe(camera.y);
  });

  it('leaves the caret alone when only one axis is out of bounds the other stays put', () => {
    const camera = createCamera({ x: 0, y: 0, zoom: 1 });
    // Far below but horizontally centred: only the Y axis may move.
    const panned = caretKeepInViewPan(
      camera,
      VIEW,
      { x: 640, y: 1200 },
      { x: 640, y: 1220 },
      MARGIN,
    );
    expect(panned).not.toBeNull();
    if (panned === null) throw new Error('no pan');
    expect(panned.x).toBe(camera.x);
  });
});

describe('caretLineIndex', () => {
  const measure = (text: string): number => text.length;

  it('counts explicit breaks when the mode never wraps', () => {
    expect(caretLineIndex('abc\ndef\ng', false, 0, measure)).toBe(2);
    expect(caretLineIndex('', false, 0, measure)).toBe(0);
  });

  it('uses the shared wrap engine so the estimate matches the canvas', () => {
    // maxWidth 10, width-per-char 1: "aaaa bbbbb ccccc" wraps after "aaaa" (4
    // + 1 + 5 = 10 fits; adding " ccccc" overflows) — the caret after the
    // whole prefix sits on line 1.
    expect(caretLineIndex('aaaa bbbbb ccccc', true, 10, measure)).toBe(1);
    // A caret inside the first wrapped line stays on line 0.
    expect(caretLineIndex('aaaa bbbbb', true, 10, measure)).toBe(0);
  });

  it('falls back to break counting without a measure (jsdom safety)', () => {
    expect(caretLineIndex('a\nb\nc', true, 10, null)).toBe(2);
  });
});

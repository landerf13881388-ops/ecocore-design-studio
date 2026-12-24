import { describe, expect, it } from 'vitest';
import { createRect, createText } from './factory';
import type { Paint, Stroke } from './node';
import {
  clampStrokeWidth,
  DEFAULT_FILL,
  DEFAULT_STROKE,
  hexForPicker,
  hexToRgb,
  lineBoxForStroke,
  MAX_STROKE_WIDTH,
  nodeFill,
  nodeFillPatch,
  MIN_STROKE_WIDTH,
  normalizeHex,
  paintCss,
  primaryFill,
  primaryStroke,
  STROKE_ALIGNS,
  strokeAlignLabel,
  strokeCss,
  withPrimaryFill,
  withPrimaryStroke,
} from './paint';

const fill = (color: string, opacity = 1): Paint => ({ type: 'solid', color, opacity });

describe('hexToRgb', () => {
  it('reads six-digit hex with or without the hash', () => {
    expect(hexToRgb('#3B6EF5')).toEqual({ r: 59, g: 110, b: 245, a: 1 });
    expect(hexToRgb('3b6ef5')).toEqual({ r: 59, g: 110, b: 245, a: 1 });
  });

  it('expands three-digit shorthand', () => {
    expect(hexToRgb('#abc')).toEqual({ r: 170, g: 187, b: 204, a: 1 });
  });

  it('reads the alpha pair of eight-digit hex', () => {
    const rgb = hexToRgb('#00000080');
    expect(rgb?.r).toBe(0);
    expect(rgb?.a).toBeCloseTo(128 / 255, 9);
  });

  it('refuses anything that is not a colour', () => {
    expect(hexToRgb('')).toBeNull();
    expect(hexToRgb('#12')).toBeNull();
    expect(hexToRgb('#12345')).toBeNull();
    expect(hexToRgb('#gggggg')).toBeNull();
    expect(hexToRgb('rebeccapurple')).toBeNull();
  });
});

describe('normalizeHex', () => {
  it('canonicalises case and shorthand', () => {
    expect(normalizeHex('#abc')).toBe('#AABBCC');
    expect(normalizeHex('3b6ef5')).toBe('#3B6EF5');
  });

  it('keeps the alpha pair when the input carried one', () => {
    expect(normalizeHex('#3b6ef580')).toBe('#3B6EF580');
    expect(normalizeHex('#3B6EF5')).toBe('#3B6EF5');
  });

  it('is null while the text is not a colour yet', () => {
    expect(normalizeHex('#')).toBeNull();
    expect(normalizeHex('#3b6e')).toBeNull();
  });
});

describe('hexForPicker', () => {
  it('drops shorthand and alpha for the six-digit input', () => {
    expect(hexForPicker('#abc')).toBe('#AABBCC');
    expect(hexForPicker('#3b6ef580')).toBe('#3B6EF5');
  });

  it('falls back to black for an unparsable value', () => {
    expect(hexForPicker('not a colour')).toBe('#000000');
  });
});

describe('paintCss', () => {
  it('folds the paint opacity into the alpha channel', () => {
    expect(paintCss({ color: '#000000', opacity: 1 })).toBe('rgb(0, 0, 0)');
    expect(paintCss({ color: '#3B6EF5', opacity: 0.5 })).toBe('rgba(59, 110, 245, 0.5)');
  });

  it('multiplies an alpha pair from the hex with the opacity', () => {
    expect(paintCss({ color: '#00000080', opacity: 0.5 })).toBe('rgba(0, 0, 0, 0.251)');
  });

  it('passes an unknown colour straight through', () => {
    expect(paintCss({ color: 'var(--brand)', opacity: 1 })).toBe('var(--brand)');
  });
});

describe('strokeCss', () => {
  it('is the stroke colour at full opacity', () => {
    expect(strokeCss({ color: '#1A1A1A', width: 2, align: 'center' })).toBe('rgb(26, 26, 26)');
  });
});

describe('primary fill', () => {
  it('finds the first solid paint', () => {
    expect(primaryFill([fill('#FF0000', 0.4)])).toEqual({
      type: 'solid',
      color: '#FF0000',
      opacity: 0.4,
    });
    expect(primaryFill([])).toBeNull();
  });

  it('replaces the whole list, so no invisible leftover stays behind', () => {
    const before = [fill('#FF0000'), fill('#00FF00')];
    const after = withPrimaryFill(before, DEFAULT_FILL);
    expect(after).toHaveLength(1);
    expect(after[0]).toEqual(DEFAULT_FILL);
    // The input list is untouched: nodes are immutable.
    expect(before).toHaveLength(2);
  });

  it('clears the fill with null', () => {
    expect(withPrimaryFill([fill('#FF0000')], null)).toEqual([]);
  });
});

describe('primary stroke', () => {
  it('finds the first stroke and copies it', () => {
    const strokes: Stroke[] = [{ color: '#FFFFFF', width: 3, align: 'inside' }];
    const found = primaryStroke(strokes);
    expect(found).toEqual({ color: '#FFFFFF', width: 3, align: 'inside' });
    expect(found).not.toBe(strokes[0]);
    expect(primaryStroke([])).toBeNull();
  });

  it('replaces and clears the list', () => {
    expect(withPrimaryStroke([], DEFAULT_STROKE)).toEqual([DEFAULT_STROKE]);
    expect(withPrimaryStroke([DEFAULT_STROKE], null)).toEqual([]);
  });
});

describe('stroke defaults and alignments', () => {
  it('grows a fresh stroke inward, like every design tool', () => {
    expect(DEFAULT_STROKE.align).toBe('inside');
  });

  it('lists the alignments in the order the panel shows them', () => {
    expect(STROKE_ALIGNS).toEqual(['inside', 'center', 'outside']);
    expect(STROKE_ALIGNS.map(strokeAlignLabel)).toEqual(['Inside', 'Center', 'Outside']);
  });
});

describe('nodeFill', () => {
  it('reads the fills of a shape', () => {
    const rect = createRect({ fills: [fill('#FF0000', 0.5)] });
    expect(nodeFill(rect)).toEqual({ type: 'solid', color: '#FF0000', opacity: 0.5 });
    // A shape the factory stamps carries its own grey, so a genuinely empty
    // fill is the one written empty — not a fresh node.
    expect(nodeFill(createRect({ fills: [] }))).toBeNull();
  });

  it('reads text as a full-opacity fill of its glyph colour', () => {
    const text = createText({ color: '#112233' });
    expect(nodeFill(text)).toEqual({ type: 'solid', color: '#112233', opacity: 1 });
  });
});

describe('nodeFillPatch', () => {
  it('writes fills for shapes and the colour field for text', () => {
    const rect = createRect({ fills: [fill('#FF0000')] });
    expect(nodeFillPatch(rect, { type: 'solid', color: '#00FF00', opacity: 1 })).toEqual({
      fills: [{ type: 'solid', color: '#00FF00', opacity: 1 }],
    });
    const text = createText({ color: '#112233' });
    expect(nodeFillPatch(text, { type: 'solid', color: '#445566', opacity: 1 })).toEqual({
      color: '#445566',
    });
  });

  it('clears a shape but never blanks text', () => {
    const rect = createRect({ fills: [fill('#FF0000')] });
    expect(nodeFillPatch(rect, null)).toEqual({ fills: [] });
    // Glyphs can't be invisible: clearing text's fill writes nothing at all.
    expect(nodeFillPatch(createText(), null)).toEqual({});
  });
});

describe('lineBoxForStroke', () => {
  it('re-thickens the frame with the stroke, pinned on the centreline', () => {
    // The box top-left moves up by half the growth: the centre never drifts.
    expect(lineBoxForStroke({ width: 200, height: 2 }, 2, 24)).toEqual({ height: 24, dy: -11 });
    expect(lineBoxForStroke({ width: 200, height: 24 }, 24, 2)).toEqual({ height: 2, dy: 11 });
    expect(lineBoxForStroke({ width: 200, height: 6 }, 6, 6)).toEqual({ height: 6, dy: 0 });
  });
});

describe('clampStrokeWidth', () => {
  it('keeps widths inside the accepted range', () => {
    expect(clampStrokeWidth(4)).toBe(4);
    expect(clampStrokeWidth(0)).toBe(MIN_STROKE_WIDTH);
    expect(clampStrokeWidth(-3)).toBe(MIN_STROKE_WIDTH);
    expect(clampStrokeWidth(1e6)).toBe(MAX_STROKE_WIDTH);
  });

  it('falls back to the default on non-numbers', () => {
    expect(clampStrokeWidth(Number.NaN)).toBe(DEFAULT_STROKE.width);
    expect(clampStrokeWidth(Number.POSITIVE_INFINITY)).toBe(DEFAULT_STROKE.width);
  });
});

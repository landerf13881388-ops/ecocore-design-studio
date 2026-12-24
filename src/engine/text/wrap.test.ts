import { describe, expect, it } from 'vitest';
import { fitTextSize, measureTextRun, textHeightForLineCount, wrapLines, type TextMeasure } from './wrap';

/** 10 units per char: line capacity reads straight off the width. */
const chars10: TextMeasure = (text) => text.length * 10;

describe('text measurement', () => {
  it('adds tracking only between Unicode code points', () => {
    expect(measureTextRun('abc', chars10, 2)).toBe(34);
    expect(measureTextRun('', chars10, 2)).toBe(0);
    expect(measureTextRun('a', chars10, -2)).toBe(10);
  });

  it('uses the sum of glyph widths, matching paint placement', () => {
    const varied: TextMeasure = (text) => ({ A: 7, β: 11, C: 5 }[text] ?? 0);
    expect(measureTextRun('AβC', varied, 2)).toBe(27);
  });

  it('lets tracking participate in wrapping', () => {
    expect(wrapLines('abc', 24, chars10, 2)).toEqual(['ab', 'c']);
    expect(wrapLines('abc', 34, chars10, 2)).toEqual(['abc']);
  });
});

describe('wrapLines', () => {
  it('keeps short paragraphs on one line', () => {
    expect(wrapLines('Hello world', 160, chars10)).toEqual(['Hello world']);
    expect(wrapLines('', 160, chars10)).toEqual(['']);
  });

  it('packs words greedily into the width', () => {
    // 'aa bb' is 50 wide: fits 50, so 'cc' wraps alone.
    expect(wrapLines('aa bb cc', 50, chars10)).toEqual(['aa bb', 'cc']);
    expect(wrapLines('aa bb cc', 49, chars10)).toEqual(['aa', 'bb', 'cc']);
  });

  it('hard-breaks tokens longer than the line', () => {
    expect(wrapLines('abcdefghij', 50, chars10)).toEqual(['abcde', 'fghij']);
    expect(wrapLines('aa bbbbbbbb cc', 50, chars10)).toEqual(['aa', 'bbbbb', 'bbb', 'cc']);
  });

  it('keeps paragraphs and blank lines apart', () => {
    expect(wrapLines('aa bb\n\ncc dd', 40, chars10)).toEqual(['aa', 'bb', '', 'cc', 'dd']);
  });

  it('collapses wrap opportunities but preserves inner runs', () => {
    // The break swallows one space (CSS pre-wrap parity)…
    expect(wrapLines('aa bb', 30, chars10)).toEqual(['aa', 'bb']);
    // …while a kept line holds its double space.
    expect(wrapLines('aa  bb', 60, chars10)).toEqual(['aa  bb']);
  });

  it('falls back to one line per paragraph without a usable width', () => {
    expect(wrapLines('aa bb cc', 0, chars10)).toEqual(['aa bb cc']);
    expect(wrapLines('aa bb\ncc', -4, chars10)).toEqual(['aa bb', 'cc']);
  });
});

describe('fitTextSize', () => {
  const base = {
    fontSize: 16,
    lineHeight: 1.4,
    currentSize: { width: 160, height: 24 },
    measure: chars10,
  };

  it('auto-height wraps at the width and hugs the lines', () => {
    // 'aa bb cc' at width 40 wraps to 3 lines: 3 x 16 x 1.4 = 67.2.
    const size = fitTextSize({
      ...base,
      text: 'aa bb cc',
      mode: 'auto-height',
      currentSize: { width: 40, height: 24 },
    });
    expect(size).toEqual({ width: 40, height: 67.2 });
  });

  it('auto-width never wraps and includes letter spacing in its width', () => {
    const size = fitTextSize({
      ...base,
      text: 'aa bb cc',
      mode: 'auto-width',
      letterSpacing: 2,
    });
    expect(size).toEqual({ width: 94, height: 22.4 });
  });

  it('auto-width measures every paragraph and keeps the widest', () => {
    const size = fitTextSize({ ...base, text: 'aa\nbbbbbb', mode: 'auto-width' });
    expect(size).toEqual({ width: 60, height: 44.8 });
  });

  it('fixed keeps the current box whatever the text holds', () => {
    const size = fitTextSize({ ...base, text: 'aa bb cc dd ee', mode: 'fixed' });
    expect(size).toEqual({ width: 160, height: 24 });
  });

  it('empty text still yields a one-line box', () => {
    expect(fitTextSize({ ...base, text: '', mode: 'auto-height' })).toEqual({
      width: 160,
      height: 22.4,
    });
    expect(fitTextSize({ ...base, text: '', mode: 'auto-width' })).toEqual({
      width: 1,
      height: 22.4,
    });
  });
});

describe('textHeightForLineCount', () => {
  it('matches fitTextSize auto-height rounding exactly', () => {
    const base = {
      fontSize: 16,
      lineHeight: 1.4,
      currentSize: { width: 160, height: 22.4 },
      measure: (text: string): number => text.length * 10,
      letterSpacing: 0,
    };
    for (const text of ['one line', 'two\nlines', 'a\nb\nc', '']) {
      const fitted = fitTextSize({ ...base, text, mode: 'auto-height' });
      const lines = text === '' ? 1 : text.split('\n').length;
      expect(textHeightForLineCount(lines, 16, 1.4)).toBe(fitted.height);
    }
  });

  it('clamps to a one-line minimum', () => {
    expect(textHeightForLineCount(0, 16, 1.4)).toBe(22.4);
  });
});

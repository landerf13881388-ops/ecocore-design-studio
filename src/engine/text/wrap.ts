import type { Size } from '../scene/node';
import type { TextAutoSize } from '../scene/node';

/**
 * Text wrapping and auto-size fitting: the pure layout behind the
 * Figma-style text resize modes.
 *
 * Measurement is injected (canvas in the app, stubs in tests) so the
 * algorithm stays deterministic and DOM-free. The painter and the inline
 * editor share it, so wrapped canvas glyphs and the editing textarea agree.
 */

/** Width of a string in world units, at the node's own font settings. */
export type TextMeasure = (text: string) => number;

/**
 * Measures a text run with explicit tracking. Keeping letter spacing in this
 * pure helper makes canvas layout, auto-size, and the inline editor agree even
 * on browsers whose Canvas2D implementation does not expose `letterSpacing`.
 * Spacing is inserted between Unicode code points, never before or after the
 * run.
 */
import { isComplexCursiveScript, segmentGraphemes } from './engine';

/** Width of each grapheme cluster used by both layout and paint. */
export function measureGlyphs(text: string, measure: TextMeasure): readonly number[] {
  return segmentGraphemes(text).map((glyph) => measure(glyph));
}

export function measureTextRun(
  text: string,
  measure: TextMeasure,
  letterSpacing = 0,
): number {
  // Canvas can measure a whole run much faster than calling measureText once
  // per grapheme. Complex cursive scripts (Arabic/Persian) must also be
  // measured as a whole shaped run so ligatures and joining forms stay intact.
  if (letterSpacing === 0 || isComplexCursiveScript(text)) {
    return text === '' ? 0 : measure(text);
  }
  const glyphs = measureGlyphs(text, measure);
  return glyphs.reduce((sum, width) => sum + width, 0) +
    Math.max(0, glyphs.length - 1) * letterSpacing;
}

/**
 * Greedy word wrap: split paragraphs on '\n', pack words into `maxWidth`,
 * hard-break tokens longer than the line on grapheme boundaries. Blank
 * paragraphs yield one empty line each, so explicit blank lines survive.
 *
 * Wrap opportunities collapse CSS-style (`white-space: pre-wrap`): a flushed
 * line loses trailing spaces and a fresh line drops one leading space, so
 * canvas lines match the textarea exactly. Runs of spaces inside a kept line
 * are preserved. `maxWidth <= 0` (or unknown) keeps one line per paragraph.
 */
export function wrapLines(
  text: string,
  maxWidth: number,
  measure: TextMeasure,
  letterSpacing = 0,
): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    if (paragraph === '') {
      lines.push('');
      continue;
    }
    if (!(maxWidth > 0)) {
      lines.push(paragraph);
      continue;
    }
    let current = '';
    let currentWidth = 0;
    const flush = (): void => {
      lines.push(current.replace(/ +$/, ''));
      current = '';
      currentWidth = 0;
    };
    const chunks = paragraph.split(' ');
    for (let index = 0; index < chunks.length; index += 1) {
      let chunk = `${index === 0 ? '' : ' '}${chunks[index] ?? ''}`;
      if (current === '' && chunk.startsWith(' ')) chunk = chunk.slice(1);
      if (chunk === '') continue;
      const candidateWidth = measureTextRun(current + chunk, measure, letterSpacing);
      if (candidateWidth <= maxWidth) {
        current += chunk;
        currentWidth = candidateWidth;
        continue;
      }
      if (current !== '') flush();
      if (current === '' && chunk.startsWith(' ')) chunk = chunk.slice(1);
      const chunkWidth = measureTextRun(chunk, measure, letterSpacing);
      if (chunkWidth <= maxWidth) {
        current = chunk;
        currentWidth = chunkWidth;
        continue;
      }
      // One token longer than the line: hard-break it mid-word on grapheme
      // boundaries so emojis and combining marks are never torn in half.
      const tracking = Math.max(0, letterSpacing);
      for (const char of segmentGraphemes(chunk)) {
        const glyphWidth = measureTextRun(char, measure, letterSpacing);
        let hasCurrent = current !== '';
        if (hasCurrent && currentWidth + tracking + glyphWidth > maxWidth) {
          flush();
          hasCurrent = false;
        }
        current += char;
        currentWidth += (hasCurrent ? tracking : 0) + glyphWidth;
      }
    }
    flush();
  }
  return lines;
}

export interface TextFitInput {
  readonly text: string;
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly mode: TextAutoSize;
  /** Current box: fixed modes keep the width, fixed size keeps everything. */
  readonly currentSize: Size;
  readonly measure: TextMeasure;
  /** Tracking in world units, inserted between Unicode code points. */
  readonly letterSpacing?: number;
}

/** Round up to 0.001 so fitted boxes never clip a hairline of type. */
function ceil3(value: number): number {
  return Math.ceil(value * 1000 - 1e-9) / 1000;
}

/**
 * Box height for `count` visual lines. The single source of the auto-height
 * rounding, shared by `fitTextSize` and the inline editor so a pasted long
 * text lands on exactly the height the canvas will paint.
 */
export function textHeightForLineCount(
  count: number,
  fontSize: number,
  lineHeight: number,
): number {
  return ceil3(Math.max(1, count) * fontSize * lineHeight);
}

/**
 * The box a text node wants: `fixed` keeps the current box (the painter and
 * editor clip to it), `auto-height` wraps at the current width and hugs the
 * visual lines, `auto-width` never wraps and hugs both dimensions.
 */
export function fitTextSize(input: TextFitInput): Size {
  const { text, fontSize, lineHeight, mode, currentSize, measure } = input;
  const letterSpacing = input.letterSpacing ?? 0;
  if (mode === 'fixed') return { ...currentSize };
  const visual =
    mode === 'auto-width'
      ? text.split('\n')
      : wrapLines(text, currentSize.width, measure, letterSpacing);
  const height = textHeightForLineCount(visual.length, fontSize, lineHeight);
  if (mode !== 'auto-width') return { width: currentSize.width, height };
  let widest = 0;
  for (const paragraph of text.split('\n')) {
    widest = Math.max(widest, measureTextRun(paragraph, measure, letterSpacing));
  }
  return { width: Math.max(1, ceil3(widest)), height };
}

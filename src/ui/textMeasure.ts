import {
  buildCanvasFontSpec,
  defaultFontMetrics,
  measureCanvasFontMetrics,
  type AutoLayoutTextMeasure,
  type TextFontMetrics,
  type TextFontStyle,
  type TextNode,
} from '../engine';
import type { TextMeasure } from '../engine/text/wrap';

export interface TextFontSpec {
  readonly fontFamily: string;
  readonly fontSize: number;
  readonly fontWeight: number;
  readonly fontStyle?: TextFontStyle | undefined;
  readonly letterSpacing: number;
}

let shared: CanvasRenderingContext2D | null | undefined;
const metricsCache = new Map<string, TextFontMetrics>();
const METRICS_CACHE_MAX = 256;

function sharedContext(): CanvasRenderingContext2D | null {
  if (shared !== undefined) return shared;
  if (typeof document === 'undefined') {
    shared = null;
    return null;
  }
  shared = document.createElement('canvas').getContext('2d');
  return shared;
}

/**
 * Reads cached real Canvas2D vertical font metrics (`ascent`, `descent`,
 * `capHeight`) for `spec`, falling back cleanly to calibrated defaults in
 * jsdom/SSR so Stage, TextEditor, Inspector, and Painter agree to the sub-pixel.
 */
export function measureTextFontMetrics(
  spec: Omit<TextFontSpec, 'letterSpacing'>,
): TextFontMetrics {
  const ctx = sharedContext();
  if (ctx === null || typeof ctx.measureText !== 'function') {
    return defaultFontMetrics(spec.fontSize);
  }
  const font = buildCanvasFontSpec({
    fontStyle: spec.fontStyle,
    fontWeight: spec.fontWeight,
    fontSize: spec.fontSize,
    fontFamily: spec.fontFamily,
  });
  const cached = metricsCache.get(font);
  if (cached !== undefined) return cached;
  ctx.font = font;
  const metrics = measureCanvasFontMetrics(ctx, spec.fontSize);
  if (metricsCache.size >= METRICS_CACHE_MAX) {
    const oldest = metricsCache.keys().next();
    if (oldest.done !== true) metricsCache.delete(oldest.value);
  }
  metricsCache.set(font, metrics);
  return metrics;
}

/**
 * Canvas-backed text measure at the given font, or `null` when measuring is
 * impossible (SSR, jsdom, recorder contexts). Callers fall back to unwrapped
 * paragraphs, so editing and tests never depend on real font metrics.
 */
export function createTextMeasure(spec: TextFontSpec): TextMeasure | null {
  const ctx = sharedContext();
  if (ctx === null || typeof ctx.measureText !== 'function') return null;
  const font = buildCanvasFontSpec({
    fontStyle: spec.fontStyle,
    fontWeight: spec.fontWeight,
    fontSize: spec.fontSize,
    fontFamily: spec.fontFamily,
  });
  // Tracking is applied by the shared pure layout/painter helper rather than
  // relying on the browser-specific Canvas2D `letterSpacing` property. Set the
  // font for every call: all measures share one tiny context, and callers can
  // retain a resolver across frames without a later font changing its result.
  return (value: string) => {
    ctx.font = font;
    return value === '' ? 0 : ctx.measureText(value).width;
  };
}

/**
 * Resolver used by the mutation-time Auto Layout pass. The engine stays
 * browser-free; the editor supplies real canvas font metrics while tests and
 * SSR continue to receive the engine's deterministic fallback.
 */
export function createAutoLayoutTextMeasure(): AutoLayoutTextMeasure {
  const cache = new Map<string, TextMeasure | null>();
  return (node: TextNode, value: string): number | null => {
    const key = `${node.fontStyle ?? 'normal'}\u0000${node.fontFamily}\u0000${node.fontSize}\u0000${node.fontWeight}\u0000${node.letterSpacing}`;
    let measure = cache.get(key);
    if (measure === undefined && !cache.has(key)) {
      measure = createTextMeasure({
        fontFamily: node.fontFamily,
        fontSize: node.fontSize,
        fontWeight: node.fontWeight,
        fontStyle: node.fontStyle,
        letterSpacing: node.letterSpacing,
      });
      cache.set(key, measure);
    }
    return measure === null || measure === undefined ? null : measure(value);
  };
}

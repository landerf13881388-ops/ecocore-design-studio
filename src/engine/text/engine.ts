import { applyToPoint, compose, rotation, translation } from '../math/matrix';
import type { Vec2 } from '../math/vec2';
import type { ResizeHandle } from '../input/resize';
import type { NodeId } from '../scene/ids';
import type {
  Size,
  TextAutoSize,
  TextDecoration,
  TextDirection,
  TextFontStyle,
  TextTransform,
  TextVerticalAlign,
  TextVerticalTrim,
} from '../scene/node';
import { worldMatrix, type NodeMap } from '../scene/scene';
import { worldToScreen, type Camera } from '../viewport/camera';
import { measureTextRun, wrapLines, type TextMeasure } from './wrap';

/**
 * Unified Commercial-Grade Text Layout & Transform Engine (v62.0).
 *
 * Single pure, DOM-free source of truth shared across:
 * - Canvas2D Painter (`painter.ts`)
 * - Selection/Overflow Overlay (`overlay.ts`)
 * - Inline Rotated Text Editor (`TextEditor.tsx`)
 * - Canvas Text Resize & Transform (`CanvasStage.tsx`)
 * - Auto Layout Intrinsic/Fill Text Sizing (`autolayout.ts`)
 * - SVG Exporter (`svg.ts`)
 * - Typography Inspector (`Inspector.tsx`)
 */

export type ResolvedTextDirection = 'ltr' | 'rtl';

/**
 * Vertical typographic metrics for a resolved font spec (in world/font units).
 * Used to place every line's alphabetic baseline with true CSS/Figma symmetric
 * half-leading and to power optical `verticalTrim: 'cap'` bounding boxes.
 */
export interface TextFontMetrics {
  /** Distance from alphabetic baseline to font em-box top (positive). */
  readonly ascent: number;
  /** Distance from alphabetic baseline to font em-box bottom (positive). */
  readonly descent: number;
  /** Distance from alphabetic baseline to Latin capital top (e.g. 'H', positive). */
  readonly capHeight: number;
}

/**
 * Calibrated fallback font metrics (Inter / geometric sans-serif ratios) used
 * in headless/DOM-free environments or when Canvas2D lacks fontBoundingBox.
 */
export function defaultFontMetrics(fontSize: number): TextFontMetrics {
  const fs = Math.max(1, fontSize);
  return {
    ascent: fs * 0.90,
    descent: fs * 0.24,
    capHeight: fs * 0.727,
  };
}

/**
 * Reads true OpenType/browser font metrics from a Canvas2D context whose
 * `ctx.font` is already set. Falls back gracefully to calibrated ratios when
 * `fontBoundingBoxAscent` / `actualBoundingBoxAscent` are unavailable (jsdom).
 */
export function measureCanvasFontMetrics(
  ctx: Pick<CanvasRenderingContext2D, 'measureText'>,
  fontSize: number,
): TextFontMetrics {
  const fallback = defaultFontMetrics(fontSize);
  try {
    const mHg = ctx.measureText('Hg') as TextMetrics & {
      readonly fontBoundingBoxAscent?: number;
      readonly fontBoundingBoxDescent?: number;
      readonly actualBoundingBoxAscent?: number;
    };
    const mH = ctx.measureText('H') as TextMetrics & {
      readonly actualBoundingBoxAscent?: number;
    };
    const ascent =
      typeof mHg.fontBoundingBoxAscent === 'number' &&
      Number.isFinite(mHg.fontBoundingBoxAscent) &&
      mHg.fontBoundingBoxAscent > 0
        ? mHg.fontBoundingBoxAscent
        : fallback.ascent;
    const descent =
      typeof mHg.fontBoundingBoxDescent === 'number' &&
      Number.isFinite(mHg.fontBoundingBoxDescent) &&
      mHg.fontBoundingBoxDescent >= 0
        ? mHg.fontBoundingBoxDescent
        : fallback.descent;
    const capHeight =
      typeof mH.actualBoundingBoxAscent === 'number' &&
      Number.isFinite(mH.actualBoundingBoxAscent) &&
      mH.actualBoundingBoxAscent > 0
        ? Math.min(ascent, mH.actualBoundingBoxAscent)
        : fallback.capHeight;
    return { ascent, descent, capHeight };
  } catch {
    return fallback;
  }
}

export interface LaidOutLine {
  readonly text: string;
  readonly width: number;
  /** Local Y of the line box top (includes verticalAlign, paragraphSpacing, and verticalTrim). */
  readonly y: number;
  /** Exact alphabetic baseline Y from the top of the text box (symmetric half-leading). */
  readonly baselineY: number;
  readonly height: number;
  readonly paragraphIndex: number;
  readonly direction: ResolvedTextDirection;
}

export interface TextLayoutInput {
  readonly text: string;
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly autoSize: TextAutoSize;
  readonly boxSize: Size;
  readonly measure: TextMeasure | null;
  readonly fontMetrics?: TextFontMetrics | undefined;
  readonly letterSpacing?: number | undefined;
  readonly paragraphSpacing?: number | undefined;
  readonly textTransform?: TextTransform | undefined;
  readonly verticalAlign?: TextVerticalAlign | undefined;
  readonly verticalTrim?: TextVerticalTrim | undefined;
  readonly textDirection?: TextDirection | undefined;
}

export interface TextLayoutResult {
  readonly lines: readonly LaidOutLine[];
  readonly lineHeightPx: number;
  readonly paragraphSpacing: number;
  readonly fontMetrics: TextFontMetrics;
  readonly halfLeading: number;
  /** World units trimmed above line 1 (`0` in standard mode; positive in `cap` trim). */
  readonly topTrim: number;
  /** World units trimmed below the last line (`0` in standard mode; positive in `cap` trim). */
  readonly bottomTrim: number;
  readonly contentWidth: number;
  readonly contentHeight: number;
  readonly verticalOffset: number;
  readonly overflows: boolean;
  readonly fittedSize: Size;
  readonly resolvedDirection: ResolvedTextDirection;
}

// ---------------------------------------------------------------------------
// 1. Grapheme Segmentation, BiDi/RTL Detection & Case Transforms
// ---------------------------------------------------------------------------

type GraphemeSegmenter = {
  segment(input: string): Iterable<{ readonly segment: string }>;
};

let cachedSegmenter: GraphemeSegmenter | null | undefined;

function getGraphemeSegmenter(): GraphemeSegmenter | null {
  if (cachedSegmenter !== undefined) return cachedSegmenter;
  const intlAny = Intl as unknown as {
    Segmenter?: new (
      locales?: string | string[],
      options?: { granularity: 'grapheme' },
    ) => GraphemeSegmenter;
  };
  if (typeof intlAny?.Segmenter === 'function') {
    try {
      cachedSegmenter = new intlAny.Segmenter(undefined, { granularity: 'grapheme' });
      return cachedSegmenter;
    } catch {
      cachedSegmenter = null;
      return null;
    }
  }
  cachedSegmenter = null;
  return null;
}

/**
 * Splits a string into user-perceived grapheme clusters so multi-codepoint
 * emojis (`👨‍👩‍👧‍👦`), flags, combining accents, and ZWNJ clusters are never torn
 * apart during hard-wrapping or tracked glyph painting.
 */
export function segmentGraphemes(text: string): string[] {
  if (text.length === 0) return [];
  const segmenter = getGraphemeSegmenter();
  if (segmenter !== null) {
    const out: string[] = [];
    for (const part of segmenter.segment(text)) {
      out.push(part.segment);
    }
    return out;
  }
  return Array.from(text);
}

/** Strong RTL characters: Hebrew, Arabic, Persian, Syriac, Thaana, Presentation Forms. */
const RTL_CHAR_RE = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
/** Strong LTR characters: Latin, Greek, Cyrillic, Armenian, Georgian, CJK, etc. */
const LTR_CHAR_RE = /[A-Za-z\u00C0-\u024F\u0370-\u052F\u1E00-\u1EFF\u3040-\u30FF\u4E00-\u9FFF]/;
/** Complex cursive joining scripts (Arabic / Persian / Syriac) that must NEVER be split glyph-by-glyph. */
const COMPLEX_CURSIVE_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

/** True when `text` contains any strong RTL character (Persian, Arabic, Hebrew). */
export function hasRtlScript(text: string): boolean {
  return RTL_CHAR_RE.test(text);
}

/**
 * True when `text` contains cursive joining Arabic/Persian script that requires
 * browser-level HarfBuzz/CoreText/DirectWrite shaping as a whole run (never
 * individual `fillText(glyph)` calls that shatter ligatures and flip order).
 */
export function isComplexCursiveScript(text: string): boolean {
  return COMPLEX_CURSIVE_RE.test(text);
}

/**
 * First-strong BiDi direction detector (UAX #9 P2/P3): scans for the first
 * strong directional character in `text`, defaulting to `'ltr'` when neutral.
 */
export function detectTextDirection(
  text: string,
  fallback: ResolvedTextDirection = 'ltr',
): ResolvedTextDirection {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (RTL_CHAR_RE.test(ch)) return 'rtl';
    if (LTR_CHAR_RE.test(ch)) return 'ltr';
  }
  return fallback;
}

export function resolveTextDirection(
  text: string,
  mode: TextDirection = 'auto',
  fallback: ResolvedTextDirection = 'ltr',
): ResolvedTextDirection {
  if (mode === 'ltr' || mode === 'rtl') return mode;
  return detectTextDirection(text, fallback);
}

/** Applies CSS-equivalent case transformation consistently across layout, paint & SVG. */
export function applyTextTransform(
  text: string,
  transform: TextTransform = 'none',
): string {
  if (transform === 'none' || text.length === 0) return text;
  if (transform === 'uppercase') return text.toUpperCase();
  if (transform === 'lowercase') return text.toLowerCase();
  // `capitalize`: uppercase the first letter of each whitespace/punctuation-separated word.
  return text.replace(/(^|[\s\-_/(\["'])(\p{L})/gu, (_match, prefix: string, letter: string) => {
    return `${prefix}${letter.toUpperCase()}`;
  });
}

/** Builds a valid Canvas2D / CSS shorthand font string including optional italic style. */
export function buildCanvasFontSpec(spec: {
  readonly fontStyle?: TextFontStyle | undefined;
  readonly fontWeight: number;
  readonly fontSize: number;
  readonly fontFamily: string;
}): string {
  const stylePrefix = spec.fontStyle === 'italic' ? 'italic ' : '';
  return `${stylePrefix}${spec.fontWeight} ${spec.fontSize}px ${spec.fontFamily}`;
}

/** Round up to 0.001 so fitted boxes never clip a hairline of type. */
export function ceil3Text(value: number): number {
  return Math.ceil(value * 1000 - 1e-9) / 1000;
}

/**
 * Grapheme-cluster and cursive-script aware run measurement.
 * - `letterSpacing === 0` or complex cursive scripts measure the full shaped run
 *   in one fast call (preserving Arabic/Persian shaping & kerning).
 * - Non-cursive tracked runs sum grapheme cluster widths + `(clusters - 1) * tracking`.
 */
export function measureGraphemeRun(
  text: string,
  measure: TextMeasure,
  letterSpacing = 0,
): number {
  if (text.length === 0) return 0;
  if (letterSpacing === 0) return measure(text);
  if (isComplexCursiveScript(text)) {
    // Cursive runs keep shaping intact; tracking only applies conservatively at word/run level.
    return measure(text);
  }
  const clusters = segmentGraphemes(text);
  if (clusters.length <= 1) return measure(text);
  let total = 0;
  for (const cluster of clusters) {
    total += measure(cluster);
  }
  return total + (clusters.length - 1) * letterSpacing;
}

// ---------------------------------------------------------------------------
// 2. Unified Text Layout Engine
// ---------------------------------------------------------------------------

/**
 * Computes the complete, deterministic visual layout of a text node.
 *
 * All consumers (painter, overflow badge, inline editor, single/multi resize,
 * Auto Layout, SVG export) read from this single layout engine so line breaks,
 * paragraph gaps, vertical alignment, and fitted dimensions always agree.
 */
export function layoutText(input: TextLayoutInput): TextLayoutResult {
  const fontSize = Math.max(1, input.fontSize);
  const lineHeight = Math.max(0.5, input.lineHeight);
  const lineHeightPx = fontSize * lineHeight;
  const fontMetrics = input.fontMetrics ?? defaultFontMetrics(fontSize);
  const emHeight = fontMetrics.ascent + fontMetrics.descent;
  // CSS / Figma symmetric half-leading: extra line-height is split 50/50 top & bottom.
  const halfLeading = (lineHeightPx - emHeight) / 2;
  const baselineInLine = halfLeading + fontMetrics.ascent;
  const letterSpacing = input.letterSpacing ?? 0;
  const paragraphSpacing = Math.max(0, input.paragraphSpacing ?? 0);
  const textTransform = input.textTransform ?? 'none';
  const verticalAlign = input.verticalAlign ?? 'top';
  const verticalTrim = input.verticalTrim ?? 'none';
  const textDirection = input.textDirection ?? 'auto';
  const transformed = applyTextTransform(input.text, textTransform);
  const resolvedDirection = resolveTextDirection(transformed, textDirection, 'ltr');

  // Optical vertical trim (Figma "Cap height to baseline"):
  // - Latin / numbers / symbols: trims top to capital top (`capHeight`) and
  //   bottom to the alphabetic baseline (`descent`), eliminating dead space so
  //   Smart Guides optically center labels like "Login" or "Start" at 50.0%.
  // - RTL / Persian / Arabic: trims outer half-leading symmetrically while
  //   preserving cursive ascender/descender room so glyphs never clip.
  let topTrim = 0;
  let bottomTrim = 0;
  if (verticalTrim === 'cap') {
    if (hasRtlScript(transformed)) {
      topTrim = Math.max(0, halfLeading);
      bottomTrim = Math.max(0, halfLeading);
    } else {
      topTrim = Math.max(0, halfLeading + Math.max(0, fontMetrics.ascent - fontMetrics.capHeight));
      bottomTrim = Math.max(0, halfLeading + Math.max(0, fontMetrics.descent));
    }
  }

  const rawParagraphs = transformed.split('\n');
  const shouldWrap = input.autoSize !== 'auto-width' && input.measure !== null && input.boxSize.width > 0;
  const measureFn = input.measure;

  const tempLines: Array<{
    text: string;
    width: number;
    y: number;
    baselineY: number;
    height: number;
    paragraphIndex: number;
    direction: ResolvedTextDirection;
  }> = [];

  let cursorY = 0;
  let maxLineWidth = 0;

  for (let pIndex = 0; pIndex < rawParagraphs.length; pIndex += 1) {
    const paragraph = rawParagraphs[pIndex] ?? '';
    if (pIndex > 0 && paragraphSpacing > 0) {
      cursorY += paragraphSpacing;
    }
    const pDir = resolveTextDirection(paragraph, textDirection, resolvedDirection);
    const wrapped = shouldWrap && measureFn !== null
      ? wrapLines(paragraph, input.boxSize.width, measureFn, letterSpacing)
      : [paragraph];

    for (const lineText of wrapped) {
      const width =
        measureFn === null
          ? 0
          : letterSpacing === 0 || isComplexCursiveScript(lineText)
            ? measureFn(lineText)
            : measureTextRun(lineText, measureFn, letterSpacing);
      if (width > maxLineWidth) maxLineWidth = width;
      const lineTop = cursorY - topTrim;
      tempLines.push({
        text: lineText,
        width,
        y: lineTop,
        baselineY: lineTop + baselineInLine,
        height: lineHeightPx,
        paragraphIndex: pIndex,
        direction: pDir,
      });
      cursorY += lineHeightPx;
    }
  }

  const rawContentHeight = Math.max(lineHeightPx, cursorY);
  const minTrimmedHeight = Math.max(1, fontMetrics.capHeight);
  const contentHeight =
    verticalTrim === 'cap'
      ? Math.max(minTrimmedHeight, rawContentHeight - topTrim - bottomTrim)
      : rawContentHeight;
  const contentWidth = maxLineWidth;

  let verticalOffset = 0;
  if (input.autoSize === 'fixed') {
    const remaining = input.boxSize.height - contentHeight;
    if (verticalAlign === 'middle') {
      verticalOffset = remaining / 2;
    } else if (verticalAlign === 'bottom') {
      verticalOffset = remaining;
    }
  }

  const lines: LaidOutLine[] =
    verticalOffset === 0
      ? tempLines
      : tempLines.map((line) => ({
          ...line,
          y: line.y + verticalOffset,
          baselineY: line.baselineY + verticalOffset,
        }));

  const overflows =
    input.autoSize === 'fixed' && contentHeight > input.boxSize.height + 0.5;

  let fittedSize: Size;
  if (input.autoSize === 'fixed') {
    fittedSize = { width: input.boxSize.width, height: input.boxSize.height };
  } else if (input.autoSize === 'auto-width') {
    fittedSize = {
      width: measureFn === null ? input.boxSize.width : Math.max(1, ceil3Text(contentWidth)),
      height: ceil3Text(contentHeight),
    };
  } else {
    fittedSize = {
      width: input.boxSize.width,
      height: ceil3Text(contentHeight),
    };
  }

  return {
    lines,
    lineHeightPx,
    paragraphSpacing,
    fontMetrics,
    halfLeading,
    topTrim,
    bottomTrim,
    contentWidth,
    contentHeight,
    verticalOffset,
    overflows,
    fittedSize,
    resolvedDirection,
  };
}

/**
 * Convenience helper computing the local anchor X and visual left edge X for a
 * laid-out line inside `boxWidth`.
 */
export function lineHorizontalPlacement(
  align: 'left' | 'center' | 'right',
  boxWidth: number,
  lineWidth: number,
): { readonly anchorX: number; readonly leftX: number } {
  if (align === 'center') {
    return { anchorX: boxWidth / 2, leftX: (boxWidth - lineWidth) / 2 };
  }
  if (align === 'right') {
    return { anchorX: boxWidth, leftX: boxWidth - lineWidth };
  }
  return { anchorX: 0, leftX: 0 };
}

// ---------------------------------------------------------------------------
// 3. Rotation-Aware Text Transform & Anchor Preservation Math
// ---------------------------------------------------------------------------

function localPointToParent(
  position: Vec2,
  size: Size,
  angle: number,
  fx: number,
  fy: number,
): Vec2 {
  const cx = size.width / 2;
  const cy = size.height / 2;
  const mat = compose(
    translation(-cx, -cy),
    rotation(angle),
    translation(cx, cy),
    translation(position.x, position.y),
  );
  return applyToPoint(mat, { x: fx * size.width, y: fy * size.height });
}

function positionPinningLocalFraction(
  anchorParent: Vec2,
  nextSize: Size,
  angle: number,
  fx: number,
  fy: number,
): Vec2 {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const ncx = nextSize.width / 2;
  const ncy = nextSize.height / 2;
  const ox = fx * nextSize.width - ncx;
  const oy = fy * nextSize.height - ncy;
  return {
    x: anchorParent.x - (cos * ox - sin * oy) - ncx,
    y: anchorParent.y - (sin * ox + cos * oy) - ncy,
  };
}

/**
 * Computes the new `position` when a text box refits its dimensions (typing,
 * font size change, line height change, mode switch) so its natural alignment
 * anchor stays pinned in parent space — even when rotated!
 *
 * - `auto-width`: anchors horizontally by `textAlign` (`left` = 0, `center` = 0.5,
 *   `right` = 1) and vertically at top (`0`). Center-aligned titles stay centered
 *   and right-aligned / RTL headings expand cleanly to the left!
 * - `auto-height` / `fixed`: anchors horizontally at left (`0`) and vertically at
 *   top (`0`), so paragraphs grow smoothly downward without shifting their first line.
 */
export function computeAnchoredTextPosition(
  origin: {
    readonly position: Vec2;
    readonly size: Size;
    readonly rotation: number;
    readonly textAlign: 'left' | 'center' | 'right';
    readonly verticalAlign?: TextVerticalAlign | undefined;
    readonly autoSize: TextAutoSize;
  },
  nextSize: Size,
): Vec2 {
  if (
    Math.abs(nextSize.width - origin.size.width) <= 1e-6 &&
    Math.abs(nextSize.height - origin.size.height) <= 1e-6
  ) {
    return { x: origin.position.x, y: origin.position.y };
  }
  const fx =
    origin.autoSize === 'auto-width'
      ? origin.textAlign === 'center'
        ? 0.5
        : origin.textAlign === 'right'
          ? 1
          : 0
      : 0;
  const fy = 0;
  const anchorParent = localPointToParent(
    origin.position,
    origin.size,
    origin.rotation,
    fx,
    fy,
  );
  return positionPinningLocalFraction(anchorParent, nextSize, origin.rotation, fx, fy);
}

/**
 * Top-anchored side-edge (`e` or `w`) resize position for `auto-height` text.
 *
 * Generic box resize pins the vertical midpoint `(0, 0.5)` or `(1, 0.5)` on side
 * handles, which makes a wrapping paragraph's TOP edge jump upward whenever its
 * height grows! Pinning the top edge (`fy = 0`) keeps the first line rock-solid
 * while wrapped lines flow naturally downward — at ANY rotation angle.
 */
export function computeTextEdgeResizePosition(
  origin: {
    readonly position: Vec2;
    readonly size: Size;
    readonly rotation: number;
  },
  handle: 'e' | 'w',
  nextSize: Size,
  fromCenter: boolean,
): Vec2 {
  const fx = fromCenter ? 0.5 : handle === 'e' ? 0 : 1;
  const fy = 0;
  const anchorParent = localPointToParent(origin.position, origin.size, origin.rotation, fx, fy);
  return positionPinningLocalFraction(anchorParent, nextSize, origin.rotation, fx, fy);
}

// ---------------------------------------------------------------------------
// 4. Exact Rotated Inline Text Editor Screen Transform
// ---------------------------------------------------------------------------

export interface TextEditorScreenTransform {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly rotationRad: number;
  readonly rotationDeg: number;
  readonly cssTransform: string;
  /** World-space origin `(0, 0)` of the text box (used for caret panning). */
  readonly worldOrigin: Vec2;
}

/**
 * Computes exact CSS positioning for the inline `<textarea>` directly from the
 * node's full `worldMatrix` so editing works identically at 0° OR any rotation
 * angle (including inside rotated Groups/Frames) without jumping to a flat AABB.
 *
 * Because Canvas2D painting uses true CSS-identical symmetric half-leading,
 * `topTrimLocal` is `0` in Standard mode and equals `laid.topTrim` in `Cap`
 * trim mode — keeping Canvas2D and `<textarea>` vertically locked to the exact
 * same baseline pixel.
 */
export function computeTextEditorTransform(
  nodes: NodeMap,
  nodeId: NodeId,
  camera: Camera,
  topTrimLocal: number,
  verticalOffsetLocal = 0,
): TextEditorScreenTransform | null {
  const node = nodes[nodeId];
  if (node === undefined || node.type !== 'text') return null;
  const mat = worldMatrix(nodes, nodeId);
  const worldOrigin = applyToPoint(mat, { x: 0, y: 0 });
  const screenOrigin = worldToScreen(camera, worldOrigin);
  const rotationRad = Math.atan2(mat.b, mat.a);
  const rotationDeg = (rotationRad * 180) / Math.PI;
  const scaleX = Math.hypot(mat.a, mat.b);
  const scaleY = Math.hypot(mat.c, mat.d);
  const width = Math.max(20, node.size.width * scaleX * camera.zoom);
  const height = Math.max(12, (node.size.height + topTrimLocal) * scaleY * camera.zoom);
  const localYShiftPx = (verticalOffsetLocal - topTrimLocal) * scaleY * camera.zoom;

  const hasRotation = Math.abs(rotationDeg) > 1e-4;
  const hasShift = Math.abs(localYShiftPx) > 1e-4;
  let cssTransform = 'none';
  if (hasRotation && hasShift) {
    cssTransform = `rotate(${rotationDeg.toFixed(4)}deg) translate(0px, ${localYShiftPx.toFixed(3)}px)`;
  } else if (hasRotation) {
    cssTransform = `rotate(${rotationDeg.toFixed(4)}deg)`;
  } else if (hasShift) {
    cssTransform = `translate(0px, ${localYShiftPx.toFixed(3)}px)`;
  }

  return {
    left: screenOrigin.x,
    top: screenOrigin.y,
    width,
    height,
    rotationRad,
    rotationDeg,
    cssTransform,
    worldOrigin,
  };
}

/**
 * Computes exact stroke Y and thickness for underline / strikethrough relative
 * to the line's alphabetic baseline (`baselineY`) and `capHeight`.
 */
export function decorationStrokeMetrics(
  decoration: TextDecoration | undefined,
  fontSize: number,
  baselineY: number,
  capHeight = fontSize * 0.727,
): { readonly y: number; readonly thickness: number } | null {
  if (decoration === undefined || decoration === 'none') return null;
  const thickness = Math.max(1, fontSize * 0.068);
  if (decoration === 'underline') {
    return { y: baselineY + fontSize * 0.13, thickness };
  }
  return { y: baselineY - capHeight * 0.42, thickness };
}

// ---------------------------------------------------------------------------
// 5. Unified Post-Snap Text Transform Solver (Figma Select V vs Scale K)
// ---------------------------------------------------------------------------

export type TextTransformMode = 'select' | 'scale';

export interface TextTransformOrigin {
  readonly position: Vec2;
  readonly size: Size;
  readonly rotation: number;
  readonly fontSize: number;
  readonly letterSpacing: number;
  readonly paragraphSpacing: number;
  readonly strokeWidth: number;
  readonly autoSize: TextAutoSize;
}

export interface TextTransformInput {
  readonly mode: TextTransformMode;
  readonly handle: ResizeHandle;
  readonly origin: TextTransformOrigin;
  /** Post-snap box position and size returned by `snapResize` / `computeResize`. */
  readonly snappedPosition: Vec2;
  readonly snappedSize: Size;
  readonly fromCenter: boolean;
  readonly text: string;
  readonly lineHeight: number;
  readonly measure: TextMeasure | null;
  readonly fontMetrics?: TextFontMetrics | undefined;
  readonly textTransform?: TextTransform | undefined;
  readonly verticalAlign?: TextVerticalAlign | undefined;
  readonly verticalTrim?: TextVerticalTrim | undefined;
  readonly textDirection?: TextDirection | undefined;
}

export interface TextTransformOutput {
  readonly position: Vec2;
  readonly size: Size;
  readonly autoSize: TextAutoSize;
  readonly fontSize: number;
  readonly letterSpacing: number;
  readonly paragraphSpacing: number;
  readonly strokeWidth: number;
  /** Uniform scale factor derived strictly from post-snap geometry (`1` in `select` mode). */
  readonly scaleRatio: number;
}

/**
 * Derives a single clean uniform scale factor strictly from the final
 * post-snap box ratio so scaled typography, strokes, and radii stay 100%
 * frozen whenever Smart Guides lock the bounding box.
 */
export function computeUniformScaleRatio(
  originSize: Size,
  snappedSize: Size,
  handle: ResizeHandle,
): number {
  const sx = originSize.width > 1e-6 ? snappedSize.width / originSize.width : 1;
  const sy = originSize.height > 1e-6 ? snappedSize.height / originSize.height : 1;
  const raw =
    handle === 'n' || handle === 's'
      ? sy
      : handle === 'e' || handle === 'w'
        ? sx
        : Math.max(sx, sy);
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}

/**
 * Single authoritative post-snap solver for single-node text transforms:
 *
 * - **`select` mode (Figma `V`)**: Never mutates `fontSize`, `letterSpacing`,
 *   `paragraphSpacing`, or `strokeWidth`.
 *   - Dragging `e`/`w` on `auto-width` or `auto-height` switches to
 *     `auto-height`, wraps text at the exact snapped width, refits height, and
 *     pins the rotated top edge (`fy = 0`) so line 1 never jumps upward.
 *   - Dragging any corner (`nw`/`ne`/`se`/`sw`), vertical edge (`n`/`s`), or
 *     any handle of `fixed` text reshapes the frame directly as `fixed`,
 *     staying 100% locked to Smart Guides.
 * - **`scale` mode (Figma `K`)**: Derives `scaleRatio` strictly from the final
 *   post-snap `snappedSize / origin.size` and scales `fontSize`, `letterSpacing`,
 *   `paragraphSpacing`, and `strokeWidth` in exact lockstep with the snapped box
 *   — eliminating font sliding inside a snapped bounding box forever.
 */
export function solveTextSingleTransform(input: TextTransformInput): TextTransformOutput {
  const { mode, handle, origin, snappedPosition, snappedSize, fromCenter } = input;

  if (mode === 'scale') {
    const scaleRatio = computeUniformScaleRatio(origin.size, snappedSize, handle);
    const fontSize = Math.max(1, origin.fontSize * scaleRatio);
    const letterSpacing = origin.letterSpacing * scaleRatio;
    const paragraphSpacing = Math.max(0, origin.paragraphSpacing * scaleRatio);
    const strokeWidth = Math.max(0, origin.strokeWidth * scaleRatio);
    return {
      position: { x: snappedPosition.x, y: snappedPosition.y },
      size: { width: snappedSize.width, height: snappedSize.height },
      autoSize: origin.autoSize,
      fontSize,
      letterSpacing,
      paragraphSpacing,
      strokeWidth,
      scaleRatio,
    };
  }

  // `select` mode (Figma V): pure frame reshape, typography stays untouched.
  const isSideEdge = handle === 'e' || handle === 'w';
  if (isSideEdge && origin.autoSize !== 'fixed') {
    const laid = layoutText({
      text: input.text,
      fontSize: origin.fontSize,
      lineHeight: input.lineHeight,
      autoSize: 'auto-height',
      boxSize: { width: snappedSize.width, height: origin.size.height },
      measure: input.measure,
      fontMetrics: input.fontMetrics,
      letterSpacing: origin.letterSpacing,
      paragraphSpacing: origin.paragraphSpacing,
      textTransform: input.textTransform,
      verticalAlign: input.verticalAlign,
      verticalTrim: input.verticalTrim,
      textDirection: input.textDirection,
    });
    const nextSize: Size = {
      width: snappedSize.width,
      height: laid.fittedSize.height,
    };
    const nextPos = computeTextEdgeResizePosition(origin, handle, nextSize, fromCenter);
    return {
      position: nextPos,
      size: nextSize,
      autoSize: 'auto-height',
      fontSize: origin.fontSize,
      letterSpacing: origin.letterSpacing,
      paragraphSpacing: origin.paragraphSpacing,
      strokeWidth: origin.strokeWidth,
      scaleRatio: 1,
    };
  }

  return {
    position: { x: snappedPosition.x, y: snappedPosition.y },
    size: { width: snappedSize.width, height: snappedSize.height },
    autoSize: 'fixed',
    fontSize: origin.fontSize,
    letterSpacing: origin.letterSpacing,
    paragraphSpacing: origin.paragraphSpacing,
    strokeWidth: origin.strokeWidth,
    scaleRatio: 1,
  };
}


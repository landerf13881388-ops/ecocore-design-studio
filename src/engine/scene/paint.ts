import type { Vec2 } from '../math/vec2';
import type {
  Gradient,
  GradientPaint,
  GradientStop,
  LineCapStyle,
  LinearGradient,
  Paint,
  RadialGradient,
  SceneNode,
  Size,
  SolidPaint,
  Stroke,
} from './node';

/**
 * Paint editing: the pure helpers behind the inspector's Fill and Stroke
 * sections.
 *
 * The renderer paints one solid fill and one stroke per node (`solidFill` and
 * `strokes[0]`), so the inspector edits exactly those — the *primary* paints —
 * instead of pretending a stack exists. When the real paint stack lands
 * (gradients, images, blend modes), only this module grows a stack API.
 */

/** Fill a fresh shape gets from the inspector's Add fill button. */
export const DEFAULT_FILL: SolidPaint = { type: 'solid', color: '#D9D9D9', opacity: 1 };
/**
 * Stroke the Add stroke button writes. Inside by default — like Figma and
 * every other design tool — so thickening a stroke eats the shape's edge
 * rather than swallowing the pixels around it.
 */
export const DEFAULT_STROKE: Stroke = { color: '#1A1A1A', width: 1, align: 'inside' };

/** Stroke alignments, in the order the inspector shows them. */
export const STROKE_ALIGNS: readonly Stroke['align'][] = ['inside', 'center', 'outside'];

/** Human label for a stroke alignment. */
export function strokeAlignLabel(align: Stroke['align']): string {
  return align === 'inside' ? 'Inside' : align === 'outside' ? 'Outside' : 'Center';
}

/** Line cap styles, in the order the inspector shows them. */
export const LINE_CAPS: readonly LineCapStyle[] = ['round', 'butt', 'projecting'];

/** Human label for a line cap style. */
export function lineCapLabel(cap: LineCapStyle): string {
  return cap === 'round' ? 'Round' : cap === 'projecting' ? 'Projecting' : 'Butt';
}

/**
 * The `CanvasRenderingContext2D.lineCap` value for a line cap style. A line
 * node without an explicit style renders `butt` — every line saved by older
 * builds keeps its flat ends.
 */
export function lineCapToCanvas(cap: LineCapStyle | undefined): CanvasLineCap {
  if (cap === 'round') return 'round';
  if (cap === 'projecting') return 'square';
  return 'butt';
}

/** The SVG `stroke-linecap` value for a line cap style. */
export function lineCapToSvg(cap: LineCapStyle | undefined): 'round' | 'square' | 'butt' {
  if (cap === 'round') return 'round';
  if (cap === 'projecting') return 'square';
  return 'butt';
}
/** Smallest stroke the inspector accepts; 0 removes the stroke instead. */
export const MIN_STROKE_WIDTH = 0.1;
/** Largest stroke the inspector accepts, world units. */
export const MAX_STROKE_WIDTH = 200;

/** The solid paint the renderer draws, or `null` when there is none. */
export function primaryFill(fills: readonly Paint[]): Paint | null {
  return fills.length > 0 ? fills[0]! : null;
}

/**
 * The fills list with its primary paint replaced — `null` clears it. Only the
 * first paint paints, so any later entries are dropped rather than left
 * behind as invisible leftovers.
 */
export function withPrimaryFill(
  fills: readonly Paint[],
  paint: Paint | null,
): readonly Paint[] {
  return paint === null ? [] : [paint];
}

/** The stroke the renderer draws, or `null` when there is none. */
export function primaryStroke(strokes: readonly Stroke[]): Stroke | null {
  const stroke = strokes[0];
  return stroke === undefined
    ? null
    : { color: stroke.color, width: stroke.width, align: stroke.align };
}

/**
 * A line's box *is* its ink — `length × stroke width` — so re-thickening the
 * stroke has to re-thicken the frame with it. Returns the new box height and
 * the `y` shift that keeps the segment's centreline exactly where it was, so
 * a line never drifts when its width changes.
 */
export function lineBoxForStroke(
  size: Size,
  previousWidth: number,
  nextWidth: number,
): { readonly height: number; readonly dy: number } {
  return { height: nextWidth, dy: (previousWidth - nextWidth) / 2 };
}

/**
 * The fill of *any* paintable node, whatever field stores it. Text keeps its
 * glyph paint in `color` (the renderer paints glyphs with it — there is no
 * shape to fill), but the user's mental model is one thing: the colour of what
 * they see, called Fill. This is the single place that knows the difference,
 * so the inspector shows one consistent section for every node type.
 */
export function nodeFill(node: SceneNode): Paint | null {
  if (node.type === 'text') {
    return { type: 'solid', color: node.color, opacity: 1 };
  }
  return primaryFill(node.fills);
}

/**
 * The patch that sets a node's fill — `null` clears it. Text always has ink,
 * so clearing it is a no-op (the panel hides the remove button there rather
 * than offering a button that does nothing). Text has no shape to fill, so a
 * gradient never reaches it from the UI; if one ever does, its first stop is
 * the honest glyph colour rather than a silent blank.
 */
export function nodeFillPatch(node: SceneNode, paint: Paint | null): NodePatchFields {
  if (node.type === 'text') {
    if (paint === null) return {};
    return { color: paint.type === 'gradient' ? firstStopColor(paint) : paint.color };
  }
  return { fills: withPrimaryFill(node.fills, paint) };
}

/** The first stop's hex — the gradient's fallback solid colour. */
export function firstStopColor(paint: GradientPaint): string {
  const sorted = sortedGradientStops(paint.stops);
  const last = sorted[sorted.length - 1];
  return sorted[0]?.color ?? last?.color ?? '#000000';
}

/** The handful of fields a fill edit touches; kept structural for typing. */
export interface NodePatchFields {
  readonly color?: string;
  readonly fills?: readonly Paint[];
}
/** The strokes list with its primary stroke replaced — `null` clears it. */
export function withPrimaryStroke(
  strokes: readonly Stroke[],
  stroke: Stroke | null,
): readonly Stroke[] {
  return stroke === null ? [] : [stroke];
}

/** Clamps a stroke width into the inspector's accepted range, NaN-safe. */
export function clampStrokeWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_STROKE.width;
  return Math.min(MAX_STROKE_WIDTH, Math.max(MIN_STROKE_WIDTH, width));
}

export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  /** 0..1, `1` when the hex carried no alpha pair. */
  readonly a: number;
}

/**
 * Parses `#rgb`, `#rrggbb` and `#rrggbbaa` (with or without the hash) into
 * components. Anything else — including the empty string while someone is
 * still typing — is `null`, never a guess.
 */
export function hexToRgb(hex: string): Rgb | null {
  const raw = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]+$/.test(raw)) return null;
  if (raw.length === 3) {
    return {
      r: parseInt(raw[0]! + raw[0]!, 16),
      g: parseInt(raw[1]! + raw[1]!, 16),
      b: parseInt(raw[2]! + raw[2]!, 16),
      a: 1,
    };
  }
  if (raw.length !== 6 && raw.length !== 8) return null;
  return {
    r: parseInt(raw.slice(0, 2), 16),
    g: parseInt(raw.slice(2, 4), 16),
    b: parseInt(raw.slice(4, 6), 16),
    a: raw.length === 8 ? parseInt(raw.slice(6, 8), 16) / 255 : 1,
  };
}

/**
 * Canonical `#RRGGBB` (or `#RRGGBBAA` when the input carried alpha), or
 * `null` when the text is not a colour yet. Lets a half-typed value sit in
 * the input without ever reaching the document.
 */
export function normalizeHex(hex: string): string | null {
  const rgb = hexToRgb(hex);
  if (rgb === null) return null;
  const pair = (value: number): string => value.toString(16).padStart(2, '0').toUpperCase();
  const base = `#${pair(rgb.r)}${pair(rgb.g)}${pair(rgb.b)}`;
  return rgb.a < 1 ? `${base}${pair(Math.round(rgb.a * 255))}` : base;
}

/** `#RRGGBB` for the native colour input, which only speaks six digits. */
export function hexForPicker(hex: string): string {
  return normalizeHex(hex)?.slice(0, 7) ?? '#000000';
}

/**
 * CSS colour of a paint, its own opacity folded into the alpha channel — so a
 * swatch or a canvas preview shows the true colour while the panel keeps the
 * two values separate.
 */
export function paintCss(paint: { color: string; opacity?: number }): string {
  const rgb = hexToRgb(paint.color);
  if (rgb === null) return paint.color;
  const alpha = (paint.opacity ?? 1) * rgb.a;
  const round = (value: number): number => Math.round(value);
  return alpha >= 1
    ? `rgb(${round(rgb.r)}, ${round(rgb.g)}, ${round(rgb.b)})`
    : `rgba(${round(rgb.r)}, ${round(rgb.g)}, ${round(rgb.b)}, ${Math.round(alpha * 1000) / 1000})`;
}

/** CSS colour of a stroke, which carries no opacity of its own. */
export function strokeCss(stroke: Stroke): string {
  return paintCss({ color: stroke.color, opacity: 1 });
}

// ─────────────────────────────────────────────────────────────────────────────
// Gradient paints
// ─────────────────────────────────────────────────────────────────────────────

/** Default linear gradient: left edge → right edge of the box. */
export const DEFAULT_LINEAR_GRADIENT: LinearGradient = {
  type: 'linear',
  start: { x: 0, y: 0.5 },
  end: { x: 1, y: 0.5 },
};

/** Default radial gradient: centred, reaching exactly to the corners. */
export const DEFAULT_RADIAL_GRADIENT: RadialGradient = {
  type: 'radial',
  center: { x: 0.5, y: 0.5 },
  radius: 0.5,
};

/** Gradient the Add-gradient action creates: solid → same solid at 0 alpha. */
export function defaultGradientPaint(color: string, opacity = 1): GradientPaint {
  return {
    type: 'gradient',
    opacity,
    gradient: DEFAULT_LINEAR_GRADIENT,
    stops: [
      { position: 0, color, alpha: 1 },
      { position: 1, color, alpha: 0 },
    ],
  };
}

/**
 * Converts a solid fill into an equivalent gradient: both stops carry the
 * solid colour, so the conversion never changes a single rendered pixel and
 * the user edits from there.
 */
export function gradientFromSolid(paint: SolidPaint): GradientPaint {
  return {
    type: 'gradient',
    opacity: paint.opacity,
    gradient: DEFAULT_LINEAR_GRADIENT,
    stops: [
      { position: 0, color: paint.color, alpha: 1 },
      { position: 1, color: paint.color, alpha: 1 },
    ],
  };
}

/**
 * The solid paint a gradient collapses to: its first stop's colour. The
 * overall paint opacity carries over; the first stop's own alpha folds into
 * it so the visible strength survives the conversion.
 */
export function solidFromPaint(paint: Paint): SolidPaint {
  if (paint.type === 'solid') return { ...paint };
  const sorted = sortedGradientStops(paint.stops);
  const first = sorted[0];
  return {
    type: 'solid',
    color: first?.color ?? '#000000',
    opacity: Math.max(0, Math.min(1, paint.opacity * (first?.alpha ?? 1))),
  };
}

/** Stops sorted by position (ties keep their given order, stable sort). */
export function sortedGradientStops(stops: readonly GradientStop[]): readonly GradientStop[] {
  return [...stops].sort((left, right) => left.position - right.position);
}

/** The canvas/CSS `rgba()` colour of one stop. */
export function stopCss(stop: GradientStop): string {
  const rgb = hexToRgb(stop.color);
  if (rgb === null) return `rgba(0, 0, 0, ${stop.alpha})`;
  const alpha = Math.max(0, Math.min(1, stop.alpha));
  const round = (value: number): number => Math.round(value);
  return `rgba(${round(rgb.r)}, ${round(rgb.g)}, ${round(rgb.b)}, ${Math.round(alpha * 1000) / 1000})`;
}

/**
 * CSS `linear-gradient()` for swatches and the editor strip — a horizontal
 * projection of the gradient's stops. Only a preview: the canvas renders the
 * real geometry.
 */
export function gradientPreviewCss(stops: readonly GradientStop[]): string {
  const sorted = sortedGradientStops(stops);
  if (sorted.length === 0) return 'transparent';
  const parts = sorted.map(
    (stop) => `${stopCss(stop)} ${Math.round(stop.position * 1000) / 10}%`,
  );
  return `linear-gradient(90deg, ${parts.join(', ')})`;
}

/** CSS background for the inspector's fill swatch of any paint. */
export function paintSwatchCss(paint: Paint): string {
  return paint.type === 'gradient' ? gradientPreviewCss(paint.stops) : paintCss(paint);
}

/**
 * The visual angle of a linear gradient in degrees, in screen space (y down):
 * `0°` points right, `90°` points down. The box fractions are projected
 * through the node's real width/height so a 45° reading means a 45° line on
 * screen for any box shape.
 */
export function linearAngleDeg(
  gradient: LinearGradient,
  size: Size,
): number {
  const dx = (gradient.end.x - gradient.start.x) * size.width;
  const dy = (gradient.end.y - gradient.start.y) * size.height;
  if (dx === 0 && dy === 0) return 0;
  const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  return deg < 0 ? deg + 360 : deg;
}

/**
 * Endpoints of a linear gradient from a visual angle. The gradient line runs
 * through the box centre, long enough to span the whole box at that angle
 * (half-extent `t = (|w·cos| + |h·sin|) / 2`), so rotating never shortens the
 * visible gradient. Degenerate boxes fall back to the default horizontal.
 */
export function linearEndpointsFromAngleDeg(
  angleDeg: number,
  size: Size,
): { readonly start: Vec2; readonly end: Vec2 } {
  const { width, height } = size;
  if (!(width > 0) || !(height > 0) || !Number.isFinite(angleDeg)) {
    return { start: { ...DEFAULT_LINEAR_GRADIENT.start }, end: { ...DEFAULT_LINEAR_GRADIENT.end } };
  }
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const t = (Math.abs(width * cos) + Math.abs(height * sin)) / 2;
  const cx = width / 2;
  const cy = height / 2;
  return {
    start: { x: (cx - cos * t) / width, y: (cy - sin * t) / height },
    end: { x: (cx + cos * t) / width, y: (cy + sin * t) / height },
  };
}

/**
 * The gradient's colour at one position: a straight sRGB interpolation
 * between the neighbouring stops (or the end stops' colours beyond them).
 * Used when the user clicks the strip to add a stop at that spot.
 */
export function sampleGradientColor(
  stops: readonly GradientStop[],
  position: number,
): { readonly color: string; readonly alpha: number } {
  const sorted = sortedGradientStops(stops);
  if (sorted.length === 0) return { color: '#000000', alpha: 1 };
  const clamped = Math.max(0, Math.min(1, position));
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  if (clamped <= first.position) return { color: first.color, alpha: first.alpha };
  if (clamped >= last.position) return { color: last.color, alpha: last.alpha };
  for (let index = 0; index < sorted.length - 1; index += 1) {
    const left = sorted[index]!;
    const right = sorted[index + 1]!;
    if (clamped >= left.position && clamped <= right.position) {
      const span = right.position - left.position;
      const t = span <= 0 ? 0 : (clamped - left.position) / span;
      const leftRgb = hexToRgb(left.color);
      const rightRgb = hexToRgb(right.color);
      if (leftRgb === null || rightRgb === null) {
        return { color: t < 0.5 ? left.color : right.color, alpha: left.alpha + (right.alpha - left.alpha) * t };
      }
      const mix = (a: number, b: number): number => Math.round(a + (b - a) * t);
      const pair = (value: number): string => value.toString(16).padStart(2, '0').toUpperCase();
      return {
        color: `#${pair(mix(leftRgb.r, rightRgb.r))}${pair(mix(leftRgb.g, rightRgb.g))}${pair(mix(leftRgb.b, rightRgb.b))}`,
        alpha: left.alpha + (right.alpha - left.alpha) * t,
      };
    }
  }
  return { color: last.color, alpha: last.alpha };
}

// ─────────────────────────────────────────────────────────────────────────────
// Paint validation (store patches)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Validates one paint arriving through a store patch, throwing the store's
 * own error style (TypeError/RangeError) so a malformed gradient can never
 * reach the renderer. This is the single authority both `sanitizePatch` and
 * the persistence validator lean on for the range rules.
 */
export function assertValidPaint(value: unknown, field: string): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${field} must be a paint object`);
  }
  const paint = value as Record<string, unknown>;
  if (paint.type === 'solid') {
    if (typeof paint.color !== 'string' || paint.color.trim().length === 0) {
      throw new TypeError(`${field}.color must be a non-empty string`);
    }
    if (typeof paint.opacity !== 'number' || !Number.isFinite(paint.opacity)) {
      throw new TypeError(`${field}.opacity must be a finite number`);
    }
    if (paint.opacity < 0 || paint.opacity > 1) {
      throw new RangeError(`${field}.opacity must be between 0 and 1`);
    }
    return;
  }
  if (paint.type !== 'gradient') {
    throw new TypeError(`${field}.type has an unsupported value`);
  }
  if (typeof paint.opacity !== 'number' || !Number.isFinite(paint.opacity)) {
    throw new TypeError(`${field}.opacity must be a finite number`);
  }
  if (paint.opacity < 0 || paint.opacity > 1) {
    throw new RangeError(`${field}.opacity must be between 0 and 1`);
  }
  const gradient = paint.gradient as Record<string, unknown> | undefined;
  if (typeof gradient !== 'object' || gradient === null) {
    throw new TypeError(`${field}.gradient must be an object`);
  }
  if (gradient.type === 'linear') {
    for (const key of ['start', 'end'] as const) {
      const point = gradient[key] as Record<string, unknown> | undefined;
      if (typeof point !== 'object' || point === null) {
        throw new TypeError(`${field}.gradient.${key} must be a point`);
      }
      if (typeof point.x !== 'number' || !Number.isFinite(point.x)) {
        throw new TypeError(`${field}.gradient.${key}.x must be a finite number`);
      }
      if (typeof point.y !== 'number' || !Number.isFinite(point.y)) {
        throw new TypeError(`${field}.gradient.${key}.y must be a finite number`);
      }
    }
  } else if (gradient.type === 'radial') {
    const center = gradient.center as Record<string, unknown> | undefined;
    if (typeof center !== 'object' || center === null) {
      throw new TypeError(`${field}.gradient.center must be a point`);
    }
    if (typeof center.x !== 'number' || !Number.isFinite(center.x)) {
      throw new TypeError(`${field}.gradient.center.x must be a finite number`);
    }
    if (typeof center.y !== 'number' || !Number.isFinite(center.y)) {
      throw new TypeError(`${field}.gradient.center.y must be a finite number`);
    }
    if (typeof gradient.radius !== 'number' || !Number.isFinite(gradient.radius)) {
      throw new TypeError(`${field}.gradient.radius must be a finite number`);
    }
    if (gradient.radius <= 0) {
      throw new RangeError(`${field}.gradient.radius must be greater than zero`);
    }
  } else {
    throw new TypeError(`${field}.gradient.type has an unsupported value`);
  }
  if (!Array.isArray(paint.stops) || paint.stops.length < 1) {
    throw new TypeError(`${field}.stops must contain at least one stop`);
  }
  (paint.stops as unknown[]).forEach((stop, index) => {
    if (typeof stop !== 'object' || stop === null) {
      throw new TypeError(`${field}.stops[${index}] must be an object`);
    }
    const record = stop as Record<string, unknown>;
    if (typeof record.position !== 'number' || !Number.isFinite(record.position)) {
      throw new TypeError(`${field}.stops[${index}].position must be a finite number`);
    }
    if (record.position < 0 || record.position > 1) {
      throw new RangeError(`${field}.stops[${index}].position must be between 0 and 1`);
    }
    if (typeof record.color !== 'string' || record.color.trim().length === 0) {
      throw new TypeError(`${field}.stops[${index}].color must be a non-empty string`);
    }
    if (typeof record.alpha !== 'number' || !Number.isFinite(record.alpha)) {
      throw new TypeError(`${field}.stops[${index}].alpha must be a finite number`);
    }
    if (record.alpha < 0 || record.alpha > 1) {
      throw new RangeError(`${field}.stops[${index}].alpha must be between 0 and 1`);
    }
  });
}

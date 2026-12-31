import type { Vec2 } from '../math/vec2';
import type { ComponentId, NodeId, VariableId } from './ids';
import type { VariableBindingKey } from '../document/variables';
// Type-only: ShapeKind is a plain string-literal union, so this adds no
// runtime edge to the shapes module (which reads node types from here).
import type { ShapeKind } from './shapes';
import type { PrototypeInteraction } from '../prototype/prototype';
import type { MotionTimeline } from '../prototype/motion';

/** Overflow scrolling behavior inside Prototype Present mode (v55.1). */
export type PrototypeOverflowScroll = 'none' | 'vertical' | 'horizontal' | 'both';
export type PrototypeScrollBehavior = 'scroll' | 'fixed' | 'sticky';


export type NodeType = 'frame' | 'group' | 'rect' | 'ellipse' | 'text' | 'image' | 'line' | 'path';

/** Node types that may own children. */
export const CONTAINER_TYPES: ReadonlySet<NodeType> = new Set<NodeType>(['frame', 'group']);

/**
 * Auto Layout flow direction on a `FrameNode`.
 * - `'none'` (or `undefined`): manual positioning with optional responsive `constraints`.
 * - `'horizontal'`: single-row Flexbox flow (`flex-direction: row`).
 * - `'vertical'`: single-column Flexbox flow (`flex-direction: column`).
 * - `'wrap'`: multi-line horizontal Flexbox wrap (`flex-direction: row; flex-wrap: wrap`).
 * - `'grid'`: 2D CSS Grid container with explicit column tracks and per-child col/row spans.
 */
export type LayoutMode = 'none' | 'horizontal' | 'vertical' | 'wrap' | 'grid';

/** Distribution of in-flow children along a frame's primary Auto Layout axis. */
export type LayoutPrimaryAlign =
  | 'start'
  | 'center'
  | 'end'
  | 'space-between'
  | 'space-around'
  | 'space-evenly';

/** Alignment of in-flow children along a frame's counter (cross) Auto Layout axis. */
export type LayoutCounterAlign = 'start' | 'center' | 'end' | 'stretch';

/** Distribution of wrapped lines along the counter axis in `wrap` Auto Layout frames (Figma/Elementor `align-content`). */
export type LayoutAlignContent =
  | 'start'
  | 'center'
  | 'end'
  | 'space-between'
  | 'space-around'
  | 'space-evenly';

/** Per-child cross-axis alignment override inside an Auto Layout parent (Elementor `align-self`). */
export type LayoutAlignSelf = 'auto' | LayoutCounterAlign;

/**
 * Axis sizing behavior for a frame or a child inside an Auto Layout frame:
 * - `'fixed'`: explicit width/height in document units.
 * - `'hug'`: shrinks/expands to wrap its children or text content.
 * - `'fill'`: stretches to fill available space inside its Auto Layout parent.
 * - `'percent'`: occupies a percentage (`layoutWidthPercent` / `layoutHeightPercent`, 1–100) of the Auto Layout parent's inner box.
 */
export type LayoutSizing = 'fixed' | 'hug' | 'fill' | 'percent';

/**
 * Whether a child of an Auto Layout frame participates in flex flow (`'auto'`)
 * or floats above/behind the flow at its explicit coordinates (`'absolute'`).
 */
export type LayoutPositioning = 'auto' | 'absolute';

/** Inner frame padding in CSS order: `[top, right, bottom, left]`. */
export type LayoutPadding = readonly [number, number, number, number];

/** Horizontal responsive constraint relative to an ordinary frame parent. */
export type ConstraintHorizontal = 'left' | 'right' | 'left-right' | 'center' | 'scale';

/** Vertical responsive constraint relative to an ordinary frame parent. */
export type ConstraintVertical = 'top' | 'bottom' | 'top-bottom' | 'center' | 'scale';

/** Responsive resize constraints for a child inside a non-Auto-Layout frame (or an absolute child). */
export interface NodeConstraints {
  readonly horizontal: ConstraintHorizontal;
  readonly vertical: ConstraintVertical;
}

export interface SolidPaint {
  readonly type: 'solid';
  readonly color: string;
  readonly opacity: number;
}

/** One colour anchor of a gradient, 0..1 along the gradient line. */
export interface GradientStop {
  /** Position along the gradient line, clamped to 0..1. */
  readonly position: number;
  /** Stop colour as hex `#RRGGBB` (alpha lives in its own field). */
  readonly color: string;
  /** Stop alpha 0..1, kept separate so the picker stays a plain hex field. */
  readonly alpha: number;
}

/**
 * Gradient geometry lives in the node's own box, expressed as fractions of
 * `size` (0..1 = the box edges; values beyond reach outside it). Fraction
 * space means the gradient scales with the shape on resize and rotates with
 * the node automatically — the same model Figma uses.
 */
export interface LinearGradient {
  readonly type: 'linear';
  /** Gradient-line start, as a fraction of the box (x of width, y of height). */
  readonly start: Vec2;
  /** Gradient-line end, same fraction space. */
  readonly end: Vec2;
}

/**
 * A radial gradient radiates from `center` out to `radius`, stored as a
 * fraction of the box *diagonal*: `0.5` reaches exactly from the centre to
 * the corners, which makes the default cover the shape edge-to-edge.
 */
export interface RadialGradient {
  readonly type: 'radial';
  /** Centre as a fraction of the box. */
  readonly center: Vec2;
  /** Radius as a fraction of the box diagonal (`0.5` = corner distance). */
  readonly radius: number;
}

export type Gradient = LinearGradient | RadialGradient;

export interface GradientPaint {
  readonly type: 'gradient';
  /** Overall paint opacity 0..1, on top of the per-stop alphas. */
  readonly opacity: number;
  readonly gradient: Gradient;
  /** Colour anchors; rendered sorted by position. */
  readonly stops: readonly GradientStop[];
}

export type Paint = SolidPaint | GradientPaint;

export interface Stroke {
  readonly color: string;
  readonly width: number;
  readonly align: 'center' | 'inside' | 'outside';
}

/**
 * Per-corner radii in CSS order: `[topLeft, topRight, bottomRight, bottomLeft]`.
 * `undefined` keeps the uniform `cornerRadius` authoritative; a present array
 * wins per corner (independent-corners mode).
 */
export type CornerRadii = readonly [number, number, number, number];

/** A drop shadow cast by the node's own ink. Offsets and blur are in
 * document units; the colour's strength is `opacity` so the picker can stay
 * a plain hex field. `visible: false` keeps the effect configured but off. */
export interface DropShadowEffect {
  readonly color: string;
  readonly opacity: number;
  readonly x: number;
  readonly y: number;
  readonly blur: number;
  readonly visible: boolean;
}

/** A Gaussian blur applied to everything the node paints. */
export interface LayerBlurEffect {
  readonly radius: number;
  readonly visible: boolean;
}

/**
 * A frosted-glass blur: everything painted BENEATH the node shows through
 * the node's own shape, Gaussian-blurred, while the node's ink (usually a
 * translucent fill) sits on top. The node's own ink is never blurred — that
 * is `layerBlur`'s job.
 */
export interface BackgroundBlurEffect {
  /** Gaussian radius of the backdrop blur, in document units. */
  readonly radius: number;
  /**
   * Brightness of the blurred backdrop, 0–200 (%). Absent means 100 — the
   * backdrop keeps its own brightness. Optional so v39.2 documents (which
   * predate the control) keep loading untouched.
   */
  readonly brightness?: number | undefined;
  /**
   * Strength of the frosted pane, 0–100 (%): how much of the blurred
   * backdrop replaces the sharp one inside the shape. Absent means 100 —
   * the fully frosted pane. Optional so v39.2 documents keep loading
   * untouched.
   */
  readonly opacity?: number | undefined;
  /**
   * Colour saturation of the blurred backdrop, 0–200 (%). Absent means 100 —
   * the backdrop keeps its own saturation. Optional so pre-v39.4 documents
   * keep loading untouched.
   */
  readonly saturation?: number | undefined;
  readonly visible: boolean;
}

/** Values a pre-v39.3 glass effect behaves as when the fields are absent. */
export const BACKGROUND_BLUR_FIELD_DEFAULTS = {
  brightness: 100,
  opacity: 100,
  saturation: 100,
} as const;

/**
 * Effects applied to a node's own painted ink. Absent means no effects.
 * Effects never change layout bounds, hit-testing or alignment — only how
 * the ink renders (and how far beyond the bounds the renderer must paint).
 */
export interface NodeEffects {
  readonly dropShadow?: DropShadowEffect | undefined;
  readonly layerBlur?: LayerBlurEffect | undefined;
  readonly backgroundBlur?: BackgroundBlurEffect | undefined;
}

/** True when the effect object carries at least one active (visible) effect. */
export function hasActiveEffects(effects: NodeEffects | undefined | null): boolean {
  if (effects === undefined || effects === null) return false;
  return (
    (effects.dropShadow?.visible === true && effects.dropShadow.blur >= 0) ||
    (effects.layerBlur?.visible === true && effects.layerBlur.radius > 0) ||
    (effects.backgroundBlur?.visible === true && effects.backgroundBlur.radius > 0)
  );
}

/**
 * How far beyond a node's painted ink its effects can reach, in document
 * units. Culling and off-screen pruning must pad visible-rect tests by this
 * margin or shadowed/blurred nodes pop at viewport edges.
 */
export function effectsPaintMargin(effects: NodeEffects | undefined | null): number {
  if (effects === undefined || effects === null) return 0;
  let margin = 0;
  const shadow = effects.dropShadow;
  if (shadow !== undefined && shadow.visible) {
    // Even a zero-blur shadow shifts ink by its offset.
    margin = Math.max(margin, shadow.blur + Math.max(Math.abs(shadow.x), Math.abs(shadow.y)));
  }
  const blur = effects.layerBlur;
  if (blur !== undefined && blur.visible && blur.radius > 0) {
    // A Gaussian at radius r visibly spreads roughly 3r (the 3σ rule).
    margin = Math.max(margin, blur.radius * 3);
  }
  // Background blur pulls backdrop ink from up to ~3σ OUTSIDE the shape into
  // it, so neighbours just past the viewport edge must keep painting or the
  // glass shows a hard seam where culled content stopped.
  const background = effects.backgroundBlur;
  if (background !== undefined && background.visible && background.radius > 0) {
    margin = Math.max(margin, background.radius * 3);
  }
  return margin;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

/** Fields shared by every node in the scene graph. */
export interface NodeBase {
  readonly id: NodeId;
  readonly type: NodeType;
  readonly name: string;

  /** Parent id, or `null` for the document root. */
  readonly parent: NodeId | null;

  /**
   * Ordered child ids. Empty for leaf nodes. Kept on every node (rather than
   * only on containers) so traversal, reparenting and reordering share one code
   * path; `CONTAINER_TYPES` decides what may legally hold children.
   */
  readonly children: readonly NodeId[];

  readonly visible: boolean;
  readonly locked: boolean;

  /** Top-left corner in the parent's local coordinate space. */
  readonly position: Vec2;
  /** Untransformed size in parent-space units. */
  readonly size: Size;
  /** Rotation in radians about the node's own centre. */
  readonly rotation: number;

  readonly opacity: number;
  readonly fills: readonly Paint[];
  readonly strokes: readonly Stroke[];
  readonly cornerRadius: number;
  /**
   * Independent per-corner overrides (CSS order tl, tr, br, bl). Absent means
   * every corner follows `cornerRadius`; present values win per corner and are
   * clamped to half the box like `cornerRadius` itself.
   */
  readonly cornerRadii?: CornerRadii | undefined;

  /** Horizontal sizing mode (`fixed` | `hug` | `fill` | `percent`). Absent defaults to `fixed` (or synced with `autoSize` on text). */
  readonly layoutSizingHorizontal?: LayoutSizing | undefined;
  /** Vertical sizing mode (`fixed` | `hug` | `fill` | `percent`). Absent defaults to `fixed` (or synced with `autoSize` on text). */
  readonly layoutSizingVertical?: LayoutSizing | undefined;
  /** Percentage of parent inner width (1–100) when `layoutSizingHorizontal === 'percent'`. */
  readonly layoutWidthPercent?: number | undefined;
  /** Percentage of parent inner height (1–100) when `layoutSizingVertical === 'percent'`. */
  readonly layoutHeightPercent?: number | undefined;
  /** Number of grid columns spanned when inside a `'grid'` Auto Layout parent (default `1`). */
  readonly gridColumnSpan?: number | undefined;
  /** Number of grid rows spanned when inside a `'grid'` Auto Layout parent (default `1`). */
  readonly gridRowSpan?: number | undefined;
  /** Participation in an Auto Layout parent (`auto` in-flow vs `absolute` floating). */
  readonly layoutPositioning?: LayoutPositioning | undefined;
  /** Per-child cross-axis alignment override inside an Auto Layout parent (Elementor `align-self`). */
  readonly layoutAlignSelf?: LayoutAlignSelf | undefined;
  /** Proportional fill weight along the parent's primary axis when sizing is `'fill'` (Elementor/CSS `flex-grow`, default `1`). */
  readonly layoutGrow?: number | undefined;
  /** Optional minimum/maximum width and height constraints for responsive/Auto Layout sizing. */
  readonly minWidth?: number | undefined;
  readonly maxWidth?: number | undefined;
  readonly minHeight?: number | undefined;
  readonly maxHeight?: number | undefined;
  /** Unstretched base dimensions preserved while an axis is set to `'fill'` or `'percent'`. */
  readonly layoutBaseSize?: Partial<Size> | undefined;
  /** Responsive resize constraints when inside a non-Auto-Layout frame or when `layoutPositioning === 'absolute'`. */
  readonly constraints?: NodeConstraints | undefined;

  /** Persistent variable/token bindings for supported visual properties. */
  readonly variableBindings?: Readonly<Partial<Record<VariableBindingKey, VariableId>>>;

  /** Drop shadow / layer blur applied to this node's own ink. */
  readonly effects?: NodeEffects | undefined;

  /** Set only on the root clone of a component instance. */
  readonly instanceOf?: ComponentId;
  /** Shared id for every node cloned into one instance. */
  readonly instanceId?: string;
  /** Source node represented by this cloned node. */
  readonly instanceSourceId?: NodeId;
  /** Properties intentionally changed on this instance node. */
  readonly instanceOverrideKeys?: readonly string[];
  /** Source topology revision last accepted by the root instance. */
  readonly instanceStructureVersion?: number;
  /** True when the instance topology was changed locally. Root only. */
  readonly instanceStructuralOverride?: boolean;
  /** Interactive Prototype triggers & actions authored on this node (v55). */
  readonly interactions?: readonly PrototypeInteraction[] | undefined;
  /** Pin this layer to the viewport when its enclosing artboard scrolls in Present mode (v55.1). */
  readonly prototypeFixed?: boolean | undefined;
  /** Scroll pinning mode inside a scrollable frame/artboard (`scroll` | `fixed` | `sticky`) (v66.0-P2). */
  readonly scrollBehavior?: PrototypeScrollBehavior | undefined;
  /** Top offset in px when `scrollBehavior === 'sticky'` (default `0`) (v66.0-P2). */
  readonly stickyOffset?: number | undefined;
  /** In-Place Keyframe Motion Timeline authored directly on this node/group/frame (v57.0). */
  readonly motion?: MotionTimeline | undefined;
}

export interface FrameNode extends NodeBase {
  readonly type: 'frame';
  /** Whether this frame is a document artboard rather than an ordinary frame. */
  readonly isArtboard: boolean;
  /** Whether children are clipped to the frame bounds. */
  readonly clipsContent: boolean;
  /** Auto Layout flow direction (`none` | `horizontal` | `vertical` | `wrap` | `grid`). */
  readonly layoutMode?: LayoutMode | undefined;
  /** Number of equal column tracks (1–12, default `3`) when `layoutMode === 'grid'`. */
  readonly gridColumns?: number | undefined;
  /** Optional explicit row count when `layoutMode === 'grid'`; absent auto-flows rows. */
  readonly gridRows?: number | undefined;
  /** Alignment of in-flow children along the primary axis. */
  readonly primaryAxisAlignItems?: LayoutPrimaryAlign | undefined;
  /** Alignment of in-flow children along the counter (cross) axis. */
  readonly counterAxisAlignItems?: LayoutCounterAlign | undefined;
  /** Distribution of wrapped rows along the counter axis when `layoutMode === 'wrap'` (Figma/Elementor `align-content`). */
  readonly counterAxisAlignContent?: LayoutAlignContent | undefined;
  /** Visual reverse flow order (`row-reverse` / `column-reverse`) without changing layer tree order. */
  readonly layoutReverse?: boolean | undefined;
  /** Gap between adjacent children along the primary axis (document units; may be negative). */
  readonly itemSpacing?: number | undefined;
  /** Gap between wrapped lines or grid rows when `layoutMode === 'wrap' | 'grid'` (document units). */
  readonly counterAxisSpacing?: number | undefined;
  /** Inner padding in CSS order `[top, right, bottom, left]`. */
  readonly padding?: LayoutPadding | undefined;
  /** Scrollable overflow mode in Prototype Present mode (v55.1). */
  readonly overflowScroll?: PrototypeOverflowScroll | undefined;
  /** Artboard fold / viewport height in px for tall landing-page scrolling & canvas Fold line (v66.0-P2). */
  readonly viewportHeight?: number | undefined;
  /** Marks this frame as an Interactive Variant Set whose direct child frames are morphable states (v56.0). */
  readonly isVariantSet?: boolean | undefined;
  /** When set on a placed frame, links it to a Variant Set for in-place `Change to` morphing (v56.0). */
  readonly variantSetId?: NodeId | undefined;
  /** Initial active variant frame id inside `variantSetId` (v56.0). */
  readonly activeVariantId?: NodeId | undefined;
}

export interface GroupNode extends NodeBase {
  readonly type: 'group';
}

export interface RectNode extends NodeBase {
  readonly type: 'rect';
}

export interface EllipseNode extends NodeBase {
  readonly type: 'ellipse';
}

/**
 * How a text box fits its content, Figma-style: `auto-width` hugs the text
 * (never wraps), `auto-height` wraps at the box width and hugs the lines,
 * `fixed` wraps without resizing and clips overflow to its frame.
 */
export type TextAutoSize = 'auto-width' | 'auto-height' | 'fixed';
export type TextFontStyle = 'normal' | 'italic';
export type TextDecoration = 'none' | 'underline' | 'line-through';
export type TextTransform = 'none' | 'uppercase' | 'lowercase' | 'capitalize';
export type TextVerticalAlign = 'top' | 'middle' | 'bottom';
export type TextVerticalTrim = 'none' | 'cap';
export type TextDirection = 'auto' | 'ltr' | 'rtl';

export interface TextNode extends NodeBase {
  readonly type: 'text';
  readonly text: string;
  readonly autoSize: TextAutoSize;
  readonly fontFamily: string;
  readonly fontSize: number;
  readonly fontWeight: number;
  readonly fontStyle?: TextFontStyle | undefined;
  /** Multiplier applied to `fontSize`. */
  readonly lineHeight: number;
  readonly letterSpacing: number;
  /** Extra vertical space between paragraphs (`\n`) in world units. */
  readonly paragraphSpacing?: number | undefined;
  readonly textAlign: 'left' | 'center' | 'right';
  readonly verticalAlign?: TextVerticalAlign | undefined;
  /** Optical vertical trim (`cap` trims bounding box to cap-height & baseline like Figma Vertical Trim). */
  readonly verticalTrim?: TextVerticalTrim | undefined;
  readonly textDecoration?: TextDecoration | undefined;
  readonly textTransform?: TextTransform | undefined;
  /** Reading direction (`auto` detects Persian/Arabic/Hebrew per paragraph). */
  readonly textDirection?: TextDirection | undefined;
  readonly color: string;
}

/**
 * A stroked segment expressed as a thin frame: the box is `length × stroke`
 * thick, `rotation` is the direction and the ink runs along the box's local
 * horizontal centreline. There is no shape box behind a line — its own two
 * endpoint handles set length and direction — so the box stays invisible and
 * move, rotate, multi-scale and undo all remain generic.
 */
/**
 * End-cap style for the line tool's two stroke ends. `projecting` maps to the
 * canvas/SVG "square" cap: a flat end that extends half the stroke width
 * beyond the endpoint. Absent means `butt` — the classic flat ends — so every
 * line saved by older builds renders exactly as before.
 */
export type LineCapStyle = 'butt' | 'round' | 'projecting';

export interface LineNode extends NodeBase {
  readonly type: 'line';
  /** End cap style; `undefined` renders as `butt` (the historical default). */
  readonly capStyle?: LineCapStyle;
}

/**
 * A local anchor point and optional cubic Bézier control handles for a pen/vector path.
 * Note: `handleIn` and `handleOut` are stored as **absolute** coordinates in the path's
 * local coordinate space (same space as `x`/`y`), NOT relative offsets from `(x, y)`.
 */
export interface PathPoint {
  readonly x: number;
  readonly y: number;
  /** Incoming cubic control point as absolute coordinates in the path's local space (not a relative offset). */
  readonly handleIn?: Vec2;
  /** Outgoing cubic control point as absolute coordinates in the path's local space (not a relative offset). */
  readonly handleOut?: Vec2;
}

/** One contour of a vector path. */
export interface PathContour {
  /** Ordered points; adjacent points form line or cubic segments. */
  readonly points: readonly PathPoint[];
  /** Whether the final point connects back to the first point. */
  readonly closed: boolean;
}

/**
 * A vector path is an ordered list of contours. Adjacent points form line
 * segments unless either endpoint carries a cubic handle; `closed` adds the
 * final segment back to the first point. Multiple contours are required for
 * disconnected Boolean results and holes.
 *
 * `points` and `closed` remain as a compatibility mirror of the first contour
 * for the existing Pen editor and old callers. New geometry code must use
 * `contours`, which is the persisted canonical representation.
 */
export interface PathNode extends NodeBase {
  readonly type: 'path';
  readonly contours: readonly PathContour[];
  /** @deprecated Use `contours[0]?.points`; retained for editor compatibility. */
  readonly points: readonly PathPoint[];
  /** @deprecated Use `contours[0]?.closed`; retained for editor compatibility. */
  readonly closed: boolean;
  /**
   * v36.8: set only when the node was stamped by the Shapes flyout (its
   * `ShapeKind`). A shape node stays parametric — the editor must not offer
   * pen-style path surgery on it (Open/Close path, node editing), which is
   * exactly what v36.7 feedback flagged. Absent on pen, import and Boolean
   * result paths, which remain fully editable vectors.
   */
  readonly shapeKind?: ShapeKind;
  /** Optional Trim Paths start percentage (`0..100`, default `0`). */
  readonly trimStart?: number;
  /** Optional Trim Paths end percentage (`0..100`, default `100`). */
  readonly trimEnd?: number;
  /** Optional Trim Paths phase offset in degrees (`0..360`, default `0`). */
  readonly trimOffset?: number;
}

export interface ImageAssetMetadata {
  readonly mime: string;
  readonly byteLength: number;
  readonly width: number;
  readonly height: number;
}

export interface ImageNode extends NodeBase {
  readonly type: 'image';
  /** Legacy data URL/source. New asset-backed nodes may omit it. */
  readonly src?: string;
  /** Content-addressed runtime/container identity for new images. */
  readonly assetId?: string;
  readonly assetMetadata?: ImageAssetMetadata;
  readonly fit: 'fill' | 'contain' | 'cover';
}

export type SceneNode =
  | FrameNode
  | GroupNode
  | RectNode
  | EllipseNode
  | TextNode
  | LineNode
  | PathNode
  | ImageNode;

/**
 * Reattaches the deprecated single-contour mirrors as non-enumerable getters.
 * `contours` is the only stored source of truth; object spreads, JSON and
 * structured persistence cannot create a second mutable copy of the mirrors.
 */
export function withPathMirrors(
  node: Omit<PathNode, 'points' | 'closed'> &
    Partial<Pick<PathNode, 'points' | 'closed'>>,
): PathNode {
  const { points: _points, closed: _closed, ...canonical } = node;
  const result = canonical as PathNode;
  Object.defineProperties(result, {
    points: {
      configurable: false,
      enumerable: false,
      get: () => result.contours[0]?.points ?? [],
    },
    closed: {
      configurable: false,
      enumerable: false,
      get: () => result.contours[0]?.closed ?? false,
    },
  });
  return result;
}

export function isContainer(node: SceneNode): node is FrameNode | GroupNode {
  return CONTAINER_TYPES.has(node.type);
}

export function isTextNode(node: SceneNode): node is TextNode {
  return node.type === 'text';
}

/** A Frame with an active Auto Layout mode (`horizontal`, `vertical`, or `wrap`). */
export type AutoLayoutFrameNode = FrameNode & {
  readonly layoutMode: Exclude<LayoutMode, 'none'>;
};

/** True when `node` is a Frame with an active Auto Layout mode (`horizontal`, `vertical`, or `wrap`). */
export function isAutoLayoutFrame(
  node: SceneNode | undefined | null,
): node is AutoLayoutFrameNode {
  return (
    node !== undefined &&
    node !== null &&
    node.type === 'frame' &&
    node.layoutMode !== undefined &&
    node.layoutMode !== 'none'
  );
}

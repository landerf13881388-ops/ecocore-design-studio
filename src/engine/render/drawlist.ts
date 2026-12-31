import type { Matrix } from '../math/matrix';
import { IDENTITY, applyToPoint, invert, multiply, transformRect } from '../math/matrix';
import { containsRect, inflate, intersects } from '../math/rect';
import type { Rect } from '../math/rect';
import type { NodeId } from '../scene/ids';
import type { VariableMap } from '../document/variables';
import {
  resolveColorBinding,
  resolveNumberBinding,
} from '../document/variables';
import type { Vec2 } from '../math/vec2';
import type { Gradient, GradientStop, LineCapStyle, SceneNode, Stroke, TextAutoSize } from '../scene/node';
import {
  effectsPaintMargin,
  hasActiveEffects,
  isTextNode,
  type NodeEffects,
} from '../scene/node';
import { paintCss } from '../scene/paint';
import type { CornerRadii } from '../scene/node';
import { resolveBoxedCornerRadii } from '../input/corner';
import { pathLocalBounds } from '../scene/path';
import type { NodeMap } from '../scene/scene';
import { ancestorsOf, descendantsOf, localMatrix, localRect, worldMatrix } from '../scene/scene';
import { visibleWorldRect } from '../viewport/camera';
import type { Camera, ViewportSize } from '../viewport/camera';

const ZERO_CORNERS: CornerRadii = [0, 0, 0, 0];

export interface SolidFill {
  readonly type: 'solid';
  readonly color: string;
  readonly opacity: number;
}

/** A gradient fill resolved to renderer-ready values. */
export interface GradientFill {
  readonly type: 'gradient';
  readonly opacity: number;
  readonly gradient: Gradient;
  readonly stops: readonly GradientStop[];
}

/** The resolved paint a command fills with. */
export type ResolvedFill = SolidFill | GradientFill;

/** A drop shadow resolved to its final canvas-ready form. */
export interface ResolvedShadow {
  /** CSS colour with the effect opacity folded into the alpha channel. */
  readonly color: string;
  /** Offset in document units. */
  readonly x: number;
  readonly y: number;
  /** Gaussian blur radius in document units. */
  readonly blur: number;
}

/** A frosted-glass pass resolved to its final painter-ready controls. */
export interface ResolvedBackgroundBlur {
  /** Gaussian radius of the backdrop blur, in document units. */
  readonly radius: number;
  /** Brightness of the blurred backdrop, clamped 0–200 (%). */
  readonly brightness: number;
  /** Colour saturation of the blurred backdrop, clamped 0–200 (%). */
  readonly saturation: number;
  /** Strength of the frosted pane, clamped 0–100 (%). */
  readonly opacity: number;
}

/** Resolved per-node effects; `blur` 0 means layer blur is off. */
export interface ResolvedEffects {
  readonly shadow: ResolvedShadow | null;
  readonly blur: number;
  /**
   * Frosted-glass controls; present only when active, so shadow/layer-blur
   * only commands keep their exact historical shape.
   */
  readonly backgroundBlur?: ResolvedBackgroundBlur | undefined;
}

/**
 * Legacy-tolerant percent clamp for the v39.3 glass controls: documents
 * saved before the controls existed carry no field, which means "neutral"
 * (100). Out-of-range values are pulled back into the accepted band so a
 * hand-edited file can never push NaN into the filter string.
 */
function clampGlassPercent(value: number | undefined, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return 100;
  return Math.min(max, Math.max(min, value));
}

interface BaseCommand {
  readonly nodeId: NodeId;
  /**
   * Node's matrix relative to its painter context. Outside any open clip this
   * is the plain world matrix; inside a clip it is relative to the innermost
   * open clip frame, because the painter is already inside that frame's world
   * transform when it executes the command. Emitting world matrices there
   * would apply ancestor transforms twice and detach fills from overlays.
   * The camera transform is applied by the painter in both cases.
   */
  readonly matrix: Matrix;
  /** Effective opacity, already multiplied down the ancestor chain. */
  readonly opacity: number;
  /**
   * Resolved drop shadow / layer blur for this node's own ink. Present only
   * when at least one effect is active, so commands without effects keep
   * their exact historical shape.
   */
  readonly effects?: ResolvedEffects | undefined;
  /**
   * Set when the node lies fully outside every artboard: the canvas paints it
   * as a dim ghost (visible and grabbable, never lost), while exporters clip
   * it instead. Absent when the node is inside or no artboards are given.
   */
  readonly dimmed?: boolean;
  /** Artboard bounds used for conservative overflow classification. */
  readonly overflowArtboards?: readonly Rect[];
  /**
   * The same regions as actual polygons in the command's current painter
   * space. Bounds alone are insufficient when a clipped ancestor is rotated:
   * using these paths keeps the dim/normal passes aligned to the real
   * Artboard boundary rather than its transformed AABB.
   */
  readonly overflowArtboardPaths?: readonly (readonly Vec2[])[];
}

export interface RectCommand extends BaseCommand {
  readonly kind: 'rect';
  readonly width: number;
  readonly height: number;
  /** Resolved per-corner radii (tl, tr, br, bl), overlap-corrected. */
  readonly corners: CornerRadii;
  readonly fill: ResolvedFill | null;
  readonly stroke: Stroke | null;
}

export interface EllipseCommand extends BaseCommand {
  readonly kind: 'ellipse';
  readonly width: number;
  readonly height: number;
  readonly fill: ResolvedFill | null;
  readonly stroke: Stroke | null;
}

export interface TextCommand extends BaseCommand {
  readonly kind: 'text';
  readonly text: string;
  readonly autoSize: TextAutoSize;
  readonly width: number;
  readonly height: number;
  readonly fontFamily: string;
  readonly fontSize: number;
  readonly fontWeight: number;
  readonly fontStyle?: import('../scene/node').TextFontStyle | undefined;
  readonly lineHeight: number;
  readonly letterSpacing: number;
  readonly paragraphSpacing?: number | undefined;
  readonly textAlign: 'left' | 'center' | 'right';
  readonly verticalAlign?: import('../scene/node').TextVerticalAlign | undefined;
  readonly verticalTrim?: import('../scene/node').TextVerticalTrim | undefined;
  readonly textDecoration?: import('../scene/node').TextDecoration | undefined;
  readonly textTransform?: import('../scene/node').TextTransform | undefined;
  readonly textDirection?: import('../scene/node').TextDirection | undefined;
  readonly color: string;
  /** Outline the glyphs carry, or `null` — text has no sides, so align is moot. */
  readonly stroke: Stroke | null;
}

export interface LineCommand extends BaseCommand {
  readonly kind: 'line';
  /** Segment endpoints in node-local units (fractions resolved by size). */
  readonly start: Vec2;
  readonly end: Vec2;
  readonly strokeWidth: number;
  readonly color: string;
  /** End cap style; `undefined` renders as `butt`. */
  readonly capStyle?: LineCapStyle | undefined;
}

export interface PathCommand extends BaseCommand {
  readonly kind: 'path';
  /** Canonical multi-contour geometry. */
  readonly contours: import('../scene/node').PathNode['contours'];
  /** First-contour mirrors retained for existing editor/test consumers. */
  readonly points: import('../scene/node').PathNode['points'];
  readonly closed: boolean;
  /** The node's box, the fraction space gradient fills are mapped through. */
  readonly width: number;
  readonly height: number;
  readonly fill: ResolvedFill | null;
  readonly stroke: Stroke | null;
  readonly trimStart?: number;
  readonly trimEnd?: number;
  readonly trimOffset?: number;
}

export interface ImageCommand extends BaseCommand {
  readonly kind: 'image';
  /** Resolved object/data URL used by the painter; empty means placeholder. */
  readonly src: string;
  readonly assetId?: string;
  readonly fit: import('../input/image').ImageFit;
  readonly width: number;
  readonly height: number;
  /**
   * v52.17: the source's natural pixel size, seeded from the node's asset
   * metadata. 0 means "unknown until the element decodes" (legacy src
   * nodes). Knowing the size up front lets the painter serve the 256px
   * thumbnail WITHOUT ever materialising the full-resolution texture for
   * overview-sized destinations — the on-device freeze report placed 128
   * ~4.2MP photos in one drop and the unbounded decoded-image inventory
   * (~17 MB each) starved the whole 16GB machine.
   */
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  /** Resolved per-corner radii (tl, tr, br, bl), overlap-corrected. */
  readonly corners: CornerRadii;
  readonly stroke: Stroke | null;
}

/** Pushes a clipping region matching the node's box. */
export interface ClipCommand extends BaseCommand {
  readonly kind: 'clip';
  readonly width: number;
  readonly height: number;
  /** Resolved per-corner radii (tl, tr, br, bl), overlap-corrected. */
  readonly corners: CornerRadii;
}

/** Pops the clip pushed by the matching `ClipCommand`. */
export interface UnclipCommand {
  readonly kind: 'unclip';
  readonly nodeId: NodeId;
}

export type DrawCommand =
  | RectCommand
  | EllipseCommand
  | TextCommand
  | ClipCommand
  | UnclipCommand
  | LineCommand
  | PathCommand
  | ImageCommand;

export interface DrawListOptions {
  readonly camera: Camera;
  readonly viewport: ViewportSize;
  /** Culling is on by default; exporters disable it to render off-screen content. */
  readonly cull?: boolean;
  /**
   * Subtrees to skip entirely. The inline text editor uses it to hide the node
   * being edited (its live text shows in the textarea instead) without touching
   * hit-test, overlay, or the store.
   */
  readonly exclude?: readonly NodeId[] | undefined;
  /**
   * Artboards whose bounds mark content as inside. Nodes fully outside every
   * artboard are flagged `dimmed` so the canvas can ghost them; straddlers
   * paint normally. Exporters pass none and clip geometrically instead.
   */
  readonly artboards?: readonly NodeId[] | undefined;
  /** When true, visit only artboards and clip each one to its bounds. */
  readonly exportArtboards?: boolean | undefined;
  /**
   * Export mask: when set, only these subtrees paint. Ancestors of an
   * included node still thread their transforms and opacity down the tree
   * (a rotated selection must land in the right place) but emit no paint or
   * clip commands of their own, and unrelated subtrees are skipped whole.
   * Selection exports use this so a neighbouring layer never bleeds into
   * the output.
   */
  readonly includeRoots?: readonly NodeId[] | undefined;
  /** Persistent variables/tokens used to resolve visual bindings. */
  readonly variables?: VariableMap | undefined;
  /** Resolves asset-backed images to a browser-loadable object URL. */
  readonly resolveImageSource?: ((assetId: string) => string | null) | undefined;
}

/** Fixed alpha multiplier for out-of-artboard ghosts. */
export const OUTSIDE_ARTBOARD_OPACITY = 0.3;

/**
 * Resolves a node's primary fill to renderer-ready values, or `null` when
 * there is none. Solids keep their exact historical shape; a gradient paint
 * resolves its overall opacity through the same `fill.opacity` binding a
 * solid honours (stop colours are plain values, not token-bound — the token
 * model for gradient stops arrives with the paint stack).
 */
function resolveFill(node: SceneNode, variables: VariableMap): ResolvedFill | null {
  for (const paint of node.fills) {
    if (paint.type === 'solid') {
      return {
        type: 'solid',
        color: resolveColorBinding(variables, node.variableBindings, 'fill.color', paint.color),
        opacity: Math.max(
          0,
          Math.min(
            1,
            resolveNumberBinding(
              variables,
              node.variableBindings,
              'fill.opacity',
              paint.opacity,
            ),
          ),
        ),
      };
    }
    if (paint.type === 'gradient') {
      return {
        type: 'gradient',
        opacity: Math.max(
          0,
          Math.min(
            1,
            resolveNumberBinding(
              variables,
              node.variableBindings,
              'fill.opacity',
              paint.opacity,
            ),
          ),
        ),
        gradient: paint.gradient,
        stops: paint.stops,
      };
    }
  }
  return null;
}

function effectiveStroke(node: SceneNode, variables: VariableMap): Stroke | null {
  const stroke = node.strokes[0];
  if (stroke === undefined) return null;
  return {
    ...stroke,
    color: resolveColorBinding(variables, node.variableBindings, 'stroke.color', stroke.color),
    width: Math.max(
      0,
      resolveNumberBinding(variables, node.variableBindings, 'stroke.width', stroke.width),
    ),
  };
}

/** Present only when dimmed, so undimmed commands keep their exact shape. */
function dimFlag(dimmed: boolean): { dimmed: true } | null {
  return dimmed ? { dimmed: true } : null;
}

/**
 * Resolves a node's effects to painter-ready values, or `null` when nothing
 * is active — the flag keeps effect-free commands byte-identical to before.
 */
function resolveNodeEffects(node: SceneNode): ResolvedEffects | null {
  const effects: NodeEffects | undefined = node.effects;
  if (!hasActiveEffects(effects)) return null;
  const drop = effects?.dropShadow;
  const shadow: ResolvedShadow | null =
    drop !== undefined && drop.visible
      ? {
          color: paintCss({ color: drop.color, opacity: Math.max(0, Math.min(1, drop.opacity)) }),
          x: drop.x,
          y: drop.y,
          blur: Math.max(0, drop.blur),
        }
      : null;
  const layerBlur = effects?.layerBlur;
  const blur = layerBlur !== undefined && layerBlur.visible ? Math.max(0, layerBlur.radius) : 0;
  const background = effects?.backgroundBlur;
  let backgroundBlur: ResolvedBackgroundBlur | null = null;
  if (background !== undefined && background.visible && background.radius > 0) {
    backgroundBlur = {
      radius: Math.max(0, background.radius),
      brightness: clampGlassPercent(background.brightness, 0, 200),
      saturation: clampGlassPercent(background.saturation, 0, 200),
      opacity: clampGlassPercent(background.opacity, 0, 100),
    };
  }
  if (shadow === null && blur <= 0 && backgroundBlur === null) return null;
  return {
    shadow,
    blur,
    // Optional field: commands without glass keep the exact shape older
    // consumers (and their snapshot tests) expect.
    ...(backgroundBlur !== null ? { backgroundBlur } : {}),
  };
}

/** Present only when at least one effect is active. */
function effectsFlag(effects: ResolvedEffects | null): { effects: ResolvedEffects } | null {
  return effects === null ? null : { effects };
}

interface OverflowRegion {
  readonly bounds: Rect;
  readonly path: readonly Vec2[];
}

function transformedRectPath(
  matrix: Matrix,
  box: Rect,
): readonly Vec2[] {
  return [
    applyToPoint(matrix, { x: box.x, y: box.y }),
    applyToPoint(matrix, { x: box.x + box.width, y: box.y }),
    applyToPoint(matrix, { x: box.x + box.width, y: box.y + box.height }),
    applyToPoint(matrix, { x: box.x, y: box.y + box.height }),
  ];
}

function overflowFlag(
  regions: readonly OverflowRegion[],
  bounds: Rect,
): { readonly overflowArtboards: readonly Rect[]; readonly overflowArtboardPaths: readonly (readonly Vec2[])[] } | null {
  if (regions.length === 0) return null;
  const overlaps = regions.some((region) => intersects(bounds, region.bounds));
  const fullyInsideOne = regions.some((region) => containsRect(region.bounds, bounds));
  return overlaps && !fullyInsideOne
    ? {
        overflowArtboards: regions.map((region) => region.bounds),
        overflowArtboardPaths: regions.map((region) => region.path),
      }
    : null;
}

/**
 * Flattens the scene graph into a linear list of draw commands.
 *
 * This is the whole reason the renderer is testable: turning a tree plus a camera
 * into a plain array is pure, deterministic arithmetic with no canvas involved.
 * The painter is then a dumb, easily-replaced executor.
 */
export function buildDrawList(
  nodes: NodeMap,
  rootId: NodeId,
  options: DrawListOptions,
): DrawCommand[] {
  const cull = options.cull ?? true;
  const viewRect = visibleWorldRect(options.camera, options.viewport);
  const commands: DrawCommand[] = [];
  const variables = options.variables ?? {};
  const excluded = new Set<NodeId>(options.exclude ?? []);
  const artboardSet = new Set(options.artboards ?? []);
  const artboardRegions: OverflowRegion[] = [];
  for (const artboard of options.artboards ?? []) {
    const node = nodes[artboard];
    if (node === undefined) continue;
    const matrix = worldMatrix(nodes, artboard);
    const local = localRect(node);
    artboardRegions.push({
      bounds: transformRect(matrix, local),
      path: transformedRectPath(matrix, local),
    });
  }
  const artboardRects = artboardRegions.map((region) => region.bounds);
  // The include mask splits every node into paint / passthrough / skip once,
  // so the recursive visit stays a cheap set lookup per node.
  const includeSet = new Set<NodeId>(options.includeRoots ?? []);
  // Everything UNDER a selected root paints too — exporting a selected frame,
  // group or artboard means its whole subtree, not the container alone.
  const includeSubtree = new Set<NodeId>(includeSet);
  for (const rootId of options.includeRoots ?? []) {
    for (const descendant of descendantsOf(nodes, rootId)) includeSubtree.add(descendant);
  }
  const includeAncestors = new Set<NodeId>();
  for (const rootId of options.includeRoots ?? []) {
    for (const ancestor of ancestorsOf(nodes, rootId)) includeAncestors.add(ancestor);
  }
  const hasIncludeMask = options.includeRoots !== undefined;

  // World matrices are threaded down a single depth-first pass instead of being
  // recomputed per node by walking the ancestor chain, which keeps the whole
  // build linear in the node count. The math is identical to `worldMatrix`.
  //
  // Commands carry an emission matrix, not always the world matrix: while a
  // clip is open the painter executes everything inside the clip frame's world
  // transform, so commands there must be relative to the innermost open clip.
  // `emitBase` is that clip-relative base (the parent world matrix outside any
  // clip, where emission and world matrices coincide).
  const visit = (
    id: NodeId,
    inheritedOpacity: number,
    parentWorld: Matrix,
    emitBase: Matrix,
    clipped: boolean,
  ): void => {
    if (excluded.has(id)) return;
    const node = nodes[id];
    if (node === undefined || !node.visible) return;

    const ownOpacity = resolveNumberBinding(
      variables,
      node.variableBindings,
      'opacity',
      node.opacity,
    );
    const opacity = inheritedOpacity * Math.max(0, Math.min(1, ownOpacity));
    if (opacity <= 0.001) return;

    const local = localMatrix(node);
    // Local first, then the parent: `multiply(a, b)` applies `a` first.
    const world = multiply(local, parentWorld);

    // Under an include mask, nodes outside the selected subtrees are pruned
    // whole; ancestors of the selection only carry transforms and opacity
    // down — their own paint stays out (a selected layer exports without its
    // board's fill, "the layers separate from the canvas"). Nodes inside a
    // selected subtree — including the roots themselves — take the normal
    // paint path below.
    if (hasIncludeMask && !includeSubtree.has(id)) {
      if (!includeAncestors.has(id)) return;
      for (const childId of node.children) {
        visit(childId, opacity, world, clipped ? multiply(local, emitBase) : world, clipped);
      }
      return;
    }

    const matrix = clipped ? multiply(local, emitBase) : world;
    const width = node.size.width;
    const height = node.size.height;
    const corners =
      node.type === 'rect' || node.type === 'frame' || node.type === 'image'
        ? resolveBoxedCornerRadii(
            width,
            height,
            node.cornerRadii ?? [
              node.cornerRadius,
              node.cornerRadius,
              node.cornerRadius,
              node.cornerRadius,
            ],
          )
        : ZERO_CORNERS;
    const stroke = effectiveStroke(node, variables);
    // One true world box feeds both tests: culling against the visible rect,
    // dimming against the artboards. Clipping frames still hide their subtree
    // geometrically; artboards never clip, they ghost.
    const localBounds = node.type === 'path'
      ? pathLocalBounds(node) ?? { x: 0, y: 0, width, height }
      : { x: 0, y: 0, width, height };
    const bounds = transformRect(world, localBounds);
    // Effects spread ink beyond the layout box: culling must look at the
    // padded box or a shadowed node at the viewport edge pops in and out.
    // Dimming keeps using the unpadded box — an effect does not pull a node
    // onto an artboard it does not touch.
    const nodeEffects = resolveNodeEffects(node);
    const paintMargin = effectsPaintMargin(node.effects);
    const paintBounds =
      paintMargin > 0 ? inflate(bounds, paintMargin) : bounds;
    const onScreen = !cull || intersects(paintBounds, viewRect);
    const dimmed = artboardRects.length > 0 && artboardRects.every((rect) => !intersects(bounds, rect));
    const clipInverse = clipped ? invert(parentWorld) : null;
    const overflowSpace =
      clipInverse === null
        ? artboardRegions
        : artboardRegions.map((region) => ({
            bounds: transformRect(clipInverse, region.bounds),
            path: region.path.map((point) => applyToPoint(clipInverse, point)),
          }));
    const overflowBounds = clipInverse === null ? bounds : transformRect(clipInverse, bounds);
    const overflow = overflowFlag(overflowSpace, overflowBounds);

    if (onScreen) {
      switch (node.type) {
        case 'rect':
        case 'frame':
          commands.push({
            kind: 'rect',
            nodeId: id,
            matrix,
            opacity,
            width,
            height,
            corners,
            fill: resolveFill(node, variables),
            stroke,
            ...effectsFlag(nodeEffects),
            ...dimFlag(dimmed),
            ...overflow,
          });
          break;
        case 'ellipse':
          commands.push({
            kind: 'ellipse',
            nodeId: id,
            matrix,
            opacity,
            width,
            height,
            fill: resolveFill(node, variables),
            stroke,
            ...effectsFlag(nodeEffects),
            ...dimFlag(dimmed),
            ...overflow,
          });
          break;
        case 'text':
          if (isTextNode(node)) {
            commands.push({
              kind: 'text',
              nodeId: id,
              matrix,
              opacity,
              text: node.text,
              autoSize: node.autoSize,
              width,
              height,
              fontFamily: node.fontFamily,
              fontSize: node.fontSize,
              fontWeight: node.fontWeight,
              ...(node.fontStyle === undefined ? {} : { fontStyle: node.fontStyle }),
              lineHeight: node.lineHeight,
              letterSpacing: node.letterSpacing,
              ...(node.paragraphSpacing === undefined
                ? {}
                : { paragraphSpacing: node.paragraphSpacing }),
              textAlign: node.textAlign,
              ...(node.verticalAlign === undefined ? {} : { verticalAlign: node.verticalAlign }),
              ...(node.verticalTrim === undefined ? {} : { verticalTrim: node.verticalTrim }),
              ...(node.textDecoration === undefined ? {} : { textDecoration: node.textDecoration }),
              ...(node.textTransform === undefined ? {} : { textTransform: node.textTransform }),
              ...(node.textDirection === undefined ? {} : { textDirection: node.textDirection }),
              color: resolveColorBinding(variables, node.variableBindings, 'text.color', node.color),
              stroke,
              ...effectsFlag(nodeEffects),

              ...dimFlag(dimmed),
              ...overflow,
            });
          }
          break;
        case 'line': {
          // A line without a stroke paints nothing.
          if (stroke === null) break;
          commands.push({
            kind: 'line',
            nodeId: id,
            matrix,
            opacity,
            // The segment is the thin frame's local horizontal centreline.
            start: { x: 0, y: height / 2 },
            end: { x: width, y: height / 2 },
            strokeWidth: stroke.width,
            color: stroke.color,
            capStyle: node.capStyle,
            ...effectsFlag(nodeEffects),
            ...dimFlag(dimmed),
            ...overflow,
          });
          break;
        }
        case 'path':
          if (stroke !== null || resolveFill(node, variables) !== null) {
            commands.push({
              kind: 'path',
              nodeId: id,
              matrix,
              opacity,
              contours: node.contours,
              points: node.points,
              closed: node.closed,
              width,
              height,
              fill: resolveFill(node, variables),
              stroke,
              ...(node.trimStart !== undefined ? { trimStart: node.trimStart } : {}),
              ...(node.trimEnd !== undefined ? { trimEnd: node.trimEnd } : {}),
              ...(node.trimOffset !== undefined ? { trimOffset: node.trimOffset } : {}),
              ...effectsFlag(nodeEffects),
              ...dimFlag(dimmed),
              ...overflow,
            });
          }
          break;
        case 'group':
          // Groups draw nothing.
          break;
        case 'image': {
          const resolvedSource =
            node.assetId === undefined
              ? node.src ?? ''
              : options.resolveImageSource?.(node.assetId) ?? node.src ?? '';
          commands.push({
            kind: 'image',
            nodeId: id,
            matrix,
            opacity,
            src: resolvedSource,
            ...(node.assetId === undefined ? {} : { assetId: node.assetId }),
            fit: node.fit,
            width,
            height,
            naturalWidth: node.assetMetadata?.width ?? 0,
            naturalHeight: node.assetMetadata?.height ?? 0,
            corners,
            stroke,
            ...effectsFlag(nodeEffects),
            ...dimFlag(dimmed),
            ...overflow,
          });
          break;
        }
      }
    }

    const clips =
      node.type === 'frame' &&
      (node.clipsContent || (options.exportArtboards === true && artboardSet.has(id))) &&
      node.children.length > 0;
    // A clipping frame that is entirely off-screen hides its whole subtree: a
    // correct and cheap way to prune deep and wide documents.
    if (clips && !onScreen) return;

    if (clips) {
      commands.push({
        kind: 'clip',
        nodeId: id,
        matrix,
        opacity,
        width,
        height,
        corners,
      });
      // Under the freshly pushed clip, children are relative to this frame:
      // the emission base restarts at identity while the world matrix keeps
      // threading down for culling and grandchildren.
      for (const childId of node.children) visit(childId, opacity, world, IDENTITY, true);
      commands.push({ kind: 'unclip', nodeId: id });
      return;
    }
    for (const childId of node.children) {
      visit(childId, opacity, world, clipped ? matrix : world, clipped);
    }
  };

  if (options.exportArtboards === true) {
    for (const artboardId of options.artboards ?? []) {
      if (nodes[artboardId]?.parent === rootId) visit(artboardId, 1, IDENTITY, IDENTITY, false);
    }
  } else {
    visit(rootId, 1, IDENTITY, IDENTITY, false);
  }
  return commands;
}

import {
  applyGroupBoundsWrite,
  computeGroupBoundsWrite,
} from '../document/group-bounds';
import { resolveNumberBinding, type VariableMap } from '../document/variables';
import type { Vec2 } from '../math/vec2';
import type { NodeId } from '../scene/ids';
import {
  isAutoLayoutFrame,
  withPathMirrors,
  type ConstraintHorizontal,
  type ConstraintVertical,
  type FrameNode,
  type LayoutAlignContent,
  type LayoutCounterAlign,
  type LayoutMode,
  type LayoutPadding,
  type LayoutPositioning,
  type LayoutPrimaryAlign,
  type LayoutSizing,
  type NodeConstraints,
  type PathContour,
  type SceneNode,
  type Size,
} from '../scene/node';
import { descendantsOf, type NodeMap } from '../scene/scene';
import { layoutText, segmentGraphemes } from '../text/engine';

const EPSILON = 1e-4;
const MIN_LAYOUT_SIZE = 1;

/** Browser-provided text metrics used by Auto Layout when available. Returning
 * null keeps the engine deterministic in SSR/tests and selects the existing
 * approximate fallback. */
export type AutoLayoutTextMeasure = (
  node: Extract<SceneNode, { type: 'text' }>,
  run: string,
) => number | null;

export const DEFAULT_LAYOUT_PADDING: LayoutPadding = [0, 0, 0, 0];
export const DEFAULT_NODE_CONSTRAINTS: NodeConstraints = {
  horizontal: 'left',
  vertical: 'top',
};

export interface LayoutSeed {
  readonly id: NodeId;
  readonly parentId: NodeId | null;
}

export interface InferredAutoLayout {
  readonly layoutMode: Exclude<LayoutMode, 'none'>;
  readonly primaryAxisAlignItems: LayoutPrimaryAlign;
  readonly counterAxisAlignItems: LayoutCounterAlign;
  readonly itemSpacing: number;
  readonly counterAxisSpacing: number;
  readonly padding: [number, number, number, number];
  readonly orderedChildIds: readonly NodeId[];
  readonly orderedChildren: readonly NodeId[];
}

/** Effective positioning mode for `node` (`'auto'` by default). */
export function effectiveLayoutPositioning(node: SceneNode): LayoutPositioning {
  return node.layoutPositioning ?? 'auto';
}

/** Effective primary-axis alignment for `frame` (`'start'` by default). */
export function effectivePrimaryAlign(frame: FrameNode): LayoutPrimaryAlign {
  return frame.primaryAxisAlignItems ?? 'start';
}

/** Effective counter-axis alignment for `frame` (`'start'` by default). */
export function effectiveCounterAlign(frame: FrameNode): LayoutCounterAlign {
  return frame.counterAxisAlignItems ?? 'start';
}

/**
 * Effective multi-line `wrap` cross-axis distribution (`align-content`).
 * Falls back to `counterAxisAlignItems` (`center` / `end` / `start`) when
 * omitted so pre-v54 documents keep identical geometry.
 */
export function effectiveAlignContent(frame: FrameNode): LayoutAlignContent {
  if (frame.counterAxisAlignContent !== undefined) return frame.counterAxisAlignContent;
  const counter = frame.counterAxisAlignItems ?? 'start';
  if (counter === 'center' || counter === 'end') return counter;
  return 'start';
}

/** Effective proportional flex-grow weight for a `fill` child (default `1`). */
export function effectiveLayoutGrow(node: SceneNode): number {
  const raw = node.layoutGrow;
  return raw !== undefined && Number.isFinite(raw) && raw > 0 ? raw : 1;
}

/** Effective column count for a `'grid'` Auto Layout frame (`1..12`, default `3`). */
export function effectiveGridColumns(frame: FrameNode): number {
  const raw = frame.gridColumns;
  if (raw === undefined || !Number.isFinite(raw)) return 3;
  return Math.max(1, Math.min(12, Math.round(raw)));
}

/** Effective column span for a child inside a `'grid'` Auto Layout frame (`1..cols`). */
export function effectiveGridColumnSpan(node: SceneNode, cols: number): number {
  const raw = node.gridColumnSpan;
  const clampedCols = Math.max(1, Math.min(12, Math.round(cols)));
  if (raw === undefined || !Number.isFinite(raw)) return 1;
  return Math.max(1, Math.min(clampedCols, Math.round(raw)));
}

/** Effective row span for a child inside a `'grid'` Auto Layout frame (`>= 1`). */
export function effectiveGridRowSpan(node: SceneNode): number {
  const raw = node.gridRowSpan;
  if (raw === undefined || !Number.isFinite(raw)) return 1;
  return Math.max(1, Math.round(raw));
}

/** Effective horizontal percentage (`1..100`, default `50`) when `layoutSizingHorizontal === 'percent'`. */
export function effectiveWidthPercent(node: SceneNode): number {
  const raw = node.layoutWidthPercent;
  if (raw === undefined || !Number.isFinite(raw)) return 50;
  return Math.max(1, Math.min(100, raw));
}

/** Effective vertical percentage (`1..100`, default `50`) when `layoutSizingVertical === 'percent'`. */
export function effectiveHeightPercent(node: SceneNode): number {
  const raw = node.layoutHeightPercent;
  if (raw === undefined || !Number.isFinite(raw)) return 50;
  return Math.max(1, Math.min(100, raw));
}

/** Effective item spacing for `frame` (`0` by default). */
export function effectiveItemSpacing(frame: FrameNode, variables: VariableMap = {}): number {
  return resolveItemSpacing(frame, variables);
}

/** Effective counter-axis row spacing for `frame` (`0` or `itemSpacing` by default). */
export function effectiveCounterSpacing(frame: FrameNode, variables: VariableMap = {}): number {
  return resolveCounterAxisSpacing(frame, variables);
}

/** Effective 4-side padding `[top, right, bottom, left]` for `frame`. */
export function effectivePadding(
  frame: FrameNode,
  variables: VariableMap = {},
): [number, number, number, number] {
  return resolveFramePadding(frame, variables);
}

/** Effective responsive constraints `{ horizontal, vertical }` for `node`. */
export function effectiveConstraints(node: SceneNode): NodeConstraints {
  return node.constraints ?? DEFAULT_NODE_CONSTRAINTS;
}

/** Resolves a frame's `[top, right, bottom, left]` padding with variable bindings applied. */
export function resolveFramePadding(
  frame: FrameNode,
  variables: VariableMap = {},
): [number, number, number, number] {
  const raw = frame.padding ?? DEFAULT_LAYOUT_PADDING;
  const bindings = frame.variableBindings;
  const top = Math.max(0, resolveNumberBinding(variables, bindings, 'paddingTop', raw[0] ?? 0));
  const right = Math.max(0, resolveNumberBinding(variables, bindings, 'paddingRight', raw[1] ?? 0));
  const bottom = Math.max(0, resolveNumberBinding(variables, bindings, 'paddingBottom', raw[2] ?? 0));
  const left = Math.max(0, resolveNumberBinding(variables, bindings, 'paddingLeft', raw[3] ?? 0));
  return [
    Number.isFinite(top) ? top : 0,
    Number.isFinite(right) ? right : 0,
    Number.isFinite(bottom) ? bottom : 0,
    Number.isFinite(left) ? left : 0,
  ];
}

/** Resolves a frame's primary-axis `itemSpacing` with variable bindings applied (negative values allowed). */
export function resolveItemSpacing(frame: FrameNode, variables: VariableMap = {}): number {
  const raw = frame.itemSpacing ?? 0;
  const resolved = resolveNumberBinding(variables, frame.variableBindings, 'itemSpacing', raw);
  return Number.isFinite(resolved) ? resolved : 0;
}

/** Resolves a frame's wrap `counterAxisSpacing` with variable bindings applied (clamped >= 0). */
export function resolveCounterAxisSpacing(frame: FrameNode, variables: VariableMap = {}): number {
  const fallback =
    frame.counterAxisSpacing !== undefined
      ? frame.counterAxisSpacing
      : Math.max(0, resolveItemSpacing(frame, variables));
  const resolved = resolveNumberBinding(
    variables,
    frame.variableBindings,
    'counterAxisSpacing',
    fallback,
  );
  return Number.isFinite(resolved) ? Math.max(0, resolved) : 0;
}

/** True when `node` is an in-flow child of an Auto Layout frame (`visible && layoutPositioning !== 'absolute'`). */
export function isInFlowChild(node: SceneNode | undefined): node is SceneNode {
  return (
    node !== undefined &&
    node.visible &&
    (node.layoutPositioning ?? 'auto') !== 'absolute'
  );
}

/** Effective horizontal sizing mode for `node` inside `parent`. */
export function effectiveHorizontalSizing(
  node: SceneNode,
  parent?: SceneNode | undefined,
): LayoutSizing {
  const inAutoParent =
    parent === undefined
      ? true
      : isAutoLayoutFrame(parent) && (node.layoutPositioning ?? 'auto') !== 'absolute';
  const explicit = node.layoutSizingHorizontal;
  if (explicit === 'fill') return inAutoParent ? 'fill' : 'fixed';
  if (explicit === 'percent') return inAutoParent ? 'percent' : 'fixed';
  if (explicit === 'hug') {
    if (isAutoLayoutFrame(node) || node.type === 'text') return 'hug';
    return 'fixed';
  }
  if (explicit === 'fixed') return 'fixed';
  if (node.type === 'text' && node.autoSize === 'auto-width') return 'hug';
  return 'fixed';
}

/** Effective vertical sizing mode for `node` inside `parent`. */
export function effectiveVerticalSizing(
  node: SceneNode,
  parent?: SceneNode | undefined,
): LayoutSizing {
  const inAutoParent =
    parent === undefined
      ? true
      : isAutoLayoutFrame(parent) && (node.layoutPositioning ?? 'auto') !== 'absolute';
  const explicit = node.layoutSizingVertical;
  if (explicit === 'fill') return inAutoParent ? 'fill' : 'fixed';
  if (explicit === 'percent') return inAutoParent ? 'percent' : 'fixed';
  if (explicit === 'hug') {
    if (isAutoLayoutFrame(node) || node.type === 'text') return 'hug';
    return 'fixed';
  }
  if (explicit === 'fixed') return 'fixed';
  if (node.type === 'text' && (node.autoSize === 'auto-width' || node.autoSize === 'auto-height')) {
    return 'hug';
  }
  return 'fixed';
}

/**
 * Axis-aligned bounding box dimensions of a child in its parent's coordinate
 * space when rotated by `node.rotation` about its centre. Unrotated nodes
 * return `size` directly with zero trig overhead.
 */
function childLayoutFootprint(size: Size, rotation: number): Size {
  if (Math.abs(rotation) <= 1e-7) return size;
  const c = Math.abs(Math.cos(rotation));
  const s = Math.abs(Math.sin(rotation));
  return {
    width: size.width * c + size.height * s,
    height: size.width * s + size.height * c,
  };
}

function clampWidth(node: SceneNode, width: number): number {
  let w = Math.max(MIN_LAYOUT_SIZE, width);
  const minW =
    node.minWidth !== undefined && Number.isFinite(node.minWidth)
      ? Math.max(MIN_LAYOUT_SIZE, node.minWidth)
      : undefined;
  if (minW !== undefined) {
    w = Math.max(w, minW);
  }
  if (node.maxWidth !== undefined && Number.isFinite(node.maxWidth) && node.maxWidth > 0) {
    const maxW = Math.max(MIN_LAYOUT_SIZE, node.maxWidth);
    w = Math.min(w, minW !== undefined ? Math.max(minW, maxW) : maxW);
  }
  return w;
}

function clampHeight(node: SceneNode, height: number): number {
  let h = Math.max(MIN_LAYOUT_SIZE, height);
  const minH =
    node.minHeight !== undefined && Number.isFinite(node.minHeight)
      ? Math.max(MIN_LAYOUT_SIZE, node.minHeight)
      : undefined;
  if (minH !== undefined) {
    h = Math.max(h, minH);
  }
  if (node.maxHeight !== undefined && Number.isFinite(node.maxHeight) && node.maxHeight > 0) {
    const maxH = Math.max(MIN_LAYOUT_SIZE, node.maxHeight);
    h = Math.min(h, minH !== undefined ? Math.max(minH, maxH) : maxH);
  }
  return h;
}

/**
 * Maps target horizontal and/or vertical Auto Layout sizes onto a child's
 * local `(width, height)`, matching Figma Auto Layout & CSS Flexbox
 * (`transform: rotate(...)`): rotation is rigid and NEVER inflates local width
 * by `1 / cos(θ)` or discontinuously swaps `width ↔ height` at 45°.
 */
function applyVisualSpanToSize(
  current: Size,
  _rotation: number,
  targetVisualWidth: number | undefined,
  targetVisualHeight: number | undefined,
  _primaryAxis: 'horizontal' | 'vertical' = 'horizontal',
): Size {
  if (targetVisualWidth === undefined && targetVisualHeight === undefined) return current;
  return {
    width:
      targetVisualWidth !== undefined
        ? Math.max(MIN_LAYOUT_SIZE, targetVisualWidth)
        : current.width,
    height:
      targetVisualHeight !== undefined
        ? Math.max(MIN_LAYOUT_SIZE, targetVisualHeight)
        : current.height,
  };
}

/** The accepted moving-id shape for insertion calculations. */
export type AutoLayoutMovingIds = NodeId | readonly NodeId[];

function movingIdSet(moving: AutoLayoutMovingIds | undefined): ReadonlySet<NodeId> {
  if (moving === undefined) return new Set<NodeId>();
  return Array.isArray(moving)
    ? new Set<NodeId>(moving as readonly NodeId[])
    : new Set<NodeId>([moving as NodeId]);
}

/**
 * The actual visual footprint of a child, including rotation around its
 * centre. Solver placement, insertion targeting, and indicators must all use
 * this same rectangle or a rotated item can be laid out in one place and
 * receive a drop bar in another.
 */
export function childLayoutBounds(child: SceneNode): {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
} {
  const footprint = childLayoutFootprint(child.size, child.rotation);
  const centerX = child.position.x + child.size.width / 2;
  const centerY = child.position.y + child.size.height / 2;
  return {
    left: centerX - footprint.width / 2,
    top: centerY - footprint.height / 2,
    right: centerX + footprint.width / 2,
    bottom: centerY + footprint.height / 2,
  };
}

/**
 * Given the desired top-left corner `(slotX, slotY)` of a child's rotated
 * footprint in parent space and its untransformed `size`, returns the node's
 * stored `position` so its centre aligns with the footprint centre.
 */
function positionForSlot(slotX: number, slotY: number, size: Size, footprint: Size): Vec2 {
  if (
    Math.abs(footprint.width - size.width) <= 1e-7 &&
    Math.abs(footprint.height - size.height) <= 1e-7
  ) {
    return { x: slotX, y: slotY };
  }
  return {
    x: slotX + (footprint.width - size.width) / 2,
    y: slotY + (footprint.height - size.height) / 2,
  };
}

/**
 * Computes the responsive position and size of `child` when its parent frame
 * resizes from `oldParentSize` to `newParentSize`.
 */
export function computeConstrainedChildGeometry(
  child: SceneNode,
  oldParentSize: Size,
  newParentSize: Size,
): { readonly position: Vec2; readonly size: Size } {
  const constraints = child.constraints ?? DEFAULT_NODE_CONSTRAINTS;
  const h: ConstraintHorizontal = constraints.horizontal ?? 'left';
  const v: ConstraintVertical = constraints.vertical ?? 'top';

  let nextX = child.position.x;
  let nextW = child.size.width;
  if (oldParentSize.width > EPSILON && Math.abs(newParentSize.width - oldParentSize.width) > EPSILON) {
    const dw = newParentSize.width - oldParentSize.width;
    switch (h) {
      case 'left':
        break;
      case 'right':
        nextX = child.position.x + dw;
        break;
      case 'left-right': {
        const rightMargin = oldParentSize.width - (child.position.x + child.size.width);
        nextW = Math.max(MIN_LAYOUT_SIZE, newParentSize.width - child.position.x - rightMargin);
        break;
      }
      case 'center': {
        const oldCenterOffset = child.position.x + child.size.width / 2 - oldParentSize.width / 2;
        nextX = newParentSize.width / 2 + oldCenterOffset - child.size.width / 2;
        break;
      }
      case 'scale': {
        const ratioX = newParentSize.width / oldParentSize.width;
        nextX = child.position.x * ratioX;
        nextW = Math.max(MIN_LAYOUT_SIZE, child.size.width * ratioX);
        break;
      }
    }
  }

  let nextY = child.position.y;
  let nextH = child.size.height;
  if (oldParentSize.height > EPSILON && Math.abs(newParentSize.height - oldParentSize.height) > EPSILON) {
    const dh = newParentSize.height - oldParentSize.height;
    switch (v) {
      case 'top':
        break;
      case 'bottom':
        nextY = child.position.y + dh;
        break;
      case 'top-bottom': {
        const bottomMargin = oldParentSize.height - (child.position.y + child.size.height);
        nextH = Math.max(MIN_LAYOUT_SIZE, newParentSize.height - child.position.y - bottomMargin);
        break;
      }
      case 'center': {
        const oldCenterOffset = child.position.y + child.size.height / 2 - oldParentSize.height / 2;
        nextY = newParentSize.height / 2 + oldCenterOffset - child.size.height / 2;
        break;
      }
      case 'scale': {
        const ratioY = newParentSize.height / oldParentSize.height;
        nextY = child.position.y * ratioY;
        nextH = Math.max(MIN_LAYOUT_SIZE, child.size.height * ratioY);
        break;
      }
    }
  }

  return {
    position: { x: nextX, y: nextY },
    size: { width: clampWidth(child, nextW), height: clampHeight(child, nextH) },
  };
}

/**
 * Applies responsive constraints to direct children of `frameId` when `frameId`'s
 * size changes from `oldSize` to `newSize`.
 * - For non-Auto-Layout frames, applies to all direct children.
 * - For Auto-Layout frames, applies only to `layoutPositioning === 'absolute'` children.
 * Recursively propagates if a constrained child is itself a nested frame whose size changed.
 */
export function collectConstraintResizeWrites(
  view: Record<NodeId, SceneNode>,
  frameId: NodeId,
  oldSize: Size,
  newSize: Size,
): Map<NodeId, SceneNode> {
  const writes = new Map<NodeId, SceneNode>();
  if (
    Math.abs(oldSize.width - newSize.width) <= EPSILON &&
    Math.abs(oldSize.height - newSize.height) <= EPSILON
  ) {
    return writes;
  }

  const visitFrame = (parentId: NodeId, prevSize: Size, nextSize: Size): void => {
    const parent = view[parentId];
    if (parent === undefined || parent.type !== 'frame') return;
    const isAuto = isAutoLayoutFrame(parent);

    for (const childId of parent.children) {
      const child = view[childId];
      if (child === undefined) continue;
      if (isAuto && (child.layoutPositioning ?? 'auto') !== 'absolute') continue;

      const geo = computeConstrainedChildGeometry(child, prevSize, nextSize);
      const posChanged =
        Math.abs(geo.position.x - child.position.x) > EPSILON ||
        Math.abs(geo.position.y - child.position.y) > EPSILON;
      const sizeChanged =
        Math.abs(geo.size.width - child.size.width) > EPSILON ||
        Math.abs(geo.size.height - child.size.height) > EPSILON;

      if (!posChanged && !sizeChanged) continue;

      const prevChildSize = child.size;
      let updated: SceneNode;
      if (sizeChanged && child.type === 'path' && prevChildSize.width > EPSILON && prevChildSize.height > EPSILON) {
        const sx = geo.size.width / prevChildSize.width;
        const sy = geo.size.height / prevChildSize.height;
        const scaledContours: PathContour[] = child.contours.map((contour) => ({
          closed: contour.closed,
          points: contour.points.map((pt) => ({
            x: pt.x * sx,
            y: pt.y * sy,
            ...(pt.handleIn === undefined
              ? {}
              : { handleIn: { x: pt.handleIn.x * sx, y: pt.handleIn.y * sy } }),
            ...(pt.handleOut === undefined
              ? {}
              : { handleOut: { x: pt.handleOut.x * sx, y: pt.handleOut.y * sy } }),
          })),
        }));
        updated = withPathMirrors({
          ...child,
          ...(posChanged ? { position: geo.position } : {}),
          size: geo.size,
          contours: scaledContours,
        });
      } else {
        updated = {
          ...child,
          ...(posChanged ? { position: geo.position } : {}),
          ...(sizeChanged ? { size: geo.size } : {}),
        } as SceneNode;
      }
      view[childId] = updated;
      writes.set(childId, updated);

      if (sizeChanged && updated.type === 'frame') {
        visitFrame(childId, prevChildSize, geo.size);
      }
    }
  };

  visitFrame(frameId, oldSize, newSize);
  return writes;
}

interface MutableFlowItem {
  id: NodeId;
  node: SceneNode;
  width: number;
  height: number;
  baseWidth: number;
  baseHeight: number;
  footprint: Size;
  baseFootprint: Size;
  hSizing: LayoutSizing;
  vSizing: LayoutSizing;
  stretchedW: boolean;
  stretchedH: boolean;
}

interface FlowLine {
  readonly items: readonly MutableFlowItem[];
  readonly primarySpan: number;
  readonly counterSpan: number;
}

function resolveChildBaseSize(child: SceneNode, parent: FrameNode): Size {
  const hSizing = effectiveHorizontalSizing(child, parent);
  const vSizing = effectiveVerticalSizing(child, parent);
  const rawW =
    hSizing !== 'hug' && child.layoutBaseSize?.width !== undefined
      ? child.layoutBaseSize.width
      : child.size.width;
  const rawH =
    vSizing !== 'hug' && child.layoutBaseSize?.height !== undefined
      ? child.layoutBaseSize.height
      : child.size.height;
  return {
    width: clampWidth(child, rawW),
    height: clampHeight(child, rawH),
  };
}

function estimateTextHeightForWidth(
  node: Extract<SceneNode, { type: 'text' }>,
  width: number,
  textMeasure?: AutoLayoutTextMeasure,
): number {
  const approxGlyphWidth = Math.max(1, node.fontSize * 0.55);
  const measure = (run: string): number =>
    textMeasure?.(node, run) ?? segmentGraphemes(run).length * approxGlyphWidth;
  const laid = layoutText({
    text: node.text,
    fontSize: node.fontSize,
    lineHeight: node.lineHeight,
    autoSize: 'auto-height',
    boxSize: { width: Math.max(1, width), height: node.size.height },
    letterSpacing: node.letterSpacing,
    paragraphSpacing: node.paragraphSpacing,
    textTransform: node.textTransform,
    verticalAlign: node.verticalAlign,
    verticalTrim: node.verticalTrim,
    textDirection: node.textDirection,
    measure,
  });
  return laid.fittedSize.height;
}

function estimateTextWidthForHug(
  node: Extract<SceneNode, { type: 'text' }>,
  textMeasure: AutoLayoutTextMeasure,
): number {
  const approxGlyphWidth = Math.max(1, node.fontSize * 0.55);
  const measure = (run: string): number =>
    textMeasure(node, run) ?? segmentGraphemes(run).length * approxGlyphWidth;
  const laid = layoutText({
    text: node.text,
    fontSize: node.fontSize,
    lineHeight: node.lineHeight,
    autoSize: 'auto-width',
    boxSize: { width: Math.max(1, node.size.width), height: Math.max(1, node.size.height) },
    letterSpacing: node.letterSpacing,
    paragraphSpacing: node.paragraphSpacing,
    textTransform: node.textTransform,
    verticalAlign: node.verticalAlign,
    verticalTrim: node.verticalTrim,
    textDirection: node.textDirection,
    measure,
  });
  return laid.fittedSize.width;
}

/**
 * W3C CSS Flexbox §9.7 / Figma Auto Layout v5 iterative Freeze-Violations solver
 * for distributing `availableSpace` across `fillItems` on the primary axis while
 * strictly respecting each item's `minWidth`/`maxWidth`/`minHeight`/`maxHeight`
 * and rotation footprint.
 *
 * When a `Fill` item hits its min or max constraint, it is frozen at its clamped
 * size and the remaining free space is redistributed among the remaining unfrozen
 * `Fill` items so sibling `Fill` items never leave dead space or overflow.
 */
function resolvePrimaryFillItems(
  allLineItems: readonly MutableFlowItem[],
  fillItems: readonly MutableFlowItem[],
  availablePrimary: number,
  gap: number,
  isHorizontal: boolean,
  textMeasure?: AutoLayoutTextMeasure,
): void {
  if (fillItems.length === 0) return;

  const totalGaps = Math.max(0, allLineItems.length - 1) * gap;
  const nonFillSpan = allLineItems
    .filter((it) => (isHorizontal ? it.hSizing !== 'fill' : it.vSizing !== 'fill'))
    .reduce((acc, it) => acc + (isHorizontal ? it.footprint.width : it.footprint.height), 0);

  const totalAvailableForFills = Math.max(0, availablePrimary - nonFillSpan - totalGaps);
  const frozen = new Set<NodeId>();
  let frozenSpanSum = 0;

  const applyItemPrimaryShare = (it: MutableFlowItem, targetPrimarySpan: number): number => {
    const share = Math.max(MIN_LAYOUT_SIZE, targetPrimarySpan);
    if (isHorizontal) {
      const sized = applyVisualSpanToSize(
        { width: it.baseWidth, height: it.baseHeight },
        it.node.rotation,
        share,
        undefined,
        'horizontal',
      );
      it.width = clampWidth(it.node, sized.width);
      it.height = clampHeight(it.node, sized.height);
      if (
        it.node.type === 'text' &&
        it.vSizing === 'hug' &&
        Math.abs(it.width - it.node.size.width) > EPSILON
      ) {
        it.height = clampHeight(
          it.node,
          estimateTextHeightForWidth(it.node, it.width, textMeasure),
        );
      }
    } else {
      const sized = applyVisualSpanToSize(
        { width: it.baseWidth, height: it.baseHeight },
        it.node.rotation,
        undefined,
        share,
        'vertical',
      );
      it.width = clampWidth(it.node, sized.width);
      it.height = clampHeight(it.node, sized.height);
    }
    it.footprint = childLayoutFootprint({ width: it.width, height: it.height }, it.node.rotation);
    return isHorizontal ? it.width : it.height;
  };

  for (let pass = 0; pass < fillItems.length; pass += 1) {
    const unfrozen = fillItems.filter((it) => !frozen.has(it.id));
    if (unfrozen.length === 0) break;

    const remaining = Math.max(0, totalAvailableForFills - frozenSpanSum);
    const totalWeight = unfrozen.reduce((sum, it) => sum + effectiveLayoutGrow(it.node), 0);

    let anyNewlyFrozen = false;
    // Check for min/max violations among unfrozen items under proportional weights
    const violations: Array<{ item: MutableFlowItem; actualSpan: number; diff: number }> = [];
    for (const it of unfrozen) {
      const weightShare =
        totalWeight > EPSILON
          ? Math.max(MIN_LAYOUT_SIZE, (remaining * effectiveLayoutGrow(it.node)) / totalWeight)
          : Math.max(MIN_LAYOUT_SIZE, remaining / unfrozen.length);
      const actualSpan = applyItemPrimaryShare(it, weightShare);
      const diff = actualSpan - weightShare;
      if (Math.abs(diff) > EPSILON) {
        violations.push({ item: it, actualSpan, diff });
      }
    }

    if (violations.length === 0) {
      break;
    }

    // Freeze items that hit a min bound (diff > 0) first if both min & max violated,
    // matching W3C CSS Flexbox §9.7 Resolve Flexible Lengths.
    const minViolations = violations.filter((v) => v.diff > EPSILON);
    const maxViolations = violations.filter((v) => v.diff < -EPSILON);
    const toFreeze =
      minViolations.length > 0 && maxViolations.length > 0
        ? minViolations
        : violations;

    for (const v of toFreeze) {
      frozen.add(v.item.id);
      frozenSpanSum += v.actualSpan;
      anyNewlyFrozen = true;
    }

    if (!anyNewlyFrozen) break;
  }
}

/**
 * Applies Elementor-style percentage (`'percent'`) sizing along the primary axis
 * for a single solved line. Subtracts the line's inter-item gaps from
 * `availablePrimary` so e.g. `50% + 50%` or `33% + 67%` with `gap: 20` fit the
 * container cleanly with zero horizontal overflow.
 *
 * When `allowFlexShrink` is true (non-wrapping Row/Column) and total requested
 * percentage widths exceed the remaining space, runs W3C CSS Flexbox §9.7
 * proportional flex-shrink (with min/max freeze loop) so e.g. `50% + 100%`
 * cleanly resolves to `1/3 + 2/3` instead of overflowing off the artboard.
 */
function applyPrimaryPercentSizing(
  lineItems: readonly MutableFlowItem[],
  availablePrimary: number,
  gap: number,
  isHorizontal: boolean,
  textMeasure?: AutoLayoutTextMeasure,
  allowFlexShrink = true,
): void {
  const percentItems = lineItems.filter((it) =>
    isHorizontal ? it.hSizing === 'percent' : it.vSizing === 'percent',
  );
  if (percentItems.length === 0) return;

  const totalGaps = Math.max(0, lineItems.length - 1) * gap;
  const usable = Math.max(0, availablePrimary - totalGaps);
  const nonFlexSpan = lineItems
    .filter((it) => {
      const sizing = isHorizontal ? it.hSizing : it.vSizing;
      return sizing !== 'percent' && sizing !== 'fill';
    })
    .reduce((acc, it) => acc + (isHorizontal ? it.footprint.width : it.footprint.height), 0);
  const availForPercent = Math.max(0, usable - nonFlexSpan);

  const requestedSpans = new Map<NodeId, number>();
  let totalRequested = 0;
  for (const it of percentItems) {
    const pct = isHorizontal ? effectiveWidthPercent(it.node) : effectiveHeightPercent(it.node);
    const req = Math.max(MIN_LAYOUT_SIZE, (usable * pct) / 100);
    requestedSpans.set(it.id, req);
    totalRequested += req;
  }

  const applyItemSpan = (it: MutableFlowItem, targetSpan: number): number => {
    const share = Math.max(MIN_LAYOUT_SIZE, targetSpan);
    if (isHorizontal) {
      const sized = applyVisualSpanToSize(
        { width: it.width, height: it.height },
        it.node.rotation,
        share,
        undefined,
        'horizontal',
      );
      it.width = clampWidth(it.node, sized.width);
      it.height = clampHeight(it.node, sized.height);
      if (
        it.node.type === 'text' &&
        it.vSizing === 'hug' &&
        Math.abs(it.width - it.node.size.width) > EPSILON
      ) {
        it.height = clampHeight(
          it.node,
          estimateTextHeightForWidth(it.node, it.width, textMeasure),
        );
      }
    } else {
      const sized = applyVisualSpanToSize(
        { width: it.width, height: it.height },
        it.node.rotation,
        undefined,
        share,
        'vertical',
      );
      it.width = clampWidth(it.node, sized.width);
      it.height = clampHeight(it.node, sized.height);
    }
    it.footprint = childLayoutFootprint({ width: it.width, height: it.height }, it.node.rotation);
    return isHorizontal ? it.width : it.height;
  };

  if (allowFlexShrink && totalRequested > availForPercent + EPSILON && availForPercent > EPSILON) {
    const frozen = new Set<NodeId>();
    let frozenSpanSum = 0;

    for (let pass = 0; pass < percentItems.length; pass += 1) {
      const unfrozen = percentItems.filter((it) => !frozen.has(it.id));
      if (unfrozen.length === 0) break;

      const remaining = Math.max(0, availForPercent - frozenSpanSum);
      const unfrozenReqSum = unfrozen.reduce(
        (acc, it) => acc + (requestedSpans.get(it.id) ?? 0),
        0,
      );

      let anyNewlyFrozen = false;
      const violations: Array<{ item: MutableFlowItem; actualSpan: number; diff: number }> = [];
      for (const it of unfrozen) {
        const req = requestedSpans.get(it.id) ?? MIN_LAYOUT_SIZE;
        const share =
          unfrozenReqSum > EPSILON
            ? Math.max(MIN_LAYOUT_SIZE, (remaining * req) / unfrozenReqSum)
            : Math.max(MIN_LAYOUT_SIZE, remaining / unfrozen.length);
        const actualSpan = applyItemSpan(it, share);
        const diff = actualSpan - share;
        if (Math.abs(diff) > EPSILON) {
          violations.push({ item: it, actualSpan, diff });
        }
      }

      if (violations.length === 0) break;

      const minViolations = violations.filter((v) => v.diff > EPSILON);
      const maxViolations = violations.filter((v) => v.diff < -EPSILON);
      const toFreeze =
        minViolations.length > 0 && maxViolations.length > 0 ? minViolations : violations;

      for (const v of toFreeze) {
        frozen.add(v.item.id);
        frozenSpanSum += v.actualSpan;
        anyNewlyFrozen = true;
      }
      if (!anyNewlyFrozen) break;
    }
    return;
  }

  for (const it of percentItems) {
    applyItemSpan(it, requestedSpans.get(it.id) ?? MIN_LAYOUT_SIZE);
  }
}

/** Solved placement of one in-flow child inside a 2D CSS Grid container. */
export interface SolvedGridPlacement {
  readonly id: NodeId;
  readonly node: SceneNode;
  readonly col: number;
  readonly row: number;
  readonly colSpan: number;
  readonly rowSpan: number;
  readonly cellX: number;
  readonly cellY: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly slotX: number;
  readonly slotY: number;
  readonly width: number;
  readonly height: number;
  readonly baseWidth: number;
  readonly baseHeight: number;
  readonly footprint: Size;
  readonly hSizing: LayoutSizing;
  readonly vSizing: LayoutSizing;
  readonly stretchedW: boolean;
  readonly stretchedH: boolean;
}

/** Complete 2D Grid track solution shared by intrinsic sizing, layout placement, and on-canvas handles. */
export interface SolvedGridLayout {
  readonly cols: number;
  readonly rowCount: number;
  readonly colWidth: number;
  readonly rowHeights: readonly number[];
  readonly rowTops: readonly number[];
  readonly totalContentWidth: number;
  readonly totalContentHeight: number;
  readonly placements: readonly SolvedGridPlacement[];
}

/**
 * Pure 2D CSS Grid solver (`layoutMode === 'grid'`) with auto-placement occupancy
 * matrix, `gridColumnSpan` / `gridRowSpan` Bento spanning, exact trailing-row
 * column alignment, `Hug` height, `%` sizing, and `min/max` clamping.
 */
export function solveGridLayout(
  frame: FrameNode,
  inFlowNodes: readonly SceneNode[],
  frameHSizing: LayoutSizing,
  frameVSizing: LayoutSizing,
  innerWidth: number,
  innerHeight: number,
  gap: number,
  rowGap: number,
  padLeft: number,
  padTop: number,
  textMeasure?: AutoLayoutTextMeasure,
): SolvedGridLayout {
  const cols = effectiveGridColumns(frame);
  const primaryAlign: LayoutPrimaryAlign = frame.primaryAxisAlignItems ?? 'start';
  const counterAlign: LayoutCounterAlign = frame.counterAxisAlignItems ?? 'start';

  // Step 1: Build raw items and run CSS Grid auto-placement (dense=false, row-major)
  const occupied: boolean[][] = [];
  const ensureRow = (r: number): boolean[] => {
    while (occupied.length <= r) {
      occupied.push(new Array<boolean>(cols).fill(false));
    }
    return occupied[r]!;
  };

  interface RawGridEntry {
    item: MutableFlowItem;
    col: number;
    row: number;
    colSpan: number;
    rowSpan: number;
  }

  const entries: RawGridEntry[] = [];
  let maxRowUsed = 0;

  for (const node of inFlowNodes) {
    const hSizing = effectiveHorizontalSizing(node, frame);
    const vSizing = effectiveVerticalSizing(node, frame);
    const baseSize = resolveChildBaseSize(node, frame);
    const huggedTextW =
      node.type === 'text' &&
      textMeasure !== undefined &&
      hSizing !== 'fill' &&
      hSizing !== 'percent' &&
      (hSizing === 'hug' || node.autoSize === 'auto-width')
        ? estimateTextWidthForHug(node, textMeasure)
        : node.size.width;
    const initW =
      hSizing === 'hug'
        ? clampWidth(node, huggedTextW)
        : hSizing === 'fill' || hSizing === 'percent' || node.layoutBaseSize?.width !== undefined
          ? baseSize.width
          : clampWidth(node, huggedTextW);
    const initH =
      vSizing === 'hug'
        ? clampHeight(node, node.size.height)
        : vSizing === 'fill' || vSizing === 'percent' || node.layoutBaseSize?.height !== undefined
          ? baseSize.height
          : clampHeight(node, node.size.height);
    const item: MutableFlowItem = {
      id: node.id,
      node,
      width: initW,
      height: initH,
      baseWidth: baseSize.width,
      baseHeight: baseSize.height,
      footprint: childLayoutFootprint({ width: initW, height: initH }, node.rotation),
      baseFootprint: childLayoutFootprint(baseSize, node.rotation),
      hSizing,
      vSizing,
      stretchedW: false,
      stretchedH: false,
    };

    const colSpan = effectiveGridColumnSpan(node, cols);
    const rowSpan = effectiveGridRowSpan(node);

    let placedRow = 0;
    let placedCol = 0;
    let found = false;
    for (let r = 0; !found; r += 1) {
      for (let c = 0; c <= cols - colSpan; c += 1) {
        let fits = true;
        for (let dr = 0; dr < rowSpan && fits; dr += 1) {
          const occRow = ensureRow(r + dr);
          for (let dc = 0; dc < colSpan; dc += 1) {
            if (occRow[c + dc]) {
              fits = false;
              break;
            }
          }
        }
        if (fits) {
          placedRow = r;
          placedCol = c;
          found = true;
          for (let dr = 0; dr < rowSpan; dr += 1) {
            const occRow = ensureRow(r + dr);
            for (let dc = 0; dc < colSpan; dc += 1) {
              occRow[c + dc] = true;
            }
          }
          break;
        }
      }
    }

    maxRowUsed = Math.max(maxRowUsed, placedRow + rowSpan);
    entries.push({ item, col: placedCol, row: placedRow, colSpan, rowSpan });
  }

  const explicitRows =
    frame.gridRows !== undefined && Number.isFinite(frame.gridRows) && frame.gridRows >= 1
      ? Math.round(frame.gridRows)
      : 0;
  const rowCount = Math.max(maxRowUsed, explicitRows, inFlowNodes.length > 0 ? 1 : 0);

  // Step 2: Solve column track width
  let colWidth: number;
  if (frameHSizing === 'hug') {
    let naturalCol = MIN_LAYOUT_SIZE;
    for (const e of entries) {
      const perCol = Math.max(
        MIN_LAYOUT_SIZE,
        (e.item.baseFootprint.width - (e.colSpan - 1) * gap) / e.colSpan,
      );
      if (perCol > naturalCol) naturalCol = perCol;
    }
    colWidth = naturalCol;
  } else {
    colWidth = Math.max(MIN_LAYOUT_SIZE, (innerWidth - Math.max(0, cols - 1) * gap) / cols);
  }

  // Step 3: Solve item widths within their spanned column track(s) (and wrap text height)
  for (const e of entries) {
    const cellW = Math.max(MIN_LAYOUT_SIZE, e.colSpan * colWidth + (e.colSpan - 1) * gap);
    const it = e.item;
    const effCounterAlign: LayoutCounterAlign =
      it.node.layoutAlignSelf !== undefined && it.node.layoutAlignSelf !== 'auto'
        ? it.node.layoutAlignSelf
        : counterAlign;

    let targetW: number | undefined;
    if (it.hSizing === 'percent') {
      targetW = Math.max(MIN_LAYOUT_SIZE, (cellW * effectiveWidthPercent(it.node)) / 100);
    } else if (
      it.hSizing === 'fill' ||
      (it.hSizing !== 'hug' && it.node.layoutSizingHorizontal === undefined)
    ) {
      targetW = cellW;
    } else if (
      e.colSpan > 1 &&
      it.hSizing !== 'hug' &&
      it.node.layoutSizingHorizontal !== 'fixed'
    ) {
      targetW = cellW;
    }

    if (targetW !== undefined) {
      it.stretchedW = true;
      const sized = applyVisualSpanToSize(
        { width: it.baseWidth, height: it.baseHeight },
        it.node.rotation,
        targetW,
        undefined,
        'horizontal',
      );
      it.width = clampWidth(it.node, sized.width);
      it.height = clampHeight(it.node, sized.height);
      if (
        it.node.type === 'text' &&
        it.vSizing === 'hug' &&
        Math.abs(it.width - it.node.size.width) > EPSILON
      ) {
        it.height = clampHeight(
          it.node,
          estimateTextHeightForWidth(it.node, it.width, textMeasure),
        );
      }
      it.footprint = childLayoutFootprint({ width: it.width, height: it.height }, it.node.rotation);
    }
  }

  // Step 4: Solve row track heights (single-row natural max, then multi-row span distribution)
  const rowHeights = new Array<number>(rowCount).fill(0);
  const itemRowFloor = (e: RawGridEntry): number => {
    if (frameVSizing !== 'hug' && e.item.vSizing === 'fill') {
      return clampHeight(e.item.node, MIN_LAYOUT_SIZE);
    }
    const effAlign: LayoutCounterAlign =
      e.item.node.layoutAlignSelf !== undefined && e.item.node.layoutAlignSelf !== 'auto'
        ? e.item.node.layoutAlignSelf
        : counterAlign;
    if (
      Math.abs(e.item.node.rotation) > 1e-7 &&
      (e.item.vSizing === 'fill' || effAlign === 'stretch')
    ) {
      return e.item.height;
    }
    return e.item.footprint.height;
  };
  for (const e of entries) {
    if (e.rowSpan === 1) {
      rowHeights[e.row] = Math.max(rowHeights[e.row]!, itemRowFloor(e));
    }
  }
  for (const e of entries) {
    if (e.rowSpan > 1) {
      let spanSum = (e.rowSpan - 1) * rowGap;
      for (let dr = 0; dr < e.rowSpan; dr += 1) {
        spanSum += rowHeights[e.row + dr]!;
      }
      const deficit = itemRowFloor(e) - spanSum;
      if (deficit > EPSILON) {
        const addPerRow = deficit / e.rowSpan;
        for (let dr = 0; dr < e.rowSpan; dr += 1) {
          rowHeights[e.row + dr] = rowHeights[e.row + dr]! + addPerRow;
        }
      }
    }
  }
  for (let r = 0; r < rowCount; r += 1) {
    if (rowHeights[r]! < MIN_LAYOUT_SIZE) rowHeights[r] = MIN_LAYOUT_SIZE;
  }

  // If container height is fixed/fill and either explicit gridRows is set OR items fill vertically,
  // distribute remaining innerHeight evenly across rows.
  if (frameVSizing !== 'hug' && rowCount > 0) {
    const totalRowGaps = Math.max(0, rowCount - 1) * rowGap;
    const anyVerticalFill =
      explicitRows > 0 ||
      entries.some((e) => {
        const effCounterAlign: LayoutCounterAlign =
          e.item.node.layoutAlignSelf !== undefined && e.item.node.layoutAlignSelf !== 'auto'
            ? e.item.node.layoutAlignSelf
            : counterAlign;
        return e.item.vSizing === 'fill' || effCounterAlign === 'stretch';
      });
    if (anyVerticalFill) {
      const equalRowH = Math.max(MIN_LAYOUT_SIZE, (innerHeight - totalRowGaps) / rowCount);
      for (let r = 0; r < rowCount; r += 1) {
        rowHeights[r] = Math.max(rowHeights[r]!, equalRowH);
      }
    }
  }

  // Step 5: Compute row top positions & stretch/align each item within its cell
  const rowTops: number[] = [];
  let cursorY = padTop;
  for (let r = 0; r < rowCount; r += 1) {
    rowTops.push(cursorY);
    cursorY += rowHeights[r]! + (r + 1 < rowCount ? rowGap : 0);
  }
  const totalContentWidth = cols * colWidth + Math.max(0, cols - 1) * gap;
  const totalContentHeight =
    rowHeights.reduce((acc, h) => acc + h, 0) + Math.max(0, rowCount - 1) * rowGap;

  const placements: SolvedGridPlacement[] = entries.map((e) => {
    const it = e.item;
    const cellX = padLeft + e.col * (colWidth + gap);
    const cellY = rowTops[e.row] ?? padTop;
    const cellWidth = Math.max(MIN_LAYOUT_SIZE, e.colSpan * colWidth + (e.colSpan - 1) * gap);
    let cellHeight = (e.rowSpan - 1) * rowGap;
    for (let dr = 0; dr < e.rowSpan; dr += 1) {
      cellHeight += rowHeights[e.row + dr] ?? MIN_LAYOUT_SIZE;
    }
    cellHeight = Math.max(MIN_LAYOUT_SIZE, cellHeight);

    const effCounterAlign: LayoutCounterAlign =
      it.node.layoutAlignSelf !== undefined && it.node.layoutAlignSelf !== 'auto'
        ? it.node.layoutAlignSelf
        : counterAlign;

    let targetH: number | undefined;
    if (it.vSizing === 'percent') {
      targetH = Math.max(MIN_LAYOUT_SIZE, (cellHeight * effectiveHeightPercent(it.node)) / 100);
    } else if (
      it.vSizing === 'fill' ||
      e.rowSpan > 1 ||
      (effCounterAlign === 'stretch' && it.vSizing !== 'hug')
    ) {
      targetH = cellHeight;
    }

    if (targetH !== undefined) {
      it.stretchedH = true;
      const sized = applyVisualSpanToSize(
        { width: it.width, height: it.height },
        it.node.rotation,
        undefined,
        targetH,
        'horizontal',
      );
      it.width = clampWidth(it.node, sized.width);
      it.height = clampHeight(it.node, sized.height);
      it.footprint = childLayoutFootprint({ width: it.width, height: it.height }, it.node.rotation);
    }

    let offsetX = 0;
    if (primaryAlign === 'center') {
      offsetX = (cellWidth - it.footprint.width) / 2;
    } else if (primaryAlign === 'end') {
      offsetX = cellWidth - it.footprint.width;
    }

    let offsetY = 0;
    if (effCounterAlign === 'center') {
      offsetY = (cellHeight - it.footprint.height) / 2;
    } else if (effCounterAlign === 'end') {
      offsetY = cellHeight - it.footprint.height;
    }

    return {
      id: it.id,
      node: it.node,
      col: e.col,
      row: e.row,
      colSpan: e.colSpan,
      rowSpan: e.rowSpan,
      cellX,
      cellY,
      cellWidth,
      cellHeight,
      slotX: cellX + offsetX,
      slotY: cellY + offsetY,
      width: it.width,
      height: it.height,
      baseWidth: it.baseWidth,
      baseHeight: it.baseHeight,
      footprint: it.footprint,
      hSizing: it.hSizing,
      vSizing: it.vSizing,
      stretchedW: it.stretchedW,
      stretchedH: it.stretchedH,
    };
  });

  return {
    cols,
    rowCount,
    colWidth,
    rowHeights,
    rowTops,
    totalContentWidth,
    totalContentHeight,
    placements,
  };
}

/**
 * Builds solved `FlowLine`s for `frame` given `innerWidth` and `innerHeight`.
 * Shared by both `computeAutoLayoutIntrinsicSize` and `layoutFrameChildren` so
 * intrinsic size measurement and final child placement never diverge.
 */
function buildSolvedFlowLines(
  frame: FrameNode,
  inFlowNodes: readonly SceneNode[],
  frameHSizing: LayoutSizing,
  frameVSizing: LayoutSizing,
  innerWidth: number,
  innerHeight: number,
  gap: number,
  crossGap: number,
  counterAlign: LayoutCounterAlign,
  textMeasure?: AutoLayoutTextMeasure,
): FlowLine[] {
  const mode = frame.layoutMode ?? 'none';
  const isHorizontal = mode === 'horizontal' || mode === 'wrap';

  const rawItems: MutableFlowItem[] = inFlowNodes.map((node) => {
    const hSizing = effectiveHorizontalSizing(node, frame);
    const vSizing = effectiveVerticalSizing(node, frame);
    const baseSize = resolveChildBaseSize(node, frame);
    const huggedTextW =
      node.type === 'text' &&
      textMeasure !== undefined &&
      hSizing !== 'fill' &&
      hSizing !== 'percent' &&
      (hSizing === 'hug' || node.autoSize === 'auto-width')
        ? estimateTextWidthForHug(node, textMeasure)
        : node.size.width;
    const initW =
      hSizing === 'hug'
        ? clampWidth(node, huggedTextW)
        : hSizing === 'fill' || hSizing === 'percent' || node.layoutBaseSize?.width !== undefined
          ? baseSize.width
          : clampWidth(node, huggedTextW);
    const initH =
      vSizing === 'hug'
        ? clampHeight(node, node.size.height)
        : vSizing === 'fill' || vSizing === 'percent' || node.layoutBaseSize?.height !== undefined
          ? baseSize.height
          : clampHeight(node, node.size.height);
    return {
      id: node.id,
      node,
      width: initW,
      height: initH,
      baseWidth: baseSize.width,
      baseHeight: baseSize.height,
      footprint: childLayoutFootprint({ width: initW, height: initH }, node.rotation),
      baseFootprint: childLayoutFootprint(baseSize, node.rotation),
      hSizing,
      vSizing,
      stretchedW: false,
      stretchedH: false,
    };
  });

  const itemEffectiveCounterAlign = (it: { readonly node: SceneNode }): LayoutCounterAlign => {
    const self = it.node.layoutAlignSelf;
    return self !== undefined && self !== 'auto' ? self : counterAlign;
  };

  const lines: FlowLine[] = [];

  if (mode === 'wrap') {
    const rawLines: MutableFlowItem[][] = [];
    let currentLine: MutableFlowItem[] = [];

    const candidateLineFits = (line: readonly MutableFlowItem[]): boolean => {
      if (line.length <= 1 || frameHSizing === 'hug') return true;
      const lineGaps = (line.length - 1) * gap;
      const usable = Math.max(0, innerWidth - lineGaps);
      let requiredSpan = 0;
      for (const it of line) {
        if (it.hSizing === 'percent') {
          const pct = effectiveWidthPercent(it.node);
          requiredSpan += clampWidth(it.node, Math.max(MIN_LAYOUT_SIZE, (usable * pct) / 100));
        } else if (it.hSizing === 'fill') {
          requiredSpan += it.baseFootprint.width;
        } else {
          requiredSpan += it.footprint.width;
        }
      }
      return requiredSpan <= usable + EPSILON;
    };

    for (const item of rawItems) {
      if (currentLine.length === 0) {
        currentLine = [item];
      } else if (candidateLineFits([...currentLine, item])) {
        currentLine.push(item);
      } else {
        rawLines.push(currentLine);
        currentLine = [item];
      }
    }
    if (currentLine.length > 0) rawLines.push(currentLine);

    // Step 1: Resolve horizontal 'percent' and 'fill' widths per line
    const lineBaseCrossSpans: number[] = [];
    for (const items of rawLines) {
      if (frameHSizing !== 'hug') {
        applyPrimaryPercentSizing(items, innerWidth, gap, true, textMeasure, false);
      }
      const fillItems = frameHSizing === 'hug' ? [] : items.filter((it) => it.hSizing === 'fill');
      if (fillItems.length > 0) {
        resolvePrimaryFillItems(items, fillItems, innerWidth, gap, true, textMeasure);
      }
      const lineCrossSpan = items.reduce((m, it) => Math.max(m, it.height), 0);
      lineBaseCrossSpans.push(lineCrossSpan);
    }

    // Step 2: Distribute container innerHeight across lines when vertical fill/stretch applies,
    // using a freeze-loop so lines clamped by child minHeight/maxHeight redistribute leftover height.
    const lineHasFill = rawLines.map((items) => items.some((it) => it.vSizing === 'fill'));
    const totalCrossGaps = Math.max(0, rawLines.length - 1) * crossGap;
    const nonFillCrossSum = lineBaseCrossSpans.reduce(
      (acc, span, idx) => acc + (lineHasFill[idx] ? 0 : span),
      0,
    );
    const totalAvailForFillLines = Math.max(0, innerHeight - nonFillCrossSum - totalCrossGaps);

    const solvedLineTargets = [...lineBaseCrossSpans];
    if (frameVSizing !== 'hug') {
      if (rawLines.length === 1) {
        solvedLineTargets[0] = Math.max(
          MIN_LAYOUT_SIZE,
          Math.max(lineBaseCrossSpans[0] ?? 0, innerHeight),
        );
      } else {
        const fillLineIndices = rawLines
          .map((_, idx) => idx)
          .filter((idx) => lineHasFill[idx]);
        const frozenLines = new Set<number>();
        let frozenLineHeightSum = 0;

        for (let pass = 0; pass < fillLineIndices.length; pass += 1) {
          const unfrozen = fillLineIndices.filter((idx) => !frozenLines.has(idx));
          if (unfrozen.length === 0) break;
          const share = Math.max(
            MIN_LAYOUT_SIZE,
            Math.max(0, totalAvailForFillLines - frozenLineHeightSum) / unfrozen.length,
          );
          let newlyFrozen = false;
          for (const idx of unfrozen) {
            const items = rawLines[idx]!;
            const baseCross = lineBaseCrossSpans[idx]!;
            const candidateLineCross = Math.max(MIN_LAYOUT_SIZE, Math.max(baseCross, share));
            // Measure actual line cross span after clamping fill items on this line
            let actualCross = 0;
            for (const it of items) {
              if (it.vSizing === 'fill') {
                const sized = applyVisualSpanToSize(
                  { width: it.width, height: it.height },
                  it.node.rotation,
                  undefined,
                  candidateLineCross,
                  'horizontal',
                );
                const cw = clampWidth(it.node, sized.width);
                const ch = clampHeight(it.node, sized.height);
                const fp = childLayoutFootprint({ width: cw, height: ch }, it.node.rotation);
                if (fp.height > actualCross) actualCross = fp.height;
              } else if (it.footprint.height > actualCross) {
                actualCross = it.footprint.height;
              }
            }
            solvedLineTargets[idx] = actualCross;
            if (Math.abs(actualCross - share) > EPSILON) {
              frozenLines.add(idx);
              frozenLineHeightSum += actualCross;
              newlyFrozen = true;
            }
          }
          if (!newlyFrozen) break;
        }
      }
    }

    for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx += 1) {
      const items = rawLines[lineIdx]!;
      const targetLineCross = Math.max(MIN_LAYOUT_SIZE, solvedLineTargets[lineIdx]!);

      for (const it of items) {
        const effCounterAlign = itemEffectiveCounterAlign(it);
        if (it.vSizing === 'percent' && frameVSizing !== 'hug') {
          const targetH = Math.max(
            MIN_LAYOUT_SIZE,
            (innerHeight * effectiveHeightPercent(it.node)) / 100,
          );
          const sized = applyVisualSpanToSize(
            { width: it.width, height: it.height },
            it.node.rotation,
            undefined,
            targetH,
            'horizontal',
          );
          it.width = clampWidth(it.node, sized.width);
          it.height = clampHeight(it.node, sized.height);
          it.footprint = childLayoutFootprint({ width: it.width, height: it.height }, it.node.rotation);
        } else if (it.vSizing === 'fill' || (effCounterAlign === 'stretch' && it.vSizing === 'fixed')) {
          it.stretchedH = true;
          const sized = applyVisualSpanToSize(
            { width: it.width, height: it.height },
            it.node.rotation,
            undefined,
            targetLineCross,
            'horizontal',
          );
          it.width = clampWidth(it.node, sized.width);
          it.height = clampHeight(it.node, sized.height);
          it.footprint = childLayoutFootprint({ width: it.width, height: it.height }, it.node.rotation);
        }
      }

      const finalPrimary =
        items.reduce((acc, it) => acc + it.footprint.width, 0) +
        Math.max(0, items.length - 1) * gap;
      const finalCross = items.reduce((m, it) => Math.max(m, it.footprint.height), 0);
      lines.push({
        items,
        primarySpan: finalPrimary,
        counterSpan: finalCross,
      });
    }
  } else {
    const primaryAvail = isHorizontal ? innerWidth : innerHeight;
    const counterAvail = isHorizontal ? innerHeight : innerWidth;
    const primaryFrameSizing = isHorizontal ? frameHSizing : frameVSizing;
    const counterFrameSizing = isHorizontal ? frameVSizing : frameHSizing;

    if (primaryFrameSizing !== 'hug') {
      applyPrimaryPercentSizing(rawItems, primaryAvail, gap, isHorizontal, textMeasure, true);
    }

    const fillPrimaryItems =
      primaryFrameSizing === 'hug'
        ? []
        : rawItems.filter((it) => (isHorizontal ? it.hSizing === 'fill' : it.vSizing === 'fill'));

    if (fillPrimaryItems.length > 0) {
      resolvePrimaryFillItems(
        rawItems,
        fillPrimaryItems,
        primaryAvail,
        gap,
        isHorizontal,
        textMeasure,
      );
    }

    // Compute cross-axis stretch target from unrotated local spans (never
    // rotated AABB footprints) plus any explicit frame minHeight/minWidth floor,
    // without feeding a Hug container's stale previous-pass counterAvail back
    // into stretch — preventing the Stretch+Rotation ratchet.
    const naturalCounterMax = rawItems.reduce(
      (m, it) => Math.max(m, isHorizontal ? it.height : it.width),
      0,
    );
    const [fPadTop, fPadRight, fPadBottom, fPadLeft] = resolveFramePadding(frame);
    const minCounterInner = isHorizontal
      ? frame.minHeight !== undefined && Number.isFinite(frame.minHeight)
        ? Math.max(0, frame.minHeight - fPadTop - fPadBottom)
        : 0
      : frame.minWidth !== undefined && Number.isFinite(frame.minWidth)
        ? Math.max(0, frame.minWidth - fPadLeft - fPadRight)
        : 0;
    const targetCounterSpan =
      counterFrameSizing === 'hug'
        ? Math.max(naturalCounterMax, minCounterInner)
        : Math.max(MIN_LAYOUT_SIZE, counterAvail);

    for (const it of rawItems) {
      const counterSizing = isHorizontal ? it.vSizing : it.hSizing;
      const effCounterAlign = itemEffectiveCounterAlign(it);
      if (counterSizing === 'percent' && counterFrameSizing !== 'hug') {
        const pct = isHorizontal ? effectiveHeightPercent(it.node) : effectiveWidthPercent(it.node);
        const pctSpan = Math.max(MIN_LAYOUT_SIZE, (counterAvail * pct) / 100);
        if (isHorizontal) {
          const sized = applyVisualSpanToSize(
            { width: it.width, height: it.height },
            it.node.rotation,
            undefined,
            pctSpan,
            'horizontal',
          );
          it.width = clampWidth(it.node, sized.width);
          it.height = clampHeight(it.node, sized.height);
        } else {
          const sized = applyVisualSpanToSize(
            { width: it.width, height: it.height },
            it.node.rotation,
            pctSpan,
            undefined,
            'vertical',
          );
          it.width = clampWidth(it.node, sized.width);
          it.height = clampHeight(it.node, sized.height);
          if (
            it.node.type === 'text' &&
            it.vSizing === 'hug' &&
            Math.abs(it.width - it.node.size.width) > EPSILON
          ) {
            it.height = clampHeight(
              it.node,
              estimateTextHeightForWidth(it.node, it.width, textMeasure),
            );
          }
        }
        it.footprint = childLayoutFootprint({ width: it.width, height: it.height }, it.node.rotation);
        continue;
      }

      const shouldStretch =
        counterSizing === 'fill' || (effCounterAlign === 'stretch' && counterSizing === 'fixed');
      if (shouldStretch && targetCounterSpan > 0) {
        if (isHorizontal) {
          it.stretchedH = true;
          const sized = applyVisualSpanToSize(
            { width: it.width, height: it.height },
            it.node.rotation,
            undefined,
            targetCounterSpan,
            'horizontal',
          );
          it.width = clampWidth(it.node, sized.width);
          it.height = clampHeight(it.node, sized.height);
        } else {
          it.stretchedW = true;
          const sized = applyVisualSpanToSize(
            { width: it.width, height: it.height },
            it.node.rotation,
            targetCounterSpan,
            undefined,
            'vertical',
          );
          it.width = clampWidth(it.node, sized.width);
          it.height = clampHeight(it.node, sized.height);
          if (
            it.node.type === 'text' &&
            it.vSizing === 'hug' &&
            Math.abs(it.width - it.node.size.width) > EPSILON
          ) {
            it.height = clampHeight(
              it.node,
              estimateTextHeightForWidth(it.node, it.width, textMeasure),
            );
          }
        }
        it.footprint = childLayoutFootprint({ width: it.width, height: it.height }, it.node.rotation);
      }
    }

    const primarySpan =
      rawItems.reduce(
        (acc, it) => acc + (isHorizontal ? it.footprint.width : it.footprint.height),
        0,
      ) +
      Math.max(0, rawItems.length - 1) * gap;
    const counterSpan =
      counterFrameSizing === 'hug'
        ? rawItems.reduce(
            (m, it) => Math.max(m, isHorizontal ? it.footprint.height : it.footprint.width),
            0,
          )
        : isHorizontal
          ? innerHeight
          : innerWidth;

    lines.push({
      items: rawItems,
      primarySpan,
      counterSpan,
    });
  }

  return lines;
}

/**
 * Pure intrinsic size calculation for an Auto Layout frame (`hug` axes).
 * Uses the unified `buildSolvedFlowLines` / `solveGridLayout` solver so `Fill`-width
 * text wrapping, 2D Grid tracks, min/max clamping, and rotated footprints never diverge.
 */
export function computeAutoLayoutIntrinsicSize(
  nodes: NodeMap,
  frame: FrameNode,
  variables: VariableMap = {},
  textMeasure?: AutoLayoutTextMeasure,
): Size {
  if (!isAutoLayoutFrame(frame)) return frame.size;
  const parent = frame.parent !== null ? nodes[frame.parent] : undefined;
  const hSizing = effectiveHorizontalSizing(frame, parent);
  const vSizing = effectiveVerticalSizing(frame, parent);
  if (hSizing !== 'hug' && vSizing !== 'hug') {
    return {
      width: clampWidth(frame, frame.size.width),
      height: clampHeight(frame, frame.size.height),
    };
  }

  const [padTop, padRight, padBottom, padLeft] = resolveFramePadding(frame, variables);
  const gap = resolveItemSpacing(frame, variables);
  const crossGap = resolveCounterAxisSpacing(frame, variables);
  const mode = frame.layoutMode;
  const counterAlign: LayoutCounterAlign = frame.counterAxisAlignItems ?? 'start';

  const orderedInFlow = frame.children
    .map((id) => nodes[id])
    .filter((child): child is SceneNode => isInFlowChild(child));
  const inFlow = frame.layoutReverse === true ? [...orderedInFlow].reverse() : orderedInFlow;

  if (inFlow.length === 0) {
    return {
      width: clampWidth(frame, frame.size.width),
      height: clampHeight(frame, frame.size.height),
    };
  }

  const clampedFrameW = clampWidth(frame, frame.size.width);
  const clampedFrameH = clampHeight(frame, frame.size.height);
  const innerWidth = hSizing === 'hug' ? 0 : Math.max(0, clampedFrameW - padLeft - padRight);
  const innerHeight = vSizing === 'hug' ? 0 : Math.max(0, clampedFrameH - padTop - padBottom);

  if (mode === 'grid') {
    const solvedGrid = solveGridLayout(
      frame,
      inFlow,
      hSizing,
      vSizing,
      innerWidth,
      innerHeight,
      gap,
      crossGap,
      padLeft,
      padTop,
      textMeasure,
    );
    const huggedWidth = clampWidth(frame, padLeft + solvedGrid.totalContentWidth + padRight);
    const huggedHeight = clampHeight(frame, padTop + solvedGrid.totalContentHeight + padBottom);
    return {
      width: hSizing === 'hug' ? huggedWidth : clampedFrameW,
      height: vSizing === 'hug' ? huggedHeight : clampedFrameH,
    };
  }

  const isHorizontal = mode === 'horizontal' || mode === 'wrap';

  const lines = buildSolvedFlowLines(
    frame,
    inFlow,
    hSizing,
    vSizing,
    innerWidth,
    innerHeight,
    gap,
    crossGap,
    counterAlign,
    textMeasure,
  );

  const totalLinesCross =
    lines.reduce((acc, l) => acc + l.counterSpan, 0) +
    Math.max(0, lines.length - 1) * (mode === 'wrap' ? crossGap : 0);
  const maxLinePrimary = lines.reduce((m, l) => Math.max(m, l.primarySpan), 0);

  const huggedWidth = isHorizontal
    ? clampWidth(frame, padLeft + maxLinePrimary + padRight)
    : clampWidth(frame, padLeft + totalLinesCross + padRight);
  const huggedHeight = isHorizontal
    ? clampHeight(frame, padTop + totalLinesCross + padBottom)
    : clampHeight(frame, padTop + maxLinePrimary + padBottom);

  return {
    width: hSizing === 'hug' ? huggedWidth : clampedFrameW,
    height: vSizing === 'hug' ? huggedHeight : clampedFrameH,
  };
}

/**
 * Ensures any `type === 'group'` children inside `frameId` have their tight
 * bounding box and child local coordinates normalized (`0..w, 0..h`) BEFORE
 * Auto Layout positions the group.
 */
function normalizeGroupChildrenInFrame(
  view: Record<NodeId, SceneNode>,
  frameId: NodeId,
  writes: Map<NodeId, SceneNode>,
): void {
  const frame = view[frameId];
  if (frame === undefined) return;
  for (const childId of frame.children) {
    const child = view[childId];
    if (child?.type !== 'group') continue;
    const groupDescendants = descendantsOf(view, childId, true)
      .filter((id) => view[id]?.type === 'group')
      .reverse();
    for (const gid of groupDescendants) {
      const gw = computeGroupBoundsWrite(view, gid);
      if (gw !== null) {
        for (const [wid, wnode] of applyGroupBoundsWrite(view, gw)) {
          writes.set(wid, wnode);
        }
      }
    }
  }
}

/**
 * Solves a single Auto Layout frame's direct in-flow children (`position` and `size`)
 * and updates `view` + `writes`. Returns true if any child or the frame itself changed.
 */
function layoutFrameChildren(
  view: Record<NodeId, SceneNode>,
  frameId: NodeId,
  variables: VariableMap,
  writes: Map<NodeId, SceneNode>,
  textMeasure?: AutoLayoutTextMeasure,
): boolean {
  const initialFrame = view[frameId];
  if (!isAutoLayoutFrame(initialFrame)) return false;

  normalizeGroupChildrenInFrame(view, frameId, writes);
  const frame = view[frameId] as FrameNode;

  const parent = frame.parent !== null ? view[frame.parent] : undefined;
  const frameHSizing = effectiveHorizontalSizing(frame, parent);
  const frameVSizing = effectiveVerticalSizing(frame, parent);

  const preSize = computeAutoLayoutIntrinsicSize(view, frame, variables, textMeasure);
  let activeFrame: FrameNode = frame;
  let changed = false;
  if (
    Math.abs(preSize.width - frame.size.width) > EPSILON ||
    Math.abs(preSize.height - frame.size.height) > EPSILON
  ) {
    const prevSize = frame.size;
    activeFrame = { ...frame, size: preSize };
    view[frameId] = activeFrame;
    writes.set(frameId, activeFrame);
    changed = true;
    for (const [cid, cnode] of collectConstraintResizeWrites(view, frameId, prevSize, preSize)) {
      writes.set(cid, cnode);
    }
  }

  const mode = activeFrame.layoutMode ?? 'none';
  if (mode === 'none') return changed;

  const [padTop, padRight, padBottom, padLeft] = resolveFramePadding(activeFrame, variables);
  const gap = resolveItemSpacing(activeFrame, variables);
  const crossGap = resolveCounterAxisSpacing(activeFrame, variables);
  const primaryAlign: LayoutPrimaryAlign = activeFrame.primaryAxisAlignItems ?? 'start';
  const counterAlign: LayoutCounterAlign = activeFrame.counterAxisAlignItems ?? 'start';

  const innerWidth = Math.max(0, activeFrame.size.width - padLeft - padRight);
  const innerHeight = Math.max(0, activeFrame.size.height - padTop - padBottom);

  const rawInFlowNodes = activeFrame.children
    .map((cid) => view[cid])
    .filter((node): node is SceneNode => isInFlowChild(node));
  const inFlowNodes =
    activeFrame.layoutReverse === true ? [...rawInFlowNodes].reverse() : rawInFlowNodes;
  if (inFlowNodes.length === 0) return changed;

  if (mode === 'grid') {
    const solvedGrid = solveGridLayout(
      activeFrame,
      inFlowNodes,
      frameHSizing,
      frameVSizing,
      innerWidth,
      innerHeight,
      gap,
      crossGap,
      padLeft,
      padTop,
      textMeasure,
    );

    if (frameHSizing === 'hug' || frameVSizing === 'hug') {
      const postW = clampWidth(activeFrame, padLeft + solvedGrid.totalContentWidth + padRight);
      const postH = clampHeight(activeFrame, padTop + solvedGrid.totalContentHeight + padBottom);
      const nextW = frameHSizing === 'hug' ? postW : clampWidth(activeFrame, activeFrame.size.width);
      const nextH = frameVSizing === 'hug' ? postH : clampHeight(activeFrame, activeFrame.size.height);
      if (
        Math.abs(nextW - activeFrame.size.width) > EPSILON ||
        Math.abs(nextH - activeFrame.size.height) > EPSILON
      ) {
        const prevSize = activeFrame.size;
        activeFrame = { ...activeFrame, size: { width: nextW, height: nextH } };
        view[frameId] = activeFrame;
        writes.set(frameId, activeFrame);
        changed = true;
        for (const [cid, cnode] of collectConstraintResizeWrites(
          view,
          frameId,
          prevSize,
          activeFrame.size,
        )) {
          writes.set(cid, cnode);
        }
      }
    }

    for (const placed of solvedGrid.placements) {
      const nextSize: Size = { width: placed.width, height: placed.height };
      const nextPos = positionForSlot(placed.slotX, placed.slotY, nextSize, placed.footprint);
      const currentChild = view[placed.id]!;
      const posDiff =
        Math.abs(nextPos.x - currentChild.position.x) > EPSILON ||
        Math.abs(nextPos.y - currentChild.position.y) > EPSILON;
      const sizeDiff =
        Math.abs(nextSize.width - currentChild.size.width) > EPSILON ||
        Math.abs(nextSize.height - currentChild.size.height) > EPSILON;

      const isRotated = Math.abs(placed.node.rotation) > 1e-7;
      const anySolverAxis =
        placed.hSizing === 'fill' ||
        placed.hSizing === 'percent' ||
        placed.stretchedW ||
        placed.colSpan > 1 ||
        placed.vSizing === 'fill' ||
        placed.vSizing === 'percent' ||
        placed.stretchedH ||
        placed.rowSpan > 1;
      const preserveBaseW =
        placed.hSizing === 'fill' ||
        placed.hSizing === 'percent' ||
        placed.stretchedW ||
        placed.colSpan > 1 ||
        (isRotated && anySolverAxis);
      const preserveBaseH =
        placed.vSizing === 'fill' ||
        placed.vSizing === 'percent' ||
        placed.stretchedH ||
        placed.rowSpan > 1 ||
        (isRotated && anySolverAxis);
      const nextBaseW = preserveBaseW ? placed.baseWidth : currentChild.layoutBaseSize?.width;
      const nextBaseH = preserveBaseH ? placed.baseHeight : currentChild.layoutBaseSize?.height;
      const nextBaseSize: Partial<Size> | undefined =
        nextBaseW !== undefined || nextBaseH !== undefined
          ? {
              ...(nextBaseW !== undefined ? { width: nextBaseW } : {}),
              ...(nextBaseH !== undefined ? { height: nextBaseH } : {}),
            }
          : undefined;
      const prevBaseSize = currentChild.layoutBaseSize;
      const baseSizeDiff =
        prevBaseSize?.width !== nextBaseSize?.width ||
        prevBaseSize?.height !== nextBaseSize?.height;

      if (posDiff || sizeDiff || baseSizeDiff) {
        const prevChildSize = currentChild.size;
        const nextChild: SceneNode = {
          ...currentChild,
          ...(posDiff ? { position: nextPos } : {}),
          ...(sizeDiff ? { size: nextSize } : {}),
          layoutBaseSize: nextBaseSize,
          ...(currentChild.type === 'text' &&
          sizeDiff &&
          currentChild.autoSize === 'auto-width'
            ? { autoSize: 'auto-height' as const }
            : {}),
        } as SceneNode;
        if (nextBaseSize === undefined) {
          delete (nextChild as { layoutBaseSize?: Partial<Size> }).layoutBaseSize;
        }
        view[placed.id] = nextChild;
        writes.set(placed.id, nextChild);
        changed = true;

        if (sizeDiff && nextChild.type === 'frame') {
          for (const [cid, cnode] of collectConstraintResizeWrites(
            view,
            placed.id,
            prevChildSize,
            nextSize,
          )) {
            writes.set(cid, cnode);
          }
        }
      }
    }

    return changed;
  }

  const isHorizontal = mode === 'horizontal' || mode === 'wrap';

  const itemEffectiveCounterAlign = (it: { readonly node: SceneNode }): LayoutCounterAlign => {
    const self = it.node.layoutAlignSelf;
    return self !== undefined && self !== 'auto' ? self : counterAlign;
  };

  const lines = buildSolvedFlowLines(
    activeFrame,
    inFlowNodes,
    frameHSizing,
    frameVSizing,
    innerWidth,
    innerHeight,
    gap,
    crossGap,
    counterAlign,
    textMeasure,
  );

  if (frameHSizing === 'hug' || frameVSizing === 'hug') {
    const totalLinesCross =
      lines.reduce((acc, l) => acc + l.counterSpan, 0) +
      Math.max(0, lines.length - 1) * (mode === 'wrap' ? crossGap : 0);
    const maxLinePrimary = lines.reduce((m, l) => Math.max(m, l.primarySpan), 0);
    const postWidth = isHorizontal
      ? clampWidth(activeFrame, padLeft + maxLinePrimary + padRight)
      : clampWidth(activeFrame, padLeft + totalLinesCross + padRight);
    const postHeight = isHorizontal
      ? clampHeight(activeFrame, padTop + totalLinesCross + padBottom)
      : clampHeight(activeFrame, padTop + maxLinePrimary + padBottom);
    const nextW = frameHSizing === 'hug' ? postWidth : clampWidth(activeFrame, activeFrame.size.width);
    const nextH = frameVSizing === 'hug' ? postHeight : clampHeight(activeFrame, activeFrame.size.height);
    if (
      Math.abs(nextW - activeFrame.size.width) > EPSILON ||
      Math.abs(nextH - activeFrame.size.height) > EPSILON
    ) {
      const prevSize = activeFrame.size;
      activeFrame = { ...activeFrame, size: { width: nextW, height: nextH } };
      view[frameId] = activeFrame;
      writes.set(frameId, activeFrame);
      changed = true;
      for (const [cid, cnode] of collectConstraintResizeWrites(
        view,
        frameId,
        prevSize,
        activeFrame.size,
      )) {
        writes.set(cid, cnode);
      }
    }
  }

  const finalInnerWidth = Math.max(0, activeFrame.size.width - padLeft - padRight);
  const finalInnerHeight = Math.max(0, activeFrame.size.height - padTop - padBottom);
  const primaryBoxSpan = isHorizontal ? finalInnerWidth : finalInnerHeight;
  const counterBoxSpan = isHorizontal ? finalInnerHeight : finalInnerWidth;

  const rawLinesCrossSum = lines.reduce((acc, l) => acc + l.counterSpan, 0);
  const totalCrossSpan =
    rawLinesCrossSum + Math.max(0, lines.length - 1) * (mode === 'wrap' ? crossGap : 0);

  let crossCursor = isHorizontal ? padTop : padLeft;
  let effectiveLineCrossGap = mode === 'wrap' ? crossGap : 0;
  if (mode === 'wrap') {
    const alignContent = effectiveAlignContent(activeFrame);
    if (alignContent === 'center') {
      crossCursor += (counterBoxSpan - totalCrossSpan) / 2;
    } else if (alignContent === 'end') {
      crossCursor += counterBoxSpan - totalCrossSpan;
    } else if (alignContent === 'space-between' && lines.length > 1) {
      effectiveLineCrossGap = Math.max(0, (counterBoxSpan - rawLinesCrossSum) / (lines.length - 1));
    } else if (alignContent === 'space-around' && lines.length > 0) {
      effectiveLineCrossGap = Math.max(0, (counterBoxSpan - rawLinesCrossSum) / lines.length);
      crossCursor += effectiveLineCrossGap / 2;
    } else if (alignContent === 'space-evenly' && lines.length > 0) {
      effectiveLineCrossGap = Math.max(0, (counterBoxSpan - rawLinesCrossSum) / (lines.length + 1));
      crossCursor += effectiveLineCrossGap;
    }
  }

  for (const line of lines) {
    const count = line.items.length;
    const itemsPrimarySum = line.items.reduce(
      (acc, it) => acc + (isHorizontal ? it.footprint.width : it.footprint.height),
      0,
    );
    const anyPrimaryFill = line.items.some((it) =>
      isHorizontal ? it.hSizing === 'fill' : it.vSizing === 'fill',
    );
    // W3C CSS Flexbox §9.5: if fill items were capped by maxWidth/maxHeight (or
    // container is Hug), leftover free space MUST still honor primaryAlign.
    const freePrimary = primaryBoxSpan - line.primarySpan;
    const canJustify = !anyPrimaryFill || freePrimary > EPSILON;

    let primaryCursor = isHorizontal ? padLeft : padTop;
    let effectiveGap = gap;

    if (primaryAlign === 'space-between' && count > 1 && canJustify) {
      effectiveGap = Math.max(0, (primaryBoxSpan - itemsPrimarySum) / (count - 1));
    } else if (primaryAlign === 'space-around' && count > 0 && canJustify) {
      effectiveGap = Math.max(0, (primaryBoxSpan - itemsPrimarySum) / count);
      primaryCursor += effectiveGap / 2;
    } else if (primaryAlign === 'space-evenly' && count > 0 && canJustify) {
      effectiveGap = Math.max(0, (primaryBoxSpan - itemsPrimarySum) / (count + 1));
      primaryCursor += effectiveGap;
    } else if (primaryAlign === 'center' && canJustify) {
      primaryCursor += (primaryBoxSpan - line.primarySpan) / 2;
    } else if (primaryAlign === 'end' && canJustify) {
      primaryCursor += primaryBoxSpan - line.primarySpan;
    }

    const lineBand = mode === 'wrap' ? line.counterSpan : counterBoxSpan;

    for (const item of line.items) {
      const itemPrimary = isHorizontal ? item.footprint.width : item.footprint.height;
      const itemCounter = isHorizontal ? item.footprint.height : item.footprint.width;
      const effCounterAlign = itemEffectiveCounterAlign(item);

      let counterOffset = 0;
      if (effCounterAlign === 'center') {
        counterOffset = (lineBand - itemCounter) / 2;
      } else if (effCounterAlign === 'end') {
        counterOffset = lineBand - itemCounter;
      }

      const slotX = isHorizontal ? primaryCursor : crossCursor + counterOffset;
      const slotY = isHorizontal ? crossCursor + counterOffset : primaryCursor;
      const nextSize: Size = { width: item.width, height: item.height };
      const nextPos = positionForSlot(slotX, slotY, nextSize, item.footprint);

      const currentChild = view[item.id]!;
      const posDiff =
        Math.abs(nextPos.x - currentChild.position.x) > EPSILON ||
        Math.abs(nextPos.y - currentChild.position.y) > EPSILON;
      const sizeDiff =
        Math.abs(nextSize.width - currentChild.size.width) > EPSILON ||
        Math.abs(nextSize.height - currentChild.size.height) > EPSILON;

      const isRotated = Math.abs(item.node.rotation) > 1e-7;
      const anySolverAxis =
        item.hSizing === 'fill' ||
        item.hSizing === 'percent' ||
        item.stretchedW ||
        item.vSizing === 'fill' ||
        item.vSizing === 'percent' ||
        item.stretchedH;
      const preserveBaseW =
        item.hSizing === 'fill' ||
        item.hSizing === 'percent' ||
        item.stretchedW ||
        (isRotated && anySolverAxis);
      const preserveBaseH =
        item.vSizing === 'fill' ||
        item.vSizing === 'percent' ||
        item.stretchedH ||
        (isRotated && anySolverAxis);
      const nextBaseW = preserveBaseW ? item.baseWidth : currentChild.layoutBaseSize?.width;
      const nextBaseH = preserveBaseH ? item.baseHeight : currentChild.layoutBaseSize?.height;
      const nextBaseSize: Partial<Size> | undefined =
        nextBaseW !== undefined || nextBaseH !== undefined
          ? {
              ...(nextBaseW !== undefined ? { width: nextBaseW } : {}),
              ...(nextBaseH !== undefined ? { height: nextBaseH } : {}),
            }
          : undefined;
      const prevBaseSize = currentChild.layoutBaseSize;
      const baseSizeDiff =
        prevBaseSize?.width !== nextBaseSize?.width ||
        prevBaseSize?.height !== nextBaseSize?.height;

      if (posDiff || sizeDiff || baseSizeDiff) {
        const prevChildSize = currentChild.size;
        const nextChild: SceneNode = {
          ...currentChild,
          ...(posDiff ? { position: nextPos } : {}),
          ...(sizeDiff ? { size: nextSize } : {}),
          layoutBaseSize: nextBaseSize,
          ...(currentChild.type === 'text' &&
          sizeDiff &&
          item.hSizing === 'fill' &&
          currentChild.autoSize === 'auto-width'
            ? { autoSize: 'auto-height' as const }
            : {}),
        } as SceneNode;
        if (nextBaseSize === undefined) {
          delete (nextChild as { layoutBaseSize?: Partial<Size> }).layoutBaseSize;
        }
        view[item.id] = nextChild;
        writes.set(item.id, nextChild);
        changed = true;

        if (sizeDiff && nextChild.type === 'frame') {
          for (const [cid, cnode] of collectConstraintResizeWrites(
            view,
            item.id,
            prevChildSize,
            nextSize,
          )) {
            writes.set(cid, cnode);
          }
        }
      }

      primaryCursor += itemPrimary + effectiveGap;
    }

    crossCursor += line.counterSpan + effectiveLineCrossGap;
  }

  return changed;
}

function nodeDepth(nodes: NodeMap, id: NodeId): number {
  let depth = 0;
  let current = nodes[id]?.parent ?? null;
  const seen = new Set<NodeId>();
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    depth += 1;
    current = nodes[current]?.parent ?? null;
  }
  return depth;
}

/**
 * Collects every Auto Layout frame that could be affected by mutations on `seeds`.
 */
export function collectAffectedAutoLayoutFrames(
  nodes: NodeMap,
  seeds: readonly LayoutSeed[],
): NodeId[] {
  const affected = new Set<NodeId>();

  const addWithAncestors = (startId: NodeId | null): void => {
    let cursor: NodeId | null = startId;
    const visited = new Set<NodeId>();
    while (cursor !== null && !visited.has(cursor)) {
      visited.add(cursor);
      const node = nodes[cursor];
      if (node === undefined) break;
      if (isAutoLayoutFrame(node)) {
        affected.add(cursor);
      }
      cursor = node.parent;
    }
  };

  for (const seed of seeds) {
    addWithAncestors(seed.id);
    addWithAncestors(seed.parentId);
    const seedNode = nodes[seed.id];
    if (seedNode !== undefined && seedNode.children.length > 0) {
      for (const descId of descendantsOf(nodes, seed.id, true)) {
        if (isAutoLayoutFrame(nodes[descId])) {
          affected.add(descId);
        }
      }
    }
  }

  if (affected.size === 0) return [];

  for (const frameId of [...affected]) {
    for (const descId of descendantsOf(nodes, frameId, false)) {
      if (isAutoLayoutFrame(nodes[descId])) {
        affected.add(descId);
      }
    }
  }

  return [...affected];
}

const MAX_LAYOUT_CASCADE_PASSES = 8;

/**
 * Runs an iterative multi-pass Auto Layout cascade (alternating bottom-up `hug`
 * and top-down `fill`/`stretch` passes until convergence) over `frameIds` on a
 * mutable `view` clone, returning all modified nodes.
 *
 * Iterating to a fixed point guarantees that arbitrarily deep hierarchies
 * (e.g. `Section -> Row (Hug H, Stretch) -> Card 1 (Fill W, Hug H) -> Text (Fill W, Hug H)`
 * alongside `Card 2 (Fill W, Stretch H) -> Footer (Bottom/Fill)`) converge
 * completely in a single layout evaluation.
 */
export function syncAutoLayoutFrames(
  view: Record<NodeId, SceneNode>,
  frameIds: readonly NodeId[],
  variables: VariableMap = {},
  textMeasure?: AutoLayoutTextMeasure,
): Map<NodeId, SceneNode> {
  const writes = new Map<NodeId, SceneNode>();
  if (frameIds.length === 0) return writes;

  const uniqueIds = [...new Set(frameIds)].filter((id) => isAutoLayoutFrame(view[id]));
  if (uniqueIds.length === 0) return writes;

  const bottomUp = [...uniqueIds].sort((a, b) => nodeDepth(view, b) - nodeDepth(view, a));
  const topDown = [...bottomUp].reverse();

  // Initial bottom-up intrinsic sizing pass
  for (const frameId of bottomUp) {
    layoutFrameChildren(view, frameId, variables, writes, textMeasure);
  }

  // Iterative top-down + bottom-up cascade until convergence
  for (let iter = 0; iter < MAX_LAYOUT_CASCADE_PASSES; iter += 1) {
    let passChanged = false;
    for (const frameId of topDown) {
      if (layoutFrameChildren(view, frameId, variables, writes, textMeasure)) {
        passChanged = true;
      }
    }
    for (const frameId of bottomUp) {
      if (layoutFrameChildren(view, frameId, variables, writes, textMeasure)) {
        passChanged = true;
      }
    }
    if (!passChanged) break;
  }

  return writes;
}

/**
 * Infers the most natural Auto Layout configuration (`horizontal` vs `vertical`,
 * child order, gap, and padding) from the current positions of `childIds`.
 */
export function inferAutoLayoutFromChildren(
  nodes: NodeMap,
  childIds: readonly NodeId[],
  containerSize?: Size,
  options: { readonly snapSpacing?: boolean } = {},
): InferredAutoLayout {
  // Absolute/Ignore-Auto-Layout children remain in the frame, but they are
  // not part of the flow that should determine inferred direction, spacing,
  // or padding. A distant overlay must never turn two ordinary siblings into
  // a giant-gap row.
  const visibleChildren = childIds
    .map((id) => nodes[id])
    .filter((node): node is SceneNode => isInFlowChild(node));

  if (visibleChildren.length === 0) {
    return {
      layoutMode: 'horizontal',
      primaryAxisAlignItems: 'start',
      counterAxisAlignItems: 'start',
      itemSpacing: 12,
      counterAxisSpacing: 12,
      padding: [16, 16, 16, 16],
      orderedChildIds: [...childIds],
      orderedChildren: [...childIds],
    };
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minCenterX = Number.POSITIVE_INFINITY;
  let maxCenterX = Number.NEGATIVE_INFINITY;
  let minCenterY = Number.POSITIVE_INFINITY;
  let maxCenterY = Number.NEGATIVE_INFINITY;
  // v53.4 (user claim 1): track the SHARED range on each axis so direction
  // detection is overlap-based, not center-spread-based. Two layers stacked
  // vertically with different widths have a large center-X spread (pure width
  // difference) and were misdetected as "horizontal with zero gap".
  let maxLeft = Number.NEGATIVE_INFINITY;
  let minRight = Number.POSITIVE_INFINITY;
  let maxTop = Number.NEGATIVE_INFINITY;
  let minBottom = Number.POSITIVE_INFINITY;

  for (const child of visibleChildren) {
    const fp = childLayoutFootprint(child.size, child.rotation);
    const cx = child.position.x + child.size.width / 2;
    const cy = child.position.y + child.size.height / 2;
    const left = cx - fp.width / 2;
    const top = cy - fp.height / 2;
    const right = cx + fp.width / 2;
    const bottom = cy + fp.height / 2;
    minX = Math.min(minX, left);
    minY = Math.min(minY, top);
    maxX = Math.max(maxX, right);
    maxY = Math.max(maxY, bottom);
    minCenterX = Math.min(minCenterX, cx);
    maxCenterX = Math.max(maxCenterX, cx);
    minCenterY = Math.min(minCenterY, cy);
    maxCenterY = Math.max(maxCenterY, cy);
    maxLeft = Math.max(maxLeft, left);
    minRight = Math.min(minRight, right);
    maxTop = Math.max(maxTop, top);
    minBottom = Math.min(minBottom, bottom);
  }

  const spreadX = maxCenterX - minCenterX;
  const spreadY = maxCenterY - minCenterY;
  // v53.4 (user claim 1): overlap-based direction detection. The axis whose
  // intervals SHARE more range is the cross axis: a column of stacked items
  // shares its x-range; a row shares its y-range. Falls back to the legacy
  // center-spread comparison when the shared ranges tie (including the
  // single-child case, which keeps its previous 'horizontal' default).
  const xOverlap = minRight - maxLeft;
  const yOverlap = minBottom - maxTop;
  const isHorizontal =
    visibleChildren.length >= 2 && xOverlap !== yOverlap
      ? yOverlap > xOverlap
      : spreadX >= spreadY;
  const layoutMode: Exclude<LayoutMode, 'none'> = isHorizontal ? 'horizontal' : 'vertical';

  const sortedVisible = [...visibleChildren].sort((a, b) => {
    const ca = isHorizontal
      ? a.position.x + a.size.width / 2
      : a.position.y + a.size.height / 2;
    const cb = isHorizontal
      ? b.position.x + b.size.width / 2
      : b.position.y + b.size.height / 2;
    return ca - cb;
  });

  const visibleSet = new Set(sortedVisible.map((n) => n.id));
  let visibleCursor = 0;
  const orderedChildIds = childIds.map((id) => {
    if (!visibleSet.has(id)) return id;
    const next = sortedVisible[visibleCursor]!;
    visibleCursor += 1;
    return next.id;
  });

  let itemSpacing = 12;
  if (sortedVisible.length >= 2) {
    const gaps: number[] = [];
    for (let i = 0; i + 1 < sortedVisible.length; i += 1) {
      const a = sortedVisible[i]!;
      const b = sortedVisible[i + 1]!;
      const fpa = childLayoutFootprint(a.size, a.rotation);
      const fpb = childLayoutFootprint(b.size, b.rotation);
      const endA = isHorizontal
        ? a.position.x + a.size.width / 2 + fpa.width / 2
        : a.position.y + a.size.height / 2 + fpa.height / 2;
      const startB = isHorizontal
        ? b.position.x + b.size.width / 2 - fpb.width / 2
        : b.position.y + b.size.height / 2 - fpb.height / 2;
      gaps.push(startB - endA);
    }
    gaps.sort((x, y) => x - y);
    const mid = gaps[Math.floor(gaps.length / 2)] ?? 0;
    // v53.1 (review P2): round to integers, then nudge onto the 4-unit grid
    // when within 2 of it — an inferred 83 becomes 84 instead of an
    // unexplained odd number that matches no mental model.
    const rounded = Math.max(0, Math.round(mid));
    if (options.snapSpacing !== false) {
      const onGrid = Math.round(rounded / 4) * 4;
      itemSpacing = Math.abs(rounded - onGrid) <= 2 ? Math.max(0, onGrid) : rounded;
    } else {
      // Group conversion is a world-position-preserving operation. Keep the
      // measured gap exact so a regular row/column does not acquire a
      // one- or two-pixel drift from the editor's convenience grid snap.
      itemSpacing = Math.max(0, mid);
    }
  }

  let padding: [number, number, number, number] = [16, 16, 16, 16];
  if (containerSize !== undefined) {
    const pTop = Math.max(0, Math.round(minY));
    const pLeft = Math.max(0, Math.round(minX));
    const pRight = Math.max(0, Math.round(containerSize.width - maxX));
    const pBottom = Math.max(0, Math.round(containerSize.height - maxY));
    padding = [pTop, pRight, pBottom, pLeft];
  }

  let inferredCounterAlign: LayoutCounterAlign = 'start';
  if (visibleChildren.length >= 2) {
    const starts: number[] = [];
    const centers: number[] = [];
    const ends: number[] = [];
    for (const c of visibleChildren) {
      const fp = childLayoutFootprint(c.size, c.rotation);
      const center = isHorizontal
        ? c.position.y + c.size.height / 2
        : c.position.x + c.size.width / 2;
      const span = isHorizontal ? fp.height : fp.width;
      starts.push(center - span / 2);
      centers.push(center);
      ends.push(center + span / 2);
    }
    const startSpread = Math.max(...starts) - Math.min(...starts);
    const centerSpread = Math.max(...centers) - Math.min(...centers);
    const endSpread = Math.max(...ends) - Math.min(...ends);
    if (startSpread <= 2) {
      inferredCounterAlign = 'start';
    } else if (centerSpread <= 2 && centerSpread < startSpread) {
      inferredCounterAlign = 'center';
    } else if (endSpread <= 2 && endSpread < startSpread) {
      inferredCounterAlign = 'end';
    }
  }

  return {
    layoutMode,
    primaryAxisAlignItems: 'start',
    counterAxisAlignItems: inferredCounterAlign,
    itemSpacing,
    counterAxisSpacing: itemSpacing,
    padding,
    orderedChildIds,
    orderedChildren: orderedChildIds,
  };
}

/** Convenience wrapper that infers Auto Layout settings for an existing Frame node. */
export function inferAutoLayoutForFrame(
  nodes: NodeMap,
  frameId: NodeId,
): InferredAutoLayout | null {
  const frame = nodes[frameId];
  if (frame === undefined || frame.type !== 'frame') return null;
  return inferAutoLayoutFromChildren(nodes, frame.children, frame.size);
}

/** Per-side Auto Layout content overflow in document units (`0` = fits). */
export interface AutoLayoutOverflowInfo {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

/**
 * v53.1 (review P0-4): measures how far the laid-out in-flow children of an
 * Auto Layout frame extend beyond the frame's own box. All values are >= 0;
 * every side at `0` means the content fits. Used by the canvas overlay badge
 * and the Inspector warning so an overflowing container is never silent.
 */
export function autoLayoutOverflowInfo(
  nodes: NodeMap,
  frameId: NodeId,
): AutoLayoutOverflowInfo | null {
  const frame = nodes[frameId];
  if (!isAutoLayoutFrame(frame)) return null;
  const inFlow = frame.children
    .map((id) => nodes[id])
    .filter((node): node is SceneNode => node !== undefined && isInFlowChild(node));
  if (inFlow.length === 0) return null;

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const child of inFlow) {
    const fp = childLayoutFootprint(child.size, child.rotation);
    const cx = child.position.x + child.size.width / 2;
    const cy = child.position.y + child.size.height / 2;
    minX = Math.min(minX, cx - fp.width / 2);
    minY = Math.min(minY, cy - fp.height / 2);
    maxX = Math.max(maxX, cx + fp.width / 2);
    maxY = Math.max(maxY, cy + fp.height / 2);
  }
  return {
    top: Math.max(0, -minY),
    right: Math.max(0, maxX - frame.size.width),
    bottom: Math.max(0, maxY - frame.size.height),
    left: Math.max(0, -minX),
  };
}

interface WrapSiblingItem {
  readonly node: SceneNode;
  readonly bounds: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
}

interface WrapRowBand {
  readonly items: WrapSiblingItem[];
  top: number;
  bottom: number;
}

/**
 * Groups laid-out `wrap` siblings into visual horizontal row bands so unequal
 * sibling heights on the same wrapped row share a unified `[top, bottom]` band.
 */
function groupWrapSiblingsIntoRows(siblings: readonly SceneNode[]): WrapRowBand[] {
  const rows: WrapRowBand[] = [];
  for (const node of siblings) {
    const bounds = childLayoutBounds(node);
    const prevRow = rows[rows.length - 1];
    if (prevRow === undefined) {
      rows.push({ items: [{ node, bounds }], top: bounds.top, bottom: bounds.bottom });
      continue;
    }
    const prevItem = prevRow.items[prevRow.items.length - 1]!;
    const overlapsVertically =
      bounds.top <= prevRow.bottom + 0.5 && bounds.bottom >= prevRow.top - 0.5;
    const progressesRightward = bounds.left >= prevItem.bounds.left - 0.5;
    if (overlapsVertically && progressesRightward) {
      prevRow.items.push({ node, bounds });
      prevRow.top = Math.min(prevRow.top, bounds.top);
      prevRow.bottom = Math.max(prevRow.bottom, bounds.bottom);
    } else {
      rows.push({ items: [{ node, bounds }], top: bounds.top, bottom: bounds.bottom });
    }
  }
  return rows;
}

/**
 * Given a point in `frame`'s local coordinate space (for example, the dragged
 * centre of an in-flow child), returns the index in `frame.children` where the
 * child should be placed so live canvas drag-reordering feels natural.
 */
export function computeAutoLayoutDropIndex(
  nodes: NodeMap,
  frameId: NodeId,
  localPoint: Vec2,
  movingIdsInput?: AutoLayoutMovingIds,
): number {
  const frame = nodes[frameId];
  if (!isAutoLayoutFrame(frame)) return 0;

  const mode = frame.layoutMode ?? 'horizontal';
  const isHorizontal = mode === 'horizontal' || mode === 'wrap' || mode === 'grid';
  const moving = movingIdSet(movingIdsInput);

  const rawSiblings = frame.children
    .filter((id) => !moving.has(id))
    .map((id) => nodes[id])
    .filter((node): node is SceneNode => isInFlowChild(node));
  const isReversed = frame.layoutReverse === true;
  const inFlowSiblings = isReversed ? [...rawSiblings].reverse() : rawSiblings;

  if (inFlowSiblings.length === 0) return 0;

  let insertBeforeId: NodeId | null = null;
  if (mode === 'wrap' || mode === 'grid') {
    const rows = groupWrapSiblingsIntoRows(inFlowSiblings);
    for (let r = 0; r < rows.length; r += 1) {
      const row = rows[r]!;
      const nextRow = rows[r + 1];
      const rowSplitY =
        nextRow !== undefined ? (row.bottom + nextRow.top) / 2 : Number.POSITIVE_INFINITY;
      if (localPoint.y < row.top) {
        insertBeforeId = row.items[0]!.node.id;
        break;
      }
      if (localPoint.y <= rowSplitY) {
        let matchedInRow: NodeId | null = null;
        for (const item of row.items) {
          const midX = (item.bounds.left + item.bounds.right) / 2;
          if (localPoint.x < midX) {
            matchedInRow = item.node.id;
            break;
          }
        }
        if (matchedInRow !== null) {
          insertBeforeId = matchedInRow;
        } else if (nextRow !== undefined) {
          insertBeforeId = nextRow.items[0]!.node.id;
        } else {
          insertBeforeId = null;
        }
        break;
      }
    }
  } else {
    for (const sibling of inFlowSiblings) {
      const bounds = childLayoutBounds(sibling);
      const mid = isHorizontal
        ? (bounds.left + bounds.right) / 2
        : (bounds.top + bounds.bottom) / 2;
      const cursor = isHorizontal ? localPoint.x : localPoint.y;
      if (cursor < mid) {
        insertBeforeId = sibling.id;
        break;
      }
    }
  }

  const withoutMoving = frame.children.filter((id) => !moving.has(id));
  if (isReversed) {
    // Visual order is reversed relative to `frame.children`:
    // visual start -> end of `withoutMoving`, visual end -> index 0.
    if (insertBeforeId === null) return 0;
    const idx = withoutMoving.indexOf(insertBeforeId);
    return idx === -1 ? 0 : idx + 1;
  }
  if (insertBeforeId === null) {
    return withoutMoving.length;
  }
  const idx = withoutMoving.indexOf(insertBeforeId);
  return idx === -1 ? withoutMoving.length : idx;
}

/** Alias used by CanvasStage and unit tests for live Auto Layout insertion index calculation. */
export const computeAutoLayoutInsertionIndex = computeAutoLayoutDropIndex;


export interface AutoLayoutDropIndicator {
  readonly frameId: NodeId;
  readonly insertIndex: number;
  readonly start: Vec2;
  readonly end: Vec2;
  /** Drop mode feedback: omitted means normal in-flow insertion. */
  readonly positioning?: 'in-flow' | 'absolute';
}

/**
 * Computes both the target `children` insertion index and the visual drop
 * indicator segment (in `frameId`'s local coordinates) when hovering/dragging
 * at `localPoint` inside an Auto Layout frame.
 */
export function computeAutoLayoutDropIndicator(
  nodes: NodeMap,
  frameId: NodeId,
  localPoint: Vec2,
  moving?: AutoLayoutMovingIds,
  variables: VariableMap = {},
): AutoLayoutDropIndicator | null {
  const frame = nodes[frameId];
  if (!isAutoLayoutFrame(frame)) return null;

  const movingIds = movingIdSet(moving);
  const insertIndex = computeAutoLayoutDropIndex(nodes, frameId, localPoint, moving);
  const [padTop, padRight, padBottom, padLeft] = resolveFramePadding(frame, variables);
  const gap = Math.max(0, resolveItemSpacing(frame, variables));
  const mode = frame.layoutMode ?? 'horizontal';
  const isHorizontal = mode === 'horizontal' || mode === 'wrap' || mode === 'grid';

  const rawSiblings = frame.children
    .filter((id) => !movingIds.has(id))
    .map((id) => nodes[id])
    .filter((node): node is SceneNode => isInFlowChild(node));
  const isReversed = frame.layoutReverse === true;
  const inFlowSiblings = isReversed ? [...rawSiblings].reverse() : rawSiblings;

  if (inFlowSiblings.length === 0) {
    if (isHorizontal) {
      const x = Math.min(frame.size.width - 2, Math.max(2, padLeft));
      const y0 = Math.min(frame.size.height - 4, Math.max(2, padTop));
      const y1 = Math.max(y0 + 16, frame.size.height - padBottom);
      return { frameId, insertIndex, start: { x, y: y0 }, end: { x, y: y1 } };
    }
    const y = Math.min(frame.size.height - 2, Math.max(2, padTop));
    const x0 = Math.min(frame.size.width - 4, Math.max(2, padLeft));
    const x1 = Math.max(x0 + 16, frame.size.width - padRight);
    return { frameId, insertIndex, start: { x: x0, y }, end: { x: x1, y } };
  }

  // Map `insertIndex` (in the child list without every moving id) to the target
  // visual in-flow sibling. Absolute siblings stay addressable in document order.
  const withoutMoving = frame.children.filter((id) => !movingIds.has(id));
  let effectiveFlowIdx: number;
  if (isReversed) {
    if (insertIndex <= 0) {
      effectiveFlowIdx = inFlowSiblings.length;
    } else {
      const targetChildId = withoutMoving[insertIndex - 1];
      const idx =
        targetChildId === undefined
          ? -1
          : inFlowSiblings.findIndex((s) => s.id === targetChildId);
      effectiveFlowIdx = idx === -1 ? inFlowSiblings.length : idx;
    }
  } else {
    const targetChildId = withoutMoving[insertIndex];
    const targetFlowIdx =
      targetChildId === undefined
        ? inFlowSiblings.length
        : inFlowSiblings.findIndex((s) => s.id === targetChildId);
    effectiveFlowIdx = targetFlowIdx === -1 ? inFlowSiblings.length : targetFlowIdx;
  }

  if (isHorizontal) {
    if (effectiveFlowIdx < inFlowSiblings.length) {
      const curr = inFlowSiblings[effectiveFlowIdx]!;
      const prev = effectiveFlowIdx > 0 ? inFlowSiblings[effectiveFlowIdx - 1] : undefined;
      const currBounds = childLayoutBounds(curr);
      const prevBounds = prev === undefined ? undefined : childLayoutBounds(prev);
      const sameRow =
        prevBounds !== undefined &&
        prevBounds.top <= currBounds.bottom + 0.5 &&
        prevBounds.bottom >= currBounds.top - 0.5 &&
        currBounds.left >= prevBounds.left - 0.5;
      const barX =
        sameRow && prevBounds !== undefined
          ? (prevBounds.right + currBounds.left) / 2
          : Math.max(2, currBounds.left - Math.max(4, gap / 2));
      const barTop =
        sameRow && prevBounds !== undefined
          ? Math.min(prevBounds.top, currBounds.top)
          : currBounds.top;
      const barBottom =
        sameRow && prevBounds !== undefined
          ? Math.max(prevBounds.bottom, currBounds.bottom)
          : currBounds.bottom;
      return {
        frameId,
        insertIndex,
        start: { x: barX, y: barTop },
        end: { x: barX, y: barBottom },
      };
    }
    const last = inFlowSiblings[inFlowSiblings.length - 1]!;
    const bounds = childLayoutBounds(last);
    const barX = Math.min(
      Math.max(bounds.right + 2, frame.size.width - 2),
      bounds.right + Math.max(4, gap / 2),
    );
    return {
      frameId,
      insertIndex,
      start: { x: barX, y: bounds.top },
      end: { x: barX, y: bounds.bottom },
    };
  }

  // Vertical mode
  if (effectiveFlowIdx < inFlowSiblings.length) {
    const curr = inFlowSiblings[effectiveFlowIdx]!;
    const prev = effectiveFlowIdx > 0 ? inFlowSiblings[effectiveFlowIdx - 1] : undefined;
    const currBounds = childLayoutBounds(curr);
    const prevBounds = prev === undefined ? undefined : childLayoutBounds(prev);
    const barY =
      prevBounds !== undefined
        ? (prevBounds.bottom + currBounds.top) / 2
        : Math.max(2, currBounds.top - Math.max(4, gap / 2));
    return {
      frameId,
      insertIndex,
      start: { x: currBounds.left, y: barY },
      end: { x: currBounds.right, y: barY },
    };
  }
  const last = inFlowSiblings[inFlowSiblings.length - 1]!;
  const bounds = childLayoutBounds(last);
  const barY = Math.min(
    Math.max(bounds.bottom + 2, frame.size.height - 2),
    bounds.bottom + Math.max(4, gap / 2),
  );
  return {
    frameId,
    insertIndex,
    start: { x: bounds.left, y: barY },
    end: { x: bounds.right, y: barY },
  };
}

/**
 * Returns `true` when `nodeId` is an in-flow structural Auto Layout
 * sub-container (e.g. a Column inside a Row, a Grid Card inside a Bento Grid,
 * or a Content Block inside a Stack).
 *
 * On the canvas, anchored Auto Layout slots behave like Elementor/Figma layout
 * slots rather than free-floating stickers:
 *  - No canvas rotation handle or outside-corner rotate zones.
 *  - Dragging on the canvas reorders smoothly among sibling slots inside the
 *    parent Auto Layout container instead of accidentally nesting into a
 *    sibling Column or detaching onto the Artboard.
 *  - Arbitrary reparenting remains available via the Layers panel or by
 *    switching Positioning to `Absolute` in the Inspector.
 */
export function isAnchoredAutoLayoutSlot(nodes: NodeMap, nodeId: NodeId): boolean {
  const node = nodes[nodeId];
  if (node === undefined) return false;
  if (node.type === 'frame' && node.isArtboard) return false;
  if (!isAutoLayoutFrame(node)) return false;
  if (effectiveLayoutPositioning(node) !== 'auto') return false;
  if (node.parent === null) return false;
  return isAutoLayoutFrame(nodes[node.parent]);
}

/**
 * When every moving node in a canvas drag is an anchored Auto Layout slot
 * belonging to the exact same Auto Layout parent, returns that parent's ID so
 * the drag locks to sibling slot reordering inside that parent.
 *
 * Returns `null` for regular content layers, top-level Auto Layout sections on
 * an artboard, `Absolute` layers, or mixed-parent selections.
 */
export function resolveAnchoredSlotDragParent(
  nodes: NodeMap,
  movingIds: readonly NodeId[],
): NodeId | null {
  if (movingIds.length === 0) return null;
  let sharedParent: NodeId | null = null;
  for (const id of movingIds) {
    if (!isAnchoredAutoLayoutSlot(nodes, id)) return null;
    const parent = nodes[id]?.parent ?? null;
    if (parent === null) return null;
    if (sharedParent === null) {
      sharedParent = parent;
    } else if (sharedParent !== parent) {
      return null;
    }
  }
  return sharedParent;
}

/**
 * Constrains the live drag preview position of an anchored Auto Layout slot so
 * it slides smoothly along its parent container's layout rails instead of
 * visually tearing away onto the artboard:
 *  - `horizontal` (Row): free along X within parent width (+ cushion), soft
 *    vertical cushion around `origin.y`.
 *  - `vertical` (Col): free along Y within parent height (+ cushion), soft
 *    horizontal cushion around `origin.x`.
 *  - `wrap` / `grid`: free in both X and Y within the parent container box
 *    (+ cushion) for 2D slot reordering.
 */
export function clampAnchoredSlotPosition(
  parentFrame: FrameNode,
  node: SceneNode,
  origin: Vec2,
  localDelta: Vec2,
  railCushion = 20,
): Vec2 {
  const rawX = origin.x + localDelta.x;
  const rawY = origin.y + localDelta.y;
  const clampVal = (v: number, lo: number, hi: number): number =>
    hi < lo ? lo : Math.max(lo, Math.min(hi, v));
  const maxX = Math.max(0, parentFrame.size.width - node.size.width) + railCushion;
  const maxY = Math.max(0, parentFrame.size.height - node.size.height) + railCushion;
  const mode = parentFrame.layoutMode ?? 'horizontal';
  if (mode === 'horizontal') {
    return {
      x: clampVal(rawX, -railCushion, maxX),
      y: clampVal(rawY, origin.y - railCushion, origin.y + railCushion),
    };
  }
  if (mode === 'vertical') {
    return {
      x: clampVal(rawX, origin.x - railCushion, origin.x + railCushion),
      y: clampVal(rawY, -railCushion, maxY),
    };
  }
  return {
    x: clampVal(rawX, -railCushion, maxX),
    y: clampVal(rawY, -railCushion, maxY),
  };
}


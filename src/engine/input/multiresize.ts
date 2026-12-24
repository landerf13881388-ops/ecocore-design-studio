import { compose, IDENTITY, multiply, rotation, translation } from '../math/matrix';
import type { Matrix } from '../math/matrix';
import type { Rect } from '../math/rect';
import type { Vec2 } from '../math/vec2';
import type { NodeId } from '../scene/ids';
import type { Size } from '../scene/node';
import { ancestorsOf, localMatrix, worldBoundsOfMany } from '../scene/scene';
import type { NodeMap } from '../scene/scene';
import { worldToScreen, type Camera } from '../viewport/camera';
import {
  HANDLE_FRACTION,
  HANDLE_HIT_RADIUS_PX,
  MIN_RESIZE_SIZE,
  OPPOSITE_HANDLE,
  RESIZE_HANDLES,
  type ResizeHandle,
  textScaleForHandle,
} from './resize';

/**
 * Multi-resize: the pure geometry behind scaling a whole selection through
 * one common bounds box (and, through the same path, scaling a lone group).
 *
 * A corner drag maps the press-time bounds B0 to new bounds B1; every
 * scalable leaf keeps its rotation while its centre rides the mapping and
 * its size multiplies by the scale. Containers contribute their contents:
 * a selected frame scales as a box AND carries its children along.
 */

/** Press-time world snapshot of one scalable leaf. */
export interface LeafSnapshot {
  readonly center: Vec2;
  readonly size: Size;
}

/** A freshly computed box, fed back in while projecting descendants. */
export interface FreshBox {
  readonly position: Vec2;
  readonly size: Size;
  readonly rotation?: number;
}

function isSubtreeLocked(nodes: NodeMap, id: NodeId): boolean {
  let current: NodeId | null = id;
  const guard = new Set<NodeId>();
  while (current !== null && !guard.has(current)) {
    guard.add(current);
    if (nodes[current]?.locked === true) return true;
    current = nodes[current]?.parent ?? null;
  }
  return false;
}

/**
 * Every box a multi-resize touches: selected boxes and frames plus the
 * contents of selected groups and frames, deduplicated, ancestors first
 * (a fresh parent box feeds its children's projection). Hidden and
 * effectively-locked subtrees are skipped.
 */
export function collectScaleLeaves(nodes: NodeMap, ids: readonly NodeId[]): NodeId[] {
  const leaves: NodeId[] = [];
  const seen = new Set<NodeId>();
  const visit = (id: NodeId): void => {
    if (seen.has(id)) return;
    seen.add(id);
    const node = nodes[id];
    if (node === undefined || !node.visible || isSubtreeLocked(nodes, id)) return;
    if (node.type === 'group') {
      for (const child of node.children) visit(child);
      return;
    }
    leaves.push(id);
    if (node.type === 'frame') {
      for (const child of node.children) visit(child);
    }
  };
  for (const id of ids) visit(id);
  return leaves.sort((a, b) => ancestorsOf(nodes, a).length - ancestorsOf(nodes, b).length);
}

/** Axis-aligned union of leaf world boxes; `null` when there is nothing to scale. */
export function leavesBounds(nodes: NodeMap, leaves: readonly NodeId[]): Rect | null {
  if (leaves.length === 0) return null;
  return worldBoundsOfMany(nodes, leaves);
}

/** World position of every common-bounds handle. */
export function multiHandlePositions(bounds: Rect): Record<ResizeHandle, Vec2> {
  const out = {} as Record<ResizeHandle, Vec2>;
  for (const handle of RESIZE_HANDLES) {
    const [fx, fy] = HANDLE_FRACTION[handle];
    out[handle] = { x: bounds.x + fx * bounds.width, y: bounds.y + fy * bounds.height };
  }
  return out;
}

/** Nearest common-bounds handle within grab radius, or `null`. */
export function hitMultiHandle(
  bounds: Rect,
  worldPoint: Vec2,
  camera: Camera,
): ResizeHandle | null {
  const positions = multiHandlePositions(bounds);
  const query = worldToScreen(camera, worldPoint);
  let best: ResizeHandle | null = null;
  let bestDistance = HANDLE_HIT_RADIUS_PX;
  for (const handle of RESIZE_HANDLES) {
    const screen = worldToScreen(camera, positions[handle]);
    const distance = Math.hypot(screen.x - query.x, screen.y - query.y);
    if (distance <= bestDistance) {
      best = handle;
      bestDistance = distance;
    }
  }
  return best;
}

export interface MultiScaleOptions {
  readonly preserveAspect: boolean;
  readonly fromCenter: boolean;
}

export interface MultiScale {
  readonly scaleX: number;
  readonly scaleY: number;
  /** Press-time world pivot the drag scales around (opposite side or centre). */
  readonly anchor: Vec2;
  /** Font scale for text leaves: the dragged dimension's ratio (1 when degenerate). */
  readonly textScale: number;
}

/**
 * Absolute scale of the common bounds for a world-space cursor. Mirrors the
 * single-resize conventions: aspect locks on corners, Alt scales around the
 * centre, degenerate spans fall back to 1 instead of exploding.
 */
export function computeMultiScale(
  bounds0: Rect,
  handle: ResizeHandle,
  cursor: Vec2,
  options: MultiScaleOptions,
): MultiScale {
  const [hfx, hfy] = HANDLE_FRACTION[handle];
  const anchorFraction = options.fromCenter
    ? ([0.5, 0.5] as const)
    : HANDLE_FRACTION[OPPOSITE_HANDLE[handle]];
  const [gfx, gfy] = anchorFraction;
  const anchor = {
    x: bounds0.x + gfx * bounds0.width,
    y: bounds0.y + gfy * bounds0.height,
  };

  const dirX = Math.sign(hfx - gfx);
  const dirY = Math.sign(hfy - gfy);
  const span = options.fromCenter ? 2 : 1;
  let newW = dirX === 0 ? bounds0.width : (cursor.x - anchor.x) * dirX * span;
  let newH = dirY === 0 ? bounds0.height : (cursor.y - anchor.y) * dirY * span;

  if (
    options.preserveAspect &&
    dirX !== 0 &&
    dirY !== 0 &&
    bounds0.width > 0 &&
    bounds0.height > 0
  ) {
    const s = Math.max(newW / bounds0.width, newH / bounds0.height);
    newW = bounds0.width * s;
    newH = bounds0.height * s;
  }

  newW = Math.max(MIN_RESIZE_SIZE, newW);
  newH = Math.max(MIN_RESIZE_SIZE, newH);
  const scaleX = dirX === 0 || bounds0.width <= 1e-9 ? 1 : newW / bounds0.width;
  const scaleY = dirY === 0 || bounds0.height <= 1e-9 ? 1 : newH / bounds0.height;
  return { scaleX, scaleY, anchor, textScale: textScaleForHandle(handle, scaleX, scaleY) };
}

/** Local matrix from a fresh box, sharing `localMatrix`'s centre convention. */
function boxMatrix(box: FreshBox, angle: number): Matrix {
  const cx = box.size.width / 2;
  const cy = box.size.height / 2;
  return compose(
    translation(-cx, -cy),
    rotation(angle),
    translation(cx, cy),
    translation(box.position.x, box.position.y),
  );
}

/**
 * World matrix of `id` with freshly computed boxes spliced in: ancestors
 * already scaled this event contribute their new boxes, everything else
 * reads the store. This is what keeps a scaled frame and its scaled
 * children consistent with each other mid-drag.
 */
export function projectedWorldMatrix(
  nodes: NodeMap,
  fresh: ReadonlyMap<NodeId, FreshBox>,
  id: NodeId,
): Matrix {
  const chain: Matrix[] = [];
  const guard = new Set<NodeId>();
  let current: NodeId | null = id;
  while (current !== null && !guard.has(current)) {
    guard.add(current);
    // Annotated: the type otherwise cycles through `current = node.parent`.
    const node: NodeMap[NodeId] | undefined = nodes[current];
    if (node === undefined) break;
    const override = fresh.get(current);
    chain.push(
      override === undefined ? localMatrix(node) : boxMatrix(override, override.rotation ?? node.rotation),
    );
    current = node.parent;
  }
  // Collected self-first; each level post-multiplies so the product reads
  // root × … × self, applied self-first to the point.
  let matrix = IDENTITY;
  for (const local of chain) matrix = multiply(matrix, local);
  return matrix;
}

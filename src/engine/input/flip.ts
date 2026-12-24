import { toInversePoint } from '../math/matrix';
import type { Vec2 } from '../math/vec2';
import type { NodeId } from '../scene/ids';
import type { CornerRadii, Paint, PathContour, PathPoint, SceneNode } from '../scene/node';
import {
  ancestorsOf,
  parentWorldMatrix,
  topLevelIds,
  worldBoundsOfMany,
  type NodeMap,
} from '../scene/scene';
import { worldCenter } from './rotate';
import type { NodePatch } from '../document/store';

export type FlipAxis = 'horizontal' | 'vertical';

export interface FlipPlan {
  readonly updates: readonly { readonly id: NodeId; readonly patch: NodePatch }[];
  /** Auto Layout containers whose child order reverses along the flipped axis. */
  readonly reverseChildrenOf: readonly NodeId[];
}

const round3 = (value: number): number => Math.round(value * 1000) / 1000;
const normalizeAngle = (angle: number): number => Math.atan2(Math.sin(angle), Math.cos(angle));

function mirrorPointInBox(point: Vec2, width: number, height: number, axis: FlipAxis): Vec2 {
  return axis === 'horizontal'
    ? { x: round3(width - point.x), y: point.y }
    : { x: point.x, y: round3(height - point.y) };
}

function mirrorPathPoint(point: PathPoint, width: number, height: number, axis: FlipAxis): PathPoint {
  const pos = mirrorPointInBox(point, width, height, axis);
  return {
    x: pos.x,
    y: pos.y,
    ...(point.handleIn === undefined
      ? {}
      : { handleIn: mirrorPointInBox(point.handleIn, width, height, axis) }),
    ...(point.handleOut === undefined
      ? {}
      : { handleOut: mirrorPointInBox(point.handleOut, width, height, axis) }),
  };
}

function mirrorContours(
  contours: readonly PathContour[],
  width: number,
  height: number,
  axis: FlipAxis,
): readonly PathContour[] {
  return contours.map((contour) => ({
    ...contour,
    points: contour.points.map((pt) => mirrorPathPoint(pt, width, height, axis)),
  }));
}

function mirrorCornerRadii(radii: CornerRadii, axis: FlipAxis): CornerRadii {
  const [tl, tr, br, bl] = radii;
  return axis === 'horizontal' ? [tr, tl, bl, br] : [bl, br, tr, tl];
}

function mirrorPaint(paint: Paint, axis: FlipAxis): Paint {
  if (paint.type !== 'gradient') return paint;
  if (paint.gradient.type === 'linear') {
    const mirrorFrac = (pt: Vec2): Vec2 =>
      axis === 'horizontal'
        ? { x: round3(1 - pt.x), y: pt.y }
        : { x: pt.x, y: round3(1 - pt.y) };
    return {
      ...paint,
      gradient: {
        ...paint.gradient,
        start: mirrorFrac(paint.gradient.start),
        end: mirrorFrac(paint.gradient.end),
      },
    };
  }
  const c = paint.gradient.center;
  return {
    ...paint,
    gradient: {
      ...paint.gradient,
      center:
        axis === 'horizontal'
          ? { x: round3(1 - c.x), y: c.y }
          : { x: c.x, y: round3(1 - c.y) },
    },
  };
}

function mirrorPaints(paints: readonly Paint[], axis: FlipAxis): readonly Paint[] | undefined {
  let changed = false;
  const next = paints.map((paint) => {
    const mirrored = mirrorPaint(paint, axis);
    if (mirrored !== paint) changed = true;
    return mirrored;
  });
  return changed ? next : undefined;
}

function buildNodeMirrorPatch(
  node: SceneNode,
  axis: FlipAxis,
  nextPosition: Vec2 | undefined,
): NodePatch {
  const patch: Record<string, unknown> = {};
  if (nextPosition !== undefined) {
    patch.position = { x: round3(nextPosition.x), y: round3(nextPosition.y) };
  }
  if (node.type === 'line') {
    const nextRotation = normalizeAngle(
      axis === 'horizontal' ? Math.PI - node.rotation : -node.rotation,
    );
    if (Math.abs(nextRotation - node.rotation) > 1e-6) {
      patch.rotation = round3(nextRotation);
    }
  } else {
    const nextRotation = normalizeAngle(-node.rotation);
    if (Math.abs(nextRotation - node.rotation) > 1e-6) {
      patch.rotation = round3(nextRotation);
    }
  }
  if (node.type === 'path') {
    const contours = mirrorContours(node.contours, node.size.width, node.size.height, axis);
    const first = contours[0];
    patch.contours = contours;
    if (first !== undefined) {
      patch.points = first.points;
    }
  }
  if (node.cornerRadii !== undefined) {
    patch.cornerRadii = mirrorCornerRadii(node.cornerRadii, axis);
    patch.cornerRadius = (patch.cornerRadii as CornerRadii)[0];
  }
  const nextFills = mirrorPaints(node.fills, axis);
  if (nextFills !== undefined) patch.fills = nextFills;
  return patch as NodePatch;
}

function mirrorChildrenRecursively(
  nodes: NodeMap,
  container: SceneNode,
  axis: FlipAxis,
  updates: Array<{ id: NodeId; patch: NodePatch }>,
  reverseChildrenOf: NodeId[],
): void {
  const isAutoLayout = container.type === 'frame' && container.layoutMode !== undefined && container.layoutMode !== 'none';
  if (
    isAutoLayout &&
    ((axis === 'horizontal' && container.layoutMode === 'horizontal') ||
      (axis === 'vertical' && container.layoutMode === 'vertical'))
  ) {
    if (container.children.length > 1) {
      reverseChildrenOf.push(container.id);
    }
  }
  for (const childId of container.children) {
    const child = nodes[childId];
    if (child === undefined || child.locked) continue;
    const inFlow = isAutoLayout && (child.layoutPositioning ?? 'auto') === 'auto';
    let nextPosition: Vec2 | undefined;
    if (!inFlow) {
      const childCx = child.position.x + child.size.width / 2;
      const childCy = child.position.y + child.size.height / 2;
      const mirroredCx = axis === 'horizontal' ? container.size.width - childCx : childCx;
      const mirroredCy = axis === 'vertical' ? container.size.height - childCy : childCy;
      nextPosition = {
        x: mirroredCx - child.size.width / 2,
        y: mirroredCy - child.size.height / 2,
      };
    }
    const patch = buildNodeMirrorPatch(child, axis, nextPosition);
    if (Object.keys(patch).length > 0) {
      updates.push({ id: childId, patch });
    }
    if (child.children.length > 0) {
      mirrorChildrenRecursively(nodes, child, axis, updates, reverseChildrenOf);
    }
  }
}

/**
 * Pure planner for Flip Horizontal (`Shift+H`) and Flip Vertical (`Shift+V`).
 * Mirrors positions across the combined selection pivot, negates rotations
 * (exact world-space reflection identity for every angle), mirrors path
 * contours & Bézier handles, swaps asymmetric corner radii, flips linear
 * gradients, and recursively mirrors children inside selected groups/frames.
 */
export function planFlipSelection(
  nodes: NodeMap,
  selection: readonly NodeId[],
  axis: FlipAxis,
  artboardIds?: ReadonlySet<NodeId>,
): FlipPlan {
  const roots = topLevelIds(nodes, selection).filter((id) => {
    const node = nodes[id];
    if (node === undefined || node.locked || node.parent === null) return false;
    if (artboardIds?.has(id) || (node.type === 'frame' && node.isArtboard)) return false;
    return !ancestorsOf(nodes, id).some((ancestorId) => nodes[ancestorId]?.locked === true);
  });
  if (roots.length === 0) return { updates: [], reverseChildrenOf: [] };

  const bounds = worldBoundsOfMany(nodes, roots);
  if (bounds === null) return { updates: [], reverseChildrenOf: [] };
  const pivotX = bounds.x + bounds.width / 2;
  const pivotY = bounds.y + bounds.height / 2;

  const updates: Array<{ id: NodeId; patch: NodePatch }> = [];
  const reverseChildrenOf: NodeId[] = [];

  for (const id of roots) {
    const node = nodes[id];
    if (node === undefined) continue;
    const parentNode = node.parent === null ? undefined : nodes[node.parent];
    const inFlow =
      parentNode?.type === 'frame' &&
      parentNode.layoutMode !== undefined &&
      parentNode.layoutMode !== 'none' &&
      (node.layoutPositioning ?? 'auto') === 'auto';

    let nextPosition: Vec2 | undefined;
    if (!inFlow && roots.length > 1) {
      const center = worldCenter(nodes, id);
      if (center !== null) {
        const reflectedWorld: Vec2 =
          axis === 'horizontal'
            ? { x: pivotX * 2 - center.x, y: center.y }
            : { x: center.x, y: pivotY * 2 - center.y };
        const localCenter = toInversePoint(parentWorldMatrix(nodes, id), reflectedWorld);
        if (localCenter !== null) {
          nextPosition = {
            x: localCenter.x - node.size.width / 2,
            y: localCenter.y - node.size.height / 2,
          };
        }
      }
    }

    const patch = buildNodeMirrorPatch(node, axis, nextPosition);
    if (Object.keys(patch).length > 0) {
      updates.push({ id, patch });
    }
    if (node.children.length > 0) {
      mirrorChildrenRecursively(nodes, node, axis, updates, reverseChildrenOf);
    }
  }

  return { updates, reverseChildrenOf };
}

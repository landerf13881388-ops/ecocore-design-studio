import { applyToPoint, toInversePoint } from '../math/matrix';
import type { Vec2 } from '../math/vec2';
import type { NodeId } from '../scene/ids';
import { pathLocalBounds } from '../scene/path';
import type { PathContour, PathNode, Size } from '../scene/node';
import type { NodeMap } from '../scene/scene';
import { worldMatrix } from '../scene/scene';

export type PathHandleKind = 'point' | 'handle-in' | 'handle-out';

export interface PathHandlePosition {
  readonly contourIndex: number;
  readonly index: number;
  readonly kind: PathHandleKind;
  readonly local: Vec2;
  readonly world: Vec2;
}

function pathNode(nodes: NodeMap, id: NodeId): PathNode | null {
  const node = nodes[id];
  return node?.type === 'path' ? node : null;
}

/** All visible node-edit handles across EVERY contour in stable contour/point order. */
export function pathHandlePositions(nodes: NodeMap, id: NodeId): readonly PathHandlePosition[] {
  const node = pathNode(nodes, id);
  if (node === null) return [];
  const matrix = worldMatrix(nodes, id);
  const result: PathHandlePosition[] = [];
  const contours =
    node.contours.length > 0
      ? node.contours
      : [{ points: node.points ?? [], closed: node.closed }];
  contours.forEach((contour, contourIndex) => {
    contour.points.forEach((point, index) => {
      const local = { x: point.x, y: point.y };
      result.push({ contourIndex, index, kind: 'point', local, world: applyToPoint(matrix, local) });
      if (point.handleIn !== undefined) {
        const handle = { x: point.handleIn.x, y: point.handleIn.y };
        result.push({ contourIndex, index, kind: 'handle-in', local: handle, world: applyToPoint(matrix, handle) });
      }
      if (point.handleOut !== undefined) {
        const handle = { x: point.handleOut.x, y: point.handleOut.y };
        result.push({ contourIndex, index, kind: 'handle-out', local: handle, world: applyToPoint(matrix, handle) });
      }
    });
  });
  return result;
}

/**
 * Returns the nearest path node-edit handle under a world-space pointer.
 * Tolerance is expressed in screen pixels so handles stay equally easy to
 * grab at every zoom level.
 */
export function hitPathHandle(
  nodes: NodeMap,
  id: NodeId,
  point: Vec2,
  zoom: number,
  tolerancePx = 8,
): PathHandlePosition | null {
  const radius = tolerancePx / Math.max(zoom, Number.MIN_VALUE);
  let nearest: PathHandlePosition | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const handle of pathHandlePositions(nodes, id)) {
    const distance = Math.hypot(handle.world.x - point.x, handle.world.y - point.y);
    if (distance <= radius && distance < nearestDistance) {
      nearest = handle;
      nearestDistance = distance;
    }
  }
  return nearest;
}

/** Converts a world pointer to the selected path's local coordinates. */
export function pathLocalPoint(nodes: NodeMap, id: NodeId, world: Vec2): Vec2 | null {
  return toInversePoint(worldMatrix(nodes, id), world);
}

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

/** Smaller than this the refit is float noise, not an edit. Document units. */
const REFIT_EPSILON = 0.01;
/** A box this degenerate would break resize math — leave it alone instead. */
const REFIT_MIN_SIZE = 0.5;

/** A path node's box (position/size/contours) refit to hug its own ink. */
export interface PathBoxRefit {
  readonly position: Vec2;
  readonly size: Size;
  readonly contours: readonly PathContour[];
}

/**
 * v37.1: after a vertex edit the box must hug the new geometry again — the
 * user drags a corner out and the selection frame follows automatically
 * instead of staying at the old size. Returns `null` when the box already
 * matches the contour bounds (the common case) or when the bounds are too
 * degenerate to resize into.
 *
 * The points shift so the ink's top-left lands at the local origin and the
 * size becomes the ink's bounding box; `position` is then compensated so the
 * geometry stays pixel-identical in parent space, INCLUDING rotated nodes
 * (rotation happens about the box centre, so a box change must move the
 * centre back — the exact identity is `pos' = pos + R·(m + c' − c) + (c − c')`
 * with `m` the old ink min-corner, `c`/`c'` the old/new box centres).
 */
export function refitPathBox(node: PathNode): PathBoxRefit | null {
  const bounds = pathLocalBounds(node);
  if (bounds === null) return null;
  const alreadyFits =
    Math.abs(bounds.x) <= REFIT_EPSILON &&
    Math.abs(bounds.y) <= REFIT_EPSILON &&
    Math.abs(bounds.width - node.size.width) <= REFIT_EPSILON &&
    Math.abs(bounds.height - node.size.height) <= REFIT_EPSILON;
  if (alreadyFits) return null;
  if (bounds.width < REFIT_MIN_SIZE || bounds.height < REFIT_MIN_SIZE) return null;

  const shiftX = bounds.x;
  const shiftY = bounds.y;
  const shift = (value: number): number => round3(value - shiftX);
  const shiftVec = (vector: Vec2): Vec2 => ({ x: shift(vector.x), y: round3(vector.y - shiftY) });
  const contours = node.contours.map((contour) => ({
    ...contour,
    points: contour.points.map((point) => ({
      x: shift(point.x),
      y: round3(point.y - shiftY),
      ...(point.handleIn === undefined ? {} : { handleIn: shiftVec(point.handleIn) }),
      ...(point.handleOut === undefined ? {} : { handleOut: shiftVec(point.handleOut) }),
    })),
  }));

  // Measure the ROUNDED ink so the stored box can never be a hair smaller
  // than the stored points (which would re-trigger the refit on the next
  // edit and could clip the true extents).
  const shiftedBounds = pathLocalBounds({ contours });
  if (shiftedBounds === null) return null;
  const width = shiftedBounds.x + shiftedBounds.width;
  const height = shiftedBounds.y + shiftedBounds.height;
  if (width < REFIT_MIN_SIZE || height < REFIT_MIN_SIZE) return null;

  const finalWidth = Math.abs(width - node.size.width) <= 0.002 ? node.size.width : round3(width);
  const finalHeight =
    Math.abs(height - node.size.height) <= 0.002 ? node.size.height : round3(height);

  const cos = Math.cos(node.rotation);
  const sin = Math.sin(node.rotation);
  const oldCx = node.size.width / 2;
  const oldCy = node.size.height / 2;
  const newCx = finalWidth / 2;
  const newCy = finalHeight / 2;
  // R·(m + c' − c) + (c − c') — the world-stability compensation.
  const effShiftX = Math.abs(shiftX) <= 1e-4 ? 0 : shiftX;
  const effShiftY = Math.abs(shiftY) <= 1e-4 ? 0 : shiftY;
  const rx = effShiftX + newCx - oldCx;
  const ry = effShiftY + newCy - oldCy;
  const deltaX = cos * rx - sin * ry + (oldCx - newCx);
  const deltaY = sin * rx + cos * ry + (oldCy - newCy);
  return {
    position: {
      x: Math.abs(deltaX) <= 1e-4 ? node.position.x : round3(node.position.x + deltaX),
      y: Math.abs(deltaY) <= 1e-4 ? node.position.y : round3(node.position.y + deltaY),
    },
    size: { width: finalWidth, height: finalHeight },
    contours,
  };
}

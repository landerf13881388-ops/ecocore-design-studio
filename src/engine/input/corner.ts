import { applyToPoint, invert } from '../math/matrix';
import type { Vec2 } from '../math/vec2';
import type { CornerRadii } from '../scene/node';
import type { NodeId } from '../scene/ids';
import type { FrameNode, ImageNode, RectNode } from '../scene/node';
import type { NodeMap } from '../scene/scene';
import { worldMatrix } from '../scene/scene';
import { worldToScreen, type Camera } from '../viewport/camera';

/** Screen-space size of the direct-manipulation corner-radius handle. */
export const CORNER_RADIUS_HANDLE_RADIUS_PX = 5;
/**
 * Where the handle rides its corner arc: the arc's 45° midpoint sits this
 * fraction of the radius inside the corner along each axis. Unlike an inset
 * capped at a quarter box, this point slides with the radius all the way to
 * the maximum, so the handle always matches the applied Corner Radius value
 * — and because opposite midpoints never meet (a fully rounded 100-unit box
 * keeps them 70 units apart), the anti-overlap guarantee survives too.
 */
export const ARC_MIDPOINT_FRACTION = 1 - Math.SQRT1_2;
/** Screen-space hit tolerance around the handle. */
export const CORNER_RADIUS_HIT_RADIUS_PX = 9;
/**
 * A zero-radius box keeps a visible radius handle: it floats this many screen
 * pixels inside the corner so it never collides with the resize handles that
 * sit exactly on the corner points.
 */
export const CORNER_HANDLE_MIN_INSET_PX = 14;

/** Corner order used everywhere: 0=tl, 1=tr, 2=br, 3=bl (CSS order). */
export type CornerIndex = 0 | 1 | 2 | 3;
export const CORNER_COUNT = 4;
/** Diagonal sign of each corner: (+x toward width, +y toward height). */
const CORNER_X_SIGN: readonly [number, number, number, number] = [1, -1, -1, 1];
const CORNER_Y_SIGN: readonly [number, number, number, number] = [1, 1, -1, -1];

function isCornerRadiusNode(
  node: NodeMap[NodeId] | undefined,
): node is FrameNode | ImageNode | RectNode {
  return node?.type === 'rect' || node?.type === 'frame' || node?.type === 'image';
}

/** Maximum uniform radius that fits inside the node's current box. */
export function maxCornerRadius(nodes: NodeMap, id: NodeId): number {
  const node = nodes[id];
  if (!isCornerRadiusNode(node)) return 0;
  return Math.max(0, Math.min(node.size.width, node.size.height) / 2);
}

/** Keeps an inspector/drag value inside the visible rounded-rectangle range. */
export function clampCornerRadius(nodes: NodeMap, id: NodeId, value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(maxCornerRadius(nodes, id), value));
}

/** Clamp helper shared by the authored and boxed resolvers. */
function clampAll(radii: CornerRadii, limit: number): CornerRadii {
  const clamp = (value: number | undefined): number =>
    value !== undefined && Number.isFinite(value) ? Math.max(0, Math.min(limit, value)) : 0;
  return [clamp(radii[0]), clamp(radii[1]), clamp(radii[2]), clamp(radii[3])];
}

/**
 * Per-corner radii exactly as authored: `cornerRadii` when present (each
 * entry clamped into range), otherwise the uniform `cornerRadius` in all four
 * corners. This is the editor-facing value; see `resolveBoxedCornerRadii` for
 * the render-facing value that also resolves overlapping arcs.
 */
export function authoredCornerRadii(nodes: NodeMap, id: NodeId): CornerRadii | null {
  const node = nodes[id];
  if (!isCornerRadiusNode(node)) return null;
  const limit = Math.max(0, Math.min(node.size.width, node.size.height) / 2);
  if (node.cornerRadii !== undefined) return clampAll(node.cornerRadii, limit);
  const uniform = clampAll([node.cornerRadius, node.cornerRadius, node.cornerRadius, node.cornerRadius], limit);
  return uniform;
}

/**
 * Whether the node is in independent-corners mode. The presence of the
 * authored four-value array is the mode bit; the four values may initially be
 * equal to the uniform radius. This keeps all four handles visible immediately
 * after the user enables Independent corners, before the first per-corner drag.
 */
export function hasIndependentCorners(node: NodeMap[NodeId] | undefined): boolean {
  return isCornerRadiusNode(node) && node.cornerRadii !== undefined;
}

/**
 * Render-facing radii: clamps each corner to the box and then applies the CSS
 * overflow rule — when two adjacent radii sum to more than their shared edge,
 * every radius shrinks by the same factor so the arcs still meet cleanly.
 */
export function resolveBoxedCornerRadii(
  width: number,
  height: number,
  radii: CornerRadii,
): CornerRadii {
  const limit = Math.max(0, Math.min(width, height) / 2);
  const safe = clampAll(radii, limit);
  const [tl, tr, br, bl] = safe;
  const top = tl + tr;
  const right = tr + br;
  const bottom = br + bl;
  const left = bl + tl;
  // CSS overflow rule: only edges whose radii actually overflow shrink, and
  // every corner shares one factor so the arcs still meet.
  let factor = 1;
  if (width > 0 && top > width) factor = Math.min(factor, width / top);
  if (width > 0 && bottom > width) factor = Math.min(factor, width / bottom);
  if (height > 0 && left > height) factor = Math.min(factor, height / left);
  if (height > 0 && right > height) factor = Math.min(factor, height / right);
  if (factor >= 1) return safe;
  return [
    safe[0] * factor,
    safe[1] * factor,
    safe[2] * factor,
    safe[3] * factor,
  ];
}

/**
 * Local anchor of a corner's direct-manipulation handle: the midpoint of the
 * corner's rendered arc (the 45° point between the arc's two ends).
 *
 * Riding the arc itself — rather than the arc centre — keeps the handle in
 * lock-step with the applied radius from 0 to the box maximum, while the
 * opposite corners' midpoints stay far apart even at full rounding. A
 * zero-radius box keeps its floated handle `minInset` inside the corner so
 * it never collides with the resize handles on the corner points; from
 * roughly 48 screen px of radius upward the handle sits exactly on the arc.
 */
function cornerHandleLocalPoint(
  node: FrameNode | ImageNode | RectNode,
  corner: CornerIndex,
  minInset: number,
): Vec2 {
  const radii = resolveBoxedCornerRadii(
    node.size.width,
    node.size.height,
    authoredCornerRadiiFor(node),
  );
  const radius = radii[corner] ?? 0;
  const inset = Math.max(radius * ARC_MIDPOINT_FRACTION, minInset);
  const x = CORNER_X_SIGN[corner] === 1 ? inset : node.size.width - inset;
  const y = CORNER_Y_SIGN[corner] === 1 ? inset : node.size.height - inset;
  return { x, y };
}

function authoredCornerRadiiFor(node: FrameNode | ImageNode | RectNode): CornerRadii {
  const limit = Math.max(0, Math.min(node.size.width, node.size.height) / 2);
  if (node.cornerRadii !== undefined) return clampAll(node.cornerRadii, limit);
  return clampAll(
    [node.cornerRadius, node.cornerRadius, node.cornerRadius, node.cornerRadius],
    limit,
  );
}

/** Number of direct handles the node exposes: 1 uniform, 4 independent. */
export function cornerHandleCount(nodes: NodeMap, id: NodeId): number {
  const node = nodes[id];
  if (!isCornerRadiusNode(node)) return 0;
  return hasIndependentCorners(node) ? CORNER_COUNT : 1;
}

/**
 * World position of a corner's radius handle: the midpoint of that corner's
 * rendered arc, floated at least `CORNER_HANDLE_MIN_INSET_PX` inside the
 * corner while the radius is too small to clear the resize handles. Because
 * the anchor is the arc midpoint, the handle tracks the applied radius
 * exactly up to the box maximum — it never freezes part-way like a capped
 * inset — and opposite handles never converge. Uniform boxes anchor the
 * single handle at the top-right corner; independent boxes expose one
 * handle per corner.
 */
export function cornerRadiusHandleWorldPosition(
  nodes: NodeMap,
  id: NodeId,
  camera?: Camera | undefined,
  corner: CornerIndex = 1,
): Vec2 | null {
  const node = nodes[id];
  if (!isCornerRadiusNode(node)) return null;
  if (hasIndependentCorners(node) === false && corner !== 1) return null;
  const minInset = camera === undefined ? 0 : CORNER_HANDLE_MIN_INSET_PX / Math.max(camera.zoom, 0.0001);
  const local = cornerHandleLocalPoint(node, corner, minInset);
  return applyToPoint(worldMatrix(nodes, id), local);
}

/**
 * Screen-space hit test for the direct radius handles. Returns the grabbed
 * corner index, or `null` when no handle is under the pointer. Uniform boxes
 * own exactly one handle (top-right); independent boxes own all four.
 */
export function hitCornerRadiusHandle(
  nodes: NodeMap,
  id: NodeId,
  worldPoint: Vec2,
  camera: Camera,
): CornerIndex | null {
  const count = cornerHandleCount(nodes, id);
  if (count === 0) return null;
  const indices: readonly CornerIndex[] =
    count === 1 ? [1] : [0, 1, 2, 3];
  for (const corner of indices) {
    const handle = cornerRadiusHandleWorldPosition(nodes, id, camera, corner);
    if (handle === null) continue;
    const query = worldToScreen(camera, worldPoint);
    const screen = worldToScreen(camera, handle);
    if (Math.hypot(screen.x - query.x, screen.y - query.y) <= CORNER_RADIUS_HIT_RADIUS_PX) {
      return corner;
    }
  }
  return null;
}

/**
 * The pointer's raw inward inset from the grabbed corner, in local units —
 * the smaller of the two axis distances, unclamped. The drag mapping in
 * `CanvasStage` anchors radius deltas on this value, so grabbing the handle
 * never jumps the radius: only pointer *movement* changes the value.
 */
export function cornerPointerInsetFromWorldPoint(
  nodes: NodeMap,
  id: NodeId,
  worldPoint: Vec2,
  corner: CornerIndex = 1,
): number | null {
  const node = nodes[id];
  if (!isCornerRadiusNode(node)) return null;
  const inverse = invert(worldMatrix(nodes, id));
  if (inverse === null) return null;
  const local = applyToPoint(inverse, worldPoint);
  const fromX = CORNER_X_SIGN[corner] === 1 ? local.x : node.size.width - local.x;
  const fromY = CORNER_Y_SIGN[corner] === 1 ? local.y : node.size.height - local.y;
  return Math.min(fromX, fromY);
}

/**
 * Absolute world-point → radius projection: the pointer's inward inset
 * divided by the arc-midpoint fraction, so the value matches the handle
 * position the pointer is holding (the handle sits at radius × fraction).
 * The result is clamped to the visible range. Drag interaction prefers the
 * delta form — `cornerPointerInsetFromWorldPoint` plus the gesture's start
 * values — which cannot jump when the grab lands slightly off the handle.
 */
export function cornerRadiusFromWorldPoint(
  nodes: NodeMap,
  id: NodeId,
  worldPoint: Vec2,
  corner: CornerIndex = 1,
): number | null {
  const inset = cornerPointerInsetFromWorldPoint(nodes, id, worldPoint, corner);
  if (inset === null) return null;
  return clampCornerRadius(nodes, id, inset / ARC_MIDPOINT_FRACTION);
}

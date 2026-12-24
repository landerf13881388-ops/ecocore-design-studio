import { applyToPoint } from '../math/matrix';
import type { Rect } from '../math/rect';
import type { Vec2 } from '../math/vec2';
import type { NodeId } from '../scene/ids';
import { topLevelIds, worldMatrix } from '../scene/scene';
import type { NodeMap } from '../scene/scene';
import { worldToScreen, type Camera } from '../viewport/camera';
import { worldRotation } from './resize';

/**
 * Rotation handle: the pure geometry behind the M2d rotate slice.
 *
 * A drag points the node's own up-axis at the cursor around the
 * rotation-invariant centre, so every event recomputes absolutely from the
 * press-time pivot — no drift, and Shift snapping toggles live mid-drag.
 */

/** Gap between the selection's top edge and the rotate handle, screen px. */
export const ROTATE_HANDLE_OFFSET_PX = 24;
/** Painted handle radius, screen px. */
export const ROTATE_HANDLE_RADIUS_PX = 6;
/** Grab radius around the handle, screen px. */
export const ROTATE_HIT_RADIUS_PX = 9;
/** Shift-snap increment, in radians. */
export const ROTATE_SNAP = (15 * Math.PI) / 180;

/** Compact, signed angle text for transient rotate feedback. */
export function formatRotationLabel(angle: number, signed = false): string {
  if (!Number.isFinite(angle)) return '0°';
  const degrees = Math.round((angle * 180 / Math.PI) * 10) / 10;
  const clean = Math.abs(degrees) < 0.05 ? 0 : degrees;
  const prefix = signed && clean > 0 ? '+' : '';
  return `${prefix}${clean}°`;
}

/** World centre of a node — the rotation-invariant pivot; `null` when unknown. */
export function worldCenter(nodes: NodeMap, id: NodeId): Vec2 | null {
  const node = nodes[id];
  if (node === undefined) return null;
  return applyToPoint(worldMatrix(nodes, id), {
    x: node.size.width / 2,
    y: node.size.height / 2,
  });
}

/**
 * World rotation of a node's parent, 0 at the root. `node.rotation` is
 * relative to this, so a drag computes the world angle first and then
 * subtracts the parent frame.
 */
export function parentRotation(nodes: NodeMap, id: NodeId): number {
  const parent = nodes[id]?.parent;
  if (parent === null || parent === undefined) return 0;
  if (nodes[parent] === undefined) return 0;
  return worldRotation(nodes, parent);
}

/**
 * World position of the rotate handle: above the top-edge midpoint along
 * the node's own up-axis, pushed out by a constant screen gap so it floats
 * clear of the box at any zoom.
 */
export function rotateHandleWorldPosition(
  nodes: NodeMap,
  id: NodeId,
  camera: Camera,
): Vec2 | null {
  const node = nodes[id];
  if (node === undefined) return null;
  const top = applyToPoint(worldMatrix(nodes, id), {
    x: node.size.width / 2,
    y: 0,
  });
  const theta = worldRotation(nodes, id);
  // Local −y axis in world: R(θ)·(0,−1) = (sinθ, −cosθ).
  const gap = ROTATE_HANDLE_OFFSET_PX / camera.zoom;
  return { x: top.x + Math.sin(theta) * gap, y: top.y - Math.cos(theta) * gap };
}

/** Whether a world point lands within grab radius of the rotate handle. */
export function hitRotateHandle(
  nodes: NodeMap,
  id: NodeId,
  worldPoint: Vec2,
  camera: Camera,
): boolean {
  const handle = rotateHandleWorldPosition(nodes, id, camera);
  if (handle === null) return false;
  const query = worldToScreen(camera, worldPoint);
  const screen = worldToScreen(camera, handle);
  return Math.hypot(screen.x - query.x, screen.y - query.y) <= ROTATE_HIT_RADIUS_PX;
}

/**
 * Absolute `node.rotation` pointing the node's up-axis at a world cursor.
 * The visual (world) angle snaps to 15° with Shift; the returned value is
 * normalised to (−π, π].
 */
export function computeRotation(
  center: Vec2,
  parentAngle: number,
  cursor: Vec2,
  snap: boolean,
): number {
  // atan2 frame: node-up (0,−1) sits at −π/2, so the delta from there is the
  // world angle the node's rotation must equal (modulo the parent frame).
  let world = Math.atan2(cursor.y - center.y, cursor.x - center.x) + Math.PI / 2;
  if (snap) world = Math.round(world / ROTATE_SNAP) * ROTATE_SNAP;
  const relative = world - parentAngle;
  return Math.atan2(Math.sin(relative), Math.cos(relative));
}

/**
 * Selectable rotation roots: top-level ids minus hidden or locked subtrees.
 * Rotation is rigid, so containers turn as one and their children ride along
 * — unlike resize, descendants never need their own update.
 */
export function collectRotateRoots(nodes: NodeMap, ids: readonly NodeId[]): NodeId[] {
  const blocked = (id: NodeId): boolean => {
    let current: NodeId | null = id;
    const guard = new Set<NodeId>();
    while (current !== null && !guard.has(current)) {
      guard.add(current);
      // Annotated: the type otherwise cycles through `current = node.parent`.
      const node: NodeMap[NodeId] | undefined = nodes[current];
      if (node === undefined) return true;
      if (!node.visible || node.locked) return true;
      current = node.parent;
    }
    return false;
  };
  return topLevelIds(nodes, ids).filter((id) => !blocked(id));
}

/**
 * Signed sweep from one cursor to another around a pivot, in (−π, π].
 * Absolute in both cursors, so the same pointer position always yields the
 * same delta — Shift snapping toggles live mid-drag like everything else.
 */
export function rotationDelta(pivot: Vec2, from: Vec2, to: Vec2, snap: boolean): number {
  const a = Math.atan2(from.y - pivot.y, from.x - pivot.x);
  const b = Math.atan2(to.y - pivot.y, to.x - pivot.x);
  const delta = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  if (snap) return Math.round(delta / ROTATE_SNAP) * ROTATE_SNAP;
  return delta;
}

/**
 * World position of the common rotate grip: above the shared top edge along
 * the screen up-axis, pushed out by the same constant gap as the single grip.
 */
export function commonRotateHandlePosition(bounds: Rect, camera: Camera): Vec2 {
  const gap = ROTATE_HANDLE_OFFSET_PX / camera.zoom;
  return { x: bounds.x + bounds.width / 2, y: bounds.y - gap };
}

/** Whether a world point lands within grab radius of the common grip. */
export function hitCommonRotateHandle(
  bounds: Rect,
  worldPoint: Vec2,
  camera: Camera,
): boolean {
  const handle = commonRotateHandlePosition(bounds, camera);
  const query = worldToScreen(camera, worldPoint);
  const screen = worldToScreen(camera, handle);
  return Math.hypot(screen.x - query.x, screen.y - query.y) <= ROTATE_HIT_RADIUS_PX;
}

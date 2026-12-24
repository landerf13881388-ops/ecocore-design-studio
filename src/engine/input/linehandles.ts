import { applyToPoint } from '../math/matrix';
import type { Vec2 } from '../math/vec2';
import type { NodeId } from '../scene/ids';
import type { SceneNode } from '../scene/node';
import { localMatrix, worldMatrix } from '../scene/scene';
import type { NodeMap } from '../scene/scene';
import { worldToScreen, type Camera } from '../viewport/camera';
import type { LineFrame } from './create';
import { lineFrame } from './create';

/**
 * Line endpoints: the pure geometry behind a line's own handles.
 *
 * A line is a thin rotated frame, so it has no shape box to resize — it has
 * two endpoint dots that set length and direction directly, the way a line
 * behaves in Figma or XD. All functions are total and side-effect free; the
 * stage converts the pointer into the node's parent space and these helpers
 * do the arithmetic, mirroring the creation drag's modifier language
 * (Shift locks the angle, Alt grows both ways).
 */

/** Painted endpoint dot radius, screen px. */
export const LINE_ENDPOINT_RADIUS_PX = 4;
/** Grab radius around an endpoint dot, screen px. */
export const LINE_ENDPOINT_HIT_RADIUS_PX = 8;
/** Endpoint drags snap to this angle increment, radians (45°). */
const ENDPOINT_ANGLE_STEP = Math.PI / 4;

/** A line's two ends: `start` is the local-origin end, `end` the far one. */
export type LineEndpoint = 'start' | 'end';
export const LINE_ENDPOINTS: readonly LineEndpoint[] = ['start', 'end'];

/** A point on the frame's local horizontal centreline. */
function endpointLocal(node: SceneNode, endpoint: LineEndpoint): Vec2 {
  return { x: endpoint === 'start' ? 0 : node.size.width, y: node.size.height / 2 };
}

/**
 * World points of a line's endpoints — exactly where the dots paint and where
 * `hitLineEndpoint` grabs. `null` for anything that is not a line.
 */
export function lineEndpointWorldPositions(
  nodes: NodeMap,
  id: NodeId,
): Record<LineEndpoint, Vec2> | null {
  const node = nodes[id];
  if (node === undefined || node.type !== 'line') return null;
  const matrix = worldMatrix(nodes, id);
  return {
    start: applyToPoint(matrix, endpointLocal(node, 'start')),
    end: applyToPoint(matrix, endpointLocal(node, 'end')),
  };
}

/**
 * Which endpoint dot a world point grabs, or `null`. Grabs are measured in
 * screen px, so the dots feel the same at any zoom; the nearer dot wins when
 * a very short line puts both within reach.
 */
export function hitLineEndpoint(
  nodes: NodeMap,
  id: NodeId,
  worldPoint: Vec2,
  camera: Camera,
): LineEndpoint | null {
  const positions = lineEndpointWorldPositions(nodes, id);
  if (positions === null) return null;
  const query = worldToScreen(camera, worldPoint);
  let hit: LineEndpoint | null = null;
  let best = LINE_ENDPOINT_HIT_RADIUS_PX;
  for (const endpoint of LINE_ENDPOINTS) {
    const screen = worldToScreen(camera, positions[endpoint]);
    const distance = Math.hypot(screen.x - query.x, screen.y - query.y);
    if (distance < best) {
      hit = endpoint;
      best = distance;
    }
  }
  return hit;
}

/** Press-time state of an endpoint drag, in the node's own parent space. */
export interface LineEndpointDrag {
  /** The endpoint that stays put — the drag mirrors around it. */
  readonly anchor: Vec2;
  /** The press-time centre: Alt grows both ways from it. */
  readonly center: Vec2;
  /** Stroke thickness the new frame keeps. */
  readonly strokeWidth: number;
}

/**
 * Snapshots everything an endpoint drag needs, in the node's parent space, so
 * every move recomputes absolutely from the press — no drift, and the live
 * Shift/Alt toggles stay honest.
 */
export function lineEndpointDragStart(
  nodes: NodeMap,
  id: NodeId,
  endpoint: LineEndpoint,
): LineEndpointDrag | null {
  const node = nodes[id];
  if (node === undefined || node.type !== 'line') return null;
  const matrix = localMatrix(node);
  const fixed = endpointLocal(node, endpoint === 'start' ? 'end' : 'start');
  return {
    anchor: applyToPoint(matrix, fixed),
    center: applyToPoint(matrix, {
      x: node.size.width / 2,
      y: node.size.height / 2,
    }),
    strokeWidth: node.strokes[0]?.width ?? node.size.height,
  };
}

export interface LineEndpointMoveOptions {
  readonly drag: LineEndpointDrag;
  /** Cursor in the same parent space as the drag snapshot. */
  readonly cursor: Vec2;
  /** Shift: lock the angle to 45° steps, length still free. */
  readonly angleSnap?: boolean;
  /** Alt: the centre stays put and both endpoints move. */
  readonly symmetric?: boolean;
}

export interface LineEndpointPoints {
  /** The endpoint that follows the cursor, after the modifier language. */
  readonly moving: Vec2;
  /** The endpoint that holds still — with Alt it mirrors the moving one. */
  readonly fixed: Vec2;
}

/**
 * The two endpoints a dragged endpoint produces, in parent space: the
 * opposite end holds still (Alt: the centre does and both ends mirror), and
 * Shift locks the moving offset to 45° steps. Exposed separately from the
 * frame so the stage can apply a smart-guide correction to the moving end
 * before the frame is re-solved.
 */
export function lineEndpointDragPoints(options: LineEndpointMoveOptions): LineEndpointPoints {
  const { drag, cursor } = options;
  const symmetric = options.symmetric === true;
  const pivot = symmetric ? drag.center : drag.anchor;
  let dx = cursor.x - pivot.x;
  let dy = cursor.y - pivot.y;
  if (options.angleSnap === true) {
    const length = Math.hypot(dx, dy);
    if (length > 0) {
      const angle = Math.round(Math.atan2(dy, dx) / ENDPOINT_ANGLE_STEP) * ENDPOINT_ANGLE_STEP;
      dx = Math.cos(angle) * length;
      dy = Math.sin(angle) * length;
    }
  }
  return {
    moving: { x: pivot.x + dx, y: pivot.y + dy },
    fixed: symmetric ? { x: pivot.x - dx, y: pivot.y - dy } : pivot,
  };
}

/**
 * The frame a dragged endpoint produces: the opposite endpoint holds still
 * (Alt: the centre holds still), the dragged one follows the cursor, and the
 * frame is re-solved from the two — so length and direction are set in one
 * gesture, exactly like the creation drag.
 */
export function lineEndpointFrame(options: LineEndpointMoveOptions): LineFrame {
  const { moving, fixed } = lineEndpointDragPoints(options);
  return lineFrame(fixed, moving, options.drag.strokeWidth);
}

/**
 * Slides the dragged endpoint along its locked direction until it lands on
 * one axis of `target`.
 *
 * Shift locks the segment's angle, so a smart-guide correction may not bend
 * it: the endpoint travels the pivot→cursor ray instead, which keeps the
 * angle exactly while the matched coordinate lands on the target. Returns
 * `null` when the ray never varies along `axis` (a horizontal ray cannot
 * meet a y-target), leaving the correction to the other axis or none.
 */
export function lineEndpointRaySnapPoint(
  pivot: Vec2,
  moving: Vec2,
  target: Vec2,
  axis: 'x' | 'y',
): Vec2 | null {
  const dx = moving.x - pivot.x;
  const dy = moving.y - pivot.y;
  const along = axis === 'x' ? dx : dy;
  if (Math.abs(along) < 1e-9) return null;
  const t = (target[axis] - pivot[axis]) / along;
  return { x: pivot.x + dx * t, y: pivot.y + dy * t };
}

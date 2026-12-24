import { applyToPoint, toInversePoint } from '../math/matrix';
import { pathLocalBounds } from '../scene/path';
import type { Rect } from '../math/rect';
import type { Vec2 } from '../math/vec2';
import type { NodeId } from '../scene/ids';
import type { PathContour, PathPoint, SceneNode, Size } from '../scene/node';
import { worldMatrix } from '../scene/scene';
import type { NodeMap } from '../scene/scene';
import { worldToScreen, type Camera } from '../viewport/camera';
import { lineFrame } from './create';
import { projectedWorldMatrix, type FreshBox } from './multiresize';
import {
  HANDLE_FRACTION,
  HANDLE_HIT_RADIUS_PX,
  MIN_RESIZE_SIZE,
  OPPOSITE_HANDLE,
  RESIZE_HANDLES,
  textScaleForHandle,
  worldRotation,
  type ResizeHandle,
} from './resize';
import { ROTATE_HANDLE_OFFSET_PX, ROTATE_HIT_RADIUS_PX, worldCenter } from './rotate';

/**
 * Unified Oriented Bounding Box (OBB) & Affine Transform Engine (v59.0).
 *
 * Replaces the legacy axis-aligned multi-selection box and naive local-size
 * multiplication with a single coordinate-frame-invariant transform model:
 *
 * 1. Every selection — single shape, lone Group, or multi-selection — has an
 *    exact world-space `OrientedBox` (`{ center, width, height, rotation }`).
 * 2. Rotating a multi-selection or Group rotates its OBB rigidly with the
 *    objects (zero AABB inflation/pumping), orbiting all 8 handles and the
 *    rotate grip in lockstep.
 * 3. Resizing along any OBB (0° or rotated) applies a true world-space affine
 *    scale matrix in the OBB's own `(u, v)` frame:
 *    - `LineNode`: transforms exact endpoints `p0, p1` and reconstructs
 *      `lineFrame(p0', p1', strokeWidth)` — lines shorten/lengthen cleanly
 *      at any angle with constant stroke width and never collapse into each
 *      other.
 *    - `PathNode`: transforms world contour anchors & Bézier handles directly
 *      and refits cleanly in parent space — rotated curves and arrows scale
 *      and pass-through mirror with exact geometry.
 *    - Boxes (`rect`, `ellipse`, `frame`, `image`, `text`): projects the OBB
 *      scale onto the child's rotated local basis vectors `(e_u, e_v)` so
 *      90°-rotated shapes swap axes cleanly and oblique shapes deform without
 *      shear or axis inversion.
 * 4. Figma-style outside-corner rotation zones complement the top rotate grip
 *    on single nodes, Groups, and multi-selections.
 */

export interface OrientedBox {
  readonly center: Vec2;
  readonly width: number;
  readonly height: number;
  /** World-space clockwise rotation in radians. */
  readonly rotation: number;
}

export type CornerHandle = 'nw' | 'ne' | 'se' | 'sw';

export const CORNER_HANDLES: readonly CornerHandle[] = ['nw', 'ne', 'se', 'sw'];

/** Outer reach (screen px from corner centre) of the Figma-style corner rotate ring. */
export const CORNER_ROTATE_OUTER_PX = 13;

/** Minimum on-screen width/height (in CSS px) required before corner-outside rotation engages. */
export const CORNER_ROTATE_MIN_SCREEN_DIM_PX = 28;

/** Minimum span below which degenerate-axis handle disambiguation engages. */
const DEGENERATE_AXIS_SIZE = 2;

const EPSILON = 1e-9;

function normalizeAngle(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Unit local right (`u`) and down (`v`) axes of an OBB in world space. */
export function obbAxes(rotation: number): { readonly u: Vec2; readonly v: Vec2 } {
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  return {
    u: { x: cos, y: sin },
    v: { x: -sin, y: cos },
  };
}

/** Converts an offset relative to `obb.center` in `(u, v)` space into world coordinates. */
export function obbLocalToWorld(obb: OrientedBox, localOffset: Vec2): Vec2 {
  const { u, v } = obbAxes(obb.rotation);
  return {
    x: obb.center.x + localOffset.x * u.x + localOffset.y * v.x,
    y: obb.center.y + localOffset.x * u.y + localOffset.y * v.y,
  };
}

/** Converts a world point into `(u, v)` coordinates relative to `obb.center`. */
export function obbWorldToLocal(obb: OrientedBox, worldPoint: Vec2): Vec2 {
  const { u, v } = obbAxes(obb.rotation);
  const dx = worldPoint.x - obb.center.x;
  const dy = worldPoint.y - obb.center.y;
  return {
    x: dx * u.x + dy * u.y,
    y: dx * v.x + dy * v.y,
  };
}

/** Converts an axis-aligned `Rect` to an `OrientedBox` (default rotation 0). */
export function rectToObb(rect: Rect, rotation = 0): OrientedBox {
  return {
    center: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 },
    width: rect.width,
    height: rect.height,
    rotation: normalizeAngle(rotation),
  };
}

/** World positions of all 8 resize handles on `obb`. */
export function obbHandlePositions(obb: OrientedBox): Record<ResizeHandle, Vec2> {
  const out = {} as Record<ResizeHandle, Vec2>;
  for (const handle of RESIZE_HANDLES) {
    const [fx, fy] = HANDLE_FRACTION[handle];
    out[handle] = obbLocalToWorld(obb, {
      x: (fx - 0.5) * obb.width,
      y: (fy - 0.5) * obb.height,
    });
  }
  return out;
}

/** World corners `[nw, ne, se, sw]` of `obb` in clockwise order. */
export function obbCorners(obb: OrientedBox): readonly [Vec2, Vec2, Vec2, Vec2] {
  const pos = obbHandlePositions(obb);
  return [pos.nw, pos.ne, pos.se, pos.sw];
}

/** Tight world-space AABB enclosing `obb`. */
export function obbToAabb(obb: OrientedBox): Rect {
  const corners = obbCorners(obb);
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const c of corners) {
    if (c.x < minX) minX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.x > maxX) maxX = c.x;
    if (c.y > maxY) maxY = c.y;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** World-space `OrientedBox` of a single non-group node, or `null`. */
export function nodeWorldObb(nodes: NodeMap, id: NodeId): OrientedBox | null {
  const node = nodes[id];
  if (node === undefined || node.type === 'group') return null;
  const center = worldCenter(nodes, id);
  if (center === null) return null;
  return {
    center,
    width: node.size.width,
    height: node.size.height,
    rotation: normalizeAngle(worldRotation(nodes, id)),
  };
}

/**
 * Tightest `OrientedBox` oriented at `boxRotation` enclosing all `leaves`.
 *
 * Projects exact world geometry onto `(u, v)`:
 * - Ellipses use their exact analytical rotated-ellipse support function so
 *   rotating an ellipse inside a selection never inflates the frame.
 * - Paths project their exact contour bounds transformed into world space.
 * - Lines, rects, frames, images, and text project their 4 world box corners
 *   (which for lines is the exact length × strokeWidth rotated ink band).
 */
export function computeSelectionObb(
  nodes: NodeMap,
  leaves: readonly NodeId[],
  boxRotation = 0,
): OrientedBox | null {
  if (leaves.length === 0) return null;
  const rot = normalizeAngle(boxRotation);
  const { u, v } = obbAxes(rot);
  let minU = Number.POSITIVE_INFINITY;
  let maxU = Number.NEGATIVE_INFINITY;
  let minV = Number.POSITIVE_INFINITY;
  let maxV = Number.NEGATIVE_INFINITY;
  let count = 0;

  const includePoint = (p: Vec2): void => {
    const pu = p.x * u.x + p.y * u.y;
    const pv = p.x * v.x + p.y * v.y;
    if (pu < minU) minU = pu;
    if (pu > maxU) maxU = pu;
    if (pv < minV) minV = pv;
    if (pv > maxV) maxV = pv;
    count += 1;
  };

  for (const id of leaves) {
    const node = nodes[id];
    if (node === undefined || node.type === 'group') continue;
    const matrix = worldMatrix(nodes, id);
    if (node.type === 'ellipse') {
      const center = applyToPoint(matrix, { x: node.size.width / 2, y: node.size.height / 2 });
      const nodeRot = worldRotation(nodes, id);
      const delta = nodeRot - rot;
      const cosD = Math.cos(delta);
      const sinD = Math.sin(delta);
      const rx = node.size.width / 2;
      const ry = node.size.height / 2;
      // Support radius of rotated ellipse along u and v axes.
      const extentU = Math.hypot(rx * cosD, ry * sinD);
      const extentV = Math.hypot(rx * sinD, ry * cosD);
      const cu = center.x * u.x + center.y * u.y;
      const cv = center.x * v.x + center.y * v.y;
      if (cu - extentU < minU) minU = cu - extentU;
      if (cu + extentU > maxU) maxU = cu + extentU;
      if (cv - extentV < minV) minV = cv - extentV;
      if (cv + extentV > maxV) maxV = cv + extentV;
      count += 1;
      continue;
    }
    const w = node.size.width;
    const h = node.size.height;
    includePoint(applyToPoint(matrix, { x: 0, y: 0 }));
    includePoint(applyToPoint(matrix, { x: w, y: 0 }));
    includePoint(applyToPoint(matrix, { x: w, y: h }));
    includePoint(applyToPoint(matrix, { x: 0, y: h }));
  }

  if (count === 0 || !Number.isFinite(minU)) return null;
  const width = Math.max(0, maxU - minU);
  const height = Math.max(0, maxV - minV);
  const midU = (minU + maxU) / 2;
  const midV = (minV + maxV) / 2;
  return {
    center: {
      x: midU * u.x + midV * v.x,
      y: midU * u.y + midV * v.y,
    },
    width,
    height,
    rotation: rot,
  };
}

/** World position of the top rotate grip on `obb` (orbits smoothly with `obb.rotation`). */
export function obbRotateHandlePosition(obb: OrientedBox, camera: Camera): Vec2 {
  const topMid = obbLocalToWorld(obb, { x: 0, y: -obb.height / 2 });
  const gap = ROTATE_HANDLE_OFFSET_PX / Math.max(camera.zoom, EPSILON);
  // Upward normal in world space is -v = (sin θ, -cos θ).
  return {
    x: topMid.x + Math.sin(obb.rotation) * gap,
    y: topMid.y - Math.cos(obb.rotation) * gap,
  };
}

/** Whether `worldPoint` hits the top rotate grip of `obb`. */
export function hitObbRotateHandle(
  obb: OrientedBox,
  worldPoint: Vec2,
  camera: Camera,
): boolean {
  const handle = obbRotateHandlePosition(obb, camera);
  const query = worldToScreen(camera, worldPoint);
  const screen = worldToScreen(camera, handle);
  return Math.hypot(screen.x - query.x, screen.y - query.y) <= ROTATE_HIT_RADIUS_PX;
}

/**
 * Nearest visible resize handle on `obb` within screen grab radius, or `null`.
 * Includes degenerate-axis disambiguation so thin slivers and collinear lines
 * always pick the handle on the cursor's side.
 */
export function hitObbResizeHandle(
  obb: OrientedBox,
  worldPoint: Vec2,
  camera: Camera,
  visibleHandles: readonly ResizeHandle[] = RESIZE_HANDLES,
): ResizeHandle | null {
  const positions = obbHandlePositions(obb);
  const query = worldToScreen(camera, worldPoint);
  const local = obbWorldToLocal(obb, worldPoint);
  let candidates = visibleHandles;

  if (obb.width <= DEGENERATE_AXIS_SIZE) {
    const rightSide = local.x >= 0;
    const sideHandles: readonly ResizeHandle[] = rightSide ? ['e', 'ne', 'se'] : ['w', 'nw', 'sw'];
    const filtered = candidates.filter((h) => sideHandles.includes(h));
    if (filtered.length > 0) candidates = filtered;
  }
  if (obb.height <= DEGENERATE_AXIS_SIZE) {
    const bottomSide = local.y >= 0;
    const sideHandles: readonly ResizeHandle[] = bottomSide ? ['s', 'se', 'sw'] : ['n', 'ne', 'nw'];
    const filtered = candidates.filter((h) => sideHandles.includes(h));
    if (filtered.length > 0) candidates = filtered;
  }

  let best: ResizeHandle | null = null;
  let bestDistance = HANDLE_HIT_RADIUS_PX;
  for (const handle of candidates) {
    const screen = worldToScreen(camera, positions[handle]);
    const distance = Math.hypot(screen.x - query.x, screen.y - query.y);
    if (distance <= bestDistance) {
      best = handle;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Figma-style outside-corner rotation zone hit-test.
 *
 * Matches strictly OUTSIDE the OBB's interior, beyond the resize handle grab
 * radius (`HANDLE_HIT_RADIUS_PX`), and within `CORNER_ROTATE_OUTER_PX` of any
 * of the 4 corners (`nw`, `ne`, `se`, `sw`). Never steals clicks inside the
 * box or on a resize handle.
 */
export function hitObbCornerRotateZone(
  obb: OrientedBox,
  worldPoint: Vec2,
  camera: Camera,
): CornerHandle | null {
  const screenMinDim = Math.min(obb.width, obb.height) * Math.max(camera.zoom, EPSILON);
  if (screenMinDim < CORNER_ROTATE_MIN_SCREEN_DIM_PX) return null;

  const local = obbWorldToLocal(obb, worldPoint);
  const halfW = obb.width / 2;
  const halfH = obb.height / 2;
  // Must be strictly outside the OBB interior (with 1 screen-px safety pad so
  // clicking right on the inner border never accidentally initiates rotate).
  const pad = 1 / Math.max(camera.zoom, EPSILON);
  const insideX = Math.abs(local.x) <= halfW + pad;
  const insideY = Math.abs(local.y) <= halfH + pad;
  if (insideX && insideY) return null;

  const positions = obbHandlePositions(obb);
  const query = worldToScreen(camera, worldPoint);
  // Gently taper the outer reach for moderately small boxes (28–64 screen px)
  // while keeping the full CORNER_ROTATE_OUTER_PX feel for normal-sized boxes.
  const sizeScale = Math.min(1, (screenMinDim - CORNER_ROTATE_MIN_SCREEN_DIM_PX) / 36);
  let best: CornerHandle | null = null;
  let bestDistance =
    HANDLE_HIT_RADIUS_PX + (CORNER_ROTATE_OUTER_PX - HANDLE_HIT_RADIUS_PX) * (0.5 + 0.5 * sizeScale);
  for (const corner of CORNER_HANDLES) {
    const screen = worldToScreen(camera, positions[corner]);
    const distance = Math.hypot(screen.x - query.x, screen.y - query.y);
    if (distance > HANDLE_HIT_RADIUS_PX && distance <= bestDistance) {
      best = corner;
      bestDistance = distance;
    }
  }
  return best;
}

export interface ObbScaleOptions {
  readonly preserveAspect: boolean;
  readonly fromCenter: boolean;
  readonly allowFlip?: boolean;
}

export interface ObbScaleResult {
  /** Signed scale along the OBB's local X (`u`) axis. Negative means flipped. */
  readonly scaleX: number;
  /** Signed scale along the OBB's local Y (`v`) axis. Negative means flipped. */
  readonly scaleY: number;
  /** Press-time world anchor (opposite edge/corner or OBB center). */
  readonly anchorWorld: Vec2;
  /** OBB orientation in radians along which `(scaleX, scaleY)` acts. */
  readonly rotation: number;
  /** Resulting oriented box after applying `(scaleX, scaleY)`. */
  readonly obb: OrientedBox;
  /** Uniform font scale for text leaves. */
  readonly textScale: number;
  readonly flippedX: boolean;
  readonly flippedY: boolean;
}

/**
 * Computes an oriented affine scale of `obb0` driven by dragging `handle` to
 * `cursorWorld`. Works identically at `0°` and at any rotated OBB angle, with
 * full support for aspect-lock, Alt from-center, and signed pass-through flip.
 */
export function computeObbScale(
  obb0: OrientedBox,
  handle: ResizeHandle,
  cursorWorld: Vec2,
  options: ObbScaleOptions,
): ObbScaleResult {
  const [hfx, hfy] = HANDLE_FRACTION[handle];
  const [gfx, gfy] = options.fromCenter
    ? ([0.5, 0.5] as const)
    : HANDLE_FRACTION[OPPOSITE_HANDLE[handle]];

  const anchorLocal: Vec2 = {
    x: (gfx - 0.5) * obb0.width,
    y: (gfy - 0.5) * obb0.height,
  };
  const anchorWorld = obbLocalToWorld(obb0, anchorLocal);
  const cursorLocal = obbWorldToLocal(obb0, cursorWorld);

  const dirX = Math.sign(hfx - gfx);
  const dirY = Math.sign(hfy - gfy);
  const span = options.fromCenter ? 2 : 1;
  const allowFlip = options.allowFlip === true;

  const rawW = dirX === 0 ? obb0.width : (cursorLocal.x - anchorLocal.x) * dirX * span;
  const rawH = dirY === 0 ? obb0.height : (cursorLocal.y - anchorLocal.y) * dirY * span;

  const flippedX = allowFlip && dirX !== 0 && rawW < 0;
  const flippedY = allowFlip && dirY !== 0 && rawH < 0;
  let magW = allowFlip && dirX !== 0 ? Math.abs(rawW) : rawW;
  let magH = allowFlip && dirY !== 0 ? Math.abs(rawH) : rawH;

  if (
    options.preserveAspect &&
    dirX !== 0 &&
    dirY !== 0 &&
    obb0.width > EPSILON &&
    obb0.height > EPSILON
  ) {
    const s = Math.max(magW / obb0.width, magH / obb0.height);
    magW = obb0.width * s;
    magH = obb0.height * s;
  }

  magW = Math.max(MIN_RESIZE_SIZE, magW);
  magH = Math.max(MIN_RESIZE_SIZE, magH);

  const absScaleX = dirX === 0 || obb0.width <= EPSILON ? 1 : magW / obb0.width;
  const absScaleY = dirY === 0 || obb0.height <= EPSILON ? 1 : magH / obb0.height;
  const scaleX = flippedX ? -absScaleX : absScaleX;
  const scaleY = flippedY ? -absScaleY : absScaleY;

  const nextCenterLocal: Vec2 = {
    x: anchorLocal.x + (0 - anchorLocal.x) * scaleX,
    y: anchorLocal.y + (0 - anchorLocal.y) * scaleY,
  };
  const nextObb: OrientedBox = {
    center: obbLocalToWorld(obb0, nextCenterLocal),
    width: dirX === 0 ? obb0.width : magW,
    height: dirY === 0 ? obb0.height : magH,
    rotation: obb0.rotation,
  };

  return {
    scaleX,
    scaleY,
    anchorWorld,
    rotation: obb0.rotation,
    obb: nextObb,
    textScale: textScaleForHandle(handle, absScaleX, absScaleY),
    flippedX,
    flippedY,
  };
}

/** Transforms a world point through the affine scale defined by `scale`. */
export function applyObbScaleToPoint(
  point: Vec2,
  scale: Pick<ObbScaleResult, 'anchorWorld' | 'rotation' | 'scaleX' | 'scaleY'>,
): Vec2 {
  const cos = Math.cos(scale.rotation);
  const sin = Math.sin(scale.rotation);
  const dx = point.x - scale.anchorWorld.x;
  const dy = point.y - scale.anchorWorld.y;
  const lx = (dx * cos + dy * sin) * scale.scaleX;
  const ly = (-dx * sin + dy * cos) * scale.scaleY;
  return {
    x: scale.anchorWorld.x + lx * cos - ly * sin,
    y: scale.anchorWorld.y + lx * sin + ly * cos,
  };
}

/** Press-time world snapshot for one leaf in an OBB multi-resize gesture. */
export type ObbLeafSnapshot =
  | {
      readonly kind: 'line';
      readonly p0: Vec2;
      readonly p1: Vec2;
      readonly strokeWidth: number;
      readonly size: Size;
    }
  | {
      readonly kind: 'path';
      readonly center: Vec2;
      readonly size: Size;
      readonly worldRotation: number;
      readonly worldContours: readonly PathContour[];
    }
  | {
      readonly kind: 'box';
      readonly center: Vec2;
      readonly size: Size;
      readonly worldRotation: number;
      readonly fontSize?: number;
      readonly letterSpacing?: number;
      readonly paragraphSpacing?: number;
    };

/** Captures press-time world snapshots for all leaves participating in a multi-resize. */
export function captureObbLeafSnapshots(
  nodes: NodeMap,
  leaves: readonly NodeId[],
): Map<NodeId, ObbLeafSnapshot> {
  const snapshots = new Map<NodeId, ObbLeafSnapshot>();
  for (const leaf of leaves) {
    const node = nodes[leaf];
    if (node === undefined || node.type === 'group') continue;
    const matrix = worldMatrix(nodes, leaf);
    if (node.type === 'line') {
      const cy = node.size.height / 2;
      const strokeWidth = Math.max(1, node.strokes[0]?.width ?? node.size.height);
      snapshots.set(leaf, {
        kind: 'line',
        p0: applyToPoint(matrix, { x: 0, y: cy }),
        p1: applyToPoint(matrix, { x: node.size.width, y: cy }),
        strokeWidth,
        size: { ...node.size },
      });
      continue;
    }
    const center = worldCenter(nodes, leaf);
    if (center === null) continue;
    const wRot = normalizeAngle(worldRotation(nodes, leaf));
    if (node.type === 'path') {
      const worldContours: PathContour[] = node.contours.map((contour) => ({
        closed: contour.closed,
        points: contour.points.map((pt): PathPoint => {
          const wp = applyToPoint(matrix, { x: pt.x, y: pt.y });
          return {
            x: wp.x,
            y: wp.y,
            ...(pt.handleIn === undefined ? {} : { handleIn: applyToPoint(matrix, pt.handleIn) }),
            ...(pt.handleOut === undefined
              ? {}
              : { handleOut: applyToPoint(matrix, pt.handleOut) }),
          };
        }),
      }));
      snapshots.set(leaf, {
        kind: 'path',
        center,
        size: { ...node.size },
        worldRotation: wRot,
        worldContours,
      });
      continue;
    }
    snapshots.set(leaf, {
      kind: 'box',
      center,
      size: { ...node.size },
      worldRotation: wRot,
      ...(node.type === 'text'
        ? {
            fontSize: node.fontSize,
            letterSpacing: node.letterSpacing,
            ...(node.paragraphSpacing === undefined
              ? {}
              : { paragraphSpacing: node.paragraphSpacing }),
          }
        : {}),
    });
  }
  return snapshots;
}

export interface SolvedLeafTransform {
  readonly position: Vec2;
  readonly size: Size;
  readonly rotation: number;
  readonly contours?: readonly PathContour[];
  readonly points?: readonly PathPoint[];
  readonly fontSize?: number;
  readonly letterSpacing?: number;
  readonly paragraphSpacing?: number;
  /** Whether the geometry should be written unrounded (lines need full precision). */
  readonly exactGeometry?: boolean;
}

/**
 * Computes the new world rotation for a box leaf whose initial world angle was
 * `leafWorldRot` when scaled by `(scaleX, scaleY)` inside an OBB at `obbRot`.
 */
function solveBoxWorldRotation(
  leafWorldRot: number,
  size0: Size,
  obbRot: number,
  scaleX: number,
  scaleY: number,
): number {
  const absX = Math.abs(scaleX);
  const absY = Math.abs(scaleY);
  const flippedSingle = (scaleX < 0) !== (scaleY < 0);
  const delta = normalizeAngle(leafWorldRot - obbRot);

  // Uniform non-reflected scale preserves exact angle with zero drift.
  if (!flippedSingle && Math.abs(absX - absY) <= 1e-6) {
    return leafWorldRot;
  }
  // Cardinal relative orientations (0°, ±90°, 180°) stay cleanly axis-locked.
  if (Math.abs(Math.sin(2 * delta)) <= 1e-6) {
    return leafWorldRot;
  }

  const cosD = Math.cos(delta);
  const sinD = Math.sin(delta);
  let nextDelta: number;
  if (size0.width >= size0.height) {
    const ux = absX * cosD;
    const uy = (flippedSingle ? -1 : 1) * absY * sinD;
    nextDelta = Math.atan2(uy, ux);
  } else {
    const vx = (flippedSingle ? 1 : -1) * absX * sinD;
    const vy = absY * cosD;
    nextDelta = Math.atan2(vy, vx) - Math.PI / 2;
  }
  return normalizeAngle(obbRot + nextDelta);
}

/** World rotation of `id` incorporating any freshly solved ancestor rotations. */
function projectedWorldRotation(
  nodes: NodeMap,
  fresh: ReadonlyMap<NodeId, FreshBox>,
  id: NodeId,
): number {
  let total = 0;
  let current: NodeId | null = id;
  const guard = new Set<NodeId>();
  while (current !== null && !guard.has(current)) {
    guard.add(current);
    const node: SceneNode | undefined = nodes[current];
    if (node === undefined) break;
    const override = fresh.get(current);
    total += override?.rotation ?? node.rotation;
    current = node.parent;
  }
  return normalizeAngle(total);
}

/**
 * Solves fresh local transforms for all `leaves` (ancestors first) under an
 * oriented affine scale `scale`. Pure and deterministic — no store mutations.
 */
export function solveObbMultiResize(
  nodes: NodeMap,
  leaves: readonly NodeId[],
  snapshots: ReadonlyMap<NodeId, ObbLeafSnapshot>,
  scale: Pick<ObbScaleResult, 'anchorWorld' | 'rotation' | 'scaleX' | 'scaleY' | 'textScale'>,
): Map<NodeId, SolvedLeafTransform> {
  const solved = new Map<NodeId, SolvedLeafTransform>();
  const freshBoxes = new Map<NodeId, FreshBox>();

  for (const leaf of leaves) {
    const snapshot = snapshots.get(leaf);
    const node = nodes[leaf];
    const parent = node?.parent;
    if (snapshot === undefined || node === undefined || parent === null || parent === undefined) {
      continue;
    }
    const parentMatrix = projectedWorldMatrix(nodes, freshBoxes, parent);
    const parentRot = projectedWorldRotation(nodes, freshBoxes, parent);

    if (snapshot.kind === 'line') {
      const worldP0 = applyObbScaleToPoint(snapshot.p0, scale);
      const worldP1 = applyObbScaleToPoint(snapshot.p1, scale);
      const localP0 = toInversePoint(parentMatrix, worldP0);
      const localP1 = toInversePoint(parentMatrix, worldP1);
      if (localP0 === null || localP1 === null) continue;
      const frame = lineFrame(localP0, localP1, snapshot.strokeWidth);
      const result: SolvedLeafTransform = {
        position: frame.position,
        size: frame.size,
        rotation: frame.rotation,
        exactGeometry: true,
      };
      solved.set(leaf, result);
      freshBoxes.set(leaf, {
        position: frame.position,
        size: frame.size,
        rotation: frame.rotation,
      });
      continue;
    }

    if (snapshot.kind === 'path') {
      const nextWorldRot = solveBoxWorldRotation(
        snapshot.worldRotation,
        snapshot.size,
        scale.rotation,
        scale.scaleX,
        scale.scaleY,
      );
      const nextLocalRot = normalizeAngle(nextWorldRot - parentRot);
      const cosR = Math.cos(nextLocalRot);
      const sinR = Math.sin(nextLocalRot);
      // Transform world contour points through the OBB affine scale, map into
      // parent space, then un-rotate by `nextLocalRot` to recover exact tight
      // local geometry + centre-pivot position.
      const mapVecToUnrotated = (wp: Vec2): Vec2 | null => {
        const scaled = applyObbScaleToPoint(wp, scale);
        const inParent = toInversePoint(parentMatrix, scaled);
        if (inParent === null) return null;
        return {
          x: inParent.x * cosR + inParent.y * sinR,
          y: -inParent.x * sinR + inParent.y * cosR,
        };
      };

      const unrotatedContours: PathContour[] = [];
      let valid = true;
      for (const contour of snapshot.worldContours) {
        const pts: PathPoint[] = [];
        for (const pt of contour.points) {
          const p = mapVecToUnrotated({ x: pt.x, y: pt.y });
          if (p === null) {
            valid = false;
            break;
          }
          const hIn = pt.handleIn === undefined ? undefined : mapVecToUnrotated(pt.handleIn);
          const hOut = pt.handleOut === undefined ? undefined : mapVecToUnrotated(pt.handleOut);
          pts.push({
            x: p.x,
            y: p.y,
            ...(hIn === undefined || hIn === null ? {} : { handleIn: hIn }),
            ...(hOut === undefined || hOut === null ? {} : { handleOut: hOut }),
          });
        }
        if (!valid) break;
        unrotatedContours.push({ closed: contour.closed, points: pts });
      }
      if (!valid) continue;

      const bounds = pathLocalBounds({ contours: unrotatedContours });
      if (bounds === null) continue;
      const minX = bounds.x;
      const minY = bounds.y;
      const width = Math.max(MIN_RESIZE_SIZE, bounds.width);
      const height = Math.max(MIN_RESIZE_SIZE, bounds.height);
      const localContours: PathContour[] = unrotatedContours.map((contour) => ({
        closed: contour.closed,
        points: contour.points.map((pt) => ({
          x: round3(pt.x - minX),
          y: round3(pt.y - minY),
          ...(pt.handleIn === undefined
            ? {}
            : { handleIn: { x: round3(pt.handleIn.x - minX), y: round3(pt.handleIn.y - minY) } }),
          ...(pt.handleOut === undefined
            ? {}
            : {
                handleOut: { x: round3(pt.handleOut.x - minX), y: round3(pt.handleOut.y - minY) },
              }),
        })),
      }));
      // Reconstruct parent-space centre from unrotated box centre.
      const qCx = minX + width / 2;
      const qCy = minY + height / 2;
      const pCx = qCx * cosR - qCy * sinR;
      const pCy = qCx * sinR + qCy * cosR;
      const position: Vec2 = { x: pCx - width / 2, y: pCy - height / 2 };
      const firstContour = localContours[0];
      const result: SolvedLeafTransform = {
        position,
        size: { width, height },
        rotation: nextLocalRot,
        contours: localContours,
        ...(firstContour === undefined ? {} : { points: firstContour.points }),
      };
      solved.set(leaf, result);
      freshBoxes.set(leaf, {
        position,
        size: { width, height },
        rotation: nextLocalRot,
      });
      continue;
    }

    // Box leaf (rect, ellipse, frame, image, text): project OBB scale onto the
    // leaf's own rotated local axes so 90° and oblique shapes scale accurately.
    const delta = normalizeAngle(snapshot.worldRotation - scale.rotation);
    const cosD = Math.cos(delta);
    const sinD = Math.sin(delta);
    const scaleWidth = Math.hypot(scale.scaleX * cosD, scale.scaleY * sinD);
    const scaleHeight = Math.hypot(-scale.scaleX * sinD, scale.scaleY * cosD);
    const size: Size = {
      width: Math.max(MIN_RESIZE_SIZE, snapshot.size.width * scaleWidth),
      height: Math.max(MIN_RESIZE_SIZE, snapshot.size.height * scaleHeight),
    };
    const nextWorldRot = solveBoxWorldRotation(
      snapshot.worldRotation,
      snapshot.size,
      scale.rotation,
      scale.scaleX,
      scale.scaleY,
    );
    const nextLocalRot = normalizeAngle(nextWorldRot - parentRot);
    const nextCenterWorld = applyObbScaleToPoint(snapshot.center, scale);
    const mappedCenter = toInversePoint(parentMatrix, nextCenterWorld);
    if (mappedCenter === null) continue;
    const position: Vec2 = {
      x: mappedCenter.x - size.width / 2,
      y: mappedCenter.y - size.height / 2,
    };
    const text =
      snapshot.fontSize !== undefined && snapshot.letterSpacing !== undefined
        ? {
            fontSize: Math.max(1, snapshot.fontSize * scale.textScale),
            letterSpacing: snapshot.letterSpacing * scale.textScale,
            ...(snapshot.paragraphSpacing === undefined
              ? {}
              : { paragraphSpacing: Math.max(0, snapshot.paragraphSpacing * scale.textScale) }),
          }
        : {};
    const result: SolvedLeafTransform = {
      position,
      size,
      rotation: nextLocalRot,
      ...text,
    };
    solved.set(leaf, result);
    freshBoxes.set(leaf, {
      position,
      size,
      rotation: nextLocalRot,
    });
  }

  return solved;
}

/** Formats crisp Figma-style dimension HUD text (`240 × 120`). */
export function formatDimensionLabel(width: number, height: number): string {
  const fmt = (value: number): string => {
    if (!Number.isFinite(value)) return '0';
    const rounded = Math.round(value * 10) / 10;
    const clean = Math.abs(rounded) < 0.05 ? 0 : rounded;
    return Number.isInteger(clean) ? String(clean) : clean.toFixed(1);
  };
  return `${fmt(width)} × ${fmt(height)}`;
}

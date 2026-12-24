import { applyToPoint, compose, rotation, toInversePoint, translation } from '../math/matrix';
import type { Vec2 } from '../math/vec2';
import type { NodeId } from '../scene/ids';
import type { PathContour, SceneNode, Size } from '../scene/node';
import { worldMatrix } from '../scene/scene';
import type { NodeMap } from '../scene/scene';
import { worldToScreen, type Camera } from '../viewport/camera';

/**
 * Resize handles: the pure geometry behind the M2d transform completion.
 *
 * All functions are total and side-effect free. The stage converts the
 * pointer to the right space (world for hit-testing, parent-local for
 * sizing) and these helpers do the math, so rotation-aware resizing,
 * aspect locking and from-center mode are all ordinary unit-tested
 * arithmetic with no canvas involved.
 */

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export const RESIZE_HANDLES: readonly ResizeHandle[] = [
  'nw',
  'n',
  'ne',
  'e',
  'se',
  's',
  'sw',
  'w',
];

/**
 * The handles a node offers, Figma Model A: every node — including text in
 * `auto-width`, `auto-height`, or `fixed` mode — exposes all 8 handles.
 * In `Select (V)` side edges wrap text (`auto-height`) and corners/N/S
 * reshape the frame (`fixed`) without mutating font size; in `Scale (K)`
 * every handle scales typography and box uniformly.
 */
export function visibleResizeHandles(_node: SceneNode | undefined): readonly ResizeHandle[] {
  return RESIZE_HANDLES;
}

/** Fractional position of each handle inside the (0..w, 0..h) local box. */
export const HANDLE_FRACTION: Record<ResizeHandle, readonly [number, number]> = {
  nw: [0, 0],
  n: [0.5, 0],
  ne: [1, 0],
  e: [1, 0.5],
  se: [1, 1],
  s: [0.5, 1],
  sw: [0, 1],
  w: [0, 0.5],
};

/** The handle that stays fixed while its opposite is dragged. */
export const OPPOSITE_HANDLE: Record<ResizeHandle, ResizeHandle> = {
  nw: 'se',
  n: 's',
  ne: 'sw',
  e: 'w',
  se: 'nw',
  s: 'n',
  sw: 'ne',
  w: 'e',
};

/** Base drag-axis angle of each handle, in screen degrees (clockwise). */
const HANDLE_ANGLE_DEG: Record<ResizeHandle, number> = {
  e: 0,
  se: 45,
  s: 90,
  sw: 135,
  w: 180,
  nw: 225,
  n: 270,
  ne: 315,
};

/** Smallest side a resize can produce, in world units. */
export const MIN_RESIZE_SIZE = 1;

/** Grab radius around a handle, in screen pixels. */
export const HANDLE_HIT_RADIUS_PX = 6;

/** Painted handle edge length, in screen pixels. */
export const HANDLE_VISUAL_PX = 8;

export function handleLocalPoint(handle: ResizeHandle, size: Size): Vec2 {
  const [fx, fy] = HANDLE_FRACTION[handle];
  return { x: fx * size.width, y: fy * size.height };
}

/** World position of every handle of `id`; `null` when the node is unknown. */
export function handleWorldPositions(
  nodes: NodeMap,
  id: NodeId,
): Record<ResizeHandle, Vec2> | null {
  const node = nodes[id];
  if (node === undefined) return null;
  const matrix = worldMatrix(nodes, id);
  const out = {} as Record<ResizeHandle, Vec2>;
  for (const handle of RESIZE_HANDLES) {
    out[handle] = applyToPoint(matrix, handleLocalPoint(handle, node.size));
  }
  return out;
}

/**
 * Nearest visible handle within grab radius of a world point, or `null`.
 * Measured in screen space so the target stays finger-friendly at any zoom.
 * Auto-sized text hides the handles its own mode controls, and hidden
 * handles never grab.
 *
 * Degenerate boxes (a shape squeezed to a sliver) collapse their handles onto
 * one point, and nearest-centre then resolves arbitrarily: grabbing the RIGHT
 * edge of a 1px-wide shape could land on the left-edge handle, whose drag
 * clamps straight back to the same 1px box — the shape looked frozen and
 * "would not open again" (the speech-bubble report). On a degenerate axis the
 * cursor's side of the box picks the candidate set first, so a sliver is
 * always draggable open along its thin axis.
 */
const DEGENERATE_AXIS_SIZE = 2;

export function hitResizeHandle(
  nodes: NodeMap,
  id: NodeId,
  worldPoint: Vec2,
  camera: Camera,
): ResizeHandle | null {
  const node = nodes[id];
  const positions = handleWorldPositions(nodes, id);
  if (node === undefined || positions === null) return null;
  const query = worldToScreen(camera, worldPoint);
  let candidates = visibleResizeHandles(node);
  const local = toInversePoint(worldMatrix(nodes, id), worldPoint);
  if (local !== null) {
    if (node.size.width <= DEGENERATE_AXIS_SIZE) {
      const rightSide = local.x >= node.size.width / 2;
      const sideHandles: readonly ResizeHandle[] = rightSide
        ? ['e', 'ne', 'se']
        : ['w', 'nw', 'sw'];
      const filtered = candidates.filter((handle) => sideHandles.includes(handle));
      if (filtered.length > 0) candidates = filtered;
    }
    if (node.size.height <= DEGENERATE_AXIS_SIZE) {
      const bottomSide = local.y >= node.size.height / 2;
      const sideHandles: readonly ResizeHandle[] = bottomSide
        ? ['s', 'se', 'sw']
        : ['n', 'ne', 'nw'];
      const filtered = candidates.filter((handle) => sideHandles.includes(handle));
      if (filtered.length > 0) candidates = filtered;
    }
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
 * World-space rotation of a node in radians. The model has no scale or
 * skew, so the world matrix is a pure rotation plus translation and the
 * angle reads straight out of it.
 */
export function worldRotation(nodes: NodeMap, id: NodeId): number {
  const matrix = worldMatrix(nodes, id);
  return Math.atan2(matrix.b, matrix.a);
}

const CURSORS_45 = [
  'ew-resize',
  'nwse-resize',
  'ns-resize',
  'nesw-resize',
  'ew-resize',
  'nwse-resize',
  'ns-resize',
  'nesw-resize',
] as const;

/** CSS cursor for a handle under a world rotation — the arrows follow the box. */
export function resizeCursor(handle: ResizeHandle, rotationRadians: number): string {
  const degrees = HANDLE_ANGLE_DEG[handle] + (rotationRadians * 180) / Math.PI;
  const index = ((Math.round(degrees / 45) % 8) + 8) % 8;
  return CURSORS_45[index] ?? 'default';
}

/** The box a resize drag measures from: fixed at press time, never mutated. */
export interface ResizeOrigin {
  readonly position: Vec2;
  readonly size: Size;
  readonly rotation: number;
  /**
   * Text metrics, passed for text nodes only: when present the result also
   * carries scaled font metrics, so resizing text scales the type itself.
   */
  readonly fontSize?: number;
  readonly letterSpacing?: number;
}

export interface ResizeOptions {
  readonly preserveAspect: boolean;
  readonly fromCenter: boolean;
  /**
   * v52 — pass-through mirroring. When `false` (the default) a drag past the
   * opposite edge clamps at `MIN_RESIZE_SIZE`, as always. When `true` the
   * signed span keeps its sign: the result carries the absolute size and a
   * `flip` marker for every axis whose drag crossed the opposite edge, so
   * the caller can mirror the geometry. Dragging a handle "through" the
   * shape re-opens it on the other side, symmetrically flipped — the speech
   * bubble squeezed shut used to just stop at its minimum.
   */
  readonly allowFlip?: boolean;
  /**
   * v63.0 — Figma `Scale (K)` uniform tool mode: forces aspect-locked uniform
   * scaling on ALL 8 handles (both edges and corners) and scales text metrics
   * proportionally when `origin.fontSize` is provided.
   */
  readonly scaleMode?: boolean;
}

export interface ResizeResult {
  readonly position: Vec2;
  readonly size: Size;
  /** Scaled type metrics — present only when the origin carried them. */
  readonly fontSize?: number;
  readonly letterSpacing?: number;
  /** Axes whose drag crossed the opposite edge — present only with allowFlip. */
  readonly flip?: { readonly x: boolean; readonly y: boolean };
}

/**
 * The font scale for a resize drag: edges track their dragged ratio, corners
 * the dominant one (the same rule as aspect locking). Text always scales
 * uniformly, so the type never outgrows the box it lives in. Degenerate
 * ratios (zero spans, infinities) fall back to 1 instead of exploding — a
 * collapsed box keeps its type.
 */
export function textScaleForHandle(handle: ResizeHandle, scaleX: number, scaleY: number): number {
  const vertical = handle === 'n' || handle === 's';
  const horizontal = handle === 'e' || handle === 'w';
  const raw = vertical ? scaleY : horizontal ? scaleX : Math.max(scaleX, scaleY);
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}

/**
 * Rebuilds the local position for a known size while keeping the resize
 * anchor fixed. This is also the bridge used by Smart Guides: a dimension
 * snap changes the size, never the press-time anchor.
 */
export function resizePositionForSize(
  origin: ResizeOrigin,
  handle: ResizeHandle,
  size: Size,
  fromCenter: boolean,
  /** v52 — per-axis mirroring: the pinned anchor reads the flipped fraction. */
  flip?: { readonly x: boolean; readonly y: boolean },
): Vec2 {
  const { position, size: originSize, rotation: angle } = origin;
  const [gfx0, gfy0] = fromCenter
    ? ([0.5, 0.5] as const)
    : HANDLE_FRACTION[OPPOSITE_HANDLE[handle]];
  // v52: the PINNED point is the origin box's anchor edge — always at the
  // unflipped fraction. A flipped axis maps that same point to the MIRRORED
  // fraction of the NEW box, so the box extends to the other side of it.
  const gfx = flip?.x === true ? 1 - gfx0 : gfx0;
  const gfy = flip?.y === true ? 1 - gfy0 : gfy0;
  const ocx = originSize.width / 2;
  const ocy = originSize.height / 2;
  const originMatrix = compose(
    translation(-ocx, -ocy),
    rotation(angle),
    translation(ocx, ocy),
    translation(position.x, position.y),
  );
  const anchor = applyToPoint(originMatrix, {
    x: gfx0 * originSize.width,
    y: gfy0 * originSize.height,
  });
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const ncx = size.width / 2;
  const ncy = size.height / 2;
  const ox = gfx * size.width - ncx;
  const oy = gfy * size.height - ncy;
  return {
    x: anchor.x - (cos * ox - sin * oy) - ncx,
    y: anchor.y - (sin * ox + cos * oy) - ncy,
  };
}

/**
 * Absolute new box for a cursor in the node's PARENT space (the space
 * `position` lives in — the stage converts world to parent before calling).
 *
 * The opposite handle (or the centre with Alt) stays pinned in parent
 * space while the dragged side follows the cursor along the node's own
 * — possibly rotated — axes. The result is absolute in the cursor, not
 * incremental, so the same pointer position always yields the same box:
 * that is what makes live Shift/Alt toggling stable mid-drag. Aspect
 * locking applies to corners only; edges drive a single axis.
 */
export function computeResize(
  origin: ResizeOrigin,
  handle: ResizeHandle,
  cursorParent: Vec2,
  options: ResizeOptions,
): ResizeResult {
  const { position, size, rotation: angle } = origin;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  // Local axes in parent space.
  const ux = cos;
  const uy = sin;
  const vx = -sin;
  const vy = cos;

  const [hfx, hfy] = HANDLE_FRACTION[handle];
  const anchorFraction = options.fromCenter
    ? ([0.5, 0.5] as const)
    : HANDLE_FRACTION[OPPOSITE_HANDLE[handle]];
  const [gfx, gfy] = anchorFraction;

  // Fixed anchor in parent space, derived from the ORIGIN box.
  const cx = size.width / 2;
  const cy = size.height / 2;
  const originMatrix = compose(
    translation(-cx, -cy),
    rotation(angle),
    translation(cx, cy),
    translation(position.x, position.y),
  );
  const anchor = applyToPoint(originMatrix, {
    x: gfx * size.width,
    y: gfy * size.height,
  });

  const dx = cursorParent.x - anchor.x;
  const dy = cursorParent.y - anchor.y;
  const alongU = dx * ux + dy * uy;
  const alongV = dx * vx + dy * vy;

  const dirU = Math.sign(hfx - gfx);
  const dirV = Math.sign(hfy - gfy);
  const span = options.fromCenter ? 2 : 1;

  let width = dirU === 0 ? size.width : alongU * dirU * span;
  let height = dirV === 0 ? size.height : alongV * dirV * span;

  const allowFlip = options.allowFlip === true;

  if (
    options.preserveAspect &&
    dirU !== 0 &&
    dirV !== 0 &&
    size.width > 0 &&
    size.height > 0
  ) {
    // v52: magnitudes drive the dominant-axis rule and each axis keeps its
    // own sign, so a corner dragged past both edges mirrors on both axes
    // (a 180° pass-through) instead of the sign collapsing the ratio.
    const scale = Math.max(
      Math.abs(width) / size.width,
      Math.abs(height) / size.height,
    );
    width = Math.sign(width) * size.width * scale;
    height = Math.sign(height) * size.height * scale;
  }

  let flip: { readonly x: boolean; readonly y: boolean } | undefined;
  if (allowFlip) {
    const flipX = width < 0;
    const flipY = height < 0;
    width = Math.max(MIN_RESIZE_SIZE, Math.abs(width));
    height = Math.max(MIN_RESIZE_SIZE, Math.abs(height));
    flip = { x: flipX, y: flipY };
  } else {
    width = Math.max(MIN_RESIZE_SIZE, width);
    height = Math.max(MIN_RESIZE_SIZE, height);
  }

  // Uniform scaling (Figma Scale `K` tool): all 8 handles scale both axes
  // proportionally from the press-time ratio, and text metrics follow cleanly.
  // In standard Select mode (`scaleMode !== true`), if a caller explicitly
  // supplies `origin.fontSize`, only corner handles scale type.
  const isCornerHandle =
    handle === 'nw' || handle === 'ne' || handle === 'se' || handle === 'sw';
  if (options.scaleMode === true) {
    const uniformScale = textScaleForHandle(handle, width / size.width, height / size.height);
    width = Math.max(MIN_RESIZE_SIZE, size.width * uniformScale);
    height = Math.max(MIN_RESIZE_SIZE, size.height * uniformScale);
  }
  const textScale =
    origin.fontSize === undefined ||
    origin.letterSpacing === undefined ||
    (!options.scaleMode && !isCornerHandle)
      ? null
      : textScaleForHandle(handle, width / size.width, height / size.height);
  if (textScale !== null) {
    width = Math.max(MIN_RESIZE_SIZE, size.width * textScale);
    height = Math.max(MIN_RESIZE_SIZE, size.height * textScale);
  }

  // The anchor's local point in the NEW box must still sit at `anchor`.
  const resultSize = { width, height };
  const nextPosition = resizePositionForSize(
    origin,
    handle,
    resultSize,
    options.fromCenter,
    flip,
  );
  if (textScale === null || origin.fontSize === undefined || origin.letterSpacing === undefined) {
    return flip === undefined
      ? { position: nextPosition, size: resultSize }
      : { position: nextPosition, size: resultSize, flip };
  }
  return {
    position: nextPosition,
    size: resultSize,
    fontSize: Math.max(1, origin.fontSize * textScale),
    letterSpacing: origin.letterSpacing * textScale,
  };
}

/**
 * v52 — maps a path's press-time contours straight onto the resized, possibly
 * flipped box, in one absolute step.
 *
 * The store rescales contours incrementally (current size → next size), which
 * compounds silently across frames. That is harmless while the box stays
 * positive, but a flip gesture passes THROUGH a one-pixel sliver at the
 * crossing frame — scaling the next frame up from that sliver would mush the
 * geometry (the very "collapsed forever" bug the store's recovery guards
 * against). So while a resize gesture is in flip territory the stage maps
 * the ORIGIN contours directly onto the requested box with this helper and
 * writes points+contours+size in a single patch, which the store takes
 * verbatim. Mirroring maps every coordinate — in and out handles included;
 * a plane mirror sends the whole curve to its mirror image, no handle swap
 * involved (the winding reverses, which nonzero/evenodd fills ignore).
 */
export function mapContoursForResize(
  contours: readonly PathContour[],
  originSize: Size,
  size: Size,
  flip: { readonly x: boolean; readonly y: boolean },
): PathContour[] {
  const scaleX = originSize.width > 0 ? size.width / originSize.width : 1;
  const scaleY = originSize.height > 0 ? size.height / originSize.height : 1;
  const mapX = (x: number): number => (flip.x ? size.width - x * scaleX : x * scaleX);
  const mapY = (y: number): number => (flip.y ? size.height - y * scaleY : y * scaleY);
  return contours.map((contour) => ({
    ...contour,
    points: contour.points.map((point) => ({
      ...point,
      x: mapX(point.x),
      y: mapY(point.y),
      ...(point.handleIn === undefined
        ? {}
        : { handleIn: { x: mapX(point.handleIn.x), y: mapY(point.handleIn.y) } }),
      ...(point.handleOut === undefined
        ? {}
        : { handleOut: { x: mapX(point.handleOut.x), y: mapY(point.handleOut.y) } }),
    })),
  }));
}

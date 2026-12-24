import type { Rect } from '../math/rect';
import { rect } from '../math/rect';
import type { Vec2 } from '../math/vec2';
import type { NodeId } from '../scene/ids';
import type { NodeMap } from '../scene/scene';
import type { ShapeKind } from '../scene/shapes';
import { hitTestAll } from './hit';

/**
 * Shapes the creation tools can stamp. The five native kinds map to their
 * node types; the v36.7 parametric kinds (a `ShapeKind` is any of the flyout
 * entries, including rectangle/ellipse) materialise as closed path nodes.
 */
export type CreateShape = 'frame' | 'text' | 'line' | ShapeKind;

export interface CreateOptions {
  /** Shift: lock to a square, growing from the press corner. */
  readonly square?: boolean;
  /** Alt: the press point is the centre, not a corner. */
  readonly centered?: boolean;
}

/** Degenerate drags still stamp a visible 1px box. */
export const MIN_CREATE_SIZE = 1;
/** A click without a drag stamps this square, top-left at the cursor. */
export const CLICK_CREATE_SIZE = 100;

/**
 * Normalizes a creation drag into a box. Space-agnostic: callers convert the
 * press point and cursor into the parent's local space first, so shapes land
 * axis-aligned to their frame even when the frame itself is rotated.
 */
export function creationRect(anchor: Vec2, cursor: Vec2, options: CreateOptions = {}): Rect {
  let dx = cursor.x - anchor.x;
  let dy = cursor.y - anchor.y;
  if (options.square === true) {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    dx = (dx < 0 ? -1 : 1) * side;
    dy = (dy < 0 ? -1 : 1) * side;
  }
  if (options.centered === true) {
    const width = Math.max(MIN_CREATE_SIZE, Math.abs(dx) * 2);
    const height = Math.max(MIN_CREATE_SIZE, Math.abs(dy) * 2);
    return rect(anchor.x - width / 2, anchor.y - height / 2, width, height);
  }
  const width = Math.max(MIN_CREATE_SIZE, Math.abs(dx));
  const height = Math.max(MIN_CREATE_SIZE, Math.abs(dy));
  return rect(
    Math.min(anchor.x, anchor.x + dx),
    Math.min(anchor.y, anchor.y + dy),
    width,
    height,
  );
}

export interface LineGeometryOptions extends CreateOptions {
  /**
   * Magnetic horizontal/vertical snap in world units: a drag within this of
   * an axis becomes exactly axial. Callers pass screen px over zoom so the
   * magnet feels the same at any zoom; 0/undefined disables it.
   */
  readonly snap?: number;
  /** The line's thickness — its box is exactly one stroke tall. */
  readonly strokeWidth: number;
}

/**
 * A line's frame: a `width × strokeWidth` box turned to the segment's angle.
 * A line has no shape box behind it — this thin frame *is* the segment, so
 * `width` is the length and `rotation` is the direction, and the ink runs
 * along the box's local horizontal centreline, `(0, h/2) → (w, h/2)`.
 */
export interface LineFrame {
  readonly position: Vec2;
  readonly size: { readonly width: number; readonly height: number };
  readonly rotation: number;
}

/**
 * Solves the frame of the segment `a → b`, with `a` on the box's local-origin
 * end. The angle is normalised to (−90°, 90°]: a leftward segment is the same
 * segment as its rightward twin, so a right-to-left drag reads 0° rather than
 * 180° and the rotate handle always floats on the same side of the line.
 */
export function lineFrame(a: Vec2, b: Vec2, strokeWidth: number): LineFrame {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const raw = Math.hypot(dx, dy);
  let rotation = raw === 0 ? 0 : Math.atan2(dy, dx);
  // Wrap (−180°, 180°] into (−90°, 90°]: looking down a segment from either
  // end is the same look, so the frame keeps the tidier of the two angles.
  if (rotation > Math.PI / 2) rotation -= Math.PI;
  else if (rotation <= -Math.PI / 2) rotation += Math.PI;
  const width = Math.max(MIN_CREATE_SIZE, raw);
  const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  return {
    position: { x: center.x - width / 2, y: center.y - strokeWidth / 2 },
    size: { width, height: strokeWidth },
    rotation,
  };
}

/**
 * The two parent-local endpoints the ink runs between, recovered from a
 * solved frame — the inverse of `lineFrame`. The segment is the box's local
 * horizontal centreline turned by `rotation`, so a frame → endpoints → frame
 * round-trip is exact up to float epsilon, and a leftward drag reads back as
 * its rightward twin (the same normalisation `lineFrame` applies).
 */
export function lineSegmentEndpoints(frame: LineFrame): readonly [Vec2, Vec2] {
  const cx = frame.position.x + frame.size.width / 2;
  const cy = frame.position.y + frame.size.height / 2;
  const half = frame.size.width / 2;
  const dx = Math.cos(frame.rotation) * half;
  const dy = Math.sin(frame.rotation) * half;
  return [
    { x: cx - dx, y: cy - dy },
    { x: cx + dx, y: cy + dy },
  ];
}

/**
 * Normalizes a line drag into a frame: the press point is one endpoint and
 * the cursor the other. Shift snaps the angle to 45 degrees (horizontal and
 * vertical included) while the length follows the cursor; otherwise
 * near-axial drags magnet to their axis. Centered (Alt) spans both ways from
 * the press point. Pure and zoom-free: the caller converts spaces first, so
 * a rotated parent both previews and commits honestly.
 */
export function lineGeometry(
  anchor: Vec2,
  cursor: Vec2,
  options: LineGeometryOptions,
): LineFrame {
  let dx = cursor.x - anchor.x;
  let dy = cursor.y - anchor.y;
  if (options.square === true) {
    const length = Math.hypot(dx, dy);
    if (length > 0) {
      const step = Math.PI / 4;
      const angle = Math.round(Math.atan2(dy, dx) / step) * step;
      dx = Math.cos(angle) * length;
      dy = Math.sin(angle) * length;
    }
  } else {
    const snap = options.snap ?? 0;
    if (snap > 0) {
      if (Math.abs(dy) <= snap && Math.abs(dx) > snap) dy = 0;
      else if (Math.abs(dx) <= snap && Math.abs(dy) > snap) dx = 0;
    }
  }
  const centered = options.centered === true;
  return lineFrame(
    centered ? { x: anchor.x - dx, y: anchor.y - dy } : anchor,
    { x: anchor.x + dx, y: anchor.y + dy },
    options.strokeWidth,
  );
}

/** The default square a bare click stamps. */
export function clickRect(anchor: Vec2, size: number = CLICK_CREATE_SIZE): Rect {
  return rect(anchor.x, anchor.y, size, size);
}

/**
 * The frame a press point creates into: the deepest unlocked frame under it
 * (clip-aware, via the same walk the renderer mirrors), else the document
 * root. Groups are never creation parents — a press over grouped content
 * resolves to the enclosing frame.
 */
export function resolveCreationParent(
  nodes: NodeMap,
  rootId: NodeId,
  point: Vec2,
): NodeId {
  for (const id of hitTestAll(nodes, rootId, point)) {
    if (nodes[id]?.type === 'frame') return id;
  }
  return rootId;
}

/**
 * `Rectangle`, `Rectangle 2`, … — the base name when no sibling claims it,
 * else the smallest numbered suffix no sibling claims.
 */
export function creationName(nodes: NodeMap, parentId: NodeId, base: string): string {
  const taken = new Set<string>();
  for (const id of nodes[parentId]?.children ?? []) {
    const name = nodes[id]?.name;
    if (name !== undefined) taken.add(name);
  }
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base} ${n}`)) n += 1;
  return `${base} ${n}`;
}

import { applyToPoint } from '../math/matrix';
import type { Vec2 } from '../math/vec2';
import type { NodeId } from '../scene/ids';
import { cubicPoint, flattenPathSegment, pathSegments } from '../scene/path';
import type { PathNode, PathPoint } from '../scene/node';
import type { NodeMap } from '../scene/scene';
import { worldMatrix } from '../scene/scene';

/**
 * v39 — the four node-edit operations v37's Path Editor shipped without:
 *
 *  1. `hitPathSegment` + `insertAnchorAtSegment` — click a segment to drop a
 *     new anchor exactly on the curve (de Casteljau split, geometry-preserving).
 *  2. `deleteAnchorsFromPoints` — Delete removes selected anchors (never the
 *     node; the shell's delete keeps its own semantics).
 *  3. `toggleAnchorSmooth` — double-click an anchor cycles hard corner ↔
 *     smooth (see the function doc for why this is geometric in our model).
 *
 * v52.3 removed the v39 segment-body drag (`bendSegment`): dragging an edge
 * through the cursor the instant the pointer moved read as "the shape is
 * being dragged" (see PathSegmentGesture). Insert is click-to-place; the
 * edge is shaped by dragging the anchors and their Bézier handles.
 *
 * Everything here is PURE contour-0 geometry (`PathNode.points`/`closed` — the
 * same surface every v37 node-edit surface edits). The store transaction,
 * box refit and pointer plumbing live in CanvasStage. No new dependencies.
 */

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

function round3Point(vector: Vec2): Vec2 {
  return { x: round3(vector.x), y: round3(vector.y) };
}

function lerp(from: Vec2, to: Vec2, t: number): Vec2 {
  return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
}

/** A pointer hit on one of a path's contour segments, in local and world space. */
export interface PathSegmentHit {
  /** Index into `node.contours` (0 for single-contour paths). */
  readonly contourIndex: number;
  /** Index into `pathSegments(contour.points, contour.closed)` — the wrap segment of a closed contour is the last index. */
  readonly segmentIndex: number;
  /** Curve parameter 0..1 along that segment's cubic. */
  readonly t: number;
  /** Point on the curve, path-local. */
  readonly local: Vec2;
  /** Point on the curve, world space. */
  readonly world: Vec2;
}

/** Flattening resolution for segment hit-testing (pieces per segment). */
const SEGMENT_STEPS = 24;

/**
 * Nearest segment across ALL contours under a world-space pointer, with the exact
 * curve parameter. Tolerance is screen pixels (like `hitPathHandle`), so the grab
 * area zooms with the view. Handles are hit-tested first by the caller; segments
 * lose to anchors and handles on overlap.
 */
export function hitPathSegment(
  nodes: NodeMap,
  id: NodeId,
  point: Vec2,
  zoom: number,
  tolerancePx = 8,
): PathSegmentHit | null {
  const node = nodes[id];
  if (node?.type !== 'path') return null;
  const contours =
    node.contours.length > 0
      ? node.contours
      : [{ points: node.points, closed: node.closed }];
  const matrix = worldMatrix(nodes, id);
  const radius = tolerancePx / Math.max(zoom, Number.MIN_VALUE);

  let best: { contourIndex: number; segmentIndex: number; t: number; distance: number; local: Vec2 } | null = null;
  for (const [contourIndex, contour] of contours.entries()) {
    if (contour.points.length < 2) continue;
    const segments = pathSegments(contour.points, contour.closed);
    for (const [segmentIndex, segment] of segments.entries()) {
      const flattened = flattenPathSegment(segment, SEGMENT_STEPS);
      for (let step = 0; step < SEGMENT_STEPS; step += 1) {
        const a = flattened[step];
        const b = flattened[step + 1];
        if (a === undefined || b === undefined) continue;
        // Project onto the piece in WORLD space (affine maps preserve the
        // parameter along a straight piece), so tolerance is screen-consistent.
        const aWorld = applyToPoint(matrix, a);
        const bWorld = applyToPoint(matrix, b);
        const dx = bWorld.x - aWorld.x;
        const dy = bWorld.y - aWorld.y;
        const lengthSquared = dx * dx + dy * dy;
        let pieceT = lengthSquared === 0 ? 0 : ((point.x - aWorld.x) * dx + (point.y - aWorld.y) * dy) / lengthSquared;
        pieceT = Math.max(0, Math.min(1, pieceT));
        const projected = { x: aWorld.x + pieceT * dx, y: aWorld.y + pieceT * dy };
        const distance = Math.hypot(point.x - projected.x, point.y - projected.y);
        if (distance <= radius && (best === null || distance < best.distance)) {
          const t = (step + pieceT) / SEGMENT_STEPS;
          best = { contourIndex, segmentIndex, t, distance, local: cubicPoint(segment, t) };
        }
      }
    }
  }
  if (best === null) return null;
  return {
    contourIndex: best.contourIndex,
    segmentIndex: best.segmentIndex,
    t: best.t,
    local: best.local,
    world: applyToPoint(matrix, best.local),
  };
}

/**
 * Splits the segment at `t` and inserts the new anchor, returning the new
 * contour-0 point list (or `null` for invalid indices). The de Casteljau
 * split is geometry-preserving: both halves trace exactly the original
 * cubic. A straight segment stays handle-free. Endpoints that gain a
 * half-handle keep the anchor identity (same object replaced positionally).
 */
export function insertAnchorAtSegment(
  points: readonly PathPoint[],
  closed: boolean,
  segmentIndex: number,
  t: number,
): readonly PathPoint[] | null {
  if (points.length < 2) return null;
  const segmentCount = closed ? points.length : points.length - 1;
  if (segmentIndex < 0 || segmentIndex >= segmentCount) return null;
  const a = points[segmentIndex];
  const b = points[(segmentIndex + 1) % points.length];
  if (a === undefined || b === undefined) return null;
  const param = Math.max(0, Math.min(1, t));

  let middle: PathPoint;
  let nextA = a;
  let nextB = b;
  if (a.handleOut !== undefined || b.handleIn !== undefined) {
    // de Casteljau at `param`; degenerate control points (one-sided handles)
    // match pathSegments' own fallback, so the halves stay identical.
    const c1 = a.handleOut ?? { x: a.x, y: a.y };
    const c2 = b.handleIn ?? { x: b.x, y: b.y };
    const l1 = lerp(a, c1, param);
    const m1 = lerp(c1, c2, param);
    const r2 = lerp(c2, b, param);
    const l2 = lerp(l1, m1, param);
    const r1 = lerp(m1, r2, param);
    const m = lerp(l2, r1, param);
    nextA = { ...a, handleOut: round3Point(l1) };
    middle = {
      x: round3(m.x),
      y: round3(m.y),
      handleIn: round3Point(l2),
      handleOut: round3Point(r1),
    };
    nextB = { ...b, handleIn: round3Point(r2) };
  } else {
    const middle_ = lerp(a, b, param);
    middle = { x: round3(middle_.x), y: round3(middle_.y) };
  }

  const result = points.slice();
  const insertAt =
    closed && segmentIndex === segmentCount - 1 ? points.length : segmentIndex + 1;
  result.splice(insertAt, 0, middle);
  // Identity map, not index map: the splice shifts `b` when inserting mid-run.
  return result.map((point) => (point === a ? nextA : point === b ? nextB : point));
}

/**
 * Removes the listed anchors (deduped, original-array indices). Returns the
 * remaining list, or `null` when the removal would degenerate the contour:
 * a closed one keeps at least 3 anchors, an open one at least 2.
 */
export function deleteAnchorsFromPoints(
  points: readonly PathPoint[],
  closed: boolean,
  indices: readonly number[],
): readonly PathPoint[] | null {
  const doomed = new Set(
    indices.filter((index) => Number.isInteger(index) && index >= 0 && index < points.length),
  );
  if (doomed.size === 0) return null;
  if (points.length - doomed.size < (closed ? 3 : 2)) return null;
  return points.filter((_, index) => !doomed.has(index));
}

function unit(from: Vec2, to: Vec2): Vec2 | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if (length < 1e-9) return null;
  return { x: dx / length, y: dy / length };
}

/**
 * Double-click toggle on one anchor, geometric because our handles are
 * ALWAYS independent (no stored corner/smooth flag, dragging one handle
 * never moves the other — so Figma's "break symmetry" would be a no-op):
 *
 *  - hard corner (no handles) → **smooth**: auto handles along the sum of
 *    the adjacent unit tangents, length ⅓ of the shorter adjacent segment —
 *    the classic auto-smooth;
 *  - one-sided → **smooth**: mirror the existing handle;
 *  - both handles → **corner**: retract them; the adjacent segments
 *    straighten. One Undo restores (and one more toggle re-smooths).
 */
export function toggleAnchorSmooth(
  points: readonly PathPoint[],
  closed: boolean,
  index: number,
): readonly PathPoint[] | null {
  const anchor = points[index];
  if (anchor === undefined) return null;
  const hasIn = anchor.handleIn !== undefined;
  const hasOut = anchor.handleOut !== undefined;
  const result = points.slice();

  if (hasIn && hasOut) {
    result[index] = { x: anchor.x, y: anchor.y };
    return result;
  }

  if (hasIn !== hasOut) {
    const existing = (anchor.handleOut ?? anchor.handleIn) as Vec2;
    const mirrored = round3Point({ x: anchor.x * 2 - existing.x, y: anchor.y * 2 - existing.y });
    result[index] =
      anchor.handleOut !== undefined
        ? { ...anchor, handleIn: mirrored }
        : { ...anchor, handleOut: mirrored };
    return result;
  }

  const count = points.length;
  if (count < 2) return null;
  const prevIndex = index === 0 ? (closed ? count - 1 : -1) : index - 1;
  const nextIndex = index === count - 1 ? (closed ? 0 : -1) : index + 1;
  const prev = prevIndex >= 0 ? points[prevIndex] : undefined;
  const next = nextIndex >= 0 ? points[nextIndex] : undefined;
  const toPrev = prev !== undefined ? unit(anchor, prev) : null;
  const toNext = next !== undefined ? unit(anchor, next) : null;
  if (toPrev === null && toNext === null) return null;

  let direction: Vec2;
  if (toPrev !== null && toNext !== null) {
    let ux = toNext.x + toPrev.x;
    let uy = toNext.y + toPrev.y;
    if (Math.hypot(ux, uy) < 1e-9) {
      // The neighbours point in exact opposite directions (a straight run):
      // either perpendicular keeps the segments smooth after the bend.
      ux = -(toNext.y - toPrev.y);
      uy = toNext.x - toPrev.x;
    }
    const length = Math.hypot(ux, uy);
    direction = { x: ux / length, y: uy / length };
  } else {
    direction = toNext ?? (toPrev as Vec2);
  }

  const reach = Math.min(
    next !== undefined ? Math.hypot(next.x - anchor.x, next.y - anchor.y) : Number.POSITIVE_INFINITY,
    prev !== undefined ? Math.hypot(prev.x - anchor.x, prev.y - anchor.y) : Number.POSITIVE_INFINITY,
  );
  if (!Number.isFinite(reach) || reach < 1e-9) return null;
  const half = reach / 3;
  result[index] = {
    x: anchor.x,
    y: anchor.y,
    handleIn: round3Point({ x: anchor.x - direction.x * half, y: anchor.y - direction.y * half }),
    handleOut: round3Point({ x: anchor.x + direction.x * half, y: anchor.y + direction.y * half }),
  };
  return result;
}

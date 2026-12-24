import type { Rect } from '../math/rect';
import { bottom, right } from '../math/rect';
import type { NodeId } from '../scene/ids';
import type { SnapAxis } from './snap';

/** A stationary visual AABB that may participate in equal-gap planning. */
export interface SpacingCandidate {
  readonly id: NodeId;
  readonly bounds: Rect;
  /** Direct siblings of the moving layer outrank unrelated nested nodes on equal-gap ties. */
  readonly isSibling?: boolean;
}

export interface SpacingPlan {
  readonly axis: SnapAxis;
  /** World position for the moving box's start on the spacing axis. */
  readonly target: number;
  /** The equal reference gap, in world units. */
  readonly gap: number;
  readonly left: NodeId;
  readonly right: NodeId;
}

export interface SpacingOptions {
  /**
   * Previous spacing match (left and right neighbour ids) from the last pointer
   * event. While this exact pair still qualifies within `stickyExitThreshold`,
   * it holds the spacing snap even if a newcomer is momentarily closer.
   */
  readonly stickyPair?: { readonly left: NodeId; readonly right: NodeId };
  /** World-space exit radius for a sticky spacing pair. */
  readonly stickyExitThreshold?: number;
  /** Optional world-space visible viewport; off-screen candidates are skipped. */
  readonly viewport?: Rect;
}

const EPSILON = 1e-9;

function start(bounds: Rect, axis: SnapAxis): number {
  return axis === 'x' ? bounds.x : bounds.y;
}

function end(bounds: Rect, axis: SnapAxis): number {
  return axis === 'x' ? right(bounds) : bottom(bounds);
}

function crossStart(bounds: Rect, axis: SnapAxis): number {
  return axis === 'x' ? bounds.y : bounds.x;
}

function crossEnd(bounds: Rect, axis: SnapAxis): number {
  return axis === 'x' ? bottom(bounds) : right(bounds);
}

function size(bounds: Rect, axis: SnapAxis): number {
  return axis === 'x' ? bounds.width : bounds.height;
}

function overlapsOnCrossAxis(moving: Rect, candidate: Rect, axis: SnapAxis): boolean {
  return (
    crossStart(candidate, axis) < crossEnd(moving, axis) - EPSILON &&
    crossEnd(candidate, axis) > crossStart(moving, axis) + EPSILON
  );
}

function intersectsViewport(bounds: Rect, viewport: Rect | undefined): boolean {
  if (viewport === undefined) return true;
  return (
    right(bounds) >= viewport.x - EPSILON &&
    bounds.x <= right(viewport) + EPSILON &&
    bottom(bounds) >= viewport.y - EPSILON &&
    bounds.y <= bottom(viewport) + EPSILON
  );
}

function pairProximity(moving: Rect, left: Rect, rightCandidate: Rect, axis: SnapAxis): number {
  const mMid = (start(moving, axis) + end(moving, axis)) / 2;
  const lMid = (start(left, axis) + end(left, axis)) / 2;
  const rMid = (start(rightCandidate, axis) + end(rightCandidate, axis)) / 2;
  return Math.abs(mMid - lMid) + Math.abs(mMid - rMid);
}

/**
 * Finds an equal-gap placement for a moving World-AABB in O(K log K) time
 * where K is the number of visible candidates in the moving box's cross-axis
 * band (eliminating the legacy O(K²) all-pairs scan on dense rows/columns).
 *
 * Candidates are restricted to the moving box's cross-axis band (and visible
 * viewport when supplied), then sorted along the requested axis. Adjacent,
 * non-overlapping candidates define reference gaps. A placement immediately
 * before, after, or centred between a pair is a spacing match when its moving
 * start is inside `threshold` of the proposed target.
 */
export function planSpacing(
  moving: Rect,
  axis: SnapAxis,
  candidates: readonly SpacingCandidate[],
  threshold: number,
  options?: SpacingOptions,
): SpacingPlan | null {
  if (!Number.isFinite(threshold) || threshold < 0) return null;
  const viewport = options?.viewport;
  const relevant = candidates
    .filter(
      (candidate) =>
        overlapsOnCrossAxis(moving, candidate.bounds, axis) &&
        intersectsViewport(candidate.bounds, viewport),
    )
    .map((candidate, order) => ({ candidate, order }))
    .sort((a, b) => {
      const difference = start(a.candidate.bounds, axis) - start(b.candidate.bounds, axis);
      return Math.abs(difference) <= EPSILON ? a.order - b.order : difference;
    })
    .map(({ candidate }) => candidate);
  if (relevant.length < 2) return null;

  const currentStart = start(moving, axis);
  const currentEnd = end(moving, axis);
  const movingSize = size(moving, axis);
  const stickyPair = options?.stickyPair;
  const exitThreshold =
    options?.stickyExitThreshold !== undefined &&
    Number.isFinite(options.stickyExitThreshold) &&
    options.stickyExitThreshold >= threshold
      ? options.stickyExitThreshold
      : threshold;

  // On dense canvases, reject absurdly far reference gaps (> viewport span)
  // that have unrelated objects scattered between the pair and the moving box.
  const maxReferenceGap =
    viewport === undefined ? Number.POSITIVE_INFINITY : size(viewport, axis) * 0.85;

  let best: {
    readonly plan: SpacingPlan;
    readonly distance: number;
    readonly siblingScore: number;
    readonly proximity: number;
    readonly order: number;
  } | null = null;
  let stickyBest: {
    readonly plan: SpacingPlan;
    readonly distance: number;
  } | null = null;
  let order = 0;

  const consider = (
    left: SpacingCandidate,
    rightCandidate: SpacingCandidate,
    target: number,
    gap: number,
  ): void => {
    if (gap < -EPSILON || gap > maxReferenceGap || !Number.isFinite(target)) return;
    const distance = Math.abs(target - currentStart);
    const isSticky =
      stickyPair !== undefined &&
      left.id === stickyPair.left &&
      rightCandidate.id === stickyPair.right;

    if (isSticky && distance <= exitThreshold + EPSILON) {
      const plan: SpacingPlan = {
        axis,
        target,
        gap: Math.max(0, gap),
        left: left.id,
        right: rightCandidate.id,
      };
      if (stickyBest === null || distance < stickyBest.distance - EPSILON) {
        stickyBest = { plan, distance };
      }
    }

    if (distance > threshold + EPSILON) return;
    const plan: SpacingPlan = {
      axis,
      target,
      gap: Math.max(0, gap),
      left: left.id,
      right: rightCandidate.id,
    };
    const siblingScore = (left.isSibling === true ? 1 : 0) + (rightCandidate.isSibling === true ? 1 : 0);
    const proximity = pairProximity(moving, left.bounds, rightCandidate.bounds, axis);
    if (
      best === null ||
      distance < best.distance - EPSILON ||
      (Math.abs(distance - best.distance) <= EPSILON && siblingScore > best.siblingScore) ||
      (Math.abs(distance - best.distance) <= EPSILON &&
        siblingScore === best.siblingScore &&
        proximity < best.proximity - EPSILON) ||
      (Math.abs(distance - best.distance) <= EPSILON &&
        siblingScore === best.siblingScore &&
        Math.abs(proximity - best.proximity) <= EPSILON &&
        order < best.order)
    ) {
      best = { plan, distance, siblingScore, proximity, order };
    }
    order += 1;
  };

  // O(K): check adjacent pairs (i, i + 1) along the band.
  for (let index = 0; index + 1 < relevant.length; index += 1) {
    const left = relevant[index];
    const rightCandidate = relevant[index + 1];
    if (left === undefined || rightCandidate === undefined) continue;
    const leftEnd = end(left.bounds, axis);
    const rightStart = start(rightCandidate.bounds, axis);
    if (leftEnd > rightStart + EPSILON) continue;
    const gap = rightStart - leftEnd;
    // Centre the moving box inside the pair so both gaps are equal.
    const room = rightStart - leftEnd - movingSize;
    if (room >= -EPSILON) {
      consider(left, rightCandidate, leftEnd + room / 2, Math.max(0, room / 2));
    }
    // Place the moving box immediately after the right reference or
    // immediately before the left reference, preserving the pair's gap.
    // On dense bands, only consider extending if no intervening candidate sits
    // between the pair and the moving target.
    const afterTarget = end(rightCandidate.bounds, axis) + gap;
    const nextAfter = relevant[index + 2];
    if (
      nextAfter === undefined ||
      start(nextAfter.bounds, axis) >= afterTarget + movingSize - EPSILON
    ) {
      consider(left, rightCandidate, afterTarget, gap);
    }
    const beforeTarget = start(left.bounds, axis) - gap - movingSize;
    const prevBefore = relevant[index - 1];
    if (prevBefore === undefined || end(prevBefore.bounds, axis) <= beforeTarget + EPSILON) {
      consider(left, rightCandidate, beforeTarget, gap);
    }
  }

  // O(K) replacement for the legacy O(K²) all-pairs scan: find the immediate
  // closest enclosing neighbour strictly before `moving` and strictly after
  // `moving` so equal gaps on both sides stay stable even when the two
  // neighbours are not adjacent in `relevant` (e.g. an overlapping backdrop).
  let immediateLeft: SpacingCandidate | null = null;
  let immediateLeftEnd = Number.NEGATIVE_INFINITY;
  let immediateRight: SpacingCandidate | null = null;
  let immediateRightStart = Number.POSITIVE_INFINITY;
  for (const candidate of relevant) {
    const cEnd = end(candidate.bounds, axis);
    const cStart = start(candidate.bounds, axis);
    if (cEnd <= currentStart + EPSILON && cEnd > immediateLeftEnd) {
      immediateLeft = candidate;
      immediateLeftEnd = cEnd;
    }
    if (cStart >= currentEnd - EPSILON && cStart < immediateRightStart) {
      immediateRight = candidate;
      immediateRightStart = cStart;
    }
  }
  if (immediateLeft !== null && immediateRight !== null) {
    const room = immediateRightStart - immediateLeftEnd - movingSize;
    if (room >= -EPSILON) {
      consider(immediateLeft, immediateRight, immediateLeftEnd + room / 2, Math.max(0, room / 2));
    }
  }

  const chosenSticky = stickyBest as { readonly plan: SpacingPlan } | null;
  if (chosenSticky !== null) return chosenSticky.plan;

  // TypeScript cannot observe assignments made inside `consider`, so narrow
  // through the explicitly typed post-scan value here.
  const selected = best as { readonly plan: SpacingPlan } | null;
  return selected?.plan ?? null;
}

/**
 * Solves an equal-gap target edge coordinate when resizing a box on `axis`
 * by dragging its `'start'` or `'end'` edge in O(K log K) time. The opposite
 * edge of `moving` stays pinned while the active edge adjusts so the gap to an
 * adjacent neighbour matches a reference gap in the same cross-axis band, or
 * so the gaps on both sides of `moving` become equal.
 */
export function planResizeSpacing(
  moving: Rect,
  axis: SnapAxis,
  movingEdge: 'start' | 'end',
  candidates: readonly SpacingCandidate[],
  threshold: number,
  options?: { readonly viewport?: Rect },
): SpacingPlan | null {
  if (!Number.isFinite(threshold) || threshold < 0) return null;
  const viewport = options?.viewport;
  const relevant = candidates
    .filter(
      (candidate) =>
        overlapsOnCrossAxis(moving, candidate.bounds, axis) &&
        intersectsViewport(candidate.bounds, viewport),
    )
    .map((candidate, order) => ({ candidate, order }))
    .sort((a, b) => {
      const difference = start(a.candidate.bounds, axis) - start(b.candidate.bounds, axis);
      return Math.abs(difference) <= EPSILON ? a.order - b.order : difference;
    })
    .map(({ candidate }) => candidate);
  if (relevant.length === 0) return null;

  const fixedStart = start(moving, axis);
  const fixedEnd = end(moving, axis);
  const activeValue = movingEdge === 'start' ? fixedStart : fixedEnd;
  const maxReferenceGap =
    viewport === undefined ? Number.POSITIVE_INFINITY : size(viewport, axis) * 0.85;

  let best: {
    readonly plan: SpacingPlan;
    readonly distance: number;
    readonly siblingScore: number;
    readonly proximity: number;
    readonly order: number;
  } | null = null;
  let order = 0;

  const consider = (
    left: SpacingCandidate,
    rightCandidate: SpacingCandidate,
    targetEdge: number,
    gap: number,
  ): void => {
    if (gap < -EPSILON || gap > maxReferenceGap || !Number.isFinite(targetEdge)) return;
    // The resized box must stay at least 1 world unit wide/tall.
    const nextSize = movingEdge === 'end' ? targetEdge - fixedStart : fixedEnd - targetEdge;
    if (nextSize < 1 - EPSILON) return;
    const distance = Math.abs(targetEdge - activeValue);
    if (distance > threshold + EPSILON) return;
    const plan: SpacingPlan = {
      axis,
      target: targetEdge,
      gap: Math.max(0, gap),
      left: left.id,
      right: rightCandidate.id,
    };
    const siblingScore = (left.isSibling === true ? 1 : 0) + (rightCandidate.isSibling === true ? 1 : 0);
    const proximity = pairProximity(moving, left.bounds, rightCandidate.bounds, axis);
    if (
      best === null ||
      distance < best.distance - EPSILON ||
      (Math.abs(distance - best.distance) <= EPSILON && siblingScore > best.siblingScore) ||
      (Math.abs(distance - best.distance) <= EPSILON &&
        siblingScore === best.siblingScore &&
        proximity < best.proximity - EPSILON) ||
      (Math.abs(distance - best.distance) <= EPSILON &&
        siblingScore === best.siblingScore &&
        Math.abs(proximity - best.proximity) <= EPSILON &&
        order < best.order)
    ) {
      best = { plan, distance, siblingScore, proximity, order };
    }
    order += 1;
  };

  // Case 1 (O(K) replacement for legacy O(K²)): `moving` sits between its
  // immediate closest neighbour to the left and immediate closest neighbour
  // to the right.
  let immediateLeft: SpacingCandidate | null = null;
  let immediateLeftEnd = Number.NEGATIVE_INFINITY;
  let immediateRight: SpacingCandidate | null = null;
  let immediateRightStart = Number.POSITIVE_INFINITY;
  for (const candidate of relevant) {
    const cEnd = end(candidate.bounds, axis);
    const cStart = start(candidate.bounds, axis);
    if (cEnd <= fixedStart + EPSILON && cEnd > immediateLeftEnd) {
      immediateLeft = candidate;
      immediateLeftEnd = cEnd;
    }
    if (cStart >= fixedEnd - EPSILON && cStart < immediateRightStart) {
      immediateRight = candidate;
      immediateRightStart = cStart;
    }
  }
  if (immediateLeft !== null && immediateRight !== null) {
    if (movingEdge === 'end') {
      const fixedLeftGap = fixedStart - immediateLeftEnd;
      consider(immediateLeft, immediateRight, immediateRightStart - fixedLeftGap, fixedLeftGap);
    } else {
      const fixedRightGap = immediateRightStart - fixedEnd;
      consider(immediateLeft, immediateRight, immediateLeftEnd + fixedRightGap, fixedRightGap);
    }
  }

  // Case 2 (O(K)): Adjacent reference pair `left` and `rightCandidate` defines
  // a gap. If `moving` is immediately before `left` (dragging 'end') or
  // immediately after `rightCandidate` (dragging 'start'), snap the active
  // edge to match `gap`.
  for (let index = 0; index + 1 < relevant.length; index += 1) {
    const left = relevant[index];
    const rightCandidate = relevant[index + 1];
    if (left === undefined || rightCandidate === undefined) continue;
    const leftEnd = end(left.bounds, axis);
    const rightStart = start(rightCandidate.bounds, axis);
    if (leftEnd > rightStart + EPSILON) continue;
    const gap = rightStart - leftEnd;
    if (movingEdge === 'end' && fixedStart < start(left.bounds, axis) - EPSILON) {
      consider(left, rightCandidate, start(left.bounds, axis) - gap, gap);
    } else if (movingEdge === 'start' && fixedEnd > end(rightCandidate.bounds, axis) + EPSILON) {
      consider(left, rightCandidate, end(rightCandidate.bounds, axis) + gap, gap);
    }
  }

  const selected = best as { readonly plan: SpacingPlan } | null;
  return selected?.plan ?? null;
}

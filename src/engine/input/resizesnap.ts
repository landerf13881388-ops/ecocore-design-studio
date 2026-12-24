import type { Matrix } from '../math/matrix';
import { bottom, right, type Rect } from '../math/rect';
import type { Vec2 } from '../math/vec2';
import type { NodeId } from '../scene/ids';
import type { NodeMap } from '../scene/scene';
import type { SceneNode } from '../scene/node';
import { ancestorsOf, descendantsOf, worldBounds, worldMatrix } from '../scene/scene';
import { alignmentBounds } from './align';
import { type MultiScale } from './multiresize';
import {
  HANDLE_FRACTION,
  MIN_RESIZE_SIZE,
  OPPOSITE_HANDLE,
  resizePositionForSize,
  textScaleForHandle,
  worldRotation,
  type ResizeHandle,
  type ResizeOrigin,
  type ResizeResult,
} from './resize';
import {
  SMART_GUIDE_FIELD_PX,
  SMART_GUIDE_THRESHOLD_PX,
  anchorMarkers,
  directParentGuideIds,
  frameLikeKindRank,
  isFrameLikeKind,
  makeSpacingGuides,
  mergeAlignmentGuides,
  type SmartGuide,
  type SnapAnchor,
  type SnapCandidateKind,
} from './snap';
import { planResizeSpacing, type SpacingCandidate, type SpacingPlan } from './spacing';

/** Screen-space radius shared by Move and Resize Smart Guides. */
const GUIDE_MARGIN = 16;
const EPSILON = 1e-8;
const EXACT_RESIZE_GUIDE_EPSILON = 1e-5;
const MAX_COLLINEAR_SOURCES = 6;

export interface ResizeMatchKey {
  readonly kind: 'edge' | 'dimension' | 'spacing';
  readonly candidateId: NodeId;
  readonly movingAnchor?: SnapAnchor;
  readonly sourceAnchor?: SnapAnchor;
  readonly spacingRightId?: NodeId;
}

export interface SnapResizeOptions {
  /** Current camera zoom; the threshold remains constant in screen pixels. */
  readonly zoom: number;
  readonly thresholdPx?: number;
  /** Outer magnetic field; the pull is soft and becomes exact at thresholdPx. */
  readonly guideThresholdPx?: number;
  /** Candidate layers supplied by the UI's contextual sibling/artboard policy. */
  readonly candidateIds?: readonly NodeId[];
  /** Candidate ids that represent the active artboard, when supplied by the UI. */
  readonly artboardIds?: readonly NodeId[];
  readonly preserveAspect: boolean;
  readonly fromCenter: boolean;
  /** Cmd/Ctrl temporary override: preserve the raw resize and hide guides. */
  readonly snapEnabled?: boolean;
  /** Driving matches from the previous resize pointer event (hysteresis). */
  readonly stickyMatches?: { readonly width?: ResizeMatchKey; readonly height?: ResizeMatchKey };
  /** Screen-space exit radius for sticky resize matches; defaults to 2× threshold. */
  readonly stickyExitPx?: number;
  /** Whether same-size (dimension) matches participate; defaults to `true`. */
  readonly includeDimensions?: boolean;
  /** v60.0: Precomputed spatial index reused across every pointer move of a resize gesture. */
  readonly context?: SnapResizeContext;
  /** v60.0: Visible world-space viewport; local candidates outside it are culled. */
  readonly viewport?: Rect;
}

export interface SnapResizeResult {
  readonly result: ResizeResult;
  readonly guides: readonly SmartGuide[];
  readonly snappedWidth: boolean;
  readonly snappedHeight: boolean;
  readonly drivingMatches?: { readonly width?: ResizeMatchKey; readonly height?: ResizeMatchKey };
}

interface Candidate {
  readonly id: NodeId;
  readonly bounds: Rect;
  readonly kind: SnapCandidateKind;
  readonly isSibling: boolean;
  readonly order: number;
}

interface IndexedResizeAnchor {
  readonly position: number;
  readonly candidate: Candidate;
  readonly sourceAnchor: SnapAnchor;
}

interface IndexedDimension {
  readonly value: number;
  readonly candidate: Candidate;
}

export interface SnapResizeContext {
  readonly candidates: readonly Candidate[];
  readonly byId: ReadonlyMap<NodeId, Candidate>;
  readonly xAnchors: readonly IndexedResizeAnchor[];
  readonly yAnchors: readonly IndexedResizeAnchor[];
  readonly widthSorted: readonly IndexedDimension[];
  readonly heightSorted: readonly IndexedDimension[];
  readonly spacingCandidates: readonly SpacingCandidate[];
}

interface DimensionMatch {
  readonly candidate: Candidate;
  readonly target: number;
  readonly distance: number;
}

interface EdgeMatch {
  readonly axis: 'x' | 'y';
  readonly candidate: Candidate;
  readonly position: number;
  readonly distance: number;
  readonly sourceAnchor: SnapAnchor;
  readonly movingAnchor: SnapAnchor;
}

interface EdgeConstraint {
  readonly axis: 'x' | 'y';
  readonly movingAnchor: SnapAnchor;
  readonly target: number;
}

function containsWithMargin(outer: Rect, inner: Rect, margin = 1e-6): boolean {
  return (
    outer.x <= inner.x + margin &&
    outer.y <= inner.y + margin &&
    right(outer) >= right(inner) - margin &&
    bottom(outer) >= bottom(inner) - margin
  );
}

function isContainingLocalBackground(candidate: Rect, moving: Rect | null): boolean {
  if (moving === null || !containsWithMargin(candidate, moving)) return false;
  return candidate.width >= moving.width * 2 && candidate.height >= moving.height * 2;
}

function artboardOwner(
  nodes: NodeMap,
  id: NodeId,
  artboards: ReadonlySet<NodeId>,
): NodeId | null {
  if (artboards.has(id)) return id;
  for (const ancestor of ancestorsOf(nodes, id)) {
    if (artboards.has(ancestor)) return ancestor;
  }
  return null;
}

function candidatesFor(
  nodes: NodeMap,
  movingIds: readonly NodeId[],
  ids: readonly NodeId[],
  artboardIds: readonly NodeId[],
  movingBounds: Rect | null,
): Candidate[] {
  const moving = new Set<NodeId>();
  for (const movingId of movingIds) {
    for (const member of descendantsOf(nodes, movingId, true)) moving.add(member);
  }
  // v53.3: the direct parent of the resized root guides like Figma — flush
  // edges and centre — instead of being cut by the ancestor exclusion.
  const parentGuides = directParentGuideIds(nodes, movingIds);
  const result: Candidate[] = [];
  const seen = new Set<NodeId>();
  const artboards = new Set(artboardIds);
  const movingOwners = new Set<NodeId>();
  for (const movingId of movingIds) {
    const owner = artboardOwner(nodes, movingId, artboards);
    if (owner !== null) movingOwners.add(owner);
  }
  if (movingOwners.size > 1) return [];
  const movingOwner = movingOwners.size === 1 ? [...movingOwners][0] ?? null : null;
  const movingAncestors = new Set<NodeId>();
  for (const movingId of movingIds) {
    for (const ancestor of ancestorsOf(nodes, movingId)) movingAncestors.add(ancestor);
  }
  const movingParents = new Set<NodeId>();
  for (const movingId of movingIds) {
    const p = nodes[movingId]?.parent ?? null;
    if (p !== null) movingParents.add(p);
  }
  const visibleCache = new Map<NodeId, boolean>();
  const ownerCache = new Map<NodeId, NodeId | null>();
  const parentMatrixCache = new Map<NodeId, Matrix>();

  const checkVisible = (id: NodeId): boolean => {
    const cached = visibleCache.get(id);
    if (cached !== undefined) return cached;
    const node = nodes[id];
    if (node === undefined || !node.visible || node.locked) {
      visibleCache.set(id, false);
      return false;
    }
    const ok = node.parent === null ? true : checkVisible(node.parent);
    visibleCache.set(id, ok);
    return ok;
  };

  const checkOwner = (id: NodeId): NodeId | null => {
    const cached = ownerCache.get(id);
    if (cached !== undefined) return cached;
    if (artboards.has(id)) {
      ownerCache.set(id, id);
      return id;
    }
    const parent = nodes[id]?.parent ?? null;
    const owner = parent === null ? null : checkOwner(parent);
    ownerCache.set(id, owner);
    return owner;
  };

  const getParentMatrix = (parentId: NodeId): Matrix => {
    let pm = parentMatrixCache.get(parentId);
    if (pm === undefined) {
      pm = worldMatrix(nodes, parentId);
      parentMatrixCache.set(parentId, pm);
    }
    return pm;
  };

  for (let order = 0; order < ids.length; order += 1) {
    const id = ids[order]!;
    if (seen.has(id) || moving.has(id)) continue;
    if (movingAncestors.has(id) && !artboards.has(id) && !parentGuides.has(id)) continue;
    if (movingOwner !== null && checkOwner(id) !== movingOwner) continue;
    seen.add(id);
    const node = nodes[id];
    // Groups have no independent visual box. Their visible leaves are already
    // included by the UI candidate policy when they are useful anchors.
    if (
      node === undefined ||
      node.parent === null ||
      node.type === 'group' ||
      !checkVisible(id)
    ) {
      continue;
    }
    let bounds: Rect | null;
    if (node.rotation === 0) {
      const pm = getParentMatrix(node.parent);
      if (pm.a === 1 && pm.b === 0 && pm.c === 0 && pm.d === 1) {
        bounds = {
          x: pm.e + node.position.x,
          y: pm.f + node.position.y,
          width: node.size.width,
          height: node.size.height,
        };
      } else {
        bounds = alignmentBounds(nodes, id);
      }
    } else {
      bounds = alignmentBounds(nodes, id);
    }
    if (bounds !== null) {
      const kind: SnapCandidateKind = artboards.has(id)
        ? 'artboard'
        : parentGuides.has(id)
          ? 'parent'
          : 'local';
      // A direct parent legitimately contains the resized child: it is the
      // primary edge reference, not an enclosing backing surface.
      if (kind === 'local' && isContainingLocalBackground(bounds, movingBounds)) continue;
      const isSibling = movingParents.has(node.parent);
      result.push({ id, bounds, kind, isSibling, order });
    }
  }
  return result;
}

function buildResizeContextFromCandidates(candidates: readonly Candidate[]): SnapResizeContext {
  const byId = new Map<NodeId, Candidate>();
  const xAnchors: IndexedResizeAnchor[] = [];
  const yAnchors: IndexedResizeAnchor[] = [];
  const widthSorted: IndexedDimension[] = [];
  const heightSorted: IndexedDimension[] = [];
  const spacingCandidates: SpacingCandidate[] = [];
  const anchors: readonly SnapAnchor[] = ['start', 'center', 'end'];
  for (const candidate of candidates) {
    byId.set(candidate.id, candidate);
    for (const sourceAnchor of anchors) {
      xAnchors.push({
        position: anchorValue(candidate.bounds, 'x', sourceAnchor),
        candidate,
        sourceAnchor,
      });
      yAnchors.push({
        position: anchorValue(candidate.bounds, 'y', sourceAnchor),
        candidate,
        sourceAnchor,
      });
    }
    widthSorted.push({ value: candidate.bounds.width, candidate });
    heightSorted.push({ value: candidate.bounds.height, candidate });
    if (candidate.kind === 'local') {
      spacingCandidates.push({
        id: candidate.id,
        bounds: candidate.bounds,
        isSibling: candidate.isSibling,
      });
    }
  }
  xAnchors.sort((a, b) => a.position - b.position);
  yAnchors.sort((a, b) => a.position - b.position);
  widthSorted.sort((a, b) => a.value - b.value);
  heightSorted.sort((a, b) => a.value - b.value);
  return {
    candidates,
    byId,
    xAnchors,
    yAnchors,
    widthSorted,
    heightSorted,
    spacingCandidates,
  };
}

/**
 * v60.0: Precomputes a resize gesture's spatial index once at drag start so
 * every pointer move runs O(log N) binary searches instead of re-walking the
 * scene graph.
 */
export function buildResizeSnapContext(
  nodes: NodeMap,
  movingIds: readonly NodeId[],
  artboardIds: readonly NodeId[],
  movingBounds: Rect | null,
  candidateIds?: readonly NodeId[],
): SnapResizeContext {
  const ids = candidateIds ?? (Object.keys(nodes) as NodeId[]);
  const candidates = candidatesFor(nodes, movingIds, ids, artboardIds, movingBounds);
  return buildResizeContextFromCandidates(candidates);
}

function intersectsViewport(bounds: Rect, viewport: Rect | undefined): boolean {
  if (viewport === undefined) return true;
  return (
    right(bounds) >= viewport.x - 1e-6 &&
    bounds.x <= right(viewport) + 1e-6 &&
    bottom(bounds) >= viewport.y - 1e-6 &&
    bounds.y <= bottom(viewport) + 1e-6
  );
}

function countVisibleLocals(
  candidates: readonly Candidate[],
  viewport: Rect | undefined,
  limit: number,
): number {
  if (viewport === undefined) return 0;
  let count = 0;
  for (const candidate of candidates) {
    if (candidate.kind !== 'local') continue;
    if (!intersectsViewport(candidate.bounds, viewport)) continue;
    count += 1;
    if (count >= limit) return count;
  }
  return count;
}

function lowerBoundBy<T>(
  list: readonly T[],
  target: number,
  keyOf: (item: T) => number,
): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const item = list[mid];
    if (item !== undefined && keyOf(item) < target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function proximityScore(
  distance: number,
  crossGap: number,
  threshold: number,
  zoom: number,
  isFrameLike: boolean,
): number {
  if (isFrameLike || crossGap <= 1e-6 || threshold <= 0) return distance;
  const maxPenalty = threshold * 0.45;
  const penalty = Math.min(maxPenalty, ((crossGap * zoom) / 480) * maxPenalty);
  return distance + penalty;
}

function crossGapBetween(moving: Rect, candidate: Rect, axis: 'x' | 'y'): number {
  const mStart = axis === 'x' ? moving.y : moving.x;
  const mEnd = axis === 'x' ? bottom(moving) : right(moving);
  const cStart = axis === 'x' ? candidate.y : candidate.x;
  const cEnd = axis === 'x' ? bottom(candidate) : right(candidate);
  if (mEnd < cStart) return cStart - mEnd;
  if (cEnd < mStart) return mStart - cEnd;
  return 0;
}

function nearestDimensionForCandidate(
  value: number,
  axis: 'width' | 'height',
  candidate: Candidate,
  threshold: number,
): DimensionMatch | null {
  const target = axis === 'width' ? candidate.bounds.width : candidate.bounds.height;
  const distance = Math.abs(target - value);
  return distance <= threshold
    ? { candidate, target, distance }
    : null;
}

function dimensionMatchesForAxisIndexed(
  value: Rect,
  axis: 'width' | 'height',
  context: SnapResizeContext,
  threshold: number,
  viewport: Rect | undefined,
): DimensionMatch[] {
  const sorted = axis === 'width' ? context.widthSorted : context.heightSorted;
  const targetValue = value[axis];
  const lo = lowerBoundBy(sorted, targetValue - threshold - 1e-9, (e) => e.value);
  const hiBound = targetValue + threshold + 1e-9;
  const matches: DimensionMatch[] = [];
  for (let i = lo; i < sorted.length; i += 1) {
    const entry = sorted[i];
    if (entry === undefined || entry.value > hiBound) break;
    if (!isFrameLikeKind(entry.candidate.kind) && !intersectsViewport(entry.candidate.bounds, viewport)) {
      continue;
    }
    const distance = Math.abs(entry.value - targetValue);
    if (distance <= threshold) {
      matches.push({ candidate: entry.candidate, target: entry.value, distance });
    }
  }
  return matches;
}

/** Chooses the nearest dimension target independently for one axis. */
function bestDimensionMatchForAxis(
  value: Rect,
  axis: 'width' | 'height',
  context: SnapResizeContext,
  threshold: number,
  zoom: number,
  viewport: Rect | undefined,
): DimensionMatch | null {
  let best: DimensionMatch | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestCrossGap = Number.POSITIVE_INFINITY;
  const snapAxis = axis === 'width' ? 'x' : 'y';
  for (const match of dimensionMatchesForAxisIndexed(value, axis, context, threshold, viewport)) {
    const frameLike = isFrameLikeKind(match.candidate.kind);
    const crossGap = frameLike ? 0 : crossGapBetween(value, match.candidate.bounds, snapAxis);
    const score = proximityScore(match.distance, crossGap, threshold, zoom, frameLike);
    if (
      best === null ||
      score < bestScore - EPSILON ||
      (Math.abs(score - bestScore) <= EPSILON &&
        frameLikeKindRank(match.candidate.kind) > frameLikeKindRank(best.candidate.kind)) ||
      (Math.abs(score - bestScore) <= EPSILON &&
        match.candidate.kind === best.candidate.kind &&
        match.candidate.isSibling !== best.candidate.isSibling &&
        match.candidate.isSibling) ||
      (Math.abs(score - bestScore) <= EPSILON &&
        match.candidate.kind === best.candidate.kind &&
        match.candidate.isSibling === best.candidate.isSibling &&
        crossGap < bestCrossGap - EPSILON) ||
      (Math.abs(score - bestScore) <= EPSILON &&
        match.candidate.kind === best.candidate.kind &&
        match.candidate.isSibling === best.candidate.isSibling &&
        Math.abs(crossGap - bestCrossGap) <= EPSILON &&
        match.candidate.order < best.candidate.order)
    ) {
      best = match;
      bestScore = score;
      bestCrossGap = crossGap;
    }
  }
  return best;
}

function anchorValue(bounds: Rect, axis: 'x' | 'y', anchor: SnapAnchor): number {
  if (axis === 'x') {
    if (anchor === 'start') return bounds.x;
    if (anchor === 'center') return bounds.x + bounds.width / 2;
    return right(bounds);
  }
  if (anchor === 'start') return bounds.y;
  if (anchor === 'center') return bounds.y + bounds.height / 2;
  return bottom(bounds);
}

function resizeMovingAnchors(
  handle: ResizeHandle,
  fromCenter: boolean,
  axis: 'x' | 'y',
): readonly SnapAnchor[] {
  const [hfx, hfy] = HANDLE_FRACTION[handle];
  const [gfx, gfy] = fromCenter
    ? ([0.5, 0.5] as const)
    : HANDLE_FRACTION[OPPOSITE_HANDLE[handle]];
  const handleFraction = axis === 'x' ? hfx : hfy;
  const anchorFraction = axis === 'x' ? gfx : gfy;
  if (handleFraction === anchorFraction) return [];
  // Alt/from-center moves both outer edges. Without Alt only the edge under
  // the active handle changes; the opposite edge is the press-time anchor.
  if (fromCenter) return ['start', 'end'];
  return [handleFraction < anchorFraction ? 'start' : 'end'];
}

function edgeMatchesForAxisIndexed(
  moving: Rect,
  axis: 'x' | 'y',
  handle: ResizeHandle,
  fromCenter: boolean,
  context: SnapResizeContext,
  threshold: number,
  viewport: Rect | undefined,
): EdgeMatch[] {
  const movingAnchors = resizeMovingAnchors(handle, fromCenter, axis);
  const anchors = axis === 'x' ? context.xAnchors : context.yAnchors;
  const matches: EdgeMatch[] = [];
  for (const movingAnchor of movingAnchors) {
    const current = anchorValue(moving, axis, movingAnchor);
    const lo = lowerBoundBy(anchors, current - threshold - 1e-9, (e) => e.position);
    const hiBound = current + threshold + 1e-9;
    for (let i = lo; i < anchors.length; i += 1) {
      const entry = anchors[i];
      if (entry === undefined || entry.position > hiBound) break;
      const frameLike = isFrameLikeKind(entry.candidate.kind);
      if (frameLike && entry.sourceAnchor !== movingAnchor) continue;
      if (!frameLike && !intersectsViewport(entry.candidate.bounds, viewport)) continue;
      const distance = Math.abs(entry.position - current);
      if (distance <= threshold) {
        matches.push({
          axis,
          candidate: entry.candidate,
          position: entry.position,
          distance,
          sourceAnchor: entry.sourceAnchor,
          movingAnchor,
        });
      }
    }
  }
  return matches;
}

function bestEdgeMatch(
  matches: readonly EdgeMatch[],
  movingBounds: Rect | undefined,
  threshold: number,
  zoom: number,
): EdgeMatch | null {
  let best: EdgeMatch | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestCrossGap = Number.POSITIVE_INFINITY;
  for (const match of matches) {
    const frameLike = isFrameLikeKind(match.candidate.kind);
    const crossGap =
      movingBounds === undefined || frameLike
        ? 0
        : crossGapBetween(movingBounds, match.candidate.bounds, match.axis);
    const score = proximityScore(match.distance, crossGap, threshold, zoom, frameLike);
    if (
      best === null ||
      score < bestScore - EPSILON ||
      (Math.abs(score - bestScore) <= EPSILON &&
        frameLikeKindRank(match.candidate.kind) > frameLikeKindRank(best.candidate.kind)) ||
      (Math.abs(score - bestScore) <= EPSILON &&
        match.candidate.kind === best.candidate.kind &&
        match.candidate.isSibling !== best.candidate.isSibling &&
        match.candidate.isSibling) ||
      (Math.abs(score - bestScore) <= EPSILON &&
        match.candidate.kind === best.candidate.kind &&
        match.candidate.isSibling === best.candidate.isSibling &&
        crossGap < bestCrossGap - EPSILON) ||
      (Math.abs(score - bestScore) <= EPSILON &&
        match.candidate.kind === best.candidate.kind &&
        match.candidate.isSibling === best.candidate.isSibling &&
        Math.abs(crossGap - bestCrossGap) <= EPSILON &&
        match.candidate.order < best.candidate.order)
    ) {
      best = match;
      bestScore = score;
      bestCrossGap = crossGap;
    }
  }
  return best;
}

function stickyEdgeMatch(
  moving: Rect,
  axis: 'x' | 'y',
  handle: ResizeHandle,
  fromCenter: boolean,
  context: SnapResizeContext,
  sticky: ResizeMatchKey | undefined,
  exitThreshold: number,
  viewport: Rect | undefined,
): EdgeMatch | null {
  if (
    sticky === undefined ||
    sticky.kind !== 'edge' ||
    sticky.movingAnchor === undefined ||
    sticky.sourceAnchor === undefined
  ) {
    return null;
  }
  const movingAnchors = resizeMovingAnchors(handle, fromCenter, axis);
  if (!movingAnchors.includes(sticky.movingAnchor)) return null;
  const candidate = context.byId.get(sticky.candidateId);
  if (candidate === undefined) return null;
  if (!isFrameLikeKind(candidate.kind) && !intersectsViewport(candidate.bounds, viewport)) {
    return null;
  }
  if (isFrameLikeKind(candidate.kind) && sticky.sourceAnchor !== sticky.movingAnchor) return null;
  const current = anchorValue(moving, axis, sticky.movingAnchor);
  const position = anchorValue(candidate.bounds, axis, sticky.sourceAnchor);
  const distance = Math.abs(position - current);
  if (distance > exitThreshold) return null;
  return {
    axis,
    candidate,
    position,
    distance,
    sourceAnchor: sticky.sourceAnchor,
    movingAnchor: sticky.movingAnchor,
  };
}

function stickyDimensionMatch(
  moving: Rect,
  axis: 'width' | 'height',
  context: SnapResizeContext,
  sticky: ResizeMatchKey | undefined,
  exitThreshold: number,
  viewport: Rect | undefined,
): DimensionMatch | null {
  if (sticky === undefined || sticky.kind !== 'dimension') return null;
  const candidate = context.byId.get(sticky.candidateId);
  if (candidate === undefined) return null;
  if (!isFrameLikeKind(candidate.kind) && !intersectsViewport(candidate.bounds, viewport)) {
    return null;
  }
  return nearestDimensionForCandidate(moving[axis], axis, candidate, exitThreshold);
}

function magneticTarget(
  current: number,
  match: { readonly position: number; readonly distance: number },
  snapThreshold: number,
  guideThreshold: number,
): number {
  if (match.distance <= snapThreshold) return match.position;
  const span = guideThreshold - snapThreshold;
  if (span <= 0) return current;
  const t = Math.max(0, Math.min(1, (guideThreshold - match.distance) / span));
  const strength = t * t * (3 - 2 * t);
  return current + (match.position - current) * strength;
}

function edgeGuide(moving: Rect, match: EdgeMatch, snapThreshold: number, zoom = 1): SmartGuide {
  const margin = GUIDE_MARGIN / zoom;
  return {
    axis: match.axis,
    position: match.position,
    spanStart:
      match.axis === 'x'
        ? Math.min(moving.y, match.candidate.bounds.y) - margin
        : Math.min(moving.x, match.candidate.bounds.x) - margin,
    spanEnd:
      match.axis === 'x'
        ? Math.max(bottom(moving), bottom(match.candidate.bounds)) + margin
        : Math.max(right(moving), right(match.candidate.bounds)) + margin,
    sourceId: match.candidate.id,
    sourceAnchor: match.sourceAnchor,
    movingAnchor: match.movingAnchor,
    kind: 'alignment',
    preview: match.distance > snapThreshold,
    markers: [
      ...anchorMarkers(match.axis, moving, match.movingAnchor, match.position),
      ...anchorMarkers(match.axis, match.candidate.bounds, match.sourceAnchor, match.position),
    ],
  };
}

function dimensionGuides(
  axis: 'width' | 'height',
  moving: Rect,
  match: DimensionMatch,
  hardThreshold: number,
  zoom = 1,
): SmartGuide[] {
  const candidate = match.candidate.bounds;
  const preview = match.distance > hardThreshold;
  const margin = GUIDE_MARGIN / zoom;
  const crossOffset = 8 / zoom;
  if (axis === 'width') {
    const spanStart = Math.min(moving.y, candidate.y) - margin;
    const spanEnd = Math.max(bottom(moving), bottom(candidate)) + margin;
    const measurement = {
      axis: 'x' as const,
      start: candidate.x,
      end: right(candidate),
      cross: Math.min(moving.y, candidate.y) - crossOffset,
    };
    return [
      {
        axis: 'x',
        position: candidate.x,
        spanStart,
        spanEnd,
        sourceId: match.candidate.id,
        sourceAnchor: 'start',
        movingAnchor: 'start',
        kind: 'dimension',
        label: candidate.width.toFixed(1),
        measurement,
        preview,
      },
      {
        axis: 'x',
        position: right(candidate),
        spanStart,
        spanEnd,
        sourceId: match.candidate.id,
        sourceAnchor: 'end',
        movingAnchor: 'end',
        kind: 'dimension',
        preview,
      },
    ];
  }
  const spanStart = Math.min(moving.x, candidate.x) - margin;
  const spanEnd = Math.max(right(moving), right(candidate)) + margin;
  const measurement = {
    axis: 'y' as const,
    start: candidate.y,
    end: bottom(candidate),
    cross: Math.min(moving.x, candidate.x) - crossOffset,
  };
  return [
    {
      axis: 'y',
      position: candidate.y,
      spanStart,
      spanEnd,
      sourceId: match.candidate.id,
      sourceAnchor: 'start',
      movingAnchor: 'start',
      kind: 'dimension',
      label: candidate.height.toFixed(1),
      measurement,
      preview,
    },
    {
      axis: 'y',
      position: bottom(candidate),
      spanStart,
      spanEnd,
      sourceId: match.candidate.id,
      sourceAnchor: 'end',
      movingAnchor: 'end',
      kind: 'dimension',
      preview,
    },
  ];
}

function projectedNodes(
  nodes: NodeMap,
  id: NodeId,
  position: { readonly x: number; readonly y: number },
  size: { readonly width: number; readonly height: number },
): NodeMap {
  const node = nodes[id];
  if (node === undefined) return nodes;
  return {
    ...nodes,
    [id]: { ...node, position, size } as SceneNode,
  };
}

function projectedBounds(
  nodes: NodeMap,
  id: NodeId,
  position: { readonly x: number; readonly y: number },
  size: { readonly width: number; readonly height: number },
): Rect | null {
  return worldBounds(projectedNodes(nodes, id, position, size), id);
}

function activeAxes(
  handle: ResizeHandle,
  fromCenter: boolean,
): { readonly width: boolean; readonly height: boolean } {
  const [hfx, hfy] = HANDLE_FRACTION[handle];
  const [gfx, gfy] = fromCenter
    ? ([0.5, 0.5] as const)
    : HANDLE_FRACTION[OPPOSITE_HANDLE[handle]];
  return { width: hfx !== gfx, height: hfy !== gfy };
}

function localWidthForWorldWidth(
  worldWidth: number,
  localHeight: number,
  angle: number,
): number | null {
  const alongWidth = Math.abs(Math.cos(angle));
  const alongHeight = Math.abs(Math.sin(angle));
  if (alongWidth <= EPSILON) return null;
  const width = (worldWidth - alongHeight * localHeight) / alongWidth;
  return Number.isFinite(width) && width >= MIN_RESIZE_SIZE ? width : null;
}

function localHeightForWorldHeight(
  worldHeight: number,
  localWidth: number,
  angle: number,
): number | null {
  const alongHeight = Math.abs(Math.cos(angle));
  const alongWidth = Math.abs(Math.sin(angle));
  if (alongHeight <= EPSILON) return null;
  const height = (worldHeight - alongWidth * localWidth) / alongHeight;
  return Number.isFinite(height) && height >= MIN_RESIZE_SIZE ? height : null;
}

function localSizeForAabb(
  current: { readonly width: number; readonly height: number },
  targetWidth: number | null,
  targetHeight: number | null,
  angle: number,
  active: { readonly width: boolean; readonly height: boolean },
  preserveAspect = false,
): { width: number; height: number } | null {
  const a = Math.abs(Math.cos(angle));
  const b = Math.abs(Math.sin(angle));
  let width = current.width;
  let height = current.height;

  if (preserveAspect && active.width && active.height && current.width > 0 && current.height > 0) {
    const baseW = a * current.width + b * current.height;
    const baseH = b * current.width + a * current.height;
    const scaleX = targetWidth !== null && baseW > EPSILON ? targetWidth / baseW : null;
    const scaleY = targetHeight !== null && baseH > EPSILON ? targetHeight / baseH : null;
    const scale =
      scaleX !== null && scaleY !== null
        ? Math.abs(scaleX - 1) <= Math.abs(scaleY - 1)
          ? scaleX
          : scaleY
        : (scaleX ?? scaleY);
    if (scale === null || !Number.isFinite(scale) || scale <= 0) return null;
    width = current.width * scale;
    height = current.height * scale;
  } else if (targetWidth !== null && targetHeight !== null && active.width && active.height) {
    const determinant = a * a - b * b;
    if (Math.abs(determinant) > EPSILON) {
      width = (a * targetWidth - b * targetHeight) / determinant;
      height = (a * targetHeight - b * targetWidth) / determinant;
    } else {
      // At 45° the AABB equations are singular. Snap the first dimension and
      // preserve the other local side rather than creating an unstable jump.
      const snappedWidth = localWidthForWorldWidth(targetWidth, height, angle);
      if (snappedWidth !== null) width = snappedWidth;
      const snappedHeight = localHeightForWorldHeight(targetHeight, width, angle);
      if (snappedHeight !== null) height = snappedHeight;
    }
  } else if (targetWidth !== null && active.width) {
    const snappedWidth = localWidthForWorldWidth(targetWidth, height, angle);
    if (snappedWidth !== null) width = snappedWidth;
  } else if (targetHeight !== null && active.height) {
    const snappedHeight = localHeightForWorldHeight(targetHeight, width, angle);
    if (snappedHeight !== null) height = snappedHeight;
  }

  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < MIN_RESIZE_SIZE ||
    height < MIN_RESIZE_SIZE
  ) {
    return null;
  }
  return { width, height };
}

function projectedResizeGeometry(
  nodes: NodeMap,
  id: NodeId,
  origin: ResizeOrigin,
  handle: ResizeHandle,
  size: { readonly width: number; readonly height: number },
  fromCenter: boolean,
): { readonly position: { readonly x: number; readonly y: number }; readonly bounds: Rect } | null {
  const position = resizePositionForSize(origin, handle, size, fromCenter);
  const bounds = projectedBounds(nodes, id, position, size);
  return bounds === null ? null : { position, bounds };
}

/**
 * Solves the local size needed to put one or two active World-AABB edges on
 * their target lines. Evaluating the projected box instead of guessing from
 * local coordinates keeps this correct for rotated objects and rotated
 * parents; within one rotation quadrant the AABB equations are linear.
 */
function sizeForEdgeConstraints(
  nodes: NodeMap,
  id: NodeId,
  origin: ResizeOrigin,
  handle: ResizeHandle,
  current: { readonly width: number; readonly height: number },
  fromCenter: boolean,
  preserveAspect: boolean,
  constraints: readonly EdgeConstraint[],
): { width: number; height: number } | null {
  const unique = constraints.filter(
    (constraint, index, all) =>
      all.findIndex((other) => other.axis === constraint.axis) === index,
  );
  if (unique.length === 0) return null;
  const base = projectedResizeGeometry(nodes, id, origin, handle, current, fromCenter);
  if (base === null) return null;

  const active = activeAxes(handle, fromCenter);
  if (preserveAspect && active.width && active.height && unique.length > 0) {
    const constraint = unique[0];
    if (constraint === undefined) return null;
    const scaleStep = 0.01;
    const atStep = projectedResizeGeometry(
      nodes,
      id,
      origin,
      handle,
      { width: current.width * (1 + scaleStep), height: current.height * (1 + scaleStep) },
      fromCenter,
    );
    if (atStep === null) return null;
    const f0 = anchorValue(base.bounds, constraint.axis, constraint.movingAnchor);
    const f1 = anchorValue(atStep.bounds, constraint.axis, constraint.movingAnchor);
    const slope = (f1 - f0) / scaleStep;
    if (Math.abs(slope) <= EPSILON) return null;
    const scale = 1 + (constraint.target - f0) / slope;
    if (!Number.isFinite(scale) || scale <= 0) return null;
    return {
      width: Math.max(MIN_RESIZE_SIZE, current.width * scale),
      height: Math.max(MIN_RESIZE_SIZE, current.height * scale),
    };
  }

  if (unique.length === 1) {
    const constraint = unique[0];
    if (constraint === undefined) return null;
    const dimension = constraint.axis === 'x' ? 'width' : 'height';
    const value = current[dimension];
    const step = Math.max(0.01, Math.min(1, value * 0.01));
    const stepped = {
      width: dimension === 'width' ? value + step : current.width,
      height: dimension === 'height' ? value + step : current.height,
    };
    const atStep = projectedResizeGeometry(nodes, id, origin, handle, stepped, fromCenter);
    if (atStep === null) return null;
    const f0 = anchorValue(base.bounds, constraint.axis, constraint.movingAnchor);
    const f1 = anchorValue(atStep.bounds, constraint.axis, constraint.movingAnchor);
    const slope = (f1 - f0) / step;
    if (Math.abs(slope) <= EPSILON) return null;
    const next = value + (constraint.target - f0) / slope;
    if (!Number.isFinite(next) || next < MIN_RESIZE_SIZE) return null;
    return dimension === 'width'
      ? { width: next, height: current.height }
      : { width: current.width, height: next };
  }

  const first = unique[0];
  const second = unique[1];
  if (first === undefined || second === undefined) return null;
  const widthStep = Math.max(0.01, Math.min(1, current.width * 0.01));
  const heightStep = Math.max(0.01, Math.min(1, current.height * 0.01));
  const atWidth = projectedResizeGeometry(
    nodes,
    id,
    origin,
    handle,
    { width: current.width + widthStep, height: current.height },
    fromCenter,
  );
  const atHeight = projectedResizeGeometry(
    nodes,
    id,
    origin,
    handle,
    { width: current.width, height: current.height + heightStep },
    fromCenter,
  );
  if (atWidth === null || atHeight === null) return null;
  const f0First = anchorValue(base.bounds, first.axis, first.movingAnchor);
  const f0Second = anchorValue(base.bounds, second.axis, second.movingAnchor);
  const a =
    (anchorValue(atWidth.bounds, first.axis, first.movingAnchor) - f0First) / widthStep;
  const b =
    (anchorValue(atHeight.bounds, first.axis, first.movingAnchor) - f0First) / heightStep;
  const c =
    (anchorValue(atWidth.bounds, second.axis, second.movingAnchor) - f0Second) / widthStep;
  const d =
    (anchorValue(atHeight.bounds, second.axis, second.movingAnchor) - f0Second) / heightStep;
  const determinant = a * d - b * c;
  if (Math.abs(determinant) <= EPSILON) return null;
  const residualFirst = first.target - f0First;
  const residualSecond = second.target - f0Second;
  const deltaWidth = (residualFirst * d - b * residualSecond) / determinant;
  const deltaHeight = (a * residualSecond - residualFirst * c) / determinant;
  const width = current.width + deltaWidth;
  const height = current.height + deltaHeight;
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < MIN_RESIZE_SIZE ||
    height < MIN_RESIZE_SIZE
  ) {
    return null;
  }
  return { width, height };
}

/**
 * Snaps a single-object resize in World-AABB space.
 *
 * A resize can match a sibling's edge/centre, equal-gap spacing to adjacent
 * neighbours, or a sibling's width/height. Guides are verified against the
 * post-snap `finalBounds` so only alignments that truly hold after solving
 * are painted.
 */
export function snapResize(
  nodes: NodeMap,
  id: NodeId,
  origin: ResizeOrigin,
  handle: ResizeHandle,
  proposed: ResizeResult,
  options: SnapResizeOptions,
): SnapResizeResult {
  if (options.snapEnabled === false) {
    return { result: proposed, guides: [], snappedWidth: false, snappedHeight: false };
  }
  const node = nodes[id];
  if (node === undefined) {
    return { result: proposed, guides: [], snappedWidth: false, snappedHeight: false };
  }

  const active = activeAxes(handle, options.fromCenter);
  const baseThresholdPx =
    Number.isFinite(options.thresholdPx) && (options.thresholdPx ?? 0) >= 0
      ? options.thresholdPx ?? SMART_GUIDE_THRESHOLD_PX
      : SMART_GUIDE_THRESHOLD_PX;
  const zoom = Number.isFinite(options.zoom) && options.zoom > 0 ? options.zoom : 1;
  const baseBounds = projectedBounds(nodes, id, proposed.position, proposed.size);
  if (baseBounds === null) {
    return { result: proposed, guides: [], snappedWidth: false, snappedHeight: false };
  }
  const context =
    options.context !== undefined
      ? options.context
      : buildResizeSnapContext(
          nodes,
          [id],
          options.artboardIds ?? [],
          baseBounds,
          options.candidateIds,
        );
  if (context.candidates.length === 0 || (!active.width && !active.height)) {
    return { result: proposed, guides: [], snappedWidth: false, snappedHeight: false };
  }
  const viewport = options.viewport;
  const visibleLocalCount = countVisibleLocals(context.candidates, viewport, 65);
  const thresholdPx =
    viewport !== undefined && options.thresholdPx === undefined
      ? visibleLocalCount > 60
        ? Math.min(baseThresholdPx, 4)
        : visibleLocalCount > 24
          ? Math.min(baseThresholdPx, 5)
          : baseThresholdPx
      : baseThresholdPx;
  const threshold = thresholdPx / zoom;
  const defaultExitFactor =
    viewport === undefined ? 2 : visibleLocalCount > 24 ? 1.25 : 1.35;
  const requestedExitPx =
    Number.isFinite(options.stickyExitPx) && (options.stickyExitPx ?? 0) >= thresholdPx
      ? options.stickyExitPx ?? thresholdPx * defaultExitFactor
      : thresholdPx * defaultExitFactor;
  const exitThreshold = requestedExitPx / zoom;
  const guideThresholdPxRaw =
    Number.isFinite(options.guideThresholdPx) &&
    (options.guideThresholdPx ?? 0) >= thresholdPx
      ? options.guideThresholdPx ?? SMART_GUIDE_FIELD_PX
      : Math.max(SMART_GUIDE_FIELD_PX, thresholdPx);
  // Exact-only guides, matching snapMove: the outer field never exceeds the
  // snap radius, so a painted guide is always an applied snap.
  const guideThresholdPx = Math.min(guideThresholdPxRaw, thresholdPx);
  const guideThreshold = guideThresholdPx / zoom;

  const stickyEdgeX = active.width
    ? stickyEdgeMatch(
        baseBounds,
        'x',
        handle,
        options.fromCenter,
        context,
        options.stickyMatches?.width,
        exitThreshold,
        viewport,
      )
    : null;
  const stickyEdgeY = active.height
    ? stickyEdgeMatch(
        baseBounds,
        'y',
        handle,
        options.fromCenter,
        context,
        options.stickyMatches?.height,
        exitThreshold,
        viewport,
      )
    : null;
  const includeDims = options.includeDimensions ?? true;
  const stickyDimX =
    includeDims && active.width && stickyEdgeX === null
      ? stickyDimensionMatch(
          baseBounds,
          'width',
          context,
          options.stickyMatches?.width,
          exitThreshold,
          viewport,
        )
      : null;
  const stickyDimY =
    includeDims && active.height && stickyEdgeY === null
      ? stickyDimensionMatch(
          baseBounds,
          'height',
          context,
          options.stickyMatches?.height,
          exitThreshold,
          viewport,
        )
      : null;

  const hardDimensionX =
    includeDims && active.width
      ? (stickyDimX ??
          bestDimensionMatchForAxis(baseBounds, 'width', context, threshold, zoom, viewport))
      : null;
  const hardDimensionY =
    includeDims && active.height
      ? (stickyDimY ??
          bestDimensionMatchForAxis(baseBounds, 'height', context, threshold, zoom, viewport))
      : null;
  const guideDimensionX =
    includeDims && active.width
      ? (stickyDimX ??
          bestDimensionMatchForAxis(baseBounds, 'width', context, guideThreshold, zoom, viewport))
      : null;
  const guideDimensionY =
    includeDims && active.height
      ? (stickyDimY ??
          bestDimensionMatchForAxis(baseBounds, 'height', context, guideThreshold, zoom, viewport))
      : null;

  const resolveStickyOrBestEdge = (
    axis: 'x' | 'y',
    sticky: EdgeMatch | null,
  ): EdgeMatch | null => {
    if (sticky === null) {
      return bestEdgeMatch(
        edgeMatchesForAxisIndexed(
          baseBounds,
          axis,
          handle,
          options.fromCenter,
          context,
          threshold,
          viewport,
        ),
        baseBounds,
        threshold,
        zoom,
      );
    }
    if (sticky.distance > threshold * 0.85) {
      const fresh = bestEdgeMatch(
        edgeMatchesForAxisIndexed(
          baseBounds,
          axis,
          handle,
          options.fromCenter,
          context,
          threshold,
          viewport,
        ),
        baseBounds,
        threshold,
        zoom,
      );
      if (
        fresh !== null &&
        (fresh.candidate.id !== sticky.candidate.id ||
          fresh.sourceAnchor !== sticky.sourceAnchor ||
          fresh.movingAnchor !== sticky.movingAnchor) &&
        fresh.distance <= threshold * 0.65 &&
        fresh.distance < sticky.distance * 0.5
      ) {
        return fresh;
      }
    }
    return sticky;
  };
  const hardEdgeX = active.width ? resolveStickyOrBestEdge('x', stickyEdgeX) : null;
  const hardEdgeY = active.height ? resolveStickyOrBestEdge('y', stickyEdgeY) : null;
  const guideEdgeXMatches = active.width
    ? edgeMatchesForAxisIndexed(
        baseBounds,
        'x',
        handle,
        options.fromCenter,
        context,
        guideThreshold,
        viewport,
      )
    : [];
  const guideEdgeYMatches = active.height
    ? edgeMatchesForAxisIndexed(
        baseBounds,
        'y',
        handle,
        options.fromCenter,
        context,
        guideThreshold,
        viewport,
      )
    : [];
  const guideEdgeX = stickyEdgeX ?? bestEdgeMatch(guideEdgeXMatches, baseBounds, guideThreshold, zoom);
  const guideEdgeY = stickyEdgeY ?? bestEdgeMatch(guideEdgeYMatches, baseBounds, guideThreshold, zoom);

  // Equal-gap spacing for single-edge resize (when not resizing from center).
  const xMovingAnchors = resizeMovingAnchors(handle, options.fromCenter, 'x');
  const yMovingAnchors = resizeMovingAnchors(handle, options.fromCenter, 'y');
  const xSingleEdge = xMovingAnchors.length === 1 ? (xMovingAnchors[0] as 'start' | 'end') : null;
  const ySingleEdge = yMovingAnchors.length === 1 ? (yMovingAnchors[0] as 'start' | 'end') : null;

  const hardSpacingX =
    active.width && hardEdgeX === null && hardDimensionX === null && xSingleEdge !== null
      ? planResizeSpacing(
          baseBounds,
          'x',
          xSingleEdge,
          context.spacingCandidates,
          threshold,
          viewport === undefined ? undefined : { viewport },
        )
      : null;
  const hardSpacingY =
    active.height && hardEdgeY === null && hardDimensionY === null && ySingleEdge !== null
      ? planResizeSpacing(
          baseBounds,
          'y',
          ySingleEdge,
          context.spacingCandidates,
          threshold,
          viewport === undefined ? undefined : { viewport },
        )
      : null;

  type AxisPlan =
    | { readonly kind: 'edge'; readonly match: EdgeMatch; readonly hard: boolean; readonly target: number }
    | {
        readonly kind: 'dimension';
        readonly match: DimensionMatch;
        readonly hard: boolean;
        readonly target: number;
      }
    | {
        readonly kind: 'spacing';
        readonly plan: SpacingPlan;
        readonly movingAnchor: 'start' | 'end';
        readonly hard: boolean;
        readonly target: number;
      };

  const choosePlan = (
    axis: 'x' | 'y',
    hardEdge: EdgeMatch | null,
    guideEdge: EdgeMatch | null,
    hardDimension: DimensionMatch | null,
    guideDimension: DimensionMatch | null,
    hardSpacing: SpacingPlan | null,
    singleEdge: 'start' | 'end' | null,
  ): AxisPlan | null => {
    if (hardEdge !== null) {
      return {
        kind: 'edge',
        match: hardEdge,
        hard: true,
        target: hardEdge.position,
      };
    }
    if (hardDimension !== null) {
      return {
        kind: 'dimension',
        match: hardDimension,
        hard: true,
        target: hardDimension.target,
      };
    }
    if (hardSpacing !== null && singleEdge !== null) {
      return {
        kind: 'spacing',
        plan: hardSpacing,
        movingAnchor: singleEdge,
        hard: true,
        target: hardSpacing.target,
      };
    }
    if (guideEdge !== null) {
      const current = anchorValue(
        baseBounds,
        axis,
        guideEdge.movingAnchor,
      );
      return {
        kind: 'edge',
        match: guideEdge,
        hard: false,
        target: magneticTarget(current, guideEdge, threshold, guideThreshold),
      };
    }
    if (guideDimension !== null) {
      const current = axis === 'x' ? baseBounds.width : baseBounds.height;
      return {
        kind: 'dimension',
        match: guideDimension,
        hard: false,
        target: magneticTarget(
          current,
          { position: guideDimension.target, distance: guideDimension.distance },
          threshold,
          guideThreshold,
        ),
      };
    }
    return null;
  };

  let xPlan = active.width
    ? choosePlan('x', hardEdgeX, guideEdgeX, hardDimensionX, guideDimensionX, hardSpacingX, xSingleEdge)
    : null;
  let yPlan = active.height
    ? choosePlan('y', hardEdgeY, guideEdgeY, hardDimensionY, guideDimensionY, hardSpacingY, ySingleEdge)
    : null;

  // When aspect ratio is locked on a corner resize, only ONE axis can drive the
  // uniform scale. Pick the axis with the closer snap distance and drop the
  // other axis's plan so we don't report a false snap on the dependent axis.
  if (options.preserveAspect && active.width && active.height && xPlan !== null && yPlan !== null) {
    const xDist =
      xPlan.kind === 'edge'
        ? xPlan.match.distance
        : xPlan.kind === 'dimension'
          ? xPlan.match.distance
          : Math.abs(xPlan.target - anchorValue(baseBounds, 'x', xPlan.movingAnchor));
    const yDist =
      yPlan.kind === 'edge'
        ? yPlan.match.distance
        : yPlan.kind === 'dimension'
          ? yPlan.match.distance
          : Math.abs(yPlan.target - anchorValue(baseBounds, 'y', yPlan.movingAnchor));
    if (xDist <= yDist) {
      yPlan = null;
    } else {
      xPlan = null;
    }
  }

  // Solve X and Y independently whenever one axis uses an edge/spacing constraint
  // and the other uses a dimension constraint (previously `else if` dropped the
  // dimension plan when an edge plan was present on the perpendicular axis).
  let nextSize: { width: number; height: number } | null = null;
  const edgeConstraints: EdgeConstraint[] = [];
  if (xPlan?.kind === 'edge') {
    edgeConstraints.push({
      axis: 'x',
      movingAnchor: xPlan.match.movingAnchor,
      target: xPlan.target,
    });
  } else if (xPlan?.kind === 'spacing') {
    edgeConstraints.push({
      axis: 'x',
      movingAnchor: xPlan.movingAnchor,
      target: xPlan.target,
    });
  }
  if (yPlan?.kind === 'edge') {
    edgeConstraints.push({
      axis: 'y',
      movingAnchor: yPlan.match.movingAnchor,
      target: yPlan.target,
    });
  } else if (yPlan?.kind === 'spacing') {
    edgeConstraints.push({
      axis: 'y',
      movingAnchor: yPlan.movingAnchor,
      target: yPlan.target,
    });
  }

  const widthDimTarget = xPlan?.kind === 'dimension' ? xPlan.target : null;
  const heightDimTarget = yPlan?.kind === 'dimension' ? yPlan.target : null;

  if (edgeConstraints.length > 0 && (widthDimTarget !== null || heightDimTarget !== null) && !options.preserveAspect) {
    // Mixed mode: solve the dimension axis first, then solve the edge constraint on top.
    const dimSolved = localSizeForAabb(
      proposed.size,
      widthDimTarget,
      heightDimTarget,
      worldRotation(nodes, id),
      active,
      false,
    );
    const seedSize = dimSolved ?? proposed.size;
    nextSize = sizeForEdgeConstraints(
      nodes,
      id,
      origin,
      handle,
      seedSize,
      options.fromCenter,
      false,
      edgeConstraints,
    );
  } else if (edgeConstraints.length > 0) {
    nextSize = sizeForEdgeConstraints(
      nodes,
      id,
      origin,
      handle,
      proposed.size,
      options.fromCenter,
      options.preserveAspect,
      edgeConstraints,
    );
  } else if (widthDimTarget !== null || heightDimTarget !== null) {
    nextSize = localSizeForAabb(
      proposed.size,
      widthDimTarget,
      heightDimTarget,
      worldRotation(nodes, id),
      active,
      options.preserveAspect,
    );
  }

  // Build guides strictly from the solved bounds (`finalBounds`) so only
  // alignments/dimensions/spacings that actually hold at the final size paint!
  const capCollinearEdges = (
    moving: Rect,
    matches: readonly EdgeMatch[],
    driving: EdgeMatch,
  ): EdgeMatch[] => {
    const sorted = [...matches].sort((a, b) => {
      const rankDiff = frameLikeKindRank(b.candidate.kind) - frameLikeKindRank(a.candidate.kind);
      if (rankDiff !== 0) return rankDiff;
      const aDriving = a.candidate.id === driving.candidate.id ? 1 : 0;
      const bDriving = b.candidate.id === driving.candidate.id ? 1 : 0;
      if (aDriving !== bDriving) return bDriving - aDriving;
      const aGap = isFrameLikeKind(a.candidate.kind)
        ? 0
        : crossGapBetween(moving, a.candidate.bounds, a.axis);
      const bGap = isFrameLikeKind(b.candidate.kind)
        ? 0
        : crossGapBetween(moving, b.candidate.bounds, b.axis);
      if (Math.abs(aGap - bGap) > 1e-6) return aGap - bGap;
      return a.candidate.order - b.candidate.order;
    });
    const out: EdgeMatch[] = [];
    let localCount = 0;
    for (const m of sorted) {
      if (isFrameLikeKind(m.candidate.kind)) {
        out.push(m);
      } else if (localCount < MAX_COLLINEAR_SOURCES) {
        out.push(m);
        localCount += 1;
      }
    }
    return out;
  };

  const buildVerifiedGuides = (moving: Rect, applied: boolean): SmartGuide[] => {
    if (!applied) return [];
    const exactEps = Math.min(threshold, EXACT_RESIZE_GUIDE_EPSILON);
    const guides: SmartGuide[] = [];

    if (xPlan?.kind === 'edge') {
      const exactEdges = edgeMatchesForAxisIndexed(
        moving,
        'x',
        handle,
        options.fromCenter,
        context,
        exactEps,
        viewport,
      );
      const matchesToPaint =
        exactEdges.length > 0 ? capCollinearEdges(moving, exactEdges, xPlan.match) : [xPlan.match];
      for (const m of matchesToPaint) guides.push(edgeGuide(moving, m, threshold, zoom));
    } else if (xPlan?.kind === 'dimension') {
      const exactDims = dimensionMatchesForAxisIndexed(moving, 'width', context, exactEps, viewport);
      const matchToPaint =
        exactDims.find((m) => m.candidate.id === xPlan.match.candidate.id) ??
        exactDims[0] ??
        xPlan.match;
      guides.push(...dimensionGuides('width', moving, matchToPaint, threshold, zoom));
    } else if (xPlan?.kind === 'spacing') {
      guides.push(
        ...makeSpacingGuides(
          moving,
          { x: 0, y: 0 },
          xPlan.plan,
          context.candidates,
          false,
          context.byId,
        ),
      );
    }

    if (yPlan?.kind === 'edge') {
      const exactEdges = edgeMatchesForAxisIndexed(
        moving,
        'y',
        handle,
        options.fromCenter,
        context,
        exactEps,
        viewport,
      );
      const matchesToPaint =
        exactEdges.length > 0 ? capCollinearEdges(moving, exactEdges, yPlan.match) : [yPlan.match];
      for (const m of matchesToPaint) guides.push(edgeGuide(moving, m, threshold, zoom));
    } else if (yPlan?.kind === 'dimension') {
      const exactDims = dimensionMatchesForAxisIndexed(
        moving,
        'height',
        context,
        exactEps,
        viewport,
      );
      const matchToPaint =
        exactDims.find((m) => m.candidate.id === yPlan.match.candidate.id) ??
        exactDims[0] ??
        yPlan.match;
      guides.push(...dimensionGuides('height', moving, matchToPaint, threshold, zoom));
    } else if (yPlan?.kind === 'spacing') {
      guides.push(
        ...makeSpacingGuides(
          moving,
          { x: 0, y: 0 },
          yPlan.plan,
          context.candidates,
          false,
          context.byId,
        ),
      );
    }

    return mergeAlignmentGuides(guides);
  };

  if (nextSize === null) {
    // A hard plan is only reported as snapped when its solved size could be
    // applied. An unsatisfiable rotated/aspect-constrained plan leaves the
    // proposed result untouched and must not claim an exact correction.
    return {
      result: proposed,
      guides: [],
      snappedWidth: false,
      snappedHeight: false,
    };
  }

  const position = resizePositionForSize(
    origin,
    handle,
    nextSize,
    options.fromCenter,
  );
  // v63.0: Always derive scaled text metrics from the FINAL SNAPPED `nextSize`
  // rather than spreading stale unsnapped cursor `proposed.fontSize` — prevents
  // glyphs from sliding/resizing inside a Smart-Guide-locked bounding box.
  let snappedTextMetrics: { readonly fontSize: number; readonly letterSpacing: number } | null = null;
  if (
    proposed.fontSize !== undefined &&
    origin.fontSize !== undefined &&
    origin.letterSpacing !== undefined &&
    origin.size.width > 1e-6 &&
    origin.size.height > 1e-6
  ) {
    const scaleRatio = textScaleForHandle(
      handle,
      nextSize.width / origin.size.width,
      nextSize.height / origin.size.height,
    );
    snappedTextMetrics = {
      fontSize: Math.max(1, origin.fontSize * scaleRatio),
      letterSpacing: origin.letterSpacing * scaleRatio,
    };
  }
  const result: ResizeResult = {
    ...proposed,
    position,
    size: nextSize,
    ...(snappedTextMetrics === null ? {} : snappedTextMetrics),
  };
  const finalBounds = projectedBounds(nodes, id, result.position, result.size) ?? baseBounds;

  const toDrivingKey = (plan: AxisPlan | null): ResizeMatchKey | undefined => {
    if (plan === null || !plan.hard) return undefined;
    if (plan.kind === 'edge') {
      return {
        kind: 'edge',
        candidateId: plan.match.candidate.id,
        movingAnchor: plan.match.movingAnchor,
        sourceAnchor: plan.match.sourceAnchor,
      };
    }
    if (plan.kind === 'dimension') {
      return {
        kind: 'dimension',
        candidateId: plan.match.candidate.id,
      };
    }
    return {
      kind: 'spacing',
      candidateId: plan.plan.left,
      movingAnchor: plan.movingAnchor,
      spacingRightId: plan.plan.right,
    };
  };

  const drivingWidth = toDrivingKey(xPlan);
  const drivingHeight = toDrivingKey(yPlan);

  return {
    result,
    guides: buildVerifiedGuides(finalBounds, true),
    snappedWidth: xPlan?.hard === true,
    snappedHeight: yPlan?.hard === true,
    ...(drivingWidth !== undefined || drivingHeight !== undefined
      ? {
          drivingMatches: {
            ...(drivingWidth === undefined ? {} : { width: drivingWidth }),
            ...(drivingHeight === undefined ? {} : { height: drivingHeight }),
          },
        }
      : {}),
  };
}

export interface SnapMultiResizeOptions {
  readonly zoom: number;
  readonly thresholdPx?: number;
  readonly candidateIds?: readonly NodeId[];
  readonly artboardIds?: readonly NodeId[];
  readonly movingIds: readonly NodeId[];
  readonly preserveAspect: boolean;
  readonly fromCenter: boolean;
  readonly snapEnabled?: boolean;
  readonly stickyMatches?: { readonly width?: ResizeMatchKey; readonly height?: ResizeMatchKey };
  readonly stickyExitPx?: number;
  readonly context?: SnapResizeContext;
  readonly viewport?: Rect;
}

export interface SnapMultiResizeResult {
  readonly scale: MultiScale;
  readonly bounds: Rect;
  readonly guides: readonly SmartGuide[];
  readonly snappedWidth: boolean;
  readonly snappedHeight: boolean;
  readonly drivingMatches?: { readonly width?: ResizeMatchKey; readonly height?: ResizeMatchKey };
}

/**
 * Applies the exact-only resize Smart Guide field (edges, centres, dimensions,
 * and equal-gap spacing) to a multi-selection or group resize box (`bounds0`
 * scaled by `proposedScale`), returning the corrected `MultiScale` and guides.
 */
export function snapMultiResize(
  nodes: NodeMap,
  bounds0: Rect,
  handle: ResizeHandle,
  proposedScale: MultiScale,
  options: SnapMultiResizeOptions,
): SnapMultiResizeResult {
  const projectBounds = (s: { readonly scaleX: number; readonly scaleY: number; readonly anchor: Vec2 }): Rect => {
    const x0 = s.anchor.x + (bounds0.x - s.anchor.x) * s.scaleX;
    const x1 = s.anchor.x + (right(bounds0) - s.anchor.x) * s.scaleX;
    const y0 = s.anchor.y + (bounds0.y - s.anchor.y) * s.scaleY;
    const y1 = s.anchor.y + (bottom(bounds0) - s.anchor.y) * s.scaleY;
    return {
      x: Math.min(x0, x1),
      y: Math.min(y0, y1),
      width: Math.abs(x1 - x0),
      height: Math.abs(y1 - y0),
    };
  };

  const baseBounds = projectBounds(proposedScale);
  if (options.snapEnabled === false) {
    return {
      scale: proposedScale,
      bounds: baseBounds,
      guides: [],
      snappedWidth: false,
      snappedHeight: false,
    };
  }

  let virtualId = '__smartguide_multiresize__' as NodeId;
  let suffix = 2;
  while (nodes[virtualId] !== undefined) {
    virtualId = `__smartguide_multiresize__${suffix}` as NodeId;
    suffix += 1;
  }

  const firstMoving = options.movingIds[0];
  const parentId = (firstMoving !== undefined ? nodes[firstMoving]?.parent : null) ?? ('root' as NodeId);
  const virtualNode: SceneNode = {
    id: virtualId,
    type: 'rect',
    name: 'MultiResizeVirtual',
    parent: parentId,
    children: [],
    visible: true,
    locked: false,
    opacity: 1,
    position: { x: baseBounds.x, y: baseBounds.y },
    size: { width: Math.max(MIN_RESIZE_SIZE, baseBounds.width), height: Math.max(MIN_RESIZE_SIZE, baseBounds.height) },
    rotation: 0,
    fills: [],
    strokes: [],
    effects: {},
    cornerRadius: 0,
  };

  // Virtual node lives in world space (under a root-equivalent identity parent)
  const virtualRootId = '__smartguide_multiresize_root__' as NodeId;
  const virtualRoot: SceneNode = {
    id: virtualRootId,
    type: 'frame',
    name: 'VirtualRoot',
    parent: null,
    children: [virtualId],
    visible: true,
    locked: false,
    opacity: 1,
    position: { x: 0, y: 0 },
    size: { width: 10000, height: 10000 },
    rotation: 0,
    fills: [],
    strokes: [],
    effects: {},
    cornerRadius: 0,
    clipsContent: false,
    isArtboard: false,
  };

  let candidateIds: readonly NodeId[] | undefined;
  if (options.context === undefined) {
    const movingSubtree = new Set<NodeId>();
    for (const mid of options.movingIds) {
      for (const desc of descendantsOf(nodes, mid, true)) movingSubtree.add(desc);
    }
    const peerContainers = new Set<NodeId | null>();
    const artboardSet = new Set<NodeId>(options.artboardIds ?? []);
    const movingArtboards = new Set<NodeId>();
    for (const mid of options.movingIds) {
      let topMoving: NodeId = mid;
      let p: NodeId | null = nodes[topMoving]?.parent ?? null;
      while (
        p !== null &&
        nodes[p]?.type === 'group' &&
        (nodes[p]?.children ?? []).every((ch) => movingSubtree.has(ch))
      ) {
        topMoving = p;
        p = nodes[topMoving]?.parent ?? null;
      }
      peerContainers.add(p);
      let anc: NodeId | null = mid;
      while (anc !== null) {
        if (artboardSet.has(anc)) {
          movingArtboards.add(anc);
          break;
        }
        anc = nodes[anc]?.parent ?? null;
      }
    }
    const maxCrossGapX = 24;
    const maxCrossGapY = options.movingIds.length > 1 ? 24 : 240;
    candidateIds = (options.candidateIds ?? (Object.keys(nodes) as NodeId[])).filter(
      (cid) => {
        if (movingSubtree.has(cid)) return false;
        if (movingArtboards.has(cid)) return true;
        const cNode = nodes[cid];
        if (cNode === undefined || !peerContainers.has(cNode.parent ?? null)) return false;
        const cb = alignmentBounds(nodes, cid);
        if (cb === null) return false;
        return (
          crossGapBetween(baseBounds, cb, 'x') <= maxCrossGapX &&
          crossGapBetween(baseBounds, cb, 'y') <= maxCrossGapY
        );
      },
    );
  }

  const scopedNodes: NodeMap = {
    ...nodes,
    [virtualRootId]: virtualRoot,
    [virtualId]: { ...virtualNode, parent: virtualRootId },
  };

  const origin: ResizeOrigin = {
    position: { x: bounds0.x, y: bounds0.y },
    size: { width: bounds0.width, height: bounds0.height },
    rotation: 0,
  };

  const snapped = snapResize(
    scopedNodes,
    virtualId,
    origin,
    handle,
    {
      position: { x: baseBounds.x, y: baseBounds.y },
      size: { width: baseBounds.width, height: baseBounds.height },
    },
    {
      zoom: options.zoom,
      ...(candidateIds === undefined ? {} : { candidateIds }),
      ...(options.context === undefined ? {} : { context: options.context }),
      ...(options.viewport === undefined ? {} : { viewport: options.viewport }),
      preserveAspect: options.preserveAspect,
      fromCenter: options.fromCenter,
      includeDimensions: options.movingIds.length <= 1,
      ...(options.thresholdPx === undefined ? {} : { thresholdPx: options.thresholdPx }),
      ...(options.artboardIds === undefined ? {} : { artboardIds: options.artboardIds }),
      ...(options.snapEnabled === undefined ? {} : { snapEnabled: options.snapEnabled }),
      ...(options.stickyMatches === undefined ? {} : { stickyMatches: options.stickyMatches }),
      ...(options.stickyExitPx === undefined ? {} : { stickyExitPx: options.stickyExitPx }),
    },
  );

  const active = activeAxes(handle, options.fromCenter);
  const didSnapAny = snapped.snappedWidth || snapped.snappedHeight || snapped.guides.length > 0;
  const scaleX =
    !didSnapAny || !active.width || bounds0.width <= EPSILON
      ? proposedScale.scaleX
      : snapped.result.size.width / bounds0.width;
  const scaleY =
    !didSnapAny || !active.height || bounds0.height <= EPSILON
      ? proposedScale.scaleY
      : snapped.result.size.height / bounds0.height;
  const nextScale: MultiScale = {
    scaleX,
    scaleY,
    anchor: proposedScale.anchor,
    textScale: textScaleForHandle(handle, scaleX, scaleY),
  };

  return {
    scale: nextScale,
    bounds: projectBounds(nextScale),
    guides: snapped.guides,
    snappedWidth: snapped.snappedWidth,
    snappedHeight: snapped.snappedHeight,
    ...(snapped.drivingMatches === undefined ? {} : { drivingMatches: snapped.drivingMatches }),
  };
}

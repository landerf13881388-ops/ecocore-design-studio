import type { Matrix } from '../math/matrix';
import type { Rect } from '../math/rect';
import { bottom, right, translate, union } from '../math/rect';
import type { Vec2 } from '../math/vec2';
import type { NodeId } from '../scene/ids';
import { createRect } from '../scene/factory';
import type { NodeMap } from '../scene/scene';
import { ancestorsOf, descendantsOf, worldMatrix } from '../scene/scene';
import { alignmentBounds, collectAlignmentRoots } from './align';
import { lineFrame, lineSegmentEndpoints, type LineFrame } from './create';
import { LINE_ENDPOINTS, lineEndpointWorldPositions } from './linehandles';
import { pathHandlePositions } from './path';
import { planSpacing, type SpacingCandidate, type SpacingPlan } from './spacing';

export type SnapAxis = 'x' | 'y';
export type SnapAnchor = 'start' | 'center' | 'end';

/** A visual guide to paint while a move is active. */
export interface SmartGuide {
  readonly axis: SnapAxis;
  readonly position: number;
  readonly spanStart: number;
  readonly spanEnd: number;
  readonly sourceId: NodeId;
  readonly sourceAnchor: SnapAnchor;
  readonly movingAnchor: SnapAnchor;
  /** Alignment is positional; dimension is equal size; spacing is equal gap. */
  readonly kind?: 'alignment' | 'dimension' | 'spacing';
  /** Preview-only guide in the outer magnetic field; not yet an exact snap. */
  readonly preview?: boolean;
  /** Geometry and references needed to paint an equal-gap measurement. */
  readonly spacing?: SpacingGuideGeometry;
  /** Geometry for a resize dimension measurement label. */
  readonly measurement?: MeasurementGuideGeometry;
  /** A short measurement, formatted to one decimal. */
  readonly label?: string;
  /** Every layer that shares this guide line, once same-line guides are merged. */
  readonly sourceIds?: readonly NodeId[];
  /** World points where the aligned anchors sit; painted as small crosses. */
  readonly markers?: readonly Vec2[];
}

export interface MeasurementGuideGeometry {
  readonly axis: SnapAxis;
  readonly start: number;
  readonly end: number;
  readonly cross: number;
}

export interface SpacingGuideGeometry {
  readonly axis: SnapAxis;
  readonly start: number;
  readonly end: number;
  readonly cross: number;
  readonly left: NodeId;
  readonly right: NodeId;
}

export interface SnapMoveOptions {
  /** Current camera zoom, used to keep the grab threshold screen-constant. */
  readonly zoom: number;
  /** Screen-space hard-snap radius. Defaults to six pixels for precise alignment. */
  readonly thresholdPx?: number;
  /**
   * Legacy magnetic/guide radius. Guides are exact-only (Figma semantics):
   * a guide paints if and only if the object actually snapped, so the field
   * now equals the hard threshold and the old soft-pull zone is gone. The
   * option stays for API compatibility.
   */
  readonly guideThresholdPx?: number;
  /** Candidate layers. Omitting it considers every visible paintable node. */
  readonly candidateIds?: readonly NodeId[];
  /** Candidate ids that represent the active artboard, when supplied by the UI. */
  readonly artboardIds?: readonly NodeId[];
  /**
   * Bounds at the beginning of the drag. The proposed delta is press-relative,
   * so callers that mutate the document continuously must keep these bounds
   * fixed instead of letting the current snapped position become the next base.
   */
  readonly movingBounds?: Rect | null;
  /** Shift axis-lock: only the unlocked movement axis may snap. */
  readonly lockedAxis: SnapAxis | null;
  /** Cmd/Ctrl temporary override: preserve the raw delta and hide guides. */
  readonly snapEnabled?: boolean;
  /**
   * Driving matches returned by the previous pointer event. While the same
   * candidate still qualifies within the larger exit radius, it wins over
   * strictly closer newcomers — hysteresis that keeps a snapped object glued
   * to its guide in dense artboards instead of oscillating between
   * near-equidistant neighbours.
   */
  readonly stickyMatches?: { readonly x?: SnapMatchKey; readonly y?: SnapMatchKey };
  /** Screen-space exit radius for sticky matches; defaults to 2× threshold. */
  readonly stickyExitPx?: number;
  /**
   * v52.8 / v60.0: the gesture's precomputed spatial snap index (see
   * buildMoveSnapContext / buildCreateSnapContext). When supplied, snapMove
   * uses O(log N) binary-search anchor lookups and skips the per-event
   * member/candidate walk entirely.
   */
  readonly context?: SnapMoveContext;
  /**
   * v60.0: visible world-space viewport rectangle (optionally padded by a
   * modest screen margin). Local candidates completely outside `viewport` are
   * excluded from snapping and guides so dense canvases never snap to phantom
   * off-screen layers; frame-like references (artboard & direct parent) stay
   * active even when partially off-screen.
   */
  readonly viewport?: Rect;
}

/**
 * World-unit tolerance for painting a guide at the final snapped position.
 * Guides are only painted for alignments that truly hold once the delta is
 * applied — in dense artboards this removes the swarm of stale contextual
 * lines that made smart guides misleading.
 */
const EXACT_GUIDE_EPSILON = 1e-6;

/** Identity of the match that drove one axis' snap, for cross-event stickiness. */
export interface SnapMatchKey {
  readonly candidateId: NodeId;
  readonly movingAnchor: SnapAnchor;
  readonly sourceAnchor: SnapAnchor;
  /** Optional spacing pair identity when equal-gap spacing drove the snap. */
  readonly spacingRightId?: NodeId;
}

export interface SnapMoveResult {
  readonly delta: Vec2;
  readonly guides: readonly SmartGuide[];
  readonly snappedX: boolean;
  readonly snappedY: boolean;
  /** The driving alignment match per axis; the next pointer event feeds
   * these back through `stickyMatches` to hold the snap steady. */
  readonly drivingMatches: { readonly x?: SnapMatchKey; readonly y?: SnapMatchKey };
}

/**
 * Screen-space snap radius. One radius drives everything: inside it the
 * object finishes exactly on the guide and the guide paints; outside it
 * movement is completely free and nothing paints. A visible guide therefore
 * always means real alignment — the Figma contract this engine follows.
 */
export const SMART_GUIDE_THRESHOLD_PX = 6;
/**
 * Legacy outer field radius, kept equal to the snap threshold. Earlier
 * builds pulled objects softly between this and the hard threshold while
 * painting "preview" guides for near-misses, which read as guides that
 * lied about alignment. Exact-only snapping removed that zone.
 */
export const SMART_GUIDE_FIELD_PX = SMART_GUIDE_THRESHOLD_PX;
const GUIDE_MARGIN = 16;
const ANCHORS: readonly SnapAnchor[] = ['start', 'center', 'end'];

function anchor(bounds: Rect, axis: SnapAxis, kind: SnapAnchor): number {
  if (axis === 'x') {
    if (kind === 'start') return bounds.x;
    if (kind === 'center') return bounds.x + bounds.width / 2;
    return right(bounds);
  }
  if (kind === 'start') return bounds.y;
  if (kind === 'center') return bounds.y + bounds.height / 2;
  return bottom(bounds);
}

function moveMembers(nodes: NodeMap, ids: readonly NodeId[]): Set<NodeId> {
  const members = new Set<NodeId>();
  for (const id of ids) {
    for (const member of descendantsOf(nodes, id, true)) members.add(member);
  }
  return members;
}

/**
 * v53.3: the DIRECT parent of each moving root is a Figma-style smart-guide
 * reference alongside the owning artboard — centre-to-centre and flush edges,
 * exactly like dragging inside a frame in Figma. Ancestors above the direct
 * parent stay excluded (Figma does not guide against grandparents); groups
 * never guide (no independent visual edge) and neither does the document
 * root. An artboard parent returns as an ordinary id: the solver keeps its
 * existing 'artboard' kind.
 */
export function directParentGuideIds(nodes: NodeMap, rootIds: readonly NodeId[]): Set<NodeId> {
  const parents = new Set<NodeId>();
  for (const rootId of rootIds) {
    const parentId = nodes[rootId]?.parent ?? null;
    if (parentId === null) continue;
    const parent = nodes[parentId];
    if (parent === undefined || parent.parent === null || parent.type === 'group') continue;
    parents.add(parentId);
  }
  return parents;
}

function movingBounds(nodes: NodeMap, ids: readonly NodeId[]): Rect | null {
  let result: Rect | null = null;
  for (const id of collectAlignmentRoots(nodes, ids)) {
    const bounds = alignmentBounds(nodes, id);
    if (bounds !== null) result = result === null ? bounds : union(result, bounds);
  }
  return result;
}

/** Press-time visual bounds used by a move snap. */
export function snapMovingBounds(nodes: NodeMap, ids: readonly NodeId[]): Rect | null {
  return movingBounds(nodes, ids);
}

/** Maximum number of local collinear neighbours reported on one guide line. */
const MAX_COLLINEAR_SOURCES = 6;

interface Candidate {
  readonly id: NodeId;
  readonly bounds: Rect;
  readonly kind: SnapCandidateKind;
  readonly isSibling: boolean;
  readonly order: number;
}

interface IndexedAnchor {
  readonly position: number;
  readonly candidate: Candidate;
  readonly sourceAnchor: SnapAnchor;
}

/** How a candidate participates in the guide field. Artboards and direct
 * parents are frame-like references; everything else is a local layer. */
export type SnapCandidateKind = 'artboard' | 'local' | 'parent';

/**
 * Artboards and direct parents share Figma's frame-like guide contract:
 * centre-to-centre and flush same-name edges only (never moving-start to
 * parent-end), cross-gap exemption, and priority over ordinary layers in
 * exact distance ties.
 */
export function isFrameLikeKind(kind: SnapCandidateKind): boolean {
  return kind === 'artboard' || kind === 'parent';
}

/** Merge priority for same-line guides: the Artboard outranks a direct
 * parent, which outranks ordinary layers. */
export function frameLikeKindRank(kind: SnapCandidateKind): number {
  return kind === 'artboard' ? 2 : kind === 'parent' ? 1 : 0;
}

function isFrameLikeCandidate(candidate: Candidate): boolean {
  return isFrameLikeKind(candidate.kind);
}

/**
 * v52.8 / v60.0: the stationary half of a move/create gesture's snap solver,
 * precomputed once per gesture with O(log N) sorted X/Y anchor indices and an
 * O(1) candidate lookup map.
 */
interface ViewportSliceCache {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly visibleLocalCount: number;
  readonly visibleSpacing: readonly SpacingCandidate[];
}

export interface SnapMoveContext {
  readonly candidates: readonly Candidate[];
  readonly byId: ReadonlyMap<NodeId, Candidate>;
  readonly xAnchors: readonly IndexedAnchor[];
  readonly yAnchors: readonly IndexedAnchor[];
  readonly spacingCandidates: readonly SpacingCandidate[];
  /** Internal last-viewport cache so repeated drag frames avoid rescanning off-screen layers. */
  _viewportCache?: ViewportSliceCache;
}

function getViewportSlice(
  context: SnapMoveContext,
  viewport: Rect | undefined,
): { readonly visibleLocalCount: number; readonly spacingCandidates: readonly SpacingCandidate[] } {
  if (viewport === undefined) {
    return { visibleLocalCount: 0, spacingCandidates: context.spacingCandidates };
  }
  const cached = context._viewportCache;
  if (
    cached !== undefined &&
    cached.x === viewport.x &&
    cached.y === viewport.y &&
    cached.width === viewport.width &&
    cached.height === viewport.height
  ) {
    return {
      visibleLocalCount: cached.visibleLocalCount,
      spacingCandidates: cached.visibleSpacing,
    };
  }
  const visibleSpacing: SpacingCandidate[] = [];
  for (let i = 0; i < context.spacingCandidates.length; i += 1) {
    const sc = context.spacingCandidates[i]!;
    if (intersectsViewport(sc.bounds, viewport)) {
      visibleSpacing.push(sc);
    }
  }
  const slice: ViewportSliceCache = {
    x: viewport.x,
    y: viewport.y,
    width: viewport.width,
    height: viewport.height,
    visibleLocalCount: visibleSpacing.length,
    visibleSpacing,
  };
  context._viewportCache = slice;
  return {
    visibleLocalCount: slice.visibleLocalCount,
    spacingCandidates: slice.visibleSpacing,
  };
}

function buildAnchorIndex(candidates: readonly Candidate[], axis: SnapAxis): IndexedAnchor[] {
  const n = candidates.length;
  const out = new Array<IndexedAnchor>(n * 3);
  let k = 0;
  if (axis === 'x') {
    for (let i = 0; i < n; i += 1) {
      const candidate = candidates[i]!;
      const x = candidate.bounds.x;
      const w = candidate.bounds.width;
      out[k++] = { position: x, candidate, sourceAnchor: 'start' };
      out[k++] = { position: x + w * 0.5, candidate, sourceAnchor: 'center' };
      out[k++] = { position: x + w, candidate, sourceAnchor: 'end' };
    }
  } else {
    for (let i = 0; i < n; i += 1) {
      const candidate = candidates[i]!;
      const y = candidate.bounds.y;
      const h = candidate.bounds.height;
      out[k++] = { position: y, candidate, sourceAnchor: 'start' };
      out[k++] = { position: y + h * 0.5, candidate, sourceAnchor: 'center' };
      out[k++] = { position: y + h, candidate, sourceAnchor: 'end' };
    }
  }
  out.sort((a, b) => a.position - b.position);
  return out;
}

function buildContextFromCandidates(candidates: readonly Candidate[]): SnapMoveContext {
  const byId = new Map<NodeId, Candidate>();
  const spacingCandidates: SpacingCandidate[] = [];
  for (const candidate of candidates) {
    byId.set(candidate.id, candidate);
    if (candidate.kind === 'local') {
      spacingCandidates.push({
        id: candidate.id,
        bounds: candidate.bounds,
        isSibling: candidate.isSibling,
      });
    }
  }
  return {
    candidates,
    byId,
    xAnchors: buildAnchorIndex(candidates, 'x'),
    yAnchors: buildAnchorIndex(candidates, 'y'),
    spacingCandidates,
  };
}

function lowerBoundAnchors(anchors: readonly IndexedAnchor[], target: number): number {
  let lo = 0;
  let hi = anchors.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const entry = anchors[mid];
    if (entry !== undefined && entry.position < target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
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

/**
 * Precomputes a move gesture's spatially-indexed snap context. Call once at
 * drag start (and again if the moving set changes, e.g. Alt-duplicate toggle)
 * and pass the result to every `snapMove` of the gesture via `options.context`.
 */
export function buildMoveSnapContext(
  nodes: NodeMap,
  movingIds: readonly NodeId[],
  artboardIds: readonly NodeId[],
  movingBounds: Rect | null,
  candidateIds?: readonly NodeId[],
): SnapMoveContext {
  // v53.3: alignment roots define the moving members AND the frame-like
  // parent references — the direct parent of each root guides like Figma.
  const roots = collectAlignmentRoots(nodes, movingIds);
  const members = moveMembers(nodes, roots);
  const parentGuides = directParentGuideIds(nodes, roots);
  const movingParents = new Set<NodeId>();
  for (const rootId of roots) {
    const p = nodes[rootId]?.parent ?? null;
    if (p !== null) movingParents.add(p);
  }
  const ids = candidateIds ?? (Object.keys(nodes) as NodeId[]);
  const candidates = candidatesFor(
    nodes,
    members,
    ids,
    artboardIds,
    movingBounds,
    undefined,
    parentGuides,
    movingParents,
  );
  return buildContextFromCandidates(candidates);
}

/**
 * Precomputes a spatially-indexed snap context for a shape/line creation or
 * point-drag gesture under `parentId` so per-pointermove snaps avoid copying
 * the document or re-walking the scene graph.
 */
export function buildCreateSnapContext(
  nodes: NodeMap,
  parentId: NodeId,
  artboardIds: readonly NodeId[],
  candidateIds?: readonly NodeId[],
  excludeIds: readonly NodeId[] = [],
): SnapMoveContext {
  const members = moveMembers(nodes, excludeIds);
  const parentGuides = new Set<NodeId>();
  const parent = nodes[parentId];
  if (parent !== undefined && parent.parent !== null && parent.type !== 'group') {
    parentGuides.add(parentId);
  }
  const movingParents = new Set<NodeId>([parentId]);
  const ids = candidateIds ?? (Object.keys(nodes) as NodeId[]);
  const artboardSet = new Set(artboardIds);
  const movingOwner = artboardOwner(nodes, parentId, artboardSet);
  const candidates = candidatesFor(
    nodes,
    members,
    ids,
    artboardIds,
    null,
    undefined,
    parentGuides,
    movingParents,
    movingOwner,
  );
  return buildContextFromCandidates(candidates);
}

function containsWithMargin(outer: Rect, inner: Rect, margin = 1e-6): boolean {
  return (
    outer.x <= inner.x + margin &&
    outer.y <= inner.y + margin &&
    right(outer) >= right(inner) - margin &&
    bottom(outer) >= bottom(inner) - margin
  );
}

function isContainingLocalBackground(
  candidate: Rect,
  moving: Rect | null,
): boolean {
  if (moving === null || !containsWithMargin(candidate, moving)) return false;
  // A sibling that is several times larger in both dimensions and fully
  // contains the moving object is normally a backing surface, not an
  // alignment anchor. Artboards are exempt and remain the global reference.
  return (
    candidate.width >= moving.width * 2 &&
    candidate.height >= moving.height * 2
  );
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
  moving: Set<NodeId>,
  ids: readonly NodeId[],
  artboardIds: readonly NodeId[],
  movingBounds: Rect | null,
  allowedMovingIds?: ReadonlySet<NodeId>,
  parentGuideIds?: ReadonlySet<NodeId>,
  movingParents?: ReadonlySet<NodeId>,
  forcedMovingOwner?: NodeId | null,
): Candidate[] {
  const out: Candidate[] = [];
  const allowedMoving = allowedMovingIds ?? new Set<NodeId>();
  const seen = new Set<NodeId>();
  const artboards = new Set(artboardIds);
  const parentGuides = parentGuideIds ?? new Set<NodeId>();
  const siblingParents = movingParents ?? new Set<NodeId>();
  let movingOwner: NodeId | null = forcedMovingOwner ?? null;
  if (forcedMovingOwner === undefined) {
    const movingOwners = new Set<NodeId>();
    for (const movingId of moving) {
      const owner = artboardOwner(nodes, movingId, artboards);
      if (owner !== null) movingOwners.add(owner);
    }
    // A gesture spanning Artboards has no single contextual candidate scope.
    if (movingOwners.size > 1) return [];
    movingOwner = movingOwners.size === 1 ? [...movingOwners][0] ?? null : null;
  }
  const movingAncestors = new Set<NodeId>();
  for (const movingId of moving) {
    for (const ancestor of ancestorsOf(nodes, movingId)) movingAncestors.add(ancestor);
  }
  // v60.0: per-build memoization of visibility, artboard ownership, and parent
  // world transforms cuts dense 2,000–5,000 layer context builds by ~5x.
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
    const result = parent === null ? null : checkOwner(parent);
    ownerCache.set(id, result);
    return result;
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
    if (seen.has(id) || (moving.has(id) && !allowedMoving.has(id))) continue;
    // v53.3: the direct parent is exempt from the ancestor cut — it is the
    // Figma frame reference — while grandparents and groups stay excluded.
    if (
      movingAncestors.has(id) &&
      !allowedMoving.has(id) &&
      !artboards.has(id) &&
      !parentGuides.has(id)
    ) {
      continue;
    }
    if (movingOwner !== null && checkOwner(id) !== movingOwner) continue;
    seen.add(id);
    const node = nodes[id];
    // Groups have no independent visual edge; their children are candidates.
    // The document root is never a guide target either.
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
      // A direct parent legitimately contains the moving child: it is the
      // primary alignment reference, not an enclosing backing surface.
      if (kind === 'local' && isContainingLocalBackground(bounds, movingBounds)) continue;
      const isSibling = siblingParents.has(node.parent);
      out.push({ id, bounds, kind, isSibling, order });
    }
  }
  return out;
}

interface Match {
  readonly distance: number;
  readonly candidate: Candidate;
  readonly sourceAnchor: SnapAnchor;
  readonly movingAnchor: SnapAnchor;
  readonly position: number;
}

function crossStart(bounds: Rect, axis: SnapAxis): number {
  return axis === 'x' ? bounds.y : bounds.x;
}

function crossEnd(bounds: Rect, axis: SnapAxis): number {
  return axis === 'x' ? bottom(bounds) : right(bounds);
}

function axisStart(bounds: Rect, axis: SnapAxis): number {
  return axis === 'x' ? bounds.x : bounds.y;
}

function axisEnd(bounds: Rect, axis: SnapAxis): number {
  return axis === 'x' ? right(bounds) : bottom(bounds);
}

/**
 * Cross-axis separation between a moving box and a candidate. Zero when their
 * projections on the perpendicular axis overlap, positive otherwise. Used as a
 * secondary tie-breaker so a nearby sibling wins over a far-away layer at the
 * exact same snap distance, eliminating cross-canvas guide jumps.
 */
function crossGapBetween(moving: Rect, candidate: Rect, axis: SnapAxis): number {
  const mStart = crossStart(moving, axis);
  const mEnd = crossEnd(moving, axis);
  const cStart = crossStart(candidate, axis);
  const cEnd = crossEnd(candidate, axis);
  if (mEnd < cStart) return cStart - mEnd;
  if (cEnd < mStart) return mStart - cEnd;
  return 0;
}

function anchorPairPriority(movingAnchor: SnapAnchor, sourceAnchor: SnapAnchor): number {
  if (movingAnchor === 'center' && sourceAnchor === 'center') return 3;
  if (movingAnchor === sourceAnchor) return 2;
  if (movingAnchor !== 'center' && sourceAnchor !== 'center') return 1;
  return 0;
}

/** Builds the match for one explicit anchor pair, honouring the artboard rule. */
function matchForAnchorPair(
  axis: SnapAxis,
  moving: Rect,
  proposedDelta: number,
  candidate: Candidate,
  movingAnchor: SnapAnchor,
  sourceAnchor: SnapAnchor,
  threshold: number,
): Match | null {
  if (isFrameLikeCandidate(candidate) && sourceAnchor !== movingAnchor) return null;
  const position = anchor(candidate.bounds, axis, sourceAnchor);
  const movingPosition = anchor(moving, axis, movingAnchor) + proposedDelta;
  const distance = Math.abs(position - movingPosition);
  if (distance > threshold) return null;
  return { distance, candidate, sourceAnchor, movingAnchor, position };
}

/**
 * Hysteresis half of the field: the previous driving anchor pair stays the
 * match while it still qualifies within the (larger) exit radius, even when
 * a newcomer is momentarily closer. Uses O(1) map lookup on `SnapMoveContext`.
 */
function stickyMatchForAxis(
  axis: SnapAxis,
  moving: Rect,
  proposedDelta: number,
  context: SnapMoveContext,
  key: SnapMatchKey | undefined,
  exitThreshold: number,
  viewport: Rect | undefined,
): Match | null {
  if (key === undefined || key.spacingRightId !== undefined) return null;
  const candidate = context.byId.get(key.candidateId);
  if (candidate === undefined) return null;
  if (!isFrameLikeCandidate(candidate) && !intersectsViewport(candidate.bounds, viewport)) {
    return null;
  }
  return matchForAnchorPair(
    axis,
    moving,
    proposedDelta,
    candidate,
    key.movingAnchor,
    key.sourceAnchor,
    exitThreshold,
  );
}

/**
 * Proximity-adjusted snap score: keeps exact 1D distance dominant for nearby
 * neighbours (`crossGap === 0`), while gently penalizing far-away objects so
 * an unrelated shape 800px away across the canvas cannot steal a snap from a
 * sibling sitting right next to the moving object.
 */
function proximityAdjustedScore(
  distance: number,
  crossGap: number,
  threshold: number,
  zoom: number,
  isFrameLike: boolean,
): number {
  if (isFrameLike || crossGap <= 1e-6 || threshold <= 0) return distance;
  const screenCross = crossGap * zoom;
  const maxPenalty = threshold * 0.45;
  const penalty = Math.min(maxPenalty, (screenCross / 480) * maxPenalty);
  return distance + penalty;
}

/**
 * O(log N) binary-search selection of the best guide on one axis using the
 * pre-sorted `xAnchors` / `yAnchors` index. Respects viewport culling,
 * frame-like anchor contracts, proximity-weighted scoring, and sibling priority.
 */
function bestMatchForAxisIndexed(
  axis: SnapAxis,
  moving: Rect,
  proposed: number,
  context: SnapMoveContext,
  guideThreshold: number,
  zoom: number,
  proposedCrossDelta = 0,
  viewport?: Rect,
): Match | null {
  const anchors = axis === 'x' ? context.xAnchors : context.yAnchors;
  if (anchors.length === 0) return null;
  const shiftedMoving: Rect =
    axis === 'x'
      ? { ...moving, x: moving.x + proposed, y: moving.y + proposedCrossDelta }
      : { ...moving, x: moving.x + proposedCrossDelta, y: moving.y + proposed };

  let best: Match | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestCrossGap = Number.POSITIVE_INFINITY;

  for (const movingAnchor of ANCHORS) {
    const movingPosition = anchor(moving, axis, movingAnchor) + proposed;
    const lo = lowerBoundAnchors(anchors, movingPosition - guideThreshold - 1e-9);
    const hiBound = movingPosition + guideThreshold + 1e-9;
    for (let i = lo; i < anchors.length; i += 1) {
      const entry = anchors[i];
      if (entry === undefined || entry.position > hiBound) break;
      const candidate = entry.candidate;
      const frameLike = isFrameLikeCandidate(candidate);
      if (frameLike && entry.sourceAnchor !== movingAnchor) continue;
      if (!frameLike && !intersectsViewport(candidate.bounds, viewport)) continue;
      const distance = Math.abs(entry.position - movingPosition);
      if (distance > guideThreshold) continue;
      const crossGap = frameLike ? 0 : crossGapBetween(shiftedMoving, candidate.bounds, axis);
      const score = proximityAdjustedScore(distance, crossGap, guideThreshold, zoom, frameLike);

      const isBetter =
        best === null ||
        score < bestScore - 1e-9 ||
        (Math.abs(score - bestScore) <= 1e-9 &&
          frameLikeKindRank(candidate.kind) > frameLikeKindRank(best.candidate.kind)) ||
        (Math.abs(score - bestScore) <= 1e-9 &&
          candidate.kind === best.candidate.kind &&
          candidate.isSibling !== best.candidate.isSibling &&
          candidate.isSibling) ||
        (Math.abs(score - bestScore) <= 1e-9 &&
          candidate.kind === best.candidate.kind &&
          candidate.isSibling === best.candidate.isSibling &&
          anchorPairPriority(movingAnchor, entry.sourceAnchor) >
            anchorPairPriority(best.movingAnchor, best.sourceAnchor)) ||
        (Math.abs(score - bestScore) <= 1e-9 &&
          candidate.kind === best.candidate.kind &&
          candidate.isSibling === best.candidate.isSibling &&
          anchorPairPriority(movingAnchor, entry.sourceAnchor) ===
            anchorPairPriority(best.movingAnchor, best.sourceAnchor) &&
          crossGap < bestCrossGap - 1e-9) ||
        (Math.abs(score - bestScore) <= 1e-9 &&
          candidate.kind === best.candidate.kind &&
          candidate.isSibling === best.candidate.isSibling &&
          anchorPairPriority(movingAnchor, entry.sourceAnchor) ===
            anchorPairPriority(best.movingAnchor, best.sourceAnchor) &&
          Math.abs(crossGap - bestCrossGap) <= 1e-9 &&
          candidate.order < best.candidate.order);

      if (isBetter) {
        best = {
          distance,
          candidate,
          sourceAnchor: entry.sourceAnchor,
          movingAnchor,
          position: entry.position,
        };
        bestScore = score;
        bestCrossGap = crossGap;
      }
    }
  }
  return best;
}

/**
 * O(log N) exact post-snap alignment guide collection for snapped axes.
 * Respects viewport culling and caps collinear local sources per coordinate to
 * the closest `MAX_COLLINEAR_SOURCES` neighbours so dense grids stay crisp and
 * legible instead of flooding the canvas with dozens of dots and wash boxes.
 */
function allGuideMatchesIndexed(
  moving: Rect,
  finalDelta: Vec2,
  context: SnapMoveContext,
  guideThreshold: number,
  allowX: boolean,
  allowY: boolean,
  drivingX: Match | null,
  drivingY: Match | null,
  viewport: Rect | undefined,
): readonly { readonly axis: SnapAxis; readonly match: Match }[] {
  const shifted = translate(moving, finalDelta);
  const result: { readonly axis: SnapAxis; readonly match: Match }[] = [];

  const collectAxis = (axis: SnapAxis, driving: Match | null): void => {
    const anchors = axis === 'x' ? context.xAnchors : context.yAnchors;
    if (anchors.length === 0) return;
    const perCandidate = new Map<NodeId, Match>();

    if (driving !== null) {
      const exactDriving = matchForAnchorPair(
        axis,
        moving,
        axis === 'x' ? finalDelta.x : finalDelta.y,
        driving.candidate,
        driving.movingAnchor,
        driving.sourceAnchor,
        guideThreshold,
      );
      if (exactDriving !== null) {
        perCandidate.set(driving.candidate.id, exactDriving);
      }
    }

    const deltaAxis = axis === 'x' ? finalDelta.x : finalDelta.y;
    for (const movingAnchor of ANCHORS) {
      const movingPosition = anchor(moving, axis, movingAnchor) + deltaAxis;
      const lo = lowerBoundAnchors(anchors, movingPosition - guideThreshold - 1e-9);
      const hiBound = movingPosition + guideThreshold + 1e-9;
      for (let i = lo; i < anchors.length; i += 1) {
        const entry = anchors[i];
        if (entry === undefined || entry.position > hiBound) break;
        const candidate = entry.candidate;
        if (driving !== null && candidate.id === driving.candidate.id) continue;
        const frameLike = isFrameLikeCandidate(candidate);
        if (frameLike && entry.sourceAnchor !== movingAnchor) continue;
        if (!frameLike && !intersectsViewport(candidate.bounds, viewport)) continue;
        const distance = Math.abs(entry.position - movingPosition);
        if (distance > guideThreshold) continue;
        const prev = perCandidate.get(candidate.id);
        if (
          prev === undefined ||
          distance < prev.distance - 1e-9 ||
          (Math.abs(distance - prev.distance) <= 1e-9 &&
            anchorPairPriority(movingAnchor, entry.sourceAnchor) >
              anchorPairPriority(prev.movingAnchor, prev.sourceAnchor))
        ) {
          perCandidate.set(candidate.id, {
            distance,
            candidate,
            sourceAnchor: entry.sourceAnchor,
            movingAnchor,
            position: entry.position,
          });
        }
      }
    }

    // Group by snapped line coordinate so each line caps local neighbours to
    // the closest MAX_COLLINEAR_SOURCES objects while keeping frame references.
    const byLine = new Map<number, Match[]>();
    for (const match of perCandidate.values()) {
      const key = Math.round(match.position * 1000);
      const bucket = byLine.get(key);
      if (bucket === undefined) byLine.set(key, [match]);
      else bucket.push(match);
    }

    for (const bucket of byLine.values()) {
      bucket.sort((a, b) => {
        const rankDiff = frameLikeKindRank(b.candidate.kind) - frameLikeKindRank(a.candidate.kind);
        if (rankDiff !== 0) return rankDiff;
        const aDriving = driving !== null && a.candidate.id === driving.candidate.id ? 1 : 0;
        const bDriving = driving !== null && b.candidate.id === driving.candidate.id ? 1 : 0;
        if (aDriving !== bDriving) return bDriving - aDriving;
        const aGap = isFrameLikeCandidate(a.candidate)
          ? 0
          : crossGapBetween(shifted, a.candidate.bounds, axis);
        const bGap = isFrameLikeCandidate(b.candidate)
          ? 0
          : crossGapBetween(shifted, b.candidate.bounds, axis);
        if (Math.abs(aGap - bGap) > 1e-6) return aGap - bGap;
        if (a.candidate.isSibling !== b.candidate.isSibling) return a.candidate.isSibling ? -1 : 1;
        return a.candidate.order - b.candidate.order;
      });
      let localKept = 0;
      for (const match of bucket) {
        if (isFrameLikeCandidate(match.candidate)) {
          result.push({ axis, match });
        } else if (localKept < MAX_COLLINEAR_SOURCES) {
          result.push({ axis, match });
          localKept += 1;
        }
      }
    }
  };

  if (allowX) collectAxis('x', drivingX);
  if (allowY) collectAxis('y', drivingY);
  return result;
}

/**
 * Finishes the drag exactly on the matched guide. Matches only exist inside
 * the hard threshold, so every correction is an exact snap — no soft pull,
 * no preview zone: recomputed from the press-time bounds on every pointer
 * event, so moving away immediately releases the snap.
 */
function magneticDelta(
  axis: SnapAxis,
  moving: Rect,
  proposedDelta: Vec2,
  match: Match,
  snapThreshold: number,
  _guideThreshold: number,
): number {
  const proposed = axis === 'x' ? proposedDelta.x : proposedDelta.y;
  const correction = match.position - anchor(moving, axis, match.movingAnchor) - proposed;
  if (match.distance <= snapThreshold) return proposed + correction;
  return proposed;
}

/**
 * World points that mark an aligned anchor on a box: both ends of an aligned
 * edge, or the midpoint of an aligned centre line. They are what lets the
 * reader see WHICH edges or centres matched, not only that a line exists.
 */
export function anchorMarkers(
  axis: SnapAxis,
  bounds: Rect,
  kind: SnapAnchor,
  position: number,
): Vec2[] {
  const from = axis === 'x' ? bounds.y : bounds.x;
  const to = axis === 'x' ? bottom(bounds) : right(bounds);
  const at = (cross: number): Vec2 => (axis === 'x' ? { x: position, y: cross } : { x: cross, y: position });
  return kind === 'center' ? [at((from + to) / 2)] : [at(from), at(to)];
}

/**
 * Collapses alignment guides that sit on the same line into ONE guide whose
 * span covers every object on it. Dense Artboards used to paint one guide per
 * neighbouring layer, so five objects sharing an edge produced five stacked
 * lines. Now there is at most one line per axis and coordinate, which caps
 * the output at three lines per axis (start, centre, end of the moving box).
 * Dimension and spacing guides pass through untouched.
 */
export function mergeAlignmentGuides(guides: readonly SmartGuide[]): SmartGuide[] {
  const out: SmartGuide[] = [];
  const merged = new Map<string, number>();
  for (const guide of guides) {
    if (guide.kind !== undefined && guide.kind !== 'alignment') {
      out.push(guide);
      continue;
    }
    const key = `${guide.axis}:${Math.round(guide.position * 1000)}:${guide.preview === true ? 'p' : 'h'}`;
    const at = merged.get(key);
    if (at === undefined) {
      merged.set(key, out.length);
      out.push({ ...guide, sourceIds: [guide.sourceId], markers: [...(guide.markers ?? [])] });
      continue;
    }
    const base = out[at];
    if (base === undefined) continue;
    const seen = new Set((base.markers ?? []).map((m) => `${m.x}:${m.y}`));
    const extra = (guide.markers ?? []).filter((m) => !seen.has(`${m.x}:${m.y}`));
    out[at] = {
      ...base,
      spanStart: Math.min(base.spanStart, guide.spanStart),
      spanEnd: Math.max(base.spanEnd, guide.spanEnd),
      sourceIds: [...(base.sourceIds ?? [base.sourceId]), guide.sourceId],
      markers: [...(base.markers ?? []), ...extra],
    };
  }
  return out;
}

function makeGuide(
  axis: SnapAxis,
  moving: Rect,
  delta: Vec2,
  match: Match,
  preview: boolean,
  zoom = 1,
): SmartGuide {
  const shifted = translate(moving, delta);
  const margin = GUIDE_MARGIN / zoom;
  const markers = [
    ...anchorMarkers(axis, shifted, match.movingAnchor, match.position),
    ...anchorMarkers(axis, match.candidate.bounds, match.sourceAnchor, match.position),
  ];
  if (axis === 'x') {
    return {
      axis,
      position: match.position,
      spanStart: Math.min(shifted.y, match.candidate.bounds.y) - margin,
      spanEnd:
        Math.max(bottom(shifted), bottom(match.candidate.bounds)) + margin,
      sourceId: match.candidate.id,
      sourceAnchor: match.sourceAnchor,
      movingAnchor: match.movingAnchor,
      preview,
      markers,
    };
  }
  return {
    axis,
    position: match.position,
    spanStart: Math.min(shifted.x, match.candidate.bounds.x) - margin,
    spanEnd: Math.max(right(shifted), right(match.candidate.bounds)) + margin,
    sourceId: match.candidate.id,
    sourceAnchor: match.sourceAnchor,
    movingAnchor: match.movingAnchor,
    preview,
    markers,
  };
}

/**
 * Builds the measurement segments of one equal-gap match. Design tools show
 * BOTH equal gaps (the reference gap and the one the moving box now creates),
 * not only the reference, so the user can read the match at a glance. The
 * reference segment stays first in the returned list.
 */
export function makeSpacingGuides(
  moving: Rect,
  delta: Vec2,
  plan: SpacingPlan,
  candidates: readonly { readonly id: NodeId; readonly bounds: Rect }[],
  preview: boolean,
  byId?: ReadonlyMap<NodeId, { readonly id: NodeId; readonly bounds: Rect }>,
): SmartGuide[] {
  const left = byId?.get(plan.left) ?? candidates.find((candidate) => candidate.id === plan.left);
  const rightCandidate =
    byId?.get(plan.right) ?? candidates.find((candidate) => candidate.id === plan.right);
  if (left === undefined || rightCandidate === undefined) return [];
  const shifted = translate(moving, delta);
  const axis = plan.axis;
  const leftEnd = axisEnd(left.bounds, axis);
  const rightStart = axisStart(rightCandidate.bounds, axis);
  const movingStart = axisStart(shifted, axis);
  const movingEnd = axisEnd(shifted, axis);
  const slack = 1e-6;

  const overlapStart = Math.max(
    crossStart(shifted, axis),
    crossStart(left.bounds, axis),
    crossStart(rightCandidate.bounds, axis),
  );
  const overlapEnd = Math.min(
    crossEnd(shifted, axis),
    crossEnd(left.bounds, axis),
    crossEnd(rightCandidate.bounds, axis),
  );
  const cross =
    overlapStart <= overlapEnd
      ? (overlapStart + overlapEnd) / 2
      : (crossStart(shifted, axis) + crossEnd(shifted, axis)) / 2;

  const reference: readonly [number, number] = [leftEnd, rightStart];
  let segments: ReadonlyArray<readonly [number, number]>;
  if (movingStart >= leftEnd - slack && movingEnd <= rightStart + slack) {
    // Between the pair: the two gaps on either side of the moving box.
    segments = [
      [leftEnd, movingStart],
      [movingEnd, rightStart],
    ];
  } else if (movingStart >= axisEnd(rightCandidate.bounds, axis) - slack) {
    // After the pair: reference gap first, then the new gap that matches it.
    segments = [reference, [axisEnd(rightCandidate.bounds, axis), movingStart]];
  } else if (movingEnd <= axisStart(left.bounds, axis) + slack) {
    // Before the pair.
    segments = [reference, [movingEnd, axisStart(left.bounds, axis)]];
  } else {
    segments = [reference];
  }

  return segments
    .filter(([from, to]) => to - from > slack)
    .map(([from, to]) => ({
      axis,
      position: cross,
      spanStart: from,
      spanEnd: to,
      sourceId: plan.left,
      sourceAnchor: 'end' as const,
      movingAnchor: 'start' as const,
      kind: 'spacing' as const,
      label: (to - from).toFixed(1),
      preview,
      spacing: { axis, start: from, end: to, cross, left: plan.left, right: plan.right },
    }));
}

/**
 * Snaps a proposed world translation to the nearest stationary edge/centre.
 *
 * Only AABBs participate, never the unrotated local box: a rotated object
 * therefore snaps by the actual visible world edge. The returned delta is
 * still a world translation, so the caller can convert it into each selected
 * node's parent space before writing positions. Shift axis-lock is explicit
 * and prevents the guide solver from reintroducing motion on the locked axis.
 */
export function snapMove(
  nodes: NodeMap,
  movingIds: readonly NodeId[],
  proposedDelta: Vec2,
  options: SnapMoveOptions,
): SnapMoveResult {
  if (options.snapEnabled === false) {
    return { delta: proposedDelta, guides: [], snappedX: false, snappedY: false, drivingMatches: {} };
  }
  const moving =
    options.movingBounds === undefined
      ? movingBounds(nodes, movingIds)
      : options.movingBounds;
  if (moving === null) {
    return { delta: proposedDelta, guides: [], snappedX: false, snappedY: false, drivingMatches: {} };
  }

  const zoom = Number.isFinite(options.zoom) && options.zoom > 0 ? options.zoom : 1;
  const baseThresholdPx =
    Number.isFinite(options.thresholdPx) && (options.thresholdPx ?? 0) >= 0
      ? options.thresholdPx ?? SMART_GUIDE_THRESHOLD_PX
      : SMART_GUIDE_THRESHOLD_PX;
  const context =
    options.context !== undefined
      ? options.context
      : buildMoveSnapContext(
          nodes,
          movingIds,
          options.artboardIds ?? [],
          moving,
          options.candidateIds,
        );
  const viewport = options.viewport;
  // Adaptive dense-canvas radius: when many objects crowd the visible
  // viewport, gently tighten the grab radius (6 -> 5 -> 4px) and sticky exit
  // factor so dragging feels crisp instead of trapped in wet glue.
  const { visibleLocalCount, spacingCandidates } = getViewportSlice(context, viewport);
  const adaptiveThresholdPx =
    viewport !== undefined && options.thresholdPx === undefined
      ? visibleLocalCount > 60
        ? Math.min(baseThresholdPx, 4)
        : visibleLocalCount > 24
          ? Math.min(baseThresholdPx, 5)
          : baseThresholdPx
      : baseThresholdPx;
  const requestedGuideThresholdPx =
    Number.isFinite(options.guideThresholdPx) &&
    (options.guideThresholdPx ?? 0) >= adaptiveThresholdPx
      ? options.guideThresholdPx ?? SMART_GUIDE_FIELD_PX
      : Math.max(SMART_GUIDE_FIELD_PX, adaptiveThresholdPx);
  const guideThresholdPx = Math.min(requestedGuideThresholdPx, adaptiveThresholdPx);
  const threshold = adaptiveThresholdPx / zoom;
  const guideThreshold = guideThresholdPx / zoom;

  const allowX = options.lockedAxis !== 'y';
  const allowY = options.lockedAxis !== 'x';
  // Hysteresis: keep 2x exit default when viewport is omitted (backwards
  // compatible), and use a crisp 1.25x–1.35x release when viewport is active
  // so guides lock cleanly without feeling sticky when nudging away.
  const defaultExitFactor =
    viewport === undefined ? 2 : visibleLocalCount > 24 ? 1.25 : 1.35;
  const requestedExitPx =
    Number.isFinite(options.stickyExitPx) && (options.stickyExitPx ?? 0) >= adaptiveThresholdPx
      ? options.stickyExitPx ?? adaptiveThresholdPx * defaultExitFactor
      : adaptiveThresholdPx * defaultExitFactor;
  const exitThreshold = requestedExitPx / zoom;
  let delta = { ...proposedDelta };
  const xStickyRaw = allowX
    ? stickyMatchForAxis(
        'x',
        moving,
        proposedDelta.x,
        context,
        options.stickyMatches?.x,
        exitThreshold,
        viewport,
      )
    : null;
  const yStickyRaw = allowY
    ? stickyMatchForAxis(
        'y',
        moving,
        proposedDelta.y,
        context,
        options.stickyMatches?.y,
        exitThreshold,
        viewport,
      )
    : null;
  // v65.0 closer-target sticky preemption: while pulling away from a sticky
  // guide (past 85% of the snap radius), if the pointer lands directly onto a
  // different guide strictly closer (<= 65% of radius and < half the sticky
  // drift), hand off cleanly instead of pulling backward to the old guide.
  const resolveStickyOrBest = (
    axis: SnapAxis,
    sticky: Match | null,
    proposedAxis: number,
    proposedCross: number,
  ): { readonly match: Match | null; readonly heldSticky: boolean } => {
    if (sticky === null) {
      return {
        match: bestMatchForAxisIndexed(
          axis,
          moving,
          proposedAxis,
          context,
          guideThreshold,
          zoom,
          proposedCross,
          viewport,
        ),
        heldSticky: false,
      };
    }
    if (viewport !== undefined && sticky.distance > threshold * 0.85) {
      const fresh = bestMatchForAxisIndexed(
        axis,
        moving,
        proposedAxis,
        context,
        guideThreshold,
        zoom,
        proposedCross,
        viewport,
      );
      if (
        fresh !== null &&
        (fresh.candidate.id !== sticky.candidate.id ||
          fresh.sourceAnchor !== sticky.sourceAnchor ||
          fresh.movingAnchor !== sticky.movingAnchor) &&
        fresh.distance <= threshold * 0.65 &&
        fresh.distance < sticky.distance * 0.5
      ) {
        return { match: fresh, heldSticky: false };
      }
    }
    return { match: sticky, heldSticky: true };
  };
  const xResolved = allowX
    ? resolveStickyOrBest('x', xStickyRaw, proposedDelta.x, proposedDelta.y)
    : { match: null, heldSticky: false };
  const yResolved = allowY
    ? resolveStickyOrBest('y', yStickyRaw, proposedDelta.y, proposedDelta.x)
    : { match: null, heldSticky: false };
  const xMatch = xResolved.match;
  const yMatch = yResolved.match;
  const xSticky = xResolved.heldSticky ? xStickyRaw : null;
  const ySticky = yResolved.heldSticky ? yStickyRaw : null;

  const xStickySpacingPair =
    options.stickyMatches?.x?.spacingRightId !== undefined
      ? { left: options.stickyMatches.x.candidateId, right: options.stickyMatches.x.spacingRightId }
      : undefined;
  const yStickySpacingPair =
    options.stickyMatches?.y?.spacingRightId !== undefined
      ? { left: options.stickyMatches.y.candidateId, right: options.stickyMatches.y.spacingRightId }
      : undefined;

  // Apply alignment deltas first so spacing on the perpendicular axis sees the
  // post-alignment cross-axis band.
  if (xMatch !== null) {
    delta = {
      ...delta,
      x: magneticDelta(
        'x',
        moving,
        proposedDelta,
        xMatch,
        xSticky !== null ? exitThreshold : threshold,
        guideThreshold,
      ),
    };
  }
  if (yMatch !== null) {
    delta = {
      ...delta,
      y: magneticDelta(
        'y',
        moving,
        proposedDelta,
        yMatch,
        ySticky !== null ? exitThreshold : threshold,
        guideThreshold,
      ),
    };
  }

  // Alignment has priority. Spacing is considered only on an axis with no
  // alignment match in the shared guide field, using the aligned cross-axis delta.
  const movingForXSpacing = translate(moving, { x: proposedDelta.x, y: delta.y });
  const movingForYSpacing = translate(moving, { x: delta.x, y: proposedDelta.y });

  const xSpacing =
    xMatch === null && allowX
      ? planSpacing(movingForXSpacing, 'x', spacingCandidates, guideThreshold, {
          ...(xStickySpacingPair === undefined ? {} : { stickyPair: xStickySpacingPair }),
          stickyExitThreshold: exitThreshold,
          ...(viewport === undefined ? {} : { viewport }),
        })
      : null;
  const ySpacing =
    yMatch === null && allowY
      ? planSpacing(movingForYSpacing, 'y', spacingCandidates, guideThreshold, {
          ...(yStickySpacingPair === undefined ? {} : { stickyPair: yStickySpacingPair }),
          stickyExitThreshold: exitThreshold,
          ...(viewport === undefined ? {} : { viewport }),
        })
      : null;

  const xSpacingActiveThreshold =
    xSpacing !== null &&
    xStickySpacingPair !== undefined &&
    xSpacing.left === xStickySpacingPair.left &&
    xSpacing.right === xStickySpacingPair.right
      ? exitThreshold
      : threshold;
  const ySpacingActiveThreshold =
    ySpacing !== null &&
    yStickySpacingPair !== undefined &&
    ySpacing.left === yStickySpacingPair.left &&
    ySpacing.right === yStickySpacingPair.right
      ? exitThreshold
      : threshold;

  const xSpacingDistance =
    xSpacing === null ? Number.POSITIVE_INFINITY : Math.abs(xSpacing.target - movingForXSpacing.x);
  const ySpacingDistance =
    ySpacing === null ? Number.POSITIVE_INFINITY : Math.abs(ySpacing.target - movingForYSpacing.y);

  if (xMatch === null && xSpacing !== null && xSpacingDistance <= xSpacingActiveThreshold) {
    delta = {
      ...delta,
      x: proposedDelta.x + xSpacing.target - movingForXSpacing.x,
    };
  }
  if (yMatch === null && ySpacing !== null && ySpacingDistance <= ySpacingActiveThreshold) {
    delta = {
      ...delta,
      y: proposedDelta.y + ySpacing.target - movingForYSpacing.y,
    };
  }

  const alignmentGuides = [
    ...allGuideMatchesIndexed(
      moving,
      delta,
      context,
      EXACT_GUIDE_EPSILON,
      allowX && xMatch !== null,
      allowY && yMatch !== null,
      xMatch,
      yMatch,
      viewport,
    ),
  ]
    .sort((a, b) => frameLikeKindRank(b.match.candidate.kind) - frameLikeKindRank(a.match.candidate.kind))
    .map(({ axis, match }) => makeGuide(axis, moving, delta, match, false, zoom));
  const spacingGuides: SmartGuide[] = [
    ...(xSpacing === null
      ? []
      : makeSpacingGuides(
          moving,
          delta,
          xSpacing,
          context.candidates,
          xSpacingDistance > xSpacingActiveThreshold,
          context.byId,
        )),
    ...(ySpacing === null
      ? []
      : makeSpacingGuides(
          moving,
          delta,
          ySpacing,
          context.candidates,
          ySpacingDistance > ySpacingActiveThreshold,
          context.byId,
        )),
  ];

  const drivingX: SnapMatchKey | undefined = !allowX
    ? undefined
    : xMatch !== null
      ? {
          candidateId: xMatch.candidate.id,
          movingAnchor: xMatch.movingAnchor,
          sourceAnchor: xMatch.sourceAnchor,
        }
      : xSpacing !== null && xSpacingDistance <= xSpacingActiveThreshold
        ? {
            candidateId: xSpacing.left,
            movingAnchor: 'start',
            sourceAnchor: 'end',
            spacingRightId: xSpacing.right,
          }
        : undefined;

  const drivingY: SnapMatchKey | undefined = !allowY
    ? undefined
    : yMatch !== null
      ? {
          candidateId: yMatch.candidate.id,
          movingAnchor: yMatch.movingAnchor,
          sourceAnchor: yMatch.sourceAnchor,
        }
      : ySpacing !== null && ySpacingDistance <= ySpacingActiveThreshold
        ? {
            candidateId: ySpacing.left,
            movingAnchor: 'start',
            sourceAnchor: 'end',
            spacingRightId: ySpacing.right,
          }
        : undefined;

  return {
    delta,
    guides: [...mergeAlignmentGuides(alignmentGuides), ...spacingGuides],
    snappedX:
      (xMatch !== null && xMatch.distance <= (xSticky !== null ? exitThreshold : threshold)) ||
      xSpacingDistance <= xSpacingActiveThreshold,
    snappedY:
      (yMatch !== null && yMatch.distance <= (ySticky !== null ? exitThreshold : threshold)) ||
      ySpacingDistance <= ySpacingActiveThreshold,
    drivingMatches: {
      ...(drivingX === undefined ? {} : { x: drivingX }),
      ...(drivingY === undefined ? {} : { y: drivingY }),
    },
  };
}

/** Options for a creation preview. Creation has no document id yet, so the
 * parent supplies the Artboard context while the proposed rectangle supplies
 * the visual world bounds. */
export type SnapCreateOptions = Omit<SnapMoveOptions, 'movingBounds' | 'lockedAxis'> & {
  readonly parentId: NodeId;
};

/**
 * Applies the same exact-only guide field to a shape that is being created.
 * When `options.context` is supplied (via `buildCreateSnapContext`), skips
 * cloning `nodes` and runs in O(log N) per pointer move.
 */
export function snapCreate(
  nodes: NodeMap,
  movingBounds: Rect,
  options: SnapCreateOptions,
): SnapMoveResult {
  if (options.context !== undefined) {
    return snapMove(nodes, [], { x: 0, y: 0 }, {
      ...options,
      lockedAxis: null,
      movingBounds,
    });
  }
  let virtualId = '__smartguide_creation__';
  let suffix = 2;
  while (nodes[virtualId] !== undefined) {
    virtualId = `__smartguide_creation__${suffix}`;
    suffix += 1;
  }
  const virtual = createRect({
    id: virtualId,
    parent: options.parentId,
    position: { x: 0, y: 0 },
    size: { width: Math.max(1, movingBounds.width), height: Math.max(1, movingBounds.height) },
  });
  const scopedNodes: NodeMap = { ...nodes, [virtualId]: virtual };
  return snapMove(scopedNodes, [virtualId], { x: 0, y: 0 }, {
    ...options,
    lockedAxis: null,
    movingBounds,
  });
}

export interface SnapCreateRectResult {
  readonly rect: Rect;
  readonly guides: readonly SmartGuide[];
  readonly snappedX: boolean;
  readonly snappedY: boolean;
  readonly drivingMatches: { readonly x?: SnapMatchKey; readonly y?: SnapMatchKey };
}

/**
 * v65.0 Figma-style edge-pinned creation snapping: keeps the drag start corner
 * (`anchorWorld`) fixed while snapping ONLY the active dragging corner edges
 * to visible sibling/parent/artboard alignment anchors. Falls back to
 * whole-box `snapCreate` for centered (`Alt`) or square-locked (`Shift`) drags
 * so proportional geometry stays exact.
 */
export function snapCreateRect(
  nodes: NodeMap,
  anchorWorld: Vec2,
  cursorWorld: Vec2,
  proposedRect: Rect,
  modifiers: { readonly square: boolean; readonly centered: boolean },
  options: SnapCreateOptions,
): SnapCreateRectResult {
  if (options.snapEnabled === false) {
    return {
      rect: proposedRect,
      guides: [],
      snappedX: false,
      snappedY: false,
      drivingMatches: {},
    };
  }
  if (modifiers.centered || modifiers.square) {
    const res = snapCreate(nodes, proposedRect, options);
    return {
      rect: translate(proposedRect, res.delta),
      guides: res.guides,
      snappedX: res.snappedX,
      snappedY: res.snappedY,
      drivingMatches: res.drivingMatches,
    };
  }
  const zoom = Number.isFinite(options.zoom) && options.zoom > 0 ? options.zoom : 1;
  const baseThresholdPx =
    Number.isFinite(options.thresholdPx) && (options.thresholdPx ?? 0) >= 0
      ? options.thresholdPx ?? SMART_GUIDE_THRESHOLD_PX
      : SMART_GUIDE_THRESHOLD_PX;
  const context =
    options.context !== undefined
      ? options.context
      : buildCreateSnapContext(nodes, options.parentId, options.artboardIds ?? [], options.candidateIds);
  const viewport = options.viewport;
  const { visibleLocalCount } = getViewportSlice(context, viewport);
  const adaptiveThresholdPx =
    viewport !== undefined && options.thresholdPx === undefined
      ? visibleLocalCount > 60
        ? Math.min(baseThresholdPx, 4)
        : visibleLocalCount > 24
          ? Math.min(baseThresholdPx, 5)
          : baseThresholdPx
      : baseThresholdPx;
  const threshold = adaptiveThresholdPx / zoom;
  const defaultExitFactor =
    viewport === undefined ? 2 : visibleLocalCount > 24 ? 1.25 : 1.35;
  const exitThreshold =
    (Number.isFinite(options.stickyExitPx) && (options.stickyExitPx ?? 0) >= adaptiveThresholdPx
      ? options.stickyExitPx ?? adaptiveThresholdPx * defaultExitFactor
      : adaptiveThresholdPx * defaultExitFactor) / zoom;

  const movingXAnchor: SnapAnchor = cursorWorld.x >= anchorWorld.x ? 'end' : 'start';
  const movingYAnchor: SnapAnchor = cursorWorld.y >= anchorWorld.y ? 'end' : 'start';

  const findEdgeMatch = (
    axis: SnapAxis,
    movingAnchor: SnapAnchor,
    stickyKey: SnapMatchKey | undefined,
  ): Match | null => {
    const anchors = axis === 'x' ? context.xAnchors : context.yAnchors;
    if (anchors.length === 0) return null;
    const movingPos = anchor(proposedRect, axis, movingAnchor);
    let sticky: Match | null = null;
    if (stickyKey !== undefined && stickyKey.movingAnchor === movingAnchor && stickyKey.spacingRightId === undefined) {
      const cand = context.byId.get(stickyKey.candidateId);
      if (cand !== undefined && (isFrameLikeCandidate(cand) || intersectsViewport(cand.bounds, viewport))) {
        sticky = matchForAnchorPair(axis, proposedRect, 0, cand, movingAnchor, stickyKey.sourceAnchor, exitThreshold);
      }
    }
    const searchBest = (): Match | null => {
      let best: Match | null = null;
      let bestScore = Number.POSITIVE_INFINITY;
      let bestCrossGap = Number.POSITIVE_INFINITY;
      const lo = lowerBoundAnchors(anchors, movingPos - threshold - 1e-9);
      const hiBound = movingPos + threshold + 1e-9;
      for (let i = lo; i < anchors.length; i += 1) {
        const entry = anchors[i];
        if (entry === undefined || entry.position > hiBound) break;
        const cand = entry.candidate;
        const frameLike = isFrameLikeCandidate(cand);
        if (frameLike && entry.sourceAnchor !== movingAnchor && entry.sourceAnchor !== 'center') continue;
        if (!frameLike && !intersectsViewport(cand.bounds, viewport)) continue;
        const dist = Math.abs(entry.position - movingPos);
        if (dist > threshold) continue;
        const crossGap = frameLike ? 0 : crossGapBetween(proposedRect, cand.bounds, axis);
        const score = proximityAdjustedScore(dist, crossGap, threshold, zoom, frameLike);
        const isBetter =
          best === null ||
          score < bestScore - 1e-9 ||
          (Math.abs(score - bestScore) <= 1e-9 &&
            frameLikeKindRank(cand.kind) > frameLikeKindRank(best.candidate.kind)) ||
          (Math.abs(score - bestScore) <= 1e-9 &&
            cand.kind === best.candidate.kind &&
            cand.isSibling !== best.candidate.isSibling &&
            cand.isSibling) ||
          (Math.abs(score - bestScore) <= 1e-9 &&
            cand.kind === best.candidate.kind &&
            cand.isSibling === best.candidate.isSibling &&
            crossGap < bestCrossGap - 1e-9);
        if (isBetter) {
          best = { distance: dist, candidate: cand, sourceAnchor: entry.sourceAnchor, movingAnchor, position: entry.position };
          bestScore = score;
          bestCrossGap = crossGap;
        }
      }
      return best;
    };
    if (sticky !== null) {
      if (sticky.distance > threshold * 0.85) {
        const fresh = searchBest();
        if (
          fresh !== null &&
          (fresh.candidate.id !== sticky.candidate.id || fresh.sourceAnchor !== sticky.sourceAnchor) &&
          fresh.distance <= threshold * 0.65 &&
          fresh.distance < sticky.distance * 0.5
        ) {
          return fresh;
        }
      }
      return sticky;
    }
    return searchBest();
  };

  const xMatch = findEdgeMatch('x', movingXAnchor, options.stickyMatches?.x);
  const yMatch = findEdgeMatch('y', movingYAnchor, options.stickyMatches?.y);

  let left = proposedRect.x;
  let rightEdge = right(proposedRect);
  let top = proposedRect.y;
  let bottomEdge = bottom(proposedRect);

  if (xMatch !== null) {
    if (movingXAnchor === 'end') {
      if (xMatch.position > left + 1) rightEdge = xMatch.position;
    } else if (xMatch.position < rightEdge - 1) {
      left = xMatch.position;
    }
  }
  if (yMatch !== null) {
    if (movingYAnchor === 'end') {
      if (yMatch.position > top + 1) bottomEdge = yMatch.position;
    } else if (yMatch.position < bottomEdge - 1) {
      top = yMatch.position;
    }
  }

  const finalRect: Rect = {
    x: left,
    y: top,
    width: Math.max(1, rightEdge - left),
    height: Math.max(1, bottomEdge - top),
  };

  const rawGuides: SmartGuide[] = [];
  if (xMatch !== null) rawGuides.push(makeGuide('x', finalRect, { x: 0, y: 0 }, xMatch, false, zoom));
  if (yMatch !== null) rawGuides.push(makeGuide('y', finalRect, { x: 0, y: 0 }, yMatch, false, zoom));

  return {
    rect: finalRect,
    guides: mergeAlignmentGuides(rawGuides),
    snappedX: xMatch !== null,
    snappedY: yMatch !== null,
    drivingMatches: {
      ...(xMatch === null
        ? {}
        : {
            x: {
              candidateId: xMatch.candidate.id,
              movingAnchor: xMatch.movingAnchor,
              sourceAnchor: xMatch.sourceAnchor,
            },
          }),
      ...(yMatch === null
        ? {}
        : {
            y: {
              candidateId: yMatch.candidate.id,
              movingAnchor: yMatch.movingAnchor,
              sourceAnchor: yMatch.sourceAnchor,
            },
          }),
    },
  };
}

export interface SnapCreateLineOptions extends SnapCreateOptions {
  /** The line's thickness — its ink box is exactly one stroke tall. */
  readonly strokeWidth: number;
  /** Parent-local → world, for the draft's endpoints (root is identity). */
  readonly toWorld: (point: Vec2) => Vec2;
  /** World → parent-local, to place the corrected segment back. */
  readonly toLocal: (point: Vec2) => Vec2;
}

export interface SnapCreateLineResult {
  /** The corrected parent-local frame; equals the draft when free. */
  readonly frame: LineFrame;
  /** World translation the field applied (zero when nothing snapped). */
  readonly delta: Vec2;
  readonly guides: readonly SmartGuide[];
  readonly snappedX: boolean;
  readonly snappedY: boolean;
  readonly drivingMatches?: { readonly x?: SnapMatchKey; readonly y?: SnapMatchKey };
}

/**
 * Applies the Move field to a line that is being drawn.
 */
export function snapCreateLine(
  nodes: NodeMap,
  draft: LineFrame,
  options: SnapCreateLineOptions,
): SnapCreateLineResult {
  const { strokeWidth, toWorld, toLocal, ...createOptions } = options;
  if (createOptions.snapEnabled === false) {
    return {
      frame: draft,
      delta: { x: 0, y: 0 },
      guides: [],
      snappedX: false,
      snappedY: false,
    };
  }
  const [aLocal, bLocal] = lineSegmentEndpoints(draft);
  const a = toWorld(aLocal);
  const b = toWorld(bLocal);
  const halfStroke = strokeWidth / 2;
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  // Butt caps: the ink is the segment's rectangle, so its world corners are
  // the endpoints offset ± half the stroke along the unit normal. A
  // degenerate click has no direction; its one-pixel box stands axial.
  const direction =
    length === 0 ? { x: 1, y: 0 } : { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
  const nx = -direction.y * halfStroke;
  const ny = direction.x * halfStroke;
  const xs = [a.x + nx, a.x - nx, b.x + nx, b.x - nx];
  const ys = [a.y + ny, a.y - ny, b.y + ny, b.y - ny];
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const snap = snapCreate(
    nodes,
    { x: minX, y: minY, width: Math.max(...xs) - minX, height: Math.max(...ys) - minY },
    createOptions,
  );
  return {
    frame: lineFrame(
      toLocal({ x: a.x + snap.delta.x, y: a.y + snap.delta.y }),
      toLocal({ x: b.x + snap.delta.x, y: b.y + snap.delta.y }),
      strokeWidth,
    ),
    delta: snap.delta,
    guides: snap.guides,
    snappedX: snap.snappedX,
    snappedY: snap.snappedY,
  };
}

export interface SnapLineEndpointOptions
  extends Omit<SnapMoveOptions, 'movingBounds' | 'lockedAxis'> {
  /** The dragged node — its geometry is excluded unless `selfPathId` opts in. */
  readonly excludeIds: readonly NodeId[];
  /**
   * Optional path whose own AABB and other anchor points are valid guides.
   * The active point is still excluded by `selfPathPointIndex`; this lets
   * Node Edit align a point inside its current vector instead of only against
   * unrelated world objects.
   */
  readonly selfPathId?: NodeId;
  readonly selfPathPointIndex?: number;
  /**
   * Optional additional world points (such as earlier vertices of an active
   * Pen tool draft) that should attract the moving point with endpoint priority.
   */
  readonly extraPoints?: readonly { readonly point: Vec2; readonly sourceId?: NodeId }[];
}

export interface SnapLineEndpointResult {
  /** World correction for the dragged endpoint (zero when free). */
  readonly delta: Vec2;
  readonly guides: readonly SmartGuide[];
  readonly snappedX: boolean;
  readonly snappedY: boolean;
  readonly drivingMatches?: { readonly x?: SnapMatchKey; readonly y?: SnapMatchKey };
}

/** Which AABB anchor a coordinate sits on, for guide metadata. */
function anchorKindAt(bounds: Rect, axis: SnapAxis, value: number): SnapAnchor {
  const eps = 1e-6;
  if (Math.abs(value - anchor(bounds, axis, 'start')) <= eps) return 'start';
  if (Math.abs(value - anchor(bounds, axis, 'end')) <= eps) return 'end';
  return 'center';
}

interface PointMatch {
  readonly distance: number;
  readonly candidate: Candidate;
  readonly position: number;
  readonly sourceAnchor: SnapAnchor;
  readonly worldPoint: Vec2;
}

/**
 * Nearest sibling line endpoint inside the field on one axis.
 */
function bestEndpointMatchForAxis(
  nodes: NodeMap,
  axis: SnapAxis,
  point: Rect,
  candidates: readonly Candidate[],
  threshold: number,
  viewport: Rect | undefined,
): PointMatch | null {
  let best: PointMatch | null = null;
  let bestEuclidean = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    if (isFrameLikeCandidate(candidate)) continue;
    if (!intersectsViewport(candidate.bounds, viewport)) continue;
    if (nodes[candidate.id]?.type !== 'line') continue;
    const ends = lineEndpointWorldPositions(nodes, candidate.id);
    if (ends === null) continue;
    const moving = axis === 'x' ? point.x : point.y;
    for (const endpoint of LINE_ENDPOINTS) {
      const world = ends[endpoint];
      const position = axis === 'x' ? world.x : world.y;
      const distance = Math.abs(position - moving);
      if (distance > threshold) continue;
      const euclidean = Math.hypot(world.x - point.x, world.y - point.y);
      if (
        best === null ||
        distance < best.distance - 1e-9 ||
        (Math.abs(distance - best.distance) <= 1e-9 && euclidean < bestEuclidean - 1e-9)
      ) {
        best = {
          distance,
          candidate,
          position,
          sourceAnchor: anchorKindAt(candidate.bounds, axis, position),
          worldPoint: world,
        };
        bestEuclidean = euclidean;
      }
    }
  }
  return best;
}

function bestPathPointMatchForAxis(
  nodes: NodeMap,
  axis: SnapAxis,
  point: Rect,
  candidates: readonly Candidate[],
  threshold: number,
  viewport: Rect | undefined,
  selfPathId?: NodeId,
  selfPathPointIndex?: number,
): PointMatch | null {
  let best: PointMatch | null = null;
  let bestEuclidean = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    if (candidate.kind === 'artboard' || nodes[candidate.id]?.type !== 'path') continue;
    if (candidate.id !== selfPathId && !intersectsViewport(candidate.bounds, viewport)) continue;
    for (const handle of pathHandlePositions(nodes, candidate.id)) {
      if (handle.kind !== 'point') continue;
      if (candidate.id === selfPathId && handle.index === selfPathPointIndex) continue;
      const position = axis === 'x' ? handle.world.x : handle.world.y;
      const moving = axis === 'x' ? point.x : point.y;
      const distance = Math.abs(position - moving);
      if (distance > threshold) continue;
      const euclidean = Math.hypot(handle.world.x - point.x, handle.world.y - point.y);
      if (
        best === null ||
        distance < best.distance - 1e-9 ||
        (Math.abs(distance - best.distance) <= 1e-9 && euclidean < bestEuclidean - 1e-9)
      ) {
        best = {
          distance,
          candidate,
          position,
          sourceAnchor: anchorKindAt(candidate.bounds, axis, position),
          worldPoint: handle.world,
        };
        bestEuclidean = euclidean;
      }
    }
  }
  return best;
}

function bestExtraPointMatchForAxis(
  axis: SnapAxis,
  point: Rect,
  extraPoints: readonly { readonly point: Vec2; readonly sourceId?: NodeId }[] | undefined,
  threshold: number,
): PointMatch | null {
  if (extraPoints === undefined || extraPoints.length === 0) return null;
  let best: PointMatch | null = null;
  let bestEuclidean = Number.POSITIVE_INFINITY;
  const moving = axis === 'x' ? point.x : point.y;
  for (const [index, entry] of extraPoints.entries()) {
    const world = entry.point;
    const position = axis === 'x' ? world.x : world.y;
    const distance = Math.abs(position - moving);
    if (distance > threshold) continue;
    const euclidean = Math.hypot(world.x - point.x, world.y - point.y);
    const id = entry.sourceId ?? (`__pen_point_${index}__` as NodeId);
    const candidate: Candidate = {
      id,
      bounds: { x: world.x, y: world.y, width: 0, height: 0 },
      kind: 'local',
      isSibling: true,
      order: -1000 + index,
    };
    if (
      best === null ||
      distance < best.distance - 1e-9 ||
      (Math.abs(distance - best.distance) <= 1e-9 && euclidean < bestEuclidean - 1e-9)
    ) {
      best = {
        distance,
        candidate,
        position,
        sourceAnchor: 'center',
        worldPoint: world,
      };
      bestEuclidean = euclidean;
    }
  }
  return best;
}

function endpointMatchAsMatch(match: PointMatch): Match {
  return {
    distance: match.distance,
    candidate: match.candidate,
    sourceAnchor: match.sourceAnchor,
    movingAnchor: 'center',
    position: match.position,
  };
}

/**
 * Applies the Move field to a line endpoint, vector path node/handle, or pen
 * cursor that is being dragged/moved.
 */
export function snapLineEndpointDrag(
  nodes: NodeMap,
  movingPoint: Vec2,
  options: SnapLineEndpointOptions,
): SnapLineEndpointResult {
  if (options.snapEnabled === false) {
    return { delta: { x: 0, y: 0 }, guides: [], snappedX: false, snappedY: false };
  }
  const zoom = Number.isFinite(options.zoom) && options.zoom > 0 ? options.zoom : 1;
  const thresholdPx =
    Number.isFinite(options.thresholdPx) && (options.thresholdPx ?? 0) >= 0
      ? options.thresholdPx ?? SMART_GUIDE_THRESHOLD_PX
      : SMART_GUIDE_THRESHOLD_PX;
  const threshold = thresholdPx / zoom;
  const requestedExitPx =
    Number.isFinite(options.stickyExitPx) && (options.stickyExitPx ?? 0) >= thresholdPx
      ? options.stickyExitPx ?? thresholdPx * 2
      : thresholdPx * 2;
  const exitThreshold = requestedExitPx / zoom;
  const viewport = options.viewport;
  const point: Rect = { x: movingPoint.x, y: movingPoint.y, width: 0, height: 0 };

  let context: SnapMoveContext;
  if (options.context !== undefined && options.selfPathId === undefined) {
    context = options.context;
  } else {
    const moving = new Set<NodeId>();
    for (const id of options.excludeIds) {
      for (const member of descendantsOf(nodes, id, true)) moving.add(member);
    }
    const baseIds = options.candidateIds ?? (Object.keys(nodes) as NodeId[]);
    const ids =
      options.selfPathId !== undefined && !baseIds.includes(options.selfPathId)
        ? [...baseIds, options.selfPathId]
        : baseIds;
    const allowedMovingIds =
      options.selfPathId === undefined ? undefined : new Set<NodeId>([options.selfPathId]);
    const movingParents = new Set<NodeId>();
    for (const id of options.excludeIds) {
      const p = nodes[id]?.parent ?? null;
      if (p !== null) movingParents.add(p);
    }
    const built = candidatesFor(
      nodes,
      moving,
      ids,
      options.artboardIds ?? [],
      null,
      allowedMovingIds,
      directParentGuideIds(nodes, options.excludeIds),
      movingParents,
    );
    context = buildContextFromCandidates(built);
  }
  const candidates = context.candidates;

  const xSticky = stickyMatchForAxis(
    'x',
    point,
    0,
    context,
    options.stickyMatches?.x,
    exitThreshold,
    viewport,
  );
  const ySticky = stickyMatchForAxis(
    'y',
    point,
    0,
    context,
    options.stickyMatches?.y,
    exitThreshold,
    viewport,
  );

  const xBox =
    xSticky ?? bestMatchForAxisIndexed('x', point, 0, context, threshold, zoom, 0, viewport);
  const yBox =
    ySticky ?? bestMatchForAxisIndexed('y', point, 0, context, threshold, zoom, 0, viewport);
  const xEndpoint = bestEndpointMatchForAxis(nodes, 'x', point, candidates, threshold, viewport);
  const yEndpoint = bestEndpointMatchForAxis(nodes, 'y', point, candidates, threshold, viewport);
  const xPathPoint = bestPathPointMatchForAxis(
    nodes,
    'x',
    point,
    candidates,
    threshold,
    viewport,
    options.selfPathId,
    options.selfPathPointIndex,
  );
  const yPathPoint = bestPathPointMatchForAxis(
    nodes,
    'y',
    point,
    candidates,
    threshold,
    viewport,
    options.selfPathId,
    options.selfPathPointIndex,
  );
  const xExtraPoint = bestExtraPointMatchForAxis('x', point, options.extraPoints, threshold);
  const yExtraPoint = bestExtraPointMatchForAxis('y', point, options.extraPoints, threshold);
  const xPoint = xEndpoint ?? xPathPoint ?? xExtraPoint;
  const yPoint = yEndpoint ?? yPathPoint ?? yExtraPoint;
  const xMatch = xPoint !== null ? endpointMatchAsMatch(xPoint) : xBox;
  const yMatch = yPoint !== null ? endpointMatchAsMatch(yPoint) : yBox;
  const xActiveThreshold = xPoint === null && xSticky !== null ? exitThreshold : threshold;
  const yActiveThreshold = yPoint === null && ySticky !== null ? exitThreshold : threshold;
  const delta = { x: 0, y: 0 };
  if (xMatch !== null) {
    delta.x = magneticDelta('x', point, { x: 0, y: 0 }, xMatch, xActiveThreshold, xActiveThreshold);
  }
  if (yMatch !== null) {
    delta.y = magneticDelta('y', point, { x: 0, y: 0 }, yMatch, yActiveThreshold, yActiveThreshold);
  }
  const rawGuides: SmartGuide[] = [];
  if (xPoint !== null) {
    rawGuides.push(makeGuide('x', point, delta, endpointMatchAsMatch(xPoint), false, zoom));
  } else if (xBox !== null) {
    rawGuides.push(makeGuide('x', point, delta, xBox, false, zoom));
  }
  if (yPoint !== null) {
    rawGuides.push(makeGuide('y', point, delta, endpointMatchAsMatch(yPoint), false, zoom));
  } else if (yBox !== null) {
    rawGuides.push(makeGuide('y', point, delta, yBox, false, zoom));
  }
  const guides = mergeAlignmentGuides(rawGuides);
  return {
    delta,
    guides,
    snappedX: xMatch !== null && xMatch.distance <= xActiveThreshold,
    snappedY: yMatch !== null && yMatch.distance <= yActiveThreshold,
  };
}

/**
 * Computes Figma-style Alt/Option distance measurement guides between a
 * selected bounding box (`sourceBounds`) and either a hovered target node's
 * bounds (`targetBounds`) or its enclosing container/artboard when hovering
 * inside a container (`isContainer = true`).
 *
 * Pure and side-effect-free: returns `SmartGuide[]` with `kind: 'spacing'`
 * so `paintSmartGuides` renders crisp red measurement lines, ticks, and white
 * pill labels plus highlights the measured target.
 */
export function measureDistanceGuides(
  sourceBounds: Rect,
  targetBounds: Rect,
  targetId: NodeId,
  options?: { readonly isContainer?: boolean; readonly sourceId?: NodeId },
): SmartGuide[] {
  const guides: SmartGuide[] = [];
  const srcId = options?.sourceId ?? ('__measure_source__' as NodeId);
  const eps = 1e-4;

  const formatDist = (val: number): string => {
    const rounded = Math.round(val * 10) / 10;
    return Number.isInteger(rounded) ? `${rounded}.0` : rounded.toFixed(1);
  };

  const makeMeasureSegment = (
    axis: SnapAxis,
    from: number,
    to: number,
    cross: number,
  ): SmartGuide | null => {
    const start = Math.min(from, to);
    const end = Math.max(from, to);
    if (end - start <= eps) return null;
    return {
      axis,
      position: cross,
      spanStart: start,
      spanEnd: end,
      sourceId: targetId,
      sourceAnchor: 'center',
      movingAnchor: 'center',
      kind: 'spacing',
      label: formatDist(end - start),
      preview: false,
      spacing: {
        axis,
        start,
        end,
        cross,
        left: srcId,
        right: targetId,
      },
    };
  };

  const srcCenterX = sourceBounds.x + sourceBounds.width / 2;
  const srcCenterY = sourceBounds.y + sourceBounds.height / 2;

  // Container mode: when `targetBounds` encloses `sourceBounds` (or is an
  // artboard/frame containing the selection), measure distances to all four
  // inner walls of the container.
  if (options?.isContainer === true || containsWithMargin(targetBounds, sourceBounds, 0.5)) {
    const leftGap = makeMeasureSegment('x', targetBounds.x, sourceBounds.x, srcCenterY);
    const rightGap = makeMeasureSegment('x', right(sourceBounds), right(targetBounds), srcCenterY);
    const topGap = makeMeasureSegment('y', targetBounds.y, sourceBounds.y, srcCenterX);
    const bottomGap = makeMeasureSegment('y', bottom(sourceBounds), bottom(targetBounds), srcCenterX);
    if (leftGap !== null) guides.push(leftGap);
    if (rightGap !== null) guides.push(rightGap);
    if (topGap !== null) guides.push(topGap);
    if (bottomGap !== null) guides.push(bottomGap);
    return guides;
  }

  // Sibling mode: measure horizontal and/or vertical gap between the two boxes.
  const overlapYStart = Math.max(sourceBounds.y, targetBounds.y);
  const overlapYEnd = Math.min(bottom(sourceBounds), bottom(targetBounds));
  const overlapXStart = Math.max(sourceBounds.x, targetBounds.x);
  const overlapXEnd = Math.min(right(sourceBounds), right(targetBounds));

  const crossY = overlapYStart <= overlapYEnd ? (overlapYStart + overlapYEnd) / 2 : srcCenterY;
  const crossX = overlapXStart <= overlapXEnd ? (overlapXStart + overlapXEnd) / 2 : srcCenterX;

  let hSegment: SmartGuide | null = null;
  if (right(sourceBounds) < targetBounds.x - eps) {
    hSegment = makeMeasureSegment('x', right(sourceBounds), targetBounds.x, crossY);
  } else if (right(targetBounds) < sourceBounds.x - eps) {
    hSegment = makeMeasureSegment('x', right(targetBounds), sourceBounds.x, crossY);
  }

  let vSegment: SmartGuide | null = null;
  if (bottom(sourceBounds) < targetBounds.y - eps) {
    vSegment = makeMeasureSegment('y', bottom(sourceBounds), targetBounds.y, crossX);
  } else if (bottom(targetBounds) < sourceBounds.y - eps) {
    vSegment = makeMeasureSegment('y', bottom(targetBounds), sourceBounds.y, crossX);
  }

  if (hSegment !== null) guides.push(hSegment);
  if (vSegment !== null) guides.push(vSegment);

  // Overlapping siblings (neither separated nor enclosing): measure edge-to-edge
  // offsets (left/right and top/bottom) so Alt-hovering overlapping layers still
  // gives Figma-grade spatial inspection instead of showing nothing.
  if (hSegment === null && vSegment === null) {
    const leftOffset = makeMeasureSegment('x', sourceBounds.x, targetBounds.x, crossY);
    const rightOffset = makeMeasureSegment('x', right(sourceBounds), right(targetBounds), crossY);
    const topOffset = makeMeasureSegment('y', sourceBounds.y, targetBounds.y, crossX);
    const bottomOffset = makeMeasureSegment('y', bottom(sourceBounds), bottom(targetBounds), crossX);
    if (leftOffset !== null) guides.push(leftOffset);
    if (rightOffset !== null) guides.push(rightOffset);
    if (topOffset !== null) guides.push(topOffset);
    if (bottomOffset !== null) guides.push(bottomOffset);
    return guides;
  }

  // When two boxes are diagonal (neither overlapping on X nor Y), connect the
  // non-overlapping projection with a dashed guide line to the target box so
  // the user sees what edge the perpendicular measurement lands on.
  if (hSegment !== null && overlapYStart > overlapYEnd) {
    const targetX = right(sourceBounds) < targetBounds.x ? targetBounds.x : right(targetBounds);
    const spanStart = Math.min(crossY, targetBounds.y);
    const spanEnd = Math.max(crossY, bottom(targetBounds));
    guides.push({
      axis: 'x',
      position: targetX,
      spanStart,
      spanEnd,
      sourceId: targetId,
      sourceAnchor: 'start',
      movingAnchor: 'end',
      kind: 'alignment',
      preview: true,
    });
  }
  if (vSegment !== null && overlapXStart > overlapXEnd) {
    const targetY = bottom(sourceBounds) < targetBounds.y ? targetBounds.y : bottom(targetBounds);
    const spanStart = Math.min(crossX, targetBounds.x);
    const spanEnd = Math.max(crossX, right(targetBounds));
    guides.push({
      axis: 'y',
      position: targetY,
      spanStart,
      spanEnd,
      sourceId: targetId,
      sourceAnchor: 'start',
      movingAnchor: 'end',
      kind: 'alignment',
      preview: true,
    });
  }

  return guides;
}

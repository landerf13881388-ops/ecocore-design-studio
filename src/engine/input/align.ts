import { applyToVector, invert } from '../math/matrix';
import type { Rect } from '../math/rect';
import { bottom, right, union } from '../math/rect';
import type { Vec2 } from '../math/vec2';
import type { NodeId } from '../scene/ids';
import type { NodeMap } from '../scene/scene';
import {
  descendantsOf,
  parentWorldMatrix,
  topLevelIds,
  worldBounds,
} from '../scene/scene';

/** The eight operations exposed by the alignment/distribution controls. */
export type AlignmentOperation =
  | 'align-left'
  | 'align-horizontal-center'
  | 'align-right'
  | 'align-top'
  | 'align-vertical-center'
  | 'align-bottom'
  | 'distribute-horizontal'
  | 'distribute-vertical';

/** One node's world-space move produced by an alignment plan. */
export interface AlignmentTarget {
  readonly id: NodeId;
  /** Bounds before the operation, in document/world space. */
  readonly bounds: Rect;
  /** Translation in document/world space. */
  readonly deltaWorld: Vec2;
  /** The node position to write back to the document store. */
  readonly position: Vec2;
  readonly changed: boolean;
}

/** Pure, inspectable result. The UI applies `targets[].position` in one transaction. */
export interface AlignmentPlan {
  readonly operation: AlignmentOperation;
  /** Eligible selection roots, in the selection's stable order. */
  readonly ids: readonly NodeId[];
  /** Union of the selected visual bounds. */
  readonly referenceBounds: Rect | null;
  readonly targets: readonly AlignmentTarget[];
}

const EPSILON = 1e-9;

/* ------------------------------------------------------------------------
 * v46 performance: per-commit memoization for large selections.
 *
 * A multi-select drag of hundreds of images re-rendered the Inspector and
 * the shell's command registry on every coalesced store commit, and each
 * render asked the alignment planner the same questions ~15 times over the
 * whole selection (8 align buttons + spacing feasibility + two spacing
 * readings + menu entries). Every answer walked the selection once per
 * question — `topLevelIds` ancestor walks, `isBlocked` lock walks and a
 * full world-matrix composition per root — which measured as the single
 * largest main-thread cost of a 690-image drag (frame p95 ≈ 183 ms).
 *
 * The document's node map is immutable: every commit swaps in a NEW map
 * object, so caching keyed by the map's identity is sound — one computation
 * per commit, shared by every caller reading that snapshot. A WeakMap lets
 * the cache die with the snapshot it belongs to. Selections smaller than
 * ALIGN_CACHE_MIN_IDS keep the pure uncached path, so tests and everyday
 * edits observe zero behavioural change.
 * ---------------------------------------------------------------------- */
const ALIGN_CACHE_MIN_IDS = 8;

interface AlignSnapshotCache {
  /** selection-key -> eligible roots, in the selection's own order. */
  readonly roots: Map<string, readonly NodeId[]>;
  /** node id -> visual bounds (null when the node paints nothing). */
  readonly bounds: Map<NodeId, Rect | null>;
  /** selection-key + operation -> feasibility. */
  readonly canPlan: Map<string, boolean>;
  /** selection-key -> spacing feasibility. */
  readonly canPlanSpacing: Map<string, boolean>;
  /** selection-key + axis -> spacing reading. */
  readonly spacing: Map<string, AlignmentSpacingReading | null>;
}

let alignSnapshotCaches = new WeakMap<NodeMap, AlignSnapshotCache>();

function alignCacheFor(nodes: NodeMap): AlignSnapshotCache {
  let cache = alignSnapshotCaches.get(nodes);
  if (cache === undefined) {
    cache = {
      roots: new Map(),
      bounds: new Map(),
      canPlan: new Map(),
      canPlanSpacing: new Map(),
      spacing: new Map(),
    };
    alignSnapshotCaches.set(nodes, cache);
  }
  return cache;
}

/** Cache key for a selection; null when too small to be worth caching. */
function alignSelectionKey(ids: readonly NodeId[]): string | null {
  return ids.length >= ALIGN_CACHE_MIN_IDS ? ids.join('\u0000') : null;
}

/** Test hook: drops every memoized snapshot (node maps are WeakMap keys). */
export function resetAlignmentCachesForTests(): void {
  // Nothing to clear by hand — the WeakMap releases entries with their node
  // map — but an explicit escape hatch keeps tests honest if they ever build
  // a >=8-id map in place.
  alignSnapshotCaches = new WeakMap();
}

/** Bounds read that prefers the snapshot cache when one is in play. */
function alignmentBoundsThrough(
  nodes: NodeMap,
  id: NodeId,
  cache: AlignSnapshotCache | null,
): Rect | null {
  if (cache === null) return alignmentBounds(nodes, id);
  if (cache.bounds.has(id)) return cache.bounds.get(id) ?? null;
  const bounds = alignmentBounds(nodes, id);
  cache.bounds.set(id, bounds);
  return bounds;
}

/**
 * Tolerance used to decide whether consecutive gaps read as "the same"
 * spacing. Sub-hundredth-of-a-pixel differences are float noise from
 * parent-space round-trips, not authored spacing.
 */
const SPACING_EPSILON = 0.01;

/** Axis for fixed-gap distribution (smart spacing). */
export type SpacingAxis = 'horizontal' | 'vertical';

/** Result of measuring the gaps between consecutive roots on one axis. */
export interface AlignmentSpacingReading {
  /** The gap between the first pair; also the common gap when `uniform`. */
  readonly value: number;
  /** True when every consecutive gap matches within tolerance. */
  readonly uniform: boolean;
}

/** Pure, inspectable plan for setting one exact gap between roots. */
export interface AlignmentSpacingPlan {
  readonly axis: SpacingAxis;
  readonly gap: number;
  /** Eligible selection roots, in the selection's stable order. */
  readonly ids: readonly NodeId[];
  readonly targets: readonly AlignmentTarget[];
}

/**
 * True when a selected root cannot be moved because it, or one of its
 * ancestors, is hidden or locked. A child of a selected frame is removed by
 * `topLevelIds` before this check, so the frame is the only thing moved.
 */
function isBlocked(nodes: NodeMap, id: NodeId): boolean {
  let current: NodeId | null = id;
  const seen = new Set<NodeId>();
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    const node: NodeMap[NodeId] | undefined = nodes[current];
    if (node === undefined || !node.visible || node.locked) return true;
    current = node.parent;
  }
  return false;
}

/**
 * Visual bounds a lone selected root aligns against: the parent frame's or
 * artboard's own bounds, or for a group parent the union of the group's
 * visible children. A root hanging directly off the document root has no
 * reference, so alignment stays disabled for it (Figma behaviour).
 */
export function alignmentReferenceBounds(nodes: NodeMap, id: NodeId): Rect | null {
  const node = nodes[id];
  if (node === undefined) return null;
  const parent = node.parent === null ? undefined : nodes[node.parent];
  if (parent === undefined) return null;
  // Frames and artboards always provide a reference. So does a group —
  // except the document root container (the one group without a parent),
  // whose children float freely like Figma's page level.
  if (parent.type === 'frame') return worldBounds(nodes, parent.id);
  if (parent.type === 'group' && parent.parent !== null) return alignmentBounds(nodes, parent.id);
  return null;
}

function collectAlignmentRootsLive(
  nodes: NodeMap,
  ids: readonly NodeId[],
  cache: AlignSnapshotCache | null,
): NodeId[] {
  const result: NodeId[] = [];
  const seen = new Set<NodeId>();
  for (const id of topLevelIds(nodes, ids)) {
    if (seen.has(id) || isBlocked(nodes, id)) continue;
    const bounds = alignmentBoundsThrough(nodes, id, cache);
    if (bounds === null) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

/**
 * Selection roots eligible for alignment. Groups are allowed — their visual
 * bounds come from their descendants — while hidden/locked subtrees are not.
 *
 * v46: for large selections the result is memoized per node-map snapshot so
 * one drag frame computes it once, not once per align button and menu entry.
 */
export function collectAlignmentRoots(nodes: NodeMap, ids: readonly NodeId[]): readonly NodeId[] {
  const key = alignSelectionKey(ids);
  if (key === null) return collectAlignmentRootsLive(nodes, ids, null);
  const cache = alignCacheFor(nodes);
  const cached = cache.roots.get(key);
  if (cached !== undefined) return cached;
  const roots = collectAlignmentRootsLive(nodes, ids, cache);
  cache.roots.set(key, roots);
  return roots;
}

/**
 * Visual world bounds used by alignment. Groups do not paint their factory
 * 100×100 placeholder box, so their real bounds are the union of visible
 * descendants. Every other node aligns by its own transformed AABB, including
 * rotated lines, text and shapes.
 */
export function alignmentBounds(nodes: NodeMap, id: NodeId): Rect | null {
  const node = nodes[id];
  if (node === undefined || !node.visible) return null;
  if (node.type !== 'group') return worldBounds(nodes, id);

  let result: Rect | null = null;
  for (const childId of descendantsOf(nodes, id)) {
    const child = nodes[childId];
    if (child === undefined || !child.visible || child.type === 'group') continue;
    const bounds = worldBounds(nodes, childId);
    if (bounds !== null) result = result === null ? bounds : union(result, bounds);
  }
  return result;
}

/** Union of the visual bounds of several alignment roots. */
export function alignmentBoundsOfMany(
  nodes: NodeMap,
  ids: readonly NodeId[],
): Rect | null {
  let result: Rect | null = null;
  for (const id of ids) {
    const bounds = alignmentBounds(nodes, id);
    if (bounds !== null) result = result === null ? bounds : union(result, bounds);
  }
  return result;
}

function localDeltaForWorldDelta(nodes: NodeMap, id: NodeId, delta: Vec2): Vec2 | null {
  const parent = parentWorldMatrix(nodes, id);
  const inverse = invert(parent);
  return inverse === null ? null : applyToVector(inverse, delta);
}

function movedPosition(nodes: NodeMap, id: NodeId, deltaWorld: Vec2): Vec2 | null {
  const node = nodes[id];
  if (node === undefined) return null;
  const localDelta = localDeltaForWorldDelta(nodes, id, deltaWorld);
  if (localDelta === null) return null;
  return {
    x: node.position.x + localDelta.x,
    y: node.position.y + localDelta.y,
  };
}

function same(a: number, b: number): boolean {
  return Math.abs(a - b) <= EPSILON;
}

interface Entry {
  readonly id: NodeId;
  readonly bounds: Rect;
  readonly order: number;
}

function horizontalTarget(
  operation: AlignmentOperation,
  bounds: Rect,
  reference: Rect,
): number {
  switch (operation) {
    case 'align-left':
      return reference.x - bounds.x;
    case 'align-horizontal-center':
      return reference.x + reference.width / 2 - (bounds.x + bounds.width / 2);
    case 'align-right':
      return right(reference) - right(bounds);
    default:
      return 0;
  }
}

function verticalTarget(
  operation: AlignmentOperation,
  bounds: Rect,
  reference: Rect,
): number {
  switch (operation) {
    case 'align-top':
      return reference.y - bounds.y;
    case 'align-vertical-center':
      return reference.y + reference.height / 2 - (bounds.y + bounds.height / 2);
    case 'align-bottom':
      return bottom(reference) - bottom(bounds);
    default:
      return 0;
  }
}

function distributeDeltas(
  entries: readonly Entry[],
  axis: 'horizontal' | 'vertical',
): Map<NodeId, number> {
  const result = new Map<NodeId, number>();
  if (entries.length < 3) {
    for (const entry of entries) result.set(entry.id, 0);
    return result;
  }

  const sorted = [...entries].sort((a, b) => {
    const startA = axis === 'horizontal' ? a.bounds.x : a.bounds.y;
    const startB = axis === 'horizontal' ? b.bounds.x : b.bounds.y;
    return startA - startB || a.order - b.order;
  });
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (first === undefined || last === undefined) return result;

  const spanStart = axis === 'horizontal' ? first.bounds.x : first.bounds.y;
  const spanEnd = axis === 'horizontal' ? right(last.bounds) : bottom(last.bounds);
  const totalSize = sorted.reduce(
    (sum, entry) => sum + (axis === 'horizontal' ? entry.bounds.width : entry.bounds.height),
    0,
  );
  const gap = (spanEnd - spanStart - totalSize) / (sorted.length - 1);

  let cursor = spanStart;
  for (const entry of sorted) {
    const start = axis === 'horizontal' ? entry.bounds.x : entry.bounds.y;
    result.set(entry.id, cursor - start);
    cursor += (axis === 'horizontal' ? entry.bounds.width : entry.bounds.height) + gap;
  }
  return result;
}

/**
 * Computes one alignment/distribution operation without touching the store.
 *
 * Alignment targets the union's outer edges/centre. Distribution preserves the
 * first and last visual edges and makes the gaps between the selected AABBs
 * equal (negative gaps are valid when the objects overlap). All calculations
 * use world AABBs, so rotated nodes participate honestly.
 */
export function planAlignment(
  nodes: NodeMap,
  ids: readonly NodeId[],
  operation: AlignmentOperation,
): AlignmentPlan {
  const roots = collectAlignmentRoots(nodes, ids);
  const entries: Entry[] = [];
  roots.forEach((id, order) => {
    const bounds = alignmentBounds(nodes, id);
    if (bounds !== null) entries.push({ id, bounds, order });
  });

  // A lone root aligns against its parent frame/artboard/group instead of
  // itself; without such a parent the reference stays null and no target
  // receives a delta.
  const sole = entries.length === 1 ? entries[0] : undefined;
  const referenceBounds =
    sole !== undefined
      ? alignmentReferenceBounds(nodes, sole.id)
      : alignmentBoundsOfMany(nodes, entries.map((entry) => entry.id));
  const horizontalDistribution =
    operation === 'distribute-horizontal'
      ? distributeDeltas(entries, 'horizontal')
      : new Map<NodeId, number>();
  const verticalDistribution =
    operation === 'distribute-vertical'
      ? distributeDeltas(entries, 'vertical')
      : new Map<NodeId, number>();

  const targets: AlignmentTarget[] = [];
  for (const entry of entries) {
    let deltaWorld: Vec2 = { x: 0, y: 0 };
    if (referenceBounds !== null) {
      if (
        operation === 'align-left' ||
        operation === 'align-horizontal-center' ||
        operation === 'align-right'
      ) {
        deltaWorld = { x: horizontalTarget(operation, entry.bounds, referenceBounds), y: 0 };
      } else if (
        operation === 'align-top' ||
        operation === 'align-vertical-center' ||
        operation === 'align-bottom'
      ) {
        deltaWorld = { x: 0, y: verticalTarget(operation, entry.bounds, referenceBounds) };
      } else if (operation === 'distribute-horizontal') {
        deltaWorld = { x: horizontalDistribution.get(entry.id) ?? 0, y: 0 };
      } else {
        deltaWorld = { x: 0, y: verticalDistribution.get(entry.id) ?? 0 };
      }
    }

    const position = movedPosition(nodes, entry.id, deltaWorld);
    if (position === null) continue;
    targets.push({
      id: entry.id,
      bounds: entry.bounds,
      deltaWorld,
      position,
      changed: !same(deltaWorld.x, 0) || !same(deltaWorld.y, 0),
    });
  }

  return {
    operation,
    ids: entries.map((entry) => entry.id),
    referenceBounds,
    targets,
  };
}

/** Whether an operation can produce a meaningful change for this selection. */
export function canPlanAlignment(
  nodes: NodeMap,
  ids: readonly NodeId[],
  operation: AlignmentOperation,
): boolean {
  const key = alignSelectionKey(ids);
  if (key === null) return canPlanAlignmentLive(nodes, ids, operation);
  const cache = alignCacheFor(nodes);
  const cacheKey = `${key}\u0000${operation}`;
  const cached = cache.canPlan.get(cacheKey);
  if (cached !== undefined) return cached;
  const result = canPlanAlignmentLive(nodes, ids, operation);
  cache.canPlan.set(cacheKey, result);
  return result;
}

function canPlanAlignmentLive(
  nodes: NodeMap,
  ids: readonly NodeId[],
  operation: AlignmentOperation,
): boolean {
  const roots = collectAlignmentRoots(nodes, ids);
  if (operation.startsWith('distribute-')) return roots.length >= 3;
  if (roots.length >= 2) return true;
  // A lone selection aligns against its parent frame/artboard/group.
  const sole = roots.length === 1 ? roots[0] : undefined;
  return (
    sole !== undefined && alignmentReferenceBounds(nodes, sole) !== null
  );
}

function axisStart(axis: SpacingAxis, bounds: Rect): number {
  return axis === 'horizontal' ? bounds.x : bounds.y;
}

function axisSize(axis: SpacingAxis, bounds: Rect): number {
  return axis === 'horizontal' ? bounds.width : bounds.height;
}

function axisDelta(axis: SpacingAxis, delta: number): Vec2 {
  return axis === 'horizontal' ? { x: delta, y: 0 } : { x: 0, y: delta };
}

/**
 * Gaps between consecutive eligible roots on one axis, sorted along it.
 * Returns null when fewer than two roots are eligible.
 */
export function currentAlignmentSpacing(
  nodes: NodeMap,
  ids: readonly NodeId[],
  axis: SpacingAxis,
): AlignmentSpacingReading | null {
  const key = alignSelectionKey(ids);
  if (key === null) return currentAlignmentSpacingLive(nodes, ids, axis);
  const cache = alignCacheFor(nodes);
  const cacheKey = `${key}\u0000${axis}`;
  if (cache.spacing.has(cacheKey)) return cache.spacing.get(cacheKey) ?? null;
  const reading = currentAlignmentSpacingLive(nodes, ids, axis);
  cache.spacing.set(cacheKey, reading);
  return reading;
}

function currentAlignmentSpacingLive(
  nodes: NodeMap,
  ids: readonly NodeId[],
  axis: SpacingAxis,
): AlignmentSpacingReading | null {
  const entries: Entry[] = [];
  collectAlignmentRoots(nodes, ids).forEach((id, order) => {
    const bounds = alignmentBounds(nodes, id);
    if (bounds !== null) entries.push({ id, bounds, order });
  });
  if (entries.length < 2) return null;
  const sorted = [...entries].sort(
    (a, b) => axisStart(axis, a.bounds) - axisStart(axis, b.bounds) || a.order - b.order,
  );
  const gaps: number[] = [];
  for (let index = 1; index < sorted.length; index += 1) {
    const previous = sorted[index - 1];
    const current = sorted[index];
    if (previous === undefined || current === undefined) continue;
    gaps.push(
      axisStart(axis, current.bounds) -
        (axisStart(axis, previous.bounds) + axisSize(axis, previous.bounds)),
    );
  }
  const first = gaps[0] ?? 0;
  const uniform = gaps.every((gap) => Math.abs(gap - first) <= SPACING_EPSILON);
  return { value: first, uniform };
}

/** Whether an exact-gap distribution can move anything: two roots or more. */
export function canPlanAlignmentSpacing(nodes: NodeMap, ids: readonly NodeId[]): boolean {
  const key = alignSelectionKey(ids);
  if (key === null) return collectAlignmentRoots(nodes, ids).length >= 2;
  const cache = alignCacheFor(nodes);
  const cached = cache.canPlanSpacing.get(key);
  if (cached !== undefined) return cached;
  const result = collectAlignmentRoots(nodes, ids).length >= 2;
  cache.canPlanSpacing.set(key, result);
  return result;
}

/**
 * Plans an exact gap between roots on one axis. The outermost root on the
 * axis stays fixed and every following root lands so the gap to its
 * predecessor is exactly `gap` — including negative gaps (overlapping).
 * World AABBs again, so rotated nodes participate honestly.
 */
export function planAlignmentSpacing(
  nodes: NodeMap,
  ids: readonly NodeId[],
  axis: SpacingAxis,
  gap: number,
): AlignmentSpacingPlan {
  const entries: Entry[] = [];
  collectAlignmentRoots(nodes, ids).forEach((id, order) => {
    const bounds = alignmentBounds(nodes, id);
    if (bounds !== null) entries.push({ id, bounds, order });
  });
  const sorted = [...entries].sort(
    (a, b) => axisStart(axis, a.bounds) - axisStart(axis, b.bounds) || a.order - b.order,
  );

  const targets: AlignmentTarget[] = [];
  let nextStart: number | null = null;
  for (const entry of sorted) {
    const start = axisStart(axis, entry.bounds);
    // Explicit annotation: the loop assigns `nextStart` from `target`, and
    // TypeScript's inference would otherwise call the pair circular.
    const target: number = nextStart ?? start;
    nextStart = target + axisSize(axis, entry.bounds) + gap;
    const deltaWorld = axisDelta(axis, target - start);
    const position = movedPosition(nodes, entry.id, deltaWorld);
    if (position === null) continue;
    targets.push({
      id: entry.id,
      bounds: entry.bounds,
      deltaWorld,
      position,
      changed: !same(deltaWorld.x, 0) || !same(deltaWorld.y, 0),
    });
  }

  return { axis, gap, ids: entries.map((entry) => entry.id), targets };
}

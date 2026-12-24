import { compose, IDENTITY, multiply, rotation, transformRect, translation } from '../math/matrix';
import type { Matrix } from '../math/matrix';
import type { Rect } from '../math/rect';
import type { NodeId } from './ids';
import { isContainer } from './node';
import type { SceneNode } from './node';
import { pathLocalBounds } from './path';

/** Normalised node storage: every node lives in a flat map keyed by id. */
export type NodeMap = Readonly<Record<NodeId, SceneNode>>;

export function getNode(nodes: NodeMap, id: NodeId): SceneNode | undefined {
  return nodes[id];
}

export function requireNode(nodes: NodeMap, id: NodeId): SceneNode {
  const node = nodes[id];
  if (node === undefined) throw new Error(`Scene node not found: ${id}`);
  return node;
}

export function childrenOf(nodes: NodeMap, id: NodeId): SceneNode[] {
  const parent = nodes[id];
  if (parent === undefined) return [];
  const result: SceneNode[] = [];
  for (const childId of parent.children) {
    const child = nodes[childId];
    if (child !== undefined) result.push(child);
  }
  return result;
}

/** Ids from the immediate parent up to (but excluding) the root. */
export function ancestorsOf(nodes: NodeMap, id: NodeId): NodeId[] {
  const result: NodeId[] = [];
  let current = nodes[id]?.parent ?? null;
  const guard = new Set<NodeId>([id]);
  while (current !== null && !guard.has(current)) {
    guard.add(current);
    result.push(current);
    current = nodes[current]?.parent ?? null;
  }
  return result;
}

/**
 * Selection roots: ids with no selected ancestor. Missing ids and the
 * parentless root are dropped — the root can never be operated on, and
 * must not prune real roots as a phantom ancestor either. Cloning,
 * deleting, moving and reordering all operate on roots: otherwise a
 * frame and its child would apply twice, throw, or move twice.
 *
 * v46 performance: for large id lists the result is memoized per node-map
 * snapshot (WeakMap keyed by the immutable nodes object). Alignment, the
 * layers panel and the shell's command registry all ask for the same
 * roots of the same selection within one commit — a 690-image drag frame
 * used to re-walk every ancestor chain per caller. Lists below
 * TOP_LEVEL_CACHE_MIN_IDS keep the pure path for tests and small edits.
 */
const TOP_LEVEL_CACHE_MIN_IDS = 8;
const topLevelCaches = new WeakMap<NodeMap, Map<string, readonly NodeId[]>>();

export function topLevelIds(nodes: NodeMap, ids: readonly NodeId[]): readonly NodeId[] {
  if (ids.length < TOP_LEVEL_CACHE_MIN_IDS) return topLevelIdsLive(nodes, ids);
  const key = ids.join('\u0000');
  let cache = topLevelCaches.get(nodes);
  if (cache === undefined) {
    cache = new Map();
    topLevelCaches.set(nodes, cache);
  }
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const roots = topLevelIdsLive(nodes, ids);
  cache.set(key, roots);
  return roots;
}

function topLevelIdsLive(nodes: NodeMap, ids: readonly NodeId[]): NodeId[] {
  const set = new Set<NodeId>();
  for (const id of ids) {
    const node = nodes[id];
    if (node !== undefined && node.parent !== null) set.add(id);
  }
  return ids.filter((id) => {
    if (!set.has(id)) return false;
    return !ancestorsOf(nodes, id).some((ancestor) => set.has(ancestor));
  });
}

/** Depth-first pre-order ids. `includeSelf` controls whether `id` leads the list. */
export function descendantsOf(nodes: NodeMap, id: NodeId, includeSelf = false): NodeId[] {
  const start = nodes[id];
  if (start === undefined) return [];
  const result: NodeId[] = includeSelf ? [id] : [];
  // The store never writes cycles, but a corrupt or hand-built map must degrade
  // to a truncated walk — never to unbounded recursion.
  const seen = new Set<NodeId>([id]);
  const walk = (node: SceneNode): void => {
    for (const childId of node.children) {
      if (seen.has(childId)) continue;
      seen.add(childId);
      const child = nodes[childId];
      if (child === undefined) continue;
      result.push(childId);
      walk(child);
    }
  };
  walk(start);
  return result;
}

export function isAncestor(nodes: NodeMap, ancestorId: NodeId, descendantId: NodeId): boolean {
  return ancestorsOf(nodes, descendantId).includes(ancestorId);
}

/** Path from the root down to `id`, inclusive. */
export function pathToRoot(nodes: NodeMap, id: NodeId): NodeId[] {
  const node = nodes[id];
  if (node === undefined) return [];
  return [...ancestorsOf(nodes, id).reverse(), id];
}

/** Transform of a node's own coordinate space relative to its parent. */
export function localMatrix(node: SceneNode): Matrix {
  const cx = node.size.width / 2;
  const cy = node.size.height / 2;
  // Applied innermost-first: move the centre to the origin, rotate, move back,
  // and only then place the node in its parent's space.
  return compose(
    translation(-cx, -cy),
    rotation(node.rotation),
    translation(cx, cy),
    translation(node.position.x, node.position.y),
  );
}

const worldMatrixCaches = new WeakMap<NodeMap, Map<NodeId, Matrix>>();

function getWorldMatrixCache(nodes: NodeMap): Map<NodeId, Matrix> {
  let cache = worldMatrixCaches.get(nodes);
  if (cache === undefined) {
    cache = new Map();
    worldMatrixCaches.set(nodes, cache);
  }
  return cache;
}

/** Transform of the parent's coordinate space relative to the document root. */
export function parentWorldMatrix(nodes: NodeMap, id: NodeId): Matrix {
  const node = nodes[id];
  if (node === undefined || node.parent === null) return IDENTITY;
  return worldMatrix(nodes, node.parent);
}

/** Transform of a node's own coordinate space relative to the document root. */
export function worldMatrix(nodes: NodeMap, id: NodeId): Matrix {
  const node = nodes[id];
  if (node === undefined) return IDENTITY;
  const cache = getWorldMatrixCache(nodes);
  const cached = cache.get(id);
  if (cached !== undefined) return cached;

  // Iterative ancestor walk with cycle guard populates the cache for every
  // ancestor along the path in one pass (O(1) on subsequent lookups).
  const chain: NodeId[] = [];
  const seen = new Set<NodeId>();
  let cursor: NodeId | null = id;
  let base: Matrix = IDENTITY;
  while (cursor !== null && !seen.has(cursor)) {
    const hit = cache.get(cursor);
    if (hit !== undefined) {
      base = hit;
      break;
    }
    const currentNode: SceneNode | undefined = nodes[cursor];
    if (currentNode === undefined) break;
    seen.add(cursor);
    chain.push(cursor);
    cursor = currentNode.parent;
  }

  let acc = base;
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const cid = chain[i]!;
    const cnode = nodes[cid]!;
    acc = multiply(localMatrix(cnode), acc);
    cache.set(cid, acc);
  }
  return acc;
}

/** The node's rectangle in its own (untransformed) coordinate space. */
export function localRect(node: SceneNode): Rect {
  if (node.type === 'path') {
    return pathLocalBounds(node) ?? { x: 0, y: 0, width: node.size.width, height: node.size.height };
  }
  return { x: 0, y: 0, width: node.size.width, height: node.size.height };
}

/** Axis-aligned bounds of a node in the document root's coordinate space. */
export function worldBounds(nodes: NodeMap, id: NodeId): Rect | null {
  const node = nodes[id];
  if (node === undefined) return null;
  return transformRect(worldMatrix(nodes, id), localRect(node));
}

/** Union of the world bounds of several nodes; `null` when the list is empty. */
export function worldBoundsOfMany(nodes: NodeMap, ids: readonly NodeId[]): Rect | null {
  let result: Rect | null = null;
  for (const id of ids) {
    const bounds = worldBounds(nodes, id);
    if (bounds === null) continue;
    result =
      result === null
        ? bounds
        : {
            x: Math.min(result.x, bounds.x),
            y: Math.min(result.y, bounds.y),
            width: Math.max(result.x + result.width, bounds.x + bounds.width) - Math.min(result.x, bounds.x),
            height: Math.max(result.y + result.height, bounds.y + bounds.height) - Math.min(result.y, bounds.y),
          };
  }
  return result;
}

/** Paint order (back to front): parents before children, siblings in list order. */
export function paintOrder(nodes: NodeMap, rootId: NodeId): NodeId[] {
  return descendantsOf(nodes, rootId, true);
}

/** Local-space rectangle of a node, expressed in its parent's coordinates. */
export function localBoundsInParent(node: SceneNode): Rect {
  return {
    x: node.position.x,
    y: node.position.y,
    width: node.size.width,
    height: node.size.height,
  };
}

/** True when `parentId` may legally adopt `childId`. */
export function canReparent(nodes: NodeMap, childId: NodeId, parentId: NodeId): boolean {
  if (childId === parentId) return false;
  const parent = nodes[parentId];
  if (parent === undefined || !isContainer(parent)) return false;
  return !isAncestor(nodes, childId, parentId);
}

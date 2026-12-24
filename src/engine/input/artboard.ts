import { intersection, type Rect } from '../math/rect';
import type { NodeId } from '../scene/ids';
import type { NodeMap } from '../scene/scene';
import { ancestorsOf, worldBounds } from '../scene/scene';

/**
 * Returns the artboard containing a node directly or through its ancestor
 * chain. The root/Pasteboard is represented by null.
 */
export function artboardOwner(
  nodes: NodeMap,
  id: NodeId,
  artboardIds: readonly NodeId[],
): NodeId | null {
  const artboards = new Set(artboardIds);
  if (artboards.has(id)) return id;
  for (const ancestor of ancestorsOf(nodes, id)) {
    if (artboards.has(ancestor)) return ancestor;
  }
  return null;
}

/**
 * Chooses the deterministic artboard destination for a drag-release.
 *
 * Any positive bounding-box overlap qualifies. The candidate with the
 * greatest overlap area always wins; the current owner has no priority. The
 * `artboardIds` order is the stable tie-break. A null result means
 * Pasteboard/root.
 */
export function artboardDropTarget(
  nodes: NodeMap,
  artboardIds: readonly NodeId[],
  movingBounds: Rect | null,
  excludedIds: ReadonlySet<NodeId> = new Set(),
): NodeId | null {
  if (movingBounds === null) return null;
  const candidates: { id: NodeId; area: number; order: number }[] = [];
  artboardIds.forEach((id, order) => {
    if (excludedIds.has(id)) return;
    const node = nodes[id];
    if (node?.type !== 'frame') return;
    const bounds = worldBounds(nodes, id);
    const overlap = bounds === null ? null : intersection(movingBounds, bounds);
    if (overlap === null || overlap.width <= 0 || overlap.height <= 0) return;
    candidates.push({ id, area: overlap.width * overlap.height, order });
  });
  if (candidates.length === 0) return null;
  candidates.sort((left, right) => right.area - left.area || left.order - right.order);
  return candidates[0]?.id ?? null;
}

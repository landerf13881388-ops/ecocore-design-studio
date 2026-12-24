import type { NodeId, SceneNode } from '../engine';

/**
 * Computes which nodes should be automatically selected after an Undo or Redo
 * operation restores previously absent nodes into the document.
 *
 * Returns only the top-most restored nodes (skipping any node whose ancestor
 * was also restored in the same step, e.g., children of a restored Frame or
 * Group). Returns `null` when no new nodes appeared so existing selection
 * remains untouched.
 */
export function computeHistoryRestoredSelection(
  prevNodeIds: ReadonlySet<string>,
  nextNodes: Readonly<Record<string, SceneNode>>,
  rootId: NodeId,
): NodeId[] | null {
  const restoredSet = new Set<NodeId>();
  for (const id of Object.keys(nextNodes)) {
    if (id !== rootId && !prevNodeIds.has(id)) {
      restoredSet.add(id as NodeId);
    }
  }
  if (restoredSet.size === 0) return null;

  const topLevel: NodeId[] = [];
  for (const id of restoredSet) {
    let parent = nextNodes[id]?.parent ?? null;
    let hasRestoredAncestor = false;
    while (parent !== null) {
      if (restoredSet.has(parent)) {
        hasRestoredAncestor = true;
        break;
      }
      parent = nextNodes[parent]?.parent ?? null;
    }
    if (!hasRestoredAncestor) {
      topLevel.push(id);
    }
  }
  return topLevel.length > 0 ? topLevel : null;
}

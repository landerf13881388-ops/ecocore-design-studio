import type { NodeId, NodeMap } from '../engine';

/**
 * The document's artboard ids, derived straight from the scene graph.
 *
 * This replaces the old `useState` snapshot in EditorShell that was only
 * synced on "new document" and "load document". Every other path that
 * creates or restores an artboard — Ctrl+D duplicate, Frame tool on the
 * pasteboard, paste, undo/redo, template load — used to leave that snapshot
 * stale, so the renderer's outside-artboard test saw the new artboard as
 * pasteboard content and painted it dimmed at 30% opacity (while the layers
 * panel, which reads the store directly, correctly showed an artboard).
 * Deriving the list per render makes that class of desync impossible.
 *
 * Ordering is stable and document-like: root children in child order first
 * (artboards live at the top level), then any flagged frame found deeper in
 * the graph (legacy or foreign files), deduplicated, so consumers that index
 * the list (`artboards[0]` selection fallback, export dialog) stay
 * deterministic.
 */
export function collectArtboardIds(nodes: NodeMap, rootId: NodeId): NodeId[] {
  const ids: NodeId[] = [];
  const seen = new Set<NodeId>();
  const isArtboardFrame = (id: NodeId): boolean => {
    const node = nodes[id];
    return node !== undefined && node.type === 'frame' && node.isArtboard;
  };
  for (const childId of nodes[rootId]?.children ?? []) {
    if (isArtboardFrame(childId) && !seen.has(childId)) {
      seen.add(childId);
      ids.push(childId);
    }
  }
  // Safety net for flagged frames outside the root's child list (imports,
  // older files, future nesting rules): appended after the ordered pass so
  // the common case keeps document order. The root itself is never a sheet.
  for (const id of Object.keys(nodes)) {
    if (id === rootId || seen.has(id)) continue;
    if (isArtboardFrame(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

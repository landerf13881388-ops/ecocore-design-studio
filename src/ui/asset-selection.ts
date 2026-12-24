import type { AssetStore, LibraryEntry, NodeId, NodeMap } from '../engine';
import { descendantsOf, topLevelIds } from '../engine';

/**
 * v50 — "Add to Assets" selection helpers.
 *
 * The command must behave like every other selection command: it acts on the
 * selected ROOTS and everything inside them. A sole selected image adds
 * itself; a selected frame/group/artboard adds every image it contains. Both
 * the canvas menu and the layers-panel menu advertise the entry through
 * `selectionHasAssetImages`, and the shell performs it through
 * `collectImageLibraryEntries`.
 */

/** Every image node (with registered bytes) inside the selection's subtrees. */
export function imageAssetIdsInSelection(
  nodes: NodeMap,
  selection: readonly NodeId[],
): string[] {
  const assetIds = new Set<string>();
  for (const rootId of topLevelIds(nodes, selection)) {
    const root = nodes[rootId];
    if (root !== undefined && root.type === 'image' && root.assetId !== undefined) {
      assetIds.add(root.assetId);
    }
    for (const descendantId of descendantsOf(nodes, rootId, true)) {
      const node = nodes[descendantId];
      if (node?.type === 'image' && node.assetId !== undefined) {
        assetIds.add(node.assetId);
      }
    }
  }
  return [...assetIds];
}

/** Whether the selection menu should offer "Add to Assets" at all. */
export function selectionHasAssetImages(
  nodes: NodeMap,
  selection: readonly NodeId[],
): boolean {
  return imageAssetIdsInSelection(nodes, selection).length > 0;
}

/**
 * Builds the library entries for the command: one entry per distinct image
 * asset, named after the first node that carries it. Images whose bytes are
 * not in the AssetStore (a failed hydration) are skipped — a library entry
 * without bytes could never be saved or placed.
 */
export function collectImageLibraryEntries(
  nodes: NodeMap,
  selection: readonly NodeId[],
  assets: AssetStore,
): LibraryEntry[] {
  const entries: LibraryEntry[] = [];
  const seen = new Set<string>();
  for (const rootId of topLevelIds(nodes, selection)) {
    const candidates: NodeId[] = [rootId, ...descendantsOf(nodes, rootId, true)];
    for (const id of candidates) {
      const node = nodes[id];
      if (node === undefined || node.type !== 'image' || node.assetId === undefined) continue;
      const assetId = node.assetId;
      if (seen.has(assetId)) continue;
      const stored = assets.getMetadata(assetId);
      const fallback = node.assetMetadata;
      const byteLength = stored?.byteLength ?? fallback?.byteLength ?? 0;
      if (byteLength <= 0) continue;
      seen.add(assetId);
      entries.push({
        assetId,
        name: node.name.length > 0 ? node.name : 'Image',
        mime: stored?.mime ?? fallback?.mime ?? 'application/octet-stream',
        width: stored?.width || fallback?.width || Math.max(1, Math.round(node.size.width)),
        height: stored?.height || fallback?.height || Math.max(1, Math.round(node.size.height)),
        byteLength,
      });
    }
  }
  return entries;
}

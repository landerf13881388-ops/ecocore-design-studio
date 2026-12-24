import type { DesignDocument } from './document';
import { descendantsOf } from '../scene/scene';

/**
 * v51.8: asset ids in DOCUMENT usage order — a depth-first walk of the scene
 * tree from the root, keeping each referenced image asset's first occurrence.
 *
 * The hydration pump consumes this as its priority list: after a ranged open
 * the images the open canvas is about to paint (the document's early
 * artboards and layers) materialize before archive-order leftovers — assets
 * imported earlier but placed later, and imported-but-unplaced library
 * entries. The visible scene therefore completes in the pump's first few
 * hundred milliseconds instead of its tail. Pure document bookkeeping: no
 * byte reads, no viewport math.
 */
export function documentAssetPriority(document: DesignDocument): string[] {
  const priority: string[] = [];
  const seen = new Set<string>();
  for (const nodeId of descendantsOf(document.nodes, document.rootId)) {
    const node = document.nodes[nodeId];
    if (node === undefined || node.type !== 'image' || node.assetId === undefined) continue;
    if (seen.has(node.assetId)) continue;
    seen.add(node.assetId);
    priority.push(node.assetId);
  }
  return priority;
}

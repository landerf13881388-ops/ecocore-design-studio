import type { Rect } from '../math/rect';
import type { NodeMap } from '../scene/scene';
import type { NodeId } from '../scene/ids';
import { topLevelIds, worldBoundsOfMany } from '../scene/scene';
import { artboardOwner } from '../input/artboard';
import type { ExportScope } from './types';

export interface ExportSourceLike {
  readonly nodes: NodeMap;
  readonly rootId: NodeId;
  readonly artboards: readonly NodeId[];
  readonly selection: readonly NodeId[];
}

export interface ResolvedExportRegion {
  readonly scope: ExportScope;
  /** Bounds to frame the output on, in document units. */
  readonly bounds: Rect;
  /** Artboards forwarded to the draw list for export clipping. */
  readonly artboards: readonly NodeId[];
  /** Include mask for selection exports; otherwise `undefined`. */
  readonly includeRoots?: readonly NodeId[];
}

export class ExportRegionError extends Error {}

/**
 * Turns dialog settings into a concrete draw region. Selection exports mask
 * to the selected top-level roots, artboard exports clip to that artboard's
 * bounds, and the whole-scene export clips every root-level artboard.
 */
export function resolveExportRegion(
  source: ExportSourceLike,
  scope: ExportScope,
): ResolvedExportRegion {
  const { nodes, rootId, artboards, selection } = source;
  if (scope === 'selection') {
    const roots = topLevelIds(nodes, selection);
    if (roots.length === 0) {
      throw new ExportRegionError('Select at least one layer to export the selection.');
    }
    const bounds = worldBoundsOfMany(nodes, roots);
    if (bounds === null || bounds.width <= 0 || bounds.height <= 0) {
      throw new ExportRegionError('The selection has no renderable bounds.');
    }
    return { scope, bounds, artboards: [], includeRoots: roots };
  }

  if (scope === 'artboard') {
    const boardId =
      selection
        .map((id) => artboardOwner(nodes, id, artboards))
        .find((id): id is NodeId => id !== null) ??
      artboards.find((id) => nodes[id]?.type === 'frame' && nodes[id]?.isArtboard === true) ??
      artboards[0];
    if (boardId === undefined) {
      throw new ExportRegionError('There is no artboard to export yet.');
    }
    const bounds = worldBoundsOfMany(nodes, [boardId]);
    if (bounds === null || bounds.width <= 0 || bounds.height <= 0) {
      throw new ExportRegionError('The artboard has no renderable bounds.');
    }
    return { scope, bounds, artboards: [boardId] };
  }

  const boards = artboards.filter(
    (id) => nodes[id]?.type === 'frame' && nodes[id]?.isArtboard === true,
  );
  if (boards.length === 0) {
    throw new ExportRegionError('There is no artboard to export yet.');
  }
  const bounds = worldBoundsOfMany(nodes, boards);
  if (bounds === null || bounds.width <= 0 || bounds.height <= 0) {
    throw new ExportRegionError('The artboards have no renderable bounds.');
  }
  return { scope, bounds, artboards: boards };
}

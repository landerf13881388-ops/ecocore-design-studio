import type { AssetStore } from '../assets/asset-store';
import type { NodeDelta, MutableDelta } from '../document/delta';
import type { ImageNode, SceneNode } from '../scene/node';
import type { NodeMap } from '../scene/scene';
import type { HistoryAssetMetadata, HistoryAssetRegistry } from './assets';

/** Image node representation stored by history instead of a full data URL. */
export type HistoryImageNode = Omit<ImageNode, 'src' | 'assetId' | 'assetMetadata'> & {
  readonly assetId: string;
  readonly assetMetadata: HistoryAssetMetadata;
};

export type HistoryNode = Exclude<SceneNode, ImageNode> | HistoryImageNode;
export type HistoryNodeDelta = Readonly<Record<string, HistoryNode | null>>;
export type MutableHistoryNodeDelta = Record<string, HistoryNode | null>;

export function captureHistoryNode(
  node: SceneNode,
  assets: HistoryAssetRegistry,
  assetStore?: AssetStore,
): HistoryNode {
  if (node.type !== 'image') return node;
  const { src, ...withoutSource } = node;
  if (node.assetId !== undefined) {
    return {
      ...withoutSource,
      assetId: node.assetId,
      assetMetadata: node.assetMetadata === undefined
        ? {
            mime: 'application/octet-stream',
            sourceChars: src?.length ?? 0,
          }
        : {
            mime: node.assetMetadata.mime,
            sourceChars: src?.length ?? node.assetMetadata.byteLength,
            byteLength: node.assetMetadata.byteLength,
            width: node.assetMetadata.width,
            height: node.assetMetadata.height,
          },
    };
  }

  if (assetStore !== undefined && src !== undefined && src.length > 0) {
    try {
      const metadata = assetStore.registerDataUrl(src, {
        width: node.size.width,
        height: node.size.height,
      });
      return {
        ...withoutSource,
        assetId: metadata.assetId,
        assetMetadata: {
          mime: metadata.mime,
          sourceChars: src.length,
          byteLength: metadata.byteLength,
          width: metadata.width,
          height: metadata.height,
        },
      };
    } catch {
      // Keep the narrow legacy bridge for malformed sources. The renderer and
      // hydration diagnostics still get the original fallback rather than a
      // history entry that points at an asset which was never registered.
    }
  }

  const registered = assets.register(src ?? '');
  return {
    ...withoutSource,
    assetId: registered.assetId,
    assetMetadata: registered.metadata,
  };
}

export function restoreHistoryNode(
  node: HistoryNode,
  assets: HistoryAssetRegistry,
): SceneNode {
  if (node.type !== 'image') return node;
  const { assetId, assetMetadata, ...withoutReference } = node;
  const source = assetId.startsWith('history-asset-') ? assets.resolve(assetId) : undefined;
  const restoredMetadata =
    source === undefined &&
    assetMetadata.byteLength !== undefined &&
    assetMetadata.width !== undefined &&
    assetMetadata.height !== undefined
      ? {
          mime: assetMetadata.mime,
          byteLength: assetMetadata.byteLength,
          width: assetMetadata.width,
          height: assetMetadata.height,
        }
      : undefined;
  return {
    ...withoutReference,
    ...(source === undefined ? {} : { src: source }),
    ...(restoredMetadata === undefined ? {} : { assetMetadata: restoredMetadata }),
    assetId,
  } as ImageNode;
}

export function captureHistoryDelta(
  delta: NodeDelta,
  assets: HistoryAssetRegistry,
  assetStore?: AssetStore,
): HistoryNodeDelta {
  const captured: MutableHistoryNodeDelta = {};
  for (const [id, node] of Object.entries(delta)) {
    captured[id] = node === null ? null : captureHistoryNode(node, assets, assetStore);
  }
  return captured;
}

export function restoreHistoryDelta(
  nodes: NodeMap,
  delta: HistoryNodeDelta,
  assets: HistoryAssetRegistry,
): NodeMap {
  const restored: Record<string, SceneNode> = { ...nodes };
  for (const [id, node] of Object.entries(delta)) {
    if (node === null) delete restored[id];
    else restored[id] = restoreHistoryNode(node, assets);
  }
  return restored;
}

export function historyAssetIds(
  entries: ReadonlyArray<{ before: HistoryNodeDelta; after: HistoryNodeDelta }>,
): Set<string> {
  const ids = new Set<string>();
  for (const entry of entries) {
    for (const delta of [entry.before, entry.after]) {
      for (const node of Object.values(delta)) {
        if (node?.type === 'image') ids.add(node.assetId);
      }
    }
  }
  return ids;
}

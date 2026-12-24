import { AssetStore } from '../assets/asset-store';
import type { DesignDocument } from './document';
import { saveDocument } from './persistence';

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return globalThis.btoa(binary);
}

async function blobToDataUrl(source: Blob): Promise<string> {
  const bytes = new Uint8Array(await source.arrayBuffer());
  return `data:${source.type || 'application/octet-stream'};base64,${bytesToBase64(bytes)}`;
}

/**
 * Serialises a document in the pre-container JSON shape.
 *
 * Asset-backed nodes are materialised from AssetStore bytes and have their
 * runtime-only identity removed. This is deliberately separate from
 * saveDocument(): calling the normal container-oriented serializer cannot
 * accidentally overwrite a legacy file with a reference-only image.
 */
export async function saveLegacyDocument(document: DesignDocument, assets: AssetStore): Promise<string> {
  const nodes = Object.fromEntries(
    await Promise.all(
      Object.entries(document.nodes).map(async ([id, node]) => {
        if (node.type !== 'image' || node.assetId === undefined) return [id, node] as const;
        const source = await assets.getSource(node.assetId);
        const src = source === null ? node.src : await blobToDataUrl(source);
        if (src === undefined || src.length === 0) {
          throw new Error(`Cannot save legacy document: asset ${node.assetId} is unavailable`);
        }
        const { assetId: _assetId, assetMetadata: _assetMetadata, src: _oldSrc, ...legacyImage } = node;
        return [id, { ...legacyImage, src }] as const;
      }),
    ),
  ) as DesignDocument['nodes'];
  return saveDocument({ ...document, nodes });
}

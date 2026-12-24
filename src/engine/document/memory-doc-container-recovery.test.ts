import { describe, expect, it } from 'vitest';
import { createDocumentWithArtboard, createImage, DocumentStore } from '../index';

/**
 * v38.2 — the exact recovery-bug scenario, engine level. A brand-new unsaved
 * document (memory backing) holds imported images by sha256 reference only;
 * its crash-recovery snapshot must be the `.studio` container whose bytes
 * carry the asset sources, so a fresh session after the restart can resolve
 * the images again. The old JSON snapshot referenced the ids with no byte
 * source anywhere, and recovered images rendered as empty frames.
 */
describe('memory-document container snapshot (v38.2 recovery fix)', () => {
  it('carries image asset bytes so a fresh session can resolve them again', async () => {
    const next = createDocumentWithArtboard({
      documentName: 'Unsaved',
      artboardName: 'Desktop',
      width: 1280,
      height: 800,
    });
    const store = new DocumentStore({ document: next.document });
    expect(store.documentStorageKind).toBe('memory');

    // The v36.6 import path's runtime shape: bytes live in the AssetStore,
    // the node carries only the content identity.
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4,
    ]);
    const metadata = store.assetStore.registerBytes(png, {
      mime: 'image/png',
      width: 4,
      height: 4,
    });
    store.transact('Import image', () => {
      store.add(
        createImage({
          id: 'recovered-image',
          assetId: metadata.assetId,
          assetMetadata: metadata,
          size: { width: 64, height: 64 },
        }),
        next.artboardId,
      );
    });

    const container = await store.serializeContainer();
    const bytes = new Uint8Array(await container.arrayBuffer());
    // ZIP local-file magic: the container format, not canonical JSON.
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);

    // A fresh session (the app restarted) resolves the image from the bytes.
    const fresh = new DocumentStore({});
    await fresh.loadContainer(bytes, true);
    const node = fresh.document.nodes['recovered-image'];
    expect(node?.type).toBe('image');
    if (node?.type === 'image') {
      expect(node.assetId).toBe(metadata.assetId);
    }
    expect(fresh.assetStore.has(metadata.assetId)).toBe(true);
  });
});

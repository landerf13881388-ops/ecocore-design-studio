import { describe, expect, it } from 'vitest';
import { crc32, peekAssetChecksum, primeAssetChecksum } from './asset-crc';
import { AssetStore } from './asset-store';
import { createDocument } from '../document/document';
import { createImage } from '../scene/factory';

describe('crc32', () => {
  it('matches the canonical IEEE vectors', () => {
    const encoder = new TextEncoder();
    expect(crc32(new Uint8Array(0))).toBe(0);
    expect(crc32(encoder.encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(encoder.encode('The quick brown fox jumps over the lazy dog'))).toBe(0x414fa339);
  });
});

describe('primeAssetChecksum', () => {
  it('seeds the memo without overwriting an existing entry', () => {
    primeAssetChecksum('sha256:prime-a', 0x12345678);
    expect(peekAssetChecksum('sha256:prime-a')).toBe(0x12345678);
    primeAssetChecksum('sha256:prime-a', 0xdeadbeef);
    expect(peekAssetChecksum('sha256:prime-a')).toBe(0x12345678);
  });
});

// ---------------------------------------------------------------------------
// v50.1 — import-time checksum seeding: Save never reads payload bytes to
// CRC an asset that was registered through the normal flows.
// ---------------------------------------------------------------------------

describe('v50.1 import-time checksum seeding', () => {
  it('registerBytes seeds the checksum memo with the payload CRC', () => {
    const store = new AssetStore();
    const bytes = new TextEncoder().encode('seeded payload bytes');
    const metadata = store.registerBytes(bytes, { mime: 'image/png' });

    expect(peekAssetChecksum(metadata.assetId)).toBe(crc32(bytes));
  });

  it('register seeds the checksum memo from the same read as the content id', async () => {
    const store = new AssetStore();
    const bytes = new TextEncoder().encode('async registered payload');
    const metadata = await store.register(new Blob([bytes]), { mime: 'image/png' });

    expect(peekAssetChecksum(metadata.assetId)).toBe(crc32(bytes));
  });

  it('the container writer stamps the seeded CRC into the archive entry', async () => {
    // Indirect but honest: build a full container write from a store whose
    // only registration went through registerBytes, and verify the entry
    // checksum equals the payload CRC. Before v50.1 this value was computed
    // by re-reading the blob at save time; now it comes from the memo.
    const { DocumentStore } = await import('../document/store');
    const store = new AssetStore();
    const bytes = new Uint8Array(1024).fill(0x5a);
    const metadata = store.registerBytes(bytes, {
      mime: 'image/png',
      width: 8,
      height: 8,
    });
    const documentStore = new DocumentStore({ assetStore: store, document: createDocument() });
    documentStore.add(
      createImage({
        id: 'asset-image',
        src: '',
        assetId: metadata.assetId,
        assetMetadata: metadata,
        size: { width: metadata.width, height: metadata.height },
      }),
      documentStore.rootId,
    );

    const write = await documentStore.serializeContainerWrite();
    const entry = write.entries.find((candidate) => candidate.assetId === metadata.assetId);
    expect(entry).toBeDefined();
    expect(entry!.checksum).toBe(crc32(bytes));
  });
});

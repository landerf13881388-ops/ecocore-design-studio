import { describe, expect, it } from 'vitest';
import { AssetStore } from '../assets/asset-store';
import { documentAssetPriority } from './asset-priority';
import { createImage } from '../scene/factory';
import { createDocument } from './document';
import { DocumentStore } from './store';
import {
  crc32,
  openStudioContainer,
  openStudioContainerRanged,
  type ContainerByteReader,
} from './container';

const BIG_ASSET_BYTES = new Uint8Array(256 * 1024);
for (let index = 0; index < BIG_ASSET_BYTES.length; index += 1) {
  BIG_ASSET_BYTES[index] = index % 251;
}

interface MemoryReader extends ContainerByteReader {
  readonly reads: { offset: number; length: number }[];
  readonly totalRead: number;
}

/** EOF-clamping reader over an in-memory buffer, mirroring the Rust command. */
function memoryReader(bytes: Uint8Array): MemoryReader {
  const reads: { offset: number; length: number }[] = [];
  let totalRead = 0;
  return {
    size: bytes.length,
    reads,
    get totalRead() {
      return totalRead;
    },
    async read(offset, length, expectedCrc) {
      reads.push({ offset, length });
      const start = Math.max(0, Math.min(bytes.length, offset));
      const end = Math.max(start, Math.min(bytes.length, offset + length));
      const window = bytes.subarray(start, end);
      totalRead += window.length;
      // v51.8: mirrors the native provider — when the hydration pump passes
      // the central directory's CRC hint, the read site refuses corrupted
      // payload bytes instead of the JS-side verifier that used to re-read
      // every payload on the main thread.
      if (expectedCrc !== undefined && window.length > 0 && crc32(window) !== expectedCrc) {
        throw new Error(`payload checksum mismatch: expected ${expectedCrc.toString(16)}`);
      }
      return window;
    },
  };
}

async function containerBytesWithBigAsset(): Promise<{ bytes: Uint8Array; assetId: string }> {
  const assets = new AssetStore();
  const store = new DocumentStore({ assetStore: assets, document: createDocument() });
  const metadata = await assets.register(new Blob([BIG_ASSET_BYTES], { type: 'image/png' }), {
    width: 512,
    height: 512,
  });
  store.add(
    createImage({
      id: 'ranged-image',
      src: '',
      assetId: metadata.assetId,
      assetMetadata: metadata,
      size: { width: metadata.width, height: metadata.height },
    }),
    store.rootId,
  );
  const container = await store.serializeContainer();
  return { bytes: new Uint8Array(await container.arrayBuffer()), assetId: metadata.assetId };
}

describe('ranged Studio container open (v51.6)', () => {
  it('opens with only directory + JSON bytes crossing the reader, assets deferred', async () => {
    const { bytes, assetId } = await containerBytesWithBigAsset();
    const reader = memoryReader(bytes);
    const assets = new AssetStore();
    const store = new DocumentStore({ assetStore: assets });
    await store.loadContainerRanged(reader, true);

    expect(store.documentStorageKind).toBe('studio-container');
    // The 256 KB payload region never crossed the reader: only the tail
    // window (64 KB + 22), the two local headers, and the two JSON entries.
    expect(reader.totalRead).toBeLessThan(96 * 1024);
    expect(reader.reads.length).toBeLessThanOrEqual(6);

    // The deferred entry is registered, sized, and CRC-primed but byteless.
    const meta = assets.getMetadata(assetId);
    expect(meta?.byteLength).toBe(BIG_ASSET_BYTES.length);
    expect(assets.getObjectUrl(assetId)).toBeNull();
    // Stats count the manifest length, not a zero source.
    expect(assets.stats().compressedBytes).toBe(BIG_ASSET_BYTES.length);

    // Hydration returns the exact payload bytes.
    const hydrated = await assets.materialize(assetId);
    expect(hydrated.size).toBe(BIG_ASSET_BYTES.length);
    expect(new Uint8Array(await hydrated.arrayBuffer())).toEqual(BIG_ASSET_BYTES);

    // The on-disk layout matches the Blob reader's reconstruction — the
    // first save after a ranged open can be tail-only.
    const blobOpened = await openStudioContainer(bytes.slice(), new AssetStore());
    expect(store.openedContainerLayout).toEqual(blobOpened.layout);
  });

  it('materializes through getSource for byte consumers and fires source-ready', async () => {
    const { bytes, assetId } = await containerBytesWithBigAsset();
    const assets = new AssetStore();
    const store = new DocumentStore({ assetStore: assets });
    await store.loadContainerRanged(memoryReader(bytes), true);

    let readyCount = 0;
    const unsubscribe = assets.onSourceReady(() => {
      readyCount += 1;
    });

    // The lazy source reports size/type without bytes, then hydrates on
    // consumption exactly where the payload is needed.
    const lazy = await assets.getSource(assetId);
    expect(lazy).not.toBeNull();
    expect(lazy?.size).toBe(BIG_ASSET_BYTES.length);
    expect(new Uint8Array(await (lazy as Blob).arrayBuffer())).toEqual(BIG_ASSET_BYTES);
    expect(readyCount).toBe(1);
    unsubscribe();
  });

  it('refuses hydrated bytes whose CRC does not match the central directory', async () => {
    const { bytes, assetId } = await containerBytesWithBigAsset();
    const assets = new AssetStore();
    const store = new DocumentStore({ assetStore: assets });
    await store.loadContainerRanged(memoryReader(bytes), true);
    const layout = store.openedContainerLayout;
    expect(layout).not.toBeNull();
    if (layout === null) throw new Error('layout expected');

    // Corrupt one payload byte on disk. The data starts after the 30-byte
    // local header + the entry name (`assets/` + `sha256-` + 64 hex + `.bin`).
    const nameLength = 'assets/'.length + 'sha256-'.length + 64 + '.bin'.length;
    const dataStart = layout.assets[0]!.offset + 30 + nameLength;
    bytes[dataStart] = (bytes[dataStart]! + 1) % 251;

    await expect(assets.materialize(assetId)).rejects.toThrow(/checksum/);
    // The entry stays deferred — a later retry runs against fresh bytes.
    expect(assets.getMetadata(assetId)?.byteLength).toBe(BIG_ASSET_BYTES.length);
  });

  it('hydrates every deferred entry through the background pump', async () => {
    const assets = new AssetStore();
    const store = new DocumentStore({ assetStore: assets, document: createDocument() });
    const assetIds: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      const source = new Uint8Array([index, 1, 2, 3, index * 7]);
      const metadata = await assets.register(new Blob([source], { type: 'image/png' }), {
        width: 2,
        height: 3,
      });
      assetIds.push(metadata.assetId);
      store.add(
        createImage({
          id: `pump-image-${index + 1}`,
          src: '',
          assetId: metadata.assetId,
          assetMetadata: metadata,
          size: { width: 2, height: 3 },
        }),
        store.rootId,
      );
    }
    const container = await store.serializeContainer();
    const bytes = new Uint8Array(await container.arrayBuffer());

    const reopenAssets = new AssetStore();
    const reopened = new DocumentStore({ assetStore: reopenAssets });
    await reopened.loadContainerRanged(memoryReader(bytes), true);
    // v51.7: the run resolves with its totals — the aggregate hydrate
    // line's payload (4 sources × 5 bytes each).
    const report = await reopenAssets.hydrateAllDeferred(2);
    expect(report.assets).toBe(4);
    expect(report.hydrated).toBe(4);
    expect(report.failed).toBe(0);
    expect(report.bytes).toBe(20);
    expect(report.durationMs).toBeGreaterThanOrEqual(0);

    for (const [index, assetId] of assetIds.entries()) {
      const source = await reopenAssets.getSource(assetId);
      expect(source).not.toBeNull();
      expect(new Uint8Array(await (source as Blob).arrayBuffer())).toEqual(
        new Uint8Array([index, 1, 2, 3, index * 7]),
      );
    }
  });

  it('v51.8: the pump hydrates the document usage order before archive order', async () => {
    // Three assets placed B, A, C — the document's first image is B even
    // though the manifest/archive registers them in A, B, C order.
    const assets = new AssetStore();
    const store = new DocumentStore({ assetStore: assets, document: createDocument() });
    const ids: Record<'a' | 'b' | 'c', string> = { a: '', b: '', c: '' };
    for (const key of ['a', 'b', 'c'] as const) {
      const metadata = await assets.register(
        new Blob([new Uint8Array([key.charCodeAt(0), 1, 2, 3])], { type: 'image/png' }),
        { width: 2, height: 3 },
      );
      ids[key] = metadata.assetId;
    }
    for (const [key, id] of [
      ['b', ids.b],
      ['a', ids.a],
      ['c', ids.c],
    ] as const) {
      store.add(
        createImage({
          id: `priority-image-${key}`,
          src: '',
          assetId: id,
          assetMetadata: assets.getMetadata(id)!,
          size: { width: 2, height: 3 },
        }),
        store.rootId,
      );
    }
    const container = await store.serializeContainer();
    const bytes = new Uint8Array(await container.arrayBuffer());

    const reader = memoryReader(bytes);
    const reopenAssets = new AssetStore();
    const reopened = new DocumentStore({ assetStore: reopenAssets });
    await reopened.loadContainerRanged(reader, true);
    const layout = reopened.openedContainerLayout;
    expect(layout).not.toBeNull();
    if (layout === null) throw new Error('layout expected');

    const priority = documentAssetPriority(reopened.document);
    expect(priority[0]).toBe(ids.b);

    // Concurrency 1: the reads observe the pump's exact order.
    const report = await reopenAssets.hydrateAllDeferred(1, priority);
    expect(report.assets).toBe(3);
    expect(report.hydrated).toBe(3);
    expect(report.failed).toBe(0);
    expect(report.priorityAssets).toBe(3);
    expect(typeof report.priorityMs).toBe('number');

    // The first ASSET read (30-byte local header) after the open's own
    // reads must target B — the document's first image — not A, the
    // archive's first entry. The open itself also fires 30-byte header
    // reads (document.json / manifest.json), so filter to offsets that
    // belong to asset entries.
    const assetIdByOffset = new Map(layout.assets.map((asset) => [asset.offset, asset.assetId]));
    const firstAssetRead = reader.reads.find(
      (read) => read.length === 30 && assetIdByOffset.has(read.offset),
    );
    expect(firstAssetRead).toBeDefined();
    expect(assetIdByOffset.get(firstAssetRead!.offset)).toBe(ids.b);
  });

  it('v51.8: report stays priority-free when the pump runs without a priority list', async () => {
    const { bytes } = await containerBytesWithBigAsset();
    const reopenAssets = new AssetStore();
    const reopened = new DocumentStore({ assetStore: reopenAssets });
    await reopened.loadContainerRanged(memoryReader(bytes), true);
    const report = await reopenAssets.hydrateAllDeferred(1);
    expect(report.hydrated).toBe(1);
    expect(report.priorityAssets).toBeUndefined();
    expect(report.priorityMs).toBeUndefined();
  });

  it('fails loudly on a truncated directory', async () => {
    const { bytes } = await containerBytesWithBigAsset();
    const truncated = bytes.slice(0, bytes.length - 10);
    const assets = new AssetStore();
    const store = new DocumentStore({ assetStore: assets });
    await expect(store.loadContainerRanged(memoryReader(truncated), true)).rejects.toThrow(
      /Invalid Studio container/,
    );
  });
});

describe('v52.19: central directories larger than the 64 KB tail window', () => {
  /** 600 tiny assets → ~77 KB of central directory, past the tail window. */
  async function manyAssetContainerBytes(count: number): Promise<Uint8Array<ArrayBuffer>> {
    const assets = new AssetStore();
    const store = new DocumentStore({ assetStore: assets, document: createDocument() });
    for (let index = 0; index < count; index += 1) {
      const source = new Uint8Array(8);
      source[0] = index & 0xff;
      source[1] = (index >> 8) & 0xff;
      const metadata = await assets.register(new Blob([source], { type: 'image/png' }), {
        width: 2,
        height: 3,
      });
      store.add(
        createImage({
          id: `many-image-${index + 1}`,
          src: '',
          assetId: metadata.assetId,
          assetMetadata: metadata,
          size: { width: metadata.width, height: metadata.height },
        }),
        store.rootId,
      );
    }
    const container = await store.serializeContainer();
    return new Uint8Array(await container.arrayBuffer());
  }

  it('opens through the ranged reader when 600 assets push the directory past the window', async () => {
    const bytes = await manyAssetContainerBytes(600);
    // Sanity: the directory genuinely starts before the tail window.
    const reader = memoryReader(bytes);
    const assets = new AssetStore();
    const store = new DocumentStore({ assetStore: assets });
    await store.loadContainerRanged(reader, true);

    expect(store.documentStorageKind).toBe('studio-container');
    const layout = store.openedContainerLayout;
    expect(layout).not.toBeNull();
    if (layout === null) throw new Error('layout expected');
    expect(layout.assets.length).toBe(600);
    // The whole-directory fetch actually ran: one read larger than the tail
    // window itself (the directory + JSON entries + end record region).
    expect(reader.reads.some((read) => read.length > 96 * 1024)).toBe(true);
    // Every entry is registered deferred with its manifest byte length.
    for (const asset of layout.assets) {
      expect(assets.getMetadata(asset.assetId)?.byteLength).toBe(8);
    }
  });

  it('opens through the Blob path when 600 assets push the directory past the window', async () => {
    const bytes = await manyAssetContainerBytes(600);
    const opened = await openStudioContainer(new Blob([bytes]), new AssetStore());
    expect(opened.assetIds.length).toBe(600);
    expect(opened.layout).not.toBeNull();
    expect(opened.layout?.assets.length).toBe(600);
  });

  it('opens through the byte-array path when 600 assets push the directory past the window', async () => {
    const bytes = await manyAssetContainerBytes(600);
    const opened = await openStudioContainer(bytes.slice(), new AssetStore());
    expect(opened.assetIds.length).toBe(600);
    expect(opened.layout).not.toBeNull();
  });

  it('hydrates every one of the 600 deferred entries through the pump', async () => {
    const bytes = await manyAssetContainerBytes(600);
    const assets = new AssetStore();
    const store = new DocumentStore({ assetStore: assets });
    await store.loadContainerRanged(memoryReader(bytes), true);
    const report = await assets.hydrateAllDeferred(3);
    expect(report.assets).toBe(600);
    expect(report.hydrated).toBe(600);
    expect(report.failed).toBe(0);
    expect(report.bytes).toBe(600 * 8);
  });
});

describe('v52.16: the hydration pump yields to live camera gestures', () => {
  async function buildDeferredStore(): Promise<{ assets: AssetStore; ids: string[] }> {
    const assets = new AssetStore();
    const store = new DocumentStore({ assetStore: assets, document: createDocument() });
    const ids: string[] = [];
    for (let index = 0; index < 2; index += 1) {
      const metadata = await assets.register(
        new Blob([new Uint8Array([index, 1, 2, 3, index * 7])], { type: 'image/png' }),
        { width: 2, height: 3 },
      );
      ids.push(metadata.assetId);
      store.add(
        createImage({
          id: `yield-image-${index + 1}`,
          src: '',
          assetId: metadata.assetId,
          assetMetadata: metadata,
          size: { width: 2, height: 3 },
        }),
        store.rootId,
      );
    }
    const container = await store.serializeContainer();
    const bytes = new Uint8Array(await container.arrayBuffer());
    const reopenAssets = new AssetStore();
    const reopened = new DocumentStore({ assetStore: reopenAssets });
    await reopened.loadContainerRanged(memoryReader(bytes), true);
    return { assets: reopenAssets, ids };
  }

  it('parks its lanes while shouldYield holds, then hydrates everything', async () => {
    const { assets, ids } = await buildDeferredStore();
    const startedAt = Date.now();
    const YIELD_WINDOW_MS = 250;
    let yieldPolls = 0;
    const report = await assets.hydrateAllDeferred(2, undefined, {
      shouldYield: () => {
        yieldPolls += 1;
        return Date.now() - startedAt < YIELD_WINDOW_MS;
      },
    });
    // Nothing dropped: both assets hydrated through the parked pump.
    expect(report.assets).toBe(2);
    expect(report.hydrated).toBe(2);
    expect(report.failed).toBe(0);
    // The lanes actually parked: at least one poll waited out the window, and
    // the whole run spanned it (the pump observed the gesture, then resumed).
    expect(yieldPolls).toBeGreaterThanOrEqual(1);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(YIELD_WINDOW_MS);
    for (const id of ids) {
      expect(await assets.getSource(id)).not.toBeNull();
    }
  });

  it('runs straight through when no shouldYield is given (existing callers)', async () => {
    const { assets } = await buildDeferredStore();
    const report = await assets.hydrateAllDeferred(2);
    expect(report.hydrated).toBe(2);
    expect(report.failed).toBe(0);
  });
});

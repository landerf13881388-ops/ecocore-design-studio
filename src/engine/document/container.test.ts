import { describe, expect, it } from 'vitest';
import { AssetStore } from '../assets/asset-store';
import { createImage, createRect } from '../scene/factory';
import { createDocument } from './document';
import { loadDocument } from './persistence';
import { DocumentStore } from './store';
import {
  buildStudioContainerWrite,
  crc32,
  openStudioContainer,
  planIncrementalContainerWrite,
  type StudioContainerTailOp,
} from './container';

const sourceBytes = new Uint8Array([0, 1, 2, 3, 250, 251, 252]);

async function assetBackedStore(): Promise<{ store: DocumentStore; assetId: string }> {
  const assets = new AssetStore();
  const metadata = await assets.register(new Blob([sourceBytes], { type: 'image/png' }), {
    width: 2,
    height: 3,
  });
  const store = new DocumentStore({ assetStore: assets, document: createDocument() });
  store.add(
    createImage({
      id: 'asset-image',
      src: '',
      assetId: metadata.assetId,
      assetMetadata: metadata,
      size: { width: metadata.width, height: metadata.height },
    }),
    store.rootId,
  );
  return { store, assetId: metadata.assetId };
}

const THREE_SOURCE_BYTES = [
  new Uint8Array([0, 1, 2, 3, 4]),
  new Uint8Array([10, 20, 30, 40, 50, 60]),
  new Uint8Array([99, 88, 77, 66, 55, 44, 33]),
] as const;

async function threeAssetBackedStore(): Promise<{
  store: DocumentStore;
  assetIds: readonly string[];
}> {
  const assets = new AssetStore();
  const store = new DocumentStore({ assetStore: assets, document: createDocument() });
  const assetIds: string[] = [];
  for (const [index, bytes] of THREE_SOURCE_BYTES.entries()) {
    const metadata = await assets.register(new Blob([bytes], { type: 'image/png' }), {
      width: index + 2,
      height: index + 3,
    });
    assetIds.push(metadata.assetId);
    store.add(
      createImage({
        id: `asset-image-${index + 1}`,
        src: '',
        assetId: metadata.assetId,
        assetMetadata: metadata,
        size: { width: metadata.width, height: metadata.height },
      }),
      store.rootId,
    );
  }
  return { store, assetIds };
}

describe('Studio asset-backed document persistence', () => {
  it('keeps legacy fallback and exposes a diagnostic when hydration fails', async () => {
    const store = new DocumentStore();
    store.add(createImage({ id: 'broken-image', src: 'data:image/png;base64,%' }), store.rootId);
    const report = await store.hydrateAssets();
    expect(report.hydrated).toEqual([]);
    expect(report.failures[0]?.nodeId).toBe('broken-image');
    expect(store.getAssetDiagnostic('broken-image')).toMatch(/data URL/);
    const image = store.require('broken-image');
    expect(image.type === 'image' && image.src).toBe('data:image/png;base64,%');
  });

  it('hydrates a legacy data URL into AssetStore and keeps rendering lossless', async () => {
    const legacySource = 'data:image/png;base64,AAECAwT6+/w=';
    const legacy = createDocument();
    const sourceStore = new DocumentStore({ document: legacy });
    sourceStore.add(
      createImage({ id: 'legacy-image', src: legacySource, size: { width: 2, height: 3 } }),
      sourceStore.rootId,
    );

    const targetAssets = new AssetStore();
    const target = new DocumentStore({ assetStore: targetAssets });
    const report = await target.loadSerializedAndHydrate(JSON.stringify(sourceStore.document));

    expect(report.failures).toEqual([]);
    expect(report.hydrated).toEqual(['legacy-image']);
    const image = target.require('legacy-image');
    expect(image.type).toBe('image');
    if (image.type !== 'image' || image.assetId === undefined) throw new Error('expected hydrated image');
    expect(targetAssets.has(image.assetId)).toBe(true);
    expect(await targetAssets.getSource(image.assetId)).not.toBeNull();
    expect(image.src).toBeUndefined(); // successful hydration must drop the live legacy fallback

    const resolved = targetAssets.getObjectUrl(image.assetId);
    // jsdom may not expose createObjectURL; the AssetStore source remains
    // available for rendering and legacy serialization.
    expect(resolved === null || typeof resolved === 'string').toBe(true);
    expect(target.documentStorageKind).toBe('legacy-json');
  });

  it('hydrates legacy data before Save As instead of embedding a data URL in the container', async () => {
    const store = new DocumentStore();
    store.add(
      createImage({ id: 'legacy-save-as', src: 'data:image/png;base64,AAECAw==' }),
      store.rootId,
    );

    const container = await store.serializeContainer();
    const image = store.require('legacy-save-as');
    expect(image.type).toBe('image');
    if (image.type === 'image') expect(image.assetId).toMatch(/^sha256:/);

    const reopened = new DocumentStore();
    await reopened.loadContainer(container);
    const reopenedImage = reopened.require('legacy-save-as');
    expect(reopenedImage.type).toBe('image');
    if (reopenedImage.type === 'image') expect(reopenedImage.src).toBeUndefined();
  });

  it('keeps Save on a legacy backing kind as JSON and promotes only after explicit container success', async () => {
    const legacyStore = new DocumentStore();
    legacyStore.add(createImage({ id: 'legacy-save', src: 'data:image/png;base64,AA==' }), legacyStore.rootId);
    legacyStore.loadSerialized(JSON.stringify(legacyStore.document));
    const legacyPayload = await legacyStore.serializeForSave();
    expect(typeof legacyPayload).toBe('string');
    expect(legacyStore.documentStorageKind).toBe('legacy-json');
    expect(loadDocument(legacyPayload as string).nodes['legacy-save']?.type).toBe('image');

    const containerPayload = await legacyStore.serializeContainer();
    expect(legacyStore.documentStorageKind).toBe('legacy-json');
    legacyStore.markContainerSaved();
    expect(legacyStore.documentStorageKind).toBe('studio-container');
    expect(await legacyStore.serializeForSave()).toBeInstanceOf(Blob);
    expect(containerPayload).toBeInstanceOf(Blob);
  });

  it('keeps legacy Save JSON compatible after hydration', async () => {
    const { store } = await assetBackedStore();
    const legacy = await store.serializeLegacy();
    const loaded = loadDocument(legacy);
    const image = loaded.nodes['asset-image'];
    expect(image?.type).toBe('image');
    if (image?.type === 'image') {
      expect(image.assetId).toBeUndefined();
      expect(image.src).toMatch(/^data:image\/png;base64,/);
    }
    expect(store.documentStorageKind).toBe('memory');
  });

  it('round-trips three independent asset sources with reference-only document nodes', async () => {
    const { store, assetIds } = await threeAssetBackedStore();
    const container = await store.serializeContainer();
    const reopenedAssets = new AssetStore();
    const reopened = new DocumentStore({ assetStore: reopenedAssets });
    await reopened.loadContainer(container);

    for (const [index, assetId] of assetIds.entries()) {
      const image = reopened.require(`asset-image-${index + 1}`);
      expect(image.type).toBe('image');
      if (image.type === 'image') {
        expect(image.assetId).toBe(assetId);
        expect(image.src).toBeUndefined();
      }
      const source = await reopenedAssets.getSource(assetId);
      expect(source).not.toBeNull();
      expect(new Uint8Array(await (source as Blob).arrayBuffer())).toEqual(THREE_SOURCE_BYTES[index]);
    }
  });

  it('round-trips legacy three-image JSON through hydration and Save As container', async () => {
    const sourceStore = new DocumentStore();
    const legacySources = ['AAECAwQ=', 'ChQeMjx=', 'WVhNQis='];
    for (const [index, src] of legacySources.entries()) {
      sourceStore.add(
        createImage({ id: `legacy-three-${index + 1}`, src: `data:image/png;base64,${src}` }),
        sourceStore.rootId,
      );
    }

    const hydrated = new DocumentStore();
    const report = await hydrated.loadSerializedAndHydrate(JSON.stringify(sourceStore.document));
    expect(report.failures).toEqual([]);
    expect(report.hydrated).toEqual(['legacy-three-1', 'legacy-three-2', 'legacy-three-3']);

    const container = await hydrated.serializeContainer();
    const reopened = new DocumentStore();
    await reopened.loadContainer(container);
    for (const index of [1, 2, 3]) {
      const image = reopened.require(`legacy-three-${index}`);
      expect(image.type).toBe('image');
      if (image.type === 'image') {
        expect(image.assetId).toMatch(/^sha256:/);
        expect(image.src).toBeUndefined();
      }
    }
  });

  it('writes and reopens a ZIP container with reference-only document data and exact bytes', async () => {
    const { store, assetId } = await assetBackedStore();
    const container = await store.serializeContainer();
    const bytes = new Uint8Array(await container.arrayBuffer());
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);

    const reopenedAssets = new AssetStore();
    const reopened = new DocumentStore({ assetStore: reopenedAssets });
    await reopened.loadContainer(container);

    expect(reopened.documentStorageKind).toBe('studio-container');
    const image = reopened.require('asset-image');
    expect(image.type).toBe('image');
    if (image.type === 'image') {
      expect(image.assetId).toBe(assetId);
      expect(image.src).toBeUndefined();
    }
    const reopenedSource = await reopenedAssets.getSource(assetId);
    expect(reopenedSource).not.toBeNull();
    expect(new Uint8Array(await (reopenedSource as Blob).arrayBuffer())).toEqual(sourceBytes);
  });

  it('does not mutate the document when a container Save cannot resolve an asset', async () => {
    const assets = new AssetStore();
    const store = new DocumentStore({ assetStore: assets });
    const image = store.add(
      createImage({
        id: 'missing-source',
        src: '',
        assetId: 'sha256:missing',
        assetMetadata: { mime: 'image/png', byteLength: 1, width: 1, height: 1 },
        size: { width: 1, height: 1 },
      }),
      store.rootId,
    );
    await expect(store.serializeContainer()).rejects.toThrow(/source is unavailable/);
    expect(store.require(image.id)).toEqual(image);
  });

  it('v49: serialises deterministically through the segment writer and round-trips', async () => {
    const { store, assetId } = await assetBackedStore();
    const first = await store.serializeContainerWrite();

    // The declared file size must match the streamed segments exactly.
    const segmentBytes = first.segments.reduce(
      (total, segment) => total + (segment instanceof Blob ? segment.size : segment.byteLength),
      0,
    );
    expect(first.byteLength).toBe(segmentBytes);

    const blob = first.toBlob();
    expect(blob.size).toBe(first.byteLength);

    const reopened = new DocumentStore();
    await reopened.loadContainer(blob);
    const image = reopened.require('asset-image');
    expect(image.type).toBe('image');
    if (image.type === 'image') expect(image.assetId).toBe(assetId);

    // A second Save reuses the memoised checksums and stays byte-identical
    // (the ZIP writer stamps no timestamps), so Save As is diff-safe.
    const second = await store.serializeContainerWrite();
    expect(new Uint8Array(await second.toBlob().arrayBuffer())).toEqual(
      new Uint8Array(await blob.arrayBuffer()),
    );
  });

  it('v51: byte-path Open keeps the manifest length guard on every asset', async () => {
    const { store, assetId } = await assetBackedStore();
    const bytes = new Uint8Array(await (await store.serializeContainer()).arrayBuffer());

    const expectedPath = `assets/${assetId.replace(/^sha256:/, 'sha256-')}.bin`;
    // v51: the byte path trusts the manifest's content ids exactly like the
    // Blob path has since v50 — the file was written by this app. A silently
    // FLIPPED payload byte is therefore not detectable, but an entry whose
    // length disagrees with the manifest still is: shrink the asset's sizes
    // in its CENTRAL-directory record and the reader must refuse to register.
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let patched = false;
    for (let offset = 0; offset + 46 <= bytes.length; offset += 1) {
      if (view.getUint32(offset, true) !== 0x02014b50) continue;
      const nameLength = view.getUint16(offset + 28, true);
      const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
      if (name === expectedPath) {
        view.setUint32(offset + 20, view.getUint32(offset + 20, true) - 1, true);
        view.setUint32(offset + 24, view.getUint32(offset + 24, true) - 1, true);
        patched = true;
        break;
      }
    }
    expect(patched).toBe(true);

    const reopened = new DocumentStore();
    await expect(reopened.loadContainer(bytes)).rejects.toThrow(/unexpected length/);
  });

  it('v51: byte-path Open reconstructs the on-disk layout for tail-only saves', async () => {
    const { store } = await assetBackedStore();
    const bytes = new Uint8Array(await (await store.serializeContainer()).arrayBuffer());

    const reopened = new DocumentStore();
    await reopened.loadContainer(bytes);
    const layout = reopened.openedContainerLayout;
    expect(layout).not.toBeNull();
    if (layout === null) throw new Error('layout was not reconstructed');
    // The layout must describe exactly this file: the tail offset sits before
    // document.json, every asset precedes it, and the total matches.
    expect(layout.byteLength).toBe(bytes.length);
    for (const asset of layout.assets) {
      expect(asset.offset + 30 + `assets/${asset.assetId.replace(/^sha256:/, 'sha256-')}.bin`.length + asset.byteLength).toBeLessThanOrEqual(layout.tailOffset);
    }
  });
});

// ---------------------------------------------------------------------------
// v50 — incremental tail saves
// ---------------------------------------------------------------------------

/** Applies positional tail ops to a file image, exactly like a real stream. */
async function applyTailOps(
  file: Uint8Array,
  ops: readonly StudioContainerTailOp[],
  finalLength: number,
): Promise<Uint8Array<ArrayBuffer>> {
  let bytes: Uint8Array<ArrayBuffer> = new Uint8Array(file.slice());
  for (const op of ops) {
    const chunk =
      op.data instanceof Blob
        ? new Uint8Array(await op.data.arrayBuffer())
        : (op.data as Uint8Array<ArrayBuffer>);
    if (op.position + chunk.byteLength > bytes.byteLength) {
      const grown = new Uint8Array(op.position + chunk.byteLength);
      grown.set(bytes);
      bytes = grown;
    }
    bytes.set(chunk, op.position);
  }
  if (bytes.byteLength > finalLength) bytes = bytes.slice(0, finalLength);
  return bytes;
}

describe('v50 incremental container saves', () => {
  it('a tail-only save of an unchanged asset set is byte-identical to a full rewrite', async () => {
    const { store } = await threeAssetBackedStore();
    const first = await store.serializeContainerWrite();
    const file = new Uint8Array(await first.toBlob().arrayBuffer());
    expect(first.layout.assets).toHaveLength(3);
    expect(first.layout.tailOffset).toBeGreaterThan(0);

    // Mutate ONLY mutable state: add a rectangle, rename nothing about assets.
    store.add(
      createRect({ id: 'tail-rect', size: { width: 10, height: 10 } }),
      store.rootId,
    );
    const second = await store.serializeContainerWrite();
    const tail = planIncrementalContainerWrite(second, first.layout);
    expect(tail).not.toBeNull();
    // The tail moves strictly fewer bytes than a full rewrite, and no
    // old-asset byte is re-written: every op lands at/after the old tail.
    let tailBytes = 0;
    for (const op of tail!.writes) {
      tailBytes += op.data instanceof Blob ? op.data.size : op.data.byteLength;
    }
    expect(tailBytes).toBeLessThan(second.byteLength);
    expect(
      tail!.writes.every((op) => op.position >= first.layout.tailOffset),
    ).toBe(true);

    const patched = await applyTailOps(file, tail!.writes, tail!.byteLength);
    const full = new Uint8Array(await second.toBlob().arrayBuffer());
    expect(Array.from(patched)).toEqual(Array.from(full));
  });

  it('a tail-only save that appends a new asset is byte-identical to a full rewrite', async () => {
    const { store, assetIds } = await threeAssetBackedStore();
    const first = await store.serializeContainerWrite();
    const file = new Uint8Array(await first.toBlob().arrayBuffer());

    // Import one more image after the first save.
    const extraBytes = new Uint8Array([7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7]);
    const metadata = await store.assetStore.register(new Blob([extraBytes], { type: 'image/png' }), {
      width: 4,
      height: 4,
    });
    store.add(
      createImage({
        id: 'asset-image-4',
        src: '',
        assetId: metadata.assetId,
        assetMetadata: metadata,
        size: { width: 4, height: 4 },
      }),
      store.rootId,
    );
    const second = await store.serializeContainerWrite();
    expect(second.layout.assets).toHaveLength(assetIds.length + 1);

    const tail = planIncrementalContainerWrite(second, first.layout);
    expect(tail).not.toBeNull();
    const patched = await applyTailOps(file, tail!.writes, tail!.byteLength);
    const full = new Uint8Array(await second.toBlob().arrayBuffer());
    expect(Array.from(patched)).toEqual(Array.from(full));

    // And the patched file actually opens with the fourth asset present.
    const opened = await openStudioContainer(new Blob([patched]), new AssetStore());
    expect(Object.keys(opened.manifest.assets)).toHaveLength(assetIds.length + 1);
    expect(opened.document.nodes['asset-image-4']?.type).toBe('image');
  });

  it('a tail-only save survives asset REMOVALS by leaving dead bytes behind', async () => {
    const { store, assetIds } = await threeAssetBackedStore();
    const first = await store.serializeContainerWrite();
    const file = new Uint8Array(await first.toBlob().arrayBuffer());
    expect(assetIds.length).toBeGreaterThanOrEqual(3);

    // Remove one image node: its bytes stay on disk as unreachable dead
    // weight, the fresh central directory simply omits the entry.
    store.remove('asset-image-2');
    const second = await store.serializeContainerWrite();
    expect(second.layout.assets).toHaveLength(2);
    const tail = planIncrementalContainerWrite(second, first.layout);
    expect(tail).not.toBeNull();
    // The tail moves strictly fewer bytes than a full rewrite.
    let tailBytes = 0;
    for (const op of tail!.writes) {
      tailBytes += op.data instanceof Blob ? op.data.size : op.data.byteLength;
    }
    expect(tailBytes).toBeLessThan(second.byteLength);

    const patched = await applyTailOps(file, tail!.writes, tail!.byteLength);
    expect(patched.byteLength).toBe(tail!.byteLength);
    // The removed asset's bytes are dead weight, NOT part of the archive:
    // the rebuilt central directory does not list it.
    const assets = new AssetStore();
    const opened = await openStudioContainer(new Blob([patched]), assets);
    expect(Object.keys(opened.manifest.assets)).toHaveLength(2);
    expect(opened.manifest.assets[assetIds[1]!]).toBeUndefined();
    for (const assetId of Object.keys(opened.manifest.assets)) {
      expect(assets.has(assetId)).toBe(true);
    }
    // The realized layout records survivors at their ORIGINAL offsets, so
    // the NEXT save can keep the tail-only chain going.
    expect(tail!.layout.assets.map((asset) => asset.assetId)).toEqual(
      Object.keys(opened.manifest.assets),
    );
    const third = await store.serializeContainerWrite();
    expect(planIncrementalContainerWrite(third, tail!.layout)).not.toBeNull();
  });

  it('hands a heavily-depleted file back to the full path for compaction', async () => {
    const { store } = await threeAssetBackedStore();
    const first = await store.serializeContainerWrite();
    // Removing one of three assets is normally absorbed as dead weight…
    store.remove('asset-image-2');
    const second = await store.serializeContainerWrite();
    expect(second.layout.assets).toHaveLength(2);
    expect(planIncrementalContainerWrite(second, first.layout)).not.toBeNull();

    // …but when the previous file is barely larger than its asset region,
    // the dead weight dominates it and compaction (full rewrite) wins.
    const sparseLayout = {
      assets: first.layout.assets,
      tailOffset: first.layout.tailOffset,
      byteLength: first.layout.tailOffset + 1,
    };
    expect(planIncrementalContainerWrite(second, sparseLayout)).toBeNull();
  });

  it('a patched file reopens losslessly through the container Open path', async () => {
    const { store } = await threeAssetBackedStore();
    const first = await store.serializeContainerWrite();
    const file = new Uint8Array(await first.toBlob().arrayBuffer());

    // Move an image (mutable document state only) and save incrementally.
    store.setPosition('asset-image-1', { x: 123, y: 45 });
    const second = await store.serializeContainerWrite();
    const tail = planIncrementalContainerWrite(second, first.layout);
    expect(tail).not.toBeNull();
    const patched = await applyTailOps(file, tail!.writes, tail!.byteLength);

    const assets = new AssetStore();
    const opened = await openStudioContainer(new Blob([patched]), assets);
    expect(loadDocument(JSON.stringify(opened.document))).toBeTruthy();
    const moved = opened.document.nodes['asset-image-1'];
    expect(moved?.type).toBe('image');
    if (moved?.type === 'image') {
      expect(moved.position.x).toBe(123);
      expect(moved.position.y).toBe(45);
    }
    for (const assetId of Object.keys(opened.manifest.assets)) {
      expect(assets.has(assetId)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// v50 — Blob (zero-copy) Open path
// ---------------------------------------------------------------------------

describe('v50 blob container opens', () => {
  it('crc32 matches the IEEE 802.3 known vector (slice-by-eight tables)', () => {
    const vector = new TextEncoder().encode('123456789');
    expect(crc32(vector)).toBe(0xcbf43926);
    // Odd lengths exercise the trailing byte loop.
    expect(crc32(new Uint8Array([1]))).toBe(0xa505df1b);
  });

  it('opens a container from a Blob slice-wise and reconstructs its on-disk layout', async () => {
    const { store, assetIds } = await threeAssetBackedStore();
    const blob = await store.serializeContainer();

    const assets = new AssetStore();
    const opened = await openStudioContainer(blob, assets);
    expect(opened.assetIds).toEqual(assetIds);
    for (const [index, assetId] of assetIds.entries()) {
      const source = await assets.getSource(assetId);
      expect(source).not.toBeNull();
      expect(new Uint8Array(await (source as Blob).arrayBuffer())).toEqual(
        THREE_SOURCE_BYTES[index],
      );
    }
    // The layout matches the file exactly: asset offsets, tail start, size.
    expect(opened.layout).not.toBeNull();
    const layout = opened.layout!;
    expect(layout.byteLength).toBe(blob.size);
    expect(layout.tailOffset).toBeGreaterThan(0);
    expect(layout.assets).toHaveLength(assetIds.length);
    let previousEnd = 0;
    for (const asset of layout.assets) {
      expect(asset.offset).toBeGreaterThanOrEqual(previousEnd);
      previousEnd = asset.offset + asset.byteLength;
    }
    expect(layout.tailOffset).toBeGreaterThanOrEqual(previousEnd);
  });

  it('the FIRST save after a Blob open is already tail-only', async () => {
    const { store } = await threeAssetBackedStore();
    const blob = await store.serializeContainer();

    // Reopen through the Blob reader (as the browser Open path does).
    const reopened = new DocumentStore();
    await reopened.loadContainer(blob, true);
    const layout = reopened.openedContainerLayout;
    expect(layout).not.toBeNull();
    expect(layout!.byteLength).toBe(blob.size);

    // Mutate and plan against the OPENED file's layout.
    reopened.add(
      createRect({ id: 'post-open-rect', size: { width: 8, height: 8 } }),
      reopened.rootId,
    );
    const write = await reopened.serializeContainerWrite();
    const tail = planIncrementalContainerWrite(write, layout!);
    expect(tail).not.toBeNull();

    // The tail ops turn the ORIGINAL blob into the new archive byte-for-byte.
    const original = new Uint8Array(await blob.arrayBuffer());
    const patched = await applyTailOps(original, tail!.writes, tail!.byteLength);
    const full = new Uint8Array(await write.toBlob().arrayBuffer());
    expect(Array.from(patched)).toEqual(Array.from(full));
  });
});

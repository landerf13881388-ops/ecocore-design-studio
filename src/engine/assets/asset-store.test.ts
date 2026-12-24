import { describe, expect, it } from 'vitest';
import { AssetStore, type DecodedAsset } from './asset-store';

function makeDecoder(calls: { id: string }[], closes: { id: string }[]) {
  return async (
    source: Blob,
    metadata: { assetId: string; width: number; height: number },
  ): Promise<DecodedAsset<{ sourceSize: number }>> => {
    calls.push({ id: metadata.assetId });
    return {
      value: { sourceSize: source.size },
      width: metadata.width,
      height: metadata.height,
      decodedBytes: metadata.width * metadata.height * 4,
      close: () => closes.push({ id: metadata.assetId }),
    };
  };
}

async function registerImage(
  store: AssetStore<{ sourceSize: number }>,
  label: string,
  width: number,
  height = 1,
) {
  const metadata = await store.register(new Blob([label], { type: 'image/jpeg' }), {
    width,
    height,
  });
  store.retain(metadata.assetId, 'document');
  return metadata;
}

describe('AssetStore', () => {
  it('uses the same SHA-256 identity for already-decoded synchronous bytes', () => {
    const store = new AssetStore();
    const metadata = store.registerBytes(new TextEncoder().encode('abc'), {
      mime: 'text/plain',
      width: 1,
      height: 1,
    });
    expect(metadata.assetId).toBe('sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(metadata.byteLength).toBe(3);
  });

  it('registers a legacy data URL with the same content-addressed identity', async () => {
    const store = new AssetStore();
    const metadata = store.registerDataUrl('data:image/png;base64,aGVsbG8=', {
      width: 2,
      height: 3,
    });

    expect(metadata.assetId).toBe('sha256:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
    expect(metadata).toMatchObject({ mime: 'image/png', byteLength: 5, width: 2, height: 3 });
    expect(await (await store.getSource(metadata.assetId))?.text()).toBe('hello');
  });

  it('deduplicates source bytes by SHA-256 and exposes original Blob bytes', async () => {
    const store = new AssetStore<{ sourceSize: number }>();
    const source = new Blob(['same image'], { type: 'image/jpeg' });
    const first = await store.register(source, { width: 10, height: 20 });
    const second = await store.register(new Blob(['same image'], { type: 'image/jpeg' }), {
      width: 10,
      height: 20,
    });

    expect(second.assetId).toBe(first.assetId);
    expect(second.assetId).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(await (await store.getSource(first.assetId))?.text()).toBe('same image');
    expect(store.stats()).toMatchObject({ compressedBytes: source.size, entries: 1 });
  });

  it('shares one decode across concurrent acquisitions and releases pins by reason', async () => {
    const calls: { id: string }[] = [];
    const closes: { id: string }[] = [];
    const store = new AssetStore<{ sourceSize: number }>({
      decoder: makeDecoder(calls, closes),
    });
    const image = await registerImage(store, 'decode-once', 4, 4);

    const [first, second] = await Promise.all([
      store.acquireDecoded(image.assetId, 'paint'),
      store.acquireDecoded(image.assetId, 'inspector'),
    ]);
    expect(first).toBe(second);
    expect(calls).toHaveLength(1);
    expect(store.stats().decodedBytes).toBe(64);

    store.releaseDecoded(image.assetId, 'paint');
    expect(store.stats().decodedBytes).toBe(64);
    store.releaseDecoded(image.assetId, 'inspector');
    expect(closes).toHaveLength(0);

    store.release(image.assetId, 'document');
    expect(closes).toHaveLength(1);
    expect(store.stats().entries).toBe(0);
  });

  it('evicts unpinned decoded assets by pixel bytes down to the target budget', async () => {
    const calls: { id: string }[] = [];
    const closes: { id: string }[] = [];
    const store = new AssetStore<{ sourceSize: number }>({
      softBudgetBytes: 100,
      targetBudgetBytes: 60,
      decoder: makeDecoder(calls, closes),
    });
    const first = await registerImage(store, 'first', 10);
    const second = await registerImage(store, 'second', 10);
    const third = await registerImage(store, 'third', 10);

    await store.acquireDecoded(first.assetId, 'paint');
    store.releaseDecoded(first.assetId, 'paint');
    await store.acquireDecoded(second.assetId, 'paint');
    store.releaseDecoded(second.assetId, 'paint');
    await store.acquireDecoded(third.assetId, 'paint');
    store.releaseDecoded(third.assetId, 'paint');

    expect(store.stats().decodedBytes).toBe(40);
    expect(closes.map(({ id }) => id)).toEqual([first.assetId, second.assetId]);
    expect(calls.filter(({ id }) => id === third.assetId)).toHaveLength(1);
  });

  it('keeps a pinned image above the soft budget and evicts another candidate first', async () => {
    const closes: { id: string }[] = [];
    const store = new AssetStore<{ sourceSize: number }>({
      softBudgetBytes: 100,
      targetBudgetBytes: 60,
      decoder: makeDecoder([], closes),
    });
    const large = await registerImage(store, 'large', 40);
    const other = await registerImage(store, 'other', 10);

    await store.acquireDecoded(large.assetId, 'active-drag');
    await store.acquireDecoded(other.assetId, 'paint');
    store.releaseDecoded(other.assetId, 'paint');

    expect(store.stats().decodedBytes).toBe(160);
    expect(closes.map(({ id }) => id)).toContain(other.assetId);
    expect(store.stats().decodedBytes).toBe(160);

    store.releaseDecoded(large.assetId, 'active-drag');
    expect(store.stats().decodedBytes).toBe(0);
  });

  it('updates LRU order when an unpinned asset is accessed again', async () => {
    const closes: { id: string }[] = [];
    const store = new AssetStore<{ sourceSize: number }>({
      softBudgetBytes: 100,
      targetBudgetBytes: 60,
      decoder: makeDecoder([], closes),
    });
    const first = await registerImage(store, 'lru-first', 10);
    const second = await registerImage(store, 'lru-second', 10);
    const third = await registerImage(store, 'lru-third', 10);

    await store.acquireDecoded(first.assetId, 'paint');
    store.releaseDecoded(first.assetId, 'paint');
    await store.acquireDecoded(second.assetId, 'paint');
    store.releaseDecoded(second.assetId, 'paint');
    await store.acquireDecoded(first.assetId, 'inspector');
    store.releaseDecoded(first.assetId, 'inspector');
    await store.acquireDecoded(third.assetId, 'paint');
    store.releaseDecoded(third.assetId, 'paint');

    expect(closes.map(({ id }) => id)).toEqual([second.assetId, first.assetId]);
  });

  it('rejects releasing an unknown pin or retention', async () => {
    const store = new AssetStore<{ sourceSize: number }>();
    const image = await registerImage(store, 'guard', 1);

    expect(() => store.releaseDecoded(image.assetId, 'missing')).toThrow(/no decoded pin/);
    expect(() => store.release(image.assetId, 'history')).toThrow(/no history retention/);
    expect(() => store.release('sha256:missing', 'document')).toThrow(/Unknown asset/);
  });
});

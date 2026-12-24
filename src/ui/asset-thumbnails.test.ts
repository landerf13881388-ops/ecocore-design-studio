// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDocument } from '../engine/document/document';
import { DocumentStore } from '../engine/document/store';
import {
  ensureAssetThumbnail,
  resetAssetThumbnailsForTest,
} from './asset-thumbnails';

/**
 * v48 thumbnail pipeline. jsdom has no createImageBitmap, no canvas 2D
 * context and no URL.createObjectURL — which makes it the perfect harness
 * for the DEGRADED paths: every generation must resolve (never hang, never
 * throw), the result must be cached, concurrent callers must share one
 * queue entry, and the reset hook must restore a clean slate. The happy
 * (resize + encode) path is browser-only and is exercised by the e2e run.
 */

function storeWithPng(): { store: DocumentStore; assetId: string } {
  const store = new DocumentStore({ document: createDocument() });
  const metadata = store.assetStore.registerBytes(new Uint8Array([1, 2, 3, 4]), {
    mime: 'image/png',
    width: 4000,
    height: 3000,
  });
  return { store, assetId: metadata.assetId };
}

beforeEach(() => {
  resetAssetThumbnailsForTest();
});

afterEach(() => {
  resetAssetThumbnailsForTest();
});

describe('asset thumbnails', () => {
  it('resolves null for raster sources in a hostile environment and caches the result', async () => {
    const { store, assetId } = storeWithPng();
    await expect(ensureAssetThumbnail(store, assetId)).resolves.toBeNull();
    // Second call resolves from the cache — identical result.
    await expect(ensureAssetThumbnail(store, assetId)).resolves.toBeNull();
  });

  it('shares one queue entry between concurrent requests for the same asset', async () => {
    const { store, assetId } = storeWithPng();
    const first = ensureAssetThumbnail(store, assetId);
    const second = ensureAssetThumbnail(store, assetId);
    expect(second).toBe(first);
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(b);
  });

  it('never rejects even when the asset bytes are unreadable', async () => {
    const { store, assetId } = storeWithPng();
    // Force the source read to fail.
    vi.spyOn(store.assetStore, 'getSource').mockRejectedValue(new Error('boom'));
    await expect(ensureAssetThumbnail(store, assetId)).resolves.toBeNull();
  });

  it('reset clears cached results so a later request re-resolves', async () => {
    const { store, assetId } = storeWithPng();
    await ensureAssetThumbnail(store, assetId);
    resetAssetThumbnailsForTest();
    // After the reset the cache is empty; the request still resolves (no
    // dangling state from the previous run).
    await expect(ensureAssetThumbnail(store, assetId)).resolves.toBeNull();
  });
});

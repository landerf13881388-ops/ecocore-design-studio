import { describe, expect, it } from 'vitest';
import { AssetStore } from '../src/engine/assets/asset-store';
import { createImage } from '../src/engine/scene/factory';
import { createDocument } from '../src/engine/document/document';
import { DocumentStore } from '../src/engine/document/store';
import {
  openStudioContainer,
  planIncrementalContainerWrite,
} from '../src/engine/document/container';

/**
 * v50 perf probe: 160 imported images (~1 MB each of pseudo-random bytes —
 * incompressible, like real photos), one placed per node. Measures:
 *   1. first container build after import (CRC cold)
 *   2. full container build (CRC warm)
 *   3. Blob OPEN (the zero-copy reader)
 *   4. the tail plan for the first save AFTER that open (layout priming)
 *   5. tail plan with a removal (dead bytes instead of full rewrite)
 */

const IMAGE_COUNT = 160;
const BYTES_PER_IMAGE = 1024 * 1024;

function pseudoBytes(seed: number, length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  let state = seed >>> 0;
  for (let index = 0; index < length; index += 1) {
    state = (state * 1664525 + 1013904223) >>> 0;
    bytes[index] = state & 0xff;
  }
  return bytes;
}

async function populatedStore() {
  const assets = new AssetStore();
  const store = new DocumentStore({ assetStore: assets, document: createDocument() });
  for (let index = 0; index < IMAGE_COUNT; index += 1) {
    const bytes = pseudoBytes(index + 1, BYTES_PER_IMAGE);
    const metadata = await assets.register(new Blob([bytes], { type: 'image/jpeg' }), {
      width: 1024,
      height: 768,
    });
    store.add(
      createImage({
        id: `bench-image-${index}`,
        src: '',
        assetId: metadata.assetId,
        assetMetadata: metadata,
        size: { width: 1024, height: 768 },
      }),
      store.rootId,
    );
  }
  return { store };
}

function ms(label: string, started: number): number {
  const elapsed = performance.now() - started;
  console.info(`[bench160] ${label}: ${elapsed.toFixed(0)} ms`);
  return elapsed;
}

describe('v50 perf probe: 160 x 1MB images', () => {
  it('measures build / open / tail-plan timings', async () => {
    const started = performance.now();
    const { store } = await populatedStore();
    ms('import+register 160 images', started);

    // 1. First build — CRC is cold for every asset.
    let t = performance.now();
    const first = await store.serializeContainerWrite();
    ms('FIRST container build (CRC cold)', t);
    expect(first.layout.assets).toHaveLength(IMAGE_COUNT);

    // 2. Warm rebuild — the actual per-save JS cost on the full path.
    t = performance.now();
    const second = await store.serializeContainerWrite();
    ms('warm full container build', t);
    expect(second.byteLength).toBe(first.byteLength);

    const blob = first.toBlob();
    console.info(`[bench160] container size: ${(blob.size / 1048576).toFixed(1)} MB`);

    // 3. Open through the zero-copy Blob reader.
    t = performance.now();
    const opened = await openStudioContainer(blob, new AssetStore());
    ms('Blob open (slice-wise, no hashing)', t);
    expect(opened.layout).not.toBeNull();
    expect(opened.layout!.assets).toHaveLength(IMAGE_COUNT);

    // 4. Tail plan for a save right after that open (layout primed).
    t = performance.now();
    const tail = planIncrementalContainerWrite(second, opened.layout!);
    ms('tail plan after open (first save)', t);
    expect(tail).not.toBeNull();
    let tailBytes = 0;
    for (const op of tail!.writes) tailBytes += op.data instanceof Blob ? op.data.size : op.data.byteLength;
    console.info(
      `[bench160] tail write moves ${(tailBytes / 1024).toFixed(1)} KB of ${(blob.size / 1048576).toFixed(1)} MB`,
    );
    expect(tailBytes).toBeLessThan(512 * 1024);

    // 5. A save that removes 10 images still stays tail-only (dead bytes).
    for (let index = 0; index < 10; index += 1) store.remove(`bench-image-${index}`);
    t = performance.now();
    const afterRemoval = await store.serializeContainerWrite();
    const removalTail = planIncrementalContainerWrite(afterRemoval, tail!.layout);
    ms('build+tail plan after removing 10 images', t);
    expect(removalTail).not.toBeNull();
    expect(afterRemoval.layout.assets).toHaveLength(IMAGE_COUNT - 10);
  }, 120000);
});

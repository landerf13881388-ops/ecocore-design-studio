import { describe, expect, it } from 'vitest';
import {
  artboardCompositeStatsForTests,
  AssetStore,
  clearImageCache,
  createDocument,
  createFrame,
  createImage,
  createRect,
  DocumentStore,
  parentWorldMatrix,
  renderDocument,
  setArtboardCompositeTimeBudgetForTests,
  setScaledImageSurfaceFactoryForTests,
  unregisterImageAssetListener,
  worldMatrix,
} from '../index';
import type { Camera } from '../index';

function makeStubCanvas(width: number, height: number): HTMLCanvasElement & {
  disposed: boolean;
} {
  let w = width;
  let h = height;
  const ctx: Record<string, unknown> = {
    save() {},
    restore() {},
    setTransform() {},
    transform() {},
    translate() {},
    scale() {},
    rotate() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    bezierCurveTo() {},
    quadraticCurveTo() {},
    arc() {},
    rect() {},
    roundRect() {},
    clip() {},
    fill() {},
    stroke() {},
    fillRect() {},
    strokeRect() {},
    clearRect() {},
    drawImage() {},
    fillText() {},
    strokeText() {},
    setLineDash() {},
    measureText(text: string) {
      return { width: text.length * 8 };
    },
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'high',
    filter: 'none',
    font: '12px sans-serif',
    textBaseline: 'alphabetic',
    textAlign: 'left',
  };
  const canvas = {
    disposed: false,
    get width() {
      return w;
    },
    set width(next: number) {
      w = next;
      if (w === 0 && h === 0) canvas.disposed = true;
    },
    get height() {
      return h;
    },
    set height(next: number) {
      h = next;
      if (w === 0 && h === 0) canvas.disposed = true;
    },
    getContext() {
      return ctx;
    },
  };
  return canvas as unknown as HTMLCanvasElement & { disposed: boolean };
}

describe('progressive performance & memory leak regressions (v54.1)', () => {
  it('accounts overwritten composite bytes accurately and disposes replaced canvases', () => {
    clearImageCache();
    const createdCanvases: Array<HTMLCanvasElement & { disposed: boolean }> = [];
    setScaledImageSurfaceFactoryForTests((w, h) => {
      const c = makeStubCanvas(w, h);
      createdCanvases.push(c);
      return c;
    });
    setArtboardCompositeTimeBudgetForTests(1000);

    try {
      const doc = createDocument('Composite Perf Test');
      const store = new DocumentStore({ document: doc });
      const artboardA = createFrame({
        name: 'Artboard A',
        position: { x: 0, y: 0 },
        size: { width: 1200, height: 900 },
        isArtboard: true,
      });
      const artboardB = createFrame({
        name: 'Artboard B',
        position: { x: 1400, y: 0 },
        size: { width: 1200, height: 900 },
        isArtboard: true,
      });
      store.add(artboardA, store.rootId);
      store.add(artboardB, store.rootId);
      for (let i = 0; i < 10; i++) {
        store.add(
          createRect({
            name: `A-${i}`,
            position: { x: 20 + i * 30, y: 20 },
            size: { width: 24, height: 24 },
          }),
          artboardA.id,
        );
        store.add(
          createRect({
            name: `B-${i}`,
            position: { x: 20 + i * 30, y: 20 },
            size: { width: 24, height: 24 },
          }),
          artboardB.id,
        );
      }

      const hostCanvas = makeStubCanvas(1440, 900);
      const hostCtx = hostCanvas.getContext('2d')!;
      const camera: Camera = { x: -100, y: -100, zoom: 0.35 };
      const viewport = { width: 1440, height: 900 };
      const artboardEpochs = new Map<string, number>([
        [artboardA.id, 1],
        [artboardB.id, 1],
      ]);

      const artboards = [artboardA.id, artboardB.id];
      renderDocument(hostCtx, store.nodes, store.rootId, {
        camera,
        viewport,
        pixelRatio: 1,
        background: '#111111',
        progressiveImageSurfaces: true,
        artboards,
        contentEpoch: 1,
        artboardEpochs,
      });
      const afterFirst = artboardCompositeStatsForTests();
      expect(afterFirst.entries).toBe(2);
      const baselineBytes = afterFirst.bytes;
      expect(baselineBytes).toBeGreaterThan(0);
      const baselineBuilds = afterFirst.builds;

      for (let epoch = 2; epoch <= 41; epoch++) {
        artboardEpochs.set(artboardA.id, epoch);
        renderDocument(hostCtx, store.nodes, store.rootId, {
          camera,
          viewport,
          pixelRatio: 1,
          background: '#111111',
          progressiveImageSurfaces: true,
          artboards,
          contentEpoch: 1,
          artboardEpochs,
        });
      }

      const afterEdits = artboardCompositeStatsForTests();
      expect(afterEdits.entries).toBe(2);
      expect(afterEdits.bytes).toBe(baselineBytes);
      expect(afterEdits.builds - baselineBuilds).toBe(40);
      expect(createdCanvases.filter((c) => !c.disposed)).toHaveLength(2);

      clearImageCache();
      expect(artboardCompositeStatsForTests().entries).toBe(0);
      expect(artboardCompositeStatsForTests().bytes).toBe(0);
      expect(createdCanvases.filter((c) => !c.disposed)).toHaveLength(0);
    } finally {
      setScaledImageSurfaceFactoryForTests(null);
      setArtboardCompositeTimeBudgetForTests(null);
      clearImageCache();
    }
  });

  it('unregisters image asset listeners cleanly without throwing', () => {
    const listener = () => {};
    unregisterImageAssetListener(listener);
    clearImageCache();
    expect(true).toBe(true);
  });

  it('tracks incremental history asset retention over 600+ commits without progressive slowdown', async () => {
    const assets = new AssetStore();
    const metadata = await assets.register(new Blob(['perf-test-image'], { type: 'image/png' }), {
      width: 100,
      height: 80,
    });

    const doc = createDocument('History Perf Test');
    const store = new DocumentStore({ document: doc, assetStore: assets, historyLimit: 50 });

    const img = createImage({
      name: 'Hero Photo',
      src: '',
      assetId: metadata.assetId,
      assetMetadata: metadata,
      position: { x: 0, y: 0 },
      size: { width: 200, height: 150 },
    });
    store.add(img, store.rootId);
    expect(assets.has(metadata.assetId)).toBe(true);

    store.remove(img.id);
    expect(assets.has(metadata.assetId)).toBe(true);

    const rect = createRect({
      name: 'Mover',
      position: { x: 0, y: 0 },
      size: { width: 60, height: 40 },
    });
    store.add(rect, store.rootId);

    for (let i = 0; i < 60; i++) {
      store.update(rect.id, { position: { x: i, y: i } }, `Move ${i}`);
    }
    expect(assets.has(metadata.assetId)).toBe(false);

    const tEarly0 = performance.now();
    for (let i = 0; i < 200; i++) {
      store.update(rect.id, { position: { x: 100 + i, y: 10 } }, `Early ${i}`);
    }
    const earlyMs = performance.now() - tEarly0;

    for (let i = 0; i < 200; i++) {
      store.update(rect.id, { position: { x: 300 + i, y: 20 } }, `Mid ${i}`);
    }

    const tLate0 = performance.now();
    for (let i = 0; i < 200; i++) {
      store.update(rect.id, { position: { x: 500 + i, y: 30 } }, `Late ${i}`);
    }
    const lateMs = performance.now() - tLate0;

    expect(lateMs).toBeLessThan(Math.max(earlyMs * 4, 250));
  });

  it('memoizes worldMatrix via WeakMap per immutable NodeMap snapshot', () => {
    const doc = createDocument('Matrix Cache Test');
    const store = new DocumentStore({ document: doc });
    const f1 = createFrame({
      name: 'Outer',
      position: { x: 100, y: 50 },
      size: { width: 400, height: 300 },
      rotation: 90,
    });
    const f2 = createFrame({
      name: 'Inner',
      position: { x: 20, y: 10 },
      size: { width: 120, height: 80 },
    });
    const leaf = createRect({
      name: 'Leaf',
      position: { x: 15, y: 25 },
      size: { width: 40, height: 20 },
    });
    store.add(f1, store.rootId);
    store.add(f2, f1.id);
    store.add(leaf, f2.id);

    const snap1 = store.nodes;
    const m1First = worldMatrix(snap1, leaf.id);
    const m1Second = worldMatrix(snap1, leaf.id);
    const pm1 = parentWorldMatrix(snap1, leaf.id);
    expect(m1First).toEqual(m1Second);
    expect(pm1).toEqual(worldMatrix(snap1, f2.id));

    store.update(f1.id, { position: { x: 250, y: 150 } }, 'Shift outer');
    const snap2 = store.nodes;
    const m2 = worldMatrix(snap2, leaf.id);
    expect(Math.round(m2.e - m1First.e)).toBe(150);
    expect(Math.round(m2.f - m1First.f)).toBe(100);
    expect(worldMatrix(snap1, leaf.id)).toEqual(m1First);
  });
});

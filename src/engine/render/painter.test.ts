import { beforeEach, describe, expect, it } from 'vitest';
import { createDemoStore } from '../../app/demo';
import { DocumentStore } from '../document/store';
import { IDENTITY, matrixEquals, multiply, type Matrix } from '../math/matrix';
import { createFrame, createImage, createLine, createPath, createRect, createText } from '../scene/factory';
import { worldMatrix } from '../scene/scene';
import type { NodeMap } from '../scene/scene';
import { cameraMatrix, createCamera } from '../viewport/camera';
import {
  buildDrawList,
  clearImageCache,
  ensureImageSourcesReady,
  expireImageResampleGestureForTests,
  imageCacheInventoryForTests,
  imageSurfaceRefillPending,
  markImageResampleGesture,
  artboardCompositeStatsForTests,
  paintDrawList,
  quantizedSurfaceSize,
  readImageSurfaceStats,
  readLastRenderDurationMs,
  renderDocument,
  scaledImageCacheSizeForTests,
  setArtboardCompositeTimeBudgetForTests,
  setImageCacheBudgetForTests,
  setImageLoadRetryCooldownForTests,
  setScaledImageSurfaceFactoryForTests,
  setSurfaceBuildTimeBudgetForTests,
  strokePlan,
  surfaceBuildsThisPassForTests,
} from './painter';

/** Records every canvas call so we can assert the pipeline actually drew. */
function createStubContext() {
  const calls: string[] = [];
  /** The arguments passed to each image draw, including the loaded bitmap. */
  const drawImages: unknown[][] = [];
  /** The line width asked for at every stroke call, in order. */
  const strokes: number[] = [];
  /** The lineCap in force at every stroke call, in order. */
  const caps: string[] = [];
  /** The fill rule of every clip, `nonzero` when the call passed none. */
  const clips: string[] = [];
  /** Every glyph outline asked for, with the properties in force. */
  const outlineTexts: Array<{
    text: string;
    lineWidth: number;
    strokeStyle: string;
    lineJoin: string;
  }> = [];
  const record = (name: string) => () => {
    calls.push(name);
  };
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineJoin: 'miter',
    lineCap: 'butt',
    setTransform: record('setTransform'),
    transform: record('transform'),
    clearRect: record('clearRect'),
    fillRect: record('fillRect'),
    drawImage: (...args: unknown[]) => {
      calls.push('drawImage');
      drawImages.push(args);
    },
    save: record('save'),
    restore: record('restore'),
    beginPath: record('beginPath'),
    closePath: record('closePath'),
    moveTo: record('moveTo'),
    lineTo: record('lineTo'),
    arcTo: record('arcTo'),
    arc: record('arc'),
    ellipse: record('ellipse'),
    rect: record('rect'),
    // Two call shapes: `clip()`/`clip(rule)` and `clip(path, rule)`.
    clip: (first?: string | object, second?: string) => {
      calls.push('clip');
      clips.push(typeof first === 'string' ? first : (second ?? 'nonzero'));
    },
    fill: record('fill'),
    stroke: () => {
      calls.push('stroke');
      strokes.push(ctx.lineWidth);
      caps.push(ctx.lineCap);
    },
    fillText: record('fillText'),
    // Recorded with the properties in force, so tests can assert the outline
    // the glyphs actually got.
    strokeText: (text: string) => {
      calls.push('strokeText');
      outlineTexts.push({
        text,
        lineWidth: ctx.lineWidth,
        strokeStyle: ctx.strokeStyle,
        lineJoin: ctx.lineJoin,
      });
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, drawImages, strokes, clips, outlineTexts, caps };
}

/** A `Path2D` stand-in: records what was asked of it, nothing else. */
class FakePath2D {
  static instances: FakePath2D[] = [];
  readonly ops: string[] = [];
  constructor() {
    FakePath2D.instances.push(this);
  }
  rect(): void {
    this.ops.push('rect');
  }
  moveTo(): void {
    this.ops.push('moveTo');
  }
  lineTo(): void {
    this.ops.push('lineTo');
  }
  arcTo(): void {
    this.ops.push('arcTo');
  }
  closePath(): void {
    this.ops.push('closePath');
  }
  ellipse(): void {
    this.ops.push('ellipse');
  }
  addPath(): void {
    this.ops.push('addPath');
  }
}

describe('renderDocument', () => {
  let scene: ReturnType<typeof createDemoStore>;

  beforeEach(() => {
    scene = createDemoStore();
  });

  it('applies the fixed outside opacity to dimmed draw commands', () => {
    const { ctx } = createStubContext();
    paintDrawList(ctx, [
      {
        kind: 'rect',
        nodeId: 'outside',
        matrix: IDENTITY,
        opacity: 1,
        width: 20,
        height: 20,
        corners: [0, 0, 0, 0],
        fill: { type: 'solid', color: '#FFFFFF', opacity: 1 },
        stroke: null,
        dimmed: true,
      },
    ]);
    expect((ctx as unknown as { globalAlpha: number }).globalAlpha).toBe(0.3);
  });

  it('draws the demo document without throwing', () => {
    const { ctx, calls } = createStubContext();
    expect(() =>
      renderDocument(ctx, scene.store.nodes, scene.store.rootId, {
        camera: createCamera({ x: -50, y: -50, zoom: 0.5 }),
        viewport: { width: 1200, height: 800 },
        pixelRatio: 2,
        background: '#0B0E14',
        gridColor: 'rgba(255,255,255,0.1)',
        showGrid: true,
      }),
    ).not.toThrow();

    expect(calls).toContain('setTransform');
    expect(calls).toContain('clearRect');
    expect(calls.filter((c) => c === 'fill').length).toBeGreaterThan(10);
    expect(calls.filter((c) => c === 'fillText').length).toBeGreaterThan(5);
    // Clipping frames must push and pop in a balanced way.
    expect(calls.filter((c) => c === 'save').length).toBe(calls.filter((c) => c === 'restore').length);
  });

  it('paints a loaded image bitmap through the fit pipeline', () => {
    const originalImage = (globalThis as unknown as { Image?: unknown }).Image;
    class LoadedImage {
      naturalWidth = 400;
      naturalHeight = 200;
      width = 400;
      height = 200;
      decoding = 'async';
      onload: () => void = () => {};
      onerror: () => void = () => {};
      set src(_value: string) {
        this.onload();
      }
    }
    (globalThis as unknown as { Image: unknown }).Image = LoadedImage;
    clearImageCache();
    try {
      const root = {
        ...createFrame({ id: 'root', size: { width: 800, height: 600 }, clipsContent: false }),
        children: ['photo'],
      };
      const photo = {
        ...createImage({
          id: 'photo',
          src: 'data:image/png;base64,AA==',
          fit: 'cover',
          position: { x: 20, y: 20 },
          size: { width: 240, height: 160 },
        }),
        parent: 'root',
      };
      const { ctx, calls } = createStubContext();
      renderDocument(ctx, { root, photo } as NodeMap, 'root', {
        camera: createCamera(),
        viewport: { width: 800, height: 600 },
        pixelRatio: 1,
        background: '#000',
        showGrid: false,
      });
      expect(calls).toContain('drawImage');
    } finally {
      clearImageCache();
      (globalThis as unknown as { Image?: unknown }).Image = originalImage;
    }
  });

  it('paints the same asset-backed bitmap after legacy src removal', () => {
    const originalImage = (globalThis as unknown as { Image?: unknown }).Image;
    const resolvedSources: string[] = [];
    class LoadedImage {
      naturalWidth = 400;
      naturalHeight = 200;
      width = 400;
      height = 200;
      decoding = 'async';
      onload: () => void = () => {};
      onerror: () => void = () => {};
      set src(value: string) {
        resolvedSources.push(value);
        this.onload();
      }
    }
    (globalThis as unknown as { Image: unknown }).Image = LoadedImage;
    clearImageCache();
    try {
      const root = {
        ...createFrame({ id: 'root', size: { width: 800, height: 600 }, clipsContent: false }),
        children: ['photo'],
      };
      const withLegacyShape = createImage({
        id: 'photo',
        src: '',
        assetId: 'sha256:photo',
        assetMetadata: { mime: 'image/png', byteLength: 4, width: 400, height: 200 },
        position: { x: 20, y: 20 },
        size: { width: 240, height: 160 },
      });
      const { src: _legacySource, ...assetBackedPhoto } = withLegacyShape;
      const photo = { ...assetBackedPhoto, parent: 'root' };
      const { ctx, calls, drawImages } = createStubContext();
      renderDocument(ctx, { root, photo } as NodeMap, 'root', {
        camera: createCamera(),
        viewport: { width: 800, height: 600 },
        pixelRatio: 1,
        background: '#000',
        showGrid: false,
        resolveImageSource: (assetId) => `blob:${assetId}`,
      });
      expect(calls).toContain('drawImage');
      expect(resolvedSources).toEqual(['blob:sha256:photo']);
      expect(drawImages).toHaveLength(1);
      const [bitmap, sourceX, sourceY, sourceWidth, sourceHeight, destinationX, destinationY, destinationWidth, destinationHeight] =
        drawImages[0] ?? [];
      expect(bitmap).toBeInstanceOf(LoadedImage);
      expect((bitmap as LoadedImage).naturalWidth).toBe(400);
      expect((bitmap as LoadedImage).naturalHeight).toBe(200);
      expect([sourceX, sourceY, sourceWidth, sourceHeight]).toEqual([50, 0, 300, 200]);
      expect([destinationX, destinationY, destinationWidth, destinationHeight]).toEqual([0, 0, 240, 160]);
    } finally {
      clearImageCache();
      (globalThis as unknown as { Image?: unknown }).Image = originalImage;
    }
  });

  it('clips frame children with the same rounded path as the frame fill', () => {
    const root = {
      ...createFrame({ id: 'root', size: { width: 800, height: 600 }, clipsContent: false }),
      children: ['frame'],
    };
    const frame = {
      ...createFrame({
        id: 'frame',
        size: { width: 300, height: 200 },
        cornerRadius: 32,
        clipsContent: true,
      }),
      parent: 'root',
      children: ['box'],
    };
    const box = { ...createRect({ id: 'box' }), parent: 'frame' };
    const { ctx, calls } = createStubContext();
    renderDocument(ctx, { root, frame, box } as NodeMap, 'root', {
      camera: createCamera(),
      viewport: { width: 800, height: 600 },
      pixelRatio: 1,
      background: '#000',
      showGrid: false,
    });
    const clipIndex = calls.indexOf('clip');
    expect(clipIndex).toBeGreaterThan(-1);
    expect(calls.slice(0, clipIndex)).toContain('arcTo');
  });

  it('paints text on its symmetric half-leading alphabetic baseline so glyphs stay centered inside their box', () => {
    const { ctx, calls } = createStubContext();
    renderDocument(ctx, scene.store.nodes, scene.store.rootId, {
      camera: createCamera({ x: -50, y: -50, zoom: 0.5 }),
      viewport: { width: 1200, height: 800 },
      pixelRatio: 2,
      background: '#0B0E14',
      showGrid: false,
    });
    expect(calls).toContain('fillText');
    expect((ctx as unknown as { textBaseline: string }).textBaseline).toBe('alphabetic');
  });

/** Stub canvas with fake measuring (10 units/char) that captures fillText args. */
function createMeasuringContext(args: Array<readonly [string, number, number]>) {
  const { ctx } = createStubContext();
  const full = ctx as unknown as Record<string, unknown>;
  full['measureText'] = (value: string) => ({ width: value.length * 10 });
  full['fillText'] = (text: string, x: number, y: number) => {
    args.push([text, x, y]);
  };
  return full as unknown as CanvasRenderingContext2D;
}

function wrapScene(
  autoSize: 'auto-height' | 'auto-width' | 'fixed',
  letterSpacing = 0,
): NodeMap {
  const root = {
    ...createFrame({ id: 'root', size: { width: 800, height: 600 } }),
    children: ['t'],
  };
  const t = {
    ...createText({
      id: 't',
      position: { x: 10, y: 10 },
      size: { width: 40, height: 24 },
      text: 'aa bb cc',
      fontSize: 20,
      autoSize,
      letterSpacing,
    }),
    parent: 'root',
  };
  return { root, t };
}

it('wraps auto-height text at the box width when measuring exists', () => {
  const args: Array<readonly [string, number, number]> = [];
  renderDocument(createMeasuringContext(args), wrapScene('auto-height'), 'root', {
    camera: createCamera(),
    viewport: { width: 800, height: 600 },
    pixelRatio: 1,
    background: '#000',
    showGrid: false,
  });
  // fontSize=20, default lineHeight=1.2 -> lineStep=24, ascent=17.6, descent=4.4, halfLeading=1 -> baselineY=18.6
  expect(args).toEqual([
    ['aa', 0, 18.6],
    ['bb', 0, 42.6],
    ['cc', 0, 66.6],
  ]);
});

it('never wraps auto-width text even when measuring exists', () => {
  const args: Array<readonly [string, number, number]> = [];
  renderDocument(createMeasuringContext(args), wrapScene('auto-width'), 'root', {
    camera: createCamera(),
    viewport: { width: 800, height: 600 },
    pixelRatio: 1,
    background: '#000',
    showGrid: false,
  });
  expect(args).toEqual([['aa bb cc', 0, 18.6]]);
});

it('clips fixed-size text at the frame height while keeping its wrapping', () => {
  const args: Array<readonly [string, number, number]> = [];
  const { ctx, clips } = (() => {
    const fresh = createStubContext();
    const full = fresh.ctx as unknown as Record<string, unknown>;
    full['measureText'] = (value: string) => ({ width: value.length * 10 });
    full['fillText'] = (text: string, x: number, y: number) => args.push([text, x, y]);
    return { ctx: fresh.ctx, clips: fresh.clips };
  })();
  renderDocument(ctx, wrapScene('fixed'), 'root', {
    camera: createCamera(),
    viewport: { width: 800, height: 600 },
    pixelRatio: 1,
    background: '#000',
    showGrid: false,
  });
  expect(args).toEqual([
    ['aa', 0, 18.6],
    ['bb', 0, 42.6],
    ['cc', 0, 66.6],
  ]);
  expect(clips).toContain('nonzero');
});

it('paints explicit letter spacing without depending on Canvas2D extensions', () => {
  const args: Array<readonly [string, number, number]> = [];
  renderDocument(createMeasuringContext(args), wrapScene('auto-width', 2), 'root', {
    camera: createCamera(),
    viewport: { width: 800, height: 600 },
    pixelRatio: 1,
    background: '#000',
    showGrid: false,
  });
  expect(args).toEqual([
    ['a', 0, 18.6],
    ['a', 12, 18.6],
    [' ', 24, 18.6],
    ['b', 36, 18.6],
    ['b', 48, 18.6],
    [' ', 60, 18.6],
    ['c', 72, 18.6],
    ['c', 84, 18.6],
  ]);
});

it('strokes line commands with their own width and color', () => {
  const root = {
    ...createFrame({ id: 'root', size: { width: 800, height: 600 } }),
    children: ['slash'],
  };
  const slash = {
    ...createLine({
      id: 'slash',
      position: { x: 10, y: 10 },
      size: { width: 160, height: 2 },
      rotation: -Math.PI / 6,
    }),
    parent: 'root',
  };
  const nodes: NodeMap = { root, slash };
  const { ctx, calls } = createStubContext();
  renderDocument(ctx, nodes, 'root', {
    camera: createCamera(),
    viewport: { width: 800, height: 600 },
    pixelRatio: 1,
    background: '#000',
    showGrid: false,
  });
  expect(calls).toContain('moveTo');
  expect(calls).toContain('lineTo');
  expect(calls).toContain('stroke');
  expect((ctx as unknown as { lineWidth: number }).lineWidth).toBe(2);
  expect((ctx as unknown as { strokeStyle: string }).strokeStyle).toBe('#1A1A1A');
});

  it('outlines glyphs with a text node stroke', () => {
    const root = {
      ...createFrame({ id: 'root', size: { width: 400, height: 200 }, clipsContent: false }),
      children: ['label'],
    };
    const label = {
      ...createText({ id: 'label', text: 'Hi', fontSize: 40 }),
      parent: 'root',
      strokes: [{ color: '#0011FF', width: 3, align: 'center' as const }],
    };
    const { ctx, calls, outlineTexts } = createStubContext();
    renderDocument(ctx, { root, label } as NodeMap, 'root', {
      camera: createCamera(),
      viewport: { width: 800, height: 600 },
      pixelRatio: 1,
      background: '#000',
      showGrid: false,
    });
    expect(calls).toContain('fillText');
    expect(outlineTexts).toEqual([
      { text: 'Hi', lineWidth: 3, strokeStyle: '#0011FF', lineJoin: 'round' },
    ]);
    // The fill must cover the inner half of the centred outline; otherwise a
    // thin font turns almost entirely into the stroke colour.
    expect(calls.indexOf('strokeText')).toBeLessThan(calls.indexOf('fillText'));
  });

  it('leaves glyphs unstroked when the text node has no stroke', () => {
    const root = {
      ...createFrame({ id: 'root', size: { width: 400, height: 200 }, clipsContent: false }),
      children: ['label'],
    };
    const label = { ...createText({ id: 'label', text: 'Hi', fontSize: 40 }), parent: 'root' };
    const { ctx, outlineTexts } = createStubContext();
    renderDocument(ctx, { root, label } as NodeMap, 'root', {
      camera: createCamera(),
      viewport: { width: 800, height: 600 },
      pixelRatio: 1,
      background: '#000',
      showGrid: false,
    });
    expect(outlineTexts).toEqual([]);
  });

  describe('stroke alignment', () => {
    /** Root frame plus one stroked rect, the way the demo scene builds them. */
    const strokeScene = (align: 'center' | 'inside' | 'outside', width = 40) => {
      // Non-clipping root: the only clips in the log are the stroke's own.
      const root = {
        ...createFrame({ id: 'root', size: { width: 400, height: 400 }, clipsContent: false }),
        children: ['plate'],
      };
      const plate = {
        ...createRect({
          id: 'plate',
          position: { x: 20, y: 20 },
          size: { width: 200, height: 120 },
          fills: [{ type: 'solid' as const, color: '#FF0000', opacity: 1 }],
        }),
        parent: 'root',
        strokes: [{ color: '#0011FF', width, align }],
      };
      return { root, plate } as NodeMap;
    };
    const paint = (
      nodes: NodeMap,
      ctx: CanvasRenderingContext2D,
    ): void =>
      renderDocument(ctx, nodes, 'root', {
        camera: createCamera(),
        viewport: { width: 800, height: 600 },
        pixelRatio: 1,
        background: '#000',
        showGrid: false,
      });

    it('plans the three alignments without touching a canvas', () => {
      expect(strokePlan('center', 40)).toEqual({ lineWidth: 40, clip: 'none' });
      expect(strokePlan('inside', 40)).toEqual({ lineWidth: 80, clip: 'inside' });
      expect(strokePlan('outside', 40)).toEqual({ lineWidth: 80, clip: 'outside' });
      // A zero-width stroke never doubles: there is nothing to offset.
      expect(strokePlan('inside', 0)).toEqual({ lineWidth: 0, clip: 'none' });
    });

    it('keeps a centred stroke centred', () => {
      const { ctx, clips, strokes } = createStubContext();
      paint(strokeScene('center'), ctx);
      expect(strokes).toEqual([40]);
      expect(clips).toEqual([]);
    });

    it('clips the interior so an inside stroke grows inward only', () => {
      const { ctx, clips, strokes } = createStubContext();
      paint(strokeScene('inside'), ctx);
      // One clip to the shape's own interior, then a double-width stroke
      // whose outer half is thrown away.
      expect(clips).toEqual(['nonzero']);
      expect(strokes).toEqual([80]);
    });

    it('clips everything but the interior so an outside stroke grows outward', () => {
      const origin = (globalThis as { Path2D?: unknown }).Path2D;
      (globalThis as { Path2D?: unknown }).Path2D = FakePath2D;
      FakePath2D.instances = [];
      try {
        const { ctx, clips, strokes } = createStubContext();
        paint(strokeScene('outside'), ctx);
        expect(clips).toEqual(['evenodd']);
        expect(strokes).toEqual([80]);
        // The clip region is a box that clears the band plus the shape path.
        const region = FakePath2D.instances[0];
        expect(region?.ops[0]).toBe('rect');
        expect(region?.ops).toContain('addPath');
      } finally {
        if (origin === undefined) {
          delete (globalThis as { Path2D?: unknown }).Path2D;
        } else {
          (globalThis as { Path2D?: unknown }).Path2D = origin;
        }
      }
    });

    it('falls back to a centred stroke when Path2D is missing', () => {
      const origin = (globalThis as { Path2D?: unknown }).Path2D;
      delete (globalThis as { Path2D?: unknown }).Path2D;
      try {
        const { ctx, clips, strokes } = createStubContext();
        paint(strokeScene('outside'), ctx);
        expect(clips).toEqual([]);
        expect(strokes).toEqual([80]);
      } finally {
        if (origin !== undefined) {
          (globalThis as { Path2D?: unknown }).Path2D = origin;
        }
      }
    });
  });

  it('paints nothing but the background when zoomed far away', () => {
    const { ctx, calls } = createStubContext();
    renderDocument(ctx, scene.store.nodes, scene.store.rootId, {
      camera: createCamera({ x: 5_000_000, y: 5_000_000, zoom: 1 }),
      viewport: { width: 1200, height: 800 },
      pixelRatio: 1,
      background: '#000',
      showGrid: false,
    });
    expect(calls).not.toContain('fillText');
  });

  it('skips the grid when no grid colour is supplied', () => {
    const { ctx, calls } = createStubContext();
    renderDocument(ctx, scene.store.nodes, scene.store.rootId, {
      camera: createCamera(),
      viewport: { width: 800, height: 600 },
      pixelRatio: 1,
      background: '#000',
    });
    expect(calls).not.toContain('arc');
  });

  it('still paints every node when culling would hide them', () => {
    const { ctx, calls } = createStubContext();
    const before = calls.length;
    renderDocument(ctx, scene.store.nodes, scene.store.rootId, {
      camera: createCamera({ x: -50, y: -50, zoom: 0.5 }),
      viewport: { width: 1200, height: 800 },
      pixelRatio: 1,
      background: '#000',
      showGrid: false,
    });
    expect(calls.length).toBeGreaterThan(before);
  });
});

/**
 * A stub that models the 2D transform stack exactly like canvas, recording the
 * current transform at every fill. Proves the draw list and the painter agree:
 * children of an offset clipping frame must paint exactly once, at
 * camera × world — never with the frame offset applied twice.
 */
function createModelingContext() {
  let current: Matrix = { ...IDENTITY };
  const stack: Matrix[] = [];
  const fills: Matrix[] = [];
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    setTransform: (a: number, b: number, c: number, d: number, e: number, f: number) => {
      current = { a, b, c, d, e, f };
    },
    transform: (a: number, b: number, c: number, d: number, e: number, f: number) => {
      current = multiply(current, { a, b, c, d, e, f });
    },
    clearRect: () => {},
    fillRect: () => {},
    save: () => {
      stack.push({ ...current });
    },
    restore: () => {
      const top = stack.pop();
      if (top !== undefined) current = top;
    },
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arcTo: () => {},
    arc: () => {},
    ellipse: () => {},
    rect: () => {},
    clip: () => {},
    fill: () => {
      fills.push({ ...current });
    },
    stroke: () => {},
    fillText: () => {},
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, fills };
}

describe('clip correctness', () => {
  it('paints children of an offset clipping frame at camera x world, exactly once', () => {
    const store = new DocumentStore();
    const paint = [{ type: 'solid' as const, color: '#FFFFFF', opacity: 1 }];
    store.add(
      createFrame({
        id: 'f',
        position: { x: 100, y: 50 },
        size: { width: 400, height: 300 },
        clipsContent: true,
        fills: paint,
      }),
      store.rootId,
    );
    store.add(
      createRect({
        id: 'box',
        position: { x: 10, y: 20 },
        size: { width: 60, height: 40 },
        fills: paint,
      }),
      'f',
    );

    const camera = createCamera({ x: 20, y: 10, zoom: 2 });
    const { ctx, fills } = createModelingContext();
    renderDocument(ctx, store.nodes, store.rootId, {
      camera,
      viewport: { width: 1000, height: 800 },
      pixelRatio: 1,
      background: '#000',
      showGrid: false,
    });

    // Frame background, then the child — nothing else fills in this scene.
    expect(fills).toHaveLength(2);
    const cam = cameraMatrix(camera);
    expect(matrixEquals(fills[0] as Matrix, multiply(cam, worldMatrix(store.nodes, 'f')))).toBe(true);
    expect(matrixEquals(fills[1] as Matrix, multiply(cam, worldMatrix(store.nodes, 'box')))).toBe(
      true,
    );
  });
});

/**
 * The display-resolution image cache keeps drags smooth: a full-resolution
 * photo is resampled once into an offscreen surface and every frame composites
 * from that small surface instead. These tests pin the reuse/rebuild policy
 * through the surface-factory test hook (the node test env has no 2D canvas).
 */
describe('scaled image surface cache', () => {
  interface FactorySurface {
    width: number;
    height: number;
    getContext: () => {
      drawImage: (...args: unknown[]) => void;
      imageSmoothingEnabled: boolean;
      imageSmoothingQuality: string;
    };
  }

  function installSurfaceFactory(): {
    builds: Array<[number, number]>;
    surfaces: FactorySurface[];
  } {
    const builds: Array<[number, number]> = [];
    const surfaces: FactorySurface[] = [];
    setScaledImageSurfaceFactoryForTests((width, height) => {
      builds.push([width, height]);
      const surface: FactorySurface = {
        width,
        height,
        getContext: () => ({
          drawImage: () => {},
          imageSmoothingEnabled: true,
          imageSmoothingQuality: 'high',
        }),
      };
      surfaces.push(surface);
      return surface as unknown as HTMLCanvasElement;
    });
    return { builds, surfaces };
  }

  function withLoadedImage(
    paint: (ctx: CanvasRenderingContext2D, drawImages: unknown[][]) => void,
    deviceScale = 0.1,
  ): void {
    const originalImage = (globalThis as unknown as { Image?: unknown }).Image;
    class LoadedImage {
      naturalWidth = 400;
      naturalHeight = 200;
      width = 400;
      height = 200;
      decoding = 'async';
      onload: () => void = () => {};
      onerror: () => void = () => {};
      set src(_value: string) {
        this.onload();
      }
    }
    (globalThis as unknown as { Image: unknown }).Image = LoadedImage;
    clearImageCache();
    try {
      const root = {
        ...createFrame({ id: 'root', size: { width: 800, height: 600 }, clipsContent: false }),
        children: ['photo'],
      };
      const photo = {
        ...createImage({
          id: 'photo',
          src: 'data:image/png;base64,AA==',
          fit: 'cover',
          position: { x: 20, y: 20 },
          size: { width: 240, height: 160 },
        }),
        parent: 'root',
      };
      const { ctx, drawImages } = createStubContext();
      (ctx as unknown as { getTransform?: () => { a: number; b: number; c: number; d: number; e: number; f: number } }).getTransform = () => ({
        a: deviceScale,
        b: 0,
        c: 0,
        d: deviceScale,
        e: 0,
        f: 0,
      });
      paint(ctx, drawImages);
      void root;
      void photo;
    } finally {
      setScaledImageSurfaceFactoryForTests(null);
      clearImageCache();
      (globalThis as unknown as { Image?: unknown }).Image = originalImage;
    }
  }

  function paintScene(ctx: CanvasRenderingContext2D): void {
    const root = {
      ...createFrame({ id: 'root', size: { width: 800, height: 600 }, clipsContent: false }),
      children: ['photo'],
    };
    const photo = {
      ...createImage({
        id: 'photo',
        src: 'data:image/png;base64,AA==',
        fit: 'cover',
        position: { x: 20, y: 20 },
        size: { width: 240, height: 160 },
      }),
      parent: 'root',
    };
    renderDocument(ctx, { root, photo } as NodeMap, 'root', {
      camera: createCamera(),
      viewport: { width: 800, height: 600 },
      pixelRatio: 1,
      background: '#000',
      showGrid: false,
    });
  }

  it('resamples once and reuses the surface on the next frame', () => {
    const { builds, surfaces } = installSurfaceFactory();
    withLoadedImage(
      (ctx, drawImages) => {
        paintScene(ctx);
        // Device size at zoom 1: 240x160 -> raw 360x240, capped by the
        // 300x200 cover crop of the 400x200 source.
        expect(builds).toEqual([[300, 200]]);
        expect(drawImages.length).toBe(1);
        expect(drawImages[0]![0]).toBe(surfaces[0]);
        expect(drawImages[0]!.length).toBe(5);
        expect(scaledImageCacheSizeForTests()).toBe(1);

        paintScene(ctx);
        expect(builds).toEqual([[300, 200]]);
        expect(drawImages.length).toBe(2);
        expect(drawImages[1]![0]).toBe(surfaces[0]);
      },
      1,
    );
  });

  it('draws tiny destinations straight from the bitmap and never touches the cache', () => {
    // A destination at or below 64x64 device pixels is cheap to composite
    // from the source bitmap; a cached surface per far-zoomed-out image is
    // what thrashed the LRU on 690-image documents (v45 fix). The paint path
    // must keep its direct drawImage and allocate nothing.
    const { builds } = installSurfaceFactory();
    withLoadedImage((ctx, drawImages) => {
      // withLoadedImage paints with a 0.1 transform: 240x160 box -> 24x16.
      paintScene(ctx);
      expect(builds).toEqual([]);
      expect(drawImages.length).toBe(1);
      // Direct path: source crop + destination rect, exactly as before.
      expect(drawImages[0]!.length).toBe(9);
      expect(scaledImageCacheSizeForTests()).toBe(0);

      paintScene(ctx);
      expect(builds).toEqual([]);
      expect(scaledImageCacheSizeForTests()).toBe(0);
    });
  });

  it('quantizes surface sizes onto the 64·2^k ladder', () => {
    // At or below the step the size is exact — small surfaces are cheap.
    expect(quantizedSurfaceSize(1)).toBe(1);
    expect(quantizedSurfaceSize(36)).toBe(36);
    expect(quantizedSurfaceSize(64)).toBe(64);
    // Above it every dimension snaps up to the next 64·2^k rung, so slow
    // size drift keeps hitting the same cached surface.
    expect(quantizedSurfaceSize(64.01)).toBe(128);
    expect(quantizedSurfaceSize(128)).toBe(128);
    expect(quantizedSurfaceSize(129)).toBe(256);
    expect(quantizedSurfaceSize(300)).toBe(512);
    expect(quantizedSurfaceSize(4096)).toBe(4096);
    expect(quantizedSurfaceSize(4097)).toBe(8192);
  });

  it('rides the size ladder: a resize drag rebuilds once per step, not per frame', () => {
    const { builds, surfaces } = installSurfaceFactory();
    const originalImage = (globalThis as unknown as { Image?: unknown }).Image;
    class LoadedImage {
      naturalWidth = 400;
      naturalHeight = 200;
      width = 400;
      height = 200;
      decoding = 'async';
      onload: () => void = () => {};
      onerror: () => void = () => {};
      set src(_value: string) {
        this.onload();
      }
    }
    (globalThis as unknown as { Image: unknown }).Image = LoadedImage;
    clearImageCache();
    try {
      const root = {
        ...createFrame({ id: 'root', size: { width: 800, height: 600 }, clipsContent: false }),
        children: ['photo'],
      };
      const photo = {
        ...createImage({
          id: 'photo',
          src: 'data:image/png;base64,AA==',
          fit: 'cover',
          position: { x: 20, y: 20 },
          size: { width: 240, height: 160 },
        }),
        parent: 'root',
      };
      const nodes = { root, photo } as NodeMap;
      // The device scale the painter reads back through getTransform; a
      // resize drag or a zoom changes exactly this, every frame.
      let scale = 0.4;
      const { ctx, drawImages } = createStubContext();
      (ctx as unknown as { getTransform?: () => { a: number; b: number; c: number; d: number; e: number; f: number } }).getTransform = () => ({
        a: scale,
        b: 0,
        c: 0,
        d: scale,
        e: 0,
        f: 0,
      });
      const paint = () =>
        renderDocument(ctx, nodes, 'root', {
          camera: createCamera(),
          viewport: { width: 800, height: 600 },
          pixelRatio: 1,
          background: '#000',
          showGrid: false,
        });

      paint();
      // Device 96x64 -> raw 144x96 -> ladder 256x128 (height capped later).
      expect(builds).toEqual([[256, 128]]);

      // The drag wanders inside the same ladder step: no rebuild at all.
      for (const drift of [0.45, 0.5, 0.52]) {
        scale = drift;
        paint();
      }
      expect(builds).toEqual([[256, 128]]);
      expect(drawImages.length).toBe(4);
      expect(drawImages.every((args) => args[0] === surfaces[0])).toBe(true);

      // Crossing the next rung rebuilds once; height caps at the source.
      scale = 0.6;
      paint();
      expect(builds).toEqual([[256, 128], [256, 200]]);

      // Width caps at the 300px source crop instead of upsampling.
      scale = 0.9;
      paint();
      expect(builds).toEqual([[256, 128], [256, 200], [300, 200]]);

      // Zooming far out lands below the 64x64 device floor: the painter
      // draws straight from the bitmap and allocates no new surface. The
      // image's single cache slot keeps its last surface ([300,200]).
      scale = 0.02;
      paint();
      expect(builds).toEqual([[256, 128], [256, 200], [300, 200]]);
      expect(scaledImageCacheSizeForTests()).toBe(1);
    } finally {
      setScaledImageSurfaceFactoryForTests(null);
      clearImageCache();
      (globalThis as unknown as { Image?: unknown }).Image = originalImage;
    }
  });

  it('caps new surface builds at eight per paint pass and fills the cache across frames', () => {
    // A 690-image import used to resample the whole visible set on EVERY
    // paint (LRU thrash). The per-pass budget bounds any single frame; the
    // cache fills over the following frames and then stays hit-only.
    const { builds, surfaces } = installSurfaceFactory();
    const originalImage = (globalThis as unknown as { Image?: unknown }).Image;
    class LoadedImage {
      naturalWidth = 400;
      naturalHeight = 200;
      width = 400;
      height = 200;
      decoding = 'async';
      onload: () => void = () => {};
      onerror: () => void = () => {};
      set src(_value: string) {
        this.onload();
      }
    }
    (globalThis as unknown as { Image: unknown }).Image = LoadedImage;
    clearImageCache();
    try {
      const IMAGES = 12;
      const children: string[] = [];
      const nodes: Record<string, unknown> = {};
      for (let index = 0; index < IMAGES; index += 1) {
        const id = `img${index}`;
        children.push(id);
        nodes[id] = {
          ...createImage({
            id,
            src: `data:image/png;base64,AA${index}`,
            fit: 'cover',
            position: { x: 10 + (index % 4) * 180, y: 10 + Math.floor(index / 4) * 150 },
            size: { width: 160, height: 120 },
          }),
          parent: 'root',
        };
      }
      nodes['root'] = {
        ...createFrame({ id: 'root', size: { width: 800, height: 600 }, clipsContent: false }),
        children,
      };
      const { ctx } = createStubContext();
      (ctx as unknown as { getTransform?: () => { a: number; b: number; c: number; d: number; e: number; f: number } }).getTransform = () => ({
        a: 1,
        b: 0,
        c: 0,
        d: 1,
        e: 0,
        f: 0,
      });
      const paint = () =>
        renderDocument(ctx, nodes as NodeMap, 'root', {
          camera: createCamera(),
          viewport: { width: 800, height: 600 },
          pixelRatio: 1,
          background: '#000',
          showGrid: false,
        });

      paint();
      // 12 eligible images, but a single pass may only build 8 surfaces.
      expect(builds).toHaveLength(8);
      expect(surfaceBuildsThisPassForTests()).toBe(8);

      paint();
      // The first eight hit their cached surfaces; the remaining four build.
      expect(builds).toHaveLength(12);
      expect(surfaceBuildsThisPassForTests()).toBe(4);

      paint();
      // Everything cached: no further builds, ever, for this static scene.
      expect(builds).toHaveLength(12);
      expect(surfaceBuildsThisPassForTests()).toBe(0);
      expect(scaledImageCacheSizeForTests()).toBe(12);
      expect(new Set(surfaces).size).toBe(12);
    } finally {
      setScaledImageSurfaceFactoryForTests(null);
      clearImageCache();
      (globalThis as unknown as { Image?: unknown }).Image = originalImage;
    }
  });

  it('keeps drawing the original bitmap when the context has no transform', () => {
    const originalImage = (globalThis as unknown as { Image?: unknown }).Image;
    class LoadedImage {
      naturalWidth = 400;
      naturalHeight = 200;
      width = 400;
      height = 200;
      decoding = 'async';
      onload: () => void = () => {};
      onerror: () => void = () => {};
      set src(_value: string) {
        this.onload();
      }
    }
    (globalThis as unknown as { Image: unknown }).Image = LoadedImage;
    clearImageCache();
    try {
      const root = {
        ...createFrame({ id: 'root', size: { width: 800, height: 600 }, clipsContent: false }),
        children: ['photo'],
      };
      const photo = {
        ...createImage({
          id: 'photo',
          src: 'data:image/png;base64,AA==',
          fit: 'cover',
          position: { x: 20, y: 20 },
          size: { width: 240, height: 160 },
        }),
        parent: 'root',
      };
      const { ctx, drawImages } = createStubContext();
      renderDocument(ctx, { root, photo } as NodeMap, 'root', {
        camera: createCamera(),
        viewport: { width: 800, height: 600 },
        pixelRatio: 1,
        background: '#000',
        showGrid: false,
      });
      expect(drawImages.length).toBe(1);
      // Direct path: source crop + destination rect, exactly as before.
      expect(drawImages[0]!.length).toBe(9);
      expect(scaledImageCacheSizeForTests()).toBe(0);
    } finally {
      clearImageCache();
      (globalThis as unknown as { Image?: unknown }).Image = originalImage;
    }
  });
});

/**
 * v52.5/v52.6 — the wall-clock build budget, the stale-soft fallback, the
 * gesture deferral, the fair-share size cap and the refill-pending signal.
 * The count cap (8/pass) assumed ~1 ms per resample; the on-device benchmark
 * measured ~10 ms per 2048px resample on integrated GPUs, so these tests pin
 * the machine-adaptive guards that replaced it — and the v52.6 rules that
 * closed the last two loopholes behind the surviving wheel-zoom long tasks.
 */
describe('v52.5 progressive surface budget', () => {
  interface FactorySurface {
    width: number;
    height: number;
    getContext: () => {
      drawImage: (...args: unknown[]) => void;
      imageSmoothingEnabled: boolean;
      imageSmoothingQuality: string;
    };
  }

  function installSurfaceFactory(): {
    builds: Array<[number, number]>;
    surfaces: FactorySurface[];
  } {
    const builds: Array<[number, number]> = [];
    const surfaces: FactorySurface[] = [];
    setScaledImageSurfaceFactoryForTests((width, height) => {
      builds.push([width, height]);
      const surface: FactorySurface = {
        width,
        height,
        getContext: () => ({
          drawImage: () => {},
          imageSmoothingEnabled: true,
          imageSmoothingQuality: 'high',
        }),
      };
      surfaces.push(surface);
      return surface as unknown as HTMLCanvasElement;
    });
    return { builds, surfaces };
  }

  /** A scene of `count` cover-fit photos plus a stubbed instant Image. */
  function installImageScene(
    count: number,
    natural: { naturalWidth: number; naturalHeight: number } = { naturalWidth: 400, naturalHeight: 200 },
  ): {
    paint: (scale: number, progressive: boolean) => void;
    drawImages: unknown[][];
    restore: () => void;
  } {
    const originalImage = (globalThis as unknown as { Image?: unknown }).Image;
    class LoadedImage {
      naturalWidth = natural.naturalWidth;
      naturalHeight = natural.naturalHeight;
      width = natural.naturalWidth;
      height = natural.naturalHeight;
      decoding = 'async';
      onload: () => void = () => {};
      onerror: () => void = () => {};
      set src(_value: string) {
        this.onload();
      }
    }
    (globalThis as unknown as { Image: unknown }).Image = LoadedImage;
    clearImageCache();
    const children: string[] = [];
    const nodes: Record<string, unknown> = {};
    for (let index = 0; index < count; index += 1) {
      const id = `img${index}`;
      children.push(id);
      nodes[id] = {
        ...createImage({
          id,
          src: `data:image/png;base64,AA${index}`,
          fit: 'cover',
          // Single row inside the 1400×900 viewport: the draw list culls by
          // bounds, and the fair-share tests need EVERY image to demand a
          // surface each pass (overlapping is irrelevant to the painter).
          position: { x: 10 + index, y: 10 },
          size: { width: 240, height: 160 },
        }),
        parent: 'root',
      };
    }
    nodes['root'] = {
      ...createFrame({ id: 'root', size: { width: 1400, height: 900 }, clipsContent: false }),
      children,
    };
    const { ctx, drawImages } = createStubContext();
    let scale = 0.4;
    (ctx as unknown as { getTransform?: () => { a: number; b: number; c: number; d: number; e: number; f: number } }).getTransform = () => ({
      a: scale,
      b: 0,
      c: 0,
      d: scale,
      e: 0,
      f: 0,
    });
    const paint = (nextScale: number, progressive: boolean): void => {
      scale = nextScale;
      renderDocument(ctx, nodes as NodeMap, 'root', {
        camera: createCamera(),
        viewport: { width: 1400, height: 900 },
        pixelRatio: 1,
        background: '#000',
        showGrid: false,
        ...(progressive ? { progressiveImageSurfaces: true } : {}),
      });
    };
    const restore = (): void => {
      (globalThis as unknown as { Image?: unknown }).Image = originalImage;
    };
    return { paint, drawImages, restore };
  }

  /**
   * Deterministic thumb-decode control for queue tests. Wall-clock timers are
   * not a valid way to assert queue admission on Windows: a nominal 4 ms
   * decode can resolve before a 0 ms observer timer, or a 40 ms serial drain
   * can still be mid-queue. The production queue remains untouched; tests
   * release each decode explicitly and flush only promise microtasks.
   */
  async function flushThumbMicrotasks(): Promise<void> {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
  }

  function installDeferredThumbDecoder(thumb: {
    readonly width: number;
    readonly height: number;
    readonly close: () => void;
  }): {
    readonly started: number;
    readonly inFlight: number;
    readonly maxInFlight: number;
    readonly pending: number;
    readonly resetMaxInFlight: () => void;
    readonly flush: () => Promise<void>;
    readonly releaseNext: () => Promise<void>;
    readonly releaseAll: () => Promise<void>;
    readonly restore: () => void;
  } {
    const originalCreate = (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
    let started = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    const releases: Array<() => void> = [];
    (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = () => {
      started += 1;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise((resolve) => {
        releases.push(() => {
          inFlight -= 1;
          resolve(thumb);
        });
      });
    };
    const releaseNext = async (): Promise<void> => {
      const release = releases.shift();
      if (release === undefined) throw new Error('No deferred thumb decode is pending');
      release();
      await flushThumbMicrotasks();
    };
    const releaseAll = async (): Promise<void> => {
      while (releases.length > 0) await releaseNext();
    };
    return {
      get started() {
        return started;
      },
      get inFlight() {
        return inFlight;
      },
      get maxInFlight() {
        return maxInFlight;
      },
      get pending() {
        return releases.length;
      },
      resetMaxInFlight: () => {
        maxInFlight = 0;
      },
      flush: flushThumbMicrotasks,
      releaseNext,
      releaseAll,
      restore: () => {
        if (originalCreate === undefined) {
          delete (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
        } else {
          (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = originalCreate;
        }
      },
    };
  }

  afterEach(() => {
    setSurfaceBuildTimeBudgetForTests(null);
    setScaledImageSurfaceFactoryForTests(null);
    clearImageCache();
  });

  it('serves the stale surface when the pass budget is spent, then refills sharp', () => {
    // The v52.4 settle frame drew every budget-exhausted image straight from
    // its full-resolution bitmap — dozens of 20-35 MB composites in ONE frame
    // was half of the measured ≥100 ms zoom freeze. A progressive paint must
    // stretch the stale surface instead and report the deferral.
    const { builds, surfaces } = installSurfaceFactory();
    const scene = installImageScene(2);
    try {
      // Pass 1 (scale 0.4): both images build [256, 128].
      scene.paint(0.4, true);
      expect(builds).toEqual([[256, 128], [256, 128]]);
      expect(imageSurfaceRefillPending()).toBe(false);

      // Zero time budget: after the first build of a pass everything else
      // defers (the minimal progress guarantee keeps exactly one build).
      setSurfaceBuildTimeBudgetForTests(0);

      // Pass 2 (scale 0.6 — ladder rung crossed): img0 rebuilds (the pass's
      // one build), img1 is served its STALE surface, not the full bitmap.
      scene.paint(0.6, true);
      expect(builds).toEqual([[256, 128], [256, 128], [256, 200]]);
      expect(scene.drawImages[2]!.length).toBe(5);
      expect(scene.drawImages[2]![0]).toBe(surfaces[2]);
      expect(scene.drawImages[3]!.length).toBe(5);
      expect(scene.drawImages[3]![0]).toBe(surfaces[1]);
      expect(imageSurfaceRefillPending()).toBe(true);

      // Pass 3 (same scale): img0 hits its fresh surface; img0's rebuild
      // neighbour gets its own turn — the refill pattern — and the pending
      // signal clears once everything is sharp.
      scene.paint(0.6, true);
      expect(builds).toHaveLength(4);
      expect(imageSurfaceRefillPending()).toBe(false);
    } finally {
      scene.restore();
    }
  });

  it('keeps export renders sharp: no stale surfaces without the progressive flag', () => {
    const { builds } = installSurfaceFactory();
    const scene = installImageScene(2);
    try {
      scene.paint(0.4, false);
      expect(builds).toHaveLength(2);

      setSurfaceBuildTimeBudgetForTests(0);
      // img0 rebuilds; img0's neighbour falls back to the DIRECT full-res
      // draw (9 args, source bitmap) — exported pixels must never be soft —
      // and reports no refill work.
      scene.paint(0.6, false);
      expect(builds).toEqual([[256, 128], [256, 128], [256, 200]]);
      expect(scene.drawImages[3]!.length).toBe(9);
      expect(imageSurfaceRefillPending()).toBe(false);
    } finally {
      scene.restore();
    }
  });

  it('bounds builds by wall-clock time: one build per pass on the slowest budget', () => {
    const { builds } = installSurfaceFactory();
    const scene = installImageScene(12);
    try {
      setSurfaceBuildTimeBudgetForTests(0);
      scene.paint(1, true);
      // 12 eligible images, but only the pass's guaranteed first build runs.
      expect(builds).toHaveLength(1);
      expect(surfaceBuildsThisPassForTests()).toBe(1);
      expect(imageSurfaceRefillPending()).toBe(true);

      scene.paint(1, true);
      expect(builds).toHaveLength(2);
    } finally {
      scene.restore();
    }
  });

  it('builds nothing at all while a zoom gesture is live, then refills after settle', () => {
    const { builds, surfaces } = installSurfaceFactory();
    const scene = installImageScene(2);
    try {
      // v52.6 rule 2: a live gesture builds NOTHING — not even the pass's
      // first build, which used to be unlimited-time and was the most
      // expensive resample of the whole sweep at the top of the zoom range.
      // The direct draw stands in and the deferral is reported.
      markImageResampleGesture(60_000);
      scene.paint(0.4, true);
      expect(builds).toEqual([]);
      expect(scene.drawImages[0]!.length).toBe(9); // full-res direct draw
      expect(scene.drawImages[1]!.length).toBe(9);
      expect(imageSurfaceRefillPending()).toBe(true);

      // Same gesture, second pass: still no builds, still deferred.
      scene.paint(0.5, true);
      expect(builds).toEqual([]);
      expect(imageSurfaceRefillPending()).toBe(true);

      // The gesture settles: the next pass builds inside the normal budget
      // and the refill signal clears once both images are sharp.
      expireImageResampleGestureForTests();
      scene.paint(0.5, true);
      expect(builds).toEqual([[256, 128], [256, 128]]);
      expect(imageSurfaceRefillPending()).toBe(false);
      // The stats snapshot carries the builds and direct draws for the bench.
      const stats = readImageSurfaceStats();
      expect(stats.totalBuilds).toBe(2);
      expect(stats.totalBuildsDuringGesture).toBe(0);
      expect(stats.cacheEntries).toBe(2);
      expect(stats.lastPassDirectDraws).toBe(0);
      expect(stats.totalEvictions).toBe(0);

      // A NEW gesture with cached surfaces: rung crossed, both serve stale —
      // the soft-serve rule that keeps wheel frames cheap. (Pass 4 of this
      // scene: its draws are drawImages[6] and [7].)
      markImageResampleGesture(60_000);
      scene.paint(0.6, true);
      expect(builds).toEqual([[256, 128], [256, 128]]);
      expect(scene.drawImages[6]![0]).toBe(surfaces[0]);
      expect(scene.drawImages[7]![0]).toBe(surfaces[1]);
      expect(imageSurfaceRefillPending()).toBe(true);
    } finally {
      scene.restore();
    }
  });

  it('caps progressive surfaces at a fair share of the byte budget (v52.6)', () => {
    // 80 big-natural-size photos at a scale where the uncapped target is the
    // full 2048×1365 source. The share divisor lags one pass (the first pass
    // runs with the 16-image floor), so the cap is asserted from pass 2 on:
    // every build fits 90% of the byte budget / 80 images, the cache never
    // evicts, and exports keep the full-resolution target.
    const { builds } = installSurfaceFactory();
    const scene = installImageScene(80, { naturalWidth: 2048, naturalHeight: 1365 });
    try {
      scene.paint(8, true); // pass 1: 8 uncapped builds (divisor floor 16)
      expect(builds.length).toBe(8); // count cap per pass
      const shareMaxPixels = (320 * 1024 * 1024 * 0.9) / 4 / 80;

      builds.length = 0;
      scene.paint(8, true); // pass 2: demand=80 recorded → share caps builds
      expect(builds.length).toBe(8); // images 9-16; images 1-8 serve sharp
      for (const [width, height] of builds) {
        expect(width * height).toBeGreaterThan(64 * 64);
        expect(width * height).toBeLessThanOrEqual(shareMaxPixels);
      }
      const stats = readImageSurfaceStats();
      expect(stats.totalEvictions).toBe(0);
      expect(stats.lastPassDemand).toBe(80);
      expect(stats.cacheEntries).toBe(16);
      expect(stats.cacheBytes).toBeLessThanOrEqual(320 * 1024 * 1024);

      // Exports are never share-capped: the same scene without the
      // progressive flag builds the full-resolution target.
      clearImageCache();
      builds.length = 0;
      scene.paint(8, false);
      expect(builds.length).toBe(8);
      for (const [width, height] of builds) {
        expect(width * height).toBeGreaterThan(shareMaxPixels);
      }
    } finally {
      scene.restore();
    }
  });

  it('serves a share-capped surface as sharp on later passes (no rebuild storm)', () => {
    // The cap must apply to the TARGET, not just the build — otherwise a
    // capped entry never "covers" its uncapped target and every pass
    // rebuilds it. Two huge-natural-size images: even the 16-image floor
    // share binds against a 4096×2048 target, so pass 1 builds capped and
    // pass 2 must serve BOTH from the cache with zero rebuilds.
    const { builds, surfaces } = installSurfaceFactory();
    const scene = installImageScene(2, { naturalWidth: 4096, naturalHeight: 2731 });
    try {
      scene.paint(8, true);
      expect(builds.length).toBe(2);
      const shareMaxPixels = (320 * 1024 * 1024 * 0.9) / 4 / 16;
      for (const [width, height] of builds) {
        expect(width * height).toBeGreaterThan(64 * 64);
        expect(width * height).toBeLessThanOrEqual(shareMaxPixels);
      }

      scene.paint(8, true);
      expect(builds).toHaveLength(2); // no rebuilds — every entry covered its target
      expect(scene.drawImages[2]![0]).toBe(surfaces[0]);
      expect(scene.drawImages[3]![0]).toBe(surfaces[1]);
      expect(readImageSurfaceStats().lastPassStaleServed).toBe(0);
    } finally {
      scene.restore();
    }
  });

  it('deep-minified draws composite from the async thumb, not the full-res texture (v52.7 → v52.8)', async () => {
    // The v52.6 on-device report left two 58-92 ms wheel-zoom stalls with
    // builds=0/evictions=0, starting exactly when the sweep bottomed out at
    // MIN_ZOOM: the first deep-minified draw of each full-res texture pays
    // the texture's whole mip-chain build (~1-2 ms per 3 MP texture, 72
    // photos landing in the same two frames). Below ~1/8× the painter must
    // composite from the pre-warmed 256px thumb instead.
    //
    // v52.8 sharpens the contract from the second on-device round: while the
    // thumb is still decoding, a deep-minified frame draws the placeholder —
    // it must NOT fall back to the full-res bitmap one last time. The load
    // burst of a photo-heavy project (screenshot: 5% zoom, 6 fps, 162 ms avg
    // / 390 ms worst) was exactly this fallback running for every photo at
    // once, frame after frame, for the whole decode window.
    const createdThumbs: Array<{ width: number; close: () => void }> = [];
    const thumb = { width: 256, height: 170, close: () => {} };
    const originalCreate = (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
    (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = (
      _image: unknown,
      options: { resizeWidth: number },
    ) => {
      createdThumbs.push({ width: options.resizeWidth, close: () => {} });
      return Promise.resolve(thumb);
    };
    const scene = installImageScene(1, { naturalWidth: 2048, naturalHeight: 1365 });
    try {
      // First paint at scale 0.1 (progressive): dest 24×16 device px — below
      // the direct-draw floor AND deep-minified. The thumb is still decoding
      // (async), so this pass draws the placeholder and never touches the
      // full-res raster.
      scene.paint(0.1, true);
      expect(scene.drawImages).toHaveLength(0);
      expect(createdThumbs).toHaveLength(1); // thumb requested on load
      expect(createdThumbs[0]!.width).toBe(256);
      expect(readImageSurfaceStats().lastPassThumbServed).toBe(0);
      // Reference paint (non-progressive): the export contract keeps the
      // sharp full-res composite — and gives us the cover-fit source rect to
      // compare the thumb draw against.
      scene.paint(0.1, false);
      const fullRes = scene.drawImages[0]!;
      expect(fullRes[0]).toBeInstanceOf(Object); // the Image itself
      expect(readImageSurfaceStats().lastPassThumbServed).toBe(0);
      // Let the async decode land.
      await new Promise((resolve) => setTimeout(resolve, 0));
      // Second progressive paint, same scale: the thumb stands in — 10-arg
      // draw with the source rect rescaled into the thumb's pixel space
      // (256/2048 = 1/8). The 256px thumb oversamples the 24×16 destination,
      // so no surface is demanded or built — the deep tier replaces the cache.
      scene.paint(0.1, true);
      const thumbDraw = scene.drawImages[1]!;
      expect(thumbDraw[0]).toBe(thumb);
      expect(thumbDraw.length).toBe(9);
      // Source rect rescaled into the thumb's pixel space (256/2048 = 1/8).
      expect(thumbDraw[1]).toBeCloseTo((fullRes[1] as number) * (256 / 2048), 6);
      expect(thumbDraw[2]).toBeCloseTo((fullRes[2] as number) * (256 / 2048), 6);
      expect(thumbDraw[3]).toBeCloseTo((fullRes[3] as number) * (256 / 2048), 6);
      expect(thumbDraw[4]).toBeCloseTo((fullRes[4] as number) * (256 / 2048), 6);
      // Destination untouched by the thumb switch.
      expect(thumbDraw[5]).toBe(fullRes[5]);
      expect(thumbDraw[8]).toBe(fullRes[8]);
      expect(readImageSurfaceStats().lastPassThumbServed).toBe(1);
      expect(readImageSurfaceStats().lastPassDirectDraws).toBe(0);
      expect(readImageSurfaceStats().totalBuilds).toBe(0);

      // A deeper zoom-out at scale 0.4 (dest 96×64 — still under 1/8 of the
      // 2048px source, still thumb-covered): the thumb keeps serving and the
      // surface cache is never asked to build.
      scene.paint(0.4, true);
      expect(scene.drawImages[2]![0]).toBe(thumb);
      expect(readImageSurfaceStats().totalBuilds).toBe(0);

      // A moderate minification (dest ≥ 1/8 of the source) never uses the
      // thumb: scale 1.2 → dest 288×192 device px (ratio 0.14 > 1/8), so the
      // surface cache covers it with a real surface.
      const { builds, surfaces } = installSurfaceFactory();
      scene.paint(1.2, true);
      expect(builds).toEqual([[512, 512]]);
      expect(scene.drawImages[3]![0]).toBe(surfaces[0]);
    } finally {
      scene.restore();
      if (originalCreate === undefined) {
        delete (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
      } else {
        (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = originalCreate;
      }
    }
  });

  it('v52.19: image placeholders are counted per pass (the drag-backdrop capture guard)', async () => {
    // The on-device report: dragging one freshly-placed huge image kept every
    // OTHER image invisible for the whole gesture, returning on release. The
    // drag backdrop froze a capture taken while those images were still
    // mid-load — painted as placeholders. The painter must count placeholder
    // paints per pass so the stage can refuse to freeze such a frame.
    const originalCreate = (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
    // A thumb that never lands keeps both images in the placeholder window.
    (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = () =>
      new Promise(() => {});
    const scene = installImageScene(2, { naturalWidth: 7680, naturalHeight: 4320 });
    try {
      // Deep-minified progressive paint (scale 0.05 → dest 12×8 device px):
      // both images draw the dark checker placeholder.
      scene.paint(0.05, true);
      expect(scene.drawImages).toHaveLength(0);
      expect(readImageSurfaceStats().lastPassImagePlaceholders).toBe(2);
      // A later pass while the sources are still unavailable keeps counting —
      // the guard reads the LAST pass, so it must reset with every pass.
      scene.paint(0.05, true);
      expect(readImageSurfaceStats().lastPassImagePlaceholders).toBe(2);
    } finally {
      scene.restore();
      if (originalCreate === undefined) {
        delete (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
      } else {
        (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = originalCreate;
      }
    }
  });

  it('the thumb stands in across the whole minify band when no sharp source exists (v52.8)', async () => {
    // The v52.7 Extreme pair pinpointed the surviving stalls: images with no
    // cached surface drew straight from their 2048px bitmaps anywhere above
    // the 1/8 line — the 106 ms clean-doc frames and the 112-410 ms
    // heavy-project long tasks all landed in that 1/8→1/2 band. With no
    // surface available, any destination under half the source width must
    // composite from the thumb instead, gesture or not.
    const thumb = { width: 256, height: 170, close: () => {} };
    const originalCreate = (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
    (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = () =>
      Promise.resolve(thumb);
    const scene = installImageScene(1, { naturalWidth: 2048, naturalHeight: 1365 });
    try {
      // Request the image (and its thumb) with a first paint; without a
      // gesture the jsdom build fails and the full-res draw stands in.
      scene.paint(3.0, true);
      expect(scene.drawImages[0]![0]).toBeInstanceOf(Object);
      await new Promise((resolve) => setTimeout(resolve, 0)); // thumb ready
      // Scale 3.0: dest 720×480 device px — ratio 0.35, mid band, above 1/8
      // and under 1/2. The surface build is deferred (gesture live), so the
      // thumb must serve instead of the full-res bitmap.
      markImageResampleGesture(10_000);
      scene.paint(3.0, true);
      expect(scene.drawImages[1]![0]).toBe(thumb);
      expect(readImageSurfaceStats().lastPassThumbServed).toBe(1);
      expect(readImageSurfaceStats().lastPassDeferred).toBe(1);
      expireImageResampleGestureForTests();

      // Above half the source width the full-res composite returns: scale 5
      // → dest 1200×800 (ratio 0.59 > 1/2) — a near-1:1 blit, sharp and cheap.
      scene.paint(5.0, true);
      expect(scene.drawImages[2]![0]).not.toBe(thumb);
      expect(readImageSurfaceStats().lastPassDirectDraws).toBe(1);
    } finally {
      scene.restore();
      expireImageResampleGestureForTests();
      if (originalCreate === undefined) {
        delete (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
      } else {
        (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = originalCreate;
      }
    }
  });

  it('a live gesture takes NO cold first sample; settle passes warm exactly one per pass (v52.10)', async () => {
    // The v52.9 Extreme pair finally convicted the warm-up allowance itself:
    // the clean-doc report froze 3× ≥100 ms (max 104.3 ms, LT 0) while the
    // heavy-project run over already-warm textures stayed at 11.4 ms max —
    // same sweep, same 72 cold photos, so the ONLY differing variable was
    // texture temperature, and the only code path direct-drawing a cold
    // texture mid-gesture was the allowance (4 slots ≈ 4 × 26 ms ≈ 104 ms).
    // v52.10 stand-down: during a live gesture a cold LARGE texture NEVER
    // direct-draws (its thumb stands in and the refill signal stays raised);
    // once the gesture settles, a pass may take exactly ONE first sample —
    // the rest wait on their thumbs for a later refill pass.
    const thumb = { width: 256, height: 170, close: () => {} };
    const originalCreate = (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
    (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = () =>
      Promise.resolve(thumb);
    // 6 images, all ≥ src/2 on screen at scale 5 (dest 1200 px vs 2048 px
    // source → ratio 0.59), no surface factory so every surface build fails
    // (the jsdom contract the v52.8 tests rely on).
    const scene = installImageScene(6, { naturalWidth: 2048, naturalHeight: 1365 });
    try {
      // Prime WITHOUT warming any texture: load the images deep-minified
      // (progressive paints placeholder while the thumbs decode, then
      // composite from the thumbs) — a direct draw would mark the texture
      // warm and the gesture pass below would legitimately keep it direct.
      scene.paint(0.1, true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      scene.paint(0.1, true); // thumb-covered: still no direct draw
      expect(scene.drawImages).toHaveLength(6);
      expect(scene.drawImages[0]![0]).toBe(thumb);
      // Gesture pass at scale 5 (ratio 0.59 — the freeze band): zero cold
      // first samples ship; all six stand in on their thumbs and the refill
      // signal stays raised so the settle path keeps sharpening.
      markImageResampleGesture(60_000);
      scene.paint(5.0, true);
      expect(readImageSurfaceStats().lastPassDirectDraws).toBe(0);
      expect(readImageSurfaceStats().lastPassThumbServed).toBe(6);
      expect(readImageSurfaceStats().lastPassColdStanddowns).toBe(6);
      expect(imageSurfaceRefillPending()).toBe(true);
      expireImageResampleGestureForTests();
      // Settle passes (gesture expired): exactly ONE cold first sample per
      // pass — the first pass warms img0, the other five stand down.
      scene.paint(5.0, true);
      expect(readImageSurfaceStats().lastPassDirectDraws).toBe(1);
      expect(readImageSurfaceStats().lastPassThumbServed).toBe(5);
      expect(readImageSurfaceStats().lastPassColdStanddowns).toBe(5);
      expect(scene.drawImages[12]![0]).toBeInstanceOf(Object); // img0: the Image
      expect(scene.drawImages[13]![0]).toBe(thumb); // img1: thumb stand-in
      // Every further settle pass warms exactly one more cold texture.
      for (let pass = 2; pass <= 6; pass += 1) {
        scene.paint(5.0, true);
        expect(readImageSurfaceStats().lastPassDirectDraws).toBe(pass);
        expect(readImageSurfaceStats().lastPassThumbServed).toBe(6 - pass);
      }
      // Fully warm: a final pass draws all six direct, no stand-downs.
      scene.paint(5.0, true);
      expect(readImageSurfaceStats().lastPassDirectDraws).toBe(6);
      expect(readImageSurfaceStats().lastPassThumbServed).toBe(0);
      expect(readImageSurfaceStats().lastPassColdStanddowns).toBe(0);
    } finally {
      scene.restore();
      expireImageResampleGestureForTests();
      if (originalCreate === undefined) {
        delete (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
      } else {
        (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = originalCreate;
      }
    }
  });

  it('a decode burst placeholders every pending draw even near 1:1; one pending thumb keeps the sharp draw (v52.13)', async () => {
    // The v52.8 load screenshot (5% zoom, 6 fps, 158 ms avg / 351 ms worst)
    // survived the deep-band placeholder fix because the open path paints
    // BEFORE the fit effect clamps the camera — photos land near 1:1, outside
    // every minification band. The v52.9 rule placeholdered those draws once
    // MORE than PENDING_THUMB_BURST_THRESHOLD (4) thumbs decoded at once;
    // the real-content diagnostics (84-photo Desktop project, v52.13) pinned
    // the remaining worst 301 ms frame on the 1-4-pending onset window, where
    // every landing image still paid a full-res first sample or a surface
    // build. The burst now begins at the SECOND pending thumb
    // (PENDING_THUMB_EARLY_BURST): the very first pass placeholders every
    // image but the first, and a single pending thumb (one image inserted
    // into a quiet document) still keeps the sharp direct draw.
    const thumb = { width: 256, height: 170, close: () => {} };
    let releaseThumbs: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseThumbs = resolve;
    });
    const originalCreate = (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
    (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = () =>
      gate.then(() => thumb);
    const burst = installImageScene(6, { naturalWidth: 2048, naturalHeight: 1365 });
    try {
      // First progressive paint at scale 5 (ratio 0.59 — near 1:1): the
      // pending counter climbs as each image lands, so the burst's onset is
      // bounded to a SINGLE metered cold first sample (the v52.13 early bar
      // covers everything after it) — a mass import can never pay tens of
      // uploads in one frame again.
      burst.paint(5.0, true);
      expect(burst.drawImages).toHaveLength(1); // the metered onset
      expect(readImageSurfaceStats().lastPassThumbServed).toBe(0);
      expect(readImageSurfaceStats().lastPassDirectDraws).toBe(1);
      // Images 1-5 are past the v52.13 early-burst bar (pending ≥ 2) and
      // placeholder through the burst rule — no full-res first samples, no
      // surface builds, no cold stand-downs anywhere in the onset pass.
      expect(readImageSurfaceStats().lastPassColdStanddowns).toBe(0);
      // The export contract is unchanged: non-progressive paints keep the
      // sharp full-res composite even mid-burst (and mark the textures warm
      // — one export warms the document).
      burst.paint(5.0, false);
      expect(burst.drawImages).toHaveLength(7);
      expect(burst.drawImages[6]![0]).toBeInstanceOf(Object);
      // Burst drains: the thumbs land and the warm set (from the export pass
      // above plus the metered onset) keeps the direct path everywhere.
      releaseThumbs!();
      await new Promise((resolve) => setTimeout(resolve, 0));
      burst.paint(5.0, true);
      expect(readImageSurfaceStats().lastPassDirectDraws).toBe(6);
    } finally {
      burst.restore();
      if (originalCreate === undefined) {
        delete (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
      } else {
        (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = originalCreate;
      }
    }
    // Single pending thumb: ONE image inserted into a quiet document keeps
    // the sharp direct draw while its thumb decodes.
    const single = installImageScene(1, { naturalWidth: 2048, naturalHeight: 1365 });
    try {
      single.paint(5.0, true);
      expect(single.drawImages).toHaveLength(1);
      expect(single.drawImages[0]![0]).toBeInstanceOf(Object);
      expect(readImageSurfaceStats().lastPassDirectDraws).toBe(1);
    } finally {
      single.restore();
      if (originalCreate === undefined) {
        delete (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
      } else {
        (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = originalCreate;
      }
    }
  });

  it('thumb decodes queue behind a small concurrency window (v52.13)', async () => {
    // The v52.9 load screenshot (7 fps / 106.5 ms paints at 5% zoom, every
    // image placeholder'd) had one remaining explanation once the headless
    // probe measured the same document shape's renderDocument at ~3.6 ms CPU:
    // the paint was waiting on a GPU saturated by the decode burst itself —
    // a project Open fires createImageBitmap for every photo at once. The
    // queue keeps at most THUMB_DECODE_CONCURRENCY decodes in flight so the
    // rasterizer keeps the GPU; thumbs land in registration order and the
    // pending counter drains only when the queue empties. v52.13: the first
    // real-content diagnostics measured 5 fps under FOUR concurrent decodes
    // on the user's shared-memory Iris Xe — the window is now three wide.
    const thumb = { width: 256, height: 170, close: () => {} };
    const decoder = installDeferredThumbDecoder(thumb);
    const scene = installImageScene(10, { naturalWidth: 2048, naturalHeight: 1365 });
    try {
      // One paint deep-minified: all ten request their thumb during the pass
      // (placeholders meanwhile), the queue admits the first three decodes.
      scene.paint(0.1, true);
      expect(decoder.started).toBe(3);
      // Resolve one decode at a time. Each settlement admits exactly one
      // replacement while the three-wide window remains full.
      await decoder.releaseAll();
      expect(decoder.started).toBe(10);
      expect(decoder.maxInFlight).toBeLessThanOrEqual(3);
      // The burst counter is back to zero and every thumb is ready.
      scene.paint(0.1, true);
      expect(readImageSurfaceStats().lastPassThumbServed).toBe(10);
      expect(readImageSurfaceStats().lastPassDirectDraws).toBe(0);
    } finally {
      scene.restore();
      decoder.restore();
    }
  });

  it('a live zoom gesture parks the thumb queue; the next paint after expiry resumes it (v52.11)', async () => {
    // The four on-device Extreme pairs pinned the surviving wheel-zoom
    // freeze: it fires ONLY on a cold cache, exactly while the thumb burst
    // drains THROUGH the sweep (cold runs 0 → 72 thumbs mid-zoom, 3 × j100;
    // warm runs j100 = 0). So while a gesture is live the queue must admit
    // NO new decode — in-flight ones finish, everything else waits for the
    // settle paint, which restarts the drain after the gesture expires.
    const thumb = { width: 256, height: 170, close: () => {} };
    const decoder = installDeferredThumbDecoder(thumb);
    const scene = installImageScene(10, { naturalWidth: 2048, naturalHeight: 1365 });
    try {
      // First paint: thumbs requested, the idle window admits 3 decodes
      // (v52.13: the concurrency window is three wide).
      scene.paint(0.1, true);
      expect(decoder.started).toBe(3);
      // A zoom wheel arrives: the queue parks. The three in-flight decodes
      // resolve, but nothing new starts while the gesture window holds.
      markImageResampleGesture();
      await decoder.releaseAll();
      expect(decoder.started).toBe(3);
      // Mark the deadline just in the past: this is the deterministic
      // equivalent of the first settle paint after expiry, still inside the
      // single-slot resume window.
      markImageResampleGesture(-1);
      scene.paint(0.1, true);
      expect(decoder.started).toBe(4);
      // The serial queue drains once each deferred decode is released.
      await decoder.releaseAll();
      expect(decoder.started).toBe(10);
      scene.paint(0.1, true);
      expect(readImageSurfaceStats().lastPassThumbServed).toBe(10);
      expect(readImageSurfaceStats().lastPassDirectDraws).toBe(0);
    } finally {
      scene.restore();
      decoder.restore();
    }
  });

  it('the thumb queue resumes ONE-wide right after a gesture expires (v52.15)', async () => {
    // The cold Extreme run 092013 parked the thumb queue for the whole
    // wheel-zoom scenario and STILL took 4 j32 frames (max 42.5 ms) — the
    // ≤3 in-flight decodes completing into the sweep were the only GPU work
    // left to collide (builds/evictions/long-tasks all zero). The settle
    // paint fires ~40 ms after the gesture deadline passes, so the old pump
    // restarted the full 3-wide burst at the exact moment the settle raster
    // runs. The v52.15 resume window admits ONE decode at a time until
    // 600 ms have passed since expiry.
    const thumb = { width: 256, height: 170, close: () => {} };
    const decoder = installDeferredThumbDecoder(thumb);
    const scene = installImageScene(10, { naturalWidth: 2048, naturalHeight: 1365 });
    try {
      // Idle: the queue runs at full width.
      scene.paint(0.1, true);
      expect(decoder.started).toBe(3);
      // A gesture parks the queue; the in-flight decodes drain, nothing new.
      markImageResampleGesture();
      await decoder.releaseAll();
      expect(decoder.started).toBe(3);
      // Mark the deadline just in the past: the next paint is inside the
      // single-slot resume window without waiting on a platform timer.
      markImageResampleGesture(-1);
      decoder.resetMaxInFlight();
      scene.paint(0.1, true);
      expect(decoder.started).toBe(4);
      expect(decoder.maxInFlight).toBe(1);
      // The rest of the queue drains serially, never two at once.
      await decoder.releaseAll();
      expect(decoder.started).toBe(10);
      expect(decoder.maxInFlight).toBe(1);
      scene.paint(0.1, true);
      expect(readImageSurfaceStats().lastPassThumbServed).toBe(10);
      expect(readImageSurfaceStats().lastPassDirectDraws).toBe(0);
    } finally {
      scene.restore();
      decoder.restore();
    }
  });

  it('the thumb pipeline returns to full width once the resume window has passed (v52.15)', async () => {
    const thumb = { width: 256, height: 170, close: () => {} };
    const decoder = installDeferredThumbDecoder(thumb);
    const scene = installImageScene(10, { naturalWidth: 2048, naturalHeight: 1365 });
    try {
      // Park the queue before the first paint: requests queue, nothing starts.
      markImageResampleGesture(50);
      scene.paint(0.1, true);
      expect(decoder.started).toBe(0);
      // An expired deadline 601 ms in the past is deterministically beyond
      // the 600 ms single-slot resume window. The next paint must admit the
      // full three-wide pipeline.
      markImageResampleGesture(-601);
      scene.paint(0.1, true);
      expect(decoder.started).toBe(3);
      expect(decoder.maxInFlight).toBe(3);
    } finally {
      scene.restore();
      decoder.restore();
    }
  });

  // ------------------------------------------------------------------
  // v52.17 — the budgeted full-res image inventory. The freeze report:
  // 629 photos imported (~4.2 MP each), 128 placed in one drop; every
  // visible image decoded its full ~17 MB texture with no concurrency
  // bound and no eviction, the decoded inventory alone passed 3.5 GB on a
  // 16 GB shared-memory-iGPU machine and the OS stopped responding (even
  // other apps' terminals would not close).
  // ------------------------------------------------------------------

  /**
   * v52.17: an asset-backed scene whose nodes carry assetMetadata — the
   * natural dimensions are known to the painter BEFORE any decode, which is
   * what lets the cold path serve thumbs without ever loading the full-res
   * element. `autoLoad: false` keeps element decodes manual for the
   * load-queue test.
   */
  function installAssetImageScene(
    count: number,
    natural: { naturalWidth: number; naturalHeight: number },
    options: { readonly autoLoad: boolean } = { autoLoad: true },
  ): {
    paint: (scale: number, progressive: boolean) => void;
    drawImages: unknown[][];
    srcSetCount: () => number;
    pending: Array<{ onload: () => void; onerror: () => void }>;
    restore: () => void;
  } {
    const originalImage = (globalThis as unknown as { Image?: unknown }).Image;
    let srcSet = 0;
    const pending: Array<{ onload: () => void; onerror: () => void }> = [];
    class LoadedImage {
      naturalWidth = natural.naturalWidth;
      naturalHeight = natural.naturalHeight;
      width = natural.naturalWidth;
      height = natural.naturalHeight;
      decoding = 'async';
      onload: () => void = () => {};
      onerror: () => void = () => {};
      set src(_value: string) {
        srcSet += 1;
        pending.push(this as unknown as { onload: () => void; onerror: () => void });
        if (options.autoLoad) this.onload();
      }
    }
    (globalThis as unknown as { Image: unknown }).Image = LoadedImage;
    clearImageCache();
    const children: string[] = [];
    const nodes: Record<string, unknown> = {};
    for (let index = 0; index < count; index += 1) {
      const id = `img${index}`;
      children.push(id);
      const { src: _src, ...assetBacked } = createImage({
        id,
        src: '',
        assetId: `sha256:asset${index}`,
        assetMetadata: {
          mime: 'image/jpeg',
          byteLength: 1024,
          width: natural.naturalWidth,
          height: natural.naturalHeight,
        },
        fit: 'cover',
        position: { x: 10 + index, y: 10 },
        size: { width: 240, height: 160 },
      });
      nodes[id] = { ...assetBacked, parent: 'root' };
    }
    nodes['root'] = {
      ...createFrame({ id: 'root', size: { width: 1400, height: 900 }, clipsContent: false }),
      children,
    };
    const { ctx, drawImages } = createStubContext();
    let scale = 0.4;
    (ctx as unknown as { getTransform?: () => { a: number; b: number; c: number; d: number; e: number; f: number } }).getTransform = () => ({
      a: scale,
      b: 0,
      c: 0,
      d: scale,
      e: 0,
      f: 0,
    });
    const paint = (nextScale: number, progressive: boolean): void => {
      scale = nextScale;
      renderDocument(ctx, nodes as NodeMap, 'root', {
        camera: createCamera(),
        viewport: { width: 1400, height: 900 },
        pixelRatio: 1,
        background: '#000',
        showGrid: false,
        ...(progressive ? { progressiveImageSurfaces: true } : {}),
        resolveImageSource: (assetId) => `blob:${assetId}`,
      });
    };
    const restore = (): void => {
      (globalThis as unknown as { Image?: unknown }).Image = originalImage;
    };
    return { paint, drawImages, srcSetCount: () => srcSet, pending, restore };
  }

  /** Installs the fetch stub the cold thumb decode path needs. */
  function installFetchStub(): () => void {
    const originalFetch = (globalThis as unknown as { fetch?: unknown }).fetch;
    (globalThis as unknown as { fetch: unknown }).fetch = async () => ({
      ok: true,
      blob: async () => new Blob(['thumb-bytes']),
    });
    return () => {
      if (originalFetch === undefined) {
        delete (globalThis as unknown as { fetch?: unknown }).fetch;
      } else {
        (globalThis as unknown as { fetch: unknown }).fetch = originalFetch;
      }
    };
  }

  it('a cold metadata image serves its thumb WITHOUT ever loading full-res (v52.17)', async () => {
    // The overview contract: 128 placed ~4.2MP photos at 45% zoom must not
    // materialise a single 17 MB texture. The thumb decodes straight from
    // the source bytes (fetch → createImageBitmap(blob, resize)) behind the
    // 3-wide thumb queue, and the covering thumb serves every later pass.
    const thumb = { width: 256, height: 170, close: () => {} };
    const decoder = installDeferredThumbDecoder(thumb);
    const restoreFetch = installFetchStub();
    const scene = installAssetImageScene(10, { naturalWidth: 2048, naturalHeight: 1365 });
    try {
      // First overview paint: placeholders while the cold thumbs decode.
      // Flush only the fetch/blob promise chain; no platform timer is needed
      // to assert that exactly the first three decodes were admitted.
      scene.paint(0.1, true);
      await decoder.flush();
      expect(decoder.started).toBe(3);
      expect(scene.srcSetCount()).toBe(0); // NO full-res load was started
      // Resolve the queue explicitly; every settlement admits the next cold
      // thumb without ever demanding a full-resolution Image element.
      await decoder.releaseAll();
      expect(decoder.started).toBe(10);
      // Second overview paint: every image composites from its thumb.
      scene.paint(0.1, true);
      expect(readImageSurfaceStats().lastPassThumbServed).toBe(10);
      expect(readImageSurfaceStats().lastPassDirectDraws).toBe(0);
      expect(scene.srcSetCount()).toBe(0);
      // The whole point: the decoded full-res inventory is EMPTY.
      const inventory = imageCacheInventoryForTests();
      expect(inventory.entries).toBe(10);
      expect(inventory.ready).toBe(0);
      expect(inventory.bytes).toBe(0);
    } finally {
      scene.restore();
      restoreFetch();
      decoder.restore();
    }
  });

  it('full-res loads run behind a bounded queue that parks on gestures (v52.17)', async () => {
    // A zoom-in past thumb coverage over ten cold images demands sharp
    // pixels: at most IMAGE_LOAD_CONCURRENCY (6) loads may run at once, a
    // live camera gesture parks the queue entirely, and the first paint
    // after expiry admits ONE load (the 600 ms single-slot resume window)
    // before full width returns.
    const scene = installAssetImageScene(10, { naturalWidth: 2048, naturalHeight: 1365 }, {
      autoLoad: false,
    });
    try {
      // Sharp demand (device 480×320 > the 256px thumb): the first paint
      // starts 6 loads, queues the other 4.
      scene.paint(2.0, true);
      expect(scene.srcSetCount()).toBe(6);
      // A zoom gesture parks the queue: the queued 4 wait.
      markImageResampleGesture(50);
      scene.paint(2.0, true);
      expect(scene.srcSetCount()).toBe(6);
      // The 6 in-flight loads land — the pump admits nothing new while the
      // gesture holds.
      for (const element of [...scene.pending]) element.onload();
      expect(scene.srcSetCount()).toBe(6);
      // ~180 ms after the 50 ms window expires (inside the 600 ms resume
      // window), the next paint's end-of-pass pump admits exactly ONE load.
      await new Promise((resolve) => setTimeout(resolve, 230));
      scene.paint(2.0, true);
      expect(scene.srcSetCount()).toBe(7);
      // Past the 600 ms window the queue returns to full width and the
      // remaining 3 start.
      await new Promise((resolve) => setTimeout(resolve, 650));
      scene.paint(2.0, true);
      expect(scene.srcSetCount()).toBe(10);
      // The remaining manual elements land: every entry is ready now.
      for (const element of [...scene.pending]) element.onload();
      expect(imageCacheInventoryForTests().ready).toBe(10);
    } finally {
      scene.restore();
    }
  });

  it('the byte budget evicts the coldest full-res elements and keeps thumbs (v52.17)', async () => {
    // Four ~11.2 MB textures against a two-element budget: the two coldest
    // entries lose their element (thumb and dimensions stay resident), and
    // an overview pass afterwards serves all four from thumbs without
    // reloading a single element.
    const thumb = { width: 256, height: 170, close: () => {} };
    const originalCreate = (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
    (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = () =>
      new Promise((resolve) => {
        setTimeout(() => resolve(thumb), 4);
      });
    const restoreFetch = installFetchStub();
    const scene = installAssetImageScene(4, { naturalWidth: 2048, naturalHeight: 1365 });
    try {
      // Two decoded elements' worth of bytes (2 × 2048×1365×4 ≈ 22.4 MB).
      setImageCacheBudgetForTests(2 * 2048 * 1365 * 4);
      // Sharp demand loads all four (auto-onload stub resolves them in
      // sequence); the budget keeps only the two most recent.
      scene.paint(2.0, true);
      const inventory = imageCacheInventoryForTests();
      expect(inventory.entries).toBe(4);
      expect(inventory.ready).toBe(2);
      expect(inventory.evictions).toBe(2);
      // The evicted entries' thumbs decode from the source bytes.
      await new Promise((resolve) => setTimeout(resolve, 60));
      // Overview pass: all four serve their thumbs — the two evicted
      // entries do NOT reload (that is the whole memory contract).
      const srcSetBefore = scene.srcSetCount();
      scene.paint(0.1, true);
      expect(readImageSurfaceStats().lastPassThumbServed).toBe(4);
      expect(scene.srcSetCount()).toBe(srcSetBefore);
      expect(imageCacheInventoryForTests().ready).toBe(2);
    } finally {
      setImageCacheBudgetForTests(null);
      scene.restore();
      restoreFetch();
      if (originalCreate === undefined) {
        delete (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
      } else {
        (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = originalCreate;
      }
    }
  });

  it('a covering surface serves a COLD entry without a reload (v52.17)', () => {
    // Zoom-in builds the display-resolution surfaces; a later budget-driven
    // eviction of the full-res elements must be invisible — the next zoomed
    // pass peeks the cached surface instead of demanding the element back.
    const { builds, surfaces } = installSurfaceFactory();
    const scene = installAssetImageScene(2, { naturalWidth: 2048, naturalHeight: 1365 });
    try {
      // Sharp demand: the first (cold) pass starts the loads; the pass after
      // they land takes the READY branch and builds both surfaces.
      scene.paint(2.0, true);
      scene.paint(2.0, true);
      expect(builds).toHaveLength(2);
      const loaded = scene.srcSetCount();
      expect(loaded).toBe(2);
      // Shrink the budget to zero: both full-res elements evict immediately.
      setImageCacheBudgetForTests(1);
      expect(imageCacheInventoryForTests().ready).toBe(0);
      // The same zoomed pass now runs COLD — the surfaces still cover, so
      // no reload happens and the blits come from the cached surfaces.
      scene.paint(2.0, true);
      expect(scene.srcSetCount()).toBe(loaded);
      const draws = scene.drawImages;
      const lastTwo = draws.slice(-2);
      expect(lastTwo).toHaveLength(2);
      expect(lastTwo[0]![0]).toBe(surfaces[0]);
      expect(lastTwo[1]![0]).toBe(surfaces[1]);
      expect(imageCacheInventoryForTests().ready).toBe(0);
    } finally {
      setImageCacheBudgetForTests(null);
      scene.restore();
    }
  });

  it('path geometry builds once and repaints reuse the cached Path2D (v52.11)', () => {
    // Heavy vector documents re-issued every contour's segments into the
    // context on EVERY frame (fresh segment objects + hundreds of bezier
    // calls per node) — the 106-173 ms paints behind the node-heavy load
    // screenshots. With Path2D available the geometry is built once per
    // contours array and every repaint fills/strokes that same object; an
    // edit replaces the array, which replaces the cached path.
    const origin = (globalThis as { Path2D?: unknown }).Path2D;
    const instances: Array<{ ops: string[] }> = [];
    class RecordedPath2D {
      readonly ops: string[] = [];
      constructor() {
        instances.push(this);
      }
      moveTo(x: number, y: number): void {
        this.ops.push(`moveTo(${x},${y})`);
      }
      lineTo(x: number, y: number): void {
        this.ops.push(`lineTo(${x},${y})`);
      }
      bezierCurveTo(...args: number[]): void {
        this.ops.push(`bezier(${args.join(',')})`);
      }
      closePath(): void {
        this.ops.push('close');
      }
      rect(): void {
        this.ops.push('rect');
      }
      arcTo(): void {
        this.ops.push('arcTo');
      }
      ellipse(): void {
        this.ops.push('ellipse');
      }
    }
    (globalThis as { Path2D?: unknown }).Path2D = RecordedPath2D;
    const calls: string[] = [];
    const fillArgs: unknown[] = [];
    const strokeArgs: unknown[] = [];
    const ctx = {
      globalAlpha: 1,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineJoin: 'miter',
      lineCap: 'butt',
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      setTransform: () => {},
      transform: () => {},
      save: () => calls.push('save'),
      restore: () => calls.push('restore'),
      clearRect: () => {},
      fillRect: () => {},
      beginPath: () => calls.push('beginPath'),
      moveTo: () => {},
      lineTo: () => {},
      bezierCurveTo: () => {},
      arcTo: () => {},
      arc: () => {},
      ellipse: () => {},
      rect: () => {},
      clip: () => {},
      closePath: () => {},
      fill: (path?: unknown) => {
        calls.push('fill');
        fillArgs.push(path);
      },
      stroke: (path?: unknown) => {
        calls.push('stroke');
        strokeArgs.push(path);
      },
    } as unknown as CanvasRenderingContext2D;
    const contours = [{ points: [{ x: 0, y: 0 }, { x: 50, y: 25 }, { x: 100, y: 100 }], closed: true }];
    const nodes = {
      root: {
        ...createFrame({ id: 'root', size: { width: 400, height: 400 }, clipsContent: false }),
        children: ['p1'],
      },
      p1: {
        ...createPath({
          id: 'p1',
          position: { x: 10, y: 10 },
          size: { width: 100, height: 100 },
          contours,
          fills: [{ type: 'solid' as const, color: '#333333', opacity: 1 }],
          strokes: [{ color: '#111111', width: 2, align: 'center' as const }],
        }),
        parent: 'root',
      },
    } as unknown as NodeMap;
    const paint = (): void => {
      renderDocument(ctx, nodes, 'root', {
        camera: createCamera(),
        viewport: { width: 800, height: 600 },
        pixelRatio: 1,
        background: '#000',
        showGrid: false,
      });
    };
    try {
      paint();
      // Exactly one Path2D was built, from the contour geometry, and both
      // the fill and the stroke went through it.
      expect(instances).toHaveLength(1);
      expect(instances[0]!.ops[0]).toBe('moveTo(0,0)');
      expect(instances[0]!.ops).toContain('close');
      expect(fillArgs[0]).toBe(instances[0]);
      expect(strokeArgs[0]).toBe(instances[0]);
      // Second paint: same contours → same cached path, painted again.
      paint();
      expect(instances).toHaveLength(1);
      expect(fillArgs[1]).toBe(instances[0]);
      expect(strokeArgs[1]).toBe(instances[0]);
      // An edit replaces the contours array → a fresh Path2D for it.
      (nodes.p1 as { contours: unknown }).contours = [
        { points: [{ x: 0, y: 0 }, { x: 80, y: 80 }], closed: true },
      ];
      paint();
      expect(instances).toHaveLength(2);
      expect(fillArgs[2]).toBe(instances[1]);
    } finally {
      if (origin === undefined) {
        delete (globalThis as { Path2D?: unknown }).Path2D;
      } else {
        (globalThis as { Path2D?: unknown }).Path2D = origin;
      }
    }
  });

  it('readLastRenderDurationMs reports the last pass and resets with the cache (v52.9)', () => {
    // The Perf HUD's "paint ms" metric needs a number that always tracks the
    // most recent renderDocument call — never NaN, never negative, and a
    // cache clear zeroes it so a stale reading can't leak across documents.
    const scene = installImageScene(1);
    try {
      expect(Number.isFinite(readLastRenderDurationMs())).toBe(true);
      expect(readLastRenderDurationMs()).toBeGreaterThanOrEqual(0);
      scene.paint(0.4, true);
      expect(readLastRenderDurationMs()).toBeGreaterThanOrEqual(0);
      clearImageCache();
      expect(readLastRenderDurationMs()).toBe(0);
    } finally {
      scene.restore();
    }
  });

  it('exports never use the thumb tier — full-res or surface only (v52.8)', async () => {
    // The thumb and the load placeholder are progressive-screen concessions.
    // An export paint (progressiveImageSurfaces omitted) must keep the v52.6
    // contract: a real surface, or the sharp full-res bitmap. A deep-zoomed
    // export must never bake 256px pixels into shipped pixels.
    const thumb = { width: 256, height: 170, close: () => {} };
    const originalCreate = (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
    (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = () =>
      Promise.resolve(thumb);
    const scene = installImageScene(1, { naturalWidth: 2048, naturalHeight: 1365 });
    try {
      scene.paint(0.1, false);
      // Even with the thumb ready, a non-progressive paint composites the
      // full-res bitmap (the export surface path runs uncapped builds; with
      // no surface factory installed the direct draw stands).
      expect(scene.drawImages[0]![0]).not.toBe(thumb);
      expect(readImageSurfaceStats().lastPassThumbServed).toBe(0);
      await new Promise((resolve) => setTimeout(resolve, 0));
      scene.paint(0.1, false);
      expect(scene.drawImages[1]![0]).not.toBe(thumb);
      expect(readImageSurfaceStats().lastPassThumbServed).toBe(0);
    } finally {
      scene.restore();
      if (originalCreate === undefined) {
        delete (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
      } else {
        (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = originalCreate;
      }
    }
  });

  it('small sources and missing createImageBitmap skip the thumb path (v52.7)', async () => {
    const createdThumbs: number[] = [];
    const originalCreate = (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
    (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = (
      _image: unknown,
      options: { resizeWidth: number },
    ) => {
      createdThumbs.push(options.resizeWidth);
      return Promise.reject(new Error('no decode budget'));
    };
    const scene = installImageScene(1); // default natural 400×200 — small source
    try {
      scene.paint(0.1, true);
      // A ≤512px source has no meaningful mip debt: no thumb requested, and a
      // rejected decode must never surface as an unhandled rejection.
      expect(createdThumbs).toHaveLength(0);
      await new Promise((resolve) => setTimeout(resolve, 0));
      scene.paint(0.1, true);
      expect(scene.drawImages[1]![0]).toBeInstanceOf(Object); // still the Image
      expect(createdThumbs).toHaveLength(0);
    } finally {
      scene.restore();
      if (originalCreate === undefined) {
        delete (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
      } else {
        (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = originalCreate;
      }
    }
  });
});

describe('long text paint performance', () => {
  /** Root frame plus one 100-line auto-height text (identity world transform). */
  function tallTextScene(text: string): NodeMap {
    const root = {
      ...createFrame({ id: 'root', size: { width: 800, height: 3000 } }),
      children: ['t'],
    };
    const t = {
      ...createText({
        id: 't',
        position: { x: 0, y: 0 },
        size: { width: 100, height: 2800 },
        text,
        fontSize: 20,
        lineHeight: 1.4,
        autoSize: 'auto-height',
      }),
      parent: 'root',
    };
    return { root, t };
  }

  const LINE_H = 20 * 1.4;
  const hundredLines = Array.from({ length: 100 }, (_, index) => `line${index}`).join('\n');

  function countingContext(): {
    ctx: CanvasRenderingContext2D;
    measures: () => number;
    fills: () => Array<readonly [string, number, number]>;
  } {
    const { ctx } = createStubContext();
    let measured = 0;
    const fills: Array<readonly [string, number, number]> = [];
    const full = ctx as unknown as Record<string, unknown>;
    full['measureText'] = (value: string) => {
      measured += 1;
      return { width: value.length * 10 };
    };
    full['fillText'] = (text: string, x: number, y: number) => {
      fills.push([text, x, y]);
    };
    return {
      ctx,
      measures: () => measured,
      fills: () => fills,
    };
  }

  it('reuses wrapped lines across frames so repainting never re-measures', () => {
    const { ctx, measures } = countingContext();
    const commands = () =>
      buildDrawList(tallTextScene(hundredLines), 'root', {
        camera: createCamera(),
        viewport: { width: 800, height: 600 },
      });
    paintDrawList(ctx, commands(), {});
    expect(measures()).toBeGreaterThan(0);

    // Identical repaint (same scroll/zoom, same content): the wrap cache
    // answers the whole layout, so the rasterizer does zero measure work.
    const before = measures();
    paintDrawList(ctx, commands(), {});
    expect(measures()).toBe(before);

    // An edit (new text) invalidates the entry and measures again.
    const edited = tallTextScene(`${hundredLines}\nline100`);
    paintDrawList(
      ctx,
      buildDrawList(edited, 'root', {
        camera: createCamera(),
        viewport: { width: 800, height: 600 },
      }),
      {},
    );
    expect(measures()).toBeGreaterThan(before);
  });

  it('paints only the visible band of a very long text when a viewport is given', () => {
    const { ctx, fills } = countingContext();
    // Show roughly lines 90..99 (local y 2520..2800).
    paintDrawList(
      ctx,
      buildDrawList(tallTextScene(hundredLines), 'root', {
        camera: createCamera(),
        viewport: { width: 800, height: 600 },
      }),
      {
        visibleWorld: { x: -50, y: 90 * LINE_H, width: 300, height: 9.5 * LINE_H },
      },
    );
    const painted = fills();
    expect(painted.length).toBeGreaterThan(5);
    expect(painted.length).toBeLessThan(20);
    // The top of the document is nowhere in the batch…
    expect(painted.some(([text]) => text === 'line0')).toBe(false);
    // …while the band itself is fully present.
    expect(painted.some(([text]) => text === 'line95')).toBe(true);
    for (const [, , y] of painted) {
      expect(y).toBeGreaterThanOrEqual((90 - 3) * LINE_H - 1e-9);
      expect(y).toBeLessThanOrEqual(99.5 * LINE_H + 3 * LINE_H + 1e-9);
    }
  });

  it('paints every line when no viewport is given (export path stays whole)', () => {
    const { ctx, fills } = countingContext();
    paintDrawList(
      ctx,
      buildDrawList(tallTextScene(hundredLines), 'root', {
        camera: createCamera(),
        viewport: { width: 800, height: 600 },
      }),
      {},
    );
    expect(fills().length).toBe(100);
  });

  it('renderDocument feeds the world viewport so the live canvas culls too', () => {
    const { ctx, fills } = countingContext();
    renderDocument(ctx, tallTextScene(hundredLines), 'root', {
      // Camera parked on lines ~90..99 at zoom 1.
      camera: createCamera({ x: -50, y: 90 * LINE_H, zoom: 1 }),
      viewport: { width: 300, height: 9.5 * LINE_H },
      pixelRatio: 1,
      background: '#000',
      showGrid: false,
    });
    const painted = fills();
    expect(painted.length).toBeLessThan(20);
    expect(painted.some(([text]) => text === 'line0')).toBe(false);
    expect(painted.some(([text]) => text === 'line95')).toBe(true);
  });
});

describe('line end caps', () => {
  it('maps Round/Butt/Projecting to round/butt/square and defaults to butt', () => {
    const expectations: Array<['butt' | 'round' | 'projecting' | undefined, string]> = [
      [undefined, 'butt'],
      ['butt', 'butt'],
      ['round', 'round'],
      ['projecting', 'square'],
    ];
    for (const [cap, canvasCap] of expectations) {
      const { ctx, caps } = createStubContext();
      paintDrawList(ctx, [
        {
          kind: 'line',
          nodeId: 'cap-line',
          matrix: IDENTITY,
          opacity: 1,
          start: { x: 0, y: 1 },
          end: { x: 100, y: 1 },
          strokeWidth: 2,
          color: '#000000',
          ...(cap === undefined ? {} : { capStyle: cap }),
        },
      ]);
      expect(caps).toEqual([canvasCap]);
    }
  });
});

describe('v52.14 drag backdrop render options', () => {
  /** root → artboard → box, the minimal drag scene. */
  const buildScene = (): NodeMap => {
    const root = {
      ...createFrame({ id: 'root', size: { width: 800, height: 600 }, clipsContent: false }),
      children: ['board'],
    };
    const board = {
      ...createFrame({
        id: 'board',
        position: { x: 0, y: 0 },
        size: { width: 200, height: 200 },
        fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
        isArtboard: true,
      }),
      parent: 'root',
      children: ['box'],
    };
    const box = { ...createRect({ id: 'box' }), parent: 'board' };
    return { root, board, box } as unknown as NodeMap;
  };

  const baseOptions = {
    camera: createCamera({ x: -20, y: -20, zoom: 1 }),
    viewport: { width: 400, height: 300 },
    pixelRatio: 1,
    background: '#0B0E14',
  };

  it('skipBackground skips the clear, the background fill and the grid', () => {
    const nodes = buildScene();
    const { ctx, calls } = createStubContext();
    renderDocument(ctx, nodes, 'root', {
      ...baseOptions,
      gridColor: 'rgba(255,255,255,0.1)',
      showGrid: true,
      skipBackground: true,
    });
    expect(calls).not.toContain('clearRect');
    expect(calls).not.toContain('fillRect');
  });

  it('a normal pass still clears and fills (the flags are opt-in)', () => {
    const nodes = buildScene();
    const { ctx, calls } = createStubContext();
    renderDocument(ctx, nodes, 'root', baseOptions);
    expect(calls).toContain('clearRect');
    expect(calls).toContain('fillRect');
  });

  it('skipArtboardOutlines skips the per-artboard outline strokes', () => {
    const nodes = buildScene();
    const withOutlines = createStubContext();
    renderDocument(withOutlines.ctx, nodes, 'root', {
      ...baseOptions,
      artboards: ['board'],
      artboardOutlineColor: '#00000022',
    });
    const without = createStubContext();
    renderDocument(without.ctx, nodes, 'root', {
      ...baseOptions,
      artboards: ['board'],
      artboardOutlineColor: '#00000022',
      skipArtboardOutlines: true,
    });
    const strokesWith = withOutlines.calls.filter((call) => call === 'stroke').length;
    const strokesWithout = without.calls.filter((call) => call === 'stroke').length;
    expect(strokesWithout).toBeLessThan(strokesWith);
  });
});

describe('overview artboard composites (v52.16)', () => {
  interface CompositeScene {
    readonly nodes: NodeMap;
    readonly rootId: string;
  }

  /**
   * A miniature of the real project's shape: two top-level artboards with
   * content plus one pasteboard rect BETWEEN them — the z-order interleave
   * the per-child paint must preserve.
   */
  function buildOverviewScene(): CompositeScene {
    const root = {
      ...createFrame({ id: 'root', size: { width: 5000, height: 3000 }, clipsContent: false }),
      children: ['boardA', 'stray', 'boardB'],
    };
    const boardA = {
      ...createFrame({
        id: 'boardA',
        size: { width: 1920, height: 1080 },
        isArtboard: true,
        position: { x: 0, y: 0 },
        clipsContent: false,
        fills: [{ type: 'solid', color: '#ffffff', opacity: 1 }],
      }),
      parent: 'root',
      children: ['aRect'],
    };
    const aRect = {
      ...createRect({
        id: 'aRect',
        position: { x: 100, y: 100 },
        size: { width: 400, height: 300 },
      }),
      parent: 'boardA',
    };
    const boardB = {
      ...createFrame({
        id: 'boardB',
        size: { width: 1920, height: 1080 },
        isArtboard: true,
        position: { x: 2200, y: 0 },
        clipsContent: false,
        fills: [{ type: 'solid', color: '#ffffff', opacity: 1 }],
      }),
      parent: 'root',
      children: ['bRect'],
    };
    const bRect = {
      ...createRect({
        id: 'bRect',
        position: { x: 100, y: 100 },
        size: { width: 400, height: 300 },
      }),
      parent: 'boardB',
    };
    const stray = {
      ...createRect({
        id: 'stray',
        position: { x: 2050, y: 1400 },
        size: { width: 300, height: 200 },
      }),
      parent: 'root',
    };
    return { nodes: { root, boardA, aRect, boardB, bRect, stray } as NodeMap, rootId: 'root' };
  }

  /** Offscreen composite canvases created through the test factory. */
  const compositeCanvases: Array<{ canvas: unknown; bakeCalls: string[] }> = [];

  function installCompositeFactory(): void {
    setScaledImageSurfaceFactoryForTests((width, height) => {
      const recorder = createStubContext();
      const canvas = {
        width,
        height,
        getContext: () => recorder.ctx,
      };
      compositeCanvases.push({ canvas, bakeCalls: recorder.calls });
      return canvas as unknown as HTMLCanvasElement;
    });
  }

  const overviewOptions = {
    camera: createCamera({ x: -120, y: -120, zoom: 0.05 }),
    viewport: { width: 1200, height: 800 },
    pixelRatio: 1,
    background: '#0B0E14',
    showGrid: false,
    artboards: ['boardA', 'boardB'],
    progressiveImageSurfaces: true,
  };

  beforeEach(() => {
    clearImageCache();
    compositeCanvases.length = 0;
    // These tests assert cache identity and z-order, not whether this
    // workstation's wall clock happens to spend more than the production
    // 6 ms composite budget on a stub bake.
    setArtboardCompositeTimeBudgetForTests(1000);
    setScaledImageSurfaceFactoryForTests(null);
    installCompositeFactory();
  });

  afterEach(() => {
    setArtboardCompositeTimeBudgetForTests(null);
    setScaledImageSurfaceFactoryForTests(null);
    expireImageResampleGestureForTests();
  });

  it('bakes each artboard once and blits per frame; camera motion never rebakes', () => {
    const scene = buildOverviewScene();
    const first = createStubContext();
    renderDocument(first.ctx, scene.nodes, scene.rootId, overviewOptions);
    // Both artboards baked (budget 2/pass), both blitted on the main context.
    expect(artboardCompositeStatsForTests().builds).toBe(2);
    expect(artboardCompositeStatsForTests().entries).toBe(2);
    expect(first.drawImages).toHaveLength(2);
    expect(first.drawImages[0]![4]).toBeGreaterThan(0); // blit w/h form

    // A second paint with the SAME camera reuses — zero new bakes.
    const second = createStubContext();
    renderDocument(second.ctx, scene.nodes, scene.rootId, overviewOptions);
    expect(artboardCompositeStatsForTests().builds).toBe(2);
    expect(second.drawImages).toHaveLength(2);

    // A pan (same zoom) STILL reuses: composites are camera-invariant.
    const moved = createStubContext();
    renderDocument(moved.ctx, scene.nodes, scene.rootId, {
      ...overviewOptions,
      camera: createCamera({ x: -400, y: -300, zoom: 0.05 }),
    });
    expect(artboardCompositeStatsForTests().builds).toBe(2);
    expect(moved.drawImages).toHaveLength(2);

    // A zoom that crosses a ladder rung legitimately rebakes (sized-up
    // composite), inside the same per-pass budget contract as image surfaces.
    const deeper = createStubContext();
    renderDocument(deeper.ctx, scene.nodes, scene.rootId, {
      ...overviewOptions,
      camera: createCamera({ x: -400, y: -300, zoom: 0.12 }),
    });
    expect(artboardCompositeStatsForTests().builds).toBe(4);
    expect(deeper.drawImages).toHaveLength(2);
  });

  it('keeps z-order: composite blit, pasteboard fill, composite blit', () => {
    const scene = buildOverviewScene();
    const { ctx, calls } = createStubContext();
    renderDocument(ctx, scene.nodes, scene.rootId, overviewOptions);
    const firstBlit = calls.indexOf('drawImage');
    const strayFill = calls.indexOf('fill');
    const secondBlit = calls.indexOf('drawImage', firstBlit + 1);
    expect(firstBlit).toBeGreaterThanOrEqual(0);
    expect(strayFill).toBeGreaterThan(firstBlit);
    expect(secondBlit).toBeGreaterThan(strayFill);
  });

  it('rebakes only when the artboard subtree actually changes', () => {
    const scene = buildOverviewScene();
    const first = createStubContext();
    renderDocument(first.ctx, scene.nodes, scene.rootId, overviewOptions);
    expect(artboardCompositeStatsForTests().builds).toBe(2);

    // An edit INSIDE boardB replaces its children array identity — only
    // boardB rebakes; boardA's composite stays valid.
    const edited: NodeMap = {
      ...scene.nodes,
      boardB: { ...scene.nodes.boardB!, children: ['bRect', 'bRect2'] },
      bRect2: {
        ...createRect({
          id: 'bRect2',
          position: { x: 600, y: 600 },
          size: { width: 200, height: 150 },
        }),
        parent: 'boardB',
      },
    };
    const second = createStubContext();
    renderDocument(second.ctx, edited, scene.rootId, overviewOptions);
    expect(artboardCompositeStatsForTests().builds).toBe(3);
    expect(second.drawImages).toHaveLength(2);

    // A contentEpoch bump (asset landed / variables changed) rebakes both.
    const third = createStubContext();
    renderDocument(third.ctx, scene.nodes, scene.rootId, {
      ...overviewOptions,
      contentEpoch: 7,
    });
    expect(artboardCompositeStatsForTests().builds).toBe(5);
  });

  it('a live gesture bakes nothing; a stale composite stretches instead', () => {
    const scene = buildOverviewScene();
    // Prime the cache first.
    const priming = createStubContext();
    renderDocument(priming.ctx, scene.nodes, scene.rootId, overviewOptions);
    expect(artboardCompositeStatsForTests().builds).toBe(2);

    // A gesture with a content change (epoch bump = asset landed): no bake,
    // the stale composites blit soft and the refill signal stays raised.
    markImageResampleGesture(60_000);
    const during = createStubContext();
    renderDocument(during.ctx, scene.nodes, scene.rootId, {
      ...overviewOptions,
      contentEpoch: 9,
    });
    expect(artboardCompositeStatsForTests().builds).toBe(2);
    expect(artboardCompositeStatsForTests().staleServed).toBe(2);
    expect(during.drawImages).toHaveLength(2);
    expect(imageSurfaceRefillPending()).toBe(true);

    // With no cached composite at all, a gesture paints the ordinary
    // per-child path (correct pixels, full cost) and still reports the
    // pending refill so the settle materializes composites. NOTE: the cache
    // clear also expires the gesture window (existing test-hook contract),
    // so the gesture is re-marked after it.
    clearImageCache();
    markImageResampleGesture(60_000);
    const cold = createStubContext();
    renderDocument(cold.ctx, scene.nodes, scene.rootId, overviewOptions);
    expect(artboardCompositeStatsForTests().builds).toBe(0);
    expect(artboardCompositeStatsForTests().entries).toBe(0);
    expect(cold.drawImages).toHaveLength(0);
    expect(cold.calls).toContain('fill'); // the scene painted normally
    expect(imageSurfaceRefillPending()).toBe(true);
  });

  it('never engages above the overview zoom, with exclude, or for exports', () => {
    const scene = buildOverviewScene();
    // Zoom 0.5 — above ARTBOARD_COMPOSITE_MAX_ZOOM: plain painting.
    const zoomed = createStubContext();
    renderDocument(zoomed.ctx, scene.nodes, scene.rootId, {
      ...overviewOptions,
      camera: createCamera({ x: -120, y: -120, zoom: 0.5 }),
    });
    expect(artboardCompositeStatsForTests().builds).toBe(0);
    expect(zoomed.calls).toContain('fill');

    // An exclude-carrying pass (drag backdrop / inline editing): off.
    const excluded = createStubContext();
    renderDocument(excluded.ctx, scene.nodes, scene.rootId, {
      ...overviewOptions,
      exclude: ['aRect'],
    });
    expect(artboardCompositeStatsForTests().builds).toBe(0);

    // Non-progressive (export/thumbnail contract): off.
    const exported = createStubContext();
    renderDocument(exported.ctx, scene.nodes, scene.rootId, {
      ...overviewOptions,
      progressiveImageSurfaces: false,
    });
    expect(artboardCompositeStatsForTests().builds).toBe(0);
    expect(exported.calls).toContain('fill');
  });

  it('bakes progressively within the per-pass budget when many artboards appear', () => {
    // Six artboards, budget 2 per pass: passes 1-3 materialize all of them,
    // and the pass that cannot bake yet paints the ordinary subtree.
    const root = {
      ...createFrame({ id: 'root', size: { width: 20000, height: 3000 }, clipsContent: false }),
      children: [] as string[],
    };
    const nodes: Record<string, ReturnType<typeof createFrame> | ReturnType<typeof createRect>> = {
      root,
    };
    const boardIds: string[] = [];
    for (let index = 0; index < 6; index += 1) {
      const boardId = `board${index}`;
      root.children.push(boardId);
      boardIds.push(boardId);
      nodes[boardId] = {
        ...createFrame({
          id: boardId,
          size: { width: 1200, height: 800 },
          isArtboard: true,
          position: { x: index * 1400, y: 0 },
          clipsContent: false,
          fills: [{ type: 'solid', color: '#ffffff', opacity: 1 }],
        }),
        parent: 'root',
        children: [],
      };
    }
    const pass = (): { draws: number; fills: number } => {
      const stub = createStubContext();
      renderDocument(stub.ctx, nodes as NodeMap, 'root', {
        ...overviewOptions,
        artboards: boardIds,
      });
      return {
        draws: stub.drawImages.length,
        fills: stub.calls.filter((call) => call === 'fill').length,
      };
    };
    expect(pass()).toEqual({ draws: 2, fills: 4 }); // 2 baked blits + 4 painted boards
    expect(artboardCompositeStatsForTests().builds).toBe(2);
    expect(pass()).toEqual({ draws: 4, fills: 2 });
    expect(artboardCompositeStatsForTests().builds).toBe(4);
    expect(pass()).toEqual({ draws: 6, fills: 0 });
    expect(artboardCompositeStatsForTests().builds).toBe(6);
  });
});

describe('failed full-res image loads retry (v52.20)', () => {
  interface StubSpec {
    readonly failFirst: boolean;
    readonly failAll: boolean;
  }
  /** Fails the first (or every) load, succeeds otherwise; counts constructions. */
  function installImageStub(spec: StubSpec): { constructed: () => number; restore: () => void } {
    let constructions = 0;
    const originalImage = (globalThis as unknown as { Image?: unknown }).Image;
    class FlakyImage {
      naturalWidth = 400;
      naturalHeight = 200;
      width = 400;
      height = 200;
      decoding = 'async';
      onload: () => void = () => {};
      onerror: () => void = () => {};
      set src(_value: string) {
        constructions += 1;
        const shouldFail = spec.failAll || (spec.failFirst && constructions === 1);
        if (shouldFail) this.onerror();
        else this.onload();
      }
    }
    (globalThis as unknown as { Image: unknown }).Image = FlakyImage;
    return {
      constructed: () => constructions,
      restore: () => {
        (globalThis as unknown as { Image?: unknown }).Image = originalImage;
      },
    };
  }

  const assetBackedPhoto = (): { root: unknown; photo: unknown } => {
    const root = {
      ...createFrame({ id: 'root', size: { width: 800, height: 600 }, clipsContent: false }),
      children: ['photo'],
    };
    const withLegacyShape = createImage({
      id: 'photo',
      src: '',
      assetId: 'sha256:photo',
      assetMetadata: { mime: 'image/png', byteLength: 4, width: 400, height: 200 },
      position: { x: 20, y: 20 },
      size: { width: 240, height: 160 },
    });
    const { src: _legacySource, ...assetBacked } = withLegacyShape;
    return { root, photo: { ...assetBacked, parent: 'root' } };
  };

  const render = (): { drawImages: unknown[][]; placeholders: number } => {
    const { root, photo } = assetBackedPhoto();
    const stub = createStubContext();
    renderDocument(stub.ctx, { root, photo } as NodeMap, 'root', {
      camera: createCamera(),
      viewport: { width: 800, height: 600 },
      pixelRatio: 1,
      background: '#000',
      showGrid: false,
      progressiveImageSurfaces: true,
      resolveImageSource: (assetId) => `blob:${assetId}`,
    });
    return { drawImages: stub.drawImages, placeholders: readImageSurfaceStats().lastPassImagePlaceholders };
  };

  it('retries a failed load after the cooldown and the image renders', () => {
    clearImageCache();
    setImageLoadRetryCooldownForTests(0);
    const stub = installImageStub({ failFirst: true, failAll: false });
    try {
      // First pass: the load fails, the image paints its placeholder.
      const failed = render();
      expect(failed.drawImages).toHaveLength(0);
      expect(failed.placeholders).toBe(1);
      expect(stub.constructed()).toBe(1);
      // Cooldown elapsed (override 0): the next pass restarts the load; the
      // stub resolves synchronously mid-pass, so THIS pass still paints the
      // placeholder — exactly how a real async decode lands mid-frame.
      const healed = render();
      expect(stub.constructed()).toBe(2);
      expect(healed.drawImages).toHaveLength(0);
      expect(healed.placeholders).toBe(1);
      // The follow-up pass (in the app: the load's listener repaint) draws.
      const settled = render();
      expect(settled.drawImages).toHaveLength(1);
      expect(settled.placeholders).toBe(0);
    } finally {
      setImageLoadRetryCooldownForTests(null);
      clearImageCache();
      stub.restore();
    }
  });

  it('stops retrying after the bounded failure limit', () => {
    clearImageCache();
    setImageLoadRetryCooldownForTests(0);
    const stub = installImageStub({ failFirst: false, failAll: true });
    try {
      // First load + 7 retries all fail → the limit (8) is reached.
      for (let attempt = 0; attempt < 8; attempt += 1) render();
      expect(stub.constructed()).toBe(8);
      // The 9th pass paints the placeholder WITHOUT starting a new load.
      const exhausted = render();
      expect(stub.constructed()).toBe(8);
      expect(exhausted.drawImages).toHaveLength(0);
      expect(exhausted.placeholders).toBe(1);
    } finally {
      setImageLoadRetryCooldownForTests(null);
      clearImageCache();
      stub.restore();
    }
  });

  it('keeps a failed entry parked inside the cooldown window', () => {
    clearImageCache();
    setImageLoadRetryCooldownForTests(60_000);
    const stub = installImageStub({ failFirst: true, failAll: false });
    try {
      render();
      expect(stub.constructed()).toBe(1);
      // Cooldown far in the future: no retry churn, placeholder again.
      const parked = render();
      expect(stub.constructed()).toBe(1);
      expect(parked.drawImages).toHaveLength(0);
      expect(parked.placeholders).toBe(1);
    } finally {
      setImageLoadRetryCooldownForTests(null);
      clearImageCache();
      stub.restore();
    }
  });
});

describe('export preloading and overview placeholder guards', () => {
  const createStubCtx = () => {
    const drawImages: unknown[][] = [];
    const ctx = {
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      quadraticCurveTo: () => {},
      arc: () => {},
      rect: () => {},
      clip: () => {},
      fill: () => {},
      stroke: () => {},
      fillRect: () => {},
      clearRect: () => {},
      setTransform: () => {},
      transform: () => {},
      translate: () => {},
      scale: () => {},
      setLineDash: () => {},
      drawImage: (...args: unknown[]) => {
        drawImages.push(args);
      },
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      imageSmoothingEnabled: true,
    } as unknown as CanvasRenderingContext2D;
    return { ctx, drawImages };
  };

  it('ensureImageSourcesReady loads cold images even while a camera gesture is active', async () => {
    clearImageCache();
    const originalImage = (globalThis as unknown as { Image?: unknown }).Image;
    const instances: Array<{
      src: string;
      naturalWidth: number;
      naturalHeight: number;
      onload: (() => void) | null;
      onerror: (() => void) | null;
    }> = [];
    class DeferredImage {
      src = '';
      naturalWidth = 600;
      naturalHeight = 400;
      width = 600;
      height = 400;
      decoding = 'async';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        instances.push(this);
      }
    }
    (globalThis as unknown as { Image: unknown }).Image = DeferredImage;
    try {
      markImageResampleGesture(5_000);
      const pending = ensureImageSourcesReady(['blob:exp-1', 'blob:exp-2', 'blob:exp-3'], 2_000);
      expect(instances).toHaveLength(3);
      for (const img of instances) img.onload?.();
      const result = await pending;
      expect(result).toEqual({ ready: 3, failed: 0, timedOut: 0 });
      expect(imageCacheInventoryForTests().ready).toBe(3);
    } finally {
      expireImageResampleGestureForTests();
      clearImageCache();
      if (originalImage === undefined) {
        delete (globalThis as unknown as { Image?: unknown }).Image;
      } else {
        (globalThis as unknown as { Image: unknown }).Image = originalImage;
      }
    }
  });

  it('does not cache placeholder-filled artboard composites while images are decoding', () => {
    clearImageCache();
    setArtboardCompositeTimeBudgetForTests(1000);
    setScaledImageSurfaceFactoryForTests((width, height) => {
      const { ctx } = createStubCtx();
      return {
        width,
        height,
        getContext: () => ctx,
      } as unknown as HTMLCanvasElement;
    });
    const originalImage = (globalThis as unknown as { Image?: unknown }).Image;
    const instances: Array<{
      src: string;
      naturalWidth: number;
      naturalHeight: number;
      width: number;
      height: number;
      onload: (() => void) | null;
      onerror: (() => void) | null;
    }> = [];
    class DeferredImage {
      src = '';
      naturalWidth = 400;
      naturalHeight = 300;
      width = 400;
      height = 300;
      decoding = 'async';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        instances.push(this);
      }
    }
    (globalThis as unknown as { Image: unknown }).Image = DeferredImage;
    try {
      const board = {
        ...createFrame({
          id: 'boardA',
          position: { x: 0, y: 0 },
          size: { width: 1000, height: 1000 },
          isArtboard: true,
          children: ['imgA'],
        }),
        parent: 'root' as const,
      };
      const img = {
        ...createImage({
          id: 'imgA',
          src: '',
          position: { x: 100, y: 100 },
          size: { width: 800, height: 600 },
        }),
        parent: 'boardA' as const,
        assetId: 'asset-a',
        assetMetadata: { width: 1600, height: 1200, mime: 'image/png', byteLength: 1024 },
      };
      const root = createFrame({
        id: 'root',
        position: { x: 0, y: 0 },
        size: { width: 4000, height: 4000 },
        children: ['boardA'],
      });
      const nodes: NodeMap = { root, boardA: board, imgA: img };
      const options = {
        camera: createCamera({ x: -100, y: -100, zoom: 0.25 }),
        viewport: { width: 1200, height: 800 },
        pixelRatio: 1,
        background: '#111111',
        showGrid: false,
        artboards: ['boardA'],
        progressiveImageSurfaces: true,
        contentEpoch: 1,
        resolveImageSource: () => 'blob:asset-a',
      };

      // Force a full-res in-flight load while rendering at overview zoom.
      const pendingPreload = ensureImageSourcesReady(['blob:asset-a'], 2_000);
      expect(instances).toHaveLength(1);

      const pass1 = createStubCtx();
      renderDocument(pass1.ctx, nodes, 'root', options);
      // Composite bake painted a placeholder while the load was in flight, so
      // it must NOT have been committed to artboardCompositeCache.
      expect(artboardCompositeStatsForTests().entries).toBe(0);

      // Once the image finishes loading, the very next pass bakes cleanly.
      instances[0]!.onload?.();
      void pendingPreload;
      const pass2 = createStubCtx();
      renderDocument(pass2.ctx, nodes, 'root', options);
      expect(artboardCompositeStatsForTests().entries).toBe(1);
    } finally {
      setArtboardCompositeTimeBudgetForTests(null);
      setScaledImageSurfaceFactoryForTests(null);
      clearImageCache();
      if (originalImage === undefined) {
        delete (globalThis as unknown as { Image?: unknown }).Image;
      } else {
        (globalThis as unknown as { Image: unknown }).Image = originalImage;
      }
    }
  });
});


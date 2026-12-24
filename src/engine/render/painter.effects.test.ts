import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFrame, createRect } from '../scene/factory';
import { resetIdCounter } from '../scene/ids';
import type { Matrix } from '../math/matrix';
import { cameraMatrix, createCamera } from '../viewport/camera';
import { DocumentStore } from '../document/store';
import { buildDrawList, paintDrawList, setBackdropSurfaceFactoryForTests } from './painter';
import { buildExportSvg } from '../export/svg';

interface ShadowPass {
  readonly kind: 'fill' | 'stroke';
  readonly shadowColor: string;
  readonly shadowOffsetX: number;
  readonly shadowOffsetY: number;
  readonly shadowBlur: number;
  readonly filter: string;
}

/**
 * A context stub that snapshots the shadow state in force at every fill and
 * stroke call, so tests can assert which ink pass cast the shadow. The
 * accumulated transform is reported through `getTransform` exactly like a
 * real canvas, letting the device-scale compensation be checked too.
 */
function createShadowRecordingContext(view: Matrix) {
  const passes: ShadowPass[] = [];
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'top',
    lineJoin: 'miter',
    lineCap: 'butt',
    shadowColor: 'rgba(0, 0, 0, 0)',
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    shadowBlur: 0,
    filter: 'none',
    getTransform: () => view,
    setTransform: () => {},
    transform: () => {},
    save: () => {},
    restore: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arcTo: () => {},
    arc: () => {},
    ellipse: () => {},
    rect: () => {},
    clip: () => {},
    translate: () => {},
    clearRect: () => {},
    fillRect: () => {},
    fill: () => {
      passes.push({
        kind: 'fill',
        shadowColor: ctx.shadowColor,
        shadowOffsetX: ctx.shadowOffsetX,
        shadowOffsetY: ctx.shadowOffsetY,
        shadowBlur: ctx.shadowBlur,
        filter: ctx.filter,
      });
    },
    stroke: () => {
      passes.push({
        kind: 'stroke',
        shadowColor: ctx.shadowColor,
        shadowOffsetX: ctx.shadowOffsetX,
        shadowOffsetY: ctx.shadowOffsetY,
        shadowBlur: ctx.shadowBlur,
        filter: ctx.filter,
      });
    },
    fillText: () => {},
    strokeText: () => {},
    measureText: (text: string) => ({ width: text.length * 7 }),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, passes };
}

function shadowedStore() {
  resetIdCounter(0);
  const store = new DocumentStore();
  const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
  store.setEffects(rect.id, {
    dropShadow: { color: '#000000', opacity: 0.4, x: 3, y: 5, blur: 9, visible: true },
  });
  return { store, rect };
}

describe('paintDrawList effects', () => {
  it('casts the shadow on the fill pass only, scaled by the camera zoom', () => {
    const { store } = shadowedStore();
    const camera = createCamera({ x: 0, y: 0, zoom: 2 });
    const view = cameraMatrix(camera);
    const commands = buildDrawList(store.nodes, store.rootId, {
      camera,
      viewport: { width: 800, height: 600 },
      cull: false,
    });
    const { ctx, passes } = createShadowRecordingContext(view);
    paintDrawList(ctx, commands);

    const fills = passes.filter((pass) => pass.kind === 'fill');
    expect(fills.length).toBe(1);
    // Document-unit values × device scale 2 (zoom only — DPR is 1 here).
    expect(fills[0]?.shadowColor).toBe('rgba(0, 0, 0, 0.4)');
    expect(fills[0]?.shadowOffsetX).toBe(6);
    expect(fills[0]?.shadowOffsetY).toBe(10);
    expect(fills[0]?.shadowBlur).toBe(18);
    // No stroke pass exists (no stroke on the node), so nothing else leaks.
    expect(
      passes.some((pass) => pass.kind === 'stroke' && pass.shadowColor !== 'rgba(0, 0, 0, 0)'),
    ).toBe(false);
  });

  it('clears the shadow before the stroke pass of a stroked shape', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    const rect = store.add(
      createRect({ id: 'rect1', strokes: [{ color: '#ff0000', width: 4, align: 'center' }] }),
      store.rootId,
    );
    store.setEffects(rect.id, {
      dropShadow: { color: '#000000', opacity: 0.4, x: 0, y: 0, blur: 4, visible: true },
    });
    const camera = createCamera({ x: 0, y: 0, zoom: 1 });
    const commands = buildDrawList(store.nodes, store.rootId, {
      camera,
      viewport: { width: 800, height: 600 },
      cull: false,
    });
    const { ctx, passes } = createShadowRecordingContext(
      cameraMatrix(camera),
    );
    paintDrawList(ctx, commands);
    const fill = passes.find((pass) => pass.kind === 'fill');
    const stroke = passes.find((pass) => pass.kind === 'stroke');
    expect(fill?.shadowColor).toBe('rgba(0, 0, 0, 0.4)');
    // paintShapeStroke saves/restores around the clip variants, so its stroke
    // call records the restored (cleared) state — never a second shadow.
    expect(stroke?.shadowColor).not.toBe('rgba(0, 0, 0, 0.4)');
  });

  it('applies layer blur through the canvas filter', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    store.setEffects(rect.id, { layerBlur: { radius: 6, visible: true } });
    const camera = createCamera({ x: 0, y: 0, zoom: 1 });
    const commands = buildDrawList(store.nodes, store.rootId, {
      camera,
      viewport: { width: 800, height: 600 },
      cull: false,
    });
    const { ctx, passes } = createShadowRecordingContext(
      cameraMatrix(camera),
    );
    paintDrawList(ctx, commands);
    expect(passes[0]?.filter).toBe('blur(6px)');
  });

  it('touches no shadow state on effect-free nodes', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    store.add(createRect({ id: 'rect1' }), store.rootId);
    const camera = createCamera({ x: 0, y: 0, zoom: 1 });
    const commands = buildDrawList(store.nodes, store.rootId, {
      camera,
      viewport: { width: 800, height: 600 },
      cull: false,
    });
    const { ctx, passes } = createShadowRecordingContext(
      cameraMatrix(camera),
    );
    paintDrawList(ctx, commands);
    expect(passes.length).toBe(1);
    expect(passes[0]?.shadowColor).toBe('rgba(0, 0, 0, 0)');
    expect(passes[0]?.filter).toBe('none');
  });
});

describe('SVG export effects', () => {
  it('emits an feDropShadow filter for a shadowed shape', async () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    const board = store.add(
      createFrame({ id: 'board', isArtboard: true, size: { width: 400, height: 300 } }),
      store.rootId,
    );
    const rect = store.add(createRect({ id: 'rect1' }), board.id);
    store.setEffects(rect.id, {
      dropShadow: { color: '#000000', opacity: 0.4, x: 3, y: 5, blur: 9, visible: true },
    });
    const svg = await buildExportSvg({
      nodes: store.nodes,
      rootId: store.rootId,
      bounds: { x: -20, y: -20, width: 440, height: 340 },
      scale: 1,
      artboards: [board.id],
    });
    expect(svg).toContain('feDropShadow');
    expect(svg).toContain('dx="3"');
    expect(svg).toContain('dy="5"');
    expect(svg).toContain('stdDeviation="4.5"');
    expect(svg).toContain('flood-color="rgba(0, 0, 0, 0.4)"');
    // The artboard clip takes id 1, so the shadow filter is fx-2.
    expect(svg).toContain('filter="url(#fx-2)"');
  });

  it('emits an feGaussianBlur for layer blur but no filter for clean nodes', async () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    const board = store.add(
      createFrame({ id: 'board', isArtboard: true, size: { width: 600, height: 300 } }),
      store.rootId,
    );
    const blurred = store.add(createRect({ id: 'blurred' }), board.id);
    store.setEffects(blurred.id, { layerBlur: { radius: 8, visible: true } });
    store.add(createRect({ id: 'plain', position: { x: 300, y: 0 } }), board.id);
    const svg = await buildExportSvg({
      nodes: store.nodes,
      rootId: store.rootId,
      bounds: { x: -20, y: -20, width: 640, height: 340 },
      scale: 1,
      artboards: [board.id],
    });
    expect(svg).toContain('feGaussianBlur stdDeviation="4"');
    // Exactly one group carries a filter (the blurred rect).
    expect(svg.match(/filter="url\(#fx-/g)?.length).toBe(1);
  });
});

/* ------------------------------------------------------------------------
 * v39.2 background (frosted-glass) blur. Canvas has no backdrop-filter, so
 * the pass snapshots the already-painted backdrop and draws it back blurred,
 * clipped to the node's shape. The stubs below emulate just enough of
 * Path2D/DOMMatrix and a scratch surface to assert the exact pass sequence.
 * ---------------------------------------------------------------------- */

class FakePath2D {
  readonly ops: string[] = [];
  /** DOMMatrix instances received by addPath, in call order. */
  readonly transforms: unknown[] = [];
  moveTo(): void {}
  lineTo(): void {}
  bezierCurveTo(): void {}
  arcTo(): void {}
  closePath(): void {}
  rect(): void {}
  ellipse(): void {}
  addPath(_path: FakePath2D, _transform?: unknown): void {
    if (_transform !== undefined) this.transforms.push(_transform);
  }
}

class FakeDOMMatrix {
  readonly values: readonly unknown[];
  constructor(values: readonly unknown[]) {
    this.values = values;
  }
}

interface GlassEvent {
  readonly kind: 'capture' | 'setTransform' | 'clip' | 'drawImage' | 'fill' | 'stroke' | 'save' | 'restore';
  readonly filter?: string;
  readonly alpha?: number;
  readonly args?: readonly unknown[];
}

function createGlassRecordingContext(view: Matrix) {
  const events: GlassEvent[] = [];
  const push = (event: GlassEvent): void => {
    events.push(event);
  };
  const mainCanvas = { width: 800, height: 600 };
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'top',
    lineJoin: 'miter',
    lineCap: 'butt',
    shadowColor: 'rgba(0, 0, 0, 0)',
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    shadowBlur: 0,
    filter: 'none',
    canvas: mainCanvas,
    getTransform: () => view,
    setTransform: (...args: unknown[]) => push({ kind: 'setTransform', args }),
    transform: () => {},
    save: () => push({ kind: 'save' }),
    restore: () => push({ kind: 'restore' }),
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arcTo: () => {},
    arc: () => {},
    ellipse: () => {},
    rect: () => {},
    clip: (path?: unknown) => push({ kind: 'clip', args: [path] }),
    translate: () => {},
    clearRect: () => {},
    fillRect: () => {},
    drawImage: (...args: unknown[]) =>
      push({ kind: 'drawImage', filter: ctx.filter, alpha: ctx.globalAlpha, args }),
    fill: () => push({ kind: 'fill', filter: ctx.filter }),
    stroke: () => push({ kind: 'stroke', filter: ctx.filter }),
    fillText: () => {},
    strokeText: () => {},
    measureText: (text: string) => ({ width: text.length * 7 }),
  };
  // The scratch surface's own recorder: the capture draw lands here.
  const scratchCtx = {
    setTransform: () => {},
    clearRect: () => {},
    drawImage: (...args: unknown[]) => push({ kind: 'capture', args }),
  };
  setBackdropSurfaceFactoryForTests(() => ({
    canvas: { width: 2048, height: 2048 } as HTMLCanvasElement,
    ctx: scratchCtx as unknown as CanvasRenderingContext2D,
  }));
  return { ctx: ctx as unknown as CanvasRenderingContext2D, events };
}

afterEach(() => {
  setBackdropSurfaceFactoryForTests(null);
  vi.unstubAllGlobals();
});

function glassStore() {
  resetIdCounter(0);
  const store = new DocumentStore();
  // Backdrop first (lower z), glass second — paint order matters.
  store.add(createRect({ id: 'bg', size: { width: 200, height: 200 } }), store.rootId);
  const glass = store.add(createRect({ id: 'glass' }), store.rootId);
  store.setEffects(glass.id, { backgroundBlur: { radius: 10, visible: true } });
  return store;
}

function drawWithGlass(store: DocumentStore, zoom = 1) {
  const camera = createCamera({ x: 0, y: 0, zoom });
  const view = cameraMatrix(camera);
  const commands = buildDrawList(store.nodes, store.rootId, {
    camera,
    viewport: { width: 800, height: 600 },
    cull: false,
  });
  const { ctx, events } = createGlassRecordingContext(view);
  vi.stubGlobal('Path2D', FakePath2D);
  vi.stubGlobal('DOMMatrix', FakeDOMMatrix);
  paintDrawList(ctx, commands);
  return events;
}

describe('paintDrawList background blur', () => {
  it('captures the backdrop, then draws it back blurred and clipped before the glass ink', () => {
    const events = drawWithGlass(glassStore());

    const capture = events.find((event) => event.kind === 'capture');
    expect(capture).toBeDefined();
    // Region = glass box (0,0,100,100) inflated by 3σ (30) at zoom 1, clamped
    // to the canvas; the source is the LIVE main canvas.
    expect(capture?.args?.slice(1, 5)).toEqual([0, 0, 130, 130]);
    expect(capture?.args?.slice(5)).toEqual([0, 0, 130, 130]);

    const blurDraw = events.find((event) => event.kind === 'drawImage');
    expect(blurDraw).toBeDefined();
    // Blur radius is in device pixels: 10 document units × zoom 1.
    expect(blurDraw?.filter).toBe('blur(10px)');
    expect(blurDraw?.alpha).toBe(1);
    expect(blurDraw?.args?.slice(1)).toEqual([0, 0, 130, 130, 0, 0, 130, 130]);
    const clip = events.find((event) => event.kind === 'clip');
    expect(clip?.args?.[0]).toBeInstanceOf(FakePath2D);

    // Order: backdrop ink → capture → (glass pass) save → identity transform
    // → clip → blurred draw → restore → the glass node's own fill on top.
    const indexAfter = (kind: GlassEvent['kind'], after: number): number =>
      events.findIndex((event, index) => index > after && event.kind === kind);
    const captureIndex = events.findIndex((event) => event.kind === 'capture');
    const firstFill = events.findIndex((event) => event.kind === 'fill');
    const saveIndex = indexAfter('save', captureIndex);
    const transformIndex = indexAfter('setTransform', captureIndex);
    const clipIndex = indexAfter('clip', captureIndex);
    const blurIndex = indexAfter('drawImage', captureIndex);
    const restoreIndex = indexAfter('restore', captureIndex);
    const lastFill = events.map((event) => event.kind).lastIndexOf('fill');
    expect(firstFill).toBeGreaterThanOrEqual(0);
    expect(firstFill).toBeLessThan(captureIndex);
    expect(saveIndex).toBeGreaterThan(captureIndex);
    expect(transformIndex).toBeGreaterThan(saveIndex);
    expect(clipIndex).toBeGreaterThan(transformIndex);
    expect(blurIndex).toBeGreaterThan(clipIndex);
    expect(restoreIndex).toBeGreaterThan(blurIndex);
    expect(lastFill).toBeGreaterThan(restoreIndex);
  });

  it('scales the blur radius and capture region with the camera zoom', () => {
    const events = drawWithGlass(glassStore(), 2);
    const capture = events.find((event) => event.kind === 'capture');
    // Box corners hit (0,0)-(200,200) at zoom 2; reach 3σ = 60 device px.
    expect(capture?.args?.slice(1, 5)).toEqual([0, 0, 260, 260]);
    const blurDraw = events.find((event) => event.kind === 'drawImage');
    expect(blurDraw?.filter).toBe('blur(20px)');
  });

  it('v39.4: places the glass pass at the node, not the world origin', () => {
    // v39.3 regression: the pass ran before the command matrix was applied,
    // so a glass node away from (0,0) frosted the wrong region — the pane
    // peeked out beside the real shape like a smudgy shadow.
    resetIdCounter(0);
    const store = new DocumentStore();
    store.add(createRect({ id: 'bg', size: { width: 200, height: 200 } }), store.rootId);
    const glass = store.add(
      createRect({ id: 'glass', position: { x: 300, y: 200 } }),
      store.rootId,
    );
    store.setEffects(glass.id, { backgroundBlur: { radius: 10, visible: true } });
    const events = drawWithGlass(store, 1);

    const capture = events.find((event) => event.kind === 'capture');
    // Box (300,200)-(400,300) inflated by 3σ = 30 → region (270,170) 160².
    expect(capture?.args?.slice(1, 5)).toEqual([270, 170, 160, 160]);
    const blurDraw = events.find((event) => event.kind === 'drawImage');
    // The blurred snapshot lands back exactly on the captured device region.
    expect(blurDraw?.args?.slice(5)).toEqual([270, 170, 160, 160]);
    // The clip path is lifted into device space WITH the node's matrix.
    const clip = events.find((event) => event.kind === 'clip');
    const clipPath = clip?.args?.[0] as FakePath2D;
    expect(clipPath.transforms[0]).toBeInstanceOf(FakeDOMMatrix);
    expect((clipPath.transforms[0] as FakeDOMMatrix).values).toEqual([1, 0, 0, 1, 300, 200]);
  });

  it('v39.3: chains brightness into the filter and fades the pane by opacity', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    store.add(createRect({ id: 'bg', size: { width: 200, height: 200 } }), store.rootId);
    const glass = store.add(createRect({ id: 'glass' }), store.rootId);
    store.setEffects(glass.id, {
      backgroundBlur: { radius: 10, brightness: 150, opacity: 40, visible: true },
    });
    const events = drawWithGlass(store, 1);
    const blurDraw = events.find((event) => event.kind === 'drawImage');
    // Brightness joins the same filter chain (slope form), and the pane
    // draws at the configured opacity over the sharp backdrop.
    expect(blurDraw?.filter).toBe('blur(10px) brightness(1.5)');
    expect(blurDraw?.alpha).toBe(0.4);
  });

  it('v39.3: neutral controls keep the bare blur filter and full alpha', () => {
    const events = drawWithGlass(glassStore(), 1);
    const blurDraw = events.find((event) => event.kind === 'drawImage');
    expect(blurDraw?.filter).toBe('blur(10px)');
    expect(blurDraw?.alpha).toBe(1);
  });

  it('v39.4: chains saturation between blur and brightness in the filter', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    store.add(createRect({ id: 'bg', size: { width: 200, height: 200 } }), store.rootId);
    const glass = store.add(createRect({ id: 'glass' }), store.rootId);
    store.setEffects(glass.id, {
      backgroundBlur: { radius: 10, saturation: 140, brightness: 150, visible: true },
    });
    const events = drawWithGlass(store, 1);
    const blurDraw = events.find((event) => event.kind === 'drawImage');
    expect(blurDraw?.filter).toBe('blur(10px) saturate(1.4) brightness(1.5)');
  });

  it('skips the glass pass entirely when Path2D is unavailable', () => {
    // No Path2D stub: the pass degrades to a plain shape, ink still paints.
    const store = glassStore();
    const camera = createCamera({ x: 0, y: 0, zoom: 1 });
    const commands = buildDrawList(store.nodes, store.rootId, {
      camera,
      viewport: { width: 800, height: 600 },
      cull: false,
    });
    const { ctx, events } = createGlassRecordingContext(cameraMatrix(camera));
    paintDrawList(ctx, commands);
    expect(events.some((event) => event.kind === 'capture')).toBe(false);
    expect(events.some((event) => event.kind === 'drawImage')).toBe(false);
    expect(events.filter((event) => event.kind === 'fill').length).toBe(2);
  });

  it('paints a hidden background blur as a plain shape', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    const glass = store.add(createRect({ id: 'glass' }), store.rootId);
    store.setEffects(glass.id, { backgroundBlur: { radius: 10, visible: false } });
    const camera = createCamera({ x: 0, y: 0, zoom: 1 });
    const commands = buildDrawList(store.nodes, store.rootId, {
      camera,
      viewport: { width: 800, height: 600 },
      cull: false,
    });
    const { ctx, events } = createGlassRecordingContext(cameraMatrix(camera));
    vi.stubGlobal('Path2D', FakePath2D);
    vi.stubGlobal('DOMMatrix', FakeDOMMatrix);
    paintDrawList(ctx, commands);
    expect(events.some((event) => event.kind === 'capture')).toBe(false);
    expect(events.filter((event) => event.kind === 'fill').length).toBe(1);
  });
});

describe('SVG export background blur', () => {
  it('masks a hole in the sharp backdrop and re-emits it blurred and clipped', async () => {
    vi.stubGlobal('Path2D', FakePath2D);
    vi.stubGlobal('DOMMatrix', FakeDOMMatrix);
    resetIdCounter(0);
    const store = new DocumentStore();
    const board = store.add(
      createFrame({ id: 'board', isArtboard: true, size: { width: 400, height: 300 } }),
      store.rootId,
    );
    store.add(
      createRect({ id: 'bg', size: { width: 200, height: 150 } }),
      board.id,
    );
    const glass = store.add(createRect({ id: 'glass', position: { x: 50, y: 25 } }), board.id);
    store.setEffects(glass.id, { backgroundBlur: { radius: 10, visible: true } });

    const svg = await buildExportSvg({
      nodes: store.nodes,
      rootId: store.rootId,
      bounds: { x: -20, y: -20, width: 440, height: 340 },
      scale: 1,
      artboards: [board.id],
    });

    // One hole mask + one shape clip + one blur filter for the glass pass.
    expect(svg.match(/<mask id="bb-hole-\d+"/g)?.length).toBe(1);
    expect(svg.match(/<clipPath id="bb-clip-\d+"/g)?.length).toBe(1);
    expect(svg.match(/<filter id="bb-blur-\d+"/g)?.length).toBe(1);
    // Canvas blur(r) ≈ SVG Gaussian stdDeviation r/2 (same convention as
    // layer blur): radius 10 → stdDeviation 5.
    expect(svg).toContain('feGaussianBlur stdDeviation="5"');
    // The blurred copy: filter runs before clip, blur everything, keep the
    // glass shape only.
    expect(svg).toMatch(/<g clip-path="url\(#bb-clip-\d+\)" filter="url\(#bb-blur-\d+\)">/);
    // The backdrop rect exists twice: once sharp (hole-masked) and once
    // inside the blurred copy.
    expect(svg.match(/width="200" height="150"/g)?.length).toBe(2);
  });

  it('v39.3: exports the glass brightness and pane opacity', async () => {
    vi.stubGlobal('Path2D', FakePath2D);
    vi.stubGlobal('DOMMatrix', FakeDOMMatrix);
    resetIdCounter(0);
    const store = new DocumentStore();
    const board = store.add(
      createFrame({ id: 'board', isArtboard: true, size: { width: 400, height: 300 } }),
      store.rootId,
    );
    store.add(createRect({ id: 'bg', size: { width: 200, height: 150 } }), board.id);
    const glass = store.add(createRect({ id: 'glass', position: { x: 50, y: 25 } }), board.id);
    store.setEffects(glass.id, {
      backgroundBlur: { radius: 10, brightness: 150, opacity: 40, visible: true },
    });

    const svg = await buildExportSvg({
      nodes: store.nodes,
      rootId: store.rootId,
      bounds: { x: -20, y: -20, width: 440, height: 340 },
      scale: 1,
      artboards: [board.id],
    });

    // Brightness = linear transfer after the blur (canvas filter-chain order).
    expect(svg).toContain('feComponentTransfer');
    expect(svg).toContain('feFuncR type="linear" slope="1.5"');
    // Pane opacity rides the blurred-copy group, after the filter.
    expect(svg).toMatch(/<g clip-path="url\(#bb-clip-\d+\)" filter="url\(#bb-blur-\d+\)" opacity="0.4">/);
  });

  it('v39.4: exports the glass saturation between blur and brightness', async () => {
    vi.stubGlobal('Path2D', FakePath2D);
    vi.stubGlobal('DOMMatrix', FakeDOMMatrix);
    resetIdCounter(0);
    const store = new DocumentStore();
    const board = store.add(
      createFrame({ id: 'board', isArtboard: true, size: { width: 400, height: 300 } }),
      store.rootId,
    );
    store.add(createRect({ id: 'bg', size: { width: 200, height: 150 } }), board.id);
    const glass = store.add(createRect({ id: 'glass', position: { x: 50, y: 25 } }), board.id);
    store.setEffects(glass.id, {
      backgroundBlur: { radius: 10, saturation: 140, brightness: 150, visible: true },
    });

    const svg = await buildExportSvg({
      nodes: store.nodes,
      rootId: store.rootId,
      bounds: { x: -20, y: -20, width: 440, height: 340 },
      scale: 1,
      artboards: [board.id],
    });

    expect(svg).toContain('feColorMatrix type="saturate" values="1.4"');
    // Chain order inside the filter matches the canvas: blur → saturate →
    // brightness.
    const filter = svg.match(/<filter id="bb-blur-\d+"[\s\S]*?<\/filter>/)?.[0] ?? '';
    const blurAt = filter.indexOf('feGaussianBlur');
    const saturateAt = filter.indexOf('feColorMatrix');
    const brightnessAt = filter.indexOf('feComponentTransfer');
    expect(blurAt).toBeGreaterThanOrEqual(0);
    expect(saturateAt).toBeGreaterThan(blurAt);
    expect(brightnessAt).toBeGreaterThan(saturateAt);
  });

  it('leaves glass-free documents byte-compatible (no backdrop machinery)', async () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    const board = store.add(
      createFrame({ id: 'board', isArtboard: true, size: { width: 400, height: 300 } }),
      store.rootId,
    );
    store.add(createRect({ id: 'plain' }), board.id);
    const svg = await buildExportSvg({
      nodes: store.nodes,
      rootId: store.rootId,
      bounds: { x: -20, y: -20, width: 440, height: 340 },
      scale: 1,
      artboards: [board.id],
    });
    expect(svg).not.toContain('bb-hole');
    expect(svg).not.toContain('bb-blur');
    expect(svg).not.toContain('bb-clip');
  });
});

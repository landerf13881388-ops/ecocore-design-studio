import { describe, expect, it, vi, afterEach } from 'vitest';
import { createFrame, createRect } from '../scene/factory';
import { resetIdCounter } from '../scene/ids';
import type { Matrix } from '../math/matrix';
import { IDENTITY } from '../math/matrix';
import { DocumentStore } from '../document/store';
import { renderDocument, setBackdropSurfaceFactoryForTests } from './painter';

/* ------------------------------------------------------------------------
 * v39.5 regression: the frosted-glass pane must land EXACTLY on the node's
 * own ink. v39.4 shipped `multiply(cameraView, nodeMatrix)` — operands
 * swapped — so the pane translated by the node's position in RAW device
 * pixels and drifted (1 − deviceScale) × position away from the shape: the
 * further the shape sat from its parent's origin, the further the glass
 * slid, which read as a smudgy "shadow" sliding behind the square.
 *
 * The stubs below are deliberately stronger than the v39.2–v39.4 glass
 * tests: the context ACCUMULATES save/restore/transform/setTransform like a
 * real Canvas2D (so the artboard clip's transform is visible through
 * getTransform, exactly as in the live editor), and the Path2D stub
 * remembers the DOMMatrix it receives, so the clip path's device bounds can
 * be compared against the ink's. Every earlier glass test used shapes at
 * the origin and identity cameras, where the operand order cannot show.
 * ---------------------------------------------------------------------- */

interface Box { minX: number; minY: number; maxX: number; maxY: number }

/** Standard matrix product A×B (NOT the engine's flipped `multiply`). */
const prod = (A: Matrix, B: Matrix): Matrix => ({
  a: A.a * B.a + A.c * B.b,
  b: A.b * B.a + A.d * B.b,
  c: A.a * B.c + A.c * B.d,
  d: A.b * B.c + A.d * B.d,
  e: A.a * B.e + A.c * B.f + A.e,
  f: A.b * B.e + A.d * B.f + A.f,
});

const applyM = (m: Matrix, p: { x: number; y: number }): { x: number; y: number } => ({
  x: m.a * p.x + m.c * p.y + m.e,
  y: m.b * p.x + m.d * p.y + m.f,
});

class Matrix2D {
  readonly values: readonly number[];
  constructor(values: readonly number[]) {
    this.values = values;
  }
}

class GeoPath2D {
  readonly parts: { box: Box; matrix: Matrix | null }[] = [];
  box: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  private expand(p: { x: number; y: number }): void {
    this.box.minX = Math.min(this.box.minX, p.x);
    this.box.minY = Math.min(this.box.minY, p.y);
    this.box.maxX = Math.max(this.box.maxX, p.x);
    this.box.maxY = Math.max(this.box.maxY, p.y);
  }
  rect(x: number, y: number, w: number, h: number): void {
    this.expand({ x, y });
    this.expand({ x: x + w, y: y + h });
  }
  moveTo(x: number, y: number): void { this.expand({ x, y }); }
  lineTo(x: number, y: number): void { this.expand({ x, y }); }
  arcTo(): void {}
  ellipse(x: number, y: number, rx: number, ry: number): void {
    this.expand({ x: x - rx, y: y - ry });
    this.expand({ x: x + rx, y: y + ry });
  }
  closePath(): void {}
  addPath(path: GeoPath2D, transform?: Matrix2D): void {
    const m = transform === undefined
      ? null
      : {
          a: transform.values[0] as number, b: transform.values[1] as number,
          c: transform.values[2] as number, d: transform.values[3] as number,
          e: transform.values[4] as number, f: transform.values[5] as number,
        };
    this.parts.push({ box: path.box, matrix: m });
    for (const corner of [
      { x: path.box.minX, y: path.box.minY },
      { x: path.box.maxX, y: path.box.minY },
      { x: path.box.maxX, y: path.box.maxY },
      { x: path.box.minX, y: path.box.maxY },
    ]) {
      this.expand(m === null ? corner : applyM(m, corner));
    }
  }
}

function createAccumContext(canvasW: number, canvasH: number) {
  let current: Matrix = { ...IDENTITY };
  const stack: Matrix[] = [];
  const events: { kind: 'capture' | 'glassDraw' | 'fill'; matrix: Matrix }[] = [];
  const clipPaths: unknown[] = [];
  const scratchCtx = {
    setTransform: () => {},
    clearRect: () => {},
    drawImage: () => { events.push({ kind: 'capture', matrix: { ...current } }); },
  };
  const ctx = {
    globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1,
    font: '', textAlign: 'left', textBaseline: 'top', lineJoin: 'miter', lineCap: 'butt',
    shadowColor: 'rgba(0,0,0,0)', shadowOffsetX: 0, shadowOffsetY: 0, shadowBlur: 0, filter: 'none',
    canvas: { width: canvasW, height: canvasH },
    getTransform: () => ({ ...current }),
    setTransform: (a: number, b: number, c: number, d: number, e: number, f: number) => {
      current = { a, b, c, d, e, f };
    },
    transform: (a: number, b: number, c: number, d: number, e: number, f: number) => {
      current = prod(current, { a, b, c, d, e, f });
    },
    save: () => { stack.push({ ...current }); },
    restore: () => { const m = stack.pop(); if (m !== undefined) current = m; },
    beginPath: () => {}, closePath: () => {},
    moveTo: () => {}, lineTo: () => {}, arcTo: () => {}, arc: () => {}, ellipse: () => {}, rect: () => {},
    clip: (path?: unknown) => { clipPaths.push(path ?? null); },
    translate: () => {},
    clearRect: () => {}, fillRect: () => {},
    drawImage: () => { events.push({ kind: 'glassDraw', matrix: { ...current } }); },
    fill: () => { events.push({ kind: 'fill', matrix: { ...current } }); },
    stroke: () => {},
    fillText: () => {}, strokeText: () => {},
    measureText: (text: string) => ({ width: text.length * 7 }),
  };
  setBackdropSurfaceFactoryForTests(() => ({
    canvas: { width: 4096, height: 4096 } as HTMLCanvasElement,
    ctx: scratchCtx as unknown as CanvasRenderingContext2D,
  }));
  return { ctx: ctx as unknown as CanvasRenderingContext2D, events, clipPaths };
}

afterEach(() => {
  setBackdropSurfaceFactoryForTests(null);
  vi.unstubAllGlobals();
});

function boundsOfBox(box: Box, m: Matrix): Box {
  const pts = [
    applyM(m, { x: box.minX, y: box.minY }),
    applyM(m, { x: box.maxX, y: box.minY }),
    applyM(m, { x: box.maxX, y: box.maxY }),
    applyM(m, { x: box.minX, y: box.maxY }),
  ];
  return {
    minX: Math.min(...pts.map((p) => p.x)),
    minY: Math.min(...pts.map((p) => p.y)),
    maxX: Math.max(...pts.map((p) => p.x)),
    maxY: Math.max(...pts.map((p) => p.y)),
  };
}

interface PaneVsInk {
  readonly pane: Box;
  readonly ink: Box;
}

/** Renders one scene and measures the glass clip bounds vs the ink bounds. */
function measureGlass(
  setup: { boardAt: { x: number; y: number }; boardSize: { width: number; height: number };
           clips: boolean; glassAt: { x: number; y: number }; glassSize: { width: number; height: number } },
  camera: { x: number; y: number; zoom: number },
): PaneVsInk {
  vi.stubGlobal('Path2D', GeoPath2D);
  vi.stubGlobal('DOMMatrix', Matrix2D);
  resetIdCounter(0);
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      id: 'board',
      isArtboard: true,
      clipsContent: setup.clips,
      position: setup.boardAt,
      size: setup.boardSize,
    }),
    store.rootId,
  );
  const glass = store.add(
    createRect({ id: 'glass', position: setup.glassAt, size: setup.glassSize }),
    board.id,
  );
  store.setEffects(glass.id, { backgroundBlur: { radius: 50, visible: true } });

  const { ctx, events, clipPaths } = createAccumContext(1900, 1000);
  renderDocument(ctx, store.nodes, store.rootId, {
    camera,
    viewport: { width: 950, height: 500 },
    pixelRatio: 2,
    background: '#000000',
    artboards: [board.id],
    variables: {},
  });

  const glassClips = clipPaths.filter((p): p is GeoPath2D => p instanceof GeoPath2D);
  expect(glassClips.length).toBeGreaterThan(0);
  const part = glassClips[0]!.parts[0];
  expect(part).toBeDefined();
  const pane = boundsOfBox(part!.box, part!.matrix ?? { ...IDENTITY });

  const fills = events.filter((e) => e.kind === 'fill');
  expect(fills.length).toBeGreaterThan(0);
  const ink = boundsOfBox(
    { minX: 0, minY: 0, maxX: setup.glassSize.width, maxY: setup.glassSize.height },
    fills[fills.length - 1]!.matrix,
  );
  return { pane, ink };
}

describe('paintDrawList background blur placement (v39.5)', () => {
  it('lands the pane exactly on the ink inside a clipping artboard, far from the origin', () => {
    // Artboard away from the document origin, glass node far into the board,
    // zoomed-out camera with a pan and DPR 2: the v39.4 operand swap showed
    // here as a (+38, +32) device-pixel drift that grew as the node moved.
    const { pane, ink } = measureGlass(
      {
        boardAt: { x: 200, y: 150 },
        boardSize: { width: 1400, height: 900 },
        clips: true,
        glassAt: { x: 380, y: 320 },
        glassSize: { width: 800, height: 400 },
      },
      { x: 120, y: 90, zoom: 0.45 },
    );
    expect(pane.minX).toBeCloseTo(ink.minX, 6);
    expect(pane.minY).toBeCloseTo(ink.minY, 6);
    expect(pane.maxX).toBeCloseTo(ink.maxX, 6);
    expect(pane.maxY).toBeCloseTo(ink.maxY, 6);
  });

  it('lands the pane exactly on the ink when the artboard does not clip', () => {
    // Without clipsContent the command matrix is the node's WORLD matrix —
    // the other operand-order failure mode.
    const { pane, ink } = measureGlass(
      {
        boardAt: { x: 500, y: 400 },
        boardSize: { width: 1200, height: 675 },
        clips: false,
        glassAt: { x: 140, y: 90 },
        glassSize: { width: 500, height: 300 },
      },
      { x: -60, y: -40, zoom: 0.8 },
    );
    expect(pane.minX).toBeCloseTo(ink.minX, 6);
    expect(pane.minY).toBeCloseTo(ink.minY, 6);
    expect(pane.maxX).toBeCloseTo(ink.maxX, 6);
    expect(pane.maxY).toBeCloseTo(ink.maxY, 6);
  });

  it('keeps the pane glued to the ink across camera changes (the drag test)', () => {
    // Moving the camera (as dragging the node does in world space) must move
    // pane and ink together — the drift must stay exactly zero.
    const setup = {
      boardAt: { x: 200, y: 150 },
      boardSize: { width: 1400, height: 900 },
      clips: true,
      glassAt: { x: 380, y: 320 },
      glassSize: { width: 800, height: 400 },
    };
    const a = measureGlass(setup, { x: 120, y: 90, zoom: 0.45 });
    const b = measureGlass(setup, { x: 40, y: -30, zoom: 0.7 });
    const driftA = {
      x: a.pane.minX - a.ink.minX,
      y: a.pane.minY - a.ink.minY,
    };
    const driftB = {
      x: b.pane.minX - b.ink.minX,
      y: b.pane.minY - b.ink.minY,
    };
    expect(Math.abs(driftA.x)).toBeLessThan(1e-6);
    expect(Math.abs(driftA.y)).toBeLessThan(1e-6);
    expect(Math.abs(driftB.x)).toBeLessThan(1e-6);
    expect(Math.abs(driftB.y)).toBeLessThan(1e-6);
  });
});

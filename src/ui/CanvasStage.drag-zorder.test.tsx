// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createFrame,
  createRect,
  DocumentStore,
  fitToRect,
  worldBoundsOfMany,
  worldToScreen,
} from '../engine';
import type { Camera, NodeId } from '../engine';
import { EditorShell } from './EditorShell';

/**
 * v52.21 — z-order truth during a move drag.
 *
 * The v52.14 drag backdrop fast path composites the moving subtrees LAST, so a
 * bottom-most layer being dragged paints ABOVE every static sibling that should
 * cover it — until drop snaps it back under. The occlusion latch
 * (backdropStaticOccluders → backdropOrderUnsafe) must abandon the fast path
 * for exactly those gestures and keep painting the true document order.
 *
 * These tests drive the real EditorShell stage: press a covered bottom layer,
 * drag it deeper under its cover, and count full-viewport backdrop blits on the
 * stage canvas. A rect-only document never drawImages on the main canvas in the
 * ordinary full render — any blit there means the backdrop fast path painted
 * the frame.
 */

const STAGE_WIDTH = 1280;
const STAGE_HEIGHT = 800;

type RecordedCall = { canvas: HTMLCanvasElement; method: string; args: unknown[] };
const recorded: RecordedCall[] = [];

/** A universal chainable stand-in so painter probe calls never crash. */
function makeAny(): unknown {
  const fn = function chainable(): unknown {
    return chainProxy;
  };
  const chainProxy: unknown = new Proxy(fn, {
    get: (_target, prop) => {
      if (prop === Symbol.toPrimitive) return () => 0;
      if (prop === 'width') return 0;
      return chainProxy;
    },
    apply: () => chainProxy,
    set: () => true,
  });
  return chainProxy;
}

function makeFakeContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const store: Record<string, unknown> = {};
  return new Proxy(store, {
    get(target, prop) {
      if (prop === 'canvas') return canvas;
      if (typeof prop === 'symbol') return undefined;
      const value = target[prop as string];
      if (value !== undefined) return value;
      return (...args: unknown[]) => {
        recorded.push({ canvas, method: String(prop), args });
        return makeAny();
      };
    },
    set(target, prop, value) {
      if (typeof prop !== 'symbol') target[prop as string] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

function rectStub(this: Element): DOMRect {
  return {
    x: 0,
    y: 0,
    width: STAGE_WIDTH,
    height: STAGE_HEIGHT,
    top: 0,
    left: 0,
    right: STAGE_WIDTH,
    bottom: STAGE_HEIGHT,
    toJSON: () => ({}),
  } as unknown as DOMRect;
}

let container: HTMLDivElement;
let root: Root;
let mainCanvas: HTMLCanvasElement;

function stageCanvas(): HTMLCanvasElement {
  const el = container.querySelector('canvas');
  if (el === null) throw new Error('No canvas mounted');
  return el;
}

function pointer(type: string, x: number, y: number, ctrl = false): MouseEvent {
  return new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
    detail: 1,
    ctrlKey: ctrl,
  });
}

/** Camera the stage converges to on mount (identical fit math, same inputs). */
function mountCamera(store: DocumentStore, artboards: readonly NodeId[]): Camera {
  const bounds = worldBoundsOfMany(store.nodes, [...artboards]);
  if (bounds === null) throw new Error('Artboards have no bounds');
  return fitToRect(bounds, { width: STAGE_WIDTH, height: STAGE_HEIGHT }, 80, 0.02, 8);
}

interface BuiltDoc {
  store: DocumentStore;
  artboards: NodeId[];
  bottomId: NodeId;
  coverId: NodeId;
}

/**
 * One artboard, a bottom rect permanently covered by a top rect (80px of
 * overlap at rest) — the user's reported scenario exactly.
 */
function buildCoveredDocument(): BuiltDoc {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      id: 'board',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 600, height: 300 },
      fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
      clipsContent: false,
    }),
    store.rootId,
  );
  const bottom = store.add(
    createRect({
      id: 'bottom',
      position: { x: 40, y: 60 },
      size: { width: 160, height: 120 },
      fills: [{ type: 'solid', color: '#3B6EF5', opacity: 1 }],
    }),
    board.id,
  );
  const cover = store.add(
    createRect({
      id: 'cover',
      position: { x: 120, y: 40 },
      size: { width: 160, height: 160 },
      fills: [{ type: 'solid', color: '#F5F7FB', opacity: 1 }],
    }),
    board.id,
  );
  return { store, artboards: [board.id], bottomId: bottom.id, coverId: cover.id };
}

/**
 * Same shape pair, but the cover sits CLEAR of the bottom rect at rest — the
 * drag walks the bottom layer INTO overlap mid-gesture.
 */
function buildCrossingDocument(): BuiltDoc {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      id: 'board',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 700, height: 300 },
      fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
      clipsContent: false,
    }),
    store.rootId,
  );
  const bottom = store.add(
    createRect({
      id: 'bottom',
      position: { x: 40, y: 60 },
      size: { width: 160, height: 120 },
      fills: [{ type: 'solid', color: '#3B6EF5', opacity: 1 }],
    }),
    board.id,
  );
  const cover = store.add(
    createRect({
      id: 'cover',
      position: { x: 320, y: 40 },
      size: { width: 160, height: 160 },
      fills: [{ type: 'solid', color: '#F5F7FB', opacity: 1 }],
    }),
    board.id,
  );
  return { store, artboards: [board.id], bottomId: bottom.id, coverId: cover.id };
}

async function mount(doc: BuiltDoc): Promise<void> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <EditorShell session={{ store: doc.store, artboards: doc.artboards }} />,
    );
  });
  mainCanvas = stageCanvas();
}

/** Wait out the rAF-deferred gesture paints (jsdom pretendToBeVisual clock). */
async function settleFrames(frames = 3): Promise<void> {
  for (let i = 0; i < frames; i += 1) {
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
  }
}

function backdropBlitsOnStage(): number {
  return recorded.filter(
    (call) => call.canvas === mainCanvas && call.method === 'drawImage',
  ).length;
}

/** Live selection, read through the shell's test hook. */
function studioSelection(): NodeId[] {
  const debug = (
    window as unknown as { __studio?: { getSelection?: () => NodeId[] } }
  ).__studio;
  if (debug?.getSelection === undefined) throw new Error('Studio debug hook is not mounted');
  return debug.getSelection();
}

beforeAll(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
  Element.prototype.getBoundingClientRect = rectStub;
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  proto['setPointerCapture'] = () => {};
  proto['releasePointerCapture'] = () => {};
  proto['hasPointerCapture'] = () => false;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    return makeFakeContext(this);
  } as unknown as typeof HTMLCanvasElement.prototype.getContext;
});

beforeEach(() => {
  recorded.length = 0;
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

describe('move-drag z-order truth (v52.21)', () => {
  it('paints a bottom layer dragged UNDER its cover through the full render, not the backdrop', async () => {
    const doc = buildCoveredDocument();
    await mount(doc);

    const camera = mountCamera(doc.store, doc.artboards);
    // A press point inside `bottom` but NOT under `cover`, so the press
    // selects the bottom layer itself (topmost hit at that point).
    const pressWorld = { x: 80, y: 100 };
    const press = worldToScreen(camera, pressWorld);
    // Drag deeper under the cover: +24 world px right, staying overlapped.
    const to = worldToScreen(camera, { x: pressWorld.x + 24, y: pressWorld.y });

    await act(async () => {
      mainCanvas.dispatchEvent(pointer('pointerdown', press.x, press.y));
    });
    expect(studioSelection()).toEqual([doc.bottomId]);

    recorded.length = 0;
    await act(async () => {
      mainCanvas.dispatchEvent(pointer('pointermove', to.x, to.y));
    });
    await settleFrames();

    // The frame(s) painted mid-drag must come from the ordinary full render —
    // any stage-canvas drawImage here is the backdrop fast path compositing
    // the moving layer ABOVE its cover (the reported lie).
    expect(backdropBlitsOnStage()).toBe(0);

    // The drag really moved the layer through the store.
    const moved = doc.store.nodes[doc.bottomId]!.position;
    expect(moved.x).toBeCloseTo(40 + 24, 5);
    expect(moved.y).toBeCloseTo(60, 5);

    await act(async () => {
      mainCanvas.dispatchEvent(pointer('pointerup', to.x, to.y));
    });
  });

  it('keeps the backdrop fast path for an occluder-free top layer drag', async () => {
    const doc = buildCoveredDocument();
    await mount(doc);

    const camera = mountCamera(doc.store, doc.artboards);
    // A press point inside `cover` only (right of `bottom`'s right edge).
    const pressWorld = { x: 250, y: 100 };
    const press = worldToScreen(camera, pressWorld);
    const to = worldToScreen(camera, { x: pressWorld.x + 60, y: pressWorld.y });

    await act(async () => {
      mainCanvas.dispatchEvent(pointer('pointerdown', press.x, press.y));
    });
    expect(studioSelection()).toEqual([doc.coverId]);

    recorded.length = 0;
    await act(async () => {
      mainCanvas.dispatchEvent(pointer('pointermove', to.x, to.y));
    });
    await settleFrames();

    // Nothing paints above the top layer, so the backdrop fast path must stay
    // alive: at least one full-viewport blit during the gesture.
    expect(backdropBlitsOnStage()).toBeGreaterThanOrEqual(1);

    const moved = doc.store.nodes[doc.coverId]!.position;
    expect(moved.x).toBeCloseTo(120 + 60, 5);

    await act(async () => {
      mainCanvas.dispatchEvent(pointer('pointerup', to.x, to.y));
    });
  });

  it('latches the full render for the rest of the gesture once the drag crosses under a cover', async () => {
    const doc = buildCoveredDocument();
    await mount(doc);

    const camera = mountCamera(doc.store, doc.artboards);
    // The bottom layer is already covered at rest, so the latch must fire on
    // the FIRST move frame and hold (sticky) for every later frame.
    const pressWorld = { x: 80, y: 100 };
    const press = worldToScreen(camera, pressWorld);
    const mid = worldToScreen(camera, { x: pressWorld.x + 10, y: pressWorld.y });
    const far = worldToScreen(camera, { x: pressWorld.x + 30, y: pressWorld.y });

    await act(async () => {
      mainCanvas.dispatchEvent(pointer('pointerdown', press.x, press.y));
    });

    recorded.length = 0;
    await act(async () => {
      mainCanvas.dispatchEvent(pointer('pointermove', mid.x, mid.y));
    });
    await settleFrames(2);
    const afterFirstMove = backdropBlitsOnStage();

    await act(async () => {
      mainCanvas.dispatchEvent(pointer('pointermove', far.x, far.y));
    });
    await settleFrames(2);
    const afterSecondMove = backdropBlitsOnStage();

    // Sticky latch: zero blits on the first frame AND no new blits later.
    expect(afterFirstMove).toBe(0);
    expect(afterSecondMove).toBe(0);

    await act(async () => {
      mainCanvas.dispatchEvent(pointer('pointerup', far.x, far.y));
    });
  });

  it('switches to the full render exactly at the frame the drag slides UNDER a cover', async () => {
    // The bottom layer starts CLEAR of its cover; the drag walks it INTO
    // overlap. Frames before the crossing may keep the fast path (the two
    // paths are visually identical while nothing overlaps); the first frame
    // WITH overlap must already paint the true document order — one frame
    // late would be the reported lie.
    const doc = buildCrossingDocument();
    await mount(doc);

    const camera = mountCamera(doc.store, doc.artboards);
    const pressWorld = { x: 80, y: 100 }; // inside `bottom` only
    const press = worldToScreen(camera, pressWorld);
    // Step 1: dx=+80 → bottom spans 120..280, cover starts at 320 (clear).
    // Step 2: dx=+160 → bottom spans 200..360 (80px under the cover).
    const step1 = worldToScreen(camera, { x: pressWorld.x + 80, y: pressWorld.y });
    const step2 = worldToScreen(camera, { x: pressWorld.x + 160, y: pressWorld.y });

    await act(async () => {
      mainCanvas.dispatchEvent(pointer('pointerdown', press.x, press.y));
    });
    expect(studioSelection()).toEqual([doc.bottomId]);

    // Ctrl disables snapping so the deltas land exactly as chosen.
    recorded.length = 0;
    await act(async () => {
      mainCanvas.dispatchEvent(pointer('pointermove', step1.x, step1.y, true));
    });
    await settleFrames(2);
    const blitsBeforeCrossing = backdropBlitsOnStage();

    recorded.length = 0;
    await act(async () => {
      mainCanvas.dispatchEvent(pointer('pointermove', step2.x, step2.y, true));
    });
    await settleFrames(2);
    // Overlap is live from this frame: no backdrop blit allowed anymore.
    expect(backdropBlitsOnStage()).toBe(0);

    const moved = doc.store.nodes[doc.bottomId]!.position;
    expect(moved.x).toBeCloseTo(40 + 160, 5);

    await act(async () => {
      mainCanvas.dispatchEvent(pointer('pointerup', step2.x, step2.y, true));
    });
    // Sanity: the pre-crossing frames genuinely had a live overlap-free drag
    // (the fast path ran) — otherwise this test would pass vacuously.
    expect(blitsBeforeCrossing).toBeGreaterThanOrEqual(1);
  });
});

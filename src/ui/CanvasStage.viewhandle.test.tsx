// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDemoStore } from '../app/demo';
import {
  DocumentStore,
  fitToRect,
  worldBoundsOfMany,
  zoomTo,
} from '../engine';
import type { Camera } from '../engine';
import { CanvasStage } from './CanvasStage';
import type { CanvasStageHandle } from './CanvasStage';

/**
 * v38 — the imperative View commands behind the new View menu entries:
 * `zoomToViewportCenter` sets an ABSOLUTE zoom anchored at the visible
 * canvas centre, and `fitArtboards` runs the same fit as the canvas corner
 * button and the per-document mount effect. jsdom has no layout engine, so
 * the canvas reports a fixed 1280×800 rect and every expectation is computed
 * with the identical engine math (the pattern CanvasStage.shape.test uses).
 */

const STAGE_WIDTH = 1280;
const STAGE_HEIGHT = 800;

const originalGetBoundingClientRect = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  'getBoundingClientRect',
);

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

function installRectStub(): void {
  Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: rectStub,
  });
}

function restoreRectStub(): void {
  if (originalGetBoundingClientRect !== undefined) {
    Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', originalGetBoundingClientRect);
  }
}

beforeAll(() => {
  // jsdom ships neither ResizeObserver nor a 2D canvas backend.
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
  HTMLCanvasElement.prototype.getContext = () => null;
});

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
});

afterAll(() => {
  restoreRectStub();
});

let container: HTMLDivElement;
let root: Root;
let handle: CanvasStageHandle | null = null;
let cameraChanges: Camera[];

interface MountOptions {
  readonly camera: Camera;
  readonly artboards?: readonly import('../engine').NodeId[];
  /** v39: initial selection for zoomToSelection. */
  readonly selection?: readonly import('../engine').NodeId[];
  /** v39: mount a SPECIFIC demo so tests can target its exact node ids. */
  readonly demo?: ReturnType<typeof createDemoStore>;
}

async function mountStage(options: MountOptions): Promise<ReturnType<typeof createDemoStore>> {
  const demo = options.demo ?? createDemoStore();
  cameraChanges = [];
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <CanvasStage
        ref={(instance) => {
          handle = instance;
        }}
        store={demo.store}
        camera={options.camera}
        onCameraChange={(camera) => cameraChanges.push(camera)}
        artboards={options.artboards ?? demo.artboards}
        fitToken={0}
        tool="select"
        onToolChange={() => {}}
        shapeKind="rectangle"
        onShapeKindChange={() => {}}
        selection={options.selection ?? []}
        onSelectionChange={() => {}}
        dragCancelRef={{ current: null }}
        penHistoryRef={{ current: null }}
        onPenHistoryChange={() => {}}
        editingId={null}
        onEditingChange={() => {}}
        onUndo={() => true}
        onRedo={() => true}
      />,
    );
  });
  return demo;
}

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  handle = null;
});

describe('CanvasStage imperative View commands (v38)', () => {
  it('zoomToViewportCenter sets an absolute zoom anchored at the viewport centre', async () => {
    installRectStub();
    const base: Camera = { x: 0, y: 0, zoom: 0.5 };
    await mountStage({ camera: base });

    // Mount fit already pushed one camera; the assertions target our call.
    cameraChanges.length = 0;

    await act(async () => {
      handle!.zoomToViewportCenter(1);
    });

    expect(cameraChanges).toHaveLength(1);
    const expected = zoomTo(base, 1, { x: STAGE_WIDTH / 2, y: STAGE_HEIGHT / 2 });
    expect(cameraChanges[cameraChanges.length - 1]).toEqual(expected);
    expect(expected.zoom).toBe(1);
  });

  it('fitArtboards frames every artboard exactly like the mount fit', async () => {
    installRectStub();
    const demo = createDemoStore();
    await mountStage({ camera: { x: 0, y: 0, zoom: 0.5 }, artboards: demo.artboards });

    cameraChanges.length = 0;
    await act(async () => {
      handle!.fitArtboards();
    });

    expect(cameraChanges).toHaveLength(1);
    const bounds = worldBoundsOfMany(demo.store.nodes, demo.artboards);
    expect(bounds).not.toBeNull();
    const expected = fitToRect(
      bounds!,
      { width: STAGE_WIDTH, height: STAGE_HEIGHT },
      80,
      0.02,
      8,
    );
    expect(cameraChanges[cameraChanges.length - 1]).toEqual(expected);
  });

  it('fitArtboards is a safe no-op on an empty canvas without artboards or layers', async () => {
    installRectStub();
    const emptyDemo = {
      store: new DocumentStore(),
      artboards: [],
    } as unknown as ReturnType<typeof createDemoStore>;
    await mountStage({ camera: { x: 0, y: 0, zoom: 0.5 }, artboards: [], demo: emptyDemo });

    cameraChanges.length = 0;
    await act(async () => {
      handle!.fitArtboards();
    });
    expect(cameraChanges).toHaveLength(0);
  });

  it('fitArtboards falls back to top-level layers when no artboards are listed', async () => {
    installRectStub();
    const demo = createDemoStore();
    await mountStage({ camera: { x: 0, y: 0, zoom: 0.5 }, artboards: [], demo });

    cameraChanges.length = 0;
    await act(async () => {
      handle!.fitArtboards();
    });
    expect(cameraChanges).toHaveLength(1);
    const rootChildren = demo.store.getNode(demo.store.rootId)?.children ?? [];
    const bounds = worldBoundsOfMany(demo.store.nodes, rootChildren);
    expect(bounds).not.toBeNull();
    expect(cameraChanges[0]).toEqual(
      fitToRect(bounds!, { width: STAGE_WIDTH, height: STAGE_HEIGHT }, 80, 0.02, 8),
    );
  });

  it('zoomToSelection frames exactly the selected nodes (v39)', async () => {
    installRectStub();
    const demo = createDemoStore();
    const artboardSet = new Set(demo.artboards);
    const contentIds = Object.keys(demo.store.nodes).filter((id) => !artboardSet.has(id));
    const targets = contentIds.slice(0, 2);
    expect(targets).toHaveLength(2);
    await mountStage({ camera: { x: 0, y: 0, zoom: 0.5 }, selection: targets, demo });

    cameraChanges.length = 0;
    await act(async () => {
      handle!.zoomToSelection();
    });

    expect(cameraChanges).toHaveLength(1);
    const bounds = worldBoundsOfMany(demo.store.nodes, targets);
    expect(bounds).not.toBeNull();
    const expected = fitToRect(
      bounds!,
      { width: STAGE_WIDTH, height: STAGE_HEIGHT },
      80,
      0.02,
      8,
    );
    expect(cameraChanges[cameraChanges.length - 1]).toEqual(expected);
  });

  it('zoomToSelection is a no-op with an empty selection (v39)', async () => {
    installRectStub();
    await mountStage({ camera: { x: 0, y: 0, zoom: 0.5 } });

    cameraChanges.length = 0;
    await act(async () => {
      handle!.zoomToSelection();
    });
    expect(cameraChanges).toHaveLength(0);
  });
});

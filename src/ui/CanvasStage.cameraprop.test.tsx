// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDemoStore } from '../app/demo';
import type { Camera } from '../engine';
import { expireImageResampleGestureForTests, imageResampleGestureActive } from '../engine/render/painter';
import { CanvasStage } from './CanvasStage';

/**
 * v52.15 — external camera motion joins the image-resample gesture fast path.
 *
 * The cold Extreme run 092013 pinned the last cold-window stall: the bench's
 * "Pan (camera)" scenario drives the SHELL camera programmatically (120
 * object changes/s), which never passes through the wheel or pointer
 * handlers — so the painter's thumb-decode queue ran its 3-wide decodes
 * straight through the pan's raster frames and produced a 96 ms worst frame
 * with builds/direct-draws/long-tasks all at zero (pure GPU decode/raster
 * contention). A camera PROP identity change is camera motion exactly like
 * a wheel event: it must mark the same gesture window (parking thumb
 * decodes and surface builds) and arm the settle repaint. This suite pins
 * that wiring — and that non-camera repaints do NOT open the window.
 */

const STAGE_WIDTH = 1280;
const STAGE_HEIGHT = 800;

const originalGetBoundingClientRect = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  'getBoundingClientRect',
);

function installRectStub(): void {
  Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: function rectStub(): DOMRect {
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
    },
  });
}

beforeAll(() => {
  installRectStub();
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
  if (originalGetBoundingClientRect !== undefined) {
    Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', originalGetBoundingClientRect);
  }
  expireImageResampleGestureForTests();
});

const cameraA: Camera = { x: 0, y: 0, zoom: 1 };

let container: HTMLDivElement;
let root: Root;
let demo: ReturnType<typeof createDemoStore> | undefined;
let currentCamera: Camera = cameraA;
let currentSelection: string[] = [];
let cameraChanges: Camera[];

async function renderStage(): Promise<void> {
  if (demo === undefined) demo = createDemoStore();
  const active = demo;
  await act(async () => {
    root.render(
      <CanvasStage
        store={active.store}
        camera={currentCamera}
        onCameraChange={(camera) => cameraChanges.push(camera)}
        artboards={active.artboards}
        fitToken={0}
        tool="select"
        onToolChange={() => {}}
        shapeKind="rectangle"
        onShapeKindChange={() => {}}
        selection={currentSelection}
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
}

beforeEach(() => {
  demo = undefined;
  currentCamera = cameraA;
  currentSelection = [];
  cameraChanges = [];
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

beforeEach(() => {
  demo = undefined;
  currentCamera = cameraA;
  currentSelection = [];
  cameraChanges = [];
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

describe('CanvasStage external camera motion gesture (v52.15)', () => {
  it('a camera prop change marks the image-resample gesture window', async () => {
    await renderStage();
    expect(imageResampleGestureActive()).toBe(false);

    // The shell drives the camera externally (programmatic pan, fit,
    // zoom-to command, the bench's camera driver): the new camera object
    // must join the same fast-path window the wheel and pointer paths mark.
    currentCamera = { x: 48, y: 12, zoom: 1 };
    await renderStage();
    expect(imageResampleGestureActive()).toBe(true);

    // The window closes on its own: the settle repaint does not re-mark.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(imageResampleGestureActive()).toBe(false);
  });

  it('a repaint WITHOUT camera motion does not open the window', async () => {
    await renderStage();
    expect(imageResampleGestureActive()).toBe(false);

    // Same camera object identity — a selection-only repaint re-runs the
    // paint effect but must not park the thumb-decode queue.
    currentSelection = ['selection-only'];
    await renderStage();
    expect(imageResampleGestureActive()).toBe(false);

    // And a LATER camera change still opens it (the ref tracks identity,
    // not renders).
    currentCamera = { x: 0, y: 0, zoom: 2 };
    await renderStage();
    expect(imageResampleGestureActive()).toBe(true);
  });
});

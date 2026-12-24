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
 * v52.7 — pan joins the image-resample gesture fast path.
 *
 * The v52.6 on-device report closed the zoom freeze but the user's manual
 * test still caught lag while PANNING at max zoom (red HUD fps): the wheel
 * handler only marked the gesture for ctrl+wheel, so a pan built image
 * surfaces mid-motion (the pass's first build was unlimited-time). The
 * contract is now "a moving camera never builds" — for BOTH wheel flavours
 * — and this suite pins the wiring that enforces it.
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

let container: HTMLDivElement;
let root: Root;
let cameraChanges: Camera[];

async function mountStage(): Promise<void> {
  const demo = createDemoStore();
  cameraChanges = [];
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <CanvasStage
        store={demo.store}
        camera={{ x: 0, y: 0, zoom: 1 }}
        onCameraChange={(camera) => cameraChanges.push(camera)}
        artboards={demo.artboards}
        fitToken={0}
        tool="select"
        onToolChange={() => {}}
        shapeKind="rectangle"
        onShapeKindChange={() => {}}
        selection={[]}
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

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

function dispatchWheel(canvas: HTMLCanvasElement, init: WheelEventInit): void {
  canvas.dispatchEvent(
    new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      ...init,
    }),
  );
}

describe('CanvasStage pan gesture fast path (v52.7)', () => {
  it('a plain wheel pan marks the image-resample gesture and moves the camera', async () => {
    await mountStage();
    const canvas = container.querySelector('canvas');
    expect(canvas).not.toBeNull();

    expect(imageResampleGestureActive()).toBe(false);
    await act(async () => {
      dispatchWheel(canvas!, { deltaX: 40, deltaY: 20 });
      // The camera flush rides requestAnimationFrame.
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(imageResampleGestureActive()).toBe(true);
    // The pan itself still applied through onCameraChange.
    expect(cameraChanges.length).toBeGreaterThanOrEqual(1);
  });

  it('ctrl+wheel zoom keeps marking the same gesture window', async () => {
    await mountStage();
    const canvas = container.querySelector('canvas');
    expect(canvas).not.toBeNull();

    await act(async () => {
      dispatchWheel(canvas!, { deltaY: -60, ctrlKey: true });
    });
    expect(imageResampleGestureActive()).toBe(true);
  });

  it('the gesture window expires once the wheel goes quiet (settle owns the next paint)', async () => {
    await mountStage();
    const canvas = container.querySelector('canvas');
    expect(canvas).not.toBeNull();

    await act(async () => {
      dispatchWheel(canvas!, { deltaX: 40, deltaY: 0 });
    });
    expect(imageResampleGestureActive()).toBe(true);

    // The painter's default settle window is 220 ms; the stage's settle timer
    // (260 ms) fires one paint after it. Just assert the window closes.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(imageResampleGestureActive()).toBe(false);
  });
});

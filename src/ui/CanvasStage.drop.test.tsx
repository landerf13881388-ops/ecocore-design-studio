// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDemoStore } from '../app/demo';
import {
  fitToRect,
  resolveCreationParent,
  worldBoundsOfMany,
  worldMatrix,
  worldToScreen,
} from '../engine';
import type { Camera, NodeMap, SceneNode, Vec2 } from '../engine';
import { EditorShell } from './EditorShell';
import { dragCarriesFiles, isImportableImageFile } from './CanvasStage';

/**
 * v36.6 drag-drop import: OS file drags from the "Explorer" land on the real
 * stage through synthetic drag events and flow through the same importBatch
 * pipeline as the File-menu picker — so placement, parenting, history and
 * undo are proven against the production code path, not a mock.
 */

const STAGE_WIDTH = 1280;
const STAGE_HEIGHT = 800;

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

/** The camera App converges to on mount: identical inputs, identical math. */
function expectedCamera(): Camera {
  const demo = createDemoStore();
  const bounds = worldBoundsOfMany(demo.store.nodes, demo.artboards);
  if (bounds === null) throw new Error('Demo artboards have no bounds');
  return fitToRect(bounds, { width: STAGE_WIDTH, height: STAGE_HEIGHT }, 80, 0.02, 8);
}

class ReaderStub {
  result: string | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readAsDataURL(): void {
    this.result = 'data:image/png;base64,AA==';
    queueMicrotask(() => this.onload?.());
  }
}

class ImageStub {
  naturalWidth = 800;
  naturalHeight = 400;
  width = 800;
  height = 400;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_value: string) {
    queueMicrotask(() => this.onload?.());
  }
}

let container: HTMLDivElement;
let root: Root;

function studioStore(): ReturnType<typeof createDemoStore>['store'] {
  const debug = (window as unknown as { __studio?: { store: ReturnType<typeof createDemoStore>['store'] } })
    .__studio;
  if (debug === undefined) throw new Error('Studio debug hook is not mounted');
  return debug.store;
}

function studioSelection(): string[] {
  const debug = (window as unknown as { __studio?: { getSelection?: () => string[] } }).__studio;
  if (debug?.getSelection === undefined) throw new Error('Studio debug hook is not mounted');
  return debug.getSelection();
}

function stageEl(): HTMLDivElement {
  const el = container.querySelector<HTMLDivElement>('.stage');
  if (el === null) throw new Error('Stage not mounted');
  return el;
}

interface DropOpts {
  readonly types?: string[];
  readonly files?: File[];
  readonly preset?: string;
  readonly protectedData?: boolean;
  readonly clientX?: number;
  readonly clientY?: number;
}

function dragEvent(type: string, opts: DropOpts = {}): Event {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: opts.clientX ?? 0,
    clientY: opts.clientY ?? 0,
  });
  Object.defineProperty(event, 'dataTransfer', {
    configurable: true,
    value: {
      types: opts.types ?? (opts.preset === undefined ? ['Files'] : ['application/x-studio-insert-preset']),
      files: opts.files ?? [],
      dropEffect: 'none',
      getData: (type: string) =>
        opts.protectedData
          ? ''
          : type === 'application/x-studio-insert-preset'
            ? (opts.preset ?? '')
            : '',
    },
  });
  return event;
}

function imageNodes(): SceneNode[] {
  return Object.values(studioStore().nodes).filter((node) => node.type === 'image');
}

/** World centre of a node, resolved through its parent's world matrix. */
function worldCenterOf(nodes: NodeMap, node: SceneNode): Vec2 {
  if (node.parent === null) throw new Error('Imported node has no parent');
  const matrix = worldMatrix(nodes, node.parent);
  const localX = node.position.x + node.size.width / 2;
  const localY = node.position.y + node.size.height / 2;
  return {
    x: matrix.a * localX + matrix.c * localY + matrix.e,
    y: matrix.b * localX + matrix.d * localY + matrix.f,
  };
}

beforeAll(() => {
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
  HTMLCanvasElement.prototype.getContext = () => null;
  // jsdom never decodes images (its Image loader never settles), so the
  // import pipeline's natural-size probe would hang forever — the same
  // stubs the File-menu import e2e tests install.
  (globalThis as unknown as { FileReader: unknown }).FileReader = ReaderStub;
  (globalThis as unknown as { Image: unknown }).Image = ImageStub;
});

beforeEach(async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<EditorShell session={createDemoStore()} />);
  });
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

describe('drag-drop import helpers (v36.6)', () => {
  it('distinguishes OS file drags from internal dnd payloads', () => {
    expect(dragCarriesFiles({ dataTransfer: { types: ['Files'] } })).toBe(true);
    expect(
      dragCarriesFiles({ dataTransfer: { types: ['application/x-studio-layer', 'text/plain'] } }),
    ).toBe(false);
    expect(dragCarriesFiles({ dataTransfer: null })).toBe(false);
  });

  it('accepts image MIMEs and the known extensions, rejects everything else', () => {
    expect(isImportableImageFile({ name: 'photo.png', type: 'image/png' })).toBe(true);
    expect(isImportableImageFile({ name: 'camera shot.JPG', type: '' })).toBe(true);
    expect(isImportableImageFile({ name: 'logo.svg', type: 'image/svg+xml' })).toBe(true);
    expect(isImportableImageFile({ name: 'notes.txt', type: 'text/plain' })).toBe(false);
    expect(isImportableImageFile({ name: 'project.studio', type: '' })).toBe(false);
  });
});

describe('drag-drop import on the stage', () => {
  it('shows the overlay for file drags only, copies the payload, and tracks nested depth', async () => {
    await act(async () => {
      stageEl().dispatchEvent(dragEvent('dragenter'));
    });
    expect(container.querySelector('.drop-hint')).not.toBeNull();

    // A child element (canvas) fires its own enter/leave pair while the drag
    // stays inside the stage — the overlay must survive the churn.
    await act(async () => {
      stageEl().dispatchEvent(dragEvent('dragenter'));
      stageEl().dispatchEvent(dragEvent('dragleave'));
    });
    expect(container.querySelector('.drop-hint')).not.toBeNull();

    const over = dragEvent('dragover') as MouseEvent & { dataTransfer: { dropEffect: string } };
    let canceled = false;
    await act(async () => {
      // dispatchEvent resolves to false when a handler prevented the default —
      // cancelling dragover is exactly what makes the browser offer a drop.
      canceled = !stageEl().dispatchEvent(over);
    });
    expect(canceled).toBe(true);
    expect(over.dataTransfer.dropEffect).toBe('copy');

    await act(async () => {
      stageEl().dispatchEvent(dragEvent('dragleave'));
    });
    expect(container.querySelector('.drop-hint')).toBeNull();

    // Internal dnd (layer reorder) never lights the overlay.
    await act(async () => {
      stageEl().dispatchEvent(dragEvent('dragenter', { types: ['application/x-studio-layer'] }));
    });
    expect(container.querySelector('.drop-hint')).toBeNull();
  });

  it('inserts a preset into a nested Auto Layout frame with one history step', async () => {
    const store = studioStore();
    const desktopCenter = worldToScreen(expectedCamera(), { x: 640, y: 416 });
    await act(async () => {
      stageEl().dispatchEvent(
        dragEvent('dragenter', {
          preset: 'container',
          protectedData: true,
          clientX: desktopCenter.x,
          clientY: desktopCenter.y,
        }),
      );
      stageEl().dispatchEvent(
        dragEvent('dragover', {
          preset: 'container',
          protectedData: true,
          clientX: desktopCenter.x,
          clientY: desktopCenter.y,
        }),
      );
      stageEl().dispatchEvent(
        dragEvent('drop', {
          preset: 'container',
          clientX: desktopCenter.x,
          clientY: desktopCenter.y,
        }),
      );
    });

    const presetFrame = Object.values(store.nodes).find(
      (node) => node.type === 'frame' && node.name === 'Container',
    );
    expect(presetFrame?.type).toBe('frame');
    if (presetFrame === undefined || presetFrame.type !== 'frame') {
      throw new Error('Container preset was not inserted');
    }

    const dropWorld = worldCenterOf(store.nodes, presetFrame);
    const screen = worldToScreen(expectedCamera(), dropWorld);
    const beforeDepth = store.getHistory().depth;
    await act(async () => {
      stageEl().dispatchEvent(
        dragEvent('dragenter', { preset: 'row', protectedData: true, clientX: screen.x, clientY: screen.y }),
      );
    });
    expect(container.querySelector('.drop-hint-preset')).not.toBeNull();
    const protectedOver = dragEvent('dragover', {
      preset: 'row',
      protectedData: true,
      clientX: screen.x,
      clientY: screen.y,
    });
    await act(async () => {
      expect(stageEl().dispatchEvent(protectedOver)).toBe(false);
      stageEl().dispatchEvent(
        dragEvent('drop', { preset: 'row', clientX: screen.x, clientY: screen.y }),
      );
    });

    const row = Object.values(store.nodes).find(
      (node) => node.type === 'frame' && node.name === 'Row',
    );
    expect(row?.parent).toBe(presetFrame.id);
    expect(store.getHistory().depth).toBe(beforeDepth + 1);
    expect(store.undoLabel).toBe('Insert Row');
    expect(container.querySelector('.drop-hint-preset')).toBeNull();
  });

  it('inserts dropped presets inside a Container, honors multi-slot drop indices, and drags Absolute children without reordering', async () => {
    const store = studioStore();
    const camera = expectedCamera();
    const desktopCenter = worldToScreen(camera, { x: 640, y: 416 });

    // 1. Drop Container preset onto desktop artboard -> selects the newly created Container
    await act(async () => {
      stageEl().dispatchEvent(
        dragEvent('dragenter', {
          preset: 'container',
          protectedData: true,
          clientX: desktopCenter.x,
          clientY: desktopCenter.y,
        }),
      );
      stageEl().dispatchEvent(
        dragEvent('dragover', {
          preset: 'container',
          protectedData: true,
          clientX: desktopCenter.x,
          clientY: desktopCenter.y,
        }),
      );
      stageEl().dispatchEvent(
        dragEvent('drop', {
          preset: 'container',
          clientX: desktopCenter.x,
          clientY: desktopCenter.y,
        }),
      );
    });
    const parentContainer = Object.values(store.nodes).find(
      (node) => node.type === 'frame' && node.name === 'Container',
    );
    expect(parentContainer).not.toBeUndefined();
    expect(studioSelection()).toEqual([parentContainer!.id]);

    // 2. Drop Row preset into parentContainer, then Stack preset at the bottom -> appended after Row
    const containerCenter = worldToScreen(camera, worldCenterOf(store.nodes, parentContainer!));
    await act(async () => {
      stageEl().dispatchEvent(
        dragEvent('dragenter', {
          preset: 'row',
          protectedData: true,
          clientX: containerCenter.x,
          clientY: containerCenter.y,
        }),
      );
      stageEl().dispatchEvent(
        dragEvent('dragover', {
          preset: 'row',
          protectedData: true,
          clientX: containerCenter.x,
          clientY: containerCenter.y,
        }),
      );
      stageEl().dispatchEvent(
        dragEvent('drop', {
          preset: 'row',
          clientX: containerCenter.x,
          clientY: containerCenter.y,
        }),
      );
    });
    const insertedRow = Object.values(store.nodes).find(
      (node) => node.type === 'frame' && node.name === 'Row' && node.parent === parentContainer!.id,
    );
    expect(insertedRow).not.toBeUndefined();

    const debug = (window as unknown as { __studio?: { setSelection?: (ids: string[]) => void } }).__studio;
    const parentBoundsForStack = worldBoundsOfMany(store.nodes, [parentContainer!.id])!;
    const bottomSlotScreen = worldToScreen(camera, {
      x: parentBoundsForStack.x + parentBoundsForStack.width / 2,
      y: parentBoundsForStack.y + parentBoundsForStack.height - 8,
    });
    await act(async () => {
      debug?.setSelection?.([parentContainer!.id]);
      stageEl().dispatchEvent(
        dragEvent('dragenter', {
          preset: 'stack',
          protectedData: true,
          clientX: bottomSlotScreen.x,
          clientY: bottomSlotScreen.y,
        }),
      );
      stageEl().dispatchEvent(
        dragEvent('dragover', {
          preset: 'stack',
          protectedData: true,
          clientX: bottomSlotScreen.x,
          clientY: bottomSlotScreen.y,
        }),
      );
      stageEl().dispatchEvent(
        dragEvent('drop', {
          preset: 'stack',
          clientX: bottomSlotScreen.x,
          clientY: bottomSlotScreen.y,
        }),
      );
    });
    const insertedStack = Object.values(store.nodes).find(
      (node) => node.type === 'frame' && node.name === 'Stack' && node.parent === parentContainer!.id,
    );
    expect(insertedStack).not.toBeUndefined();
    expect(store.require(parentContainer!.id).children).toEqual([insertedRow!.id, insertedStack!.id]);

    // 3. Drag & drop a Grid preset into specific slot indices (index 0 at top edge, then middle slot between Row and Stack)
    const parentWorld = worldBoundsOfMany(store.nodes, [parentContainer!.id])!;
    // Drop near the top padding of parentContainer -> should land at index 0 (before Row)
    const topSlotScreen = worldToScreen(expectedCamera(), {
      x: parentWorld.x + parentWorld.width / 2,
      y: parentWorld.y + 8,
    });
    await act(async () => {
      stageEl().dispatchEvent(
        dragEvent('dragenter', {
          preset: 'grid',
          protectedData: true,
          clientX: topSlotScreen.x,
          clientY: topSlotScreen.y,
        }),
      );
      stageEl().dispatchEvent(
        dragEvent('dragover', {
          preset: 'grid',
          protectedData: true,
          clientX: topSlotScreen.x,
          clientY: topSlotScreen.y,
        }),
      );
      stageEl().dispatchEvent(
        dragEvent('drop', {
          preset: 'grid',
          clientX: topSlotScreen.x,
          clientY: topSlotScreen.y,
        }),
      );
    });
    const gridAtZero = Object.values(store.nodes).find(
      (node) => node.type === 'frame' && node.name === 'Grid' && node.parent === parentContainer!.id,
    );
    expect(gridAtZero).not.toBeUndefined();
    expect(store.require(parentContainer!.id).children[0]).toBe(gridAtZero!.id);
    expect(store.require(parentContainer!.id).children).toEqual([
      gridAtZero!.id,
      insertedRow!.id,
      insertedStack!.id,
    ]);

    // Also drop another Container preset into the gap between insertedRow and insertedStack -> lands at index 2
    const rowWorld = worldBoundsOfMany(store.nodes, [insertedRow!.id])!;
    const stackWorld = worldBoundsOfMany(store.nodes, [insertedStack!.id])!;
    const midSlotScreen = worldToScreen(expectedCamera(), {
      x: parentWorld.x + parentWorld.width / 2,
      y: (rowWorld.y + rowWorld.height + stackWorld.y) / 2,
    });
    await act(async () => {
      stageEl().dispatchEvent(
        dragEvent('dragenter', {
          preset: 'container',
          protectedData: true,
          clientX: midSlotScreen.x,
          clientY: midSlotScreen.y,
        }),
      );
      stageEl().dispatchEvent(
        dragEvent('dragover', {
          preset: 'container',
          protectedData: true,
          clientX: midSlotScreen.x,
          clientY: midSlotScreen.y,
        }),
      );
      stageEl().dispatchEvent(
        dragEvent('drop', {
          preset: 'container',
          clientX: midSlotScreen.x,
          clientY: midSlotScreen.y,
        }),
      );
    });
    const nestedContainerAtTwo = Object.values(store.nodes).find(
      (node) => node.type === 'frame' && node.name === 'Container' && node.parent === parentContainer!.id,
    );
    expect(nestedContainerAtTwo).not.toBeUndefined();
    expect(store.require(parentContainer!.id).children).toEqual([
      gridAtZero!.id,
      insertedRow!.id,
      nestedContainerAtTwo!.id,
      insertedStack!.id,
    ]);

    // 4. Mark gridAtZero as layoutPositioning: 'absolute' and drag it on the CanvasStage inside parentContainer
    await act(async () => {
      store.update(gridAtZero!.id, {
        layoutPositioning: 'absolute',
        position: { x: 20, y: 20 },
        size: { width: 160, height: 120 },
      });
      debug?.setSelection?.([gridAtZero!.id]);
    });
    const orderBeforeDrag = [...store.require(parentContainer!.id).children];
    const absWorldCenter = worldCenterOf(store.nodes, store.require(gridAtZero!.id));
    const startScreen = worldToScreen(expectedCamera(), absWorldCenter);
    const endScreen = worldToScreen(expectedCamera(), {
      x: absWorldCenter.x + 50,
      y: absWorldCenter.y + 180,
    });

    const canvasEl = container.querySelector<HTMLCanvasElement>('canvas.stage-canvas')!;
    await act(async () => {
      canvasEl.dispatchEvent(
        new MouseEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          button: 0,
          detail: 1,
          clientX: startScreen.x,
          clientY: startScreen.y,
        }),
      );
      canvasEl.dispatchEvent(
        new MouseEvent('pointermove', {
          bubbles: true,
          cancelable: true,
          button: 0,
          detail: 1,
          ctrlKey: true,
          clientX: endScreen.x,
          clientY: endScreen.y,
        }),
      );
      canvasEl.dispatchEvent(
        new MouseEvent('pointerup', {
          bubbles: true,
          cancelable: true,
          button: 0,
          detail: 1,
          ctrlKey: true,
          clientX: endScreen.x,
          clientY: endScreen.y,
        }),
      );
    });

    // Children order must remain untouched (gridAtZero still at index 0) and position must move by (+50, +180)
    expect(store.require(parentContainer!.id).children).toEqual(orderBeforeDrag);
    expect(store.require(gridAtZero!.id).parent).toBe(parentContainer!.id);
    expect(store.require(gridAtZero!.id).position.x).toBeCloseTo(70, 0);
    expect(store.require(gridAtZero!.id).position.y).toBeCloseTo(200, 0);
  });

  it('drops an image at the release point inside the owning artboard and undoes as one step', async () => {
    const store = studioStore();
    const beforeDepth = store.getHistory().depth;

    // Release over the centre of "Landing / Desktop" (world 640, 416).
    const camera = expectedCamera();
    const dropWorld: Vec2 = { x: 640, y: 416 };
    const screen = worldToScreen(camera, dropWorld);
    const file = new File(['bitmap'], 'photo.png', { type: 'image/png' });

    await act(async () => {
      stageEl().dispatchEvent(dragEvent('dragenter'));
      stageEl().dispatchEvent(
        dragEvent('drop', { files: [file], clientX: screen.x, clientY: screen.y }),
      );
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

    expect(container.querySelector('.drop-hint')).toBeNull();
    const images = imageNodes();
    expect(images).toHaveLength(1);
    const image = images[0];
    if (image === undefined) throw new Error('Image node missing');

    // Parent = the frame that owns the drop point (same rule as shape stamping).
    const nodes = store.nodes;
    const expectedParent = resolveCreationParent(nodes, store.rootId, dropWorld);
    expect(image.parent).toBe(expectedParent);
    expect(expectedParent).toBe('artboard-desktop');

    // The row (one 800×400 file → fitted 640×320) is centred on the drop point.
    expect(image.name).toBe('photo');
    expect(image.size).toEqual({ width: 640, height: 320 });
    const centre = worldCenterOf(nodes, image);
    expect(Math.abs(centre.x - dropWorld.x)).toBeLessThan(0.01);
    expect(Math.abs(centre.y - dropWorld.y)).toBeLessThan(0.01);

    // One transaction, selection follows the import, undo removes it whole.
    expect(store.getHistory().depth).toBe(beforeDepth + 1);
    expect(store.undoLabel).toBe('Import 1 files');
    expect(studioSelection()).toEqual([image.id]);
    expect(store.undo()).toBe(true);
    expect(imageNodes()).toHaveLength(0);
  });

  it('drops outside every artboard onto the document root, at the release point', async () => {
    const store = studioStore();
    const camera = expectedCamera();
    // Below the desktop board, left of the mobile board: pure pasteboard.
    const dropWorld: Vec2 = { x: 640, y: 1200 };
    expect(resolveCreationParent(store.nodes, store.rootId, dropWorld)).toBe(store.rootId);
    const screen = worldToScreen(camera, dropWorld);
    const file = new File(['bitmap'], 'paste.png', { type: 'image/png' });

    await act(async () => {
      stageEl().dispatchEvent(
        dragEvent('drop', { files: [file], clientX: screen.x, clientY: screen.y }),
      );
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

    const images = imageNodes();
    expect(images).toHaveLength(1);
    const image = images[0];
    if (image === undefined) throw new Error('Image node missing');
    expect(image.parent).toBe(store.rootId);
    const centre = worldCenterOf(store.nodes, image);
    expect(Math.abs(centre.x - dropWorld.x)).toBeLessThan(0.01);
    expect(Math.abs(centre.y - dropWorld.y)).toBeLessThan(0.01);
  });

  it('ignores drops without importable files — no nodes, no history, no crash', async () => {
    const store = studioStore();
    const beforeDepth = store.getHistory().depth;

    await act(async () => {
      stageEl().dispatchEvent(dragEvent('dragenter'));
      stageEl().dispatchEvent(
        dragEvent('drop', {
          files: [new File(['nope'], 'notes.txt', { type: 'text/plain' })],
          clientX: 10,
          clientY: 10,
        }),
      );
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

    expect(imageNodes()).toHaveLength(0);
    expect(store.getHistory().depth).toBe(beforeDepth);
    expect(container.querySelector('.drop-hint')).toBeNull();
  });

  it('imports multiple dropped files as one row at the drop point and undoes as one batch', async () => {
    const store = studioStore();
    const beforeDepth = store.getHistory().depth;
    const camera = expectedCamera();
    const dropWorld: Vec2 = { x: 640, y: 416 };
    const screen = worldToScreen(camera, dropWorld);

    await act(async () => {
      stageEl().dispatchEvent(
        dragEvent('drop', {
          files: [
            new File(['a'], 'a.png', { type: 'image/png' }),
            new File(['b'], 'b.png', { type: 'image/png' }),
          ],
          clientX: screen.x,
          clientY: screen.y,
        }),
      );
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

    const images = imageNodes();
    expect(images).toHaveLength(2);
    expect(images.map((node) => node.name)).toEqual(['a', 'b']);
    // One row, file order left→right, tops aligned, centred on the drop point.
    expect(images[0]?.position.x).toBeLessThan(images[1]?.position.x ?? Infinity);
    expect(images[0]?.position.y).toBe(images[1]?.position.y);
    const centres = images.map((node) => worldCenterOf(store.nodes, node));
    expect(Math.abs((centres[0]?.x ?? 0) + (centres[1]?.x ?? 0) - dropWorld.x * 2)).toBeLessThan(0.02);
    expect(Math.abs((centres[0]?.y ?? 0) - dropWorld.y)).toBeLessThan(0.01);
    expect(studioSelection()).toEqual(images.map((node) => node.id));
    expect(store.getHistory().depth).toBe(beforeDepth + 1);
    expect(store.undoLabel).toBe('Import 2 files');
    expect(store.undo()).toBe(true);
    expect(imageNodes()).toHaveLength(0);
  });

  it('auto-dismisses the import completion notice after a few seconds (v48)', async () => {
    vi.useFakeTimers();
    // One good file + one that FAILS mid-decode (a non-image is filtered
    // before the batch, so the partial-failure notice needs a decode error).
    const RealReaderStub = globalThis.FileReader;
    class PartialReaderStub {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL(file: File): void {
        if (file.name === 'bad.png') {
          queueMicrotask(() => this.onerror?.());
          return;
        }
        this.result = 'data:image/png;base64,AA==';
        queueMicrotask(() => this.onload?.());
      }
    }
    (globalThis as unknown as { FileReader: unknown }).FileReader = PartialReaderStub;
    try {
      await act(async () => {
        stageEl().dispatchEvent(
          dragEvent('drop', {
            files: [
              new File(['a'], 'a.png', { type: 'image/png' }),
              new File(['x'], 'bad.png', { type: 'image/png' }),
            ],
            clientX: 100,
            clientY: 100,
          }),
        );
        // Flushes the faked timers AND the import pipeline's microtasks.
        await vi.advanceTimersByTimeAsync(10);
      });
      const notice = container.querySelector('.import-notice');
      expect(notice).not.toBeNull();
      expect(notice?.textContent).toContain('Imported 1 of 2 files');

      // v48: the notice leaves on its own — the old behaviour pinned it in
      // place until the next import.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_200);
      });
      expect(container.querySelector('.import-notice')).toBeNull();
    } finally {
      (globalThis as unknown as { FileReader: unknown }).FileReader = RealReaderStub;
      vi.useRealTimers();
    }
  });
});

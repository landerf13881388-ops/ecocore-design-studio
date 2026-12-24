// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDemoStore } from '../app/demo';
import {
  fitToRect,
  resolveCreationParent,
  worldBoundsOfMany,
  worldToScreen,
  type Camera,
  type Vec2,
} from '../engine';
import { EditorShell } from './EditorShell';
import {
  dragCarriesLibraryAssets,
  libraryIdsFromDragDrop,
  libraryDragPayload,
  LIBRARY_DRAG_TYPE,
} from './library-dnd';

/**
 * v47 Assets library end-to-end: a >12-file drop fills the Assets library
 * instead of the canvas; a panel drag released on the stage places those
 * entries at the release point. Everything runs through the production
 * EditorShell + importBatch pipeline, same as the v36.6 drop tests.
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
  // Encodes the FILE NAME so distinct files hash to distinct assets —
  // a constant payload would deduplicate the batch at the AssetStore.
  readAsDataURL(file?: File): void {
    const name = file !== undefined ? file.name : 'anonymous';
    this.result = `data:image/png;base64,${btoa(name)}`;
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

type DemoStore = ReturnType<typeof createDemoStore>['store'];

function studioStore(): DemoStore {
  const debug = (window as unknown as { __studio?: { store: DemoStore } }).__studio;
  if (debug === undefined) throw new Error('Studio debug hook is not mounted');
  return debug.store;
}

function stageEl(): HTMLDivElement {
  const el = container.querySelector<HTMLDivElement>('.stage');
  if (el === null) throw new Error('Stage not mounted');
  return el;
}

function imageNodes(): { id: string; x: number; y: number }[] {
  return Object.values(studioStore().nodes)
    .filter((node) => node.type === 'image')
    .map((node) => ({ id: node.id, x: node.position.x, y: node.position.y }));
}

let originalCreateObjectUrl: typeof URL.createObjectURL;
let originalRevokeObjectUrl: typeof URL.revokeObjectURL;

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
  (globalThis as unknown as { FileReader: unknown }).FileReader = ReaderStub;
  (globalThis as unknown as { Image: unknown }).Image = ImageStub;
  // Vitest 5 + jsdom 31 throws when Node's URL.createObjectURL reads a jsdom Blob.
  originalCreateObjectUrl = URL.createObjectURL;
  originalRevokeObjectUrl = URL.revokeObjectURL;
  let objectUrlSeq = 0;
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: () => `blob:test-asset-${(objectUrlSeq += 1)}`,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: () => {},
  });
});

afterAll(() => {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: originalCreateObjectUrl,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: originalRevokeObjectUrl,
  });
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

interface DropOpts {
  readonly types?: string[];
  readonly files?: File[];
  readonly clientX?: number;
  readonly clientY?: number;
  readonly libraryIds?: string[];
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
      types: opts.types ?? (opts.libraryIds !== undefined ? [LIBRARY_DRAG_TYPE] : ['Files']),
      files: opts.files ?? [],
      dropEffect: 'none',
      getData: (requested: string): string =>
        requested === LIBRARY_DRAG_TYPE && opts.libraryIds !== undefined
          ? libraryDragPayload(opts.libraryIds)
          : '',
    },
  });
  return event;
}

describe('library dnd helpers', () => {
  it('detects library drags by their custom type', () => {
    expect(dragCarriesLibraryAssets({ dataTransfer: { types: [LIBRARY_DRAG_TYPE] } })).toBe(true);
    expect(dragCarriesLibraryAssets({ dataTransfer: { types: ['Files'] } })).toBe(false);
    expect(dragCarriesLibraryAssets({ dataTransfer: null })).toBe(false);
  });

  it('round-trips the payload and rejects garbage', () => {
    expect(libraryIdsFromDragDrop({
      getData: (type: string) => (type === LIBRARY_DRAG_TYPE ? libraryDragPayload(['a', 'b']) : ''),
    } as DataTransfer)).toEqual(['a', 'b']);
    expect(libraryIdsFromDragDrop({
      getData: () => 'not json',
    } as unknown as DataTransfer)).toEqual([]);
    expect(libraryIdsFromDragDrop({
      getData: () => libraryDragPayload([1, 'ok', null] as unknown as string[]),
    } as unknown as DataTransfer)).toEqual(['ok']);
  });
});

describe('bulk import routes into the Assets library', () => {
  it('drops 13 files into the library — nothing on the canvas, tab switches', async () => {
    const files = Array.from(
      { length: 13 },
      (_unused, index) => new File([`payload-${index}`], `shot-${index}.png`, { type: 'image/png' }),
    );
    await act(async () => {
      stageEl().dispatchEvent(dragEvent('drop', { files }));
      await new Promise((resolve) => window.setTimeout(resolve, 5));
    });

    const store = studioStore();
    expect(imageNodes()).toHaveLength(0);
    expect(store.library).toHaveLength(13);
    expect(store.library[0]?.name).toBe('shot-0');
    expect(store.isDirty).toBe(true);
    // The stage tells the shell to reveal the warehouse.
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('Assets');
    expect(container.querySelectorAll('.asset-tile')).toHaveLength(13);
    // Bulk import is bookkeeping, not an edit: no history entry.
    expect(store.canUndo).toBe(false);
  });

  it('drops 12 files straight onto the canvas — the classic row, empty library', async () => {
    const store = studioStore();
    const dropWorld: Vec2 = { x: 640, y: 416 };
    const camera = expectedCamera();
    const screen = worldToScreen(camera, dropWorld);
    const files = Array.from(
      { length: 12 },
      (_unused, index) => new File([`payload-${index}`], `row-${index}.png`, { type: 'image/png' }),
    );

    await act(async () => {
      stageEl().dispatchEvent(dragEvent('drop', { files, clientX: screen.x, clientY: screen.y }));
      await new Promise((resolve) => window.setTimeout(resolve, 5));
    });

    expect(imageNodes()).toHaveLength(12);
    expect(store.library).toHaveLength(0);
    expect(resolveCreationParent(store.nodes, store.rootId, dropWorld)).toBeTruthy();
  });
});

describe('library drag places entries on the stage', () => {
  it('drops a library payload at the release point as one undoable placement', async () => {
    const store = studioStore();
    // Seed the library through the production API (bytes + entry).
    const metadata = store.assetStore.registerBytes(new Uint8Array([9, 8, 7, 6]), {
      mime: 'image/png',
      width: 800,
      height: 400,
    });
    store.addToLibrary([
      {
        assetId: metadata.assetId,
        name: 'warehoused',
        mime: metadata.mime,
        width: metadata.width,
        height: metadata.height,
        byteLength: metadata.byteLength,
      },
    ]);

    const dropWorld: Vec2 = { x: 512, y: 384 };
    const camera = expectedCamera();
    const screen = worldToScreen(camera, dropWorld);
    const depthBefore = store.getHistory().depth;

    await act(async () => {
      stageEl().dispatchEvent(
        dragEvent('drop', { libraryIds: [metadata.assetId], clientX: screen.x, clientY: screen.y }),
      );
      await new Promise((resolve) => window.setTimeout(resolve, 5));
    });

    const placed = imageNodes();
    expect(placed).toHaveLength(1);
    expect(placed[0]?.x).toBeTypeOf('number');
    // One history entry with the placement's own label.
    expect(store.getHistory().depth).toBe(depthBefore + 1);
    expect(store.undoLabel).toBe('Place 1 from assets');
    expect(store.undo()).toBe(true);
    expect(imageNodes()).toHaveLength(0);
    // The library keeps the entry after undo — undoing a placement must not
    // un-import the asset.
    expect(store.library.map((entry) => entry.assetId)).toEqual([metadata.assetId]);
  });

  it('ignores a library drop whose payload is empty', async () => {
    const store = studioStore();
    await act(async () => {
      stageEl().dispatchEvent(dragEvent('drop', { libraryIds: [] }));
      await new Promise((resolve) => window.setTimeout(resolve, 5));
    });
    expect(imageNodes()).toHaveLength(0);
    expect(store.getHistory().depth).toBe(0);
  });
});

// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createEllipse, createFrame, createRect, DocumentStore } from '../engine';
import { buildDrawList } from '../engine/render/drawlist';
import { createCamera } from '../engine/viewport/camera';
import { LayersPanel } from './LayersPanel';

interface StubDataTransfer {
  effectAllowed: string;
  dropEffect: string;
  readonly setDataCalls: Array<{ type: string; value: string }>;
  setData: (type: string, value: string) => void;
}

function createDataTransfer(): StubDataTransfer {
  const setDataCalls: Array<{ type: string; value: string }> = [];
  return {
    effectAllowed: 'none',
    dropEffect: 'none',
    setDataCalls,
    setData: (type, value) => {
      setDataCalls.push({ type, value });
    },
  };
}

function makeDragEvent(
  type: string,
  dataTransfer: StubDataTransfer,
  clientY = 0,
  clientX = 20,
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
  Object.defineProperty(event, 'clientY', { value: clientY });
  Object.defineProperty(event, 'clientX', { value: clientX });
  return event;
}

function makePointerEvent(
  type: string,
  pointerId: number,
  clientX: number,
  clientY: number,
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  Object.defineProperty(event, 'button', { value: 0 });
  Object.defineProperty(event, 'clientX', { value: clientX });
  Object.defineProperty(event, 'clientY', { value: clientY });
  return event;
}

function layerRow(container: HTMLElement, name: string): HTMLElement {
  const row = [...container.querySelectorAll<HTMLElement>('.layer-row')].find(
    (candidate) => candidate.querySelector('.layer-name')?.textContent === name,
  );
  if (row === undefined) throw new Error(`Layer row not found: ${name}`);
  return row;
}

function createSiblingFixture(): DocumentStore {
  const store = new DocumentStore();
  const artboard = createFrame({
    id: 'artboard',
    name: 'Artboard',
    size: { width: 400, height: 300 },
    clipsContent: false,
  });
  const circle = createEllipse({
    id: 'circle',
    name: 'Circle',
    position: { x: 40, y: 40 },
    size: { width: 160, height: 160 },
  });
  const square = createRect({
    id: 'square',
    name: 'Square',
    position: { x: 40, y: 40 },
    size: { width: 160, height: 160 },
  });
  store.transact('Create reorder fixture', () => {
    store.add(artboard, store.rootId);
    // Square starts above Circle in paint order, so it appears first in the
    // topmost-first Layers panel and is the row that must be dragged down.
    store.add(circle, artboard.id);
    store.add(square, artboard.id);
  });
  store.getHistory().clear();
  return store;
}

describe('LayersPanel sibling drag and drop', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    class ResizeObserverStub {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  async function renderFixture(): Promise<{ store: DocumentStore; source: HTMLElement; target: HTMLElement }> {
    const store = createSiblingFixture();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <LayersPanel
          store={store}
          selection={[]}
          onSelect={() => {}}
        />,
      );
    });
    const source = layerRow(container, 'Square');
    const target = layerRow(container, 'Circle');
    Object.defineProperty(target, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 0, left: 0, right: 240, bottom: 28, width: 240, height: 28 }),
    });
    return { store, source, target };
  }

  it('sets the native move contract and transfers the dragged row id on dragstart', async () => {
    const { source } = await renderFixture();
    const dataTransfer = createDataTransfer();

    await act(async () => {
      source.dispatchEvent(makeDragEvent('dragstart', dataTransfer));
    });

    expect(dataTransfer.effectAllowed).toBe('move');
    expect(dataTransfer.dropEffect).toBe('move');
    expect(dataTransfer.setDataCalls).toEqual([
      { type: 'text/plain', value: 'square' },
    ]);
  });

  it('uses a pointer drag ghost and commits the reorder without native destination events', async () => {
    const { store, source, target } = await renderFixture();
    const artboard = layerRow(container, 'Artboard');
    const panelBody = container.querySelector<HTMLElement>('.panel-body');
    if (panelBody === null) throw new Error('Layers panel body not found');

    const setRowRect = (row: HTMLElement, top: number): void => {
      Object.defineProperty(row, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({
          top,
          left: 0,
          right: 240,
          bottom: top + 28,
          width: 240,
          height: 28,
        }),
      });
    };
    setRowRect(artboard, 0);
    setRowRect(source, 28);
    setRowRect(target, 56);
    Object.defineProperty(panelBody, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 0, left: 0, right: 240, bottom: 200, width: 240, height: 200 }),
    });

    await act(async () => {
      source.dispatchEvent(makePointerEvent('pointerdown', 7, 20, 40));
    });
    await act(async () => {
      source.dispatchEvent(makePointerEvent('pointermove', 7, 20, 96));
    });

    expect(container.querySelector('.layer-drag-ghost')).not.toBeNull();
    await act(async () => {
      source.dispatchEvent(makePointerEvent('pointerup', 7, 20, 96));
    });

    expect(store.nodes.artboard?.children).toEqual(['square', 'circle']);
  });

  it('accepts a sibling dragover and advertises a move drop', async () => {
    const { source, target } = await renderFixture();
    const dataTransfer = createDataTransfer();

    await act(async () => {
      source.dispatchEvent(makeDragEvent('dragstart', dataTransfer));
    });
    const dragEnter = makeDragEvent('dragenter', dataTransfer, 26);
    await act(async () => {
      target.dispatchEvent(dragEnter);
    });
    expect(dragEnter.defaultPrevented).toBe(true);
    expect(dataTransfer.dropEffect).toBe('move');

    const dragOver = makeDragEvent('dragover', dataTransfer, 26);
    await act(async () => {
      target.dispatchEvent(dragOver);
    });

    expect(dragOver.defaultPrevented).toBe(true);
    expect(dataTransfer.dropEffect).toBe('move');
  });

  it('moves a square below a circle and preserves paint order through undo/redo', async () => {
    const { store, source, target } = await renderFixture();
    const dataTransfer = createDataTransfer();

    await act(async () => {
      source.dispatchEvent(makeDragEvent('dragstart', dataTransfer));
    });
    await act(async () => {
      // Lower quarter of Circle means "after Circle" in the topmost-first
      // panel, which must become index 0 in the back-to-front children array.
      target.dispatchEvent(makeDragEvent('dragover', dataTransfer, 26));
    });
    // A native WebView will only deliver drop after dragover accepts a move.
    // Keeping this gate makes the test cover the real no-drop failure mode.
    if (dataTransfer.dropEffect === 'move') {
      await act(async () => {
        target.dispatchEvent(makeDragEvent('drop', dataTransfer, 26));
      });
    }

    expect(store.nodes.artboard?.children).toEqual(['square', 'circle']);
    expect(
      buildDrawList(store.nodes, store.rootId, {
        camera: createCamera(),
        viewport: { width: 1000, height: 800 },
        cull: false,
      })
        .filter((command) => command.nodeId === 'square' || command.nodeId === 'circle')
        .map((command) => command.nodeId),
    ).toEqual(['square', 'circle']);

    expect(store.undo()).toBe(true);
    expect(store.nodes.artboard?.children).toEqual(['circle', 'square']);
    expect(store.redo()).toBe(true);
    expect(store.nodes.artboard?.children).toEqual(['square', 'circle']);
  });

  it('accepts dropping in the panel gap below the last sibling row', async () => {
    const { store, source, target } = await renderFixture();
    const artboard = layerRow(container, 'Artboard');
    const panelBody = container.querySelector<HTMLElement>('.panel-body');
    if (panelBody === null) throw new Error('Layers panel body not found');

    const setRowRect = (row: HTMLElement, top: number): void => {
      Object.defineProperty(row, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({
          top,
          left: 0,
          right: 240,
          bottom: top + 28,
          width: 240,
          height: 28,
        }),
      });
    };
    setRowRect(artboard, 0);
    setRowRect(source, 28);
    setRowRect(target, 56);

    const dataTransfer = createDataTransfer();
    await act(async () => {
      source.dispatchEvent(makeDragEvent('dragstart', dataTransfer));
    });
    const dragOver = makeDragEvent('dragover', dataTransfer, 96);
    await act(async () => {
      panelBody.dispatchEvent(dragOver);
    });
    expect(dragOver.defaultPrevented).toBe(true);
    expect(dataTransfer.dropEffect).toBe('move');

    await act(async () => {
      panelBody.dispatchEvent(makeDragEvent('drop', dataTransfer, 96));
    });

    expect(store.nodes.artboard?.children).toEqual(['square', 'circle']);
  });

  it('uses the final dragend position when WebView2 sends no destination events', async () => {
    const { store, source, target } = await renderFixture();
    const artboard = layerRow(container, 'Artboard');
    const panelBody = container.querySelector<HTMLElement>('.panel-body');
    if (panelBody === null) throw new Error('Layers panel body not found');

    const setRowRect = (row: HTMLElement, top: number): void => {
      Object.defineProperty(row, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({
          top,
          left: 0,
          right: 240,
          bottom: top + 28,
          width: 240,
          height: 28,
        }),
      });
    };
    setRowRect(artboard, 0);
    setRowRect(source, 28);
    setRowRect(target, 56);
    Object.defineProperty(panelBody, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 0, left: 0, right: 240, bottom: 200, width: 240, height: 200 }),
    });

    const dataTransfer = createDataTransfer();
    await act(async () => {
      source.dispatchEvent(makeDragEvent('dragstart', dataTransfer));
    });
    await act(async () => {
      // Matches the observed WebView2 sequence: dragstart followed directly
      // by dragend, with the pointer below the last sibling row.
      source.dispatchEvent(makeDragEvent('dragend', dataTransfer, 96));
    });

    expect(store.nodes.artboard?.children).toEqual(['square', 'circle']);
  });
});

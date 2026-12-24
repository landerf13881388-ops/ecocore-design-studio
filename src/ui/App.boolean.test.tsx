// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDemoStore } from '../app/demo';
import { DocumentStore, createEllipse, createRect, hitPath, type PathNode } from '../engine';
import { EditorShell } from './EditorShell';

type StudioDebug = {
  readonly store: DocumentStore;
  readonly getSelection: () => readonly string[];
};

let container: HTMLDivElement;
let root: Root;

beforeAll(() => {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
  HTMLCanvasElement.prototype.getContext = () => null;
});

beforeEach(async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<EditorShell session={createDemoStore()} />));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await act(async () => root.unmount());
  container.remove();
});

function debug(): StudioDebug {
  const value = (window as unknown as { __studio?: StudioDebug }).__studio;
  if (value === undefined) throw new Error('expected the development Studio debug hook');
  return value;
}

function rowFor(name: string): HTMLElement {
  const row = [...container.querySelectorAll<HTMLElement>('.layer-row')].find(
    (candidate) => candidate.querySelector('.layer-name')?.textContent === name,
  );
  if (row === undefined) throw new Error(`layer row not found: ${name}`);
  return row;
}

async function selectRows(firstName: string, secondName: string): Promise<void> {
  // Ctrl+click (the layers-panel standard for picking individuals) preserves
  // CLICK order in the selection. Shift+click is range-select now and always
  // yields visual (topmost-first) order, which would flip Subtract's base.
  await act(async () => {
    rowFor(firstName).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    rowFor(secondName).dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
  });
}

describe('Boolean App integration', () => {
  it('executes Subtract from the Inspector and produces a hit-testable PathNode', async () => {
    const { store } = debug();
    await act(async () => {
      store.add(createRect({ id: 'ui-outer', name: 'UI outer', size: { width: 100, height: 100 } }), store.rootId);
      store.add(
        createEllipse({
          id: 'ui-inner',
          name: 'UI inner',
          size: { width: 40, height: 40 },
          position: { x: 30, y: 30 },
        }),
        store.rootId,
      );
    });
    const beforeDepth = store.getHistory().depth;

    await selectRows('UI outer', 'UI inner');
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Subtract selection"]');
    expect(button?.disabled).toBe(false);

    await act(async () => button?.click());

    const output = Object.values(store.nodes).find(
      (node): node is PathNode => node.type === 'path' && node.name === 'Subtract result',
    );
    if (output === undefined) throw new Error('expected the UI Boolean output');
    expect(store.getNode('ui-outer')).toBeUndefined();
    expect(store.getNode('ui-inner')).toBeUndefined();
    expect(output.contours).toHaveLength(2);
    expect(hitPath(output, { x: 10, y: 10 })).toBe(true);
    expect(hitPath(output, { x: 50, y: 50 })).toBe(false);
    expect(store.getHistory().depth).toBe(beforeDepth + 1);
  });

  it('shows an Intersect empty-result notice without mutating the document', async () => {
    const { store } = debug();
    await act(async () => {
      store.add(createRect({ id: 'ui-left', name: 'UI left', size: { width: 40, height: 40 } }), store.rootId);
      store.add(
        createRect({
          id: 'ui-right',
          name: 'UI right',
          size: { width: 40, height: 40 },
          position: { x: 200, y: 0 },
        }),
        store.rootId,
      );
    });
    await selectRows('UI left', 'UI right');
    const before = store.document;
    const beforeDepth = store.getHistory().depth;
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Intersect selection"]');

    await act(async () => button?.click());

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('empty result');
    expect(store.document).toEqual(before);
    expect(store.getHistory().depth).toBe(beforeDepth);
    expect(store.getNode('ui-left')).toBeDefined();
    expect(store.getNode('ui-right')).toBeDefined();
  });

  it('executes stroked Boolean without native confirm and notifies via toast', async () => {
    const { store } = debug();
    await act(async () => {
      store.add(
        createRect({
          id: 'ui-stroked',
          name: 'UI stroked',
          strokes: [{ color: '#111111', width: 4, align: 'center' }],
        }),
        store.rootId,
      );
      store.add(createRect({ id: 'ui-peer', name: 'UI peer', position: { x: 20, y: 20 } }), store.rootId);
    });
    await selectRows('UI stroked', 'UI peer');
    const confirmation = vi.spyOn(window, 'confirm');

    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Union selection"]');
    expect(button?.disabled).toBe(false);
    await act(async () => button?.click());

    expect(confirmation).not.toHaveBeenCalled();
    expect(store.getNode('ui-stroked')).toBeUndefined();
    expect(store.getNode('ui-peer')).toBeUndefined();
    expect(container.textContent).toContain('Boolean uses fill geometry');
  });
});

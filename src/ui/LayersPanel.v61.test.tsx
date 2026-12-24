// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  createFrame,
  createGroup,
  createRect,
  DocumentStore,
  groupSelection,
} from '../engine';
import { LayersPanel } from './LayersPanel';

beforeAll(() => {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
});

function rowNames(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLElement>('.layer-row .layer-name')].map(
    (el) => el.textContent ?? '',
  );
}

function rowByName(container: HTMLElement, name: string): HTMLElement {
  const row = [...container.querySelectorAll<HTMLElement>('.layer-row')].find(
    (el) => el.querySelector('.layer-name')?.textContent === name,
  );
  if (row === undefined) throw new Error(`Row not found: ${name}`);
  return row;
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

describe('v61.0 LayersPanel reactivity, cross-parent drag, search & keyboard nav', () => {
  let container: HTMLDivElement;
  let root: Root;

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  function seedStore(): DocumentStore {
    const store = new DocumentStore();
    store.transact('Seed layers', () => {
      store.add(createFrame({ id: 'ab', name: 'Artboard', isArtboard: true }), store.rootId);
      store.add(createRect({ id: 'bottom', name: 'Bottom', position: { x: 10, y: 10 } }), 'ab');
      store.add(createRect({ id: 'middle', name: 'Middle', position: { x: 60, y: 60 } }), 'ab');
      store.add(createRect({ id: 'top', name: 'Top', position: { x: 120, y: 120 } }), 'ab');
    });
    store.getHistory().clear();
    return store;
  }

  it('immediately re-renders when layers reorder inside an artboard (fixes stale structureKey bug)', async () => {
    const store = seedStore();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(<LayersPanel store={store} selection={[]} onSelect={() => {}} />);
    });

    // Visual order is topmost-first: Artboard, Top, Middle, Bottom.
    expect(rowNames(container)).toEqual(['Artboard', 'Top', 'Middle', 'Bottom']);

    // Reorder `bottom` to front inside `ab` — root.children & node count did NOT change!
    await act(async () => {
      store.reorder('bottom', 2, 'Bring to front');
    });
    expect(rowNames(container)).toEqual(['Artboard', 'Bottom', 'Top', 'Middle']);

    // Undo restores the visual order immediately.
    await act(async () => {
      store.undo();
    });
    expect(rowNames(container)).toEqual(['Artboard', 'Top', 'Middle', 'Bottom']);
  });

  it('supports dragging a child OUT of a Group to sit above an outer sibling and auto-dissolves emptied Group', async () => {
    const store = new DocumentStore();
    let gid = '';
    store.transact('Seed group', () => {
      store.add(createFrame({ id: 'ab', name: 'Artboard', isArtboard: true }), store.rootId);
      store.add(createRect({ id: 'outside', name: 'Outside', position: { x: 10, y: 10 } }), 'ab');
      store.add(createRect({ id: 'c1', name: 'Child 1', position: { x: 100, y: 100 } }), 'ab');
      store.add(createRect({ id: 'c2', name: 'Child 2', position: { x: 200, y: 100 } }), 'ab');
      gid = groupSelection(store, ['c1', 'c2'], 'Card Group')!;
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(<LayersPanel store={store} selection={['c1', 'c2']} onSelect={() => {}} />);
    });

    const assignRects = (): void => {
      const all = [...container.querySelectorAll<HTMLElement>('.layer-row')];
      all.forEach((row, index) => {
        Object.defineProperty(row, 'getBoundingClientRect', {
          configurable: true,
          value: () => ({
            top: index * 28,
            left: 0,
            right: 240,
            bottom: (index + 1) * 28,
            width: 240,
            height: 28,
          }),
        });
      });
    };
    assignRects();

    // Drag both selected children (`c1`, `c2`) OUT of `Card Group` onto top quarter of `Outside`.
    const c1Row = rowByName(container, 'Child 1');
    const outsideRow = rowByName(container, 'Outside');
    const outsideTop = outsideRow.getBoundingClientRect().top;

    await act(async () => {
      c1Row.dispatchEvent(makePointerEvent('pointerdown', 1, 20, c1Row.getBoundingClientRect().top + 14));
    });
    await act(async () => {
      c1Row.dispatchEvent(makePointerEvent('pointermove', 1, 20, outsideTop + 4));
    });
    // Multi-drag ghost displays exact count.
    expect(container.querySelector('.layer-drag-ghost')?.textContent).toBe('2 layers');

    await act(async () => {
      c1Row.dispatchEvent(makePointerEvent('pointerup', 1, 20, outsideTop + 4));
    });

    // Both children moved out to `ab`, and emptied `Card Group` auto-dissolved!
    expect(store.getNode(gid)).toBeUndefined();
    expect(store.require('c1').parent).toBe('ab');
    expect(store.require('c2').parent).toBe('ab');
    expect(rowNames(container)).not.toContain('Card Group');
  });

  it('auto-expands a collapsed group when its child is selected externally and highlights descendants of selected group', async () => {
    const store = new DocumentStore();
    store.transact('Seed collapsed group', () => {
      store.add(createFrame({ id: 'ab', name: 'Artboard', isArtboard: true }), store.rootId);
      store.add(createGroup({ id: 'g', name: 'Hero Group' }), 'ab');
      store.add(createRect({ id: 'child', name: 'Inner Card' }), 'g');
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(<LayersPanel store={store} selection={['g']} onSelect={() => {}} />);
    });

    // Selecting group tints its child with `is-ancestor-selected`.
    expect(rowByName(container, 'Inner Card').classList.contains('is-ancestor-selected')).toBe(true);

    // Collapse Hero Group.
    const collapseBtn = rowByName(container, 'Hero Group').querySelector<HTMLButtonElement>(
      'button[aria-label="Collapse Hero Group"]',
    );
    await act(async () => {
      collapseBtn?.click();
    });
    expect(rowNames(container)).not.toContain('Inner Card');

    // Selecting `child` from Canvas auto-expands `Hero Group`!
    await act(async () => {
      root.render(<LayersPanel store={store} selection={['child']} onSelect={() => {}} />);
    });
    expect(rowNames(container)).toContain('Inner Card');
    expect(rowByName(container, 'Inner Card').classList.contains('is-selected')).toBe(true);
  });

  it('filters layers by search query, collapses/expands all, and navigates with keyboard arrows', async () => {
    const store = seedStore();
    let currentSelection: string[] = ['top'];
    const rerender = async () => {
      await act(async () => {
        root.render(
          <LayersPanel
            store={store}
            selection={currentSelection}
            onSelect={(id, additive) => {
              currentSelection = additive ? [...currentSelection, id] : [id];
            }}
            onSelectRange={(ids) => {
              currentSelection = [...ids];
            }}
          />,
        );
      });
    };

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await rerender();

    // Keyboard ArrowDown moves selection from Top -> Middle.
    const body = container.querySelector<HTMLElement>('.panel-body')!;
    await act(async () => {
      body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowDown' }));
    });
    expect(currentSelection).toEqual(['middle']);

    // Search filter narrows rows while keeping Artboard breadcrumb.
    const search = container.querySelector<HTMLInputElement>('.layers-search-input')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(search, 'Middle');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(rowNames(container)).toEqual(['Artboard', 'Middle']);

    // Clear search button restores full tree.
    const clearBtn = container.querySelector<HTMLButtonElement>('.layers-search-clear')!;
    await act(async () => {
      clearBtn.click();
    });
    expect(rowNames(container)).toEqual(['Artboard', 'Top', 'Middle', 'Bottom']);

    // Collapse all button collapses Artboard.
    const collapseAllBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Collapse all layers"]',
    )!;
    await act(async () => {
      collapseAllBtn.click();
    });
    expect(rowNames(container)).toEqual(['Artboard']);
  });
});

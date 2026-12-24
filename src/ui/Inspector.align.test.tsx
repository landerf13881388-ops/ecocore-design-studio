// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createFrame,
  createRect,
  DocumentStore,
  type AlignmentOperation,
  type SpacingAxis,
} from '../engine';
import { Inspector } from './Inspector';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

/** React-controlled inputs ignore direct value writes; go through the setter. */
function setDomValue(element: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(element),
    'value',
  )?.set;
  if (setter === undefined) throw new Error('DOM value setter is unavailable');
  setter.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

interface InspectorHarness {
  readonly alignCalls: AlignmentOperation[];
  readonly spacingCalls: { axis: SpacingAxis; gap: number }[];
}

async function renderInspector(
  store: DocumentStore,
  selection: readonly string[],
): Promise<InspectorHarness> {
  const harness: InspectorHarness = { alignCalls: [], spacingCalls: [] };
  await act(async () => {
    root.render(
      <Inspector
        store={store}
        selection={selection}
        onDelete={() => {}}
        onAlign={(operation) => harness.alignCalls.push(operation)}
        onSetSpacing={(axis, gap) => harness.spacingCalls.push({ axis, gap })}
        onCreateInstance={() => {}}
        onResetInstanceOverrides={() => {}}
        onSyncInstanceStructure={() => {}}
      />,
    );
  });
  return harness;
}

describe('Inspector alignment', () => {
  it('offers the align row for a lone layer inside a frame and delegates it', async () => {
    const store = new DocumentStore();
    const frame = store.add(createFrame({ size: { width: 400, height: 300 } }), store.rootId);
    const rect = store.add(
      createRect({ position: { x: 50, y: 40 }, size: { width: 40, height: 30 } }),
      frame.id,
    );
    const { alignCalls } = await renderInspector(store, [rect.id]);

    const grid = container.querySelector('[aria-label="Align in parent"]');
    expect(grid).not.toBeNull();
    // Distribute has no meaning for a lone layer; align does.
    expect(
      container.querySelector<HTMLButtonElement>(
        'button[aria-label="Distribute horizontal spacing"]',
      ),
    ).toBeNull();
    // The "… in parent" suffix keeps these distinct from the text section's
    // own "Align left" (text alignment) buttons.
    const left = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Align left in parent"]',
    );
    expect(left?.disabled).toBe(false);

    await act(async () => left?.click());
    expect(alignCalls).toEqual(['align-left']);
  });

  it('hides the align row for a layer floating on the document root', async () => {
    const store = new DocumentStore();
    const rect = store.add(createRect(), store.rootId);
    await renderInspector(store, [rect.id]);
    expect(container.querySelector('[aria-label="Align in parent"]')).toBeNull();
  });

  it('shows the common gap and commits a typed spacing on Enter', async () => {
    const store = new DocumentStore();
    const frame = store.add(createFrame({ size: { width: 600, height: 300 } }), store.rootId);
    const a = store.add(
      createRect({ position: { x: 20, y: 40 }, size: { width: 40, height: 30 } }),
      frame.id,
    );
    const b = store.add(
      createRect({ position: { x: 120, y: 40 }, size: { width: 40, height: 30 } }),
      frame.id,
    );
    const { spacingCalls } = await renderInspector(store, [a.id, b.id]);

    const field = container.querySelector<HTMLInputElement>(
      'input[aria-label="Horizontal spacing"]',
    );
    expect(field).not.toBeNull();
    // The two rects sit 60px apart — the field reads the live gap.
    expect(field?.value).toBe('60');
    // No placeholder when the gap is uniform (jsdom reads an absent
    // placeholder as an empty string).
    expect(field?.placeholder).toBe('');

    await act(async () => {
      setDomValue(field!, '24');
    });
    await act(async () => {
      field!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
    });
    expect(spacingCalls).toEqual([{ axis: 'horizontal', gap: 24 }]);
  });

  it('marks mixed gaps with an empty Mixed placeholder', async () => {
    const store = new DocumentStore();
    const frame = store.add(createFrame({ size: { width: 600, height: 300 } }), store.rootId);
    const a = store.add(
      createRect({ position: { x: 20, y: 40 }, size: { width: 40, height: 30 } }),
      frame.id,
    );
    const b = store.add(
      createRect({ position: { x: 120, y: 40 }, size: { width: 40, height: 30 } }),
      frame.id,
    );
    const c = store.add(
      createRect({ position: { x: 260, y: 40 }, size: { width: 40, height: 30 } }),
      frame.id,
    );
    await renderInspector(store, [a.id, b.id, c.id]);

    const horizontal = container.querySelector<HTMLInputElement>(
      'input[aria-label="Horizontal spacing"]',
    );
    expect(horizontal?.value).toBe('');
    expect(horizontal?.placeholder).toBe('Mixed');
    // The three rects share one row, so every vertical gap is the full
    // overlap (40 − 70 = −30) — uniform, and therefore readable.
    const vertical = container.querySelector<HTMLInputElement>(
      'input[aria-label="Vertical spacing"]',
    );
    expect(vertical?.value).toBe('-30');
  });
});

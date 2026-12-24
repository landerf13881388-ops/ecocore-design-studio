// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRect, DocumentStore } from '../engine';
import { NumberField, MixedNumberField, ScrubBatchContext, useScrubTransactions } from './fields';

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

/**
 * A minimal host that provides the scrub batch context around a NumberField,
 * the way the Inspector does — so history batching is exercised for real.
 */
function ScrubHost({
  store,
  children,
}: {
  store: DocumentStore;
  children: React.ReactNode;
}) {
  const batch = useScrubTransactions(store);
  return <ScrubBatchContext.Provider value={batch}>{children}</ScrubBatchContext.Provider>;
}

function pointerEvent(type: string, opts: { clientY?: number; shiftKey?: boolean; altKey?: boolean } = {}): MouseEvent {
  return new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientY: opts.clientY ?? 0,
    clientX: 50,
    shiftKey: opts.shiftKey ?? false,
    altKey: opts.altKey ?? false,
  });
}

async function renderNumberField(
  props: Parameters<typeof NumberField>[0],
  store?: DocumentStore,
): Promise<HTMLInputElement> {
  await act(async () => {
    const tree = <NumberField {...props} />;
    root.render(store === undefined ? tree : <ScrubHost store={store}>{tree}</ScrubHost>);
  });
  const input = container.querySelector<HTMLInputElement>('.paint-num-input');
  if (input === null) throw new Error('field did not render');
  return input;
}

function scrubFrom(field: HTMLElement, startY: number, endY: number, opts: { shiftKey?: boolean; altKey?: boolean } = {}): void {
  field.dispatchEvent(pointerEvent('pointerdown', { clientY: startY }));
  window.dispatchEvent(pointerEvent('pointermove', { clientY: (startY + endY) / 2 }));
  window.dispatchEvent(pointerEvent('pointermove', { clientY: endY, ...opts }));
  window.dispatchEvent(pointerEvent('pointerup', { clientY: endY }));
}

describe('NumberField scrub drag', () => {
  it('dragging UP increases the value by the travelled pixels (1 unit/px)', async () => {
    const onCommit = vi.fn();
    const input = await renderNumberField({
      value: 100,
      label: 'Position X',
      min: 0,
      max: 1000000,
      onCommit,
    });
    const pill = input.closest<HTMLElement>('.paint-num');
    expect(pill).not.toBeNull();
    scrubFrom(pill!, 200, 150); // 50px up
    expect(onCommit).toHaveBeenCalled();
    const last = onCommit.mock.calls.at(-1)?.[0] as number;
    expect(last).toBe(150);
  });

  it('dragging DOWN decreases the value', async () => {
    const onCommit = vi.fn();
    const input = await renderNumberField({ value: 100, label: 'Position Y', min: 0, max: 1000, onCommit });
    scrubFrom(input.closest<HTMLElement>('.paint-num')!, 100, 140); // 40px down
    expect((onCommit.mock.calls.at(-1)?.[0] as number)).toBe(60);
  });

  it('clamps into [min, max] while scrubbing', async () => {
    const onCommit = vi.fn();
    const input = await renderNumberField({ value: 5, label: 'Amount', min: 0, max: 100, onCommit });
    scrubFrom(input.closest<HTMLElement>('.paint-num')!, 100, 400); // 300px down
    for (const call of onCommit.mock.calls) expect(call[0] as number).toBeGreaterThanOrEqual(0);
    expect((onCommit.mock.calls.at(-1)?.[0] as number)).toBe(0);
  });

  it('Shift multiplies the speed by 10', async () => {
    const onCommit = vi.fn();
    const input = await renderNumberField({ value: 0, label: 'Width', min: 0, max: 100000, onCommit });
    scrubFrom(input.closest<HTMLElement>('.paint-num')!, 100, 50, { shiftKey: true }); // 50px up ×10
    expect((onCommit.mock.calls.at(-1)?.[0] as number)).toBe(500);
  });

  it('Alt makes the drag fine-grained (a tenth per pixel)', async () => {
    const fine = vi.fn();
    const input = await renderNumberField({ value: 0, label: 'Radius', min: 0, max: 100000, onCommit: fine });
    scrubFrom(input.closest<HTMLElement>('.paint-num')!, 100, 90, { altKey: true }); // 10px up ×0.1
    expect((fine.mock.calls.at(-1)?.[0] as number)).toBe(1);
  });

  it('a click without travel focuses and selects the input instead of scrubbing', async () => {
    const onCommit = vi.fn();
    const input = await renderNumberField({ value: 42, label: 'Corner radius', min: 0, max: 100, onCommit });
    const pill = input.closest<HTMLElement>('.paint-num')!;
    pill.dispatchEvent(pointerEvent('pointerdown', { clientY: 100 }));
    window.dispatchEvent(pointerEvent('pointermove', { clientY: 101 })); // below threshold
    window.dispatchEvent(pointerEvent('pointerup', { clientY: 101 }));
    expect(onCommit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  it('commits through one store transaction per gesture — a single undo entry', async () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'r' }), store.rootId);

    /** Undo-everything-then-redo: counts entries without losing state. */
    const undoDepth = (): number => {
      let count = 0;
      while (store.canUndo) {
        store.undo();
        count += 1;
      }
      for (let i = 0; i < count; i += 1) store.redo();
      return count;
    };

    const depthBefore = undoDepth();
    const input = await renderNumberField(
      {
        value: 10,
        label: 'Position X',
        scrubLabel: 'Move',
        min: 0,
        max: 1000000,
        onCommit: (value) => store.update(rect.id, { position: { x: value, y: 0 } }, 'Move'),
      },
      store,
    );
    scrubFrom(input.closest<HTMLElement>('.paint-num')!, 100, 40); // several ticks, one gesture
    expect(store.getNode(rect.id)?.position.x).toBe(70);
    // One scrub gesture — one new entry, not one per pointermove.
    expect(undoDepth()).toBe(depthBefore + 1);
    expect(store.undoLabel).toBe('Move');
    store.undo();
    expect(store.getNode(rect.id)?.position.x).toBe(0);
  });
});

describe('MixedNumberField scrub drag', () => {
  it('scrubs a Mixed (null) field from zero and applies the absolute value', async () => {
    const onCommit = vi.fn();
    await act(async () => {
      root.render(
        <MixedNumberField value={null} label="Fill opacity" suffix="%" min={0} max={100} onCommit={onCommit} />,
      );
    });
    const input = container.querySelector<HTMLInputElement>('.paint-num-input');
    expect(input).not.toBeNull();
    scrubFrom(input!.closest<HTMLElement>('.paint-num')!, 100, 70); // 30px up
    expect((onCommit.mock.calls.at(-1)?.[0] as number)).toBe(30);
  });

  it('scrubs the common value of a shared field at the step\'s own speed', async () => {
    const onCommit = vi.fn();
    await act(async () => {
      root.render(
        <MixedNumberField value={8} label="Stroke width" suffix="px" min={0.1} max={200} step={0.5} onCommit={onCommit} />,
      );
    });
    const input = container.querySelector<HTMLInputElement>('.paint-num-input');
    scrubFrom(input!.closest<HTMLElement>('.paint-num')!, 100, 82); // 18px up × 0.5/px
    expect((onCommit.mock.calls.at(-1)?.[0] as number)).toBe(17);
  });
});

// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFrame, createRect, DocumentStore } from '../engine';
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

async function renderInspector(store: DocumentStore, selection: readonly string[]) {
  await act(async () => {
    root.render(
      <Inspector
        store={store}
        selection={selection}
        onDelete={() => {}}
        onAlign={() => {}}
        onCreateInstance={() => {}}
        onResetInstanceOverrides={() => {}}
        onSyncInstanceStructure={() => {}}
      />,
    );
  });
}

function setupRow(overrides: {
  readonly width?: number;
  readonly childWidths?: readonly number[];
  readonly primaryAlign?: string;
}) {
  const store = new DocumentStore();
  const frame = store.add(
    createFrame({
      id: 'row',
      name: 'Row',
      size: { width: overrides.width ?? 400, height: 120 },
      layoutMode: 'horizontal',
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'fixed',
      ...(overrides.primaryAlign === undefined
        ? {}
        : { primaryAxisAlignItems: overrides.primaryAlign as 'start' }),
      padding: [0, 0, 0, 0],
      itemSpacing: 0,
    }),
    store.rootId,
  );
  const childIds = (overrides.childWidths ?? [100, 100]).map((w, i) =>
    store.add(createRect({ id: `c${i}`, size: { width: w, height: 40 } }), frame.id).id,
  );
  return { store, frame, childIds };
}

describe('Inspector Auto Layout v53.1 UX fixes', () => {
  it('provides a sticky Design/Prototype split with Auto Layout directly in Design', async () => {
    const { store, frame } = setupRow({});
    await renderInspector(store, [frame.id]);
    const design = container.querySelector<HTMLButtonElement>('button[role="tab"][aria-selected="true"]');
    const prototype = container.querySelector<HTMLButtonElement>('button[role="tab"]:nth-of-type(2)');
    expect(design?.textContent).toContain('Design');
    expect(prototype?.textContent).toContain('Prototype');
    expect(container.querySelector('.autolayout-section')).not.toBeNull();

    await act(async () => prototype?.click());
    expect(prototype?.getAttribute('aria-selected')).toBe('true');
    await act(async () => {
      store.update(frame.id, { itemSpacing: 24 }, 'Change item spacing');
    });
    expect(prototype?.getAttribute('aria-selected')).toBe('true');
  });

  it('shows an explicit mixed Auto Layout state for multi-selection', async () => {
    const { store, frame, childIds } = setupRow({});
    await renderInspector(store, [frame.id, childIds[0]!]);
    expect(container.querySelector('[aria-label="Mixed Auto Layout selection"]')).not.toBeNull();
    expect(container.textContent).toContain('Mixed layout states');
    expect(container.textContent).toContain('1 container');
    expect(container.textContent).toContain('1 in flow');
  });

  it('reports containers, in-flow, absolute, and ordinary nodes in a mixed selection', async () => {
    const store = new DocumentStore();
    const frame = store.add(
      createFrame({ layoutMode: 'horizontal', size: { width: 320, height: 120 } }),
      store.rootId,
    );
    const inFlow = store.add(createRect({ name: 'In flow' }), frame.id);
    store.add(
      createRect({ name: 'Absolute', layoutPositioning: 'absolute' }),
      frame.id,
    );
    const ordinary = store.add(createRect({ name: 'Ordinary' }), store.rootId);
    await renderInspector(store, [frame.id, inFlow.id, store.nodes[frame.id]!.children[1]!, ordinary.id]);
    const status = container.querySelector('[aria-label="Mixed Auto Layout selection"]');
    expect(status?.textContent).toContain('1 container');
    expect(status?.textContent).toContain('1 in flow');
    expect(status?.textContent).toContain('1 absolute');
    expect(status?.textContent).toContain('1 ordinary');
    expect(status?.textContent).toContain('Mixed layout states');
  });

  it('shows read-only X/Y for an in-flow child instead of a lying field (P0-1)', async () => {
    const { store, childIds } = setupRow({});
    await renderInspector(store, [childIds[0]!]);

    const x = container.querySelector<HTMLInputElement>('input[aria-label="Position X"]');
    const y = container.querySelector<HTMLInputElement>('input[aria-label="Position Y"]');
    const w = container.querySelector<HTMLInputElement>('input[aria-label="Width"]');
    expect(x?.disabled).toBe(true);
    expect(y?.disabled).toBe(true);
    // Size stays editable — sizing mode is still meaningful in flow.
    expect(w?.disabled).toBe(false);
    expect(container.textContent).toContain('Position follows the parent container layout.');
  });

  it('keeps X/Y editable for an absolute child and for a plain frame child', async () => {
    const store = new DocumentStore();
    const plainFrame = store.add(createFrame({ size: { width: 400, height: 300 } }), store.rootId);
    const rect = store.add(
      createRect({ position: { x: 50, y: 40 }, size: { width: 40, height: 30 } }),
      plainFrame.id,
    );
    await renderInspector(store, [rect.id]);
    const x = container.querySelector<HTMLInputElement>('input[aria-label="Position X"]');
    expect(x?.disabled).toBe(false);
  });

  it('hides the parent-align section for an in-flow child (P0-3)', async () => {
    const { store, childIds } = setupRow({});
    await renderInspector(store, [childIds[0]!]);
    expect(container.querySelector('[aria-label="Align in parent"]')).toBeNull();
  });

  it('hides the wrap upsell for an in-flow child (P1)', async () => {
    const { store, childIds } = setupRow({});
    await renderInspector(store, [childIds[0]!]);
    expect(container.querySelector('[aria-label="Convert to Auto Layout container"]')).toBeNull();
  });

  it('keeps the wrap upsell for a top-level layer', async () => {
    const store = new DocumentStore();
    const rect = store.add(createRect(), store.rootId);
    await renderInspector(store, [rect.id]);
    expect(
      container.querySelector('[aria-label="Convert to Auto Layout container"]'),
    ).not.toBeNull();
  });

  it('alignment icon rows show the REAL state and clicking left exits space-between (P0-2)', async () => {
    const { store, frame } = setupRow({ primaryAlign: 'space-between' });
    await renderInspector(store, [frame.id]);

    const space = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Distribute space-between"]',
    );
    const center = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Align top center"]',
    );
    expect(space?.getAttribute('aria-pressed')).toBe('true');
    // No fake "center looks active" mapping while space-between is on.
    expect(center?.getAttribute('aria-pressed')).toBe('false');

    const left = container.querySelector<HTMLButtonElement>('button[aria-label="Align top left"]');
    expect(left).not.toBeNull();
    await act(async () => left?.click());
    expect(
      (store.require(frame.id) as unknown as { primaryAxisAlignItems?: string })
        .primaryAxisAlignItems,
    ).toBe('start');
    expect(space?.getAttribute('aria-pressed')).toBe('false');
    expect(left?.getAttribute('aria-pressed')).toBe('true');
  });

  it('cross-axis stretch toggles on and off', async () => {
    const { store, frame } = setupRow({});
    await renderInspector(store, [frame.id]);
    const stretch = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Stretch items across cross axis"]',
    );
    expect(stretch?.getAttribute('aria-pressed')).toBe('false');
    await act(async () => stretch?.click());
    expect(
      (store.require(frame.id) as unknown as { counterAxisAlignItems?: string })
        .counterAxisAlignItems,
    ).toBe('stretch');
    await act(async () => stretch?.click());
    expect(
      (store.require(frame.id) as unknown as { counterAxisAlignItems?: string })
        .counterAxisAlignItems,
    ).toBe('start');
  });

  it('warns when the content overflows the container (P0-4)', async () => {
    const { store, frame } = setupRow({ width: 150, childWidths: [100, 100] });
    await renderInspector(store, [frame.id]);
    const status = container.querySelector('[role="status"]');
    expect(status?.textContent).toContain('overflows');
  });

  it('shows no overflow warning when the content fits', async () => {
    const { store, frame } = setupRow({ width: 400, childWidths: [100, 100] });
    await renderInspector(store, [frame.id]);
    const status = container.querySelector('.autolayout-overflow-warning');
    expect(status).toBeNull();
  });

  it('add-item inserts a neutral placeholder, not a random colour (P2)', async () => {
    const { store, frame } = setupRow({});
    await renderInspector(store, [frame.id]);
    const add = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Add child item to Auto Layout container"]',
    );
    const before = store.nodes[frame.id]!.children.length;
    await act(async () => add?.click());
    const after = store.nodes[frame.id]!;
    expect(after.children.length).toBe(before + 1);
    const item = store.nodes[after.children[after.children.length - 1]!]!;
    const fill = (item as unknown as { fills: Array<{ color: string }> }).fills[0]!;
    expect(fill.color).toBe('#94A3B8');
  });

  it('sizing segs live under the W/H fields and write fill (P1)', async () => {
    const { store, childIds } = setupRow({});
    await renderInspector(store, [childIds[0]!]);

    const hSeg = container.querySelector('[aria-label="Horizontal sizing"]');
    expect(hSeg).not.toBeNull();
    const fillBtn = [...hSeg!.querySelectorAll('button')].find(
      (b) => b.textContent === 'Fill',
    ) as HTMLButtonElement | undefined;
    expect(fillBtn).not.toBeUndefined();
    await act(async () => fillBtn?.click());
    expect(
      (store.require(childIds[0]!) as unknown as { layoutSizingHorizontal?: string })
        .layoutSizingHorizontal,
    ).toBe('fill');
  });

  it('container width/height sizing rows no longer exist in the Auto Layout section (P1)', async () => {
    const { store, frame } = setupRow({});
    await renderInspector(store, [frame.id]);
    expect(container.querySelector('[aria-label="Container horizontal sizing"]')).toBeNull();
    expect(container.querySelector('[aria-label="Container vertical sizing"]')).toBeNull();
    // The single unified home:
    expect(container.querySelector('[aria-label="Horizontal sizing"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Vertical sizing"]')).not.toBeNull();
  });

  it('the gap and padding preset chip rows are gone (P1)', async () => {
    const { store, frame } = setupRow({});
    await renderInspector(store, [frame.id]);
    expect(container.querySelector('[aria-label="Quick gap presets"]')).toBeNull();
    expect(container.querySelector('[aria-label="Quick padding presets"]')).toBeNull();
    // The gap field itself stays.
    expect(container.querySelector('input[aria-label="Item spacing"]')).not.toBeNull();
  });

  it('batches each typed layout field into one undo step and commits on blur', async () => {
    const { store, frame } = setupRow({});
    store.update(
      frame.id,
      { layoutMode: 'wrap', counterAxisSpacing: 0 },
      'Prepare wrapped layout fields',
    );
    await renderInspector(store, [frame.id]);
    const layout = container.querySelector<HTMLButtonElement>('button[role="tab"]:nth-of-type(2)');
    await act(async () => layout?.click());

    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (valueSetter === undefined) throw new Error('native input value setter is unavailable');
    const edits: readonly [string, string][] = [
      ['Min width', '140'],
      ['Max width', '420'],
      ['Min height', '90'],
      ['Max height', '280'],
      ['Item spacing', '12'],
      ['Counter axis spacing', '7'],
      ['Padding top', '8'],
      ['Padding right', '9'],
      ['Padding bottom', '10'],
      ['Padding left', '11'],
    ];
    for (const [label, next] of edits) {
      const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
      if (input === null) throw new Error(`${label} field did not render`);
      const beforeDepth = store.getHistory().depth;
      await act(async () => {
        input.focus();
        valueSetter.call(input, next);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      // The focused field keeps the outer transaction open while the value
      // streams through React; it must not create one undo entry per input.
      expect(store.getHistory().depth).toBe(beforeDepth);
      await act(async () => {
        if (label === 'Item spacing') {
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        } else {
          input.blur();
        }
      });
      expect(store.getHistory().depth).toBe(beforeDepth + 1);
      expect(store.hasOpenTransaction).toBe(false);
    }
  });

  it('coalesces consecutive typing in Min/Max width & height into one undo entry and cancels on Escape', async () => {
    const { store, frame } = setupRow({});
    await renderInspector(store, [frame.id]);
    const layout = container.querySelector<HTMLButtonElement>('button[role="tab"]:nth-of-type(2)');
    await act(async () => layout?.click());

    const minWInput = container.querySelector<HTMLInputElement>('input[aria-label="Min width"]');
    const maxWInput = container.querySelector<HTMLInputElement>('input[aria-label="Max width"]');
    if (minWInput === null || maxWInput === null) throw new Error('Min/Max width fields did not render');
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (valueSetter === undefined) throw new Error('native input value setter is unavailable');

    const initialDepth = store.getHistory().depth;
    // Type two consecutive values while focused -> must produce ONE history entry on blur
    await act(async () => {
      minWInput.focus();
      valueSetter.call(minWInput, '120');
      minWInput.dispatchEvent(new Event('input', { bubbles: true }));
      valueSetter.call(minWInput, '180');
      minWInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(store.getHistory().depth).toBe(initialDepth);
    expect(store.require(frame.id).minWidth).toBe(180);

    await act(async () => {
      minWInput.blur();
    });
    expect(store.getHistory().depth).toBe(initialDepth + 1);
    expect(store.hasOpenTransaction).toBe(false);

    // Focus again, type a new value, then press Escape -> must cancel and revert to 180 without adding history
    await act(async () => {
      minWInput.focus();
      valueSetter.call(minWInput, '260');
      minWInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(store.require(frame.id).minWidth).toBe(260);

    await act(async () => {
      minWInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(store.getHistory().depth).toBe(initialDepth + 1);
    expect(store.hasOpenTransaction).toBe(false);
    expect(store.require(frame.id).minWidth).toBe(180);
  });

  it('cancels a typed layout field with Escape without history or a binding change', async () => {
    const { store, frame } = setupRow({});
    const gap = store.createVariable({ name: 'Escapable gap', type: 'number', value: 24 });
    store.bindVariable(frame.id, 'itemSpacing', gap.id);
    await renderInspector(store, [frame.id]);
    const layout = container.querySelector<HTMLButtonElement>('button[role="tab"]:nth-of-type(2)');
    await act(async () => layout?.click());
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Item spacing"]');
    if (input === null) throw new Error('item spacing field did not render');
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (valueSetter === undefined) throw new Error('native input value setter is unavailable');
    const beforeDepth = store.getHistory().depth;

    await act(async () => {
      input.focus();
      valueSetter.call(input, '48');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect((store.require(frame.id) as { itemSpacing?: number }).itemSpacing).toBe(48);
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });

    expect(store.getHistory().depth).toBe(beforeDepth);
    expect(store.hasOpenTransaction).toBe(false);
    expect(store.getVariableBinding(frame.id, 'itemSpacing')).toBe(gap.id);
    expect((store.require(frame.id) as { itemSpacing?: number }).itemSpacing).toBe(0);
  });

  it('shows resolved layout token values and detaches a token on direct edit', async () => {
    const { store, frame } = setupRow({});
    const gap = store.createVariable({ name: 'Gap token', type: 'number', value: 32 });
    const pad = store.createVariable({ name: 'Padding token', type: 'number', value: 24 });
    store.bindVariable(frame.id, 'itemSpacing', gap.id);
    store.bindVariable(frame.id, 'paddingLeft', pad.id);

    await renderInspector(store, [frame.id]);
    const layout = container.querySelector<HTMLButtonElement>('button[role="tab"]:nth-of-type(2)');
    await act(async () => layout?.click());

    const gapInput = container.querySelector<HTMLInputElement>('input[aria-label="Item spacing"]');
    const leftInput = container.querySelector<HTMLInputElement>('input[aria-label="Padding left"]');
    expect(gapInput?.value).toBe('32');
    expect(leftInput?.value).toBe('24');
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="Item spacing variable"]')?.value).toBe(gap.id);
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="Padding left variable"]')?.value).toBe(pad.id);

    if (gapInput === null) throw new Error('item spacing field did not render');
    await act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      valueSetter?.call(gapInput, '40');
      gapInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(store.getVariableBinding(frame.id, 'itemSpacing')).toBeUndefined();
    expect((store.require(frame.id) as { itemSpacing?: number }).itemSpacing).toBe(40);
  });
});

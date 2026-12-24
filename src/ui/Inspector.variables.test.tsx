// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRect } from '../engine';
import { DocumentStore } from '../engine';
import { Inspector } from './Inspector';

let container: HTMLDivElement;
let root: Root;
let store: DocumentStore;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  store = new DocumentStore();
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

describe('Inspector variable bindings', () => {
  it('shows typed binding controls and binds a selected color variable', async () => {
    const rect = store.add(createRect({ id: 'token-rect' }), store.rootId);
    const color = store.createVariable({ name: 'Brand / Primary', type: 'color', value: '#FF0000' });

    await act(async () => {
      root.render(
        <Inspector
          store={store}
          selection={[rect.id]}
          onDelete={() => {}}
          onAlign={() => {}}
          onCreateInstance={() => {}}
          onResetInstanceOverrides={() => {}}
          onSyncInstanceStructure={() => {}}
        />,
      );
    });

    const select = container.querySelector<HTMLSelectElement>('select[aria-label="Fill color variable"]');
    expect(select).not.toBeNull();
    expect(select?.querySelector('option[value="' + color.id + '"]')?.textContent).toBe('Brand / Primary');

    if (select === null) throw new Error('Fill variable select not rendered');
    await act(async () => {
      select.value = color.id;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(store.getVariableBinding(rect.id, 'fill.color')).toBe(color.id);
  });

  it('reflects a bound variable in the Inspector and supports unbinding', async () => {
    const rect = store.add(createRect({ id: 'token-rect' }), store.rootId);
    const color = store.createVariable({ name: 'Surface', type: 'color', value: '#223344' });
    store.bindVariable(rect.id, 'fill.color', color.id);

    await act(async () => {
      root.render(
        <Inspector
          store={store}
          selection={[rect.id]}
          onDelete={() => {}}
          onAlign={() => {}}
          onCreateInstance={() => {}}
          onResetInstanceOverrides={() => {}}
          onSyncInstanceStructure={() => {}}
        />,
      );
    });

    const select = container.querySelector<HTMLSelectElement>('select[aria-label="Fill color variable"]');
    expect(select?.value).toBe(color.id);
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Fill hex"]')?.value).toBe('#223344');

    if (select === null) throw new Error('Fill variable select not rendered');
    await act(async () => {
      select.value = '';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(store.getVariableBinding(rect.id, 'fill.color')).toBeUndefined();
  });
});

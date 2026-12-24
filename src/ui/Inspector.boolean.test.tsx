// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRect, DocumentStore, type BooleanCommandId } from '../engine';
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

describe('Inspector Boolean controls', () => {
  it('shows Union, Subtract and Intersect and delegates through command ids', async () => {
    const store = new DocumentStore();
    const a = store.add(createRect({ id: 'a' }), store.rootId);
    const b = store.add(createRect({ id: 'b', position: { x: 40, y: 0 } }), store.rootId);
    const commands: BooleanCommandId[] = [];

    await act(async () => {
      root.render(
        <Inspector
          store={store}
          selection={[a.id, b.id]}
          booleanEnabled
          onBoolean={(command) => commands.push(command)}
          onDelete={() => {}}
          onAlign={() => {}}
          onCreateInstance={() => {}}
          onResetInstanceOverrides={() => {}}
          onSyncInstanceStructure={() => {}}
        />,
      );
    });

    expect(container.querySelector('[aria-label="Boolean operations"]')).not.toBeNull();
    const union = container.querySelector<HTMLButtonElement>('button[aria-label="Union selection"]');
    const subtract = container.querySelector<HTMLButtonElement>('button[aria-label="Subtract selection"]');
    const intersect = container.querySelector<HTMLButtonElement>('button[aria-label="Intersect selection"]');
    const exclude = container.querySelector<HTMLButtonElement>('button[aria-label="Exclude selection"]');
    expect(union?.disabled).toBe(false);
    expect(subtract?.disabled).toBe(false);
    expect(intersect?.disabled).toBe(false);
    expect(exclude?.disabled).toBe(false);

    await act(async () => union?.click());
    expect(commands).toEqual(['boolean.union']);
  });

  it('renders Boolean actions disabled with an explicit shape hint', async () => {
    const store = new DocumentStore();
    const a = store.add(createRect({ id: 'a' }), store.rootId);
    const b = store.add(createRect({ id: 'b' }), store.rootId);

    await act(async () => {
      root.render(
        <Inspector
          store={store}
          selection={[a.id, b.id]}
          booleanEnabled={false}
          onBoolean={() => {}}
          onDelete={() => {}}
          onAlign={() => {}}
          onCreateInstance={() => {}}
          onResetInstanceOverrides={() => {}}
          onSyncInstanceStructure={() => {}}
        />,
      );
    });

    expect(container.textContent).toContain('Choose 2 or more Rect, Ellipse or Path layers.');
    expect(
      [...container.querySelectorAll<HTMLButtonElement>('button[aria-label$="selection"]')].every(
        (button) => button.disabled,
      ),
    ).toBe(true);
  });
});

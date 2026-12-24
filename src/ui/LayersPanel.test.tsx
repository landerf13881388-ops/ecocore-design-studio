// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDemoStore } from '../app/demo';
import { EditorShell } from './EditorShell';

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

function rows(): NodeListOf<HTMLElement> {
  return container.querySelectorAll<HTMLElement>('.layer-row');
}

function layerRow(name: string): HTMLElement {
  const row = [...rows()].find(
    (candidate) => candidate.querySelector('.layer-name')?.textContent === name,
  );
  if (row === undefined) throw new Error(`Layer row not found: ${name}`);
  return row;
}

function button(row: HTMLElement, aria: string): HTMLButtonElement {
  const found = row.querySelector<HTMLButtonElement>(`button[aria-label="${aria}"]`);
  if (found === null) throw new Error(`Button not found: ${aria}`);
  return found;
}

describe('Layers panel tree controls', () => {
  it('lists Artboards first and keeps Pasteboard as the independent bottom group', () => {
    const sections = [...container.querySelectorAll<HTMLElement>('.layers-section')].map(
      (section) => section.getAttribute('aria-label'),
    );
    expect(sections).toEqual(['Artboards', 'Pasteboard']);
    expect(container.querySelector('[aria-label="Artboards"] .layer-row')).not.toBeNull();
    expect(container.querySelector('[aria-label="Pasteboard"] .layers-section-head')).not.toBeNull();
  });

  it('collapses and expands a container without changing the document or selection', async () => {
    const desktop = layerRow('Landing / Desktop');
    const before = rows().length;
    const collapse = button(desktop, 'Collapse Landing / Desktop');

    await act(async () => {
      collapse.click();
    });

    expect(rows().length).toBeLessThan(before);
    expect(layerRow('Landing / Desktop').classList.contains('is-selected')).toBe(false);
    expect(container.querySelector('.layer-name[title="Glow"]')).toBeNull();

    const expand = button(layerRow('Landing / Desktop'), 'Expand Landing / Desktop');
    await act(async () => {
      expand.click();
    });

    expect(rows().length).toBe(before);
    expect(layerRow('Glow')).toBeDefined();
  });

  it('groups and ungroups selected layers with the Windows shortcut', async () => {
    const exactBlocks = [...container.querySelectorAll<HTMLElement>('.layer-name')].filter(
      (name) => name.textContent === 'Block',
    );
    expect(exactBlocks.length).toBeGreaterThanOrEqual(4);

    await act(async () => {
      exactBlocks[2]?.parentElement?.click();
      exactBlocks[3]?.parentElement?.dispatchEvent(
        new MouseEvent('click', { bubbles: true, shiftKey: true }),
      );
    });

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'KeyG', key: 'g', ctrlKey: true }),
      );
    });

    const selectedAfterGroup = [...container.querySelectorAll('.layer-row.is-selected .layer-name')].map(
      (name) => name.textContent,
    );
    expect(selectedAfterGroup).toEqual(['Group']);

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          code: 'KeyG',
          key: 'g',
          ctrlKey: true,
          shiftKey: true,
        }),
      );
    });

    expect(
      [...container.querySelectorAll('.layer-row.is-selected .layer-name')].map(
        (name) => name.textContent,
      ).sort(),
    ).toEqual(['Block', 'Block']);
  });

  it('renames a layer inline and commits one store rename', async () => {
    const glow = layerRow('Glow');
    const name = glow.querySelector<HTMLElement>('.layer-name');
    if (name === null) throw new Error('layer name missing');

    await act(async () => {
      name.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });

    const input = container.querySelector<HTMLInputElement>('.layer-name-input');
    if (input === null) throw new Error('rename input missing');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set;
      setter?.call(input, 'Glow Renamed');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }),
      );
    });

    expect(layerRow('Glow Renamed')).toBeDefined();
    expect(container.querySelector('.layer-name-input')).toBeNull();
  });

  it('cancels an inline rename with Escape', async () => {
    const glow = layerRow('Glow');
    const name = glow.querySelector<HTMLElement>('.layer-name');
    if (name === null) throw new Error('layer name missing');

    await act(async () => {
      name.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    const input = container.querySelector<HTMLInputElement>('.layer-name-input');
    if (input === null) throw new Error('rename input missing');
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }),
      );
    });

    expect(layerRow('Glow')).toBeDefined();
    expect(container.querySelector('.layer-name-input')).toBeNull();
  });

  it('opens inline rename from a row double-click retargeted by pointer capture', async () => {
    // A real browser double-click while the pointer-drag session holds
    // pointer capture fires dblclick on the ROW, never on the name span —
    // the stage recovers the true target via elementFromPoint.
    const glow = layerRow('Glow');
    const name = glow.querySelector<HTMLElement>('.layer-name');
    if (name === null) throw new Error('layer name missing');
    const original = document.elementFromPoint;
    document.elementFromPoint = () => name;
    try {
      await act(async () => {
        glow.dispatchEvent(
          new MouseEvent('dblclick', {
            bubbles: true,
            cancelable: true,
            clientX: 10,
            clientY: 10,
            detail: 2,
          }),
        );
      });
    } finally {
      document.elementFromPoint = original;
    }
    expect(container.querySelector('.layer-name-input')).not.toBeNull();
  });

  it('ignores a row double-click that did not land on the layer name', async () => {
    const glow = layerRow('Glow');
    const original = document.elementFromPoint;
    // The press landed on the row body (e.g. next to the action buttons):
    // no rename editor may open.
    document.elementFromPoint = () => glow;
    try {
      await act(async () => {
        glow.dispatchEvent(
          new MouseEvent('dblclick', {
            bubbles: true,
            cancelable: true,
            clientX: 10,
            clientY: 10,
            detail: 2,
          }),
        );
      });
    } finally {
      document.elementFromPoint = original;
    }
    expect(container.querySelector('.layer-name-input')).toBeNull();
  });

  it('toggles a layer lock without selecting the row', async () => {
    const glow = layerRow('Glow');
    const lock = button(glow, 'Lock layer');

    await act(async () => {
      lock.click();
    });

    expect(glow.classList.contains('is-locked')).toBe(true);
    expect(button(glow, 'Unlock layer').getAttribute('aria-pressed')).toBe('true');
    expect(glow.classList.contains('is-selected')).toBe(false);

    await act(async () => {
      button(glow, 'Unlock layer').click();
    });

    expect(glow.classList.contains('is-locked')).toBe(false);
    expect(button(glow, 'Lock layer').getAttribute('aria-pressed')).toBe('false');
  });
});

describe('Layers panel context menu', () => {
  async function openRowMenu(row: HTMLElement): Promise<void> {
    await act(async () => {
      row.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 10,
          clientY: 10,
        }),
      );
    });
  }

  async function clickMenuItem(label: string): Promise<void> {
    const items = [...document.body.querySelectorAll<HTMLButtonElement>('.context-menu-item')];
    const item = items.find((el) => el.textContent === label);
    if (item === undefined) {
      throw new Error(
        `Menu item "${label}" not found among: ${items.map((el) => el.textContent).join(', ')}`,
      );
    }
    await act(async () => {
      item.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  }

  it('opens the shared menu on right-click with Duplicate and Rename entries', async () => {
    const glow = layerRow('Glow');
    await openRowMenu(glow);

    const items = [...document.body.querySelectorAll<HTMLButtonElement>('.context-menu-item')].map(
      (item) => item.textContent,
    );
    // All of the canvas menu's entries, plus Duplicate and Rename.
    expect(items).toContain('Duplicate');
    expect(items).toContain('Rename');
    expect(items).toContain('Export selection…');
    expect(items).toContain('Cut');
    expect(items).toContain('Copy');
    expect(items).toContain('Paste');
    expect(items).toContain('Delete');
    expect(items).toContain('Group');
    expect(items).toContain('Ungroup');
    // Right-click pre-selects the row the menu belongs to.
    expect(glow.classList.contains('is-selected')).toBe(true);
  });

  it('renames through the menu with the same inline editor', async () => {
    const glow = layerRow('Glow');
    await openRowMenu(glow);
    await clickMenuItem('Rename');

    const input = container.querySelector<HTMLInputElement>('.layer-name-input');
    if (input === null) throw new Error('Inline rename input not opened');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, 'Glow Renamed');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }),
      );
    });

    expect(layerRow('Glow Renamed')).toBeDefined();
    expect(container.querySelector('.layer-name-input')).toBeNull();
  });

  it('duplicates a row through the menu as a sibling under the same parent', async () => {
    const glow = layerRow('Glow');
    await openRowMenu(glow);
    await clickMenuItem('Duplicate');

    // The copy keeps the row's name and the selection moves to it.
    expect(container.querySelector('.layer-name[title="Glow"]')).not.toBeNull();
    const debug = (window as unknown as { __studio?: { getSelection?: () => string[] } }).__studio;
    if (debug?.getSelection === undefined) throw new Error('Studio debug hook is not mounted');
    expect(debug.getSelection()).toHaveLength(1);
  });

  it('deletes a row through the menu', async () => {
    const glow = layerRow('Glow');
    await openRowMenu(glow);
    await clickMenuItem('Delete');

    expect([...rows()].some((row) => row.querySelector('.layer-name')?.textContent === 'Glow')).toBe(
      false,
    );
  });
});

describe('Layers panel multi-select (v51.9)', () => {
  /** Names of every visible row, in panel (visual) order. */
  function rowNames(): string[] {
    return [...rows()].map(
      (row) => row.querySelector('.layer-name')?.textContent ?? '',
    );
  }

  function selectedNames(): string[] {
    return [...container.querySelectorAll<HTMLElement>('.layer-row.is-selected .layer-name')].map(
      (name) => name.textContent ?? '',
    );
  }

  it('Ctrl+click toggles individual rows in and out of the selection', async () => {
    const names = rowNames();
    const first = names.indexOf('Wordmark');
    const second = names.indexOf('Headline');
    expect(first).toBeGreaterThanOrEqual(0);
    expect(second).toBeGreaterThanOrEqual(0);

    await act(async () => {
      rows()[first]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await act(async () => {
      rows()[second]?.dispatchEvent(
        new MouseEvent('click', { bubbles: true, ctrlKey: true }),
      );
    });
    expect([...selectedNames()].sort()).toEqual(['Headline', 'Wordmark']);

    // Ctrl+click again removes the row from the set.
    await act(async () => {
      rows()[first]?.dispatchEvent(
        new MouseEvent('click', { bubbles: true, ctrlKey: true }),
      );
    });
    expect(selectedNames()).toEqual(['Headline']);
  });

  it('Shift+click selects the whole row range between the anchor and the click', async () => {
    const names = rowNames();
    // The panel lists topmost-first, so 'Primary label' sits above 'Wordmark'.
    const upperIndex = names.indexOf('Primary label');
    const lowerIndex = names.indexOf('Wordmark');
    expect(upperIndex).toBeGreaterThanOrEqual(0);
    expect(lowerIndex).toBeGreaterThan(upperIndex);

    await act(async () => {
      rows()[lowerIndex]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await act(async () => {
      rows()[upperIndex]?.dispatchEvent(
        new MouseEvent('click', { bubbles: true, shiftKey: true }),
      );
    });

    // Every row between anchor and click (inclusive), in visual order.
    expect(selectedNames()).toEqual(names.slice(upperIndex, lowerIndex + 1));

    // The anchor stays planted at the original plain-click row (Explorer/
    // Figma semantics): a second Shift+click re-extends from that anchor.
    const higherIndex = Math.max(0, upperIndex - 2);
    await act(async () => {
      rows()[higherIndex]?.dispatchEvent(
        new MouseEvent('click', { bubbles: true, shiftKey: true }),
      );
    });
    expect(selectedNames()).toEqual(names.slice(higherIndex, lowerIndex + 1));
  });
});

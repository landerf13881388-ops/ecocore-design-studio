// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CommandPalette } from './CommandPalette';
import type { PaletteCommand } from './CommandPalette';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  // jsdom has no layout engine: scrolling is a no-op.
  Element.prototype.scrollIntoView = () => {};
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function commands(runs: string[]): readonly PaletteCommand[] {
  return [
    {
      id: 'file.save',
      label: 'Save',
      group: 'File',
      shortcut: 'Ctrl+S',
      enabled: true,
      run: () => runs.push('save'),
    },
    {
      id: 'edit.undo',
      label: 'Undo',
      group: 'Edit',
      shortcut: 'Ctrl+Z',
      enabled: true,
      run: () => runs.push('undo'),
    },
    {
      id: 'edit.redo',
      label: 'Redo',
      group: 'Edit',
      enabled: false,
      run: () => runs.push('redo'),
    },
    {
      id: 'object.union',
      label: 'Union selection',
      group: 'Object',
      enabled: true,
      run: () => runs.push('union'),
    },
  ];
}

/** Types into a React-controlled input the way real key events would. */
function typeText(input: HTMLInputElement, text: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function key(input: HTMLInputElement, key: string, shift = false): void {
  input.dispatchEvent(
    new window.KeyboardEvent('keydown', { key, bubbles: true, shiftKey: shift, cancelable: true }),
  );
}

describe('CommandPalette', () => {
  it('renders nothing while closed', async () => {
    await act(async () => {
      root.render(
        <CommandPalette open={false} commands={commands([])} onClose={() => {}} />,
      );
    });
    expect(container.querySelector('.palette')).toBeNull();
  });

  it('lists enabled commands with groups and shortcuts, hiding disabled ones', async () => {
    await act(async () => {
      root.render(<CommandPalette open commands={commands([])} onClose={() => {}} />);
    });
    const rows = [...container.querySelectorAll<HTMLButtonElement>('.palette-row')];
    const labels = rows.map((row) => row.querySelector('.palette-label')?.textContent);
    expect(labels).toEqual(['Save', 'Undo', 'Union selection']);
    expect(rows[0]?.querySelector('.palette-shortcut')?.textContent).toBe('Ctrl+S');
    expect(rows[0]?.querySelector('.palette-group')?.textContent).toBe('File');
  });

  it('filters as the user types and runs the active command on Enter', async () => {
    const runs: string[] = [];
    let closed = false;
    await act(async () => {
      root.render(
        <CommandPalette open commands={commands(runs)} onClose={() => (closed = true)} />,
      );
    });
    const input = container.querySelector<HTMLInputElement>('.palette-input');
    expect(input).not.toBeNull();

    await act(async () => typeText(input!, 'uni'));
    await act(async () => {});
    const rows = [...container.querySelectorAll('.palette-row')];
    expect(rows.map((row) => row.querySelector('.palette-label')?.textContent)).toEqual([
      'Union selection',
    ]);

    await act(async () => key(input!, 'Enter'));
    expect(runs).toEqual(['union']);
    expect(closed).toBe(true);
  });

  it('navigates with arrow keys and closes on Escape', async () => {
    const runs: string[] = [];
    let closed = false;
    await act(async () => {
      root.render(
        <CommandPalette open commands={commands(runs)} onClose={() => (closed = true)} />,
      );
    });
    const input = container.querySelector<HTMLInputElement>('.palette-input');
    await act(async () => key(input!, 'ArrowDown'));
    await act(async () => key(input!, 'Enter'));
    expect(runs).toEqual(['undo']);

    await act(async () => key(input!, 'Escape'));
    expect(closed).toBe(true);
  });
});

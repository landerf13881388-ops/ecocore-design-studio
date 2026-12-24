// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandRegistry } from '../engine';
import { MenuBar } from './MenuBar';
import type { MenuSectionDefinition } from './MenuBar';
import type { PaletteCommand } from './CommandPalette';
import {
  registerFileCommands,
  type FileCommandContext,
} from './file-commands';

/**
 * v38 — the menu bar grew from File-only to File/Edit/View/Object. The File
 * tests keep guarding the v36.5 lifecycle layout; the section tests guard the
 * palette-derived popovers (live enablement, dispatch, defensive layout
 * resolution) and the native menu-bar sweep between triggers.
 */

function fileContext(): FileCommandContext {
  return {
    newDocument: vi.fn(),
    closeProject: vi.fn(),
    open: vi.fn(),
    importImage: vi.fn(),
    export: vi.fn(),
    save: vi.fn(),
    saveAs: vi.fn(),
  };
}

function stubCommand(id: string, overrides: Partial<PaletteCommand> = {}): PaletteCommand {
  return { id, label: id, group: 'Test', enabled: true, run: vi.fn(), ...overrides };
}

interface MountOptions {
  readonly commands?: readonly PaletteCommand[];
  readonly sections?: readonly MenuSectionDefinition[];
  readonly isDirty?: boolean;
}

let container: HTMLDivElement;
let root: Root;

function mountMenuBar(options: MountOptions = {}): void {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const registry = registerFileCommands(new CommandRegistry<FileCommandContext>());
  const context = fileContext();
  act(() => {
    root.render(
      <MenuBar
        fileCommands={registry}
        fileContext={context}
        isDirty={options.isDirty ?? false}
        commands={options.commands ?? []}
        sections={options.sections ?? []}
      />,
    );
  });
}

function trigger(id: string): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>(`[data-testid="menu-trigger-${id}"]`);
}

function menuItems(menuLabel: string): HTMLButtonElement[] {
  const popover = [...container.querySelectorAll('[role="menu"]')].find(
    (menu) => menu.getAttribute('aria-label') === menuLabel,
  );
  if (popover === undefined) return [];
  return [...popover.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
}

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

describe('File menu (v36.5 layout, unchanged)', () => {
  it('lists the file commands including Close project', async () => {
    mountMenuBar();

    const fileTrigger = trigger('file');
    expect(fileTrigger?.textContent).toBe('File');
    expect(container.querySelector('[role="menu"]')).toBeNull();

    await act(async () => {
      fileTrigger?.click();
    });

    const menu = container.querySelector('[role="menu"]');
    expect(menu).not.toBeNull();
    expect(menu?.textContent).toContain('New');
    expect(menu?.textContent).toContain('Close project');
    expect(menu?.textContent).toContain('Open');
    expect(menu?.textContent).toContain('Import');
    expect(menu?.textContent).toContain('Save');
    expect(menu?.textContent).toContain('Ctrl+Shift+S');
    expect(menu?.textContent).not.toContain('Cmd');
    expect(menu?.textContent).not.toContain('⌘');
  });

  it('renders the v36.5 lifecycle order with group separators', async () => {
    mountMenuBar();
    await act(async () => {
      trigger('file')?.click();
    });

    const popover = container.querySelector('[role="menu"]');
    expect(popover).not.toBeNull();

    // Document-lifecycle order: create/open → persist → interchange → exit.
    const itemLabels = [...popover!.querySelectorAll('[role="menuitem"]')].map(
      (item) => item.querySelector('span')?.textContent,
    );
    expect(itemLabels).toEqual([
      'New',
      'Open',
      'Save',
      'Save As',
      'Import',
      'Export…',
      'Close project',
    ]);

    // Exactly one separator between each of the four groups.
    const separators = [...popover!.querySelectorAll('[role="separator"]')];
    expect(separators).toHaveLength(3);
  });

  it('closes when Escape is pressed', async () => {
    mountMenuBar();
    await act(async () => {
      trigger('file')?.click();
    });
    expect(container.querySelector('[role="menu"]')).not.toBeNull();

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[role="menu"]')).toBeNull();
  });
});

describe('Menu-bar sections (v38: Edit/View/Object from live commands)', () => {
  const editSection: MenuSectionDefinition = {
    id: 'edit',
    label: 'Edit',
    layout: ['edit.undo', 'sep', 'edit.copy', 'edit.settings'],
  };

  it('renders the section popover from the live command list with native order', async () => {
    mountMenuBar({
      commands: [
        stubCommand('edit.undo', { label: 'Undo', shortcut: 'Ctrl+Z' }),
        stubCommand('edit.copy', { label: 'Copy' }),
        stubCommand('edit.settings', { label: 'Settings…', shortcut: 'Ctrl+,' }),
      ],
      sections: [editSection],
    });

    const triggers = [...container.querySelectorAll('.menu-trigger')];
    expect(triggers.map((element) => element.textContent)).toEqual(['File', 'Edit']);

    await act(async () => {
      trigger('edit')?.click();
    });

    const popover = container.querySelector('[role="menu"]');
    expect(popover?.getAttribute('aria-label')).toBe('Edit');
    const labels = menuItems('Edit').map((item) => item.querySelector('span')?.textContent);
    expect(labels).toEqual(['Undo', 'Copy', 'Settings…']);
    expect(popover?.querySelectorAll('[role="separator"]')).toHaveLength(1);
    expect(popover?.textContent).toContain('Ctrl+,');
  });

  it('greys out disabled entries and refuses to dispatch them', async () => {
    const copy = stubCommand('edit.copy', { label: 'Copy', enabled: false });
    const settings = stubCommand('edit.settings', { label: 'Settings…' });
    mountMenuBar({
      commands: [stubCommand('edit.undo', { label: 'Undo' }), copy, settings],
      sections: [editSection],
    });
    await act(async () => {
      trigger('edit')?.click();
    });

    const items = menuItems('Edit');
    expect(items.find((item) => item.textContent === 'Copy')?.disabled).toBe(true);
    expect(items.find((item) => item.textContent === 'Settings…')?.disabled).toBe(false);

    await act(async () => {
      items.find((item) => item.textContent === 'Copy')?.click();
    });
    expect(copy.run).not.toHaveBeenCalled();

    await act(async () => {
      items.find((item) => item.textContent === 'Settings…')?.click();
    });
    expect(settings.run).toHaveBeenCalledOnce();
    // Running a command closes the popover.
    expect(container.querySelector('[role="menu"]')).toBeNull();
  });

  it('skips unregistered ids and collapses stranded separators', async () => {
    mountMenuBar({
      commands: [stubCommand('edit.undo', { label: 'Undo' })],
      sections: [
        {
          id: 'edit',
          label: 'Edit',
          // ghost.command is unregistered; the layout still stays clean.
          layout: ['ghost.command', 'sep', 'sep', 'edit.undo', 'sep'],
        },
      ],
    });
    await act(async () => {
      trigger('edit')?.click();
    });

    const popover = container.querySelector('[role="menu"]');
    expect(menuItems('Edit')).toHaveLength(1);
    expect(popover?.querySelectorAll('[role="separator"]')).toHaveLength(0);
  });

  it('switches sections when the pointer sweeps the open bar, toggles closed on re-click', async () => {
    mountMenuBar({
      commands: [
        stubCommand('edit.undo', { label: 'Undo' }),
        stubCommand('view.zoom-in', { label: 'Zoom in' }),
      ],
      sections: [
        editSection,
        { id: 'view', label: 'View', layout: ['view.zoom-in'] },
      ],
    });

    await act(async () => {
      trigger('edit')?.click();
    });
    expect(container.querySelector('[aria-label="Edit"][role="menu"]')).not.toBeNull();

    // Native menu-bar sweep: pointer over another trigger while a popover is
    // open moves the popover there (React derives onMouseEnter from mouseover).
    await act(async () => {
      trigger('view')?.dispatchEvent(
        new MouseEvent('mouseover', { bubbles: true }),
      );
    });
    expect(container.querySelector('[aria-label="Edit"][role="menu"]')).toBeNull();
    expect(container.querySelector('[aria-label="View"][role="menu"]')).not.toBeNull();

    await act(async () => {
      trigger('view')?.click();
    });
    expect(container.querySelector('[role="menu"]')).toBeNull();
  });

  it('keeps Settings out of the File menu — the Edit menu owns it now (supersedes the v24 header-gear dedupe)', async () => {
    mountMenuBar({
      commands: [stubCommand('edit.settings', { label: 'Settings…' })],
      sections: [editSection],
    });
    await act(async () => {
      trigger('file')?.click();
    });
    const filePopover = container.querySelector('[aria-label="File"][role="menu"]');
    expect(filePopover?.textContent).not.toContain('Settings');

    await act(async () => {
      trigger('edit')?.click();
    });
    expect(menuItems('Edit').some((item) => item.textContent === 'Settings…')).toBe(true);
  });
});

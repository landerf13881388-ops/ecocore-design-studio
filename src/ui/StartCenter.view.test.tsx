// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StartCenter } from './StartCenter';
import type { NativeRecentProject } from '../shell/native-project-file';
import { putThumbnail, resetThumbnailFallbackForTests } from './thumbnail-store';

function recent(overrides: Partial<NativeRecentProject> = {}): NativeRecentProject {
  return {
    recordId: overrides.recordId ?? 'record-1',
    displayName: overrides.displayName ?? 'Landing Page',
    fileName: overrides.fileName ?? 'Landing.studio',
    lastOpenedAt: overrides.lastOpenedAt ?? 1_700_000_000_000,
    lastSavedAt: overrides.lastSavedAt ?? null,
    state: overrides.state ?? 'available',
  };
}

async function openContextMenu(card: Element): Promise<void> {
  await act(async () => {
    card.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }),
    );
  });
}

function menuItem(label: string): HTMLButtonElement {
  const item = [...document.querySelectorAll('.context-menu-item')].find(
    (element) => element.textContent === label,
  );
  if (item === undefined) throw new Error(`context menu item not found: ${label}`);
  return item as HTMLButtonElement;
}

async function setInputValue(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('Start Center view modes, thumbnails, and card actions', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot> | null = null;

  const baseProps = {
    loading: false,
    error: null as string | null,
    recovery: null,
    recoveryNotice: null as string | null,
    onRecover: () => undefined,
    onDiscardRecovery: () => undefined,
    onNew: () => undefined,
    onOpen: () => undefined,
    onOpenRecent: async () => undefined,
    onMissingRecent: () => undefined,
    onRenameRecent: async () => undefined,
    onChangeLocation: async () => undefined,
    onDeleteRecent: async () => undefined,
  };

  async function renderView(ui: React.ReactElement): Promise<void> {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(ui);
    });
  }

  async function unmountView(): Promise<void> {
    if (root !== null) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
  }

  beforeEach(() => {
    resetThumbnailFallbackForTests();
    window.localStorage.clear();
    let n = 0;
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => `blob:mock-${(n += 1)}`),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
  });

  afterEach(async () => {
    await unmountView();
    vi.restoreAllMocks();
  });

  it('defaults to the grid mode with large cards', async () => {
    await renderView(
      <StartCenter
        {...baseProps}
        recentProjects={[recent(), recent({ recordId: 'record-2', fileName: 'Deck.studio', displayName: 'Deck' })]}
      />,
    );
    expect(container.querySelector('.start-grid')).not.toBeNull();
    expect(container.querySelectorAll('.start-card').length).toBe(2);
    expect(container.querySelector('.start-list')).toBeNull();
  });

  it('switches to compact rows and persists the choice', async () => {
    await renderView(<StartCenter {...baseProps} recentProjects={[recent()]} />);
    await act(async () => {
      container
        .querySelector('[data-testid="start-view-list"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.querySelector('.start-list')).not.toBeNull();
    expect(container.querySelectorAll('.start-row').length).toBe(1);
    expect(container.querySelector('.start-grid')).toBeNull();
    expect(window.localStorage.getItem('ecocore.start-view')).toBe('list');

    // A fresh mount reads the persisted choice back.
    await unmountView();
    await renderView(<StartCenter {...baseProps} recentProjects={[recent()]} />);
    expect(container.querySelector('.start-list')).not.toBeNull();
  });

  it('gives the shelf a real head: title, count, and the view toggle', async () => {
    await renderView(
      <StartCenter
        {...baseProps}
        recentProjects={[recent(), recent({ recordId: 'record-2', fileName: 'Deck.studio' })]}
      />,
    );
    expect(container.querySelector('.start-content-head h1')?.textContent).toBe('Recent files');
    expect(container.querySelector('.start-head-count')?.textContent).toBe('2');
    // The toggle lives in the content head band, never in the rail.
    expect(container.querySelector('.start-content-head [data-testid="start-view-grid"]')).not.toBeNull();
    expect(container.querySelector('.start-side [data-testid="start-view-grid"]')).toBeNull();
    // The old floating sentence and the /20 counter stay gone.
    expect(container.textContent).not.toContain('Pick up where you left off');
    expect(container.textContent).not.toContain('Start Center');
    expect(container.querySelector('.start-count')).toBeNull();
  });

  it('opens the right-click menu with Open, Rename, Change Location, and Delete', async () => {
    await renderView(<StartCenter {...baseProps} recentProjects={[recent()]} />);
    await openContextMenu(container.querySelector('.start-card')!);
    const menu = document.querySelector('.context-menu');
    expect(menu).not.toBeNull();
    expect(menuItem('Open')).not.toBeNull();
    expect(menuItem('Rename')).not.toBeNull();
    expect(menuItem('Change Location…')).not.toBeNull();
    expect(menuItem('Delete')).not.toBeNull();
  });

  it('opens a project through the context menu', async () => {
    const onOpenRecent = vi.fn(async () => undefined);
    await renderView(
      <StartCenter {...baseProps} onOpenRecent={onOpenRecent} recentProjects={[recent()]} />,
    );
    await openContextMenu(container.querySelector('.start-card')!);
    await act(async () => {
      menuItem('Open').click();
    });
    expect(onOpenRecent).toHaveBeenCalledWith('record-1');
  });

  it('renames through the context menu and commits the sanitized name on Enter', async () => {
    const onRenameRecent = vi.fn(async () => undefined);
    await renderView(
      <StartCenter {...baseProps} onRenameRecent={onRenameRecent} recentProjects={[recent()]} />,
    );
    await openContextMenu(container.querySelector('.start-card')!);
    await act(async () => {
      menuItem('Rename').click();
    });
    const input = container.querySelector<HTMLInputElement>('[data-testid="start-rename-input"]');
    expect(input).not.toBeNull();
    await setInputValue(input!, 'Brand/Book ');
    await act(async () => {
      input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onRenameRecent).toHaveBeenCalledTimes(1);
    expect(onRenameRecent).toHaveBeenCalledWith(
      expect.objectContaining({ recordId: 'record-1' }),
      'Brand-Book',
    );
    expect(container.querySelector('[data-testid="start-rename-input"]')).toBeNull();
  });

  it('cancels the rename on Escape without touching the project', async () => {
    const onRenameRecent = vi.fn(async () => undefined);
    await renderView(
      <StartCenter {...baseProps} onRenameRecent={onRenameRecent} recentProjects={[recent()]} />,
    );
    await openContextMenu(container.querySelector('.start-card')!);
    await act(async () => {
      menuItem('Rename').click();
    });
    const input = container.querySelector<HTMLInputElement>('[data-testid="start-rename-input"]')!;
    await setInputValue(input, 'Renamed');
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onRenameRecent).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="start-rename-input"]')).toBeNull();
  });

  it('deletes through the menu only after the two-step confirmation', async () => {
    const onDeleteRecent = vi.fn(async () => undefined);
    await renderView(
      <StartCenter {...baseProps} onDeleteRecent={onDeleteRecent} recentProjects={[recent()]} />,
    );
    await openContextMenu(container.querySelector('.start-card')!);
    await act(async () => {
      menuItem('Delete').click();
    });
    // Confirm overlay is on the card; cancel first — nothing destructive happens.
    expect(container.querySelector('[data-testid="start-confirm-delete"]')).not.toBeNull();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="start-cancel-delete"]')?.click();
    });
    expect(onDeleteRecent).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="start-confirm-delete"]')).toBeNull();

    // Second pass confirms the deletion.
    await openContextMenu(container.querySelector('.start-card')!);
    await act(async () => {
      menuItem('Delete').click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="start-confirm-delete"]')?.click();
    });
    expect(onDeleteRecent).toHaveBeenCalledTimes(1);
    expect(onDeleteRecent).toHaveBeenCalledWith(expect.objectContaining({ recordId: 'record-1' }));
  });

  it('disables Rename and Change Location for missing projects but keeps Delete', async () => {
    await renderView(
      <StartCenter
        {...baseProps}
        recentProjects={[recent({ fileName: 'Gone.studio', state: 'missing' })]}
      />,
    );
    await openContextMenu(container.querySelector('.start-card')!);
    expect(menuItem('Open').disabled).toBe(false);
    expect(menuItem('Rename').disabled).toBe(true);
    expect(menuItem('Change Location…').disabled).toBe(true);
    expect(menuItem('Delete').disabled).toBe(false);
  });

  it('shows a captured thumbnail image on its card', async () => {
    await putThumbnail('record-1', new Blob(['jpeg-bytes'], { type: 'image/jpeg' }));
    await renderView(
      <StartCenter
        {...baseProps}
        recentProjects={[recent(), recent({ recordId: 'record-2', fileName: 'Deck.studio' })]}
      />,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const image = container.querySelector<HTMLImageElement>('img[data-record-id="record-1"]');
    expect(image).not.toBeNull();
    expect(image?.getAttribute('src')).toBe('blob:mock-1');
    // The other record has no capture yet — it keeps the placeholder.
    expect(container.querySelector('img[data-record-id="record-2"]')).toBeNull();
    expect(container.querySelectorAll('.start-thumb-placeholder').length).toBe(1);
  });

  it('falls back to placeholders when object URLs are unavailable', async () => {
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: undefined,
    });
    await renderView(<StartCenter {...baseProps} recentProjects={[recent()]} />);
    expect(container.querySelector('.start-card-thumb img')).toBeNull();
    expect(container.querySelector('.start-thumb-placeholder')).not.toBeNull();
  });

  it('v39.2: drops the rail on a settled-empty page so only one New/Open pair remains', async () => {
    await renderView(<StartCenter {...baseProps} recentProjects={[]} />);
    const emptyState = container.querySelector('.start-empty-state');
    expect(emptyState).not.toBeNull();
    expect(container.textContent).toContain('Nothing here yet');
    // The rail is gone entirely — brand included — so the invitation's pair
    // is the only New/Open on screen (v39.1 rendered both pairs at once).
    expect(container.querySelector('.start-side')).toBeNull();
    expect(container.querySelector('[data-testid="start-center-new"]')).toBeNull();
    expect(container.querySelector('[data-testid="start-center-open"]')).toBeNull();
    // The centered invitation keeps its own large pair (art → copy → actions).
    expect(emptyState!.querySelector('[data-testid="start-empty-new"]')).not.toBeNull();
    expect(emptyState!.querySelector('[data-testid="start-empty-open"]')).not.toBeNull();
    // The head band steps out of the way; the page collapses into the invite.
    expect(container.querySelector('.start-content-head')).toBeNull();
    expect(container.querySelector('.start-body.is-empty-focus')).not.toBeNull();
  });

  it('mounts the brand and the New/Open pair in the left rail', async () => {
    await renderView(<StartCenter {...baseProps} recentProjects={[recent()]} />);
    const side = container.querySelector('.start-side');
    expect(side).not.toBeNull();
    expect(side!.querySelector('.start-brand-name')?.textContent).toBe('EcoCore Design Studio');
    expect(side!.querySelector('[data-testid="start-center-new"]')).not.toBeNull();
    expect(side!.querySelector('[data-testid="start-center-open"]')).not.toBeNull();
    // The empty-state ids never leak into the rail.
    expect(side!.querySelector('[data-testid="start-empty-new"]')).toBeNull();
    // The thin rule under the head — the frame the sketch asked for.
    expect(container.querySelector('.start-content-head')).not.toBeNull();
  });

  it('keeps the rail actions reachable while loading, on error, and with projects', async () => {
    // Still loading: the shelf is not known to be empty yet — no flicker.
    await renderView(<StartCenter {...baseProps} loading recentProjects={[]} />);
    expect(container.querySelector('.start-side [data-testid="start-center-new"]')).not.toBeNull();
    expect(container.querySelector('.start-empty-state')).toBeNull();
    expect(container.querySelector('.start-body.is-empty-focus')).toBeNull();
    expect(container.querySelector('.start-content-head h1')?.textContent).toBe('Recent files');
    await unmountView();

    // Recents read failed: the user still needs New/Open within reach.
    await renderView(
      <StartCenter {...baseProps} error="Recent list unavailable" recentProjects={[]} />,
    );
    expect(container.querySelector('.start-side [data-testid="start-center-new"]')).not.toBeNull();
    expect(container.querySelector('.start-empty-state')).toBeNull();
    await unmountView();

    // With projects the head shows title + count and the shelf stays top-hug.
    await renderView(<StartCenter {...baseProps} recentProjects={[recent()]} />);
    expect(container.querySelector('.start-side [data-testid="start-center-new"]')).not.toBeNull();
    expect(container.querySelector('.start-empty-state')).toBeNull();
    expect(container.querySelector('.start-body.is-empty-focus')).toBeNull();
    expect(container.querySelector('.start-head-count')?.textContent).toBe('1');
  });

  // ---- v37: the "⋮" affordance + drag-to-trash -------------------------

  function pointerEvent(type: string, x: number, y: number): Event {
    const init = {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      pointerId: 1,
      button: 0,
    };
    const Ctor = (window as unknown as { PointerEvent?: new (type: string, init: object) => Event })
      .PointerEvent;
    if (Ctor !== undefined) return new Ctor(type, init);
    const { pointerId: _ignored, ...mouseInit } = init;
    return new MouseEvent(type, mouseInit);
  }

  it('opens the same menu from the card dots button', async () => {
    await renderView(<StartCenter {...baseProps} recentProjects={[recent()]} />);
    const dots = container.querySelector<HTMLButtonElement>(
      '[data-testid="start-card-menu-record-1"]',
    );
    expect(dots).not.toBeNull();
    await act(async () => {
      dots!.click();
    });
    expect(document.querySelector('.context-menu')).not.toBeNull();
    expect(menuItem('Open')).not.toBeNull();
    expect(menuItem('Rename')).not.toBeNull();
    expect(menuItem('Delete')).not.toBeNull();
  });

  it('opens the menu from a list row dots button too', async () => {
    await renderView(<StartCenter {...baseProps} recentProjects={[recent()]} />);
    await act(async () => {
      container.querySelector('[data-testid="start-view-list"]')?.dispatchEvent(
        new MouseEvent('click', { bubbles: true }),
      );
    });
    const dots = container.querySelector<HTMLButtonElement>(
      '[data-testid="start-card-menu-record-1"]',
    );
    expect(dots).not.toBeNull();
    await act(async () => {
      dots!.click();
    });
    expect(menuItem('Change Location…')).not.toBeNull();
  });

  it('hides the dots while the card is renaming and restores them after', async () => {
    await renderView(<StartCenter {...baseProps} recentProjects={[recent()]} />);
    await openContextMenu(container.querySelector('.start-card')!);
    await act(async () => {
      menuItem('Rename').click();
    });
    // The rename input owns the card — the ⋯ button would only overlap it.
    expect(container.querySelector('.start-card.is-renaming')).not.toBeNull();
    expect(container.querySelector('[data-testid="start-card-menu-record-1"]')).toBeNull();
    const input = container.querySelector<HTMLInputElement>('[data-testid="start-rename-input"]')!;
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[data-testid="start-rename-input"]')).toBeNull();
    expect(container.querySelector('[data-testid="start-card-menu-record-1"]')).not.toBeNull();
  });

  it('deletes by dragging a card into the bin that rises from the bottom', async () => {
    const onDeleteRecent = vi.fn(async () => undefined);
    await renderView(
      <StartCenter {...baseProps} onDeleteRecent={onDeleteRecent} recentProjects={[recent()]} />,
    );
    const card = container.querySelector('.start-card')!;

    // Press and drag past the arming threshold — the bin must appear.
    await act(async () => {
      card.dispatchEvent(pointerEvent('pointerdown', 40, 300));
    });
    await act(async () => {
      window.dispatchEvent(pointerEvent('pointermove', 70, 260));
    });
    const bin = container.querySelector<HTMLElement>('[data-testid="start-trash"]');
    expect(bin).not.toBeNull();
    // v37.1: the pressed card rests in its slot as a dimmed placeholder while
    // a detached clone flies in a fixed wrapper OUTSIDE the scroll container —
    // overflow ancestors can never clip the dragged card again.
    expect(card.className).toContain('is-drag-source');
    expect(card.className).not.toContain('is-dragging');
    const ghost = container.querySelector<HTMLElement>('.start-ghost');
    expect(ghost).not.toBeNull();
    expect(ghost!.querySelector('.start-card')).not.toBeNull();
    expect(ghost!.querySelector('.start-card-menu')).toBeNull();

    // Aim the (padded) bin hit zone at the pointer: highlight, then drop.
    bin!.getBoundingClientRect = () =>
      ({ left: 40, right: 100, top: 230, bottom: 290, x: 40, y: 230, width: 60, height: 60, toJSON: () => ({}) }) as DOMRect;
    await act(async () => {
      window.dispatchEvent(pointerEvent('pointermove', 70, 260));
    });
    expect(container.querySelector('.start-trash.is-target')).not.toBeNull();
    expect(container.querySelector('.start-ghost.is-over-bin')).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(pointerEvent('pointerup', 70, 260));
    });

    expect(onDeleteRecent).toHaveBeenCalledTimes(1);
    expect(onDeleteRecent).toHaveBeenCalledWith(expect.objectContaining({ recordId: 'record-1' }));
    // The bin and the ghost live only while a drag is live.
    expect(container.querySelector('[data-testid="start-trash"]')).toBeNull();
    expect(container.querySelector('.start-ghost')).toBeNull();
  });

  it('a card dropped outside the bin snaps back and deletes nothing', async () => {
    const onDeleteRecent = vi.fn(async () => undefined);
    await renderView(
      <StartCenter {...baseProps} onDeleteRecent={onDeleteRecent} recentProjects={[recent()]} />,
    );
    const card = container.querySelector('.start-card')!;
    await act(async () => {
      card.dispatchEvent(pointerEvent('pointerdown', 40, 300));
      window.dispatchEvent(pointerEvent('pointermove', 90, 200));
    });
    expect(container.querySelector('[data-testid="start-trash"]')).not.toBeNull();
    // No bin rect patch — jsdom's zero rect can never contain the pointer.
    await act(async () => {
      window.dispatchEvent(pointerEvent('pointermove', 120, 160));
      window.dispatchEvent(pointerEvent('pointerup', 120, 160));
    });
    expect(onDeleteRecent).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="start-trash"]')).toBeNull();
    expect(container.querySelector('.start-ghost')).toBeNull();
    expect(card.className).not.toContain('is-drag-source');
  });

  it('a small wiggle never arms the drag; the plain click still opens', async () => {
    const onOpenRecent = vi.fn(async () => undefined);
    const onDeleteRecent = vi.fn(async () => undefined);
    await renderView(
      <StartCenter
        {...baseProps}
        onOpenRecent={onOpenRecent}
        onDeleteRecent={onDeleteRecent}
        recentProjects={[recent()]}
      />,
    );
    const card = container.querySelector('.start-card')!;
    await act(async () => {
      card.dispatchEvent(pointerEvent('pointerdown', 40, 300));
      window.dispatchEvent(pointerEvent('pointermove', 43, 301));
    });
    expect(container.querySelector('[data-testid="start-trash"]')).toBeNull();
    await act(async () => {
      window.dispatchEvent(pointerEvent('pointerup', 43, 301));
    });
    // The swallow flag was never armed, so the click that follows opens.
    await act(async () => {
      (card.querySelector('.start-card-open') as HTMLButtonElement).click();
    });
    expect(onOpenRecent).toHaveBeenCalledWith('record-1');
    expect(onDeleteRecent).not.toHaveBeenCalled();
  });
});

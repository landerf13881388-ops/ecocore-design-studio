// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NewDocumentDialog } from './NewDocumentDialog';
import type { NewDocumentSpec } from '../engine';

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

function renderDialog(
  dirty: boolean,
  onCreate: (spec: NewDocumentSpec) => void,
  onSave: () => Promise<boolean> = async () => false,
): void {
  root.render(
    <NewDocumentDialog
      open
      dirty={dirty}
      onClose={() => {}}
      onCreate={onCreate}
      onSave={onSave}
    />,
  );
}

describe('New Document chooser', () => {
  it('shows named presets and disables invalid custom dimensions', async () => {
    renderDialog(false, () => {});
    await act(async () => {});

    expect(container.textContent).toContain('Desktop');
    expect(container.textContent).toContain('1920×1080');
    expect(container.textContent).toContain('Mobile XL');

    const custom = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (button) => button.textContent?.includes('Custom'),
    );
    if (custom === undefined) throw new Error('Custom preset not rendered');
    await act(async () => custom.click());

    const width = container.querySelector<HTMLInputElement>('input[aria-label="Custom width"]');
    const create = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent?.startsWith('Create'),
    );
    if (width === null || create === undefined) throw new Error('Custom controls not rendered');
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    valueSetter?.call(width, '16001');
    await act(async () => width.dispatchEvent(new Event('input', { bubbles: true })));

    expect(create.disabled).toBe(true);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('16000');
  });

  it('requires an explicit discard choice before replacing a dirty document', async () => {
    let created: NewDocumentSpec | null = null;
    renderDialog(true, (spec) => {
      created = spec;
    });
    await act(async () => {});

    const desktop = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (button) => button.textContent?.includes('Desktop'),
    );
    if (desktop === undefined) throw new Error('Desktop preset not rendered');
    await act(async () => desktop.click());

    const create = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent?.startsWith('Create'),
    );
    if (create === undefined) throw new Error('Create button not rendered');
    await act(async () => create.click());

    expect(container.textContent).toContain('Unsaved changes');
    const save = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent?.includes('Save and create'),
    );
    expect(save?.disabled).toBe(false);
    const discard = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent?.includes('Discard and create'),
    );
    if (discard === undefined) throw new Error('Discard button not rendered');
    await act(async () => discard.click());

    const result = created as unknown as NewDocumentSpec;
    expect(result.artboardName).toBe('Desktop');
    expect(result.width).toBe(1920);
    expect(result.height).toBe(1080);
  });

  it('saves successfully before creating the requested document', async () => {
    let created: NewDocumentSpec | null = null;
    let saves = 0;
    renderDialog(
      true,
      (spec) => {
        created = spec;
      },
      async () => {
        saves += 1;
        return true;
      },
    );
    await act(async () => {});

    const desktop = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (button) => button.textContent?.includes('Desktop'),
    );
    if (desktop === undefined) throw new Error('Desktop preset not rendered');
    await act(async () => desktop.click());
    const create = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent?.startsWith('Create'),
    );
    if (create === undefined) throw new Error('Create button not rendered');
    await act(async () => create.click());

    const save = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent?.includes('Save and create'),
    );
    if (save === undefined) throw new Error('Save and create button not rendered');
    await act(async () => save.click());

    expect(saves).toBe(1);
    const result = created as unknown as NewDocumentSpec;
    expect(result.documentName).toBe('Desktop');
  });

  it('morphs preview dimensions on hover, live custom edits, and orientation swap', async () => {
    renderDialog(false, () => {});
    await act(async () => {});

    const artboard = container.querySelector<HTMLElement>('[data-testid="new-doc-preview-artboard"]');
    const mobile = container.querySelector<HTMLButtonElement>('[data-testid="preset-option-mobile"]');
    const swap = container.querySelector<HTMLButtonElement>('button[aria-label="Swap width and height"]');
    const widthInput = container.querySelector<HTMLInputElement>('input[aria-label="Custom width"]');
    const heightInput = container.querySelector<HTMLInputElement>('input[aria-label="Custom height"]');
    if (!artboard || !mobile || !swap || !widthInput || !heightInput) {
      throw new Error('New document interactive controls missing');
    }

    const initialW = parseInt(artboard.style.width, 10);
    const initialH = parseInt(artboard.style.height, 10);
    expect(initialW).toBeGreaterThan(initialH);

    await act(async () => {
      mobile.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    const mobileW = parseInt(artboard.style.width, 10);
    const mobileH = parseInt(artboard.style.height, 10);
    expect(mobileH).toBeGreaterThan(mobileW);

    const list = container.querySelector<HTMLElement>('[role="listbox"]');
    await act(async () => {
      list?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(parseInt(artboard.style.width, 10)).toBeGreaterThan(parseInt(artboard.style.height, 10));

    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    valueSetter?.call(widthInput, '600');
    await act(async () => widthInput.dispatchEvent(new Event('input', { bubbles: true })));
    valueSetter?.call(heightInput, '1800');
    await act(async () => heightInput.dispatchEvent(new Event('input', { bubbles: true })));

    expect(parseInt(artboard.style.height, 10)).toBeGreaterThan(parseInt(artboard.style.width, 10));

    await act(async () => swap.click());
    expect(widthInput.value).toBe('1800');
    expect(heightInput.value).toBe('600');
    expect(parseInt(artboard.style.width, 10)).toBeGreaterThan(parseInt(artboard.style.height, 10));
  });
});

// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFrame, createRect, DocumentStore, groupSelection } from '../engine';
import { Inspector } from './Inspector';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  Element.prototype.scrollIntoView = () => {};
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function valueSetter(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }));
  input.dispatchEvent(new Event('blur'));
}

async function renderInspector(store: DocumentStore, selection: readonly string[]): Promise<void> {
  await act(async () => {
    root.render(
      <Inspector
        store={store}
        selection={[...selection]}
        onDelete={() => {}}
        onAlign={() => {}}
        onCreateInstance={() => {}}
        onResetInstanceOverrides={() => {}}
        onSyncInstanceStructure={() => {}}
      />,
    );
  });
}

describe('Inspector effects section', () => {
  it('shows no effects section for a group (it paints no ink of its own)', async () => {
    const store = new DocumentStore();
    const a = store.add(createRect({ id: 'a' }), store.rootId);
    store.add(createRect({ id: 'b', position: { x: 40, y: 0 } }), store.rootId);
    let groupId: ReturnType<typeof groupSelection> = null;
    store.transact('Group', () => {
      groupId = groupSelection(store, [a.id, 'b']);
    });
    if (groupId === null) throw new Error('group selection failed');
    await renderInspector(store, [groupId]);
    expect(container.querySelector('.effects-section')).toBeNull();
  });

  it('adds a drop shadow with Figma-like defaults and edits its blur', async () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    await renderInspector(store, [rect.id]);

    const add = container.querySelector<HTMLButtonElement>(
      '.effects-section button[aria-label="Add drop shadow"], .effects-section .paint-add',
    );
    expect(add?.textContent).toContain('Drop shadow');
    await act(async () => add!.click());

    const shadow = store.getNode(rect.id)?.effects?.dropShadow;
    expect(shadow).toEqual({
      color: '#000000',
      opacity: 0.25,
      x: 0,
      y: 4,
      blur: 8,
      visible: true,
    });

    // The blur field sits inside the shadow block; commit a new value.
    const blurField = container.querySelector<HTMLInputElement>(
      '.effect-block input[aria-label="Shadow blur"]',
    );
    expect(blurField).not.toBeNull();
    await act(async () => valueSetter(blurField!, '16'));
    expect(store.getNode(rect.id)?.effects?.dropShadow?.blur).toBe(16);
  });

  it('toggles shadow visibility without losing the configuration', async () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    store.setEffects(rect.id, {
      dropShadow: { color: '#101010', opacity: 0.5, x: 2, y: 2, blur: 4, visible: true },
    });
    await renderInspector(store, [rect.id]);
    const toggle = container.querySelector<HTMLButtonElement>(
      '.effect-block button[aria-label="Toggle drop shadow"]',
    );
    expect(toggle?.getAttribute('aria-pressed')).toBe('true');
    await act(async () => toggle!.click());
    const shadow = store.getNode(rect.id)?.effects?.dropShadow;
    expect(shadow?.visible).toBe(false);
    expect(shadow?.blur).toBe(4);
  });

  // v41: a Hidden effect must read as OFF at a glance — the block dims via
  // `effect-off` while the switch row itself stays at full strength, so the
  // canvas ignoring the effect's parameters no longer looks like a bug.
  it('dims a hidden effect block and restores it when toggled back on', async () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    store.setEffects(rect.id, {
      backgroundBlur: { radius: 12, brightness: 100, opacity: 100, visible: true },
    });
    await renderInspector(store, [rect.id]);

    const block = () => container.querySelector<HTMLElement>('.effect-block');
    const toggle = () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Toggle background blur"]');

    expect(block()?.className).toBe('effect-block');
    await act(async () => toggle()!.click());
    expect(store.getNode(rect.id)?.effects?.backgroundBlur?.visible).toBe(false);
    expect(block()?.className).toBe('effect-block effect-off');

    // The fields keep accepting edits while dimmed; nothing is disabled.
    const amount = container.querySelector<HTMLInputElement>(
      '.effect-block input[aria-label="Amount"]',
    );
    expect(amount?.disabled).toBe(false);

    await act(async () => toggle()!.click());
    expect(store.getNode(rect.id)?.effects?.backgroundBlur?.visible).toBe(true);
    expect(block()?.className).toBe('effect-block');
  });

  it('adds a layer blur, edits its radius and removes it again', async () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    await renderInspector(store, [rect.id]);

    const add = [...container.querySelectorAll<HTMLButtonElement>('.effects-section .paint-add')].find(
      (button) => button.textContent?.includes('Layer blur'),
    );
    await act(async () => add!.click());
    expect(store.getNode(rect.id)?.effects?.layerBlur).toEqual({ radius: 4, visible: true });

    const radiusField = container.querySelector<HTMLInputElement>(
      '.effect-block input[aria-label="Blur radius"]',
    );
    await act(async () => valueSetter(radiusField!, '10'));
    expect(store.getNode(rect.id)?.effects?.layerBlur?.radius).toBe(10);

    const remove = container.querySelector<HTMLButtonElement>('button[aria-label="Remove layer blur"]');
    await act(async () => remove!.click());
    expect(store.getNode(rect.id)?.effects).toBeUndefined();
  });

  it('v39.3: adds a background blur with glass controls, seeds a translucent fill, edits, toggles and removes', async () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    await renderInspector(store, [rect.id]);

    const add = [...container.querySelectorAll<HTMLButtonElement>('.effects-section .paint-add')].find(
      (button) => button.textContent?.includes('Background blur'),
    );
    expect(add).toBeDefined();
    await act(async () => add!.click());
    const glass = store.getNode(rect.id)?.effects?.backgroundBlur;
    expect(glass).toEqual({ radius: 12, brightness: 100, opacity: 100, visible: true });
    // The opaque default fill was seeded translucent in the SAME undo step.
    expect(store.getNode(rect.id)?.fills?.[0]?.opacity).toBe(0.3);

    // One Ctrl+Z reverts both the effect and the fill seed.
    await act(async () => store.undo());
    expect(store.getNode(rect.id)?.effects?.backgroundBlur).toBeUndefined();
    expect(store.getNode(rect.id)?.fills?.[0]?.opacity).toBe(1);
    await act(async () => store.redo());

    // The background block owns the Amount / Brightness / Opacity fields.
    const amountField = container.querySelector<HTMLInputElement>(
      '.effect-block input[aria-label="Amount"]',
    );
    expect(amountField).not.toBeNull();
    await act(async () => valueSetter(amountField!, '30'));
    expect(store.getNode(rect.id)?.effects?.backgroundBlur?.radius).toBe(30);

    const brightnessField = container.querySelector<HTMLInputElement>(
      '.effect-block input[aria-label="Glass brightness"]',
    );
    expect(brightnessField).not.toBeNull();
    await act(async () => valueSetter(brightnessField!, '130'));
    expect(store.getNode(rect.id)?.effects?.backgroundBlur?.brightness).toBe(130);

    const opacityField = container.querySelector<HTMLInputElement>(
      '.effect-block input[aria-label="Glass opacity"]',
    );
    expect(opacityField).not.toBeNull();
    await act(async () => valueSetter(opacityField!, '60'));
    expect(store.getNode(rect.id)?.effects?.backgroundBlur?.opacity).toBe(60);

    // v39.4: the saturation control completes the glass panel.
    const saturationField = container.querySelector<HTMLInputElement>(
      '.effect-block input[aria-label="Glass saturation"]',
    );
    expect(saturationField).not.toBeNull();
    await act(async () => valueSetter(saturationField!, '140'));
    expect(store.getNode(rect.id)?.effects?.backgroundBlur?.saturation).toBe(140);

    const toggle = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Toggle background blur"]',
    );
    await act(async () => toggle!.click());
    const hidden = store.getNode(rect.id)?.effects?.backgroundBlur;
    expect(hidden?.visible).toBe(false);
    expect(hidden?.radius).toBe(30);
    expect(hidden?.brightness).toBe(130);
    expect(hidden?.saturation).toBe(140);
    expect(hidden?.opacity).toBe(60);

    const remove = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove background blur"]',
    );
    await act(async () => remove!.click());
    expect(store.getNode(rect.id)?.effects).toBeUndefined();
  });

  it('v39.3: adds background blur without touching an already-translucent fill', async () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    store.update(rect.id, { fills: [{ type: 'solid', color: '#ffffff', opacity: 0.2 }] });
    await renderInspector(store, [rect.id]);
    const add = [...container.querySelectorAll<HTMLButtonElement>('.effects-section .paint-add')].find(
      (button) => button.textContent?.includes('Background blur'),
    );
    await act(async () => add!.click());
    expect(store.getNode(rect.id)?.effects?.backgroundBlur).toBeDefined();
    expect(store.getNode(rect.id)?.fills?.[0]?.opacity).toBe(0.2);
  });

  it('v39.3: offers the one-click translucent-fill fix while the fill hides the glass', async () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    // An existing glass node whose fill is still opaque (a v39.2 document).
    store.setEffects(rect.id, { backgroundBlur: { radius: 10, visible: true } });
    await renderInspector(store, [rect.id]);

    const fix = [...container.querySelectorAll<HTMLButtonElement>('.effects-section .paint-add')].find(
      (button) => button.textContent?.includes('30%'),
    );
    expect(fix).toBeDefined();
    await act(async () => fix!.click());
    expect(store.getNode(rect.id)?.fills?.[0]?.opacity).toBe(0.3);

    // Once translucent, the hint is gone.
    await renderInspector(store, [rect.id]);
    const fixGone = [...container.querySelectorAll<HTMLButtonElement>('.effects-section .paint-add')].find(
      (button) => button.textContent?.includes('30%'),
    );
    expect(fixGone).toBeUndefined();
  });

  it('v39.2: removing the layer blur keeps a configured background blur', async () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    store.setEffects(rect.id, {
      layerBlur: { radius: 6, visible: true },
      backgroundBlur: { radius: 10, visible: true },
    });
    await renderInspector(store, [rect.id]);
    const remove = container.querySelector<HTMLButtonElement>('button[aria-label="Remove layer blur"]');
    await act(async () => remove!.click());
    const effects = store.getNode(rect.id)?.effects;
    expect(effects?.layerBlur).toBeUndefined();
    expect(effects?.backgroundBlur).toEqual({ radius: 10, visible: true });
  });

  it('undo removes an effect added through the inspector', async () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    await renderInspector(store, [rect.id]);
    const add = container.querySelector<HTMLButtonElement>('.effects-section .paint-add');
    await act(async () => add!.click());
    expect(store.getNode(rect.id)?.effects?.dropShadow).toBeDefined();
    store.undo();
    expect(store.getNode(rect.id)?.effects).toBeUndefined();
  });

  it('v40: hiding the glass returns the seeded fill to opaque in the SAME undo step', async () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    await renderInspector(store, [rect.id]);
    const add = [...container.querySelectorAll<HTMLButtonElement>('.effects-section .paint-add')].find(
      (button) => button.textContent?.includes('Background blur'),
    );
    await act(async () => add!.click());
    expect(store.getNode(rect.id)?.fills?.[0]?.opacity).toBe(0.3);

    const toggle = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Toggle background blur"]',
    );
    await act(async () => toggle!.click());
    // Hidden = the shape's plain, pre-glass look: effect off AND fill opaque.
    expect(store.getNode(rect.id)?.effects?.backgroundBlur?.visible).toBe(false);
    expect(store.getNode(rect.id)?.fills?.[0]?.opacity).toBe(1);

    // One Ctrl+Z reverses the whole toggle (effect AND fill).
    await act(async () => store.undo());
    expect(store.getNode(rect.id)?.effects?.backgroundBlur?.visible).toBe(true);
    expect(store.getNode(rect.id)?.fills?.[0]?.opacity).toBe(0.3);
  });

  it('v40: showing the glass again re-seeds an opaque fill so the blur reads through', async () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    // A hidden glass over a restored opaque fill — the state a hide leaves behind.
    store.setEffects(rect.id, { backgroundBlur: { radius: 10, visible: false } });
    await renderInspector(store, [rect.id]);
    const toggle = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Toggle background blur"]',
    );
    await act(async () => toggle!.click());
    expect(store.getNode(rect.id)?.effects?.backgroundBlur?.visible).toBe(true);
    expect(store.getNode(rect.id)?.fills?.[0]?.opacity).toBe(0.3);
  });

  it('v40: a fill the user changed in between is left alone when hiding', async () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    await renderInspector(store, [rect.id]);
    const add = [...container.querySelectorAll<HTMLButtonElement>('.effects-section .paint-add')].find(
      (button) => button.textContent?.includes('Background blur'),
    );
    await act(async () => add!.click());
    // The user deliberately tunes the fill after the seed.
    await act(async () =>
      store.update(rect.id, { fills: [{ type: 'solid', color: '#d9d9d9', opacity: 0.55 }] }),
    );
    const toggle = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Toggle background blur"]',
    );
    await act(async () => toggle!.click());
    expect(store.getNode(rect.id)?.effects?.backgroundBlur?.visible).toBe(false);
    expect(store.getNode(rect.id)?.fills?.[0]?.opacity).toBe(0.55);
  });
});

// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ColorPickerPopover,
  hexToHsv,
  hsvToHex,
  pushRecentColor,
  readRecentColors,
} from './ColorPicker';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  window.localStorage.clear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe('hsv ↔ hex helpers', () => {
  it('round-trips primary and grey colours', () => {
    for (const hex of ['#ff0000', '#00ff00', '#0000ff', '#d9d9d9', '#000000', '#ffffff']) {
      expect(hsvToHex(hexToHsv(hex))).toBe(hex.toUpperCase());
    }
  });

  it('reads hue, saturation and value from a colour', () => {
    expect(hexToHsv('#ff0000')).toEqual({ h: 0, s: 1, v: 1 });
    const cyan = hexToHsv('#00ffff');
    expect(cyan.h).toBeCloseTo(180, 6);
    expect(cyan.s).toBe(1);
    expect(cyan.v).toBe(1);
  });

  it('falls back to black on unparseable input', () => {
    expect(hexToHsv('not-a-color')).toEqual({ h: 0, s: 0, v: 0 });
  });
});

describe('recents', () => {
  it('stores colours newest-first without duplicates', () => {
    pushRecentColor('#ff0000');
    pushRecentColor('#00ff00');
    pushRecentColor('#ff0000');
    expect(readRecentColors()).toEqual(['#FF0000', '#00FF00']);
  });

  it('caps the strip at fourteen entries', () => {
    for (let i = 0; i < 20; i += 1) {
      pushRecentColor(`#${(i + 1).toString(16).padStart(2, '0')}0000`);
    }
    expect(readRecentColors()).toHaveLength(14);
  });
});

describe('ColorPickerPopover', () => {
  interface HostProps {
    readonly onLive: (hex: string) => void;
    readonly onCommit: (hex: string) => void;
    readonly onClose: () => void;
  }

  /** Mounts the popover anchored to a real swatch div inside the container. */
  async function mountPicker(props?: Partial<HostProps>): Promise<void> {
    const anchor = document.createElement('div');
    container.appendChild(anchor);
    await act(async () => {
      root.render(
        <ColorPickerPopover
          hex="#d9d9d9"
          anchor={anchor}
          onLive={props?.onLive ?? (() => {})}
          onCommit={props?.onCommit ?? (() => {})}
          onClose={props?.onClose ?? (() => {})}
        />,
      );
    });
  }

  const picker = (): HTMLElement => {
    const element = document.querySelector('.color-picker');
    if (element === null) throw new Error('picker not mounted');
    return element as HTMLElement;
  };

  it('renders the SV pad, hue slider, hex field and RGB fields for the colour', async () => {
    await mountPicker();
    expect(picker().querySelector('.color-picker-sv')).not.toBeNull();
    expect(picker().querySelector('.color-picker-hue')).not.toBeNull();
    const hexInput = picker().querySelector<HTMLInputElement>('input.paint-hex');
    expect(hexInput?.value).toBe('#D9D9D9');
    const numbers = [...picker().querySelectorAll<HTMLInputElement>('input.paint-num-input')];
    expect(numbers.map((input) => input.value)).toEqual(['217', '217', '217']);
  });

  it('commits a typed hex immediately', async () => {
    const onCommit = vi.fn();
    await mountPicker({ onCommit });
    const hexInput = picker().querySelector<HTMLInputElement>('input.paint-hex');
    if (hexInput === null) throw new Error('hex input missing');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (setter === undefined) throw new Error('value setter missing');
    await act(async () => {
      setter.call(hexInput, '#3366ff');
      hexInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(onCommit).toHaveBeenCalledWith('#3366FF');
  });

  it('ignores half-typed hex without committing a guess', async () => {
    const onCommit = vi.fn();
    await mountPicker({ onCommit });
    const hexInput = picker().querySelector<HTMLInputElement>('input.paint-hex');
    if (hexInput === null) throw new Error('hex input missing');
    await act(async () => {
      hexInput.value = '#33';
      hexInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('closes on Escape', async () => {
    const onClose = vi.fn();
    await mountPicker({ onClose });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on an outside pointerdown but not on picker or swatch clicks', async () => {
    const onClose = vi.fn();
    const anchor = document.createElement('div');
    container.appendChild(anchor);
    const outside = document.createElement('div');
    document.body.appendChild(outside);
    try {
      await act(async () => {
        root.render(
          <ColorPickerPopover
            hex="#ffffff"
            anchor={anchor}
            onLive={() => {}}
            onCommit={() => {}}
            onClose={onClose}
          />,
        );
      });
      await act(async () => {
        picker().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
        anchor.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      });
      expect(onClose).not.toHaveBeenCalled();
      await act(async () => {
        outside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      outside.remove();
    }
  });

  it('commits a recent swatch on click', async () => {
    pushRecentColor('#123456');
    const onCommit = vi.fn();
    await mountPicker({ onCommit });
    const recent = picker().querySelector<HTMLButtonElement>('.color-picker-recent');
    if (recent === null) throw new Error('recents strip missing');
    await act(async () => recent.click());
    expect(onCommit).toHaveBeenCalledWith('#123456');
  });

  it('files the current colour into recents when the picker unmounts', async () => {
    await mountPicker();
    expect(readRecentColors()).toEqual([]);
    await act(async () => root.unmount());
    root = createRoot(container);
    expect(readRecentColors()).toEqual(['#D9D9D9']);
  });
});

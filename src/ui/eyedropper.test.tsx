// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EyedropperButton,
  EyedropperOverlay,
  parseCssColor,
  rgbToHex,
  sampleColorAtPoint,
  sampleDomColor,
} from './eyedropper';

let container: HTMLDivElement;
let fixtureHost: HTMLDivElement;
let root: Root;

// jsdom has no elementFromPoint; define it once so tests can mock per case.
const elementFromPointMock = vi.fn<(x: number, y: number) => Element | null>();
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  fixtureHost = document.createElement('div');
  document.body.appendChild(container);
  document.body.appendChild(fixtureHost);
  root = createRoot(container);
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    writable: true,
    value: elementFromPointMock,
  });
  elementFromPointMock.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  fixtureHost.remove();
  vi.restoreAllMocks();
});


// jsdom lacks PointerEvent; a MouseEvent with the same type drives React's
// synthetic pointer handlers just the same.
const pointerEvent = (type: string, init: MouseEventInit): Event =>
  new MouseEvent(type, init);

describe('colour parsing helpers', () => {
  it('parses rgb/rgba/transparent computed-style values', () => {
    expect(parseCssColor('rgb(255, 136, 0)')).toEqual({ r: 255, g: 136, b: 0, a: 1 });
    expect(parseCssColor('rgba(12, 34, 56, 0.5)')).toEqual({ r: 12, g: 34, b: 56, a: 0.5 });
    expect(parseCssColor('transparent')).toBeNull();
    expect(parseCssColor('')).toBeNull();
    expect(parseCssColor('not-a-color')).toBeNull();
  });

  it('formats opaque rgb as #rrggbb', () => {
    expect(rgbToHex({ r: 255, g: 0, b: 16, a: 1 })).toBe('#ff0010');
    expect(rgbToHex({ r: 0, g: 0, b: 0, a: 0 })).toBe('#000000');
  });
});

describe('DOM colour sampling', () => {
  it('walks up from the element under the point to the first opaque colour', () => {
    const inner = document.createElement('div');
    inner.style.backgroundColor = 'rgb(18, 52, 86)';
    container.appendChild(inner);
    elementFromPointMock.mockReturnValue(inner);

    expect(sampleDomColor(10, 10)).toBe('#123456');
    expect(elementFromPointMock).toHaveBeenCalledWith(10, 10);
  });

  it('skips transparent layers and keeps climbing to an opaque ancestor', () => {
    const outer = document.createElement('div');
    Object.defineProperty(outer, 'ownerDocument', { value: document });
    const inner = document.createElement('div');
    outer.appendChild(inner);
    container.appendChild(outer);

    const computed = vi
      .spyOn(window, 'getComputedStyle')
      .mockImplementation((element: Element) => {
        const opaque = element === outer;
        return {
          backgroundColor: opaque ? 'rgb(1, 2, 3)' : 'rgba(0, 0, 0, 0)',
        } as CSSStyleDeclaration;
      });
    elementFromPointMock.mockReturnValue(inner);

    expect(sampleDomColor(5, 5)).toBe('#010203');
    expect(computed).toHaveBeenCalled();
  });

  it('returns null when nothing opaque is under the point', () => {
    elementFromPointMock.mockReturnValue(null);
    expect(sampleDomColor(1, 1)).toBeNull();
  });

  it('suspends the overlay while probing and restores it afterwards', () => {
    const overlay = document.createElement('div');
    document.body.appendChild(overlay);
    const target = document.createElement('div');
    target.style.backgroundColor = 'rgb(9, 9, 9)';
    container.appendChild(target);
    elementFromPointMock.mockImplementation(() => {
      // While the probe runs, the overlay must be click-transparent.
      expect(overlay.style.pointerEvents).toBe('none');
      return target;
    });

    expect(sampleDomColor(3, 3, [overlay])).toBe('#090909');
    expect(overlay.style.pointerEvents).toBe('');
    overlay.remove();
  });
});

describe('point sampling', () => {
  it('prefers a stage-canvas pixel when the point is over the canvas', () => {
    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.width = 100;
    canvas.height = 50;
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 100,
      bottom: 50,
      width: 100,
      height: 50,
      toJSON: () => ({}),
    } as DOMRect);
    fixtureHost.appendChild(canvas);

    const drawImage = vi.fn();
    const getImageData = vi.fn(() => ({
      data: new Uint8ClampedArray([250, 120, 30, 255]),
    }));
    vi.spyOn(canvas, 'getContext').mockReturnValue({
      drawImage,
      getImageData,
    } as unknown as CanvasRenderingContext2D);
    const offscreenCtx = { drawImage, getImageData };
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      if (tag === 'canvas') {
        const element = originalCreateElement('canvas');
        vi.spyOn(element, 'getContext').mockReturnValue(
          offscreenCtx as unknown as CanvasRenderingContext2D,
        );
        return element;
      }
      return originalCreateElement(tag);
    }) as typeof document.createElement);

    expect(sampleColorAtPoint(40, 20)).toBe('#fa781e');
    expect(drawImage).toHaveBeenCalled();
    expect(getImageData).toHaveBeenCalled();
  });

  it('falls through to the DOM when no canvas is present', () => {
    const target = document.createElement('div');
    target.style.backgroundColor = 'rgb(66, 66, 66)';
    container.appendChild(target);
    elementFromPointMock.mockReturnValue(target);
    expect(sampleColorAtPoint(7, 7)).toBe('#424242');
  });
});

describe('EyedropperOverlay', () => {
  it('commits the sampled colour on a left click and closes', async () => {
    const target = document.createElement('div');
    target.style.backgroundColor = 'rgb(16, 32, 64)';
    fixtureHost.appendChild(target);
    elementFromPointMock.mockReturnValue(target);

    const onPick = vi.fn();
    const onCancel = vi.fn();
    await act(async () => {
      root.render(<EyedropperOverlay onPick={onPick} onCancel={onCancel} />);
    });

    const overlay = container.querySelector('.eyedropper-overlay') as HTMLElement;
    expect(overlay).not.toBeNull();

    await act(async () => {
      overlay.dispatchEvent(
        pointerEvent('pointerdown', {
          bubbles: true,
          button: 0,
          clientX: 8,
          clientY: 8,
        }),
      );
    });

    expect(onPick).toHaveBeenCalledWith('#102040');
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('cancels on Escape and on a right click', async () => {
    const onPick = vi.fn();
    const onCancel = vi.fn();
    await act(async () => {
      root.render(<EyedropperOverlay onPick={onPick} onCancel={onCancel} />);
    });
    const overlay = container.querySelector('.eyedropper-overlay') as HTMLElement;

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);

    await act(async () => {
      overlay.dispatchEvent(
        pointerEvent('pointerdown', { bubbles: true, button: 2, clientX: 1, clientY: 1 }),
      );
    });
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onPick).not.toHaveBeenCalled();
  });

  it('shows a live preview chip on pointer move', async () => {
    const target = document.createElement('div');
    target.style.backgroundColor = 'rgb(250, 250, 250)';
    fixtureHost.appendChild(target);
    elementFromPointMock.mockReturnValue(target);

    await act(async () => {
      root.render(<EyedropperOverlay onPick={() => {}} onCancel={() => {}} />);
    });
    const overlay = container.querySelector('.eyedropper-overlay') as HTMLElement;

    await act(async () => {
      overlay.dispatchEvent(
        pointerEvent('pointermove', { bubbles: true, clientX: 20, clientY: 20 }),
      );
    });
    // rAF-coalesced: flush one frame.
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });

    const chip = container.querySelector('.eyedropper-chip-hex');
    expect(chip?.textContent).toBe('#fafafa');
  });
});

describe('EyedropperButton', () => {
  it('opens the overlay on click and hands the picked colour to onPick', async () => {
    const target = document.createElement('div');
    target.style.backgroundColor = 'rgb(0, 200, 100)';
    fixtureHost.appendChild(target);
    elementFromPointMock.mockReturnValue(target);

    const onPick = vi.fn();
    await act(async () => {
      root.render(<EyedropperButton onPick={onPick} />);
    });

    const button = container.querySelector('.eyedropper-btn') as HTMLButtonElement;
    expect(button.getAttribute('aria-label')).toBe('Pick Color From Screen');

    await act(async () => {
      button.click();
    });
    expect(container.querySelector('.eyedropper-overlay')).not.toBeNull();

    const overlay = container.querySelector('.eyedropper-overlay') as HTMLElement;
    await act(async () => {
      overlay.dispatchEvent(
        pointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 4, clientY: 4 }),
      );
    });

    expect(onPick).toHaveBeenCalledWith('#00c864');
    // The overlay closes after the commit.
    expect(container.querySelector('.eyedropper-overlay')).toBeNull();
  });
});

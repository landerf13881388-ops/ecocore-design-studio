// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GradientEditor } from './GradientEditor';
import type { GradientPaint } from '../engine';
import { DEFAULT_LINEAR_GRADIENT, DEFAULT_RADIAL_GRADIENT } from '../engine';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const PAINT: GradientPaint = {
  type: 'gradient',
  opacity: 1,
  gradient: { ...DEFAULT_LINEAR_GRADIENT },
  stops: [
    { position: 0, color: '#FF0000', alpha: 1 },
    { position: 1, color: '#0000FF', alpha: 1 },
  ],
};

/** React's controlled inputs track values: type through the native setter. */
function typeValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function renderEditor(overrides?: {
  paint?: GradientPaint;
  onChange?: (paint: GradientPaint) => void;
}): Promise<readonly GradientPaint[]> {
  const changes: GradientPaint[] = [];
  const paint = overrides?.paint ?? PAINT;
  const onChange = overrides?.onChange ?? ((next: GradientPaint) => changes.push(next));
  await act(async () => {
    root.render(<GradientEditor paint={paint} size={{ width: 200, height: 100 }} onChange={onChange} />);
  });
  return changes;
}

describe('GradientEditor', () => {
  it('renders the type selector, strip and one handle per stop', async () => {
    await renderEditor();
    const editor = container.querySelector('[data-testid="gradient-editor"]');
    expect(editor).not.toBeNull();
    const type = container.querySelector<HTMLSelectElement>('select[aria-label="Gradient type"]');
    expect(type?.value).toBe('linear');
    expect(container.querySelectorAll('.gradient-stop')).toHaveLength(2);
  });

  it('adds a stop when the strip is clicked, with the interpolated colour', async () => {
    const changes = await renderEditor();
    const strip = container.querySelector<HTMLDivElement>('[data-testid="gradient-strip"]');
    if (strip === null) throw new Error('strip missing');
    strip.getBoundingClientRect = () =>
      ({ left: 0, width: 200, top: 0, height: 18 } as DOMRect);
    await act(async () => {
      strip.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 100 }));
    });
    expect(changes).toHaveLength(1);
    expect(changes[0]?.stops).toHaveLength(3);
    const added = changes[0]?.stops.find((stop) => stop.position === 0.5);
    // Halfway between red and blue in sRGB.
    expect(added?.color).toBe('#800080');
  });

  it('edits the selected stop colour through the hex field', async () => {
    const changes = await renderEditor();
    const hex = container.querySelector<HTMLInputElement>('input[aria-label="Stop colour hex"]');
    if (hex === null) throw new Error('hex field missing');
    await act(async () => {
      typeValue(hex, '#123456');
    });
    expect(changes).toHaveLength(1);
    expect(changes[0]?.stops[0]?.color).toBe('#123456');
  });

  it('edits stop position and alpha as percentages', async () => {
    const changes = await renderEditor();
    const position = container.querySelector<HTMLInputElement>('input[aria-label="Stop position"]');
    if (position === null) throw new Error('position field missing');
    await act(async () => {
      typeValue(position, '40');
    });
    expect(changes[0]?.stops[0]?.position).toBe(0.4);
  });

  it('rewrites the endpoints when the angle changes', async () => {
    const changes = await renderEditor();
    const angle = container.querySelector<HTMLInputElement>('input[aria-label="Gradient angle"]');
    if (angle === null) throw new Error('angle field missing');
    await act(async () => {
      typeValue(angle, '90');
    });
    expect(changes).toHaveLength(1);
    const gradient = changes[0]?.gradient;
    expect(gradient?.type).toBe('linear');
    if (gradient?.type === 'linear') {
      expect(gradient.start.y).toBeLessThan(0.5);
      expect(gradient.end.y).toBeGreaterThan(0.5);
    }
  });

  it('switches between linear and radial, keeping the stops', async () => {
    const changes = await renderEditor();
    const type = container.querySelector<HTMLSelectElement>('select[aria-label="Gradient type"]');
    if (type === null) throw new Error('type select missing');
    await act(async () => {
      type.value = 'radial';
      type.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(changes[0]?.gradient).toEqual({ ...DEFAULT_RADIAL_GRADIENT });
    expect(changes[0]?.stops).toEqual(PAINT.stops);
  });

  it('hides the stop remove button while only two stops remain', async () => {
    await renderEditor();
    expect(container.querySelector('button[aria-label="Remove colour stop"]')).toBeNull();
  });

  it('offers the stop remove button with three or more stops', async () => {
    const changes = await renderEditor({
      paint: {
        ...PAINT,
        stops: [
          ...PAINT.stops,
          { position: 0.5, color: '#FFFFFF', alpha: 1 },
        ],
      },
    });
    const remove = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove colour stop"]',
    );
    expect(remove).not.toBeNull();
    await act(async () => remove?.click());
    expect(changes[0]?.stops).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// v42 — dragging stop handles along the strip
// ---------------------------------------------------------------------------

import { ScrubBatchContext } from './fields';
import type { ScrubBatch } from './fields';

/** jsdom rects are empty: pin the strip to a known 200px-wide box. */
function pinStripRect(left = 0, width = 200): void {
  const wrap = container.querySelector<HTMLElement>('.gradient-strip-wrap');
  if (wrap === null) throw new Error('strip wrap missing');
  vi.spyOn(wrap, 'getBoundingClientRect').mockReturnValue({
    left,
    top: 0,
    right: left + width,
    bottom: 26,
    width,
    height: 26,
    x: left,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect);
}

function pointerOn(handle: Element, type: string, clientX: number): void {
  handle.dispatchEvent(
    new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX }),
  );
}

function handleByLabel(label: string): HTMLButtonElement {
  const handle = container.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`,
  );
  if (handle === null) throw new Error(`no stop handle "${label}"`);
  return handle;
}

describe('GradientEditor stop dragging (v42)', () => {
  it('drags a stop to a new position and commits live', async () => {
    const changes = await renderEditor();
    pinStripRect();
    const blue = handleByLabel('Colour stop at 100%');

    await act(async () => {
      pointerOn(blue, 'pointerdown', 200);
      pointerOn(blue, 'pointermove', 50); // 50/200 → position 0.25
      pointerOn(blue, 'pointerup', 50);
    });

    const last = changes.at(-1);
    expect(last?.stops).toHaveLength(2);
    expect(last?.stops[0]).toMatchObject({ position: 0, color: '#FF0000' });
    expect(last?.stops[1]).toMatchObject({ position: 0.25, color: '#0000FF' });
    // The handle follows: re-rendered with the owner's new paint, its label
    // now reads the new spot (the owner passes the committed paint back).
    await act(async () => {
      root.render(
        <GradientEditor
          paint={changes.at(-1) ?? PAINT}
          size={{ width: 200, height: 100 }}
          onChange={() => {}}
        />,
      );
    });
    expect(
      container.querySelector('button[aria-label="Colour stop at 25%"]'),
    ).not.toBeNull();
  });

  it('clamps drags to the strip edges', async () => {
    const changes = await renderEditor();
    pinStripRect();
    const red = handleByLabel('Colour stop at 0%');

    await act(async () => {
      pointerOn(red, 'pointerdown', 0);
      pointerOn(red, 'pointermove', 60); // → 0.3
      pointerOn(red, 'pointermove', -500); // far past the left edge → 0
      pointerOn(red, 'pointerup', -500);
    });
    expect(changes.at(-2)?.stops[0]).toMatchObject({ position: 0.3 });
    expect(changes.at(-1)?.stops[0]).toMatchObject({ position: 0 });
  });

  it('folds the whole drag into one scrub transaction (one Ctrl+Z)', async () => {
    const calls: string[] = [];
    const batch: ScrubBatch = {
      begin: (label) => calls.push(`begin:${label}`),
      end: () => calls.push('end'),
    };
    const changes: GradientPaint[] = [];
    await act(async () => {
      root.render(
        <ScrubBatchContext.Provider value={batch}>
          <GradientEditor
            paint={PAINT}
            size={{ width: 200, height: 100 }}
            onChange={(next) => changes.push(next)}
          />
        </ScrubBatchContext.Provider>,
      );
    });
    pinStripRect();
    const blue = handleByLabel('Colour stop at 100%');

    await act(async () => {
      pointerOn(blue, 'pointerdown', 200);
      pointerOn(blue, 'pointermove', 150);
      pointerOn(blue, 'pointermove', 100);
      pointerOn(blue, 'pointermove', 50);
      pointerOn(blue, 'pointerup', 50);
    });

    expect(calls).toEqual(['begin:Change fill', 'end']);
    expect(changes).toHaveLength(3); // one live commit per move, one entry
  });

  it('opens no transaction when a handle is clicked without moving', async () => {
    const calls: string[] = [];
    const batch: ScrubBatch = {
      begin: (label) => calls.push(`begin:${label}`),
      end: () => calls.push('end'),
    };
    await act(async () => {
      root.render(
        <ScrubBatchContext.Provider value={batch}>
          <GradientEditor
            paint={PAINT}
            size={{ width: 200, height: 100 }}
            onChange={() => {}}
          />
        </ScrubBatchContext.Provider>,
      );
    });
    pinStripRect();
    const blue = handleByLabel('Colour stop at 100%');

    await act(async () => {
      pointerOn(blue, 'pointerdown', 200);
      pointerOn(blue, 'pointerup', 200);
    });
    expect(calls).toEqual([]);
  });
});

// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createFrame,
  createRect,
  createText,
  DocumentStore,
  leavesBounds,
  collectScaleLeaves,
} from '../engine';
import type { GradientPaint } from '../engine';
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

/** React-controlled inputs ignore direct value writes; go through the setter. */
function setDomValue(element: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(element),
    'value',
  )?.set;
  if (setter === undefined) throw new Error('DOM value setter is unavailable');
  setter.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

function inputByLabel(label: string): HTMLInputElement {
  const element = container.querySelector<HTMLInputElement>(
    `[aria-label="${label}"]`,
  );
  if (element === null) throw new Error(`Missing input: ${label}`);
  return element;
}

async function renderInspector(
  store: DocumentStore,
  selection: readonly string[],
): Promise<void> {
  await act(async () => {
    root.render(
      <Inspector
        store={store}
        selection={selection}
        onDelete={() => {}}
        onAlign={() => {}}
        onCreateInstance={() => {}}
        onResetInstanceOverrides={() => {}}
        onSyncInstanceStructure={() => {}}
      />,
    );
  });
}

describe('Inspector multi-selection properties', () => {
  it('applies one fill colour to every selected layer, keeping each opacity', async () => {
    const store = new DocumentStore();
    const first = store.add(
      createRect({
        position: { x: 0, y: 0 },
        size: { width: 40, height: 30 },
        fills: [{ type: 'solid', color: '#111111', opacity: 1 }],
      }),
      store.rootId,
    );
    const second = store.add(
      createRect({
        position: { x: 60, y: 0 },
        size: { width: 40, height: 30 },
        fills: [{ type: 'solid', color: '#222222', opacity: 0.5 }],
      }),
      store.rootId,
    );
    await renderInspector(store, [first.id, second.id]);

    const hex = inputByLabel('Fill hex');
    await act(async () => {
      setDomValue(hex, 'ff0000');
    });

    expect(store.document.nodes[first.id]?.type === 'rect').toBe(true);
    const nodes = store.document.nodes;
    const firstNode = nodes[first.id];
    const secondNode = nodes[second.id];
    if (firstNode?.type !== 'rect' || secondNode?.type !== 'rect') {
      throw new Error('nodes vanished');
    }
    expect(firstNode.fills[0]).toMatchObject({ type: 'solid', color: '#FF0000', opacity: 1 });
    // The other layer keeps its own opacity — colour is the shared property.
    expect(secondNode.fills[0]).toMatchObject({ type: 'solid', color: '#FF0000', opacity: 0.5 });
  });

  it('applies one corner radius to every selected rect and shows Mixed when they differ', async () => {
    const store = new DocumentStore();
    const first = store.add(
      createRect({ position: { x: 0, y: 0 }, size: { width: 40, height: 30 } }),
      store.rootId,
    );
    const second = store.add(
      createRect({ position: { x: 60, y: 0 }, size: { width: 60, height: 50 } }),
      store.rootId,
    );
    store.update(second.id, { cornerRadius: 4 }, 'test');
    await renderInspector(store, [first.id, second.id]);

    const field = inputByLabel('Corner radius');
    // The two radii differ: the field shows the Mixed placeholder.
    expect(field.placeholder).toBe('Mixed');

    await act(async () => {
      setDomValue(field, '8');
      // React maps onBlur to the native focusout, which bubbles.
      field.dispatchEvent(new Event('focusout', { bubbles: true }));
    });

    const nodes = store.document.nodes;
    const firstNode = nodes[first.id];
    const secondNode = nodes[second.id];
    if (firstNode?.type !== 'rect' || secondNode?.type !== 'rect') {
      throw new Error('nodes vanished');
    }
    expect(firstNode.cornerRadius).toBe(8);
    expect(secondNode.cornerRadius).toBe(8);
    expect(firstNode.cornerRadii).toBeUndefined();
  });

  it('applies one opacity to every selected layer', async () => {
    const store = new DocumentStore();
    const first = store.add(
      createRect({ position: { x: 0, y: 0 }, size: { width: 40, height: 30 } }),
      store.rootId,
    );
    const second = store.add(
      createRect({ position: { x: 60, y: 0 }, size: { width: 40, height: 30 } }),
      store.rootId,
    );
    await renderInspector(store, [first.id, second.id]);

    const field = inputByLabel('Opacity');
    await act(async () => {
      setDomValue(field, '50');
      field.dispatchEvent(new Event('focusout', { bubbles: true }));
    });

    const nodes = store.document.nodes;
    expect(nodes[first.id]?.opacity).toBe(0.5);
    expect(nodes[second.id]?.opacity).toBe(0.5);
  });

  it('translates the whole selection when the bounding-box X is typed', async () => {
    const store = new DocumentStore();
    const first = store.add(
      createRect({ position: { x: 0, y: 0 }, size: { width: 40, height: 30 } }),
      store.rootId,
    );
    const second = store.add(
      createRect({ position: { x: 60, y: 10 }, size: { width: 40, height: 30 } }),
      store.rootId,
    );
    await renderInspector(store, [first.id, second.id]);

    await act(async () => {
      setDomValue(inputByLabel('Selection position X'), '100');
    });

    const nodes = store.document.nodes;
    const firstNode = nodes[first.id];
    const secondNode = nodes[second.id];
    if (firstNode?.type !== 'rect' || secondNode?.type !== 'rect') {
      throw new Error('nodes vanished');
    }
    // The bbox moved to X=100; both layers rode the same delta.
    expect(firstNode.position).toEqual({ x: 100, y: 0 });
    expect(secondNode.position).toEqual({ x: 160, y: 10 });
  });

  it('scales the whole selection when the bounding-box width is typed', async () => {
    const store = new DocumentStore();
    const first = store.add(
      createRect({ position: { x: 0, y: 0 }, size: { width: 40, height: 30 } }),
      store.rootId,
    );
    const second = store.add(
      createRect({ position: { x: 60, y: 0 }, size: { width: 40, height: 30 } }),
      store.rootId,
    );
    await renderInspector(store, [first.id, second.id]);

    await act(async () => {
      setDomValue(inputByLabel('Selection width'), '200');
    });

    const nodes = store.document.nodes;
    const firstNode = nodes[first.id];
    const secondNode = nodes[second.id];
    if (firstNode?.type !== 'rect' || secondNode?.type !== 'rect') {
      throw new Error('nodes vanished');
    }
    // 2x horizontal scale from the bbox top-left: heights stay (W scales the
    // width axis only, like Figma's independent W/H fields).
    expect(firstNode.size).toEqual({ width: 80, height: 30 });
    expect(firstNode.position).toEqual({ x: 0, y: 0 });
    expect(secondNode.size).toEqual({ width: 80, height: 30 });
    expect(secondNode.position).toEqual({ x: 120, y: 0 });
    const bounds = leavesBounds(
      nodes,
      collectScaleLeaves(nodes, [first.id, second.id]),
    );
    expect(bounds?.width).toBeCloseTo(200, 6);
    // And one Ctrl+Z reverts the whole typed scale.
    await act(async () => {
      store.undo();
    });
    const restored = store.document.nodes;
    expect(restored[first.id]?.size).toEqual({ width: 40, height: 30 });
    expect(restored[second.id]?.position).toEqual({ x: 60, y: 0 });
  });

  it('carries frame children along when scaling a selection with a frame', async () => {
    const store = new DocumentStore();
    const frame = store.add(
      createFrame({ position: { x: 0, y: 0 }, size: { width: 100, height: 100 } }),
      store.rootId,
    );
    const child = store.add(
      createRect({ position: { x: 10, y: 10 }, size: { width: 20, height: 20 } }),
      frame.id,
    );
    const other = store.add(
      createRect({ position: { x: 120, y: 0 }, size: { width: 40, height: 40 } }),
      store.rootId,
    );
    await renderInspector(store, [frame.id, other.id]);

    await act(async () => {
      setDomValue(inputByLabel('Selection width'), '320');
    });

    const nodes = store.document.nodes;
    const frameNode = nodes[frame.id];
    const childNode = nodes[child.id];
    const otherNode = nodes[other.id];
    if (frameNode?.type !== 'frame' || childNode?.type !== 'rect' || otherNode?.type !== 'rect') {
      throw new Error('nodes vanished');
    }
    // The frame doubles in width and its child rides the same mapping.
    expect(frameNode.size).toEqual({ width: 200, height: 100 });
    expect(childNode.size).toEqual({ width: 40, height: 20 });
    expect(childNode.position.x).toBeCloseTo(20, 6);
    expect(otherNode.position).toEqual({ x: 240, y: 0 });
    expect(otherNode.size).toEqual({ width: 80, height: 40 });
  });
});

describe('Inspector multi-selection gradient fills', () => {
  /** The first fill of a rect node, asserted to be a gradient. */
  function readGradient(nodes: DocumentStore['document']['nodes'], id: string): GradientPaint {
    const node = nodes[id];
    const fill = node?.type === 'rect' ? node.fills[0] : undefined;
    if (fill === undefined || fill.type !== 'gradient') throw new Error('no gradient fill');
    return fill;
  }

  function tabByLabel(label: string): HTMLButtonElement {
    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="tab"]'));
    const tab = tabs.find((candidate) => candidate.textContent === label);
    if (tab === undefined) throw new Error(`Missing tab: ${label}`);
    return tab;
  }

  it('converts every selected solid to a gradient of its own colour and edits them together', async () => {
    const store = new DocumentStore();
    const first = store.add(
      createRect({
        position: { x: 0, y: 0 },
        size: { width: 40, height: 30 },
        fills: [{ type: 'solid', color: '#111111', opacity: 1 }],
      }),
      store.rootId,
    );
    const second = store.add(
      createRect({
        position: { x: 60, y: 0 },
        size: { width: 40, height: 30 },
        fills: [{ type: 'solid', color: '#222222', opacity: 1 }],
      }),
      store.rootId,
    );
    await renderInspector(store, [first.id, second.id]);

    // The toggle starts in Solid mode.
    expect(tabByLabel('Solid').getAttribute('aria-selected')).toBe('true');
    expect(tabByLabel('Gradient').getAttribute('aria-selected')).toBe('false');

    await act(async () => {
      tabByLabel('Gradient').click();
    });

    const nodes = store.document.nodes;
    const firstFill = readGradient(nodes, first.id);
    const secondFill = readGradient(nodes, second.id);
    // Each solid became a gradient seeded from its own colour — pixel-safe.
    expect(firstFill.stops.map((stop) => stop.color)).toEqual(['#111111', '#111111']);
    expect(secondFill.stops.map((stop) => stop.color)).toEqual(['#222222', '#222222']);
    // The shared editor is now visible.
    expect(container.querySelector('[data-testid="gradient-editor"]')).not.toBeNull();

    // One shared angle edit reaches every selected layer…
    const angle = inputByLabel('Gradient angle');
    await act(async () => {
      setDomValue(angle, '90');
      angle.dispatchEvent(new Event('focusout', { bubbles: true }));
    });
    const rotatedFirst = readGradient(store.document.nodes, first.id);
    const rotatedSecond = readGradient(store.document.nodes, second.id);
    expect(rotatedFirst.gradient).toEqual(rotatedSecond.gradient);
    expect(rotatedFirst.gradient.type).toBe('linear');
    if (rotatedFirst.gradient.type !== 'linear') throw new Error('unreachable');
    expect(rotatedFirst.gradient.start.y).toBeLessThan(rotatedFirst.gradient.end.y);
    // …while each layer keeps the colour seeds of its own conversion.
    expect(rotatedFirst.stops.map((stop) => stop.color)).toEqual(['#111111', '#111111']);
    expect(rotatedSecond.stops.map((stop) => stop.color)).toEqual(['#222222', '#222222']);
  });

  it('switches gradients back to per-layer solids keeping each first-stop colour', async () => {
    const store = new DocumentStore();
    const first = store.add(
      createRect({
        position: { x: 0, y: 0 },
        size: { width: 40, height: 30 },
        fills: [{ type: 'solid', color: '#111111', opacity: 1 }],
      }),
      store.rootId,
    );
    const second = store.add(
      createRect({
        position: { x: 60, y: 0 },
        size: { width: 40, height: 30 },
        fills: [{ type: 'solid', color: '#222222', opacity: 1 }],
      }),
      store.rootId,
    );
    await renderInspector(store, [first.id, second.id]);

    await act(async () => {
      tabByLabel('Gradient').click();
    });
    await act(async () => {
      tabByLabel('Solid').click();
    });

    const nodes = store.document.nodes;
    const firstNode = nodes[first.id];
    const secondNode = nodes[second.id];
    if (firstNode?.type !== 'rect' || secondNode?.type !== 'rect') {
      throw new Error('nodes vanished');
    }
    expect(firstNode.fills[0]).toMatchObject({ type: 'solid', color: '#111111', opacity: 1 });
    expect(secondNode.fills[0]).toMatchObject({ type: 'solid', color: '#222222', opacity: 1 });
  });

  it('applies one opacity to every gradient fill', async () => {
    const store = new DocumentStore();
    const first = store.add(
      createRect({
        position: { x: 0, y: 0 },
        size: { width: 40, height: 30 },
        fills: [{ type: 'solid', color: '#111111', opacity: 1 }],
      }),
      store.rootId,
    );
    const second = store.add(
      createRect({
        position: { x: 60, y: 0 },
        size: { width: 40, height: 30 },
        fills: [{ type: 'solid', color: '#222222', opacity: 1 }],
      }),
      store.rootId,
    );
    await renderInspector(store, [first.id, second.id]);

    await act(async () => {
      tabByLabel('Gradient').click();
    });
    const opacity = inputByLabel('Fill opacity');
    await act(async () => {
      setDomValue(opacity, '40');
      opacity.dispatchEvent(new Event('focusout', { bubbles: true }));
    });

    const nodes = store.document.nodes;
    expect(readGradient(nodes, first.id).opacity).toBeCloseTo(0.4, 6);
    expect(readGradient(nodes, second.id).opacity).toBeCloseTo(0.4, 6);
  });

  it('hides the gradient toggle when the selection includes a text layer', async () => {
    const store = new DocumentStore();
    const rect = store.add(
      createRect({
        position: { x: 0, y: 0 },
        size: { width: 40, height: 30 },
        fills: [{ type: 'solid', color: '#111111', opacity: 1 }],
      }),
      store.rootId,
    );
    const text = store.add(
      createText({
        name: 'Label',
        position: { x: 60, y: 0 },
        size: { width: 80, height: 24 },
        text: 'Hi',
        color: '#333333',
      }),
      store.rootId,
    );
    await renderInspector(store, [rect.id, text.id]);

    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="tab"]'));
    expect(tabs.find((tab) => tab.textContent === 'Gradient')).toBeUndefined();
    // The solid row still applies to both (text colour included).
    const hex = inputByLabel('Fill hex');
    await act(async () => {
      setDomValue(hex, 'ff0000');
    });
    const nodes = store.document.nodes;
    const rectNode = nodes[rect.id];
    const textNode = nodes[text.id];
    if (rectNode?.type !== 'rect' || textNode?.type !== 'text') throw new Error('nodes vanished');
    expect(rectNode.fills[0]).toMatchObject({ type: 'solid', color: '#FF0000' });
    expect(textNode.color).toBe('#FF0000');
  });
});

describe('Inspector single-selection numeric fields', () => {
  it('edits position and size numerically for a lone layer', async () => {
    const store = new DocumentStore();
    const rect = store.add(
      createRect({ position: { x: 10, y: 20 }, size: { width: 40, height: 30 } }),
      store.rootId,
    );
    await renderInspector(store, [rect.id]);

    await act(async () => {
      setDomValue(inputByLabel('Position X'), '33');
    });
    await act(async () => {
      setDomValue(inputByLabel('Position Y'), '-4');
    });
    await act(async () => {
      setDomValue(inputByLabel('Width'), '77');
    });
    await act(async () => {
      setDomValue(inputByLabel('Height'), '55');
    });

    const nodes = store.document.nodes;
    expect(nodes[rect.id]?.position).toEqual({ x: 33, y: -4 });
    expect(nodes[rect.id]?.size).toEqual({ width: 77, height: 55 });
  });
});

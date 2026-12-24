import { describe, expect, it } from 'vitest';
import {
  computeAutoLayoutDropIndex,
  computeAutoLayoutDropIndicator,
  createFrame,
  createRect,
  inferAutoLayoutForFrame,
  paintAutoLayoutOverlay,
} from '../index';
import type { NodeMap } from '../scene/scene';
import { createCamera } from '../viewport/camera';

describe('v53.5 Auto Layout correctness fixes', () => {
  it('ignores absolute children when inferring direction, gap, and padding', () => {
    const frame = createFrame({
      id: 'inference-frame',
      size: { width: 1200, height: 300 },
      children: ['first', 'overlay', 'second'],
    });
    const nodes = {
      [frame.id]: frame,
      first: createRect({ id: 'first', position: { x: 20, y: 40 }, size: { width: 60, height: 40 } }),
      overlay: createRect({
        id: 'overlay',
        position: { x: 1000, y: 12 },
        size: { width: 80, height: 80 },
        layoutPositioning: 'absolute',
      }),
      second: createRect({ id: 'second', position: { x: 100, y: 40 }, size: { width: 60, height: 40 } }),
    } as unknown as NodeMap;

    const inferred = inferAutoLayoutForFrame(nodes, frame.id);
    expect(inferred?.layoutMode).toBe('horizontal');
    expect(inferred?.itemSpacing).toBe(20);
    // The distant absolute overlay must not reduce the inferred right padding.
    expect(inferred?.padding).toEqual([40, 1040, 220, 20]);
    expect(inferred?.orderedChildIds).toEqual(['first', 'overlay', 'second']);
  });

  it('supports a moving block when computing the insertion index', () => {
    const frame = createFrame({
      id: 'drop-frame',
      size: { width: 320, height: 100 },
      layoutMode: 'horizontal',
      children: ['a', 'b', 'c'],
    });
    const nodes = {
      [frame.id]: frame,
      a: createRect({ id: 'a', position: { x: 10, y: 10 }, size: { width: 40, height: 40 } }),
      b: createRect({ id: 'b', position: { x: 60, y: 10 }, size: { width: 40, height: 40 } }),
      c: createRect({ id: 'c', position: { x: 110, y: 10 }, size: { width: 40, height: 40 } }),
    } as unknown as NodeMap;

    expect(computeAutoLayoutDropIndex(nodes, frame.id, { x: 0, y: 20 }, ['b', 'c'])).toBe(0);
    const indicator = computeAutoLayoutDropIndicator(
      nodes,
      frame.id,
      { x: 0, y: 20 },
      ['b', 'c'],
    );
    expect(indicator?.insertIndex).toBe(0);
  });

  it('uses the rotated visual footprint for insertion bars', () => {
    const frame = createFrame({
      id: 'rotated-drop-frame',
      size: { width: 240, height: 120 },
      layoutMode: 'horizontal',
      children: ['rotated', 'next'],
    });
    const nodes = {
      [frame.id]: frame,
      rotated: createRect({
        id: 'rotated',
        position: { x: 10, y: 20 },
        size: { width: 20, height: 40 },
        rotation: Math.PI / 2,
      }),
      next: createRect({ id: 'next', position: { x: 50, y: 20 }, size: { width: 20, height: 40 } }),
    } as unknown as NodeMap;

    const indicator = computeAutoLayoutDropIndicator(nodes, frame.id, { x: 55, y: 40 });
    expect(indicator?.insertIndex).toBe(1);
    // Rotated footprint: first item spans x=0..40; next starts at x=50.
    expect(indicator?.start.x).toBeCloseTo(45);
    expect(indicator!.end.y - indicator!.start.y).toBeCloseTo(40);
  });

  it('uses resolved padding in the drop indicator for an empty frame', () => {
    const frame = createFrame({
      id: 'empty-bound-frame',
      size: { width: 240, height: 120 },
      layoutMode: 'horizontal',
      padding: [8, 8, 8, 8],
      variableBindings: { paddingLeft: 'padding-token' },
      children: [],
    });
    const nodes = { [frame.id]: frame } as unknown as NodeMap;
    const indicator = computeAutoLayoutDropIndicator(
      nodes,
      frame.id,
      { x: 0, y: 0 },
      undefined,
      {
        'padding-token': {
          id: 'padding-token',
          name: 'Padding token',
          type: 'number',
          value: 30,
        },
      },
    );
    expect(indicator?.start.x).toBe(30);
  });

  it('uses resolved padding in the canvas overlay', () => {
    const frame = createFrame({
      id: 'bound-frame',
      position: { x: 0, y: 0 },
      size: { width: 240, height: 120 },
      layoutMode: 'horizontal',
      padding: [8, 8, 8, 8],
      variableBindings: { paddingLeft: 'padding-token' },
      children: ['child'],
    });
    const child = createRect({ id: 'child', position: { x: 30, y: 8 }, size: { width: 40, height: 40 } });
    const nodes = { [frame.id]: frame, child } as unknown as NodeMap;
    const strokeRects: Array<{ x: number; y: number; width: number; height: number }> = [];
    const context = {
      save: () => {},
      restore: () => {},
      transform: () => {},
      setLineDash: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      arcTo: () => {},
      closePath: () => {},
      stroke: () => {},
      fill: () => {},
      rect: () => {},
      fillRect: () => {},
      strokeRect: (x: number, y: number, width: number, height: number) =>
        strokeRects.push({ x, y, width, height }),
      fillText: () => {},
      measureText: (text: string) => ({ width: text.length * 6 }),
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    } as unknown as CanvasRenderingContext2D;

    paintAutoLayoutOverlay(
      context,
      nodes,
      [frame.id],
      null,
      createCamera({ zoom: 1 }),
      {
        'padding-token': {
          id: 'padding-token',
          name: 'Padding token',
          type: 'number',
          value: 30,
        },
      },
    );

    expect(strokeRects).toContainEqual({ x: 30, y: 8, width: 202, height: 104 });
  });
});

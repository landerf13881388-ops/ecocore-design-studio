import { beforeEach, describe, expect, it } from 'vitest';
import { createEllipse, createPathFromPoints, createRect } from '../scene/factory';
import { resetIdCounter } from '../scene/ids';
import { createCamera } from '../viewport/camera';
import { buildDrawList } from './drawlist';
import type { GradientFill } from './drawlist';
import type { NodeMap } from '../scene/scene';

const VIEWPORT = { width: 1000, height: 800 };

beforeEach(() => {
  resetIdCounter(0);
});

const GRADIENT = {
  type: 'gradient' as const,
  opacity: 0.8,
  gradient: { type: 'linear' as const, start: { x: 0, y: 0.5 }, end: { x: 1, y: 0.5 } },
  stops: [
    { position: 0, color: '#000000', alpha: 1 },
    { position: 1, color: '#FFFFFF', alpha: 0 },
  ],
};

describe('gradient fills in the draw list', () => {
  it('resolves a gradient paint on a rect with its geometry intact', () => {
    const nodes: NodeMap = {
      root: { ...createRect({ id: 'root' }), type: 'group' as const, children: ['box'] },
      box: createRect({
        id: 'box',
        size: { width: 200, height: 100 },
        fills: [GRADIENT],
      }),
    };
    const commands = buildDrawList(nodes, 'root', { camera: createCamera(), viewport: VIEWPORT });
    const rect = commands.find((command) => command.kind === 'rect');
    if (rect?.kind !== 'rect') throw new Error('rect command missing');
    expect(rect.fill?.type).toBe('gradient');
    const fill = rect.fill as GradientFill;
    expect(fill.opacity).toBe(0.8);
    expect(fill.gradient).toEqual(GRADIENT.gradient);
    expect(fill.stops).toEqual(GRADIENT.stops);
  });

  it('resolves gradient fills on ellipses and paths too', () => {
    const nodes: NodeMap = {
      root: { ...createRect({ id: 'root' }), type: 'group' as const, children: ['e', 'p'] },
      e: createEllipse({ id: 'e', fills: [GRADIENT] }),
      p: createPathFromPoints(
        [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 50, y: 80 },
        ],
        { id: 'p', fills: [GRADIENT], closed: true },
      ),
    };
    const commands = buildDrawList(nodes, 'root', { camera: createCamera(), viewport: VIEWPORT });
    const kinds = commands.filter((c) => c.kind === 'ellipse' || c.kind === 'path');
    expect(kinds).toHaveLength(2);
    for (const command of kinds) {
      expect(command.fill?.type).toBe('gradient');
    }
    const path = commands.find((command) => command.kind === 'path');
    if (path?.kind !== 'path') throw new Error('path command missing');
    // The path carries its node box so gradient fractions have a frame.
    expect(path.width).toBe(100);
    expect(path.height).toBe(80);
  });

  it('clamps an out-of-range fill.opacity binding onto the gradient', () => {
    const nodes: NodeMap = {
      root: { ...createRect({ id: 'root' }), type: 'group' as const, children: ['box'] },
      box: createRect({
        id: 'box',
        fills: [GRADIENT],
        variableBindings: { 'fill.opacity': 'v1' },
      }),
    };
    const commands = buildDrawList(nodes, 'root', {
      camera: createCamera(),
      viewport: VIEWPORT,
      variables: { v1: { id: 'v1', name: 'big', type: 'number', value: 9 } },
    });
    const rect = commands.find((command) => command.kind === 'rect');
    if (rect?.kind !== 'rect') throw new Error('rect command missing');
    expect(rect.fill?.type).toBe('gradient');
    expect((rect.fill as GradientFill).opacity).toBe(1);
  });

  it('leaves solid fills byte-identical to the pre-gradient shape', () => {
    const nodes: NodeMap = {
      root: { ...createRect({ id: 'root' }), type: 'group' as const, children: ['box'] },
      box: createRect({ id: 'box', fills: [{ type: 'solid', color: '#123456', opacity: 1 }] }),
    };
    const commands = buildDrawList(nodes, 'root', { camera: createCamera(), viewport: VIEWPORT });
    const rect = commands.find((command) => command.kind === 'rect');
    if (rect?.kind !== 'rect') throw new Error('rect command missing');
    expect(rect.fill).toEqual({ type: 'solid', color: '#123456', opacity: 1 });
  });
});

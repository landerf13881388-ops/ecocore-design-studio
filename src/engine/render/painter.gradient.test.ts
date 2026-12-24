import { describe, expect, it } from 'vitest';
import { createRect } from '../scene/factory';
import { resetIdCounter } from '../scene/ids';
import type { Matrix } from '../math/matrix';
import type { Paint } from '../scene/node';
import { buildDrawList, paintDrawList } from './painter';
import { createCamera } from '../viewport/camera';

interface GradientCall {
  readonly kind: 'linear' | 'radial';
  readonly args: readonly number[];
  readonly stops: readonly { readonly offset: number; readonly color: string }[];
}

/**
 * A context stub that records gradient construction: the exact coordinates
 * each gradient is built from and the stops pushed onto it. Gradient
 * coordinates are asserted in node-local units — the painter applies the node
 * matrix around them, so fractions × box size are the numbers that matter.
 */
function createGradientRecordingContext(view: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) {
  const gradients: GradientCall[] = [];
  const fills: string[] = [];
  const makeGradient = (kind: 'linear' | 'radial') =>
    (...args: number[]) => {
      const stops: { offset: number; color: string }[] = [];
      gradients.push({ kind, args, stops });
      return {
        addColorStop: (offset: number, color: string) => {
          stops.push({ offset, color });
        },
      };
    };
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'top',
    lineJoin: 'miter',
    lineCap: 'butt',
    shadowColor: 'rgba(0, 0, 0, 0)',
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    shadowBlur: 0,
    filter: 'none',
    getTransform: () => view,
    setTransform: () => {},
    transform: () => {},
    save: () => {},
    restore: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arcTo: () => {},
    arc: () => {},
    ellipse: () => {},
    rect: () => {},
    clip: () => {},
    translate: () => {},
    clearRect: () => {},
    fillRect: () => {},
    fill: () => {
      fills.push(String(ctx.fillStyle));
    },
    stroke: () => {},
    fillText: () => {},
    strokeText: () => {},
    measureText: (text: string) => ({ width: text.length * 10 }),
    createLinearGradient: makeGradient('linear'),
    createRadialGradient: makeGradient('radial'),
    drawImage: () => {},
  } as unknown as CanvasRenderingContext2D & { __gradients?: GradientCall[] };
  return { ctx, gradients, fills };
}

const LINEAR = {
  type: 'gradient' as const,
  opacity: 1,
  gradient: { type: 'linear' as const, start: { x: 0, y: 0.5 }, end: { x: 1, y: 0.5 } },
  stops: [
    { position: 0, color: '#FF0000', alpha: 1 },
    { position: 1, color: '#00FF00', alpha: 0.5 },
  ],
};

const RADIAL = {
  type: 'gradient' as const,
  opacity: 1,
  gradient: { type: 'radial' as const, center: { x: 0.5, y: 0.5 }, radius: 0.5 },
  stops: [
    { position: 0, color: '#0000FF', alpha: 1 },
    { position: 1, color: '#FFFFFF', alpha: 1 },
  ],
};

function paintRectWithFill(fill: Paint): { gradients: GradientCall[]; fills: string[] } {
  resetIdCounter(0);
  const nodes = {
    root: { ...createRect({ id: 'root' }), type: 'group' as const, children: ['box'] },
    box: createRect({ id: 'box', size: { width: 200, height: 100 }, fills: [fill] }),
  };
  const commands = buildDrawList(nodes, 'root', {
    camera: createCamera(),
    viewport: { width: 1000, height: 800 },
    cull: false,
  });
  const { ctx, gradients, fills } = createGradientRecordingContext();
  paintDrawList(ctx, commands);
  return { gradients, fills };
}

describe('gradient painting', () => {
  it('builds the linear gradient from fractions × box size in local units', () => {
    const { gradients, fills } = paintRectWithFill(LINEAR);
    expect(gradients).toHaveLength(1);
    const call = gradients[0]!;
    expect(call.kind).toBe('linear');
    // start (0, 0.5) → (0, 50); end (1, 0.5) → (200, 50) on a 200×100 box.
    expect(call.args).toEqual([0, 50, 200, 50]);
    expect(call.stops).toEqual([
      { offset: 0, color: 'rgba(255, 0, 0, 1)' },
      { offset: 1, color: 'rgba(0, 255, 0, 0.5)' },
    ]);
    expect(fills).toHaveLength(1);
  });

  it('builds the radial gradient with the diagonal radius', () => {
    const { gradients } = paintRectWithFill(RADIAL);
    expect(gradients).toHaveLength(1);
    const call = gradients[0]!;
    expect(call.kind).toBe('radial');
    const diagonal = Math.hypot(200, 100);
    expect(call.args[0]).toBe(100);
    expect(call.args[1]).toBe(50);
    expect(call.args[2]).toBe(0);
    expect(call.args[3]).toBe(100);
    expect(call.args[4]).toBe(50);
    expect(call.args[5]).toBeCloseTo(diagonal / 2);
  });

  it('paints out-of-order stops sorted by position', () => {
    const { gradients } = paintRectWithFill({
      ...LINEAR,
      stops: [LINEAR.stops[1]!, LINEAR.stops[0]!],
    });
    expect(gradients[0]?.stops.map((stop) => stop.offset)).toEqual([0, 1]);
  });

  it('falls back to the last stop colour for a zero-length gradient line', () => {
    const { gradients, fills } = paintRectWithFill({
      ...LINEAR,
      gradient: { type: 'linear', start: { x: 0.5, y: 0.5 }, end: { x: 0.5, y: 0.5 } },
    });
    expect(gradients).toHaveLength(0);
    expect(fills).toEqual(['rgba(0, 255, 0, 0.5)']);
  });

  it('falls back to the last stop colour for a zero radial radius', () => {
    const { gradients, fills } = paintRectWithFill({
      ...RADIAL,
      gradient: { type: 'radial', center: { x: 0.5, y: 0.5 }, radius: 0 },
    });
    expect(gradients).toHaveLength(0);
    expect(fills).toEqual(['rgba(255, 255, 255, 1)']);
  });

  it('keeps solid fills painting through plain colours', () => {
    const { gradients, fills } = paintRectWithFill({
      type: 'solid',
      color: '#123456',
      opacity: 1,
    });
    expect(gradients).toHaveLength(0);
    expect(fills).toEqual(['#123456']);
  });
});

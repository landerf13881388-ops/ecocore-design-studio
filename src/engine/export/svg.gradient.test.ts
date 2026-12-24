import { beforeEach, describe, expect, it } from 'vitest';
import { createFrame, createPathFromPoints, createRect } from '../scene/factory';
import { resetIdCounter } from '../scene/ids';
import type { NodeMap } from '../scene/scene';
import { buildExportSvg } from './svg';

beforeEach(() => {
  resetIdCounter(0);
});

const LINEAR = {
  type: 'gradient' as const,
  opacity: 1,
  gradient: { type: 'linear' as const, start: { x: 0, y: 0.5 }, end: { x: 1, y: 0.5 } },
  stops: [
    { position: 0, color: '#FF0000', alpha: 1 },
    { position: 1, color: '#0000FF', alpha: 0.5 },
  ],
};

const RADIAL = {
  type: 'gradient' as const,
  opacity: 0.6,
  gradient: { type: 'radial' as const, center: { x: 0.5, y: 0.5 }, radius: 0.5 },
  stops: [
    { position: 0, color: '#FFFFFF', alpha: 1 },
    { position: 1, color: '#000000', alpha: 1 },
  ],
};

async function exportNodes(nodes: NodeMap, artboards: readonly string[]): Promise<string> {
  return buildExportSvg({
    nodes,
    rootId: 'root',
    bounds: { x: 0, y: 0, width: 400, height: 300 },
    scale: 1,
    artboards,
  });
}

/**
 * Wraps children in one artboard group the way the real document does —
 * exportArtboards mode visits only artboards, so exported tests need one.
 */
function docWithChildren(children: readonly string[], map: Record<string, unknown>): NodeMap {
  const board = createFrame({
    id: 'board',
    name: 'Board',
    isArtboard: true,
    parent: 'root',
    size: { width: 400, height: 300 },
    children: [...children],
  });
  const root = { ...createRect({ id: 'root' }), type: 'group' as const, children: ['board'] };
  return { root, board, ...map } as unknown as NodeMap;
}

describe('gradient SVG export', () => {
  it('emits a userSpaceOnUse linearGradient matching the canvas numbers', async () => {
    resetIdCounter(0);
    const box = createRect({ id: 'box', size: { width: 200, height: 100 }, fills: [LINEAR] });
    const nodes = docWithChildren(['box'], { box });
    const svg = await exportNodes(nodes, ['board']);

    expect(svg).toMatch(/<linearGradient id="grad-\d+" gradientUnits="userSpaceOnUse" x1="0" y1="50" x2="200" y2="50">/);
    expect(svg).toContain('<stop offset="0" stop-color="rgb(255, 0, 0)" stop-opacity="1"/>');
    expect(svg).toContain('<stop offset="1" stop-color="rgb(0, 0, 255)" stop-opacity="0.5"/>');
    expect(svg).toMatch(/fill="url\(#grad-\d+\)"/);
  });

  it('emits a radialGradient with the diagonal radius and fill-opacity', async () => {
    resetIdCounter(0);
    const box = createRect({ id: 'box', size: { width: 200, height: 100 }, fills: [RADIAL] });
    const nodes = docWithChildren(['box'], { box });
    const svg = await exportNodes(nodes, ['board']);

    const diagonal = Math.hypot(200, 100) / 2;
    expect(svg).toMatch(
      new RegExp(`<radialGradient id="grad-\\d+" gradientUnits="userSpaceOnUse" cx="100" cy="50" r="${diagonal.toFixed(3)}"`),
    );
    expect(svg).toMatch(/fill="url\(#grad-\d+\)" fill-opacity="0.6"/);
  });

  it('maps gradient fills on closed paths through their node box', async () => {
    resetIdCounter(0);
    const triangle = createPathFromPoints(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 50, y: 80 },
      ],
      { id: 'tri', size: { width: 100, height: 80 }, fills: [LINEAR], closed: true },
    );
    const nodes = docWithChildren(['tri'], { tri: triangle });
    const svg = await exportNodes(nodes, ['board']);
    expect(svg).toMatch(/<linearGradient id="grad-\d+" gradientUnits="userSpaceOnUse" x1="0" y1="40" x2="100" y2="40">/);
  });

  it('keeps solid fills as plain colour attributes', async () => {
    resetIdCounter(0);
    const box = createRect({
      id: 'box',
      size: { width: 50, height: 50 },
      fills: [{ type: 'solid', color: '#123456', opacity: 1 }],
    });
    const nodes = docWithChildren(['box'], { box });
    const svg = await exportNodes(nodes, ['board']);
    expect(svg).toContain('fill="#123456"');
    expect(svg).not.toContain('url(#grad-');
  });
});

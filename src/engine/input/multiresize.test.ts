import { describe, expect, it } from 'vitest';
import { applyToPoint } from '../math/matrix';
import { createFrame, createGroup, createRect } from '../scene/factory';
import type { SceneNode } from '../scene/node';
import type { NodeMap } from '../scene/scene';
import { createCamera } from '../viewport/camera';
import {
  collectScaleLeaves,
  computeMultiScale,
  hitMultiHandle,
  leavesBounds,
  multiHandlePositions,
  projectedWorldMatrix,
} from './multiresize';

function mapWith(rootChildren: NodeIdList, nodes: SceneNode[]): NodeMap {
  const root = createGroup({ id: 'root', children: [...rootChildren] });
  const map: Record<string, SceneNode> = { root };
  for (const node of nodes) map[node.id] = node;
  return map;
}

type NodeIdList = readonly string[];

describe('collectScaleLeaves', () => {
  it('flattens groups, keeps frames as boxes, and orders ancestors first', () => {
    const nodes = mapWith(['box1', 'grp', 'frame'], [
      createRect({ id: 'box1', parent: 'root', position: { x: 0, y: 0 } }),
      createGroup({ id: 'grp', parent: 'root', children: ['box2', 'box3'] }),
      createRect({ id: 'box2', parent: 'grp', position: { x: 200, y: 0 } }),
      createRect({ id: 'box3', parent: 'grp', position: { x: 400, y: 0 } }),
      createFrame({
        id: 'frame',
        parent: 'root',
        position: { x: 0, y: 300 },
        children: ['box4'],
      }),
      createRect({ id: 'box4', parent: 'frame', position: { x: 10, y: 10 } }),
    ]);
    // Groups dissolve into contents; the frame stays (it scales as a box).
    expect(collectScaleLeaves(nodes, ['grp'])).toEqual(['box2', 'box3']);
    expect(collectScaleLeaves(nodes, ['frame'])).toEqual(['frame', 'box4']);
    expect(collectScaleLeaves(nodes, ['box1', 'grp', 'frame'])).toEqual([
      'box1',
      'frame',
      'box2',
      'box3',
      'box4',
    ]);
    // Selecting both a container and its child dedupes.
    expect(collectScaleLeaves(nodes, ['frame', 'box4'])).toEqual(['frame', 'box4']);
  });

  it('skips hidden and locked subtrees', () => {
    const nodes = mapWith(['open', 'hidden', 'locked', 'grp'], [
      createRect({ id: 'open', parent: 'root' }),
      createRect({ id: 'hidden', parent: 'root', visible: false }),
      createRect({ id: 'locked', parent: 'root', locked: true }),
      createGroup({ id: 'grp', parent: 'root', locked: true, children: ['inner'] }),
      createRect({ id: 'inner', parent: 'grp' }),
    ]);
    expect(collectScaleLeaves(nodes, ['open', 'hidden', 'locked', 'grp'])).toEqual(['open']);
  });
});

describe('common bounds handles', () => {
  const bounds = { x: 0, y: 0, width: 200, height: 100 };
  const camera = createCamera({ x: 0, y: 0, zoom: 1 });

  it('unions leaf world boxes', () => {
    const nodes = mapWith(['a', 'b'], [
      createRect({ id: 'a', parent: 'root', position: { x: 0, y: 0 }, size: { width: 100, height: 50 } }),
      createRect({ id: 'b', parent: 'root', position: { x: 150, y: 60 }, size: { width: 50, height: 40 } }),
    ]);
    expect(leavesBounds(nodes, ['a', 'b'])).toEqual({ x: 0, y: 0, width: 200, height: 100 });
    expect(leavesBounds(nodes, [])).toBeNull();
  });

  it('places handles on the bounds corners and edges', () => {
    const positions = multiHandlePositions(bounds);
    expect(positions.se).toEqual({ x: 200, y: 100 });
    expect(positions.n).toEqual({ x: 100, y: 0 });
    expect(positions.w).toEqual({ x: 0, y: 50 });
  });

  it('hit-tests the nearest handle within grab radius', () => {
    expect(hitMultiHandle(bounds, { x: 200, y: 100 }, camera)).toBe('se');
    expect(hitMultiHandle(bounds, { x: 100, y: 50 }, camera)).toBeNull();
  });
});

describe('computeMultiScale', () => {
  const bounds = { x: 0, y: 0, width: 200, height: 100 };
  const PLAIN = { preserveAspect: false, fromCenter: false };

  it('scales from the opposite corner around a pinned anchor', () => {
    const scale = computeMultiScale(bounds, 'se', { x: 250, y: 150 }, PLAIN);
    expect(scale.scaleX).toBeCloseTo(1.25, 9);
    expect(scale.scaleY).toBeCloseTo(1.5, 9);
    expect(scale.anchor).toEqual({ x: 0, y: 0 });
  });

  it('locks aspect on corners following the dominant axis', () => {
    const scale = computeMultiScale(bounds, 'se', { x: 250, y: 150 }, {
      ...PLAIN,
      preserveAspect: true,
    });
    expect(scale.scaleX).toBeCloseTo(1.5, 9);
    expect(scale.scaleY).toBeCloseTo(1.5, 9);
  });

  it('scales around the centre with Alt', () => {
    const scale = computeMultiScale(bounds, 'e', { x: 250, y: 50 }, {
      ...PLAIN,
      fromCenter: true,
    });
    expect(scale.anchor).toEqual({ x: 100, y: 50 });
    expect(scale.scaleX).toBeCloseTo(1.5, 9);
    expect(scale.scaleY).toBe(1);
  });

  it('ignores aspect on single-axis edges and guards degenerate spans', () => {
    const edge = computeMultiScale(bounds, 'e', { x: 250, y: 999 }, {
      ...PLAIN,
      preserveAspect: true,
    });
    expect(edge.scaleX).toBeCloseTo(1.25, 9);
    expect(edge.scaleY).toBe(1);
    const flat = computeMultiScale({ x: 0, y: 0, width: 0, height: 100 }, 'se', { x: 50, y: 150 }, PLAIN);
    expect(flat.scaleX).toBe(1);
    expect(flat.scaleY).toBeCloseTo(1.5, 9);
  });
});

describe('projectedWorldMatrix', () => {
  it('splices fresh boxes over store transforms down the chain', () => {
    const nodes = mapWith(['frame'], [
      createFrame({
        id: 'frame',
        parent: 'root',
        position: { x: 1000, y: 500 },
        size: { width: 400, height: 300 },
        children: ['child'],
      }),
      createRect({
        id: 'child',
        parent: 'frame',
        position: { x: 10, y: 20 },
        size: { width: 50, height: 30 },
      }),
    ]);
    // No overrides: plain world matrix.
    const plain = applyToPoint(projectedWorldMatrix(nodes, new Map(), 'child'), { x: 0, y: 0 });
    expect(plain.x).toBeCloseTo(1010, 9);
    expect(plain.y).toBeCloseTo(520, 9);
    // A fresh frame box feeds its descendants mid-drag.
    const fresh = new Map([
      ['frame', { position: { x: 2000, y: 1000 }, size: { width: 400, height: 300 } }],
    ]);
    const moved = applyToPoint(projectedWorldMatrix(nodes, fresh, 'child'), { x: 0, y: 0 });
    expect(moved.x).toBeCloseTo(2010, 9);
    expect(moved.y).toBeCloseTo(1020, 9);
  });

  it('threads rotation parent-first like the fixed worldMatrix', () => {
    const nodes = mapWith(['frame90'], [
      createFrame({
        id: 'frame90',
        parent: 'root',
        position: { x: 100, y: 0 },
        size: { width: 200, height: 200 },
        rotation: Math.PI / 2,
        children: ['child'],
      }),
      createRect({ id: 'child', parent: 'frame90', position: { x: 10, y: 20 } }),
    ]);
    const point = applyToPoint(projectedWorldMatrix(nodes, new Map(), 'child'), { x: 0, y: 0 });
    expect(point.x).toBeCloseTo(280, 6);
    expect(point.y).toBeCloseTo(10, 6);
  });
});

describe('textScale', () => {
  const bounds = { x: 0, y: 0, width: 200, height: 100 };
  const options = { preserveAspect: false, fromCenter: false };

  it('tracks the dominant ratio on corner handles', () => {
    // SE: nw anchor pinned; cursor doubles width, triples height.
    const scale = computeMultiScale(bounds, 'se', { x: 400, y: 300 }, options);
    expect(scale.scaleX).toBe(2);
    expect(scale.scaleY).toBe(3);
    expect(scale.textScale).toBe(3);
  });

  it('tracks Y on N/S handles', () => {
    const scale = computeMultiScale(bounds, 's', { x: 100, y: 300 }, options);
    expect(scale.scaleX).toBe(1);
    expect(scale.scaleY).toBe(3);
    expect(scale.textScale).toBe(3);
  });

  it('falls back to 1 on degenerate bounds', () => {
    const flat = { x: 0, y: 0, width: 0, height: 0 };
    const scale = computeMultiScale(flat, 'se', { x: 400, y: 300 }, options);
    expect(scale.scaleX).toBe(1);
    expect(scale.scaleY).toBe(1);
    expect(scale.textScale).toBe(1);
  });
});

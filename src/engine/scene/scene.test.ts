import { beforeEach, describe, expect, it } from 'vitest';
import { applyToPoint, matrixEquals, translation } from '../math/matrix';
import { rect } from '../math/rect';
import { vec2Equals } from '../math/vec2';
import { createFrame, createGroup, createRect, createText } from './factory';
import type { NodeId } from './ids';
import { isContainer, type SceneNode } from './node';
import {
  ancestorsOf,
  canReparent,
  childrenOf,
  descendantsOf,
  isAncestor,
  localMatrix,
  pathToRoot,
  worldBounds,
  worldMatrix,
  type NodeMap,
} from './scene';

let nodes: NodeMap;
let rootId: NodeId;

beforeEach(() => {
  const root = createGroup({ id: 'root', name: 'Root' });
  const frame = createFrame({
    id: 'frame',
    position: { x: 100, y: 50 },
    size: { width: 400, height: 300 },
  });
  const inner = createRect({
    id: 'rect',
    position: { x: 10, y: 20 },
    size: { width: 30, height: 40 },
  });
  const group = createGroup({ id: 'group' });
  const label = createText({ id: 'text' });

  nodes = {
    root: { ...root, children: ['frame', 'group'] },
    frame: { ...frame, parent: 'root', children: ['rect'] },
    rect: { ...inner, parent: 'frame' },
    group: { ...group, parent: 'root', children: ['text'] },
    text: { ...label, parent: 'group' },
  } satisfies Record<string, SceneNode>;
  rootId = 'root';
});

describe('traversal', () => {
  it('lists children in order, skipping dangling ids', () => {
    expect(childrenOf(nodes, 'root').map((n) => n.id)).toEqual(['frame', 'group']);
    const broken: NodeMap = { ...nodes, root: { ...nodes.root!, children: ['frame', 'ghost'] } };
    expect(childrenOf(broken, 'root').map((n) => n.id)).toEqual(['frame']);
  });

  it('walks ancestors from parent to root', () => {
    expect(ancestorsOf(nodes, 'rect')).toEqual(['frame', 'root']);
    expect(ancestorsOf(nodes, 'root')).toEqual([]);
  });

  it('walks descendants depth-first', () => {
    expect(descendantsOf(nodes, 'root')).toEqual(['frame', 'rect', 'group', 'text']);
    expect(descendantsOf(nodes, 'root', true)).toEqual(['root', 'frame', 'rect', 'group', 'text']);
  });

  it('builds the root path and answers ancestry', () => {
    expect(pathToRoot(nodes, 'rect')).toEqual(['root', 'frame', 'rect']);
    expect(isAncestor(nodes, 'root', 'text')).toBe(true);
    expect(isAncestor(nodes, 'text', 'root')).toBe(false);
  });

  it('only allows reparenting into a non-descendant container', () => {
    expect(isContainer(nodes.frame!)).toBe(true);
    expect(isContainer(nodes.rect!)).toBe(false);
    expect(canReparent(nodes, 'rect', 'group')).toBe(true);
    expect(canReparent(nodes, 'rect', 'rect')).toBe(false);
    expect(canReparent(nodes, 'rect', 'text')).toBe(false);
    expect(canReparent(nodes, 'root', 'group')).toBe(false); // would create a cycle
  });
});

describe('transforms', () => {
  it('composes world matrices down the tree', () => {
    // root contributes identity; frame adds (100,50); rect adds (10,20).
    expect(matrixEquals(worldMatrix(nodes, 'rect'), translation(110, 70))).toBe(true);
    expect(matrixEquals(worldMatrix(nodes, 'root'), translation(0, 0))).toBe(true);
  });

  it('computes world bounds', () => {
    expect(worldBounds(nodes, 'rect')).toEqual({ x: 110, y: 70, width: 30, height: 40 });
    expect(worldBounds(nodes, 'missing')).toBeNull();
  });

  it('rotates a node around its own centre, leaving the centre fixed', () => {
    const rotated = createFrame({
      id: 'spin',
      position: { x: 0, y: 0 },
      size: { width: 200, height: 200 },
      rotation: Math.PI / 2,
    });
    const m = localMatrix(rotated);
    expect(vec2Equals(applyToPoint(m, { x: 100, y: 100 }), { x: 100, y: 100 })).toBe(true);
    expect(vec2Equals(applyToPoint(m, { x: 0, y: 0 }), { x: 200, y: 0 })).toBe(true);

    const nodeMap: NodeMap = { spin: rotated };
    const bounds = worldBounds(nodeMap, 'spin')!;
    expect(bounds.width).toBeCloseTo(200, 6);
    expect(bounds.height).toBeCloseTo(200, 6);
  });

  it('applies local before parent for rotated nested nodes', () => {
    // Rotation plus a translated parent is the one combination that
    // translations-only tests cannot cover: it once hid a composition-order
    // inversion that painted, hit and marqueed consistently wrong while every
    // unrotated case stayed green. Mirrors the demo's rotated block exactly.
    const group = createGroup({ id: 'body', position: { x: 860, y: 256 } });
    const block = createRect({
      id: 'block',
      position: { x: 178, y: 124 },
      size: { width: 138, height: 172 },
      rotation: Math.PI / 10, // 18°
    });
    const nodeMap: NodeMap = {
      root: createGroup({ id: 'root', children: ['body'] }),
      body: { ...group, parent: 'root', children: ['block'] },
      block: { ...block, parent: 'body' },
    };
    // Local centre (69, 86) → parent (247, 210) → world (1107, 466).
    // The inverted order lands at (986, 719) instead.
    const centre = applyToPoint(worldMatrix(nodeMap, 'block'), { x: 69, y: 86 });
    expect(centre.x).toBeCloseTo(1107, 6);
    expect(centre.y).toBeCloseTo(466, 6);
    // The south handle sits along the rotated +y axis from the centre.
    const south = applyToPoint(worldMatrix(nodeMap, 'block'), { x: 69, y: 172 });
    expect(south.x).toBeCloseTo(1107 - Math.sin(Math.PI / 10) * 86, 6);
    expect(south.y).toBeCloseTo(466 + Math.cos(Math.PI / 10) * 86, 6);
  });

  it('threads rotated ancestors parent-first to world', () => {
    // A 90° frame must carry its child's parent-space origin with it.
    const frame = createFrame({
      id: 'frame90',
      position: { x: 100, y: 0 },
      size: { width: 200, height: 200 },
      rotation: Math.PI / 2,
    });
    const child = createRect({ id: 'child', position: { x: 10, y: 20 } });
    const nodeMap: NodeMap = {
      root: createGroup({ id: 'root', children: ['frame90'] }),
      frame90: { ...frame, parent: 'root', children: ['child'] },
      child: { ...child, parent: 'frame90' },
    };
    // Parent-space (10, 20) through the quarter-turn lands at (280, 10).
    const point = applyToPoint(worldMatrix(nodeMap, 'child'), { x: 0, y: 0 });
    expect(point.x).toBeCloseTo(280, 6);
    expect(point.y).toBeCloseTo(10, 6);
  });

  it('expands bounds for a 45 degree rotation', () => {
    const spun = createRect({
      id: 'spun',
      position: { x: 0, y: 0 },
      size: { width: 100, height: 100 },
      rotation: Math.PI / 4,
    });
    const bounds = worldBounds({ spun }, 'spun')!;
    expect(bounds.width).toBeCloseTo(Math.SQRT2 * 100, 6);
    expect(bounds.height).toBeCloseTo(Math.SQRT2 * 100, 6);
    expect(bounds.x).toBeCloseTo(50 - Math.SQRT2 * 50, 6);
  });

  it('keeps local rect origin at zero', () => {
    const node = nodes.rect!;
    expect(node.size).toEqual({ width: 30, height: 40 });
    expect(rect(0, 0, node.size.width, node.size.height)).toEqual({ x: 0, y: 0, width: 30, height: 40 });
  });
});

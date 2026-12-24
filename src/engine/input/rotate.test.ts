import { describe, expect, it } from 'vitest';
import { createFrame, createGroup, createRect } from '../scene/factory';
import type { SceneNode } from '../scene/node';
import type { NodeMap } from '../scene/scene';
import { createCamera } from '../viewport/camera';
import {
  computeRotation,
  formatRotationLabel,
  hitRotateHandle,
  parentRotation,
  rotateHandleWorldPosition,
  worldCenter,
} from './rotate';

function mapWith(...nodes: SceneNode[]): NodeMap {
  const root = createGroup({ id: 'root', children: nodes.map((node) => node.id) });
  const map: Record<string, SceneNode> = { root };
  for (const node of nodes) map[node.id] = node;
  return map;
}

describe('rotation pivots', () => {
  it('resolves the world centre through nesting and rotation', () => {
    const nodes = mapWith(
      createGroup({ id: 'body', parent: 'root', position: { x: 860, y: 256 } }),
      createRect({
        id: 'block',
        parent: 'body',
        position: { x: 178, y: 124 },
        size: { width: 138, height: 172 },
        rotation: Math.PI / 10,
      }),
    );
    const centre = worldCenter(nodes, 'block');
    expect(centre?.x).toBeCloseTo(1107, 6);
    expect(centre?.y).toBeCloseTo(466, 6);
    expect(worldCenter(nodes, 'missing')).toBeNull();
  });

  it('reads the parent frame rotation, defaulting to zero', () => {
    const nodes = mapWith(
      createFrame({ id: 'frame', parent: 'root', rotation: Math.PI / 2 }),
      createRect({ id: 'child', parent: 'frame' }),
      createRect({ id: 'top', parent: 'root' }),
      createRect({ id: 'orphan', parent: 'ghost' }),
    );
    expect(parentRotation(nodes, 'child')).toBeCloseTo(Math.PI / 2, 9);
    expect(parentRotation(nodes, 'top')).toBe(0);
    expect(parentRotation(nodes, 'orphan')).toBe(0);
    expect(parentRotation(nodes, 'missing')).toBe(0);
  });
});

describe('computeRotation', () => {
  const centre = { x: 0, y: 0 };

  it('points node-up at the cursor on the cardinal axes', () => {
    expect(computeRotation(centre, 0, { x: 10, y: 0 }, false)).toBeCloseTo(Math.PI / 2, 9);
    expect(computeRotation(centre, 0, { x: 0, y: -10 }, false)).toBeCloseTo(0, 9);
    expect(computeRotation(centre, 0, { x: -10, y: 0 }, false)).toBeCloseTo(-Math.PI / 2, 9);
    expect(computeRotation(centre, 0, { x: 0, y: 10 }, false)).toBeCloseTo(Math.PI, 9);
  });

  it('subtracts the parent frame', () => {
    expect(computeRotation(centre, Math.PI / 6, { x: 10, y: 0 }, false)).toBeCloseTo(
      Math.PI / 3,
      9,
    );
  });

  it('snaps the visual angle to 15° with Shift', () => {
    // 97° of visual angle: atan2 sees 7°.
    const cursor = { x: Math.cos((7 * Math.PI) / 180) * 100, y: Math.sin((7 * Math.PI) / 180) * 100 };
    expect(computeRotation(centre, 0, cursor, true)).toBeCloseTo(Math.PI / 2, 9);
    expect(computeRotation(centre, 0, cursor, false)).toBeCloseTo((97 * Math.PI) / 180, 6);
    // Negative side snaps symmetrically: −97° → −90°.
    const mirrored = { x: -cursor.x, y: cursor.y };
    expect(computeRotation(centre, 0, mirrored, true)).toBeCloseTo(-Math.PI / 2, 9);
  });

  it('formats transient angle feedback without a negative zero', () => {
    expect(formatRotationLabel(Math.PI / 12)).toBe('15°');
    expect(formatRotationLabel(-Math.PI / 24)).toBe('-7.5°');
    expect(formatRotationLabel(Math.PI / 12, true)).toBe('+15°');
    expect(formatRotationLabel(-0.0001, true)).toBe('0°');
  });
});

describe('rotate handle hit-testing', () => {
  it('floats above the top edge by a constant screen gap', () => {
    const nodes = mapWith(
      createRect({
        id: 'r1',
        parent: 'root',
        position: { x: 100, y: 100 },
        size: { width: 80, height: 60 },
      }),
    );
    const camera = createCamera({ x: 0, y: 0, zoom: 2 });
    const handle = rotateHandleWorldPosition(nodes, 'r1', camera);
    // Top midpoint (140, 100), minus 24 screen px / zoom 2 along up.
    expect(handle?.x).toBeCloseTo(140, 9);
    expect(handle?.y).toBeCloseTo(88, 9);
  });

  it('orbits with the node: a quarter turn pushes it sideways', () => {
    const nodes = mapWith(
      createRect({
        id: 'r1',
        parent: 'root',
        position: { x: 0, y: 0 },
        size: { width: 100, height: 50 },
        rotation: Math.PI / 2,
      }),
    );
    const camera = createCamera({ x: 0, y: 0, zoom: 1 });
    const handle = rotateHandleWorldPosition(nodes, 'r1', camera);
    expect(handle?.x).toBeCloseTo(99, 9);
    expect(handle?.y).toBeCloseTo(25, 9);
  });

  it('grabs within radius and lets go outside it', () => {
    const nodes = mapWith(
      createRect({
        id: 'r1',
        parent: 'root',
        position: { x: 100, y: 100 },
        size: { width: 80, height: 60 },
      }),
    );
    const camera = createCamera({ x: 0, y: 0, zoom: 2 });
    const handle = rotateHandleWorldPosition(nodes, 'r1', camera);
    if (handle === null) throw new Error('expected a handle position');
    expect(hitRotateHandle(nodes, 'r1', handle, camera)).toBe(true);
    // 20 screen px away = 10 world units at zoom 2.
    expect(hitRotateHandle(nodes, 'r1', { x: handle.x + 10, y: handle.y }, camera)).toBe(false);
    expect(hitRotateHandle(nodes, 'missing', handle, camera)).toBe(false);
    expect(rotateHandleWorldPosition(nodes, 'missing', camera)).toBeNull();
  });
});

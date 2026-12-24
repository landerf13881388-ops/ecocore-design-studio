import { describe, expect, it } from 'vitest';
import { createFrame, createGroup, createLine, createRect } from '../scene/factory';
import type { NodeMap } from '../scene/scene';
import { worldBounds } from '../scene/scene';
import {
  alignmentBounds,
  alignmentBoundsOfMany,
  alignmentReferenceBounds,
  canPlanAlignment,
  canPlanAlignmentSpacing,
  collectAlignmentRoots,
  currentAlignmentSpacing,
  planAlignment,
  planAlignmentSpacing,
} from './align';

function flatScene(): NodeMap {
  // Production shape: the document root is a parentless group; user frames
  // (and everything else) hang off it. The root group sits at the origin
  // with no transform, so all coordinates below are world coordinates.
  const docRoot = createGroup({ id: 'doc', name: 'Root', children: ['root'] });
  const root = createFrame({
    id: 'root',
    parent: 'doc',
    size: { width: 800, height: 600 },
    clipsContent: false,
    children: ['a', 'b', 'c'],
  });
  const a = createRect({
    id: 'a',
    parent: 'root',
    position: { x: 20, y: 40 },
    size: { width: 40, height: 30 },
  });
  const b = createRect({
    id: 'b',
    parent: 'root',
    position: { x: 160, y: 120 },
    size: { width: 20, height: 50 },
  });
  const c = createRect({
    id: 'c',
    parent: 'root',
    position: { x: 280, y: 220 },
    size: { width: 60, height: 10 },
  });
  return { doc: docRoot, root, a, b, c } as NodeMap;
}

function close(value: number, expected: number, tolerance = 1e-6): void {
  expect(Math.abs(value - expected)).toBeLessThanOrEqual(tolerance);
}

describe('alignment engine', () => {
  it('aligns world AABB edges and centres to the selection union', () => {
    const nodes = flatScene();
    const left = planAlignment(nodes, ['a', 'b', 'c'], 'align-left');
    expect(left.referenceBounds).toEqual({ x: 20, y: 40, width: 320, height: 190 });
    expect(left.targets.map((target) => [target.id, target.deltaWorld.x])).toEqual([
      ['a', 0],
      ['b', -140],
      ['c', -260],
    ]);
    expect(left.targets.find((target) => target.id === 'b')?.position).toEqual({ x: 20, y: 120 });

    const centre = planAlignment(nodes, ['a', 'b', 'c'], 'align-horizontal-center');
    close(centre.targets.find((target) => target.id === 'a')?.deltaWorld.x ?? 0, 140);
    close(centre.targets.find((target) => target.id === 'b')?.deltaWorld.x ?? 0, 10);
    close(centre.targets.find((target) => target.id === 'c')?.deltaWorld.x ?? 0, -130);

    const bottom = planAlignment(nodes, ['a', 'b', 'c'], 'align-bottom');
    expect(bottom.targets.find((target) => target.id === 'a')?.deltaWorld.y).toBe(160);
    expect(bottom.targets.find((target) => target.id === 'b')?.deltaWorld.y).toBe(60);
    expect(bottom.targets.find((target) => target.id === 'c')?.deltaWorld.y).toBe(0);
  });

  it('distributes visual gaps and keeps the outer edges fixed', () => {
    const nodes = flatScene();
    const horizontal = planAlignment(nodes, ['a', 'b', 'c'], 'distribute-horizontal');
    expect(horizontal.targets.map((target) => [target.id, target.deltaWorld.x])).toEqual([
      ['a', 0],
      ['b', 0],
      ['c', 0],
    ]);
    const b = horizontal.targets.find((target) => target.id === 'b');
    expect(b?.position.x).toBe(160);

    const vertical = planAlignment(nodes, ['a', 'b', 'c'], 'distribute-vertical');
    // The sorted order is a, b, c. Their 30, 50 and 10px heights span 190px,
    // leaving two equal 50px gaps: a(40..70), b(120..170), c(220..230).
    expect(vertical.targets.map((target) => [target.id, target.deltaWorld.y])).toEqual([
      ['a', 0],
      ['b', 0],
      ['c', 0],
    ]);
    expect(canPlanAlignment(nodes, ['a', 'b'], 'distribute-horizontal')).toBe(false);
  });

  it('aligns rotated nodes by their world AABBs and maps the delta into parent space', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 900, height: 700 },
      clipsContent: false,
      children: ['frame', 'flat'],
    });
    const frame = createFrame({
      id: 'frame',
      parent: 'root',
      position: { x: 300, y: 160 },
      size: { width: 300, height: 240 },
      rotation: Math.PI / 6,
      clipsContent: false,
      children: ['rotated'],
    });
    const rotated = createRect({
      id: 'rotated',
      parent: 'frame',
      position: { x: 40, y: 30 },
      size: { width: 80, height: 30 },
      rotation: Math.PI / 4,
    });
    const flat = createRect({
      id: 'flat',
      parent: 'root',
      position: { x: 80, y: 180 },
      size: { width: 50, height: 60 },
    });
    const nodes = { root, frame, rotated, flat } as NodeMap;
    const before = worldBounds(nodes, 'rotated');
    const target = worldBounds(nodes, 'flat');
    expect(before).not.toBeNull();
    expect(target).not.toBeNull();

    const plan = planAlignment(nodes, ['rotated', 'flat'], 'align-left');
    const rotatedTarget = plan.targets.find((entry) => entry.id === 'rotated');
    expect(rotatedTarget).toBeDefined();
    close(rotatedTarget?.deltaWorld.x ?? 0, (target?.x ?? 0) - (before?.x ?? 0));
    expect(rotatedTarget?.deltaWorld.y).toBe(0);

    // The local position changes by the inverse parent rotation, not by the
    // raw world x delta. This is the detail that keeps nested rotated frames
    // visually correct.
    expect(rotatedTarget?.position.x).not.toBe(rotated.position.x + (rotatedTarget?.deltaWorld.x ?? 0));
  });

  it('uses content bounds for groups and ignores selected descendants', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 700, height: 500 },
      clipsContent: false,
      children: ['group', 'target', 'line'],
    });
    const group = createGroup({
      id: 'group',
      parent: 'root',
      position: { x: 0, y: 0 },
      children: ['inside'],
    });
    const inside = createRect({
      id: 'inside',
      parent: 'group',
      position: { x: 80, y: 30 },
      size: { width: 40, height: 30 },
    });
    const target = createRect({
      id: 'target',
      parent: 'root',
      position: { x: 220, y: 80 },
      size: { width: 50, height: 50 },
    });
    const line = createLine({
      id: 'line',
      parent: 'root',
      position: { x: 400, y: 220 },
      size: { width: 120, height: 8 },
      rotation: Math.PI / 4,
    });
    const nodes = { root, group, inside, target, line } as NodeMap;

    expect(alignmentBounds(nodes, 'group')).toEqual(worldBounds(nodes, 'inside'));
    expect(alignmentBoundsOfMany(nodes, ['group', 'target'])).not.toBeNull();
    expect(collectAlignmentRoots(nodes, ['group', 'inside', 'target'])).toEqual(['group', 'target']);
    const plan = planAlignment(nodes, ['group', 'inside', 'target'], 'align-top');
    expect(plan.ids).toEqual(['group', 'target']);
    expect(plan.targets).toHaveLength(2);
  });

  it('does not move hidden or locked roots', () => {
    const nodes = flatScene();
    const hidden = { ...nodes.b, visible: false };
    const locked = { ...nodes.c, locked: true };
    const map = { ...nodes, b: hidden, c: locked } as NodeMap;
    expect(collectAlignmentRoots(map, ['a', 'b', 'c'])).toEqual(['a']);
    expect(planAlignment(map, ['a', 'b', 'c'], 'align-left').targets).toHaveLength(1);
  });

  it('aligns a lone selection against its parent frame', () => {
    const nodes = flatScene();
    // Rect a (20..60 × 40..70) inside frame root (0..800 × 0..600).
    expect(alignmentReferenceBounds(nodes, 'a')).toEqual({ x: 0, y: 0, width: 800, height: 600 });
    expect(canPlanAlignment(nodes, ['a'], 'align-left')).toBe(true);
    expect(canPlanAlignment(nodes, ['a'], 'distribute-horizontal')).toBe(false);

    const plan = planAlignment(nodes, ['a'], 'align-left');
    expect(plan.referenceBounds).toEqual({ x: 0, y: 0, width: 800, height: 600 });
    expect(plan.targets.find((target) => target.id === 'a')?.deltaWorld.x).toBe(-20);

    const bottom = planAlignment(nodes, ['a'], 'align-bottom');
    expect(bottom.targets.find((target) => target.id === 'a')?.deltaWorld.y).toBe(530);

    const centre = planAlignment(nodes, ['a'], 'align-horizontal-center');
    close(centre.targets.find((target) => target.id === 'a')?.deltaWorld.x ?? 0, 360);
  });

  it('aligns a lone selection against its parent group and rejects document roots', () => {
    const docRoot = createGroup({ id: 'doc', name: 'Root', children: ['root', 'loose'] });
    const root = createFrame({
      id: 'root',
      parent: 'doc',
      size: { width: 700, height: 500 },
      clipsContent: false,
      children: ['group'],
    });
    const group = createGroup({
      id: 'group',
      parent: 'root',
      position: { x: 0, y: 0 },
      children: ['inside', 'mate'],
    });
    const inside = createRect({
      id: 'inside',
      parent: 'group',
      position: { x: 80, y: 30 },
      size: { width: 40, height: 30 },
    });
    const mate = createRect({
      id: 'mate',
      parent: 'group',
      position: { x: 200, y: 60 },
      size: { width: 50, height: 40 },
    });
    const loose = createRect({
      id: 'loose',
      parent: 'doc',
      position: { x: 300, y: 100 },
      size: { width: 50, height: 50 },
    });
    const nodes = { doc: docRoot, root, group, inside, mate, loose } as NodeMap;

    // Group reference = union of the group's visible children.
    expect(alignmentReferenceBounds(nodes, 'inside')).toEqual({ x: 80, y: 30, width: 170, height: 70 });
    const plan = planAlignment(nodes, ['inside'], 'align-right');
    expect(plan.targets.find((target) => target.id === 'inside')?.deltaWorld.x).toBe(130);

    // A child of the document root has no alignment reference.
    expect(alignmentReferenceBounds(nodes, 'loose')).toBeNull();
    expect(canPlanAlignment(nodes, ['loose'], 'align-left')).toBe(false);
    expect(planAlignment(nodes, ['loose'], 'align-left').targets[0]?.changed).toBe(false);
  });

  it('sets an exact gap between two and three roots on both axes', () => {
    const nodes = flatScene();
    // a (20..60), b (160..180), c (280..340): gaps 100 and 100 already.
    expect(currentAlignmentSpacing(nodes, ['a', 'b', 'c'], 'horizontal')).toEqual({ value: 100, uniform: true });
    expect(canPlanAlignmentSpacing(nodes, ['a', 'b'])).toBe(true);
    expect(canPlanAlignmentSpacing(nodes, ['a'])).toBe(false);

    const spaced = planAlignmentSpacing(nodes, ['a', 'b', 'c'], 'horizontal', 40);
    const bTarget = spaced.targets.find((target) => target.id === 'b');
    const cTarget = spaced.targets.find((target) => target.id === 'c');
    expect(bTarget?.deltaWorld.x).toBe(-60); // lands at 100..120
    expect(cTarget?.deltaWorld.x).toBe(-120); // lands at 160..220
    // Outermost root stays fixed.
    expect(spaced.targets.find((target) => target.id === 'a')?.changed).toBe(false);
    // Recomputing the gaps on the planned positions closes the loop.
    let moved: NodeMap = nodes;
    const bPosition = bTarget?.position;
    if (bPosition !== undefined && moved.b !== undefined) {
      moved = { ...moved, b: { ...moved.b, position: bPosition } };
    }
    const cPosition = cTarget?.position;
    if (cPosition !== undefined && moved.c !== undefined) {
      moved = { ...moved, c: { ...moved.c, position: cPosition } };
    }
    expect(currentAlignmentSpacing(moved, ['a', 'b', 'c'], 'horizontal')).toEqual({
      value: 40,
      uniform: true,
    });

    // Two roots: the rightmost one moves, the leftmost stays.
    const pair = planAlignmentSpacing(nodes, ['a', 'c'], 'horizontal', 10);
    expect(pair.targets.find((target) => target.id === 'a')?.changed).toBe(false);
    expect(pair.targets.find((target) => target.id === 'c')?.deltaWorld.x).toBe(-210);

    // Vertical axis with a negative (overlapping) gap.
    const vertical = planAlignmentSpacing(nodes, ['a', 'b', 'c'], 'vertical', -15);
    const byId = new Map(vertical.targets.map((target) => [target.id, target]));
    // Sorted top→bottom: a(40..70), b(120..170), c(220..230). With gap −15:
    // b lands at 55..90 (Δ = 55−120 = −65), c at 90..100 (Δ = 90−220 = −130).
    close(byId.get('b')?.deltaWorld.y ?? 0, -65);
    close(byId.get('c')?.deltaWorld.y ?? 0, -130);
  });

  it('reports mixed spacing and ignores hidden or locked roots', () => {
    const nodes = flatScene();
    // a(40..70), b(120..170), c(220..230): vertical gaps 50 and 50 — uniform.
    expect(currentAlignmentSpacing(nodes, ['a', 'b', 'c'], 'vertical')).toEqual({ value: 50, uniform: true });
    const uneven = {
      ...nodes,
      c: { ...nodes.c, position: { x: 280, y: 240 } },
    } as NodeMap;
    expect(currentAlignmentSpacing(uneven, ['a', 'b', 'c'], 'vertical')).toEqual({ value: 50, uniform: false });
    expect(currentAlignmentSpacing(nodes, ['a'], 'horizontal')).toBeNull();

    const hidden = { ...nodes.b, visible: false };
    const map = { ...nodes, b: hidden } as NodeMap;
    // Only a and c remain eligible: one gap (280 − 60 = 220), uniform.
    expect(currentAlignmentSpacing(map, ['a', 'b', 'c'], 'horizontal')).toEqual({ value: 220, uniform: true });
    const spaced = planAlignmentSpacing(map, ['a', 'b', 'c'], 'horizontal', 20);
    expect(spaced.ids).toEqual(['a', 'c']);
    expect(spaced.targets.find((target) => target.id === 'c')?.deltaWorld.x).toBe(-200);
  });
});

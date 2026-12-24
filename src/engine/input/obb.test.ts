import { describe, expect, it } from 'vitest';
import { applyToPoint } from '../math/matrix';
import {
  createEllipse,
  createFrame,
  createGroup,
  createLine,
  createPath,
  createRect,
} from '../scene/factory';
import type { SceneNode } from '../scene/node';
import { worldBoundsOfMany, worldMatrix, type NodeMap } from '../scene/scene';
import { createCamera } from '../viewport/camera';
import { lineFrame } from './create';
import { lineEndpointWorldPositions } from './linehandles';
import { collectScaleLeaves } from './multiresize';
import {
  captureObbLeafSnapshots,
  computeObbScale,
  computeSelectionObb,
  formatDimensionLabel,
  hitObbCornerRotateZone,
  hitObbResizeHandle,
  hitObbRotateHandle,
  obbCorners,
  obbHandlePositions,
  obbLocalToWorld,
  obbRotateHandlePosition,
  obbWorldToLocal,
  solveObbMultiResize,
} from './obb';

function mapWith(rootChildren: readonly string[], nodes: SceneNode[]): NodeMap {
  const root = createGroup({ id: 'root', children: [...rootChildren] });
  const map: Record<string, SceneNode> = { root };
  for (const node of nodes) map[node.id] = node;
  return map;
}

describe('Oriented Bounding Box (OBB) geometry', () => {
  it('round-trips local and world coordinates at arbitrary rotation', () => {
    const obb = {
      center: { x: 250, y: 180 },
      width: 300,
      height: 120,
      rotation: (-67.1 * Math.PI) / 180,
    };
    const local = { x: 110, y: -45 };
    const world = obbLocalToWorld(obb, local);
    const back = obbWorldToLocal(obb, world);
    expect(back.x).toBeCloseTo(local.x, 9);
    expect(back.y).toBeCloseTo(local.y, 9);
  });

  it('fits two rotated rounded rectangles tightly with zero AABB inflation (screenshot bug)', () => {
    const theta = (-67.1 * Math.PI) / 180;
    const pivot = { x: 300, y: 200 };
    const orbit = (p: { x: number; y: number }) => {
      const dx = p.x - pivot.x;
      const dy = p.y - pivot.y;
      return {
        x: pivot.x + dx * Math.cos(theta) - dy * Math.sin(theta),
        y: pivot.y + dx * Math.sin(theta) + dy * Math.cos(theta),
      };
    };

    // Original unrotated pair: two 140×120 rects spanning x=[100..500], y=[140..260] => 400×120
    const c1 = orbit({ x: 170, y: 200 });
    const c2 = orbit({ x: 430, y: 200 });
    const nodes = mapWith(['r1', 'r2'], [
      createRect({
        id: 'r1',
        parent: 'root',
        position: { x: c1.x - 70, y: c1.y - 60 },
        size: { width: 140, height: 120 },
        rotation: theta,
        cornerRadius: 24,
      }),
      createRect({
        id: 'r2',
        parent: 'root',
        position: { x: c2.x - 70, y: c2.y - 60 },
        size: { width: 140, height: 120 },
        rotation: theta,
        cornerRadius: 24,
      }),
    ]);

    const obb = computeSelectionObb(nodes, ['r1', 'r2'], theta);
    const aabb = worldBoundsOfMany(nodes, ['r1', 'r2']);
    expect(obb).not.toBeNull();
    expect(aabb).not.toBeNull();
    // Tight OBB recovers exact original 400×120 dimensions and pivot centre!
    expect(obb!.width).toBeCloseTo(400, 6);
    expect(obb!.height).toBeCloseTo(120, 6);
    expect(obb!.center.x).toBeCloseTo(pivot.x, 6);
    expect(obb!.center.y).toBeCloseTo(pivot.y, 6);
    expect(obb!.rotation).toBeCloseTo(theta, 9);
    // Contrast with inflated AABB (the old bug): AABB height blows up > 3×!
    expect(aabb!.height).toBeGreaterThan(350);

    // Rotate handle orbits perpendicular to the rotated top edge (not frozen at 12 o'clock)
    const camera = createCamera({ x: 0, y: 0, zoom: 1 });
    const topMid = obbHandlePositions(obb!).n;
    const grip = obbRotateHandlePosition(obb!, camera);
    const expectedDx = Math.sin(theta) * 24;
    const expectedDy = -Math.cos(theta) * 24;
    expect(grip.x - topMid.x).toBeCloseTo(expectedDx, 6);
    expect(grip.y - topMid.y).toBeCloseTo(expectedDy, 6);
    expect(hitObbRotateHandle(obb!, grip, camera)).toBe(true);
  });

  it('computes exact rotated ellipse bounds without inflation', () => {
    const theta = Math.PI / 5;
    const nodes = mapWith(['e1'], [
      createEllipse({
        id: 'e1',
        parent: 'root',
        position: { x: 100, y: 100 },
        size: { width: 200, height: 80 },
        rotation: theta,
      }),
    ]);
    const obb = computeSelectionObb(nodes, ['e1'], theta);
    expect(obb).not.toBeNull();
    expect(obb!.width).toBeCloseTo(200, 6);
    expect(obb!.height).toBeCloseTo(80, 6);
  });
});

describe('Two lines multi-resize (user-reported line collapse bug)', () => {
  it('shortens two parallel vertical lines cleanly without collapsing them into each other', () => {
    const f1 = lineFrame({ x: 100, y: 100 }, { x: 100, y: 300 }, 4);
    const f2 = lineFrame({ x: 220, y: 100 }, { x: 220, y: 300 }, 4);
    const nodes = mapWith(['l1', 'l2'], [
      createLine({
        id: 'l1',
        parent: 'root',
        position: f1.position,
        size: f1.size,
        rotation: f1.rotation,
        strokes: [{ color: '#fff', width: 4, align: 'center' }],
      }),
      createLine({
        id: 'l2',
        parent: 'root',
        position: f2.position,
        size: f2.size,
        rotation: f2.rotation,
        strokes: [{ color: '#fff', width: 4, align: 'center' }],
      }),
    ]);

    const leaves = collectScaleLeaves(nodes, ['l1', 'l2']);
    const obb0 = computeSelectionObb(nodes, leaves, 0)!;
    expect(obb0.height).toBeCloseTo(200, 6);

    const snapshots = captureObbLeafSnapshots(nodes, leaves);
    // Drag bottom (`s`) handle halfway up from y=300 to y=200
    const scale = computeObbScale(obb0, 's', { x: 160, y: 200 }, {
      preserveAspect: false,
      fromCenter: false,
      allowFlip: true,
    });
    expect(scale.scaleX).toBeCloseTo(1, 9);
    expect(scale.scaleY).toBeCloseTo(0.5, 6);

    const solved = solveObbMultiResize(nodes, leaves, snapshots, scale);
    const nextNodes: Record<string, SceneNode> = { ...nodes };
    for (const [id, tr] of solved) {
      nextNodes[id] = {
        ...nodes[id]!,
        position: tr.position,
        size: tr.size,
        rotation: tr.rotation,
      } as SceneNode;
    }

    // Both lines shortened to exact length 100, stroke width stays 4, X positions untouched!
    expect(nextNodes['l1']!.size.width).toBeCloseTo(100, 5);
    expect(nextNodes['l2']!.size.width).toBeCloseTo(100, 5);
    expect(nextNodes['l1']!.size.height).toBeCloseTo(4, 5);
    expect(nextNodes['l2']!.size.height).toBeCloseTo(4, 5);

    const end1 = lineEndpointWorldPositions(nextNodes, 'l1')!;
    const end2 = lineEndpointWorldPositions(nextNodes, 'l2')!;
    expect(end1.start.x).toBeCloseTo(100, 5);
    expect(end1.start.y).toBeCloseTo(100, 5);
    expect(end1.end.x).toBeCloseTo(100, 5);
    expect(end1.end.y).toBeCloseTo(200, 5);

    expect(end2.start.x).toBeCloseTo(220, 5);
    expect(end2.start.y).toBeCloseTo(100, 5);
    expect(end2.end.x).toBeCloseTo(220, 5);
    expect(end2.end.y).toBeCloseTo(200, 5);
  });

  it('pass-through flips two vertical lines cleanly across the top edge', () => {
    const f1 = lineFrame({ x: 100, y: 100 }, { x: 100, y: 300 }, 3);
    const f2 = lineFrame({ x: 200, y: 100 }, { x: 200, y: 300 }, 3);
    const nodes = mapWith(['l1', 'l2'], [
      createLine({ id: 'l1', parent: 'root', position: f1.position, size: f1.size, rotation: f1.rotation, strokes: [{ color: '#fff', width: 3, align: 'center' }] }),
      createLine({ id: 'l2', parent: 'root', position: f2.position, size: f2.size, rotation: f2.rotation, strokes: [{ color: '#fff', width: 3, align: 'center' }] }),
    ]);

    const obb0 = computeSelectionObb(nodes, ['l1', 'l2'], 0)!;
    const snapshots = captureObbLeafSnapshots(nodes, ['l1', 'l2']);
    // Drag `s` handle past top edge (y=100) to y=0 => scaleY = -0.5
    const scale = computeObbScale(obb0, 's', { x: 150, y: 0 }, {
      preserveAspect: false,
      fromCenter: false,
      allowFlip: true,
    });
    expect(scale.flippedY).toBe(true);
    expect(scale.scaleY).toBeCloseTo(-0.5, 6);

    const solved = solveObbMultiResize(nodes, ['l1', 'l2'], snapshots, scale);
    const nextNodes: Record<string, SceneNode> = { ...nodes };
    for (const [id, tr] of solved) {
      nextNodes[id] = { ...nodes[id]!, position: tr.position, size: tr.size, rotation: tr.rotation } as SceneNode;
    }

    const end1 = lineEndpointWorldPositions(nextNodes, 'l1')!;
    expect(end1.start.x).toBeCloseTo(100, 5);
    expect(end1.end.x).toBeCloseTo(100, 5);
    expect(Math.min(end1.start.y, end1.end.y)).toBeCloseTo(0, 5);
    expect(Math.max(end1.start.y, end1.end.y)).toBeCloseTo(100, 5);
    expect(nextNodes['l1']!.size.width).toBeCloseTo(100, 5);
    expect(nextNodes['l1']!.size.height).toBeCloseTo(3, 5);
  });

  it('scales diagonal lines accurately in world space while preserving stroke width', () => {
    const f1 = lineFrame({ x: 0, y: 0 }, { x: 100, y: 100 }, 5);
    const f2 = lineFrame({ x: 100, y: 0 }, { x: 200, y: 100 }, 5);
    const nodes = mapWith(['l1', 'l2'], [
      createLine({ id: 'l1', parent: 'root', position: f1.position, size: f1.size, rotation: f1.rotation, strokes: [{ color: '#fff', width: 5, align: 'center' }] }),
      createLine({ id: 'l2', parent: 'root', position: f2.position, size: f2.size, rotation: f2.rotation, strokes: [{ color: '#fff', width: 5, align: 'center' }] }),
    ]);

    const obb0 = computeSelectionObb(nodes, ['l1', 'l2'], 0)!;
    const snapshots = captureObbLeafSnapshots(nodes, ['l1', 'l2']);
    // Double width only (scaleX = 2, scaleY = 1)
    const scale = {
      anchorWorld: { x: 0, y: 50 },
      rotation: 0,
      scaleX: 2,
      scaleY: 1,
      textScale: 2,
    };
    const solved = solveObbMultiResize(nodes, ['l1', 'l2'], snapshots, scale);
    const nextNodes: Record<string, SceneNode> = { ...nodes };
    for (const [id, tr] of solved) {
      nextNodes[id] = { ...nodes[id]!, position: tr.position, size: tr.size, rotation: tr.rotation } as SceneNode;
    }

    const end1 = lineEndpointWorldPositions(nextNodes, 'l1')!;
    expect(end1.start.x).toBeCloseTo(0, 5);
    expect(end1.start.y).toBeCloseTo(0, 5);
    expect(end1.end.x).toBeCloseTo(200, 5);
    expect(end1.end.y).toBeCloseTo(100, 5);
    expect(nextNodes['l1']!.size.height).toBeCloseTo(5, 5);
  });
});

describe('Rotated shapes, rotated OBBs, and vector paths in multi-resize', () => {
  it('swaps scale axes cleanly for a 90°-rotated rectangle inside a multi-selection', () => {
    const nodes = mapWith(['bar', 'anchor'], [
      // 200×40 bar rotated 90° => visually 40 wide × 200 tall
      createRect({
        id: 'bar',
        parent: 'root',
        position: { x: 0, y: 80 },
        size: { width: 200, height: 40 },
        rotation: Math.PI / 2,
      }),
      createRect({
        id: 'anchor',
        parent: 'root',
        position: { x: 200, y: 0 },
        size: { width: 40, height: 200 },
        rotation: 0,
      }),
    ]);

    const obb0 = computeSelectionObb(nodes, ['bar', 'anchor'], 0)!;
    expect(obb0.height).toBeCloseTo(200, 5);
    const snapshots = captureObbLeafSnapshots(nodes, ['bar', 'anchor']);
    // Squash vertically by 0.5
    const scale = computeObbScale(obb0, 's', { x: 140, y: 100 }, {
      preserveAspect: false,
      fromCenter: false,
    });
    const solved = solveObbMultiResize(nodes, ['bar', 'anchor'], snapshots, scale);

    // Local `width` of the 90°-rotated bar runs vertically, so it halves to 100 while local `height` stays 40!
    expect(solved.get('bar')!.size.width).toBeCloseTo(100, 5);
    expect(solved.get('bar')!.size.height).toBeCloseTo(40, 5);
    expect(solved.get('bar')!.rotation).toBeCloseTo(Math.PI / 2, 6);
  });

  it('resizes a rotated multi-selection cleanly along its own rotated OBB axes', () => {
    const theta = Math.PI / 4;
    const pivot = { x: 200, y: 200 };
    const orbit = (dx: number, dy: number) => ({
      x: pivot.x + dx * Math.cos(theta) - dy * Math.sin(theta),
      y: pivot.y + dx * Math.sin(theta) + dy * Math.cos(theta),
    });
    const c1 = orbit(-60, 0);
    const c2 = orbit(60, 0);
    const nodes = mapWith(['a', 'b'], [
      createRect({ id: 'a', parent: 'root', position: { x: c1.x - 40, y: c1.y - 30 }, size: { width: 80, height: 60 }, rotation: theta }),
      createRect({ id: 'b', parent: 'root', position: { x: c2.x - 40, y: c2.y - 30 }, size: { width: 80, height: 60 }, rotation: theta }),
    ]);

    const obb0 = computeSelectionObb(nodes, ['a', 'b'], theta)!;
    expect(obb0.width).toBeCloseTo(200, 5);
    expect(obb0.height).toBeCloseTo(60, 5);

    const snapshots = captureObbLeafSnapshots(nodes, ['a', 'b']);
    // Stretch east handle along the rotated OBB u-axis by +100 (200 -> 300 => scaleX = 1.5)
    const eastTarget = obbLocalToWorld(obb0, { x: 200, y: 0 });
    const scale = computeObbScale(obb0, 'e', eastTarget, {
      preserveAspect: false,
      fromCenter: false,
    });
    expect(scale.scaleX).toBeCloseTo(1.5, 6);
    expect(scale.scaleY).toBeCloseTo(1, 6);

    const solved = solveObbMultiResize(nodes, ['a', 'b'], snapshots, scale);
    expect(solved.get('a')!.size.width).toBeCloseTo(120, 5);
    expect(solved.get('a')!.size.height).toBeCloseTo(60, 5);
    expect(solved.get('a')!.rotation).toBeCloseTo(theta, 6);
    expect(solved.get('b')!.size.width).toBeCloseTo(120, 5);
    expect(solved.get('b')!.size.height).toBeCloseTo(60, 5);
  });

  it('transforms and mirrors PathNode contours + Bézier handles accurately on multi-resize flip', () => {
    const path = createPath({
      id: 'p1',
      parent: 'root',
      position: { x: 100, y: 100 },
      size: { width: 100, height: 80 },
      points: [
        { x: 0, y: 40, handleOut: { x: 30, y: 0 } },
        { x: 100, y: 0, handleIn: { x: 70, y: 0 } },
        { x: 100, y: 80 },
      ],
      closed: true,
    });
    const rect = createRect({
      id: 'r1',
      parent: 'root',
      position: { x: 220, y: 100 },
      size: { width: 80, height: 80 },
    });
    const nodes = mapWith(['p1', 'r1'], [path, rect]);
    const obb0 = computeSelectionObb(nodes, ['p1', 'r1'], 0)!;
    const snapshots = captureObbLeafSnapshots(nodes, ['p1', 'r1']);

    // Flip horizontally around the west edge (x=100): drag `e` handle from x=300 to x=-100 => scaleX = -1
    const scale = computeObbScale(obb0, 'e', { x: -100, y: 140 }, {
      preserveAspect: false,
      fromCenter: false,
      allowFlip: true,
    });
    expect(scale.flippedX).toBe(true);
    expect(scale.scaleX).toBeCloseTo(-1, 6);

    const solved = solveObbMultiResize(nodes, ['p1', 'r1'], snapshots, scale);
    const tr = solved.get('p1')!;
    const updatedPath = {
      ...path,
      position: tr.position,
      size: tr.size,
      rotation: tr.rotation,
      contours: tr.contours!,
      points: tr.points!,
    };
    const nextNodes: NodeMap = { ...nodes, p1: updatedPath };
    const mat = worldMatrix(nextNodes, 'p1');
    // Original anchor 0 was at world (100, 140) => mirrored across x=100 stays (100, 140)
    // Original anchor 1 was at world (200, 100) => mirrored across x=100 lands at (0, 100)
    // Original handleOut of anchor 0 was at world (130, 100) => mirrored across x=100 lands at (70, 100)
    const w0 = applyToPoint(mat, updatedPath.points[0]!);
    const w1 = applyToPoint(mat, updatedPath.points[1]!);
    const hOut0 = applyToPoint(mat, updatedPath.points[0]!.handleOut!);
    expect(w0.x).toBeCloseTo(100, 2);
    expect(w0.y).toBeCloseTo(140, 2);
    expect(w1.x).toBeCloseTo(0, 2);
    expect(w1.y).toBeCloseTo(100, 2);
    expect(hOut0.x).toBeCloseTo(70, 2);
    expect(hOut0.y).toBeCloseTo(100, 2);
  });

  it('threads frame overrides to nested children cleanly', () => {
    const nodes = mapWith(['f1', 'r1'], [
      createFrame({
        id: 'f1',
        parent: 'root',
        position: { x: 0, y: 0 },
        size: { width: 100, height: 100 },
        children: ['c1'],
      }),
      createRect({
        id: 'c1',
        parent: 'f1',
        position: { x: 20, y: 20 },
        size: { width: 40, height: 40 },
      }),
      createRect({
        id: 'r1',
        parent: 'root',
        position: { x: 100, y: 0 },
        size: { width: 100, height: 100 },
      }),
    ]);

    const leaves = collectScaleLeaves(nodes, ['f1', 'r1']);
    const obb0 = computeSelectionObb(nodes, leaves, 0)!;
    const snapshots = captureObbLeafSnapshots(nodes, leaves);
    const scale = computeObbScale(obb0, 'se', { x: 400, y: 200 }, {
      preserveAspect: true,
      fromCenter: false,
    });
    const solved = solveObbMultiResize(nodes, leaves, snapshots, scale);
    expect(solved.get('f1')!.size.width).toBeCloseTo(200, 5);
    expect(solved.get('c1')!.position.x).toBeCloseTo(40, 5);
    expect(solved.get('c1')!.size.width).toBeCloseTo(80, 5);
  });
});

describe('Figma-style corner-outside rotate zones & HUD formatting', () => {
  const obb = {
    center: { x: 200, y: 200 },
    width: 100,
    height: 100,
    rotation: 0,
  };
  const camera = createCamera({ x: 0, y: 0, zoom: 1 });

  it('detects outside-corner rotate zones without stealing interior or resize-handle clicks', () => {
    // Interior point -> null
    expect(hitObbCornerRotateZone(obb, { x: 245, y: 245 }, camera)).toBeNull();
    // Directly on SE corner handle (250, 250) -> null (resize handle owns <= 6px)
    expect(hitObbCornerRotateZone(obb, { x: 252, y: 252 }, camera)).toBeNull();
    // 10px diagonally outside SE corner -> 'se' rotate zone!
    expect(hitObbCornerRotateZone(obb, { x: 258, y: 258 }, camera)).toBe('se');
    // 10px diagonally outside NW corner -> 'nw' rotate zone!
    expect(hitObbCornerRotateZone(obb, { x: 142, y: 142 }, camera)).toBe('nw');
    // Far outside (> 13px) -> null
    expect(hitObbCornerRotateZone(obb, { x: 266, y: 266 }, camera)).toBeNull();
    expect(hitObbCornerRotateZone(obb, { x: 280, y: 280 }, camera)).toBeNull();
  });

  it('suppresses outside-corner rotate zone on tiny screen-space boxes at low zoom (v67.1)', () => {
    const lowZoomCam = createCamera({ x: 0, y: 0, zoom: 0.19 });
    // 100x100 at 0.19x = 19px on screen (< 28px min) -> must NOT steal nearby drags for rotation
    expect(hitObbCornerRotateZone(obb, { x: 295, y: 295 }, lowZoomCam)).toBeNull();
    expect(hitObbCornerRotateZone(obb, { x: 260, y: 260 }, lowZoomCam)).toBeNull();
  });

  it('disambiguates handles on degenerate 1px-wide OBBs by cursor side', () => {
    const thin = { center: { x: 100, y: 100 }, width: 1, height: 100, rotation: 0 };
    expect(hitObbResizeHandle(thin, { x: 102, y: 100 }, camera)).toBe('e');
    expect(hitObbResizeHandle(thin, { x: 98, y: 100 }, camera)).toBe('w');
  });

  it('formats crisp dimension labels without trailing .0 or -0', () => {
    expect(formatDimensionLabel(240, 120)).toBe('240 × 120');
    expect(formatDimensionLabel(123.44, 99.96)).toBe('123.4 × 100');
    expect(formatDimensionLabel(-0.01, 50)).toBe('0 × 50');
  });

  it('returns four clockwise corners matching handle positions', () => {
    const corners = obbCorners(obb);
    expect(corners[0]).toEqual({ x: 150, y: 150 });
    expect(corners[1]).toEqual({ x: 250, y: 150 });
    expect(corners[2]).toEqual({ x: 250, y: 250 });
    expect(corners[3]).toEqual({ x: 150, y: 250 });
  });
});

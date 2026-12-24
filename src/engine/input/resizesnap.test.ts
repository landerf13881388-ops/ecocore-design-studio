import { describe, expect, it } from 'vitest';
import { createFrame, createRect, createText } from '../scene/factory';
import { worldBounds } from '../scene/scene';
import type { NodeMap } from '../scene/scene';
import { computeResize, type ResizeOrigin } from './resize';
import { snapMultiResize, snapResize } from './resizesnap';

function scene(rotation = 0): NodeMap {
  const root = createFrame({
    id: 'root',
    size: { width: 1200, height: 800 },
    clipsContent: false,
    children: ['moving', 'target'],
  });
  const moving = createRect({
    id: 'moving',
    parent: 'root',
    position: { x: 100, y: 100 },
    size: { width: 60, height: 80 },
    rotation,
  });
  const target = createRect({
    id: 'target',
    parent: 'root',
    position: { x: 360, y: 180 },
    size: { width: 100, height: 100 },
  });
  return { root, moving, target } as NodeMap;
}

function origin(nodes: NodeMap): ResizeOrigin {
  const node = nodes.moving;
  if (node === undefined) throw new Error('moving node missing');
  return {
    position: { ...node.position },
    size: { ...node.size },
    rotation: node.rotation,
  };
}

describe('resize Smart Guides', () => {
  it('snaps a dragged height to a sibling World-AABB height', () => {
    const nodes = scene();
    const before = computeResize(
      origin(nodes),
      's',
      { x: 130, y: 196 },
      { preserveAspect: false, fromCenter: false },
    );
    expect(before.size.height).toBe(96);

    const result = snapResize(nodes, 'moving', origin(nodes), 's', before, {
      zoom: 1,
      candidateIds: ['target'],
      preserveAspect: false,
      fromCenter: false,
    });

    expect(result.snappedHeight).toBe(true);
    expect(result.snappedWidth).toBe(false);
    expect(result.result.size.height).toBeCloseTo(100);
    expect(result.result.position.y).toBeCloseTo(100);
    expect(result.guides.map((guide) => [guide.axis, guide.position])).toEqual([
      ['y', 180],
      ['y', 280],
    ]);
    expect(result.guides.every((guide) => guide.kind === 'dimension' && !guide.preview)).toBe(true);
    expect(result.guides.find((guide) => guide.label !== undefined)).toEqual(
      expect.objectContaining({ label: '100.0', measurement: expect.any(Object) }),
    );
  });

  it('snaps a text box height to a sibling World-AABB height', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 1200, height: 800 },
      clipsContent: false,
      children: ['moving', 'target'],
    });
    const moving = createText({
      id: 'moving',
      parent: 'root',
      position: { x: 100, y: 100 },
      size: { width: 160, height: 40 },
      text: 'Smart Guide text',
      autoSize: 'fixed',
      fontSize: 16,
      letterSpacing: 0,
    });
    const target = createRect({
      id: 'target',
      parent: 'root',
      position: { x: 360, y: 180 },
      size: { width: 100, height: 60 },
    });
    const nodes = { root, moving, target } as NodeMap;
    const origin: ResizeOrigin = {
      position: { ...moving.position },
      size: { ...moving.size },
      rotation: moving.rotation,
      fontSize: moving.fontSize,
      letterSpacing: moving.letterSpacing,
    };
    const result = snapResize(nodes, 'moving', origin, 's', {
      position: { x: 100, y: 100 },
      size: { width: 160, height: 58 },
      fontSize: 16,
      letterSpacing: 0,
    }, {
      zoom: 1,
      candidateIds: ['target'],
      preserveAspect: false,
      fromCenter: false,
    });

    expect(result.snappedHeight).toBe(true);
    expect(result.result.size.height).toBeCloseTo(60, 6);
    expect(result.guides.every((guide) => guide.kind === 'dimension')).toBe(true);
  });

  it('keeps a resize edge free outside the snap radius instead of pulling it', () => {
    const nodes = scene();
    const target = nodes.target;
    if (target === undefined) throw new Error('target missing');
    const withLowerTarget = {
      ...nodes,
      target: { ...target, position: { x: target.position.x, y: 220 } },
    } as NodeMap;
    const before = {
      position: { x: 100, y: 100 },
      size: { width: 60, height: 108 },
    };

    // 12px from the sibling edge: outside the 6px radius — no pull, no guide.
    const result = snapResize(withLowerTarget, 'moving', origin(nodes), 's', before, {
      zoom: 1,
      candidateIds: ['target'],
      preserveAspect: false,
      fromCenter: false,
    });

    expect(result.snappedHeight).toBe(false);
    expect(result.result.size.height).toBe(108);
    expect(result.guides).toEqual([]);
  });

  it('snaps a resize edge exactly to a sibling edge', () => {
    const nodes = scene();
    const target = nodes.target;
    if (target === undefined) throw new Error('target missing');
    const withLowerTarget = {
      ...nodes,
      target: { ...target, position: { x: target.position.x, y: 220 } },
    } as NodeMap;
    const result = snapResize(
      withLowerTarget,
      'moving',
      origin(nodes),
      's',
      { position: { x: 100, y: 100 }, size: { width: 60, height: 118 } },
      {
        zoom: 1,
        candidateIds: ['target'],
        preserveAspect: false,
        fromCenter: false,
      },
    );

    expect(result.snappedHeight).toBe(true);
    expect(result.result.size.height).toBeCloseTo(120, 6);
    expect(result.guides).toHaveLength(1);
    expect(result.guides[0]?.sourceAnchor).toBe('start');
    expect(result.guides[0]?.movingAnchor).toBe('end');
    expect(result.guides[0]?.preview).toBe(false);
  });

  it('solves the snap in World AABB space for a rotated object', () => {
    const nodes = scene(Math.PI / 6);
    const before = computeResize(
      origin(nodes),
      's',
      { x: 130, y: 182 },
      { preserveAspect: false, fromCenter: false },
    );
    const targetBounds = worldBounds(nodes, 'target');
    if (targetBounds === null) throw new Error('target bounds missing');

    const result = snapResize(nodes, 'moving', origin(nodes), 's', before, {
      zoom: 1,
      candidateIds: ['target'],
      preserveAspect: false,
      fromCenter: false,
    });
    const projected = {
      ...nodes,
      moving: { ...nodes.moving, ...result.result },
    } as NodeMap;
    const finalBounds = worldBounds(projected, 'moving');
    if (finalBounds === null) throw new Error('projected bounds missing');

    expect(result.snappedHeight).toBe(true);
    expect(finalBounds.height).toBeCloseTo(targetBounds.height, 6);
  });

  it('solves width and height against their nearest candidates independently', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 1200, height: 800 },
      clipsContent: false,
      children: ['moving', 'target', 'board'],
    });
    const moving = createRect({
      id: 'moving',
      parent: 'root',
      position: { x: 100, y: 100 },
      size: { width: 60, height: 80 },
    });
    const target = createRect({
      id: 'target',
      parent: 'root',
      position: { x: 360, y: 180 },
      size: { width: 100, height: 120 },
    });
    const board = createFrame({
      id: 'board',
      parent: 'root',
      position: { x: 600, y: 180 },
      size: { width: 140, height: 100 },
      clipsContent: false,
      children: [],
    });
    const nodes = { root, moving, target, board } as NodeMap;
    const before = {
      position: { x: 100, y: 100 },
      size: { width: 99, height: 99 },
    };
    const result = snapResize(nodes, 'moving', origin(nodes), 'se', before, {
      zoom: 1,
      candidateIds: ['target', 'board'],
      artboardIds: ['board'],
      preserveAspect: false,
      fromCenter: false,
    });

    // Width follows the sibling; height follows the Artboard. Both guides
    // remain coherent per axis instead of suppressing one another.
    expect(result.snappedWidth).toBe(true);
    expect(result.snappedHeight).toBe(true);
    expect(result.result.size.width).toBeCloseTo(100);
    expect(result.result.size.height).toBeCloseTo(100);
    expect(result.guides.filter((guide) => guide.axis === 'x').every((guide) => guide.sourceId === 'target')).toBe(true);
    expect(result.guides.filter((guide) => guide.axis === 'y').every((guide) => guide.sourceId === 'board')).toBe(true);
  });

  it('keeps the threshold in screen pixels', () => {
    const nodes = scene();
    const before = computeResize(
      origin(nodes),
      's',
      { x: 130, y: 196 },
      { preserveAspect: false, fromCenter: false },
    );
    const result = snapResize(nodes, 'moving', origin(nodes), 's', before, {
      zoom: 2,
      thresholdPx: 6,
      candidateIds: ['target'],
      preserveAspect: false,
      fromCenter: false,
    });
    // 16 world units from the sibling edge are 8 screen px at zoom 2 —
    // outside the 6px radius, so the drag stays exactly as proposed.
    expect(result.snappedHeight).toBe(false);
    expect(result.result.size.height).toBe(96);
    expect(result.guides).toEqual([]);
  });

  it('lets Cmd/Ctrl temporarily disable resize snapping and guides', () => {
    const nodes = scene();
    const before = computeResize(
      origin(nodes),
      's',
      { x: 130, y: 196 },
      { preserveAspect: false, fromCenter: false },
    );
    const result = snapResize(nodes, 'moving', origin(nodes), 's', before, {
      zoom: 1,
      candidateIds: ['target'],
      preserveAspect: false,
      fromCenter: false,
      snapEnabled: false,
    });

    expect(result).toEqual({
      result: before,
      guides: [],
      snappedWidth: false,
      snappedHeight: false,
    });
  });

  it('does not use hidden or locked candidates', () => {
    const hiddenBase = scene();
    const hidden = {
      ...hiddenBase,
      target: { ...hiddenBase.target, visible: false },
    } as NodeMap;
    const lockedBase = scene();
    const locked = {
      ...lockedBase,
      target: { ...lockedBase.target, locked: true },
    } as NodeMap;
    const before = computeResize(
      origin(hidden),
      's',
      { x: 130, y: 196 },
      { preserveAspect: false, fromCenter: false },
    );
    const hiddenResult = snapResize(hidden, 'moving', origin(hidden), 's', before, {
      zoom: 1,
      candidateIds: ['target'],
      preserveAspect: false,
      fromCenter: false,
    });
    const lockedResult = snapResize(locked, 'moving', origin(locked), 's', before, {
      zoom: 1,
      candidateIds: ['target'],
      preserveAspect: false,
      fromCenter: false,
    });
    expect(hiddenResult.snappedHeight).toBe(false);
    expect(lockedResult.snappedHeight).toBe(false);
  });

  it('omits unapplied candidate guides so only verified post-snap alignments paint', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 1200, height: 800 },
      clipsContent: false,
      children: ['moving', 'near', 'stale'],
    });
    const moving = createRect({
      id: 'moving',
      parent: 'root',
      position: { x: 100, y: 100 },
      size: { width: 60, height: 80 },
    });
    // Both 'near' (y=200) and 'stale' (y=203) are within 6px of proposed bottom (199).
    // 'near' wins (1px away); once snapped to y=200, 'stale' at y=203 is NOT aligned
    // and must not paint a false guide line.
    const near = createRect({
      id: 'near',
      parent: 'root',
      position: { x: 300, y: 200 },
      size: { width: 50, height: 50 },
    });
    const stale = createRect({
      id: 'stale',
      parent: 'root',
      position: { x: 400, y: 203 },
      size: { width: 50, height: 50 },
    });
    const nodes = { root, moving, near, stale } as NodeMap;
    const result = snapResize(
      nodes,
      'moving',
      origin(nodes),
      's',
      { position: { x: 100, y: 100 }, size: { width: 60, height: 99 } },
      {
        zoom: 1,
        candidateIds: ['near', 'stale'],
        preserveAspect: false,
        fromCenter: false,
      },
    );
    expect(result.snappedHeight).toBe(true);
    expect(result.result.size.height).toBeCloseTo(100);
    expect(result.guides.map((g) => g.position)).toEqual([200]);
  });

  it('snaps a resized edge to equal-gap spacing between two neighbours', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 1200, height: 800 },
      clipsContent: false,
      children: ['left', 'moving', 'right'],
    });
    const left = createRect({
      id: 'left',
      parent: 'root',
      position: { x: 0, y: 100 },
      size: { width: 60, height: 80 },
    });
    const moving = createRect({
      id: 'moving',
      parent: 'root',
      position: { x: 100, y: 100 },
      size: { width: 80, height: 80 },
    });
    const right = createRect({
      id: 'right',
      parent: 'root',
      position: { x: 240, y: 100 },
      size: { width: 60, height: 80 },
    });
    const nodes = { root, left, moving, right } as NodeMap;
    // Left gap is 100 - 60 = 40. For right gap to be 40, moving right edge must be 200 (width = 100).
    const result = snapResize(
      nodes,
      'moving',
      origin(nodes),
      'e',
      { position: { x: 100, y: 100 }, size: { width: 97, height: 80 } },
      {
        zoom: 1,
        candidateIds: ['left', 'right'],
        preserveAspect: false,
        fromCenter: false,
      },
    );
    expect(result.snappedWidth).toBe(true);
    expect(result.result.size.width).toBeCloseTo(100);
    expect(result.guides.filter((g) => g.kind === 'spacing')).toHaveLength(2);
  });

  it('snaps a multi-resize selection box to a sibling edge and dimension', () => {
    const nodes = scene();
    const bounds0 = { x: 100, y: 100, width: 60, height: 80 };
    // Proposed scale stretches height from 80 to 97 (3px shy of target's 100px height).
    const snapped = snapMultiResize(
      nodes,
      bounds0,
      's',
      { scaleX: 1, scaleY: 97 / 80, anchor: { x: 130, y: 100 }, textScale: 1 },
      {
        zoom: 1,
        candidateIds: ['target'],
        movingIds: ['moving'],
        preserveAspect: false,
        fromCenter: false,
      },
    );
    expect(snapped.snappedHeight).toBe(true);
    expect(snapped.bounds.height).toBeCloseTo(100);
    expect(snapped.scale.scaleY).toBeCloseTo(100 / 80);
  });

  it('v53.3: snaps a child resize flush to the parent container edge', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 1200, height: 800 },
      clipsContent: false,
      children: ['container'],
    });
    const container = createFrame({
      id: 'container',
      parent: 'root',
      position: { x: 200, y: 100 },
      size: { width: 400, height: 300 },
      clipsContent: false,
      children: ['child'],
    });
    const child = createRect({
      id: 'child',
      parent: 'container',
      position: { x: 40, y: 40 },
      size: { width: 120, height: 80 },
    });
    const nodes = { root, container, child } as NodeMap;
    // Child world right edge 360; container right edge 600. Drag the east
    // handle to width 355 (right edge 595) — 5px shy of the parent's edge.
    const result = snapResize(
      nodes,
      'child',
      { position: { x: 40, y: 40 }, size: { width: 120, height: 80 }, rotation: 0 },
      'e',
      { position: { x: 40, y: 40 }, size: { width: 355, height: 80 } },
      {
        zoom: 1,
        candidateIds: ['container'],
        preserveAspect: false,
        fromCenter: false,
      },
    );
    expect(result.snappedWidth).toBe(true);
    expect(result.result.size.width).toBeCloseTo(360);
    expect(result.guides).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          axis: 'x',
          sourceId: 'container',
          sourceAnchor: 'end',
          movingAnchor: 'end',
        }),
      ]),
    );
  });
});

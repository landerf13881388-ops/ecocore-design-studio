import { describe, expect, it } from 'vitest';
import { createEllipse, createFrame, createLine, createPath, createRect, createText } from '../scene/factory';
import type { NodeMap } from '../scene/scene';
import { worldBounds, worldMatrix } from '../scene/scene';
import { applyToPoint, toInversePoint } from '../math/matrix';
import { lineFrame, lineSegmentEndpoints } from './create';
import { lineEndpointWorldPositions } from './linehandles';
import { measureDistanceGuides, snapCreate, snapCreateLine, snapLineEndpointDrag, snapMove, buildMoveSnapContext, snapMovingBounds } from './snap';

function scene(): NodeMap {
  const root = createFrame({
    id: 'root',
    size: { width: 800, height: 500 },
    clipsContent: false,
    children: ['moving', 'target', 'other'],
  });
  const moving = createRect({
    id: 'moving',
    parent: 'root',
    position: { x: 100, y: 100 },
    size: { width: 40, height: 40 },
  });
  const target = createRect({
    id: 'target',
    parent: 'root',
    position: { x: 200, y: 160 },
    size: { width: 50, height: 50 },
  });
  const other = createRect({
    id: 'other',
    parent: 'root',
    position: { x: 500, y: 320 },
    size: { width: 30, height: 30 },
  });
  return { root, moving, target, other } as NodeMap;
}

describe('smart-guide snap engine', () => {
  it('a precomputed gesture context is bit-identical to the per-event walk (v52.8)', () => {
    // The v52.8 drag fix caches the stationary candidates on the gesture
    // (smartGuideCandidateIds + candidatesFor ran per pointer event and held
    // the heavy-project drag at p50 26.4 ms). Whatever snapMove answers
    // without the context, it must answer EXACTLY the same with it —
    // including guides, sticky hysteresis keys and spacing behaviour.
    const nodes = scene();
    const candidateIds = ['moving', 'target', 'other'];
    const artboardIds: string[] = [];
    const bounds = snapMovingBounds(nodes, ['moving']);
    const context = buildMoveSnapContext(nodes, ['moving'], artboardIds, bounds, candidateIds);
    for (const delta of [
      { x: 58, y: 38 },
      { x: 84, y: 0 },
      { x: -30, y: 12 },
      { x: 300, y: 180 },
      { x: 0, y: 0 },
    ]) {
      const direct = snapMove(nodes, ['moving'], delta, {
        zoom: 1,
        candidateIds,
        artboardIds,
        movingBounds: bounds,
        lockedAxis: null,
      });
      const cached = snapMove(nodes, ['moving'], delta, {
        zoom: 1,
        candidateIds,
        artboardIds,
        movingBounds: bounds,
        lockedAxis: null,
        context,
      });
      expect(cached).toEqual(direct);
    }
    // A sticky match fed back through the context path must also hold.
    const first = snapMove(nodes, ['moving'], { x: 58, y: 38 }, {
      zoom: 1,
      candidateIds,
      artboardIds,
      movingBounds: bounds,
      lockedAxis: null,
      context,
    });
    const glued = snapMove(nodes, ['moving'], { x: 62, y: 41 }, {
      zoom: 1,
      candidateIds,
      artboardIds,
      movingBounds: bounds,
      lockedAxis: null,
      stickyMatches: first.drivingMatches,
      context,
    });
    expect(glued.snappedX).toBe(true);
  });

  it('snaps to a tiny ellipse anchor instead of filtering it by size', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 600, height: 400 },
      clipsContent: false,
      children: ['moving', 'dot'],
    });
    const moving = createRect({
      id: 'moving',
      parent: 'root',
      position: { x: 100, y: 100 },
      size: { width: 40, height: 40 },
    });
    const dot = createEllipse({
      id: 'dot',
      parent: 'root',
      position: { x: 200, y: 114 },
      size: { width: 12, height: 12 },
    });
    const result = snapMove(
      { root, moving, dot } as NodeMap,
      ['moving'],
      { x: 84, y: 0 },
      { zoom: 1, candidateIds: ['dot'], lockedAxis: null },
    );

    expect(result.snappedX).toBe(true);
    expect(result.delta.x).toBeCloseTo(86);
    expect(result.guides[0]?.sourceId).toBe('dot');
  });

  it('snaps moving edges and centres in world space', () => {
    const result = snapMove(
      scene(),
      ['moving'],
      { x: 58, y: 38 },
      { zoom: 1, candidateIds: ['moving', 'target', 'other'], lockedAxis: null },
    );
    expect(result.delta).toEqual({ x: 60, y: 40 });
    expect(result.snappedX).toBe(true);
    expect(result.snappedY).toBe(true);
    expect(result.guides.map((guide) => [guide.axis, guide.position, guide.sourceId])).toEqual([
      ['x', 200, 'target'],
      ['y', 160, 'target'],
    ]);
    expect(result.guides.every((guide) => guide.spanEnd > guide.spanStart)).toBe(true);
  });

  it('keeps movement free and guide-free outside the snap radius, exact inside it', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 800, height: 500 },
      clipsContent: false,
      children: ['moving', 'target'],
    });
    const moving = createRect({
      id: 'moving',
      parent: 'root',
      position: { x: 100, y: 100 },
      size: { width: 40, height: 40 },
    });
    const target = createRect({
      id: 'target',
      parent: 'root',
      position: { x: 295, y: 200 },
      size: { width: 50, height: 50 },
    });
    const nodes = { root, moving, target } as NodeMap;
    // 15px from the target edge: outside the 6px radius — no pull, no guide.
    const free = snapMove(
      nodes,
      ['moving'],
      { x: 140, y: 0 },
      { zoom: 1, candidateIds: ['target'], lockedAxis: null },
    );
    expect(free.snappedX).toBe(false);
    expect(free.delta.x).toBe(140);
    expect(free.guides).toEqual([]);

    // 2.5px from the target edge: exact snap onto it, guide preview off.
    const snapped = snapMove(
      nodes,
      ['moving'],
      { x: 152.5, y: 0 },
      { zoom: 1, candidateIds: ['target'], lockedAxis: null },
    );
    expect(snapped.snappedX).toBe(true);
    expect(snapped.delta.x).toBe(155);
    expect(snapped.guides).toEqual([
      expect.objectContaining({ axis: 'x', sourceId: 'target', preview: false }),
    ]);
  });

  it('keeps spacing feedback exact-only: silent outside the radius, snapping inside', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 600, height: 240 },
      clipsContent: false,
      children: ['moving', 'left', 'right'],
    });
    const moving = createRect({
      id: 'moving',
      parent: 'root',
      position: { x: 183, y: 20 },
      size: { width: 20, height: 20 },
    });
    const left = createRect({
      id: 'left',
      parent: 'root',
      position: { x: 0, y: 0 },
      size: { width: 40, height: 80 },
    });
    const rightNode = createRect({
      id: 'right',
      parent: 'root',
      position: { x: 100, y: 0 },
      size: { width: 40, height: 80 },
    });
    const nodes = { root, moving, left, right: rightNode } as NodeMap;
    // 17px from the equal-gap slot: outside the 6px radius, nothing paints.
    const free = snapMove(
      nodes,
      ['moving'],
      { x: 0, y: 0 },
      { zoom: 1, candidateIds: ['left', 'right'], lockedAxis: 'x' },
    );
    expect(free.snappedX).toBe(false);
    expect(free.delta.x).toBe(0);
    expect(free.guides).toEqual([]);

    const hard = snapMove(
      { ...nodes, moving: { ...moving, position: { x: 198, y: 20 } } } as NodeMap,
      ['moving'],
      { x: 0, y: 0 },
      { zoom: 1, candidateIds: ['left', 'right'], lockedAxis: 'x' },
    );
    expect(hard.snappedX).toBe(true);
    expect(hard.delta.x).toBe(2);
    expect(hard.guides[0]?.kind).toBe('spacing');
    expect(hard.guides[0]?.label).toBe('60.0');
    expect(hard.guides[0]?.preview).toBe(false);
    expect(hard.guides[0]?.spacing?.left).toBe('left');
    expect(hard.guides[0]?.spacing?.right).toBe('right');
  });

  it('does not build a spacing guide across Artboard scope boundaries', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 1000, height: 400 },
      clipsContent: false,
      children: ['artboard-a', 'artboard-b'],
    });
    const artboardA = createFrame({
      id: 'artboard-a',
      parent: 'root',
      size: { width: 400, height: 300 },
      clipsContent: false,
      children: ['moving'],
    });
    const artboardB = createFrame({
      id: 'artboard-b',
      parent: 'root',
      position: { x: 500, y: 0 },
      size: { width: 400, height: 300 },
      clipsContent: false,
      children: ['left-b', 'right-b'],
    });
    const moving = createRect({
      id: 'moving',
      parent: 'artboard-a',
      position: { x: 180, y: 20 },
      size: { width: 20, height: 20 },
    });
    const leftB = createRect({
      id: 'left-b',
      parent: 'artboard-b',
      position: { x: 0, y: 0 },
      size: { width: 40, height: 80 },
    });
    const rightB = createRect({
      id: 'right-b',
      parent: 'artboard-b',
      position: { x: 100, y: 0 },
      size: { width: 40, height: 80 },
    });
    const result = snapMove(
      { root, 'artboard-a': artboardA, 'artboard-b': artboardB, moving, 'left-b': leftB, 'right-b': rightB } as NodeMap,
      ['moving'],
      { x: 0, y: 0 },
      {
        zoom: 1,
        candidateIds: ['artboard-a', 'artboard-b', 'left-b', 'right-b'],
        artboardIds: ['artboard-a', 'artboard-b'],
        lockedAxis: 'y',
      },
    );

    expect(result.guides.filter((guide) => guide.kind === 'spacing')).toEqual([]);
    expect(result.delta).toEqual({ x: 0, y: 0 });
  });

  it('keeps Shift axis-lock intact and uses screen-pixel magnetic thresholds', () => {
    const result = snapMove(
      scene(),
      ['moving'],
      { x: 58, y: 38 },
      { zoom: 2, thresholdPx: 6, candidateIds: ['target'], lockedAxis: 'x' },
    );
    expect(result.delta).toEqual({ x: 60, y: 38 });
    expect(result.snappedX).toBe(true);
    expect(result.snappedY).toBe(false);
    expect(result.guides).toHaveLength(1);

    const tooFar = snapMove(
      scene(),
      ['moving'],
      { x: 70, y: 0 },
      { zoom: 1, thresholdPx: 6, candidateIds: ['other'], lockedAxis: null },
    );
    expect(tooFar.delta).toEqual({ x: 70, y: 0 });
    expect(tooFar.guides).toHaveLength(0);
  });

  it('keeps press-relative deltas from reusing the last snapped position', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 1400, height: 1000 },
      clipsContent: false,
      children: ['artboard'],
    });
    const artboard = createFrame({
      id: 'artboard',
      parent: 'root',
      position: { x: 0, y: 0 },
      size: { width: 1280, height: 832 },
      clipsContent: false,
      children: ['moving'],
    });
    const moving = createRect({
      id: 'moving',
      parent: 'artboard',
      position: { x: 560, y: 500 },
      size: { width: 160, height: 160 },
    });
    const nodes = { root, artboard, moving } as NodeMap;
    const pressBounds = { x: 560, y: 500, width: 160, height: 160 };
    const first = snapMove(
      nodes,
      ['moving'],
      { x: 0, y: -164 },
      {
        zoom: 1,
        candidateIds: ['artboard'],
        artboardIds: ['artboard'],
        movingBounds: pressBounds,
        lockedAxis: null,
      },
    );
    expect(first.delta).toEqual({ x: 0, y: -164 });
    expect(first.guides).toHaveLength(2);

    const free = snapMove(
      nodes,
      ['moving'],
      { x: 0, y: -145 },
      {
        zoom: 1,
        candidateIds: ['artboard'],
        artboardIds: ['artboard'],
        movingBounds: pressBounds,
        lockedAxis: null,
      },
    );
    expect(free.snappedY).toBe(false);
    expect(free.delta.y).toBe(-145);
    // The X centre still applies exactly; the Y near-miss paints nothing.
    expect(free.guides.map((guide) => guide.axis)).toEqual(['x']);
    expect(free.guides.every((guide) => guide.preview === false)).toBe(true);

    // The UI writes the first snapped position before the next pointer event.
    // The next proposed delta is still press-relative, so the solver must not
    // measure it from the already-snapped live position.
    const afterFirst = {
      ...nodes,
      moving: { ...moving, position: { x: 560, y: 336 } },
    } as NodeMap;
    const second = snapMove(
      afterFirst,
      ['moving'],
      { x: 0, y: 78 },
      {
        zoom: 1,
        candidateIds: ['artboard'],
        artboardIds: ['artboard'],
        movingBounds: pressBounds,
        lockedAxis: null,
      },
    );
    expect(second.delta).toEqual({ x: 0, y: 78 });
    expect(second.guides.map((guide) => guide.axis)).toEqual(['x']);
  });

  it('ignores a containing backing surface in favour of the nearby sibling', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 1400, height: 1000 },
      clipsContent: false,
      children: ['artboard'],
    });
    const artboard = createFrame({
      id: 'artboard',
      parent: 'root',
      size: { width: 1000, height: 700 },
      clipsContent: false,
      children: ['moving', 'surface', 'target'],
    });
    const moving = createRect({
      id: 'moving',
      parent: 'artboard',
      position: { x: 100, y: 151 },
      size: { width: 100, height: 22 },
    });
    const surface = createRect({
      id: 'surface',
      parent: 'artboard',
      position: { x: 0, y: 0 },
      size: { width: 340, height: 320 },
    });
    const target = createRect({
      id: 'target',
      parent: 'artboard',
      position: { x: 300, y: 153 },
      size: { width: 100, height: 22 },
    });
    const nodes = { root, artboard, moving, surface, target } as NodeMap;
    const result = snapMove(
      nodes,
      ['moving'],
      { x: 0, y: 0 },
      {
        zoom: 1,
        candidateIds: ['artboard', 'surface', 'target'],
        artboardIds: ['artboard'],
        lockedAxis: null,
      },
    );

    expect(result.snappedY).toBe(true);
    expect(result.delta.y).toBeCloseTo(2);
    expect(result.guides.map((guide) => guide.sourceId)).toEqual(['target']);
  });

  it('snaps Artboard center on X independently of a local Y guide', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 1200, height: 900 },
      clipsContent: false,
      children: ['artboard'],
    });
    const artboard = createFrame({
      id: 'artboard',
      parent: 'root',
      size: { width: 800, height: 600 },
      clipsContent: false,
      children: ['moving', 'local'],
    });
    const moving = createRect({
      id: 'moving',
      parent: 'artboard',
      position: { x: 376, y: 200 },
      size: { width: 40, height: 40 },
    });
    const local = createRect({
      id: 'local',
      parent: 'artboard',
      position: { x: 520, y: 200 },
      size: { width: 40, height: 40 },
    });
    const nodes = { root, artboard, moving, local } as NodeMap;
    const result = snapMove(
      nodes,
      ['moving'],
      { x: 0, y: 0 },
      {
        zoom: 1,
        candidateIds: ['artboard', 'local'],
        artboardIds: ['artboard'],
        lockedAxis: null,
      },
    );

    // The Artboard centre snaps exactly on X while the sibling edge snaps
    // exactly on Y — independent axes, both applied as real snaps.
    expect(result.guides.map((guide) => [guide.axis, guide.sourceId])).toEqual([
      ['x', 'artboard'],
      ['y', 'local'],
    ]);
    expect(result.guides[0]?.sourceAnchor).toBe('center');
    expect(result.guides[0]?.movingAnchor).toBe('center');
    expect(result.delta.x).toBe(4);
    expect(result.delta.y).toBe(0);
    expect(result.snappedX).toBe(true);
    expect(result.snappedY).toBe(true);
  });

  it('keeps artboard and local-object guides from mixing axes', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 1200, height: 900 },
      clipsContent: false,
      children: ['artboard'],
    });
    const artboard = createFrame({
      id: 'artboard',
      parent: 'root',
      position: { x: 0, y: 0 },
      size: { width: 800, height: 600 },
      clipsContent: false,
      children: ['moving', 'local'],
    });
    const moving = createRect({
      id: 'moving',
      parent: 'artboard',
      position: { x: 100, y: 100 },
      size: { width: 40, height: 40 },
    });
    const local = createRect({
      id: 'local',
      parent: 'artboard',
      position: { x: 500, y: 198 },
      size: { width: 50, height: 50 },
    });
    const nodes = { root, artboard, moving, local } as NodeMap;
    const result = snapMove(
      nodes,
      ['moving'],
      { x: 280, y: 98 },
      {
        zoom: 1,
        candidateIds: ['artboard', 'local'],
        artboardIds: ['artboard'],
        lockedAxis: null,
      },
    );

    // The artboard's horizontal centre is exactly snapped, while the local
    // object's top is exactly snapped on Y. Motion still chooses one coherent
    // reference per axis, but both applied guide lines paint for feedback.
    expect(result.delta).toEqual({ x: 280, y: 98 });
    expect(result.guides.map((guide) => [guide.axis, guide.sourceId])).toEqual([
      ['x', 'artboard'],
      ['y', 'local'],
    ]);
  });

  it('does not snap a selection to its own descendants', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 500, height: 400 },
      clipsContent: false,
      children: ['moving-frame', 'target'],
    });
    const movingFrame = createFrame({
      id: 'moving-frame',
      parent: 'root',
      position: { x: 50, y: 50 },
      size: { width: 160, height: 120 },
      clipsContent: false,
      children: ['child'],
    });
    const child = createRect({
      id: 'child',
      parent: 'moving-frame',
      position: { x: 30, y: 20 },
      size: { width: 20, height: 20 },
    });
    const target = createRect({
      id: 'target',
      parent: 'root',
      position: { x: 300, y: 80 },
      size: { width: 30, height: 30 },
    });
    const nodes = { root, 'moving-frame': movingFrame, child, target } as NodeMap;
    const result = snapMove(
      nodes,
      ['moving-frame'],
      { x: 28, y: 0 },
      { zoom: 1, candidateIds: ['child', 'target'], lockedAxis: null },
    );
    expect(result.guides.every((guide) => guide.sourceId !== 'child')).toBe(true);
  });

  it('uses the creation parent to keep shape snapping inside its Artboard scope', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 1200, height: 500 },
      clipsContent: false,
      children: ['artboard-a', 'artboard-b'],
    });
    const artboardA = createFrame({
      id: 'artboard-a',
      parent: 'root',
      size: { width: 500, height: 400 },
      clipsContent: false,
      children: ['target-a'],
    });
    const artboardB = createFrame({
      id: 'artboard-b',
      parent: 'root',
      position: { x: 650, y: 0 },
      size: { width: 500, height: 400 },
      clipsContent: false,
      children: ['target-b'],
    });
    const targetA = createRect({
      id: 'target-a',
      parent: 'artboard-a',
      position: { x: 200, y: 100 },
      size: { width: 40, height: 40 },
    });
    const targetB = createRect({
      id: 'target-b',
      parent: 'artboard-b',
      position: { x: 200, y: 100 },
      size: { width: 40, height: 40 },
    });
    const nodes = { root, 'artboard-a': artboardA, 'artboard-b': artboardB, 'target-a': targetA, 'target-b': targetB } as NodeMap;
    const result = snapCreate(
      nodes,
      { x: 158, y: 100, width: 40, height: 40 },
      {
        parentId: 'artboard-a',
        zoom: 1,
        candidateIds: Object.keys(nodes),
        artboardIds: ['artboard-a', 'artboard-b'],
      },
    );

    expect(result.snappedX).toBe(true);
    expect(result.delta.x).toBe(2);
    expect(result.guides.map((guide) => guide.sourceId)).toContain('target-a');
    expect(result.guides.map((guide) => guide.sourceId)).not.toContain('target-b');
  });

  it('keeps a creation draft free outside the snap radius and exact inside, without mutating the document', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 600, height: 400 },
      clipsContent: false,
      children: ['target'],
    });
    const target = createRect({
      id: 'target',
      parent: 'root',
      position: { x: 200, y: 100 },
      size: { width: 60, height: 60 },
    });
    const nodes = { root, target } as NodeMap;
    // 19px from the target edge (and off the target's Y band): free draft.
    const free = snapCreate(nodes, { x: 141, y: 300, width: 40, height: 40 }, {
      parentId: 'root',
      zoom: 1,
      candidateIds: ['target'],
    });
    expect(free.snappedX).toBe(false);
    expect(free.delta.x).toBe(0);
    expect(free.guides).toEqual([]);

    // 3px from the target edge: exact snap onto it.
    const snapped = snapCreate(nodes, { x: 157, y: 300, width: 40, height: 40 }, {
      parentId: 'root',
      zoom: 1,
      candidateIds: ['target'],
    });
    expect(snapped.snappedX).toBe(true);
    expect(snapped.delta.x).toBe(3);
    expect(snapped.guides).toContainEqual(
      expect.objectContaining({ axis: 'x', sourceId: 'target', preview: false }),
    );
    expect(nodes.target?.position).toEqual({ x: 200, y: 100 });
  });

  it('lets Cmd/Ctrl temporarily disable Move and Create snapping without changing raw deltas', () => {
    const nodes = scene();
    const move = snapMove(
      nodes,
      ['moving'],
      { x: 60, y: 40 },
      {
        zoom: 1,
        candidateIds: ['target'],
        lockedAxis: null,
        snapEnabled: false,
      },
    );
    expect(move).toEqual({
      delta: { x: 60, y: 40 },
      guides: [],
      snappedX: false,
      snappedY: false,
      drivingMatches: {},
    });

    const create = snapCreate(
      nodes,
      { x: 198, y: 160, width: 40, height: 40 },
      {
        parentId: 'root',
        zoom: 1,
        candidateIds: ['target'],
        snapEnabled: false,
      },
    );
    expect(create).toEqual({
      delta: { x: 0, y: 0 },
      guides: [],
      snappedX: false,
      snappedY: false,
      drivingMatches: {},
    });
  });
});

describe('snapCreateLine', () => {
  const SW = 2;

  const identity = {
    toWorld: (point: { x: number; y: number }) => point,
    toLocal: (point: { x: number; y: number }) => point,
  };

  it('snaps a drawn line to the same edges Move will keep matching', () => {
    // Horizontal draft just below the target's top edge: ink 165..167 vs 160.
    const draft = lineFrame({ x: 210, y: 166 }, { x: 260, y: 166 }, SW);
    const result = snapCreateLine(scene(), draft, {
      parentId: 'root',
      zoom: 1,
      strokeWidth: SW,
      ...identity,
    });

    expect(result.snappedY).toBe(true);
    expect(result.snappedX).toBe(false);
    expect(result.delta).toEqual({ x: 0, y: -5 });
    expect(result.frame.position).toEqual({ x: 210, y: 160 });
    expect(result.frame.size).toEqual(draft.size);
    expect(result.frame.rotation).toBe(draft.rotation);
    expect(result.guides[0]?.sourceId).toBe('target');
    expect(result.guides[0]?.sourceAnchor).toBe('start');
    expect(result.guides[0]?.movingAnchor).toBe('start');
  });

  it('snaps the nearest ink edge onto a sibling centre', () => {
    // Ink 182..184 chasing the target's vertical centre at 185: the nearest
    // anchor pair is the ink's bottom edge, exactly like Move would match.
    const draft = lineFrame({ x: 210, y: 183 }, { x: 260, y: 183 }, SW);
    const result = snapCreateLine(scene(), draft, {
      parentId: 'root',
      zoom: 1,
      strokeWidth: SW,
      ...identity,
    });

    expect(result.snappedY).toBe(true);
    expect(result.delta).toEqual({ x: 0, y: 1 });
    expect(result.frame.position.y).toBe(183);
    expect(result.guides[0]?.sourceAnchor).toBe('center');
    expect(result.guides[0]?.movingAnchor).toBe('end');
  });

  it('keeps length and angle when a diagonal draft snaps', () => {
    // Diagonal ink top ≈ 157.106 vs the target's top edge 160: within the field.
    const draft = lineFrame({ x: 300, y: 158 }, { x: 380, y: 198 }, SW);
    const result = snapCreateLine(scene(), draft, {
      parentId: 'root',
      zoom: 1,
      strokeWidth: SW,
      ...identity,
    });

    expect(result.snappedY).toBe(true);
    expect(result.frame.rotation).toBeCloseTo(draft.rotation, 9);
    expect(result.frame.size.width).toBeCloseTo(draft.size.width, 9);
    expect(result.frame.size.height).toBe(SW);
    // The ink's world top edge lands exactly on the sibling edge after the
    // correction — computed through the butt caps' normal reach.
    const [a, b] = lineSegmentEndpoints(result.frame);
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const ny = (len === 0 ? 0 : (b.x - a.x) / len) * (SW / 2);
    const inkTop = Math.min(a.y + ny, a.y - ny, b.y + ny, b.y - ny);
    expect(inkTop).toBeCloseTo(160, 9);
  });

  it('leaves the draft untouched when nothing is inside the field', () => {
    const draft = lineFrame({ x: 600, y: 60 }, { x: 700, y: 60 }, SW);
    const result = snapCreateLine(scene(), draft, {
      parentId: 'root',
      zoom: 1,
      strokeWidth: SW,
      ...identity,
    });

    expect(result.frame).toEqual(draft);
    expect(result.delta).toEqual({ x: 0, y: 0 });
    expect(result.guides).toEqual([]);
    expect(result.snappedX).toBe(false);
    expect(result.snappedY).toBe(false);
  });

  it('skips the field entirely when snapping is disabled', () => {
    // Overlapping the target's top edge exactly — still no guide when off.
    const draft = lineFrame({ x: 210, y: 161 }, { x: 260, y: 161 }, SW);
    const result = snapCreateLine(scene(), draft, {
      parentId: 'root',
      zoom: 1,
      strokeWidth: SW,
      snapEnabled: false,
      ...identity,
    });

    expect(result.frame).toEqual(draft);
    expect(result.guides).toEqual([]);
    expect(result.delta).toEqual({ x: 0, y: 0 });
  });

  it('snaps through a rotated parent and lands exactly on the sibling edge', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 2000, height: 1200 },
      clipsContent: false,
      children: ['board'],
    });
    const board = createFrame({
      id: 'board',
      parent: 'root',
      position: { x: 1000, y: 40 },
      size: { width: 400, height: 300 },
      rotation: Math.PI / 2,
      children: ['t2'],
    });
    const t2 = createRect({
      id: 't2',
      parent: 'board',
      position: { x: 10, y: 16 },
      size: { width: 50, height: 50 },
    });
    const nodes = { root, board, t2 } as NodeMap;
    const matrix = worldMatrix(nodes, 'board');
    // Board-local draft whose world ink sits 3px below the sibling's top
    // edge (rotation about the frame centre turns local x into world y).
    const draft = lineFrame({ x: 13, y: 23 }, { x: 113, y: 23 }, SW);
    const result = snapCreateLine(nodes, draft, {
      parentId: 'board',
      zoom: 1,
      strokeWidth: SW,
      toWorld: (point) => applyToPoint(matrix, point),
      toLocal: (point) => toInversePoint(matrix, point) ?? point,
    });

    // Translation only: the segment keeps its length and angle.
    expect(result.frame.size.width).toBeCloseTo(draft.size.width, 9);
    expect(result.frame.rotation).toBeCloseTo(draft.rotation, 9);
    // The corrected ink's world top edge sits exactly on the sibling's.
    const [a, b] = lineSegmentEndpoints(result.frame);
    const aW = applyToPoint(matrix, a);
    const bW = applyToPoint(matrix, b);
    const len = Math.hypot(bW.x - aW.x, bW.y - aW.y);
    const ny = (len === 0 ? 0 : (bW.x - aW.x) / len) * (SW / 2);
    const inkTop = Math.min(aW.y + ny, aW.y - ny, bW.y + ny, bW.y - ny);
    const target = worldBounds(nodes, 't2');
    if (target === null) throw new Error('target bounds missing');
    expect(inkTop).toBeCloseTo(target.y, 6);
    expect(result.snappedY).toBe(true);
  });
});

describe('snapLineEndpointDrag', () => {
  const endpointScene = (): NodeMap => {
    const root = createFrame({
      id: 'root',
      size: { width: 2000, height: 1200 },
      clipsContent: false,
      children: ['target', 'target-line'],
    });
    const target = createRect({
      id: 'target',
      parent: 'root',
      position: { x: 200, y: 160 },
      size: { width: 50, height: 50 },
    });
    const targetLine = createLine({
      id: 'target-line',
      parent: 'root',
      position: { x: 100, y: 199 },
      size: { width: 200, height: 2 },
    });
    return { root, target, 'target-line': targetLine } as NodeMap;
  };

  it('lands the dragged end exactly on a sibling line endpoint, past its ink edge', () => {
    // The anchor line runs (100,200)→(300,200) with a 2px stroke: its AABB
    // bottom edge (201) is 2px from the draft end, the endpoint (300,200) 3px.
    // End-to-end contact is the point of the gesture, so the endpoint wins.
    const result = snapLineEndpointDrag(endpointScene(), { x: 297, y: 203 }, {
      zoom: 1,
      excludeIds: ['dragged'],
    });

    expect(result.snappedX).toBe(true);
    expect(result.snappedY).toBe(true);
    expect(result.delta).toEqual({ x: 3, y: -3 });
    const guides = result.guides;
    expect(guides.some((guide) => guide.axis === 'x' && guide.position === 300)).toBe(true);
    expect(guides.some((guide) => guide.axis === 'y' && guide.position === 200)).toBe(true);
    for (const guide of guides) expect(guide.sourceId).toBe('target-line');
  });

  it('snaps the endpoint onto a sibling box edge', () => {
    const result = snapLineEndpointDrag(endpointScene(), { x: 210, y: 163 }, {
      zoom: 1,
      excludeIds: ['dragged'],
    });

    expect(result.snappedY).toBe(true);
    expect(result.snappedX).toBe(false);
    expect(result.delta).toEqual({ x: 0, y: -3 });
    expect(result.guides[0]?.position).toBe(160);
    expect(result.guides[0]?.sourceId).toBe('target');
  });

  it('never lets the dragged line attract its own ends', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 2000, height: 1200 },
      clipsContent: false,
      children: ['target', 'target-line', 'dragged'],
    });
    const target = createRect({
      id: 'target',
      parent: 'root',
      position: { x: 200, y: 160 },
      size: { width: 50, height: 50 },
    });
    const targetLine = createLine({
      id: 'target-line',
      parent: 'root',
      position: { x: 100, y: 199 },
      size: { width: 200, height: 2 },
    });
    const dragged = createLine({
      id: 'dragged',
      parent: 'root',
      position: { x: 600, y: 99 },
      size: { width: 200, height: 2 },
    });
    // The draft end sits 3px from the dragged line's own start end and 1px
    // from its own ink edge — nothing else is within the field.
    const result = snapLineEndpointDrag({ root, target, 'target-line': targetLine, dragged } as NodeMap, { x: 603, y: 100 }, {
      zoom: 1,
      excludeIds: ['dragged'],
    });

    expect(result.delta).toEqual({ x: 0, y: 0 });
    expect(result.guides).toEqual([]);
    expect(result.snappedX).toBe(false);
    expect(result.snappedY).toBe(false);
  });

  it('leaves a free endpoint untouched', () => {
    const result = snapLineEndpointDrag(endpointScene(), { x: 1500, y: 900 }, {
      zoom: 1,
      excludeIds: ['dragged'],
    });

    expect(result.delta).toEqual({ x: 0, y: 0 });
    expect(result.guides).toEqual([]);
  });

  it('skips the field entirely when snapping is disabled', () => {
    // Dead on the sibling endpoint — still no snap when off.
    const result = snapLineEndpointDrag(endpointScene(), { x: 300, y: 200 }, {
      zoom: 1,
      excludeIds: ['dragged'],
      snapEnabled: false,
    });

    expect(result.delta).toEqual({ x: 0, y: 0 });
    expect(result.guides).toEqual([]);
  });

  it('snaps onto the active Artboard edge', () => {
    // A real Artboard is a child of the document root, never the root itself.
    const root = createFrame({
      id: 'root',
      size: { width: 2000, height: 1200 },
      clipsContent: false,
      children: ['board', 'target', 'target-line'],
    });
    const board = createFrame({
      id: 'board',
      parent: 'root',
      position: { x: 0, y: 0 },
      size: { width: 800, height: 500 },
      isArtboard: true,
      children: [],
    });
    const target = createRect({
      id: 'target',
      parent: 'root',
      position: { x: 200, y: 160 },
      size: { width: 50, height: 50 },
    });
    const targetLine = createLine({
      id: 'target-line',
      parent: 'root',
      position: { x: 100, y: 199 },
      size: { width: 200, height: 2 },
    });
    const result = snapLineEndpointDrag({ root, board, target, 'target-line': targetLine } as NodeMap, { x: 5, y: 250 }, {
      zoom: 1,
      excludeIds: ['dragged'],
      artboardIds: ['board'],
    });

    expect(result.snappedX).toBe(true);
    expect(result.delta).toEqual({ x: -5, y: 0 });
    expect(result.guides[0]?.sourceId).toBe('board');
  });

  it('snaps through a rotated parent and lands exactly on the sibling endpoint', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 2000, height: 1200 },
      clipsContent: false,
      children: ['board'],
    });
    const board = createFrame({
      id: 'board',
      parent: 'root',
      position: { x: 1000, y: 40 },
      size: { width: 400, height: 300 },
      rotation: Math.PI / 2,
      children: ['sib', 'dragged'],
    });
    const sib = createLine({
      id: 'sib',
      parent: 'board',
      position: { x: 10, y: 15 },
      size: { width: 50, height: 2 },
    });
    const dragged = createLine({
      id: 'dragged',
      parent: 'board',
      position: { x: 10, y: 60 },
      size: { width: 50, height: 2 },
    });
    const nodes = { root, board, sib, dragged } as NodeMap;
    const matrix = worldMatrix(nodes, 'board');
    const apply = (point: { x: number; y: number }) => applyToPoint(matrix, point);
    // Board-local draft end 3px past the sibling's end (60,16) on both axes.
    const draftWorld = apply({ x: 63, y: 19 });
    const result = snapLineEndpointDrag(nodes, draftWorld, {
      zoom: 1,
      excludeIds: ['dragged'],
    });

    expect(result.snappedX).toBe(true);
    expect(result.snappedY).toBe(true);
    const target = apply({ x: 60, y: 16 });
    expect(draftWorld.x + result.delta.x).toBeCloseTo(target.x, 6);
    expect(draftWorld.y + result.delta.y).toBeCloseTo(target.y, 6);
    // The field is world-space: the matched guide references the sibling line.
    expect(result.guides.every((guide) => guide.sourceId === 'sib')).toBe(true);
    // And the sibling's endpoint really is where lineEndpointWorldPositions says.
    const ends = lineEndpointWorldPositions(nodes, 'sib');
    if (ends === null) throw new Error('sibling endpoints missing');
    expect(ends.end.x).toBeCloseTo(target.x, 6);
    expect(ends.end.y).toBeCloseTo(target.y, 6);
  });
});

describe('sticky snapping (hysteresis)', () => {
  it('holds the previous match inside the exit radius beyond the enter threshold', () => {
    const nodes = scene();
    // 8px off target's left edge: beyond the 6px enter radius, so free…
    const free = snapMove(nodes, ['moving'], { x: 52, y: 0 }, {
      zoom: 1,
      candidateIds: ['target'],
      lockedAxis: null,
    });
    expect(free.snappedX).toBe(false);
    expect(free.delta.x).toBe(52);

    // …but the previous driving match keeps snapping within the 12px exit.
    const sticky = snapMove(nodes, ['moving'], { x: 52, y: 0 }, {
      zoom: 1,
      candidateIds: ['target'],
      lockedAxis: null,
      stickyMatches: { x: { candidateId: 'target', movingAnchor: 'end', sourceAnchor: 'start' } },
    });
    expect(sticky.snappedX).toBe(true);
    expect(sticky.delta.x).toBe(60);
  });

  it('releases the stick once the pointer leaves the exit radius', () => {
    const nodes = scene();
    const result = snapMove(nodes, ['moving'], { x: 46, y: 0 }, {
      zoom: 1,
      candidateIds: ['target'],
      lockedAxis: null,
      stickyMatches: { x: { candidateId: 'target', movingAnchor: 'end', sourceAnchor: 'start' } },
    });
    // 14px away: past the exit radius — movement is free again.
    expect(result.snappedX).toBe(false);
    expect(result.delta.x).toBe(46);
  });

  it('prefers the sticky candidate over a strictly closer newcomer', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 1000, height: 400 },
      clipsContent: false,
      children: ['moving', 'held', 'newcomer'],
    });
    const moving = createRect({
      id: 'moving',
      parent: 'root',
      position: { x: 100, y: 100 },
      size: { width: 40, height: 40 },
    });
    const held = createRect({
      id: 'held',
      parent: 'root',
      position: { x: 149, y: 40 },
      size: { width: 10, height: 10 },
    });
    const newcomer = createRect({
      id: 'newcomer',
      parent: 'root',
      position: { x: 143, y: 300 },
      size: { width: 10, height: 10 },
    });
    const nodes = { root, moving, held, newcomer } as NodeMap;
    // Without stickiness the 3px-away newcomer wins over the 9px-away held candidate.
    const plain = snapMove(nodes, ['moving'], { x: 0, y: 0 }, {
      zoom: 1,
      candidateIds: ['held', 'newcomer'],
      lockedAxis: null,
    });
    expect(plain.drivingMatches.x?.candidateId).toBe('newcomer');
    // With stickiness the previous candidate holds even though it is farther.
    const glued = snapMove(nodes, ['moving'], { x: 0, y: 0 }, {
      zoom: 1,
      candidateIds: ['held', 'newcomer'],
      lockedAxis: null,
      stickyMatches: { x: { candidateId: 'held', movingAnchor: 'end', sourceAnchor: 'start' } },
    });
    expect(glued.snappedX).toBe(true);
    expect(glued.delta.x).toBe(9);
    expect(glued.drivingMatches.x?.candidateId).toBe('held');
  });

  it('releases to free movement instead of jumping to another anchor pair', () => {
    // Regression: once the held pair left the exit radius, the old fallback
    // re-matched ANY anchor pair on the same neighbour within that radius and
    // lurched the object ~25px onto it. The stick must simply let go.
    const root = createFrame({
      id: 'root',
      size: { width: 800, height: 400 },
      clipsContent: false,
      children: ['moving', 'target'],
    });
    const moving = createRect({
      id: 'moving',
      parent: 'root',
      position: { x: 100, y: 300 },
      size: { width: 50, height: 50 },
    });
    const target = createRect({
      id: 'target',
      parent: 'root',
      position: { x: 300, y: 0 },
      size: { width: 100, height: 100 },
    });
    const nodes = { root, moving, target } as NodeMap;
    // moving's right edge is held on target's left edge (x = 300). A raw
    // delta of 163 puts that edge 13px past it (> 12px exit); the centre is
    // 12px from target's left edge, which the old fallback grabbed.
    const result = snapMove(nodes, ['moving'], { x: 163, y: 0 }, {
      zoom: 1,
      candidateIds: ['target'],
      lockedAxis: 'x',
      stickyMatches: { x: { candidateId: 'target', movingAnchor: 'end', sourceAnchor: 'start' } },
    });
    expect(result.snappedX).toBe(false);
    expect(result.delta.x).toBe(163);
    expect(result.guides).toEqual([]);
  });

  it('snaps a box dragged between two neighbours to the equal-gap slot and shows both gaps', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 600, height: 240 },
      clipsContent: false,
      children: ['moving', 'left', 'right'],
    });
    const moving = createRect({
      id: 'moving',
      parent: 'root',
      position: { x: 170, y: 20 },
      size: { width: 50, height: 20 },
    });
    const left = createRect({
      id: 'left',
      parent: 'root',
      position: { x: 0, y: 0 },
      size: { width: 100, height: 80 },
    });
    const rightNode = createRect({
      id: 'right',
      parent: 'root',
      position: { x: 300, y: 0 },
      size: { width: 100, height: 80 },
    });
    const nodes = { root, moving, left, right: rightNode } as NodeMap;
    // Equal gaps put moving.x at 175. 3px short of it, inside the 6px radius.
    const result = snapMove(nodes, ['moving'], { x: 2, y: 0 }, {
      zoom: 1,
      candidateIds: ['left', 'right'],
      lockedAxis: 'x',
    });
    expect(result.snappedX).toBe(true);
    expect(result.delta.x).toBe(5);
    const spacing = result.guides.filter((guide) => guide.kind === 'spacing');
    expect(spacing).toHaveLength(2);
    expect(spacing.map((guide) => guide.label)).toEqual(['75.0', '75.0']);
    // 8px short of the slot: outside the radius, free and silent.
    const free = snapMove(nodes, ['moving'], { x: -3, y: 0 }, {
      zoom: 1,
      candidateIds: ['left', 'right'],
      lockedAxis: 'x',
    });
    expect(free.snappedX).toBe(false);
    expect(free.delta.x).toBe(-3);
    expect(free.guides).toEqual([]);
  });

  it('reports the driving match per snapped axis for the next event', () => {
    const nodes = scene();
    const result = snapMove(nodes, ['moving'], { x: 62, y: 0 }, {
      zoom: 1,
      candidateIds: ['target'],
      lockedAxis: null,
    });
    // Only X snaps: moving's right edge (140+62=202) sits 2px from target's
    // left edge, while no y anchor pair is anywhere near.
    expect(result.snappedX).toBe(true);
    expect(result.snappedY).toBe(false);
    expect(result.delta.x).toBe(60);
    expect(result.drivingMatches.x).toEqual({
      candidateId: 'target',
      movingAnchor: 'end',
      sourceAnchor: 'start',
    });
    expect(result.drivingMatches.y).toBeUndefined();
  });

  it('snaps a node-edit point to sibling edges on both world axes', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 800, height: 500 },
      clipsContent: false,
      children: ['target'],
    });
    const target = createRect({
      id: 'target',
      parent: 'root',
      position: { x: 200, y: 160 },
      size: { width: 50, height: 50 },
    });
    const result = snapLineEndpointDrag(
      { root, target } as NodeMap,
      { x: 196, y: 158 },
      {
        zoom: 1,
        candidateIds: ['target'],
        excludeIds: ['moving-path'],
      },
    );
    expect(result.delta).toEqual({ x: 4, y: 2 });
    expect(result.snappedX).toBe(true);
    expect(result.snappedY).toBe(true);
    expect(result.guides.map((guide) => [guide.axis, guide.position, guide.sourceId])).toEqual([
      ['x', 200, 'target'],
      ['y', 160, 'target'],
    ]);
  });

  it('snaps a node-edit point to an anchor on a sibling vector path', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 800, height: 500 },
      clipsContent: false,
      children: ['target-path'],
    });
    const targetPath = createPath({
      id: 'target-path',
      parent: 'root',
      position: { x: 200, y: 160 },
      points: [{ x: 0, y: 0 }, { x: 100, y: 100 }],
      size: { width: 100, height: 100 },
    });
    const result = snapLineEndpointDrag(
      { root, 'target-path': targetPath } as NodeMap,
      { x: 297, y: 257 },
      {
        zoom: 1,
        candidateIds: ['target-path'],
        excludeIds: ['moving-path'],
      },
    );
    expect(result.delta).toEqual({ x: 3, y: 3 });
    expect(result.guides.map((guide) => [guide.axis, guide.position, guide.sourceId])).toEqual([
      ['x', 300, 'target-path'],
      ['y', 260, 'target-path'],
    ]);
  });

  it('snaps a node-edit point to another anchor inside its own vector path', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 800, height: 500 },
      clipsContent: false,
      children: ['self-path'],
    });
    const selfPath = createPath({
      id: 'self-path',
      parent: 'root',
      position: { x: 200, y: 160 },
      size: { width: 200, height: 100 },
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 100 },
        { x: 200, y: 0 },
      ],
      closed: false,
    });
    const result = snapLineEndpointDrag(
      { root, 'self-path': selfPath } as NodeMap,
      { x: 297, y: 257 },
      {
        zoom: 1,
        candidateIds: ['self-path'],
        excludeIds: ['self-path'],
        selfPathId: 'self-path',
        selfPathPointIndex: 2,
      },
    );
    expect(result.delta).toEqual({ x: 3, y: 3 });
    expect(result.guides.map((guide) => [guide.axis, guide.position, guide.sourceId])).toEqual([
      ['x', 300, 'self-path'],
      ['y', 260, 'self-path'],
    ]);
  });

  it('aligns two text nodes like any other box (text has no special casing)', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 800, height: 500 },
      clipsContent: false,
      children: ['text-a', 'text-b'],
    });
    const textA = createText({
      id: 'text-a',
      parent: 'root',
      position: { x: 100, y: 100 },
      size: { width: 160, height: 24 },
      text: 'A',
    });
    const textB = createText({
      id: 'text-b',
      parent: 'root',
      position: { x: 400, y: 103 },
      size: { width: 160, height: 24 },
      text: 'B',
    });
    const nodes = { root, 'text-a': textA, 'text-b': textB } as unknown as NodeMap;
    const result = snapMove(nodes, ['text-a'], { x: 0, y: 2.5 }, {
      zoom: 1,
      candidateIds: ['text-b'],
      lockedAxis: null,
    });
    expect(result.snappedY).toBe(true);
    expect(result.delta.y).toBeCloseTo(3, 6);
    expect(result.guides).toEqual([
      expect.objectContaining({ axis: 'y', sourceId: 'text-b', preview: false }),
    ]);
  });
});

describe('guide merging (dense artboards)', () => {
  it('paints ONE line for many layers sharing a coordinate, spanning all of them', () => {
    // Regression: one guide was painted per neighbouring layer, so five
    // objects sharing an edge stacked five lines on the same coordinate.
    const ids = ['moving', 'n1', 'n2', 'n3', 'n4', 'n5'];
    const root = createFrame({
      id: 'root',
      size: { width: 800, height: 900 },
      clipsContent: false,
      children: ids,
    });
    const moving = createRect({
      id: 'moving',
      parent: 'root',
      position: { x: 100, y: 100 },
      size: { width: 40, height: 40 },
    });
    const neighbours = ['n1', 'n2', 'n3', 'n4', 'n5'].map((id, index) =>
      createRect({
        id,
        parent: 'root',
        position: { x: 300, y: 200 + index * 100 },
        size: { width: 50, height: 50 },
      }),
    );
    const nodes = Object.fromEntries(
      [root, moving, ...neighbours].map((node) => [node.id, node]),
    ) as NodeMap;
    // moving's right edge (140 + 160) lands exactly on x = 300.
    const result = snapMove(nodes, ['moving'], { x: 160, y: 0 }, {
      zoom: 1,
      candidateIds: ids.slice(1),
      lockedAxis: 'x',
    });
    const lines = result.guides.filter((guide) => guide.axis === 'x');
    expect(lines).toHaveLength(1);
    expect(lines[0]?.position).toBe(300);
    expect(lines[0]?.sourceIds).toHaveLength(5);
    // Span covers the moving box (y 100) down to the last neighbour (y 650).
    expect(lines[0]?.spanStart).toBe(100 - 16);
    expect(lines[0]?.spanEnd).toBe(650 + 16);
    // Both ends of every aligned edge carry a marker (moving + 5 neighbours).
    expect(lines[0]?.markers).toHaveLength(12);
  });

  it('keeps guides on different coordinates separate', () => {
    const nodes = scene();
    const result = snapMove(nodes, ['moving'], { x: 60, y: 60 }, {
      zoom: 1,
      candidateIds: ['target'],
      lockedAxis: null,
    });
    const positions = result.guides.map((guide) => `${guide.axis}:${guide.position}`);
    expect(new Set(positions).size).toBe(positions.length);
  });
});

describe('cross-axis proximity, spacing hysteresis, pen extraPoints, and Alt measurement', () => {
  it('prefers the physically closer neighbour on the cross-axis when snap distances tie', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 1000, height: 1000 },
      clipsContent: false,
      children: ['moving', 'far', 'near'],
    });
    const moving = createRect({
      id: 'moving',
      parent: 'root',
      position: { x: 100, y: 100 },
      size: { width: 40, height: 40 },
    });
    // Both 'far' and 'near' have left edge at x = 200, but 'far' is first in
    // document order and 700px away on Y while 'near' is right next to 'moving' on Y.
    const far = createRect({
      id: 'far',
      parent: 'root',
      position: { x: 200, y: 800 },
      size: { width: 40, height: 40 },
    });
    const near = createRect({
      id: 'near',
      parent: 'root',
      position: { x: 200, y: 100 },
      size: { width: 40, height: 40 },
    });
    const nodes = { root, moving, far, near } as NodeMap;
    const result = snapMove(nodes, ['moving'], { x: 58, y: 0 }, {
      zoom: 1,
      candidateIds: ['far', 'near'],
      lockedAxis: 'x',
    });
    expect(result.snappedX).toBe(true);
    expect(result.drivingMatches.x?.candidateId).toBe('near');
  });

  it('keeps an equal-gap spacing snap glued within the hysteresis exit radius', () => {
    const root = createFrame({
      id: 'root',
      size: { width: 600, height: 240 },
      clipsContent: false,
      children: ['moving', 'left', 'right'],
    });
    const moving = createRect({
      id: 'moving',
      parent: 'root',
      position: { x: 170, y: 20 },
      size: { width: 50, height: 20 },
    });
    const left = createRect({
      id: 'left',
      parent: 'root',
      position: { x: 0, y: 0 },
      size: { width: 100, height: 80 },
    });
    const rightNode = createRect({
      id: 'right',
      parent: 'root',
      position: { x: 300, y: 0 },
      size: { width: 100, height: 80 },
    });
    const nodes = { root, moving, left, right: rightNode } as NodeMap;
    // Step 1: enter the equal-gap slot at x = 175 (delta = 3 -> 3px away, inside 6px).
    const first = snapMove(nodes, ['moving'], { x: 3, y: 0 }, {
      zoom: 1,
      candidateIds: ['left', 'right'],
      lockedAxis: 'x',
    });
    expect(first.snappedX).toBe(true);
    expect(first.delta.x).toBe(5);
    expect(first.drivingMatches.x?.spacingRightId).toBe('right');

    // Step 2: drift 9px off the slot (delta = 14 -> proposed x = 184, 9px from 175).
    // Without stickyMatches it would release; with stickyMatches it stays glued at delta.x = 5.
    const held = snapMove(nodes, ['moving'], { x: 14, y: 0 }, {
      zoom: 1,
      candidateIds: ['left', 'right'],
      lockedAxis: 'x',
      stickyMatches: first.drivingMatches,
    });
    expect(held.snappedX).toBe(true);
    expect(held.delta.x).toBe(5);
  });

  it('snaps a Pen draft cursor to earlier draft vertices via extraPoints', () => {
    const nodes = scene();
    const result = snapLineEndpointDrag(nodes, { x: 403, y: 218 }, {
      zoom: 1,
      candidateIds: [],
      excludeIds: [],
      extraPoints: [{ point: { x: 400, y: 220 } }],
    });
    expect(result.snappedX).toBe(true);
    expect(result.snappedY).toBe(true);
    expect(result.delta).toEqual({ x: -3, y: 2 });
  });

  it('builds Figma-style Alt distance guides to a sibling and to an enclosing container', () => {
    const siblingGuides = measureDistanceGuides(
      { x: 100, y: 100, width: 50, height: 50 },
      { x: 200, y: 100, width: 50, height: 50 },
      'peer',
    );
    expect(siblingGuides).toHaveLength(1);
    expect(siblingGuides[0]?.kind).toBe('spacing');
    expect(siblingGuides[0]?.label).toBe('50.0');
    expect(siblingGuides[0]?.spacing).toMatchObject({ axis: 'x', start: 150, end: 200, cross: 125 });

    const containerGuides = measureDistanceGuides(
      { x: 100, y: 80, width: 50, height: 40 },
      { x: 0, y: 0, width: 300, height: 200 },
      'artboard',
      { isContainer: true },
    );
    expect(containerGuides.map((g) => [g.axis, g.label])).toEqual([
      ['x', '100.0'],
      ['x', '150.0'],
      ['y', '80.0'],
      ['y', '80.0'],
    ]);
  });
});

describe('v53.3 direct-parent smart guides (Figma frame behaviour)', () => {
  // artboard(100,100 600x400) > container(world 150,160 400x300) > child
  // (world 180,200 120x80). The container is the direct parent: it must guide
  // like a Figma frame — centre-to-centre and flush edges — even though it is
  // an ancestor that fully contains the child and is 3.3x its size.
  function containerScene(): NodeMap {
    const root = createFrame({
      id: 'root',
      size: { width: 900, height: 700 },
      clipsContent: false,
      children: ['artboard'],
    });
    const artboard = createFrame({
      id: 'artboard',
      parent: 'root',
      position: { x: 100, y: 100 },
      size: { width: 600, height: 400 },
      clipsContent: false,
      children: ['container', 'art-sib'],
    });
    const container = createFrame({
      id: 'container',
      parent: 'artboard',
      position: { x: 50, y: 60 },
      size: { width: 400, height: 300 },
      clipsContent: false,
      children: ['child', 'sibling'],
    });
    const child = createRect({
      id: 'child',
      parent: 'container',
      position: { x: 30, y: 40 },
      size: { width: 120, height: 80 },
    });
    const sibling = createRect({
      id: 'sibling',
      parent: 'container',
      position: { x: 240, y: 200 },
      size: { width: 60, height: 60 },
    });
    const artSib = createRect({
      id: 'art-sib',
      parent: 'artboard',
      position: { x: 40, y: 340 },
      size: { width: 80, height: 40 },
    });
    return { root, artboard, container, child, sibling, 'art-sib': artSib } as NodeMap;
  }

  const moveOptions = (nodes: NodeMap) => {
    const bounds = snapMovingBounds(nodes, ['child']);
    return {
      zoom: 1,
      candidateIds: ['artboard', 'container', 'sibling', 'art-sib'],
      artboardIds: ['artboard'],
      movingBounds: bounds,
      lockedAxis: null,
    };
  };

  it('snaps the child centre to the parent container centre on both axes', () => {
    const nodes = containerScene();
    // Child world centre (240,240); container world centre (350,310).
    // Propose (107,68): centre lands at (347,308) — inside the 6px field.
    const result = snapMove(nodes, ['child'], { x: 107, y: 68 }, moveOptions(nodes));
    expect(result.snappedX).toBe(true);
    expect(result.snappedY).toBe(true);
    expect(result.delta.x).toBe(110);
    expect(result.delta.y).toBe(70);
    expect(result.guides).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          axis: 'x',
          sourceId: 'container',
          sourceAnchor: 'center',
          movingAnchor: 'center',
        }),
        expect.objectContaining({
          axis: 'y',
          sourceId: 'container',
          sourceAnchor: 'center',
          movingAnchor: 'center',
        }),
      ]),
    );
  });

  it('snaps the child flush to the parent edge (start-to-start)', () => {
    const nodes = containerScene();
    // Child world start x 180; container world start x 150. Propose dx=-28.
    const result = snapMove(nodes, ['child'], { x: -28, y: 0 }, moveOptions(nodes));
    expect(result.snappedX).toBe(true);
    expect(result.delta.x).toBe(-30);
    expect(result.guides).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          axis: 'x',
          sourceId: 'container',
          sourceAnchor: 'start',
          movingAnchor: 'start',
        }),
      ]),
    );
  });

  it('never snaps cross-anchor pairs (child end to parent start)', () => {
    const nodes = containerScene();
    // Child world end 300; container start 150. Propose dx=-147: the child END
    // sits 3px from the parent START — a frame-like pair that must NOT guide.
    const result = snapMove(nodes, ['child'], { x: -147, y: 0 }, moveOptions(nodes));
    expect(result.snappedX).toBe(false);
    expect(result.snappedY).toBe(false);
    expect(result.delta).toEqual({ x: -147, y: 0 });
    expect(result.guides.filter((guide) => guide.sourceId === 'container')).toHaveLength(0);
  });

  it('still excludes grandparents — only the direct parent guides', () => {
    const base = containerScene();
    const container = base.container;
    if (container === undefined) throw new Error('container missing');
    const nodes = {
      ...base,
      container: { ...container, children: [...container.children, 'nested'] },
      nested: createFrame({
        id: 'nested',
        parent: 'container',
        position: { x: 60, y: 80 },
        size: { width: 200, height: 160 },
        clipsContent: false,
        children: ['inner'],
      }),
      inner: createRect({
        id: 'inner',
        parent: 'nested',
        position: { x: 40, y: 50 },
        size: { width: 60, height: 40 },
      }),
    } as NodeMap;
    // Inner world (250,290) 60x40, centre (280,310); nested world centre
    // (310,320). Propose (28,8): centre lands (308,318).
    const result = snapMove(
      nodes,
      ['inner'],
      { x: 28, y: 8 },
      {
        zoom: 1,
        candidateIds: ['artboard', 'container', 'nested', 'sibling', 'art-sib'],
        artboardIds: ['artboard'],
        movingBounds: snapMovingBounds(nodes, ['inner']),
        lockedAxis: null,
      },
    );
    expect(result.snappedX).toBe(true);
    expect(result.snappedY).toBe(true);
    expect(result.delta).toEqual({ x: 30, y: 10 });
    expect(result.guides).toEqual(
      expect.arrayContaining([expect.objectContaining({ sourceId: 'nested' })]),
    );
    expect(result.guides.filter((guide) => guide.sourceId === 'container')).toHaveLength(0);
  });

  it('keeps sibling equal-gap spacing free of parent-container pairs', () => {
    const base = containerScene();
    const container = base.container;
    if (container === undefined) throw new Error('container missing');
    const nodes = {
      ...base,
      container: {
        ...container,
        children: [...container.children, 'gapL', 'gapM', 'gapR'],
      },
      gapL: createRect({
        id: 'gapL',
        parent: 'container',
        position: { x: 30, y: 200 },
        size: { width: 40, height: 40 },
      }),
      gapM: createRect({
        id: 'gapM',
        parent: 'container',
        position: { x: 80, y: 210 },
        size: { width: 20, height: 20 },
      }),
      gapR: createRect({
        id: 'gapR',
        parent: 'container',
        position: { x: 110, y: 200 },
        size: { width: 40, height: 40 },
      }),
    } as NodeMap;
    // World: gapL ends 220, gapR starts 260, gapM (230..250) between them.
    // Drag 3px right -> gaps 13/7; the equal-gap slot (10/10) pulls it back.
    const result = snapMove(
      nodes,
      ['gapM'],
      { x: 3, y: 0 },
      {
        zoom: 1,
        candidateIds: ['artboard', 'container', 'gapL', 'gapR', 'sibling', 'art-sib'],
        artboardIds: ['artboard'],
        movingBounds: snapMovingBounds(nodes, ['gapM']),
        lockedAxis: null,
      },
    );
    expect(result.snappedX).toBe(true);
    expect(result.delta.x).toBe(0);
    expect(result.drivingMatches.x?.spacingRightId).toBe('gapR');
    expect(result.guides.filter((guide) => guide.sourceId === 'container')).toHaveLength(0);
  });

  it('a precomputed gesture context stays bit-identical with parent guides live', () => {
    const nodes = containerScene();
    const options = moveOptions(nodes);
    const context = buildMoveSnapContext(
      nodes,
      ['child'],
      options.artboardIds,
      options.movingBounds,
      options.candidateIds,
    );
    for (const delta of [
      { x: 107, y: 68 },
      { x: -28, y: 0 },
      { x: -147, y: 0 },
      { x: 0, y: 0 },
      { x: 240, y: 180 },
    ]) {
      const direct = snapMove(nodes, ['child'], delta, options);
      const cached = snapMove(nodes, ['child'], delta, { ...options, context });
      expect(cached).toEqual(direct);
    }
  });
});

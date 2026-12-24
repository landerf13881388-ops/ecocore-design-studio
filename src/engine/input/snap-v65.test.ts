import { describe, expect, it } from 'vitest';
import {
  buildCreateSnapContext,
  buildMoveSnapContext,
  buildResizeSnapContext,
  createDocument,
  createFrame,
  createRect,
  DocumentStore,
  planSpacing,
  snapCreateRect,
  snapMove,
  snapMovingBounds,
  snapResize,
  type Rect,
  type ResizeOrigin,
} from '..';

describe('v65.0 Smart Guides tuning', () => {
  it('preempts a sticky guide cleanly when dragging away directly onto a closer fresh guide', () => {
    const store = new DocumentStore({ document: createDocument() });
    const board = store.add(
      createFrame({ position: { x: 0, y: 0 }, size: { width: 1200, height: 800 }, isArtboard: true }),
      store.rootId,
    );
    const mover = store.add(
      createRect({ position: { x: 100, y: 100 }, size: { width: 60, height: 60 } }),
      board.id,
    );
    const guideA = store.add(
      createRect({ position: { x: 200, y: 200 }, size: { width: 60, height: 60 } }),
      board.id,
    );
    const guideB = store.add(
      createRect({ position: { x: 206, y: 300 }, size: { width: 60, height: 60 } }),
      board.id,
    );

    const viewport: Rect = { x: 0, y: 0, width: 1200, height: 800 };
    const ctx = buildMoveSnapContext(
      store.nodes,
      [mover.id],
      [board.id],
      snapMovingBounds(store.nodes, [mover.id]),
    );

    // Step 1: snap cleanly onto guideA (left edge x=200 -> delta x=100)
    const first = snapMove(store.nodes, [mover.id], { x: 100, y: 0 }, {
      zoom: 1,
      lockedAxis: null,
      artboardIds: [board.id],
      context: ctx,
      viewport,
    });
    expect(first.snappedX).toBe(true);
    expect(first.delta.x).toBe(100);
    expect(first.drivingMatches.x?.candidateId).toBe(guideA.id);

    // Step 2: drag right to delta x=105.5 (5.5px past guideA -> past 0.85*6=5.1px,
    // and only 0.5px away from guideB at x=206). Preemption must switch cleanly to guideB!
    const second = snapMove(store.nodes, [mover.id], { x: 105.5, y: 0 }, {
      zoom: 1,
      lockedAxis: null,
      artboardIds: [board.id],
      context: ctx,
      viewport,
      stickyMatches: first.drivingMatches,
    });
    expect(second.snappedX).toBe(true);
    expect(second.delta.x).toBe(106);
    expect(second.drivingMatches.x?.candidateId).toBe(guideB.id);
  });

  it('releases cleanly on sparse viewport drags at 1.35x exit radius instead of feeling glued', () => {
    const store = new DocumentStore({ document: createDocument() });
    const board = store.add(
      createFrame({ position: { x: 0, y: 0 }, size: { width: 1200, height: 800 }, isArtboard: true }),
      store.rootId,
    );
    const mover = store.add(
      createRect({ position: { x: 100, y: 100 }, size: { width: 60, height: 60 } }),
      board.id,
    );
    store.add(
      createRect({ position: { x: 200, y: 200 }, size: { width: 60, height: 60 } }),
      board.id,
    );

    const viewport: Rect = { x: 0, y: 0, width: 1200, height: 800 };
    const ctx = buildMoveSnapContext(
      store.nodes,
      [mover.id],
      [board.id],
      snapMovingBounds(store.nodes, [mover.id]),
    );

    const snapped = snapMove(store.nodes, [mover.id], { x: 100, y: 0 }, {
      zoom: 1,
      lockedAxis: null,
      artboardIds: [board.id],
      context: ctx,
      viewport,
    });
    expect(snapped.snappedX).toBe(true);

    // Moving 8.5px away (> 6 * 1.35 = 8.1px) must break free immediately!
    const released = snapMove(store.nodes, [mover.id], { x: 108.5, y: 0 }, {
      zoom: 1,
      lockedAxis: null,
      artboardIds: [board.id],
      context: ctx,
      viewport,
      stickyMatches: snapped.drivingMatches,
    });
    expect(released.snappedX).toBe(false);
    expect(released.delta.x).toBe(108.5);
  });

  it('prefers direct siblings over unrelated nested layers in equal-gap spacing ties', () => {
    // Moving sits symmetrically between a non-sibling pair on the left (gap 80)
    // and a direct sibling pair on the right (gap 80); sibling priority must win.
    const moving: Rect = { x: 240, y: 100, width: 40, height: 40 };
    const plan = planSpacing(
      moving,
      'x',
      [
        { id: 'non-sib-a', bounds: { x: 0, y: 100, width: 40, height: 40 }, isSibling: false },
        { id: 'non-sib-b', bounds: { x: 120, y: 100, width: 40, height: 40 }, isSibling: false },
        { id: 'sib-a', bounds: { x: 360, y: 100, width: 40, height: 40 }, isSibling: true },
        { id: 'sib-b', bounds: { x: 480, y: 100, width: 40, height: 40 }, isSibling: true },
      ],
      6,
    );
    expect(plan).not.toBeNull();
    expect(plan?.left).toBe('sib-a');
    expect(plan?.right).toBe('sib-b');
  });

  it('pins the creation start corner while snapping only the dragging corner edge in snapCreateRect', () => {
    const store = new DocumentStore({ document: createDocument() });
    const board = store.add(
      createFrame({ position: { x: 0, y: 0 }, size: { width: 1200, height: 800 }, isArtboard: true }),
      store.rootId,
    );
    const neighbor = store.add(
      createRect({ position: { x: 200, y: 400 }, size: { width: 200, height: 100 } }),
      board.id,
    );

    const ctx = buildCreateSnapContext(store.nodes, board.id, [board.id]);
    // User starts dragging at (100, 100) and pulls to (398, 250).
    // Neighbor right edge is at x=400 (2px from cursor right edge 398).
    // Start corner x=100 MUST stay pinned at 100 while right edge snaps to 400 (width = 300)!
    const snapped = snapCreateRect(
      store.nodes,
      { x: 100, y: 100 },
      { x: 398, y: 250 },
      { x: 100, y: 100, width: 298, height: 150 },
      { square: false, centered: false },
      {
        parentId: board.id,
        zoom: 1,
        artboardIds: [board.id],
        context: ctx,
        viewport: { x: 0, y: 0, width: 1200, height: 800 },
      },
    );
    expect(snapped.snappedX).toBe(true);
    expect(snapped.rect.x).toBe(100);
    expect(snapped.rect.width).toBe(300);
    expect(snapped.drivingMatches.x?.candidateId).toBe(neighbor.id);
  });

  it('preempts sticky resize edge when dragging onto a strictly closer edge target', () => {
    const store = new DocumentStore({ document: createDocument() });
    const board = store.add(
      createFrame({ position: { x: 0, y: 0 }, size: { width: 1200, height: 800 }, isArtboard: true }),
      store.rootId,
    );
    const box = store.add(
      createRect({ position: { x: 100, y: 100 }, size: { width: 100, height: 60 } }),
      board.id,
    );
    const refA = store.add(
      createRect({ position: { x: 300, y: 200 }, size: { width: 50, height: 60 } }),
      board.id,
    );
    const refB = store.add(
      createRect({ position: { x: 306, y: 300 }, size: { width: 50, height: 60 } }),
      board.id,
    );

    const origin: ResizeOrigin = {
      position: { x: 100, y: 100 },
      size: { width: 100, height: 60 },
      rotation: 0,
    };
    const viewport: Rect = { x: 0, y: 0, width: 1200, height: 800 };
    const ctx = buildResizeSnapContext(
      store.nodes,
      [box.id],
      [board.id],
      snapMovingBounds(store.nodes, [box.id]),
    );

    // Snap right edge to refA.x = 300 (width = 200)
    const first = snapResize(
      store.nodes,
      box.id,
      origin,
      'e',
      { position: { x: 100, y: 100 }, size: { width: 200, height: 60 } },
      { zoom: 1, artboardIds: [board.id], preserveAspect: false, fromCenter: false, context: ctx, viewport },
    );
    expect(first.snappedWidth).toBe(true);
    expect(first.result.size.width).toBe(200);
    expect(first.drivingMatches?.width?.candidateId).toBe(refA.id);

    // Drag right edge to 305.5 (5.5px past refA, 0.5px from refB at 306) -> switches cleanly to refB!
    const second = snapResize(
      store.nodes,
      box.id,
      origin,
      'e',
      { position: { x: 100, y: 100 }, size: { width: 205.5, height: 60 } },
      {
        zoom: 1,
        artboardIds: [board.id],
        preserveAspect: false,
        fromCenter: false,
        context: ctx,
        viewport,
        ...(first.drivingMatches === undefined ? {} : { stickyMatches: first.drivingMatches }),
      },
    );
    expect(second.snappedWidth).toBe(true);
    expect(second.result.size.width).toBe(206);
    expect(second.drivingMatches?.width?.candidateId).toBe(refB.id);
  });
});

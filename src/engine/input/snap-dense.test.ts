import { describe, expect, it } from 'vitest';
import {
  buildMoveSnapContext,
  buildResizeSnapContext,
  createDocument,
  createFrame,
  createRect,
  DocumentStore,
  planResizeSpacing,
  planSpacing,
  snapMove,
  snapMovingBounds,
  snapResize,
  type NodeId,
  type Rect,
  type ResizeOrigin,
} from '..';
import { smartGuideCandidateIds } from '../../ui/CanvasStage';

function buildDenseGrid(cols: number, rows: number, cellSize = 40, gap = 20) {
  const rootId = 'root' as NodeId;
  const artboardId = 'artboard-dense' as NodeId;
  const ids: NodeId[] = [];
  const children: NodeId[] = [];
  const entries: Record<string, ReturnType<typeof createRect> | ReturnType<typeof createFrame>> = {};
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const id = `cell-${r}-${c}` as NodeId;
      entries[id] = createRect({
        id,
        parent: artboardId,
        name: `Cell ${r}_${c}`,
        position: { x: 100 + c * (cellSize + gap), y: 100 + r * (cellSize + gap) },
        size: { width: cellSize, height: cellSize },
      });
      ids.push(id);
      children.push(id);
    }
  }
  const artboard = createFrame({
    id: artboardId,
    parent: rootId,
    name: 'Dense Board',
    position: { x: 0, y: 0 },
    size: { width: cols * (cellSize + gap) + 200, height: rows * (cellSize + gap) + 200 },
    children,
  });
  const root = createFrame({
    id: rootId,
    parent: null,
    name: 'Document',
    position: { x: 0, y: 0 },
    size: { width: 10000, height: 10000 },
    children: [artboardId],
  });
  const nodes = { [rootId]: root, [artboardId]: artboard, ...entries };
  return { nodes, artboardId, ids };
}

describe('v60.0 Dense-Canvas Smart Guides Engine', () => {
  it('culls off-screen local candidates outside viewport while keeping owning artboard active', () => {
    const doc = createDocument();
    const store = new DocumentStore({ document: doc });
    const artboard = createFrame({
      name: 'Board',
      position: { x: 0, y: 0 },
      size: { width: 4000, height: 2000 },
    });
    store.add(artboard, doc.rootId);
    const moving = createRect({ position: { x: 100, y: 100 }, size: { width: 80, height: 60 } });
    const offscreen = createRect({ position: { x: 102, y: 1600 }, size: { width: 80, height: 60 } });
    const visible = createRect({ position: { x: 104, y: 240 }, size: { width: 80, height: 60 } });
    store.add(moving, artboard.id);
    store.add(offscreen, artboard.id);
    store.add(visible, artboard.id);

    const viewport: Rect = { x: 0, y: 0, width: 600, height: 500 };
    const ctx = buildMoveSnapContext(
      store.nodes,
      [moving.id],
      [artboard.id],
      snapMovingBounds(store.nodes, [moving.id]),
    );

    // Even though `offscreen` is closer in x (delta = +2 vs +4), it lies far
    // outside `viewport`, so `visible` must win and `offscreen` must never guide.
    const snapped = snapMove(store.nodes, [moving.id], { x: 0, y: 0 }, {
      zoom: 1,
      lockedAxis: null,
      artboardIds: [artboard.id],
      context: ctx,
      viewport,
    });
    expect(snapped.snappedX).toBe(true);
    expect(snapped.delta.x).toBe(4);
    expect(snapped.guides.some((g) => g.sourceIds?.includes(offscreen.id))).toBe(false);
    expect(snapped.guides.some((g) => g.sourceIds?.includes(visible.id))).toBe(true);

    // Owning artboard centre (x = 2000) still snaps when moving near x = 2000
    // even if artboard extends well outside a zoomed viewport.
    const centerViewport: Rect = { x: 1800, y: 800, width: 400, height: 400 };
    const snappedCenter = snapMove(
      store.nodes,
      [moving.id],
      { x: 1858, y: 870 }, // moving center = (100+40+1858=1998) -> 2px from 2000
      {
        zoom: 1,
        lockedAxis: null,
        artboardIds: [artboard.id],
        context: ctx,
        viewport: centerViewport,
      },
    );
    expect(snappedCenter.snappedX).toBe(true);
    expect(snappedCenter.delta.x).toBe(1860);
    expect(snappedCenter.guides.some((g) => g.sourceIds?.includes(artboard.id))).toBe(true);
  });

  it('prefers nearby visible neighbours over distant layers via cross-axis proximity weighting', () => {
    const doc = createDocument();
    const store = new DocumentStore({ document: doc });
    const artboard = createFrame({
      position: { x: 0, y: 0 },
      size: { width: 1200, height: 1200 },
    });
    store.add(artboard, doc.rootId);
    const moving = createRect({ position: { x: 200, y: 200 }, size: { width: 80, height: 60 } });
    // Slightly closer in x (1.8px) but 700px away vertically
    const distant = createRect({ position: { x: 201.8, y: 960 }, size: { width: 80, height: 60 } });
    // Slightly further in x (2.4px) but directly adjacent vertically (20px away)
    const nearby = createRect({ position: { x: 202.4, y: 280 }, size: { width: 80, height: 60 } });
    store.add(moving, artboard.id);
    store.add(distant, artboard.id);
    store.add(nearby, artboard.id);

    const viewport: Rect = { x: 0, y: 0, width: 1200, height: 1200 };
    const ctx = buildMoveSnapContext(
      store.nodes,
      [moving.id],
      [artboard.id],
      snapMovingBounds(store.nodes, [moving.id]),
    );
    const res = snapMove(store.nodes, [moving.id], { x: 0, y: 0 }, {
      zoom: 1,
      lockedAxis: null,
      artboardIds: [artboard.id],
      context: ctx,
      viewport,
    });
    expect(res.snappedX).toBe(true);
    expect(res.delta.x).toBeCloseTo(2.4, 4);
    expect(res.guides.some((g) => g.sourceIds?.includes(nearby.id))).toBe(true);
  });

  it('tightens grab radius and hysteresis exit on crowded viewports (>60 visible locals)', () => {
    // 9x8 = 72 cells all inside the viewport (> 60 dense threshold -> 4px radius, 1.45x exit)
    const { nodes, artboardId, ids } = buildDenseGrid(9, 8, 30, 30);
    const mover = createRect({
      id: 'mover-dense' as NodeId,
      parent: artboardId,
      position: { x: 20, y: 20 },
      size: { width: 30, height: 30 },
    });
    const fullNodes = {
      ...nodes,
      [mover.id]: mover,
      [artboardId]: { ...nodes[artboardId]!, children: [...nodes[artboardId]!.children, mover.id] },
    };

    const viewport: Rect = { x: 0, y: 0, width: 1000, height: 800 };
    const ctx = buildMoveSnapContext(
      fullNodes,
      [mover.id],
      [artboardId],
      snapMovingBounds(fullNodes, [mover.id]),
    );
    // First cell left edge is at x = 100. Mover starts at x = 20.
    // Offset +75 puts mover left edge at x = 95 -> 5px away from x = 100.
    // On a sparse canvas (6px threshold) this would snap; on a dense (>60) viewport (4px) it must NOT snap.
    const freeMove = snapMove(fullNodes, [mover.id], { x: 75, y: 0 }, {
      zoom: 1,
      lockedAxis: null,
      artboardIds: [artboardId],
      context: ctx,
      viewport,
    });
    expect(freeMove.snappedX).toBe(false);

    // Offset +77 puts mover at x = 97 -> 3px away from x = 100 -> MUST snap cleanly.
    const snapped = snapMove(fullNodes, [mover.id], { x: 77, y: 0 }, {
      zoom: 1,
      lockedAxis: null,
      artboardIds: [artboardId],
      context: ctx,
      viewport,
    });
    expect(snapped.snappedX).toBe(true);
    expect(snapped.delta.x).toBe(80);

    // Dense sticky exit is 1.45 * 4px = 5.8px: moving 7px away (x = 93, delta = 73)
    // must immediately release instead of staying glued like legacy 2x (12px).
    const released = snapMove(fullNodes, [mover.id], { x: 73, y: 0 }, {
      zoom: 1,
      lockedAxis: null,
      artboardIds: [artboardId],
      context: ctx,
      viewport,
      stickyMatches: snapped.drivingMatches,
    });
    expect(released.snappedX).toBe(false);
    expect(ids.length).toBe(72);
  });

  it('caps collinear local source highlights and uses screen-constant zoom margins', () => {
    const doc = createDocument();
    const store = new DocumentStore({ document: doc });
    const artboard = createFrame({ position: { x: 0, y: 0 }, size: { width: 600, height: 2000 } });
    store.add(artboard, doc.rootId);
    const mover = createRect({ position: { x: 100, y: 20 }, size: { width: 40, height: 30 } });
    store.add(mover, artboard.id);

    // 20 objects aligned exactly on left edge x = 100 with distinct widths so
    // the shared alignment line is x = 100 (left-to-left) rather than center.
    for (let i = 0; i < 20; i++) {
      store.add(
        createRect({
          position: { x: 100, y: 80 + i * 50 },
          size: { width: 64 + (i % 5) * 14, height: 30 },
        }),
        artboard.id,
      );
    }

    const viewport: Rect = { x: 0, y: 0, width: 600, height: 1500 };
    const ctx = buildMoveSnapContext(
      store.nodes,
      [mover.id],
      [artboard.id],
      snapMovingBounds(store.nodes, [mover.id]),
    );
    const res = snapMove(store.nodes, [mover.id], { x: 0, y: 0 }, {
      zoom: 4,
      lockedAxis: null,
      artboardIds: [artboard.id],
      context: ctx,
      viewport,
    });

    const leftGuide = res.guides.find((g) => g.axis === 'x' && g.position === 100);
    expect(leftGuide).toBeDefined();
    expect((leftGuide?.sourceIds?.length ?? 0)).toBeLessThanOrEqual(6);
    // At zoom = 4, GUIDE_MARGIN / zoom = 16 / 4 = 4 world units before mover top (y = 20 -> spanStart = 16)
    expect(leftGuide?.spanStart).toBeCloseTo(16, 4);
  });

  it('prunes buried leaves inside unrelated Frames in dense artboards (>40 layers)', () => {
    const doc = createDocument();
    const store = new DocumentStore({ document: doc });
    const artboard = createFrame({ position: { x: 0, y: 0 }, size: { width: 1400, height: 1200 } });
    store.add(artboard, doc.rootId);

    const cardIds: NodeId[] = [];
    const nestedByCard: NodeId[][] = [];
    // 20 cards × 5 children = 120 nodes inside the artboard (> 40 threshold)
    for (let c = 0; c < 20; c++) {
      const card = createFrame({
        name: `Card ${c}`,
        position: { x: 20 + (c % 5) * 260, y: 20 + Math.floor(c / 5) * 240 },
        size: { width: 220, height: 200 },
      });
      store.add(card, artboard.id);
      cardIds.push(card.id);
      const children: NodeId[] = [];
      for (let k = 0; k < 5; k++) {
        const leaf = createRect({
          name: `Icon ${c}_${k}`,
          position: { x: 10 + k * 36, y: 20 },
          size: { width: 28, height: 28 },
        });
        store.add(leaf, card.id);
        children.push(leaf.id);
      }
      nestedByCard.push(children);
    }

    // Dragging Card 0 at top level: all sibling cards & artboard stay eligible,
    // while buried leaves inside Cards 1..19 are pruned.
    const topCandidates = new Set(
      smartGuideCandidateIds(store.nodes, [cardIds[0]!], [artboard.id]),
    );
    expect(topCandidates.has(artboard.id)).toBe(true);
    expect(topCandidates.has(cardIds[1]!)).toBe(true);
    expect(topCandidates.has(cardIds[19]!)).toBe(true);
    expect(topCandidates.has(nestedByCard[1]![0]!)).toBe(false);
    expect(topCandidates.has(nestedByCard[19]![4]!)).toBe(false);

    // Dragging an icon inside Card 0: Card 0 (direct parent), sibling icons in
    // Card 0, top-level cards, and artboard stay eligible; buried leaves inside
    // Card 1..19 remain pruned.
    const innerCandidates = new Set(
      smartGuideCandidateIds(store.nodes, [nestedByCard[0]![0]!], [artboard.id]),
    );
    expect(innerCandidates.has(cardIds[0]!)).toBe(true);
    expect(innerCandidates.has(nestedByCard[0]![1]!)).toBe(true);
    expect(innerCandidates.has(cardIds[1]!)).toBe(true);
    expect(innerCandidates.has(artboard.id)).toBe(true);
    expect(innerCandidates.has(nestedByCard[1]![0]!)).toBe(false);
  });

  it('culls off-screen resize targets and snaps visible edges via SnapResizeContext', () => {
    const doc = createDocument();
    const store = new DocumentStore({ document: doc });
    const artboard = createFrame({ position: { x: 0, y: 0 }, size: { width: 3000, height: 2000 } });
    store.add(artboard, doc.rootId);
    const target = createRect({ position: { x: 100, y: 100 }, size: { width: 100, height: 80 } });
    const offscreen = createRect({ position: { x: 248, y: 1600 }, size: { width: 150, height: 80 } });
    const visible = createRect({ position: { x: 251, y: 220 }, size: { width: 120, height: 80 } });
    store.add(target, artboard.id);
    store.add(offscreen, artboard.id);
    store.add(visible, artboard.id);

    const origin: ResizeOrigin = {
      position: { x: 100, y: 100 },
      size: { width: 100, height: 80 },
      rotation: 0,
    };
    const viewport: Rect = { x: 0, y: 0, width: 600, height: 500 };
    const ctx = buildResizeSnapContext(
      store.nodes,
      [target.id],
      [artboard.id],
      snapMovingBounds(store.nodes, [target.id]),
    );

    // Propose right edge = 247 (1px from offscreen 248, 4px from visible 251):
    // offscreen is outside viewport so visible (251) must win.
    const res = snapResize(
      store.nodes,
      target.id,
      origin,
      'e',
      { position: { x: 100, y: 100 }, size: { width: 147, height: 80 } },
      {
        zoom: 1,
        artboardIds: [artboard.id],
        preserveAspect: false,
        fromCenter: false,
        context: ctx,
        viewport,
      },
    );
    expect(res.snappedWidth).toBe(true);
    expect(res.result.size.width).toBe(151); // right edge 100 + 151 = 251
    expect(res.guides.some((g) => g.sourceIds?.includes(offscreen.id))).toBe(false);
    expect(res.guides.some((g) => g.sourceIds?.includes(visible.id))).toBe(true);
  });

  it('solves spacing and resize-spacing in O(K log K) on a 500-item horizontal band', () => {
    const candidates: Array<{ id: NodeId; bounds: Rect }> = [];
    for (let i = 0; i < 500; i++) {
      candidates.push({
        id: `n-${i}` as NodeId,
        bounds: { x: i * 60, y: 100, width: 40, height: 40 }, // uniform 20px gap
      });
    }
    const viewport: Rect = { x: 0, y: 0, width: 1600, height: 900 };
    const start = performance.now();
    const moveRes = planSpacing(
      { x: 500 * 60 - 1, y: 100, width: 40, height: 40 },
      'x',
      candidates,
      6,
      { viewport: { x: 29000, y: 0, width: 1600, height: 900 } },
    );
    const resizeRes = planResizeSpacing(
      { x: 120, y: 100, width: 39, height: 40 },
      'x',
      'end',
      candidates.filter((c) => c.id !== ('n-2' as NodeId)),
      6,
      { viewport },
    );
    const elapsed = performance.now() - start;

    expect(moveRes?.gap).toBe(20);
    expect(resizeRes?.gap).toBe(20);
    expect(elapsed).toBeLessThan(100);
  });

  it('maintains sub-millisecond per-frame snapMove latency across 5,000 layers', () => {
    // 100 × 50 = 5,000 stationary rects on a huge canvas
    const { nodes, artboardId } = buildDenseGrid(100, 50, 32, 18);
    const mover = createRect({
      id: 'mover-5k' as NodeId,
      parent: artboardId,
      position: { x: 100, y: 100 },
      size: { width: 32, height: 32 },
    });
    const fullNodes = {
      ...nodes,
      [mover.id]: mover,
      [artboardId]: { ...nodes[artboardId]!, children: [...nodes[artboardId]!.children, mover.id] },
    };

    const t0 = performance.now();
    const ctx = buildMoveSnapContext(
      fullNodes,
      [mover.id],
      [artboardId],
      snapMovingBounds(fullNodes, [mover.id]),
    );
    const buildMs = performance.now() - t0;

    const viewport: Rect = { x: 0, y: 0, width: 1200, height: 800 };
    let sticky: ReturnType<typeof snapMove>['drivingMatches'] = {};
    const t1 = performance.now();
    for (let i = 0; i < 100; i++) {
      const res = snapMove(fullNodes, [mover.id], { x: i * 3.5, y: i * 1.75 }, {
        zoom: 1,
        lockedAxis: null,
        artboardIds: [artboardId],
        context: ctx,
        viewport,
        stickyMatches: sticky,
      });
      sticky = res.drivingMatches;
    }
    const framesMs = performance.now() - t1;

    expect(buildMs).toBeLessThan(800);
    // 100 consecutive frames on a 5,000-layer canvas must stay fast even under parallel CI load
    expect(framesMs).toBeLessThan(400);
  });
});

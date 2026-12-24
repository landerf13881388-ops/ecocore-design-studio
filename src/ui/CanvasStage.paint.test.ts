import { describe, expect, it } from 'vitest';
import { createFrame, createGroup, createRect, DocumentStore, intersects } from '../engine';
import {
  dragBackdropHasOrderOverlap,
  dragBackdropStaticOccluders,
  ignoreAutoLayoutModifier,
  queueCoalescedPaint,
} from './CanvasStage';

describe('queueCoalescedPaint', () => {
  it('coalesces 100 gesture updates into one paint in the next frame', () => {
    const pending = { current: null as number | null };
    const callbacks = new Map<number, () => void>();
    const cancelled = new Set<number>();
    let nextHandle = 0;
    let paints = 0;

    const schedule = (callback: () => void): number => {
      const handle = nextHandle;
      nextHandle += 1;
      callbacks.set(handle, callback);
      return handle;
    };
    const cancel = (handle: number): void => {
      cancelled.add(handle);
    };

    for (let move = 0; move < 100; move += 1) {
      queueCoalescedPaint(pending, schedule, cancel, () => {
        paints += 1;
      });
    }

    expect(pending.current).toBe(99);
    expect(cancelled.size).toBe(99);
    expect(paints).toBe(0);

    for (const [handle, callback] of callbacks) {
      if (!cancelled.has(handle)) callback();
    }

    expect(paints).toBe(1);
    expect(pending.current).toBeNull();
  });

  it('does not let an old effect cleanup cancel a newer frame', () => {
    const pending = { current: null as number | null };
    const callbacks = new Map<number, () => void>();
    const cancelled: number[] = [];
    let nextHandle = 0;
    let paints = 0;

    const schedule = (callback: () => void): number => {
      const handle = nextHandle;
      nextHandle += 1;
      callbacks.set(handle, callback);
      return handle;
    };
    const cancel = (handle: number): void => {
      cancelled.push(handle);
    };

    const oldCleanup = queueCoalescedPaint(pending, schedule, cancel, () => {
      paints += 1;
    });
    queueCoalescedPaint(pending, schedule, cancel, () => {
      paints += 1;
    });
    oldCleanup();

    callbacks.get(1)?.();
    expect(paints).toBe(1);
    expect(cancelled).toEqual([0]);
    expect(pending.current).toBeNull();
  });
});

describe('Auto Layout drop modifier', () => {
  it('uses Ctrl/Cmd+Shift for Ignore Auto Layout without stealing Alt duplicate', () => {
    expect(ignoreAutoLayoutModifier({ altKey: false, shiftKey: true, ctrlKey: true, metaKey: false })).toBe(true);
    expect(ignoreAutoLayoutModifier({ altKey: false, shiftKey: true, ctrlKey: false, metaKey: true })).toBe(true);
    expect(ignoreAutoLayoutModifier({ altKey: false, shiftKey: false, ctrlKey: true, metaKey: false })).toBe(false);
    expect(ignoreAutoLayoutModifier({ altKey: false, shiftKey: true, ctrlKey: false, metaKey: false })).toBe(false);
    expect(ignoreAutoLayoutModifier({ altKey: true, shiftKey: true, ctrlKey: true, metaKey: false })).toBe(false);
  });
});

describe('dragBackdropStaticOccluders', () => {
  it('keeps higher direct siblings in the fallback set and leaves topmost safe', () => {
    const store = new DocumentStore();
    const board = store.add(
      createFrame({ id: 'board', isArtboard: true, size: { width: 600, height: 300 } }),
      store.rootId,
    );
    const bottom = store.add(
      createRect({ id: 'bottom', position: { x: 0, y: 0 }, size: { width: 100, height: 100 } }),
      board.id,
    );
    const middle = store.add(
      createRect({ id: 'middle', position: { x: 140, y: 0 }, size: { width: 100, height: 100 } }),
      board.id,
    );
    const top = store.add(
      createRect({ id: 'top', position: { x: 280, y: 0 }, size: { width: 100, height: 100 } }),
      board.id,
    );

    const bottomOccluders = dragBackdropStaticOccluders(store.nodes, [bottom.id]);
    expect(bottomOccluders).toHaveLength(2);
    const movedIntoMiddle = { x: 140, y: 0, width: 100, height: 100 };
    expect(dragBackdropHasOrderOverlap(bottomOccluders, movedIntoMiddle)).toBe(true);
    expect(dragBackdropHasOrderOverlap(bottomOccluders, { x: 500, y: 0, width: 100, height: 100 })).toBe(
      false,
    );

    const middleOccluders = dragBackdropStaticOccluders(store.nodes, [middle.id]);
    expect(middleOccluders).toHaveLength(1);
    expect(
      intersects(middleOccluders[0]!, { x: 280, y: 0, width: 100, height: 100 }),
    ).toBe(true);
    const topOccluders = dragBackdropStaticOccluders(store.nodes, [top.id]);
    expect(topOccluders).toEqual([]);
    expect(dragBackdropHasOrderOverlap(topOccluders, movedIntoMiddle)).toBe(false);
  });

  it('walks ancestor levels and excludes jointly moving siblings', () => {
    const store = new DocumentStore();
    const board = store.add(
      createFrame({ id: 'board', isArtboard: true, size: { width: 600, height: 300 } }),
      store.rootId,
    );
    const group = store.add(createGroup({ id: 'group', position: { x: 0, y: 0 } }), board.id);
    const child = store.add(
      createRect({ id: 'child', position: { x: 0, y: 0 }, size: { width: 100, height: 100 } }),
      group.id,
    );
    const upper = store.add(
      createRect({ id: 'upper', position: { x: 100, y: 0 }, size: { width: 100, height: 100 } }),
      board.id,
    );
    const otherMoving = store.add(
      createRect({ id: 'other-moving', position: { x: 220, y: 0 }, size: { width: 100, height: 100 } }),
      board.id,
    );

    const nestedOccluders = dragBackdropStaticOccluders(store.nodes, [child.id]);
    expect(nestedOccluders).toHaveLength(2);
    expect(
      intersects(nestedOccluders[0]!, { x: 100, y: 0, width: 100, height: 100 }),
    ).toBe(true);

    expect(dragBackdropStaticOccluders(store.nodes, [upper.id, otherMoving.id])).toEqual([]);
  });
});

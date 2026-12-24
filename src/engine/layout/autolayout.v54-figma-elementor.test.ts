import { describe, expect, it } from 'vitest';
import {
  computeAutoLayoutDropIndex,
  computeAutoLayoutDropIndicator,
  createDocument,
  createFrame,
  createRect,
  DocumentStore,
  effectiveAlignContent,
  effectiveLayoutGrow,
  loadDocument,
  saveDocument,
} from '../index';
import type { FrameNode } from '../index';

describe('Auto Layout v54.1 Figma + Elementor engine', () => {
  it('honors primaryAxisAlignItems for clamped Fill children with leftover free space (W3C Flexbox §9.5)', () => {
    const doc = createDocument('Clamped Fill Justification');
    const store = new DocumentStore({ document: doc });
    const row = createFrame({
      name: 'Row',
      position: { x: 0, y: 0 },
      size: { width: 400, height: 100 },
      layoutMode: 'horizontal',
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'fixed',
      primaryAxisAlignItems: 'center',
      counterAxisAlignItems: 'start',
      itemSpacing: 10,
      padding: [0, 0, 0, 0],
    });
    const a = createRect({
      name: 'A',
      size: { width: 50, height: 40 },
      layoutSizingHorizontal: 'fill',
      maxWidth: 100,
    });
    const b = createRect({
      name: 'B',
      size: { width: 50, height: 40 },
      layoutSizingHorizontal: 'fill',
      maxWidth: 100,
    });
    store.add(row, store.rootId);
    store.add(a, row.id);
    store.add(b, row.id);

    expect(Math.round(store.require(a.id).size.width)).toBe(100);
    expect(Math.round(store.require(b.id).size.width)).toBe(100);
    expect(Math.round(store.require(a.id).position.x)).toBe(95);
    expect(Math.round(store.require(b.id).position.x)).toBe(205);

    store.update(row.id, { primaryAxisAlignItems: 'end' }, 'Align end');
    expect(Math.round(store.require(a.id).position.x)).toBe(190);
    expect(Math.round(store.require(b.id).position.x)).toBe(300);

    store.update(row.id, { primaryAxisAlignItems: 'space-between' }, 'Space between');
    expect(Math.round(store.require(a.id).position.x)).toBe(0);
    expect(Math.round(store.require(b.id).position.x)).toBe(300);

    store.update(row.id, { primaryAxisAlignItems: 'space-evenly' }, 'Space evenly');
    expect(Math.abs(store.require(a.id).position.x - 200 / 3)).toBeLessThan(0.5);
    expect(Math.abs(store.require(b.id).position.x - (100 + 400 / 3))).toBeLessThan(0.5);
  });

  it('distributes weighted layoutGrow (1:2:1) and redistributes remaining space on clamp (W3C §9.7)', () => {
    const doc = createDocument('Weighted Flex Grow');
    const store = new DocumentStore({ document: doc });
    const row = createFrame({
      name: 'Row',
      size: { width: 420, height: 80 },
      layoutMode: 'horizontal',
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'fixed',
      itemSpacing: 10,
      padding: [0, 0, 0, 0],
    });
    const a = createRect({ name: 'A', size: { width: 50, height: 40 }, layoutSizingHorizontal: 'fill', layoutGrow: 1 });
    const b = createRect({ name: 'B', size: { width: 50, height: 40 }, layoutSizingHorizontal: 'fill', layoutGrow: 2 });
    const c = createRect({ name: 'C', size: { width: 50, height: 40 }, layoutSizingHorizontal: 'fill', layoutGrow: 1 });
    store.add(row, store.rootId);
    store.add(a, row.id);
    store.add(b, row.id);
    store.add(c, row.id);

    expect(effectiveLayoutGrow(store.require(b.id))).toBe(2);
    expect(Math.round(store.require(a.id).size.width)).toBe(100);
    expect(Math.round(store.require(b.id).size.width)).toBe(200);
    expect(Math.round(store.require(c.id).size.width)).toBe(100);

    store.update(b.id, { maxWidth: 120 }, 'Clamp B maxWidth');
    expect(Math.round(store.require(b.id).size.width)).toBe(120);
    expect(Math.round(store.require(a.id).size.width)).toBe(140);
    expect(Math.round(store.require(c.id).size.width)).toBe(140);
  });

  it('honors counterAxisAlignContent independently of counterAxisAlignItems in multi-line Wrap', () => {
    const doc = createDocument('Wrap Align Content');
    const store = new DocumentStore({ document: doc });
    const wrap = createFrame({
      name: 'Wrap',
      size: { width: 220, height: 300 },
      layoutMode: 'wrap',
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'fixed',
      itemSpacing: 10,
      counterAxisSpacing: 10,
      counterAxisAlignItems: 'start',
      counterAxisAlignContent: 'space-between',
      padding: [0, 0, 0, 0],
    });
    const items = [0, 1, 2, 3].map((i) =>
      createRect({ name: `Item ${i}`, size: { width: 100, height: 40 } }),
    );
    store.add(wrap, store.rootId);
    for (const item of items) store.add(item, wrap.id);

    expect(effectiveAlignContent(store.require(wrap.id) as FrameNode)).toBe('space-between');
    expect(Math.round(store.require(items[0]!.id).position.y)).toBe(0);
    expect(Math.round(store.require(items[2]!.id).position.y)).toBe(260);

    store.update(wrap.id, { counterAxisAlignContent: 'center' }, 'Center lines');
    expect(Math.round(store.require(items[0]!.id).position.y)).toBe(105);
    expect(Math.round(store.require(items[2]!.id).position.y)).toBe(155);

    store.update(wrap.id, { counterAxisAlignContent: 'end' }, 'End lines');
    expect(Math.round(store.require(items[0]!.id).position.y)).toBe(210);
    expect(Math.round(store.require(items[2]!.id).position.y)).toBe(260);

    store.update(wrap.id, { counterAxisAlignContent: 'space-evenly' }, 'Evenly lines');
    expect(Math.abs(store.require(items[0]!.id).position.y - 220 / 3)).toBeLessThan(0.5);
    expect(Math.abs(store.require(items[2]!.id).position.y - (40 + 440 / 3))).toBeLessThan(0.5);
  });

  it('reverses visual order in Row, Column, Wrap, and drop targeting with layoutReverse', () => {
    const doc = createDocument('Reverse Order');
    const store = new DocumentStore({ document: doc });
    const row = createFrame({
      name: 'Reversed Row',
      position: { x: 0, y: 0 },
      size: { width: 320, height: 80 },
      layoutMode: 'horizontal',
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'fixed',
      layoutReverse: true,
      itemSpacing: 10,
      padding: [10, 10, 10, 10],
    });
    const a = createRect({ name: 'First', size: { width: 60, height: 40 } });
    const b = createRect({ name: 'Second', size: { width: 80, height: 40 } });
    const c = createRect({ name: 'Third', size: { width: 100, height: 40 } });
    store.add(row, store.rootId);
    store.add(a, row.id);
    store.add(b, row.id);
    store.add(c, row.id);

    expect(Math.round(store.require(c.id).position.x)).toBe(10);
    expect(Math.round(store.require(b.id).position.x)).toBe(120);
    expect(Math.round(store.require(a.id).position.x)).toBe(210);

    const leftDrop = computeAutoLayoutDropIndex(store.nodes, row.id, { x: 5, y: 30 }, []);
    const rightDrop = computeAutoLayoutDropIndex(store.nodes, row.id, { x: 290, y: 30 }, []);
    expect(leftDrop).toBe(3);
    expect(rightDrop).toBe(0);

    const leftInd = computeAutoLayoutDropIndicator(store.nodes, row.id, { x: 5, y: 30 }, []);
    const rightInd = computeAutoLayoutDropIndicator(store.nodes, row.id, { x: 290, y: 30 }, []);
    expect(leftInd).not.toBeNull();
    expect(rightInd).not.toBeNull();
    expect(leftInd!.insertIndex).toBe(3);
    expect(rightInd!.insertIndex).toBe(0);
    expect(leftInd!.start.x).toBeLessThan(rightInd!.start.x);

    store.update(row.id, { layoutMode: 'vertical', size: { width: 140, height: 300 } }, 'To reversed column');
    expect(store.require(c.id).position.y).toBeLessThan(store.require(b.id).position.y);
    expect(store.require(b.id).position.y).toBeLessThan(store.require(a.id).position.y);
  });

  it('round-trips layoutGrow, counterAxisAlignContent, and layoutReverse cleanly through persistence', () => {
    const doc = createDocument('Persistence Roundtrip');
    const store = new DocumentStore({ document: doc });
    const wrap = createFrame({
      name: 'Container',
      size: { width: 320, height: 240 },
      layoutMode: 'wrap',
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'fixed',
      counterAxisAlignContent: 'space-around',
      layoutReverse: true,
    });
    const child = createRect({
      name: 'GrowChild',
      size: { width: 80, height: 40 },
      layoutSizingHorizontal: 'fill',
      layoutGrow: 2.5,
    });
    store.add(wrap, store.rootId);
    store.add(child, wrap.id);

    const json = saveDocument(store.document);
    const loaded = loadDocument(json);
    const loadedWrap = loaded.nodes[wrap.id] as FrameNode;
    const loadedChild = loaded.nodes[child.id]!;
    expect(loadedWrap.counterAxisAlignContent).toBe('space-around');
    expect(loadedWrap.layoutReverse).toBe(true);
    expect(loadedChild.layoutGrow).toBe(2.5);
  });
});

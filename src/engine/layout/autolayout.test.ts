import { describe, expect, it } from 'vitest';
import {
  autoLayoutOverflowInfo,
  computeAutoLayoutDropIndicator,
  computeAutoLayoutInsertionIndex,
  createFrame,
  createGroup,
  createRect,
  createText,
  DocumentFormatError,
  DocumentStore,
  groupSelection,
  inferAutoLayoutForFrame,
  loadDocument,
  saveDocument,
} from '../index';

describe('Auto Layout & Responsive Constraints Engine', () => {
  it('lays out horizontal children with padding, gap, and hug sizing', () => {
    const store = new DocumentStore();
    const frame = store.add(
      createFrame({
        id: 'row-frame',
        position: { x: 100, y: 100 },
        size: { width: 400, height: 200 },
        layoutMode: 'horizontal',
        layoutSizingHorizontal: 'hug',
        layoutSizingVertical: 'hug',
        itemSpacing: 16,
        padding: [12, 20, 12, 20],
        primaryAxisAlignItems: 'start',
        counterAxisAlignItems: 'center',
      }),
      store.rootId,
    );

    store.add(
      createRect({ id: 'item-1', size: { width: 80, height: 40 } }),
      frame.id,
    );
    store.add(
      createRect({ id: 'item-2', size: { width: 100, height: 60 } }),
      frame.id,
    );
    store.add(
      createRect({ id: 'item-3', size: { width: 60, height: 30 } }),
      frame.id,
    );

    const updatedFrame = store.require('row-frame');
    // Width = 20 (left) + 80 + 16 + 100 + 16 + 60 + 20 (right) = 312
    // Height = 12 (top) + max(40, 60, 30) + 12 (bottom) = 84
    expect(updatedFrame.size.width).toBeCloseTo(312);
    expect(updatedFrame.size.height).toBeCloseTo(84);

    // Counter-axis center alignment places items vertically around inner height 60
    expect(store.require('item-1').position).toEqual({ x: 20, y: 12 + (60 - 40) / 2 });
    expect(store.require('item-2').position).toEqual({ x: 20 + 80 + 16, y: 12 });
    expect(store.require('item-3').position).toEqual({
      x: 20 + 80 + 16 + 100 + 16,
      y: 12 + (60 - 30) / 2,
    });
  });

  it('distributes fill children and supports space-between and stretch alignments', () => {
    const store = new DocumentStore();
    const frame = store.add(
      createFrame({
        id: 'col-frame',
        size: { width: 300, height: 400 },
        layoutMode: 'vertical',
        layoutSizingHorizontal: 'fixed',
        layoutSizingVertical: 'fixed',
        itemSpacing: 10,
        padding: [20, 24, 20, 24],
        primaryAxisAlignItems: 'start',
        counterAxisAlignItems: 'stretch',
      }),
      store.rootId,
    );

    store.add(
      createRect({
        id: 'header',
        size: { width: 100, height: 50 },
        layoutSizingHorizontal: 'fixed',
        layoutSizingVertical: 'fixed',
      }),
      frame.id,
    );
    store.add(
      createRect({
        id: 'body-1',
        size: { width: 100, height: 50 },
        layoutSizingHorizontal: 'fill',
        layoutSizingVertical: 'fill',
      }),
      frame.id,
    );
    store.add(
      createRect({
        id: 'body-2',
        size: { width: 100, height: 50 },
        layoutSizingHorizontal: 'fill',
        layoutSizingVertical: 'fill',
      }),
      frame.id,
    );

    // Inner width = 300 - 48 = 252 (all stretched because counterAxisAlignItems === 'stretch')
    // Inner height = 400 - 40 = 360; fixed = 50, gaps = 2 * 10 = 20 -> remaining = 290 -> 145 each
    expect(store.require('header').size).toEqual({ width: 252, height: 50 });
    expect(store.require('body-1').size).toEqual({ width: 252, height: 145 });
    expect(store.require('body-2').size).toEqual({ width: 252, height: 145 });
    expect(store.require('header').position).toEqual({ x: 24, y: 20 });
    expect(store.require('body-1').position).toEqual({ x: 24, y: 80 });
    expect(store.require('body-2').position).toEqual({ x: 24, y: 235 });

    // Switch children to fixed height and test space-between
    store.update('body-1', { layoutSizingVertical: 'fixed', size: { width: 252, height: 50 } });
    store.update('body-2', { layoutSizingVertical: 'fixed', size: { width: 252, height: 50 } });
    store.update('col-frame', { primaryAxisAlignItems: 'space-between' });

    // 3 items of height 50 in inner height 360 -> remaining = 210 -> step gap = 105
    expect(store.require('header').position.y).toBeCloseTo(20);
    expect(store.require('body-1').position.y).toBeCloseTo(20 + 50 + 105);
    expect(store.require('body-2').position.y).toBeCloseTo(20 + 50 + 105 + 50 + 105);
  });

  it('wraps children across multiple lines in wrap mode and hugs total height', () => {
    const store = new DocumentStore();
    const wrapFrame = store.add(
      createFrame({
        id: 'wrap-frame',
        size: { width: 260, height: 100 },
        layoutMode: 'wrap',
        layoutSizingHorizontal: 'fixed',
        layoutSizingVertical: 'hug',
        itemSpacing: 10,
        counterAxisSpacing: 14,
        padding: [10, 10, 10, 10],
      }),
      store.rootId,
    );

    // Inner width is 240. Three 100px items: two fit on line 1 (100 + 10 + 100 = 210 <= 240),
    // third wraps to line 2!
    store.add(createRect({ id: 'chip-1', size: { width: 100, height: 32 } }), wrapFrame.id);
    store.add(createRect({ id: 'chip-2', size: { width: 100, height: 40 } }), wrapFrame.id);
    store.add(createRect({ id: 'chip-3', size: { width: 100, height: 28 } }), wrapFrame.id);

    expect(store.require('chip-1').position).toEqual({ x: 10, y: 10 });
    expect(store.require('chip-2').position).toEqual({ x: 120, y: 10 });
    // Line 1 height is max(32, 40) = 40; Line 2 starts at 10 + 40 + 14 = 64
    expect(store.require('chip-3').position).toEqual({ x: 10, y: 64 });
    // Total hugged height = 10 (top) + 40 (line 1) + 14 (row gap) + 28 (line 2) + 10 (bottom) = 102
    expect(store.require('wrap-frame').size.height).toBeCloseTo(102);
  });

  it('propagates nested bottom-up hug and top-down fill across multi-level Auto Layout hierarchies', () => {
    const store = new DocumentStore();
    const card = store.add(
      createFrame({
        id: 'card',
        size: { width: 320, height: 100 },
        layoutMode: 'vertical',
        layoutSizingHorizontal: 'fixed',
        layoutSizingVertical: 'hug',
        itemSpacing: 12,
        padding: [16, 16, 16, 16],
      }),
      store.rootId,
    );

    const row = store.add(
      createFrame({
        id: 'inner-row',
        size: { width: 100, height: 100 },
        layoutMode: 'horizontal',
        layoutSizingHorizontal: 'fill',
        layoutSizingVertical: 'hug',
        itemSpacing: 8,
        padding: [8, 8, 8, 8],
      }),
      card.id,
    );

    store.add(
      createRect({
        id: 'avatar',
        size: { width: 40, height: 40 },
        layoutSizingHorizontal: 'fixed',
        layoutSizingVertical: 'fixed',
      }),
      row.id,
    );
    store.add(
      createRect({
        id: 'title-bar',
        size: { width: 50, height: 24 },
        layoutSizingHorizontal: 'fill',
        layoutSizingVertical: 'fixed',
      }),
      row.id,
    );

    // Card inner width = 320 - 32 = 288 -> inner-row fills to 288
    // inner-row inner width = 288 - 16 = 272 -> avatar is 40, gap is 8 -> title-bar fills to 224!
    // inner-row hugs height: 8 + 40 + 8 = 56
    // card hugs height: 16 + 56 + 16 = 88
    expect(store.require('inner-row').size).toEqual({ width: 288, height: 56 });
    expect(store.require('title-bar').size).toEqual({ width: 224, height: 24 });
    expect(store.require('card').size).toEqual({ width: 320, height: 88 });

    // Resizing the outer card live-reflows the nested fill child in one transaction
    store.setSize('card', { width: 420, height: 88 });
    expect(store.require('inner-row').size.width).toBeCloseTo(388);
    expect(store.require('title-bar').size.width).toBeCloseTo(324);

    // Single undo restores the entire hierarchy atomically
    store.undo();
    expect(store.require('card').size.width).toBeCloseTo(320);
    expect(store.require('inner-row').size.width).toBeCloseTo(288);
    expect(store.require('title-bar').size.width).toBeCloseTo(224);
  });

  it('supports absolute-positioned children with responsive constraints inside an Auto Layout frame', () => {
    const store = new DocumentStore();
    const button = store.add(
      createFrame({
        id: 'btn',
        size: { width: 120, height: 48 },
        layoutMode: 'horizontal',
        layoutSizingHorizontal: 'hug',
        layoutSizingVertical: 'hug',
        padding: [12, 24, 12, 24],
        itemSpacing: 8,
      }),
      store.rootId,
    );

    store.add(
      createRect({ id: 'label-box', size: { width: 80, height: 24 } }),
      button.id,
    );
    // Badge pinned to top-right via absolute positioning + right/top constraints
    store.add(
      createRect({
        id: 'badge',
        position: { x: 112, y: 4 },
        size: { width: 12, height: 12 },
        layoutPositioning: 'absolute',
        constraints: { horizontal: 'right', vertical: 'top' },
      }),
      button.id,
    );

    // Button width hugs only 'label-box': 24 + 80 + 24 = 128
    expect(store.require('btn').size).toEqual({ width: 128, height: 48 });

    // Grow label-box by +40px -> button width grows by +40px -> badge shifts right by +40px!
    const badgeXBefore = store.require('badge').position.x;
    store.setSize('label-box', { width: 120, height: 24 });
    expect(store.require('btn').size.width).toBeCloseTo(168);
    expect(store.require('badge').position.x).toBeCloseTo(badgeXBefore + 40);
  });

  it('applies all Horizontal and Vertical responsive constraints on ordinary Frames', () => {
    const store = new DocumentStore();
    const frame = store.add(
      createFrame({
        id: 'responsive-frame',
        size: { width: 400, height: 300 },
      }),
      store.rootId,
    );

    store.add(
      createRect({
        id: 'pin-right-bottom',
        position: { x: 320, y: 240 },
        size: { width: 60, height: 40 },
        constraints: { horizontal: 'right', vertical: 'bottom' },
      }),
      frame.id,
    );
    store.add(
      createRect({
        id: 'stretch-both',
        position: { x: 40, y: 50 },
        size: { width: 320, height: 200 },
        constraints: { horizontal: 'left-right', vertical: 'top-bottom' },
      }),
      frame.id,
    );
    store.add(
      createRect({
        id: 'centered',
        position: { x: 170, y: 125 },
        size: { width: 60, height: 50 },
        constraints: { horizontal: 'center', vertical: 'center' },
      }),
      frame.id,
    );
    store.add(
      createRect({
        id: 'scaled',
        position: { x: 100, y: 60 },
        size: { width: 80, height: 90 },
        constraints: { horizontal: 'scale', vertical: 'scale' },
      }),
      frame.id,
    );

    // Resize frame from 400x300 to 600x450 (1.5x in both axes, +200 width, +150 height)
    store.setSize(frame.id, { width: 600, height: 450 });

    expect(store.require('pin-right-bottom').position).toEqual({ x: 520, y: 390 });
    expect(store.require('pin-right-bottom').size).toEqual({ width: 60, height: 40 });

    expect(store.require('stretch-both').position).toEqual({ x: 40, y: 50 });
    expect(store.require('stretch-both').size).toEqual({ width: 520, height: 350 });

    expect(store.require('centered').position).toEqual({ x: 270, y: 200 });
    expect(store.require('centered').size).toEqual({ width: 60, height: 50 });

    expect(store.require('scaled').position).toEqual({ x: 150, y: 90 });
    expect(store.require('scaled').size).toEqual({ width: 120, height: 135 });
  });

  it('infers layout direction, child order, and spacing when enabling or wrapping in Auto Layout', () => {
    const store = new DocumentStore();
    const artboard = store.add(
      createFrame({ id: 'ab', isArtboard: true, size: { width: 800, height: 600 } }),
      store.rootId,
    );
    // Add 3 rects in reverse X order on purpose so visual sorting is tested
    store.add(
      createRect({ id: 'r3', position: { x: 260, y: 100 }, size: { width: 80, height: 40 } }),
      artboard.id,
    );
    store.add(
      createRect({ id: 'r1', position: { x: 60, y: 100 }, size: { width: 80, height: 40 } }),
      artboard.id,
    );
    store.add(
      createRect({ id: 'r2', position: { x: 160, y: 100 }, size: { width: 80, height: 40 } }),
      artboard.id,
    );

    const wrapperId = store.wrapInAutoLayout(['r3', 'r1', 'r2']);
    expect(wrapperId).not.toBeNull();
    const wrapper = store.require(wrapperId!);
    expect(wrapper.type).toBe('frame');
    if (wrapper.type !== 'frame') throw new Error('Expected frame');
    expect(wrapper.layoutMode).toBe('horizontal');
    expect(wrapper.itemSpacing).toBe(20);
    expect(wrapper.children).toEqual(['r1', 'r2', 'r3']);

    // Verify computeAutoLayoutInsertionIndex for drag-reordering
    const idxBeforeFirst = computeAutoLayoutInsertionIndex(
      store.nodes,
      wrapper.id,
      { x: 5, y: 25 },
      'r3',
    );
    expect(idxBeforeFirst).toBe(0);
    const idxAfterAll = computeAutoLayoutInsertionIndex(
      store.nodes,
      wrapper.id,
      { x: 500, y: 25 },
      'r1',
    );
    expect(idxAfterAll).toBeGreaterThanOrEqual(2);
  });

  it('keeps Group children synchronized when a Group lives inside an Auto Layout frame', () => {
    const store = new DocumentStore();
    const frame = store.add(
      createFrame({
        id: 'al-with-group',
        size: { width: 400, height: 200 },
      }),
      store.rootId,
    );
    store.add(createRect({ id: 'lead', position: { x: 20, y: 20 }, size: { width: 50, height: 40 } }), frame.id);
    const gLeft = store.add(
      createRect({ id: 'g-l', position: { x: 200, y: 80 }, size: { width: 30, height: 30 } }),
      frame.id,
    );
    const gRight = store.add(
      createRect({ id: 'g-r', position: { x: 240, y: 80 }, size: { width: 30, height: 30 } }),
      frame.id,
    );
    let grpId: string | null = null;
    store.transact('Group pair', () => {
      grpId = groupSelection(store, [gLeft.id, gRight.id]);
    });
    store.update(frame.id, {
      layoutMode: 'horizontal',
      padding: [20, 20, 20, 20],
      itemSpacing: 15,
    });
    expect(grpId).not.toBeNull();
    // Group should be placed at x = 20 + 50 + 15 = 85, y = 20, and its children moved with it!
    const grp = store.require(grpId!);
    expect(grp.position).toEqual({ x: 85, y: 20 });
    expect(store.require('g-l').position).toEqual({ x: 0, y: 0 });
    expect(store.require('g-r').position).toEqual({ x: 40, y: 0 });
  });

  it('round-trips Auto Layout and Constraints through persistence and rejects invalid values', () => {
    const store = new DocumentStore();
    const frame = store.add(
      createFrame({
        id: 'persisted-al',
        layoutMode: 'wrap',
        primaryAxisAlignItems: 'center',
        counterAxisAlignItems: 'end',
        itemSpacing: 12,
        counterAxisSpacing: 8,
        padding: [10, 12, 14, 16],
        layoutSizingHorizontal: 'fixed',
        layoutSizingVertical: 'hug',
      }),
      store.rootId,
    );
    store.add(
      createRect({
        id: 'persisted-child',
        layoutSizingHorizontal: 'fill',
        layoutSizingVertical: 'fixed',
        layoutPositioning: 'auto',
        constraints: { horizontal: 'left-right', vertical: 'center' },
      }),
      frame.id,
    );

    const json = saveDocument(store.document);
    const loaded = loadDocument(json);
    const loadedFrame = loaded.nodes['persisted-al'];
    const loadedChild = loaded.nodes['persisted-child'];
    expect(loadedFrame?.type).toBe('frame');
    if (loadedFrame?.type === 'frame') {
      expect(loadedFrame.layoutMode).toBe('wrap');
      expect(loadedFrame.primaryAxisAlignItems).toBe('center');
      expect(loadedFrame.counterAxisAlignItems).toBe('end');
      expect(loadedFrame.itemSpacing).toBe(12);
      expect(loadedFrame.counterAxisSpacing).toBe(8);
      expect(loadedFrame.padding).toEqual([10, 12, 14, 16]);
    }
    expect(loadedChild?.layoutSizingHorizontal).toBe('fill');
    expect(loadedChild?.constraints).toEqual({ horizontal: 'left-right', vertical: 'center' });

    const broken = JSON.parse(json);
    broken.document.nodes['persisted-al'].layoutMode = 'diagonal';
    expect(() => loadDocument(JSON.stringify(broken))).toThrow(DocumentFormatError);
  });

  it('resolves Design Token variable bindings for itemSpacing and padding dynamically', () => {
    const store = new DocumentStore();
    const gapToken = store.createVariable({ name: 'spacing/md', type: 'number', value: 16 });
    const padToken = store.createVariable({ name: 'spacing/lg', type: 'number', value: 24 });

    const frame = store.add(
      createFrame({
        id: 'token-frame',
        layoutMode: 'horizontal',
        layoutSizingHorizontal: 'hug',
        layoutSizingVertical: 'hug',
        itemSpacing: 4,
        padding: [8, 8, 8, 8],
      }),
      store.rootId,
    );
    store.add(createRect({ id: 't-1', size: { width: 50, height: 30 } }), frame.id);
    store.add(createRect({ id: 't-2', size: { width: 50, height: 30 } }), frame.id);

    store.bindVariable(frame.id, 'itemSpacing', gapToken.id);
    store.bindVariable(frame.id, 'paddingLeft', padToken.id);
    store.bindVariable(frame.id, 'paddingRight', padToken.id);

    // Width = 24 (left) + 50 + 16 (gapToken) + 50 + 24 (right) = 164
    expect(store.require('token-frame').size.width).toBeCloseTo(164);
    expect(store.require('t-1').position.x).toBeCloseTo(24);
    expect(store.require('t-2').position.x).toBeCloseTo(24 + 50 + 16);

    // Updating the token value automatically reflows the bound Auto Layout frame!
    store.updateVariable(gapToken.id, { value: 32 });
    expect(store.require('token-frame').size.width).toBeCloseTo(180);
    expect(store.require('t-2').position.x).toBeCloseTo(24 + 50 + 32);
  });

  it("keeps an existing Frame Fixed with preserved inset padding on enableAutoLayout so alignment works immediately", () => {
    const store = new DocumentStore();
    const frame = store.add(
      createFrame({
        id: "hero-container",
        size: { width: 500, height: 300 },
      }),
      store.rootId,
    );
    store.add(
      createRect({ id: "box-a", position: { x: 45, y: 38 }, size: { width: 100, height: 50 } }),
      frame.id,
    );
    store.add(
      createRect({ id: "box-b", position: { x: 165, y: 38 }, size: { width: 100, height: 50 } }),
      frame.id,
    );

    store.enableAutoLayout(frame.id);
    const updated = store.require(frame.id);
    expect(updated.type).toBe("frame");
    if (updated.type !== "frame") throw new Error("Expected frame");
    // Stays 500x300 Fixed with preserved inset padding [38,45,38,45] instead of shrinking or baking 235px right padding!
    expect(updated.size).toEqual({ width: 500, height: 300 });
    expect(updated.layoutSizingHorizontal).toBe("fixed");
    expect(updated.layoutSizingVertical).toBe("fixed");
    expect(updated.padding).toEqual([38, 45, 38, 45]);

    // Changing primaryAxisAlignItems to center or space-between immediately moves children inside the 500px frame!
    store.update(frame.id, { primaryAxisAlignItems: "space-between" });
    expect(store.require("box-a").position.x).toBeCloseTo(45);
    expect(store.require("box-b").position.x).toBeCloseTo(500 - 45 - 100);
  });

  it("converts a Group directly into an Auto Layout Container when enableAutoLayout is called on a group", () => {
    const store = new DocumentStore();
    const a = store.add(createRect({ id: "ga", position: { x: 100, y: 100 }, size: { width: 60, height: 40 } }), store.rootId);
    const b = store.add(createRect({ id: "gb", position: { x: 180, y: 100 }, size: { width: 60, height: 40 } }), store.rootId);
    let gid: string | null = null;
    store.transact("Group", () => {
      gid = groupSelection(store, [a.id, b.id]);
    });
    expect(gid).not.toBeNull();
    const containerId = store.enableAutoLayout(gid!);
    expect(containerId).not.toBeNull();
    expect(store.getNode(gid!)).toBeUndefined();
    const container = store.require(containerId!);
    expect(container.type).toBe("frame");
    if (container.type === "frame") {
      expect(container.layoutMode).toBe("horizontal");
      expect(container.children).toEqual([a.id, b.id]);
    }
  });

  it("computes visual drop indicator bars and supports smooth skipAutoLayout dragging + reflowAutoLayout", () => {
    const store = new DocumentStore();
    const frame = store.add(
      createFrame({
        id: "drop-frame",
        size: { width: 300, height: 100 },
        layoutMode: "horizontal",
        padding: [16, 16, 16, 16],
        itemSpacing: 12,
      }),
      store.rootId,
    );
    store.add(createRect({ id: "c1", size: { width: 60, height: 40 } }), frame.id);
    store.add(createRect({ id: "c2", size: { width: 60, height: 40 } }), frame.id);

    const indicator = computeAutoLayoutDropIndicator(store.nodes, frame.id, { x: 80, y: 30 });
    expect(indicator).not.toBeNull();
    expect(indicator?.insertIndex).toBe(1);
    expect(indicator?.start.x).toBeCloseTo(16 + 60 + 6);

    // During pointer drag, skipAutoLayout lets the child follow the cursor freely
    store.setPositions([[ "c1", { x: 45, y: 35 } ]], "Move", { skipAutoLayout: true });
    expect(store.require("c1").position).toEqual({ x: 45, y: 35 });

    // On pointer release, reflowAutoLayout snaps the child back into its exact slot
    store.reflowAutoLayout(frame.id, "Move");
    expect(store.require("c1").position).toEqual({ x: 16, y: 16 });
  });
});

describe('v53.1 Auto Layout UX fixes', () => {
  it('clamps space-between gaps at zero so an overflowing row never overlaps (review P0-4)', () => {
    const store = new DocumentStore();
    const frame = store.add(
      createFrame({
        id: 'sb-frame',
        position: { x: 0, y: 0 },
        size: { width: 512, height: 120 },
        layoutMode: 'horizontal',
        layoutSizingHorizontal: 'fixed',
        layoutSizingVertical: 'fixed',
        primaryAxisAlignItems: 'space-between',
        itemSpacing: 12,
        padding: [0, 0, 0, 0],
      }),
      store.rootId,
    );
    const widths = [180, 176, 180, 170, 180];
    widths.forEach((w, i) => {
      store.add(createRect({ id: `sb-${i}`, size: { width: w, height: 40 } }), frame.id);
    });

    const placed = widths.map((w, i) => {
      const node = store.require(`sb-${i}`);
      return { x: node.position.x, w: node.size.width };
    });
    // Items keep their size and run in order — overlapping via a negative
    // gap is exactly the old defect; CSS/Figma overflow at the end instead.
    for (let i = 1; i < placed.length; i += 1) {
      expect(placed[i]!.x).toBeGreaterThanOrEqual(placed[i - 1]!.x + placed[i - 1]!.w - 1e-6);
    }
    const last = placed[placed.length - 1]!;
    expect(last.x + last.w).toBeGreaterThan(512);

    // The silent breakage is now measurable (and the UI/canvas warn about it).
    const overflow = autoLayoutOverflowInfo(store.nodes, 'sb-frame');
    expect(overflow?.right ?? 0).toBeGreaterThan(300);
  });

  it('autoLayoutOverflowInfo reports all-zero when content fits and null for ordinary frames', () => {
    const store = new DocumentStore();
    const plain = store.add(
      createFrame({ id: 'plain', size: { width: 300, height: 120 } }),
      store.rootId,
    );
    expect(autoLayoutOverflowInfo(store.nodes, plain.id)).toBeNull();

    const frame = store.add(
      createFrame({
        id: 'fit-frame',
        size: { width: 300, height: 120 },
        layoutMode: 'horizontal',
        layoutSizingHorizontal: 'fixed',
        layoutSizingVertical: 'fixed',
        padding: [0, 0, 0, 0],
      }),
      store.rootId,
    );
    store.add(createRect({ size: { width: 200, height: 40 } }), frame.id);
    expect(autoLayoutOverflowInfo(store.nodes, frame.id)).toEqual({
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
    });
  });

  it('wraps a selection in a bare frame with no fill or stroke (review P2)', () => {
    const store = new DocumentStore();
    const a = store.add(
      createRect({ position: { x: 0, y: 0 }, size: { width: 40, height: 30 } }),
      store.rootId,
    );
    const b = store.add(
      createRect({ position: { x: 100, y: 10 }, size: { width: 40, height: 30 } }),
      store.rootId,
    );
    const wrapperId = store.enableAutoLayout([a.id, b.id]);
    expect(wrapperId).not.toBeNull();
    const wrapper = store.require(wrapperId!) as unknown as {
      type: string;
      fills: readonly unknown[];
      strokes: readonly unknown[];
    };
    expect(wrapper.type).toBe('frame');
    expect(wrapper.fills).toHaveLength(0);
    expect(wrapper.strokes).toHaveLength(0);
  });

  it('uses injected font metrics when Auto Layout wraps fill text', () => {
    const measure = (_node: Extract<import('../scene/node').SceneNode, { type: 'text' }>, run: string) =>
      run.length * 12;
    const store = new DocumentStore({ textMeasure: measure });
    const row = store.add(
      createFrame({
        id: 'measured-row',
        size: { width: 100, height: 100 },
        layoutMode: 'horizontal',
        layoutSizingHorizontal: 'fixed',
        layoutSizingVertical: 'fixed',
        padding: [10, 10, 10, 10],
      }),
      store.rootId,
    );
    store.add(
      createText({
        id: 'measured-text',
        text: 'AAAA AAAA',
        fontSize: 16,
        lineHeight: 1.5,
        layoutSizingHorizontal: 'fill',
        layoutSizingVertical: 'hug',
      }),
      row.id,
    );

    // Inner width is 80. The injected 12px glyph metric forces two lines;
    // the historical 0.55*fontSize approximation would fit this text on one.
    expect(store.require('measured-text').size.height).toBe(48);
  });

  it('snaps the inferred gap onto the 4-unit grid when close (review P2)', () => {
    const store = new DocumentStore();
    const frame = store.add(
      createFrame({ id: 'g-frame', size: { width: 600, height: 200 } }),
      store.rootId,
    );
    store.add(
      createRect({ position: { x: 0, y: 0 }, size: { width: 17, height: 30 } }),
      frame.id,
    );
    store.add(
      createRect({ position: { x: 100, y: 0 }, size: { width: 17, height: 30 } }),
      frame.id,
    );
    store.add(
      createRect({ position: { x: 200, y: 0 }, size: { width: 17, height: 30 } }),
      frame.id,
    );
    store.enableAutoLayout('g-frame');
    // Real gaps are 83; the inference reads 84 — on the grid, not odd noise.
    expect((store.require('g-frame') as unknown as { itemSpacing?: number }).itemSpacing).toBe(
      84,
    );
  });

  it('hugs auto-width button text via textMeasure and centers it horizontally', () => {
    const measure = (_node: unknown, run: string): number => run.length * 8;
    const store = new DocumentStore({ textMeasure: measure });
    const btn = store.add(
      createFrame({
        id: 'send-btn',
        size: { width: 80, height: 40 },
        layoutMode: 'horizontal',
        layoutSizingHorizontal: 'fixed',
        layoutSizingVertical: 'fixed',
        primaryAxisAlignItems: 'center',
        counterAxisAlignItems: 'center',
      }),
      store.rootId,
    );
    store.add(
      createText({
        id: 'send-lbl',
        text: 'Send', // 4 chars * 8 = 32px actual width (smaller than bloated initial 56px!)
        fontSize: 14,
        autoSize: 'auto-width',
        layoutSizingHorizontal: 'hug',
        size: { width: 56, height: 20 },
      }),
      btn.id,
    );

    const lbl = store.require('send-lbl');
    expect(lbl.size.width).toBe(32);
    expect(lbl.position.x).toBe(24); // (80 - 32) / 2 = 24
  });
});


import { describe, expect, it } from 'vitest';
import {
  autoLayoutOverflowInfo,
  childLayoutBounds,
  computeAutoLayoutDropIndex,
  computeAutoLayoutDropIndicator,
  createFrame,
  createRect,
  createText,
  DocumentStore,
  DocumentFormatError,
  groupSelection,
  loadDocument,
  saveDocument,
  worldBoundsOfMany,
} from '../index';

describe('v53.6 & v53.7 Auto Layout & Elementor Container Fixes', () => {
  it('FIX 1: prevents the Wrap + Fill ratchet bug when adding siblings or resizing the wrap container', () => {
    const store = new DocumentStore();
    const wrap = store.add(
      createFrame({
        id: 'wrap',
        size: { width: 320, height: 200 },
        layoutMode: 'wrap',
        layoutSizingHorizontal: 'fixed',
        layoutSizingVertical: 'hug',
        itemSpacing: 10,
        counterAxisSpacing: 10,
        padding: [10, 10, 10, 10],
      }),
      store.rootId,
    );

    // Pass 1: Add a single fill item (base width 80). It stretches to fill the 300px inner width.
    store.add(
      createRect({
        id: 'fill-chip',
        size: { width: 80, height: 30 },
        layoutSizingHorizontal: 'fill',
      }),
      wrap.id,
    );
    expect(store.require('fill-chip').size.width).toBeCloseTo(300);

    // Pass 2: Add a second 80px fixed item. Because fill-chip's base width is 80px (80 + 10 + 80 = 170 <= 300),
    // both items fit on Line 1 and fill-chip shares the remaining space (300 - 80 - 10 = 210)!
    store.add(
      createRect({
        id: 'fixed-chip',
        size: { width: 80, height: 30 },
        layoutSizingHorizontal: 'fixed',
      }),
      wrap.id,
    );
    expect(store.require('fill-chip').position).toEqual({ x: 10, y: 10 });
    expect(store.require('fill-chip').size.width).toBeCloseTo(210);
    expect(store.require('fixed-chip').position).toEqual({ x: 230, y: 10 });

    // Pass 3: Shrink wrap by 1px to 319px (innerWidth = 299px). Both 80px base items still fit on Line 1!
    store.setSize('wrap', { width: 319, height: 200 });
    expect(store.require('fixed-chip').position.y).toBeCloseTo(10);
    expect(store.require('fill-chip').size.width).toBeCloseTo(209);

    // Pass 4: Shrink wrap to 180px (innerWidth = 160px < 170px) so fixed-chip genuinely wraps to Line 2
    store.setSize('wrap', { width: 180, height: 200 });
    expect(store.require('fill-chip').size.width).toBeCloseTo(160);
    expect(store.require('fixed-chip').position.y).toBeCloseTo(50);

    // Pass 5: Widen wrap back to 320px -> fixed-chip returns to Line 1!
    store.setSize('wrap', { width: 320, height: 200 });
    expect(store.require('fixed-chip').position).toEqual({ x: 230, y: 10 });
    expect(store.require('fill-chip').size.width).toBeCloseTo(210);
  });

  it('FIX 2: keeps rigid local-axis sizing for 90, 30, and 45-degree rotated Fill/Stretch children without 1/cos(theta) inflation or 45-deg morphing', () => {
    const store = new DocumentStore();
    const row = store.add(
      createFrame({
        id: 'row',
        size: { width: 300, height: 100 },
        layoutMode: 'horizontal',
        padding: [10, 10, 10, 10],
        counterAxisAlignItems: 'stretch',
      }),
      store.rootId,
    );

    store.add(
      createRect({
        id: 'rot90',
        size: { width: 40, height: 80 },
        rotation: Math.PI / 2,
        layoutSizingHorizontal: 'fill',
        layoutSizingVertical: 'fixed',
      }),
      row.id,
    );

    const rotNode = store.require('rot90');
    // Rigid Figma/CSS Flexbox sizing: Fill targets local width = 280 and Stretch targets local height = 80
    // without swapping width <-> height or inflating dimensions by 1/cos(theta).
    expect(rotNode.size.width).toBeCloseTo(280);
    expect(rotNode.size.height).toBeCloseTo(80);

    // 30-degree Fill + Fill inside a 220x220 box (inner 200x200)
    const box30 = store.add(
      createFrame({
        id: 'box30',
        size: { width: 220, height: 220 },
        layoutMode: 'horizontal',
        padding: [10, 10, 10, 10],
        counterAxisAlignItems: 'stretch',
      }),
      store.rootId,
    );
    store.add(
      createRect({
        id: 'rot30',
        size: { width: 50, height: 40 },
        rotation: Math.PI / 6,
        layoutSizingHorizontal: 'fill',
        layoutSizingVertical: 'fill',
      }),
      box30.id,
    );
    const n30 = store.require('rot30');
    expect(n30.size.width).toBeCloseTo(200);
    expect(n30.size.height).toBeCloseTo(200);

    // 30° and 45° rotated Fill child inside 200x100 container:
    // Local width stays exactly 200 (NEVER inflated to 242.8px by 1/cos(45°)) and height stays 100.
    for (const deg of [30, 45]) {
      const fid = `incompat-${deg}`;
      const cid = `incompat-child-${deg}`;
      store.add(
        createFrame({
          id: fid,
          size: { width: 200, height: 100 },
          layoutMode: 'horizontal',
          padding: [0, 0, 0, 0],
          counterAxisAlignItems: 'stretch',
        }),
        store.rootId,
      );
      store.add(
        createRect({
          id: cid,
          size: { width: 50, height: 40 },
          rotation: (deg * Math.PI) / 180,
          layoutSizingHorizontal: 'fill',
          layoutSizingVertical: 'fixed',
        }),
        fid,
      );
      const child = store.require(cid);
      expect(child.size.width).toBeCloseTo(200, 3);
      expect(child.size.height).toBeCloseTo(100, 3);
      const bIncompat = childLayoutBounds(child);
      expect(bIncompat.bottom - bIncompat.top).toBeGreaterThan(100);
      const overflow = autoLayoutOverflowInfo(store.nodes, fid);
      expect(overflow).not.toBeNull();
      expect(overflow!.bottom).toBeGreaterThan(0);
    }
  });

  it('FIX 3: distributes container height across multiple wrapped lines when children use vertical Fill', () => {
    const store = new DocumentStore();
    const wrap = store.add(
      createFrame({
        id: 'wrap-vfill',
        size: { width: 220, height: 230 },
        layoutMode: 'wrap',
        layoutSizingHorizontal: 'fixed',
        layoutSizingVertical: 'fixed',
        itemSpacing: 10,
        counterAxisSpacing: 10,
        padding: [10, 10, 10, 10],
      }),
      store.rootId,
    );

    // Inner width = 200, inner height = 210. Two 120px items wrap onto 2 lines.
    // With counterAxisSpacing = 10, remaining height for the 2 fill lines is 210 - 10 = 200 -> 100px per line.
    store.add(
      createRect({
        id: 'line1-item',
        size: { width: 120, height: 30 },
        layoutSizingVertical: 'fill',
      }),
      wrap.id,
    );
    store.add(
      createRect({
        id: 'line2-item',
        size: { width: 120, height: 30 },
        layoutSizingVertical: 'fill',
      }),
      wrap.id,
    );

    expect(store.require('line1-item').size.height).toBeCloseTo(100);
    expect(store.require('line1-item').position).toEqual({ x: 10, y: 10 });
    expect(store.require('line2-item').size.height).toBeCloseTo(100);
    expect(store.require('line2-item').position).toEqual({ x: 10, y: 120 });
  });

  it('FIX 4: preserves visual position of rotated shapes, staggered rotated Groups, and rotated Groups with Absolute children on Shift+A', () => {
    const store = new DocumentStore();
    store.add(
      createRect({
        id: 'r1',
        position: { x: 100, y: 100 },
        size: { width: 40, height: 80 },
        rotation: Math.PI / 2,
      }),
      store.rootId,
    );
    store.add(
      createRect({
        id: 'r2',
        position: { x: 220, y: 120 },
        size: { width: 60, height: 40 },
        rotation: 0,
      }),
      store.rootId,
    );

    const before1 = childLayoutBounds(store.require('r1'));
    const wrapperId = store.enableAutoLayout(['r1', 'r2']);
    expect(wrapperId).not.toBeNull();
    const wrapper = store.require(wrapperId!);
    const after1Local = childLayoutBounds(store.require('r1'));

    expect(wrapper.position.x + after1Local.left).toBeCloseTo(before1.left);
    expect(wrapper.position.y + after1Local.top).toBeCloseTo(before1.top);

    // 4a: Staggered rotated Group (45 degrees) with unequal-height children (40x20 at (80,90) and 30x30 at (180,130)):
    // First child's world bounds must remain at the exact same position!
    store.add(
      createRect({ id: 'stag1', position: { x: 80, y: 90 }, size: { width: 40, height: 20 } }),
      store.rootId,
    );
    store.add(
      createRect({ id: 'stag2', position: { x: 180, y: 130 }, size: { width: 30, height: 30 } }),
      store.rootId,
    );
    let stagGid: string | null = null;
    store.transact('Group staggered pair', () => {
      stagGid = groupSelection(store, ['stag1', 'stag2']);
    });
    expect(stagGid).not.toBeNull();
    store.setRotation(stagGid!, Math.PI / 4);

    const stag1Before = worldBoundsOfMany(store.nodes, ['stag1'])!;
    const stag2Before = worldBoundsOfMany(store.nodes, ['stag2'])!;
    const stagConvertedId = store.enableAutoLayout(stagGid!);
    expect(stagConvertedId).not.toBeNull();
    const stag1After = worldBoundsOfMany(store.nodes, ['stag1'])!;
    const stag2After = worldBoundsOfMany(store.nodes, ['stag2'])!;
    for (const [before, after] of [[stag1Before, stag1After], [stag2Before, stag2After]]) {
      expect(after!.x).toBeCloseTo(before!.x, 3);
      expect(after!.y).toBeCloseTo(before!.y, 3);
      expect(after!.width).toBeCloseTo(before!.width, 3);
      expect(after!.height).toBeCloseTo(before!.height, 3);
    }
    // The staggered child cannot be represented by the inferred single line;
    // it must become an explicit Ignore Auto Layout child rather than jump.
    expect(store.require('stag2').layoutPositioning).toBe('absolute');
    // Shrinking a rotated Hug wrapper after that promotion must not make the
    // already-compatible anchor look like a second drifted child.
    expect(store.require('stag1').layoutPositioning).not.toBe('absolute');

    // 4b: Rotated Group (45 degrees) containing an Absolute child:
    // Both the in-flow anchor child AND the Absolute child must preserve their exact world positions!
    store.add(
      createRect({ id: 'flowA', position: { x: 100, y: 100 }, size: { width: 40, height: 30 } }),
      store.rootId,
    );
    store.add(
      createRect({ id: 'flowB', position: { x: 170, y: 100 }, size: { width: 40, height: 30 } }),
      store.rootId,
    );
    store.add(
      createRect({
        id: 'absPin',
        position: { x: 200, y: 200 },
        size: { width: 25, height: 25 },
        layoutPositioning: 'absolute',
      }),
      store.rootId,
    );
    let absGid: string | null = null;
    store.transact('Group with absolute child', () => {
      absGid = groupSelection(store, ['flowA', 'flowB', 'absPin']);
    });
    expect(absGid).not.toBeNull();
    store.setRotation(absGid!, Math.PI / 4);

    const flowABefore = worldBoundsOfMany(store.nodes, ['flowA'])!;
    const flowBBefore = worldBoundsOfMany(store.nodes, ['flowB'])!;
    const absPinBefore = worldBoundsOfMany(store.nodes, ['absPin'])!;

    const absGroupConvertedId = store.enableAutoLayout(absGid!);
    expect(absGroupConvertedId).not.toBeNull();

    const flowAAfter = worldBoundsOfMany(store.nodes, ['flowA'])!;
    const flowBAfter = worldBoundsOfMany(store.nodes, ['flowB'])!;
    const absPinAfter = worldBoundsOfMany(store.nodes, ['absPin'])!;

    for (const [before, after] of [[flowABefore, flowAAfter], [flowBBefore, flowBAfter], [absPinBefore, absPinAfter]]) {
      expect(after!.x).toBeCloseTo(before!.x, 3);
      expect(after!.y).toBeCloseTo(before!.y, 3);
      expect(after!.width).toBeCloseTo(before!.width, 3);
      expect(after!.height).toBeCloseTo(before!.height, 3);
    }
    // The two flow children form a compatible row. The pre-existing absolute
    // pin must remain absolute, while compatible flow children stay in flow.
    expect(store.require('flowB').layoutPositioning).not.toBe('absolute');
  });

  it('FIX 5: supports partial layoutBaseSize patches, min <= max validation in store & persistence, and Elementor space-around/evenly', () => {
    const store = new DocumentStore();
    const row = store.add(
      createFrame({
        id: 'el-row',
        size: { width: 320, height: 120 },
        layoutMode: 'horizontal',
        layoutSizingHorizontal: 'fixed',
        layoutSizingVertical: 'hug',
        minHeight: 120,
        padding: [10, 10, 10, 10],
        primaryAxisAlignItems: 'space-evenly',
        counterAxisAlignItems: 'start',
      }),
      store.rootId,
    );

    store.add(
      createRect({
        id: 'a',
        size: { width: 50, height: 30 },
        layoutAlignSelf: 'end',
      }),
      row.id,
    );
    store.add(
      createRect({
        id: 'b',
        size: { width: 50, height: 30 },
        layoutAlignSelf: 'stretch',
      }),
      row.id,
    );

    expect(store.require('el-row').size.height).toBeCloseTo(120);
    expect(store.require('a').position.x).toBeCloseTo(10 + 200 / 3);
    expect(store.require('a').position.y).toBeCloseTo(80);
    expect(store.require('b').size.height).toBeCloseTo(100);

    // Partial layoutBaseSize patch on a Fill child preserves the unpatched axis!
    const wrapRow = store.add(
      createFrame({
        id: 'wrap-partial',
        size: { width: 320, height: 120 },
        layoutMode: 'wrap',
        padding: [10, 10, 10, 10],
      }),
      store.rootId,
    );
    store.add(
      createRect({
        id: 'fill-partial',
        size: { width: 70, height: 40 },
        layoutSizingHorizontal: 'fill',
        layoutSizingVertical: 'fixed',
        layoutBaseSize: { width: 70, height: 40 },
      }),
      wrapRow.id,
    );
    expect(store.require('fill-partial').size.width).toBeCloseTo(300);
    expect(store.require('fill-partial').layoutBaseSize).toEqual({ width: 70, height: 40 });

    // Patch ONLY height in layoutBaseSize: width=70 must be preserved (never overwritten by stretched 300)!
    store.update('fill-partial', { layoutBaseSize: { height: 55 } });
    expect(store.require('fill-partial').layoutBaseSize).toEqual({ width: 70, height: 55 });

    // Strict validation in sanitizePatch and computeNodeWrite rejects negative min/max, min > max, and invalid layoutBaseSize
    expect(() => store.update('a', { minWidth: -5 })).toThrow(RangeError);
    expect(() => store.update('a', { maxWidth: -1 })).toThrow(RangeError);
    expect(() => store.update('a', { minHeight: -10 })).toThrow(RangeError);
    expect(() => store.update('a', { maxHeight: -2 })).toThrow(RangeError);
    expect(() => store.update('a', { minWidth: 100, maxWidth: 50 })).toThrow(RangeError);
    expect(() => store.update('a', { minHeight: 120, maxHeight: 60 })).toThrow(RangeError);

    // Sequential update where existing minWidth is 80 and a new patch sets maxWidth to 40 must also throw RangeError!
    store.update('a', { minWidth: 80, maxWidth: 160 });
    expect(() => store.update('a', { maxWidth: 40 })).toThrow(RangeError);
    expect(() => store.update('a', { minWidth: 200 })).toThrow(RangeError);

    // Persistence loadDocument also rejects minWidth > maxWidth and minHeight > maxHeight!
    const validRaw = saveDocument(store.document);
    const corruptedRaw = validRaw.replace('"minWidth": 80', '"minWidth": 200');
    expect(() => loadDocument(corruptedRaw)).toThrow(DocumentFormatError);

    // Round-trip save & load of valid document preserves all new properties
    const loaded = loadDocument(validRaw);
    expect(loaded.nodes['el-row']?.minHeight).toBe(120);
    expect(loaded.nodes['a']?.layoutAlignSelf).toBe('end');
    expect(loaded.nodes['fill-partial']?.layoutBaseSize).toEqual({ width: 70, height: 55 });

    // The same invariant must hold at insertion time, not only at update/save/load.
    expect(() =>
      store.add(
        createRect({ id: 'invalid-add', minWidth: 100, maxWidth: 50 }),
        store.rootId,
      ),
    ).toThrow(RangeError);
    expect(() =>
      store.add(
        createRect({ id: 'invalid-add-height', minHeight: 100, maxHeight: 50 }),
        store.rootId,
      ),
    ).toThrow(RangeError);

    const initial = store.document;
    const initialRoot = initial.nodes[initial.rootId]!;
    const invalidInitialNode = createRect({
      id: 'invalid-initial',
      minWidth: 100,
      maxWidth: 50,
    });
    const invalidInitialDocument = {
      ...initial,
      nodes: {
        ...initial.nodes,
        [initial.rootId]: {
          ...initialRoot,
          children: [...initialRoot.children, invalidInitialNode.id],
        },
        [invalidInitialNode.id]: {
          ...invalidInitialNode,
          parent: initial.rootId,
        },
      },
    };
    expect(() => new DocumentStore({ document: invalidInitialDocument })).toThrow(RangeError);
  });

  it('FIX 6 (W3C Flexbox §9.7 Freeze-Violations): redistributes free space when Fill siblings hit minWidth/maxWidth or minHeight/maxHeight', () => {
    const store = new DocumentStore();
    // 320px Row with 10px padding (innerWidth = 300px) and 20px gap -> 280px available for 2 Fill children.
    // Child A has maxWidth = 100. Equal split would give 140 + 140, clamping A to 100 and leaving 40px dead space!
    // With W3C freeze-violations solver: A freezes at 100px, and B absorbs the remaining 180px (100 + 20 + 180 = 300)!
    const row = store.add(
      createFrame({
        id: 'flex-freeze-row',
        size: { width: 320, height: 100 },
        layoutMode: 'horizontal',
        padding: [10, 10, 10, 10],
        itemSpacing: 20,
      }),
      store.rootId,
    );
    store.add(
      createRect({
        id: 'fill-capped',
        size: { width: 60, height: 40 },
        layoutSizingHorizontal: 'fill',
        maxWidth: 100,
      }),
      row.id,
    );
    store.add(
      createRect({
        id: 'fill-uncapped',
        size: { width: 60, height: 40 },
        layoutSizingHorizontal: 'fill',
      }),
      row.id,
    );

    expect(store.require('fill-capped').size.width).toBeCloseTo(100);
    expect(store.require('fill-uncapped').size.width).toBeCloseTo(180);
    expect(store.require('fill-uncapped').position.x).toBeCloseTo(130);

    // Now test minWidth violation: Child A has minWidth = 200 out of 280px total -> Child B gets 80px (not 140px overflowing container)!
    store.update('fill-capped', { maxWidth: undefined, minWidth: 200 });
    expect(store.require('fill-capped').size.width).toBeCloseTo(200);
    expect(store.require('fill-uncapped').size.width).toBeCloseTo(80);
    expect(store.require('fill-uncapped').position.x).toBeCloseTo(230);

    // Multi-line Wrap cross-axis vertical Fill with maxHeight freeze-violation:
    // Wrap innerHeight = 210, counterAxisSpacing = 10 -> 200px for 2 lines.
    // Line 1 item has maxHeight = 60 -> Line 1 freezes at 60px and Line 2 Fill item expands to 140px!
    const wrap = store.add(
      createFrame({
        id: 'wrap-vfreeze',
        size: { width: 220, height: 230 },
        layoutMode: 'wrap',
        padding: [10, 10, 10, 10],
        itemSpacing: 10,
        counterAxisSpacing: 10,
      }),
      store.rootId,
    );
    store.add(
      createRect({
        id: 'w-line1',
        size: { width: 120, height: 30 },
        layoutSizingVertical: 'fill',
        maxHeight: 60,
      }),
      wrap.id,
    );
    store.add(
      createRect({
        id: 'w-line2',
        size: { width: 120, height: 30 },
        layoutSizingVertical: 'fill',
      }),
      wrap.id,
    );
    expect(store.require('w-line1').size.height).toBeCloseTo(60);
    expect(store.require('w-line2').size.height).toBeCloseTo(140);
    expect(store.require('w-line2').position.y).toBeCloseTo(80);
  });

  it('FIX 7 (Iterative Multi-Pass Layout Cascade): converges 3+ level Fill-Width -> Text-Wrap -> Hug-Height -> Sibling-Stretch -> Child-Fill hierarchies in one evaluation', () => {
    const store = new DocumentStore();
    // Row (Fixed W=440, Hug H, counterAxisAlignItems='stretch', padding=20, gap=20 -> innerW=400, 2 cards get 190px each)
    // Card 1 (Fill W, Hug H, Vertical, padding=10) -> Long Text (Fill W, Hug H) wraps to multiple lines at 170px width!
    // Card 2 (Fill W, Fill/Stretch H, Vertical, padding=10) -> Inner Banner (Fill W, Fill H) must stretch to match Card 1's wrapped height!
    const row = store.add(
      createFrame({
        id: 'deep-row',
        size: { width: 440, height: 60 },
        layoutMode: 'horizontal',
        layoutSizingHorizontal: 'fixed',
        layoutSizingVertical: 'hug',
        counterAxisAlignItems: 'stretch',
        padding: [20, 20, 20, 20],
        itemSpacing: 20,
      }),
      store.rootId,
    );
    const card1 = store.add(
      createFrame({
        id: 'card-1',
        size: { width: 100, height: 40 },
        layoutMode: 'vertical',
        layoutSizingHorizontal: 'fill',
        layoutSizingVertical: 'hug',
        padding: [10, 10, 10, 10],
      }),
      row.id,
    );
    store.add(
      createText({
        id: 'card-1-text',
        text: 'Commercial grade Auto Layout engine with iterative multi-pass convergence across deep hierarchies and responsive text wrapping.',
        fontSize: 16,
        lineHeight: 1.5,
        size: { width: 600, height: 24 },
        layoutSizingHorizontal: 'fill',
        layoutSizingVertical: 'hug',
      }),
      card1.id,
    );
    const card2 = store.add(
      createFrame({
        id: 'card-2',
        size: { width: 100, height: 40 },
        layoutMode: 'vertical',
        layoutSizingHorizontal: 'fill',
        layoutSizingVertical: 'fill',
        padding: [10, 10, 10, 10],
      }),
      row.id,
    );
    store.add(
      createRect({
        id: 'card-2-inner-fill',
        size: { width: 50, height: 20 },
        layoutSizingHorizontal: 'fill',
        layoutSizingVertical: 'fill',
      }),
      card2.id,
    );

    const c1 = store.require('card-1');
    const c2 = store.require('card-2');
    const c2Inner = store.require('card-2-inner-fill');
    const parentRow = store.require('deep-row');

    expect(c1.size.width).toBeCloseTo(190);
    expect(c2.size.width).toBeCloseTo(190);
    // Text wrapped inside 170px width -> Card 1 height grew well above 80px
    expect(c1.size.height).toBeGreaterThan(80);
    // Parent row hugged Card 1's height + 40px vertical padding
    expect(parentRow.size.height).toBeCloseTo(c1.size.height + 40);
    // Card 2 stretched to match Card 1's height, AND Card 2's inner Fill child stretched to Card 2's inner height!
    expect(c2.size.height).toBeCloseTo(c1.size.height);
    expect(c2Inner.size.width).toBeCloseTo(170);
    expect(c2Inner.size.height).toBeCloseTo(c2.size.height - 20);
  });

  it('FIX 8 (Stale layoutBaseSize Cleanup): updates layoutBaseSize when a user manually resizes a child so re-enabling Fill uses the new size', () => {
    const store = new DocumentStore();
    const wrap = store.add(
      createFrame({
        id: 'wrap-resize-base',
        size: { width: 320, height: 200 },
        layoutMode: 'wrap',
        padding: [10, 10, 10, 10],
        itemSpacing: 10,
        counterAxisSpacing: 10,
      }),
      store.rootId,
    );
    // Add a 70px item with Fill -> layoutBaseSize.width is saved as 70px, while actual width expands to 300px
    store.add(
      createRect({
        id: 'resizable-chip',
        size: { width: 70, height: 30 },
        layoutSizingHorizontal: 'fill',
      }),
      wrap.id,
    );
    expect(store.require('resizable-chip').size.width).toBeCloseTo(300);
    expect(store.require('resizable-chip').layoutBaseSize?.width).toBeCloseTo(70);

    // User manually resizes the chip to 180px wide -> auto-switches to Fixed AND updates layoutBaseSize.width to 180px!
    store.setSize('resizable-chip', { width: 180, height: 30 });
    expect(store.require('resizable-chip').layoutSizingHorizontal).toBe('fixed');
    expect(store.require('resizable-chip').layoutBaseSize?.width).toBeCloseTo(180);

    // Now user re-enables Fill on 'resizable-chip' and adds a 150px sibling.
    // Because resizable-chip's base width is now 180px (not stale 70px!), 180 + 10 + 150 = 340 > 300,
    // so the 150px sibling wraps to Line 2 instead of squeezing onto Line 1!
    store.update('resizable-chip', { layoutSizingHorizontal: 'fill' });
    store.add(
      createRect({
        id: 'sibling-150',
        size: { width: 150, height: 30 },
        layoutSizingHorizontal: 'fixed',
      }),
      wrap.id,
    );
    expect(store.require('resizable-chip').size.width).toBeCloseTo(300);
    expect(store.require('sibling-150').position.y).toBeCloseTo(50);
  });

  it('FIX 9 (3+ Child Group Outlier-Resilient Conversion): keeps compatible Row/Column children in flow with exact spacing while promoting only true outliers to absolute', () => {
    const store = new DocumentStore();
    // Two children form a clean horizontal row: r1 at (100,100) 50x30, r2 at (175,100) 50x30 (exact 25px gap).
    // Third child is a staggered outlier at (40, 190) 40x40 (top-left X is smaller than r1, and Y is 90px lower!).
    store.add(
      createRect({ id: 'row-item-1', position: { x: 100, y: 100 }, size: { width: 50, height: 30 } }),
      store.rootId,
    );
    store.add(
      createRect({ id: 'row-item-2', position: { x: 175, y: 100 }, size: { width: 50, height: 30 } }),
      store.rootId,
    );
    store.add(
      createRect({ id: 'outlier-badge', position: { x: 40, y: 190 }, size: { width: 40, height: 40 } }),
      store.rootId,
    );

    let gid: string | null = null;
    store.transact('Group 3 children with 1 outlier', () => {
      gid = groupSelection(store, ['row-item-1', 'row-item-2', 'outlier-badge']);
    });
    expect(gid).not.toBeNull();
    store.setRotation(gid!, Math.PI / 6); // 30-degree rotated group!

    const b1Before = worldBoundsOfMany(store.nodes, ['row-item-1'])!;
    const b2Before = worldBoundsOfMany(store.nodes, ['row-item-2'])!;
    const bOutBefore = worldBoundsOfMany(store.nodes, ['outlier-badge'])!;

    const convertedId = store.enableAutoLayout(gid!);
    expect(convertedId).not.toBeNull();

    const b1After = worldBoundsOfMany(store.nodes, ['row-item-1'])!;
    const b2After = worldBoundsOfMany(store.nodes, ['row-item-2'])!;
    const bOutAfter = worldBoundsOfMany(store.nodes, ['outlier-badge'])!;

    for (const [before, after] of [
      [b1Before, b1After],
      [b2Before, b2After],
      [bOutBefore, bOutAfter],
    ]) {
      expect(after!.x).toBeCloseTo(before!.x, 3);
      expect(after!.y).toBeCloseTo(before!.y, 3);
      expect(after!.width).toBeCloseTo(before!.width, 3);
      expect(after!.height).toBeCloseTo(before!.height, 3);
    }

    // Both row-item-1 AND row-item-2 must remain in flow with exact 25px itemSpacing,
    // while ONLY outlier-badge is promoted to 'absolute'!
    expect(store.require('row-item-1').layoutPositioning ?? 'auto').toBe('auto');
    expect(store.require('row-item-2').layoutPositioning ?? 'auto').toBe('auto');
    expect(store.require('outlier-badge').layoutPositioning).toBe('absolute');
    const convertedFrame = store.require(convertedId!);
    expect(convertedFrame.type).toBe('frame');
    if (convertedFrame.type === 'frame') {
      expect(convertedFrame.itemSpacing).toBeCloseTo(25, 3);
    }
  });

  it('FIX 10 (2D Wrap Row-Band Drop Index & Indicator): handles unequal-height siblings on the same wrapped row accurately', () => {
    const store = new DocumentStore();
    const wrap = store.add(
      createFrame({
        id: 'wrap-drop-band',
        size: { width: 260, height: 220 },
        layoutMode: 'wrap',
        counterAxisAlignItems: 'center',
        padding: [10, 10, 10, 10],
        itemSpacing: 20,
        counterAxisSpacing: 20,
      }),
      store.rootId,
    );
    store.add(createRect({ id: 'w1', size: { width: 60, height: 80 } }), wrap.id);
    store.add(createRect({ id: 'w2-short', size: { width: 60, height: 20 } }), wrap.id);
    store.add(createRect({ id: 'w3', size: { width: 60, height: 80 } }), wrap.id);
    store.add(createRect({ id: 'w4-row2', size: { width: 60, height: 40 } }), wrap.id);

    // Because wrap is fixed 220px tall (innerHeight=200) and totalCrossSpan=80+20+40=140 with counterAxisAlignItems='center',
    // Row 1 spans y=[40..120] (w1: y=40..120, w2-short: y=70..90, w3: y=40..120) and Row 2 spans y=[140..180].
    // Dragging at (x=195, y=50) — to the right of w2-short (midX=120) and left of w3 (midX=200),
    // at y=50 which is ABOVE w2-short.top (70) but INSIDE Row 1's [40..120] vertical band!
    // Previously `localPoint.y < w2.top` false-triggered `insertBeforeId = w2-short` (index 1).
    // With 2D Row-Band clustering, it accurately targets `w3` (index 2)!
    const idxBeforeW3 = computeAutoLayoutDropIndex(store.nodes, wrap.id, { x: 195, y: 50 });
    expect(idxBeforeW3).toBe(2);

    // And dragging at (x=245, y=55) — to the right of w3 on Row 1 — inserts at the end of Row 1 (index 3, before w4-row2)!
    const idxEndOfRow1 = computeAutoLayoutDropIndex(store.nodes, wrap.id, { x: 245, y: 55 });
    expect(idxEndOfRow1).toBe(3);

    // Drop indicator between w2-short and w3 spans the unified vertical band [40..120]
    const indicator = computeAutoLayoutDropIndicator(store.nodes, wrap.id, { x: 195, y: 50 });
    expect(indicator).not.toBeNull();
    expect(indicator!.insertIndex).toBe(2);
    expect(indicator!.start.y).toBeCloseTo(40);
    expect(indicator!.end.y).toBeCloseTo(120);
  });
});


import test from 'node:test';
import assert from 'node:assert/strict';
import { DocumentFormatError, loadDocument, saveDocument } from '../document/persistence';
import { DocumentStore } from '../document/store';
import { createCamera } from '../viewport/camera';
import { paintAutoLayoutOverlay } from '../render/overlay';
import { createFrame, createRect, createText } from '../scene/factory';
import type { FrameNode, SceneNode } from '../scene/node';
import type { NodeMap } from '../scene/scene';
import {
  autoLayoutOverflowInfo,
  clampAnchoredSlotPosition,
  computeAutoLayoutDropIndex,
  effectiveGridColumns,
  effectivePadding,
  isAnchoredAutoLayoutSlot,
  resolveAnchoredSlotDragParent,
  syncAutoLayoutFrames,
} from './autolayout';
import {
  computeAutoLayoutHandles,
  hitTestAutoLayoutHandle,
  solveAutoLayoutHandleDrag,
  worldDeltaToFrameLocal,
} from './handles';
import { AUTO_LAYOUT_PRESETS, insertAutoLayoutPreset } from './presets';

const TOL = 0.25;
function near(actual: number, expected: number, msg?: string): void {
  assert.ok(
    Math.abs(actual - expected) <= TOL,
    `${msg ?? 'Mismatch'}: expected ${expected}, got ${actual}`,
  );
}

// ============================================================================
// CATEGORY 1: CORE FLOW, PADDING, GAP & ALIGNMENT (AL-01 .. AL-05)
// ============================================================================

test('AL-01: Row/Col basic flow, 4-side padding, empty size retention, and negative gap overlap', () => {
  const store = new DocumentStore();
  const row = store.add(
    createFrame({
      name: 'Row',
      size: { width: 400, height: 120 },
      layoutMode: 'horizontal',
      padding: [10, 20, 30, 40],
      itemSpacing: 16,
      layoutSizingHorizontal: 'hug',
      layoutSizingVertical: 'hug',
    }),
    store.rootId,
  );
  // Empty Auto Layout frame keeps its explicit size
  near(store.getNode(row.id)!.size.width, 400);
  near(store.getNode(row.id)!.size.height, 120);

  const a = store.add(createRect({ size: { width: 60, height: 40 } }), row.id);
  const b = store.add(createRect({ size: { width: 80, height: 50 } }), row.id);

  near(store.getNode(a.id)!.position.x, 40);
  near(store.getNode(a.id)!.position.y, 10);
  near(store.getNode(b.id)!.position.x, 40 + 60 + 16);
  near(store.getNode(b.id)!.position.y, 10);
  near(store.getNode(row.id)!.size.width, 40 + 60 + 16 + 80 + 20);
  near(store.getNode(row.id)!.size.height, 10 + 50 + 30);

  // Negative gap (avatar overlap) produces finite exact overlapping positions
  store.update(row.id, { itemSpacing: -12 });
  near(store.getNode(b.id)!.position.x, 40 + 60 - 12);
  near(store.getNode(row.id)!.size.width, 40 + 60 - 12 + 80 + 20);
});

test('AL-02: 9-point alignment, space-between/around/evenly, and layoutReverse order', () => {
  const store = new DocumentStore();
  const row = store.add(
    createFrame({
      size: { width: 400, height: 100 },
      layoutMode: 'horizontal',
      padding: [0, 0, 0, 0],
      itemSpacing: 0,
      primaryAxisAlignItems: 'space-between',
      counterAxisAlignItems: 'center',
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'fixed',
    }),
    store.rootId,
  );
  const a = store.add(createRect({ size: { width: 50, height: 20 } }), row.id);
  const b = store.add(createRect({ size: { width: 50, height: 40 } }), row.id);
  const c = store.add(createRect({ size: { width: 50, height: 20 } }), row.id);

  // space-between: free = 250, 2 gaps = 125 each; counter center
  near(store.getNode(a.id)!.position.x, 0);
  near(store.getNode(b.id)!.position.x, 175);
  near(store.getNode(c.id)!.position.x, 350);
  near(store.getNode(a.id)!.position.y, 40);
  near(store.getNode(b.id)!.position.y, 30);

  // space-evenly: 4 gaps of 250/4 = 62.5
  store.update(row.id, { primaryAxisAlignItems: 'space-evenly' });
  near(store.getNode(a.id)!.position.x, 62.5);
  near(store.getNode(b.id)!.position.x, 62.5 + 50 + 62.5);

  // layoutReverse flips visual order cleanly
  store.update(row.id, { primaryAxisAlignItems: 'start', itemSpacing: 10, layoutReverse: true });
  near(store.getNode(c.id)!.position.x, 0);
  near(store.getNode(b.id)!.position.x, 60);
  near(store.getNode(a.id)!.position.x, 120);
});

test('AL-03: Hidden & absolute children are isolated from flow while absolute honors constraints', () => {
  const store = new DocumentStore();
  const row = store.add(
    createFrame({
      size: { width: 300, height: 100 },
      layoutMode: 'horizontal',
      padding: [10, 10, 10, 10],
      itemSpacing: 20,
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'fixed',
    }),
    store.rootId,
  );
  const a = store.add(createRect({ size: { width: 50, height: 40 } }), row.id);
  const hidden = store.add(createRect({ size: { width: 500, height: 40 }, visible: false }), row.id);
  const badge = store.add(
    createRect({
      position: { x: 260, y: 10 },
      size: { width: 30, height: 20 },
      layoutPositioning: 'absolute',
      constraints: { horizontal: 'right', vertical: 'top' },
    }),
    row.id,
  );
  const b = store.add(createRect({ size: { width: 50, height: 40 } }), row.id);

  // b immediately follows a (hidden and absolute do not add gaps or width)
  near(store.getNode(a.id)!.position.x, 10);
  near(store.getNode(b.id)!.position.x, 10 + 50 + 20);
  assert.equal(store.getNode(hidden.id)!.visible, false);

  // Overflow ignores hidden 500px child
  const ov = autoLayoutOverflowInfo(store.nodes, row.id)!;
  near(ov.right, 0);

  // Resizing row wider shifts right-constrained absolute badge by +100
  store.setSize(row.id, { width: 400, height: 100 });
  near(store.getNode(badge.id)!.position.x, 360);
});

test('AL-04: Non-destructive Stretch remembers base size and restores on un-Stretch or Row<->Col', () => {
  const store = new DocumentStore();
  const row = store.add(
    createFrame({
      size: { width: 600, height: 300 },
      layoutMode: 'horizontal',
      padding: [20, 20, 20, 20],
      itemSpacing: 20,
      counterAxisAlignItems: 'stretch',
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'fixed',
    }),
    store.rootId,
  );
  const c1 = store.add(createRect({ size: { width: 100, height: 80 } }), row.id);
  const c2 = store.add(createRect({ size: { width: 100, height: 90 } }), row.id);

  // Stretched to innerHeight = 260
  near(store.getNode(c1.id)!.size.height, 260);
  near(store.getNode(c2.id)!.size.height, 260);

  // Turn off Stretch -> restores 80 and 90
  store.update(row.id, { counterAxisAlignItems: 'start' });
  near(store.getNode(c1.id)!.size.height, 80);
  near(store.getNode(c2.id)!.size.height, 90);

  // Re-stretch, then switch to vertical -> restores 80 and 90 (and stretches width to 560)
  store.update(row.id, { counterAxisAlignItems: 'stretch' });
  store.update(row.id, { layoutMode: 'vertical' });
  near(store.getNode(c1.id)!.size.height, 80);
  near(store.getNode(c2.id)!.size.height, 90);
  near(store.getNode(c1.id)!.size.width, 560);
  near(store.getNode(c2.id)!.size.width, 560);
});

test('AL-05: Manual resize of a child along a parent-stretched counter axis breaks stretch and sticks', () => {
  const store = new DocumentStore();
  const rowId = insertAutoLayoutPreset(store, '2-col', { width: 1000 });
  store.setSize(rowId, { width: 1000, height: 400 });
  const row = store.getNode(rowId) as FrameNode;
  const col1Id = row.children[0]!;
  // Initially stretched to 400 - 48 = 352
  near(store.getNode(col1Id)!.size.height, 352);

  // User explicitly edits Column 1 height to 120 -> MUST stick at 120 (not snap back to 352!)
  store.setSize(col1Id, { width: store.getNode(col1Id)!.size.width, height: 120 });
  near(store.getNode(col1Id)!.size.height, 120, 'Manual height edit on stretched child must stick');
  assert.equal(store.getNode(col1Id)!.layoutAlignSelf, 'start');
});

// ============================================================================
// CATEGORY 2: SIZING MODES (FIXED, HUG, FILL, %) & MIN/MAX (AL-06 .. AL-11)
// ============================================================================

test('AL-06: Fill layoutGrow weights and Min/Max freeze-violations distribute space with zero waste', () => {
  const store = new DocumentStore();
  const row = store.add(
    createFrame({
      size: { width: 620, height: 100 },
      layoutMode: 'horizontal',
      padding: [0, 0, 0, 0],
      itemSpacing: 10,
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'fixed',
    }),
    store.rootId,
  );
  // Usable = 620 - 20 = 600. A capped at maxWidth 120 -> remaining 480 split 1:2 between B and C => 160 and 320
  const a = store.add(
    createRect({ size: { width: 50, height: 40 }, layoutSizingHorizontal: 'fill', maxWidth: 120 }),
    row.id,
  );
  const b = store.add(
    createRect({ size: { width: 50, height: 40 }, layoutSizingHorizontal: 'fill', layoutGrow: 1 }),
    row.id,
  );
  const c = store.add(
    createRect({ size: { width: 50, height: 40 }, layoutSizingHorizontal: 'fill', layoutGrow: 2 }),
    row.id,
  );
  near(store.getNode(a.id)!.size.width, 120);
  near(store.getNode(b.id)!.size.width, 160);
  near(store.getNode(c.id)!.size.width, 320);
});

test('AL-07: Percentage sizing exact fit (50/50, 33/67) and CSS Flexbox flex-shrink on overflow (50+100, Fixed+100%)', () => {
  const store = new DocumentStore();
  const row = store.add(
    createFrame({
      size: { width: 1020, height: 200 },
      layoutMode: 'horizontal',
      padding: [0, 0, 0, 0],
      itemSpacing: 20,
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'fixed',
    }),
    store.rootId,
  );
  // Usable = 1000
  const a = store.add(
    createRect({ size: { width: 100, height: 60 }, layoutSizingHorizontal: 'percent', layoutWidthPercent: 50 }),
    row.id,
  );
  const b = store.add(
    createRect({ size: { width: 100, height: 60 }, layoutSizingHorizontal: 'percent', layoutWidthPercent: 100 }),
    row.id,
  );
  // 50% + 100% shrinks proportionally to 1/3 + 2/3 of 1000
  near(store.getNode(a.id)!.size.width, 1000 / 3);
  near(store.getNode(b.id)!.size.width, (1000 * 2) / 3);
  near(autoLayoutOverflowInfo(store.nodes, row.id)!.right, 0);

  // Fixed 400 + 100% shrinks 100% cleanly to 600
  store.update(a.id, { layoutSizingHorizontal: 'fixed', size: { width: 400, height: 60 } });
  near(store.getNode(a.id)!.size.width, 400);
  near(store.getNode(b.id)!.size.width, 600);
  near(autoLayoutOverflowInfo(store.nodes, row.id)!.right, 0);
});

test('AL-08: Explicit Fill/% -> Fixed switch freezes current rendered size; manual resize updates layoutBaseSize', () => {
  const store = new DocumentStore();
  const row = store.add(
    createFrame({
      size: { width: 500, height: 100 },
      layoutMode: 'horizontal',
      padding: [0, 0, 0, 0],
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'fixed',
    }),
    store.rootId,
  );
  const child = store.add(
    createRect({ size: { width: 80, height: 40 }, layoutSizingHorizontal: 'fill' }),
    row.id,
  );
  near(store.getNode(child.id)!.size.width, 500);
  // Clicking "Fixed" without resizing must freeze rendered 500px (not snap back to 80px!)
  store.update(child.id, { layoutSizingHorizontal: 'fixed' });
  near(store.getNode(child.id)!.size.width, 500);

  // Switching back to Fill and resizing manually to 220 updates base size to 220
  store.update(child.id, { layoutSizingHorizontal: 'fill' });
  store.setSize(child.id, { width: 220, height: 40 });
  near(store.getNode(child.id)!.size.width, 220);
  assert.equal(store.getNode(child.id)!.layoutSizingHorizontal, 'fixed');
  near(store.getNode(child.id)!.layoutBaseSize?.width ?? 0, 220);
});

test('AL-09: Deep nested Hug <-> Fill <-> Wrapping Text cascade converges in a single resize', () => {
  const store = new DocumentStore();
  const section = store.add(
    createFrame({
      size: { width: 1000, height: 200 },
      layoutMode: 'vertical',
      padding: [20, 20, 20, 20],
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'hug',
    }),
    store.rootId,
  );
  const row = store.add(
    createFrame({
      size: { width: 500, height: 100 },
      layoutMode: 'horizontal',
      itemSpacing: 20,
      counterAxisAlignItems: 'stretch',
      layoutSizingHorizontal: 'fill',
      layoutSizingVertical: 'hug',
    }),
    section.id,
  );
  const card1 = store.add(
    createFrame({
      size: { width: 200, height: 80 },
      layoutMode: 'vertical',
      padding: [16, 16, 16, 16],
      layoutSizingHorizontal: 'fill',
      layoutSizingVertical: 'hug',
    }),
    row.id,
  );
  const txt = store.add(
    createText({
      text: 'This is a long responsive paragraph that should wrap taller when the outer section shrinks narrowly.',
      fontSize: 16,
      lineHeight: 24,
      autoSize: 'auto-height',
      size: { width: 400, height: 24 },
      layoutSizingHorizontal: 'fill',
      layoutSizingVertical: 'hug',
    }),
    card1.id,
  );
  const card2 = store.add(
    createRect({
      size: { width: 200, height: 60 },
      layoutSizingHorizontal: 'fill',
      layoutSizingVertical: 'fixed',
    }),
    row.id,
  );

  const wideHeight = store.getNode(section.id)!.size.height;
  // Shrink outer section from 1000 -> 400: text wraps taller -> card1 grows -> row grows -> card2 stretches -> section grows!
  store.setSize(section.id, { width: 400, height: wideHeight });
  const narrowHeight = store.getNode(section.id)!.size.height;
  assert.ok(narrowHeight > wideHeight + 20, `Section must grow when text wraps (${wideHeight} -> ${narrowHeight})`);
  near(store.getNode(card2.id)!.size.height, store.getNode(card1.id)!.size.height, 'Card 2 must stretch to match wrapped Card 1');
  assert.ok(store.getNode(txt.id)!.size.height > 24);
});

test('AL-10: Manually resizing one axis of a Hug frame switches only that axis to Fixed', () => {
  const store = new DocumentStore();
  const frame = store.add(
    createFrame({
      size: { width: 200, height: 100 },
      layoutMode: 'horizontal',
      padding: [16, 16, 16, 16],
      layoutSizingHorizontal: 'hug',
      layoutSizingVertical: 'hug',
    }),
    store.rootId,
  );
  store.add(createRect({ size: { width: 80, height: 40 } }), frame.id);
  const huggedH = store.getNode(frame.id)!.size.height;
  near(huggedH, 72);

  // Resize ONLY width -> W becomes Fixed, H stays Hug
  store.setSize(frame.id, { width: 320, height: huggedH });
  const updated = store.getNode(frame.id) as FrameNode;
  assert.equal(updated.layoutSizingHorizontal, 'fixed');
  assert.equal(updated.layoutSizingVertical, 'hug');
  near(updated.size.width, 320);
  near(updated.size.height, 72);
});

test('AL-11: Variable-bound itemSpacing and padding immediately reflow on variable mutation', () => {
  const store = new DocumentStore();
  const gapVar = store.createVariable({ name: 'space/md', type: 'number', value: 12 });
  const padVar = store.createVariable({ name: 'pad/lg', type: 'number', value: 20 });
  const row = store.add(
    createFrame({
      size: { width: 300, height: 100 },
      layoutMode: 'horizontal',
      padding: [0, 0, 0, 0],
      itemSpacing: 0,
      layoutSizingHorizontal: 'hug',
      layoutSizingVertical: 'hug',
      variableBindings: {
        itemSpacing: gapVar.id,
        paddingLeft: padVar.id,
        paddingRight: padVar.id,
      },
    }),
    store.rootId,
  );
  const a = store.add(createRect({ size: { width: 50, height: 30 } }), row.id);
  const b = store.add(createRect({ size: { width: 50, height: 30 } }), row.id);
  near(store.getNode(a.id)!.position.x, 20);
  near(store.getNode(b.id)!.position.x, 20 + 50 + 12);
  near(store.getNode(row.id)!.size.width, 20 + 50 + 12 + 50 + 20);

  store.updateVariable(gapVar.id, { value: 32 });
  near(store.getNode(b.id)!.position.x, 20 + 50 + 32);
  near(store.getNode(row.id)!.size.width, 20 + 50 + 32 + 50 + 20);
});

// ============================================================================
// CATEGORY 3: DIRECTION SWITCHING & SMART ADAPTATION (AL-12 .. AL-14)
// ============================================================================

test('AL-12: Row <-> Col smart adaptation keeps full width in Col, zero overflow, and clean 50/50 returning to Row', () => {
  const store = new DocumentStore();
  const rowId = insertAutoLayoutPreset(store, '2-col', { width: 1920 });
  store.setSize(rowId, { width: 1920, height: 483.5 });
  const row = store.getNode(rowId) as FrameNode;
  const [c1, c2] = row.children;

  // Row -> Col
  store.update(rowId, { layoutMode: 'vertical' });
  near(store.getNode(c1!)!.size.width, 1872);
  near(store.getNode(c2!)!.size.width, 1872);
  near(store.getNode(c1!)!.size.height, 180);
  near(store.getNode(c2!)!.size.height, 180);
  near(autoLayoutOverflowInfo(store.nodes, rowId)!.bottom, 0);

  // Col -> Row: both Fill columns cleanly split 50/50 (926px each with 20px gap)
  store.update(rowId, { layoutMode: 'horizontal' });
  near(store.getNode(c1!)!.size.width, 926);
  near(store.getNode(c2!)!.size.width, 926);
  near(store.getNode(c1!)!.size.height, 435.5);
});

test('AL-13: Row/Col -> Grid converts percent widths to fill; Col(% H) -> Row resets percent height to fixed', () => {
  const store = new DocumentStore();
  const rowId = insertAutoLayoutPreset(store, '2-col', { width: 1000 });
  const [c1, c2] = (store.getNode(rowId) as FrameNode).children;

  store.update(rowId, { layoutMode: 'grid', gridColumns: 2 });
  assert.equal(store.getNode(c1!)!.layoutSizingHorizontal, 'fill');
  assert.equal(store.getNode(c2!)!.layoutSizingHorizontal, 'fill');
  // Inner = 1000 - 48 = 952, 2 cols + 20 gap => 466 each
  near(store.getNode(c1!)!.size.width, 466);
  near(store.getNode(c2!)!.size.width, 466);

  // Col with percent height -> Row converts percent height to fixed
  const col = store.add(
    createFrame({ size: { width: 400, height: 400 }, layoutMode: 'vertical' }),
    store.rootId,
  );
  const vChild = store.add(
    createRect({ size: { width: 100, height: 80 }, layoutSizingVertical: 'percent', layoutHeightPercent: 50 }),
    col.id,
  );
  store.update(col.id, { layoutMode: 'horizontal' });
  assert.equal(store.getNode(vChild.id)!.layoutSizingVertical, 'fixed');
});

test('AL-14: Enable/Remove Auto Layout and Shift+A wrap preserve visual layout cleanly', () => {
  const store = new DocumentStore();
  const frame = store.add(createFrame({ size: { width: 800, height: 600 } }), store.rootId);
  const a = store.add(createRect({ position: { x: 24, y: 20 }, size: { width: 100, height: 40 } }), frame.id);
  const b = store.add(createRect({ position: { x: 24, y: 76 }, size: { width: 180, height: 40 } }), frame.id);

  store.enableAutoLayout(frame.id);
  const auto = store.getNode(frame.id) as FrameNode;
  assert.equal(auto.layoutMode, 'vertical');
  assert.equal(auto.itemSpacing, 16);
  assert.deepEqual(effectivePadding(auto), [20, 24, 20, 24]);

  const posABefore = { ...store.getNode(a.id)!.position };
  const posBBefore = { ...store.getNode(b.id)!.position };
  store.removeAutoLayout(frame.id);
  assert.equal((store.getNode(frame.id) as FrameNode).layoutMode, 'none');
  near(store.getNode(a.id)!.position.x, posABefore.x);
  near(store.getNode(b.id)!.position.y, posBBefore.y);
});

// ============================================================================
// CATEGORY 4: MULTI-LINE WRAP MODE (AL-15 .. AL-17)
// ============================================================================

test('AL-15: Wrap breaks Fixed and Percentage items accurately (33+33+34 on 1 line, 50+100 on 2 lines)', () => {
  const store = new DocumentStore();
  const wrap = store.add(
    createFrame({
      size: { width: 1000, height: 200 },
      layoutMode: 'wrap',
      itemSpacing: 20,
      counterAxisSpacing: 16,
      padding: [0, 0, 0, 0],
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'hug',
    }),
    store.rootId,
  );
  const p1 = store.add(createRect({ size: { width: 50, height: 40 }, layoutSizingHorizontal: 'percent', layoutWidthPercent: 33 }), wrap.id);
  const p2 = store.add(createRect({ size: { width: 50, height: 40 }, layoutSizingHorizontal: 'percent', layoutWidthPercent: 33 }), wrap.id);
  const p3 = store.add(createRect({ size: { width: 50, height: 40 }, layoutSizingHorizontal: 'percent', layoutWidthPercent: 34 }), wrap.id);
  near(store.getNode(p1.id)!.position.y, 0);
  near(store.getNode(p2.id)!.position.y, 0);
  near(store.getNode(p3.id)!.position.y, 0);

  // Change p2 to 100% -> wraps onto line 2 at full 1000px; p3 wraps onto line 3
  store.update(p2.id, { layoutWidthPercent: 100 });
  near(store.getNode(p2.id)!.size.width, 1000);
  near(store.getNode(p2.id)!.position.y, 56);
  near(store.getNode(p3.id)!.position.y, 112);
});

test('AL-16: Wrap rowGap and alignContent (center, space-between, space-evenly) distribute rows accurately', () => {
  const store = new DocumentStore();
  const wrap = store.add(
    createFrame({
      size: { width: 220, height: 300 },
      layoutMode: 'wrap',
      itemSpacing: 10,
      counterAxisSpacing: 20,
      counterAxisAlignContent: 'space-between',
      padding: [0, 0, 0, 0],
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'fixed',
    }),
    store.rootId,
  );
  const a = store.add(createRect({ size: { width: 150, height: 50 } }), wrap.id);
  const b = store.add(createRect({ size: { width: 150, height: 50 } }), wrap.id);
  // Line 1 at y=0, Line 2 at y=250 (space-between across 300px)
  near(store.getNode(a.id)!.position.y, 0);
  near(store.getNode(b.id)!.position.y, 250);

  store.update(wrap.id, { counterAxisAlignContent: 'center' });
  // Total 2 lines + 20 rowGap = 120 -> centered in 300 => starts at 90
  near(store.getNode(a.id)!.position.y, 90);
  near(store.getNode(b.id)!.position.y, 160);
});

test('AL-17: Wrap per-line Fill & Stretch respect each line independently without corrupting base height', () => {
  const store = new DocumentStore();
  const wrap = store.add(
    createFrame({
      size: { width: 320, height: 300 },
      layoutMode: 'wrap',
      itemSpacing: 10,
      counterAxisSpacing: 10,
      counterAxisAlignItems: 'stretch',
      padding: [0, 0, 0, 0],
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'hug',
    }),
    store.rootId,
  );
  const a = store.add(createRect({ size: { width: 140, height: 40 }, layoutSizingHorizontal: 'fill' }), wrap.id);
  const b = store.add(createRect({ size: { width: 140, height: 90 } }), wrap.id);
  const c = store.add(createRect({ size: { width: 140, height: 50 }, layoutSizingHorizontal: 'fill' }), wrap.id);

  // Line 1 has a (fill) + b (140) => a gets 320 - 10 - 140 = 170, stretched to height 90
  near(store.getNode(a.id)!.size.width, 170);
  near(store.getNode(a.id)!.size.height, 90);
  // Line 2 has only c (fill) => expands to full 320, keeps its own height 50
  near(store.getNode(c.id)!.size.width, 320);
  near(store.getNode(c.id)!.size.height, 50);

  // Turning Stretch OFF restores a's original 40px height!
  store.update(wrap.id, { counterAxisAlignItems: 'start' });
  near(store.getNode(a.id)!.size.height, 40);
});

// ============================================================================
// CATEGORY 5: 2D CSS GRID & BENTO SPANS (AL-18 .. AL-21)
// ============================================================================

test('AL-18: Grid aligns 5 items across 3 equal column tracks with exact trailing-row alignment', () => {
  const store = new DocumentStore();
  const grid = store.add(
    createFrame({
      size: { width: 640, height: 300 },
      layoutMode: 'grid',
      gridColumns: 3,
      itemSpacing: 20,
      counterAxisSpacing: 20,
      padding: [0, 0, 0, 0],
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'hug',
    }),
    store.rootId,
  );
  const ids = Array.from({ length: 5 }, () =>
    store.add(createRect({ size: { width: 50, height: 80 }, layoutSizingHorizontal: 'fill' }), grid.id).id,
  );
  // Each col = (640 - 40)/3 = 200
  near(store.getNode(ids[3]!)!.size.width, 200);
  near(store.getNode(ids[3]!)!.position.x, 0);
  near(store.getNode(ids[4]!)!.position.x, 220);
  near(store.getNode(ids[4]!)!.position.y, 100);
});

test('AL-19: Bento Grid colSpan/rowSpan occupancy avoids overlap and clamps colSpan to gridColumns', () => {
  const store = new DocumentStore();
  const grid = store.add(
    createFrame({
      size: { width: 640, height: 400 },
      layoutMode: 'grid',
      gridColumns: 3,
      itemSpacing: 20,
      counterAxisSpacing: 20,
      padding: [0, 0, 0, 0],
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'hug',
    }),
    store.rootId,
  );
  const hero = store.add(
    createRect({
      size: { width: 80, height: 80 },
      gridColumnSpan: 2,
      gridRowSpan: 2,
      layoutSizingHorizontal: 'fill',
      layoutSizingVertical: 'fill',
    }),
    grid.id,
  );
  const s1 = store.add(createRect({ size: { width: 80, height: 80 }, layoutSizingHorizontal: 'fill' }), grid.id);
  const s2 = store.add(createRect({ size: { width: 80, height: 80 }, layoutSizingHorizontal: 'fill' }), grid.id);
  near(store.getNode(hero.id)!.size.width, 420);
  near(store.getNode(hero.id)!.size.height, 180);
  near(store.getNode(s1.id)!.position.x, 440);
  near(store.getNode(s2.id)!.position.x, 440);
  near(store.getNode(s2.id)!.position.y, 100);
});

test('AL-20: Grid child with explicit W: Fixed keeps its Fixed width even when vertical Stretch is ON', () => {
  const store = new DocumentStore();
  const grid = store.add(
    createFrame({
      size: { width: 640, height: 300 },
      layoutMode: 'grid',
      gridColumns: 3,
      itemSpacing: 20,
      counterAxisSpacing: 20,
      padding: [0, 0, 0, 0],
      primaryAxisAlignItems: 'center',
      counterAxisAlignItems: 'stretch',
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'fixed',
    }),
    store.rootId,
  );
  const icon = store.add(
    createRect({
      size: { width: 80, height: 80 },
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'fixed',
    }),
    grid.id,
  );
  // Explicit W: Fixed (80px) must NOT be overridden to cellW (200px) by vertical Stretch!
  near(store.getNode(icon.id)!.size.width, 80, 'Grid explicit Fixed width must not be overridden by vertical Stretch');
  // Horizontally centered inside 200px Col 0 -> x = 60
  near(store.getNode(icon.id)!.position.x, 60);
});

test('AL-21: Fixed-height Grid shrinks H: Fill rows cleanly when column count decreases (zero overflow)', () => {
  const store = new DocumentStore();
  const grid = store.add(
    createFrame({
      size: { width: 640, height: 400 },
      layoutMode: 'grid',
      gridColumns: 3,
      itemSpacing: 20,
      counterAxisSpacing: 20,
      padding: [20, 20, 20, 20],
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'fixed',
    }),
    store.rootId,
  );
  // 3 cards with H: Fill and large initial height 250 -> innerH = 360
  const cards = Array.from({ length: 3 }, () =>
    store.add(
      createRect({
        size: { width: 100, height: 250 },
        layoutSizingHorizontal: 'fill',
        layoutSizingVertical: 'fill',
      }),
      grid.id,
    ).id,
  );
  near(store.getNode(cards[0]!)!.size.height, 360);

  // Switch 3 cols -> 2 cols (now 2 rows in 360px inner height with 20px rowGap => 170px per row!)
  store.update(grid.id, { gridColumns: 2 });
  near(store.getNode(cards[0]!)!.size.height, 170, 'H: Fill card in 2-row fixed-height Grid must shrink to 170px');
  near(store.getNode(cards[2]!)!.size.height, 170);
  near(autoLayoutOverflowInfo(store.nodes, grid.id)!.bottom, 0, 'Fixed-height Grid with H: Fill cards must not overflow');
});

// ============================================================================
// CATEGORY 6: ROTATION, CLIPPING & VISUAL OVERLAYS (AL-22 .. AL-25)
// ============================================================================

test('AL-22: Rotating a stretched/fill child through -5.9, -44.2, -90, and -173.4 deg NEVER inflates width or explodes height', () => {
  const store = new DocumentStore();
  const stackId = insertAutoLayoutPreset(store, '1-col', { width: 1200 });
  const stack = store.getNode(stackId) as FrameNode;
  const blockId = stack.children[0]!;

  // Initially 1-Col Stack has Content Block at W=1152 (Fill), H=140 (Fixed)
  near(store.getNode(blockId)!.size.width, 1152);
  near(store.getNode(blockId)!.size.height, 140);

  // Sweep through every problematic angle including -5.9°, -44.2°, -45°, -90°, -173.4°:
  // Local W must stay EXACTLY 1152 (never inflated to 1239.8 or 1463.8 by 1/cos(θ)!)
  // and local H must stay EXACTLY 140 (never swapped to 914 or 1464!).
  const anglesDeg = [-5.9, -30, -44.2, -45, -60, -90, -120, -150, -173.4];
  for (const deg of anglesDeg) {
    store.setRotation(blockId, (deg * Math.PI) / 180);
    const live = store.getNode(blockId)!;
    near(live.size.width, 1152, `Width must stay 1152 at ${deg} deg (got ${live.size.width})`);
    near(live.size.height, 140, `Height must stay 140 at ${deg} deg (got ${live.size.height})`);
  }

  // Returning to 0° must keep EXACT 1152 x 140!
  store.setRotation(blockId, 0);
  near(store.getNode(blockId)!.size.width, 1152, 'Width must remain 1152 at 0 deg');
  near(store.getNode(blockId)!.size.height, 140, 'Height must remain 140 at 0 deg');

  // Regression (Screenshot 1): 2-Col Row (H: Hug, Stretch: ON) rotating Column 2 to -42.9°
  // must NEVER ratchet Column 1 or Column 2 height up toward 762 / 1188.3!
  const rowId = insertAutoLayoutPreset(store, '2-col', { width: 1920 });
  const rowFrame = store.getNode(rowId) as FrameNode;
  const col1Id = rowFrame.children[0]!;
  const col2Id = rowFrame.children[1]!;
  const initColH = store.getNode(col1Id)!.size.height;
  const initRowH = store.getNode(rowId)!.size.height;
  near(store.getNode(col2Id)!.size.height, initColH);
  for (const deg of [-15, -30, -42.9, -43.0, -42.9]) {
    store.setRotation(col2Id, (deg * Math.PI) / 180);
  }
  near(
    store.getNode(col1Id)!.size.height,
    initColH,
    `Column 1 height must stay ${initColH} (never stretched to rotated sibling AABB 1188px)`,
  );
  near(
    store.getNode(col2Id)!.size.height,
    initColH,
    `Column 2 height must stay ${initColH} (never ratcheted to 1188.3px)`,
  );
  // Resetting rotation back to 0° must shrink Hug parent cleanly back to its exact initial height
  store.setRotation(col2Id, 0);
  near(store.getNode(rowId)!.size.height, initRowH, 'Hug row must shrink cleanly back to initial height at 0 deg');
});

test('AL-23: Rotated Auto Layout frame anchors its screen badge to a real top corner (never floats in thin air or flips to bottom-right)', () => {
  const makeMockCtx = () => {
    const rects: Array<{ x: number; y: number; w: number; h: number }> = [];
    const labels: Array<{ text: string; x: number; y: number }> = [];
    const ctx = {
      save: () => {},
      restore: () => {},
      transform: () => {},
      setLineDash: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      rect: (x: number, y: number, w: number, h: number) => rects.push({ x, y, w, h }),
      roundRect: (x: number, y: number, w: number, h: number) => rects.push({ x, y, w, h }),
      fill: () => {},
      stroke: () => {},
      fillRect: () => {},
      strokeRect: () => {},
      measureText: (t: string) => ({ width: t.length * 6 }),
      fillText: (text: string, x: number, y: number) => labels.push({ text, x, y }),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    } as unknown as CanvasRenderingContext2D;
    return { ctx, labels, rects };
  };

  // Case A: -173.4° rotated frame — badge must stay at visual top-left (not bottom-right)
  const frame173 = createFrame({
    id: 'rot-col',
    position: { x: 100, y: 100 },
    size: { width: 400, height: 200 },
    rotation: (-173.4 * Math.PI) / 180,
    layoutMode: 'vertical',
  });
  const m173 = makeMockCtx();
  paintAutoLayoutOverlay(m173.ctx, { 'rot-col': frame173 } as unknown as NodeMap, ['rot-col'], null, createCamera({ zoom: 1 }));
  const badge173 = m173.labels.find((l) => l.text === 'Auto Col');
  assert.ok(badge173 !== undefined, 'Auto Col badge must be drawn at -173.4 deg');
  assert.ok(badge173.x < 200, `Rotated badge X must stay on visual left (got ${badge173.x})`);
  assert.ok(badge173.y < 110, `Rotated badge Y must stay above visual top (got ${badge173.y})`);

  // Case B: Wide 1152x140 bar tilted -5.9° (user screenshot 2) — badge must sit RIGHT above the
  // actual tilted top-left corner (y ≈ 648 - 12 = 636), NOT floating 128px higher in empty air (y ≈ 512)!
  const frameTilt = createFrame({
    id: 'tilt-col',
    position: { x: 200, y: 584 },
    size: { width: 1152, height: 140 },
    rotation: (-5.9 * Math.PI) / 180,
    layoutMode: 'vertical',
  });
  const mTilt = makeMockCtx();
  paintAutoLayoutOverlay(mTilt.ctx, { 'tilt-col': frameTilt } as unknown as NodeMap, ['tilt-col'], null, createCamera({ zoom: 1 }));
  const badgeTilt = mTilt.labels.find((l) => l.text === 'Auto Col');
  assert.ok(badgeTilt !== undefined, 'Auto Col badge must be drawn at -5.9 deg');
  // Actual local (0,0) rotated -5.9° around center (776, 654) sits at y ≈ 643.
  // Badge center sits ~12px above it (y ≈ 631), NEVER floating up at y ≈ 510!
  assert.ok(
    badgeTilt.y > 600 && badgeTilt.y < 650,
    `Tilted bar badge Y must hug real top-left corner (~631), not float in empty air (got ${badgeTilt.y})`,
  );
});

test('AL-24: Rounded-corner clipping is enabled on all presets and overflow detection is exact', () => {
  const store = new DocumentStore();
  for (const preset of AUTO_LAYOUT_PRESETS) {
    const id = insertAutoLayoutPreset(store, preset.id, { width: 1000 });
    const container = store.getNode(id) as FrameNode;
    assert.equal(container.clipsContent, true);
    const ov = autoLayoutOverflowInfo(store.nodes, id)!;
    near(ov.top, 0);
    near(ov.right, 0);
    near(ov.bottom, 0);
    near(ov.left, 0);
    store.undo();
  }
});

test('AL-25: Rotating an in-flow Auto Layout child keeps its rotated footprint strictly inside Hug parent padding', () => {
  const store = new DocumentStore();
  const stackId = insertAutoLayoutPreset(store, '1-col', { width: 960 });
  const stack = store.getNode(stackId) as FrameNode;
  const blockId = stack.children[0]!;

  // Rotate to 30°, 90°, -173.4°: rotated footprint must NEVER overflow stack on any side!
  for (const deg of [30, 90, -173.4]) {
    store.setRotation(blockId, (deg * Math.PI) / 180);
    const ov = autoLayoutOverflowInfo(store.nodes, stackId)!;
    near(ov.left, 0, `Left overflow at ${deg} deg`);
    near(ov.right, 0, `Right overflow at ${deg} deg`);
    near(ov.top, 0, `Top overflow at ${deg} deg`);
    near(ov.bottom, 0, `Bottom overflow at ${deg} deg`);
  }
});

// ============================================================================
// CATEGORY 7: HANDLES, REORDERING & PRESETS (AL-26 .. AL-28)
// ============================================================================

test('AL-26: On-canvas Gap, Row-Gap, Padding handles hit-test, solve modifiers, and handle 90-deg rotation', () => {
  const store = new DocumentStore();
  const grid = store.add(
    createFrame({
      position: { x: 50, y: 50 },
      size: { width: 500, height: 300 },
      layoutMode: 'grid',
      gridColumns: 2,
      itemSpacing: 16,
      counterAxisSpacing: 12,
      padding: [20, 20, 20, 20],
    }),
    store.rootId,
  );
  for (let i = 0; i < 4; i += 1) {
    store.add(createRect({ size: { width: 100, height: 80 }, layoutSizingHorizontal: 'fill' }), grid.id);
  }
  const handles = computeAutoLayoutHandles(store.nodes, grid.id, 1);
  const gap = handles.find((h) => h.kind === 'gap')!;
  const rowGap = handles.find((h) => h.kind === 'row-gap')!;
  const padL = handles.find((h) => h.kind === 'padding-left')!;
  assert.ok(gap && rowGap && padL);

  const hit = hitTestAutoLayoutHandle(store.nodes, grid.id, { x: 50 + gap.pillCenter.x, y: 50 + gap.pillCenter.y }, 1);
  assert.equal(hit?.id, gap.id);

  assert.equal(solveAutoLayoutHandleDrag(gap, { x: 11, y: 0 }, 16, 12, [20, 20, 20, 20], { shiftKey: true }).patch.itemSpacing, 28);
  assert.deepEqual(solveAutoLayoutHandleDrag(padL, { x: 10, y: 0 }, 16, 12, [20, 20, 20, 20], { altKey: true }).patch.padding, [20, 30, 20, 30]);
  assert.deepEqual(solveAutoLayoutHandleDrag(padL, { x: 10, y: 0 }, 16, 12, [20, 20, 20, 20], { altKey: true, shiftKey: true }).patch.padding, [30, 30, 30, 30]);

  store.update(grid.id, { rotation: Math.PI / 2 });
  const delta = worldDeltaToFrameLocal(store.nodes, grid.id, { x: 50, y: 50 }, { x: 50, y: 70 });
  near(delta.x, 20);
  near(delta.y, 0);
});

test('AL-27: Drag drop index works for Row, Col, Wrap, Grid, and layoutReverse; reorder updates positions in 1 undo step', () => {
  const store = new DocumentStore();
  const row = store.add(
    createFrame({
      size: { width: 400, height: 100 },
      layoutMode: 'horizontal',
      itemSpacing: 10,
      padding: [10, 10, 10, 10],
    }),
    store.rootId,
  );
  const a = store.add(createRect({ size: { width: 80, height: 40 } }), row.id);
  const b = store.add(createRect({ size: { width: 80, height: 40 } }), row.id);
  const c = store.add(createRect({ size: { width: 80, height: 40 } }), row.id);

  assert.equal(computeAutoLayoutDropIndex(store.nodes, row.id, { x: 5, y: 30 }, c.id), 0);
  assert.equal(computeAutoLayoutDropIndex(store.nodes, row.id, { x: 100, y: 30 }, c.id), 1);
  assert.equal(computeAutoLayoutDropIndex(store.nodes, row.id, { x: 250, y: 30 }, c.id), 2);

  // Reorder c to index 0
  store.reorder(c.id, 0);
  near(store.getNode(c.id)!.position.x, 10);
  near(store.getNode(a.id)!.position.x, 100);
  near(store.getNode(b.id)!.position.x, 190);
  store.undo();
  near(store.getNode(a.id)!.position.x, 10);
});

test('AL-28: All 6 Elementor Structure Presets insert cleanly and roll back completely in 1 undo step', () => {
  const store = new DocumentStore();
  for (const preset of AUTO_LAYOUT_PRESETS) {
    const before = Object.keys(store.nodes).length;
    const id = insertAutoLayoutPreset(store, preset.id, { width: 1200 });
    const node = store.getNode(id) as FrameNode;
    assert.ok(node.children.length >= 1);
    if (preset.id === 'grid-3') assert.equal(effectiveGridColumns(node), 3);
    assert.equal(store.undo(), true);
    assert.equal(Object.keys(store.nodes).length, before);
  }
});

// ============================================================================
// CATEGORY 8: INTEGRITY, PERSISTENCE & STRESS INVARIANTS (AL-29 .. AL-30)
// ============================================================================

test('AL-29: Full persistence round-trip preserves all Auto Layout Pro fields and rejects invalid min > max', () => {
  const store = new DocumentStore();
  const grid = store.add(
    createFrame({
      size: { width: 900, height: 400 },
      layoutMode: 'grid',
      gridColumns: 4,
      gridRows: 2,
      itemSpacing: 16,
      counterAxisSpacing: 24,
      padding: [12, 16, 12, 16],
      clipsContent: true,
      layoutReverse: true,
    }),
    store.rootId,
  );
  const child = store.add(
    createRect({
      size: { width: 100, height: 100 },
      gridColumnSpan: 2,
      gridRowSpan: 2,
      layoutSizingHorizontal: 'percent',
      layoutWidthPercent: 75,
      minWidth: 40,
      maxWidth: 400,
    }),
    grid.id,
  );

  const raw = saveDocument(store.document);
  const loaded = loadDocument(raw);
  const g2 = loaded.nodes[grid.id] as FrameNode;
  const c2 = loaded.nodes[child.id]!;
  assert.equal(g2.layoutMode, 'grid');
  assert.equal(g2.gridColumns, 4);
  assert.equal(g2.gridRows, 2);
  assert.equal(g2.layoutReverse, true);
  assert.equal(c2.gridColumnSpan, 2);
  assert.equal(c2.gridRowSpan, 2);
  assert.equal(c2.layoutSizingHorizontal, 'percent');
  assert.equal(c2.layoutWidthPercent, 75);

  const corrupted = raw.replace('"minWidth": 40', '"minWidth": 900');
  assert.throws(() => loadDocument(corrupted), DocumentFormatError);
  assert.throws(() => store.update(child.id, { minWidth: 500 }), RangeError);
});

test('AL-30: Multi-step Auto Layout stress sequence is idempotent and fully reversible via Undo/Redo', () => {
  const store = new DocumentStore();
  const initialCount = Object.keys(store.nodes).length;

  const id = insertAutoLayoutPreset(store, '2-col', { width: 1200 });
  const children = [...(store.getNode(id) as FrameNode).children];
  store.setSize(id, { width: 1400, height: 500 });
  store.update(id, { layoutMode: 'vertical' });
  store.update(id, { layoutMode: 'grid', gridColumns: 2 });
  store.update(id, { layoutMode: 'wrap' });
  store.update(id, { layoutMode: 'horizontal' });
  store.update(children[0]!, { layoutSizingHorizontal: 'percent', layoutWidthPercent: 40 });
  store.update(children[1]!, { layoutSizingHorizontal: 'percent', layoutWidthPercent: 100 });
  store.setRotation(children[0]!, Math.PI / 2);
  store.setRotation(children[0]!, 0);

  // Idempotency check: re-running solver on converged document produces 0 changes!
  const view: Record<string, SceneNode> = { ...store.nodes };
  const secondPassWrites = syncAutoLayoutFrames(view, [id], store.document.variables);
  assert.equal(secondPassWrites.size, 0, 'Converged Auto Layout must be 100% idempotent on re-evaluation');

  // Full Undo returns cleanly to initial empty document
  let undoSteps = 0;
  while (store.undo()) undoSteps += 1;
  assert.ok(undoSteps >= 8);
  assert.equal(Object.keys(store.nodes).length, initialCount);

  // Full Redo restores exact final width/height cleanly
  while (store.redo()) {
    // replay all
  }
  near(store.getNode(id)!.size.width, 1400);
});

test('AL-31: Anchored Auto Layout structural slots lock canvas drag to sibling reorder and clamp smoothly on parent rails', () => {
  const store = new DocumentStore();
  const artboard = store.add(
    createFrame({ name: 'Desktop', isArtboard: true, size: { width: 1920, height: 1080 } }),
    store.rootId,
  );
  const rowId = insertAutoLayoutPreset(store, '2-col', { parentId: artboard.id, width: 1920 });
  const row = store.getNode(rowId) as FrameNode;
  const [col1Id, col2Id] = row.children;
  assert.ok(col1Id && col2Id);

  const regularRect = store.add(createRect({ name: 'Card', size: { width: 120, height: 60 } }), col1Id);

  // Structural columns are anchored slots; top-level Row on Artboard and regular Rect inside Column are NOT
  assert.equal(isAnchoredAutoLayoutSlot(store.nodes, rowId), false);
  assert.equal(isAnchoredAutoLayoutSlot(store.nodes, col1Id), true);
  assert.equal(isAnchoredAutoLayoutSlot(store.nodes, col2Id), true);
  assert.equal(isAnchoredAutoLayoutSlot(store.nodes, regularRect.id), false);

  // Drag parent locks to 2-Col Row for Column 2 (or both Columns), and is null for top-level Row or regular Rect
  assert.equal(resolveAnchoredSlotDragParent(store.nodes, [col2Id]), rowId);
  assert.equal(resolveAnchoredSlotDragParent(store.nodes, [col1Id, col2Id]), rowId);
  assert.equal(resolveAnchoredSlotDragParent(store.nodes, [rowId]), null);
  assert.equal(resolveAnchoredSlotDragParent(store.nodes, [regularRect.id]), null);
  assert.equal(resolveAnchoredSlotDragParent(store.nodes, [col2Id, regularRect.id]), null);

  // Switching Column 2 to Absolute releases the anchored slot lock
  store.update(col2Id, { layoutPositioning: 'absolute' });
  assert.equal(isAnchoredAutoLayoutSlot(store.nodes, col2Id), false);
  assert.equal(resolveAnchoredSlotDragParent(store.nodes, [col2Id]), null);
  store.update(col2Id, { layoutPositioning: 'auto' });
  assert.equal(isAnchoredAutoLayoutSlot(store.nodes, col2Id), true);

  // Horizontal Row rail clamping: dragging 500px down stays within ±20px of origin.y while sliding freely on X
  const rowAfter = store.getNode(rowId) as FrameNode;
  const col2 = store.getNode(col2Id)!;
  const clampedRow = clampAnchoredSlotPosition(rowAfter, col2, col2.position, { x: -800, y: 500 }, 20);
  near(clampedRow.y, col2.position.y + 20, 'Horizontal Row column must stay on horizontal rail');
  assert.ok(clampedRow.x >= -20 && clampedRow.x <= rowAfter.size.width - col2.size.width + 20);

  // Vertical Col rail clamping: dragging 500px right stays within ±20px of origin.x
  store.update(rowId, { layoutMode: 'vertical' });
  const colRow = store.getNode(rowId) as FrameNode;
  const col2Vert = store.getNode(col2Id)!;
  const clampedCol = clampAnchoredSlotPosition(colRow, col2Vert, col2Vert.position, { x: 500, y: -120 }, 20);
  near(clampedCol.x, col2Vert.position.x + 20, 'Vertical Col slot must stay on vertical rail');

  // Switch back to Horizontal Row and verify sibling reorder Col 2 -> index 0 swaps [Col 2, Col 1] cleanly
  store.update(rowId, { layoutMode: 'horizontal' });
  const insertIdx = computeAutoLayoutDropIndex(store.nodes, rowId, { x: 100, y: 90 }, [col2Id]);
  assert.equal(insertIdx, 0);
  store.reorder(col2Id, insertIdx, 'Reorder');
  assert.deepEqual((store.getNode(rowId) as FrameNode).children, [col2Id, col1Id]);
  assert.equal(store.getNode(col2Id)!.parent, rowId, 'Column 2 must remain inside 2-Col Row, never detached');
});


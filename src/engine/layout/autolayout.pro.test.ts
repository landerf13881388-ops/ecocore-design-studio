import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDocument, saveDocument } from '../document/persistence';
import { DocumentStore } from '../document/store';
import { createFrame, createRect } from '../scene/factory';
import type { FrameNode } from '../scene/node';
import {
  AUTO_LAYOUT_PRESETS,
  insertAutoLayoutPreset,
} from './presets';
import {
  computeAutoLayoutHandles,
  hitTestAutoLayoutHandle,
  solveAutoLayoutHandleDrag,
  worldDeltaToFrameLocal,
} from './handles';
import {
  effectiveGridColumnSpan,
  effectiveGridColumns,
  effectiveGridRowSpan,
  effectivePadding,
} from './autolayout';

function makeStore(): DocumentStore {
  return new DocumentStore();
}

test('2D CSS Grid aligns 5 items in 3 columns cleanly without stretching trailing row', () => {
  const store = makeStore();
  const grid = store.add(
    createFrame({
      name: 'Grid 3x',
      size: { width: 680, height: 400 },
      layoutMode: 'grid',
      gridColumns: 3,
      itemSpacing: 20,
      counterAxisSpacing: 16,
      padding: [20, 20, 20, 20],
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'hug',
    }),
    store.rootId,
  );

  // Inner width = 680 - 40 = 640; 3 columns with 2 gaps of 20 => each col = (640 - 40) / 3 = 200
  const ids = Array.from({ length: 5 }, (_, i) =>
    store.add(
      createRect({
        name: `Card ${i + 1}`,
        size: { width: 100, height: 100 },
        layoutSizingHorizontal: 'fill',
      }),
      grid.id,
    ).id,
  );

  const cards = ids.map((id) => store.getNode(id)!);
  // Row 1: Col 0, 1, 2
  assert.ok(Math.abs(cards[0]!.size.width - 200) < 0.01);
  assert.ok(Math.abs(cards[1]!.size.width - 200) < 0.01);
  assert.ok(Math.abs(cards[2]!.size.width - 200) < 0.01);
  assert.ok(Math.abs(cards[0]!.position.x - 20) < 0.01);
  assert.ok(Math.abs(cards[1]!.position.x - 240) < 0.01);
  assert.ok(Math.abs(cards[2]!.position.x - 460) < 0.01);

  // Row 2: Trailing 2 items stay strictly aligned to Col 0 and Col 1 (width 200, NOT 50% / 310)
  assert.ok(Math.abs(cards[3]!.size.width - 200) < 0.01);
  assert.ok(Math.abs(cards[4]!.size.width - 200) < 0.01);
  assert.ok(Math.abs(cards[3]!.position.x - 20) < 0.01);
  assert.ok(Math.abs(cards[4]!.position.x - 240) < 0.01);
  assert.ok(Math.abs(cards[3]!.position.y - 136) < 0.01); // 20 + 100 + 16

  // Hug height = 20 (top) + 100 (row1) + 16 (rowGap) + 100 (row2) + 20 (bottom) = 256
  const updatedGrid = store.getNode(grid.id) as FrameNode;
  assert.ok(Math.abs(updatedGrid.size.height - 256) < 0.01);
});

test('Bento Grid supports gridColumnSpan and gridRowSpan with accurate occupancy auto-placement', () => {
  const store = makeStore();
  const grid = store.add(
    createFrame({
      name: 'Bento',
      size: { width: 680, height: 500 },
      layoutMode: 'grid',
      gridColumns: 3,
      itemSpacing: 20,
      counterAxisSpacing: 20,
      padding: [20, 20, 20, 20],
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'hug',
    }),
    store.rootId,
  );

  // Col width = (640 - 40) / 3 = 200. Span 2 width = 200*2 + 20 = 420.
  const hero = store.add(
    createRect({
      name: 'Hero',
      size: { width: 100, height: 100 },
      gridColumnSpan: 2,
      gridRowSpan: 2,
      layoutSizingHorizontal: 'fill',
      layoutSizingVertical: 'fill',
    }),
    grid.id,
  );
  const sideTop = store.add(
    createRect({ name: 'Side Top', size: { width: 100, height: 100 }, layoutSizingHorizontal: 'fill' }),
    grid.id,
  );
  const sideBottom = store.add(
    createRect({ name: 'Side Bottom', size: { width: 100, height: 100 }, layoutSizingHorizontal: 'fill' }),
    grid.id,
  );

  const heroNode = store.getNode(hero.id)!;
  const topNode = store.getNode(sideTop.id)!;
  const botNode = store.getNode(sideBottom.id)!;

  assert.ok(Math.abs(heroNode.size.width - 420) < 0.01);
  assert.ok(Math.abs(heroNode.size.height - 220) < 0.01); // 100 + 20 + 100
  assert.ok(Math.abs(heroNode.position.x - 20) < 0.01);
  assert.ok(Math.abs(heroNode.position.y - 20) < 0.01);

  // Side Top goes to Col 2, Row 0
  assert.ok(Math.abs(topNode.position.x - 460) < 0.01);
  assert.ok(Math.abs(topNode.position.y - 20) < 0.01);
  assert.ok(Math.abs(topNode.size.width - 200) < 0.01);

  // Side Bottom goes to Col 2, Row 1 (skips occupied cols 0..1 of Row 1)
  assert.ok(Math.abs(botNode.position.x - 460) < 0.01);
  assert.ok(Math.abs(botNode.position.y - 140) < 0.01);
});

test('Percentage sizing subtracts inter-item gaps so 50%+50% and 33%+67% fit with zero overflow', () => {
  const store = makeStore();
  const row = store.add(
    createFrame({
      name: 'Row 50/50',
      size: { width: 1000, height: 240 },
      layoutMode: 'horizontal',
      itemSpacing: 20,
      padding: [0, 0, 0, 0],
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'fixed',
    }),
    store.rootId,
  );

  const c1 = store.add(
    createRect({
      name: 'Left 50%',
      size: { width: 100, height: 100 },
      layoutSizingHorizontal: 'percent',
      layoutWidthPercent: 50,
    }),
    row.id,
  );
  const c2 = store.add(
    createRect({
      name: 'Right 50%',
      size: { width: 100, height: 100 },
      layoutSizingHorizontal: 'percent',
      layoutWidthPercent: 50,
    }),
    row.id,
  );

  // Usable width = 1000 - 20 = 980 -> each 50% = 490, total = 490 + 20 + 490 = 1000
  assert.ok(Math.abs(store.getNode(c1.id)!.size.width - 490) < 0.01);
  assert.ok(Math.abs(store.getNode(c2.id)!.size.width - 490) < 0.01);
  assert.ok(Math.abs(store.getNode(c2.id)!.position.x - 510) < 0.01);

  // Switch to 33% / 67%
  store.update(c1.id, { layoutWidthPercent: 33 });
  store.update(c2.id, { layoutWidthPercent: 67 });
  const w1 = store.getNode(c1.id)!.size.width;
  const w2 = store.getNode(c2.id)!.size.width;
  assert.ok(Math.abs(w1 + w2 + 20 - 1000) < 0.1);
  assert.ok(Math.abs(w1 - 980 * 0.33) < 0.1);
  assert.ok(Math.abs(w2 - 980 * 0.67) < 0.1);
});

test('Percentage sizing works on vertical column primary axis and counter axis', () => {
  const store = makeStore();
  const col = store.add(
    createFrame({
      name: 'Col',
      size: { width: 400, height: 520 },
      layoutMode: 'vertical',
      itemSpacing: 20,
      padding: [0, 0, 0, 0],
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'fixed',
    }),
    store.rootId,
  );

  const a = store.add(
    createRect({
      name: 'Top 40%',
      size: { width: 100, height: 50 },
      layoutSizingHorizontal: 'percent',
      layoutWidthPercent: 50,
      layoutSizingVertical: 'percent',
      layoutHeightPercent: 40,
    }),
    col.id,
  );
  const b = store.add(
    createRect({
      name: 'Bottom 60%',
      size: { width: 100, height: 50 },
      layoutSizingVertical: 'percent',
      layoutHeightPercent: 60,
    }),
    col.id,
  );

  // Usable height = 520 - 20 = 500 -> 40% = 200, 60% = 300; counter width 50% of 400 = 200
  assert.ok(Math.abs(store.getNode(a.id)!.size.height - 200) < 0.01);
  assert.ok(Math.abs(store.getNode(b.id)!.size.height - 300) < 0.01);
  assert.ok(Math.abs(store.getNode(a.id)!.size.width - 200) < 0.01);
});

test('Phase 1.1 smart defaults preserve real frame padding without baking trailing whitespace, and Shift+A wrap uses 0 padding', () => {
  const store = makeStore();
  // Frame with children placed at (32, 24) inside a large 800x600 frame
  const frame = store.add(
    createFrame({
      name: 'Card',
      size: { width: 800, height: 600 },
    }),
    store.rootId,
  );
  store.add(createRect({ name: 'A', position: { x: 32, y: 24 }, size: { width: 120, height: 60 } }), frame.id);
  store.add(createRect({ name: 'B', position: { x: 172, y: 24 }, size: { width: 120, height: 60 } }), frame.id);

  store.enableAutoLayout(frame.id);
  const updated = store.getNode(frame.id) as FrameNode;
  assert.equal(updated.layoutMode, 'horizontal');
  // Top=24, Left=32, and excessive right (508) / bottom (516) mirror left/top instead of baking huge whitespace
  assert.deepEqual(effectivePadding(updated), [24, 32, 24, 32]);
  assert.equal(updated.itemSpacing, 20);

  // Empty frame keeps comfortable 16px default padding
  const emptyFrame = store.add(createFrame({ name: 'Empty', size: { width: 300, height: 200 } }), store.rootId);
  store.enableAutoLayout(emptyFrame.id, { layoutMode: 'grid' });
  const emptyUpdated = store.getNode(emptyFrame.id) as FrameNode;
  assert.equal(emptyUpdated.layoutMode, 'grid');
  assert.equal(effectiveGridColumns(emptyUpdated), 3);
  assert.deepEqual(effectivePadding(emptyUpdated), [16, 16, 16, 16]);

  // Multi-select wrapInAutoLayout (Shift+A) uses [0, 0, 0, 0] padding (Figma parity)
  const r1 = store.add(createRect({ name: 'R1', position: { x: 100, y: 100 }, size: { width: 80, height: 40 } }), store.rootId);
  const r2 = store.add(createRect({ name: 'R2', position: { x: 200, y: 100 }, size: { width: 80, height: 40 } }), store.rootId);
  const wrappedId = store.wrapInAutoLayout([r1.id, r2.id]);
  assert.ok(wrappedId !== null);
  const wrappedNode = store.getNode(wrappedId!) as FrameNode | undefined;
  assert.ok(wrappedNode !== undefined && wrappedNode.type === 'frame');
  assert.deepEqual(effectivePadding(wrappedNode), [0, 0, 0, 0]);
});

test('Elementor Structure Presets insert cleanly, undo in 1 step, and survive save/load persistence', () => {
  const store = makeStore();
  for (const preset of AUTO_LAYOUT_PRESETS) {
    const beforeCount = Object.keys(store.document.nodes).length;
    const id = insertAutoLayoutPreset(store, preset.id, { width: 1000 });
    const node = store.getNode(id) as FrameNode | undefined;
    assert.ok(node !== undefined, `Preset ${preset.id} should create a frame`);
    assert.ok(node.children.length >= 1, `Preset ${preset.id} should create child slots`);

    if (preset.id === 'boxed-section') {
      const inner = store.getNode(node.children[0]!) as FrameNode;
      assert.equal(inner.maxWidth, 1200);
    }
    if (preset.id === 'grid-3') {
      assert.equal(node.layoutMode, 'grid');
      assert.equal(effectiveGridColumns(node), 3);
      const firstCard = store.getNode(node.children[0]!)!;
      assert.equal(effectiveGridColumnSpan(firstCard, 3), 1);
      assert.equal(effectiveGridRowSpan(firstCard), 1);
    }

    // Persistence round-trip with new grid & percent fields
    const serialized = saveDocument(store.document);
    const reloaded = loadDocument(serialized);
    const reloadedFrame = reloaded.nodes[id] as FrameNode | undefined;
    assert.ok(reloadedFrame !== undefined);
    assert.equal(reloadedFrame.layoutMode, node.layoutMode);

    // Undo in a single transaction
    assert.equal(store.undo(), true);
    assert.equal(Object.keys(store.document.nodes).length, beforeCount);
  }
});

test('On-canvas Auto Layout handles hit-test and solve Gap, Row-Gap, Padding, Alt symmetric, Shift+Alt uniform, and Shift 4px snap', () => {
  const store = makeStore();
  const grid = store.add(
    createFrame({
      name: 'Interactive Grid',
      position: { x: 100, y: 50 },
      size: { width: 500, height: 340 },
      layoutMode: 'grid',
      gridColumns: 2,
      itemSpacing: 16,
      counterAxisSpacing: 12,
      padding: [20, 24, 20, 24],
    }),
    store.rootId,
  );
  for (let i = 0; i < 4; i += 1) {
    store.add(
      createRect({
        name: `Cell ${i + 1}`,
        size: { width: 100, height: 80 },
        layoutSizingHorizontal: 'fill',
      }),
      grid.id,
    );
  }

  const handles = computeAutoLayoutHandles(store.document.nodes, grid.id, 1);
  const gapHandle = handles.find((h) => h.kind === 'gap');
  const rowGapHandle = handles.find((h) => h.kind === 'row-gap');
  const padLeft = handles.find((h) => h.kind === 'padding-left');
  const padTop = handles.find((h) => h.kind === 'padding-top');

  assert.ok(gapHandle !== undefined, 'Grid must produce horizontal column gap handle');
  assert.ok(rowGapHandle !== undefined, 'Grid must produce vertical row gap handle');
  assert.ok(padLeft !== undefined && padTop !== undefined, 'Grid must produce padding edge handles');

  // Hit-test gap pill in world space
  const hit = hitTestAutoLayoutHandle(
    store.document.nodes,
    grid.id,
    { x: 100 + gapHandle.pillCenter.x, y: 50 + gapHandle.pillCenter.y },
    1,
  );
  assert.equal(hit?.id, gapHandle.id);

  // Gap drag + Shift 4px snap
  const gapDrag = solveAutoLayoutHandleDrag(gapHandle, { x: 11, y: 0 }, 16, 12, [20, 24, 20, 24], {
    shiftKey: true,
  });
  assert.equal(gapDrag.patch.itemSpacing, 28); // 16 + 11 = 27 -> snaps to 28
  assert.equal(gapDrag.hudLabel, 'Gap: 28px');

  // Row gap drag
  const rowDrag = solveAutoLayoutHandleDrag(rowGapHandle, { x: 0, y: 8 }, 16, 12, [20, 24, 20, 24]);
  assert.equal(rowDrag.patch.counterAxisSpacing, 20);
  assert.equal(rowDrag.hudLabel, 'Row gap: 20px');

  // Alt symmetric padding L/R
  const symPad = solveAutoLayoutHandleDrag(padLeft, { x: 10, y: 0 }, 16, 12, [20, 24, 20, 24], {
    altKey: true,
  });
  assert.deepEqual(symPad.patch.padding, [20, 34, 20, 34]);
  assert.equal(symPad.hudLabel, 'Padding L/R: 34px');

  // Shift+Alt uniform padding on all 4 sides
  const uniPad = solveAutoLayoutHandleDrag(padTop, { x: 0, y: 12 }, 16, 12, [20, 24, 20, 24], {
    altKey: true,
    shiftKey: true,
  });
  assert.deepEqual(uniPad.patch.padding, [32, 32, 32, 32]);
  assert.equal(uniPad.hudLabel, 'Padding: 32px');

  // worldDeltaToFrameLocal preserves 90deg (PI/2 rad) rotated delta
  store.update(grid.id, { rotation: Math.PI / 2 });
  const localDelta = worldDeltaToFrameLocal(
    store.document.nodes,
    grid.id,
    { x: 100, y: 50 },
    { x: 100, y: 70 },
  );
  assert.ok(Math.abs(localDelta.x - 20) < 0.01);
  assert.ok(Math.abs(localDelta.y) < 0.01);
});

test('Regression (Screenshot 1): Row Stretch remembers base height so Row->Col and un-Stretch restore height with zero overflow and full-width columns', () => {
  const store = makeStore();
  const rowId = insertAutoLayoutPreset(store, '2-col', { width: 1920 });
  const row = store.getNode(rowId) as FrameNode;
  assert.equal(row.layoutMode, 'horizontal');
  assert.equal(row.children.length, 2);

  // Resize container to 1920 x 483.5 (exact user scenario): Stretch expands columns to H = 435.5 while preserving baseHeight = 180
  store.setSize(rowId, { width: 1920, height: 483.5 });
  const c1Stretched = store.getNode(row.children[0]!)!;
  const c2Stretched = store.getNode(row.children[1]!)!;
  assert.ok(Math.abs(c1Stretched.size.height - 435.5) < 0.1);
  assert.ok(Math.abs(c2Stretched.size.height - 435.5) < 0.1);
  assert.equal(c1Stretched.layoutBaseSize?.height, 180);

  // Turning Stretch OFF in Row mode cleanly restores original 180px height
  store.update(rowId, { counterAxisAlignItems: 'start' });
  assert.ok(Math.abs(store.getNode(row.children[0]!)!.size.height - 180) < 0.1);
  assert.ok(Math.abs(store.getNode(row.children[1]!)!.size.height - 180) < 0.1);

  // Re-enable Stretch (re-stretches to 435.5), then switch Row -> Col
  store.update(rowId, { counterAxisAlignItems: 'stretch' });
  assert.ok(Math.abs(store.getNode(row.children[0]!)!.size.height - 435.5) < 0.1);

  store.update(rowId, { layoutMode: 'vertical' });
  const c1Col = store.getNode(row.children[0]!)!;
  const c2Col = store.getNode(row.children[1]!)!;
  // Both columns must restore H=180 (total 24+180+20+180+24 = 428 <= 483.5, zero overflow!)
  assert.ok(Math.abs(c1Col.size.height - 180) < 0.1);
  assert.ok(Math.abs(c2Col.size.height - 180) < 0.1);
  // Both columns must convert from 50% width -> fill and span full inner width (1920 - 48 = 1872)
  assert.equal(c1Col.layoutSizingHorizontal, 'fill');
  assert.equal(c2Col.layoutSizingHorizontal, 'fill');
  assert.ok(Math.abs(c1Col.size.width - 1872) < 0.1);
  assert.ok(Math.abs(c2Col.size.width - 1872) < 0.1);
  assert.ok(c2Col.position.y + c2Col.size.height <= 483.5 + 0.1);
});

test('Regression (Screenshot 2): Percentage flex-shrink prevents 50%+100% overflow in Row and Wrap breaks lines cleanly', () => {
  const store = makeStore();
  const rowId = insertAutoLayoutPreset(store, '2-col', { width: 1920 });
  const row = store.getNode(rowId) as FrameNode;
  const [c1Id, c2Id] = row.children;
  assert.ok(c1Id && c2Id);

  // Set Column 2 from 50% -> 100% inside 1920px Row (padding 24, gap 20 => inner 1872, usable 1852)
  store.update(c2Id, { layoutWidthPercent: 100 });
  const c1 = store.getNode(c1Id)!;
  const c2 = store.getNode(c2Id)!;

  // CSS Flexbox flex-shrink resolves 50% + 100% -> 1/3 + 2/3 of 1852px with ZERO overflow!
  assert.ok(Math.abs(c1.size.width - 1852 / 3) < 0.2);
  assert.ok(Math.abs(c2.size.width - (1852 * 2) / 3) < 0.2);
  assert.ok(Math.abs(c2.position.x + c2.size.width - (1920 - 24)) < 0.2);

  // In Wrap mode, 50% + 100% wraps Column 2 cleanly onto Line 2 at full 100% inner width (1872px)
  store.update(rowId, { layoutMode: 'wrap' });
  const c1Wrap = store.getNode(c1Id)!;
  const c2Wrap = store.getNode(c2Id)!;
  assert.ok(Math.abs(c1Wrap.size.width - 936) < 0.2);
  assert.ok(Math.abs(c2Wrap.size.width - 1872) < 0.2);
  assert.ok(c2Wrap.position.y > c1Wrap.position.y + c1Wrap.size.height);

  // In Wrap mode, 33% + 33% + 34% (sum = 100%) fits cleanly on 1 single line with gap=20!
  const wrap3 = store.add(
    createFrame({
      name: 'Wrap 33/33/34',
      size: { width: 1000, height: 200 },
      layoutMode: 'wrap',
      itemSpacing: 20,
      padding: [0, 0, 0, 0],
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'hug',
    }),
    store.rootId,
  );
  const a = store.add(createRect({ size: { width: 100, height: 60 }, layoutSizingHorizontal: 'percent', layoutWidthPercent: 33 }), wrap3.id);
  const b = store.add(createRect({ size: { width: 100, height: 60 }, layoutSizingHorizontal: 'percent', layoutWidthPercent: 33 }), wrap3.id);
  const c = store.add(createRect({ size: { width: 100, height: 60 }, layoutSizingHorizontal: 'percent', layoutWidthPercent: 34 }), wrap3.id);
  assert.equal(store.getNode(a.id)!.position.y, 0);
  assert.equal(store.getNode(b.id)!.position.y, 0);
  assert.equal(store.getNode(c.id)!.position.y, 0);
  assert.ok(
    Math.abs(
      store.getNode(a.id)!.size.width +
        store.getNode(b.id)!.size.width +
        store.getNode(c.id)!.size.width +
        40 -
        1000,
    ) < 0.2,
  );
});

test('Regression (Screenshot 3): Structure presets enable clipsContent so rounded corners clip children cleanly', () => {
  const store = makeStore();
  for (const preset of AUTO_LAYOUT_PRESETS) {
    const id = insertAutoLayoutPreset(store, preset.id, { width: 1000 });
    const container = store.getNode(id) as FrameNode;
    assert.equal(container.clipsContent, true, `Preset ${preset.id} container must clip rounded corners`);
    for (const childId of container.children) {
      const child = store.getNode(childId);
      if (child?.type === 'frame') {
        assert.equal(child.clipsContent, true, `Preset ${preset.id} child frame must clip content`);
      }
    }
  }
});


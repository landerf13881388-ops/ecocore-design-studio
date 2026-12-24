import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyToPoint,
  computeAncestorsToExpand,
  computeAncestorSelectedSet,
  createFrame,
  createGroup,
  createRect,
  DocumentStore,
  escapeSelectionStep,
  flattenLayerTree,
  groupSelection,
  matrixEquals,
  mergeAdditiveMarquee,
  nextDrillTarget,
  normalizeAdditiveSelection,
  placeRows,
  resetIdCounter,
  resolveCanvasClickSelection,
  resolveCanvasDoubleClickTarget,
  resolveCanvasPressTarget,
  resolveCrossParentDropTarget,
  ungroupSelection,
  worldBounds,
  worldMatrix,
} from '../index';

let store: DocumentStore;

beforeEach(() => {
  resetIdCounter(0);
  store = new DocumentStore();
});

describe('v61.0 principled Group engine', () => {
  it('places a newly grouped block at the topmost selected z-index (never sinking front layers behind middle ones)', () => {
    store.add(createFrame({ id: 'ab', isArtboard: true, size: { width: 800, height: 600 } }), store.rootId);
    store.add(createRect({ id: 'back', position: { x: 10, y: 10 } }), 'ab');
    store.add(createRect({ id: 'mid', position: { x: 40, y: 40 } }), 'ab');
    store.add(createRect({ id: 'front', position: { x: 80, y: 80 } }), 'ab');

    let gid: string | null = null;
    store.transact('Group', () => {
      gid = groupSelection(store, ['back', 'front']);
    });
    expect(gid).not.toBeNull();
    // `mid` stays behind the new group; `front` does NOT drop behind `mid`.
    expect(store.require('ab').children).toEqual(['mid', gid]);
    expect(store.require(gid!).children).toEqual(['back', 'front']);
  });

  it('scales group children proportionally via store.setSize (fixing Inspector W/H snap-back) in one undo step', () => {
    store.add(createFrame({ id: 'ab', isArtboard: true, size: { width: 800, height: 600 } }), store.rootId);
    store.add(createRect({ id: 'a', position: { x: 100, y: 100 }, size: { width: 100, height: 50 } }), 'ab');
    store.add(createRect({ id: 'b', position: { x: 250, y: 150 }, size: { width: 50, height: 50 } }), 'ab');
    let gid: string | null = null;
    store.transact('Group', () => {
      gid = groupSelection(store, ['a', 'b']);
    });
    if (gid === null) throw new Error('Group missing');

    // Original group spans x: 100..300 (w=200), y: 100..200 (h=100).
    expect(store.require(gid).size.width).toBeCloseTo(200, 3);
    expect(store.require(gid).size.height).toBeCloseTo(100, 3);

    const depthBefore = store.getHistory().depth;
    store.setSize(gid, { width: 400, height: 200 }, 'Resize');

    expect(store.require(gid).size.width).toBeCloseTo(400, 2);
    expect(store.require(gid).size.height).toBeCloseTo(200, 2);
    expect(store.require(gid).position.x).toBeCloseTo(100, 2);
    expect(store.require(gid).position.y).toBeCloseTo(100, 2);
    expect(store.require('a').size.width).toBeCloseTo(200, 2);
    expect(store.require('a').size.height).toBeCloseTo(100, 2);
    expect(store.require('b').size.width).toBeCloseTo(100, 2);
    expect(store.require('b').size.height).toBeCloseTo(100, 2);
    expect(store.getHistory().depth).toBe(depthBefore + 1);

    // Single Undo restores everything cleanly.
    expect(store.undo()).toBe(true);
    expect(store.require(gid).size.width).toBeCloseTo(200, 2);
    expect(store.require('a').size.width).toBeCloseTo(100, 2);
  });

  it('auto-dissolves a group when its last child is deleted or moved out, and Undo restores both', () => {
    store.add(createFrame({ id: 'ab', isArtboard: true, size: { width: 800, height: 600 } }), store.rootId);
    store.add(createRect({ id: 'a', position: { x: 40, y: 50 } }), 'ab');
    store.add(createRect({ id: 'b', position: { x: 200, y: 150 } }), 'ab');
    let gid: string | null = null;
    store.transact('Group', () => {
      gid = groupSelection(store, ['a', 'b']);
    });
    if (gid === null) throw new Error('Group missing');

    // Deleting one child shrinks the group (still 1 child left).
    store.remove('b', 'Delete');
    expect(store.getNode(gid)).toBeDefined();
    expect(store.require(gid).children).toEqual(['a']);

    // Deleting the last remaining child auto-dissolves the emptied group in one transaction.
    const depthBefore = store.getHistory().depth;
    store.remove('a', 'Delete');
    expect(store.getNode('a')).toBeUndefined();
    expect(store.getNode(gid)).toBeUndefined();
    expect(store.require('ab').children).toEqual([]);
    expect(store.getHistory().depth).toBe(depthBefore + 1);

    // Undo brings back BOTH the group and its child.
    expect(store.undo()).toBe(true);
    expect(store.getNode(gid)).toBeDefined();
    expect(store.getNode('a')).toBeDefined();
    expect(store.require(gid).children).toEqual(['a']);

    // Dragging the last child OUT of the group also auto-dissolves the group while keeping exact world coords!
    const worldBefore = worldBounds(store.nodes, 'a');
    store.transact('Move layers', () => {
      placeRows(store, 'ab', ['a'], 0, 'Move layers');
    });
    expect(store.getNode(gid)).toBeUndefined();
    expect(store.require('a').parent).toBe('ab');
    expect(worldBounds(store.nodes, 'a')).toEqual(worldBefore);
  });

  it('cascades empty-group auto-dissolution upward through nested groups without dissolving fresh empty groups', () => {
    store.add(createFrame({ id: 'ab', isArtboard: true, size: { width: 800, height: 600 } }), store.rootId);
    // Fresh empty group created directly must NOT be dissolved.
    store.add(createGroup({ id: 'fresh-empty' }), 'ab');
    expect(store.getNode('fresh-empty')).toBeDefined();

    // Nested groups: outer -> inner -> leaf
    store.add(createGroup({ id: 'outer' }), 'ab');
    store.add(createGroup({ id: 'inner' }), 'outer');
    store.add(createRect({ id: 'leaf', position: { x: 20, y: 20 } }), 'inner');
    expect(store.require('outer').children).toEqual(['inner']);
    expect(store.require('inner').children).toEqual(['leaf']);

    // Deleting `leaf` empties `inner`, which empties `outer` — both dissolve atomically!
    const depthBefore = store.getHistory().depth;
    store.remove('leaf', 'Delete');
    expect(store.getNode('leaf')).toBeUndefined();
    expect(store.getNode('inner')).toBeUndefined();
    expect(store.getNode('outer')).toBeUndefined();
    expect(store.getNode('fresh-empty')).toBeDefined();
    expect(store.getHistory().depth).toBe(depthBefore + 1);

    // Undo restores the entire nested chain!
    expect(store.undo()).toBe(true);
    expect(store.require('outer').children).toEqual(['inner']);
    expect(store.require('inner').children).toEqual(['leaf']);
  });

  it('preserves exact world transforms when ungrouping a rotated group', () => {
    store.add(createFrame({ id: 'ab', isArtboard: true, size: { width: 800, height: 600 } }), store.rootId);
    store.add(createRect({ id: 'a', position: { x: 100, y: 100 }, size: { width: 80, height: 40 }, rotation: 0.25 }), 'ab');
    store.add(createRect({ id: 'b', position: { x: 240, y: 160 }, size: { width: 60, height: 60 }, rotation: -0.4 }), 'ab');
    let gid: string | null = null;
    store.transact('Group', () => {
      gid = groupSelection(store, ['a', 'b']);
    });
    if (gid === null) throw new Error('Group missing');

    // Rotate the group 37 degrees.
    store.setRotation(gid, 0.65, 'Rotate');
    const beforeA = worldMatrix(store.nodes, 'a');
    const beforeB = worldMatrix(store.nodes, 'b');
    const centerABefore = applyToPoint(beforeA, { x: 40, y: 20 });

    let released: string[] = [];
    store.transact('Ungroup', () => {
      released = ungroupSelection(store, [gid!]);
    });
    expect(released).toEqual(['a', 'b']);
    expect(store.getNode(gid)).toBeUndefined();
    expect(matrixEquals(worldMatrix(store.nodes, 'a'), beforeA, 1e-4)).toBe(true);
    expect(matrixEquals(worldMatrix(store.nodes, 'b'), beforeB, 1e-4)).toBe(true);
    const centerAAfter = applyToPoint(worldMatrix(store.nodes, 'a'), { x: 40, y: 20 });
    expect(centerAAfter.x).toBeCloseTo(centerABefore.x, 3);
    expect(centerAAfter.y).toBeCloseTo(centerABefore.y, 3);
  });

  it('bumps store.structureVersion on structural/metadata writes but NOT on pure geometry drags', () => {
    store.add(createFrame({ id: 'ab', isArtboard: true, size: { width: 800, height: 600 } }), store.rootId);
    store.add(createRect({ id: 'a', position: { x: 10, y: 10 } }), 'ab');
    store.add(createRect({ id: 'b', position: { x: 150, y: 10 } }), 'ab');

    const v0 = store.structureVersion;
    // Pure geometry moves/rotations/resizes must NOT bump structureVersion.
    store.setPosition('a', { x: 20, y: 30 }, 'Move');
    store.setPositions([['a', { x: 40, y: 50 }], ['b', { x: 180, y: 20 }]], 'Move');
    store.setRotation('a', 0.5, 'Rotate');
    store.setSize('a', { width: 120, height: 90 }, 'Resize');
    expect(store.structureVersion).toBe(v0);

    // Inner-artboard reorder MUST bump structureVersion!
    store.reorder('a', 1, 'Reorder');
    expect(store.structureVersion).toBe(v0 + 1);

    // Rename, lock, visibility MUST bump structureVersion!
    const v1 = store.structureVersion;
    store.setName('a', 'Hero Card');
    expect(store.structureVersion).toBe(v1 + 1);
    store.setLocked('a', true);
    expect(store.structureVersion).toBe(v1 + 2);
    store.setVisible('a', false);
    expect(store.structureVersion).toBe(v1 + 3);

    // Undo of structural change MUST bump structureVersion!
    const v2 = store.structureVersion;
    store.undo();
    expect(store.structureVersion).toBe(v2 + 1);
  });
});

describe('v61.0 pure selection, group drill-in, and cross-parent drop engine', () => {
  function seedNestedGroups(): void {
    store.add(createFrame({ id: 'ab', isArtboard: true, size: { width: 800, height: 600 } }), store.rootId);
    store.add(createGroup({ id: 'g1', name: 'Outer Group' }), 'ab');
    store.add(createGroup({ id: 'g2', name: 'Inner Group' }), 'g1');
    store.add(createRect({ id: 'r1', name: 'Rect 1', position: { x: 20, y: 20 } }), 'g2');
    store.add(createRect({ id: 'r2', name: 'Rect 2', position: { x: 140, y: 20 } }), 'g2');
    store.add(createRect({ id: 'solo', name: 'Solo', position: { x: 350, y: 20 } }), 'ab');
  }

  it('drills step-by-step G1 -> G2 -> child on double-click and allows sibling switching inside G2', () => {
    seedNestedGroups();
    // Bare click hits r1 -> selects outermost g1.
    expect(
      resolveCanvasClickSelection(store.nodes, [], 'r1', {
        shiftKey: false,
        deepKey: false,
        redirected: false,
        topHitId: 'r1',
      }),
    ).toEqual(['g1']);

    // First double-click while g1 selected -> drills ONE level to g2.
    expect(nextDrillTarget(store.nodes, ['g1'], 'r1')).toBe('g2');
    expect(resolveCanvasDoubleClickTarget(store.nodes, ['g1'], 'r1', ['r1', 'ab'])).toBe('g2');

    // Second double-click while g2 selected -> drills ONE level to r1.
    expect(resolveCanvasDoubleClickTarget(store.nodes, ['g2'], 'r1', ['r1', 'ab'])).toBe('r1');

    // Plain click on sibling r2 while r1 is selected -> selects r2 directly (stays inside g2!).
    expect(
      resolveCanvasClickSelection(store.nodes, ['r1'], 'r2', {
        shiftKey: false,
        deepKey: false,
        redirected: false,
        topHitId: 'r2',
      }),
    ).toEqual(['r2']);

    // Re-clicking r2 does NOT accidentally bounce back out to g1!
    expect(
      resolveCanvasClickSelection(store.nodes, ['r2'], 'r2', {
        shiftKey: false,
        deepKey: false,
        redirected: false,
        topHitId: 'r2',
      }),
    ).toEqual(['r2']);
  });

  it('handles Ctrl/Cmd+Click direct deep-select and Shift+Click group-aware multi-select', () => {
    seedNestedGroups();
    // Ctrl/Cmd+Click directly selects leaf r1 even from empty selection.
    expect(
      resolveCanvasClickSelection(store.nodes, [], 'r1', {
        shiftKey: false,
        deepKey: true,
        redirected: false,
        topHitId: 'r1',
      }),
    ).toEqual(['r1']);
    expect(
      resolveCanvasPressTarget(store.nodes, [], 'r1', { shiftKey: false, deepKey: true }).pressTarget,
    ).toBe('r1');

    // Shift+Click on r1 while `solo` is selected adds outermost Group `g1` (NOT raw leaf `r1`!).
    expect(
      resolveCanvasClickSelection(store.nodes, ['solo'], 'r1', {
        shiftKey: true,
        deepKey: false,
        redirected: false,
        topHitId: 'r1',
      }),
    ).toEqual(['solo', 'g1']);

    // Shift+Click on sibling r2 while r1 is selected adds sibling r2!
    expect(
      resolveCanvasClickSelection(store.nodes, ['r1'], 'r2', {
        shiftKey: true,
        deepKey: false,
        redirected: false,
        topHitId: 'r2',
      }),
    ).toEqual(['r1', 'r2']);
  });

  it('prevents ancestor+descendant conflicts on additive toggle and supports Escape climb for multi-select', () => {
    seedNestedGroups();
    // Adding g2 while r1 is selected drops r1 and keeps g2.
    expect(normalizeAdditiveSelection(store.nodes, ['r1', 'solo'], 'g2')).toEqual(['solo', 'g2']);
    // Adding r1 while g1 is selected refines g1 -> r1.
    expect(normalizeAdditiveSelection(store.nodes, ['g1', 'solo'], 'r1')).toEqual(['solo', 'r1']);

    // Escape from multi-selected siblings [r1, r2] climbs to their shared parent g2!
    expect(escapeSelectionStep(store.nodes, store.rootId, ['r1', 'r2'])).toEqual(['g2']);
    expect(escapeSelectionStep(store.nodes, store.rootId, ['g2'])).toEqual(['g1']);
    expect(escapeSelectionStep(store.nodes, store.rootId, ['g1'])).toEqual(['ab']);
    expect(escapeSelectionStep(store.nodes, store.rootId, ['ab'])).toEqual([]);

    // Shift+Marquee merges without wiping prior selection!
    expect(mergeAdditiveMarquee(store.nodes, store.rootId, ['solo'], ['g1'])).toEqual(['solo', 'g1']);
  });

  it('resolves cross-parent drag-and-drop into, out of, and across containers while blocking invalid drops', () => {
    seedNestedGroups();
    // Dragging r1 OUT of g2 to sit visually ABOVE `solo` (child of `ab`).
    const outDrop = resolveCrossParentDropTarget(store.nodes, store.rootId, ['r1'], 'solo', 'above');
    expect(outDrop).not.toBeNull();
    expect(outDrop!.parentId).toBe('ab');
    // `ab` has ['g1', 'solo']; visually above `solo` (index 1) -> insert at index 2 (front-most).
    expect(outDrop!.toIndex).toBe(2);

    // Dragging `solo` INTO `g2`.
    const intoDrop = resolveCrossParentDropTarget(store.nodes, store.rootId, ['solo'], 'g2', 'into');
    expect(intoDrop).not.toBeNull();
    expect(intoDrop!.parentId).toBe('g2');
    expect(intoDrop!.toIndex).toBe(2);

    // Cyclic drop (dragging g1 into its own descendant g2) MUST be blocked!
    expect(resolveCrossParentDropTarget(store.nodes, store.rootId, ['g1'], 'g2', 'into')).toBeNull();
    expect(resolveCrossParentDropTarget(store.nodes, store.rootId, ['g1'], 'r1', 'above')).toBeNull();

    // Artboard cannot drop inside a group or frame!
    expect(resolveCrossParentDropTarget(store.nodes, store.rootId, ['ab'], 'g1', 'into')).toBeNull();
    expect(resolveCrossParentDropTarget(store.nodes, store.rootId, ['ab'], 'solo', 'above')).toBeNull();
  });

  it('flattens a 2,000-layer nested document in under 25ms and computes auto-expand + ancestor tint accurately', () => {
    store.transact('Seed 2000 layers', () => {
      const ab = store.add(createFrame({ id: 'ab', name: 'Main Board', isArtboard: true }), store.rootId);
      for (let g = 0; g < 100; g += 1) {
        const grp = store.add(createGroup({ id: `grp-${g}`, name: `Group ${g}` }), ab.id);
        for (let i = 0; i < 19; i += 1) {
          store.add(createRect({ id: `r-${g}-${i}`, name: `Card ${g}-${i}` }), grp.id);
        }
      }
    });

    const collapsed = new Set<string>(['grp-50']);
    const start = performance.now();
    const tree = flattenLayerTree(store.nodes, store.rootId, collapsed, '');
    const elapsed = performance.now() - start;

    expect(tree.totalLayerCount).toBe(2001); // 1 artboard + 100 groups + 1900 rects
    // grp-50 is collapsed, so its 19 children are hidden from artboardRows.
    expect(tree.artboardRows.length).toBe(2001 - 19);
    expect(elapsed).toBeLessThan(25);

    // Auto-expand reveals collapsed grp-50 when its child is selected on canvas.
    expect(computeAncestorsToExpand(store.nodes, store.rootId, collapsed, ['r-50-3'])).toEqual([
      'grp-50',
    ]);
    // Ancestor selected set highlights all 19 children when grp-50 is selected.
    const tinted = computeAncestorSelectedSet(store.nodes, ['grp-50']);
    expect(tinted.size).toBe(19);
    expect(tinted.has('r-50-0')).toBe(true);

    // Search filter finds matching leaf + keeps ancestor breadcrumbs visible.
    const filtered = flattenLayerTree(store.nodes, store.rootId, collapsed, 'Card 50-3');
    expect(filtered.artboardRows.map((r) => r.id)).toEqual(['ab', 'grp-50', 'r-50-3']);
    expect(filtered.artboardRows[0]!.searchMatch).toBe(false);
    expect(filtered.artboardRows[2]!.searchMatch).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import {
  createRect,
  createGroup,
  groupSelection,
  DocumentStore,
  inferAutoLayoutFromChildren,
} from '../index';

/**
 * Regression tests for the user-reported v53.3 claims.
 * Claim 1: Shift+A direction detection was wrong for stacked layers with
 *          different widths ("horizontal with zero gap").
 * Claim 2: Shift+A on a Group shifted content by 16px.
 * The expectations pin the corrected Figma-like behavior.
 */
describe('v53.4 user-reported claim fixes — pinned regressions', () => {
  it('CLAIM 1: two stacked layers with different widths → should infer VERTICAL, actual HORIZONTAL', () => {
    const store = new DocumentStore();
    // Two layers stacked vertically, touching (zero gap), very different widths.
    store.add(
      createRect({ id: 'wide', size: { width: 400, height: 80 }, position: { x: 0, y: 0 } }),
      store.rootId,
    );
    store.add(
      createRect({ id: 'narrow', size: { width: 100, height: 80 }, position: { x: 0, y: 80 } }),
      store.rootId,
    );

    const inferred = inferAutoLayoutFromChildren(store.nodes, ['wide', 'narrow']);
    // Figma-correct expectation: stacked vertically → 'vertical'
    // Actual v53.3 behavior: center-spread X (150) >= center-spread Y (80) → 'horizontal'
    expect(inferred.layoutMode).toBe('vertical');
    // And the gap in the wrong horizontal mode collapses to 0 (negative gap clamped)
    expect(inferred.itemSpacing).toBe(0);
  });

  it('CLAIM 2: Shift+A on a Group must not move the content (Figma keeps it in place)', () => {
    const store = new DocumentStore();
    store.add(
      createRect({ id: 'ga', size: { width: 80, height: 40 }, position: { x: 100, y: 100 } }),
      store.rootId,
    );
    store.add(
      createRect({ id: 'gb', size: { width: 80, height: 40 }, position: { x: 100, y: 160 } }),
      store.rootId,
    );

    const groupId = groupSelection(store, ['ga', 'gb']);
    expect(groupId).not.toBeNull();

    // Absolute bounds before conversion (children are group-local after
    // groupSelection, so resolve through the parent chain).
    const absOf = (id: string): { x: number; y: number } => {
      const node = store.require(id);
      const parentId = node.parent ?? store.rootId;
      if (parentId === store.rootId) return { ...node.position };
      const parent = store.require(parentId);
      return { x: parent.position.x + node.position.x, y: parent.position.y + node.position.y };
    };
    const beforeA = absOf('ga');
    const beforeB = absOf('gb');

    const wrapperId = store.enableAutoLayout(groupId!);
    expect(wrapperId).not.toBeNull();

    // After the group→container conversion the children are re-parented into
    // the wrapper. Compute their ABSOLUTE positions via the parent chain.
    const abs = (id: string): { x: number; y: number } => {
      const node = store.require(id);
      const parentId = node.parent ?? store.rootId;
      const parent = store.require(parentId);
      const isRoot = parentId === store.rootId;
      const px = isRoot ? 0 : parent.position.x;
      const py = isRoot ? 0 : parent.position.y;
      return { x: px + node.position.x, y: py + node.position.y };
    };

    const afterA = abs('ga');
    const afterB = abs('gb');
    // Figma-correct expectation: content stays visually in place (±0.5px)
    expect(Math.abs(afterA.x - beforeA.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(afterA.y - beforeA.y)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(afterB.x - beforeB.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(afterB.y - beforeB.y)).toBeLessThanOrEqual(0.5);
  });
});

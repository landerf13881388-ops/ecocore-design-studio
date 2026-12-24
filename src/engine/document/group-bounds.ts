import { applyToPoint, transformRect } from '../math/matrix';
import type { Vec2 } from '../math/vec2';
import { union, type Rect } from '../math/rect';
import type { Size } from '../scene/node';
import type { NodeId } from '../scene/ids';
import { localMatrix, localRect, type NodeMap } from '../scene/scene';
import type { SceneNode } from '../scene/node';

/**
 * Groups hug their content.
 *
 * A group's stored `position`/`size` box is derived state, never an
 * independent property: it is rewritten to the tight box of the visible
 * content whenever the document changes around it. This is what makes the
 * rest of the editor treat groups like Figma does — the rotate pivot, the
 * Inspector numbers, cross-frame moves and multi-select outlines all read
 * the stored box and are therefore always correct.
 *
 * Rewriting the box shifts the group's local origin, so every child is
 * compensated by the same amount in the group's local space; the two
 * translations cancel exactly and nothing moves on screen. See
 * `computeGroupBoundsWrite` for the algebra.
 */

/** Box rewrites smaller than this are treated as already in sync. */
const BOX_EPSILON = 1e-6;

/**
 * Content bounds of a group, in the group's own local space. `null` when the
 * group holds no visible content. Nested groups contribute their content
 * (recursively) rather than their possibly stale stored box, so one pass is
 * self-sufficient regardless of evaluation order.
 */
export function groupContentLocalBounds(nodes: NodeMap, groupId: NodeId): Rect | null {
  const group = nodes[groupId];
  if (group === undefined || group.type !== 'group') return null;
  let result: Rect | null = null;
  for (const childId of group.children) {
    const child = nodes[childId];
    if (child === undefined || !child.visible) continue;
    if (child.type === 'group') {
      const inner = groupContentLocalBounds(nodes, childId);
      if (inner === null) continue;
      const inGroup = transformRect(localMatrix(child), inner);
      result = result === null ? inGroup : union(result, inGroup);
      continue;
    }
    const inGroup = transformRect(localMatrix(child), localRect(child));
    result = result === null ? inGroup : union(result, inGroup);
  }
  return result;
}

/** The box rewrite computed for one group, including child compensation. */
export interface GroupBoundsWrite {
  readonly groupId: NodeId;
  readonly position: Vec2;
  readonly size: Size;
  /** Child id → its compensated position in the group's new local space. */
  readonly childPositions: ReadonlyMap<NodeId, Vec2>;
}

/**
 * Computes the tight-box rewrite for one group against `nodes` (which may
 * already contain earlier writes of the same pass). Returns `null` when the
 * stored box already hugs the content, or when there is no visible content
 * to derive a box from.
 *
 * Algebra of the rewrite: the group maps a local point `q` to parent space
 * as `c + R(q − c) + p` (centre `c = size/2`, rotation `R`, translation
 * `p = position`). The new box must (a) equal the content AABB in local
 * space and (b) keep the content's world centre: with the new centre
 * `C = oldLocalMatrix(content.centre)` and `c' = newSize/2`, the translation
 * parameter becomes `p' = C − c'`. Substituting both into the map shows the
 * composed transform is unchanged for every child shifted by `−content.min`
 * in local space — the exact, rotation-independent compensation.
 */
export function computeGroupBoundsWrite(
  nodes: NodeMap,
  groupId: NodeId,
): GroupBoundsWrite | null {
  const group = nodes[groupId];
  if (group === undefined || group.type !== 'group' || group.parent === null) return null;
  const content = groupContentLocalBounds(nodes, groupId);
  if (content === null) return null;
  const size: Size = { width: content.width, height: content.height };
  if (!(size.width > BOX_EPSILON) || !(size.height > BOX_EPSILON)) return null;
  const centre = applyToPoint(localMatrix(group), {
    x: content.x + content.width / 2,
    y: content.y + content.height / 2,
  });
  const position: Vec2 = { x: centre.x - size.width / 2, y: centre.y - size.height / 2 };
  if (
    Math.abs(position.x - group.position.x) <= BOX_EPSILON &&
    Math.abs(position.y - group.position.y) <= BOX_EPSILON &&
    Math.abs(size.width - group.size.width) <= BOX_EPSILON &&
    Math.abs(size.height - group.size.height) <= BOX_EPSILON
  ) {
    return null;
  }
  const childPositions = new Map<NodeId, Vec2>();
  for (const childId of group.children) {
    const child = nodes[childId];
    if (child === undefined) continue;
    childPositions.set(childId, {
      x: child.position.x - content.x,
      y: child.position.y - content.y,
    });
  }
  return { groupId, position, size, childPositions };
}

/**
 * Group ancestors to resync for a set of changed seeds, deepest first. Each
 * seed contributes its parent chain (a moved or resized child changes every
 * containing group's content), and a seed that is itself a group is included
 * so its own box follows its content. Seeds may reference removed ids: pass
 * the pre-removal parent as `parentId` so the group that lost a child still
 * resyncs.
 */
export function collectAffectedGroups(
  nodes: NodeMap,
  seeds: ReadonlyArray<{ readonly id: NodeId; readonly parentId: NodeId | null }>,
): NodeId[] {
  const groups = new Set<NodeId>();
  const walkUp = (start: NodeId | null): void => {
    let current = start;
    const guard = new Set<NodeId>();
    while (current !== null && !guard.has(current)) {
      guard.add(current);
      const node = nodes[current];
      if (node === undefined) break;
      // The document root is a group node but not a content box to sync.
      if (node.type === 'group' && node.parent !== null) groups.add(current);
      current = node.parent;
    }
  };
  for (const seed of seeds) {
    const node = nodes[seed.id];
    if (node !== undefined && node.type === 'group') walkUp(seed.id);
    walkUp(seed.parentId);
  }
  const depthOf = (id: NodeId): number => {
    let depth = 0;
    let current = nodes[id]?.parent ?? null;
    while (current !== null) {
      depth += 1;
      current = nodes[current]?.parent ?? null;
    }
    return depth;
  };
  return [...groups].sort((a, b) => depthOf(b) - depthOf(a));
}

/**
 * Applies one group-bounds rewrite to a mutable node view, returning the
 * history writes it produced. Instance roots get their `position` tagged as
 * an explicit override, mirroring `DocumentStore.update`, so a later source
 * edit cannot stomp the compensation.
 */
export function applyGroupBoundsWrite(
  view: Record<NodeId, SceneNode>,
  write: GroupBoundsWrite,
): Array<[NodeId, SceneNode]> {
  const writes: Array<[NodeId, SceneNode]> = [];
  const group = view[write.groupId];
  if (group !== undefined) {
    const next = { ...group, position: write.position, size: write.size } as SceneNode;
    view[write.groupId] = next;
    writes.push([write.groupId, next]);
  }
  for (const [childId, position] of write.childPositions) {
    const child = view[childId];
    if (child === undefined) continue;
    const next = { ...child, position } as SceneNode;
    if (child.instanceId !== undefined) {
      (next as { instanceOverrideKeys?: readonly string[] }).instanceOverrideKeys = [
        ...new Set([...(child.instanceOverrideKeys ?? []), 'position']),
      ].sort();
    }
    view[childId] = next;
    writes.push([childId, next]);
  }
  return writes;
}

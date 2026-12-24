import { collectScaleLeaves } from '../input/multiresize';
import {
  captureObbLeafSnapshots,
  computeSelectionObb,
  obbLocalToWorld,
  solveObbMultiResize,
  type ObbScaleResult,
} from '../input/obb';
import { MIN_RESIZE_SIZE, worldRotation } from '../input/resize';
import { createGroup } from '../scene/factory';
import type { NodeId } from '../scene/ids';
import { isContainer, type Size } from '../scene/node';
import type { NodeMap } from '../scene/scene';
import {
  ancestorsOf,
  descendantsOf,
  pathToRoot,
  topLevelIds,
} from '../scene/scene';
import type { DocumentStore, NodePatch } from './store';

/**
 * Nearest group ancestor of a node, or `null`. Frames and artboards do not
 * count, and neither does the document root (itself a group node, but never
 * a user-selectable parent): the click-again and Escape hierarchy walks treat
 * ordinary groups — and only those — as the selectable parent level, matching
 * how the canvas hit test treats groups as transparent.
 */
export function nearestGroupAncestor(nodes: NodeMap, id: NodeId): NodeId | null {
  for (const ancestor of ancestorsOf(nodes, id)) {
    const node = nodes[ancestor];
    if (node?.type === 'group' && node.parent !== null) return ancestor;
  }
  return null;
}

/**
 * The outermost selectable group ancestor of a node, or `null` — the group a
 * bare canvas click selects (Figma's first click), skipping frames and
 * artboards and never returning the document root. For nested groups the
 * outermost level wins: G1 containing G2 containing a rect resolves to G1.
 */
export function topLevelGroupAncestor(nodes: NodeMap, id: NodeId): NodeId | null {
  let top: NodeId | null = null;
  for (const ancestor of ancestorsOf(nodes, id)) {
    const node = nodes[ancestor];
    if (node?.type === 'group' && node.parent !== null) top = ancestor;
  }
  return top;
}

/**
 * Returns the nearest common container for a selection of roots. The root
 * document group is a valid result: cross-artboard grouping therefore moves
 * selected content to the document root while preserving its world transform.
 */
export function commonParentForSelection(
  nodes: DocumentStore['nodes'],
  ids: readonly NodeId[],
): NodeId | null {
  if (ids.length === 0) return null;
  const first = nodes[ids[0] ?? ''];
  if (first === undefined || first.parent === null) return null;

  const candidates = [first.parent, ...ancestorsOf(nodes, first.parent)];
  for (const candidate of candidates) {
    const parent = nodes[candidate];
    if (
      parent !== undefined &&
      isContainer(parent) &&
      ids.every((id) => {
        const node = nodes[id];
        return node !== undefined && ancestorsOf(nodes, id).includes(candidate);
      })
    ) {
      return candidate;
    }
  }
  return null;
}

function branchUnder(
  nodes: DocumentStore['nodes'],
  id: NodeId,
  parentId: NodeId,
): NodeId | null {
  const path = pathToRoot(nodes, id);
  const parentIndex = path.indexOf(parentId);
  return parentIndex === -1 ? null : path[parentIndex + 1] ?? null;
}

/**
 * Computes the insertion index for a new Group under `parentId` so the Group
 * lands at the TOPMOST selected member's z-index (Figma / Sketch standard).
 *
 * Inserting immediately after `Math.max(...indexes)` BEFORE moving the selected
 * branches into the Group guarantees that once those branches leave `parentId`,
 * the new Group occupies the exact front-most slot its highest member held —
 * never dropping a front layer behind unselected layers between them.
 */
function insertionIndex(
  nodes: DocumentStore['nodes'],
  parentId: NodeId,
  ids: readonly NodeId[],
): number {
  const parent = nodes[parentId];
  if (parent === undefined) return 0;
  const branches = new Set<NodeId>();
  for (const id of ids) {
    const branch = branchUnder(nodes, id, parentId);
    if (branch !== null) branches.add(branch);
  }
  const indexes = parent.children
    .map((id, index) => (branches.has(id) ? index : -1))
    .filter((index) => index >= 0);
  return indexes.length === 0 ? parent.children.length : Math.max(...indexes) + 1;
}

function paintOrder(nodes: DocumentStore['nodes'], parentId: NodeId): Map<NodeId, number> {
  return new Map(descendantsOf(nodes, parentId).map((id, index) => [id, index]));
}

/**
 * Groups selection roots into one new group. The caller owns the transaction;
 * this function deliberately performs no history boundary of its own, so App
 * can keep Group as exactly one Undo entry.
 *
 * Every selected root is reparented through DocumentStore.move(), which maps
 * its world centre and rotation into the new group's space. This matters when
 * the roots came from different frames or rotated parents.
 */
export function groupSelection(
  store: DocumentStore,
  selection: readonly NodeId[],
  name = 'Group',
): NodeId | null {
  const roots = topLevelIds(store.nodes, selection);
  if (roots.length < 2) return null;
  const parentId = commonParentForSelection(store.nodes, roots);
  if (parentId === null) return null;

  const order = paintOrder(store.nodes, parentId);
  const ordered = [...roots].sort(
    (a, b) => (order.get(a) ?? Number.MAX_SAFE_INTEGER) - (order.get(b) ?? Number.MAX_SAFE_INTEGER),
  );
  const index = insertionIndex(store.nodes, parentId, ordered);
  const group = store.add(
    createGroup({ name }),
    parentId,
    index,
    'Group',
  );
  for (const [childIndex, id] of ordered.entries()) {
    store.move(id, group.id, childIndex, 'Group');
  }
  return group.id;
}

/**
 * Ungroups selected group roots and returns the released child ids in paint
 * order. Children are moved to the group's parent before the empty group is
 * removed, so their world transforms and sibling order remain stable.
 */
export function ungroupSelection(
  store: DocumentStore,
  selection: readonly NodeId[],
): NodeId[] {
  const groups = topLevelIds(store.nodes, selection).filter(
    (id) => store.nodes[id]?.type === 'group',
  );
  const released: NodeId[] = [];
  for (const groupId of groups) {
    const group = store.nodes[groupId];
    if (group === undefined || group.parent === null) continue;
    const parentId = group.parent;
    const children = [...group.children];
    const groupIndex = store.nodes[parentId]?.children.indexOf(groupId) ?? -1;
    if (groupIndex === -1) continue;

    for (const [offset, childId] of children.entries()) {
      store.move(childId, parentId, groupIndex + offset, 'Ungroup');
      released.push(childId);
    }
    // The group is empty now (and may still exist until transaction commit).
    if (store.getNode(groupId) !== undefined) {
      store.remove(groupId, 'Ungroup');
    }
  }
  return released;
}

/**
 * Resizes a Group to `targetSize` by scaling all of its descendant leaves in
 * the Group's own oriented coordinate frame, anchored at its top-left (`nw`)
 * corner — matching Figma's Inspector W/H group resize semantics.
 *
 * Returns `true` when children were scaled; returns `false` if the group has
 * no scalable content (caller can fall back to writing the stored box).
 */
export function scaleGroupToSize(
  store: DocumentStore,
  groupId: NodeId,
  targetSize: Size,
  label = 'Resize',
): boolean {
  const nodes = store.nodes;
  const group = nodes[groupId];
  if (group === undefined || group.type !== 'group' || group.parent === null) {
    return false;
  }
  const leaves = collectScaleLeaves(nodes, [groupId]);
  if (leaves.length === 0) return false;

  const groupRot = worldRotation(nodes, groupId);
  const obb0 = computeSelectionObb(nodes, leaves, groupRot);
  if (obb0 === null || obb0.width <= 1e-6 || obb0.height <= 1e-6) return false;

  const nextW = Math.max(MIN_RESIZE_SIZE, targetSize.width);
  const nextH = Math.max(MIN_RESIZE_SIZE, targetSize.height);
  if (Math.abs(nextW - obb0.width) <= 1e-6 && Math.abs(nextH - obb0.height) <= 1e-6) {
    return true;
  }

  const scaleX = nextW / obb0.width;
  const scaleY = nextH / obb0.height;
  // Anchor at the Group's top-left corner (`nw`) in its oriented local frame so
  // editing W or H in the Inspector keeps X/Y pinned in place.
  const anchorLocal = { x: -obb0.width / 2, y: -obb0.height / 2 };
  const anchorWorld = obbLocalToWorld(obb0, anchorLocal);
  const nextCenterLocal = {
    x: anchorLocal.x + (0 - anchorLocal.x) * scaleX,
    y: anchorLocal.y + (0 - anchorLocal.y) * scaleY,
  };
  const scale: ObbScaleResult = {
    scaleX,
    scaleY,
    anchorWorld,
    rotation: obb0.rotation,
    obb: {
      center: obbLocalToWorld(obb0, nextCenterLocal),
      width: nextW,
      height: nextH,
      rotation: obb0.rotation,
    },
    textScale: Math.abs(scaleX - scaleY) <= 1e-6 ? scaleX : Math.sqrt(scaleX * scaleY),
    flippedX: false,
    flippedY: false,
  };

  const snapshots = captureObbLeafSnapshots(nodes, leaves);
  const solved = solveObbMultiResize(nodes, leaves, snapshots, scale);
  const updates: Array<{ id: NodeId; patch: NodePatch }> = [];
  for (const [leaf, box] of solved) {
    const patch: NodePatch = {
      position: box.position,
      size: box.size,
      rotation: box.rotation,
      ...(box.contours !== undefined ? { contours: box.contours } : {}),
      ...(box.points !== undefined ? { points: box.points } : {}),
      ...(box.fontSize !== undefined ? { fontSize: box.fontSize } : {}),
      ...(box.letterSpacing !== undefined ? { letterSpacing: box.letterSpacing } : {}),
    };
    updates.push({ id: leaf, patch });
  }
  if (updates.length === 0) return false;
  store.transact(label, () => {
    store.updateMany(updates, label);
  });
  return true;
}


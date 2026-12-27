import { artboardOwner } from '../input/artboard';
import { applyToPoint, toInversePoint } from '../math/matrix';
import { intersection } from '../math/rect';
import type { NodeId } from '../scene/ids';
import { isAutoLayoutFrame, isContainer } from '../scene/node';
import {
  ancestorsOf,
  topLevelIds,
  worldBounds,
  worldBoundsOfMany,
  worldMatrix,
  type NodeMap,
} from '../scene/scene';
import type { DocumentStore } from './store';

/**
 * Layer order: bring forward / send backward / front / back, single or
 * multi-selected. Siblings move as a block (relative order kept); mixed
 * parents reorder within each parent group. Selected descendants never
 * move on their own — their root carries them.
 */

export type ReorderDirection = 'forward' | 'backward' | 'front' | 'back';

function indexIn(store: DocumentStore, parent: NodeId, id: NodeId): number {
  return store.nodes[parent]?.children.indexOf(id) ?? -1;
}

/**
 * Reorders selection roots one step (or all the way) inside their own
 * parent. Returns the ids that actually moved. Throws nothing itself —
 * callers wrap it in one transaction for atomic undo; edge no-ops write
 * nothing, so empty transactions flush to no history at all.
 */
export function reorderSelection(
  store: DocumentStore,
  ids: readonly NodeId[],
  direction: ReorderDirection,
  label = 'Reorder',
): NodeId[] {
  // Parent groups in first-seen order, so mixed selections reorder
  // deterministically instead of racing each other.
  const groups = new Map<NodeId, NodeId[]>();
  for (const id of topLevelIds(store.nodes, ids)) {
    const parent = store.nodes[id]?.parent;
    if (parent === null || parent === undefined) continue;
    const group = groups.get(parent);
    if (group === undefined) groups.set(parent, [id]);
    else group.push(id);
  }
  const moved: NodeId[] = [];
  for (const [parent, group] of groups) {
    // Processing order is what keeps a block together: stepping forward
    // goes front-most first (each swap lands on settled ground), stepping
    // back goes back-most first; front appends back-most first, back
    // prepends front-most first.
    const order = [...group].sort(
      (a, b) => indexIn(store, parent, a) - indexIn(store, parent, b),
    );
    if (direction === 'forward' || direction === 'back') order.reverse();
    for (const id of order) {
      // Re-read every time: each move shifts the siblings of the next.
      const siblings = store.nodes[parent]?.children ?? [];
      const at = siblings.indexOf(id);
      if (at === -1) continue;
      const last = siblings.length - 1;
      let to: number;
      if (direction === 'forward') {
        if (at >= last) continue;
        to = at + 1;
      } else if (direction === 'backward') {
        if (at <= 0) continue;
        to = at - 1;
      } else if (direction === 'front') {
        if (at === last) continue;
        to = siblings.length;
      } else {
        if (at === 0) continue;
        to = 0;
      }
      store.reorder(id, to, label);
      moved.push(id);
    }
  }
  return moved;
}

function collectArtboardIds(nodes: NodeMap, rootId: NodeId): NodeId[] {
  const root = nodes[rootId];
  if (root === undefined) return [];
  const ids: NodeId[] = [];
  for (const childId of root.children) {
    const child = nodes[childId];
    if (child?.type === 'frame' && child.isArtboard === true) ids.push(childId);
  }
  return ids;
}

function clampOffset(offset: number, size: number, containerSize: number): number {
  if (size <= containerSize) {
    return Math.max(0, Math.min(offset, containerSize - size));
  }
  return (containerSize - size) / 2;
}

/**
 * Repositions layers that just crossed into a different artboard via the
 * Layers panel so they land visibly inside the destination artboard instead
 * of keeping off-board coordinates from their previous artboard or pasteboard.
 *
 * - Same-artboard moves and drops onto the Pasteboard are left untouched.
 * - From another artboard: keeps the relative offset inside the source
 *   artboard, clamped into the destination artboard's bounds.
 * - From the Pasteboard: keeps world position if already overlapping the
 *   destination artboard; otherwise centers the moved block inside it.
 * - Multi-select moves translate as one rigid block, keeping relative spacing.
 */
export function transferLayersAcrossArtboards(
  store: DocumentStore,
  preNodes: NodeMap,
  movedIds: readonly NodeId[],
  targetParentId: NodeId,
  label = 'Move layers',
): void {
  const targetParent = store.nodes[targetParentId];
  if (targetParent === undefined || isAutoLayoutFrame(targetParent)) return;

  const artboardIds = collectArtboardIds(preNodes, store.rootId);
  if (artboardIds.length === 0) return;
  const targetBoardId = artboardOwner(preNodes, targetParentId, artboardIds);
  if (targetBoardId === null) return;
  const targetBoard = preNodes[targetBoardId];
  if (targetBoard === undefined) return;
  const targetBoardBounds = worldBounds(preNodes, targetBoardId);
  const targetBoardWorld = worldMatrix(preNodes, targetBoardId);
  const targetParentWorld = worldMatrix(store.nodes, targetParentId);

  const bySourceBoard = new Map<NodeId | null, NodeId[]>();
  for (const id of movedIds) {
    const preNode = preNodes[id];
    if (preNode === undefined || preNode.parent === null) continue;
    const sourceBoardId = artboardOwner(preNodes, preNode.parent, artboardIds);
    if (sourceBoardId === targetBoardId) continue;
    const bucket = bySourceBoard.get(sourceBoardId);
    if (bucket === undefined) bySourceBoard.set(sourceBoardId, [id]);
    else bucket.push(id);
  }

  for (const [sourceBoardId, groupIds] of bySourceBoard) {
    const groupWorld = worldBoundsOfMany(preNodes, groupIds);
    if (groupWorld === null) continue;

    if (sourceBoardId === null) {
      if (targetBoardBounds !== null) {
        const overlap = intersection(groupWorld, targetBoardBounds);
        if (overlap !== null && overlap.width > 0 && overlap.height > 0) continue;
      }
      const groupWorldCenter = {
        x: groupWorld.x + groupWorld.width / 2,
        y: groupWorld.y + groupWorld.height / 2,
      };
      const desiredBoardCenter = {
        x: targetBoard.size.width / 2,
        y: targetBoard.size.height / 2,
      };
      const desiredWorldCenter = applyToPoint(targetBoardWorld, desiredBoardCenter);
      const shiftWorld = {
        x: desiredWorldCenter.x - groupWorldCenter.x,
        y: desiredWorldCenter.y - groupWorldCenter.y,
      };
      for (const id of groupIds) {
        const preNode = preNodes[id];
        const liveNode = store.getNode(id);
        if (preNode === undefined || liveNode === undefined || preNode.parent === null) continue;
        const preParentWorld = worldMatrix(preNodes, preNode.parent);
        const half = { x: preNode.size.width / 2, y: preNode.size.height / 2 };
        const preWorldCenter = applyToPoint(preParentWorld, {
          x: preNode.position.x + half.x,
          y: preNode.position.y + half.y,
        });
        const nextParentCenter = toInversePoint(targetParentWorld, {
          x: preWorldCenter.x + shiftWorld.x,
          y: preWorldCenter.y + shiftWorld.y,
        });
        if (nextParentCenter === null) continue;
        store.setPosition(
          id,
          { x: nextParentCenter.x - half.x, y: nextParentCenter.y - half.y },
          label,
        );
      }
      continue;
    }

    const sourceBoardWorld = worldMatrix(preNodes, sourceBoardId);
    const groupSrcLocalTL = toInversePoint(sourceBoardWorld, {
      x: groupWorld.x,
      y: groupWorld.y,
    });
    if (groupSrcLocalTL === null) continue;

    const clampedX = clampOffset(groupSrcLocalTL.x, groupWorld.width, targetBoard.size.width);
    const clampedY = clampOffset(groupSrcLocalTL.y, groupWorld.height, targetBoard.size.height);
    const shiftLocal = {
      x: clampedX - groupSrcLocalTL.x,
      y: clampedY - groupSrcLocalTL.y,
    };

    for (const id of groupIds) {
      const preNode = preNodes[id];
      const liveNode = store.getNode(id);
      if (preNode === undefined || liveNode === undefined || preNode.parent === null) continue;
      const preParentWorld = worldMatrix(preNodes, preNode.parent);
      const half = { x: preNode.size.width / 2, y: preNode.size.height / 2 };
      const preWorldCenter = applyToPoint(preParentWorld, {
        x: preNode.position.x + half.x,
        y: preNode.position.y + half.y,
      });
      const srcBoardCenter = toInversePoint(sourceBoardWorld, preWorldCenter);
      if (srcBoardCenter === null) continue;
      const targetWorldCenter = applyToPoint(targetBoardWorld, {
        x: srcBoardCenter.x + shiftLocal.x,
        y: srcBoardCenter.y + shiftLocal.y,
      });
      const nextParentCenter = toInversePoint(targetParentWorld, targetWorldCenter);
      if (nextParentCenter === null) continue;
      store.setPosition(
        id,
        { x: nextParentCenter.x - half.x, y: nextParentCenter.y - half.y },
        label,
      );
    }
  }
}

export interface PlaceRowsOptions {
  /** When true (Layers panel drops), transfer objects moved across artboards into the target artboard's bounds. */
  readonly transferAcrossArtboards?: boolean;
}

/**
 * Panel drops: moves dragged roots into `parentId` so the block starts at
 * `toIndex` of the final child list, given order kept. Cross-parent moves,
 * same-parent reorders and into-container drops all share this path: fixing
 * the final array left to right converges for every case, because slots
 * before the current one already hold their final ids and are never
 * disturbed. Cyclic and non-container targets are skipped, never thrown;
 * returns the ids that actually moved. Callers wrap it in one transaction.
 */
export function placeRows(
  store: DocumentStore,
  parentId: NodeId,
  draggedIds: readonly NodeId[],
  toIndex: number,
  label = 'Reorder layers',
  options?: PlaceRowsOptions,
): NodeId[] {
  const parent = store.nodes[parentId];
  if (parent === undefined || !isContainer(parent)) return [];
  const block: NodeId[] = [];
  for (const id of draggedIds) {
    if (id === parentId) continue;
    if (store.nodes[id] === undefined) continue;
    if (ancestorsOf(store.nodes, parentId).includes(id)) continue;
    if (!block.includes(id)) block.push(id);
  }
  if (block.length === 0) return [];
  // Same-parent canvas/panel drops must preserve document order even when the
  // selection array arrived reversed (for example [c,b]). Cross-parent drops
  // keep the caller's explicit order because there is no single source list
  // from which to derive a canonical block order.
  if (block.every((id) => store.nodes[id]?.parent === parentId)) {
    block.sort((left, right) => parent.children.indexOf(left) - parent.children.indexOf(right));
  }
  const preNodes = options?.transferAcrossArtboards === true ? store.nodes : null;
  const moving = new Set(block);
  const rest = parent.children.filter((id) => !moving.has(id));
  const at = Math.max(0, Math.min(Math.trunc(toIndex), rest.length));
  const final = [...rest.slice(0, at), ...block, ...rest.slice(at)];
  const moved: NodeId[] = [];
  final.forEach((id, index) => {
    const siblings = store.nodes[parentId]?.children ?? [];
    if (siblings[index] === id) return;
    store.move(id, parentId, index, label);
    moved.push(id);
  });
  if (preNodes !== null && moved.length > 0) {
    transferLayersAcrossArtboards(store, preNodes, block, parentId, label);
  }
  return moved;
}

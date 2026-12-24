import type { NodeId } from '../scene/ids';
import { isContainer } from '../scene/node';
import { ancestorsOf, topLevelIds } from '../scene/scene';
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
  return moved;
}

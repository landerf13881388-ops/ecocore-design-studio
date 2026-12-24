import type { Vec2 } from '../math/vec2';
import { createId } from '../scene/ids';
import type { NodeId } from '../scene/ids';
import type { SceneNode } from '../scene/node';
import { descendantsOf, topLevelIds } from '../scene/scene';
import type { NodeMap } from '../scene/scene';
import { remapMotionTimelineIds } from '../prototype/motion';
import type { DocumentStore } from './store';

/**
 * Duplication: clone subtrees with fresh ids, place the copies beside their
 * originals. Shared by Ctrl+D, Alt+drag and paste, so all three stay one
 * history entry with identical placement rules.
 */

/** Offset between an original and its fresh duplicate, in parent units. */
export const DUPLICATE_OFFSET: Vec2 = { x: 16, y: 16 };

/**
 * Gap kept between an artboard and its duplicate, in parent (world) units.
 * Artboards are top-level sheets: stacking a +16/+16 copy almost exactly on
 * top of the original hides it, so a duplicate is placed exactly beside the
 * original — same row, fixed gap.
 */
export const ARTBOARD_DUPLICATE_GAP = 100;

/**
 * Placement offset for one duplicated root. Artboards go exactly beside their
 * original (width + gap, same y); every other node keeps the classic +16/+16.
 */
export function duplicateOffsetFor(node: SceneNode | undefined): Vec2 {
  if (node !== undefined && node.type === 'frame' && node.isArtboard) {
    return { x: node.size.width + ARTBOARD_DUPLICATE_GAP, y: 0 };
  }
  return DUPLICATE_OFFSET;
}

export interface ClonedSubtree {
  /** Detached root (parent overriden by whoever places it). */
  readonly node: SceneNode;
  /** Descendants parent-first, ready to add in order. */
  readonly descendants: readonly SceneNode[];
}

/** Gives a duplicated instance a fresh identity while keeping its source links and overrides. */
export function retagInstanceClone(
  node: SceneNode,
  instanceIds: Map<string, string>,
): SceneNode {
  if (node.instanceId === undefined) return node;
  const nextId = instanceIds.get(node.instanceId) ?? createId('instance');
  instanceIds.set(node.instanceId, nextId);
  return { ...node, instanceId: nextId } as SceneNode;
}

/**
 * Deep-clones a subtree with fresh ids and remapped links; geometry and
 * style are preserved verbatim. Returns `null` for unknown ids. Pure:
 * touches nothing, safe to call on a clipboard snapshot.
 */
export function cloneSubtree(nodes: NodeMap, id: NodeId): ClonedSubtree | null {
  const root = nodes[id];
  if (root === undefined) return null;
  // Pre-order, parent-first: every member holds a fresh id before any link
  // is remapped, so a single pass below cannot see a half-mapped child list.
  const memberIds = descendantsOf(nodes, id, true);
  const remap = new Map<NodeId, NodeId>();
  for (const memberId of memberIds) {
    const member = nodes[memberId];
    if (member !== undefined) remap.set(memberId, createId(member.type));
  }
  if (remap.get(id) === undefined) return null;
  const build = (memberId: NodeId): SceneNode | null => {
    const member = nodes[memberId];
    const mapped = remap.get(memberId);
    if (member === undefined || mapped === undefined) return null;
    return {
      ...member,
      id: mapped,
      parent: member.parent === null ? null : (remap.get(member.parent) ?? null),
      children: member.children.map((child) => remap.get(child) ?? child),
      ...(member.motion !== undefined
        ? { motion: remapMotionTimelineIds(member.motion, remap) }
        : {}),
    } as SceneNode;
  };
  const node = build(id);
  if (node === null) return null;
  const descendants: SceneNode[] = [];
  for (const memberId of memberIds) {
    if (memberId === id) continue;
    const built = build(memberId);
    if (built !== null) descendants.push(built);
  }
  return { node, descendants };
}

/**
 * Slides every sibling artboard that sits at or right of the original's right
 * edge (on the same row) one full slot further right, so the fresh copy lands
 * in a gap that did not exist before. Without this, duplicating the 2nd of 4
 * side-by-side artboards dropped the copy exactly onto the 3rd — beneath it
 * in paint order — and the copy "got lost". Shifting the whole right
 * neighbourhood by one slot keeps every existing gap intact.
 */
function shiftArtboardsForArtboardCopy(
  store: DocumentStore,
  siblings: readonly NodeId[],
  originalId: NodeId,
  copy: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  label: string,
): void {
  const original = store.nodes[originalId];
  if (original === undefined) return;
  const rightEdge = original.position.x + original.size.width;
  const shiftDx = copy.width + ARTBOARD_DUPLICATE_GAP;
  for (const siblingId of siblings) {
    if (siblingId === originalId) continue;
    const sibling = store.nodes[siblingId];
    if (sibling?.type !== 'frame' || !sibling.isArtboard) continue;
    // Same visual row as the copy: vertical ranges intersect.
    const verticalOverlap =
      sibling.position.y < copy.y + copy.height &&
      sibling.position.y + sibling.size.height > copy.y;
    if (!verticalOverlap) continue;
    // At or right of the original's right edge — the neighbourhood the new
    // slot pushes into. Boards further left can never overlap the copy.
    if (sibling.position.x < rightEdge - 0.5) continue;
    store.setPosition(
      siblingId,
      { x: sibling.position.x + shiftDx, y: sibling.position.y },
      label,
    );
  }
}

/**
 * Places one duplicated root beside its original (index + 1, so the copy
 * lands directly above its source) with `offset` applied to the root only.
 * Returns the fresh root id, or `null` when the id is unknown or the source
 * has no parent. Throws nothing itself — callers wrap it in one transaction
 * for atomic undo.
 *
 * `makeRoom` (top-level artboard copies placed by the default offset) slides
 * the sibling artboards right so the copy gets its own slot instead of
 * hiding under the next board.
 */
/**
 * Computes a clean sequential sibling name for a duplicated layer
 * (`"Rectangle"` -> `"Rectangle 2"`, `"Rectangle 2"` -> `"Rectangle 3"`, etc.)
 * avoiding collisions with any existing sibling under the same parent.
 */
export function nextUniqueSiblingName(
  baseName: string,
  existingNames: ReadonlySet<string>,
): string {
  const trimmed = baseName.trim();
  const fallback = trimmed.length > 0 ? trimmed : 'Layer';
  const match = /^(.*?)(?:\s+(\d+))?$/.exec(fallback);
  const stem = (match?.[1] ?? fallback).trim() || fallback;
  let num = match?.[2] !== undefined ? Math.max(2, Number.parseInt(match[2], 10) + 1) : 2;
  let candidate = `${stem} ${num}`;
  while (existingNames.has(candidate)) {
    num += 1;
    candidate = `${stem} ${num}`;
  }
  return candidate;
}

function placeDuplicateRoot(
  store: DocumentStore,
  id: NodeId,
  offset: Vec2,
  label: string,
  makeRoom = false,
): NodeId | null {
  const clone = cloneSubtree(store.nodes, id);
  const original = store.nodes[id];
  if (clone === null || original === undefined || original.parent === null) return null;
  const siblings = store.nodes[original.parent]?.children ?? [];
  const at = siblings.indexOf(id);
  const siblingNames = new Set<string>();
  for (const sibId of siblings) {
    const sib = store.nodes[sibId];
    if (sib !== undefined) siblingNames.add(sib.name);
  }
  const uniqueName = nextUniqueSiblingName(clone.node.name, siblingNames);
  // Links rebuild through placement: every add() registers its node in the
  // parent's child list, so the clones go in with empty child lists — the
  // remapped lists they carry would otherwise link every child twice.
  const instanceIds = new Map<string, string>();
  const placed = store.add(
    {
      ...retagInstanceClone(clone.node, instanceIds),
      name: uniqueName,
      children: [],
      position: {
        x: clone.node.position.x + offset.x,
        y: clone.node.position.y + offset.y,
      },
    } as SceneNode,
    original.parent,
    at === -1 ? undefined : at + 1,
    label,
  );
  for (const descendant of clone.descendants) {
    // Only the placed root carries a null parent; anything else null would
    // be remap haze, and skipping beats writing a corrupt link.
    if (descendant.parent === null) continue;
    store.add(
      { ...retagInstanceClone(descendant, instanceIds), children: [] } as SceneNode,
      descendant.parent,
      undefined,
      label,
    );
  }
  if (makeRoom) {
    shiftArtboardsForArtboardCopy(store, siblings, id, {
      x: clone.node.position.x + offset.x,
      y: clone.node.position.y + offset.y,
      width: clone.node.size.width,
      height: clone.node.size.height,
    }, label);
  }
  return placed.id;
}

/**
 * Duplicates selection roots beside their originals and returns the fresh
 * root ids in selection order. When `offset` is omitted each root is placed
 * by `duplicateOffsetFor` — artboards exactly beside their original with a
 * fixed gap, everything else +16/+16. An explicit offset (Alt+drag's
 * {0,0} live copies) applies to every root unchanged.
 */
export function duplicateRoots(
  store: DocumentStore,
  ids: readonly NodeId[],
  offset?: Vec2,
  label = 'Duplicate',
): NodeId[] {
  const copies: NodeId[] = [];
  for (const id of topLevelIds(store.nodes, ids)) {
    const source = store.nodes[id];
    const artboardCopy =
      source !== undefined && source.type === 'frame' && source.isArtboard === true;
    const placed = placeDuplicateRoot(
      store,
      id,
      offset ?? duplicateOffsetFor(store.nodes[id]),
      label,
      // Room-making only for the default artboard placement: an explicit
      // offset (Alt+drag live copies) follows the pointer instead.
      offset === undefined && artboardCopy,
    );
    if (placed !== null) copies.push(placed);
  }
  return copies;
}

/**
 * Duplicates the given nodes under their *own* parents — no climbing to the
 * top-level selection root. The layers panel uses this so duplicating a
 * nested row copies exactly that row (beside it, index + 1), not its whole
 * top-level ancestor.
 */
export function duplicateNodesInPlace(
  store: DocumentStore,
  ids: readonly NodeId[],
  label = 'Duplicate',
): NodeId[] {
  const copies: NodeId[] = [];
  for (const id of ids) {
    const source = store.nodes[id];
    const artboardCopy =
      source !== undefined && source.type === 'frame' && source.isArtboard === true;
    const placed = placeDuplicateRoot(
      store,
      id,
      duplicateOffsetFor(store.nodes[id]),
      label,
      artboardCopy,
    );
    if (placed !== null) copies.push(placed);
  }
  return copies;
}

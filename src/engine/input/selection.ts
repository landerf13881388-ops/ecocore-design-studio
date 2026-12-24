import { topLevelGroupAncestor } from '../document/group';
import type { NodeId } from '../scene/ids';
import { isContainer, type SceneNode } from '../scene/node';
import { ancestorsOf, topLevelIds, type NodeMap } from '../scene/scene';

function isArtboardNode(node: SceneNode | undefined, rootId: NodeId): boolean {
  return node !== undefined && node.type === 'frame' && node.parent === rootId && node.isArtboard;
}

/**
 * Pure Selection, Group Drill-In, Layer Tree Flattening & Cross-Parent Drop
 * Engine (v61.0).
 *
 * Keeps all hierarchy navigation, multi-select normalization, virtualized layer
 * tree projection, and cross-parent drag-and-drop placement rules completely
 * decoupled from React and DOM state so both Canvas and LayersPanel share one
 * deterministic, unit-tested source of truth.
 */

// ---------------------------------------------------------------------------
// 1. Group hierarchy & canvas selection rules
// ---------------------------------------------------------------------------

/**
 * Returns every selectable group ancestor of `id` ordered from OUTERMOST to
 * INNERMOST (never including the parentless document root).
 */
export function groupChainOf(nodes: NodeMap, id: NodeId): NodeId[] {
  const chain: NodeId[] = [];
  for (const ancestor of ancestorsOf(nodes, id)) {
    const node = nodes[ancestor];
    if (node?.type === 'group' && node.parent !== null) {
      chain.push(ancestor);
    }
  }
  chain.reverse();
  return chain;
}

/**
 * Computes the next drill-in target for a click/double-click on `hitId` given
 * the current selection:
 * - If `hitId` sits inside nested groups `[G1, G2]` and `G1` is selected,
 *   drills ONE level to `G2`.
 * - If `G2` is selected, drills ONE level to `hitId`.
 * - If `hitId` is already selected, returns `hitId`.
 * - If none of `hitId`'s group ancestors are selected, returns `G1` (or `hitId`
 *   when ungrouped).
 */
export function nextDrillTarget(
  nodes: NodeMap,
  currentSelection: readonly NodeId[],
  hitId: NodeId,
): NodeId {
  if (currentSelection.includes(hitId)) return hitId;
  const chain = groupChainOf(nodes, hitId);
  if (chain.length === 0) return hitId;

  // Find the deepest group in the chain that is already selected.
  let deepestSelectedIdx = -1;
  for (let i = 0; i < chain.length; i += 1) {
    if (currentSelection.includes(chain[i]!)) {
      deepestSelectedIdx = i;
    }
  }
  if (deepestSelectedIdx === -1) {
    return chain[0]!;
  }
  return chain[deepestSelectedIdx + 1] ?? hitId;
}

/**
 * Resolves what peer level `hitId` belongs to relative to an active selection.
 * If the user has already drilled into a group (so a sibling inside that group
 * or a descendant of that group is currently selected), clicking another item
 * inside the same direct group selects at that peer level instead of bouncing
 * back out to the outermost group — matching Figma's "active container scope".
 */
export function peerLevelTarget(
  nodes: NodeMap,
  currentSelection: readonly NodeId[],
  hitId: NodeId,
): NodeId {
  const chain = groupChainOf(nodes, hitId);
  if (chain.length === 0) return hitId;
  if (currentSelection.length === 0) return chain[0]!;

  // Determine the deepest group in `hitId`'s chain that already contains any
  // currently selected node (strictly as a descendant, not the group itself).
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const groupId = chain[i]!;
    const selectionInsideGroup = currentSelection.some(
      (selId) => selId !== groupId && ancestorsOf(nodes, selId).includes(groupId),
    );
    if (selectionInsideGroup) {
      return chain[i + 1] ?? hitId;
    }
  }
  return chain[0]!;
}

/**
 * Toggles `targetId` in `currentSelection` while enforcing clean hierarchy
 * invariants:
 * - Adding an ancestor automatically removes any of its selected descendants
 *   (so you never get double-transforms on both a Group and its children).
 * - Adding a descendant while one of its ancestors is selected replaces that
 *   ancestor with the descendant (cleanly refining the selection without
 *   creating ancestor+descendant overlap).
 */
export function normalizeAdditiveSelection(
  nodes: NodeMap,
  currentSelection: readonly NodeId[],
  targetId: NodeId,
): NodeId[] {
  const existing = currentSelection.filter((id) => nodes[id] !== undefined);
  if (existing.includes(targetId)) {
    return existing.filter((id) => id !== targetId);
  }
  const targetAncestors = new Set(ancestorsOf(nodes, targetId));
  const filtered = existing.filter((id) => {
    if (targetAncestors.has(id)) return false;
    if (ancestorsOf(nodes, id).includes(targetId)) return false;
    return true;
  });
  return [...filtered, targetId];
}

/**
 * Deduplicates an arbitrary selection array, removing missing nodes, the
 * parentless root, and any node whose ancestor is already present.
 */
export function pruneSelectionHierarchy(
  nodes: NodeMap,
  rootId: NodeId,
  ids: readonly NodeId[],
): NodeId[] {
  const valid = ids.filter((id) => id !== rootId && nodes[id] !== undefined);
  return [...topLevelIds(nodes, valid)];
}

export interface CanvasPressOptions {
  readonly shiftKey: boolean;
  readonly deepKey: boolean;
  readonly activeMotionNodeId?: NodeId | null;
}

export interface CanvasPressResolution {
  /** Node to select immediately on pointer-down (when not additive/multi-kept). */
  readonly pressTarget: NodeId;
  /** Nodes that move if this press turns into a drag. */
  readonly moveSet: NodeId[];
  /** Whether the existing multi-selection is preserved for dragging as a unit. */
  readonly keepsMultiSelection: boolean;
}

/**
 * Resolves pointer-down selection and drag target on the canvas:
 * - `deepKey` (Ctrl/Cmd): directly targets the leaf `hitId` (Figma deep-select).
 * - Inside an already-selected multi-selection: keeps the multi-selection so
 *   dragging moves the whole set together.
 * - Clicking a leaf inside a group when a sibling in that group is already
 *   selected: targets the sibling directly (stays inside the drilled group).
 * - First click on a grouped leaf: targets its outermost Group so dragging
 *   immediately moves the whole Group.
 */
export function resolveCanvasPressTarget(
  nodes: NodeMap,
  currentSelection: readonly NodeId[],
  hitId: NodeId,
  options: CanvasPressOptions,
): CanvasPressResolution {
  const insideActiveMotionGroup =
    options.activeMotionNodeId !== null &&
    options.activeMotionNodeId !== undefined &&
    hitId !== options.activeMotionNodeId &&
    ancestorsOf(nodes, hitId).includes(options.activeMotionNodeId);

  if (options.deepKey) {
    const keepsMultiSelection =
      options.shiftKey && currentSelection.length > 1 && currentSelection.includes(hitId);
    return {
      pressTarget: hitId,
      moveSet: keepsMultiSelection ? [...currentSelection] : [hitId],
      keepsMultiSelection,
    };
  }

  const deepTargeted =
    currentSelection.includes(hitId) ||
    ancestorsOf(nodes, hitId).some((ancestor) => currentSelection.includes(ancestor));
  const keepsMultiSelection = deepTargeted && currentSelection.length > 1;

  if (keepsMultiSelection) {
    return {
      pressTarget: hitId,
      moveSet: [...currentSelection],
      keepsMultiSelection: true,
    };
  }

  if (currentSelection.includes(hitId) || insideActiveMotionGroup) {
    return {
      pressTarget: hitId,
      moveSet: [hitId],
      keepsMultiSelection: false,
    };
  }

  // If the user already selected a group containing `hitId`, pressing on it
  // starts dragging THAT selected group (not jumping out or drilling prematurely).
  const chain = groupChainOf(nodes, hitId);
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    if (currentSelection.includes(chain[i]!)) {
      return {
        pressTarget: chain[i]!,
        moveSet: [chain[i]!],
        keepsMultiSelection: false,
      };
    }
  }

  const target = peerLevelTarget(nodes, currentSelection, hitId);
  return {
    pressTarget: target,
    moveSet: [target],
    keepsMultiSelection: false,
  };
}

export interface CanvasClickOptions {
  readonly shiftKey: boolean;
  readonly deepKey: boolean;
  readonly activeMotionNodeId?: NodeId | null;
  readonly redirected: boolean;
  readonly topHitId: NodeId;
}

/**
 * Resolves a plain click (pointer-up with no drag) on the canvas:
 * - `deepKey` + `shiftKey`: toggles the exact leaf `hitId` cleanly.
 * - `deepKey`: selects the exact leaf `hitId` directly.
 * - `shiftKey`: toggles the peer-level target (topmost Group if outside,
 *   sibling if already inside the same Group) without corrupting hierarchy.
 * - Plain click:
 *   - If `redirected` (covered selected layer won press for drag, but user just
 *     clicked without dragging): selects `topHitId` (group-aware).
 *   - If clicking a leaf whose Group is already selected: stays on that Group
 *     on single click (double-click or Ctrl+Click drills in — NO confusing
 *     single-click jump or accidental bounce-back!).
 *   - If already directly selected: stays selected.
 *   - If a sibling inside the same Group is already selected: selects the
 *     clicked sibling directly.
 *   - Otherwise: selects the outermost Group (or `hitId` if ungrouped).
 */
export function resolveCanvasClickSelection(
  nodes: NodeMap,
  downSelection: readonly NodeId[],
  hitId: NodeId,
  options: CanvasClickOptions,
): NodeId[] {
  const insideActiveMotionGroup =
    options.activeMotionNodeId !== null &&
    options.activeMotionNodeId !== undefined &&
    hitId !== options.activeMotionNodeId &&
    ancestorsOf(nodes, hitId).includes(options.activeMotionNodeId);

  if (options.deepKey) {
    if (options.shiftKey) {
      return normalizeAdditiveSelection(nodes, downSelection, hitId);
    }
    return [hitId];
  }

  if (options.shiftKey) {
    const target = insideActiveMotionGroup
      ? hitId
      : peerLevelTarget(nodes, downSelection, hitId);
    return normalizeAdditiveSelection(nodes, downSelection, target);
  }

  if (options.redirected) {
    const target = insideActiveMotionGroup
      ? options.topHitId
      : (topLevelGroupAncestor(nodes, options.topHitId) ?? options.topHitId);
    return [target];
  }

  if (insideActiveMotionGroup || downSelection.includes(hitId)) {
    return [hitId];
  }

  // If a group ancestor was already selected and the user did a plain single
  // click without dragging, drill ONE level deeper (`G1 -> G2 -> hitId`) —
  // preserving v52.2 two-click drill while keeping dragging on the whole group
  // and preventing bounce-back once `hitId` is reached.
  if (downSelection.length === 1) {
    const chain = groupChainOf(nodes, hitId);
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      if (downSelection[0] === chain[i]) {
        return [chain[i + 1] ?? hitId];
      }
    }
  }

  return [peerLevelTarget(nodes, downSelection, hitId)];
}

/**
 * Resolves a double-click on the canvas:
 * 1. If `hitId` is inside a nested Group hierarchy and we haven't yet reached
 *    `hitId` directly, drill ONE level deeper (`G1 -> G2 -> hitId`).
 * 2. Otherwise (already directly on `hitId` or `hitId` is ungrouped), reach the
 *    next non-ancestor layer painted beneath `hitId` (preserving v52 deep
 *    beneath-selection for stacked shapes).
 */
export function resolveCanvasDoubleClickTarget(
  nodes: NodeMap,
  currentSelection: readonly NodeId[],
  hitId: NodeId,
  allHits: readonly NodeId[],
): NodeId {
  const drilled = nextDrillTarget(nodes, currentSelection, hitId);
  if (drilled !== hitId || !currentSelection.includes(hitId)) {
    // If `hitId` is inside a group and not yet directly selected, drilling into
    // the group takes priority over reaching beneath unrelated layers.
    const chain = groupChainOf(nodes, hitId);
    if (chain.length > 0 && !currentSelection.includes(hitId)) {
      return drilled;
    }
  }

  const index = allHits.indexOf(hitId);
  if (index !== -1) {
    const ancestors = new Set(ancestorsOf(nodes, hitId));
    for (let i = index + 1; i < allHits.length; i += 1) {
      const beneath = allHits[i];
      if (beneath !== undefined && !ancestors.has(beneath)) {
        return beneath;
      }
    }
  }
  return hitId;
}

/**
 * Resolves `Escape` key hierarchy climb for BOTH single and multi-selections:
 * - If all selected nodes share a common selectable parent (`group` or `frame`,
 *   excluding `rootId`), selects that parent.
 * - Otherwise clears the selection (`[]`).
 */
export function escapeSelectionStep(
  nodes: NodeMap,
  rootId: NodeId,
  currentSelection: readonly NodeId[],
): NodeId[] {
  const valid = currentSelection.filter((id) => nodes[id] !== undefined);
  if (valid.length === 0) return [];
  const firstParent = nodes[valid[0]!]?.parent ?? null;
  if (firstParent === null || firstParent === rootId) return [];
  const parentNode = nodes[firstParent];
  if (parentNode === undefined || (parentNode.type !== 'group' && parentNode.type !== 'frame')) {
    return [];
  }
  if (valid.every((id) => nodes[id]?.parent === firstParent)) {
    return [firstParent];
  }
  return [];
}

/**
 * Merges a live marquee selection with `baseSelection` when `Shift` is held
 * (additive marquee), preserving hierarchy consistency without wiping the prior
 * selection.
 */
export function mergeAdditiveMarquee(
  nodes: NodeMap,
  rootId: NodeId,
  baseSelection: readonly NodeId[],
  marqueeHits: readonly NodeId[],
): NodeId[] {
  if (marqueeHits.length === 0) return [...baseSelection];
  const merged = [...baseSelection];
  const existing = new Set(merged);
  for (const id of marqueeHits) {
    if (!existing.has(id)) {
      merged.push(id);
      existing.add(id);
    }
  }
  return pruneSelectionHierarchy(nodes, rootId, merged);
}

// ---------------------------------------------------------------------------
// 2. Layers Panel pure tree projection & virtualization helpers
// ---------------------------------------------------------------------------

export interface FlatLayerRow {
  readonly id: NodeId;
  readonly depth: number;
  readonly parentId: NodeId | null;
  readonly inheritedLocked: boolean;
  readonly inheritedHidden: boolean;
  readonly hasChildren: boolean;
  readonly section: 'artboards' | 'pasteboard';
  /** True when the row matched the active search query directly (not just as an ancestor breadcrumb). */
  readonly searchMatch: boolean;
}

export interface FlattenedLayerTree {
  readonly artboardRoots: readonly SceneNode[];
  readonly pasteboardRoots: readonly SceneNode[];
  readonly artboardRows: readonly FlatLayerRow[];
  readonly pasteboardRows: readonly FlatLayerRow[];
  readonly allRows: readonly FlatLayerRow[];
  readonly rowOrder: readonly NodeId[];
  readonly indexById: ReadonlyMap<NodeId, number>;
  readonly totalLayerCount: number;
}

/**
 * Single-pass O(N) projection of the document tree into Artboards and
 * Pasteboard flat row lists for virtualized rendering.
 *
 * When `searchQuery` is non-empty, filters by case-insensitive name OR node
 * type while keeping ancestor containers visible as context breadcrumbs (auto-
 * expanding matching branches without mutating user collapse state).
 */
export function flattenLayerTree(
  nodes: NodeMap,
  rootId: NodeId,
  collapsed: ReadonlySet<NodeId>,
  searchQuery = '',
): FlattenedLayerTree {
  const root = nodes[rootId];
  const rawTop: SceneNode[] = [];
  if (root !== undefined) {
    for (let i = root.children.length - 1; i >= 0; i -= 1) {
      const child = nodes[root.children[i]!];
      if (child !== undefined) rawTop.push(child);
    }
  }

  const artboardRoots: SceneNode[] = [];
  const pasteboardRoots: SceneNode[] = [];
  for (const node of rawTop) {
    if (isArtboardNode(node, rootId)) artboardRoots.push(node);
    else pasteboardRoots.push(node);
  }

  // Exact total layer count (everything except root).
  let totalLayerCount = 0;
  for (const id of Object.keys(nodes)) {
    if (id !== rootId) totalLayerCount += 1;
  }

  const needle = searchQuery.trim().toLowerCase();
  const filtering = needle.length > 0;

  // When filtering, compute the exact set of direct matches and their
  // ancestor containers in one bottom-up pass so we never duplicate work.
  let matchedIds: Set<NodeId> | null = null;
  let visibleInSearch: Set<NodeId> | null = null;
  if (filtering) {
    matchedIds = new Set<NodeId>();
    visibleInSearch = new Set<NodeId>();
    for (const [id, node] of Object.entries(nodes)) {
      if (id === rootId || node === undefined) continue;
      const matches =
        node.name.toLowerCase().includes(needle) ||
        node.type.toLowerCase().includes(needle);
      if (matches) {
        matchedIds.add(id);
        visibleInSearch.add(id);
        let parent = node.parent;
        while (parent !== null && parent !== rootId) {
          if (visibleInSearch.has(parent)) break;
          visibleInSearch.add(parent);
          parent = nodes[parent]?.parent ?? null;
        }
      }
    }
  }

  const flattenSection = (
    roots: readonly SceneNode[],
    section: 'artboards' | 'pasteboard',
  ): FlatLayerRow[] => {
    const out: FlatLayerRow[] = [];
    const walk = (
      id: NodeId,
      depth: number,
      inheritedLocked: boolean,
      inheritedHidden: boolean,
    ): void => {
      const node = nodes[id];
      if (node === undefined) return;
      if (visibleInSearch !== null && !visibleInSearch.has(id)) return;
      const hasChildren = node.children.length > 0;
      out.push({
        id,
        depth,
        parentId: node.parent,
        inheritedLocked,
        inheritedHidden,
        hasChildren,
        section,
        searchMatch: matchedIds === null ? true : matchedIds.has(id),
      });
      if (!hasChildren) return;
      if (!filtering && collapsed.has(id)) return;
      const nextLocked = inheritedLocked || node.locked;
      const nextHidden = inheritedHidden || !node.visible;
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        const childId = node.children[i];
        if (childId !== undefined) {
          walk(childId, depth + 1, nextLocked, nextHidden);
        }
      }
    };
    for (const node of roots) {
      walk(node.id, 0, false, false);
    }
    return out;
  };

  const artboardRows = flattenSection(artboardRoots, 'artboards');
  const pasteboardRows = flattenSection(pasteboardRoots, 'pasteboard');
  const allRows = [...artboardRows, ...pasteboardRows];
  const rowOrder = allRows.map((row) => row.id);
  const indexById = new Map<NodeId, number>();
  for (let i = 0; i < allRows.length; i += 1) {
    indexById.set(allRows[i]!.id, i);
  }

  return {
    artboardRoots,
    pasteboardRoots,
    artboardRows,
    pasteboardRows,
    allRows,
    rowOrder,
    indexById,
    totalLayerCount,
  };
}

/**
 * Returns every currently collapsed ancestor container ID that hides at least
 * one node in `selectedIds` so external canvas selections can auto-reveal the
 * selected layer in the Layers Panel.
 */
export function computeAncestorsToExpand(
  nodes: NodeMap,
  rootId: NodeId,
  collapsed: ReadonlySet<NodeId>,
  selectedIds: readonly NodeId[],
): NodeId[] {
  if (collapsed.size === 0 || selectedIds.length === 0) return [];
  const toExpand: NodeId[] = [];
  const seen = new Set<NodeId>();
  for (const id of selectedIds) {
    let parent = nodes[id]?.parent ?? null;
    while (parent !== null && parent !== rootId) {
      if (collapsed.has(parent) && !seen.has(parent)) {
        seen.add(parent);
        toExpand.push(parent);
      }
      parent = nodes[parent]?.parent ?? null;
    }
  }
  return toExpand;
}

/**
 * Returns the set of all descendant IDs of any currently selected container
 * (used to render Figma's subtle subtree tint in the Layers Panel).
 */
export function computeAncestorSelectedSet(
  nodes: NodeMap,
  selection: readonly NodeId[],
): Set<NodeId> {
  const out = new Set<NodeId>();
  if (selection.length === 0) return out;
  const stack: NodeId[] = [];
  for (const id of selection) {
    const node = nodes[id];
    if (node !== undefined && node.children.length > 0) {
      for (const childId of node.children) stack.push(childId);
    }
  }
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    const node = nodes[id];
    if (node !== undefined && node.children.length > 0) {
      for (const childId of node.children) stack.push(childId);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 3. Cross-Parent Layers Panel Drag-and-Drop Resolution
// ---------------------------------------------------------------------------

export type LayerDropPosition = 'above' | 'below' | 'into';

export interface ResolvedLayerDrop {
  readonly parentId: NodeId;
  readonly toIndex: number;
  readonly label: string;
  readonly visualDepth: number;
}

function owningArtboardId(
  nodes: NodeMap,
  rootId: NodeId,
  id: NodeId,
): NodeId | null {
  let current: NodeId | null = id;
  const guard = new Set<NodeId>();
  while (current !== null && !guard.has(current)) {
    guard.add(current);
    const node: SceneNode | undefined = nodes[current];
    if (node === undefined) return null;
    if (isArtboardNode(node, rootId)) return current;
    current = node.parent;
  }
  return null;
}

function hasInstanceInSubtree(nodes: NodeMap, rootId: NodeId): boolean {
  const stack: NodeId[] = [rootId];
  const guard = new Set<NodeId>();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (guard.has(id)) continue;
    guard.add(id);
    const current: SceneNode | undefined = nodes[id];
    if (current === undefined) continue;
    if (current.instanceId !== undefined) return true;
    for (const childId of current.children) stack.push(childId);
  }
  return false;
}

/**
 * Resolves a Layers Panel drop (`above`, `below`, or `into` `targetId`) for
 * ANY single or multi-layer drag — supporting:
 * - Same-parent reordering
 * - Dragging layers INTO a Group or Frame
 * - Dragging layers OUT of a Group or Frame to sit above/below any outer sibling
 * - Moving layers across different Artboards, Frames, Groups, and Pasteboard
 *
 * Enforces all structural invariants:
 * - Never drops a node onto itself or inside its own subtree (cycle guard)
 * - Artboards remain top-level children of `rootId`
 * - Component instances cannot be dropped onto Pasteboard or across artboards
 *   into an invalid instance subtree
 * - Target parent must be a container (`frame` or `group`)
 */
export function resolveCrossParentDropTarget(
  nodes: NodeMap,
  rootId: NodeId,
  draggedIds: readonly NodeId[],
  targetId: NodeId,
  position: LayerDropPosition,
): ResolvedLayerDrop | null {
  const roots = topLevelIds(nodes, draggedIds).filter(
    (id) => id !== rootId && nodes[id] !== undefined,
  );
  if (roots.length === 0) return null;
  if (roots.includes(targetId)) return null;

  const targetNode = nodes[targetId];
  if (targetNode === undefined) return null;

  const rootHasArtboard = roots.some((id) => {
    const n = nodes[id];
    return isArtboardNode(n, rootId);
  });

  // Determine destination parent & insertion index in document paint order
  // (remember: Layers panel shows children in REVERSE order — topmost first —
  // so dropping visually `above` a target means a HIGHER paint index, and
  // dropping visually `below` means a LOWER paint index).
  let destParentId: NodeId;
  let visualDepth: number;
  let toIndex: number;

  if (position === 'into') {
    if (!isContainer(targetNode)) return null;
    if (rootHasArtboard) return null; // Artboards cannot nest inside containers.
    destParentId = targetId;
    const targetDepth = Math.max(0, ancestorsOf(nodes, targetId).length - 1);
    visualDepth = targetDepth + 1;
    const movingSet = new Set(roots);
    const remaining = targetNode.children.filter((id) => !movingSet.has(id));
    // Drop into container places items at the top of the container (front-most).
    toIndex = remaining.length;
  } else {
    if (targetNode.parent === null) return null;
    destParentId = targetNode.parent;
    // Artboards may only reorder among root-level artboards.
    if (rootHasArtboard && destParentId !== rootId) return null;
    const destParent = nodes[destParentId];
    if (destParent === undefined || !isContainer(destParent)) return null;

    const targetDepth = Math.max(0, ancestorsOf(nodes, targetId).length - 1);
    visualDepth = targetDepth;

    const movingSet = new Set(roots);
    const remaining = destParent.children.filter((id) => !movingSet.has(id));
    const targetPos = remaining.indexOf(targetId);
    if (targetPos === -1) return null;
    toIndex = position === 'above' ? targetPos + 1 : targetPos;
  }

  // Cycle guard: destination parent cannot be one of the dragged roots or a
  // descendant of any dragged root.
  const destAncestors = new Set([destParentId, ...ancestorsOf(nodes, destParentId)]);
  for (const id of roots) {
    if (destAncestors.has(id)) return null;
  }

  // Instance boundary guard: instances cannot leave an artboard onto the
  // pasteboard or enter an unrelated instance subtree.
  const destArtboard = owningArtboardId(nodes, rootId, destParentId);
  const destNode = nodes[destParentId];
  for (const id of roots) {
    const node = nodes[id];
    if (node === undefined) continue;
    // Reject dropping external layers into an instance's internal subtree, or
    // ripping an internal instance child out of its instance root.
    if (node.instanceId !== undefined && node.instanceOf === undefined) {
      // Internal child of an instance: only same-parent reorder is safe.
      if (node.parent !== destParentId) return null;
    }
    if (destNode?.instanceId !== undefined && node.parent !== destParentId) {
      // Do not allow injecting arbitrary external nodes inside an instance.
      if (node.instanceId !== destNode.instanceId) return null;
    }
    if (hasInstanceInSubtree(nodes, id) && destArtboard === null) {
      // Check if document has any artboards; instances cannot live on pasteboard.
      const hasAnyArtboard = (nodes[rootId]?.children ?? []).some((cid) =>
        isArtboardNode(nodes[cid], rootId),
      );
      if (hasAnyArtboard) return null;
    }
  }

  const allSameParent = roots.every((id) => nodes[id]?.parent === destParentId);
  const label =
    position === 'into'
      ? destNode?.type === 'group'
        ? 'Move into group'
        : 'Move into frame'
      : allSameParent
        ? 'Reorder layers'
        : 'Move layers';

  return {
    parentId: destParentId,
    toIndex,
    label,
    visualDepth,
  };
}

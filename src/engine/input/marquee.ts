import type { Rect } from '../math/rect';
import { containsRect, intersects } from '../math/rect';
import type { NodeId } from '../scene/ids';
import type { SceneNode } from '../scene/node';
import { isContainer } from '../scene/node';
import type { NodeMap } from '../scene/scene';
import { ancestorsOf, descendantsOf, worldBounds, worldBoundsOfMany } from '../scene/scene';

export interface MarqueeOptions {
  /**
   * Select locked nodes too. Off by default: like canvas clicks, the marquee
   * skips locked subtrees — they stay selectable through the layers panel.
   */
  readonly includeLocked?: boolean;
  /** Select hidden nodes too. Off by default. */
  readonly includeHidden?: boolean;
}

function chain(nodes: NodeMap, id: NodeId): SceneNode[] {
  const out: SceneNode[] = [];
  const self = nodes[id];
  if (self !== undefined) out.push(self);
  for (const ancestor of ancestorsOf(nodes, id)) {
    const node = nodes[ancestor];
    if (node !== undefined) out.push(node);
  }
  return out;
}

function isEffectivelyHidden(nodes: NodeMap, id: NodeId): boolean {
  return chain(nodes, id).some((node) => !node.visible);
}

function isEffectivelyLocked(nodes: NodeMap, id: NodeId): boolean {
  return chain(nodes, id).some((node) => node.locked);
}

/**
 * Selectable bounds of a node. Groups own no meaningful box, so they measure
 * by their selectable content instead; frames measure by their own box.
 */
function selectableBounds(nodes: NodeMap, id: NodeId): Rect | null {
  const node = nodes[id];
  if (node === undefined) return null;
  if (node.type === 'group') {
    const content = descendantsOf(nodes, id).filter((child) => !isEffectivelyHidden(nodes, child));
    if (content.length === 0) return null;
    return worldBoundsOfMany(nodes, content);
  }
  return worldBounds(nodes, id);
}

/**
 * Nodes a marquee rectangle selects, in paint order (parents before children).
 *
 * Rules, Figma-flavoured and deliberate:
 * - Leaves (rect, ellipse, text, image) select when the marquee TOUCHES them.
 * - Containers (frame, group) select only when the marquee FULLY ENCLOSES
 *   them — dragging inside an artboard picks the shapes, not the artboard.
 * - A selected container prunes its descendants: an enclosed unit wins whole.
 * - The root is never selectable; hidden and locked subtrees are skipped,
 *   exactly like canvas clicks.
 *
 * Bounds are unclipped world bounds: content hanging past a clip frame still
 * selects by its true box. Clipped-precision selection can arrive with the
 * layout milestone if user testing asks for it.
 */
export function marqueeSelect(
  nodes: NodeMap,
  rootId: NodeId,
  marquee: Rect,
  options: MarqueeOptions = {},
): NodeId[] {
  if (marquee.width < 0 || marquee.height < 0) return [];
  const includeLocked = options.includeLocked ?? false;
  const includeHidden = options.includeHidden ?? false;
  // Pre-order: every parent is decided before its children, so pruning a
  // selected container's whole subtree is a single ancestor check.
  const selected: NodeId[] = [];
  const selectedSet = new Set<NodeId>();
  for (const id of descendantsOf(nodes, rootId)) {
    if (id === rootId) continue;
    const node = nodes[id];
    if (node === undefined) continue;
    if (!includeHidden && isEffectivelyHidden(nodes, id)) continue;
    if (!includeLocked && isEffectivelyLocked(nodes, id)) continue;
    if (ancestorsOf(nodes, id).some((ancestor) => selectedSet.has(ancestor))) continue;
    const bounds = selectableBounds(nodes, id);
    if (bounds === null) continue;
    const hit = isContainer(node) ? containsRect(marquee, bounds) : intersects(marquee, bounds);
    if (hit) {
      selected.push(id);
      selectedSet.add(id);
    }
  }
  return selected;
}

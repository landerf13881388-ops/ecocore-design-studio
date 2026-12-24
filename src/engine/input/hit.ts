import type { Matrix } from '../math/matrix';
import { IDENTITY, multiply, toInversePoint } from '../math/matrix';
import type { Vec2 } from '../math/vec2';
import type { NodeId } from '../scene/ids';
import type { CornerRadii, SceneNode } from '../scene/node';
import { resolveBoxedCornerRadii } from './corner';
import type { NodeMap } from '../scene/scene';
import { localMatrix, worldMatrix } from '../scene/scene';
import { hitPath } from '../scene/path';

export interface HitTestOptions {
  /**
   * Hit locked nodes too. Off by default: on the canvas, locked layers are
   * never clickable — they stay selectable through the layers panel instead.
   */
  readonly includeLocked?: boolean;
  /**
   * Extra grab radius in world units for line picking (callers pass screen
   * px over zoom). Lines always hit within half their stroke regardless.
   */
  readonly tolerance?: number;
}

interface ClipRegion {
  readonly matrix: Matrix;
  readonly width: number;
  readonly height: number;
  readonly corners: CornerRadii;
}

function pointSegmentDistance(point: Vec2, a: Vec2, b: Vec2): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const lengthSquared = abx * abx + aby * aby;
  if (lengthSquared === 0) return Math.hypot(point.x - a.x, point.y - a.y);
  const t = Math.max(
    0,
    Math.min(1, ((point.x - a.x) * abx + (point.y - a.y) * aby) / lengthSquared),
  );
  return Math.hypot(point.x - (a.x + t * abx), point.y - (a.y + t * aby));
}

/**
 * Point-in-fill test for the same (per-corner) rounded rectangle the renderer
 * paints. Accepts a uniform radius or a resolved per-corner array.
 */
export function containsRoundedRect(
  point: Vec2,
  width: number,
  height: number,
  cornerRadius: number | CornerRadii,
): boolean {
  if (point.x < 0 || point.y < 0 || point.x > width || point.y > height) return false;
  const radii = resolveBoxedCornerRadii(
    width,
    height,
    typeof cornerRadius === 'number'
      ? [cornerRadius, cornerRadius, cornerRadius, cornerRadius]
      : cornerRadius,
  );
  const [tl, tr, br, bl] = radii;
  if (tl === 0 && tr === 0 && br === 0 && bl === 0) return true;
  // Each rounded corner cuts its square region with an inward quarter arc;
  // everywhere else the full box counts as a hit.
  if (point.x < tl && point.y < tl) {
    return Math.hypot(point.x - tl, point.y - tl) <= tl;
  }
  if (point.x > width - tr && point.y < tr) {
    return Math.hypot(point.x - (width - tr), point.y - tr) <= tr;
  }
  if (point.x > width - br && point.y > height - br) {
    return Math.hypot(point.x - (width - br), point.y - (height - br)) <= br;
  }
  if (point.x < bl && point.y > height - bl) {
    return Math.hypot(point.x - bl, point.y - (height - bl)) <= bl;
  }
  return true;
}

function containsLocal(node: SceneNode, local: Vec2, tolerance: number): boolean {
  const { width, height } = node.size;
  if (node.type === 'line') {
    // The ink runs along the thin frame's local horizontal centreline.
    const start = { x: 0, y: height / 2 };
    const end = { x: width, y: height / 2 };
    const halfStroke = (node.strokes[0]?.width ?? 0) / 2;
    return pointSegmentDistance(local, start, end) <= Math.max(halfStroke, tolerance);
  }
  if (node.type === 'path') {
    return hitPath(node, local, tolerance);
  }
  if (node.type === 'ellipse') {
    const rx = width / 2;
    const ry = height / 2;
    if (rx <= 0 || ry <= 0) return false;
    const dx = (local.x - rx) / rx;
    const dy = (local.y - ry) / ry;
    return dx * dx + dy * dy <= 1;
  }
  if (node.type === 'rect' || node.type === 'frame' || node.type === 'image') {
    return containsRoundedRect(
      local,
      width,
      height,
      node.cornerRadii ?? node.cornerRadius,
    );
  }
  return local.x >= 0 && local.y >= 0 && local.x <= width && local.y <= height;
}

function insideClip(region: ClipRegion, point: Vec2): boolean {
  const local = toInversePoint(region.matrix, point);
  return local !== null && containsRoundedRect(
    local,
    region.width,
    region.height,
    region.corners,
  );
}

/** Groups paint nothing, so canvas clicks pass through them to whatever is below. */
function isHittable(node: SceneNode): boolean {
  return node.type !== 'group';
}

function hitTestWalk(
  nodes: NodeMap,
  id: NodeId,
  point: Vec2,
  includeLocked: boolean,
  firstOnly: boolean,
  parentMatrix: Matrix,
  clips: readonly ClipRegion[],
  ancestorLocked: boolean,
  hits: NodeId[],
  tolerance: number,
): void {
  if (firstOnly && hits.length > 0) return;
  const node = nodes[id];
  if (node === undefined || !node.visible) return;
  const locked = ancestorLocked || node.locked;
  if (locked && !includeLocked) return;

  // Local first (node space → parent space), then the threaded parent matrix.
  const matrix = multiply(localMatrix(node), parentMatrix);
  const childClips =
    node.type === 'frame' && node.clipsContent
      ? [
          ...clips,
          {
            matrix,
            width: node.size.width,
            height: node.size.height,
            corners: node.cornerRadii ?? [
              node.cornerRadius,
              node.cornerRadius,
              node.cornerRadius,
              node.cornerRadius,
            ],
          },
        ]
      : clips;

  // Children first, front to back: the walk meets the topmost node first.
  for (let i = node.children.length - 1; i >= 0; i -= 1) {
    if (firstOnly && hits.length > 0) return;
    const childId = node.children[i];
    if (childId === undefined) continue;
    hitTestWalk(
      nodes,
      childId,
      point,
      includeLocked,
      firstOnly,
      matrix,
      childClips,
      locked,
      hits,
      tolerance,
    );
  }

  if (firstOnly && hits.length > 0) return;
  if (!isHittable(node)) return;
  for (const clip of clips) {
    if (!insideClip(clip, point)) return;
  }
  const local = toInversePoint(matrix, point);
  if (local !== null && containsLocal(node, local, tolerance)) hits.push(id);
}

/**
 * Every node under a world-space point, topmost first.
 *
 * Mirrors the renderer exactly: hidden subtrees are skipped, locked subtrees are
 * skipped unless `includeLocked` is set, clipping frames hide the clipped parts
 * of their children, and rotation is honoured by testing in each node's local
 * space.
 */
export function hitTestAll(
  nodes: NodeMap,
  rootId: NodeId,
  point: Vec2,
  options: HitTestOptions = {},
): NodeId[] {
  const hits: NodeId[] = [];
  const includeLocked = options.includeLocked ?? false;
  const tolerance = options.tolerance ?? 0;
  hitTestWalk(nodes, rootId, point, includeLocked, false, IDENTITY, [], false, hits, tolerance);
  return hits;
}

/** The topmost node under a world-space point, or null over empty canvas. */
export function hitTest(
  nodes: NodeMap,
  rootId: NodeId,
  point: Vec2,
  options: HitTestOptions = {},
): NodeId | null {
  const hits: NodeId[] = [];
  const includeLocked = options.includeLocked ?? false;
  const tolerance = options.tolerance ?? 0;
  hitTestWalk(nodes, rootId, point, includeLocked, true, IDENTITY, [], false, hits, tolerance);
  return hits[0] ?? null;
}

/**
 * Exact shape- and rotation-aware hit test against a single target node (or group subtree)
 * in world coordinates. Transforms `worldPoint` into the node's local space via its inverse
 * world matrix so rotated rectangles, ellipses, rounded rectangles, lines, and vector paths
 * match their exact painted silhouettes instead of inflated axis-aligned bounding boxes.
 */
export function pointHitsNode(
  nodes: NodeMap,
  id: NodeId,
  worldPoint: Vec2,
  tolerance = 0,
): boolean {
  const node = nodes[id];
  if (node === undefined || !node.visible) return false;
  if (node.type === 'group') {
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const childId = node.children[i];
      if (childId !== undefined && pointHitsNode(nodes, childId, worldPoint, tolerance)) {
        return true;
      }
    }
    return false;
  }
  const wm = worldMatrix(nodes, id);
  const local = toInversePoint(wm, worldPoint);
  return local !== null && containsLocal(node, local, tolerance);
}

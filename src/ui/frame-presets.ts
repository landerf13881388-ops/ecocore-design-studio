import { bottom, right, worldBounds } from '../engine';
import type { NodeId, NodeMap, Rect, Vec2 } from '../engine';

export type FramePresetCategory = 'desktop' | 'phone' | 'tablet' | 'social';

export interface FramePreset {
  readonly id: string;
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly category: FramePresetCategory;
}

export interface FramePresetGroup {
  readonly id: FramePresetCategory;
  readonly label: string;
  readonly presets: readonly FramePreset[];
}

export const FRAME_PRESET_GROUPS: readonly FramePresetGroup[] = [
  {
    id: 'desktop',
    label: 'Desktop',
    presets: [
      { id: 'desktop-hd', name: 'Desktop HD', width: 1920, height: 1080, category: 'desktop' },
      { id: 'desktop-1440', name: 'Desktop', width: 1440, height: 900, category: 'desktop' },
      { id: 'macbook-pro-14', name: 'MacBook Pro 14"', width: 1512, height: 982, category: 'desktop' },
    ],
  },
  {
    id: 'phone',
    label: 'Phone',
    presets: [
      { id: 'mobile-hd', name: 'Mobile', width: 1080, height: 1920, category: 'phone' },
      { id: 'iphone-16-pro', name: 'iPhone 16 Pro', width: 402, height: 874, category: 'phone' },
      { id: 'android-compact', name: 'Android Compact', width: 412, height: 915, category: 'phone' },
    ],
  },
  {
    id: 'tablet',
    label: 'Tablet',
    presets: [
      { id: 'ipad-pro-11', name: 'iPad Pro 11"', width: 834, height: 1194, category: 'tablet' },
      { id: 'tablet-landscape', name: 'Tablet', width: 1024, height: 768, category: 'tablet' },
    ],
  },
  {
    id: 'social',
    label: 'Social & Slides',
    presets: [
      { id: 'social-square', name: 'Square Post', width: 1080, height: 1080, category: 'social' },
      { id: 'social-story', name: 'Story / Reel', width: 1080, height: 1920, category: 'social' },
      { id: 'slide-16-9', name: 'Slide 16:9', width: 1920, height: 1080, category: 'social' },
    ],
  },
];

export const ALL_FRAME_PRESETS: readonly FramePreset[] = FRAME_PRESET_GROUPS.flatMap(
  (group) => group.presets,
);

/**
 * Computes the Figma-style adjacent placement for a new preset artboard:
 * sits cleanly to the right of the rightmost existing artboard (aligned to its
 * top edge with a comfortable gap), or centered in the current viewport when
 * the document has no artboards yet.
 */
export function computeNextArtboardPosition(
  nodes: NodeMap,
  artboards: readonly NodeId[],
  size: { readonly width: number; readonly height: number },
  viewportCenter?: Vec2,
  gap = 80,
): Vec2 {
  let rightmostRight = Number.NEGATIVE_INFINITY;
  let rightmostTop = 0;
  let found = false;

  for (const id of artboards) {
    const node = nodes[id];
    if (node === undefined) continue;
    const bounds = worldBounds(nodes, id);
    if (bounds === null) continue;
    const r = right(bounds);
    if (!found || r > rightmostRight) {
      found = true;
      rightmostRight = r;
      rightmostTop = bounds.y;
    }
  }

  if (found) {
    return {
      x: Math.round(rightmostRight + gap),
      y: Math.round(rightmostTop),
    };
  }

  if (viewportCenter !== undefined) {
    return {
      x: Math.round(viewportCenter.x - size.width / 2),
      y: Math.round(viewportCenter.y - size.height / 2),
    };
  }

  return { x: 0, y: 0 };
}

/**
 * Figma-style Frame wrapping: when a user drags a new Frame around existing
 * unlocked visible siblings, any sibling whose visual center falls inside the
 * drawn Frame (and whose box is smaller than the Frame itself) is adopted into
 * the Frame in its original sibling order. Existing top-level Artboards are
 * never swallowed.
 */
export function findEnclosedAdoptionCandidates(
  nodes: NodeMap,
  parentId: NodeId,
  frameWorldBounds: Rect,
  excludeFrameId: NodeId,
  artboardIds: readonly NodeId[],
): NodeId[] {
  const parent = nodes[parentId];
  if (parent === undefined) return [];
  const frameArea = frameWorldBounds.width * frameWorldBounds.height;
  if (frameArea <= 1) return [];
  const artboardSet = new Set(artboardIds);
  const fLeft = frameWorldBounds.x;
  const fTop = frameWorldBounds.y;
  const fRight = right(frameWorldBounds);
  const fBottom = bottom(frameWorldBounds);

  const adopted: NodeId[] = [];
  for (const childId of parent.children) {
    if (childId === excludeFrameId) continue;
    if (artboardSet.has(childId)) continue;
    const child = nodes[childId];
    if (child === undefined || !child.visible || child.locked) continue;
    if (child.type === 'frame' && child.isArtboard) continue;
    const bounds = worldBounds(nodes, childId);
    if (bounds === null) continue;
    const childArea = bounds.width * bounds.height;
    if (childArea >= frameArea) continue;
    const cx = bounds.x + bounds.width / 2;
    const cy = bounds.y + bounds.height / 2;
    if (cx >= fLeft && cx <= fRight && cy >= fTop && cy <= fBottom) {
      adopted.push(childId);
    }
  }
  return adopted;
}

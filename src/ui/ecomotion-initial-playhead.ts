import {
  clipDurationMs,
  clipUsesChannelTracks,
  evaluateMotionClipAtTime,
  type MotionClip,
  type MotionTrackKind,
  type NodeId,
  type NodeMap,
} from '../engine';

const VISIBLE_EPSILON = 0.05;

function isNodeVisible(nodes: NodeMap, id: NodeId): boolean {
  const node = nodes[id];
  return node !== undefined && node.visible && node.opacity > VISIBLE_EPSILON;
}

/**
 * Picks the initial playhead timestamp (ms) when landing on an EcoMotion clip
 * (switching tabs, switching composition target, selecting a clip, or right
 * after Code-to-Design sync).
 *
 * Entrance clips converted from code (e.g. `calcPopIn` animating root opacity
 * from `0 -> 1`) would otherwise hide the entire artboard as an empty outline
 * at `t = 0ms` until clicked or played. When a clip hides the root (or all of
 * its visible direct children) at `0ms` while the resting design is visible,
 * land at the clip's visible settled frame (`durationMs`, falling back to the
 * midpoint for `0 -> 1 -> 0` pulses). Explicit scrubbing to `0ms` still shows
 * the true `opacity: 0` start keyframe, and pressing Play still rewinds to `0`.
 */
export function resolveInitialEcoMotionPlayheadMs(
  nodes: NodeMap,
  targetId: NodeId | null,
  clip: MotionClip | undefined,
  track: MotionTrackKind,
): number {
  if (targetId === null || clip === undefined) return 0;
  if (!isNodeVisible(nodes, targetId)) return 0;

  const hasLayerBars =
    clip.layerBars !== undefined && Object.keys(clip.layerBars).length > 0;
  if (!clipUsesChannelTracks(clip, track) && !hasLayerBars) {
    return 0;
  }

  const duration = clipDurationMs(clip, track);
  if (duration <= 0) return 0;

  const root = nodes[targetId]!;
  const atStart = evaluateMotionClipAtTime(nodes, targetId, clip, track, 0);
  const rootHiddenAtStart = atStart[targetId] !== undefined && !isNodeVisible(atStart, targetId);

  const visibleRestChildren = root.children.filter((cid) => isNodeVisible(nodes, cid));
  const allChildrenHiddenAtStart =
    !rootHiddenAtStart &&
    visibleRestChildren.length > 0 &&
    visibleRestChildren.every((cid) => !isNodeVisible(atStart, cid));

  if (!rootHiddenAtStart && !allChildrenHiddenAtStart) {
    return 0;
  }

  const isFrameVisible = (frameNodes: NodeMap): boolean => {
    if (!isNodeVisible(frameNodes, targetId)) return false;
    if (allChildrenHiddenAtStart) {
      return visibleRestChildren.some((cid) => isNodeVisible(frameNodes, cid));
    }
    return true;
  };

  const atEnd = evaluateMotionClipAtTime(nodes, targetId, clip, track, duration);
  if (isFrameVisible(atEnd)) return duration;

  const mid = Math.round(duration / 2);
  if (mid > 0 && mid < duration) {
    const atMid = evaluateMotionClipAtTime(nodes, targetId, clip, track, mid);
    if (isFrameVisible(atMid)) return mid;
  }

  return 0;
}

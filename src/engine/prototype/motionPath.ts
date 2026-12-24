import { applyToPoint, type Vec2 } from '../math';
import type { NodeId } from '../scene/ids';
import { worldMatrix, type NodeMap } from '../scene/scene';
import {
  clipDurationMs,
  evaluateMotionClipAtTime,
  getClipChannelTracks,
  getClipPresetBlocks,
  type MotionClip,
  type MotionTrackKind,
} from './motion';

export interface MotionPathKeyframeAnchor {
  readonly nodeId: NodeId;
  readonly timeMs: number;
  readonly worldPoint: Vec2;
  readonly localX: number;
  readonly localY: number;
}

export interface MotionPathSample {
  readonly nodeId: NodeId;
  readonly points: readonly Vec2[];
  readonly keyframePoints: readonly Vec2[];
  readonly keyframeAnchors: readonly MotionPathKeyframeAnchor[];
  readonly isSelected: boolean;
}

export interface MotionPathAnchorHit {
  readonly nodeId: NodeId;
  readonly timeMs: number;
  readonly anchor: MotionPathKeyframeAnchor;
}

/**
 * Computes After Effects-style uniform-time Motion Paths (including velocity-density dots
 * and draggable spatial keyframe anchors) for all layers whose X/Y position changes across
 * a clip (via manual channel keyframes OR motion presets).
 */
export function sampleLayerMotionPaths(
  nodes: NodeMap,
  rootId: NodeId,
  clip: MotionClip,
  track: MotionTrackKind,
  selectedIds: readonly NodeId[],
  samples = 30,
): readonly MotionPathSample[] {
  const chTracks = getClipChannelTracks(clip, track) ?? [];
  const presetBlocks = getClipPresetBlocks(clip, track) ?? [];
  const candidateNodes = new Set<NodeId>();
  const kfTimesByNode = new Map<NodeId, Set<number>>();

  for (const tr of chTracks) {
    if (tr.muted || (tr.channel !== 'x' && tr.channel !== 'y')) continue;
    if (tr.keyframes.length < 2) continue;
    candidateNodes.add(tr.nodeId);
    let set = kfTimesByNode.get(tr.nodeId);
    if (set === undefined) {
      set = new Set<number>();
      kfTimesByNode.set(tr.nodeId, set);
    }
    for (const kf of tr.keyframes) set.add(kf.timeMs);
  }

  for (const blk of presetBlocks) {
    if (blk.muted) continue;
    candidateNodes.add(blk.nodeId);
  }

  if (candidateNodes.size === 0) return [];

  const dur = Math.max(50, clipDurationMs(clip, track));
  const selectedSet = new Set(selectedIds);
  const clampedSamples = Math.max(8, Math.min(64, Math.round(samples)));
  const out: MotionPathSample[] = [];

  for (const nodeId of candidateNodes) {
    const points: Vec2[] = [];
    for (let i = 0; i <= clampedSamples; i++) {
      const t = (i / clampedSamples) * dur;
      const evalNodes = evaluateMotionClipAtTime(nodes, rootId, clip, track, t);
      const n = evalNodes[nodeId];
      if (n === undefined) continue;
      const wm = worldMatrix(evalNodes, nodeId);
      points.push(applyToPoint(wm, { x: n.size.width / 2, y: n.size.height / 2 }));
    }
    if (points.length < 2) continue;

    // Skip layers that have zero actual spatial travel (e.g. fade-only preset)
    let totalTravel = 0;
    for (let i = 1; i < points.length; i++) {
      const dx = points[i]!.x - points[i - 1]!.x;
      const dy = points[i]!.y - points[i - 1]!.y;
      totalTravel += Math.hypot(dx, dy);
    }
    if (totalTravel < 1.5) continue;

    const times = [...(kfTimesByNode.get(nodeId) ?? [])].sort((a, b) => a - b);
    const keyframePoints: Vec2[] = [];
    const keyframeAnchors: MotionPathKeyframeAnchor[] = [];
    for (const t of times) {
      const evalNodes = evaluateMotionClipAtTime(nodes, rootId, clip, track, t);
      const n = evalNodes[nodeId];
      if (n === undefined) continue;
      const wm = worldMatrix(evalNodes, nodeId);
      const worldPoint = applyToPoint(wm, { x: n.size.width / 2, y: n.size.height / 2 });
      keyframePoints.push(worldPoint);
      keyframeAnchors.push({
        nodeId,
        timeMs: t,
        worldPoint,
        localX: n.position.x,
        localY: n.position.y,
      });
    }

    out.push({
      nodeId,
      points,
      keyframePoints,
      keyframeAnchors,
      isSelected: selectedSet.has(nodeId),
    });
  }

  return out;
}

/**
 * Pure hit-test for draggable spatial Motion Path keyframe anchors in world coordinates.
 * Prioritizes selected layers first so overlapping paths always select the active layer's handle.
 */
export function hitTestMotionPathAnchor(
  paths: readonly {
    readonly nodeId: NodeId;
    readonly isSelected: boolean;
    readonly keyframeAnchors?: readonly MotionPathKeyframeAnchor[];
  }[],
  worldPoint: Vec2,
  radiusWorld: number,
): MotionPathAnchorHit | null {
  const r2 = radiusWorld * radiusWorld;
  const ordered = [...paths].sort((a, b) => Number(b.isSelected) - Number(a.isSelected));
  let best: MotionPathAnchorHit | null = null;
  let bestDist2 = r2;

  for (const path of ordered) {
    const anchors = path.keyframeAnchors;
    if (anchors === undefined || anchors.length === 0) continue;
    for (const anchor of anchors) {
      const dx = worldPoint.x - anchor.worldPoint.x;
      const dy = worldPoint.y - anchor.worldPoint.y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= bestDist2) {
        bestDist2 = d2;
        best = {
          nodeId: path.nodeId,
          timeMs: anchor.timeMs,
          anchor,
        };
      }
    }
    if (best !== null && path.isSelected) return best;
  }

  return best;
}

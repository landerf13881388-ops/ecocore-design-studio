/**
 * Imperative 60Hz Motion Playback Clock, Dirty-Only Frame Evaluator, and
 * Z-Order-Safe Static Playback Backdrop Helpers (Studio v68.1).
 *
 * Keeps live playback completely off the React reconciliation hot path:
 * - `MotionPlaybackClock` streams `timeMs` directly to CanvasStage, Timeline
 *   playhead lines, Graph Editor playhead, and timecode refs via subscribers.
 * - `prepareClipPlaybackPlan` pre-sorts active tracks/presets once and evaluates
 *   each frame into an O(1) `Object.create(sceneNodes)` overlay so 500+ static
 *   layers are never copied per frame.
 * - `computePlaybackStaticOccluders` + `playbackFrameHasOrderOverlap` reuse the
 *   world-space Z-order occlusion invariant so playback can blit a cached static
 *   backdrop when unobstructed and fall back to full document-order painting the
 *   moment a moving layer crosses behind a static foreground layer.
 */

import type { Rect } from '../math';
import type { NodeId } from '../scene/ids';
import type { SceneNode } from '../scene/node';
import { descendantsOf, worldBounds, type NodeMap } from '../scene/scene';
import {
  applyChannelValue,
  cloneChannelValue,
  evaluateChannelKeyframeCurve,
  interpolateChannelValues,
  sortChannelKeyframes,
  type MotionChannelKeyframe,
  type MotionChannelTrack,
  type MotionChannelValue,
} from './channelMotion';
import {
  applyLayerBarsVisibility,
  evaluateMotionAtTime,
  evaluateMotionCompositionAtTime,
  getClipChannelTracks,
  getClipPresetBlocks,
  getMotionClips,
  type MotionClip,
  type MotionTimeline,
  type MotionTrackKind,
} from './motion';
import { evaluatePresetBlockOnNode, type MotionPresetBlock } from './motionPresets';

export type PlaybackClockListener = (timeMs: number, isPlaying: boolean) => void;

/**
 * Lightweight imperative pub/sub clock for 60Hz EcoMotion playback & scrubbing.
 * Emits directly to canvas/DOM subscribers with zero React state churn.
 */
export class MotionPlaybackClock {
  private timeMs = 0;
  private playing = false;
  private readonly listeners = new Set<PlaybackClockListener>();

  getMs(): number {
    return this.timeMs;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  emit(timeMs: number, playing: boolean): void {
    const safeMs = Number.isFinite(timeMs) ? Math.max(0, timeMs) : 0;
    if (this.timeMs === safeMs && this.playing === playing) return;
    this.timeMs = safeMs;
    this.playing = playing;
    for (const listener of this.listeners) {
      listener(safeMs, playing);
    }
  }

  subscribe(listener: PlaybackClockListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  listenerCount(): number {
    return this.listeners.size;
  }
}

export interface AnimatedRootsSummary {
  readonly animatedNodeIds: readonly NodeId[];
  readonly minimalRoots: readonly NodeId[];
  readonly backdropEligible: boolean;
}

/**
 * Collapses a set of node ids to minimal non-nested roots so `includeRoots`
 * rendering paints each moving subtree exactly once.
 */
export function collapseToMinimalRoots(
  sceneNodes: NodeMap,
  ids: Iterable<NodeId>,
): readonly NodeId[] {
  const idSet = new Set<NodeId>();
  for (const id of ids) {
    if (sceneNodes[id] !== undefined) idSet.add(id);
  }
  const minimal: NodeId[] = [];
  for (const id of idSet) {
    let cur = sceneNodes[id]?.parent ?? null;
    let coveredByAncestor = false;
    let guard = 0;
    while (cur !== null && guard < 64) {
      guard++;
      if (idSet.has(cur)) {
        coveredByAncestor = true;
        break;
      }
      cur = sceneNodes[cur]?.parent ?? null;
    }
    if (!coveredByAncestor) minimal.push(id);
  }
  return minimal;
}

/**
 * Collects all layer IDs affected by a single `MotionClip` on `track`, plus
 * whether the clip is safe for Static Backdrop caching during playback.
 */
export function collectAnimatedClipRoots(
  sceneNodes: NodeMap,
  rootId: NodeId,
  clip: MotionClip,
  track: MotionTrackKind,
): AnimatedRootsSummary {
  const chTracks = getClipChannelTracks(clip, track);
  const pBlocks = getClipPresetBlocks(clip, track);
  const isChannelMode = chTracks !== undefined || pBlocks !== undefined;
  const affected = new Set<NodeId>();

  if (isChannelMode) {
    if (chTracks !== undefined) {
      for (const tr of chTracks) {
        if (tr.muted === true || tr.keyframes.length === 0) continue;
        if (sceneNodes[tr.nodeId] !== undefined) affected.add(tr.nodeId);
      }
    }
    if (pBlocks !== undefined) {
      for (const blk of pBlocks) {
        if (blk.muted === true) continue;
        if (sceneNodes[blk.nodeId] !== undefined) affected.add(blk.nodeId);
      }
    }
  } else {
    // Legacy snapshot clips can alter any descendant in the root subtree.
    for (const id of descendantsOf(sceneNodes, rootId, true)) {
      affected.add(id);
    }
  }

  let hasSolo = false;
  if (clip.layerBars !== undefined) {
    for (const [id, bar] of Object.entries(clip.layerBars)) {
      if (sceneNodes[id] === undefined) continue;
      if (bar.solo === true) hasSolo = true;
      affected.add(id);
    }
  }

  const minimalRoots = collapseToMinimalRoots(sceneNodes, affected);
  const rootAnimated = affected.has(rootId);
  const backdropEligible =
    isChannelMode &&
    !hasSolo &&
    !rootAnimated &&
    minimalRoots.length > 0 &&
    minimalRoots.every((id) => sceneNodes[id]?.parent !== null);

  return {
    animatedNodeIds: [...affected],
    minimalRoots,
    backdropEligible,
  };
}

/** Collects affected layer IDs across all concurrent clips of a composition timeline. */
export function collectAnimatedCompositionRoots(
  sceneNodes: NodeMap,
  rootId: NodeId,
  timeline: MotionTimeline,
  track: MotionTrackKind,
): AnimatedRootsSummary {
  const clips = getMotionClips(timeline);
  const combined = new Set<NodeId>();
  let allEligible = clips.length > 0;
  for (const clip of clips) {
    const summary = collectAnimatedClipRoots(sceneNodes, rootId, clip, track);
    for (const id of summary.animatedNodeIds) combined.add(id);
    if (!summary.backdropEligible) allEligible = false;
  }
  const minimalRoots = collapseToMinimalRoots(sceneNodes, combined);
  return {
    animatedNodeIds: [...combined],
    minimalRoots,
    backdropEligible: allEligible && minimalRoots.length > 0 && !combined.has(rootId),
  };
}

interface PreparedChannelTrack {
  readonly track: MotionChannelTrack;
  readonly sortedKeyframes: readonly MotionChannelKeyframe[];
  readonly firstNumericValue: number | null;
}

function samplePreparedTrackAtTime(
  prepared: PreparedChannelTrack,
  timeMs: number,
  ignoreEasing: boolean,
): MotionChannelValue | null {
  const sorted = prepared.sortedKeyframes;
  const len = sorted.length;
  if (len === 0) return null;
  const first = sorted[0]!;
  if (len === 1 || timeMs <= first.timeMs) {
    return cloneChannelValue(first.value);
  }
  const last = sorted[len - 1]!;
  if (timeMs >= last.timeMs) {
    return cloneChannelValue(last.value);
  }
  // Binary search or fast linear scan (most tracks have 2-8 keyframes)
  for (let i = 0; i < len - 1; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    if (timeMs >= a.timeMs && timeMs <= b.timeMs) {
      const span = b.timeMs - a.timeMs;
      if (span <= 0) return cloneChannelValue(b.value);
      const rawT = (timeMs - a.timeMs) / span;
      const easedT = ignoreEasing ? rawT : evaluateChannelKeyframeCurve(b, rawT, span);
      return interpolateChannelValues(prepared.track.channel, a.value, b.value, easedT);
    }
  }
  return cloneChannelValue(last.value);
}

export interface PreparedPlaybackPlan {
  readonly rootId: NodeId;
  readonly animatedNodeIds: readonly NodeId[];
  readonly minimalRoots: readonly NodeId[];
  readonly backdropEligible: boolean;
  readonly isEmpty: boolean;
  /** Evaluates a frame into a lightweight prototype-overlay `NodeMap` without copying static layers. */
  readonly evaluate: (timeMs: number) => NodeMap | undefined;
}

/**
 * Pre-compiles a `MotionClip` once for fast 60fps dirty-only frame evaluation.
 * Guarantees 100% numeric & visibility parity with `evaluateMotionClipAtTime`.
 */
export function prepareClipPlaybackPlan(
  sceneNodes: NodeMap,
  rootId: NodeId,
  clip: MotionClip,
  track: MotionTrackKind,
  options: {
    readonly ignoreEasing?: boolean;
    readonly additiveTransformOverlay?: boolean;
    readonly respectSolo?: boolean;
  } = {},
): PreparedPlaybackPlan {
  const chTracks = getClipChannelTracks(clip, track);
  const pBlocks = getClipPresetBlocks(clip, track);
  const hasLayerBars =
    clip.layerBars !== undefined && Object.keys(clip.layerBars).length > 0;
  const isChannelMode = chTracks !== undefined || pBlocks !== undefined;
  const summary = collectAnimatedClipRoots(sceneNodes, rootId, clip, track);

  if (
    isChannelMode &&
    (chTracks === undefined || chTracks.length === 0) &&
    (pBlocks === undefined || pBlocks.length === 0) &&
    !hasLayerBars
  ) {
    return {
      rootId,
      animatedNodeIds: [],
      minimalRoots: [],
      backdropEligible: false,
      isEmpty: true,
      evaluate: () => undefined,
    };
  }

  if (!isChannelMode) {
    const kfs =
      track === 'reverse' &&
      clip.reverseKeyframes !== undefined &&
      clip.reverseKeyframes.length >= 2
        ? clip.reverseKeyframes
        : clip.keyframes;
    return {
      rootId,
      animatedNodeIds: summary.animatedNodeIds,
      minimalRoots: summary.minimalRoots,
      backdropEligible: false,
      isEmpty: false,
      evaluate: (timeMs: number) => {
        const evaluated = evaluateMotionAtTime(
          sceneNodes,
          rootId,
          kfs,
          timeMs,
          undefined,
          undefined,
          options.ignoreEasing === true,
        );
        return hasLayerBars
          ? applyLayerBarsVisibility(evaluated, rootId, clip, timeMs, {
              respectSolo: options.respectSolo !== false,
            })
          : evaluated;
      },
    };
  }

  const preparedTracks: PreparedChannelTrack[] = [];
  if (chTracks !== undefined) {
    for (const tr of chTracks) {
      if (tr.muted === true || tr.keyframes.length === 0) continue;
      if (sceneNodes[tr.nodeId] === undefined) continue;
      const sortedKeyframes = sortChannelKeyframes(tr.keyframes);
      const fv = sortedKeyframes[0]?.value;
      preparedTracks.push({
        track: tr,
        sortedKeyframes,
        firstNumericValue: typeof fv === 'number' ? fv : null,
      });
    }
  }

  const preparedBlocks: MotionPresetBlock[] =
    pBlocks !== undefined
      ? pBlocks
          .filter((b) => b.muted !== true && sceneNodes[b.nodeId] !== undefined)
          .sort((a, b) => a.startMs - b.startMs)
      : [];

  const ignoreEasing = options.ignoreEasing === true;
  const additiveOverlay = options.additiveTransformOverlay === true;
  const respectSolo = options.respectSolo !== false;

  const evaluate = (timeMs: number): NodeMap => {
    // O(1) prototype-linked overlay: reads static nodes straight from `sceneNodes`
    // without allocating/copying hundreds of untouched node keys every frame.
    // Note: `sceneNodes` may be Object.freeze()'d by DocumentStore, so shadowing
    // an existing read-only prototype key MUST use Object.defineProperty.
    let overlay: Record<NodeId, SceneNode> | null = null;
    const setOverlayNode = (id: NodeId, next: SceneNode): void => {
      if (overlay === null) {
        overlay = Object.create(sceneNodes) as Record<NodeId, SceneNode>;
      }
      if (Object.prototype.hasOwnProperty.call(overlay, id)) {
        overlay[id] = next;
      } else {
        Object.defineProperty(overlay, id, {
          value: next,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      }
    };

    for (let i = 0; i < preparedTracks.length; i++) {
      const pt = preparedTracks[i]!;
      const tr = pt.track;
      const current = (overlay ?? sceneNodes)[tr.nodeId];
      if (current === undefined) continue;
      const sampled = samplePreparedTrackAtTime(pt, timeMs, ignoreEasing);
      if (sampled === null) continue;

      let appliedValue: MotionChannelValue = sampled;
      if (
        additiveOverlay &&
        typeof sampled === 'number' &&
        pt.firstNumericValue !== null &&
        (tr.channel === 'x' ||
          tr.channel === 'y' ||
          tr.channel === 'width' ||
          tr.channel === 'height' ||
          tr.channel === 'rotation')
      ) {
        const delta = sampled - pt.firstNumericValue;
        const baseVal =
          tr.channel === 'x'
            ? current.position.x
            : tr.channel === 'y'
              ? current.position.y
              : tr.channel === 'width'
                ? current.size.width
                : tr.channel === 'height'
                  ? current.size.height
                  : current.rotation;
        appliedValue =
          tr.channel === 'width' || tr.channel === 'height'
            ? Math.max(0, baseVal + delta)
            : baseVal + delta;
      } else if (
        tr.nodeId === rootId &&
        (tr.channel === 'x' || tr.channel === 'y') &&
        typeof sampled === 'number' &&
        pt.firstNumericValue !== null
      ) {
        const baseCoord = tr.channel === 'x' ? current.position.x : current.position.y;
        appliedValue = baseCoord + (sampled - pt.firstNumericValue);
      }

      setOverlayNode(tr.nodeId, applyChannelValue(current, tr.channel, appliedValue));
    }

    for (let i = 0; i < preparedBlocks.length; i++) {
      const blk = preparedBlocks[i]!;
      const current = (overlay ?? sceneNodes)[blk.nodeId];
      if (current === undefined) continue;
      setOverlayNode(
        blk.nodeId,
        evaluatePresetBlockOnNode(current, blk, clip.trigger, timeMs, ignoreEasing),
      );
    }

    const working: NodeMap = overlay ?? sceneNodes;
    if (!hasLayerBars) return working;
    return applyLayerBarsVisibility(working, rootId, clip, timeMs, { respectSolo });
  };

  return {
    rootId,
    animatedNodeIds: summary.animatedNodeIds,
    minimalRoots: summary.minimalRoots,
    backdropEligible: summary.backdropEligible,
    isEmpty: false,
    evaluate,
  };
}

/** Pre-compiles a multi-clip composition playback plan (used when Play All is active). */
export function prepareCompositionPlaybackPlan(
  sceneNodes: NodeMap,
  rootId: NodeId,
  timeline: MotionTimeline,
  track: MotionTrackKind,
): PreparedPlaybackPlan {
  const summary = collectAnimatedCompositionRoots(sceneNodes, rootId, timeline, track);
  return {
    rootId,
    animatedNodeIds: summary.animatedNodeIds,
    minimalRoots: summary.minimalRoots,
    backdropEligible: summary.backdropEligible,
    isEmpty: summary.animatedNodeIds.length === 0,
    evaluate: (timeMs: number) =>
      evaluateMotionCompositionAtTime(sceneNodes, rootId, timeline, timeMs, track),
  };
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

/**
 * Collects world-space bounding boxes of static visible leaves painted AFTER
 * the earliest animated root in document paint order. If any animated root's
 * live bounds overlap one of these occluders, a backdrop blit would draw the
 * animated layer on top of a static foreground layer and must fall back to a
 * full document-order render.
 */
export function computePlaybackStaticOccluders(
  sceneNodes: NodeMap,
  docRootId: NodeId,
  animatedRoots: readonly NodeId[],
): readonly Rect[] {
  if (animatedRoots.length === 0) return [];
  const rootNode = sceneNodes[docRootId];
  if (rootNode === undefined) return [];

  const animatedSet = new Set<NodeId>(animatedRoots);
  const animatedDescendants = new Set<NodeId>();
  for (const id of animatedRoots) {
    for (const d of descendantsOf(sceneNodes, id, true)) {
      animatedDescendants.add(d);
    }
  }

  let seenAnimated = false;
  const occluders: Rect[] = [];

  const visit = (id: NodeId): void => {
    const node = sceneNodes[id];
    if (node === undefined || !node.visible) return;
    if (animatedSet.has(id)) {
      seenAnimated = true;
      return;
    }
    if (animatedDescendants.has(id)) return;

    const isContainerOnly = id === docRootId || node.type === 'group';
    if (seenAnimated && !isContainerOnly && node.parent !== docRootId) {
      const b = worldBounds(sceneNodes, id);
      if (b !== null && b.width > 0 && b.height > 0) {
        occluders.push(b);
      }
    }
    for (const childId of node.children) {
      visit(childId);
    }
  };

  visit(docRootId);
  return occluders;
}

function nodeVisualBleedPad(node: SceneNode): number {
  let pad = 0;
  const ds = node.effects?.dropShadow;
  if (ds !== undefined && ds.visible && ds.opacity > 0.002) {
    pad = Math.max(pad, Math.max(0, ds.blur) + Math.max(Math.abs(ds.x), Math.abs(ds.y)));
  }
  const lb = node.effects?.layerBlur;
  if (lb !== undefined && lb.visible && lb.radius > 0.05) {
    pad = Math.max(pad, lb.radius * 2);
  }
  if ('strokes' in node && Array.isArray(node.strokes)) {
    for (let i = 0; i < node.strokes.length; i++) {
      const s = node.strokes[i];
      if (s !== undefined && s.width > 0) {
        pad = Math.max(pad, s.width);
      }
    }
  }
  return pad;
}

/**
 * Checks whether any animated root (or visible descendant, including DropShadow /
 * Glow / Blur / Stroke visual bleed) in `evaluatedNodes` overlaps any static
 * foreground occluder computed by `computePlaybackStaticOccluders`.
 */
export function playbackFrameHasOrderOverlap(
  occluders: readonly Rect[],
  evaluatedNodes: NodeMap,
  animatedRoots: readonly NodeId[],
): boolean {
  if (occluders.length === 0 || animatedRoots.length === 0) return false;
  for (let i = 0; i < animatedRoots.length; i++) {
    const rootId = animatedRoots[i]!;
    const rootNode = evaluatedNodes[rootId];
    if (rootNode === undefined || !rootNode.visible) continue;
    const ids = descendantsOf(evaluatedNodes, rootId, true);
    for (let k = 0; k < ids.length; k++) {
      const id = ids[k]!;
      const node = evaluatedNodes[id];
      if (node === undefined || !node.visible) continue;
      const b = worldBounds(evaluatedNodes, id);
      if (b === null) continue;
      const pad = nodeVisualBleedPad(node);
      const padded: Rect =
        pad > 0
          ? {
              x: b.x - pad,
              y: b.y - pad,
              width: b.width + pad * 2,
              height: b.height + pad * 2,
            }
          : b;
      for (let j = 0; j < occluders.length; j++) {
        if (rectsOverlap(padded, occluders[j]!)) return true;
      }
    }
  }
  return false;
}

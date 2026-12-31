import type { Vec2 } from '../math/vec2';
import { createId } from '../scene/ids';
import type { NodeId } from '../scene/ids';
import type { PathNode, SceneNode } from '../scene/node';
import { withPathMirrors } from '../scene/node';
import { descendantsOf, worldMatrix } from '../scene/scene';
import type { NodeMap } from '../scene/scene';
import { pointHitsNode } from '../input/hit';
import type { FrameHotspotRect, PrototypeEasing } from './prototype';
import { buildHotspotGeometry, evaluateEasing, interpolateSceneNode } from './prototype';
import type { MotionChannelTrack } from './channelMotion';
import {
  applyPivotRotationCompensation,
  channelTracksDurationMs,
  evaluateChannelTracksAtTime,
  remapChannelTracksIds,
  sampleSpatialPositionAndTangent,
} from './channelMotion';
import type { MotionPresetBlock } from './motionPresets';
import {
  evaluatePresetBlocksAtTime,
  presetBlocksDurationMs,
  remapPresetBlocksIds,
} from './motionPresets';

/** Trigger that drives an In-Place Keyframe Motion Timeline in Present mode (v57.0). */
export type MotionTrigger = 'click' | 'hover' | 'press' | 'auto';

export const MOTION_TRIGGERS: readonly MotionTrigger[] = ['click', 'hover', 'press', 'auto'];

/**
 * Playback behavior for an In-Place Keyframe Motion Timeline:
 * - `toggle`: Click 1 plays Forward (`0 -> duration`), Click 2 plays Reverse (`duration -> 0`) or custom Return track.
 * - `once`: Plays Forward (`0 -> duration`) from start each time triggered.
 * - `loop`: Repeats Forward (`0 -> duration -> 0 ...`) continuously.
 * - `ping-pong`: Alternates Forward and Reverse continuously.
 */
export type MotionPlaybackMode = 'toggle' | 'once' | 'loop' | 'ping-pong';

export const MOTION_PLAYBACK_MODES: readonly MotionPlaybackMode[] = [
  'toggle',
  'once',
  'loop',
  'ping-pong',
];

/** Which track on a `MotionTimeline` is being edited or played. */
export type MotionTrackKind = 'forward' | 'reverse';

/**
 * A captured keyframe snapshot of a component/group/node and all of its descendants
 * at a timestamp `timeMs`. Stored canonically so `PathNode` contours survive JSON save/load.
 */
export interface MotionKeyframe {
  readonly id: string;
  readonly name: string;
  /** Timestamp along the timeline in milliseconds (>= 0). */
  readonly timeMs: number;
  /** Easing curve applied while interpolating from the previous keyframe into this one. */
  readonly easing: PrototypeEasing;
  /** Snapshot of the animated root node + descendants keyed by `NodeId`. */
  readonly nodes: Readonly<Record<NodeId, SceneNode>>;
}

/** After Effects-style muted semantic color label tags for timeline layers. */
export type MotionLayerColorTag = 'cobalt' | 'violet' | 'teal' | 'amber' | 'rose' | 'slate';

export const MOTION_LAYER_COLOR_TAGS: readonly MotionLayerColorTag[] = [
  'cobalt',
  'violet',
  'teal',
  'amber',
  'rose',
  'slate',
];

/**
 * Per-layer timeline bar state inside a `MotionClip` (After Effects In/Out bar + switches).
 * Layers outside `[inMs, outMs]` are automatically hidden during playback, Present mode, and export.
 */
export interface MotionLayerBar {
  readonly inMs: number;
  readonly outMs: number;
  readonly colorTag?: MotionLayerColorTag | undefined;
  readonly hidden?: boolean | undefined;
  readonly solo?: boolean | undefined;
  readonly locked?: boolean | undefined;
  /** Optional normalized rotation pivot point (`0..1`, default center `{ x: 0.5, y: 0.5 }`). */
  readonly anchorPoint?: { readonly x: number; readonly y: number } | undefined;
  /** When true, rotates the layer automatically along its motion trajectory tangent. */
  readonly autoOrient?: boolean | undefined;
}

/** Playable loop bracket inside a clip (`B` = start, `N` = end, After Effects Work Area). */
export interface MotionWorkArea {
  readonly startMs: number;
  readonly endMs: number;
}

/** Named cue marker pinned to a timestamp on a clip ruler (exports to Lottie & GSAP labels). */
export interface MotionMarker {
  readonly id: string;
  readonly timeMs: number;
  readonly label: string;
  readonly color?: string | undefined;
}

/** Resolves a safe clamped playback speed multiplier (`0.1..5`, default `1`). */
export function resolveClipPlaybackRate(
  clip: Pick<MotionClip, 'playbackRate'>,
): number {
  const raw = clip.playbackRate;
  if (raw === undefined || !Number.isFinite(raw)) return 1;
  return Math.max(0.1, Math.min(5, raw));
}

/**
 * A single named animation clip on a component (v58.0 Multi-Clip Motion).
 * A component can own multiple independent clips — e.g. "Switch" (On click, Toggle + custom Return),
 * "Hover" (While hovering), and "Press" (While pressing) — all authored in-place on the same layers.
 */
export interface MotionClip {
  readonly id: string;
  readonly name: string;
  readonly trigger: MotionTrigger;
  readonly mode: MotionPlaybackMode;
  /** Forward keyframes sorted ascending by `timeMs` (legacy snapshot support; >= 2 for legacy clips). */
  readonly keyframes: readonly MotionKeyframe[];
  /**
   * Optional custom Return clip for asymmetric toggle/hover-leave motion
   * (e.g. water-droplet tail stretching right on `Off -> On` and left on `On -> Off`).
   */
  readonly reverseKeyframes?: readonly MotionKeyframe[] | undefined;
  /** Optional explicit clip duration in ms (used by pure channel-mode EcoMotion clips). */
  readonly durationMs?: number | undefined;
  /** Optional explicit custom Return track duration in ms so trimming Return presets never shrinks Return Render Range. */
  readonly reverseDurationMs?: number | undefined;
  /**
   * Phase 3 (EcoMotion): Non-destructive Property-Channel tracks storing ONLY animated
   * properties per layer so live Design edits to untouched properties are never overwritten.
   */
  readonly channelTracks?: readonly MotionChannelTrack[] | undefined;
  /** Optional custom Return channel tracks for asymmetric reverse animation. */
  readonly reverseChannelTracks?: readonly MotionChannelTrack[] | undefined;
  /**
   * Phase 3B (DaVinci Resolve Preset Clips): First-class visual preset clip blocks
   * placed directly on layers, supporting left/right trim, slide, curve sculpting, and bake.
   */
  readonly presetBlocks?: readonly MotionPresetBlock[] | undefined;
  /** Optional custom Return preset clip blocks for asymmetric reverse animation. */
  readonly reversePresetBlocks?: readonly MotionPresetBlock[] | undefined;
  /**
   * Optional explicit hit-test target layer for interactive composition/artboard clips.
   * When omitted, Present mode automatically hit-tests the clip's animated layers.
   */
  readonly hitTargetNodeId?: NodeId | undefined;
  /**
   * v68.0 (After Effects Layer Bars): Per-layer In/Out timing windows, color labels,
   * and Hide/Solo/Lock timeline switches. Omitted layers span `[0, clipDuration]` cleanly.
   */
  readonly layerBars?: Readonly<Record<NodeId, MotionLayerBar>> | undefined;
  /**
   * v68.0 (After Effects Work Area): Optional playback loop bracket `[startMs, endMs]`
   * set via `B` / `N` shortcuts or dragging ruler work-area handles.
   */
  readonly workArea?: MotionWorkArea | undefined;
  /** Phase 3: Named ruler cue markers exported cleanly to Lottie `markers` and GSAP labels. */
  readonly markers?: readonly MotionMarker[] | undefined;
  /** Phase 3: Non-destructive playback speed multiplier (`0.1..5`, default `1`). */
  readonly playbackRate?: number | undefined;
}

/**
 * In-Place Keyframe Motion Timeline stored directly on ANY SceneNode (Group, Frame, or Shape).
 * Top-level `trigger`/`mode`/`keyframes`/`reverseKeyframes` mirror `clips[0]` for 100%
 * backwards compatibility with v57.0/v57.1 documents and callers.
 */
export interface MotionTimeline {
  readonly trigger: MotionTrigger;
  readonly mode: MotionPlaybackMode;
  /** Forward keyframes of the primary clip sorted ascending by `timeMs` (always >= 2 keyframes). */
  readonly keyframes: readonly MotionKeyframe[];
  /** Optional custom Return clip of the primary clip. */
  readonly reverseKeyframes?: readonly MotionKeyframe[] | undefined;
  /** v58.0: Ordered list of independent animation clips owned by this component. */
  readonly clips?: readonly MotionClip[] | undefined;
}

export const DEFAULT_PRIMARY_CLIP_ID = 'clip-primary';

/** Deeply clones a single `SceneNode` cleanly for keyframe storage (stripping nested `motion`). */
export function cloneNodeForMotionSnapshot(node: SceneNode): SceneNode {
  const cloned = JSON.parse(JSON.stringify(node)) as SceneNode & { motion?: unknown };
  delete cloned.motion;
  if (cloned.type === 'path') {
    return withPathMirrors(cloned as Omit<PathNode, 'points' | 'closed'>);
  }
  return cloned as SceneNode;
}

/** Deeply clones a keyframe node snapshot map. */
export function cloneMotionSnapshotMap(
  src: Readonly<Record<NodeId, SceneNode>>,
): Readonly<Record<NodeId, SceneNode>> {
  const out: Record<NodeId, SceneNode> = {};
  for (const [id, n] of Object.entries(src)) {
    out[id] = cloneNodeForMotionSnapshot(n);
  }
  return out;
}

/** Captures a deep, canonical snapshot of `rootId` and all its descendants from `nodes`. */
export function captureMotionSnapshot(
  nodes: NodeMap,
  rootId: NodeId,
): Readonly<Record<NodeId, SceneNode>> {
  const out: Record<NodeId, SceneNode> = {};
  const ids = descendantsOf(nodes, rootId, true);
  for (const id of ids) {
    const n = nodes[id];
    if (n === undefined) continue;
    out[id] = cloneNodeForMotionSnapshot(n);
  }
  return out;
}

/** Sorts keyframes ascending by `timeMs`, clamping negative timestamps to 0. */
export function sortMotionKeyframes(
  keyframes: readonly MotionKeyframe[],
): readonly MotionKeyframe[] {
  return [...keyframes]
    .map((kf) => ({
      ...kf,
      timeMs: Math.max(0, Math.round(kf.timeMs)),
    }))
    .sort((a, b) => a.timeMs - b.timeMs);
}

/** Returns all clips on `timeline` (synthesizing a canonical primary clip for v57.0/v57.1 docs). */
export function getMotionClips(timeline: MotionTimeline): readonly MotionClip[] {
  if (timeline.clips !== undefined && timeline.clips.length > 0) {
    return timeline.clips;
  }
  return [
    {
      id: DEFAULT_PRIMARY_CLIP_ID,
      name: 'Motion 1',
      trigger: timeline.trigger,
      mode: timeline.mode,
      keyframes: timeline.keyframes,
      ...(timeline.reverseKeyframes !== undefined
        ? { reverseKeyframes: timeline.reverseKeyframes }
        : {}),
    },
  ];
}

/** Resolves a clip by `clipId` (falling back to the primary clip `clips[0]`). */
export function getMotionClip(
  timeline: MotionTimeline,
  clipId?: string,
): MotionClip {
  const clips = getMotionClips(timeline);
  if (clipId !== undefined) {
    const found = clips.find((c) => c.id === clipId);
    if (found !== undefined) return found;
  }
  return clips[0]!;
}

/** Builds a canonical `MotionTimeline` from a non-empty list of clips (mirroring `clips[0]` at top level). */
export function normalizeMotionTimeline(clips: readonly MotionClip[]): MotionTimeline {
  const primary = clips[0]!;
  return {
    trigger: primary.trigger,
    mode: primary.mode,
    keyframes: primary.keyframes,
    ...(primary.reverseKeyframes !== undefined
      ? { reverseKeyframes: primary.reverseKeyframes }
      : {}),
    clips,
  };
}

/**
 * True when `clip` actually contains animation data (at least 2 snapshot keyframes
 * or at least one unmuted channel track with keyframes). Prevents empty cleared
 * clips from acting as invisible click-stealing shells in Present mode.
 */
export function clipHasAnimation(clip: MotionClip): boolean {
  if (clip.keyframes.length >= 2) return true;
  const hasLiveTrack = (tracks?: readonly MotionChannelTrack[]): boolean =>
    tracks !== undefined && tracks.some((tr) => tr.muted !== true && tr.keyframes.length > 0);
  const hasLiveBlocks = (blocks?: readonly MotionPresetBlock[]): boolean =>
    blocks !== undefined && blocks.some((b) => b.muted !== true);
  return (
    hasLiveTrack(clip.channelTracks) ||
    hasLiveTrack(clip.reverseChannelTracks) ||
    hasLiveBlocks(clip.presetBlocks) ||
    hasLiveBlocks(clip.reversePresetBlocks)
  );
}

/**
 * Drops flat / single-keyframe channels whose value never changes across the clip
 * (e.g. untouched W/H/Rotate tracks left over after `Key All Transform`).
 */
export function trimUnusedChannelTracks(
  tracks: readonly MotionChannelTrack[],
): readonly MotionChannelTrack[] {
  return tracks.filter((tr) => {
    if (tr.keyframes.length < 2) return false;
    const first = JSON.stringify(tr.keyframes[0]!.value);
    for (let i = 1; i < tr.keyframes.length; i++) {
      if (JSON.stringify(tr.keyframes[i]!.value) !== first) {
        return true;
      }
    }
    return false;
  });
}

/** True when at least one animated clip on `timeline` responds to pointer interaction (non-auto). */
export function hasInteractiveMotionTrigger(timeline: MotionTimeline | undefined): boolean {
  if (timeline === undefined) return false;
  return getMotionClips(timeline).some(
    (clip) => clip.trigger !== 'auto' && clipHasAnimation(clip),
  );
}

/** Returns the active keyframe array for `track` (`forward` or optional `reverse`) on `clipId` (or primary clip). */
export function getMotionTrackKeyframes(
  timeline: MotionTimeline,
  track: MotionTrackKind = 'forward',
  clipId?: string,
): readonly MotionKeyframe[] {
  const clip = getMotionClip(timeline, clipId);
  if (track === 'reverse' && clip.reverseKeyframes !== undefined && clip.reverseKeyframes.length >= 2) {
    return clip.reverseKeyframes;
  }
  return clip.keyframes;
}

/** Total duration of a keyframe track in milliseconds. */
export function motionDurationMs(keyframes: readonly MotionKeyframe[]): number {
  if (keyframes.length === 0) return 0;
  let maxMs = 0;
  for (const kf of keyframes) {
    if (kf.timeMs > maxMs) maxMs = kf.timeMs;
  }
  return maxMs;
}

/**
 * Returns ONLY the channel tracks explicitly authored on `track` without falling back
 * from `'reverse'` to `'forward'` (B8).
 */
export function getOwnClipChannelTracks(
  clip: MotionClip,
  track: MotionTrackKind = 'forward',
): readonly MotionChannelTrack[] | undefined {
  return track === 'reverse' ? clip.reverseChannelTracks : clip.channelTracks;
}

/**
 * Returns the active non-destructive `channelTracks` for `track` on `clip`.
 * When `fallbackToForward` is true (default), `'reverse'` falls back to `clip.channelTracks`
 * if no custom Return channel tracks were authored yet.
 */
export function getClipChannelTracks(
  clip: MotionClip,
  track: MotionTrackKind = 'forward',
  fallbackToForward = true,
): readonly MotionChannelTrack[] | undefined {
  if (track === 'reverse') {
    if (clip.reverseChannelTracks !== undefined) {
      return clip.reverseChannelTracks;
    }
    return fallbackToForward ? clip.channelTracks : undefined;
  }
  if (clip.channelTracks !== undefined) {
    return clip.channelTracks;
  }
  return undefined;
}

/** Returns ONLY the preset blocks explicitly authored on `track` without fallback. */
export function getOwnClipPresetBlocks(
  clip: MotionClip,
  track: MotionTrackKind = 'forward',
): readonly MotionPresetBlock[] | undefined {
  return track === 'reverse' ? clip.reversePresetBlocks : clip.presetBlocks;
}

/**
 * Returns the active DaVinci-style `presetBlocks` for `track` on `clip`.
 * When `fallbackToForward` is true (default), `'reverse'` falls back to `clip.presetBlocks`
 * if no custom Return preset blocks were authored yet.
 */
export function getClipPresetBlocks(
  clip: MotionClip,
  track: MotionTrackKind = 'forward',
  fallbackToForward = true,
): readonly MotionPresetBlock[] | undefined {
  if (track === 'reverse') {
    if (clip.reversePresetBlocks !== undefined) {
      return clip.reversePresetBlocks;
    }
    return fallbackToForward ? clip.presetBlocks : undefined;
  }
  return clip.presetBlocks;
}

/** Picks a calm default After Effects label color tag based on scene node type. */
export function defaultColorTagForNodeType(type: SceneNode['type']): MotionLayerColorTag {
  switch (type) {
    case 'frame':
    case 'group':
      return 'cobalt';
    case 'text':
      return 'teal';
    case 'image':
    case 'path':
      return 'amber';
    default:
      return 'violet';
  }
}

/** Returns the maximum `outMs` across `layerBars` (or 0 when empty). */
export function layerBarsDurationMs(
  layerBars?: Readonly<Record<NodeId, MotionLayerBar>>,
): number {
  if (layerBars === undefined) return 0;
  let maxOut = 0;
  for (const bar of Object.values(layerBars)) {
    if (Number.isFinite(bar.outMs) && bar.outMs > maxOut) {
      maxOut = bar.outMs;
    }
  }
  return maxOut;
}

/** Resolves effective `inMs`, `outMs`, color tag, and switches for a layer inside `clip`. */
export function resolveEffectiveLayerBar(
  clip: MotionClip,
  nodeId: NodeId,
  nodeType: SceneNode['type'],
  clipDurMs: number,
): {
  readonly inMs: number;
  readonly outMs: number;
  readonly colorTag: MotionLayerColorTag;
  readonly hidden: boolean;
  readonly solo: boolean;
  readonly locked: boolean;
  readonly hasExplicitBar: boolean;
  readonly anchorPoint?: { readonly x: number; readonly y: number } | undefined;
  readonly autoOrient: boolean;
} {
  const raw = clip.layerBars?.[nodeId];
  const fallbackOut = Math.max(50, Math.round(clipDurMs));
  if (raw === undefined) {
    return {
      inMs: 0,
      outMs: fallbackOut,
      colorTag: defaultColorTagForNodeType(nodeType),
      hidden: false,
      solo: false,
      locked: false,
      hasExplicitBar: false,
      autoOrient: false,
    };
  }
  const inMs = Math.max(0, Math.round(raw.inMs));
  const outMs = Math.max(inMs + 10, Math.round(raw.outMs));
  return {
    inMs,
    outMs,
    colorTag: raw.colorTag ?? defaultColorTagForNodeType(nodeType),
    hidden: raw.hidden === true,
    solo: raw.solo === true,
    locked: raw.locked === true,
    hasExplicitBar: true,
    ...(raw.anchorPoint !== undefined ? { anchorPoint: raw.anchorPoint } : {}),
    autoOrient: raw.autoOrient === true,
  };
}

/**
 * Applies `clip.layerBars` visibility rules (`inMs`/`outMs` active window, `hidden`, and `solo`)
 * onto `sceneNodes` at `timeMs`. Preserves ancestors of soloed layers so children stay visible.
 */
export function applyLayerBarsVisibility(
  sceneNodes: NodeMap,
  rootId: NodeId,
  clip: MotionClip,
  timeMs: number,
  options: { readonly respectSolo?: boolean } = {},
): NodeMap {
  const bars = clip.layerBars;
  if (bars === undefined) return sceneNodes;
  const entries = Object.entries(bars);
  if (entries.length === 0) return sceneNodes;

  const respectSolo = options.respectSolo !== false;
  const soloIds = new Set<NodeId>();
  if (respectSolo) {
    for (const [id, bar] of entries) {
      if (bar.solo === true && sceneNodes[id] !== undefined) {
        soloIds.add(id);
      }
    }
  }
  const hasAnySolo = soloIds.size > 0;

  // Ancestors and descendants of soloed layers remain visible so soloing a nested shape works cleanly.
  const soloAllowed = new Set<NodeId>();
  if (hasAnySolo) {
    soloAllowed.add(rootId);
    for (const sid of soloIds) {
      soloAllowed.add(sid);
      // Keep ancestors visible
      let cur = sceneNodes[sid]?.parent ?? null;
      let guard = 0;
      while (cur !== null && guard < 64) {
        guard++;
        soloAllowed.add(cur);
        cur = sceneNodes[cur]?.parent ?? null;
      }
      // Keep descendants visible
      for (const desc of descendantsOf(sceneNodes, sid, true)) {
        soloAllowed.add(desc);
      }
    }
  }

  let working: Record<NodeId, SceneNode> | null = null;
  const hideNode = (id: NodeId) => {
    const existing = (working ?? sceneNodes)[id];
    if (existing === undefined || !existing.visible) return;
    if (working === null) {
      working = Object.create(sceneNodes) as Record<NodeId, SceneNode>;
    }
    const hiddenNode = { ...existing, visible: false } as SceneNode;
    if (Object.prototype.hasOwnProperty.call(working, id)) {
      working[id] = hiddenNode;
    } else {
      Object.defineProperty(working, id, {
        value: hiddenNode,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
  };

  for (const [id, bar] of entries) {
    if (sceneNodes[id] === undefined) continue;
    const inRange = timeMs >= bar.inMs - 0.5 && timeMs <= bar.outMs + 0.5;
    if (bar.hidden === true || (!inRange && id !== rootId)) {
      hideNode(id);
    }
  }

  if (hasAnySolo) {
    for (const descId of descendantsOf(sceneNodes, rootId, false)) {
      if (!soloAllowed.has(descId)) {
        hideNode(descId);
      }
    }
  }

  return working ?? sceneNodes;
}

/** True when `clip` uses non-destructive Property-Channel tracks (EcoMotion Phase 3). */
export function clipUsesChannelTracks(
  clip: MotionClip,
  track: MotionTrackKind = 'forward',
): boolean {
  return (
    getClipChannelTracks(clip, track) !== undefined ||
    getClipPresetBlocks(clip, track) !== undefined
  );
}

/** Effective total duration of `clip` on `track`, supporting independent shorter Return durations (B3). */
export function clipDurationMs(clip: MotionClip, track: MotionTrackKind = 'forward'): number {
  const barsDur = layerBarsDurationMs(clip.layerBars);
  if (track === 'reverse') {
    const hasRevCh = clip.reverseChannelTracks !== undefined && clip.reverseChannelTracks.length > 0;
    const hasRevBlocks =
      clip.reversePresetBlocks !== undefined && clip.reversePresetBlocks.length > 0;
    if (hasRevCh || hasRevBlocks || clip.reverseDurationMs !== undefined) {
      const revDur = Math.max(
        clip.reverseDurationMs ?? 0,
        channelTracksDurationMs(clip.reverseChannelTracks),
        presetBlocksDurationMs(clip.reversePresetBlocks),
      );
      return Math.max(50, Math.round(revDur > 0 ? revDur : (clip.durationMs ?? 300)));
    }
    if (clip.reverseKeyframes !== undefined && clip.reverseKeyframes.length >= 2) {
      return motionDurationMs(clip.reverseKeyframes);
    }
  }
  const chTracks = getClipChannelTracks(clip, 'forward');
  const pBlocks = getClipPresetBlocks(clip, 'forward');
  if (chTracks !== undefined || pBlocks !== undefined) {
    const tracksDur = channelTracksDurationMs(chTracks);
    const blocksDur = presetBlocksDurationMs(pBlocks);
    const explicitDur = clip.durationMs ?? 300;
    return Math.max(50, Math.round(Math.max(explicitDur, tracksDur, blocksDur, barsDur)));
  }
  return Math.max(motionDurationMs(clip.keyframes), barsDur);
}

/** Evaluates a single `MotionClip` at `timeMs` (composes manual `channelTracks` + `presetBlocks` + `layerBars`). */
export function evaluateMotionClipAtTime(
  sceneNodes: NodeMap,
  rootId: NodeId,
  clip: MotionClip,
  track: MotionTrackKind,
  timeMs: number,
  options: {
    readonly baseKeyframe?: MotionKeyframe | undefined;
    readonly currentShownKeyframe?: MotionKeyframe | undefined;
    readonly ignoreEasing?: boolean | undefined;
    readonly additiveTransformOverlay?: boolean | undefined;
    readonly respectSolo?: boolean | undefined;
    readonly anchorToDesign?: boolean | undefined;
  } = {},
): NodeMap {
  const chTracks = getClipChannelTracks(clip, track);
  const pBlocks = getClipPresetBlocks(clip, track);
  if (chTracks !== undefined || pBlocks !== undefined) {
    let relativeRootOrigin: { x?: number; y?: number } | undefined;
    if (track === 'reverse' && chTracks !== undefined && chTracks.length > 0) {
      const fwdTracks = clip.channelTracks ?? [];
      for (const tr of fwdTracks) {
        if (tr.muted === true || tr.nodeId !== rootId || tr.keyframes.length === 0) continue;
        if (tr.channel !== 'x' && tr.channel !== 'y') continue;
        let earliest = tr.keyframes[0]!;
        for (let i = 1; i < tr.keyframes.length; i++) {
          if (tr.keyframes[i]!.timeMs < earliest.timeMs) earliest = tr.keyframes[i]!;
        }
        if (typeof earliest.value === 'number') {
          if (relativeRootOrigin === undefined) relativeRootOrigin = {};
          relativeRootOrigin[tr.channel] = earliest.value;
        }
      }
    }
    let working =
      chTracks !== undefined && chTracks.length > 0
        ? evaluateChannelTracksAtTime(sceneNodes, rootId, chTracks, timeMs, {
            ignoreEasing: options.ignoreEasing === true,
            additiveTransformOverlay: options.additiveTransformOverlay === true,
            anchorToDesign: options.anchorToDesign === true,
            relativeRootOrigin,
            isReverseTrack: track === 'reverse',
          })
        : sceneNodes;
    if (pBlocks !== undefined && pBlocks.length > 0) {
      working = evaluatePresetBlocksAtTime(
        working,
        pBlocks,
        clip.trigger,
        timeMs,
        options.ignoreEasing === true,
      );
    }
    // Apply Auto-Orient along motion path tangent AND custom Anchor Point pivot compensation.
    if (clip.layerBars !== undefined) {
      let postMutated = false;
      let nextWorking: Record<NodeId, SceneNode> | null = null;
      for (const [barNodeId, bar] of Object.entries(clip.layerBars)) {
        if (bar.autoOrient !== true && bar.anchorPoint === undefined) continue;
        const currNode = working[barNodeId];
        if (currNode === undefined) continue;
        let updatedNode = currNode;
        if (bar.autoOrient === true) {
          const xTr = chTracks?.find((t) => t.nodeId === barNodeId && t.channel === 'x' && t.muted !== true);
          const yTr = chTracks?.find((t) => t.nodeId === barNodeId && t.channel === 'y' && t.muted !== true);
          let dx = 0;
          let dy = 0;
          const sp = sampleSpatialPositionAndTangent(
            xTr,
            yTr,
            timeMs,
            sceneNodes[barNodeId]?.position.x ?? currNode.position.x,
            sceneNodes[barNodeId]?.position.y ?? currNode.position.y,
            options.ignoreEasing === true,
          );
          if (sp !== null && Math.hypot(sp.dx, sp.dy) > 1e-3) {
            dx = sp.dx;
            dy = sp.dy;
          } else if (pBlocks !== undefined && pBlocks.length > 0) {
            const dur = Math.max(50, clipDurationMs(clip, track));
            const dt = 2;
            const tA = Math.max(0, timeMs - dt);
            const tB = Math.min(dur, timeMs + dt);
            if (tB > tA) {
              const pA = evaluatePresetBlocksAtTime(sceneNodes, pBlocks, clip.trigger, tA, options.ignoreEasing === true)[barNodeId];
              const pB = evaluatePresetBlocksAtTime(sceneNodes, pBlocks, clip.trigger, tB, options.ignoreEasing === true)[barNodeId];
              if (pA !== undefined && pB !== undefined) {
                dx = pB.position.x - pA.position.x;
                dy = pB.position.y - pA.position.y;
              }
            }
          }
          if (Math.hypot(dx, dy) > 1e-3) {
            updatedNode = { ...updatedNode, rotation: updatedNode.rotation + Math.atan2(dy, dx) };
          }
        }
        if (bar.anchorPoint !== undefined) {
          updatedNode = applyPivotRotationCompensation(updatedNode, bar.anchorPoint);
        }
        if (updatedNode !== currNode) {
          if (nextWorking === null) nextWorking = { ...working };
          nextWorking[barNodeId] = updatedNode;
          postMutated = true;
        }
      }
      if (postMutated && nextWorking !== null) {
        working = nextWorking;
      }
    }
    return applyLayerBarsVisibility(working, rootId, clip, timeMs, {
      respectSolo: options.respectSolo !== false,
    });
  }
  const kfs =
    track === 'reverse' && clip.reverseKeyframes !== undefined && clip.reverseKeyframes.length >= 2
      ? clip.reverseKeyframes
      : clip.keyframes;
  const evaluated = evaluateMotionAtTime(
    sceneNodes,
    rootId,
    kfs,
    timeMs,
    options.baseKeyframe,
    options.currentShownKeyframe,
    options.ignoreEasing === true,
  );
  return applyLayerBarsVisibility(evaluated, rootId, clip, timeMs, {
    respectSolo: options.respectSolo !== false,
  });
}

/** Creates a fresh 2-keyframe (`0ms Start` -> `300ms End`) `MotionClip` from a snapshot map. */
export function createMotionClipFromSnapshot(
  baseSnapshot: Readonly<Record<NodeId, SceneNode>>,
  options: {
    readonly id?: string;
    readonly name?: string;
    readonly trigger?: MotionTrigger;
    readonly mode?: MotionPlaybackMode;
    readonly durationMs?: number;
  } = {},
): MotionClip {
  const dur = Math.max(50, Math.round(options.durationMs ?? 300));
  return {
    id: options.id ?? createId('clip'),
    name: options.name ?? 'Motion 1',
    trigger: options.trigger ?? 'click',
    mode: options.mode ?? 'toggle',
    keyframes: [
      {
        id: createId('kf'),
        name: 'Start',
        timeMs: 0,
        easing: 'ease-out',
        nodes: cloneMotionSnapshotMap(baseSnapshot),
      },
      {
        id: createId('kf'),
        name: 'End',
        timeMs: dur,
        easing: 'spring',
        nodes: cloneMotionSnapshotMap(baseSnapshot),
      },
    ],
  };
}

/** Creates a pure non-destructive EcoMotion channel clip (ZERO full-node snapshots!). */
export function createChannelMotionClip(
  options: {
    readonly id?: string;
    readonly name?: string;
    readonly trigger?: MotionTrigger;
    readonly mode?: MotionPlaybackMode;
    readonly durationMs?: number;
  } = {},
): MotionClip {
  const dur = Math.max(50, Math.round(options.durationMs ?? 300));
  return {
    id: options.id ?? createId('clip'),
    name: options.name ?? 'Main Motion',
    trigger: options.trigger ?? 'click',
    mode: options.mode ?? 'toggle',
    durationMs: dur,
    keyframes: [],
    channelTracks: [],
  };
}

/** Creates a pure non-destructive EcoMotion timeline (no stale Design snapshots). */
export function createChannelMotionTimeline(
  options: {
    readonly name?: string;
    readonly trigger?: MotionTrigger;
    readonly mode?: MotionPlaybackMode;
    readonly durationMs?: number;
  } = {},
): MotionTimeline {
  const clip = createChannelMotionClip({
    name: options.name ?? 'Click Motion',
    trigger: options.trigger ?? 'click',
    mode: options.mode ?? 'toggle',
    durationMs: options.durationMs ?? 300,
  });
  return normalizeMotionTimeline([clip]);
}

/** Creates a default 2-keyframe (`0ms Start` -> `300ms End`) Toggle timeline from the live subtree. */
export function createDefaultMotionTimeline(
  nodes: NodeMap,
  rootId: NodeId,
): MotionTimeline {
  const snap = captureMotionSnapshot(nodes, rootId);
  const clip = createMotionClipFromSnapshot(snap, {
    name: 'Click Motion',
    trigger: 'click',
    mode: 'toggle',
    durationMs: 300,
  });
  return normalizeMotionTimeline([clip]);
}

/** Creates a custom Return track initialized from `[End @ 0ms -> Start @ durationMs]` for a keyframe list. */
export function createDefaultReverseTrackForKeyframes(
  keyframes: readonly MotionKeyframe[],
): readonly MotionKeyframe[] {
  const fwd = sortMotionKeyframes(keyframes);
  const first = fwd[0];
  const last = fwd[fwd.length - 1];
  const dur = Math.max(100, motionDurationMs(fwd));
  if (first === undefined || last === undefined) return [];
  return [
    {
      id: createId('kf'),
      name: 'Return Start',
      timeMs: 0,
      easing: 'ease-out',
      nodes: cloneMotionSnapshotMap(last.nodes),
    },
    {
      id: createId('kf'),
      name: 'Return End',
      timeMs: dur,
      easing: 'spring',
      nodes: cloneMotionSnapshotMap(first.nodes),
    },
  ];
}

/** Creates a custom Return track initialized from `[End @ 0ms -> Start @ durationMs]`. */
export function createDefaultReverseTrack(
  timeline: MotionTimeline,
  clipId?: string,
): readonly MotionKeyframe[] {
  const clip = getMotionClip(timeline, clipId);
  return createDefaultReverseTrackForKeyframes(clip.keyframes);
}

/**
 * Remaps all `NodeId` keys and parent/child references inside a `MotionTimeline`
 * (across every clip and track) when duplicating (`Ctrl+D` / `Alt+drag`) an animated
 * component so every duplicate runs completely independently with zero cross-talk.
 */
export function remapMotionTimelineIds(
  timeline: MotionTimeline,
  remap: ReadonlyMap<NodeId, NodeId>,
): MotionTimeline {
  const remapKeyframeList = (
    list: readonly MotionKeyframe[],
  ): readonly MotionKeyframe[] =>
    list.map((kf) => {
      const nextNodes: Record<NodeId, SceneNode> = {};
      for (const [oldId, node] of Object.entries(kf.nodes)) {
        const mappedId = remap.get(oldId) ?? oldId;
        const raw = {
          ...cloneNodeForMotionSnapshot(node),
          id: mappedId,
          parent: node.parent === null ? null : (remap.get(node.parent) ?? node.parent),
          children: node.children.map((cid) => remap.get(cid) ?? cid),
        };
        nextNodes[mappedId] =
          raw.type === 'path'
            ? withPathMirrors(raw as Omit<PathNode, 'points' | 'closed'>)
            : (raw as SceneNode);
      }
      return {
        ...kf,
        id: createId('kf'),
        nodes: nextNodes,
      };
    });

  const remappedClips: readonly MotionClip[] = getMotionClips(timeline).map((clip) => {
    const remappedCh = remapChannelTracksIds(clip.channelTracks, remap);
    const remappedRevCh = remapChannelTracksIds(clip.reverseChannelTracks, remap);
    const remappedBlocks = remapPresetBlocksIds(clip.presetBlocks, remap);
    const remappedRevBlocks = remapPresetBlocksIds(clip.reversePresetBlocks, remap);
    const remappedHitTarget =
      clip.hitTargetNodeId !== undefined
        ? (remap.get(clip.hitTargetNodeId) ?? clip.hitTargetNodeId)
        : undefined;
    let remappedLayerBars: Record<NodeId, MotionLayerBar> | undefined;
    if (clip.layerBars !== undefined) {
      remappedLayerBars = {};
      for (const [lid, bar] of Object.entries(clip.layerBars)) {
        remappedLayerBars[remap.get(lid) ?? lid] = { ...bar };
      }
    }
    return {
      ...clip,
      id: createId('clip'),
      keyframes: remapKeyframeList(clip.keyframes),
      ...(clip.reverseKeyframes !== undefined
        ? { reverseKeyframes: remapKeyframeList(clip.reverseKeyframes) }
        : {}),
      ...(remappedCh !== undefined ? { channelTracks: remappedCh } : {}),
      ...(remappedRevCh !== undefined ? { reverseChannelTracks: remappedRevCh } : {}),
      ...(remappedBlocks !== undefined ? { presetBlocks: remappedBlocks } : {}),
      ...(remappedRevBlocks !== undefined ? { reversePresetBlocks: remappedRevBlocks } : {}),
      ...(remappedHitTarget !== undefined ? { hitTargetNodeId: remappedHitTarget } : {}),
      ...(remappedLayerBars !== undefined ? { layerBars: remappedLayerBars } : {}),
    };
  });

  return normalizeMotionTimeline(remappedClips);
}

/**
 * Walks up from `nodeId` to find the nearest ancestor (or self) that owns a `MotionTimeline`.
 * Lets the user select and edit inner layers (like a toggle knob) while keeping the switch's
 * Keyframe Motion Timeline active and auto-synced.
 */
export function findOwningMotionNode(nodes: NodeMap, nodeId: NodeId): NodeId | null {
  let cursor: NodeId | null = nodeId;
  let guard = 0;
  while (cursor !== null && guard < 128) {
    guard++;
    const n: SceneNode | undefined = nodes[cursor];
    if (n === undefined) return null;
    if (n.motion !== undefined) return n.id;
    cursor = n.parent;
  }
  return null;
}

/** Lists all visible nodes inside `frameId` (including `frameId` itself for Artboard-level EcoMotion) that own a MotionTimeline. */
export function collectFrameMotionNodes(nodes: NodeMap, frameId: NodeId): readonly NodeId[] {
  const result: NodeId[] = [];
  const ids = descendantsOf(nodes, frameId, true);
  for (const id of ids) {
    const n = nodes[id];
    if (n === undefined || !n.visible) continue;
    if (n.motion !== undefined) {
      const clips = getMotionClips(n.motion);
      if (clips.some((c) => clipHasAnimation(c))) {
        result.push(id);
      }
    }
  }
  return result;
}

/**
 * Evaluates a `MotionTimeline` track at `timeMs` and overlays the smoothly interpolated
 * subtree (including cubic Bézier vector path morphing) onto `sceneNodes`.
 *
 * Root position is applied as a delta relative to `baseKeyframe` (`keyframes[0]`) so moving
 * or duplicating an animated component anywhere on the page NEVER teleports it back!
 */
export function evaluateMotionAtTime(
  sceneNodes: NodeMap,
  rootId: NodeId,
  keyframes: readonly MotionKeyframe[],
  timeMs: number,
  baseKeyframe?: MotionKeyframe,
  currentShownKeyframe?: MotionKeyframe,
  ignoreEasing = false,
): NodeMap {
  const liveRoot = sceneNodes[rootId];
  if (liveRoot === undefined || keyframes.length === 0) return sceneNodes;

  const sorted = sortMotionKeyframes(keyframes);
  const firstKf = sorted[0]!;
  const lastKf = sorted[sorted.length - 1]!;
  const clampedMs = Math.max(firstKf.timeMs, Math.min(lastKf.timeMs, timeMs));

  let kfA = firstKf;
  let kfB = lastKf;
  if (sorted.length === 1 || clampedMs <= firstKf.timeMs) {
    kfA = firstKf;
    kfB = firstKf;
  } else if (clampedMs >= lastKf.timeMs) {
    kfA = lastKf;
    kfB = lastKf;
  } else {
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i]!;
      const b = sorted[i + 1]!;
      if (clampedMs >= a.timeMs && clampedMs <= b.timeMs) {
        kfA = a;
        kfB = b;
        break;
      }
    }
  }

  const segSpan = kfB.timeMs - kfA.timeMs;
  const rawT = segSpan > 0 ? (clampedMs - kfA.timeMs) / segSpan : kfA.id === kfB.id ? 0 : 1;
  const easedT = kfA.id === kfB.id ? 0 : ignoreEasing ? rawT : evaluateEasing(kfB.easing, rawT);

  const refKf = baseKeyframe ?? firstKf;
  const refRoot = refKf.nodes[rootId];
  const shownRoot = currentShownKeyframe?.nodes[rootId] ?? refRoot;
  const restingRootPos: Vec2 =
    refRoot !== undefined && shownRoot !== undefined
      ? {
          x: liveRoot.position.x - (shownRoot.position.x - refRoot.position.x),
          y: liveRoot.position.y - (shownRoot.position.y - refRoot.position.y),
        }
      : liveRoot.position;
  const result: Record<NodeId, SceneNode> = { ...sceneNodes };

  // Build name fallback index on kfA in case a child was recreated with the same name.
  const aByName = new Map<string, SceneNode>();
  for (const n of Object.values(kfA.nodes)) {
    if (!aByName.has(n.name)) aByName.set(n.name, n);
  }
  const bByName = new Map<string, SceneNode>();
  for (const n of Object.values(kfB.nodes)) {
    if (!bByName.has(n.name)) bByName.set(n.name, n);
  }

  const liveSubtreeIds = descendantsOf(sceneNodes, rootId, true);
  for (const id of liveSubtreeIds) {
    const liveNode = sceneNodes[id];
    if (liveNode === undefined) continue;
    const nodeA = kfA.nodes[id] ?? aByName.get(liveNode.name);
    const nodeB = kfB.nodes[id] ?? bByName.get(liveNode.name);
    if (nodeA === undefined && nodeB === undefined) continue;
    const fromN = nodeA ?? nodeB!;
    const toN = nodeB ?? nodeA!;
    const morphed =
      easedT <= 0
        ? cloneNodeForMotionSnapshot(fromN)
        : easedT >= 1
          ? cloneNodeForMotionSnapshot(toN)
          : interpolateSceneNode(fromN, toN, easedT);

    // Keep live graph structure & metadata intact, and keep root position relative to resting base.
    let finalPos = morphed.position;
    if (id === rootId && refRoot !== undefined) {
      finalPos = {
        x: restingRootPos.x + (morphed.position.x - refRoot.position.x),
        y: restingRootPos.y + (morphed.position.y - refRoot.position.y),
      };
    }

    const assembled = {
      ...morphed,
      id: liveNode.id,
      parent: liveNode.parent,
      children: liveNode.children,
      position: finalPos,
      ...(liveNode.motion !== undefined ? { motion: liveNode.motion } : {}),
      ...(liveNode.interactions !== undefined ? { interactions: liveNode.interactions } : {}),
    };
    result[id] =
      assembled.type === 'path'
        ? withPathMirrors(assembled as Omit<PathNode, 'points' | 'closed'>)
        : (assembled as SceneNode);
  }

  return result;
}

/** Independent playback state for a single clip (enables true concurrent Multi-Clip Layering). */
export interface MotionClipRuntimeState {
  readonly clipId: string;
  readonly track: MotionTrackKind;
  readonly direction: 1 | -1;
  readonly currentMs: number;
  readonly playing: boolean;
  readonly toggledOn: boolean;
  readonly lastTickMs: number;
}

/** Live runtime state for one animated component/artboard inside Present mode (Phase 3 Multi-Clip Layering). */
export interface MotionNodeRuntime {
  readonly nodeId: NodeId;
  /** Primary / most recently triggered clip driving this component (backwards compatible). */
  readonly clipId?: string | undefined;
  readonly track: MotionTrackKind;
  readonly direction: 1 | -1;
  readonly currentMs: number;
  readonly playing: boolean;
  readonly toggledOn: boolean;
  /** Per-clip toggle state memory so Hover/Press never erases a Click Toggle ON/OFF state. */
  readonly clipToggleStates?: Readonly<Record<string, boolean>> | undefined;
  /**
   * Phase 3 Concurrent Multi-Clip Layering: tracks independent runtime progress for EVERY
   * clip (`auto`, `click`, `hover`, `press`) simultaneously so Hover Glow and Click Toggle
   * compose cleanly without interrupting or overwriting one another!
   */
  readonly clipStates?: Readonly<Record<string, MotionClipRuntimeState>> | undefined;
  readonly lastTickMs: number;
}

export type MotionPointerEvent =
  | 'click'
  | 'hover-enter'
  | 'hover-leave'
  | 'press-down'
  | 'press-up';

/** Creates initial runtime entries for every animated component/artboard in `frameId`. */
export function createInitialMotionRuntimes(
  nodes: NodeMap,
  frameId: NodeId,
  nowMs: number,
): Readonly<Record<NodeId, MotionNodeRuntime>> {
  const out: Record<NodeId, MotionNodeRuntime> = {};
  for (const nodeId of collectFrameMotionNodes(nodes, frameId)) {
    const timeline = nodes[nodeId]?.motion;
    if (timeline === undefined) continue;
    const clips = getMotionClips(timeline);
    const autoClip = clips.find((c) => c.trigger === 'auto');
    const initialClip = autoClip ?? clips[0]!;
    const isAuto = autoClip !== undefined;
    const clipStates: Record<string, MotionClipRuntimeState> = {};
    for (const c of clips) {
      if (c.trigger === 'auto') {
        clipStates[c.id] = {
          clipId: c.id,
          track: 'forward',
          direction: 1,
          currentMs: 0,
          playing: true,
          toggledOn: true,
          lastTickMs: nowMs,
        };
      }
    }
    out[nodeId] = {
      nodeId,
      clipId: initialClip.id,
      track: 'forward',
      direction: 1,
      currentMs: 0,
      playing: isAuto,
      toggledOn: isAuto,
      clipToggleStates: isAuto ? { [initialClip.id]: true } : {},
      ...(Object.keys(clipStates).length > 0 ? { clipStates } : {}),
      lastTickMs: nowMs,
    };
  }
  return out;
}

function usesLayeredChannelClips(timeline: MotionTimeline): boolean {
  const clips = getMotionClips(timeline);
  return clips.some((c) => clipUsesChannelTracks(c));
}

function hasCustomReverseTrack(clip: MotionClip): boolean {
  return (
    (clip.reverseChannelTracks !== undefined && clip.reverseChannelTracks.length > 0) ||
    (clip.reversePresetBlocks !== undefined && clip.reversePresetBlocks.length > 0) ||
    (clip.reverseKeyframes !== undefined && clip.reverseKeyframes.length >= 2)
  );
}

function buildClipToggleState(
  clip: MotionClip,
  prev: MotionClipRuntimeState | undefined,
  nextOn: boolean,
  nowMs: number,
): MotionClipRuntimeState {
  const fwdDur = Math.max(1, clipDurationMs(clip, 'forward'));
  const hasCustomReverse = hasCustomReverseTrack(clip);
  const revDur = hasCustomReverse ? Math.max(1, clipDurationMs(clip, 'reverse')) : fwdDur;

  if (hasCustomReverse) {
    if (nextOn) {
      const progress =
        prev !== undefined && prev.track === 'reverse'
          ? Math.max(0, Math.min(1, 1 - prev.currentMs / revDur))
          : 0;
      return {
        clipId: clip.id,
        track: 'forward',
        direction: 1,
        currentMs: prev !== undefined && prev.playing ? progress * fwdDur : 0,
        playing: true,
        toggledOn: true,
        lastTickMs: nowMs,
      };
    }
    const progress =
      prev !== undefined && prev.track === 'forward'
        ? Math.max(0, Math.min(1, 1 - prev.currentMs / fwdDur))
        : 0;
    return {
      clipId: clip.id,
      track: 'reverse',
      direction: 1,
      currentMs: prev !== undefined && prev.playing ? progress * revDur : 0,
      playing: true,
      toggledOn: false,
      lastTickMs: nowMs,
    };
  }

  const startMs =
    prev !== undefined ? Math.max(0, Math.min(fwdDur, prev.currentMs)) : nextOn ? 0 : fwdDur;
  return {
    clipId: clip.id,
    track: 'forward',
    direction: nextOn ? 1 : -1,
    currentMs: startMs,
    playing: true,
    toggledOn: nextOn,
    lastTickMs: nowMs,
  };
}

/**
 * Responds to a user pointer event (`click`, `hover-enter/leave`, `press-down/up`)
 * on an animated component/artboard across ALL of its clips, returning the updated
 * `MotionNodeRuntime` (or `null` if no clip matches the event).
 *
 * When clips use non-destructive `channelTracks`, `hover`, `press`, `click`, and `auto`
 * clips update independently inside `clipStates` so they layer concurrently without
 * interrupting or erasing each other!
 */
export function triggerMotionRuntime(
  timeline: MotionTimeline,
  current: MotionNodeRuntime | undefined,
  nodeId: NodeId,
  event: MotionPointerEvent,
  nowMs: number,
  targetClipId?: string,
): MotionNodeRuntime | null {
  const clips = getMotionClips(timeline);
  const primaryClip = clips[0]!;
  const base: MotionNodeRuntime = current ?? {
    nodeId,
    clipId: primaryClip.id,
    track: 'forward',
    direction: 1,
    currentMs: 0,
    playing: false,
    toggledOn: false,
    clipToggleStates: {},
    lastTickMs: nowMs,
  };
  const activeClipId = base.clipId ?? primaryClip.id;
  const toggleMap: Record<string, boolean> = { ...(base.clipToggleStates ?? {}) };
  const layered = usesLayeredChannelClips(timeline);

  const commitLayeredClip = (
    clip: MotionClip,
    nextClipState: MotionClipRuntimeState,
  ): MotionNodeRuntime => {
    const nextClipStates: Record<string, MotionClipRuntimeState> = {
      ...(base.clipStates ?? {}),
      [clip.id]: nextClipState,
    };
    const anyPlaying = Object.values(nextClipStates).some((s) => s.playing);
    return {
      ...base,
      clipId: clip.id,
      track: nextClipState.track,
      direction: nextClipState.direction,
      currentMs: nextClipState.currentMs,
      playing: anyPlaying,
      toggledOn: nextClipState.toggledOn,
      clipToggleStates: { ...toggleMap, [clip.id]: nextClipState.toggledOn },
      clipStates: nextClipStates,
      lastTickMs: nowMs,
    };
  };

  const triggerSingleClipToggle = (
    clip: MotionClip,
    nextOn: boolean,
  ): MotionNodeRuntime => {
    if (layered) {
      const prevClipState = base.clipStates?.[clip.id];
      const nextClipState = buildClipToggleState(clip, prevClipState, nextOn, nowMs);
      return commitLayeredClip(clip, nextClipState);
    }

    const fwdDur = Math.max(1, clipDurationMs(clip, 'forward'));
    const hasCustomReverse = hasCustomReverseTrack(clip);
    const revDur = hasCustomReverse ? Math.max(1, clipDurationMs(clip, 'reverse')) : fwdDur;
    const sameClip = activeClipId === clip.id;
    const nextToggleMap = { ...toggleMap, [clip.id]: nextOn };

    if (hasCustomReverse) {
      if (nextOn) {
        const progress =
          sameClip && base.track === 'reverse'
            ? Math.max(0, Math.min(1, 1 - base.currentMs / revDur))
            : 0;
        return {
          nodeId,
          clipId: clip.id,
          track: 'forward',
          direction: 1,
          currentMs: sameClip && base.playing ? progress * fwdDur : 0,
          playing: true,
          toggledOn: true,
          clipToggleStates: nextToggleMap,
          lastTickMs: nowMs,
        };
      }
      const progress =
        sameClip && base.track === 'forward'
          ? Math.max(0, Math.min(1, 1 - base.currentMs / fwdDur))
          : 0;
      return {
        nodeId,
        clipId: clip.id,
        track: 'reverse',
        direction: 1,
        currentMs: sameClip && base.playing ? progress * revDur : 0,
        playing: true,
        toggledOn: false,
        clipToggleStates: nextToggleMap,
        lastTickMs: nowMs,
      };
    }

    // Standard Toggle Forward <-> Reverse on single clip (smooth mid-flight reversal!).
    const startMs = sameClip
      ? Math.max(0, Math.min(fwdDur, base.currentMs))
      : nextOn
        ? 0
        : fwdDur;
    return {
      nodeId,
      clipId: clip.id,
      track: 'forward',
      direction: nextOn ? 1 : -1,
      currentMs: startMs,
      playing: true,
      toggledOn: nextOn,
      clipToggleStates: nextToggleMap,
      lastTickMs: nowMs,
    };
  };

  if (event === 'click') {
    const clickClips = clips.filter((c) => c.trigger === 'click');
    if (clickClips.length === 0) return null;

    const targeted =
      targetClipId !== undefined ? clickClips.find((c) => c.id === targetClipId) : undefined;
    if (targeted === undefined && clickClips.length > 1) {
      const curIdx = clickClips.findIndex((c) => c.id === activeClipId);
      const hasPlayedActiveClick =
        curIdx >= 0 &&
        (base.playing || base.currentMs > 0 || base.toggledOn || toggleMap[activeClipId] === true);
      const nextClip = hasPlayedActiveClick
        ? clickClips[(curIdx + 1) % clickClips.length]!
        : clickClips[0]!;
      const nextState: MotionClipRuntimeState = {
        clipId: nextClip.id,
        track: 'forward',
        direction: 1,
        currentMs: 0,
        playing: true,
        toggledOn: true,
        lastTickMs: nowMs,
      };
      if (layered) return commitLayeredClip(nextClip, nextState);
      return {
        nodeId,
        clipId: nextClip.id,
        track: 'forward',
        direction: 1,
        currentMs: 0,
        playing: true,
        toggledOn: true,
        clipToggleStates: { ...toggleMap, [nextClip.id]: true },
        lastTickMs: nowMs,
      };
    }

    const clip = targeted ?? clickClips[0]!;
    if (clip.mode === 'toggle') {
      const wasOn =
        base.clipStates?.[clip.id]?.toggledOn ??
        toggleMap[clip.id] ??
        (activeClipId === clip.id ? base.toggledOn : false);
      return triggerSingleClipToggle(clip, !wasOn);
    }
    if (clip.mode === 'once') {
      const onceState: MotionClipRuntimeState = {
        clipId: clip.id,
        track: 'forward',
        direction: 1,
        currentMs: 0,
        playing: true,
        toggledOn: true,
        lastTickMs: nowMs,
      };
      if (layered) return commitLayeredClip(clip, onceState);
      return {
        nodeId,
        clipId: clip.id,
        track: 'forward',
        direction: 1,
        currentMs: 0,
        playing: true,
        toggledOn: true,
        clipToggleStates: { ...toggleMap, [clip.id]: true },
        lastTickMs: nowMs,
      };
    }
    const prevClip = base.clipStates?.[clip.id];
    const sameClip = layered ? prevClip !== undefined : activeClipId === clip.id;
    const loopState: MotionClipRuntimeState = {
      clipId: clip.id,
      track: 'forward',
      direction: sameClip ? (prevClip?.direction ?? base.direction) : 1,
      currentMs: sameClip ? (prevClip?.currentMs ?? base.currentMs) : 0,
      playing: sameClip ? !(prevClip?.playing ?? base.playing) : true,
      toggledOn: true,
      lastTickMs: nowMs,
    };
    if (layered) return commitLayeredClip(clip, loopState);
    return {
      ...base,
      clipId: clip.id,
      track: 'forward',
      direction: loopState.direction,
      currentMs: loopState.currentMs,
      playing: loopState.playing,
      clipToggleStates: toggleMap,
      lastTickMs: nowMs,
    };
  }

  if (event === 'hover-enter' || event === 'hover-leave') {
    const hoverClip =
      (targetClipId !== undefined
        ? clips.find((c) => c.id === targetClipId && c.trigger === 'hover')
        : undefined) ?? clips.find((c) => c.trigger === 'hover');
    if (hoverClip === undefined) return null;
    if (layered) {
      // Concurrent Multi-Clip Layering: Hover runs on its OWN slot and NEVER blocks or resets Click!
      return triggerSingleClipToggle(hoverClip, event === 'hover-enter');
    }
    if (event === 'hover-enter') {
      if (base.playing && activeClipId !== hoverClip.id) return null;
      return triggerSingleClipToggle(hoverClip, true);
    }
    if (activeClipId !== hoverClip.id) return null;
    return triggerSingleClipToggle(hoverClip, false);
  }

  if (event === 'press-down' || event === 'press-up') {
    const pressClip =
      (targetClipId !== undefined
        ? clips.find((c) => c.id === targetClipId && c.trigger === 'press')
        : undefined) ?? clips.find((c) => c.trigger === 'press');
    if (pressClip === undefined) return null;
    if (layered) {
      return triggerSingleClipToggle(pressClip, event === 'press-down');
    }
    if (event === 'press-down') {
      return triggerSingleClipToggle(pressClip, true);
    }
    if (activeClipId !== pressClip.id) return null;
    return triggerSingleClipToggle(pressClip, false);
  }

  return null;
}

export type MotionPlayCommandMode = 'toggle' | 'forward' | 'reverse' | 'restart';

/**
 * Programmatically plays ANY EcoMotion clip on `timeline` from a Prototype action
 * (`Play EcoMotion Clip` — regardless of the clip's own pointer trigger), supporting
 * `toggle`, `forward`, `reverse`, and `restart` modes with full concurrent clip layering!
 */
export function triggerMotionClipByCommand(
  timeline: MotionTimeline,
  current: MotionNodeRuntime | undefined,
  nodeId: NodeId,
  clipId: string | undefined,
  mode: MotionPlayCommandMode,
  nowMs: number,
): MotionNodeRuntime | null {
  const clips = getMotionClips(timeline);
  const clip =
    (clipId !== undefined ? clips.find((c) => c.id === clipId) : undefined) ?? clips[0];
  if (clip === undefined || !clipHasAnimation(clip)) return null;

  const base: MotionNodeRuntime = current ?? {
    nodeId,
    clipId: clip.id,
    track: 'forward',
    direction: 1,
    currentMs: 0,
    playing: false,
    toggledOn: false,
    clipToggleStates: {},
    lastTickMs: nowMs,
  };
  const toggleMap: Record<string, boolean> = { ...(base.clipToggleStates ?? {}) };
  const layered = usesLayeredChannelClips(timeline);
  const prevClipState = base.clipStates?.[clip.id];
  const prevToggledOn =
    prevClipState?.toggledOn ??
    toggleMap[clip.id] ??
    (base.clipId === clip.id ? base.toggledOn : false);

  let nextClipState: MotionClipRuntimeState;
  if (mode === 'restart') {
    nextClipState = {
      clipId: clip.id,
      track: 'forward',
      direction: 1,
      currentMs: 0,
      playing: true,
      toggledOn: true,
      lastTickMs: nowMs,
    };
  } else {
    const nextOn = mode === 'toggle' ? !prevToggledOn : mode === 'forward';
    nextClipState = buildClipToggleState(clip, prevClipState, nextOn, nowMs);
  }

  if (layered) {
    const nextClipStates: Record<string, MotionClipRuntimeState> = {
      ...(base.clipStates ?? {}),
      [clip.id]: nextClipState,
    };
    const anyPlaying = Object.values(nextClipStates).some((s) => s.playing);
    return {
      ...base,
      clipId: clip.id,
      track: nextClipState.track,
      direction: nextClipState.direction,
      currentMs: nextClipState.currentMs,
      playing: anyPlaying,
      toggledOn: nextClipState.toggledOn,
      clipToggleStates: { ...toggleMap, [clip.id]: nextClipState.toggledOn },
      clipStates: nextClipStates,
      lastTickMs: nowMs,
    };
  }

  return {
    ...base,
    clipId: clip.id,
    track: nextClipState.track,
    direction: nextClipState.direction,
    currentMs: nextClipState.currentMs,
    playing: nextClipState.playing,
    toggledOn: nextClipState.toggledOn,
    clipToggleStates: { ...toggleMap, [clip.id]: nextClipState.toggledOn },
    lastTickMs: nowMs,
  };
}

function advanceSingleClipState(
  clip: MotionClip,
  state: MotionClipRuntimeState,
  nowMs: number,
): MotionClipRuntimeState {
  if (!state.playing) return state;
  const dur = clipDurationMs(clip, state.track);
  const dt = Math.max(0, Math.min(100, nowMs - state.lastTickMs)) * resolveClipPlaybackRate(clip);
  if (dur <= 0) {
    return { ...state, currentMs: 0, playing: false, lastTickMs: nowMs };
  }
  let nextMs = state.currentMs + dt * state.direction;
  let nextDir = state.direction;
  let stillPlaying = true;

  if (clip.mode === 'loop') {
    if (nextMs >= dur) nextMs = nextMs % dur;
    if (nextMs < 0) nextMs = ((nextMs % dur) + dur) % dur;
  } else if (clip.mode === 'ping-pong') {
    if (nextMs >= dur) {
      nextMs = Math.max(0, dur - (nextMs - dur));
      nextDir = -1;
    } else if (nextMs <= 0) {
      nextMs = Math.min(dur, -nextMs);
      nextDir = 1;
    }
  } else {
    if (nextDir === 1 && nextMs >= dur) {
      nextMs = dur;
      stillPlaying = false;
    } else if (nextDir === -1 && nextMs <= 0) {
      nextMs = 0;
      stillPlaying = false;
    }
  }

  return {
    ...state,
    currentMs: nextMs,
    direction: nextDir,
    playing: stillPlaying,
    lastTickMs: nowMs,
  };
}

/** Advances all playing `MotionNodeRuntime` entries (including concurrent `clipStates`) to `nowMs`. */
export function advanceMotionRuntimes(
  nodes: NodeMap,
  runtimes: Readonly<Record<NodeId, MotionNodeRuntime>>,
  nowMs: number,
): {
  readonly runtimes: Readonly<Record<NodeId, MotionNodeRuntime>>;
  readonly anyPlaying: boolean;
} {
  let anyPlaying = false;
  let changed = false;
  const next: Record<NodeId, MotionNodeRuntime> = { ...runtimes };

  for (const [nodeId, rt] of Object.entries(runtimes)) {
    const timeline = nodes[nodeId]?.motion;
    if (timeline === undefined) {
      if (rt.playing) {
        next[nodeId] = { ...rt, playing: false };
        changed = true;
      }
      continue;
    }

    if (rt.clipStates !== undefined && Object.keys(rt.clipStates).length > 0) {
      let nodeChanged = false;
      let nodeAnyPlaying = false;
      const nextStates: Record<string, MotionClipRuntimeState> = { ...rt.clipStates };
      for (const [cid, cState] of Object.entries(rt.clipStates)) {
        if (!cState.playing) continue;
        const clip = getMotionClip(timeline, cid);
        const advanced = advanceSingleClipState(clip, cState, nowMs);
        nextStates[cid] = advanced;
        nodeChanged = true;
        if (advanced.playing) nodeAnyPlaying = true;
      }
      if (nodeChanged) {
        changed = true;
        if (nodeAnyPlaying) anyPlaying = true;
        const primary =
          (rt.clipId !== undefined ? nextStates[rt.clipId] : undefined) ??
          Object.values(nextStates)[0];
        next[nodeId] = {
          ...rt,
          ...(primary !== undefined
            ? {
                currentMs: primary.currentMs,
                direction: primary.direction,
                track: primary.track,
              }
            : {}),
          playing: nodeAnyPlaying,
          clipStates: nextStates,
          lastTickMs: nowMs,
        };
      }
      continue;
    }

    if (!rt.playing) continue;
    const clip = getMotionClip(timeline, rt.clipId);
    const advanced = advanceSingleClipState(
      clip,
      {
        clipId: clip.id,
        track: rt.track,
        direction: rt.direction,
        currentMs: rt.currentMs,
        playing: rt.playing,
        toggledOn: rt.toggledOn,
        lastTickMs: rt.lastTickMs,
      },
      nowMs,
    );
    if (advanced.playing) anyPlaying = true;
    changed = true;
    next[nodeId] = {
      ...rt,
      currentMs: advanced.currentMs,
      direction: advanced.direction,
      playing: advanced.playing,
      lastTickMs: nowMs,
    };
  }

  return {
    runtimes: changed ? next : runtimes,
    anyPlaying,
  };
}

const LAYER_ORDER: Readonly<Record<MotionTrigger, number>> = {
  auto: 0,
  click: 1,
  hover: 2,
  press: 3,
};

/**
 * Evaluates ALL playable clips on `timeline` simultaneously at `timeMs` in deterministic
 * `auto -> click -> hover -> press` layer order for the EcoMotion editor's "Play All"
 * composition preview mode.
 */
export function evaluateMotionCompositionAtTime(
  sceneNodes: NodeMap,
  rootId: NodeId,
  timeline: MotionTimeline,
  timeMs: number,
  track: MotionTrackKind = 'forward',
): NodeMap {
  const clips = getMotionClips(timeline)
    .filter((c) => clipHasAnimation(c))
    .sort((a, b) => LAYER_ORDER[a.trigger] - LAYER_ORDER[b.trigger]);
  if (clips.length === 0) return sceneNodes;

  let working: NodeMap = sceneNodes;
  let hasBaseClipApplied = false;
  for (const clip of clips) {
    const dur = Math.max(50, clipDurationMs(clip, track));
    let localMs = timeMs;
    if (clip.mode === 'loop') {
      localMs = ((timeMs % dur) + dur) % dur;
    } else if (clip.mode === 'ping-pong') {
      const cycle = dur * 2;
      const pos = ((timeMs % cycle) + cycle) % cycle;
      localMs = pos <= dur ? pos : cycle - pos;
    } else {
      localMs = Math.max(0, Math.min(dur, timeMs));
    }
    const isOverlayTrigger = clip.trigger === 'hover' || clip.trigger === 'press';
    working = evaluateMotionClipAtTime(working, rootId, clip, track, localMs, {
      baseKeyframe: timeline.keyframes[0],
      additiveTransformOverlay: hasBaseClipApplied && isOverlayTrigger,
    });
    if (!isOverlayTrigger) {
      hasBaseClipApplied = true;
    }
  }
  return working;
}

/**
 * Composes all active Motion Timelines inside `frameId` onto `nodes` for rendering.
 * Supports BOTH non-destructive Property-Channel tracks (including concurrent Multi-Clip
 * Layering in `auto -> click -> hover -> press` order with additive transform delta blending
 * for secondary hover/press clips) and legacy snapshot keyframes!
 */
export function composeFrameWithMotion(
  nodes: NodeMap,
  frameId: NodeId,
  runtimes: Readonly<Record<NodeId, MotionNodeRuntime>>,
): NodeMap {
  let working: NodeMap = nodes;
  for (const nodeId of collectFrameMotionNodes(nodes, frameId)) {
    const timeline = nodes[nodeId]?.motion;
    if (timeline === undefined) continue;
    const rt = runtimes[nodeId];

    // Concurrent Multi-Clip Layering for non-destructive channel-based clips:
    // Only apply triggered/active clips (and omit idle returned hover/press clips so elements
    // always rest cleanly at their live Design state instead of sticking on a 0ms keyframe!).
    if (usesLayeredChannelClips(timeline)) {
      const clipStates = rt?.clipStates;
      if (clipStates === undefined || Object.keys(clipStates).length === 0) {
        continue;
      }
      const clips = getMotionClips(timeline);
      const activeEntries = Object.values(clipStates)
        .map((st) => ({ st, clip: clips.find((c) => c.id === st.clipId) }))
        .filter((e): e is { st: MotionClipRuntimeState; clip: MotionClip } => {
          if (e.clip === undefined) return false;
          if (
            (e.clip.trigger === 'hover' || e.clip.trigger === 'press') &&
            !e.st.playing &&
            !e.st.toggledOn &&
            e.st.currentMs <= 0
          ) {
            return false;
          }
          return true;
        })
        .sort((a, b) => LAYER_ORDER[a.clip.trigger] - LAYER_ORDER[b.clip.trigger]);

      let hasBaseClipApplied = false;
      for (const { st, clip } of activeEntries) {
        const isOverlayTrigger = clip.trigger === 'hover' || clip.trigger === 'press';
        working = evaluateMotionClipAtTime(working, nodeId, clip, st.track, st.currentMs, {
          baseKeyframe: timeline.keyframes[0],
          additiveTransformOverlay: hasBaseClipApplied && isOverlayTrigger,
          respectSolo: false,
          anchorToDesign: st.track === 'forward' && clip.trigger !== 'auto',
        });
        if (!isOverlayTrigger) {
          hasBaseClipApplied = true;
        }
      }
      continue;
    }

    const clip = getMotionClip(timeline, rt?.clipId);
    const track: MotionTrackKind = rt?.track ?? 'forward';
    const timeMs = rt?.currentMs ?? 0;
    working = evaluateMotionClipAtTime(working, nodeId, clip, track, timeMs, {
      baseKeyframe: timeline.keyframes[0],
      respectSolo: false,
    });
  }
  return working;
}

export interface MotionHitTarget {
  /** The node that owns the `MotionTimeline` (either an animated component or the composition Artboard). */
  readonly nodeId: NodeId;
  /** Optional specific clip matched (for Artboard/composition-level clips targeting inner layers). */
  readonly clipId?: string;
  /** The specific visual layer hit under the pointer. */
  readonly hitLayerId: NodeId;
}

/** Collects the visual hit-test layers for a composition-level clip stored on `frameId`. */
function clipTargetLayerIds(
  nodes: NodeMap,
  clip: MotionClip,
  frameId: NodeId,
): readonly NodeId[] {
  if (!clipHasAnimation(clip)) return [];
  if (
    clip.hitTargetNodeId !== undefined &&
    nodes[clip.hitTargetNodeId] !== undefined &&
    nodes[clip.hitTargetNodeId]!.visible
  ) {
    return [clip.hitTargetNodeId];
  }
  const chTracks = clip.channelTracks ?? [];
  const pBlocks = clip.presetBlocks ?? [];
  if (chTracks.length === 0 && pBlocks.length === 0) {
    return clip.keyframes.length >= 2 ? [frameId] : [];
  }
  const nonFrameIds: NodeId[] = [];
  const seen = new Set<NodeId>();
  let targetsFrameItself = false;
  for (const tr of chTracks) {
    if (tr.muted === true || tr.keyframes.length === 0) continue;
    if (tr.nodeId === frameId) {
      targetsFrameItself = true;
    } else if (!seen.has(tr.nodeId)) {
      seen.add(tr.nodeId);
      nonFrameIds.push(tr.nodeId);
    }
  }
  for (const blk of pBlocks) {
    if (blk.muted === true) continue;
    if (blk.nodeId === frameId) {
      targetsFrameItself = true;
    } else if (!seen.has(blk.nodeId)) {
      seen.add(blk.nodeId);
      nonFrameIds.push(blk.nodeId);
    }
  }
  if (nonFrameIds.length > 0) return nonFrameIds;
  return targetsFrameItself ? [frameId] : [];
}

/**
 * Hit-tests `localPoint` (relative to `frameId` top-left) against BOTH component-level
 * animated nodes AND composition/artboard-level EcoMotion clips targeting inner layers.
 */
export function resolveMotionHitTarget(
  nodes: NodeMap,
  frameId: NodeId,
  localPoint: Vec2,
  triggerFilter?: MotionTrigger,
): MotionHitTarget | null {
  const frame = nodes[frameId];
  if (frame === undefined) return null;
  const frameWm = worldMatrix(nodes, frameId);
  const worldPt: Vec2 = { x: frameWm.e + localPoint.x, y: frameWm.f + localPoint.y };

  // Build paint-order index map so topmost visual layers win accurately.
  const paintOrder = descendantsOf(nodes, frameId, true);
  const paintIndex = new Map<NodeId, number>();
  for (let i = 0; i < paintOrder.length; i++) {
    paintIndex.set(paintOrder[i]!, i);
  }

  const pointInNode = (targetId: NodeId): boolean => pointHitsNode(nodes, targetId, worldPt, 2);

  // Traverse motion owners in reverse paint order (inner components before the owning Artboard).
  const motionIds = collectFrameMotionNodes(nodes, frameId);
  for (let i = motionIds.length - 1; i >= 0; i--) {
    const id = motionIds[i]!;
    const n = nodes[id];
    if (n === undefined || !n.visible || n.motion === undefined) continue;
    const clips = getMotionClips(n.motion);
    const matchingClips =
      triggerFilter !== undefined
        ? clips.filter((clip) => clip.trigger === triggerFilter && clipHasAnimation(clip))
        : clips.filter((clip) => clip.trigger !== 'auto' && clipHasAnimation(clip));
    if (matchingClips.length === 0) continue;

    // Composition-level EcoMotion (timeline stored on the Artboard itself):
    // Hit-test the exact animated target layers referenced by each matching clip!
    if (id === frameId) {
      let bestMatch: { readonly clip: MotionClip; readonly layerId: NodeId; readonly order: number } | null = null;
      for (const clip of matchingClips) {
        const targetIds = clipTargetLayerIds(nodes, clip, frameId);
        for (const layerId of targetIds) {
          if (!pointInNode(layerId)) continue;
          const order = paintIndex.get(layerId) ?? 0;
          if (bestMatch === null || order >= bestMatch.order) {
            bestMatch = { clip, layerId, order };
          }
        }
      }
      if (bestMatch !== null) {
        return {
          nodeId: frameId,
          clipId: bestMatch.clip.id,
          hitLayerId: bestMatch.layerId,
        };
      }
      continue;
    }

    // Component-level motion node: hit-test the component's own bounds.
    if (pointInNode(id)) {
      return { nodeId: id, hitLayerId: id };
    }
  }
  return null;
}

/** Hit-tests `localPoint` (relative to `frameId` top-left) against animated components in `frameId`. */
export function resolveMotionHitNode(
  nodes: NodeMap,
  frameId: NodeId,
  localPoint: Vec2,
  triggerFilter?: MotionTrigger,
): NodeId | null {
  return resolveMotionHitTarget(nodes, frameId, localPoint, triggerFilter)?.nodeId ?? null;
}

/** Collects shape-accurate Hotspot hint boxes for every interactive Motion target inside `frameId`. */
export function collectMotionHotspots(
  nodes: NodeMap,
  frameId: NodeId,
): readonly FrameHotspotRect[] {
  const hotspots: FrameHotspotRect[] = [];
  const seenHotspotNodes = new Set<NodeId>();

  const pushHotspot = (targetId: NodeId, ownerId: NodeId): void => {
    if (seenHotspotNodes.has(targetId)) return;
    const spot = buildHotspotGeometry(nodes, frameId, targetId, 'motion', ownerId);
    if (spot === null) return;
    seenHotspotNodes.add(targetId);
    hotspots.push(spot);
  };

  for (const id of collectFrameMotionNodes(nodes, frameId)) {
    const n = nodes[id];
    if (n === undefined || n.motion === undefined) continue;
    if (!hasInteractiveMotionTrigger(n.motion)) continue;

    if (id === frameId) {
      for (const clip of getMotionClips(n.motion)) {
        if (clip.trigger === 'auto' || !clipHasAnimation(clip)) continue;
        const targets = clipTargetLayerIds(nodes, clip, frameId);
        const childTargets = targets.filter((layerId) => layerId !== frameId);
        if (childTargets.length > 0) {
          for (const layerId of childTargets) pushHotspot(layerId, frameId);
        } else if (targets.includes(frameId)) {
          pushHotspot(frameId, frameId);
        }
      }
    } else {
      pushHotspot(id, id);
    }
  }
  return hotspots;
}

import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  MotionChannelKeyframe,
  MotionChannelTrack,
  MotionPlaybackClock,
  MotionPresetBlock,
  MotionPresetCategory,
  MotionSpringConfig,
  NodeId,
  PrototypeEasing,
} from '../engine';
import {
  evaluatePresetBlockCurve,
  getMotionPreset,
  MOTION_BEZIER_PRESETS,
  MOTION_CHANNEL_LABELS,
  MOTION_SPRING_PRESETS,
} from '../engine';
import { ChevronIcon } from './icons';
import { EyeVisibleIcon, PresetGlyph } from './EcoMotionIcons';
import {
  bezierHandleToSegmentSpace,
  bezierToSpeedInfluence,
  channelAccentColor,
  computeSpeedMax,
  computeTrackValueRange,
  evaluateTrackPlotAt,
  evaluateTrackSpeedAt,
  getKeyframeBezier,
  getKeyframeSpring,
  isKeyframeSpring,
  isNumericChannel,
  keyframePlotValue,
  normalizePlotValue,
  samplePresetBlockSpeedCurve,
  sampleTrackCurve,
  sampleTrackSpeedCurve,
  segmentSpaceToBezierHandle,
  speedInfluenceToBezier,
  type SpeedCurvePoint,
  type TrackPlotRange,
} from './graph-curve-math';

export interface GraphChannelOption {
  readonly trackId: string;
  readonly keyframeId: string;
  readonly label: string;
  readonly timeMs: number;
  readonly isSpring: boolean;
}

export interface GraphKeyframeTarget {
  readonly trackId: string;
  readonly keyframeId: string;
}

export interface GraphKeyframePatch {
  readonly easing?: PrototypeEasing;
  readonly bezier?: readonly [number, number, number, number] | null;
  readonly spring?: MotionSpringConfig | null;
}

export interface EcoMotionGraphEditorProps {
  readonly keyframe: MotionChannelKeyframe | null;
  readonly trackLabel?: string;
  readonly segmentDurationMs?: number;
  readonly segmentStartMs?: number;
  readonly playheadMs?: number;
  readonly playbackClock?: MotionPlaybackClock | undefined;
  readonly durationMs?: number;
  readonly rulerMaxMs?: number;
  readonly channelTracks?: readonly MotionChannelTrack[];
  readonly presetBlocks?: readonly MotionPresetBlock[];
  readonly selectedPresetBlockId?: string | null;
  readonly layerNames?: Readonly<Record<NodeId, string>>;
  readonly selectedNodeIds?: readonly NodeId[];
  readonly channelOptions?: readonly GraphChannelOption[];
  readonly selectedKey?: GraphKeyframeTarget | null;
  readonly onSelectKey?: (trackId: string, keyframeId: string) => void;
  readonly onSelectPresetBlock?: (blockId: string | null) => void;
  readonly onPlayheadChange?: (ms: number) => void;
  readonly onUpdateKeyframe: (patch: GraphKeyframePatch) => void;
  readonly onUpdatePresetBlockCurve?: (blockId: string, patch: GraphKeyframePatch) => void;
  readonly onBatchUpdateKeyframes?: (
    targets: readonly GraphKeyframeTarget[],
    patch: GraphKeyframePatch,
  ) => void;
}

const PAD_L = 42;
const PAD_R = 16;
const PAD_T = 16;
const PAD_B = 18;
const RULER_H = 24;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function formatAxisTick(value: number, normalized: boolean): string {
  if (normalized) return `${Math.round(value * 100)}%`;
  if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(1)}k`;
  if (Math.abs(value - Math.round(value)) < 0.05) return String(Math.round(value));
  return value.toFixed(1);
}

function presetCategoryColor(category: MotionPresetCategory): string {
  switch (category) {
    case 'entrance':
      return '#a78bfa';
    case 'exit':
      return '#fb7185';
    case 'motion':
      return '#38bdf8';
    case 'emphasis':
      return '#fbbf24';
  }
}

function getPresetBlockBezier(
  block: MotionPresetBlock,
): readonly [number, number, number, number] {
  if (block.bezier !== undefined) return block.bezier;
  switch (block.easing) {
    case 'linear':
      return [0, 0, 1, 1];
    case 'ease-in':
      return [0.42, 0, 1, 1];
    case 'ease-out':
      return [0.22, 1, 0.36, 1];
    case 'ease-in-out':
      return [0.42, 0, 0.58, 1];
    default:
      return [0.22, 1, 0.36, 1];
  }
}

function getPresetBlockSpring(block: MotionPresetBlock): MotionSpringConfig {
  return block.spring ?? { stiffness: 320, damping: 20, mass: 1 };
}

/**
 * Blender-inspired Pro F-Curve Graph Editor for EcoMotion:
 * - Left collapsible Layer -> Preset FX & Channel tree with live search, visibility eyes & batch multi-select
 * - Center full-width Time x Value multi-curve viewport with ruler scrubbing, Normalize toggle,
 *   clickable keyframes/preset clips, and direct window-captured Bezier P1/P2 tangent handles
 * - Right Curve Inspector with Cubic-Bezier & Spring Physics presets supporting single, preset, or batch apply
 */
export function EcoMotionGraphEditor({
  keyframe,
  trackLabel,
  playheadMs = 0,
  playbackClock,
  durationMs = 300,
  rulerMaxMs,
  channelTracks = [],
  presetBlocks = [],
  selectedPresetBlockId,
  layerNames = {},
  selectedNodeIds,
  selectedKey = null,
  onSelectKey,
  onSelectPresetBlock,
  onPlayheadChange,
  onUpdateKeyframe,
  onUpdatePresetBlockCurve,
  onBatchUpdateKeyframes,
}: EcoMotionGraphEditorProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [viewportSize, setViewportSize] = useState<{ readonly w: number; readonly h: number }>({
    w: 560,
    h: 170,
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [graphMode, setGraphMode] = useState<'value' | 'speed'>('value');
  const [normalized, setNormalized] = useState(true);
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [showInspector, setShowInspector] = useState(true);
  const [collapsedLayers, setCollapsedLayers] = useState<Readonly<Record<NodeId, boolean>>>({});
  const [hiddenTrackIds, setHiddenTrackIds] = useState<Readonly<Record<string, boolean>>>({});
  const [selectedTrackIds, setSelectedTrackIds] = useState<readonly string[]>([]);
  const [internalPresetId, setInternalPresetId] = useState<string | null>(null);
  const preferredChannelKeysRef = useRef<readonly string[]>([]);
  const [draggingHandle, setDraggingHandle] = useState<
    'p1' | 'p2' | 'speed-out' | 'speed-in' | null
  >(null);
  const scrubbingRulerRef = useRef(false);

  // Track responsive pixel dimensions so SVG handles & typography stay crisp 1:1 (never stretched)
  useEffect(() => {
    const el = viewportRef.current;
    if (el === null) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 40 && rect.height > 40) {
        setViewportSize({
          w: Math.round(rect.width),
          h: Math.round(rect.height),
        });
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const timelineMaxMs = useMemo(() => {
    let maxKfTime = durationMs;
    for (const tr of channelTracks) {
      for (const kf of tr.keyframes) {
        if (kf.timeMs > maxKfTime) maxKfTime = kf.timeMs;
      }
    }
    for (const blk of presetBlocks) {
      if (blk.endMs > maxKfTime) maxKfTime = blk.endMs;
    }
    return Math.max(100, rulerMaxMs ?? Math.ceil((maxKfTime * 1.1) / 50) * 50);
  }, [channelTracks, presetBlocks, durationMs, rulerMaxMs]);

  const editableTracks = useMemo(
    () => channelTracks.filter((tr) => tr.keyframes.length >= 2),
    [channelTracks],
  );

  const selectPresetBlock = (blockId: string | null) => {
    setInternalPresetId(blockId);
    onSelectPresetBlock?.(blockId);
  };

  const resolvedPresetId =
    selectedPresetBlockId !== undefined ? selectedPresetBlockId : internalPresetId;
  const explicitPresetBlock = useMemo(
    () =>
      resolvedPresetId !== null
        ? (presetBlocks.find((b) => b.id === resolvedPresetId) ?? null)
        : null,
    [resolvedPresetId, presetBlocks],
  );
  const activePresetBlock = useMemo(
    () =>
      explicitPresetBlock ??
      (editableTracks.length === 0 && presetBlocks.length > 0 ? presetBlocks[0]! : null),
    [explicitPresetBlock, editableTracks.length, presetBlocks],
  );

  // Group both Preset Clips and Property Channels by layer for the collapsible hierarchy tree
  const layerGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const order: NodeId[] = [];
    const trackMap = new Map<NodeId, MotionChannelTrack[]>();
    const presetMap = new Map<NodeId, MotionPresetBlock[]>();
    const ensure = (nodeId: NodeId) => {
      if (!trackMap.has(nodeId)) {
        trackMap.set(nodeId, []);
        presetMap.set(nodeId, []);
        order.push(nodeId);
      }
    };
    for (const blk of presetBlocks) {
      const layerName = layerNames[blk.nodeId] ?? 'Layer';
      const presetLabel = getMotionPreset(blk.presetId).label;
      if (
        q.length > 0 &&
        !layerName.toLowerCase().includes(q) &&
        !presetLabel.toLowerCase().includes(q)
      ) {
        continue;
      }
      ensure(blk.nodeId);
      presetMap.get(blk.nodeId)!.push(blk);
    }
    for (const tr of channelTracks) {
      if (tr.keyframes.length < 2) continue;
      const layerName = layerNames[tr.nodeId] ?? 'Layer';
      const chName = MOTION_CHANNEL_LABELS[tr.channel];
      if (
        q.length > 0 &&
        !layerName.toLowerCase().includes(q) &&
        !chName.toLowerCase().includes(q)
      ) {
        continue;
      }
      ensure(tr.nodeId);
      trackMap.get(tr.nodeId)!.push(tr);
    }
    return order.map((nodeId) => ({
      nodeId,
      layerName: layerNames[nodeId] ?? 'Layer',
      tracks: trackMap.get(nodeId)!,
      presetBlocks: presetMap.get(nodeId)!,
    }));
  }, [channelTracks, presetBlocks, layerNames, searchQuery]);

  // Sync Graph Editor focus when canvas layer selection changes
  const selectedNodesSignature = (selectedNodeIds ?? []).join(',');
  const prevSelectionSigRef = useRef<string>(selectedNodesSignature);
  useEffect(() => {
    if (prevSelectionSigRef.current === selectedNodesSignature) return;
    prevSelectionSigRef.current = selectedNodesSignature;
    if (selectedNodeIds === undefined || selectedNodeIds.length === 0) return;
    const nodeSet = new Set(selectedNodeIds);
    const matching = editableTracks.filter((tr) => nodeSet.has(tr.nodeId));
    const matchingPresets = presetBlocks.filter((b) => nodeSet.has(b.nodeId));
    if (matchingPresets.length > 0 && (matching.length === 0 || explicitPresetBlock !== null)) {
      const firstPreset = matchingPresets[0]!;
      setInternalPresetId(firstPreset.id);
      onSelectPresetBlock?.(firstPreset.id);
      return;
    }
    if (matching.length > 0) {
      setInternalPresetId(null);
      onSelectPresetBlock?.(null);
      setSelectedTrackIds(matching.map((tr) => tr.id));
      const first = matching[0];
      if (first !== undefined && first.keyframes[1] !== undefined) {
        onSelectKey?.(first.id, first.keyframes[1].id);
      }
    }
  }, [
    selectedNodesSignature,
    selectedNodeIds,
    editableTracks,
    presetBlocks,
    explicitPresetBlock,
    onSelectKey,
    onSelectPresetBlock,
  ]);

  // Remember user's chosen (nodeId, channel) pairs whenever selectedTrackIds holds valid tracks
  useEffect(() => {
    if (selectedTrackIds.length === 0) return;
    const validTracks = editableTracks.filter((tr) => selectedTrackIds.includes(tr.id));
    if (validTracks.length > 0) {
      preferredChannelKeysRef.current = validTracks.map((tr) => `${tr.nodeId}::${tr.channel}`);
    }
  }, [selectedTrackIds, editableTracks]);

  // Re-bind selectedTrackIds across clip switches (where track IDs change) via matching (nodeId, channel)
  useEffect(() => {
    if (editableTracks.length === 0) return;
    const validIds = new Set(editableTracks.map((tr) => tr.id));
    if (selectedTrackIds.some((id) => validIds.has(id))) return;
    const preferred = preferredChannelKeysRef.current;
    if (preferred.length === 0) return;
    const prefSet = new Set(preferred);
    const matched = editableTracks.filter((tr) => prefSet.has(`${tr.nodeId}::${tr.channel}`));
    if (matched.length > 0) {
      setSelectedTrackIds(matched.map((tr) => tr.id));
      const first = matched[0];
      if (first !== undefined && first.keyframes[1] !== undefined) {
        onSelectKey?.(first.id, first.keyframes[1].id);
      }
    }
  }, [editableTracks, selectedTrackIds, onSelectKey]);

  // Prune stale selectedTrackIds when tracks change (with instant (nodeId, channel) fallback across clips)
  const activeSelectedTrackSet = useMemo(() => {
    const valid = new Set(editableTracks.map((t) => t.id));
    const pruned = selectedTrackIds.filter((id) => valid.has(id));
    if (pruned.length > 0) return new Set(pruned);
    if (preferredChannelKeysRef.current.length > 0) {
      const prefSet = new Set(preferredChannelKeysRef.current);
      const matchedIds = editableTracks
        .filter((tr) => prefSet.has(`${tr.nodeId}::${tr.channel}`))
        .map((tr) => tr.id);
      if (matchedIds.length > 0) return new Set(matchedIds);
    }
    if (selectedKey !== null && valid.has(selectedKey.trackId)) {
      return new Set([selectedKey.trackId]);
    }
    if (editableTracks.length > 0) return new Set([editableTracks[0]!.id]);
    return new Set<string>();
  }, [editableTracks, selectedTrackIds, selectedKey]);

  // Visible tracks rendered in the F-Curve viewport
  const visibleTracks = useMemo(() => {
    const base = editableTracks.filter((tr) => hiddenTrackIds[tr.id] !== true);
    if (selectedOnly) {
      if (activePresetBlock !== null) return [];
      const onlySel = base.filter((tr) => activeSelectedTrackSet.has(tr.id));
      return onlySel.length > 0 ? onlySel : base;
    }
    return base;
  }, [editableTracks, hiddenTrackIds, selectedOnly, activeSelectedTrackSet, activePresetBlock]);

  const visiblePresetBlocks = useMemo(() => {
    const base = presetBlocks.filter((blk) => hiddenTrackIds[`pblk:${blk.id}`] !== true);
    if (selectedOnly) {
      if (activePresetBlock !== null) {
        return base.filter((blk) => blk.id === activePresetBlock.id);
      }
      return [];
    }
    return base;
  }, [presetBlocks, hiddenTrackIds, selectedOnly, activePresetBlock]);

  // Resolve primary active track + segment for direct Bezier handle editing
  const activeSegment = useMemo(() => {
    if (activePresetBlock !== null) return null;
    const findInTrack = (tr: MotionChannelTrack, kfId?: string) => {
      if (tr.keyframes.length < 2) return null;
      const idx = kfId !== undefined ? tr.keyframes.findIndex((k) => k.id === kfId) : 1;
      const clampedIdx = idx >= 1 ? idx : 1;
      const curr = tr.keyframes[clampedIdx]!;
      const prev = tr.keyframes[clampedIdx - 1]!;
      return {
        track: tr,
        prevIndex: clampedIdx - 1,
        currIndex: clampedIdx,
        prev,
        curr,
      };
    };
    if (selectedKey !== null) {
      const tr = editableTracks.find((t) => t.id === selectedKey.trackId);
      if (tr !== undefined) return findInTrack(tr, selectedKey.keyframeId);
    }
    if (editableTracks.length > 0) {
      return findInTrack(editableTracks[0]!);
    }
    return null;
  }, [editableTracks, selectedKey, activePresetBlock]);

  const activeKeyframe = activePresetBlock === null ? (activeSegment?.curr ?? keyframe) : null;
  const isSpring =
    activePresetBlock !== null
      ? activePresetBlock.easing === 'spring' || activePresetBlock.spring !== undefined
      : activeKeyframe !== null
        ? isKeyframeSpring(activeKeyframe)
        : false;

  const bezier = useMemo<readonly [number, number, number, number]>(() => {
    if (activePresetBlock !== null) return getPresetBlockBezier(activePresetBlock);
    if (activeKeyframe === null) return [0.4, 0, 0.2, 1];
    return getKeyframeBezier(activeKeyframe);
  }, [activePresetBlock, activeKeyframe]);

  const spring = useMemo<MotionSpringConfig>(() => {
    if (activePresetBlock !== null) return getPresetBlockSpring(activePresetBlock);
    if (activeKeyframe === null) return { stiffness: 260, damping: 24, mass: 1 };
    return getKeyframeSpring(activeKeyframe);
  }, [activePresetBlock, activeKeyframe]);

  // Batch target calculation: when user selected multiple channels/a layer group, presets update ALL transitions!
  const batchTargets = useMemo<readonly GraphKeyframeTarget[]>(() => {
    if (activePresetBlock !== null || selectedTrackIds.length <= 1) return [];
    const out: GraphKeyframeTarget[] = [];
    for (const tr of editableTracks) {
      if (!activeSelectedTrackSet.has(tr.id)) continue;
      for (let i = 1; i < tr.keyframes.length; i++) {
        out.push({ trackId: tr.id, keyframeId: tr.keyframes[i]!.id });
      }
    }
    return out;
  }, [activePresetBlock, editableTracks, selectedTrackIds.length, activeSelectedTrackSet]);

  const isBatchMode =
    activePresetBlock === null && batchTargets.length > 1 && onBatchUpdateKeyframes !== undefined;

  const applyCurvePatch = (patch: GraphKeyframePatch) => {
    if (activePresetBlock !== null) {
      onUpdatePresetBlockCurve?.(activePresetBlock.id, patch);
    } else if (isBatchMode) {
      onBatchUpdateKeyframes!(batchTargets, patch);
    } else {
      onUpdateKeyframe(patch);
    }
  };

  // Compute Y-axis domain (normalized [-0.25..1.25] or shared actual-value domain with 25% overshoot room)
  const trackRanges = useMemo(() => {
    const map = new Map<string, TrackPlotRange>();
    for (const tr of visibleTracks) {
      map.set(tr.id, computeTrackValueRange(tr));
    }
    return map;
  }, [visibleTracks]);

  const sharedRawDomain = useMemo<TrackPlotRange>(() => {
    if (visibleTracks.length === 0) return { min: 0, max: 100 };
    let min = Infinity;
    let max = -Infinity;
    for (const tr of visibleTracks) {
      const r = trackRanges.get(tr.id);
      if (r === undefined) continue;
      if (r.min < min) min = r.min;
      if (r.max > max) max = r.max;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 100 };
    const span = Math.max(10, max - min);
    return { min: min - span * 0.24, max: max + span * 0.24 };
  }, [visibleTracks, trackRanges]);

  const plotW = Math.max(120, viewportSize.w - PAD_L - PAD_R);
  const plotH = Math.max(70, viewportSize.h - RULER_H - PAD_T - PAD_B);
  const plotTop = RULER_H + PAD_T;

  const timeToSvgX = (ms: number): number =>
    PAD_L + Math.max(0, Math.min(1, ms / timelineMaxMs)) * plotW;

  const svgXToTime = (svgX: number): number =>
    Math.max(0, Math.min(timelineMaxMs, ((svgX - PAD_L) / plotW) * timelineMaxMs));

  // Dynamic normalized Y-axis bounds so Overshoot / Anticipate / Spring curves & handles NEVER clip off-canvas
  const { normMin, normMax } = useMemo(() => {
    let minU = -0.24;
    let maxU = 1.24;
    const includeU = (u: number) => {
      if (!Number.isFinite(u)) return;
      const clamped = Math.max(-1.1, Math.min(2.1, u));
      if (clamped - 0.14 < minU) minU = clamped - 0.14;
      if (clamped + 0.14 > maxU) maxU = clamped + 0.14;
    };
    if (!isSpring) {
      includeU(bezier[1]);
      includeU(bezier[3]);
      includeU(1 - bezier[1]);
      includeU(1 - bezier[3]);
    }
    return { normMin: minU, normMax: maxU };
  }, [isSpring, bezier]);

  const effectiveNormalized = normalized || visibleTracks.length === 0;

  const presetProgressToSvgY = (u: number): number => {
    const frac = (u - normMin) / (normMax - normMin);
    return plotTop + (1 - frac) * plotH;
  };

  const svgYToPresetProgress = (svgY: number): number => {
    const frac = 1 - (svgY - plotTop) / plotH;
    return normMin + frac * (normMax - normMin);
  };

  const valueToSvgY = (trackId: string, plotValue: number): number => {
    if (effectiveNormalized) {
      const range = trackRanges.get(trackId) ?? { min: 0, max: 100 };
      const u = normalizePlotValue(plotValue, range);
      const frac = (u - normMin) / (normMax - normMin);
      return plotTop + (1 - frac) * plotH;
    }
    const span = Math.max(1e-4, sharedRawDomain.max - sharedRawDomain.min);
    const frac = (plotValue - sharedRawDomain.min) / span;
    return plotTop + (1 - frac) * plotH;
  };

  const svgYToPlotValue = (trackId: string, svgY: number): number => {
    const frac = 1 - (svgY - plotTop) / plotH;
    if (effectiveNormalized) {
      const range = trackRanges.get(trackId) ?? { min: 0, max: 100 };
      const u = normMin + frac * (normMax - normMin);
      return range.min + u * (range.max - range.min);
    }
    return sharedRawDomain.min + frac * (sharedRawDomain.max - sharedRawDomain.min);
  };

  // Pre-sample Speed Graph curves & max velocity when in Speed mode
  const speedGraphData = useMemo(() => {
    if (graphMode !== 'speed') {
      return {
        trackCurves: new Map<string, readonly SpeedCurvePoint[]>(),
        presetCurves: new Map<string, readonly SpeedCurvePoint[]>(),
        maxSpeed: 100,
      };
    }
    const trackCurves = new Map<string, readonly SpeedCurvePoint[]>();
    const presetCurves = new Map<string, readonly SpeedCurvePoint[]>();
    const all: (readonly SpeedCurvePoint[])[] = [];
    for (const tr of visibleTracks) {
      const pts = sampleTrackSpeedCurve(tr, timelineMaxMs, 48);
      trackCurves.set(tr.id, pts);
      all.push(pts);
    }
    for (const blk of visiblePresetBlocks) {
      const pts = samplePresetBlockSpeedCurve(
        blk.startMs,
        blk.endMs,
        (u) => evaluatePresetBlockCurve(blk, u),
        timelineMaxMs,
        48,
      );
      presetCurves.set(blk.id, pts);
      all.push(pts);
    }
    return {
      trackCurves,
      presetCurves,
      maxSpeed: computeSpeedMax(all),
    };
  }, [graphMode, visibleTracks, visiblePresetBlocks, timelineMaxMs]);

  const speedBaselineY = plotTop + plotH;
  const speedToSvgY = (speed: number): number => {
    const frac = Math.max(0, Math.min(1.04, speed / Math.max(1e-4, speedGraphData.maxSpeed)));
    return speedBaselineY - frac * plotH;
  };

  const activeSegmentRef = useRef(activeSegment);
  activeSegmentRef.current = activeSegment;
  const activePresetBlockRef = useRef(activePresetBlock);
  activePresetBlockRef.current = activePresetBlock;
  const bezierRef = useRef(bezier);
  bezierRef.current = bezier;
  const onUpdateRef = useRef(applyCurvePatch);
  onUpdateRef.current = applyCurvePatch;
  const onPlayheadRef = useRef(onPlayheadChange);
  onPlayheadRef.current = onPlayheadChange;
  const coordHelpersRef = useRef({
    svgXToTime,
    svgYToPlotValue,
    svgYToPresetProgress,
    trackRanges,
    durationMs,
  });
  coordHelpersRef.current = {
    svgXToTime,
    svgYToPlotValue,
    svgYToPresetProgress,
    trackRanges,
    durationMs,
  };

  // Window-level pointer capture for smooth Bezier P1/P2 handle sculpting & ruler playhead scrub
  useEffect(() => {
    const handleMove = (event: PointerEvent) => {
      const svg = svgRef.current;
      if (svg === null) return;
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) return;
      const localX = event.clientX - rect.left;
      const localY = event.clientY - rect.top;

      if (scrubbingRulerRef.current) {
        const rawMs = coordHelpersRef.current.svgXToTime(localX);
        const snap = event.shiftKey ? 50 : 10;
        const snapped = Math.round(rawMs / snap) * snap;
        const clamped = Math.max(0, Math.min(coordHelpersRef.current.durationMs, snapped));
        onPlayheadRef.current?.(clamped);
        return;
      }

      if (draggingHandle === null) return;

      // After Effects Speed Graph horizontal influence handle drag
      if (draggingHandle === 'speed-out' || draggingHandle === 'speed-in') {
        const presetBlk = activePresetBlockRef.current;
        const seg = activeSegmentRef.current;
        const t0 = presetBlk !== null ? presetBlk.startMs : seg?.prev.timeMs;
        const t1 = presetBlk !== null ? presetBlk.endMs : seg?.curr.timeMs;
        if (t0 === undefined || t1 === undefined) return;
        const dt = Math.max(1, t1 - t0);
        const tMs = coordHelpersRef.current.svgXToTime(localX);
        const curInf = bezierToSpeedInfluence(bezierRef.current);
        const nextBezier =
          draggingHandle === 'speed-out'
            ? speedInfluenceToBezier((tMs - t0) / dt, curInf.inInfluence)
            : speedInfluenceToBezier(curInf.outInfluence, (t1 - tMs) / dt);
        onUpdateRef.current({
          easing: 'ease-in-out',
          bezier: nextBezier,
          spring: null,
        });
        return;
      }

      // Direct Bezier sculpting on a DaVinci MotionPresetBlock (0% -> 100% over startMs..endMs)
      const presetBlk = activePresetBlockRef.current;
      if (presetBlk !== null) {
        const tMs = coordHelpersRef.current.svgXToTime(localX);
        const pVal = coordHelpersRef.current.svgYToPresetProgress(localY);
        const [nx, ny] = segmentSpaceToBezierHandle(
          presetBlk.startMs,
          presetBlk.endMs,
          0,
          1,
          tMs,
          pVal,
          1,
        );
        const cur = bezierRef.current;
        const nextBezier: [number, number, number, number] =
          draggingHandle === 'p1'
            ? [round2(nx), round2(ny), cur[2], cur[3]]
            : [cur[0], cur[1], round2(nx), round2(ny)];
        onUpdateRef.current({
          easing: 'ease-in-out',
          bezier: nextBezier,
          spring: null,
        });
        return;
      }

      const seg = activeSegmentRef.current;
      if (seg === null) return;
      const total = seg.track.keyframes.length;
      const v0 = keyframePlotValue(seg.prev, seg.track.channel, seg.prevIndex, total);
      const v1 = keyframePlotValue(seg.curr, seg.track.channel, seg.currIndex, total);
      const range = coordHelpersRef.current.trackRanges.get(seg.track.id) ?? { min: 0, max: 100 };
      const fallbackSpan = Math.max(10, range.max - range.min);

      const tMs = coordHelpersRef.current.svgXToTime(localX);
      const pVal = coordHelpersRef.current.svgYToPlotValue(seg.track.id, localY);
      const [nx, ny] = segmentSpaceToBezierHandle(
        seg.prev.timeMs,
        seg.curr.timeMs,
        v0,
        v1,
        tMs,
        pVal,
        fallbackSpan,
      );
      const cur = bezierRef.current;
      const nextBezier: [number, number, number, number] =
        draggingHandle === 'p1'
          ? [round2(nx), round2(ny), cur[2], cur[3]]
          : [cur[0], cur[1], round2(nx), round2(ny)];
      onUpdateRef.current({
        easing: 'ease-in-out',
        bezier: nextBezier,
        spring: null,
      });
    };
    const handleUp = () => {
      scrubbingRulerRef.current = false;
      setDraggingHandle(null);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
  }, [draggingHandle]);

  const rulerTicks = useMemo(() => {
    const minLabelSpacingPx = 68;
    const maxLabels = Math.max(1, Math.floor(Math.max(80, plotW) / minLabelSpacingPx));
    const minStepMs = timelineMaxMs / maxLabels;
    const candidates = [50, 100, 150, 200, 250, 300, 500, 1000, 2000, 5000];
    const step =
      candidates.find((c) => c >= minStepMs) ?? Math.ceil(minStepMs / 500) * 500;
    const ticks: number[] = [];
    for (let ms = 0; ms <= timelineMaxMs; ms += step) {
      ticks.push(ms);
    }
    const last = ticks[ticks.length - 1];
    if (last !== undefined && last < timelineMaxMs) {
      const gapPx = ((timelineMaxMs - last) / Math.max(1, timelineMaxMs)) * plotW;
      if (gapPx >= minLabelSpacingPx) {
        ticks.push(timelineMaxMs);
      } else if (ticks.length > 1) {
        ticks[ticks.length - 1] = timelineMaxMs;
      }
    }
    return ticks;
  }, [timelineMaxMs, plotW]);

  const yTicks = useMemo(() => {
    if (graphMode === 'speed') {
      const m = speedGraphData.maxSpeed;
      return [0, m * 0.5, m];
    }
    if (effectiveNormalized) return [0, 0.5, 1];
    const span = sharedRawDomain.max - sharedRawDomain.min;
    const mid = (sharedRawDomain.min + sharedRawDomain.max) / 2;
    return [sharedRawDomain.min + span * 0.2, mid, sharedRawDomain.max - span * 0.2];
  }, [graphMode, speedGraphData.maxSpeed, effectiveNormalized, sharedRawDomain]);

  const playheadLineRef = useRef<SVGLineElement | null>(null);
  const playheadCapRef = useRef<SVGRectElement | null>(null);
  const playheadTextRef = useRef<SVGTextElement | null>(null);
  const playheadDotsRef = useRef<Map<string, SVGCircleElement>>(new Map());
  const liveDotUpdaterRef = useRef<(liveMs: number, svgX: number) => void>(() => {});
  liveDotUpdaterRef.current = (liveMs: number, svgX: number) => {
    const xs = String(svgX);
    if (graphMode === 'value') {
      for (const blk of visiblePresetBlocks) {
        if (activePresetBlock?.id !== blk.id) continue;
        const dot = playheadDotsRef.current.get(`pblk:${blk.id}`);
        if (dot === undefined) continue;
        const span = Math.max(1, blk.endMs - blk.startMs);
        const rawT = Math.max(0, Math.min(1, (liveMs - blk.startMs) / span));
        const u =
          liveMs <= blk.startMs
            ? 0
            : liveMs >= blk.endMs
              ? 1
              : evaluatePresetBlockCurve(blk, rawT);
        dot.setAttribute('cx', xs);
        dot.setAttribute('cy', String(presetProgressToSvgY(u)));
      }
    }
    if (activePresetBlock === null) {
      for (const tr of visibleTracks) {
        if (!activeSelectedTrackSet.has(tr.id)) continue;
        const key = graphMode === 'speed' ? `spd:${tr.id}` : `val:${tr.id}`;
        const dot = playheadDotsRef.current.get(key);
        if (dot === undefined) continue;
        if (graphMode === 'speed') {
          const spd = evaluateTrackSpeedAt(tr, liveMs);
          if (spd === null) continue;
          dot.setAttribute('cx', xs);
          dot.setAttribute('cy', String(speedToSvgY(spd)));
        } else {
          const val = evaluateTrackPlotAt(tr, liveMs);
          if (val === null) continue;
          dot.setAttribute('cx', xs);
          dot.setAttribute('cy', String(valueToSvgY(tr.id, val)));
        }
      }
    }
  };

  useEffect(() => {
    if (playbackClock === undefined) return;
    return playbackClock.subscribe((liveMs) => {
      const clamped = Math.max(0, Math.min(timelineMaxMs, liveMs));
      const x = PAD_L + (clamped / timelineMaxMs) * plotW;
      const line = playheadLineRef.current;
      if (line !== null) {
        const xs = String(x);
        line.setAttribute('x1', xs);
        line.setAttribute('x2', xs);
      }
      const cap = playheadCapRef.current;
      if (cap !== null) {
        cap.setAttribute('x', String(Math.max(2, Math.min(viewportSize.w - 34, x - 16))));
      }
      const text = playheadTextRef.current;
      if (text !== null) {
        text.setAttribute('x', String(Math.max(18, Math.min(viewportSize.w - 18, x))));
        text.textContent = String(Math.round(liveMs));
      }
      liveDotUpdaterRef.current(liveMs, x);
    });
  }, [playbackClock, viewportSize.w, plotW, timelineMaxMs]);

  if (editableTracks.length === 0 && presetBlocks.length === 0 && activeKeyframe === null) {
    return (
      <div className="ecomotion-graph-empty" data-testid="ecomotion-graph-empty">
        Add at least two keyframes on any property channel (or pick a Motion Preset) to sculpt
        F-Curves and Spring physics here.
      </div>
    );
  }

  // Active Bezier tangent handle coordinates in SVG space (works for BOTH Preset Blocks & Manual Channels!)
  const activeHandles = (() => {
    if (isSpring) return null;
    if (activePresetBlock !== null) {
      const def = getMotionPreset(activePresetBlock.presetId);
      const h1 = bezierHandleToSegmentSpace(
        activePresetBlock.startMs,
        activePresetBlock.endMs,
        0,
        1,
        bezier[0],
        bezier[1],
        1,
      );
      const h2 = bezierHandleToSegmentSpace(
        activePresetBlock.startMs,
        activePresetBlock.endMs,
        0,
        1,
        bezier[2],
        bezier[3],
        1,
      );
      return {
        color: presetCategoryColor(def.category),
        p0x: timeToSvgX(activePresetBlock.startMs),
        p0y: presetProgressToSvgY(0),
        p3x: timeToSvgX(activePresetBlock.endMs),
        p3y: presetProgressToSvgY(1),
        p1x: timeToSvgX(h1.timeMs),
        p1y: presetProgressToSvgY(h1.plotValue),
        p2x: timeToSvgX(h2.timeMs),
        p2y: presetProgressToSvgY(h2.plotValue),
      };
    }
    if (activeSegment === null) return null;
    const total = activeSegment.track.keyframes.length;
    const v0 = keyframePlotValue(
      activeSegment.prev,
      activeSegment.track.channel,
      activeSegment.prevIndex,
      total,
    );
    const v1 = keyframePlotValue(
      activeSegment.curr,
      activeSegment.track.channel,
      activeSegment.currIndex,
      total,
    );
    const range = trackRanges.get(activeSegment.track.id) ?? { min: 0, max: 100 };
    const fallbackSpan = Math.max(10, range.max - range.min);
    const h1 = bezierHandleToSegmentSpace(
      activeSegment.prev.timeMs,
      activeSegment.curr.timeMs,
      v0,
      v1,
      bezier[0],
      bezier[1],
      fallbackSpan,
    );
    const h2 = bezierHandleToSegmentSpace(
      activeSegment.prev.timeMs,
      activeSegment.curr.timeMs,
      v0,
      v1,
      bezier[2],
      bezier[3],
      fallbackSpan,
    );
    return {
      color: channelAccentColor(activeSegment.track.channel),
      p0x: timeToSvgX(activeSegment.prev.timeMs),
      p0y: valueToSvgY(activeSegment.track.id, v0),
      p3x: timeToSvgX(activeSegment.curr.timeMs),
      p3y: valueToSvgY(activeSegment.track.id, v1),
      p1x: timeToSvgX(h1.timeMs),
      p1y: valueToSvgY(activeSegment.track.id, h1.plotValue),
      p2x: timeToSvgX(h2.timeMs),
      p2y: valueToSvgY(activeSegment.track.id, h2.plotValue),
    };
  })();

  const activeSpeedHandles = (() => {
    if (graphMode !== 'speed' || isSpring) return null;
    const inf = bezierToSpeedInfluence(bezier);
    if (activePresetBlock !== null) {
      const def = getMotionPreset(activePresetBlock.presetId);
      const t0 = activePresetBlock.startMs;
      const t1 = activePresetBlock.endMs;
      const dt = Math.max(1, t1 - t0);
      return {
        color: presetCategoryColor(def.category),
        p0x: timeToSvgX(t0),
        p3x: timeToSvgX(t1),
        outX: timeToSvgX(t0 + inf.outInfluence * dt),
        inX: timeToSvgX(t1 - inf.inInfluence * dt),
        y: speedBaselineY,
        outPct: Math.round(inf.outInfluence * 100),
        inPct: Math.round(inf.inInfluence * 100),
      };
    }
    if (activeSegment === null) return null;
    const t0 = activeSegment.prev.timeMs;
    const t1 = activeSegment.curr.timeMs;
    const dt = Math.max(1, t1 - t0);
    return {
      color: channelAccentColor(activeSegment.track.channel),
      p0x: timeToSvgX(t0),
      p3x: timeToSvgX(t1),
      outX: timeToSvgX(t0 + inf.outInfluence * dt),
      inX: timeToSvgX(t1 - inf.inInfluence * dt),
      y: speedBaselineY,
      outPct: Math.round(inf.outInfluence * 100),
      inPct: Math.round(inf.inInfluence * 100),
    };
  })();

  const activeHeaderLabel =
    activePresetBlock !== null
      ? `${layerNames[activePresetBlock.nodeId] ?? 'Layer'} · ${
          getMotionPreset(activePresetBlock.presetId).label
        } (${activePresetBlock.startMs}→${activePresetBlock.endMs}ms)`
      : isBatchMode
        ? `${activeSelectedTrackSet.size} channels (${batchTargets.length} keys)`
        : activeSegment !== null
          ? `${layerNames[activeSegment.track.nodeId] ?? 'Layer'} · ${
              MOTION_CHANNEL_LABELS[activeSegment.track.channel]
            } @ ${Math.round(activeSegment.curr.timeMs)}ms`
          : trackLabel !== undefined && activeKeyframe !== null
            ? `${trackLabel} @ ${Math.round(activeKeyframe.timeMs)}ms`
            : 'Curve';

  const hasHiddenTracks = Object.values(hiddenTrackIds).some(Boolean);
  const playheadSvgX = timeToSvgX(playheadMs);
  const workEndSvgX = timeToSvgX(durationMs);

  return (
    <div className="em-fcurve" data-testid="ecomotion-graph-editor">
      {/* After Effects / Blender Pro F-Curve Top Toolbar */}
      <div className="em-fcurve-topbar">
        <div className="em-fcurve-topbar-left">
          <div className="em-fcurve-mode-seg" role="tablist" aria-label="Graph editor mode">
            <button
              type="button"
              role="tab"
              aria-selected={graphMode === 'value'}
              className={`em-fcurve-mode-btn${graphMode === 'value' ? ' is-active' : ''}`}
              data-testid="em-graph-mode-value"
              onClick={() => setGraphMode('value')}
            >
              Value
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={graphMode === 'speed'}
              className={`em-fcurve-mode-btn${graphMode === 'speed' ? ' is-active' : ''}`}
              data-testid="em-graph-mode-speed"
              onClick={() => setGraphMode('speed')}
            >
              Speed
            </button>
          </div>
          {!showInspector ? (
            <div className="em-fcurve-ease-group" role="group" aria-label="Quick easing">
              <button
                type="button"
                className="em-fcurve-pill-btn"
                data-testid="em-graph-easy-ease-btn"
                title="Easy Ease (F9) — smooth acceleration and deceleration"
                onClick={() =>
                  applyCurvePatch({
                    easing: 'ease-in-out',
                    bezier: [0.33, 0, 0.67, 1],
                    spring: null,
                  })
                }
              >
                Easy Ease
              </button>
              <button
                type="button"
                className="em-fcurve-pill-btn"
                data-testid="em-graph-ease-in-btn"
                title="Ease In (Shift+F9) — slow start, fast end"
                onClick={() =>
                  applyCurvePatch({
                    easing: 'ease-in',
                    bezier: [0.42, 0, 1, 1],
                    spring: null,
                  })
                }
              >
                Ease In
              </button>
              <button
                type="button"
                className="em-fcurve-pill-btn"
                data-testid="em-graph-ease-out-btn"
                title="Ease Out (Ctrl+Shift+F9) — fast start, smooth settle"
                onClick={() =>
                  applyCurvePatch({
                    easing: 'ease-out',
                    bezier: [0, 0, 0.58, 1],
                    spring: null,
                  })
                }
              >
                Ease Out
              </button>
            </div>
          ) : null}
          <div className="em-fcurve-search-wrap">
            <input
              type="search"
              className="em-fcurve-search"
              aria-label="Search graph channels"
              placeholder="Filter curves..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
          <button
            type="button"
            className={`em-fcurve-pill-btn${normalized && graphMode === 'value' ? ' is-active' : ''}`}
            aria-pressed={normalized && graphMode === 'value'}
            disabled={graphMode === 'speed'}
            title="Normalize all Value curves to 0-100% height for easy side-by-side comparison"
            onClick={() => setNormalized((v) => !v)}
          >
            Normalize
          </button>
          <button
            type="button"
            className={`em-fcurve-pill-btn${selectedOnly ? ' is-active' : ''}`}
            aria-pressed={selectedOnly}
            title="Display only selected curve channels"
            onClick={() => setSelectedOnly((v) => !v)}
          >
            Selected Only
          </button>
          {hasHiddenTracks ? (
            <button
              type="button"
              className="em-fcurve-pill-btn"
              onClick={() => setHiddenTrackIds({})}
            >
              Show All
            </button>
          ) : null}
        </div>
        <div className="em-fcurve-topbar-right">
          {isBatchMode ? (
            <span className="em-fcurve-batch-badge" data-testid="graph-batch-badge">
              Batch · {activeSelectedTrackSet.size} ch
            </span>
          ) : null}
          <span className="em-fcurve-active-meta">{activeHeaderLabel}</span>
          <button
            type="button"
            className={`em-fcurve-pill-btn${showInspector ? ' is-active' : ''}`}
            aria-pressed={showInspector}
            title="Toggle Easing & Spring Curve Inspector"
            onClick={() => setShowInspector((v) => !v)}
          >
            Easing
          </button>
        </div>
      </div>

      {/* Main 3-Pane F-Curve Workspace */}
      <div className="em-fcurve-body">
        {/* Pane 1: Collapsible Layer -> Channel Hierarchy Tree */}
        <div className="em-fcurve-tree" role="tree" aria-label="Animated curve channels">
          {layerGroups.length === 0 ? (
            <div className="em-fcurve-tree-empty">No matching curves</div>
          ) : (
            layerGroups.map((group) => {
              const isCollapsed = collapsedLayers[group.nodeId] === true;
              const totalCount = group.tracks.length + group.presetBlocks.length;
              const allTracksSelected =
                group.tracks.length > 0 &&
                activePresetBlock === null &&
                group.tracks.every((t) => activeSelectedTrackSet.has(t.id));
              const hasActivePresetInGroup =
                activePresetBlock !== null &&
                group.presetBlocks.some((b) => b.id === activePresetBlock.id);
              const allGroupHidden =
                group.tracks.every((t) => hiddenTrackIds[t.id] === true) &&
                group.presetBlocks.every((b) => hiddenTrackIds[`pblk:${b.id}`] === true);
              return (
                <div key={group.nodeId} className="em-fcurve-layer-group" role="treeitem" aria-expanded={!isCollapsed}>
                  <div
                    className={`em-fcurve-layer-row${
                      allTracksSelected || hasActivePresetInGroup ? ' is-active' : ''
                    }`}
                  >
                    <button
                      type="button"
                      className="em-fcurve-chev"
                      aria-label={isCollapsed ? `Expand ${group.layerName}` : `Collapse ${group.layerName}`}
                      onClick={() =>
                        setCollapsedLayers((prev) => ({
                          ...prev,
                          [group.nodeId]: !isCollapsed,
                        }))
                      }
                    >
                      <ChevronIcon size={11} open={!isCollapsed} />
                    </button>
                    <button
                      type="button"
                      className="em-fcurve-layer-btn"
                      title="Click to select channels or preset curves on this layer"
                      onClick={(e) => {
                        if (group.tracks.length === 0 && group.presetBlocks.length > 0) {
                          selectPresetBlock(group.presetBlocks[0]!.id);
                          return;
                        }
                        selectPresetBlock(null);
                        const ids = group.tracks.map((t) => t.id);
                        if (e.shiftKey || e.ctrlKey || e.metaKey) {
                          setSelectedTrackIds((prev) => {
                            const set = new Set(prev.length > 0 ? prev : [...activeSelectedTrackSet]);
                            for (const id of ids) set.add(id);
                            return [...set];
                          });
                        } else {
                          setSelectedTrackIds(ids);
                        }
                        const first = group.tracks[0];
                        if (first !== undefined && first.keyframes[1] !== undefined) {
                          onSelectKey?.(first.id, first.keyframes[1].id);
                        }
                      }}
                    >
                      <span className="em-fcurve-layer-name">{group.layerName}</span>
                      <span className="em-fcurve-layer-count">{totalCount}</span>
                    </button>
                    <button
                      type="button"
                      className={`em-fcurve-eye${allGroupHidden ? ' is-hidden' : ''}`}
                      aria-label={allGroupHidden ? `Show ${group.layerName} curves` : `Hide ${group.layerName} curves`}
                      title={allGroupHidden ? 'Show layer curves' : 'Hide layer curves'}
                      onClick={() =>
                        setHiddenTrackIds((prev) => {
                          const next = { ...prev };
                          for (const t of group.tracks) next[t.id] = !allGroupHidden;
                          for (const b of group.presetBlocks) next[`pblk:${b.id}`] = !allGroupHidden;
                          return next;
                        })
                      }
                    >
                      <EyeVisibleIcon size={12} muted={allGroupHidden} />
                    </button>
                  </div>

                  {!isCollapsed
                    ? group.presetBlocks.map((blk) => {
                        const def = getMotionPreset(blk.presetId);
                        const isSel = activePresetBlock?.id === blk.id;
                        const hideKey = `pblk:${blk.id}`;
                        const isHidden = hiddenTrackIds[hideKey] === true;
                        const accent = presetCategoryColor(def.category);
                        const hasSpring = blk.easing === 'spring' || blk.spring !== undefined;
                        return (
                          <div
                            key={blk.id}
                            className={`em-fcurve-ch-row em-fcurve-preset-row${
                              isSel ? ' is-active' : ''
                            }${isHidden ? ' is-hidden' : ''}`}
                            data-testid={`em-graph-preset-row-${blk.presetId}`}
                          >
                            <button
                              type="button"
                              className="em-fcurve-ch-btn"
                              aria-pressed={isSel}
                              title={`Sculpt ${def.label} curve (${blk.startMs}→${blk.endMs}ms)`}
                              onClick={() => selectPresetBlock(blk.id)}
                            >
                              <span
                                className="em-fcurve-preset-glyph"
                                style={{ color: accent }}
                                aria-hidden="true"
                              >
                                <PresetGlyph id={blk.presetId} size={11} />
                              </span>
                              <span className="em-fcurve-ch-name">{def.label}</span>
                              {hasSpring ? (
                                <span className="em-fcurve-ch-tag">Spr</span>
                              ) : null}
                            </button>
                            <button
                              type="button"
                              className={`em-fcurve-eye${isHidden ? ' is-hidden' : ''}`}
                              aria-label={
                                isHidden ? `Show ${def.label} curve` : `Hide ${def.label} curve`
                              }
                              onClick={() =>
                                setHiddenTrackIds((prev) => ({
                                  ...prev,
                                  [hideKey]: !isHidden,
                                }))
                              }
                            >
                              <EyeVisibleIcon size={12} muted={isHidden} />
                            </button>
                          </div>
                        );
                      })
                    : null}

                  {!isCollapsed
                    ? group.tracks.map((tr) => {
                        const isSel =
                          activePresetBlock === null && activeSelectedTrackSet.has(tr.id);
                        const isHidden = hiddenTrackIds[tr.id] === true;
                        const accent = channelAccentColor(tr.channel);
                        const firstTargetKf = tr.keyframes[1] ?? tr.keyframes[0];
                        const hasSpring = tr.keyframes.some((k) => isKeyframeSpring(k));
                        return (
                          <div
                            key={tr.id}
                            className={`em-fcurve-ch-row${isSel ? ' is-active' : ''}${
                              isHidden ? ' is-hidden' : ''
                            }`}
                          >
                            <button
                              type="button"
                              className="em-fcurve-ch-btn"
                              aria-pressed={isSel}
                              title="Click to inspect · Ctrl/Shift+Click to multi-select for batch presets"
                              onClick={(e) => {
                                selectPresetBlock(null);
                                if (e.shiftKey || e.ctrlKey || e.metaKey) {
                                  setSelectedTrackIds((prev) => {
                                    const base =
                                      prev.length > 0 ? prev : [...activeSelectedTrackSet];
                                    return base.includes(tr.id) && base.length > 1
                                      ? base.filter((id) => id !== tr.id)
                                      : base.includes(tr.id)
                                        ? base
                                        : [...base, tr.id];
                                  });
                                } else {
                                  setSelectedTrackIds([tr.id]);
                                }
                                if (firstTargetKf !== undefined) {
                                  onSelectKey?.(tr.id, firstTargetKf.id);
                                }
                              }}
                            >
                              <span
                                className="em-fcurve-ch-swatch"
                                style={{ backgroundColor: accent }}
                                aria-hidden="true"
                              />
                              <span className="em-fcurve-ch-name">
                                {MOTION_CHANNEL_LABELS[tr.channel]}
                              </span>
                              {hasSpring ? (
                                <span className="em-fcurve-ch-tag">Spr</span>
                              ) : null}
                            </button>
                            <button
                              type="button"
                              className={`em-fcurve-eye${isHidden ? ' is-hidden' : ''}`}
                              aria-label={
                                isHidden
                                  ? `Show ${MOTION_CHANNEL_LABELS[tr.channel]} curve`
                                  : `Hide ${MOTION_CHANNEL_LABELS[tr.channel]} curve`
                              }
                              onClick={() =>
                                setHiddenTrackIds((prev) => ({
                                  ...prev,
                                  [tr.id]: !isHidden,
                                }))
                              }
                            >
                              <EyeVisibleIcon size={12} muted={isHidden} />
                            </button>
                          </div>
                        );
                      })
                    : null}
                </div>
              );
            })
          )}
        </div>

        {/* Pane 2: Full-Width Multi-Channel Time x Value F-Curve Canvas */}
        <div className="em-fcurve-viewport" ref={viewportRef}>
          <svg
            ref={svgRef}
            className="em-fcurve-svg"
            width={viewportSize.w}
            height={viewportSize.h}
            viewBox={`0 0 ${viewportSize.w} ${viewportSize.h}`}
            role="img"
            aria-label={isSpring ? 'Spring physics F-Curve graph' : 'Cubic-Bezier F-Curve graph'}
          >
            {/* Top Time Ruler Strip (clickable/draggable to scrub playhead) */}
            <rect
              x={0}
              y={0}
              width={viewportSize.w}
              height={RULER_H}
              className="em-fcurve-ruler-bg"
              onPointerDown={(e) => {
                if (e.button !== 0 || onPlayheadChange === undefined) return;
                const svg = svgRef.current;
                if (svg === null) return;
                const rect = svg.getBoundingClientRect();
                scrubbingRulerRef.current = true;
                const rawMs = svgXToTime(e.clientX - rect.left);
                const snap = e.shiftKey ? 50 : 10;
                onPlayheadChange(
                  Math.max(0, Math.min(durationMs, Math.round(rawMs / snap) * snap)),
                );
              }}
            />

            {/* Active Clip Work-Area Shading */}
            <rect
              x={PAD_L}
              y={RULER_H}
              width={Math.max(0, workEndSvgX - PAD_L)}
              height={viewportSize.h - RULER_H}
              className="em-fcurve-work-bg"
            />
            <line
              x1={workEndSvgX}
              y1={RULER_H}
              x2={workEndSvgX}
              y2={viewportSize.h}
              className="em-fcurve-work-end"
            />

            {/* Vertical Time Gridlines & Ruler Labels */}
            {rulerTicks.map((ms) => {
              const x = timeToSvgX(ms);
              const isNearRight = x > viewportSize.w - 40;
              return (
                <g key={`rt-${ms}`}>
                  <line
                    x1={x}
                    y1={RULER_H}
                    x2={x}
                    y2={viewportSize.h}
                    className="em-fcurve-grid"
                  />
                  <text
                    x={isNearRight ? Math.min(viewportSize.w - 4, x - 3) : x + 4}
                    y={15}
                    textAnchor={isNearRight ? 'end' : 'start'}
                    className="em-fcurve-ruler-label"
                  >
                    {ms}ms
                  </text>
                </g>
              );
            })}

            {/* Horizontal Value / Speed Gridlines & Y-Axis Labels */}
            {yTicks.map((val, idx) => {
              const y =
                graphMode === 'speed'
                  ? speedToSvgY(val)
                  : effectiveNormalized
                    ? plotTop + (1 - (val - normMin) / (normMax - normMin)) * plotH
                    : plotTop +
                      (1 -
                        (val - sharedRawDomain.min) /
                          Math.max(1e-4, sharedRawDomain.max - sharedRawDomain.min)) *
                        plotH;
              const isEdge =
                graphMode === 'speed' ? val === 0 : effectiveNormalized && (val === 0 || val === 1);
              return (
                <g key={`yt-${idx}`}>
                  <line
                    x1={PAD_L}
                    y1={y}
                    x2={viewportSize.w - PAD_R}
                    y2={y}
                    className={isEdge ? 'em-fcurve-baseline' : 'em-fcurve-grid'}
                  />
                  <text
                    x={PAD_L - 6}
                    y={y + 3}
                    textAnchor="end"
                    className="em-fcurve-axis-label"
                  >
                    {graphMode === 'speed'
                      ? formatAxisTick(val, false)
                      : formatAxisTick(val, effectiveNormalized)}
                  </text>
                </g>
              );
            })}

            {graphMode === 'speed' ? (
              <>
                {/* Speed Graph: Preset Block Velocity Curves */}
                {visiblePresetBlocks.map((blk) => {
                  const pts = speedGraphData.presetCurves.get(blk.id) ?? [];
                  if (pts.length === 0) return null;
                  const def = getMotionPreset(blk.presetId);
                  const color = presetCategoryColor(def.category);
                  const isSel = activePresetBlock?.id === blk.id;
                  const lineD = pts
                    .map(
                      (pt, i) =>
                        `${i === 0 ? 'M' : 'L'} ${timeToSvgX(pt.timeMs).toFixed(1)} ${speedToSvgY(
                          pt.speed,
                        ).toFixed(1)}`,
                    )
                    .join(' ');
                  const firstX = timeToSvgX(pts[0]!.timeMs).toFixed(1);
                  const lastX = timeToSvgX(pts[pts.length - 1]!.timeMs).toFixed(1);
                  const areaD = `${lineD} L ${lastX} ${speedBaselineY.toFixed(1)} L ${firstX} ${speedBaselineY.toFixed(1)} Z`;
                  return (
                    <g
                      key={`spd-pblk-${blk.id}`}
                      className={`em-fcurve-group${isSel ? ' is-selected' : ''}`}
                      data-testid={`em-fcurve-speed-preset-${blk.presetId}`}
                    >
                      <path
                        d={areaD}
                        fill={color}
                        className="em-fcurve-speed-area"
                        fillOpacity={isSel ? 0.16 : 0.06}
                      />
                      <path
                        d={lineD}
                        fill="none"
                        stroke={color}
                        strokeWidth={isSel ? 2.2 : 1.3}
                        strokeOpacity={blk.muted ? 0.35 : isSel ? 0.96 : 0.45}
                        strokeLinecap="round"
                        style={{ cursor: 'pointer' }}
                        onClick={() => selectPresetBlock(blk.id)}
                      />
                      <circle
                        cx={timeToSvgX(blk.startMs)}
                        cy={speedBaselineY}
                        r={isSel ? 4.2 : 3}
                        fill={color}
                        stroke="#0f111a"
                        strokeWidth={1.4}
                        style={{ cursor: 'pointer' }}
                        onClick={(e) => {
                          e.stopPropagation();
                          selectPresetBlock(blk.id);
                        }}
                      />
                      <circle
                        cx={timeToSvgX(blk.endMs)}
                        cy={speedBaselineY}
                        r={isSel ? 4.6 : 3}
                        fill={isSel ? '#ffffff' : color}
                        stroke={isSel ? color : '#0f111a'}
                        strokeWidth={isSel ? 2 : 1.4}
                        style={{ cursor: 'pointer' }}
                        onClick={(e) => {
                          e.stopPropagation();
                          selectPresetBlock(blk.id);
                        }}
                      />
                    </g>
                  );
                })}

                {/* Speed Graph: Channel Track Velocity Curves */}
                {visibleTracks.map((tr) => {
                  const pts = speedGraphData.trackCurves.get(tr.id) ?? [];
                  if (pts.length === 0) return null;
                  const isSel = activePresetBlock === null && activeSelectedTrackSet.has(tr.id);
                  const color = channelAccentColor(tr.channel);
                  const lineD = pts
                    .map(
                      (pt, i) =>
                        `${i === 0 ? 'M' : 'L'} ${timeToSvgX(pt.timeMs).toFixed(1)} ${speedToSvgY(
                          pt.speed,
                        ).toFixed(1)}`,
                    )
                    .join(' ');
                  const firstX = timeToSvgX(pts[0]!.timeMs).toFixed(1);
                  const lastX = timeToSvgX(pts[pts.length - 1]!.timeMs).toFixed(1);
                  const areaD = `${lineD} L ${lastX} ${speedBaselineY.toFixed(1)} L ${firstX} ${speedBaselineY.toFixed(1)} Z`;
                  return (
                    <g
                      key={`spd-tr-${tr.id}`}
                      className={isSel ? 'em-fcurve-group is-selected' : 'em-fcurve-group'}
                      data-testid={`em-fcurve-speed-track-${tr.channel}`}
                    >
                      <path
                        d={areaD}
                        fill={color}
                        className="em-fcurve-speed-area"
                        fillOpacity={isSel ? 0.16 : 0.05}
                      />
                      <path
                        d={lineD}
                        fill="none"
                        stroke={color}
                        strokeWidth={isSel ? 2.1 : 1.3}
                        strokeOpacity={isSel ? 0.96 : 0.42}
                        strokeLinecap="round"
                        style={{ cursor: 'pointer' }}
                        onClick={() => {
                          selectPresetBlock(null);
                          setSelectedTrackIds([tr.id]);
                          if (tr.keyframes[1] !== undefined) {
                            onSelectKey?.(tr.id, tr.keyframes[1].id);
                          }
                        }}
                      />
                      {tr.keyframes.map((kf, kfIdx) => {
                        const cx = timeToSvgX(kf.timeMs);
                        const isPrimary =
                          activeSegment?.track.id === tr.id && activeSegment.curr.id === kf.id;
                        return (
                          <circle
                            key={kf.id}
                            cx={cx}
                            cy={speedBaselineY}
                            r={isPrimary ? 4.8 : isSel ? 3.6 : 2.8}
                            fill={isPrimary ? '#ffffff' : color}
                            stroke={isPrimary ? color : '#0f111a'}
                            strokeWidth={isPrimary ? 2.1 : 1.3}
                            style={{ cursor: 'pointer' }}
                            onClick={(e) => {
                              e.stopPropagation();
                              selectPresetBlock(null);
                              setSelectedTrackIds([tr.id]);
                              const targetKf =
                                kfIdx === 0 && tr.keyframes[1] !== undefined ? tr.keyframes[1] : kf;
                              onSelectKey?.(tr.id, targetKf.id);
                            }}
                          />
                        );
                      })}
                    </g>
                  );
                })}

                {/* AE Horizontal Speed Influence Handles on Baseline */}
                {activeSpeedHandles !== null ? (
                  <g className="em-fcurve-handles">
                    <line
                      x1={activeSpeedHandles.p0x}
                      y1={activeSpeedHandles.y}
                      x2={activeSpeedHandles.outX}
                      y2={activeSpeedHandles.y}
                      stroke="#facc15"
                      strokeWidth={2}
                      strokeOpacity={0.9}
                    />
                    <line
                      x1={activeSpeedHandles.p3x}
                      y1={activeSpeedHandles.y}
                      x2={activeSpeedHandles.inX}
                      y2={activeSpeedHandles.y}
                      stroke="#facc15"
                      strokeWidth={2}
                      strokeOpacity={0.9}
                    />
                    <circle
                      cx={activeSpeedHandles.outX}
                      cy={activeSpeedHandles.y}
                      r={5.5}
                      className={`em-fcurve-speed-handle${
                        draggingHandle === 'speed-out' ? ' is-dragging' : ''
                      }`}
                      data-testid="graph-speed-handle-out"
                      onPointerDown={(event) => {
                        event.stopPropagation();
                        event.preventDefault();
                        setDraggingHandle('speed-out');
                      }}
                    />
                    <circle
                      cx={activeSpeedHandles.inX}
                      cy={activeSpeedHandles.y}
                      r={5.5}
                      className={`em-fcurve-speed-handle${
                        draggingHandle === 'speed-in' ? ' is-dragging' : ''
                      }`}
                      data-testid="graph-speed-handle-in"
                      onPointerDown={(event) => {
                        event.stopPropagation();
                        event.preventDefault();
                        setDraggingHandle('speed-in');
                      }}
                    />
                  </g>
                ) : null}
              </>
            ) : (
              <>
                {/* Value Graph: All Visible DaVinci Motion Preset Block Curves */}
                {visiblePresetBlocks.map((blk) => {
                  const def = getMotionPreset(blk.presetId);
                  const color = presetCategoryColor(def.category);
                  const isSel = activePresetBlock?.id === blk.id;
                  const steps = 48;
                  const span = Math.max(1, blk.endMs - blk.startMs);
                  const parts: string[] = [];
                  for (let i = 0; i <= steps; i++) {
                    const rawT = i / steps;
                    const ms = blk.startMs + rawT * span;
                    const eased = evaluatePresetBlockCurve(blk, rawT);
                    parts.push(
                      `${i === 0 ? 'M' : 'L'} ${timeToSvgX(ms).toFixed(1)} ${presetProgressToSvgY(
                        eased,
                      ).toFixed(1)}`,
                    );
                  }
                  const x0 = timeToSvgX(blk.startMs);
                  const y0 = presetProgressToSvgY(0);
                  const x1 = timeToSvgX(blk.endMs);
                  const y1 = presetProgressToSvgY(1);
                  return (
                    <g
                      key={blk.id}
                      className={`em-fcurve-group${isSel ? ' is-selected' : ''}`}
                      data-testid={`em-fcurve-preset-${blk.presetId}`}
                    >
                      {blk.startMs > 0 ? (
                        <line
                          x1={timeToSvgX(0)}
                          y1={y0}
                          x2={x0}
                          y2={y0}
                          stroke={color}
                          strokeWidth={1.1}
                          strokeOpacity={isSel ? 0.34 : 0.16}
                          strokeDasharray="3 3"
                        />
                      ) : null}
                      {blk.endMs < timelineMaxMs ? (
                        <line
                          x1={x1}
                          y1={y1}
                          x2={timeToSvgX(timelineMaxMs)}
                          y2={y1}
                          stroke={color}
                          strokeWidth={1.1}
                          strokeOpacity={isSel ? 0.34 : 0.16}
                          strokeDasharray="3 3"
                        />
                      ) : null}
                      <path
                        d={parts.join(' ')}
                        fill="none"
                        stroke={color}
                        strokeWidth={isSel ? 2.6 : 1.5}
                        strokeOpacity={blk.muted ? 0.35 : isSel ? 0.98 : 0.48}
                        strokeDasharray={blk.muted ? '5 4' : undefined}
                        strokeLinecap="round"
                        style={{ cursor: 'pointer' }}
                        onClick={() => selectPresetBlock(blk.id)}
                      />
                      <circle
                        cx={x0}
                        cy={y0}
                        r={isSel ? 4.4 : 3}
                        fill={color}
                        stroke="#0f111a"
                        strokeWidth={1.5}
                        style={{ cursor: 'pointer' }}
                        onClick={(e) => {
                          e.stopPropagation();
                          selectPresetBlock(blk.id);
                        }}
                      />
                      <circle
                        cx={x1}
                        cy={y1}
                        r={isSel ? 5 : 3.2}
                        fill={isSel ? '#ffffff' : color}
                        stroke={isSel ? color : '#0f111a'}
                        strokeWidth={isSel ? 2.2 : 1.5}
                        style={{ cursor: 'pointer' }}
                        onClick={(e) => {
                          e.stopPropagation();
                          selectPresetBlock(blk.id);
                        }}
                      />
                    </g>
                  );
                })}

                {/* Value Graph: All Visible Channel F-Curves */}
                {visibleTracks.map((tr) => {
                  const pts = sampleTrackCurve(tr, timelineMaxMs, 42);
                  if (pts.length === 0) return null;
                  const isSel = activePresetBlock === null && activeSelectedTrackSet.has(tr.id);
                  const color = channelAccentColor(tr.channel);
                  const d = pts
                    .map(
                      (pt, i) =>
                        `${i === 0 ? 'M' : 'L'} ${timeToSvgX(pt.timeMs).toFixed(1)} ${valueToSvgY(
                          tr.id,
                          pt.plotValue,
                        ).toFixed(1)}`,
                    )
                    .join(' ');
                  const total = tr.keyframes.length;
                  return (
                    <g
                      key={tr.id}
                      className={isSel ? 'em-fcurve-group is-selected' : 'em-fcurve-group'}
                    >
                      <path
                        d={d}
                        fill="none"
                        stroke={color}
                        strokeWidth={isSel ? 2.2 : 1.35}
                        strokeOpacity={isSel ? 0.96 : 0.42}
                        strokeLinecap="round"
                        style={{ cursor: 'pointer' }}
                        onClick={() => {
                          selectPresetBlock(null);
                          setSelectedTrackIds([tr.id]);
                          if (tr.keyframes[1] !== undefined) {
                            onSelectKey?.(tr.id, tr.keyframes[1].id);
                          }
                        }}
                      />
                      {tr.keyframes.map((kf, kfIdx) => {
                        const cx = timeToSvgX(kf.timeMs);
                        const val = keyframePlotValue(kf, tr.channel, kfIdx, total);
                        const cy = valueToSvgY(tr.id, val);
                        const isPrimary =
                          activeSegment?.track.id === tr.id && activeSegment.curr.id === kf.id;
                        return (
                          <circle
                            key={kf.id}
                            cx={cx}
                            cy={cy}
                            r={isPrimary ? 5 : isSel ? 3.8 : 2.8}
                            fill={isPrimary ? '#ffffff' : color}
                            stroke={isPrimary ? color : '#0f111a'}
                            strokeWidth={isPrimary ? 2.2 : 1.4}
                            style={{ cursor: 'pointer' }}
                            onClick={(e) => {
                              e.stopPropagation();
                              selectPresetBlock(null);
                              setSelectedTrackIds([tr.id]);
                              const targetKf =
                                kfIdx === 0 && tr.keyframes[1] !== undefined ? tr.keyframes[1] : kf;
                              onSelectKey?.(tr.id, targetKf.id);
                            }}
                          />
                        );
                      })}
                    </g>
                  );
                })}

                {/* Interactive Bezier Tangent Arms & Handles on the Active Segment */}
                {activeHandles !== null ? (
                  <g className="em-fcurve-handles">
                    <line
                      x1={activeHandles.p0x}
                      y1={activeHandles.p0y}
                      x2={activeHandles.p1x}
                      y2={activeHandles.p1y}
                      stroke={activeHandles.color}
                      strokeOpacity={0.75}
                      strokeWidth={1.35}
                    />
                    <line
                      x1={activeHandles.p3x}
                      y1={activeHandles.p3y}
                      x2={activeHandles.p2x}
                      y2={activeHandles.p2y}
                      stroke={activeHandles.color}
                      strokeOpacity={0.75}
                      strokeWidth={1.35}
                    />
                    <circle
                      cx={activeHandles.p1x}
                      cy={activeHandles.p1y}
                      r={6}
                      className={`ecomotion-graph-handle${
                        draggingHandle === 'p1' ? ' is-dragging' : ''
                      }`}
                      data-testid="graph-handle-p1"
                      onPointerDown={(event) => {
                        event.stopPropagation();
                        event.preventDefault();
                        setDraggingHandle('p1');
                      }}
                    />
                    <circle
                      cx={activeHandles.p2x}
                      cy={activeHandles.p2y}
                      r={6}
                      className={`ecomotion-graph-handle${
                        draggingHandle === 'p2' ? ' is-dragging' : ''
                      }`}
                      data-testid="graph-handle-p2"
                      onPointerDown={(event) => {
                        event.stopPropagation();
                        event.preventDefault();
                        setDraggingHandle('p2');
                      }}
                    />
                  </g>
                ) : null}
              </>
            )}

            {/* Live Playhead Vertical Line & Curve Intersections */}
            <g className="em-fcurve-playhead">
              <line
                ref={playheadLineRef}
                x1={playheadSvgX}
                y1={0}
                x2={playheadSvgX}
                y2={viewportSize.h}
                className="em-fcurve-playhead-line"
              />
              <rect
                ref={playheadCapRef}
                x={Math.max(2, Math.min(viewportSize.w - 34, playheadSvgX - 16))}
                y={3}
                width={32}
                height={17}
                rx={4}
                className="em-fcurve-playhead-cap"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  if (e.button === 0 && onPlayheadChange !== undefined) {
                    scrubbingRulerRef.current = true;
                  }
                }}
              />
              <text
                ref={playheadTextRef}
                x={Math.max(18, Math.min(viewportSize.w - 18, playheadSvgX))}
                y={14.5}
                textAnchor="middle"
                className="em-fcurve-playhead-text"
              >
                {Math.round(playheadMs)}
              </text>
              {graphMode === 'value'
                ? visiblePresetBlocks.map((blk) => {
                    if (activePresetBlock?.id !== blk.id) return null;
                    const span = Math.max(1, blk.endMs - blk.startMs);
                    const rawT = Math.max(0, Math.min(1, (playheadMs - blk.startMs) / span));
                    const u =
                      playheadMs <= blk.startMs
                        ? 0
                        : playheadMs >= blk.endMs
                          ? 1
                          : evaluatePresetBlockCurve(blk, rawT);
                    const dotKey = `pblk:${blk.id}`;
                    return (
                      <circle
                        key={`ph-pblk-${blk.id}`}
                        ref={(el) => {
                          if (el !== null) playheadDotsRef.current.set(dotKey, el);
                          else playheadDotsRef.current.delete(dotKey);
                        }}
                        data-testid="em-graph-playhead-dot"
                        cx={playheadSvgX}
                        cy={presetProgressToSvgY(u)}
                        r={4}
                        fill="#3b82f6"
                        stroke="#ffffff"
                        strokeWidth={1.4}
                        pointerEvents="none"
                      />
                    );
                  })
                : null}
              {visibleTracks.map((tr) => {
                if (activePresetBlock !== null || !activeSelectedTrackSet.has(tr.id)) return null;
                if (graphMode === 'speed') {
                  const spd = evaluateTrackSpeedAt(tr, playheadMs);
                  if (spd === null) return null;
                  const dotKey = `spd:${tr.id}`;
                  return (
                    <circle
                      key={`ph-spd-${tr.id}`}
                      ref={(el) => {
                        if (el !== null) playheadDotsRef.current.set(dotKey, el);
                        else playheadDotsRef.current.delete(dotKey);
                      }}
                      data-testid="em-graph-playhead-dot"
                      cx={playheadSvgX}
                      cy={speedToSvgY(spd)}
                      r={3.8}
                      fill="#3b82f6"
                      stroke="#ffffff"
                      strokeWidth={1.4}
                      pointerEvents="none"
                    />
                  );
                }
                const val = evaluateTrackPlotAt(tr, playheadMs);
                if (val === null) return null;
                const cy = valueToSvgY(tr.id, val);
                const dotKey = `val:${tr.id}`;
                return (
                  <circle
                    key={`ph-${tr.id}`}
                    ref={(el) => {
                      if (el !== null) playheadDotsRef.current.set(dotKey, el);
                      else playheadDotsRef.current.delete(dotKey);
                    }}
                    data-testid="em-graph-playhead-dot"
                    cx={playheadSvgX}
                    cy={cy}
                    r={3.8}
                    fill="#3b82f6"
                    stroke="#ffffff"
                    strokeWidth={1.4}
                    pointerEvents="none"
                  />
                );
              })}
            </g>

            {/* Unit hint */}
            {graphMode === 'speed' ? (
              <text x={PAD_L + 6} y={plotTop + 10} className="em-fcurve-unit-hint">
                u/s
              </text>
            ) : !effectiveNormalized &&
              activeSegment !== null &&
              isNumericChannel(activeSegment.track.channel) ? (
              <text x={PAD_L + 6} y={plotTop + 10} className="em-fcurve-unit-hint">
                {activeSegment.track.channel === 'opacity'
                  ? '%'
                  : activeSegment.track.channel === 'rotation'
                    ? 'deg'
                    : 'px'}
              </text>
            ) : null}
          </svg>
        </div>

        {/* Pane 3: Right Presets & Curve Properties Drawer */}
        {showInspector && (activePresetBlock !== null || activeKeyframe !== null) ? (
          <div className="em-fcurve-inspector">
            <div className="ecomotion-graph-mode-tabs" role="tablist" aria-label="Curve solver">
              <button
                type="button"
                role="tab"
                aria-selected={!isSpring}
                className={`ecomotion-seg-btn${!isSpring ? ' is-active' : ''}`}
                onClick={() =>
                  applyCurvePatch({
                    easing: 'ease-in-out',
                    bezier,
                    spring: null,
                  })
                }
              >
                Cubic-Bezier
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={isSpring}
                className={`ecomotion-seg-btn${isSpring ? ' is-active' : ''}`}
                onClick={() =>
                  applyCurvePatch({
                    easing: 'spring',
                    spring,
                    bezier: null,
                  })
                }
              >
                Spring Physics
              </button>
            </div>

            {!isSpring ? (
              <>
                <div className="ecomotion-graph-presets" role="group" aria-label="Bezier easing curves">
                  {MOTION_BEZIER_PRESETS.map((preset) => {
                    const isEasyEase = preset.id === 'ease-in-out';
                    const active =
                      (Math.abs(bezier[0] - preset.bezier[0]) < 0.01 &&
                        Math.abs(bezier[1] - preset.bezier[1]) < 0.01 &&
                        Math.abs(bezier[2] - preset.bezier[2]) < 0.01 &&
                        Math.abs(bezier[3] - preset.bezier[3]) < 0.01) ||
                      (isEasyEase &&
                        Math.abs(bezier[0] - 0.33) < 0.02 &&
                        Math.abs(bezier[1]) < 0.02 &&
                        Math.abs(bezier[2] - 0.67) < 0.02 &&
                        Math.abs(bezier[3] - 1) < 0.02);
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        data-testid={
                          isEasyEase
                            ? 'em-graph-easy-ease-btn'
                            : preset.id === 'ease-in'
                              ? 'em-graph-ease-in-btn'
                              : preset.id === 'ease-out'
                                ? 'em-graph-ease-out-btn'
                                : undefined
                        }
                        title={isEasyEase ? 'Easy Ease (F9)' : preset.label}
                        className={`ecomotion-preset-btn${active ? ' is-active' : ''}`}
                        onClick={() =>
                          applyCurvePatch({
                            easing:
                              preset.id === 'linear'
                                ? 'linear'
                                : preset.id === 'ease-out'
                                  ? 'ease-out'
                                  : preset.id === 'ease-in'
                                    ? 'ease-in'
                                    : 'ease-in-out',
                            bezier: isEasyEase ? [0.33, 0, 0.67, 1] : preset.bezier,
                            spring: null,
                          })
                        }
                      >
                        {isEasyEase ? 'Easy Ease' : preset.label}
                      </button>
                    );
                  })}
                </div>
                <div className="ecomotion-graph-readout" data-testid="graph-bezier-readout">
                  {graphMode === 'speed' && activeSpeedHandles !== null
                    ? `Influence Out ${activeSpeedHandles.outPct}% · In ${activeSpeedHandles.inPct}%`
                    : `cubic-bezier(${bezier[0].toFixed(2)}, ${bezier[1].toFixed(2)}, ${bezier[2].toFixed(2)}, ${bezier[3].toFixed(2)})`}
                </div>
              </>
            ) : (
              <>
                <div className="ecomotion-graph-presets" role="group" aria-label="Spring presets">
                  {MOTION_SPRING_PRESETS.map((preset) => {
                    const active =
                      Math.abs(spring.stiffness - preset.config.stiffness) < 1 &&
                      Math.abs(spring.damping - preset.config.damping) < 1 &&
                      Math.abs(spring.mass - preset.config.mass) < 0.05;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        className={`ecomotion-preset-btn${active ? ' is-active' : ''}`}
                        onClick={() =>
                          applyCurvePatch({
                            easing: 'spring',
                            spring: preset.config,
                            bezier: null,
                          })
                        }
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>

                <div className="ecomotion-spring-sliders">
                  <label className="ecomotion-slider-row">
                    <span className="ecomotion-slider-label">Stiffness</span>
                    <input
                      type="range"
                      aria-label="Spring stiffness"
                      min={40}
                      max={800}
                      step={5}
                      value={spring.stiffness}
                      onChange={(event) =>
                        applyCurvePatch({
                          easing: 'spring',
                          spring: { ...spring, stiffness: Number(event.target.value) },
                          bezier: null,
                        })
                      }
                    />
                    <span className="ecomotion-slider-val">{Math.round(spring.stiffness)}</span>
                  </label>

                  <label className="ecomotion-slider-row">
                    <span className="ecomotion-slider-label">Damping</span>
                    <input
                      type="range"
                      aria-label="Spring damping"
                      min={4}
                      max={80}
                      step={1}
                      value={spring.damping}
                      onChange={(event) =>
                        applyCurvePatch({
                          easing: 'spring',
                          spring: { ...spring, damping: Number(event.target.value) },
                          bezier: null,
                        })
                      }
                    />
                    <span className="ecomotion-slider-val">{Math.round(spring.damping)}</span>
                  </label>

                  <label className="ecomotion-slider-row">
                    <span className="ecomotion-slider-label">Mass</span>
                    <input
                      type="range"
                      aria-label="Spring mass"
                      min={0.2}
                      max={4}
                      step={0.1}
                      value={spring.mass}
                      onChange={(event) =>
                        applyCurvePatch({
                          easing: 'spring',
                          spring: { ...spring, mass: Number(event.target.value) },
                          bezier: null,
                        })
                      }
                    />
                    <span className="ecomotion-slider-val">{spring.mass.toFixed(1)}</span>
                  </label>
                </div>
              </>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  DocumentStore,
  MotionChannelTrack,
  MotionChannelValue,
  MotionPlaybackClock,
  MotionPresetBlock,
  MotionPropertyChannel,
  NodeId,
  NodeMap,
  NodePatch,
  PrototypeEasing,
  SceneNode,
  MotionSpringConfig,
} from '../engine';
import {
  clipDurationMs,
  extractChannelValue,
  getClipChannelTracks,
  getClipPresetBlocks,
  getMotionClip,
  getMotionClips,
  getMotionPreset,
  MOTION_CHANNEL_LABELS,
  MOTION_LAYER_COLOR_TAGS,
  resolveClipPlaybackRate,
  resolveEffectiveLayerBar,
  trimUnusedChannelTracks,
} from '../engine';
import { ScrubNumberField, type ActivePresetDrag } from './EcoMotionInspector';
import { ColorSwatchPicker, ScrubBatchContext, useScrubTransactions } from './fields';
import {
  EcoMotionGraphEditor,
  type GraphChannelOption,
  type GraphKeyframePatch,
  type GraphKeyframeTarget,
} from './EcoMotionGraphEditor';
import { EcoMotionInlineValue } from './EcoMotionInlineValue';
import { useModesI18n } from './i18n-modes';
import {
  CurveGraphIcon,
  DiamondKeyIcon,
  DopeSheetIcon,
  ExpandTimelineIcon,
  ExportMotionIcon,
  EyeVisibleIcon,
  LockSmallIcon,
  LoopIcon,
  MotionPathIcon,
  NextKeyIcon,
  OnionSkinIcon,
  PauseIcon,
  PresetGlyph,
  PrevKeyIcon,
  SkipStartIcon,
  SoloIcon,
  StepArrowIcon,
  StopwatchIcon,
} from './EcoMotionIcons';
import { ChevronIcon, PlayIcon, TrashIcon } from './icons';
import { useDocument } from './useDocument';

export type EcoMotionPlaybackSpeed = 0.25 | 0.5 | 1 | 2;
export type EcoMotionWorkspacePreset = 'animate' | 'focus' | 'preview';

export interface EcoMotionDockProps {
  readonly store: DocumentStore;
  readonly targetNodeId: NodeId | null;
  readonly activeClipId: string | undefined;
  readonly track: 'forward' | 'reverse';
  readonly playheadMs: number;
  readonly playbackClock?: MotionPlaybackClock | undefined;
  readonly isPlaying: boolean;
  readonly playAllClips?: boolean;
  readonly loopPreview: boolean;
  readonly playbackSpeed: EcoMotionPlaybackSpeed;
  readonly autoKey: boolean;
  readonly showMotionPaths: boolean;
  readonly showOnionSkin: boolean;
  readonly viewMode: 'dopesheet' | 'graph';
  readonly workspacePreset?: EcoMotionWorkspacePreset;
  readonly selection: readonly NodeId[];
  readonly evaluatedNodes?: NodeMap;
  readonly activePresetDrag?: ActivePresetDrag | null;
  readonly presetDropNotice?: string | null;
  readonly onCreateTargetTimeline: (nodeId: NodeId) => void;
  readonly onTrackChange: (track: 'forward' | 'reverse') => void;
  readonly onPlayheadChange: (ms: number) => void;
  readonly onTogglePlay: () => void;
  readonly onTogglePlayAll?: () => void;
  readonly onToggleLoopPreview: () => void;
  readonly onCycleSpeed: () => void;
  readonly onToggleAutoKey: () => void;
  readonly onToggleMotionPaths: () => void;
  readonly onToggleOnionSkin: () => void;
  readonly onViewModeChange: (mode: 'dopesheet' | 'graph') => void;
  readonly onToggleFocusPreset?: () => void;
  readonly onSelectNodes: (ids: readonly NodeId[]) => void;
  readonly onOpenExport: () => void;
}

const QUICK_CHANNELS: readonly MotionPropertyChannel[] = [
  'x',
  'y',
  'width',
  'height',
  'rotation',
  'opacity',
  'cornerRadius',
  'fill',
  'stroke',
  'strokeWidth',
  'shadow',
  'layerBlur',
  'backgroundBlur',
  'path',
  'textReveal',
  'letterSpacing',
];

const SHORT_CHANNEL_LABELS: Readonly<Record<MotionPropertyChannel, string>> = {
  x: 'X',
  y: 'Y',
  width: 'W',
  height: 'H',
  rotation: 'Rot',
  opacity: 'Opacity',
  cornerRadius: 'Radius',
  fill: 'Fill',
  stroke: 'Stroke',
  strokeWidth: 'Str. W',
  shadow: 'Shadow',
  layerBlur: 'L. Blur',
  backgroundBlur: 'BG Blur',
  path: 'Path',
  textReveal: 'Type %',
  letterSpacing: 'Track',
  trimStart: 'Trim S',
  trimEnd: 'Trim E',
  trimOffset: 'Trim O',
};

/** Default core After Effects properties revealed when expanding a static layer. */
const CORE_AE_CHANNELS: readonly MotionPropertyChannel[] = [
  'x',
  'y',
  'width',
  'height',
  'rotation',
  'opacity',
];

type AePropertyFilter = 'all' | 'position' | 'scale' | 'rotation' | 'opacity';

const AE_FILTER_CHANNELS: Readonly<Record<Exclude<AePropertyFilter, 'all'>, readonly MotionPropertyChannel[]>> = {
  position: ['x', 'y'],
  scale: ['width', 'height'],
  rotation: ['rotation'],
  opacity: ['opacity'],
};

interface CopiedKeyframeEntry {
  readonly nodeId: NodeId;
  readonly channel: MotionPropertyChannel;
  readonly offsetMs: number;
  readonly value: MotionChannelValue;
  readonly easing: PrototypeEasing;
  readonly bezier?: readonly [number, number, number, number] | undefined;
  readonly spring?: MotionSpringConfig | undefined;
}

function formatCompactTimecode(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  if (safe < 10000) return `${safe}`;
  const secs = (safe / 1000).toFixed(2);
  return `${secs}s`;
}

interface SelectedKfRef {
  readonly trackId: string;
  readonly keyframeId: string;
}

function kfKey(trackId: string, keyframeId: string): string {
  return `${trackId}::${keyframeId}`;
}

function computeRulerMaxMs(durationMs: number): number {
  const base = Math.max(100, durationMs);
  if (base <= 300) return Math.ceil((base * 1.15) / 50) * 50;
  if (base <= 1000) return Math.ceil((base * 1.1) / 100) * 100;
  return Math.ceil((base * 1.1) / 200) * 200;
}

/**
 * Pure ruler click snapping:
 * - Soft magnetic snap within ±8ms of major ruler ticks (0 / 100 / 200 / 300ms...) and clip end
 * - Preserves 10ms (or 50ms with Shift) precision everywhere else
 */
export function snapRulerClickMs(
  rawMs: number,
  durationMs: number,
  rulerMaxMs: number,
  shiftKey: boolean,
): number {
  const clamped = Math.max(0, Math.min(durationMs, rawMs));
  if (!shiftKey) {
    if (Math.abs(clamped - durationMs) <= 8) return durationMs;
    const majorStep = rulerMaxMs <= 600 ? 100 : rulerMaxMs <= 1500 ? 200 : 500;
    const nearestMajor = Math.round(clamped / majorStep) * majorStep;
    if (nearestMajor <= durationMs && Math.abs(clamped - nearestMajor) <= 8) {
      return nearestMajor;
    }
  }
  const step = shiftKey ? 50 : 10;
  return Math.max(0, Math.min(durationMs, Math.round(clamped / step) * step));
}

/**
 * Packs a layer's DaVinci Preset Clip cards into the minimal number of non-overlapping
 * horizontal lanes so sequential presets sit neatly on one clean track while overlapping
 * presets stack cleanly without covering one another.
 */
function packPresetBlockLanes(
  blocks: readonly MotionPresetBlock[],
): readonly (readonly MotionPresetBlock[])[] {
  if (blocks.length === 0) return [];
  const sorted = [...blocks].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const lanes: MotionPresetBlock[][] = [];
  for (const blk of sorted) {
    let placed = false;
    for (const lane of lanes) {
      const last = lane[lane.length - 1]!;
      if (last.endMs <= blk.startMs) {
        lane.push(blk);
        placed = true;
        break;
      }
    }
    if (!placed) {
      lanes.push([blk]);
    }
  }
  return lanes;
}

/**
 * World-class EcoMotion Timeline & Graph Editor dock:
 * - Resizable dock height via top splitter handle
 * - Scrub anywhere on ruler OR click empty lanes
 * - Multi-select keyframes via Shift/Cmd-click, Layer summary diamonds, or marquee box drag
 * - Group-drag and group-delete selected keyframes in 1 atomic Undo step
 * - Smart surgical Keyframe button (keys focused single channel or opens quick channel picker)
 */
export function EcoMotionDock({
  store,
  targetNodeId,
  activeClipId,
  track,
  playheadMs,
  playbackClock,
  isPlaying,
  playAllClips = false,
  loopPreview,
  playbackSpeed,
  autoKey,
  showMotionPaths,
  showOnionSkin,
  viewMode,
  workspacePreset = 'animate',
  selection,
  evaluatedNodes,
  activePresetDrag = null,
  presetDropNotice = null,
  onCreateTargetTimeline,
  onTrackChange,
  onPlayheadChange,
  onTogglePlay,
  onTogglePlayAll,
  onToggleLoopPreview,
  onCycleSpeed,
  onToggleAutoKey,
  onToggleMotionPaths,
  onToggleOnionSkin,
  onViewModeChange,
  onToggleFocusPreset,
  onSelectNodes,
  onOpenExport,
}: EcoMotionDockProps) {
  const { m } = useModesI18n();
  const doc = useDocument(store);
  const [dockHeight, setDockHeight] = useState(258);
  const [timelineZoom, setTimelineZoom] = useState(1);
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [animatedOnly, setAnimatedOnly] = useState(false);
  const [layerSearch, setLayerSearch] = useState('');
  const [aePropFilter, setAePropFilter] = useState<AePropertyFilter>('all');
  const [selectedKfs, setSelectedKfs] = useState<readonly SelectedKfRef[]>([]);
  const [selectedPresetBlockId, setSelectedPresetBlockId] = useState<string | null>(null);
  const [focusedTrackId, setFocusedTrackId] = useState<string | null>(null);
  const [expandedNodes, setExpandedNodes] = useState<Readonly<Record<NodeId, boolean>>>({});
  const [collapsedNodes, setCollapsedNodes] = useState<Readonly<Record<NodeId, boolean>>>({});
  const [showAllPropsNodes, setShowAllPropsNodes] = useState<Readonly<Record<NodeId, boolean>>>({});
  const [treeWidth, setTreeWidth] = useState<number>(304);
  const [keyframeMenuOpen, setKeyframeMenuOpen] = useState(false);
  const [seedNotice, setSeedNotice] = useState<string | null>(null);
  const seedNoticeTimerRef = useRef<number | null>(null);
  const copiedKfsRef = useRef<readonly CopiedKeyframeEntry[]>([]);
  const [scrollViewRatio, setScrollViewRatio] = useState<{ readonly left: number; readonly width: number }>({
    left: 0,
    width: 1,
  });
  const [dragBadge, setDragBadge] = useState<{ readonly ms: number; readonly pct: number } | null>(
    null,
  );
  const [marqueeBox, setMarqueeBox] = useState<{
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (seedNoticeTimerRef.current !== null) {
        window.clearTimeout(seedNoticeTimerRef.current);
      }
    };
  }, []);

  // Sync dock height calmly when user switches workspace presets (Animate vs Focus)
  useEffect(() => {
    if (workspacePreset === 'focus') {
      setDockHeight((prev) => Math.max(prev, 396));
    } else if (workspacePreset === 'animate') {
      setDockHeight((prev) => (prev > 310 ? 232 : prev));
    }
  }, [workspacePreset]);

  const isMinimized = workspacePreset === 'preview';
  const isFocus = workspacePreset === 'focus';
  const zoomPct = Math.round(timelineZoom * 100);
  const stepTimelineZoom = useCallback((dir: -1 | 1) => {
    setTimelineZoom((z) => {
      const steps = [0.75, 1, 1.5, 2, 3];
      const idx = steps.reduce(
        (best, val, i) => (Math.abs(val - z) < Math.abs(steps[best]! - z) ? i : best),
        1,
      );
      return steps[Math.max(0, Math.min(steps.length - 1, idx + dir))] ?? 1;
    });
  }, []);

  const dockRootRef = useRef<HTMLElement | null>(null);
  const timecodeStrongRef = useRef<HTMLElement | null>(null);
  const playheadCapRef = useRef<HTMLSpanElement | null>(null);
  const laneTrackRef = useRef<HTMLDivElement | null>(null);
  const tracksScrollRef = useRef<HTMLDivElement | null>(null);
  const keyframeMenuRef = useRef<HTMLDivElement | null>(null);
  const scrubbingRef = useRef(false);
  const resizingDockRef = useRef<{ readonly startY: number; readonly startH: number } | null>(null);
  const resizingTreeRef = useRef<{ readonly startX: number; readonly startW: number } | null>(null);
  const draggingWorkEndRef = useRef<{
    readonly startX: number;
    readonly frozenRulerMaxMs: number;
    readonly origDurationMs: number;
    readonly origWorkStartMs: number;
    moved: boolean;
  } | null>(null);
  const [frozenRulerMaxMs, setFrozenRulerMaxMs] = useState<number | null>(null);
  const [rulerWidthPx, setRulerWidthPx] = useState<number>(640);
  const draggingKfsRef = useRef<{
    readonly startX: number;
    readonly startMs: number;
    readonly anchorBaseMs: number;
    readonly baseTimes: Readonly<Record<string, number>>;
    readonly collapseToSingle?: SelectedKfRef;
    moved: boolean;
  } | null>(null);
  const draggingSpanRef = useRef<{
    readonly trackId: string;
    readonly startMs: number;
    readonly baseTimes: Readonly<Record<string, number>>;
  } | null>(null);
  const draggingWorkStartRef = useRef<{
    readonly startX: number;
    readonly frozenRulerMaxMs: number;
    readonly origEndMs: number;
    moved: boolean;
  } | null>(null);
  const draggingLayerBarRef = useRef<{
    readonly mode: 'move' | 'trim-in' | 'trim-out';
    readonly nodeId: NodeId;
    readonly startX: number;
    readonly origInMs: number;
    readonly origOutMs: number;
    readonly frozenRulerMaxMs: number;
    readonly keyframeTimes: Readonly<Record<string, number>>;
    readonly presetRanges: Readonly<Record<string, { readonly startMs: number; readonly endMs: number }>>;
    moved: boolean;
    txOpen: boolean;
  } | null>(null);
  const draggingNavRef = useRef<{
    readonly mode: 'pan' | 'left' | 'right';
    readonly startX: number;
    readonly barWidth: number;
    readonly startZoom: number;
    readonly startScrollLeft: number;
    readonly maxScroll: number;
  } | null>(null);
  const navTrackRef = useRef<HTMLDivElement | null>(null);
  const dopesheetScrollRef = useRef<HTMLDivElement | null>(null);
  const draggingPresetBlockRef = useRef<{
    readonly mode: 'move' | 'trim-left' | 'trim-right';
    readonly blockId: string;
    readonly startX: number;
    readonly origStartMs: number;
    readonly origEndMs: number;
    readonly frozenRulerMaxMs: number;
    moved: boolean;
    txOpen: boolean;
  } | null>(null);
  const marqueeRef = useRef<{
    readonly startClientX: number;
    readonly startClientY: number;
    readonly additive: boolean;
    readonly baseSelection: readonly SelectedKfRef[];
    moved: boolean;
  } | null>(null);

  const targetNode = targetNodeId !== null ? doc.nodes[targetNodeId] : undefined;
  const timeline = targetNode?.motion;
  const clipCount = useMemo(
    () => (timeline !== undefined ? getMotionClips(timeline).length : 0),
    [timeline],
  );
  const activeClip = useMemo(
    () => (timeline !== undefined ? getMotionClip(timeline, activeClipId) : undefined),
    [timeline, activeClipId],
  );
  const channelTracks: readonly MotionChannelTrack[] = useMemo(
    () =>
      activeClip !== undefined
        ? (getClipChannelTracks(activeClip, track) ?? []).filter(
            (tr) => doc.nodes[tr.nodeId] !== undefined,
          )
        : [],
    [activeClip, track, doc.nodes],
  );
  const presetBlocks: readonly MotionPresetBlock[] = useMemo(
    () =>
      activeClip !== undefined
        ? (getClipPresetBlocks(activeClip, track) ?? []).filter(
            (blk) => doc.nodes[blk.nodeId] !== undefined,
          )
        : [],
    [activeClip, track, doc.nodes],
  );
  const validSelectedPresetBlock = useMemo(
    () =>
      selectedPresetBlockId !== null
        ? (presetBlocks.find((blk) => blk.id === selectedPresetBlockId) ?? null)
        : null,
    [selectedPresetBlockId, presetBlocks],
  );

  // Sync timeline clip/keyframe footer selection when canvas layer selection switches
  // to another layer so the footer never displays a stale layer name.
  const selectionKey = selection.join(',');
  const prevSelectionKeyRef = useRef<string>(selectionKey);
  useEffect(() => {
    if (prevSelectionKeyRef.current === selectionKey) return;
    prevSelectionKeyRef.current = selectionKey;
    const selSet = new Set(selection);
    if (validSelectedPresetBlock !== null && !selSet.has(validSelectedPresetBlock.nodeId)) {
      setSelectedPresetBlockId(null);
    }
    if (selectedKfs.length > 0 && selection.length > 0) {
      const anySelectedBelongs = selectedKfs.some((ref) => {
        const tr = channelTracks.find((t) => t.id === ref.trackId);
        return tr !== undefined && selSet.has(tr.nodeId);
      });
      if (!anySelectedBelongs) {
        setSelectedKfs([]);
      }
    }
  }, [selectionKey, selection, validSelectedPresetBlock, selectedKfs, channelTracks]);
  const durationMs = useMemo(
    () => (activeClip !== undefined ? clipDurationMs(activeClip, track) : 300),
    [activeClip, track],
  );
  const computedRulerMaxMs = useMemo(
    () => computeRulerMaxMs(Math.max(durationMs, playheadMs)),
    [durationMs, playheadMs],
  );
  const rulerMaxMs = frozenRulerMaxMs ?? computedRulerMaxMs;
  const unusedTrackCount = useMemo(
    () => channelTracks.length - trimUnusedChannelTracks(channelTracks).length,
    [channelTracks],
  );

  // Close Keyframe popover on outside click or Escape
  useEffect(() => {
    if (!keyframeMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (keyframeMenuRef.current !== null && !keyframeMenuRef.current.contains(target)) {
        setKeyframeMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setKeyframeMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [keyframeMenuOpen]);

  // Unified After Effects Stage Layer Tree: includes ALL composition layers (with depth)
  // alongside their animated channel tracks, DaVinci preset blocks, and Layer In/Out Bars.
  const groupedTracks = useMemo(() => {
    const order: NodeId[] = [];
    const depthMap = new Map<NodeId, number>();
    const trackMap = new Map<NodeId, MotionChannelTrack[]>();
    const presetMap = new Map<NodeId, MotionPresetBlock[]>();
    const ensure = (nodeId: NodeId, depth = 0) => {
      if (doc.nodes[nodeId] === undefined) return false;
      if (!trackMap.has(nodeId)) {
        trackMap.set(nodeId, []);
        presetMap.set(nodeId, []);
        depthMap.set(nodeId, depth);
        order.push(nodeId);
      }
      return true;
    };

    // 1. Seed ALL stage layers under targetNodeId in top-down visual order
    if (targetNodeId !== null && doc.nodes[targetNodeId] !== undefined) {
      const root = doc.nodes[targetNodeId]!;
      const includeSelf = !(root.type === 'frame' && root.isArtboard);
      const walk = (id: NodeId, depth: number) => {
        const n = doc.nodes[id];
        if (n === undefined) return;
        ensure(id, depth);
        for (const childId of n.children) {
          walk(childId, depth + 1);
        }
      };
      if (includeSelf) {
        walk(targetNodeId, 0);
      } else {
        for (const childId of root.children) {
          walk(childId, 0);
        }
      }
    }

    // 2. Attach all preset blocks & channel tracks (also ensuring any animated root/node is included)
    for (const blk of presetBlocks) {
      if (!ensure(blk.nodeId, 0)) continue;
      presetMap.get(blk.nodeId)!.push(blk);
    }
    for (const tr of channelTracks) {
      if (!ensure(tr.nodeId, 0)) continue;
      trackMap.get(tr.nodeId)!.push(tr);
    }

    return order.map((nodeId) => {
      const node = doc.nodes[nodeId] as SceneNode;
      const tracks = trackMap.get(nodeId)!;
      const blocks = presetMap.get(nodeId)!;
      const hasAnimation = tracks.length > 0 || blocks.length > 0;
      const bar =
        activeClip !== undefined
          ? resolveEffectiveLayerBar(activeClip, nodeId, node.type, durationMs)
          : {
              inMs: 0,
              outMs: durationMs,
              colorTag: 'violet' as const,
              hidden: false,
              solo: false,
              locked: false,
              hasExplicitBar: false,
            };
      return {
        nodeId,
        node,
        depth: depthMap.get(nodeId) ?? 0,
        tracks,
        presetBlocks: blocks,
        hasAnimation,
        bar,
      };
    });
  }, [channelTracks, presetBlocks, doc.nodes, targetNodeId, activeClip, durationMs]);

  const animatedLayerCount = useMemo(
    () => groupedTracks.filter((g) => g.hasAnimation).length,
    [groupedTracks],
  );

  // Unified filter: Selected Only (Blender/AE isolation) + Animated Only + live Search
  const filteredGroups = useMemo(() => {
    const query = layerSearch.trim().toLowerCase();
    const selSet = new Set(selection);
    return groupedTracks.filter((g) => {
      if (selectedOnly) {
        if (selection.length === 0 || !selSet.has(g.nodeId)) return false;
      }
      if (animatedOnly && !g.hasAnimation && !g.bar.hasExplicitBar) {
        return false;
      }
      if (query.length > 0 && !g.node.name.toLowerCase().includes(query)) {
        return false;
      }
      return true;
    });
  }, [groupedTracks, selectedOnly, animatedOnly, layerSearch, selection]);

  // Build curve selector options for Graph Editor
  const graphChannelOptions = useMemo<readonly GraphChannelOption[]>(() => {
    const out: GraphChannelOption[] = [];
    for (const tr of channelTracks) {
      const layerName = doc.nodes[tr.nodeId]?.name ?? 'Layer';
      for (let i = 1; i < tr.keyframes.length; i++) {
        const kf = tr.keyframes[i]!;
        out.push({
          trackId: tr.id,
          keyframeId: kf.id,
          label: `${layerName} · ${MOTION_CHANNEL_LABELS[tr.channel]}`,
          timeMs: kf.timeMs,
          isSpring: kf.easing === 'spring' || kf.spring !== undefined,
        });
      }
    }
    return out;
  }, [channelTracks, doc.nodes]);

  // All distinct keyframe & preset clip boundary timestamps for Prev / Next stepping
  const allKeyframeTimes = useMemo(() => {
    const times = new Set<number>([0]);
    for (const tr of channelTracks) {
      for (const kf of tr.keyframes) {
        times.add(Math.round(kf.timeMs));
      }
    }
    for (const blk of presetBlocks) {
      times.add(Math.round(blk.startMs));
      times.add(Math.round(blk.endMs));
    }
    return [...times].sort((a, b) => a - b);
  }, [channelTracks, presetBlocks]);

  // Live-pruned multi-selection of keyframes (automatically drops IDs removed by Undo/Delete)
  const validSelectedKfs = useMemo(() => {
    if (selectedKfs.length === 0) return selectedKfs;
    const trackMap = new Map<string, Set<string>>();
    for (const tr of channelTracks) {
      trackMap.set(tr.id, new Set(tr.keyframes.map((k) => k.id)));
    }
    return selectedKfs.filter((item) => trackMap.get(item.trackId)?.has(item.keyframeId) === true);
  }, [selectedKfs, channelTracks]);

  const selectedKfSet = useMemo(
    () => new Set(validSelectedKfs.map((k) => kfKey(k.trackId, k.keyframeId))),
    [validSelectedKfs],
  );

  const primarySelectedKf =
    validSelectedKfs.length > 0 ? validSelectedKfs[validSelectedKfs.length - 1]! : null;

  const selectedTrackAndKf = useMemo(() => {
    if (primarySelectedKf !== null) {
      const tr = channelTracks.find((t) => t.id === primarySelectedKf.trackId);
      const idx = tr?.keyframes.findIndex((k) => k.id === primarySelectedKf.keyframeId) ?? -1;
      if (tr !== undefined && idx >= 0) {
        const kf = tr.keyframes[idx]!;
        const prev = idx > 0 ? tr.keyframes[idx - 1] : undefined;
        const startMs = prev?.timeMs ?? 0;
        const segDur = prev !== undefined ? Math.max(50, kf.timeMs - prev.timeMs) : 300;
        return { track: tr, keyframe: kf, segmentStartMs: startMs, segmentDurationMs: segDur };
      }
    }
    // Auto-focus first editable transition keyframe so Graph Editor is immediately ready
    for (const tr of channelTracks) {
      if (tr.keyframes.length >= 2) {
        const kf = tr.keyframes[1]!;
        const prev = tr.keyframes[0]!;
        return {
          track: tr,
          keyframe: kf,
          segmentStartMs: prev.timeMs,
          segmentDurationMs: Math.max(50, kf.timeMs - prev.timeMs),
        };
      }
    }
    return null;
  }, [channelTracks, primarySelectedKf]);

  const handleDeleteSelectedKeyframes = useCallback(() => {
    if (targetNodeId === null || activeClip === undefined || validSelectedKfs.length === 0) return;
    store.removeMotionChannelKeyframes(targetNodeId, validSelectedKfs, activeClip.id, track);
    setSelectedKfs([]);
  }, [targetNodeId, activeClip, validSelectedKfs, store, track]);

  const handleApplyEasyEase = useCallback(
    (mode: 'easy-ease' | 'ease-in' | 'ease-out' = 'easy-ease') => {
      if (targetNodeId === null || activeClip === undefined) return;
      const targets =
        validSelectedKfs.length > 0
          ? validSelectedKfs
          : selectedTrackAndKf !== null
            ? [{ trackId: selectedTrackAndKf.track.id, keyframeId: selectedTrackAndKf.keyframe.id }]
            : [];
      if (targets.length === 0) return;
      store.applyEasyEaseToMotionKeyframes(targetNodeId, targets, mode, activeClip.id, track);
    },
    [targetNodeId, activeClip, validSelectedKfs, selectedTrackAndKf, store, track],
  );

  // Delete / Backspace removes selected Preset Clip or selected keyframes in 1 atomic Undo step
  useEffect(() => {
    if (
      (validSelectedKfs.length === 0 && validSelectedPresetBlock === null) ||
      targetNodeId === null ||
      activeClip === undefined
    ) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Delete' && event.key !== 'Backspace') return;
      const active = document.activeElement;
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement ||
        (active instanceof HTMLElement && active.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (validSelectedPresetBlock !== null) {
        store.removeMotionPresetBlock(
          targetNodeId,
          validSelectedPresetBlock.id,
          activeClip.id,
          track,
        );
        setSelectedPresetBlockId(null);
      } else {
        handleDeleteSelectedKeyframes();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    validSelectedKfs.length,
    validSelectedPresetBlock,
    targetNodeId,
    activeClip,
    store,
    track,
    handleDeleteSelectedKeyframes,
  ]);

  // After Effects Keyboard Shortcuts (U, P, S, R, T, B, N, J, K, F9, Ctrl+C/V for keyframes)
  useEffect(() => {
    if (isMinimized || targetNodeId === null || activeClip === undefined) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const active = document.activeElement;
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement ||
        (active instanceof HTMLElement && active.isContentEditable)
      ) {
        return;
      }
      const key = event.key;
      const lower = key.toLowerCase();
      const mod = event.metaKey || event.ctrlKey;

      // F9 / Shift+F9 / Ctrl+Shift+F9: Easy Ease
      if (key === 'F9') {
        if (validSelectedKfs.length > 0 || selectedTrackAndKf !== null) {
          event.preventDefault();
          const mode =
            mod && event.shiftKey ? 'ease-out' : event.shiftKey ? 'ease-in' : 'easy-ease';
          handleApplyEasyEase(mode);
        }
        return;
      }

      // Ctrl/Cmd+C & Ctrl/Cmd+V for selected keyframes
      if (mod && !event.altKey && lower === 'c' && validSelectedKfs.length > 0) {
        const entries: CopiedKeyframeEntry[] = [];
        let minTime = Infinity;
        for (const ref of validSelectedKfs) {
          const tr = channelTracks.find((t) => t.id === ref.trackId);
          const kf = tr?.keyframes.find((k) => k.id === ref.keyframeId);
          if (tr !== undefined && kf !== undefined) {
            if (kf.timeMs < minTime) minTime = kf.timeMs;
          }
        }
        if (Number.isFinite(minTime)) {
          for (const ref of validSelectedKfs) {
            const tr = channelTracks.find((t) => t.id === ref.trackId);
            const kf = tr?.keyframes.find((k) => k.id === ref.keyframeId);
            if (tr !== undefined && kf !== undefined) {
              entries.push({
                nodeId: tr.nodeId,
                channel: tr.channel,
                offsetMs: kf.timeMs - minTime,
                value: kf.value,
                easing: kf.easing,
                ...(kf.bezier !== undefined ? { bezier: kf.bezier } : {}),
                ...(kf.spring !== undefined ? { spring: kf.spring } : {}),
              });
            }
          }
          if (entries.length > 0) {
            copiedKfsRef.current = entries;
            event.preventDefault();
          }
        }
        return;
      }

      if (mod && !event.altKey && lower === 'v' && copiedKfsRef.current.length > 0) {
        event.preventDefault();
        store.pasteMotionChannelKeyframes(
          targetNodeId,
          copiedKfsRef.current,
          playheadMs,
          activeClip.id,
          track,
        );
        return;
      }

      if (mod || event.altKey) return;

      // J / K: Previous / Next keyframe
      if (lower === 'j') {
        event.preventDefault();
        const prev = [...allKeyframeTimes].reverse().find((t) => t < playheadMs - 2);
        onPlayheadChange(prev ?? 0);
        return;
      }
      if (lower === 'k') {
        event.preventDefault();
        const next = allKeyframeTimes.find((t) => t > playheadMs + 2);
        onPlayheadChange(next ?? durationMs);
        return;
      }

      // B / N: Set Work Area Start / End to Playhead
      if (lower === 'b') {
        event.preventDefault();
        const curEnd = activeClip.workArea?.endMs ?? durationMs;
        const nextStart = Math.max(0, Math.min(curEnd - 20, Math.round(playheadMs)));
        store.setMotionClipWorkArea(targetNodeId, { startMs: nextStart, endMs: curEnd }, activeClip.id);
        return;
      }
      if (lower === 'n') {
        event.preventDefault();
        const curStart = activeClip.workArea?.startMs ?? 0;
        const nextEnd = Math.max(curStart + 20, Math.min(durationMs, Math.round(playheadMs)));
        store.setMotionClipWorkArea(targetNodeId, { startMs: curStart, endMs: nextEnd }, activeClip.id);
        return;
      }

      // U: Toggle Animated Only + expand animated layers
      if (lower === 'u') {
        event.preventDefault();
        setAePropFilter('all');
        setAnimatedOnly((prev) => !prev);
        setCollapsedNodes({});
        return;
      }

      // P / S / R / T: AE property reveal for selected layers
      const propMap: Readonly<Record<string, Exclude<AePropertyFilter, 'all'>>> = {
        p: 'position',
        s: 'scale',
        r: 'rotation',
        t: 'opacity',
      };
      const mapped = propMap[lower];
      if (mapped !== undefined && selection.length > 0) {
        event.preventDefault();
        setAePropFilter((prev) => (prev === mapped ? 'all' : mapped));
        setExpandedNodes((prev) => {
          const next = { ...prev };
          for (const id of selection) next[id] = true;
          return next;
        });
        setCollapsedNodes((prev) => {
          const next = { ...prev };
          for (const id of selection) next[id] = false;
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isMinimized,
    targetNodeId,
    activeClip,
    validSelectedKfs,
    selectedTrackAndKf,
    handleApplyEasyEase,
    channelTracks,
    store,
    playheadMs,
    track,
    allKeyframeTimes,
    onPlayheadChange,
    durationMs,
    selection,
  ]);

  const clientXToMs = useCallback(
    (clientX: number, snapStep = 10): number => {
      const el = laneTrackRef.current;
      if (el === null) return 0;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 1) return 0;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return Math.round((ratio * rulerMaxMs) / snapStep) * snapStep;
    },
    [rulerMaxMs],
  );

  // Sync Zoom/Pan navigator ratio when zoom or scroll changes
  useEffect(() => {
    const el = dopesheetScrollRef.current;
    if (el === null) return;
    const sync = () => {
      const sw = Math.max(1, el.scrollWidth);
      const cw = Math.max(1, el.clientWidth);
      if (sw <= cw + 2) {
        setScrollViewRatio({ left: 0, width: 1 });
      } else {
        setScrollViewRatio({
          left: Math.max(0, Math.min(1, el.scrollLeft / sw)),
          width: Math.max(0.12, Math.min(1, cw / sw)),
        });
      }
    };
    sync();
    el.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('resize', sync);
    return () => {
      el.removeEventListener('scroll', sync);
      window.removeEventListener('resize', sync);
    };
  }, [timelineZoom, viewMode, isMinimized]);

  // Unified window pointermove/up for: dock resize, playhead scrub, work-area start/end handles,
  // Layer In/Out Bar move/trim, multi-keyframe drag (with Alt time-stretch), span drag,
  // preset clip drag, bottom navigator pan, and marquee box selection
  useEffect(() => {
    const handleMove = (event: PointerEvent) => {
      if (resizingDockRef.current !== null) {
        const deltaY = resizingDockRef.current.startY - event.clientY;
        const nextH = Math.max(176, Math.min(540, resizingDockRef.current.startH + deltaY));
        setDockHeight(Math.round(nextH));
        return;
      }
      if (resizingTreeRef.current !== null) {
        const deltaX = event.clientX - resizingTreeRef.current.startX;
        const nextW = Math.max(220, Math.min(440, resizingTreeRef.current.startW + deltaX));
        setTreeWidth(Math.round(nextW));
        return;
      }
      if (scrubbingRef.current) {
        const rawMs = clientXToMs(event.clientX, event.shiftKey ? 50 : 10);
        const clamped = Math.max(0, Math.min(durationMs, rawMs));
        onPlayheadChange(Math.abs(clamped - durationMs) <= 8 ? durationMs : clamped);
        return;
      }
      if (
        draggingWorkStartRef.current !== null &&
        targetNodeId !== null &&
        activeClip !== undefined
      ) {
        const drag = draggingWorkStartRef.current;
        if (!drag.moved && Math.abs(event.clientX - drag.startX) < 3) return;
        drag.moved = true;
        const laneEl = laneTrackRef.current;
        if (laneEl === null) return;
        const rect = laneEl.getBoundingClientRect();
        if (rect.width <= 1) return;
        const snapStep = event.shiftKey ? 50 : 10;
        const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
        const rawStart = Math.round((ratio * drag.frozenRulerMaxMs) / snapStep) * snapStep;
        const nextStart = Math.max(0, Math.min(drag.origEndMs - 20, rawStart));
        store.setMotionClipWorkArea(
          targetNodeId,
          { startMs: nextStart, endMs: drag.origEndMs },
          activeClip.id,
        );
        setDragBadge({
          ms: nextStart,
          pct: Math.max(0, Math.min(100, (nextStart / drag.frozenRulerMaxMs) * 100)),
        });
        return;
      }
      if (
        draggingWorkEndRef.current !== null &&
        targetNodeId !== null &&
        activeClip !== undefined
      ) {
        const drag = draggingWorkEndRef.current;
        if (!drag.moved && Math.abs(event.clientX - drag.startX) < 4) {
          return;
        }
        drag.moved = true;
        const dragScaleMax = drag.frozenRulerMaxMs;
        const snapStep = event.shiftKey ? 50 : 10;
        const laneEl = laneTrackRef.current;
        const rawEnd = (() => {
          if (laneEl === null) return drag.origDurationMs;
          const rect = laneEl.getBoundingClientRect();
          if (rect.width <= 1) return drag.origDurationMs;
          const ratio = Math.max(0, Math.min(1.5, (event.clientX - rect.left) / rect.width));
          return Math.round((ratio * dragScaleMax) / snapStep) * snapStep;
        })();
        const nextEnd = Math.max(drag.origWorkStartMs + 20, Math.min(10000, rawEnd));
        if (nextEnd <= drag.origDurationMs) {
          // Non-destructive Work Area End trim inside existing clip duration
          store.setMotionClipWorkArea(
            targetNodeId,
            drag.origWorkStartMs <= 0 && nextEnd >= drag.origDurationMs
              ? null
              : { startMs: drag.origWorkStartMs, endMs: nextEnd },
            activeClip.id,
          );
        } else {
          // Dragged past original clip duration -> extend clip duration cleanly
          store.updateMotionSettings(
            targetNodeId,
            { durationMs: nextEnd, scaleKeyframes: false },
            activeClip.id,
          );
          store.setMotionClipWorkArea(
            targetNodeId,
            drag.origWorkStartMs <= 0
              ? null
              : { startMs: drag.origWorkStartMs, endMs: nextEnd },
            activeClip.id,
          );
        }
        setDragBadge({
          ms: nextEnd,
          pct: Math.max(0, Math.min(100, (nextEnd / dragScaleMax) * 100)),
        });
        return;
      }
      if (
        draggingLayerBarRef.current !== null &&
        targetNodeId !== null &&
        activeClip !== undefined
      ) {
        const drag = draggingLayerBarRef.current;
        if (!drag.moved && Math.abs(event.clientX - drag.startX) < 3) return;
        if (!drag.txOpen) {
          store.beginTransaction(
            drag.mode === 'move' ? 'Slide Layer in Time' : 'Trim Layer Timing Bar',
          );
          drag.txOpen = true;
        }
        drag.moved = true;
        const laneEl = laneTrackRef.current;
        if (laneEl === null) return;
        const rect = laneEl.getBoundingClientRect();
        if (rect.width <= 1) return;
        const snapStep = event.altKey ? 1 : event.shiftKey ? 50 : 10;
        const rawDeltaMs = ((event.clientX - drag.startX) / rect.width) * drag.frozenRulerMaxMs;
        const snappedDelta = Math.round(rawDeltaMs / snapStep) * snapStep;
        if (drag.mode === 'move') {
          store.shiftMotionLayerInTime(targetNodeId, drag.nodeId, snappedDelta, activeClip.id, track, {
            inMs: drag.origInMs,
            outMs: drag.origOutMs,
            keyframeTimes: drag.keyframeTimes,
            presetRanges: drag.presetRanges,
          });
          const badgeMs = Math.max(0, drag.origInMs + snappedDelta);
          setDragBadge({
            ms: badgeMs,
            pct: Math.max(0, Math.min(100, (badgeMs / drag.frozenRulerMaxMs) * 100)),
          });
        } else if (drag.mode === 'trim-in') {
          const nextIn = Math.max(0, Math.min(drag.origOutMs - 20, drag.origInMs + snappedDelta));
          store.setMotionLayerBar(
            targetNodeId,
            drag.nodeId,
            { inMs: nextIn, outMs: drag.origOutMs },
            activeClip.id,
          );
          setDragBadge({
            ms: nextIn,
            pct: Math.max(0, Math.min(100, (nextIn / drag.frozenRulerMaxMs) * 100)),
          });
        } else {
          const nextOut = Math.max(drag.origInMs + 20, Math.min(10000, drag.origOutMs + snappedDelta));
          store.setMotionLayerBar(
            targetNodeId,
            drag.nodeId,
            { inMs: drag.origInMs, outMs: nextOut },
            activeClip.id,
          );
          setDragBadge({
            ms: nextOut,
            pct: Math.max(0, Math.min(100, (nextOut / drag.frozenRulerMaxMs) * 100)),
          });
        }
        return;
      }
      if (draggingNavRef.current !== null && dopesheetScrollRef.current !== null) {
        const nav = draggingNavRef.current;
        const dx = event.clientX - nav.startX;
        if (nav.mode === 'pan' && nav.barWidth > 1) {
          const ratioDelta = dx / nav.barWidth;
          const el = dopesheetScrollRef.current;
          el.scrollLeft = Math.max(
            0,
            Math.min(nav.maxScroll, nav.startScrollLeft + ratioDelta * el.scrollWidth),
          );
        } else if ((nav.mode === 'left' || nav.mode === 'right') && nav.barWidth > 1) {
          const sign = nav.mode === 'right' ? -1 : 1;
          const nextZoom = Math.max(
            0.75,
            Math.min(3, Number((nav.startZoom + (dx / nav.barWidth) * 2.5 * sign).toFixed(2))),
          );
          setTimelineZoom(nextZoom);
        }
        return;
      }
      if (draggingKfsRef.current !== null && targetNodeId !== null && activeClip !== undefined) {
        const drag = draggingKfsRef.current;
        if (!drag.moved && Math.abs(event.clientX - drag.startX) < 3) {
          return;
        }
        drag.moved = true;
        const snapStep = event.shiftKey ? 50 : 10;
        const curMs = clientXToMs(event.clientX, snapStep);
        const deltaMs = curMs - drag.startMs;
        const entries = Object.entries(drag.baseTimes);
        const minBase = entries.reduce((m, [, v]) => Math.min(m, v), Infinity);
        const maxBase = entries.reduce((m, [, v]) => Math.max(m, v), -Infinity);

        // Alt+Drag on 2+ keyframes: After Effects proportional time-stretch!
        if (event.altKey && entries.length >= 2 && maxBase > minBase) {
          const pivotMs = drag.anchorBaseMs <= (minBase + maxBase) / 2 ? maxBase : minBase;
          const origSpan = drag.anchorBaseMs - pivotMs;
          const targetAnchor = Math.max(0, drag.anchorBaseMs + deltaMs);
          const scale = Math.abs(origSpan) > 1 ? Math.max(0.15, (targetAnchor - pivotMs) / origSpan) : 1;
          store.transact('Time-Stretch Keyframes', () => {
            for (const [k, baseT] of entries) {
              const sep = k.indexOf('::');
              if (sep < 0) continue;
              const trId = k.slice(0, sep);
              const kfId = k.slice(sep + 2);
              const stretched = Math.max(
                0,
                Math.round((pivotMs + (baseT - pivotMs) * scale) / snapStep) * snapStep,
              );
              store.updateMotionChannelKeyframe(
                targetNodeId,
                trId,
                kfId,
                { timeMs: stretched },
                activeClip.id,
                track,
              );
            }
          });
          setDragBadge({
            ms: Math.round(targetAnchor),
            pct: Math.max(0, Math.min(100, (targetAnchor / rulerMaxMs) * 100)),
          });
          return;
        }

        store.shiftMotionChannelKeyframes(
          targetNodeId,
          drag.baseTimes,
          deltaMs,
          activeClip.id,
          track,
          snapStep,
        );
        const clampedDelta = Math.max(-minBase, Math.round(deltaMs / snapStep) * snapStep);
        const anchorMs = Math.max(0, Math.round(drag.anchorBaseMs + clampedDelta));
        setDragBadge({
          ms: anchorMs,
          pct: Math.max(0, Math.min(100, (anchorMs / rulerMaxMs) * 100)),
        });
        return;
      }
      if (draggingSpanRef.current !== null && targetNodeId !== null && activeClip !== undefined) {
        const curMs = clientXToMs(event.clientX, 10);
        const deltaMs = curMs - draggingSpanRef.current.startMs;
        store.shiftMotionChannelTrack(
          targetNodeId,
          draggingSpanRef.current.trackId,
          draggingSpanRef.current.baseTimes,
          deltaMs,
          activeClip.id,
          track,
        );
        return;
      }
      if (
        draggingPresetBlockRef.current !== null &&
        targetNodeId !== null &&
        activeClip !== undefined
      ) {
        const drag = draggingPresetBlockRef.current;
        if (!drag.moved && Math.abs(event.clientX - drag.startX) < 3) {
          return;
        }
        if (!drag.txOpen) {
          store.beginTransaction(drag.mode === 'move' ? 'Move Preset Clip' : 'Trim Preset Clip');
          drag.txOpen = true;
        }
        drag.moved = true;
        const laneEl = laneTrackRef.current;
        if (laneEl === null) return;
        const rect = laneEl.getBoundingClientRect();
        if (rect.width <= 1) return;
        const snapStep = event.altKey ? 1 : event.shiftKey ? 50 : 10;
        const deltaMs = ((event.clientX - drag.startX) / rect.width) * drag.frozenRulerMaxMs;
        const maxAllowedEnd = Math.max(durationMs, drag.origEndMs);
        let nextStart = drag.origStartMs;
        let nextEnd = drag.origEndMs;
        if (drag.mode === 'move') {
          const span = drag.origEndMs - drag.origStartMs;
          const snappedStart = Math.round((drag.origStartMs + deltaMs) / snapStep) * snapStep;
          nextStart = Math.max(0, Math.min(Math.max(0, maxAllowedEnd - span), snappedStart));
          nextEnd = nextStart + span;
        } else if (drag.mode === 'trim-left') {
          const snappedStart = Math.round((drag.origStartMs + deltaMs) / snapStep) * snapStep;
          nextStart = Math.max(0, Math.min(drag.origEndMs - 50, snappedStart));
        } else {
          const snappedEnd = Math.round((drag.origEndMs + deltaMs) / snapStep) * snapStep;
          nextEnd = Math.max(drag.origStartMs + 50, Math.min(maxAllowedEnd, snappedEnd));
        }
        store.updateMotionPresetBlock(
          targetNodeId,
          drag.blockId,
          { startMs: nextStart, endMs: nextEnd },
          activeClip.id,
          track,
          { extendClipDuration: false },
        );
        const badgeMs = drag.mode === 'trim-right' ? nextEnd : nextStart;
        setDragBadge({
          ms: badgeMs,
          pct: Math.max(0, Math.min(100, (badgeMs / drag.frozenRulerMaxMs) * 100)),
        });
        return;
      }
      if (marqueeRef.current !== null && tracksScrollRef.current !== null) {
        const m = marqueeRef.current;
        const dx = event.clientX - m.startClientX;
        const dy = event.clientY - m.startClientY;
        if (!m.moved && Math.hypot(dx, dy) < 4) return;
        m.moved = true;
        const container = tracksScrollRef.current;
        const cRect = container.getBoundingClientRect();
        const x1 = Math.min(m.startClientX, event.clientX);
        const x2 = Math.max(m.startClientX, event.clientX);
        const y1 = Math.min(m.startClientY, event.clientY);
        const y2 = Math.max(m.startClientY, event.clientY);
        setMarqueeBox({
          left: x1 - cRect.left + container.scrollLeft,
          top: y1 - cRect.top + container.scrollTop,
          width: Math.max(1, x2 - x1),
          height: Math.max(1, y2 - y1),
        });
        const hits: SelectedKfRef[] = m.additive ? [...m.baseSelection] : [];
        const seen = new Set(hits.map((h) => kfKey(h.trackId, h.keyframeId)));
        const diamonds = container.querySelectorAll<HTMLElement>('[data-kf-track][data-kf-id]');
        diamonds.forEach((el) => {
          const r = el.getBoundingClientRect();
          const cx = r.left + r.width * 0.5;
          const cy = r.top + r.height * 0.5;
          if (cx >= x1 && cx <= x2 && cy >= y1 && cy <= y2) {
            const trId = el.dataset.kfTrack;
            const kId = el.dataset.kfId;
            if (trId !== undefined && kId !== undefined) {
              const key = kfKey(trId, kId);
              if (!seen.has(key)) {
                seen.add(key);
                hits.push({ trackId: trId, keyframeId: kId });
              }
            }
          }
        });
        setSelectedKfs(hits);
        if (hits.length > 0) setSelectedPresetBlockId(null);
      }
    };
    const handleUp = (event: PointerEvent) => {
      if (draggingWorkStartRef.current !== null) {
        if (draggingWorkStartRef.current.moved) {
          store.sealHistoryCoalesce();
        }
        setFrozenRulerMaxMs(null);
      }
      if (draggingWorkEndRef.current !== null) {
        if (!draggingWorkEndRef.current.moved) {
          onPlayheadChange(
            Math.max(
              0,
              Math.min(durationMs, activeClip?.workArea?.endMs ?? durationMs),
            ),
          );
        } else {
          store.sealHistoryCoalesce();
        }
        setFrozenRulerMaxMs(null);
      }
      if (draggingLayerBarRef.current !== null) {
        if (draggingLayerBarRef.current.txOpen) {
          store.commitTransaction();
        }
        setFrozenRulerMaxMs(null);
      }
      if (draggingKfsRef.current !== null) {
        if (!draggingKfsRef.current.moved && draggingKfsRef.current.collapseToSingle !== undefined) {
          setSelectedKfs([draggingKfsRef.current.collapseToSingle]);
        } else if (draggingKfsRef.current.moved) {
          store.sealHistoryCoalesce();
        }
      }
      if (draggingSpanRef.current !== null) {
        store.sealHistoryCoalesce();
      }
      if (draggingPresetBlockRef.current !== null) {
        if (draggingPresetBlockRef.current.txOpen) {
          store.commitTransaction();
        }
        setFrozenRulerMaxMs(null);
      }
      if (marqueeRef.current !== null) {
        if (!marqueeRef.current.moved) {
          if (!marqueeRef.current.additive) {
            setSelectedKfs([]);
            setSelectedPresetBlockId(null);
          }
          onPlayheadChange(clientXToMs(event.clientX, event.shiftKey ? 50 : 10));
        }
        marqueeRef.current = null;
        setMarqueeBox(null);
      }
      resizingDockRef.current = null;
      resizingTreeRef.current = null;
      scrubbingRef.current = false;
      draggingWorkStartRef.current = null;
      draggingWorkEndRef.current = null;
      draggingLayerBarRef.current = null;
      draggingNavRef.current = null;
      draggingKfsRef.current = null;
      draggingSpanRef.current = null;
      draggingPresetBlockRef.current = null;
      setDragBadge(null);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
  }, [clientXToMs, onPlayheadChange, store, targetNodeId, activeClip, track, rulerMaxMs, durationMs]);

  useEffect(() => {
    return () => {
      if (draggingPresetBlockRef.current?.txOpen) {
        store.commitTransaction();
        draggingPresetBlockRef.current = null;
      }
      if (draggingLayerBarRef.current?.txOpen) {
        store.commitTransaction();
        draggingLayerBarRef.current = null;
      }
    };
  }, [store]);

  const handleToggleStopwatch = useCallback(
    (nodeId: NodeId, channel: MotionPropertyChannel) => {
      if (targetNodeId === null || activeClip === undefined) return;
      const existingTrack = channelTracks.find((t) => t.nodeId === nodeId && t.channel === channel);
      if (existingTrack !== undefined) {
        // After Effects stopwatch OFF: removes all keyframes on this property (undoable)
        store.removeMotionChannelTrack(targetNodeId, existingTrack.id, activeClip.id, track);
        setSelectedKfs((prev) => prev.filter((item) => item.trackId !== existingTrack.id));
        if (focusedTrackId === existingTrack.id) setFocusedTrackId(null);
      } else {
        const baseNode = doc.nodes[nodeId];
        if (baseNode === undefined) return;
        const liveNode = evaluatedNodes?.[nodeId] ?? baseNode;
        const liveVal = extractChannelValue(liveNode, channel);
        const baseVal = extractChannelValue(baseNode, channel);
        if (liveVal === null || baseVal === null) return;
        store.upsertMotionChannelKeyframe(
          targetNodeId,
          {
            targetNodeId: nodeId,
            channel,
            timeMs: playheadMs,
            value: liveVal,
            seedBaseValue: baseVal,
          },
          activeClip.id,
          track,
        );
      }
    },
    [
      targetNodeId,
      activeClip,
      channelTracks,
      store,
      track,
      focusedTrackId,
      doc.nodes,
      evaluatedNodes,
      playheadMs,
    ],
  );

  const handleCommitInlineValue = useCallback(
    (nodeId: NodeId, channel: MotionPropertyChannel, nextVal: number) => {
      if (targetNodeId === null || activeClip === undefined) return;
      const baseNode = doc.nodes[nodeId];
      if (baseNode === undefined) return;
      const existingTrack = channelTracks.find((t) => t.nodeId === nodeId && t.channel === channel);
      if (existingTrack !== undefined || autoKey) {
        const baseVal = extractChannelValue(baseNode, channel);
        store.upsertMotionChannelKeyframe(
          targetNodeId,
          {
            targetNodeId: nodeId,
            channel,
            timeMs: playheadMs,
            value: nextVal,
            ...(baseVal !== null ? { seedBaseValue: baseVal } : {}),
          },
          activeClip.id,
          track,
        );
        return;
      }
      // Static property + Auto-Key OFF -> directly update base node geometry/style
      let patch: NodePatch | null = null;
      if (channel === 'x') patch = { x: nextVal } as NodePatch;
      else if (channel === 'y') patch = { y: nextVal } as NodePatch;
      else if (channel === 'width') patch = { width: Math.max(1, nextVal) } as NodePatch;
      else if (channel === 'height') patch = { height: Math.max(1, nextVal) } as NodePatch;
      else if (channel === 'rotation') patch = { rotation: nextVal } as NodePatch;
      else if (channel === 'opacity') patch = { opacity: Math.max(0, Math.min(1, nextVal)) } as NodePatch;
      else if (channel === 'cornerRadius') patch = { cornerRadius: Math.max(0, nextVal) } as NodePatch;
      else if (channel === 'strokeWidth' && baseNode.type !== 'text' && baseNode.type !== 'group') {
        const w = Math.max(0, nextVal);
        const first = baseNode.strokes[0];
        patch = {
          strokes:
            first !== undefined
              ? [{ ...first, width: w }, ...baseNode.strokes.slice(1)]
              : w > 0
                ? [{ color: '#FFFFFF', width: w, align: 'center' }]
                : [],
        };
      } else if (channel === 'letterSpacing' && baseNode.type === 'text') {
        patch = { letterSpacing: nextVal } as NodePatch;
      } else if (channel === 'layerBlur') patch = { layerBlur: Math.max(0, nextVal) } as NodePatch;
      else if (channel === 'backgroundBlur') patch = { backgroundBlur: Math.max(0, nextVal) } as NodePatch;
      if (patch !== null) {
        store.update(nodeId, patch, `Edit ${MOTION_CHANNEL_LABELS[channel]}`);
      }
    },
    [targetNodeId, activeClip, doc.nodes, channelTracks, autoKey, store, playheadMs, track],
  );

  const handleStepChannelKeyframe = useCallback(
    (chTrack: MotionChannelTrack, direction: -1 | 1) => {
      if (chTrack.keyframes.length === 0) return;
      if (direction < 0) {
        const prev = [...chTrack.keyframes].reverse().find((k) => k.timeMs < playheadMs - 2);
        if (prev !== undefined) onPlayheadChange(prev.timeMs);
      } else {
        const next = chTrack.keyframes.find((k) => k.timeMs > playheadMs + 2);
        if (next !== undefined) onPlayheadChange(next.timeMs);
      }
    },
    [playheadMs, onPlayheadChange],
  );

  const handleToggleChannelKeyframeAtPlayhead = useCallback(
    (nodeId: NodeId, channel: MotionPropertyChannel) => {
      if (targetNodeId === null || activeClip === undefined) return;
      const existingTrack = channelTracks.find((t) => t.nodeId === nodeId && t.channel === channel);
      const exactKf = existingTrack?.keyframes.find((k) => Math.abs(k.timeMs - playheadMs) <= 5);
      if (existingTrack !== undefined && exactKf !== undefined) {
        store.removeMotionChannelKeyframe(
          targetNodeId,
          existingTrack.id,
          exactKf.id,
          activeClip.id,
          track,
        );
        setSelectedKfs((prev) =>
          prev.filter((item) => !(item.trackId === existingTrack.id && item.keyframeId === exactKf.id)),
        );
      } else {
        const baseNode = doc.nodes[nodeId];
        if (baseNode === undefined) return;
        const liveNode = evaluatedNodes?.[nodeId] ?? baseNode;
        const liveVal = extractChannelValue(liveNode, channel);
        const baseVal = extractChannelValue(baseNode, channel);
        if (liveVal === null || baseVal === null) return;
        const isFirstKeyPastZero = existingTrack === undefined && playheadMs > 0;
        const kfId = store.upsertMotionChannelKeyframe(
          targetNodeId,
          {
            targetNodeId: nodeId,
            channel,
            timeMs: playheadMs,
            value: liveVal,
            seedBaseValue: baseVal,
          },
          activeClip.id,
          track,
        );
        if (kfId !== null && existingTrack !== undefined) {
          setSelectedKfs([{ trackId: existingTrack.id, keyframeId: kfId }]);
          setFocusedTrackId(existingTrack.id);
        }
        if (isFirstKeyPastZero) {
          setSeedNotice(
            `Auto-seeded 0ms start key for ${MOTION_CHANNEL_LABELS[channel]} from Design`,
          );
          if (seedNoticeTimerRef.current !== null) window.clearTimeout(seedNoticeTimerRef.current);
          seedNoticeTimerRef.current = window.setTimeout(() => setSeedNotice(null), 3600);
        }
      }
    },
    [targetNodeId, activeClip, channelTracks, playheadMs, store, track, doc.nodes, evaluatedNodes],
  );

  const activeSelectionNodeId = selection.length > 0 ? selection[0]! : null;

  // Focused channel track for the currently selected layer (if any)
  const focusedTrack = useMemo(() => {
    if (focusedTrackId === null) return undefined;
    const tr = channelTracks.find((t) => t.id === focusedTrackId);
    if (tr === undefined) return undefined;
    if (activeSelectionNodeId !== null && tr.nodeId !== activeSelectionNodeId) return undefined;
    return tr;
  }, [focusedTrackId, channelTracks, activeSelectionNodeId]);

  const activeLayerTracks = useMemo(
    () =>
      activeSelectionNodeId === null
        ? []
        : channelTracks.filter((t) => t.nodeId === activeSelectionNodeId),
    [channelTracks, activeSelectionNodeId],
  );

  const hasFocusedOrActiveKeyAtPlayhead = useMemo(() => {
    if (focusedTrack !== undefined) {
      return focusedTrack.keyframes.some((k) => Math.abs(k.timeMs - playheadMs) <= 8);
    }
    return false;
  }, [focusedTrack, playheadMs]);

  const handleStampActiveLayerChannels = useCallback(() => {
    if (
      targetNodeId === null ||
      activeClip === undefined ||
      activeSelectionNodeId === null ||
      activeLayerTracks.length === 0
    ) {
      return;
    }
    const baseNode = doc.nodes[activeSelectionNodeId];
    if (baseNode === undefined) return;
    const liveNode = evaluatedNodes?.[activeSelectionNodeId] ?? baseNode;
    store.transact('Set Channel Keyframe', () => {
      for (const tr of activeLayerTracks) {
        const liveVal = extractChannelValue(liveNode, tr.channel);
        const baseVal = extractChannelValue(baseNode, tr.channel);
        if (liveVal === null || baseVal === null) continue;
        store.upsertMotionChannelKeyframe(
          targetNodeId,
          {
            targetNodeId: activeSelectionNodeId,
            channel: tr.channel,
            timeMs: playheadMs,
            value: liveVal,
            seedBaseValue: baseVal,
          },
          activeClip.id,
          track,
        );
      }
    });
    setKeyframeMenuOpen(false);
  }, [
    targetNodeId,
    activeClip,
    activeSelectionNodeId,
    activeLayerTracks,
    doc.nodes,
    evaluatedNodes,
    store,
    playheadMs,
    track,
  ]);

  const handleKeyframeButtonClick = useCallback(() => {
    if (targetNodeId === null || activeClip === undefined || activeSelectionNodeId === null) return;
    if (focusedTrack !== undefined) {
      // Surgical 1-click keyframe toggle on ONLY the focused channel!
      handleToggleChannelKeyframeAtPlayhead(focusedTrack.nodeId, focusedTrack.channel);
      return;
    }
    // No single channel focused -> open crisp single-channel picker (never dumps all channels!)
    setKeyframeMenuOpen((open) => !open);
  }, [
    targetNodeId,
    activeClip,
    activeSelectionNodeId,
    focusedTrack,
    handleToggleChannelKeyframeAtPlayhead,
  ]);

  const handleStepKeyframe = useCallback(
    (direction: -1 | 1) => {
      if (allKeyframeTimes.length === 0) return;
      if (direction < 0) {
        const prev = [...allKeyframeTimes].reverse().find((t) => t < playheadMs - 2);
        onPlayheadChange(prev ?? 0);
      } else {
        const next = allKeyframeTimes.find((t) => t > playheadMs + 2);
        onPlayheadChange(next ?? durationMs);
      }
    },
    [allKeyframeTimes, playheadMs, durationMs, onPlayheadChange],
  );

  const handleUpdateSelectedKfCurve = useCallback(
    (patch: GraphKeyframePatch) => {
      if (targetNodeId === null || activeClip === undefined || selectedTrackAndKf === null) return;
      store.updateMotionChannelKeyframe(
        targetNodeId,
        selectedTrackAndKf.track.id,
        selectedTrackAndKf.keyframe.id,
        patch,
        activeClip.id,
        track,
      );
    },
    [targetNodeId, activeClip, selectedTrackAndKf, store, track],
  );

  const handleBatchUpdateKfCurves = useCallback(
    (targets: readonly GraphKeyframeTarget[], patch: GraphKeyframePatch) => {
      if (targetNodeId === null || activeClip === undefined || targets.length === 0) return;
      store.transact('Update Curve Easing', () => {
        for (const t of targets) {
          store.updateMotionChannelKeyframe(
            targetNodeId,
            t.trackId,
            t.keyframeId,
            patch,
            activeClip.id,
            track,
          );
        }
      });
    },
    [targetNodeId, activeClip, store, track],
  );

  const handleUpdatePresetBlockCurve = useCallback(
    (blockId: string, patch: GraphKeyframePatch) => {
      if (targetNodeId === null || activeClip === undefined) return;
      store.updateMotionPresetBlock(targetNodeId, blockId, patch, activeClip.id, track);
    },
    [targetNodeId, activeClip, store, track],
  );

  const graphLayerNames = useMemo(() => {
    const names: Record<NodeId, string> = {};
    for (const tr of channelTracks) {
      if (names[tr.nodeId] === undefined) {
        names[tr.nodeId] = doc.nodes[tr.nodeId]?.name ?? 'Layer';
      }
    }
    for (const blk of presetBlocks) {
      if (names[blk.nodeId] === undefined) {
        names[blk.nodeId] = doc.nodes[blk.nodeId]?.name ?? 'Layer';
      }
    }
    return names;
  }, [channelTracks, presetBlocks, doc.nodes]);

  useEffect(() => {
    const el = laneTrackRef.current;
    if (el === null) return;
    const measure = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 1) setRulerWidthPx(Math.round(w));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isMinimized, viewMode, timelineZoom, treeWidth]);

  const rulerTicks = useMemo(() => {
    const candidates = [50, 100, 200, 250, 500, 1000, 2000, 5000];
    const minLabelGapPx = 74;
    const widthPx = Math.max(120, rulerWidthPx);
    const maxTicks = Math.max(1, Math.floor(widthPx / minLabelGapPx));
    const step =
      candidates.find((s) => rulerMaxMs / s <= maxTicks) ?? candidates[candidates.length - 1]!;
    const ticks: number[] = [];
    for (let ms = 0; ms <= rulerMaxMs; ms += step) {
      ticks.push(ms);
    }
    if (ticks.length >= 3) {
      const lastMs = ticks[ticks.length - 1]!;
      const prevMs = ticks[ticks.length - 2]!;
      const endGapPx = ((lastMs - prevMs) / Math.max(1, rulerMaxMs)) * widthPx;
      if (endGapPx < minLabelGapPx) {
        ticks.splice(ticks.length - 2, 1);
      }
    }
    return ticks;
  }, [rulerMaxMs, rulerWidthPx]);

  const playheadPct = Math.max(0, Math.min(100, (playheadMs / rulerMaxMs) * 100));

  // v68.1: Imperative 60Hz playhead & timecode updates during live playback — zero React renders.
  useEffect(() => {
    if (playbackClock === undefined) return;
    return playbackClock.subscribe((liveMs) => {
      const pct = Math.max(0, Math.min(100, (liveMs / rulerMaxMs) * 100));
      const root = dockRootRef.current;
      if (root !== null) {
        root.style.setProperty('--em-playhead-pct', `${pct}%`);
      }
      const tc = timecodeStrongRef.current;
      if (tc !== null) {
        tc.textContent = String(Math.round(liveMs));
      }
      const cap = playheadCapRef.current;
      if (cap !== null) {
        cap.textContent = formatCompactTimecode(liveMs);
      }
    });
  }, [playbackClock, rulerMaxMs]);

  const workStartMs = Math.max(0, Math.min(durationMs - 20, activeClip?.workArea?.startMs ?? 0));
  const workEndMs = Math.max(workStartMs + 20, Math.min(durationMs, activeClip?.workArea?.endMs ?? durationMs));
  const workStartPct = Math.max(0, Math.min(100, (workStartMs / rulerMaxMs) * 100));
  const workEndPct = Math.max(workStartPct, Math.min(100, (workEndMs / rulerMaxMs) * 100));

  const startScrub = (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    const activeEl = document.activeElement;
    if (
      activeEl instanceof HTMLInputElement ||
      activeEl instanceof HTMLTextAreaElement ||
      activeEl instanceof HTMLSelectElement
    ) {
      activeEl.blur();
    }
    scrubbingRef.current = true;
    const el = laneTrackRef.current;
    if (el !== null) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 1) {
        const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
        onPlayheadChange(snapRulerClickMs(ratio * rulerMaxMs, durationMs, rulerMaxMs, event.shiftKey));
        return;
      }
    }
    const rawMs = clientXToMs(event.clientX, event.shiftKey ? 50 : 10);
    onPlayheadChange(snapRulerClickMs(rawMs, durationMs, rulerMaxMs, event.shiftKey));
  };

  const scrubBatch = useScrubTransactions(store);

  return (
    <ScrubBatchContext.Provider value={scrubBatch}>
    <section
      ref={dockRootRef}
      className={`ecomotion-dock${isMinimized ? ' is-minimized' : ''}${isFocus ? ' is-focus' : ''}`}
      style={{
        ...(isMinimized ? {} : { height: `${dockHeight}px` }),
        ['--em-playhead-pct' as string]: `${playheadPct}%`,
      }}
      aria-label="EcoMotion timeline"
      data-testid="ecomotion-dock"
      onWheel={(event) => {
        if ((event.ctrlKey || event.metaKey) && viewMode === 'dopesheet' && !isMinimized) {
          event.preventDefault();
          stepTimelineZoom(event.deltaY < 0 ? 1 : -1);
        }
      }}
    >
      {/* Smooth Vertical Splitter Handle */}
      {!isMinimized ? (
        <div
          className="ecomotion-resize-handle"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize timeline height"
          title="Drag to resize timeline"
          onPointerDown={(event) => {
            event.preventDefault();
            resizingDockRef.current = { startY: event.clientY, startH: dockHeight };
          }}
        />
      ) : null}

      {/* Calm, Blender-Inspired 3-Zone Transport Bar */}
      <div className="ecomotion-head">
        {/* Left Zone: View Mode (Keys | Graph) + Timeline Zoom */}
        <div className="ecomotion-head-group is-left">
          <div className="ecomotion-seg-group" role="tablist" aria-label="Timeline view">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'dopesheet'}
              className={`ecomotion-seg-btn${viewMode === 'dopesheet' ? ' is-active' : ''}`}
              title="Dope Sheet keyframes view"
              onClick={() => onViewModeChange('dopesheet')}
            >
              <DopeSheetIcon size={12} />
              <span>{m.emKeys}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'graph'}
              className={`ecomotion-seg-btn${viewMode === 'graph' ? ' is-active' : ''}`}
              title={m.emGraph}
              onClick={() => onViewModeChange('graph')}
            >
              <CurveGraphIcon size={12} />
              <span>{m.emGraph}</span>
            </button>
          </div>

          {viewMode === 'dopesheet' && !isMinimized ? (
            <div className="ecomotion-zoom-group" role="group" aria-label="Timeline zoom">
              <button
                type="button"
                className="ecomotion-zoom-btn"
                aria-label="Zoom out timeline"
                title="Zoom out timeline (Ctrl+Wheel)"
                disabled={timelineZoom <= 0.75}
                onClick={() => stepTimelineZoom(-1)}
              >
                −
              </button>
              <button
                type="button"
                className="ecomotion-zoom-val"
                title="Reset timeline zoom to 100%"
                onClick={() => setTimelineZoom(1)}
              >
                {zoomPct}%
              </button>
              <button
                type="button"
                className="ecomotion-zoom-btn"
                aria-label="Zoom in timeline"
                title="Zoom in timeline (Ctrl+Wheel)"
                disabled={timelineZoom >= 3}
                onClick={() => stepTimelineZoom(1)}
              >
                +
              </button>
            </div>
          ) : null}
        </div>

        {/* Center Zone: Blender-Style Centered Transport + Auto-Key Record */}
        <div className="ecomotion-head-group is-center">
          <div className="ecomotion-transport-cluster">
            <button
              type="button"
              className="ecomotion-icon-btn"
              aria-label="Jump to start"
              title="Jump to 0ms (Home)"
              onClick={() => onPlayheadChange(0)}
            >
              <SkipStartIcon size={13} />
            </button>
            <button
              type="button"
              className="ecomotion-icon-btn"
              aria-label="Previous keyframe"
              title="Previous keyframe"
              onClick={() => handleStepKeyframe(-1)}
            >
              <PrevKeyIcon size={13} />
            </button>
            <button
              type="button"
              className={`ecomotion-play-btn${isPlaying && !playAllClips ? ' is-playing' : ''}`}
              aria-label={isPlaying ? m.emPauseTitle : m.emPlayTitle}
              title={isPlaying ? m.emPauseTitle : m.emPlayTitle}
              disabled={activeClip === undefined}
              onClick={onTogglePlay}
            >
              {isPlaying && !playAllClips ? <PauseIcon size={11} /> : <PlayIcon size={11} />}
            </button>
            {onTogglePlayAll !== undefined && clipCount >= 2 ? (
              <button
                type="button"
                className={`ecomotion-playall-btn${playAllClips ? ' is-active' : ''}`}
                data-testid="ecomotion-play-all-btn"
                aria-pressed={playAllClips}
                aria-label={m.emAllClips}
                title={
                  playAllClips
                    ? 'Previewing all clips layered together (click to pause)'
                    : 'Preview all clips layered together'
                }
                disabled={activeClip === undefined}
                onClick={onTogglePlayAll}
              >
                {m.emAllClips}
              </button>
            ) : null}
            <button
              type="button"
              className="ecomotion-icon-btn"
              aria-label="Next keyframe"
              title="Next keyframe"
              onClick={() => handleStepKeyframe(1)}
            >
              <NextKeyIcon size={13} />
            </button>
            <button
              type="button"
              className={`ecomotion-icon-btn${loopPreview ? ' is-active' : ''}`}
              aria-label={m.emLoopTitle}
              aria-pressed={loopPreview}
              title={`${m.emLoopTitle}: ${loopPreview ? 'ON' : 'OFF'}`}
              onClick={onToggleLoopPreview}
            >
              <LoopIcon size={13} />
            </button>
          </div>

          <div className="ecomotion-menu-anchor" ref={keyframeMenuRef}>
            <button
              type="button"
              className={`ecomotion-keyframe-btn${
                hasFocusedOrActiveKeyAtPlayhead || keyframeMenuOpen ? ' is-keyed' : ''
              }`}
              data-testid="ecomotion-add-keyframe-btn"
              aria-label={
                focusedTrack !== undefined
                  ? `Toggle ${MOTION_CHANNEL_LABELS[focusedTrack.channel]} keyframe at playhead`
                  : 'Insert single channel keyframe at playhead'
              }
              aria-expanded={focusedTrack === undefined ? keyframeMenuOpen : undefined}
              disabled={activeClip === undefined || activeSelectionNodeId === null}
              title={
                activeSelectionNodeId === null
                  ? 'Select a layer on stage to insert a keyframe'
                  : focusedTrack !== undefined
                    ? `${hasFocusedOrActiveKeyAtPlayhead ? 'Remove' : 'Add'} ${doc.nodes[focusedTrack.nodeId]?.name ?? 'Layer'} · ${MOTION_CHANNEL_LABELS[focusedTrack.channel]} keyframe @ ${Math.round(playheadMs)}ms`
                    : `Pick a single channel on ${doc.nodes[activeSelectionNodeId]?.name ?? 'Layer'} @ ${Math.round(playheadMs)}ms`
              }
              onClick={handleKeyframeButtonClick}
            >
              <DiamondKeyIcon size={11} filled={hasFocusedOrActiveKeyAtPlayhead} />
              <span>
                {focusedTrack !== undefined
                  ? `${m.emKeyPrefix} ${SHORT_CHANNEL_LABELS[focusedTrack.channel]}`
                  : m.emKeyframe}
              </span>
            </button>

            {keyframeMenuOpen && activeSelectionNodeId !== null ? (
              <div
                className="ecomotion-dropdown is-keyframe-picker"
                role="menu"
                data-testid="ecomotion-keyframe-menu"
              >
                <div className="ecomotion-dropdown-caption">
                  <strong>{doc.nodes[activeSelectionNodeId]?.name ?? 'Layer'}</strong> · Key @{' '}
                  {Math.round(playheadMs)}ms
                </div>
                {QUICK_CHANNELS.map((ch) => {
                  const targetLayer = doc.nodes[activeSelectionNodeId];
                  const supported =
                    targetLayer !== undefined && extractChannelValue(targetLayer, ch) !== null;
                  if (!supported) return null;
                  const tr = channelTracks.find(
                    (t) => t.nodeId === activeSelectionNodeId && t.channel === ch,
                  );
                  const hasKeyNow =
                    tr !== undefined &&
                    tr.keyframes.some((k) => Math.abs(k.timeMs - playheadMs) <= 8);
                  return (
                    <button
                      key={ch}
                      type="button"
                      role="menuitem"
                      className={`ecomotion-dropdown-item${hasKeyNow ? ' is-active' : ''}`}
                      onClick={() => {
                        setKeyframeMenuOpen(false);
                        handleToggleChannelKeyframeAtPlayhead(activeSelectionNodeId, ch);
                      }}
                    >
                      <span>{MOTION_CHANNEL_LABELS[ch]}</span>
                      <DiamondKeyIcon size={9} filled={hasKeyNow} />
                    </button>
                  );
                })}
                {activeLayerTracks.length > 1 ? (
                  <>
                    <div className="ecomotion-dropdown-sep" />
                    <button
                      type="button"
                      role="menuitem"
                      className="ecomotion-dropdown-item is-pose-stamp"
                      onClick={handleStampActiveLayerChannels}
                    >
                      <span>{m.emKeyActiveChannels} ({activeLayerTracks.length})</span>
                    </button>
                  </>
                ) : null}
                {unusedTrackCount > 0 && targetNodeId !== null && activeClip !== undefined ? (
                  <>
                    <div className="ecomotion-dropdown-sep" />
                    <button
                      type="button"
                      role="menuitem"
                      className="ecomotion-dropdown-item"
                      onClick={() => {
                        setKeyframeMenuOpen(false);
                        store.trimUnusedMotionChannels(targetNodeId, activeClip.id, track);
                      }}
                    >
                      <span>{m.emTrimUnused} ({unusedTrackCount})</span>
                    </button>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>

          <button
            type="button"
            className={`ecomotion-autokey-btn${autoKey ? ' is-armed' : ''}`}
            aria-pressed={autoKey}
            data-testid="ecomotion-autokey-btn"
            title={
              autoKey
                ? 'Auto-Key ON: editing any layer on canvas or inspector automatically records keyframes at playhead'
                : 'Auto-Key OFF: already-animated properties still update smoothly; click to auto-record new properties'
            }
            onClick={onToggleAutoKey}
          >
            <span className="ecomotion-autokey-dot" aria-hidden="true" />
            <span>{m.emAutoKey}</span>
          </button>

          <span className="ecomotion-timecode" data-testid="ecomotion-timecode">
            <strong ref={timecodeStrongRef}>{Math.round(playheadMs)}</strong>
            <span className="ecomotion-timecode-sep">/</span>
            <span>{Math.round(durationMs)}ms</span>
          </span>
        </div>

        {/* Right Zone: Speed, Direction, Overlays, Focus Expand, & Export */}
        <div className="ecomotion-head-group is-right">
          <button
            type="button"
            className="ecomotion-speed-btn"
            aria-label={`Playback speed ${playbackSpeed}x`}
            title="Click to cycle preview playback speed (1x / 0.5x / 0.25x / 2x)"
            onClick={onCycleSpeed}
          >
            {playbackSpeed}×
          </button>

          {targetNodeId !== null && activeClip !== undefined
            ? (() => {
                const clipRate = resolveClipPlaybackRate(activeClip);
                const rateSteps = [0.5, 1, 1.5, 2] as const;
                const handleCycleClipRate = () => {
                  const idx = rateSteps.findIndex((r) => Math.abs(r - clipRate) < 0.05);
                  const nextRate = rateSteps[(idx + 1) % rateSteps.length] ?? 1;
                  store.updateMotionSettings(
                    targetNodeId,
                    { playbackRate: nextRate },
                    activeClip.id,
                  );
                };
                const handleAddMarker = () => {
                  const nextIdx = (activeClip.markers?.length ?? 0) + 1;
                  store.addMotionMarker(
                    targetNodeId,
                    { timeMs: Math.round(playheadMs), label: `M${nextIdx}` },
                    activeClip.id,
                  );
                };
                const selKfHold = selectedTrackAndKf?.keyframe.hold === true;
                return (
                  <>
                    <button
                      type="button"
                      className={`ecomotion-rate-btn${Math.abs(clipRate - 1) > 0.01 ? ' is-active' : ''}`}
                      data-testid="ecomotion-clip-rate-btn"
                      aria-label={`Clip rate ${clipRate}x`}
                      title={`Exported clip speed (${clipRate}×) · Click to cycle 0.5× / 1× / 1.5× / 2×`}
                      onClick={handleCycleClipRate}
                    >
                      Clip {clipRate}×
                    </button>
                    <button
                      type="button"
                      className="ecomotion-marker-btn"
                      data-testid="ecomotion-add-marker-btn"
                      aria-label="Add cue marker"
                      title={`Add cue marker at ${Math.round(playheadMs)}ms`}
                      onClick={handleAddMarker}
                    >
                      +M
                    </button>
                    {selectedTrackAndKf !== null ? (
                      <button
                        type="button"
                        className={`em-hold-btn${selKfHold ? ' is-active' : ''}`}
                        data-testid="ecomotion-hold-kf-btn"
                        aria-pressed={selKfHold}
                        aria-label="Toggle hold keyframe"
                        title={
                          selKfHold
                            ? 'Hold (step) interpolation ON · Click for smooth curve'
                            : 'Toggle Hold (step) interpolation on selected keyframe'
                        }
                        onClick={() =>
                          store.setMotionKeyframeHold(
                            targetNodeId,
                            selectedTrackAndKf.track.id,
                            selectedTrackAndKf.keyframe.id,
                            !selKfHold,
                            activeClip.id,
                            track,
                          )
                        }
                      >
                        Hold
                      </button>
                    ) : null}
                  </>
                );
              })()
            : null}

          {activeClip !== undefined ? (
            <div className="ecomotion-seg-group" role="group" aria-label="Clip direction">
              <button
                type="button"
                className={`ecomotion-seg-btn${track === 'forward' ? ' is-active' : ''}`}
                title="Forward animation track"
                onClick={() => onTrackChange('forward')}
              >
                Fwd
              </button>
              <button
                type="button"
                className={`ecomotion-seg-btn${track === 'reverse' ? ' is-active' : ''}`}
                title="Return / Reverse animation track"
                onClick={() => onTrackChange('reverse')}
              >
                Ret
              </button>
            </div>
          ) : null}

          <div className="ecomotion-stage-toggles" role="group" aria-label="Canvas motion overlays">
            <button
              type="button"
              className={`ecomotion-tool-toggle is-icon-only${showMotionPaths ? ' is-active' : ''}`}
              aria-label="Motion paths overlay"
              aria-pressed={showMotionPaths}
              title={showMotionPaths ? 'Motion Paths: ON' : 'Motion Paths: OFF'}
              onClick={onToggleMotionPaths}
            >
              <MotionPathIcon size={14} />
            </button>
            <button
              type="button"
              className={`ecomotion-tool-toggle is-icon-only${showOnionSkin ? ' is-active' : ''}`}
              aria-label="Onion skin overlay"
              aria-pressed={showOnionSkin}
              title={showOnionSkin ? 'Onion Skin: ON' : 'Onion Skin: OFF'}
              onClick={onToggleOnionSkin}
            >
              <OnionSkinIcon size={14} />
            </button>
            {onToggleFocusPreset !== undefined ? (
              <button
                type="button"
                className={`ecomotion-tool-toggle is-icon-only${isFocus ? ' is-active' : ''}`}
                aria-label={isFocus ? 'Restore timeline height' : 'Expand timeline focus'}
                aria-pressed={isFocus}
                title={isFocus ? 'Restore standard timeline height' : 'Expand Timeline Focus'}
                onClick={onToggleFocusPreset}
              >
                <ExpandTimelineIcon size={14} expanded={isFocus} />
              </button>
            ) : null}
          </div>

          <button
            type="button"
            className="ecomotion-export-btn"
            disabled={activeClip === undefined}
            onClick={onOpenExport}
          >
            <ExportMotionIcon size={12} />
            <span>Export</span>
          </button>
        </div>
      </div>

      {/* Main Body: Hidden in Preview mode, otherwise Empty CTA, Dope Sheet, or Graph Editor */}
      {isMinimized ? null : targetNodeId === null || timeline === undefined || activeClip === undefined ? (
        <div className="ecomotion-empty-state">
          <p>
            Select a composition on the left to start animating with non-destructive property
            channels.
          </p>
          {targetNodeId !== null ? (
            <button
              type="button"
              className="ecomotion-btn-primary"
              onClick={() => onCreateTargetTimeline(targetNodeId)}
            >
              Initialize EcoMotion Timeline
            </button>
          ) : null}
        </div>
      ) : viewMode === 'graph' ? (
        <div
          className={`ecomotion-graph-host${
            activePresetDrag?.dropTarget?.zone === 'graph' ? ' is-preset-drop-active' : ''
          }`}
          data-ruler-max-ms={rulerMaxMs}
        >
          {activePresetDrag?.dropTarget?.zone === 'graph' ? (
            <div
              className="ecomotion-graph-drop-banner"
              data-testid="em-timeline-drop-ghost"
              aria-live="polite"
            >
              <span>
                Drop <strong>{getMotionPreset(activePresetDrag.presetId).label}</strong> on{' '}
                <strong>{activePresetDrag.dropTarget.layerName}</strong> ·{' '}
                {activePresetDrag.dropTarget.startMs}→{activePresetDrag.dropTarget.endMs}ms
              </span>
            </div>
          ) : null}
          <EcoMotionGraphEditor
            keyframe={selectedTrackAndKf?.keyframe ?? null}
            {...(selectedTrackAndKf !== null
              ? {
                  trackLabel: `${doc.nodes[selectedTrackAndKf.track.nodeId]?.name ?? 'Layer'} · ${
                    MOTION_CHANNEL_LABELS[selectedTrackAndKf.track.channel]
                  }`,
                }
              : {})}
            segmentStartMs={selectedTrackAndKf?.segmentStartMs ?? 0}
            segmentDurationMs={selectedTrackAndKf?.segmentDurationMs ?? 300}
            playheadMs={playheadMs}
            playbackClock={playbackClock}
            durationMs={durationMs}
            rulerMaxMs={rulerMaxMs}
            channelTracks={channelTracks}
            presetBlocks={presetBlocks}
            selectedPresetBlockId={validSelectedPresetBlock?.id ?? null}
            layerNames={graphLayerNames}
            selectedNodeIds={selection}
            channelOptions={graphChannelOptions}
            selectedKey={
              selectedTrackAndKf !== null
                ? {
                    trackId: selectedTrackAndKf.track.id,
                    keyframeId: selectedTrackAndKf.keyframe.id,
                  }
                : null
            }
            onSelectKey={(trackId, keyframeId) => {
              setSelectedPresetBlockId(null);
              setSelectedKfs([{ trackId, keyframeId }]);
              setFocusedTrackId(trackId);
              const tr = channelTracks.find((t) => t.id === trackId);
              const kf = tr?.keyframes.find((k) => k.id === keyframeId);
              if (kf !== undefined) onPlayheadChange(kf.timeMs);
            }}
            onSelectPresetBlock={(blockId) => {
              setSelectedPresetBlockId(blockId);
              if (blockId !== null) {
                setSelectedKfs([]);
                const blk = presetBlocks.find((b) => b.id === blockId);
                if (blk !== undefined) onSelectNodes([blk.nodeId]);
              }
            }}
            onPlayheadChange={onPlayheadChange}
            onUpdateKeyframe={handleUpdateSelectedKfCurve}
            onUpdatePresetBlockCurve={handleUpdatePresetBlockCurve}
            onBatchUpdateKeyframes={handleBatchUpdateKfCurves}
          />
        </div>
      ) : (
        <div
          className="ecomotion-dopesheet-shell"
          style={{
            ['--em-zoom' as string]: timelineZoom,
            ['--em-tree-user-w' as string]: `${treeWidth}px`,
          }}
        >
          <div
            ref={dopesheetScrollRef}
            className={`ecomotion-dopesheet${
              activePresetDrag !== null &&
              (activePresetDrag.dropTarget?.zone === 'timeline-layer' ||
                activePresetDrag.dropTarget?.zone === 'timeline-empty')
                ? ' is-preset-drop-active'
                : ''
            }`}
            data-testid="ecomotion-dopesheet"
          >
            <div className="ecomotion-sheet-canvas">
              {/* Sticky Ruler Row */}
              <div className="ecomotion-ruler-row">
                <div className="ecomotion-tree-head">
                  <input
                    type="search"
                    className="ecomotion-layer-search"
                    aria-label="Filter timeline layers"
                    placeholder="Layers..."
                  value={layerSearch}
                  onChange={(event) => setLayerSearch(event.target.value)}
                />
                <div className="ecomotion-tree-head-actions">
                  {aePropFilter !== 'all' ? (
                    <button
                      type="button"
                      className="ecomotion-filter-btn is-active"
                      title="Clear property filter (P/S/R/T)"
                      onClick={() => setAePropFilter('all')}
                    >
                      {aePropFilter.slice(0, 3).toUpperCase()} ×
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={`ecomotion-filter-btn${animatedOnly ? ' is-active' : ''}`}
                    data-testid="ecomotion-animated-only-btn"
                    aria-pressed={animatedOnly}
                    title={`Show only animated layers (${animatedLayerCount}/${groupedTracks.length}) · Shortcut: U`}
                    onClick={() => setAnimatedOnly((v) => !v)}
                  >
                    Anim
                  </button>
                  <button
                    type="button"
                    className={`ecomotion-selected-only-btn${selectedOnly ? ' is-active' : ''}`}
                    data-testid="ecomotion-selected-only-btn"
                    aria-pressed={selectedOnly}
                    title={
                      selectedOnly
                        ? 'Isolating selected layer(s)'
                        : 'Show timeline only for selected layer(s)'
                    }
                    onClick={() => setSelectedOnly((v) => !v)}
                  >
                    Sel
                  </button>
                  {unusedTrackCount > 0 && targetNodeId !== null && activeClip !== undefined ? (
                    <button
                      type="button"
                      className="ecomotion-trim-btn"
                      data-testid="ecomotion-trim-unused-btn"
                      title={`Remove ${unusedTrackCount} unchanged channel${unusedTrackCount > 1 ? 's' : ''} (Ctrl+Z to undo)`}
                      onClick={() => store.trimUnusedMotionChannels(targetNodeId, activeClip.id, track)}
                    >
                      Trim ({unusedTrackCount})
                    </button>
                  ) : null}
                </div>
                <div
                  className="em-tree-resizer"
                  data-testid="em-tree-resizer"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize layer list column"
                  title="Drag to resize layer column"
                  onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    event.stopPropagation();
                    event.preventDefault();
                    resizingTreeRef.current = { startX: event.clientX, startW: treeWidth };
                  }}
                />
              </div>

              <div className="ecomotion-ruler-lane-wrap">
                <div
                  ref={laneTrackRef}
                  className="ecomotion-ruler-lane"
                  data-testid="ecomotion-ruler"
                  data-ruler-max-ms={rulerMaxMs}
                  onPointerDown={startScrub}
                >
                {/* Work Area Bar (B..N) + Outside Tint + Start/End Brackets */}
                <div
                  className="ecomotion-work-area"
                  data-testid="ecomotion-work-area-bar"
                  style={{
                    left: `${workStartPct}%`,
                    width: `${Math.max(1, workEndPct - workStartPct)}%`,
                  }}
                  title={`Work Area: ${Math.round(workStartMs)}→${Math.round(workEndMs)}ms (Press B / N to set · Double-click to reset)`}
                  onDoubleClick={(event) => {
                    event.stopPropagation();
                    store.setMotionClipWorkArea(targetNodeId, null, activeClip.id);
                  }}
                />
                {workStartPct > 0.2 ? (
                  <div
                    className="ecomotion-work-outside is-before"
                    style={{ left: 0, width: `${workStartPct}%` }}
                    aria-hidden="true"
                  />
                ) : null}
                {workEndPct < 99.8 ? (
                  <div
                    className="ecomotion-work-outside"
                    style={{ left: `${workEndPct}%` }}
                    aria-hidden="true"
                  />
                ) : null}
                <div
                  className="ecomotion-work-start-handle"
                  data-testid="ecomotion-work-start-handle"
                  style={{ left: `${workStartPct}%` }}
                  title={`Work Area Start (${Math.round(workStartMs)}ms) · Drag or press B`}
                  onPointerDown={(event) => {
                    event.stopPropagation();
                    event.preventDefault();
                    const snapMax = rulerMaxMs;
                    setFrozenRulerMaxMs(snapMax);
                    draggingWorkStartRef.current = {
                      startX: event.clientX,
                      frozenRulerMaxMs: snapMax,
                      origEndMs: workEndMs,
                      moved: false,
                    };
                    setDragBadge({ ms: workStartMs, pct: workStartPct });
                  }}
                />
                <div
                  className="ecomotion-work-end-handle"
                  data-testid="ecomotion-work-end-handle"
                  style={{ left: `${workEndPct}%` }}
                  title={`Work Area End (${Math.round(workEndMs)}ms / Clip ${Math.round(durationMs)}ms) · Drag to trim Work Area or extend Clip · Press N`}
                  onPointerDown={(event) => {
                    event.stopPropagation();
                    event.preventDefault();
                    const snapMax = rulerMaxMs;
                    setFrozenRulerMaxMs(snapMax);
                    draggingWorkEndRef.current = {
                      startX: event.clientX,
                      frozenRulerMaxMs: snapMax,
                      origDurationMs: durationMs,
                      origWorkStartMs: workStartMs,
                      moved: false,
                    };
                    setDragBadge({ ms: workEndMs, pct: workEndPct });
                  }}
                />
                {rulerTicks.map((ms, idx) => {
                  const leftPct = (ms / rulerMaxMs) * 100;
                  const isLast = idx === rulerTicks.length - 1 || leftPct >= 92;
                  return (
                    <div
                      key={ms}
                      className={`ecomotion-ruler-tick${isLast ? ' is-last' : ''}`}
                      style={{ left: `${leftPct}%` }}
                    >
                      <span>{ms}ms</span>
                    </div>
                  );
                })}
                {dragBadge !== null ? (
                  <div
                    className="ecomotion-drag-tooltip"
                    style={{ left: `${dragBadge.pct}%` }}
                    aria-live="polite"
                  >
                    {Math.round(dragBadge.ms)}ms
                  </div>
                ) : null}
                {activePresetDrag?.dropTarget !== null &&
                activePresetDrag?.dropTarget !== undefined &&
                (activePresetDrag.dropTarget.zone === 'timeline-layer' ||
                  activePresetDrag.dropTarget.zone === 'timeline-empty') ? (
                  <div
                    className="ecomotion-drop-ruler-marker"
                    style={{
                      left: `${Math.min(100, (activePresetDrag.dropTarget.startMs / rulerMaxMs) * 100)}%`,
                    }}
                    aria-hidden="true"
                  >
                    <span className="ecomotion-drop-ruler-cap">
                      {activePresetDrag.dropTarget.startMs}ms
                    </span>
                  </div>
                ) : null}
                {(activeClip.markers ?? []).map((marker) => {
                  const leftPct = Math.max(0, Math.min(100, (marker.timeMs / rulerMaxMs) * 100));
                  return (
                    <div
                      key={marker.id}
                      className="ecomotion-ruler-marker"
                      data-testid="ecomotion-ruler-marker"
                      style={{ left: `${leftPct}%` }}
                      onPointerDown={(event) => event.stopPropagation()}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        store.removeMotionMarker(targetNodeId, marker.id, activeClip.id);
                      }}
                    >
                      <button
                        type="button"
                        className="ecomotion-marker-pin"
                        title={`${marker.label} @ ${Math.round(marker.timeMs)}ms · Click to jump · Right-click to remove`}
                        onClick={() => onPlayheadChange(marker.timeMs)}
                      >
                        <span>{marker.label}</span>
                      </button>
                      <button
                        type="button"
                        className="ecomotion-marker-remove"
                        aria-label={`Remove marker ${marker.label}`}
                        title="Remove marker"
                        onClick={() =>
                          store.removeMotionMarker(targetNodeId, marker.id, activeClip.id)
                        }
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
                <div
                  className="ecomotion-playhead-handle"
                  data-testid="ecomotion-playhead-handle"
                  style={{ left: 'var(--em-playhead-pct, 0%)' }}
                  title={`Drag playhead (${Math.round(playheadMs)}ms)`}
                  onPointerDown={(event) => {
                    event.stopPropagation();
                    startScrub(event);
                  }}
                >
                  <span ref={playheadCapRef} className="ecomotion-playhead-cap">
                    {formatCompactTimecode(playheadMs)}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Scrollable Tracks Area (with Marquee Box Selection) */}
          <div className="ecomotion-tracks-scroll" ref={tracksScrollRef}>
            {marqueeBox !== null ? (
              <div
                className="ecomotion-marquee-box"
                data-testid="ecomotion-marquee-box"
                style={{
                  left: `${marqueeBox.left}px`,
                  top: `${marqueeBox.top}px`,
                  width: `${marqueeBox.width}px`,
                  height: `${marqueeBox.height}px`,
                }}
                aria-hidden="true"
              />
            ) : null}
            {filteredGroups.length === 0 ? (
              activePresetDrag?.dropTarget?.zone === 'timeline-empty' ? (
                (() => {
                  const dt = activePresetDrag.dropTarget;
                  const presetDef = getMotionPreset(activePresetDrag.presetId);
                  const startPct = Math.max(0, Math.min(100, (dt.startMs / rulerMaxMs) * 100));
                  const endPct = Math.max(startPct + 2, Math.min(100, (dt.endMs / rulerMaxMs) * 100));
                  return (
                    <div
                      className="ecomotion-node-group is-preset-drop-target is-ghost-preview"
                      data-testid="em-timeline-drop-ghost-row"
                    >
                      <div className="ecomotion-row is-layer is-selected">
                        <div className="ecomotion-row-label">
                          <span className="ecomotion-ghost-dot" aria-hidden="true" />
                          <span className="ecomotion-layer-name">{dt.layerName}</span>
                          <span className="ecomotion-channel-count">+</span>
                        </div>
                        <div className="ecomotion-row-lane-wrap">
                          <div className="ecomotion-row-lane">
                            {rulerTicks.map((ms) => (
                              <span
                                key={`gl-ghost-${ms}`}
                                className="ecomotion-lane-gridline"
                                style={{ left: `${(ms / rulerMaxMs) * 100}%` }}
                                aria-hidden="true"
                              />
                            ))}
                            <div
                              className="ecomotion-drop-ghost-bar"
                              data-testid="em-timeline-drop-ghost"
                              style={{
                                left: `${startPct}%`,
                                width: `${Math.max(4, endPct - startPct)}%`,
                              }}
                            >
                              <span className="ecomotion-drop-ghost-title">{presetDef.label}</span>
                              <span className="ecomotion-drop-ghost-time">
                                {dt.startMs}→{dt.endMs}ms
                              </span>
                              {dt.extendedClipDurationMs !== null ? (
                                <span className="ecomotion-drop-ghost-ext">
                                  → {dt.extendedClipDurationMs}ms
                                </span>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })()
              ) : selectedOnly ? (
                <div className="ecomotion-tracks-empty" data-testid="ecomotion-selected-only-empty">
                  <div className="ecomotion-ret-empty">
                    <p>
                      {activeSelectionNodeId !== null ? (
                        <>
                          <strong>{doc.nodes[activeSelectionNodeId]?.name ?? 'Selected layer'}</strong>{' '}
                          has no motion clips or keyframes yet. Drop a <strong>Motion Preset</strong>{' '}
                          or add a keyframe to animate it.
                        </>
                      ) : (
                        <>Select a layer on stage to view or animate its isolated timeline.</>
                      )}
                    </p>
                    {groupedTracks.length > 0 ? (
                      <button
                        type="button"
                        className="ecomotion-mini-btn"
                        data-testid="ecomotion-show-all-layers-btn"
                        onClick={() => setSelectedOnly(false)}
                      >
                        Show All Layers ({groupedTracks.length})
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : (
                <div className="ecomotion-tracks-empty">
                  {track === 'reverse' ? (
                    <div className="ecomotion-ret-empty">
                      <p>
                        <strong>Custom Return track is empty.</strong> By default, Toggle/Hover/Press
                        reverses your <strong>Fwd</strong> track automatically.
                      </p>
                      {((activeClip.channelTracks ?? []).some(
                        (tr) => doc.nodes[tr.nodeId] !== undefined,
                      ) ||
                        (activeClip.presetBlocks ?? []).some(
                          (b) => doc.nodes[b.nodeId] !== undefined,
                        )) &&
                      targetNodeId !== null ? (
                        <button
                          type="button"
                          className="ecomotion-mini-btn"
                          data-testid="ecomotion-mirror-ret-btn"
                          onClick={() =>
                            store.mirrorForwardToReverseMotionTrack(targetNodeId, activeClip.id)
                          }
                        >
                          Copy from Forward (Reversed)
                        </button>
                      ) : null}
                    </div>
                  ) : (
                    <p>
                      Select a layer on stage, drag a <strong>Motion Preset</strong> onto this
                      timeline, or click any property diamond to start animating.
                    </p>
                  )}
                </div>
              )
            ) : (
              <>
                {filteredGroups.map((group) => {
                  const isExpanded = group.hasAnimation
                    ? collapsedNodes[group.nodeId] !== true
                    : expandedNodes[group.nodeId] === true;
                  const isCollapsed = !isExpanded;
                  const isLayerSelected = selection.includes(group.nodeId);
                  const isPresetTargetGroup =
                    activePresetDrag?.dropTarget?.zone === 'timeline-layer' &&
                    activePresetDrag.dropTarget.layerNodeId === group.nodeId;
                  const presetLanes = packPresetBlockLanes(group.presetBlocks);
                  const bar = group.bar;
                  const displayBarOutMs = Math.min(durationMs, bar.outMs);
                  const displayBarInMs = Math.min(displayBarOutMs, bar.inMs);
                  const barLeftPct = Math.max(0, Math.min(100, (displayBarInMs / rulerMaxMs) * 100));
                  const barWidthPct = Math.max(
                    1.5,
                    Math.min(100 - barLeftPct, ((displayBarOutMs - displayBarInMs) / rulerMaxMs) * 100),
                  );
                  const liveNode = evaluatedNodes?.[group.nodeId] ?? group.node;

                  // Determine which property rows to show when expanded (animated channels + optional AE filter/core rows)
                  const existingChannelMap = new Map<MotionPropertyChannel, MotionChannelTrack>();
                  for (const tr of group.tracks) {
                    existingChannelMap.set(tr.channel, tr);
                  }
                  const visiblePropertyRows: {
                    readonly channel: MotionPropertyChannel;
                    readonly track: MotionChannelTrack | undefined;
                  }[] = [];
                  const showAllCoreForLayer =
                    !group.hasAnimation || showAllPropsNodes[group.nodeId] === true;
                  if (aePropFilter !== 'all') {
                    const allowed = AE_FILTER_CHANNELS[aePropFilter];
                    for (const ch of allowed) {
                      if (extractChannelValue(group.node, ch) === null) continue;
                      visiblePropertyRows.push({ channel: ch, track: existingChannelMap.get(ch) });
                    }
                  } else if (animatedOnly || !showAllCoreForLayer) {
                    // Clean AE default for animated layers: only show actually animated channels
                    // (plus Motion FX preset lane above) so dropping a preset never floods 6 empty rows!
                    for (const tr of group.tracks) {
                      visiblePropertyRows.push({ channel: tr.channel, track: tr });
                    }
                  } else {
                    const added = new Set<MotionPropertyChannel>();
                    for (const ch of CORE_AE_CHANNELS) {
                      if (extractChannelValue(group.node, ch) === null) continue;
                      added.add(ch);
                      visiblePropertyRows.push({ channel: ch, track: existingChannelMap.get(ch) });
                    }
                    for (const tr of group.tracks) {
                      if (added.has(tr.channel)) continue;
                      added.add(tr.channel);
                      visiblePropertyRows.push({ channel: tr.channel, track: tr });
                    }
                  }

                  const toggleLayerExpand = () => {
                    if (group.hasAnimation) {
                      const nextCollapsed = !isCollapsed;
                      setCollapsedNodes((prev) => ({
                        ...prev,
                        [group.nodeId]: nextCollapsed,
                      }));
                      if (nextCollapsed) {
                        setShowAllPropsNodes((prev) => ({
                          ...prev,
                          [group.nodeId]: false,
                        }));
                      }
                    } else {
                      const nextExpanded = !isExpanded;
                      setExpandedNodes((prev) => ({
                        ...prev,
                        [group.nodeId]: nextExpanded,
                      }));
                      // Keep sibling Transform properties visible while arming Stopwatches on a manually expanded layer
                      setShowAllPropsNodes((prev) => ({
                        ...prev,
                        [group.nodeId]: nextExpanded,
                      }));
                    }
                  };

                  const beginLayerBarDrag = (
                    event: React.PointerEvent,
                    mode: 'move' | 'trim-in' | 'trim-out',
                  ) => {
                    if (event.button !== 0 || bar.locked) return;
                    event.stopPropagation();
                    event.preventDefault();
                    onSelectNodes([group.nodeId]);
                    const snapMax = rulerMaxMs;
                    setFrozenRulerMaxMs(snapMax);
                    const keyframeTimes: Record<string, number> = {};
                    for (const tr of group.tracks) {
                      for (const kf of tr.keyframes) {
                        keyframeTimes[kf.id] = kf.timeMs;
                      }
                    }
                    const presetRanges: Record<
                      string,
                      { readonly startMs: number; readonly endMs: number }
                    > = {};
                    for (const blk of group.presetBlocks) {
                      presetRanges[blk.id] = { startMs: blk.startMs, endMs: blk.endMs };
                    }
                    draggingLayerBarRef.current = {
                      mode,
                      nodeId: group.nodeId,
                      startX: event.clientX,
                      origInMs: bar.inMs,
                      origOutMs: bar.outMs,
                      frozenRulerMaxMs: snapMax,
                      keyframeTimes,
                      presetRanges,
                      moved: false,
                      txOpen: false,
                    };
                    const badgeMs = mode === 'trim-out' ? bar.outMs : bar.inMs;
                    setDragBadge({
                      ms: badgeMs,
                      pct: Math.max(0, Math.min(100, (badgeMs / snapMax) * 100)),
                    });
                  };

                  // Group layer keyframes into time buckets (within 5ms) for interactive summary diamonds
                  const summaryBuckets: {
                    readonly timeMs: number;
                    readonly refs: SelectedKfRef[];
                  }[] = [];
                  for (const tr of group.tracks) {
                    for (const kf of tr.keyframes) {
                      const bucket = summaryBuckets.find((b) => Math.abs(b.timeMs - kf.timeMs) <= 5);
                      if (bucket !== undefined) {
                        bucket.refs.push({ trackId: tr.id, keyframeId: kf.id });
                      } else {
                        summaryBuckets.push({
                          timeMs: kf.timeMs,
                          refs: [{ trackId: tr.id, keyframeId: kf.id }],
                        });
                      }
                    }
                  }
                  const startLaneMarquee = (event: React.PointerEvent) => {
                    if (event.button !== 0) return;
                    marqueeRef.current = {
                      startClientX: event.clientX,
                      startClientY: event.clientY,
                      additive: event.shiftKey || event.metaKey || event.ctrlKey,
                      baseSelection: validSelectedKfs,
                      moved: false,
                    };
                  };
                  return (
                    <div
                      key={group.nodeId}
                      data-em-drop-node-id={group.nodeId}
                      className={`ecomotion-node-group${
                        isPresetTargetGroup ? ' is-preset-drop-target' : ''
                      }${bar.hidden ? ' is-layer-hidden' : ''}${bar.locked ? ' is-layer-locked' : ''}`}
                    >
                      {/* Unified After Effects Layer Row + Layer In/Out Bar */}
                      <div
                        className={`ecomotion-row is-layer${isLayerSelected ? ' is-selected' : ''}`}
                      >
                        <div
                          className="ecomotion-row-label"
                          style={{ paddingLeft: `${8 + Math.min(group.depth, 4) * 10}px` }}
                        >
                          <button
                            type="button"
                            className={`em-layer-color-tag is-tag-${bar.colorTag}`}
                            data-testid={`em-layer-color-${group.nodeId}`}
                            aria-label={`Cycle label color for ${group.node.name}`}
                            title={`Label color: ${bar.colorTag} (click to cycle)`}
                            onClick={(event) => {
                              event.stopPropagation();
                              const idx = MOTION_LAYER_COLOR_TAGS.indexOf(bar.colorTag);
                              const nextTag =
                                MOTION_LAYER_COLOR_TAGS[(idx + 1) % MOTION_LAYER_COLOR_TAGS.length] ??
                                'cobalt';
                              store.setMotionLayerBar(
                                targetNodeId,
                                group.nodeId,
                                { colorTag: nextTag },
                                activeClip.id,
                              );
                            }}
                          />
                          <button
                            type="button"
                            className="ecomotion-chevron-btn"
                            aria-label={
                              isCollapsed ? `Expand ${group.node.name}` : `Collapse ${group.node.name}`
                            }
                            aria-expanded={!isCollapsed}
                            onClick={toggleLayerExpand}
                          >
                            <ChevronIcon size={12} open={!isCollapsed} />
                          </button>
                          <button
                            type="button"
                            className="ecomotion-layer-name"
                            onClick={(event) => {
                              if (event.shiftKey || event.metaKey || event.ctrlKey) {
                                const exists = selection.includes(group.nodeId);
                                onSelectNodes(
                                  exists
                                    ? selection.filter((id) => id !== group.nodeId)
                                    : [...selection, group.nodeId],
                                );
                              } else {
                                onSelectNodes([group.nodeId]);
                              }
                              setFocusedTrackId(null);
                            }}
                          >
                            {group.node.name}
                          </button>
                          <div className="em-layer-switches" role="group" aria-label="Layer switches">
                            {group.hasAnimation ? (
                              <button
                                type="button"
                                className={`em-switch-btn is-props-toggle${
                                  showAllPropsNodes[group.nodeId] === true ? ' is-active' : ''
                                }`}
                                data-testid={`em-layer-props-${group.nodeId}`}
                                aria-label={
                                  showAllPropsNodes[group.nodeId] === true
                                    ? `Show animated properties only for ${group.node.name}`
                                    : `Show all transform properties for ${group.node.name}`
                                }
                                aria-pressed={showAllPropsNodes[group.nodeId] === true}
                                title={
                                  showAllPropsNodes[group.nodeId] === true
                                    ? 'Showing all Transform rows (click to compact to animated only)'
                                    : 'Reveal all Transform properties (X, Y, W, H, Rot, Opacity)'
                                }
                                onClick={(event) => {
                                  event.stopPropagation();
                                  const next = showAllPropsNodes[group.nodeId] !== true;
                                  setShowAllPropsNodes((prev) => ({
                                    ...prev,
                                    [group.nodeId]: next,
                                  }));
                                  if (next) {
                                    setCollapsedNodes((prev) => ({
                                      ...prev,
                                      [group.nodeId]: false,
                                    }));
                                  }
                                }}
                              >
                                {showAllPropsNodes[group.nodeId] === true ? '−' : '+'}
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className={`em-switch-btn${bar.hidden ? ' is-muted' : ''}`}
                              data-testid={`em-layer-eye-${group.nodeId}`}
                              aria-label={bar.hidden ? `Show ${group.node.name}` : `Hide ${group.node.name}`}
                              aria-pressed={!bar.hidden}
                              title={bar.hidden ? 'Layer hidden in clip (click to show)' : 'Hide layer in clip'}
                              onClick={(event) => {
                                event.stopPropagation();
                                store.setMotionLayerBar(
                                  targetNodeId,
                                  group.nodeId,
                                  { hidden: !bar.hidden },
                                  activeClip.id,
                                );
                              }}
                            >
                              <EyeVisibleIcon size={12} muted={bar.hidden} />
                            </button>
                            <button
                              type="button"
                              className={`em-switch-btn${bar.solo ? ' is-solo' : ''}`}
                              data-testid={`em-layer-solo-${group.nodeId}`}
                              aria-label={bar.solo ? `Unsolo ${group.node.name}` : `Solo ${group.node.name}`}
                              aria-pressed={bar.solo}
                              title={bar.solo ? 'Solo ON' : 'Solo layer'}
                              onClick={(event) => {
                                event.stopPropagation();
                                store.setMotionLayerBar(
                                  targetNodeId,
                                  group.nodeId,
                                  { solo: !bar.solo },
                                  activeClip.id,
                                );
                              }}
                            >
                              <SoloIcon size={11} active={bar.solo} />
                            </button>
                            <button
                              type="button"
                              className={`em-switch-btn${bar.locked ? ' is-locked' : ''}`}
                              data-testid={`em-layer-lock-${group.nodeId}`}
                              aria-label={bar.locked ? `Unlock ${group.node.name}` : `Lock ${group.node.name}`}
                              aria-pressed={bar.locked}
                              title={bar.locked ? 'Layer timing locked' : 'Lock layer timing'}
                              onClick={(event) => {
                                event.stopPropagation();
                                store.setMotionLayerBar(
                                  targetNodeId,
                                  group.nodeId,
                                  { locked: !bar.locked },
                                  activeClip.id,
                                );
                              }}
                            >
                              <LockSmallIcon size={11} locked={bar.locked} />
                            </button>
                          </div>
                        </div>

                        <div className="ecomotion-row-lane-wrap">
                          <div className="ecomotion-row-lane" onPointerDown={startLaneMarquee}>
                            {rulerTicks.map((ms) => (
                              <span
                                key={`gl-${ms}`}
                                className="ecomotion-lane-gridline"
                                style={{ left: `${(ms / rulerMaxMs) * 100}%` }}
                                aria-hidden="true"
                              />
                            ))}
                            {/* After Effects Layer In/Out Bar (slide whole layer or trim In/Out points) */}
                            <div
                              className={`em-layer-bar is-tag-${bar.colorTag}${
                                isLayerSelected ? ' is-selected' : ''
                              }${bar.locked ? ' is-locked' : ''}${bar.hidden ? ' is-hidden' : ''}`}
                              data-testid={`em-layer-bar-${group.nodeId}`}
                              style={{ left: `${barLeftPct}%`, width: `${barWidthPct}%` }}
                              title={`${group.node.name} (${bar.inMs}→${bar.outMs}ms) · Drag bar to slide layer + keyframes · Drag edges to trim In/Out`}
                              onPointerDown={(event) => beginLayerBarDrag(event, 'move')}
                            >
                              <span
                                className="em-layer-bar-handle is-in"
                                data-testid={`em-layer-bar-in-${group.nodeId}`}
                                title="Drag to trim Layer In point"
                                onPointerDown={(event) => beginLayerBarDrag(event, 'trim-in')}
                              />
                              <span className="em-layer-bar-label">
                                {bar.inMs > 0 || bar.outMs < durationMs
                                  ? `${bar.inMs}–${bar.outMs}ms`
                                  : ''}
                              </span>
                              <span
                                className="em-layer-bar-handle is-out"
                                data-testid={`em-layer-bar-out-${group.nodeId}`}
                                title="Drag to trim Layer Out point"
                                onPointerDown={(event) => beginLayerBarDrag(event, 'trim-out')}
                              />
                            </div>

                            <div
                              className="ecomotion-playhead-line"
                              style={{ left: 'var(--em-playhead-pct, 0%)' }}
                            />
                            {workStartPct > 0.2 ? (
                              <div
                                className="ecomotion-work-outside is-lane is-before"
                                style={{ left: 0, width: `${workStartPct}%` }}
                                aria-hidden="true"
                              />
                            ) : null}
                            {workEndPct < 99.8 ? (
                              <div
                                className="ecomotion-work-outside is-lane"
                                style={{ left: `${workEndPct}%` }}
                                aria-hidden="true"
                              />
                            ) : null}
                            {isPresetTargetGroup &&
                            activePresetDrag?.dropTarget !== null &&
                            activePresetDrag?.dropTarget !== undefined ? (
                              (() => {
                                const dt = activePresetDrag.dropTarget;
                                const presetDef = getMotionPreset(activePresetDrag.presetId);
                                const startPct = Math.max(0, Math.min(100, (dt.startMs / rulerMaxMs) * 100));
                                const endPct = Math.max(
                                  startPct + 2,
                                  Math.min(100, (dt.endMs / rulerMaxMs) * 100),
                                );
                                return (
                                  <div
                                    className="ecomotion-drop-ghost-bar"
                                    data-testid="em-timeline-drop-ghost"
                                    style={{
                                      left: `${startPct}%`,
                                      width: `${Math.max(4, endPct - startPct)}%`,
                                    }}
                                  >
                                    <span className="ecomotion-drop-ghost-title">{presetDef.label}</span>
                                    <span className="ecomotion-drop-ghost-time">
                                      {dt.startMs}→{dt.endMs}ms
                                    </span>
                                    {dt.extendedClipDurationMs !== null ? (
                                      <span className="ecomotion-drop-ghost-ext">
                                        → {dt.extendedClipDurationMs}ms
                                      </span>
                                    ) : null}
                                  </div>
                                );
                              })()
                            ) : null}
                            {summaryBuckets.map((bucket) => {
                              const allSelected =
                                bucket.refs.length > 0 &&
                                bucket.refs.every((r) =>
                                  selectedKfSet.has(kfKey(r.trackId, r.keyframeId)),
                                );
                              return (
                                <button
                                  key={`sum-${group.nodeId}-${bucket.timeMs}`}
                                  type="button"
                                  className={`ecomotion-summary-dot${allSelected ? ' is-selected' : ''}`}
                                  style={{ left: `${(bucket.timeMs / rulerMaxMs) * 100}%` }}
                                  aria-label={`Select all ${group.node.name} keyframes at ${bucket.timeMs}ms`}
                                  title={`${group.node.name} · ${bucket.refs.length} keyframe${bucket.refs.length > 1 ? 's' : ''} @ ${bucket.timeMs}ms · Drag to retime · Alt+Drag to time-stretch`}
                                  onPointerDown={(event) => {
                                    event.stopPropagation();
                                    const additive =
                                      event.shiftKey || event.metaKey || event.ctrlKey;
                                    let nextSelection: SelectedKfRef[];
                                    if (additive) {
                                      const bucketKeySet = new Set(
                                        bucket.refs.map((r) => kfKey(r.trackId, r.keyframeId)),
                                      );
                                      if (allSelected) {
                                        nextSelection = validSelectedKfs.filter(
                                          (k) => !bucketKeySet.has(kfKey(k.trackId, k.keyframeId)),
                                        );
                                        setSelectedKfs(nextSelection);
                                        return;
                                      }
                                      const existingSet = new Set(
                                        validSelectedKfs.map((k) => kfKey(k.trackId, k.keyframeId)),
                                      );
                                      nextSelection = [
                                        ...validSelectedKfs,
                                        ...bucket.refs.filter(
                                          (r) => !existingSet.has(kfKey(r.trackId, r.keyframeId)),
                                        ),
                                      ];
                                    } else if (allSelected && validSelectedKfs.length > bucket.refs.length) {
                                      nextSelection = [...validSelectedKfs];
                                    } else {
                                      nextSelection = [...bucket.refs];
                                    }
                                    setSelectedKfs(nextSelection);
                                    onPlayheadChange(bucket.timeMs);
                                    const baseTimes: Record<string, number> = {};
                                    for (const item of nextSelection) {
                                      const tr = channelTracks.find((t) => t.id === item.trackId);
                                      const kf = tr?.keyframes.find((k) => k.id === item.keyframeId);
                                      if (kf !== undefined) {
                                        baseTimes[kfKey(item.trackId, item.keyframeId)] = kf.timeMs;
                                      }
                                    }
                                    draggingKfsRef.current = {
                                      startX: event.clientX,
                                      startMs: clientXToMs(event.clientX, event.shiftKey ? 50 : 10),
                                      anchorBaseMs: bucket.timeMs,
                                      baseTimes,
                                      moved: false,
                                    };
                                    setDragBadge({
                                      ms: bucket.timeMs,
                                      pct: (bucket.timeMs / rulerMaxMs) * 100,
                                    });
                                  }}
                                />
                              );
                            })}
                            {isCollapsed
                              ? group.presetBlocks.map((blk) => {
                                  const def = getMotionPreset(blk.presetId);
                                  const leftPct = Math.max(0, Math.min(100, (blk.startMs / rulerMaxMs) * 100));
                                  const widthPct = Math.max(
                                    2,
                                    Math.min(100 - leftPct, ((blk.endMs - blk.startMs) / rulerMaxMs) * 100),
                                  );
                                  return (
                                    <span
                                      key={`mini-${blk.id}`}
                                      className={`em-preset-summary-bar is-cat-${def.category}${
                                        blk.muted ? ' is-muted' : ''
                                      }`}
                                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                                      title={`${def.label} (${blk.startMs}→${blk.endMs}ms)`}
                                    />
                                  );
                                })
                              : null}
                          </div>
                        </div>
                      </div>

                      {/* DaVinci Resolve-Style First-Class Preset Clip Lanes */}
                      {!isCollapsed
                        ? presetLanes.map((laneBlocks, laneIdx) => (
                            <div
                              key={`preset-lane-${group.nodeId}-${laneIdx}`}
                              className="ecomotion-row is-preset-lane"
                              data-testid={`preset-lane-${group.nodeId}-${laneIdx}`}
                            >
                              <div
                                className="ecomotion-row-label is-indented is-preset-lane-label"
                                onClick={() => onSelectNodes([group.nodeId])}
                              >
                                <span className="em-preset-lane-tag" aria-hidden="true">
                                  FX
                                </span>
                                <span className="ecomotion-channel-name">
                                  {laneIdx === 0 ? 'Motion FX' : `Motion FX ${laneIdx + 1}`}
                                </span>
                              </div>
                              <div className="ecomotion-row-lane-wrap">
                                <div className="ecomotion-row-lane" onPointerDown={startLaneMarquee}>
                                  {rulerTicks.map((ms) => (
                                    <span
                                      key={`gl-p-${ms}`}
                                      className="ecomotion-lane-gridline"
                                      style={{ left: `${(ms / rulerMaxMs) * 100}%` }}
                                      aria-hidden="true"
                                    />
                                  ))}
                                  <div
                                    className="ecomotion-playhead-line"
                                    style={{ left: 'var(--em-playhead-pct, 0%)' }}
                                  />
                                  {workStartPct > 0.2 ? (
                                    <div
                                      className="ecomotion-work-outside is-lane is-before"
                                      style={{ left: 0, width: `${workStartPct}%` }}
                                      aria-hidden="true"
                                    />
                                  ) : null}
                                  {workEndPct < 99.8 ? (
                                    <div
                                      className="ecomotion-work-outside is-lane"
                                      style={{ left: `${workEndPct}%` }}
                                      aria-hidden="true"
                                    />
                                  ) : null}
                                  {laneBlocks.map((blk) => {
                                    const def = getMotionPreset(blk.presetId);
                                    const isSel = validSelectedPresetBlock?.id === blk.id;
                                    const isSpr = blk.easing === 'spring' || blk.spring !== undefined;
                                    const leftPct = Math.max(
                                      0,
                                      Math.min(100, (blk.startMs / rulerMaxMs) * 100),
                                    );
                                    const widthPct = Math.max(
                                      4,
                                      Math.min(
                                        100 - leftPct,
                                        ((blk.endMs - blk.startMs) / rulerMaxMs) * 100,
                                      ),
                                    );
                                    const durMs = blk.endMs - blk.startMs;
                                    const beginBlockDrag = (
                                      event: React.PointerEvent,
                                      mode: 'move' | 'trim-left' | 'trim-right',
                                    ) => {
                                      if (event.button !== 0 || bar.locked) return;
                                      event.stopPropagation();
                                      event.preventDefault();
                                      setSelectedPresetBlockId(blk.id);
                                      setSelectedKfs([]);
                                      onSelectNodes([group.nodeId]);
                                      const snapMax = rulerMaxMs;
                                      setFrozenRulerMaxMs(snapMax);
                                      draggingPresetBlockRef.current = {
                                        mode,
                                        blockId: blk.id,
                                        startX: event.clientX,
                                        origStartMs: blk.startMs,
                                        origEndMs: blk.endMs,
                                        frozenRulerMaxMs: snapMax,
                                        moved: false,
                                        txOpen: false,
                                      };
                                      const badgeMs = mode === 'trim-right' ? blk.endMs : blk.startMs;
                                      setDragBadge({
                                        ms: badgeMs,
                                        pct: Math.max(0, Math.min(100, (badgeMs / snapMax) * 100)),
                                      });
                                    };
                                    return (
                                      <div
                                        key={blk.id}
                                        className={`em-preset-clip is-cat-${def.category}${
                                          isSel ? ' is-selected' : ''
                                        }${blk.muted ? ' is-muted' : ''}`}
                                        data-testid={`em-preset-block-${blk.presetId}`}
                                        data-preset-block-id={blk.id}
                                        style={{
                                          left: `${leftPct}%`,
                                          width: `${widthPct}%`,
                                        }}
                                        role="button"
                                        tabIndex={0}
                                        aria-pressed={isSel}
                                        aria-label={`${def.label} preset clip on ${group.node.name} from ${blk.startMs}ms to ${blk.endMs}ms`}
                                        title={`${def.label} (${blk.startMs}→${blk.endMs}ms · ${durMs}ms) · Drag to slide · Edges to trim · Double-click for Graph`}
                                        onPointerDown={(event) => beginBlockDrag(event, 'move')}
                                        onDoubleClick={(event) => {
                                          event.stopPropagation();
                                          setSelectedPresetBlockId(blk.id);
                                          setSelectedKfs([]);
                                          onSelectNodes([group.nodeId]);
                                          onViewModeChange('graph');
                                        }}
                                        onKeyDown={(event) => {
                                          if (event.key === 'Enter' || event.key === ' ') {
                                            event.preventDefault();
                                            setSelectedPresetBlockId(blk.id);
                                            setSelectedKfs([]);
                                            onSelectNodes([group.nodeId]);
                                            if (event.key === 'Enter') onViewModeChange('graph');
                                          }
                                        }}
                                      >
                                        <span
                                          className="em-preset-trim-handle is-left"
                                          data-testid="em-preset-block-trim-left"
                                          aria-label={`Trim ${def.label} start`}
                                          title="Drag to trim start time"
                                          onPointerDown={(event) => beginBlockDrag(event, 'trim-left')}
                                        />
                                        <span className="em-preset-clip-glyph" aria-hidden="true">
                                          <PresetGlyph id={blk.presetId} size={11} />
                                        </span>
                                        {blk.presetId === 'pulse-glow' ? (
                                          <span
                                            className="em-preset-clip-color-dot"
                                            style={{
                                              background:
                                                blk.params?.glowColor ??
                                                group.node.effects?.dropShadow?.color ??
                                                '#7C3AED',
                                            }}
                                            aria-hidden="true"
                                          />
                                        ) : null}
                                        <span className="em-preset-clip-label">{def.label}</span>
                                        {isSpr ? (
                                          <span className="em-preset-clip-badge">Spr</span>
                                        ) : null}
                                        <span className="em-preset-clip-dur">{durMs}ms</span>
                                        <span
                                          className="em-preset-trim-handle is-right"
                                          data-testid="em-preset-block-trim-right"
                                          aria-label={`Trim ${def.label} end`}
                                          title="Drag to trim end time"
                                          onPointerDown={(event) => beginBlockDrag(event, 'trim-right')}
                                        />
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            </div>
                          ))
                        : null}

                      {/* Individual After Effects Property Rows: Stopwatch + Label + < ◇ > + Inline Scrub Value */}
                      {!isCollapsed
                        ? visiblePropertyRows.map(({ channel, track: chTrack }) => {
                            const isAnimated = chTrack !== undefined;
                            const hasKfAtPlayhead =
                              chTrack !== undefined &&
                              chTrack.keyframes.some((k) => Math.abs(k.timeMs - playheadMs) <= 8);
                            const isFocusedTrack =
                              chTrack !== undefined && focusedTrackId === chTrack.id;
                            const hasPrevKf =
                              chTrack !== undefined &&
                              chTrack.keyframes.some((k) => k.timeMs < playheadMs - 2);
                            const hasNextKf =
                              chTrack !== undefined &&
                              chTrack.keyframes.some((k) => k.timeMs > playheadMs + 2);
                            const liveValue = extractChannelValue(liveNode, channel);
                            return (
                              <div
                                key={`${group.nodeId}-${channel}`}
                                className={`ecomotion-row is-channel${
                                  chTrack?.muted ? ' is-muted' : ''
                                }${isFocusedTrack ? ' is-focused' : ''}${
                                  !isAnimated ? ' is-static-prop' : ''
                                }`}
                                data-testid={`channel-row-${channel}`}
                              >
                                <div
                                  className="ecomotion-row-label is-indented"
                                  onClick={() => {
                                    onSelectNodes([group.nodeId]);
                                    if (chTrack !== undefined) {
                                      setFocusedTrackId((prev) =>
                                        prev === chTrack.id ? null : chTrack.id,
                                      );
                                    }
                                  }}
                                >
                                  <button
                                    type="button"
                                    className={`em-stopwatch-btn${isAnimated ? ' is-armed' : ''}`}
                                    data-testid={`em-stopwatch-${group.nodeId}-${channel}`}
                                    aria-label={
                                      isAnimated
                                        ? `Disable ${MOTION_CHANNEL_LABELS[channel]} animation`
                                        : `Animate ${MOTION_CHANNEL_LABELS[channel]}`
                                    }
                                    aria-pressed={isAnimated}
                                    title={
                                      isAnimated
                                        ? `Stopwatch ON — click to remove all ${MOTION_CHANNEL_LABELS[channel]} keyframes`
                                        : `Click Stopwatch to keyframe ${MOTION_CHANNEL_LABELS[channel]} at ${Math.round(playheadMs)}ms`
                                    }
                                    disabled={bar.locked}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      handleToggleStopwatch(group.nodeId, channel);
                                    }}
                                  >
                                    <StopwatchIcon size={12} armed={isAnimated} />
                                  </button>
                                  <span className="ecomotion-channel-name">
                                    {SHORT_CHANNEL_LABELS[channel]}
                                  </span>
                                  <div className="em-kf-nav-cluster">
                                    <button
                                      type="button"
                                      className="em-kf-step-btn"
                                      disabled={!hasPrevKf}
                                      aria-label={`Previous ${MOTION_CHANNEL_LABELS[channel]} keyframe`}
                                      title="Previous keyframe on this property"
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        if (chTrack !== undefined) handleStepChannelKeyframe(chTrack, -1);
                                      }}
                                    >
                                      <StepArrowIcon size={9} dir="prev" />
                                    </button>
                                    <button
                                      type="button"
                                      className={`ecomotion-key-toggle${hasKfAtPlayhead ? ' is-active' : ''}`}
                                      aria-label={
                                        hasKfAtPlayhead
                                          ? `Remove ${MOTION_CHANNEL_LABELS[channel]} keyframe`
                                          : `Add ${MOTION_CHANNEL_LABELS[channel]} keyframe`
                                      }
                                      title={
                                        hasKfAtPlayhead
                                          ? 'Remove keyframe at playhead'
                                          : 'Add keyframe at playhead'
                                      }
                                      disabled={bar.locked}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        if (chTrack !== undefined) setFocusedTrackId(chTrack.id);
                                        handleToggleChannelKeyframeAtPlayhead(group.nodeId, channel);
                                      }}
                                    >
                                      <DiamondKeyIcon size={9} filled={hasKfAtPlayhead} />
                                    </button>
                                    <button
                                      type="button"
                                      className="em-kf-step-btn"
                                      disabled={!hasNextKf}
                                      aria-label={`Next ${MOTION_CHANNEL_LABELS[channel]} keyframe`}
                                      title="Next keyframe on this property"
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        if (chTrack !== undefined) handleStepChannelKeyframe(chTrack, 1);
                                      }}
                                    >
                                      <StepArrowIcon size={9} dir="next" />
                                    </button>
                                  </div>
                                  <EcoMotionInlineValue
                                    channel={channel}
                                    value={liveValue}
                                    locked={bar.locked}
                                    testId={`em-inline-value-${group.nodeId}-${channel}`}
                                    ariaLabel={`${group.node.name} ${MOTION_CHANNEL_LABELS[channel]}`}
                                    onCommitNumeric={(nextNum) =>
                                      handleCommitInlineValue(group.nodeId, channel, nextNum)
                                    }
                                    onScrubStart={() =>
                                      store.beginTransaction(
                                        `Scrub ${MOTION_CHANNEL_LABELS[channel]}`,
                                      )
                                    }
                                    onScrubEnd={() => store.commitTransaction()}
                                  />
                                </div>

                                <div className="ecomotion-row-lane-wrap">
                                  <div className="ecomotion-row-lane" onPointerDown={startLaneMarquee}>
                                    {rulerTicks.map((ms) => (
                                      <span
                                        key={`gl-${ms}`}
                                        className="ecomotion-lane-gridline"
                                        style={{ left: `${(ms / rulerMaxMs) * 100}%` }}
                                        aria-hidden="true"
                                      />
                                    ))}
                                    <div
                                      className="ecomotion-playhead-line"
                                      style={{ left: 'var(--em-playhead-pct, 0%)' }}
                                    />
                                    {workStartPct > 0.2 ? (
                                      <div
                                        className="ecomotion-work-outside is-lane is-before"
                                        style={{ left: 0, width: `${workStartPct}%` }}
                                        aria-hidden="true"
                                      />
                                    ) : null}
                                    {workEndPct < 99.8 ? (
                                      <div
                                        className="ecomotion-work-outside is-lane"
                                        style={{ left: `${workEndPct}%` }}
                                        aria-hidden="true"
                                      />
                                    ) : null}
                                    {chTrack !== undefined && chTrack.keyframes.length >= 2 ? (
                                      <div
                                        className="ecomotion-span-bar is-draggable"
                                        style={{
                                          left: `${(chTrack.keyframes[0]!.timeMs / rulerMaxMs) * 100}%`,
                                          width: `${
                                            ((chTrack.keyframes[chTrack.keyframes.length - 1]!.timeMs -
                                              chTrack.keyframes[0]!.timeMs) /
                                              rulerMaxMs) *
                                            100
                                          }%`,
                                        }}
                                        title="Drag bar to shift entire channel in time"
                                        onPointerDown={(event) => {
                                          if (bar.locked) return;
                                          event.stopPropagation();
                                          event.preventDefault();
                                          const baseTimes: Record<string, number> = {};
                                          for (const k of chTrack.keyframes) {
                                            baseTimes[k.id] = k.timeMs;
                                          }
                                          draggingSpanRef.current = {
                                            trackId: chTrack.id,
                                            startMs: clientXToMs(event.clientX, 10),
                                            baseTimes,
                                          };
                                        }}
                                      />
                                    ) : null}
                                    {chTrack !== undefined
                                      ? chTrack.keyframes.map((kf) => {
                                          const thisRef: SelectedKfRef = {
                                            trackId: chTrack.id,
                                            keyframeId: kf.id,
                                          };
                                          const key = kfKey(chTrack.id, kf.id);
                                          const isSel = selectedKfSet.has(key);
                                          const isSpring =
                                            kf.easing === 'spring' || kf.spring !== undefined;
                                          const isEase =
                                            !isSpring &&
                                            (kf.easing === 'ease-in-out' ||
                                              kf.easing === 'ease-in' ||
                                              kf.easing === 'ease-out' ||
                                              kf.bezier !== undefined);
                                          return (
                                            <button
                                              key={kf.id}
                                              type="button"
                                              data-kf-track={chTrack.id}
                                              data-kf-id={kf.id}
                                              className={`ecomotion-kf-diamond${
                                                isSel ? ' is-selected' : ''
                                              }${kf.hold === true ? ' is-hold' : ''}${
                                                isSpring ? ' is-spring' : ''
                                              }${isEase ? ' is-eased' : ''}`}
                                              style={{ left: `${(kf.timeMs / rulerMaxMs) * 100}%` }}
                                              aria-label={`${group.node.name} ${MOTION_CHANNEL_LABELS[chTrack.channel]} at ${kf.timeMs}ms${kf.hold === true ? ' (Hold)' : ''}`}
                                              aria-pressed={isSel}
                                              title={`${MOTION_CHANNEL_LABELS[chTrack.channel]} @ ${kf.timeMs}ms${kf.hold === true ? ' · Hold (step)' : ''} · Drag to retime · Alt+Drag multi-selection to stretch · F9 Easy Ease · Double-click for Graph`}
                                              onPointerDown={(event) => {
                                                if (bar.locked) return;
                                                event.stopPropagation();
                                                const additive =
                                                  event.shiftKey || event.metaKey || event.ctrlKey;
                                                setFocusedTrackId(chTrack.id);
                                                let nextSelection: SelectedKfRef[];
                                                let collapseToSingle: SelectedKfRef | undefined;
                                                if (additive) {
                                                  if (isSel) {
                                                    nextSelection = validSelectedKfs.filter(
                                                      (item) =>
                                                        kfKey(item.trackId, item.keyframeId) !== key,
                                                    );
                                                    setSelectedKfs(nextSelection);
                                                    return;
                                                  }
                                                  nextSelection = [...validSelectedKfs, thisRef];
                                                } else if (isSel && validSelectedKfs.length > 1) {
                                                  nextSelection = [...validSelectedKfs];
                                                  collapseToSingle = thisRef;
                                                } else {
                                                  nextSelection = [thisRef];
                                                }
                                                setSelectedKfs(nextSelection);
                                                onPlayheadChange(kf.timeMs);

                                                const baseTimes: Record<string, number> = {};
                                                for (const item of nextSelection) {
                                                  const tr = channelTracks.find(
                                                    (t) => t.id === item.trackId,
                                                  );
                                                  const k = tr?.keyframes.find(
                                                    (entry) => entry.id === item.keyframeId,
                                                  );
                                                  if (k !== undefined) {
                                                    baseTimes[kfKey(item.trackId, item.keyframeId)] =
                                                      k.timeMs;
                                                  }
                                                }
                                                draggingKfsRef.current = {
                                                  startX: event.clientX,
                                                  startMs: clientXToMs(
                                                    event.clientX,
                                                    event.shiftKey ? 50 : 10,
                                                  ),
                                                  anchorBaseMs: kf.timeMs,
                                                  baseTimes,
                                                  ...(collapseToSingle !== undefined
                                                    ? { collapseToSingle }
                                                    : {}),
                                                  moved: false,
                                                };
                                                setDragBadge({
                                                  ms: kf.timeMs,
                                                  pct: (kf.timeMs / rulerMaxMs) * 100,
                                                });
                                              }}
                                              onDoubleClick={(event) => {
                                                event.stopPropagation();
                                                setSelectedKfs([thisRef]);
                                                setFocusedTrackId(chTrack.id);
                                                onViewModeChange('graph');
                                              }}
                                            />
                                          );
                                        })
                                      : null}
                                  </div>
                                </div>
                              </div>
                            );
                          })
                        : null}
                    </div>
                  );
                })}
                {activePresetDrag?.dropTarget?.zone === 'timeline-empty' ? (
                  (() => {
                    const dt = activePresetDrag.dropTarget;
                    const presetDef = getMotionPreset(activePresetDrag.presetId);
                    const startPct = Math.max(0, Math.min(100, (dt.startMs / rulerMaxMs) * 100));
                    const endPct = Math.max(
                      startPct + 2,
                      Math.min(100, (dt.endMs / rulerMaxMs) * 100),
                    );
                    return (
                      <div
                        className="ecomotion-node-group is-preset-drop-target is-ghost-preview"
                        data-testid="em-timeline-drop-ghost-row"
                      >
                        <div className="ecomotion-row is-layer is-selected">
                          <div className="ecomotion-row-label">
                            <span className="ecomotion-ghost-dot" aria-hidden="true" />
                            <span className="ecomotion-layer-name">{dt.layerName}</span>
                          </div>
                          <div className="ecomotion-row-lane-wrap">
                            <div className="ecomotion-row-lane">
                              {rulerTicks.map((ms) => (
                                <span
                                  key={`gl-ghost-below-${ms}`}
                                  className="ecomotion-lane-gridline"
                                  style={{ left: `${(ms / rulerMaxMs) * 100}%` }}
                                  aria-hidden="true"
                                />
                              ))}
                              <div
                                className="ecomotion-drop-ghost-bar"
                                data-testid="em-timeline-drop-ghost"
                                style={{
                                  left: `${startPct}%`,
                                  width: `${Math.max(4, endPct - startPct)}%`,
                                }}
                              >
                                <span className="ecomotion-drop-ghost-title">{presetDef.label}</span>
                                <span className="ecomotion-drop-ghost-time">
                                  {dt.startMs}→{dt.endMs}ms
                                </span>
                                {dt.extendedClipDurationMs !== null ? (
                                  <span className="ecomotion-drop-ghost-ext">
                                    → {dt.extendedClipDurationMs}ms
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })()
                ) : null}
                </>
              )}
            </div>
          </div>
          </div>
          {/* Fixed Bottom After Effects Zoom & Pan Navigator (outside vertical scroll so it never jumps mid-list) */}
          <div className="ecomotion-nav-row" data-testid="ecomotion-zoom-navigator">
            <div className="ecomotion-nav-meta">
              <span>{filteredGroups.length} layers</span>
              <span aria-hidden="true">·</span>
              <span>{animatedLayerCount} animated</span>
            </div>
            <div className="ecomotion-nav-track" ref={navTrackRef}>
              <div
                className="ecomotion-nav-thumb"
                style={{
                  left: `${scrollViewRatio.left * 100}%`,
                  width: `${Math.max(14, scrollViewRatio.width * 100)}%`,
                }}
                title="Drag to pan timeline · Drag edges to zoom"
                onPointerDown={(event) => {
                  const trackEl = navTrackRef.current;
                  const scrollEl = dopesheetScrollRef.current;
                  if (trackEl === null || scrollEl === null) return;
                  event.preventDefault();
                  draggingNavRef.current = {
                    mode: 'pan',
                    startX: event.clientX,
                    barWidth: trackEl.getBoundingClientRect().width,
                    startZoom: timelineZoom,
                    startScrollLeft: scrollEl.scrollLeft,
                    maxScroll: Math.max(0, scrollEl.scrollWidth - scrollEl.clientWidth),
                  };
                }}
              >
                <span
                  className="ecomotion-nav-cap is-left"
                  onPointerDown={(event) => {
                    const trackEl = navTrackRef.current;
                    const scrollEl = dopesheetScrollRef.current;
                    if (trackEl === null || scrollEl === null) return;
                    event.stopPropagation();
                    event.preventDefault();
                    draggingNavRef.current = {
                      mode: 'left',
                      startX: event.clientX,
                      barWidth: trackEl.getBoundingClientRect().width,
                      startZoom: timelineZoom,
                      startScrollLeft: scrollEl.scrollLeft,
                      maxScroll: Math.max(0, scrollEl.scrollWidth - scrollEl.clientWidth),
                    };
                  }}
                />
                <span
                  className="ecomotion-nav-cap is-right"
                  onPointerDown={(event) => {
                    const trackEl = navTrackRef.current;
                    const scrollEl = dopesheetScrollRef.current;
                    if (trackEl === null || scrollEl === null) return;
                    event.stopPropagation();
                    event.preventDefault();
                    draggingNavRef.current = {
                      mode: 'right',
                      startX: event.clientX,
                      barWidth: trackEl.getBoundingClientRect().width,
                      startZoom: timelineZoom,
                      startScrollLeft: scrollEl.scrollLeft,
                      maxScroll: Math.max(0, scrollEl.scrollWidth - scrollEl.clientWidth),
                    };
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Contextual Keyframe & Preset Clip Action Strip */}
      {!isMinimized &&
      targetNodeId !== null &&
      activeClip !== undefined &&
      (validSelectedPresetBlock !== null ||
        validSelectedKfs.length > 0 ||
        selectedTrackAndKf !== null ||
        seedNotice !== null ||
        presetDropNotice !== null) ? (
        <div className="ecomotion-selection-bar" data-testid="ecomotion-selection-bar">
          <span className="ecomotion-selection-meta">
            {presetDropNotice !== null
              ? presetDropNotice
              : seedNotice !== null
                ? seedNotice
                : validSelectedPresetBlock !== null
                  ? (() => {
                      const def = getMotionPreset(validSelectedPresetBlock.presetId);
                      const dur = validSelectedPresetBlock.endMs - validSelectedPresetBlock.startMs;
                      const isSpr =
                        validSelectedPresetBlock.easing === 'spring' ||
                        validSelectedPresetBlock.spring !== undefined;
                      const layerName = doc.nodes[validSelectedPresetBlock.nodeId]?.name ?? 'Layer';
                      return `${layerName} · ${def.label} (${validSelectedPresetBlock.startMs}→${validSelectedPresetBlock.endMs}ms · ${dur}ms · ${
                        isSpr ? 'Spring' : 'Bezier'
                      }${validSelectedPresetBlock.muted ? ' · Muted' : ''})`;
                    })()
                  : validSelectedKfs.length > 1
                    ? `${validSelectedKfs.length} keyframes selected · Drag any to retime together`
                    : selectedTrackAndKf !== null
                      ? `${doc.nodes[selectedTrackAndKf.track.nodeId]?.name ?? 'Layer'} · ${
                          MOTION_CHANNEL_LABELS[selectedTrackAndKf.track.channel]
                        } @ ${Math.round(selectedTrackAndKf.keyframe.timeMs)}ms${
                          selectedTrackAndKf.keyframe.easing === 'spring' ||
                          selectedTrackAndKf.keyframe.spring !== undefined
                            ? ' · Spring'
                            : ' · Bezier'
                        }`
                      : ''}
          </span>
          {validSelectedPresetBlock !== null ? (
            <div className="ecomotion-selection-actions">
              {(() => {
                const blk = validSelectedPresetBlock;
                const blkNode = doc.nodes[blk.nodeId];
                const patchParams = (nextParams: NonNullable<MotionPresetBlock['params']>) => {
                  store.updateMotionPresetBlock(
                    targetNodeId,
                    blk.id,
                    { params: nextParams },
                    activeClip.id,
                    track,
                  );
                };
                if (blk.presetId === 'pulse-glow') {
                  const glowColor =
                    blk.params?.glowColor ?? blkNode?.effects?.dropShadow?.color ?? '#7C3AED';
                  const glowBlur = Math.round(blk.params?.glowBlur ?? 28);
                  const glowOpacityPct = Math.round((blk.params?.glowOpacity ?? 0.65) * 100);
                  return (
                    <div className="em-preset-params" data-testid="em-preset-params-bar">
                      <div className="em-preset-param-chip is-color-chip" title="Glow Pulse color">
                        <span>Glow</span>
                        <ColorSwatchPicker
                          hex={glowColor}
                          swatch={glowColor}
                          label="Glow Pulse color"
                          className="is-em-compact"
                          testId="em-preset-glow-color"
                          onColor={(hex) => patchParams({ glowColor: hex.toUpperCase() })}
                        />
                      </div>
                      <ScrubNumberField
                        label="Blur"
                        ariaLabel="Glow Pulse blur"
                        testId="em-preset-glow-blur"
                        value={glowBlur}
                        playheadMs={playheadMs}
                        min={0}
                        max={120}
                        unit="px"
                        compact
                        onCommit={(v) =>
                          patchParams({ glowBlur: Math.max(0, Math.min(120, Math.round(v))) })
                        }
                      />
                      <ScrubNumberField
                        label="Op"
                        ariaLabel="Glow Pulse opacity"
                        testId="em-preset-glow-opacity"
                        value={glowOpacityPct}
                        playheadMs={playheadMs}
                        min={5}
                        max={100}
                        unit="%"
                        compact
                        onCommit={(v) =>
                          patchParams({ glowOpacity: Math.max(0.05, Math.min(1, v / 100)) })
                        }
                      />
                    </div>
                  );
                }
                if (
                  blk.presetId === 'slide-up' ||
                  blk.presetId === 'slide-right' ||
                  blk.presetId === 'bounce'
                ) {
                  const defaultDist =
                    blk.presetId === 'slide-right'
                      ? 80
                      : blk.presetId === 'bounce'
                        ? 36
                        : activeClip.trigger === 'press' || activeClip.trigger === 'hover'
                          ? 10
                          : 40;
                  const dist = Math.round(blk.params?.distance ?? defaultDist);
                  return (
                    <div className="em-preset-params" data-testid="em-preset-params-bar">
                      <ScrubNumberField
                        label="Dist"
                        ariaLabel="Preset distance"
                        testId="em-preset-param-distance"
                        value={dist}
                        playheadMs={playheadMs}
                        min={blk.presetId === 'slide-right' ? -600 : 1}
                        max={600}
                        unit="px"
                        compact
                        onCommit={(v) => patchParams({ distance: Math.round(v) })}
                      />
                    </div>
                  );
                }
                if (blk.presetId === 'pop-in') {
                  const defaultScale =
                    activeClip.trigger === 'press'
                      ? 0.92
                      : activeClip.trigger === 'hover'
                        ? 1.08
                        : 0.72;
                  const scalePct = Math.round((blk.params?.scale ?? defaultScale) * 100);
                  return (
                    <div className="em-preset-params" data-testid="em-preset-params-bar">
                      <ScrubNumberField
                        label="Scale"
                        ariaLabel="Pop In scale"
                        testId="em-preset-param-scale"
                        value={scalePct}
                        playheadMs={playheadMs}
                        min={10}
                        max={250}
                        unit="%"
                        compact
                        onCommit={(v) =>
                          patchParams({ scale: Math.max(0.05, Math.min(3, v / 100)) })
                        }
                      />
                    </div>
                  );
                }
                if (blk.presetId === 'spin-360') {
                  const degrees = Math.round(blk.params?.degrees ?? 360);
                  return (
                    <div className="em-preset-params" data-testid="em-preset-params-bar">
                      <ScrubNumberField
                        label="Angle"
                        ariaLabel="Spin angle"
                        testId="em-preset-param-degrees"
                        value={degrees}
                        playheadMs={playheadMs}
                        min={-1440}
                        max={1440}
                        step={5}
                        unit="°"
                        compact
                        onCommit={(v) => patchParams({ degrees: Math.round(v) })}
                      />
                    </div>
                  );
                }
                return null;
              })()}
              <button
                type="button"
                className="ecomotion-mini-btn"
                data-testid="em-preset-edit-curve-btn"
                onClick={() => onViewModeChange(viewMode === 'graph' ? 'dopesheet' : 'graph')}
              >
                {viewMode === 'graph' ? 'Dope Sheet' : 'Edit Curve'}
              </button>
              <button
                type="button"
                className="ecomotion-mini-btn"
                data-testid="em-preset-bake-btn"
                title="Convert this Preset Clip into raw editable property keyframes (preserving its curve)"
                onClick={() => {
                  const ok = store.bakeMotionPresetBlock(
                    targetNodeId,
                    validSelectedPresetBlock.id,
                    activeClip.id,
                    track,
                  );
                  if (ok) {
                    setSelectedPresetBlockId(null);
                  }
                }}
              >
                Bake to Keys
              </button>
              <button
                type="button"
                className="ecomotion-mini-btn"
                data-testid="em-preset-mute-btn"
                onClick={() =>
                  store.updateMotionPresetBlock(
                    targetNodeId,
                    validSelectedPresetBlock.id,
                    { muted: !validSelectedPresetBlock.muted },
                    activeClip.id,
                    track,
                  )
                }
              >
                {validSelectedPresetBlock.muted ? 'Unmute' : 'Mute'}
              </button>
              <button
                type="button"
                className="ecomotion-mini-btn is-danger"
                data-testid="em-preset-delete-btn"
                aria-label="Delete selected preset clip"
                onClick={() => {
                  store.removeMotionPresetBlock(
                    targetNodeId,
                    validSelectedPresetBlock.id,
                    activeClip.id,
                    track,
                  );
                  setSelectedPresetBlockId(null);
                }}
              >
                <TrashIcon size={11} />
                <span>Delete</span>
              </button>
            </div>
          ) : validSelectedKfs.length > 0 || selectedTrackAndKf !== null ? (
            <div className="ecomotion-selection-actions">
              {viewMode !== 'graph' ? (
                <button
                  type="button"
                  className="ecomotion-mini-btn"
                  data-testid="em-easy-ease-btn"
                  title="Apply After Effects Easy Ease to selected keyframes (Shortcut: F9)"
                  onClick={() => handleApplyEasyEase('easy-ease')}
                >
                  Easy Ease (F9)
                </button>
              ) : null}
              {validSelectedKfs.length <= 1 ? (
                <button
                  type="button"
                  className="ecomotion-mini-btn"
                  onClick={() => onViewModeChange(viewMode === 'graph' ? 'dopesheet' : 'graph')}
                >
                  {viewMode === 'graph' ? 'Dope Sheet' : 'Edit Curve'}
                </button>
              ) : null}
              <button
                type="button"
                className="ecomotion-mini-btn is-danger"
                aria-label={
                  validSelectedKfs.length > 1
                    ? `Delete ${validSelectedKfs.length} selected keyframes`
                    : 'Delete selected keyframe'
                }
                onClick={() => {
                  if (validSelectedKfs.length > 0) {
                    handleDeleteSelectedKeyframes();
                  } else if (selectedTrackAndKf !== null) {
                    store.removeMotionChannelKeyframe(
                      targetNodeId,
                      selectedTrackAndKf.track.id,
                      selectedTrackAndKf.keyframe.id,
                      activeClip.id,
                      track,
                    );
                  }
                }}
              >
                <TrashIcon size={11} />
                <span>
                  {validSelectedKfs.length > 1
                    ? `Delete (${validSelectedKfs.length})`
                    : 'Delete'}
                </span>
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
    </ScrubBatchContext.Provider>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  DocumentStore,
  EcoFlowCamera,
  EcoFlowDispatchResult,
  EcoFlowEdge,
  EcoFlowFetchCommand,
  EcoFlowGraph,
  EcoFlowGroup,
  EcoFlowGroupColor,
  EcoFlowNode,
  EcoFlowPortSpec,
  EcoFlowPortType,
  EcoFlowRuntimeState,
  MotionAsset,
  MotionNodeRuntime,
  NodeId,
  NodeMap,
  VariableMap,
} from '../engine';
import {
  advanceEcoFlowRuntime,
  advanceMotionRuntimes,
  areEcoFlowPortTypesCompatible,
  collectCompletedMotionClips,
  composeFrameWithMotion,
  composePinnedLayersIntoArtboard,
  composeSceneWithEcoFlow,
  createEcoFlowRuntimeState,
  createEmptyEcoFlowGraph,
  createInitialMotionRuntimes,
  dispatchEcoFlowLayerEvent,
  dispatchEcoFlowLayerEventFromHits,
  dispatchEcoFlowPageLoad,
  dispatchEcoFlowTextInputEvent,
  ECOFLOW_GROUP_COLORS,
  ECOFLOW_NODE_REGISTRY,
  ECOFLOW_PULSE_TTL_MS,
  estimateEcoFlowNodeDimensions,
  executeEcoFlowFetchCommand,
  findNonOverlappingNodePosition,
  findNonOverlappingNodeRectPosition,
  getEcoFlowNodeTargetStatus,
  getEcoFlowPinnedLayerIds,
  getEcoFlowPinnedMotionOwnerIds,
  getNodesInsideEcoFlowGroup,
  getPortSpec,
  hasActiveEcoFlowAnimations,
  notifyEcoFlowMotionProgress,
  resetUnpinnedEcoFlowCardsOnArtboard,
  resolveEcoFlowFetchResult,
  resolveEcoFlowMotionCardTarget,
  resolveEcoFlowStartArtboard,
  selectEcoFlowNodesInMarquee,
  transitionMotionRuntimesForArtboardEntry,
  triggerEcoFlowNodeManually,
  triggerMotionClipByCommand,
  validateEcoFlowEdge,
} from '../engine';
import { EcoFlowInspectorDrawer } from './EcoFlowInspectorDrawer';
import type { EcoFlowDrawerMode } from './EcoFlowInspectorDrawer';
import { EcoFlowLivePreviewNode } from './EcoFlowLivePreviewNode';
import type { EcoFlowPreviewOverlay, EcoFlowPreviewTransition } from './EcoFlowLivePreviewNode';
import { EcoFlowQuickAddMenu } from './EcoFlowQuickAddMenu';
import type { EcoFlowQuickAddSelection, EcoFlowWireFilter } from './EcoFlowQuickAddMenu';
import { PlayIcon, PlusIcon } from './icons';
import { useDocument } from './useDocument';
import { ZoomBar } from './ZoomBar';

export interface EcoFlowWorkspaceProps {
  readonly store: DocumentStore;
  readonly onNotify?: (message: string, tone?: 'info' | 'success' | 'error') => void;
  readonly onOpenEcoMotion?: (targetNodeId?: NodeId, clipId?: string) => void;
  readonly onPresent?: () => void;
}

const NODE_HEADER_H = 36;
const NODE_PORTS_PAD_TOP = 6;
const NODE_PORT_ROW_H = 24;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.0;
const SOCKET_SNAP_RADIUS_PX = 30;

export { findNonOverlappingNodePosition };

interface DraggingWire {
  readonly fromNodeId: string;
  readonly fromPortId: string;
  readonly fromDirection: 'in' | 'out';
  readonly portType: EcoFlowPortType;
  readonly startWorldX: number;
  readonly startWorldY: number;
  readonly currentWorldX: number;
  readonly currentWorldY: number;
}

interface QuickAddState {
  readonly screenX: number;
  readonly screenY: number;
  readonly worldX: number;
  readonly worldY: number;
  readonly pendingWire?: {
    readonly fromNodeId: string;
    readonly fromPortId: string;
    readonly fromDirection: 'in' | 'out';
    readonly portType: EcoFlowPortType;
  } | undefined;
}

function getNodeWidth(node: EcoFlowNode): number {
  if (node.kind === 'live-preview') {
    const w = typeof node.config.width === 'number' ? node.config.width : 372;
    return Math.max(240, Math.min(720, w));
  }
  return ECOFLOW_NODE_REGISTRY[node.kind].defaultWidth;
}

function getPortAnchor(
  node: EcoFlowNode,
  portId: string,
  direction: 'in' | 'out',
  dragOffsets: Readonly<Record<string, { readonly dx: number; readonly dy: number }>>,
): { readonly x: number; readonly y: number } {
  const def = ECOFLOW_NODE_REGISTRY[node.kind];
  const list = direction === 'in' ? def.inputs : def.outputs;
  const idx = Math.max(0, list.findIndex((p) => p.id === portId));
  const off = dragOffsets[node.id];
  const nx = node.x + (off?.dx ?? 0);
  const ny = node.y + (off?.dy ?? 0);
  const width = getNodeWidth(node);
  return {
    x: direction === 'in' ? nx : nx + width,
    y: ny + NODE_HEADER_H + NODE_PORTS_PAD_TOP + idx * NODE_PORT_ROW_H + NODE_PORT_ROW_H / 2,
  };
}

function buildBezierPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.abs(x2 - x1);
  const handle = Math.max(54, Math.min(200, dx * 0.48));
  return `M ${x1} ${y1} C ${x1 + handle} ${y1}, ${x2 - handle} ${y2}, ${x2} ${y2}`;
}

function evalCubicBezier(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  t: number,
): { readonly x: number; readonly y: number } {
  const dx = Math.abs(x2 - x1);
  const handle = Math.max(54, Math.min(200, dx * 0.48));
  const cx1 = x1 + handle;
  const cy1 = y1;
  const cx2 = x2 - handle;
  const cy2 = y2;
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  const uuu = uu * u;
  const ttt = tt * t;
  return {
    x: uuu * x1 + 3 * uu * t * cx1 + 3 * u * tt * cx2 + ttt * x2,
    y: uuu * y1 + 3 * uu * t * cy1 + 3 * u * tt * cy2 + ttt * y2,
  };
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/**
 * Full-bleed, canvas-first EcoFlow interactive node workspace.
 * Zero permanent sidebars: Right-click or Shift+A opens the categorized Quick-Add menu,
 * optional Inspector/Assets drawer opens on demand, and Present Output runs right on the canvas.
 */
export function EcoFlowWorkspace({
  store,
  onNotify,
  onOpenEcoMotion,
  onPresent,
}: EcoFlowWorkspaceProps) {
  const doc = useDocument(store);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const graph = doc.ecoFlow ?? createEmptyEcoFlowGraph();
  const [camera, setCamera] = useState<EcoFlowCamera>(
    () => graph.camera ?? { panX: 120, panY: 80, zoom: 1 },
  );
  const cameraRef = useRef(camera);
  cameraRef.current = camera;

  const docIdRef = useRef(doc.id);
  useEffect(() => {
    if (doc.id !== docIdRef.current) {
      docIdRef.current = doc.id;
      setCamera(doc.ecoFlow?.camera ?? { panX: 120, panY: 80, zoom: 1 });
    }
  }, [doc.id, doc.ecoFlow?.camera]);

  const [selectedNodeIds, setSelectedNodeIds] = useState<readonly string[]>([]);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editingGroupTitle, setEditingGroupTitle] = useState('');
  const [groupTransforms, setGroupTransforms] = useState<
    Readonly<
      Record<
        string,
        { readonly dx: number; readonly dy: number; readonly dw: number; readonly dh: number }
      >
    >
  >({});
  const [drawerMode, setDrawerMode] = useState<EcoFlowDrawerMode>('closed');
  const [quickAdd, setQuickAdd] = useState<QuickAddState | null>(null);
  const [draggingWire, setDraggingWire] = useState<DraggingWire | null>(null);
  const [dragOffsets, setDragOffsets] = useState<
    Readonly<Record<string, { readonly dx: number; readonly dy: number }>>
  >({});
  const [isPanning, setIsPanning] = useState(false);
  const [spacePressed, setSpacePressed] = useState(false);
  const [marqueeBox, setMarqueeBox] = useState<{
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  } | null>(null);

  const groups = graph.groups ?? [];

  useEffect(() => {
    const validNodes = new Set(graph.nodes.map((n) => n.id));
    setSelectedNodeIds((prev) => {
      const next = prev.filter((id) => validNodes.has(id));
      return next.length === prev.length ? prev : next;
    });
    if (selectedEdgeId !== null && !graph.edges.some((e) => e.id === selectedEdgeId)) {
      setSelectedEdgeId(null);
    }
    if (selectedGroupId !== null && !groups.some((g) => g.id === selectedGroupId)) {
      setSelectedGroupId(null);
    }
  }, [graph.edges, graph.nodes, groups, selectedEdgeId, selectedGroupId]);

  const artboards = useMemo(() => {
    const root = doc.nodes[doc.rootId];
    if (root === undefined) return [];
    const list: { readonly id: NodeId; readonly name: string }[] = [];
    for (const childId of root.children) {
      const child = doc.nodes[childId];
      if (child !== undefined && child.type === 'frame') {
        list.push({ id: child.id, name: child.name });
      }
    }
    return list;
  }, [doc.nodes, doc.rootId]);

  const pinnedLayerIds = useMemo(() => getEcoFlowPinnedLayerIds(doc), [doc]);
  const pinnedMotionOwnerIds = useMemo(() => getEcoFlowPinnedMotionOwnerIds(doc), [doc]);

  // -------------------------------------------------------------------------
  // Present Output + Signal Pulse + Transition + Overlay Runtime Loop
  // -------------------------------------------------------------------------
  const [previewArtboardOverride, setPreviewArtboardOverride] = useState<NodeId | null>(null);
  const previewArtboardRef = useRef<NodeId | null>(null);
  const [previewTransition, setPreviewTransition] = useState<EcoFlowPreviewTransition | null>(null);
  const previewTransitionRef = useRef<EcoFlowPreviewTransition | null>(null);
  previewTransitionRef.current = previewTransition;
  const [previewOverlays, setPreviewOverlays] = useState<readonly EcoFlowPreviewOverlay[]>([]);
  const previewHistoryRef = useRef<NodeId[]>([]);
  const [runtimeTick, setRuntimeTick] = useState(0);
  const [nowMsState, setNowMsState] = useState<number>(() => performance.now());

  const ecoFlowRuntimeRef = useRef<EcoFlowRuntimeState>(createEcoFlowRuntimeState(doc));
  const motionRuntimesRef = useRef<Readonly<Record<NodeId, MotionNodeRuntime>>>({});
  const rafRef = useRef<number | null>(null);
  const wheelRafRef = useRef<number | null>(null);
  const pendingWheelCameraRef = useRef<EcoFlowCamera | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const groupDragRafRef = useRef<number | null>(null);
  const fetchEpochRef = useRef(0);
  const mountedRef = useRef(true);
  const docRef = useRef(doc);
  docRef.current = doc;

  const activePreviewBoardId =
    previewArtboardOverride ?? resolveEcoFlowStartArtboard(doc) ?? artboards[0]?.id ?? null;
  previewArtboardRef.current = activePreviewBoardId;

  const applyNavigationCommands = useCallback(
    (navs: EcoFlowDispatchResult['navigationCommands'], now: number) => {
      for (const nav of navs) {
        if (nav.kind === 'navigate' && doc.nodes[nav.targetArtboardId] !== undefined) {
          const fromId = previewArtboardRef.current;
          if (fromId !== null && fromId !== nav.targetArtboardId) {
            previewHistoryRef.current = [...previewHistoryRef.current, fromId];
            if (nav.transitionType !== 'instant' && nav.durationMs > 0) {
              setPreviewTransition({
                fromArtboardId: fromId,
                toArtboardId: nav.targetArtboardId,
                type: nav.transitionType,
                startMs: now,
                durationMs: nav.durationMs,
                easing: nav.easing,
              });
            } else {
              setPreviewTransition(null);
            }
            // Reset non-pinned EcoMotion cards & runtimes on the newly entered artboard so
            // multi-button flows start fresh at 0ms while pinned layers stay smoothly animated.
            ecoFlowRuntimeRef.current = resetUnpinnedEcoFlowCardsOnArtboard(
              doc,
              ecoFlowRuntimeRef.current,
              nav.targetArtboardId,
            );
            motionRuntimesRef.current = transitionMotionRuntimesForArtboardEntry(
              doc.nodes,
              doc.rootId,
              motionRuntimesRef.current,
              nav.targetArtboardId,
              pinnedMotionOwnerIds,
              now,
            );
          }
          setPreviewOverlays([]);
          previewArtboardRef.current = nav.targetArtboardId;
          setPreviewArtboardOverride(nav.targetArtboardId);
        } else if (nav.kind === 'back') {
          const prev = previewHistoryRef.current.pop() ?? null;
          if (prev !== null) {
            ecoFlowRuntimeRef.current = resetUnpinnedEcoFlowCardsOnArtboard(
              doc,
              ecoFlowRuntimeRef.current,
              prev,
            );
            motionRuntimesRef.current = transitionMotionRuntimesForArtboardEntry(
              doc.nodes,
              doc.rootId,
              motionRuntimesRef.current,
              prev,
              pinnedMotionOwnerIds,
              now,
            );
          }
          setPreviewOverlays([]);
          setPreviewTransition(null);
          previewArtboardRef.current = prev;
          setPreviewArtboardOverride(prev);
        } else if (nav.kind === 'open-overlay' && doc.nodes[nav.targetArtboardId] !== undefined) {
          setPreviewOverlays((prev) => [
            ...prev,
            { artboardId: nav.targetArtboardId, closeOnOutsideClick: nav.closeOnOutsideClick },
          ]);
        } else if (nav.kind === 'close-overlay') {
          setPreviewOverlays((prev) => prev.slice(0, -1));
        }
      }
    },
    [doc, pinnedMotionOwnerIds],
  );

  const applyDispatchRef = useRef<(result: EcoFlowDispatchResult, now: number) => void>(() => {});

  const runFetchCommands = useCallback((commands: readonly EcoFlowFetchCommand[] | undefined) => {
    if (commands === undefined || commands.length === 0) return;
    const epoch = fetchEpochRef.current;
    for (const cmd of commands) {
      void executeEcoFlowFetchCommand(cmd).then((outcome) => {
        if (!mountedRef.current || fetchEpochRef.current !== epoch) return;
        const doneNow = performance.now();
        const res = resolveEcoFlowFetchResult(
          docRef.current,
          ecoFlowRuntimeRef.current,
          cmd.nodeId,
          outcome,
          doneNow,
        );
        applyDispatchRef.current(res, doneNow);
      });
    }
  }, []);

  const ensureLoopRunning = useCallback(() => {
    if (rafRef.current !== null) return;
    const step = (now: number) => {
      let keepGoing = false;

      // 1. Advance EcoMotion clip runtimes
      const prevMotion = motionRuntimesRef.current;
      const motionStep = advanceMotionRuntimes(doc.nodes, prevMotion, now);
      if (motionStep.anyPlaying) keepGoing = true;
      motionRuntimesRef.current = motionStep.runtimes;

      // Detect clips that just reached completion -> notify EcoFlow `onComplete`
      for (const doneClip of collectCompletedMotionClips(prevMotion, motionStep.runtimes, {
        nodes: doc.nodes,
        rootId: doc.rootId,
        activeArtboardId: previewArtboardRef.current,
        pinnedMotionOwnerIds,
      })) {
        const compRes = notifyEcoFlowMotionProgress(
          doc,
          ecoFlowRuntimeRef.current,
          doneClip.ownerNodeId,
          doneClip.clipId,
          1,
          true,
          now,
        );
        ecoFlowRuntimeRef.current = compRes.state;
        if (compRes.motionCommands.length > 0) {
          let rtMap = motionRuntimesRef.current;
          for (const cmd of compRes.motionCommands) {
            const tl = doc.nodes[cmd.ownerNodeId]?.motion;
            if (tl === undefined) continue;
            const updated = triggerMotionClipByCommand(
              tl,
              rtMap[cmd.ownerNodeId],
              cmd.ownerNodeId,
              cmd.clipId,
              cmd.command === 'scrub' ? 'toggle' : cmd.command,
              now,
            );
            if (updated !== null) rtMap = { ...rtMap, [cmd.ownerNodeId]: updated };
          }
          motionRuntimesRef.current = rtMap;
          keepGoing = true;
        }
        applyNavigationCommands(compRes.navigationCommands, now);
        runFetchCommands(compRes.fetchCommands);
      }

      // 2. Advance EcoFlow delays, intervals, transitions & pulses
      const flowStep = advanceEcoFlowRuntime(doc, ecoFlowRuntimeRef.current, now);
      ecoFlowRuntimeRef.current = flowStep.state;
      if (flowStep.motionCommands.length > 0) {
        let rtMap = motionRuntimesRef.current;
        for (const cmd of flowStep.motionCommands) {
          const tl = doc.nodes[cmd.ownerNodeId]?.motion;
          if (tl === undefined) continue;
          const updated = triggerMotionClipByCommand(
            tl,
            rtMap[cmd.ownerNodeId],
            cmd.ownerNodeId,
            cmd.clipId,
            cmd.command === 'scrub' ? 'toggle' : cmd.command,
            now,
          );
          if (updated !== null) rtMap = { ...rtMap, [cmd.ownerNodeId]: updated };
        }
        motionRuntimesRef.current = rtMap;
        keepGoing = true;
      }
      applyNavigationCommands(flowStep.navigationCommands, now);
      runFetchCommands(flowStep.fetchCommands);

      const tr = previewTransitionRef.current;
      if (tr !== null) {
        if (now < tr.startMs + tr.durationMs) {
          keepGoing = true;
        } else {
          setPreviewTransition(null);
        }
      }

      if (
        hasActiveEcoFlowAnimations(ecoFlowRuntimeRef.current, now) ||
        ecoFlowRuntimeRef.current.pulses.length > 0 ||
        ecoFlowRuntimeRef.current.pendingDelays.length > 0
      ) {
        keepGoing = true;
      }

      setNowMsState(now);
      setRuntimeTick((t) => (t + 1) % 1000000);

      if (keepGoing) {
        rafRef.current = requestAnimationFrame(step);
      } else {
        rafRef.current = null;
      }
    };
    rafRef.current = requestAnimationFrame(step);
  }, [applyNavigationCommands, doc, pinnedMotionOwnerIds, runFetchCommands]);

  const applyDispatch = useCallback(
    (result: EcoFlowDispatchResult, now: number) => {
      ecoFlowRuntimeRef.current = result.state;
      if (result.motionCommands.length > 0) {
        let rtMap = motionRuntimesRef.current;
        for (const cmd of result.motionCommands) {
          const tl = doc.nodes[cmd.ownerNodeId]?.motion;
          if (tl === undefined) continue;
          const updated = triggerMotionClipByCommand(
            tl,
            rtMap[cmd.ownerNodeId],
            cmd.ownerNodeId,
            cmd.clipId,
            cmd.command === 'scrub' ? 'toggle' : cmd.command,
            now,
          );
          if (updated !== null) rtMap = { ...rtMap, [cmd.ownerNodeId]: updated };
        }
        motionRuntimesRef.current = rtMap;
      }
      applyNavigationCommands(result.navigationCommands, now);
      runFetchCommands(result.fetchCommands);
      setNowMsState(now);
      setRuntimeTick((t) => (t + 1) % 1000000);
      ensureLoopRunning();
    },
    [applyNavigationCommands, doc.nodes, ensureLoopRunning, runFetchCommands],
  );
  applyDispatchRef.current = applyDispatch;

  const resetPreviewRuntime = useCallback(() => {
    fetchEpochRef.current += 1;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const now = performance.now();
    const startBoardId = resolveEcoFlowStartArtboard(doc) ?? artboards[0]?.id ?? null;
    const initial = createEcoFlowRuntimeState(doc, undefined, startBoardId);
    motionRuntimesRef.current =
      startBoardId !== null ? createInitialMotionRuntimes(doc.nodes, startBoardId, now) : {};
    previewHistoryRef.current = [];
    setPreviewTransition(null);
    setPreviewOverlays([]);
    previewArtboardRef.current = startBoardId;
    setPreviewArtboardOverride(null);
    if (startBoardId !== null) {
      const loadRes = dispatchEcoFlowPageLoad(doc, initial, startBoardId, now);
      applyDispatch(loadRes, now);
    } else {
      ecoFlowRuntimeRef.current = initial;
      setNowMsState(now);
      setRuntimeTick((t) => (t + 1) % 1000000);
    }
  }, [artboards, doc, applyDispatch]);

  const didInitRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    if (!didInitRef.current) {
      didInitRef.current = true;
      resetPreviewRuntime();
    }
    return () => {
      mountedRef.current = false;
      fetchEpochRef.current += 1;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (wheelRafRef.current !== null) {
        cancelAnimationFrame(wheelRafRef.current);
        wheelRafRef.current = null;
      }
      if (dragRafRef.current !== null) {
        cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      if (groupDragRafRef.current !== null) {
        cancelAnimationFrame(groupDragRafRef.current);
        groupDragRafRef.current = null;
      }
    };
  }, [resetPreviewRuntime]);

  const composedPreviewNodes = useMemo(() => {
    let nodes: NodeMap = doc.nodes;
    const motionBoards = new Set<NodeId>();
    if (activePreviewBoardId !== null) motionBoards.add(activePreviewBoardId);
    if (previewTransition !== null) {
      motionBoards.add(previewTransition.fromArtboardId);
      motionBoards.add(previewTransition.toArtboardId);
    }
    for (const boardId of motionBoards) {
      nodes = composeFrameWithMotion(nodes, boardId, motionRuntimesRef.current);
    }
    if (activePreviewBoardId !== null && pinnedLayerIds.length > 0) {
      nodes = composePinnedLayersIntoArtboard(
        nodes,
        doc.rootId,
        activePreviewBoardId,
        pinnedLayerIds,
        motionRuntimesRef.current,
      );
    }
    return composeSceneWithEcoFlow(nodes, ecoFlowRuntimeRef.current, nowMsState);
  }, [activePreviewBoardId, doc.nodes, doc.rootId, nowMsState, pinnedLayerIds, previewTransition, runtimeTick]);

  const previewVariables = useMemo<VariableMap>(() => {
    const out: Record<string, (typeof doc.variables)[string]> = { ...doc.variables };
    for (const [varId, val] of Object.entries(ecoFlowRuntimeRef.current.variables)) {
      const def = out[varId];
      if (def !== undefined) {
        out[varId] = { ...def, value: val } as (typeof doc.variables)[string];
      }
    }
    return out;
  }, [doc.variables, runtimeTick]);

  const handlePreviewStageClick = useCallback(
    (hitNodeIds: readonly NodeId[], _artboardId: NodeId) => {
      if (hitNodeIds.length === 0) return;
      const now = performance.now();
      const res = dispatchEcoFlowLayerEventFromHits(
        doc,
        ecoFlowRuntimeRef.current,
        'click',
        hitNodeIds,
        now,
      );
      if (res.handled) {
        applyDispatch(res, now);
      }
    },
    [doc, applyDispatch],
  );

  const handlePreviewStageHover = useCallback(
    (hitNodeIds: readonly NodeId[], _artboardId: NodeId) => {
      const now = performance.now();
      if (hitNodeIds.length > 0) {
        const res = dispatchEcoFlowLayerEventFromHits(
          doc,
          ecoFlowRuntimeRef.current,
          'hover-enter',
          hitNodeIds,
          now,
        );
        if (res.handled) applyDispatch(res, now);
      }
    },
    [doc, applyDispatch],
  );

  const handlePreviewStageKey = useCallback(
    (key: string) => {
      const now = performance.now();
      const res = dispatchEcoFlowLayerEvent(
        doc,
        ecoFlowRuntimeRef.current,
        'key',
        null,
        now,
        key,
      );
      if (res.handled) applyDispatch(res, now);
    },
    [doc, applyDispatch],
  );

  const handlePreviewTextInputEvent = useCallback(
    (
      flowNodeId: string,
      eventKind: 'change' | 'submit' | 'focus' | 'blur',
      nextText?: string,
    ) => {
      const now = performance.now();
      const res = dispatchEcoFlowTextInputEvent(
        doc,
        ecoFlowRuntimeRef.current,
        flowNodeId,
        eventKind,
        nextText,
        now,
      );
      applyDispatch(res, now);
    },
    [doc, applyDispatch],
  );

  const handleTestTriggerNode = useCallback(
    (nodeId: string, portId?: string) => {
      const target = graph.nodes.find((n) => n.id === nodeId);
      if (target === undefined) return;
      const resolvedPort =
        portId ??
        (target.kind === 'artboard'
          ? 'show'
          : target.kind === 'ecomotion-card' || target.kind === 'state-switch' || target.kind === 'interval'
            ? 'toggle'
            : target.kind === 'counter'
              ? 'inc'
              : target.kind === 'multi-switch'
                ? 'next'
                : target.kind === 'layer-event' || target.kind === 'page-load'
                  ? 'trigger'
                  : target.kind === 'text-input'
                    ? '__input_submit__'
                    : target.kind === 'http-fetch'
                      ? 'send'
                      : 'run');
      const now = performance.now();
      const res = triggerEcoFlowNodeManually(
        doc,
        ecoFlowRuntimeRef.current,
        nodeId,
        resolvedPort,
        now,
      );
      applyDispatch(res, now);
    },
    [doc, graph.nodes, applyDispatch],
  );

  const handlePreviewChangeArtboard = useCallback(
    (flowNodeId: string, artboardId: NodeId) => {
      previewArtboardRef.current = artboardId;
      setPreviewArtboardOverride(artboardId);
      setPreviewOverlays([]);
      store.updateEcoFlowNode(flowNodeId, { config: { artboardId } });
    },
    [store],
  );

  const handlePreviewResize = useCallback(
    (flowNodeId: string, nextW: number, nextH: number) => {
      store.updateEcoFlowNode(
        flowNodeId,
        { config: { width: nextW, height: nextH } },
        'Resize Present Output',
      );
    },
    [store],
  );

  const handlePreviewCloseTopOverlay = useCallback(() => {
    setPreviewOverlays((prev) => prev.slice(0, -1));
  }, []);

  // -------------------------------------------------------------------------
  // Coordinate Helpers & Camera Actions
  // -------------------------------------------------------------------------
  const screenToCanvas = useCallback(
    (clientX: number, clientY: number): { readonly x: number; readonly y: number } => {
      const rect = stageRef.current?.getBoundingClientRect();
      const cam = cameraRef.current;
      if (rect === undefined) return { x: 0, y: 0 };
      return {
        x: (clientX - rect.left - cam.panX) / cam.zoom,
        y: (clientY - rect.top - cam.panY) / cam.zoom,
      };
    },
    [],
  );

  const commitCamera = useCallback(
    (next: EcoFlowCamera) => {
      setCamera(next);
      store.setEcoFlowCamera(next);
    },
    [store],
  );

  const fitGraphToView = useCallback(
    (targetGraph: EcoFlowGraph) => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (rect === undefined) return;
      const targetGroups = targetGraph.groups ?? [];
      if (targetGraph.nodes.length === 0 && targetGroups.length === 0) {
        commitCamera({
          panX: Math.round(rect.width * 0.15),
          panY: Math.round(rect.height * 0.15),
          zoom: 1,
        });
        return;
      }
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const n of targetGraph.nodes) {
        const dims = estimateEcoFlowNodeDimensions(n);
        minX = Math.min(minX, n.x);
        minY = Math.min(minY, n.y);
        maxX = Math.max(maxX, n.x + dims.width);
        maxY = Math.max(maxY, n.y + dims.height);
      }
      for (const g of targetGroups) {
        minX = Math.min(minX, g.x);
        minY = Math.min(minY, g.y);
        maxX = Math.max(maxX, g.x + g.width);
        maxY = Math.max(maxY, g.y + g.height);
      }
      const pad = 72;
      const spanW = Math.max(200, maxX - minX);
      const spanH = Math.max(160, maxY - minY);
      const zoom = Math.max(
        MIN_ZOOM,
        Math.min(1.15, Math.min((rect.width - pad * 2) / spanW, (rect.height - pad * 2) / spanH)),
      );
      const panX = Math.round((rect.width - spanW * zoom) / 2 - minX * zoom);
      const panY = Math.round((rect.height - spanH * zoom) / 2 - minY * zoom);
      commitCamera({ panX, panY, zoom: Number(zoom.toFixed(3)) });
    },
    [commitCamera],
  );

  const handleFitView = useCallback(() => {
    fitGraphToView(graph);
  }, [fitGraphToView, graph]);

  const handleAutoLayout = useCallback(() => {
    if (graph.nodes.length === 0) return;
    const arranged = store.arrangeEcoFlowGraph({ autoGroup: false });
    fitGraphToView(arranged);
    onNotify?.(`Arranged ${arranged.nodes.length} EcoFlow node(s)`, 'success');
  }, [fitGraphToView, graph.nodes.length, onNotify, store]);

  const handleGroupOrAutoGroup = useCallback(() => {
    if (graph.nodes.length === 0) return;
    if (selectedNodeIds.length > 0) {
      const nextIndex = (store.document.ecoFlow?.groups?.length ?? 0) + 1;
      const color = ECOFLOW_GROUP_COLORS[(nextIndex - 1) % ECOFLOW_GROUP_COLORS.length]!;
      const created = store.groupEcoFlowNodes(selectedNodeIds, `Group ${nextIndex}`, color);
      if (created !== null) {
        setSelectedGroupId(created.id);
        setSelectedNodeIds([]);
        setSelectedEdgeId(null);
        onNotify?.(`Grouped ${selectedNodeIds.length} node(s) into "${created.title}"`, 'success');
      }
      return;
    }
    const arranged = store.arrangeEcoFlowGraph({ autoGroup: true });
    fitGraphToView(arranged);
    onNotify?.(
      `Organized ${arranged.nodes.length} node(s) into ${arranged.groups?.length ?? 0} group(s)`,
      'success',
    );
  }, [fitGraphToView, graph.nodes.length, onNotify, selectedNodeIds, store]);

  const handleZoomStep = useCallback(
    (factor: number) => {
      const rect = stageRef.current?.getBoundingClientRect();
      const cam = cameraRef.current;
      const cx = rect ? rect.width / 2 : 400;
      const cy = rect ? rect.height / 2 : 300;
      const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number((cam.zoom * factor).toFixed(3))));
      const worldX = (cx - cam.panX) / cam.zoom;
      const worldY = (cy - cam.panY) / cam.zoom;
      commitCamera({
        panX: Math.round(cx - worldX * nextZoom),
        panY: Math.round(cy - worldY * nextZoom),
        zoom: nextZoom,
      });
    },
    [commitCamera],
  );

  // -------------------------------------------------------------------------
  // Node Insertion (Quick-Add, Drop-to-Add, Empty-State Quick Actions)
  // -------------------------------------------------------------------------
  const openQuickAddAtCenter = useCallback(() => {
    const rect = stageRef.current?.getBoundingClientRect();
    const screenX = rect ? rect.left + rect.width / 2 - 140 : 320;
    const screenY = rect ? rect.top + rect.height / 2 - 160 : 200;
    const world = screenToCanvas(
      rect ? rect.left + rect.width / 2 : 460,
      rect ? rect.top + rect.height / 2 : 320,
    );
    setQuickAdd({ screenX, screenY, worldX: world.x - 110, worldY: Math.max(40, world.y - 180) });
  }, [screenToCanvas]);

  const handleQuickAddSelect = useCallback(
    (selection: EcoFlowQuickAddSelection) => {
      const origin = quickAdd;
      const liveNodes = store.document.ecoFlow?.nodes ?? graph.nodes;
      const baseX = origin?.worldX ?? 120 + liveNodes.length * 40;
      const baseY = origin?.worldY ?? 80 + liveNodes.length * 30;
      const placed = findNonOverlappingNodeRectPosition(
        liveNodes,
        selection.kind,
        baseX,
        baseY,
        selection.kind === 'live-preview' ? { width: 372, height: 300 } : {},
      );
      const x = placed.x;
      const y = placed.y;
      let created: EcoFlowNode | null = null;

      store.transact(`Add ${ECOFLOW_NODE_REGISTRY[selection.kind].title}`, () => {
        if (selection.kind === 'artboard') {
          created = store.addEcoFlowNode(
            'artboard',
            x,
            y,
            {
              artboardId: selection.artboardId,
              transitionType: 'dissolve',
              durationMs: 280,
              easing: 'ease-out',
            },
            selection.label,
          );
        } else if (selection.kind === 'ecomotion-card') {
          created = store.addEcoFlowNode(
            'ecomotion-card',
            x,
            y,
            {
              ...(selection.assetId !== undefined ? { assetId: selection.assetId } : {}),
              sourceNodeId: selection.sourceNodeId,
              clipId: selection.clipId,
            },
            selection.label,
          );
        } else if (selection.kind === 'live-preview') {
          created = store.addEcoFlowNode('live-preview', x, y, {
            ...(artboards[0] !== undefined ? { artboardId: artboards[0].id } : {}),
            width: 372,
            height: 300,
          });
        } else {
          created = store.addEcoFlowNode(selection.kind, x, y);
        }

        // Drop-to-Add auto-wiring!
        const pending = origin?.pendingWire;
        if (pending !== undefined && created !== null) {
          const def = ECOFLOW_NODE_REGISTRY[created.kind];
          if (pending.fromDirection === 'out') {
            const matchIn = def.inputs.find((p) =>
              areEcoFlowPortTypesCompatible(pending.portType, p.type),
            );
            if (matchIn !== undefined) {
              store.connectEcoFlow(pending.fromNodeId, pending.fromPortId, created.id, matchIn.id);
            }
          } else {
            const matchOut = def.outputs.find((p) =>
              areEcoFlowPortTypesCompatible(p.type, pending.portType),
            );
            if (matchOut !== undefined) {
              store.connectEcoFlow(created.id, matchOut.id, pending.fromNodeId, pending.fromPortId);
            }
          }
        }
      });

      if (created !== null) {
        setSelectedNodeIds([(created as EcoFlowNode).id]);
      }
      setSelectedEdgeId(null);
      setQuickAdd(null);
    },
    [artboards, graph.nodes, quickAdd, store],
  );

  const handleAddMotionAssetFromDrawer = useCallback(
    (asset: MotionAsset) => {
      const rect = stageRef.current?.getBoundingClientRect();
      const center = screenToCanvas(
        rect ? rect.left + rect.width * 0.42 : 360,
        rect ? rect.top + rect.height * 0.4 : 260,
      );
      const liveNodes = store.document.ecoFlow?.nodes ?? graph.nodes;
      const placed = findNonOverlappingNodeRectPosition(
        liveNodes,
        'ecomotion-card',
        center.x - 110,
        Math.max(40, center.y - 140),
      );
      const node = store.addEcoFlowNode(
        'ecomotion-card',
        placed.x,
        placed.y,
        {
          assetId: asset.id,
          sourceNodeId: asset.sourceNodeId,
          clipId: asset.clipId,
        },
        asset.name,
      );
      setSelectedNodeIds([node.id]);
      setSelectedEdgeId(null);
      onNotify?.(`Added "${asset.name}" to EcoFlow`, 'info');
    },
    [graph.nodes, onNotify, screenToCanvas, store],
  );

  const handleSaveSceneItemToAssets = useCallback(
    (sourceNodeId: NodeId, clipId: string) => {
      const saved = store.addOrUpdateMotionAsset(sourceNodeId, clipId);
      if (saved !== null) {
        onNotify?.(`Saved "${saved.name}" to Motion Assets`, 'success');
      }
    },
    [onNotify, store],
  );

  // -------------------------------------------------------------------------
  // Keyboard Shortcuts (Shift+A, Ctrl/Cmd+G, Delete/Backspace, Escape)
  // -------------------------------------------------------------------------
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableEventTarget(event.target)) return;
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.code === 'KeyA') {
        if (graph.nodes.length > 0) {
          event.preventDefault();
          setSelectedNodeIds(graph.nodes.map((n) => n.id));
          setSelectedEdgeId(null);
          setSelectedGroupId(null);
        }
        return;
      }
      if (event.shiftKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyA') {
        event.preventDefault();
        openQuickAddAtCenter();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.code === 'KeyG') {
        if (selectedNodeIds.length > 0 || graph.nodes.length > 0) {
          event.preventDefault();
          handleGroupOrAutoGroup();
          return;
        }
      }
      if (event.key === 'Escape') {
        if (editingGroupId !== null) {
          setEditingGroupId(null);
          return;
        }
        if (quickAdd !== null) {
          setQuickAdd(null);
          return;
        }
        if (draggingWire !== null) {
          setDraggingWire(null);
          return;
        }
        if (drawerMode !== 'closed') {
          setDrawerMode('closed');
          return;
        }
        if (selectedNodeIds.length > 0 || selectedEdgeId !== null || selectedGroupId !== null) {
          setSelectedNodeIds([]);
          setSelectedEdgeId(null);
          setSelectedGroupId(null);
        }
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (selectedEdgeId !== null) {
          event.preventDefault();
          store.disconnectEcoFlowEdge(selectedEdgeId);
          setSelectedEdgeId(null);
          return;
        }
        if (selectedGroupId !== null && selectedNodeIds.length === 0) {
          event.preventDefault();
          store.removeEcoFlowGroup(selectedGroupId);
          setSelectedGroupId(null);
          return;
        }
        if (selectedNodeIds.length > 0) {
          event.preventDefault();
          store.removeEcoFlowNodes(selectedNodeIds);
          setSelectedNodeIds([]);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    drawerMode,
    draggingWire,
    editingGroupId,
    graph.nodes,
    handleGroupOrAutoGroup,
    openQuickAddAtCenter,
    quickAdd,
    selectedEdgeId,
    selectedGroupId,
    selectedNodeIds,
    store,
  ]);

  useEffect(() => {
    const onSpaceDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || isEditableEventTarget(event.target)) return;
      if (!event.repeat) setSpacePressed(true);
    };
    const onSpaceUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') setSpacePressed(false);
    };
    const onBlur = () => setSpacePressed(false);
    window.addEventListener('keydown', onSpaceDown);
    window.addEventListener('keyup', onSpaceUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onSpaceDown);
      window.removeEventListener('keyup', onSpaceUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // -------------------------------------------------------------------------
  // Canvas Pan (Middle-Mouse / Space+Drag) & Left-Click Marquee Multi-Select
  // -------------------------------------------------------------------------
  const handleStagePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button === 2) return;

    // Middle-mouse (scroller press) or Space+Left-Drag pans the EcoFlow canvas
    // without clearing the user's current selection.
    if (event.button === 1 || (event.button === 0 && spacePressed)) {
      event.preventDefault();
      setQuickAdd(null);
      const startX = event.clientX;
      const startY = event.clientY;
      const startCam = cameraRef.current;
      setIsPanning(true);

      const onMove = (moveEvent: PointerEvent) => {
        const next: EcoFlowCamera = {
          panX: Math.round(startCam.panX + (moveEvent.clientX - startX)),
          panY: Math.round(startCam.panY + (moveEvent.clientY - startY)),
          zoom: startCam.zoom,
        };
        setCamera(next);
      };
      const onUp = () => {
        setIsPanning(false);
        store.setEcoFlowCamera(cameraRef.current);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      return;
    }

    if (event.button !== 0) return;

    // Left-click on empty canvas clears selection (unless Shift held) and starts
    // marquee multi-select when dragged >= 4px.
    setQuickAdd(null);
    setSelectedEdgeId(null);
    setSelectedGroupId(null);
    const additive = event.shiftKey;
    const baseIds = additive ? selectedNodeIds : [];
    if (!additive) {
      setSelectedNodeIds([]);
    }

    const stageRect = stageRef.current?.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const startWorld = screenToCanvas(startX, startY);
    const nodesSnapshot = graph.nodes;
    let marqueeActive = false;

    const onMove = (moveEvent: PointerEvent) => {
      if (!marqueeActive && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 4) {
        return;
      }
      marqueeActive = true;
      if (stageRect !== undefined) {
        const x1 = Math.max(0, Math.min(startX, moveEvent.clientX) - stageRect.left);
        const y1 = Math.max(0, Math.min(startY, moveEvent.clientY) - stageRect.top);
        const x2 = Math.min(stageRect.width, Math.max(startX, moveEvent.clientX) - stageRect.left);
        const y2 = Math.min(stageRect.height, Math.max(startY, moveEvent.clientY) - stageRect.top);
        setMarqueeBox({
          left: x1,
          top: y1,
          width: Math.max(1, x2 - x1),
          height: Math.max(1, y2 - y1),
        });
      }
      const curWorld = screenToCanvas(moveEvent.clientX, moveEvent.clientY);
      const worldRect = {
        x: Math.min(startWorld.x, curWorld.x),
        y: Math.min(startWorld.y, curWorld.y),
        width: Math.abs(curWorld.x - startWorld.x),
        height: Math.abs(curWorld.y - startWorld.y),
      };
      setSelectedNodeIds(selectEcoFlowNodesInMarquee(nodesSnapshot, worldRect, baseIds, additive));
    };

    const onUp = () => {
      setMarqueeBox(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleStageWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (rect === undefined) return;
    const baseCam = pendingWheelCameraRef.current ?? cameraRef.current;
    let nextCam: EcoFlowCamera;
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.1 : 0.9;
      const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number((baseCam.zoom * factor).toFixed(3))));
      const mx = event.clientX - rect.left;
      const my = event.clientY - rect.top;
      const wx = (mx - baseCam.panX) / baseCam.zoom;
      const wy = (my - baseCam.panY) / baseCam.zoom;
      nextCam = {
        panX: Math.round(mx - wx * nextZoom),
        panY: Math.round(my - wy * nextZoom),
        zoom: nextZoom,
      };
    } else {
      nextCam = {
        panX: Math.round(baseCam.panX - event.deltaX),
        panY: Math.round(baseCam.panY - event.deltaY),
        zoom: baseCam.zoom,
      };
    }
    pendingWheelCameraRef.current = nextCam;
    if (wheelRafRef.current === null) {
      wheelRafRef.current = requestAnimationFrame(() => {
        wheelRafRef.current = null;
        const commit = pendingWheelCameraRef.current;
        pendingWheelCameraRef.current = null;
        if (commit !== null) {
          setCamera(commit);
        }
      });
    }
  };

  const handleStageContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    const world = screenToCanvas(event.clientX, event.clientY);
    setQuickAdd({
      screenX: event.clientX,
      screenY: event.clientY,
      worldX: world.x - 100,
      worldY: world.y - 40,
    });
  };

  // -------------------------------------------------------------------------
  // Group Dragging (Moves Group + Enclosed Nodes Together) & Group Resizing
  // -------------------------------------------------------------------------
  const handleGroupHeaderPointerDown = (
    event: React.PointerEvent<HTMLDivElement>,
    group: EcoFlowGroup,
  ) => {
    if (event.button !== 0) return;
    if (editingGroupId === group.id) return;
    event.stopPropagation();
    setQuickAdd(null);
    setSelectedEdgeId(null);
    setSelectedNodeIds([]);
    setSelectedGroupId(group.id);

    const memberIds = getNodesInsideEcoFlowGroup(graph.nodes, group).map((n) => n.id);
    const startX = event.clientX;
    const startY = event.clientY;
    let moved = false;
    let lastDx = 0;
    let lastDy = 0;

    const onMove = (moveEvent: PointerEvent) => {
      const zoom = cameraRef.current.zoom;
      const dx = Math.round((moveEvent.clientX - startX) / zoom);
      const dy = Math.round((moveEvent.clientY - startY) / zoom);
      if (!moved && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 3) {
        return;
      }
      moved = true;
      lastDx = dx;
      lastDy = dy;
      if (groupDragRafRef.current === null) {
        groupDragRafRef.current = requestAnimationFrame(() => {
          groupDragRafRef.current = null;
          setGroupTransforms({ [group.id]: { dx: lastDx, dy: lastDy, dw: 0, dh: 0 } });
          if (memberIds.length > 0) {
            const offsets: Record<string, { readonly dx: number; readonly dy: number }> = {};
            for (const id of memberIds) {
              offsets[id] = { dx: lastDx, dy: lastDy };
            }
            setDragOffsets(offsets);
          }
        });
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (groupDragRafRef.current !== null) {
        cancelAnimationFrame(groupDragRafRef.current);
        groupDragRafRef.current = null;
      }
      setGroupTransforms({});
      setDragOffsets({});
      if (moved && (lastDx !== 0 || lastDy !== 0)) {
        store.moveEcoFlowGroupWithNodes(group.id, lastDx, lastDy, memberIds);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleGroupResizePointerDown = (
    event: React.PointerEvent<HTMLDivElement>,
    group: EcoFlowGroup,
  ) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    setSelectedGroupId(group.id);
    const startX = event.clientX;
    const startY = event.clientY;
    let lastDw = 0;
    let lastDh = 0;

    const onMove = (moveEvent: PointerEvent) => {
      const zoom = cameraRef.current.zoom;
      const rawDw = Math.round((moveEvent.clientX - startX) / zoom);
      const rawDh = Math.round((moveEvent.clientY - startY) / zoom);
      lastDw = Math.max(200 - group.width, rawDw);
      lastDh = Math.max(120 - group.height, rawDh);
      if (groupDragRafRef.current === null) {
        groupDragRafRef.current = requestAnimationFrame(() => {
          groupDragRafRef.current = null;
          setGroupTransforms({ [group.id]: { dx: 0, dy: 0, dw: lastDw, dh: lastDh } });
        });
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (groupDragRafRef.current !== null) {
        cancelAnimationFrame(groupDragRafRef.current);
        groupDragRafRef.current = null;
      }
      setGroupTransforms({});
      if (lastDw !== 0 || lastDh !== 0) {
        store.updateEcoFlowGroup(
          group.id,
          { width: group.width + lastDw, height: group.height + lastDh },
          'Resize EcoFlow group',
        );
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const commitGroupRename = (groupId: string) => {
    const trimmed = editingGroupTitle.trim();
    if (trimmed.length > 0) {
      store.updateEcoFlowGroup(groupId, { title: trimmed }, 'Rename EcoFlow group');
    }
    setEditingGroupId(null);
  };

  // -------------------------------------------------------------------------
  // Node Dragging
  // -------------------------------------------------------------------------
  const handleNodePointerDown = (
    event: React.PointerEvent<HTMLDivElement>,
    node: EcoFlowNode,
  ) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    setQuickAdd(null);
    setSelectedEdgeId(null);
    setSelectedGroupId(null);

    const isAlreadySelected = selectedNodeIds.includes(node.id);
    const shouldCollapseOnClick = !event.shiftKey && isAlreadySelected && selectedNodeIds.length > 1;
    let activeIds: readonly string[];
    if (event.shiftKey) {
      activeIds = isAlreadySelected
        ? selectedNodeIds.filter((id) => id !== node.id)
        : [...selectedNodeIds, node.id];
      setSelectedNodeIds(activeIds);
    } else if (!isAlreadySelected) {
      activeIds = [node.id];
      setSelectedNodeIds(activeIds);
    } else {
      activeIds = selectedNodeIds;
    }

    const startX = event.clientX;
    const startY = event.clientY;
    let moved = false;
    let lastDx = 0;
    let lastDy = 0;

    const onMove = (moveEvent: PointerEvent) => {
      const zoom = cameraRef.current.zoom;
      const dx = Math.round((moveEvent.clientX - startX) / zoom);
      const dy = Math.round((moveEvent.clientY - startY) / zoom);
      if (!moved && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 3) {
        return;
      }
      moved = true;
      lastDx = dx;
      lastDy = dy;
      if (dragRafRef.current === null) {
        dragRafRef.current = requestAnimationFrame(() => {
          dragRafRef.current = null;
          const offsets: Record<string, { readonly dx: number; readonly dy: number }> = {};
          for (const id of activeIds) {
            offsets[id] = { dx: lastDx, dy: lastDy };
          }
          setDragOffsets(offsets);
        });
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (dragRafRef.current !== null) {
        cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      setDragOffsets({});
      if (!moved && shouldCollapseOnClick) {
        setSelectedNodeIds([node.id]);
      } else if (moved && (lastDx !== 0 || lastDy !== 0)) {
        const moves: Record<string, { readonly x: number; readonly y: number }> = {};
        for (const id of activeIds) {
          const n = graph.nodes.find((item) => item.id === id);
          if (n !== undefined) {
            moves[id] = { x: n.x + lastDx, y: n.y + lastDy };
          }
        }
        store.moveEcoFlowNodes(moves);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // -------------------------------------------------------------------------
  // Wire Dragging & Drop-to-Add
  // -------------------------------------------------------------------------
  const handlePortPointerDown = (
    event: React.PointerEvent<HTMLButtonElement>,
    node: EcoFlowNode,
    port: EcoFlowPortSpec,
  ) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    setQuickAdd(null);

    const anchor = getPortAnchor(node, port.id, port.direction, dragOffsets);
    const initialWire: DraggingWire = {
      fromNodeId: node.id,
      fromPortId: port.id,
      fromDirection: port.direction,
      portType: port.type,
      startWorldX: anchor.x,
      startWorldY: anchor.y,
      currentWorldX: anchor.x,
      currentWorldY: anchor.y,
    };
    setDraggingWire(initialWire);

    const onMove = (moveEvent: PointerEvent) => {
      const world = screenToCanvas(moveEvent.clientX, moveEvent.clientY);
      setDraggingWire((prev) =>
        prev === null ? null : { ...prev, currentWorldX: world.x, currentWorldY: world.y },
      );
    };

    const onUp = (upEvent: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);

      const el = document.elementFromPoint(upEvent.clientX, upEvent.clientY);
      let socketBtn =
        el instanceof HTMLElement ? el.closest<HTMLElement>('[data-ef-port-node]') : null;

      // Magnetic socket snap: if the wire was released slightly next to a compatible
      // socket (within 30px), connect directly instead of missing or popping Quick-Add.
      if (socketBtn === null && stageRef.current !== null) {
        let bestBtn: HTMLElement | null = null;
        let bestDist = SOCKET_SNAP_RADIUS_PX;
        const allSockets = stageRef.current.querySelectorAll<HTMLElement>('[data-ef-port-node]');
        for (const cand of allSockets) {
          const cNodeId = cand.dataset.efPortNode;
          const cPortId = cand.dataset.efPortId;
          const cDir = cand.dataset.efPortDir as 'in' | 'out' | undefined;
          if (!cNodeId || !cPortId || !cDir || cDir === port.direction || cNodeId === node.id) {
            continue;
          }
          const fromN = port.direction === 'out' ? node.id : cNodeId;
          const fromP = port.direction === 'out' ? port.id : cPortId;
          const toN = port.direction === 'out' ? cNodeId : node.id;
          const toP = port.direction === 'out' ? cPortId : port.id;
          if (!validateEcoFlowEdge(graph, fromN, fromP, toN, toP).valid) continue;
          const r = cand.getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          const d = Math.hypot(cx - upEvent.clientX, cy - upEvent.clientY);
          if (d <= bestDist) {
            bestDist = d;
            bestBtn = cand;
          }
        }
        socketBtn = bestBtn;
      }

      if (socketBtn !== null) {
        const targetNodeId = socketBtn.dataset.efPortNode;
        const targetPortId = socketBtn.dataset.efPortId;
        const targetDir = socketBtn.dataset.efPortDir as 'in' | 'out' | undefined;
        if (targetNodeId && targetPortId && targetDir && targetDir !== port.direction) {
          const fromN = port.direction === 'out' ? node.id : targetNodeId;
          const fromP = port.direction === 'out' ? port.id : targetPortId;
          const toN = port.direction === 'out' ? targetNodeId : node.id;
          const toP = port.direction === 'out' ? targetPortId : port.id;
          const check = validateEcoFlowEdge(graph, fromN, fromP, toN, toP);
          if (!check.valid) {
            if (check.reason !== undefined) onNotify?.(check.reason, 'info');
          } else {
            store.connectEcoFlow(fromN, fromP, toN, toP);
          }
          setDraggingWire(null);
          return;
        }
      }

      const world = screenToCanvas(upEvent.clientX, upEvent.clientY);
      const draggedDist = Math.hypot(world.x - anchor.x, world.y - anchor.y);
      setDraggingWire(null);
      // Only open Drop-to-Add Quick-Add when releasing into empty canvas space (never when
      // slightly missing a socket on top of an existing node card, which would cover its sockets).
      const droppedOnExistingNode =
        el instanceof HTMLElement && el.closest('.ef-node') !== null;
      if (draggedDist > 26 && !droppedOnExistingNode) {
        setQuickAdd({
          screenX: upEvent.clientX,
          screenY: upEvent.clientY,
          worldX: port.direction === 'out' ? world.x : world.x - 220,
          worldY: world.y - 48,
          pendingWire: {
            fromNodeId: node.id,
            fromPortId: port.id,
            fromDirection: port.direction,
            portType: port.type,
          },
        });
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // -------------------------------------------------------------------------
  // Render Helpers
  // -------------------------------------------------------------------------
  const nodeMap = useMemo(() => {
    const map = new Map<string, EcoFlowNode>();
    for (const n of graph.nodes) map.set(n.id, n);
    return map;
  }, [graph.nodes]);

  const selectedNode = useMemo(() => {
    if (selectedNodeIds.length !== 1) return null;
    return nodeMap.get(selectedNodeIds[0]!) ?? null;
  }, [nodeMap, selectedNodeIds]);

  const activePulses = ecoFlowRuntimeRef.current.pulses;
  const activeNodePulseSet = useMemo(() => {
    const s = new Set<string>();
    for (const p of activePulses) {
      s.add(p.toNodeId);
      if (p.fromNodeId !== undefined) s.add(p.fromNodeId);
    }
    return s;
  }, [activePulses]);

  const activeEdgePulseMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of activePulses) {
      if (p.edgeId === undefined) continue;
      const t = Math.max(0, Math.min(1, (nowMsState - p.firedAtMs) / ECOFLOW_PULSE_TTL_MS));
      const existing = map.get(p.edgeId);
      if (existing === undefined || t < existing) {
        map.set(p.edgeId, t);
      }
    }
    return map;
  }, [activePulses, nowMsState]);

  const savedMotionAssets = doc.motionAssets ?? [];

  const renderTestBtn = (nodeId: string, label: string, portId?: string) => (
    <button
      type="button"
      className="ef-node-test-btn"
      title={`Trigger ${label} in Live Preview`}
      onPointerDown={(e) => {
        if (e.button !== 1) e.stopPropagation();
      }}
      onClick={(e) => {
        e.stopPropagation();
        handleTestTriggerNode(nodeId, portId);
      }}
    >
      <PlayIcon size={9} />
      <span>{label}</span>
    </button>
  );

  const renderNodeSummary = (node: EcoFlowNode): React.ReactNode => {
    switch (node.kind) {
      case 'artboard': {
        const abId = typeof node.config.artboardId === 'string' ? node.config.artboardId : undefined;
        const ab = abId ? doc.nodes[abId] : undefined;
        const isCurrent = abId !== undefined && activePreviewBoardId === abId;
        const tr = typeof node.config.transitionType === 'string' ? node.config.transitionType : 'dissolve';
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">
              {ab ? `${isCurrent ? 'Active · ' : ''}${tr}` : 'Pick artboard'}
            </span>
            {renderTestBtn(node.id, 'Show', 'show')}
          </div>
        );
      }
      case 'ecomotion-card': {
        const resolved = resolveEcoFlowMotionCardTarget(doc, node);
        const rtState = ecoFlowRuntimeRef.current.motionCards[node.id];
        const isOn = rtState?.isOn === true;
        const pinned = node.config.pinAcrossArtboards === true;
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">
              {resolved.missing
                ? 'Source missing'
                : `${isOn ? 'ON' : 'OFF'}${pinned ? ' · Pinned' : ''}`}
            </span>
            {renderTestBtn(node.id, 'Test', 'toggle')}
          </div>
        );
      }
      case 'set-transform': {
        const targetId = typeof node.config.targetNodeId === 'string' ? node.config.targetNodeId : undefined;
        const targetName = targetId ? (doc.nodes[targetId]?.name ?? 'Missing layer') : 'Pick target';
        const dur = typeof node.config.durationMs === 'number' ? node.config.durationMs : 300;
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">
              {targetName}
              {node.config.relative === true ? ' (+=)' : ''}
            </span>
            <span className="ef-node-summary-meta">{dur}ms</span>
          </div>
        );
      }
      case 'set-style': {
        const targetId = typeof node.config.targetNodeId === 'string' ? node.config.targetNodeId : undefined;
        const targetName = targetId ? (doc.nodes[targetId]?.name ?? 'Missing layer') : 'Pick target';
        const fill = typeof node.config.fillColor === 'string' ? node.config.fillColor : '#0F172A';
        const dur = typeof node.config.durationMs === 'number' ? node.config.durationMs : 300;
        return (
          <div className="ef-node-summary">
            {node.config.applyFill !== false ? (
              <span className="ef-color-chip" style={{ background: fill }} aria-hidden="true" />
            ) : null}
            <span className="ef-node-summary-text">{targetName}</span>
            <span className="ef-node-summary-meta">{dur}ms</span>
          </div>
        );
      }
      case 'layer-event': {
        const evt = typeof node.config.event === 'string' ? node.config.event : 'click';
        const targetId = typeof node.config.targetNodeId === 'string' ? node.config.targetNodeId : undefined;
        const label =
          evt === 'key'
            ? `Key · ${String(node.config.key || 'Any')}`
            : targetId
              ? `${doc.nodes[targetId]?.name ?? 'Missing'} · ${evt}`
              : 'Pick layer';
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">{label}</span>
            {renderTestBtn(node.id, 'Fire', 'trigger')}
          </div>
        );
      }
      case 'set-visibility': {
        const targetId = typeof node.config.targetNodeId === 'string' ? node.config.targetNodeId : undefined;
        const targetName = targetId ? (doc.nodes[targetId]?.name ?? 'Missing layer') : 'Pick layer';
        const mode = typeof node.config.mode === 'string' ? node.config.mode : 'toggle';
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">{targetName}</span>
            <span className="ef-node-summary-meta">{mode}</span>
          </div>
        );
      }
      case 'set-text': {
        const targetId = typeof node.config.targetNodeId === 'string' ? node.config.targetNodeId : undefined;
        const targetName = targetId ? (doc.nodes[targetId]?.name ?? 'Missing layer') : 'Pick text';
        const txt = typeof node.config.text === 'string' ? node.config.text : '';
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">{targetName}</span>
            <span className="ef-node-summary-meta">“{txt.slice(0, 14)}”</span>
          </div>
        );
      }
      case 'counter': {
        const val =
          ecoFlowRuntimeRef.current.counters[node.id] ??
          (typeof node.config.initial === 'number' ? node.config.initial : 0);
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">Value: {val}</span>
            {renderTestBtn(node.id, '+1', 'inc')}
          </div>
        );
      }
      case 'math': {
        const op = typeof node.config.op === 'string' ? node.config.op : 'multiply';
        const bVal = typeof node.config.b === 'number' ? node.config.b : 1;
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">{op}</span>
            <span className="ef-node-summary-meta">B={bVal}</span>
          </div>
        );
      }
      case 'random': {
        const rv = ecoFlowRuntimeRef.current.randomValues[node.id];
        return (
          <div className="ef-node-summary">
            {rv !== undefined ? (
              <span className="ef-color-chip" style={{ background: rv.color }} aria-hidden="true" />
            ) : null}
            <span className="ef-node-summary-text">
              {rv !== undefined ? `#${rv.number}` : `${String(node.config.min ?? 1)}–${String(node.config.max ?? 100)}`}
            </span>
            {renderTestBtn(node.id, 'Roll', 'run')}
          </div>
        );
      }
      case 'multi-switch': {
        const idx = ecoFlowRuntimeRef.current.multiSwitchStates[node.id] ?? 0;
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">State {idx + 1}</span>
            {renderTestBtn(node.id, 'Next', 'next')}
          </div>
        );
      }
      case 'sequence': {
        const mode = node.config.mode === 'step' ? 'Step' : `${String(node.config.staggerMs ?? 180)}ms`;
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">{mode}</span>
            {renderTestBtn(node.id, 'Run', 'run')}
          </div>
        );
      }
      case 'interval': {
        const iv = ecoFlowRuntimeRef.current.intervals[node.id];
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">
              {iv?.running ? `Tick ${iv.count}` : `${String(node.config.intervalMs ?? 1000)}ms`}
            </span>
            {renderTestBtn(node.id, iv?.running ? 'Stop' : 'Start', 'toggle')}
          </div>
        );
      }
      case 'delay': {
        const ms = typeof node.config.delayMs === 'number' ? node.config.delayMs : 300;
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">Wait</span>
            <span className="ef-node-summary-meta">{ms}ms</span>
          </div>
        );
      }
      case 'state-switch': {
        const firstOut = node.config.initialState === 'b' ? 'B' : 'A';
        const st = ecoFlowRuntimeRef.current.switchStates[node.id] ?? 'idle';
        const label =
          st === 'idle' ? `Ready → ${firstOut}` : st === 'b' ? 'State B' : 'State A';
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">{label}</span>
            {renderTestBtn(node.id, 'Toggle', 'toggle')}
          </div>
        );
      }
      case 'variable': {
        const varId = typeof node.config.variableId === 'string' ? node.config.variableId : undefined;
        const varName = varId ? (doc.variables[varId]?.name ?? 'Missing var') : 'Pick variable';
        const op = typeof node.config.op === 'string' ? node.config.op : 'toggle';
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">{varName}</span>
            <span className="ef-node-summary-meta">{op}</span>
          </div>
        );
      }
      case 'condition': {
        const varId = typeof node.config.variableId === 'string' ? node.config.variableId : undefined;
        const varName = varId ? (doc.variables[varId]?.name ?? 'Missing var') : 'Wire';
        const op = typeof node.config.op === 'string' ? node.config.op : 'equals';
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">{varName}</span>
            <span className="ef-node-summary-meta">
              {op} {String(node.config.compareValue ?? 'true')}
            </span>
          </div>
        );
      }
      case 'navigate':
      case 'overlay': {
        const abId =
          typeof node.config.targetArtboardId === 'string' ? node.config.targetArtboardId : undefined;
        const mode = typeof node.config.mode === 'string' ? node.config.mode : 'navigate';
        const abName =
          mode === 'back'
            ? 'Previous artboard'
            : mode === 'close'
              ? 'Close overlay'
              : abId
                ? (doc.nodes[abId]?.name ?? 'Missing artboard')
                : 'Pick artboard';
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">{abName}</span>
          </div>
        );
      }
      case 'text-input': {
        const targetId = typeof node.config.targetNodeId === 'string' ? node.config.targetNodeId : undefined;
        const targetName = targetId ? (doc.nodes[targetId]?.name ?? 'Missing layer') : 'Bind layer';
        const curVal = ecoFlowRuntimeRef.current.textInputs[node.id] ?? '';
        const meta =
          curVal.length > 0
            ? `“${curVal.slice(0, 12)}”`
            : typeof node.config.inputType === 'string' && node.config.inputType !== 'text'
              ? node.config.inputType
              : 'input';
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">{targetName}</span>
            <span className="ef-node-summary-meta">{meta}</span>
          </div>
        );
      }
      case 'string-ops': {
        const op = typeof node.config.op === 'string' ? node.config.op : 'contains';
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">{op}</span>
            {renderTestBtn(node.id, 'Run', 'run')}
          </div>
        );
      }
      case 'http-fetch': {
        const method = typeof node.config.method === 'string' ? node.config.method.toUpperCase() : 'POST';
        const url = typeof node.config.url === 'string' ? node.config.url.trim() : '';
        const fst = ecoFlowRuntimeRef.current.fetchStates[node.id];
        const statusMeta = fst?.isLoading
          ? 'Loading…'
          : fst && fst.status > 0
            ? String(fst.status)
            : fst?.error
              ? 'Error'
              : url
                ? url.replace(/^https?:\/\//i, '').slice(0, 14)
                : 'No URL';
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">{method} · {statusMeta}</span>
            {renderTestBtn(node.id, 'Send', 'send')}
          </div>
        );
      }
      case 'json-parse': {
        const path = typeof node.config.path === 'string' && node.config.path.length > 0 ? node.config.path : '(root)';
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">$.{path}</span>
            {renderTestBtn(node.id, 'Parse', 'run')}
          </div>
        );
      }
      case 'list-ops': {
        const listKey = typeof node.config.listKey === 'string' && node.config.listKey.trim().length > 0
          ? node.config.listKey.trim()
          : node.id;
        const count = (ecoFlowRuntimeRef.current.lists[listKey] ?? []).length;
        const op = typeof node.config.op === 'string' ? node.config.op : 'push';
        return (
          <div className="ef-node-summary">
            <span className="ef-node-summary-text">{op} · {count} items</span>
            {renderTestBtn(node.id, 'Run', 'run')}
          </div>
        );
      }
      default:
        return null;
    }
  };

  const wireFilterForQuickAdd: EcoFlowWireFilter | null =
    quickAdd?.pendingWire !== undefined
      ? {
          fromDirection: quickAdd.pendingWire.fromDirection,
          portType: quickAdd.pendingWire.portType,
        }
      : null;

  const gridStep = Math.max(12, Math.round(24 * camera.zoom));

  return (
    <div
      ref={stageRef}
      className={`ef-workspace${isPanning ? ' is-panning' : ''}${
        spacePressed ? ' is-space-pan' : ''
      }${draggingWire !== null ? ' is-wiring' : ''}`}
      data-testid="ecoflow-workspace"
      style={{
        backgroundPosition: `${camera.panX}px ${camera.panY}px`,
        backgroundSize: `${gridStep}px ${gridStep}px`,
      }}
      onMouseDown={(e) => {
        if (e.button === 1) e.preventDefault();
      }}
      onPointerDown={handleStagePointerDown}
      onWheel={handleStageWheel}
      onContextMenu={handleStageContextMenu}
    >
      {/* Transformed Canvas Layer (Groups + Wires + Nodes) */}
      <div
        className="ef-canvas-transform"
        style={{
          transform: `translate3d(${camera.panX}px, ${camera.panY}px, 0) scale(${camera.zoom})`,
        }}
      >
        {/* Visual Backdrop Groups Layer (Rendered Beneath Wires & Nodes) */}
        {groups.map((group) => {
          const tf = groupTransforms[group.id];
          const gx = group.x + (tf?.dx ?? 0);
          const gy = group.y + (tf?.dy ?? 0);
          const gw = Math.max(200, group.width + (tf?.dw ?? 0));
          const gh = Math.max(120, group.height + (tf?.dh ?? 0));
          const isGroupSelected = selectedGroupId === group.id;
          const isEditingTitle = editingGroupId === group.id;
          const memberCount = getNodesInsideEcoFlowGroup(graph.nodes, group).length;

          return (
            <div
              key={group.id}
              className={`ef-group is-color-${group.color}${isGroupSelected ? ' is-selected' : ''}`}
              data-testid="ecoflow-group"
              data-ef-group-id={group.id}
              style={{
                left: gx,
                top: gy,
                width: gw,
                height: gh,
              }}
            >
              <div
                className="ef-group-header"
                onPointerDown={(e) => handleGroupHeaderPointerDown(e, group)}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setEditingGroupId(group.id);
                  setEditingGroupTitle(group.title);
                }}
              >
                <span className="ef-group-dot" aria-hidden="true" />
                {isEditingTitle ? (
                  <input
                    className="ef-group-title-input"
                    value={editingGroupTitle}
                    autoFocus
                    onPointerDown={(e) => e.stopPropagation()}
                    onChange={(e) => setEditingGroupTitle(e.target.value)}
                    onBlur={() => commitGroupRename(group.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitGroupRename(group.id);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        setEditingGroupId(null);
                      }
                    }}
                  />
                ) : (
                  <span className="ef-group-title" title="Drag to move group & nodes · Double-click to rename">
                    {group.title}
                  </span>
                )}
                <span className="ef-group-count" title={`${memberCount} node(s) inside`}>
                  {memberCount}
                </span>
                <div
                  className="ef-group-actions"
                  onPointerDown={(e) => {
                    if (e.button !== 1) e.stopPropagation();
                  }}
                >
                  <div className="ef-group-colors" role="group" aria-label="Group color">
                    {ECOFLOW_GROUP_COLORS.map((c: EcoFlowGroupColor) => (
                      <button
                        key={c}
                        type="button"
                        className={`ef-group-color-swatch is-color-${c}${group.color === c ? ' is-active' : ''}`}
                        title={`Color: ${c}`}
                        aria-label={`Set group color to ${c}`}
                        onClick={() => store.updateEcoFlowGroup(group.id, { color: c }, 'Recolor EcoFlow group')}
                      />
                    ))}
                  </div>
                  <button
                    type="button"
                    className="ef-group-ungroup-btn"
                    title="Ungroup (removes frame only, keeps all nodes)"
                    aria-label="Ungroup"
                    onClick={() => {
                      store.removeEcoFlowGroup(group.id);
                      if (selectedGroupId === group.id) setSelectedGroupId(null);
                    }}
                  >
                    ×
                  </button>
                </div>
              </div>
              <div
                className="ef-group-resize"
                title="Resize group"
                onPointerDown={(e) => handleGroupResizePointerDown(e, group)}
              />
            </div>
          );
        })}

        {/* SVG Bezier Wires Layer */}
        <svg className="ef-wires-svg" aria-hidden="true">
          {graph.edges.map((edge: EcoFlowEdge) => {
            const fromNode = nodeMap.get(edge.fromNodeId);
            const toNode = nodeMap.get(edge.toNodeId);
            if (fromNode === undefined || toNode === undefined) return null;
            const p1 = getPortAnchor(fromNode, edge.fromPort, 'out', dragOffsets);
            const p2 = getPortAnchor(toNode, edge.toPort, 'in', dragOffsets);
            const pathD = buildBezierPath(p1.x, p1.y, p2.x, p2.y);
            const outSpec = getPortSpec(fromNode.kind, edge.fromPort, 'out');
            const portType: EcoFlowPortType = outSpec?.type ?? 'signal';
            const isSelected = selectedEdgeId === edge.id;
            const pulseT = activeEdgePulseMap.get(edge.id);
            const pulsePt =
              pulseT !== undefined ? evalCubicBezier(p1.x, p1.y, p2.x, p2.y, pulseT) : null;

            return (
              <g key={edge.id} className="ef-wire-group">
                <path
                  d={pathD}
                  className="ef-wire-hit"
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    setSelectedEdgeId(edge.id);
                    setSelectedNodeIds([]);
                  }}
                />
                <path
                  d={pathD}
                  className={`ef-wire is-${portType}${isSelected ? ' is-selected' : ''}${
                    pulseT !== undefined ? ' is-pulsing' : ''
                  }`}
                />
                {pulsePt !== null ? (
                  <circle
                    cx={pulsePt.x}
                    cy={pulsePt.y}
                    r={4.5}
                    className={`ef-wire-pulse-dot is-${portType}`}
                  />
                ) : null}
              </g>
            );
          })}

          {draggingWire !== null ? (() => {
            const x1 =
              draggingWire.fromDirection === 'out'
                ? draggingWire.startWorldX
                : draggingWire.currentWorldX;
            const y1 =
              draggingWire.fromDirection === 'out'
                ? draggingWire.startWorldY
                : draggingWire.currentWorldY;
            const x2 =
              draggingWire.fromDirection === 'out'
                ? draggingWire.currentWorldX
                : draggingWire.startWorldX;
            const y2 =
              draggingWire.fromDirection === 'out'
                ? draggingWire.currentWorldY
                : draggingWire.startWorldY;
            return (
              <path
                d={buildBezierPath(x1, y1, x2, y2)}
                className={`ef-wire is-draft is-${draggingWire.portType}`}
              />
            );
          })() : null}
        </svg>

        {/* Node Cards Layer */}
        {graph.nodes.map((node) => {
          const def = ECOFLOW_NODE_REGISTRY[node.kind];
          const off = dragOffsets[node.id];
          const width = getNodeWidth(node);
          const isSelected = selectedNodeIds.includes(node.id);
          const isPulsing = activeNodePulseSet.has(node.id);
          const targetStatus = getEcoFlowNodeTargetStatus(doc, node);
          const loopWarning = ecoFlowRuntimeRef.current.loopGuardWarnings[node.id];
          const portRows = Math.max(def.inputs.length, def.outputs.length);

          return (
            <div
              key={node.id}
              className={`ef-node is-cat-${def.category}${isSelected ? ' is-selected' : ''}${
                isPulsing ? ' is-pulsing' : ''
              }${targetStatus.missing ? ' is-warning' : ''}`}
              data-testid={`ef-node-${node.kind}`}
              data-ef-node-id={node.id}
              style={{
                left: node.x,
                top: node.y,
                width,
                ...(off !== undefined ? { transform: `translate3d(${off.dx}px, ${off.dy}px, 0)` } : {}),
              }}
              onPointerDown={(e) => handleNodePointerDown(e, node)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                setSelectedNodeIds([node.id]);
                setDrawerMode('inspector');
              }}
            >
              {/* Header (exact 36px height) */}
              <div className="ef-node-header">
                <span className={`ef-cat-dot is-${def.category}`} aria-hidden="true" />
                <span className="ef-node-title" title={node.label || def.title}>
                  {node.label && node.label.trim().length > 0 ? node.label : def.title}
                </span>
                <button
                  type="button"
                  className="ef-node-gear-btn"
                  aria-label={`Configure ${node.label || def.title}`}
                  title="Open Inspector"
                  onPointerDown={(e) => {
                    if (e.button !== 1) e.stopPropagation();
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedNodeIds([node.id]);
                    setDrawerMode('inspector');
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.4" />
                    <path
                      d="M8 2.2v1.6M8 12.2v1.6M2.2 8h1.6M12.2 8h1.6M3.9 3.9l1.1 1.1M11 11l1.1 1.1M12.1 3.9L11 5M5 11l-1.1 1.1"
                      stroke="currentColor"
                      strokeWidth="1.3"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              </div>

              {/* Deterministic Ports Region */}
              {portRows > 0 ? (
                <div className="ef-node-ports">
                  <div className="ef-port-col is-in">
                    {def.inputs.map((port) => {
                      const isConnected = graph.edges.some(
                        (e) => e.toNodeId === node.id && e.toPort === port.id,
                      );
                      const isCompatible =
                        draggingWire !== null &&
                        draggingWire.fromDirection === 'out' &&
                        validateEcoFlowEdge(
                          graph,
                          draggingWire.fromNodeId,
                          draggingWire.fromPortId,
                          node.id,
                          port.id,
                        ).valid;
                      const isDimmed =
                        draggingWire !== null &&
                        !(draggingWire.fromNodeId === node.id && draggingWire.fromPortId === port.id) &&
                        !isCompatible;
                      return (
                        <div key={port.id} className="ef-port-row is-in">
                          <button
                            type="button"
                            className={`ef-socket is-in is-${port.type}${
                              isConnected ? ' is-connected' : ''
                            }${isCompatible ? ' is-compatible' : ''}${isDimmed ? ' is-dimmed' : ''}`}
                            aria-label={`${port.label} input (${port.type})`}
                            title={`${port.label} (${port.type})`}
                            data-ef-port-node={node.id}
                            data-ef-port-id={port.id}
                            data-ef-port-dir="in"
                            onPointerDown={(e) => handlePortPointerDown(e, node, port)}
                          />
                          <span className="ef-port-label">{port.label}</span>
                        </div>
                      );
                    })}
                  </div>
                  <div className="ef-port-col is-out">
                    {def.outputs.map((port) => {
                      const isConnected = graph.edges.some(
                        (e) => e.fromNodeId === node.id && e.fromPort === port.id,
                      );
                      const isCompatible =
                        draggingWire !== null &&
                        draggingWire.fromDirection === 'in' &&
                        validateEcoFlowEdge(
                          graph,
                          node.id,
                          port.id,
                          draggingWire.fromNodeId,
                          draggingWire.fromPortId,
                        ).valid;
                      const isDimmed =
                        draggingWire !== null &&
                        !(draggingWire.fromNodeId === node.id && draggingWire.fromPortId === port.id) &&
                        !isCompatible;
                      return (
                        <div key={port.id} className="ef-port-row is-out">
                          <span className="ef-port-label">{port.label}</span>
                          <button
                            type="button"
                            className={`ef-socket is-out is-${port.type}${
                              isConnected ? ' is-connected' : ''
                            }${isCompatible ? ' is-compatible' : ''}${isDimmed ? ' is-dimmed' : ''}`}
                            aria-label={`${port.label} output (${port.type})`}
                            title={`${port.label} (${port.type})`}
                            data-ef-port-node={node.id}
                            data-ef-port-id={port.id}
                            data-ef-port-dir="out"
                            onPointerDown={(e) => handlePortPointerDown(e, node, port)}
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {/* Live Preview Stage OR Compact Inline Summary */}
              {node.kind === 'live-preview' ? (
                <EcoFlowLivePreviewNode
                  store={store}
                  doc={doc}
                  node={node}
                  composedNodes={composedPreviewNodes}
                  variables={previewVariables}
                  activeArtboardId={previewArtboardOverride}
                  artboards={artboards}
                  transition={previewTransition}
                  overlays={previewOverlays}
                  textInputValues={ecoFlowRuntimeRef.current.textInputs}
                  nowMs={nowMsState}
                  pulseActive={isPulsing}
                  renderTick={runtimeTick}
                  onChangeArtboard={(artboardId) => handlePreviewChangeArtboard(node.id, artboardId)}
                  onReset={resetPreviewRuntime}
                  onResize={(nextW, nextH) => handlePreviewResize(node.id, nextW, nextH)}
                  onStageClick={handlePreviewStageClick}
                  onStageHover={handlePreviewStageHover}
                  onStageKey={handlePreviewStageKey}
                  onTextInputEvent={handlePreviewTextInputEvent}
                  onCloseTopOverlay={handlePreviewCloseTopOverlay}
                  onPresent={onPresent}
                />
              ) : (
                renderNodeSummary(node)
              )}

              {loopWarning !== undefined ? (
                <div className="ef-node-warning-strip" title={loopWarning}>
                  Loop Guard triggered
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {/* Left-Click Marquee Multi-Select Overlay */}
      {marqueeBox !== null ? (
        <div
          className="ef-marquee-box"
          data-testid="ecoflow-marquee-box"
          style={marqueeBox}
          aria-hidden="true"
        />
      ) : null}

      {/* Guided Empty State */}
      {graph.nodes.length === 0 ? (
        <div
          className="ef-empty-state"
          data-testid="ecoflow-empty-state"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="ef-empty-title">EcoFlow Interactive Canvas</div>
          <p className="ef-empty-copy">
            Right-click anywhere or press <strong>Shift+A</strong> to add Artboards, EcoMotion
            Assets, Transform &amp; Style, Logic, Math, Timers, and Present Output.
          </p>
          <div className="ef-empty-actions">
            {savedMotionAssets.slice(0, 2).map((asset) => (
              <button
                key={asset.id}
                type="button"
                className="ef-empty-btn is-primary"
                onClick={() => handleAddMotionAssetFromDrawer(asset)}
              >
                <PlusIcon size={12} />
                <span>Add {asset.name}</span>
              </button>
            ))}
            <button
              type="button"
              className="ef-empty-btn"
              onClick={() => {
                const preview = store.addEcoFlowNode('live-preview', 460, 90, {
                  ...(artboards[0] !== undefined ? { artboardId: artboards[0].id } : {}),
                  width: 372,
                  height: 300,
                });
                setSelectedNodeIds([preview.id]);
              }}
            >
              <PlusIcon size={12} />
              <span>Add Present Output</span>
            </button>
            <button type="button" className="ef-empty-btn" onClick={openQuickAddAtCenter}>
              Browse Nodes…
            </button>
          </div>
        </div>
      ) : null}

      {/* Minimal Floating Top-Right Drawer Toggles */}
      {drawerMode === 'closed' ? (
        <div
          className="ef-top-right-controls"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="ef-hud-btn"
            data-testid="ecoflow-open-assets-btn"
            onClick={() => setDrawerMode('assets')}
          >
            Assets{savedMotionAssets.length > 0 ? ` · ${savedMotionAssets.length}` : ''}
          </button>
          <button
            type="button"
            className="ef-hud-btn"
            data-testid="ecoflow-open-inspector-btn"
            onClick={() => setDrawerMode('inspector')}
          >
            Inspector
          </button>
        </div>
      ) : null}

      {/* Minimal Floating Bottom Micro-HUD */}
      <div
        className="ef-bottom-hud"
        role="toolbar"
        aria-label="EcoFlow canvas controls"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="ef-hud-btn is-accent"
          data-testid="ecoflow-add-node-btn"
          title="Add node (Right-click or Shift+A)"
          onClick={openQuickAddAtCenter}
        >
          <PlusIcon size={12} />
          <span>Add Node</span>
        </button>
        <span className="ef-hud-sep" aria-hidden="true" />
        <button
          type="button"
          className="ef-hud-btn"
          data-testid="ecoflow-auto-layout-btn"
          title="Auto-arrange all nodes cleanly left to right"
          disabled={graph.nodes.length === 0}
          onClick={handleAutoLayout}
        >
          <span>Auto Layout</span>
        </button>
        <button
          type="button"
          className="ef-hud-btn"
          data-testid="ecoflow-group-btn"
          title={
            selectedNodeIds.length > 0
              ? 'Group selected nodes (Ctrl/Cmd+G)'
              : 'Auto-group & organize all nodes by role (Ctrl/Cmd+G)'
          }
          disabled={graph.nodes.length === 0}
          onClick={handleGroupOrAutoGroup}
        >
          <span>
            {selectedNodeIds.length > 0 ? `Group (${selectedNodeIds.length})` : 'Auto-Group'}
          </span>
        </button>
      </div>

      {/* Independent Bottom-Right Zoom Bar */}
      <div
        className={
          drawerMode === 'closed'
            ? 'stage-zoom-cluster ef-zoom-cluster'
            : 'stage-zoom-cluster ef-zoom-cluster is-drawer-open'
        }
        onPointerDown={(e) => e.stopPropagation()}
      >
        <ZoomBar
          zoom={camera.zoom}
          onZoomOut={() => handleZoomStep(0.85)}
          onZoomIn={() => handleZoomStep(1.15)}
          onZoomReset={() => commitCamera({ ...cameraRef.current, zoom: 1 })}
          onZoomFit={handleFitView}
          fitTitle="Fit graph to view"
        />
      </div>

      {/* Optional Collapsible Right Drawer (Closed by Default) */}
      <EcoFlowInspectorDrawer
        store={store}
        doc={doc}
        mode={drawerMode}
        selectedNode={selectedNode}
        artboards={artboards}
        onChangeMode={setDrawerMode}
        onAddMotionAssetCard={handleAddMotionAssetFromDrawer}
        onSaveSceneItemToAssets={handleSaveSceneItemToAssets}
        onTestTriggerNode={handleTestTriggerNode}
        onResetPreview={resetPreviewRuntime}
        onOpenEcoMotion={onOpenEcoMotion}
      />

      {/* Floating Cursor-Anchored Quick-Add Context Menu */}
      {quickAdd !== null ? (
        <EcoFlowQuickAddMenu
          doc={doc}
          position={{ x: quickAdd.screenX, y: quickAdd.screenY }}
          wireFilter={wireFilterForQuickAdd}
          onSelect={handleQuickAddSelect}
          onClose={() => setQuickAdd(null)}
        />
      ) : null}
    </div>
  );
}

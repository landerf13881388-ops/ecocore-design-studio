import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePanelsI18n } from './i18n-panels';
import type {
  ActiveVariantTransition,
  DocumentStore,
  MotionNodeRuntime,
  MotionPointerEvent,
  NodeId,
  NodeMap,
  PrototypeDeviceId,
  PrototypeEasing,
  PrototypeInteraction,
  PrototypeOverlayEntry,
  PrototypePlayerState,
  PrototypeScaleMode,
  PrototypeScrollAnimation,
  PrototypeStageBg,
  PrototypeTransition,
  PrototypeTransitionDirection,
  Rect,
  VariableMap,
  Vec2,
} from '../engine';
import {
  advanceEcoFlowRuntime,
  advanceMotionRuntimes,
  applyToPoint,
  buildScrolledFrameNodes,
  collectCompletedMotionClips,
  collectEcoFlowHotspots,
  collectEcoFlowTextInputOverlays,
  collectFrameHotspots,
  collectFrameMotionNodes,
  collectKeyInteractions,
  collectMotionHotspots,
  collectScrollThresholdMatches,
  collectVariantInstanceAfterDelays,
  collectVariantInstanceHotspots,
  composeFrameWithMotion,
  composeFrameWithVariantInstances,
  composePinnedLayersIntoArtboard,
  composeSceneWithEcoFlow,
  computeFrameContentSize,
  computeSmartAnimateFrame,
  createCamera,
  createEcoFlowRuntimeState,
  createInitialMotionRuntimes,
  createPrototypePlayerState,
  descendantsOf,
  dispatchEcoFlowLayerEvent,
  dispatchEcoFlowLayerEventFromHits,
  dispatchEcoFlowPageLoad,
  dispatchEcoFlowTextInputEvent,
  evaluateEasing,
  executeEcoFlowFetchCommand,
  findContainingArtboardId,
  findScrollableFrameAtPoint,
  getEcoFlowOwnedMotionKeys,
  getEcoFlowPinnedLayerIds,
  getEcoFlowPinnedMotionOwnerIds,
  goBackPrototypePlayer,
  hasActiveEcoFlowAnimations,
  hasInteractiveMotionTrigger,
  hitTestAll,
  imageSurfaceRefillPending,
  invert,
  listPrototypeFrames,
  markImageResampleGesture,
  normalizePrototypeSettings,
  notifyEcoFlowMotionProgress,
  pointHitsNode,
  PROTOTYPE_DEVICE_PRESETS,
  renderDocument,
  resetUnpinnedEcoFlowCardsOnArtboard,
  resolveDevicePreset,
  resolveDragTriggerMatch,
  resolveEcoFlowFetchResult,
  resolveEcoFlowMotionCardTarget,
  resolveEcoFlowStartArtboard,
  resolveEffectiveViewport,
  resolveInitialPrototypeScaleMode,
  resolveInteractiveHotspotMatches,
  resolveMotionHitTarget,
  resolveOverlayPlacement,
  resolvePrototypeFlows,
  resolveRuntimeVariables,
  resolveSmartMotionPinLayerIds,
  resolveVariantInstanceHotspotMatches,
  restartPrototypePlayer,
  stepPrototypePlayerBatch,
  transitionMotionRuntimesForArtboardEntry,
  triggerMotionClipByCommand,
  triggerMotionRuntime,
  type EcoFlowDispatchResult,
  type EcoFlowFetchCommand,
  type EcoFlowRuntimeState,
  type FrameHotspotRect,
  type MotionHitTarget,
  worldBounds,
  worldMatrix,
} from '../engine';
import { ArrowLeftIcon, PauseIcon, PlayIcon, RestartIcon } from './icons';
import { StudioSelect } from './StudioSelect';
import { computeEffectivePresentDpr, useStudioPreferences } from './studio-preferences';
import { useDocumentForPanel } from './useDocument';

export interface PrototypePlayerProps {
  readonly open: boolean;
  readonly store: DocumentStore;
  readonly initialFlowId?: string | null;
  readonly initialArtboardId?: NodeId | null;
  readonly onClose: () => void;
}

interface ActiveTransition {
  readonly fromFrameId: NodeId;
  readonly toFrameId: NodeId;
  readonly transition: PrototypeTransition;
  readonly reversed: boolean;
  readonly fromScrollX: number;
  readonly fromScrollY: number;
  readonly toScrollX: number;
  readonly toScrollY: number;
  readonly startedAt: number;
}

interface RunningVariantTransition {
  readonly fromVariantId: NodeId;
  readonly toVariantId: NodeId;
  readonly transition: PrototypeTransition;
  readonly startedAt: number;
}

interface RunningScrollAnim {
  readonly anim: PrototypeScrollAnimation;
  readonly startedAt: number;
}

interface PointerDragSession {
  readonly pointerId: number;
  readonly startClientX: number;
  readonly startClientY: number;
  lastClientX: number;
  lastClientY: number;
  lastTime: number;
  readonly startLocal: Vec2;
  readonly targetNestedId: NodeId | null;
  readonly targetMaxX: number;
  readonly targetMaxY: number;
  readonly targetOverflow: 'none' | 'vertical' | 'horizontal' | 'both';
  readonly startScrollX: number;
  readonly startScrollY: number;
  readonly hasDragTrigger: boolean;
  readonly dragTriggerNodeId: NodeId | null;
  readonly startedOnInteractive: boolean;
  vx: number;
  vy: number;
  moved: boolean;
}

interface InertiaSession {
  readonly nestedId: NodeId | null;
  readonly maxX: number;
  readonly maxY: number;
  vx: number;
  vy: number;
  lastTime: number;
}

function directionOffset(
  direction: PrototypeTransitionDirection,
  width: number,
  height: number,
  reversed: boolean,
): { dx: number; dy: number } {
  const sign = reversed ? -1 : 1;
  switch (direction) {
    case 'left':
      return { dx: width * sign, dy: 0 };
    case 'right':
      return { dx: -width * sign, dy: 0 };
    case 'top':
      return { dx: 0, dy: height * sign };
    case 'bottom':
      return { dx: 0, dy: -height * sign };
  }
}

function cssEasingFor(easing: PrototypeEasing): string {
  switch (easing) {
    case 'linear':
      return 'linear';
    case 'ease-in':
      return 'cubic-bezier(0.4, 0, 1, 1)';
    case 'ease-out':
      return 'cubic-bezier(0, 0, 0.2, 1)';
    case 'ease-in-out':
      return 'cubic-bezier(0.4, 0, 0.2, 1)';
    case 'spring':
      return 'cubic-bezier(0.22, 1.25, 0.36, 1)';
  }
}

function overlayEntranceAnim(transition: PrototypeTransition): {
  readonly name: string;
  readonly durationMs: number;
  readonly easing: string;
} {
  if (transition.type === 'instant' || transition.durationMs <= 0) {
    return { name: 'none', durationMs: 0, easing: 'linear' };
  }
  const easing = cssEasingFor(transition.easing);
  if (transition.type === 'dissolve' || transition.type === 'smart-animate') {
    return { name: 'proto-overlay-fade', durationMs: transition.durationMs, easing };
  }
  const dir = transition.direction ?? 'bottom';
  switch (dir) {
    case 'top':
      return { name: 'proto-overlay-from-bottom', durationMs: transition.durationMs, easing };
    case 'bottom':
      return { name: 'proto-overlay-from-top', durationMs: transition.durationMs, easing };
    case 'left':
      return { name: 'proto-overlay-from-right', durationMs: transition.durationMs, easing };
    case 'right':
      return { name: 'proto-overlay-from-left', durationMs: transition.durationMs, easing };
  }
}

function renderFrameDirect(
  ctx: CanvasRenderingContext2D,
  nodes: NodeMap,
  rootId: NodeId,
  frameId: NodeId,
  viewportWidth: number,
  viewportHeight: number,
  dpr: number,
  scrollOffsetX: number,
  scrollOffsetY: number,
  nestedScrolls: Readonly<Record<NodeId, Vec2>> | undefined,
  contentScale: number,
  variables: VariableMap,
  store: DocumentStore,
  onAssetChange?: () => void,
): void {
  const frame = nodes[frameId];
  if (frame === undefined || frame.type !== 'frame') return;

  const renderNodes = buildScrolledFrameNodes(
    nodes,
    frameId,
    scrollOffsetY,
    scrollOffsetX,
    nestedScrolls,
  );
  const wm = worldMatrix(renderNodes, frameId);
  const camera = createCamera({
    x: wm.e + scrollOffsetX,
    y: wm.f + scrollOffsetY,
    zoom: contentScale,
  });

  renderDocument(ctx, renderNodes, rootId, {
    camera,
    viewport: { width: viewportWidth, height: viewportHeight },
    pixelRatio: dpr,
    background: 'rgba(0, 0, 0, 0)',
    showGrid: false,
    artboards: [frameId],
    includeRoots: [frameId],
    cull: true,
    variables,
    resolveImageSource: (assetId: string) => store.assetStore.getObjectUrl(assetId),
    ...(onAssetChange !== undefined ? { onAssetChange } : {}),
    progressiveImageSurfaces: true,
  });
}

function renderFrameToScratchCanvas(
  scratch: HTMLCanvasElement,
  nodes: NodeMap,
  rootId: NodeId,
  frameId: NodeId,
  viewportWidth: number,
  viewportHeight: number,
  dpr: number,
  scrollOffsetX: number,
  scrollOffsetY: number,
  nestedScrolls: Readonly<Record<NodeId, Vec2>> | undefined,
  contentScale: number,
  variables: VariableMap,
  store: DocumentStore,
  onAssetChange?: () => void,
): HTMLCanvasElement | null {
  const frame = nodes[frameId];
  if (frame === undefined || frame.type !== 'frame') return null;
  const pixelW = Math.max(1, Math.round(viewportWidth * dpr));
  const pixelH = Math.max(1, Math.round(viewportHeight * dpr));
  if (scratch.width !== pixelW || scratch.height !== pixelH) {
    scratch.width = pixelW;
    scratch.height = pixelH;
  }
  const sctx = scratch.getContext('2d');
  if (sctx === null) return null;
  sctx.setTransform(1, 0, 0, 1, 0, 0);
  sctx.clearRect(0, 0, pixelW, pixelH);

  renderFrameDirect(
    sctx,
    nodes,
    rootId,
    frameId,
    viewportWidth,
    viewportHeight,
    dpr,
    scrollOffsetX,
    scrollOffsetY,
    nestedScrolls,
    contentScale,
    variables,
    store,
    onAssetChange,
  );
  return scratch;
}

function drawFrameToContext(
  ctx: CanvasRenderingContext2D,
  scratch: HTMLCanvasElement,
  nodes: NodeMap,
  rootId: NodeId,
  frameId: NodeId,
  viewportWidth: number,
  viewportHeight: number,
  dpr: number,
  scrollOffsetX: number,
  scrollOffsetY: number,
  nestedScrolls: Readonly<Record<NodeId, Vec2>> | undefined,
  contentScale: number,
  variables: VariableMap,
  store: DocumentStore,
  onAssetChange?: () => void,
): void {
  const rendered = renderFrameToScratchCanvas(
    scratch,
    nodes,
    rootId,
    frameId,
    viewportWidth,
    viewportHeight,
    dpr,
    scrollOffsetX,
    scrollOffsetY,
    nestedScrolls,
    contentScale,
    variables,
    store,
    onAssetChange,
  );
  if (rendered !== null) {
    ctx.drawImage(rendered, 0, 0, viewportWidth, viewportHeight);
  }
}

function traceRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  radii: readonly [number, number, number, number],
): void {
  const [tl, tr, br, bl] = radii;
  ctx.beginPath();
  ctx.moveTo(tl, 0);
  ctx.lineTo(w - tr, 0);
  if (tr > 0) ctx.arcTo(w, 0, w, tr, tr);
  ctx.lineTo(w, h - br);
  if (br > 0) ctx.arcTo(w, h, w - br, h, br);
  ctx.lineTo(bl, h);
  if (bl > 0) ctx.arcTo(0, h, 0, h - bl, bl);
  ctx.lineTo(0, tl);
  if (tl > 0) ctx.arcTo(0, 0, tl, 0, tl);
  ctx.closePath();
}

function drawHotspotHint(
  ctx: CanvasRenderingContext2D,
  spot: FrameHotspotRect,
  scrollOffsetX: number,
  scrollOffsetY: number,
  contentScale: number,
  isActiveMotionToggle: boolean,
): void {
  const fillStyle = isActiveMotionToggle
    ? 'rgba(139, 92, 246, 0.22)'
    : 'rgba(59, 130, 246, 0.16)';
  const strokeStyle = isActiveMotionToggle ? '#A78BFA' : '#3B82F6';
  const offsetX = spot.fixed ? 0 : -scrollOffsetX;
  const offsetY = spot.fixed ? 0 : -scrollOffsetY;

  ctx.save();
  ctx.fillStyle = fillStyle;
  ctx.strokeStyle = strokeStyle;

  if (spot.frameMatrix !== undefined && spot.localSize !== undefined) {
    const m = spot.frameMatrix;
    const { width: w, height: h } = spot.localSize;
    ctx.scale(contentScale, contentScale);
    ctx.translate(offsetX, offsetY);
    ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
    const scaleApprox = Math.max(
      0.05,
      contentScale * Math.sqrt(Math.max(1e-6, Math.abs(m.a * m.d - m.b * m.c))),
    );
    ctx.lineWidth = 2 / scaleApprox;

    if (spot.shape === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(w / 2, h / 2, Math.max(0.5, w / 2), Math.max(0.5, h / 2), 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (spot.shape === 'rounded' && spot.cornerRadii !== undefined) {
      traceRoundedRectPath(ctx, w, h, spot.cornerRadii);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.fillRect(0, 0, w, h);
      ctx.strokeRect(0, 0, w, h);
    }

    if (isActiveMotionToggle) {
      const dotR = 4 / scaleApprox;
      ctx.beginPath();
      ctx.arc(Math.max(dotR * 1.5, w - dotR * 2), dotR * 2, dotR, 0, Math.PI * 2);
      ctx.fillStyle = '#34D399';
      ctx.fill();
    }
  } else {
    const xLocal = spot.rect.x + offsetX;
    const yLocal = spot.rect.y + offsetY;
    ctx.lineWidth = 2;
    ctx.fillRect(
      xLocal * contentScale,
      yLocal * contentScale,
      spot.rect.width * contentScale,
      spot.rect.height * contentScale,
    );
    ctx.strokeRect(
      xLocal * contentScale,
      yLocal * contentScale,
      spot.rect.width * contentScale,
      spot.rect.height * contentScale,
    );
  }
  ctx.restore();
}

function computeNodeViewportRect(
  scrolledNodes: NodeMap,
  frameId: NodeId,
  nodeId: NodeId,
  scrollOffsetX: number,
  scrollOffsetY: number,
  pixelScale: number,
): Rect | undefined {
  const wb = worldBounds(scrolledNodes, nodeId);
  const inv = invert(worldMatrix(scrolledNodes, frameId));
  if (wb === null || inv === null) return undefined;
  const tl = applyToPoint(inv, { x: wb.x, y: wb.y });
  const br = applyToPoint(inv, { x: wb.x + wb.width, y: wb.y + wb.height });
  const minX = Math.min(tl.x, br.x) - scrollOffsetX;
  const minY = Math.min(tl.y, br.y) - scrollOffsetY;
  return {
    x: minX * pixelScale,
    y: minY * pixelScale,
    width: Math.abs(br.x - tl.x) * pixelScale,
    height: Math.abs(br.y - tl.y) * pixelScale,
  };
}

export function PrototypePlayer({
  open,
  store,
  initialFlowId = null,
  initialArtboardId = null,
  onClose,
}: PrototypePlayerProps) {
  const { p } = usePanelsI18n();
  const doc = useDocumentForPanel(store);
  const docSettings = useMemo(
    () => normalizePrototypeSettings(doc.prototypeSettings),
    [doc.prototypeSettings],
  );
  const flows = useMemo(
    () => resolvePrototypeFlows(doc.nodes, doc.rootId, doc.flows),
    [doc.nodes, doc.rootId, doc.flows],
  );
  const allFrames = useMemo(
    () => listPrototypeFrames(doc.nodes, doc.rootId),
    [doc.nodes, doc.rootId],
  );

  const [studioPrefs] = useStudioPreferences();
  const [scaleMode, setScaleMode] = useState<PrototypeScaleMode>(() => {
    const picked = flows.find((f) => f.id === initialFlowId) ?? flows[0] ?? null;
    const explicitBoard =
      initialFlowId === null &&
      initialArtboardId !== null &&
      doc.nodes[initialArtboardId]?.type === 'frame'
        ? initialArtboardId
        : null;
    const efStart = initialFlowId === null && explicitBoard === null ? resolveEcoFlowStartArtboard(doc) : null;
    return resolveInitialPrototypeScaleMode(
      doc.nodes,
      explicitBoard ?? efStart ?? picked?.startFrameId ?? null,
      doc.prototypeSettings,
    );
  });
  const [deviceId, setDeviceId] = useState<PrototypeDeviceId>(docSettings.device);
  const [stageBg, setStageBg] = useState<PrototypeStageBg>(docSettings.backgroundColor);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showHotspots, setShowHotspots] = useState(false);
  const [flashHotspots, setFlashHotspots] = useState(false);
  const [hoverCursor, setHoverCursor] = useState(false);
  const [isDraggingScroll, setIsDraggingScroll] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [isScreenTransitioning, setIsScreenTransitioning] = useState(false);
  const [variantAnimTick, setVariantAnimTick] = useState(0);
  const [motionTick, setMotionTick] = useState(0);
  const [motionPaused, setMotionPaused] = useState(false);
  const [assetVersion, setAssetVersion] = useState(0);
  const [viewportSize, setViewportSize] = useState({ width: 1200, height: 760 });
  const [playerState, setPlayerState] = useState<PrototypePlayerState>(() => {
    const picked = flows.find((f) => f.id === initialFlowId) ?? flows[0] ?? null;
    const explicitBoard =
      initialFlowId === null &&
      initialArtboardId !== null &&
      doc.nodes[initialArtboardId]?.type === 'frame'
        ? initialArtboardId
        : null;
    const efStart = initialFlowId === null && explicitBoard === null ? resolveEcoFlowStartArtboard(doc) : null;
    return createPrototypePlayerState(explicitBoard ?? efStart ?? picked?.startFrameId ?? null, picked?.id ?? null);
  });

  const playerRootRef = useRef<HTMLDivElement | null>(null);
  const stageHostRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const mainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const scratchARef = useRef<HTMLCanvasElement | null>(null);
  const scratchBRef = useRef<HTMLCanvasElement | null>(null);
  const assetBumpRafRef = useRef<number | null>(null);
  const imageSettleTimerRef = useRef<number | null>(null);
  const transitionRef = useRef<ActiveTransition | null>(null);
  const variantTransitionsRef = useRef<Map<NodeId, RunningVariantTransition>>(new Map());
  const scrollAnimRef = useRef<RunningScrollAnim | null>(null);
  const scrollAnimRafRef = useRef<number | null>(null);
  const inertiaRef = useRef<InertiaSession | null>(null);
  const inertiaRafRef = useRef<number | null>(null);
  const dragSessionRef = useRef<PointerDragSession | null>(null);
  const suppressNextClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);
  const skipNextPageLoadFrameRef = useRef<NodeId | null>(null);
  const motionRuntimesRef = useRef<Readonly<Record<NodeId, MotionNodeRuntime>>>({});
  const ecoFlowRuntimeRef = useRef<EcoFlowRuntimeState>(createEcoFlowRuntimeState(doc));
  const ecoFlowFetchEpochRef = useRef(0);
  const mountedRef = useRef(true);
  const hoveredEcoFlowLayerRef = useRef<NodeId | null>(null);
  const motionPausedRef = useRef(false);
  motionPausedRef.current = motionPaused;
  const pausedAtRef = useRef<number | null>(null);
  const hoveredMotionIdRef = useRef<MotionHitTarget | null>(null);
  const pressedMotionIdRef = useRef<MotionHitTarget | null>(null);
  const rafRef = useRef<number | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const hoveredNodeRef = useRef<NodeId | null>(null);
  const hoveredInstanceRef = useRef<NodeId | null>(null);
  const hoverSnapshotRef = useRef<PrototypePlayerState | null>(null);
  const hoverRegionRef = useRef<Rect | null>(null);
  const pressedSnapshotRef = useRef<PrototypePlayerState | null>(null);
  const flowsRef = useRef(flows);
  flowsRef.current = flows;
  const docRef = useRef(doc);
  docRef.current = doc;
  const docNodesRef = useRef(doc.nodes);
  docNodesRef.current = doc.nodes;
  const docRawSettingsRef = useRef(doc.prototypeSettings);
  docRawSettingsRef.current = doc.prototypeSettings;
  const docSettingsRef = useRef(docSettings);
  docSettingsRef.current = docSettings;
  const wasOpenRef = useRef(false);
  const lastInitialFlowRef = useRef<string | null>(initialFlowId);
  const lastInitialArtboardRef = useRef<NodeId | null>(initialArtboardId);

  const getScratchCanvas = useCallback((ref: React.MutableRefObject<HTMLCanvasElement | null>) => {
    if (ref.current === null) {
      ref.current = document.createElement('canvas');
    }
    return ref.current;
  }, []);

  const invalidateAssets = useCallback(() => {
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      setAssetVersion((v) => v + 1);
      return;
    }
    if (assetBumpRafRef.current !== null) return;
    assetBumpRafRef.current = window.requestAnimationFrame(() => {
      assetBumpRafRef.current = null;
      setAssetVersion((v) => v + 1);
    });
  }, []);

  const scheduleImageSettle = useCallback((delayMs = 180) => {
    if (typeof window === 'undefined' || typeof window.setTimeout !== 'function') return;
    if (imageSettleTimerRef.current !== null) window.clearTimeout(imageSettleTimerRef.current);
    imageSettleTimerRef.current = window.setTimeout(() => {
      imageSettleTimerRef.current = null;
      setAssetVersion((v) => v + 1);
    }, delayMs);
  }, []);

  // Subscribe to async image source readiness while Present is open so late-decoding
  // 2K images immediately paint without staying blank.
  useEffect(() => {
    if (!open) return;
    return store.assetStore.onSourceReady(invalidateAssets);
  }, [open, store, invalidateAssets]);

  const cancelScrollAnimations = useCallback(() => {
    scrollAnimRef.current = null;
    if (scrollAnimRafRef.current !== null) {
      window.cancelAnimationFrame(scrollAnimRafRef.current);
      scrollAnimRafRef.current = null;
    }
    inertiaRef.current = null;
    if (inertiaRafRef.current !== null) {
      window.cancelAnimationFrame(inertiaRafRef.current);
      inertiaRafRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      ecoFlowFetchEpochRef.current += 1;
    };
  }, []);

  // Reset player state & sync document PrototypeSettings ONLY when opening or switching initialFlowId / initialArtboardId.
  useEffect(() => {
    if (!open) {
      ecoFlowFetchEpochRef.current += 1;
      wasOpenRef.current = false;
      transitionRef.current = null;
      variantTransitionsRef.current.clear();
      skipNextPageLoadFrameRef.current = null;
      setIsScreenTransitioning(false);
      cancelScrollAnimations();
      return;
    }
    const flowChanged = lastInitialFlowRef.current !== initialFlowId;
    const artboardChanged = lastInitialArtboardRef.current !== initialArtboardId;
    if (!wasOpenRef.current || flowChanged || artboardChanged) {
      wasOpenRef.current = true;
      lastInitialFlowRef.current = initialFlowId;
      lastInitialArtboardRef.current = initialArtboardId;
      const latestSettings = docSettingsRef.current;
      const latestFlows = flowsRef.current;
      const latestDoc = docRef.current;
      const picked = latestFlows.find((f) => f.id === initialFlowId) ?? latestFlows[0] ?? null;
      const explicitBoard =
        initialFlowId === null &&
        initialArtboardId !== null &&
        latestDoc.nodes[initialArtboardId]?.type === 'frame'
          ? initialArtboardId
          : null;
      const efStart =
        initialFlowId === null && explicitBoard === null
          ? resolveEcoFlowStartArtboard(latestDoc)
          : null;
      const fallbackFirstFrame =
        listPrototypeFrames(latestDoc.nodes, latestDoc.rootId)[0]?.id ?? null;
      const startFrameId = explicitBoard ?? efStart ?? picked?.startFrameId ?? fallbackFirstFrame;

      setDeviceId(latestSettings.device);
      setScaleMode(
        resolveInitialPrototypeScaleMode(
          docNodesRef.current,
          startFrameId,
          docRawSettingsRef.current,
        ),
      );
      setStageBg(latestSettings.backgroundColor);

      cancelScrollAnimations();
      transitionRef.current = null;
      variantTransitionsRef.current.clear();
      hoveredMotionIdRef.current = null;
      pressedMotionIdRef.current = null;
      hoveredEcoFlowLayerRef.current = null;
      motionPausedRef.current = false;
      pausedAtRef.current = null;
      setMotionPaused(false);
      ecoFlowRuntimeRef.current = createEcoFlowRuntimeState(latestDoc, undefined, startFrameId);
      // Prime Auto clips immediately from 0ms rest pose on Present open so they never stall.
      motionRuntimesRef.current =
        startFrameId !== null
          ? createInitialMotionRuntimes(docNodesRef.current, startFrameId, performance.now())
          : {};
      setMotionTick((t) => t + 1);
      setIsScreenTransitioning(false);
      hoveredNodeRef.current = null;
      hoveredInstanceRef.current = null;
      hoverSnapshotRef.current = null;
      hoverRegionRef.current = null;
      pressedSnapshotRef.current = null;
      skipNextPageLoadFrameRef.current = null;
      const freshState = createPrototypePlayerState(startFrameId, picked?.id ?? null);
      // Sync ref immediately so sibling effects in the same commit never dispatch stale
      // page-load timers for the previous session's artboard.
      playerStateRef.current = freshState;
      setPlayerState(freshState);
      setCopiedUrl(false);
    }
  }, [open, initialFlowId, initialArtboardId, cancelScrollAnimations]);

  const ecoFlowOwnedMotionKeys = useMemo(() => getEcoFlowOwnedMotionKeys(doc), [doc]);
  const ecoFlowPinnedIds = useMemo(() => getEcoFlowPinnedLayerIds(doc), [doc]);
  const ecoFlowPinnedMotionOwnerIds = useMemo(() => getEcoFlowPinnedMotionOwnerIds(doc), [doc]);
  const ecoFlowInteractiveLayerIds = useMemo(() => {
    const ids = new Set<NodeId>();
    const graph = doc.ecoFlow;
    if (graph === undefined) return ids;
    for (const node of graph.nodes) {
      if (node.kind === 'layer-event') {
        const cfgEvent = (typeof node.config.event === 'string' ? node.config.event : 'click')
          .trim()
          .toLowerCase();
        if (cfgEvent === 'key') continue;
        if (typeof node.config.targetNodeId === 'string' && node.config.targetNodeId.length > 0) {
          ids.add(node.config.targetNodeId);
        }
      } else if (node.kind === 'ecomotion-card') {
        const resolved = resolveEcoFlowMotionCardTarget(doc, node);
        if (resolved.missing || resolved.clip === undefined) continue;
        const triggerOverride =
          typeof node.config.triggerOverride === 'string' ? node.config.triggerOverride : 'auto';
        if (triggerOverride === 'manual') continue;
        const effectiveTrigger: string =
          triggerOverride === 'auto' ? resolved.clip.trigger : triggerOverride;
        if (effectiveTrigger === 'auto') continue;
        const customHit =
          typeof node.config.hitTargetNodeId === 'string' && node.config.hitTargetNodeId.length > 0
            ? (node.config.hitTargetNodeId as NodeId)
            : undefined;
        if (customHit !== undefined) {
          ids.add(customHit);
        } else {
          const smartIds = resolveSmartMotionPinLayerIds(doc, resolved.sourceNodeId, resolved.clip);
          for (const sid of smartIds) ids.add(sid);
          if (resolved.sourceNodeId !== undefined && doc.nodes[resolved.sourceNodeId]?.parent !== doc.rootId) {
            ids.add(resolved.sourceNodeId);
          }
        }
      }
    }
    return ids;
  }, [doc]);

  // Initialize In-Place Keyframe Motion & EcoFlow runtimes whenever entering a frame or editing doc nodes.
  useEffect(() => {
    if (!open || playerState.currentFrameId === null) {
      motionRuntimesRef.current = {};
      ecoFlowRuntimeRef.current = createEcoFlowRuntimeState(doc);
      hoveredEcoFlowLayerRef.current = null;
      return;
    }
    // Wait for fresh state commit when reopening Present from a different artboard.
    if (playerStateRef.current.currentFrameId !== playerState.currentFrameId) {
      return;
    }
    // Skip duplicate page-load dispatch when handleRestart already initialized this start artboard.
    if (skipNextPageLoadFrameRef.current === playerState.currentFrameId) {
      skipNextPageLoadFrameRef.current = null;
      return;
    }
    hoveredMotionIdRef.current = null;
    pressedMotionIdRef.current = null;
    hoveredEcoFlowLayerRef.current = null;
    motionPausedRef.current = false;
    pausedAtRef.current = null;
    setMotionPaused(false);
    const now = performance.now();
    // Preserve pinned motion owners AND outgoing artboard finished poses during dissolve fade-out,
    // while cleanly resetting non-pinned runtimes belonging to the newly entered artboard!
    motionRuntimesRef.current = transitionMotionRuntimesForArtboardEntry(
      doc.nodes,
      doc.rootId,
      motionRuntimesRef.current,
      playerState.currentFrameId,
      ecoFlowPinnedMotionOwnerIds,
      now,
    );
    const resetRuntime = resetUnpinnedEcoFlowCardsOnArtboard(
      doc,
      ecoFlowRuntimeRef.current,
      playerState.currentFrameId,
    );
    const loaded = dispatchEcoFlowPageLoad(
      doc,
      resetRuntime,
      playerState.currentFrameId,
      now,
    );
    ecoFlowRuntimeRef.current = loaded.state;
    if (loaded.motionCommands.length > 0) {
      let nextRuntimes = motionRuntimesRef.current;
      for (const cmd of loaded.motionCommands) {
        const tl = doc.nodes[cmd.ownerNodeId]?.motion;
        if (tl === undefined) continue;
        const mode = cmd.command === 'scrub' ? 'toggle' : cmd.command;
        const updated = triggerMotionClipByCommand(
          tl,
          nextRuntimes[cmd.ownerNodeId],
          cmd.ownerNodeId,
          cmd.clipId,
          mode,
          now,
        );
        if (updated !== null) {
          nextRuntimes = { ...nextRuntimes, [cmd.ownerNodeId]: updated };
        }
      }
      motionRuntimesRef.current = nextRuntimes;
    }
    if (loaded.fetchCommands !== undefined && loaded.fetchCommands.length > 0) {
      const epoch = ecoFlowFetchEpochRef.current;
      for (const cmd of loaded.fetchCommands) {
        void executeEcoFlowFetchCommand(cmd).then((outcome) => {
          if (!mountedRef.current || ecoFlowFetchEpochRef.current !== epoch) return;
          const doneNow = performance.now();
          const res = resolveEcoFlowFetchResult(
            docRef.current,
            ecoFlowRuntimeRef.current,
            cmd.nodeId,
            outcome,
            doneNow,
          );
          applyEcoFlowDispatchResultRef.current(res, doneNow);
        });
      }
    }
    setMotionTick((t) => t + 1);
  }, [open, playerState.currentFrameId, doc, ecoFlowPinnedMotionOwnerIds]);

  const handleToggleMotionPause = useCallback(() => {
    if (motionPausedRef.current) {
      const now = performance.now();
      const resumed: Record<NodeId, MotionNodeRuntime> = {};
      for (const [id, rt] of Object.entries(motionRuntimesRef.current)) {
        const nextClipStates =
          rt.clipStates !== undefined
            ? Object.fromEntries(
                Object.entries(rt.clipStates).map(([cid, cs]) => [
                  cid,
                  cs.playing ? { ...cs, lastTickMs: now } : cs,
                ]),
              )
            : undefined;
        resumed[id] = {
          ...rt,
          ...(rt.playing ? { lastTickMs: now } : {}),
          ...(nextClipStates !== undefined ? { clipStates: nextClipStates } : {}),
        };
      }
      motionRuntimesRef.current = resumed;
      pausedAtRef.current = null;
      motionPausedRef.current = false;
      setMotionPaused(false);
      setMotionTick((t) => t + 1);
    } else {
      pausedAtRef.current = performance.now();
      motionPausedRef.current = true;
      setMotionPaused(true);
    }
  }, []);

  const dispatchMotionEvent = useCallback(
    (nodeId: NodeId, event: MotionPointerEvent, targetClipId?: string): boolean => {
      const timeline = doc.nodes[nodeId]?.motion;
      if (timeline === undefined) return false;
      if (motionPausedRef.current) {
        pausedAtRef.current = null;
        motionPausedRef.current = false;
        setMotionPaused(false);
      }
      const nextRt = triggerMotionRuntime(
        timeline,
        motionRuntimesRef.current[nodeId],
        nodeId,
        event,
        performance.now(),
        targetClipId,
      );
      if (nextRt === null) return false;
      motionRuntimesRef.current = {
        ...motionRuntimesRef.current,
        [nodeId]: nextRt,
      };
      setMotionTick((t) => t + 1);
      return true;
    },
    [doc.nodes],
  );

  const applyEcoFlowDispatchResultRef = useRef<
    (result: EcoFlowDispatchResult, now: number) => boolean
  >(() => false);

  const dispatchEcoFlowFetchCommands = useCallback((commands: readonly EcoFlowFetchCommand[]) => {
    if (commands.length === 0) return;
    const epoch = ecoFlowFetchEpochRef.current;
    for (const cmd of commands) {
      void executeEcoFlowFetchCommand(cmd).then((outcome) => {
        if (!mountedRef.current || ecoFlowFetchEpochRef.current !== epoch) return;
        const doneNow = performance.now();
        const resolved = resolveEcoFlowFetchResult(
          docRef.current,
          ecoFlowRuntimeRef.current,
          cmd.nodeId,
          outcome,
          doneNow,
        );
        applyEcoFlowDispatchResultRef.current(resolved, doneNow);
      });
    }
  }, []);

  const applyEcoFlowDispatchResult = useCallback(
    (result: EcoFlowDispatchResult, now: number): boolean => {
      ecoFlowRuntimeRef.current = result.state;
      if (result.motionCommands.length > 0) {
        if (motionPausedRef.current) {
          pausedAtRef.current = null;
          motionPausedRef.current = false;
          setMotionPaused(false);
        }
        let nextRuntimes = motionRuntimesRef.current;
        for (const cmd of result.motionCommands) {
          const tl = doc.nodes[cmd.ownerNodeId]?.motion;
          if (tl === undefined) continue;
          const mode = cmd.command === 'scrub' ? 'toggle' : cmd.command;
          const updated = triggerMotionClipByCommand(
            tl,
            nextRuntimes[cmd.ownerNodeId],
            cmd.ownerNodeId,
            cmd.clipId,
            mode,
            now,
          );
          if (updated !== null) {
            nextRuntimes = { ...nextRuntimes, [cmd.ownerNodeId]: updated };
          }
        }
        motionRuntimesRef.current = nextRuntimes;
      }

      for (const nav of result.navigationCommands) {
        if (nav.kind === 'back') {
          const backRes = goBackPrototypePlayer(playerStateRef.current);
          if (backRes.changed) {
            playerStateRef.current = backRes.nextState;
            setPlayerState(backRes.nextState);
          }
        } else if (nav.kind === 'navigate') {
          const curId = playerStateRef.current.currentFrameId;
          if (curId !== null && doc.nodes[nav.targetArtboardId] !== undefined) {
            const nextState: PrototypePlayerState = {
              ...playerStateRef.current,
              currentFrameId: nav.targetArtboardId,
              history: [
                ...playerStateRef.current.history,
                {
                  frameId: curId,
                  transition: {
                    type: nav.transitionType,
                    durationMs: nav.durationMs,
                    easing: nav.easing,
                  },
                  scrollOffsetX: playerStateRef.current.scrollOffsetX,
                  scrollOffsetY: playerStateRef.current.scrollOffsetY,
                },
              ],
              overlays: [],
              scrollOffsetX: 0,
              scrollOffsetY: 0,
              nestedScrolls: {},
            };
            if (nav.transitionType !== 'instant' && nav.durationMs > 0) {
              transitionRef.current = {
                fromFrameId: curId,
                toFrameId: nav.targetArtboardId,
                transition: {
                  type: nav.transitionType,
                  durationMs: nav.durationMs,
                  easing: nav.easing,
                },
                reversed: false,
                fromScrollX: playerStateRef.current.scrollOffsetX,
                fromScrollY: playerStateRef.current.scrollOffsetY,
                toScrollX: 0,
                toScrollY: 0,
                startedAt: now,
              };
              setIsScreenTransitioning(true);
            } else {
              transitionRef.current = null;
              setIsScreenTransitioning(false);
            }
            playerStateRef.current = nextState;
            setPlayerState(nextState);
          }
        } else if (nav.kind === 'open-overlay') {
          if (doc.nodes[nav.targetArtboardId] !== undefined) {
            const nextOverlay: PrototypeOverlayEntry = {
              frameId: nav.targetArtboardId,
              position: 'center',
              closeOnOutsideClick: nav.closeOnOutsideClick,
              backdropOpacity: 0.42,
              backdropBlur: 0,
              transition: {
                type: 'dissolve',
                durationMs: 220,
                easing: 'ease-out',
              },
            };
            const nextState: PrototypePlayerState = {
              ...playerStateRef.current,
              overlays: [...playerStateRef.current.overlays, nextOverlay],
            };
            playerStateRef.current = nextState;
            setPlayerState(nextState);
          }
        } else if (nav.kind === 'close-overlay') {
          if (playerStateRef.current.overlays.length > 0) {
            const nextState: PrototypePlayerState = {
              ...playerStateRef.current,
              overlays: playerStateRef.current.overlays.slice(0, -1),
            };
            playerStateRef.current = nextState;
            setPlayerState(nextState);
          }
        }
      }

      const hasFetchCommands = result.fetchCommands !== undefined && result.fetchCommands.length > 0;
      if (hasFetchCommands) {
        dispatchEcoFlowFetchCommands(result.fetchCommands!);
      }

      if (
        result.handled ||
        result.motionCommands.length > 0 ||
        result.navigationCommands.length > 0 ||
        hasFetchCommands
      ) {
        setMotionTick((t) => t + 1);
        return true;
      }
      return false;
    },
    [dispatchEcoFlowFetchCommands, doc.nodes],
  );
  applyEcoFlowDispatchResultRef.current = applyEcoFlowDispatchResult;

  const handleEcoFlowTextInputEvent = useCallback(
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
      applyEcoFlowDispatchResult(res, now);
    },
    [applyEcoFlowDispatchResult, doc],
  );

  // Keep fullscreen state synced with browser exit (Esc / F11).
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, [open]);

  // Track stage viewport dimensions cleanly.
  useEffect(() => {
    if (!open) return;
    const el = stageHostRef.current;
    if (el === null) return;
    const sync = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize({ width: rect.width, height: rect.height });
      }
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open]);

  const activeFlow = useMemo(
    () => flows.find((f) => f.id === playerState.flowId) ?? flows[0] ?? null,
    [flows, playerState.flowId],
  );

  const devicePreset = useMemo(
    () => resolveDevicePreset(deviceId, docSettings.customWidth, docSettings.customHeight),
    [deviceId, docSettings.customWidth, docSettings.customHeight],
  );

  const runtimeVariables = useMemo(
    () => resolveRuntimeVariables(doc.variables, playerState.variableOverrides),
    [doc.variables, playerState.variableOverrides],
  );

  const currentFrame =
    playerState.currentFrameId === null ? undefined : doc.nodes[playerState.currentFrameId];

  const resolvedViewport = useMemo(
    () =>
      resolveEffectiveViewport(
        doc.nodes,
        playerState.currentFrameId,
        {
          device: deviceId,
          customWidth: docSettings.customWidth,
          customHeight: docSettings.customHeight,
          scaleMode,
          backgroundColor: stageBg,
        },
        viewportSize,
      ),
    [
      doc.nodes,
      playerState.currentFrameId,
      deviceId,
      docSettings.customWidth,
      docSettings.customHeight,
      scaleMode,
      stageBg,
      viewportSize,
    ],
  );

  const {
    screenWidth,
    screenHeight,
    contentWidth,
    contentHeight,
    contentScale,
    displayScale,
    visibleFrameWidth,
    visibleFrameHeight,
    maxScrollX,
    maxScrollY,
  } = resolvedViewport;

  const hasFrameMotion = useMemo(() => {
    if (playerState.currentFrameId === null) return false;
    return collectFrameMotionNodes(doc.nodes, playerState.currentFrameId).length > 0;
  }, [doc.nodes, playerState.currentFrameId]);

  const activeHotspots = useMemo(() => {
    if (playerState.currentFrameId === null) return [];
    const regular = collectFrameHotspots(doc.nodes, playerState.currentFrameId);
    const variantSpots = collectVariantInstanceHotspots(
      doc.nodes,
      playerState.currentFrameId,
      playerState.variantStates,
    );
    const motionSpots = collectMotionHotspots(doc.nodes, playerState.currentFrameId);
    const ecoFlowSpots = collectEcoFlowHotspots(doc, doc.nodes, playerState.currentFrameId);
    if (variantSpots.length === 0 && motionSpots.length === 0 && ecoFlowSpots.length === 0) {
      return regular;
    }
    return [...regular, ...variantSpots, ...motionSpots, ...ecoFlowSpots];
  }, [doc, playerState.currentFrameId, playerState.variantStates]);

  const currentFrameIndex = useMemo(() => {
    if (playerState.currentFrameId === null) return -1;
    return allFrames.findIndex((f) => f.id === playerState.currentFrameId);
  }, [allFrames, playerState.currentFrameId]);

  const playerStateRef = useRef(playerState);
  playerStateRef.current = playerState;

  const maxScrollRef = useRef({ maxScrollX, maxScrollY });
  maxScrollRef.current = { maxScrollX, maxScrollY };

  // Smooth animated `Scroll to` runner.
  const startScrollAnimation = useCallback(
    (scrollAnim: PrototypeScrollAnimation) => {
      cancelScrollAnimations();
      scrollAnimRef.current = { anim: scrollAnim, startedAt: performance.now() };
      const tick = (now: number) => {
        const running = scrollAnimRef.current;
        if (running === null) return;
        const dur = Math.max(1, running.anim.transition.durationMs);
        const rawT = Math.min(1, Math.max(0, (now - running.startedAt) / dur));
        const easedT = evaluateEasing(running.anim.transition.easing, rawT);
        const curX = Math.round(running.anim.fromX + (running.anim.toX - running.anim.fromX) * easedT);
        const curY = Math.round(running.anim.fromY + (running.anim.toY - running.anim.fromY) * easedT);
        setPlayerState((prev) => {
          if (prev.scrollOffsetX === curX && prev.scrollOffsetY === curY) return prev;
          return { ...prev, scrollOffsetX: curX, scrollOffsetY: curY };
        });
        if (rawT < 1) {
          scrollAnimRafRef.current = window.requestAnimationFrame(tick);
        } else {
          scrollAnimRef.current = null;
          scrollAnimRafRef.current = null;
        }
      };
      scrollAnimRafRef.current = window.requestAnimationFrame(tick);
    },
    [cancelScrollAnimations],
  );

  const runInteractions = useCallback(
    (
      interactions: readonly PrototypeInteraction[],
      contextInstanceId?: NodeId,
      triggerRect?: Rect,
    ) => {
      if (interactions.length === 0) return;
      const result = stepPrototypePlayerBatch(
        playerStateRef.current,
        interactions,
        doc.nodes,
        contextInstanceId,
        {
          variables: doc.variables,
          maxScrollX: maxScrollRef.current.maxScrollX,
          maxScrollY: maxScrollRef.current.maxScrollY,
          triggerRect,
        },
      );
      if (!result.changed) return;
      if (result.motionTriggers !== undefined && result.motionTriggers.length > 0) {
        const now = performance.now();
        let nextRuntimes = motionRuntimesRef.current;
        let anyTriggered = false;
        for (const cmd of result.motionTriggers) {
          const tl = doc.nodes[cmd.nodeId]?.motion;
          if (tl === undefined) continue;
          const updated = triggerMotionClipByCommand(
            tl,
            nextRuntimes[cmd.nodeId],
            cmd.nodeId,
            cmd.clipId,
            cmd.mode,
            now,
          );
          if (updated !== null) {
            nextRuntimes = { ...nextRuntimes, [cmd.nodeId]: updated };
            anyTriggered = true;
          }
        }
        if (anyTriggered) {
          motionRuntimesRef.current = nextRuntimes;
          setMotionTick((t) => t + 1);
        }
      }
      if (result.animation !== undefined) {
        cancelScrollAnimations();
        if (
          result.animation.transition.type !== 'instant' &&
          result.animation.transition.durationMs > 0
        ) {
          transitionRef.current = {
            ...result.animation,
            startedAt: performance.now(),
          };
          setIsScreenTransitioning(true);
        } else {
          transitionRef.current = null;
          setIsScreenTransitioning(false);
        }
      }
      if (result.variantAnimation !== undefined) {
        const va = result.variantAnimation;
        if (va.transition.type !== 'instant' && va.transition.durationMs > 0) {
          variantTransitionsRef.current.set(va.instanceId, {
            fromVariantId: va.fromVariantId,
            toVariantId: va.toVariantId,
            transition: va.transition,
            startedAt: performance.now(),
          });
        } else {
          variantTransitionsRef.current.delete(va.instanceId);
        }
      }
      if (result.scrollAnimation !== undefined) {
        // Keep current scroll position as starting point and animate smoothly to target!
        const intermediateState: PrototypePlayerState = {
          ...result.nextState,
          scrollOffsetX: result.scrollAnimation.fromX,
          scrollOffsetY: result.scrollAnimation.fromY,
        };
        playerStateRef.current = intermediateState;
        setPlayerState(intermediateState);
        startScrollAnimation(result.scrollAnimation);
        return;
      }
      playerStateRef.current = result.nextState;
      setPlayerState(result.nextState);
    },
    [doc.nodes, doc.variables, cancelScrollAnimations, startScrollAnimation],
  );

  const applyRootScrollUpdate = useCallback(
    (nextX: number, nextY: number) => {
      const clampedX = Math.max(0, Math.min(maxScrollRef.current.maxScrollX, Math.round(nextX)));
      const clampedY = Math.max(0, Math.min(maxScrollRef.current.maxScrollY, Math.round(nextY)));
      const prev = playerStateRef.current;
      if (clampedX === prev.scrollOffsetX && clampedY === prev.scrollOffsetY) return;
      markImageResampleGesture(160);
      scheduleImageSettle(190);
      const prevY = prev.scrollOffsetY;
      const updated: PrototypePlayerState = {
        ...prev,
        scrollOffsetX: clampedX,
        scrollOffsetY: clampedY,
      };
      playerStateRef.current = updated;
      setPlayerState(updated);
      if (updated.currentFrameId !== null && clampedY !== prevY) {
        const scrollMatches = collectScrollThresholdMatches(
          doc.nodes,
          updated.currentFrameId,
          prevY,
          clampedY,
        );
        if (scrollMatches.length > 0) {
          runInteractions(scrollMatches);
        }
      }
    },
    [doc.nodes, runInteractions, scheduleImageSettle],
  );

  const applyNestedScrollUpdate = useCallback(
    (nestedId: NodeId, nextX: number, nextY: number, maxX: number, maxY: number) => {
      const clampedX = Math.max(0, Math.min(maxX, Math.round(nextX)));
      const clampedY = Math.max(0, Math.min(maxY, Math.round(nextY)));
      const prev = playerStateRef.current;
      const cur = prev.nestedScrolls[nestedId];
      if ((cur?.x ?? 0) === clampedX && (cur?.y ?? 0) === clampedY) return;
      markImageResampleGesture(160);
      scheduleImageSettle(190);
      const updated: PrototypePlayerState = {
        ...prev,
        nestedScrolls: {
          ...prev.nestedScrolls,
          [nestedId]: { x: clampedX, y: clampedY },
        },
      };
      playerStateRef.current = updated;
      setPlayerState(updated);
    },
    [scheduleImageSettle],
  );

  const startInertia = useCallback(
    (session: InertiaSession) => {
      cancelScrollAnimations();
      inertiaRef.current = session;
      const step = (now: number) => {
        const s = inertiaRef.current;
        if (s === null) return;
        const dt = Math.min(48, Math.max(4, now - s.lastTime));
        s.lastTime = now;
        const decay = Math.pow(0.92, dt / 16);
        s.vx *= decay;
        s.vy *= decay;
        if (Math.hypot(s.vx, s.vy) < 0.08) {
          inertiaRef.current = null;
          inertiaRafRef.current = null;
          return;
        }
        const dx = s.vx * dt;
        const dy = s.vy * dt;
        if (s.nestedId !== null) {
          const cur = playerStateRef.current.nestedScrolls[s.nestedId] ?? { x: 0, y: 0 };
          applyNestedScrollUpdate(s.nestedId, cur.x + dx, cur.y + dy, s.maxX, s.maxY);
        } else {
          const cur = playerStateRef.current;
          applyRootScrollUpdate(cur.scrollOffsetX + dx, cur.scrollOffsetY + dy);
        }
        inertiaRafRef.current = window.requestAnimationFrame(step);
      };
      inertiaRafRef.current = window.requestAnimationFrame(step);
    },
    [cancelScrollAnimations, applyNestedScrollUpdate, applyRootScrollUpdate],
  );

  const handleBack = useCallback(() => {
    const result = goBackPrototypePlayer(playerStateRef.current);
    if (!result.changed) return;
    cancelScrollAnimations();
    if (
      result.animation !== undefined &&
      result.animation.transition.type !== 'instant' &&
      result.animation.transition.durationMs > 0
    ) {
      transitionRef.current = {
        ...result.animation,
        startedAt: performance.now(),
      };
      setIsScreenTransitioning(true);
    } else {
      transitionRef.current = null;
      setIsScreenTransitioning(false);
    }
    playerStateRef.current = result.nextState;
    setPlayerState(result.nextState);
  }, [cancelScrollAnimations]);

  const handleRestart = useCallback(() => {
    cancelScrollAnimations();
    transitionRef.current = null;
    variantTransitionsRef.current.clear();
    hoveredMotionIdRef.current = null;
    pressedMotionIdRef.current = null;
    motionPausedRef.current = false;
    pausedAtRef.current = null;
    setMotionPaused(false);
    const explicitBoard =
      initialFlowId === null &&
      initialArtboardId !== null &&
      doc.nodes[initialArtboardId]?.type === 'frame'
        ? initialArtboardId
        : null;
    const efStart =
      initialFlowId === null && explicitBoard === null ? resolveEcoFlowStartArtboard(doc) : null;
    const startId =
      explicitBoard ??
      efStart ??
      activeFlow?.startFrameId ??
      allFrames[0]?.id ??
      playerStateRef.current.currentFrameId;
    const prevFrameId = playerStateRef.current.currentFrameId;
    const now = performance.now();
    ecoFlowFetchEpochRef.current += 1;
    motionRuntimesRef.current =
      startId !== null ? createInitialMotionRuntimes(doc.nodes, startId, now) : {};
    ecoFlowRuntimeRef.current = createEcoFlowRuntimeState(doc, undefined, startId);
    hoveredEcoFlowLayerRef.current = null;
    if (startId !== null) {
      const loadRes = dispatchEcoFlowPageLoad(doc, ecoFlowRuntimeRef.current, startId, now);
      ecoFlowRuntimeRef.current = loadRes.state;
      if (loadRes.motionCommands.length > 0) {
        let nextRuntimes = motionRuntimesRef.current;
        for (const cmd of loadRes.motionCommands) {
          const tl = doc.nodes[cmd.ownerNodeId]?.motion;
          if (tl === undefined) continue;
          const mode = cmd.command === 'scrub' ? 'toggle' : cmd.command;
          const updated = triggerMotionClipByCommand(
            tl,
            nextRuntimes[cmd.ownerNodeId],
            cmd.ownerNodeId,
            cmd.clipId,
            mode,
            now,
          );
          if (updated !== null) {
            nextRuntimes = { ...nextRuntimes, [cmd.ownerNodeId]: updated };
          }
        }
        motionRuntimesRef.current = nextRuntimes;
      }
      if (loadRes.fetchCommands !== undefined && loadRes.fetchCommands.length > 0) {
        dispatchEcoFlowFetchCommands(loadRes.fetchCommands);
      }
    }
    setMotionTick((t) => t + 1);
    setIsScreenTransitioning(false);
    hoveredNodeRef.current = null;
    hoveredInstanceRef.current = null;
    hoverSnapshotRef.current = null;
    hoverRegionRef.current = null;
    pressedSnapshotRef.current = null;
    skipNextPageLoadFrameRef.current =
      startId !== null && prevFrameId !== startId ? startId : null;
    const restarted = restartPrototypePlayer(playerStateRef.current, startId);
    playerStateRef.current = restarted;
    setPlayerState(restarted);
  }, [activeFlow?.startFrameId, allFrames, initialFlowId, initialArtboardId, doc, cancelScrollAnimations]);

  const handleSelectFlow = useCallback(
    (flowId: string) => {
      const picked = flows.find((f) => f.id === flowId);
      if (picked === undefined) return;
      cancelScrollAnimations();
      transitionRef.current = null;
      variantTransitionsRef.current.clear();
      setIsScreenTransitioning(false);
      hoveredNodeRef.current = null;
      hoveredInstanceRef.current = null;
      hoverSnapshotRef.current = null;
      hoverRegionRef.current = null;
      pressedSnapshotRef.current = null;
      const next = createPrototypePlayerState(picked.startFrameId, picked.id);
      playerStateRef.current = next;
      setPlayerState(next);
    },
    [flows, cancelScrollAnimations],
  );

  const handleStepFrame = useCallback(
    (delta: -1 | 1) => {
      if (allFrames.length <= 1 || currentFrameIndex < 0) return;
      const nextIdx = (currentFrameIndex + delta + allFrames.length) % allFrames.length;
      const target = allFrames[nextIdx];
      if (target === undefined) return;
      cancelScrollAnimations();
      transitionRef.current = null;
      variantTransitionsRef.current.clear();
      setIsScreenTransitioning(false);
      hoveredNodeRef.current = null;
      hoveredInstanceRef.current = null;
      hoverSnapshotRef.current = null;
      hoverRegionRef.current = null;
      pressedSnapshotRef.current = null;
      const next: PrototypePlayerState = {
        ...playerStateRef.current,
        currentFrameId: target.id,
        overlays: [],
        scrollOffsetX: 0,
        scrollOffsetY: 0,
        nestedScrolls: {},
        pendingUrl: null,
      };
      playerStateRef.current = next;
      setPlayerState(next);
    },
    [allFrames, currentFrameIndex, cancelScrollAnimations],
  );

  const handleToggleFullscreen = useCallback(() => {
    const el = playerRootRef.current;
    if (el === null || typeof document === 'undefined') return;
    try {
      if (document.fullscreenElement) {
        void document.exitFullscreen?.();
      } else {
        void el.requestFullscreen?.();
      }
    } catch {
      // Sandboxed iframes may block Fullscreen API; ignore gracefully.
    }
  }, []);

  const handleCycleStageBg = useCallback(() => {
    setStageBg((prev) => (prev === 'dark' ? 'charcoal' : prev === 'charcoal' ? 'light' : 'dark'));
  }, []);

  // Trigger `after-delay` interactions ONLY AFTER incoming screen transitions settle.
  useEffect(() => {
    if (!open || playerState.currentFrameId === null || isScreenTransitioning) return;
    const frameNode = doc.nodes[playerState.currentFrameId];
    const delayInteractions =
      frameNode?.interactions?.filter((i) => i.trigger === 'after-delay') ?? [];
    if (delayInteractions.length === 0) return;

    const byDelay = new Map<number, PrototypeInteraction[]>();
    for (const item of delayInteractions) {
      const ms = Math.max(0, item.delayMs ?? 800);
      const list = byDelay.get(ms) ?? [];
      list.push(item);
      byDelay.set(ms, list);
    }
    const timers: number[] = [];
    for (const [ms, group] of byDelay.entries()) {
      timers.push(
        window.setTimeout(() => {
          runInteractions(group);
        }, ms),
      );
    }
    return () => {
      for (const t of timers) window.clearTimeout(t);
    };
  }, [open, playerState.currentFrameId, isScreenTransitioning, doc.nodes, runInteractions]);

  // Per-instance chained `after-delay` triggers for Interactive Variants.
  useEffect(() => {
    if (!open || playerState.currentFrameId === null || isScreenTransitioning) return;
    const entries = collectVariantInstanceAfterDelays(
      doc.nodes,
      playerState.currentFrameId,
      playerState.variantStates,
    );
    if (entries.length === 0) return;

    const timers: number[] = [];
    for (const entry of entries) {
      if (variantTransitionsRef.current.has(entry.instanceId)) continue;
      const byDelay = new Map<number, PrototypeInteraction[]>();
      for (const item of entry.interactions) {
        const ms = Math.max(0, item.delayMs ?? 800);
        const list = byDelay.get(ms) ?? [];
        list.push(item);
        byDelay.set(ms, list);
      }
      for (const [ms, group] of byDelay.entries()) {
        timers.push(
          window.setTimeout(() => {
            runInteractions(group, entry.instanceId);
          }, ms),
        );
      }
    }
    return () => {
      for (const t of timers) window.clearTimeout(t);
    };
  }, [
    open,
    playerState.currentFrameId,
    playerState.variantStates,
    isScreenTransitioning,
    variantAnimTick,
    doc.nodes,
    runInteractions,
  ]);

  // Global keyboard shortcuts, authored `key-down` triggers, AND keyboard scrolling.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const targetEl = event.target as HTMLElement | null;
      const tag = targetEl?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
        if (event.key === 'Escape') {
          event.preventDefault();
          targetEl?.blur();
        }
        return;
      }

      // 1. Check EcoFlow `key` event triggers first, then authored Prototype `key-down` triggers.
      if (doc.ecoFlow !== undefined && doc.ecoFlow.nodes.length > 0 && event.key !== 'Escape') {
        const now = performance.now();
        const efKeyRes = dispatchEcoFlowLayerEvent(
          doc,
          ecoFlowRuntimeRef.current,
          'key',
          null,
          now,
          event.key,
        );
        if (efKeyRes.handled) {
          event.preventDefault();
          applyEcoFlowDispatchResult(efKeyRes, now);
          return;
        }
      }
      const topOverlay = playerStateRef.current.overlays[playerStateRef.current.overlays.length - 1];
      const activeFrameId = topOverlay?.frameId ?? playerStateRef.current.currentFrameId;
      if (activeFrameId !== null) {
        const keyMatches = collectKeyInteractions(doc.nodes, activeFrameId, event.key);
        if (keyMatches.length > 0) {
          event.preventDefault();
          runInteractions(keyMatches);
          return;
        }
      }

      // 2. Keyboard scrolling when no overlay blocks the page and page is scrollable.
      if (playerStateRef.current.overlays.length === 0 && maxScrollRef.current.maxScrollY > 0) {
        const curX = playerStateRef.current.scrollOffsetX;
        const curY = playerStateRef.current.scrollOffsetY;
        const pageStep = Math.max(120, Math.round(visibleFrameHeight * 0.85));
        const arrowStep = 90;
        if (event.key === 'PageDown' || (event.key === ' ' && !event.shiftKey)) {
          event.preventDefault();
          cancelScrollAnimations();
          applyRootScrollUpdate(curX, curY + pageStep);
          return;
        }
        if (event.key === 'PageUp' || (event.key === ' ' && event.shiftKey)) {
          event.preventDefault();
          cancelScrollAnimations();
          applyRootScrollUpdate(curX, curY - pageStep);
          return;
        }
        if (event.key === 'Home') {
          event.preventDefault();
          cancelScrollAnimations();
          applyRootScrollUpdate(curX, 0);
          return;
        }
        if (event.key === 'End') {
          event.preventDefault();
          cancelScrollAnimations();
          applyRootScrollUpdate(curX, maxScrollRef.current.maxScrollY);
          return;
        }
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          cancelScrollAnimations();
          applyRootScrollUpdate(curX, curY + arrowStep);
          return;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          cancelScrollAnimations();
          applyRootScrollUpdate(curX, curY - arrowStep);
          return;
        }
      }

      // 2b. Spacebar toggles motion Play/Pause on non-scrolling artboards with animations.
      if (
        event.key === ' ' &&
        playerStateRef.current.overlays.length === 0 &&
        maxScrollRef.current.maxScrollY === 0 &&
        hasFrameMotion
      ) {
        event.preventDefault();
        handleToggleMotionPause();
        return;
      }

      // 3. Built-in player navigation shortcuts.
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (playerStateRef.current.overlays.length > 0) {
          handleBack();
        } else {
          onClose();
        }
      } else if (event.key === 'r' || event.key === 'R') {
        event.preventDefault();
        handleRestart();
      } else if (event.key === 'ArrowLeft' || event.key === 'Backspace') {
        event.preventDefault();
        if (
          playerStateRef.current.history.length > 0 ||
          playerStateRef.current.overlays.length > 0
        ) {
          handleBack();
        } else {
          handleStepFrame(-1);
        }
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        handleStepFrame(1);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    open,
    doc,
    visibleFrameHeight,
    hasFrameMotion,
    handleBack,
    handleRestart,
    handleStepFrame,
    handleToggleMotionPause,
    applyEcoFlowDispatchResult,
    runInteractions,
    applyRootScrollUpdate,
    cancelScrollAnimations,
    onClose,
  ]);

  useEffect(
    () => () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
      }
      if (assetBumpRafRef.current !== null) window.cancelAnimationFrame(assetBumpRafRef.current);
      if (imageSettleTimerRef.current !== null) window.clearTimeout(imageSettleTimerRef.current);
      scratchARef.current = null;
      scratchBRef.current = null;
      cancelScrollAnimations();
    },
    [cancelScrollAnimations],
  );

  // Main Canvas2D render & 60fps transition/motion animation loop.
  useEffect(() => {
    if (!open || playerState.currentFrameId === null) return;
    const canvas = mainCanvasRef.current;
    if (canvas === null) return;

    const dpr = computeEffectivePresentDpr(
      screenWidth,
      screenHeight,
      displayScale,
      window.devicePixelRatio || 1,
      studioPrefs.presentRenderQuality,
    );
    const pixelW = Math.max(1, Math.round(screenWidth * dpr));
    const pixelH = Math.max(1, Math.round(screenHeight * dpr));
    if (canvas.width !== pixelW || canvas.height !== pixelH) {
      canvas.width = pixelW;
      canvas.height = pixelH;
    }

    const paintFrame = (now: number) => {
      const ctx = canvas.getContext('2d');
      if (ctx === null) return;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, screenWidth, screenHeight);

      const activeAnim = transitionRef.current;
      let needsNextFrame = false;

      // Advance any active In-Place Keyframe Motion timelines for this frame unless paused.
      const prevRuntimes = motionRuntimesRef.current;
      const prevMotionPlaying = Object.values(prevRuntimes).some((rt) => rt.playing);
      let anyMotionPlaying = false;
      if (!motionPausedRef.current) {
        const steppedMotion = advanceMotionRuntimes(doc.nodes, prevRuntimes, now);
        motionRuntimesRef.current = steppedMotion.runtimes;
        anyMotionPlaying = steppedMotion.anyPlaying;
        if (anyMotionPlaying) {
          needsNextFrame = true;
        }
        // Bridge EcoMotion completion -> EcoFlow `onComplete` output ports
        if (doc.ecoFlow !== undefined && doc.ecoFlow.nodes.length > 0) {
          for (const doneClip of collectCompletedMotionClips(prevRuntimes, steppedMotion.runtimes, {
            nodes: doc.nodes,
            rootId: doc.rootId,
            activeArtboardId: playerStateRef.current.currentFrameId,
            pinnedMotionOwnerIds: ecoFlowPinnedMotionOwnerIds,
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
            if (compRes.handled) {
              applyEcoFlowDispatchResult(compRes, now);
            }
          }
        }
      }

      // Advance pending EcoFlow Delay timers & check for smooth Set Style transitions
      if (doc.ecoFlow !== undefined && doc.ecoFlow.nodes.length > 0) {
        const flowTick = advanceEcoFlowRuntime(doc, ecoFlowRuntimeRef.current, now);
        if (flowTick.handled || flowTick.state !== ecoFlowRuntimeRef.current) {
          applyEcoFlowDispatchResult(flowTick, now);
        }
        if (hasActiveEcoFlowAnimations(ecoFlowRuntimeRef.current, now)) {
          needsNextFrame = true;
        }
      }

      // Evaluate any running in-place Interactive Variant transitions for this frame.
      const activeVariantMap = new Map<NodeId, ActiveVariantTransition>();
      const finishedVariantIds: NodeId[] = [];
      for (const [instId, vAnim] of variantTransitionsRef.current.entries()) {
        const vDur = Math.max(1, vAnim.transition.durationMs);
        const vRawT = Math.min(1, Math.max(0, (now - vAnim.startedAt) / vDur));
        const vEasedT = evaluateEasing(vAnim.transition.easing, vRawT);
        activeVariantMap.set(instId, {
          fromVariantId: vAnim.fromVariantId,
          toVariantId: vAnim.toVariantId,
          easedT: vEasedT,
        });
        if (vRawT >= 1) {
          finishedVariantIds.push(instId);
        } else {
          needsNextFrame = true;
        }
      }

      let paintedNodes: NodeMap | null = null;
      let runningAnim = activeAnim;
      const animNow = Math.max(now, typeof performance !== 'undefined' ? performance.now() : now);
      if (runningAnim !== null) {
        const checkDuration = Math.max(1, runningAnim.transition.durationMs);
        const checkRawT = Math.min(1, Math.max(0, (animNow - runningAnim.startedAt) / checkDuration));
        if (checkRawT >= 1 || runningAnim.toFrameId !== playerState.currentFrameId) {
          // Clear completed or stale transition BEFORE painting so the final frame renders ONLY the
          // destination artboard on the cleared canvas (zero bleed-through from the old screen).
          transitionRef.current = null;
          runningAnim = null;
          setIsScreenTransitioning(false);
        }
      }

      if (runningAnim !== null) {
        const scratchA = getScratchCanvas(scratchARef);
        const scratchB = getScratchCanvas(scratchBRef);
        const duration = Math.max(1, runningAnim.transition.durationMs);
        const rawT = Math.min(1, Math.max(0, (animNow - runningAnim.startedAt) / duration));
        const easedT = evaluateEasing(runningAnim.transition.easing, rawT);
        const tType = runningAnim.transition.type;
        const dir = runningAnim.transition.direction ?? 'left';
        const { dx, dy } = directionOffset(dir, screenWidth, screenHeight, runningAnim.reversed);
        const variantFrom = composeFrameWithVariantInstances(
          doc.nodes,
          runningAnim.fromFrameId,
          playerState.variantStates,
        );
        const motionFrom = composeFrameWithMotion(
          variantFrom,
          runningAnim.fromFrameId,
          motionRuntimesRef.current,
        );
        const pinnedFrom =
          ecoFlowPinnedIds.length > 0
            ? composePinnedLayersIntoArtboard(
                motionFrom,
                doc.rootId,
                runningAnim.fromFrameId,
                ecoFlowPinnedIds,
                motionRuntimesRef.current,
              )
            : motionFrom;
        const hideTextInputPlaceholders = (
          nodesMap: NodeMap,
          frameId: NodeId,
        ): NodeMap => {
          const specs = collectEcoFlowTextInputOverlays(doc, nodesMap, frameId);
          if (specs.length === 0) return nodesMap;
          let patched: Record<NodeId, NodeMap[NodeId]> | null = null;
          for (const spec of specs) {
            const ids =
              spec.suppressedTextNodeIds ??
              (spec.placeholderTextNodeId !== undefined ? [spec.placeholderTextNodeId] : []);
            for (const pid of ids) {
              const pn = (patched ?? nodesMap)[pid];
              if (pn !== undefined && pn.visible) {
                if (patched === null) patched = { ...nodesMap };
                patched[pid] = { ...pn, visible: false };
              }
            }
          }
          return patched ?? nodesMap;
        };

        const nodesFrom = hideTextInputPlaceholders(
          composeSceneWithEcoFlow(pinnedFrom, ecoFlowRuntimeRef.current, now),
          runningAnim.fromFrameId,
        );

        const variantTo = composeFrameWithVariantInstances(
          doc.nodes,
          runningAnim.toFrameId,
          playerState.variantStates,
          activeVariantMap.size > 0 ? activeVariantMap : undefined,
        );
        const motionTo = composeFrameWithMotion(
          variantTo,
          runningAnim.toFrameId,
          motionRuntimesRef.current,
        );
        const pinnedTo =
          ecoFlowPinnedIds.length > 0
            ? composePinnedLayersIntoArtboard(
                motionTo,
                doc.rootId,
                runningAnim.toFrameId,
                ecoFlowPinnedIds,
                motionRuntimesRef.current,
              )
            : motionTo;
        const nodesTo = hideTextInputPlaceholders(
          composeSceneWithEcoFlow(pinnedTo, ecoFlowRuntimeRef.current, now),
          runningAnim.toFrameId,
        );

        const fromSX = runningAnim.fromScrollX;
        const fromSY = runningAnim.fromScrollY;
        const toSX = runningAnim.toScrollX;
        const toSY = runningAnim.toScrollY;

        if (tType === 'smart-animate') {
          const smartNodes: Record<NodeId, (typeof nodesTo)[NodeId]> = { ...nodesTo };
          for (const fid of descendantsOf(nodesFrom, runningAnim.fromFrameId, true)) {
            const fn = nodesFrom[fid];
            if (fn !== undefined) smartNodes[fid] = fn;
          }
          const smart = computeSmartAnimateFrame(
            smartNodes,
            runningAnim.fromFrameId,
            runningAnim.toFrameId,
            easedT,
          );
          if (smart !== null) {
            const interpSX = fromSX + (toSX - fromSX) * easedT;
            const interpSY = fromSY + (toSY - fromSY) * easedT;
            renderFrameDirect(
              ctx,
              smart.nodes,
              doc.rootId,
              smart.frameId,
              screenWidth,
              screenHeight,
              dpr,
              interpSX,
              interpSY,
              playerState.nestedScrolls,
              contentScale,
              runtimeVariables,
              store,
              invalidateAssets,
            );
          }
        } else if (tType === 'dissolve') {
          ctx.save();
          ctx.globalAlpha = Math.max(0, 1 - easedT);
          drawFrameToContext(
            ctx,
            scratchA,
            nodesFrom,
            doc.rootId,
            runningAnim.fromFrameId,
            screenWidth,
            screenHeight,
            dpr,
            fromSX,
            fromSY,
            playerState.nestedScrolls,
            contentScale,
            runtimeVariables,
            store,
            invalidateAssets,
          );
          ctx.restore();
          ctx.save();
          ctx.globalAlpha = easedT;
          drawFrameToContext(
            ctx,
            scratchB,
            nodesTo,
            doc.rootId,
            runningAnim.toFrameId,
            screenWidth,
            screenHeight,
            dpr,
            toSX,
            toSY,
            playerState.nestedScrolls,
            contentScale,
            runtimeVariables,
            store,
            invalidateAssets,
          );
          ctx.restore();
        } else if (tType === 'push') {
          ctx.save();
          ctx.translate(-dx * easedT, -dy * easedT);
          drawFrameToContext(
            ctx,
            scratchA,
            nodesFrom,
            doc.rootId,
            runningAnim.fromFrameId,
            screenWidth,
            screenHeight,
            dpr,
            fromSX,
            fromSY,
            playerState.nestedScrolls,
            contentScale,
            runtimeVariables,
            store,
            invalidateAssets,
          );
          ctx.restore();
          ctx.save();
          ctx.translate(dx * (1 - easedT), dy * (1 - easedT));
          drawFrameToContext(
            ctx,
            scratchB,
            nodesTo,
            doc.rootId,
            runningAnim.toFrameId,
            screenWidth,
            screenHeight,
            dpr,
            toSX,
            toSY,
            playerState.nestedScrolls,
            contentScale,
            runtimeVariables,
            store,
            invalidateAssets,
          );
          ctx.restore();
        } else if (tType === 'move-in' || tType === 'slide-in') {
          ctx.save();
          if (tType === 'slide-in') ctx.translate(-dx * 0.25 * easedT, -dy * 0.25 * easedT);
          drawFrameToContext(
            ctx,
            scratchA,
            nodesFrom,
            doc.rootId,
            runningAnim.fromFrameId,
            screenWidth,
            screenHeight,
            dpr,
            fromSX,
            fromSY,
            playerState.nestedScrolls,
            contentScale,
            runtimeVariables,
            store,
            invalidateAssets,
          );
          ctx.restore();
          ctx.save();
          ctx.translate(dx * (1 - easedT), dy * (1 - easedT));
          drawFrameToContext(
            ctx,
            scratchB,
            nodesTo,
            doc.rootId,
            runningAnim.toFrameId,
            screenWidth,
            screenHeight,
            dpr,
            toSX,
            toSY,
            playerState.nestedScrolls,
            contentScale,
            runtimeVariables,
            store,
            invalidateAssets,
          );
          ctx.restore();
        } else if (tType === 'move-out' || tType === 'slide-out') {
          ctx.save();
          if (tType === 'slide-out') {
            ctx.translate(dx * 0.25 * (1 - easedT), dy * 0.25 * (1 - easedT));
          }
          drawFrameToContext(
            ctx,
            scratchA,
            nodesTo,
            doc.rootId,
            runningAnim.toFrameId,
            screenWidth,
            screenHeight,
            dpr,
            toSX,
            toSY,
            playerState.nestedScrolls,
            contentScale,
            runtimeVariables,
            store,
            invalidateAssets,
          );
          ctx.restore();
          ctx.save();
          ctx.translate(-dx * easedT, -dy * easedT);
          drawFrameToContext(
            ctx,
            scratchB,
            nodesFrom,
            doc.rootId,
            runningAnim.fromFrameId,
            screenWidth,
            screenHeight,
            dpr,
            fromSX,
            fromSY,
            playerState.nestedScrolls,
            contentScale,
            runtimeVariables,
            store,
            invalidateAssets,
          );
          ctx.restore();
        } else {
          renderFrameDirect(
            ctx,
            nodesTo,
            doc.rootId,
            runningAnim.toFrameId,
            screenWidth,
            screenHeight,
            dpr,
            playerState.scrollOffsetX,
            playerState.scrollOffsetY,
            playerState.nestedScrolls,
            contentScale,
            runtimeVariables,
            store,
            invalidateAssets,
          );
        }

        needsNextFrame = true;
      } else {
        const variantComposed = composeFrameWithVariantInstances(
          doc.nodes,
          playerState.currentFrameId!,
          playerState.variantStates,
          activeVariantMap.size > 0 ? activeVariantMap : undefined,
        );
        const motionComposed = composeFrameWithMotion(
          variantComposed,
          playerState.currentFrameId!,
          motionRuntimesRef.current,
        );
        const pinnedComposed =
          ecoFlowPinnedIds.length > 0
            ? composePinnedLayersIntoArtboard(
                motionComposed,
                doc.rootId,
                playerState.currentFrameId!,
                ecoFlowPinnedIds,
                motionRuntimesRef.current,
              )
            : motionComposed;
        const composedNodes = composeSceneWithEcoFlow(
          pinnedComposed,
          ecoFlowRuntimeRef.current,
          now,
        );
        const textOverlaySpecs = collectEcoFlowTextInputOverlays(
          doc,
          composedNodes,
          playerState.currentFrameId!,
        );
        let paintNodes = composedNodes;
        if (textOverlaySpecs.length > 0) {
          let patched: Record<NodeId, (typeof composedNodes)[NodeId]> | null = null;
          for (const spec of textOverlaySpecs) {
            const ids =
              spec.suppressedTextNodeIds ??
              (spec.placeholderTextNodeId !== undefined ? [spec.placeholderTextNodeId] : []);
            for (const pid of ids) {
              const pn = (patched ?? composedNodes)[pid];
              if (pn !== undefined && pn.visible) {
                if (patched === null) patched = { ...composedNodes };
                patched[pid] = { ...pn, visible: false };
              }
            }
          }
          if (patched !== null) paintNodes = patched;
        }
        paintedNodes = composedNodes;
        const mergedVariables =
          Object.keys(ecoFlowRuntimeRef.current.variables).length > 0
            ? resolveRuntimeVariables(doc.variables, {
                ...playerState.variableOverrides,
                ...ecoFlowRuntimeRef.current.variables,
              })
            : runtimeVariables;
        // Paint directly to mainCanvas with zero scratch allocation or full-frame blit!
        renderFrameDirect(
          ctx,
          paintNodes,
          doc.rootId,
          playerState.currentFrameId!,
          screenWidth,
          screenHeight,
          dpr,
          playerState.scrollOffsetX,
          playerState.scrollOffsetY,
          playerState.nestedScrolls,
          contentScale,
          mergedVariables,
          store,
          invalidateAssets,
        );
      }

      // If any visible high-res image surfaces were deferred within this frame's time budget,
      // schedule a progressive refill pass so all images settle cleanly to crisp full resolution.
      if (imageSurfaceRefillPending()) {
        scheduleImageSettle(80);
      }

      if (finishedVariantIds.length > 0) {
        for (const id of finishedVariantIds) {
          variantTransitionsRef.current.delete(id);
        }
        setVariantAnimTick((tick) => tick + 1);
      }

      if (!motionPausedRef.current && prevMotionPlaying && !anyMotionPlaying) {
        setMotionTick((tick) => tick + 1);
      }

      // Draw shape-accurate Hotspot hint outlines (rotated OBB / ellipse / rounded rect)
      // evaluated against live animated poses so moving/rotating layers stay aligned!
      if ((showHotspots || flashHotspots) && playerState.currentFrameId !== null) {
        const spots =
          paintedNodes !== null
            ? [
                ...collectFrameHotspots(paintedNodes, playerState.currentFrameId),
                ...collectVariantInstanceHotspots(
                  paintedNodes,
                  playerState.currentFrameId,
                  playerState.variantStates,
                ),
                ...collectMotionHotspots(paintedNodes, playerState.currentFrameId),
                ...collectEcoFlowHotspots(doc, paintedNodes, playerState.currentFrameId),
              ]
            : activeHotspots;
        const runtimes = motionRuntimesRef.current;
        for (const spot of spots) {
          const ownerId = spot.motionOwnerId ?? spot.nodeId;
          const isActiveToggle =
            spot.kind === 'motion' && runtimes[ownerId]?.toggledOn === true;
          drawHotspotHint(
            ctx,
            spot,
            playerState.scrollOffsetX,
            playerState.scrollOffsetY,
            contentScale,
            isActiveToggle,
          );
        }
      }

      ctx.restore();
      if (needsNextFrame) {
        rafRef.current = window.requestAnimationFrame(paintFrame);
      }
    };

    if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
    rafRef.current = window.requestAnimationFrame(paintFrame);
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [
    open,
    doc,
    store,
    runtimeVariables,
    playerState.currentFrameId,
    playerState.scrollOffsetX,
    playerState.scrollOffsetY,
    playerState.nestedScrolls,
    playerState.variantStates,
    motionTick,
    motionPaused,
    assetVersion,
    screenWidth,
    screenHeight,
    displayScale,
    studioPrefs.presentRenderQuality,
    contentScale,
    showHotspots,
    flashHotspots,
    activeHotspots,
    getScratchCanvas,
    invalidateAssets,
    scheduleImageSettle,
  ]);

  const triggerHotspotFlash = useCallback(() => {
    setFlashHotspots(true);
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setFlashHotspots(false), 650);
  }, []);

  const toFrameLocalFromClient = useCallback(
    (clientX: number, clientY: number) => {
      const canvas = mainCanvasRef.current;
      if (canvas === null) return { x: 0, y: 0, viewX: 0, viewY: 0 };
      const rect = canvas.getBoundingClientRect();
      const viewX = ((clientX - rect.left) / Math.max(1, rect.width)) * visibleFrameWidth;
      const viewY = ((clientY - rect.top) / Math.max(1, rect.height)) * visibleFrameHeight;
      return {
        x: viewX + playerStateRef.current.scrollOffsetX,
        y: viewY + playerStateRef.current.scrollOffsetY,
        viewX,
        viewY,
      };
    },
    [visibleFrameWidth, visibleFrameHeight],
  );

  // Native non-passive wheel listener supporting Nested Scroll Frames, Horizontal (Shift+Wheel / trackpad),
  // and Vertical artboard scrolling with zero passive-event warnings.
  useEffect(() => {
    if (!open) return;
    const el = viewportRef.current;
    if (el === null) return;
    const onWheel = (event: WheelEvent) => {
      const curState = playerStateRef.current;
      if (curState.overlays.length > 0 || curState.currentFrameId === null) return;
      const scaleDenom = Math.max(0.25, displayScale * contentScale);
      const rawDX = event.shiftKey && Math.abs(event.deltaX) < 0.5 ? event.deltaY : event.deltaX;
      const rawDY = event.shiftKey && Math.abs(event.deltaX) < 0.5 ? 0 : event.deltaY;
      const deltaFrameX = rawDX / scaleDenom;
      const deltaFrameY = rawDY / scaleDenom;

      // 1. Check innermost nested scrollable frame under pointer first.
      const local = toFrameLocalFromClient(event.clientX, event.clientY);
      const nested = findScrollableFrameAtPoint(
        doc.nodes,
        curState.currentFrameId,
        local,
        curState.scrollOffsetX,
        curState.scrollOffsetY,
        curState.nestedScrolls,
      );
      if (nested !== null) {
        const curNested = curState.nestedScrolls[nested.frameId] ?? { x: 0, y: 0 };
        const canScrollNX =
          nested.maxScrollX > 0 &&
          (nested.overflow === 'horizontal' || nested.overflow === 'both');
        const canScrollNY =
          nested.maxScrollY > 0 && (nested.overflow === 'vertical' || nested.overflow === 'both');
        // Allow vertical wheel to scroll a horizontal-only carousel effortlessly!
        const effDX =
          canScrollNX && !canScrollNY && Math.abs(deltaFrameX) < 0.5 ? deltaFrameY : deltaFrameX;
        const effDY = canScrollNY ? deltaFrameY : 0;
        const nextNX = canScrollNX
          ? Math.max(0, Math.min(nested.maxScrollX, Math.round(curNested.x + effDX)))
          : curNested.x;
        const nextNY = canScrollNY
          ? Math.max(0, Math.min(nested.maxScrollY, Math.round(curNested.y + effDY)))
          : curNested.y;
        if (nextNX !== curNested.x || nextNY !== curNested.y) {
          event.preventDefault();
          cancelScrollAnimations();
          applyNestedScrollUpdate(nested.frameId, nextNX, nextNY, nested.maxScrollX, nested.maxScrollY);
          return;
        }
      }

      // 2. Scroll root artboard along X and/or Y.
      const canRootX = maxScrollRef.current.maxScrollX > 0;
      const canRootY = maxScrollRef.current.maxScrollY > 0;
      if (!canRootX && !canRootY) return;
      const effRootX = canRootX ? curState.scrollOffsetX + deltaFrameX : curState.scrollOffsetX;
      const effRootY = canRootY ? curState.scrollOffsetY + deltaFrameY : curState.scrollOffsetY;
      event.preventDefault();
      cancelScrollAnimations();
      applyRootScrollUpdate(effRootX, effRootY);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [
    open,
    doc.nodes,
    displayScale,
    contentScale,
    toFrameLocalFromClient,
    applyNestedScrollUpdate,
    applyRootScrollUpdate,
    cancelScrollAnimations,
  ]);

  const buildLiveScrolledNodes = useCallback(
    (frameId: NodeId) => {
      const animatedNodes = composeFrameWithMotion(
        doc.nodes,
        frameId,
        motionRuntimesRef.current,
      );
      const pinnedNodes =
        ecoFlowPinnedIds.length > 0
          ? composePinnedLayersIntoArtboard(
              animatedNodes,
              doc.rootId,
              frameId,
              ecoFlowPinnedIds,
              motionRuntimesRef.current,
            )
          : animatedNodes;
      const flowNodes = composeSceneWithEcoFlow(
        pinnedNodes,
        ecoFlowRuntimeRef.current,
        performance.now(),
      );
      return buildScrolledFrameNodes(
        flowNodes,
        frameId,
        playerStateRef.current.scrollOffsetY,
        playerStateRef.current.scrollOffsetX,
        playerStateRef.current.nestedScrolls,
      );
    },
    [doc.nodes, doc.rootId, ecoFlowPinnedIds],
  );

  const collectEcoFlowHitsAtPoint = useCallback(
    (scrolledNodes: NodeMap, frameId: NodeId, worldPt: Vec2): readonly NodeId[] => {
      const baseHits = hitTestAll(scrolledNodes, frameId, worldPt, {
        includeLocked: true,
        tolerance: 2,
      });
      if (ecoFlowInteractiveLayerIds.size === 0) return baseHits;

      const alreadyMatchedTargets = new Set<NodeId>();
      for (const hitId of baseHits) {
        let cur: NodeId | null = hitId;
        let guard = 0;
        while (cur !== null && guard < 128) {
          if (ecoFlowInteractiveLayerIds.has(cur)) alreadyMatchedTargets.add(cur);
          cur = scrolledNodes[cur]?.parent ?? null;
          guard += 1;
        }
      }

      // Always also test visible interactive EcoFlow layers on `frameId` not yet matched
      // (covers group targets, buttons near Auto Layout clip edges, and small nested buttons).
      const directMatches: { readonly id: NodeId; readonly area: number }[] = [];
      for (const targetId of ecoFlowInteractiveLayerIds) {
        if (alreadyMatchedTargets.has(targetId)) continue;
        const targetNode = scrolledNodes[targetId];
        if (targetNode === undefined || !targetNode.visible) continue;
        const containing =
          targetId === frameId
            ? frameId
            : findContainingArtboardId(scrolledNodes, doc.rootId, targetId);
        if (containing !== frameId) continue;
        let ancId = targetNode.parent;
        let hiddenAncestor = false;
        let guard = 0;
        while (ancId !== null && guard < 128) {
          const anc = scrolledNodes[ancId];
          if (anc === undefined || !anc.visible) {
            hiddenAncestor = true;
            break;
          }
          if (ancId === frameId) break;
          ancId = anc.parent;
          guard += 1;
        }
        if (hiddenAncestor) continue;
        if (pointHitsNode(scrolledNodes, targetId, worldPt, 4)) {
          directMatches.push({
            id: targetId,
            area: Math.max(1, targetNode.size.width * targetNode.size.height),
          });
        }
      }
      if (directMatches.length === 0) return baseHits;
      directMatches.sort((a, b) => a.area - b.area);
      return [...directMatches.map((m) => m.id), ...baseHits];
    },
    [doc.rootId, ecoFlowInteractiveLayerIds],
  );

  const handleMainClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    const frameId = playerStateRef.current.currentFrameId;
    if (frameId === null) return;
    const local = toFrameLocalFromClient(event.clientX, event.clientY);
    const scrolledNodes = buildLiveScrolledNodes(frameId);
    const pixelScale = displayScale * contentScale;

    const motionHit = resolveMotionHitTarget(scrolledNodes, frameId, local, 'click');
    const variantHit = resolveVariantInstanceHotspotMatches(
      scrolledNodes,
      frameId,
      local,
      'click',
      playerStateRef.current.variantStates,
    );
    const hit =
      variantHit === null
        ? resolveInteractiveHotspotMatches(scrolledNodes, frameId, local, 'click')
        : null;

    const now = performance.now();
    const worldClickPt = applyToPoint(worldMatrix(scrolledNodes, frameId), local);
    const hitNodeIds = collectEcoFlowHitsAtPoint(scrolledNodes, frameId, worldClickPt);

    // Dispatch click into EcoFlow first (supports full hit-stack & ancestor bubbling so clicking
    // child text/icons inside a button Frame or through non-interactive siblings always fires).
    let handledEcoFlow = false;
    if (doc.ecoFlow !== undefined && doc.ecoFlow.nodes.length > 0 && hitNodeIds.length > 0) {
      const efResult = dispatchEcoFlowLayerEventFromHits(
        doc,
        ecoFlowRuntimeRef.current,
        'click',
        hitNodeIds,
        now,
      );
      if (efResult.handled) {
        handledEcoFlow = applyEcoFlowDispatchResult(efResult, now);
      }
    }

    // Avoid double-triggering the same EcoMotion owner when EcoFlow or a legacy Prototype `play-motion`
    // interaction already owns that clip.
    const activeInteractions = variantHit?.interactions ?? hit?.interactions ?? [];
    const motionOwnerOwnedByEcoFlow =
      motionHit !== null && ecoFlowOwnedMotionKeys.has(`${motionHit.nodeId}::${motionHit.clipId}`);
    const motionOwnerExplicitlyDriven =
      motionOwnerOwnedByEcoFlow ||
      (motionHit !== null &&
        activeInteractions.some(
          (int) =>
            (int.action === 'play-motion' && int.targetId === motionHit.nodeId) ||
            (int.action === 'conditional' &&
              ((int.thenAction?.action === 'play-motion' &&
                int.thenAction.targetId === motionHit.nodeId) ||
                (int.elseAction?.action === 'play-motion' &&
                  int.elseAction.targetId === motionHit.nodeId))),
        ));

    let handledMotion = handledEcoFlow;
    if (motionHit !== null && !motionOwnerExplicitlyDriven) {
      handledMotion = dispatchMotionEvent(motionHit.nodeId, 'click', motionHit.clipId) || handledMotion;
    }

    if (variantHit !== null) {
      hoverSnapshotRef.current = null;
      hoverRegionRef.current = null;
      const trigRect = computeNodeViewportRect(
        scrolledNodes,
        frameId,
        variantHit.instanceId,
        playerStateRef.current.scrollOffsetX,
        playerStateRef.current.scrollOffsetY,
        pixelScale,
      );
      runInteractions(variantHit.interactions, variantHit.instanceId, trigRect);
      return;
    }
    if (hit !== null) {
      hoverSnapshotRef.current = null;
      hoverRegionRef.current = null;
      const trigRect = computeNodeViewportRect(
        scrolledNodes,
        frameId,
        hit.nodeId,
        playerStateRef.current.scrollOffsetX,
        playerStateRef.current.scrollOffsetY,
        pixelScale,
      );
      runInteractions(hit.interactions, undefined, trigRect);
    } else if (!handledMotion && activeHotspots.length > 0) {
      triggerHotspotFlash();
    }
  };

  const handleMainPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    // Always clear any stale click-suppression flag from a prior drag gesture so a fresh
    // pointer tap/click is never silently swallowed.
    suppressNextClickRef.current = false;
    if (suppressClickTimerRef.current !== null) {
      window.clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = null;
    }
    const frameId = playerStateRef.current.currentFrameId;
    if (frameId === null) return;
    cancelScrollAnimations();
    const local = toFrameLocalFromClient(event.clientX, event.clientY);
    const scrolledNodes = buildLiveScrolledNodes(frameId);
    const pixelScale = displayScale * contentScale;

    // 1. Fire `press` EcoFlow / motion / interactions immediately.
    if (doc.ecoFlow !== undefined && doc.ecoFlow.nodes.length > 0) {
      const worldDownPt = applyToPoint(worldMatrix(scrolledNodes, frameId), local);
      const downHits = collectEcoFlowHitsAtPoint(scrolledNodes, frameId, worldDownPt);
      if (downHits.length > 0) {
        const now = performance.now();
        const efPressRes = dispatchEcoFlowLayerEventFromHits(
          doc,
          ecoFlowRuntimeRef.current,
          'press',
          downHits,
          now,
        );
        if (efPressRes.handled) {
          applyEcoFlowDispatchResult(efPressRes, now);
        }
      }
    }

    const motionPress = resolveMotionHitTarget(scrolledNodes, frameId, local, 'press');
    if (motionPress !== null) {
      pressedMotionIdRef.current = motionPress;
      dispatchMotionEvent(motionPress.nodeId, 'press-down', motionPress.clipId);
    }
    const variantHit = resolveVariantInstanceHotspotMatches(
      scrolledNodes,
      frameId,
      local,
      'press',
      playerStateRef.current.variantStates,
    );
    if (variantHit !== null) {
      pressedSnapshotRef.current = playerStateRef.current;
      const trigRect = computeNodeViewportRect(
        scrolledNodes,
        frameId,
        variantHit.instanceId,
        playerStateRef.current.scrollOffsetX,
        playerStateRef.current.scrollOffsetY,
        pixelScale,
      );
      runInteractions(variantHit.interactions, variantHit.instanceId, trigRect);
    } else {
      const hit = resolveInteractiveHotspotMatches(scrolledNodes, frameId, local, 'press');
      if (hit !== null) {
        pressedSnapshotRef.current = playerStateRef.current;
        const trigRect = computeNodeViewportRect(
          scrolledNodes,
          frameId,
          hit.nodeId,
          playerStateRef.current.scrollOffsetX,
          playerStateRef.current.scrollOffsetY,
          pixelScale,
        );
        runInteractions(hit.interactions, undefined, trigRect);
      }
    }

    // 2. Arm drag session (either for an `On drag` trigger OR drag-to-scroll with inertia).
    // Defer `setPointerCapture` until movement crosses the drag threshold so quick taps/clicks
    // on tall scrollable mobile screens are never swallowed before `onClick`.
    const dragHotspot = resolveInteractiveHotspotMatches(scrolledNodes, frameId, local, 'drag');
    const nested = findScrollableFrameAtPoint(
      doc.nodes,
      frameId,
      local,
      playerStateRef.current.scrollOffsetX,
      playerStateRef.current.scrollOffsetY,
      playerStateRef.current.nestedScrolls,
    );
    const canDragScroll =
      nested !== null || maxScrollRef.current.maxScrollX > 0 || maxScrollRef.current.maxScrollY > 0;

    if (dragHotspot !== null || canDragScroll) {
      let startedOnInteractive = false;
      if (ecoFlowInteractiveLayerIds.size > 0) {
        const worldDownPt = applyToPoint(worldMatrix(scrolledNodes, frameId), local);
        const downHits = collectEcoFlowHitsAtPoint(scrolledNodes, frameId, worldDownPt);
        for (const hitId of downHits) {
          let cur: NodeId | null = hitId;
          while (cur !== null) {
            if (ecoFlowInteractiveLayerIds.has(cur)) {
              startedOnInteractive = true;
              break;
            }
            cur = scrolledNodes[cur]?.parent ?? null;
          }
          if (startedOnInteractive) break;
        }
      }
      const curNested = nested ? playerStateRef.current.nestedScrolls[nested.frameId] : undefined;
      dragSessionRef.current = {
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
        lastTime: performance.now(),
        startLocal: { x: local.x, y: local.y },
        targetNestedId: nested?.frameId ?? null,
        targetMaxX: nested ? nested.maxScrollX : maxScrollRef.current.maxScrollX,
        targetMaxY: nested ? nested.maxScrollY : maxScrollRef.current.maxScrollY,
        targetOverflow: nested
          ? nested.overflow
          : maxScrollRef.current.maxScrollX > 0 && maxScrollRef.current.maxScrollY > 0
            ? 'both'
            : maxScrollRef.current.maxScrollX > 0
              ? 'horizontal'
              : maxScrollRef.current.maxScrollY > 0
                ? 'vertical'
                : 'none',
        startScrollX: nested ? (curNested?.x ?? 0) : playerStateRef.current.scrollOffsetX,
        startScrollY: nested ? (curNested?.y ?? 0) : playerStateRef.current.scrollOffsetY,
        hasDragTrigger: dragHotspot !== null,
        dragTriggerNodeId: dragHotspot?.nodeId ?? null,
        startedOnInteractive,
        vx: 0,
        vy: 0,
        moved: false,
      };
    }
  };

  const handleMainPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const frameId = playerStateRef.current.currentFrameId;
    if (frameId === null) return;

    const drag = dragSessionRef.current;
    if (drag !== null && drag.pointerId === event.pointerId) {
      const dxClient = event.clientX - drag.startClientX;
      const dyClient = event.clientY - drag.startClientY;
      const dist = Math.hypot(dxClient, dyClient);
      const dragThreshold = drag.hasDragTrigger ? 5 : drag.startedOnInteractive ? 16 : 8;
      if (!drag.moved && dist >= dragThreshold) {
        drag.moved = true;
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Synthetic events in tests may not support pointer capture.
        }
        if (!drag.hasDragTrigger) setIsDraggingScroll(true);
      }
      if (drag.moved && !drag.hasDragTrigger) {
        const now = performance.now();
        const dt = Math.max(4, now - drag.lastTime);
        const scaleDenom = Math.max(0.25, displayScale * contentScale);
        const stepX = (drag.lastClientX - event.clientX) / scaleDenom;
        const stepY = (drag.lastClientY - event.clientY) / scaleDenom;
        drag.vx = drag.vx * 0.5 + (stepX / dt) * 0.5;
        drag.vy = drag.vy * 0.5 + (stepY / dt) * 0.5;
        drag.lastClientX = event.clientX;
        drag.lastClientY = event.clientY;
        drag.lastTime = now;

        const nextX =
          drag.targetOverflow === 'horizontal' || drag.targetOverflow === 'both'
            ? drag.startScrollX - dxClient / scaleDenom
            : drag.startScrollX;
        const nextY =
          drag.targetOverflow === 'vertical' || drag.targetOverflow === 'both'
            ? drag.startScrollY - dyClient / scaleDenom
            : drag.startScrollY;
        if (drag.targetNestedId !== null) {
          applyNestedScrollUpdate(
            drag.targetNestedId,
            nextX,
            nextY,
            drag.targetMaxX,
            drag.targetMaxY,
          );
        } else {
          applyRootScrollUpdate(nextX, nextY);
        }
      }
      return;
    }

    const local = toFrameLocalFromClient(event.clientX, event.clientY);

    // Stay in `While hovering` state while pointer remains inside original trigger bounds.
    if (hoverSnapshotRef.current !== null && hoverRegionRef.current !== null) {
      const r = hoverRegionRef.current;
      const inside =
        local.viewX >= r.x &&
        local.viewX <= r.x + r.width &&
        local.viewY >= r.y &&
        local.viewY <= r.y + r.height;
      if (inside) {
        setHoverCursor(true);
        return;
      }
      playerStateRef.current = hoverSnapshotRef.current;
      setPlayerState(hoverSnapshotRef.current);
      hoverSnapshotRef.current = null;
      hoverRegionRef.current = null;
      hoveredNodeRef.current = null;
      hoveredInstanceRef.current = null;
    }

    const scrolledNodes = buildLiveScrolledNodes(frameId);
    const restingScrolledNodes = buildScrolledFrameNodes(
      doc.nodes,
      frameId,
      playerStateRef.current.scrollOffsetY,
      playerStateRef.current.scrollOffsetX,
      playerStateRef.current.nestedScrolls,
    );
    const motionAnyHit =
      resolveMotionHitTarget(scrolledNodes, frameId, local) ??
      resolveMotionHitTarget(restingScrolledNodes, frameId, local);
    const motionHoverHit =
      resolveMotionHitTarget(scrolledNodes, frameId, local, 'hover') ??
      resolveMotionHitTarget(restingScrolledNodes, frameId, local, 'hover');
    const prevHover = hoveredMotionIdRef.current;
    const hoverChanged =
      (motionHoverHit?.nodeId ?? null) !== (prevHover?.nodeId ?? null) ||
      (motionHoverHit?.clipId ?? null) !== (prevHover?.clipId ?? null);
    if (hoverChanged) {
      if (prevHover !== null && !ecoFlowOwnedMotionKeys.has(`${prevHover.nodeId}::${prevHover.clipId}`)) {
        dispatchMotionEvent(prevHover.nodeId, 'hover-leave', prevHover.clipId);
      }
      hoveredMotionIdRef.current = motionHoverHit;
      if (motionHoverHit !== null && !ecoFlowOwnedMotionKeys.has(`${motionHoverHit.nodeId}::${motionHoverHit.clipId}`)) {
        dispatchMotionEvent(motionHoverHit.nodeId, 'hover-enter', motionHoverHit.clipId);
      }
    }

    // EcoFlow hover-enter / hover-leave dispatch (multi-hit + ancestor bubbling)
    let ecoFlowHoverHits: readonly NodeId[] = [];
    if (doc.ecoFlow !== undefined && doc.ecoFlow.nodes.length > 0) {
      const worldHoverPt = applyToPoint(worldMatrix(scrolledNodes, frameId), local);
      ecoFlowHoverHits = collectEcoFlowHitsAtPoint(scrolledNodes, frameId, worldHoverPt);
      const hitLayer = ecoFlowHoverHits[0] ?? null;
      const prevLayer = hoveredEcoFlowLayerRef.current;
      if (hitLayer !== prevLayer) {
        const now = performance.now();
        if (prevLayer !== null) {
          const leaveRes = dispatchEcoFlowLayerEvent(
            doc,
            ecoFlowRuntimeRef.current,
            'hover-leave',
            prevLayer,
            now,
          );
          if (leaveRes.handled) applyEcoFlowDispatchResult(leaveRes, now);
        }
        hoveredEcoFlowLayerRef.current = hitLayer;
        if (ecoFlowHoverHits.length > 0) {
          const enterRes = dispatchEcoFlowLayerEventFromHits(
            doc,
            ecoFlowRuntimeRef.current,
            'hover-enter',
            ecoFlowHoverHits,
            now,
          );
          if (enterRes.handled) applyEcoFlowDispatchResult(enterRes, now);
        }
      }
    }

    const vClick = resolveVariantInstanceHotspotMatches(
      scrolledNodes,
      frameId,
      local,
      'click',
      playerStateRef.current.variantStates,
    );
    const vHover = resolveVariantInstanceHotspotMatches(
      scrolledNodes,
      frameId,
      local,
      'hover',
      playerStateRef.current.variantStates,
    );
    const vPress = resolveVariantInstanceHotspotMatches(
      scrolledNodes,
      frameId,
      local,
      'press',
      playerStateRef.current.variantStates,
    );
    const vEnter = resolveVariantInstanceHotspotMatches(
      scrolledNodes,
      frameId,
      local,
      'mouse-enter',
      playerStateRef.current.variantStates,
    );
    const clickHit =
      vClick ?? resolveInteractiveHotspotMatches(scrolledNodes, frameId, local, 'click');
    const hoverHit =
      vHover ?? resolveInteractiveHotspotMatches(scrolledNodes, frameId, local, 'hover');
    const pressHit =
      vPress ?? resolveInteractiveHotspotMatches(scrolledNodes, frameId, local, 'press');
    const enterHit =
      vEnter ?? resolveInteractiveHotspotMatches(scrolledNodes, frameId, local, 'mouse-enter');
    const dragHit = resolveInteractiveHotspotMatches(scrolledNodes, frameId, local, 'drag');
    const motionInteractive =
      motionAnyHit !== null && hasInteractiveMotionTrigger(doc.nodes[motionAnyHit.nodeId]?.motion);
    let ecoFlowHoverInteractive = false;
    if (ecoFlowHoverHits.length > 0 && ecoFlowInteractiveLayerIds.size > 0) {
      for (const hitId of ecoFlowHoverHits) {
        let cur: NodeId | null = hitId;
        while (cur !== null) {
          if (ecoFlowInteractiveLayerIds.has(cur)) {
            ecoFlowHoverInteractive = true;
            break;
          }
          cur = doc.nodes[cur]?.parent ?? null;
        }
        if (ecoFlowHoverInteractive) break;
      }
    }
    setHoverCursor(
      motionInteractive ||
        ecoFlowHoverInteractive ||
        clickHit !== null ||
        hoverHit !== null ||
        pressHit !== null ||
        enterHit !== null ||
        dragHit !== null,
    );

    const nextHoverId = hoverHit?.nodeId ?? enterHit?.nodeId ?? null;
    const nextHoverInstanceId = vHover?.instanceId ?? vEnter?.instanceId ?? null;
    if (
      nextHoverId !== hoveredNodeRef.current ||
      nextHoverInstanceId !== hoveredInstanceRef.current
    ) {
      const prevHoverId = hoveredNodeRef.current;
      const prevInstanceId = hoveredInstanceRef.current;
      hoveredNodeRef.current = nextHoverId;
      hoveredInstanceRef.current = nextHoverInstanceId;
      if (prevHoverId !== null) {
        if (hoverSnapshotRef.current !== null) {
          playerStateRef.current = hoverSnapshotRef.current;
          setPlayerState(hoverSnapshotRef.current);
          hoverSnapshotRef.current = null;
          hoverRegionRef.current = null;
        }
        const leaveMatches =
          doc.nodes[prevHoverId]?.interactions?.filter((i) => i.trigger === 'mouse-leave') ?? [];
        if (leaveMatches.length > 0) runInteractions(leaveMatches, prevInstanceId ?? undefined);
      }
      const pixelScale = displayScale * contentScale;
      if (hoverHit !== null) {
        const spotId = vHover?.instanceId ?? hoverHit.nodeId;
        const spot = activeHotspots.find((h) => h.nodeId === spotId);
        hoverSnapshotRef.current = playerStateRef.current;
        hoverRegionRef.current = spot
          ? {
              x: spot.fixed ? spot.rect.x : spot.rect.x - playerStateRef.current.scrollOffsetX,
              y: spot.fixed ? spot.rect.y : spot.rect.y - playerStateRef.current.scrollOffsetY,
              width: spot.rect.width,
              height: spot.rect.height,
            }
          : null;
        const trigRect = computeNodeViewportRect(
          scrolledNodes,
          frameId,
          spotId,
          playerStateRef.current.scrollOffsetX,
          playerStateRef.current.scrollOffsetY,
          pixelScale,
        );
        runInteractions(hoverHit.interactions, vHover?.instanceId, trigRect);
      } else if (enterHit !== null) {
        const spotId = vEnter?.instanceId ?? enterHit.nodeId;
        const trigRect = computeNodeViewportRect(
          scrolledNodes,
          frameId,
          spotId,
          playerStateRef.current.scrollOffsetX,
          playerStateRef.current.scrollOffsetY,
          pixelScale,
        );
        runInteractions(enterHit.interactions, vEnter?.instanceId, trigRect);
      }
    }
  };

  const handleMainPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (pressedMotionIdRef.current !== null) {
      dispatchMotionEvent(
        pressedMotionIdRef.current.nodeId,
        'press-up',
        pressedMotionIdRef.current.clipId,
      );
      pressedMotionIdRef.current = null;
    }
    if (pressedSnapshotRef.current !== null) {
      playerStateRef.current = pressedSnapshotRef.current;
      setPlayerState(pressedSnapshotRef.current);
      pressedSnapshotRef.current = null;
    }

    const drag = dragSessionRef.current;
    dragSessionRef.current = null;
    setIsDraggingScroll(false);
    if (drag !== null && drag.pointerId === event.pointerId) {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore if not captured.
      }
      if (drag.moved) {
        suppressNextClickRef.current = true;
        if (suppressClickTimerRef.current !== null) {
          window.clearTimeout(suppressClickTimerRef.current);
        }
        suppressClickTimerRef.current = window.setTimeout(() => {
          suppressNextClickRef.current = false;
          suppressClickTimerRef.current = null;
        }, 0);
        const frameId = playerStateRef.current.currentFrameId;
        if (drag.hasDragTrigger && frameId !== null) {
          const scaleDenom = Math.max(0.25, displayScale * contentScale);
          const deltaFrame: Vec2 = {
            x: (event.clientX - drag.startClientX) / scaleDenom,
            y: (event.clientY - drag.startClientY) / scaleDenom,
          };
          const scrolledNodes = buildLiveScrolledNodes(frameId);
          const match = resolveDragTriggerMatch(scrolledNodes, frameId, drag.startLocal, deltaFrame);
          if (match !== null) {
            const trigRect = computeNodeViewportRect(
              scrolledNodes,
              frameId,
              match.nodeId,
              playerStateRef.current.scrollOffsetX,
              playerStateRef.current.scrollOffsetY,
              displayScale * contentScale,
            );
            runInteractions(match.interactions, undefined, trigRect);
          }
        } else if (Math.hypot(drag.vx, drag.vy) > 0.15) {
          startInertia({
            nestedId: drag.targetNestedId,
            maxX: drag.targetMaxX,
            maxY: drag.targetMaxY,
            vx:
              drag.targetOverflow === 'horizontal' || drag.targetOverflow === 'both' ? drag.vx : 0,
            vy: drag.targetOverflow === 'vertical' || drag.targetOverflow === 'both' ? drag.vy : 0,
            lastTime: performance.now(),
          });
        }
      }
    }
  };

  const handleMainMouseLeave = () => {
    setHoverCursor(false);
    if (hoveredMotionIdRef.current !== null) {
      dispatchMotionEvent(
        hoveredMotionIdRef.current.nodeId,
        'hover-leave',
        hoveredMotionIdRef.current.clipId,
      );
      hoveredMotionIdRef.current = null;
    }
    if (pressedMotionIdRef.current !== null) {
      dispatchMotionEvent(
        pressedMotionIdRef.current.nodeId,
        'press-up',
        pressedMotionIdRef.current.clipId,
      );
      pressedMotionIdRef.current = null;
    }
    const prevHoverId = hoveredNodeRef.current;
    const prevInstanceId = hoveredInstanceRef.current;
    hoveredNodeRef.current = null;
    hoveredInstanceRef.current = null;
    if (pressedSnapshotRef.current !== null) {
      playerStateRef.current = pressedSnapshotRef.current;
      setPlayerState(pressedSnapshotRef.current);
      pressedSnapshotRef.current = null;
    }
    if (hoverSnapshotRef.current !== null) {
      playerStateRef.current = hoverSnapshotRef.current;
      setPlayerState(hoverSnapshotRef.current);
      hoverSnapshotRef.current = null;
      hoverRegionRef.current = null;
    }
    if (prevHoverId !== null) {
      const leaveMatches =
        doc.nodes[prevHoverId]?.interactions?.filter((i) => i.trigger === 'mouse-leave') ?? [];
      if (leaveMatches.length > 0) runInteractions(leaveMatches, prevInstanceId ?? undefined);
    }
  };

  // Draggable vertical scrollbar pointer handler.
  const handleVerticalScrollbarDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (maxScrollY <= 0) return;
    event.stopPropagation();
    event.preventDefault();
    cancelScrollAnimations();
    const track = event.currentTarget;
    const trackRect = track.getBoundingClientRect();
    const updateFromClientY = (clientY: number) => {
      const frac = Math.max(0, Math.min(1, (clientY - trackRect.top) / Math.max(1, trackRect.height)));
      applyRootScrollUpdate(playerStateRef.current.scrollOffsetX, frac * maxScrollY);
    };
    updateFromClientY(event.clientY);
    const onMove = (ev: PointerEvent) => updateFromClientY(ev.clientY);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Draggable horizontal scrollbar pointer handler.
  const handleHorizontalScrollbarDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (maxScrollX <= 0) return;
    event.stopPropagation();
    event.preventDefault();
    cancelScrollAnimations();
    const track = event.currentTarget;
    const trackRect = track.getBoundingClientRect();
    const updateFromClientX = (clientX: number) => {
      const frac = Math.max(0, Math.min(1, (clientX - trackRect.left) / Math.max(1, trackRect.width)));
      applyRootScrollUpdate(frac * maxScrollX, playerStateRef.current.scrollOffsetY);
    };
    updateFromClientX(event.clientX);
    const onMove = (ev: PointerEvent) => updateFromClientX(ev.clientX);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  if (!open) return null;

  const viewportDisplayW = Math.round(screenWidth * displayScale);
  const viewportDisplayH = Math.round(screenHeight * displayScale);
  const scrollRatioY = maxScrollY > 0 ? playerState.scrollOffsetY / maxScrollY : 0;
  const thumbFractionY = Math.max(
    0.12,
    Math.min(1, visibleFrameHeight / Math.max(1, contentHeight)),
  );
  const scrollRatioX = maxScrollX > 0 ? playerState.scrollOffsetX / maxScrollX : 0;
  const thumbFractionX = Math.max(
    0.12,
    Math.min(1, visibleFrameWidth / Math.max(1, contentWidth)),
  );

  return (
    <div
      ref={playerRootRef}
      className="proto-player"
      data-stage-bg={stageBg}
      data-active-artboard={playerState.currentFrameId ?? ''}
      role="dialog"
      aria-modal="true"
      aria-label={p.prPlayerAria}
      data-testid="prototype-player"
    >
      <header className="proto-player-bar">
        <div className="proto-player-group">
          <span className="proto-player-badge">
            <PlayIcon size={11} />
            <span>Present</span>
          </span>
          {flows.length > 0 ? (
            <select
              className="select proto-player-flow-select"
              aria-label={p.prActiveFlow}
              value={activeFlow?.id ?? ''}
              onChange={(event) => {
                handleSelectFlow(event.target.value);
                event.currentTarget.blur();
              }}
            >
              {flows.map((flow) => (
                <option key={flow.id} value={flow.id}>
                  {flow.name}
                </option>
              ))}
            </select>
          ) : null}
          {currentFrame !== undefined &&
          (flows.length === 0 ||
            currentFrame.name !== activeFlow?.name ||
            playerState.history.length > 0) ? (
            <span className="proto-player-frame-name" data-testid="proto-player-frame-name">
              {currentFrame.name}
              {playerState.history.length > 0 ? ` · Step ${playerState.history.length + 1}` : ''}
            </span>
          ) : null}
        </div>

        <div className="proto-player-group">
          {allFrames.length > 1 ||
          playerState.history.length > 0 ||
          playerState.overlays.length > 0 ? (
            <button
              type="button"
              className="proto-player-btn"
              aria-label={p.prBack}
              title={p.prBackTitle}
              disabled={playerState.history.length === 0 && playerState.overlays.length === 0}
              onClick={handleBack}
            >
              <ArrowLeftIcon size={13} />
              <span>{p.prBack}</span>
            </button>
          ) : null}
          {hasFrameMotion ? (
            <button
              type="button"
              className={`proto-player-btn${motionPaused ? ' is-active' : ''}`}
              aria-label={motionPaused ? p.prResumeAnim : p.prPauseAnim}
              aria-pressed={motionPaused}
              title={motionPaused ? `${p.prResumeAnim} (Space)` : `${p.prPauseAnim} (Space)`}
              data-testid="proto-player-pause"
              onClick={handleToggleMotionPause}
            >
              {motionPaused ? <PlayIcon size={11} /> : <PauseIcon size={11} />}
              <span>{motionPaused ? 'Play' : 'Pause'}</span>
            </button>
          ) : null}
          <button
            type="button"
            className="proto-player-btn"
            aria-label={p.prRestart}
            title={p.prRestartTitle}
            onClick={handleRestart}
          >
            <RestartIcon size={13} />
            <span>{p.prRestart}</span>
          </button>
          {allFrames.length > 1 && currentFrameIndex >= 0 ? (
            <div className="proto-stepper" aria-label={p.prStepperAria}>
              <button
                type="button"
                className="proto-stepper-btn"
                aria-label={p.prPrevScreen}
                title={p.prPrevScreen}
                onClick={() => handleStepFrame(-1)}
              >
                ‹
              </button>
              <span className="proto-stepper-count" data-testid="proto-stepper-count">
                {currentFrameIndex + 1} / {allFrames.length}
              </span>
              <button
                type="button"
                className="proto-stepper-btn"
                aria-label={p.prNextScreen}
                title={`${p.prNextScreen} (ArrowRight)`}
                onClick={() => handleStepFrame(1)}
              >
                ›
              </button>
            </div>
          ) : null}
        </div>

        <div className="proto-player-group">
          <StudioSelect
            size="sm"
            className="proto-player-device-select"
            ariaLabel="Device frame"
            value={deviceId}
            options={PROTOTYPE_DEVICE_PRESETS.map((preset) => ({
              value: preset.id,
              label: preset.label,
            }))}
            onChange={(nextId) => {
              setDeviceId(nextId as PrototypeDeviceId);
            }}
          />
          <div className="proto-scale-group" role="group" aria-label={p.prScaleMode}>
            {(['fit-width', 'fit', 'actual', 'fill'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                className={`proto-scale-btn${scaleMode === mode ? ' is-active' : ''}`}
                onClick={() => setScaleMode(mode)}
              >
                {mode === 'fit-width'
                  ? 'Fit W'
                  : mode === 'fit'
                    ? 'Fit'
                    : mode === 'actual'
                      ? '100%'
                      : 'Fill'}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`proto-player-btn${showHotspots ? ' is-active' : ''}`}
            aria-pressed={showHotspots}
            onClick={() => setShowHotspots((v) => !v)}
          >
            Hotspots
          </button>
          <button
            type="button"
            className="proto-player-btn"
            aria-label={p.prStageBg}
            title={p.prStageBgTitle}
            onClick={handleCycleStageBg}
          >
            {stageBg === 'dark' ? 'Stage: Dark' : stageBg === 'charcoal' ? 'Stage: Slate' : 'Stage: Light'}
          </button>
          <button
            type="button"
            className={`proto-player-btn${isFullscreen ? ' is-active' : ''}`}
            aria-label={p.prFullscreen}
            title={p.prFullscreen}
            onClick={handleToggleFullscreen}
          >
            {isFullscreen ? 'Exit Full' : 'Fullscreen'}
          </button>
          <button
            type="button"
            className="proto-player-close"
            aria-label={p.prClose}
            title={p.prCloseTitle}
            onClick={onClose}
          >
            {p.exClose}
          </button>
        </div>
      </header>

      <div className="proto-player-stage" ref={stageHostRef}>
        {currentFrame === undefined ? (
          <div className="proto-player-empty">
            <p>{p.prEmptyHint}</p>
          </div>
        ) : (
          <div
            className="proto-device-shell"
            data-bezel={devicePreset.bezel}
            data-testid="proto-device-shell"
          >
            {devicePreset.bezel === 'browser' ? (
              <div className="proto-device-browser-bar">
                <span className="proto-browser-dots" aria-hidden="true">
                  <i className="is-red" />
                  <i className="is-amber" />
                  <i className="is-green" />
                </span>
                <span className="proto-browser-url">{currentFrame.name}</span>
              </div>
            ) : null}

            <div
              ref={viewportRef}
              className="proto-player-viewport"
              data-scrollable={maxScrollY > 0 || maxScrollX > 0 ? 'true' : 'false'}
              data-scroll-x={playerState.scrollOffsetX}
              data-scroll-y={playerState.scrollOffsetY}
              data-max-scroll-x={maxScrollX}
              data-max-scroll-y={maxScrollY}
              data-scale-mode={scaleMode}
              data-variable-overrides={JSON.stringify(playerState.variableOverrides)}
              data-nested-scrolls={JSON.stringify(playerState.nestedScrolls)}
              data-variant-states={JSON.stringify(playerState.variantStates)}
              data-motion-states={JSON.stringify(
                Object.fromEntries(
                  Object.entries(motionRuntimesRef.current).map(([id, rt]) => [
                    id,
                    {
                      clipId: rt.clipId,
                      toggledOn: rt.toggledOn,
                      currentMs: Math.round(rt.currentMs),
                      track: rt.track,
                      playing: rt.playing,
                    },
                  ]),
                ),
              )}
              data-ecoflow-active-artboard={ecoFlowRuntimeRef.current.activeArtboardId ?? ''}
              data-ecoflow-counters={JSON.stringify(ecoFlowRuntimeRef.current.counters)}
              data-ecoflow-switches={JSON.stringify(ecoFlowRuntimeRef.current.switchStates)}
              data-ecoflow-multi-switches={JSON.stringify(ecoFlowRuntimeRef.current.multiSwitchStates)}
              data-ecoflow-text-inputs={JSON.stringify(ecoFlowRuntimeRef.current.textInputs)}
              data-ecoflow-lists={JSON.stringify(ecoFlowRuntimeRef.current.lists)}
              data-ecoflow-overrides-count={Object.keys(ecoFlowRuntimeRef.current.overrides).length}
              data-ecoflow-pinned-count={ecoFlowPinnedIds.length}
              style={{
                width: viewportDisplayW,
                height: viewportDisplayH,
              }}
            >
              {devicePreset.bezel === 'phone-notch' ? (
                <div className="proto-device-island" aria-hidden="true" />
              ) : null}
              {devicePreset.bezel === 'phone-punch' ? (
                <div className="proto-device-punch" aria-hidden="true" />
              ) : null}

              <canvas
                ref={mainCanvasRef}
                className="proto-player-canvas"
                data-testid="proto-player-canvas"
                style={{
                  width: '100%',
                  height: '100%',
                  cursor: isDraggingScroll
                    ? 'grabbing'
                    : hoverCursor
                      ? 'pointer'
                      : 'default',
                }}
                onClick={handleMainClick}
                onPointerDown={handleMainPointerDown}
                onPointerMove={handleMainPointerMove}
                onPointerUp={handleMainPointerUp}
                onPointerCancel={handleMainPointerUp}
                onMouseLeave={handleMainMouseLeave}
              />

              {open &&
              !isScreenTransitioning &&
              playerState.overlays.length === 0 &&
              playerState.currentFrameId !== null ? (() => {
                const variantComposed = composeFrameWithVariantInstances(
                  doc.nodes,
                  playerState.currentFrameId,
                  playerState.variantStates,
                );
                const motionComposed = composeFrameWithMotion(
                  variantComposed,
                  playerState.currentFrameId,
                  motionRuntimesRef.current,
                );
                const composed = composeSceneWithEcoFlow(
                  motionComposed,
                  ecoFlowRuntimeRef.current,
                  performance.now(),
                );
                const specs = collectEcoFlowTextInputOverlays(
                  doc,
                  composed,
                  playerState.currentFrameId,
                );
                const pxScale = displayScale * contentScale;
                return specs.map((spec) => {
                  const left = (spec.bounds.x - playerState.scrollOffsetX) * pxScale;
                  const top = (spec.bounds.y - playerState.scrollOffsetY) * pxScale;
                  const width = Math.max(24, spec.bounds.width * pxScale);
                  const height = Math.max(20, spec.bounds.height * pxScale);
                  const curVal = ecoFlowRuntimeRef.current.textInputs[spec.flowNodeId] ?? '';
                  const inputStyle: React.CSSProperties = {
                    position: 'absolute',
                    left,
                    top,
                    width,
                    height,
                    fontFamily: spec.fontFamily,
                    fontSize: `${Math.max(10, spec.fontSize * pxScale)}px`,
                    fontWeight: spec.fontWeight,
                    color: spec.textColor,
                    textAlign: spec.textAlign,
                    backgroundColor: spec.hasOpaqueFill ? 'transparent' : 'rgba(15, 23, 42, 0.04)',
                    borderRadius: `${Math.max(0, spec.cornerRadius * pxScale)}px`,
                    paddingLeft: `${Math.max(4, spec.paddingLeft * pxScale)}px`,
                    paddingRight: `${Math.max(4, spec.paddingRight * pxScale)}px`,
                    paddingTop: `${Math.max(2, spec.paddingTop * pxScale)}px`,
                    paddingBottom: `${Math.max(2, spec.paddingBottom * pxScale)}px`,
                  };
                  return spec.multiline ? (
                    <textarea
                      key={spec.flowNodeId}
                      className="proto-text-input is-multiline"
                      data-testid="proto-text-input"
                      data-ef-flow-node={spec.flowNodeId}
                      aria-label={spec.placeholder}
                      placeholder={spec.placeholder}
                      value={curVal}
                      style={inputStyle}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                      onFocus={() => handleEcoFlowTextInputEvent(spec.flowNodeId, 'focus')}
                      onBlur={() => handleEcoFlowTextInputEvent(spec.flowNodeId, 'blur')}
                      onChange={(e) =>
                        handleEcoFlowTextInputEvent(spec.flowNodeId, 'change', e.target.value)
                      }
                    />
                  ) : (
                    <input
                      key={spec.flowNodeId}
                      type={spec.inputType}
                      className="proto-text-input"
                      data-testid="proto-text-input"
                      data-ef-flow-node={spec.flowNodeId}
                      aria-label={spec.placeholder}
                      placeholder={spec.placeholder}
                      value={curVal}
                      style={inputStyle}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                      onFocus={() => handleEcoFlowTextInputEvent(spec.flowNodeId, 'focus')}
                      onBlur={() => handleEcoFlowTextInputEvent(spec.flowNodeId, 'blur')}
                      onChange={(e) =>
                        handleEcoFlowTextInputEvent(spec.flowNodeId, 'change', e.target.value)
                      }
                      onKeyDown={(e) => {
                        if (spec.submitOnEnter && e.key === 'Enter') {
                          e.preventDefault();
                          handleEcoFlowTextInputEvent(spec.flowNodeId, 'submit', curVal);
                        }
                      }}
                    />
                  );
                });
              })() : null}

              {maxScrollY > 0 ? (
                <div
                  className="proto-scrollbar-track"
                  role="scrollbar"
                  aria-orientation="vertical"
                  aria-label="Vertical scroll"
                  aria-valuemin={0}
                  aria-valuemax={maxScrollY}
                  aria-valuenow={playerState.scrollOffsetY}
                  data-testid="proto-scrollbar-y"
                  onPointerDown={handleVerticalScrollbarDown}
                >
                  <div
                    className="proto-scrollbar-thumb"
                    style={{
                      height: `${Math.round(thumbFractionY * 100)}%`,
                      top: `${Math.round(scrollRatioY * (1 - thumbFractionY) * 100)}%`,
                    }}
                  />
                </div>
              ) : null}

              {maxScrollX > 0 ? (
                <div
                  className="proto-scrollbar-track-x"
                  role="scrollbar"
                  aria-orientation="horizontal"
                  aria-label="Horizontal scroll"
                  aria-valuemin={0}
                  aria-valuemax={maxScrollX}
                  aria-valuenow={playerState.scrollOffsetX}
                  data-testid="proto-scrollbar-x"
                  onPointerDown={handleHorizontalScrollbarDown}
                >
                  <div
                    className="proto-scrollbar-thumb-x"
                    style={{
                      width: `${Math.round(thumbFractionX * 100)}%`,
                      left: `${Math.round(scrollRatioX * (1 - thumbFractionX) * 100)}%`,
                    }}
                  />
                </div>
              ) : null}

              {devicePreset.bezel === 'phone-notch' || devicePreset.bezel === 'tablet' ? (
                <div className="proto-device-home-bar" aria-hidden="true" />
              ) : null}

              {playerState.overlays.map((overlay, idx) => (
                <PrototypeOverlayLayer
                  key={`${overlay.frameId}-${idx}`}
                  overlay={overlay}
                  docNodes={doc.nodes}
                  rootId={doc.rootId}
                  store={store}
                  variables={runtimeVariables}
                  variantStates={playerState.variantStates}
                  viewportDisplayW={viewportDisplayW}
                  viewportDisplayH={viewportDisplayH}
                  scale={displayScale * contentScale}
                  showHotspots={showHotspots || flashHotspots}
                  onFlashHotspots={triggerHotspotFlash}
                  onOutsideClick={() => {
                    if (overlay.closeOnOutsideClick) handleBack();
                  }}
                  onTriggerInteractions={runInteractions}
                />
              ))}
            </div>
          </div>
        )}

        {playerState.pendingUrl !== null ? (
          <div className="proto-url-banner" role="status" data-testid="proto-url-banner">
            <span className="proto-url-text">External link: {playerState.pendingUrl}</span>
            <button
              type="button"
              className="proto-player-btn"
              onClick={() => {
                void navigator.clipboard?.writeText(playerState.pendingUrl ?? '');
                setCopiedUrl(true);
              }}
            >
              {copiedUrl ? 'Copied' : 'Copy URL'}
            </button>
            <button
              type="button"
              className="proto-player-btn"
              onClick={() => setPlayerState((prev) => ({ ...prev, pendingUrl: null }))}
            >
              Dismiss
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Live Interactive Overlay layer supporting:
 * - Full Keyframe Motion timelines (auto, click, hover, press)
 * - Interactive Variant Instances inside overlays
 * - Hover / Press / Mouse-Enter / Mouse-Leave interactions
 * - Internal scrolling (`overflowScroll`) via mouse wheel
 * - Backdrop Blur (`backdropFilter: blur(Npx)`)
 * - Exact placement (`center`, corners, `manual`, `relative-below/above/left/right`)
 */
function PrototypeOverlayLayer({
  overlay,
  docNodes,
  rootId,
  store,
  variables,
  variantStates,
  viewportDisplayW,
  viewportDisplayH,
  scale,
  showHotspots,
  onFlashHotspots,
  onOutsideClick,
  onTriggerInteractions,
}: {
  readonly overlay: PrototypeOverlayEntry;
  readonly docNodes: NodeMap;
  readonly rootId: NodeId;
  readonly store: DocumentStore;
  readonly variables: VariableMap;
  readonly variantStates: Readonly<Record<NodeId, NodeId>>;
  readonly viewportDisplayW: number;
  readonly viewportDisplayH: number;
  readonly scale: number;
  readonly showHotspots: boolean;
  readonly onFlashHotspots: () => void;
  readonly onOutsideClick: () => void;
  readonly onTriggerInteractions: (
    interactions: readonly PrototypeInteraction[],
    contextInstanceId?: NodeId,
    triggerRect?: Rect,
  ) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const motionRuntimesRef = useRef<Readonly<Record<NodeId, MotionNodeRuntime>>>({});
  const hoveredMotionRef = useRef<MotionHitTarget | null>(null);
  const pressedMotionRef = useRef<MotionHitTarget | null>(null);
  const hoveredNodeRef = useRef<NodeId | null>(null);
  const rafRef = useRef<number | null>(null);
  const [hoverCursor, setHoverCursor] = useState(false);
  const [motionTick, setMotionTick] = useState(0);
  const [overlayAssetTick, setOverlayAssetTick] = useState(0);
  const [scrollOffset, setScrollOffset] = useState<Vec2>({ x: 0, y: 0 });
  const scrollOffsetRef = useRef(scrollOffset);
  scrollOffsetRef.current = scrollOffset;
  const overlaySettleTimerRef = useRef<number | null>(null);

  const invalidateOverlayAssets = useCallback(() => {
    setOverlayAssetTick((t) => t + 1);
  }, []);

  useEffect(() => {
    return store.assetStore.onSourceReady(invalidateOverlayAssets);
  }, [store, invalidateOverlayAssets]);

  const frame = docNodes[overlay.frameId];
  const width = frame?.type === 'frame' ? Math.max(1, frame.size.width) : 300;
  const height = frame?.type === 'frame' ? Math.max(1, frame.size.height) : 200;
  const anim = overlayEntranceAnim(overlay.transition);

  const contentSize = useMemo(
    () => computeFrameContentSize(docNodes, overlay.frameId),
    [docNodes, overlay.frameId],
  );
  const overflowMode = frame?.type === 'frame' ? (frame.overflowScroll ?? 'none') : 'none';
  const maxScrollX =
    overflowMode === 'horizontal' || overflowMode === 'both'
      ? Math.max(0, Math.round(contentSize.width - width))
      : 0;
  const maxScrollY =
    overflowMode === 'vertical' || overflowMode === 'both'
      ? Math.max(0, Math.round(contentSize.height - height))
      : 0;

  // Initialize Motion runtimes when overlay mounts or switches frames.
  useEffect(() => {
    setScrollOffset({ x: 0, y: 0 });
    hoveredMotionRef.current = null;
    pressedMotionRef.current = null;
    hoveredNodeRef.current = null;
    motionRuntimesRef.current = createInitialMotionRuntimes(
      docNodes,
      overlay.frameId,
      performance.now(),
    );
    setMotionTick((t) => t + 1);
  }, [docNodes, overlay.frameId]);

  const dispatchOverlayMotion = useCallback(
    (nodeId: NodeId, event: MotionPointerEvent, targetClipId?: string): boolean => {
      const timeline = docNodes[nodeId]?.motion;
      if (timeline === undefined) return false;
      const nextRt = triggerMotionRuntime(
        timeline,
        motionRuntimesRef.current[nodeId],
        nodeId,
        event,
        performance.now(),
        targetClipId,
      );
      if (nextRt === null) return false;
      motionRuntimesRef.current = {
        ...motionRuntimesRef.current,
        [nodeId]: nextRt,
      };
      setMotionTick((t) => t + 1);
      return true;
    },
    [docNodes],
  );

  // Non-passive wheel scrolling inside scrollable overlays.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null || (maxScrollX <= 0 && maxScrollY <= 0)) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const denom = Math.max(0.25, scale);
      const rawDX = event.shiftKey && Math.abs(event.deltaX) < 0.5 ? event.deltaY : event.deltaX;
      const rawDY = event.shiftKey && Math.abs(event.deltaX) < 0.5 ? 0 : event.deltaY;
      setScrollOffset((prev) => {
        const nx =
          maxScrollX > 0 ? Math.max(0, Math.min(maxScrollX, Math.round(prev.x + rawDX / denom))) : 0;
        const ny =
          maxScrollY > 0 ? Math.max(0, Math.min(maxScrollY, Math.round(prev.y + rawDY / denom))) : 0;
        if (nx === prev.x && ny === prev.y) return prev;
        markImageResampleGesture(160);
        return { x: nx, y: ny };
      });
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [maxScrollX, maxScrollY, scale]);

  // Live 60fps Canvas2D loop for overlay (Motion + Variants + Scroll + Runtime Variables).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null || frame?.type !== 'frame') return;
    const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));

    const paint = (now: number) => {
      const ctx = canvas.getContext('2d');
      if (ctx === null) return;
      const stepped = advanceMotionRuntimes(docNodes, motionRuntimesRef.current, now);
      motionRuntimesRef.current = stepped.runtimes;

      const withVariants = composeFrameWithVariantInstances(
        docNodes,
        overlay.frameId,
        variantStates,
      );
      const composed = composeFrameWithMotion(
        withVariants,
        overlay.frameId,
        motionRuntimesRef.current,
      );

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      renderFrameDirect(
        ctx,
        composed,
        rootId,
        overlay.frameId,
        width,
        height,
        dpr,
        scrollOffsetRef.current.x,
        scrollOffsetRef.current.y,
        undefined,
        1,
        variables,
        store,
        invalidateOverlayAssets,
      );
      if (imageSurfaceRefillPending()) {
        if (overlaySettleTimerRef.current !== null) window.clearTimeout(overlaySettleTimerRef.current);
        overlaySettleTimerRef.current = window.setTimeout(() => {
          overlaySettleTimerRef.current = null;
          setOverlayAssetTick((t) => t + 1);
        }, 90);
      }
      if (showHotspots) {
        const spots = [
          ...collectFrameHotspots(composed, overlay.frameId),
          ...collectVariantInstanceHotspots(composed, overlay.frameId, variantStates),
          ...collectMotionHotspots(composed, overlay.frameId),
        ];
        for (const spot of spots) {
          const ownerId = spot.motionOwnerId ?? spot.nodeId;
          const isActiveToggle =
            spot.kind === 'motion' && motionRuntimesRef.current[ownerId]?.toggledOn === true;
          drawHotspotHint(
            ctx,
            spot,
            scrollOffsetRef.current.x,
            scrollOffsetRef.current.y,
            1,
            isActiveToggle,
          );
        }
      }
      ctx.restore();

      if (stepped.anyPlaying) {
        rafRef.current = window.requestAnimationFrame(paint);
      } else {
        rafRef.current = null;
      }
    };

    if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
    rafRef.current = window.requestAnimationFrame(paint);
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (overlaySettleTimerRef.current !== null) {
        window.clearTimeout(overlaySettleTimerRef.current);
        overlaySettleTimerRef.current = null;
      }
    };
  }, [
    docNodes,
    frame,
    height,
    invalidateOverlayAssets,
    motionTick,
    overlay.frameId,
    overlayAssetTick,
    rootId,
    scrollOffset,
    showHotspots,
    store,
    variables,
    variantStates,
    width,
  ]);

  if (frame?.type !== 'frame') return null;

  const displayW = Math.round(width * scale);
  const displayH = Math.round(height * scale);
  const placement = resolveOverlayPlacement(
    overlay,
    viewportDisplayW,
    viewportDisplayH,
    displayW,
    displayH,
  );

  const overlayLocalPoint = (event: React.MouseEvent<HTMLCanvasElement>): Vec2 => {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / Math.max(1, rect.width)) * width + scrollOffsetRef.current.x,
      y:
        ((event.clientY - rect.top) / Math.max(1, rect.height)) * height + scrollOffsetRef.current.y,
    };
  };

  const liveOverlayNodes = () =>
    buildScrolledFrameNodes(
      composeFrameWithMotion(docNodes, overlay.frameId, motionRuntimesRef.current),
      overlay.frameId,
      scrollOffsetRef.current.y,
      scrollOffsetRef.current.x,
    );

  return (
    <div
      className="proto-overlay-scrim"
      data-testid="proto-player-overlay"
      data-overlay-position={overlay.position}
      data-backdrop-blur={overlay.backdropBlur ?? 0}
      style={{
        backgroundColor: `rgba(0, 0, 0, ${overlay.backdropOpacity})`,
        ...(overlay.backdropBlur !== undefined && overlay.backdropBlur > 0
          ? {
              backdropFilter: `blur(${overlay.backdropBlur}px)`,
              WebkitBackdropFilter: `blur(${overlay.backdropBlur}px)`,
            }
          : {}),
        animationName: anim.durationMs > 0 ? 'proto-overlay-fade' : 'none',
        animationDuration: `${Math.min(240, anim.durationMs)}ms`,
        animationTimingFunction: 'ease-out',
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onOutsideClick();
      }}
    >
      <canvas
        ref={canvasRef}
        className="proto-overlay-canvas"
        data-testid="proto-overlay-canvas"
        style={{
          left: Math.round(placement.left),
          top: Math.round(placement.top),
          width: displayW,
          height: displayH,
          cursor: hoverCursor ? 'pointer' : 'default',
          animationName: anim.name,
          animationDuration: `${anim.durationMs}ms`,
          animationTimingFunction: anim.easing,
          animationFillMode: 'both',
        }}
        onMouseMove={(event) => {
          const pt = overlayLocalPoint(event);
          const scrolled = liveOverlayNodes();
          const motionAny = resolveMotionHitTarget(scrolled, overlay.frameId, pt);
          const motionHover = resolveMotionHitTarget(scrolled, overlay.frameId, pt, 'hover');
          const prevOvHover = hoveredMotionRef.current;
          const ovHoverChanged =
            (motionHover?.nodeId ?? null) !== (prevOvHover?.nodeId ?? null) ||
            (motionHover?.clipId ?? null) !== (prevOvHover?.clipId ?? null);
          if (ovHoverChanged) {
            if (prevOvHover !== null) {
              dispatchOverlayMotion(prevOvHover.nodeId, 'hover-leave', prevOvHover.clipId);
            }
            hoveredMotionRef.current = motionHover;
            if (motionHover !== null) {
              dispatchOverlayMotion(motionHover.nodeId, 'hover-enter', motionHover.clipId);
            }
          }
          const vClick = resolveVariantInstanceHotspotMatches(
            scrolled,
            overlay.frameId,
            pt,
            'click',
            variantStates,
          );
          const vEnter = resolveVariantInstanceHotspotMatches(
            scrolled,
            overlay.frameId,
            pt,
            'mouse-enter',
            variantStates,
          );
          const hitClick =
            vClick ?? resolveInteractiveHotspotMatches(scrolled, overlay.frameId, pt, 'click');
          const hitPress = resolveInteractiveHotspotMatches(scrolled, overlay.frameId, pt, 'press');
          const hitEnter =
            vEnter ?? resolveInteractiveHotspotMatches(scrolled, overlay.frameId, pt, 'mouse-enter');
          const motionInteractive =
            motionAny !== null && hasInteractiveMotionTrigger(docNodes[motionAny.nodeId]?.motion);
          setHoverCursor(
            motionInteractive || hitClick !== null || hitPress !== null || hitEnter !== null,
          );

          const nextHoverId = hitEnter?.nodeId ?? null;
          if (nextHoverId !== hoveredNodeRef.current) {
            const prevId = hoveredNodeRef.current;
            hoveredNodeRef.current = nextHoverId;
            if (prevId !== null) {
              const leaveMatches =
                docNodes[prevId]?.interactions?.filter((i) => i.trigger === 'mouse-leave') ?? [];
              if (leaveMatches.length > 0) onTriggerInteractions(leaveMatches);
            }
            if (hitEnter !== null) {
              onTriggerInteractions(hitEnter.interactions, vEnter?.instanceId);
            }
          }
        }}
        onMouseDown={(event) => {
          event.stopPropagation();
          const pt = overlayLocalPoint(event);
          const scrolled = liveOverlayNodes();
          const mPress = resolveMotionHitTarget(scrolled, overlay.frameId, pt, 'press');
          if (mPress !== null) {
            pressedMotionRef.current = mPress;
            dispatchOverlayMotion(mPress.nodeId, 'press-down', mPress.clipId);
          }
          const vPress = resolveVariantInstanceHotspotMatches(
            scrolled,
            overlay.frameId,
            pt,
            'press',
            variantStates,
          );
          if (vPress !== null) {
            onTriggerInteractions(vPress.interactions, vPress.instanceId);
            return;
          }
          const hit = resolveInteractiveHotspotMatches(scrolled, overlay.frameId, pt, 'press');
          if (hit !== null) onTriggerInteractions(hit.interactions);
        }}
        onMouseUp={() => {
          if (pressedMotionRef.current !== null) {
            dispatchOverlayMotion(
              pressedMotionRef.current.nodeId,
              'press-up',
              pressedMotionRef.current.clipId,
            );
            pressedMotionRef.current = null;
          }
        }}
        onMouseLeave={() => {
          setHoverCursor(false);
          if (hoveredMotionRef.current !== null) {
            dispatchOverlayMotion(
              hoveredMotionRef.current.nodeId,
              'hover-leave',
              hoveredMotionRef.current.clipId,
            );
            hoveredMotionRef.current = null;
          }
          if (pressedMotionRef.current !== null) {
            dispatchOverlayMotion(
              pressedMotionRef.current.nodeId,
              'press-up',
              pressedMotionRef.current.clipId,
            );
            pressedMotionRef.current = null;
          }
          if (hoveredNodeRef.current !== null) {
            const leaveMatches =
              docNodes[hoveredNodeRef.current]?.interactions?.filter(
                (i) => i.trigger === 'mouse-leave',
              ) ?? [];
            hoveredNodeRef.current = null;
            if (leaveMatches.length > 0) onTriggerInteractions(leaveMatches);
          }
        }}
        onClick={(event) => {
          event.stopPropagation();
          const pt = overlayLocalPoint(event);
          const scrolled = liveOverlayNodes();
          const mClick = resolveMotionHitTarget(scrolled, overlay.frameId, pt, 'click');
          let handledMotion = false;
          if (mClick !== null) {
            handledMotion = dispatchOverlayMotion(mClick.nodeId, 'click', mClick.clipId);
          }
          const vClick = resolveVariantInstanceHotspotMatches(
            scrolled,
            overlay.frameId,
            pt,
            'click',
            variantStates,
          );
          if (vClick !== null) {
            onTriggerInteractions(vClick.interactions, vClick.instanceId);
            return;
          }
          const hit = resolveInteractiveHotspotMatches(scrolled, overlay.frameId, pt, 'click');
          if (hit !== null) {
            onTriggerInteractions(hit.interactions);
          } else if (!handledMotion) {
            onFlashHotspots();
          }
        }}
      />
    </div>
  );
}

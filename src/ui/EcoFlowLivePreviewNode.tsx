import { memo, useEffect, useMemo, useRef } from 'react';
import type {
  DesignDocument,
  DocumentStore,
  EcoFlowNode,
  NodeId,
  NodeMap,
  PrototypeEasing,
  PrototypeTransitionType,
  VariableMap,
} from '../engine';
import {
  collectEcoFlowTextInputOverlays,
  createCamera,
  evaluateEasing,
  hitTestAll,
  renderDocument,
  screenToWorld,
  worldMatrix,
} from '../engine';
import { StudioSelect } from './StudioSelect';

export interface EcoFlowPreviewTransition {
  readonly fromArtboardId: NodeId;
  readonly toArtboardId: NodeId;
  readonly type: PrototypeTransitionType;
  readonly startMs: number;
  readonly durationMs: number;
  readonly easing: PrototypeEasing;
}

export interface EcoFlowPreviewOverlay {
  readonly artboardId: NodeId;
  readonly closeOnOutsideClick: boolean;
}

export interface EcoFlowLivePreviewNodeProps {
  readonly store: DocumentStore;
  readonly doc: DesignDocument;
  readonly node: EcoFlowNode;
  readonly composedNodes: NodeMap;
  readonly variables: VariableMap;
  readonly activeArtboardId: NodeId | null;
  readonly artboards: readonly { readonly id: NodeId; readonly name: string }[];
  readonly transition: EcoFlowPreviewTransition | null;
  readonly overlays: readonly EcoFlowPreviewOverlay[];
  readonly textInputValues?: Readonly<Record<string, string>> | undefined;
  readonly nowMs: number;
  readonly pulseActive: boolean;
  readonly renderTick: number;
  readonly onChangeArtboard: (artboardId: NodeId) => void;
  readonly onReset: () => void;
  readonly onResize: (width: number, height: number) => void;
  readonly onStageClick: (hitNodeIds: readonly NodeId[], artboardId: NodeId) => void;
  readonly onStageHover: (hitNodeIds: readonly NodeId[], artboardId: NodeId) => void;
  readonly onStageKey: (key: string) => void;
  readonly onTextInputEvent?: (
    flowNodeId: string,
    eventKind: 'change' | 'submit' | 'focus' | 'blur',
    nextText?: string,
  ) => void;
  readonly onCloseTopOverlay: () => void;
  readonly onPresent?: (() => void) | undefined;
}

const MIN_PREVIEW_W = 240;
const MAX_PREVIEW_W = 720;
const MIN_PREVIEW_H = 180;
const MAX_PREVIEW_H = 620;

function renderArtboardToCanvas(
  canvas: HTMLCanvasElement,
  composedNodes: NodeMap,
  rootId: NodeId,
  artboardId: NodeId,
  innerW: number,
  innerH: number,
  dpr: number,
  variables: VariableMap,
  store: DocumentStore,
): void {
  const frame = composedNodes[artboardId];
  if (frame === undefined || frame.type !== 'frame') return;
  const pad = 12;
  const availW = Math.max(40, innerW - pad * 2);
  const availH = Math.max(40, innerH - pad * 2);
  const scale = Math.min(
    availW / Math.max(1, frame.size.width),
    availH / Math.max(1, frame.size.height),
  );
  const drawW = frame.size.width * scale;
  const drawH = frame.size.height * scale;
  const offsetX = Math.floor((innerW - drawW) / 2);
  const offsetY = Math.floor((innerH - drawH) / 2);

  const pixelW = Math.max(1, Math.round(innerW * dpr));
  const pixelH = Math.max(1, Math.round(innerH * dpr));
  if (canvas.width !== pixelW || canvas.height !== pixelH) {
    canvas.width = pixelW;
    canvas.height = pixelH;
  }
  const ctx = canvas.getContext('2d');
  if (ctx === null) return;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, pixelW, pixelH);
  ctx.restore();

  const wm = worldMatrix(composedNodes, artboardId);
  const camera = createCamera({
    x: wm.e - offsetX / Math.max(1e-4, scale),
    y: wm.f - offsetY / Math.max(1e-4, scale),
    zoom: scale,
  });

  renderDocument(ctx, composedNodes, rootId, {
    camera,
    viewport: { width: innerW, height: innerH },
    pixelRatio: dpr,
    background: 'rgba(0, 0, 0, 0)',
    showGrid: false,
    artboards: [artboardId],
    includeRoots: [artboardId],
    cull: true,
    variables,
    resolveImageSource: (assetId: string) => store.assetStore.getObjectUrl(assetId),
    progressiveImageSurfaces: true,
  });
}

/**
 * Authoritative Present Output & Live Preview canvas rendered directly inside EcoFlow.
 * Supports smooth artboard transitions, overlays, pinned cross-artboard layers,
 * pointer clicks/hover, and keyboard shortcuts matching Present mode 1:1.
 */
export const EcoFlowLivePreviewNode = memo(function EcoFlowLivePreviewNode({
  store,
  doc,
  node,
  composedNodes,
  variables,
  activeArtboardId,
  artboards,
  transition,
  overlays,
  textInputValues,
  nowMs,
  pulseActive,
  renderTick,
  onChangeArtboard,
  onReset,
  onResize,
  onStageClick,
  onStageHover,
  onStageKey,
  onTextInputEvent,
  onCloseTopOverlay,
  onPresent,
}: EcoFlowLivePreviewNodeProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scratchFromRef = useRef<HTMLCanvasElement | null>(null);
  const scratchToRef = useRef<HTMLCanvasElement | null>(null);
  const scratchOverlayRef = useRef<HTMLCanvasElement | null>(null);
  const lastHoveredIdRef = useRef<NodeId | null>(null);
  const resizeStateRef = useRef<{
    readonly startX: number;
    readonly startY: number;
    readonly startW: number;
    readonly startH: number;
  } | null>(null);

  const stageWidth = Math.max(
    MIN_PREVIEW_W,
    Math.min(MAX_PREVIEW_W, typeof node.config.width === 'number' ? node.config.width : 372),
  );
  const stageHeight = Math.max(
    MIN_PREVIEW_H,
    Math.min(MAX_PREVIEW_H, typeof node.config.height === 'number' ? node.config.height : 300),
  );

  const resolvedArtboardId = useMemo<NodeId | null>(() => {
    if (activeArtboardId !== null && composedNodes[activeArtboardId]?.type === 'frame') {
      return activeArtboardId;
    }
    const configured =
      typeof node.config.artboardId === 'string' ? (node.config.artboardId as NodeId) : null;
    if (configured !== null && composedNodes[configured]?.type === 'frame') {
      return configured;
    }
    return artboards[0]?.id ?? null;
  }, [activeArtboardId, artboards, composedNodes, node.config.artboardId]);

  const topOverlay = overlays.length > 0 ? overlays[overlays.length - 1]! : null;
  const activeStageBoardId = topOverlay?.artboardId ?? resolvedArtboardId;

  const isActivelyTransitioning =
    transition !== null &&
    transition.type !== 'instant' &&
    transition.durationMs > 0 &&
    nowMs < transition.startMs + transition.durationMs &&
    composedNodes[transition.fromArtboardId]?.type === 'frame' &&
    composedNodes[transition.toArtboardId]?.type === 'frame';
  const effectiveTransitionNowMs = isActivelyTransitioning ? nowMs : 0;

  const textInputOverlays = useMemo(() => {
    if (activeStageBoardId === null || composedNodes[activeStageBoardId]?.type !== 'frame') {
      return [];
    }
    if (isActivelyTransitioning) {
      return [];
    }
    return collectEcoFlowTextInputOverlays(doc, composedNodes, activeStageBoardId);
  }, [activeStageBoardId, composedNodes, doc, isActivelyTransitioning]);

  const canvasRenderNodes = useMemo(() => {
    if (textInputOverlays.length === 0) return composedNodes;
    let patched: Record<NodeId, (typeof composedNodes)[NodeId]> | null = null;
    for (const ov of textInputOverlays) {
      const ids =
        ov.suppressedTextNodeIds ??
        (ov.placeholderTextNodeId !== undefined ? [ov.placeholderTextNodeId] : []);
      for (const pid of ids) {
        const pNode = (patched ?? composedNodes)[pid];
        if (pNode !== undefined && pNode.visible) {
          if (patched === null) patched = { ...composedNodes };
          patched[pid] = { ...pNode, visible: false };
        }
      }
    }
    return patched ?? composedNodes;
  }, [composedNodes, textInputOverlays]);

  const viewportMetrics = useMemo(() => {
    const innerW = Math.max(120, stageWidth - 20);
    const innerH = Math.max(110, stageHeight - 54);
    const targetId = topOverlay?.artboardId ?? resolvedArtboardId;
    if (targetId === null) {
      return { innerW, innerH, scale: 1, offsetX: 0, offsetY: 0 };
    }
    const frame = composedNodes[targetId];
    if (frame === undefined || frame.type !== 'frame') {
      return { innerW, innerH, scale: 1, offsetX: 0, offsetY: 0 };
    }
    const pad = topOverlay !== null ? 24 : 12;
    const availW = Math.max(40, innerW - pad * 2);
    const availH = Math.max(40, innerH - pad * 2);
    const scale = Math.min(
      availW / Math.max(1, frame.size.width),
      availH / Math.max(1, frame.size.height),
    );
    const drawW = frame.size.width * scale;
    const drawH = frame.size.height * scale;
    return {
      innerW,
      innerH,
      scale,
      offsetX: Math.floor((innerW - drawW) / 2),
      offsetY: Math.floor((innerH - drawH) / 2),
    };
  }, [composedNodes, resolvedArtboardId, stageHeight, stageWidth, topOverlay]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null || resolvedArtboardId === null) return;
    const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
    const { innerW, innerH } = viewportMetrics;
    const pixelW = Math.max(1, Math.round(innerW * dpr));
    const pixelH = Math.max(1, Math.round(innerH * dpr));
    if (canvas.width !== pixelW || canvas.height !== pixelH) {
      canvas.width = pixelW;
      canvas.height = pixelH;
    }
    const ctx = canvas.getContext('2d');
    if (ctx === null) return;

    if (isActivelyTransitioning && transition !== null) {
      if (scratchFromRef.current === null) scratchFromRef.current = document.createElement('canvas');
      if (scratchToRef.current === null) scratchToRef.current = document.createElement('canvas');
      renderArtboardToCanvas(
        scratchFromRef.current,
        canvasRenderNodes,
        doc.rootId,
        transition.fromArtboardId,
        innerW,
        innerH,
        dpr,
        variables,
        store,
      );
      renderArtboardToCanvas(
        scratchToRef.current,
        canvasRenderNodes,
        doc.rootId,
        transition.toArtboardId,
        innerW,
        innerH,
        dpr,
        variables,
        store,
      );
      const rawT = Math.max(0, Math.min(1, (effectiveTransitionNowMs - transition.startMs) / transition.durationMs));
      const t = evaluateEasing(transition.easing, rawT);

      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, pixelW, pixelH);
      if (
        transition.type === 'slide-in' ||
        transition.type === 'slide-out' ||
        transition.type === 'move-in' ||
        transition.type === 'move-out' ||
        transition.type === 'push'
      ) {
        const shift = Math.round(pixelW * t);
        if (transition.type === 'push') {
          ctx.drawImage(scratchFromRef.current, -shift, 0);
        } else {
          ctx.drawImage(scratchFromRef.current, 0, 0);
        }
        ctx.drawImage(scratchToRef.current, pixelW - shift, 0);
      } else {
        ctx.globalAlpha = 1 - t;
        ctx.drawImage(scratchFromRef.current, 0, 0);
        ctx.globalAlpha = t;
        ctx.drawImage(scratchToRef.current, 0, 0);
      }
      ctx.restore();
    } else {
      renderArtboardToCanvas(
        canvas,
        canvasRenderNodes,
        doc.rootId,
        resolvedArtboardId,
        innerW,
        innerH,
        dpr,
        variables,
        store,
      );
    }

    // Paint active overlays on top with crisp scrim backdrop (matching Present mode)
    if (overlays.length > 0) {
      if (scratchOverlayRef.current === null) {
        scratchOverlayRef.current = document.createElement('canvas');
      }
      for (const ov of overlays) {
        const ovFrame = canvasRenderNodes[ov.artboardId];
        if (ovFrame === undefined || ovFrame.type !== 'frame') continue;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
        ctx.fillRect(0, 0, pixelW, pixelH);
        renderArtboardToCanvas(
          scratchOverlayRef.current,
          canvasRenderNodes,
          doc.rootId,
          ov.artboardId,
          Math.max(80, innerW - 24),
          Math.max(80, innerH - 24),
          dpr,
          variables,
          store,
        );
        ctx.drawImage(
          scratchOverlayRef.current,
          Math.round(12 * dpr),
          Math.round(12 * dpr),
        );
        ctx.restore();
      }
    }
  }, [
    canvasRenderNodes,
    doc.rootId,
    effectiveTransitionNowMs,
    isActivelyTransitioning,
    overlays,
    renderTick,
    resolvedArtboardId,
    store,
    transition,
    variables,
    viewportMetrics,
  ]);

  const hitTestPreviewPoint = (
    event: React.PointerEvent<HTMLCanvasElement> | React.MouseEvent<HTMLCanvasElement>,
  ): { readonly hitIds: readonly NodeId[]; readonly boardId: NodeId | null; readonly outsideOverlay: boolean } => {
    const canvas = canvasRef.current;
    const boardId = topOverlay?.artboardId ?? resolvedArtboardId;
    if (canvas === null || boardId === null) {
      return { hitIds: [] as readonly NodeId[], boardId: null, outsideOverlay: false };
    }
    const frame = composedNodes[boardId];
    if (frame === undefined || frame.type !== 'frame') {
      return { hitIds: [] as readonly NodeId[], boardId: null, outsideOverlay: false };
    }
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return { hitIds: [] as readonly NodeId[], boardId, outsideOverlay: false };
    }
    const localX = ((event.clientX - rect.left) / rect.width) * viewportMetrics.innerW;
    const localY = ((event.clientY - rect.top) / rect.height) * viewportMetrics.innerH;
    const wm = worldMatrix(composedNodes, boardId);
    const camera = createCamera({
      x: wm.e - viewportMetrics.offsetX / Math.max(1e-4, viewportMetrics.scale),
      y: wm.f - viewportMetrics.offsetY / Math.max(1e-4, viewportMetrics.scale),
      zoom: viewportMetrics.scale,
    });
    const world = screenToWorld(camera, { x: localX, y: localY });
    const hitIds = hitTestAll(composedNodes, boardId, world, {
      includeLocked: true,
      tolerance: 4 / Math.max(0.1, viewportMetrics.scale),
    });
    return {
      hitIds,
      boardId,
      outsideOverlay: topOverlay !== null && hitIds.length === 0,
    };
  };

  const handleResizePointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    resizeStateRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      startW: stageWidth,
      startH: stageHeight,
    };
    const onMove = (moveEvent: PointerEvent) => {
      const s = resizeStateRef.current;
      if (s === null) return;
      const nextW = Math.max(MIN_PREVIEW_W, Math.min(MAX_PREVIEW_W, Math.round(s.startW + (moveEvent.clientX - s.startX))));
      const nextH = Math.max(MIN_PREVIEW_H, Math.min(MAX_PREVIEW_H, Math.round(s.startH + (moveEvent.clientY - s.startY))));
      onResize(nextW, nextH);
    };
    const onUp = () => {
      resizeStateRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <div
      className={`ef-preview-body${pulseActive ? ' is-pulsing' : ''}`}
      data-testid="ecoflow-live-preview-stage"
      data-active-artboard={resolvedArtboardId ?? ''}
      onPointerDown={(e) => {
        if (e.button !== 1) e.stopPropagation();
      }}
    >
      <div className="ef-preview-toolbar">
        <StudioSelect
          className="ef-preview-select"
          size="sm"
          ariaLabel="Live preview artboard"
          value={resolvedArtboardId ?? ''}
          placeholder="No artboard"
          disabled={artboards.length === 0}
          options={artboards.map((ab) => ({ value: ab.id, label: ab.name }))}
          onChange={(nextId) => {
            if (nextId !== '') onChangeArtboard(nextId as NodeId);
          }}
        />
        {onPresent !== undefined ? (
          <button
            type="button"
            className="ef-preview-source-tag"
            title="Launch Present mode from this authoritative output stage"
            onClick={onPresent}
          >
            Present
          </button>
        ) : (
          <span
            className="ef-preview-source-tag"
            title="Authoritative Present output stage — clicking Present runs this exact flow"
          >
            Present
          </span>
        )}
        <button
          type="button"
          className="ef-preview-reset-btn"
          title="Reset live preview state"
          onClick={onReset}
        >
          Reset
        </button>
      </div>

      <div
        className="ef-preview-canvas-wrap"
        style={{ width: viewportMetrics.innerW, height: viewportMetrics.innerH }}
      >
        {resolvedArtboardId === null ? (
          <div className="ef-preview-empty">Add an artboard in Design to preview here.</div>
        ) : (
          <canvas
            ref={canvasRef}
            tabIndex={0}
            className="ef-preview-canvas"
            data-testid="ecoflow-live-preview-canvas"
            style={{ width: viewportMetrics.innerW, height: viewportMetrics.innerH }}
            onPointerDown={(e) => {
              e.stopPropagation();
              e.currentTarget.focus();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' || e.metaKey || e.ctrlKey) return;
              e.stopPropagation();
              if (e.key === ' ' || e.key.startsWith('Arrow')) e.preventDefault();
              onStageKey(e.key);
            }}
            onClick={(e) => {
              e.stopPropagation();
              const { hitIds, boardId, outsideOverlay } = hitTestPreviewPoint(e);
              if (outsideOverlay && topOverlay?.closeOnOutsideClick) {
                onCloseTopOverlay();
                return;
              }
              if (boardId !== null) {
                onStageClick(hitIds, boardId);
              }
            }}
            onPointerMove={(e) => {
              const { hitIds, boardId } = hitTestPreviewPoint(e);
              const topHit = hitIds[0] ?? null;
              if (boardId !== null && topHit !== lastHoveredIdRef.current) {
                lastHoveredIdRef.current = topHit;
                onStageHover(hitIds, boardId);
              }
            }}
            onPointerLeave={() => {
              if (lastHoveredIdRef.current !== null && resolvedArtboardId !== null) {
                lastHoveredIdRef.current = null;
                onStageHover([], resolvedArtboardId);
              }
            }}
          />
        )}
        {textInputOverlays.map((spec) => {
          const left =
            (topOverlay !== null ? 12 : viewportMetrics.offsetX) + spec.bounds.x * viewportMetrics.scale;
          const top =
            (topOverlay !== null ? 12 : viewportMetrics.offsetY) + spec.bounds.y * viewportMetrics.scale;
          const width = Math.max(20, spec.bounds.width * viewportMetrics.scale);
          const height = Math.max(18, spec.bounds.height * viewportMetrics.scale);
          const currentValue = textInputValues?.[spec.flowNodeId] ?? '';
          const sharedStyle: React.CSSProperties = {
            position: 'absolute',
            left,
            top,
            width,
            height,
            fontFamily: spec.fontFamily,
            fontSize: `${Math.max(10, spec.fontSize * viewportMetrics.scale)}px`,
            fontWeight: spec.fontWeight,
            color: spec.textColor,
            textAlign: spec.textAlign,
            backgroundColor: spec.hasOpaqueFill ? 'transparent' : 'rgba(15, 23, 42, 0.04)',
            borderRadius: `${Math.max(0, spec.cornerRadius * viewportMetrics.scale)}px`,
            paddingLeft: `${Math.max(4, spec.paddingLeft * viewportMetrics.scale)}px`,
            paddingRight: `${Math.max(4, spec.paddingRight * viewportMetrics.scale)}px`,
            paddingTop: `${Math.max(2, spec.paddingTop * viewportMetrics.scale)}px`,
            paddingBottom: `${Math.max(2, spec.paddingBottom * viewportMetrics.scale)}px`,
          };
          return spec.multiline ? (
            <textarea
              key={spec.flowNodeId}
              className="ef-live-text-input is-multiline"
              data-testid="ef-live-text-input"
              data-ef-flow-node={spec.flowNodeId}
              aria-label={spec.placeholder}
              placeholder={spec.placeholder}
              value={currentValue}
              style={sharedStyle}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onFocus={() => onTextInputEvent?.(spec.flowNodeId, 'focus')}
              onBlur={() => onTextInputEvent?.(spec.flowNodeId, 'blur')}
              onChange={(e) => onTextInputEvent?.(spec.flowNodeId, 'change', e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
            />
          ) : (
            <input
              key={spec.flowNodeId}
              type={spec.inputType}
              className="ef-live-text-input"
              data-testid="ef-live-text-input"
              data-ef-flow-node={spec.flowNodeId}
              aria-label={spec.placeholder}
              placeholder={spec.placeholder}
              value={currentValue}
              style={sharedStyle}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onFocus={() => onTextInputEvent?.(spec.flowNodeId, 'focus')}
              onBlur={() => onTextInputEvent?.(spec.flowNodeId, 'blur')}
              onChange={(e) => onTextInputEvent?.(spec.flowNodeId, 'change', e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (spec.submitOnEnter && e.key === 'Enter') {
                  e.preventDefault();
                  onTextInputEvent?.(spec.flowNodeId, 'submit', currentValue);
                }
              }}
            />
          );
        })}
      </div>

      <button
        type="button"
        className="ef-preview-resize-handle"
        aria-label="Resize live preview node"
        title="Drag to resize preview"
        onPointerDown={handleResizePointerDown}
      />
    </div>
  );
});

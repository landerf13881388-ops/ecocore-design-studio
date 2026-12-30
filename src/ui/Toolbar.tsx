import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDownIcon,
  EllipseIcon,
  FrameIcon,
  LineIcon,
  PanIcon,
  PenIcon,
  RectangleIcon,
  ScaleIcon,
  SelectIcon,
  ShapeIcon,
  TextIcon,
} from './icons';
import type { Tool } from './tool';
import { SHAPE_DEFS, shapeGlyphPath } from '../engine';
import type { ShapeKind } from '../engine';
import { FRAME_PRESET_GROUPS, type FramePreset } from './frame-presets';
import {
  getToolbarOrientationForDock,
  readToolbarDock,
  resolveNearestToolbarDock,
  writeToolbarDock,
  type ToolbarDock,
} from './toolbar-dock';
import { useEditorI18n } from './i18n-editor';

interface ToolbarProps {
  readonly tool: Tool;
  readonly onToolChange: (tool: Tool) => void;
  /** v36.7: which parametric shape the Shapes tool stamps (flyout state). */
  readonly shapeKind: ShapeKind;
  readonly onShapeKindChange: (kind: ShapeKind) => void;
  /** v65.0: inserts a ready-sized device/artboard frame beside existing artboards. */
  readonly onInsertFramePreset?: (preset: FramePreset) => void;
  /** Optional fallback orientation when dock is uncontrolled and unset. */
  readonly orientation?: 'horizontal' | 'vertical';
  /** Optional controlled dock position ('top' | 'bottom' | 'left' | 'right'). */
  readonly dock?: ToolbarDock;
  readonly onDockChange?: (dock: ToolbarDock) => void;
  /** Disable drag-docking (rare embedded usage). */
  readonly draggable?: boolean;
}

/** Compact rounded-square toolbar glyph displayed inside the floating drag badge. */
function ToolbarDockGlyph() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="3" y="6" width="18" height="12" rx="4" stroke="currentColor" strokeWidth="1.75" />
      <circle cx="8" cy="12" r="1.5" fill="currentColor" />
      <circle cx="12" cy="12" r="1.5" fill="currentColor" opacity="0.72" />
      <circle cx="16" cy="12" r="1.5" fill="currentColor" opacity="0.48" />
    </svg>
  );
}

const DRAG_THRESHOLD_PX = 4;

const TOOLS: readonly {
  readonly id: Tool;
  readonly title: string;
  readonly label: string;
  readonly Icon: (props: { size?: number }) => React.JSX.Element;
}[] = [
  { id: 'select', title: 'Select / move (V)', label: 'Select tool', Icon: SelectIcon },
  { id: 'scale', title: 'Scale proportionally (K)', label: 'Scale tool', Icon: ScaleIcon },
  { id: 'pan', title: 'Pan (H)', label: 'Pan tool', Icon: PanIcon },
];

const MID_TOOLS: readonly {
  readonly id: Tool;
  readonly title: string;
  readonly label: string;
  readonly Icon: (props: { size?: number }) => React.JSX.Element;
}[] = [
  { id: 'line', title: 'Line (L)', label: 'Line tool', Icon: LineIcon },
  { id: 'pen', title: 'Pen (P)', label: 'Pen tool', Icon: PenIcon },
];

const TEXT_TOOL = {
  id: 'text' as const,
  title: 'Text (T)',
  label: 'Text tool',
  Icon: TextIcon,
};

/** Hover grace periods (ms): open slightly lazily, close forgivingly. */
const OPEN_DELAY_MS = 115;
const CLOSE_DELAY_MS = 165;

/** Where the sliding accent pill currently sits, in container coordinates. */
interface ThumbSpot {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Proportional mini-artboard silhouette inside Frame preset rows. */
function FramePresetThumb({ width, height }: { readonly width: number; readonly height: number }) {
  const maxBox = 14;
  const ratio = width / Math.max(1, height);
  const w = ratio >= 1 ? maxBox : Math.max(6, Math.round(maxBox * ratio));
  const h = ratio >= 1 ? Math.max(6, Math.round(maxBox / ratio)) : maxBox;
  return (
    <span className="frame-preset-thumb-box" aria-hidden="true">
      <span className="frame-preset-thumb" style={{ width: w, height: h }} />
    </span>
  );
}

/** Flyout icon for any kind — the exact silhouette the tool stamps. */
function ShapeKindGlyph({ kind, size = 16 }: { kind: ShapeKind; size?: number }) {
  if (kind === 'rectangle') return <RectangleIcon size={size} />;
  if (kind === 'ellipse') return <EllipseIcon size={size} />;
  if (kind === 'rounded-rectangle') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinejoin="round" aria-hidden="true">
        <rect x="3.5" y="5.5" width="17" height="13" rx="4" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <path
        d={shapeGlyphPath(kind, size)}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * The canvas tool rail. v25 adds an Apple-style switch animation: the
 * active-tool highlight is a separate pill (.tool-indicator in styles.css)
 * that glides from the old slot to the new one — transform + width share the
 * same curve, so the thumb stretches mid-flight like the iOS/visionOS
 * segmented control. The pill mounts directly at the active slot (no entrance
 * slide) and only animates on CHANGES.
 *
 * v36.7 adds the Shapes flyout between Pan and Line.
 * v65.0 upgrades the Frame slot into an animated device-preset flyout so
 * hovering or clicking Frame proposes ready-made Desktop/Mobile/Tablet/Social
 * artboards that spawn cleanly beside existing artboards on click.
 */
export function Toolbar({
  tool,
  onToolChange,
  shapeKind,
  onShapeKindChange,
  onInsertFramePreset,
  orientation: fallbackOrientation,
  dock: controlledDock,
  onDockChange,
  draggable = true,
}: ToolbarProps) {
  const { e } = useEditorI18n();
  const localizedToolText = (id: Tool): { title: string; label: string } | null => {
    switch (id) {
      case 'select':
        return { title: e.toolSelectTitle, label: e.toolSelectLabel };
      case 'scale':
        return { title: e.toolScaleTitle, label: e.toolScaleLabel };
      case 'pan':
        return { title: e.toolPanTitle, label: e.toolPanLabel };
      case 'line':
        return { title: e.toolLineTitle, label: e.toolLineLabel };
      case 'pen':
        return { title: e.toolPenTitle, label: e.toolPenLabel };
      case 'text':
        return { title: e.toolTextTitle, label: e.toolTextLabel };
      default:
        return null;
    }
  };
  const [internalDock, setInternalDock] = useState<ToolbarDock>(() => {
    const stored = readToolbarDock();
    if (controlledDock !== undefined) return controlledDock;
    if (stored === 'top' && fallbackOrientation === 'vertical') return 'left';
    return stored;
  });
  const dock = controlledDock ?? internalDock;
  const orientation = getToolbarOrientationForDock(dock);

  const [dragCandidate, setDragCandidate] = useState<ToolbarDock | null>(null);
  const [isExpanding, setIsExpanding] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const badgeRef = useRef<HTMLDivElement | null>(null);
  const badgePosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragRafRef = useRef<number | null>(null);
  const buttonRefs = useRef<Map<Tool, HTMLButtonElement>>(new Map());
  const shapesRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const shapesFlyoutRef = useRef<HTMLDivElement | null>(null);
  const frameFlyoutRef = useRef<HTMLDivElement | null>(null);
  const dragSessionRef = useRef<{
    readonly pointerId: number;
    readonly startX: number;
    readonly startY: number;
    readonly originDock: ToolbarDock;
    readonly stageRect: { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
    active: boolean;
    candidateDock: ToolbarDock;
  } | null>(null);
  const expandTimerRef = useRef<number | null>(null);

  const [thumb, setThumb] = useState<ThumbSpot | null>(null);
  const [shapesOpen, setShapesOpen] = useState(false);
  const [frameOpen, setFrameOpen] = useState(false);
  const [shapesPos, setShapesPos] = useState<{ left: number; top: number }>({ left: 12, top: 64 });
  const [framePos, setFramePos] = useState<{ left: number; top: number; listMaxHeight: number }>({
    left: 12,
    top: 64,
    listMaxHeight: 380,
  });
  const openTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);
  const frameOpenTimer = useRef<number | null>(null);
  const frameCloseTimer = useRef<number | null>(null);

  const commitDock = useCallback(
    (nextDock: ToolbarDock): void => {
      if (controlledDock === undefined) {
        setInternalDock(nextDock);
      }
      writeToolbarDock(nextDock);
      onDockChange?.(nextDock);
    },
    [controlledDock, onDockChange],
  );

  const measure = useCallback((): ThumbSpot | null => {
    const button = buttonRefs.current.get(tool);
    const container = containerRef.current;
    if (!button || !container) return null;
    const width = button.offsetWidth;
    const height = button.offsetHeight;
    if (width <= 0 || (orientation === 'vertical' && height <= 0)) return null; // no layout engine (jsdom) — hide the pill
    const resolvedH = height > 0 ? height : width;
    const buttonRect = button.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const scaleX = container.offsetWidth > 0 && containerRect.width > 0 ? containerRect.width / container.offsetWidth : 1;
    const scaleY = container.offsetHeight > 0 && containerRect.height > 0 ? containerRect.height / container.offsetHeight : 1;
    const x = (buttonRect.left - containerRect.left) / scaleX;
    const y = (buttonRect.top - containerRect.top) / scaleY;
    if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0)) {
      return { x: button.offsetLeft, y: button.offsetTop, w: width, h: resolvedH };
    }
    return {
      x,
      y,
      w: buttonRect.width > 0 ? buttonRect.width / scaleX : width,
      h: buttonRect.height > 0 ? buttonRect.height / scaleY : resolvedH,
    };
  }, [tool, orientation]);

  useLayoutEffect(() => {
    setThumb(measure());
  }, [measure, dock, isExpanding]);

  // Keep dock & dragging flags as O(1) attributes on .workspace instead of
  // expensive :has() CSS selectors evaluated across the entire canvas subtree.
  useLayoutEffect(() => {
    const ws = containerRef.current?.closest('.workspace') as HTMLElement | null;
    if (!ws) return;
    ws.dataset.toolbarDock = dock;
  }, [dock]);

  useLayoutEffect(() => {
    const ws = containerRef.current?.closest('.workspace') as HTMLElement | null;
    if (!ws) return;
    if (dragCandidate !== null) {
      ws.dataset.toolbarDragging = 'true';
    } else {
      delete ws.dataset.toolbarDragging;
    }
    return () => {
      delete ws.dataset.toolbarDragging;
    };
  }, [dragCandidate]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      setThumb(measure());
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [measure]);

  const computeShapesPosition = useCallback((): { left: number; top: number } => {
    const el = shapesRef.current;
    if (el === null) return { left: 12, top: 64 };
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return { left: 12, top: 64 };
    const menuW = 286;
    const menuH = 112;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    if (dock === 'left') {
      const left = Math.max(12, Math.min(vw - menuW - 12, Math.round(rect.right + 12)));
      const top = Math.max(12, Math.min(vh - menuH - 12, Math.round(rect.top - 20)));
      return { left, top };
    }
    if (dock === 'right') {
      const left = Math.max(12, Math.min(vw - menuW - 12, Math.round(rect.left - menuW - 12)));
      const top = Math.max(12, Math.min(vh - menuH - 12, Math.round(rect.top - 20)));
      return { left, top };
    }
    if (dock === 'bottom') {
      const left = Math.max(12, Math.min(vw - menuW - 12, Math.round(rect.left + rect.width / 2 - menuW / 2)));
      const top = Math.max(12, Math.min(vh - menuH - 12, Math.round(rect.top - menuH - 12)));
      return { left, top };
    }
    const left = Math.max(12, Math.min(vw - menuW - 12, Math.round(rect.left + rect.width / 2 - menuW / 2)));
    const top = Math.max(12, Math.min(vh - menuH - 12, Math.round(rect.bottom + 12)));
    return { left, top };
  }, [dock]);

  const computeFramePosition = useCallback((): { left: number; top: number; listMaxHeight: number } => {
    const el = frameRef.current;
    if (el === null) return { left: 12, top: 64, listMaxHeight: 380 };
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return { left: 12, top: 64, listMaxHeight: 380 };
    const menuW = 248;
    const headAndChromeH = 54;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    if (dock === 'left') {
      const left = Math.max(12, Math.min(vw - menuW - 12, Math.round(rect.right + 12)));
      const idealHeight = Math.min(420, Math.max(240, vh - 88));
      const top = Math.max(52, Math.min(vh - idealHeight - 14, Math.round(rect.top - 48)));
      const listMaxHeight = Math.max(160, Math.min(420, vh - top - headAndChromeH - 14));
      return { left, top, listMaxHeight };
    }
    if (dock === 'right') {
      const left = Math.max(12, Math.min(vw - menuW - 12, Math.round(rect.left - menuW - 12)));
      const idealHeight = Math.min(420, Math.max(240, vh - 88));
      const top = Math.max(52, Math.min(vh - idealHeight - 14, Math.round(rect.top - 48)));
      const listMaxHeight = Math.max(160, Math.min(420, vh - top - headAndChromeH - 14));
      return { left, top, listMaxHeight };
    }
    if (dock === 'bottom') {
      const left = Math.max(12, Math.min(vw - menuW - 12, Math.round(rect.left + rect.width / 2 - menuW / 2)));
      const listMaxHeight = Math.max(160, Math.min(420, rect.top - headAndChromeH - 68));
      const estimatedH = headAndChromeH + Math.min(listMaxHeight, 360);
      const top = Math.max(52, Math.round(rect.top - estimatedH - 12));
      return { left, top, listMaxHeight };
    }
    const left = Math.max(12, Math.min(vw - menuW - 12, Math.round(rect.left + rect.width / 2 - menuW / 2)));
    const top = Math.max(12, Math.round(rect.bottom + 12));
    const listMaxHeight = Math.max(160, Math.min(480, vh - top - headAndChromeH - 16));
    return { left, top, listMaxHeight };
  }, [dock]);

  useLayoutEffect(() => {
    if (!shapesOpen) return;
    setShapesPos(computeShapesPosition());
    const onResize = () => setShapesPos(computeShapesPosition());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [shapesOpen, computeShapesPosition]);

  useLayoutEffect(() => {
    if (!frameOpen) return;
    setFramePos(computeFramePosition());
    const onResize = () => setFramePos(computeFramePosition());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [frameOpen, computeFramePosition]);

  const cancelTimers = useCallback((): void => {
    if (openTimer.current !== null) window.clearTimeout(openTimer.current);
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    openTimer.current = null;
    closeTimer.current = null;
  }, []);

  const cancelFrameTimers = useCallback((): void => {
    if (frameOpenTimer.current !== null) window.clearTimeout(frameOpenTimer.current);
    if (frameCloseTimer.current !== null) window.clearTimeout(frameCloseTimer.current);
    frameOpenTimer.current = null;
    frameCloseTimer.current = null;
  }, []);

  // Timers die with the toolbar so a hover cannot resurrect a closed flyout.
  useEffect(() => {
    return () => {
      cancelTimers();
      cancelFrameTimers();
      if (expandTimerRef.current !== null) window.clearTimeout(expandTimerRef.current);
      if (dragRafRef.current !== null) window.cancelAnimationFrame(dragRafRef.current);
    };
  }, [cancelTimers, cancelFrameTimers]);

  const getStageHostRect = useCallback((): { left: number; top: number; width: number; height: number } => {
    const stageHost =
      containerRef.current?.closest('.stage-controls') ??
      containerRef.current?.closest('.stage') ??
      null;
    if (stageHost !== null) {
      const r = stageHost.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return r;
    }
    return { left: 0, top: 0, width: window.innerWidth || 1280, height: window.innerHeight || 800 };
  }, []);

  const triggerExpandAnimation = useCallback((): void => {
    if (expandTimerRef.current !== null) window.clearTimeout(expandTimerRef.current);
    setIsExpanding(true);
    expandTimerRef.current = window.setTimeout(() => {
      expandTimerRef.current = null;
      setIsExpanding(false);
    }, 280);
  }, []);

  useEffect(() => {
    if (dragCandidate === null) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (dragRafRef.current !== null) {
        window.cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      dragSessionRef.current = null;
      setDragCandidate(null);
      triggerExpandAnimation();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [dragCandidate, triggerExpandAnimation]);

  const scheduleBadgeTransform = useCallback((): void => {
    if (dragRafRef.current !== null) return;
    dragRafRef.current = window.requestAnimationFrame(() => {
      dragRafRef.current = null;
      const badgeEl = badgeRef.current;
      if (!badgeEl) return;
      const { x, y } = badgePosRef.current;
      badgeEl.style.transform = `translate3d(${Math.round(x - 24)}px, ${Math.round(y - 24)}px, 0)`;
    });
  }, []);

  const onHandlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>): void => {
      if (!draggable || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      cancelTimers();
      cancelFrameTimers();
      setShapesOpen(false);
      setFrameOpen(false);

      const handleEl = event.currentTarget;
      try {
        handleEl.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic events in tests may not expose active pointer capture.
      }

      const stageRect = getStageHostRect();
      const session = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        originDock: dock,
        stageRect,
        active: false,
        candidateDock: dock,
      };
      dragSessionRef.current = session;

      const onPointerMove = (moveEvent: PointerEvent): void => {
        if (dragSessionRef.current !== session || moveEvent.pointerId !== session.pointerId) return;
        const dx = moveEvent.clientX - session.startX;
        const dy = moveEvent.clientY - session.startY;
        if (!session.active && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;

        badgePosRef.current = {
          x: moveEvent.clientX - session.stageRect.left,
          y: moveEvent.clientY - session.stageRect.top,
        };
        const candidateDock = resolveNearestToolbarDock(
          moveEvent.clientX,
          moveEvent.clientY,
          session.stageRect,
        );

        if (!session.active) {
          session.active = true;
          session.candidateDock = candidateDock;
          setDragCandidate(candidateDock);
          scheduleBadgeTransform();
          return;
        }

        if (candidateDock !== session.candidateDock) {
          session.candidateDock = candidateDock;
          setDragCandidate(candidateDock);
        }
        scheduleBadgeTransform();
      };

      const finish = (commit: boolean, endEvent: PointerEvent): void => {
        if (dragSessionRef.current !== session || endEvent.pointerId !== session.pointerId) return;
        cleanup();
        if (dragRafRef.current !== null) {
          window.cancelAnimationFrame(dragRafRef.current);
          dragRafRef.current = null;
        }
        dragSessionRef.current = null;
        try {
          handleEl.releasePointerCapture(session.pointerId);
        } catch {
          // Ignore if already released.
        }
        if (!session.active) {
          setDragCandidate(null);
          return;
        }
        const targetDock = commit ? session.candidateDock : session.originDock;
        setDragCandidate(null);
        commitDock(targetDock);
        triggerExpandAnimation();
      };

      const onPointerUp = (upEvent: PointerEvent): void => finish(true, upEvent);
      const onPointerCancel = (cancelEvent: PointerEvent): void => finish(false, cancelEvent);

      const cleanup = (): void => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
    },
    [
      cancelFrameTimers,
      cancelTimers,
      commitDock,
      dock,
      draggable,
      getStageHostRect,
      scheduleBadgeTransform,
      triggerExpandAnimation,
    ],
  );

  const openShapes = useCallback((): void => {
    cancelTimers();
    cancelFrameTimers();
    setFrameOpen(false);
    openTimer.current = window.setTimeout(() => {
      openTimer.current = null;
      setShapesOpen(true);
    }, OPEN_DELAY_MS);
  }, [cancelFrameTimers, cancelTimers]);

  const closeShapes = useCallback((): void => {
    cancelTimers();
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      setShapesOpen(false);
    }, CLOSE_DELAY_MS);
  }, [cancelTimers]);

  const openFrameFlyout = useCallback((): void => {
    if (onInsertFramePreset === undefined) return;
    cancelFrameTimers();
    cancelTimers();
    setShapesOpen(false);
    frameOpenTimer.current = window.setTimeout(() => {
      frameOpenTimer.current = null;
      setFrameOpen(true);
    }, OPEN_DELAY_MS);
  }, [cancelFrameTimers, cancelTimers, onInsertFramePreset]);

  const closeFrameFlyout = useCallback((): void => {
    cancelFrameTimers();
    frameCloseTimer.current = window.setTimeout(() => {
      frameCloseTimer.current = null;
      setFrameOpen(false);
    }, CLOSE_DELAY_MS);
  }, [cancelFrameTimers]);

  // Outside clicks & Escape close whichever flyout is open (respecting portaled menus).
  useEffect(() => {
    if (!shapesOpen && !frameOpen) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target === null || !(target instanceof Node)) return;
      if (
        shapesOpen &&
        shapesRef.current !== null &&
        !shapesRef.current.contains(target) &&
        !(shapesFlyoutRef.current?.contains(target) ?? false)
      ) {
        setShapesOpen(false);
      }
      if (
        frameOpen &&
        frameRef.current !== null &&
        !frameRef.current.contains(target) &&
        !(frameFlyoutRef.current?.contains(target) ?? false)
      ) {
        setFrameOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      cancelTimers();
      cancelFrameTimers();
      setShapesOpen(false);
      setFrameOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [frameOpen, shapesOpen, cancelTimers, cancelFrameTimers]);

  // Prevent wheel events inside the Frame/Shapes flyouts from bubbling or chaining
  // into the canvas pan/zoom listener when hitting the header or list scroll bounds.
  useEffect(() => {
    if (!frameOpen && !shapesOpen) return;
    const cleanups: (() => void)[] = [];

    if (frameOpen && frameFlyoutRef.current !== null) {
      const flyoutEl = frameFlyoutRef.current;
      const onWheel = (event: WheelEvent): void => {
        event.stopPropagation();
        const listEl = flyoutEl.querySelector<HTMLElement>('.frame-flyout-list');
        if (listEl === null || !(event.target instanceof Node) || !listEl.contains(event.target)) {
          event.preventDefault();
          return;
        }
        const canScrollY = listEl.scrollHeight > listEl.clientHeight + 1;
        if (!canScrollY) {
          event.preventDefault();
          return;
        }
        const atTop = listEl.scrollTop <= 0 && event.deltaY < 0;
        const atBottom =
          listEl.scrollTop + listEl.clientHeight >= listEl.scrollHeight - 1 && event.deltaY > 0;
        if (atTop || atBottom) {
          event.preventDefault();
        }
      };
      flyoutEl.addEventListener('wheel', onWheel, { passive: false });
      cleanups.push(() => flyoutEl.removeEventListener('wheel', onWheel));
    }

    if (shapesOpen && shapesFlyoutRef.current !== null) {
      const shapesEl = shapesFlyoutRef.current;
      const onShapesWheel = (event: WheelEvent): void => {
        event.stopPropagation();
        event.preventDefault();
      };
      shapesEl.addEventListener('wheel', onShapesWheel, { passive: false });
      cleanups.push(() => shapesEl.removeEventListener('wheel', onShapesWheel));
    }

    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [frameOpen, shapesOpen]);

  const pickShape = (kind: ShapeKind): void => {
    cancelTimers();
    setShapesOpen(false);
    onShapeKindChange(kind);
    onToolChange('shape');
  };

  const pickFramePreset = (preset: FramePreset): void => {
    cancelFrameTimers();
    setFrameOpen(false);
    onInsertFramePreset?.(preset);
  };

  const plainTool = ({ id, title, label, Icon }: (typeof TOOLS)[number]) => {
    const loc = localizedToolText(id);
    const resolvedTitle = loc?.title ?? title;
    const resolvedLabel = loc?.label ?? label;
    return (
      <button
        key={id}
        ref={(el) => {
          if (el) buttonRefs.current.set(id, el);
          else buttonRefs.current.delete(id);
        }}
        type="button"
        className={tool === id ? 'canvas-tool is-active' : 'canvas-tool'}
        onClick={() => {
          cancelTimers();
          cancelFrameTimers();
          setShapesOpen(false);
          setFrameOpen(false);
          onToolChange(id);
        }}
        title={resolvedTitle}
        aria-label={resolvedLabel}
        aria-pressed={tool === id}
      >
        <Icon size={16} />
      </button>
    );
  };

  const shapesActive = tool === 'shape';
  const frameActive = tool === 'frame';
  const currentDef = SHAPE_DEFS.find((def) => def.kind === shapeKind);
  const shapesTitle = `${e.toolShapesShort} — ${currentDef?.title ?? 'Shape'}`;

  const isVertical = orientation === 'vertical';

  const shapesMenu = shapesOpen ? (
    <div
      ref={shapesFlyoutRef}
      className={`shapes-flyout is-portaled${isVertical ? ' is-vertical' : ''}`}
      role="menu"
      aria-label={e.toolShapesShort}
      data-testid="shapes-flyout"
      style={{ left: `${shapesPos.left}px`, top: `${shapesPos.top}px` }}
      onPointerEnter={cancelTimers}
      onPointerLeave={closeShapes}
    >
      {SHAPE_DEFS.map((def) => (
        <button
          key={def.kind}
          type="button"
          role="menuitemradio"
          aria-checked={def.kind === shapeKind}
          className={
            def.kind === shapeKind && shapesActive
              ? 'shape-kind is-active'
              : 'shape-kind'
          }
          data-testid={`shape-kind-${def.kind}`}
          title={def.title}
          aria-label={def.title}
          onClick={() => pickShape(def.kind)}
          onPointerEnter={cancelTimers}
        >
          <ShapeKindGlyph kind={def.kind} />
        </button>
      ))}
    </div>
  ) : null;

  const frameMenu = frameOpen && onInsertFramePreset !== undefined ? (
    <div
      ref={frameFlyoutRef}
      className={`frame-flyout is-portaled${isVertical ? ' is-vertical' : ''}`}
      role="menu"
      aria-label="Frame presets"
      data-testid="frame-flyout"
      style={{ left: `${framePos.left}px`, top: `${framePos.top}px` }}
      onPointerEnter={cancelFrameTimers}
      onPointerLeave={closeFrameFlyout}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="frame-flyout-head">
        <span className="frame-flyout-title">Frame presets</span>
        <span className="frame-flyout-sub">Adds to canvas</span>
      </div>
      <div className="frame-flyout-list" style={{ maxHeight: `${framePos.listMaxHeight}px` }}>
        {FRAME_PRESET_GROUPS.map((group) => (
          <div key={group.id} className="frame-flyout-group" role="group" aria-label={group.label}>
            <div className="frame-flyout-group-label">{group.label}</div>
            {group.presets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                role="menuitem"
                className="frame-preset-row"
                data-testid={`frame-preset-${preset.id}`}
                aria-label={`${preset.name} ${preset.width} by ${preset.height}`}
                onClick={() => pickFramePreset(preset)}
              >
                <FramePresetThumb width={preset.width} height={preset.height} />
                <span className="frame-preset-name">{preset.name}</span>
                <span className="frame-preset-dims">{`${preset.width} × ${preset.height}`}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  ) : null;

  const stagePortalHost =
    containerRef.current?.closest('.stage-controls') ??
    containerRef.current?.closest('.workspace') ??
    (typeof document !== 'undefined' ? document.body : null);

  const isDragging = dragCandidate !== null;
  const toolbarClassName = [
    'canvas-tools',
    `is-dock-${dock}`,
    isVertical ? 'is-vertical' : '',
    isDragging ? 'is-dragging-out' : '',
    isExpanding ? 'is-expanding' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <div
        ref={containerRef}
        className={toolbarClassName}
        role="toolbar"
        aria-orientation={orientation}
        aria-label={e.canvasTools}
        data-toolbar-dock={dock}
      >
        {thumb ? (
          <span
            className="tool-indicator"
            aria-hidden="true"
            data-testid="tool-indicator"
            style={
              isVertical
                ? { transform: `translateY(${thumb.y}px)`, width: thumb.w, height: thumb.h }
                : { transform: `translateX(${thumb.x}px)`, width: thumb.w }
            }
          />
        ) : null}
        {TOOLS.map(plainTool)}
      <span className="tool-divider" aria-hidden="true" />
      <div
        ref={shapesRef}
        className={shapesOpen ? 'tool-shapes is-open' : 'tool-shapes'}
        data-testid="tool-shapes"
        onPointerEnter={openShapes}
        onPointerLeave={closeShapes}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && shapesOpen) {
            event.stopPropagation();
            cancelTimers();
            setShapesOpen(false);
          }
        }}
      >
        <button
          ref={(el) => {
            if (el) buttonRefs.current.set('shape', el);
            else buttonRefs.current.delete('shape');
          }}
          type="button"
          className={shapesActive ? 'canvas-tool canvas-tool-shapes is-active' : 'canvas-tool canvas-tool-shapes'}
          data-testid="tool-shapes-trigger"
          onClick={() => {
            cancelTimers();
            cancelFrameTimers();
            setFrameOpen(false);
            setShapesOpen((open) => !open);
            if (!shapesActive) onToolChange('shape');
          }}
          title={shapesTitle}
          aria-label={
            shapesActive
              ? `${e.toolShapesLabel} (${currentDef?.title ?? 'shape'})`
              : `${e.toolShapesLabel} (${currentDef?.title ?? 'shape'})`
          }
          aria-pressed={shapesActive}
          aria-haspopup="menu"
          aria-expanded={shapesOpen}
        >
          {shapesActive ? <ShapeKindGlyph kind={shapeKind} /> : <ShapeIcon size={16} />}
          <ChevronDownIcon />
        </button>
        {shapesMenu !== null
          ? (() => {
              const host =
                containerRef.current?.closest('.app') ??
                containerRef.current?.closest('.workspace') ??
                (typeof document !== 'undefined' ? document.body : null);
              return host !== null ? createPortal(shapesMenu, host) : shapesMenu;
            })()
          : null}
      </div>
      {MID_TOOLS.map(plainTool)}
      <span className="tool-divider" aria-hidden="true" />
      <div
        ref={frameRef}
        className={frameOpen ? 'tool-frame is-open' : 'tool-frame'}
        data-testid="tool-frame"
        onPointerEnter={openFrameFlyout}
        onPointerLeave={closeFrameFlyout}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && frameOpen) {
            event.stopPropagation();
            cancelFrameTimers();
            setFrameOpen(false);
          }
        }}
      >
        <button
          ref={(el) => {
            if (el) buttonRefs.current.set('frame', el);
            else buttonRefs.current.delete('frame');
          }}
          type="button"
          className={
            onInsertFramePreset !== undefined
              ? frameActive
                ? 'canvas-tool canvas-tool-frame is-active'
                : 'canvas-tool canvas-tool-frame'
              : frameActive
                ? 'canvas-tool is-active'
                : 'canvas-tool'
          }
          data-testid="tool-frame-trigger"
          onClick={() => {
            cancelTimers();
            cancelFrameTimers();
            setShapesOpen(false);
            if (frameActive && onInsertFramePreset !== undefined) {
              setFrameOpen((open) => !open);
            } else {
              onToolChange('frame');
            }
          }}
          title={e.toolFrameTitle}
          aria-label={e.toolFrameLabel}
          aria-pressed={frameActive}
          aria-haspopup={onInsertFramePreset !== undefined ? 'menu' : undefined}
          aria-expanded={onInsertFramePreset !== undefined ? frameOpen : undefined}
        >
          <FrameIcon size={16} />
          {onInsertFramePreset !== undefined ? <ChevronDownIcon /> : null}
        </button>
        {frameMenu !== null
          ? (() => {
              const host =
                containerRef.current?.closest('.app') ??
                containerRef.current?.closest('.workspace') ??
                (typeof document !== 'undefined' ? document.body : null);
              return host !== null ? createPortal(frameMenu, host) : frameMenu;
            })()
          : null}
      </div>
      {plainTool(TEXT_TOOL)}
      {draggable ? (
        <button
          type="button"
          className="toolbar-drag-handle"
          data-testid="toolbar-drag-handle"
          aria-label={e.toolDragAria}
          title={e.toolDragTitle}
          onPointerDown={onHandlePointerDown}
        >
          <span className="toolbar-drag-glow" aria-hidden="true" />
        </button>
      ) : null}
    </div>
    {isDragging && stagePortalHost !== null
      ? createPortal(
          <>
            <div className="toolbar-drop-zones" data-testid="toolbar-drop-zones" aria-hidden="true">
              {(['top', 'bottom', 'left', 'right'] as const).map((edge) => (
                <div
                  key={edge}
                  className={`toolbar-drop-zone is-${edge}${dragCandidate === edge ? ' is-target' : ''}`}
                  data-drop-edge={edge}
                />
              ))}
            </div>
            <div
              ref={badgeRef}
              className="toolbar-drag-badge"
              data-testid="toolbar-drag-badge"
              aria-hidden="true"
              style={{
                transform: `translate3d(${Math.round(badgePosRef.current.x - 24)}px, ${Math.round(badgePosRef.current.y - 24)}px, 0)`,
              }}
            >
              <ToolbarDockGlyph />
            </div>
          </>,
          stagePortalHost,
        )
      : null}
    </>
  );
}

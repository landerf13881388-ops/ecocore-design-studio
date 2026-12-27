import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  componentForRoot,
  computeAncestorsToExpand,
  computeAncestorSelectedSet,
  flattenLayerTree,
  placeRows,
  resolveCrossParentDropTarget,
  topLevelIds,
  type FlatLayerRow,
  type LayerDropPosition,
} from '../engine';
import type { DocumentStore, NodeId, SceneNode } from '../engine';
import {
  buildContextMenuEntries,
  CanvasContextMenu,
} from './ContextMenu';
import type { CanvasContextCommand, ContextMenuEntry } from './ContextMenu';
import { installShiftWheelVerticalScroll } from './shift-wheel';
import { selectionHasAssetImages } from './asset-selection';
import { useWorkspaceI18n } from './i18n-workspace';
import { useImageEditorI18n } from './i18n-image-editor';
import {
  ChevronIcon,
  EyeIcon,
  EyeOffIcon,
  FrameIcon,
  GroupIcon,
  LineIcon,
  LockIcon,
  PenIcon,
  ShapeIcon,
  TextIcon,
  UnlockIcon,
} from './icons';

interface LayersPanelProps {
  readonly store: DocumentStore;
  readonly selection: readonly NodeId[];
  readonly onSelect: (id: NodeId, additive: boolean) => void;
  /**
   * Shift+click range select (the layers-panel standard): receives every row
   * between the last clicked anchor and the clicked row, in visual order.
   * When omitted, Shift keeps the legacy additive-toggle behaviour.
   */
  readonly onSelectRange?: (ids: readonly NodeId[]) => void;
  /** Clipboard state for the shared menu's Paste entry. */
  readonly canPaste?: boolean;
  /** Every menu command except Duplicate/Rename forwards to the shell. */
  readonly onContextCommand?: (command: CanvasContextCommand) => void;
  /** Duplicate copies the exact row under its own parent (no root climb). */
  readonly onDuplicateRow?: (id: NodeId) => void;
}

interface DragDrop {
  readonly source: readonly NodeId[];
  readonly targetId: NodeId | null;
  readonly position: LayerDropPosition | null;
}

interface PanelDropTarget {
  readonly targetId: NodeId;
  readonly position: LayerDropPosition;
}

interface PointerDragSession {
  readonly id: NodeId;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly source: readonly NodeId[];
}

interface PointerDragVisual {
  readonly x: number;
  readonly y: number;
  readonly label: string;
}

interface CachedRowRect {
  readonly id: NodeId;
  readonly top: number;
  readonly bottom: number;
  readonly height: number;
}

const ROW_H = 28;
const HEAD_H = 24;
const GAP_H = 10;
const PAD_H = 10;
const OVERSCAN = 10;
const POINTER_DRAG_THRESHOLD = 4;
const AUTO_SCROLL_EDGE_PX = 28;
const AUTO_SCROLL_MAX_STEP = 12;
const AUTO_EXPAND_DELAY_MS = 450;

function nodeIcon(type: SceneNode['type']) {
  switch (type) {
    case 'frame':
      return <FrameIcon />;
    case 'group':
      return <GroupIcon />;
    case 'text':
      return <TextIcon />;
    case 'line':
      return <LineIcon />;
    case 'path':
      return <PenIcon />;
    default:
      return <ShapeIcon />;
  }
}

interface LayerRowProps {
  readonly id: NodeId;
  readonly name: string;
  readonly nodeType: SceneNode['type'];
  readonly depth: number;
  readonly hasChildren: boolean;
  readonly isCollapsed: boolean;
  readonly isSelected: boolean;
  readonly isAncestorSelected: boolean;
  readonly isHidden: boolean;
  readonly isInheritedHidden: boolean;
  readonly isLocked: boolean;
  readonly isInheritedLocked: boolean;
  readonly isArtboard: boolean;
  readonly isAutoLayout: boolean;
  readonly componentKind: 'main' | 'instance' | null;
  readonly isRenaming: boolean;
  readonly isDragging: boolean;
  readonly dropPosition: LayerDropPosition | null;
  readonly isSearchBreadcrumb: boolean;
  readonly onRowClick: (id: NodeId, event: React.MouseEvent<HTMLDivElement>) => void;
  readonly onToggleCollapse: (id: NodeId) => void;
  readonly onToggleVisible: (id: NodeId, currentlyVisible: boolean) => void;
  readonly onToggleLocked: (id: NodeId, currentlyLocked: boolean) => void;
  readonly onCommitRename: (id: NodeId, nextName: string) => void;
  readonly onRenameRequestRow: (id: NodeId) => void;
  readonly onRenameDismissRow: () => void;
  readonly onContextMenuRow: (id: NodeId, event: React.MouseEvent<HTMLDivElement>) => void;
  readonly onStepRow: (id: NodeId, up: boolean) => void;
  readonly onDragStartRow: (id: NodeId, event: React.DragEvent) => void;
  readonly onDragOverRow: (id: NodeId, event: React.DragEvent) => void;
  readonly onDropRow: () => void;
  readonly onDragEndPanel: (event: React.DragEvent) => void;
  readonly onPointerDownRow: (id: NodeId, event: React.PointerEvent<HTMLDivElement>) => void;
  readonly onPointerMoveRow: (id: NodeId, event: React.PointerEvent<HTMLDivElement>) => void;
  readonly onPointerUpRow: (id: NodeId, event: React.PointerEvent<HTMLDivElement>) => void;
  readonly onPointerCancelRow: (id: NodeId, event: React.PointerEvent<HTMLDivElement>) => void;
}

/**
 * Pure primitive-prop memoized layer row (v61.0):
 * Holds ZERO store subscriptions. Re-renders ONLY when one of its own visual
 * facets, selection flag, or active drop-indicator changes — turning click
 * selection into O(2) row updates instead of O(visible rows) and 60Hz canvas
 * drags into O(0) row updates.
 */
const LayerRow = memo(function LayerRow({
  id,
  name,
  nodeType,
  depth,
  hasChildren,
  isCollapsed,
  isSelected,
  isAncestorSelected,
  isHidden,
  isInheritedHidden,
  isLocked,
  isInheritedLocked,
  isArtboard,
  isAutoLayout,
  componentKind,
  isRenaming,
  isDragging,
  dropPosition,
  isSearchBreadcrumb,
  onRowClick,
  onToggleCollapse,
  onToggleVisible,
  onToggleLocked,
  onCommitRename,
  onRenameRequestRow,
  onRenameDismissRow,
  onContextMenuRow,
  onStepRow,
  onDragStartRow,
  onDragOverRow,
  onDropRow,
  onDragEndPanel,
  onPointerDownRow,
  onPointerMoveRow,
  onPointerUpRow,
  onPointerCancelRow,
}: LayerRowProps) {
  const [draftName, setDraftName] = useState(name);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const skipBlurCommitRef = useRef(false);

  useEffect(() => {
    if (!isRenaming) return;
    setDraftName(name);
    skipBlurCommitRef.current = false;
    const input = inputRef.current;
    if (input !== null) {
      input.focus();
      input.select();
    }
  }, [isRenaming, name]);

  const commitRename = (): void => {
    if (!isRenaming) return;
    const trimmed = draftName.trim();
    if (trimmed.length > 0 && trimmed !== name) {
      onCommitRename(id, trimmed);
    }
    onRenameDismissRow();
  };

  const cancelRename = (): void => {
    skipBlurCommitRef.current = true;
    setDraftName(name);
    onRenameDismissRow();
  };

  const effectivelyLocked = isLocked || isInheritedLocked;
  const effectivelyHidden = isHidden || isInheritedHidden;

  const classes = ['layer-row'];
  if (isSelected) classes.push('is-selected');
  else if (isAncestorSelected) classes.push('is-ancestor-selected');
  if (effectivelyHidden) classes.push('is-hidden');
  if (isLocked) classes.push('is-locked');
  if (!isLocked && isInheritedLocked) classes.push('is-inherited-locked');
  if (nodeType === 'group') classes.push('is-group');
  if (isArtboard) classes.push('is-artboard');
  if (isAutoLayout) classes.push('is-autolayout');
  if (isSearchBreadcrumb) classes.push('is-search-breadcrumb');
  if (isDragging) classes.push('is-dragging');
  if (dropPosition === 'above') classes.push('drop-above');
  if (dropPosition === 'below') classes.push('drop-below');
  if (dropPosition === 'into') classes.push('drop-into');

  return (
    <div
      className={classes.join(' ')}
      data-layer-id={id}
      data-node-id={id}
      style={{ paddingLeft: 10 + depth * 14 }}
      draggable={false}
      onDragStart={(event) => onDragStartRow(id, event)}
      onDragEnter={(event) => onDragOverRow(id, event)}
      onDragOver={(event) => onDragOverRow(id, event)}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onDropRow();
      }}
      onDragEnd={onDragEndPanel}
      onPointerDown={(event) => onPointerDownRow(id, event)}
      onPointerMove={(event) => onPointerMoveRow(id, event)}
      onPointerUp={(event) => onPointerUpRow(id, event)}
      onPointerCancel={(event) => onPointerCancelRow(id, event)}
      onDoubleClick={(event) => {
        if (isRenaming) return;
        const target = event.target instanceof HTMLElement ? event.target : null;
        if (target?.closest('.layer-name') !== null) {
          event.stopPropagation();
          onRenameRequestRow(id);
          return;
        }
        // Pointer capture during pointerdown can retarget dblclick onto the
        // row itself instead of the .layer-name span; recover via elementFromPoint.
        const under =
          typeof document.elementFromPoint === 'function'
            ? document.elementFromPoint(event.clientX, event.clientY)
            : null;
        if (under instanceof HTMLElement && under.closest('.layer-name') !== null) {
          event.stopPropagation();
          onRenameRequestRow(id);
        }
      }}
      onClick={(event) => onRowClick(id, event)}
      onContextMenu={(event) => onContextMenuRow(id, event)}
      onKeyDown={(event) => {
        if (isRenaming) return;
        if (event.altKey && event.key === 'ArrowUp') {
          event.preventDefault();
          onStepRow(id, true);
        } else if (event.altKey && event.key === 'ArrowDown') {
          event.preventDefault();
          onStepRow(id, false);
        }
      }}
    >
      {hasChildren ? (
        <button
          type="button"
          className={`layer-disclosure${isCollapsed ? '' : ' is-open'}`}
          draggable={false}
          aria-label={`${isCollapsed ? 'Expand' : 'Collapse'} ${name}`}
          aria-expanded={!isCollapsed}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            onToggleCollapse(id);
          }}
        >
          <ChevronIcon />
        </button>
      ) : (
        <span className="layer-disclosure-spacer" aria-hidden="true" />
      )}
      <span className="layer-icon" aria-hidden="true">
        {nodeIcon(nodeType)}
      </span>
      {isRenaming ? (
        <input
          ref={inputRef}
          className="layer-name-input"
          aria-label="Rename layer"
          value={draftName}
          draggable={false}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => setDraftName(event.target.value)}
          onBlur={() => {
            if (!skipBlurCommitRef.current) commitRename();
            skipBlurCommitRef.current = false;
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Enter') {
              event.preventDefault();
              skipBlurCommitRef.current = true;
              commitRename();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              cancelRename();
            }
          }}
        />
      ) : (
        <span
          className="layer-name"
          title={name}
          onDoubleClick={(event) => {
            event.stopPropagation();
            onRenameRequestRow(id);
          }}
        >
          {name}
        </span>
      )}
      {componentKind !== null ? (
        <span
          className="layer-component-badge"
          aria-label={componentKind === 'main' ? `Main component: ${name}` : `Component instance: ${name}`}
          title={componentKind === 'main' ? `Main component: ${name}` : `Component instance: ${name}`}
        >
          {componentKind === 'main' ? '❖' : '◇'}
        </span>
      ) : null}
      <button
        type="button"
        className="layer-action layer-lock"
        draggable={false}
        aria-label={isLocked ? 'Unlock layer' : 'Lock layer'}
        aria-pressed={isLocked}
        title={
          isLocked
            ? 'Unlock layer'
            : isInheritedLocked
              ? 'Locked by parent container'
              : 'Lock layer'
        }
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          if (effectivelyLocked && !isLocked) return;
          onToggleLocked(id, isLocked);
        }}
      >
        {effectivelyLocked ? <LockIcon /> : <UnlockIcon />}
      </button>
      <button
        type="button"
        className="layer-action layer-eye"
        draggable={false}
        aria-label={isHidden ? 'Show layer' : 'Hide layer'}
        aria-pressed={isHidden}
        title={isHidden ? 'Show layer' : 'Hide layer'}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          onToggleVisible(id, !isHidden);
        }}
      >
        {isHidden ? <EyeOffIcon /> : <EyeIcon />}
      </button>
    </div>
  );
});

function LayersPanelBase({
  store,
  selection,
  onSelect,
  onSelectRange,
  canPaste = false,
  onContextCommand,
  onDuplicateRow,
}: LayersPanelProps) {
  const { w, dir, isRtl } = useWorkspaceI18n();
  const { ie: imageEditorCopy } = useImageEditorI18n();
  // v61.0: ONE single O(1) subscription on true structural version — catches
  // EVERY inner reorder, reparent, lock, hide, rename, group, ungroup, undo,
  // redo immediately, while doing ZERO work during 60Hz canvas geometry drags!
  const structureVersion = useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.structureVersion,
  );
  const doc = store.document;
  const nodes = doc.nodes;

  const [drag, setDrag] = useState<DragDrop | null>(null);
  const [pointerVisual, setPointerVisual] = useState<PointerDragVisual | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<NodeId>>(() => new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [renamingId, setRenamingId] = useState<NodeId | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(0);

  const panelBodyRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const contextTargetRef = useRef<NodeId | null>(null);
  const dragRef = useRef<DragDrop | null>(null);
  const dragCommittedRef = useRef(false);
  const lastDragPointRef = useRef<{ x: number; y: number } | null>(null);
  const pointerSessionRef = useRef<PointerDragSession | null>(null);
  const pointerDraggingRef = useRef(false);
  const suppressNextClickRef = useRef(false);
  const cachedRowRectsRef = useRef<CachedRowRect[] | null>(null);
  const autoScrollRafRef = useRef<number | null>(null);
  const autoScrollPointerRef = useRef<{ x: number; y: number } | null>(null);
  const autoExpandTimerRef = useRef<number | null>(null);
  const autoExpandTargetRef = useRef<NodeId | null>(null);
  const pointerWindowCleanupRef = useRef<(() => void) | null>(null);
  const lastHandledPointerEventRef = useRef<Event | null>(null);

  // Range anchor for Shift+click multi-select; synced with external selections too!
  const rangeAnchorRef = useRef<NodeId | null>(null);
  const internalSelectRef = useRef(false);
  // Tracks an external selection waiting to scroll into view after collapsed ancestors expand.
  const pendingRevealIdRef = useRef<NodeId | null>(null);

  // Memoized O(N) tree projection: NEVER re-runs on scroll or selection clicks!
  const tree = useMemo(
    () => flattenLayerTree(store.nodes, store.rootId, collapsed, searchQuery),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store, structureVersion, collapsed, searchQuery],
  );

  // Selection lookup sets (O(S), never passed as raw arrays to memoized rows).
  const selectionSet = useMemo(() => new Set<NodeId>(selection), [selection]);
  const ancestorSelectedSet = useMemo(
    () => computeAncestorSelectedSet(store.nodes, selection),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store, structureVersion, selection],
  );
  const draggingSet = useMemo(
    () => (drag !== null ? new Set<NodeId>(drag.source) : null),
    [drag],
  );

  // Keep fresh refs for stable callbacks so memo(LayerRow) never breaks.
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onSelectRangeRef = useRef(onSelectRange);
  onSelectRangeRef.current = onSelectRange;
  const onContextCommandRef = useRef(onContextCommand);
  onContextCommandRef.current = onContextCommand;
  const onDuplicateRowRef = useRef(onDuplicateRow);
  onDuplicateRowRef.current = onDuplicateRow;
  const treeRef = useRef(tree);
  treeRef.current = tree;
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;

  // Measure viewport & wire horizontal Shift+wheel scrolling.
  useLayoutEffect(() => {
    const el = panelBodyRef.current;
    if (el === null) return;
    const measure = (): void => setViewportH(el.clientHeight);
    measure();
    const cleanWheel = installShiftWheelVerticalScroll(el);
    if (typeof ResizeObserver === 'undefined') return cleanWheel;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      cleanWheel();
      observer.disconnect();
    };
  }, []);

  // Auto-expand collapsed ancestors + queue scroll-into-view + sync Shift-range anchor
  // whenever selection changes from outside the panel (e.g., canvas click).
  useEffect(() => {
    if (selection.length === 0) {
      if (!internalSelectRef.current) rangeAnchorRef.current = null;
      internalSelectRef.current = false;
      pendingRevealIdRef.current = null;
      return;
    }
    const wasInternal = internalSelectRef.current;
    internalSelectRef.current = false;

    if (!wasInternal) {
      // Sync Shift-range anchor with canvas selection.
      rangeAnchorRef.current = selection[selection.length - 1] ?? null;

      // Auto-expand any collapsed Groups/Frames containing selected nodes.
      const toExpand = computeAncestorsToExpand(
        store.nodes,
        store.rootId,
        collapsedRef.current,
        selection,
      );
      if (toExpand.length > 0) {
        setCollapsed((prev) => {
          const next = new Set(prev);
          for (const id of toExpand) next.delete(id);
          return next;
        });
      }

      // Queue reveal so scrolling runs AFTER `tree` recomputes with expanded ancestors.
      pendingRevealIdRef.current = selection[0] ?? null;
    }
  }, [selection, store]);

  useEffect(() => {
    const primaryId = pendingRevealIdRef.current;
    if (primaryId === null) return;
    const el = panelBodyRef.current;
    if (el === null || el.clientHeight <= 0) {
      pendingRevealIdRef.current = null;
      return;
    }
    const artIdx = tree.artboardRows.findIndex((r) => r.id === primaryId);
    let rowY: number | null = null;
    if (artIdx !== -1) {
      rowY = PAD_H + HEAD_H + artIdx * ROW_H;
    } else {
      const pasteIdx = tree.pasteboardRows.findIndex((r) => r.id === primaryId);
      if (pasteIdx !== -1) {
        rowY =
          PAD_H +
          HEAD_H +
          tree.artboardRows.length * ROW_H +
          GAP_H +
          HEAD_H +
          pasteIdx * ROW_H;
      }
    }
    if (rowY !== null) {
      pendingRevealIdRef.current = null;
      const viewTop = el.scrollTop;
      const viewBottom = viewTop + el.clientHeight;
      if (rowY < viewTop || rowY + ROW_H > viewBottom) {
        el.scrollTop = Math.max(0, rowY - el.clientHeight / 2 + ROW_H / 2);
      }
    }
  }, [tree, selection]);

  // Clear timers/rAF on unmount.
  useEffect(() => {
    return () => {
      if (autoScrollRafRef.current !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(autoScrollRafRef.current);
        autoScrollRafRef.current = null;
      }
      if (autoExpandTimerRef.current !== null) {
        window.clearTimeout(autoExpandTimerRef.current);
        autoExpandTimerRef.current = null;
      }
      if (pointerWindowCleanupRef.current !== null) {
        pointerWindowCleanupRef.current();
        pointerWindowCleanupRef.current = null;
      }
    };
  }, []);

  const cancelAutoExpand = (): void => {
    if (autoExpandTimerRef.current !== null) {
      window.clearTimeout(autoExpandTimerRef.current);
      autoExpandTimerRef.current = null;
    }
    autoExpandTargetRef.current = null;
  };

  const scheduleAutoExpand = (targetId: NodeId | null, position: LayerDropPosition | null): void => {
    if (position !== 'into' || targetId === null || !collapsedRef.current.has(targetId)) {
      cancelAutoExpand();
      return;
    }
    if (autoExpandTargetRef.current === targetId) return;
    cancelAutoExpand();
    autoExpandTargetRef.current = targetId;
    autoExpandTimerRef.current = window.setTimeout(() => {
      autoExpandTimerRef.current = null;
      autoExpandTargetRef.current = null;
      setCollapsed((prev) => {
        if (!prev.has(targetId)) return prev;
        const next = new Set(prev);
        next.delete(targetId);
        return next;
      });
      cachedRowRectsRef.current = null;
    }, AUTO_EXPAND_DELAY_MS);
  };

  const stopAutoScroll = (): void => {
    if (autoScrollRafRef.current !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = null;
    }
    autoScrollPointerRef.current = null;
  };

  const updateDrag = (next: DragDrop | null): void => {
    dragRef.current = next;
    setDrag((prev) => {
      if (prev === next) return prev;
      if (
        prev !== null &&
        next !== null &&
        prev.targetId === next.targetId &&
        prev.position === next.position &&
        prev.source.length === next.source.length &&
        prev.source[0] === next.source[0]
      ) {
        return prev;
      }
      return next;
    });
    scheduleAutoExpand(next?.targetId ?? null, next?.position ?? null);
  };

  const buildDragSource = (id: NodeId): readonly NodeId[] => {
    const sel = selectionRef.current;
    const raw = sel.includes(id) ? sel : [id];
    const roots = topLevelIds(store.nodes, raw);
    return roots.length > 0 ? roots : [id];
  };

  const captureRowRects = (): CachedRowRect[] => {
    const body = panelBodyRef.current;
    if (body === null) return [];
    const domRows = body.querySelectorAll<HTMLElement>('.layer-row[data-node-id]');
    const out: CachedRowRect[] = [];
    for (const row of domRows) {
      const id = row.dataset.nodeId;
      if (id === undefined) continue;
      const rect = row.getBoundingClientRect();
      if (rect.height <= 0) continue;
      out.push({ id, top: rect.top, bottom: rect.bottom, height: rect.height });
    }
    return out;
  };

  const canUseTarget = (
    source: readonly NodeId[],
    targetId: NodeId,
    position: LayerDropPosition,
  ): boolean =>
    resolveCrossParentDropTarget(store.nodes, store.rootId, source, targetId, position) !== null;

  const dropPositionForRow = (
    source: readonly NodeId[],
    targetId: NodeId,
    rectTop: number,
    rectHeight: number,
    clientY: number,
  ): LayerDropPosition | null => {
    const targetNode = store.nodes[targetId];
    const canContain =
      targetNode !== undefined && (targetNode.type === 'frame' || targetNode.type === 'group');
    const ratio = rectHeight > 0 ? (clientY - rectTop) / rectHeight : 0.5;
    if (canContain && ratio > 0.25 && ratio < 0.75) {
      if (canUseTarget(source, targetId, 'into')) return 'into';
    }
    const edge: LayerDropPosition = ratio < 0.5 ? 'above' : 'below';
    if (canUseTarget(source, targetId, edge)) return edge;
    if (canContain && canUseTarget(source, targetId, 'into')) return 'into';
    const alt: LayerDropPosition = edge === 'above' ? 'below' : 'above';
    return canUseTarget(source, targetId, alt) ? alt : null;
  };

  const panelTargetFromClientY = (
    source: readonly NodeId[],
    clientY: number,
    useCache: boolean,
  ): PanelDropTarget | null => {
    let rects = useCache ? cachedRowRectsRef.current : null;
    if (rects === null || rects.length === 0) {
      rects = captureRowRects();
      if (useCache) cachedRowRectsRef.current = rects;
    }
    if (rects.length === 0) return null;

    // 1. Direct row hit
    for (const r of rects) {
      if (clientY >= r.top && clientY <= r.bottom) {
        if (source.includes(r.id)) return null;
        const pos = dropPositionForRow(source, r.id, r.top, r.height, clientY);
        if (pos !== null) return { targetId: r.id, position: pos };
      }
    }

    // 2. Pointer in gap above/below visible rows — snap to nearest valid edge
    let firstValid: CachedRowRect | null = null;
    let lastValid: CachedRowRect | null = null;
    let nearestBelow: CachedRowRect | null = null;
    for (const r of rects) {
      if (source.includes(r.id)) continue;
      if (firstValid === null) firstValid = r;
      lastValid = r;
      if (r.bottom <= clientY) nearestBelow = r;
    }
    if (firstValid !== null && clientY < firstValid.top) {
      if (canUseTarget(source, firstValid.id, 'above')) {
        return { targetId: firstValid.id, position: 'above' };
      }
    }
    const fallback = nearestBelow ?? lastValid;
    if (fallback !== null) {
      if (canUseTarget(source, fallback.id, 'below')) {
        return { targetId: fallback.id, position: 'below' };
      }
      if (canUseTarget(source, fallback.id, 'into')) {
        return { targetId: fallback.id, position: 'into' };
      }
    }
    return null;
  };

  const commitDrop = (
    source: readonly NodeId[],
    targetId: NodeId,
    position: LayerDropPosition,
  ): boolean => {
    const resolved = resolveCrossParentDropTarget(
      store.nodes,
      store.rootId,
      source,
      targetId,
      position,
    );
    if (resolved === null) return false;
    const moved = store.transact(resolved.label, () =>
      placeRows(store, resolved.parentId, source, resolved.toIndex, resolved.label, {
        transferAcrossArtboards: true,
      }),
    );
    if (moved.length > 0 && position === 'into' && collapsedRef.current.has(targetId)) {
      setCollapsed((prev) => {
        const next = new Set(prev);
        next.delete(targetId);
        return next;
      });
    }
    return moved.length > 0;
  };

  const startDrag = (id: NodeId, event: React.DragEvent): void => {
    if (renamingId !== null) {
      event.preventDefault();
      return;
    }
    const source = buildDragSource(id);
    dragCommittedRef.current = false;
    lastDragPointRef.current =
      event.clientX !== 0 || event.clientY !== 0
        ? { x: event.clientX, y: event.clientY }
        : null;
    cachedRowRectsRef.current = null;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.dropEffect = 'move';
    event.dataTransfer.setData('text/plain', id);
    updateDrag({ source, targetId: null, position: null });
  };

  const dragOverRow = (targetId: NodeId, event: React.DragEvent): void => {
    const active = dragRef.current;
    if (active === null || active.source.includes(targetId)) return;
    lastDragPointRef.current = { x: event.clientX, y: event.clientY };
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const position = dropPositionForRow(
      active.source,
      targetId,
      rect.top,
      rect.height,
      event.clientY,
    );
    if (position === null) {
      updateDrag({ source: active.source, targetId: null, position: null });
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    updateDrag({ source: active.source, targetId, position });
  };

  const dragOverPanel = (event: React.DragEvent): void => {
    const active = dragRef.current;
    if (active === null) return;
    lastDragPointRef.current = { x: event.clientX, y: event.clientY };
    const target = panelTargetFromClientY(active.source, event.clientY, false);
    if (target === null) {
      updateDrag({ source: active.source, targetId: null, position: null });
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    updateDrag({ source: active.source, targetId: target.targetId, position: target.position });
  };

  const dropRow = (): void => {
    const active = dragRef.current;
    if (active !== null && active.targetId !== null && active.position !== null) {
      dragCommittedRef.current = commitDrop(active.source, active.targetId, active.position);
    }
    cachedRowRectsRef.current = null;
    cancelAutoExpand();
    updateDrag(null);
  };

  const endDrag = (event: React.DragEvent): void => {
    const active = dragRef.current;
    if (!dragCommittedRef.current && active !== null) {
      const point =
        event.clientX !== 0 || event.clientY !== 0
          ? { x: event.clientX, y: event.clientY }
          : lastDragPointRef.current;
      const body = panelBodyRef.current;
      const bodyRect = body?.getBoundingClientRect();
      const insidePanel =
        point !== null &&
        (bodyRect === undefined ||
          bodyRect.height === 0 ||
          (point.x >= bodyRect.left &&
            point.x <= bodyRect.right &&
            point.y >= bodyRect.top &&
            point.y <= bodyRect.bottom));
      if (insidePanel && point !== null) {
        const target =
          active.targetId !== null && active.position !== null
            ? { targetId: active.targetId, position: active.position }
            : panelTargetFromClientY(active.source, point.y, false);
        if (target !== null) {
          commitDrop(active.source, target.targetId, target.position);
        }
      }
    }
    dragCommittedRef.current = false;
    lastDragPointRef.current = null;
    cachedRowRectsRef.current = null;
    cancelAutoExpand();
    updateDrag(null);
  };

  const stepAutoScroll = (): void => {
    autoScrollRafRef.current = null;
    if (!pointerDraggingRef.current) return;
    const body = panelBodyRef.current;
    const pt = autoScrollPointerRef.current;
    if (body === null || pt === null) return;
    const rect = body.getBoundingClientRect();
    if (rect.height <= 0) return;

    let delta = 0;
    if (pt.y < rect.top + AUTO_SCROLL_EDGE_PX) {
      const ratio = Math.min(1, (rect.top + AUTO_SCROLL_EDGE_PX - pt.y) / AUTO_SCROLL_EDGE_PX);
      delta = -Math.ceil(ratio * AUTO_SCROLL_MAX_STEP);
    } else if (pt.y > rect.bottom - AUTO_SCROLL_EDGE_PX) {
      const ratio = Math.min(1, (pt.y - (rect.bottom - AUTO_SCROLL_EDGE_PX)) / AUTO_SCROLL_EDGE_PX);
      delta = Math.ceil(ratio * AUTO_SCROLL_MAX_STEP);
    }

    if (delta !== 0) {
      const prevScroll = body.scrollTop;
      body.scrollTop = Math.max(0, prevScroll + delta);
      if (body.scrollTop !== prevScroll) {
        cachedRowRectsRef.current = null;
        const active = dragRef.current;
        if (active !== null) {
          const target = panelTargetFromClientY(active.source, pt.y, true);
          updateDrag({
            source: active.source,
            targetId: target?.targetId ?? null,
            position: target?.position ?? null,
          });
        }
      }
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        autoScrollRafRef.current = window.requestAnimationFrame(stepAutoScroll);
      }
    }
  };

  const clearPointerDrag = (element?: HTMLElement | null, pointerId?: number): void => {
    if (pointerWindowCleanupRef.current !== null) {
      pointerWindowCleanupRef.current();
      pointerWindowCleanupRef.current = null;
    }
    if (
      element !== null &&
      element !== undefined &&
      pointerId !== undefined &&
      typeof element.releasePointerCapture === 'function'
    ) {
      try {
        if (element.hasPointerCapture?.(pointerId)) element.releasePointerCapture(pointerId);
      } catch {
        // Ignore capture release errors on detached rows.
      }
    }
    pointerSessionRef.current = null;
    pointerDraggingRef.current = false;
    cachedRowRectsRef.current = null;
    stopAutoScroll();
    cancelAutoExpand();
    setPointerVisual(null);
    updateDrag(null);
  };

  const handlePointerMoveEvent = (
    pointerId: number,
    clientX: number,
    clientY: number,
    preventDefault: () => void,
  ): void => {
    const session = pointerSessionRef.current;
    if (session === null || session.pointerId !== pointerId) return;
    if (!pointerDraggingRef.current) {
      const distance = Math.hypot(clientX - session.startX, clientY - session.startY);
      if (distance < POINTER_DRAG_THRESHOLD) return;
      pointerDraggingRef.current = true;
      suppressNextClickRef.current = true;
      cachedRowRectsRef.current = captureRowRects();
    }
    preventDefault();
    const label =
      session.source.length > 1
        ? `${session.source.length} layers`
        : (store.nodes[session.id]?.name ?? 'Layer');
    setPointerVisual({ x: clientX, y: clientY, label });
    autoScrollPointerRef.current = { x: clientX, y: clientY };

    const target = panelTargetFromClientY(session.source, clientY, true);
    updateDrag({
      source: session.source,
      targetId: target?.targetId ?? null,
      position: target?.position ?? null,
    });

    const body = panelBodyRef.current;
    if (body !== null && autoScrollRafRef.current === null) {
      const rect = body.getBoundingClientRect();
      if (
        rect.height > 0 &&
        (clientY < rect.top + AUTO_SCROLL_EDGE_PX ||
          clientY > rect.bottom - AUTO_SCROLL_EDGE_PX)
      ) {
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          autoScrollRafRef.current = window.requestAnimationFrame(stepAutoScroll);
        }
      }
    }
  };

  const handlePointerUpEvent = (
    pointerId: number,
    clientY: number,
    preventDefault: () => void,
    element?: HTMLElement | null,
  ): void => {
    const session = pointerSessionRef.current;
    if (session === null || session.pointerId !== pointerId) return;
    if (pointerDraggingRef.current) {
      preventDefault();
      const active = dragRef.current;
      const target =
        active !== null && active.targetId !== null && active.position !== null
          ? { targetId: active.targetId, position: active.position }
          : panelTargetFromClientY(session.source, clientY, true);
      if (target !== null) {
        commitDrop(session.source, target.targetId, target.position);
      }
    }
    clearPointerDrag(element, pointerId);
  };

  const pointerDownRow = (id: NodeId, event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || renamingId !== null) return;
    if (event.target instanceof HTMLElement && event.target.closest('button, input') !== null) {
      return;
    }
    if (pointerWindowCleanupRef.current !== null) {
      pointerWindowCleanupRef.current();
      pointerWindowCleanupRef.current = null;
    }
    const source = buildDragSource(id);
    const capturedEl = event.currentTarget;
    pointerSessionRef.current = {
      id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      source,
    };
    pointerDraggingRef.current = false;
    cachedRowRectsRef.current = null;
    if (typeof capturedEl.setPointerCapture === 'function') {
      try {
        capturedEl.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointer events in jsdom do not register active pointers.
      }
    }
    if (typeof window !== 'undefined') {
      const onWinMove = (nativeEvent: PointerEvent): void => {
        if (lastHandledPointerEventRef.current === nativeEvent) return;
        lastHandledPointerEventRef.current = nativeEvent;
        handlePointerMoveEvent(
          nativeEvent.pointerId,
          nativeEvent.clientX,
          nativeEvent.clientY,
          () => nativeEvent.preventDefault(),
        );
      };
      const onWinUp = (nativeEvent: PointerEvent): void => {
        if (lastHandledPointerEventRef.current === nativeEvent) return;
        lastHandledPointerEventRef.current = nativeEvent;
        handlePointerUpEvent(
          nativeEvent.pointerId,
          nativeEvent.clientY,
          () => nativeEvent.preventDefault(),
          capturedEl,
        );
      };
      const onWinCancel = (nativeEvent: PointerEvent): void => {
        if (lastHandledPointerEventRef.current === nativeEvent) return;
        lastHandledPointerEventRef.current = nativeEvent;
        const session = pointerSessionRef.current;
        if (session === null || session.pointerId !== nativeEvent.pointerId) return;
        clearPointerDrag(capturedEl, nativeEvent.pointerId);
      };
      window.addEventListener('pointermove', onWinMove);
      window.addEventListener('pointerup', onWinUp);
      window.addEventListener('pointercancel', onWinCancel);
      pointerWindowCleanupRef.current = () => {
        window.removeEventListener('pointermove', onWinMove);
        window.removeEventListener('pointerup', onWinUp);
        window.removeEventListener('pointercancel', onWinCancel);
      };
    }
  };

  const pointerMoveRow = (_id: NodeId, event: React.PointerEvent<HTMLDivElement>): void => {
    if (lastHandledPointerEventRef.current === event.nativeEvent) return;
    lastHandledPointerEventRef.current = event.nativeEvent;
    handlePointerMoveEvent(
      event.pointerId,
      event.clientX,
      event.clientY,
      () => event.preventDefault(),
    );
  };

  const pointerUpRow = (_id: NodeId, event: React.PointerEvent<HTMLDivElement>): void => {
    if (lastHandledPointerEventRef.current === event.nativeEvent) return;
    lastHandledPointerEventRef.current = event.nativeEvent;
    handlePointerUpEvent(
      event.pointerId,
      event.clientY,
      () => event.preventDefault(),
      event.currentTarget,
    );
  };

  const pointerCancelRow = (_id: NodeId, event: React.PointerEvent<HTMLDivElement>): void => {
    if (lastHandledPointerEventRef.current === event.nativeEvent) return;
    lastHandledPointerEventRef.current = event.nativeEvent;
    const session = pointerSessionRef.current;
    if (session === null || session.pointerId !== event.pointerId) return;
    clearPointerDrag(event.currentTarget, event.pointerId);
  };

  const stepRow = (id: NodeId, up: boolean): void => {
    const parentId = store.nodes[id]?.parent;
    if (parentId === null || parentId === undefined) return;
    const siblings = store.nodes[parentId]?.children ?? [];
    const index = siblings.indexOf(id);
    if (index === -1) return;
    const next = up ? index + 1 : index - 1;
    if (next < 0 || next >= siblings.length) return;
    store.reorder(id, next, 'Reorder layers');
  };

  const toggleCollapse = (id: NodeId): void => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const collapseAll = (): void => {
    const next = new Set<NodeId>();
    for (const [id, node] of Object.entries(store.nodes)) {
      if (id !== store.rootId && node !== undefined && node.children.length > 0) {
        next.add(id);
      }
    }
    setCollapsed(next);
  };

  const expandAll = (): void => {
    setCollapsed(new Set());
  };

  const handleRowClick = (id: NodeId, event: React.MouseEvent<HTMLDivElement>): void => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    internalSelectRef.current = true;
    const rangeSelect = onSelectRangeRef.current;
    if (event.shiftKey && rangeSelect !== undefined) {
      const order = treeRef.current.rowOrder;
      const anchor = rangeAnchorRef.current;
      const clickedAt = order.indexOf(id);
      const anchorAt = anchor !== null ? order.indexOf(anchor) : -1;
      if (clickedAt !== -1 && anchorAt !== -1) {
        const lo = Math.min(anchorAt, clickedAt);
        const hi = Math.max(anchorAt, clickedAt);
        rangeSelect(order.slice(lo, hi + 1));
        return;
      }
      rangeAnchorRef.current = id;
      rangeSelect([id]);
      return;
    }
    const toggle = event.metaKey || event.ctrlKey;
    if (!toggle) rangeAnchorRef.current = id;
    else if (rangeAnchorRef.current === null) rangeAnchorRef.current = id;
    onSelectRef.current(id, toggle || event.shiftKey);
  };

  const openContextMenuForRow = (id: NodeId, event: React.MouseEvent<HTMLDivElement>): void => {
    if (onContextCommandRef.current === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    contextTargetRef.current = id;
    if (!selectionRef.current.includes(id)) {
      internalSelectRef.current = true;
      rangeAnchorRef.current = id;
      onSelectRef.current(id, false);
    }
    setContextMenu({ x: event.clientX, y: event.clientY });
  };

  // Keyboard tree navigation inside the Layers Panel body.
  const handlePanelKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (renamingId !== null) return;
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
      return;
    }
    const order = treeRef.current.rowOrder;
    if (order.length === 0) return;

    if (event.key === 'F2' && selectionRef.current.length === 1) {
      const sole = selectionRef.current[0];
      if (sole !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        setRenamingId(sole);
      }
      return;
    }

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (event.altKey) {
        if (selectionRef.current.length === 1) {
          const sole = selectionRef.current[0];
          if (sole !== undefined) {
            event.preventDefault();
            event.stopPropagation();
            stepRow(sole, event.key === 'ArrowUp');
          }
        }
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const sel = selectionRef.current;
      const focusId = sel[sel.length - 1];
      const currentIdx = focusId !== undefined ? order.indexOf(focusId) : -1;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const nextIdx =
        currentIdx === -1
          ? step > 0
            ? 0
            : order.length - 1
          : Math.max(0, Math.min(order.length - 1, currentIdx + step));
      const nextId = order[nextIdx];
      if (nextId === undefined) return;
      internalSelectRef.current = true;
      if (event.shiftKey && onSelectRangeRef.current !== undefined) {
        const anchor = rangeAnchorRef.current ?? focusId ?? nextId;
        rangeAnchorRef.current = anchor;
        const anchorIdx = order.indexOf(anchor);
        if (anchorIdx !== -1) {
          const lo = Math.min(anchorIdx, nextIdx);
          const hi = Math.max(anchorIdx, nextIdx);
          onSelectRangeRef.current(order.slice(lo, hi + 1));
          return;
        }
      }
      rangeAnchorRef.current = nextId;
      onSelectRef.current(nextId, false);
      return;
    }

    if (event.key === 'ArrowRight' && selectionRef.current.length === 1) {
      const sole = selectionRef.current[0];
      if (sole === undefined) return;
      const node = store.nodes[sole];
      if (node === undefined || node.children.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      if (collapsedRef.current.has(sole)) {
        toggleCollapse(sole);
      } else {
        const firstChild = node.children[node.children.length - 1];
        if (firstChild !== undefined) {
          internalSelectRef.current = true;
          rangeAnchorRef.current = firstChild;
          onSelectRef.current(firstChild, false);
        }
      }
      return;
    }

    if (event.key === 'ArrowLeft' && selectionRef.current.length === 1) {
      const sole = selectionRef.current[0];
      if (sole === undefined) return;
      const node = store.nodes[sole];
      if (node === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      if (node.children.length > 0 && !collapsedRef.current.has(sole)) {
        toggleCollapse(sole);
      } else if (node.parent !== null && node.parent !== store.rootId) {
        internalSelectRef.current = true;
        rangeAnchorRef.current = node.parent;
        onSelectRef.current(node.parent, false);
      }
    }
  };

  // Stable delegate callbacks so memo(LayerRow) NEVER breaks on render.
  const handlersRef = useRef({
    onRowClick: handleRowClick,
    onToggleCollapse: toggleCollapse,
    onToggleVisible: (id: NodeId, currentlyVisible: boolean) =>
      store.setVisible(id, !currentlyVisible),
    onToggleLocked: (id: NodeId, currentlyLocked: boolean) =>
      store.setLocked(id, !currentlyLocked),
    onCommitRename: (id: NodeId, nextName: string) => store.setName(id, nextName, 'Rename'),
    onRenameRequestRow: (id: NodeId) => setRenamingId(id),
    onRenameDismissRow: () => setRenamingId(null),
    onContextMenuRow: openContextMenuForRow,
    onStepRow: stepRow,
    onDragStartRow: startDrag,
    onDragOverRow: dragOverRow,
    onDropRow: dropRow,
    onDragEndPanel: endDrag,
    onPointerDownRow: pointerDownRow,
    onPointerMoveRow: pointerMoveRow,
    onPointerUpRow: pointerUpRow,
    onPointerCancelRow: pointerCancelRow,
  });
  handlersRef.current = {
    onRowClick: handleRowClick,
    onToggleCollapse: toggleCollapse,
    onToggleVisible: (id: NodeId, currentlyVisible: boolean) =>
      store.setVisible(id, !currentlyVisible),
    onToggleLocked: (id: NodeId, currentlyLocked: boolean) =>
      store.setLocked(id, !currentlyLocked),
    onCommitRename: (id: NodeId, nextName: string) => store.setName(id, nextName, 'Rename'),
    onRenameRequestRow: (id: NodeId) => setRenamingId(id),
    onRenameDismissRow: () => setRenamingId(null),
    onContextMenuRow: openContextMenuForRow,
    onStepRow: stepRow,
    onDragStartRow: startDrag,
    onDragOverRow: dragOverRow,
    onDropRow: dropRow,
    onDragEndPanel: endDrag,
    onPointerDownRow: pointerDownRow,
    onPointerMoveRow: pointerMoveRow,
    onPointerUpRow: pointerUpRow,
    onPointerCancelRow: pointerCancelRow,
  };

  const stableHandlers = useMemo(
    () => ({
      onRowClick: (id: NodeId, e: React.MouseEvent<HTMLDivElement>) =>
        handlersRef.current.onRowClick(id, e),
      onToggleCollapse: (id: NodeId) => handlersRef.current.onToggleCollapse(id),
      onToggleVisible: (id: NodeId, v: boolean) => handlersRef.current.onToggleVisible(id, v),
      onToggleLocked: (id: NodeId, l: boolean) => handlersRef.current.onToggleLocked(id, l),
      onCommitRename: (id: NodeId, n: string) => handlersRef.current.onCommitRename(id, n),
      onRenameRequestRow: (id: NodeId) => handlersRef.current.onRenameRequestRow(id),
      onRenameDismissRow: () => handlersRef.current.onRenameDismissRow(),
      onContextMenuRow: (id: NodeId, e: React.MouseEvent<HTMLDivElement>) =>
        handlersRef.current.onContextMenuRow(id, e),
      onStepRow: (id: NodeId, up: boolean) => handlersRef.current.onStepRow(id, up),
      onDragStartRow: (id: NodeId, e: React.DragEvent) => handlersRef.current.onDragStartRow(id, e),
      onDragOverRow: (id: NodeId, e: React.DragEvent) => handlersRef.current.onDragOverRow(id, e),
      onDropRow: () => handlersRef.current.onDropRow(),
      onDragEndPanel: (e: React.DragEvent) => handlersRef.current.onDragEndPanel(e),
      onPointerDownRow: (id: NodeId, e: React.PointerEvent<HTMLDivElement>) =>
        handlersRef.current.onPointerDownRow(id, e),
      onPointerMoveRow: (id: NodeId, e: React.PointerEvent<HTMLDivElement>) =>
        handlersRef.current.onPointerMoveRow(id, e),
      onPointerUpRow: (id: NodeId, e: React.PointerEvent<HTMLDivElement>) =>
        handlersRef.current.onPointerUpRow(id, e),
      onPointerCancelRow: (id: NodeId, e: React.PointerEvent<HTMLDivElement>) =>
        handlersRef.current.onPointerCancelRow(id, e),
    }),
    [],
  );

  const layerContextMenuItems = (): ContextMenuEntry[] => {
    const sole = selection.length === 1 ? selection[0] : undefined;
    const roots = topLevelIds(nodes, selection);
    const hasSelection = selection.length > 0;
    const soleNode = sole !== undefined ? nodes[sole] : undefined;
    const imageEditable =
      soleNode !== undefined &&
      soleNode.type === 'image' &&
      soleNode.locked !== true &&
      (soleNode.assetId !== undefined || (typeof soleNode.src === 'string' && soleNode.src.length > 0));
    return buildContextMenuEntries({
      hasSelection,
      canPaste,
      groupable: roots.length >= 2,
      ungroupable: selection.some((id) => nodes[id]?.type === 'group'),
      componentable: sole !== undefined && store.getComponentForRoot(sole) === undefined,
      allowRename: true,
      allowAddToAssets: selectionHasAssetImages(nodes, selection),
      editImageAvailable: imageEditable,
      editImageLabel: imageEditorCopy.menuEditImage,
      allUnlocked: roots.length === 0 || roots.some((id) => nodes[id]?.locked !== true),
      allVisible: roots.length === 0 || roots.some((id) => nodes[id]?.visible !== false),
    });
  };

  const dispatchContextMenu = (command: CanvasContextCommand | 'rename'): void => {
    const target = contextTargetRef.current;
    contextTargetRef.current = null;
    setContextMenu(null);
    if (command === 'rename') {
      const id = target ?? (selection.length === 1 ? selection[0] : null);
      if (id !== null && id !== undefined) setRenamingId(id);
      return;
    }
    if (command === 'duplicate' && target !== null && onDuplicateRowRef.current !== undefined) {
      onDuplicateRowRef.current(target);
      return;
    }
    onContextCommandRef.current?.(command);
  };

  const windowFor = useCallback(
    (rows: readonly FlatLayerRow[], rowsTop: number) => {
      if (viewportH <= 0 || rows.length === 0) return { start: 0, end: rows.length };
      const viewTop = scrollTop - rowsTop;
      let start = Math.floor(viewTop / ROW_H) - OVERSCAN;
      let end = Math.ceil((viewTop + viewportH) / ROW_H) + OVERSCAN;
      start = Math.max(0, Math.min(rows.length, start));
      end = Math.max(start, Math.min(rows.length, end));
      if (renamingId !== null) {
        const idx = rows.findIndex((row) => row.id === renamingId);
        if (idx !== -1) {
          start = Math.min(start, idx);
          end = Math.max(end, idx + 1);
        }
      }
      return { start, end };
    },
    [viewportH, scrollTop, renamingId],
  );

  const artboardRowsTop = PAD_H + HEAD_H;
  const pasteboardRowsTop =
    artboardRowsTop + tree.artboardRows.length * ROW_H + GAP_H + HEAD_H;
  const artboardWindow = windowFor(tree.artboardRows, artboardRowsTop);
  const pasteboardWindow = windowFor(tree.pasteboardRows, pasteboardRowsTop);
  const hasCollapsedAny = collapsed.size > 0;
  const filtering = searchQuery.trim().length > 0;

  const renderRow = (item: FlatLayerRow) => {
    const node = nodes[item.id];
    if (node === undefined) return null;
    const isMain = componentForRoot(doc.components, item.id) !== undefined;
    const componentKind: 'main' | 'instance' | null = isMain
      ? 'main'
      : node.instanceOf !== undefined
        ? 'instance'
        : null;
    const isArtboardNode = node.type === 'frame' && node.isArtboard === true;
    const isAutoLayoutNode =
      node.type === 'frame' &&
      node.layoutMode !== undefined &&
      node.layoutMode !== 'none';
    const isCollapsedRow = !filtering && collapsed.has(item.id);
    const dropPos = drag !== null && drag.targetId === item.id ? drag.position : null;

    return (
      <LayerRow
        key={item.id}
        id={item.id}
        name={node.name}
        nodeType={node.type}
        depth={item.depth}
        hasChildren={item.hasChildren}
        isCollapsed={isCollapsedRow}
        isSelected={selectionSet.has(item.id)}
        isAncestorSelected={ancestorSelectedSet.has(item.id)}
        isHidden={!node.visible}
        isInheritedHidden={item.inheritedHidden}
        isLocked={node.locked}
        isInheritedLocked={item.inheritedLocked}
        isArtboard={isArtboardNode}
        isAutoLayout={isAutoLayoutNode}
        componentKind={componentKind}
        isRenaming={renamingId === item.id}
        isDragging={draggingSet !== null && draggingSet.has(item.id)}
        dropPosition={dropPos}
        isSearchBreadcrumb={filtering && !item.searchMatch}
        onRowClick={stableHandlers.onRowClick}
        onToggleCollapse={stableHandlers.onToggleCollapse}
        onToggleVisible={stableHandlers.onToggleVisible}
        onToggleLocked={stableHandlers.onToggleLocked}
        onCommitRename={stableHandlers.onCommitRename}
        onRenameRequestRow={stableHandlers.onRenameRequestRow}
        onRenameDismissRow={stableHandlers.onRenameDismissRow}
        onContextMenuRow={stableHandlers.onContextMenuRow}
        onStepRow={stableHandlers.onStepRow}
        onDragStartRow={stableHandlers.onDragStartRow}
        onDragOverRow={stableHandlers.onDragOverRow}
        onDropRow={stableHandlers.onDropRow}
        onDragEndPanel={stableHandlers.onDragEndPanel}
        onPointerDownRow={stableHandlers.onPointerDownRow}
        onPointerMoveRow={stableHandlers.onPointerMoveRow}
        onPointerUpRow={stableHandlers.onPointerUpRow}
        onPointerCancelRow={stableHandlers.onPointerCancelRow}
      />
    );
  };

  return (
    <aside className={`panel panel-left${isRtl ? ' is-rtl' : ''}`} dir={dir}>
      <header className="panel-head">
        <span className="panel-title">{w.layersTitle}</span>
        <div className="layers-head-meta">
          <span className="panel-count">
            {tree.totalLayerCount === 1 ? w.layersOne : `${tree.totalLayerCount} ${w.layersMany}`}
          </span>
          <button
            type="button"
            className="layers-collapse-btn"
            aria-label={hasCollapsedAny ? w.layersExpandAll : w.layersCollapseAll}
            title={hasCollapsedAny ? w.layersExpandAll : w.layersCollapseAll}
            onClick={hasCollapsedAny ? expandAll : collapseAll}
          >
            {hasCollapsedAny ? '⊞' : '⊟'}
          </button>
        </div>
      </header>
      <div className="layers-search-bar">
        <input
          ref={searchInputRef}
          type="text"
          role="searchbox"
          className="layers-search-input"
          aria-label={w.layersFilter}
          placeholder={w.layersFilter}
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              if (searchQuery.length > 0) setSearchQuery('');
              else event.currentTarget.blur();
            } else if (event.key === 'ArrowDown' && treeRef.current.rowOrder.length > 0) {
              event.preventDefault();
              event.stopPropagation();
              const first = treeRef.current.rowOrder[0];
              if (first !== undefined) {
                internalSelectRef.current = true;
                rangeAnchorRef.current = first;
                onSelectRef.current(first, false);
              }
              panelBodyRef.current?.focus();
            }
          }}
        />
        {searchQuery.length > 0 ? (
          <button
            type="button"
            className="layers-search-clear"
            aria-label={w.layersClearFilter}
            onClick={() => setSearchQuery('')}
          >
            ×
          </button>
        ) : null}
      </div>
      <div
        ref={panelBodyRef}
        className="panel-body"
        tabIndex={0}
        onKeyDown={handlePanelKeyDown}
        onClick={(event) => {
          if (event.target === event.currentTarget && onSelectRangeRef.current !== undefined) {
            rangeAnchorRef.current = null;
            onSelectRangeRef.current([]);
          }
        }}
        onScroll={(event) => {
          cachedRowRectsRef.current = null;
          setScrollTop(event.currentTarget.scrollTop);
        }}
        onDragEnter={dragOverPanel}
        onDragOver={dragOverPanel}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          dropRow();
        }}
      >
        <section className="layers-section" aria-label={w.layersArtboards}>
          <header className="layers-section-head">
            <span>{w.layersArtboards}</span>
            <span className="layers-section-count">{tree.artboardRoots.length}</span>
          </header>
          {artboardWindow.start > 0 ? (
            <div style={{ height: artboardWindow.start * ROW_H }} aria-hidden="true" />
          ) : null}
          {tree.artboardRows.slice(artboardWindow.start, artboardWindow.end).map(renderRow)}
          {artboardWindow.end < tree.artboardRows.length ? (
            <div
              style={{ height: (tree.artboardRows.length - artboardWindow.end) * ROW_H }}
              aria-hidden="true"
            />
          ) : null}
        </section>
        <section className="layers-section" aria-label={w.layersPasteboard}>
          <header className="layers-section-head">
            <span>{w.layersPasteboard}</span>
            <span className="layers-section-count">{tree.pasteboardRoots.length}</span>
          </header>
          {tree.pasteboardRows.length === 0 ? (
            <div className="layers-section-empty">
              {filtering ? w.layersNoMatch : w.layersDropOutside}
            </div>
          ) : null}
          {pasteboardWindow.start > 0 ? (
            <div style={{ height: pasteboardWindow.start * ROW_H }} aria-hidden="true" />
          ) : null}
          {tree.pasteboardRows.slice(pasteboardWindow.start, pasteboardWindow.end).map(renderRow)}
          {pasteboardWindow.end < tree.pasteboardRows.length ? (
            <div
              style={{ height: (tree.pasteboardRows.length - pasteboardWindow.end) * ROW_H }}
              aria-hidden="true"
            />
          ) : null}
        </section>
      </div>
      {pointerVisual !== null ? (
        <div
          className="layer-drag-ghost"
          style={{ left: pointerVisual.x + 12, top: pointerVisual.y + 12 }}
          aria-hidden="true"
        >
          {pointerVisual.label}
        </div>
      ) : null}
      {contextMenu !== null && onContextCommand !== undefined ? (
        <CanvasContextMenu
          position={contextMenu}
          items={layerContextMenuItems()}
          onCommand={(command) => dispatchContextMenu(command as CanvasContextCommand | 'rename')}
          onClose={() => {
            contextTargetRef.current = null;
            setContextMenu(null);
          }}
        />
      ) : null}
    </aside>
  );
}

/**
 * v61.0 performance: memoized LayersPanel container driven by a single
 * `store.structureVersion` subscription and pure primitive-prop `LayerRow`s.
 */
export const LayersPanel = memo(LayersPanelBase);

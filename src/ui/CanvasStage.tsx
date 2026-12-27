import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import type {
  Camera,
  CreateShape,
  DocumentStore,
  LineEndpoint,
  LineEndpointDrag,
  LineFrame,
  NodeId,
  NodeMap,
  NodePatch,
  ObbLeafSnapshot,
  OrientedBox,
  PathHandleKind,
  PathNode,
  PathPoint,
  PathContour,
  PathSegmentHit,
  PenDraftSession,
  Rect,
  ResizeHandle,
  ResizeMatchKey,
  ResizeOrigin,
  SceneNode,
  SmartGuide,
  TransformHud,
  Vec2,
} from '../engine';
import {
  DEFAULT_FILL_COLOR,
  DEFAULT_LINE_WIDTH,
  ancestorsOf,
  applyToPoint,
  applyToVector,
  bezierEllipseContour,
  clickRect,
  collectRotateRoots,
  collectScaleLeaves,
  ARC_MIDPOINT_FRACTION,
  authoredCornerRadii,
  clampCornerRadius,
  cornerPointerInsetFromWorldPoint,
  hitCornerRadiusHandle,
  type CornerIndex,
  type AutoLayoutDropIndicator,
  type AutoLayoutHandle,
  type LayoutPadding,
  canReparent,
  computeAutoLayoutDropIndicator,
  computeAutoLayoutInsertionIndex,
  effectiveCounterSpacing,
  effectiveItemSpacing,
  effectivePadding,
  hitTestAutoLayoutHandle,
  solveAutoLayoutHandleDrag,
  worldDeltaToFrameLocal,
  placeRows,
  ROTATE_SNAP,
  captureObbLeafSnapshots,
  computeObbScale,
  computeSelectionObb,
  clampAnchoredSlotPosition,
  effectiveHorizontalSizing,
  effectiveLayoutPositioning,
  effectiveVerticalSizing,
  isAnchoredAutoLayoutSlot,
  isAutoLayoutFrame,
  paintAutoLayoutOverlay,
  resolveAnchoredSlotDragParent,
  computeResize,
  computeTextEdgeResizePosition,
  computeUniformScaleRatio,
  layoutText,
  mapContoursForResize,
  solveTextSingleTransform,
  computeRotation,
  createEllipse,
  descendantsOf,
  createFrame,
  createImage,
  createLine,
  createPath,
  createPathFromPoints,
  createRect,
  createText,
  fitImportedImageSize,
  creationName,
  creationRect,
  duplicateRoots,
  formatDimensionLabel,
  formatRotationLabel,
  hitLineEndpoint,
  hitObbCornerRotateZone,
  hitObbResizeHandle,
  hitObbRotateHandle,
  hitPathHandle,
  hitPathSegment,
  insertAnchorAtSegment,
  deleteAnchorsFromPoints,
  toggleAnchorSmooth,
  hitResizeHandle,
  hitRotateHandle,
  hitTest,
  hitTestAll,
  invert,
  intersects,
  isPathShapeKind,
  isShapeKind,
  shapeContours,
  shapeLabel,
  lineEndpointDragPoints,
  lineEndpointDragStart,
  lineEndpointRaySnapPoint,
  lineFrame,
  lineGeometry,
  marqueeSelect,
  mergeAdditiveMarquee,
  nodeWorldObb,
  normalizeAdditiveSelection,
  obbCorners,
  obbToAabb,
  resolveCanvasClickSelection,
  resolveCanvasDoubleClickTarget,
  resolveCanvasPressTarget,
  topLevelGroupAncestor,
  paintCornerRadiusHandle,
  paintCreateDraft,
  paintLineHandles,
  paintMarquee,
  paintObbHandles,
  paintArtboardDropTarget,
  paintOverlays,
  paintPrototypeOverlay,
  paintViewportFoldLines,
  hitViewportFoldLine,
  hitTestMotionPathAnchor,
  paintMotionPathsOverlay,
  type MotionPathOverlaySample,
  type OnionSkinGhostBox,
  type PrototypeWireDraft,
  clipDurationMs,
  clipUsesChannelTracks,
  collectPrototypeConnections,
  computePlaybackStaticOccluders,
  getMotionClip,
  getMotionClips,
  hitTestFlowBadge,
  hitTestPrototypeConnection,
  hitTestPrototypeHandle,
  hitTestPrototypeWireEndpoint,
  MotionPlaybackClock,
  playbackFrameHasOrderOverlap,
  prepareClipPlaybackPlan,
  prepareCompositionPlaybackPlan,
  type MotionTrackKind,
  type PreparedPlaybackPlan,
  listPrototypeFrames,
  listVariantStates,
  owningPrototypeFrame,
  owningVariantSet,
  paintPathDraft,
  paintPathHandles,
  paintPathSegmentPreview,
  paintResizeHandles,
  paintRotateHandle,
  paintSmartGuides,
  paintTransformHud,
  panByScreen,
  addPenDraftPoint,
  artboardDropTarget,
  artboardOwner,
  canRedoPenDraft,
  canUndoPenDraft,
  redoPenDraft,
  startPenDraft,
  undoPenDraft,
  updatePenDraftFirstHandles,
  updatePenDraftLastHandles,
  markImageResampleGesture,
  imageResampleGestureActive,
  readImageSurfaceStats,
  imageSurfaceRefillPending,
  imageThumbBurstActive,
  unregisterImageAssetListener,
  parentRotation,
  pathLocalPoint,
  refitPathBox,
  fitToRect,
  interpolateCamera,
  parentWorldMatrix,
  renderDocument,
  solveObbMultiResize,
  type RenderOptions,
  resizeCursor,
  resizePositionForSize,
  resolveCreationParent,
  roundedRectContour,
  rotationDelta,
  screenToWorld,
  parseSvgToScene,
  svgContentBounds,
  snapCreate,
  snapCreateRect,
  snapCreateLine,
  snapLineEndpointDrag,
  snapMove,
  snapMovingBounds,
  buildMoveSnapContext,
  buildCreateSnapContext,
  type SnapMoveContext,
  snapResize,
  snapMultiResize,
  buildResizeSnapContext,
  type SnapResizeContext,
  measureDistanceGuides,
  type SnapMatchKey,
  SMART_GUIDE_THRESHOLD_PX,
  toInversePoint,
  topLevelIds,
  transformRect,
  visibleResizeHandles,
  worldBounds,
  worldBoundsOfMany,
  worldCenter,
  worldMatrix,
  worldRotation,
  zoomAt,
  zoomTo,
  type LibraryEntry,
} from '../engine';
import { TextEditor } from './TextEditor';
import {
  insertPresetById,
  insertPresetIdFromTypes,
  isInsertPresetDrag,
  readInsertPreset,
  type InsertPresetId,
} from './insert-presets';
import { createTextMeasure, measureTextFontMetrics } from './textMeasure';
import { Toolbar } from './Toolbar';
import { ZoomBar } from './ZoomBar';
import { StageGridIcon } from './EcoMotionIcons';
import { findEnclosedAdoptionCandidates, type FramePreset } from './frame-presets';
import {
  buildContextMenuEntries,
  buildEcoMotionContextMenuEntries,
  CanvasContextMenu,
} from './ContextMenu';
import type { CanvasContextCommand, ContextMenuEntry } from './ContextMenu';
import { selectionHasAssetImages } from './asset-selection';
import { useImageEditorI18n } from './i18n-image-editor';
import type { Tool } from './tool';
import type {
  CornerRadii,
  NodeEffects,
  ShapeKind,
  Stroke,
  TextAutoSize,
  TextVerticalTrim,
} from '../engine';
import { useDocument } from './useDocument';
import { beginImportFlight, endImportFlight } from './import-flight';
import {
  WORKSPACE_BACKGROUNDS,
  WORKSPACE_BACKGROUND_EVENT,
  WORKSPACE_BACKGROUND_ORDER,
  isWorkspaceBackgroundId,
  loadWorkspaceBackground,
  storeWorkspaceBackground,
  type WorkspaceBackgroundId,
} from './workspace-theme';

export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 8;
export const FIT_PADDING = 80;

const MOVE_THRESHOLD_PX = 3;
/** World-units of travel before Shift's axis lock latches to the dominant axis. */
const AXIS_LATCH_MIN_WORLD_PX = 0.5;
/** Screen px for the line tool's magnetic horizontal/vertical snap. */
const LINE_AXIS_SNAP_PX = 5;
/** Screen px of extra grab radius when picking lines. */
const LINE_PICK_TOLERANCE_PX = 6;
/** Click-with-T stamps the factory text box (mirrors createText defaults). */
const TEXT_CLICK_WIDTH = 160;
const TEXT_CLICK_HEIGHT = 22;
const HINT_TEXT =
  'Click to select · Drag marquee · 2×click drills in · Enter edits path';

const SCALE_HINT_TEXT =
  'Scale tool (K) · Drag any handle to scale proportionally (fonts, strokes & radii) · V returns to Select';

const CREATE_HINT_TEXT =
  'Drag to draw · Click deselects · Shift squares · Alt draws from centre';

const SHAPES_HINT_TEXT =
  'Drag to draw the selected shape · Hover the Shapes slot for more · Shift squares · Alt from centre';

const FRAME_HINT_TEXT =
  'Drag to draw or wrap layers · Click stamps 100×100 · Hover Frame for device presets';

const LINE_HINT_TEXT =
  'Drag to draw a line · Shift locks 45° · Alt draws from centre · Endpoint dots set length and angle';

const CREATE_TEXT_HINT_TEXT = 'Click to type · Drag for a text box';
const PEN_HINT_TEXT = 'Click for corner · Drag for curve · Click first point to close · Enter finishes · Escape cancels';

/**
 * v44: gesture input coalescing is a browser-only concern — tests drive the
 * gesture handlers synchronously and assert synchronously, so vitest keeps
 * the legacy apply-per-event behaviour.
 */
const GESTURE_COALESCING = import.meta.env.MODE !== 'test';
const IMPORT_ROW_GAP = 24;
const IMPORT_GRID_MAX_CELL_WIDTH = 640;
const IMPORT_GRID_MAX_CELL_HEIGHT = 480;
/**
 * v47: a file drop larger than this lands in the document's Assets library
 * instead of stamping every file onto the canvas. The user's bulk workflows
 * (170-690 photos) exist to HAVE the images available, not to see them all
 * at once — a 300-image row on the pasteboard only made every later gesture
 * heavy. Small imports (the everyday one-to-a-dozen case) keep the old
 * direct-to-canvas behaviour unchanged.
 */
const IMPORT_TO_LIBRARY_LIMIT = 12;
/**
 * v47: HTML5 dnd payload type that carries asset ids from an Assets-panel
 * drag. Defined in `./library-dnd` (shared with the panel); re-exported so
 * stage-level tests keep one import site.
 */
export { LIBRARY_DRAG_TYPE, dragCarriesLibraryAssets, libraryIdsFromDragDrop, libraryDragPayload } from './library-dnd';
import { dragCarriesLibraryAssets, libraryIdsFromDragDrop } from './library-dnd';
import { startSurfaceRefill, stopSurfaceRefill } from './surface-refill';
/** v46: throttle for import-progress repaints during a bulk import. */
const IMPORT_PROGRESS_INTERVAL_MS = 120;
/**
 * v48: how long the import completion notice stays on screen. The notice is
 * a transient status — it appears dead-centre (the same slot the progress
 * card just vacated) and leaves on its own; the previous behaviour pinned it
 * under the toolbar until the next import, which read as a stuck overlay.
 */
const IMPORT_NOTICE_TTL_MS = 5_000;
/** v46: files read/decoded concurrently during import — enough to keep the
 *  pipeline full, few enough that the event loop stays responsive to paint. */
const IMPORT_DECODE_CONCURRENCY = 16;
/**
 * v46: a drag whose selection reaches this size repaints the canvas at most
 * every BIG_DRAG_PAINT_INTERVAL_MS while the gesture runs (the store still
 * commits every frame). At hundreds of layers the full-canvas repaint —
 * clear, scene, overlays, present — is the frame-budget dominator; 30 fps of
 * it keeps the drag live while halving the raster load. Below the threshold
 * the verified v44 behaviour (one paint per animation frame) is untouched.
 */
const BIG_DRAG_PAINT_MIN_SELECTION = 200;
const BIG_DRAG_PAINT_INTERVAL_MS = 33;

/** Extensions the canvas accepts from an OS file drop (v36.6). */
const IMPORTABLE_DROP_EXTENSIONS = /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i;

/**
 * True when a drag carries OS files (the Explorer payload) rather than an
 * internal HTML5 dnd payload such as layer reordering, which uses its own
 * custom types and must never trigger the import overlay.
 */
export function dragCarriesFiles(event: {
  dataTransfer: { types: readonly string[] } | null;
}): boolean {
  return event.dataTransfer?.types.includes('Files') ?? false;
}

/**
 * Files eligible for drop-import. The picker constrains itself via `accept`;
 * an OS drop offers everything, so the same whitelist is applied here —
 * image MIME types plus the known raster/vector extensions (dropped files
 * can carry an empty MIME on some Windows sources, hence the extension arm).
 */
export function isImportableImageFile(file: { readonly name: string; readonly type: string }): boolean {
  return file.type.startsWith('image/') || IMPORTABLE_DROP_EXTENSIONS.test(file.name);
}

/**
 * Layer name for an imported image: the file's base name without its
 * extension (Figma parity), falling back to the factory default when the
 * name would come out empty (".hidden", "   ").
 */
function imageLayerName(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  const base = (dot > 0 ? fileName.slice(0, dot) : fileName).trim();
  return base.length > 0 ? base : 'Image';
}

/**
 * v47: MIME for dropped files that carry an empty `type` (common from some
 * Windows Explorer sources). Extension-sniffed over the importable set;
 * anything else falls back to the generic stream type — the decoder sniffs
 * content, not MIME, so this is labelling for the asset manifest.
 */
function mimeFromFileName(fileName: string): string {
  const extension = (fileName.split('.').pop() ?? '').toLowerCase();
  switch (extension) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'bmp':
      return 'image/bmp';
    case 'avif':
      return 'image/avif';
    case 'svg':
      return 'image/svg+xml';
    default:
      return 'application/octet-stream';
  }
}

type ImportedBatchItem =
  | {
      readonly kind: 'image';
      readonly fileName: string;
      readonly assetId: string;
      readonly mime: string;
      readonly byteLength: number;
      readonly naturalSize: { readonly width: number; readonly height: number };
    }
  | {
      readonly kind: 'svg';
      readonly fileName: string;
      readonly result: ReturnType<typeof parseSvgToScene>;
      readonly bounds: Rect;
      /**
       * v47: the raw SVG text is registered as an asset so the batch can be
       * routed to the Assets library (which stores bytes, not scene nodes)
       * and re-parsed later when the entry is placed on the canvas.
       */
      readonly assetId: string;
      readonly mime: string;
      readonly byteLength: number;
    };

function fitImportSize(
  width: number,
  height: number,
  maxWidth: number,
  maxHeight: number,
): { width: number; height: number } {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 1;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 1;
  const scale = Math.min(1, maxWidth / safeWidth, maxHeight / safeHeight);
  return { width: Math.max(1, safeWidth * scale), height: Math.max(1, safeHeight * scale) };
}

function scaleImportedNode(
  node: SceneNode,
  id: NodeId,
  rootId: NodeId,
  bounds: Rect,
  scale: number,
  translation: Vec2,
  rootIsGroup: boolean,
): SceneNode {
  const isRoot = id === rootId;
  const position = rootIsGroup && !isRoot
    ? {
        x: (node.position.x - bounds.x) * scale,
        y: (node.position.y - bounds.y) * scale,
      }
    : isRoot && rootIsGroup
      ? translation
      : {
          x: translation.x + (node.position.x - bounds.x) * scale,
          y: translation.y + (node.position.y - bounds.y) * scale,
        };
  const scaled: Record<string, unknown> = {
    position,
    size: { width: node.size.width * scale, height: node.size.height * scale },
  };
  if (node.type === 'text') {
    scaled.fontSize = node.fontSize * scale;
    scaled.letterSpacing = node.letterSpacing * scale;
  }
  if (node.strokes.length > 0) {
    scaled.strokes = node.strokes.map((stroke) => ({ ...stroke, width: stroke.width * scale }));
  }
  if (node.type === 'rect' || node.type === 'frame' || node.type === 'image') {
    scaled.cornerRadius = node.cornerRadius * scale;
    if (node.cornerRadii !== undefined) scaled.cornerRadii = node.cornerRadii.map((radius) => radius * scale);
  }
  if (node.type === 'path') {
    const scalePoint = (point: Vec2): Vec2 => ({ x: point.x * scale, y: point.y * scale });
    scaled.contours = node.contours.map((contour) => ({
      ...contour,
      points: contour.points.map((point) => ({
        ...point,
        x: point.x * scale,
        y: point.y * scale,
        ...(point.handleIn === undefined ? {} : { handleIn: scalePoint(point.handleIn) }),
        ...(point.handleOut === undefined ? {} : { handleOut: scalePoint(point.handleOut) }),
      })),
    }));
    scaled.points = node.points.map((point) => ({
      ...point,
      x: point.x * scale,
      y: point.y * scale,
      ...(point.handleIn === undefined ? {} : { handleIn: scalePoint(point.handleIn) }),
      ...(point.handleOut === undefined ? {} : { handleOut: scalePoint(point.handleOut) }),
    }));
    // Keep the compatibility mirror in sync with the canonical contours.
  }
  return { ...node, ...scaled } as SceneNode;
}

/**
 * Schedules one paint for the latest gesture state. A new state notification
 * cancels the older frame, while the returned cleanup is safe to run after a
 * newer frame has already been installed by a later effect.
 */
export function queueCoalescedPaint(
  pending: { current: number | null },
  schedule: (callback: () => void) => number,
  cancel: (handle: number) => void,
  paint: () => void,
): () => void {
  if (pending.current !== null) cancel(pending.current);
  let active = true;
  const handle = schedule(() => {
    if (!active || pending.current !== handle) return;
    active = false;
    pending.current = null;
    paint();
  });
  pending.current = handle;
  return () => {
    if (!active) return;
    active = false;
    if (pending.current === handle) {
      pending.current = null;
      cancel(handle);
    }
  };
}

/**
 * Static regions that can occlude a moving root while preserving the scene's
 * original sibling paint order. A selected child can be nested below several
 * ancestors, so this walks every ancestor level and includes siblings that
 * paint after the moving branch, not just direct siblings of the selection.
 *
 * The result is intentionally conservative: each sibling subtree contributes
 * its visual bounds, including descendant overflow. It is computed once per
 * move gesture and used only to decide whether the backdrop fast path is no
 * longer equivalent to a full scene render.
 */
export function dragBackdropStaticOccluders(
  nodes: NodeMap,
  movingIds: readonly NodeId[],
): Rect[] {
  const movingRoots = topLevelIds(nodes, movingIds);
  // Mark each moving root and its ancestor chain. If a sibling is a container
  // for another moving root, it is only partly static; that branch is handled
  // by the other root's own ancestor walk instead of becoming a false whole-
  // subtree occluder here.
  const movingBranchSet = new Set<NodeId>();
  for (const movingRootId of movingRoots) {
    let id: NodeId | null = movingRootId;
    while (id !== null) {
      movingBranchSet.add(id);
      id = nodes[id]?.parent ?? null;
    }
  }
  const seen = new Set<NodeId>();
  const boundsCache = new Map<NodeId, Rect | null>();
  const occluders: Rect[] = [];

  const subtreeBounds = (id: NodeId): Rect | null => {
    const cached = boundsCache.get(id);
    if (cached !== undefined || boundsCache.has(id)) return cached ?? null;
    const bounds = worldBoundsOfMany(nodes, descendantsOf(nodes, id, true));
    boundsCache.set(id, bounds);
    return bounds;
  };

  for (const movingRootId of movingRoots) {
    let branchId = movingRootId;
    let parentId = nodes[movingRootId]?.parent ?? null;
    while (parentId !== null) {
      const parent = nodes[parentId];
      if (parent === undefined) break;
      const branchIndex = parent.children.indexOf(branchId);
      if (branchIndex < 0) break;
      for (let index = branchIndex + 1; index < parent.children.length; index += 1) {
        const siblingId = parent.children[index];
        if (siblingId === undefined || movingBranchSet.has(siblingId) || seen.has(siblingId)) continue;
        seen.add(siblingId);
        const bounds = subtreeBounds(siblingId);
        if (bounds !== null) occluders.push(bounds);
      }
      branchId = parentId;
      parentId = parent.parent;
    }
  }

  return occluders;
}

/** True when the current moving bounds cross a cached higher static region. */
export function dragBackdropHasOrderOverlap(
  occluders: readonly Rect[],
  movingBounds: Rect | null,
): boolean {
  return movingBounds !== null && occluders.some((occluder) => intersects(occluder, movingBounds));
}

/** The pointer fields a gesture application needs, flattened out of the React event. */
export type GesturePointer = {
  altKey: boolean;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  clientX: number;
  clientY: number;
};

export type GestureFrameState = {
  frame: number | null;
  payload: GesturePointer | null;
};

/**
 * Ctrl/Cmd+Shift is the explicit Auto Layout drop override. Ctrl/Cmd already
 * disables snapping and Shift already latches an axis, but only their
 * combination changes the drop semantics; Alt remains reserved for duplicate.
 */
export function ignoreAutoLayoutModifier(event: Pick<GesturePointer, 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey'>): boolean {
  return !event.altKey && event.shiftKey && (event.ctrlKey || event.metaKey);
}

/**
 * v52.14 — gesture kinds that stream one store write per coalesced frame into
 * an open transaction. While one is live the stage pauses panel notifications
 * (store.beginPanelPause): a 1-photo drag writes ONE node per frame — far
 * below the ≥24-node bulk bar — and the shell/Inspector/TopBar re-rendered
 * for nothing on every commit. Camera-only gestures (pan) and pre-move
 * presses never pause: nothing they do is visible in a panel at drag speed.
 */
const PANEL_PAUSED_GESTURE_KINDS: ReadonlySet<Gesture['kind']> = new Set([
  'move',
  'resize-single',
  'corner-radius',
  'autolayout-handle',
  'resize-multi',
  'rotate',
  'rotate-multi',
  'line-endpoint',
  'path-node',
  'path-segment',
]);
/** v52.14: gestures that already began their panel pause (one per gesture). */
const panelPausedGestures = new WeakSet<object>();

function runPendingGesture(
  state: GestureFrameState,
  apply: (event: GesturePointer) => void,
): void {
  const payload = state.payload;
  state.payload = null;
  if (payload !== null) apply(payload);
}

/**
 * v44 performance: high-polling mice emit 120–1000+ pointer moves per second,
 * and every move used to run the full snap solve plus a store commit cycle
 * synchronously. This coalesces gesture input to at most ONE application per
 * animation frame, keeping only the latest event's payload. Pass
 * `coalesce: false` (tests, environments without rAF) to apply synchronously —
 * the legacy behaviour.
 */
export function queueGestureFrame(
  state: GestureFrameState,
  event: GesturePointer,
  apply: (event: GesturePointer) => void,
  coalesce: boolean,
): void {
  state.payload = event;
  if (state.frame !== null) return;
  if (coalesce && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    state.frame = window.requestAnimationFrame(() => {
      state.frame = null;
      runPendingGesture(state, apply);
    });
    return;
  }
  state.frame = null;
  runPendingGesture(state, apply);
}

/** Applies the pending gesture payload NOW (used before pointer-up commits). */
export function flushGestureFrame(
  state: GestureFrameState,
  apply: (event: GesturePointer) => void,
): void {
  if (
    state.frame !== null &&
    typeof window !== 'undefined' &&
    typeof window.cancelAnimationFrame === 'function'
  ) {
    window.cancelAnimationFrame(state.frame);
  }
  state.frame = null;
  runPendingGesture(state, apply);
}

/** Discards a scheduled gesture frame (new press, Escape, gesture teardown). */
export function dropGestureFrame(state: GestureFrameState): void {
  if (
    state.frame !== null &&
    typeof window !== 'undefined' &&
    typeof window.cancelAnimationFrame === 'function'
  ) {
    window.cancelAnimationFrame(state.frame);
  }
  state.frame = null;
  state.payload = null;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Image file could not be read as a data URL'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Image file could not be read'));
    reader.readAsDataURL(file);
  });
}

function dataUrlToBytes(src: string): Uint8Array<ArrayBuffer> {
  const match = /^data:([^;,]*)(;base64)?,([\s\S]*)$/i.exec(src);
  if (match === null) throw new Error('Image file could not be converted to bytes');
  if (match[2] === undefined) return new TextEncoder().encode(decodeURIComponent(match[3] ?? ''));
  const binary = globalThis.atob(match[3] ?? '');
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function readImageNaturalSize(src: string): Promise<{ width: number; height: number }> {
  const fallback = { width: 320, height: 200 };
  if (typeof Image === 'undefined') return Promise.resolve(fallback);
  return new Promise((resolve) => {
    const image = new Image();
    let settled = false;
    const finish = (width: number, height: number): void => {
      if (settled) return;
      settled = true;
      resolve(
        Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0
          ? { width, height }
          : fallback,
      );
    };
    image.onload = () => finish(image.naturalWidth || image.width, image.naturalHeight || image.height);
    image.onerror = () => finish(fallback.width, fallback.height);
    image.src = src;
    if (image.complete && (image.naturalWidth || image.width) > 0) {
      finish(image.naturalWidth || image.width, image.naturalHeight || image.height);
    }
  });
}

/**
 * Builds the contextual Smart Guide set for a drag/resize.
 *
 * This follows the useful part of Figma/XD's behaviour: the current artboard
 * is a global reference, while nearby objects are local references. It does
 * not scan the document or let a second artboard, a distant layer, or an
 * unrelated ancestor compete with the gesture.
 *
 * A nested object resolves through its parent chain to its owning artboard.
 * Immediate siblings are ordered first for contextual ties, then all visible
 * layers in that Artboard subtree are eligible. Moving ancestors, the active
 * subtree itself and enclosing backing surfaces are filtered by the solver.
 */
/**
 * v60.0: above this layer count in the active scope (artboard or pasteboard),
 * deep descendants inside unrelated nested Frames/Auto Layout containers are
 * pruned so dragging a top-level card on a dense screen never snags on
 * hundreds of buried icons or labels inside other cards. Immediate siblings,
 * ancestor-level peers, direct parent, and the owning artboard remain active.
 */
const DENSE_HIERARCHY_THRESHOLD = 40;

export function smartGuideCandidateIds(
  nodes: NodeMap,
  movingIds: readonly NodeId[],
  artboards: readonly NodeId[],
): NodeId[] {
  const artboardSet = new Set(artboards);
  const owners = new Set<NodeId>();
  const parents = new Set<NodeId>();
  const movingMembers = new Set<NodeId>();
  const movingAncestors = new Set<NodeId>();
  const candidates = new Set<NodeId>();
  const deferredSmall = new Set<NodeId>();

  for (const id of movingIds) {
    for (const member of descendantsOf(nodes, id, true)) movingMembers.add(member);
    for (const ancestor of ancestorsOf(nodes, id)) movingAncestors.add(ancestor);

    let parentId = nodes[id]?.parent ?? null;
    if (parentId !== null) parents.add(parentId);
    while (parentId !== null) {
      if (artboardSet.has(parentId)) {
        owners.add(parentId);
        break;
      }
      parentId = nodes[parentId]?.parent ?? null;
    }
  }

  // A multi-artboard move has no single contextual coordinate system. Do not
  // let a sibling from Artboard A compete with a sibling from Artboard B.
  if (owners.size > 1) return [];
  const owner = owners.size === 1 ? ([...owners][0] ?? null) : null;

  const addCandidate = (id: NodeId): void => {
    if (id === owner || movingMembers.has(id) || movingAncestors.has(id)) return;
    const node = nodes[id];
    if (node === undefined || node.parent === null || node.type === 'group') return;
    // Small ellipses are valid anchors now: status dots, browser chrome and
    // icon bullets must be alignable too. Defer them only for deterministic
    // tie-breaking so a larger layout object wins an exact tie first.
    if (node.type === 'ellipse' && node.size.width < 24 && node.size.height < 24) {
      deferredSmall.add(id);
    } else {
      candidates.add(id);
    }
  };

  /**
   * Adds direct children of `containerId`, descending transparently through
   * `group` wrappers (which are logical groupings, not layout boundaries)
   * without descending into unrelated nested `frame` subtrees.
   */
  const addShallowChildren = (containerId: NodeId): void => {
    const container = nodes[containerId];
    if (container === undefined) return;
    for (const childId of container.children) {
      if (movingMembers.has(childId)) continue;
      const child = nodes[childId];
      if (child === undefined) continue;
      if (child.type === 'group') {
        addShallowChildren(childId);
      } else {
        addCandidate(childId);
      }
    }
  };

  if (owner === null) {
    // Pasteboard scope: compute artboard descendants once in O(artboard nodes)
    // instead of walking `ancestorsOf` for every node in the document.
    const artboardDescendants = new Set<NodeId>();
    for (const abId of artboards) {
      for (const descId of descendantsOf(nodes, abId)) artboardDescendants.add(descId);
    }
    const pasteboardIds: NodeId[] = [];
    let rootId: NodeId | null = null;
    for (const id of Object.keys(nodes) as NodeId[]) {
      const node = nodes[id];
      if (node === undefined) continue;
      if (node.parent === null) {
        rootId = id;
        continue;
      }
      if (artboardSet.has(id)) {
        candidates.add(id);
        continue;
      }
      if (artboardDescendants.has(id)) continue;
      pasteboardIds.push(id);
    }
    // Direct pasteboard parent container stays a Figma-style frame reference.
    for (const parentId of parents) {
      const parent = nodes[parentId];
      if (parent === undefined || parent.parent === null) continue;
      if (parent.type === 'group' || movingMembers.has(parentId)) continue;
      candidates.add(parentId);
    }
    if (pasteboardIds.length <= DENSE_HIERARCHY_THRESHOLD) {
      for (const id of pasteboardIds) addCandidate(id);
    } else {
      for (const parentId of parents) {
        if (nodes[parentId] !== undefined) addShallowChildren(parentId);
        for (const ancestorId of ancestorsOf(nodes, parentId)) {
          if (nodes[ancestorId] !== undefined) addShallowChildren(ancestorId);
        }
      }
      if (rootId !== null) addShallowChildren(rootId);
    }
    for (const id of deferredSmall) candidates.add(id);
    return [...candidates];
  }
  candidates.add(owner);

  // v53.3: the DIRECT parent of the moving roots (e.g. an Auto Layout
  // container) is a Figma-style guide reference alongside the owning
  // artboard — centre-to-centre and flush edges. Only the immediate parent;
  // grandparents and groups still never guide. The solver gives these ids
  // the frame-like anchor contract.
  for (const parentId of parents) {
    if (parentId === owner) continue;
    const parent = nodes[parentId];
    if (parent === undefined || parent.parent === null) continue;
    if (parent.type === 'group' || movingMembers.has(parentId)) continue;
    candidates.add(parentId);
  }

  // Keep immediate siblings first for contextual, stable ordering.
  for (const parentId of parents) {
    const parent = nodes[parentId];
    if (parent === undefined || parent.parent === null) continue;
    addShallowChildren(parentId);
  }

  const ownerDescendants = descendantsOf(nodes, owner);
  if (ownerDescendants.length <= DENSE_HIERARCHY_THRESHOLD) {
    // Small/moderate artboards keep every visible layer eligible (matching
    // existing fine-grained nesting behaviour).
    for (const descendantId of ownerDescendants) addCandidate(descendantId);
  } else {
    // v60.0 dense artboard pruning: walk ancestor containers along the moving
    // branch up to the owning artboard and include their shallow children
    // (skipping buried leaves inside unrelated nested Frames/Auto Layout cards).
    for (const parentId of parents) {
      let cur = nodes[parentId]?.parent ?? null;
      while (cur !== null) {
        addShallowChildren(cur);
        if (cur === owner) break;
        cur = nodes[cur]?.parent ?? null;
      }
    }
    addShallowChildren(owner);
  }

  for (const id of deferredSmall) candidates.add(id);
  return [...candidates];
}

type PressGesture = {
  readonly kind: 'press';
  readonly downClient: { x: number; y: number };
  readonly downWorld: Vec2;
  readonly hitId: NodeId;
  readonly moveSet: readonly NodeId[];
  readonly additive: boolean;
  readonly shiftKey: boolean;
  readonly deepKey: boolean;
  /** Selection snapshot at press time — the bare-click release resolves
   * climb/descend against it (Figma hierarchy), never against the
   * press-time selection change. */
  readonly downSelection: readonly NodeId[];
  /**
   * True when the deep-selection override redirected the grab from the
   * topmost hit to the lone covered selection (so a DRAG moves the covered
   * layer). A click that never moved must still select what the user aimed
   * at — the layer above — instead of silently keeping the covered one.
   */
  readonly redirected: boolean;
  /** The raw topmost hit under the pointer at press time. */
  readonly topHitId: NodeId;
};

type PanGesture = {
  readonly kind: 'pan';
  lastX: number;
  lastY: number;
};

type MarqueeGesture = {
  readonly kind: 'marquee';
  readonly anchor: Vec2;
  readonly downClient: { x: number; y: number };
  /** A bare click on this node (an Artboard) selects it instead of marqueeing. */
  readonly clickSelectId: NodeId | null;
  readonly additive: boolean;
  /** Selection at marquee start so Shift+Marquee merges instead of wiping. */
  readonly baseSelection: readonly NodeId[];
};

type CreateGesture = {
  readonly kind: 'create';
  readonly shape: CreateShape;
  readonly anchorWorld: Vec2;
  readonly downClient: { x: number; y: number };
  readonly parentId: NodeId;
  /** Selection at press time: a text tool click clears it before stamping. */
  readonly hadSelection: boolean;
  /** True when the press-time selection included a text layer (prevents accidental stacked texts on click-away). */
  readonly selectedWasText: boolean;
  /** Cached candidate ids scoped to the creation parent's artboard/pasteboard. */
  guideCandidateIds?: readonly NodeId[] | null;
  /** v60.0: cached spatially indexed snap context for the entire draw gesture. */
  snapContext?: SnapMoveContext | null;
  /** Hysteresis state across pointermove events while drawing a shape or line. */
  snapKeys?: { x?: SnapMatchKey; y?: SnapMatchKey };
};

type PenSession = PenDraftSession;

type MoveGesture = {
  readonly kind: 'move';
  readonly startWorld: Vec2;
  /** Press-time visual bounds: snap deltas are always relative to this box. */
  readonly movingBounds: Rect | null;
  /** Press-time originals: ids resolved at activation, never mutated. */
  readonly sources: ReadonlyMap<NodeId, Vec2>;
  /** Live move targets — the originals, or their copies while Alt is held. */
  targets: Map<NodeId, Vec2>;
  copies: NodeId[];
  /** Drop target is UI state during the gesture, resolved on each move. */
  targetArtboardId: NodeId | null;
  /** Shift-latched axis: derived once per Shift press, held until release. */
  axisLock: 'x' | 'y' | null;
  /** Driving snap matches from the previous event (hysteresis state). */
  snapKeys: { x?: SnapMatchKey; y?: SnapMatchKey };
  /**
   * v52.8: the stationary snap inputs are invariant for the whole gesture, so
   * they are computed once here instead of on every pointer event. The v52.7
   * on-device Extreme report measured drag at p50 26.4 ms on a 245-layer
   * project vs 8.9 ms clean — the per-event walk of every node
   * (smartGuideCandidateIds + candidatesFor) was the difference. Nulled by the
   * Alt-duplicate toggle (the moving set changes) and rebuilt lazily.
   */
  guideCandidateIds: NodeId[] | null;
  guideArtboardIds: NodeId[] | null;
  snapContext: SnapMoveContext | null;
  /** Cached stationary regions painted after the moving roots. */
  backdropStaticOccluders: Rect[] | null;
  /** Latched after overlap so one gesture never switches render pipelines. */
  backdropOrderUnsafe: boolean;
  /** Live Auto Layout drop/reorder target resolved on each move (UI state). */
  autoLayoutDrop: AutoLayoutDropIndicator | null;
};

type ScaleExtraSnapshot = {
  readonly position: Vec2;
  readonly size: { width: number; height: number };
  readonly fontSize?: number;
  readonly letterSpacing?: number;
  readonly paragraphSpacing?: number;
  readonly strokes?: readonly Stroke[];
  readonly cornerRadii?: CornerRadii;
  readonly effects?: NodeEffects;
  readonly padding?: LayoutPadding;
  readonly itemSpacing?: number;
  readonly counterAxisSpacing?: number;
  readonly contours?: readonly PathContour[];
};

type ResizeSingleGesture = {
  readonly kind: 'resize-single';
  readonly id: NodeId;
  readonly handle: ResizeHandle;
  readonly mode: 'select' | 'scale';
  readonly origin: ResizeOrigin;
  readonly originAutoSize?: TextAutoSize;
  readonly originFontSize?: number;
  readonly originLetterSpacing?: number;
  readonly originParagraphSpacing?: number;
  readonly originStrokes?: readonly Stroke[];
  readonly originCornerRadii?: CornerRadii;
  readonly originEffects?: NodeEffects;
  readonly originPadding?: LayoutPadding;
  readonly originItemSpacing?: number;
  readonly originCounterAxisSpacing?: number;
  readonly descendantSnapshots?: ReadonlyMap<NodeId, ScaleExtraSnapshot>;
  readonly contours0?: readonly PathContour[];
  /** Locked-node drags skip the transaction entirely (history stays clean). */
  readonly active: boolean;
  /** Cached contextual candidates for the whole resize gesture. */
  guideCandidateIds?: readonly NodeId[] | null;
  /** v60.0: cached spatially indexed resize snap context for the gesture. */
  resizeSnapContext?: SnapResizeContext | null;
  /** Sticky resize hysteresis keys per axis. */
  snapKeys?: { width?: ResizeMatchKey; height?: ResizeMatchKey };
};

type CornerRadiusGesture = {
  readonly kind: 'corner-radius';
  readonly id: NodeId;
  /** Which corner's handle the drag grabbed (uniform boxes always use 1=tr). */
  readonly corner: CornerIndex;
  /** Radius of the grabbed corner at press time: drag deltas apply to it. */
  readonly startRadius: number;
  /** Pointer inset at press time (local units): zero-delta reference. */
  readonly startInset: number;
  /** Locked-node drags skip the transaction entirely (history stays clean). */
  readonly active: boolean;
};

type ResizeMultiGesture = {
  readonly kind: 'resize-multi';
  readonly handle: ResizeHandle;
  readonly mode: 'select' | 'scale';
  /** Press-time Oriented Bounding Box (0° or rotated). */
  readonly obb0: OrientedBox;
  readonly leaves: readonly NodeId[];
  readonly snapshots: ReadonlyMap<NodeId, ObbLeafSnapshot>;
  readonly scaleExtras?: ReadonlyMap<NodeId, ScaleExtraSnapshot>;
  /** Cached contextual candidates for the multi-resize gesture. */
  guideCandidateIds?: readonly NodeId[] | null;
  /** Sticky resize hysteresis keys per axis. */
  snapKeys?: { width?: ResizeMatchKey; height?: ResizeMatchKey };
};

type RotateGesture = {
  readonly kind: 'rotate';
  readonly id: NodeId;
  /** Locked-node drags skip the transaction entirely (history stays clean). */
  readonly active: boolean;
  /** Press-time world center so Auto Layout reflow never oscillates the rotation pivot. */
  readonly pressCenter?: Vec2;
  /** When initiated from a Figma corner-outside zone, tracks delta from press. */
  readonly fromCorner?: boolean;
  readonly startRotation?: number;
  readonly pressCursor?: Vec2;
};

type RotateMultiGesture = {
  readonly kind: 'rotate-multi';
  /** Common pivot: the press-time OBB centre, never mutated. */
  readonly pivot: Vec2;
  /** Press-time OBB: rotates rigidly with the selection during the drag. */
  readonly obb0: OrientedBox;
  readonly pressCursor: Vec2;
  readonly roots: readonly NodeId[];
  readonly snapshots: ReadonlyMap<NodeId, { center: Vec2; angle: number }>;
};

type LineEndpointGesture = {
  readonly kind: 'line-endpoint';
  readonly id: NodeId;
  readonly endpoint: LineEndpoint;
  /** Press-time anchor, centre and stroke width, in the parent's space. */
  readonly drag: LineEndpointDrag;
  /** Locked-node drags skip the transaction entirely (history stays clean). */
  readonly active: boolean;
  /** Cached contextual candidates for the endpoint drag. */
  guideCandidateIds?: readonly NodeId[] | null;
  /** v60.0: cached spatially indexed snap context for the endpoint drag. */
  snapContext?: SnapMoveContext | null;
};

type PathNodeGesture = {
  readonly kind: 'path-node';
  readonly id: NodeId;
  readonly contourIndex: number;
  readonly index: number;
  readonly handleKind: PathHandleKind;
  /** Stationary smart-guide candidates captured at pointer-down. */
  readonly guideCandidateIds: readonly NodeId[];
  /** v60.0: lazily cached spatially indexed snap context for the vertex drag. */
  snapContext?: SnapMoveContext | null;
  /** Locked-node drags skip the transaction entirely (history stays clean). */
  readonly active: boolean;
};

/**
 * v52.3 — press on a segment BODY while node-editing. The two-phase insert
 * contract (the user's proposal, and Figma's model): a bare click CONFIRMS
 * and places the anchor at the press point (`insertAnchorAtSegment`), and
 * the newly placed anchor is auto-selected so the very next press+drag on
 * it moves that point and shapes the edge (the existing `path-node`
 * gesture). Dragging the segment body itself is INERT: v39–v52.2 used to
 * bend the edge through the cursor the instant the pointer moved, which
 * read as "the whole shape is being dragged" — and whenever the bulge
 * escaped the old frame on the min sides the selection frame visibly slid
 * up/left with it (the retest report). Anchors, handles, insert and delete
 * are unaffected.
 */
type PathSegmentGesture = {
  readonly kind: 'path-segment';
  readonly id: NodeId;
  readonly contourIndex: number;
  readonly segmentIndex: number;
  readonly active: boolean;
  /** Where the press landed on the curve — the insert point for a bare click. */
  readonly pressHit: PathSegmentHit;
  /** Target contour points at press: the base the insert splices into. */
  readonly pressPoints: readonly PathPoint[];
  readonly closed: boolean;
  /** Press position in screen px — travel below MOVE_THRESHOLD_PX is a click. */
  readonly downClient: Vec2;
};

type PenDragGesture = {
  readonly kind: 'pen-drag';
  readonly closing: boolean;
  readonly downClient: Vec2;
  readonly anchorWorld: Vec2;
  dragged: boolean;
};

type AutoLayoutHandleGesture = {
  readonly kind: 'autolayout-handle';
  readonly frameId: NodeId;
  readonly handle: AutoLayoutHandle;
  readonly startWorld: Vec2;
  readonly startItemSpacing: number;
  readonly startCounterSpacing: number;
  readonly startPadding: LayoutPadding;
  readonly active: boolean;
};

type PrototypeWireGesture = {
  readonly kind: 'prototype-wire';
  readonly sourceNodeId: NodeId;
  readonly sourceFrameId: NodeId | null;
  readonly rewireInteractionId?: string | undefined;
};

type FoldLineGesture = {
  readonly kind: 'fold-line';
  readonly artboardId: NodeId;
  readonly artboardTopY: number;
  readonly artboardHeight: number;
  readonly startViewportHeight: number;
  currentViewportHeight: number;
};

type MotionPathAnchorGesture = {
  readonly kind: 'motion-path-anchor';
  readonly nodeId: NodeId;
  readonly timeMs: number;
  readonly startWorld: Vec2;
  readonly startLocalX: number;
  readonly startLocalY: number;
  lastLocalX: number;
  lastLocalY: number;
};

type Gesture =
  | PressGesture
  | PanGesture
  | MarqueeGesture
  | MoveGesture
  | ResizeSingleGesture
  | CornerRadiusGesture
  | AutoLayoutHandleGesture
  | ResizeMultiGesture
  | RotateGesture
  | RotateMultiGesture
  | LineEndpointGesture
  | PathNodeGesture
  | PathSegmentGesture
  | PenDragGesture
  | CreateGesture
  | PrototypeWireGesture
  | FoldLineGesture
  | MotionPathAnchorGesture;

export interface PenHistoryBridge {
  readonly undo: () => boolean;
  readonly redo: () => boolean;
  readonly canUndo: () => boolean;
  readonly canRedo: () => boolean;
  /** Resolves a pending draft for Save: commit if valid, cancel if not. */
  readonly resolve: () => boolean;
}

export interface CanvasStageHandle {
  /** Opens the native image picker while preserving the File-menu click gesture. */
  readonly openImagePicker: () => void;
  /** Zooms around the visible canvas centre, not the document origin. */
  readonly zoomAtViewportCenter: (factor: number) => void;
  /** v38: absolute zoom (View menu "Zoom to 100%"), still viewport-centred. */
  readonly zoomToViewportCenter: (zoom: number) => void;
  /** v38: frames every artboard (View menu "Zoom to fit") — the same fit the
   *  canvas corner button and the per-document mount effect use. */
  readonly fitArtboards: () => void;
  /** v39: Figma's Shift+2 — frames the current selection (no-op when empty). */
  readonly zoomToSelection: () => void;
  /** v65.0: frames an arbitrary world rect (e.g. newly spawned/duplicated artboard). */
  readonly focusRect: (bounds: Rect, options?: { readonly animate?: boolean }) => void;
  /**
   * v47: places Assets-library entries onto the canvas — the viewport centre
   * when `atWorld` is omitted (panel button / double-click), the exact world
   * point for a panel drag released over the stage.
   */
  readonly placeAssets: (assetIds: readonly string[], atWorld?: Vec2) => void;
}

export interface CanvasStageProps {
  readonly store: DocumentStore;
  readonly camera: Camera;
  readonly onCameraChange: (camera: Camera) => void;
  readonly artboards: readonly NodeId[];
  /**
   * Bumped by the shell whenever the document itself is swapped (load /
   * new document). The once-per-document fit-all-artboards effect keys on
   * this token instead of the artboards array, so a duplicate, paste or
   * undo that merely adds an artboard can never yank the user's camera.
   */
  readonly fitToken: number;
  readonly tool: Tool;
  readonly onToolChange: (tool: Tool) => void;
  /** v36.8: lifted to the shell so keyboard shortcuts can arm a kind too. */
  readonly shapeKind: ShapeKind;
  readonly onShapeKindChange: (kind: ShapeKind) => void;
  /** v65.0: inserts a ready-sized device/artboard frame from the Toolbar flyout. */
  readonly onInsertFramePreset?: (preset: FramePreset) => void;
  readonly selection: readonly NodeId[];
  readonly onSelectionChange: (selection: NodeId[]) => void;
  readonly dragCancelRef: React.MutableRefObject<(() => boolean) | null>;
  readonly penHistoryRef: React.MutableRefObject<PenHistoryBridge | null>;
  readonly onPenHistoryChange: () => void;
  readonly editingId: NodeId | null;
  readonly onEditingChange: (id: NodeId | null) => void;
  /** Document history actions used by the inline text editor. */
  readonly onUndo: () => boolean;
  readonly onRedo: () => boolean;
  /** Whether the shell holds clipboard content (enables the menu's Paste). */
  readonly canPaste?: boolean;
  /** Dispatches the canvas context menu's commands to the shell. */
  readonly onContextCommand?: (command: CanvasContextCommand, worldPoint?: Vec2) => void;
  /**
   * v47: fired once a bulk import finished filling the Assets library — the
   * shell auto-switches the left panel to the Assets tab so the user sees
   * where the files went.
   */
  readonly onBulkImportToLibrary?: () => void;
  /** Creates an ordinary Auto Layout frame preset from the Insert shelf. */
  readonly onInsertPresetDrop?: (
    preset: InsertPresetId,
    atWorld: Vec2,
    insertIndex?: number,
    targetParentId?: NodeId,
  ) => void;
  /** v55.0: Prototype mode — renders flow badges, Bézier wires, and draggable `+` ports. */
  readonly prototypeMode?: boolean;
  readonly selectedInteractionId?: string | null;
  readonly onSelectInteraction?: (interactionId: string | null) => void;
  readonly onPlayFlow?: (flowId?: string) => void;
  /** v57.0: ephemeral interpolated NodeMap while scrubbing/playing the Keyframe Motion Timeline. */
  readonly renderNodesOverride?: NodeMap | undefined;
  /** Live EcoMotion evaluation config evaluated against CanvasStage's unpaused 60fps doc.nodes. */
  readonly ecoMotionLiveEval?:
    | {
        readonly rootId: NodeId;
        readonly clipId: string | undefined;
        readonly track: MotionTrackKind;
        readonly timeMs: number;
        readonly isPlaying: boolean;
        readonly playAll?: boolean;
      }
    | undefined;
  /** v66.0-P3: allow full canvas creation, selection, and dragging while displaying an EcoMotion frame. */
  readonly allowEditDuringOverride?: boolean | undefined;
  /** v57.1: active animated component being edited — enables 1-click inner-layer selection. */
  readonly activeMotionNodeId?: NodeId | null | undefined;
  /** v57.1: bumped on keyframe switch/play/scrub to cleanly exit Node Edit & inline text edit. */
  readonly motionResetToken?: number | undefined;
  /** v57.1: called when clicking canvas during motion preview so preview exits before editing. */
  readonly onMotionCanvasInteract?: (() => void) | undefined;
  /** v60.0: user toggle for Smart Guides (Ctrl/Cmd temporarily inverts during any drag). */
  readonly smartGuidesEnabled?: boolean | undefined;
  /** EcoMotion: live motion trajectory paths with velocity dots & draggable keyframe anchors. */
  readonly motionPathOverlay?: readonly MotionPathOverlaySample[] | undefined;
  readonly onDragMotionPathAnchor?:
    | ((
        nodeId: NodeId,
        timeMs: number,
        nextLocalX: number,
        nextLocalY: number,
        phase: 'start' | 'move' | 'end',
      ) => void)
    | undefined;
  /** EcoMotion: optional onion-skin previous/next pose ghosts on canvas. */
  readonly onionSkinGhosts?: readonly OnionSkinGhostBox[] | undefined;
  /** v68.1: imperative 60Hz playback clock that repaints canvas directly with zero React state churn. */
  readonly playbackClock?: MotionPlaybackClock | undefined;
  /** v68.1: whether onion-skin ghosts should also compute live during zero-React playback. */
  readonly showOnionSkin?: boolean | undefined;
  /** Tool rail orientation: horizontal in Design, slim vertical left rail in EcoMotion. */
  readonly toolbarOrientation?: 'horizontal' | 'vertical' | undefined;
  /** Subtle architectural stage grid overlay (used in EcoMotion workspace). */
  readonly showStageGrid?: boolean | undefined;
  readonly onToggleStageGrid?: (() => void) | undefined;
  /** EcoMotion workspace context for dedicated right-click menu. */
  readonly ecoMotionContext?:
    | {
        readonly hasActiveClip: boolean;
        readonly hasLayerAnimation: boolean;
        readonly canSaveMotionAsset?: boolean;
        readonly isSavedMotionAsset?: boolean;
      }
    | undefined;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Convert a world-space translation into the selected node's parent space. */
function parentSpaceDelta(nodes: NodeMap, id: NodeId, worldDelta: Vec2): Vec2 {
  const inverse = invert(parentWorldMatrix(nodes, id));
  return inverse === null ? worldDelta : applyToVector(inverse, worldDelta);
}

function normalizeAngle(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

function isCreateTool(
  tool: Tool,
): tool is 'rectangle' | 'ellipse' | 'shape' | 'line' | 'frame' | 'text' {
  return (
    tool === 'rectangle' ||
    tool === 'ellipse' ||
    // v36.7: the Shapes flyout tool draws the active parametric kind.
    tool === 'shape' ||
    tool === 'line' ||
    tool === 'frame' ||
    tool === 'text'
  );
}

function normalizeRect(from: Vec2, to: Vec2): { x: number; y: number; width: number; height: number } {
  return {
    x: Math.min(from.x, to.x),
    y: Math.min(from.y, to.y),
    width: Math.abs(to.x - from.x),
    height: Math.abs(to.y - from.y),
  };
}

interface TextFitSource {
  readonly text: string;
  readonly autoSize: TextAutoSize;
  readonly fontFamily: string;
  readonly fontWeight: number;
  readonly fontStyle?: import('../engine').TextFontStyle | undefined;
  readonly lineHeight: number;
  readonly paragraphSpacing?: number | undefined;
  readonly textTransform?: import('../engine').TextTransform | undefined;
  readonly verticalAlign?: import('../engine').TextVerticalAlign | undefined;
  readonly verticalTrim?: TextVerticalTrim | undefined;
  readonly textDirection?: import('../engine').TextDirection | undefined;
}

/**
 * Unified text layout fit at a candidate box width, font size, tracking, and
 * paragraph spacing — shared by single and multi resize so the bounding box
 * always agrees 1:1 with the painter, inline editor, and SVG exporter.
 */
function fittedTextBox(
  node: TextFitSource,
  width: number,
  fontSize: number,
  letterSpacing: number,
  paragraphSpacing?: number,
): { readonly width: number; readonly height: number } {
  const measure = createTextMeasure({
    fontFamily: node.fontFamily,
    fontSize,
    fontWeight: node.fontWeight,
    fontStyle: node.fontStyle,
    letterSpacing,
  });
  const fontMetrics = measureTextFontMetrics({
    fontFamily: node.fontFamily,
    fontSize,
    fontWeight: node.fontWeight,
    fontStyle: node.fontStyle,
  });
  const laid = layoutText({
    text: node.text,
    fontSize,
    lineHeight: node.lineHeight,
    autoSize: node.autoSize,
    boxSize: { width, height: 1 },
    measure,
    fontMetrics,
    letterSpacing,
    paragraphSpacing: paragraphSpacing ?? node.paragraphSpacing,
    textTransform: node.textTransform,
    verticalAlign: node.verticalAlign,
    verticalTrim: node.verticalTrim,
    textDirection: node.textDirection,
  });
  return laid.fittedSize;
}

function scaleEffectsUniformly(
  effects: NodeEffects | undefined,
  ratio: number,
): NodeEffects | undefined {
  if (effects === undefined) return undefined;
  const r = Math.max(0.01, ratio);
  return {
    ...(effects.dropShadow === undefined
      ? {}
      : {
          dropShadow: {
            ...effects.dropShadow,
            x: round3(effects.dropShadow.x * r),
            y: round3(effects.dropShadow.y * r),
            blur: round3(Math.max(0, effects.dropShadow.blur * r)),
          },
        }),
    ...(effects.layerBlur === undefined
      ? {}
      : {
          layerBlur: {
            ...effects.layerBlur,
            radius: round3(Math.max(0, effects.layerBlur.radius * r)),
          },
        }),
    ...(effects.backgroundBlur === undefined
      ? {}
      : {
          backgroundBlur: {
            ...effects.backgroundBlur,
            radius: round3(Math.max(0, effects.backgroundBlur.radius * r)),
          },
        }),
  };
}

export const CanvasStage = forwardRef<CanvasStageHandle, CanvasStageProps>(function CanvasStage(
  {
    store,
    camera,
    onCameraChange,
    artboards,
    fitToken,
    tool,
    onToolChange,
    shapeKind,
    onShapeKindChange,
    onInsertFramePreset,
    selection,
    onSelectionChange,
    dragCancelRef,
    penHistoryRef,
    onPenHistoryChange,
    editingId,
    onEditingChange,
    onUndo,
    onRedo,
    canPaste = false,
    onContextCommand,
    onBulkImportToLibrary,
    onInsertPresetDrop,
    prototypeMode = false,
    selectedInteractionId = null,
    onSelectInteraction,
    onPlayFlow,
    renderNodesOverride,
    ecoMotionLiveEval,
    allowEditDuringOverride = false,
    activeMotionNodeId = null,
    motionResetToken = 0,
    onMotionCanvasInteract,
    smartGuidesEnabled = true,
    motionPathOverlay,
    onDragMotionPathAnchor,
    onionSkinGhosts,
    playbackClock,
    showOnionSkin = false,
    toolbarOrientation = 'horizontal',
    showStageGrid = false,
    onToggleStageGrid,
    ecoMotionContext,
  },
  ref,
) {
  const { ie: imageEditorCopy } = useImageEditorI18n();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const [prototypeWireDraft, setPrototypeWireDraft] = useState<PrototypeWireDraft | null>(null);
  const [hoveredFoldArtboardId, setHoveredFoldArtboardId] = useState<NodeId | null>(null);
  const [foldDragPreview, setFoldDragPreview] = useState<{
    readonly artboardId: NodeId;
    readonly height: number;
  } | null>(null);
  const prototypeWireTargetRef = useRef<NodeId | null>(null);
  /** v44: coalesced gesture input — the latest pointer payload plus its frame. */
  const gestureFrameStateRef = useRef<GestureFrameState>({ frame: null, payload: null });
  /** v44: delegate-ref to the freshest gesture application (re-read per frame). */
  const applyGestureRef = useRef<(event: GesturePointer) => void>(() => {});
  /** One pending paint at most while a pointer gesture is streaming. */
  const paintFrameRef = useRef<number | null>(null);
  /**
   * v52.14 — drag backdrop snapshot. During a move gesture the static scene
   * (everything except the moving subtrees) cannot change, yet every frame
   * re-rendered all of it — ~186 image blits per drag frame on the Extreme
   * scene, measured at 26-33 ms p50 on the iGPU (v52.13 on-device runs) vs
   * 10-13 ms before the session's caches grew. Instead the first drag frame
   * captures scene-minus-moving into this grow-only scratch canvas; every
   * later frame blits it once and renders only the moving subtrees on top.
   * `key` guards the capture against camera/viewport/pixel-ratio/asset changes.
   */
  const dragBackdropRef = useRef<{ canvas: HTMLCanvasElement; key: string } | null>(null);
  /**
   * v52.19: the Gesture object of the backdrop's capture. Every pointerdown
   * builds a fresh Gesture, so a mismatch forces one fresh capture per drag —
   * a backdrop from an EARLIER drag must never survive into the next one
   * (edits between drags — moves, deletes, undo — do not change the camera,
   * the canvas size, or assetVersion, so the old key would have matched and
   * blitted a stale scene minus its own moving set).
   */
  const dragBackdropGestureRef = useRef<unknown>(null);
  /** v52.19: bumped whenever a new move gesture forces a fresh capture. */
  const dragBackdropSerialRef = useRef(0);
  /** v68.1: Z-order-safe static scene backdrop cached once per EcoMotion playback session. */
  const playbackBackdropRef = useRef<{
    canvas: HTMLCanvasElement;
    key: string;
    orderUnsafe: boolean;
  } | null>(null);
  /**
   * Static scene backing cache for idle/overlay-only repaints (selection clicks,
   * hover highlights, marquee boxes, smart guides, path handle selection).
   * Invalidates immediately on any node, variable, asset, camera, editingId,
   * background, DPR, or canvas-size change.
   */
  const staticSceneCacheRef = useRef<{
    canvas: HTMLCanvasElement;
    key: string;
    nodes: NodeMap;
    variables: unknown;
  } | null>(null);
  const sceneDocVersionRef = useRef(0);
  /** v68.1: latest imperative 60Hz playback frame evaluated outside React state. */
  const livePlaybackFrameRef = useRef<{
    readonly nodes: NodeMap;
    readonly onionGhosts?: readonly OnionSkinGhostBox[];
  } | null>(null);
  /** v46: timestamp of the last huge-selection drag paint — anchors the
      BIG_DRAG_PAINT_INTERVAL_MS throttle so cancellations cannot starve it. */
  const bigDragPaintClockRef = useRef(0);
  /** The latest paint closure, so a canvas RESIZE can repaint. Assigning
      canvas.width wipes the bitmap, and resizes happen OUTSIDE the paint
      effect's dependency list — v29 shipped floating panels whose margins
      appear/disappear per theme, so switching themes resized the stage,
      cleared the canvas and the artboard stayed gone until the next pointer
      event. The resize observer repaints through this ref instead. */
  const paintRef = useRef<(() => void) | null>(null);
  // True once the pointer moves mid-gesture: a press without movement never
  // mutates, so clicking near a selected handle can't snap the box.
  const movedRef = useRef(false);
  // v52: sticky per-gesture flip marker. Once a resize drag crosses the
  // opposite edge, EVERY later frame of that gesture maps the origin
  // contours absolutely (mirror follows the live sign) — crossing back
  // un-mirrors instead of leaving scaled-up sliver mush behind.
  const resizeFlipSessionRef = useRef(false);
  const editTxnRef = useRef(false);
  /** Text node the T tool just stamped: still empty at session end, it goes. */
  const createdTextRef = useRef<NodeId | null>(null);
  /** Keeps a fresh text creation and its first editing session in one history entry. */
  const createdTextTransactionRef = useRef(false);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  useImperativeHandle(
    ref,
    () => ({
      openImagePicker: () => imageInputRef.current?.click(),
      zoomAtViewportCenter: (factor: number) => {
        const rect = canvasRef.current?.getBoundingClientRect();
        if (rect === undefined || rect.width <= 0 || rect.height <= 0) return;
        onCameraChange(
          zoomAt(
            camera,
            { x: rect.width / 2, y: rect.height / 2 },
            factor,
            MIN_ZOOM,
            MAX_ZOOM,
          ),
        );
      },
      zoomToViewportCenter: (zoom: number) => zoomAbsoluteRef.current(zoom),
      fitArtboards: () => fitArtboardsRef.current(),
      zoomToSelection: () => zoomToSelectionRef.current(),
      focusRect: (bounds: Rect, options?: { readonly animate?: boolean }) =>
        focusRectRef.current(bounds, options),
      placeAssets: (assetIds, atWorld) => placeAssetsRef.current(assetIds, atWorld),
    }),
    [camera, onCameraChange],
  );
  // v38: latest-ref bridges so the imperative handle (whose factory only
  // re-runs when camera changes) always calls THIS render's zoomFit /
  // zoomAbsolute closures — never a stale artboard or node snapshot.
  const fitArtboardsRef = useRef<() => void>(() => {});
  const zoomAbsoluteRef = useRef<(zoom: number) => void>(() => {});
  const zoomToSelectionRef = useRef<() => void>(() => {});
  const focusRectRef = useRef<(bounds: Rect, options?: { readonly animate?: boolean }) => void>(
    () => {},
  );
  const focusGlideRafRef = useRef<number | null>(null);
  const cancelFocusGlide = (): void => {
    if (focusGlideRafRef.current !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(focusGlideRafRef.current);
      focusGlideRafRef.current = null;
    }
  };
  const cancelFocusGlideRef = useRef(cancelFocusGlide);
  cancelFocusGlideRef.current = cancelFocusGlide;
  /** v47: latest-ref for library placements — see the handle bridge below. */
  const placeAssetsRef = useRef<(assetIds: readonly string[], atWorld?: Vec2) => void>(() => {});
  const penRef = useRef<PenSession | null>(null);
  const [marquee, setMarquee] = useState<{ from: Vec2; to: Vec2 } | null>(null);
  const [draft, setDraft] = useState<{
    shape: CreateShape;
    x: number;
    y: number;
    width: number;
    height: number;
    /** A line's draft carries its direction; every other shape stays at 0. */
    rotation: number;
  } | null>(null);
  const [penDraft, setPenDraft] = useState<readonly PathPoint[]>([]);
  const [assetVersion, setAssetVersion] = useState(0);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  /**
   * v46: live progress of a multi-file import (decode/read/asset phase).
   * `null` when no import is running. The UI is an animated overlay — a
   * bulk import of hundreds of photos takes seconds and the stage must say
   * so instead of silently grinding.
   */
  const [importProgress, setImportProgress] = useState<{ done: number; total: number } | null>(null);
  /** v36.6: an OS file drag is hovering the stage — shows the drop overlay. */
  const [fileDragOver, setFileDragOver] = useState(false);
  /** Insert-shelf drags use a separate overlay so the user knows this is a
      frame preset drop rather than an image import. */
  const [insertPresetDragOver, setInsertPresetDragOver] = useState<InsertPresetId | 'unknown' | null>(null);
  /** dragenter/dragleave fire for every child element; a depth counter keeps
      the overlay stable while the pointer crosses canvas layers. */
  const fileDragDepthRef = useRef(0);
  const [pathEditId, setPathEditId] = useState<NodeId | null>(null);
  /**
   * Tracks when Enter converted a parametric Rect/Ellipse into a Path solely
   * for Node Edit. If the user exits Node Edit without editing any anchor,
   * we cleanly undo the conversion so Enter→Escape is non-destructive.
   */
  const transientConvertedNodeRef = useRef<NodeId | null>(null);
  const pathEditedSinceEnterRef = useRef(false);
  /**
   * v39 / v67 — selected anchors (`"${contourIndex}:${index}"`) while
   * node-editing. Clicking an anchor selects it, Shift-click adds, Delete
   * removes them (never the node), Escape clears.
   */
  const [selectedAnchors, setSelectedAnchors] = useState<readonly string[]>([]);
  /** v39 — segment under the pointer while node-editing (insert preview). */
  const [segmentHover, setSegmentHover] = useState<PathSegmentHit | null>(null);
  /** v39 — the last bare-click insert: a double-click's second press lands
      on the anchor the first press just created and must not insert a twin. */
  const lastAnchorInsertRef = useRef<{ time: number; world: Vec2 } | null>(null);
  const lastClickDrilledRef = useRef<{ time: number; targetId: NodeId } | null>(null);
  const [hoverCursor, setHoverCursor] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<NodeId | null>(null);
  const [smartGuides, setSmartGuides] = useState<readonly SmartGuide[]>([]);
  const lastHoverClientRef = useRef<Vec2 | null>(null);
  const [penPreviewPoint, setPenPreviewPoint] = useState<Vec2 | null>(null);
  /**
   * Workspace (pasteboard) background, switchable from the empty-space
   * right-click menu and persisted across sessions.
   */
  const [workspaceBackground, setWorkspaceBackground] = useState<WorkspaceBackgroundId>(
    loadWorkspaceBackground,
  );
  const workspaceBackgroundSpec = WORKSPACE_BACKGROUNDS[workspaceBackground];
  // Settings → Canvas switches the pasteboard live: the dialog stores the
  // choice and broadcasts; here we mirror it into painter state.
  useEffect(() => {
    const onBackgroundEvent = (event: Event) => {
      const detail = (event as CustomEvent<WorkspaceBackgroundId>).detail;
      if (isWorkspaceBackgroundId(detail)) setWorkspaceBackground(detail);
    };
    window.addEventListener(WORKSPACE_BACKGROUND_EVENT, onBackgroundEvent);
    return () => window.removeEventListener(WORKSPACE_BACKGROUND_EVENT, onBackgroundEvent);
  }, []);
  /** Open canvas context menu: the right-click point plus which menu to show. */
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    kind: 'selection' | 'workspace';
  } | null>(null);
  /** World-space right-click point: Paste drops the clipboard here. */
  const contextMenuWorldRef = useRef<Vec2 | null>(null);
  const [artboardDropTargetId, setArtboardDropTargetId] = useState<NodeId | null>(null);
  const [autoLayoutDropIndicator, setAutoLayoutDropIndicator] = useState<AutoLayoutDropIndicator | null>(null);
  const [activeAutoLayoutHandleId, setActiveAutoLayoutHandleId] = useState<string | null>(null);
  const [transformHud, setTransformHud] = useState<TransformHud | null>(null);
  /**
   * v59.0: Live session orientation for multi-selection / Group OBBs.
   * Rotates rigidly during `rotate-multi` and stays oriented while the same
   * selection remains active so users can immediately resize along the rotated
   * box (Figma/Illustrator temporary transform frame). Resets on selection change.
   */
  const [sessionObbRotation, setSessionObbRotation] = useState<number>(0);
  const activeDragObbRef = useRef<OrientedBox | null>(null);
  const obbRotationFingerprintRef = useRef<string | null>(null);
  const selectionIdentityKey = selection.join('\0');
  useEffect(() => {
    setSessionObbRotation(0);
    activeDragObbRef.current = null;
    obbRotationFingerprintRef.current = null;
  }, [selectionIdentityKey]);
  const [panning, setPanning] = useState(false);

  // The store notifies on every write (mid-drag included) and never mutates a
  // node in place, so this snapshot — and every closure below — stays fresh
  // without refs: each setPosition re-renders, and the paint effect repaints.
  const doc = useDocument(store);
  const preparedPlaybackPlan = useMemo<PreparedPlaybackPlan | null>(() => {
    if (ecoMotionLiveEval === undefined) return null;
    const timeline = doc.nodes[ecoMotionLiveEval.rootId]?.motion;
    if (timeline === undefined) return null;
    if (ecoMotionLiveEval.playAll === true) {
      return prepareCompositionPlaybackPlan(
        doc.nodes,
        ecoMotionLiveEval.rootId,
        timeline,
        ecoMotionLiveEval.track,
      );
    }
    const clip = getMotionClip(timeline, ecoMotionLiveEval.clipId);
    return prepareClipPlaybackPlan(
      doc.nodes,
      ecoMotionLiveEval.rootId,
      clip,
      ecoMotionLiveEval.track,
    );
  }, [
    doc.nodes,
    ecoMotionLiveEval?.rootId,
    ecoMotionLiveEval?.clipId,
    ecoMotionLiveEval?.track,
    ecoMotionLiveEval?.playAll,
  ]);
  const playbackOccluders = useMemo<readonly Rect[]>(() => {
    if (preparedPlaybackPlan === null || !preparedPlaybackPlan.backdropEligible) return [];
    return computePlaybackStaticOccluders(
      doc.nodes,
      store.rootId,
      preparedPlaybackPlan.minimalRoots,
    );
  }, [doc.nodes, store.rootId, preparedPlaybackPlan]);
  const liveEcoMotionNodes = useMemo<NodeMap | undefined>(() => {
    if (ecoMotionLiveEval === undefined || preparedPlaybackPlan === null || preparedPlaybackPlan.isEmpty) {
      return undefined;
    }
    const timeline = doc.nodes[ecoMotionLiveEval.rootId]?.motion;
    if (timeline === undefined) return undefined;
    if (!ecoMotionLiveEval.playAll) {
      const clip = getMotionClip(timeline, ecoMotionLiveEval.clipId);
      const hasChannels = clipUsesChannelTracks(clip, ecoMotionLiveEval.track);
      const hasLayerBars =
        clip.layerBars !== undefined && Object.keys(clip.layerBars).length > 0;
      if (!hasChannels && !hasLayerBars && ecoMotionLiveEval.timeMs <= 0 && !ecoMotionLiveEval.isPlaying) {
        return undefined;
      }
    }
    return preparedPlaybackPlan.evaluate(ecoMotionLiveEval.timeMs);
  }, [ecoMotionLiveEval, preparedPlaybackPlan, doc.nodes]);
  const effectiveRenderOverride = liveEcoMotionNodes ?? renderNodesOverride;
  const nodes = effectiveRenderOverride ?? doc.nodes;
  const computeObbRotationFingerprint = (sourceNodes: NodeMap, ids: readonly NodeId[]): string =>
    collectScaleLeaves(sourceNodes, ids)
      .map((id) => `${id}:${Math.round((sourceNodes[id]?.rotation ?? 0) * 1000)}`)
      .join('|');
  useEffect(() => {
    if (
      Math.abs(sessionObbRotation) <= 1e-6 ||
      gestureRef.current !== null ||
      obbRotationFingerprintRef.current === null
    ) {
      return;
    }
    const currentFp = computeObbRotationFingerprint(store.nodes, selection);
    if (currentFp !== obbRotationFingerprintRef.current) {
      setSessionObbRotation(0);
      obbRotationFingerprintRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, selectionIdentityKey, sessionObbRotation]);
  // Image assets report decode completion through this callback. A large
  // import (hundreds of images) fires it once per image as each decode lands;
  // bumping React state — and repainting the whole scene — once per image
  // turned that into a minutes-long render storm. The bump is coalesced to
  // one per animation frame; environments without rAF (node tests) keep the
  // immediate path.
  //
  // v52.10: during a thumb decode burst (project Open, mass import) the
  // coalescing window widens from one rAF (~8 ms) to ASSET_BURST_BUMP_MS.
  // The v52.9 load screenshot measured the storm's real shape: 7 fps /
  // 142 ms frames, LT 22 per 10 s — one shell re-render + full-scene repaint
  // per rAF while every onload/onSourceReady/thumb-landing pinged this
  // callback, starving the very decode work it was reporting. ~6 bumps per
  // second batch the landings instead: images pop in small clumps, the GPU
  // stays available for the decoder, and the main thread breathes between
  // repaints. A quiet document (≤ PENDING_THUMB_BURST_THRESHOLD decodes)
  // keeps the snappy one-rAF path.
  const ASSET_BURST_BUMP_MS = 160;
  const assetVersionScheduledRef = useRef(false);
  const assetBurstClockRef = useRef(0);
  const assetBurstTimerRef = useRef<number | null>(null);
  /** v52.16: an asset bump parked behind a live camera gesture (see below). */
  const assetBumpParkedRef = useRef(false);
  const invalidateAssets = useCallback(() => {
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      setAssetVersion((current) => current + 1);
      return;
    }
    // v52.16: while a camera gesture is live, PARK the bump instead of
    // scheduling it. Every bump is a full CanvasStage re-render plus a
    // whole-scene repaint; landing one mid-gesture is exactly the collision
    // the on-device HUD caught right after opening the real photo-heavy
    // project (38 fps, paint 16.1 ms, LT 19/10s — the decode burst's landing
    // repaints riding the zoom's own frames). The images are placeholders
    // during a burst anyway, so parking costs nothing visually; the settle
    // timer flushes the parked bump one beat after the gesture ends.
    if (imageResampleGestureActive()) {
      assetBumpParkedRef.current = true;
      return;
    }
    if (assetVersionScheduledRef.current) return;
    assetVersionScheduledRef.current = true;
    if (imageThumbBurstActive() && typeof window.setTimeout === 'function') {
      // Trailing edge anchored to the LAST burst bump, so a stream of newer
      // landings can never starve the repaint: it fires within one window of
      // the previous bump, showing every thumb landed so far.
      const since = performance.now() - assetBurstClockRef.current;
      const wait = Math.max(0, ASSET_BURST_BUMP_MS - since);
      assetBurstTimerRef.current = window.setTimeout(() => {
        assetBurstTimerRef.current = null;
        assetBurstClockRef.current = performance.now();
        assetVersionScheduledRef.current = false;
        setAssetVersion((current) => current + 1);
      }, wait);
    } else {
      window.requestAnimationFrame(() => {
        assetVersionScheduledRef.current = false;
        setAssetVersion((current) => current + 1);
      });
    }
  }, []);

  // Unregister our asset callback on unmount so imageCache never leaks dead closures.
  useEffect(() => {
    return () => {
      unregisterImageAssetListener(invalidateAssets);
    };
  }, [invalidateAssets]);

  // Dispose the drag-backdrop scratch canvas on unmount or document swap.
  useEffect(() => {
    const current = dragBackdropRef.current;
    if (current !== null) {
      try {
        current.canvas.width = 0;
        current.canvas.height = 0;
      } catch {
        /* ignore stub canvas */
      }
      dragBackdropRef.current = null;
      dragBackdropGestureRef.current = null;
    }
    const currentPb = playbackBackdropRef.current;
    if (currentPb !== null) {
      try {
        currentPb.canvas.width = 0;
        currentPb.canvas.height = 0;
      } catch {
        /* ignore stub canvas */
      }
      playbackBackdropRef.current = null;
    }
    const currentScene = staticSceneCacheRef.current;
    if (currentScene !== null) {
      try {
        currentScene.canvas.width = 0;
        currentScene.canvas.height = 0;
      } catch {
        /* ignore stub canvas */
      }
      staticSceneCacheRef.current = null;
    }
  }, [fitToken]);

  useEffect(() => {
    return () => {
      const current = dragBackdropRef.current;
      if (current !== null) {
        try {
          current.canvas.width = 0;
          current.canvas.height = 0;
        } catch {
          /* ignore stub canvas */
        }
        dragBackdropRef.current = null;
      }
      const currentPb = playbackBackdropRef.current;
      if (currentPb !== null) {
        try {
          currentPb.canvas.width = 0;
          currentPb.canvas.height = 0;
        } catch {
          /* ignore stub canvas */
        }
        playbackBackdropRef.current = null;
      }
      const currentScene = staticSceneCacheRef.current;
      if (currentScene !== null) {
        try {
          currentScene.canvas.width = 0;
          currentScene.canvas.height = 0;
        } catch {
          /* ignore stub canvas */
        }
        staticSceneCacheRef.current = null;
      }
    };
  }, []);

  // v68.1: Imperative 60Hz EcoMotion playback listener — repaints CanvasStage directly
  // using the pre-compiled PreparedPlaybackPlan + static backdrop cache with ZERO React churn.
  useEffect(() => {
    const disposePlaybackBackdrop = () => {
      const pb = playbackBackdropRef.current;
      if (pb !== null) {
        try {
          pb.canvas.width = 0;
          pb.canvas.height = 0;
        } catch {
          /* ignore stub canvas */
        }
        playbackBackdropRef.current = null;
      }
    };

    if (
      playbackClock === undefined ||
      ecoMotionLiveEval === undefined ||
      !ecoMotionLiveEval.isPlaying ||
      preparedPlaybackPlan === null ||
      preparedPlaybackPlan.isEmpty
    ) {
      livePlaybackFrameRef.current = null;
      disposePlaybackBackdrop();
      return;
    }

    const timeline = doc.nodes[ecoMotionLiveEval.rootId]?.motion;
    const allClips = timeline !== undefined ? getMotionClips(timeline) : [];
    const activeClip =
      timeline !== undefined ? getMotionClip(timeline, ecoMotionLiveEval.clipId) : undefined;
    const dur = Math.max(
      50,
      ecoMotionLiveEval.playAll
        ? Math.max(50, ...allClips.map((c) => clipDurationMs(c, ecoMotionLiveEval.track)))
        : activeClip !== undefined
          ? clipDurationMs(activeClip, ecoMotionLiveEval.track)
          : 300,
    );
    const onionStep = Math.max(30, Math.round(dur * 0.2));

    const unsubscribe = playbackClock.subscribe((timeMs, isPlaying) => {
      if (!isPlaying) {
        livePlaybackFrameRef.current = null;
        return;
      }
      const evaluated = preparedPlaybackPlan.evaluate(timeMs);
      if (evaluated === undefined) return;
      let liveOnion: OnionSkinGhostBox[] | undefined;
      if (showOnionSkin && preparedPlaybackPlan.animatedNodeIds.length > 0) {
        liveOnion = [];
        if (timeMs > 5) {
          const prevNodes = preparedPlaybackPlan.evaluate(Math.max(0, timeMs - onionStep));
          if (prevNodes !== undefined) {
            for (const nodeId of preparedPlaybackPlan.animatedNodeIds) {
              const n = prevNodes[nodeId];
              if (n === undefined) continue;
              const wm = worldMatrix(prevNodes, nodeId);
              liveOnion.push({
                x: wm.e,
                y: wm.f,
                width: n.size.width,
                height: n.size.height,
                cornerRadius: n.cornerRadius,
                kind: 'prev',
              });
            }
          }
        }
        if (timeMs < dur - 5) {
          const nextNodes = preparedPlaybackPlan.evaluate(Math.min(dur, timeMs + onionStep));
          if (nextNodes !== undefined) {
            for (const nodeId of preparedPlaybackPlan.animatedNodeIds) {
              const n = nextNodes[nodeId];
              if (n === undefined) continue;
              const wm = worldMatrix(nextNodes, nodeId);
              liveOnion.push({
                x: wm.e,
                y: wm.f,
                width: n.size.width,
                height: n.size.height,
                cornerRadius: n.cornerRadius,
                kind: 'next',
              });
            }
          }
        }
      }
      livePlaybackFrameRef.current =
        liveOnion !== undefined ? { nodes: evaluated, onionGhosts: liveOnion } : { nodes: evaluated };
      paintRef.current?.();
    });

    return () => {
      unsubscribe();
      livePlaybackFrameRef.current = null;
      disposePlaybackBackdrop();
    };
  }, [
    playbackClock,
    ecoMotionLiveEval?.isPlaying,
    ecoMotionLiveEval?.rootId,
    ecoMotionLiveEval?.clipId,
    ecoMotionLiveEval?.track,
    ecoMotionLiveEval?.playAll,
    preparedPlaybackPlan,
    showOnionSkin,
    doc.nodes,
  ]);

  // v51.6: ranged opens register asset entries DEFERRED — the payload bytes
  // hydrate over native range reads in the background. The source-ready
  // listener repaints as each payload materializes, so images pop in within
  // a second of the open instead of gating it. The bump is coalesced by
  // invalidateAssets (one per animation frame) exactly like decode pings.
  useEffect(() => {
    return store.assetStore.onSourceReady(() => invalidateAssets());
  }, [invalidateAssets, store.assetStore]);

  // v48: the completion notice ("Added 135 files to Assets …") used to be
  // set once and then live forever under the toolbar — the user read it as a
  // stuck overlay. Every notice now self-dismisses after a few seconds; a new
  // import resets the clock, and unmount cleans the timer up.
  useEffect(() => {
    if (importNotice === null) return;
    const timer = window.setTimeout(() => setImportNotice(null), IMPORT_NOTICE_TTL_MS);
    return () => window.clearTimeout(timer);
  }, [importNotice]);

  const isLocked = (id: NodeId): boolean => {
    const node = nodes[id];
    if (node === undefined) return true;
    if (node.locked) return true;
    return ancestorsOf(nodes, id).some((ancestor) => nodes[ancestor]?.locked === true);
  };

  /** Artboards are anchored scene surfaces: resizable, never dragged around. */
  const isArtboardId = (id: NodeId): boolean => {
    const node = nodes[id];
    return node !== undefined && node.type === 'frame' && node.isArtboard;
  };

  /**
   * v59.0: Rotation roots for a multi-selection or lone Group. Dissolves
   * Group containers (which have 0×0 bounds) into their visible, unlocked,
   * non-artboard top-level descendants so every item orbits the shared OBB
   * centre cleanly while Frames carry their own children rigidly.
   */
  const resolveObbRotateRoots = (ids: readonly NodeId[]): NodeId[] => {
    const out: NodeId[] = [];
    const seen = new Set<NodeId>();
    const visit = (id: NodeId): void => {
      if (seen.has(id)) return;
      seen.add(id);
      const node = nodes[id];
      if (node === undefined || !node.visible || isLocked(id) || isArtboardId(id)) return;
      if (node.type === 'group') {
        for (const child of node.children) visit(child);
        return;
      }
      out.push(id);
    };
    for (const id of collectRotateRoots(nodes, ids)) visit(id);
    return out;
  };

  /** Resolves the live Oriented Bounding Box for a multi-selection or lone Group. */
  const resolveSelectionObb = (): OrientedBox | null => {
    if (activeDragObbRef.current !== null) return activeDragObbRef.current;
    const leaves = collectScaleLeaves(nodes, selection);
    return computeSelectionObb(nodes, leaves, sessionObbRotation);
  };

  /** Bottom-most world anchor of an OBB for positioning the live W × H HUD pill. */
  const obbDimensionHudPoint = (obb: OrientedBox): Vec2 => {
    const corners = obbCorners(obb);
    let maxY = Number.NEGATIVE_INFINITY;
    for (const c of corners) {
      if (c.y > maxY) maxY = c.y;
    }
    return { x: obb.center.x, y: Number.isFinite(maxY) ? maxY : obb.center.y };
  };

  /** Crisp Figma-style curved rotate cursor for rotate grips and corner zones. */
  const ROTATE_CURSOR =
    `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='20' height='20' viewBox='0 0 20 20'%3E%3Cpath d='M14.5 6.5A5.5 5.5 0 1 0 15.5 11' fill='none' stroke='%23000' stroke-width='3' stroke-linecap='round'/%3E%3Cpath d='M14.5 6.5A5.5 5.5 0 1 0 15.5 11' fill='none' stroke='%23fff' stroke-width='1.6' stroke-linecap='round'/%3E%3Cpath d='M12 6.8l3.2.5.4-3.2' fill='none' stroke='%23000' stroke-width='2.8' stroke-linecap='round' stroke-linejoin='round'/%3E%3Cpath d='M12 6.8l3.2.5.4-3.2' fill='none' stroke='%23fff' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") 10 10, grab`;

  const localPoint = (clientX: number, clientY: number): Vec2 => {
    const rect = canvasRef.current?.getBoundingClientRect();
    return { x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0) };
  };

  // Fit all artboards into view once per document (mount, load, new
  // document — signalled by `fitToken`). Keying on the token instead of the
  // artboards array keeps a Ctrl+D duplicate from re-fitting the camera.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0 || artboards.length === 0) return;
    const bounds = worldBoundsOfMany(store.nodes, [...artboards]);
    if (bounds === null) return;
    onCameraChange(
      fitToRect(
        bounds,
        { width: rect.width, height: rect.height },
        FIT_PADDING,
        MIN_ZOOM,
        MAX_ZOOM,
      ),
    );
    // `artboards` is read at fit time; only a document swap may refit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitToken, onCameraChange, store]);

  // Keep the canvas bitmap matched to its box (crisp on hidpi).
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (canvas === null || wrap === null) return;
    const dpr = window.devicePixelRatio || 1;
    const resize = (): void => {
      const rect = wrap.getBoundingClientRect();
      const width = Math.max(1, Math.round(rect.width * dpr));
      const height = Math.max(1, Math.round(rect.height * dpr));
      // Per spec, assigning width/height clears the bitmap EVEN when the
      // value is unchanged — skip no-op resizes and repaint synchronously in
      // the same frame so dragging the timeline splitter never flashes blank.
      if (canvas.width === width && canvas.height === height) return;
      canvas.width = width;
      canvas.height = height;
      if (paintRef.current === null) return; // mount: the paint effect runs next.
      paintRef.current();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(wrap);
    return () => observer.disconnect();
  }, []);

  // v52.5 progressive image-surface refill: a paint pass that ends with
  // stale or deferred image surfaces (the painter's per-pass time budget)
  // schedules repaints here until every visible surface is sharp again —
  // bounded, gesture-aware, single-flight. See surface-refill.ts.
  const surfaceRefillStateRef = useRef<{ frame: number | null; steps: number }>({
    frame: null,
    steps: 0,
  });
  const scheduleSurfaceRefill = useCallback((): void => {
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      return;
    }
    startSurfaceRefill(
      surfaceRefillStateRef.current,
      {
        isPending: imageSurfaceRefillPending,
        isGestureLive: imageResampleGestureActive,
      },
      {
        schedule: (callback) => window.requestAnimationFrame(callback),
        cancel: (handle) => window.cancelAnimationFrame(handle),
      },
      () => paintRef.current?.(),
    );
  }, []);
  // The refill loop must never outlive the stage.
  useEffect(() => {
    return () => {
      stopSurfaceRefill(surfaceRefillStateRef.current, {
        schedule: (callback) => window.requestAnimationFrame(callback),
        cancel: (handle) => window.cancelAnimationFrame(handle),
      });
    };
  }, []);

  // v52.7 image-surface settle timer. While ANY camera motion is live (zoom
  // wheel, pan wheel, pan drag) the painter defers every surface build and
  // the refill loop refuses to run; this timer fires one paint a beat after
  // the last motion so the deferred surfaces sharpen without anyone having
  // to remember the gesture type. One shared timer: every motion resets it,
  // the last one wins.
  const imageSettleTimerRef = useRef<number | null>(null);
  const scheduleImageSettle = useCallback((): void => {
    if (typeof window === 'undefined' || typeof window.setTimeout !== 'function') return;
    if (imageSettleTimerRef.current !== null) window.clearTimeout(imageSettleTimerRef.current);
    imageSettleTimerRef.current = window.setTimeout(() => {
      imageSettleTimerRef.current = null;
      // v52.16: flush an asset bump that parked behind the gesture — the
      // settle moment is when late-landing images may appear. The state bump
      // re-renders the stage and its effect paints (with fresh composites
      // keyed on the new contentEpoch), so the manual repaint is unnecessary
      // in this branch.
      if (assetBumpParkedRef.current) {
        assetBumpParkedRef.current = false;
        setAssetVersion((current) => current + 1);
        scheduleSurfaceRefill();
        return;
      }
      paintRef.current?.();
      scheduleSurfaceRefill();
    }, 260);
  }, [scheduleSurfaceRefill]);
  useEffect(() => {
    return () => {
      if (imageSettleTimerRef.current !== null) {
        window.clearTimeout(imageSettleTimerRef.current);
        imageSettleTimerRef.current = null;
      }
      // v52.10: never leave a scheduled burst-bump timer behind either.
      if (assetBurstTimerRef.current !== null) {
        window.clearTimeout(assetBurstTimerRef.current);
        assetBurstTimerRef.current = null;
        assetVersionScheduledRef.current = false;
      }
    };
  }, []);

  // v52.15: the last camera object this stage painted with. A camera prop
  // identity change means EXTERNAL camera motion (shell-driven pan,
  // fitArtboards, zoom-to commands, programmatic drivers) — see the mark
  // inside the paint effect below.
  const lastCameraMarkRef = useRef(camera);

  // v54.1: split global content epoch (variables / assets / document root)
  // from per-artboard epochs so editing a node inside Artboard A only rebakes
  // Artboard A's overview composite instead of invalidating every untouched artboard.
  const contentEpochRef = useRef(0);
  const contentKeyRef = useRef<{
    readonly rootId: NodeId;
    readonly variables: unknown;
    readonly assets: number;
    readonly hasOverride: boolean;
  } | null>(null);
  const hasRenderOverride = effectiveRenderOverride !== undefined;
  if (
    contentKeyRef.current === null ||
    contentKeyRef.current.rootId !== doc.rootId ||
    contentKeyRef.current.variables !== doc.variables ||
    contentKeyRef.current.assets !== assetVersion ||
    contentKeyRef.current.hasOverride !== hasRenderOverride
  ) {
    contentKeyRef.current = {
      rootId: doc.rootId,
      variables: doc.variables,
      assets: assetVersion,
      hasOverride: hasRenderOverride,
    };
    contentEpochRef.current += 1;
  }
  const artboardEpochsRef = useRef<Map<NodeId, number>>(new Map());
  useEffect(() => {
    artboardEpochsRef.current.clear();
    return store.subscribe((change) => {
      if (change.label === 'Load document') {
        artboardEpochsRef.current.clear();
        contentEpochRef.current += 1;
        sceneDocVersionRef.current += 1;
        staticSceneCacheRef.current = null;
        return;
      }
      if (change.affected.length === 0) return;
      sceneDocVersionRef.current += 1;
      const latestNodes = change.document.nodes;
      const rootId = change.document.rootId;
      const bumped = new Set<NodeId>();
      for (const affectedId of change.affected) {
        let cursor: NodeId | null = affectedId;
        let topId: NodeId | null = null;
        const guard = new Set<NodeId>();
        while (cursor !== null && !guard.has(cursor)) {
          guard.add(cursor);
          const curNode: SceneNode | undefined = latestNodes[cursor];
          if (curNode === undefined) break;
          if (curNode.parent === rootId) {
            topId = cursor;
            break;
          }
          cursor = curNode.parent;
        }
        if (topId !== null && !bumped.has(topId)) {
          bumped.add(topId);
          artboardEpochsRef.current.set(topId, (artboardEpochsRef.current.get(topId) ?? 0) + 1);
        }
      }
    });
  }, [store]);

  // Paint ordinary state changes immediately. During a pointer gesture, queue
  // at most one paint per animation frame: Store still receives every move for
  // the transaction, but Canvas2D does not repaint 60 times before the browser
  // can present any of them. Pointer-up clears gestureRef before committing,
  // so the final committed document takes the immediate path on its next
  // effect and is never left behind a stale scheduled frame.
  useEffect(() => {
    // v52.15: an EXTERNAL camera change is camera motion exactly like a
    // wheel or pointer pan — it must park the painter's thumb-decode queue
    // and surface builds while it runs, and the settle timer must repaint a
    // beat after it stops. Before this only the input handlers marked the
    // window, so a programmatic camera pan (the bench's "Pan (camera)"
    // driver at 120 changes/s, an animated fit) ran the 3-wide thumb
    // decodes straight through the pan's raster frames — the cold Extreme
    // run 092013 measured its 96 ms worst frame there with builds, direct
    // draws and long tasks all at zero (pure GPU decode/raster contention).
    if (camera !== lastCameraMarkRef.current) {
      lastCameraMarkRef.current = camera;
      markImageResampleGesture();
      scheduleImageSettle();
    }
    const paint = (): void => {
      const canvas = canvasRef.current;
      if (canvas === null) return;
      const ctx = canvas.getContext('2d');
      if (ctx === null) return;
      const rect = canvas.getBoundingClientRect();
      const viewport = { width: rect.width, height: rect.height };
      // v52.14: while a move gesture streams, the static scene is invariant —
      // capture it once (minus the moving subtrees) into a scratch canvas and
      // blit it on every later frame, rendering ONLY the moving subtrees on
      // top. A drag frame drops from ~186 image blits (full scene) to one
      // full-viewport blit + the dragged subtree. Falls back to the ordinary
      // full render when a scratch 2D context is unavailable (test stubs).
      const livePlayback = livePlaybackFrameRef.current;
      const paintNodes = livePlayback?.nodes ?? nodes;
      const paintOnionGhosts = livePlayback?.onionGhosts ?? onionSkinGhosts;
      const gesture = gestureRef.current;
      const movingRoots =
        gesture !== null && gesture.kind === 'move' ? [...gesture.targets.keys()] : null;
      const backdropOrderUnsafe =
        gesture !== null && gesture.kind === 'move' && gesture.backdropOrderUnsafe;
      const paintOptions = {
        camera,
        viewport,
        pixelRatio: window.devicePixelRatio || 1,
        background: workspaceBackgroundSpec.color,
        artboardOutlineColor: workspaceBackgroundSpec.artboardOutline,
        artboards,
        variables: doc.variables,
        resolveImageSource: (assetId: string) => store.assetStore.getObjectUrl(assetId),
        onAssetChange: invalidateAssets,
        progressiveImageSurfaces: true,
        // v52.16: overview artboard composites key on global + per-artboard epochs.
        contentEpoch: contentEpochRef.current,
        artboardEpochs: artboardEpochsRef.current,
        disableArtboardComposite: effectiveRenderOverride !== undefined || livePlayback !== null,
      } satisfies Partial<RenderOptions>;
      let backdropApplied = false;
      // v68.1: Z-order-safe static playback backdrop fast path. During EcoMotion
      // playback, capture all static scene layers ONCE and blit them per frame,
      // painting only the animated roots on top. Falls back immediately if any
      // animated layer crosses behind a static foreground occluder.
      if (
        livePlayback !== null &&
        gesture === null &&
        preparedPlaybackPlan !== null &&
        preparedPlaybackPlan.backdropEligible
      ) {
        const varsSig =
          doc.variables !== undefined
            ? Object.values(doc.variables)
                .map((v) => `${v.id}=${String(v.value)}`)
                .join(';')
            : '';
        const pbKey = `${canvas.width}x${canvas.height}|${paintOptions.pixelRatio}|${workspaceBackgroundSpec.color}|${workspaceBackgroundSpec.artboardOutline}|${varsSig}|${camera.x}|${camera.y}|${camera.zoom}|${assetVersion}|${contentEpochRef.current}|${preparedPlaybackPlan.rootId}|${preparedPlaybackPlan.minimalRoots.join(',')}`;
        let pb = playbackBackdropRef.current;
        const alreadyUnsafe = pb !== null && pb.key === pbKey && pb.orderUnsafe;
        const orderUnsafe =
          alreadyUnsafe ||
          playbackFrameHasOrderOverlap(
            playbackOccluders,
            paintNodes,
            preparedPlaybackPlan.minimalRoots,
          );
        if (orderUnsafe) {
          if (pb !== null && pb.key === pbKey) {
            pb.orderUnsafe = true;
          }
        } else {
          if (
            pb === null ||
            pb.key !== pbKey ||
            pb.canvas.width !== canvas.width ||
            pb.canvas.height !== canvas.height
          ) {
            const scratch = pb?.canvas ?? document.createElement('canvas');
            if (scratch.width !== canvas.width || scratch.height !== canvas.height) {
              scratch.width = canvas.width;
              scratch.height = canvas.height;
            }
            const scratchCtx = scratch.getContext('2d');
            if (scratchCtx !== null) {
              renderDocument(scratchCtx, doc.nodes, store.rootId, {
                ...paintOptions,
                disableArtboardComposite: false,
                exclude:
                  editingId === null
                    ? [...preparedPlaybackPlan.minimalRoots]
                    : [...preparedPlaybackPlan.minimalRoots, editingId],
              });
              if (readImageSurfaceStats().lastPassImagePlaceholders > 0) {
                pb = null;
              } else {
                pb = { canvas: scratch, key: pbKey, orderUnsafe: false };
                playbackBackdropRef.current = pb;
              }
            }
          }
          if (pb !== null && pb.key === pbKey && !pb.orderUnsafe) {
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(pb.canvas, 0, 0);
            renderDocument(ctx, paintNodes, store.rootId, {
              ...paintOptions,
              includeRoots: preparedPlaybackPlan.minimalRoots,
              skipBackground: true,
              skipArtboardOutlines: true,
            });
            backdropApplied = true;
          }
        }
      }
      if (
        !backdropApplied &&
        movingRoots !== null &&
        !backdropOrderUnsafe &&
        effectiveRenderOverride === undefined &&
        livePlayback === null
      ) {
        // v52.19: one fresh capture per drag — the gesture object identity is
        // the serial (every pointerdown builds a new Gesture). Without it a
        // backdrop from an earlier drag could outlive edits made between
        // drags (the key alone cannot see node changes).
        if (gesture !== dragBackdropGestureRef.current) {
          dragBackdropGestureRef.current = gesture;
          dragBackdropSerialRef.current += 1;
        }
        // Capture key: any camera/viewport/pixel-ratio/asset change re-captures
        // (the camera is frozen during a move, so this stays a once-per-drag
        // cost in practice; assetVersion covers images landing mid-drag).
        const key = `${canvas.width}x${canvas.height}|${camera.x}|${camera.y}|${camera.zoom}|${assetVersion}|${dragBackdropSerialRef.current}`;
        let backdrop = dragBackdropRef.current;
        if (
          backdrop === null ||
          backdrop.key !== key ||
          backdrop.canvas.width !== canvas.width ||
          backdrop.canvas.height !== canvas.height
        ) {
          const scratch = backdrop?.canvas ?? document.createElement('canvas');
          if (scratch.width !== canvas.width || scratch.height !== canvas.height) {
            scratch.width = canvas.width;
            scratch.height = canvas.height;
          }
          const scratchCtx = scratch.getContext('2d');
          if (scratchCtx !== null) {
            renderDocument(scratchCtx, paintNodes, store.rootId, {
              ...paintOptions,
              exclude: editingId === null ? movingRoots : [...movingRoots, editingId],
            });
            // v52.19: never freeze a mid-load frame as the drag's backdrop.
            // A capture that painted image placeholders (sources still
            // loading, thumbs decoding, reloads after a budget eviction)
            // would hold those images INVISIBLE for the whole gesture — the
            // on-device report's "the other images vanish while dragging
            // one and return on release". Drop the capture; this frame (and
            // each frame until every visible image has pixels) takes the
            // ordinary full render, which re-evaluates every image as its
            // bytes land. The per-drag serial keeps the dropped capture from
            // being reused, and the next clean frame captures for real.
            if (readImageSurfaceStats().lastPassImagePlaceholders > 0) {
              backdrop = null;
            } else {
              backdrop = { canvas: scratch, key };
              dragBackdropRef.current = backdrop;
            }
          }
        }
        if (backdrop !== null && backdrop.key === key) {
          // Blit in device pixels (the scratch matches the canvas backing
          // store exactly), then composite the moving subtrees over it.
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(backdrop.canvas, 0, 0);
          renderDocument(ctx, paintNodes, store.rootId, {
            ...paintOptions,
            includeRoots: movingRoots,
            skipBackground: true,
            skipArtboardOutlines: true,
          });
          backdropApplied = true;
        }
      }
      if (
        !backdropApplied &&
        gesture === null &&
        effectiveRenderOverride === undefined &&
        livePlayback === null &&
        canvas.width > 0 &&
        canvas.height > 0 &&
        typeof ctx.drawImage === 'function'
      ) {
        const sceneKey = `${canvas.width}x${canvas.height}|${paintOptions.pixelRatio}|${workspaceBackgroundSpec.color}|${workspaceBackgroundSpec.artboardOutline}|${camera.x}|${camera.y}|${camera.zoom}|${assetVersion}|${contentEpochRef.current}|${sceneDocVersionRef.current}|${store.rootId}|${editingId ?? ''}`;
        let cached = staticSceneCacheRef.current;
        if (
          cached !== null &&
          cached.key === sceneKey &&
          cached.nodes === paintNodes &&
          cached.variables === doc.variables &&
          cached.canvas.width === canvas.width &&
          cached.canvas.height === canvas.height
        ) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(cached.canvas, 0, 0);
          // Match renderDocument's post-pass transform so overlays paint at CSS pixels.
          ctx.setTransform(paintOptions.pixelRatio, 0, 0, paintOptions.pixelRatio, 0, 0);
          backdropApplied = true;
        } else {
          const scratch = cached?.canvas ?? document.createElement('canvas');
          if (scratch.width !== canvas.width || scratch.height !== canvas.height) {
            scratch.width = canvas.width;
            scratch.height = canvas.height;
          }
          const scratchCtx = scratch.getContext('2d');
          // Real browsers always return a distinct context per canvas; test
          // stubs that return a shared recorder skip the scratch blit so every
          // paint records the scene and overlays in a single pass.
          if (scratchCtx !== null && scratchCtx !== ctx) {
            renderDocument(scratchCtx, paintNodes, store.rootId, {
              ...paintOptions,
              exclude: editingId === null ? undefined : [editingId],
            });
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(scratch, 0, 0);
            // Match renderDocument's post-pass transform so overlays paint at CSS pixels.
            ctx.setTransform(paintOptions.pixelRatio, 0, 0, paintOptions.pixelRatio, 0, 0);
            backdropApplied = true;
            // Never freeze a frame with unloaded or still-refining image surfaces.
            const imgStats = readImageSurfaceStats();
            if (
              imgStats.lastPassImagePlaceholders === 0 &&
              imgStats.lastPassStaleServed === 0 &&
              imgStats.lastPassDeferred === 0 &&
              imgStats.lastPassColdStanddowns === 0
            ) {
              staticSceneCacheRef.current = {
                canvas: scratch,
                key: sceneKey,
                nodes: paintNodes,
                variables: doc.variables,
              };
            } else {
              staticSceneCacheRef.current = null;
            }
          }
        }
      }
      if (!backdropApplied) {
        // v52.5: screen paints opt into progressive image surfaces — stale
        // (soft) stretches while the refill loop sharpens, never a full-res
        // composite storm in one frame. Exports never pass this flag.
        renderDocument(ctx, paintNodes, store.rootId, {
          ...paintOptions,
          exclude: editingId === null ? undefined : [editingId],
        });
      }
      paintArtboardDropTarget(ctx, paintNodes, artboardDropTargetId, camera);
      // `nodes` lets the guide painter light up every object the current
      // guides snapped to — the Figma feedback that says which neighbour is
      // holding the moving layer. v60.0 also passes the visible world viewport
      // so off-screen highlights are culled on dense canvases.
      const guideViewportWorld: Rect | undefined =
        viewport.width > 1 && viewport.height > 1
          ? (() => {
              const tl = screenToWorld(camera, { x: 0, y: 0 });
              const br = screenToWorld(camera, { x: viewport.width, y: viewport.height });
              const pad = 48 / Math.max(camera.zoom, 1e-4);
              return {
                x: tl.x - pad,
                y: tl.y - pad,
                width: br.x - tl.x + pad * 2,
                height: br.y - tl.y + pad * 2,
              };
            })()
          : undefined;
      paintSmartGuides(ctx, smartGuides, camera, undefined, nodes, guideViewportWorld);
      paintAutoLayoutOverlay(
        ctx,
        nodes,
        selection,
        autoLayoutDropIndicator,
        camera,
        store.variables,
        activeAutoLayoutHandleId,
      );
      const motionPreviewing =
        livePlayback !== null || (effectiveRenderOverride !== undefined && !allowEditDuringOverride);
      // v37.1: while a node is being edited the selection frame must make way
      // — the box stroke and the resize/rotate handles hide for the edited
      // node, and the violet node-edit treatment below takes over. After the
      // edit ends the frame returns, refit to the shape's new bounds.
      const nodeEditing =
        !motionPreviewing &&
        pathEditId !== null &&
        paintNodes[pathEditId]?.type === 'path' &&
        !isLocked(pathEditId);
      if (!motionPreviewing) {
        // v59.0: skip painting a redundant 0° AABB over a lone Group since
        // `paintObbHandles` below paints its true oriented bounding box.
        const overlaySelection = selection.filter((id) => {
          if (nodeEditing && id === pathEditId) return false;
          if (selection.length === 1 && paintNodes[id]?.type === 'group') return false;
          return true;
        });
        paintOverlays(
          ctx,
          paintNodes,
          overlaySelection,
          hoverId,
          camera,
          undefined,
          viewport,
        );
      }
      if (nodeEditing && pathEditId !== null) {
        paintPathHandles(ctx, paintNodes, pathEditId, camera, selectedAnchors);
        // v39: the insert-preview dot rides the segment under the pointer.
        if (segmentHover !== null && gestureRef.current === null) {
          paintPathSegmentPreview(ctx, camera, segmentHover.world);
        }
      }
      const single = selection.length === 1 ? selection[0] : undefined;
      const isPointerTool = tool === 'select' || tool === 'scale';
      if (
        !motionPreviewing &&
        !prototypeMode &&
        isPointerTool &&
        single !== undefined &&
        !isLocked(single) &&
        single !== pathEditId
      ) {
        if (paintNodes[single]?.type === 'group') {
          const obb = resolveSelectionObb();
          if (obb !== null) {
            const canRotate = resolveObbRotateRoots([single]).length > 0;
            paintObbHandles(ctx, obb, camera, undefined, { showRotateHandle: canRotate });
          }
        } else if (paintNodes[single]?.type === 'line') {
          // Lines show endpoint dots, never a shape box: length and direction
          // are set by dragging an end.
          paintLineHandles(ctx, paintNodes, single, camera);
          paintRotateHandle(ctx, paintNodes, single, camera);
        } else {
          paintResizeHandles(ctx, paintNodes, single, camera);
          if (
            tool === 'select' &&
            (paintNodes[single]?.type === 'rect' ||
              paintNodes[single]?.type === 'frame' ||
              paintNodes[single]?.type === 'image')
          ) {
            paintCornerRadiusHandle(ctx, paintNodes, single, camera);
          }
          // Artboards and in-flow Auto Layout structural sub-containers (e.g.
          // Columns inside a Row/Grid) are anchored layout slots — they resize
          // cleanly without a canvas spin handle that would disturb siblings.
          if (!isArtboardId(single) && !isAnchoredAutoLayoutSlot(paintNodes, single)) {
            paintRotateHandle(ctx, paintNodes, single, camera);
          }
        }
      } else if (!motionPreviewing && !prototypeMode && isPointerTool && selection.length > 1) {
        const obb = resolveSelectionObb();
        if (obb !== null) {
          const canRotate = resolveObbRotateRoots(selection).length > 0;
          paintObbHandles(ctx, obb, camera, undefined, { showRotateHandle: canRotate });
        }
      }
      if (transformHud !== null) {
        paintTransformHud(ctx, transformHud, camera);
      }
      if (marquee !== null) {
        paintMarquee(ctx, normalizeRect(marquee.from, marquee.to), camera);
      }
      if (draft !== null) {
        paintCreateDraft(ctx, draft.shape, draft, camera);
      }
      if (penDraft.length > 0) {
        paintPathDraft(ctx, penDraft, camera, undefined, penPreviewPoint);
      }
      paintViewportFoldLines(ctx, paintNodes, store.rootId, camera, {
        hoveredArtboardId: hoveredFoldArtboardId,
        draggingArtboardId: foldDragPreview?.artboardId ?? null,
        draggingHeight: foldDragPreview?.height ?? null,
      });
      if (
        (motionPathOverlay !== undefined && motionPathOverlay.length > 0) ||
        (paintOnionGhosts !== undefined && paintOnionGhosts.length > 0)
      ) {
        paintMotionPathsOverlay(ctx, motionPathOverlay ?? [], paintOnionGhosts ?? [], camera);
      }
      if (prototypeMode) {
        paintPrototypeOverlay(
          ctx,
          paintNodes,
          store.rootId,
          doc.flows,
          selection,
          selectedInteractionId,
          prototypeWireDraft,
          camera,
        );
      }
    };

    // Publish the freshest paint closure for the resize observer (v30).
    paintRef.current = paint;

    if (gestureRef.current !== null && typeof window.requestAnimationFrame === 'function') {
      if (selection.length >= BIG_DRAG_PAINT_MIN_SELECTION) {
        // v46: time-based throttle instead of rAF for huge-selection gestures.
        // The wait is measured from the LAST painted frame, so a stream of
        // newer states cancelling and rescheduling cannot starve the paint:
        // the deadline stays anchored, and the trailing edge always paints the
        // latest closure. pointer-up clears the gesture before its final
        // commit, so the settled document takes the immediate path below.
        const schedule = (callback: () => void): number =>
          window.setTimeout(callback, Math.max(0, BIG_DRAG_PAINT_INTERVAL_MS - (performance.now() - bigDragPaintClockRef.current)));
        const paintAndStamp = (): void => {
          bigDragPaintClockRef.current = performance.now();
          paint();
        };
        return queueCoalescedPaint(
          paintFrameRef,
          schedule,
          (handle) => window.clearTimeout(handle),
          paintAndStamp,
        );
      }
      return queueCoalescedPaint(
        paintFrameRef,
        (callback) => window.requestAnimationFrame(callback),
        (handle) => window.cancelAnimationFrame(handle),
        paint,
      );
    }

    paint();
    // A pass that left stale surfaces keeps sharpening over the next frames.
    scheduleSurfaceRefill();
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, effectiveRenderOverride, camera, selection, marquee, draft, penDraft, penPreviewPoint, pathEditId, selectedAnchors, segmentHover, hoverId, smartGuides, artboardDropTargetId, autoLayoutDropIndicator, activeAutoLayoutHandleId, transformHud, sessionObbRotation, editingId, tool, assetVersion, workspaceBackground, prototypeMode, selectedInteractionId, prototypeWireDraft, hoveredFoldArtboardId, foldDragPreview, motionPathOverlay, onionSkinGhosts]);

  // v57.1: switching Motion keyframes, playing, scrubbing, or closing the timeline
  // cleanly exits Node Edit and inline text editing so stale handles never carry over.
  useEffect(() => {
    if (motionResetToken === 0) return;
    setPathEditId(null);
    setSelectedAnchors([]);
    setSegmentHover(null);
    if (editingId !== null) finishEdit(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [motionResetToken]);

  // Inline text editing runs inside one transaction that this component owns:
  // keystrokes stream into it, commit folds them into a single history entry,
  // cancel rolls the whole session back.
  const finishEdit = (commit: boolean): void => {
    if (editTxnRef.current) {
      if (commit) store.commitTransaction();
      else store.cancelTransaction();
      editTxnRef.current = false;
    }
    // A fresh T-tool layer owns an outer transaction that began at creation.
    // Keeping it open until this session resolves makes Add + first typing one
    // history entry, while an empty/cancelled layer disappears without a
    // second "Delete" entry (and without leaving an orphaned transaction).
    if (createdTextRef.current !== null) {
      const created = createdTextRef.current;
      createdTextRef.current = null;
      const ownsCreationTransaction = createdTextTransactionRef.current;
      createdTextTransactionRef.current = false;
      const createdNode = store.getNode(created);
      const keep =
        commit &&
        createdNode !== undefined &&
        createdNode.type === 'text' &&
        createdNode.text !== '';
      if (ownsCreationTransaction) {
        if (keep) store.commitTransaction();
        else store.cancelTransaction();
      } else if (!keep && createdNode !== undefined) {
        // Defensive fallback for a session created by an older caller. The
        // normal path above never creates a separate history entry.
        store.remove(created, 'Delete');
      }
      if (!keep) onSelectionChange(selection.filter((id) => id !== created));
    }
    onEditingChange(null);
  };

  useEffect(() => {
    if (editingId === null) {
      if (editTxnRef.current) {
        store.commitTransaction();
        editTxnRef.current = false;
      }
      return;
    }
    if (store.getNode(editingId)?.type !== 'text') return;
    store.beginTransaction('Edit text');
    editTxnRef.current = true;
    return () => {
      if (editTxnRef.current) {
        store.commitTransaction();
        editTxnRef.current = false;
      }
    };
  }, [editingId, store]);

  // Wheel zoom/pan as a native non-passive listener: React's wheel handlers
  // are passive, so preventDefault would warn and the page would scroll.
  //
  // v26 perf: trackpads fire several wheel events per animation frame, and
  // every event used to run its own synchronous renderDocument raster plus a
  // full EditorShell render — the "zoom feels heavy" report. The camera is
  // now composed onto the LATEST pending camera and flushed at most once per
  // animation frame, so one gesture frame costs exactly one paint regardless
  // of how many wheel events arrived inside it.
  //
  // v34 perf: the listener used to be re-registered after EVERY render (the
  // effect had no dep array) — during a drag that is an add/remove plus a
  // closure allocation on every pointer event, for nothing. The camera and
  // the callback now ride refs, so the listener attaches once per mount.
  const wheelCameraRef = useRef(camera);
  wheelCameraRef.current = camera;
  const wheelCameraChangeRef = useRef(onCameraChange);
  wheelCameraChangeRef.current = onCameraChange;
  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    let pendingCamera: Camera | null = null;
    let frame: number | null = null;

    const flush = (): void => {
      frame = null;
      const next = pendingCamera;
      pendingCamera = null;
      if (next !== null) wheelCameraChangeRef.current(next);
    };

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      cancelFocusGlideRef.current();
      // Compose onto the pending camera (not the stale closure one) so
      // consecutive events inside the same frame chain correctly.
      const base = pendingCamera ?? wheelCameraRef.current;
      // v52.7: PAN joins the zoom fast path. Any camera motion now keeps the
      // painter's surface builds deferred — images entering the viewport
      // during a pan composite straight from their decoded bitmaps (sharp,
      // allocation-free) instead of triggering a mid-motion resample, and
      // the settle timer below sharpens the cache a beat after the motion
      // stops. Before this, a pan at deep zoom paid a 5-15 ms resample every
      // time a new photo slid into view — the "pan at max zoom lags" report.
      markImageResampleGesture();
      scheduleImageSettle();
      if (event.ctrlKey || event.metaKey) {
        // Zoom fast path: keep the painter reusing cached image surfaces for
        // a short window after the last wheel event (see painter.ts).
        const rect = canvas.getBoundingClientRect();
        const clientPoint = { x: event.clientX - rect.left, y: event.clientY - rect.top };
        // WebView2 can report clientX/clientY as 0 for a trackpad gesture;
        // offsetX/offsetY still identify the pointer inside the canvas. Never
        // silently fall back to the document origin, which makes zoom jump to
        // the upper-left corner.
        const offsetPoint = { x: event.offsetX, y: event.offsetY };
        const point =
          clientPoint.x >= 0 &&
          clientPoint.y >= 0 &&
          clientPoint.x <= rect.width &&
          clientPoint.y <= rect.height
            ? clientPoint
            : offsetPoint;
        const anchor = {
          x: Math.min(rect.width, Math.max(0, Number.isFinite(point.x) ? point.x : rect.width / 2)),
          y: Math.min(rect.height, Math.max(0, Number.isFinite(point.y) ? point.y : rect.height / 2)),
        };
        const rawDeltaY =
          event.deltaMode === 1
            ? event.deltaY * 16
            : event.deltaMode === 2
              ? event.deltaY * 240
              : event.deltaY;
        const isTrackpadPinch = event.deltaMode === 0 && Math.abs(rawDeltaY) < 40;
        const zoomFactor = isTrackpadPinch
          ? Math.exp(-rawDeltaY * 0.01)
          : Math.exp(-Math.sign(rawDeltaY) * Math.min(Math.abs(rawDeltaY), 120) * 0.0022);
        pendingCamera = zoomAt(base, anchor, zoomFactor, MIN_ZOOM, MAX_ZOOM);
      } else {
        pendingCamera = panByScreen(base, { x: -event.deltaX, y: -event.deltaY });
      }
      if (frame !== null) return;
      if (typeof window.requestAnimationFrame === 'function') {
        frame = window.requestAnimationFrame(flush);
      } else {
        // No rAF (test environments): apply directly, one event one update.
        flush();
      }
    };

    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      canvas.removeEventListener('wheel', onWheel);
      if (frame !== null) {
        window.cancelAnimationFrame(frame);
        frame = null;
      }
      // Never leave the final zoom step behind a scheduled frame.
      if (pendingCamera !== null) {
        const next = pendingCamera;
        pendingCamera = null;
        wheelCameraChangeRef.current(next);
      }
      cancelFocusGlideRef.current();
    };
  }, [scheduleImageSettle]);

  const endGesture = (): void => {
    const gesture = gestureRef.current;
    // v52.14: release the panel pause before the transaction close — the
    // release emit (if writes landed) and the closing notify both reach the
    // panels, so the final document always re-renders them.
    if (gesture !== null && panelPausedGestures.delete(gesture)) {
      store.endPanelPause();
    }
    gestureRef.current = null;
    dropGestureFrame(gestureFrameStateRef.current);
    setMarquee(null);
    setSmartGuides([]);
    setArtboardDropTargetId(null);
    setAutoLayoutDropIndicator(null);
    setTransformHud(null);
    activeDragObbRef.current = null;
    setPrototypeWireDraft(null);
    prototypeWireTargetRef.current = null;
    setFoldDragPreview(null);
    if (gesture === null) return;
    try {
      if (gesture.kind === 'move') {
        const invalidInstanceDrop = [...gesture.targets.keys()].some((id) => {
          const node = store.getNode(id);
          if (node?.instanceId === undefined) return false;
          const owner = artboardOwner(store.nodes, id, artboards);
          return owner === null || owner !== gesture.targetArtboardId;
        });
        if (invalidInstanceDrop) {
          // Position updates are part of the open gesture transaction. Cancelling
          // it restores both the original coordinates and parent, and creates no
          // history entry or structural override.
          store.cancelTransaction();
          if (gesture.kind === 'move') setPanning(false);
          return;
        }
        const drop = gesture.autoLayoutDrop ?? null;
        if (drop !== null && store.getNode(drop.frameId) !== undefined) {
          // A canvas drop is one ordered block, not a sequence of independent
          // same-index moves. Releasing a multi-selection such as [b,c] at
          // index 0 must produce [b,c,a,d], never [c,b,a,d]. The shared
          // placement path also preserves the selected order across a
          // cross-parent reparent and keeps the Layers Panel and Canvas
          // semantics identical.
          const movingIds = [...gesture.targets.keys()].filter((id) => {
            const node = store.getNode(id);
            if (node === undefined) return false;
            if (node.type === 'frame' && node.isArtboard) return false;
            if (isAnchoredAutoLayoutSlot(store.nodes, id) && node.parent !== drop.frameId) {
              return false;
            }
            return canReparent(store.nodes, id, drop.frameId);
          });
          if (movingIds.length > 0) {
            placeRows(store, drop.frameId, movingIds, drop.insertIndex, 'Move');
            if (drop.positioning === 'absolute') {
              store.updateMany(
                movingIds
                  .filter((id) => effectiveLayoutPositioning(store.getNode(id)!) !== 'absolute')
                  .map((id) => ({ id, patch: { layoutPositioning: 'absolute' as const } })),
                'Ignore Auto Layout',
              );
            }
            store.reflowAutoLayout(drop.frameId, drop.positioning === 'absolute' ? 'Ignore Auto Layout' : 'Move');
            if (drop.positioning === 'absolute') {
              // The move transaction started before the modifier was known;
              // keep the single history entry user-facing as the action that
              // actually committed the drop, rather than leaving it labelled
              // "Move" after the absolute override was applied.
              store.relabelTransaction('Ignore Auto Layout');
            }
          }
        } else {
          const destination = gesture.targetArtboardId ?? store.rootId;
          const reflowAnchoredParents = new Set<NodeId>();
          for (const id of gesture.targets.keys()) {
            const node = store.getNode(id);
            if (node === undefined) continue;
            if (node.type === 'frame' && node.isArtboard) continue;
            // Anchored Auto Layout structural sub-containers (e.g. Columns inside a
            // Row/Grid) never detach onto the Artboard/Pasteboard on canvas drag;
            // snap them cleanly back into their parent Auto Layout slot instead.
            if (isAnchoredAutoLayoutSlot(store.nodes, id) && node.parent !== null) {
              reflowAnchoredParents.add(node.parent);
              continue;
            }
            if (node.parent === destination) continue;
            if (node.instanceId !== undefined) {
              const owner = artboardOwner(store.nodes, id, artboards);
              if (owner === null || owner !== gesture.targetArtboardId) continue;
            }
            const parentNode = node.parent === null ? undefined : store.getNode(node.parent);
            // If the node was an in-flow child of an Auto Layout frame and was dragged outside it,
            // reparent it out to the enclosing Frame or Artboard!
            if (isAutoLayoutFrame(parentNode) && effectiveLayoutPositioning(node) === 'auto') {
              const fallbackTarget = parentNode.parent ?? destination;
              const outTarget =
                artboardOwner(store.nodes, fallbackTarget, artboards) === gesture.targetArtboardId
                  ? fallbackTarget
                  : destination;
              store.move(id, outTarget, undefined, 'Move');
              continue;
            }
            // If the node is inside a regular nested Frame or Group that already belongs to the
            // target Artboard, keep it in its nested parent unless it crossed to a different Artboard!
            const currentOwner = artboardOwner(store.nodes, id, artboards);
            if (node.parent !== store.rootId && currentOwner === gesture.targetArtboardId) {
              continue;
            }
            store.move(id, destination, undefined, 'Move');
          }
          for (const parentId of reflowAnchoredParents) {
            store.reflowAutoLayout(parentId, 'Move');
          }
        }
      }
      if (
        gesture.kind === 'move' ||
        gesture.kind === 'resize-multi' ||
        gesture.kind === 'rotate-multi' ||
        ((gesture.kind === 'resize-single' ||
          gesture.kind === 'corner-radius' ||
          gesture.kind === 'autolayout-handle') &&
          gesture.active) ||
        (gesture.kind === 'line-endpoint' && gesture.active) ||
        (gesture.kind === 'path-node' && gesture.active) ||
        // v52.3: the insert (if any) committed inside the transaction at
        // release; endGesture closes it into the history entry.
        (gesture.kind === 'path-segment' && gesture.active) ||
        (gesture.kind === 'rotate' && gesture.active)
      ) {
        store.commitTransaction();
      }
      if (gesture.kind === 'autolayout-handle') {
        setActiveAutoLayoutHandleId(null);
      }
    } finally {
      // Self-heal: a throw above (a reparent guard, a listener error) must
      // never orphan the open gesture transaction. With depth stuck above
      // zero the store refuses undo/redo forever and history silently dies
      // mid-session — losing one drag beats losing the undo stack.
      if (store.hasOpenTransaction) store.cancelTransaction();
    }
    // Locked-only drags never opened a transaction: nothing to close.
    if (gesture.kind === 'pan') {
      setPanning(false);
      // v52.7: the pan drag kept surface builds deferred; one beat after the
      // motion stops, sharpen everything the pan exposed.
      scheduleImageSettle();
    }
  };

  const exitPathEdit = (id: NodeId | null): void => {
    if (
      id !== null &&
      transientConvertedNodeRef.current === id &&
      !pathEditedSinceEnterRef.current &&
      store.undoLabel === 'Convert to vector'
    ) {
      transientConvertedNodeRef.current = null;
      pathEditedSinceEnterRef.current = false;
      store.undo();
    } else {
      transientConvertedNodeRef.current = null;
      pathEditedSinceEnterRef.current = false;
    }
    setPathEditId(null);
  };

  const cancelDrag = (): boolean => {
    const gesture = gestureRef.current;
    // v52.14: same pause-release contract as endGesture — cancel paths notify
    // through cancelTransaction, and the release emit covers the rest.
    if (gesture !== null && panelPausedGestures.delete(gesture)) {
      store.endPanelPause();
    }
    dropGestureFrame(gestureFrameStateRef.current);
    if (gesture === null) {
      if (penRef.current !== null) {
        setPenSession(null);
        return true;
      }
      // v39: the first Escape with selected anchors clears the selection;
      // the next one exits node edit as before.
      if (pathEditId !== null && selectedAnchors.length > 0) {
        setSelectedAnchors([]);
        return true;
      }
      if (pathEditId !== null) {
        exitPathEdit(pathEditId);
        return true;
      }
      // Idle Escape with a creation tool out exits back to select, Figma-style.
      if (isCreateTool(tool) || tool === 'pen') {
        onToolChange('select');
        return true;
      }
      return false;
    }
    if (
      gesture.kind === 'move' ||
      gesture.kind === 'resize-multi' ||
      gesture.kind === 'rotate-multi' ||
      ((gesture.kind === 'resize-single' ||
        gesture.kind === 'corner-radius' ||
        gesture.kind === 'autolayout-handle') &&
        gesture.active) ||
      (gesture.kind === 'line-endpoint' && gesture.active) ||
      (gesture.kind === 'path-node' && gesture.active) ||
      // v52.3: a cancelled segment press committed nothing — cancel, and
      // never leave the press-time transaction orphaned open.
      (gesture.kind === 'path-segment' && gesture.active) ||
      (gesture.kind === 'rotate' && gesture.active)
    ) {
      store.cancelTransaction();
    }
    gestureRef.current = null;
    setMarquee(null);
    setSmartGuides([]);
    setArtboardDropTargetId(null);
    // v53.2 (review B1): a cancelled drag must clear the Auto Layout drop
    // indicator too — endGesture resets it, but this path missed it, leaving
    // the purple insertion bar + container highlight stuck on the canvas
    // after Escape/pointercancel until the next gesture repainted.
    setAutoLayoutDropIndicator(null);
    setActiveAutoLayoutHandleId(null);
    setTransformHud(null);
    activeDragObbRef.current = null;
    if (gesture.kind === 'rotate-multi') {
      setSessionObbRotation(gesture.obb0.rotation);
    }
    setDraft(null);
    setPrototypeWireDraft(null);
    prototypeWireTargetRef.current = null;
    if (penRef.current !== null) setPenSession(null);
    if (gesture.kind === 'pan') {
      setPanning(false);
      // v52.7: same settle contract as the committed pan end above.
      scheduleImageSettle();
    }
    return true;
  };

  // Escape route for App-level key handling. This effect owns the ref: gesture
  // end/cancel must NOT null it, because no-commit endings (clicks, cancels)
  // schedule no render to restore it — and a dead ref silently eats idle Escape.
  useEffect(() => {
    dragCancelRef.current = cancelDrag;
    return () => {
      dragCancelRef.current = null;
    };
  });

  useEffect(() => {
    if (pathEditId !== null && !selection.includes(pathEditId)) {
      exitPathEdit(pathEditId);
    }
  }, [pathEditId, selection]);

  // v39: node-edit ends (exit, undo, reselect) — drop the anchor selection
  // and the segment preview with it; stale indices must never survive.
  useEffect(() => {
    if (pathEditId === null) {
      setSelectedAnchors((current) => (current.length === 0 ? current : []));
      setSegmentHover((current) => (current === null ? current : null));
    }
  }, [pathEditId]);

  // v39 / v67 — Delete/Backspace with selected anchors removes THOSE anchors
  // across any contour in one undo step. Capture phase beats the shell's window
  // listener (which would otherwise delete the whole node).
  const deleteSelectedAnchorsRef = useRef<() => void>(() => {});
  deleteSelectedAnchorsRef.current = () => {
    const id = pathEditId;
    if (id === null || selectedAnchors.length === 0 || isLocked(id)) return;
    const node = nodes[id];
    if (node?.type !== 'path') return;
    const byContour = new Map<number, number[]>();
    for (const key of selectedAnchors) {
      const sep = key.indexOf(':');
      const ci = sep === -1 ? 0 : Number(key.slice(0, sep));
      const idx = sep === -1 ? Number(key) : Number(key.slice(sep + 1));
      if (!Number.isInteger(ci) || !Number.isInteger(idx)) continue;
      const list = byContour.get(ci);
      if (list === undefined) byContour.set(ci, [idx]);
      else list.push(idx);
    }
    if (byContour.size === 0) return;
    let changed = false;
    const nextContours = node.contours.map((contour, ci) => {
      const indices = byContour.get(ci);
      if (indices === undefined || indices.length === 0) return contour;
      const pruned = deleteAnchorsFromPoints(contour.points, contour.closed, indices);
      if (pruned === null) return contour;
      changed = true;
      return { ...contour, points: pruned };
    });
    if (!changed) return;
    pathEditedSinceEnterRef.current = true;
    transientConvertedNodeRef.current = null;
    store.beginTransaction('Delete anchor');
    const refit = refitPathBox({ ...node, contours: nextContours });
    if (refit !== null) {
      store.update(
        id,
        {
          position: refit.position,
          size: refit.size,
          contours: refit.contours,
          ...(refit.contours[0] === undefined ? {} : { points: refit.contours[0].points }),
        },
        'Delete anchor',
      );
    } else {
      store.update(
        id,
        {
          contours: nextContours,
          ...(nextContours[0] === undefined ? {} : { points: nextContours[0].points }),
        },
        'Delete anchor',
      );
    }
    store.commitTransaction();
    setSelectedAnchors([]);
  };
  useEffect(() => {
    if (pathEditId === null) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Delete' && event.key !== 'Backspace') return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      // With no anchors selected the shell keeps today's behaviour (delete
      // the node); only an anchor selection diverts the key to anchor removal.
      if (selectedAnchors.length === 0) return;
      deleteSelectedAnchorsRef.current();
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [pathEditId, selectedAnchors.length]);

  /** World point into a creation parent's local space (root is identity). */
  const toCreationLocal = (parentId: NodeId, point: Vec2): Vec2 => {
    if (parentId === store.rootId) return point;
    return toInversePoint(worldMatrix(nodes, parentId), point) ?? point;
  };

  /** Creation preview in world space: the local rect reprojected, so parents with rotation preview honestly. */
  const creationWorldRect = (
    gesture: CreateGesture,
    cursor: Vec2,
    modifiers: { shiftKey: boolean; altKey: boolean },
  ): { x: number; y: number; width: number; height: number } => {
    const local = creationRect(
      toCreationLocal(gesture.parentId, gesture.anchorWorld),
      toCreationLocal(gesture.parentId, cursor),
      { square: modifiers.shiftKey, centered: modifiers.altKey },
    );
    if (gesture.parentId === store.rootId) return local;
    return transformRect(worldMatrix(nodes, gesture.parentId), local);
  };

  const translateCreationRect = (
    worldRect: { x: number; y: number; width: number; height: number },
    delta: Vec2,
  ): { x: number; y: number; width: number; height: number } => ({
    x: worldRect.x + delta.x,
    y: worldRect.y + delta.y,
    width: worldRect.width,
    height: worldRect.height,
  });

  /** v60.0: visible world viewport padded by 48 screen px for Smart Guide culling. */
  const getSnapViewportWorld = (): Rect | undefined => {
    const canvas = canvasRef.current;
    if (canvas === null) return undefined;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return undefined;
    const tl = screenToWorld(camera, { x: 0, y: 0 });
    const br = screenToWorld(camera, { x: rect.width, y: rect.height });
    const pad = 48 / Math.max(camera.zoom, 1e-4);
    return {
      x: tl.x - pad,
      y: tl.y - pad,
      width: br.x - tl.x + pad * 2,
      height: br.y - tl.y + pad * 2,
    };
  };

  /** v60.0: resolves Smart Guides active state; Ctrl/Cmd temporarily inverts the user toggle. */
  const isSnapActive = (event: { ctrlKey?: boolean; metaKey?: boolean }): boolean => {
    const modifierHeld = Boolean(event.ctrlKey || event.metaKey);
    return smartGuidesEnabled ? !modifierHeld : modifierHeld;
  };

  const penSnapCacheRef = useRef<{
    nodes: NodeMap;
    parentId: NodeId;
    artboards: readonly NodeId[];
    candidateIds: readonly NodeId[];
    context: SnapMoveContext;
  } | null>(null);

  /** Creation uses the same contextual field as Move, but only as a
   * reversible translation of the draft — for rects the draft world rect
   * itself, for lines the world bounds their ink is about to occupy. */
  const creationCandidateIds = (gesture: CreateGesture): readonly NodeId[] => {
    if (gesture.guideCandidateIds !== undefined && gesture.guideCandidateIds !== null) {
      return gesture.guideCandidateIds;
    }
    const virtualId = '__smartguide_create_scope__' as NodeId;
    const virtual = createRect({ id: virtualId, parent: gesture.parentId });
    const scoped = smartGuideCandidateIds(
      { ...doc.nodes, ...nodes, [virtualId]: virtual },
      [virtualId],
      artboards,
    );
    gesture.guideCandidateIds = scoped;
    return scoped;
  };

  const creationSnapContext = (gesture: CreateGesture): SnapMoveContext => {
    if (gesture.snapContext !== undefined && gesture.snapContext !== null) {
      return gesture.snapContext;
    }
    const candidateIds = creationCandidateIds(gesture);
    const context = buildCreateSnapContext(nodes, gesture.parentId, artboards, candidateIds);
    gesture.snapContext = context;
    return context;
  };

  const snapCreationRect = (
    gesture: CreateGesture,
    worldRect: { x: number; y: number; width: number; height: number },
    snapEnabled = true,
  ) => {
    const viewportWorld = getSnapViewportWorld();
    const result = snapCreate(nodes, worldRect, {
      parentId: gesture.parentId,
      zoom: camera.zoom,
      candidateIds: creationCandidateIds(gesture),
      artboardIds: artboards,
      snapEnabled,
      context: creationSnapContext(gesture),
      ...(viewportWorld === undefined ? {} : { viewport: viewportWorld }),
      ...(gesture.snapKeys === undefined ? {} : { stickyMatches: gesture.snapKeys }),
    });
    gesture.snapKeys = { ...result.drivingMatches };
    return {
      result,
      rect: translateCreationRect(worldRect, result.delta),
    };
  };

  /**
   * v65.0 Figma-style edge-pinned creation snap for dragged boxes: keeps the
   * start corner fixed while snapping only the dragging corner edge(s) when
   * inside an unrotated coordinate space.
   */
  const snapDraggedCreationRect = (
    gesture: CreateGesture,
    cursorWorld: Vec2,
    worldRect: { x: number; y: number; width: number; height: number },
    modifiers: { readonly shiftKey: boolean; readonly altKey: boolean },
    snapEnabled = true,
  ) => {
    const rotatedParent =
      gesture.parentId !== store.rootId && Math.abs(parentRotation(nodes, gesture.parentId)) > 1e-4;
    if (rotatedParent) {
      const legacy = snapCreationRect(gesture, worldRect, snapEnabled);
      return {
        rect: legacy.rect,
        guides: legacy.result.guides,
        mode: 'translate' as const,
        delta: legacy.result.delta,
      };
    }
    const viewportWorld = getSnapViewportWorld();
    const result = snapCreateRect(
      nodes,
      gesture.anchorWorld,
      cursorWorld,
      worldRect,
      { square: modifiers.shiftKey, centered: modifiers.altKey },
      {
        parentId: gesture.parentId,
        zoom: camera.zoom,
        candidateIds: creationCandidateIds(gesture),
        artboardIds: artboards,
        snapEnabled,
        context: creationSnapContext(gesture),
        ...(viewportWorld === undefined ? {} : { viewport: viewportWorld }),
        ...(gesture.snapKeys === undefined ? {} : { stickyMatches: gesture.snapKeys }),
      },
    );
    gesture.snapKeys = { ...result.drivingMatches };
    return {
      rect: result.rect,
      guides: result.guides,
      mode: 'edge' as const,
      delta: { x: result.rect.x - worldRect.x, y: result.rect.y - worldRect.y },
    };
  };

  /** Solves a line draft through the exact pipeline the commit uses: the
   * angle/axis construction first (Shift 45°, Alt centered, near-axis
   * magnet), then the same exact-only Smart-Guide field Move applies once
   * the line exists — fed with the world bounds the ink is about to occupy,
   * so a drawn line snaps to precisely the anchors it will keep matching
   * when Move drags it later. */
  const solveLineDraft = (
    gesture: CreateGesture,
    anchorWorld: Vec2,
    cursorWorld: Vec2,
    modifiers: { shiftKey: boolean; altKey: boolean },
    snapEnabled: boolean,
  ) => {
    const viewportWorld = getSnapViewportWorld();
    return snapCreateLine(
      nodes,
      lineGeometry(
        toCreationLocal(gesture.parentId, anchorWorld),
        toCreationLocal(gesture.parentId, cursorWorld),
        {
          square: modifiers.shiftKey,
          centered: modifiers.altKey,
          snap: LINE_AXIS_SNAP_PX / camera.zoom,
          strokeWidth: DEFAULT_LINE_WIDTH,
        },
      ),
      {
        parentId: gesture.parentId,
        zoom: camera.zoom,
        candidateIds: creationCandidateIds(gesture),
        artboardIds: artboards,
        snapEnabled,
        context: creationSnapContext(gesture),
        ...(viewportWorld === undefined ? {} : { viewport: viewportWorld }),
        ...(gesture.snapKeys === undefined ? {} : { stickyMatches: gesture.snapKeys }),
        strokeWidth: DEFAULT_LINE_WIDTH,
        toWorld: (point) =>
          gesture.parentId === store.rootId
            ? point
            : applyToPoint(worldMatrix(nodes, gesture.parentId), point),
        toLocal: (point) => toCreationLocal(gesture.parentId, point),
      },
    );
  };

  /** Parent-local LineFrame → world draft placement: the centre through the
   * parent's matrix, the direction plus the parent's own rotation. Never a
   * bounding box: a rotated draft stays turned. */
  const lineWorldDraft = (parentId: NodeId, frame: LineFrame) => {
    const { width, height } = frame.size;
    if (parentId === store.rootId) {
      return { ...frame.position, width, height, rotation: frame.rotation };
    }
    const center = applyToPoint(worldMatrix(nodes, parentId), {
      x: frame.position.x + width / 2,
      y: frame.position.y + height / 2,
    });
    return {
      x: center.x - width / 2,
      y: center.y - height / 2,
      width,
      height,
      rotation: worldRotation(nodes, parentId) + frame.rotation,
    };
  };

  const setPenSession = (session: PenSession | null): void => {
    penRef.current = session;
    setPenDraft(session?.points ?? []);
    if (session === null) {
      setPenPreviewPoint(null);
      setSmartGuides((current) => (current.length === 0 ? current : []));
    }
    onPenHistoryChange();
  };

  /** Commits the current multi-click pen session as an open or closed path. */
  const finishPen = (closed: boolean, returnToSelect = true): void => {
    const session = penRef.current;
    if (session === null || session.points.length < 2 || (closed && session.points.length < 3)) return;
    setPenSession(null);
    const localPoints: PathPoint[] = session.points.map((point) => {
      const localPos = toCreationLocal(session.parentId, point);
      return {
        x: localPos.x,
        y: localPos.y,
        ...(point.handleIn === undefined
          ? {}
          : { handleIn: toCreationLocal(session.parentId, point.handleIn) }),
        ...(point.handleOut === undefined
          ? {}
          : { handleOut: toCreationLocal(session.parentId, point.handleOut) }),
      };
    });
    const name = creationName(nodes, session.parentId, 'Vector');
    const node = createPathFromPoints(localPoints, { name, closed });
    let addedId: NodeId | null = null;
    store.transact(`Add ${name}`, () => {
      addedId = store.add(node, session.parentId, undefined, `Add ${name}`).id;
    });
    if (addedId !== null) onSelectionChange([addedId]);
    if (returnToSelect) onToolChange('select');
  };

  // A tool switch resolves the local draft immediately. A valid open draft is
  // committed so changing tools cannot silently lose user work; a one-point
  // draft is not a path and is cancelled. Escape remains the explicit cancel.
  useEffect(() => {
    if (tool === 'pen') return;
    const session = penRef.current;
    if (session === null) return;
    if (session.points.length >= 2) finishPen(false, false);
    else setPenSession(null);
  }, [tool]);

  /** Solves Smart Guide snapping for the Pen tool cursor against siblings, artboards, and earlier draft points. */
  const snapPenPoint = (
    rawWorld: Vec2,
    parentId: NodeId,
    draftPoints: readonly Vec2[],
    snapEnabled: boolean,
  ) => {
    let cached = penSnapCacheRef.current;
    if (
      cached === null ||
      cached.nodes !== nodes ||
      cached.parentId !== parentId ||
      cached.artboards !== artboards
    ) {
      const virtualId = '__smartguide_pen_scope__' as NodeId;
      const virtual = createRect({ id: virtualId, parent: parentId });
      const candidateIds = smartGuideCandidateIds(
        { ...doc.nodes, ...nodes, [virtualId]: virtual },
        [virtualId],
        artboards,
      );
      const context = buildCreateSnapContext(nodes, parentId, artboards, candidateIds);
      cached = { nodes, parentId, artboards, candidateIds, context };
      penSnapCacheRef.current = cached;
    }
    const viewportWorld = getSnapViewportWorld();
    return snapLineEndpointDrag(nodes, rawWorld, {
      zoom: camera.zoom,
      candidateIds: cached.candidateIds,
      artboardIds: artboards,
      excludeIds: [],
      context: cached.context,
      ...(viewportWorld === undefined ? {} : { viewport: viewportWorld }),
      extraPoints: draftPoints.map((point, idx) => ({
        point,
        sourceId: `__pen_draft_${idx}__` as NodeId,
      })),
      snapEnabled,
    });
  };

  /** Starts or advances the multi-click / click-drag Bézier pen session. */
  const handlePenClick = (
    world: Vec2,
    detail: number,
    downClient: Vec2,
    snapEnabled = true,
  ): void => {
    const session = penRef.current;
    if (session !== null && detail >= 2) {
      finishPen(false);
      return;
    }
    const parentId = session !== null ? session.parentId : resolveCreationParent(nodes, store.rootId, world);
    if (session !== null && session.points.length >= 3) {
      const first = session.points[0];
      if (first !== undefined && Math.hypot(first.x - world.x, first.y - world.y) <= 8 / camera.zoom) {
        gestureRef.current = {
          kind: 'pen-drag',
          closing: true,
          downClient,
          anchorWorld: { x: first.x, y: first.y },
          dragged: false,
        };
        return;
      }
    }
    const snapped = snapPenPoint(world, parentId, session?.points ?? [], snapEnabled);
    const pointWorld = { x: world.x + snapped.delta.x, y: world.y + snapped.delta.y };
    setSmartGuides(snapped.guides);
    setPenPreviewPoint(pointWorld);
    if (session === null) {
      const resolvedParent = resolveCreationParent(nodes, store.rootId, pointWorld);
      setPenSession(startPenDraft(resolvedParent, pointWorld));
    } else {
      setPenSession(addPenDraftPoint(session, pointWorld));
    }
    gestureRef.current = {
      kind: 'pen-drag',
      closing: false,
      downClient,
      anchorWorld: pointWorld,
      dragged: false,
    };
  };

  /**
   * v47: shared placement tail of every route that puts imported content on
   * the canvas (small OS imports, Assets-panel placements). Lays `items` out
   * as ONE row — each file keeps its natural aspect capped at the per-image
   * maxima — centred on the drop point (or the target artboard's midline),
   * inserts everything as a single history entry, and returns the new root
   * ids in row order.
   */
  const placeItemsAsRow = (items: ImportedBatchItem[], atWorld: Vec2 | undefined, label: string): NodeId[] => {
    const currentNodes = store.nodes;
    // v36.6 drag-drop: files land exactly where they were released. The parent
    // is whichever frame owns the drop point — the same parent a shape stamped
    // there would resolve to — and the row is centred on the drop point in
    // that parent's local space. The File-menu picker keeps its selection-
    // based target: the selected artboard, else the first artboard, else root.
    const targetArtboardId =
      atWorld === undefined
        ? (selection
            .map((id) => artboardOwner(currentNodes, id, artboards))
            .find((id): id is NodeId => id !== null) ??
          artboards.find((id) => currentNodes[id]?.type === 'frame') ??
          null)
        : null;
    const parentId =
      atWorld !== undefined
        ? resolveCreationParent(currentNodes, store.rootId, atWorld)
        : (targetArtboardId ?? store.rootId);
    const parentNode = currentNodes[parentId];
    // Row placement: an import batch lands as ONE row of images, side by
    // side, vertically centred on the target's midline. Each file keeps its
    // natural aspect, capped at the same per-image maxima as before.
    const fittedSizes = items.map((item) =>
      item.kind === 'image'
        ? fitImportSize(
            item.naturalSize.width,
            item.naturalSize.height,
            IMPORT_GRID_MAX_CELL_WIDTH,
            IMPORT_GRID_MAX_CELL_HEIGHT,
          )
        : fitImportSize(
            item.bounds.width,
            item.bounds.height,
            IMPORT_GRID_MAX_CELL_WIDTH,
            IMPORT_GRID_MAX_CELL_HEIGHT,
          ),
    );
    const rowHeight = Math.max(1, ...fittedSizes.map((size) => size.height));
    const rowWidth =
      fittedSizes.reduce((total, size) => total + size.width, 0) +
      IMPORT_ROW_GAP * (items.length - 1);
    const center =
      atWorld !== undefined
        ? toCreationLocal(parentId, atWorld)
        : parentNode?.type === 'frame'
          ? { x: parentNode.size.width / 2, y: parentNode.size.height / 2 }
          : { x: 0, y: 0 };
    const rowOrigin = { x: center.x - rowWidth / 2, y: center.y - rowHeight / 2 };
    const addedRoots: NodeId[] = [];

    store.transact(label, () => {
      let cursorX = rowOrigin.x;
      items.forEach((item, index) => {
        const size = fittedSizes[index] ?? { width: 1, height: 1 };
        const cellOrigin = {
          x: cursorX,
          y: rowOrigin.y + (rowHeight - size.height) / 2,
        };
        cursorX += size.width + IMPORT_ROW_GAP;
        if (item.kind === 'image') {
          const node = createImage({
            // The layer inherits the FILE's name (extension stripped), not a
            // generic "Image". Live store nodes keep same-base files unique
            // within one batch ("logo", "logo 2").
            name: creationName(store.nodes, parentId, imageLayerName(item.fileName)),
            src: '',
            assetId: item.assetId,
            assetMetadata: {
              mime: item.mime,
              byteLength: item.byteLength,
              width: item.naturalSize.width,
              height: item.naturalSize.height,
            },
            size,
            position: cellOrigin,
            fit: 'cover',
          });
          addedRoots.push(store.add(node, parentId, undefined, label).id);
          return;
        }

        const sourceBounds = item.bounds;
        const scale = Math.min(
          size.width / Math.max(1e-6, sourceBounds.width),
          size.height / Math.max(1e-6, sourceBounds.height),
        );
        const translation = cellOrigin;
        const rootId = item.result.roots[0];
        if (rootId === undefined) return;
        const rootSource = item.result.nodes[rootId];
        if (rootSource === undefined) return;
        const root = scaleImportedNode(
          rootSource,
          rootId,
          rootId,
          sourceBounds,
          scale,
          translation,
          rootSource.type === 'group',
        );
        const added = store.add(
          { ...root, parent: null, children: [] } as SceneNode,
          parentId,
          undefined,
          label,
        );
        addedRoots.push(added.id);
        for (const descendantId of descendantsOf(item.result.nodes, rootId)) {
          const descendant = item.result.nodes[descendantId];
          if (descendant === undefined || descendant.parent === null) continue;
          const scaled = scaleImportedNode(
            descendant,
            descendantId,
            rootId,
            sourceBounds,
            scale,
            translation,
            rootSource.type === 'group',
          );
          store.add(
            { ...scaled, parent: null, children: [] } as SceneNode,
            added.id,
            undefined,
            label,
          );
        }
      });
    });

    return addedRoots;
  };

  /**
   * v47: places Assets-library entries onto the canvas — the drop target of
   * a panel drag, the "Place" button, and double-click all funnel here.
   * Raster entries place straight from their content-addressed bytes; SVG
   * entries are re-parsed from their stored text at placement time (the
   * library stores bytes, not scene nodes).
   */
  const placeLibraryEntries = async (assetIds: readonly string[], atWorld?: Vec2): Promise<void> => {
    if (assetIds.length === 0) return;
    const entries = store.document.library;
    // v48: index by asset id once — a "place all" of a 500-entry library
    // used to be an O(n²) scan across the id loop.
    const byId = new Map(entries.map((candidate) => [candidate.assetId, candidate]));
    const items: ImportedBatchItem[] = [];
    for (const assetId of assetIds) {
      const entry = byId.get(assetId);
      if (entry === undefined || !store.assetStore.has(assetId)) continue;
      if (/svg/i.test(entry.mime)) {
        const source = await store.assetStore.getSource(assetId);
        if (source === null) continue;
        const text = await source.text();
        const result = parseSvgToScene(text, entry.name);
        const content = svgContentBounds(result);
        const bounds =
          content ??
          ({ x: 0, y: 0, width: Math.max(1, result.width), height: Math.max(1, result.height) } as Rect);
        items.push({
          kind: 'svg',
          fileName: entry.name,
          result,
          bounds,
          assetId: entry.assetId,
          mime: entry.mime,
          byteLength: entry.byteLength,
        });
        continue;
      }
      items.push({
        kind: 'image',
        fileName: entry.name,
        assetId: entry.assetId,
        mime: entry.mime,
        byteLength: entry.byteLength,
        naturalSize: { width: entry.width, height: entry.height },
      });
    }
    if (items.length === 0) return;
    const addedRoots = placeItemsAsRow(items, atWorld, `Place ${items.length} from assets`);
    if (addedRoots.length > 0) onSelectionChange(addedRoots);
  };
  // Latest-ref bridge: the imperative handle's factory only re-runs when the
  // camera changes, but this closure reads THIS render's store/selection.
  placeAssetsRef.current = (ids, at) => {
    void placeLibraryEntries(ids, at);
  };

  const importBatch = async (files: readonly File[], atWorld?: Vec2): Promise<void> => {
    if (files.length === 0) return;
    const requested = files.length;
    // v47: routing. More files than IMPORT_TO_LIBRARY_LIMIT fill the Assets
    // library (nothing is stamped on the canvas — the user drags/places what
    // they need); at or below the limit the classic direct-to-canvas row.
    const routeToLibrary = requested > IMPORT_TO_LIBRARY_LIMIT;
    setImportNotice(null);
    // v46: the read/decode/asset phase is the long part of a bulk import
    // (hundreds of photos ≈ seconds). Paint a live counter — throttled to one
    // update per ~120 ms so a 690-file import does not spend its budget
    // re-rendering the stage 690 times — plus a determinate bar that CSS
    // animates between ticks. Single files skip the ceremony.
    const showProgress = requested >= 2;
    let importDone = 0;
    let progressLastPainted = 0;
    const markImportProgress = (): void => {
      importDone += 1;
      if (!showProgress) return;
      const now = performance.now();
      if (importDone < requested && now - progressLastPainted < IMPORT_PROGRESS_INTERVAL_MS) {
        return;
      }
      progressLastPainted = now;
      setImportProgress({ done: importDone, total: requested });
    };
    if (showProgress) setImportProgress({ done: 0, total: requested });

    // v46: read/decode/asset work runs through a small worker pool instead of
    // one promise per file. Firing all 690 decodes at once saturated the main
    // thread for the whole import — the UI (and the new progress bar) could
    // not get a frame in edgewise. Sixteen in flight keeps the pipeline full
    // while leaving the event loop room to breathe; result slots are written
    // by file index, so the row order is exactly the drop order regardless of
    // which decode finishes first.
    const importOne = async (file: File): Promise<ImportedBatchItem | null> => {
      try {
        if (/\.svg$/i.test(file.name) || file.type === 'image/svg+xml') {
          const text = await file.text();
          const result = parseSvgToScene(text, file.name.replace(/\.svg$/i, '').trim() || 'SVG');
          const content = svgContentBounds(result);
          const bounds =
            content ??
            ({ x: 0, y: 0, width: Math.max(1, result.width), height: Math.max(1, result.height) } as Rect);
          // v47: register the raw bytes so the batch can also land in the
          // Assets library; the direct-to-canvas route keeps using `result`.
          const asset = store.assetStore.registerBytes(new TextEncoder().encode(text), {
            mime: 'image/svg+xml',
            width: Math.max(1, result.width),
            height: Math.max(1, result.height),
          });
          return {
            kind: 'svg',
            fileName: file.name,
            result,
            bounds,
            assetId: asset.assetId,
            mime: asset.mime,
            byteLength: asset.byteLength,
          };
        }
        if (file.type.length > 0 && !file.type.startsWith('image/')) return null;
        // v47 fast path: the whole raster pipeline runs OFF the main thread.
        // createImageBitmap decodes natively (no base64 string, no <img>
        // element) and AssetStore.register hashes through crypto.subtle on
        // another thread. The previous path — FileReader data URL, atob,
        // synchronous SHA-256, <img> decode — blocked the main thread
        // ~20-30 ms per file, which surfaced as the mid-import stutter of a
        // 170-file drop.
        if (typeof createImageBitmap === 'function') {
          const bitmap = await createImageBitmap(file);
          const naturalSize = { width: bitmap.width, height: bitmap.height };
          bitmap.close();
          const asset = await store.assetStore.register(file, {
            mime: file.type.length > 0 ? file.type : mimeFromFileName(file.name),
            width: naturalSize.width,
            height: naturalSize.height,
          });
          return {
            kind: 'image',
            fileName: file.name,
            assetId: asset.assetId,
            mime: asset.mime,
            byteLength: asset.byteLength,
            naturalSize,
          };
        }
        // Legacy fallback for environments without createImageBitmap (test
        // runtimes): data-URL read + <img> probe + synchronous registration.
        const src = await readFileAsDataUrl(file);
        const naturalSize = await readImageNaturalSize(src);
        const asset = store.assetStore.registerBytes(dataUrlToBytes(src), {
          ...(file.type.length === 0 ? {} : { mime: file.type }),
          width: naturalSize.width,
          height: naturalSize.height,
        });
        return {
          kind: 'image',
          fileName: file.name,
          assetId: asset.assetId,
          mime: asset.mime,
          byteLength: asset.byteLength,
          naturalSize,
        };
      } catch {
        // A corrupt/unsupported file is a partial failure, not a failed
        // batch. Its neighbours retain their order and still import.
        return null;
      } finally {
        markImportProgress();
      }
    };
    const slots: Array<ImportedBatchItem | null> = new Array<ImportedBatchItem | null>(
      files.length,
    ).fill(null);
    let nextFileIndex = 0;
    const importWorker = async (): Promise<void> => {
      for (;;) {
        const index = nextFileIndex;
        nextFileIndex += 1;
        if (index >= files.length) return;
        slots[index] = await importOne(files[index] as File);
      }
    };
    const workerCount = Math.min(IMPORT_DECODE_CONCURRENCY, files.length);
    // v47: the autosave timer must not fire a whole-container snapshot while
    // this decode pool is churning — a hundreds-of-megabytes zip assembly on
    // the main thread mid-import read as a one-second seize. See
    // import-flight.ts; the tick merely waits for the next cadence.
    beginImportFlight();
    let items: ImportedBatchItem[];
    try {
      await Promise.all(
        Array.from({ length: workerCount }, () => importWorker()),
      );
      items = slots.filter((item): item is ImportedBatchItem => item !== null);
    } finally {
      endImportFlight();
    }
    setImportProgress(null);

    if (items.length === 0) {
      setImportNotice(requested > 1 ? `No files could be imported (${requested} attempted).` : null);
      return;
    }

    if (routeToLibrary) {
      // v47: the bulk route — every decoded file becomes a library entry.
      // Nothing is stamped on the canvas; the Assets panel (auto-opened via
      // onBulkImportToLibrary) is now the source the user places from.
      const entries: LibraryEntry[] = items.map((item) => ({
        assetId: item.assetId,
        name: imageLayerName(item.fileName),
        mime: item.mime,
        width:
          item.kind === 'image'
            ? item.naturalSize.width
            : Math.max(1, item.bounds.width),
        height:
          item.kind === 'image'
            ? item.naturalSize.height
            : Math.max(1, item.bounds.height),
        byteLength: item.byteLength,
      }));
      const fresh = store.addToLibrary(entries);
      if (fresh.length > 0) onBulkImportToLibrary?.();
      setImportNotice(
        items.length !== requested
          ? `Added ${items.length} of ${requested} files to Assets; failed files were skipped.`
          : `Added ${items.length} files to Assets — drag them onto the canvas from the panel.`,
      );
      return;
    }

    const addedRoots = placeItemsAsRow(items, atWorld, `Import ${items.length} files`);
    if (addedRoots.length > 0) onSelectionChange(addedRoots);
    if (items.length !== requested) {
      setImportNotice(`Imported ${items.length} of ${requested} files; failed files were skipped.`);
    } else {
      setImportNotice(null);
    }
  };

  const onImageInputChange = (event: React.ChangeEvent<HTMLInputElement>): void => {
    const files = [...(event.target.files ?? [])];
    event.currentTarget.value = '';
    if (files.length > 0) void importBatch(files);
  };

  /* ── v36.6: drag-drop import ────────────────────────────────────────────
     Files dragged from the OS (Explorer, browser, desktop) import straight
     onto the canvas at the release point. Internal HTML5 dnd (layer reorder,
     v47 Assets-panel placements) carries custom payload types, so
     `dragCarriesFiles` / `dragCarriesLibraryAssets` keep the worlds
     separate. `dragover` MUST be cancelled or the browser never offers a
     drop; the overlay is purely visual and pointer-transparent. */
  const resolvePresetDropTarget = (world: Vec2): {
    readonly parentId: NodeId;
    readonly indicator: AutoLayoutDropIndicator | null;
  } => {
    const parentId = resolveCreationParent(store.nodes, store.rootId, world);
    const candidate = store.nodes[parentId];
    if (candidate !== undefined && !candidate.locked && isAutoLayoutFrame(candidate)) {
      const local = toInversePoint(worldMatrix(store.nodes, parentId), world);
      if (local !== null) {
        const indicator = computeAutoLayoutDropIndicator(
          store.nodes,
          parentId,
          local,
          undefined,
          store.variables,
        );
        return { parentId, indicator };
      }
    }
    return { parentId, indicator: null };
  };

  const updatePresetDropIndicator = (world: Vec2): void => {
    const { indicator } = resolvePresetDropTarget(world);
    setAutoLayoutDropIndicator((current) => {
      if (current === null && indicator === null) return current;
      if (
        current !== null &&
        indicator !== null &&
        current.frameId === indicator.frameId &&
        current.insertIndex === indicator.insertIndex &&
        current.start.x === indicator.start.x &&
        current.start.y === indicator.start.y &&
        current.end.x === indicator.end.x &&
        current.end.y === indicator.end.y
      ) {
        return current;
      }
      return indicator;
    });
  };

  const onStageDragEnter = (event: React.DragEvent<HTMLDivElement>): void => {
    if (isInsertPresetDrag(event.dataTransfer)) {
      event.preventDefault();
      setInsertPresetDragOver(insertPresetIdFromTypes(event.dataTransfer) ?? 'unknown');
      return;
    }
    if (!dragCarriesFiles(event) && !dragCarriesLibraryAssets(event)) return;
    event.preventDefault();
    fileDragDepthRef.current += 1;
    setFileDragOver(true);
  };

  const onStageDragOver = (event: React.DragEvent<HTMLDivElement>): void => {
    if (isInsertPresetDrag(event.dataTransfer)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      setInsertPresetDragOver(insertPresetIdFromTypes(event.dataTransfer) ?? 'unknown');
      const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
      updatePresetDropIndicator(world);
      return;
    }
    if (!dragCarriesFiles(event) && !dragCarriesLibraryAssets(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };

  const onStageDragLeave = (event: React.DragEvent<HTMLDivElement>): void => {
    if (isInsertPresetDrag(event.dataTransfer)) {
      setInsertPresetDragOver(null);
      setAutoLayoutDropIndicator((current) => (current === null ? current : null));
      return;
    }
    if (!dragCarriesFiles(event) && !dragCarriesLibraryAssets(event)) return;
    fileDragDepthRef.current = Math.max(0, fileDragDepthRef.current - 1);
    if (fileDragDepthRef.current === 0) setFileDragOver(false);
  };

  const onStageDrop = (event: React.DragEvent<HTMLDivElement>): void => {
    if (isInsertPresetDrag(event.dataTransfer)) {
      const preset = readInsertPreset(event.dataTransfer);
      event.preventDefault();
      setInsertPresetDragOver(null);
      setAutoLayoutDropIndicator((current) => (current === null ? current : null));
      if (preset !== null && editingId === null) {
        const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
        const { parentId, indicator } = resolvePresetDropTarget(world);
        onInsertPresetDrop?.(preset, world, indicator?.insertIndex, parentId);
      }
      return;
    }
    // v47: an Assets-panel drag released over the stage places those entries
    // at the release point. Checked first — such a drag never carries Files.
    const libraryIds = libraryIdsFromDragDrop(event.dataTransfer);
    if (libraryIds.length > 0) {
      event.preventDefault();
      fileDragDepthRef.current = 0;
      setFileDragOver(false);
      if (editingId !== null) return;
      const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
      void placeLibraryEntries(libraryIds, world);
      return;
    }
    if (!dragCarriesFiles(event)) return;
    event.preventDefault();
    fileDragDepthRef.current = 0;
    setFileDragOver(false);
    if (editingId !== null) return;
    const files = [...(event.dataTransfer?.files ?? [])].filter(isImportableImageFile);
    if (files.length === 0) return;
    const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
    void importBatch(files, world);
  };

  // Safety net for drops OUTSIDE the stage (panels, header gaps): the webview
  // default for an uncancelled file drop is navigating to the file, which
  // would throw the whole editor away. The stage handlers already cancelled
  // their own events; this swallow guards every other surface. Layer-reorder
  // dnd uses custom types and passes through untouched.
  useEffect(() => {
    const swallowWindowFileDrop = (event: DragEvent): void => {
      if (event.defaultPrevented) return;
      if (![...(event.dataTransfer?.types ?? [])].includes('Files')) return;
      event.preventDefault();
    };
    window.addEventListener('dragover', swallowWindowFileDrop);
    window.addEventListener('drop', swallowWindowFileDrop);
    return () => {
      window.removeEventListener('dragover', swallowWindowFileDrop);
      window.removeEventListener('drop', swallowWindowFileDrop);
    };
  }, []);

  const penHistoryBridge: PenHistoryBridge = {
    undo: () => {
      const session = penRef.current;
      if (session === null) return false;
      const next = undoPenDraft(session);
      if (next !== session) setPenSession(next);
      // An active Pen draft owns the history command even when it is already
      // at its first empty state: Ctrl/Cmd+Z must not leak into the document.
      return true;
    },
    redo: () => {
      const session = penRef.current;
      if (session === null) return false;
      const next = redoPenDraft(session);
      if (next !== session) setPenSession(next);
      return true;
    },
    canUndo: () => {
      const session = penRef.current;
      return session !== null && canUndoPenDraft(session);
    },
    canRedo: () => {
      const session = penRef.current;
      return session !== null && canRedoPenDraft(session);
    },
    resolve: () => {
      const session = penRef.current;
      if (session === null) return false;
      if (session.points.length >= 2) finishPen(false);
      else setPenSession(null);
      return true;
    },
  };
  // The bridge is intentionally live outside DocumentStore history. Its
  // callbacks read penRef at call time, so App can route keyboard and toolbar
  // commands before the next React paint as well.
  penHistoryRef.current = penHistoryBridge;
  useEffect(() => () => {
    penHistoryRef.current = null;
  }, [penHistoryRef]);

  /** Commits a creation gesture: a click stamps the default square, a drag stamps its rect. */
  const finishCreate = (
    gesture: CreateGesture,
    event: React.PointerEvent<HTMLCanvasElement>,
  ): void => {
    gestureRef.current = null;
    dragCancelRef.current = null;
    setDraft(null);
    setSmartGuides([]);
    const cursor = screenToWorld(camera, localPoint(event.clientX, event.clientY));
    const moved = Math.hypot(
      event.clientX - gesture.downClient.x,
      event.clientY - gesture.downClient.y,
    );
    if (moved < MOVE_THRESHOLD_PX) {
      if (gesture.shape === 'text') {
        // T on an existing text opens it for editing; otherwise a bare click
        // first clears the current selection, and only the NEXT click stamps
        // a new layer — no more accidental stacked texts.
        const hitId = hitTest(nodes, store.rootId, cursor, {
          tolerance: LINE_PICK_TOLERANCE_PX / camera.zoom,
        });
        if (hitId !== null && nodes[hitId]?.type === 'text' && !isLocked(hitId)) {
          onSelectionChange([hitId]);
          onEditingChange(hitId);
          return;
        }
        if (gesture.selectedWasText) {
          onSelectionChange([]);
          return;
        }
        // Empty scene or non-text frame click: fall through to the click stamp below.
      } else if (gesture.shape !== 'frame') {
        // Rectangle, ellipse and line exist only by dragging; a bare click
        // just deselects. Frames keep their click stamp (Figma parity).
        if (gesture.hadSelection) onSelectionChange([]);
        return;
      }
    }
    const anchorLocal = toCreationLocal(gesture.parentId, gesture.anchorWorld);
    const cursorLocal = toCreationLocal(gesture.parentId, cursor);
    // The commit re-runs the exact preview pipeline (construction + guides),
    // so the stamped line is the draft the user saw, snap included.
    const lineSolved =
      gesture.shape === 'line'
        ? solveLineDraft(
            gesture,
            gesture.anchorWorld,
            cursor,
            event,
            isSnapActive(event),
          )
        : null;
    let local =
      lineSolved !== null
        ? {
            x: lineSolved.frame.position.x,
            y: lineSolved.frame.position.y,
            width: lineSolved.frame.size.width,
            height: lineSolved.frame.size.height,
          }
        : moved < MOVE_THRESHOLD_PX
          ? gesture.shape === 'text'
            ? {
                x: anchorLocal.x,
                y: anchorLocal.y,
                width: TEXT_CLICK_WIDTH,
                height: TEXT_CLICK_HEIGHT,
              }
            : clickRect(anchorLocal)
          : creationRect(anchorLocal, cursorLocal, {
              square: event.shiftKey,
              centered: event.altKey,
            });
    if (lineSolved === null) {
      const worldRect =
        gesture.parentId === store.rootId
          ? local
          : transformRect(worldMatrix(nodes, gesture.parentId), local);
      if (moved >= MOVE_THRESHOLD_PX) {
        const snapped = snapDraggedCreationRect(
          gesture,
          cursor,
          worldRect,
          event,
          isSnapActive(event),
        );
        if (snapped.mode === 'edge') {
          if (gesture.parentId === store.rootId) {
            local = snapped.rect;
          } else {
            const inv = invert(worldMatrix(nodes, gesture.parentId));
            if (inv !== null) {
              local = transformRect(inv, snapped.rect);
            } else {
              const localDelta = parentSpaceDelta(nodes, gesture.parentId, snapped.delta);
              local = { ...local, x: local.x + localDelta.x, y: local.y + localDelta.y };
            }
          }
        } else {
          const localDelta = parentSpaceDelta(nodes, gesture.parentId, snapped.delta);
          local = {
            ...local,
            x: local.x + localDelta.x,
            y: local.y + localDelta.y,
          };
        }
      } else {
        const snapped = snapCreationRect(
          gesture,
          worldRect,
          isSnapActive(event),
        );
        if (snapped !== null) {
          const localDelta = parentSpaceDelta(nodes, gesture.parentId, snapped.result.delta);
          local = {
            ...local,
            x: local.x + localDelta.x,
            y: local.y + localDelta.y,
          };
        }
      }
    }
    const frameOnPasteboard = gesture.shape === 'frame' && gesture.parentId === store.rootId;
    // Parametric kinds carry their own layer name ("Triangle", "Star", …);
    // rounded rectangles still land as "Rectangle", Figma-style.
    const baseName =
      gesture.shape === 'rectangle' || gesture.shape === 'rounded-rectangle'
        ? 'Rectangle'
        : gesture.shape === 'ellipse'
          ? 'Ellipse'
          : gesture.shape === 'line'
            ? 'Line'
            : gesture.shape === 'text'
              ? 'Text'
              : isShapeKind(gesture.shape)
                ? shapeLabel(gesture.shape)
                : frameOnPasteboard
                  // The Frame tool drawn on the pasteboard creates an
                  // independent Artboard (its real job in this editor), so it
                  // renders as a sheet — never dimmed like pasteboard content.
                  ? 'Artboard'
                  : 'Frame';
    const name = creationName(nodes, gesture.parentId, baseName);
    const label = `Add ${name}`;
    const body = {
      name,
      position: { x: local.x, y: local.y },
      size: { width: local.width, height: local.height },
    };
    const node =
      gesture.shape === 'frame'
        ? createFrame({
            ...body,
            fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
            // Drawn on the pasteboard the frame IS an artboard — an anchored
            // sheet, excluded from pasteboard dimming and ghost snapping.
            // Inside another frame it stays an ordinary nested frame.
            isArtboard: frameOnPasteboard,
          })
        : gesture.shape === 'ellipse'
          ? createEllipse(body)
          : gesture.shape === 'text'
            ? createText({
                ...body,
                text: '',
                // Figma parity: click-stamped text hugs its single-line content;
                // drag-drawn text remains a fixed frame for intentional wrapping.
                autoSize: moved < MOVE_THRESHOLD_PX ? 'auto-width' : 'fixed',
              })
            : gesture.shape === 'line'
              ? createLine({ ...body, rotation: lineSolved?.frame.rotation ?? 0 })
              : gesture.shape === 'rounded-rectangle'
                ? createRect({
                    ...body,
                    // A comfortable default radius that survives resizing:
                    // proportional to the box, clamped by the factory anyway.
                    cornerRadius: Math.min(local.width, local.height) / 6,
                  })
                : isShapeKind(gesture.shape) && isPathShapeKind(gesture.shape)
                  ? createPath({
                      ...body,
                      contours: shapeContours(gesture.shape, local.width, local.height),
                      // Shapes read like fills, not pen strokes: the same
                      // default grey a rectangle stamps with, no outline.
                      fills: [{ type: 'solid', color: DEFAULT_FILL_COLOR, opacity: 1 }],
                      strokes: [],
                      // v36.8: the parametric marker. Shape nodes keep their
                      // identity — no Open/Close path, no pen node editing —
                      // while plain paths (pen, import, booleans) stay free.
                      shapeKind: gesture.shape,
                    })
                  : createRect(body);
    let addedId: NodeId | null = null;
    const addAndPlace = (): void => {
      const parentNode = store.getNode(gesture.parentId);
      const insertIdx =
        parentNode !== undefined && isAutoLayoutFrame(parentNode)
          ? computeAutoLayoutInsertionIndex(store.nodes, gesture.parentId, anchorLocal)
          : undefined;
      addedId = store.add(node, gesture.parentId, insertIdx, label).id;
      // v65.0 Figma-parity Frame wrapping: dragging a Frame around existing
      // unlocked sibling layers adopts them into the new Frame inside the same
      // undoable transaction, preserving exact world positions & sibling order.
      if (gesture.shape === 'frame' && moved >= MOVE_THRESHOLD_PX) {
        const frameWorld = worldBounds(store.nodes, addedId);
        const enclosed =
          frameWorld === null
            ? []
            : findEnclosedAdoptionCandidates(
                store.nodes,
                gesture.parentId,
                frameWorld,
                addedId,
                artboards,
              );
        for (const childId of enclosed) {
          const instanceRoot = store.getInstanceRootId(childId);
          if (instanceRoot !== undefined && instanceRoot !== childId) continue;
          if (!canReparent(store.nodes, childId, addedId)) continue;
          store.move(childId, addedId, undefined, label);
        }
      }
      // Only reparent to an overlapping Artboard when the creation started on the Pasteboard (rootId).
      // If the user drew directly inside a nested Frame or Auto Layout container, keep it inside that container!
      if (gesture.parentId === store.rootId) {
        const bounds = worldBounds(store.nodes, addedId);
        const target = artboardDropTarget(
          store.nodes,
          artboards,
          bounds,
          new Set([addedId]),
        );
        const created = store.getNode(addedId);
        if (
          created !== undefined &&
          target !== null &&
          created.parent !== target &&
          !(created.type === 'frame' && created.isArtboard)
        ) {
          store.move(addedId, target, undefined, label);
        }
      }
    };
    if (gesture.shape === 'text') {
      // Leave the outer transaction open until the inline session resolves so
      // typing is folded into creation; Escape/empty blur can then cancel the
      // complete operation without a separate deletion entry. A throw below
      // must roll the transaction back instead of orphaning it — a dangling
      // transaction silently disables undo for the rest of the session.
      store.beginTransaction(label);
      createdTextTransactionRef.current = true;
      try {
        addAndPlace();
      } catch (error) {
        createdTextTransactionRef.current = false;
        store.cancelTransaction();
        throw error;
      }
    } else {
      store.transact(label, addAndPlace);
    }
    if (addedId === null) return;
    onSelectionChange([addedId]);
    // Figma parity: creating any shape, frame, or line immediately returns to Select (V).
    if (gesture.shape !== 'text') {
      onToolChange('select');
    }
    // T-tool text starts editing at once; the session owns empty-cleanup.
    if (gesture.shape === 'text') {
      createdTextRef.current = addedId;
      onEditingChange(addedId);
    }
  };

  const applySingleResize = (
    event: {
      altKey: boolean;
      shiftKey: boolean;
      ctrlKey: boolean;
      metaKey: boolean;
      clientX: number;
      clientY: number;
    },
    gesture: ResizeSingleGesture,
  ): void => {
    if (!gesture.active) return;
    const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
    const cursorParent = toInversePoint(
      parentWorldMatrix(nodes, gesture.id),
      world,
    );
    if (cursorParent === null) return;
    // v52: paths, rects and ellipses mirror through themselves — a handle
    // dragged past the opposite edge re-opens the shape flipped (the speech
    // bubble squeezed shut used to stop at its minimum forever). Text,
    // images and frames keep the minimum clamp: their content cannot mirror
    // without a render-level flip.
    const resizingNode = store.getNode(gesture.id);
    const isScaleMode = gesture.mode === 'scale';
    const allowFlip =
      !isScaleMode &&
      resizingNode !== undefined &&
      (resizingNode.type === 'path' ||
        resizingNode.type === 'rect' ||
        resizingNode.type === 'ellipse');
    // Figma Model A:
    // - Scale (K): always uniform aspect-locked on every handle.
    // - Select (V) on Text: reshapes the text frame freely (Shift locks aspect),
    //   never silently mutating fontSize.
    // - Select (V) on Shapes/Frames/Images: preserves aspect by default, Shift frees.
    const preserveAspect = isScaleMode
      ? true
      : resizingNode?.type === 'text'
        ? event.shiftKey
        : !event.shiftKey;
    const proposed = computeResize(gesture.origin, gesture.handle, cursorParent, {
      preserveAspect,
      fromCenter: event.altKey,
      allowFlip,
      scaleMode: isScaleMode,
    });
    const flip = proposed.flip;
    const flipped = flip !== undefined && (flip.x || flip.y);
    if (flipped) resizeFlipSessionRef.current = true;
    let result = proposed;
    if (flipped) {
      // Smart guides rebuild the box from the pinned anchor with unflipped
      // fractions — they cannot express a mirrored box. A flipped drag runs
      // snap-free until it crosses back (the sticky session below keeps the
      // absolute mapping after it does).
      setSmartGuides([]);
    } else {
      if (gesture.guideCandidateIds === undefined || gesture.guideCandidateIds === null) {
        gesture.guideCandidateIds = smartGuideCandidateIds(nodes, [gesture.id], artboards);
      }
      if (gesture.resizeSnapContext === undefined || gesture.resizeSnapContext === null) {
        gesture.resizeSnapContext = buildResizeSnapContext(
          nodes,
          [gesture.id],
          artboards,
          snapMovingBounds(nodes, [gesture.id]),
          gesture.guideCandidateIds,
        );
      }
      const viewportWorld = getSnapViewportWorld();
      const snapped = snapResize(
        nodes,
        gesture.id,
        gesture.origin,
        gesture.handle,
        proposed,
        {
          zoom: camera.zoom,
          candidateIds: gesture.guideCandidateIds,
          artboardIds: artboards,
          preserveAspect,
          fromCenter: event.altKey,
          snapEnabled: isSnapActive(event),
          context: gesture.resizeSnapContext,
          ...(viewportWorld === undefined ? {} : { viewport: viewportWorld }),
          ...(gesture.snapKeys === undefined ? {} : { stickyMatches: gesture.snapKeys }),
        },
      );
      gesture.snapKeys = snapped.drivingMatches === undefined ? {} : { ...snapped.drivingMatches };
      setSmartGuides((current) =>
        current.length === 0 && snapped.guides.length === 0 ? current : snapped.guides,
      );
      result = snapped.result;
    }
    const singleNode = store.getNode(gesture.id);
    const txLabel = isScaleMode ? 'Scale' : 'Resize';
    let finalSize = {
      width: round3(result.size.width),
      height: round3(result.size.height),
    };
    let finalPosition = {
      x: round3(result.position.x),
      y: round3(result.position.y),
    };
    let textTransformPatch: Record<string, unknown> | null = null;
    let uniformScaleRatio: number | null = null;

    if (singleNode?.type === 'text') {
      const originFontSize = gesture.originFontSize ?? singleNode.fontSize;
      const originLetterSpacing = gesture.originLetterSpacing ?? singleNode.letterSpacing;
      const originParagraphSpacing = gesture.originParagraphSpacing ?? singleNode.paragraphSpacing ?? 0;
      const originAutoSize = gesture.originAutoSize ?? singleNode.autoSize;
      const originStrokeWidth = gesture.originStrokes?.[0]?.width ?? singleNode.strokes?.[0]?.width ?? 0;
      const measure = createTextMeasure({
        fontFamily: singleNode.fontFamily,
        fontSize: originFontSize,
        fontWeight: singleNode.fontWeight,
        fontStyle: singleNode.fontStyle,
        letterSpacing: originLetterSpacing,
      });
      const fontMetrics = measureTextFontMetrics({
        fontFamily: singleNode.fontFamily,
        fontSize: originFontSize,
        fontWeight: singleNode.fontWeight,
        fontStyle: singleNode.fontStyle,
      });
      const solved = solveTextSingleTransform({
        mode: gesture.mode,
        handle: gesture.handle,
        origin: {
          position: gesture.origin.position,
          size: gesture.origin.size,
          rotation: gesture.origin.rotation,
          fontSize: originFontSize,
          letterSpacing: originLetterSpacing,
          paragraphSpacing: originParagraphSpacing,
          strokeWidth: originStrokeWidth,
          autoSize: originAutoSize,
        },
        snappedPosition: result.position,
        snappedSize: result.size,
        fromCenter: event.altKey,
        text: singleNode.text,
        lineHeight: singleNode.lineHeight,
        measure,
        fontMetrics,
        textTransform: singleNode.textTransform,
        verticalAlign: singleNode.verticalAlign,
        verticalTrim: singleNode.verticalTrim,
        textDirection: singleNode.textDirection,
      });
      finalSize = {
        width: round3(solved.size.width),
        height: round3(solved.size.height),
      };
      finalPosition = {
        x: round3(solved.position.x),
        y: round3(solved.position.y),
      };
      if (isScaleMode) {
        uniformScaleRatio = solved.scaleRatio;
        textTransformPatch = {
          autoSize: solved.autoSize,
          fontSize: round3(solved.fontSize),
          letterSpacing: round3(solved.letterSpacing),
          ...(originParagraphSpacing > 0 || (singleNode.paragraphSpacing ?? 0) > 0
            ? { paragraphSpacing: round3(solved.paragraphSpacing) }
            : {}),
        };
      } else if (solved.autoSize !== singleNode.autoSize) {
        textTransformPatch = { autoSize: solved.autoSize };
      }
    } else if (isScaleMode) {
      uniformScaleRatio = computeUniformScaleRatio(gesture.origin.size, finalSize, gesture.handle);
    }

    const scaleExtraPatch: Record<string, unknown> = {};
    if (isScaleMode && uniformScaleRatio !== null && singleNode !== undefined) {
      if (gesture.originStrokes !== undefined && gesture.originStrokes.length > 0) {
        scaleExtraPatch.strokes = gesture.originStrokes.map((stroke) => ({
          ...stroke,
          width: round3(Math.max(0.25, stroke.width * uniformScaleRatio!)),
        }));
      }
      if (
        gesture.originCornerRadii !== undefined &&
        (singleNode.type === 'rect' || singleNode.type === 'frame' || singleNode.type === 'image')
      ) {
        const [r0, r1, r2, r3] = gesture.originCornerRadii;
        const nextRadii: CornerRadii = [
          round3(Math.max(0, r0 * uniformScaleRatio)),
          round3(Math.max(0, r1 * uniformScaleRatio)),
          round3(Math.max(0, r2 * uniformScaleRatio)),
          round3(Math.max(0, r3 * uniformScaleRatio)),
        ];
        scaleExtraPatch.cornerRadii = nextRadii;
        scaleExtraPatch.cornerRadius = nextRadii[0];
      }
      if (gesture.originEffects !== undefined) {
        const scaledEffects = scaleEffectsUniformly(gesture.originEffects, uniformScaleRatio);
        if (scaledEffects !== undefined) scaleExtraPatch.effects = scaledEffects;
      }
      if (singleNode.type === 'frame') {
        if (gesture.originPadding !== undefined) {
          const [pt, pr, pb, pl] = gesture.originPadding;
          scaleExtraPatch.padding = [
            round3(Math.max(0, pt * uniformScaleRatio)),
            round3(Math.max(0, pr * uniformScaleRatio)),
            round3(Math.max(0, pb * uniformScaleRatio)),
            round3(Math.max(0, pl * uniformScaleRatio)),
          ] as LayoutPadding;
        }
        if (gesture.originItemSpacing !== undefined) {
          scaleExtraPatch.itemSpacing = round3(
            Math.max(0, gesture.originItemSpacing * uniformScaleRatio),
          );
        }
        if (gesture.originCounterAxisSpacing !== undefined) {
          scaleExtraPatch.counterAxisSpacing = round3(
            Math.max(0, gesture.originCounterAxisSpacing * uniformScaleRatio),
          );
        }
      }
    }

    if (
      singleNode?.type === 'path' &&
      gesture.contours0 !== undefined &&
      resizeFlipSessionRef.current &&
      flip !== undefined
    ) {
      const contours = mapContoursForResize(
        gesture.contours0,
        gesture.origin.size,
        finalSize,
        flip,
      );
      const first = contours[0];
      store.update(
        gesture.id,
        {
          position: finalPosition,
          size: finalSize,
          ...(first === undefined ? {} : { points: first.points }),
          contours,
          ...scaleExtraPatch,
        },
        txLabel,
      );
    } else if (
      isScaleMode &&
      uniformScaleRatio !== null &&
      gesture.descendantSnapshots !== undefined &&
      gesture.descendantSnapshots.size > 0
    ) {
      const ratio = uniformScaleRatio;
      const inAutoParent =
        singleNode !== undefined &&
        singleNode.parent !== null &&
        isAutoLayoutFrame(nodes[singleNode.parent]) &&
        (singleNode.layoutPositioning ?? 'auto') !== 'absolute';
      const updates: Array<{ id: NodeId; patch: NodePatch }> = [
        {
          id: gesture.id,
          patch: {
            ...(inAutoParent ? {} : { position: finalPosition }),
            size: finalSize,
            ...scaleExtraPatch,
          } as NodePatch,
        },
      ];
      for (const [descId, snap] of gesture.descendantSnapshots) {
        const descNode = store.getNode(descId);
        if (descNode === undefined) continue;
        const nextW = round3(Math.max(1, snap.size.width * ratio));
        const nextH = round3(Math.max(1, snap.size.height * ratio));
        const descPatch: Record<string, unknown> = {
          position: { x: round3(snap.position.x * ratio), y: round3(snap.position.y * ratio) },
          size: { width: nextW, height: nextH },
        };
        if (descNode.type === 'text' && snap.fontSize !== undefined) {
          descPatch.fontSize = round3(Math.max(1, snap.fontSize * ratio));
          if (snap.letterSpacing !== undefined) {
            descPatch.letterSpacing = round3(snap.letterSpacing * ratio);
          }
          if (snap.paragraphSpacing !== undefined) {
            descPatch.paragraphSpacing = round3(Math.max(0, snap.paragraphSpacing * ratio));
          }
        }
        if (snap.strokes !== undefined && snap.strokes.length > 0) {
          descPatch.strokes = snap.strokes.map((stroke) => ({
            ...stroke,
            width: round3(Math.max(0.25, stroke.width * ratio)),
          }));
        }
        if (
          snap.cornerRadii !== undefined &&
          (descNode.type === 'rect' || descNode.type === 'frame' || descNode.type === 'image')
        ) {
          const [r0, r1, r2, r3] = snap.cornerRadii;
          const nextRadii: CornerRadii = [
            round3(Math.max(0, r0 * ratio)),
            round3(Math.max(0, r1 * ratio)),
            round3(Math.max(0, r2 * ratio)),
            round3(Math.max(0, r3 * ratio)),
          ];
          descPatch.cornerRadii = nextRadii;
          descPatch.cornerRadius = nextRadii[0];
        }
        if (snap.effects !== undefined) {
          const scaledEffects = scaleEffectsUniformly(snap.effects, ratio);
          if (scaledEffects !== undefined) descPatch.effects = scaledEffects;
        }
        if (descNode.type === 'frame') {
          if (snap.padding !== undefined) {
            const [pt, pr, pb, pl] = snap.padding;
            descPatch.padding = [
              round3(Math.max(0, pt * ratio)),
              round3(Math.max(0, pr * ratio)),
              round3(Math.max(0, pb * ratio)),
              round3(Math.max(0, pl * ratio)),
            ] as LayoutPadding;
          }
          if (snap.itemSpacing !== undefined) {
            descPatch.itemSpacing = round3(Math.max(0, snap.itemSpacing * ratio));
          }
          if (snap.counterAxisSpacing !== undefined) {
            descPatch.counterAxisSpacing = round3(Math.max(0, snap.counterAxisSpacing * ratio));
          }
        }
        if (descNode.type === 'path' && snap.contours !== undefined) {
          const scaledContours = mapContoursForResize(
            snap.contours,
            snap.size,
            { width: nextW, height: nextH },
            { x: false, y: false },
          );
          descPatch.contours = scaledContours;
          if (scaledContours[0] !== undefined) descPatch.points = scaledContours[0].points;
        }
        updates.push({ id: descId, patch: descPatch as NodePatch });
      }
      store.updateMany(updates, txLabel);
    } else {
      const widthChanged = Math.abs(finalSize.width - gesture.origin.size.width) > 1e-3;
      const heightChanged = Math.abs(finalSize.height - gesture.origin.size.height) > 1e-3;
      const sizingPatch: {
        layoutSizingHorizontal?: 'fixed';
        layoutSizingVertical?: 'fixed';
      } = {};
      if (
        widthChanged &&
        singleNode !== undefined &&
        (singleNode.layoutSizingHorizontal === 'hug' ||
          singleNode.layoutSizingHorizontal === 'fill' ||
          singleNode.layoutSizingHorizontal === 'percent')
      ) {
        sizingPatch.layoutSizingHorizontal = 'fixed';
      }
      if (
        heightChanged &&
        singleNode !== undefined &&
        (singleNode.layoutSizingVertical === 'hug' ||
          singleNode.layoutSizingVertical === 'fill' ||
          singleNode.layoutSizingVertical === 'percent')
      ) {
        sizingPatch.layoutSizingVertical = 'fixed';
      }
      // v53.2 (review B3): an axis that still HUGS must stay out of the
      // resize patch. While one axis is dragged the live reflow may already
      // have moved the hugging axis (wrap re-wraps as the width changes), so
      // re-writing the press-time value reads as a manual size change and
      // silently flips the frame to Fixed with a stale size — fighting the
      // solver. Keep the solver-owned dimension at its live value instead.
      const hugWidthHeld =
        singleNode !== undefined &&
        isAutoLayoutFrame(singleNode) &&
        sizingPatch.layoutSizingHorizontal === undefined &&
        effectiveHorizontalSizing(singleNode) === 'hug';
      const hugHeightHeld =
        singleNode !== undefined &&
        isAutoLayoutFrame(singleNode) &&
        sizingPatch.layoutSizingVertical === undefined &&
        effectiveVerticalSizing(singleNode) === 'hug';
      const committedSize = {
        width: hugWidthHeld && singleNode !== undefined ? singleNode.size.width : finalSize.width,
        height:
          hugHeightHeld && singleNode !== undefined ? singleNode.size.height : finalSize.height,
      };
      const hasScaleExtra = Object.keys(scaleExtraPatch).length > 0;
      const inAutoParent =
        singleNode !== undefined &&
        singleNode.parent !== null &&
        isAutoLayoutFrame(nodes[singleNode.parent]) &&
        (singleNode.layoutPositioning ?? 'auto') !== 'absolute';
      if (
        inAutoParent ||
        sizingPatch.layoutSizingHorizontal !== undefined ||
        sizingPatch.layoutSizingVertical !== undefined ||
        textTransformPatch !== null ||
        hasScaleExtra
      ) {
        store.update(
          gesture.id,
          {
            ...(inAutoParent ? {} : { position: finalPosition }),
            size: committedSize,
            ...sizingPatch,
            ...(textTransformPatch ?? {}),
            ...scaleExtraPatch,
          },
          txLabel,
        );
      } else {
        store.setPosition(gesture.id, finalPosition, txLabel);
        store.setSize(gesture.id, committedSize, txLabel);
      }
    }
    const liveSingleObb = nodeWorldObb(store.nodes, gesture.id);
    if (liveSingleObb !== null) {
      setTransformHud({
        kind: 'dimension',
        text: formatDimensionLabel(finalSize.width, finalSize.height),
        point: obbDimensionHudPoint(liveSingleObb),
      });
    }
  };

  const applyMultiResize = (
    event: {
      altKey: boolean;
      shiftKey: boolean;
      ctrlKey?: boolean;
      metaKey?: boolean;
      clientX: number;
      clientY: number;
    },
    gesture: ResizeMultiGesture,
  ): void => {
    const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
    const isScaleMode = gesture.mode === 'scale';
    const preserveAspect = isScaleMode ? true : !event.shiftKey;
    const allowFlip =
      !isScaleMode &&
      gesture.leaves.every((id) => {
        const t = nodes[id]?.type;
        return t === 'line' || t === 'path' || t === 'rect' || t === 'ellipse';
      });
    const proposed = computeObbScale(gesture.obb0, gesture.handle, world, {
      preserveAspect,
      fromCenter: event.altKey,
      allowFlip,
    });

    let activeScale = proposed;
    const isAxisAligned = Math.abs(gesture.obb0.rotation) <= 1e-4;
    if (isAxisAligned && !proposed.flippedX && !proposed.flippedY) {
      if (gesture.guideCandidateIds === undefined || gesture.guideCandidateIds === null) {
        gesture.guideCandidateIds = smartGuideCandidateIds(nodes, gesture.leaves, artboards);
      }
      const bounds0 = obbToAabb(gesture.obb0);
      const viewportWorld = getSnapViewportWorld();
      const snapped = snapMultiResize(
        nodes,
        bounds0,
        gesture.handle,
        {
          scaleX: proposed.scaleX,
          scaleY: proposed.scaleY,
          anchor: proposed.anchorWorld,
          textScale: proposed.textScale,
        },
        {
          zoom: camera.zoom,
          candidateIds: gesture.guideCandidateIds,
          artboardIds: artboards,
          movingIds: gesture.leaves,
          preserveAspect,
          fromCenter: event.altKey,
          snapEnabled: isSnapActive(event),
          ...(viewportWorld === undefined ? {} : { viewport: viewportWorld }),
          ...(gesture.snapKeys === undefined ? {} : { stickyMatches: gesture.snapKeys }),
        },
      );
      gesture.snapKeys = snapped.drivingMatches === undefined ? {} : { ...snapped.drivingMatches };
      setSmartGuides((current) =>
        current.length === 0 && snapped.guides.length === 0 ? current : snapped.guides,
      );
      if (snapped.snappedWidth || snapped.snappedHeight) {
        activeScale = {
          ...proposed,
          scaleX: snapped.scale.scaleX,
          scaleY: snapped.scale.scaleY,
          textScale: snapped.scale.textScale,
          obb: {
            center: {
              x: snapped.bounds.x + snapped.bounds.width / 2,
              y: snapped.bounds.y + snapped.bounds.height / 2,
            },
            width: snapped.bounds.width,
            height: snapped.bounds.height,
            rotation: gesture.obb0.rotation,
          },
        };
      }
    } else {
      setSmartGuides((current) => (current.length === 0 ? current : []));
    }

    const solved = solveObbMultiResize(nodes, gesture.leaves, gesture.snapshots, activeScale);
    const updates: Array<{ id: NodeId; patch: NodePatch }> = [];
    const uniformMultiScale = Math.abs(activeScale.scaleX);
    for (const [leaf, box] of solved) {
      let leafHeight = box.size.height;
      const leafNode = store.getNode(leaf);
      if (
        leafNode?.type === 'text' &&
        leafNode.autoSize !== 'fixed' &&
        box.fontSize !== undefined
      ) {
        const need = fittedTextBox(
          leafNode,
          box.size.width,
          box.fontSize,
          box.letterSpacing ?? leafNode.letterSpacing,
          box.paragraphSpacing,
        );
        leafHeight = Math.max(leafHeight, need.height);
      }
      const extraPatch: Record<string, unknown> = {};
      if (isScaleMode && Number.isFinite(uniformMultiScale) && uniformMultiScale > 0) {
        const extra = gesture.scaleExtras?.get(leaf);
        if (extra !== undefined) {
          if (extra.strokes !== undefined && extra.strokes.length > 0) {
            extraPatch.strokes = extra.strokes.map((stroke) => ({
              ...stroke,
              width: round3(Math.max(0.25, stroke.width * uniformMultiScale)),
            }));
          }
          if (
            extra.cornerRadii !== undefined &&
            (leafNode?.type === 'rect' || leafNode?.type === 'frame' || leafNode?.type === 'image')
          ) {
            const [r0, r1, r2, r3] = extra.cornerRadii;
            const nextRadii: CornerRadii = [
              round3(Math.max(0, r0 * uniformMultiScale)),
              round3(Math.max(0, r1 * uniformMultiScale)),
              round3(Math.max(0, r2 * uniformMultiScale)),
              round3(Math.max(0, r3 * uniformMultiScale)),
            ];
            extraPatch.cornerRadii = nextRadii;
            extraPatch.cornerRadius = nextRadii[0];
          }
          if (extra.effects !== undefined) {
            const scaledEffects = scaleEffectsUniformly(extra.effects, uniformMultiScale);
            if (scaledEffects !== undefined) extraPatch.effects = scaledEffects;
          }
          if (leafNode?.type === 'frame') {
            if (extra.padding !== undefined) {
              const [pt, pr, pb, pl] = extra.padding;
              extraPatch.padding = [
                round3(Math.max(0, pt * uniformMultiScale)),
                round3(Math.max(0, pr * uniformMultiScale)),
                round3(Math.max(0, pb * uniformMultiScale)),
                round3(Math.max(0, pl * uniformMultiScale)),
              ] as LayoutPadding;
            }
            if (extra.itemSpacing !== undefined) {
              extraPatch.itemSpacing = round3(Math.max(0, extra.itemSpacing * uniformMultiScale));
            }
            if (extra.counterAxisSpacing !== undefined) {
              extraPatch.counterAxisSpacing = round3(
                Math.max(0, extra.counterAxisSpacing * uniformMultiScale),
              );
            }
          }
        }
      }
      const patch: NodePatch = box.exactGeometry
        ? {
            position: box.position,
            size: { width: box.size.width, height: leafHeight },
            rotation: box.rotation,
            ...extraPatch,
          }
        : {
            position: { x: round3(box.position.x), y: round3(box.position.y) },
            size: { width: round3(box.size.width), height: round3(leafHeight) },
            rotation: round3(box.rotation),
            ...(box.contours === undefined ? {} : { contours: box.contours }),
            ...(box.points === undefined ? {} : { points: box.points }),
            ...(box.fontSize !== undefined && box.letterSpacing !== undefined
              ? {
                  fontSize: round3(box.fontSize),
                  letterSpacing: round3(box.letterSpacing),
                  ...(box.paragraphSpacing === undefined
                    ? {}
                    : { paragraphSpacing: round3(box.paragraphSpacing) }),
                }
              : {}),
            ...extraPatch,
          };
      // v53.2 (review B5): multi-resize must flip hug/fill children to Fixed
      // so the Auto Layout solver does not snap manual resizes back.
      const snapshot = gesture.snapshots.get(leaf);
      if (snapshot !== undefined) {
        const wChanged = Math.abs(round3(box.size.width) - snapshot.size.width) > 1e-3;
        const hChanged = Math.abs(round3(leafHeight) - snapshot.size.height) > 1e-3;
        if (
          wChanged &&
          (leafNode?.layoutSizingHorizontal === 'hug' || leafNode?.layoutSizingHorizontal === 'fill')
        ) {
          (patch as { layoutSizingHorizontal?: 'fixed' }).layoutSizingHorizontal = 'fixed';
        }
        if (
          hChanged &&
          (leafNode?.layoutSizingVertical === 'hug' || leafNode?.layoutSizingVertical === 'fill')
        ) {
          (patch as { layoutSizingVertical?: 'fixed' }).layoutSizingVertical = 'fixed';
        }
      }
      updates.push({ id: leaf, patch });
    }
    store.updateMany(updates, isScaleMode ? 'Scale' : 'Resize');
    obbRotationFingerprintRef.current = computeObbRotationFingerprint(store.nodes, selection);
    activeDragObbRef.current = activeScale.obb;
    setTransformHud({
      kind: 'dimension',
      text: formatDimensionLabel(activeScale.obb.width, activeScale.obb.height),
      point: obbDimensionHudPoint(activeScale.obb),
    });
  };

  const applyRotate = (
    event: { shiftKey: boolean; clientX: number; clientY: number },
    gesture: RotateGesture,
  ): void => {
    if (!gesture.active) return;
    const center = gesture.pressCenter ?? worldCenter(nodes, gesture.id);
    if (center === null) return;
    const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
    const parentAngle = parentRotation(nodes, gesture.id);
    let angle: number;
    if (
      gesture.fromCorner &&
      gesture.pressCursor !== undefined &&
      gesture.startRotation !== undefined
    ) {
      const rawDelta = rotationDelta(center, gesture.pressCursor, world, false);
      let nextWorld = normalizeAngle(parentAngle + gesture.startRotation + rawDelta);
      if (event.shiftKey) {
        nextWorld = normalizeAngle(Math.round(nextWorld / ROTATE_SNAP) * ROTATE_SNAP);
      }
      angle = normalizeAngle(nextWorld - parentAngle);
    } else {
      angle = computeRotation(center, parentAngle, world, event.shiftKey);
    }
    const committed = round3(angle);
    store.setRotation(gesture.id, committed, 'Rotate');
    setTransformHud({
      kind: 'rotate',
      text: formatRotationLabel(normalizeAngle(parentAngle + committed)),
      point: world,
    });
  };

  const applyCornerRadius = (
    event: { clientX: number; clientY: number },
    gesture: CornerRadiusGesture,
  ): void => {
    if (!gesture.active) return;
    const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
    const inset = cornerPointerInsetFromWorldPoint(nodes, gesture.id, world, gesture.corner);
    if (inset === null) return;
    // Delta mapping anchored on the grab point: moving the pointer one unit
    // changes the radius by 1/ARC_MIDPOINT_FRACTION units, exactly matching
    // how far the arc-midpoint handle travels — so the handle stays under the
    // pointer and grabbing it never jumps the value.
    const radius = clampCornerRadius(
      nodes,
      gesture.id,
      gesture.startRadius + (inset - gesture.startInset) / ARC_MIDPOINT_FRACTION,
    );
    const node = nodes[gesture.id];
    if (node !== undefined && node.cornerRadii !== undefined) {
      // Independent mode: the grabbed corner moves alone.
      const radii = [...node.cornerRadii] as [number, number, number, number];
      radii[gesture.corner] = round3(radius);
      store.update(gesture.id, { cornerRadii: radii }, 'Change corner radius');
      return;
    }
    store.update(gesture.id, { cornerRadius: round3(radius) }, 'Change corner radius');
  };

  /**
   * Drags one endpoint dot: the opposite end holds still (Alt: the centre
   * does) and the frame is re-solved from the two ends, so a single gesture
   * sets both length and direction — a line's answer to the shape box. The
   * dragged end joins the same exact-only smart-guide field Move, creation
   * and the draw-drag use — sibling edges/centres, Artboard edges and, with
   * priority, the endpoints of sibling lines, so two ends land on each other
   * exactly. Shift keeps its 45° lock: a correction slides the endpoint
   * along the locked ray instead of bending the segment.
   */
  const applyLineEndpoint = (
    event: { altKey: boolean; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; clientX: number; clientY: number },
    gesture: LineEndpointGesture,
  ): void => {
    if (!gesture.active) return;
    const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
    const parentMatrix = parentWorldMatrix(nodes, gesture.id);
    const cursor = toInversePoint(parentMatrix, world);
    if (cursor === null) return;
    const construction = lineEndpointDragPoints({
      drag: gesture.drag,
      cursor,
      angleSnap: event.shiftKey,
      symmetric: event.altKey,
    });
    let moving = construction.moving;
    let guides: readonly SmartGuide[] = [];
    if (isSnapActive(event)) {
      if (gesture.guideCandidateIds === undefined || gesture.guideCandidateIds === null) {
        gesture.guideCandidateIds = smartGuideCandidateIds(nodes, [gesture.id], artboards);
      }
      if (gesture.snapContext === undefined || gesture.snapContext === null) {
        gesture.snapContext = buildCreateSnapContext(
          nodes,
          nodes[gesture.id]?.parent ?? store.rootId,
          artboards,
          gesture.guideCandidateIds,
          [gesture.id],
        );
      }
      const viewportWorld = getSnapViewportWorld();
      const movingWorld = applyToPoint(parentMatrix, moving);
      const snapped = snapLineEndpointDrag(nodes, movingWorld, {
        zoom: camera.zoom,
        candidateIds: gesture.guideCandidateIds,
        artboardIds: artboards,
        excludeIds: [gesture.id],
        context: gesture.snapContext,
        ...(viewportWorld === undefined ? {} : { viewport: viewportWorld }),
      });
      if (snapped.snappedX || snapped.snappedY) {
        const targetWorld = {
          x: movingWorld.x + snapped.delta.x,
          y: movingWorld.y + snapped.delta.y,
        };
        const targetLocal = toInversePoint(parentMatrix, targetWorld);
        if (targetLocal !== null) {
          if (event.shiftKey) {
            // The angle stays locked: solve on a snapped axis by sliding
            // along the ray. When both axes matched (an end-to-end catch),
            // accept a solve only if it also lands the other axis inside
            // the field, trying the nearer axis first; otherwise no snap.
            const pivot = event.altKey ? gesture.drag.center : gesture.drag.anchor;
            const solve = (axis: 'x' | 'y'): Vec2 | null => {
              const point = lineEndpointRaySnapPoint(pivot, construction.moving, targetLocal, axis);
              if (point === null) return null;
              if (snapped.snappedX && snapped.snappedY) {
                const other =
                  axis === 'x'
                    ? Math.abs(point.y - targetLocal.y)
                    : Math.abs(point.x - targetLocal.x);
                return other * camera.zoom <= SMART_GUIDE_THRESHOLD_PX ? point : null;
              }
              return point;
            };
            const order: readonly ('x' | 'y')[] =
              snapped.snappedX && snapped.snappedY
                ? Math.abs(snapped.delta.x) <= Math.abs(snapped.delta.y)
                  ? ['x', 'y']
                  : ['y', 'x']
                : snapped.snappedX
                  ? ['x']
                  : ['y'];
            for (const axis of order) {
              const point = solve(axis);
              if (point !== null) {
                moving = point;
                guides = snapped.guides;
                break;
              }
            }
          } else {
            moving = targetLocal;
            guides = snapped.guides;
          }
        }
      }
    }
    // Alt mirrors the corrected end around the centre, so both ends move
    // together; without it the pinned end never moves.
    const pivot = event.altKey ? gesture.drag.center : gesture.drag.anchor;
    const fixed = event.altKey
      ? { x: pivot.x * 2 - moving.x, y: pivot.y * 2 - moving.y }
      : construction.fixed;
    const frame = lineFrame(fixed, moving, gesture.drag.strokeWidth);
    // Stored unrounded, like the creation commit: the frame is re-solved from
    // the two endpoints, so any rounding — above all of the rotation, where
    // 0.0005 rad swings a 300px line's far end by ~0.07px — breaks the
    // end-to-end exactness the smart guide just promised.
    store.setPosition(gesture.id, frame.position, 'Change Line');
    store.setSize(gesture.id, frame.size, 'Change Line');
    store.setRotation(gesture.id, frame.rotation, 'Change Line');
    setSmartGuides(guides);
  };

  /**
   * v39 — shared contour-0 commit for every node-edit op (vertex drag,
   * insert, delete, toggle): wraps the points into the first contour, refits
   * the box to the new ink (v37.1 frame-tracking) and writes the store. One
   * label per op keeps each gesture's Undo entry self-explanatory.
   */
  const commitContour = (
    id: NodeId,
    node: PathNode,
    points: readonly PathPoint[],
    label: string,
    contourIndex = 0,
  ): void => {
    const targetContour = node.contours[contourIndex];
    if (targetContour === undefined) return;
    pathEditedSinceEnterRef.current = true;
    transientConvertedNodeRef.current = null;
    const contours = node.contours.map((contour, ci) =>
      ci === contourIndex ? { ...contour, points } : contour,
    );
    const refit = refitPathBox({ ...node, contours });
    if (refit !== null) {
      store.update(
        id,
        {
          position: refit.position,
          size: refit.size,
          contours: refit.contours,
          ...(refit.contours[0] === undefined ? {} : { points: refit.contours[0].points }),
        },
        label,
      );
    } else {
      store.update(
        id,
        {
          contours,
          ...(contourIndex === 0 ? { points } : {}),
        },
        label,
      );
    }
  };

  const applyPathNode = (
    event: {
      altKey: boolean;
      ctrlKey: boolean;
      metaKey: boolean;
      clientX: number;
      clientY: number;
    },
    gesture: PathNodeGesture,
  ): void => {
    if (!gesture.active) return;
    const node = nodes[gesture.id];
    if (node?.type !== 'path') return;
    const contour = node.contours[gesture.contourIndex];
    const current = contour?.points[gesture.index];
    if (contour === undefined || current === undefined) return;
    const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
    if (gesture.snapContext === undefined || gesture.snapContext === null) {
      gesture.snapContext = buildCreateSnapContext(
        nodes,
        nodes[gesture.id]?.parent ?? store.rootId,
        artboards,
        gesture.guideCandidateIds,
        [gesture.id],
      );
    }
    const viewportWorld = getSnapViewportWorld();
    const snapped = snapLineEndpointDrag(nodes, world, {
      zoom: camera.zoom,
      candidateIds: gesture.guideCandidateIds,
      artboardIds: artboards,
      excludeIds: [gesture.id],
      selfPathId: gesture.id,
      ...(gesture.contourIndex === 0 ? { selfPathPointIndex: gesture.index } : {}),
      snapEnabled: isSnapActive(event),
      context: gesture.snapContext,
      ...(viewportWorld === undefined ? {} : { viewport: viewportWorld }),
    });
    const snappedWorld = {
      x: world.x + snapped.delta.x,
      y: world.y + snapped.delta.y,
    };
    setSmartGuides(snapped.guides);
    const local = pathLocalPoint(nodes, gesture.id, snappedWorld);
    if (local === null) return;

    let nextPoint: typeof current;
    if (gesture.handleKind === 'point') {
      if (event.altKey) {
        nextPoint = {
          ...current,
          handleIn: {
            x: round3(current.x * 2 - local.x),
            y: round3(current.y * 2 - local.y),
          },
          handleOut: { x: round3(local.x), y: round3(local.y) },
        };
      } else {
        const dx = local.x - current.x;
        const dy = local.y - current.y;
        nextPoint = {
          ...current,
          x: round3(local.x),
          y: round3(local.y),
          ...(current.handleIn === undefined
            ? {}
            : { handleIn: { x: round3(current.handleIn.x + dx), y: round3(current.handleIn.y + dy) } }),
          ...(current.handleOut === undefined
            ? {}
            : { handleOut: { x: round3(current.handleOut.x + dx), y: round3(current.handleOut.y + dy) } }),
        };
      }
    } else if (gesture.handleKind === 'handle-in') {
      nextPoint = { ...current, handleIn: { x: round3(local.x), y: round3(local.y) } };
    } else {
      nextPoint = { ...current, handleOut: { x: round3(local.x), y: round3(local.y) } };
    }

    const points = contour.points.slice();
    points[gesture.index] = nextPoint;
    commitContour(gesture.id, node, points, 'Edit path', gesture.contourIndex);
  };

  /**
   * v52.3 / v67 — bare-click insert at the press point on any contour,
   * double-click-continuation guarded. The inserted anchor becomes selected.
   */
  const tryInsertAnchor = (gesture: PathSegmentGesture): void => {
    const node = nodes[gesture.id];
    if (node?.type !== 'path') return;
    const now = Date.now();
    const last = lastAnchorInsertRef.current;
    const insertRadius = 12 / Math.max(camera.zoom, Number.MIN_VALUE);
    if (
      last !== null &&
      now - last.time < 400 &&
      Math.hypot(last.world.x - gesture.pressHit.world.x, last.world.y - gesture.pressHit.world.y) <
        insertRadius
    ) {
      return;
    }
    const next = insertAnchorAtSegment(
      gesture.pressPoints,
      gesture.closed,
      gesture.segmentIndex,
      gesture.pressHit.t,
    );
    if (next === null) return;
    commitContour(gesture.id, node, next, 'Insert anchor', gesture.contourIndex);
    lastAnchorInsertRef.current = { time: now, world: gesture.pressHit.world };
    const segmentCount = gesture.closed
      ? gesture.pressPoints.length
      : gesture.pressPoints.length - 1;
    const insertAt =
      gesture.closed && gesture.segmentIndex === segmentCount - 1
        ? gesture.pressPoints.length
        : gesture.segmentIndex + 1;
    setSelectedAnchors([`${gesture.contourIndex}:${insertAt}`]);
  };

  const applyMultiRotate = (
    event: { shiftKey: boolean; clientX: number; clientY: number },
    gesture: RotateMultiGesture,
  ): void => {
    const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
    const delta = rotationDelta(gesture.pivot, gesture.pressCursor, world, event.shiftKey);
    const cos = Math.cos(delta);
    const sin = Math.sin(delta);
    // v44: one batched write per frame for the whole rotating selection.
    const updates: Array<{ id: NodeId; patch: NodePatch }> = [];
    for (const id of gesture.roots) {
      const snapshot = gesture.snapshots.get(id);
      const node = nodes[id];
      const parent = node?.parent;
      if (snapshot === undefined || node === undefined || parent === null || parent === undefined) {
        continue;
      }
      // Rigid turn: the centre orbits the pivot while the angle steps on.
      // Parents never move in this gesture, so the store matrix is current —
      // and it is the leaf's own call that maps its parent space to world.
      const dx = snapshot.center.x - gesture.pivot.x;
      const dy = snapshot.center.y - gesture.pivot.y;
      const center = {
        x: gesture.pivot.x + dx * cos - dy * sin,
        y: gesture.pivot.y + dx * sin + dy * cos,
      };
      const mapped = toInversePoint(parentWorldMatrix(nodes, id), center);
      if (mapped === null) continue;
      updates.push({
        id,
        patch: {
          position: {
            x: round3(mapped.x - node.size.width / 2),
            y: round3(mapped.y - node.size.height / 2),
          },
          rotation: round3(normalizeAngle(snapshot.angle + delta)),
        },
      });
    }
    store.updateMany(updates, 'Rotate');
    obbRotationFingerprintRef.current = computeObbRotationFingerprint(store.nodes, selection);
    const nextObbRotation = normalizeAngle(gesture.obb0.rotation + delta);
    activeDragObbRef.current = {
      ...gesture.obb0,
      rotation: nextObbRotation,
    };
    setSessionObbRotation(nextObbRotation);
    setTransformHud({ kind: 'rotate', text: formatRotationLabel(delta, true), point: world });
  };

  const applyMove = (
    event: {
      altKey: boolean;
      shiftKey: boolean;
      ctrlKey: boolean;
      metaKey: boolean;
      clientX: number;
      clientY: number;
    },
    gesture: MoveGesture,
  ): void => {
    // Alt toggles duplication live: copies spawn under the cursor while the
    // originals snap back; releasing Alt removes the copies again. All of it
    // folds into the one open transaction, relabelled to match.
    const wantCopies = event.altKey && gesture.sources.size > 0;
    const haveCopies = gesture.copies.length > 0;
    if (wantCopies !== haveCopies) {
      if (wantCopies) {
        // Snap the originals home, spawn copies at their spots, move those.
        // v44: one batched write instead of one commit per node.
        store.setPositions(
          [...gesture.sources].map(
            ([id, origin]) => [id, { x: origin.x, y: origin.y }] as [NodeId, Vec2],
          ),
          'Move',
        );
        const copies = duplicateRoots(store, [...gesture.sources.keys()], { x: 0, y: 0 });
        const entries = [...gesture.sources.entries()];
        const targets = new Map<NodeId, Vec2>();
        copies.forEach((copy, index) => {
          const entry = entries[index];
          if (entry !== undefined) targets.set(copy, { ...entry[1] });
        });
        gesture.targets = targets;
        gesture.copies = copies;
        // v52.8: the moving set changed — the gesture's stationary snap caches
        // are stale (the new copies are now moving members).
        gesture.guideCandidateIds = null;
        gesture.guideArtboardIds = null;
        gesture.snapContext = null;
        gesture.backdropStaticOccluders = null;
        store.relabelTransaction('Duplicate');
        onSelectionChange([...copies]);
      } else {
        // Alt released: drop the copies, move the originals again.
        for (const id of gesture.copies) store.remove(id);
        gesture.copies = [];
        gesture.targets = new Map(gesture.sources);
        // v52.8: same invalidation — the copies left the document structure.
        gesture.guideCandidateIds = null;
        gesture.guideArtboardIds = null;
        gesture.snapContext = null;
        gesture.backdropStaticOccluders = null;
        store.relabelTransaction('Move');
        onSelectionChange([...gesture.sources.keys()]);
      }
    }
    const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
    let dx = world.x - gesture.startWorld.x;
    let dy = world.y - gesture.startWorld.y;
    // Shift latches the axis on the first meaningful travel and holds it
    // while Shift stays down. Re-deriving dominance from the raw delta on
    // every event let pointer jitter flip the lock mid-drag, yanking the
    // object off its path exactly when the user was easing it into place.
    let axisLock: 'x' | 'y' | null = null;
    if (event.shiftKey) {
      if (gesture.axisLock !== null) {
        axisLock = gesture.axisLock;
      } else if (Math.max(Math.abs(dx), Math.abs(dy)) >= AXIS_LATCH_MIN_WORLD_PX) {
        axisLock = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
        gesture.axisLock = axisLock;
      }
    } else {
      gesture.axisLock = null;
    }
    if (axisLock === 'x') dy = 0;
    else if (axisLock === 'y') dx = 0;
    const movingIds = [...gesture.targets.keys()];
    // Anchored Auto Layout structural sub-containers (e.g. Column 1 / Column 2
    // inside a 2-Col Row, or Grid Cards inside a Bento Grid) stay locked to
    // sibling reordering within their own Auto Layout parent on canvas drag.
    const anchoredSlotParentId = resolveAnchoredSlotDragParent(store.nodes, movingIds);
    // v52.8: the guide candidate set and the stationary snap candidates are
    // invariant for the gesture (only the moving node's position changes), so
    // they are computed once and reused by every pointer event. On a 245-layer
    // project this removes the per-event whole-document walk that held the
    // drag at ~26 ms/frame in the v52.7 on-device report.
    if (gesture.guideCandidateIds === null || gesture.guideArtboardIds === null) {
      gesture.guideCandidateIds = smartGuideCandidateIds(nodes, movingIds, artboards);
      gesture.guideArtboardIds = gesture.guideCandidateIds.filter((id) =>
        artboards.includes(id),
      );
    }
    if (gesture.snapContext === null) {
      gesture.snapContext = buildMoveSnapContext(
        nodes,
        movingIds,
        gesture.guideArtboardIds,
        gesture.movingBounds,
        gesture.guideCandidateIds,
      );
    }
    const viewportWorld = getSnapViewportWorld();
    const snapped = snapMove(
      nodes,
      movingIds,
      { x: dx, y: dy },
      {
        zoom: camera.zoom,
        lockedAxis: axisLock,
        candidateIds: gesture.guideCandidateIds,
        artboardIds: gesture.guideArtboardIds,
        movingBounds: gesture.movingBounds,
        snapEnabled: anchoredSlotParentId === null && isSnapActive(event),
        // Hysteresis: the previous event's driving match holds its axis so a
        // snapped object stays glued to its guide in dense artboards.
        stickyMatches: gesture.snapKeys,
        context: gesture.snapContext,
        ...(viewportWorld === undefined ? {} : { viewport: viewportWorld }),
      },
    );
    gesture.snapKeys = { ...snapped.drivingMatches };
    dx = snapped.delta.x;
    dy = snapped.delta.y;
    // v52.14: most drag frames produce NO guides; a fresh empty array per
    // frame forced a second React render per coalesced commit. Reuse the
    // current state when both sides are empty so React bails out.
    setSmartGuides((current) =>
      current.length === 0 && snapped.guides.length === 0 ? current : snapped.guides,
    );

    // Parent assignment is based on the post-snap visual bounding box, not the
    // pointer or shape centre. The resolver always chooses the greatest
    // positive overlap area. Component instances are validated separately at
    // gesture end so an invalid drop can cancel the whole transaction.
    const movedBounds =
      gesture.movingBounds === null
        ? null
        : {
            ...gesture.movingBounds,
            x: gesture.movingBounds.x + snapped.delta.x,
            y: gesture.movingBounds.y + snapped.delta.y,
          };

    // The backdrop fast path paints moving roots in a final pass. That is
    // equivalent to the document order only while they do not cover a static
    // sibling that should paint above them. Cache those upper regions once per
    // gesture and latch the fallback: switching back after the first overlap
    // would make the canvas visibly reorder itself as the pointer reverses.
    if (!gesture.backdropOrderUnsafe) {
      if (gesture.backdropStaticOccluders === null) {
        gesture.backdropStaticOccluders = dragBackdropStaticOccluders(nodes, movingIds);
      }
      if (dragBackdropHasOrderOverlap(gesture.backdropStaticOccluders, movedBounds)) {
        gesture.backdropOrderUnsafe = true;
      }
    }

    let target =
      anchoredSlotParentId !== null
        ? artboardOwner(nodes, anchoredSlotParentId, artboards)
        : artboardDropTarget(nodes, artboards, movedBounds, new Set(movingIds));
    if ([...movingIds].some((id) => {
      const node = nodes[id];
      return node?.instanceId !== undefined && artboardOwner(nodes, id, artboards) !== target;
    })) {
      target = null;
    }
    gesture.targetArtboardId = target;
    setArtboardDropTargetId(anchoredSlotParentId !== null ? null : target);

    // v44: the whole frame of a multi-drag lands as ONE store write — one
    // commit, one notification, one history delta entry — instead of one
    // commit per shape per pointer-move (21,600 commits on a 120-shape drag).
    const anchoredParentFrame =
      anchoredSlotParentId === null ? undefined : store.getNode(anchoredSlotParentId);
    const positionEntries: Array<readonly [NodeId, Vec2]> = [];
    for (const [id, origin] of gesture.targets) {
      // snapMove solves in world space. Node positions are local to their
      // parent, though, so applying dx/dy directly would distort a drag as
      // soon as the parent is rotated or scaled. Convert per root while using
      // the press-time scene snapshot; every selected root may have a
      // different parent transform.
      const localDelta = parentSpaceDelta(nodes, id, snapped.delta);
      const liveNode = store.getNode(id);
      if (
        anchoredParentFrame !== undefined &&
        isAutoLayoutFrame(anchoredParentFrame) &&
        liveNode !== undefined
      ) {
        positionEntries.push([
          id,
          clampAnchoredSlotPosition(anchoredParentFrame, liveNode, origin, localDelta),
        ]);
      } else {
        positionEntries.push([id, { x: origin.x + localDelta.x, y: origin.y + localDelta.y }]);
      }
    }
    // Detect if pointer is over an Auto Layout container that can accept the dragged items
    const movingSubtree = new Set<NodeId>();
    for (const mid of movingIds) {
      for (const desc of descendantsOf(store.nodes, mid, true)) movingSubtree.add(desc);
    }
    const hitUnderCursor = hitTestAll(store.nodes, store.rootId, world);
    let hoverAutoFrameId: NodeId | null = anchoredSlotParentId;
    if (hoverAutoFrameId === null) {
      for (const hitId of hitUnderCursor) {
        if (movingSubtree.has(hitId)) continue;
        const candidate = store.nodes[hitId];
        if (
          candidate !== undefined &&
          !candidate.locked &&
          isAutoLayoutFrame(candidate) &&
          movingIds.every((mid) => canReparent(store.nodes, mid, hitId))
        ) {
          hoverAutoFrameId = hitId;
          break;
        }
      }
    }
    // Phase 1.1: Reorder hysteresis cushion — when dragging a single in-flow child
    // inside a tight Hug Auto Layout parent, keep it attached to its parent while
    // within 20 screen px of the parent's box so slight jitter never ejects it.
    if (hoverAutoFrameId === null && movingIds.length === 1) {
      const sole = store.getNode(movingIds[0]!);
      if (
        sole !== undefined &&
        sole.parent !== null &&
        effectiveLayoutPositioning(sole) === 'auto'
      ) {
        const parentFrame = store.getNode(sole.parent);
        if (parentFrame !== undefined && !parentFrame.locked && isAutoLayoutFrame(parentFrame)) {
          const pBounds = worldBounds(store.nodes, parentFrame.id);
          const margin = 20 / Math.max(0.1, camera.zoom);
          if (
            pBounds !== null &&
            world.x >= pBounds.x - margin &&
            world.x <= pBounds.x + pBounds.width + margin &&
            world.y >= pBounds.y - margin &&
            world.y <= pBounds.y + pBounds.height + margin
          ) {
            hoverAutoFrameId = parentFrame.id;
          }
        }
      }
    }

    const allAlreadyAbsoluteInHoverFrame =
      hoverAutoFrameId !== null &&
      movingIds.length > 0 &&
      movingIds.every((mid) => {
        const mn = store.getNode(mid);
        return (
          mn !== undefined &&
          mn.parent !== null &&
          effectiveLayoutPositioning(mn) === 'absolute' &&
          hitUnderCursor.includes(mn.parent)
        );
      });

    if (hoverAutoFrameId !== null && !allAlreadyAbsoluteInHoverFrame) {
      const localCursor = toInversePoint(worldMatrix(store.nodes, hoverAutoFrameId), world);
      const soleMovingId = movingIds.length === 1 ? movingIds[0] : undefined;
      const indicator =
        localCursor === null
          ? null
          : computeAutoLayoutDropIndicator(
              store.nodes,
              hoverAutoFrameId,
              localCursor,
              movingIds,
              store.variables,
            );
      const ignoreAutoLayout = anchoredSlotParentId === null && ignoreAutoLayoutModifier(event);
      const displayedIndicator =
        indicator === null
          ? null
          : ignoreAutoLayout
            ? { ...indicator, positioning: 'absolute' as const }
            : indicator;
      gesture.autoLayoutDrop = displayedIndicator;
      setAutoLayoutDropIndicator(displayedIndicator);

      // Live reorder when dragging a single in-flow child inside its own Auto Layout parent.
      // The explicit Ctrl/Cmd+Shift override suppresses reordering and changes
      // the child to absolute positioning on release instead.
      if (soleMovingId !== undefined && indicator !== null && !ignoreAutoLayout) {
        const soleNode = store.getNode(soleMovingId);
        const parentNode = store.getNode(hoverAutoFrameId);
        if (
          soleNode !== undefined &&
          parentNode !== undefined &&
          soleNode.parent === hoverAutoFrameId &&
          effectiveLayoutPositioning(soleNode) === 'auto'
        ) {
          const currentIdx = parentNode.children.indexOf(soleMovingId);
          if (currentIdx !== indicator.insertIndex) {
            store.reorder(soleMovingId, indicator.insertIndex, 'Reorder');
          }
        }
      }
    } else {
      gesture.autoLayoutDrop = null;
      setAutoLayoutDropIndicator((prev) => (prev === null ? prev : null));
    }

    store.setPositions(positionEntries, 'Move', { skipAutoLayout: true });
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.button === 2) return;
    // Clicking the canvas returns keyboard intent to the canvas; release focus from
    // sidebar/timeline buttons (e.g. Close Timeline, Done) so pressing Enter/Space
    // to edit vector nodes or pan never re-fires a stale button click.
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLButtonElement) {
      document.activeElement.blur();
    }
    // v57.1: if the user clicks the canvas while scrubbing/playing a Motion preview,
    // cleanly exit preview mode first (unless middle-button panning) so edits never
    // target a ghost preview frame or corrupt another keyframe.
    if (effectiveRenderOverride !== undefined && event.button === 0 && tool !== 'pan') {
      onMotionCanvasInteract?.();
      if (!allowEditDuringOverride) {
        return;
      }
    }
    // A queued gesture frame belongs to the PREVIOUS gesture — drop it before
    // this press installs its own gesture, or the stale payload would apply
    // against the fresh gesture object on the next animation frame.
    dropGestureFrame(gestureFrameStateRef.current);
    // A canvas press commits an open text session first, then acts as usual.
    if (editingId !== null) finishEdit(true);
    // A lost pointerup (alt-tab, OS overflow, capture loss) leaves the
    // previous gesture — and its transaction — dangling. Force-close it the
    // same way a release would, so the new press starts from a clean store:
    // an orphaned transaction silently disables undo for the whole session.
    if (gestureRef.current !== null) endGesture();
    // v52.4: capture is best-effort. A pointer id the browser does not track
    // (synthetic PointerEvents from the benchmark driver, or a pointer that
    // died between down and this line) makes setPointerCapture THROW — which
    // used to abort the whole press handler. The gesture logic below does not
    // depend on capture: pointermove/up listeners sit on this same canvas.
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // ignored — capture is an optimisation, not a precondition
    }
    const point = localPoint(event.clientX, event.clientY);
    const world = screenToWorld(camera, point);
    movedRef.current = false;

    if (tool === 'pan' || event.button === 1) {
      if (event.button === 1) event.preventDefault();
      gestureRef.current = { kind: 'pan', lastX: event.clientX, lastY: event.clientY };
      setPanning(true);
      return;
    }

    if (tool === 'pen') {
      handlePenClick(world, event.detail, { x: event.clientX, y: event.clientY }, isSnapActive(event));
      return;
    }

    if (isCreateTool(tool)) {
      setSmartGuides([]);
      setDraft(null);
      setPenDraft([]);
      // Creation ignores whatever is under the cursor: the press only picks
      // the parent frame. Bare clicks resolve at release (deselect, edit, or
      // stamp — per tool), while drags preview and stamp their rect.
      gestureRef.current = {
        kind: 'create',
        shape: tool === 'shape' ? shapeKind : tool,
        anchorWorld: world,
        downClient: { x: event.clientX, y: event.clientY },
        parentId: resolveCreationParent(nodes, store.rootId, world),
        hadSelection: selection.length > 0,
        selectedWasText: selection.some((id) => nodes[id]?.type === 'text'),
      };
      return;
    }

    const single = selection.length === 1 ? selection[0] : undefined;
    const singleType = single === undefined ? undefined : nodes[single]?.type;
    if (tool === 'select') {
      if (
        motionPathOverlay !== undefined &&
        motionPathOverlay.length > 0 &&
        onDragMotionPathAnchor !== undefined &&
        event.button === 0
      ) {
        const anchorHit = hitTestMotionPathAnchor(
          motionPathOverlay,
          world,
          10 / Math.max(camera.zoom, 0.05),
        );
        if (anchorHit !== null) {
          onSelectionChange([anchorHit.nodeId]);
          onDragMotionPathAnchor(
            anchorHit.nodeId,
            anchorHit.timeMs,
            anchorHit.anchor.localX,
            anchorHit.anchor.localY,
            'start',
          );
          gestureRef.current = {
            kind: 'motion-path-anchor',
            nodeId: anchorHit.nodeId,
            timeMs: anchorHit.timeMs,
            startWorld: world,
            startLocalX: anchorHit.anchor.localX,
            startLocalY: anchorHit.anchor.localY,
            lastLocalX: anchorHit.anchor.localX,
            lastLocalY: anchorHit.anchor.localY,
          };
          return;
        }
      }
      const hitFoldId = hitViewportFoldLine(nodes, store.rootId, world, camera);
      if (hitFoldId !== null) {
        const ab = nodes[hitFoldId];
        if (ab !== undefined && ab.type === 'frame' && ab.isArtboard && ab.viewportHeight !== undefined) {
          const wm = worldMatrix(nodes, hitFoldId);
          onSelectionChange([hitFoldId]);
          gestureRef.current = {
            kind: 'fold-line',
            artboardId: hitFoldId,
            artboardTopY: wm.f,
            artboardHeight: ab.size.height,
            startViewportHeight: ab.viewportHeight,
            currentViewportHeight: ab.viewportHeight,
          };
          setFoldDragPreview({ artboardId: hitFoldId, height: ab.viewportHeight });
          setHoveredFoldArtboardId(hitFoldId);
          setHoverCursor('ns-resize');
          return;
        }
      }
    }
    if (prototypeMode && tool === 'select') {
      // 1. Draggable `+` connector port on the right edge of the selected node.
      if (single !== undefined && hitTestPrototypeHandle(nodes, single, world, camera.zoom)) {
        prototypeWireTargetRef.current = null;
        gestureRef.current = {
          kind: 'prototype-wire',
          sourceNodeId: single,
          sourceFrameId: owningPrototypeFrame(nodes, store.rootId, single),
        };
        setPrototypeWireDraft({
          sourceNodeId: single,
          cursorWorld: world,
          targetFrameId: null,
        });
        return;
      }
      // 2. Flow start badge above top-level frames (click selects, double-click plays).
      const hitFlow = hitTestFlowBadge(nodes, doc.flows, world, camera.zoom);
      if (hitFlow !== null) {
        onSelectionChange([hitFlow.startFrameId]);
        if (event.detail >= 2) onPlayFlow?.(hitFlow.id);
        return;
      }
      // 3. Existing wire destination arrowhead — drag to re-wire or drop on empty canvas to detach/delete.
      const connections = collectPrototypeConnections(nodes, store.rootId);
      const hitEnd = hitTestPrototypeWireEndpoint(
        nodes,
        connections,
        world,
        12 / Math.max(camera.zoom, 0.05),
        selectedInteractionId,
      );
      if (hitEnd !== null) {
        onSelectionChange([hitEnd.sourceNodeId]);
        onSelectInteraction?.(hitEnd.interactionId);
        prototypeWireTargetRef.current = hitEnd.targetId;
        gestureRef.current = {
          kind: 'prototype-wire',
          sourceNodeId: hitEnd.sourceNodeId,
          sourceFrameId: owningPrototypeFrame(nodes, store.rootId, hitEnd.sourceNodeId),
          rewireInteractionId: hitEnd.interactionId,
        };
        setPrototypeWireDraft({
          sourceNodeId: hitEnd.sourceNodeId,
          cursorWorld: world,
          targetFrameId: hitEnd.targetId,
          rewireInteractionId: hitEnd.interactionId,
        });
        return;
      }
      // 4. Existing Bézier connection wire — click selects its source layer & interaction card.
      const hitConn = hitTestPrototypeConnection(
        nodes,
        connections,
        world,
        10 / Math.max(camera.zoom, 0.05),
      );
      if (hitConn !== null) {
        onSelectionChange([hitConn.sourceNodeId]);
        onSelectInteraction?.(hitConn.interactionId);
        return;
      }
    }
    if (tool === 'select' && single !== undefined && singleType === 'path' && pathEditId === single) {
      const handle = hitPathHandle(nodes, single, world, camera.zoom);
      if (handle !== null) {
        const active = !isLocked(single);
        if (active) store.beginTransaction('Edit path');
        gestureRef.current = {
          kind: 'path-node',
          id: single,
          contourIndex: handle.contourIndex,
          index: handle.index,
          handleKind: handle.kind,
          guideCandidateIds: smartGuideCandidateIds(nodes, [single], artboards),
          active,
        };
        return;
      }
      const segmentHit = hitPathSegment(nodes, single, world, camera.zoom);
      if (segmentHit !== null) {
        const node = nodes[single];
        const contour = node?.type === 'path' ? node.contours[segmentHit.contourIndex] : undefined;
        const active = node?.type === 'path' && contour !== undefined && !isLocked(single);
        if (active) store.beginTransaction('Edit path');
        gestureRef.current = {
          kind: 'path-segment',
          id: single,
          contourIndex: segmentHit.contourIndex,
          segmentIndex: segmentHit.segmentIndex,
          active,
          pressHit: segmentHit,
          pressPoints: contour?.points ?? [],
          closed: contour?.closed ?? false,
          downClient: { x: event.clientX, y: event.clientY },
        };
        return;
      }
      // v52.2 — node edit owns the pointer. A press that touched neither an
      // anchor/handle nor a segment yet still stacks on the edited path —
      // most often the FILL BODY of the shape — used to fall through to the
      // generic select logic, became a MOVE gesture and the whole shape ran
      // away while the user was adding a point (the retest report, both
      // screenshots: shape translated by the drag). It is INERT instead:
      // Figma's vector edit has no body drag, no body resize, no body
      // rotate. Presses that land past the path's ink (empty canvas, another
      // layer outside the stack) keep the normal fallthrough so clicking
      // away still exits the mode — selection change clears pathEditId.
      if (
        hitTestAll(nodes, store.rootId, world, {
          tolerance: LINE_PICK_TOLERANCE_PX / camera.zoom,
        }).includes(single)
      ) {
        return;
      }
    }
    const isPointerTool = tool === 'select' || tool === 'scale';
    if (isPointerTool && single !== undefined && singleType === 'line') {
      // A line's handles are its two endpoint dots: pressing one drags that
      // end, and the eight shape-box corners never apply.
      const endpoint = hitLineEndpoint(nodes, single, world, camera);
      const drag = endpoint === null ? null : lineEndpointDragStart(nodes, single, endpoint);
      if (endpoint !== null && drag !== null) {
        const active = !isLocked(single);
        if (active) store.beginTransaction('Change Line');
        const started: LineEndpointGesture = {
          kind: 'line-endpoint',
          id: single,
          endpoint,
          drag,
          active,
        };
        gestureRef.current = started;
        return;
      }
      if (hitRotateHandle(nodes, single, world, camera)) {
        const active = !isLocked(single);
        if (active) store.beginTransaction('Rotate');
        const pressCenter = worldCenter(nodes, single) ?? undefined;
        const started: RotateGesture = {
          kind: 'rotate',
          id: single,
          active,
          ...(pressCenter === undefined ? {} : { pressCenter }),
        };
        gestureRef.current = started;
        return;
      }
    } else if (isPointerTool && single !== undefined && singleType !== 'group') {
      const cornerNode = nodes[single];
      const cornerHit =
        tool === 'select' &&
        (cornerNode?.type === 'rect' ||
          cornerNode?.type === 'frame' ||
          cornerNode?.type === 'image')
          ? hitCornerRadiusHandle(nodes, single, world, camera)
          : null;
      if (cornerHit !== null) {
        const active = !isLocked(single);
        if (active) store.beginTransaction('Change corner radius');
        // Anchor the delta drag on the grab state so the value cannot jump
        // when the grab lands a few pixels off the handle centre.
        const started: CornerRadiusGesture = {
          kind: 'corner-radius',
          id: single,
          corner: cornerHit,
          startRadius: authoredCornerRadii(nodes, single)?.[cornerHit] ?? 0,
          startInset:
            cornerPointerInsetFromWorldPoint(nodes, single, world, cornerHit) ?? 0,
          active,
        };
        gestureRef.current = started;
        return;
      }
      const origin = nodes[single];
      const handle = hitResizeHandle(nodes, single, world, camera);
      if (handle !== null && origin !== undefined) {
        const active = !isLocked(single);
        const mode: 'select' | 'scale' = tool === 'scale' ? 'scale' : 'select';
        if (active) store.beginTransaction(mode === 'scale' ? 'Scale' : 'Resize');
        resizeFlipSessionRef.current = false;
        const cornerRadii =
          origin.type === 'rect' || origin.type === 'frame' || origin.type === 'image'
            ? authoredCornerRadii(nodes, single)
            : null;
        let descendantSnapshots: Map<NodeId, ScaleExtraSnapshot> | undefined;
        if (mode === 'scale' && origin.type === 'frame' && origin.children.length > 0) {
          descendantSnapshots = new Map();
          for (const descId of descendantsOf(nodes, single, false)) {
            const desc = nodes[descId];
            if (desc === undefined || desc.locked) continue;
            const descRadii =
              desc.type === 'rect' || desc.type === 'frame' || desc.type === 'image'
                ? authoredCornerRadii(nodes, descId)
                : null;
            descendantSnapshots.set(descId, {
              position: { ...desc.position },
              size: { ...desc.size },
              ...(desc.type === 'text'
                ? {
                    fontSize: desc.fontSize,
                    letterSpacing: desc.letterSpacing,
                    ...(desc.paragraphSpacing !== undefined
                      ? { paragraphSpacing: desc.paragraphSpacing }
                      : {}),
                  }
                : {}),
              ...(desc.strokes.length > 0
                ? { strokes: desc.strokes.map((s) => ({ ...s })) }
                : {}),
              ...(descRadii !== null ? { cornerRadii: descRadii } : {}),
              ...(desc.effects !== undefined ? { effects: desc.effects } : {}),
              ...(desc.type === 'frame'
                ? {
                    ...(desc.padding !== undefined ? { padding: [...desc.padding] as LayoutPadding } : {}),
                    ...(desc.itemSpacing !== undefined ? { itemSpacing: desc.itemSpacing } : {}),
                    ...(desc.counterAxisSpacing !== undefined
                      ? { counterAxisSpacing: desc.counterAxisSpacing }
                      : {}),
                  }
                : {}),
              ...(desc.type === 'path' ? { contours: desc.contours } : {}),
            });
          }
        }
        const started: ResizeSingleGesture = {
          kind: 'resize-single',
          id: single,
          handle,
          mode,
          origin: {
            position: { ...origin.position },
            size: { ...origin.size },
            rotation: origin.rotation,
            // Figma Model A: only `scale` mode carries fontSize/letterSpacing into
            // geometric resize/snap; `select` mode reshapes the text frame only.
            ...(origin.type === 'text' && mode === 'scale'
              ? { fontSize: origin.fontSize, letterSpacing: origin.letterSpacing }
              : {}),
          },
          ...(origin.type === 'text'
            ? {
                originAutoSize: origin.autoSize,
                originFontSize: origin.fontSize,
                originLetterSpacing: origin.letterSpacing,
                ...(origin.paragraphSpacing !== undefined
                  ? { originParagraphSpacing: origin.paragraphSpacing }
                  : {}),
              }
            : {}),
          ...(origin.strokes !== undefined && origin.strokes.length > 0
            ? { originStrokes: origin.strokes.map((s) => ({ ...s })) }
            : {}),
          ...(cornerRadii !== null ? { originCornerRadii: cornerRadii } : {}),
          ...(origin.effects !== undefined ? { originEffects: origin.effects } : {}),
          ...(origin.type === 'frame' && mode === 'scale'
            ? {
                ...(origin.padding !== undefined ? { originPadding: [...origin.padding] as LayoutPadding } : {}),
                ...(origin.itemSpacing !== undefined ? { originItemSpacing: origin.itemSpacing } : {}),
                ...(origin.counterAxisSpacing !== undefined
                  ? { originCounterAxisSpacing: origin.counterAxisSpacing }
                  : {}),
              }
            : {}),
          ...(descendantSnapshots !== undefined && descendantSnapshots.size > 0
            ? { descendantSnapshots }
            : {}),
          ...(origin.type === 'path' ? { contours0: origin.contours } : {}),
          active,
        };
        gestureRef.current = started;
        return;
      }
      // Phase 1.3: Figma-style on-canvas Gap / Row-Gap / Padding handles on a selected Auto Layout frame.
      if (tool === 'select' && origin !== undefined && isAutoLayoutFrame(origin)) {
        const alHandle = hitTestAutoLayoutHandle(nodes, single, world, camera.zoom, store.variables);
        if (alHandle !== null) {
          const active = !isLocked(single);
          const txLabel =
            alHandle.kind === 'gap'
              ? 'Change gap'
              : alHandle.kind === 'row-gap'
                ? 'Change row gap'
                : 'Change padding';
          if (active) store.beginTransaction(txLabel);
          const started: AutoLayoutHandleGesture = {
            kind: 'autolayout-handle',
            frameId: single,
            handle: alHandle,
            startWorld: world,
            startItemSpacing: effectiveItemSpacing(origin, store.variables),
            startCounterSpacing: effectiveCounterSpacing(origin, store.variables),
            startPadding: effectivePadding(origin, store.variables),
            active,
          };
          gestureRef.current = started;
          setActiveAutoLayoutHandleId(alHandle.id);
          setTransformHud({
            kind: 'dimension',
            text:
              alHandle.kind === 'gap'
                ? `Gap: ${Math.round(alHandle.value)}px`
                : alHandle.kind === 'row-gap'
                  ? `Row gap: ${Math.round(alHandle.value)}px`
                  : `Padding: ${Math.round(alHandle.value)}px`,
            point: world,
          });
          return;
        }
      }
      const singleSubContainer = isAnchoredAutoLayoutSlot(nodes, single);
      if (hitRotateHandle(nodes, single, world, camera) && !isArtboardId(single) && !singleSubContainer) {
        const active = !isLocked(single);
        if (active) store.beginTransaction('Rotate');
        const pressCenter = worldCenter(nodes, single) ?? undefined;
        const started: RotateGesture = {
          kind: 'rotate',
          id: single,
          active,
          ...(pressCenter === undefined ? {} : { pressCenter }),
        };
        gestureRef.current = started;
        return;
      }
      // v59.0: Figma-style outside-corner rotate zones on single nodes.
      if (!isArtboardId(single) && !singleSubContainer && origin !== undefined) {
        const singleObb = nodeWorldObb(nodes, single);
        if (singleObb !== null && hitObbCornerRotateZone(singleObb, world, camera) !== null) {
          const active = !isLocked(single);
          if (active) store.beginTransaction('Rotate');
          const pressCenter = worldCenter(nodes, single) ?? undefined;
          const started: RotateGesture = {
            kind: 'rotate',
            id: single,
            active,
            ...(pressCenter === undefined ? {} : { pressCenter }),
            fromCorner: true,
            startRotation: origin.rotation,
            pressCursor: world,
          };
          gestureRef.current = started;
          return;
        }
      }
    }

    // v59.0: Unified OBB frame for multi-selections AND lone Groups (resize +
    // orbiting top rotate grip + Figma outside-corner rotate zones).
    if (
      isPointerTool &&
      (selection.length > 1 || (single !== undefined && nodes[single]?.type === 'group'))
    ) {
      const leaves = collectScaleLeaves(nodes, selection);
      const obb = resolveSelectionObb();
      if (obb !== null) {
        const handle = hitObbResizeHandle(obb, world, camera);
        if (handle !== null) {
          const snapshots = captureObbLeafSnapshots(nodes, leaves);
          const mode: 'select' | 'scale' = tool === 'scale' ? 'scale' : 'select';
          let scaleExtras: Map<NodeId, ScaleExtraSnapshot> | undefined;
          if (mode === 'scale') {
            scaleExtras = new Map();
            for (const leafId of leaves) {
              const leaf = nodes[leafId];
              if (leaf === undefined) continue;
              const leafRadii =
                leaf.type === 'rect' || leaf.type === 'frame' || leaf.type === 'image'
                  ? authoredCornerRadii(nodes, leafId)
                  : null;
              scaleExtras.set(leafId, {
                position: { ...leaf.position },
                size: { ...leaf.size },
                ...(leaf.strokes.length > 0
                  ? { strokes: leaf.strokes.map((s) => ({ ...s })) }
                  : {}),
                ...(leafRadii !== null ? { cornerRadii: leafRadii } : {}),
                ...(leaf.effects !== undefined ? { effects: leaf.effects } : {}),
                ...(leaf.type === 'frame'
                  ? {
                      ...(leaf.padding !== undefined ? { padding: [...leaf.padding] as LayoutPadding } : {}),
                      ...(leaf.itemSpacing !== undefined ? { itemSpacing: leaf.itemSpacing } : {}),
                      ...(leaf.counterAxisSpacing !== undefined
                        ? { counterAxisSpacing: leaf.counterAxisSpacing }
                        : {}),
                    }
                  : {}),
              });
            }
          }
          store.beginTransaction(mode === 'scale' ? 'Scale' : 'Resize');
          activeDragObbRef.current = obb;
          const started: ResizeMultiGesture = {
            kind: 'resize-multi',
            handle,
            mode,
            obb0: obb,
            leaves,
            snapshots,
            ...(scaleExtras !== undefined ? { scaleExtras } : {}),
          };
          gestureRef.current = started;
          return;
        }
        const roots = resolveObbRotateRoots(selection);
        if (
          roots.length > 0 &&
          (hitObbRotateHandle(obb, world, camera) ||
            hitObbCornerRotateZone(obb, world, camera) !== null)
        ) {
          const snapshots = new Map<NodeId, { center: Vec2; angle: number }>();
          for (const id of roots) {
            const node = nodes[id];
            const center = worldCenter(nodes, id);
            if (node !== undefined && center !== null) {
              snapshots.set(id, { center, angle: node.rotation });
            }
          }
          store.beginTransaction('Rotate');
          activeDragObbRef.current = obb;
          const started: RotateMultiGesture = {
            kind: 'rotate-multi',
            pivot: obb.center,
            obb0: obb,
            pressCursor: world,
            roots,
            snapshots,
          };
          gestureRef.current = started;
          return;
        }
      }
    }

    const hitOptions = { tolerance: LINE_PICK_TOLERANCE_PX / camera.zoom };
    const hitId = hitTest(nodes, store.rootId, world, hitOptions);
    const shiftKey = event.shiftKey;
    const deepKey = event.metaKey || event.ctrlKey;
    const additive = shiftKey || deepKey;
    // Deep selection keeps hidden layers usable: when the lone selected node
    // sits under the cursor but another layer paints over it, pressing grabs
    // the selection instead of the cover. Handles resolved above keep their
    // priority, and artboards never translate, so both stay out of this
    // override.
    let effectiveHitId = hitId;
    if (
      hitId !== null &&
      !additive &&
      selection.length === 1 &&
      hitId !== selection[0] &&
      !isArtboardId(selection[0]!) &&
      hitTestAll(nodes, store.rootId, world, hitOptions).includes(selection[0]!)
    ) {
      effectiveHitId = selection[0]!;
    }
    if (effectiveHitId === null) {
      gestureRef.current = {
        kind: 'marquee',
        anchor: world,
        downClient: { x: event.clientX, y: event.clientY },
        clickSelectId: null,
        additive: shiftKey,
        baseSelection: [...selection],
      };
      return;
    }
    // Artboards are anchored scene surfaces: dragging one marquees its
    // content, a bare click selects the board itself, and its position
    // never changes by dragging. Dimensions stay editable via the handles.
    // Keep existing selection intact while holding pointerdown so the inspector
    // never flashes "No layer selected" before an actual marquee drag starts.
    if (isArtboardId(effectiveHitId)) {
      gestureRef.current = {
        kind: 'marquee',
        anchor: world,
        downClient: { x: event.clientX, y: event.clientY },
        clickSelectId: effectiveHitId,
        additive: shiftKey,
        baseSelection: [...selection],
      };
      return;
    }
    // v61.0: Principled Figma selection model — first contact selects the
    // outermost Group (or peer inside an already-drilled Group); Ctrl/Cmd+Click
    // deep-selects the exact leaf; dragging an active multi-selection moves all
    // selected items together.
    const downSelection = [...selection];
    const resolvedPress = resolveCanvasPressTarget(nodes, downSelection, effectiveHitId, {
      shiftKey,
      deepKey,
      activeMotionNodeId,
    });
    const { pressTarget, moveSet, keepsMultiSelection } = resolvedPress;
    if (
      !shiftKey &&
      !keepsMultiSelection &&
      (downSelection.length !== 1 || downSelection[0] !== pressTarget)
    ) {
      onSelectionChange([pressTarget]);
    }
    gestureRef.current = {
      kind: 'press',
      downClient: { x: event.clientX, y: event.clientY },
      downWorld: world,
      hitId: effectiveHitId,
      moveSet,
      additive,
      shiftKey,
      deepKey,
      downSelection,
      redirected: effectiveHitId !== hitId,
      // The unredirected topmost hit; `effectiveHitId` only replaces it when
      // the deep-selection override grabbed a covered selection. (A null
      // hitId returned early above, so this only silences the narrowing.)
      topHitId: hitId ?? effectiveHitId,
    };
  };

  const hoverFrameRef = useRef<number | null>(null);
  const hoverPendingRef = useRef<{
    clientX: number;
    clientY: number;
    altKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
  } | null>(null);
  const applyHoverRef = useRef<
    (payload: {
      clientX: number;
      clientY: number;
      altKey: boolean;
      ctrlKey: boolean;
      metaKey: boolean;
    }) => void
  >(() => {});

  useEffect(() => {
    return () => {
      if (hoverFrameRef.current !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(hoverFrameRef.current);
        hoverFrameRef.current = null;
      }
      hoverPendingRef.current = null;
    };
  }, []);

  applyHoverRef.current = (event) => {
    if (gestureRef.current !== null) return;
    // Hover cursors (idle only): handles, then content, else the CSS default.
    {
      if (tool === 'pen') {
        setHoverCursor(null);
        setHoverId(null);
        const point = localPoint(event.clientX, event.clientY);
        const world = screenToWorld(camera, point);
        const session = penRef.current;
        const parentId =
          session !== null ? session.parentId : resolveCreationParent(nodes, store.rootId, world);
        const snapped = snapPenPoint(
          world,
          parentId,
          session?.points ?? [],
          isSnapActive(event),
        );
        const snappedWorld = { x: world.x + snapped.delta.x, y: world.y + snapped.delta.y };
        setPenPreviewPoint(session !== null ? snappedWorld : null);
        setSmartGuides((current) =>
          current.length === 0 && snapped.guides.length === 0 ? current : snapped.guides,
        );
        return;
      }
      if (tool !== 'select' && tool !== 'scale') {
        setHoverCursor(null);
        setHoverId(null);
        setPenPreviewPoint((current) => (current === null ? current : null));
        setSmartGuides((current) => (current.length === 0 ? current : []));
        return;
      }
      const point = localPoint(event.clientX, event.clientY);
      const world = screenToWorld(camera, point);
      if (tool === 'select') {
        const hitFoldId = hitViewportFoldLine(nodes, store.rootId, world, camera);
        setHoveredFoldArtboardId((prev) => (prev === hitFoldId ? prev : hitFoldId));
        if (hitFoldId !== null) {
          setHoverId(null);
          setHoverCursor('ns-resize');
          return;
        }
      } else {
        setHoveredFoldArtboardId((prev) => (prev === null ? prev : null));
      }
      const single = selection.length === 1 ? selection[0] : undefined;
      const singleType = single === undefined ? undefined : nodes[single]?.type;
      // v39: while node-editing, hovering a segment shows the insert preview
      // dot (crosshair); anchors/handles keep the default move cursor.
      if (tool === 'select' && pathEditId !== null && pathEditId === single && singleType === 'path') {
        const segmentHit = hitPathSegment(nodes, single, world, camera.zoom);
        setSegmentHover((current) =>
          segmentHit === null
            ? current === null
              ? current
              : null
            : current !== null &&
                current.contourIndex === segmentHit.contourIndex &&
                current.segmentIndex === segmentHit.segmentIndex &&
                Math.abs(current.t - segmentHit.t) < 1e-6
              ? current
              : segmentHit,
        );
        setHoverCursor(segmentHit === null ? null : 'crosshair');
        setHoverId(null);
        return;
      }
      if (single !== undefined && singleType === 'line') {
        if (!isLocked(single)) {
          if (hitLineEndpoint(nodes, single, world, camera) !== null) {
            setHoverId(null);
            setHoverCursor('crosshair');
            return;
          }
          if (hitRotateHandle(nodes, single, world, camera)) {
            setHoverId(null);
            setHoverCursor(ROTATE_CURSOR);
            return;
          }
        }
      } else if (single !== undefined && singleType !== 'group') {
        const cornerNode = nodes[single];
        const cornerHover =
          tool === 'select' &&
          (cornerNode?.type === 'rect' ||
            cornerNode?.type === 'frame' ||
            cornerNode?.type === 'image')
            ? hitCornerRadiusHandle(nodes, single, world, camera)
            : null;
        if (cornerHover !== null && !isLocked(single)) {
          setHoverId(null);
          setHoverCursor('crosshair');
          return;
        }
        const handle = hitResizeHandle(nodes, single, world, camera);
        if (handle !== null && !isLocked(single)) {
          setHoverId(null);
          setActiveAutoLayoutHandleId((prev) => (prev === null ? prev : null));
          setHoverCursor(resizeCursor(handle, worldRotation(nodes, single)));
          return;
        }
        const singleNode = nodes[single];
        if (tool === 'select' && singleNode !== undefined && isAutoLayoutFrame(singleNode) && !isLocked(single)) {
          const alHandle = hitTestAutoLayoutHandle(nodes, single, world, camera.zoom, store.variables);
          if (alHandle !== null) {
            setHoverId(null);
            setActiveAutoLayoutHandleId(alHandle.id);
            setHoverCursor(alHandle.cursor);
            return;
          }
        }
        setActiveAutoLayoutHandleId((prev) => (prev === null ? prev : null));
        const isSubContainer = isAnchoredAutoLayoutSlot(nodes, single);
        if (
          hitRotateHandle(nodes, single, world, camera) &&
          !isLocked(single) &&
          !isArtboardId(single) &&
          !isSubContainer
        ) {
          setHoverId(null);
          setHoverCursor(ROTATE_CURSOR);
          return;
        }
        if (!isLocked(single) && !isArtboardId(single) && !isSubContainer) {
          const singleObb = nodeWorldObb(nodes, single);
          if (singleObb !== null && hitObbCornerRotateZone(singleObb, world, camera) !== null) {
            setHoverId(null);
            setHoverCursor(ROTATE_CURSOR);
            return;
          }
        }
      }
      if (
        selection.length > 1 ||
        (single !== undefined && nodes[single]?.type === 'group')
      ) {
        const obb = resolveSelectionObb();
        if (obb !== null) {
          const handle = hitObbResizeHandle(obb, world, camera);
          if (handle !== null) {
            setHoverId(null);
            setHoverCursor(resizeCursor(handle, obb.rotation));
            return;
          }
          const roots = resolveObbRotateRoots(selection);
          if (
            roots.length > 0 &&
            (hitObbRotateHandle(obb, world, camera) ||
              hitObbCornerRotateZone(obb, world, camera) !== null)
          ) {
            setHoverId(null);
            setHoverCursor(ROTATE_CURSOR);
            return;
          }
        }
      }
      const hitId = hitTest(nodes, store.rootId, world, {
        tolerance: LINE_PICK_TOLERANCE_PX / camera.zoom,
      });
      setHoverId(hitId);
      setHoverCursor(hitId === null ? null : 'move');
      lastHoverClientRef.current = { x: event.clientX, y: event.clientY };
      // Figma-style Alt/Option distance inspection: when idle with a selection
      // and holding Alt, measure distances to the hovered layer or enclosing
      // direct parent frame / artboard.
      if (event.altKey && selection.length > 0 && pathEditId === null) {
        const srcBounds = snapMovingBounds(nodes, selection);
        const selectedMembers = new Set<NodeId>();
        for (const selId of selection) {
          for (const m of descendantsOf(nodes, selId, true)) selectedMembers.add(m);
        }
        let targetId: NodeId | null =
          hitId !== null && !selectedMembers.has(hitId) ? hitId : null;
        if (targetId === null && selection[0] !== undefined) {
          const selParent = nodes[selection[0]]?.parent ?? null;
          if (selParent !== null && selParent !== store.rootId && nodes[selParent]?.type === 'frame') {
            targetId = selParent;
          } else {
            targetId = artboardOwner(nodes, selection[0], artboards);
          }
        }
        const targetBounds = targetId !== null ? worldBounds(nodes, targetId) : null;
        if (srcBounds !== null && targetId !== null && targetBounds !== null) {
          const isContainer =
            isArtboardId(targetId) ||
            selection.some((selId) => ancestorsOf(nodes, selId).includes(targetId));
          const guides = measureDistanceGuides(srcBounds, targetBounds, targetId, {
            isContainer,
            ...(selection[0] === undefined ? {} : { sourceId: selection[0] }),
          });
          setSmartGuides((current) =>
            current.length === 0 && guides.length === 0 ? current : guides,
          );
          return;
        }
      }
      setSmartGuides((current) => (current.length === 0 ? current : []));
      return;
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const gesture = gestureRef.current;
    if (gesture !== null) movedRef.current = true;

    // v44: a live gesture consumes pointer moves through the coalescing queue
    // — at most one solve+commit per animation frame, always the latest event.
    if (gesture !== null) {
      queueGestureFrame(
        gestureFrameStateRef.current,
        {
          altKey: event.altKey,
          shiftKey: event.shiftKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          clientX: event.clientX,
          clientY: event.clientY,
        },
        (payload) => applyGestureRef.current(payload),
        GESTURE_COALESCING,
      );
      return;
    }

    const hoverPayload = {
      clientX: event.clientX,
      clientY: event.clientY,
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
    };
    if (
      GESTURE_COALESCING &&
      typeof window !== 'undefined' &&
      typeof window.requestAnimationFrame === 'function'
    ) {
      hoverPendingRef.current = hoverPayload;
      if (hoverFrameRef.current === null) {
        hoverFrameRef.current = window.requestAnimationFrame(() => {
          hoverFrameRef.current = null;
          const pending = hoverPendingRef.current;
          hoverPendingRef.current = null;
          if (pending !== null) applyHoverRef.current(pending);
        });
      }
    } else {
      applyHoverRef.current(hoverPayload);
    }
  };

  /**
   * v44: the live-gesture half of pointer moves, extracted so the coalescing
   * queue can invoke it with the latest flattened payload. Reads the CURRENT
   * gesture at call time — the payload may land one frame after its event.
   */
  const applyGestureEvent = (event: GesturePointer): void => {
    const gesture = gestureRef.current;
    if (gesture === null) return;
    // v52.14: a mutating gesture pauses panel notifications for its lifetime
    // (one pause per gesture object; released in endGesture/cancelDrag).
    if (PANEL_PAUSED_GESTURE_KINDS.has(gesture.kind) && !panelPausedGestures.has(gesture)) {
      panelPausedGestures.add(gesture);
      store.beginPanelPause();
    }
    if (gesture.kind === 'pan') {
      const dx = event.clientX - gesture.lastX;
      const dy = event.clientY - gesture.lastY;
      gesture.lastX = event.clientX;
      gesture.lastY = event.clientY;
      // v52.7: keep the painter's build fast path closed for the whole drag —
      // same contract as wheel pan (see the wheel handler above).
      markImageResampleGesture();
      cancelFocusGlide();
      onCameraChange(panByScreen(camera, { x: dx, y: dy }));
      return;
    }
    if (gesture.kind === 'pen-drag') {
      const moved = Math.hypot(
        event.clientX - gesture.downClient.x,
        event.clientY - gesture.downClient.y,
      );
      if (moved < MOVE_THRESHOLD_PX && !gesture.dragged) return;
      gesture.dragged = true;
      const session = penRef.current;
      if (session === null) return;
      const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
      const updated = gesture.closing
        ? updatePenDraftFirstHandles(session, world)
        : updatePenDraftLastHandles(session, world, { symmetric: !event.altKey });
      penRef.current = updated;
      setPenDraft(updated.points);
      setPenPreviewPoint(null);
      return;
    }
    if (gesture.kind === 'motion-path-anchor') {
      const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
      const worldDelta = {
        x: world.x - gesture.startWorld.x,
        y: world.y - gesture.startWorld.y,
      };
      const localDelta = parentSpaceDelta(nodes, gesture.nodeId, worldDelta);
      let nextX = gesture.startLocalX + localDelta.x;
      let nextY = gesture.startLocalY + localDelta.y;
      if (event.shiftKey) {
        if (Math.abs(localDelta.x) >= Math.abs(localDelta.y)) {
          nextY = gesture.startLocalY;
        } else {
          nextX = gesture.startLocalX;
        }
      }
      nextX = Math.round(nextX);
      nextY = Math.round(nextY);
      gesture.lastLocalX = nextX;
      gesture.lastLocalY = nextY;
      onDragMotionPathAnchor?.(gesture.nodeId, gesture.timeMs, nextX, nextY, 'move');
      setHoverCursor('grabbing');
      return;
    }
    if (gesture.kind === 'fold-line') {
      const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
      const rawLocalY = world.y - gesture.artboardTopY;
      const snappedY = event.shiftKey ? Math.round(rawLocalY / 10) * 10 : Math.round(rawLocalY);
      const maxFold = Math.max(80, Math.floor(gesture.artboardHeight - 1));
      const clamped = Math.max(80, Math.min(maxFold, snappedY));
      gesture.currentViewportHeight = clamped;
      setFoldDragPreview({ artboardId: gesture.artboardId, height: clamped });
      setHoverCursor('ns-resize');
      return;
    }
    if (gesture.kind === 'prototype-wire') {
      const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
      const variantOwner = owningVariantSet(nodes, gesture.sourceNodeId);
      const siblingVariants =
        variantOwner !== null ? listVariantStates(nodes, variantOwner.variantSetId) : [];
      const frames = [...listPrototypeFrames(nodes, store.rootId), ...siblingVariants];
      let targetFrameId: NodeId | null = null;
      for (let i = frames.length - 1; i >= 0; i--) {
        const frame = frames[i];
        if (
          frame === undefined ||
          frame.id === gesture.sourceNodeId ||
          (variantOwner !== null && frame.id === variantOwner.variantFrameId)
        ) {
          continue;
        }
        const rect = worldBounds(nodes, frame.id);
        if (
          rect !== null &&
          world.x >= rect.x &&
          world.x <= rect.x + rect.width &&
          world.y >= rect.y &&
          world.y <= rect.y + rect.height
        ) {
          targetFrameId = frame.id;
          break;
        }
      }
      prototypeWireTargetRef.current = targetFrameId;
      setPrototypeWireDraft({
        sourceNodeId: gesture.sourceNodeId,
        cursorWorld: world,
        targetFrameId,
        ...(gesture.rewireInteractionId !== undefined
          ? { rewireInteractionId: gesture.rewireInteractionId }
          : {}),
      });
      return;
    }
    if (gesture.kind === 'marquee') {
      const moved = Math.hypot(
        event.clientX - gesture.downClient.x,
        event.clientY - gesture.downClient.y,
      );
      if (moved < MOVE_THRESHOLD_PX) return;
      const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
      setMarquee({ from: gesture.anchor, to: world });
      const hits = marqueeSelect(nodes, store.rootId, normalizeRect(gesture.anchor, world));
      onSelectionChange(
        gesture.additive
          ? mergeAdditiveMarquee(nodes, store.rootId, gesture.baseSelection, hits)
          : hits,
      );
      return;
    }
    if (gesture.kind === 'create') {
      const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
      const moved = Math.hypot(
        event.clientX - gesture.downClient.x,
        event.clientY - gesture.downClient.y,
      );
      // Under the click threshold there is no box to preview yet.
      if (moved < MOVE_THRESHOLD_PX) {
        setDraft(null);
        setSmartGuides([]);
        return;
      }
      if (gesture.shape === 'line') {
        const solved = solveLineDraft(
          gesture,
          gesture.anchorWorld,
          world,
          event,
          isSnapActive(event),
        );
        setSmartGuides(solved.guides);
        setDraft({ shape: gesture.shape, ...lineWorldDraft(gesture.parentId, solved.frame) });
        return;
      }
      const preview = creationWorldRect(gesture, world, event);
      const snapped = snapDraggedCreationRect(
        gesture,
        world,
        preview,
        event,
        isSnapActive(event),
      );
      setSmartGuides(snapped.guides);
      setDraft({
        shape: gesture.shape,
        rotation: 0,
        ...snapped.rect,
      });
      return;
    }
    if (gesture.kind === 'press') {
      const moved = Math.hypot(
        event.clientX - gesture.downClient.x,
        event.clientY - gesture.downClient.y,
      );
      if (moved < MOVE_THRESHOLD_PX) return;
      // Threshold crossed: this is a move. Roots only — moving a frame and
      // its child independently would shift the child twice. Artboards are
      // anchored: they stay put while everything else in the selection moves.
      const sources = new Map<NodeId, Vec2>();
      for (const id of topLevelIds(nodes, gesture.moveSet)) {
        if (isArtboardId(id)) continue;
        const node = nodes[id];
        if (node === undefined || isLocked(id)) continue;
        sources.set(id, { ...node.position });
      }
      if (sources.size === 0) {
        gestureRef.current = null;
        return;
      }
      store.beginTransaction('Move');
      const started: MoveGesture = {
        kind: 'move',
        startWorld: gesture.downWorld,
        movingBounds: snapMovingBounds(nodes, [...sources.keys()]),
        sources,
        targets: new Map(sources),
        copies: [],
        targetArtboardId: null,
        axisLock: null,
        snapKeys: {},
        guideCandidateIds: null,
        guideArtboardIds: null,
        snapContext: null,
        backdropStaticOccluders: null,
        backdropOrderUnsafe: false,
        autoLayoutDrop: null,
      };
      gestureRef.current = started;
      applyMove(event, started);
      return;
    }
    if (gesture.kind === 'move') {
      applyMove(event, gesture);
      return;
    }
    if (gesture.kind === 'corner-radius') {
      applyCornerRadius(event, gesture);
      return;
    }
    if (gesture.kind === 'autolayout-handle') {
      if (!gesture.active) return;
      const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
      const deltaLocal = worldDeltaToFrameLocal(
        store.nodes,
        gesture.frameId,
        gesture.startWorld,
        world,
      );
      const solved = solveAutoLayoutHandleDrag(
        gesture.handle,
        deltaLocal,
        gesture.startItemSpacing,
        gesture.startCounterSpacing,
        gesture.startPadding,
        { altKey: event.altKey, shiftKey: event.shiftKey },
      );
      const label =
        gesture.handle.kind === 'gap'
          ? 'Change gap'
          : gesture.handle.kind === 'row-gap'
            ? 'Change row gap'
            : 'Change padding';
      store.update(gesture.frameId, solved.patch, label);
      setTransformHud({
        kind: 'dimension',
        text: solved.hudLabel,
        point: world,
      });
      return;
    }
    if (gesture.kind === 'resize-single') {
      applySingleResize(event, gesture);
      return;
    }
    if (gesture.kind === 'resize-multi') {
      applyMultiResize(event, gesture);
      return;
    }
    if (gesture.kind === 'line-endpoint') {
      applyLineEndpoint(event, gesture);
      return;
    }
    if (gesture.kind === 'path-node') {
      applyPathNode(event, gesture);
      return;
    }
    // v52.3: 'path-segment' has NO drag phase — the segment body stays inert
    // (the insert resolves on the bare release; see onPointerUp).
    if (gesture.kind === 'rotate') {
      applyRotate(event, gesture);
      return;
    }
    if (gesture.kind === 'rotate-multi') {
      applyMultiRotate(event, gesture);
    }
  };

  // v44: publish the freshest application closure — a queued frame must run
  // the CURRENT render's solver/snapshot, never a stale one (delegate-ref).
  applyGestureRef.current = applyGestureEvent;

  const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    // v44: the last coalesced move lands BEFORE the release logic so the
    // final position is committed inside the gesture's transaction.
    // v53.2 (review B2): the replayed payload carries the modifier state
    // captured at MOVE time — releasing Alt (or any modifier) without a
    // further pointer move would replay a stale `altKey: true` and commit
    // an unwanted duplicate. Refresh the modifiers from THIS event.
    flushGestureFrame(gestureFrameStateRef.current, (payload) =>
      applyGestureRef.current({
        ...payload,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
      }),
    );
    const gesture = gestureRef.current;
    if (gesture !== null && gesture.kind === 'move' && gesture.autoLayoutDrop !== null) {
      const ignoreAutoLayout = ignoreAutoLayoutModifier(event);
      if (ignoreAutoLayout && gesture.autoLayoutDrop.positioning !== 'absolute') {
        gesture.autoLayoutDrop = { ...gesture.autoLayoutDrop, positioning: 'absolute' };
        setAutoLayoutDropIndicator(gesture.autoLayoutDrop);
      } else if (!ignoreAutoLayout && gesture.autoLayoutDrop.positioning === 'absolute') {
        // Match the release modifier, not the last move event: releasing
        // Ctrl/Cmd+Shift before the mouse must return to an ordinary in-flow
        // drop just as releasing Alt removes live duplicate copies.
        const { positioning: _positioning, ...inFlowDrop } = gesture.autoLayoutDrop;
        gesture.autoLayoutDrop = inFlowDrop;
        setAutoLayoutDropIndicator(inFlowDrop);
      }
    }
    // v53.2 (review B2, continued): the coalesced payload may already have
    // been consumed by an rAF between the last move and this release, so the
    // flush above can be a no-op. Re-check Alt HERE, before the transaction
    // closes: releasing Alt and then the mouse without further movement must
    // drop the live duplicates (Figma behavior), not commit them.
    if (
      gesture !== null &&
      gesture.kind === 'move' &&
      gesture.copies.length > 0 &&
      !event.altKey
    ) {
      applyMove(
        {
          altKey: false,
          shiftKey: event.shiftKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          clientX: event.clientX,
          clientY: event.clientY,
        },
        gesture,
      );
    }
    if (gesture !== null && gesture.kind === 'pen-drag') {
      const closing = gesture.closing;
      gestureRef.current = null;
      if (closing) {
        finishPen(true);
      }
      return;
    }
    if (gesture !== null && gesture.kind === 'motion-path-anchor') {
      const { nodeId, timeMs, lastLocalX, lastLocalY } = gesture;
      gestureRef.current = null;
      setHoverCursor('default');
      onDragMotionPathAnchor?.(nodeId, timeMs, lastLocalX, lastLocalY, 'end');
      return;
    }
    if (gesture !== null && gesture.kind === 'fold-line') {
      const finalH = gesture.currentViewportHeight;
      const changed = Math.abs(finalH - gesture.startViewportHeight) >= 1;
      gestureRef.current = null;
      setFoldDragPreview(null);
      if (changed) {
        store.update(gesture.artboardId, { viewportHeight: finalH }, 'Adjust Viewport Fold Height');
      }
      return;
    }
    if (gesture !== null && gesture.kind === 'prototype-wire') {
      const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
      const variantOwner = owningVariantSet(nodes, gesture.sourceNodeId);
      const siblingVariants =
        variantOwner !== null ? listVariantStates(nodes, variantOwner.variantSetId) : [];
      const frames = [...listPrototypeFrames(nodes, store.rootId), ...siblingVariants];
      let targetFrameId: NodeId | null = null;
      for (let i = frames.length - 1; i >= 0; i--) {
        const frame = frames[i];
        if (
          frame === undefined ||
          frame.id === gesture.sourceNodeId ||
          (variantOwner !== null && frame.id === variantOwner.variantFrameId)
        ) {
          continue;
        }
        const rect = worldBounds(nodes, frame.id);
        if (
          rect !== null &&
          world.x >= rect.x &&
          world.x <= rect.x + rect.width &&
          world.y >= rect.y &&
          world.y <= rect.y + rect.height
        ) {
          targetFrameId = frame.id;
          break;
        }
      }
      const resolvedTarget = targetFrameId ?? prototypeWireTargetRef.current;
      gestureRef.current = null;
      prototypeWireTargetRef.current = null;
      setPrototypeWireDraft(null);
      const isSiblingVariantTarget =
        variantOwner !== null &&
        resolvedTarget !== null &&
        nodes[resolvedTarget]?.parent === variantOwner.variantSetId;
      if (gesture.rewireInteractionId !== undefined) {
        if (resolvedTarget !== null) {
          store.updateInteraction(gesture.sourceNodeId, gesture.rewireInteractionId, {
            targetId: resolvedTarget,
          });
          onSelectInteraction?.(gesture.rewireInteractionId);
        } else {
          // Dropping an existing wire onto empty canvas detaches/removes the interaction (Figma behavior).
          store.removeInteraction(gesture.sourceNodeId, gesture.rewireInteractionId);
          onSelectInteraction?.(null);
        }
      } else if (resolvedTarget !== null) {
        const created = store.addInteraction(gesture.sourceNodeId, {
          trigger: 'click',
          action: isSiblingVariantTarget ? 'change-to' : 'navigate',
          targetId: resolvedTarget,
          ...(isSiblingVariantTarget
            ? {
                transition: {
                  type: 'smart-animate',
                  durationMs: 280,
                  easing: 'spring',
                },
              }
            : {}),
        });
        onSelectInteraction?.(created.id);
      }
      return;
    }
    if (gesture !== null && gesture.kind === 'create') {
      finishCreate(gesture, event);
      return;
    }
    if (gesture !== null && gesture.kind === 'marquee') {
      // A drag picked a marquee selection; a bare click on an Artboard
      // background selects the board itself (additive toggles), while a bare
      // click on empty canvas space clears selection.
      const moved = Math.hypot(
        event.clientX - gesture.downClient.x,
        event.clientY - gesture.downClient.y,
      );
      gestureRef.current = null;
      setMarquee(null);
      if (moved < MOVE_THRESHOLD_PX) {
        if (gesture.clickSelectId !== null) {
          const id = gesture.clickSelectId;
          if (gesture.additive) {
            onSelectionChange(normalizeAdditiveSelection(nodes, selection, id));
          } else {
            onSelectionChange([id]);
          }
        } else if (!gesture.additive) {
          onSelectionChange([]);
        }
      }
      return;
    }
    if (gesture !== null && gesture.kind === 'press') {
      // v61.0: Principled click selection — delegates to pure resolver for
      // clean peer-level group selection, Shift+Click group-aware toggle, and
      // Ctrl/Cmd+Click direct deep selection without accidental bounce-back.
      const clickBeatsOverride = gesture.redirected && !movedRef.current;
      const nextSelection = resolveCanvasClickSelection(
        nodes,
        gesture.downSelection,
        gesture.hitId,
        {
          shiftKey: gesture.shiftKey,
          deepKey: gesture.deepKey,
          activeMotionNodeId,
          redirected: clickBeatsOverride,
          topHitId: gesture.topHitId,
        },
      );
      const drilledIntoGroup =
        gesture.downSelection.length === 1 &&
        nextSelection.length === 1 &&
        nextSelection[0] !== undefined &&
        nextSelection[0] !== gesture.downSelection[0] &&
        ancestorsOf(nodes, nextSelection[0]).includes(gesture.downSelection[0]!);
      lastClickDrilledRef.current = drilledIntoGroup
        ? { time: Date.now(), targetId: nextSelection[0]! }
        : null;
      onSelectionChange(nextSelection);
      gestureRef.current = null;
      // Double-click a text node opens the inline editor — aimed at the node
      // the user actually targeted, not the covered one the override kept.
      if (event.detail === 2) {
        const editTargetId = clickBeatsOverride ? gesture.topHitId : gesture.hitId;
        const node = store.getNode(editTargetId);
        if (node !== undefined && node.type === 'text') {
          onEditingChange(editTargetId);
        }
      }
      return;
    }
    // A press that never moved must never mutate (the down-handlers above
    // deliberately don't apply): a double-press on text still opens the
    // editor, since short nodes' handle radii overlap the body.
    if (
      gesture !== null &&
      !movedRef.current &&
      event.detail === 2 &&
      (gesture.kind === 'resize-single' || gesture.kind === 'rotate')
    ) {
      const node = store.getNode(gesture.id);
      if (node !== undefined && node.type === 'text') {
        onEditingChange(gesture.id);
      } else if (
        gesture.kind === 'resize-single' &&
        gesture.active &&
        node !== undefined &&
        isAutoLayoutFrame(node)
      ) {
        // Phase 1.3: Figma double-click on an Auto Layout frame edge toggles Hug on that axis.
        const h = gesture.handle;
        const patch: NodePatch = {};
        if (h === 'e' || h === 'w') {
          (patch as { layoutSizingHorizontal?: 'hug' | 'fixed' }).layoutSizingHorizontal =
            node.layoutSizingHorizontal === 'hug' ? 'fixed' : 'hug';
        } else if (h === 'n' || h === 's') {
          (patch as { layoutSizingVertical?: 'hug' | 'fixed' }).layoutSizingVertical =
            node.layoutSizingVertical === 'hug' ? 'fixed' : 'hug';
        } else {
          (patch as { layoutSizingHorizontal?: 'hug' | 'fixed' }).layoutSizingHorizontal = 'hug';
          (patch as { layoutSizingVertical?: 'hug' | 'fixed' }).layoutSizingVertical = 'hug';
        }
        store.update(gesture.id, patch, 'Fit to contents');
      }
    }
    // v39 — bare click on an anchor selects it (Shift toggles into the set);
    // the empty transaction commits as a no-op, matching today's behaviour.
    if (
      gesture !== null &&
      gesture.kind === 'path-node' &&
      gesture.active &&
      !movedRef.current &&
      gesture.handleKind === 'point'
    ) {
      const key = `${gesture.contourIndex}:${gesture.index}`;
      setSelectedAnchors((current) =>
        event.shiftKey
          ? current.includes(key)
            ? current.filter((item) => item !== key)
            : [...current, key]
          : [key],
      );
    }
    // v52.3 — segment press resolves on release as a PLACE, not a drag: a
    // click (screen travel below MOVE_THRESHOLD_PX, hand tremor included)
    // inserts and selects the anchor; anything longer is an inert drag —
    // the geometry never moves while the button is down.
    if (gesture !== null && gesture.kind === 'path-segment') {
      const travel = Math.hypot(
        event.clientX - gesture.downClient.x,
        event.clientY - gesture.downClient.y,
      );
      if (gesture.active && travel < MOVE_THRESHOLD_PX) tryInsertAnchor(gesture);
      setSegmentHover(null);
    }
    endGesture();
  };

  const onPointerCancel = () => {
    cancelDrag();
  };

  const onPointerLeave = () => {
    lastHoverClientRef.current = null;
    if (gestureRef.current === null) {
      setHoverCursor(null);
      setHoverId(null);
      setPenPreviewPoint(null);
      setSmartGuides((current) => (current.length === 0 ? current : []));
    }
  };

  // Wave 2 — Figma-style instant Alt/Option distance inspection: pressing Alt
  // while already hovering shows distance guides immediately (no mouse wiggle),
  // and releasing Alt or losing window focus clears them right away.
  useEffect(() => {
    const onAltKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Alt' || event.repeat) return;
      if (gestureRef.current !== null || editingId !== null || pathEditId !== null) return;
      if (selection.length === 0) return;
      const pt = lastHoverClientRef.current;
      if (pt === null) return;
      applyHoverRef.current({
        clientX: pt.x,
        clientY: pt.y,
        altKey: true,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
      });
    };
    const clearAltGuides = (): void => {
      if (gestureRef.current !== null) return;
      setSmartGuides((current) => (current.length === 0 ? current : []));
    };
    const onAltKeyUp = (event: KeyboardEvent): void => {
      if (event.key === 'Alt') clearAltGuides();
    };
    window.addEventListener('keydown', onAltKeyDown);
    window.addEventListener('keyup', onAltKeyUp);
    window.addEventListener('blur', clearAltGuides);
    return () => {
      window.removeEventListener('keydown', onAltKeyDown);
      window.removeEventListener('keyup', onAltKeyUp);
      window.removeEventListener('blur', clearAltGuides);
    };
  }, [editingId, pathEditId, selection.length]);

  /**
   * v52.1 — Node Edit is an explicit command now (Enter, or the right-click
   * ▸ Node Edit item); the double-click was freed for deep-select. A sole
   * path enters node edit directly; a rect/ellipse converts to a vector
   * path in place first (the exact step the old double-click performed —
   * same v37 guards, same one-step undo).
   *
   * The closure is refreshed EVERY render into `beginNodeEditRef` (it reads
   * the live `nodes` map through isLocked — a memoized callback would
   * capture the mount-time map and misjudge freshly stamped shapes as
   * locked). Callers always go through the ref.
   */
  const beginNodeEditRef = useRef<(id: NodeId) => void>(() => {});
  const beginNodeEdit = (id: NodeId) => {
    const node = store.getNode(id);
    if (node === undefined || isLocked(id)) return;
    if (node.type === 'path') {
      transientConvertedNodeRef.current = null;
      pathEditedSinceEnterRef.current = false;
      onSelectionChange([id]);
      setPathEditId(id);
      setSelectedAnchors([]);
      return;
    }
    if (node.type === 'rect' || node.type === 'ellipse') {
      // v37 guards: instances and component roots stay parametric.
      if (
        node.instanceId !== undefined ||
        node.instanceOf !== undefined ||
        node.instanceSourceId !== undefined ||
        store.getComponentForRoot(id) !== undefined
      ) {
        return;
      }
      const contours =
        node.type === 'rect' ? [roundedRectContour(node)] : [bezierEllipseContour(node)];
      const hasRadius =
        node.type === 'rect' &&
        (node.cornerRadius > 0 || (node.cornerRadii?.some((radius) => radius > 0) ?? false));
      const shapeKind: ShapeKind =
        node.type === 'ellipse' ? 'ellipse' : hasRadius ? 'rounded-rectangle' : 'rectangle';
      onSelectionChange([id]);
      const pathNode = store.convertToPath(id, contours, { shapeKind });
      transientConvertedNodeRef.current = pathNode.id;
      pathEditedSinceEnterRef.current = false;
      setPathEditId(pathNode.id);
      setSelectedAnchors([]);
    }
  };
  beginNodeEditRef.current = beginNodeEdit;

  // v52.1 — Enter enters node edit for a sole selected shape (Figma-style;
  // groups keep the shell-level Enter that drills into them, so this
  // listener only claims the key when the selection is node-editable).
  // Never fires while text is being edited or a panel field owns focus.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Enter') return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (tool === 'pen' && penRef.current !== null) {
        event.preventDefault();
        event.stopPropagation();
        penHistoryRef.current?.resolve();
        return;
      }
      if (tool !== 'select' || editingId !== null) return;
      if (selection.length !== 1) return;
      const id = selection[0];
      if (id === undefined || pathEditId === id) return;
      const node = store.getNode(id);
      if (node === undefined || node.locked === true) return;
      if (node.type !== 'path' && node.type !== 'rect' && node.type !== 'ellipse') return;
      event.preventDefault();
      event.stopPropagation();
      beginNodeEditRef.current(id);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [tool, editingId, selection, pathEditId, store, penHistoryRef]);

  const onDoubleClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (tool === 'pen') {
      finishPen(false);
      return;
    }
    if (tool !== 'select' && tool !== 'scale') return;
    const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
    const hitOptions = { tolerance: LINE_PICK_TOLERANCE_PX / camera.zoom };
    const hitId = hitTest(nodes, store.rootId, world, hitOptions);
    if (hitId === null) return;
    const node = store.getNode(hitId);
    if (node === undefined) return;
    // v52.1: node editing no longer lives on the double-click gesture —
    // Enter and the right-click ▸ Node Edit command own it now, so the
    // double-click is FREE to drill into groups and deep-select beneath.
    if (node.type === 'path' && pathEditId === hitId) {
      // v39: a double-click ON an anchor toggles corner ↔ smooth. (The two
      // press/release cycles before it selected the anchor.) If the first
      // click of THIS double-click just inserted that anchor on a segment,
      // the toggle is skipped: double-clicking a segment means "insert one
      // point", not "insert and then smooth it". This is the ONLY
      // double-click behaviour that survives in node-edit mode — deep
      // select is a select-tool gesture; exiting node edit is Escape.
      const last = lastAnchorInsertRef.current;
      const insertRadius = 12 / Math.max(camera.zoom, Number.MIN_VALUE);
      const justInserted =
        last !== null &&
        Date.now() - last.time < 400 &&
        Math.hypot(last.world.x - world.x, last.world.y - world.y) < insertRadius;
      if (!justInserted) {
        const handle = hitPathHandle(nodes, hitId, world, camera.zoom);
        if (handle !== null && handle.kind === 'point') {
          if (!isLocked(hitId)) {
            const contour = node.contours[handle.contourIndex];
            if (contour !== undefined) {
              const next = toggleAnchorSmooth(contour.points, contour.closed, handle.index);
              if (next !== null) {
                store.beginTransaction('Toggle anchor');
                commitContour(hitId, node, next, 'Toggle anchor', handle.contourIndex);
                store.commitTransaction();
                setSelectedAnchors([`${handle.contourIndex}:${handle.index}`]);
              }
            }
          }
          return;
        }
      }
      return;
    }
    // Text keeps the universal gesture: double-click edits the text in place.
    if (node.type === 'text') {
      onSelectionChange([hitId]);
      onEditingChange(hitId);
      return;
    }
    // v61.0: If the second click of this physical double-click JUST drilled
    // into a group child, stay on that child instead of overshooting onto the
    // background layer beneath it.
    const recentDrill = lastClickDrilledRef.current;
    if (
      recentDrill !== null &&
      Date.now() - recentDrill.time < 400 &&
      (recentDrill.targetId === hitId || ancestorsOf(nodes, hitId).includes(recentDrill.targetId))
    ) {
      lastClickDrilledRef.current = null;
      return;
    }
    // v61.0: Double-click drills step-by-step into nested Groups first
    // (`G1 -> G2 -> child`), and once directly on the target leaf (or ungrouped)
    // reaches the next non-ancestor layer painted beneath it.
    const hits = hitTestAll(nodes, store.rootId, world, hitOptions);
    const target = resolveCanvasDoubleClickTarget(nodes, selection, hitId, hits);
    onSelectionChange([target]);
  };

  /**
   * Right-click: Figma-style pre-selection (the hit's outermost group when it
   * is not part of the current selection) followed by the command menu.
   * Disabled mid-gesture — a drag in flight owns the pointer.
   */
  const onContextMenu = (event: React.MouseEvent<HTMLCanvasElement>) => {
    event.preventDefault();
    if (onContextCommand === undefined || gestureRef.current !== null) return;
    const world = screenToWorld(camera, localPoint(event.clientX, event.clientY));
    const hitId = hitTest(nodes, store.rootId, world, {
      tolerance: LINE_PICK_TOLERANCE_PX / camera.zoom,
    });
    if (hitId !== null) {
      const inSelection =
        selection.includes(hitId) ||
        ancestorsOf(nodes, hitId).some((ancestor) => selection.includes(ancestor));
      if (!inSelection) {
        onSelectionChange([topLevelGroupAncestor(nodes, hitId) ?? hitId]);
      }
    }
    contextMenuWorldRef.current = world;
    // Empty pasteboard with nothing selected opens the workspace menu (Paste +
    // backgrounds). A miss with an active selection — locked nodes are not
    // hit-tested — keeps the selection menu so Unlock/Show stay reachable.
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      kind: hitId === null && selection.length === 0 ? 'workspace' : 'selection',
    });
  };

  /** Menu entries mirror the shell commands, enabled by the live selection. */
  const contextMenuItems = (): ContextMenuEntry[] => {
    const hasSelection = selection.length > 0;
    const allUnlocked = hasSelection && selection.every((id) => nodes[id]?.locked !== true);
    const allVisible = hasSelection && selection.every((id) => nodes[id]?.visible !== false);
    if (ecoMotionContext !== undefined) {
      return buildEcoMotionContextMenuEntries({
        hasSelection,
        hasActiveClip: ecoMotionContext.hasActiveClip,
        hasLayerAnimation: ecoMotionContext.hasLayerAnimation,
        allUnlocked,
        allVisible,
        canSaveMotionAsset: ecoMotionContext.canSaveMotionAsset,
        isSavedMotionAsset: ecoMotionContext.isSavedMotionAsset,
      });
    }
    const sole = selection.length === 1 ? selection[0] : undefined;
    // v50: image nodes with registered bytes — anywhere inside the selected
    // subtrees — can be filed into the Assets library from the canvas.
    const addableToAssets = selectionHasAssetImages(nodes, selection);
    // v52.1: Node Edit is a right-click command (Enter is its shortcut). A
    // sole unlocked path/rect/ellipse qualifies; rect/ellipse must also pass
    // the v37 conversion guards (instances/components stay parametric).
    const nodeEditable = (() => {
      if (sole === undefined || sole === pathEditId) return false;
      const node = nodes[sole];
      if (node === undefined || node.locked === true) return false;
      if (node.type === 'path') return true;
      if (node.type === 'rect' || node.type === 'ellipse') {
        return (
          node.instanceId === undefined &&
          node.instanceOf === undefined &&
          node.instanceSourceId === undefined &&
          store.getComponentForRoot(sole) === undefined
        );
      }
      return false;
    })();
    const soleNode = sole !== undefined ? nodes[sole] : undefined;
    const imageEditable =
      soleNode !== undefined &&
      soleNode.type === 'image' &&
      soleNode.locked !== true &&
      (soleNode.assetId !== undefined || (typeof soleNode.src === 'string' && soleNode.src.length > 0));
    return buildContextMenuEntries({
      hasSelection,
      canPaste,
      allUnlocked,
      allVisible,
      groupable: topLevelIds(nodes, selection).length >= 2,
      ungroupable: selection.some((id) => nodes[id]?.type === 'group'),
      componentable:
        sole !== undefined &&
        nodes[sole] !== undefined &&
        store.getComponentForRoot(sole) === undefined,
      allowAddToAssets: addableToAssets,
      nodeEditAvailable: nodeEditable,
      editImageAvailable: imageEditable,
      editImageLabel: imageEditorCopy.menuEditImage,
    });
  };

  const zoomStep = (factor: number): void => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (rect === undefined) return;
    onCameraChange(
      zoomAt(camera, { x: rect.width / 2, y: rect.height / 2 }, factor, MIN_ZOOM, MAX_ZOOM),
    );
  };

  const zoomFit = (): void => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (rect === undefined || rect.width === 0 || rect.height === 0) return;
    const fitIds =
      artboards.length > 0
        ? [...artboards]
        : [...(store.getNode(store.rootId)?.children ?? [])];
    const bounds = worldBoundsOfMany(nodes, fitIds);
    if (bounds === null) return;
    onCameraChange(
      fitToRect(
        bounds,
        { width: rect.width, height: rect.height },
        FIT_PADDING,
        MIN_ZOOM,
        MAX_ZOOM,
      ),
    );
  };

  /** v38: absolute zoom anchored at the viewport centre (View menu, 100%). */
  const zoomAbsolute = (nextZoom: number): void => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (rect === undefined || rect.width <= 0 || rect.height <= 0) return;
    onCameraChange(
      zoomTo(camera, nextZoom, { x: rect.width / 2, y: rect.height / 2 }),
    );
  };

  /**
   * v39: Figma's Shift+2 — frame whatever is selected with the same fit
   * padding as `zoomFit`. Node edit counts: the edited path is the target
   * even though it was filtered out of the visual selection. Empty selection
   * is a deliberate no-op (the menu/palette entry greys out instead).
   */
  const zoomToSelection = (): void => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (rect === undefined || rect.width === 0 || rect.height === 0) return;
    const targets =
      selection.length > 0 ? selection : pathEditId !== null ? [pathEditId] : [];
    const bounds = worldBoundsOfMany(nodes, targets);
    if (bounds === null) return;
    onCameraChange(
      fitToRect(
        bounds,
        { width: rect.width, height: rect.height },
        FIT_PADDING,
        MIN_ZOOM,
        MAX_ZOOM,
      ),
    );
  };

  const focusRect = (bounds: Rect, options?: { readonly animate?: boolean }): void => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (rect === undefined || rect.width === 0 || rect.height === 0) return;
    cancelFocusGlide();
    const viewport = { width: rect.width, height: rect.height };
    const target = fitToRect(bounds, viewport, FIT_PADDING, MIN_ZOOM, 1);
    const start = wheelCameraRef.current;
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const alreadyClose =
      Math.abs(start.x - target.x) <= 0.5 &&
      Math.abs(start.y - target.y) <= 0.5 &&
      Math.abs(start.zoom - target.zoom) <= 0.002;
    if (
      options?.animate !== true ||
      reducedMotion ||
      alreadyClose ||
      typeof window === 'undefined' ||
      typeof window.requestAnimationFrame !== 'function' ||
      typeof performance === 'undefined'
    ) {
      wheelCameraChangeRef.current(target);
      return;
    }

    const durationMs = 260;
    const maxFrames = 60;
    const startedAt = performance.now();
    let frames = 0;
    const step = (): void => {
      frames += 1;
      const elapsed = Math.max(0, performance.now() - startedAt);
      const raw = Math.min(1, elapsed / durationMs);
      // Cubic ease-out: quick gentle takeoff, velvety deceleration into target.
      const eased = 1 - Math.pow(1 - raw, 3);
      if (raw >= 1 || frames >= maxFrames) {
        focusGlideRafRef.current = null;
        wheelCameraChangeRef.current(target);
        scheduleImageSettle();
        return;
      }
      markImageResampleGesture();
      wheelCameraChangeRef.current(interpolateCamera(start, target, viewport, eased));
      focusGlideRafRef.current = window.requestAnimationFrame(step);
    };
    focusGlideRafRef.current = window.requestAnimationFrame(step);
  };

  fitArtboardsRef.current = () => {
    cancelFocusGlide();
    zoomFit();
  };
  zoomAbsoluteRef.current = (zoom: number) => {
    cancelFocusGlide();
    zoomAbsolute(zoom);
  };
  zoomToSelectionRef.current = () => {
    cancelFocusGlide();
    zoomToSelection();
  };
  focusRectRef.current = focusRect;

  /** Background section shared by both canvas menus (radio-checked). */
  const workspaceMenuEntries = (): ContextMenuEntry[] => [
    'separator',
    ...WORKSPACE_BACKGROUND_ORDER.map((id) => ({
      id,
      label: WORKSPACE_BACKGROUNDS[id].label,
      disabled: false,
      checked: id === workspaceBackground,
    })),
  ];

  /** One dispatcher for both menus: backgrounds locally, commands to the shell. */
  const onCanvasMenuCommand = (id: string): void => {
    if (isWorkspaceBackgroundId(id)) {
      setWorkspaceBackground(id);
      storeWorkspaceBackground(id);
      return;
    }
    // v52.1: Node Edit is handled ON the stage — pathEditId is stage state,
    // so the command never travels up to the shell.
    if (id === 'node-edit') {
      const sole = selection.length === 1 ? selection[0] : undefined;
      if (sole !== undefined) beginNodeEditRef.current(sole);
      return;
    }
    /* Settings → Canvas reaches the same state through the event below; the
       right-click path keeps its direct setState (no event round-trip). */
    if (onContextCommand === undefined) return;
    onContextCommand(
      id as CanvasContextCommand,
      id === 'paste' ? (contextMenuWorldRef.current ?? undefined) : undefined,
    );
  };

  const cursor = panning ? 'grabbing' : hoverCursor;

  return (
    <div
      ref={wrapRef}
      className={showStageGrid ? 'stage has-em-grid' : 'stage'}
      onDragEnter={onStageDragEnter}
      onDragOver={onStageDragOver}
      onDragLeave={onStageDragLeave}
      onDrop={onStageDrop}
    >
      <input
        ref={imageInputRef}
        className="image-file-input"
        type="file"
        multiple
        accept="image/*,.svg"
        aria-label="Choose image file"
        onChange={onImageInputChange}
      />
      <canvas
        ref={canvasRef}
        className={`stage-canvas tool-${tool}${panning ? ' is-panning' : ''}`}
        style={cursor === null ? undefined : { cursor }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onPointerLeave={onPointerLeave}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
      />
      {editingId !== null && (
        <TextEditor
          store={store}
          nodeId={editingId}
          camera={camera}
          onCommit={() => finishEdit(true)}
          onCancel={() => finishEdit(false)}
          onUndo={onUndo}
          onRedo={onRedo}
          onCameraChange={onCameraChange}
        />
      )}
      {importProgress !== null && (
        <div className="import-progress" role="status" aria-live="polite">
          <div className="import-progress-head">
            <span className="import-progress-spinner" aria-hidden="true" />
            <span className="import-progress-label">Importing images…</span>
            <span className="import-progress-count">{`${importProgress.done} / ${importProgress.total}`}</span>
          </div>
          <div className="import-progress-track" aria-hidden="true">
            <div
              className="import-progress-fill"
              style={{
                width: `${Math.round((100 * importProgress.done) / Math.max(1, importProgress.total))}%`,
              }}
            />
          </div>
        </div>
      )}
      {importNotice !== null && (
        <div className="import-notice" role="status" aria-live="polite">
          {importNotice}
        </div>
      )}
      {fileDragOver && (
        <div className="drop-hint" aria-hidden="true">
          <span className="drop-hint-label">Drop to import</span>
        </div>
      )}
      {insertPresetDragOver !== null && (
        <div className="drop-hint drop-hint-preset" aria-hidden="true">
          <span className="drop-hint-label">
            Drop to add
            {insertPresetDragOver === 'unknown'
              ? ' Auto Layout preset'
              : ` ${insertPresetById(insertPresetDragOver)?.label ?? 'Auto Layout preset'}`}
          </span>
        </div>
      )}
      <div className="stage-controls">
        <Toolbar
          tool={tool}
          onToolChange={onToolChange}
          shapeKind={shapeKind}
          onShapeKindChange={onShapeKindChange}
          orientation={toolbarOrientation}
          {...(onInsertFramePreset === undefined ? {} : { onInsertFramePreset })}
        />
        <div className="stage-zoom-cluster">
          {onToggleStageGrid !== undefined ? (
            <button
              type="button"
              className={showStageGrid ? 'stage-grid-btn is-grid-on' : 'stage-grid-btn'}
              aria-label="Toggle stage grid"
              aria-pressed={showStageGrid}
              title={showStageGrid ? 'Stage Grid: ON' : 'Stage Grid: OFF'}
              onClick={onToggleStageGrid}
            >
              <StageGridIcon size={14} />
            </button>
          ) : null}
          <ZoomBar
            zoom={camera.zoom}
            onZoomOut={() => zoomStep(1 / 1.25)}
            onZoomIn={() => zoomStep(1.25)}
            onZoomReset={() => zoomAbsolute(1)}
            onZoomFit={zoomFit}
          />
        </div>
      </div>
      {contextMenu !== null && contextMenu.kind === 'workspace' ? (
        <CanvasContextMenu
          position={contextMenu}
          items={[
            // Figma parity: the empty pasteboard menu still offers Paste so a
            // right-click paste keeps working; then the workspace backgrounds.
            { id: 'paste', label: 'Paste', disabled: !canPaste },
            ...workspaceMenuEntries(),
          ]}
          onCommand={onCanvasMenuCommand}
          onClose={() => setContextMenu(null)}
        />
      ) : null}
      {contextMenu !== null && contextMenu.kind === 'selection' && onContextCommand !== undefined && (
        <CanvasContextMenu
          position={contextMenu}
          // EcoMotion shows its dedicated motion-focused menu cleanly without
          // Design workspace clutter; Design keeps the background entries.
          items={
            ecoMotionContext !== undefined
              ? contextMenuItems()
              : [...contextMenuItems(), ...workspaceMenuEntries()]
          }
          onCommand={onCanvasMenuCommand}
          onClose={() => setContextMenu(null)}
        />
      )}
      <div
        className={`stage-hint${
          pathEditId !== null
            ? ' is-node-edit'
            : tool === 'select'
              ? ' is-idle'
              : ''
        }`}
        data-testid="stage-hint"
      >
        {pathEditId !== null
          ? 'Node edit · Click an edge to add a point · Drag points or handles · Alt-drag an anchor to curve · Escape exits'
          : tool === 'scale'
            ? SCALE_HINT_TEXT
            : tool === 'text'
              ? CREATE_TEXT_HINT_TEXT
              : tool === 'line'
                ? LINE_HINT_TEXT
                : tool === 'pen'
                  ? PEN_HINT_TEXT
                  : tool === 'shape'
                    ? SHAPES_HINT_TEXT
                    : isCreateTool(tool)
                      ? tool === 'frame'
                        ? FRAME_HINT_TEXT
                        : CREATE_HINT_TEXT
                      : HINT_TEXT}
      </div>
    </div>
  );
});

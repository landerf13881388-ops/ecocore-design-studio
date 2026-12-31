import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { OpenTrace, OpenTraceStage } from './open-trace';
import { createOpenTrace } from './open-trace';
import { computeHistoryRestoredSelection } from './historySelection';
import { renderCodeAssetToPng } from './code-asset-renderer';
import type {
  AlignmentOperation,
  SpacingAxis,
  BooleanCommandContext,
  BooleanCommandId,
  Camera,
  ChannelDiffEntry,
  DocumentStore,
  FlipAxis,
  MotionPathOverlaySample,
  MotionPlaybackMode,
  MotionPresetId,
  MotionPropertyChannel,
  MotionTrackKind,
  MotionTrigger,
  NewDocumentSpec,
  NodeId,
  NodeMap,
  NodePatch,
  OnionSkinGhostBox,
  PathNode,
  ReorderDirection,
  ResizeHandle,
  SceneNode,
  ShapeKind,
  StructuralConflictPolicy,
  SaveTrace,
  StudioContainerLayout,
  Vec2,
} from '../engine';
import {
  ancestorsOf,
  applyPresetBlockToStore,
  applyToPoint,
  artboardOwner,
  BOOLEAN_COMMAND_IDS,
  canExecuteBoolean,
  canPlanAlignment,
  clipDurationMs,
  clipUsesChannelTracks,
  collectFrameMotionNodes,
  getClipPresetBlocks,
  sampleLayerMotionPaths,
  CommandRegistry,
  registerBooleanCommands,
  cloneSubtree,
  createDocumentWithArtboard,
  createFrame,
  creationName,
  computeAutoLayoutInsertionIndex,
  createSaveTrace,
  buildRestingPatchForChannels,
  computeAutoKeyChannelPlan,
  planAlignment,
  createCamera,
  descendantsOf,
  DUPLICATE_OFFSET,
  DocumentFormatError,
  UnsupportedDocumentVersionError,
  duplicateRoots,
  duplicateNodesInPlace,
  effectiveGridColumns,
  effectiveLayoutPositioning,
  escapeSelectionStep,
  evaluateMotionAtTime,
  evaluateMotionClipAtTime,
  evaluateMotionCompositionAtTime,
  extractChannelValue,
  findContainingArtboardId,
  findOwningMotionNode,
  getClipChannelTracks,
  getMotionClip,
  clipHasAnimation,
  getMotionClips,
  getMotionPreset,
  getMotionTrackKeyframes,
  MotionPlaybackClock,
  resolvePresetSpan,
  snapPresetDropMs,
  groupSelection,
  isAutoLayoutFrame,
  handleWorldPositions,
  invert,
  normalizeAdditiveSelection,
  planAlignmentSpacing,
  planFlipSelection,
  reorderSelection,
  resolveCreationParent,
  resolvePresentStartArtboard,
  retagInstanceClone,
  topLevelIds,
  transformRect,
  ungroupSelection,
  union,
  worldBoundsOfMany,
  worldMatrix,
  type Rect,
} from '../engine';
import { ensureProjectFileName } from '../app/product';
import { collectArtboardIds } from './artboards';
import { collectImageLibraryEntries } from './asset-selection';
import { useDocumentForPanel } from './useDocument';
import { CanvasStage } from './CanvasStage';
import type { CanvasStageHandle, PenHistoryBridge } from './CanvasStage';
import type { CanvasContextCommand } from './ContextMenu';
import { Inspector, type InspectorTab } from './Inspector';
import { MotionTimelineBar } from './MotionTimelineBar';
import {
  EcoMotionDock,
  type EcoMotionPlaybackSpeed,
  type EcoMotionWorkspacePreset,
} from './EcoMotionDock';
import {
  PanelCollapseIcon,
  PresetGlyph,
  RailDesignIcon,
  RailMaterialIcon,
  RailPresetsIcon,
  RailTransformIcon,
  StageGridIcon,
} from './EcoMotionIcons';
import { EcoMotionLeftPanel } from './EcoMotionLeftPanel';
import { EcoFlowWorkspace } from './EcoFlowWorkspace';
import { CodeWorkspace } from './CodeWorkspace';
import {
  applyCapturedTreeToDocument,
  extractCapturedTreeFromPreviewHtml,
  generateCodeProject,
  mergeCodeBundleWithOverrides,
  type CodegenFormat,
  type SyncToDesignResult,
} from '../engine/codegen';
import {
  EcoMotionInspector,
  type ActivePresetDrag,
  type ActivePresetDragTarget,
} from './EcoMotionInspector';
import { EcoMotionExportModal } from './EcoMotionExportModal';
import { PrototypePlayer } from './PrototypePlayer';
import { NewDocumentDialog } from './NewDocumentDialog';
import { CloseProjectDialog } from './CloseProjectDialog';
import { appCloseWindow, destroyAppWindow, watchAppClose } from './app-close';
import { autosaveBridge, AUTOSAVE_INTERVAL_MS, AUTOSAVE_MAX_PAYLOAD_BYTES, type AutosaveMeta } from '../shell/autosave';
import { isImportFlightOpen } from './import-flight';
import { BusyOverlay } from './DotMatrixLoader';
import { remainingLoaderDelay } from './busy-gate';
import { ExportDialog } from './ExportDialog';
import { CommandPalette } from './CommandPalette';
import type { PaletteCommand } from './CommandPalette';
import type { MenuSectionDefinition } from './MenuBar';
import { ShortcutOverlay } from './ShortcutOverlay';
import { SettingsDialog, type SettingsSectionId } from './SettingsDialog';
import { EcoBotChatPanel } from './EcoBotChatPanel';
import appIconUrl from './assets/app-icon.png';
import {
  requestDesktopNotificationPermission,
  resolveEcoBotBackgroundNotification,
  sendDesktopNotification,
} from '../shell/desktop-notifications';
import {
  resolveTopBarEcoBotTransition,
  type EcoBotHudMode,
} from './ecobot-hud-state';
import {
  getEcoBotProviderPreset,
  readEcoBotConnectionApiKey,
  useEcoBotConfig,
} from './ecobot-settings';
import {
  createEcoBotSessionId,
  deleteEcoBotSession,
  deriveEcoBotSessionTitle,
  loadEcoBotSessions,
  saveEcoBotSessions,
  toEcoBotSessionSummaries,
  upsertEcoBotSession,
  type EcoBotChatSession,
} from './ecobot-sessions';
import {
  EcoBotOrchestrator,
  EcoBotStateStore,
  HttpProxyEcoBotProvider,
  type EcoBotImageAttachment,
  type EcoBotImageEditRequest,
  type EcoBotImageEditResult,
  type EcoBotProviderId,
  type EcoBotWorkspaceBridge,
} from '../engine/agent';
import { isDirectLocalProvider } from '../engine/agent/localLlm';
import { shouldUseDirectDesktopEcoBot } from '../engine/agent/nativeHttp';
import '../shell/native-http';
import { resolveExportRegion } from '../engine/export/bounds';
import { renderExportToCanvas } from '../engine/export/raster';
import { buildExportPayload, buildFramesToPdfPayload, sanitizeExportBase } from '../engine/export';
import { downloadBlobFile } from './download';
import { LayersPanel } from './LayersPanel';
import { AssetsPanel } from './AssetsPanel';
import type { InsertPresetId } from './insert-presets';
import { useModesI18n } from './i18n-modes';
import {
  CROP_ASPECT_PRESETS,
  clampNormalizedRect,
  computeAlphaBoundingBox,
  computeAutoAdjustments,
  computeCropRectForAspect,
  computeDisplayDimensionsForCrop,
  computeOrientedDimensions,
  isFullCrop,
  resolveOutputFormat,
} from '../engine/image/image-editor';
import type { ImageEditorApplyPayload } from './ImageEditorModal';

const LazyImageEditorModal = lazy(() => import('./ImageEditorModal'));
import { computeNextArtboardPosition, type FramePreset } from './frame-presets';
import { TopBar } from './TopBar';
import {
  describeProjectFileAdapter,
  flattenTailRun,
  flattenWriteSegments,
  openProjectFile,
  PROJECT_JSON_FILE_TYPE,
  saveFileBlob,
  saveProjectWrite,
  tailWriteBytes,
  type ProjectFileHandle,
} from './project-file';
import { planIncrementalContainerWrite } from '../engine';
import {
  formatInvokeError,
  isTauriRuntime,
  nativeExportBridge,
  nativeProjectFileBridge,
  type NativeProjectFileRef,
  type NativeTailWritePlan,
} from '../shell/native-project-file';
import type { Tool } from './tool';
import { blobToBytes, readWholeReader, type EditorSession } from './editor-session';
import { createRangedReaderPair, type RangedReaderPair } from '../shell/native-ranged-open';
import { documentAssetPriority } from '../engine/document/asset-priority';
import { clearImageCache } from '../engine/render/painter';
import type { ContainerByteReader } from '../engine/document/container';
import { captureProjectThumbnail, findRecentRecordId } from './project-thumbnail';
import { putThumbnail } from './thumbnail-store';
import {
  FILE_COMMAND_IDS,
  registerFileCommands,
  type FileCommandContext,
} from './file-commands';
import { resolveInitialEcoMotionPlayheadMs } from './ecomotion-initial-playhead';
import './styles.css';

const NUDGE_PX = 1;
const NUDGE_BIG_PX = 10;

type NoticeTone = 'success' | 'error' | 'info' | 'warning';

interface AppNotice {
  readonly message: string;
  readonly tone: NoticeTone;
}

type ProjectFileBinding =
  | { readonly mode: 'browser'; readonly handle: ProjectFileHandle | null }
  | { readonly mode: 'native'; readonly file: NativeProjectFileRef };

const ALIGN_LABELS: Readonly<Record<AlignmentOperation, string>> = {
  'align-left': 'Align left',
  'align-horizontal-center': 'Align horizontal center',
  'align-right': 'Align right',
  'align-top': 'Align top',
  'align-vertical-center': 'Align vertical center',
  'align-bottom': 'Align bottom',
  'distribute-horizontal': 'Distribute horizontal spacing',
  'distribute-vertical': 'Distribute vertical spacing',
};

/** Figma-compatible shortcut hints shown in the palette for each operation. */
const ALIGN_SHORTCUTS: Readonly<Record<AlignmentOperation, string>> = {
  'align-left': 'Alt+A',
  'align-horizontal-center': 'Alt+H',
  'align-right': 'Alt+D',
  'align-top': 'Alt+W',
  'align-vertical-center': 'Alt+S',
  'align-bottom': 'Alt+X',
  'distribute-horizontal': 'Ctrl+Alt+H',
  'distribute-vertical': 'Ctrl+Alt+V',
};

/** Bare-Alt alignment keys, by physical key code (layout-independent). */
const ALIGN_KEYS: Readonly<Record<string, AlignmentOperation>> = {
  KeyA: 'align-left',
  KeyH: 'align-horizontal-center',
  KeyD: 'align-right',
  KeyW: 'align-top',
  KeyS: 'align-vertical-center',
  KeyX: 'align-bottom',
};

/** v38: alignment operations, shared by the palette and the Object menu. */
const ALIGN_OPERATIONS: readonly AlignmentOperation[] = Object.freeze([
  'align-left',
  'align-horizontal-center',
  'align-right',
  'align-top',
  'align-vertical-center',
  'align-bottom',
  'distribute-horizontal',
  'distribute-vertical',
]);

/** v38: boolean commands, shared by the palette and the Object menu. */
const BOOLEAN_COMMANDS: readonly (readonly [BooleanCommandId, string])[] = Object.freeze([
  [BOOLEAN_COMMAND_IDS.union, 'Union selection'],
  [BOOLEAN_COMMAND_IDS.subtract, 'Subtract selection'],
  [BOOLEAN_COMMAND_IDS.intersect, 'Intersect selection'],
  [BOOLEAN_COMMAND_IDS.exclude, 'Exclude selection'],
]);

/**
 * v38 — the menu bar beyond File. Each layout is a display order over the
 * palette's live command ids: enablement logic exists once (in the palette
 * builder below), so menus and palette can never disagree about what is
 * currently possible. Grouping follows the native conventions the shortcuts
 * already speak — Edit: history / clipboard / app preferences (Windows puts
 * Settings at the bottom of Edit); View: zoom then help; Object: structure /
 * stacking / alignment / boolean.
 */
const MENU_SECTIONS: readonly MenuSectionDefinition[] = Object.freeze([
  {
    id: 'edit',
    label: 'Edit',
    layout: Object.freeze([
      'edit.undo',
      'edit.redo',
      'sep',
      'edit.cut',
      'edit.copy',
      'edit.paste',
      'edit.duplicate',
      'edit.delete',
      'edit.select-all',
      'sep',
      'edit.settings',
    ]),
  },
  {
    id: 'view',
    label: 'View',
    layout: Object.freeze([
      'view.zoom-in',
      'view.zoom-out',
      'view.zoom-fit',
      'view.zoom-selection',
      'view.zoom-100',
      'sep',
      'workspace.design',
      'workspace.ecomotion',
      'workspace.ecoflow',
      'workspace.code',
      'sep',
      'prototype.present',
      'prototype.present-selected',
      'sep',
      'view.smart-guides',
      'sep',
      'view.shortcuts',
    ]),
  },
  {
    id: 'object',
    label: 'Object',
    layout: Object.freeze([
      'object.group',
      'object.ungroup',
      'sep',
      'object.component',
      'object.instance',
      'sep',
      'object.animate-ecomotion',
      'object.wire-ecoflow',
      'sep',
      'object.front',
      'object.forward',
      'object.backward',
      'object.back',
      'sep',
      'object.flip-horizontal',
      'object.flip-vertical',
      'sep',
      ...ALIGN_OPERATIONS.map((operation) => `object.align.${operation}`),
      'sep',
      ...BOOLEAN_COMMANDS.map(([commandId]) => `object.boolean.${commandId}`),
    ]),
  },
]);

/** Internal clipboard: detached subtree snapshots under their original ids. */
interface Clipboard {
  readonly nodes: NodeMap;
  readonly roots: readonly { id: NodeId; parent: NodeId }[];
  pastes: number;
}

/**
 * v51: runs `task` when the main thread has headroom — `requestIdleCallback`
 * where the webview offers it, otherwise a short timeout (test runtimes and
 * older engines). Used for post-save courtesy work (the Start Center
 * thumbnail) that must never compete with the user's next gesture.
 */
function runWhenIdle(task: () => void): void {
  const idle = (globalThis as unknown as {
    requestIdleCallback?: (callback: () => void) => number;
  }).requestIdleCallback;
  if (typeof idle === 'function') {
    idle(() => task());
    return;
  }
  window.setTimeout(task, 120);
}

/**
 * v50.1: human-readable byte counts for the save overlay and the save
 * notice. One decimal only where it carries information (GB, sub-10 MB).
 */
function formatSaveBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) {
    const megabytes = bytes / (1024 * 1024);
    return `${megabytes >= 10 ? Math.round(megabytes) : megabytes.toFixed(1)} MB`;
  }
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/**
 * v50.1: the "what actually happened" suffix for the save notice. Distinguishes
 * the tail-only incremental write from the full container stream — the first
 * save of a freshly imported large project is ALWAYS the full one, and saying
 * so (with the byte count) explains a slow first save while subsequent saves
 * report near-instant incremental writes.
 */
function saveDurationLabel(
  startedAtMs: number,
  writeMode: 'tail' | 'full' | null,
  byteLength: number,
): string {
  const seconds = Math.max(0, performance.now() - startedAtMs) / 1000;
  const duration = seconds >= 10 ? `${Math.round(seconds)}s` : `${seconds.toFixed(1)}s`;
  if (writeMode === 'tail') return `${duration}, incremental`;
  if (writeMode === 'full') return `${duration}, full write ${formatSaveBytes(byteLength)}`;
  return duration;
}

/**
 * World-space top-left of the clipboard's roots as they would land if
 * repasted into their original parents right now (parents may have moved
 * since the copy — the placement tracks them). `null` when a root's parent
 * no longer exists, in which case paste falls back to the stepped offset.
 */
function clipboardWorldOrigin(nodes: NodeMap, clip: Clipboard): Vec2 | null {
  let bounds: Rect | null = null;
  for (const root of clip.roots) {
    const snapshot = clip.nodes[root.id];
    if (snapshot === undefined || nodes[root.parent] === undefined) return null;
    const world = transformRect(worldMatrix(nodes, root.parent), {
      x: snapshot.position.x,
      y: snapshot.position.y,
      width: snapshot.size.width,
      height: snapshot.size.height,
    });
    bounds = bounds === null ? world : union(bounds, world);
  }
  if (bounds === null) return null;
  return { x: bounds.x, y: bounds.y };
}

/**
 * v38.2 — the targets of Select all: the document's CONTENT, never the
 * artboard sheets themselves. Concretely: every visible, unlocked direct
 * child of every artboard, plus every visible, unlocked root child that is
 * not an artboard (pasteboard content). Groups are picked as units — their
 * children stay inside, the same one-level rule the canvas plays by — and a
 * hidden or locked artboard contributes nothing, mirroring hit-testing.
 *
 * Rationale: artboards here are the document's canvases — auto-created
 * sheets, Illustrator-style — so the v38.1 page-level Ctrl+A selected only
 * the sheet itself, and Ctrl+A → Delete would have wiped the canvas along
 * with everything on it. Content selection keeps Delete a content operation.
 */
function selectableContentIds(
  nodes: NodeMap,
  rootId: NodeId,
  artboardIds: ReadonlySet<NodeId>,
): NodeId[] {
  const root = nodes[rootId];
  if (root === undefined) return [];
  const result: NodeId[] = [];
  const pick = (id: NodeId): void => {
    const node = nodes[id];
    if (node !== undefined && node.visible && !node.locked) result.push(id);
  };
  for (const id of root.children) {
    const node = nodes[id];
    if (node === undefined || !node.visible || node.locked) continue;
    if (artboardIds.has(id)) {
      for (const childId of node.children) pick(childId);
    } else {
      result.push(id);
    }
  }
  return result;
}

interface EditorShellProps {
  readonly session: EditorSession;
  readonly initialNotice?: AppNotice | null;
  readonly onCloseProject?: () => void;
}

export function EditorShell({
  session,
  initialNotice = null,
  onCloseProject,
}: EditorShellProps) {
  const { store } = session;
  const { m: modeCopy } = useModesI18n();
  const [commandRegistry] = useState(() =>
    registerBooleanCommands(new CommandRegistry<BooleanCommandContext>()),
  );
  const [fileCommandRegistry] = useState(() =>
    registerFileCommands(new CommandRegistry<FileCommandContext>()),
  );
  // The shell subscribes to the store so artboards are always DERIVED from
  // the scene graph, never a manually-synced snapshot. The old useState copy
  // was only written on "new document"/"load", so a duplicated artboard (or
  // a Frame-tool artboard, or an undo that restored one) never entered the
  // list: the renderer then saw it as outside every artboard and painted the
  // whole duplicated sheet dimmed at 30% opacity, like pasteboard content.
  const doc = useDocumentForPanel(store);
  const artboards = useMemo(() => collectArtboardIds(doc.nodes, store.rootId), [doc.nodes, store]);
  // Set identity follows the artboards memo, so any document revision that
  // touches artboards flows into the select-all targets below.
  const artboardIdSet = useMemo(() => new Set(artboards), [artboards]);
  // v52.14: a replaced document orphans every decoded image of the previous
  // one. The painter's image/surface caches are keyed by asset object URL and
  // never evicted, so each Open/New left the previous document's decoded RGBA
  // resident on the shared-memory iGPU — successive bench runs in one session
  // accumulated them until every interaction slowed by 1.5-2.5x. Every
  // open/new/restore path funnels through replaceDocument's single
  // "Load document" emit, so clearing here bounds the caches to the live
  // document. Content re-decodes progressively through the thumb pipeline.
  useEffect(() => {
    return store.subscribe((change) => {
      if (change.label === 'Load document') clearImageCache();
    });
  }, [store]);
  // Bumped when the document itself is swapped (load / new document); the
  // canvas fits all artboards into view on each bump — and ONLY then, so a
  // mere duplicate or undo can never yank the user's camera.
  const [fitToken, setFitToken] = useState(0);
  const [camera, setCamera] = useState<Camera>(() => createCamera({ x: 0, y: 0, zoom: 0.5 }));
  const [selection, setSelection] = useState<NodeId[]>([]);
  const [editingId, setEditingId] = useState<NodeId | null>(null);
  const [tool, setTool] = useState<Tool>('select');
  /** v36.8: the Shapes tool's active kind lives here so keyboard shortcuts
      (R/O) can arm it too — one shape system, no duplicate tool buttons. */
  const [shapeKind, setShapeKind] = useState<ShapeKind>('rectangle');
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [newDocumentOpen, setNewDocumentOpen] = useState(false);
  const [closeProjectOpen, setCloseProjectOpen] = useState(false);
  // The app-exit guard: raised when the OS close is vetoed on a dirty file.
  const [appCloseOpen, setAppCloseOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [imageEditorState, setImageEditorState] = useState<{
    readonly nodeId: NodeId;
    readonly name: string;
    readonly blob: Blob;
    readonly mime: string;
  } | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialSection, setSettingsInitialSection] =
    useState<SettingsSectionId>('general');
  const openSettingsSection = useCallback((section: SettingsSectionId = 'general') => {
    setSettingsInitialSection(section);
    setSettingsOpen(true);
  }, []);
  const [ecoBotConfig] = useEcoBotConfig();
  const [ecoBotHudMode, setEcoBotHudMode] = useState<EcoBotHudMode>(() =>
    ecoBotConfig.enabled ? 'composer' : 'peeking',
  );
  const prevEcoBotEnabledRef = useRef<boolean>(ecoBotConfig.enabled);
  /** v60.0: user toggle for Smart Guides (persisted across sessions; Ctrl/Cmd inverts mid-drag). */
  const [smartGuidesEnabled, setSmartGuidesEnabled] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('studio.smartGuidesEnabled') !== 'false';
    } catch {
      return true;
    }
  });
  /** v55.0: Prototype Mode inspector tab, selected wire, and Present Player state. */
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('design');
  const [selectedInteractionId, setSelectedInteractionId] = useState<string | null>(null);
  const [playerOpen, setPlayerOpen] = useState(false);
  const [playerFlowId, setPlayerFlowId] = useState<string | null>(null);
  const [playerStartArtboardId, setPlayerStartArtboardId] = useState<NodeId | null>(null);

  /** v66.0-P3 / v67.0: Dedicated top-level workspace mode (Design | EcoMotion | EcoFlow | Code). */
  const [workspaceMode, setWorkspaceMode] = useState<'design' | 'ecomotion' | 'ecoflow' | 'code'>('design');
  const [ecoMotionTargetId, setEcoMotionTargetId] = useState<NodeId | null>(null);
  const [ecoMotionClipId, setEcoMotionClipId] = useState<string>('clip-1');
  const [ecoMotionTrack, setEcoMotionTrack] = useState<MotionTrackKind>('forward');
  const [ecoMotionPlayheadMs, setEcoMotionPlayheadMs] = useState<number>(0);
  const [ecoMotionPlaying, setEcoMotionPlaying] = useState<boolean>(false);
  const [ecoMotionPlayAll, setEcoMotionPlayAll] = useState<boolean>(false);
  const [ecoMotionLoopPreview, setEcoMotionLoopPreview] = useState<boolean>(true);
  const [ecoMotionSpeed, setEcoMotionSpeed] = useState<EcoMotionPlaybackSpeed>(1);
  const [ecoMotionAutoKey, setEcoMotionAutoKey] = useState<boolean>(false);
  const [ecoMotionLeftTab, setEcoMotionLeftTab] = useState<'motion' | 'layers'>('motion');
  const [ecoMotionRightTab, setEcoMotionRightTab] = useState<
    'transform' | 'appearance' | 'presets' | 'design'
  >('transform');
  const [ecoMotionViewMode, setEcoMotionViewMode] = useState<'dopesheet' | 'graph'>('dopesheet');
  const [ecoMotionShowPaths, setEcoMotionShowPaths] = useState<boolean>(true);
  const [ecoMotionShowOnion, setEcoMotionShowOnion] = useState<boolean>(false);
  const [ecoMotionExportOpen, setEcoMotionExportOpen] = useState<boolean>(false);
  const [ecoMotionPreset, setEcoMotionPreset] = useState<EcoMotionWorkspacePreset>('animate');
  const [ecoMotionLeftCollapsed, setEcoMotionLeftCollapsed] = useState<boolean>(false);
  const [ecoMotionRightCollapsed, setEcoMotionRightCollapsed] = useState<boolean>(false);
  const [ecoMotionLeftWidth, setEcoMotionLeftWidth] = useState<number>(244);
  const [ecoMotionRightWidth, setEcoMotionRightWidth] = useState<number>(296);
  const [designLeftCollapsed, setDesignLeftCollapsed] = useState<boolean>(false);
  const [designRightCollapsed, setDesignRightCollapsed] = useState<boolean>(false);
  const [designLeftWidth, setDesignLeftWidth] = useState<number>(272);
  const [designRightWidth, setDesignRightWidth] = useState<number>(272);
  const resizingSidePanelRef = useRef<{
    readonly side: 'left' | 'right' | 'design-left' | 'design-right';
    readonly startX: number;
    readonly startW: number;
  } | null>(null);
  const [ecoMotionShowGrid, setEcoMotionShowGrid] = useState<boolean>(true);

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const drag = resizingSidePanelRef.current;
      if (drag === null) return;
      const dx = event.clientX - drag.startX;
      if (drag.side === 'left') {
        const nextW = Math.max(216, Math.min(380, Math.round(drag.startW + dx)));
        setEcoMotionLeftWidth(nextW);
      } else if (drag.side === 'right') {
        const nextW = Math.max(256, Math.min(440, Math.round(drag.startW - dx)));
        setEcoMotionRightWidth(nextW);
      } else if (drag.side === 'design-left') {
        const nextW = Math.max(216, Math.min(380, Math.round(drag.startW + dx)));
        setDesignLeftWidth(nextW);
      } else {
        const nextW = Math.max(256, Math.min(420, Math.round(drag.startW - dx)));
        setDesignRightWidth(nextW);
      }
    };
    const onUp = () => {
      resizingSidePanelRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, []);

  // Separate camera memory per workspace so zooming/fitting in EcoMotion never shrinks Design!
  const workspaceCameraRef = useRef<Camera>(camera);
  workspaceCameraRef.current = camera;
  const designCameraRef = useRef<Camera | null>(null);
  const ecoMotionCameraRef = useRef<Camera | null>(null);

  const handleEcoMotionPresetChange = useCallback((nextPreset: EcoMotionWorkspacePreset) => {
    setEcoMotionPreset(nextPreset);
    if (nextPreset === 'preview') {
      setEcoMotionLeftCollapsed(true);
      setEcoMotionRightCollapsed(true);
    } else if (nextPreset === 'animate') {
      setEcoMotionLeftCollapsed(false);
      setEcoMotionRightCollapsed(false);
    }
  }, []);

  // Seal continuous-edit history coalescing whenever a user finishes a pointer gesture or blurs a field.
  useEffect(() => {
    const seal = () => store.sealHistoryCoalesce();
    window.addEventListener('pointerup', seal, true);
    window.addEventListener('pointercancel', seal, true);
    window.addEventListener('blur', seal);
    return () => {
      window.removeEventListener('pointerup', seal, true);
      window.removeEventListener('pointercancel', seal, true);
      window.removeEventListener('blur', seal);
    };
  }, [store]);

  const workspaceModeRef = useRef(workspaceMode);
  workspaceModeRef.current = workspaceMode;
  const ecoMotionTargetIdRef = useRef(ecoMotionTargetId);
  ecoMotionTargetIdRef.current = ecoMotionTargetId;
  const ecoMotionClipIdRef = useRef(ecoMotionClipId);
  ecoMotionClipIdRef.current = ecoMotionClipId;
  const ecoMotionTrackRef = useRef(ecoMotionTrack);
  ecoMotionTrackRef.current = ecoMotionTrack;
  const ecoMotionPlayheadRef = useRef(ecoMotionPlayheadMs);
  ecoMotionPlayheadRef.current = ecoMotionPlayheadMs;
  const selectionForPresetDragRef = useRef(selection);
  selectionForPresetDragRef.current = selection;

  // DaVinci Resolve-style pointer Drag & Drop for Motion Presets onto Timeline / Stage Layers
  const [activePresetDrag, setActivePresetDrag] = useState<ActivePresetDrag | null>(null);
  const activePresetDragRef = useRef<ActivePresetDrag | null>(null);
  activePresetDragRef.current = activePresetDrag;
  const pendingPresetDragRef = useRef<{
    readonly presetId: MotionPresetId;
    readonly startX: number;
    readonly startY: number;
  } | null>(null);
  const suppressPresetClickRef = useRef(false);
  const [presetDropNotice, setPresetDropNotice] = useState<string | null>(null);
  const presetDropNoticeTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (presetDropNoticeTimerRef.current !== null) {
        window.clearTimeout(presetDropNoticeTimerRef.current);
      }
      document.body.classList.remove('em-is-preset-dragging');
    },
    [],
  );

  const handleStartPresetDrag = useCallback(
    (presetId: MotionPresetId, clientX: number, clientY: number) => {
      pendingPresetDragRef.current = { presetId, startX: clientX, startY: clientY };
    },
    [],
  );

  useEffect(() => {
    const resolveFallbackLayerId = (
      currentDoc: DocumentStore['document'],
      targetId: NodeId | null,
    ): NodeId | null => {
      const sel = selectionForPresetDragRef.current;
      const targetNode = targetId !== null ? currentDoc.nodes[targetId] : undefined;
      for (const id of sel) {
        const node = currentDoc.nodes[id];
        if (node === undefined) continue;
        // Prefer an inner stage layer over the artboard container when animating an artboard
        if (targetNode?.type === 'frame' && targetNode.isArtboard && id === targetId) continue;
        return id;
      }
      if (targetNode?.type === 'frame' && targetNode.isArtboard && targetNode.children.length > 0) {
        const firstChild = targetNode.children.find((cid) => currentDoc.nodes[cid] !== undefined);
        if (firstChild !== undefined) return firstChild;
      }
      return targetNode !== undefined ? targetNode.id : null;
    };

    const resolveDropTarget = (
      presetId: MotionPresetId,
      clientX: number,
      clientY: number,
      shiftKey: boolean,
    ): ActivePresetDragTarget | null => {
      const targetId = ecoMotionTargetIdRef.current;
      if (targetId === null) return null;
      const currentDoc = store.document;
      const targetNode = currentDoc.nodes[targetId];
      const timeline = targetNode?.motion;
      if (targetNode === undefined || timeline === undefined) return null;
      const activeClip = getMotionClip(timeline, ecoMotionClipIdRef.current);
      if (activeClip === undefined) return null;
      const currentClipDur = clipDurationMs(activeClip, ecoMotionTrackRef.current);
      const snapStep = shiftKey ? 50 : 10;

      const mapClientXOnRuler = (): number => {
        const rulerEl = document.querySelector<HTMLElement>('[data-testid="ecomotion-ruler"]');
        if (rulerEl === null) return snapPresetDropMs(ecoMotionPlayheadRef.current, snapStep);
        const rect = rulerEl.getBoundingClientRect();
        if (rect.width <= 1) return 0;
        const maxAttr = Number.parseFloat(rulerEl.dataset.rulerMaxMs ?? '');
        const rulerMax = Number.isFinite(maxAttr) && maxAttr > 0 ? maxAttr : Math.max(500, currentClipDur);
        const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        return snapPresetDropMs(ratio * rulerMax, snapStep);
      };

      const stack = document.elementsFromPoint(clientX, clientY);
      for (const el of stack) {
        if (!(el instanceof HTMLElement)) continue;

        // 1. Existing animated layer group in Dope Sheet
        const groupEl = el.closest<HTMLElement>('[data-em-drop-node-id]');
        if (groupEl !== null) {
          const layerId = groupEl.getAttribute('data-em-drop-node-id') as NodeId | null;
          const layerNode = layerId !== null ? currentDoc.nodes[layerId] : undefined;
          if (layerId !== null && layerNode !== undefined) {
            const startMs = mapClientXOnRuler();
            const span = resolvePresetSpan(presetId, startMs, currentClipDur, 'drop');
            return {
              zone: 'timeline-layer',
              layerNodeId: layerId,
              layerName: layerNode.name,
              startMs: span.startMs,
              endMs: span.endMs,
              extendedClipDurationMs: span.extendedClipDurationMs,
            };
          }
        }

        // 2. Stage Layers row in Left Panel
        const stageEl = el.closest<HTMLElement>('[data-em-stage-layer-id]');
        if (stageEl !== null) {
          const layerId = stageEl.getAttribute('data-em-stage-layer-id') as NodeId | null;
          const layerNode = layerId !== null ? currentDoc.nodes[layerId] : undefined;
          if (layerId !== null && layerNode !== undefined) {
            const startMs = snapPresetDropMs(ecoMotionPlayheadRef.current, snapStep);
            const span = resolvePresetSpan(presetId, startMs, currentClipDur, 'drop');
            return {
              zone: 'stage-layer',
              layerNodeId: layerId,
              layerName: layerNode.name,
              startMs: span.startMs,
              endMs: span.endMs,
              extendedClipDurationMs: span.extendedClipDurationMs,
            };
          }
        }

        // 3. Dope Sheet empty area / ruler / scroll area
        const dopeEl = el.closest<HTMLElement>('[data-testid="ecomotion-dopesheet"]');
        if (dopeEl !== null) {
          const fallbackId = resolveFallbackLayerId(currentDoc, targetId);
          const layerNode = fallbackId !== null ? currentDoc.nodes[fallbackId] : undefined;
          if (fallbackId !== null && layerNode !== undefined) {
            const startMs = mapClientXOnRuler();
            const span = resolvePresetSpan(presetId, startMs, currentClipDur, 'drop');
            return {
              zone: 'timeline-empty',
              layerNodeId: fallbackId,
              layerName: layerNode.name,
              startMs: span.startMs,
              endMs: span.endMs,
              extendedClipDurationMs: span.extendedClipDurationMs,
            };
          }
        }

        // 4. Graph Editor view
        const graphHost = el.closest<HTMLElement>('.ecomotion-graph-host');
        if (graphHost !== null) {
          const fallbackId = resolveFallbackLayerId(currentDoc, targetId);
          const layerNode = fallbackId !== null ? currentDoc.nodes[fallbackId] : undefined;
          if (fallbackId !== null && layerNode !== undefined) {
            const canvasEl = graphHost.querySelector<HTMLElement>('.em-fcurve-canvas') ?? graphHost;
            const rect = canvasEl.getBoundingClientRect();
            const maxAttr = Number.parseFloat(graphHost.dataset.rulerMaxMs ?? '');
            const rulerMax =
              Number.isFinite(maxAttr) && maxAttr > 0 ? maxAttr : Math.max(500, currentClipDur);
            const ratio =
              rect.width > 1 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0;
            const startMs = snapPresetDropMs(ratio * rulerMax, snapStep);
            const span = resolvePresetSpan(presetId, startMs, currentClipDur, 'drop');
            return {
              zone: 'graph',
              layerNodeId: fallbackId,
              layerName: layerNode.name,
              startMs: span.startMs,
              endMs: span.endMs,
              extendedClipDurationMs: span.extendedClipDurationMs,
            };
          }
        }
      }

      return null;
    };

    const finishDrag = (commit: boolean) => {
      const current = activePresetDragRef.current;
      pendingPresetDragRef.current = null;
      document.body.classList.remove('em-is-preset-dragging');
      if (current === null) return;

      activePresetDragRef.current = null;
      setActivePresetDrag(null);
      // Suppress the synthetic click event immediately following a pointer drag release
      suppressPresetClickRef.current = true;
      window.setTimeout(() => {
        suppressPresetClickRef.current = false;
      }, 60);

      if (!commit || current.dropTarget === null) return;
      const targetId = ecoMotionTargetIdRef.current;
      if (targetId === null) return;

      const dt = current.dropTarget;
      const res = applyPresetBlockToStore(store, {
        targetNodeId: targetId,
        layerNodeId: dt.layerNodeId,
        clipId: ecoMotionClipIdRef.current,
        track: ecoMotionTrackRef.current,
        presetId: current.presetId,
        startMs: dt.startMs,
        mode: 'drop',
      });
      if (res.applied) {
        setEcoMotionPlaying(false);
        setSelection([dt.layerNodeId]);
        setEcoMotionPlayheadMs(res.startMs);
        const presetDef = getMotionPreset(current.presetId);
        const extCopy =
          res.extendedClipDurationMs !== null
            ? ` · clip extended to ${res.extendedClipDurationMs}ms`
            : '';
        setPresetDropNotice(
          `Placed ${presetDef.label} on ${dt.layerName} · ${res.startMs}→${res.endMs}ms${extCopy}`,
        );
        if (presetDropNoticeTimerRef.current !== null) {
          window.clearTimeout(presetDropNoticeTimerRef.current);
        }
        presetDropNoticeTimerRef.current = window.setTimeout(() => {
          setPresetDropNotice(null);
        }, 3600);
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      const pending = pendingPresetDragRef.current;
      const current = activePresetDragRef.current;
      if (pending === null && current === null) return;

      if (current === null && pending !== null) {
        const dist = Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY);
        if (dist < 6) return;
        setEcoMotionPlaying(false);
        document.body.classList.add('em-is-preset-dragging');
        const nextDrag: ActivePresetDrag = {
          presetId: pending.presetId,
          clientX: event.clientX,
          clientY: event.clientY,
          dropTarget: resolveDropTarget(pending.presetId, event.clientX, event.clientY, event.shiftKey),
        };
        activePresetDragRef.current = nextDrag;
        setActivePresetDrag(nextDrag);
        return;
      }

      if (current !== null) {
        const nextDrag: ActivePresetDrag = {
          presetId: current.presetId,
          clientX: event.clientX,
          clientY: event.clientY,
          dropTarget: resolveDropTarget(current.presetId, event.clientX, event.clientY, event.shiftKey),
        };
        activePresetDragRef.current = nextDrag;
        setActivePresetDrag(nextDrag);
      }
    };

    const onPointerUp = () => {
      if (pendingPresetDragRef.current !== null || activePresetDragRef.current !== null) {
        finishDrag(true);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && activePresetDragRef.current !== null) {
        event.preventDefault();
        event.stopPropagation();
        finishDrag(false);
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [store]);
  const motionPlaybackClockRef = useRef<MotionPlaybackClock | null>(null);
  if (motionPlaybackClockRef.current === null) {
    motionPlaybackClockRef.current = new MotionPlaybackClock();
  }
  const motionPlaybackClock = motionPlaybackClockRef.current;
  const ecoMotionPlayheadMsRef = useRef(ecoMotionPlayheadMs);
  if (!ecoMotionPlaying) {
    ecoMotionPlayheadMsRef.current = ecoMotionPlayheadMs;
  }
  const ecoMotionAutoKeyRef = useRef(ecoMotionAutoKey);
  ecoMotionAutoKeyRef.current = ecoMotionAutoKey;
  const ecoMotionGuardRef = useRef(false);
  const prevRestingNodesRef = useRef<NodeMap>(store.nodes);
  const renderedNodesRef = useRef<NodeMap>(store.nodes);

  // Sync imperative clock whenever idle playhead changes in React state.
  useEffect(() => {
    if (!ecoMotionPlaying) {
      motionPlaybackClock.emit(ecoMotionPlayheadMs, false);
    }
  }, [ecoMotionPlaying, ecoMotionPlayheadMs, motionPlaybackClock]);

  /** v57.0/v58.0: Legacy In-Place Motion Timeline state (bridged cleanly into EcoMotion). */
  const [motionEdit, setMotionEdit] = useState<{
    readonly nodeId: NodeId;
    readonly clipId: string;
    readonly track: MotionTrackKind;
    readonly keyframeId: string;
  } | null>(null);
  const [motionPreviewMs, setMotionPreviewMs] = useState<number | null>(null);
  const [motionResetToken, setMotionResetToken] = useState(0);
  const motionEditRef = useRef(motionEdit);
  motionEditRef.current = motionEdit;
  const motionPreviewMsRef = useRef(motionPreviewMs);
  motionPreviewMsRef.current = motionPreviewMs;
  const motionSyncGuardRef = useRef(false);
  /** Tracks which clip & keyframe each live canvas edit belonged to so Undo never corrupts another KF. */
  const lastMotionEditTargetRef = useRef<{
    readonly nodeId: NodeId;
    readonly clipId: string;
    readonly track: MotionTrackKind;
    readonly keyframeId: string;
  } | null>(null);

  const bumpMotionReset = useCallback(() => {
    setMotionResetToken((n) => n + 1);
  }, []);

  const restoreMotionRestingState = useCallback(
    (
      cur: {
        readonly nodeId: NodeId;
        readonly clipId: string;
        readonly track: MotionTrackKind;
        readonly keyframeId: string;
      } | null,
    ) => {
      if (cur === null) return;
      const target = store.nodes[cur.nodeId];
      const tl = target?.motion;
      if (tl === undefined) return;
      const primaryClip = getMotionClips(tl)[0];
      const baseKf = primaryClip?.keyframes[0];
      if (primaryClip === undefined || baseKf === undefined) return;
      motionSyncGuardRef.current = true;
      try {
        store.syncActiveMotionKeyframe(cur.nodeId, cur.keyframeId, cur.track, cur.clipId);
        store.applyMotionKeyframeToScene(
          cur.nodeId,
          baseKf.id,
          'forward',
          cur.keyframeId,
          cur.track,
          primaryClip.id,
          cur.clipId,
        );
      } finally {
        motionSyncGuardRef.current = false;
      }
    },
    [store],
  );

  const handleEditMotion = useCallback(
    (nodeId: NodeId | null, preferredClipId?: string) => {
      const prev = motionEditRef.current;
      if (prev !== null && prev.nodeId !== nodeId) {
        restoreMotionRestingState(prev);
      }
      setMotionPreviewMs(null);
      bumpMotionReset();
      if (nodeId === null) {
        setMotionEdit(null);
        return;
      }
      const tl = store.nodes[nodeId]?.motion;
      if (tl === undefined) {
        setMotionEdit(null);
        return;
      }
      const clip = getMotionClip(tl, preferredClipId);
      const firstKf = clip.keyframes[0];
      if (firstKf === undefined) {
        setMotionEdit(null);
        return;
      }
      // On a brand-new untouched 2-keyframe clip (Start === End), auto-focus End (300ms)
      // so the user's very first move/recolor creates an animation instead of overwriting Start!
      let initialKf = firstKf;
      if (clip.keyframes.length === 2) {
        const secondKf = clip.keyframes[1]!;
        const sameSnapshot = JSON.stringify(firstKf.nodes) === JSON.stringify(secondKf.nodes);
        if (sameSnapshot) {
          initialKf = secondKf;
        }
      }
      if (prev !== null && prev.nodeId === nodeId) {
        motionSyncGuardRef.current = true;
        try {
          store.syncActiveMotionKeyframe(prev.nodeId, prev.keyframeId, prev.track, prev.clipId);
          store.applyMotionKeyframeToScene(
            nodeId,
            initialKf.id,
            'forward',
            prev.keyframeId,
            prev.track,
            clip.id,
            prev.clipId,
          );
        } finally {
          motionSyncGuardRef.current = false;
        }
      } else {
        motionSyncGuardRef.current = true;
        try {
          store.applyMotionKeyframeToScene(nodeId, initialKf.id, 'forward', undefined, undefined, clip.id);
        } finally {
          motionSyncGuardRef.current = false;
        }
      }
      setTool('select');
      setMotionEdit({ nodeId, clipId: clip.id, track: 'forward', keyframeId: initialKf.id });
    },
    [store, restoreMotionRestingState, bumpMotionReset],
  );

  const handleSelectMotionKeyframe = useCallback(
    (nextKeyframeId: string) => {
      const cur = motionEditRef.current;
      if (cur === null) return;
      setMotionPreviewMs(null);
      bumpMotionReset();
      if (nextKeyframeId === cur.keyframeId) return;
      motionSyncGuardRef.current = true;
      try {
        store.syncActiveMotionKeyframe(cur.nodeId, cur.keyframeId, cur.track, cur.clipId);
        store.applyMotionKeyframeToScene(
          cur.nodeId,
          nextKeyframeId,
          cur.track,
          cur.keyframeId,
          cur.track,
          cur.clipId,
          cur.clipId,
        );
      } finally {
        motionSyncGuardRef.current = false;
      }
      setMotionEdit({ ...cur, keyframeId: nextKeyframeId });
    },
    [store, bumpMotionReset],
  );

  const handleSelectMotionClip = useCallback(
    (nextClipId: string) => {
      const cur = motionEditRef.current;
      if (cur === null || cur.clipId === nextClipId) return;
      const tl = store.nodes[cur.nodeId]?.motion;
      if (tl === undefined) return;
      const nextClip = getMotionClips(tl).find((c) => c.id === nextClipId);
      const firstKf = nextClip?.keyframes[0];
      if (nextClip === undefined || firstKf === undefined) return;
      let targetKf = firstKf;
      if (nextClip.keyframes.length === 2) {
        const secondKf = nextClip.keyframes[1]!;
        if (JSON.stringify(firstKf.nodes) === JSON.stringify(secondKf.nodes)) {
          targetKf = secondKf;
        }
      }
      setMotionPreviewMs(null);
      bumpMotionReset();
      motionSyncGuardRef.current = true;
      try {
        store.syncActiveMotionKeyframe(cur.nodeId, cur.keyframeId, cur.track, cur.clipId);
        store.applyMotionKeyframeToScene(
          cur.nodeId,
          targetKf.id,
          'forward',
          cur.keyframeId,
          cur.track,
          nextClip.id,
          cur.clipId,
        );
      } finally {
        motionSyncGuardRef.current = false;
      }
      setMotionEdit({
        nodeId: cur.nodeId,
        clipId: nextClip.id,
        track: 'forward',
        keyframeId: targetKf.id,
      });
    },
    [store, bumpMotionReset],
  );

  const handleCreateMotionClip = useCallback(
    (preset: {
      readonly name?: string;
      readonly trigger: MotionTrigger;
      readonly mode?: MotionPlaybackMode;
      readonly startFrom?: 'base' | 'end' | 'current';
    }) => {
      const cur = motionEditRef.current;
      if (cur === null) return;
      setMotionPreviewMs(null);
      bumpMotionReset();
      motionSyncGuardRef.current = true;
      let createdId: string | null = null;
      let targetKfId: string | null = null;
      try {
        store.syncActiveMotionKeyframe(cur.nodeId, cur.keyframeId, cur.track, cur.clipId);
        const created = store.addMotionClip(cur.nodeId, {
          ...preset,
          sourceClipId: cur.clipId,
        });
        const endKf = created.keyframes[1] ?? created.keyframes[0];
        if (endKf !== undefined) {
          createdId = created.id;
          targetKfId = endKf.id;
          store.applyMotionKeyframeToScene(
            cur.nodeId,
            endKf.id,
            'forward',
            cur.keyframeId,
            cur.track,
            created.id,
            cur.clipId,
          );
        }
      } finally {
        motionSyncGuardRef.current = false;
      }
      if (createdId !== null && targetKfId !== null) {
        setMotionEdit({
          nodeId: cur.nodeId,
          clipId: createdId,
          track: 'forward',
          keyframeId: targetKfId,
        });
      }
    },
    [store, bumpMotionReset],
  );

  const handleDeleteMotionClip = useCallback(
    (clipIdToRemove: string) => {
      const cur = motionEditRef.current;
      if (cur === null) return;
      setMotionPreviewMs(null);
      bumpMotionReset();
      motionSyncGuardRef.current = true;
      let nextState: {
        readonly nodeId: NodeId;
        readonly clipId: string;
        readonly track: MotionTrackKind;
        readonly keyframeId: string;
      } | null = null;
      try {
        if (cur.clipId !== clipIdToRemove) {
          store.syncActiveMotionKeyframe(cur.nodeId, cur.keyframeId, cur.track, cur.clipId);
        }
        const removed = store.removeMotionClip(cur.nodeId, clipIdToRemove);
        if (removed && cur.clipId === clipIdToRemove) {
          const updatedTl = store.nodes[cur.nodeId]?.motion;
          const fallbackClip = updatedTl !== undefined ? getMotionClips(updatedTl)[0] : undefined;
          const fallbackKf = fallbackClip?.keyframes[0];
          if (fallbackClip !== undefined && fallbackKf !== undefined) {
            store.applyMotionKeyframeToScene(
              cur.nodeId,
              fallbackKf.id,
              'forward',
              undefined,
              undefined,
              fallbackClip.id,
            );
            nextState = {
              nodeId: cur.nodeId,
              clipId: fallbackClip.id,
              track: 'forward',
              keyframeId: fallbackKf.id,
            };
          }
        }
      } finally {
        motionSyncGuardRef.current = false;
      }
      if (nextState !== null) {
        setMotionEdit(nextState);
      }
    },
    [store, bumpMotionReset],
  );

  const handleMotionTrackChange = useCallback(
    (nextTrack: MotionTrackKind) => {
      const cur = motionEditRef.current;
      if (cur === null) return;
      const tl = store.nodes[cur.nodeId]?.motion;
      if (tl === undefined) return;
      setMotionPreviewMs(null);
      bumpMotionReset();
      motionSyncGuardRef.current = true;
      let nextKfId: string | null = null;
      try {
        store.syncActiveMotionKeyframe(cur.nodeId, cur.keyframeId, cur.track, cur.clipId);
        const currentClip = getMotionClip(store.nodes[cur.nodeId]?.motion ?? tl, cur.clipId);
        // 1-click "+ Return": lazily create the custom Return track right from the freshest Forward snapshots!
        if (
          nextTrack === 'reverse' &&
          (currentClip.reverseKeyframes === undefined || currentClip.reverseKeyframes.length < 2)
        ) {
          store.createReverseMotionTrack(cur.nodeId, cur.clipId);
        }
        const refreshedTl = store.nodes[cur.nodeId]?.motion;
        if (refreshedTl !== undefined) {
          const nextList = getMotionTrackKeyframes(refreshedTl, nextTrack, cur.clipId);
          const nextKf = nextList[0];
          if (nextKf !== undefined) {
            nextKfId = nextKf.id;
            store.applyMotionKeyframeToScene(
              cur.nodeId,
              nextKf.id,
              nextTrack,
              cur.keyframeId,
              cur.track,
              cur.clipId,
              cur.clipId,
            );
          }
        }
      } finally {
        motionSyncGuardRef.current = false;
      }
      if (nextKfId !== null) {
        setMotionEdit({
          nodeId: cur.nodeId,
          clipId: cur.clipId,
          track: nextTrack,
          keyframeId: nextKfId,
        });
      }
    },
    [store, bumpMotionReset],
  );

  const handleMotionPreviewMsChange = useCallback(
    (ms: number | null) => {
      if (ms !== null && motionPreviewMsRef.current === null) {
        bumpMotionReset();
      }
      setMotionPreviewMs(ms);
    },
    [bumpMotionReset],
  );

  const handleMotionCanvasInteract = useCallback(() => {
    const cur = motionEditRef.current;
    const preview = motionPreviewMsRef.current;
    if (cur === null || preview === null) return;
    const tl = store.nodes[cur.nodeId]?.motion;
    if (tl !== undefined) {
      const list = getMotionTrackKeyframes(tl, cur.track, cur.clipId);
      const exactKf = list.find((k) => Math.abs(k.timeMs - preview) <= 15);
      if (exactKf !== undefined && exactKf.id !== cur.keyframeId) {
        handleSelectMotionKeyframe(exactKf.id);
        return;
      }
    }
    setMotionPreviewMs(null);
  }, [store, handleSelectMotionKeyframe]);

  // Auto-sync any live canvas edits (Move, Resize, Color, Gradient, Shadow, Text, Node Edit)
  // straight into the active Motion Clip & Keyframe while Motion Timeline editing is open.
  useEffect(() => {
    const MOTION_STRUCTURAL_LABELS = new Set([
      'Select Motion Keyframe',
      'Sync Motion Keyframe',
      'Add Keyframe',
      'Update Keyframe',
      'Remove Keyframe',
      'Add Motion Clip',
      'Duplicate Motion Clip',
      'Remove Motion Clip',
      'Update Motion Settings',
      'Enable Custom Return Track',
      'Remove Custom Return Track',
      'Remove Keyframe Motion',
      'Add Keyframe Motion',
      'Create Keyframe Motion',
    ]);
    return store.subscribe((event) => {
      if (motionSyncGuardRef.current) return;
      const cur = motionEditRef.current;
      if (cur === null) return;
      const target = store.nodes[cur.nodeId];
      const tl = target?.motion;
      if (target === undefined || tl === undefined) {
        setMotionPreviewMs(null);
        setMotionEdit(null);
        return;
      }
      const isUndoOrRedo = event.label.startsWith('Undo ') || event.label.startsWith('Redo ');
      const baseLabel = isUndoOrRedo ? event.label.replace(/^(Undo|Redo)\s+/, '') : event.label;

      // If the active clip was removed (directly or via Undo), fall back cleanly to primary clip.
      const clips = getMotionClips(tl);
      const activeClip = clips.find((c) => c.id === cur.clipId);
      if (activeClip === undefined) {
        const primary = clips[0];
        const nextId = primary?.keyframes[0]?.id;
        if (primary !== undefined && nextId !== undefined) {
          setMotionEdit({
            nodeId: cur.nodeId,
            clipId: primary.id,
            track: 'forward',
            keyframeId: nextId,
          });
          motionSyncGuardRef.current = true;
          try {
            store.applyMotionKeyframeToScene(
              cur.nodeId,
              nextId,
              'forward',
              undefined,
              undefined,
              primary.id,
            );
          } finally {
            motionSyncGuardRef.current = false;
          }
        }
        return;
      }

      // If a reverse track was removed (directly or via Undo), fall back cleanly to forward.
      if (
        cur.track === 'reverse' &&
        activeClip.reverseKeyframes === undefined &&
        activeClip.keyframes[0] !== undefined
      ) {
        const nextId = activeClip.keyframes[0].id;
        setMotionEdit({
          nodeId: cur.nodeId,
          clipId: activeClip.id,
          track: 'forward',
          keyframeId: nextId,
        });
        motionSyncGuardRef.current = true;
        try {
          store.applyMotionKeyframeToScene(
            cur.nodeId,
            nextId,
            'forward',
            undefined,
            undefined,
            activeClip.id,
          );
        } finally {
          motionSyncGuardRef.current = false;
        }
        return;
      }

      const list = getMotionTrackKeyframes(tl, cur.track, activeClip.id);
      if (!list.some((k) => k.id === cur.keyframeId) && list[0] !== undefined) {
        const nextId = list[0].id;
        setMotionEdit({ ...cur, keyframeId: nextId });
        motionSyncGuardRef.current = true;
        try {
          store.applyMotionKeyframeToScene(
            cur.nodeId,
            nextId,
            cur.track,
            undefined,
            undefined,
            activeClip.id,
          );
        } finally {
          motionSyncGuardRef.current = false;
        }
        return;
      }

      // Structural motion actions (including Undo/Redo of Add/Remove/Update Clip or Keyframe):
      // never clobber the timeline from doc.nodes; on Undo/Redo re-apply active keyframe cleanly.
      if (MOTION_STRUCTURAL_LABELS.has(baseLabel)) {
        if (isUndoOrRedo) {
          motionSyncGuardRef.current = true;
          try {
            store.applyMotionKeyframeToScene(
              cur.nodeId,
              cur.keyframeId,
              cur.track,
              undefined,
              undefined,
              activeClip.id,
            );
          } finally {
            motionSyncGuardRef.current = false;
          }
        }
        return;
      }

      const subtree = new Set(descendantsOf(store.nodes, cur.nodeId, true));
      if (event.affected.some((id) => subtree.has(id))) {
        // Any Inspector/keyboard edit while previewing exits preview immediately so the change is visible!
        if (motionPreviewMsRef.current !== null) {
          setMotionPreviewMs(null);
        }
        let syncTarget = cur;
        if (isUndoOrRedo) {
          // If the user undid a canvas edit made on ANOTHER clip/keyframe, jump back to that target
          // instead of overwriting the currently selected keyframe with stale Undo data!
          const prevTarget = lastMotionEditTargetRef.current;
          if (
            prevTarget !== null &&
            prevTarget.nodeId === cur.nodeId &&
            (prevTarget.clipId !== cur.clipId ||
              prevTarget.keyframeId !== cur.keyframeId ||
              prevTarget.track !== cur.track) &&
            clips.some((c) => c.id === prevTarget.clipId) &&
            getMotionTrackKeyframes(tl, prevTarget.track, prevTarget.clipId).some(
              (k) => k.id === prevTarget.keyframeId,
            )
          ) {
            syncTarget = prevTarget;
            setMotionEdit(prevTarget);
          }
        } else {
          lastMotionEditTargetRef.current = cur;
        }
        motionSyncGuardRef.current = true;
        try {
          store.syncActiveMotionKeyframe(
            syncTarget.nodeId,
            syncTarget.keyframeId,
            syncTarget.track,
            syncTarget.clipId,
          );
        } finally {
          motionSyncGuardRef.current = false;
        }
      }
    });
  }, [store]);

  const availableEcoMotionTargets = useMemo(() => {
    const seen = new Set<NodeId>();
    const list: { readonly id: NodeId; readonly name: string; readonly isArtboard: boolean }[] = [];
    for (const abId of artboards) {
      const ab = doc.nodes[abId];
      if (ab !== undefined && !seen.has(abId)) {
        seen.add(abId);
        list.push({ id: abId, name: ab.name, isArtboard: true });
      }
      for (const mId of collectFrameMotionNodes(doc.nodes, abId)) {
        if (seen.has(mId)) continue;
        const mNode = doc.nodes[mId];
        if (mNode !== undefined) {
          seen.add(mId);
          list.push({ id: mId, name: mNode.name, isArtboard: false });
        }
      }
    }
    // Also include top-level Frames (e.g. created with the Frame tool after deleting the default artboard)
    // and any live node that owns a MotionTimeline, so EcoMotion NEVER gets stranded!
    const rootChildren = doc.nodes[store.rootId]?.children ?? [];
    for (const childId of rootChildren) {
      if (seen.has(childId)) continue;
      const child = doc.nodes[childId];
      if (child !== undefined && (child.type === 'frame' || child.motion !== undefined)) {
        seen.add(childId);
        list.push({ id: childId, name: child.name, isArtboard: child.type === 'frame' });
      }
    }
    if (list.length === 0) {
      for (const childId of rootChildren) {
        if (seen.has(childId)) continue;
        const child = doc.nodes[childId];
        if (child !== undefined) {
          seen.add(childId);
          list.push({ id: childId, name: child.name, isArtboard: false });
        }
      }
    }
    return list;
  }, [artboards, doc.nodes, store.rootId]);

  const ecoMotionActiveClip = useMemo(() => {
    if (ecoMotionTargetId === null) return undefined;
    const tl = doc.nodes[ecoMotionTargetId]?.motion;
    if (tl === undefined) return undefined;
    return getMotionClip(tl, ecoMotionClipId);
  }, [doc.nodes, ecoMotionTargetId, ecoMotionClipId]);

  // Bug #1 fix: Auto-reconcile ecoMotionTargetId if the previously bound artboard/node was deleted
  // or if a brand-new Frame/Artboard was just created while EcoMotion had no live target.
  useEffect(() => {
    if (workspaceMode !== 'ecomotion') return;
    const isStale = ecoMotionTargetId !== null && doc.nodes[ecoMotionTargetId] === undefined;
    if (!isStale && ecoMotionTargetId !== null) return;

    const firstLive = availableEcoMotionTargets[0]?.id ?? null;
    if (firstLive === null) {
      if (ecoMotionTargetId !== null) {
        setEcoMotionPlaying(false);
        setEcoMotionTargetId(null);
      }
      return;
    }

    if (store.nodes[firstLive]?.motion === undefined) {
      ecoMotionGuardRef.current = true;
      try {
        store.createChannelMotionTimeline(firstLive);
      } finally {
        ecoMotionGuardRef.current = false;
      }
    }
    const tl = store.nodes[firstLive]?.motion;
    const firstClip = tl !== undefined ? getMotionClips(tl)[0] : undefined;
    const initialMs = resolveInitialEcoMotionPlayheadMs(store.nodes, firstLive, firstClip, 'forward');
    setEcoMotionPlaying(false);
    setEcoMotionTargetId(firstLive);
    if (firstClip !== undefined) setEcoMotionClipId(firstClip.id);
    setEcoMotionTrack('forward');
    setEcoMotionPlayheadMs(initialMs);
  }, [workspaceMode, ecoMotionTargetId, doc.nodes, availableEcoMotionTargets, store]);

  // Auto-switch EcoMotion Composition when clicking a different artboard (or a layer inside it)
  // directly on the canvas or in the Layers tree so users never have to switch manually in the dropdown.
  useEffect(() => {
    if (workspaceMode !== 'ecomotion' || selection.length === 0) return;
    if (ecoMotionGuardRef.current) return;
    const primarySel = selection[0];
    if (primarySel === undefined || doc.nodes[primarySel] === undefined) return;
    const owningBoard =
      artboardIdSet.has(primarySel)
        ? primarySel
        : artboardOwner(doc.nodes, primarySel, artboards);
    if (owningBoard === null) return;
    // When clicking a layer inside the currently active artboard composition, auto-switch
    // the active EcoMotion clip if that layer has its own Hover/Press/Auto clip!
    if (ecoMotionTargetId !== null) {
      let cur: NodeId | null = primarySel;
      let insideCurrent = false;
      while (cur !== null) {
        if (cur === ecoMotionTargetId) {
          insideCurrent = true;
          break;
        }
        cur = doc.nodes[cur]?.parent ?? null;
      }
      if (insideCurrent) {
        const compMotion = doc.nodes[ecoMotionTargetId]?.motion;
        if (compMotion !== undefined && primarySel !== ecoMotionTargetId) {
          const clips = getMotionClips(compMotion);
          const curClip = clips.find((c) => c.id === ecoMotionClipId) ?? clips[0];
          const curAnimatesSel =
            curClip !== undefined &&
            (curClip.hitTargetNodeId === primarySel ||
              (curClip.channelTracks ?? []).some((t) => t.nodeId === primarySel));
          if (!curAnimatesSel) {
            const matching = clips.filter(
              (c) =>
                clipHasAnimation(c) &&
                (c.hitTargetNodeId === primarySel ||
                  (c.channelTracks ?? []).some((t) => t.nodeId === primarySel)),
            );
            const preferred =
              matching.find((c) => c.trigger === 'hover') ??
              matching.find((c) => c.trigger === 'auto') ??
              matching.find((c) => c.trigger === 'click') ??
              matching[0];
            if (preferred !== undefined && preferred.id !== ecoMotionClipId) {
              const initialMs = resolveInitialEcoMotionPlayheadMs(
                doc.nodes,
                ecoMotionTargetId,
                preferred,
                'forward',
              );
              setEcoMotionPlaying(false);
              setEcoMotionClipId(preferred.id);
              setEcoMotionTrack('forward');
              setEcoMotionPlayheadMs(initialMs);
            }
          }
        }
        return;
      }
    }
    if (owningBoard === ecoMotionTargetId) return;
    const targetCandidate =
      doc.nodes[primarySel]?.motion !== undefined && primarySel !== owningBoard
        ? primarySel
        : owningBoard;
    if (targetCandidate === ecoMotionTargetId) return;
    setEcoMotionPlaying(false);
    if (store.nodes[targetCandidate]?.motion === undefined) {
      ecoMotionGuardRef.current = true;
      try {
        store.createChannelMotionTimeline(targetCandidate);
      } finally {
        ecoMotionGuardRef.current = false;
      }
    }
    const tl = store.nodes[targetCandidate]?.motion;
    const firstClip = tl !== undefined ? getMotionClips(tl)[0] : undefined;
    const initialMs = resolveInitialEcoMotionPlayheadMs(
      store.nodes,
      targetCandidate,
      firstClip,
      'forward',
    );
    setEcoMotionTargetId(targetCandidate);
    if (firstClip !== undefined) setEcoMotionClipId(firstClip.id);
    setEcoMotionTrack('forward');
    setEcoMotionPlayheadMs(initialMs);
  }, [workspaceMode, selection, ecoMotionTargetId, doc.nodes, artboards, artboardIdSet, store]);

  const handleWorkspaceModeChange = useCallback(
    (
      nextMode: 'design' | 'ecomotion' | 'ecoflow' | 'code',
      preferredTargetId?: NodeId | null,
      preferredClipId?: string,
    ) => {
      if (nextMode === 'ecoflow' || nextMode === 'code') {
        if (workspaceModeRef.current === 'ecomotion') {
          ecoMotionCameraRef.current = workspaceCameraRef.current;
        } else if (workspaceModeRef.current === 'design') {
          designCameraRef.current = workspaceCameraRef.current;
        }
        if (motionEditRef.current !== null) {
          restoreMotionRestingState(motionEditRef.current);
          setMotionPreviewMs(null);
          setMotionEdit(null);
        }
        setEcoMotionPlaying(false);
        setEcoMotionExportOpen(false);
        setWorkspaceMode(nextMode);
        return;
      }
      if (nextMode === 'design') {
        if (workspaceModeRef.current === 'ecomotion') {
          ecoMotionCameraRef.current = workspaceCameraRef.current;
          if (designCameraRef.current !== null) {
            setCamera(designCameraRef.current);
          }
        } else if (
          (workspaceModeRef.current === 'ecoflow' || workspaceModeRef.current === 'code') &&
          designCameraRef.current !== null
        ) {
          setCamera(designCameraRef.current);
        }
        setEcoMotionPlaying(false);
        setEcoMotionExportOpen(false);
        setWorkspaceMode('design');
        return;
      }
      if (workspaceModeRef.current === 'design') {
        designCameraRef.current = workspaceCameraRef.current;
        if (ecoMotionCameraRef.current !== null) {
          setCamera(ecoMotionCameraRef.current);
        }
      } else if (
        (workspaceModeRef.current === 'ecoflow' || workspaceModeRef.current === 'code') &&
        ecoMotionCameraRef.current !== null
      ) {
        setCamera(ecoMotionCameraRef.current);
      }
      if (motionEditRef.current !== null) {
        restoreMotionRestingState(motionEditRef.current);
        setMotionPreviewMs(null);
        setMotionEdit(null);
      }
      setInspectorTab('design');

      // Resolve target root: explicit -> owning motion node -> owning artboard/top-level frame -> first available target
      let resolvedTarget: NodeId | null =
        preferredTargetId !== undefined && preferredTargetId !== null && store.nodes[preferredTargetId] !== undefined
          ? preferredTargetId
          : null;
      if (resolvedTarget === null && selection.length > 0) {
        const firstSel = selection[0]!;
        if (store.nodes[firstSel] !== undefined) {
          const owningMotion = findOwningMotionNode(store.nodes, firstSel);
          if (owningMotion !== null) {
            resolvedTarget = owningMotion;
          } else {
            const owningAb = artboardOwner(store.nodes, firstSel, artboards);
            if (owningAb !== null) {
              resolvedTarget = owningAb;
            } else if (artboardIdSet.has(firstSel)) {
              resolvedTarget = firstSel;
            } else {
              // Walk up to top-level container child of rootId (handles non-artboard Frames drawn with Frame tool!)
              let cursor: NodeId | null = firstSel;
              let topAncestor: NodeId = firstSel;
              while (cursor !== null) {
                const n: SceneNode | undefined = store.nodes[cursor];
                if (n === undefined || n.parent === null) break;
                if (n.parent === store.rootId) {
                  topAncestor = cursor;
                  break;
                }
                cursor = n.parent;
              }
              resolvedTarget = store.nodes[topAncestor] !== undefined ? topAncestor : null;
            }
          }
        }
      }
      if (resolvedTarget === null && ecoMotionTargetIdRef.current !== null && store.nodes[ecoMotionTargetIdRef.current] !== undefined) {
        resolvedTarget = ecoMotionTargetIdRef.current;
      }
      if (resolvedTarget === null && artboards.length > 0) {
        resolvedTarget = artboards[0]!;
      }
      if (resolvedTarget === null && availableEcoMotionTargets.length > 0) {
        resolvedTarget = availableEcoMotionTargets[0]!.id;
      }

      if (resolvedTarget !== null) {
        const targetNode = store.nodes[resolvedTarget];
        if (targetNode !== undefined && targetNode.motion === undefined) {
          ecoMotionGuardRef.current = true;
          try {
            store.createChannelMotionTimeline(resolvedTarget);
          } finally {
            ecoMotionGuardRef.current = false;
          }
        }
        const tl = store.nodes[resolvedTarget]?.motion;
        let selectedClip: ReturnType<typeof getMotionClip> | undefined;
        if (tl !== undefined) {
          const allClips = getMotionClips(tl);
          const clip =
            preferredClipId !== undefined
              ? getMotionClip(tl, preferredClipId)
              : (allClips.find((c) => clipHasAnimation(c)) ?? allClips[0]!);
          selectedClip = clip;
          setEcoMotionClipId(clip.id);
        }
        const initialMs = resolveInitialEcoMotionPlayheadMs(
          store.nodes,
          resolvedTarget,
          selectedClip,
          'forward',
        );
        prevRestingNodesRef.current = store.nodes;
        setEcoMotionTargetId(resolvedTarget);
        setEcoMotionTrack('forward');
        setEcoMotionPlayheadMs(initialMs);
        setEcoMotionPlaying(false);
        setTool('select');
        setWorkspaceMode('ecomotion');
        return;
      }

      prevRestingNodesRef.current = store.nodes;
      setEcoMotionTargetId(resolvedTarget);
      setEcoMotionTrack('forward');
      setEcoMotionPlayheadMs(0);
      setEcoMotionPlaying(false);
      setTool('select');
      setWorkspaceMode('ecomotion');
    },
    [store, selection, artboards, artboardIdSet, availableEcoMotionTargets, restoreMotionRestingState],
  );

  const handleOpenEcoMotionBridge = useCallback(
    (nodeId: NodeId | null, preferredClipId?: string) => {
      if (nodeId === null) {
        handleWorkspaceModeChange('design');
        return;
      }
      handleWorkspaceModeChange('ecomotion', nodeId, preferredClipId);
    },
    [handleWorkspaceModeChange],
  );

  // Non-Destructive Property-Channel subscription for EcoMotion workspace:
  // 1) Already-animated channels ALWAYS update/insert keyframes cleanly at playhead (zero snap-back!).
  // 2) Un-animated channels stay pure Design unless Auto-Key is explicitly armed at playhead > 0ms.
  useEffect(() => {
    const ECOMOTION_SKIP_LABELS = new Set([
      'Set Channel Keyframe',
      'Delete Channel Keyframe',
      'Delete Channel Keyframes',
      'Update Channel Keyframe',
      'Toggle Channel Mute',
      'Delete Channel Track',
      'Clear Layer Animation',
      'Retime Channel Track',
      'Retime Channel Keyframes',
      'Auto-Key Record',
      'Restore Resting Design',
      'Add Keyframe Motion',
      'Create Keyframe Motion',
      'Initialize EcoMotion Timeline',
      'Remove Keyframe Motion',
      'Add Motion Clip',
      'Duplicate Motion Clip',
      'Remove Motion Clip',
      'Update Motion Settings',
      'Enable Custom Return Track',
      'Remove Custom Return Track',
      'Convert to vector',
      'Load document',
    ]);
    return store.subscribe((event) => {
      const prevResting = prevRestingNodesRef.current;
      const nextNodes = store.nodes;

      if (ecoMotionGuardRef.current || workspaceModeRef.current !== 'ecomotion') {
        prevRestingNodesRef.current = nextNodes;
        return;
      }
      const isUndoOrRedo = event.label.startsWith('Undo ') || event.label.startsWith('Redo ');
      const baseLabel = isUndoOrRedo ? event.label.replace(/^(Undo|Redo)\s+/, '') : event.label;
      if (isUndoOrRedo || ECOMOTION_SKIP_LABELS.has(baseLabel)) {
        prevRestingNodesRef.current = nextNodes;
        return;
      }

      const rootId = ecoMotionTargetIdRef.current;
      const autoKeyArmed = ecoMotionAutoKeyRef.current;
      if (rootId === null || nextNodes[rootId] === undefined) {
        prevRestingNodesRef.current = nextNodes;
        return;
      }

      let rootMotion = nextNodes[rootId]?.motion;
      let clipId = ecoMotionClipIdRef.current;
      if (rootMotion === undefined) {
        if (!autoKeyArmed) {
          prevRestingNodesRef.current = nextNodes;
          return;
        }
        // Auto-Key armed after deleting the final clip: auto-initialize a fresh timeline cleanly!
        ecoMotionGuardRef.current = true;
        try {
          rootMotion = store.createChannelMotionTimeline(rootId);
          const createdClip = getMotionClip(rootMotion);
          clipId = createdClip.id;
          ecoMotionClipIdRef.current = createdClip.id;
          setEcoMotionClipId(createdClip.id);
        } finally {
          ecoMotionGuardRef.current = false;
        }
      }

      const playheadMs = ecoMotionPlayheadMsRef.current;
      const trackKind = ecoMotionTrackRef.current;
      const activeClip = getMotionClip(rootMotion, clipId);
      const existingTracks = getClipChannelTracks(activeClip, trackKind) ?? [];

      // If Auto-Key is OFF and there are zero existing animated tracks, nothing needs keyframing.
      if (!autoKeyArmed && existingTracks.length === 0) {
        prevRestingNodesRef.current = store.nodes;
        return;
      }

      const animatedChannelsByNode = new Map<NodeId, Set<MotionPropertyChannel>>();
      for (const tr of existingTracks) {
        let set = animatedChannelsByNode.get(tr.nodeId);
        if (set === undefined) {
          set = new Set<MotionPropertyChannel>();
          animatedChannelsByNode.set(tr.nodeId, set);
        }
        set.add(tr.channel);
      }
      const subtree = new Set(descendantsOf(nextNodes, rootId, true));
      const prevRootMotion = prevResting[rootId]?.motion;
      const prevActiveClip =
        prevRootMotion !== undefined ? getMotionClip(prevRootMotion, clipId) : undefined;
      const prevEvalNodes =
        (playheadMs > 0 || trackKind === 'reverse') && prevActiveClip !== undefined
          ? evaluateMotionClipAtTime(prevResting, rootId, prevActiveClip, trackKind, playheadMs)
          : renderedNodesRef.current;

      const diffs: ChannelDiffEntry[] = [];
      const restorations: { readonly id: NodeId; readonly patch: NodePatch }[] = [];

      for (const id of event.affected) {
        if (!subtree.has(id)) continue;
        const prevNode = prevResting[id];
        const nextNode = nextNodes[id];
        if (prevNode === undefined || nextNode === undefined) continue;

        const plan = computeAutoKeyChannelPlan({
          prevNode,
          nextNode,
          prevRenderNode: prevEvalNodes[id],
          writtenFields: event.writtenFields?.[id],
          baseLabel,
          playheadMs,
          autoKeyArmed,
          animatedChannels: animatedChannelsByNode.get(id) ?? new Set<MotionPropertyChannel>(),
          track: trackKind,
        });

        if (plan.channelsToKey.length > 0) {
          diffs.push(...plan.channelsToKey);
        }
        if (plan.channelsToRestore.length > 0) {
          restorations.push({
            id,
            patch: buildRestingPatchForChannels(prevNode, nextNode, plan.channelsToRestore),
          });
        }
      }

      if (diffs.length > 0 || restorations.length > 0) {
        ecoMotionGuardRef.current = true;
        try {
          if (diffs.length > 0) {
            store.recordAutoKeyChannelDiffs(rootId, diffs, playheadMs, activeClip.id, trackKind);
          }
          for (const r of restorations) {
            store.update(r.id, r.patch, 'Restore Resting Design');
          }
        } finally {
          ecoMotionGuardRef.current = false;
        }
      }

      prevRestingNodesRef.current = store.nodes;
    });
  }, [store]);

  const ecoMotionSpeedRef = useRef(ecoMotionSpeed);
  ecoMotionSpeedRef.current = ecoMotionSpeed;

  // v68.1: Zero-React 60Hz playback rAF loop in EcoMotion mode.
  // Emits frame timestamps directly to MotionPlaybackClock (CanvasStage + Timeline + Graph
  // playhead lines + timecode ref) with ZERO React setState churn during continuous playback,
  // syncing back to React state only once on Pause or natural clip end.
  useEffect(() => {
    if (workspaceMode !== 'ecomotion' || !ecoMotionPlaying || ecoMotionActiveClip === undefined) {
      return;
    }
    const timeline = ecoMotionTargetId !== null ? doc.nodes[ecoMotionTargetId]?.motion : undefined;
    const allClips = timeline !== undefined ? getMotionClips(timeline) : [ecoMotionActiveClip];
    const duration = ecoMotionPlayAll
      ? Math.max(100, ...allClips.map((c) => clipDurationMs(c, ecoMotionTrack)))
      : Math.max(100, clipDurationMs(ecoMotionActiveClip, ecoMotionTrack));
    const workStart =
      !ecoMotionPlayAll && ecoMotionActiveClip.workArea !== undefined
        ? Math.max(0, Math.min(duration - 20, ecoMotionActiveClip.workArea.startMs))
        : 0;
    const workEnd =
      !ecoMotionPlayAll && ecoMotionActiveClip.workArea !== undefined
        ? Math.max(workStart + 20, Math.min(duration, ecoMotionActiveClip.workArea.endMs))
        : duration;
    const span = Math.max(20, workEnd - workStart);
    let rafId = 0;
    let lastTs = performance.now();
    let dir: 1 | -1 = 1;
    let currentMs =
      ecoMotionPlayheadMsRef.current < workStart || ecoMotionPlayheadMsRef.current >= workEnd
        ? workStart
        : ecoMotionPlayheadMsRef.current;

    motionPlaybackClock.emit(currentMs, true);

    const tick = (now: number) => {
      const dt = Math.min(64, Math.max(0, now - lastTs)) * ecoMotionSpeedRef.current;
      lastTs = now;
      currentMs += dt * dir;
      if (currentMs >= workEnd) {
        if (!ecoMotionPlayAll && ecoMotionActiveClip.mode === 'ping-pong') {
          currentMs = workEnd;
          dir = -1;
        } else if (
          ecoMotionPlayAll ||
          ecoMotionActiveClip.mode === 'loop' ||
          ecoMotionLoopPreview
        ) {
          currentMs = workStart + ((currentMs - workStart) % span);
        } else {
          ecoMotionPlayheadMsRef.current = workEnd;
          motionPlaybackClock.emit(workEnd, false);
          setEcoMotionPlayheadMs(workEnd);
          setEcoMotionPlaying(false);
          return;
        }
      } else if (currentMs <= workStart && dir === -1) {
        currentMs = workStart;
        dir = 1;
      }
      ecoMotionPlayheadMsRef.current = Math.round(currentMs);
      motionPlaybackClock.emit(currentMs, true);
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      if (motionPlaybackClock.isPlaying()) {
        const settledMs = Math.round(currentMs);
        ecoMotionPlayheadMsRef.current = settledMs;
        motionPlaybackClock.emit(settledMs, false);
        setEcoMotionPlayheadMs((prev) => (prev === settledMs ? prev : settledMs));
      }
    };
  }, [
    workspaceMode,
    ecoMotionPlaying,
    ecoMotionPlayAll,
    ecoMotionTargetId,
    ecoMotionActiveClip,
    ecoMotionTrack,
    ecoMotionLoopPreview,
    doc.nodes,
    motionPlaybackClock,
  ]);

  // v66.4: Exit Node Edit / inline text edit cleanly whenever live EcoMotion playback begins
  useEffect(() => {
    if (workspaceMode === 'ecomotion' && ecoMotionPlaying) {
      setMotionResetToken((n) => n + 1);
    }
  }, [workspaceMode, ecoMotionPlaying]);

  // Clamp playhead inside active clip bounds whenever clip duration shrinks or clip switches
  useEffect(() => {
    if (workspaceMode !== 'ecomotion' || ecoMotionActiveClip === undefined || ecoMotionPlayAll) {
      return;
    }
    const maxDur = clipDurationMs(ecoMotionActiveClip, ecoMotionTrack);
    if (ecoMotionPlayheadMs > maxDur) {
      setEcoMotionPlayheadMs(maxDur);
    }
  }, [
    workspaceMode,
    ecoMotionActiveClip,
    ecoMotionTrack,
    ecoMotionPlayAll,
    ecoMotionPlayheadMs,
  ]);

  const ecoMotionRenderOverride = useMemo<NodeMap | undefined>(() => {
    if (workspaceMode !== 'ecomotion' || ecoMotionTargetId === null || ecoMotionActiveClip === undefined) {
      return undefined;
    }
    const timeline = doc.nodes[ecoMotionTargetId]?.motion;
    if (ecoMotionPlayAll && timeline !== undefined) {
      return evaluateMotionCompositionAtTime(
        doc.nodes,
        ecoMotionTargetId,
        timeline,
        ecoMotionPlayheadMs,
        ecoMotionTrack,
      );
    }
    const chTracks = getClipChannelTracks(ecoMotionActiveClip, ecoMotionTrack);
    const presetBlks = getClipPresetBlocks(ecoMotionActiveClip, ecoMotionTrack) ?? [];
    const hasLayerBars =
      ecoMotionActiveClip.layerBars !== undefined &&
      Object.keys(ecoMotionActiveClip.layerBars).length > 0;
    // Pure channel-mode clip with zero authored channels, presets, or layer bars: show live Design untouched!
    if (chTracks !== undefined && chTracks.length === 0 && presetBlks.length === 0 && !hasLayerBars) {
      return undefined;
    }
    const hasChannels = clipUsesChannelTracks(ecoMotionActiveClip, ecoMotionTrack);
    if (!hasChannels && !hasLayerBars && ecoMotionPlayheadMs <= 0 && !ecoMotionPlaying) {
      return undefined;
    }
    return evaluateMotionClipAtTime(
      doc.nodes,
      ecoMotionTargetId,
      ecoMotionActiveClip,
      ecoMotionTrack,
      ecoMotionPlayheadMs,
    );
  }, [
    workspaceMode,
    ecoMotionTargetId,
    ecoMotionActiveClip,
    ecoMotionTrack,
    ecoMotionPlayheadMs,
    ecoMotionPlaying,
    ecoMotionPlayAll,
    doc.nodes,
  ]);

  const ecoMotionLiveEval = useMemo(
    () =>
      workspaceMode === 'ecomotion' && ecoMotionTargetId !== null
        ? {
            rootId: ecoMotionTargetId,
            clipId: ecoMotionClipId,
            track: ecoMotionTrack,
            timeMs: ecoMotionPlayheadMs,
            isPlaying: ecoMotionPlaying,
            playAll: ecoMotionPlayAll,
          }
        : undefined,
    [
      workspaceMode,
      ecoMotionTargetId,
      ecoMotionClipId,
      ecoMotionTrack,
      ecoMotionPlayheadMs,
      ecoMotionPlaying,
      ecoMotionPlayAll,
    ],
  );

  const ecoMotionPathOverlay = useMemo<readonly MotionPathOverlaySample[]>(() => {
    if (
      workspaceMode !== 'ecomotion' ||
      !ecoMotionShowPaths ||
      ecoMotionTargetId === null ||
      ecoMotionActiveClip === undefined
    ) {
      return [];
    }
    return sampleLayerMotionPaths(
      doc.nodes,
      ecoMotionTargetId,
      ecoMotionActiveClip,
      ecoMotionTrack,
      selection,
      30,
    );
  }, [
    workspaceMode,
    ecoMotionShowPaths,
    ecoMotionTargetId,
    ecoMotionActiveClip,
    ecoMotionTrack,
    doc.nodes,
    selection,
  ]);

  const handleDragMotionPathAnchor = useCallback(
    (
      nodeId: NodeId,
      timeMs: number,
      nextLocalX: number,
      nextLocalY: number,
      phase: 'start' | 'move' | 'end',
    ) => {
      if (ecoMotionTargetId === null || ecoMotionClipId === null) return;
      if (phase === 'start') {
        store.beginTransaction('Edit Motion Path');
        setEcoMotionPlayheadMs(timeMs);
        return;
      }
      if (phase === 'move') {
        store.upsertMotionChannelKeyframe(
          ecoMotionTargetId,
          {
            targetNodeId: nodeId,
            channel: 'x',
            timeMs,
            value: nextLocalX,
          },
          ecoMotionClipId,
          ecoMotionTrack,
        );
        store.upsertMotionChannelKeyframe(
          ecoMotionTargetId,
          {
            targetNodeId: nodeId,
            channel: 'y',
            timeMs,
            value: nextLocalY,
          },
          ecoMotionClipId,
          ecoMotionTrack,
        );
        return;
      }
      store.commitTransaction();
    },
    [ecoMotionTargetId, ecoMotionClipId, ecoMotionTrack, store],
  );

  const ecoMotionOnionGhosts = useMemo<readonly OnionSkinGhostBox[]>(() => {
    if (
      workspaceMode !== 'ecomotion' ||
      !ecoMotionShowOnion ||
      ecoMotionTargetId === null ||
      ecoMotionActiveClip === undefined
    ) {
      return [];
    }
    const chTracks = getClipChannelTracks(ecoMotionActiveClip, ecoMotionTrack) ?? [];
    if (chTracks.length === 0) return [];
    const animatedNodes = new Set<NodeId>(chTracks.filter((t) => !t.muted).map((t) => t.nodeId));
    if (animatedNodes.size === 0) return [];
    const dur = Math.max(50, clipDurationMs(ecoMotionActiveClip, ecoMotionTrack));
    const step = Math.max(30, Math.round(dur * 0.2));
    const probes: { readonly t: number; readonly kind: 'prev' | 'next' }[] = [];
    if (ecoMotionPlayheadMs > 5) {
      probes.push({ t: Math.max(0, ecoMotionPlayheadMs - step), kind: 'prev' });
    }
    if (ecoMotionPlayheadMs < dur - 5) {
      probes.push({ t: Math.min(dur, ecoMotionPlayheadMs + step), kind: 'next' });
    }
    const ghosts: OnionSkinGhostBox[] = [];
    for (const probe of probes) {
      const evalNodes = evaluateMotionClipAtTime(
        doc.nodes,
        ecoMotionTargetId,
        ecoMotionActiveClip,
        ecoMotionTrack,
        probe.t,
      );
      for (const nodeId of animatedNodes) {
        const n = evalNodes[nodeId];
        if (n === undefined) continue;
        const wm = worldMatrix(evalNodes, nodeId);
        ghosts.push({
          x: wm.e,
          y: wm.f,
          width: n.size.width,
          height: n.size.height,
          cornerRadius: n.cornerRadius,
          kind: probe.kind,
        });
      }
    }
    return ghosts;
  }, [
    workspaceMode,
    ecoMotionShowOnion,
    ecoMotionTargetId,
    ecoMotionActiveClip,
    ecoMotionTrack,
    ecoMotionPlayheadMs,
    doc.nodes,
  ]);

  renderedNodesRef.current = ecoMotionRenderOverride ?? doc.nodes;

  const motionRenderOverride = useMemo<NodeMap | undefined>(() => {
    if (workspaceMode === 'ecomotion') return ecoMotionRenderOverride;
    if (motionEdit === null || motionPreviewMs === null) return undefined;
    const target = doc.nodes[motionEdit.nodeId];
    const tl = target?.motion;
    if (tl === undefined) return undefined;
    const trackKfs = getMotionTrackKeyframes(tl, motionEdit.track, motionEdit.clipId);
    const shownKf = trackKfs.find((k) => k.id === motionEdit.keyframeId);
    return evaluateMotionAtTime(
      doc.nodes,
      motionEdit.nodeId,
      trackKfs,
      motionPreviewMs,
      tl.keyframes[0],
      shownKf,
    );
  }, [workspaceMode, ecoMotionRenderOverride, doc.nodes, motionEdit, motionPreviewMs]);

  const selectedArtboardInfo = useMemo<{ readonly id: NodeId; readonly name: string } | null>(() => {
    const focusId =
      selection[0] ?? (workspaceMode === 'ecomotion' ? ecoMotionTargetId : null) ?? null;
    if (focusId === null) return null;
    const boardId = findContainingArtboardId(doc.nodes, doc.rootId, focusId);
    if (boardId === null) return null;
    const board = doc.nodes[boardId];
    return board !== undefined && board.type === 'frame'
      ? { id: board.id, name: board.name }
      : null;
  }, [doc.nodes, doc.rootId, ecoMotionTargetId, selection, workspaceMode]);

  const presentStartResolution = useMemo(
    () =>
      resolvePresentStartArtboard(doc, {
        selectedArtboardId: selectedArtboardInfo?.id ?? null,
      }),
    [doc, selectedArtboardInfo],
  );

  const openPrototypePlayer = useCallback(
    (flowId?: string, explicitStartArtboardId?: NodeId | null) => {
      setEcoMotionPlaying(false);
      if (motionEditRef.current !== null) {
        restoreMotionRestingState(motionEditRef.current);
        setMotionPreviewMs(null);
        setMotionEdit(null);
      }
      setPlayerFlowId(flowId ?? null);
      if (flowId !== undefined) {
        setPlayerStartArtboardId(null);
      } else if (explicitStartArtboardId !== undefined) {
        setPlayerStartArtboardId(explicitStartArtboardId);
      } else {
        // Unified Project-Output-First Priority:
        // EcoFlow Present Output/Start -> Authored Prototype Flow -> Selected Artboard -> First Artboard.
        const currentDoc = store.document;
        const focusId =
          selection[0] ??
          (workspaceModeRef.current === 'ecomotion' ? ecoMotionTargetId : null) ??
          null;
        const selectedBoard =
          focusId !== null
            ? findContainingArtboardId(currentDoc.nodes, currentDoc.rootId, focusId)
            : null;
        const resolved = resolvePresentStartArtboard(currentDoc, {
          selectedArtboardId: selectedBoard,
        });
        setPlayerStartArtboardId(resolved.source === 'selected' ? resolved.artboardId : null);
      }
      setPlayerOpen(true);
    },
    [ecoMotionTargetId, restoreMotionRestingState, selection, store],
  );

  // Live Code workspace state shared between CodeWorkspace (CodeMirror 6) and EcoBot agent tools.
  const [codeFormat, setCodeFormat] = useState<CodegenFormat>('react-tailwind');
  const [codeOverridesByFormat, setCodeOverridesByFormat] = useState<
    Record<CodegenFormat, Record<string, string>>
  >({
    'react-tailwind': {},
    'html-css-js': {},
  });
  const [codeActiveFilePath, setCodeActiveFilePath] = useState<string | null>(null);

  const codeFormatRef = useRef<CodegenFormat>(codeFormat);
  const codeOverridesRef = useRef(codeOverridesByFormat);
  const codeActiveFilePathRef = useRef<string | null>(codeActiveFilePath);
  const projectFileNameRef = useRef<string>('EcoCore App');

  const handleChangeCodeFormat = useCallback((nextFmt: CodegenFormat) => {
    const nextFile = nextFmt === 'html-css-js' ? 'index.html' : 'src/App.tsx';
    codeFormatRef.current = nextFmt;
    codeActiveFilePathRef.current = nextFile;
    setCodeFormat(nextFmt);
    setCodeActiveFilePath(nextFile);
  }, []);

  const handleChangeCodeActiveFilePath = useCallback((path: string | null) => {
    codeActiveFilePathRef.current = path;
    setCodeActiveFilePath(path);
  }, []);

  const handleWriteCodeFile = useCallback(
    (path: string, content: string, options?: { readonly focusFile?: boolean }) => {
      const fmt = codeFormatRef.current;
      const prevMap = codeOverridesRef.current;
      const currentForFmt = prevMap[fmt];
      if (currentForFmt[path] !== content) {
        const nextMap = {
          ...prevMap,
          [fmt]: {
            ...currentForFmt,
            [path]: content,
          },
        };
        codeOverridesRef.current = nextMap;
        setCodeOverridesByFormat(nextMap);
      }
      if (options?.focusFile) {
        codeActiveFilePathRef.current = path;
        setCodeActiveFilePath(path);
      }
    },
    [],
  );

  const handleResetCodeFile = useCallback((path?: string) => {
    const fmt = codeFormatRef.current;
    const prevMap = codeOverridesRef.current;
    if (!path) {
      if (Object.keys(prevMap[fmt]).length === 0) return;
      const nextMap = { ...prevMap, [fmt]: {} };
      codeOverridesRef.current = nextMap;
      setCodeOverridesByFormat(nextMap);
      return;
    }
    if (!(path in prevMap[fmt])) return;
    const nextForFmt = { ...prevMap[fmt] };
    delete nextForFmt[path];
    const nextMap = { ...prevMap, [fmt]: nextForFmt };
    codeOverridesRef.current = nextMap;
    setCodeOverridesByFormat(nextMap);
  }, []);

  const handleSyncCodeToDesign = useCallback(
    async (options?: {
      readonly previewHtml?: string;
      readonly viewport?: { readonly width: number; readonly height: number };
      readonly mode?: 'sync' | 'new-artboard';
      readonly targetArtboardId?: NodeId | null;
      readonly artboardName?: string;
      readonly openDesignTab?: boolean;
    }): Promise<SyncToDesignResult | null> => {
      const fmt = codeFormatRef.current;
      const prevForFmt = codeOverridesRef.current[fmt];
      let previewHtml = options?.previewHtml;
      let scriptSource = Object.entries(prevForFmt)
        .filter(([filePath]) => /\.(tsx?|jsx?|m?js)$/i.test(filePath))
        .map(([, content]) => content)
        .join('\n');

      if (!previewHtml || !scriptSource) {
        const base = generateCodeProject(store.document, {
          format: fmt,
          projectName: projectFileNameRef.current.replace(/\.(studio|json|zip)$/i, '') || 'EcoCore App',
          targetNodeId: options?.targetArtboardId ?? null,
          resolveAssetUrl: (assetId) => store.assetStore.getObjectUrl(assetId) ?? undefined,
        });
        const merged = mergeCodeBundleWithOverrides(base, prevForFmt);
        if (!previewHtml) {
          previewHtml = merged.previewHtml;
        }
        if (!scriptSource) {
          scriptSource = merged.files
            .filter((f) => /\.(tsx?|jsx?|m?js)$/i.test(f.path))
            .map((f) => f.content)
            .join('\n');
        }
      }

      const targetBoardNode = options?.targetArtboardId
        ? store.document.nodes[options.targetArtboardId]
        : undefined;
      const viewport = options?.viewport ?? {
        width: Math.round(targetBoardNode?.size.width ?? 1440),
        height: Math.round(targetBoardNode?.size.height ?? 900),
      };

      const captured = await extractCapturedTreeFromPreviewHtml(previewHtml, viewport);
      if (!captured) return null;

      const result = applyCapturedTreeToDocument(store, captured, {
        mode: options?.mode ?? 'sync',
        ...(options?.targetArtboardId ? { targetArtboardId: options.targetArtboardId } : {}),
        ...(options?.artboardName ? { artboardName: options.artboardName } : {}),
        previewHtml,
        ...(scriptSource ? { scriptSource } : {}),
      });

      // Clear synced visual overrides (HTML/CSS/TSX) while preserving custom JS behavior scripts
      // (e.g. calculator math in script.js) so EcoCode live preview also stays interactive.
      const remainingOverrides: Record<string, string> = {};
      for (const [filePath, fileContent] of Object.entries(prevForFmt)) {
        if (/\.(m?js)$/i.test(filePath)) {
          remainingOverrides[filePath] = fileContent;
        }
      }
      if (Object.keys(prevForFmt).length !== Object.keys(remainingOverrides).length) {
        const nextOverrides = { ...codeOverridesRef.current, [fmt]: remainingOverrides };
        codeOverridesRef.current = nextOverrides;
        setCodeOverridesByFormat(nextOverrides);
      }
      setSelection([result.artboardId]);
      if (result.motionClipsCount > 0) {
        const syncedArtboardMotion = store.nodes[result.artboardId]?.motion;
        const firstAnimatedClip = syncedArtboardMotion
          ? (getMotionClips(syncedArtboardMotion).find((c) => clipHasAnimation(c)) ??
            getMotionClips(syncedArtboardMotion)[0])
          : undefined;
        setEcoMotionTargetId(result.artboardId);
        if (firstAnimatedClip !== undefined) {
          setEcoMotionClipId(firstAnimatedClip.id);
        }
        setEcoMotionTrack('forward');
        setEcoMotionPlayheadMs(
          resolveInitialEcoMotionPlayheadMs(
            store.nodes,
            result.artboardId,
            firstAnimatedClip,
            'forward',
          ),
        );
      }
      if (options?.openDesignTab) {
        handleWorkspaceModeChangeRef.current('design');
      }
      return result;
    },
    [store],
  );

  const handleSyncCodeToDesignRef = useRef(handleSyncCodeToDesign);
  handleSyncCodeToDesignRef.current = handleSyncCodeToDesign;

  // v70.1-P2: EcoBot workspace bridge, state store & orchestrator (default OFF).
  const selectionRef = useRef<readonly NodeId[]>(selection);
  selectionRef.current = selection;
  const playerOpenRef = useRef<boolean>(playerOpen);
  playerOpenRef.current = playerOpen;
  const handleWorkspaceModeChangeRef = useRef(handleWorkspaceModeChange);
  handleWorkspaceModeChangeRef.current = handleWorkspaceModeChange;
  const openPrototypePlayerRef = useRef(openPrototypePlayer);
  openPrototypePlayerRef.current = openPrototypePlayer;

  const ecoBotStateStoreRef = useRef<EcoBotStateStore | null>(null);
  if (ecoBotStateStoreRef.current === null) {
    ecoBotStateStoreRef.current = new EcoBotStateStore(ecoBotConfig);
  }
  const ecoBotServerProvidersRef = useRef<Map<string, boolean> | null>(null);
  const codeAssetDataUrlCacheRef = useRef<Map<string, string>>(new Map());
  const ecoBotOrchestratorRef = useRef<EcoBotOrchestrator | null>(null);
  if (ecoBotOrchestratorRef.current === null) {
    const bridge: EcoBotWorkspaceBridge = {
      getActiveTab: () => workspaceModeRef.current,
      setActiveTab: (tab) => handleWorkspaceModeChangeRef.current(tab),
      getSelectedNodeIds: () => selectionRef.current,
      setSelectedNodeIds: (ids) => setSelection([...ids]),
      isPresentOpen: () => playerOpenRef.current,
      openPresent: (artboardId) =>
        openPrototypePlayerRef.current(undefined, artboardId ?? undefined),
      closePresent: () => setPlayerOpen(false),
      captureArtboardSnapshot: async (artboardId): Promise<EcoBotImageAttachment | null> => {
        try {
          const currentArtboards = collectArtboardIds(store.nodes, store.rootId);
          const targetId = artboardId ?? currentArtboards[0] ?? null;
          if (targetId === null) return null;
          const region = resolveExportRegion(
            {
              nodes: store.nodes,
              rootId: store.rootId,
              artboards: currentArtboards,
              selection: [targetId],
            },
            'artboard',
          );
          const maxDim = Math.max(region.bounds.width, region.bounds.height, 1);
          const scale = Math.min(1, 960 / maxDim);
          const canvas = renderExportToCanvas({
            nodes: store.nodes,
            rootId: store.rootId,
            region,
            scale,
            transparent: false,
            background: '#0b0b11',
            variables: store.variables,
            resolveImageSource: (assetId) => store.assetStore.getObjectUrl(assetId),
            progressiveImageSurfaces: true,
          });
          if (canvas === null) return null;
          const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
          const prefix = 'data:image/jpeg;base64,';
          if (!dataUrl.startsWith(prefix)) return null;
          const boardName = store.nodes[targetId]?.name ?? 'Artboard';
          return {
            mimeType: 'image/jpeg',
            base64Data: dataUrl.slice(prefix.length),
            width: canvas.width,
            height: canvas.height,
            label: boardName,
          };
        } catch {
          return null;
        }
      },
      getCodeState: () => {
        const fmt = codeFormatRef.current;
        const base = generateCodeProject(store.document, {
          format: fmt,
          projectName: projectFileNameRef.current.replace(/\.(studio|json|zip)$/i, '') || 'EcoCore App',
          resolveAssetUrl: (assetId) =>
            codeAssetDataUrlCacheRef.current.get(assetId) ??
            store.assetStore.getObjectUrl(assetId) ??
            undefined,
        });
        const merged = mergeCodeBundleWithOverrides(base, codeOverridesRef.current[fmt]);
        return {
          format: fmt,
          activeFilePath: codeActiveFilePathRef.current ?? merged.files[0]?.path ?? null,
          modifiedCount: merged.modifiedCount,
          files: merged.files.map((f) => ({
            path: f.path,
            language: f.language,
            content: f.content,
            lineCount: f.lineCount,
            modified: f.modified,
            added: f.added,
          })),
        };
      },
      setCodeFormat: (fmt) => {
        handleChangeCodeFormat(fmt);
      },
      writeCodeFile: (path, content, options) => {
        handleWriteCodeFile(path, content, options);
      },
      resetCodeFiles: (path) => {
        handleResetCodeFile(path);
      },
      syncCodeToDesign: (options) => handleSyncCodeToDesignRef.current(options),
      isSmartBgModelCached: () => {
        try {
          return typeof window !== 'undefined' && window.localStorage.getItem('studio.smart-bg-model-cached.v1') === '1';
        } catch {
          return false;
        }
      },
      getProjectInfo: () => {
        const rawFileName = projectFileNameRef.current || `${store.document.name}.studio`;
        const cleanName = rawFileName.replace(/\.(studio|json|zip)$/i, '').trim() || store.document.name;
        return {
          name: cleanName,
          fileName: rawFileName,
          documentName: store.document.name,
          isDirty: store.isDirty,
          isDesktopApp: isTauriRuntime(),
        };
      },
      listRecentProjects: async () => {
        if (!isTauriRuntime()) return [];
        try {
          const items = await nativeProjectFileBridge.listRecentProjects();
          return items.map((item) => ({
            id: item.recordId,
            name: item.displayName,
            fileName: item.fileName,
            lastOpenedAt: item.lastOpenedAt,
            lastSavedAt: item.lastSavedAt,
            state: item.state,
          }));
        } catch {
          return [];
        }
      },
      exportProject: async (req) => {
        const currentDoc = store.document;
        const rawProjectName =
          projectFileNameRef.current.replace(/\.(studio|json|zip)$/i, '').trim() || currentDoc.name || 'export';
        const resolveImageSource = (assetId: string) =>
          codeAssetDataUrlCacheRef.current.get(assetId) ?? store.assetStore.getObjectUrl(assetId);
        const allArtboards = collectArtboardIds(currentDoc.nodes, currentDoc.rootId);
        const requestedBoardIds =
          req.artboardIds && req.artboardIds.length > 0
            ? req.artboardIds.filter((id) => currentDoc.nodes[id] !== undefined)
            : allArtboards;

        const payloads: { readonly bytes: Uint8Array; readonly mime: string; readonly fileName: string }[] = [];
        try {
          if (req.scope === 'frames-pdf') {
            const pdfPayload = await buildFramesToPdfPayload(
              {
                nodes: currentDoc.nodes,
                rootId: currentDoc.rootId,
                artboards: requestedBoardIds,
                selection: [...selectionRef.current],
              },
              requestedBoardIds,
              {
                fileName: sanitizeExportBase(req.fileName ?? rawProjectName),
                variables: currentDoc.variables,
                resolveImageSource,
                title: rawProjectName,
              },
            );
            payloads.push(pdfPayload);
          } else if (req.scope === 'selection') {
            const selIds = [...selectionRef.current];
            if (selIds.length === 0) {
              return { ok: false, mode: isTauriRuntime() ? 'native-folder' : 'browser-download', files: [], error: 'Nothing is currently selected to export.' };
            }
            const payload = await buildExportPayload(
              {
                nodes: currentDoc.nodes,
                rootId: currentDoc.rootId,
                artboards: allArtboards,
                selection: selIds,
              },
              {
                scope: 'selection',
                format: req.format,
                scale: req.scale,
                quality: req.quality,
                transparent: req.transparent,
                fileName: sanitizeExportBase(req.fileName ?? `${rawProjectName}-selection`),
              },
              {
                variables: currentDoc.variables,
                resolveImageSource,
                title: rawProjectName,
              },
            );
            payloads.push(payload);
          } else {
            const targets = requestedBoardIds;
            if (targets.length === 0) {
              return { ok: false, mode: isTauriRuntime() ? 'native-folder' : 'browser-download', files: [], error: 'No artboards found to export.' };
            }
            for (let i = 0; i < targets.length; i += 1) {
              const boardId = targets[i]!;
              const boardNode = currentDoc.nodes[boardId];
              const baseName =
                targets.length === 1 && req.fileName
                  ? sanitizeExportBase(req.fileName)
                  : req.fileName
                    ? `${sanitizeExportBase(req.fileName)}-${i + 1}`
                    : sanitizeExportBase(boardNode?.name || `${rawProjectName}-${i + 1}`);
              const payload = await buildExportPayload(
                {
                  nodes: currentDoc.nodes,
                  rootId: currentDoc.rootId,
                  artboards: allArtboards,
                  selection: [boardId],
                },
                {
                  scope: 'artboard',
                  format: req.format,
                  scale: req.scale,
                  quality: req.quality,
                  transparent: req.transparent,
                  fileName: baseName,
                },
                {
                  variables: currentDoc.variables,
                  resolveImageSource,
                  title: boardNode?.name ?? rawProjectName,
                },
              );
              payloads.push(payload);
            }
          }

          if (isTauriRuntime()) {
            const folder = req.outputDir
              ? await nativeExportBridge.beginFolder(req.outputDir)
              : await nativeExportBridge.pickFolder();
            if (folder === null) {
              return { ok: false, mode: 'native-folder', files: [], error: 'Export cancelled by user.' };
            }
            const written: { readonly fileName: string; readonly bytes: number; readonly format: 'png' | 'jpeg' | 'svg' | 'pdf' }[] = [];
            for (const payload of payloads) {
              const staged = await nativeExportBridge.stageFile(folder, payload.fileName);
              await nativeExportBridge.writeTarget(staged, payload.bytes);
              written.push({
                fileName: staged.fileName,
                bytes: payload.bytes.byteLength,
                format: req.format,
              });
            }
            return {
              ok: true,
              mode: 'native-folder',
              outputDir: req.outputDir ?? folder.fileName,
              files: written,
            };
          }

          const downloaded: { readonly fileName: string; readonly bytes: number; readonly format: 'png' | 'jpeg' | 'svg' | 'pdf' }[] = [];
          for (const payload of payloads) {
            const arrayBuf = payload.bytes.slice().buffer;
            downloadBlobFile(payload.fileName, new Blob([arrayBuf], { type: payload.mime }));
            downloaded.push({
              fileName: payload.fileName,
              bytes: payload.bytes.byteLength,
              format: req.format,
            });
          }
          return {
            ok: true,
            mode: 'browser-download',
            files: downloaded,
          };
        } catch (err) {
          return {
            ok: false,
            mode: isTauriRuntime() ? 'native-folder' : 'browser-download',
            files: [],
            error: formatInvokeError(err),
          };
        }
      },
      editImageLayer: async (req: EcoBotImageEditRequest): Promise<EcoBotImageEditResult> => {
        const target = store.nodes[req.nodeId];
        if (target === undefined || target.type !== 'image') {
          return { ok: false, error: 'Target layer is missing or not an image.' };
        }
        if (target.locked === true) {
          return { ok: false, error: `Image layer "${target.name}" is locked.` };
        }
        let blob: Blob | null = null;
        let mime = target.assetMetadata?.mime ?? 'image/png';
        try {
          if (target.assetId !== undefined && store.assetStore.has(target.assetId)) {
            blob = await store.assetStore.getSource(target.assetId);
            mime = blob?.type || mime;
          } else if (typeof target.src === 'string' && target.src.length > 0) {
            const res = await fetch(target.src);
            blob = await res.blob();
            mime = blob.type || mime;
          }
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'Failed to load image source.',
          };
        }
        if (blob === null) {
          return { ok: false, error: 'Image source data is unavailable.' };
        }

        const [{ drawOrientedImage, renderEditedImageBlob }, smartModule] = await Promise.all([
          import('./image-editor-render'),
          req.useSmartBg ? import('./smart-bg-removal') : Promise.resolve(null),
        ]);

        const url = URL.createObjectURL(blob);
        let oldWidth = target.assetMetadata?.width ?? Math.max(1, Math.round(target.size.width));
        let oldHeight = target.assetMetadata?.height ?? Math.max(1, Math.round(target.size.height));
        let finalState = req.state;
        let appliedAdjustments = req.state.adjustments;

        try {
          const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error('Failed to decode source image.'));
            el.src = url;
          });
          oldWidth = img.naturalWidth || img.width || oldWidth;
          oldHeight = img.naturalHeight || img.height || oldHeight;

          // Compute centered aspect-ratio crop on real oriented dimensions when requested
          if (req.aspectRatio !== undefined && req.aspectRatio !== 'free' && isFullCrop(finalState.crop)) {
            const preset = CROP_ASPECT_PRESETS.find((p) => p.id === req.aspectRatio);
            if (preset && preset.ratio !== null) {
              const oriented = computeOrientedDimensions(oldWidth, oldHeight, finalState.rotate);
              const nextCrop = computeCropRectForAspect(
                oriented.width,
                oriented.height,
                preset.ratio,
              );
              finalState = { ...finalState, crop: clampNormalizedRect(nextCrop) };
            }
          }

          // Run scene-aware Auto Lighting v2 on a fast max-768px oriented/cropped proxy
          if (req.autoAdjust) {
            const maxDim = Math.max(oldWidth, oldHeight, 1);
            const scale = Math.min(1, 768 / maxDim);
            const pw = Math.max(1, Math.round(oldWidth * scale));
            const ph = Math.max(1, Math.round(oldHeight * scale));
            const orientedCanvas = document.createElement('canvas');
            const cropCanvas = document.createElement('canvas');
            try {
              const oriented = drawOrientedImage(img, pw, ph, finalState, orientedCanvas);
              const sx = Math.floor(finalState.crop.x * oriented.width);
              const sy = Math.floor(finalState.crop.y * oriented.height);
              const sw = Math.max(1, Math.round(finalState.crop.width * oriented.width));
              const sh = Math.max(1, Math.round(finalState.crop.height * oriented.height));
              cropCanvas.width = sw;
              cropCanvas.height = sh;
              const ctx = cropCanvas.getContext('2d', { willReadFrequently: true });
              if (ctx !== null) {
                ctx.drawImage(orientedCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
                const imgData = ctx.getImageData(0, 0, sw, sh);
                const autoAdj = computeAutoAdjustments(imgData.data, sw, sh);
                appliedAdjustments = req.adjustmentOverrides
                  ? { ...autoAdj, ...req.adjustmentOverrides }
                  : autoAdj;
                finalState = { ...finalState, adjustments: appliedAdjustments };
              }
            } finally {
              orientedCanvas.width = 0;
              orientedCanvas.height = 0;
              cropCanvas.width = 0;
              cropCanvas.height = 0;
            }
          }
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'Failed to analyze image.',
          };
        } finally {
          URL.revokeObjectURL(url);
        }

        let smartMaskBlob: Blob | null = null;
        if (req.useSmartBg && smartModule !== null) {
          try {
            smartMaskBlob = await smartModule.runSmartBackgroundRemoval(
              blob,
              req.onProgress
                ? (p) => {
                    req.onProgress?.({
                      phase: p.phase,
                      percent: p.percent,
                    });
                  }
                : undefined,
              req.signal,
            );
          } catch (err) {
            if (req.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
              return {
                ok: false,
                error: 'Smart Subject background removal was cancelled.',
              };
            }
            const rawMsg =
              err instanceof Error
                ? err.message || err.name
                : typeof err === 'string' && err.trim().length > 0
                  ? err.trim()
                  : 'Unknown error';
            const lower = rawMsg.toLowerCase();
            const isBrowserOffline =
              typeof navigator !== 'undefined' && navigator.onLine === false;
            const isNetworkError =
              lower.includes('failed to fetch') ||
              lower.includes('networkerror') ||
              lower.includes('network error') ||
              lower.includes('load failed') ||
              lower.includes('err_internet') ||
              lower.includes('err_name_not_resolved') ||
              lower.includes('err_connection') ||
              lower.includes('econn') ||
              lower.includes('cors');
            const isTimeout = lower.includes('timed out') || lower.includes('stalled');

            let errorText: string;
            if (isBrowserOffline) {
              const cachedOnDisk = await smartModule.hasPersistedSmartBgAssets().catch(() => false);
              errorText = cachedOnDisk
                ? `Smart Subject failed while loading offline cached resources (${rawMsg}). Retry once or switch to engine: "color".`
                : 'Smart Subject model files are not yet saved in persistent offline cache on this device. Reconnect once to save them permanently for offline use, or ask to use engine: "color".';
            } else if (isTimeout) {
              errorText = `Smart Subject timed out: ${rawMsg} Retry once more or use engine: "color".`;
            } else if (isNetworkError) {
              errorText = `Smart Subject failed to fetch model/resources (${rawMsg}). Check proxy/firewall access or retry with engine: "color".`;
            } else {
              errorText = `Smart Subject background removal failed: ${rawMsg}`;
            }
            return {
              ok: false,
              error: errorText,
            };
          }
        }

        let trimmedToSubject = false;
        if (req.trimTransparent) {
          const trimUrl = URL.createObjectURL(blob);
          const orientedCanvas = document.createElement('canvas');
          try {
            const img = await new Promise<HTMLImageElement>((resolve, reject) => {
              const el = new Image();
              el.onload = () => resolve(el);
              el.onerror = () => reject(new Error('Failed to decode image for subject trim.'));
              el.src = trimUrl;
            });
            const srcW = img.naturalWidth || img.width || oldWidth;
            const srcH = img.naturalHeight || img.height || oldHeight;
            const maxDim = Math.max(srcW, srcH, 1);
            const scale = Math.min(1, 1536 / maxDim);
            const pw = Math.max(1, Math.round(srcW * scale));
            const ph = Math.max(1, Math.round(srcH * scale));
            const oriented = drawOrientedImage(img, pw, ph, finalState, orientedCanvas);
            const ctx = orientedCanvas.getContext('2d', { willReadFrequently: true });
            if (ctx !== null) {
              if (smartMaskBlob !== null) {
                const maskUrl = URL.createObjectURL(smartMaskBlob);
                try {
                  const maskImg = await new Promise<HTMLImageElement>((resolve, reject) => {
                    const el = new Image();
                    el.onload = () => resolve(el);
                    el.onerror = () => reject(new Error('Failed to decode mask for trim.'));
                    el.src = maskUrl;
                  });
                  const maskCanvas = document.createElement('canvas');
                  try {
                    drawOrientedImage(maskImg, pw, ph, finalState, maskCanvas);
                    const maskCtx = maskCanvas.getContext('2d', { willReadFrequently: true });
                    if (maskCtx !== null) {
                      const maskData = maskCtx.getImageData(0, 0, oriented.width, oriented.height);
                      const bbox = computeAlphaBoundingBox(
                        maskData.data,
                        oriented.width,
                        oriented.height,
                        16,
                        req.trimPaddingPercent ?? 2,
                      );
                      if (bbox !== null) {
                        finalState = { ...finalState, crop: bbox };
                        trimmedToSubject = true;
                      }
                    }
                  } finally {
                    maskCanvas.width = 0;
                    maskCanvas.height = 0;
                  }
                } finally {
                  URL.revokeObjectURL(maskUrl);
                }
              } else {
                const imgData = ctx.getImageData(0, 0, oriented.width, oriented.height);
                const bbox = computeAlphaBoundingBox(
                  imgData.data,
                  oriented.width,
                  oriented.height,
                  16,
                  req.trimPaddingPercent ?? 2,
                );
                if (bbox !== null) {
                  finalState = { ...finalState, crop: bbox };
                  trimmedToSubject = true;
                }
              }
            }
          } catch (err) {
            return {
              ok: false,
              error: err instanceof Error ? err.message : 'Failed to compute subject bounding box.',
            };
          } finally {
            orientedCanvas.width = 0;
            orientedCanvas.height = 0;
            URL.revokeObjectURL(trimUrl);
          }
        }

        const fmt = resolveOutputFormat(mime, finalState, req.outputFormat);
        const quality = fmt.format === 'jpeg' ? 0.92 : 0.94;
        let rendered: { blob: Blob; width: number; height: number };
        try {
          rendered = await renderEditedImageBlob(blob, finalState, fmt.mime, quality, smartMaskBlob);
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'Failed to render edited image.',
          };
        }

        const registered = await store.assetStore.register(rendered.blob, {
          mime: fmt.mime,
          width: rendered.width,
          height: rendered.height,
        });
        const liveTarget = store.nodes[req.nodeId];
        if (liveTarget === undefined || liveTarget.type !== 'image') {
          return { ok: false, error: 'Image layer was removed while editing.' };
        }
        const nextSize = computeDisplayDimensionsForCrop(
          liveTarget.size.width,
          liveTarget.size.height,
          oldWidth || rendered.width,
          oldHeight || rendered.height,
          rendered.width,
          rendered.height,
        );
        store.update(
          liveTarget.id,
          {
            assetId: registered.assetId,
            assetMetadata: {
              mime: registered.mime,
              byteLength: registered.byteLength,
              width: registered.width,
              height: registered.height,
            },
            ...(liveTarget.src !== undefined ? { src: undefined } : {}),
            size: nextSize,
          },
          req.label,
        );
        setSelection([liveTarget.id]);
        return {
          ok: true,
          nodeId: liveTarget.id,
          width: rendered.width,
          height: rendered.height,
          oldWidth,
          oldHeight,
          mime: registered.mime,
          format: fmt.format,
          byteLength: registered.byteLength,
          trimmedToSubject,
          appliedAdjustments,
        };
      },
      hasAsset: (assetId) => store.assetStore.has(assetId),
      renderCodeAsset: async (req) => {
        try {
          const rendered = await renderCodeAssetToPng(req);
          const registered = await store.assetStore.register(rendered.blob, {
            mime: rendered.mime,
            width: rendered.width,
            height: rendered.height,
          });
          const addedEntries = store.addToLibrary(
            [
              {
                assetId: registered.assetId,
                name: req.name,
                mime: registered.mime,
                width: registered.width,
                height: registered.height,
                byteLength: registered.byteLength,
              },
            ],
            'EcoBot: Add rendered asset',
          );
          return {
            ok: true,
            assetId: registered.assetId,
            name: req.name,
            mime: registered.mime,
            width: registered.width,
            height: registered.height,
            byteLength: registered.byteLength,
            addedToLibrary: addedEntries.length > 0,
          };
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'Failed to render code asset.',
          };
        }
      },
    };
    ecoBotOrchestratorRef.current = new EcoBotOrchestrator({
      store,
      stateStore: ecoBotStateStoreRef.current,
      provider: new HttpProxyEcoBotProvider('/api/ecobot/turn', (provider, connectionId) =>
        readEcoBotConnectionApiKey(connectionId, provider as EcoBotProviderId),
      ),
      bridge,
      checkReady: (config) => {
        if (isDirectLocalProvider(config.provider, config.customBaseUrl)) {
          return null;
        }
        const preset = getEcoBotProviderPreset(config.provider);
        const sessionKey = readEcoBotConnectionApiKey(config.activeConnectionId, config.provider);
        const serverConfigured = ecoBotServerProvidersRef.current?.get(config.provider);
        if (config.provider === 'custom') {
          const hasUrl = (config.customBaseUrl ?? '').trim().length > 0;
          if (!hasUrl && serverConfigured === false) {
            return 'No server URL is configured for Custom OpenAI-Compatible. Open EcoBot Settings to set a URL or connect LM Studio / Ollama.';
          }
          return null;
        }
        if (sessionKey.length === 0 && (serverConfigured === false || shouldUseDirectDesktopEcoBot())) {
          return `${preset.label} is not configured yet. Add an API key in EcoBot Settings, or connect a local model (LM Studio / Ollama) with no key required.`;
        }
        return null;
      },
    });
  }

  useEffect(() => {
    if (!ecoBotConfig.enabled || shouldUseDirectDesktopEcoBot()) return;
    let active = true;
    void fetch('/api/ecobot/status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { providers?: readonly { id?: string; configured?: boolean }[] } | null) => {
        if (!active || data === null || !Array.isArray(data.providers)) return;
        const map = new Map<string, boolean>();
        for (const item of data.providers) {
          if (typeof item.id === 'string') {
            map.set(item.id, Boolean(item.configured));
          }
        }
        ecoBotServerProvidersRef.current = map;
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [ecoBotConfig.enabled]);

  const [ecoBotSessions, setEcoBotSessions] = useState<EcoBotChatSession[]>(() =>
    loadEcoBotSessions(),
  );
  const [activeEcoBotSessionId, setActiveEcoBotSessionId] = useState<string>(() =>
    createEcoBotSessionId(),
  );
  const activeEcoBotSessionIdRef = useRef(activeEcoBotSessionId);
  activeEcoBotSessionIdRef.current = activeEcoBotSessionId;

  useEffect(() => {
    const stateStore = ecoBotStateStoreRef.current!;
    const initial = stateStore.getSnapshot();
    let prevBusy = initial.activeTurnId !== null;
    let prevMsgCount = initial.messages.length;
    let prevLastMsgId =
      initial.messages.length > 0 ? initial.messages[initial.messages.length - 1]!.id : null;
    let prevPendingApprovalId = initial.pendingApproval?.id ?? null;
    let prevMutatedTurnId = initial.lastMutatedTurnId;

    const unsubscribe = stateStore.subscribe((snap) => {
      const nowBusy = snap.activeTurnId !== null;
      const wasBusy = prevBusy;
      const notificationPayload = resolveEcoBotBackgroundNotification(
        {
          busy: wasBusy,
          msgCount: prevMsgCount,
          lastMsgId: prevLastMsgId,
          pendingApprovalId: prevPendingApprovalId,
        },
        snap,
        appIconUrl,
      );
      if (notificationPayload !== null) {
        sendDesktopNotification(notificationPayload);
      }
      prevPendingApprovalId = snap.pendingApproval?.id ?? null;
      prevLastMsgId =
        snap.messages.length > 0 ? snap.messages[snap.messages.length - 1]!.id : null;
      if (nowBusy !== prevBusy) {
        prevBusy = nowBusy;
      }
      // Persist conversation only when a turn settles or settled state changes
      if (
        !nowBusy &&
        snap.messages.length > 0 &&
        (wasBusy || snap.messages.length !== prevMsgCount || snap.lastMutatedTurnId !== prevMutatedTurnId)
      ) {
        prevMsgCount = snap.messages.length;
        prevMutatedTurnId = snap.lastMutatedTurnId;
        const orchestrator = ecoBotOrchestratorRef.current;
        const sessionId = activeEcoBotSessionIdRef.current;
        const now = Date.now();
        const updatedSession: EcoBotChatSession = {
          id: sessionId,
          title: deriveEcoBotSessionTitle(snap.messages),
          createdAt: now,
          updatedAt: now,
          messages: snap.messages,
          activities: snap.activities,
          modelHistory: orchestrator?.getModelHistory() ?? [],
          lastMutatedTurnId: snap.lastMutatedTurnId,
        };
        setEcoBotSessions((prev) => {
          const next = upsertEcoBotSession(prev, updatedSession);
          saveEcoBotSessions(next);
          return next;
        });
      } else if (!nowBusy && snap.messages.length === 0) {
        prevMsgCount = 0;
        prevMutatedTurnId = null;
      }
    });
    return unsubscribe;
  }, []);

  const ecoBotSessionSummaries = useMemo(
    () => toEcoBotSessionSummaries(ecoBotSessions),
    [ecoBotSessions],
  );

  const handleEcoBotNewChat = useCallback(() => {
    const orchestrator = ecoBotOrchestratorRef.current;
    const stateStore = ecoBotStateStoreRef.current;
    if (orchestrator === null || stateStore === null) return;
    const snap = stateStore.getSnapshot();
    if (snap.activeTurnId !== null) return;
    if (snap.messages.length > 0) {
      const now = Date.now();
      const saved: EcoBotChatSession = {
        id: activeEcoBotSessionIdRef.current,
        title: deriveEcoBotSessionTitle(snap.messages),
        createdAt: now,
        updatedAt: now,
        messages: snap.messages,
        activities: snap.activities,
        modelHistory: orchestrator.getModelHistory(),
        lastMutatedTurnId: snap.lastMutatedTurnId,
      };
      setEcoBotSessions((prev) => {
        const next = upsertEcoBotSession(prev, saved);
        saveEcoBotSessions(next);
        return next;
      });
    }
    const nextId = createEcoBotSessionId();
    activeEcoBotSessionIdRef.current = nextId;
    setActiveEcoBotSessionId(nextId);
    orchestrator.resetConversation();
  }, []);

  const handleEcoBotSelectSession = useCallback(
    (sessionId: string) => {
      const orchestrator = ecoBotOrchestratorRef.current;
      const stateStore = ecoBotStateStoreRef.current;
      if (orchestrator === null || stateStore === null) return;
      if (stateStore.getSnapshot().activeTurnId !== null) return;
      const target = ecoBotSessions.find((s) => s.id === sessionId);
      if (target === undefined) return;
      activeEcoBotSessionIdRef.current = target.id;
      setActiveEcoBotSessionId(target.id);
      orchestrator.loadConversation({
        messages: target.messages,
        activities: target.activities,
        modelHistory: target.modelHistory,
        lastMutatedTurnId: target.lastMutatedTurnId,
      });
    },
    [ecoBotSessions],
  );

  const handleEcoBotDeleteSession = useCallback((sessionId: string) => {
    const orchestrator = ecoBotOrchestratorRef.current;
    const stateStore = ecoBotStateStoreRef.current;
    if (stateStore?.getSnapshot().activeTurnId !== null && sessionId === activeEcoBotSessionIdRef.current) {
      return;
    }
    setEcoBotSessions((prev) => {
      const next = deleteEcoBotSession(prev, sessionId);
      saveEcoBotSessions(next);
      return next;
    });
    if (sessionId === activeEcoBotSessionIdRef.current) {
      const freshId = createEcoBotSessionId();
      activeEcoBotSessionIdRef.current = freshId;
      setActiveEcoBotSessionId(freshId);
      orchestrator?.resetConversation();
    }
  }, []);

  useEffect(() => {
    const stateStore = ecoBotStateStoreRef.current!;
    stateStore.updateConfig(ecoBotConfig);
    const wasEnabled = prevEcoBotEnabledRef.current;
    prevEcoBotEnabledRef.current = ecoBotConfig.enabled;
    if (!ecoBotConfig.enabled) {
      ecoBotOrchestratorRef.current?.stopActiveTurn();
      setEcoBotHudMode('peeking');
    } else if (!wasEnabled) {
      setEcoBotHudMode('composer');
    }
  }, [ecoBotConfig]);

  const ecoBotSelectedNames = useMemo(
    () =>
      selection
        .map((id) => doc.nodes[id]?.name)
        .filter((name): name is string => typeof name === 'string' && name.length > 0),
    [doc.nodes, selection],
  );

  const handleToggleEcoBotHud = useCallback(() => {
    if (!ecoBotConfig.enabled) {
      openSettingsSection('ecobot');
      return;
    }
    const snap = ecoBotStateStoreRef.current?.getSnapshot();
    const hasMessagesOrRunning =
      snap !== undefined && (snap.messages.length > 0 || snap.activeTurnId !== null);
    setEcoBotHudMode((prev) => resolveTopBarEcoBotTransition(prev, hasMessagesOrRunning));
  }, [ecoBotConfig.enabled, openSettingsSection]);

  const buildEcoBotContextNote = useCallback(
    (includeContext: boolean): string | undefined =>
      includeContext
        ? `[Workspace Context: tab=${workspaceModeRef.current}, artboards=${artboards.length}, selected=${
            ecoBotSelectedNames.length > 0 ? ecoBotSelectedNames.join(', ') : 'none'
          }]`
        : undefined,
    [artboards.length, ecoBotSelectedNames],
  );

  const handleEcoBotSend = useCallback(
    (prompt: string, includeContext: boolean) => {
      const orchestrator = ecoBotOrchestratorRef.current;
      if (orchestrator === null) return;
      requestDesktopNotificationPermission();
      void orchestrator.sendUserMessage(prompt, undefined, buildEcoBotContextNote(includeContext));
    },
    [buildEcoBotContextNote],
  );

  const handleEcoBotEdit = useCallback(
    (messageId: string, newPrompt: string, includeContext: boolean) => {
      const orchestrator = ecoBotOrchestratorRef.current;
      if (orchestrator === null) return;
      requestDesktopNotificationPermission();
      void orchestrator.editAndResendMessage(
        messageId,
        newPrompt,
        buildEcoBotContextNote(includeContext),
      );
    },
    [buildEcoBotContextNote],
  );

  const handleEcoBotRetry = useCallback(
    (turnId: string, includeContext: boolean) => {
      const orchestrator = ecoBotOrchestratorRef.current;
      if (orchestrator === null) return;
      requestDesktopNotificationPermission();
      void orchestrator.retryTurn(turnId, buildEcoBotContextNote(includeContext));
    },
    [buildEcoBotContextNote],
  );

  const handleEcoBotComposerFocus = useCallback((focused: boolean) => {
    const stateStore = ecoBotStateStoreRef.current;
    if (stateStore === null) return;
    const snap = stateStore.getSnapshot();
    if (!snap.config.enabled || snap.activeTurnId !== null) return;
    stateStore.setMood(focused ? 'listening' : 'idle');
  }, []);

  const handleLoadCodeAssetDataUrl = useCallback(
    async (assetId: string): Promise<string | null> => {
      const cached = codeAssetDataUrlCacheRef.current.get(assetId);
      if (cached) return cached;
      const blob = await store.assetStore.materializedSource(assetId);
      if (!blob) return null;
      const dataUrl = await new Promise<string | null>((resolve) => {
        if (typeof FileReader === 'undefined') {
          resolve(null);
          return;
        }
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      });
      if (dataUrl && dataUrl.startsWith('data:')) {
        codeAssetDataUrlCacheRef.current.set(assetId, dataUrl);
        return dataUrl;
      }
      return null;
    },
    [store],
  );

  const handleResolveCodeAssetUrl = useCallback(
    (assetId: string) =>
      codeAssetDataUrlCacheRef.current.get(assetId) ??
      store.assetStore.getObjectUrl(assetId) ??
      undefined,
    [store],
  );

  const handleResetAllCodeFiles = useCallback(() => {
    handleResetCodeFile(undefined);
  }, [handleResetCodeFile]);

  const handleBackToDesign = useCallback(() => {
    handleWorkspaceModeChange('design');
  }, [handleWorkspaceModeChange]);

  const handleOpenEcoMotionFromFlow = useCallback(
    (targetId?: NodeId, clipId?: string) => {
      handleWorkspaceModeChange('ecomotion', targetId ?? null, clipId);
    },
    [handleWorkspaceModeChange],
  );

  const handlePresentFromFlow = useCallback(() => {
    openPrototypePlayer(undefined, null);
  }, [openPrototypePlayer]);

  const handleSelectWorkspaceMode = useCallback(
    (mode: 'design' | 'ecomotion' | 'ecoflow' | 'code') => {
      handleWorkspaceModeChange(mode);
    },
    [handleWorkspaceModeChange],
  );

  const handleOpenEcoBotSettings = useCallback(() => {
    openSettingsSection('ecobot');
  }, [openSettingsSection]);

  const handleStopEcoBot = useCallback(() => {
    ecoBotOrchestratorRef.current?.stopActiveTurn();
  }, []);

  const handleRevertLastTurn = useCallback(() => {
    ecoBotOrchestratorRef.current?.revertLastTurn();
  }, []);

  const handleResolveEcoBotApproval = useCallback((approved: boolean) => {
    ecoBotOrchestratorRef.current?.resolvePendingApproval(approved);
  }, []);

  const ecoBotContextInfo = useMemo(
    () => ({
      activeTab: workspaceMode,
      selectedNames: ecoBotSelectedNames,
      artboardCount: artboards.length,
    }),
    [workspaceMode, ecoBotSelectedNames, artboards.length],
  );
  const [hasClipboard, setHasClipboard] = useState(false);
  const [notice, setNotice] = useState<AppNotice | null>(initialNotice);
  // Dot-matrix overlay for user-initiated saves (menu, Ctrl+S, close flow).
  // Background autosave stays silent — a full-screen overlay every interval
  // would be hostile; the recovery system already covers it.
  const [saveBusy, setSaveBusy] = useState(false);
  const saveStartedAtRef = useRef(0);
  /**
   * v50.1: streaming byte progress for the save overlay. A first save of a
   * large project (say 160 imported images) is a full container write and
   * legitimately takes a while — showing "45% (320 / 710 MB)" turns that
   * from a hung-looking save into a predictable transfer. Null when the save
   * is too small to bother or the path cannot report progress.
   */
  const [saveProgress, setSaveProgress] = useState<{ done: number; total: number } | null>(null);
  const saveProgressTotalRef = useRef(0);

  /**
   * v50.1: the progress sink handed to `saveProjectWrite`. The writer emits
   * after every segment (each asset is two segments); state updates land on
   * the overlay's own render. Defined here so both save flows (Save and
   * Save-As, declared below) can pass it into the writer.
   */
  const handleSaveProgress = useCallback((progress: { bytesDone: number; bytesTotal: number }) => {
    saveProgressTotalRef.current = progress.bytesTotal;
    setSaveProgress({ done: progress.bytesDone, total: progress.bytesTotal });
  }, []);

  /**
   * v50.1: the overlay's second line — "47% — 334 MB / 710 MB". Hidden for
   * small saves (they finish before it could ever be read) so quick saves
   * keep the clean spinner-only look.
   */
  const saveProgressDetail = useMemo(() => {
    if (saveProgress === null || saveProgress.total < 2 * 1024 * 1024) return null;
    const ratio = saveProgress.total > 0 ? saveProgress.done / saveProgress.total : 0;
    const percent = Math.min(100, Math.max(0, Math.round(ratio * 100)));
    return `${percent}% — ${formatSaveBytes(saveProgress.done)} / ${formatSaveBytes(saveProgress.total)}`;
  }, [saveProgress]);
  /**
   * v49: the in-editor Open (File ▸ Open / Ctrl+O) reads a potentially huge
   * container (hundreds of MB), so it gets the same perceptible overlay the
   * Save flow has. The launcher's Open already has its own (`opening`).
   */
  const [openBusy, setOpenBusy] = useState<string | null>(null);
  const openStartedAtRef = useRef(0);
  // v51.3: the open path's counterpart of the save-path SaveTrace — created
  // per openWithOverlay call and recorded from the native read task and the
  // mount task, so an open-time regression ships with numbers attached.
  const openTraceRef = useRef<OpenTrace | null>(null);
  const openTraceBegin = useCallback((stage: OpenTraceStage): void => {
    openTraceRef.current?.begin(stage);
  }, []);
  const openTraceEnd = useCallback((stage: OpenTraceStage): void => {
    openTraceRef.current?.end(stage);
  }, []);
  /**
   * v47: left-panel tab. A bulk import auto-switches to 'assets' so the user
   * immediately sees where their files went; Layers is the everyday default.
   */
  const [leftTab, setLeftTab] = useState<'layers' | 'assets'>('layers');
  const openAssetsTab = useCallback(() => setLeftTab('assets'), []);
  const notify = useCallback((message: string, tone: NoticeTone = 'info') => {
    setNotice({ message, tone });
  }, []);
  const toggleSmartGuides = useCallback(() => {
    const next = !smartGuidesEnabled;
    setSmartGuidesEnabled(next);
    try {
      window.localStorage.setItem('studio.smartGuidesEnabled', next ? 'true' : 'false');
    } catch {
      // Ignore storage quota/sandbox restrictions
    }
    notify(next ? 'Smart Guides enabled' : 'Smart Guides disabled');
  }, [notify, smartGuidesEnabled]);
  // Settings shortcut: Ctrl+, / Cmd+, — toggles the dialog. Also reachable
  // via the Edit menu's Settings… entry (its menu item opens the dialog) and
  // through the command palette; all of these drive the same dialog state.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key === ','
      ) {
        event.preventDefault();
        setSettingsInitialSection('general');
        setSettingsOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  const dragCancelRef = useRef<(() => boolean) | null>(null);
  const penHistoryRef = useRef<PenHistoryBridge | null>(null);
  const canvasStageRef = useRef<CanvasStageHandle | null>(null);
  /**
   * v48: stable place-assets callback for the Assets panel. The panel is
   * memoized; an inline arrow at the JSX site would hand it a new identity
   * on every shell render (a camera pan renders the shell once per
   * pointermove) and memoize nothing — the whole 100-tile grid re-rendered
   * per frame. The ref read keeps the callback dependency-free and forever
   * stable.
   */
  const handlePlaceAssets = useCallback((assetIds: readonly string[]) => {
    canvasStageRef.current?.placeAssets(assetIds);
  }, []);

  /**
   * Insert presets are ordinary FrameNodes with Auto Layout fields. Keeping
   * creation here means the canvas DnD path and the click fallback share one
   * history entry, selection update, and parent-resolution contract.
   */
  const handleInsertPreset = useCallback(
    (
      preset: InsertPresetId,
      atWorld: Vec2,
      explicitInsertIndex?: number,
      explicitParentId?: NodeId,
    ): void => {
      const parentId = explicitParentId ?? resolveCreationParent(store.nodes, store.rootId, atWorld);
      const inverse = invert(worldMatrix(store.nodes, parentId));
      const local = inverse === null ? atWorld : applyToPoint(inverse, atWorld);
      const specs: Record<
        InsertPresetId,
        {
          readonly name: string;
          readonly width: number;
          readonly height: number;
          readonly padding: readonly [number, number, number, number];
          readonly gap: number;
          readonly counterGap?: number;
          readonly sizingVertical: 'fixed' | 'hug';
        }
      > = {
        container: {
          name: 'Container',
          width: 320,
          height: 220,
          padding: [24, 24, 24, 24],
          gap: 16,
          sizingVertical: 'hug',
        },
        row: {
          name: 'Row',
          width: 360,
          height: 88,
          padding: [16, 16, 16, 16],
          gap: 12,
          sizingVertical: 'hug',
        },
        stack: {
          name: 'Stack',
          width: 320,
          height: 180,
          padding: [20, 20, 20, 20],
          gap: 16,
          sizingVertical: 'hug',
        },
        grid: {
          name: 'Grid',
          width: 360,
          height: 220,
          padding: [16, 16, 16, 16],
          gap: 16,
          counterGap: 16,
          sizingVertical: 'fixed',
        },
      };
      const spec = specs[preset];
      const layoutMode = preset === 'row' ? 'horizontal' : preset === 'grid' ? 'wrap' : 'vertical';
      const parent = store.getNode(parentId);
      const inAutoParent = parent !== undefined && isAutoLayoutFrame(parent);
      const node = createFrame({
        name: spec.name,
        position: {
          x: local.x - spec.width / 2,
          y: local.y - spec.height / 2,
        },
        size: { width: spec.width, height: spec.height },
        fills: [{ type: 'solid', color: '#FFFFFF', opacity: 0.08 }],
        // A restrained outline keeps a new preset discoverable on white
        // artboards without turning it into a visually heavy component.
        strokes: [{ color: '#CBD5E1', width: 1, align: 'inside' }],
        layoutMode,
        layoutSizingHorizontal: 'fill',
        layoutSizingVertical: spec.sizingVertical,
        ...(spec.sizingVertical === 'hug' ? { minHeight: spec.height } : {}),
        ...(parent?.type === 'frame' && !inAutoParent
          ? { constraints: { horizontal: 'left-right', vertical: 'top' } }
          : {}),
        padding: spec.padding,
        itemSpacing: spec.gap,
        ...(spec.counterGap === undefined ? {} : { counterAxisSpacing: spec.counterGap }),
      });
      const insertionIndex = inAutoParent
        ? (explicitInsertIndex ?? computeAutoLayoutInsertionIndex(store.nodes, parentId, local))
        : undefined;
      const added = store.add(node, parentId, insertionIndex, `Insert ${spec.name}`);
      setSelection([added.id]);
      setLeftTab('layers');
      notify(`${spec.name} added as an Auto Layout frame.`, 'success');
    },
    [notify, store],
  );
  /**
   * v65.0 Figma-parity preset artboard creation: spawns a clean white artboard
   * of the picked device size right beside the rightmost existing artboard,
   * selects it, frames it in the viewport, and returns to the Select tool.
   */
  const handleInsertFramePreset = useCallback(
    (preset: FramePreset): void => {
      const zoom = Math.max(camera.zoom, 0.05);
      const viewportCenter = {
        x: camera.x + 480 / zoom,
        y: camera.y + 320 / zoom,
      };
      const pos = computeNextArtboardPosition(
        store.nodes,
        artboards,
        { width: preset.width, height: preset.height },
        viewportCenter,
      );
      const name = creationName(store.nodes, store.rootId, preset.name);
      const frame = createFrame({
        name,
        position: pos,
        size: { width: preset.width, height: preset.height },
        fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
        isArtboard: true,
      });
      const added = store.add(frame, store.rootId, undefined, `Add ${name}`);
      setSelection([added.id]);
      setTool('select');
      canvasStageRef.current?.focusRect(
        {
          x: pos.x,
          y: pos.y,
          width: preset.width,
          height: preset.height,
        },
        { animate: true },
      );
    },
    [artboards, camera.x, camera.y, camera.zoom, store],
  );
  /**
   * v52.4: stable callbacks for the benchmark dialog. A camera pan
   * re-renders the shell once per pointermove; the dialog is memoized, so
   * unstable inline closures here would defeat that and add its own
   * re-render cost to every measured frame.
   */
  const clipboardRef = useRef<Clipboard | null>(null);
  const projectHandleRef = useRef<ProjectFileHandle | null>(session.browserHandle ?? null);
  const nativeProjectFileRef = useRef<NativeProjectFileRef | null>(session.nativeFile ?? null);
  /**
   * v50: the container layout the last successful save left on disk. A later
   * save to the SAME file rewrites only the mutable tail (new assets +
   * document.json + manifest.json + directory) instead of streaming every
   * asset byte again. Primed from the opened file itself when the reader
   * could reconstruct its layout — so even the FIRST save after an Open is
   * tail-only.
   *
   * v51: the binding also covers the NATIVE (Tauri) file ref. The native save
   * path uses it for `saveProjectTail` (Rust copies the untouched prefix
   * server-side and appends the shipped tail run) and the autosave uses it to
   * seed its incremental chain from the project file.
   */
  type ContainerLayoutBinding =
    | { readonly kind: 'browser'; readonly handle: ProjectFileHandle; readonly layout: StudioContainerLayout }
    | { readonly kind: 'native'; readonly file: NativeProjectFileRef; readonly layout: StudioContainerLayout };
  const containerLayoutRef = useRef<ContainerLayoutBinding | null>(
    session.browserHandle !== null && session.browserHandle !== undefined
      ? (() => {
          const layout = session.store.openedContainerLayout;
          return layout !== null ? { kind: 'browser', handle: session.browserHandle, layout } : null;
        })()
      : session.nativeFile !== null && session.nativeFile !== undefined
        ? (() => {
            const layout = session.store.openedContainerLayout;
            return layout !== null ? { kind: 'native', file: session.nativeFile, layout } : null;
          })()
        : null,
  );
  /** One thumbnail capture at a time; saves never queue behind renders. */
  const thumbnailCaptureBusyRef = useRef(false);
  const openInputRef = useRef<HTMLInputElement | null>(null);
  // Guards against overlapping autosave snapshot writes.
  const autosaveWritingRef = useRef(false);
  /** A successful save or an explicit discard makes any snapshot obsolete. */
  const clearAutosaveSnapshot = useCallback((): void => {
    void autosaveBridge.clear();
  }, []);

  useEffect(() => {
    if (notice === null) return;
    const duration = notice.tone === 'error' ? 7000 : 4000;
    const timer = window.setTimeout(() => setNotice(null), duration);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // Keep the selected file path observable without putting filesystem paths in
  // document state. This is dev-only instrumentation and does not alter the
  // native/browser adapter choice or persistence contracts.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    console.info(
      '[Studio] project file adapter',
      isTauriRuntime() ? 'tauri-native' : describeProjectFileAdapter(),
    );
  }, []);

  const [projectFileName, setProjectFileName] = useState(() =>
    ensureProjectFileName(session.projectFileName ?? store.document.name),
  );
  projectFileNameRef.current = projectFileName;
  // History metadata lives outside the document snapshot. Subscribe once at
  // the shell level so the Undo/Redo buttons refresh at the transaction
  // boundary as well as the canvas itself.
  const [, refreshHistory] = useState(0);
  useEffect(
    () => store.subscribeHistory(() => refreshHistory((current) => current + 1)),
    [store],
  );

  // DEV-ONLY debug hook: lets automated browser probes inspect the live store,
  // camera and selection (map invariants, coordinate round-trips). Refreshed
  // every commit so getters never go stale. Never set in production builds.
  useEffect(() => {
    if (import.meta.env.DEV) {
      (
        window as unknown as {
          __studio?: {
            session: typeof session;
            store: typeof store;
            getCamera: () => Camera;
            getSelection: () => NodeId[];
            setSelection: (ids: readonly NodeId[]) => void;
            getHandles: (id: NodeId) => Record<ResizeHandle, Vec2> | null;
          };
        }
      ).__studio = {
        session,
        store,
        getCamera: () => camera,
        getSelection: () => [...selection],
        setSelection: (ids: readonly NodeId[]) => setSelection([...ids]),
        getHandles: (id: NodeId) => handleWorldPositions(store.nodes, id),
      };
      return () => {
        delete (
          window as unknown as {
            __studio?: unknown;
          }
        ).__studio;
      };
    }
    return undefined;
  });
  // Prune ids that no longer exist (delete, undo, document replace) without
  // subscribing the whole shell to every pointer-move document write. The
  // callback only schedules a render when a selected id actually disappears.
  //
  // A Move history entry is slightly different: its affected ids are the
  // layer(s) whose transform just time-travelled. Following those ids on
  // Undo/Redo keeps the selection frame on the same layer as the restored
  // scene state. Without this, successive undos correctly moved A, B and C
  // back in the document while the overlay stayed selected on the last layer
  // touched by the user (the reported three-layer regression).
  useEffect(() => {
    return store.subscribe((change) => {
      if (/^(Undo|Redo) Move$/.test(change.label)) {
        const restoredSelection = topLevelIds(store.nodes, change.affected).filter(
          (id) => store.getNode(id) !== undefined,
        );
        if (restoredSelection.length > 0) {
          setSelection([...restoredSelection]);
          return;
        }
      }
      setSelection((prev) => {
        if (prev.every((id) => store.getNode(id) !== undefined)) return prev;
        return prev.filter((id) => store.getNode(id) !== undefined);
      });
    });
  }, [store]);

  const removeNodes = useCallback(
    (ids: readonly NodeId[]) => {
      // Roots only: removing a frame already takes its children, and a second
      // remove of the same id would throw the whole transaction away.
      const existing = topLevelIds(store.nodes, ids);
      if (existing.length === 0) return;
      const single = existing.length === 1 ? existing[0] : undefined;
      const label =
        single !== undefined
          ? `Delete ${store.getNode(single)?.name ?? 'layer'}`
          : `Delete ${existing.length} layers`;
      store.transact(label, () => {
        for (const id of existing) store.remove(id);
      });
      setSelection((prev) => prev.filter((id) => !existing.includes(id)));
    },
    [store],
  );

  const alignSelected = useCallback(
    (operation: AlignmentOperation) => {
      const plan = planAlignment(store.nodes, selection, operation);
      const changed = plan.targets.filter((target) => target.changed);
      if (changed.length === 0) return;
      const label = ALIGN_LABELS[operation];
      store.transact(label, () => {
        for (const target of changed) {
          store.setPosition(target.id, target.position, label);
        }
      });
    },
    [selection, store],
  );

  const setSpacingSelected = useCallback(
    (axis: SpacingAxis, gap: number) => {
      const plan = planAlignmentSpacing(store.nodes, selection, axis, gap);
      const changed = plan.targets.filter((target) => target.changed);
      if (changed.length === 0) return;
      const label = axis === 'horizontal' ? 'Set horizontal spacing' : 'Set vertical spacing';
      store.transact(label, () => {
        for (const target of changed) {
          store.setPosition(target.id, target.position, label);
        }
      });
    },
    [selection, store],
  );

  const booleanContext = useMemo<BooleanCommandContext>(
    () => ({ store, selection }),
    [selection, store],
  );
  const booleanEnabled = canExecuteBoolean(booleanContext);
  const executeBoolean = useCallback(
    (commandId: BooleanCommandId) => {
      // Boolean clips fill geometry. Execute immediately without blocking via
      // native window.confirm (which breaks inside iframes) and inform the
      // user via a non-blocking toast when strokes are simplified.
      const hasStroke = booleanContext.selection.some((id) => {
        const node = booleanContext.store.getNode(id);
        return node !== undefined && node.strokes.length > 0;
      });
      try {
        const output = commandRegistry.execute<PathNode | null>(commandId, booleanContext);
        setSelection(output === null ? [] : [output.id]);
        if (hasStroke && output !== null) {
          notify(
            'Boolean uses fill geometry — only the first selected stroke was retained.',
            'info',
          );
        }
      } catch (error) {
        notify(error instanceof Error ? error.message : 'Boolean operation failed', 'error');
      }
    },
    [booleanContext, commandRegistry, notify],
  );

  const flipSelected = useCallback(
    (axis: FlipAxis) => {
      const plan = planFlipSelection(store.nodes, selection, axis, artboardIdSet);
      if (plan.updates.length === 0 && plan.reverseChildrenOf.length === 0) return;
      const label = axis === 'horizontal' ? 'Flip horizontal' : 'Flip vertical';
      store.transact(label, () => {
        if (plan.updates.length > 0) {
          store.updateMany(plan.updates, label);
        }
        for (const containerId of plan.reverseChildrenOf) {
          const container = store.getNode(containerId);
          if (container === undefined || container.children.length < 2) continue;
          const reversed = [...container.children].reverse();
          for (let i = 0; i < reversed.length; i += 1) {
            const childId = reversed[i];
            if (childId !== undefined) store.reorder(childId, i, label);
          }
        }
      });
    },
    [artboardIdSet, selection, store],
  );

  // Browser-mode unsaved-changes guard so closing or refreshing the tab with
  // dirty edits does not silently discard work.
  useEffect(() => {
    if (typeof window === 'undefined' || '__TAURI_INTERNALS__' in window) return;
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      if (!store.isDirty) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [store]);

  const nudge = useCallback(
    (dx: number, dy: number) => {
      // Roots only, like the canvas move: nudging a frame and its child must
      // move the child once, not twice.
      const movable = topLevelIds(store.nodes, selection).filter((id) => {
        const node = store.getNode(id);
        if (node === undefined || node.locked) return false;
        // Artboards are anchored scene surfaces: they resize in place and
        // never translate — not by dragging, and not by arrow keys.
        if (node.type === 'frame' && node.isArtboard) return false;
        return !ancestorsOf(store.nodes, id).some(
          (ancestor) => store.getNode(ancestor)?.locked === true,
        );
      });
      if (movable.length === 0) return;
      store.transact('Nudge', () => {
        for (const id of movable) {
          const node = store.require(id);
          store.setPosition(id, { x: node.position.x + dx, y: node.position.y + dy }, 'Nudge');
        }
      });
    },
    [selection, store],
  );

  const focusArtboardsIfAny = useCallback(
    (ids: readonly NodeId[]) => {
      const boardIds = ids.filter((id) => {
        const node = store.getNode(id);
        return node?.type === 'frame' && node.isArtboard === true;
      });
      if (boardIds.length === 0) return;
      const bounds = worldBoundsOfMany(store.nodes, boardIds);
      if (bounds !== null) {
        canvasStageRef.current?.focusRect(bounds, { animate: true });
      }
    },
    [store],
  );

  const duplicateSelected = useCallback(() => {
    if (selection.length === 0) return;
    const roots = topLevelIds(store.nodes, selection);
    if (
      artboards.length > 0 &&
      roots.some((id) => {
        const node = store.getNode(id);
        return (
          node?.instanceId !== undefined &&
          (node.instanceOf === undefined || artboardOwner(store.nodes, id, artboards) === null)
        );
      })
    ) {
      return;
    }
    let copies: NodeId[] = [];
    store.transact('Duplicate', () => {
      // Placement is per-root: artboards land exactly beside their original
      // (width + fixed gap, same row), everything else keeps the +16/+16.
      copies = duplicateRoots(store, selection);
    });
    if (copies.length > 0) {
      setSelection(copies);
      focusArtboardsIfAny(copies);
    }
  }, [artboards, focusArtboardsIfAny, selection, store]);

  /** Layers-panel Duplicate: copies the exact row under its own parent. */
  const duplicateNodeInPlace = useCallback(
    (id: NodeId) => {
      const node = store.getNode(id);
      if (node === undefined || node.parent === null) return;
      let copies: NodeId[] = [];
      store.transact('Duplicate', () => {
        copies = duplicateNodesInPlace(store, [id]);
      });
      if (copies.length > 0) {
        setSelection(copies);
        focusArtboardsIfAny(copies);
      }
    },
    [focusArtboardsIfAny, store],
  );

  const groupSelected = useCallback(() => {
    let groupId: NodeId | null = null;
    store.transact('Group', () => {
      groupId = groupSelection(store, selection);
    });
    if (groupId !== null) setSelection([groupId]);
  }, [selection, store]);

  const ungroupSelected = useCallback(() => {
    let released: NodeId[] = [];
    store.transact('Ungroup', () => {
      released = ungroupSelection(store, selection);
    });
    if (released.length > 0) setSelection(released);
  }, [selection, store]);

  const createComponent = useCallback(
    (id: NodeId) => {
      if (store.getComponentForRoot(id) !== undefined) return;
      store.createComponent(id);
      setSelection([id]);
    },
    [store],
  );

  const createInstance = useCallback(
    (sourceRootId: NodeId) => {
      const definition = store.getComponentForRoot(sourceRootId);
      const source = store.getNode(sourceRootId);
      if (definition === undefined || source?.parent === null || source?.parent === undefined) return;
      // Pasteboard is a valid home for component sources, but never for an
      // instance. Refuse the command before it can open a history entry, and
      // make the reason visible instead of turning the button into a no-op.
      if (artboardOwner(store.nodes, source.id, artboards) === null) {
        notify('Cannot create an Instance from a Pasteboard source. Move the Component source into an Artboard first.', 'error');
        return;
      }
      const instanceId = store.createInstance(definition.id, source.parent, {
        x: source.position.x + DUPLICATE_OFFSET.x,
        y: source.position.y + DUPLICATE_OFFSET.y,
      });
      setSelection([instanceId]);
    },
    [artboards, notify, store],
  );

  const resetInstanceOverrides = useCallback(
    (id: NodeId) => {
      if (store.getInstanceRootId(id) === undefined) return;
      store.resetInstanceOverrides(id);
    },
    [store],
  );

  const syncInstanceStructure = useCallback(
    (id: NodeId, policy: StructuralConflictPolicy) => {
      store.syncInstanceStructure(id, policy);
    },
    [store],
  );

  const createNewDocument = useCallback(
    (spec: NewDocumentSpec) => {
      // Pen points are local UI state, not document data. Resolve them before
      // replacing the store so a draft cannot survive into the new document or
      // consume a future document-level Undo/Redo command.
      dragCancelRef.current?.();
      // Creating a document resolves the previous session's dirty state (the
      // dialog either saved first or the user discarded explicitly), so the
      // crash-recovery slot for the replaced document must go too.
      clearAutosaveSnapshot();
      const next = createDocumentWithArtboard(spec);
      store.replaceDocument(next.document, true);
      projectHandleRef.current = null;
      nativeProjectFileRef.current = null;
      containerLayoutRef.current = null;
      setProjectFileName(ensureProjectFileName(spec.documentName));
      setFitToken((token) => token + 1);
      setSelection([next.artboardId]);
      setEditingId(null);
      setTool('select');
      setCamera(createCamera({ x: 0, y: 0, zoom: 0.5 }));
      setNewDocumentOpen(false);
    },
    [clearAutosaveSnapshot, store],
  );

  const copySelection = useCallback(() => {
    const roots = topLevelIds(store.nodes, selection);
    if (roots.length === 0) return;
    const nodes: Record<NodeId, SceneNode> = {};
    const entries: { id: NodeId; parent: NodeId }[] = [];
    for (const id of roots) {
      const node = store.getNode(id);
      if (node === undefined || node.parent === null) continue;
      entries.push({ id, parent: node.parent });
      for (const memberId of descendantsOf(store.nodes, id, true)) {
        const member = store.getNode(memberId);
        if (member !== undefined) nodes[memberId] = member;
      }
    }
    if (entries.length === 0) return;
    clipboardRef.current = { nodes, roots: entries, pastes: 0 };
    setHasClipboard(true);
  }, [selection, store]);

  const cutSelection = useCallback(() => {
    const roots = topLevelIds(store.nodes, selection);
    if (roots.length === 0) return;
    copySelection();
    store.transact('Cut', () => {
      for (const id of roots) store.remove(id);
    });
    setSelection([]);
  }, [copySelection, selection, store]);

  const pasteClipboard = useCallback(
    (at?: Vec2) => {
      const clip = clipboardRef.current;
      if (clip === null || clip.roots.length === 0) return;
      const step = clip.pastes + 1;
      const offset = { x: DUPLICATE_OFFSET.x * step, y: DUPLICATE_OFFSET.y * step };
      // Paste-at-cursor: land the clipboard's world top-left exactly on the
      // right-click point. Each root gets its own parent-local delta so
      // rotated or scaled containers still receive a rigid placement.
      let placement: ReadonlyMap<NodeId, Vec2> | null = null;
      if (at !== undefined) {
        const origin = clipboardWorldOrigin(store.nodes, clip);
        if (origin !== null) {
          const local = new Map<NodeId, Vec2>();
          for (const root of clip.roots) {
            if (store.getNode(root.parent) === undefined) continue;
            const inverse = invert(worldMatrix(store.nodes, root.parent));
            if (inverse === null) continue;
            const base = applyToPoint(inverse, origin);
            const target = applyToPoint(inverse, at);
            local.set(root.id, { x: target.x - base.x, y: target.y - base.y });
          }
          placement = local;
        }
      }
      // Target: the lone selected container, else each root's original parent
      // when it still exists, else the first artboard, else the document root.
      const only = selection.length === 1 ? selection[0] : undefined;
      const onlyNode = only === undefined ? undefined : store.getNode(only);
      const container =
        onlyNode !== undefined && (onlyNode.type === 'frame' || onlyNode.type === 'group')
          ? onlyNode.id
          : null;
      const fallback = artboards[0] ?? store.rootId;
      let copies: NodeId[] = [];
      store.transact('Paste', () => {
        const fresh: NodeId[] = [];
        const instanceIds = new Map<string, string>();
        for (const root of clip.roots) {
          const clone = cloneSubtree(clip.nodes, root.id);
          if (clone === null) continue;
          const parent =
            container ?? (store.getNode(root.parent) !== undefined ? root.parent : fallback);
          const sourceRoot = clip.nodes[root.id];
          if (
            sourceRoot?.instanceId !== undefined &&
            (sourceRoot.instanceOf === undefined || artboards.length > 0) &&
            artboardOwner(store.nodes, parent, artboards) === null
          ) {
            // Pasting an Instance onto the Pasteboard is a rejected operation,
            // not a conversion into a structural override.
            continue;
          }
          // Links rebuild through placement: every add() registers its node in
          // the parent's child list, so the clones go in with empty child
          // lists — the remapped lists they carry would link children twice.
          const rootDelta = placement?.get(root.id);
          const placed = store.add(
            {
              ...retagInstanceClone(clone.node, instanceIds),
              children: [],
              position: {
                x: clone.node.position.x + (rootDelta?.x ?? offset.x),
                y: clone.node.position.y + (rootDelta?.y ?? offset.y),
              },
            } as SceneNode,
            parent,
            undefined,
            'Paste',
          );
          for (const descendant of clone.descendants) {
            if (descendant.parent === null) continue;
            store.add(
              { ...retagInstanceClone(descendant, instanceIds), children: [] } as SceneNode,
              descendant.parent,
              undefined,
              'Paste',
            );
          }
          fresh.push(placed.id);
        }
        copies = fresh;
      });
      if (copies.length > 0) {
        clip.pastes += 1;
        setSelection(copies);
        if (at === undefined) focusArtboardsIfAny(copies);
      }
    },
    [artboards, focusArtboardsIfAny, selection, store],
  );

  /** v38.2 — Ctrl+A: the document's content becomes the selection, sheets stay out. */
  const selectAll = useCallback(() => {
    setSelection(selectableContentIds(store.nodes, store.rootId, artboardIdSet));
  }, [store, artboardIdSet]);

  /** Dispatches the canvas right-click menu against the live selection. */
  const handleContextCommand = useCallback(
    (command: CanvasContextCommand, worldPoint?: Vec2) => {
      const roots = topLevelIds(store.nodes, selection);
      switch (command) {
        case 'export':
          setExportOpen(true);
          break;
        case 'cut':
          cutSelection();
          break;
        case 'copy':
          copySelection();
          break;
        case 'paste':
          pasteClipboard(worldPoint);
          break;
        case 'duplicate':
          duplicateSelected();
          break;
        case 'delete':
          removeNodes(selection);
          break;
        case 'lock':
        case 'unlock': {
          if (roots.length === 0) break;
          const locking = command === 'lock';
          store.transact(locking ? 'Lock' : 'Unlock', () => {
            for (const id of roots) store.setLocked(id, locking);
          });
          break;
        }
        case 'hide':
        case 'show': {
          if (roots.length === 0) break;
          const showing = command === 'show';
          store.transact(showing ? 'Show' : 'Hide', () => {
            for (const id of roots) store.setVisible(id, showing);
          });
          break;
        }
        case 'group':
          groupSelected();
          break;
        case 'ungroup':
          ungroupSelected();
          break;
        case 'flip-horizontal':
          flipSelected('horizontal');
          break;
        case 'flip-vertical':
          flipSelected('vertical');
          break;
        case 'component': {
          const sole = selection.length === 1 ? selection[0] : undefined;
          if (sole !== undefined) createComponent(sole);
          break;
        }
        case 'edit-image': {
          const sole = selection.length === 1 ? selection[0] : undefined;
          if (sole === undefined) break;
          const node = store.nodes[sole];
          if (node === undefined || node.type !== 'image' || node.locked === true) break;
          void (async () => {
            try {
              let blob: Blob | null = null;
              let mime = node.assetMetadata?.mime ?? 'image/png';
              if (node.assetId !== undefined && store.assetStore.has(node.assetId)) {
                blob = await store.assetStore.getSource(node.assetId);
                mime = blob?.type || mime;
              } else if (typeof node.src === 'string' && node.src.length > 0) {
                const res = await fetch(node.src);
                blob = await res.blob();
                mime = blob.type || mime;
              }
              if (blob === null) {
                notify('Image source is unavailable', 'error');
                return;
              }
              setImageEditorState({
                nodeId: node.id,
                name: node.name || 'Image',
                blob,
                mime,
              });
            } catch (err) {
              notify(err instanceof Error ? err.message : 'Could not open image editor', 'error');
            }
          })();
          break;
        }
        case 'add-to-assets': {
          // v50: file the selection's images into the document library. The
          // selection's ROOTS are walked like every other command, so a sole
          // image adds itself while a selected frame/group adds every image
          // inside it. Entries are content-addressed, so images that came
          // from a bulk import (or the panel) deduplicate for free.
          const entries = collectImageLibraryEntries(store.nodes, selection, store.assetStore);
          if (entries.length === 0) break;
          const added = store.addToLibrary(entries, 'Add to assets');
          if (added.length > 0) {
            openAssetsTab();
            notify(
              added.length === 1
                ? 'Added image to Assets'
                : `Added ${added.length} images to Assets`,
              'success',
            );
          } else {
            notify('Those images are already in Assets', 'info');
          }
          break;
        }
        case 'em-key-transform':
        case 'em-key-opacity':
        case 'em-key-fill': {
          if (ecoMotionTargetId === null || ecoMotionActiveClip === undefined) break;
          const selectedId = selection[0];
          if (selectedId === undefined) break;
          const baseNode = store.nodes[selectedId];
          const liveNode = (ecoMotionRenderOverride ?? store.nodes)[selectedId] ?? baseNode;
          if (baseNode === undefined || liveNode === undefined) break;
          const channels: readonly MotionPropertyChannel[] =
            command === 'em-key-transform'
              ? ['x', 'y', 'width', 'height', 'rotation']
              : command === 'em-key-opacity'
                ? ['opacity']
                : ['fill'];
          store.transact(
            command === 'em-key-transform'
              ? 'Key Transform'
              : command === 'em-key-opacity'
                ? 'Key Opacity'
                : 'Key Fill',
            () => {
              for (const ch of channels) {
                const liveVal = extractChannelValue(liveNode, ch);
                const baseVal = extractChannelValue(baseNode, ch);
                if (liveVal === null || baseVal === null) continue;
                store.upsertMotionChannelKeyframe(
                  ecoMotionTargetId,
                  {
                    targetNodeId: selectedId,
                    channel: ch,
                    timeMs: ecoMotionPlayheadMs,
                    value: liveVal,
                    seedBaseValue: baseVal,
                  },
                  ecoMotionActiveClip.id,
                  ecoMotionTrack,
                );
              }
            },
          );
          break;
        }
        case 'em-clear-animation': {
          if (ecoMotionTargetId === null || ecoMotionActiveClip === undefined) break;
          const selectedId = selection[0];
          if (selectedId === undefined) break;
          store.clearNodeMotionChannels(
            ecoMotionTargetId,
            selectedId,
            ecoMotionActiveClip.id,
            ecoMotionTrack,
          );
          break;
        }
        case 'em-add-to-motion-assets': {
          if (ecoMotionTargetId === null || ecoMotionActiveClip === undefined) break;
          const saved = store.addOrUpdateMotionAsset(ecoMotionTargetId, ecoMotionActiveClip.id);
          if (saved !== null) {
            notify(`Saved "${saved.name}" to Motion Assets`, 'success');
          } else {
            notify('Add at least one keyframe or preset before saving to Motion Assets', 'info');
          }
          break;
        }
        case 'em-remove-motion-asset': {
          if (ecoMotionTargetId === null || ecoMotionActiveClip === undefined) break;
          const existing = store.motionAssets.find(
            (a) => a.sourceNodeId === ecoMotionTargetId && a.clipId === ecoMotionActiveClip.id,
          );
          if (existing !== undefined) {
            store.removeMotionAsset(existing.id);
            notify(`Removed "${existing.name}" from Motion Assets`, 'info');
          }
          break;
        }
        case 'em-open-ecoflow':
          handleWorkspaceModeChange('ecoflow');
          break;
        case 'em-edit-in-design':
          handleWorkspaceModeChange('design');
          break;
      }
    },
    [
      copySelection,
      createComponent,
      cutSelection,
      duplicateSelected,
      ecoMotionActiveClip,
      ecoMotionPlayheadMs,
      ecoMotionRenderOverride,
      ecoMotionTargetId,
      ecoMotionTrack,
      flipSelected,
      groupSelected,
      handleWorkspaceModeChange,
      notify,
      openAssetsTab,
      pasteClipboard,
      removeNodes,
      selection,
      store,
      ungroupSelected,
    ],
  );

  const reorderSelected = useCallback(
    (direction: ReorderDirection, label: string) => {
      if (selection.length === 0) return;
      // Edge no-ops write nothing, so the transaction flushes to no history.
      store.transact(label, () => {
        reorderSelection(store, selection, direction, label);
      });
    },
    [selection, store],
  );

  const handleLayerSelect = useCallback(
    (id: NodeId, additive: boolean) => {
      setSelection((prev) => {
        if (!additive) return [id];
        return normalizeAdditiveSelection(store.nodes, prev, id);
      });
    },
    [store],
  );

  // Shift+click range select from the layers panel: the panel computes the
  // contiguous row span (anchor → clicked row, visual order) and hands the
  // full list over; it replaces the selection wholesale, like Figma.
  const handleLayerSelectRange = useCallback((ids: readonly NodeId[]) => {
    setSelection([...ids]);
  }, []);

  // v61.0: automatically drop deleted or auto-dissolved node IDs from selection
  // whenever document structure changes (delete, empty-group dissolve, undo/redo).
  useEffect(() => {
    const prune = (): void => {
      setSelection((prev) => {
        if (prev.length === 0) return prev;
        const next = prev.filter((id) => store.nodes[id] !== undefined);
        return next.length === prev.length ? prev : next;
      });
    };
    return store.subscribe(() => {
      prune();
    });
  }, [store]);

  // UI history requests may arrive while an inspector/editor transaction is
  // still open. The store queues them until that transaction closes, while
  // the low-level engine undo/redo API remains strict and deterministic. An
  // unfinished Pen draft owns a separate local timeline and gets first refusal.
  const onPenHistoryChange = useCallback(() => {
    refreshHistory((current) => current + 1);
  }, []);
  const undo = useCallback(() => {
    if (penHistoryRef.current?.undo() === true) return true;
    const prevIds = new Set(Object.keys(store.nodes));
    const applied = store.undoWhenReady();
    if (applied) {
      const restored = computeHistoryRestoredSelection(prevIds, store.nodes, store.rootId);
      if (restored !== null) setSelection(restored);
    }
    return applied;
  }, [store]);
  const redo = useCallback(() => {
    if (penHistoryRef.current?.redo() === true) return true;
    const prevIds = new Set(Object.keys(store.nodes));
    const applied = store.redoWhenReady();
    if (applied) {
      const restored = computeHistoryRestoredSelection(prevIds, store.nodes, store.rootId);
      if (restored !== null) setSelection(restored);
    }
    return applied;
  }, [store]);

  const finishPendingInteraction = useCallback(() => {
    penHistoryRef.current?.resolve();
    dragCancelRef.current?.();
  }, []);

  const resetLoadedDocumentView = useCallback(() => {
    const nextArtboards = collectArtboardIds(store.nodes, store.rootId);
    setFitToken((token) => token + 1);
    setSelection(nextArtboards.length > 0 ? [nextArtboards[0] as NodeId] : []);
    setEditingId(null);
    setTool('select');
    setCamera(createCamera({ x: 0, y: 0, zoom: 0.5 }));
  }, [store]);

  const updateNativeRecent = useCallback(
    async (file: NativeProjectFileRef, displayName: string, event: 'opened' | 'saved'): Promise<void> => {
      if (!isTauriRuntime()) return;
      try {
        const projects = await nativeProjectFileBridge.recordRecentProject(file, displayName, event);
        // v34 Start Center: capture a canvas thumbnail on every successful
        // save. It runs in the background — never inside the save's latency
        // budget — and every failure is silent (the card shows its
        // placeholder). The Recent record id is the thumbnail key.
        //
        // v51: the capture DEFERS past the save burst. It renders the whole
        // scene through the shared painter (decoding every placed image once
        // at draw time), which right after a Ctrl+S was the single biggest
        // remaining main-thread hit — felt as a hitch exactly when the user
        // resumes working. The document snapshot is taken when the capture
        // actually starts, so a quick post-save edit only means a marginally
        // newer thumbnail.
        if (event === 'saved' && !thumbnailCaptureBusyRef.current) {
          const recordId = findRecentRecordId(projects, displayName);
          if (recordId !== null) {
            runWhenIdle(() => {
              thumbnailCaptureBusyRef.current = true;
              // v51.6: ranged opens hydrate deferred assets in the background;
              // resolve them first (no-op once hydrated) so a save right after
              // a large open cannot capture a thumbnail with blank images.
              void store.assetStore
                .whenAllSourcesReady()
                .catch(() => undefined)
                .then(() =>
                  captureProjectThumbnail({
                    nodes: store.nodes,
                    rootId: store.rootId,
                    artboards: collectArtboardIds(store.nodes, store.rootId),
                    variables: store.document.variables,
                    resolveImageSource: (assetId) => store.assetStore.getObjectUrl(assetId),
                  }),
                )
                .then((blob) => (blob === null ? undefined : putThumbnail(recordId, blob)))
                .catch(() => undefined)
                .finally(() => {
                  thumbnailCaptureBusyRef.current = false;
                });
            });
          }
        }
      } catch (error) {
        notify(
          `Project opened, but Recent could not be updated: ${formatInvokeError(error)}`,
          'warning',
        );
      }
    },
    [notify, store],
  );

  /**
   * v51.6: the post-load tail shared by both mount paths — refs, layout
   * seeding (the opened file's on-disk layout enables the tail-only FIRST
   * save), view reset, Recent bookkeeping, and the success notice.
   */
  const completeMount = useCallback(
    async (binding: ProjectFileBinding, fileName: string): Promise<boolean> => {
      projectHandleRef.current = binding.mode === 'browser' ? binding.handle : null;
      nativeProjectFileRef.current = binding.mode === 'native' ? binding.file : null;
      // v50: when the reader reconstructed the opened file's on-disk layout,
      // the first save can already be tail-only. v51: this now covers BOTH
      // bindings — the browser handle pairs with the Blob reader's layout,
      // the native file ref with the ranged reader's (same reconstruction).
      containerLayoutRef.current = (() => {
        const layout = store.openedContainerLayout;
        if (layout === null) return null;
        if (binding.mode === 'browser' && binding.handle !== null) {
          return { kind: 'browser', handle: binding.handle, layout } as const;
        }
        if (binding.mode === 'native') {
          return { kind: 'native', file: binding.file, layout } as const;
        }
        return null;
      })();
      setProjectFileName(fileName);
      resetLoadedDocumentView();
      if (binding.mode === 'native') {
        await updateNativeRecent(binding.file, fileName, 'opened');
      }
      if (store.documentStorageKind === 'studio-container') {
        notify(`Opened ${fileName}`, 'success');
      }
      return true;
    },
    [notify, resetLoadedDocumentView, store, updateNativeRecent],
  );

  const notifyMountError = useCallback(
    (error: unknown, fileName: string): boolean => {
      if (error instanceof UnsupportedDocumentVersionError) {
        notify('Cannot open this project: it was created by a newer app version.', 'error');
      } else if (error instanceof DocumentFormatError) {
        notify(`Cannot open project: ${error.message}`, 'error');
      } else {
        notify(`Cannot open project: ${formatInvokeError(error)}`, 'error');
      }
      return false;
    },
    [notify],
  );

  const mountProjectBytes = useCallback(
    async (input: Blob | Uint8Array, fileName: string, binding: ProjectFileBinding): Promise<boolean> => {
      try {
        finishPendingInteraction();
        // v50: Blob inputs ride the slice-wise container reader — no
        // full-file byte conversion; only the directory + JSON tail is read.
        const head =
          input instanceof Blob
            ? new Uint8Array(await input.slice(0, 2).arrayBuffer())
            : input.subarray(0, 2);
        const isZip = head[0] === 0x50 && head[1] === 0x4b;
        if (isZip) {
          // v51.3: the container reader covers parse AND asset registration —
          // the slice-wise read itself lives inside it for Blob inputs.
          openTraceBegin('parse');
          try {
            await store.loadContainer(input, true);
          } finally {
            openTraceEnd('parse');
          }
        } else {
          // v51.3: legacy JSON path — blobToBytes is the read phase, the
          // load+hydrate call is one umbrella phase (the JSON reader parses
          // and registers in one pass).
          openTraceBegin('read');
          openTraceBegin('hydrate');
          try {
            const bytes = input instanceof Blob ? await blobToBytes(input) : input;
            openTraceEnd('read');
            const report = await store.loadSerializedAndHydrate(new TextDecoder().decode(bytes), true);
            if (report.failures.length > 0) {
              notify(`Opened ${fileName} with ${report.failures.length} image fallback diagnostic(s)`, 'warning');
            }
          } finally {
            openTraceEnd('hydrate');
            openTraceEnd('read');
          }
        }
        return await completeMount(binding, fileName);
      } catch (error) {
        return notifyMountError(error, fileName);
      }
    },
    [completeMount, finishPendingInteraction, notify, notifyMountError, store],
  );

  /**
   * v51.6: the ranged counterpart of `mountProjectBytes` for native files.
   * The container's payload region never crosses the WebView bridge — the
   * reader pulls only the end record, central directory, and the two JSON
   * entries; every asset is registered deferred and hydrates from byte
   * ranges in the background while the user starts working.
   */
  const mountRangedProject = useCallback(
    async (
      reader: ContainerByteReader,
      fileName: string,
      binding: ProjectFileBinding,
      // v51.7: the pump's silent sibling — no per-asset terminal lines.
      hydrationReader?: ContainerByteReader,
    ): Promise<boolean> => {
      try {
        finishPendingInteraction();
        let readMs = 0;
        const timedReader: ContainerByteReader = {
          size: reader.size,
          read: async (offset, length, expectedCrc) => {
            const started =
              typeof performance === 'undefined' ? Date.now() : performance.now();
            const bytes = await reader.read(offset, length, expectedCrc);
            readMs += (typeof performance === 'undefined' ? Date.now() : performance.now()) - started;
            return bytes;
          },
        };
        const head = await timedReader.read(0, 2);
        const isZip = head.length >= 2 && head[0] === 0x50 && head[1] === 0x4b;
        if (isZip) {
          openTraceBegin('parse');
          try {
            // Open-time reads are traced; the background pump binds the
            // caller's SILENT sibling (v51.7), so the terminal keeps one
            // trace line per open plus ONE aggregate hydrate line.
            await store.loadContainerRanged(timedReader, true, {
              hydrationReader: hydrationReader ?? reader,
            });
          } finally {
            openTraceEnd('parse');
          }
          // v51.6: background hydration — the canvas repaints each asset as
          // its bytes land (source-ready listener), so images pop in within
          // a second of the open instead of gating it. v51.7: the pump is
          // silent per-asset and reports ONE aggregate line, pinned to the
          // trace that started it (a fast second open must not inherit it).
          const pumpTrace = openTraceRef.current;
          // v51.8: document usage order first — the images the open canvas is
          // about to show materialize before archive-order leftovers.
          // v52.13: 6 lanes (see editor-session.ts — the real-content
          // diagnostics measured the 3-lane pump at 7994 ms for 222 MB).
          void store.assetStore
            .hydrateAllDeferred(6, documentAssetPriority(store.document))
            .then((report) => {
              if (report.assets > 0) pumpTrace?.hydration(report);
            });
        } else {
          openTraceBegin('read');
          openTraceBegin('hydrate');
          try {
            const bytes = await readWholeReader(timedReader);
            openTraceEnd('read');
            const report = await store.loadSerializedAndHydrate(new TextDecoder().decode(bytes), true);
            if (report.failures.length > 0) {
              notify(`Opened ${fileName} with ${report.failures.length} image fallback diagnostic(s)`, 'warning');
            }
          } finally {
            openTraceEnd('hydrate');
            openTraceEnd('read');
          }
        }
        // The caller's umbrella read stage measured only the reader creation;
        // the measured range-transfer time is the honest report number.
        openTraceRef.current?.record('read', readMs);
        return await completeMount(binding, fileName);
      } catch (error) {
        return notifyMountError(error, fileName);
      }
    },
    [completeMount, finishPendingInteraction, notify, notifyMountError, store],
  );

  /**
   * v49: every in-editor Open holds the dot-matrix overlay for at least the
   * perceptible beat, exactly like the Save flows. Both entry points — the
   * bytes path (native / picker handle) and the Blob path (hidden input) —
   * funnel through here so the file read AND the parse stay covered.
   */
  const openWithOverlay = useCallback(
    async (task: () => Promise<boolean>, fileName: string): Promise<boolean> => {
      setOpenBusy(fileName);
      openStartedAtRef.current = Date.now();
      // v51.3: one OpenTrace per under-overlay open; the task's phases report
      // through the ref. finish() runs BEFORE the perceptible-beat padding so
      // totalMs measures the real work, never the artificial minimum.
      const trace = createOpenTrace();
      openTraceRef.current = trace;
      try {
        return await task();
      } finally {
        trace.finish(fileName);
        openTraceRef.current = null;
        const wait = remainingLoaderDelay(openStartedAtRef.current);
        if (wait > 0) await new Promise((resolve) => window.setTimeout(resolve, wait));
        setOpenBusy(null);
      }
    },
    [],
  );

  const loadProjectBlob = useCallback(
    (file: Blob, fileName: string, handle: ProjectFileHandle | null): Promise<boolean> =>
      openWithOverlay(() => mountProjectBytes(file, fileName, { mode: 'browser', handle }), fileName),
    [mountProjectBytes, openWithOverlay],
  );

  const openProject = useCallback(async () => {
    try {
      if (isTauriRuntime()) {
        // v51: the dialog resolves first (OS-modal, no overlay needed), then
        // the byte read happens UNDER the overlay. v51.6: that read is now a
        // ranged reader — only the container's directory + JSON entries cross
        // the bridge; the multi-hundred-MB payload region stays on disk and
        // hydrates from byte ranges after the editor is up.
        const picked = await nativeProjectFileBridge.beginOpenProject();
        if (picked === null) return;
        await openWithOverlay(async () => {
          openTraceBegin('read');
          let pair: RangedReaderPair;
          try {
            // v51.5/51.6: the trace id makes every open-time range print its
            // own [Studio][OpenTrace] stage=native-range line into the
            // terminal. v51.7: the hydration sibling omits it — the pump
            // tells its story with one aggregate line instead of ~2×N.
            pair = await createRangedReaderPair(
              nativeProjectFileBridge,
              picked,
              openTraceRef.current?.id,
            );
          } finally {
            openTraceEnd('read');
          }
          return mountRangedProject(
            pair.open,
            picked.fileName,
            {
              mode: 'native',
              file: picked,
            },
            pair.hydration,
          );
        }, picked.fileName);
        return;
      }
      const picked = await openProjectFile();
      if (picked === null) {
        openInputRef.current?.click();
        return;
      }
      await loadProjectBlob(picked.file, picked.fileName, picked.handle);
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'name' in error &&
        (error as { name?: unknown }).name === 'AbortError'
      ) {
        return;
      }
      notify(`Cannot open project: ${formatInvokeError(error)}`, 'error');
    }
  }, [loadProjectBlob, mountRangedProject, notify, openWithOverlay]);

  const onOpenFileInput = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (file !== undefined) void loadProjectBlob(file, file.name, null);
    },
    [loadProjectBlob],
  );

  const saveProjectAsImpl = useCallback(async (): Promise<boolean> => {
    const trace = createSaveTrace('save-as');
    try {
      finishPendingInteraction();
      // v49: segments payload — the Tauri branch flattens it once for the
      // native bridge, the browser branch streams it into the file writable.
      const payload = await store.serializeContainerWrite(trace);
      if (isTauriRuntime()) {
        // v52.18: the payload STREAMS in bounded chunks. The old path
        // flattened the whole archive into one `Uint8Array` and shipped it
        // as a single raw IPC body — with ~600 imported images that is a
        // ~1 GB buffer in the JS heap plus a ~1 GB IPC request on top of the
        // renderer's texture budget, and the measured result was an
        // OOM-killed renderer: a black window that ignores its Close button.
        // Now Rust assembles the temp file chunk by chunk and only the
        // commit performs the flush + atomic replace — and `onProgress`
        // feeds the save overlay, so a first full write shows real
        // percentages instead of a spinner that looks hung.
        trace.mark('tauri-invoke', 'start');
        trace.mark('native-write', 'start');
        const result = await nativeProjectFileBridge.saveProjectAsStreamed(
          projectFileName,
          payload,
          {
            traceId: trace.id,
            onProgress: handleSaveProgress,
          },
        );
        trace.mark('native-write', 'end');
        trace.mark('tauri-invoke', 'end');
        if (result === null) return false;
        if (result.nativeWriteMs !== undefined) trace.record('native-write', result.nativeWriteMs);
        nativeProjectFileRef.current = result.file;
        projectHandleRef.current = null;
        // v51: the full write's layout travels with the native ref — the next
        // Save to this file can be tail-only.
        containerLayoutRef.current = { kind: 'native', file: result.file, layout: payload.layout };
        setProjectFileName(result.fileName);
        // Rust returns only after the complete TypeScript-provided payload has
        // been atomically replaced. Saved-state mutation stays after that point.
        store.markContainerSaved();
        clearAutosaveSnapshot();
        await updateNativeRecent(result.file, result.fileName, 'saved');
        notify(`Saved ${result.fileName}`, 'success');
        return true;
      }
      trace.mark('browser-write', 'start');
      // v49: the ZIP segments stream through the writable — no archive copy.
      // v50.1: the writer reports byte progress for the save overlay.
      const writeStartedAt = performance.now();
      const result = await saveProjectWrite(payload, projectFileName, {
        onProgress: handleSaveProgress,
      });
      trace.mark('browser-write', 'end');
      projectHandleRef.current = result.handle;
      nativeProjectFileRef.current = null;
      containerLayoutRef.current =
        result.handle !== null && result.layout !== null
          ? { kind: 'browser', handle: result.handle, layout: result.layout }
          : null;
      setProjectFileName(result.fileName);
      // The browser picker/download has accepted the complete Blob. A browser
      // download remains an exported copy, not a native atomic replacement.
      store.markContainerSaved();
      clearAutosaveSnapshot();
      notify(
        result.mode === 'download'
          ? `Project download started: ${result.fileName}`
          : `Saved ${result.fileName} — ${saveDurationLabel(writeStartedAt, result.writeMode, payload.byteLength)}`,
        result.mode === 'download' ? 'info' : 'success',
      );
      return true;
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'name' in error &&
        (error as { name?: unknown }).name === 'AbortError'
      ) {
        return false;
      }
      notify(`Save failed: ${formatInvokeError(error)}`, 'error');
      return false;
    } finally {
      trace.finish();
    }
  }, [finishPendingInteraction, handleSaveProgress, notify, projectFileName, store, updateNativeRecent]);

  const saveLegacyProjectImpl = useCallback(async (): Promise<boolean> => {
    try {
      finishPendingInteraction();
      const payload = await store.serializeForSave();
      if (typeof payload !== 'string') throw new Error('legacy Save produced a non-JSON payload');
      if (isTauriRuntime()) {
        const encoded = new TextEncoder().encode(payload);
        const result =
          nativeProjectFileRef.current !== null
            ? await nativeProjectFileBridge.saveProject(nativeProjectFileRef.current, encoded)
            : await nativeProjectFileBridge.saveProjectAs(projectFileName, encoded);
        if (result === null) return false;
        nativeProjectFileRef.current = result.file;
        projectHandleRef.current = null;
        containerLayoutRef.current = null;
        setProjectFileName(result.fileName);
        store.markSaved();
        clearAutosaveSnapshot();
        await updateNativeRecent(result.file, result.fileName, 'saved');
        notify(`Saved ${result.fileName}`, 'success');
        return true;
      }
      const result = await saveFileBlob(
        new Blob([payload], { type: PROJECT_JSON_FILE_TYPE.mime }),
        projectFileName,
        PROJECT_JSON_FILE_TYPE,
        { handle: projectHandleRef.current },
      );
      projectHandleRef.current = result.handle;
      nativeProjectFileRef.current = null;
      // A legacy save writes plain JSON — no container layout to remember.
      containerLayoutRef.current = null;
      setProjectFileName(result.fileName);
      store.markSaved();
      clearAutosaveSnapshot();
      notify(`Saved ${result.fileName}`, 'success');
      return true;
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'name' in error &&
        (error as { name?: unknown }).name === 'AbortError'
      ) {
        return false;
      }
      notify(`Save failed: ${formatInvokeError(error)}`, 'error');
      return false;
    }
  }, [finishPendingInteraction, notify, projectFileName, store, updateNativeRecent]);

  const saveProjectImpl = useCallback(async (): Promise<boolean> => {
    if (store.documentStorageKind === 'legacy-json' || store.documentStorageKind === 'studio-json') {
      return saveLegacyProjectImpl();
    }
    if (isTauriRuntime()) {
      if (nativeProjectFileRef.current === null) {
        return saveProjectAsImpl();
      }
      const trace = createSaveTrace('save');
      const writeStartedAt = performance.now();
      try {
        finishPendingInteraction();
        const payload = await store.serializeContainerWrite(trace);
        // v51: tail-only incremental save on the native path. When the file on
        // disk still matches the tracked layout, Rust copies the untouched
        // asset prefix server-side and the IPC ships only the mutable tail —
        // a doc-only save of a 300 MB project moves kilobytes instead of
        // 300 MB, both across the bridge and on disk.
        const nativeBinding = containerLayoutRef.current;
        const previousLayout =
          nativeBinding !== null && nativeBinding.kind === 'native' ? nativeBinding.layout : null;
        if (previousLayout !== null) {
          const tail = planIncrementalContainerWrite(payload, previousLayout);
          if (tail !== null) {
            const run = await flattenTailRun(tail);
            if (run !== null && run.byteLength < payload.byteLength) {
              try {
                const plan: NativeTailWritePlan = {
                  startPosition: previousLayout.tailOffset,
                  finalSize: tail.byteLength,
                  expectedSourceSize: previousLayout.byteLength,
                };
                trace.mark('tauri-invoke', 'start');
                trace.mark('native-write', 'start');
                const result = await nativeProjectFileBridge.saveProjectTail(
                  nativeProjectFileRef.current,
                  plan,
                  run,
                  trace.id,
                );
                trace.mark('native-write', 'end');
                trace.mark('tauri-invoke', 'end');
                if (result.nativeWriteMs !== undefined) trace.record('native-write', result.nativeWriteMs);
                nativeProjectFileRef.current = result.file;
                projectHandleRef.current = null;
                containerLayoutRef.current = { kind: 'native', file: result.file, layout: tail.layout };
                setProjectFileName(result.fileName);
                store.markContainerSaved();
                clearAutosaveSnapshot();
                await updateNativeRecent(result.file, result.fileName, 'saved');
                notify(
                  `Saved ${result.fileName} — ${saveDurationLabel(writeStartedAt, 'tail', run.byteLength)}`,
                  'success',
                );
                return true;
              } catch {
                // The tail write refused (file changed on disk, stale layout,
                // plan drift) — fall through to the full rewrite below, which
                // remains the authoritative correctness path.
              }
            }
          }
        }
        trace.mark('tauri-invoke', 'start');
        trace.mark('native-write', 'start');
        // v52.18: the full-rewrite fallback streams too — same bounded-chunk
        // contract as Save As above; the tail attempt above already shipped
        // the only small payload on this path.
        const result = await nativeProjectFileBridge.saveProjectStreamed(
          nativeProjectFileRef.current,
          payload,
          {
            traceId: trace.id,
            onProgress: handleSaveProgress,
          },
        );
        trace.mark('native-write', 'end');
        trace.mark('tauri-invoke', 'end');
        if (result.nativeWriteMs !== undefined) trace.record('native-write', result.nativeWriteMs);
        nativeProjectFileRef.current = result.file;
        projectHandleRef.current = null;
        containerLayoutRef.current = { kind: 'native', file: result.file, layout: payload.layout };
        setProjectFileName(result.fileName);
        store.markContainerSaved();
        clearAutosaveSnapshot();
        await updateNativeRecent(result.file, result.fileName, 'saved');
        notify(`Saved ${result.fileName} — ${saveDurationLabel(writeStartedAt, 'full', payload.byteLength)}`, 'success');
        return true;
      } catch (error) {
        if (
          typeof error === 'object' &&
          error !== null &&
          'name' in error &&
          (error as { name?: unknown }).name === 'AbortError'
        ) {
          return false;
        }
        notify(`Save failed: ${formatInvokeError(error)}`, 'error');
        return false;
      } finally {
        trace.finish();
      }
    }
    if (projectHandleRef.current === null) {
      return saveProjectAs();
    }
    const trace = createSaveTrace('save');
    try {
      finishPendingInteraction();
      const payload = await store.serializeContainerWrite(trace);
      trace.mark('browser-write', 'start');
      // v50: when this handle's last save left a compatible layout on disk,
      // the writer only rewrites the mutable tail — asset bytes already on
      // disk are not streamed again.
      const currentHandle = projectHandleRef.current;
      const browserBinding = containerLayoutRef.current;
      const previousLayout =
        browserBinding !== null && browserBinding.kind === 'browser' && browserBinding.handle === currentHandle
          ? browserBinding.layout
          : null;
      const writeStartedAt = performance.now();
      const result = await saveProjectWrite(payload, projectFileName, {
        handle: currentHandle,
        previousLayout,
        // v50.1: streaming progress for the save overlay.
        onProgress: handleSaveProgress,
      });
      trace.mark('browser-write', 'end');
      containerLayoutRef.current =
        result.handle !== null && result.layout !== null
          ? { kind: 'browser', handle: result.handle, layout: result.layout }
          : null;
      setProjectFileName(result.fileName);
      store.markContainerSaved();
      clearAutosaveSnapshot();
      notify(
        `Saved ${result.fileName} — ${saveDurationLabel(writeStartedAt, result.writeMode, payload.byteLength)}`,
        'success',
      );
      return true;
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'name' in error &&
        (error as { name?: unknown }).name === 'AbortError'
      ) {
        return false;
      }
      notify(`Save failed: ${formatInvokeError(error)}`, 'error');
      return false;
    } finally {
      trace.finish();
    }
  }, [
    finishPendingInteraction,
    handleSaveProgress,
    notify,
    projectFileName,
    saveLegacyProjectImpl,
    saveProjectAsImpl,
    store,
    updateNativeRecent,
  ]);

  /**
   * Wraps a save flow with the dot-matrix overlay. The three `*Impl` flows
   * stay un-wrapped so `saveProject` can delegate to Save-As without nesting
   * two overlays; exactly one overlay shows for any user-initiated save.
   */
  const runWithSaveLoader = useCallback(async (task: () => Promise<boolean>): Promise<boolean> => {
    setSaveBusy(true);
    saveStartedAtRef.current = Date.now();
    setSaveProgress(null);
    saveProgressTotalRef.current = 0;
    try {
      return await task();
    } finally {
      const wait = remainingLoaderDelay(saveStartedAtRef.current);
      if (wait > 0) await new Promise((resolve) => window.setTimeout(resolve, wait));
      setSaveBusy(false);
      setSaveProgress(null);
      saveProgressTotalRef.current = 0;
    }
  }, []);

  const saveProjectAs = useCallback(
    (): Promise<boolean> => runWithSaveLoader(saveProjectAsImpl),
    [runWithSaveLoader, saveProjectAsImpl],
  );

  const saveLegacyProject = useCallback(
    (): Promise<boolean> => runWithSaveLoader(saveLegacyProjectImpl),
    [runWithSaveLoader, saveLegacyProjectImpl],
  );

  const saveProject = useCallback(
    (): Promise<boolean> => runWithSaveLoader(saveProjectImpl),
    [runWithSaveLoader, saveProjectImpl],
  );

  const requestCloseProject = useCallback(() => {
    if (editingId !== null || onCloseProject === undefined) return;
    finishPendingInteraction();
    if (store.isDirty) {
      setCloseProjectOpen(true);
      return;
    }
    onCloseProject();
  }, [editingId, finishPendingInteraction, onCloseProject, store]);

  /**
   * v51 — the crash-recovery snapshot pipeline.
   *
   * The v48 flow rebuilt the FULL container every cadence: for a
   * multi-hundred-MB asset library that meant a whole-archive Blob assembly,
   * two full copies through the JS heap and a 300 MB IPC + disk write — the
   * "editor randomly seizes for about a second" mid-work tick.
   *
   * The snapshot is now incremental, in three attempts:
   * 1. Continue the payload's own tail chain (previous autosave layout):
   *    Rust extends the existing payload with only the changed tail.
   * 2. Seed the payload from the natively-bound project file (server-side
   *    copy) and tail against the project's on-disk layout — the first
   *    autosave after an Open is incremental too.
   * 3. Full write: one buffer assembly + one IPC body (rare — new sessions
   *    without a native project file, or after compaction-triggering edits).
   *
   * Documents that refuse container serialization keep the v38.2 JSON
   * fallback. The commit marker always lands AFTER the payload, so a failed
   * write can never turn a stale snapshot into an offered recovery.
   */
  const autosaveLayoutRef = useRef<StudioContainerLayout | null>(null);
  // v52.17: one console line per session for the oversize skip — the tick
  // re-plans cheaply every 30 s, so repeating the warning would only spam.
  const autosaveOversizeWarnedRef = useRef(false);
  const warnOversizeAutosave = (bytes: number): void => {
    if (autosaveOversizeWarnedRef.current) return;
    autosaveOversizeWarnedRef.current = true;
    console.warn(
      `[Studio] autosave skipped: the snapshot payload (${Math.round(bytes / 1e6)} MB) ` +
        `exceeds the ${Math.round(AUTOSAVE_MAX_PAYLOAD_BYTES / 1e6)} MB background budget. ` +
        `Use Save to write this project — after a manual save the incremental ` +
        `tails shrink and autosave resumes.`,
    );
  };
  const writeAutosaveSnapshot = useCallback(async (): Promise<void> => {
    const meta: AutosaveMeta = { schemaVersion: 1, savedAt: Date.now(), displayName: projectFileName };

    const tryTail = async (
      write: Awaited<ReturnType<typeof store.serializeContainerWrite>>,
      layout: StudioContainerLayout,
      seed: NativeProjectFileRef | null,
    ): Promise<boolean> => {
      const tail = planIncrementalContainerWrite(write, layout);
      if (tail === null) return false;
      // v52.17: the guard sits BEFORE the flattening — planning is cheap,
      // while flattenTailRun of an oversized delta allocates the whole run
      // (new Blob(parts) + one Uint8Array) on the main thread. A 629-photo
      // import's first tail was ~1.9 GB of new asset bytes.
      if (tailWriteBytes(tail) > AUTOSAVE_MAX_PAYLOAD_BYTES) {
        warnOversizeAutosave(tailWriteBytes(tail));
        return false;
      }
      const run = await flattenTailRun(tail);
      if (run === null || run.byteLength >= write.byteLength) return false;
      try {
        if (seed !== null) await autosaveBridge.seedFromProject(seed);
        await autosaveBridge.writePayloadTail(
          {
            startPosition: layout.tailOffset,
            finalSize: tail.byteLength,
            expectedSourceSize: layout.byteLength,
          },
          run,
        );
      } catch {
        // Guard refusal (missing/mismatched base, stale layout) — the caller
        // falls through to the next candidate. The marker is untouched, so no
        // half-written state is ever offered for recovery.
        return false;
      }
      autosaveLayoutRef.current = tail.layout;
      await autosaveBridge.writeMeta(meta);
      return true;
    };

    let write: Awaited<ReturnType<typeof store.serializeContainerWrite>>;
    try {
      write = await store.serializeContainerWrite();
    } catch {
      // v38.2 contract: the JSON payload still leaves the building when the
      // container path refuses (e.g. an unreadable asset).
      const payload = await store.serializeForSave();
      const bytes =
        typeof payload === 'string'
          ? new TextEncoder().encode(payload)
          : await blobToBytes(payload);
      // v52.17: same budget for the fallback — a giant JSON assembly must
      // not ship through the IPC either.
      if (bytes.byteLength > AUTOSAVE_MAX_PAYLOAD_BYTES) {
        warnOversizeAutosave(bytes.byteLength);
        autosaveLayoutRef.current = null;
        return;
      }
      await autosaveBridge.write(meta, bytes);
      autosaveLayoutRef.current = null;
      return;
    }

    // Candidate 1: the payload's own chain (zero seeds, smallest possible run).
    if (autosaveLayoutRef.current !== null) {
      const previous = autosaveLayoutRef.current;
      if (await tryTail(write, previous, null)) return;
    }
    // Candidate 2: seed from the bound native project file, then tail.
    const nativeBinding = containerLayoutRef.current;
    if (nativeBinding !== null && nativeBinding.kind === 'native') {
      if (await tryTail(write, nativeBinding.layout, nativeBinding.file)) return;
    }
    // Candidate 3: full snapshot write (one buffer, one atomic replace).
    // v52.17: a full write over the budget never assembles — the buffer
    // itself is the freeze (see AUTOSAVE_MAX_PAYLOAD_BYTES).
    if (write.byteLength > AUTOSAVE_MAX_PAYLOAD_BYTES) {
      warnOversizeAutosave(write.byteLength);
      return;
    }
    const bytes = await flattenWriteSegments(write);
    await autosaveBridge.write(meta, bytes);
    autosaveLayoutRef.current = write.layout;
  }, [projectFileName, store]);

  // Crash-recovery autosave: while the editor is open, a dirty document is
  // snapshotted periodically into the app data directory (Tauri runtime only).
  // Failures are deliberately silent — autosave must never disturb the user —
  // and the slot is cleared on successful saves and explicit discards, so it
  // only ever offers work the user has not consciously resolved.
  //
  // v48 — three cost fixes for a document carrying a large asset library
  // (the "editor randomly seizes for about a second" report):
  // 1. The runtime check happens BEFORE the snapshot is built. The old code
  //    built a multi-hundred-megabyte container first and only then let
  //    write() no-op outside Tauri — a fully wasted main-thread zip assembly
  //    every 30 s in the browser build.
  // 2. A hidden tab postpones its tick; the next visible cadence picks the
  //    work up. Refocusing used to collide with an in-flight snapshot.
  // 3. Adaptive backoff: a snapshot that took a long time to build schedules
  //    a cooldown, so a 300 MB document backs off to a snapshot every few
  //    minutes instead of seizing once every 30 s. Small documents (fast
  //    snapshots) keep the stock 30 s cadence.
  useEffect(() => {
    const slowSnapshotUntilRef = { current: 0 };
    const timer = window.setInterval(() => {
      // v48: availability FIRST — building the snapshot before this check
      // spent a full container assembly per tick in runtimes where the
      // write could never land.
      if (!autosaveBridge.isAvailable()) return;
      if (document.hidden) return;
      if (autosaveWritingRef.current || editingId !== null || !store.isDirty) return;
      // v47: a bulk import in flight must not pay for a whole-container
      // snapshot mid-decode — that collision was felt as a ~1 s seize in the
      // middle of a large import. The snapshot waits for the next cadence.
      if (isImportFlightOpen() || store.hasOpenTransaction) return;
      if (performance.now() < slowSnapshotUntilRef.current) return;
      autosaveWritingRef.current = true;
      void (async () => {
        try {
          const startedAt = performance.now();
          await writeAutosaveSnapshot();
          const buildMs = performance.now() - startedAt;
          // A build slower than ~1/4 of the cadence is a felt freeze; back
          // off proportionally (300 ms → ~2.4 min quiet, capped at 5 min).
          // v51: incremental snapshots rarely come near this — the tail run
          // is kilobytes and the prefix copy runs on the Rust side.
          if (buildMs > AUTOSAVE_INTERVAL_MS / 4) {
            slowSnapshotUntilRef.current =
              performance.now() + Math.min(buildMs * 480, 5 * 60_000);
          }
          // A save may have completed while the snapshot was in flight; a
          // clean document must not leave a stale recovery copy behind.
          if (!store.isDirty) await autosaveBridge.clear();
        } catch {
          // Autosave is best-effort by contract.
        } finally {
          autosaveWritingRef.current = false;
        }
      })();
    }, AUTOSAVE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [editingId, store, writeAutosaveSnapshot]);

  // Closing the whole app (title-bar X, Alt+F4) meets the same unsaved-changes
  // guard as closing a project: Tauri delivers the OS close as a request, the
  // guard vetoes it while the document is dirty, and the dialog decides.
  useEffect(
    () =>
      watchAppClose(appCloseWindow, {
        // A live read: the getter runs at close-request time, so the guard
        // always sees the document state of that exact moment.
        isDirty: () => store.isDirty,
        onConfirmNeeded: () => {
          finishPendingInteraction();
          setAppCloseOpen(true);
        },
      }),
    [finishPendingInteraction, store],
  );

  /** Leaves through the exit dialog: window destroyed, process ends. */
  const exitApp = useCallback(() => {
    setAppCloseOpen(false);
    void (async () => {
      // "Exit without saving" must never be silent data loss: a fresh recovery
      // snapshot is left behind so the next launch can offer it from the Start
      // Center. A clean document (e.g. Save and exit) destroys immediately.
      if (store.isDirty) {
        try {
          await writeAutosaveSnapshot();
        } catch {
          // The exit proceeds regardless; snapshot writing is best effort.
        }
      }
      await destroyAppWindow(appCloseWindow);
    })();
  }, [store, writeAutosaveSnapshot]);

  const requestNewDocument = useCallback(() => {
    if (editingId === null) setNewDocumentOpen(true);
  }, [editingId]);

  const fileCommandContext = useMemo<FileCommandContext>(
    () => ({
      newDocument: requestNewDocument,
      closeProject: requestCloseProject,
      open: () => {
        if (editingId === null) void openProject();
      },
      importImage: () => {
        if (editingId === null) canvasStageRef.current?.openImagePicker();
      },
      export: () => {
        if (editingId === null) setExportOpen(true);
      },
      save: () => {
        if (editingId === null) void saveProject();
      },
      saveAs: () => {
        if (editingId === null) void saveProjectAs();
      },
    }),
    [
      editingId,
      openProject,
      requestCloseProject,
      requestNewDocument,
      saveProject,
      saveProjectAs,
    ],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Prototype Present player and Image Editor modal own all keyboard input while open.
      if (playerOpen || imageEditorState !== null) return;
      const target = event.target;
      const meta = event.metaKey || event.ctrlKey;
      // Ctrl/Cmd+Alt+Enter launches the interactive Prototype player (Figma-standard).
      if (meta && event.altKey && event.key === 'Enter' && editingId === null) {
        event.preventDefault();
        openPrototypePlayer();
        return;
      }
      // Letter shortcuts use physical key codes, not characters: on a non-Latin
      // layout (e.g. Persian) the Z position reports a different character.
      const code = event.code;
      // `code` is layout-independent, while the key fallback keeps synthetic
      // events and browsers with incomplete KeyboardEvent.code support working.
      const isKey = (expectedCode: string, expectedKey: string): boolean =>
        code === expectedCode || event.key.toLowerCase() === expectedKey;
      const isUndoKey = isKey('KeyZ', 'z');
      const isRedoKey = isKey('KeyY', 'y');

      // File shortcuts are handled before text-entry guards. Ctrl/Cmd+S must
      // never fall through to the browser's "save page" action, even when a
      // panel input or inline editor currently owns focus.
      const isFileShortcut =
        meta &&
        (isKey('KeyN', 'n') ||
          isKey('KeyO', 'o') ||
          isKey('KeyS', 's') ||
          isKey('KeyE', 'e'));
      if (isFileShortcut) {
        event.preventDefault();
        if (editingId === null) {
          if (isKey('KeyN', 'n')) {
            void fileCommandRegistry.execute(FILE_COMMAND_IDS.newDocument, fileCommandContext);
          } else if (isKey('KeyO', 'o')) {
            void fileCommandRegistry.execute(FILE_COMMAND_IDS.open, fileCommandContext);
          } else if (isKey('KeyE', 'e')) {
            void fileCommandRegistry.execute(FILE_COMMAND_IDS.export, fileCommandContext);
          } else {
            const commandId = event.shiftKey ? FILE_COMMAND_IDS.saveAs : FILE_COMMAND_IDS.save;
            void fileCommandRegistry.execute(commandId, fileCommandContext);
          }
        }
        return;
      }

      // Command palette toggle — works even while the palette input owns
      // focus (it is a panel field, whose guard below would eat the key).
      // Ctrl+Alt+K stays Create component; Ctrl+K is the palette.
      if (meta && code === 'KeyK' && !event.altKey && editingId === null) {
        event.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      // While a modal owns the screen it owns the keyboard: nothing else in
      // the shell may react (tool letters, nudges, Escape-deselect). Escape
      // closes either modal regardless of where focus currently sits.
      if (paletteOpen) {
        if (event.key === 'Escape') {
          event.preventDefault();
          setPaletteOpen(false);
        }
        return;
      }
      if (shortcutsOpen) {
        if (event.key === 'Escape') setShortcutsOpen(false);
        return;
      }
      if (!meta && !event.repeat && event.key === '?' && editingId === null) {
        event.preventDefault();
        setShortcutsOpen(true);
        return;
      }

      const inTextEntry =
        target instanceof HTMLElement &&
        (target.tagName === 'TEXTAREA' || target.isContentEditable);
      // Panel fields: everything stays quiet (typing a name must not fire tool
      // shortcuts) *except* history, which the field opts into by preventing
      // the browser's own text undo. The inline text editor keeps its own.
      const inPanelField =
        !inTextEntry && target instanceof HTMLInputElement;
      if (inTextEntry) return;
      if (inPanelField && !(meta && (isUndoKey || isRedoKey))) return;
      if (meta && isUndoKey) {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (meta && isRedoKey) {
        event.preventDefault();
        redo();
        return;
      }
      // In EcoFlow / Code modes, ALL Design editing shortcuts (Shift+A Auto Layout, Group,
      // Duplicate, Align, Copy/Paste/Delete/Escape/Tools) yield completely to the active
      // workspace while keeping Undo/Redo/Save/Present active.
      if (workspaceModeRef.current === 'ecoflow' || workspaceModeRef.current === 'code') return;
      if (meta && code === 'KeyG') {
        event.preventDefault();
        if (editingId === null) {
          if (event.shiftKey) ungroupSelected();
          else groupSelected();
        }
        return;
      }
      if (!meta && event.shiftKey && code === 'KeyA') {
        event.preventDefault();
        if (editingId === null && selection.length > 0) {
          if (event.altKey) {
            store.transact('Remove Auto Layout', () => {
              for (const id of selection) {
                const n = store.getNode(id);
                if (isAutoLayoutFrame(n)) {
                  store.removeAutoLayout(id);
                }
              }
            });
          } else {
            const wrappedId = store.wrapInAutoLayout(selection);
            if (wrappedId !== null) setSelection([wrappedId]);
          }
        }
        return;
      }
      if (meta && event.altKey && code === 'KeyK') {
        event.preventDefault();
        if (editingId === null && selection.length === 1) {
          const id = selection[0];
          if (id !== undefined) createComponent(id);
        }
        return;
      }
      if (meta && code === 'KeyD') {
        // Always swallowed: browsers steal Ctrl/Cmd+D for bookmarks.
        event.preventDefault();
        if (editingId === null) duplicateSelected();
        return;
      }
      // Distribute — Ctrl/Cmd+Alt+H / Ctrl/Cmd+Alt+V (Figma-compatible).
      // Checked before copy/paste so Alt never leaks into plain Ctrl+V paste.
      if (meta && event.altKey && (code === 'KeyH' || code === 'KeyV')) {
        event.preventDefault();
        if (editingId === null) {
          alignSelected(code === 'KeyH' ? 'distribute-horizontal' : 'distribute-vertical');
        }
        return;
      }
      // Align — bare Alt+letter (Figma-compatible). Must run before the tool
      // letters below: Alt+H aligns horizontal centres, it must not switch to
      // the pan tool. The physical key code keeps Persian layouts working.
      if (event.altKey && !meta && !event.repeat) {
        const operation = ALIGN_KEYS[code];
        if (operation !== undefined) {
          event.preventDefault();
          if (editingId === null) alignSelected(operation);
          return;
        }
      }
      if (meta && code === 'KeyC') {
        event.preventDefault();
        if (editingId === null) copySelection();
        return;
      }
      if (meta && code === 'KeyX') {
        event.preventDefault();
        if (editingId === null) cutSelection();
        return;
      }
      if (meta && code === 'KeyV') {
        event.preventDefault();
        if (editingId === null) pasteClipboard();
        return;
      }
      // Ctrl/Cmd+A — select all. Always swallowed: the browser's native
      // select-everything must never land on the canvas shell. Panel fields
      // and the inline text editor keep theirs via the guards above.
      if (meta && code === 'KeyA') {
        event.preventDefault();
        if (editingId === null) selectAll();
        return;
      }
      if (meta && code === 'BracketRight') {
        // Browsers steal these for history navigation; always swallowed.
        event.preventDefault();
        if (editingId === null) {
          if (event.shiftKey) reorderSelected('front', 'Bring to front');
          else reorderSelected('forward', 'Bring forward');
        }
        return;
      }
      if (meta && code === 'BracketLeft') {
        event.preventDefault();
        if (editingId === null) {
          if (event.shiftKey) reorderSelected('back', 'Send to back');
          else reorderSelected('backward', 'Send backward');
        }
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (editingId !== null) return;
        // In Prototype mode, Delete/Backspace removes the selected connection wire first
        // instead of destroying the whole design layer (Figma behavior).
        if (inspectorTab === 'prototype' && selectedInteractionId !== null) {
          let ownerId: NodeId | null = null;
          const primaryId = selection[0];
          if (
            primaryId !== undefined &&
            store.nodes[primaryId]?.interactions?.some((i) => i.id === selectedInteractionId)
          ) {
            ownerId = primaryId;
          } else {
            for (const n of Object.values(store.nodes)) {
              if (n.interactions?.some((i) => i.id === selectedInteractionId)) {
                ownerId = n.id;
                break;
              }
            }
          }
          if (ownerId !== null) {
            event.preventDefault();
            store.removeInteraction(ownerId, selectedInteractionId);
            setSelectedInteractionId(null);
            return;
          }
        }
        if (selection.length === 0) return;
        event.preventDefault();
        removeNodes(selection);
        return;
      }
      if (event.key === 'Enter') {
        // Enter drills into a lone selected group: its topmost child (last in
        // paint order) becomes the selection, Figma-style. Every other Enter
        // use — text editing, rename fields — keeps its own behaviour.
        if (editingId !== null || selection.length !== 1) return;
        const sole = selection[0];
        const node = sole !== undefined ? store.nodes[sole] : undefined;
        if (node?.type !== 'group' || node.children.length === 0) return;
        event.preventDefault();
        const topmost = node.children[node.children.length - 1];
        if (topmost !== undefined) setSelection([topmost]);
        return;
      }
      if (event.key === 'Escape') {
        // A move drag eats Escape to cancel itself; otherwise Escape walks the
        // hierarchy for both single and multi-selections sharing a parent
        // group/frame, and deselects at top level.
        if (dragCancelRef.current?.() === true) return;
        if (editingId === null && selection.length > 0) {
          const next = escapeSelectionStep(store.nodes, store.rootId, selection);
          setSelection(next);
          return;
        }
        setSelection([]);
        return;
      }
      if (!meta && !event.repeat && event.key === ' ') {
        event.preventDefault();
        if (workspaceModeRef.current === 'ecomotion') {
          setEcoMotionPlaying((p) => !p);
          return;
        }
        setSpaceHeld(true);
        return;
      }
      if (!meta && workspaceModeRef.current === 'ecomotion') {
        if (event.key === 'Home') {
          event.preventDefault();
          setEcoMotionPlaying(false);
          setEcoMotionPlayheadMs(0);
          return;
        }
        if (event.key === ',' || event.key === '.') {
          event.preventDefault();
          const step = event.shiftKey ? 50 : 10;
          const activeTarget =
            ecoMotionTargetIdRef.current !== null
              ? store.nodes[ecoMotionTargetIdRef.current]
              : undefined;
          const activeClip =
            activeTarget?.motion !== undefined
              ? getMotionClip(activeTarget.motion, ecoMotionClipId)
              : undefined;
          const maxDur =
            activeClip !== undefined ? clipDurationMs(activeClip, ecoMotionTrack) : 10000;
          setEcoMotionPlaying(false);
          setEcoMotionPlayheadMs((prev) =>
            Math.max(0, Math.min(maxDur, prev + (event.key === '.' ? step : -step))),
          );
          return;
        }
        if (code === 'KeyK' && selection.length > 0 && ecoMotionTargetIdRef.current !== null) {
          event.preventDefault();
          const rootId = ecoMotionTargetIdRef.current;
          const selId = selection[0]!;
          const baseNode = store.nodes[selId];
          const liveNode = renderedNodesRef.current[selId] ?? baseNode;
          if (baseNode !== undefined && liveNode !== undefined) {
            const channels: readonly MotionPropertyChannel[] = [
              'x',
              'y',
              'width',
              'height',
              'rotation',
            ];
            for (const ch of channels) {
              const liveVal = extractChannelValue(liveNode, ch);
              const baseVal = extractChannelValue(baseNode, ch);
              if (liveVal === null || baseVal === null) continue;
              store.upsertMotionChannelKeyframe(
                rootId,
                {
                  targetNodeId: selId,
                  channel: ch,
                  timeMs: ecoMotionPlayheadMsRef.current,
                  value: liveVal,
                  seedBaseValue: baseVal,
                },
                ecoMotionClipIdRef.current,
                ecoMotionTrackRef.current,
              );
            }
          }
          return;
        }
      }
      if (meta && event.shiftKey && !event.altKey && (code === 'KeyH' || code === 'KeyL')) {
        if (editingId === null && selection.length > 0) {
          event.preventDefault();
          const roots = topLevelIds(store.nodes, selection);
          if (roots.length > 0) {
            if (code === 'KeyH') {
              const anyVisible = roots.some((id) => store.nodes[id]?.visible !== false);
              store.transact(anyVisible ? 'Hide' : 'Show', () => {
                for (const id of roots) store.setVisible(id, !anyVisible);
              });
            } else {
              const anyUnlocked = roots.some((id) => store.nodes[id]?.locked !== true);
              store.transact(anyUnlocked ? 'Lock' : 'Unlock', () => {
                for (const id of roots) store.setLocked(id, anyUnlocked);
              });
            }
          }
        }
        return;
      }
      if (!meta && event.shiftKey && !event.altKey && (code === 'KeyH' || code === 'KeyV')) {
        if (selection.length > 0) {
          event.preventDefault();
          flipSelected(code === 'KeyH' ? 'horizontal' : 'vertical');
        }
        return;
      }
      if (!meta && !event.shiftKey && !event.altKey && code === 'KeyV') {
        setTool('select');
        return;
      }
      if (!meta && !event.shiftKey && !event.altKey && code === 'KeyK') {
        setTool('scale');
        return;
      }
      if (!meta && !event.shiftKey && !event.altKey && code === 'KeyH') {
        setTool('pan');
        return;
      }
      if (!meta && code === 'KeyR') {
        // v36.8: R arms the shared Shapes tool with the rectangle kind —
        // Figma's model. There is no separate rectangle tool button anymore.
        setShapeKind('rectangle');
        setTool('shape');
        return;
      }
      if (!meta && code === 'KeyO') {
        setShapeKind('ellipse');
        setTool('shape');
        return;
      }
      if (!meta && code === 'KeyF') {
        setTool('frame');
        return;
      }
      if (!meta && code === 'KeyT') {
        setTool('text');
        return;
      }
      if (!meta && !event.altKey && code === 'KeyL') {
        setTool('line');
        return;
      }
      if (!meta && code === 'KeyP') {
        setTool('pen');
        return;
      }
      if (!meta && event.key.startsWith('Arrow')) {
        event.preventDefault();
        // Phase 1.1: When a single in-flow child inside an Auto Layout container
        // is selected, Arrow keys reorder it across sibling slots instead of
        // nudging x/y (which the Auto Layout solver immediately snaps back).
        if (selection.length === 1) {
          const selId = selection[0]!;
          const selNode = store.getNode(selId);
          const parentNode =
            selNode !== undefined && selNode.parent !== null
              ? store.getNode(selNode.parent)
              : undefined;
          if (
            selNode !== undefined &&
            !selNode.locked &&
            parentNode !== undefined &&
            isAutoLayoutFrame(parentNode) &&
            effectiveLayoutPositioning(selNode) === 'auto'
          ) {
            const mode = parentNode.layoutMode;
            const rev = parentNode.layoutReverse === true ? -1 : 1;
            const inFlowIds = parentNode.children.filter((cid) => {
              const cn = store.getNode(cid);
              return cn !== undefined && cn.visible && effectiveLayoutPositioning(cn) === 'auto';
            });
            const flowIdx = inFlowIds.indexOf(selId);
            if (flowIdx !== -1 && inFlowIds.length > 1) {
              let deltaFlow = 0;
              if (mode === 'horizontal' || mode === 'wrap') {
                if (event.key === 'ArrowLeft') deltaFlow = -1 * rev;
                else if (event.key === 'ArrowRight') deltaFlow = 1 * rev;
              } else if (mode === 'vertical') {
                if (event.key === 'ArrowUp') deltaFlow = -1 * rev;
                else if (event.key === 'ArrowDown') deltaFlow = 1 * rev;
              } else if (mode === 'grid') {
                const cols = effectiveGridColumns(parentNode);
                if (event.key === 'ArrowLeft') deltaFlow = -1 * rev;
                else if (event.key === 'ArrowRight') deltaFlow = 1 * rev;
                else if (event.key === 'ArrowUp') deltaFlow = -cols * rev;
                else if (event.key === 'ArrowDown') deltaFlow = cols * rev;
              }
              if (deltaFlow !== 0) {
                const targetFlowIdx = Math.max(
                  0,
                  Math.min(inFlowIds.length - 1, flowIdx + deltaFlow),
                );
                if (targetFlowIdx !== flowIdx) {
                  const targetSiblingId = inFlowIds[targetFlowIdx]!;
                  const targetParentIdx = parentNode.children.indexOf(targetSiblingId);
                  if (targetParentIdx !== -1) {
                    store.reorder(selId, targetParentIdx, 'Reorder item');
                  }
                }
                return;
              }
            }
          }
        }
        const step = event.shiftKey ? NUDGE_BIG_PX : NUDGE_PX;
        if (event.key === 'ArrowLeft') nudge(-step, 0);
        else if (event.key === 'ArrowRight') nudge(step, 0);
        else if (event.key === 'ArrowUp') nudge(0, -step);
        else if (event.key === 'ArrowDown') nudge(0, step);
        return;
      }
      if (meta && (code === 'Equal' || code === 'NumpadAdd')) {
        event.preventDefault();
        canvasStageRef.current?.zoomAtViewportCenter(1.25);
        return;
      }
      if (meta && (code === 'Minus' || code === 'NumpadSubtract')) {
        event.preventDefault();
        canvasStageRef.current?.zoomAtViewportCenter(1 / 1.25);
        return;
      }
      if (meta && !event.shiftKey && !event.altKey && (code === 'Digit0' || code === 'Numpad0')) {
        event.preventDefault();
        canvasStageRef.current?.zoomToViewportCenter(1);
        return;
      }
      if (meta && event.shiftKey && !event.repeat && code === 'Semicolon') {
        event.preventDefault();
        toggleSmartGuides();
        return;
      }
      // v38.1 — Figma-style zoom jumps: Shift+1 fits all artboards, Shift+0
      // resets to 100%. v39 — Shift+2 frames the selection. Physical digit
      // codes keep non-Latin layouts working.
      if (
        !meta &&
        event.shiftKey &&
        !event.repeat &&
        (code === 'Digit1' || code === 'Digit0' || code === 'Digit2')
      ) {
        event.preventDefault();
        if (editingId === null) {
          if (code === 'Digit1') canvasStageRef.current?.fitArtboards();
          else if (code === 'Digit0') canvasStageRef.current?.zoomToViewportCenter(1);
          else canvasStageRef.current?.zoomToSelection();
        }
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === ' ') setSpaceHeld(false);
    };
    const onBlur = () => setSpaceHeld(false);

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [
    redo,
    undo,
    removeNodes,
    selection,
    nudge,
    editingId,
    fileCommandContext,
    fileCommandRegistry,
    duplicateSelected,
    groupSelected,
    ungroupSelected,
    createComponent,
    copySelection,
    cutSelection,
    pasteClipboard,
    selectAll,
    reorderSelected,
    saveProject,
    paletteOpen,
    shortcutsOpen,
    playerOpen,
    imageEditorState,
    openPrototypePlayer,
    inspectorTab,
    selectedInteractionId,
    store,
    toggleSmartGuides,
  ]);

  const effectiveTool = spaceHeld ? 'pan' : tool;
  const draftCanUndo = penHistoryRef.current?.canUndo() === true;
  const draftCanRedo = penHistoryRef.current?.canRedo() === true;

  /**
   * The command palette's entries. Built per render from live shell state so
   * enablement tracks the current selection; `run` closures stay fresh and
   * the palette itself holds no shell logic.
   */
  const paletteCommands = useMemo<readonly PaletteCommand[]>(() => {
    const canEditObjects = editingId === null && selection.length > 0;
    const sole = selection.length === 1 ? selection[0] : undefined;
    const soleNode = sole !== undefined ? store.getNode(sole) : undefined;
    const selectAllCount = selectableContentIds(store.nodes, store.rootId, artboardIdSet).length;
    const fileGroup = 'File';
    const editGroup = 'Edit';
    const objectGroup = 'Object';
    const toolGroup = 'Tools';
    const viewGroup = 'View';
    return [
      {
        id: 'file.new',
        label: 'New document',
        group: fileGroup,
        shortcut: 'Ctrl+N',
        enabled: editingId === null,
        run: requestNewDocument,
      },
      {
        id: 'file.open',
        label: 'Open…',
        group: fileGroup,
        shortcut: 'Ctrl+O',
        enabled: editingId === null,
        run: () => void openProject(),
      },
      {
        id: 'file.import-image',
        label: 'Import image…',
        group: fileGroup,
        enabled: editingId === null,
        run: () => canvasStageRef.current?.openImagePicker(),
      },
      {
        id: 'file.save',
        label: 'Save',
        group: fileGroup,
        shortcut: 'Ctrl+S',
        enabled: editingId === null,
        run: () => void saveProject(),
      },
      {
        id: 'file.save-as',
        label: 'Save as…',
        group: fileGroup,
        shortcut: 'Ctrl+Shift+S',
        enabled: editingId === null,
        run: () => void saveProjectAs(),
      },
      {
        id: 'file.export',
        label: 'Export…',
        group: fileGroup,
        shortcut: 'Ctrl+E',
        enabled: editingId === null,
        run: () => setExportOpen(true),
      },
      {
        id: 'edit.undo',
        label: 'Undo',
        group: editGroup,
        shortcut: 'Ctrl+Z',
        enabled: store.canUndo,
        run: undo,
      },
      {
        id: 'edit.redo',
        label: 'Redo',
        group: editGroup,
        shortcut: 'Ctrl+Y',
        enabled: store.canRedo,
        run: redo,
      },
      {
        id: 'edit.copy',
        label: 'Copy',
        group: editGroup,
        shortcut: 'Ctrl+C',
        enabled: canEditObjects,
        run: copySelection,
      },
      {
        id: 'edit.cut',
        label: 'Cut',
        group: editGroup,
        shortcut: 'Ctrl+X',
        enabled: canEditObjects,
        run: cutSelection,
      },
      {
        id: 'edit.paste',
        label: 'Paste',
        group: editGroup,
        shortcut: 'Ctrl+V',
        enabled: editingId === null && hasClipboard,
        run: pasteClipboard,
      },
      {
        id: 'edit.duplicate',
        label: 'Duplicate',
        group: editGroup,
        shortcut: 'Ctrl+D',
        enabled: canEditObjects,
        run: duplicateSelected,
      },
      {
        id: 'edit.delete',
        label: 'Delete selection',
        group: editGroup,
        shortcut: 'Del',
        enabled: canEditObjects,
        run: () => removeNodes(selection),
      },
      {
        // v38.2 — Select all targets the document's content (artboard children
        // and pasteboard items, visible + unlocked); the artboard sheets stay
        // out, so Ctrl+A → Delete can never wipe the canvas. Greyed when no
        // content is selectable.
        id: 'edit.select-all',
        label: 'Select all',
        group: editGroup,
        shortcut: 'Ctrl+A',
        enabled: editingId === null && selectAllCount > 0,
        run: selectAll,
      },
      {
        // v38: the Windows/Adobe convention — app preferences at the bottom
        // of the Edit menu. The header gear is gone; this is Settings' home.
        id: 'edit.settings',
        label: 'Settings…',
        group: editGroup,
        shortcut: 'Ctrl+,',
        enabled: true,
        run: () => openSettingsSection('general'),
      },
      {
        id: 'edit.ecobot-settings',
        label: 'EcoBot Settings…',
        group: editGroup,
        enabled: true,
        run: () => openSettingsSection('ecobot'),
      },
      {
        id: 'object.group',
        label: 'Group selection',
        group: objectGroup,
        shortcut: 'Ctrl+G',
        enabled: editingId === null && selection.length > 1,
        run: groupSelected,
      },
      {
        id: 'object.ungroup',
        label: 'Ungroup',
        group: objectGroup,
        shortcut: 'Ctrl+Shift+G',
        enabled: canEditObjects,
        run: ungroupSelected,
      },
      {
        id: 'object.component',
        label: 'Create component',
        group: objectGroup,
        shortcut: 'Ctrl+Alt+K',
        enabled:
          sole !== undefined &&
          editingId === null &&
          soleNode !== undefined &&
          store.getComponentForRoot(sole) === undefined,
        run: () => {
          if (sole !== undefined) createComponent(sole);
        },
      },
      {
        id: 'object.instance',
        label: 'Create instance',
        group: objectGroup,
        enabled:
          sole !== undefined &&
          editingId === null &&
          store.getComponentForRoot(sole) !== undefined,
        run: () => {
          if (sole !== undefined) createInstance(sole);
        },
      },
      {
        id: 'object.front',
        label: 'Bring to front',
        group: objectGroup,
        shortcut: 'Ctrl+Shift+]',
        enabled: canEditObjects,
        run: () => reorderSelected('front', 'Bring to front'),
      },
      {
        id: 'object.forward',
        label: 'Bring forward',
        group: objectGroup,
        shortcut: 'Ctrl+]',
        enabled: canEditObjects,
        run: () => reorderSelected('forward', 'Bring forward'),
      },
      {
        id: 'object.backward',
        label: 'Send backward',
        group: objectGroup,
        shortcut: 'Ctrl+[',
        enabled: canEditObjects,
        run: () => reorderSelected('backward', 'Send backward'),
      },
      {
        id: 'object.back',
        label: 'Send to back',
        group: objectGroup,
        shortcut: 'Ctrl+Shift+[',
        enabled: canEditObjects,
        run: () => reorderSelected('back', 'Send to back'),
      },
      {
        id: 'object.flip-horizontal',
        label: 'Flip horizontal',
        group: objectGroup,
        shortcut: 'Shift+H',
        enabled: canEditObjects,
        run: () => flipSelected('horizontal'),
      },
      {
        id: 'object.flip-vertical',
        label: 'Flip vertical',
        group: objectGroup,
        shortcut: 'Shift+V',
        enabled: canEditObjects,
        run: () => flipSelected('vertical'),
      },
      ...ALIGN_OPERATIONS.map((operation) => ({
        id: `object.align.${operation}`,
        label: ALIGN_LABELS[operation],
        group: objectGroup,
        shortcut: ALIGN_SHORTCUTS[operation],
        enabled: canPlanAlignment(store.nodes, selection, operation),
        run: () => alignSelected(operation),
      })),
      ...BOOLEAN_COMMANDS.map(([commandId, label]) => ({
        id: `object.boolean.${commandId}`,
        label,
        group: objectGroup,
        enabled: booleanEnabled,
        run: () => executeBoolean(commandId),
      })),
      ...(
        [
          ['select', 'Move / select tool (V)'],
          ['scale', 'Scale tool (K)'],
          ['pan', 'Hand tool (H)'],
          ['frame', 'Frame tool (F)'],
          // v36.8: rectangle/ellipse ride the shared Shapes tool (R/O arm
          // their kind), so the palette lists one shape entry.
          ['shape', 'Shapes tool — last picked kind (R / O)'],
          ['line', 'Line tool (L)'],
          ['pen', 'Pen tool (P)'],
          ['text', 'Text tool (T)'],
        ] as const
      ).map(([toolId, label]) => ({
        id: `tool.${toolId}`,
        label,
        group: toolGroup,
        enabled: editingId === null,
        run: () => setTool(toolId),
      })),
      {
        id: 'view.zoom-in',
        label: 'Zoom in',
        group: viewGroup,
        shortcut: 'Ctrl+=',
        enabled: true,
        run: () => canvasStageRef.current?.zoomAtViewportCenter(1.25),
      },
      {
        id: 'view.zoom-out',
        label: 'Zoom out',
        group: viewGroup,
        shortcut: 'Ctrl+-',
        enabled: true,
        run: () => canvasStageRef.current?.zoomAtViewportCenter(1 / 1.25),
      },
      {
        // v38: the same fit the canvas corner button and the per-document
        // mount effect already perform, now reachable from the menu/palette.
        // v38.1: Figma's Shift+1 jump added on top.
        id: 'view.zoom-fit',
        label: 'Zoom to fit',
        group: viewGroup,
        shortcut: 'Shift+1',
        enabled: true,
        run: () => canvasStageRef.current?.fitArtboards(),
      },
      {
        id: 'view.zoom-100',
        label: 'Zoom to 100%',
        group: viewGroup,
        shortcut: 'Shift+0',
        enabled: true,
        run: () => canvasStageRef.current?.zoomToViewportCenter(1),
      },
      {
        // v39: Figma's Shift+2 — frame what is selected, not the whole page.
        id: 'view.zoom-selection',
        label: 'Zoom to selection',
        group: viewGroup,
        shortcut: 'Shift+2',
        enabled: selection.length > 0,
        run: () => canvasStageRef.current?.zoomToSelection(),
      },
      {
        id: 'view.smart-guides',
        label: smartGuidesEnabled ? '✓ Smart Guides' : 'Smart Guides',
        group: viewGroup,
        shortcut: 'Ctrl+Shift+;',
        enabled: true,
        run: toggleSmartGuides,
      },
      {
        id: 'view.shortcuts',
        label: 'Keyboard shortcuts',
        group: viewGroup,
        shortcut: '?',
        enabled: true,
        run: () => setShortcutsOpen(true),
      },
      {
        id: 'object.animate-ecomotion',
        label: 'Animate in EcoMotion',
        group: objectGroup,
        enabled: artboards.length > 0 && editingId === null,
        run: () => handleWorkspaceModeChange('ecomotion'),
      },
      {
        id: 'object.wire-ecoflow',
        label: 'Wire interactions in EcoFlow',
        group: objectGroup,
        enabled: artboards.length > 0 && editingId === null,
        run: () => handleWorkspaceModeChange('ecoflow'),
      },
      {
        id: 'workspace.design',
        label: workspaceMode === 'design' ? '✓ Workspace: Design' : 'Workspace: Design',
        group: viewGroup,
        enabled: true,
        run: () => handleWorkspaceModeChange('design'),
      },
      {
        id: 'workspace.ecomotion',
        label: workspaceMode === 'ecomotion' ? '✓ Workspace: EcoMotion' : 'Workspace: EcoMotion',
        group: viewGroup,
        enabled: true,
        run: () => handleWorkspaceModeChange('ecomotion'),
      },
      {
        id: 'workspace.ecoflow',
        label: workspaceMode === 'ecoflow' ? '✓ Workspace: EcoFlow' : 'Workspace: EcoFlow',
        group: viewGroup,
        enabled: true,
        run: () => handleWorkspaceModeChange('ecoflow'),
      },
      {
        id: 'workspace.code',
        label: workspaceMode === 'code' ? '✓ Workspace: Code' : 'Workspace: Code',
        group: viewGroup,
        enabled: true,
        run: () => handleWorkspaceModeChange('code'),
      },
      {
        id: 'prototype.present',
        label: 'Present prototype',
        group: viewGroup,
        shortcut: 'Ctrl+Alt+Enter',
        enabled: artboards.length > 0,
        run: () => openPrototypePlayer(),
      },
      {
        id: 'prototype.present-selected',
        label: selectedArtboardInfo !== null
          ? `Preview selected artboard (${selectedArtboardInfo.name})`
          : 'Preview selected artboard',
        group: viewGroup,
        enabled: selectedArtboardInfo !== null,
        run: () => {
          if (selectedArtboardInfo !== null) {
            openPrototypePlayer(undefined, selectedArtboardInfo.id);
          }
        },
      },
      {
        id: 'prototype.toggle-mode',
        label: 'Toggle Prototype mode',
        group: viewGroup,
        enabled: true,
        run: () => setInspectorTab((tab) => (tab === 'prototype' ? 'design' : 'prototype')),
      },
      {
        id: 'ecobot.toggle-chat',
        label: ecoBotConfig.enabled ? 'Toggle EcoBot Chat' : 'Enable EcoBot (Settings → EcoBot)',
        group: viewGroup,
        enabled: true,
        run: () => handleToggleEcoBotHud(),
      },
    ];
  }, [
    alignSelected,
    artboards.length,
    artboardIdSet,
    booleanEnabled,
    copySelection,
    createComponent,
    createInstance,
    cutSelection,
    duplicateSelected,
    ecoBotConfig.enabled,
    editingId,
    executeBoolean,
    flipSelected,
    groupSelected,
    handleToggleEcoBotHud,
    handleWorkspaceModeChange,
    hasClipboard,
    openPrototypePlayer,
    openProject,
    openSettingsSection,
    pasteClipboard,
    redo,
    removeNodes,
    reorderSelected,
    requestNewDocument,
    saveProject,
    saveProjectAs,
    selectAll,
    selectedArtboardInfo,
    selection,
    smartGuidesEnabled,
    store,
    toggleSmartGuides,
    undo,
    ungroupSelected,
    workspaceMode,
  ]);

  return (
    <div className="app">
      <TopBar
        canUndo={store.canUndo || store.hasOpenTransaction || draftCanUndo}
        canRedo={store.canRedo || draftCanRedo}
        undoLabel={
          draftCanUndo ? 'Pen point' : store.hasOpenTransaction ? 'pending transaction' : store.undoLabel
        }
        redoLabel={draftCanRedo ? 'Pen point' : store.redoLabel}
        onUndo={undo}
        onRedo={redo}
        fileCommands={fileCommandRegistry}
        fileContext={fileCommandContext}
        isDirty={store.isDirty}
        menuSections={MENU_SECTIONS}
        menuCommands={paletteCommands}
        onPresent={() => openPrototypePlayer()}
        onPresentSelected={() => {
          if (selectedArtboardInfo !== null) {
            openPrototypePlayer(undefined, selectedArtboardInfo.id);
          }
        }}
        presentTargetName={presentStartResolution.artboardName}
        presentTargetSource={presentStartResolution.source}
        selectedArtboardName={selectedArtboardInfo?.name ?? null}
        presentDisabled={artboards.length === 0}
        documentName={projectFileName.replace(/\.(studio|json|zip)$/i, '')}
        workspaceMode={workspaceMode}
        onWorkspaceModeChange={handleSelectWorkspaceMode}
      />
      <input
        ref={openInputRef}
        className="project-file-input"
        type="file"
        accept=".studio,.json,application/json,application/zip"
        aria-label="Choose project file"
        onChange={onOpenFileInput}
      />
      {notice === null ? null : (
        <div
          className={`app-notice app-notice-${notice.tone}`}
          role={notice.tone === 'error' ? 'alert' : 'status'}
          aria-live={notice.tone === 'error' ? 'assertive' : 'polite'}
          data-testid="app-notice"
        >
          <span className="app-notice-icon" aria-hidden="true">
            {notice.tone === 'success' ? (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.4" />
                <path d="M5.2 8.2L7.2 10.2L11 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            ) : notice.tone === 'error' ? (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.4" />
                <path d="M5.8 5.8L10.2 10.2M10.2 5.8L5.8 10.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            ) : notice.tone === 'warning' ? (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                <path d="M8 2.2L14 13H2L8 2.2Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
                <path d="M8 6.2V9.3M8 11.2V11.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.4" />
                <path d="M8 7.2V11.2M8 5V5.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            )}
          </span>
          <span className="app-notice-message">{notice.message}</span>
          <button
            type="button"
            className="app-notice-dismiss"
            aria-label="Dismiss notification"
            title="Dismiss notification"
            onClick={() => setNotice(null)}
          >
            ×
          </button>
        </div>
      )}
      {saveBusy ? (
        <BusyOverlay
          label={`Saving ${projectFileName}…`}
          detail={saveProgressDetail}
        />
      ) : null}
      {openBusy !== null ? <BusyOverlay label={`Opening ${openBusy}…`} /> : null}
      <main
        className={`workspace${
          workspaceMode === 'ecomotion'
            ? ' is-ecomotion'
            : workspaceMode === 'ecoflow'
              ? ' is-ecoflow'
              : workspaceMode === 'code'
                ? ' is-code'
                : ''
        }${ecoBotConfig.enabled ? ' has-ecobot-hud' : ''}`}
        data-ecobot-mode={ecoBotHudMode}
      >
        {workspaceMode === 'ecoflow' ? (
          <EcoFlowWorkspace
            store={store}
            onNotify={notify}
            onOpenEcoMotion={handleOpenEcoMotionFromFlow}
            onPresent={handlePresentFromFlow}
          />
        ) : workspaceMode === 'code' ? (
          <CodeWorkspace
            doc={doc}
            documentName={projectFileName.replace(/\.(studio|json|zip)$/i, '')}
            selectedNodeId={selection[0] ?? null}
            format={codeFormat}
            onFormatChange={handleChangeCodeFormat}
            overrides={codeOverridesByFormat[codeFormat]}
            onWriteFile={handleWriteCodeFile}
            onResetFile={handleResetCodeFile}
            onResetAll={handleResetAllCodeFiles}
            onSyncToDesign={handleSyncCodeToDesign}
            activeFilePath={codeActiveFilePath}
            onActiveFilePathChange={handleChangeCodeActiveFilePath}
            resolveAssetUrl={handleResolveCodeAssetUrl}
            loadAssetDataUrl={handleLoadCodeAssetDataUrl}
            onBackToDesign={handleBackToDesign}
            onNotify={notify}
          />
        ) : (
        <>
        <div
          className={`panel-left-stack${
            workspaceMode === 'ecomotion' ? ' is-ecomotion' : ' is-design'
          }${
            (workspaceMode === 'ecomotion' && ecoMotionLeftCollapsed) ||
            (workspaceMode === 'design' && designLeftCollapsed)
              ? ' is-collapsed'
              : ''
          }`}
          data-testid={workspaceMode === 'design' ? 'design-left-panel' : 'ecomotion-left-panel'}
          style={
            workspaceMode === 'ecomotion' && !ecoMotionLeftCollapsed
              ? { ['--em-left-w' as string]: `${ecoMotionLeftWidth}px` }
              : workspaceMode === 'design' && !designLeftCollapsed
                ? { ['--design-left-w' as string]: `${designLeftWidth}px` }
                : undefined
          }
        >
          {workspaceMode === 'ecomotion' ? (
            <>
              <div className="panel-tabs em-panel-tabs" role="tablist" aria-label="EcoMotion left panel">
                <button
                  type="button"
                  role="tab"
                  aria-selected={ecoMotionLeftTab === 'motion'}
                  className={`panel-tab${ecoMotionLeftTab === 'motion' ? ' is-active' : ''}`}
                  onClick={() => setEcoMotionLeftTab('motion')}
                >
                  {modeCopy.tabMotion}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={ecoMotionLeftTab === 'layers'}
                  className={`panel-tab${ecoMotionLeftTab === 'layers' ? ' is-active' : ''}`}
                  onClick={() => setEcoMotionLeftTab('layers')}
                >
                  {modeCopy.tabLayers}
                </button>
                <button
                  type="button"
                  className="em-panel-collapse-btn"
                  aria-label={modeCopy.collapseSidebar}
                  title={modeCopy.collapseSidebar}
                  onClick={() => setEcoMotionLeftCollapsed(true)}
                >
                  <PanelCollapseIcon size={13} side="left" />
                </button>
              </div>
              {ecoMotionLeftTab === 'motion' ? (
                <EcoMotionLeftPanel
                  store={store}
                  targetNodeId={ecoMotionTargetId}
                  availableTargets={availableEcoMotionTargets}
                  activeClipId={ecoMotionClipId}
                  track={ecoMotionTrack}
                  selection={selection}
                  activePresetDrag={activePresetDrag}
                  onAddClipToMotionAssets={(clipId) => {
                    if (ecoMotionTargetId === null) return;
                    const saved = store.addOrUpdateMotionAsset(ecoMotionTargetId, clipId);
                    if (saved !== null) {
                      notify(`Saved "${saved.name}" to Motion Assets`, 'success');
                    } else {
                      notify('Add at least one keyframe or preset before saving to Motion Assets', 'info');
                    }
                  }}
                  onRemoveClipFromMotionAssets={(clipId) => {
                    if (ecoMotionTargetId === null) return;
                    const existing = store.motionAssets.find(
                      (a) => a.sourceNodeId === ecoMotionTargetId && a.clipId === clipId,
                    );
                    if (existing !== undefined) {
                      store.removeMotionAsset(existing.id);
                      notify(`Removed "${existing.name}" from Motion Assets`, 'info');
                    }
                  }}
                  onOpenEcoFlow={() => handleWorkspaceModeChange('ecoflow')}
                  onSelectTarget={(nextId) => {
                    if (store.nodes[nextId] === undefined) return;
                    setEcoMotionPlaying(false);
                    if (store.nodes[nextId]?.motion === undefined) {
                      ecoMotionGuardRef.current = true;
                      try {
                        store.createChannelMotionTimeline(nextId);
                      } finally {
                        ecoMotionGuardRef.current = false;
                      }
                    }
                    const tl = store.nodes[nextId]?.motion;
                    const firstClip = tl !== undefined ? getMotionClips(tl)[0] : undefined;
                    const initialMs = resolveInitialEcoMotionPlayheadMs(
                      store.nodes,
                      nextId,
                      firstClip,
                      'forward',
                    );
                    setEcoMotionTargetId(nextId);
                    if (firstClip !== undefined) setEcoMotionClipId(firstClip.id);
                    setEcoMotionTrack('forward');
                    setEcoMotionPlayheadMs(initialMs);
                    // B7: sync canvas selection so the right Animate inspector updates immediately
                    setSelection([nextId]);
                  }}
                  onCreateTargetTimeline={(nodeId) => {
                    const liveId =
                      store.nodes[nodeId] !== undefined
                        ? nodeId
                        : (availableEcoMotionTargets[0]?.id ??
                            selection.find((id) => store.nodes[id] !== undefined) ??
                            null);
                    if (liveId === null) return;
                    ecoMotionGuardRef.current = true;
                    try {
                      const tl = store.createChannelMotionTimeline(liveId);
                      const first = getMotionClips(tl)[0];
                      setEcoMotionTargetId(liveId);
                      if (first !== undefined) setEcoMotionClipId(first.id);
                      setEcoMotionTrack('forward');
                      setEcoMotionPlayheadMs(0);
                    } finally {
                      ecoMotionGuardRef.current = false;
                    }
                  }}
                  onSelectClip={(nextClipId) => {
                    const tl =
                      ecoMotionTargetId !== null ? store.nodes[ecoMotionTargetId]?.motion : undefined;
                    const nextClip = tl !== undefined ? getMotionClip(tl, nextClipId) : undefined;
                    const initialMs = resolveInitialEcoMotionPlayheadMs(
                      store.nodes,
                      ecoMotionTargetId,
                      nextClip,
                      'forward',
                    );
                    motionPlaybackClock.emit(initialMs, false);
                    setEcoMotionPlaying(false);
                    setEcoMotionPlayAll(false);
                    setEcoMotionClipId(nextClipId);
                    setEcoMotionTrack('forward');
                    setEcoMotionPlayheadMs(initialMs);
                  }}
                  onCreateClip={(trigger, options?: { readonly mode?: MotionPlaybackMode; readonly name?: string }) => {
                    if (ecoMotionTargetId === null) return;
                    motionPlaybackClock.emit(0, false);
                    setEcoMotionPlaying(false);
                    setEcoMotionPlayAll(false);
                    ecoMotionGuardRef.current = true;
                    let createdId: string | null = null;
                    try {
                      const created = store.addMotionClip(ecoMotionTargetId, {
                        ...(options?.name !== undefined ? { name: options.name } : {}),
                        trigger,
                        mode: options?.mode ?? (trigger === 'auto' ? 'once' : 'toggle'),
                        channelOnly: true,
                      });
                      createdId = created.id;
                    } finally {
                      ecoMotionGuardRef.current = false;
                    }
                    if (createdId !== null) setEcoMotionClipId(createdId);
                    setEcoMotionTrack('forward');
                    setEcoMotionPlayheadMs(0);
                  }}
                  onDeleteClip={(clipIdToRemove) => {
                    if (ecoMotionTargetId === null) return;
                    setEcoMotionPlaying(false);
                    setEcoMotionPlayAll(false);
                    const currentTl = store.nodes[ecoMotionTargetId]?.motion;
                    const currentClips = currentTl !== undefined ? getMotionClips(currentTl) : [];
                    if (currentClips.length <= 1) {
                      store.removeMotionTimeline(ecoMotionTargetId);
                      setEcoMotionClipId('');
                      setEcoMotionPlayheadMs(0);
                      setNotice({
                        message: 'Motion timeline removed — press Ctrl+Z to undo',
                        tone: 'info',
                      });
                      return;
                    }
                    store.removeMotionClip(ecoMotionTargetId, clipIdToRemove);
                    const updatedTl = store.nodes[ecoMotionTargetId]?.motion;
                    const fallback = updatedTl !== undefined ? getMotionClips(updatedTl)[0] : undefined;
                    if (fallback !== undefined && ecoMotionClipId === clipIdToRemove) {
                      setEcoMotionClipId(fallback.id);
                      setEcoMotionPlayheadMs(0);
                    }
                  }}
                  onSelectNodes={(ids) => {
                    setEcoMotionPlaying(false);
                    setSelection([...ids]);
                  }}
                  onSwitchToDesign={() => handleWorkspaceModeChange('design')}
                />
              ) : (
                <LayersPanel
                  store={store}
                  selection={selection}
                  onSelect={handleLayerSelect}
                  onSelectRange={handleLayerSelectRange}
                  canPaste={hasClipboard}
                  onContextCommand={handleContextCommand}
                  onDuplicateRow={duplicateNodeInPlace}
                />
              )}
            </>
          ) : (
            <>
              <div className="panel-tabs" role="tablist" aria-label="Side panel">
                <button
                  type="button"
                  role="tab"
                  aria-selected={leftTab === 'layers'}
                  className={`panel-tab${leftTab === 'layers' ? ' is-active' : ''}`}
                  onClick={() => setLeftTab('layers')}
                >
                  {modeCopy.tabLayers}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={leftTab === 'assets'}
                  className={`panel-tab${leftTab === 'assets' ? ' is-active' : ''}`}
                  onClick={() => setLeftTab('assets')}
                >
                  {modeCopy.tabAssets}
                  {doc.library.length > 0 ? (
                    <span className="panel-tab-badge">{doc.library.length}</span>
                  ) : null}
                </button>
                <button
                  type="button"
                  className="em-panel-collapse-btn"
                  data-testid="design-left-collapse-btn"
                  aria-label={modeCopy.collapseSidebar}
                  title={modeCopy.collapseSidebar}
                  onClick={() => setDesignLeftCollapsed(true)}
                >
                  <PanelCollapseIcon size={13} side="left" />
                </button>
              </div>
              {leftTab === 'layers' ? (
                <LayersPanel
                  store={store}
                  selection={selection}
                  onSelect={handleLayerSelect}
                  onSelectRange={handleLayerSelectRange}
                  canPaste={hasClipboard}
                  onContextCommand={handleContextCommand}
                  onDuplicateRow={duplicateNodeInPlace}
                />
              ) : (
                <AssetsPanel store={store} onPlace={handlePlaceAssets} />
              )}
            </>
          )}
        </div>
        {workspaceMode === 'ecomotion' && !ecoMotionLeftCollapsed ? (
          <div
            className="em-panel-resizer is-left"
            data-testid="em-left-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize Motion sidebar"
            title="Drag to resize sidebar · Double-click to reset"
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.preventDefault();
              resizingSidePanelRef.current = {
                side: 'left',
                startX: event.clientX,
                startW: ecoMotionLeftWidth,
              };
            }}
            onDoubleClick={() => setEcoMotionLeftWidth(244)}
          />
        ) : workspaceMode === 'design' && !designLeftCollapsed ? (
          <div
            className="em-panel-resizer is-left"
            data-testid="design-left-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize Layers sidebar"
            title="Drag to resize sidebar · Double-click to reset"
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.preventDefault();
              resizingSidePanelRef.current = {
                side: 'design-left',
                startX: event.clientX,
                startW: designLeftWidth,
              };
            }}
            onDoubleClick={() => setDesignLeftWidth(272)}
          />
        ) : null}
        <div className="stage-column">
          <CanvasStage
            ref={canvasStageRef}
            store={store}
            camera={camera}
            onCameraChange={setCamera}
            artboards={artboards}
            fitToken={fitToken}
            tool={effectiveTool}
            onToolChange={setTool}
            shapeKind={shapeKind}
            onShapeKindChange={setShapeKind}
            onInsertFramePreset={handleInsertFramePreset}
            selection={selection}
            onSelectionChange={setSelection}
            dragCancelRef={dragCancelRef}
            penHistoryRef={penHistoryRef}
            onPenHistoryChange={onPenHistoryChange}
            editingId={editingId}
            onEditingChange={setEditingId}
            onUndo={undo}
            onRedo={redo}
            canPaste={hasClipboard}
            onContextCommand={handleContextCommand}
            onBulkImportToLibrary={openAssetsTab}
            onInsertPresetDrop={handleInsertPreset}
            prototypeMode={
              workspaceMode === 'design' && inspectorTab === 'prototype' && motionEdit === null
            }
            selectedInteractionId={selectedInteractionId}
            onSelectInteraction={setSelectedInteractionId}
            onPlayFlow={openPrototypePlayer}
            renderNodesOverride={workspaceMode === 'ecomotion' ? undefined : motionRenderOverride}
            ecoMotionLiveEval={ecoMotionLiveEval}
            allowEditDuringOverride={workspaceMode === 'ecomotion'}
            activeMotionNodeId={
              workspaceMode === 'ecomotion' ? ecoMotionTargetId : motionEdit?.nodeId ?? null
            }
            motionResetToken={motionResetToken}
            onMotionCanvasInteract={
              workspaceMode === 'ecomotion'
                ? () => setEcoMotionPlaying(false)
                : handleMotionCanvasInteract
            }
            smartGuidesEnabled={smartGuidesEnabled}
            motionPathOverlay={workspaceMode === 'ecomotion' ? ecoMotionPathOverlay : undefined}
            onDragMotionPathAnchor={
              workspaceMode === 'ecomotion' ? handleDragMotionPathAnchor : undefined
            }
            onionSkinGhosts={workspaceMode === 'ecomotion' ? ecoMotionOnionGhosts : undefined}
            playbackClock={workspaceMode === 'ecomotion' ? motionPlaybackClock : undefined}
            showOnionSkin={workspaceMode === 'ecomotion' && ecoMotionShowOnion}
            toolbarOrientation="horizontal"
            showStageGrid={workspaceMode === 'ecomotion' && ecoMotionShowGrid}
            onToggleStageGrid={
              workspaceMode === 'ecomotion' ? () => setEcoMotionShowGrid((v) => !v) : undefined
            }
            ecoMotionContext={
              workspaceMode === 'ecomotion'
                ? {
                    hasActiveClip: ecoMotionTargetId !== null && ecoMotionActiveClip !== undefined,
                    hasLayerAnimation:
                      ecoMotionActiveClip !== undefined &&
                      selection.length > 0 &&
                      (getClipChannelTracks(ecoMotionActiveClip, ecoMotionTrack) ?? []).some(
                        (tr) => tr.nodeId === selection[0],
                      ),
                    canSaveMotionAsset:
                      ecoMotionTargetId !== null && ecoMotionActiveClip !== undefined,
                    isSavedMotionAsset:
                      ecoMotionTargetId !== null &&
                      ecoMotionActiveClip !== undefined &&
                      (doc.motionAssets ?? []).some(
                        (a) =>
                          a.sourceNodeId === ecoMotionTargetId &&
                          a.clipId === ecoMotionActiveClip.id,
                      ),
                  }
                : undefined
            }
          />
          {workspaceMode === 'ecomotion' ? (
            <>
              {ecoMotionLeftCollapsed ? (
                <button
                  type="button"
                  className="em-edge-reopen is-left"
                  aria-label="Expand Motion sidebar"
                  title="Show Motion sidebar"
                  onClick={() => {
                    setEcoMotionLeftCollapsed(false);
                    if (ecoMotionPreset === 'preview') setEcoMotionPreset('animate');
                  }}
                >
                  <PanelCollapseIcon size={13} side="left" />
                </button>
              ) : null}
              {ecoMotionRightCollapsed ? (
                <button
                  type="button"
                  className="em-edge-reopen is-right"
                  aria-label="Expand Animate inspector"
                  title="Show Animate inspector"
                  onClick={() => {
                    setEcoMotionRightCollapsed(false);
                    if (ecoMotionPreset === 'preview') setEcoMotionPreset('animate');
                  }}
                >
                  <PanelCollapseIcon size={13} side="right" />
                </button>
              ) : null}
            </>
          ) : workspaceMode === 'design' ? (
            <>
              {designLeftCollapsed ? (
                <button
                  type="button"
                  className="em-edge-reopen is-left"
                  data-testid="design-left-reopen-btn"
                  aria-label="Expand Layers sidebar"
                  title="Show Layers sidebar"
                  onClick={() => setDesignLeftCollapsed(false)}
                >
                  <PanelCollapseIcon size={13} side="left" />
                </button>
              ) : null}
              {designRightCollapsed ? (
                <button
                  type="button"
                  className="em-edge-reopen is-right"
                  data-testid="design-right-reopen-btn"
                  aria-label="Expand Design inspector"
                  title="Show Design inspector"
                  onClick={() => setDesignRightCollapsed(false)}
                >
                  <PanelCollapseIcon size={13} side="right" />
                </button>
              ) : null}
            </>
          ) : null}
          {workspaceMode === 'ecomotion' ? (
            <EcoMotionDock
              store={store}
              targetNodeId={ecoMotionTargetId}
              activeClipId={ecoMotionClipId}
              track={ecoMotionTrack}
              playheadMs={ecoMotionPlayheadMs}
              playbackClock={motionPlaybackClock}
              isPlaying={ecoMotionPlaying}
              playAllClips={ecoMotionPlayAll}
              loopPreview={ecoMotionLoopPreview}
              playbackSpeed={ecoMotionSpeed}
              autoKey={ecoMotionAutoKey}
              showMotionPaths={ecoMotionShowPaths}
              showOnionSkin={ecoMotionShowOnion}
              viewMode={ecoMotionViewMode}
              workspacePreset={ecoMotionPreset}
              selection={selection}
              evaluatedNodes={ecoMotionRenderOverride ?? doc.nodes}
              activePresetDrag={activePresetDrag}
              presetDropNotice={presetDropNotice}
              onCreateTargetTimeline={(nodeId) => {
                const liveId =
                  store.nodes[nodeId] !== undefined
                    ? nodeId
                    : (availableEcoMotionTargets[0]?.id ??
                        selection.find((id) => store.nodes[id] !== undefined) ??
                        null);
                if (liveId === null) return;
                ecoMotionGuardRef.current = true;
                try {
                  const tl = store.createChannelMotionTimeline(liveId);
                  const first = getMotionClips(tl)[0];
                  setEcoMotionTargetId(liveId);
                  if (first !== undefined) setEcoMotionClipId(first.id);
                  setEcoMotionTrack('forward');
                  motionPlaybackClock.emit(0, false);
                  setEcoMotionPlayheadMs(0);
                } finally {
                  ecoMotionGuardRef.current = false;
                }
              }}
              onTrackChange={(nextTrack) => {
                setEcoMotionPlaying(false);
                setEcoMotionPlayAll(false);
                if (
                  nextTrack === 'reverse' &&
                  ecoMotionTargetId !== null &&
                  ecoMotionActiveClip !== undefined &&
                  ecoMotionActiveClip.reverseChannelTracks === undefined &&
                  ecoMotionActiveClip.reversePresetBlocks === undefined &&
                  ecoMotionActiveClip.reverseKeyframes === undefined
                ) {
                  store.createReverseMotionTrack(ecoMotionTargetId, ecoMotionActiveClip.id);
                }
                const updatedClip =
                  ecoMotionTargetId !== null && ecoMotionClipId !== null
                    ? (store.nodes[ecoMotionTargetId]?.motion !== undefined
                        ? getMotionClip(store.nodes[ecoMotionTargetId]!.motion!, ecoMotionClipId)
                        : ecoMotionActiveClip)
                    : ecoMotionActiveClip;
                const initialMs = resolveInitialEcoMotionPlayheadMs(
                  store.nodes,
                  ecoMotionTargetId,
                  updatedClip,
                  nextTrack,
                );
                motionPlaybackClock.emit(initialMs, false);
                setEcoMotionTrack(nextTrack);
                setEcoMotionPlayheadMs(initialMs);
              }}
              onPlayheadChange={(ms) => {
                const nextMs = Math.max(0, ms);
                motionPlaybackClock.emit(nextMs, false);
                setEcoMotionPlaying(false);
                setEcoMotionPlayheadMs(nextMs);
              }}
              onTogglePlay={() => {
                if (ecoMotionActiveClip === undefined) return;
                // B6: pausing freezes at current playheadMs (preserving Play All layered pose if active)
                if (ecoMotionPlaying) {
                  setEcoMotionPlaying(false);
                  return;
                }
                setEcoMotionPlayAll(false);
                setEcoMotionPlaying(true);
              }}
              onTogglePlayAll={() => {
                if (ecoMotionActiveClip === undefined) return;
                // B6: clicking All while playing pauses without dropping the layered pose at playheadMs
                if (ecoMotionPlayAll && ecoMotionPlaying) {
                  setEcoMotionPlaying(false);
                } else {
                  setEcoMotionPlayAll(true);
                  setEcoMotionPlaying(true);
                }
              }}
              onToggleLoopPreview={() => setEcoMotionLoopPreview((v) => !v)}
              onCycleSpeed={() =>
                setEcoMotionSpeed((s) => (s === 1 ? 0.5 : s === 0.5 ? 0.25 : s === 0.25 ? 2 : 1))
              }
              onToggleAutoKey={() => setEcoMotionAutoKey((a) => !a)}
              onToggleMotionPaths={() => setEcoMotionShowPaths((v) => !v)}
              onToggleOnionSkin={() => setEcoMotionShowOnion((v) => !v)}
              onViewModeChange={setEcoMotionViewMode}
              onToggleFocusPreset={() =>
                handleEcoMotionPresetChange(ecoMotionPreset === 'focus' ? 'animate' : 'focus')
              }
              onSelectNodes={(ids) => {
                setEcoMotionPlaying(false);
                setSelection([...ids]);
              }}
              onOpenExport={() => {
                setEcoMotionPlaying(false);
                setEcoMotionExportOpen(true);
              }}
            />
          ) : motionEdit !== null ? (
            <MotionTimelineBar
              store={store}
              nodeId={motionEdit.nodeId}
              activeClipId={motionEdit.clipId}
              track={motionEdit.track}
              activeKeyframeId={motionEdit.keyframeId}
              previewMs={motionPreviewMs}
              onClipChange={handleSelectMotionClip}
              onCreateClip={handleCreateMotionClip}
              onDeleteClip={handleDeleteMotionClip}
              onTrackChange={handleMotionTrackChange}
              onSelectKeyframe={handleSelectMotionKeyframe}
              onPreviewMsChange={handleMotionPreviewMsChange}
              onDone={() => handleEditMotion(null)}
            />
          ) : null}
        </div>
        {workspaceMode === 'ecomotion' ? (
          <>
            {!ecoMotionRightCollapsed ? (
              <div
                className="em-panel-resizer is-right"
                data-testid="em-right-resizer"
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize EcoMotion inspector"
                title="Drag to resize inspector · Double-click to reset"
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.preventDefault();
                  resizingSidePanelRef.current = {
                    side: 'right',
                    startX: event.clientX,
                    startW: ecoMotionRightWidth,
                  };
                }}
                onDoubleClick={() => setEcoMotionRightWidth(296)}
              />
            ) : null}
            <aside
              className={`em-right-stack is-rail-layout${ecoMotionRightCollapsed ? ' is-collapsed' : ''}`}
              aria-label="EcoMotion inspector"
              data-testid="ecomotion-right-panel"
              style={
                !ecoMotionRightCollapsed
                  ? { ['--em-right-w' as string]: `${ecoMotionRightWidth}px` }
                  : undefined
              }
            >
            {/* Blender-style Vertical Property Category Rail */}
            <nav
              className="em-prop-rail"
              role="tablist"
              aria-orientation="vertical"
              aria-label="EcoMotion property categories"
              data-testid="ecomotion-prop-rail"
            >
              <button
                type="button"
                className="em-prop-rail-collapse"
                aria-label="Collapse Animate inspector"
                title="Collapse Inspector"
                data-testid="em-rail-collapse-top"
                onClick={() => setEcoMotionRightCollapsed(true)}
              >
                <PanelCollapseIcon size={13} side="right" />
              </button>
              <div className="em-prop-rail-sep" aria-hidden="true" />
              <button
                type="button"
                role="tab"
                aria-selected={ecoMotionRightTab === 'transform'}
                aria-label="Transform properties"
                title="Transform (X, Y, W, H, Rotate)"
                className={`em-prop-rail-btn is-transform${ecoMotionRightTab === 'transform' ? ' is-active' : ''}`}
                data-testid="em-rail-transform"
                onClick={() => setEcoMotionRightTab('transform')}
              >
                <RailTransformIcon size={16} />
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={ecoMotionRightTab === 'appearance'}
                aria-label="Material & Appearance"
                title="Material & Appearance (Fill, Opacity, Corners, Effects)"
                className={`em-prop-rail-btn is-appearance${ecoMotionRightTab === 'appearance' ? ' is-active' : ''}`}
                data-testid="em-rail-appearance"
                onClick={() => setEcoMotionRightTab('appearance')}
              >
                <RailMaterialIcon size={16} />
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={ecoMotionRightTab === 'presets'}
                aria-label="Motion Presets"
                title="Motion Presets"
                className={`em-prop-rail-btn is-presets${ecoMotionRightTab === 'presets' ? ' is-active' : ''}`}
                data-testid="em-rail-presets"
                onClick={() => setEcoMotionRightTab('presets')}
              >
                <RailPresetsIcon size={16} />
              </button>
              <div className="em-prop-rail-sep" aria-hidden="true" />
              <button
                type="button"
                role="tab"
                aria-selected={ecoMotionRightTab === 'design'}
                aria-label="Design & Layout properties"
                title="Design, Stroke, Typography & Auto Layout"
                className={`em-prop-rail-btn is-design${ecoMotionRightTab === 'design' ? ' is-active' : ''}`}
                data-testid="em-rail-design"
                onClick={() => setEcoMotionRightTab('design')}
              >
                <RailDesignIcon size={16} />
              </button>
              <div className="em-prop-rail-spacer" />
            </nav>

            <div className="em-right-body">
              {ecoMotionRightTab !== 'design' ? (
                <EcoMotionInspector
                  store={store}
                  targetNodeId={ecoMotionTargetId}
                  activeClipId={ecoMotionClipId}
                  track={ecoMotionTrack}
                  playheadMs={ecoMotionPlayheadMs}
                  selection={selection}
                  evaluatedNodes={ecoMotionRenderOverride ?? doc.nodes}
                  autoKey={ecoMotionAutoKey}
                  activeSection={ecoMotionRightTab}
                  activePresetDrag={activePresetDrag}
                  suppressPresetClickRef={suppressPresetClickRef}
                  onStartPresetDrag={handleStartPresetDrag}
                  onOpenGraphEditor={() => setEcoMotionViewMode('graph')}
                  onPreviewPreset={() => {
                    setEcoMotionPlayheadMs(0);
                    setEcoMotionPlaying(true);
                  }}
                />
              ) : (
                <Inspector
                  store={store}
                  selection={selection}
                  onSelect={(ids) => {
                    setEcoMotionPlaying(false);
                    setSelection([...ids]);
                  }}
                  onDelete={removeNodes}
                  onAlign={alignSelected}
                  onSetSpacing={setSpacingSelected}
                  onFlip={flipSelected}
                  booleanEnabled={booleanEnabled}
                  onBoolean={executeBoolean}
                  onCreateInstance={createInstance}
                  onResetInstanceOverrides={resetInstanceOverrides}
                  onSyncInstanceStructure={syncInstanceStructure}
                  activeTab="design"
                  onActiveTabChange={(tab) => {
                    if (tab === 'prototype') {
                      handleWorkspaceModeChange('design');
                      setInspectorTab('prototype');
                    }
                  }}
                  selectedInteractionId={selectedInteractionId}
                  onSelectInteraction={setSelectedInteractionId}
                  onPlayFlow={openPrototypePlayer}
                  activeMotionNodeId={ecoMotionTargetId}
                  activeMotionClipId={ecoMotionClipId}
                  onEditMotion={handleOpenEcoMotionBridge}
                  onSelectMotionClip={setEcoMotionClipId}
                  activeTool={effectiveTool}
                  onInsertFramePreset={handleInsertFramePreset}
                  ecoMotionStyleMode={true}
                />
              )}
            </div>
          </aside>
          </>
        ) : (
          <>
            {!designRightCollapsed ? (
              <div
                className="em-panel-resizer is-right"
                data-testid="design-right-resizer"
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize Design inspector"
                title="Drag to resize inspector · Double-click to reset"
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.preventDefault();
                  resizingSidePanelRef.current = {
                    side: 'design-right',
                    startX: event.clientX,
                    startW: designRightWidth,
                  };
                }}
                onDoubleClick={() => setDesignRightWidth(272)}
              />
            ) : null}
            <div
              className={`panel-right-stack${designRightCollapsed ? ' is-collapsed' : ''}`}
              data-testid="design-right-panel"
              style={
                !designRightCollapsed
                  ? { ['--design-right-w' as string]: `${designRightWidth}px` }
                  : undefined
              }
            >
              <Inspector
                store={store}
                selection={selection}
                onSelect={(ids) => setSelection([...ids])}
                onDelete={removeNodes}
                onAlign={alignSelected}
                onSetSpacing={setSpacingSelected}
                onFlip={flipSelected}
                booleanEnabled={booleanEnabled}
                onBoolean={executeBoolean}
                onCreateInstance={createInstance}
                onResetInstanceOverrides={resetInstanceOverrides}
                onSyncInstanceStructure={syncInstanceStructure}
                activeTab={inspectorTab}
                onActiveTabChange={setInspectorTab}
                selectedInteractionId={selectedInteractionId}
                onSelectInteraction={setSelectedInteractionId}
                onPlayFlow={openPrototypePlayer}
                activeMotionNodeId={motionEdit?.nodeId ?? null}
                activeMotionClipId={motionEdit?.clipId ?? null}
                onEditMotion={handleOpenEcoMotionBridge}
                onSelectMotionClip={handleSelectMotionClip}
                activeTool={effectiveTool}
                onInsertFramePreset={handleInsertFramePreset}
                onOpenEcoFlow={() => handleWorkspaceModeChange('ecoflow')}
                onCollapse={() => setDesignRightCollapsed(true)}
              />
            </div>
          </>
        )}
        </>
        )}
        <EcoBotChatPanel
          mode={ecoBotHudMode}
          onModeChange={setEcoBotHudMode}
          stateStore={ecoBotStateStoreRef.current!}
          contextInfo={ecoBotContextInfo}
          sessions={ecoBotSessionSummaries}
          activeSessionId={activeEcoBotSessionId}
          onOpenSettings={handleOpenEcoBotSettings}
          onSendMessage={handleEcoBotSend}
          onEditMessage={handleEcoBotEdit}
          onRetryTurn={handleEcoBotRetry}
          onStop={handleStopEcoBot}
          onRevertLastTurn={handleRevertLastTurn}
          onNewChat={handleEcoBotNewChat}
          onSelectSession={handleEcoBotSelectSession}
          onDeleteSession={handleEcoBotDeleteSession}
          onResolveApproval={handleResolveEcoBotApproval}
          onComposerFocusChange={handleEcoBotComposerFocus}
        />
      </main>
      <NewDocumentDialog
        open={newDocumentOpen}
        dirty={store.isDirty}
        onClose={() => setNewDocumentOpen(false)}
        onCreate={createNewDocument}
        onSave={saveProject}
      />
      <CloseProjectDialog
        open={closeProjectOpen}
        onCancel={() => setCloseProjectOpen(false)}
        onDiscard={() => {
          // Explicit discard resolves the dirty state: the recovery slot for
          // this document must go with it, or the Start Center would offer
          // work the user consciously threw away.
          clearAutosaveSnapshot();
          if (onCloseProject === undefined) setCloseProjectOpen(false);
          else onCloseProject();
        }}
        onSave={saveProject}
        onSaved={onCloseProject ?? (() => setCloseProjectOpen(false))}
      />
      <CloseProjectDialog
        open={appCloseOpen}
        testIdPrefix="app-close"
        description="Save changes before exiting the app?"
        discardLabel="Exit without saving"
        saveLabel="Save and exit"
        onCancel={() => setAppCloseOpen(false)}
        onDiscard={exitApp}
        onSave={saveProject}
        onSaved={exitApp}
      />
      {exportOpen ? (
        <ExportDialog
          open
          store={store}
          artboards={artboards}
          selection={selection}
          projectFileName={projectFileName}
          onReplaceSelection={(ids) => setSelection([...ids])}
          onClose={() => setExportOpen(false)}
          onNotify={notify}
        />
      ) : null}
      {imageEditorState !== null ? (
        <Suspense fallback={null}>
          <LazyImageEditorModal
            open
            imageName={imageEditorState.name}
            sourceBlob={imageEditorState.blob}
            sourceMime={imageEditorState.mime}
            onNotify={notify}
            onClose={() => {
              setImageEditorState(null);
              if (document.activeElement instanceof HTMLElement) {
                document.activeElement.blur();
              }
            }}
            onApply={async (payload: ImageEditorApplyPayload) => {
              const target = store.nodes[imageEditorState.nodeId];
              if (target === undefined || target.type !== 'image') return;
              const registered = await store.assetStore.register(payload.blob, {
                mime: payload.mime,
                width: payload.width,
                height: payload.height,
              });
              const nextSize = computeDisplayDimensionsForCrop(
                target.size.width,
                target.size.height,
                payload.oldWidth || payload.width,
                payload.oldHeight || payload.height,
                payload.width,
                payload.height,
              );
              store.update(
                target.id,
                {
                  assetId: registered.assetId,
                  assetMetadata: {
                    mime: registered.mime,
                    byteLength: registered.byteLength,
                    width: registered.width,
                    height: registered.height,
                  },
                  ...(target.src !== undefined ? { src: undefined } : {}),
                  size: nextSize,
                },
                'Edit Image',
              );
              setSelection([target.id]);
            }}
          />
        </Suspense>
      ) : null}
      <CommandPalette
        open={paletteOpen}
        commands={paletteCommands}
        onClose={() => setPaletteOpen(false)}
      />
      <ShortcutOverlay open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <SettingsDialog
        open={settingsOpen}
        initialSection={settingsInitialSection}
        onClose={() => setSettingsOpen(false)}
      />
      <PrototypePlayer
        open={playerOpen}
        store={store}
        initialFlowId={playerFlowId}
        initialArtboardId={playerStartArtboardId}
        onClose={() => setPlayerOpen(false)}
      />
      {ecoMotionExportOpen && ecoMotionTargetId !== null && ecoMotionActiveClip !== undefined ? (
        <EcoMotionExportModal
          open={ecoMotionExportOpen}
          store={store}
          targetNodeId={ecoMotionTargetId}
          clip={ecoMotionActiveClip}
          onClose={() => setEcoMotionExportOpen(false)}
        />
      ) : null}
      {activePresetDrag !== null ? (
        (() => {
          const presetDef = getMotionPreset(activePresetDrag.presetId);
          const dt = activePresetDrag.dropTarget;
          return (
            <div
              className={`em-preset-drag-ghost is-cat-${presetDef.category}${dt !== null ? ' is-valid-drop' : ''}`}
              data-testid="em-preset-drag-ghost"
              style={{
                transform: `translate3d(${Math.round(activePresetDrag.clientX + 14)}px, ${Math.round(activePresetDrag.clientY - 22)}px, 0)`,
              }}
              aria-hidden="true"
            >
              <span className="em-preset-ghost-glyph">
                <PresetGlyph id={presetDef.id} />
              </span>
              <div className="em-preset-ghost-copy">
                <div className="em-preset-ghost-head">
                  <span className="em-preset-ghost-title">{presetDef.label}</span>
                  <span className="em-preset-ghost-dur">{presetDef.defaultDurationMs}ms</span>
                </div>
                <div className="em-preset-ghost-meta">
                  {dt !== null ? (
                    <>
                      <span className="em-preset-ghost-target">{dt.layerName}</span>
                      <span className="em-preset-ghost-time">
                        {dt.startMs}→{dt.endMs}ms
                      </span>
                      {dt.extendedClipDurationMs !== null ? (
                        <span className="em-preset-ghost-ext">
                          → {dt.extendedClipDurationMs}ms
                        </span>
                      ) : null}
                    </>
                  ) : (
                    <span className="em-preset-ghost-hint">Drop onto timeline or Stage Layer</span>
                  )}
                </div>
              </div>
            </div>
          );
        })()
      ) : null}
    </div>
  );
}

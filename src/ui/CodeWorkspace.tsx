import { useEffect, useMemo, useRef, useState } from 'react';
import { useModesI18n } from './i18n-modes';
import {
  Check,
  Copy,
  Download,
  FolderOpen,
  Layers,
  Maximize2,
  Minimize2,
  PanelLeft,
  PlusSquare,
  RotateCcw,
  SlidersHorizontal,
  Smartphone,
} from 'lucide-react';
import type { DesignDocument } from '../engine/document/document';
import type { NodeId } from '../engine/scene/ids';
import type { SceneNode } from '../engine/scene/node';
import {
  buildProjectZipBlob,
  extractDataUrlsToZipEntries,
  generateCodeProject,
  mergeCodeBundleWithOverrides,
  type CodegenFileLanguage,
  type CodegenFormat,
  type CodeOverrideMap,
  type MergedCodeFile,
  type SyncToDesignResult,
} from '../engine/codegen';
import { CodeEditorPane, type CodeEditorCursorPos } from './CodeEditorPane';
import { downloadBlobFile } from './download';
import { StudioSelect, type StudioSelectOption } from './StudioSelect';

export interface CodeWorkspaceProps {
  readonly doc: DesignDocument;
  readonly documentName: string;
  readonly selectedNodeId: NodeId | null;
  readonly format: CodegenFormat;
  readonly onFormatChange: (format: CodegenFormat) => void;
  readonly overrides: CodeOverrideMap;
  readonly onWriteFile: (path: string, content: string) => void;
  readonly onResetFile: (path: string) => void;
  readonly onResetAll: () => void;
  readonly onSyncToDesign?: (options: {
    readonly previewHtml: string;
    readonly viewport: { readonly width: number; readonly height: number };
    readonly mode: 'sync' | 'new-artboard';
    readonly targetArtboardId?: NodeId | null;
    readonly openDesignTab?: boolean;
  }) => Promise<SyncToDesignResult | null>;
  readonly activeFilePath: string | null;
  readonly onActiveFilePathChange: (path: string) => void;
  readonly resolveAssetUrl?: (assetId: string) => string | null | undefined;
  readonly loadAssetDataUrl?: (assetId: string) => Promise<string | null>;
  readonly onBackToDesign?: () => void;
  readonly onNotify?: (message: string, tone?: 'info' | 'success' | 'warning' | 'error') => void;
}

type SplitViewMode = 'split' | 'code' | 'preview';
type PreviewViewport = 'fit' | 'actual' | 'mobile';

function languageBadgeLabel(lang: CodegenFileLanguage): string {
  switch (lang) {
    case 'tsx':
      return 'TSX';
    case 'html':
      return 'HTML';
    case 'css':
      return 'CSS';
    case 'js':
      return 'JS';
    case 'json':
      return 'JSON';
    case 'markdown':
      return 'MD';
  }
}

function fileBaseName(path: string): string {
  const parts = path.split('/');
  return parts[parts.length - 1] ?? path;
}

interface ExplorerFolderGroup {
  readonly folder: string;
  readonly files: readonly MergedCodeFile[];
}

function groupFilesByFolder(files: readonly MergedCodeFile[]): readonly ExplorerFolderGroup[] {
  const groups = new Map<string, MergedCodeFile[]>();
  for (const f of files) {
    const slash = f.path.lastIndexOf('/');
    const folder = slash >= 0 ? f.path.slice(0, slash) : '';
    const list = groups.get(folder) ?? [];
    list.push(f);
    groups.set(folder, list);
  }
  const orderedFolders = [...groups.keys()].sort((a, b) => {
    if (a === 'src' && b !== 'src') return -1;
    if (b === 'src' && a !== 'src') return 1;
    if (a === 'src/styles' && b !== 'src/styles') return -1;
    if (b === 'src/styles' && a !== 'src/styles') return 1;
    if (a === '' && b !== '') return 1;
    if (b === '' && a !== '') return -1;
    return a.localeCompare(b);
  });
  return orderedFolders.map((folder) => ({
    folder,
    files: groups.get(folder) ?? [],
  }));
}

function findContainingArtboardId(doc: DesignDocument, nodeId: NodeId | null): NodeId | null {
  if (!nodeId) return null;
  let cursor: SceneNode | undefined = doc.nodes[nodeId];
  let safety = 0;
  while (cursor && safety < 64) {
    if (cursor.type === 'frame' && cursor.isArtboard && cursor.visible) {
      return cursor.id;
    }
    cursor = cursor.parent ? doc.nodes[cursor.parent] : undefined;
    safety += 1;
  }
  return null;
}

export function CodeWorkspace({
  doc,
  documentName,
  selectedNodeId,
  format,
  onFormatChange,
  overrides,
  onWriteFile,
  onResetFile,
  onResetAll,
  onSyncToDesign,
  activeFilePath,
  onActiveFilePathChange,
  resolveAssetUrl,
  loadAssetDataUrl,
  onBackToDesign,
  onNotify,
}: CodeWorkspaceProps) {
  const { m, dir } = useModesI18n();
  const artboards = useMemo(() => {
    const root = doc.nodes[doc.rootId];
    if (!root) return [];
    return root.children
      .map((id) => doc.nodes[id])
      .filter((n): n is SceneNode => n !== undefined && n.visible);
  }, [doc]);

  // If the user enters EcoCode while editing a specific artboard in a multi-artboard document,
  // focus that artboard immediately so they see their exact work right away.
  const [scope, setScope] = useState<'all' | 'selected' | NodeId>(() => {
    if (artboards.length > 1) {
      const containing = findContainingArtboardId(doc, selectedNodeId);
      if (containing) return containing;
    }
    return 'all';
  });

  const [viewMode, setViewMode] = useState<SplitViewMode>('split');
  const [includeTokens, setIncludeTokens] = useState(true);
  const [includeAnimations, setIncludeAnimations] = useState(true);
  const [wordWrap, setWordWrap] = useState(true);
  const [explorerOpen, setExplorerOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [previewViewport, setPreviewViewport] = useState<PreviewViewport>('fit');
  const [previewNonce, setPreviewNonce] = useState(0);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [isSyncingDesign, setIsSyncingDesign] = useState(false);
  const [cursorPos, setCursorPos] = useState<CodeEditorCursorPos>({ line: 1, col: 1 });
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });

  const optionsWrapRef = useRef<HTMLDivElement | null>(null);
  const previewStageRef = useRef<HTMLDivElement | null>(null);

  // Guard scope if a previously targeted artboard gets deleted
  useEffect(() => {
    if (scope !== 'all' && scope !== 'selected' && !doc.nodes[scope]) {
      setScope('all');
    }
  }, [doc.nodes, scope]);

  const effectiveTargetId = useMemo<NodeId | null>(() => {
    if (scope === 'all') return null;
    if (scope === 'selected') return selectedNodeId ?? null;
    return doc.nodes[scope] ? scope : null;
  }, [doc.nodes, scope, selectedNodeId]);

  const referencedAssetIds = useMemo(() => {
    const ids = new Set<string>();
    for (const node of Object.values(doc.nodes)) {
      if (node && node.type === 'image' && typeof node.assetId === 'string' && node.assetId.length > 0) {
        ids.add(node.assetId);
      }
    }
    return [...ids];
  }, [doc.nodes]);

  const [dataUrlCache, setDataUrlCache] = useState<Record<string, string>>({});
  const dataUrlCacheRef = useRef<Record<string, string>>({});
  const [failedAssetIds, setFailedAssetIds] = useState<Record<string, boolean>>({});
  const loadingAssetsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!loadAssetDataUrl || referencedAssetIds.length === 0) return;
    let cancelled = false;
    const pending = referencedAssetIds.filter(
      (id) => !dataUrlCacheRef.current[id] && !failedAssetIds[id] && !loadingAssetsRef.current.has(id),
    );
    if (pending.length === 0) return;
    for (const id of pending) loadingAssetsRef.current.add(id);

    void Promise.all(
      pending.map(async (id) => {
        try {
          const url = await loadAssetDataUrl(id);
          return { id, url };
        } catch {
          return { id, url: null };
        } finally {
          loadingAssetsRef.current.delete(id);
        }
      }),
    ).then((results) => {
      if (cancelled) return;
      const nextLoaded: Record<string, string> = {};
      const nextFailed: Record<string, boolean> = {};
      for (const item of results) {
        if (item.url && item.url.startsWith('data:')) {
          nextLoaded[item.id] = item.url;
        } else {
          nextFailed[item.id] = true;
        }
      }
      if (Object.keys(nextLoaded).length > 0) {
        dataUrlCacheRef.current = { ...dataUrlCacheRef.current, ...nextLoaded };
        setDataUrlCache(dataUrlCacheRef.current);
      }
      if (Object.keys(nextFailed).length > 0) {
        setFailedAssetIds((prev) => ({ ...prev, ...nextFailed }));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [failedAssetIds, loadAssetDataUrl, referencedAssetIds]);

  const effectiveResolveAssetUrl = useMemo(() => {
    if (loadAssetDataUrl) {
      return (assetId: string): string | undefined => dataUrlCache[assetId] ?? undefined;
    }
    if (resolveAssetUrl) {
      return (assetId: string): string | undefined => resolveAssetUrl(assetId) ?? undefined;
    }
    return undefined;
  }, [dataUrlCache, loadAssetDataUrl, resolveAssetUrl]);

  const loadingImageCount = useMemo(() => {
    if (!loadAssetDataUrl) return 0;
    return referencedAssetIds.filter((id) => !dataUrlCache[id] && !failedAssetIds[id]).length;
  }, [dataUrlCache, failedAssetIds, loadAssetDataUrl, referencedAssetIds]);

  const baseBundle = useMemo(
    () =>
      generateCodeProject(doc, {
        format,
        projectName: documentName || 'EcoCore App',
        targetNodeId: effectiveTargetId,
        includeTokens,
        includeAnimations,
        ...(effectiveResolveAssetUrl ? { resolveAssetUrl: effectiveResolveAssetUrl } : {}),
      }),
    [doc, format, documentName, effectiveTargetId, includeTokens, includeAnimations, effectiveResolveAssetUrl],
  );

  const merged = useMemo(
    () => mergeCodeBundleWithOverrides(baseBundle, overrides),
    [baseBundle, overrides],
  );

  const [debouncedPreviewHtml, setDebouncedPreviewHtml] = useState<string>(() => merged.previewHtml);
  const previewFormatScopeRef = useRef<string>(`${format}:${scope}`);

  useEffect(() => {
    const scopeKey = `${format}:${scope}`;
    const formatOrScopeChanged = previewFormatScopeRef.current !== scopeKey;
    previewFormatScopeRef.current = scopeKey;
    if (formatOrScopeChanged || merged.modifiedCount === 0) {
      setDebouncedPreviewHtml(merged.previewHtml);
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedPreviewHtml(merged.previewHtml);
    }, 140);
    return () => window.clearTimeout(timer);
  }, [format, merged.modifiedCount, merged.previewHtml, scope]);

  const activeFile = useMemo<MergedCodeFile | null>(() => {
    if (merged.files.length === 0) return null;
    const match = activeFilePath ? merged.files.find((f) => f.path === activeFilePath) : undefined;
    return match ?? merged.files[0] ?? null;
  }, [merged.files, activeFilePath]);

  const folderGroups = useMemo(() => groupFilesByFolder(merged.files), [merged.files]);

  // Determine the exact artboard currently being previewed so Auto-Fit scales proportionally
  const activePreviewNode = useMemo<SceneNode | null>(() => {
    if (effectiveTargetId && doc.nodes[effectiveTargetId]) {
      return doc.nodes[effectiveTargetId]!;
    }
    if (artboards.length === 0) return null;
    const flows = Object.values(doc.flows ?? {});
    const startFlow = flows.find((f) => doc.nodes[f.startFrameId]);
    if (startFlow && doc.nodes[startFlow.startFrameId]) {
      return doc.nodes[startFlow.startFrameId]!;
    }
    return artboards.find((b) => b.children.length > 0) ?? artboards[0] ?? null;
  }, [doc, effectiveTargetId, artboards]);

  const nativeArtboardW = Math.max(320, Math.min(3840, Math.round(activePreviewNode?.size.width ?? 1280)));
  const nativeArtboardH = Math.max(240, Math.min(3840, Math.round(activePreviewNode?.size.height ?? 800)));

  const isImageOnlyArtboard = useMemo(() => {
    if (!activePreviewNode) return false;
    let leafCount = 0;
    let imageLeafCount = 0;
    const visit = (node: SceneNode) => {
      if (!node.visible) return;
      if (node.type === 'frame' || node.type === 'group') {
        for (const cid of node.children) {
          const child = doc.nodes[cid];
          if (child) visit(child);
        }
        return;
      }
      leafCount += 1;
      if (node.type === 'image') imageLeafCount += 1;
    };
    visit(activePreviewNode);
    return leafCount > 0 && leafCount === imageLeafCount;
  }, [activePreviewNode, doc.nodes]);

  // Keep activeFilePath valid when format switches
  useEffect(() => {
    if (activeFile && activeFile.path !== activeFilePath) {
      onActiveFilePathChange(activeFile.path);
    }
  }, [activeFile, activeFilePath, onActiveFilePathChange]);

  // Observe Live Preview stage dimensions for true Auto-Fit scaling
  useEffect(() => {
    const el = previewStageRef.current;
    if (!el || viewMode === 'code') return;

    const update = () => {
      const rect = el.getBoundingClientRect();
      setStageSize((prev) => {
        const w = Math.round(rect.width);
        const h = Math.round(rect.height);
        if (prev.width === w && prev.height === h) return prev;
        return { width: w, height: h };
      });
    };

    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [viewMode, explorerOpen]);

  // Close options popover on outside click or Escape
  useEffect(() => {
    if (!optionsOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (optionsWrapRef.current && !optionsWrapRef.current.contains(e.target as Node)) {
        setOptionsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOptionsOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [optionsOpen]);

  const handleCopyActiveFile = async () => {
    if (!activeFile) return;
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopiedKey(activeFile.path);
      onNotify?.(`Copied ${activeFile.path}`, 'success');
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === activeFile.path ? null : prev));
      }, 1500);
    } catch {
      onNotify?.('Clipboard permission denied in this browser.', 'warning');
    }
  };

  const handleDownloadZip = () => {
    const rawEntries = merged.files.map((f) => ({ path: f.path, content: f.content }));
    const entries = extractDataUrlsToZipEntries(rawEntries, format);
    const blob = buildProjectZipBlob(entries);
    const suffix = format === 'react-tailwind' ? 'react-tailwind' : 'html-css-js';
    downloadBlobFile(`${baseBundle.slug}-${suffix}.zip`, blob);
    onNotify?.(`Exported ${baseBundle.slug}-${suffix}.zip (${entries.length} files)`, 'success');
  };

  const handleFormatSwitch = (nextFormat: CodegenFormat) => {
    if (nextFormat === format) return;
    onFormatChange(nextFormat);
  };

  const handleEditorChange = (nextVal: string) => {
    if (!activeFile) return;
    const baseFile = baseBundle.files.find((f) => f.path === activeFile.path);
    if (baseFile && nextVal === baseFile.content) {
      onResetFile(activeFile.path);
      return;
    }
    onWriteFile(activeFile.path, nextVal);
  };

  const handleSyncToDesign = async (mode: 'sync' | 'new-artboard') => {
    if (!onSyncToDesign || isSyncingDesign) return;
    setIsSyncingDesign(true);
    setOptionsOpen(false);
    try {
      const targetArtboardId =
        mode === 'sync' && activePreviewNode?.type === 'frame' && activePreviewNode.isArtboard
          ? activePreviewNode.id
          : null;
      const result = await onSyncToDesign({
        previewHtml: merged.previewHtml,
        viewport: { width: nativeArtboardW, height: nativeArtboardH },
        mode,
        targetArtboardId,
      });
      if (!result) {
        onNotify?.('No visible elements found in EcoCode preview to sync.', 'warning');
        return;
      }
      if (mode === 'new-artboard') {
        setScope(result.artboardId);
        const extras: string[] = [];
        if (result.motionClipsCount > 0) extras.push(`${result.motionClipsCount} EcoMotion`);
        if (result.flowNodesCount > 0) extras.push(`${result.flowNodesCount} EcoFlow`);
        onNotify?.(
          `Imported "${result.artboardName}" (${result.totalLayers} layers${extras.length > 0 ? ` · ${extras.join(' · ')}` : ''})`,
          'success',
        );
      } else {
        const parts: string[] = [];
        if (result.updatedCount > 0) parts.push(`${result.updatedCount} updated`);
        if (result.createdCount > 0) parts.push(`${result.createdCount} added`);
        if (result.removedCount > 0) parts.push(`${result.removedCount} removed`);
        if (result.motionClipsCount > 0) parts.push(`${result.motionClipsCount} EcoMotion`);
        if (result.flowNodesCount > 0) parts.push(`${result.flowNodesCount} EcoFlow`);
        onNotify?.(
          `Synced to Design${parts.length > 0 ? ` · ${parts.join(', ')}` : ''}`,
          'success',
        );
      }
    } catch {
      onNotify?.('Failed to sync EcoCode changes back to Design.', 'error');
    } finally {
      setIsSyncingDesign(false);
    }
  };

  const showEditor = viewMode !== 'preview';
  const showPreview = viewMode !== 'code';

  // Compute Auto-Fit / Mobile / 100% stage geometry
  const stagePad = 36;
  const availW = Math.max(160, (stageSize.width || 620) - stagePad);
  const availH = Math.max(160, (stageSize.height || 680) - stagePad);

  const frameNativeW = previewViewport === 'mobile' ? 390 : nativeArtboardW;
  const frameNativeH = previewViewport === 'mobile' ? 844 : nativeArtboardH;

  const computedScale =
    previewViewport === 'actual'
      ? 1
      : Math.min(1, availW / frameNativeW, availH / frameNativeH);

  const scaledBoxW = Math.max(120, Math.round(frameNativeW * computedScale));
  const scaledBoxH = Math.max(120, Math.round(frameNativeH * computedScale));
  const fitPercent = Math.max(5, Math.round(computedScale * 100));

  const selectedNode = selectedNodeId ? doc.nodes[selectedNodeId] : undefined;
  const showSelectedOption =
    selectedNode !== undefined &&
    !artboards.some((b) => b.id === selectedNode.id);

  return (
    <div className="cw-workspace" data-testid="code-workspace">
      <div className={`cw-stage is-${viewMode}`}>
        {showEditor && (
          <section className="cw-panel cw-editor-panel" aria-label="EcoCode editor">
            {/* Single Sleek Editor Bar — zero duplicate top header */}
            <div className="cw-bar">
              <div className="cw-bar-left">
                <button
                  type="button"
                  className={`cw-icon-btn${explorerOpen ? ' is-active' : ''}`}
                  onClick={() => setExplorerOpen((v) => !v)}
                  title={m.cwToggleFiles}
                  aria-label={m.cwToggleFiles}
                  aria-pressed={explorerOpen}
                  data-testid="code-toggle-explorer"
                >
                  <PanelLeft size={14} />
                </button>

                <div className="cw-tabs-scroll" role="tablist" aria-label="EcoCode files">
                  {merged.files.map((file) => {
                    const isActive = activeFile?.path === file.path;
                    return (
                      <button
                        key={file.path}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        className={`cw-file-tab${isActive ? ' is-active' : ''}`}
                        onClick={() => onActiveFilePathChange(file.path)}
                        title={file.path}
                        data-testid={`code-tab-${file.path}`}
                      >
                        <span className={`cw-lang-dot is-${file.language}`} aria-hidden="true" />
                        <span>{fileBaseName(file.path)}</span>
                        {file.modified && <span className="cw-mod-dot" aria-label="Modified" />}
                      </button>
                    );
                  })}
                </div>

                {merged.modifiedCount > 0 && onSyncToDesign && (
                  <button
                    type="button"
                    className="cw-sync-btn"
                    onClick={() => void handleSyncToDesign('sync')}
                    disabled={isSyncingDesign}
                    title="Apply code edits back onto the Design artboard (preserves EcoMotion & EcoFlow)"
                    data-testid="code-sync-to-design"
                  >
                    <Layers size={12} />
                    <span>{isSyncingDesign ? m.cwSyncing : m.cwSyncToDesign}</span>
                  </button>
                )}

                {activeFile?.modified && (
                  <button
                    type="button"
                    className="cw-reset-btn"
                    onClick={() => {
                      onResetFile(activeFile.path);
                      onNotify?.(`Synced ${activeFile.path} back to Design`, 'info');
                    }}
                    title="Discard edits on this file and re-sync from Design"
                    data-testid="code-reset-file-btn"
                  >
                    <RotateCcw size={11} />
                    <span>{m.cwReset}</span>
                  </button>
                )}
              </div>

              <div className="cw-bar-right">
                <div className="cw-seg" role="tablist" aria-label="EcoCode format">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={format === 'react-tailwind'}
                    className={`cw-seg-item${format === 'react-tailwind' ? ' is-active' : ''}`}
                    onClick={() => handleFormatSwitch('react-tailwind')}
                    data-testid="code-format-react"
                  >
                    React
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={format === 'html-css-js'}
                    className={`cw-seg-item${format === 'html-css-js' ? ' is-active' : ''}`}
                    onClick={() => handleFormatSwitch('html-css-js')}
                    data-testid="code-format-html"
                  >
                    HTML
                  </button>
                </div>

                <button
                  type="button"
                  className={`cw-icon-btn${copiedKey === activeFile?.path ? ' is-copied' : ''}`}
                  onClick={() => void handleCopyActiveFile()}
                  disabled={!activeFile}
                  title={copiedKey === activeFile?.path ? m.cwCopied : m.cwCopyFile}
                  aria-label={m.cwCopyFile}
                  data-testid="code-copy-file"
                >
                  {copiedKey === activeFile?.path ? <Check size={14} /> : <Copy size={14} />}
                </button>

                <div className="cw-options-wrap" ref={optionsWrapRef}>
                  <button
                    type="button"
                    className={`cw-icon-btn${optionsOpen ? ' is-active' : ''}`}
                    onClick={() => setOptionsOpen((v) => !v)}
                    title="EcoCode options"
                    aria-label="EcoCode options"
                    aria-expanded={optionsOpen}
                    data-testid="code-options-btn"
                  >
                    <SlidersHorizontal size={14} />
                  </button>

                  {optionsOpen && (
                    <div className="cw-popover" dir={dir} role="menu" data-testid="code-options-popover">
                      <div className="cw-popover-heading">{m.cwOptionsTitle}</div>
                      <label className="cw-popover-row">
                        <span>{m.cwDesignTokens}</span>
                        <input
                          type="checkbox"
                          checked={includeTokens}
                          onChange={(e) => setIncludeTokens(e.target.checked)}
                        />
                      </label>
                      <label className="cw-popover-row">
                        <span>{m.cwMotionKeyframes}</span>
                        <input
                          type="checkbox"
                          checked={includeAnimations}
                          onChange={(e) => setIncludeAnimations(e.target.checked)}
                        />
                      </label>
                      <label className="cw-popover-row">
                        <span>{m.cwWordWrap}</span>
                        <input
                          type="checkbox"
                          checked={wordWrap}
                          onChange={(e) => setWordWrap(e.target.checked)}
                        />
                      </label>
                      {onSyncToDesign && (
                        <>
                          <div className="cw-popover-divider" />
                          <button
                            type="button"
                            className="cw-popover-action"
                            onClick={() => void handleSyncToDesign('sync')}
                            disabled={isSyncingDesign}
                            data-testid="code-popover-sync-design"
                          >
                            <Layers size={13} />
                            <span>{m.cwSyncCodeToDesign}</span>
                          </button>
                          <button
                            type="button"
                            className="cw-popover-action"
                            onClick={() => void handleSyncToDesign('new-artboard')}
                            disabled={isSyncingDesign}
                            data-testid="code-popover-import-artboard"
                          >
                            <PlusSquare size={13} />
                            <span>{m.cwImportNewArtboard}</span>
                          </button>
                        </>
                      )}
                      {merged.modifiedCount > 0 && (
                        <>
                          <div className="cw-popover-divider" />
                          <button
                            type="button"
                            className="cw-popover-action is-danger"
                            onClick={() => {
                              onResetAll();
                              setOptionsOpen(false);
                              onNotify?.('Reset all code edits back to Design', 'info');
                            }}
                            data-testid="code-reset-all-btn"
                          >
                            <RotateCcw size={13} />
                            <span>{m.cwResetAllEdits} ({merged.modifiedCount})</span>
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  className="cw-btn cw-btn-primary"
                  onClick={handleDownloadZip}
                  title={m.cwExport}
                  data-testid="code-download-zip"
                >
                  <Download size={13} />
                  <span>{m.cwExport}</span>
                </button>

                <button
                  type="button"
                  className="cw-icon-btn"
                  onClick={() => setViewMode((m) => (m === 'code' ? 'split' : 'code'))}
                  title={viewMode === 'code' ? 'Restore split view' : 'Expand EcoCode editor'}
                  aria-label={viewMode === 'code' ? 'Restore split view' : 'Expand EcoCode editor'}
                  data-testid="code-view-code"
                >
                  {viewMode === 'code' ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                </button>
              </div>
            </div>

            {/* Integrated Collapsible File Rail + CodeMirror 6 Editor */}
            <div className="cw-editor-shell">
              {explorerOpen && (
                <aside className="cw-file-rail" aria-label="Project files">
                  <div className="cw-tree" role="tree" data-testid="code-file-list">
                    {folderGroups.map((group) => (
                      <div key={group.folder || '__root'} className="cw-tree-group">
                        {group.folder !== '' && (
                          <div className="cw-tree-folder">
                            <FolderOpen size={12} />
                            <span>{group.folder}</span>
                          </div>
                        )}
                        {group.files.map((file) => {
                          const isActive = activeFile?.path === file.path;
                          return (
                            <button
                              key={file.path}
                              type="button"
                              role="treeitem"
                              aria-selected={isActive}
                              className={`cw-tree-file${isActive ? ' is-active' : ''}${group.folder !== '' ? ' is-nested' : ''}`}
                              onClick={() => onActiveFilePathChange(file.path)}
                              title={file.path}
                              data-testid={`code-file-${file.path}`}
                            >
                              <span className={`cw-lang-dot is-${file.language}`} aria-hidden="true" />
                              <span className="cw-tree-name">{fileBaseName(file.path)}</span>
                              {file.modified && (
                                <span className="cw-mod-dot" title="Edited live" aria-label="Modified" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                  <div className="cw-rail-foot">
                    <span>{baseBundle.stats.nodeCount} {m.cwLayersCount}</span>
                    <span className="cw-foot-sep">·</span>
                    <span>{baseBundle.stats.animationCount} {m.cwMotionCount}</span>
                  </div>
                </aside>
              )}

              <div className="cw-editor-body">
                {activeFile ? (
                  <CodeEditorPane
                    filePath={`${format}:${scope}:${activeFile.path}`}
                    value={activeFile.content}
                    language={activeFile.language}
                    wordWrap={wordWrap}
                    onChange={handleEditorChange}
                    onCursorChange={setCursorPos}
                  />
                ) : null}
              </div>
            </div>

            <div className="cw-status-bar">
              <div className="cw-status-left">
                {activeFile && (
                  <>
                    <span>{languageBadgeLabel(activeFile.language)}</span>
                    <span className="cw-foot-sep">·</span>
                    <span>{activeFile.lineCount} {m.cwLinesCount}</span>
                    <span className="cw-foot-sep">·</span>
                    <span>
                      Ln {cursorPos.line}, Col {cursorPos.col}
                    </span>
                  </>
                )}
              </div>
              <div className="cw-status-right" data-testid="code-sync-status">
                {activeFile?.modified ? (
                  <span className="cw-status-edited">{m.cwEditedSynced}</span>
                ) : (
                  <span>{m.cwSyncedWithDesign}</span>
                )}
              </div>
            </div>
          </section>
        )}

        {showPreview && (
          <section className="cw-panel cw-preview-panel" aria-label="EcoCode live preview">
            {/* Single Sleek Preview Bar */}
            <div className="cw-bar">
              <div className="cw-bar-left">
                <StudioSelect<'all' | 'selected' | NodeId>
                  className="cw-scope-select"
                  size="sm"
                  value={scope}
                  onChange={(next) => setScope(next)}
                  ariaLabel="Preview artboard"
                  testId="code-scope-select"
                  options={[
                    {
                      value: 'all',
                      label: `${m.cwAllArtboards} (${artboards.length})`,
                    },
                    ...artboards.map(
                      (board): StudioSelectOption<'all' | 'selected' | NodeId> => ({
                        value: board.id,
                        label: board.name,
                        meta: `${Math.round(board.size.width)}×${Math.round(board.size.height)}`,
                      }),
                    ),
                    ...(showSelectedOption && selectedNode
                      ? [
                          {
                            value: 'selected' as const,
                            label: `${m.emLayer}: ${selectedNode.name}`,
                          },
                        ]
                      : []),
                  ]}
                />
              </div>

              <div className="cw-bar-right">
                {loadingImageCount > 0 && (
                  <span
                    className="cw-badge"
                    title={dir === 'rtl' ? 'در حال بارگذاری تصاویر برای پیش‌نمایش' : 'Loading inline images for live preview'}
                    data-testid="code-images-loading"
                  >
                    {dir === 'rtl' ? `بارگذاری تصویر (${loadingImageCount})…` : `Loading images (${loadingImageCount})…`}
                  </span>
                )}
                {isImageOnlyArtboard && loadingImageCount === 0 && (
                  <span
                    className="cw-badge"
                    title={
                      dir === 'rtl'
                        ? 'این آرت‌بورد فقط شامل لایه تصویر است؛ کد خروجی آن‌ها را به صورت <img> موقعیت‌بندی‌شده همراه فایل دارایی داخل ZIP می‌سازد.'
                        : 'Image-only artboard: exported code wraps these layers as positioned <img> elements with bundled assets in the ZIP.'
                    }
                    data-testid="code-image-only-badge"
                  >
                    {dir === 'rtl' ? 'فقط تصویر' : 'Image-only'}
                  </span>
                )}
                <div className="cw-seg" role="group" aria-label="Preview viewport">
                  <button
                    type="button"
                    className={`cw-seg-item${previewViewport === 'fit' ? ' is-active' : ''}`}
                    onClick={() => setPreviewViewport('fit')}
                    title={m.cwFit}
                    data-testid="code-vp-fit"
                  >
                    {m.cwFit} {previewViewport === 'fit' ? `${fitPercent}%` : ''}
                  </button>
                  <button
                    type="button"
                    className={`cw-seg-item${previewViewport === 'actual' ? ' is-active' : ''}`}
                    onClick={() => setPreviewViewport('actual')}
                    title="100% actual artboard size"
                    data-testid="code-vp-desktop"
                  >
                    100%
                  </button>
                  <button
                    type="button"
                    className={`cw-seg-item${previewViewport === 'mobile' ? ' is-active' : ''}`}
                    onClick={() => setPreviewViewport('mobile')}
                    title="Mobile viewport (390×844)"
                    aria-label="Mobile viewport"
                    data-testid="code-vp-mobile"
                  >
                    <Smartphone size={12} />
                  </button>
                </div>

                <button
                  type="button"
                  className="cw-icon-btn"
                  onClick={() => setPreviewNonce((n) => n + 1)}
                  title={m.cwReloadPreview}
                  aria-label={m.cwReloadPreview}
                  data-testid="code-preview-reload"
                >
                  <RotateCcw size={14} />
                </button>

                <button
                  type="button"
                  className="cw-icon-btn"
                  onClick={() => setViewMode((m) => (m === 'preview' ? 'split' : 'preview'))}
                  title={viewMode === 'preview' ? 'Restore split view' : 'Expand live preview'}
                  aria-label={viewMode === 'preview' ? 'Restore split view' : 'Expand live preview'}
                  data-testid="code-view-preview"
                >
                  {viewMode === 'preview' ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                </button>
              </div>
            </div>

            {/* Auto-Fit Live Preview Stage */}
            <div
              ref={previewStageRef}
              className={`cw-preview-stage is-${previewViewport}`}
              data-testid="code-preview-stage"
            >
              {baseBundle.stats.artboardCount === 0 && merged.modifiedCount === 0 ? (
                <div className="cw-empty" dir={dir}>
                  <div className="cw-empty-title">{m.cwEmptyTitle}</div>
                  <p className="cw-empty-copy">{m.cwEmptyCopy}</p>
                  {onBackToDesign && (
                    <button type="button" className="cw-btn" onClick={onBackToDesign}>
                      {m.cwBackToDesign}
                    </button>
                  )}
                </div>
              ) : previewViewport === 'actual' ? (
                <div
                  className="cw-preview-actual-shell"
                  style={{
                    width: `${nativeArtboardW}px`,
                    height: `${nativeArtboardH}px`,
                  }}
                >
                  <iframe
                    key={`${format}-${scope}-actual-${previewNonce}`}
                    title="EcoCode Live Preview"
                    className="cw-iframe"
                    sandbox="allow-scripts"
                    srcDoc={debouncedPreviewHtml}
                    data-testid="code-preview-iframe"
                  />
                </div>
              ) : (
                <div
                  className={`cw-fit-frame${previewViewport === 'mobile' ? ' is-mobile' : ''}`}
                  style={{
                    width: `${scaledBoxW}px`,
                    height: `${scaledBoxH}px`,
                  }}
                  data-scale={fitPercent}
                >
                  <iframe
                    key={`${format}-${scope}-${previewViewport}-${previewNonce}`}
                    title="EcoCode Live Preview"
                    className="cw-iframe-scaled"
                    style={{
                      width: `${frameNativeW}px`,
                      height: `${frameNativeH}px`,
                      transform: `scale(${computedScale})`,
                    }}
                    sandbox="allow-scripts"
                    srcDoc={debouncedPreviewHtml}
                    data-testid="code-preview-iframe"
                  />
                </div>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

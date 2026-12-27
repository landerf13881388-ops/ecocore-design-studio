import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  DocumentStore,
  ExportFormat,
  ExportPayload,
  ExportRow,
  PlannedExport,
  VariableMap,
} from '../engine';
import {
  artboardOwner,
  autoSuffixForScale,
  buildExportPayload,
  buildFramesToPdfPayload,
  collectExportTargets,
  collectRegionImageSources,
  ensureImageSourcesReady,
  EXPORT_FORMAT_INFO,
  exportPixelSize,
  ExportRegionError,
  planExports,
  renderExportToCanvas,
  resolveExportRegion,
} from '../engine';
import { isTauriRuntime, nativeExportBridge } from '../shell/native-project-file';
import { useDocument } from './useDocument';
import { useWorkspaceI18n } from './i18n-workspace';

interface ExportDialogProps {
  readonly open: boolean;
  readonly store: DocumentStore;
  readonly artboards: readonly string[];
  readonly selection: readonly string[];
  readonly projectFileName: string;
  /** Swaps the canvas selection — the "export the whole artboard" switch. */
  readonly onReplaceSelection: (ids: readonly string[]) => void;
  readonly onClose: () => void;
  readonly onNotify: (message: string, tone: 'success' | 'error' | 'info' | 'warning') => void;
}

type NodeId = string;

/**
 * The Figma-standard export flow. There is no scope picker: the current
 * selection decides what exports — every selected top-level layer becomes
 * its own file — and each export-setting row (format × size × suffix)
 * produces one output per layer. One output goes through the native Save
 * dialog; several outputs pick a folder once and land there together.
 */

const SCALE_PRESETS = [0.25, 0.5, 1, 2, 3, 4] as const;
const MAX_EXPORT_ROWS = 8;
const PREVIEW_BOX = 260;
/** Remembers the last-used export rows across sessions. */
const EXPORT_PREFS_KEY = 'studio.export.prefs.v2';

interface ExportPrefs {
  readonly rows?: ExportRow[];
}

function isValidRow(value: unknown): value is ExportRow {
  if (typeof value !== 'object' || value === null) return false;
  const row = value as Record<string, unknown>;
  if (typeof row.format !== 'string' || !(row.format in EXPORT_FORMAT_INFO)) return false;
  if (typeof row.scale !== 'number' || !(row.scale > 0)) return false;
  if (typeof row.suffix !== 'string') return false;
  if (
    row.customWidthPx !== undefined &&
    (typeof row.customWidthPx !== 'number' || !(row.customWidthPx > 0))
  ) {
    return false;
  }
  return true;
}

function loadExportPrefs(): ExportPrefs {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(EXPORT_PREFS_KEY);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return {};
    const rows = (parsed as Record<string, unknown>).rows;
    if (!Array.isArray(rows)) return {};
    return { rows: rows.filter(isValidRow).slice(0, MAX_EXPORT_ROWS) };
  } catch {
    return {};
  }
}

function saveExportPrefs(prefs: ExportPrefs): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(EXPORT_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Storage may be unavailable (private mode); preferences are best-effort.
  }
}

function baseName(fileName: string): string {
  const trimmed = fileName.trim().length > 0 ? fileName.trim() : 'Untitled';
  return trimmed.replace(/\.(studio|json)$/i, '');
}

let measureContext: CanvasRenderingContext2D | null | undefined;
function measureForSvg(text: string, font: string): number {
  if (typeof document === 'undefined') return text.length * 8;
  if (measureContext === undefined) measureContext = document.createElement('canvas').getContext('2d');
  const ctx = measureContext;
  if (ctx === null) return text.length * 8;
  ctx.font = font;
  return ctx.measureText(text).width;
}

async function canvasToJpegBytes(canvas: HTMLCanvasElement, quality: number): Promise<Uint8Array | null> {
  const blob = await new Promise<Blob | null>((resolve) => {
    try {
      canvas.toBlob(resolve, 'image/jpeg', quality);
    } catch {
      resolve(null);
    }
  });
  if (blob === null) return null;
  return new Uint8Array(await blob.arrayBuffer());
}

function plural(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? '' : 's'}`;
}

export function ExportDialog({
  open,
  store,
  artboards,
  selection,
  projectFileName,
  onReplaceSelection,
  onClose,
  onNotify,
}: ExportDialogProps) {
  const { w, dir, isRtl, language } = useWorkspaceI18n();
  const doc = useDocument(store);
  const nodes = doc.nodes;
  const [rows, setRows] = useState<ExportRow[]>([{ format: 'png', scale: 1, suffix: '' }]);
  const [customNames, setCustomNames] = useState<Record<NodeId, string>>({});
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [framesPdfBusy, setFramesPdfBusy] = useState(false);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Reset to the remembered rows each time the dialog opens.
  useEffect(() => {
    if (!open) return;
    const prefs = loadExportPrefs();
    if (prefs.rows !== undefined && prefs.rows.length > 0) setRows(prefs.rows);
    setCustomNames({});
    setBusy(false);
    setFramesPdfBusy(false);
    setProgress('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Persist the export rows as soon as they change.
  useEffect(() => {
    if (!open) return;
    saveExportPrefs({ rows });
  }, [open, rows]);

  // Figma model: the selection is the export list — one target per selected
  // top-level layer. With NOTHING selected the normal mode takes over: the
  // whole canvas exports — every top-level artboard as one flattened image —
  // the "select all frames" result without making you select them. Only a
  // document with no artboards at all falls back to guidance.
  const wholeCanvasMode = open && selection.length === 0 && artboards.length > 0;
  const targets = useMemo(() => {
    if (!open) return [];
    const effectiveSelection = selection.length > 0 ? selection : artboards;
    return collectExportTargets({ nodes, rootId: store.rootId, artboards, selection: effectiveSelection });
    // `doc` participates so the targets recompute on every store write.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, doc, store, artboards, selection]);

  const namedTargets = useMemo(
    () =>
      targets.map((target) => {
        const override = customNames[target.nodeId];
        const trimmed = override !== undefined ? override.trim() : '';
        return trimmed.length > 0 ? { ...target, name: trimmed } : target;
      }),
    [targets, customNames],
  );

  const planned = useMemo(
    () => (namedTargets.length > 0 ? planExports(namedTargets, rows) : []),
    [namedTargets, rows],
  );

  // Figma's whole-frame answer to "one image of the entire artboard": select
  // the board itself. When the current export list is layers *inside*
  // artboards, offer the owning boards as the export list instead — one
  // flattened image per board. Any artboard in the list (or a layer on the
  // pasteboard) disables the switch.
  const artboardSwitchIds = useMemo((): string[] => {
    if (targets.length === 0) return [];
    const boards: string[] = [];
    for (const target of targets) {
      if (nodes[target.nodeId] === undefined) return [];
      const owner = artboardOwner(nodes, target.nodeId, artboards);
      if (owner === null || owner === target.nodeId) return [];
      if (!boards.includes(owner)) boards.push(owner);
    }
    return boards;
  }, [targets, nodes, artboards]);

  const previewRegion = useMemo(() => {
    if (!open || targets.length === 0) return null;
    try {
      return resolveExportRegion(
        { nodes, rootId: store.rootId, artboards, selection: [targets[0]!.nodeId] },
        'selection',
      );
    } catch {
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, doc, store, artboards, targets]);

  const previewRow = rows[0];
  const previewSize =
    previewRegion === null ? null : exportPixelSize(previewRegion.bounds, previewRow?.scale ?? 1);

  // Live preview of the first target through the real exporter, redrawn on
  // every document or row change. PNG outputs sit on the checkerboard.
  useEffect(() => {
    if (!open || previewRegion === null) return;
    let cancelled = false;
    const previewScale = Math.min(
      1,
      PREVIEW_BOX / Math.max(previewRegion.bounds.width, previewRegion.bounds.height),
    );
    const draw = (): void => {
      if (cancelled) return;
      const target = previewCanvasRef.current;
      if (target === null) return;
      const source = renderExportToCanvas({
        nodes,
        rootId: store.rootId,
        region: previewRegion,
        scale: previewScale,
        transparent: previewRow?.format === 'png' || previewRow?.format === 'svg',
        background: '#ffffff',
        variables: doc.variables as VariableMap,
        resolveImageSource: (assetId) => store.assetStore.getObjectUrl(assetId),
        onAssetChange: () => {
          // A lazy image finished decoding; repaint once it has.
          if (!cancelled) window.requestAnimationFrame(draw);
        },
      });
      if (source === null) return;
      const ctx = target.getContext('2d');
      if (ctx === null) return;
      const box = 240;
      const aspect = previewRegion.bounds.width / Math.max(1, previewRegion.bounds.height);
      const drawWidth = aspect >= 1 ? box : Math.round(box * aspect);
      const drawHeight = aspect >= 1 ? Math.round(box / aspect) : box;
      target.width = drawWidth;
      target.height = drawHeight;
      ctx.clearRect(0, 0, drawWidth, drawHeight);
      ctx.drawImage(source, 0, 0, drawWidth, drawHeight);
    };
    // v51.6: ranged opens hydrate deferred asset bytes in the background —
    // wait for them (a no-op once hydrated) so the preview never paints
    // placeholder-empty images right after a large project opens.
    void store.assetStore
      .whenAllSourcesReady()
      .catch(() => undefined)
      .then(async () => {
        if (cancelled) return;
        const previewSources = collectRegionImageSources(
          nodes,
          store.rootId,
          previewRegion,
          (assetId) => store.assetStore.getObjectUrl(assetId),
        );
        if (previewSources.length > 0) {
          await ensureImageSourcesReady(previewSources).catch(() => undefined);
        }
        if (!cancelled) draw();
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, doc, previewRegion, rows]);

  const updateRow = useCallback((index: number, patch: Partial<ExportRow>): void => {
    setRows((current) =>
      current.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)),
    );
  }, []);

  const handleSizeChange = useCallback(
    (index: number, value: string): void => {
      if (value === 'custom') {
        // Seed the custom width from the first target at the current preset.
        const first = targets[0];
        const seed = first === undefined ? 800 : Math.round(first.bounds.width * 1);
        updateRow(index, { customWidthPx: Math.max(1, seed) });
        return;
      }
      const scale = Number(value);
      if (!(scale > 0)) return;
      // Figma keeps the suffix in sync with the size preset.
      updateRow(index, { scale, customWidthPx: undefined, suffix: autoSuffixForScale(scale) });
    },
    [targets, updateRow],
  );

  const addRow = useCallback((): void => {
    setRows((current) =>
      current.length >= MAX_EXPORT_ROWS
        ? current
        : [...current, { format: 'png', scale: 1, suffix: '' }],
    );
  }, []);

  const removeRow = useCallback((index: number): void => {
    setRows((current) => (current.length <= 1 ? current : current.filter((_, i) => i !== index)));
  }, []);

  const handleExport = useCallback(async (): Promise<void> => {
    if (planned.length === 0 || busy) return;
    setBusy(true);
    try {
      // v51.6: ranged opens hydrate deferred asset bytes in the background —
      // resolve them (no-op once hydrated) so an export right after opening a
      // large project cannot encode placeholder-empty images.
      await store.assetStore.whenAllSourcesReady().catch(() => undefined);
      const buildOne = async (item: PlannedExport): Promise<ExportPayload> => {
        // buildExportPayload deterministically awaits ensureImageSourcesReady
        // before rasterizing, so every cold/evicted/queued image in the target
        // region is decoded first; keep a short retry fallback in case an asset
        // finishes replacing itself mid-render.
        let payload: ExportPayload | null = null;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          let assetChanged = false;
          payload = await buildExportPayload(
            { nodes, rootId: store.rootId, artboards, selection: [item.target.nodeId] },
            {
              scope: 'selection',
              format: item.row.format,
              scale: item.scale,
              quality: 0.92,
              // Figma PNGs keep the alpha where nothing is painted; the
              // layer's own fill comes along. JPG flattens on white.
              transparent: item.row.format === 'png',
              fileName: item.fileName,
            },
            {
              variables: doc.variables as VariableMap,
              resolveImageSource: (assetId) => store.assetStore.getObjectUrl(assetId),
              measureText: measureForSvg,
              title: baseName(projectFileName),
              onAssetChange: () => {
                assetChanged = true;
              },
            },
          );
          if (!assetChanged) break;
          await new Promise((resolve) => window.setTimeout(resolve, 100));
        }
        if (payload === null) throw new Error('The export render did not settle.');
        return payload;
      };

      if (isTauriRuntime()) {
        if (planned.length === 1) {
          const item = planned[0]!;
          const target = await nativeExportBridge.pickTarget(item.fileName, item.row.format);
          if (target === null) return; // user cancelled the Save dialog
          setProgress('1/1');
          const payload = await buildOne(item);
          await nativeExportBridge.writeTarget(target, payload.bytes);
        } else {
          const folder = await nativeExportBridge.pickFolder();
          if (folder === null) return; // user cancelled the folder picker
          for (let index = 0; index < planned.length; index += 1) {
            const item = planned[index]!;
            setProgress(`${index + 1}/${planned.length}`);
            const payload = await buildOne(item);
            const staged = await nativeExportBridge.stageFile(folder, payload.fileName);
            await nativeExportBridge.writeTarget(staged, payload.bytes);
          }
        }
        onNotify(`Exported ${plural(planned.length, 'file')}`, 'success');
      } else {
        for (let index = 0; index < planned.length; index += 1) {
          setProgress(`${index + 1}/${planned.length}`);
          const payload = await buildOne(planned[index]!);
          const blob = new Blob([payload.bytes as BlobPart], { type: payload.mime });
          const url = URL.createObjectURL(blob);
          const anchor = document.createElement('a');
          anchor.href = url;
          anchor.download = payload.fileName;
          anchor.click();
          window.setTimeout(() => URL.revokeObjectURL(url), 1000);
          if (planned.length > 1) {
            // Give the browser a beat between downloads so none is dropped.
            await new Promise((resolve) => window.setTimeout(resolve, 200));
          }
        }
        onNotify(`Export started: ${plural(planned.length, 'file')}`, 'info');
      }
      onClose();
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'name' in error &&
        (error as { name?: unknown }).name === 'AbortError'
      ) {
        return;
      }
      onNotify(
        error instanceof ExportRegionError
          ? error.message
          : error instanceof Error
            ? `Export failed: ${error.message}`
            : 'Export failed',
        'error',
      );
    } finally {
      setBusy(false);
      setProgress('');
    }
  }, [artboards, busy, doc, nodes, onClose, onNotify, planned, projectFileName, store]);

  const handleFramesPdf = useCallback(async (): Promise<void> => {
    if (framesPdfBusy) return;
    setFramesPdfBusy(true);
    try {
      const payload = await buildFramesToPdfPayload(
        { nodes, rootId: store.rootId, artboards, selection },
        artboards,
        {
          fileName: `${baseName(projectFileName)}-frames`,
          title: baseName(projectFileName),
          variables: doc.variables as VariableMap,
          resolveImageSource: (assetId) => store.assetStore.getObjectUrl(assetId),
          measureText: measureForSvg,
        },
      );
      if (isTauriRuntime()) {
        const target = await nativeExportBridge.pickTarget(payload.fileName, 'pdf');
        if (target === null) return; // user cancelled the Save dialog
        await nativeExportBridge.writeTarget(target, payload.bytes);
        onNotify(
          `Exported ${plural(payload.pages, 'page')} to PDF`,
          'success',
        );
      } else {
        const blob = new Blob([payload.bytes as BlobPart], { type: payload.mime });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = payload.fileName;
        anchor.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        onNotify(`Export started: ${payload.fileName}`, 'info');
      }
      onClose();
    } catch (error) {
      onNotify(
        error instanceof ExportRegionError
          ? error.message
          : error instanceof Error
            ? `Export failed: ${error.message}`
            : 'Export failed',
        'error',
      );
    } finally {
      setFramesPdfBusy(false);
    }
  }, [artboards, doc, framesPdfBusy, nodes, onClose, onNotify, projectFileName, store, selection]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || busy || framesPdfBusy) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, busy, framesPdfBusy, onClose]);

  if (!open) return null;

  const canExport = targets.length > 0 && !busy && !framesPdfBusy;
  const firstPlanned = planned[0];
  const soleTarget = targets.length === 1 ? nodes[targets[0]!.nodeId] : undefined;
  const soleIsArtboard = soleTarget?.type === 'frame' && soleTarget.isArtboard === true;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy && !framesPdfBusy) {
          onClose();
        }
      }}
    >
      <section
        className={`modal-card export-dialog${isRtl ? ' is-rtl' : ''}`}
        dir={dir}
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-title"
      >
        <header className="modal-head">
          <div>
            <h2 id="export-title">{w.exportTitle}</h2>
            <p>
              {wholeCanvasMode
                ? `Nothing is selected — the whole canvas is the export: ${plural(targets.length, 'artboard')}, one flattened image each.`
                : targets.length > 0
                  ? soleIsArtboard
                    ? 'The whole artboard is selected — it exports as one flattened image.'
                    : `${plural(targets.length, 'layer')} selected — each exports as its own file, like Figma.`
                  : 'Select layers on the canvas to export them. Select an artboard — or press Escape on a layer — to export everything on it as one image.'}
            </p>
          </div>
          <button type="button" className="modal-close" aria-label={w.exportCloseAria} onClick={onClose}>
            ×
          </button>
        </header>

        <div className="export-body">
          <div className="export-preview-pane">
            {previewRegion === null ? (
              <div className="export-preview export-preview-empty" aria-hidden="true" />
            ) : (
              <div className="export-preview" dir="ltr" aria-hidden="true">
                <canvas ref={previewCanvasRef} />
              </div>
            )}
            <span className="export-size-label" dir={firstPlanned === undefined ? dir : 'ltr'}>
              {firstPlanned === undefined
                ? previewRegion === null
                  ? w.exportNothingSelected
                  : ''
                : `${firstPlanned.pixelWidth} × ${firstPlanned.pixelHeight} px`}
            </span>
            {targets.length > 1 ? (
              <ul className="export-targets" aria-label="Layers to export">
                {targets.slice(0, 8).map((target) => {
                  const custom = customNames[target.nodeId]?.trim();
                  return <li key={target.nodeId}>{custom && custom.length > 0 ? custom : target.name}</li>;
                })}
                {targets.length > 8 ? <li>+{targets.length - 8} more</li> : null}
              </ul>
            ) : null}
            {artboardSwitchIds.length > 0 && !busy && !framesPdfBusy ? (
              <div className="export-board-switch">
                <span>
                  Each layer exports as its own file, Figma-style. Want the whole
                  artboard flattened into one image?
                </span>
                <button type="button" onClick={() => onReplaceSelection(artboardSwitchIds)}>
                  {artboardSwitchIds.length === 1
                    ? 'Export the whole artboard'
                    : `Export ${artboardSwitchIds.length} artboards`}
                </button>
              </div>
            ) : null}
          </div>

          <div className="export-controls">
            {targets.length > 0 ? (
              <div className="export-field">
                <span className="export-field-label">
                  {targets.length === 1 ? w.exportFileName : w.exportFileNames}
                </span>
                <div className="export-name-list">
                  {targets.map((target) => {
                    const value = customNames[target.nodeId] ?? target.name;
                    const isModified =
                      customNames[target.nodeId] !== undefined &&
                      customNames[target.nodeId]!.trim() !== target.name;
                    return (
                      <div className="export-name-row" key={target.nodeId}>
                        <input
                          type="text"
                          className="export-name-input"
                          aria-label={`${w.exportFileName}: ${target.name}`}
                          placeholder={target.name}
                          value={value}
                          onChange={(event) => {
                            const nextVal = event.target.value;
                            setCustomNames((prev) => ({
                              ...prev,
                              [target.nodeId]: nextVal,
                            }));
                          }}
                        />
                        {targets.length > 1 ? (
                          <span className="export-name-meta" dir="ltr">
                            {Math.round(target.bounds.width)}×{Math.round(target.bounds.height)}
                          </span>
                        ) : null}
                        {isModified ? (
                          <button
                            type="button"
                            className="export-name-reset"
                            aria-label={`${w.exportResetName}: ${target.name}`}
                            title={w.exportResetName}
                            onClick={() => {
                              setCustomNames((prev) => {
                                const next = { ...prev };
                                delete next[target.nodeId];
                                return next;
                              });
                            }}
                          >
                            ↺
                          </button>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div className="export-field">
              <span className="export-field-label">{w.exportSettingsLabel}</span>
              <div className="export-rows">
                {rows.map((row, index) => (
                  <div className="export-row" key={index}>
                    <select
                      aria-label={w.exportFormat}
                      value={row.format}
                      onChange={(event) => updateRow(index, { format: event.target.value as ExportFormat })}
                    >
                      {(Object.keys(EXPORT_FORMAT_INFO) as ExportFormat[]).map((option) => (
                        <option key={option} value={option}>
                          {EXPORT_FORMAT_INFO[option].label}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label={w.exportSize}
                      value={row.customWidthPx !== undefined ? 'custom' : String(row.scale)}
                      onChange={(event) => handleSizeChange(index, event.target.value)}
                    >
                      {SCALE_PRESETS.map((preset) => (
                        <option key={preset} value={String(preset)}>
                          {preset}×
                        </option>
                      ))}
                      <option value="custom">{w.exportCustom}</option>
                    </select>
                    {row.customWidthPx !== undefined ? (
                      <input
                        type="number"
                        className="export-custom-width"
                        min={1}
                        aria-label="Width in pixels"
                        value={Math.round(row.customWidthPx)}
                        onChange={(event) => {
                          const width = Number(event.target.value);
                          updateRow(index, {
                            customWidthPx: Number.isFinite(width) && width > 0 ? Math.round(width) : 1,
                          });
                        }}
                      />
                    ) : null}
                    <input
                      type="text"
                      className="export-suffix"
                      aria-label={w.exportSuffix}
                      placeholder="@1x"
                      value={row.suffix}
                      onChange={(event) => updateRow(index, { suffix: event.target.value })}
                    />
                    <button
                      type="button"
                      className="export-row-remove"
                      aria-label="Remove export setting"
                      disabled={rows.length === 1}
                      onClick={() => removeRow(index)}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
              <button
                type="button"
                className="export-add"
                onClick={addRow}
                disabled={rows.length >= MAX_EXPORT_ROWS}
              >
                {w.exportAddRow}
              </button>
            </div>

            <div className="export-summary" role="status">
              <span>
                {plural(targets.length, 'layer')} × {plural(rows.length, 'setting')} ={' '}
                {plural(planned.length, 'file')}
              </span>
              {planned.length > 0 ? (
                <ul className="export-files">
                  {planned.slice(0, 6).map((item) => (
                    <li key={item.fileName}>{item.fileName}</li>
                  ))}
                  {planned.length > 6 ? <li>+{planned.length - 6} more</li> : null}
                </ul>
              ) : null}
              {planned.length > 1 ? (
                <p className="export-hint">
                  Multiple files pick one destination folder, Figma-style.
                </p>
              ) : null}
            </div>
          </div>
        </div>

        <footer className="modal-actions">
          <button
            type="button"
            className="modal-secondary"
            disabled={busy || framesPdfBusy}
            onClick={onClose}
          >
            {w.exportCancel}
          </button>
          {artboards.length > 0 ? (
            <button
              type="button"
              className="modal-secondary"
              disabled={busy || framesPdfBusy}
              onClick={() => void handleFramesPdf()}
            >
              {framesPdfBusy ? w.exportRendering : w.exportFramesPdf}
            </button>
          ) : null}
          <button
            type="button"
            className="modal-primary"
            disabled={!canExport}
            onClick={() => void handleExport()}
          >
            {busy
              ? progress.length > 0
                ? `${w.exportExporting} ${progress}`
                : w.exportExporting
              : language === 'en'
                ? `${w.exportAction} ${plural(planned.length, 'file')}`
                : `${w.exportAction} (${planned.length})`}
          </button>
        </footer>
      </section>
    </div>
  );
}

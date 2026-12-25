import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Crop,
  Download,
  FlipHorizontal2,
  FlipVertical2,
  Redo2,
  RotateCcw,
  RotateCw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react';
import {
  CROP_ASPECT_PRESETS,
  DEFAULT_ADJUSTMENTS,
  DEFAULT_IMAGE_EDIT_STATE,
  FULL_CROP,
  IMAGE_FILTER_PRESETS,
  applyPixelEdits,
  clamp,
  clampNormalizedRect,
  computeCropRectForAspect,
  computeOrientedDimensions,
  computeOutputDimensions,
  computeProxyDimensions,
  isDefaultImageEditState,
  isFullCrop,
  resolveOutputFormat,
  rotateLeft,
  rotateRight,
  type CropAspectId,
  type ImageAdjustments,
  type ImageEditState,
  type ImageFilterId,
  type ImageOutputFormat,
  type NormalizedRect,
} from '../engine/image/image-editor';
import {
  drawOrientedImage,
  renderEditedImageBlob,
  renderFilterThumbnail,
} from './image-editor-render';
import { useImageEditorI18n } from './i18n-image-editor';

export interface ImageEditorApplyPayload {
  readonly blob: Blob;
  readonly mime: string;
  readonly width: number;
  readonly height: number;
  readonly oldWidth: number;
  readonly oldHeight: number;
}

export interface ImageEditorModalProps {
  readonly open: boolean;
  readonly imageName: string;
  readonly sourceBlob: Blob | null;
  readonly sourceMime: string;
  readonly onApply: (payload: ImageEditorApplyPayload) => Promise<void> | void;
  readonly onClose: () => void;
  readonly onNotify?: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

type EditorTab = 'adjust' | 'filters' | 'crop';

type CropHandle = 'move' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

interface SliderDef {
  readonly key: keyof ImageAdjustments;
  readonly min: number;
  readonly max: number;
}

const LIGHT_SLIDERS: readonly SliderDef[] = [
  { key: 'exposure', min: -100, max: 100 },
  { key: 'brightness', min: -100, max: 100 },
  { key: 'contrast', min: -100, max: 100 },
  { key: 'highlights', min: -100, max: 100 },
  { key: 'shadows', min: -100, max: 100 },
];

const COLOR_SLIDERS: readonly SliderDef[] = [
  { key: 'saturation', min: -100, max: 100 },
  { key: 'vibrance', min: -100, max: 100 },
  { key: 'temperature', min: -100, max: 100 },
  { key: 'tint', min: -100, max: 100 },
];

const DETAIL_SLIDERS: readonly SliderDef[] = [
  { key: 'sharpness', min: 0, max: 100 },
  { key: 'blur', min: 0, max: 100 },
  { key: 'vignette', min: 0, max: 100 },
  { key: 'fade', min: 0, max: 100 },
];

const MAX_HISTORY = 40;
const PROXY_MAX_EDGE = 1440;

function statesEqual(a: ImageEditState, b: ImageEditState): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function safeDownloadName(name: string, ext: string): string {
  const base = name.trim().replace(/[\\/:*?"<>|]+/g, '-').replace(/\.[a-z0-9]{2,5}$/i, '') || 'image';
  return `${base}-edited.${ext}`;
}

export function ImageEditorModal({
  open,
  imageName,
  sourceBlob,
  sourceMime,
  onApply,
  onClose,
  onNotify,
}: ImageEditorModalProps) {
  const { ie, dir, isRtl } = useImageEditorI18n();

  const [tab, setTab] = useState<EditorTab>('adjust');
  const [editState, setEditState] = useState<ImageEditState>(DEFAULT_IMAGE_EDIT_STATE);
  const [history, setHistory] = useState<readonly ImageEditState[]>([DEFAULT_IMAGE_EDIT_STATE]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const [aspectId, setAspectId] = useState<CropAspectId>('free');
  const [cutMode, setCutMode] = useState(false);
  const [compareOriginal, setCompareOriginal] = useState(false);
  const [zoomMode, setZoomMode] = useState<'fit' | '100'>('fit');
  const [outputFormat, setOutputFormat] = useState<ImageOutputFormat>(() =>
    sourceMime === 'image/webp' ? 'webp' : 'png',
  );

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rendering, setRendering] = useState(false);
  const [origSize, setOrigSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [thumbs, setThumbs] = useState<Partial<Record<ImageFilterId, string>>>({});
  const [canvasDisplaySize, setCanvasDisplaySize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [cutDraft, setCutDraft] = useState<NormalizedRect | null>(null);

  const proxyCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const orientedCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageAreaRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const stateBeforeDragRef = useRef<ImageEditState | null>(null);
  const cropDragRef = useRef<{
    handle: CropHandle;
    startX: number;
    startY: number;
    startCrop: NormalizedRect;
    boxW: number;
    boxH: number;
  } | null>(null);
  const cutDragRef = useRef<{
    startX: number;
    startY: number;
    rect: DOMRect;
  } | null>(null);

  const isCroppingView = tab === 'crop' && !cutMode;

  const commitState = useCallback(
    (next: ImageEditState) => {
      setEditState(next);
      setHistory((prev) => {
        const sliced = prev.slice(0, historyIndex + 1);
        if (sliced.length > 0 && statesEqual(sliced[sliced.length - 1]!, next)) return sliced;
        const pushed = [...sliced, next];
        if (pushed.length > MAX_HISTORY) pushed.shift();
        setHistoryIndex(pushed.length - 1);
        return pushed;
      });
    },
    [historyIndex],
  );

  const pushSnapshotIfChanged = useCallback(
    (snapshot: ImageEditState) => {
      setHistory((prev) => {
        const sliced = prev.slice(0, historyIndex + 1);
        if (sliced.length > 0 && statesEqual(sliced[sliced.length - 1]!, snapshot)) return sliced;
        const pushed = [...sliced, snapshot];
        if (pushed.length > MAX_HISTORY) pushed.shift();
        setHistoryIndex(pushed.length - 1);
        return pushed;
      });
    },
    [historyIndex],
  );

  const canUndo = historyIndex > 0;
  const canRedo = historyIndex < history.length - 1;

  const handleUndo = useCallback(() => {
    if (historyIndex <= 0) return;
    const nextIdx = historyIndex - 1;
    setHistoryIndex(nextIdx);
    setEditState(history[nextIdx]!);
  }, [history, historyIndex]);

  const handleRedo = useCallback(() => {
    if (historyIndex >= history.length - 1) return;
    const nextIdx = historyIndex + 1;
    setHistoryIndex(nextIdx);
    setEditState(history[nextIdx]!);
  }, [history, historyIndex]);

  // Decode source blob once into a fast downscaled proxy + generate filter thumbnails
  useEffect(() => {
    if (!open) return;
    setTab('adjust');
    setEditState(DEFAULT_IMAGE_EDIT_STATE);
    setHistory([DEFAULT_IMAGE_EDIT_STATE]);
    setHistoryIndex(0);
    setAspectId('free');
    setCutMode(false);
    setCompareOriginal(false);
    setZoomMode('fit');
    setOutputFormat(sourceMime === 'image/webp' ? 'webp' : 'png');
    setLoadError(null);
    setLoading(true);
    setThumbs({});

    if (sourceBlob === null) {
      setLoading(false);
      setLoadError(ie.loadError);
      return;
    }

    let cancelled = false;
    let revoked = false;
    const url = URL.createObjectURL(sourceBlob);
    const revoke = () => {
      if (revoked) return;
      revoked = true;
      URL.revokeObjectURL(url);
    };
    const img = new Image();
    img.onload = () => {
      if (cancelled) {
        revoke();
        return;
      }
      const natW = img.naturalWidth || img.width;
      const natH = img.naturalHeight || img.height;
      setOrigSize({ width: natW, height: natH });

      const proxy = proxyCanvasRef.current ?? document.createElement('canvas');
      proxyCanvasRef.current = proxy;
      const pDim = computeProxyDimensions(natW, natH, PROXY_MAX_EDGE);
      proxy.width = pDim.width;
      proxy.height = pDim.height;
      const pctx = proxy.getContext('2d');
      if (pctx !== null) {
        pctx.clearRect(0, 0, pDim.width, pDim.height);
        pctx.drawImage(img, 0, 0, pDim.width, pDim.height);
      }

      if (orientedCanvasRef.current === null) {
        orientedCanvasRef.current = document.createElement('canvas');
      }

      // Generate small filter thumbnails once from proxy
      const generated: Partial<Record<ImageFilterId, string>> = {};
      for (const preset of IMAGE_FILTER_PRESETS) {
        generated[preset.id] = renderFilterThumbnail(proxy, preset.id, 96);
      }
      setThumbs(generated);
      setLoading(false);
      revoke();
    };
    img.onerror = () => {
      revoke();
      if (cancelled) return;
      setLoading(false);
      setLoadError(ie.loadError);
    };
    img.src = url;

    return () => {
      cancelled = true;
      img.onload = null;
      img.onerror = null;
      img.removeAttribute('src');
      revoke();
      // Free working buffers eagerly on close/unmount
      if (proxyCanvasRef.current !== null) {
        proxyCanvasRef.current.width = 0;
        proxyCanvasRef.current.height = 0;
      }
      if (orientedCanvasRef.current !== null) {
        orientedCanvasRef.current.width = 0;
        orientedCanvasRef.current.height = 0;
      }
      if (previewCanvasRef.current !== null) {
        previewCanvasRef.current.width = 0;
        previewCanvasRef.current.height = 0;
      }
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [open, sourceBlob, sourceMime, ie.loadError]);

  // Switch output format automatically to PNG if cutouts are created (preserve transparency)
  useEffect(() => {
    if (editState.cutouts.length > 0 && outputFormat === 'jpeg') {
      setOutputFormat('png');
    }
  }, [editState.cutouts.length, outputFormat]);

  // Live 60fps proxy preview render
  useEffect(() => {
    if (!open || loading || loadError !== null) return;
    const proxy = proxyCanvasRef.current;
    const oriented = orientedCanvasRef.current;
    const preview = previewCanvasRef.current;
    if (proxy === null || oriented === null || preview === null) return;
    if (proxy.width < 1 || proxy.height < 1) return;

    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const oDim = drawOrientedImage(proxy, proxy.width, proxy.height, editState, oriented);
      const crop = isCroppingView ? FULL_CROP : clampNormalizedRect(editState.crop, 0.005);
      const sx = Math.round(crop.x * oDim.width);
      const sy = Math.round(crop.y * oDim.height);
      const sw = Math.max(1, Math.round(crop.width * oDim.width));
      const sh = Math.max(1, Math.round(crop.height * oDim.height));

      if (preview.width !== sw) preview.width = sw;
      if (preview.height !== sh) preview.height = sh;
      const ctx = preview.getContext('2d', { willReadFrequently: true });
      if (ctx === null) return;

      ctx.clearRect(0, 0, sw, sh);
      ctx.drawImage(oriented, sx, sy, sw, sh, 0, 0, sw, sh);

      if (!compareOriginal) {
        const imgData = ctx.getImageData(0, 0, sw, sh);
        applyPixelEdits(imgData.data, sw, sh, editState, { applyCutouts: !isCroppingView });
        ctx.putImageData(imgData, 0, 0);
      }

      setCanvasDisplaySize((prev) =>
        prev.width === sw && prev.height === sh ? prev : { width: sw, height: sh },
      );
    });
  }, [open, loading, loadError, editState, isCroppingView, compareOriginal]);

  // Keyboard shortcuts inside modal
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!rendering) onClose();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        event.stopPropagation();
        if (event.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        event.stopPropagation();
        handleRedo();
        return;
      }
      if (event.key === '\\') {
        setCompareOriginal(true);
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === '\\') {
        setCompareOriginal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [open, rendering, onClose, handleUndo, handleRedo]);

  const orientedOrig = useMemo(
    () => computeOrientedDimensions(origSize.width, origSize.height, editState.rotate),
    [origSize.width, origSize.height, editState.rotate],
  );

  const outputDims = useMemo(
    () => computeOutputDimensions(origSize.width, origSize.height, editState.rotate, editState.crop),
    [origSize.width, origSize.height, editState.rotate, editState.crop],
  );

  const isDirty = !isDefaultImageEditState(editState);

  const updateAdjustment = useCallback((key: keyof ImageAdjustments, value: number) => {
    setEditState((prev) => ({
      ...prev,
      adjustments: {
        ...prev.adjustments,
        [key]: value,
      },
    }));
  }, []);

  const beginSliderDrag = useCallback(() => {
    stateBeforeDragRef.current = editState;
  }, [editState]);

  const endSliderDrag = useCallback(() => {
    if (stateBeforeDragRef.current !== null && !statesEqual(stateBeforeDragRef.current, editState)) {
      pushSnapshotIfChanged(editState);
    }
    stateBeforeDragRef.current = null;
  }, [editState, pushSnapshotIfChanged]);

  const resetAdjustment = useCallback(
    (key: keyof ImageAdjustments) => {
      const next: ImageEditState = {
        ...editState,
        adjustments: { ...editState.adjustments, [key]: 0 },
      };
      commitState(next);
    },
    [editState, commitState],
  );

  const handleSelectAspect = useCallback(
    (nextAspect: CropAspectId) => {
      setAspectId(nextAspect);
      const spec = CROP_ASPECT_PRESETS.find((p) => p.id === nextAspect);
      if (spec === undefined) return;
      const nextCrop = computeCropRectForAspect(orientedOrig.width, orientedOrig.height, spec.ratio);
      commitState({ ...editState, crop: nextCrop });
    },
    [orientedOrig.width, orientedOrig.height, editState, commitState],
  );

  // Crop box pointer drag handlers
  const onCropHandlePointerDown = (
    event: React.PointerEvent<HTMLElement>,
    handle: CropHandle,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const preview = previewCanvasRef.current;
    if (preview === null) return;
    const rect = preview.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    cropDragRef.current = {
      handle,
      startX: event.clientX,
      startY: event.clientY,
      startCrop: editState.crop,
      boxW: rect.width,
      boxH: rect.height,
    };
  };

  const onCropPointerMove = (event: React.PointerEvent<HTMLElement>) => {
    const drag = cropDragRef.current;
    if (drag === null) return;
    const dx = (event.clientX - drag.startX) / drag.boxW;
    const dy = (event.clientY - drag.startY) / drag.boxH;
    const sc = drag.startCrop;
    const minSize = 0.05;

    let x = sc.x;
    let y = sc.y;
    let w = sc.width;
    let h = sc.height;

    if (drag.handle === 'move') {
      x = clamp(sc.x + dx, 0, 1 - sc.width);
      y = clamp(sc.y + dy, 0, 1 - sc.height);
    } else {
      if (drag.handle.includes('w')) {
        const nextX = clamp(sc.x + dx, 0, sc.x + sc.width - minSize);
        w = sc.width - (nextX - sc.x);
        x = nextX;
      }
      if (drag.handle.includes('e')) {
        w = clamp(sc.width + dx, minSize, 1 - sc.x);
      }
      if (drag.handle.includes('n')) {
        const nextY = clamp(sc.y + dy, 0, sc.y + sc.height - minSize);
        h = sc.height - (nextY - sc.y);
        y = nextY;
      }
      if (drag.handle.includes('s')) {
        h = clamp(sc.height + dy, minSize, 1 - sc.y);
      }

      // Lock aspect ratio if a preset is selected
      const ratioSpec = CROP_ASPECT_PRESETS.find((p) => p.id === aspectId);
      if (ratioSpec?.ratio != null && orientedOrig.width > 0 && orientedOrig.height > 0) {
        const targetNormRatio = ratioSpec.ratio * (orientedOrig.height / orientedOrig.width);
        if (drag.handle === 'n' || drag.handle === 's') {
          const desiredW = h * targetNormRatio;
          w = clamp(desiredW, minSize, 1 - x);
          h = w / targetNormRatio;
        } else {
          const desiredH = w / targetNormRatio;
          h = clamp(desiredH, minSize, 1 - y);
          w = h * targetNormRatio;
        }
      }
    }

    setEditState((prev) => ({
      ...prev,
      crop: clampNormalizedRect({ x, y, width: w, height: h }, minSize),
    }));
  };

  const onCropPointerUp = () => {
    if (cropDragRef.current === null) return;
    cropDragRef.current = null;
    pushSnapshotIfChanged(editState);
  };

  // Cutout rectangle drag handlers (only active when tab === 'crop' && cutMode)
  const onCutPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!cutMode || tab !== 'crop') return;
    const preview = previewCanvasRef.current;
    if (preview === null) return;
    const rect = preview.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const nx = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const ny = clamp((event.clientY - rect.top) / rect.height, 0, 1);
    cutDragRef.current = { startX: nx, startY: ny, rect };
    setCutDraft({ x: nx, y: ny, width: 0, height: 0 });
  };

  const onCutPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = cutDragRef.current;
    if (drag === null) return;
    const nx = clamp((event.clientX - drag.rect.left) / drag.rect.width, 0, 1);
    const ny = clamp((event.clientY - drag.rect.top) / drag.rect.height, 0, 1);
    setCutDraft({
      x: Math.min(drag.startX, nx),
      y: Math.min(drag.startY, ny),
      width: Math.abs(nx - drag.startX),
      height: Math.abs(ny - drag.startY),
    });
  };

  const onCutPointerUp = () => {
    const drag = cutDragRef.current;
    cutDragRef.current = null;
    if (drag === null) return;
    if (cutDraft !== null && cutDraft.width >= 0.01 && cutDraft.height >= 0.01) {
      commitState({
        ...editState,
        cutouts: [...editState.cutouts, clampNormalizedRect(cutDraft, 0.005)],
      });
    }
    setCutDraft(null);
  };

  const handleApply = async () => {
    if (sourceBlob === null || rendering) return;
    setRendering(true);
    try {
      const fmt = resolveOutputFormat(sourceMime, editState, outputFormat);
      const result = await renderEditedImageBlob(
        sourceBlob,
        editState,
        fmt.mime,
        fmt.format === 'jpeg' ? 0.92 : 0.94,
      );
      await onApply({
        blob: result.blob,
        mime: fmt.mime,
        width: result.width,
        height: result.height,
        oldWidth: origSize.width,
        oldHeight: origSize.height,
      });
      onNotify?.(ie.appliedNotice, 'success');
      onClose();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : ie.loadError, 'error');
    } finally {
      setRendering(false);
    }
  };

  const handleExportPng = async () => {
    if (sourceBlob === null || rendering) return;
    setRendering(true);
    try {
      const result = await renderEditedImageBlob(sourceBlob, editState, 'image/png', 1);
      const url = URL.createObjectURL(result.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = safeDownloadName(imageName, 'png');
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotify?.(ie.exportedNotice, 'success');
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : ie.loadError, 'error');
    } finally {
      setRendering(false);
    }
  };

  if (!open) return null;

  const renderSliderGroup = (title: string, defs: readonly SliderDef[]) => (
    <div className="img-editor-group">
      <div className="img-editor-group-title">{title}</div>
      {defs.map((def) => {
        const val = Math.round(editState.adjustments[def.key]);
        const pct = ((val - def.min) / (def.max - def.min)) * 100;
        const centerPct = ((0 - def.min) / (def.max - def.min)) * 100;
        return (
          <div key={def.key} className="img-editor-slider-row">
            <div className="img-editor-slider-head">
              <button
                type="button"
                className="img-editor-slider-label"
                onDoubleClick={() => resetAdjustment(def.key)}
                title={ie.sliderHint}
              >
                {ie.labels[def.key]}
              </button>
              <span className={`img-editor-slider-val${val !== 0 ? ' is-modified' : ''}`}>
                {val > 0 && def.min < 0 ? `+${val}` : val}
              </span>
            </div>
            <div className="img-editor-range-wrap" dir="ltr">
              <div className="img-editor-range-track" aria-hidden="true">
                <div
                  className="img-editor-range-fill"
                  style={{
                    left: `${Math.min(pct, centerPct)}%`,
                    width: `${Math.abs(pct - centerPct)}%`,
                  }}
                />
              </div>
              <input
                type="range"
                min={def.min}
                max={def.max}
                step={1}
                value={val}
                aria-label={ie.labels[def.key]}
                onPointerDown={beginSliderDrag}
                onPointerUp={endSliderDrag}
                onBlur={endSliderDrag}
                onChange={(e) => updateAdjustment(def.key, Number(e.target.value))}
                className="img-editor-range"
              />
            </div>
          </div>
        );
      })}
    </div>
  );

  const modal = (
    <div
      className={`img-editor-backdrop${isRtl ? ' is-rtl' : ''}`}
      dir={dir}
      role="dialog"
      aria-modal="true"
      aria-label={ie.title}
      data-testid="image-editor-modal"
    >
      <div className="img-editor-shell">
        {/* Top bar */}
        <header className="img-editor-header">
          <div className="img-editor-title-block">
            <div className="img-editor-title-row">
              <h2 className="img-editor-title">{ie.title}</h2>
              <span className="img-editor-file-pill" title={imageName}>
                {imageName}
              </span>
              {origSize.width > 0 && (
                <span className="img-editor-dims" dir="ltr">
                  {outputDims.width} × {outputDims.height} px
                </span>
              )}
            </div>
            <span className="img-editor-subtitle">{ie.subtitle}</span>
          </div>

          <div className="img-editor-header-actions">
            <button
              type="button"
              className="img-editor-icon-btn"
              onClick={handleUndo}
              disabled={!canUndo || rendering}
              title={`${ie.undoBtn} (Ctrl+Z)`}
              aria-label={ie.undoBtn}
            >
              <Undo2 size={15} />
            </button>
            <button
              type="button"
              className="img-editor-icon-btn"
              onClick={handleRedo}
              disabled={!canRedo || rendering}
              title={`${ie.redoBtn} (Ctrl+Y)`}
              aria-label={ie.redoBtn}
            >
              <Redo2 size={15} />
            </button>
            <button
              type="button"
              className={`img-editor-btn${compareOriginal ? ' is-active' : ''}`}
              onClick={() => setCompareOriginal((v) => !v)}
              disabled={!isDirty || loading}
              aria-pressed={compareOriginal}
              title={`${ie.compareBtn} (\\)`}
            >
              {ie.compareBtn}
            </button>
            <button
              type="button"
              className="img-editor-btn"
              onClick={() => {
                setAspectId('free');
                setCutMode(false);
                commitState(DEFAULT_IMAGE_EDIT_STATE);
              }}
              disabled={!isDirty || rendering}
            >
              {ie.resetAllBtn}
            </button>
            <div className="img-editor-header-sep" aria-hidden="true" />
            <button
              type="button"
              className="img-editor-btn"
              onClick={handleExportPng}
              disabled={loading || loadError !== null || rendering}
            >
              <Download size={14} />
              <span>{ie.exportPngBtn}</span>
            </button>
            <button
              type="button"
              className="img-editor-btn"
              onClick={onClose}
              disabled={rendering}
            >
              {ie.cancelBtn}
            </button>
            <button
              type="button"
              className="img-editor-btn is-primary"
              data-testid="image-editor-apply"
              onClick={handleApply}
              disabled={loading || loadError !== null || rendering}
            >
              <Check size={14} />
              <span>{rendering ? ie.applyingBtn : ie.applyBtn}</span>
            </button>
            <button
              type="button"
              className="img-editor-icon-btn"
              onClick={onClose}
              disabled={rendering}
              aria-label={ie.cancelBtn}
            >
              <X size={16} />
            </button>
          </div>
        </header>

        {/* Main body */}
        <div className="img-editor-body">
          {/* Live Stage (always LTR for predictable crop/cut coordinates) */}
          <div className="img-editor-stage" ref={stageAreaRef} dir="ltr">
            {loading ? (
              <div className="img-editor-status">{ie.loadingImage}</div>
            ) : loadError !== null ? (
              <div className="img-editor-status is-error">{loadError}</div>
            ) : (
              <div
                className={`img-editor-canvas-frame${zoomMode === '100' ? ' is-zoom-100' : ''}${
                  tab === 'crop' && cutMode ? ' is-cut-cursor' : ''
                }`}
              >
                <div className="img-editor-canvas-inner">
                  <canvas
                    ref={previewCanvasRef}
                    className="img-editor-canvas"
                    data-testid="image-editor-canvas"
                    style={
                      zoomMode === '100' && canvasDisplaySize.width > 0
                        ? { width: outputDims.width, height: outputDims.height }
                        : undefined
                    }
                  />

                  {compareOriginal && (
                    <div className="img-editor-compare-badge">{ie.comparingBadge}</div>
                  )}

                  {/* Crop box overlay */}
                  {isCroppingView && !compareOriginal && (
                    <div
                      className="img-editor-crop-layer"
                      onPointerMove={onCropPointerMove}
                      onPointerUp={onCropPointerUp}
                      onPointerCancel={onCropPointerUp}
                    >
                      <div
                        className="img-editor-crop-box"
                        style={{
                          left: `${editState.crop.x * 100}%`,
                          top: `${editState.crop.y * 100}%`,
                          width: `${editState.crop.width * 100}%`,
                          height: `${editState.crop.height * 100}%`,
                        }}
                        onPointerDown={(e) => onCropHandlePointerDown(e, 'move')}
                      >
                        <div className="img-editor-crop-grid" aria-hidden="true">
                          <span className="g-v1" />
                          <span className="g-v2" />
                          <span className="g-h1" />
                          <span className="g-h2" />
                        </div>
                        {(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const).map((h) => (
                          <span
                            key={h}
                            className={`img-editor-crop-handle is-${h}`}
                            onPointerDown={(e) => onCropHandlePointerDown(e, h)}
                          />
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Cutout rectangle drag overlay */}
                  {tab === 'crop' && cutMode && !compareOriginal && (
                    <div
                      className="img-editor-cut-layer"
                      onPointerDown={onCutPointerDown}
                      onPointerMove={onCutPointerMove}
                      onPointerUp={onCutPointerUp}
                      onPointerCancel={onCutPointerUp}
                    >
                      {cutDraft !== null && (
                        <div
                          className="img-editor-cut-draft"
                          style={{
                            left: `${cutDraft.x * 100}%`,
                            top: `${cutDraft.y * 100}%`,
                            width: `${cutDraft.width * 100}%`,
                            height: `${cutDraft.height * 100}%`,
                          }}
                        />
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Bottom floating micro-bar */}
            {!loading && loadError === null && (
              <div className="img-editor-stage-bar">
                <div className="img-editor-seg">
                  <button
                    type="button"
                    className={zoomMode === 'fit' ? 'is-active' : ''}
                    aria-pressed={zoomMode === 'fit'}
                    onClick={() => setZoomMode('fit')}
                  >
                    {ie.zoomFit}
                  </button>
                  <button
                    type="button"
                    className={zoomMode === '100' ? 'is-active' : ''}
                    aria-pressed={zoomMode === '100'}
                    onClick={() => setZoomMode('100')}
                  >
                    {ie.zoom100}
                  </button>
                </div>
                <div className="img-editor-format-row">
                  <span className="img-editor-format-label">{ie.formatLabel}</span>
                  <select
                    value={outputFormat}
                    onChange={(e) => setOutputFormat(e.target.value as ImageOutputFormat)}
                    aria-label={ie.formatLabel}
                    className="img-editor-select"
                  >
                    <option value="png">PNG</option>
                    <option value="webp">WebP</option>
                    <option value="jpeg" disabled={editState.cutouts.length > 0}>
                      JPEG
                    </option>
                  </select>
                </div>
              </div>
            )}
          </div>

          {/* Right/Side Inspector */}
          <aside className="img-editor-sidebar">
            <div className="img-editor-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'adjust'}
                className={`img-editor-tab${tab === 'adjust' ? ' is-active' : ''}`}
                onClick={() => setTab('adjust')}
              >
                <SlidersHorizontal size={14} />
                <span>{ie.tabAdjust}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'filters'}
                className={`img-editor-tab${tab === 'filters' ? ' is-active' : ''}`}
                onClick={() => setTab('filters')}
              >
                <Sparkles size={14} />
                <span>{ie.tabFilters}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'crop'}
                className={`img-editor-tab${tab === 'crop' ? ' is-active' : ''}`}
                onClick={() => setTab('crop')}
              >
                <Crop size={14} />
                <span>{ie.tabCrop}</span>
              </button>
            </div>

            <div className="img-editor-sidebar-scroll">
              {tab === 'adjust' && (
                <>
                  <div className="img-editor-section-top">
                    <span className="img-editor-hint">{ie.sliderHint}</span>
                    <button
                      type="button"
                      className="img-editor-link-btn"
                      onClick={() =>
                        commitState({ ...editState, adjustments: DEFAULT_ADJUSTMENTS })
                      }
                    >
                      {ie.resetSectionBtn}
                    </button>
                  </div>
                  {renderSliderGroup(ie.groupLight, LIGHT_SLIDERS)}
                  {renderSliderGroup(ie.groupColor, COLOR_SLIDERS)}
                  {renderSliderGroup(ie.groupDetail, DETAIL_SLIDERS)}
                </>
              )}

              {tab === 'filters' && (
                <div className="img-editor-filters-pane">
                  {editState.filterId !== 'none' && (
                    <div className="img-editor-slider-row">
                      <div className="img-editor-slider-head">
                        <span className="img-editor-slider-label">{ie.filterIntensity}</span>
                        <span className="img-editor-slider-val is-modified">
                          {Math.round(editState.filterIntensity)}%
                        </span>
                      </div>
                      <div className="img-editor-range-wrap" dir="ltr">
                        <div className="img-editor-range-track" aria-hidden="true">
                          <div
                            className="img-editor-range-fill"
                            style={{ left: '0%', width: `${editState.filterIntensity}%` }}
                          />
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={1}
                          value={Math.round(editState.filterIntensity)}
                          aria-label={ie.filterIntensity}
                          onPointerDown={beginSliderDrag}
                          onPointerUp={endSliderDrag}
                          onBlur={endSliderDrag}
                          onChange={(e) =>
                            setEditState((prev) => ({
                              ...prev,
                              filterIntensity: Number(e.target.value),
                            }))
                          }
                          className="img-editor-range"
                        />
                      </div>
                    </div>
                  )}

                  <div className="img-editor-filter-grid">
                    {IMAGE_FILTER_PRESETS.map((preset) => {
                      const active = editState.filterId === preset.id;
                      const thumbUrl = thumbs[preset.id];
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          className={`img-editor-filter-card${active ? ' is-active' : ''}`}
                          onClick={() =>
                            commitState({
                              ...editState,
                              filterId: preset.id,
                              filterIntensity: preset.id === 'none' ? 100 : editState.filterIntensity,
                            })
                          }
                        >
                          <div className="img-editor-filter-thumb">
                            {thumbUrl ? (
                              <img src={thumbUrl} alt="" loading="lazy" />
                            ) : (
                              <div className="img-editor-filter-placeholder" />
                            )}
                          </div>
                          <span>{ie.filters[preset.id]}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {tab === 'crop' && (
                <div className="img-editor-crop-pane">
                  {/* Transform */}
                  <div className="img-editor-group">
                    <div className="img-editor-group-title">{ie.transformTitle}</div>
                    <div className="img-editor-transform-grid">
                      <button
                        type="button"
                        className="img-editor-btn"
                        onClick={() =>
                          commitState({ ...editState, rotate: rotateLeft(editState.rotate) })
                        }
                        title={ie.rotateLeft}
                      >
                        <RotateCcw size={14} />
                        <span>-90°</span>
                      </button>
                      <button
                        type="button"
                        className="img-editor-btn"
                        onClick={() =>
                          commitState({ ...editState, rotate: rotateRight(editState.rotate) })
                        }
                        title={ie.rotateRight}
                      >
                        <RotateCw size={14} />
                        <span>+90°</span>
                      </button>
                      <button
                        type="button"
                        className={`img-editor-btn${editState.flipH ? ' is-active' : ''}`}
                        onClick={() => commitState({ ...editState, flipH: !editState.flipH })}
                        title={ie.flipH}
                      >
                        <FlipHorizontal2 size={14} />
                        <span>{ie.flipH}</span>
                      </button>
                      <button
                        type="button"
                        className={`img-editor-btn${editState.flipV ? ' is-active' : ''}`}
                        onClick={() => commitState({ ...editState, flipV: !editState.flipV })}
                        title={ie.flipV}
                      >
                        <FlipVertical2 size={14} />
                        <span>{ie.flipV}</span>
                      </button>
                    </div>

                    <div className="img-editor-slider-row">
                      <div className="img-editor-slider-head">
                        <button
                          type="button"
                          className="img-editor-slider-label"
                          onDoubleClick={() => commitState({ ...editState, straighten: 0 })}
                        >
                          {ie.straighten}
                        </button>
                        <span
                          className={`img-editor-slider-val${
                            Math.abs(editState.straighten) > 0.1 ? ' is-modified' : ''
                          }`}
                          dir="ltr"
                        >
                          {editState.straighten > 0 ? `+${editState.straighten}°` : `${editState.straighten}°`}
                        </span>
                      </div>
                      <div className="img-editor-range-wrap" dir="ltr">
                        <div className="img-editor-range-track" aria-hidden="true">
                          <div
                            className="img-editor-range-fill"
                            style={{
                              left: `${Math.min(((editState.straighten + 45) / 90) * 100, 50)}%`,
                              width: `${Math.abs(((editState.straighten + 45) / 90) * 100 - 50)}%`,
                            }}
                          />
                        </div>
                        <input
                          type="range"
                          min={-45}
                          max={45}
                          step={1}
                          value={editState.straighten}
                          aria-label={ie.straighten}
                          onPointerDown={beginSliderDrag}
                          onPointerUp={endSliderDrag}
                          onBlur={endSliderDrag}
                          onChange={(e) =>
                            setEditState((prev) => ({ ...prev, straighten: Number(e.target.value) }))
                          }
                          className="img-editor-range"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Aspect ratio */}
                  <div className="img-editor-group">
                    <div className="img-editor-section-top">
                      <span className="img-editor-group-title">{ie.aspectRatioTitle}</span>
                      {!isFullCrop(editState.crop) && (
                        <button
                          type="button"
                          className="img-editor-link-btn"
                          onClick={() => {
                            setAspectId('free');
                            commitState({ ...editState, crop: FULL_CROP });
                          }}
                        >
                          {ie.resetCrop}
                        </button>
                      )}
                    </div>
                    <div className="img-editor-aspect-grid">
                      {CROP_ASPECT_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          className={`img-editor-btn${aspectId === preset.id ? ' is-active' : ''}`}
                          onClick={() => handleSelectAspect(preset.id)}
                        >
                          {ie.aspects[preset.id]}
                        </button>
                      ))}
                    </div>
                    <span className="img-editor-hint">{ie.cropHint}</span>
                  </div>

                  {/* Cut tool (transparent rectangle erase) */}
                  <div className="img-editor-group">
                    <div className="img-editor-group-title">{ie.cutToolTitle}</div>
                    <button
                      type="button"
                      className={`img-editor-btn is-full${cutMode ? ' is-active' : ''}`}
                      onClick={() => setCutMode((v) => !v)}
                      aria-pressed={cutMode}
                    >
                      <Scissors size={14} />
                      <span>{cutMode ? ie.cutToolActive : ie.cutToolToggle}</span>
                    </button>
                    <span className="img-editor-hint">{ie.cutToolHint}</span>
                    {editState.cutouts.length > 0 && (
                      <div className="img-editor-cutout-actions">
                        <span className="img-editor-cutout-count">
                          {ie.cutoutsCount(editState.cutouts.length)}
                        </span>
                        <div className="img-editor-cutout-btns">
                          <button
                            type="button"
                            className="img-editor-link-btn"
                            onClick={() =>
                              commitState({
                                ...editState,
                                cutouts: editState.cutouts.slice(0, -1),
                              })
                            }
                          >
                            {ie.undoCutout}
                          </button>
                          <button
                            type="button"
                            className="img-editor-link-btn is-danger"
                            onClick={() => commitState({ ...editState, cutouts: [] })}
                          >
                            {ie.clearCutouts}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
}

export default ImageEditorModal;

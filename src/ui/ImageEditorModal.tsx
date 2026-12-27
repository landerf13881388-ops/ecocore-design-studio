import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Brush,
  Check,
  ChevronDown,
  Crop,
  Download,
  Eraser,
  Eye,
  FlipHorizontal2,
  FlipVertical2,
  Layers,
  Minus,
  Pipette,
  Plus,
  Redo2,
  RotateCcw,
  RotateCw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  SplitSquareHorizontal,
  Undo2,
  Wand2,
  X,
} from 'lucide-react';
import {
  CROP_ASPECT_PRESETS,
  DEFAULT_ADJUSTMENTS,
  DEFAULT_BG_REMOVAL_STATE,
  DEFAULT_IMAGE_EDIT_STATE,
  FULL_CROP,
  IMAGE_FILTER_PRESETS,
  applyBrushStrokes,
  applyPixelEdits,
  clamp,
  clampNormalizedRect,
  compositeAlphaAndDefringe,
  compositeCutoutEffect,
  computeAutoAdjustments,
  computeAutoBgMatte,
  computeCropRectForAspect,
  computeImageHistogram,
  computeLabBuffer,
  computeOrientedDimensions,
  computeOutputDimensions,
  computeProxyDimensions,
  createBgWorkspaceBuffers,
  isDefaultImageEditState,
  isFullCrop,
  paintBrushSegmentIntoAlpha,
  refineExternalBgMatte,
  resolveOutputFormat,
  rotateLeft,
  rotateRight,
  type BgBrushStroke,
  type BgPreviewBackdrop,
  type BgRemovalEngine,
  type BgCutoutEffect,
  type BgRemovalState,
  type BgWorkspaceBuffers,
  type CropAspectId,
  type ImageAdjustments,
  type ImageEditState,
  type ImageFilterId,
  type ImageOutputFormat,
  type NormalizedPoint,
  type NormalizedRect,
} from '../engine/image/image-editor';
import {
  drawOrientedImage,
  renderEditedImageBlob,
  renderFilterThumbnail,
} from './image-editor-render';
import {
  decodeBlobToImage,
  isSmartBgModelCached,
  runSmartBackgroundRemoval,
} from './smart-bg-removal';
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

type EditorTab = 'adjust' | 'filters' | 'crop' | 'bg' | 'erase';
type CropHandle = 'move' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
type BgTool = 'none' | 'pick' | 'keep' | 'erase';

const ZOOM_PRESETS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
const FORMAT_ORDER: readonly ImageOutputFormat[] = ['png', 'webp', 'jpeg'];

interface SliderDef {
  readonly key: keyof ImageAdjustments;
  readonly min: number;
  readonly max: number;
  readonly trackKind?: 'temp' | 'tint' | 'lum' | 'sat';
}

const LIGHT_SLIDERS: readonly SliderDef[] = [
  { key: 'exposure', min: -100, max: 100, trackKind: 'lum' },
  { key: 'brightness', min: -100, max: 100, trackKind: 'lum' },
  { key: 'contrast', min: -100, max: 100 },
  { key: 'highlights', min: -100, max: 100 },
  { key: 'shadows', min: -100, max: 100 },
];

const COLOR_SLIDERS: readonly SliderDef[] = [
  { key: 'saturation', min: -100, max: 100, trackKind: 'sat' },
  { key: 'vibrance', min: -100, max: 100, trackKind: 'sat' },
  { key: 'temperature', min: -100, max: 100, trackKind: 'temp' },
  { key: 'tint', min: -100, max: 100, trackKind: 'tint' },
];

const DETAIL_SLIDERS: readonly SliderDef[] = [
  { key: 'sharpness', min: 0, max: 100 },
  { key: 'blur', min: 0, max: 100 },
  { key: 'vignette', min: 0, max: 100 },
  { key: 'fade', min: 0, max: 100 },
];

const MAX_HISTORY = 40;
/** Ultra-responsive 768px live proxy = 3.5× faster per frame than 1440px; full-res baked in Worker on Apply. */
const PROXY_MAX_EDGE = 768;

function getBgState(state: ImageEditState): BgRemovalState {
  return state.bgRemoval ?? DEFAULT_BG_REMOVAL_STATE;
}

/** Fast structural equality check (avoids slow JSON.stringify on long brush stroke arrays). */
function statesEqual(a: ImageEditState, b: ImageEditState): boolean {
  if (a === b) return true;
  if (
    a.filterId !== b.filterId ||
    a.filterIntensity !== b.filterIntensity ||
    a.rotate !== b.rotate ||
    a.straighten !== b.straighten ||
    a.flipH !== b.flipH ||
    a.flipV !== b.flipV ||
    a.cutouts.length !== b.cutouts.length ||
    a.crop.x !== b.crop.x ||
    a.crop.y !== b.crop.y ||
    a.crop.width !== b.crop.width ||
    a.crop.height !== b.crop.height
  ) {
    return false;
  }
  const aa = a.adjustments;
  const ba = b.adjustments;
  if (
    aa.exposure !== ba.exposure ||
    aa.brightness !== ba.brightness ||
    aa.contrast !== ba.contrast ||
    aa.highlights !== ba.highlights ||
    aa.shadows !== ba.shadows ||
    aa.saturation !== ba.saturation ||
    aa.vibrance !== ba.vibrance ||
    aa.temperature !== ba.temperature ||
    aa.tint !== ba.tint ||
    aa.sharpness !== ba.sharpness ||
    aa.blur !== ba.blur ||
    aa.vignette !== ba.vignette ||
    aa.fade !== ba.fade
  ) {
    return false;
  }
  const ab = getBgState(a);
  const bb = getBgState(b);
  if (
    ab.enabled !== bb.enabled ||
    (ab.engine ?? 'color') !== (bb.engine ?? 'color') ||
    ab.mode !== bb.mode ||
    ab.tolerance !== bb.tolerance ||
    ab.softness !== bb.softness ||
    ab.edgeShift !== bb.edgeShift ||
    ab.feather !== bb.feather ||
    ab.defringe !== bb.defringe ||
    ab.removeInnerHoles !== bb.removeInnerHoles ||
    ab.extraSeeds.length !== bb.extraSeeds.length ||
    ab.strokes.length !== bb.strokes.length
  ) {
    return false;
  }
  if (ab.strokes !== bb.strokes) {
    for (let i = 0; i < ab.strokes.length; i += 1) {
      if (ab.strokes[i] !== bb.strokes[i]) return false;
    }
  }
  if (ab.extraSeeds !== bb.extraSeeds) {
    for (let i = 0; i < ab.extraSeeds.length; i += 1) {
      if (ab.extraSeeds[i] !== bb.extraSeeds[i]) return false;
    }
  }
  if (a.cutouts !== b.cutouts) {
    for (let i = 0; i < a.cutouts.length; i += 1) {
      if (a.cutouts[i] !== b.cutouts[i]) return false;
    }
  }
  return true;
}

function safeDownloadName(name: string, ext: string): string {
  const base =
    name
      .trim()
      .replace(/[\\/:*?"<>|]+/g, '-')
      .replace(/\.[a-z0-9]{2,5}$/i, '') || 'image';
  return `${base}-edited.${ext}`;
}

function trySetPointerCapture(el: HTMLElement, pointerId: number): void {
  try {
    el.setPointerCapture?.(pointerId);
  } catch {
    // Ignore synthetic/detached pointer capture errors on WebView2 or touch devices.
  }
}

function tryReleasePointerCapture(el: HTMLElement | null, pointerId: number): void {
  if (el === null) return;
  try {
    if (el.hasPointerCapture?.(pointerId)) {
      el.releasePointerCapture?.(pointerId);
    }
  } catch {
    // Ignore release errors if pointer is already released or element detached.
  }
}

function drawHistogramCanvas(
  canvas: HTMLCanvasElement,
  data: Uint8ClampedArray,
  w: number,
  h: number,
) {
  const ctx = canvas.getContext('2d');
  if (ctx === null) return;
  const cw = canvas.width;
  const ch = canvas.height;
  ctx.clearRect(0, 0, cw, ch);

  const hist = computeImageHistogram(data, w, h, 64);
  const maxV = Math.max(1, hist.maxVal);

  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 1;
  for (let z = 1; z < 4; z += 1) {
    const gx = Math.round((cw / 4) * z) + 0.5;
    ctx.beginPath();
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, ch);
    ctx.stroke();
  }

  const drawChannel = (bins: Uint32Array, fill: string, stroke: string) => {
    ctx.beginPath();
    ctx.moveTo(0, ch);
    for (let i = 0; i < bins.length; i += 1) {
      const x = (i / (bins.length - 1)) * cw;
      const norm = Math.min(1, bins[i]! / maxV);
      const y = ch - Math.pow(norm, 0.72) * (ch - 6);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(cw, ch);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    ctx.stroke();
  };

  drawChannel(hist.b, 'rgba(72, 148, 255, 0.18)', 'rgba(96, 165, 250, 0.55)');
  drawChannel(hist.g, 'rgba(52, 211, 153, 0.16)', 'rgba(74, 222, 128, 0.5)');
  drawChannel(hist.r, 'rgba(248, 113, 113, 0.18)', 'rgba(251, 113, 133, 0.55)');
  drawChannel(hist.l, 'rgba(255, 255, 255, 0.12)', 'rgba(244, 244, 245, 0.72)');
}

function bgAutoKey(bg: BgRemovalState, geoKey: string, smartMaskVersion = 0): string {
  const seedsKey =
    bg.extraSeeds.length === 0
      ? ''
      : bg.extraSeeds.map((s) => `${s.x.toFixed(3)},${s.y.toFixed(3)}`).join(';');
  const engine = bg.engine ?? 'color';
  return [
    geoKey,
    bg.enabled ? 1 : 0,
    engine,
    engine === 'smart' ? smartMaskVersion : 0,
    bg.mode,
    bg.tolerance,
    bg.softness,
    bg.edgeShift,
    bg.feather,
    bg.removeInnerHoles ? 1 : 0,
    seedsKey,
  ].join('#');
}

function colorOnlyKey(state: ImageEditState, geoKey: string, isCroppingView: boolean): string {
  const a = state.adjustments;
  const cutKey =
    isCroppingView || state.cutouts.length === 0
      ? ''
      : state.cutouts
          .map(
            (c) =>
              `${c.x.toFixed(3)},${c.y.toFixed(3)},${c.width.toFixed(3)},${c.height.toFixed(3)}`,
          )
          .join(';');
  return [
    geoKey,
    state.filterId,
    state.filterIntensity,
    a.exposure,
    a.brightness,
    a.contrast,
    a.highlights,
    a.shadows,
    a.saturation,
    a.vibrance,
    a.temperature,
    a.tint,
    a.sharpness,
    a.blur,
    a.vignette,
    a.fade,
    cutKey,
  ].join('#');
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

  // Interactive split-curtain compare
  const [compareOpen, setCompareOpen] = useState(false);
  const [comparePos, setComparePos] = useState(0.5);
  const [holdingOriginal, setHoldingOriginal] = useState(false);

  // Backdrop & brush tool controls (brush works anytime in Erase tab OR Pick BG in BG tab!)
  const [bgBackdrop, setBgBackdrop] = useState<BgPreviewBackdrop>('checker');
  const [bgTool, setBgTool] = useState<BgTool>('none');
  const [bgBrushRadius, setBgBrushRadius] = useState(0.035);
  const [bgEngineChoice, setBgEngineChoice] = useState<BgRemovalEngine>('smart');
  const [smartMaskBlob, setSmartMaskBlob] = useState<Blob | null>(null);
  const [smartMaskVersion, setSmartMaskVersion] = useState(0);
  const [smartStatus, setSmartStatus] = useState<'idle' | 'loading' | 'processing' | 'error'>('idle');
  const [smartPercent, setSmartPercent] = useState(0);
  const [smartError, setSmartError] = useState<string | null>(null);
  const [smartConsentOpen, setSmartConsentOpen] = useState(false);

  const [zoomScale, setZoomScale] = useState<number | 'fit'>('fit');
  const [outputFormat, setOutputFormat] = useState<ImageOutputFormat>(() =>
    sourceMime === 'image/webp' ? 'webp' : 'png',
  );
  const [formatMenuOpen, setFormatMenuOpen] = useState(false);
  const [formatFocusIdx, setFormatFocusIdx] = useState(0);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rendering, setRendering] = useState(false);
  const [origSize, setOrigSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [thumbs, setThumbs] = useState<Partial<Record<ImageFilterId, string>>>({});
  const [canvasDisplaySize, setCanvasDisplaySize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [cutDraft, setCutDraft] = useState<NormalizedRect | null>(null);

  // Multi-tier cached pixel & canvas refs (zero GC churn, 120fps dirty-rect brush painting!)
  const proxyCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const orientedCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const originalCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const histogramCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const brushCursorRef = useRef<HTMLDivElement | null>(null);

  const baseGeoKeyRef = useRef<string>('');
  const basePixelsRef = useRef<Uint8ClampedArray | null>(null);
  const bgWorkspaceRef = useRef<BgWorkspaceBuffers | null>(null);
  const autoBgKeyRef = useRef<string>('');
  const autoAlphaCopyRef = useRef<Uint8Array | null>(null);
  const workingAlphaRef = useRef<Uint8Array | null>(null);
  const colorKeyRef = useRef<string>('');
  const colorPixelsRef = useRef<Uint8ClampedArray | null>(null);
  const workImageDataRef = useRef<ImageData | null>(null);
  const origImageDataRef = useRef<ImageData | null>(null);
  const scratchRef = useRef<Uint8ClampedArray | null>(null);

  const stageAreaRef = useRef<HTMLDivElement | null>(null);
  const formatDropdownRef = useRef<HTMLDivElement | null>(null);
  const formatMenuOpenRef = useRef(formatMenuOpen);
  formatMenuOpenRef.current = formatMenuOpen;
  const smartMaskImgRef = useRef<HTMLImageElement | null>(null);
  const smartMaskOrientedRef = useRef<HTMLCanvasElement | null>(null);
  const smartMaskCropRef = useRef<HTMLCanvasElement | null>(null);
  const smartRunIdRef = useRef(0);
  const smartAbortRef = useRef<AbortController | null>(null);
  const renderAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef<boolean>(true);
  const rafRef = useRef<number | null>(null);
  const thumbTimerRef = useRef<number | null>(null);
  const stateBeforeDragRef = useRef<ImageEditState | null>(null);
  const editStateRef = useRef<ImageEditState>(editState);
  editStateRef.current = editState;
  const historyRef = useRef<readonly ImageEditState[]>(history);
  historyRef.current = history;
  const historyIndexRef = useRef<number>(historyIndex);
  historyIndexRef.current = historyIndex;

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
  const splitDragRef = useRef<boolean>(false);
  const brushStrokeRef = useRef<{
    kind: 'keep' | 'erase';
    radius: number;
    points: NormalizedPoint[];
  } | null>(null);
  const skipNextRenderRef = useRef<boolean>(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      renderAbortRef.current?.abort();
      renderAbortRef.current = null;
      smartAbortRef.current?.abort();
      smartAbortRef.current = null;
    };
  }, []);

  const isCroppingView = tab === 'crop' && !cutMode;
  const bg = getBgState(editState);
  const hasTransparency = bg.enabled || bg.strokes.length > 0 || editState.cutouts.length > 0;
  const showSplitOverlay = compareOpen && !holdingOriginal && !isCroppingView;
  const activeOverlayTool: BgTool =
    tab === 'erase' ? (bgTool === 'keep' || bgTool === 'erase' || bgTool === 'none' ? bgTool : 'erase') : tab === 'bg' ? (bgTool === 'pick' ? 'pick' : 'none') : 'none';

  const resetAllBuffers = useCallback(() => {
    baseGeoKeyRef.current = '';
    basePixelsRef.current = null;
    bgWorkspaceRef.current = null;
    autoBgKeyRef.current = '';
    autoAlphaCopyRef.current = null;
    workingAlphaRef.current = null;
    colorKeyRef.current = '';
    colorPixelsRef.current = null;
    workImageDataRef.current = null;
    origImageDataRef.current = null;
    scratchRef.current = null;
  }, []);

  const commitState = useCallback((next: ImageEditState) => {
    const prevHist = historyRef.current;
    const prevIdx = historyIndexRef.current;
    const sliced = prevHist.slice(0, prevIdx + 1);
    if (sliced.length > 0 && statesEqual(sliced[sliced.length - 1]!, next)) {
      editStateRef.current = next;
      setEditState(next);
      return;
    }
    const pushed = [...sliced, next];
    if (pushed.length > MAX_HISTORY) pushed.shift();
    const nextIdx = pushed.length - 1;
    historyRef.current = pushed;
    historyIndexRef.current = nextIdx;
    editStateRef.current = next;
    setHistory(pushed);
    setHistoryIndex(nextIdx);
    setEditState(next);
  }, []);

  const pushSnapshotIfChanged = useCallback((snapshot: ImageEditState) => {
    const prevHist = historyRef.current;
    const prevIdx = historyIndexRef.current;
    const sliced = prevHist.slice(0, prevIdx + 1);
    if (sliced.length > 0 && statesEqual(sliced[sliced.length - 1]!, snapshot)) return;
    const pushed = [...sliced, snapshot];
    if (pushed.length > MAX_HISTORY) pushed.shift();
    const nextIdx = pushed.length - 1;
    historyRef.current = pushed;
    historyIndexRef.current = nextIdx;
    setHistory(pushed);
    setHistoryIndex(nextIdx);
  }, []);

  const canUndo = historyIndex > 0;
  const canRedo = historyIndex < history.length - 1;

  const handleUndo = useCallback(() => {
    const prevIdx = historyIndexRef.current;
    if (prevIdx <= 0) return;
    const nextIdx = prevIdx - 1;
    const nextState = historyRef.current[nextIdx];
    if (nextState === undefined) return;
    historyIndexRef.current = nextIdx;
    editStateRef.current = nextState;
    setHistoryIndex(nextIdx);
    setEditState(nextState);
  }, []);

  const handleRedo = useCallback(() => {
    const prevIdx = historyIndexRef.current;
    const prevHist = historyRef.current;
    if (prevIdx >= prevHist.length - 1) return;
    const nextIdx = prevIdx + 1;
    const nextState = prevHist[nextIdx];
    if (nextState === undefined) return;
    historyIndexRef.current = nextIdx;
    editStateRef.current = nextState;
    setHistoryIndex(nextIdx);
    setEditState(nextState);
  }, []);

  // Switch default tool smoothly when jumping between rail tabs
  const selectTab = useCallback((nextTab: EditorTab) => {
    setTab(nextTab);
    if (nextTab === 'erase') {
      setBgTool((prev) => (prev === 'keep' || prev === 'erase' ? prev : 'erase'));
    } else if (nextTab === 'bg') {
      setBgTool((prev) => (prev === 'pick' ? 'pick' : 'none'));
    } else {
      setBgTool('none');
    }
    if (brushCursorRef.current !== null) {
      brushCursorRef.current.style.opacity = '0';
    }
  }, []);

  // Decode source blob once into a fast 768px proxy; defer filter thumbnails until after first paint
  useEffect(() => {
    if (!open) return;
    setTab('adjust');
    historyRef.current = [DEFAULT_IMAGE_EDIT_STATE];
    historyIndexRef.current = 0;
    editStateRef.current = DEFAULT_IMAGE_EDIT_STATE;
    setEditState(DEFAULT_IMAGE_EDIT_STATE);
    setHistory([DEFAULT_IMAGE_EDIT_STATE]);
    setHistoryIndex(0);
    setAspectId('free');
    setCutMode(false);
    setCompareOpen(false);
    setComparePos(0.5);
    setHoldingOriginal(false);
    setBgBackdrop('checker');
    setBgTool('none');
    setBgEngineChoice('smart');
    smartAbortRef.current?.abort();
    smartAbortRef.current = null;
    smartRunIdRef.current += 1;
    smartMaskImgRef.current = null;
    setSmartMaskBlob(null);
    setSmartMaskVersion(0);
    setSmartStatus('idle');
    setSmartPercent(0);
    setSmartError(null);
    setSmartConsentOpen(false);
    setZoomScale('fit');
    setFormatMenuOpen(false);
    setOutputFormat(sourceMime === 'image/webp' ? 'webp' : 'png');
    setRendering(false);
    setLoadError(null);
    setLoading(true);
    setThumbs({});
    cropDragRef.current = null;
    cutDragRef.current = null;
    splitDragRef.current = false;
    brushStrokeRef.current = null;
    skipNextRenderRef.current = false;
    renderAbortRef.current?.abort();
    renderAbortRef.current = null;
    resetAllBuffers();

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

      setLoading(false);
      revoke();

      // Defer tiny 64px filter thumbnails until after first frame paints
      let idx = 0;
      const nextBatch = () => {
        if (cancelled) return;
        const end = Math.min(IMAGE_FILTER_PRESETS.length, idx + 4);
        const batch: Partial<Record<ImageFilterId, string>> = {};
        for (; idx < end; idx += 1) {
          const preset = IMAGE_FILTER_PRESETS[idx]!;
          batch[preset.id] = renderFilterThumbnail(proxy, preset.id, 64);
        }
        setThumbs((prev) => ({ ...prev, ...batch }));
        if (idx < IMAGE_FILTER_PRESETS.length) {
          thumbTimerRef.current = window.setTimeout(nextBatch, 24);
        }
      };
      thumbTimerRef.current = window.setTimeout(nextBatch, 48);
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
      if (thumbTimerRef.current !== null) {
        window.clearTimeout(thumbTimerRef.current);
        thumbTimerRef.current = null;
      }
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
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
      if (originalCanvasRef.current !== null) {
        originalCanvasRef.current.width = 0;
        originalCanvasRef.current.height = 0;
      }
      if (smartMaskOrientedRef.current !== null) {
        smartMaskOrientedRef.current.width = 0;
        smartMaskOrientedRef.current.height = 0;
      }
      if (smartMaskCropRef.current !== null) {
        smartMaskCropRef.current.width = 0;
        smartMaskCropRef.current.height = 0;
      }
      smartAbortRef.current?.abort();
      smartAbortRef.current = null;
      renderAbortRef.current?.abort();
      renderAbortRef.current = null;
      cropDragRef.current = null;
      cutDragRef.current = null;
      splitDragRef.current = false;
      brushStrokeRef.current = null;
      skipNextRenderRef.current = false;
      smartRunIdRef.current += 1;
      smartMaskImgRef.current = null;
      resetAllBuffers();
    };
  }, [open, sourceBlob, sourceMime, ie.loadError, resetAllBuffers]);

  // Automatically switch JPEG -> PNG when transparency exists
  useEffect(() => {
    if (hasTransparency && outputFormat === 'jpeg') {
      setOutputFormat('png');
    }
  }, [hasTransparency, outputFormat]);

  // Multi-tier cached 60fps proxy renderer
  useEffect(() => {
    if (!open || loading || loadError !== null) return;
    if (skipNextRenderRef.current) {
      skipNextRenderRef.current = false;
      return;
    }
    const proxy = proxyCanvasRef.current;
    const oriented = orientedCanvasRef.current;
    const preview = previewCanvasRef.current;
    if (proxy === null || oriented === null || preview === null) return;
    if (proxy.width < 1 || proxy.height < 1) return;

    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;

      const crop = isCroppingView ? FULL_CROP : clampNormalizedRect(editState.crop, 0.005);
      const geoKey = [
        proxy.width,
        proxy.height,
        editState.rotate,
        editState.straighten.toFixed(2),
        editState.flipH ? 1 : 0,
        editState.flipV ? 1 : 0,
        isCroppingView ? 1 : 0,
        crop.x.toFixed(4),
        crop.y.toFixed(4),
        crop.width.toFixed(4),
        crop.height.toFixed(4),
      ].join('|');

      const pctx = preview.getContext('2d', { willReadFrequently: true });
      if (pctx === null) return;

      let sw = preview.width;
      let sh = preview.height;

      // Tier 1: Geometry + Lab buffer (runs ONLY on rotate/flip/straighten/crop changes!)
      if (baseGeoKeyRef.current !== geoKey || basePixelsRef.current === null) {
        const oDim = drawOrientedImage(proxy, proxy.width, proxy.height, editState, oriented);
        const sx = Math.round(crop.x * oDim.width);
        const sy = Math.round(crop.y * oDim.height);
        sw = Math.max(1, Math.round(crop.width * oDim.width));
        sh = Math.max(1, Math.round(crop.height * oDim.height));

        if (preview.width !== sw) preview.width = sw;
        if (preview.height !== sh) preview.height = sh;
        pctx.clearRect(0, 0, sw, sh);
        pctx.drawImage(oriented, sx, sy, sw, sh, 0, 0, sw, sh);

        const baseImgData = pctx.getImageData(0, 0, sw, sh);
        const baseCopy = new Uint8ClampedArray(baseImgData.data);
        basePixelsRef.current = baseCopy;
        workImageDataRef.current = baseImgData;
        origImageDataRef.current = new ImageData(new Uint8ClampedArray(baseCopy), sw, sh);
        scratchRef.current = new Uint8ClampedArray(baseCopy.length);
        colorPixelsRef.current = new Uint8ClampedArray(baseCopy.length);

        const ws = createBgWorkspaceBuffers(sw, sh);
        bgWorkspaceRef.current = ws;
        autoAlphaCopyRef.current = new Uint8Array(sw * sh);
        workingAlphaRef.current = new Uint8Array(sw * sh);
        autoBgKeyRef.current = '';
        colorKeyRef.current = '';
        baseGeoKeyRef.current = geoKey;
      }

      const base = basePixelsRef.current;
      const workData = workImageDataRef.current;
      const ws = bgWorkspaceRef.current;
      const autoAlphaCopy = autoAlphaCopyRef.current;
      const workingAlpha = workingAlphaRef.current;
      const colorPixels = colorPixelsRef.current;
      if (
        base === null ||
        workData === null ||
        ws === null ||
        autoAlphaCopy === null ||
        workingAlpha === null ||
        colorPixels === null
      ) {
        return;
      }

      if (holdingOriginal) {
        workData.data.set(base);
        pctx.putImageData(workData, 0, 0);
        if (histogramCanvasRef.current !== null) {
          drawHistogramCanvas(histogramCanvasRef.current, workData.data, sw, sh);
        }
        return;
      }

      // Tier 2: Precomputed Color/Filter/Detail/Cutout buffer (ignores alpha & BG removal!)
      const cKey = colorOnlyKey(editState, geoKey, isCroppingView);
      if (colorKeyRef.current !== cKey) {
        colorPixels.set(base);
        const scratch = scratchRef.current;
        applyPixelEdits(
          colorPixels,
          sw,
          sh,
          editState,
          scratch !== null
            ? { applyCutouts: !isCroppingView, applyBgRemoval: false, scratch }
            : { applyCutouts: !isCroppingView, applyBgRemoval: false },
        );
        colorKeyRef.current = cKey;
      }

      // Tier 3: Automatic BG Matte (Smart Subject neural mask OR zero-model Lab keying)
      const curBg = getBgState(editState);
      if (!isCroppingView && (curBg.enabled || curBg.strokes.length > 0)) {
        const nextAutoKey = bgAutoKey(curBg, geoKey, smartMaskVersion);
        if (autoBgKeyRef.current !== nextAutoKey) {
          if (curBg.enabled) {
            const curEngine = curBg.engine ?? 'color';
            if (curEngine === 'smart') {
              ws.seeds = [];
              const maskImg = smartMaskImgRef.current;
              if (maskImg !== null) {
                const maskOriented =
                  smartMaskOrientedRef.current ?? document.createElement('canvas');
                smartMaskOrientedRef.current = maskOriented;
                const maskCrop = smartMaskCropRef.current ?? document.createElement('canvas');
                smartMaskCropRef.current = maskCrop;
                const moDim = drawOrientedImage(
                  maskImg,
                  maskImg.naturalWidth || maskImg.width,
                  maskImg.naturalHeight || maskImg.height,
                  editState,
                  maskOriented,
                );
                const msx = Math.round(crop.x * moDim.width);
                const msy = Math.round(crop.y * moDim.height);
                const msw = Math.max(1, Math.round(crop.width * moDim.width));
                const msh = Math.max(1, Math.round(crop.height * moDim.height));
                if (maskCrop.width !== sw) maskCrop.width = sw;
                if (maskCrop.height !== sh) maskCrop.height = sh;
                const mctx = maskCrop.getContext('2d', { willReadFrequently: true });
                if (mctx !== null) {
                  mctx.clearRect(0, 0, sw, sh);
                  mctx.drawImage(maskOriented, msx, msy, msw, msh, 0, 0, sw, sh);
                  const maskData = mctx.getImageData(0, 0, sw, sh).data;
                  const extAlpha = new Uint8Array(sw * sh);
                  for (let pi = 0; pi < sw * sh; pi += 1) {
                    extAlpha[pi] = maskData[pi * 4 + 3]!;
                  }
                  refineExternalBgMatte(extAlpha, sw, sh, curBg, ws);
                  autoAlphaCopy.set(ws.alpha);
                } else {
                  autoAlphaCopy.fill(255);
                }
              } else {
                // Keep original pixels untouched until smart neural matte finishes
                autoAlphaCopy.fill(255);
              }
            } else {
              // Compute Lab buffer lazily the first time Color Key runs for this geometry
              const needLab = !autoBgKeyRef.current.startsWith(geoKey + '#1#color#');
              if (needLab) {
                computeLabBuffer(base, sw, sh, ws.labBuf);
              }
              computeAutoBgMatte(base, sw, sh, curBg, ws, true);
              autoAlphaCopy.set(ws.alpha);
            }
          } else {
            ws.seeds = [];
            autoAlphaCopy.fill(255);
          }
          autoBgKeyRef.current = nextAutoKey;
        }

        // Apply manual Keep/Erase strokes onto a clean copy of the auto matte
        workingAlpha.set(autoAlphaCopy);
        if (curBg.strokes.length > 0) {
          applyBrushStrokes(workingAlpha, sw, sh, curBg.strokes);
        }

        // Composite active cutout effect (cutout, keep-background, mask, blur-bg, bw-bg, sticker)
        compositeCutoutEffect(
          workData.data,
          colorPixels,
          sw,
          sh,
          workingAlpha,
          ws.seeds,
          ws.nearestSeed,
          curBg,
        );
      } else {
        // Zero BG removal overhead — direct fast memcpy of precomputed color buffer!
        workingAlpha.fill(255);
        workData.data.set(colorPixels);
      }

      pctx.putImageData(workData, 0, 0);

      // Update original snapshot canvas for Split Compare (reuses origImageDataRef — zero alloc!)
      if (showSplitOverlay && originalCanvasRef.current !== null && origImageDataRef.current !== null) {
        const origCanvas = originalCanvasRef.current;
        if (origCanvas.width !== sw) origCanvas.width = sw;
        if (origCanvas.height !== sh) origCanvas.height = sh;
        const octx = origCanvas.getContext('2d');
        if (octx !== null) {
          octx.putImageData(origImageDataRef.current, 0, 0);
        }
      }

      // Live histogram (visible only on Adjust tab)
      if (histogramCanvasRef.current !== null) {
        drawHistogramCanvas(histogramCanvasRef.current, workData.data, sw, sh);
      }

      setCanvasDisplaySize((prev) =>
        prev.width === sw && prev.height === sh ? prev : { width: sw, height: sh },
      );
    });
  }, [
    open,
    loading,
    loadError,
    editState,
    isCroppingView,
    holdingOriginal,
    showSplitOverlay,
    tab,
    smartMaskVersion,
  ]);

  const orientedOrig = useMemo(
    () => computeOrientedDimensions(origSize.width, origSize.height, editState.rotate),
    [origSize.width, origSize.height, editState.rotate],
  );

  const outputDims = useMemo(
    () => computeOutputDimensions(origSize.width, origSize.height, editState.rotate, editState.crop),
    [origSize.width, origSize.height, editState.rotate, editState.crop],
  );

  const resolveCurrentNumericZoom = useCallback((): number => {
    if (zoomScale !== 'fit') return zoomScale;
    const preview = previewCanvasRef.current;
    if (preview !== null && outputDims.width > 0) {
      const rect = preview.getBoundingClientRect();
      if (rect.width > 1) {
        return clamp(rect.width / outputDims.width, MIN_ZOOM, MAX_ZOOM);
      }
    }
    return 1;
  }, [zoomScale, outputDims.width]);

  const handleZoomStep = useCallback(
    (direction: 1 | -1) => {
      const current = resolveCurrentNumericZoom();
      if (direction === 1) {
        const next = ZOOM_PRESETS.find((p) => p > current + 0.02) ?? MAX_ZOOM;
        setZoomScale(next);
      } else {
        let prevPreset: number = MIN_ZOOM;
        for (let i = ZOOM_PRESETS.length - 1; i >= 0; i -= 1) {
          if (ZOOM_PRESETS[i]! < current - 0.02) {
            prevPreset = ZOOM_PRESETS[i]!;
            break;
          }
        }
        setZoomScale(prevPreset);
      }
    },
    [resolveCurrentNumericZoom],
  );

  const handleZoomToggle = useCallback(() => {
    setZoomScale((prev) => (prev === 'fit' ? 1 : 'fit'));
  }, []);

  // Close custom format dropdown on outside pointer click
  useEffect(() => {
    if (!formatMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const root = formatDropdownRef.current;
      if (root !== null && !root.contains(event.target as Node)) {
        setFormatMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [formatMenuOpen]);

  // Ctrl/Cmd + mouse wheel smooth zoom on stage
  useEffect(() => {
    if (!open || loading || loadError !== null) return;
    const stageEl = stageAreaRef.current;
    if (stageEl === null) return;
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      event.stopPropagation();
      const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
      setZoomScale((prev) => {
        const base =
          prev === 'fit'
            ? (() => {
                const preview = previewCanvasRef.current;
                if (preview !== null && outputDims.width > 0) {
                  const rect = preview.getBoundingClientRect();
                  if (rect.width > 1) return clamp(rect.width / outputDims.width, MIN_ZOOM, MAX_ZOOM);
                }
                return 1;
              })()
            : prev;
        const next = Math.round(clamp(base * factor, MIN_ZOOM, MAX_ZOOM) * 20) / 20;
        return next;
      });
    };
    stageEl.addEventListener('wheel', onWheel, { passive: false });
    return () => stageEl.removeEventListener('wheel', onWheel);
  }, [open, loading, loadError, outputDims.width]);

  // Keyboard shortcuts (uses physical event.code so Persian/Arabic/non-Latin layouts work identically)
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (formatMenuOpenRef.current) {
          setFormatMenuOpen(false);
          return;
        }
        if (smartAbortRef.current !== null) {
          smartAbortRef.current.abort();
          smartAbortRef.current = null;
          smartRunIdRef.current += 1;
          setSmartStatus('idle');
          setSmartPercent(0);
          return;
        }
        if (!rendering) onClose();
        return;
      }
      const mod = event.ctrlKey || event.metaKey;
      const isZ = event.code === 'KeyZ' || event.key.toLowerCase() === 'z';
      const isY = event.code === 'KeyY' || event.key.toLowerCase() === 'y';
      if (mod && isZ) {
        event.preventDefault();
        event.stopPropagation();
        skipNextRenderRef.current = false;
        if (event.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (mod && isY) {
        event.preventDefault();
        event.stopPropagation();
        skipNextRenderRef.current = false;
        handleRedo();
        return;
      }
      if (mod && !event.altKey) {
        const isZoomIn =
          event.code === 'Equal' ||
          event.code === 'NumpadAdd' ||
          event.key === '+' ||
          event.key === '=';
        const isZoomOut =
          event.code === 'Minus' ||
          event.code === 'NumpadSubtract' ||
          event.key === '-' ||
          event.key === '_';
        const isZoomFit = event.code === 'Digit0' || event.code === 'Numpad0';
        const isZoom100 = event.code === 'Digit1' || event.code === 'Numpad1';
        if (isZoomIn) {
          event.preventDefault();
          event.stopPropagation();
          handleZoomStep(1);
          return;
        }
        if (isZoomOut) {
          event.preventDefault();
          event.stopPropagation();
          handleZoomStep(-1);
          return;
        }
        if (isZoomFit) {
          event.preventDefault();
          event.stopPropagation();
          setZoomScale('fit');
          return;
        }
        if (isZoom100) {
          event.preventDefault();
          event.stopPropagation();
          setZoomScale(1);
          return;
        }
      }
      if (event.key === '\\') {
        setHoldingOriginal(true);
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === '\\') {
        setHoldingOriginal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [open, rendering, onClose, handleUndo, handleRedo, handleZoomStep]);

  const isDirty = !isDefaultImageEditState(editState);

  const updateAdjustment = useCallback((key: keyof ImageAdjustments, value: number) => {
    setEditState((prev) => ({
      ...prev,
      adjustments: { ...prev.adjustments, [key]: value },
    }));
  }, []);

  const updateBg = useCallback(
    (patch: Partial<BgRemovalState>, commit = false) => {
      const prev = editStateRef.current;
      const next: ImageEditState = {
        ...prev,
        bgRemoval: { ...getBgState(prev), ...patch },
      };
      if (commit) {
        commitState(next);
      } else {
        editStateRef.current = next;
        setEditState(next);
      }
    },
    [commitState],
  );

  const cancelSmartRun = useCallback(() => {
    smartAbortRef.current?.abort();
    smartAbortRef.current = null;
    smartRunIdRef.current += 1;
    setSmartStatus('idle');
    setSmartPercent(0);
    setSmartError(null);
  }, []);

  const ensureSmartMaskAndEnable = useCallback(
    async (skipConsent = false) => {
      if (sourceBlob === null) return;
      setBgEngineChoice('smart');
      setSmartError(null);
      if (smartMaskImgRef.current !== null && smartMaskBlob !== null) {
        setSmartConsentOpen(false);
        updateBg({ enabled: true, engine: 'smart' }, true);
        return;
      }
      if (!skipConsent && !isSmartBgModelCached()) {
        setSmartConsentOpen(true);
        return;
      }
      setSmartConsentOpen(false);
      smartAbortRef.current?.abort();
      const controller = new AbortController();
      smartAbortRef.current = controller;
      const runId = smartRunIdRef.current + 1;
      smartRunIdRef.current = runId;
      setSmartStatus('loading');
      setSmartPercent(5);
      try {
        const maskBlob = await runSmartBackgroundRemoval(
          sourceBlob,
          (p) => {
            if (smartRunIdRef.current !== runId) return;
            setSmartStatus(p.phase);
            setSmartPercent(p.percent);
          },
          controller.signal,
        );
        if (smartRunIdRef.current !== runId || controller.signal.aborted) return;
        const maskImg = await decodeBlobToImage(maskBlob);
        if (smartRunIdRef.current !== runId || controller.signal.aborted) return;
        smartMaskImgRef.current = maskImg;
        setSmartMaskBlob(maskBlob);
        setSmartMaskVersion((v) => v + 1);
        setSmartStatus('idle');
        setSmartPercent(100);
        updateBg({ enabled: true, engine: 'smart' }, true);
      } catch (err) {
        if (!mountedRef.current || smartRunIdRef.current !== runId) return;
        if (err instanceof Error && err.name === 'AbortError') {
          setSmartStatus('idle');
          setSmartPercent(0);
          return;
        }
        setSmartStatus('error');
        setSmartError(ie.bgSmartError);
      } finally {
        if (smartAbortRef.current === controller) {
          smartAbortRef.current = null;
        }
      }
    },
    [sourceBlob, smartMaskBlob, updateBg, ie.bgSmartError],
  );

  const handleSelectBgEngine = useCallback(
    (nextEngine: BgRemovalEngine) => {
      setBgEngineChoice(nextEngine);
      setSmartError(null);
      if (nextEngine === 'color') {
        cancelSmartRun();
        setSmartConsentOpen(false);
      } else {
        setBgTool((prev) => (prev === 'pick' ? 'none' : prev));
      }
      const cur = getBgState(editStateRef.current);
      if (cur.enabled) {
        if (nextEngine === 'smart' && smartMaskImgRef.current === null) {
          if (isSmartBgModelCached()) {
            void ensureSmartMaskAndEnable(true);
          } else {
            // Ask cleanly before downloading & running the neural model — never freeze on tab switch
            setSmartConsentOpen(true);
          }
        } else {
          updateBg({ engine: nextEngine }, true);
        }
      }
    },
    [cancelSmartRun, ensureSmartMaskAndEnable, updateBg],
  );

  const handleToggleBgRemove = useCallback(() => {
    const cur = getBgState(editStateRef.current);
    if (cur.enabled) {
      cancelSmartRun();
      setSmartConsentOpen(false);
      updateBg({ enabled: false }, true);
      return;
    }
    if (bgEngineChoice === 'smart') {
      void ensureSmartMaskAndEnable(false);
    } else {
      setSmartConsentOpen(false);
      updateBg({ enabled: true, engine: 'color' }, true);
    }
  }, [bgEngineChoice, cancelSmartRun, ensureSmartMaskAndEnable, updateBg]);

  const beginSliderDrag = useCallback(() => {
    stateBeforeDragRef.current = editStateRef.current;
  }, []);

  const endSliderDrag = useCallback(() => {
    const cur = editStateRef.current;
    if (stateBeforeDragRef.current !== null && !statesEqual(stateBeforeDragRef.current, cur)) {
      pushSnapshotIfChanged(cur);
    }
    stateBeforeDragRef.current = null;
  }, [pushSnapshotIfChanged]);

  const resetAdjustment = useCallback(
    (key: keyof ImageAdjustments) => {
      commitState({
        ...editState,
        adjustments: { ...editState.adjustments, [key]: 0 },
      });
    },
    [editState, commitState],
  );

  const handleAutoEnhance = useCallback(() => {
    const base = basePixelsRef.current;
    const sw = canvasDisplaySize.width;
    const sh = canvasDisplaySize.height;
    if (base === null || sw < 1 || sh < 1) return;

    const prev = editStateRef.current;
    const curBg = getBgState(prev);
    let alphaMask: Uint8Array | null = null;

    if (
      (curBg.enabled || curBg.strokes.length > 0) &&
      workingAlphaRef.current !== null &&
      workingAlphaRef.current.length === sw * sh
    ) {
      alphaMask = workingAlphaRef.current;
    }

    if (prev.cutouts.length > 0) {
      const masked = new Uint8Array(sw * sh);
      if (alphaMask !== null) {
        masked.set(alphaMask);
      } else {
        for (let i = 0; i < sw * sh; i += 1) {
          masked[i] = base[i * 4 + 3]!;
        }
      }
      for (const cut of prev.cutouts) {
        const safe = clampNormalizedRect(cut, 0.002);
        const x0 = Math.max(0, Math.floor(safe.x * sw));
        const y0 = Math.max(0, Math.floor(safe.y * sh));
        const x1 = Math.min(sw, Math.ceil((safe.x + safe.width) * sw));
        const y1 = Math.min(sh, Math.ceil((safe.y + safe.height) * sh));
        for (let y = y0; y < y1; y += 1) {
          const row = y * sw;
          for (let x = x0; x < x1; x += 1) {
            masked[row + x] = 0;
          }
        }
      }
      alphaMask = masked;
    }

    const autoAdj = computeAutoAdjustments(base, sw, sh, alphaMask);
    commitState({
      ...prev,
      adjustments: autoAdj,
    });
    onNotify?.(ie.autoEnhancedNotice, 'success');
  }, [canvasDisplaySize.width, canvasDisplaySize.height, commitState, onNotify, ie.autoEnhancedNotice]);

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

  // Crop box drag handlers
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
    trySetPointerCapture(event.currentTarget as HTMLElement, event.pointerId);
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

  const onCropPointerUp = (event: React.PointerEvent<HTMLElement>) => {
    tryReleasePointerCapture(event.currentTarget as HTMLElement, event.pointerId);
    if (cropDragRef.current === null) return;
    cropDragRef.current = null;
    pushSnapshotIfChanged(editStateRef.current);
  };

  // Cutout drag handlers
  const onCutPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!cutMode || tab !== 'crop') return;
    const preview = previewCanvasRef.current;
    if (preview === null) return;
    const rect = preview.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    event.preventDefault();
    trySetPointerCapture(event.currentTarget, event.pointerId);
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

  const onCutPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    tryReleasePointerCapture(event.currentTarget, event.pointerId);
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

  // Direct dirty-rect brush paint (ZERO React re-render per pointermove = 120fps!)
  const paintLiveSegment = useCallback(
    (kind: 'keep' | 'erase', radius: number, ptA: NormalizedPoint, ptB: NormalizedPoint) => {
      const preview = previewCanvasRef.current;
      const workingAlpha = workingAlphaRef.current;
      const colorPixels = colorPixelsRef.current;
      const workData = workImageDataRef.current;
      const ws = bgWorkspaceRef.current;
      if (
        preview === null ||
        workingAlpha === null ||
        colorPixels === null ||
        workData === null ||
        ws === null
      ) {
        return;
      }
      const sw = preview.width;
      const sh = preview.height;
      const dirty = paintBrushSegmentIntoAlpha(workingAlpha, sw, sh, kind, radius, ptA, ptB);
      const dw = dirty.x1 - dirty.x0 + 1;
      const dh = dirty.y1 - dirty.y0 + 1;
      if (dw <= 0 || dh <= 0) return;

      const curBg = getBgState(editStateRef.current);
      const activeEffect: BgCutoutEffect = curBg.enabled ? (curBg.effect ?? 'cutout') : 'cutout';
      const pctx = preview.getContext('2d');
      if (activeEffect === 'cutout') {
        compositeAlphaAndDefringe(
          workData.data,
          colorPixels,
          sw,
          sh,
          workingAlpha,
          ws.seeds,
          ws.nearestSeed,
          curBg.enabled ? curBg.defringe : 0,
          dirty,
        );
        if (pctx !== null) {
          pctx.putImageData(workData, 0, 0, dirty.x0, dirty.y0, dw, dh);
        }
      } else {
        compositeCutoutEffect(
          workData.data,
          colorPixels,
          sw,
          sh,
          workingAlpha,
          ws.seeds,
          ws.nearestSeed,
          curBg,
        );
        if (pctx !== null) {
          pctx.putImageData(workData, 0, 0);
        }
      }
    },
    [],
  );

  // Move brush cursor directly via DOM ref (ZERO React re-render!)
  const moveBrushCursorDom = useCallback((nx: number, ny: number, visible: boolean) => {
    const el = brushCursorRef.current;
    if (el === null) return;
    if (!visible) {
      el.style.opacity = '0';
      return;
    }
    el.style.opacity = '1';
    el.style.left = `${nx * 100}%`;
    el.style.top = `${ny * 100}%`;
  }, []);

  const onOverlayPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (activeOverlayTool === 'none') return;
    const preview = previewCanvasRef.current;
    if (preview === null) return;
    const rect = preview.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    event.preventDefault();
    const nx = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const ny = clamp((event.clientY - rect.top) / rect.height, 0, 1);

    if (activeOverlayTool === 'pick') {
      const curBg = getBgState(editStateRef.current);
      // Clicking Pick BG automatically enables Color Key removal seeded from the clicked color!
      setBgEngineChoice('color');
      updateBg(
        {
          enabled: true,
          engine: 'color',
          extraSeeds: [...curBg.extraSeeds, { x: nx, y: ny }],
        },
        true,
      );
      return;
    }

    trySetPointerCapture(event.currentTarget, event.pointerId);
    const kind: 'keep' | 'erase' = activeOverlayTool === 'keep' ? 'keep' : 'erase';
    const pt: NormalizedPoint = { x: nx, y: ny };
    brushStrokeRef.current = { kind, radius: bgBrushRadius, points: [pt] };
    moveBrushCursorDom(nx, ny, true);
    paintLiveSegment(kind, bgBrushRadius, pt, pt);
  };

  const onOverlayPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const preview = previewCanvasRef.current;
    if (preview === null) return;
    const rect = preview.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    const nx = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const ny = clamp((event.clientY - rect.top) / rect.height, 0, 1);
    if (activeOverlayTool === 'keep' || activeOverlayTool === 'erase') {
      moveBrushCursorDom(nx, ny, true);
    }

    const active = brushStrokeRef.current;
    if (active === null) return;
    const last = active.points[active.points.length - 1]!;
    if (Math.hypot(nx - last.x, ny - last.y) < 0.002) return;
    const pt: NormalizedPoint = { x: nx, y: ny };
    active.points.push(pt);
    paintLiveSegment(active.kind, active.radius, last, pt);
  };

  const onOverlayPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    tryReleasePointerCapture(event.currentTarget, event.pointerId);
    const active = brushStrokeRef.current;
    brushStrokeRef.current = null;
    if (active === null || active.points.length === 0) return;

    const stroke: BgBrushStroke = {
      kind: active.kind,
      radius: active.radius,
      points: active.points,
    };
    const prev = editStateRef.current;
    const curBg = getBgState(prev);
    const next: ImageEditState = {
      ...prev,
      bgRemoval: { ...curBg, strokes: [...curBg.strokes, stroke] },
    };
    if (!statesEqual(prev, next)) {
      // Canvas already shows the exact painted pixels — skip one render only when state changes.
      skipNextRenderRef.current = true;
    }
    commitState(next);
  };

  // Interactive Split-Curtain drag handlers
  const onSplitPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    trySetPointerCapture(event.currentTarget, event.pointerId);
    splitDragRef.current = true;
  };

  const onSplitPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!splitDragRef.current) return;
    const preview = previewCanvasRef.current;
    if (preview === null) return;
    const rect = preview.getBoundingClientRect();
    if (rect.width < 1) return;
    setComparePos(clamp((event.clientX - rect.left) / rect.width, 0.02, 0.98));
  };

  const onSplitPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    tryReleasePointerCapture(event.currentTarget, event.pointerId);
    splitDragRef.current = false;
  };

  const handleApply = async () => {
    if (sourceBlob === null || rendering) return;
    cancelSmartRun();
    renderAbortRef.current?.abort();
    const controller = new AbortController();
    renderAbortRef.current = controller;
    setRendering(true);
    try {
      const fmt = resolveOutputFormat(sourceMime, editStateRef.current, outputFormat);
      const curBg = getBgState(editStateRef.current);
      const activeSmartMask =
        curBg.enabled && (curBg.engine ?? 'color') === 'smart' ? smartMaskBlob : null;
      const result = await renderEditedImageBlob(
        sourceBlob,
        editStateRef.current,
        fmt.mime,
        fmt.format === 'jpeg' ? 0.92 : 0.94,
        activeSmartMask,
        controller.signal,
      );
      if (controller.signal.aborted || !mountedRef.current) return;
      await onApply({
        blob: result.blob,
        mime: fmt.mime,
        width: result.width,
        height: result.height,
        oldWidth: origSize.width,
        oldHeight: origSize.height,
      });
      if (!mountedRef.current) return;
      onNotify?.(ie.appliedNotice, 'success');
      onClose();
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      if (mountedRef.current) {
        onNotify?.(err instanceof Error ? err.message : ie.loadError, 'error');
      }
    } finally {
      if (renderAbortRef.current === controller) {
        renderAbortRef.current = null;
      }
      if (mountedRef.current) {
        setRendering(false);
      }
    }
  };

  const handleExportPng = async () => {
    if (sourceBlob === null || rendering) return;
    renderAbortRef.current?.abort();
    const controller = new AbortController();
    renderAbortRef.current = controller;
    setRendering(true);
    try {
      const curBg = getBgState(editStateRef.current);
      const activeSmartMask =
        curBg.enabled && (curBg.engine ?? 'color') === 'smart' ? smartMaskBlob : null;
      const result = await renderEditedImageBlob(
        sourceBlob,
        editStateRef.current,
        'image/png',
        1,
        activeSmartMask,
        controller.signal,
      );
      if (controller.signal.aborted || !mountedRef.current) return;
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
      if (err instanceof Error && err.name === 'AbortError') return;
      if (mountedRef.current) {
        onNotify?.(err instanceof Error ? err.message : ie.loadError, 'error');
      }
    } finally {
      if (renderAbortRef.current === controller) {
        renderAbortRef.current = null;
      }
      if (mountedRef.current) {
        setRendering(false);
      }
    }
  };

  if (!open) return null;

  const renderSlider = (
    label: string,
    val: number,
    min: number,
    max: number,
    step: number,
    onChange: (v: number) => void,
    onDoubleClick: () => void,
    trackKind?: 'temp' | 'tint' | 'lum' | 'sat',
    suffix = '',
  ) => {
    const pct = ((val - min) / (max - min)) * 100;
    const centerPct = ((0 - min) / (max - min)) * 100;
    const isModified = Math.abs(val) > 0.001;
    const displayVal = Number.isInteger(step) ? Math.round(val) : Math.round(val * 10) / 10;
    return (
      <div key={label} className="img-editor-slider-row">
        <div className="img-editor-slider-head">
          <button
            type="button"
            className="img-editor-slider-label"
            onDoubleClick={onDoubleClick}
            title={ie.sliderHint}
          >
            <span>{label}</span>
            {isModified && <span className="img-editor-mod-dot" aria-hidden="true" />}
          </button>
          <span className={`img-editor-slider-val${isModified ? ' is-modified' : ''}`} dir="ltr">
            {displayVal > 0 && min < 0 ? `+${displayVal}` : displayVal}
            {suffix}
          </span>
        </div>
        <div className="img-editor-range-wrap" dir="ltr">
          <div
            className={`img-editor-range-track${trackKind ? ` is-grad-${trackKind}` : ''}`}
            aria-hidden="true"
          >
            {!trackKind && (
              <div
                className="img-editor-range-fill"
                style={{
                  left: `${Math.min(pct, centerPct)}%`,
                  width: `${Math.abs(pct - centerPct)}%`,
                }}
              />
            )}
          </div>
          <input
            type="range"
            min={min}
            max={max}
            step={step}
            value={val}
            aria-label={label}
            onPointerDown={beginSliderDrag}
            onPointerUp={endSliderDrag}
            onBlur={endSliderDrag}
            onChange={(e) => onChange(Number(e.target.value))}
            className="img-editor-range"
          />
        </div>
      </div>
    );
  };

  const renderSliderGroup = (title: string, defs: readonly SliderDef[]) => (
    <div className="img-editor-group">
      <div className="img-editor-group-title">{title}</div>
      {defs.map((def) =>
        renderSlider(
          ie.labels[def.key],
          Math.round(editState.adjustments[def.key]),
          def.min,
          def.max,
          1,
          (v) => updateAdjustment(def.key, v),
          () => resetAdjustment(def.key),
          def.trackKind,
        ),
      )}
    </div>
  );

  const backdropClass =
    hasTransparency && !holdingOriginal ? `is-backdrop-${bgBackdrop}` : 'is-backdrop-checker';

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
        <header className="img-editor-header">
          <div className="img-editor-title-row">
            <div className="img-editor-brand-mark" aria-hidden="true">
              <Layers size={14} />
            </div>
            <h2 className="img-editor-title">{ie.title}</h2>
            <span className="img-editor-meta-sep" aria-hidden="true">
              ·
            </span>
            <span className="img-editor-file-name" title={imageName}>
              {imageName}
            </span>
            {origSize.width > 0 && (
              <>
                <span className="img-editor-meta-sep" aria-hidden="true">
                  ·
                </span>
                <span className="img-editor-dims" dir="ltr">
                  {outputDims.width} × {outputDims.height} px
                </span>
              </>
            )}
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
              className={`img-editor-btn${compareOpen ? ' is-active' : ''}`}
              onClick={() => setCompareOpen((v) => !v)}
              disabled={!isDirty || loading}
              aria-pressed={compareOpen}
              title={`${ie.compareBtn} (\\)`}
            >
              <SplitSquareHorizontal size={14} />
              <span>{ie.compareBtn}</span>
            </button>
            <button
              type="button"
              className="img-editor-btn is-subtle"
              onClick={() => {
                setAspectId('free');
                setCutMode(false);
                setBgTool(tab === 'erase' ? 'erase' : 'none');
                setCompareOpen(false);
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
              className="img-editor-btn is-subtle"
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
              aria-label={ie.closeLabel}
            >
              <X size={16} />
            </button>
          </div>
        </header>

        <div className="img-editor-body">
          <div className="img-editor-stage" ref={stageAreaRef} dir="ltr">
            <div className="img-editor-stage-scroll">
              {loading ? (
                <div className="img-editor-loader" data-testid="image-editor-loader" dir={dir} role="status" aria-live="polite" style={{ margin: 'auto' }}>
                  <div className="img-editor-loader-frame" aria-hidden="true">
                    <span className="img-editor-loader-corner is-tl" />
                    <span className="img-editor-loader-corner is-tr" />
                    <span className="img-editor-loader-corner is-bl" />
                    <span className="img-editor-loader-corner is-br" />
                    <div className="img-editor-loader-sheen" />
                    <div className="img-editor-loader-badge">
                      <Sparkles size={18} />
                    </div>
                  </div>
                  <div className="img-editor-loader-copy">
                    <span className="img-editor-loader-title">{ie.loadingImage}</span>
                    <span className="img-editor-loader-hint">{ie.loadingImageHint}</span>
                  </div>
                  <div className="img-editor-loader-bar" aria-hidden="true">
                    <span className="img-editor-loader-bar-fill" />
                  </div>
                </div>
              ) : loadError !== null ? (
                <div className="img-editor-status is-error" style={{ margin: 'auto' }}>{loadError}</div>
              ) : (
                <div
                  className={`img-editor-canvas-frame${zoomScale !== 'fit' ? ' is-zoomed' : ''}`}
                >
                  <div className={`img-editor-canvas-inner ${backdropClass}`}>
                    <canvas
                      ref={previewCanvasRef}
                      className="img-editor-canvas"
                      data-testid="image-editor-canvas"
                      style={
                        zoomScale !== 'fit' && outputDims.width > 0
                          ? {
                              width: Math.max(1, Math.round(outputDims.width * zoomScale)),
                              height: Math.max(1, Math.round(outputDims.height * zoomScale)),
                            }
                          : undefined
                      }
                    />

                  {showSplitOverlay && (
                    <div
                      className="img-editor-split-wrap"
                      onPointerMove={onSplitPointerMove}
                      onPointerUp={onSplitPointerUp}
                      onPointerCancel={onSplitPointerUp}
                    >
                      <div
                        className="img-editor-split-before"
                        style={{ clipPath: `inset(0 ${(1 - comparePos) * 100}% 0 0)` }}
                      >
                        <canvas ref={originalCanvasRef} className="img-editor-canvas" />
                      </div>
                      <span className="img-editor-split-tag is-left">{ie.comparingBadge}</span>
                      <span className="img-editor-split-tag is-right">
                        {ie.splitCompareEdited}
                      </span>
                      <div
                        className="img-editor-split-line"
                        style={{ left: `${comparePos * 100}%` }}
                        onPointerDown={onSplitPointerDown}
                      >
                        <div className="img-editor-split-knob">
                          <SplitSquareHorizontal size={12} />
                        </div>
                      </div>
                    </div>
                  )}

                  {holdingOriginal && (
                    <div className="img-editor-compare-badge">{ie.comparingBadge}</div>
                  )}

                  {isCroppingView && !holdingOriginal && (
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
                          <div
                            key={h}
                            className={`img-editor-crop-handle is-${h}`}
                            onPointerDown={(e) => onCropHandlePointerDown(e, h)}
                          />
                        ))}
                      </div>
                    </div>
                  )}

                  {tab === 'crop' && cutMode && !holdingOriginal && (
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

                  {activeOverlayTool !== 'none' && !holdingOriginal && !showSplitOverlay && (
                    <div
                      className={`img-editor-bg-overlay is-tool-${activeOverlayTool}`}
                      onPointerDown={onOverlayPointerDown}
                      onPointerMove={onOverlayPointerMove}
                      onPointerUp={onOverlayPointerUp}
                      onPointerCancel={onOverlayPointerUp}
                      onPointerLeave={() => moveBrushCursorDom(0, 0, false)}
                    >
                      {(activeOverlayTool === 'keep' || activeOverlayTool === 'erase') && (
                        <div
                          ref={brushCursorRef}
                          className={`img-editor-brush-ring is-${activeOverlayTool}`}
                          style={{
                            opacity: 0,
                            width: `${bgBrushRadius * 200}%`,
                            aspectRatio: '1 / 1',
                          }}
                        />
                      )}
                    </div>
                  )}
                  </div>
                </div>
              )}
            </div>

            {!loading && loadError === null && (
              <div className="img-editor-stage-bar">
                <div className="img-editor-seg">
                  <button
                    type="button"
                    data-testid="zoom-fit-btn"
                    className={zoomScale === 'fit' ? 'is-active' : ''}
                    aria-pressed={zoomScale === 'fit'}
                    onClick={() => setZoomScale('fit')}
                    title={`${ie.zoomFit} (Ctrl+0)`}
                  >
                    {ie.zoomFit}
                  </button>
                </div>

                <div className="img-editor-zoom-group" role="group" aria-label="Zoom">
                  <button
                    type="button"
                    className="img-editor-zoom-btn"
                    data-testid="zoom-out-btn"
                    onClick={() => handleZoomStep(-1)}
                    disabled={zoomScale !== 'fit' && zoomScale <= MIN_ZOOM + 0.001}
                    aria-label={ie.zoomOut}
                    title={ie.zoomOut}
                  >
                    <Minus size={14} />
                  </button>
                  <button
                    type="button"
                    className={`img-editor-zoom-readout${zoomScale === 'fit' ? ' is-fit' : ''}`}
                    data-testid="zoom-readout"
                    onClick={handleZoomToggle}
                    title={ie.zoomResetHint}
                  >
                    {zoomScale === 'fit'
                      ? `${Math.round(resolveCurrentNumericZoom() * 100)}%`
                      : `${Math.round(zoomScale * 100)}%`}
                  </button>
                  <button
                    type="button"
                    className="img-editor-zoom-btn"
                    data-testid="zoom-in-btn"
                    onClick={() => handleZoomStep(1)}
                    disabled={zoomScale !== 'fit' && zoomScale >= MAX_ZOOM - 0.001}
                    aria-label={ie.zoomIn}
                    title={ie.zoomIn}
                  >
                    <Plus size={14} />
                  </button>
                </div>

                {hasTransparency && (
                  <>
                    <span className="img-editor-dock-sep" aria-hidden="true" />
                    <div
                      className="img-editor-backdrop-dots"
                      role="group"
                      aria-label={ie.bgBackdropLabel}
                    >
                      {(['checker', 'dark', 'light', 'green'] as const).map((bd) => (
                        <button
                          key={bd}
                          type="button"
                          className={`img-editor-bd-swatch is-${bd}${bgBackdrop === bd ? ' is-active' : ''}`}
                          onClick={() => setBgBackdrop(bd)}
                          aria-pressed={bgBackdrop === bd}
                          title={
                            bd === 'checker'
                              ? ie.bgBackdropChecker
                              : bd === 'dark'
                                ? ie.bgBackdropDark
                                : bd === 'light'
                                  ? ie.bgBackdropLight
                                  : ie.bgBackdropGreen
                          }
                        />
                      ))}
                    </div>
                  </>
                )}

                <span className="img-editor-dock-sep" aria-hidden="true" />
                <div className="img-editor-format-row">
                  <span className="img-editor-format-label">{ie.formatLabel}</span>
                  <div className="img-editor-format-dropdown" ref={formatDropdownRef}>
                    <button
                      type="button"
                      className={`img-editor-format-trigger${formatMenuOpen ? ' is-open' : ''}`}
                      data-testid="format-dropdown-trigger"
                      aria-haspopup="listbox"
                      aria-expanded={formatMenuOpen}
                      aria-label={ie.formatLabel}
                      onClick={() => {
                        setFormatMenuOpen((prev) => {
                          const next = !prev;
                          if (next) {
                            setFormatFocusIdx(Math.max(0, FORMAT_ORDER.indexOf(outputFormat)));
                          }
                          return next;
                        });
                      }}
                      onKeyDown={(event) => {
                        const enabledFormats = FORMAT_ORDER.filter(
                          (f) => !(f === 'jpeg' && hasTransparency),
                        );
                        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                          event.preventDefault();
                          event.stopPropagation();
                          if (!formatMenuOpen) {
                            setFormatFocusIdx(Math.max(0, FORMAT_ORDER.indexOf(outputFormat)));
                            setFormatMenuOpen(true);
                            return;
                          }
                          const dirStep = event.key === 'ArrowDown' ? 1 : -1;
                          let nextIdx = formatFocusIdx;
                          for (let step = 0; step < FORMAT_ORDER.length; step += 1) {
                            nextIdx = (nextIdx + dirStep + FORMAT_ORDER.length) % FORMAT_ORDER.length;
                            const candidate = FORMAT_ORDER[nextIdx]!;
                            if (enabledFormats.includes(candidate)) {
                              setFormatFocusIdx(nextIdx);
                              break;
                            }
                          }
                        } else if (
                          formatMenuOpen &&
                          (event.key === 'Enter' || event.key === ' ')
                        ) {
                          event.preventDefault();
                          event.stopPropagation();
                          const chosen = FORMAT_ORDER[formatFocusIdx];
                          if (chosen !== undefined && !(chosen === 'jpeg' && hasTransparency)) {
                            setOutputFormat(chosen);
                            setFormatMenuOpen(false);
                          }
                        }
                      }}
                    >
                      <span>{ie.formatOptions[outputFormat].label}</span>
                      <ChevronDown size={13} className="img-editor-format-chevron" />
                    </button>

                    {formatMenuOpen && (
                      <div
                        className="img-editor-format-menu"
                        role="listbox"
                        dir={dir}
                        aria-label={ie.formatLabel}
                        data-testid="format-dropdown-menu"
                      >
                        {FORMAT_ORDER.map((fmt, idx) => {
                          const meta = ie.formatOptions[fmt];
                          const disabled = fmt === 'jpeg' && hasTransparency;
                          const active = outputFormat === fmt;
                          const focused = formatFocusIdx === idx;
                          return (
                            <button
                              key={fmt}
                              type="button"
                              role="option"
                              aria-selected={active}
                              aria-disabled={disabled}
                              disabled={disabled}
                              data-testid={`format-option-${fmt}`}
                              className={`img-editor-format-option${active ? ' is-active' : ''}${focused ? ' is-focused' : ''}${disabled ? ' is-disabled' : ''}`}
                              onMouseEnter={() => {
                                if (!disabled) setFormatFocusIdx(idx);
                              }}
                              onClick={() => {
                                if (disabled) return;
                                setOutputFormat(fmt);
                                setFormatMenuOpen(false);
                              }}
                            >
                              <div className="img-editor-format-opt-text">
                                <div className="img-editor-format-opt-head">
                                  <span className="img-editor-format-opt-label">{meta.label}</span>
                                  <span className="img-editor-format-opt-badge">{meta.badge}</span>
                                </div>
                                <span className="img-editor-format-opt-desc">
                                  {fmt === 'jpeg' && disabled
                                    ? ie.formatOptions.jpeg.disabledHint
                                    : meta.desc}
                                </span>
                              </div>
                              {active && <Check size={14} className="img-editor-format-check" />}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          <aside className="img-editor-sidebar">
            <div className="img-editor-sidebar-scroll">
              {tab === 'adjust' && (
                <>
                  <div className="img-editor-histogram-card">
                    <div className="img-editor-hist-head">
                      <span className="img-editor-group-title">{ie.histogramLabel}</span>
                      <div className="img-editor-hist-actions">
                        <button
                          type="button"
                          className="img-editor-auto-btn"
                          data-testid="image-editor-auto-btn"
                          onClick={handleAutoEnhance}
                          disabled={loading || loadError !== null || rendering}
                          title={ie.autoEnhanceHint}
                        >
                          <Sparkles size={12} />
                          <span>{ie.autoEnhanceBtn}</span>
                        </button>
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
                    </div>
                    <canvas
                      ref={histogramCanvasRef}
                      width={260}
                      height={58}
                      className="img-editor-histogram"
                    />
                  </div>
                  {renderSliderGroup(ie.groupLight, LIGHT_SLIDERS)}
                  {renderSliderGroup(ie.groupColor, COLOR_SLIDERS)}
                  {renderSliderGroup(ie.groupDetail, DETAIL_SLIDERS)}
                </>
              )}

              {tab === 'filters' && (
                <div className="img-editor-filters-pane">
                  {editState.filterId !== 'none' &&
                    renderSlider(
                      ie.filterIntensity,
                      editState.filterIntensity,
                      0,
                      100,
                      1,
                      (v) => setEditState((prev) => ({ ...prev, filterIntensity: v })),
                      () => commitState({ ...editState, filterIntensity: 100 }),
                      undefined,
                      '%',
                    )}
                  <div className="img-editor-filter-grid">
                    {IMAGE_FILTER_PRESETS.map((preset) => {
                      const active = editState.filterId === preset.id;
                      const thumb = thumbs[preset.id];
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          className={`img-editor-filter-card${active ? ' is-active' : ''}`}
                          onClick={() =>
                            commitState({
                              ...editState,
                              filterId: preset.id,
                              filterIntensity:
                                preset.id === 'none'
                                  ? 100
                                  : editState.filterId === preset.id
                                    ? editState.filterIntensity
                                    : 100,
                            })
                          }
                        >
                          <div className="img-editor-filter-thumb">
                            {thumb ? (
                              <img src={thumb} alt="" draggable={false} />
                            ) : (
                              <div className="img-editor-filter-placeholder" />
                            )}
                          </div>
                          <span className="img-editor-filter-name">{ie.filters[preset.id]}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {tab === 'crop' && (
                <div className="img-editor-crop-pane">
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
                      >
                        <FlipHorizontal2 size={14} />
                        <span>{ie.flipH}</span>
                      </button>
                      <button
                        type="button"
                        className={`img-editor-btn${editState.flipV ? ' is-active' : ''}`}
                        onClick={() => commitState({ ...editState, flipV: !editState.flipV })}
                      >
                        <FlipVertical2 size={14} />
                        <span>{ie.flipV}</span>
                      </button>
                    </div>
                    {renderSlider(
                      ie.straighten,
                      editState.straighten,
                      -45,
                      45,
                      0.5,
                      (v) => setEditState((prev) => ({ ...prev, straighten: v })),
                      () => commitState({ ...editState, straighten: 0 }),
                      undefined,
                      '°',
                    )}
                  </div>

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
                      {CROP_ASPECT_PRESETS.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className={`img-editor-btn${aspectId === p.id ? ' is-active' : ''}`}
                          onClick={() => handleSelectAspect(p.id)}
                        >
                          {ie.aspects[p.id]}
                        </button>
                      ))}
                    </div>
                    <span className="img-editor-hint">{ie.cropHint}</span>
                  </div>

                  <div className="img-editor-group">
                    <div className="img-editor-group-title">{ie.cutToolTitle}</div>
                    <button
                      type="button"
                      className={`img-editor-btn is-full${cutMode ? ' is-active' : ''}`}
                      onClick={() => setCutMode((v) => !v)}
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

              {tab === 'bg' && (() => {
                const activeEngine: BgRemovalEngine = bg.enabled
                  ? (bg.engine ?? 'color')
                  : bgEngineChoice;
                const smartBusy = smartStatus === 'loading' || smartStatus === 'processing';
                return (
                  <div className="img-editor-bg-pane">
                    <div className="img-editor-group">
                      <div className="img-editor-group-title">{ie.bgTitle}</div>
                      <div className="img-editor-seg is-full" role="group" aria-label={ie.bgTitle}>
                        <button
                          type="button"
                          data-testid="bg-engine-smart"
                          className={activeEngine === 'smart' ? 'is-active' : ''}
                          aria-pressed={activeEngine === 'smart'}
                          onClick={() => handleSelectBgEngine('smart')}
                        >
                          {ie.bgEngineSmart}
                        </button>
                        <button
                          type="button"
                          data-testid="bg-engine-color"
                          className={activeEngine === 'color' ? 'is-active' : ''}
                          aria-pressed={activeEngine === 'color'}
                          onClick={() => handleSelectBgEngine('color')}
                        >
                          {ie.bgEngineColor}
                        </button>
                      </div>

                      <button
                        type="button"
                        className={`img-editor-btn is-full${bg.enabled ? ' is-danger-outline' : ' is-primary'}`}
                        data-testid="bg-remove-toggle"
                        disabled={smartBusy}
                        onClick={handleToggleBgRemove}
                      >
                        <Wand2 size={14} />
                        <span>{bg.enabled ? ie.bgDisableBtn : ie.bgEnableBtn}</span>
                      </button>

                      {smartConsentOpen && !smartBusy && (
                        <div className="img-editor-consent-card" data-testid="bg-smart-consent" role="region" aria-label={ie.bgSmartConsentTitle}>
                          <div className="img-editor-consent-head">
                            <Sparkles size={13} />
                            <span>{ie.bgSmartConsentTitle}</span>
                          </div>
                          <p className="img-editor-consent-body">{ie.bgSmartConsentBody}</p>
                          <div className="img-editor-consent-actions">
                            <button
                              type="button"
                              className="img-editor-btn is-primary"
                              data-testid="bg-smart-confirm-download"
                              onClick={() => void ensureSmartMaskAndEnable(true)}
                            >
                              {ie.bgSmartConsentConfirm}
                            </button>
                            <button
                              type="button"
                              className="img-editor-btn is-subtle"
                              data-testid="bg-smart-use-color"
                              onClick={() => {
                                setSmartConsentOpen(false);
                                setBgEngineChoice('color');
                                updateBg({ enabled: true, engine: 'color' }, true);
                              }}
                            >
                              {ie.bgSmartConsentCancel}
                            </button>
                          </div>
                        </div>
                      )}

                      {smartBusy && (
                        <div className="img-editor-progress" data-testid="bg-smart-progress">
                          <div className="img-editor-progress-label">
                            <span>
                              {smartStatus === 'processing'
                                ? ie.bgSmartProcessing(smartPercent)
                                : ie.bgSmartDownloading(smartPercent)}
                            </span>
                            <span>{smartPercent}%</span>
                          </div>
                          <div className="img-editor-progress-track">
                            <div
                              className="img-editor-progress-fill"
                              style={{ width: `${Math.max(4, Math.min(100, smartPercent))}%` }}
                            />
                          </div>
                          <div className="img-editor-progress-foot">
                            <button
                              type="button"
                              className="img-editor-link-btn"
                              data-testid="bg-smart-cancel-btn"
                              onClick={cancelSmartRun}
                            >
                              {ie.bgSmartCancelRun}
                            </button>
                          </div>
                        </div>
                      )}

                      {smartError !== null && (
                        <div className="img-editor-bg-error" data-testid="bg-smart-error">
                          {smartError}
                        </div>
                      )}

                      {activeEngine === 'color' ? (
                        <div className="img-editor-tool-grid">
                          <button
                            type="button"
                            className={`img-editor-btn${activeOverlayTool === 'pick' ? ' is-active' : ''}`}
                            onClick={() =>
                              setBgTool((prev) => (prev === 'pick' ? 'none' : 'pick'))
                            }
                          >
                            <Pipette size={13} />
                            <span>{ie.bgToolPick}</span>
                          </button>
                          <button
                            type="button"
                            className="img-editor-btn"
                            onClick={() => selectTab('erase')}
                          >
                            <Eraser size={13} />
                            <span>{ie.tabErase}</span>
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="img-editor-btn is-full"
                          onClick={() => selectTab('erase')}
                        >
                          <Eraser size={13} />
                          <span>{ie.tabErase}</span>
                        </button>
                      )}
                      <span className="img-editor-hint">
                        {activeEngine === 'smart'
                          ? ie.bgSmartHint
                          : activeOverlayTool === 'pick'
                            ? ie.bgToolHintPick
                            : ie.bgHint}
                      </span>
                    </div>

                    {bg.enabled && (() => {
                      const activeEffect: BgCutoutEffect = bg.effect ?? 'cutout';
                      const effectOptions: readonly { readonly id: BgCutoutEffect; readonly label: string }[] = [
                        { id: 'cutout', label: ie.bgEffectCutout },
                        { id: 'keep-background', label: ie.bgEffectKeepBg },
                        { id: 'mask', label: ie.bgEffectMask },
                        { id: 'blur-bg', label: ie.bgEffectBlurBg },
                        { id: 'bw-bg', label: ie.bgEffectBwBg },
                        { id: 'sticker', label: ie.bgEffectSticker },
                      ];
                      const outlineSwatches = ['#ffffff', '#000000', '#7c3aed', '#facc15', '#ef4444'];
                      const activeOutlineColor = (bg.outlineColor ?? '#ffffff').toLowerCase();
                      return (
                        <div className="img-editor-group" data-testid="bg-effect-group">
                          <div className="img-editor-group-title">{ie.bgEffectTitle}</div>
                          <div className="img-editor-effect-grid" role="group" aria-label={ie.bgEffectTitle}>
                            {effectOptions.map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                data-testid={`bg-effect-${opt.id}`}
                                className={`img-editor-effect-btn${activeEffect === opt.id ? ' is-active' : ''}`}
                                aria-pressed={activeEffect === opt.id}
                                onClick={() => updateBg({ effect: opt.id }, true)}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>

                          {activeEffect === 'blur-bg' &&
                            renderSlider(
                              ie.bgBlurStrength,
                              bg.bgBlur ?? 55,
                              5,
                              100,
                              1,
                              (v) => updateBg({ bgBlur: v }),
                              () => updateBg({ bgBlur: 55 }, true),
                              undefined,
                              '%',
                            )}

                          {activeEffect === 'sticker' && (
                            <>
                              {renderSlider(
                                ie.bgOutlineSize,
                                bg.outlineSize ?? 12,
                                2,
                                28,
                                1,
                                (v) => updateBg({ outlineSize: v }),
                                () => updateBg({ outlineSize: 12 }, true),
                                undefined,
                                'px',
                              )}
                              <div className="img-editor-swatch-row">
                                <span>{ie.bgOutlineColor}</span>
                                <div className="img-editor-swatches">
                                  {outlineSwatches.map((hex) => (
                                    <button
                                      key={hex}
                                      type="button"
                                      aria-label={hex}
                                      data-testid={`bg-outline-${hex.slice(1)}`}
                                      className={`img-editor-swatch${activeOutlineColor === hex ? ' is-active' : ''}`}
                                      style={{ backgroundColor: hex }}
                                      onClick={() => updateBg({ outlineColor: hex }, true)}
                                    />
                                  ))}
                                  <input
                                    type="color"
                                    className="img-editor-color-input"
                                    aria-label={ie.bgOutlineColor}
                                    value={activeOutlineColor}
                                    onChange={(e) => updateBg({ outlineColor: e.target.value }, true)}
                                  />
                                </div>
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })()}

                    {activeEngine === 'color' ? (
                      <div className="img-editor-group">
                        <div className="img-editor-seg is-full">
                          <button
                            type="button"
                            className={bg.mode === 'connected' ? 'is-active' : ''}
                            aria-pressed={bg.mode === 'connected'}
                            onClick={() => updateBg({ mode: 'connected' }, true)}
                          >
                            {ie.bgModeConnected}
                          </button>
                          <button
                            type="button"
                            className={bg.mode === 'global' ? 'is-active' : ''}
                            aria-pressed={bg.mode === 'global'}
                            onClick={() => updateBg({ mode: 'global' }, true)}
                          >
                            {ie.bgModeGlobal}
                          </button>
                        </div>

                        {bg.mode === 'connected' && (
                          <label className="img-editor-check-row">
                            <input
                              type="checkbox"
                              checked={bg.removeInnerHoles}
                              onChange={(e) =>
                                updateBg({ removeInnerHoles: e.target.checked }, true)
                              }
                            />
                            <span>{ie.bgInnerHoles}</span>
                          </label>
                        )}

                        {renderSlider(
                          ie.bgTolerance,
                          bg.tolerance,
                          2,
                          95,
                          1,
                          (v) => updateBg({ tolerance: v }),
                          () => updateBg({ tolerance: DEFAULT_BG_REMOVAL_STATE.tolerance }, true),
                        )}
                        {renderSlider(
                          ie.bgSoftness,
                          bg.softness,
                          0,
                          100,
                          1,
                          (v) => updateBg({ softness: v }),
                          () => updateBg({ softness: DEFAULT_BG_REMOVAL_STATE.softness }, true),
                        )}
                        {renderSlider(
                          ie.bgEdgeShift,
                          bg.edgeShift,
                          -4,
                          4,
                          1,
                          (v) => updateBg({ edgeShift: v }),
                          () => updateBg({ edgeShift: 0 }, true),
                          undefined,
                          'px',
                        )}
                        {renderSlider(
                          ie.bgFeather,
                          bg.feather,
                          0,
                          6,
                          0.5,
                          (v) => updateBg({ feather: v }),
                          () => updateBg({ feather: DEFAULT_BG_REMOVAL_STATE.feather }, true),
                          undefined,
                          'px',
                        )}
                        {renderSlider(
                          ie.bgDefringe,
                          bg.defringe,
                          0,
                          100,
                          1,
                          (v) => updateBg({ defringe: v }),
                          () => updateBg({ defringe: DEFAULT_BG_REMOVAL_STATE.defringe }, true),
                          undefined,
                          '%',
                        )}
                      </div>
                    ) : (
                      <div className="img-editor-group">
                        {renderSlider(
                          ie.bgEdgeShift,
                          bg.edgeShift,
                          -4,
                          4,
                          1,
                          (v) => updateBg({ edgeShift: v }),
                          () => updateBg({ edgeShift: 0 }, true),
                          undefined,
                          'px',
                        )}
                        {renderSlider(
                          ie.bgFeather,
                          bg.feather,
                          0,
                          6,
                          0.5,
                          (v) => updateBg({ feather: v }),
                          () => updateBg({ feather: DEFAULT_BG_REMOVAL_STATE.feather }, true),
                          undefined,
                          'px',
                        )}
                      </div>
                    )}

                    {activeEngine === 'color' && bg.extraSeeds.length > 0 && (
                      <div className="img-editor-cutout-actions">
                        <span className="img-editor-cutout-count">
                          {ie.bgSamplesCount(bg.extraSeeds.length)}
                        </span>
                        <div className="img-editor-cutout-btns">
                          <button
                            type="button"
                            className="img-editor-link-btn is-danger"
                            onClick={() => updateBg({ extraSeeds: [] }, true)}
                          >
                            {ie.bgClearRefines}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {tab === 'erase' && (
                <div className="img-editor-bg-pane">
                  <div className="img-editor-group">
                    <div className="img-editor-group-title">{ie.erasePaneTitle}</div>
                    <div className="img-editor-tool-grid">
                      <button
                        type="button"
                        data-testid="brush-erase-btn"
                        className={`img-editor-btn${activeOverlayTool === 'erase' ? ' is-active' : ''}`}
                        onClick={() => setBgTool('erase')}
                      >
                        <Eraser size={14} />
                        <span>{ie.bgToolErase}</span>
                      </button>
                      <button
                        type="button"
                        data-testid="brush-keep-btn"
                        className={`img-editor-btn${activeOverlayTool === 'keep' ? ' is-active' : ''}`}
                        onClick={() => setBgTool('keep')}
                      >
                        <Brush size={14} />
                        <span>{ie.bgToolKeep}</span>
                      </button>
                    </div>
                    <button
                      type="button"
                      className={`img-editor-btn is-full${activeOverlayTool === 'none' ? ' is-active' : ''}`}
                      onClick={() => setBgTool('none')}
                    >
                      <Eye size={13} />
                      <span>{ie.bgToolNone}</span>
                    </button>
                    <span className="img-editor-hint">
                      {activeOverlayTool === 'erase'
                        ? ie.bgToolHintErase
                        : activeOverlayTool === 'keep'
                          ? ie.bgToolHintKeep
                          : ie.erasePaneHint}
                    </span>
                  </div>

                  <div className="img-editor-group">
                    {renderSlider(
                      ie.bgBrushSize,
                      Math.round(bgBrushRadius * 1000),
                      10,
                      140,
                      2,
                      (v) => setBgBrushRadius(v / 1000),
                      () => setBgBrushRadius(0.035),
                    )}
                  </div>

                  {bg.strokes.length > 0 && (
                    <div className="img-editor-cutout-actions">
                      <span className="img-editor-cutout-count">
                        {ie.bgStrokesCount(bg.strokes.length)}
                      </span>
                      <div className="img-editor-cutout-btns">
                        <button
                          type="button"
                          className="img-editor-link-btn"
                          onClick={() =>
                            updateBg({ strokes: bg.strokes.slice(0, -1) }, true)
                          }
                        >
                          {ie.bgUndoStroke}
                        </button>
                        <button
                          type="button"
                          className="img-editor-link-btn is-danger"
                          onClick={() => updateBg({ strokes: [] }, true)}
                        >
                          {ie.bgClearRefines}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </aside>

          <nav className="img-editor-rail" role="tablist" aria-label={ie.title}>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'adjust'}
              className={`img-editor-rail-btn${tab === 'adjust' ? ' is-active' : ''}`}
              onClick={() => selectTab('adjust')}
            >
              <SlidersHorizontal size={17} />
              <span>{ie.tabAdjust}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'filters'}
              className={`img-editor-rail-btn${tab === 'filters' ? ' is-active' : ''}`}
              onClick={() => selectTab('filters')}
            >
              <Sparkles size={17} />
              <span>{ie.tabFilters}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'crop'}
              className={`img-editor-rail-btn${tab === 'crop' ? ' is-active' : ''}`}
              onClick={() => selectTab('crop')}
            >
              <Crop size={17} />
              <span>{ie.tabCrop}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'bg'}
              className={`img-editor-rail-btn${tab === 'bg' ? ' is-active' : ''}`}
              onClick={() => selectTab('bg')}
            >
              <Wand2 size={17} />
              <span>{ie.tabBg}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'erase'}
              className={`img-editor-rail-btn${tab === 'erase' ? ' is-active' : ''}`}
              onClick={() => selectTab('erase')}
            >
              <Eraser size={17} />
              <span>{ie.tabErase}</span>
            </button>
          </nav>
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}

export default ImageEditorModal;

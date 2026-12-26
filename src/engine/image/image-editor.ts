import {
  DEFAULT_BG_REMOVAL_STATE,
  applyBackgroundRemoval,
  type BgRemovalState,
} from './bg-remover';

export {
  DEFAULT_BG_REMOVAL_STATE,
  applyBackgroundRemoval,
  applyBrushStrokes,
  compositeAlphaAndDefringe,
  computeAutoBgMatte,
  computeImageHistogram,
  computeLabBuffer,
  createBgWorkspaceBuffers,
  paintBrushSegmentIntoAlpha,
  refineExternalBgMatte,
  type BgBrushStroke,
  type BgPreviewBackdrop,
  type BgRemovalEngine,
  type BgRemovalMode,
  type BgRemovalState,
  type BgWorkspaceBuffers,
  type ImageHistogram,
  type NormalizedPoint,
  type PixelDirtyRect,
} from './bg-remover';

/**
 * Pure, DOM-free image editing state, geometry, filter presets, and pixel pipeline.
 * Runs identically in Node tests, Web Workers, and the browser main thread.
 */

export type ImageFilterId =
  | 'none'
  | 'vivid'
  | 'warm'
  | 'cool'
  | 'bw'
  | 'noir'
  | 'sepia'
  | 'cinematic'
  | 'dramatic'
  | 'matte'
  | 'pastel'
  | 'vintage';

export type CropAspectId = 'free' | '1:1' | '4:3' | '3:2' | '16:9' | '9:16' | '4:5';

export type ImageOutputFormat = 'png' | 'webp' | 'jpeg';

export interface NormalizedRect {
  /** Normalized left edge in [0, 1]. */
  readonly x: number;
  /** Normalized top edge in [0, 1]. */
  readonly y: number;
  /** Normalized width in (0, 1]. */
  readonly width: number;
  /** Normalized height in (0, 1]. */
  readonly height: number;
}

export interface ImageAdjustments {
  /** -100..100 (EV-like multiplicative brightness). */
  readonly exposure: number;
  /** -100..100 (linear luminance lift). */
  readonly brightness: number;
  /** -100..100 (S-curve / mid-gray contrast). */
  readonly contrast: number;
  /** -100..100 (bright-region recovery / boost). */
  readonly highlights: number;
  /** -100..100 (dark-region lift / deepen). */
  readonly shadows: number;
  /** -100..100 (global saturation). */
  readonly saturation: number;
  /** -100..100 (smart saturation boosting muted colors more). */
  readonly vibrance: number;
  /** -100..100 (cool blue ↔ warm amber). */
  readonly temperature: number;
  /** -100..100 (green ↔ magenta). */
  readonly tint: number;
  /** 0..100 (unsharp mask sharpening). */
  readonly sharpness: number;
  /** 0..100 (Gaussian-like box blur in px scaled to image size). */
  readonly blur: number;
  /** 0..100 (radial edge darkening). */
  readonly vignette: number;
  /** 0..100 (lifted matte blacks). */
  readonly fade: number;
}

export interface ImageEditState {
  readonly adjustments: ImageAdjustments;
  readonly filterId: ImageFilterId;
  /** 0..100 blend strength of the active filter preset. */
  readonly filterIntensity: number;
  readonly rotate: 0 | 90 | 180 | 270;
  /** -45..45 fine straightening angle in degrees. */
  readonly straighten: number;
  readonly flipH: boolean;
  readonly flipV: boolean;
  /** Crop region in the oriented (rotated + flipped) image space [0..1]. */
  readonly crop: NormalizedRect;
  /** Transparent cutout rectangles in the cropped image space [0..1]. */
  readonly cutouts: readonly NormalizedRect[];
  /** Zero-model perceptual background removal configuration. */
  readonly bgRemoval?: BgRemovalState;
}

export interface ImageFilterPreset {
  readonly id: ImageFilterId;
  readonly adjustments: Partial<ImageAdjustments>;
  /** Optional grayscale mix 0..1. */
  readonly grayscale?: number;
  /** Optional sepia mix 0..1. */
  readonly sepia?: number;
  /** Optional split-tone shadows tint (RGB 0..255). */
  readonly shadowTint?: readonly [number, number, number];
  /** Optional split-tone highlights tint (RGB 0..255). */
  readonly highlightTint?: readonly [number, number, number];
  /** Strength of shadow/highlight split-toning 0..1. */
  readonly tintMix?: number;
}

export const FULL_CROP: NormalizedRect = { x: 0, y: 0, width: 1, height: 1 };

export const DEFAULT_ADJUSTMENTS: ImageAdjustments = {
  exposure: 0,
  brightness: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  saturation: 0,
  vibrance: 0,
  temperature: 0,
  tint: 0,
  sharpness: 0,
  blur: 0,
  vignette: 0,
  fade: 0,
};

export const DEFAULT_IMAGE_EDIT_STATE: ImageEditState = {
  adjustments: DEFAULT_ADJUSTMENTS,
  filterId: 'none',
  filterIntensity: 100,
  rotate: 0,
  straighten: 0,
  flipH: false,
  flipV: false,
  crop: FULL_CROP,
  cutouts: [],
  bgRemoval: DEFAULT_BG_REMOVAL_STATE,
};

export const CROP_ASPECT_PRESETS: ReadonlyArray<{
  readonly id: CropAspectId;
  readonly ratio: number | null;
}> = [
  { id: 'free', ratio: null },
  { id: '1:1', ratio: 1 },
  { id: '4:3', ratio: 4 / 3 },
  { id: '3:2', ratio: 3 / 2 },
  { id: '16:9', ratio: 16 / 9 },
  { id: '9:16', ratio: 9 / 16 },
  { id: '4:5', ratio: 4 / 5 },
];

export const IMAGE_FILTER_PRESETS: readonly ImageFilterPreset[] = [
  { id: 'none', adjustments: {} },
  {
    id: 'vivid',
    adjustments: { contrast: 18, saturation: 28, vibrance: 24 },
  },
  {
    id: 'warm',
    adjustments: { temperature: 36, tint: 8, exposure: 6, saturation: 10 },
    highlightTint: [255, 224, 178],
    tintMix: 0.14,
  },
  {
    id: 'cool',
    adjustments: { temperature: -36, tint: -4, contrast: 8, saturation: -4 },
    shadowTint: [34, 72, 128],
    tintMix: 0.16,
  },
  {
    id: 'bw',
    adjustments: { contrast: 16, highlights: 10, shadows: -6 },
    grayscale: 1,
  },
  {
    id: 'noir',
    adjustments: { contrast: 52, exposure: -8, shadows: -28, vignette: 32, fade: 6 },
    grayscale: 1,
  },
  {
    id: 'sepia',
    adjustments: { contrast: 10, temperature: 12, fade: 10 },
    sepia: 0.88,
  },
  {
    id: 'cinematic',
    adjustments: { contrast: 22, saturation: -10, highlights: -14, shadows: -10, vignette: 20 },
    shadowTint: [16, 68, 86],
    highlightTint: [255, 196, 130],
    tintMix: 0.24,
  },
  {
    id: 'dramatic',
    adjustments: { contrast: 38, highlights: -24, shadows: -18, saturation: -18, sharpness: 24, vignette: 28 },
  },
  {
    id: 'matte',
    adjustments: { contrast: -12, fade: 34, saturation: -16, highlights: -12 },
  },
  {
    id: 'pastel',
    adjustments: { exposure: 12, contrast: -14, fade: 18, saturation: -8, vibrance: 16, tint: 10 },
    highlightTint: [255, 228, 240],
    tintMix: 0.12,
  },
  {
    id: 'vintage',
    adjustments: { contrast: -6, fade: 26, temperature: 22, saturation: -24, vignette: 30 },
    sepia: 0.28,
    shadowTint: [54, 42, 34],
    highlightTint: [248, 232, 196],
    tintMix: 0.18,
  },
];

export function getFilterPreset(id: ImageFilterId): ImageFilterPreset {
  return IMAGE_FILTER_PRESETS.find((preset) => preset.id === id) ?? IMAGE_FILTER_PRESETS[0]!;
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return value < min ? min : value > max ? max : value;
}

export function clampNormalizedRect(rect: NormalizedRect, minSize = 0.02): NormalizedRect {
  const safeMin = clamp(minSize, 0.005, 0.5);
  const w = clamp(rect.width, safeMin, 1);
  const h = clamp(rect.height, safeMin, 1);
  const x = clamp(rect.x, 0, 1 - w);
  const y = clamp(rect.y, 0, 1 - h);
  return { x, y, width: w, height: h };
}

export function clampAdjustments(adj: Partial<ImageAdjustments>): ImageAdjustments {
  return {
    exposure: clamp(adj.exposure ?? 0, -100, 100),
    brightness: clamp(adj.brightness ?? 0, -100, 100),
    contrast: clamp(adj.contrast ?? 0, -100, 100),
    highlights: clamp(adj.highlights ?? 0, -100, 100),
    shadows: clamp(adj.shadows ?? 0, -100, 100),
    saturation: clamp(adj.saturation ?? 0, -100, 100),
    vibrance: clamp(adj.vibrance ?? 0, -100, 100),
    temperature: clamp(adj.temperature ?? 0, -100, 100),
    tint: clamp(adj.tint ?? 0, -100, 100),
    sharpness: clamp(adj.sharpness ?? 0, 0, 100),
    blur: clamp(adj.blur ?? 0, 0, 100),
    vignette: clamp(adj.vignette ?? 0, 0, 100),
    fade: clamp(adj.fade ?? 0, 0, 100),
  };
}

export function isFullCrop(rect: NormalizedRect): boolean {
  return (
    Math.abs(rect.x) < 0.001 &&
    Math.abs(rect.y) < 0.001 &&
    Math.abs(rect.width - 1) < 0.001 &&
    Math.abs(rect.height - 1) < 0.001
  );
}

export function isDefaultImageEditState(state: ImageEditState): boolean {
  if (state.filterId !== 'none') return false;
  if (state.rotate !== 0) return false;
  if (Math.abs(state.straighten) > 0.01) return false;
  if (state.flipH || state.flipV) return false;
  if (!isFullCrop(state.crop)) return false;
  if (state.cutouts.length > 0) return false;
  if (state.bgRemoval?.enabled || (state.bgRemoval?.strokes.length ?? 0) > 0) return false;
  const a = state.adjustments;
  return (
    a.exposure === 0 &&
    a.brightness === 0 &&
    a.contrast === 0 &&
    a.highlights === 0 &&
    a.shadows === 0 &&
    a.saturation === 0 &&
    a.vibrance === 0 &&
    a.temperature === 0 &&
    a.tint === 0 &&
    a.sharpness === 0 &&
    a.blur === 0 &&
    a.vignette === 0 &&
    a.fade === 0
  );
}

export function rotateRight(current: 0 | 90 | 180 | 270): 0 | 90 | 180 | 270 {
  return (((current + 90) % 360) as 0 | 90 | 180 | 270);
}

export function rotateLeft(current: 0 | 90 | 180 | 270): 0 | 90 | 180 | 270 {
  return (((current + 270) % 360) as 0 | 90 | 180 | 270);
}

export function computeOrientedDimensions(
  srcWidth: number,
  srcHeight: number,
  rotate: 0 | 90 | 180 | 270,
): { width: number; height: number } {
  const w = Math.max(1, Math.round(srcWidth));
  const h = Math.max(1, Math.round(srcHeight));
  return rotate === 90 || rotate === 270 ? { width: h, height: w } : { width: w, height: h };
}

export function computeOutputDimensions(
  srcWidth: number,
  srcHeight: number,
  rotate: 0 | 90 | 180 | 270,
  crop: NormalizedRect,
): { width: number; height: number } {
  const oriented = computeOrientedDimensions(srcWidth, srcHeight, rotate);
  const safe = clampNormalizedRect(crop, 0.005);
  return {
    width: Math.max(1, Math.round(oriented.width * safe.width)),
    height: Math.max(1, Math.round(oriented.height * safe.height)),
  };
}

/**
 * Scales the proxy dimensions down to at most `maxEdge` on the longest side
 * without upscaling small images, preserving aspect ratio.
 */
export function computeProxyDimensions(
  srcWidth: number,
  srcHeight: number,
  maxEdge = 1440,
): { width: number; height: number } {
  const w = Math.max(1, Math.round(srcWidth));
  const h = Math.max(1, Math.round(srcHeight));
  const longest = Math.max(w, h);
  if (longest <= maxEdge) return { width: w, height: h };
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

/**
 * Computes a centered normalized crop rectangle matching the requested pixel aspect
 * ratio inside an oriented image of size `orientedWidth × orientedHeight`.
 */
export function computeCropRectForAspect(
  orientedWidth: number,
  orientedHeight: number,
  ratio: number | null,
): NormalizedRect {
  if (ratio === null || !Number.isFinite(ratio) || ratio <= 0) {
    return FULL_CROP;
  }
  const safeW = Math.max(1, orientedWidth);
  const safeH = Math.max(1, orientedHeight);
  const imgRatio = safeW / safeH;
  if (imgRatio > ratio) {
    const width = clamp(ratio / imgRatio, 0.02, 1);
    return { x: (1 - width) / 2, y: 0, width, height: 1 };
  }
  const height = clamp(imgRatio / ratio, 0.02, 1);
  return { x: 0, y: (1 - height) / 2, width: 1, height };
}

/**
 * Computes updated canvas ImageNode display dimensions after crop/rotation so
 * the image keeps its true visual aspect ratio without distortion.
 */
export function computeDisplayDimensionsForCrop(
  nodeWidth: number,
  nodeHeight: number,
  oldPixelWidth: number,
  oldPixelHeight: number,
  newPixelWidth: number,
  newPixelHeight: number,
): { width: number; height: number } {
  const oldW = Math.max(1, oldPixelWidth);
  const oldH = Math.max(1, oldPixelHeight);
  const newW = Math.max(1, newPixelWidth);
  const newH = Math.max(1, newPixelHeight);
  // If dimensions didn't change, preserve node size exactly.
  if (oldW === newW && oldH === newH) {
    return { width: Math.max(1, nodeWidth), height: Math.max(1, nodeHeight) };
  }
  const scaleX = nodeWidth / oldW;
  const scaleY = nodeHeight / oldH;
  const avgScale = (scaleX + scaleY) / 2;
  return {
    width: Math.max(16, Math.round(newW * avgScale * 100) / 100),
    height: Math.max(16, Math.round(newH * avgScale * 100) / 100),
  };
}

/** Merges user adjustments with the selected filter preset scaled by intensity. */
export function resolveEffectiveAdjustments(state: ImageEditState): {
  readonly adj: ImageAdjustments;
  readonly grayscale: number;
  readonly sepia: number;
  readonly shadowTint: readonly [number, number, number] | null;
  readonly highlightTint: readonly [number, number, number] | null;
  readonly tintMix: number;
} {
  const preset = getFilterPreset(state.filterId);
  const mix = state.filterId === 'none' ? 0 : clamp(state.filterIntensity, 0, 100) / 100;
  const p = preset.adjustments;
  const u = state.adjustments;
  const adj = clampAdjustments({
    exposure: u.exposure + (p.exposure ?? 0) * mix,
    brightness: u.brightness + (p.brightness ?? 0) * mix,
    contrast: u.contrast + (p.contrast ?? 0) * mix,
    highlights: u.highlights + (p.highlights ?? 0) * mix,
    shadows: u.shadows + (p.shadows ?? 0) * mix,
    saturation: u.saturation + (p.saturation ?? 0) * mix,
    vibrance: u.vibrance + (p.vibrance ?? 0) * mix,
    temperature: u.temperature + (p.temperature ?? 0) * mix,
    tint: u.tint + (p.tint ?? 0) * mix,
    sharpness: u.sharpness + (p.sharpness ?? 0) * mix,
    blur: u.blur + (p.blur ?? 0) * mix,
    vignette: u.vignette + (p.vignette ?? 0) * mix,
    fade: u.fade + (p.fade ?? 0) * mix,
  });
  return {
    adj,
    grayscale: (preset.grayscale ?? 0) * mix,
    sepia: (preset.sepia ?? 0) * mix,
    shadowTint: preset.shadowTint ?? null,
    highlightTint: preset.highlightTint ?? null,
    tintMix: (preset.tintMix ?? 0) * mix,
  };
}

/**
 * Single-pass separable box blur (fast O(W*H)) used for the Blur adjustment
 * inside the worker/editor pipeline.
 */
function applyBoxBlur(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
  scratch?: Uint8ClampedArray,
): void {
  const r = Math.floor(radius);
  if (r < 1 || width < 2 || height < 2) return;
  const temp =
    scratch !== undefined && scratch.length === data.length
      ? scratch
      : new Uint8ClampedArray(data.length);
  const div = r * 2 + 1;

  // Horizontal pass
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width * 4;
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let sa = 0;
    for (let k = -r; k <= r; k += 1) {
      const cx = k < 0 ? 0 : k >= width ? width - 1 : k;
      const i = rowOff + cx * 4;
      sr += data[i]!;
      sg += data[i + 1]!;
      sb += data[i + 2]!;
      sa += data[i + 3]!;
    }
    for (let x = 0; x < width; x += 1) {
      const i = rowOff + x * 4;
      temp[i] = sr / div;
      temp[i + 1] = sg / div;
      temp[i + 2] = sb / div;
      temp[i + 3] = sa / div;
      const removeX = x - r < 0 ? 0 : x - r;
      const addX = x + r + 1 >= width ? width - 1 : x + r + 1;
      const ri = rowOff + removeX * 4;
      const ai = rowOff + addX * 4;
      sr += data[ai]! - data[ri]!;
      sg += data[ai + 1]! - data[ri + 1]!;
      sb += data[ai + 2]! - data[ri + 2]!;
      sa += data[ai + 3]! - data[ri + 3]!;
    }
  }

  // Vertical pass
  for (let x = 0; x < width; x += 1) {
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let sa = 0;
    for (let k = -r; k <= r; k += 1) {
      const cy = k < 0 ? 0 : k >= height ? height - 1 : k;
      const i = (cy * width + x) * 4;
      sr += temp[i]!;
      sg += temp[i + 1]!;
      sb += temp[i + 2]!;
      sa += temp[i + 3]!;
    }
    for (let y = 0; y < height; y += 1) {
      const i = (y * width + x) * 4;
      data[i] = sr / div;
      data[i + 1] = sg / div;
      data[i + 2] = sb / div;
      data[i + 3] = sa / div;
      const removeY = y - r < 0 ? 0 : y - r;
      const addY = y + r + 1 >= height ? height - 1 : y + r + 1;
      const ri = (removeY * width + x) * 4;
      const ai = (addY * width + x) * 4;
      sr += temp[ai]! - temp[ri]!;
      sg += temp[ai + 1]! - temp[ri + 1]!;
      sb += temp[ai + 2]! - temp[ri + 2]!;
      sa += temp[ai + 3]! - temp[ri + 3]!;
    }
  }
}

/** Fast 3×3 unsharp-mask convolution for Sharpness. */
function applySharpness(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  amount01: number,
  scratch?: Uint8ClampedArray,
): void {
  if (amount01 <= 0.001 || width < 3 || height < 3) return;
  const copy =
    scratch !== undefined && scratch.length === data.length
      ? scratch
      : new Uint8ClampedArray(data.length);
  copy.set(data);
  const strength = amount01 * 1.4;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = (y * width + x) * 4;
      if (copy[i + 3] === 0) continue;
      const up = i - width * 4;
      const dn = i + width * 4;
      const lt = i - 4;
      const rt = i + 4;
      for (let c = 0; c < 3; c += 1) {
        const center = copy[i + c]!;
        const blur = (copy[up + c]! + copy[dn + c]! + copy[lt + c]! + copy[rt + c]!) * 0.25;
        const out = center + (center - blur) * strength;
        data[i + c] = out < 0 ? 0 : out > 255 ? 255 : out;
      }
    }
  }
}

/**
 * Applies all color, tone, filter, blur, sharpness, vignette, fade, and cutout
 * edits directly onto an RGBA pixel buffer in place.
 * Pure typed-array math — zero DOM dependencies.
 */
export function applyPixelEdits(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  state: ImageEditState,
  options?: {
    readonly applyCutouts?: boolean;
    readonly applyBgRemoval?: boolean;
    readonly scratch?: Uint8ClampedArray;
    readonly externalBgAlpha?: Uint8Array;
  },
): void {
  const hasBgRemoval =
    options?.applyBgRemoval !== false &&
    (state.bgRemoval?.enabled === true || (state.bgRemoval?.strokes.length ?? 0) > 0);

  // Run background removal / manual Erase-Keep strokes BEFORE tone/color/sharpness
  // so ΔE clustering matches true photo pixels even with artistic filters applied.
  if (hasBgRemoval && state.bgRemoval !== undefined) {
    applyBackgroundRemoval(
      data,
      width,
      height,
      state.bgRemoval,
      undefined,
      false,
      options?.externalBgAlpha,
    );
  }

  const { adj, grayscale, sepia, shadowTint, highlightTint, tintMix } =
    resolveEffectiveAdjustments(state);

  const hasBlur = adj.blur > 0.5;
  const hasToneOrColor =
    adj.exposure !== 0 ||
    adj.brightness !== 0 ||
    adj.contrast !== 0 ||
    adj.highlights !== 0 ||
    adj.shadows !== 0 ||
    adj.saturation !== 0 ||
    adj.vibrance !== 0 ||
    adj.temperature !== 0 ||
    adj.tint !== 0 ||
    adj.fade !== 0 ||
    adj.vignette !== 0 ||
    grayscale > 0 ||
    sepia > 0 ||
    tintMix > 0;

  if (hasBlur) {
    const scaleFactor = Math.max(1, Math.max(width, height) / 800);
    const radius = clamp(Math.round((adj.blur / 100) * 10 * scaleFactor), 1, 24);
    applyBoxBlur(data, width, height, radius, options?.scratch);
  }

  if (hasToneOrColor) {
    // Precompute scalar multipliers outside the hot loop
    const exposureMult = Math.pow(2, adj.exposure / 60);
    const brightnessOffset = (adj.brightness / 100) * 90;
    const contrastFactor =
      adj.contrast >= 0
        ? 1 + (adj.contrast / 100) * 1.1
        : 1 + (adj.contrast / 100) * 0.72;
    const highlightsAmt = adj.highlights / 100;
    const shadowsAmt = adj.shadows / 100;
    const satMult = 1 + adj.saturation / 100;
    const vibranceAmt = adj.vibrance / 100;
    const tempR = (adj.temperature / 100) * 42;
    const tempB = -(adj.temperature / 100) * 42;
    const tintG = -(adj.tint / 100) * 32;
    const tintRB = (adj.tint / 100) * 16;
    const fadeLift = (adj.fade / 100) * 42;
    const fadeScale = 1 - (adj.fade / 100) * 0.16;
    const vignetteAmt = adj.vignette / 100;
    const invHalfW = width > 0 ? 2 / width : 0;
    const invHalfH = height > 0 ? 2 / height : 0;

    for (let y = 0; y < height; y += 1) {
      const ny = y * invHalfH - 1;
      const ny2 = ny * ny;
      const rowOff = y * width * 4;
      for (let x = 0; x < width; x += 1) {
        const i = rowOff + x * 4;
        const a = data[i + 3]!;
        if (a === 0) continue;

        let r = data[i]!;
        let g = data[i + 1]!;
        let b = data[i + 2]!;

        // 1. Exposure + Brightness
        r = r * exposureMult + brightnessOffset;
        g = g * exposureMult + brightnessOffset;
        b = b * exposureMult + brightnessOffset;

        // 2. Temperature & Tint
        if (adj.temperature !== 0 || adj.tint !== 0) {
          r += tempR + tintRB;
          g += tintG;
          b += tempB + tintRB;
        }

        // 3. Highlights & Shadows (smooth luminance mask)
        if (shadowsAmt !== 0 || highlightsAmt !== 0) {
          const lum01 = clamp((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255, 0, 1);
          if (shadowsAmt !== 0) {
            const sMask = (1 - lum01) * (1 - lum01);
            const delta = shadowsAmt * 72 * sMask;
            r += delta;
            g += delta;
            b += delta;
          }
          if (highlightsAmt !== 0) {
            const hMask = lum01 * lum01;
            const delta = highlightsAmt * 72 * hMask;
            r += delta;
            g += delta;
            b += delta;
          }
        }

        // 4. Contrast around mid-gray (128)
        if (adj.contrast !== 0) {
          r = (r - 128) * contrastFactor + 128;
          g = (g - 128) * contrastFactor + 128;
          b = (b - 128) * contrastFactor + 128;
        }

        // 5. Saturation & Vibrance
        if (adj.saturation !== 0 || adj.vibrance !== 0) {
          const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          let effSat = satMult;
          if (vibranceAmt !== 0) {
            const maxC = Math.max(r, g, b);
            const minC = Math.min(r, g, b);
            const currSat = maxC > 1 ? clamp((maxC - minC) / 255, 0, 1) : 0;
            effSat *= 1 + vibranceAmt * (1 - currSat);
          }
          r = lum + (r - lum) * effSat;
          g = lum + (g - lum) * effSat;
          b = lum + (b - lum) * effSat;
        }

        // 6. Preset Grayscale / Sepia
        if (grayscale > 0) {
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          r = r + (lum - r) * grayscale;
          g = g + (lum - g) * grayscale;
          b = b + (lum - b) * grayscale;
        }
        if (sepia > 0) {
          const sr = 0.393 * r + 0.769 * g + 0.189 * b;
          const sg = 0.349 * r + 0.686 * g + 0.168 * b;
          const sb = 0.272 * r + 0.534 * g + 0.131 * b;
          r = r + (sr - r) * sepia;
          g = g + (sg - g) * sepia;
          b = b + (sb - b) * sepia;
        }

        // 7. Split-tone tint (shadows / highlights)
        if (tintMix > 0 && (shadowTint !== null || highlightTint !== null)) {
          const lum01 = clamp((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255, 0, 1);
          if (shadowTint !== null) {
            const w = (1 - lum01) * tintMix;
            r = r + (shadowTint[0] - r) * w;
            g = g + (shadowTint[1] - g) * w;
            b = b + (shadowTint[2] - b) * w;
          }
          if (highlightTint !== null) {
            const w = lum01 * tintMix;
            r = r + (highlightTint[0] - r) * w;
            g = g + (highlightTint[1] - g) * w;
            b = b + (highlightTint[2] - b) * w;
          }
        }

        // 8. Matte Fade (lifted blacks)
        if (adj.fade > 0) {
          r = r * fadeScale + fadeLift;
          g = g * fadeScale + fadeLift;
          b = b * fadeScale + fadeLift;
        }

        // 9. Vignette
        if (vignetteAmt > 0) {
          const nx = x * invHalfW - 1;
          const dist2 = nx * nx + ny2;
          const vig = clamp(1 - vignetteAmt * Math.max(0, dist2 - 0.35) * 0.55, 0.15, 1);
          r *= vig;
          g *= vig;
          b *= vig;
        }

        data[i] = r < 0 ? 0 : r > 255 ? 255 : r;
        data[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
        data[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
      }
    }
  }

  if (adj.sharpness > 0.5) {
    applySharpness(data, width, height, adj.sharpness / 100, options?.scratch);
  }

  if (options?.applyCutouts !== false && state.cutouts.length > 0) {
    for (const cut of state.cutouts) {
      const safe = clampNormalizedRect(cut, 0.002);
      const x0 = Math.max(0, Math.floor(safe.x * width));
      const y0 = Math.max(0, Math.floor(safe.y * height));
      const x1 = Math.min(width, Math.ceil((safe.x + safe.width) * width));
      const y1 = Math.min(height, Math.ceil((safe.y + safe.height) * height));
      for (let y = y0; y < y1; y += 1) {
        const rowOff = y * width * 4;
        for (let x = x0; x < x1; x += 1) {
          data[rowOff + x * 4 + 3] = 0;
        }
      }
    }
  }
}

/** Suggests the best lossless/compact output format for the edited image. */
export function resolveOutputFormat(
  originalMime: string,
  state: ImageEditState,
  requested?: ImageOutputFormat,
): { readonly format: ImageOutputFormat; readonly mime: string; readonly ext: string } {
  let format: ImageOutputFormat;
  if (requested !== undefined) {
    format = requested;
  } else if (
    state.bgRemoval?.enabled ||
    (state.bgRemoval?.strokes.length ?? 0) > 0 ||
    state.cutouts.length > 0 ||
    originalMime === 'image/png' ||
    originalMime === 'image/svg+xml'
  ) {
    format = 'png';
  } else if (originalMime === 'image/webp') {
    format = 'webp';
  } else {
    format = 'png';
  }
  const mime =
    format === 'jpeg' ? 'image/jpeg' : format === 'webp' ? 'image/webp' : 'image/png';
  const ext = format === 'jpeg' ? 'jpg' : format;
  return { format, mime, ext };
}

function histogramPercentile(
  hist: Uint32Array,
  total: number,
  fraction: number,
): number {
  if (total <= 0) return 0;
  const target = Math.max(0, Math.min(total - 1, Math.floor(total * fraction)));
  let acc = 0;
  for (let i = 0; i < 256; i += 1) {
    acc += hist[i]!;
    if (acc > target) return i;
  }
  return 255;
}

function cleanInt(value: number, min: number, max: number): number {
  const rounded = Math.round(clamp(value, min, max));
  return rounded === 0 ? 0 : rounded;
}

function simulateToneValue(
  lum: number,
  exposureMult: number,
  shadowsAmt: number,
  highlightsAmt: number,
  brightnessOffset = 0,
): number {
  let v = lum * exposureMult + brightnessOffset;
  const lum01 = clamp(v / 255, 0, 1);
  if (shadowsAmt !== 0) {
    v += shadowsAmt * 72 * (1 - lum01) * (1 - lum01);
  }
  if (highlightsAmt !== 0) {
    v += highlightsAmt * 72 * lum01 * lum01;
  }
  return clamp(v, 0, 255);
}

/**
 * Pure, DOM-free perceptual auto-enhancer calibrated to the exact equations in
 * `applyPixelEdits`. Analyzes opaque pixels only (alpha >= 24) to estimate
 * balanced exposure, highlight recovery, shadow lift, contrast, conservative
 * white balance (neutral-median with Shades-of-Gray p=6 fallback), natural
 * vibrance, and gentle clarity sharpening without over-processing.
 */
export function computeAutoAdjustments(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  alphaMask?: Uint8Array | null,
): ImageAdjustments {
  const pixelCount = width * height;
  if (pixelCount <= 0 || data.length < pixelCount * 4) {
    return DEFAULT_ADJUSTMENTS;
  }

  const MAX_SAMPLES = 25000;
  const stride = Math.max(1, Math.floor(pixelCount / MAX_SAMPLES));

  const lumHist = new Uint32Array(256);
  const neutralRHist = new Uint32Array(256);
  const neutralGHist = new Uint32Array(256);
  const neutralBHist = new Uint32Array(256);
  const satHist = new Uint32Array(101);

  let validCount = 0;
  let clipLowCount = 0;
  let clipHighCount = 0;
  let neutralCount = 0;
  let satCount = 0;
  let satSum = 0;

  // Shades-of-Gray (Minkowski p = 6) fallback accumulators
  let sogR = 0;
  let sogG = 0;
  let sogB = 0;
  let sogCount = 0;

  for (let p = 0; p < pixelCount; p += stride) {
    const i = p * 4;
    const alpha =
      alphaMask !== undefined && alphaMask !== null && p < alphaMask.length
        ? alphaMask[p]!
        : data[i + 3]!;
    if (alpha < 24) continue;

    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const lumBin = lum < 0 ? 0 : lum > 255 ? 255 : Math.round(lum);
    lumHist[lumBin]! += 1;
    validCount += 1;

    if (lum <= 6) clipLowCount += 1;
    if (lum >= 249) clipHighCount += 1;

    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const chroma = maxC > 1 ? (maxC - minC) / maxC : 0;

    if (lum >= 24 && lum <= 240) {
      const sat01 = (maxC - minC) / 255;
      satSum += sat01;
      satHist[Math.round(clamp(sat01 * 100, 0, 100))]! += 1;
      satCount += 1;
    }

    if (lum >= 32 && lum <= 235 && chroma < 0.28) {
      neutralRHist[r]! += 1;
      neutralGHist[g]! += 1;
      neutralBHist[b]! += 1;
      neutralCount += 1;
    }

    if (lum >= 24 && lum <= 244) {
      const rn = r / 255;
      const gn = g / 255;
      const bn = b / 255;
      const r2 = rn * rn;
      const g2 = gn * gn;
      const b2 = bn * bn;
      sogR += r2 * r2 * r2;
      sogG += g2 * g2 * g2;
      sogB += b2 * b2 * b2;
      sogCount += 1;
    }
  }

  if (validCount < 16) {
    return DEFAULT_ADJUSTMENTS;
  }

  const p05 = histogramPercentile(lumHist, validCount, 0.05);
  const p15 = histogramPercentile(lumHist, validCount, 0.15);
  const p50 = histogramPercentile(lumHist, validCount, 0.5);
  const p85 = histogramPercentile(lumHist, validCount, 0.85);
  const p95 = histogramPercentile(lumHist, validCount, 0.95);
  const p99 = histogramPercentile(lumHist, validCount, 0.99);
  const clipLow = clipLowCount / validCount;
  const clipHigh = clipHighCount / validCount;

  // 1. Auto White Balance (conservative neutral-median, Shades-of-Gray fallback)
  let temperature = 0;
  let tint = 0;
  let refR = 0;
  let refG = 0;
  let refB = 0;
  let wbDamp = 0;

  if (neutralCount >= Math.max(12, Math.floor(validCount * 0.04))) {
    refR = histogramPercentile(neutralRHist, neutralCount, 0.5);
    refG = histogramPercentile(neutralGHist, neutralCount, 0.5);
    refB = histogramPercentile(neutralBHist, neutralCount, 0.5);
    wbDamp = 0.48;
  } else if (sogCount >= 16) {
    refR = Math.pow(sogR / sogCount, 1 / 6) * 255;
    refG = Math.pow(sogG / sogCount, 1 / 6) * 255;
    refB = Math.pow(sogB / sogCount, 1 / 6) * 255;
    wbDamp = 0.34;
  }

  if (wbDamp > 0) {
    const rbCast = refR - refB;
    if (Math.abs(rbCast) >= 5) {
      // applyPixelEdits shifts (R - B) by +0.84 * temperature
      temperature = cleanInt((-rbCast / 0.84) * wbDamp, -28, 28);
    }
    const gCast = refG - 0.5 * (refR + refB);
    if (Math.abs(gCast) >= 3.5) {
      // applyPixelEdits shifts (G - 0.5*(R+B)) by -0.48 * tint
      tint = cleanInt((gCast / 0.48) * (wbDamp * 0.92), -22, 22);
    }
  }

  // 2. Exposure (damped + p95/p99 highlight-safe so HDR scenes use shadow lift instead of clipping)
  const currentMid = 0.65 * p50 + 0.35 * (0.5 * (p15 + p85));
  const targetMid = 124;
  let rawExp = 60 * Math.log2(targetMid / Math.max(12, currentMid)) * 0.62;
  if (Math.abs(rawExp) < 3.5) rawExp = 0;
  let exposure = clamp(rawExp, -38, 42);

  if (exposure > 0 && p95 > 40) {
    const guardLum = p99 > 205 ? 0.55 * p95 + 0.45 * p99 : p95;
    const maxSafeMult = Math.max(1, 244 / guardLum);
    const maxSafeExp = 60 * Math.log2(maxSafeMult);
    exposure = Math.min(exposure, Math.max(0, maxSafeExp + 6));
  }
  exposure = cleanInt(exposure, -38, 42);
  const expMult = Math.pow(2, exposure / 60);

  const exp05 = clamp(p05 * expMult, 0, 255);
  const exp15 = clamp(p15 * expMult, 0, 255);
  const exp50 = clamp(p50 * expMult, 0, 255);
  const exp95 = clamp(p95 * expMult, 0, 255);
  const exp99 = clamp(p99 * expMult, 0, 255);

  // 3. Highlights recovery (protects both broad p95 & specular p99 highlights) & gentle lift
  let highlights = 0;
  if (exp95 > 232 || clipHigh > 0.015) {
    const over = Math.max(0, exp95 - 224) / 31;
    highlights = cleanInt(-(over * 40 + clipHigh * 90), -58, 0);
  } else if (exp99 > 238) {
    const overSpec = (exp99 - 232) / 23;
    highlights = cleanInt(-overSpec * 28, -32, 0);
  } else if (exp95 < 200 && exp99 < 224 && exp50 > 65) {
    highlights = cleanInt(((208 - exp95) / 55) * 20, 0, 20);
  }

  // 4. Shadows lift & rich black anchor
  let shadows = 0;
  if (exp05 < 26 || exp15 < 58 || clipLow > 0.02) {
    const d05 = Math.max(0, 32 - exp05) / 32;
    const d15 = Math.max(0, 64 - exp15) / 64;
    shadows = cleanInt(d05 * 28 + d15 * 26 + clipLow * 65, 0, 52);
  } else if (exp05 > 48 && exp15 > 82 && exp50 < 185) {
    shadows = cleanInt(-((exp05 - 40) / 40) * 14, -14, 0);
  }

  const sAmt = shadows / 100;
  const hAmt = highlights / 100;
  const sim05 = simulateToneValue(p05, expMult, sAmt, hAmt);
  const sim50 = simulateToneValue(p50, expMult, sAmt, hAmt);
  const sim95 = simulateToneValue(p95, expMult, sAmt, hAmt);

  // 5. Fine residual brightness trim
  let brightness = 0;
  const resErr = targetMid - sim50;
  if (Math.abs(resErr) > 7) {
    let brOff = clamp(resErr * 0.42, -16, 18);
    if (sim95 + brOff > 246) brOff = Math.min(brOff, Math.max(0, 246 - sim95));
    if (sim05 + brOff < 6) brOff = Math.max(brOff, Math.min(0, 6 - sim05));
    brightness = cleanInt((brOff / 90) * 100, -18, 20);
  }
  const brOffFinal = (brightness / 100) * 90;
  const final05 = simulateToneValue(p05, expMult, sAmt, hAmt, brOffFinal);
  const final95 = simulateToneValue(p95, expMult, sAmt, hAmt, brOffFinal);

  // 6. Adaptive Contrast from effective dynamic range
  let contrast = 0;
  const spread = final95 - final05;
  if (spread < 182) {
    const c = ((192 - spread) / 192) * 44;
    contrast = Math.abs(c) < 3 ? 0 : cleanInt(c, 0, 38);
  } else if (spread > 238 && (clipLow > 0.025 || clipHigh > 0.025)) {
    contrast = cleanInt(-((spread - 234) / 25) * 14, -14, 0);
  }

  // 7. Natural Vibrance (leaves saturation at 0 so vivid tones & skin never clip)
  let vibrance = 0;
  if (satCount >= 16) {
    const meanSat = satSum / satCount;
    const p90Sat = histogramPercentile(satHist, satCount, 0.9) / 100;
    if (p90Sat >= 0.04) {
      if (meanSat < 0.34 && p90Sat < 0.72) {
        const v = ((0.36 - meanSat) / 0.36) * 28 + Math.max(0, 0.65 - p90Sat) * 14;
        vibrance = v < 3 ? 0 : cleanInt(v, 0, 28);
      } else if (meanSat > 0.56 || p90Sat > 0.86) {
        const v = -Math.max((meanSat - 0.56) * 22, (p90Sat - 0.86) * 35);
        vibrance = Math.abs(v) < 3 ? 0 : cleanInt(v, -8, 0);
      }
    }
  }

  // 8. Gentle Clarity Sharpness via Laplacian edge energy
  let sharpness = 0;
  if (width >= 8 && height >= 8) {
    const innerW = width - 2;
    const innerH = height - 2;
    const step = Math.max(1, Math.floor(Math.sqrt((innerW * innerH) / 6400)));
    let lapSum = 0;
    let lapCount = 0;
    for (let y = 1; y < height - 1; y += step) {
      for (let x = 1; x < width - 1; x += step) {
        const idx = y * width + x;
        const a =
          alphaMask !== undefined && alphaMask !== null && idx < alphaMask.length
            ? alphaMask[idx]!
            : data[idx * 4 + 3]!;
        if (a < 24) continue;
        const ci = idx * 4;
        const li = ci - 4;
        const ri = ci + 4;
        const ui = ci - width * 4;
        const di = ci + width * 4;
        const lc = 0.2126 * data[ci]! + 0.7152 * data[ci + 1]! + 0.0722 * data[ci + 2]!;
        const ll = 0.2126 * data[li]! + 0.7152 * data[li + 1]! + 0.0722 * data[li + 2]!;
        const lr = 0.2126 * data[ri]! + 0.7152 * data[ri + 1]! + 0.0722 * data[ri + 2]!;
        const lu = 0.2126 * data[ui]! + 0.7152 * data[ui + 1]! + 0.0722 * data[ui + 2]!;
        const ld = 0.2126 * data[di]! + 0.7152 * data[di + 1]! + 0.0722 * data[di + 2]!;
        lapSum += Math.abs(4 * lc - ll - lr - lu - ld);
        lapCount += 1;
      }
    }
    if (lapCount >= 32) {
      const avgLap = lapSum / lapCount;
      if (avgLap >= 1.5 && avgLap < 20) {
        sharpness = cleanInt((20 - avgLap) * 0.9, 0, 18);
      }
    }
  }

  return {
    exposure,
    brightness,
    contrast,
    highlights,
    shadows,
    saturation: 0,
    vibrance,
    temperature,
    tint,
    sharpness,
    blur: 0,
    vignette: 0,
    fade: 0,
  };
}


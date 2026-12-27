/**
 * Pure, DOM-free, zero-model perceptual background remover.
 * Uses CIE Lab Delta-E color distance, corner-weighted border clustering,
 * edge-aware dual-criteria flood fill (connected) or global color keying,
 * isolated speck cleanup, crisp/soft alpha feathering, edge choke/expand,
 * background color de-fringing, and fast dirty-rect Keep/Erase brush strokes.
 *
 * Runs identically in Node/Vitest tests, Web Workers, and the browser main thread.
 */

export type BgRemovalMode = 'connected' | 'global';

export type BgRemovalEngine = 'smart' | 'color';

export type BgCutoutEffect =
  | 'cutout'
  | 'keep-background'
  | 'mask'
  | 'blur-bg'
  | 'bw-bg'
  | 'sticker';

export type BgPreviewBackdrop = 'checker' | 'dark' | 'light' | 'green';

export interface NormalizedPoint {
  readonly x: number;
  readonly y: number;
}

export interface BgBrushStroke {
  readonly kind: 'keep' | 'erase';
  /** Brush radius normalized against max(width, height). */
  readonly radius: number;
  readonly points: readonly NormalizedPoint[];
}

export interface BgRemovalState {
  readonly enabled: boolean;
  /** 'smart' uses local neural subject segmentation; 'color' uses instant zero-model Lab keying. */
  readonly engine?: BgRemovalEngine;
  readonly mode: BgRemovalMode;
  /** 0..100 perceptual Lab Delta-E similarity tolerance (mapped to ~2..60 ΔE). */
  readonly tolerance: number;
  /** 0..100 soft transition feather band around tolerance edge. */
  readonly softness: number;
  /** -4..4 integer pixel shrink (negative) or expand (positive) of foreground mask. */
  readonly edgeShift: number;
  /** 0..6 pixel feather on alpha edge. */
  readonly feather: number;
  /** 0..100 color de-fringe strength to suppress background halo bleed. */
  readonly defringe: number;
  /** In connected mode, also remove interior islands matching the background seeds. */
  readonly removeInnerHoles: boolean;
  /** Additional user-sampled background points (normalized [0,1]). */
  readonly extraSeeds: readonly NormalizedPoint[];
  /** Manual Keep/Erase refinement brush strokes (normalized [0,1]). */
  readonly strokes: readonly BgBrushStroke[];
  /** Output effect derived from the segmented mask (works for Smart Subject & Color Key). */
  readonly effect?: BgCutoutEffect;
  /** 0..100 blur strength for 'blur-bg' portrait depth mode (default 55). */
  readonly bgBlur?: number;
  /** 2..28 px border thickness for 'sticker' die-cut outline mode (default 12). */
  readonly outlineSize?: number;
  /** Hex border color for 'sticker' outline mode (default '#ffffff'). */
  readonly outlineColor?: string;
}

export const DEFAULT_BG_REMOVAL_STATE: BgRemovalState = {
  enabled: false,
  engine: 'color',
  mode: 'connected',
  tolerance: 24,
  softness: 28,
  edgeShift: 0,
  feather: 0.5,
  defringe: 45,
  removeInnerHoles: false,
  extraSeeds: [],
  strokes: [],
  effect: 'cutout',
  bgBlur: 55,
  outlineSize: 12,
  outlineColor: '#ffffff',
};

export interface PixelDirtyRect {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

export interface BgWorkspaceBuffers {
  width: number;
  height: number;
  labBuf: Float32Array;
  dist2Buf: Float32Array;
  nearestSeed: Uint8Array;
  visited: Uint8Array;
  queue: Int32Array;
  alpha: Uint8Array;
  alphaTemp: Uint8Array;
  seeds: ColorSeed[];
}

export function createBgWorkspaceBuffers(width: number, height: number): BgWorkspaceBuffers {
  const n = Math.max(1, width * height);
  return {
    width,
    height,
    labBuf: new Float32Array(n * 3),
    dist2Buf: new Float32Array(n),
    nearestSeed: new Uint8Array(n),
    visited: new Uint8Array(n),
    queue: new Int32Array(n),
    alpha: new Uint8Array(n),
    alphaTemp: new Uint8Array(n),
    seeds: [],
  };
}

// Precomputed sRGB (0..255) -> linear RGB (0..1) lookup table for hot loops.
const SRGB_TO_LIN = new Float32Array(256);
for (let i = 0; i < 256; i += 1) {
  const c = i / 255;
  SRGB_TO_LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function fLab(t: number): number {
  return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
}

/** Converts sRGB bytes (0..255) into CIE Lab (L: 0..100, a: -128..127, b: -128..127). */
export function rgbToLab(
  r: number,
  g: number,
  b: number,
  out: [number, number, number],
): [number, number, number] {
  const rl = SRGB_TO_LIN[r & 255]!;
  const gl = SRGB_TO_LIN[g & 255]!;
  const bl = SRGB_TO_LIN[b & 255]!;

  // D65 reference white
  const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
  const y = rl * 0.2126729 + gl * 0.7151522 + bl * 0.072175;
  const z = (rl * 0.0193339 + gl * 0.119192 + bl * 0.9503041) / 1.08883;

  const fx = fLab(x);
  const fy = fLab(y);
  const fz = fLab(z);

  out[0] = 116 * fy - 16;
  out[1] = 500 * (fx - fy);
  out[2] = 200 * (fy - fz);
  return out;
}

/** Precomputes a packed CIE Lab buffer (length = width * height * 3) once per geometry. */
export function computeLabBuffer(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  out: Float32Array,
): void {
  const pixelCount = width * height;
  const tmp: [number, number, number] = [0, 0, 0];
  for (let p = 0; p < pixelCount; p += 1) {
    const i = p * 4;
    const o = p * 3;
    if (data[i + 3] === 0) {
      out[o] = 0;
      out[o + 1] = 0;
      out[o + 2] = 0;
      continue;
    }
    rgbToLab(data[i]!, data[i + 1]!, data[i + 2]!, tmp);
    out[o] = tmp[0];
    out[o + 1] = tmp[1];
    out[o + 2] = tmp[2];
  }
}

export interface ColorSeed {
  readonly L: number;
  readonly a: number;
  readonly b: number;
  readonly r: number;
  readonly g: number;
  readonly bv: number;
  readonly count: number;
}

function clampVal(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Samples a noise-resistant 3×3 averaged color around (cx, cy). */
function samplePatch(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  cx: number,
  cy: number,
): { r: number; g: number; bv: number; valid: boolean } {
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let n = 0;
  for (let dy = -1; dy <= 1; dy += 1) {
    const y = clampVal(cy + dy, 0, height - 1);
    for (let dx = -1; dx <= 1; dx += 1) {
      const x = clampVal(cx + dx, 0, width - 1);
      const i = (y * width + x) * 4;
      if ((data[i + 3] ?? 0) < 20) continue;
      sr += data[i]!;
      sg += data[i + 1]!;
      sb += data[i + 2]!;
      n += 1;
    }
  }
  if (n === 0) return { r: 0, g: 0, bv: 0, valid: false };
  return { r: sr / n, g: sg / n, bv: sb / n, valid: true };
}

/**
 * Extracts dominant background color clusters from the outer border of an image,
 * weighting corners higher and bottom-center lower (so portrait torsos touching
 * the bottom edge don't poison background seeds).
 */
export function extractBackgroundSeeds(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  extraSeeds: readonly NormalizedPoint[] = [],
  maxBorderSeeds = 8,
): ColorSeed[] {
  const labTmp: [number, number, number] = [0, 0, 0];
  const clusters: {
    L: number;
    a: number;
    b: number;
    r: number;
    g: number;
    bv: number;
    count: number;
  }[] = [];

  const addRgbSample = (r: number, g: number, bv: number, weight: number) => {
    rgbToLab(r, g, bv, labTmp);
    const L = labTmp[0];
    const a = labTmp[1];
    const b = labTmp[2];

    for (const c of clusters) {
      const dL = L - c.L;
      const da = a - c.a;
      const db = b - c.b;
      // Merge similar colors (ΔE < 10) into one seed cluster
      if (dL * dL * 0.75 + da * da + db * db < 100) {
        const nextCount = c.count + weight;
        c.L = (c.L * c.count + L * weight) / nextCount;
        c.a = (c.a * c.count + a * weight) / nextCount;
        c.b = (c.b * c.count + b * weight) / nextCount;
        c.r = (c.r * c.count + r * weight) / nextCount;
        c.g = (c.g * c.count + g * weight) / nextCount;
        c.bv = (c.bv * c.count + bv * weight) / nextCount;
        c.count = nextCount;
        return;
      }
    }
    clusters.push({ L, a, b, r, g, bv, count: weight });
  };

  const addBorderPos = (x: number, y: number, weight: number) => {
    const cx = clampVal(Math.round(x), 0, width - 1);
    const cy = clampVal(Math.round(y), 0, height - 1);
    const i = (cy * width + cx) * 4;
    if ((data[i + 3] ?? 0) < 24) return;
    addRgbSample(data[i]!, data[i + 1]!, data[i + 2]!, weight);
  };

  // Sample border strips (top, bottom, left, right)
  const stepX = Math.max(1, Math.floor(width / 56));
  const stepY = Math.max(1, Math.floor(height / 56));
  const cornerW = 2.8;
  const sideInset = Math.max(1, Math.min(3, Math.floor(Math.min(width, height) * 0.015)));

  for (let x = 0; x < width; x += stepX) {
    const nx = x / Math.max(1, width - 1);
    const isCorner = nx < 0.14 || nx > 0.86;
    const isBottomCenter = nx > 0.28 && nx < 0.72;
    addBorderPos(x, 0, isCorner ? cornerW : 1.1);
    if (height > 6) addBorderPos(x, sideInset, isCorner ? cornerW * 0.7 : 0.8);
    // Reduce bottom-center weight so shoulders/torsos don't become BG seeds
    addBorderPos(x, height - 1, isCorner ? cornerW : isBottomCenter ? 0.45 : 0.9);
  }
  for (let y = 0; y < height; y += stepY) {
    const ny = y / Math.max(1, height - 1);
    const isCorner = ny < 0.14 || ny > 0.86;
    addBorderPos(0, y, isCorner ? cornerW : 1.1);
    if (width > 6) addBorderPos(sideInset, y, isCorner ? cornerW * 0.65 : 0.7);
    addBorderPos(width - 1, y, isCorner ? cornerW : 1.1);
    if (width > 6) addBorderPos(width - 1 - sideInset, y, isCorner ? cornerW * 0.65 : 0.7);
  }

  clusters.sort((u, v) => v.count - u.count);
  const totalCount = clusters.reduce((s, c) => s + c.count, 0) || 1;
  const result: ColorSeed[] = [];

  for (const c of clusters) {
    if (result.length >= maxBorderSeeds) break;
    // Keep seeds that represent meaningful border presence (>= 6%) or the dominant seed
    if (result.length === 0 || c.count / totalCount >= 0.06) {
      result.push(c);
    }
  }

  // Always add user-sampled points as explicit 3×3 averaged seeds
  for (const pt of extraSeeds) {
    const cx = clampVal(Math.round(pt.x * (width - 1)), 0, width - 1);
    const cy = clampVal(Math.round(pt.y * (height - 1)), 0, height - 1);
    const patch = samplePatch(data, width, height, cx, cy);
    if (!patch.valid) continue;
    rgbToLab(patch.r, patch.g, patch.bv, labTmp);
    result.push({
      L: labTmp[0],
      a: labTmp[1],
      b: labTmp[2],
      r: patch.r,
      g: patch.g,
      bv: patch.bv,
      count: totalCount,
    });
  }

  return result;
}

/**
 * 1-pass separable box blur over a single-channel Uint8 alpha buffer [0..255].
 * Uses caller-supplied `temp` to avoid allocations.
 */
function blurAlphaBuffer(
  alpha: Uint8Array,
  temp: Uint8Array,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.floor(radius);
  if (r < 1 || width < 2 || height < 2) return;
  const div = r * 2 + 1;

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let sum = 0;
    for (let k = -r; k <= r; k += 1) {
      sum += alpha[row + clampVal(k, 0, width - 1)]!;
    }
    for (let x = 0; x < width; x += 1) {
      temp[row + x] = (sum / div) | 0;
      sum +=
        alpha[row + (x + r + 1 >= width ? width - 1 : x + r + 1)]! -
        alpha[row + (x - r < 0 ? 0 : x - r)]!;
    }
  }

  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    for (let k = -r; k <= r; k += 1) {
      sum += temp[clampVal(k, 0, height - 1) * width + x]!;
    }
    for (let y = 0; y < height; y += 1) {
      alpha[y * width + x] = (sum / div) | 0;
      sum +=
        temp[(y + r + 1 >= height ? height - 1 : y + r + 1) * width + x]! -
        temp[(y - r < 0 ? 0 : y - r) * width + x]!;
    }
  }
}

/** Removes isolated 1-pixel opaque noise specks surrounded on all 4 sides by transparent background. */
function cleanupTinySpecks(
  alpha: Uint8Array,
  temp: Uint8Array,
  width: number,
  height: number,
): void {
  if (width < 4 || height < 4) return;
  temp.set(alpha);
  for (let y = 1; y < height - 1; y += 1) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += 1) {
      const idx = row + x;
      if (temp[idx]! < 215) continue;
      if (
        temp[idx - width]! < 25 &&
        temp[idx + width]! < 25 &&
        temp[idx - 1]! < 25 &&
        temp[idx + 1]! < 25
      ) {
        alpha[idx] = 0;
      }
    }
  }
}

/**
 * Fast morphological erode (shift < 0) or dilate (shift > 0) on the alpha mask.
 * Uses separable min/max passes and reuses `temp`.
 */
function shiftAlphaMask(
  alpha: Uint8Array,
  temp: Uint8Array,
  width: number,
  height: number,
  shift: number,
): void {
  const steps = Math.min(4, Math.abs(Math.round(shift)));
  if (steps === 0) return;
  const isDilate = shift > 0;

  for (let s = 0; s < steps; s += 1) {
    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      for (let x = 0; x < width; x += 1) {
        const l = alpha[row + (x > 0 ? x - 1 : 0)]!;
        const c = alpha[row + x]!;
        const r = alpha[row + (x < width - 1 ? x + 1 : width - 1)]!;
        temp[row + x] = isDilate ? Math.max(l, c, r) : Math.min(l, c, r);
      }
    }
    for (let x = 0; x < width; x += 1) {
      for (let y = 0; y < height; y += 1) {
        const u = temp[(y > 0 ? y - 1 : 0) * width + x]!;
        const c = temp[y * width + x]!;
        const d = temp[(y < height - 1 ? y + 1 : height - 1) * width + x]!;
        alpha[y * width + x] = isDilate ? Math.max(u, c, d) : Math.min(u, c, d);
      }
    }
  }
}

/**
 * Paints a single brush dab or segment onto `alpha` in O(brushArea) time.
 * Returns the pixel dirty rect so the UI can blit only the modified rectangle!
 */
export function paintBrushSegmentIntoAlpha(
  alpha: Uint8Array,
  width: number,
  height: number,
  kind: 'keep' | 'erase',
  normRadius: number,
  ptA: NormalizedPoint,
  ptB: NormalizedPoint,
): PixelDirtyRect {
  const maxDim = Math.max(width, height);
  const rad = Math.max(1.5, normRadius * maxDim);
  const softInner = rad * 0.65;
  const outer2 = rad * rad;
  const inner2 = softInner * softInner;
  const invRange = 1 / Math.max(0.001, outer2 - inner2);
  const targetKeep = kind === 'keep';

  const xA = ptA.x * (width - 1);
  const yA = ptA.y * (height - 1);
  const xB = ptB.x * (width - 1);
  const yB = ptB.y * (height - 1);
  const segLen = Math.hypot(xB - xA, yB - yA);
  const samples = Math.max(1, Math.ceil(segLen / Math.max(1, rad * 0.3)));

  let dirtyX0 = width;
  let dirtyY0 = height;
  let dirtyX1 = -1;
  let dirtyY1 = -1;

  for (let k = 0; k <= samples; k += 1) {
    const t = k / samples;
    const cx = xA + (xB - xA) * t;
    const cy = yA + (yB - yA) * t;
    const x0 = Math.max(0, Math.floor(cx - rad));
    const x1 = Math.min(width - 1, Math.ceil(cx + rad));
    const y0 = Math.max(0, Math.floor(cy - rad));
    const y1 = Math.min(height - 1, Math.ceil(cy + rad));

    if (x0 < dirtyX0) dirtyX0 = x0;
    if (y0 < dirtyY0) dirtyY0 = y0;
    if (x1 > dirtyX1) dirtyX1 = x1;
    if (y1 > dirtyY1) dirtyY1 = y1;

    for (let y = y0; y <= y1; y += 1) {
      const dy = y - cy;
      const dy2 = dy * dy;
      const row = y * width;
      for (let x = x0; x <= x1; x += 1) {
        const dx = x - cx;
        const d2 = dx * dx + dy2;
        if (d2 >= outer2) continue;
        const strength = d2 <= inner2 ? 1 : 1 - (d2 - inner2) * invRange;
        const idx = row + x;
        const prevA = alpha[idx]!;
        if (targetKeep) {
          alpha[idx] = Math.round(prevA + (255 - prevA) * strength);
        } else {
          alpha[idx] = Math.round(prevA * (1 - strength));
        }
      }
    }
  }

  if (dirtyX1 < dirtyX0 || dirtyY1 < dirtyY0) {
    return { x0: 0, y0: 0, x1: 0, y1: 0 };
  }
  return { x0: dirtyX0, y0: dirtyY0, x1: dirtyX1, y1: dirtyY1 };
}

/** Paints normalized Keep/Erase brush strokes onto the alpha matte. */
export function applyBrushStrokes(
  alpha: Uint8Array,
  width: number,
  height: number,
  strokes: readonly BgBrushStroke[],
): void {
  if (strokes.length === 0) return;
  for (const stroke of strokes) {
    const pts = stroke.points;
    for (let p = 0; p < pts.length; p += 1) {
      const curr = pts[p]!;
      const prev = p > 0 ? pts[p - 1]! : curr;
      paintBrushSegmentIntoAlpha(alpha, width, height, stroke.kind, stroke.radius, prev, curr);
    }
  }
}

/** Smoothstep curve for crisp, natural anti-aliased transitions. */
function smoothstep01(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

/**
 * Computes the automatic background matte (WITHOUT brush strokes) using reusable buffers.
 * Skips rgbToLab completely when `labAlreadyReady` is true!
 */
export function computeAutoBgMatte(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  state: BgRemovalState,
  buf: BgWorkspaceBuffers,
  labAlreadyReady = false,
): void {
  const pixelCount = width * height;
  if (!state.enabled) {
    buf.seeds = [];
    buf.alpha.fill(255);
    return;
  }

  if (!labAlreadyReady) {
    computeLabBuffer(data, width, height, buf.labBuf);
  }

  const seeds = extractBackgroundSeeds(data, width, height, state.extraSeeds);
  buf.seeds = seeds;
  if (seeds.length === 0) {
    buf.alpha.fill(255);
    return;
  }

  // Map 0..100 UI tolerance to perceptual Lab Delta-E (~2..60 — far more selective & accurate!)
  const tolE = 2 + clampVal(state.tolerance, 0, 100) * 0.58;
  const softBand = Math.max(0.5, clampVal(state.softness, 0, 100) * 0.28);
  const outerE = tolE + softBand;
  const tolE2 = tolE * tolE;
  const outerE2 = outerE * outerE;
  const invSoftBand = 1 / softBand;

  // Step 1: Per-pixel minimum chroma-weighted Lab distance squared to background seeds
  const lab = buf.labBuf;
  const dist2Buf = buf.dist2Buf;
  const nearestSeed = buf.nearestSeed;
  const seedLen = seeds.length;

  for (let p = 0; p < pixelCount; p += 1) {
    const i = p * 4;
    if (data[i + 3] === 0) {
      dist2Buf[p] = 0;
      nearestSeed[p] = 0;
      continue;
    }
    const o = p * 3;
    const L = lab[o]!;
    const a = lab[o + 1]!;
    const b = lab[o + 2]!;

    let bestD2 = Infinity;
    let bestIdx = 0;
    for (let s = 0; s < seedLen; s += 1) {
      const sd = seeds[s]!;
      const dL = L - sd.L;
      const da = a - sd.a;
      const db = b - sd.b;
      // Weight chroma stronger than lightness so cream/beige/skin subjects stay separated from white/gray BGs
      const d2 = dL * dL * 0.82 + da * da * 1.45 + db * db * 1.45;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestIdx = s;
      }
    }
    dist2Buf[p] = bestD2;
    nearestSeed[p] = bestIdx;
  }

  // Step 2: Foreground alpha matte (0 = background, 255 = foreground)
  const alpha = buf.alpha;
  alpha.fill(255);

  if (state.mode === 'global') {
    for (let p = 0; p < pixelCount; p += 1) {
      const d2 = dist2Buf[p]!;
      if (d2 <= tolE2) {
        alpha[p] = 0;
      } else if (d2 < outerE2) {
        const d = Math.sqrt(d2);
        alpha[p] = Math.round(smoothstep01((d - tolE) * invSoftBand) * 255);
      }
    }
  } else {
    // Edge-aware dual-criteria BFS flood fill (sweeps smooth gradients, stops sharply at subject seams!)
    const visited = buf.visited;
    const queue = buf.queue;
    visited.fill(0);
    let head = 0;
    let tail = 0;

    // Always-on edge barrier stops flooding across sharp subject seams even on pale objects
    const edgeBarrier = 7.5 + clampVal(state.tolerance, 0, 100) * 0.14;
    const edgeBarrier2 = edgeBarrier * edgeBarrier;
    const localStepMax = 5.0 + clampVal(state.tolerance, 0, 100) * 0.12;
    const localStepMax2 = localStepMax * localStepMax;

    const seedBorder = (p: number) => {
      if (visited[p] === 1) return;
      if (dist2Buf[p]! <= outerE2 || data[p * 4 + 3] === 0) {
        visited[p] = 1;
        queue[tail++] = p;
      }
    };

    for (let x = 0; x < width; x += 1) {
      seedBorder(x);
      seedBorder((height - 1) * width + x);
    }
    for (let y = 1; y < height - 1; y += 1) {
      seedBorder(y * width);
      seedBorder(y * width + (width - 1));
    }
    for (const pt of state.extraSeeds) {
      const cx = clampVal(Math.round(pt.x * (width - 1)), 0, width - 1);
      const cy = clampVal(Math.round(pt.y * (height - 1)), 0, height - 1);
      const p = cy * width + cx;
      if (visited[p] === 0) {
        visited[p] = 1;
        queue[tail++] = p;
      }
    }

    const tryExpand = (parent: number, next: number) => {
      if (visited[next] === 1) return;
      if (data[next * 4 + 3] === 0) {
        visited[next] = 1;
        queue[tail++] = next;
        return;
      }
      const nd2 = dist2Buf[next]!;
      if (nd2 > outerE2) return;

      const po = parent * 3;
      const no = next * 3;
      const ldL = lab[no]! - lab[po]!;
      const lda = lab[no + 1]! - lab[po + 1]!;
      const ldb = lab[no + 2]! - lab[po + 2]!;
      const localD2 = ldL * ldL * 0.85 + lda * lda * 1.45 + ldb * ldb * 1.45;

      // Reject sharp seam jumps even if target pixel happens to be within global tolerance
      if (nd2 <= tolE2) {
        if (localD2 <= edgeBarrier2) {
          visited[next] = 1;
          queue[tail++] = next;
        }
        return;
      }

      // Soft fringe region requires smooth local continuity against parent pixel
      if (localD2 <= localStepMax2) {
        visited[next] = 1;
        queue[tail++] = next;
      }
    };

    while (head < tail) {
      const p = queue[head++]!;
      const d2 = dist2Buf[p]!;
      if (d2 <= tolE2) {
        alpha[p] = 0;
      } else if (d2 < outerE2) {
        const d = Math.sqrt(d2);
        alpha[p] = Math.round(smoothstep01((d - tolE) * invSoftBand) * 255);
      } else {
        alpha[p] = 255;
      }

      // Don't flood outward from high-opacity foreground fringe pixels
      if (alpha[p]! > 210 && data[p * 4 + 3]! > 0) continue;

      const x = p % width;
      const y = (p - x) / width;
      if (x > 0) tryExpand(p, p - 1);
      if (x < width - 1) tryExpand(p, p + 1);
      if (y > 0) tryExpand(p, p - width);
      if (y < height - 1) tryExpand(p, p + width);
    }

    // Optional interior hole removal (inside letters 'O', handles, rings)
    if (state.removeInnerHoles) {
      const holeTol2 = tolE2 * 0.72;
      for (let p = 0; p < pixelCount; p += 1) {
        if (visited[p] === 1) continue;
        if (dist2Buf[p]! <= holeTol2) {
          alpha[p] = 0;
        }
      }
    }
  }

  // Step 3: Clean isolated 1px noise specks
  cleanupTinySpecks(alpha, buf.alphaTemp, width, height);

  // Step 4: Optional edge choke / expand
  if (state.edgeShift !== 0) {
    shiftAlphaMask(alpha, buf.alphaTemp, width, height, state.edgeShift);
  }

  // Step 5: Soft feather blur on alpha edge (only when feather >= 0.4 so 0 stays razor sharp!)
  if (state.feather >= 0.4) {
    const scale = Math.max(1, Math.max(width, height) / 960);
    const radius = clampVal(Math.round(state.feather * scale), 1, 6);
    blurAlphaBuffer(alpha, buf.alphaTemp, width, height, radius);
  }
}

/**
 * Composites final alpha mask + background color de-fringing onto RGBA `data` in place.
 * Can optionally restrict work to a `dirtyRect` for ultra-fast dirty-rect brush painting!
 */
export function compositeAlphaAndDefringe(
  data: Uint8ClampedArray,
  baseRgba: Uint8ClampedArray,
  width: number,
  height: number,
  alpha: Uint8Array,
  seeds: readonly ColorSeed[],
  nearestSeed: Uint8Array,
  defringe: number,
  dirty?: PixelDirtyRect,
): void {
  const defringeMix = seeds.length > 0 ? clampVal(defringe, 0, 100) / 100 : 0;
  const x0 = dirty ? clampVal(dirty.x0, 0, width - 1) : 0;
  const y0 = dirty ? clampVal(dirty.y0, 0, height - 1) : 0;
  const x1 = dirty ? clampVal(dirty.x1, 0, width - 1) : width - 1;
  const y1 = dirty ? clampVal(dirty.y1, 0, height - 1) : height - 1;

  for (let y = y0; y <= y1; y += 1) {
    const row = y * width;
    for (let x = x0; x <= x1; x += 1) {
      const p = row + x;
      const i = p * 4;
      const origA = baseRgba[i + 3]!;
      if (origA === 0) {
        data[i + 3] = 0;
        continue;
      }
      const maskA = alpha[p]!;
      const outA = Math.round((origA * maskA) / 255);
      const br = baseRgba[i]!;
      const bg = baseRgba[i + 1]!;
      const bb = baseRgba[i + 2]!;
      data[i + 3] = outA;

      if (defringeMix > 0.01 && outA > 14 && outA < 240) {
        const sd = seeds[nearestSeed[p]!]!;
        const a01 = Math.max(0.24, outA / 255);
        const invA = 1 / a01;
        // Unmix background contribution with safe clamping so dark/bright rims don't invert
        const ur = clampVal((br - (1 - a01) * sd.r) * invA, 0, 255);
        const ug = clampVal((bg - (1 - a01) * sd.g) * invA, 0, 255);
        const ub = clampVal((bb - (1 - a01) * sd.bv) * invA, 0, 255);
        const mix = clampVal(defringeMix * (1 - outA / 255) * 1.1, 0, 1);
        data[i] = br + (ur - br) * mix;
        data[i + 1] = bg + (ug - bg) * mix;
        data[i + 2] = bb + (ub - bb) * mix;
      } else {
        data[i] = br;
        data[i + 1] = bg;
        data[i + 2] = bb;
      }
    }
  }
}

/**
 * Refines an external semantic alpha matte (e.g. from local ONNX subject segmentation)
 * with edge shift and optional feather into `buf.alpha`.
 */
export function refineExternalBgMatte(
  externalAlpha: Uint8Array,
  width: number,
  height: number,
  state: BgRemovalState,
  buf: BgWorkspaceBuffers,
): void {
  buf.seeds = [];
  buf.alpha.set(externalAlpha);
  if (state.edgeShift !== 0) {
    shiftAlphaMask(buf.alpha, buf.alphaTemp, width, height, state.edgeShift);
  }
  if (state.feather >= 0.4) {
    const scale = Math.max(1, Math.max(width, height) / 960);
    const radius = clampVal(Math.round(state.feather * scale), 1, 6);
    blurAlphaBuffer(buf.alpha, buf.alphaTemp, width, height, radius);
  }
}

function parseHexRgb(hex: string | undefined): [number, number, number] {
  if (typeof hex !== 'string') return [255, 255, 255];
  const cleaned = hex.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(cleaned)) {
    const r = parseInt(cleaned[0]! + cleaned[0]!, 16);
    const g = parseInt(cleaned[1]! + cleaned[1]!, 16);
    const b = parseInt(cleaned[2]! + cleaned[2]!, 16);
    return [r, g, b];
  }
  if (/^[0-9a-f]{6}$/i.test(cleaned)) {
    const r = parseInt(cleaned.slice(0, 2), 16);
    const g = parseInt(cleaned.slice(2, 4), 16);
    const b = parseInt(cleaned.slice(4, 6), 16);
    return [r, g, b];
  }
  return [255, 255, 255];
}

function blurRgbaCopy(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src.length);
  const tmp = new Uint8ClampedArray(src.length);
  const r = clampVal(Math.round(radius), 1, 28);
  const win = r * 2 + 1;

  // Two separable box-blur passes approximate a smooth Gaussian blur in O(W*H).
  const runH = (inBuf: Uint8ClampedArray, dstBuf: Uint8ClampedArray) => {
    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      for (let k = -r; k <= r; k += 1) {
        const x = clampVal(k, 0, width - 1);
        const idx = (row + x) * 4;
        sr += inBuf[idx]!;
        sg += inBuf[idx + 1]!;
        sb += inBuf[idx + 2]!;
        sa += inBuf[idx + 3]!;
      }
      for (let x = 0; x < width; x += 1) {
        const outIdx = (row + x) * 4;
        dstBuf[outIdx] = Math.round(sr / win);
        dstBuf[outIdx + 1] = Math.round(sg / win);
        dstBuf[outIdx + 2] = Math.round(sb / win);
        dstBuf[outIdx + 3] = Math.round(sa / win);

        const xRem = clampVal(x - r, 0, width - 1);
        const xAdd = clampVal(x + r + 1, 0, width - 1);
        const remIdx = (row + xRem) * 4;
        const addIdx = (row + xAdd) * 4;
        sr += inBuf[addIdx]! - inBuf[remIdx]!;
        sg += inBuf[addIdx + 1]! - inBuf[remIdx + 1]!;
        sb += inBuf[addIdx + 2]! - inBuf[remIdx + 2]!;
        sa += inBuf[addIdx + 3]! - inBuf[remIdx + 3]!;
      }
    }
  };

  const runV = (inBuf: Uint8ClampedArray, dstBuf: Uint8ClampedArray) => {
    for (let x = 0; x < width; x += 1) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      for (let k = -r; k <= r; k += 1) {
        const y = clampVal(k, 0, height - 1);
        const idx = (y * width + x) * 4;
        sr += inBuf[idx]!;
        sg += inBuf[idx + 1]!;
        sb += inBuf[idx + 2]!;
        sa += inBuf[idx + 3]!;
      }
      for (let y = 0; y < height; y += 1) {
        const outIdx = (y * width + x) * 4;
        dstBuf[outIdx] = Math.round(sr / win);
        dstBuf[outIdx + 1] = Math.round(sg / win);
        dstBuf[outIdx + 2] = Math.round(sb / win);
        dstBuf[outIdx + 3] = Math.round(sa / win);

        const yRem = clampVal(y - r, 0, height - 1);
        const yAdd = clampVal(y + r + 1, 0, height - 1);
        const remIdx = (yRem * width + x) * 4;
        const addIdx = (yAdd * width + x) * 4;
        sr += inBuf[addIdx]! - inBuf[remIdx]!;
        sg += inBuf[addIdx + 1]! - inBuf[remIdx + 1]!;
        sb += inBuf[addIdx + 2]! - inBuf[remIdx + 2]!;
        sa += inBuf[addIdx + 3]! - inBuf[remIdx + 3]!;
      }
    }
  };

  runH(src, tmp);
  runV(tmp, out);
  runH(out, tmp);
  runV(tmp, out);
  return out;
}

/**
 * O(W*H) two-pass Chamfer 3x3 distance transform producing a smooth anti-aliased
 * die-cut sticker outline alpha mask expanded by `radiusPx` around foreground pixels.
 */
function buildStickerOutlineAlpha(
  alpha: Uint8Array,
  width: number,
  height: number,
  radiusPx: number,
): Uint8Array {
  const n = width * height;
  const INF = 1e6;
  const dist = new Float32Array(n);
  const DIAG = Math.SQRT2;

  for (let p = 0; p < n; p += 1) {
    dist[p] = alpha[p]! >= 128 ? 0 : INF;
  }

  // Forward pass
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const p = row + x;
      let d = dist[p]!;
      if (d === 0) continue;
      if (x > 0) d = Math.min(d, dist[p - 1]! + 1);
      if (y > 0) {
        d = Math.min(d, dist[p - width]! + 1);
        if (x > 0) d = Math.min(d, dist[p - width - 1]! + DIAG);
        if (x + 1 < width) d = Math.min(d, dist[p - width + 1]! + DIAG);
      }
      dist[p] = d;
    }
  }

  // Backward pass
  for (let y = height - 1; y >= 0; y -= 1) {
    const row = y * width;
    for (let x = width - 1; x >= 0; x -= 1) {
      const p = row + x;
      let d = dist[p]!;
      if (d === 0) continue;
      if (x + 1 < width) d = Math.min(d, dist[p + 1]! + 1);
      if (y + 1 < height) {
        d = Math.min(d, dist[p + width]! + 1);
        if (x + 1 < width) d = Math.min(d, dist[p + width + 1]! + DIAG);
        if (x > 0) d = Math.min(d, dist[p + width - 1]! + DIAG);
      }
      dist[p] = d;
    }
  }

  const out = new Uint8Array(n);
  const outer = radiusPx + 0.75;
  const inner = radiusPx - 0.75;
  const invBand = 1 / (outer - inner);
  for (let p = 0; p < n; p += 1) {
    const d = dist[p]!;
    if (d <= inner) {
      out[p] = 255;
    } else if (d < outer) {
      out[p] = Math.round(smoothstep01((outer - d) * invBand) * 255);
    }
  }
  return out;
}

/**
 * Composites any cutout effect derived from the segmented foreground alpha matte:
 * - 'cutout': transparent background (default, with optional color de-fringe)
 * - 'keep-background': inverted matte (removes subject, keeps background sharp)
 * - 'mask': white foreground silhouette on transparent background
 * - 'blur-bg': portrait depth blur (sharp subject over blurred background)
 * - 'bw-bg': color pop (color subject over grayscale background)
 * - 'sticker': die-cut subject with anti-aliased colored outline border
 */
export function compositeCutoutEffect(
  data: Uint8ClampedArray,
  base: Uint8ClampedArray,
  width: number,
  height: number,
  alpha: Uint8Array,
  seeds: readonly ColorSeed[],
  nearestSeed: Uint8Array,
  state: BgRemovalState,
): void {
  const effect: BgCutoutEffect = state.enabled ? (state.effect ?? 'cutout') : 'cutout';
  const defringeAmt = state.enabled && seeds.length > 0 ? state.defringe : 0;
  const n = width * height;

  if (effect === 'cutout') {
    compositeAlphaAndDefringe(data, base, width, height, alpha, seeds, nearestSeed, defringeAmt);
    return;
  }

  if (effect === 'keep-background') {
    const inverted = new Uint8Array(n);
    for (let p = 0; p < n; p += 1) {
      inverted[p] = 255 - alpha[p]!;
    }
    compositeAlphaAndDefringe(data, base, width, height, inverted, [], nearestSeed, 0);
    return;
  }

  if (effect === 'mask') {
    for (let p = 0; p < n; p += 1) {
      const i = p * 4;
      const baseA = base[i + 3]!;
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = Math.round((baseA * alpha[p]!) / 255);
    }
    return;
  }

  if (effect === 'bw-bg') {
    for (let p = 0; p < n; p += 1) {
      const i = p * 4;
      const r = base[i]!;
      const g = base[i + 1]!;
      const b = base[i + 2]!;
      const gray = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const t = alpha[p]! / 255;
      data[i] = Math.round(gray + (r - gray) * t);
      data[i + 1] = Math.round(gray + (g - gray) * t);
      data[i + 2] = Math.round(gray + (b - gray) * t);
      data[i + 3] = base[i + 3]!;
    }
    return;
  }

  if (effect === 'blur-bg') {
    const strength = clampVal(state.bgBlur ?? 55, 0, 100);
    if (strength <= 0.5) {
      data.set(base);
      return;
    }
    const scaleFactor = Math.max(1, Math.max(width, height) / 800);
    const radius = clampVal(Math.round((strength / 100) * 14 * scaleFactor), 1, 28);
    const blurred = blurRgbaCopy(base, width, height, radius);
    for (let p = 0; p < n; p += 1) {
      const i = p * 4;
      const t = alpha[p]! / 255;
      data[i] = Math.round(blurred[i]! + (base[i]! - blurred[i]!) * t);
      data[i + 1] = Math.round(blurred[i + 1]! + (base[i + 1]! - blurred[i + 1]!) * t);
      data[i + 2] = Math.round(blurred[i + 2]! + (base[i + 2]! - blurred[i + 2]!) * t);
      data[i + 3] = base[i + 3]!;
    }
    return;
  }

  // 'sticker': anti-aliased colored die-cut border behind foreground subject
  const sizePx = clampVal(state.outlineSize ?? 12, 1, 48);
  const scaleFactor = Math.max(0.5, Math.max(width, height) / 960);
  const scaledRadius = Math.max(1.5, Math.min(48, sizePx * scaleFactor));
  const [or, og, ob] = parseHexRgb(state.outlineColor);
  const outlineAlpha = buildStickerOutlineAlpha(alpha, width, height, scaledRadius);

  // First prepare de-fringed foreground into a clean copy when needed
  let fgBuf: Uint8ClampedArray = base;
  if (defringeAmt > 0) {
    fgBuf = new Uint8ClampedArray(base.length);
    compositeAlphaAndDefringe(fgBuf, base, width, height, alpha, seeds, nearestSeed, defringeAmt);
  }

  for (let p = 0; p < n; p += 1) {
    const i = p * 4;
    const baseA = base[i + 3]! / 255;
    const fgA = (alpha[p]! / 255) * baseA;
    const bgA = outlineAlpha[p]! / 255;
    const outA = fgA + bgA * (1 - fgA);
    if (outA <= 1e-4) {
      data[i] = 0;
      data[i + 1] = 0;
      data[i + 2] = 0;
      data[i + 3] = 0;
      continue;
    }
    const fr = fgBuf[i]!;
    const fg = fgBuf[i + 1]!;
    const fb = fgBuf[i + 2]!;
    data[i] = Math.round((fr * fgA + or * bgA * (1 - fgA)) / outA);
    data[i + 1] = Math.round((fg * fgA + og * bgA * (1 - fgA)) / outA);
    data[i + 2] = Math.round((fb * fgA + ob * bgA * (1 - fgA)) / outA);
    data[i + 3] = Math.round(outA * 255);
  }
}

/**
 * Applies zero-model perceptual background removal OR refines an external semantic
 * matte, AND/OR applies manual Keep/Erase strokes and cutout effects onto an RGBA buffer in place.
 */
export function applyBackgroundRemoval(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  state: BgRemovalState,
  existingBuf?: BgWorkspaceBuffers,
  labAlreadyReady = false,
  externalAlpha?: Uint8Array,
): void {
  const hasAuto = state.enabled;
  const hasStrokes = state.strokes.length > 0;
  if ((!hasAuto && !hasStrokes) || width < 2 || height < 2) return;

  const buf =
    existingBuf && existingBuf.width === width && existingBuf.height === height
      ? existingBuf
      : createBgWorkspaceBuffers(width, height);

  if (hasAuto && externalAlpha !== undefined && externalAlpha.length === width * height) {
    refineExternalBgMatte(externalAlpha, width, height, state, buf);
  } else if (hasAuto && state.engine !== 'smart') {
    computeAutoBgMatte(data, width, height, state, buf, labAlreadyReady);
  } else if (hasAuto && externalAlpha === undefined) {
    // Smart mode requested without a computed mask yet: keep full alpha safely
    // instead of running destructive color keying on complex portraits.
    buf.seeds = [];
    buf.alpha.fill(255);
  } else {
    buf.seeds = [];
    buf.alpha.fill(255);
  }

  if (hasStrokes) {
    applyBrushStrokes(buf.alpha, width, height, state.strokes);
  }

  const effect: BgCutoutEffect = state.enabled ? (state.effect ?? 'cutout') : 'cutout';
  const needsCopy =
    effect !== 'cutout' || (buf.seeds.length > 0 && state.defringe > 0);
  const baseCopy = needsCopy ? new Uint8ClampedArray(data) : data;
  compositeCutoutEffect(
    data,
    baseCopy,
    width,
    height,
    buf.alpha,
    buf.seeds,
    buf.nearestSeed,
    state,
  );
}

/** Computes a lightweight 64-bin RGB + Luminance histogram sampled with stride for 60fps UI. */
export interface ImageHistogram {
  readonly r: Uint32Array;
  readonly g: Uint32Array;
  readonly b: Uint32Array;
  readonly l: Uint32Array;
  readonly maxVal: number;
}

export function computeImageHistogram(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  bins = 64,
): ImageHistogram {
  const r = new Uint32Array(bins);
  const g = new Uint32Array(bins);
  const b = new Uint32Array(bins);
  const l = new Uint32Array(bins);
  const total = width * height;
  const stride = Math.max(1, Math.floor(total / 20000));
  const scale = (bins - 1) / 255;

  for (let p = 0; p < total; p += stride) {
    const i = p * 4;
    if ((data[i + 3] ?? 0) < 16) continue;
    const rv = data[i]!;
    const gv = data[i + 1]!;
    const bv = data[i + 2]!;
    const lv = (rv * 54 + gv * 183 + bv * 19) >> 8;
    r[Math.round(rv * scale)]! += 1;
    g[Math.round(gv * scale)]! += 1;
    b[Math.round(bv * scale)]! += 1;
    l[Math.round(lv * scale)]! += 1;
  }

  let maxVal = 1;
  for (let k = 1; k < bins - 1; k += 1) {
    if (r[k]! > maxVal) maxVal = r[k]!;
    if (g[k]! > maxVal) maxVal = g[k]!;
    if (b[k]! > maxVal) maxVal = b[k]!;
    if (l[k]! > maxVal) maxVal = l[k]!;
  }
  return { r, g, b, l, maxVal };
}

export interface ArtboardPreviewRect {
  readonly width: number;
  readonly height: number;
}

export function aspectLabel(width: number, height: number): string {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return '—';
  }
  const gcd = (left: number, right: number): number => {
    let a = left;
    let b = right;
    while (b !== 0) {
      const next = a % b;
      a = b;
      b = next;
    }
    return a;
  };
  const divisor = gcd(width, height);
  const w = width / divisor;
  const h = height / divisor;
  if (w > 48 || h > 48) {
    const ratio = width / height;
    return ratio >= 1 ? `${ratio.toFixed(2)}:1` : `1:${(1 / ratio).toFixed(2)}`;
  }
  return `${w}:${h}`;
}

export function orientationLabel(width: number, height: number): 'Landscape' | 'Portrait' | 'Square' {
  if (width === height) return 'Square';
  return width > height ? 'Landscape' : 'Portrait';
}

export function megapixelsLabel(width: number, height: number): string {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return '—';
  const mp = (width * height) / 1_000_000;
  return mp >= 1 ? `${mp.toFixed(2)} MP` : `${Math.round((width * height) / 1_000)}K px`;
}

/**
 * Fits an artboard proportionally inside the preview stage bounds while applying
 * a gentle logarithmic magnitude cue so 4K/XL frames subtly read larger than
 * standard frames without ever breaking true aspect ratios.
 */
export function computeArtboardPreviewRect(
  artboardWidth: number,
  artboardHeight: number,
  stageMaxWidth = 246,
  stageMaxHeight = 174,
  minSidePx = 18,
): ArtboardPreviewRect {
  if (
    !Number.isFinite(artboardWidth) ||
    !Number.isFinite(artboardHeight) ||
    artboardWidth <= 0 ||
    artboardHeight <= 0
  ) {
    return { width: 160, height: 100 };
  }

  const fitScale = Math.min(stageMaxWidth / artboardWidth, stageMaxHeight / artboardHeight);
  const longestSide = Math.max(artboardWidth, artboardHeight);
  const norm = Math.log2(Math.max(longestSide, 200) / 200) / Math.log2(3840 / 200);
  const magnitudeScale = Math.min(1, Math.max(0.6, 0.6 + 0.4 * norm));
  const scale = fitScale * magnitudeScale;

  return {
    width: Math.max(minSidePx, Math.round(artboardWidth * scale)),
    height: Math.max(minSidePx, Math.round(artboardHeight * scale)),
  };
}

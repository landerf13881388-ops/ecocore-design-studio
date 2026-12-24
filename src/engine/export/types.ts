/** What region of the document an export covers. */
export type ExportScope = 'selection' | 'artboard' | 'all-artboards';

/** Output container format. Raster formats render through the engine painter. */
export type ExportFormat = 'png' | 'jpeg' | 'svg' | 'pdf';

export interface ExportSettings {
  readonly scope: ExportScope;
  readonly format: ExportFormat;
  /** Raster multiplier over document units; SVG width/height follow it too. */
  readonly scale: number;
  /** JPEG quality, 0..1. Ignored by the other formats. */
  readonly quality: number;
  /** PNG only: keep an alpha channel instead of painting the background. */
  readonly transparent: boolean;
  /** User-editable base name without extension. */
  readonly fileName: string;
}

export interface ExportPayload {
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly fileName: string;
}

export const EXPORT_FORMAT_INFO: Readonly<
  Record<ExportFormat, { readonly label: string; readonly extension: string; readonly mime: string }>
> = Object.freeze({
  png: { label: 'PNG', extension: 'png', mime: 'image/png' },
  jpeg: { label: 'JPG', extension: 'jpg', mime: 'image/jpeg' },
  svg: { label: 'SVG', extension: 'svg', mime: 'image/svg+xml' },
  pdf: { label: 'PDF', extension: 'pdf', mime: 'application/pdf' },
});

/** Hard ceiling per output side; WebView2 canvases fail quietly past ~16k. */
export const MAX_EXPORT_SIDE_PX = 12000;

/**
 * Clamps a requested raster size to the canvas-safe ceiling, preserving
 * aspect ratio. Returns the scale actually achievable.
 */
export interface ExportBounds {
  readonly x?: number;
  readonly y?: number;
  readonly width: number;
  readonly height: number;
}

export function clampExportScale(bounds: ExportBounds, scale: number): number {
  const width = bounds.width * scale;
  const height = bounds.height * scale;
  if (width <= MAX_EXPORT_SIDE_PX && height <= MAX_EXPORT_SIDE_PX) return scale;
  const limiting = Math.max(width, height);
  const factor = limiting > 0 ? MAX_EXPORT_SIDE_PX / limiting : 1;
  return Math.max(0.01, scale * factor);
}

/** Device-pixel output size for a bounds/scale pair, after clamping. */
export function exportPixelSize(
  bounds: ExportBounds,
  scale: number,
): { readonly width: number; readonly height: number; readonly scale: number } {
  const effective = clampExportScale(bounds, scale);
  return {
    width: Math.max(1, Math.round(bounds.width * effective)),
    height: Math.max(1, Math.round(bounds.height * effective)),
    scale: effective,
  };
}

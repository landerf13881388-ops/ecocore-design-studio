import type { Rect } from '../math/rect';
import type { NodeMap } from '../scene/scene';
import type { NodeId } from '../scene/ids';
import type { VariableMap } from '../document/variables';
import { renderDocument } from '../render/painter';
import { exportPixelSize } from './types';
import type { ResolvedExportRegion } from './bounds';

/**
 * Renders an export region into an offscreen canvas through the exact same
 * painter the editor uses, so exported pixels match on-screen pixels. The
 * "camera" is simply the region bounds at the requested scale.
 */
export interface RasterRenderParams {
  readonly nodes: NodeMap;
  readonly rootId: NodeId;
  readonly region: ResolvedExportRegion;
  readonly scale: number;
  /** Painted under transparent=false (PNG/JPEG); transparent keeps alpha. */
  readonly transparent: boolean;
  readonly background: string;
  readonly variables?: VariableMap | undefined;
  readonly resolveImageSource?: ((assetId: string) => string | null) | undefined;
  /** Pinged when a lazy image becomes ready mid-render; callers repaint. */
  readonly onAssetChange?: (() => void) | undefined;
  /**
   * v52.20: opts the render into the editor's progressive image contract
   * (thumb serving, placeholder-while-decoding, bounded surface builds).
   * Exports stay non-progressive (undefined = sharp full-res contract); the
   * Start Center capture opts in — a ≤640px-wide JPEG has no use for a
   * full-resolution decode stampede, and progressive thumbs make the capture
   * correct even while big images are still decoding.
   */
  readonly progressiveImageSurfaces?: boolean | undefined;
}

export function renderExportToCanvas(params: RasterRenderParams): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const { nodes, rootId, region, scale } = params;
  const size = exportPixelSize(region.bounds, scale);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  if (ctx === null) return null;

  const bounds: Rect = region.bounds;
  renderDocument(ctx, nodes, rootId, {
    camera: { x: bounds.x, y: bounds.y, zoom: size.scale },
    // The viewport must live in the same unit space as the canvas backing
    // store — device pixels here (pixelRatio 1), exactly like the editor
    // passes CSS pixels. With the old scene-unit viewport the draw list
    // derived the visible world as viewport/zoom, i.e. `bounds/scale`, so at
    // @2x only the top-left quarter of the output painted, @4x left only the
    // board fill: content silently vanished as the scale rose.
    viewport: { width: size.width, height: size.height },
    pixelRatio: 1,
    // Export renders the whole output region; nothing may be culled (same
    // contract as the SVG exporter — see the draw list's `cull` docs).
    cull: false,
    // A fully transparent fill is a no-op, so `transparent` keeps the alpha.
    background: params.transparent ? 'rgba(0,0,0,0)' : params.background,
    showGrid: false,
    artboards: region.artboards,
    exportArtboards: region.scope !== 'selection',
    includeRoots: region.includeRoots,
    variables: params.variables,
    resolveImageSource: params.resolveImageSource,
    onAssetChange: params.onAssetChange,
    progressiveImageSurfaces: params.progressiveImageSurfaces === true ? true : undefined,
  });
  return canvas;
}

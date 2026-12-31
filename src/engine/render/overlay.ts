import type { CreateShape } from '../input/create';
import type { CornerIndex } from '../input/corner';
import {
  CORNER_RADIUS_HANDLE_RADIUS_PX,
  cornerHandleCount,
  cornerRadiusHandleWorldPosition,
} from '../input/corner';
import {
  LINE_ENDPOINTS,
  LINE_ENDPOINT_RADIUS_PX,
  lineEndpointWorldPositions,
} from '../input/linehandles';
import { pathHandlePositions } from '../input/path';
import { multiHandlePositions } from '../input/multiresize';
import type { SmartGuide } from '../input/snap';
import {
  obbCorners,
  obbHandlePositions,
  obbRotateHandlePosition,
  type OrientedBox,
} from '../input/obb';
import {
  HANDLE_VISUAL_PX,
  handleWorldPositions,
  RESIZE_HANDLES,
  visibleResizeHandles,
  worldRotation,
} from '../input/resize';
import {
  commonRotateHandlePosition,
  ROTATE_HANDLE_RADIUS_PX,
  rotateHandleWorldPosition,
} from '../input/rotate';
import type { Rect } from '../math/rect';
import type { Vec2 } from '../math/vec2';
import type { PathPoint } from '../scene/node';
import { applyToPoint, type Matrix } from '../math/matrix';
import {
  autoLayoutOverflowInfo,
  childLayoutBounds,
  effectiveGridColumns,
  effectivePadding,
} from '../layout/autolayout';
import { computeAutoLayoutHandles } from '../layout/handles';
import type { VariableMap } from '../document/variables';
import type { NodeId } from '../scene/ids';
import { isAutoLayoutFrame } from '../scene/node';
import type { NodeMap } from '../scene/scene';
import { descendantsOf, worldBoundsOfMany, worldMatrix } from '../scene/scene';
import { pathSegments } from '../scene/path';
import { isPathShapeKind, isShapeKind, shapeContours } from '../scene/shapes';
import { buildCanvasFontSpec, layoutText } from '../text/engine';
import { cameraMatrix, visibleWorldRect, worldToScreen, type Camera } from '../viewport/camera';
import { applyMatrix } from './painter';
import {
  collectPrototypeConnections,
  computeConnectionGeometry,
  flowBadgeWorldRect,
  listVariantSets,
  owningVariantSet,
  PROTOTYPE_HANDLE_RADIUS_PX,
  prototypeHandleWorldPosition,
  type PrototypeFlowMap,
  type PrototypeTrigger,
} from '../prototype/prototype';

/** Below this on-screen band width a line is too thin to outline, so the
 * highlight rides the centreline instead. Screen pixels. */
export const LINE_OUTLINE_MIN_PX = 6;

/**
 * Where a line's selection highlight runs, as offsets down the band — pure,
 * so the rule is testable without a canvas.
 *
 * A thick line keeps its own colour when selected: the highlight draws one
 * hairline along each edge of the ink instead of painting over it. A band
 * thin enough to read as a line (at any zoom) gets a single centreline
 * highlight, since two edges would collapse into a smear.
 */
export function lineHighlightOffsets(
  band: { readonly height: number },
  zoom: number,
): readonly number[] {
  if (band.height * zoom < LINE_OUTLINE_MIN_PX) return [band.height / 2];
  return [0, band.height];
}

export interface OverlayColors {
  readonly selection: string;
  readonly hover: string;
  readonly marqueeFill: string;
}

export const DEFAULT_OVERLAY_COLORS: OverlayColors = {
  selection: '#4C8DFF',
  hover: 'rgba(76, 141, 255, 0.55)',
  marqueeFill: 'rgba(76, 141, 255, 0.08)',
};

/** Whether a fixed text frame has more wrapped lines than its box can show. */
export function textNeedsOverflowIndicator(
  node: NodeMap[NodeId] | undefined,
  measure: (text: string) => number,
): boolean {
  if (node?.type !== 'text' || node.autoSize !== 'fixed') return false;
  const laid = layoutText({
    text: node.text,
    fontSize: node.fontSize,
    lineHeight: node.lineHeight,
    autoSize: 'fixed',
    boxSize: node.size,
    measure,
    letterSpacing: node.letterSpacing,
    paragraphSpacing: node.paragraphSpacing,
    textTransform: node.textTransform,
    verticalAlign: node.verticalAlign,
    verticalTrim: node.verticalTrim,
    textDirection: node.textDirection,
  });
  return laid.contentHeight > node.size.height + 1e-6;
}

/** Paints a small, screen-sized warning badge at a selected fixed text frame. */
export function paintTextOverflowIndicator(
  ctx: CanvasRenderingContext2D,
  nodes: NodeMap,
  id: NodeId,
  camera: Camera,
  colors: OverlayColors = DEFAULT_OVERLAY_COLORS,
): void {
  const node = nodes[id];
  const measureText = (ctx as unknown as { measureText?: (text: string) => { width: number } }).measureText;
  if (node?.type !== 'text' || measureText === undefined) return;
  ctx.save();
  ctx.font = buildCanvasFontSpec({
    fontStyle: node.fontStyle,
    fontWeight: node.fontWeight,
    fontSize: node.fontSize,
    fontFamily: node.fontFamily,
  });
  if (!textNeedsOverflowIndicator(node, (text) => measureText.call(ctx, text).width)) {
    ctx.restore();
    return;
  }
  applyMatrix(ctx, worldMatrix(nodes, id));
  const pixel = 1 / camera.zoom;
  const inset = 2 * pixel;
  const badge = 11 * pixel;
  const left = Math.max(0, node.size.width - badge - inset);
  const bottom = Math.max(badge + inset, node.size.height - inset);
  ctx.beginPath();
  ctx.moveTo(left, bottom);
  ctx.lineTo(left + badge, bottom);
  ctx.lineTo(left + badge, bottom - badge);
  ctx.closePath();
  ctx.fillStyle = '#F6B73C';
  ctx.fill();
  ctx.strokeStyle = '#14161C';
  ctx.lineWidth = pixel;
  ctx.stroke();
  ctx.fillStyle = '#14161C';
  ctx.font = `${8 * pixel}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('!', left + badge * 0.67, bottom - badge * 0.34);
  ctx.restore();
}

/** Paints the current artboard drop target without changing document data. */
export function paintArtboardDropTarget(
  ctx: CanvasRenderingContext2D,
  nodes: NodeMap,
  id: NodeId | null,
  camera: Camera,
): void {
  if (id === null) return;
  const node = nodes[id];
  if (node?.type !== 'frame') return;
  ctx.save();
  applyMatrix(ctx, cameraMatrix(camera));
  applyMatrix(ctx, worldMatrix(nodes, id));
  const pixel = 1 / camera.zoom;
  ctx.fillStyle = 'rgba(76, 141, 255, 0.08)';
  ctx.strokeStyle = 'rgba(76, 141, 255, 0.95)';
  ctx.lineWidth = 2 * pixel;
  ctx.setLineDash([6 * pixel, 4 * pixel]);
  ctx.beginPath();
  ctx.rect(0, 0, node.size.width, node.size.height);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/**
 * Cheap world-space AABB test against the visible rect. The world matrix
 * computed here is returned so the caller can hand it to the stroking path
 * instead of recomputing the ancestor chain. The AABB itself is returned so
 * callers can union many nodes in one pass (v46).
 */
function worldAabbIntersects(
  nodes: NodeMap,
  id: NodeId,
  view: Rect | null,
): { intersects: boolean; matrix: Matrix; aabb: Rect } | null {
  const node = nodes[id];
  if (node === undefined) return null;
  const matrix = worldMatrix(nodes, id);
  const { width, height } = node.size;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const corners = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: 0, y: height },
    { x: width, y: height },
  ];
  for (const corner of corners) {
    const point = applyToPoint(matrix, corner);
    if (point.x < minX) minX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.x > maxX) maxX = point.x;
    if (point.y > maxY) maxY = point.y;
  }
  const aabb = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  return {
    intersects:
      view === null ||
      (maxX >= view.x &&
        minX <= view.x + view.width &&
        maxY >= view.y &&
        minY <= view.y + view.height),
    matrix,
    aabb,
  };
}

/**
 * v46: above this selection size the per-node outline loop is replaced by ONE
 * union box. Hundreds of selected layers used to pay one stroke (plus its own
 * world-matrix walk and text-overflow probe) per layer per frame — pure noise,
 * visually and numerically, at collation scale. The union box matches what
 * other editors show for a big multi-select and hugs the same bounds the
 * stage's multi resize handles already frame.
 */
const SELECTION_UNION_BOX_LIMIT = 40;

/**
 * Paints hover and selection outlines on top of the scene, in world space under
 * the camera transform. Strokes are counter-scaled by the zoom so they stay a
 * constant screen width at any zoom level.
 *
 * `viewSize` (the live canvas viewport in CSS px) enables per-node culling:
 * a 690-layer selection used to stroke 690 outlines every frame even though
 * most sat far outside the viewport. Off-screen outlines are skipped; the
 * on-screen result is unchanged. Without a viewSize nothing is culled (the
 * export path and older callers keep painting every outline).
 */
export function paintOverlays(
  ctx: CanvasRenderingContext2D,
  nodes: NodeMap,
  selection: readonly NodeId[],
  hoverId: NodeId | null,
  camera: Camera,
  colors: OverlayColors = DEFAULT_OVERLAY_COLORS,
  viewSize?: { readonly width: number; readonly height: number },
): void {
  if (selection.length === 0 && hoverId === null) return;
  ctx.save();
  applyMatrix(ctx, cameraMatrix(camera));
  const pixel = 1 / camera.zoom;
  const view = viewSize === undefined ? null : visibleWorldRect(camera, viewSize);
  if (hoverId !== null && !selection.includes(hoverId)) {
    strokeNode(ctx, nodes, hoverId, colors.hover, pixel, camera.zoom);
  }
  if (selection.length > SELECTION_UNION_BOX_LIMIT) {
    // v46: one union box instead of N outlines (see SELECTION_UNION_BOX_LIMIT).
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let anyVisible = false;
    for (const id of selection) {
      const probe = worldAabbIntersects(nodes, id, view);
      if (probe === null) continue;
      if (probe.aabb.x < minX) minX = probe.aabb.x;
      if (probe.aabb.y < minY) minY = probe.aabb.y;
      if (probe.aabb.x + probe.aabb.width > maxX) maxX = probe.aabb.x + probe.aabb.width;
      if (probe.aabb.y + probe.aabb.height > maxY) maxY = probe.aabb.y + probe.aabb.height;
      if (probe.intersects) anyVisible = true;
    }
    if (!anyVisible || minX > maxX || minY > maxY) {
      ctx.restore();
      return;
    }
    ctx.beginPath();
    ctx.rect(minX, minY, maxX - minX, maxY - minY);
    ctx.strokeStyle = colors.selection;
    ctx.lineWidth = 1.5 * pixel;
    ctx.stroke();
    ctx.restore();
    return;
  }
  for (const id of selection) {
    if (view !== null) {
      const probe = worldAabbIntersects(nodes, id, view);
      if (probe === null) continue;
      if (!probe.intersects) continue;
      strokeNode(ctx, nodes, id, colors.selection, 1.5 * pixel, camera.zoom, probe.matrix);
    } else {
      strokeNode(ctx, nodes, id, colors.selection, 1.5 * pixel, camera.zoom);
    }
    paintTextOverflowIndicator(ctx, nodes, id, camera, colors);
  }
  ctx.restore();
}

/** Figma-style smart-guide red: lines, marker dots, chips and highlights. */
export const SMART_GUIDE_RED = '#FF3B30';

/**
 * Snaps a screen coordinate onto the centre of a device pixel so a 1px stroke
 * paints crisp instead of smearing across two neighbouring pixels.
 */
export function crispScreen(value: number): number {
  return Number.isFinite(value) ? Math.round(value - 0.5) + 0.5 : value;
}

/** Screen-space chip size for a short measurement label. */
export function chipSize(text: string): { readonly width: number; readonly height: number } {
  return { width: Math.max(26, text.length * 6.6 + 12), height: 17 };
}

/**
 * Unique ids of the objects a set of guides snapped to. Every non-preview
 * guide contributes its source(s): a merged alignment line contributes every
 * layer that shares it, a spacing guide both neighbours of its pair, and a
 * dimension guide its matched reference. Preview guides contribute nothing —
 * a highlight must mean a real snap.
 */
export function collectHighlightIds(guides: readonly SmartGuide[]): readonly NodeId[] {
  const ids = new Set<NodeId>();
  for (const guide of guides) {
    if (guide.preview === true) continue;
    if (guide.kind === 'spacing' && guide.spacing !== undefined) {
      ids.add(guide.spacing.left);
      ids.add(guide.spacing.right);
      continue;
    }
    if (guide.sourceIds !== undefined) {
      for (const id of guide.sourceIds) ids.add(id);
      continue;
    }
    ids.add(guide.sourceId);
  }
  return [...ids];
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.arcTo(x + width, y, x + width, y + r, r);
  ctx.lineTo(x + width, y + height - r);
  ctx.arcTo(x + width, y + height, x + width - r, y + height, r);
  ctx.lineTo(x + r, y + height);
  ctx.arcTo(x, y + height, x, y + height - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

/** A white pill with guide-red text — the measurement chip Figma paints. */
function paintGuideChip(
  ctx: CanvasRenderingContext2D,
  text: string,
  centerX: number,
  centerY: number,
  color: string,
  alpha: number,
): void {
  const { width, height } = chipSize(text);
  const x = centerX - width / 2;
  const y = centerY - height / 2;
  ctx.save();
  ctx.setLineDash([]);
  ctx.globalAlpha = alpha;
  ctx.shadowColor = 'rgba(15, 18, 25, 0.22)';
  ctx.shadowBlur = 3;
  ctx.shadowOffsetY = 1;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.97)';
  roundedRectPath(ctx, x, y, width, height, 3);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255, 59, 48, 0.35)';
  roundedRectPath(
    ctx,
    crispScreen(x),
    crispScreen(y),
    Math.max(1, width - 1),
    Math.max(1, height - 1),
    3,
  );
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.font = '600 11px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, centerX, centerY);
  ctx.restore();
}

/**
 * Paints the active Smart Guide lines returned by `snapMove()`.
 *
 * Everything draws in SCREEN space: geometry is mapped through the camera
 * once, strokes and type keep constant on-screen metrics at every zoom, and
 * line positions land on the centre of a device pixel (`crispScreen`) so a
 * 1px guide reads as a razor line, not a soft smear.
 *
 * With `nodes` supplied, every object the guides snapped to is lit up first —
 * a translucent red wash plus a hairline over its world AABB — the way Figma
 * tells you WHICH neighbour the moving object is glued to. Guides still paint
 * before selection handles, leaving handles and content visually on top.
 */
export function paintSmartGuides(
  ctx: CanvasRenderingContext2D,
  guides: readonly SmartGuide[],
  camera: Camera,
  color = SMART_GUIDE_RED,
  nodes?: NodeMap,
  viewport?: Rect,
): void {
  if (guides.length === 0) return;
  ctx.save();
  const zoom = camera.zoom;
  const screenX = (world: number): number => (world - camera.x) * zoom;
  const screenY = (world: number): number => (world - camera.y) * zoom;

  if (nodes !== undefined) {
    // The snapped-to objects light up before any guide line paints over them.
    // On dense canvases, skip highlights outside the visible viewport and cap
    // local washes so aligned grids stay calm and legible.
    const highlightView = viewport ?? null;
    const MAX_LOCAL_HIGHLIGHTS = 8;
    let localHighlightCount = 0;
    ctx.save();
    for (const id of collectHighlightIds(guides)) {
      const probe = worldAabbIntersects(nodes, id, highlightView);
      if (probe === null || !probe.intersects) continue;
      const x = Math.round(screenX(probe.aabb.x));
      const y = Math.round(screenY(probe.aabb.y));
      const width = Math.max(1, Math.round(screenX(probe.aabb.x + probe.aabb.width)) - x);
      const height = Math.max(1, Math.round(screenY(probe.aabb.y + probe.aabb.height)) - y);
      const node = nodes[id];
      const isArtboard = node?.type === 'frame' && node.isArtboard === true;
      if (!isArtboard) {
        if (localHighlightCount >= MAX_LOCAL_HIGHLIGHTS) continue;
        localHighlightCount += 1;
        ctx.fillStyle = 'rgba(255, 59, 48, 0.07)';
        ctx.fillRect(x, y, width, height);
      }
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255, 59, 48, 0.6)';
      if (typeof ctx.strokeRect === 'function') {
        ctx.strokeRect(x + 0.5, y + 0.5, Math.max(0, width - 1), Math.max(0, height - 1));
      }
    }
    ctx.restore();
  }

  const placedChips: Array<{ x: number; y: number; width: number; height: number }> = [];
  const placeChipNonOverlapping = (
    label: string,
    prefX: number,
    prefY: number,
    axis: 'x' | 'y',
    alphaVal: number,
  ): void => {
    const { width, height } = chipSize(label);
    let cx = prefX;
    let cy = prefY;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const collides = placedChips.some(
        (c) =>
          Math.abs(cx - c.x) < (width + c.width) / 2 + 2 &&
          Math.abs(cy - c.y) < (height + c.height) / 2 + 2,
      );
      if (!collides) break;
      if (axis === 'x') cy -= height + 3;
      else cx += width + 4;
    }
    placedChips.push({ x: cx, y: cy, width, height });
    paintGuideChip(ctx, label, cx, cy, color, alphaVal);
  };

  ctx.lineCap = 'butt';
  ctx.lineWidth = 1;
  for (const guide of guides) {
    const preview = guide.preview === true;
    const dimension = guide.kind === 'dimension';
    // A preview line shows a nearby target, but it must not look like a
    // completed alignment. Snapped alignment/spacing lines stay solid —
    // overlapping dashes with different phases read as noise — while resize
    // dimension matches keep a softer dash because their two lines describe
    // equal size, not equal edge position.
    const alpha = preview ? 0.3 : dimension ? 0.62 : 1;
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.setLineDash(preview ? [2, 6] : dimension ? [3, 5] : []);

    if (guide.kind === 'spacing' && guide.spacing !== undefined) {
      const spacing = guide.spacing;
      const tick = 4;
      const cross = crispScreen(
        spacing.axis === 'x' ? screenY(spacing.cross) : screenX(spacing.cross),
      );
      const from = spacing.axis === 'x' ? screenX(spacing.start) : screenY(spacing.start);
      const to = spacing.axis === 'x' ? screenX(spacing.end) : screenY(spacing.end);
      ctx.beginPath();
      if (spacing.axis === 'x') {
        ctx.moveTo(from, cross);
        ctx.lineTo(to, cross);
        ctx.moveTo(from, cross - tick);
        ctx.lineTo(from, cross + tick);
        ctx.moveTo(to, cross - tick);
        ctx.lineTo(to, cross + tick);
      } else {
        ctx.moveTo(cross, from);
        ctx.lineTo(cross, to);
        ctx.moveTo(cross - tick, from);
        ctx.lineTo(cross + tick, from);
        ctx.moveTo(cross - tick, to);
        ctx.lineTo(cross + tick, to);
      }
      ctx.stroke();
      if (guide.label !== undefined) {
        const { width } = chipSize(guide.label);
        const centerX = spacing.axis === 'x' ? (from + to) / 2 : cross + 6 + width / 2;
        const centerY = spacing.axis === 'x' ? cross - 13 : (from + to) / 2;
        placeChipNonOverlapping(guide.label, centerX, centerY, spacing.axis, preview ? 0.35 : 1);
      }
      continue;
    }

    const position = crispScreen(
      guide.axis === 'x' ? screenX(guide.position) : screenY(guide.position),
    );
    const from = guide.axis === 'x' ? screenY(guide.spanStart) : screenX(guide.spanStart);
    const to = guide.axis === 'x' ? screenY(guide.spanEnd) : screenX(guide.spanEnd);
    ctx.beginPath();
    if (guide.axis === 'x') {
      ctx.moveTo(position, from);
      ctx.lineTo(position, to);
    } else {
      ctx.moveTo(from, position);
      ctx.lineTo(to, position);
    }
    ctx.stroke();

    if (guide.markers !== undefined && guide.markers.length > 0) {
      // Red dots with a white ring mark exactly which edges or centres
      // matched, readable on any background colour.
      ctx.setLineDash([]);
      ctx.strokeStyle = '#FFFFFF';
      ctx.fillStyle = color;
      for (const marker of guide.markers) {
        const x = guide.axis === 'x' ? position : screenX(marker.x);
        const y = guide.axis === 'x' ? screenY(marker.y) : position;
        ctx.beginPath();
        ctx.arc(x, y, 2.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    if (dimension && guide.label !== undefined && guide.measurement !== undefined) {
      const measurement = guide.measurement;
      const tick = 4;
      const cross = crispScreen(
        measurement.axis === 'x' ? screenY(measurement.cross) : screenX(measurement.cross),
      );
      const from = measurement.axis === 'x' ? screenX(measurement.start) : screenY(measurement.start);
      const to = measurement.axis === 'x' ? screenX(measurement.end) : screenY(measurement.end);
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.beginPath();
      if (measurement.axis === 'x') {
        ctx.moveTo(from, cross);
        ctx.lineTo(to, cross);
        ctx.moveTo(from, cross - tick);
        ctx.lineTo(from, cross + tick);
        ctx.moveTo(to, cross - tick);
        ctx.lineTo(to, cross + tick);
      } else {
        ctx.moveTo(cross, from);
        ctx.lineTo(cross, to);
        ctx.moveTo(cross - tick, from);
        ctx.lineTo(cross + tick, from);
        ctx.moveTo(cross - tick, to);
        ctx.lineTo(cross + tick, to);
      }
      ctx.stroke();
      const { width } = chipSize(guide.label);
      const centerX = measurement.axis === 'x' ? (from + to) / 2 : cross + 6 + width / 2;
      const centerY = measurement.axis === 'x' ? cross - 13 : (from + to) / 2;
      placeChipNonOverlapping(guide.label, centerX, centerY, measurement.axis, preview ? 0.35 : 1);
    }
  }
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  ctx.restore();
}

export interface RotationFeedback {
  readonly text: string;
  readonly point: { readonly x: number; readonly y: number };
}

/** Paints a transient angle badge beside the rotate cursor. The badge is
 * screen-sized like the other direct-manipulation feedback and disappears as
 * soon as the rotate gesture ends. */
export function paintRotationFeedback(
  ctx: CanvasRenderingContext2D,
  feedback: RotationFeedback,
  camera: Camera,
  color = '#F36F9A',
): void {
  const pixel = 1 / camera.zoom;
  const fontSize = 11 * pixel;
  const badgeHeight = 18 * pixel;
  const badgeWidth = Math.max(38 * pixel, feedback.text.length * 7 * pixel + 12 * pixel);
  const center = {
    x: feedback.point.x,
    y: feedback.point.y - 16 * pixel,
  };
  ctx.save();
  applyMatrix(ctx, cameraMatrix(camera));
  ctx.setLineDash([]);
  ctx.fillStyle = 'rgba(20, 22, 28, 0.92)';
  ctx.fillRect(
    center.x - badgeWidth / 2,
    center.y - badgeHeight / 2,
    badgeWidth,
    badgeHeight,
  );
  ctx.strokeStyle = color;
  ctx.lineWidth = pixel;
  ctx.strokeRect(
    center.x - badgeWidth / 2,
    center.y - badgeHeight / 2,
    badgeWidth,
    badgeHeight,
  );
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `${fontSize}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(feedback.text, center.x, center.y);
  ctx.restore();
}

export interface TransformHud {
  readonly kind: 'rotate' | 'dimension';
  readonly text: string;
  /** World-space anchor: cursor point for rotate, bottom-centre of OBB for dimension. */
  readonly point: { readonly x: number; readonly y: number };
}

/**
 * v59.0: crisp screen-space floating HUD pill for live transform readouts
 * (angle during rotate, `W × H` during resize). Painted in exact CSS pixels so
 * typography stays razor-sharp at every zoom and never collides with corners.
 */
export function paintTransformHud(
  ctx: CanvasRenderingContext2D,
  hud: TransformHud,
  camera: Camera,
): void {
  const screen = worldToScreen(camera, hud.point);
  const height = 22;
  const radius = 5;
  const padX = 8;
  ctx.save();
  ctx.setLineDash([]);
  ctx.font = '600 11px Inter, system-ui, -apple-system, sans-serif';
  const measured =
    typeof ctx.measureText === 'function'
      ? ctx.measureText(hud.text).width
      : hud.text.length * 6.5;
  const width = Math.max(36, Math.ceil(measured + padX * 2));
  const x =
    hud.kind === 'rotate'
      ? crispScreen(screen.x + 16)
      : crispScreen(screen.x - width / 2);
  const y =
    hud.kind === 'rotate'
      ? crispScreen(screen.y + 18)
      : crispScreen(screen.y + 12);

  ctx.shadowColor = 'rgba(0, 0, 0, 0.34)';
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = hud.kind === 'dimension' ? 'rgba(37, 99, 235, 0.96)' : 'rgba(17, 20, 28, 0.94)';
  roundedRectPath(ctx, x, y, width, height, radius);
  ctx.fill();

  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.lineWidth = 1;
  ctx.strokeStyle =
    hud.kind === 'dimension' ? 'rgba(255, 255, 255, 0.22)' : 'rgba(255, 255, 255, 0.14)';
  roundedRectPath(ctx, x, y, width, height, radius);
  ctx.stroke();

  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(hud.text, x + width / 2, y + height / 2 + 0.5);
  ctx.restore();
}

function roundedOutline(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  radius: number | readonly [number, number, number, number],
): void {
  const limit = Math.max(0, Math.min(width, height) / 2);
  const raw =
    typeof radius === 'number'
      ? ([radius, radius, radius, radius] as const)
      : radius;
  const clamp = (value: number | undefined): number =>
    value !== undefined && Number.isFinite(value) ? Math.max(0, Math.min(limit, value)) : 0;
  const tl = clamp(raw[0]);
  const tr = clamp(raw[1]);
  const br = clamp(raw[2]);
  const bl = clamp(raw[3]);
  if (tl === 0 && tr === 0 && br === 0 && bl === 0) {
    ctx.rect(0, 0, width, height);
    return;
  }
  ctx.moveTo(tl, 0);
  ctx.lineTo(width - tr, 0);
  if (tr > 0) ctx.arcTo(width, 0, width, tr, tr);
  ctx.lineTo(width, height - br);
  if (br > 0) ctx.arcTo(width, height, width - br, height, br);
  ctx.lineTo(bl, height);
  if (bl > 0) ctx.arcTo(0, height, 0, height - bl, bl);
  ctx.lineTo(0, tl);
  if (tl > 0) ctx.arcTo(0, 0, tl, 0, tl);
  ctx.closePath();
}

function strokeNode(
  ctx: CanvasRenderingContext2D,
  nodes: NodeMap,
  id: NodeId,
  color: string,
  width: number,
  zoom: number,
  precomputedMatrix?: Matrix,
): void {
  const node = nodes[id];
  if (node === undefined || !node.visible) return;

  if (node.type === 'group') {
    // Groups own no meaningful box: outline their content instead.
    const bounds = worldBoundsOfMany(nodes, descendantsOf(nodes, id));
    if (bounds === null) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(bounds.x, bounds.y, bounds.width, bounds.height);
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.restore();
    return;
  }

  ctx.save();
  applyMatrix(ctx, precomputedMatrix ?? worldMatrix(nodes, id));
  if (node.type === 'line') {
    // A line has no box behind it, so the highlight follows the ink itself:
    // a thick band is outlined along both edges — the ink keeps its own
    // colour — while a thin one is marked down the centre, where two edges
    // would just smear together. The band is read from the stroke, never the
    // frame, so a line drawn before its width changed still highlights true.
    const ink = node.strokes[0]?.width ?? node.size.height;
    const top = node.size.height / 2 - ink / 2;
    ctx.beginPath();
    for (const offset of lineHighlightOffsets({ height: ink }, zoom)) {
      ctx.moveTo(0, top + offset);
      ctx.lineTo(node.size.width, top + offset);
    }
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.lineCap = 'butt';
    ctx.stroke();
    ctx.restore();
    return;
  }
  if (node.type === 'path') {
    ctx.beginPath();
    for (const contour of node.contours) {
      const segments = pathSegments(contour.points, contour.closed);
      const first = segments[0];
      if (first === undefined) continue;
      ctx.moveTo(first.from.x, first.from.y);
      for (const segment of segments) {
        if (segment.control1 === undefined || segment.control2 === undefined) {
          ctx.lineTo(segment.to.x, segment.to.y);
        } else {
          ctx.bezierCurveTo(
            segment.control1.x,
            segment.control1.y,
            segment.control2.x,
            segment.control2.y,
            segment.to.x,
            segment.to.y,
          );
        }
      }
      if (contour.closed) ctx.closePath();
    }
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.restore();
    return;
  }
  ctx.beginPath();
  if (node.type === 'ellipse') {
    ctx.ellipse(
      node.size.width / 2,
      node.size.height / 2,
      node.size.width / 2,
      node.size.height / 2,
      0,
      0,
      Math.PI * 2,
    );
  } else if (node.type === 'rect' || node.type === 'frame' || node.type === 'image') {
    roundedOutline(ctx, node.size.width, node.size.height, node.cornerRadii ?? node.cornerRadius);
  } else {
    ctx.rect(0, 0, node.size.width, node.size.height);
  }
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.restore();
}

/**
 * Paints the resize handles of a single selection: white squares with a
 * selection-color ring, counter-scaled to a constant screen size. Painted
 * in world space under the camera transform, so a rotated node's handles
 * sit on its rotated corners and edge midpoints — exactly where
 * `hitResizeHandle` grabs them. Auto-sized text paints only the handles its
 * mode offers (corners, plus side handles when the width is editable).
 */
export function paintResizeHandles(
  ctx: CanvasRenderingContext2D,
  nodes: NodeMap,
  id: NodeId,
  camera: Camera,
  colors: OverlayColors = DEFAULT_OVERLAY_COLORS,
): void {
  const positions = handleWorldPositions(nodes, id);
  if (positions === null) return;
  const handles = visibleResizeHandles(nodes[id]);
  const angle = worldRotation(nodes, id);
  const canOrient =
    Math.abs(angle) > 1e-6 &&
    typeof ctx.translate === 'function' &&
    typeof ctx.rotate === 'function';
  ctx.save();
  applyMatrix(ctx, cameraMatrix(camera));
  const half = HANDLE_VISUAL_PX / 2 / camera.zoom;
  ctx.lineWidth = 1.5 / camera.zoom;
  ctx.strokeStyle = colors.selection;
  ctx.fillStyle = '#FFFFFF';
  for (const handle of handles) {
    const point = positions[handle];
    if (canOrient) {
      ctx.save();
      ctx.translate(point.x, point.y);
      ctx.rotate(angle);
      ctx.beginPath();
      ctx.rect(-half, -half, half * 2, half * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    } else {
      ctx.beginPath();
      ctx.rect(point.x - half, point.y - half, half * 2, half * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();
}

export interface PaintObbOptions {
  readonly showRotateHandle?: boolean;
  readonly showResizeHandles?: boolean;
}

/**
 * v59.0: Paints the unified Oriented Bounding Box (OBB) selection chrome for
 * multi-selections and Groups — rotated blue outline, 8 screen-constant square
 * handles oriented with the box, and the orbiting top rotate stem + grip.
 */
export function paintObbHandles(
  ctx: CanvasRenderingContext2D,
  obb: OrientedBox,
  camera: Camera,
  colors: OverlayColors = DEFAULT_OVERLAY_COLORS,
  options: PaintObbOptions = {},
): void {
  const corners = obbCorners(obb);
  const positions = obbHandlePositions(obb);
  const showRotate = options.showRotateHandle ?? true;
  const showResize = options.showResizeHandles ?? true;
  const pixel = 1 / camera.zoom;

  ctx.save();
  applyMatrix(ctx, cameraMatrix(camera));
  ctx.strokeStyle = colors.selection;
  ctx.lineWidth = 1.5 * pixel;

  // Oriented bounding box outline
  ctx.beginPath();
  ctx.moveTo(corners[0].x, corners[0].y);
  ctx.lineTo(corners[1].x, corners[1].y);
  ctx.lineTo(corners[2].x, corners[2].y);
  ctx.lineTo(corners[3].x, corners[3].y);
  ctx.closePath();
  ctx.stroke();

  // Top rotate stem & grip orbiting with the OBB
  if (showRotate) {
    const topMid = positions.n;
    const grip = obbRotateHandlePosition(obb, camera);
    ctx.beginPath();
    ctx.moveTo(topMid.x, topMid.y);
    ctx.lineTo(grip.x, grip.y);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(grip.x, grip.y, ROTATE_HANDLE_RADIUS_PX * pixel, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.stroke();
  }

  // 8 square resize handles rotated with the OBB
  if (showResize) {
    const half = HANDLE_VISUAL_PX / 2 / camera.zoom;
    const canOrient =
      Math.abs(obb.rotation) > 1e-6 &&
      typeof ctx.translate === 'function' &&
      typeof ctx.rotate === 'function';
    ctx.fillStyle = '#FFFFFF';
    for (const handle of RESIZE_HANDLES) {
      const point = positions[handle];
      if (canOrient) {
        ctx.save();
        ctx.translate(point.x, point.y);
        ctx.rotate(obb.rotation);
        ctx.beginPath();
        ctx.rect(-half, -half, half * 2, half * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.rect(point.x - half, point.y - half, half * 2, half * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}

/**
 * Paints the direct corner-radius handles for a rect/frame/image: one handle
 * at the top-right arc centre in uniform mode, one per corner when the box
 * edits independently. Every handle stays visible even at radius zero — it
 * floats a minimum inset inside the corner so it never collides with the
 * resize handles sitting on the corner points.
 */
export function paintCornerRadiusHandle(
  ctx: CanvasRenderingContext2D,
  nodes: NodeMap,
  id: NodeId,
  camera: Camera,
  colors: OverlayColors = DEFAULT_OVERLAY_COLORS,
): void {
  const count = cornerHandleCount(nodes, id);
  if (count === 0) return;
  const indices: readonly CornerIndex[] = count === 1 ? [1] : [0, 1, 2, 3];
  ctx.save();
  applyMatrix(ctx, cameraMatrix(camera));
  const pixel = 1 / camera.zoom;
  for (const corner of indices) {
    const point = cornerRadiusHandleWorldPosition(nodes, id, camera, corner);
    if (point === null) continue;
    ctx.beginPath();
    ctx.arc(point.x, point.y, CORNER_RADIUS_HANDLE_RADIUS_PX * pixel, 0, Math.PI * 2);
    ctx.fillStyle = colors.selection;
    ctx.fill();
    ctx.lineWidth = pixel;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Paints the rotate handle of a single selection: a stem from the top-edge
 * midpoint to a floating ring, counter-scaled to a constant screen size.
 * The stem follows the node's own up-axis, so the handle orbits the box as
 * it turns — exactly where `hitRotateHandle` grabs it. A line's thin frame
 * puts that stem perpendicular to the segment, so the ring floats clear of
 * the line and spins it about its own centre.
 */
export function paintRotateHandle(
  ctx: CanvasRenderingContext2D,
  nodes: NodeMap,
  id: NodeId,
  camera: Camera,
  colors: OverlayColors = DEFAULT_OVERLAY_COLORS,
): void {
  const positions = handleWorldPositions(nodes, id);
  const handle = rotateHandleWorldPosition(nodes, id, camera);
  if (positions === null || handle === null) return;
  const top = positions.n;
  ctx.save();
  applyMatrix(ctx, cameraMatrix(camera));
  const pixel = 1 / camera.zoom;
  ctx.strokeStyle = colors.selection;
  ctx.lineWidth = 1.5 * pixel;
  ctx.beginPath();
  ctx.moveTo(top.x, top.y);
  ctx.lineTo(handle.x, handle.y);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(handle.x, handle.y, ROTATE_HANDLE_RADIUS_PX * pixel, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/**
 * Paints the common rotate grip of a multi-selection: a stem from the shared
 * top-edge midpoint to a floating ring, axis-aligned like the multi frame —
 * exactly where `hitCommonRotateHandle` grabs it.
 */
export function paintCommonRotateHandle(
  ctx: CanvasRenderingContext2D,
  bounds: Rect,
  camera: Camera,
  colors: OverlayColors = DEFAULT_OVERLAY_COLORS,
): void {
  const top = { x: bounds.x + bounds.width / 2, y: bounds.y };
  const handle = commonRotateHandlePosition(bounds, camera);
  ctx.save();
  applyMatrix(ctx, cameraMatrix(camera));
  const pixel = 1 / camera.zoom;
  ctx.strokeStyle = colors.selection;
  ctx.lineWidth = 1.5 * pixel;
  ctx.beginPath();
  ctx.moveTo(top.x, top.y);
  ctx.lineTo(handle.x, handle.y);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(handle.x, handle.y, ROTATE_HANDLE_RADIUS_PX * pixel, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/**
 * Paints the common frame of a multi-resize: one outline around the shared
 * bounds plus the eight scale handles, counter-scaled to constant screen
 * size. The frame is always axis-aligned — leaves keep their own rotation
 * while their centres ride the scale.
 */
export function paintMultiHandles(
  ctx: CanvasRenderingContext2D,
  bounds: Rect,
  camera: Camera,
  colors: OverlayColors = DEFAULT_OVERLAY_COLORS,
): void {
  const positions = multiHandlePositions(bounds);
  ctx.save();
  applyMatrix(ctx, cameraMatrix(camera));
  const pixel = 1 / camera.zoom;
  ctx.strokeStyle = colors.selection;
  ctx.lineWidth = 1.5 * pixel;
  ctx.beginPath();
  ctx.rect(bounds.x, bounds.y, bounds.width, bounds.height);
  ctx.stroke();
  const half = HANDLE_VISUAL_PX / 2 / camera.zoom;
  ctx.fillStyle = '#FFFFFF';
  for (const handle of RESIZE_HANDLES) {
    const point = positions[handle];
    ctx.beginPath();
    ctx.rect(point.x - half, point.y - half, half * 2, half * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Paints the rubber-band marquee: a translucent wash plus a hairline border,
 * counter-scaled so the border stays 1 screen pixel at any zoom.
 */
export function paintMarquee(
  ctx: CanvasRenderingContext2D,
  marquee: Rect,
  camera: Camera,
  colors: OverlayColors = DEFAULT_OVERLAY_COLORS,
): void {
  ctx.save();
  applyMatrix(ctx, cameraMatrix(camera));
  ctx.beginPath();
  ctx.rect(marquee.x, marquee.y, marquee.width, marquee.height);
  ctx.fillStyle = colors.marqueeFill;
  ctx.fill();
  ctx.lineWidth = 1 / camera.zoom;
  ctx.strokeStyle = colors.selection;
  ctx.stroke();
  ctx.restore();
}

/**
 * Paints a creation draft: the shape-to-be as a translucent ghost plus a
 * hairline border, counter-scaled like the marquee. Rect and ellipse ghosts
 * preview the default grey fill; frames preview white, like fresh artboards.
 * A draft may carry a rotation — a line's frame *is* its direction — and is
 * painted turned about its own centre, so the preview matches the node that
 * lands and no bounding box is ever re-derived.
 */
export function paintCreateDraft(
  ctx: CanvasRenderingContext2D,
  shape: CreateShape,
  draft: Rect & { readonly rotation?: number },
  camera: Camera,
  colors: OverlayColors = DEFAULT_OVERLAY_COLORS,
): void {
  const width = draft.width;
  const height = draft.height;
  ctx.save();
  applyMatrix(ctx, cameraMatrix(camera));
  ctx.translate(draft.x + width / 2, draft.y + height / 2);
  ctx.rotate(draft.rotation ?? 0);
  ctx.beginPath();
  if (shape === 'line') {
    // A line's ink is its frame's local horizontal centreline.
    ctx.moveTo(-width / 2, 0);
    ctx.lineTo(width / 2, 0);
  } else if (shape === 'ellipse') {
    ctx.ellipse(0, 0, Math.max(0, width / 2), Math.max(0, height / 2), 0, 0, Math.PI * 2);
  } else if (isShapeKind(shape) && isPathShapeKind(shape)) {
    // v36.7: parametric shapes preview their true silhouette — the same
    // contours the commit will stamp, so the ghost IS the shape, not a box.
    traceShapeContours(ctx, shapeContours(shape, width, height), -width / 2, -height / 2);
  } else {
    ctx.rect(-width / 2, -height / 2, width, height);
  }
  if (shape !== 'line') {
    ctx.fillStyle = shape === 'frame' ? 'rgba(255, 255, 255, 0.6)' : 'rgba(217, 217, 217, 0.45)';
    ctx.fill();
  }
  ctx.lineWidth = 1 / camera.zoom;
  if (shape === 'line') {
    // Dashed while drawing: clearly a draft, never mistakable for the ink.
    ctx.setLineDash([4 / camera.zoom, 3 / camera.zoom]);
  }
  ctx.strokeStyle = colors.selection;
  ctx.stroke();
  ctx.restore();
}

/**
 * Traces shape contours into a 2D context: straight runs become lines,
 * handle-carrying point pairs become cubics, closed contours close. Shared
 * by the v36.7 creation preview; coordinates are already local.
 */
function traceShapeContours(
  ctx: CanvasRenderingContext2D,
  contours: readonly { readonly points: readonly { readonly x: number; readonly y: number; readonly handleIn?: Vec2; readonly handleOut?: Vec2 }[]; readonly closed: boolean }[],
  offsetX: number,
  offsetY: number,
): void {
  for (const contour of contours) {
    const segments = pathSegments(contour.points, contour.closed);
    if (segments.length === 0) continue;
    const first = segments[0];
    if (first === undefined) continue;
    ctx.moveTo(first.from.x + offsetX, first.from.y + offsetY);
    for (const segment of segments) {
      const x = segment.to.x + offsetX;
      const y = segment.to.y + offsetY;
      if (segment.control1 !== undefined && segment.control2 !== undefined) {
        ctx.bezierCurveTo(
          segment.control1.x + offsetX,
          segment.control1.y + offsetY,
          segment.control2.x + offsetX,
          segment.control2.y + offsetY,
          x,
          y,
        );
      } else {
        ctx.lineTo(x, y);
      }
    }
    if (contour.closed) ctx.closePath();
  }
}

/**
 * Paints a line's own handles: one dot per endpoint, counter-scaled to a
 * constant screen size. A line has no shape box to resize — its two dots are
 * the whole frame UI, setting length and direction in one drag — and they sit
 * exactly where `hitLineEndpoint` grabs them.
 */
/**
 * v37.1 node-edit look, shared by pen paths and flyout shapes: the mode must
 * be unmistakable the moment a double-click enters it (v37.1 feedback — the
 * old look was too close to plain selection, so users thought nothing
 * happened). Three signals, all cheap strokes:
 *   1. the contour gets a violet halo + crisp violet core (selection is blue,
 *      so the colour switch alone reads as "a different mode"),
 *   2. anchors become hollow squares — the classic vector-edit affordance,
 *   3. Bézier control handles stay small filled circles on violet stems.
 * Callers hide the box frame (resize/rotate handles) while this paints, so
 * only vertex handles show — exactly Figma's node-edit silhouette.
 */
export const PATH_EDIT_COLOR = '#8B5CF6';

/** Screen-space edge of a square anchor handle. */
export const PATH_EDIT_ANCHOR_PX = 8;

export function paintPathHandles(
  ctx: CanvasRenderingContext2D,
  nodes: NodeMap,
  id: NodeId,
  camera: Camera,
  /** v39 + Wave 1: selected anchor keys (`"contourIndex:index"` or legacy contour-0 `number`). */
  selectedIndices: readonly (number | string)[] = [],
): void {
  const handles = pathHandlePositions(nodes, id);
  if (handles.length === 0) return;
  const anchorKey = (contourIndex: number, index: number): string => `${contourIndex}:${index}`;
  const points = handles.filter((handle) => handle.kind === 'point');
  const pointByKey = new Map(
    points.map((handle) => [anchorKey(handle.contourIndex, handle.index), handle]),
  );
  ctx.save();
  applyMatrix(ctx, cameraMatrix(camera));
  const pixel = 1 / camera.zoom;

  // The mode halo: a soft violet under-stroke plus a crisp core line retrace
  // the ink itself (strokeNode walks the contours), so the shape visibly
  // "changes clothes" without touching its own styles.
  strokeNode(ctx, nodes, id, 'rgba(139, 92, 246, 0.3)', 5 * pixel, camera.zoom);
  strokeNode(ctx, nodes, id, PATH_EDIT_COLOR, 1.6 * pixel, camera.zoom);

  ctx.lineWidth = pixel;
  ctx.strokeStyle = 'rgba(139, 92, 246, 0.72)';
  for (const handle of handles) {
    if (handle.kind === 'point') continue;
    const anchor = pointByKey.get(anchorKey(handle.contourIndex, handle.index));
    if (anchor === undefined) continue;
    ctx.beginPath();
    ctx.moveTo(anchor.world.x, anchor.world.y);
    ctx.lineTo(handle.world.x, handle.world.y);
    ctx.stroke();
  }

  // Control handles: small filled circles (unchanged shape, violet tint).
  for (const handle of handles) {
    if (handle.kind === 'point') continue;
    ctx.beginPath();
    ctx.arc(handle.world.x, handle.world.y, 3 * pixel, 0, Math.PI * 2);
    ctx.fillStyle = PATH_EDIT_COLOR;
    ctx.fill();
    ctx.lineWidth = pixel;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.stroke();
  }

  // Anchors: hollow squares with a white face and violet border, painted
  // after the circles so they stay on top at shared corners. v39: selected
  // anchors invert (violet face, white border) so Delete/Escape targets are
  // always visible before the key lands.
  const size = PATH_EDIT_ANCHOR_PX * pixel;
  ctx.lineWidth = 1.4 * pixel;
  const selected = new Set(
    selectedIndices.map((item) => (typeof item === 'number' ? `0:${item}` : item)),
  );
  for (const handle of points) {
    const isSelected = selected.has(anchorKey(handle.contourIndex, handle.index));
    ctx.beginPath();
    ctx.rect(handle.world.x - size / 2, handle.world.y - size / 2, size, size);
    ctx.fillStyle = isSelected ? PATH_EDIT_COLOR : '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = isSelected ? '#FFFFFF' : PATH_EDIT_COLOR;
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * v39: the insert-preview dot — a small violet circle shown on the segment
 * under the pointer while node-editing, at the exact spot a click would
 * drop the new anchor (same engine hit: `hitPathSegment`).
 */
export function paintPathSegmentPreview(
  ctx: CanvasRenderingContext2D,
  camera: Camera,
  world: { readonly x: number; readonly y: number },
): void {
  ctx.save();
  applyMatrix(ctx, cameraMatrix(camera));
  const pixel = 1 / camera.zoom;
  ctx.beginPath();
  ctx.arc(world.x, world.y, 4 * pixel, 0, Math.PI * 2);
  ctx.fillStyle = PATH_EDIT_COLOR;
  ctx.fill();
  ctx.lineWidth = 1.2 * pixel;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.stroke();
  ctx.restore();
}

/** Paints the in-progress multi-click/Bézier pen path, handles, and live curve preview. */
export function paintPathDraft(
  ctx: CanvasRenderingContext2D,
  points: readonly PathPoint[],
  camera: Camera,
  colors: OverlayColors = DEFAULT_OVERLAY_COLORS,
  previewPoint?: Vec2 | null,
): void {
  if (points.length === 0) return;
  ctx.save();
  applyMatrix(ctx, cameraMatrix(camera));
  const pixel = 1 / camera.zoom;

  // Committed draft segments (solid violet/selection line so curves read crisply)
  if (points.length >= 2) {
    ctx.beginPath();
    ctx.moveTo(points[0]!.x, points[0]!.y);
    for (let i = 1; i < points.length; i += 1) {
      const prev = points[i - 1]!;
      const curr = points[i]!;
      if (prev.handleOut !== undefined || curr.handleIn !== undefined) {
        const c1 = prev.handleOut ?? prev;
        const c2 = curr.handleIn ?? curr;
        ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, curr.x, curr.y);
      } else {
        ctx.lineTo(curr.x, curr.y);
      }
    }
    ctx.lineWidth = 1.4 * pixel;
    ctx.strokeStyle = colors.selection;
    ctx.stroke();
  }

  // Live rubber-band preview from the last vertex to the cursor (curved when last has handleOut)
  const last = points[points.length - 1]!;
  if (previewPoint !== undefined && previewPoint !== null) {
    ctx.beginPath();
    ctx.moveTo(last.x, last.y);
    if (last.handleOut !== undefined) {
      ctx.bezierCurveTo(
        last.handleOut.x,
        last.handleOut.y,
        previewPoint.x,
        previewPoint.y,
        previewPoint.x,
        previewPoint.y,
      );
    } else {
      ctx.lineTo(previewPoint.x, previewPoint.y);
    }
    ctx.lineWidth = pixel;
    ctx.setLineDash([4 * pixel, 3 * pixel]);
    ctx.strokeStyle = colors.selection;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Bézier handle stems & circular control grips for draft vertices that carry handles
  ctx.lineWidth = pixel;
  ctx.strokeStyle = 'rgba(139, 92, 246, 0.75)';
  for (const point of points) {
    for (const handle of [point.handleIn, point.handleOut]) {
      if (handle === undefined) continue;
      ctx.beginPath();
      ctx.moveTo(point.x, point.y);
      ctx.lineTo(handle.x, handle.y);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(handle.x, handle.y, 3 * pixel, 0, Math.PI * 2);
      ctx.fillStyle = PATH_EDIT_COLOR;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.stroke();
      ctx.strokeStyle = 'rgba(139, 92, 246, 0.75)';
    }
  }

  // Anchor points
  for (const [index, point] of points.entries()) {
    const radius = (index === 0 ? 4 : 3) * pixel;
    ctx.beginPath();
    ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = index === 0 ? '#FFFFFF' : colors.selection;
    ctx.fill();
    ctx.lineWidth = pixel;
    ctx.strokeStyle = colors.selection;
    ctx.stroke();
  }
  if (previewPoint !== undefined && previewPoint !== null) {
    ctx.beginPath();
    ctx.arc(previewPoint.x, previewPoint.y, 3 * pixel, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = pixel;
    ctx.strokeStyle = SMART_GUIDE_RED;
    ctx.stroke();
  }
  ctx.restore();
}

export function paintLineHandles(
  ctx: CanvasRenderingContext2D,
  nodes: NodeMap,
  id: NodeId,
  camera: Camera,
  colors: OverlayColors = DEFAULT_OVERLAY_COLORS,
): void {
  const positions = lineEndpointWorldPositions(nodes, id);
  if (positions === null) return;
  const radius = LINE_ENDPOINT_RADIUS_PX / camera.zoom;
  ctx.save();
  applyMatrix(ctx, cameraMatrix(camera));
  ctx.beginPath();
  for (const endpoint of LINE_ENDPOINTS) {
    const point = positions[endpoint];
    ctx.moveTo(point.x + radius, point.y);
    ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
  }
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.lineWidth = 1.5 / camera.zoom;
  ctx.strokeStyle = colors.selection;
  ctx.stroke();
  ctx.restore();
}

const AUTO_LAYOUT_ACCENT = '#8B5CF6';
const AUTO_LAYOUT_OVERFLOW_ACCENT = '#F59E0B';
const AUTO_LAYOUT_IGNORE_ACCENT = '#F59E0B';

/** Screen-space label for an Auto Layout frame's direction. */
function autoLayoutBadgeLabel(
  mode: 'horizontal' | 'vertical' | 'wrap' | 'grid',
  reversed = false,
  gridCols?: number,
): string {
  if (mode === 'grid') {
    const cols = gridCols ?? 3;
    return reversed ? `Auto Grid ${cols}× ⇄` : `Auto Grid ${cols}×`;
  }
  if (mode === 'horizontal') return reversed ? 'Auto Row ⇄' : 'Auto Row';
  if (mode === 'vertical') return reversed ? 'Auto Col ⇅' : 'Auto Col';
  return reversed ? 'Auto Wrap ⇄' : 'Auto Wrap';
}

/**
 * v53.1 (review P2): paints one fixed screen-space pill badge anchored at
 * `anchor` (screen/CSS pixels, relative to the canvas base transform).
 * Drawing in explicit screen coordinates — instead of compensating a world
 * transform with `1/zoom` sizes — keeps the badge readable at any zoom level
 * and immune to node rotations. `align: 'right'` grows the pill leftwards.
 */
function paintScreenBadge(
  ctx: CanvasRenderingContext2D,
  anchor: Vec2,
  label: string,
  accent: string,
  align: 'left' | 'right',
): void {
  const height = 17;
  const radius = 4;
  const padX = 7;
  const textWidth =
    typeof ctx.measureText === 'function'
      ? ctx.measureText(label).width
      : label.length * 6.2;
  const width = Math.max(30, textWidth + padX * 2);
  const top = crispScreen(anchor.y - height - 4);
  const left = crispScreen(align === 'left' ? anchor.x : anchor.x - width);

  ctx.fillStyle = accent;
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(left, top, width, height, radius);
  } else {
    ctx.rect(left, top, width, height);
  }
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '600 10px Inter, system-ui, sans-serif';
  if ('textAlign' in ctx) ctx.textAlign = 'center';
  if ('textBaseline' in ctx) ctx.textBaseline = 'middle';
  ctx.fillText(label, left + width / 2, top + height / 2 + 0.5);
}

/** A restrained, screen-space affordance for a selected empty Auto Layout frame. */
function paintEmptyContainerAffordance(ctx: CanvasRenderingContext2D, center: Vec2): void {
  const label = 'Drop content';
  const height = 24;
  const padX = 10;
  const plusRadius = 7;
  const textWidth =
    typeof ctx.measureText === 'function' ? ctx.measureText(label).width : label.length * 6.2;
  const width = plusRadius * 2 + 8 + textWidth + padX * 2;
  const left = crispScreen(center.x - width / 2);
  const top = crispScreen(center.y - height / 2);

  ctx.save();
  ctx.fillStyle = 'rgba(139, 92, 246, 0.94)';
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(left, top, width, height, 12);
  } else {
    ctx.rect(left, top, width, height);
  }
  ctx.fill();

  ctx.beginPath();
  ctx.arc(left + padX + plusRadius, top + height / 2, plusRadius, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
  ctx.fill();
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(left + padX + plusRadius - 3, top + height / 2);
  ctx.lineTo(left + padX + plusRadius + 3, top + height / 2);
  ctx.moveTo(left + padX + plusRadius, top + height / 2 - 3);
  ctx.lineTo(left + padX + plusRadius, top + height / 2 + 3);
  ctx.stroke();

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '600 10px Inter, system-ui, sans-serif';
  if ('textAlign' in ctx) ctx.textAlign = 'left';
  if ('textBaseline' in ctx) ctx.textBaseline = 'middle';
  ctx.fillText(label, left + padX + plusRadius * 2 + 8, top + height / 2 + 0.5);
  ctx.restore();
}

/**
 * Paints visual Auto Layout overlays on the canvas:
 * 1. For any selected Auto Layout frame: dashed inner padding box + a
 *    screen-space direction badge above its top-left corner (constant size
 *    at any zoom), plus an amber overflow badge when the laid-out children
 *    do not fit the frame (v53.1 review P0-4).
 * 2. When dragging into or reordering inside an Auto Layout frame (`dropIndicator`):
 *    highlights the target container border and draws the live insertion bar with end-dots.
 */
export function paintAutoLayoutOverlay(
  ctx: CanvasRenderingContext2D,
  nodes: NodeMap,
  selection: readonly NodeId[],
  dropIndicator: {
    readonly frameId: NodeId;
    readonly start: Vec2;
    readonly end: Vec2;
    readonly positioning?: 'in-flow' | 'absolute';
  } | null,
  camera: Camera,
  variables: VariableMap = {},
  activeHandleId: string | null = null,
): void {
  const pixel = 1 / camera.zoom;

  for (const id of selection) {
    const node = nodes[id];
    if (
      node === undefined ||
      node.type !== 'frame' ||
      node.layoutMode === undefined ||
      node.layoutMode === 'none'
    ) {
      continue;
    }
    const [pTop, pRight, pBottom, pLeft] = effectivePadding(node, variables);
    const innerW = node.size.width - pLeft - pRight;
    const innerH = node.size.height - pTop - pBottom;
    const inFlowChildren = node.children
      .map((childId) => nodes[childId])
      .filter((child): child is NonNullable<typeof child> =>
        child !== undefined && child.visible && (child.layoutPositioning ?? 'auto') !== 'absolute',
      );
    const orderedInFlow =
      node.layoutReverse === true ? [...inFlowChildren].reverse() : inFlowChildren;
    const hasInFlowChild = orderedInFlow.length > 0;

    ctx.save();
    applyMatrix(ctx, cameraMatrix(camera));
    applyMatrix(ctx, worldMatrix(nodes, id));

    // Figma/Elementor-style translucent padding bands + inner dashed frame when padding > 0
    if ((pTop > 0 || pRight > 0 || pBottom > 0 || pLeft > 0) && innerW > 2 && innerH > 2) {
      ctx.fillStyle = 'rgba(139, 92, 246, 0.08)';
      if (pTop > 0) ctx.fillRect(0, 0, node.size.width, pTop);
      if (pBottom > 0) ctx.fillRect(0, node.size.height - pBottom, node.size.width, pBottom);
      if (pLeft > 0) ctx.fillRect(0, pTop, pLeft, Math.max(0, innerH));
      if (pRight > 0) ctx.fillRect(node.size.width - pRight, pTop, pRight, Math.max(0, innerH));

      ctx.strokeStyle = 'rgba(139, 92, 246, 0.5)';
      ctx.lineWidth = pixel;
      ctx.setLineDash([3 * pixel, 3 * pixel]);
      ctx.strokeRect(pLeft, pTop, innerW, innerH);
      ctx.setLineDash([]);
    }

    // 2D Grid subtle column track guide lines
    if (node.layoutMode === 'grid' && innerW > 8 && innerH > 8) {
      const cols = effectiveGridColumns(node);
      const gap = Math.max(0, node.itemSpacing ?? 0);
      const colW = Math.max(1, (innerW - Math.max(0, cols - 1) * gap) / cols);
      ctx.strokeStyle = 'rgba(139, 92, 246, 0.24)';
      ctx.lineWidth = pixel;
      ctx.setLineDash([4 * pixel, 4 * pixel]);
      for (let c = 0; c < cols; c += 1) {
        const cx = pLeft + c * (colW + gap);
        ctx.strokeRect(cx, pTop, colW, innerH);
      }
      ctx.setLineDash([]);
    }

    // Subtle Figma-style pink gap bands between consecutive in-flow items (capped at 24 gaps)
    if (orderedInFlow.length > 1) {
      const isHoriz =
        node.layoutMode === 'horizontal' ||
        node.layoutMode === 'wrap' ||
        node.layoutMode === 'grid';
      const maxGaps = Math.min(orderedInFlow.length - 1, 24);
      ctx.fillStyle = 'rgba(236, 72, 153, 0.11)';
      for (let i = 0; i < maxGaps; i += 1) {
        const a = childLayoutBounds(orderedInFlow[i]!);
        const b = childLayoutBounds(orderedInFlow[i + 1]!);
        if (isHoriz) {
          const sameRow = a.top <= b.bottom + 0.5 && a.bottom >= b.top - 0.5;
          const gapStart = Math.min(a.right, b.right);
          const gapEnd = Math.max(a.left, b.left);
          if (sameRow && gapEnd - gapStart > 0.5) {
            const top = Math.min(a.top, b.top);
            const bottom = Math.max(a.bottom, b.bottom);
            ctx.fillRect(gapStart, top, gapEnd - gapStart, bottom - top);
          }
        } else {
          const gapStart = Math.min(a.bottom, b.bottom);
          const gapEnd = Math.max(a.top, b.top);
          if (gapEnd - gapStart > 0.5) {
            const left = Math.min(a.left, b.left);
            const right = Math.max(a.right, b.right);
            ctx.fillRect(left, gapStart, right - left, gapEnd - gapStart);
          }
        }
      }
    }

    // Figma-style direct-manipulation Gap & Padding handle pills (for single-selected Auto Layout frame)
    if (selection.length === 1) {
      const handles = computeAutoLayoutHandles(nodes, id, camera.zoom, variables);
      for (const h of handles) {
        const isActive = activeHandleId === h.id;
        const isGap = h.kind === 'gap' || h.kind === 'row-gap';
        if (isActive && h.bandRect.width > 0.25 && h.bandRect.height > 0.25) {
          ctx.fillStyle = isGap
            ? 'rgba(236, 72, 153, 0.28)'
            : 'rgba(139, 92, 246, 0.24)';
          ctx.fillRect(h.bandRect.x, h.bandRect.y, h.bandRect.width, h.bandRect.height);
        }
        const thick = (isActive ? 4 : 2.5) * pixel;
        const len = h.pillLength;
        const pillW = h.barOrientation === 'horizontal' ? len : thick;
        const pillH = h.barOrientation === 'vertical' ? len : thick;
        const px = h.pillCenter.x - pillW / 2;
        const py = h.pillCenter.y - pillH / 2;
        const radius = Math.min(pillW, pillH) / 2;

        ctx.fillStyle = isGap
          ? isActive
            ? '#F43F5E'
            : 'rgba(236, 72, 153, 0.92)'
          : isActive
            ? '#A78BFA'
            : 'rgba(139, 92, 246, 0.78)';
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(px, py, pillW, pillH, radius);
        } else if (typeof ctx.arcTo === 'function') {
          ctx.moveTo(px + radius, py);
          ctx.arcTo(px + pillW, py, px + pillW, py + pillH, radius);
          ctx.arcTo(px + pillW, py + pillH, px, py + pillH, radius);
          ctx.arcTo(px, py + pillH, px, py, radius);
          ctx.arcTo(px, py, px + pillW, py, radius);
          ctx.closePath();
        } else {
          ctx.rect(px, py, pillW, pillH);
        }
        ctx.fill();

        if (isActive) {
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = pixel;
          ctx.stroke();
        }
      }
    }

    if (!hasInFlowChild && innerW > 16 && innerH > 16) {
      ctx.strokeStyle = 'rgba(139, 92, 246, 0.62)';
      ctx.lineWidth = pixel;
      ctx.setLineDash([6 * pixel, 4 * pixel]);
      ctx.strokeRect(pLeft, pTop, innerW, innerH);
      ctx.setLineDash([]);
    }

    ctx.restore();
  }

  // Screen-space badges (v53.1): fixed CSS-pixel size, horizontal text,
  // readable at any zoom. Anchored to the frame corners projected to screen.
  if (typeof ctx.save === 'function') ctx.save();
  for (const id of selection) {
    const node = nodes[id];
    if (node === undefined || node.type !== 'frame' || !isAutoLayoutFrame(node)) {
      continue;
    }
    const world = worldMatrix(nodes, id);
    const corners = [
      worldToScreen(camera, applyToPoint(world, { x: 0, y: 0 })),
      worldToScreen(camera, applyToPoint(world, { x: node.size.width, y: 0 })),
      worldToScreen(camera, applyToPoint(world, { x: node.size.width, y: node.size.height })),
      worldToScreen(camera, applyToPoint(world, { x: 0, y: node.size.height })),
    ];
    // Anchor badges to the two topmost *real* projected corners of the rotated
    // frame (never the empty AABB corner floating in thin air above a tilted bar,
    // and never the bottom-right corner when rotated ~180°).
    const byTop = [...corners].sort((a, b) => (Math.abs(a.y - b.y) > 0.5 ? a.y - b.y : a.x - b.x));
    const topA = byTop[0]!;
    const topB = byTop[1]!;
    const isFlatTop = Math.abs(topB.y - topA.y) <= Math.max(48, Math.abs(topB.x - topA.x) * 0.35);
    const topLeft = isFlatTop ? (topA.x <= topB.x ? topA : topB) : topA;
    const topRight = isFlatTop ? (topA.x <= topB.x ? topB : topA) : topA;

    paintScreenBadge(
      ctx,
      topLeft,
      autoLayoutBadgeLabel(
        node.layoutMode,
        node.layoutReverse === true,
        node.layoutMode === 'grid' ? effectiveGridColumns(node) : undefined,
      ),
      AUTO_LAYOUT_ACCENT,
      'left',
    );

    const overflow = autoLayoutOverflowInfo(nodes, id);
    if (
      overflow !== null &&
      (overflow.top > 0.5 ||
        overflow.right > 0.5 ||
        overflow.bottom > 0.5 ||
        overflow.left > 0.5)
    ) {
      paintScreenBadge(ctx, topRight, 'Overflow', AUTO_LAYOUT_OVERFLOW_ACCENT, 'right');
    }

    const hasInFlowChild = node.children.some((childId) => {
      const child = nodes[childId];
      return child !== undefined && child.visible && (child.layoutPositioning ?? 'auto') !== 'absolute';
    });
    if (!hasInFlowChild) {
      const centerWorld = applyToPoint(world, {
        x: node.size.width / 2,
        y: node.size.height / 2,
      });
      const center = worldToScreen(camera, centerWorld);
      const frameWidth = node.size.width * camera.zoom;
      const frameHeight = node.size.height * camera.zoom;
      if (frameWidth >= 110 && frameHeight >= 58) {
        paintEmptyContainerAffordance(ctx, center);
      }
    }
  }
  if (typeof ctx.restore === 'function') ctx.restore();

  if (dropIndicator !== null) {
    const frame = nodes[dropIndicator.frameId];
    if (frame !== undefined && frame.type === 'frame') {
      ctx.save();
      applyMatrix(ctx, cameraMatrix(camera));
      applyMatrix(ctx, worldMatrix(nodes, frame.id));

      const ignoreAutoLayout = dropIndicator.positioning === 'absolute';
      const dropAccent = ignoreAutoLayout ? AUTO_LAYOUT_IGNORE_ACCENT : AUTO_LAYOUT_ACCENT;
      // Highlight target Auto Layout container border. The amber dashed state
      // tells the user that Ctrl/Cmd+Shift will place the item as Absolute,
      // rather than silently changing the meaning of the drop.
      ctx.strokeStyle = dropAccent;
      ctx.lineWidth = 2 * pixel;
      if (ignoreAutoLayout) ctx.setLineDash([6 * pixel, 4 * pixel]);
      ctx.strokeRect(0, 0, frame.size.width, frame.size.height);
      if (ignoreAutoLayout) ctx.setLineDash([]);

      // Draw insertion bar
      ctx.beginPath();
      ctx.moveTo(dropIndicator.start.x, dropIndicator.start.y);
      ctx.lineTo(dropIndicator.end.x, dropIndicator.end.y);
      ctx.strokeStyle = dropAccent;
      ctx.lineWidth = 2.5 * pixel;
      if (ignoreAutoLayout) ctx.setLineDash([6 * pixel, 4 * pixel]);
      ctx.stroke();
      if (ignoreAutoLayout) ctx.setLineDash([]);

      // Draw circular end caps on the insertion bar
      const r = 3.5 * pixel;
      for (const pt of [dropIndicator.start, dropIndicator.end]) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
        ctx.fillStyle = '#FFFFFF';
        ctx.fill();
        ctx.lineWidth = 2 * pixel;
        ctx.strokeStyle = dropAccent;
        ctx.stroke();
      }

      ctx.restore();
    }
  }
}

export interface PrototypeWireDraft {
  readonly sourceNodeId: NodeId;
  readonly cursorWorld: Vec2;
  readonly targetFrameId: NodeId | null;
  readonly rewireInteractionId?: string | undefined;
}

const PROTOTYPE_BLUE = '#3B82F6';
const PROTOTYPE_BLUE_STRONG = '#2563EB';
const PROTOTYPE_BLUE_DIM = 'rgba(59, 130, 246, 0.45)';
const PROTOTYPE_BLUE_SOFT = 'rgba(59, 130, 246, 0.14)';
const VARIANT_PURPLE = '#A855F7';
const VARIANT_PURPLE_STRONG = '#9333EA';
const VARIANT_PURPLE_DIM = 'rgba(168, 85, 247, 0.48)';
const VARIANT_PURPLE_SOFT = 'rgba(168, 85, 247, 0.14)';

function triggerShortLabel(trigger: PrototypeTrigger): string {
  switch (trigger) {
    case 'click':
      return 'Click';
    case 'hover':
      return 'Hover';
    case 'press':
      return 'Press';
    case 'mouse-enter':
      return 'Enter';
    case 'mouse-leave':
      return 'Leave';
    case 'after-delay':
      return 'Delay';
    case 'key-down':
      return 'Key';
    case 'drag':
      return 'Drag';
    case 'scroll-threshold':
      return 'Scroll';
  }
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function drawWireArrowhead(
  ctx: CanvasRenderingContext2D,
  tip: Vec2,
  tangent: Vec2,
  size: number,
  color: string,
): void {
  const angle = Math.atan2(tangent.y, tangent.x);
  const spread = Math.PI / 6;
  ctx.beginPath();
  ctx.moveTo(tip.x, tip.y);
  ctx.lineTo(
    tip.x - size * Math.cos(angle - spread),
    tip.y - size * Math.sin(angle - spread),
  );
  ctx.lineTo(
    tip.x - size * Math.cos(angle + spread),
    tip.y - size * Math.sin(angle + spread),
  );
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

/**
 * Paints Figma-style Prototype Mode overlays on the canvas:
 * 1. Flow Starting Point badges (`▶ Flow 1`) above top-level flow start artboards.
 * 2. Smooth cubic Bézier connection noodles with source ports & arrowheads.
 * 3. Draggable right-edge blue `+` port handle on the selected layer.
 * 4. Live rubber-band wire & target artboard highlight while dragging a connection.
 */
export function paintPrototypeOverlay(
  ctx: CanvasRenderingContext2D,
  nodes: NodeMap,
  rootId: NodeId,
  flows: PrototypeFlowMap | undefined,
  selection: readonly NodeId[],
  selectedInteractionId: string | null,
  draftWire: PrototypeWireDraft | null,
  camera: Camera,
): void {
  const pixel = 1 / Math.max(camera.zoom, 0.05);
  const selectionSet = new Set(selection);
  const connections = collectPrototypeConnections(nodes, rootId);

  ctx.save();
  applyMatrix(ctx, cameraMatrix(camera));

  // 0. Paint Figma-style dashed purple outlines & `❖` badges on all Variant Sets.
  const variantSets = listVariantSets(nodes, rootId);
  for (const vset of variantSets) {
    const isSetSelected = selectionSet.has(vset.id);
    ctx.save();
    applyMatrix(ctx, worldMatrix(nodes, vset.id));
    ctx.strokeStyle = isSetSelected ? VARIANT_PURPLE_STRONG : VARIANT_PURPLE;
    ctx.lineWidth = (isSetSelected ? 2 : 1.5) * pixel;
    ctx.setLineDash([6 * pixel, 4 * pixel]);
    drawRoundedRectPath(ctx, 0, 0, vset.size.width, vset.size.height, 8 * pixel);
    ctx.stroke();
    ctx.setLineDash([]);

    const badgeLabel = `❖ ${vset.name}`;
    const fontPx = 10.5 * pixel;
    ctx.font = `600 ${fontPx}px Inter, system-ui, sans-serif`;
    const textW =
      typeof ctx.measureText === 'function'
        ? ctx.measureText(badgeLabel).width
        : badgeLabel.length * 6.2 * pixel;
    const badgeH = 19 * pixel;
    const badgeW = textW + 14 * pixel;
    const bx = 0;
    const by = -badgeH - 5 * pixel;
    drawRoundedRectPath(ctx, bx, by, badgeW, badgeH, 5 * pixel);
    ctx.fillStyle = isSetSelected ? VARIANT_PURPLE_STRONG : '#2E1065';
    ctx.fill();
    ctx.lineWidth = 1.1 * pixel;
    ctx.strokeStyle = VARIANT_PURPLE;
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(badgeLabel, bx + 7 * pixel, by + badgeH / 2 + 0.5 * pixel);
    ctx.restore();
  }

  // 1. Highlight target frame when dragging a live connection wire.
  const draftSourceVariantOwner =
    draftWire !== null ? owningVariantSet(nodes, draftWire.sourceNodeId) : null;
  const draftIsVariantWire =
    draftWire !== null &&
    draftSourceVariantOwner !== null &&
    draftWire.targetFrameId !== null &&
    nodes[draftWire.targetFrameId]?.parent === draftSourceVariantOwner.variantSetId;

  if (draftWire !== null && draftWire.targetFrameId !== null) {
    const targetNode = nodes[draftWire.targetFrameId];
    if (targetNode !== undefined && targetNode.type === 'frame') {
      ctx.save();
      applyMatrix(ctx, worldMatrix(nodes, targetNode.id));
      ctx.fillStyle = draftIsVariantWire ? VARIANT_PURPLE_SOFT : PROTOTYPE_BLUE_SOFT;
      ctx.strokeStyle = draftIsVariantWire ? VARIANT_PURPLE : PROTOTYPE_BLUE;
      ctx.lineWidth = 2.5 * pixel;
      ctx.beginPath();
      ctx.rect(0, 0, targetNode.size.width, targetNode.size.height);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  // 2. Paint all connection noodles (unselected dimmed first, active/selected on top).
  const ordered = [...connections].sort((a, b) => {
    const aActive =
      a.interactionId === selectedInteractionId || selectionSet.has(a.sourceNodeId) ? 1 : 0;
    const bActive =
      b.interactionId === selectedInteractionId || selectionSet.has(b.sourceNodeId) ? 1 : 0;
    return aActive - bActive;
  });

  for (const conn of ordered) {
    if (draftWire?.rewireInteractionId === conn.interactionId) continue;
    const geom = computeConnectionGeometry(nodes, conn.sourceNodeId, conn.targetId);
    if (geom === null) continue;
    const isSelected = conn.interactionId === selectedInteractionId;
    const isFromSelection = selectionSet.has(conn.sourceNodeId);
    const active = isSelected || isFromSelection;
    const isChangeTo = conn.action === 'change-to';
    const strokeColor = isChangeTo
      ? isSelected
        ? VARIANT_PURPLE_STRONG
        : isFromSelection
          ? VARIANT_PURPLE
          : VARIANT_PURPLE_DIM
      : isSelected
        ? PROTOTYPE_BLUE_STRONG
        : isFromSelection
          ? PROTOTYPE_BLUE
          : PROTOTYPE_BLUE_DIM;
    const accentColor = isChangeTo ? VARIANT_PURPLE : PROTOTYPE_BLUE;
    const strongColor = isChangeTo ? VARIANT_PURPLE_STRONG : PROTOTYPE_BLUE_STRONG;

    ctx.beginPath();
    ctx.moveTo(geom.start.x, geom.start.y);
    ctx.bezierCurveTo(
      geom.cp1.x,
      geom.cp1.y,
      geom.cp2.x,
      geom.cp2.y,
      geom.end.x,
      geom.end.y,
    );
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = (isSelected ? 2.6 : active ? 2 : 1.5) * pixel;
    if (conn.action === 'open-overlay' || conn.action === 'swap-overlay') {
      ctx.setLineDash([6 * pixel, 4 * pixel]);
    } else {
      ctx.setLineDash([]);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Source circle port
    ctx.beginPath();
    ctx.arc(geom.start.x, geom.start.y, (active ? 4.2 : 3.2) * pixel, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = 1.8 * pixel;
    ctx.strokeStyle = strokeColor;
    ctx.stroke();

    // Destination arrowhead (with subtle draggable halo on selected wire)
    if (isSelected) {
      ctx.beginPath();
      ctx.arc(geom.end.x, geom.end.y, 7.5 * pixel, 0, Math.PI * 2);
      ctx.fillStyle = isChangeTo ? VARIANT_PURPLE_SOFT : 'rgba(37, 99, 235, 0.16)';
      ctx.fill();
      ctx.lineWidth = 1.4 * pixel;
      ctx.strokeStyle = accentColor;
      ctx.stroke();
    }
    drawWireArrowhead(ctx, geom.end, geom.endTangent, (active ? 10 : 8) * pixel, strokeColor);

    // Midpoint trigger pill on active/selected wires only when there is enough screen room
    const screenSpan = Math.hypot(geom.end.x - geom.start.x, geom.end.y - geom.start.y) * camera.zoom;
    if (active && screenSpan >= 72) {
      const label =
        conn.action === 'open-overlay'
          ? `${triggerShortLabel(conn.trigger)} · Overlay`
          : isChangeTo
            ? `${triggerShortLabel(conn.trigger)} · Change to`
            : triggerShortLabel(conn.trigger);
      const fontPx = 10 * pixel;
      ctx.font = `600 ${fontPx}px Inter, system-ui, sans-serif`;
      const textWidth =
        typeof ctx.measureText === 'function'
          ? ctx.measureText(label).width
          : label.length * 6 * pixel;
      const padX = 7 * pixel;
      const pillW = textWidth + padX * 2;
      const pillH = 18 * pixel;
      const px = geom.midpoint.x - pillW / 2;
      const py = geom.midpoint.y - pillH / 2;
      drawRoundedRectPath(ctx, px, py, pillW, pillH, 9 * pixel);
      ctx.fillStyle = isSelected ? strongColor : '#181822';
      ctx.fill();
      ctx.lineWidth = 1.2 * pixel;
      ctx.strokeStyle = accentColor;
      ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, geom.midpoint.x, geom.midpoint.y + 0.5 * pixel);
    }
  }

  // 3. Paint live rubber-band wire while dragging from the `+` connector handle.
  if (draftWire !== null) {
    const target: NodeId | Vec2 = draftWire.targetFrameId ?? draftWire.cursorWorld;
    const geom = computeConnectionGeometry(nodes, draftWire.sourceNodeId, target);
    const wireColor = draftIsVariantWire ? VARIANT_PURPLE : PROTOTYPE_BLUE;
    if (geom !== null) {
      ctx.beginPath();
      ctx.moveTo(geom.start.x, geom.start.y);
      ctx.bezierCurveTo(
        geom.cp1.x,
        geom.cp1.y,
        geom.cp2.x,
        geom.cp2.y,
        geom.end.x,
        geom.end.y,
      );
      ctx.strokeStyle = wireColor;
      ctx.lineWidth = 2.2 * pixel;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(geom.start.x, geom.start.y, 4.5 * pixel, 0, Math.PI * 2);
      ctx.fillStyle = wireColor;
      ctx.fill();

      drawWireArrowhead(ctx, geom.end, geom.endTangent, 10 * pixel, wireColor);
    }
  }

  // 4. Paint Flow Starting Point badges above flow start artboards.
  if (flows !== undefined) {
    for (const flow of Object.values(flows)) {
      const rect = flowBadgeWorldRect(nodes, flow, camera.zoom);
      if (rect === null) continue;
      const selectedFlow = selectionSet.has(flow.startFrameId);
      drawRoundedRectPath(ctx, rect.x, rect.y, rect.width, rect.height, 6 * pixel);
      ctx.fillStyle = selectedFlow ? PROTOTYPE_BLUE_STRONG : '#1E293B';
      ctx.fill();
      ctx.lineWidth = 1.2 * pixel;
      ctx.strokeStyle = PROTOTYPE_BLUE;
      ctx.stroke();

      // Small play triangle
      const triX = rect.x + 8 * pixel;
      const triCy = rect.y + rect.height / 2;
      const triS = 4 * pixel;
      ctx.beginPath();
      ctx.moveTo(triX, triCy - triS);
      ctx.lineTo(triX + triS * 1.5, triCy);
      ctx.lineTo(triX, triCy + triS);
      ctx.closePath();
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();

      ctx.font = `600 ${11 * pixel}px Inter, system-ui, sans-serif`;
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(flow.name, triX + triS * 2.4, triCy + 0.5 * pixel);
    }
  }

  // 5. Paint draggable `+` connector port handle on the single selected node.
  if (selection.length === 1) {
    const singleId = selection[0]!;
    const port = prototypeHandleWorldPosition(nodes, singleId);
    if (port !== null) {
      const r = PROTOTYPE_HANDLE_RADIUS_PX * pixel;
      ctx.beginPath();
      ctx.arc(port.x, port.y, r, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.lineWidth = 2 * pixel;
      ctx.strokeStyle = PROTOTYPE_BLUE;
      ctx.stroke();

      // Plus glyph inside port
      const arm = 3.2 * pixel;
      ctx.beginPath();
      ctx.moveTo(port.x - arm, port.y);
      ctx.lineTo(port.x + arm, port.y);
      ctx.moveTo(port.x, port.y - arm);
      ctx.lineTo(port.x, port.y + arm);
      ctx.lineWidth = 1.6 * pixel;
      ctx.strokeStyle = PROTOTYPE_BLUE_STRONG;
      ctx.stroke();
    }
  }

  ctx.restore();
}

/**
 * Paints a dashed horizontal "Fold Line" (Viewport Height indicator) across every
 * visible artboard whose `viewportHeight` is strictly shorter than its full height.
 * Visible in both Design and Prototype modes so designers can compose above-the-fold
 * hero sections accurately on tall landing pages.
 */
/**
 * Hit-tests the horizontal Viewport Fold Line (and its right-edge `Fold · Npx` pill)
 * on every visible artboard so users can grab and drag the fold height directly on canvas
 * with an `ns-resize` cursor instead of typing numbers.
 */
export function hitViewportFoldLine(
  nodes: NodeMap,
  rootId: NodeId,
  worldPoint: Vec2,
  camera: Camera,
): NodeId | null {
  const root = nodes[rootId];
  if (root === undefined) return null;
  const pixel = 1 / Math.max(camera.zoom, 0.05);
  const hitHalfY = 8 * pixel;
  const overhang = 10 * pixel;

  // Iterate reverse paint order so topmost artboard wins on overlap.
  for (let i = root.children.length - 1; i >= 0; i--) {
    const childId = root.children[i];
    if (childId === undefined) continue;
    const node = nodes[childId];
    if (
      node === undefined ||
      !node.visible ||
      node.locked ||
      node.type !== 'frame' ||
      !node.isArtboard ||
      node.viewportHeight === undefined ||
      node.viewportHeight <= 0 ||
      node.viewportHeight >= node.size.height - 1
    ) {
      continue;
    }

    const wm = worldMatrix(nodes, node.id);
    const localX = worldPoint.x - wm.e;
    const localY = worldPoint.y - wm.f;
    const foldY = node.viewportHeight;
    const width = node.size.width;
    const minX = -overhang - 4 * pixel;
    const maxX = width + overhang + 4 * pixel;

    if (localX >= minX && localX <= maxX && Math.abs(localY - foldY) <= hitHalfY) {
      return node.id;
    }
  }
  return null;
}

export function paintViewportFoldLines(
  ctx: CanvasRenderingContext2D,
  nodes: NodeMap,
  rootId: NodeId,
  camera: Camera,
  options?: {
    readonly hoveredArtboardId?: NodeId | null | undefined;
    readonly draggingArtboardId?: NodeId | null | undefined;
    readonly draggingHeight?: number | null | undefined;
  },
): void {
  const root = nodes[rootId];
  if (root === undefined) return;
  const pixel = 1 / Math.max(camera.zoom, 0.05);
  const hoveredId = options?.hoveredArtboardId ?? null;
  const draggingId = options?.draggingArtboardId ?? null;
  const draggingHeight = options?.draggingHeight ?? null;

  ctx.save();
  applyMatrix(ctx, cameraMatrix(camera));

  for (const childId of root.children) {
    const node = nodes[childId];
    if (
      node === undefined ||
      !node.visible ||
      node.type !== 'frame' ||
      !node.isArtboard
    ) {
      continue;
    }
    const isDragging = draggingId === node.id && draggingHeight !== null;
    const rawFoldY = isDragging ? draggingHeight : node.viewportHeight;
    if (
      rawFoldY === undefined ||
      rawFoldY <= 0 ||
      (!isDragging && rawFoldY >= node.size.height - 1)
    ) {
      continue;
    }

    const foldY = Math.max(1, Math.min(node.size.height, rawFoldY));
    const width = node.size.width;
    const isActive = isDragging || hoveredId === node.id;
    ctx.save();
    applyMatrix(ctx, worldMatrix(nodes, node.id));

    // Crisp dashed cyan fold line extending slightly beyond edges; thickens & brightens when hovered/dragged
    const overhang = 10 * pixel;
    ctx.beginPath();
    ctx.moveTo(-overhang, foldY);
    ctx.lineTo(width + overhang, foldY);
    ctx.strokeStyle = isActive ? 'rgba(56, 189, 248, 1)' : 'rgba(56, 189, 248, 0.85)';
    ctx.lineWidth = (isActive ? 2 : 1.25) * pixel;
    ctx.setLineDash(isDragging ? [] : [6 * pixel, 4 * pixel]);
    ctx.stroke();
    ctx.setLineDash([]);

    // Center subtle grab grip on hover/drag so affordance is immediately unmistakable
    if (isActive) {
      const gripW = 28 * pixel;
      const gripH = 6 * pixel;
      drawRoundedRectPath(ctx, width / 2 - gripW / 2, foldY - gripH / 2, gripW, gripH, 3 * pixel);
      ctx.fillStyle = '#0EA5E9';
      ctx.fill();
      ctx.lineWidth = 1 * pixel;
      ctx.strokeStyle = '#E0F2FE';
      ctx.stroke();
    }

    // Compact fold pill anchored cleanly inside the right edge (never clipped by Inspector)
    const label = `Fold · ${Math.round(foldY)}px`;
    const fontPx = 10 * pixel;
    ctx.font = `600 ${fontPx}px Inter, system-ui, sans-serif`;
    const textW =
      typeof ctx.measureText === 'function'
        ? ctx.measureText(label).width
        : label.length * 5.8 * pixel;
    const pillW = textW + 14 * pixel;
    const pillH = 19 * pixel;
    const px = Math.max(6 * pixel, width - pillW - 8 * pixel);
    const py = foldY - pillH / 2;
    drawRoundedRectPath(ctx, px, py, pillW, pillH, 5 * pixel);
    ctx.fillStyle = isActive ? 'rgba(14, 165, 233, 0.96)' : 'rgba(14, 23, 38, 0.92)';
    ctx.fill();
    ctx.lineWidth = 1 * pixel;
    ctx.strokeStyle = isActive ? '#E0F2FE' : 'rgba(56, 189, 248, 0.72)';
    ctx.stroke();
    ctx.fillStyle = isActive ? '#082F49' : '#7DD3FC';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, px + 7 * pixel, foldY + 0.5 * pixel);

    ctx.restore();
  }

  ctx.restore();
}

export interface MotionPathOverlayAnchor {
  readonly nodeId: NodeId;
  readonly timeMs: number;
  readonly worldPoint: Vec2;
  readonly localX: number;
  readonly localY: number;
  readonly spatialInWorld?: Vec2 | undefined;
  readonly spatialOutWorld?: Vec2 | undefined;
}

export interface MotionPathOverlaySample {
  readonly nodeId: NodeId;
  readonly points: readonly Vec2[];
  readonly keyframePoints: readonly Vec2[];
  readonly keyframeAnchors?: readonly MotionPathOverlayAnchor[];
  readonly isSelected: boolean;
}

export interface OnionSkinGhostBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly cornerRadius: number;
  readonly kind: 'prev' | 'next';
}

/**
 * EcoMotion Stage Overlay: renders After Effects-style motion trajectory curves with
 * uniform-time velocity dots (denser = slower, wider = faster), direction arrow,
 * draggable spatial keyframe anchors, and optional onion-skin pose ghosts.
 */
export function paintMotionPathsOverlay(
  ctx: CanvasRenderingContext2D,
  paths: readonly MotionPathOverlaySample[],
  ghosts: readonly OnionSkinGhostBox[],
  camera: Camera,
): void {
  if (paths.length === 0 && ghosts.length === 0) return;
  const pixel = 1 / Math.max(camera.zoom, 0.05);

  ctx.save();
  applyMatrix(ctx, cameraMatrix(camera));

  // 1. Onion-skin previous/next pose ghosts (sky = previous, amber = next)
  for (const ghost of ghosts) {
    if (ghost.width <= 0 || ghost.height <= 0) continue;
    ctx.save();
    drawRoundedRectPath(
      ctx,
      ghost.x,
      ghost.y,
      ghost.width,
      ghost.height,
      Math.min(ghost.cornerRadius, ghost.width / 2, ghost.height / 2),
    );
    ctx.fillStyle =
      ghost.kind === 'prev' ? 'rgba(56, 189, 248, 0.12)' : 'rgba(245, 158, 11, 0.12)';
    ctx.fill();
    ctx.lineWidth = 1.25 * pixel;
    ctx.setLineDash([4 * pixel, 3 * pixel]);
    ctx.strokeStyle =
      ghost.kind === 'prev' ? 'rgba(56, 189, 248, 0.65)' : 'rgba(245, 158, 11, 0.65)';
    ctx.stroke();
    ctx.restore();
  }

  // 2. AE Motion trajectory paths, velocity-density dots, direction cue, & spatial anchors
  for (const item of paths) {
    if (item.points.length < 2) continue;
    ctx.save();

    // Subtle crisp trajectory line
    ctx.beginPath();
    ctx.moveTo(item.points[0]!.x, item.points[0]!.y);
    for (let i = 1; i < item.points.length; i++) {
      ctx.lineTo(item.points[i]!.x, item.points[i]!.y);
    }
    ctx.lineWidth = (item.isSelected ? 1.6 : 1.1) * pixel;
    ctx.strokeStyle = item.isSelected
      ? 'rgba(56, 189, 248, 0.72)'
      : 'rgba(96, 165, 250, 0.34)';
    ctx.stroke();

    // Uniform-time velocity dots: natural AE visual cue for acceleration & deceleration
    ctx.fillStyle = item.isSelected
      ? 'rgba(56, 189, 248, 0.96)'
      : 'rgba(148, 163, 184, 0.55)';
    const dotStep = item.isSelected ? 1 : 2;
    const dotR = (item.isSelected ? 1.85 : 1.3) * pixel;
    for (let i = dotStep; i < item.points.length - 1; i += dotStep) {
      const pt = item.points[i]!;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, dotR, 0, Math.PI * 2);
      ctx.fill();
    }

    // Subtle direction chevron near end of trajectory for selected layer
    if (item.isSelected && item.points.length >= 3) {
      const tip = item.points[item.points.length - 1]!;
      const prev = item.points[item.points.length - 2]!;
      const dx = tip.x - prev.x;
      const dy = tip.y - prev.y;
      const len = Math.hypot(dx, dy);
      if (len > 0.5) {
        const ux = dx / len;
        const uy = dy / len;
        const back = 9 * pixel;
        const wing = 4.2 * pixel;
        const bx = tip.x - ux * back;
        const by = tip.y - uy * back;
        ctx.beginPath();
        ctx.moveTo(bx - uy * wing, by + ux * wing);
        ctx.lineTo(tip.x - ux * (4 * pixel), tip.y - uy * (4 * pixel));
        ctx.lineTo(bx + uy * wing, by - ux * wing);
        ctx.lineWidth = 1.5 * pixel;
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.92)';
        ctx.stroke();
      }
    }

    // Draggable spatial keyframe anchor handles along trajectory
    const anchors = item.keyframePoints;
    const r = (item.isSelected ? 5.2 : 3.8) * pixel;
    for (let idx = 0; idx < anchors.length; idx++) {
      const kp = anchors[idx]!;
      if (idx === 0) {
        // Start spatial anchor: crisp ring
        ctx.beginPath();
        ctx.arc(kp.x, kp.y, r * 0.85, 0, Math.PI * 2);
        ctx.fillStyle = item.isSelected ? '#0ea5e9' : '#3b82f6';
        ctx.fill();
        ctx.lineWidth = 1.6 * pixel;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      } else {
        // Keyframe spatial anchor diamond
        ctx.beginPath();
        ctx.moveTo(kp.x, kp.y - r);
        ctx.lineTo(kp.x + r, kp.y);
        ctx.lineTo(kp.x, kp.y + r);
        ctx.lineTo(kp.x - r, kp.y);
        ctx.closePath();
        ctx.fillStyle = item.isSelected ? '#38bdf8' : '#60a5fa';
        ctx.fill();
        ctx.lineWidth = 1.5 * pixel;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      }
    }

    // Spatial Bezier tangent handles on selected layer anchors
    if (item.isSelected && item.keyframeAnchors !== undefined) {
      const hr = 3.2 * pixel;
      for (const anchor of item.keyframeAnchors) {
        const arms: readonly (Vec2 | undefined)[] = [anchor.spatialInWorld, anchor.spatialOutWorld];
        for (const handle of arms) {
          if (handle === undefined) continue;
          const dist = Math.hypot(handle.x - anchor.worldPoint.x, handle.y - anchor.worldPoint.y);
          if (dist < 0.5) continue;
          ctx.beginPath();
          ctx.moveTo(anchor.worldPoint.x, anchor.worldPoint.y);
          ctx.lineTo(handle.x, handle.y);
          ctx.lineWidth = 1.15 * pixel;
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(handle.x, handle.y, hr, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.fill();
          ctx.lineWidth = 1.2 * pixel;
          ctx.strokeStyle = '#0ea5e9';
          ctx.stroke();
        }
      }
    }

    ctx.restore();
  }

  ctx.restore();
}




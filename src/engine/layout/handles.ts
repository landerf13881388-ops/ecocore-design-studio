import type { VariableMap } from '../document/variables';
import { applyToPoint, invert } from '../math/matrix';
import type { Vec2 } from '../math/vec2';
import type { NodeId } from '../scene/ids';
import { isAutoLayoutFrame, type FrameNode, type LayoutPadding, type SceneNode } from '../scene/node';
import { worldMatrix, type NodeMap } from '../scene/scene';
import {
  childLayoutBounds,
  effectiveCounterSpacing,
  effectiveItemSpacing,
  effectivePadding,
  isInFlowChild,
} from './autolayout';

export type AutoLayoutHandleKind =
  | 'gap'
  | 'row-gap'
  | 'padding-top'
  | 'padding-right'
  | 'padding-bottom'
  | 'padding-left';

export interface LocalRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface AutoLayoutHandle {
  readonly id: string;
  readonly frameId: NodeId;
  readonly kind: AutoLayoutHandleKind;
  readonly axis: 'x' | 'y';
  /** Drag direction sign in frame-local coordinates that increases the value (`+1` or `-1`). */
  readonly sign: 1 | -1;
  /** Orientation of the visual pill bar (`'vertical'` bar for horizontal drag, `'horizontal'` bar for vertical drag). */
  readonly barOrientation: 'horizontal' | 'vertical';
  /** Shaded region in frame-local space highlighted when hovering or dragging this handle. */
  readonly bandRect: LocalRect;
  /** Centre of the interactive pill bar in frame-local coordinates. */
  readonly pillCenter: Vec2;
  /** Visual pill length in frame-local units. */
  readonly pillLength: number;
  /** Current value of the spacing/padding property in document units. */
  readonly value: number;
  /** CSS cursor for hover feedback. */
  readonly cursor: 'ew-resize' | 'ns-resize';
}

export interface AutoLayoutHandleDragResult {
  readonly patch: {
    readonly itemSpacing?: number;
    readonly counterAxisSpacing?: number;
    readonly padding?: [number, number, number, number];
  };
  readonly hudLabel: string;
  readonly value: number;
}

function groupRows(nodes: readonly SceneNode[]): Array<{
  readonly items: Array<{ readonly node: SceneNode; readonly bounds: ReturnType<typeof childLayoutBounds> }>;
  top: number;
  bottom: number;
  left: number;
  right: number;
}> {
  const rows: Array<{
    readonly items: Array<{ readonly node: SceneNode; readonly bounds: ReturnType<typeof childLayoutBounds> }>;
    top: number;
    bottom: number;
    left: number;
    right: number;
  }> = [];
  for (const node of nodes) {
    const b = childLayoutBounds(node);
    const prev = rows[rows.length - 1];
    if (prev === undefined) {
      rows.push({
        items: [{ node, bounds: b }],
        top: b.top,
        bottom: b.bottom,
        left: b.left,
        right: b.right,
      });
      continue;
    }
    const lastInRow = prev.items[prev.items.length - 1]!;
    const sameRow =
      b.top <= prev.bottom + 0.5 &&
      b.bottom >= prev.top - 0.5 &&
      b.left >= lastInRow.bounds.left - 0.5;
    if (sameRow) {
      prev.items.push({ node, bounds: b });
      prev.top = Math.min(prev.top, b.top);
      prev.bottom = Math.max(prev.bottom, b.bottom);
      prev.left = Math.min(prev.left, b.left);
      prev.right = Math.max(prev.right, b.right);
    } else {
      rows.push({
        items: [{ node, bounds: b }],
        top: b.top,
        bottom: b.bottom,
        left: b.left,
        right: b.right,
      });
    }
  }
  return rows;
}

/**
 * Computes all interactive on-canvas Auto Layout handles (pink Gap / Row-Gap bars
 * and purple Padding edge bars) in `frameId`'s local coordinate space.
 */
export function computeAutoLayoutHandles(
  nodes: NodeMap,
  frameId: NodeId,
  zoom: number,
  variables: VariableMap = {},
): AutoLayoutHandle[] {
  const frame = nodes[frameId];
  if (!isAutoLayoutFrame(frame)) return [];

  const safeZoom = Math.max(0.05, zoom);
  const handles: AutoLayoutHandle[] = [];
  const [padTop, padRight, padBottom, padLeft] = effectivePadding(frame, variables);
  const gap = effectiveItemSpacing(frame, variables);
  const rowGap = effectiveCounterSpacing(frame, variables);
  const fw = frame.size.width;
  const fh = frame.size.height;

  // Hide handles when the frame is too tiny on screen to avoid colliding with resize handles
  if (fw * safeZoom < 28 || fh * safeZoom < 28) return [];

  const defaultPillLen = 14 / safeZoom;
  const edgeInset = 8 / safeZoom;

  // 1. Padding handles (4 sides) — inset cleanly inside each padding zone so they
  // never collide with the outer frame resize handles.
  const padDefs: ReadonlyArray<{
    readonly kind: AutoLayoutHandleKind;
    readonly value: number;
    readonly axis: 'x' | 'y';
    readonly sign: 1 | -1;
    readonly barOrientation: 'horizontal' | 'vertical';
    readonly cursor: 'ew-resize' | 'ns-resize';
    readonly bandRect: LocalRect;
    readonly pillCenter: Vec2;
    readonly maxLen: number;
  }> = [
    {
      kind: 'padding-top',
      value: padTop,
      axis: 'y',
      sign: 1,
      barOrientation: 'horizontal',
      cursor: 'ns-resize',
      bandRect: { x: 0, y: 0, width: fw, height: Math.max(0, padTop) },
      pillCenter: {
        x: padTop * safeZoom < 18 && fw * safeZoom > 96 ? fw / 2 - 22 / safeZoom : fw / 2,
        y: padTop > 2 / safeZoom ? Math.min(padTop / 2, fh * 0.25) : Math.min(edgeInset, fh * 0.2),
      },
      maxLen: Math.max(6 / safeZoom, fw * 0.35),
    },
    {
      kind: 'padding-bottom',
      value: padBottom,
      axis: 'y',
      sign: -1,
      barOrientation: 'horizontal',
      cursor: 'ns-resize',
      bandRect: { x: 0, y: Math.max(0, fh - padBottom), width: fw, height: Math.max(0, padBottom) },
      pillCenter: {
        x: padBottom * safeZoom < 18 && fw * safeZoom > 96 ? fw / 2 - 22 / safeZoom : fw / 2,
        y:
          padBottom > 2 / safeZoom
            ? Math.max(fh - padBottom / 2, fh * 0.75)
            : Math.max(fh - edgeInset, fh * 0.8),
      },
      maxLen: Math.max(6 / safeZoom, fw * 0.35),
    },
    {
      kind: 'padding-left',
      value: padLeft,
      axis: 'x',
      sign: 1,
      barOrientation: 'vertical',
      cursor: 'ew-resize',
      bandRect: { x: 0, y: 0, width: Math.max(0, padLeft), height: fh },
      pillCenter: {
        x: padLeft > 2 / safeZoom ? Math.min(padLeft / 2, fw * 0.25) : Math.min(edgeInset, fw * 0.2),
        y: padLeft * safeZoom < 18 && fh * safeZoom > 96 ? fh / 2 - 22 / safeZoom : fh / 2,
      },
      maxLen: Math.max(6 / safeZoom, fh * 0.35),
    },
    {
      kind: 'padding-right',
      value: padRight,
      axis: 'x',
      sign: -1,
      barOrientation: 'vertical',
      cursor: 'ew-resize',
      bandRect: { x: Math.max(0, fw - padRight), y: 0, width: Math.max(0, padRight), height: fh },
      pillCenter: {
        x:
          padRight > 2 / safeZoom
            ? Math.max(fw - padRight / 2, fw * 0.75)
            : Math.max(fw - edgeInset, fw * 0.8),
        y: padRight * safeZoom < 18 && fh * safeZoom > 96 ? fh / 2 - 22 / safeZoom : fh / 2,
      },
      maxLen: Math.max(6 / safeZoom, fh * 0.35),
    },
  ];

  for (const def of padDefs) {
    handles.push({
      id: `${frameId}:${def.kind}`,
      frameId,
      kind: def.kind,
      axis: def.axis,
      sign: def.sign,
      barOrientation: def.barOrientation,
      bandRect: def.bandRect,
      pillCenter: def.pillCenter,
      pillLength: Math.min(defaultPillLen, def.maxLen),
      value: def.value,
      cursor: def.cursor,
    });
  }

  // 2. Gap & Row-Gap handles between adjacent in-flow children
  const rawInFlow = frame.children
    .map((id) => nodes[id])
    .filter((child): child is SceneNode => isInFlowChild(child));
  const inFlow = frame.layoutReverse === true ? [...rawInFlow].reverse() : rawInFlow;
  if (inFlow.length < 2) return handles;

  const mode = frame.layoutMode;
  if (mode === 'horizontal') {
    for (let i = 0; i + 1 < inFlow.length; i += 1) {
      const a = childLayoutBounds(inFlow[i]!);
      const b = childLayoutBounds(inFlow[i + 1]!);
      const span = b.left - a.right;
      const top = Math.min(a.top, b.top);
      const bottom = Math.max(a.bottom, b.bottom);
      const height = Math.max(4 / safeZoom, bottom - top);
      const midX = (a.right + b.left) / 2;
      const midY = (top + bottom) / 2;
      handles.push({
        id: `${frameId}:gap:${i}`,
        frameId,
        kind: 'gap',
        axis: 'x',
        sign: 1,
        barOrientation: 'vertical',
        bandRect: {
          x: Math.min(a.right, b.left),
          y: top,
          width: Math.max(0, span),
          height,
        },
        pillCenter: { x: midX, y: midY },
        pillLength: Math.min(defaultPillLen, Math.max(6 / safeZoom, height * 0.45)),
        value: gap,
        cursor: 'ew-resize',
      });
    }
  } else if (mode === 'vertical') {
    for (let i = 0; i + 1 < inFlow.length; i += 1) {
      const a = childLayoutBounds(inFlow[i]!);
      const b = childLayoutBounds(inFlow[i + 1]!);
      const span = b.top - a.bottom;
      const left = Math.min(a.left, b.left);
      const right = Math.max(a.right, b.right);
      const width = Math.max(4 / safeZoom, right - left);
      const midX = (left + right) / 2;
      const midY = (a.bottom + b.top) / 2;
      handles.push({
        id: `${frameId}:gap:${i}`,
        frameId,
        kind: 'gap',
        axis: 'y',
        sign: 1,
        barOrientation: 'horizontal',
        bandRect: {
          x: left,
          y: Math.min(a.bottom, b.top),
          width,
          height: Math.max(0, span),
        },
        pillCenter: { x: midX, y: midY },
        pillLength: Math.min(defaultPillLen, Math.max(6 / safeZoom, width * 0.45)),
        value: gap,
        cursor: 'ns-resize',
      });
    }
  } else if (mode === 'wrap' || mode === 'grid') {
    const rows = groupRows(inFlow);
    let gapIdx = 0;
    for (const row of rows) {
      for (let i = 0; i + 1 < row.items.length; i += 1) {
        const a = row.items[i]!.bounds;
        const b = row.items[i + 1]!.bounds;
        const span = b.left - a.right;
        const top = Math.min(a.top, b.top);
        const bottom = Math.max(a.bottom, b.bottom);
        const height = Math.max(4 / safeZoom, bottom - top);
        handles.push({
          id: `${frameId}:gap:${gapIdx}`,
          frameId,
          kind: 'gap',
          axis: 'x',
          sign: 1,
          barOrientation: 'vertical',
          bandRect: {
            x: Math.min(a.right, b.left),
            y: top,
            width: Math.max(0, span),
            height,
          },
          pillCenter: { x: (a.right + b.left) / 2, y: (top + bottom) / 2 },
          pillLength: Math.min(defaultPillLen, Math.max(6 / safeZoom, height * 0.45)),
          value: gap,
          cursor: 'ew-resize',
        });
        gapIdx += 1;
      }
    }
    for (let r = 0; r + 1 < rows.length; r += 1) {
      const rA = rows[r]!;
      const rB = rows[r + 1]!;
      const span = rB.top - rA.bottom;
      const left = Math.min(rA.left, rB.left);
      const right = Math.max(rA.right, rB.right);
      const width = Math.max(4 / safeZoom, right - left);
      handles.push({
        id: `${frameId}:row-gap:${r}`,
        frameId,
        kind: 'row-gap',
        axis: 'y',
        sign: 1,
        barOrientation: 'horizontal',
        bandRect: {
          x: left,
          y: Math.min(rA.bottom, rB.top),
          width,
          height: Math.max(0, span),
        },
        pillCenter: { x: (left + right) / 2, y: (rA.bottom + rB.top) / 2 },
        pillLength: Math.min(defaultPillLen, Math.max(6 / safeZoom, width * 0.35)),
        value: rowGap,
        cursor: 'ns-resize',
      });
    }
  }

  return handles;
}

/**
 * Hit-tests `worldPoint` against the interactive Gap and Padding pill handles
 * of `frameId`. Gap handles take priority over Padding handles when they overlap.
 */
export function hitTestAutoLayoutHandle(
  nodes: NodeMap,
  frameId: NodeId,
  worldPoint: Vec2,
  zoom: number,
  variables: VariableMap = {},
): AutoLayoutHandle | null {
  const frame = nodes[frameId];
  if (!isAutoLayoutFrame(frame)) return null;
  const inv = invert(worldMatrix(nodes, frameId));
  if (inv === null) return null;

  const localPt = applyToPoint(inv, worldPoint);
  const safeZoom = Math.max(0.05, zoom);
  const handles = computeAutoLayoutHandles(nodes, frameId, safeZoom, variables);
  if (handles.length === 0) return null;

  // Test Gap / Row-Gap first (inner targets), then Padding edge handles.
  const ordered = [
    ...handles.filter((h) => h.kind === 'gap' || h.kind === 'row-gap'),
    ...handles.filter((h) => h.kind.startsWith('padding-')),
  ];

  const halfThick = 8 / safeZoom;
  const halfLenPad = 5 / safeZoom;

  let best: AutoLayoutHandle | null = null;
  let bestDist = Number.POSITIVE_INFINITY;

  for (const h of ordered) {
    const halfW =
      h.barOrientation === 'horizontal' ? h.pillLength / 2 + halfLenPad : halfThick;
    const halfH =
      h.barOrientation === 'vertical' ? h.pillLength / 2 + halfLenPad : halfThick;
    const dx = Math.abs(localPt.x - h.pillCenter.x);
    const dy = Math.abs(localPt.y - h.pillCenter.y);
    if (dx <= halfW && dy <= halfH) {
      const dist = Math.hypot(dx, dy);
      if (dist < bestDist) {
        bestDist = dist;
        best = h;
      }
    }
  }

  return best;
}

/**
 * Pure drag solver for on-canvas Gap / Row-Gap / Padding handles.
 * - `altKey`: symmetric padding adjustment (`L+R` or `T+B`)
 * - `shiftKey && altKey`: uniform all-4-sides padding adjustment
 * - `shiftKey` (without `altKey`): snaps values to clean 4px increments
 */
export function solveAutoLayoutHandleDrag(
  handle: AutoLayoutHandle,
  deltaLocal: Vec2,
  startItemSpacing: number,
  startCounterSpacing: number,
  startPadding: LayoutPadding,
  modifiers: { readonly altKey?: boolean; readonly shiftKey?: boolean } = {},
): AutoLayoutHandleDragResult {
  const rawDelta = (handle.axis === 'x' ? deltaLocal.x : deltaLocal.y) * handle.sign;
  const snapValue = (raw: number, allowNegative = false): number => {
    const snapped =
      modifiers.shiftKey === true && modifiers.altKey !== true
        ? Math.round(raw / 4) * 4
        : Math.round(raw);
    return allowNegative ? snapped : Math.max(0, snapped);
  };

  if (handle.kind === 'gap') {
    const next = snapValue(startItemSpacing + rawDelta, false);
    return {
      patch: { itemSpacing: next },
      hudLabel: `Gap: ${next}px`,
      value: next,
    };
  }

  if (handle.kind === 'row-gap') {
    const next = snapValue(startCounterSpacing + rawDelta, false);
    return {
      patch: { counterAxisSpacing: next },
      hudLabel: `Row gap: ${next}px`,
      value: next,
    };
  }

  const [t0, r0, b0, l0] = startPadding;
  const nextPadding: [number, number, number, number] = [t0, r0, b0, l0];
  let baseVal = 0;
  let sideLabel = 'Padding';

  switch (handle.kind) {
    case 'padding-top':
      baseVal = snapValue(t0 + rawDelta, false);
      if (modifiers.altKey && modifiers.shiftKey) {
        nextPadding[0] = baseVal;
        nextPadding[1] = baseVal;
        nextPadding[2] = baseVal;
        nextPadding[3] = baseVal;
        sideLabel = 'Padding';
      } else if (modifiers.altKey) {
        nextPadding[0] = baseVal;
        nextPadding[2] = baseVal;
        sideLabel = 'Padding T/B';
      } else {
        nextPadding[0] = baseVal;
        sideLabel = 'Padding Top';
      }
      break;
    case 'padding-bottom':
      baseVal = snapValue(b0 + rawDelta, false);
      if (modifiers.altKey && modifiers.shiftKey) {
        nextPadding[0] = baseVal;
        nextPadding[1] = baseVal;
        nextPadding[2] = baseVal;
        nextPadding[3] = baseVal;
        sideLabel = 'Padding';
      } else if (modifiers.altKey) {
        nextPadding[0] = baseVal;
        nextPadding[2] = baseVal;
        sideLabel = 'Padding T/B';
      } else {
        nextPadding[2] = baseVal;
        sideLabel = 'Padding Bottom';
      }
      break;
    case 'padding-left':
      baseVal = snapValue(l0 + rawDelta, false);
      if (modifiers.altKey && modifiers.shiftKey) {
        nextPadding[0] = baseVal;
        nextPadding[1] = baseVal;
        nextPadding[2] = baseVal;
        nextPadding[3] = baseVal;
        sideLabel = 'Padding';
      } else if (modifiers.altKey) {
        nextPadding[1] = baseVal;
        nextPadding[3] = baseVal;
        sideLabel = 'Padding L/R';
      } else {
        nextPadding[3] = baseVal;
        sideLabel = 'Padding Left';
      }
      break;
    case 'padding-right':
      baseVal = snapValue(r0 + rawDelta, false);
      if (modifiers.altKey && modifiers.shiftKey) {
        nextPadding[0] = baseVal;
        nextPadding[1] = baseVal;
        nextPadding[2] = baseVal;
        nextPadding[3] = baseVal;
        sideLabel = 'Padding';
      } else if (modifiers.altKey) {
        nextPadding[1] = baseVal;
        nextPadding[3] = baseVal;
        sideLabel = 'Padding L/R';
      } else {
        nextPadding[1] = baseVal;
        sideLabel = 'Padding Right';
      }
      break;
  }

  return {
    patch: { padding: nextPadding },
    hudLabel: `${sideLabel}: ${baseVal}px`,
    value: baseVal,
  };
}

/**
 * Helper to convert a world-space drag delta `(dx, dy)` into `frame`'s local
 * coordinate delta, preserving exact drag direction even when rotated.
 */
export function worldDeltaToFrameLocal(
  nodes: NodeMap,
  frameId: NodeId,
  worldStart: Vec2,
  worldCurrent: Vec2,
): Vec2 {
  const frame = nodes[frameId] as FrameNode | undefined;
  if (frame === undefined) {
    return { x: worldCurrent.x - worldStart.x, y: worldCurrent.y - worldStart.y };
  }
  const inv = invert(worldMatrix(nodes, frameId));
  if (inv === null) {
    return { x: worldCurrent.x - worldStart.x, y: worldCurrent.y - worldStart.y };
  }
  const ls = applyToPoint(inv, worldStart);
  const lc = applyToPoint(inv, worldCurrent);
  return { x: lc.x - ls.x, y: lc.y - ls.y };
}

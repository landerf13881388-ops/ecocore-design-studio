import { describe, expect, it } from 'vitest';
import { createFrame, createRect } from '../scene/factory';
import type { RectNode } from '../scene/node';
import type { NodeMap } from '../scene/scene';
import { createCamera } from '../viewport/camera';
import {
  ARC_MIDPOINT_FRACTION,
  clampCornerRadius,
  cornerHandleCount,
  cornerRadiusFromWorldPoint,
  cornerRadiusHandleWorldPosition,
  hitCornerRadiusHandle,
  maxCornerRadius,
  resolveBoxedCornerRadii,
} from './corner';

function nodes(rotation = 0, cardOverrides: Partial<RectNode> = {}): NodeMap {
  const root = createFrame({
    id: 'root',
    size: { width: 600, height: 400 },
    clipsContent: false,
    children: ['card'],
  });
  const card = createRect({
    id: 'card',
    parent: 'root',
    position: { x: 100, y: 80 },
    size: { width: 160, height: 100 },
    rotation,
    cornerRadius: 24,
    ...cardOverrides,
  });
  return { root, card } as NodeMap;
}

describe('corner radius interaction', () => {
  it('places the handle on the midpoint of the rounded top-right arc', () => {
    const scene = nodes();
    // The arc midpoint sits radius × (1 − √½) inside the corner, so the
    // handle tracks the authored value all the way to the box maximum.
    const inset = 24 * ARC_MIDPOINT_FRACTION;
    const handle = cornerRadiusHandleWorldPosition(scene, 'card');
    expect(handle?.x).toBeCloseTo(100 + 160 - inset, 6);
    expect(handle?.y).toBeCloseTo(80 + inset, 6);
    expect(maxCornerRadius(scene, 'card')).toBe(50);
    // The root frame is boxy too: at radius zero its handle sits on the corner.
    expect(cornerRadiusHandleWorldPosition(scene, 'root')).toEqual({ x: 600, y: 0 });
  });

  it('hits the handle in screen space and follows rotated parents through world matrices', () => {
    const scene = nodes(Math.PI / 6);
    const camera = createCamera({ zoom: 2 });
    const handle = cornerRadiusHandleWorldPosition(scene, 'card');
    if (handle === null) throw new Error('expected radius handle');
    expect(hitCornerRadiusHandle(scene, 'card', handle, camera)).toBe(1);
    expect(
      hitCornerRadiusHandle(scene, 'card', { x: handle.x + 8, y: handle.y }, camera),
    ).toBeNull();
  });

  it('keeps a zero-radius handle visible but clear of the resize corners', () => {
    const scene = nodes(0, { cornerRadius: 0 });
    const camera = createCamera({ zoom: 2 });
    const handle = cornerRadiusHandleWorldPosition(scene, 'card', camera);
    if (handle === null) throw new Error('expected a handle at radius zero');
    // 14 screen px at zoom 2 = 7 world units inside the top-right corner.
    expect(handle.x).toBeCloseTo(100 + 160 - 7);
    expect(handle.y).toBeCloseTo(80 + 7);
    expect(hitCornerRadiusHandle(scene, 'card', handle, camera)).toBe(1);
  });

  it('exposes all four handles immediately when independent values start equal', () => {
    const scene = nodes(0, { cornerRadius: 24, cornerRadii: [24, 24, 24, 24] });
    expect(cornerHandleCount(scene, 'card')).toBe(4);
    const camera = createCamera({ zoom: 2 });
    for (const corner of [0, 1, 2, 3] as const) {
      expect(cornerRadiusHandleWorldPosition(scene, 'card', camera, corner)).not.toBeNull();
    }
  });

  it('exposes four handles and per-corner drags in independent mode', () => {
    const scene = nodes(0, { cornerRadius: 24, cornerRadii: [24, 10, 0, 6] });
    expect(cornerHandleCount(scene, 'card')).toBe(4);
    const camera = createCamera({ zoom: 100 });
    const tl = cornerRadiusHandleWorldPosition(scene, 'card', camera, 0);
    const tr = cornerRadiusHandleWorldPosition(scene, 'card', camera, 1);
    const br = cornerRadiusHandleWorldPosition(scene, 'card', camera, 2);
    const bl = cornerRadiusHandleWorldPosition(scene, 'card', camera, 3);
    // Non-zero corners ride their arc midpoints; the zero-radius corner
    // floats on the 14px@zoom100 min inset.
    expect(tl?.x).toBeCloseTo(100 + 24 * ARC_MIDPOINT_FRACTION, 6);
    expect(tl?.y).toBeCloseTo(80 + 24 * ARC_MIDPOINT_FRACTION, 6);
    expect(tr?.x).toBeCloseTo(100 + 160 - 10 * ARC_MIDPOINT_FRACTION, 6);
    expect(tr?.y).toBeCloseTo(80 + 10 * ARC_MIDPOINT_FRACTION, 6);
    expect(br?.x).toBeCloseTo(260 - 0.14, 5);
    expect(br?.y).toBeCloseTo(180 - 0.14, 5);
    expect(bl?.x).toBeCloseTo(100 + 6 * ARC_MIDPOINT_FRACTION, 6);
    expect(bl?.y).toBeCloseTo(180 - 6 * ARC_MIDPOINT_FRACTION, 6);
    // Uniform boxes only own the top-right handle.
    const uniform = nodes();
    expect(cornerHandleCount(uniform, 'card')).toBe(1);
    expect(cornerRadiusHandleWorldPosition(uniform, 'card', camera, 0)).toBeNull();
  });

  it('keeps all four handles separated when the radius is at its maximum', () => {
    // 160x100 card at full rounding: arc-midpoint handles sit radius × (1 − √½)
    // inside their own corners, so opposite handles stay ~30 world units apart
    // even at the 50-unit maximum — no cap needed, and the handle never stops
    // tracking the value on the way up. Independent-corners mode.
    const scene = nodes(0, { cornerRadius: 0, cornerRadii: [50, 50, 50, 50] });
    const camera = createCamera({ zoom: 4 });
    const inset = 50 * ARC_MIDPOINT_FRACTION;
    const tl = cornerRadiusHandleWorldPosition(scene, 'card', camera, 0);
    const tr = cornerRadiusHandleWorldPosition(scene, 'card', camera, 1);
    const br = cornerRadiusHandleWorldPosition(scene, 'card', camera, 2);
    const bl = cornerRadiusHandleWorldPosition(scene, 'card', camera, 3);
    expect(tl?.x).toBeCloseTo(100 + inset, 6);
    expect(tl?.y).toBeCloseTo(80 + inset, 6);
    expect(tr?.x).toBeCloseTo(100 + 160 - inset, 6);
    expect(tr?.y).toBeCloseTo(80 + inset, 6);
    expect(br?.x).toBeCloseTo(100 + 160 - inset, 6);
    expect(br?.y).toBeCloseTo(80 + 100 - inset, 6);
    expect(bl?.x).toBeCloseTo(100 + inset, 6);
    expect(bl?.y).toBeCloseTo(80 + 100 - inset, 6);
    for (const [a, b] of [
      [tl, tr],
      [tr, br],
      [br, bl],
      [bl, tl],
      [tl, br],
      [tr, bl],
    ]) {
      expect(Math.hypot((a?.x ?? 0) - (b?.x ?? 0), (a?.y ?? 0) - (b?.y ?? 0))).toBeGreaterThan(0);
    }
    // Every handle still grabs its own corner.
    for (const [index, handle] of [
      [0, tl],
      [1, tr],
      [2, br],
      [3, bl],
    ] as const) {
      expect(hitCornerRadiusHandle(scene, 'card', handle!, camera)).toBe(index);
    }
  });

  it('projects a drag onto the grabbed corner diagonal', () => {
    const scene = nodes();
    // The absolute projection divides the pointer's inset by the arc-midpoint
    // fraction, so a pointer holding the handle reads the authored radius.
    const at30 = {
      x: 100 + 160 - 30 * ARC_MIDPOINT_FRACTION,
      y: 80 + 30 * ARC_MIDPOINT_FRACTION,
    };
    expect(cornerRadiusFromWorldPoint(scene, 'card', at30)).toBeCloseTo(30, 6);
    // Far past the box maximum: clamps to the visible 50.
    expect(cornerRadiusFromWorldPoint(scene, 'card', { x: 100, y: 300 })).toBe(50);
    // Bottom-left corner at radius 20.
    const bl20 = {
      x: 100 + 20 * ARC_MIDPOINT_FRACTION,
      y: 80 + 100 - 20 * ARC_MIDPOINT_FRACTION,
    };
    expect(cornerRadiusFromWorldPoint(scene, 'card', bl20, 3)).toBeCloseTo(20, 6);
    expect(clampCornerRadius(scene, 'card', -4)).toBe(0);
    expect(clampCornerRadius(scene, 'card', 999)).toBe(50);
  });

  it('resolves boxed radii: the per-corner box clamp keeps arcs inside', () => {
    // Each corner caps at half the smaller side, so adjacent sums can never
    // overflow an edge — the CSS shrink factor stays a defensive net only.
    expect(resolveBoxedCornerRadii(100, 40, [30, 0, 0, 30])).toEqual([20, 0, 0, 20]);
    expect(resolveBoxedCornerRadii(100, 40, [30, 30, 0, 0])).toEqual([20, 20, 0, 0]);
    expect(resolveBoxedCornerRadii(100, 40, [999, -4, 0, 0])).toEqual([20, 0, 0, 0]);
    expect(resolveBoxedCornerRadii(100, 40, [10, 10, 10, 10])).toEqual([10, 10, 10, 10]);
  });
});

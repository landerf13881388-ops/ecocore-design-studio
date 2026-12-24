import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../math/vec2';
import { createFrame, createGroup, createRect } from '../scene/factory';
import type { NodeMap } from '../scene/scene';
import type { LineFrame } from './create';
import {
  clickRect,
  creationName,
  creationRect,
  lineFrame,
  lineSegmentEndpoints,
  lineGeometry,
  resolveCreationParent,
} from './create';

/** Root > outer(10,10 500²) > inner(20,20 200²) > r(30,30 50²); outer also holds a
 * group with r2, and root holds a locked frame. All local-space positions. */
function scene(): NodeMap {
  const root = createFrame({
    id: 'root',
    name: 'Root',
    position: { x: 0, y: 0 },
    size: { width: 2000, height: 2000 },
    children: ['outer', 'locked'],
  });
  const outer = createFrame({
    id: 'outer',
    name: 'Outer',
    position: { x: 10, y: 10 },
    size: { width: 500, height: 500 },
    parent: 'root',
    children: ['inner', 'g'],
  });
  const inner = createFrame({
    id: 'inner',
    name: 'Inner',
    position: { x: 20, y: 20 },
    size: { width: 200, height: 200 },
    parent: 'outer',
    children: ['r'],
  });
  const r = createRect({
    id: 'r',
    name: 'R',
    position: { x: 30, y: 30 },
    size: { width: 50, height: 50 },
    parent: 'inner',
  });
  const group = createGroup({
    id: 'g',
    name: 'G',
    position: { x: 300, y: 300 },
    size: { width: 50, height: 50 },
    parent: 'outer',
    children: ['r2'],
  });
  const r2 = createRect({
    id: 'r2',
    name: 'R2',
    position: { x: 5, y: 5 },
    size: { width: 40, height: 40 },
    parent: 'g',
  });
  const locked = createFrame({
    id: 'locked',
    name: 'Locked',
    position: { x: 600, y: 600 },
    size: { width: 100, height: 100 },
    locked: true,
    parent: 'root',
  });
  return { root, outer, inner, r, g: group, r2, locked };
}

describe('creationRect', () => {
  it('normalizes a down-right drag', () => {
    expect(creationRect({ x: 10, y: 20 }, { x: 60, y: 90 })).toEqual({
      x: 10,
      y: 20,
      width: 50,
      height: 70,
    });
  });

  it('normalizes drags from any corner', () => {
    expect(creationRect({ x: 60, y: 90 }, { x: 10, y: 20 })).toEqual({
      x: 10,
      y: 20,
      width: 50,
      height: 70,
    });
  });

  it('locks to a square from the press corner with Shift', () => {
    // Wider than tall: height stretches to match, corner pinned.
    expect(creationRect({ x: 10, y: 10 }, { x: 70, y: 30 }, { square: true })).toEqual({
      x: 10,
      y: 10,
      width: 60,
      height: 60,
    });
    // Up-left drags keep their direction.
    expect(creationRect({ x: 70, y: 70 }, { x: 40, y: 60 }, { square: true })).toEqual({
      x: 40,
      y: 40,
      width: 30,
      height: 30,
    });
  });

  it('treats the press as the centre with Alt', () => {
    expect(creationRect({ x: 50, y: 50 }, { x: 70, y: 60 }, { centered: true })).toEqual({
      x: 30,
      y: 40,
      width: 40,
      height: 20,
    });
  });

  it('combines Shift and Alt into a centred square', () => {
    expect(
      creationRect({ x: 50, y: 50 }, { x: 70, y: 60 }, { square: true, centered: true }),
    ).toEqual({ x: 30, y: 30, width: 40, height: 40 });
  });

  it('clamps degenerate drags to a 1px box', () => {
    expect(creationRect({ x: 50, y: 50 }, { x: 50, y: 50 })).toEqual({
      x: 50,
      y: 50,
      width: 1,
      height: 1,
    });
  });
});

describe('clickRect', () => {
  it('stamps the default square top-left at the cursor', () => {
    expect(clickRect({ x: 10, y: 20 })).toEqual({ x: 10, y: 20, width: 100, height: 100 });
  });
});

describe('resolveCreationParent', () => {
  it('resolves the innermost frame under the point', () => {
    // (70,70): inside r (world 60..110) > inner > outer.
    expect(resolveCreationParent(scene(), 'root', { x: 70, y: 70 })).toBe('inner');
  });

  it('resolves the outer frame outside nested content', () => {
    expect(resolveCreationParent(scene(), 'root', { x: 400, y: 400 })).toBe('outer');
  });

  it('falls back to the root over empty canvas', () => {
    expect(resolveCreationParent(scene(), 'root', { x: 1500, y: 1500 })).toBe('root');
  });

  it('skips locked frames', () => {
    expect(resolveCreationParent(scene(), 'root', { x: 650, y: 650 })).toBe('root');
  });

  it('resolves grouped content to the enclosing frame', () => {
    // (330,330): inside r2 (world 315..355) > group > outer.
    expect(resolveCreationParent(scene(), 'root', { x: 330, y: 330 })).toBe('outer');
  });
});

describe('creationName', () => {
  it('uses the bare base name when free', () => {
    expect(creationName(scene(), 'outer', 'Rectangle')).toBe('Rectangle');
  });

  it('numbers from the smallest free suffix', () => {
    const r = createRect({ id: 'r', name: 'Rectangle', parent: 'inner' });
    const r2 = createRect({ id: 'r2', name: 'Rectangle 2', parent: 'inner' });
    const inner = createFrame({
      id: 'inner',
      name: 'Inner',
      parent: 'outer',
      children: ['r', 'r2'],
    });
    const nodes: NodeMap = { ...scene(), r, r2, inner };
    expect(creationName(nodes, 'inner', 'Rectangle')).toBe('Rectangle 3');
  });
});

describe('lineFrame', () => {
  /** The frame's own endpoints, re-derived from its geometry. */
  const endsOf = (frame: LineFrame): [Vec2, Vec2] => {
    const cx = frame.position.x + frame.size.width / 2;
    const cy = frame.position.y + frame.size.height / 2;
    const cos = Math.cos(frame.rotation);
    const sin = Math.sin(frame.rotation);
    const half = frame.size.width / 2;
    return [
      { x: cx - cos * half, y: cy - sin * half },
      { x: cx + cos * half, y: cy + sin * half },
    ];
  };
  const expectPoint = (got: Vec2, want: Vec2): void => {
    expect(got.x).toBeCloseTo(want.x, 9);
    expect(got.y).toBeCloseTo(want.y, 9);
  };

  it('is a length-long, one-stroke-thick box turned to the angle', () => {
    const f = lineFrame({ x: 0, y: 0 }, { x: 160, y: 80 }, 2);
    expect(f.size.width).toBeCloseTo(Math.hypot(160, 80), 9);
    expect(f.size.height).toBe(2);
    expect(f.rotation).toBeCloseTo(Math.atan2(80, 160), 9);
    // Centred on the midpoint: 160×80 long box, one stroke tall.
    expect(f.position.x).toBeCloseTo(Math.hypot(160, 80) / -2 + 80, 9);
    expect(f.position.y).toBeCloseTo(39, 9);
  });

  it('normalises the angle to (−90°, 90°] so both drag directions agree', () => {
    const right = lineFrame({ x: 0, y: 0 }, { x: 160, y: 80 }, 2);
    const left = lineFrame({ x: 160, y: 80 }, { x: 0, y: 0 }, 2);
    expect(left.rotation).toBeCloseTo(right.rotation, 9);
    // Axial drags read 0° / 90°, never a mirrored 180°.
    expect(lineFrame({ x: 100, y: 0 }, { x: 0, y: 0 }, 2).rotation).toBe(0);
    expect(lineFrame({ x: 0, y: 100 }, { x: 0, y: 0 }, 2).rotation).toBeCloseTo(Math.PI / 2, 9);
    // Just past vertical flips to the same segment as its near-downward twin.
    expect(lineFrame({ x: 10, y: 0 }, { x: 0, y: -1 }, 2).rotation).toBeCloseTo(
      Math.atan2(1, 10),
      9,
    );
  });

  it('puts both press and cursor points back on the segment', () => {
    const drags: [Vec2, Vec2][] = [
      [{ x: 0, y: 0 }, { x: 200, y: 0 }],
      [{ x: 0, y: 0 }, { x: 0, y: 200 }],
      [{ x: 300, y: 120 }, { x: 140, y: 260 }],
      [{ x: 50, y: 50 }, { x: -70, y: 20 }],
      [{ x: 10, y: 10 }, { x: 11, y: 9 }],
    ];
    for (const [a, b] of drags) {
      const frame = lineFrame(a, b, 2);
      const ends = endsOf(frame);
      const matchesA = ends.some((end) => Math.hypot(end.x - a.x, end.y - a.y) < 1e-6);
      const matchesB = ends.some((end) => Math.hypot(end.x - b.x, end.y - b.y) < 1e-6);
      expect(matchesA).toBe(true);
      expect(matchesB).toBe(true);
    }
  });

  it('clamps a degenerate drag to the minimum length', () => {
    const f = lineFrame({ x: 5, y: 5 }, { x: 5, y: 5 }, 2);
    expect(f.size).toEqual({ width: 1, height: 2 });
    expect(f.rotation).toBe(0);
    expectPoint(endsOf(f)[0], { x: 4.5, y: 5 });
  });
});

describe('lineSegmentEndpoints', () => {
  const SW = 2;

  it('round-trips lineFrame: drag → frame → endpoints → same frame', () => {
    const drags: [Vec2, Vec2][] = [
      [{ x: 0, y: 0 }, { x: 200, y: 0 }],
      [{ x: 0, y: 0 }, { x: 0, y: 200 }],
      [{ x: 300, y: 120 }, { x: 140, y: 260 }],
      [{ x: 500, y: 900 }, { x: 660, y: 980 }],
    ];
    for (const [a, b] of drags) {
      const draft = lineFrame(a, b, SW);
      const [ea, eb] = lineSegmentEndpoints(draft);
      const solved = lineFrame(ea, eb, SW);
      expect(solved.position.x).toBeCloseTo(draft.position.x, 9);
      expect(solved.position.y).toBeCloseTo(draft.position.y, 9);
      expect(solved.size.width).toBeCloseTo(draft.size.width, 9);
      expect(solved.size.height).toBe(draft.size.height);
      expect(solved.rotation).toBeCloseTo(draft.rotation, 9);
    }
  });

  it('reads a leftward drag back as its rightward twin', () => {
    const right = lineFrame({ x: 0, y: 0 }, { x: 160, y: 80 }, SW);
    const left = lineFrame({ x: 160, y: 80 }, { x: 0, y: 0 }, SW);
    const rightEnds = lineSegmentEndpoints(right);
    const leftEnds = lineSegmentEndpoints(left);
    // Same segment, so the recovered endpoint sets coincide (unordered).
    for (const end of leftEnds) {
      const matched = rightEnds.some((candidate) => Math.hypot(candidate.x - end.x, candidate.y - end.y) < 1e-9);
      expect(matched).toBe(true);
    }
  });
});

describe('lineGeometry', () => {
  const SW = 2;

  it('frames a diagonal drag as a turned thin box', () => {
    const g = lineGeometry({ x: 500, y: 900 }, { x: 660, y: 980 }, { strokeWidth: SW });
    const length = Math.hypot(160, 80);
    expect(g.size.width).toBeCloseTo(length, 9);
    expect(g.size.height).toBe(SW);
    expect(g.rotation).toBeCloseTo(Math.atan2(80, 160), 9);
    // Centre on the drag's midpoint, top-left from there.
    expect(g.position.x).toBeCloseTo(580 - length / 2, 9);
    expect(g.position.y).toBeCloseTo(939, 9);
  });

  it('snaps near-axial drags to their axis', () => {
    const h = lineGeometry({ x: 500, y: 900 }, { x: 660, y: 902 }, { strokeWidth: SW, snap: 5 });
    expect(h.size).toEqual({ width: 160, height: SW });
    expect(h.rotation).toBe(0);
    expect(h.position).toEqual({ x: 500, y: 899 });
    const v = lineGeometry({ x: 500, y: 900 }, { x: 503, y: 980 }, { strokeWidth: SW, snap: 5 });
    expect(v.size).toEqual({ width: 80, height: SW });
    expect(v.rotation).toBeCloseTo(Math.PI / 2, 9);
    expect(v.position).toEqual({ x: 460, y: 939 });
  });

  it('leaves off-axis drags alone', () => {
    const g = lineGeometry({ x: 500, y: 900 }, { x: 660, y: 980 }, { strokeWidth: SW, snap: 5 });
    expect(g.size.width).toBeCloseTo(Math.hypot(160, 80), 9);
    expect(g.rotation).toBeCloseTo(Math.atan2(80, 160), 9);
  });

  it('shift-snaps the angle to 45 degrees and keeps the length', () => {
    // atan2(80, 160) rounds to 45 degrees; the cursor's distance survives.
    const g = lineGeometry({ x: 0, y: 0 }, { x: 160, y: 80 }, { strokeWidth: SW, square: true });
    expect(g.size.width).toBeCloseTo(Math.hypot(160, 80), 9);
    expect(g.size.height).toBe(SW);
    expect(g.rotation).toBeCloseTo(Math.PI / 4, 9);
    const reach = Math.hypot(160, 80) / Math.SQRT2;
    expect(g.position.x).toBeCloseTo(reach / 2 - Math.hypot(160, 80) / 2, 9);
    expect(g.position.y).toBeCloseTo(reach / 2 - 1, 9);
  });

  it('shift-snaps shallow drags horizontal', () => {
    const g = lineGeometry({ x: 0, y: 0 }, { x: 160, y: 10 }, { strokeWidth: SW, square: true });
    expect(g.size.width).toBeCloseTo(Math.hypot(160, 10), 9);
    expect(g.size.height).toBe(SW);
    expect(g.rotation).toBe(0);
  });

  it('centers on the press with alt', () => {
    const g = lineGeometry({ x: 500, y: 900 }, { x: 580, y: 940 }, { strokeWidth: SW, centered: true });
    const length = Math.hypot(160, 80);
    expect(g.size.width).toBeCloseTo(length, 9);
    expect(g.position.x).toBeCloseTo(500 - length / 2, 9);
    expect(g.position.y).toBeCloseTo(899, 9);
    expect(g.rotation).toBeCloseTo(Math.atan2(80, 160), 9);
  });

  it('clamps tiny drags to the minimum length', () => {
    const g = lineGeometry({ x: 0, y: 0 }, { x: 0.3, y: 0.4 }, { strokeWidth: SW });
    expect(g.size).toEqual({ width: 1, height: SW });
    expect(g.rotation).toBeCloseTo(Math.atan2(0.4, 0.3), 9);
  });
});

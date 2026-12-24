import { describe, expect, it } from 'vitest';
import type { Rect } from '../math/rect';
import { planResizeSpacing, planSpacing, type SpacingCandidate } from './spacing';

const box = (id: string, x: number, y: number, width: number, height: number): SpacingCandidate => ({
  id,
  bounds: { x, y, width, height },
});

describe('planSpacing', () => {
  it('finds an equal gap before or after an adjacent pair', () => {
    const moving: Rect = { x: 155, y: 20, width: 20, height: 20 };
    const plan = planSpacing(
      moving,
      'x',
      [box('a', 0, 0, 40, 80), box('b', 80, 0, 40, 80)],
      6,
    );

    expect(plan).toEqual({ axis: 'x', target: 160, gap: 40, left: 'a', right: 'b' });
  });

  it('does not invent spacing for unequal gaps around the moving box', () => {
    const moving: Rect = { x: 60, y: 20, width: 20, height: 20 };
    const plan = planSpacing(
      moving,
      'x',
      [box('a', 0, 0, 40, 80), box('b', 110, 0, 40, 80)],
      4,
    );

    // The equal-gap slot (x = 65) is 5px away: outside the 4px radius.
    expect(plan).toBeNull();
  });

  it('attracts a box dropped between a pair to the equal-gap position', () => {
    // a ends at 40, b starts at 110: a 20-wide box centred between them
    // starts at 65 (25px gap on each side). 60 is 5px away, inside radius 10.
    const plan = planSpacing(
      { x: 60, y: 20, width: 20, height: 20 },
      'x',
      [box('a', 0, 0, 40, 80), box('b', 110, 0, 40, 80)],
      10,
    );

    expect(plan).toEqual({ axis: 'x', target: 65, gap: 25, left: 'a', right: 'b' });
  });

  it('does not centre a box that is wider than the gap between a pair', () => {
    const plan = planSpacing(
      { x: 45, y: 20, width: 80, height: 20 },
      'x',
      [box('a', 0, 0, 40, 80), box('b', 110, 0, 40, 80)],
      10,
    );

    expect(plan).toBeNull();
  });

  it('uses the supplied World-AABB for a rotated candidate', () => {
    // The first candidate represents a rotated rectangle's projected AABB.
    const rotatedAabb = box('rotated', 0, 0, 100, 80);
    const plan = planSpacing(
      { x: 195, y: 20, width: 20, height: 20 },
      'x',
      [rotatedAabb, box('right', 140, 0, 20, 80)],
      6,
    );

    expect(plan?.target).toBe(200);
    expect(plan?.gap).toBe(40);
    expect(plan?.left).toBe('rotated');
    expect(plan?.right).toBe('right');
  });

  it('keeps a stable plan when the moving box already has equal gaps', () => {
    const plan = planSpacing(
      { x: 60, y: 20, width: 20, height: 20 },
      'x',
      [box('a', 0, 0, 40, 80), box('b', 100, 0, 40, 80)],
      4,
    );

    expect(plan).toEqual({ axis: 'x', target: 60, gap: 20, left: 'a', right: 'b' });
  });

  it('holds a sticky spacing pair within the exit radius even when a newcomer is closer', () => {
    const candidates = [
      box('a', 0, 0, 40, 80),
      box('b', 80, 0, 40, 80),
      box('c', 200, 0, 40, 80),
      box('d', 274, 0, 40, 80),
    ];
    // Target for (a,b) is x = 160 (gap 40). Target for (c,d) before c is x = 166 (gap 34 - 20 = 14 -> 200-34-20=146).
    // At x = 168, distance to (a,b) target 160 is 8px (outside 6px enter, inside 12px exit).
    const free = planSpacing({ x: 168, y: 20, width: 20, height: 20 }, 'x', candidates, 6);
    expect(free).toBeNull();

    const sticky = planSpacing({ x: 168, y: 20, width: 20, height: 20 }, 'x', candidates, 6, {
      stickyPair: { left: 'a', right: 'b' },
      stickyExitThreshold: 12,
    });
    expect(sticky).toEqual({ axis: 'x', target: 160, gap: 40, left: 'a', right: 'b' });
  });

  it('plans equal-gap resize spacing between two neighbours and after an adjacent pair', () => {
    // Between left (0..40) and right (160..200): moving starts at 60 (left gap = 20).
    // Dragging 'end' near 140 (right gap = 20) should snap targetEdge to 140.
    const between = planResizeSpacing(
      { x: 60, y: 10, width: 77, height: 30 },
      'x',
      'end',
      [box('left', 0, 0, 40, 80), box('right', 160, 0, 40, 80)],
      6,
    );
    expect(between).toEqual({ axis: 'x', target: 140, gap: 20, left: 'left', right: 'right' });

    // Before an adjacent pair a (100..140) and b (170..210) with gap 30:
    // moving starts at 10, dragging 'end' near 70 (gap 30 before a) snaps to 70.
    const beforePair = planResizeSpacing(
      { x: 10, y: 10, width: 58, height: 30 },
      'x',
      'end',
      [box('a', 100, 0, 40, 80), box('b', 170, 0, 40, 80)],
      6,
    );
    expect(beforePair).toEqual({ axis: 'x', target: 70, gap: 30, left: 'a', right: 'b' });
  });
});

import { describe, expect, it } from 'vitest';
import { createFrame, createRect } from '../scene/factory';
import type { NodeMap } from '../scene/scene';
import { snapMove } from './snap';

describe('Smart Guide candidate scan performance', () => {
  it('plans one move against about 2,000 layers within a reasonable bound', () => {
    const targetCount = 1999;
    const targetIds = Array.from({ length: targetCount }, (_, index) => `target-${index}`);
    const targets = targetIds.map((id, index) =>
      createRect({
        id,
        parent: 'root',
        position: { x: 40 + (index % 40) * 34, y: 80 + Math.floor(index / 40) * 26 },
        size: { width: 20, height: 18 },
      }),
    );
    const moving = createRect({
      id: 'moving',
      parent: 'root',
      position: { x: 10, y: 10 },
      size: { width: 24, height: 24 },
    });
    const root = createFrame({
      id: 'root',
      size: { width: 1600, height: 1600 },
      clipsContent: false,
      children: ['moving', ...targetIds],
    });
    const nodes = {
      root,
      moving,
      ...Object.fromEntries(targets.map((target) => [target.id, target])),
    } as NodeMap;

    const started = performance.now();
    const result = snapMove(nodes, ['moving'], { x: 7, y: 9 }, {
      zoom: 1,
      candidateIds: targetIds,
      lockedAxis: null,
    });
    const elapsed = performance.now() - started;

    expect(Number.isFinite(result.delta.x)).toBe(true);
    expect(Number.isFinite(result.delta.y)).toBe(true);
    // This is a regression guard, not a microbenchmark: keep enough headroom
    // for a loaded CI worker while catching accidental superlinear scans.
    expect(elapsed).toBeLessThan(100);
  });
});

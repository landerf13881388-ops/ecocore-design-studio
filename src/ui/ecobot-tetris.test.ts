import { describe, expect, it } from 'vitest';
import {
  createTetrisState,
  getTetrisRenderCells,
  stepTetris,
  TETRIS_COLS,
  TETRIS_ROWS,
  type TetrisState,
} from './ecobot-tetris';

function makeRng(seedStart = 12345): () => number {
  let seed = seedStart;
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

describe('ecobot-tetris autonomous mini-game', () => {
  it('spawns a valid 4-cell piece inside the grid bounds with a seeded partial base', () => {
    const rng = makeRng(7);
    const s = createTetrisState(rng, true);
    const { settled, active } = getTetrisRenderCells(s);

    expect(settled.length).toBeGreaterThan(0);
    expect(active.length).toBe(4);
    for (const c of [...settled, ...active]) {
      expect(c.x).toBeGreaterThanOrEqual(0);
      expect(c.x).toBeLessThan(TETRIS_COLS);
      expect(c.y).toBeGreaterThanOrEqual(0);
      expect(c.y).toBeLessThan(TETRIS_ROWS);
    }
  });

  it('plays autonomously across hundreds of ticks, clears full lines, and stays within bounds', () => {
    const rng = makeRng(99);
    let s = createTetrisState(rng, true);
    let maxCleared = 0;

    for (let i = 0; i < 450; i++) {
      s = stepTetris(s, rng);
      if (s.linesCleared > maxCleared) maxCleared = s.linesCleared;
      const { settled, active } = getTetrisRenderCells(s);
      for (const c of [...settled, ...active]) {
        expect(c.x).toBeGreaterThanOrEqual(0);
        expect(c.x).toBeLessThan(TETRIS_COLS);
        expect(c.y).toBeGreaterThanOrEqual(0);
        expect(c.y).toBeLessThan(TETRIS_ROWS);
      }
    }

    expect(maxCleared).toBeGreaterThanOrEqual(1);
  });

  it('recovers cleanly with an automatic reset when the stack reaches the top', () => {
    const rng = makeRng(31);
    const empty = createTetrisState(rng, false);
    const fullGrid = empty.grid.map((row) => row.map(() => '#c4b5fd'));
    let s: TetrisState = {
      ...empty,
      grid: fullGrid,
      active: null,
      resetTicks: 2,
    };
    s = stepTetris(s, rng);
    expect(s.resetTicks).toBe(1);
    s = stepTetris(s, rng);
    expect(s.resetTicks).toBe(0);
    expect(s.active).not.toBeNull();
    expect(getTetrisRenderCells(s).settled.length).toBe(0);
  });
});

import { describe, expect, it } from 'vitest';
import { createPongState, PONG_HEIGHT, PONG_WIDTH, stepPong } from './ecobot-pong';

function makeRng(seedStart = 55): () => number {
  let seed = seedStart;
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

describe('ecobot-pong live AI physics', () => {
  it('keeps ball and paddles inside bounds across rallies and triggers real re-serves', () => {
    const rng = makeRng(21);
    const s = createPongState(rng);
    let sawRally = false;
    let sawScore = false;

    for (let i = 0; i < 1200; i++) {
      stepPong(s, 0.016, rng);
      expect(s.ballY).toBeGreaterThanOrEqual(0);
      expect(s.ballY).toBeLessThanOrEqual(PONG_HEIGHT);
      expect(s.leftY).toBeGreaterThanOrEqual(0);
      expect(s.leftY).toBeLessThanOrEqual(PONG_HEIGHT);
      expect(s.rightY).toBeGreaterThanOrEqual(0);
      expect(s.rightY).toBeLessThanOrEqual(PONG_HEIGHT);
      expect(s.ballX).toBeLessThanOrEqual(PONG_WIDTH + 6);
      if (s.rallyHits >= 1) sawRally = true;
      if (s.pauseTimer > 0) sawScore = true;
    }

    expect(sawRally || sawScore).toBe(true);
  });
});

export const PONG_WIDTH = 60;
export const PONG_HEIGHT = 24;
export const PONG_PADDLE_W = 2.4;
export const PONG_PADDLE_H = 6.8;
export const PONG_BALL_SIZE = 3.0;
export const PONG_LEFT_X = 9;
export const PONG_RIGHT_X = 48.6;

export interface PongState {
  ballX: number;
  ballY: number;
  vx: number;
  vy: number;
  leftY: number;
  rightY: number;
  pauseTimer: number;
  lastScorer: 'left' | 'right' | null;
  rallyHits: number;
  /** Slight per-rally aim offset so rallies feel organic and can actually end. */
  leftError: number;
  rightError: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function createPongState(rand: () => number = Math.random): PongState {
  const dir = rand() < 0.5 ? 1 : -1;
  const speed = 26 + rand() * 8;
  const vy = (rand() - 0.5) * 18;
  return {
    ballX: PONG_WIDTH / 2,
    ballY: PONG_HEIGHT / 2,
    vx: dir * speed,
    vy: Math.abs(vy) < 4.5 ? (vy < 0 ? -6.5 : 6.5) : vy,
    leftY: PONG_HEIGHT / 2,
    rightY: PONG_HEIGHT / 2,
    pauseTimer: 0,
    lastScorer: null,
    rallyHits: 0,
    leftError: (rand() - 0.5) * 1.4,
    rightError: (rand() - 0.5) * 1.4,
  };
}

/**
 * Advances live AI-vs-AI Pong by `dtSec` in-place (zero allocations inside rAF).
 */
export function stepPong(
  s: PongState,
  dtSec: number,
  rand: () => number = Math.random,
): void {
  const dt = clamp(dtSec, 0, 0.05);
  const minPaddleY = 2.6 + PONG_PADDLE_H / 2;
  const maxPaddleY = PONG_HEIGHT - 2.6 - PONG_PADDLE_H / 2;

  if (s.pauseTimer > 0) {
    s.pauseTimer -= dt;
    s.leftY += (PONG_HEIGHT / 2 - s.leftY) * Math.min(1, dt * 6);
    s.rightY += (PONG_HEIGHT / 2 - s.rightY) * Math.min(1, dt * 6);
    if (s.pauseTimer <= 0) {
      const nextDir = s.lastScorer === 'left' ? 1 : -1;
      const speed = 25 + rand() * 9;
      s.ballX = PONG_WIDTH / 2;
      s.ballY = 6 + rand() * (PONG_HEIGHT - 12);
      s.vx = nextDir * speed;
      s.vy = (rand() < 0.5 ? -1 : 1) * (7 + rand() * 11);
      s.rallyHits = 0;
      s.leftError = (rand() - 0.5) * 1.8;
      s.rightError = (rand() - 0.5) * 1.8;
      s.lastScorer = null;
    }
    return;
  }

  s.ballX += s.vx * dt;
  s.ballY += s.vy * dt;

  // Bounce top & bottom rails
  const minBallY = 2.6 + PONG_BALL_SIZE / 2;
  const maxBallY = PONG_HEIGHT - 2.6 - PONG_BALL_SIZE / 2;
  if (s.ballY <= minBallY) {
    s.ballY = minBallY;
    s.vy = Math.abs(s.vy);
  } else if (s.ballY >= maxBallY) {
    s.ballY = maxBallY;
    s.vy = -Math.abs(s.vy);
  }

  // Imperfect organic AI paddles — faster when ball approaches, relaxes otherwise
  const aiMaxLeft = s.vx < 0 ? (s.rallyHits > 5 ? 16 : 21.5) : 10;
  const aiMaxRight = s.vx > 0 ? (s.rallyHits > 5 ? 16 : 21.5) : 10;

  const targetLeft = s.vx < 0 ? s.ballY + s.leftError : PONG_HEIGHT / 2 + s.leftError * 1.5;
  const targetRight = s.vx > 0 ? s.ballY + s.rightError : PONG_HEIGHT / 2 + s.rightError * 1.5;

  const dL = clamp(targetLeft - s.leftY, -aiMaxLeft * dt, aiMaxLeft * dt);
  const dR = clamp(targetRight - s.rightY, -aiMaxRight * dt, aiMaxRight * dt);
  s.leftY = clamp(s.leftY + dL, minPaddleY, maxPaddleY);
  s.rightY = clamp(s.rightY + dR, minPaddleY, maxPaddleY);

  // Left paddle hit
  const halfBall = PONG_BALL_SIZE / 2;
  const leftFace = PONG_LEFT_X + PONG_PADDLE_W;
  if (
    s.vx < 0 &&
    s.ballX - halfBall <= leftFace &&
    s.ballX + halfBall >= PONG_LEFT_X &&
    Math.abs(s.ballY - s.leftY) <= PONG_PADDLE_H / 2 + halfBall + 0.6
  ) {
    s.ballX = leftFace + halfBall;
    const hitOffset = (s.ballY - s.leftY) / (PONG_PADDLE_H / 2);
    const speed = Math.min(40, Math.abs(s.vx) * 1.045);
    s.vx = speed;
    s.vy = hitOffset * 20 + (rand() - 0.5) * 6;
    s.rallyHits++;
    s.rightError = (rand() - 0.5) * (s.rallyHits > 4 ? 3.2 : 1.6);
  }

  // Right paddle hit
  const rightFace = PONG_RIGHT_X;
  if (
    s.vx > 0 &&
    s.ballX + halfBall >= rightFace &&
    s.ballX - halfBall <= PONG_RIGHT_X + PONG_PADDLE_W &&
    Math.abs(s.ballY - s.rightY) <= PONG_PADDLE_H / 2 + halfBall + 0.6
  ) {
    s.ballX = rightFace - halfBall;
    const hitOffset = (s.ballY - s.rightY) / (PONG_PADDLE_H / 2);
    const speed = Math.min(40, Math.abs(s.vx) * 1.045);
    s.vx = -speed;
    s.vy = hitOffset * 20 + (rand() - 0.5) * 6;
    s.rallyHits++;
    s.leftError = (rand() - 0.5) * (s.rallyHits > 4 ? 3.2 : 1.6);
  }

  // Point scored -> brief re-serve beat
  if (s.ballX < 4.5) {
    s.lastScorer = 'right';
    s.pauseTimer = 0.58;
  } else if (s.ballX > PONG_WIDTH - 4.5) {
    s.lastScorer = 'left';
    s.pauseTimer = 0.58;
  }
}

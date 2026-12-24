export const TETRIS_COLS = 12;
export const TETRIS_ROWS = 7;

export type TetrisPieceId = 'I' | 'O' | 'T' | 'L' | 'J' | 'S' | 'Z';

export interface TetrisCell {
  readonly x: number;
  readonly y: number;
  readonly color: string;
}

export interface TetrisActivePiece {
  readonly id: TetrisPieceId;
  readonly rotation: number;
  readonly x: number;
  readonly y: number;
  readonly targetRotation: number;
  readonly targetX: number;
}

export interface TetrisState {
  /** Row-major grid (`TETRIS_ROWS` x `TETRIS_COLS`). `null` = empty, string = hex color. */
  readonly grid: readonly (readonly (string | null)[])[];
  readonly bag: readonly TetrisPieceId[];
  readonly active: TetrisActivePiece | null;
  readonly clearingRows: readonly number[];
  readonly flashTicks: number;
  readonly resetTicks: number;
  readonly linesCleared: number;
}

export const TETRIS_PIECE_COLORS: Readonly<Record<TetrisPieceId, string>> = {
  I: '#67e8f9',
  O: '#fde68a',
  T: '#c4b5fd',
  L: '#f9a8d4',
  J: '#93c5fd',
  S: '#6ee7b7',
  Z: '#a5b4fc',
};

const ALL_PIECES: readonly TetrisPieceId[] = ['I', 'O', 'T', 'L', 'J', 'S', 'Z'];

type Coord = readonly [number, number];

const PIECE_SHAPES: Readonly<Record<TetrisPieceId, readonly (readonly Coord[])[]>> = {
  I: [
    [[0, 0], [1, 0], [2, 0], [3, 0]],
    [[0, 0], [0, 1], [0, 2], [0, 3]],
  ],
  O: [
    [[0, 0], [1, 0], [0, 1], [1, 1]],
  ],
  T: [
    [[0, 0], [1, 0], [2, 0], [1, 1]],
    [[1, 0], [0, 1], [1, 1], [1, 2]],
    [[1, 0], [0, 1], [1, 1], [2, 1]],
    [[0, 0], [0, 1], [1, 1], [0, 2]],
  ],
  L: [
    [[0, 0], [0, 1], [0, 2], [1, 2]],
    [[0, 0], [1, 0], [2, 0], [0, 1]],
    [[0, 0], [1, 0], [1, 1], [1, 2]],
    [[2, 0], [0, 1], [1, 1], [2, 1]],
  ],
  J: [
    [[1, 0], [1, 1], [0, 2], [1, 2]],
    [[0, 0], [0, 1], [1, 1], [2, 1]],
    [[0, 0], [1, 0], [0, 1], [0, 2]],
    [[0, 0], [1, 0], [2, 0], [2, 1]],
  ],
  S: [
    [[1, 0], [2, 0], [0, 1], [1, 1]],
    [[0, 0], [0, 1], [1, 1], [1, 2]],
  ],
  Z: [
    [[0, 0], [1, 0], [1, 1], [2, 1]],
    [[1, 0], [0, 1], [1, 1], [0, 2]],
  ],
};

function makeEmptyGrid(): (string | null)[][] {
  return Array.from({ length: TETRIS_ROWS }, () =>
    Array.from({ length: TETRIS_COLS }, () => null),
  );
}

function getShape(id: TetrisPieceId, rotation: number): readonly Coord[] {
  const rots = PIECE_SHAPES[id];
  const idx = ((rotation % rots.length) + rots.length) % rots.length;
  return rots[idx]!;
}

function shapeWidth(shape: readonly Coord[]): number {
  let maxX = 0;
  for (const [dx] of shape) {
    if (dx > maxX) maxX = dx;
  }
  return maxX + 1;
}

function collides(
  grid: readonly (readonly (string | null)[])[],
  shape: readonly Coord[],
  x: number,
  y: number,
): boolean {
  for (const [dx, dy] of shape) {
    const nx = x + dx;
    const ny = y + dy;
    if (nx < 0 || nx >= TETRIS_COLS || ny >= TETRIS_ROWS) return true;
    if (ny >= 0 && grid[ny]![nx] !== null) return true;
  }
  return false;
}

function drawFromBag(
  bag: readonly TetrisPieceId[],
  rand: () => number,
): { readonly id: TetrisPieceId; readonly nextBag: readonly TetrisPieceId[] } {
  const queue = bag.slice();
  if (queue.length === 0) {
    queue.push(...ALL_PIECES);
    for (let i = queue.length - 1; i > 0; i--) {
      const j = Math.max(0, Math.min(i, Math.floor(rand() * (i + 1))));
      const tmp = queue[i]!;
      queue[i] = queue[j]!;
      queue[j] = tmp;
    }
  }
  const id = queue.shift()!;
  return { id, nextBag: queue };
}

function evaluateBoard(grid: readonly (readonly (string | null)[])[]): number {
  let fullLines = 0;
  let holes = 0;
  const heights = new Array<number>(TETRIS_COLS).fill(0);

  for (let r = 0; r < TETRIS_ROWS; r++) {
    let filled = 0;
    for (let c = 0; c < TETRIS_COLS; c++) {
      if (grid[r]![c] !== null) filled++;
    }
    if (filled === TETRIS_COLS) fullLines++;
  }

  for (let c = 0; c < TETRIS_COLS; c++) {
    let seenBlock = false;
    for (let r = 0; r < TETRIS_ROWS; r++) {
      if (grid[r]![c] !== null) {
        if (!seenBlock) {
          seenBlock = true;
          heights[c] = TETRIS_ROWS - r;
        }
      } else if (seenBlock) {
        holes++;
      }
    }
  }

  let aggregateHeight = 0;
  let bumpiness = 0;
  for (let c = 0; c < TETRIS_COLS; c++) {
    aggregateHeight += heights[c]!;
    if (c > 0) bumpiness += Math.abs(heights[c]! - heights[c - 1]!);
  }

  return fullLines * 14 - aggregateHeight * 1.1 - holes * 5.2 - bumpiness * 0.45;
}

function chooseTargetPlacement(
  grid: readonly (readonly (string | null)[])[],
  id: TetrisPieceId,
  rand: () => number,
): { readonly targetRotation: number; readonly targetX: number } {
  const rots = PIECE_SHAPES[id];
  const candidates: { rotation: number; x: number; score: number }[] = [];

  for (let rot = 0; rot < rots.length; rot++) {
    const shape = rots[rot]!;
    const maxStartX = TETRIS_COLS - shapeWidth(shape);
    for (let x = 0; x <= maxStartX; x++) {
      let y = 0;
      if (collides(grid, shape, x, y)) continue;
      while (!collides(grid, shape, x, y + 1)) {
        y++;
      }
      const clone = grid.map((row) => row.slice());
      for (const [dx, dy] of shape) {
        clone[y + dy]![x + dx] = TETRIS_PIECE_COLORS[id];
      }
      candidates.push({
        rotation: rot,
        x,
        score: evaluateBoard(clone) + (rand() - 0.5) * 0.65,
      });
    }
  }

  if (candidates.length === 0) {
    return { targetRotation: 0, targetX: Math.max(0, Math.floor((TETRIS_COLS - shapeWidth(rots[0]!)) / 2)) };
  }

  candidates.sort((a, b) => b.score - a.score);
  // Subtle human-like imperfection: ~18% chance to pick the 2nd-best move
  const pickIdx = candidates.length > 1 && rand() < 0.18 ? 1 : 0;
  const pick = candidates[pickIdx]!;
  return { targetRotation: pick.rotation, targetX: pick.x };
}

function spawnNextPiece(
  grid: readonly (readonly (string | null)[])[],
  bag: readonly TetrisPieceId[],
  rand: () => number,
): { readonly active: TetrisActivePiece | null; readonly nextBag: readonly TetrisPieceId[] } {
  const { id, nextBag } = drawFromBag(bag, rand);
  const { targetRotation, targetX } = chooseTargetPlacement(grid, id, rand);
  const startShape = getShape(id, 0);
  const startX = Math.max(0, Math.floor((TETRIS_COLS - shapeWidth(startShape)) / 2));

  if (collides(grid, startShape, startX, 0)) {
    return { active: null, nextBag };
  }
  return {
    active: {
      id,
      rotation: 0,
      x: startX,
      y: 0,
      targetRotation,
      targetX,
    },
    nextBag,
  };
}

/**
 * Creates a fresh Tetris simulation optionally seeded with 1–2 partial base rows
 * so the monitor feels alive right away rather than empty for several seconds.
 */
export function createTetrisState(
  rand: () => number = Math.random,
  seedBase = true,
): TetrisState {
  const grid = makeEmptyGrid();
  if (seedBase) {
    const palette = Object.values(TETRIS_PIECE_COLORS);
    const gapCol = Math.floor(rand() * (TETRIS_COLS - 2)) + 1;
    const secondGap = (gapCol + 3 + Math.floor(rand() * 4)) % TETRIS_COLS;
    for (let c = 0; c < TETRIS_COLS; c++) {
      if (c === gapCol || c === secondGap) continue;
      grid[TETRIS_ROWS - 1]![c] = palette[Math.floor(rand() * palette.length)]!;
      if (rand() < 0.38) {
        grid[TETRIS_ROWS - 2]![c] = palette[Math.floor(rand() * palette.length)]!;
      }
    }
  }

  const { active, nextBag } = spawnNextPiece(grid, [], rand);
  return {
    grid,
    bag: nextBag,
    active,
    clearingRows: [],
    flashTicks: 0,
    resetTicks: 0,
    linesCleared: 0,
  };
}

/** Advances the autonomous mini-Tetris game by one crisp step. */
export function stepTetris(
  state: TetrisState,
  rand: () => number = Math.random,
): TetrisState {
  if (state.resetTicks > 0) {
    const nextReset = state.resetTicks - 1;
    if (nextReset === 0) {
      return createTetrisState(rand, false);
    }
    return { ...state, resetTicks: nextReset };
  }

  if (state.clearingRows.length > 0) {
    if (state.flashTicks > 1) {
      return { ...state, flashTicks: state.flashTicks - 1 };
    }
    const clearingSet = new Set(state.clearingRows);
    const surviving = state.grid.filter((_, r) => !clearingSet.has(r)).map((row) => row.slice());
    while (surviving.length < TETRIS_ROWS) {
      surviving.unshift(Array.from({ length: TETRIS_COLS }, () => null));
    }
    const { active, nextBag } = spawnNextPiece(surviving, state.bag, rand);
    return {
      grid: surviving,
      bag: nextBag,
      active,
      clearingRows: [],
      flashTicks: 0,
      resetTicks: active === null ? 3 : 0,
      linesCleared: state.linesCleared + state.clearingRows.length,
    };
  }

  if (state.active === null) {
    const { active, nextBag } = spawnNextPiece(state.grid, state.bag, rand);
    if (active === null) {
      return { ...state, resetTicks: 3 };
    }
    return { ...state, active, bag: nextBag };
  }

  let { rotation, x, y } = state.active;
  const { id, targetRotation, targetX } = state.active;

  // Step 1: Rotate gradually toward target orientation
  if (rotation !== targetRotation) {
    const nextRot = (rotation + 1) % PIECE_SHAPES[id].length;
    const candidateShape = getShape(id, nextRot);
    const clampedX = Math.min(x, TETRIS_COLS - shapeWidth(candidateShape));
    if (!collides(state.grid, candidateShape, clampedX, y)) {
      rotation = nextRot;
      x = clampedX;
    }
  }

  // Step 2: Slide one column toward target X (feels like real inputs)
  const activeShape = getShape(id, rotation);
  if (x !== targetX) {
    const stepX = x < targetX ? x + 1 : x - 1;
    if (!collides(state.grid, activeShape, stepX, y)) {
      x = stepX;
    }
  }

  // Step 3: Gravity drop or lock
  if (!collides(state.grid, activeShape, x, y + 1)) {
    return {
      ...state,
      active: { id, rotation, x, y: y + 1, targetRotation, targetX },
    };
  }

  // Lock onto stack
  const nextGrid = state.grid.map((row) => row.slice());
  const color = TETRIS_PIECE_COLORS[id];
  for (const [dx, dy] of activeShape) {
    const ny = y + dy;
    const nx = x + dx;
    if (ny >= 0 && ny < TETRIS_ROWS && nx >= 0 && nx < TETRIS_COLS) {
      nextGrid[ny]![nx] = color;
    }
  }

  const clearingRows: number[] = [];
  for (let r = 0; r < TETRIS_ROWS; r++) {
    if (nextGrid[r]!.every((cell) => cell !== null)) {
      clearingRows.push(r);
    }
  }

  if (clearingRows.length > 0) {
    return {
      ...state,
      grid: nextGrid,
      active: null,
      clearingRows,
      flashTicks: 2,
    };
  }

  const { active, nextBag } = spawnNextPiece(nextGrid, state.bag, rand);
  return {
    ...state,
    grid: nextGrid,
    bag: nextBag,
    active,
    clearingRows: [],
    flashTicks: 0,
    resetTicks: active === null ? 3 : 0,
  };
}

/** Flattens settled + active blocks into renderable SVG cell descriptors. */
export function getTetrisRenderCells(state: TetrisState): {
  readonly settled: readonly TetrisCell[];
  readonly active: readonly TetrisCell[];
} {
  const settled: TetrisCell[] = [];
  for (let r = 0; r < TETRIS_ROWS; r++) {
    for (let c = 0; c < TETRIS_COLS; c++) {
      const color = state.grid[r]![c];
      if (color !== null && color !== undefined) {
        settled.push({ x: c, y: r, color });
      }
    }
  }

  const active: TetrisCell[] = [];
  if (state.active !== null) {
    const shape = getShape(state.active.id, state.active.rotation);
    const color = TETRIS_PIECE_COLORS[state.active.id];
    for (const [dx, dy] of shape) {
      active.push({
        x: state.active.x + dx,
        y: state.active.y + dy,
        color,
      });
    }
  }

  return { settled, active };
}

import type { CSSProperties } from 'react';

/**
 * The EcoCore loading animation: a square dot matrix of white circles where a
 * pulse of light travels from the bottom-right dot to the top-left one, the
 * glow "spreading" through the circles between them. Pure CSS — one staggered
 * keyframe animation, no rAF loop, no re-renders.
 *
 * Shown while a project is being opened or saved. Background autosave stays
 * silent on purpose; the big overlay is only for user-initiated tasks.
 */

/** Dots per side of the square matrix. */
export const DOT_MATRIX_GRID = 4;
/** Delay between adjacent diagonal wavefronts. */
export const DOT_WAVE_STEP_MS = 110;
/** One full pulse cycle (including the rest between sweeps). */
export const DOT_CYCLE_MS = 1500;

/**
 * Animation delay for one dot. Row 0 is the top row, column 0 the left column,
 * so the bottom-right dot (grid-1, grid-1) lights up first and the wave
 * reaches the top-left dot last — bottom-right → top-left.
 */
export function dotWaveDelay(row: number, col: number, grid = DOT_MATRIX_GRID, stepMs = DOT_WAVE_STEP_MS): number {
  const fromBottom = grid - 1 - row;
  const fromRight = grid - 1 - col;
  return (fromBottom + fromRight) * stepMs;
}

export function DotMatrixLoader({ label = 'Loading' }: { readonly label?: string }) {
  const dots: Array<{ readonly row: number; readonly col: number }> = [];
  for (let row = 0; row < DOT_MATRIX_GRID; row += 1) {
    for (let col = 0; col < DOT_MATRIX_GRID; col += 1) {
      dots.push({ row, col });
    }
  }
  return (
    <div
      className="dot-matrix"
      role="img"
      aria-label={label}
      data-testid="dot-matrix-loader"
      style={{ '--dot-cycle': `${DOT_CYCLE_MS}ms` } as CSSProperties}
    >
      {dots.map(({ row, col }) => (
        <span
          key={`${row}-${col}`}
          className="dot-matrix-dot"
          style={{ animationDelay: `${dotWaveDelay(row, col)}ms` }}
        />
      ))}
    </div>
  );
}

/**
 * Full-screen overlay for user-initiated open/save tasks. Blocks the UI
 * politely (solid scrim, v28 removed the blur), announces itself to
 * assistive tech, and keeps the brand animation front and centre.
 *
 * v50.1: `detail` is the optional second line under the label — the save
 * flow uses it for streaming byte progress ("47% — 334 MB / 710 MB") so a
 * large full write reads as a transfer in motion, not a hang.
 */
export function BusyOverlay({
  label,
  detail = null,
  testId = 'busy-overlay',
}: {
  readonly label: string;
  readonly detail?: string | null;
  readonly testId?: string;
}) {
  return (
    <div className="busy-overlay" data-testid={testId} role="status" aria-live="polite">
      <div className="busy-overlay-tile">
        <DotMatrixLoader label={label} />
        <span className="busy-overlay-label">{label}</span>
        {detail !== null && detail !== '' ? (
          <span className="busy-overlay-detail" data-testid="busy-overlay-detail">
            {detail}
          </span>
        ) : null}
      </div>
    </div>
  );
}

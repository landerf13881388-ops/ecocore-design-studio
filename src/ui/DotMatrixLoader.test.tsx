// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BusyOverlay, DOT_MATRIX_GRID, DOT_WAVE_STEP_MS, DotMatrixLoader, dotWaveDelay } from './DotMatrixLoader';
import { remainingLoaderDelay } from './busy-gate';

let container: HTMLElement | null = null;
let root: Root | null = null;

function render(ui: React.ReactElement): void {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(ui);
  });
}

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  container?.remove();
  container = null;
  root = null;
});

describe('dot matrix loader', () => {
  it('renders a 4×4 square of dots', () => {
    render(<DotMatrixLoader />);
    const dots = container?.querySelectorAll('.dot-matrix-dot');
    expect(dots?.length).toBe(DOT_MATRIX_GRID * DOT_MATRIX_GRID);
  });

  it('lights the bottom-right dot first and the top-left last', () => {
    const last = DOT_MATRIX_GRID - 1;
    expect(dotWaveDelay(last, last)).toBe(0);
    expect(dotWaveDelay(0, 0)).toBe(2 * (DOT_MATRIX_GRID - 1) * DOT_WAVE_STEP_MS);
    // Diagonal distance must increase monotonically towards the top-left.
    for (let row = 0; row < DOT_MATRIX_GRID; row += 1) {
      for (let col = 0; col < DOT_MATRIX_GRID; col += 1) {
        expect(dotWaveDelay(row, col)).toBeLessThanOrEqual(dotWaveDelay(0, 0));
        expect(dotWaveDelay(row, col)).toBeGreaterThanOrEqual(0);
      }
    }
    // Adjacent dots towards bottom-right light up one step earlier.
    expect(dotWaveDelay(0, 1)).toBe(dotWaveDelay(0, 0) - DOT_WAVE_STEP_MS);
    expect(dotWaveDelay(1, 0)).toBe(dotWaveDelay(0, 0) - DOT_WAVE_STEP_MS);
  });

  it('attaches the wave delay to each dot element', () => {
    render(<DotMatrixLoader />);
    const firstDot = container?.querySelector<HTMLElement>('.dot-matrix-dot');
    expect(firstDot?.style.animationDelay).toBe(`${dotWaveDelay(0, 0)}ms`);
  });

  it('exposes the busy overlay as a live status region', () => {
    render(<BusyOverlay label="Saving project…" testId="busy-overlay-test" />);
    const overlay = container?.querySelector('[data-testid="busy-overlay-test"]');
    expect(overlay).not.toBeNull();
    expect(overlay?.getAttribute('role')).toBe('status');
    expect(overlay?.textContent).toContain('Saving project…');
    expect(container?.querySelector('[data-testid="dot-matrix-loader"]')).not.toBeNull();
  });
});

describe('busy gate', () => {
  it('holds the overlay for the minimum visible time in real runs', () => {
    const started = 1_000;
    expect(remainingLoaderDelay(started, started + 200, 750)).toBe(550);
    expect(remainingLoaderDelay(started, started + 10_000, 750)).toBe(0);
  });

  it('never waits in test mode so suites stay fast', () => {
    expect(remainingLoaderDelay(Date.now())).toBe(0);
  });
});

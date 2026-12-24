// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createDemoStore } from '../../app/demo';
import { EditorShell } from '../EditorShell';
import { PerfBenchDialog } from './PerfBenchDialog';
import { PerfHud } from './PerfHud';
import type { Camera } from '../../engine';

beforeAll(() => {
  // jsdom ships neither ResizeObserver nor a 2D canvas backend.
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
  HTMLCanvasElement.prototype.getContext = () => null;
});

describe('PerfBenchDialog', () => {
  function mountDialog(): { container: HTMLElement; root: Root } {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const cameraRef = { current: { x: 0, y: 0, zoom: 1 } as Camera };
    act(() => {
      root.render(
        <PerfBenchDialog
          open
          onClose={() => {}}
          store={createDemoStore().store}
          cameraRef={cameraRef}
          onCameraChange={() => {}}
          tool="select"
          onToolChange={() => {}}
          onSelectionChange={() => {}}
          canvasStageRef={{ current: null }}
          hudEnabled={false}
          onHudToggle={() => {}}
        />,
      );
    });
    return { container, root };
  }

  it('renders the preset picker, hint and run button when open', () => {
    const { container, root } = mountDialog();
    const panel = container.querySelector('[data-testid="perf-bench"]');
    expect(panel).not.toBeNull();
    expect(panel?.getAttribute('role')).toBe('dialog');
    const options = panel?.querySelectorAll('select option');
    expect(options).toHaveLength(3);
    expect(panel?.textContent).toContain('Best in a fresh New document');
    expect(panel?.querySelector('[data-testid="perf-bench-run"]')).not.toBeNull();
    act(() => root.unmount());
  });

  it('renders nothing when closed', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const cameraRef = { current: { x: 0, y: 0, zoom: 1 } as Camera };
    act(() => {
      root.render(
        <PerfBenchDialog
          open={false}
          onClose={() => {}}
          store={createDemoStore().store}
          cameraRef={cameraRef}
          onCameraChange={() => {}}
          tool="select"
          onToolChange={() => {}}
          onSelectionChange={() => {}}
          canvasStageRef={{ current: null }}
          hudEnabled={false}
          onHudToggle={() => {}}
        />,
      );
    });
    expect(container.querySelector('[data-testid="perf-bench"]')).toBeNull();
    act(() => root.unmount());
  });
});

describe('PerfHud', () => {
  it('renders the metric pill only while enabled', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(<PerfHud enabled={false} />);
    });
    expect(container.querySelector('[data-testid="perf-hud"]')).toBeNull();
    act(() => {
      root.render(<PerfHud enabled />);
    });
    const hud = container.querySelector('[data-testid="perf-hud"]');
    expect(hud).not.toBeNull();
    expect(hud?.textContent).toContain('fps');
    expect(hud?.textContent).toContain('LT');
    act(() => root.unmount());
  });
});

describe('EditorShell integration (F9 + palette)', () => {
  function mountShell(): { container: HTMLElement; root: Root } {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(<EditorShell session={createDemoStore()} />);
    });
    return { container, root };
  }

  function pressF9(): void {
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'F9', bubbles: true, cancelable: true }),
      );
    });
  }

  function pressF10(): void {
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'F10', bubbles: true, cancelable: true }),
      );
    });
  }

  it('F9 does not open the internal benchmark panel for users', () => {
    const { container, root } = mountShell();
    expect(container.querySelector('[data-testid="perf-bench"]')).toBeNull();
    pressF9();
    expect(container.querySelector('[data-testid="perf-bench"]')).toBeNull();
    act(() => root.unmount());
  });

  it('F10 does not open the internal functional QA panel for users', () => {
    const { container, root } = mountShell();
    expect(container.querySelector('[data-testid="functional-qa"]')).toBeNull();
    pressF10();
    expect(container.querySelector('[data-testid="functional-qa"]')).toBeNull();
    act(() => root.unmount());
  });

  it('the command palette hides internal diagnostic tools from users', () => {
    const { container, root } = mountShell();
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'k',
          code: 'KeyK',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    const paletteText = container.textContent ?? '';
    expect(paletteText).not.toContain('Performance benchmark');
    expect(paletteText).not.toContain('Functional QA snapshot');
    expect(paletteText).not.toContain('Export diagnostics bundle');
    act(() => root.unmount());
  });
});

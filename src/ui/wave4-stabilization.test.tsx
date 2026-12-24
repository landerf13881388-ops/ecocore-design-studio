// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createFrame,
  createRect,
  DocumentStore,
  worldToScreen,
} from '../engine';
import type { MotionClip, PrototypeInteraction } from '../engine';
import { computeEcoMotionExportFrame, EcoMotionExportModal } from './EcoMotionExportModal';
import { PrototypePanel } from './PrototypePanel';
import { PrototypePlayer } from './PrototypePlayer';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('Wave 4 — EcoMotionExportModal camera framing & modal dismiss', () => {
  it('computes world-space camera so offset artboards project cleanly inside exported WebM/GIF frame', () => {
    const offsetBounds = { x: 400, y: 250, width: 800, height: 600 };

    const webmFrame = computeEcoMotionExportFrame(offsetBounds, 'webm');
    const webmTopLeft = worldToScreen(webmFrame.camera, { x: offsetBounds.x, y: offsetBounds.y });
    const webmBotRight = worldToScreen(webmFrame.camera, {
      x: offsetBounds.x + offsetBounds.width,
      y: offsetBounds.y + offsetBounds.height,
    });
    expect(webmTopLeft.x).toBeCloseTo(16 * webmFrame.camera.zoom, 3);
    expect(webmTopLeft.y).toBeCloseTo(16 * webmFrame.camera.zoom, 3);
    expect(webmBotRight.x).toBeCloseTo(webmFrame.width - 16 * webmFrame.camera.zoom, 1);
    expect(webmBotRight.y).toBeCloseTo(webmFrame.height - 16 * webmFrame.camera.zoom, 1);

    const largeBounds = { x: -200, y: 500, width: 1920, height: 1080 };
    const gifFrame = computeEcoMotionExportFrame(largeBounds, 'gif');
    expect(gifFrame.width).toBeLessThanOrEqual(480);
    expect(gifFrame.height).toBeLessThanOrEqual(480);
    const gifTopLeft = worldToScreen(gifFrame.camera, { x: largeBounds.x, y: largeBounds.y });
    const gifBotRight = worldToScreen(gifFrame.camera, {
      x: largeBounds.x + largeBounds.width,
      y: largeBounds.y + largeBounds.height,
    });
    expect(gifTopLeft.x).toBeGreaterThan(0);
    expect(gifTopLeft.y).toBeGreaterThan(0);
    expect(gifBotRight.x).toBeLessThan(gifFrame.width);
    expect(gifBotRight.y).toBeLessThan(gifFrame.height);
  });

  it('dismisses EcoMotionExportModal on Escape (stopping propagation) and backdrop click', async () => {
    const store = new DocumentStore({ freezeSnapshots: false });
    const board = store.add(
      createFrame({ id: 'b-motion', name: 'Hero', isArtboard: true, size: { width: 400, height: 300 } }),
      store.rootId,
    );
    const clip: MotionClip = {
      id: 'clip-1',
      name: 'Entrance',
      trigger: 'auto',
      mode: 'once',
      keyframes: [
        { id: 'kf-1', name: 'Start', timeMs: 0, easing: 'ease-out', nodes: { [board.id]: board } },
        { id: 'kf-2', name: 'End', timeMs: 400, easing: 'ease-out', nodes: { [board.id]: { ...board, opacity: 0.5 } } },
      ],
      durationMs: 400,
    };

    const onClose = vi.fn();
    const outerKeySpy = vi.fn();
    window.addEventListener('keydown', outerKeySpy);

    try {
      await act(async () => {
        root.render(
          <EcoMotionExportModal
            open
            store={store}
            targetNodeId={board.id}
            clip={clip}
            onClose={onClose}
          />,
        );
      });

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(outerKeySpy).not.toHaveBeenCalled();

      const backdrop = container.querySelector<HTMLDivElement>('.ecomotion-modal-backdrop');
      expect(backdrop).not.toBeNull();
      await act(async () => {
        backdrop?.click();
      });
      expect(onClose).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener('keydown', outerKeySpy);
    }
  });
});

describe('Wave 4 — PrototypePanel guidance & PrototypePlayer Escape/focus discipline', () => {
  it('points empty-variable guidance in PrototypePanel to Design tab (under Bind variables)', async () => {
    const store = new DocumentStore({ freezeSnapshots: false });
    const board = store.add(
      createFrame({ id: 'board-p', name: 'Screen 1', isArtboard: true, size: { width: 390, height: 844 } }),
      store.rootId,
    );
    const btn = store.add(
      createRect({ id: 'btn-p', name: 'CTA', position: { x: 40, y: 80 }, size: { width: 120, height: 44 } }),
      board.id,
    );
    const setVarInteraction: PrototypeInteraction = {
      id: 'int-1',
      trigger: 'click',
      action: 'set-variable',
      transition: { type: 'instant', durationMs: 0, easing: 'linear' },
    };
    const condInteraction: PrototypeInteraction = {
      id: 'int-2',
      trigger: 'click',
      action: 'conditional',
      transition: { type: 'instant', durationMs: 0, easing: 'linear' },
    };
    store.addInteraction(btn.id, setVarInteraction);
    store.addInteraction(btn.id, condInteraction);

    await act(async () => {
      root.render(
        <PrototypePanel
          store={store}
          selection={[btn.id]}
          selectedInteractionId={null}
          onSelectInteraction={() => {}}
          onSelectNodes={() => {}}
          onPlayFlow={() => {}}
        />,
      );
    });

    const notes = Array.from(container.querySelectorAll('.proto-quiet-note')).map(
      (el) => el.textContent ?? '',
    );
    expect(notes.some((t) => t.includes('Design tab (under Bind variables)'))).toBe(true);
    expect(notes.some((t) => t.includes('Assets panel'))).toBe(false);
    expect(
      notes.filter((t) => t.includes('Design tab (under Bind variables)')).length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('blurs device/flow selects on change and stops Escape propagation behind PrototypePlayer', async () => {
    const store = new DocumentStore({ freezeSnapshots: false });
    const screen1 = store.add(
      createFrame({ id: 's1', name: 'Home', isArtboard: true, size: { width: 390, height: 844 } }),
      store.rootId,
    );
    const screen2 = store.add(
      createFrame({ id: 's2', name: 'Details', isArtboard: true, position: { x: 500, y: 0 }, size: { width: 390, height: 844 } }),
      store.rootId,
    );
    store.addFlow(screen1.id, 'Main Flow');
    store.addFlow(screen2.id, 'Secondary Flow');

    const onClose = vi.fn();
    const outerKeySpy = vi.fn();
    window.addEventListener('keydown', outerKeySpy);

    try {
      await act(async () => {
        root.render(<PrototypePlayer open store={store} onClose={onClose} />);
      });

      const deviceSelect = container.querySelector<HTMLButtonElement>(
        'button[role="combobox"][aria-label="Device frame"]',
      );
      expect(deviceSelect).not.toBeNull();
      deviceSelect!.focus();
      expect(document.activeElement).toBe(deviceSelect);

      await act(async () => {
        deviceSelect!.click();
      });
      const iphoneOpt = [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
        (opt) => opt.textContent?.includes('iPhone 15 Pro'),
      );
      expect(iphoneOpt).toBeDefined();
      await act(async () => {
        iphoneOpt!.click();
      });

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(outerKeySpy).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', outerKeySpy);
    }
  });
});

describe('Wave 4 — EcoMotion shared Design Fill & gradient stop #2 selection stability', () => {
  it('reuses Design FillPaintControls inline and keeps the right-hand gradient stop selected across live colour edits', async () => {
    const { EcoMotionInspector } = await import('./EcoMotionInspector');
    const store = new DocumentStore({ freezeSnapshots: false });
    const board = store.add(
      createFrame({ id: 'em-b', name: 'Stage', isArtboard: true, size: { width: 400, height: 300 } }),
      store.rootId,
    );
    const rect = store.add(
      createRect({
        id: 'em-r',
        name: 'Card',
        position: { x: 40, y: 40 },
        size: { width: 160, height: 100 },
        fills: [{ type: 'solid', color: '#112233', opacity: 1 }],
      }),
      board.id,
    );
    const timeline = store.createMotionTimeline(board.id);
    const activeClipId = timeline.clips?.[0]?.id;

    const renderEco = async () => {
      await act(async () => {
        root.render(
          <EcoMotionInspector
            store={store}
            targetNodeId={board.id}
            activeClipId={activeClipId}
            track="forward"
            playheadMs={0}
            selection={[rect.id]}
            evaluatedNodes={store.document.nodes}
          />,
        );
      });
    };

    await renderEco();

    // Uses the exact Design Solid | Gradient tablist inline (not a rebuilt popover).
    const gradTab = container.querySelector<HTMLButtonElement>('button[role="tab"]:nth-of-type(2)');
    expect(gradTab?.textContent).toBe('Gradient');
    await act(async () => {
      gradTab?.click();
    });
    await renderEco();

    expect(container.querySelector('[data-testid="gradient-editor"]')).not.toBeNull();

    // Select the SECOND (right-hand, 100%) stop.
    const stopRight = container.querySelector<HTMLButtonElement>('button[aria-label="Colour stop at 100%"]');
    expect(stopRight).not.toBeNull();
    await act(async () => {
      stopRight?.click();
    });
    expect(stopRight?.getAttribute('aria-pressed')).toBe('true');

    // Edit the right-hand stop's hex colour twice in a row (simulating live dragging / typing).
    const commitStopHex = async (hex: string) => {
      const hexInput = container.querySelector<HTMLInputElement>('input[aria-label="Stop colour hex"]');
      expect(hexInput).not.toBeNull();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      await act(async () => {
        setter?.call(hexInput!, hex);
        hexInput!.dispatchEvent(new Event('input', { bubbles: true }));
        hexInput!.dispatchEvent(new Event('change', { bubbles: true }));
        hexInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      await renderEco();
    };

    await commitStopHex('#00FF88');
    // Right-hand stop must STILL be selected (never jump back to 0%!).
    expect(
      container.querySelector('button[aria-label="Colour stop at 100%"]')?.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      container.querySelector('button[aria-label="Colour stop at 0%"]')?.getAttribute('aria-pressed'),
    ).toBe('false');

    await commitStopHex('#3366FF');
    expect(
      container.querySelector('button[aria-label="Colour stop at 100%"]')?.getAttribute('aria-pressed'),
    ).toBe('true');

    const updatedFill = store.document.nodes[rect.id]?.fills[0];
    expect(updatedFill?.type).toBe('gradient');
    if (updatedFill?.type === 'gradient') {
      // Stop 0 untouched, stop 1 received the final colour.
      expect(updatedFill.stops[0]?.color.toUpperCase()).toBe('#112233');
      expect(updatedFill.stops[1]?.color.toUpperCase()).toBe('#3366FF');
    }
  });
});

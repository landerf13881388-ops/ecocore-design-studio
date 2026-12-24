// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const { createDemoStoreMock } = vi.hoisted(() => ({
  createDemoStoreMock: vi.fn(() => {
    throw new Error('createDemoStore must not be called during Launcher startup');
  }),
}));

vi.mock('../app/demo', () => ({ createDemoStore: createDemoStoreMock }));

import { App } from './App';

beforeAll(() => {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
  HTMLCanvasElement.prototype.getContext = () => null;
});

describe('Launcher startup contract', () => {
  it('starts in Launcher without constructing a store or mounting the Editor', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    let renderError: unknown;

    try {
      await act(async () => {
        root.render(<App />);
      });
    } catch (error) {
      renderError = error;
    }

    expect(renderError).toBeUndefined();
    expect(createDemoStoreMock).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="studio-launcher"]')).not.toBeNull();
    expect(container.querySelector('.stage')).toBeNull();
    expect(container.querySelector('.stage-canvas')).toBeNull();

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});

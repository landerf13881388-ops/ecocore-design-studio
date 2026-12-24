// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createDemoStore } from '../../app/demo';
import { createCamera } from '../../engine/viewport/camera';
import { FunctionalQaDialog } from './FunctionalQaDialog';

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = () => null;
});

describe('FunctionalQaDialog', () => {
  function mount(open = true): { container: HTMLElement; root: Root } {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const cameraRef = { current: createCamera() };
    act(() => {
      root.render(
        <FunctionalQaDialog
          open={open}
          onClose={() => {}}
          store={createDemoStore().store}
          selection={[]}
          cameraRef={cameraRef}
          onCameraChange={(camera) => {
            cameraRef.current = camera;
          }}
          tool="select"
          onToolChange={() => {}}
          onSelectionChange={() => {}}
        />,
      );
    });
    return { container, root };
  }

  it('renders nothing when closed', () => {
    const { container, root } = mount(false);
    expect(container.querySelector('[data-testid="functional-qa"]')).toBeNull();
    act(() => root.unmount());
  });

  it('runs a read-only document and selection snapshot', () => {
    const { container, root } = mount();
    expect(container.querySelector('[data-testid="functional-qa-run"]')).not.toBeNull();
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="functional-qa-run"]')?.click();
    });
    const results = container.querySelector('[data-testid="functional-qa-results"]');
    expect(results).not.toBeNull();
    expect(results?.textContent).toContain('QA status: PASS');
    expect(results?.textContent).toContain('document-invariants');
    expect(results?.textContent).toContain('No functional findings');
    act(() => root.unmount());
  });
});

// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { createDemoStore } from '../../app/demo';
import { createCamera } from '../../engine/viewport/camera';
import { runFunctionalQaWorkflows } from './qa-driver';

describe('functional QA workflow driver', () => {
  it('blocks safely when the real stage canvas is unavailable', async () => {
    const { store } = createDemoStore();
    const cameraRef = { current: createCamera() };
    const scenarios = await runFunctionalQaWorkflows({
      store,
      cameraRef,
      tool: 'select',
      onToolChange: () => {},
      onCameraChange: (camera) => {
        cameraRef.current = camera;
      },
      onSelectionChange: () => {},
      getSelection: () => [],
    });
    expect(scenarios).toHaveLength(1);
    expect(scenarios[0]?.status).toBe('blocked');
    expect(scenarios[0]?.findings[0]?.code).toBe('stage-canvas-missing');
  });
});

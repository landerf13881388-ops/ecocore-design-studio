import { beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock('./native-project-file', () => ({
  isTauriRuntime: vi.fn(),
}));

import { isTauriRuntime } from './native-project-file';
import { AUTOSAVE_INTERVAL_MS, autosaveBridge, type AutosaveMeta } from './autosave';

const runtimeFlag = vi.mocked(isTauriRuntime);

function meta(overrides: Partial<AutosaveMeta> = {}): AutosaveMeta {
  return { schemaVersion: 1, savedAt: 42, displayName: 'Untitled.studio', ...overrides };
}

describe('autosave bridge', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    runtimeFlag.mockReturnValue(true);
  });

  it('uses a 30 second autosave interval', () => {
    expect(AUTOSAVE_INTERVAL_MS).toBe(30_000);
  });

  it('writes the payload first and the metadata commit marker second', async () => {
    invokeMock.mockResolvedValue(undefined);
    const bytes = new Uint8Array([1, 2, 3]);

    await autosaveBridge.write(meta(), bytes);

    const [payloadCall, metaCall] = invokeMock.mock.calls;
    expect(invokeMock.mock.calls).toHaveLength(2);
    expect(payloadCall).toEqual(['autosave_write_payload', bytes]);
    expect(metaCall).toEqual(['autosave_write_meta', { meta: meta() }]);
    const [payloadOrder, metaOrder] = invokeMock.mock.invocationCallOrder;
    expect((payloadOrder ?? 0) < (metaOrder ?? Number.MAX_SAFE_INTEGER)).toBe(true);
  });

  it('is a no-op outside the Tauri runtime', async () => {
    runtimeFlag.mockReturnValue(false);

    await autosaveBridge.write(meta(), new Uint8Array([1]));
    await expect(autosaveBridge.read()).resolves.toBeNull();
    await autosaveBridge.clear();

    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('reads null when no metadata commit marker exists', async () => {
    invokeMock.mockResolvedValue(null);

    await expect(autosaveBridge.read()).resolves.toBeNull();
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith('autosave_read_meta');
  });

  it('reads the snapshot bytes through the binary response', async () => {
    invokeMock
      .mockResolvedValueOnce(meta({ savedAt: 99, displayName: 'Crashed.studio' }))
      .mockResolvedValueOnce(new ArrayBuffer(4));

    const snapshot = await autosaveBridge.read();

    expect(snapshot).not.toBeNull();
    expect(snapshot?.meta.savedAt).toBe(99);
    expect(snapshot?.meta.displayName).toBe('Crashed.studio');
    expect(snapshot?.bytes).toBeInstanceOf(Uint8Array);
    expect(snapshot?.bytes.byteLength).toBe(4);
    expect(invokeMock).toHaveBeenNthCalledWith(2, 'autosave_read_payload');
  });

  it('clears the slot through the autosave_clear command', async () => {
    invokeMock.mockResolvedValue(undefined);

    await autosaveBridge.clear();

    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith('autosave_clear');
  });
});

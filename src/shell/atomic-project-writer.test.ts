import { describe, expect, it, vi } from 'vitest';
import {
  saveProjectContainerAtomically,
  type NativeAtomicProjectFileSystem,
  type NativeTempProjectFile,
} from './atomic-project-writer';

function createHarness(options: {
  readonly writeError?: Error;
  readonly flushError?: Error;
  readonly closeError?: Error;
  readonly replaceError?: Error;
  readonly withAbort?: boolean;
} = {}) {
  const events: string[] = [];
  const temp: NativeTempProjectFile = {
    path: '/projects/.Untitled.studio.tmp-1',
    write: vi.fn(async (bytes: Uint8Array) => {
      events.push(`write:${Array.from(bytes).join(',')}`);
      if (options.writeError !== undefined) throw options.writeError;
    }),
    flush: vi.fn(async () => {
      events.push('flush');
      if (options.flushError !== undefined) throw options.flushError;
    }),
    close: vi.fn(async () => {
      events.push('close');
      if (options.closeError !== undefined) throw options.closeError;
    }),
  };
  if (options.withAbort === true) {
    temp.abort = vi.fn(async () => {
      events.push('abort');
    });
  }

  const fileSystem: NativeAtomicProjectFileSystem = {
    createTempSibling: vi.fn(async (targetPath: string) => {
      events.push(`create:${targetPath}`);
      return temp;
    }),
    replaceAtomically: vi.fn(async (tempPath: string, targetPath: string) => {
      events.push(`replace:${tempPath}->${targetPath}`);
      if (options.replaceError !== undefined) throw options.replaceError;
    }),
    remove: vi.fn(async (path: string) => {
      events.push(`remove:${path}`);
    }),
  };

  return { events, fileSystem, temp };
}

function createByteStateHarness(options: {
  readonly createError?: Error;
  readonly writeError?: Error;
  readonly partialWriteBytes?: number;
  readonly replaceError?: Error;
} = {}) {
  const events: string[] = [];
  const originalTarget = new Uint8Array([0x53, 0x54, 0x55, 0x44, 0x49, 0x4f]);
  const state = {
    target: new Uint8Array(originalTarget),
    temp: null as Uint8Array | null,
  };
  const temp: NativeTempProjectFile = {
    path: '/projects/.Studio.studio.tmp-boundary',
    write: vi.fn(async (bytes: Uint8Array) => {
      const partialLength = options.partialWriteBytes ?? bytes.length;
      state.temp = bytes.slice(0, Math.max(0, Math.min(partialLength, bytes.length)));
      events.push(`write:${state.temp.length}/${bytes.length}`);
      if (options.writeError !== undefined) throw options.writeError;
      state.temp = bytes.slice();
    }),
    flush: vi.fn(async () => {
      events.push('flush');
    }),
    close: vi.fn(async () => {
      events.push('close');
    }),
    abort: vi.fn(async () => {
      events.push('abort');
    }),
  };
  const fileSystem: NativeAtomicProjectFileSystem = {
    createTempSibling: vi.fn(async (targetPath: string) => {
      events.push(`create:${targetPath}`);
      if (options.createError !== undefined) throw options.createError;
      state.temp = new Uint8Array();
      return temp;
    }),
    replaceAtomically: vi.fn(async (tempPath: string, targetPath: string) => {
      events.push(`replace:${tempPath}->${targetPath}`);
      if (options.replaceError !== undefined) throw options.replaceError;
      state.target = state.temp === null ? new Uint8Array() : new Uint8Array(state.temp);
      state.temp = null;
    }),
    remove: vi.fn(async (path: string) => {
      events.push(`remove:${path}`);
      state.temp = null;
    }),
  };

  return { events, fileSystem, originalTarget, state };
}

describe('native project atomic writer', () => {
  it('leaves the original target unchanged when the temporary file cannot be created', async () => {
    const error = new Error('cannot create temp file');
    const harness = createByteStateHarness({ createError: error });
    const markSaved = vi.fn();

    await expect(
      saveProjectContainerAtomically(
        new Uint8Array([1, 2, 3, 4]),
        '/projects/Studio.studio',
        harness.fileSystem,
        markSaved,
      ),
    ).rejects.toBe(error);

    expect(harness.state.target).toEqual(harness.originalTarget);
    expect(harness.state.temp).toBeNull();
    expect(harness.fileSystem.remove).not.toHaveBeenCalled();
    expect(markSaved).not.toHaveBeenCalled();
  });

  it('leaves the original target unchanged when a temporary write fails after partial bytes', async () => {
    const error = new Error('write interrupted');
    const harness = createByteStateHarness({
      writeError: error,
      partialWriteBytes: 2,
    });
    const markSaved = vi.fn();

    await expect(
      saveProjectContainerAtomically(
        new Uint8Array([1, 2, 3, 4]),
        '/projects/Studio.studio',
        harness.fileSystem,
        markSaved,
      ),
    ).rejects.toBe(error);

    expect(harness.events.some((event) => event.startsWith('write:2/4'))).toBe(true);
    expect(harness.events).toContain('abort');
    expect(harness.events.some((event) => event.startsWith('remove:'))).toBe(true);
    expect(harness.state.target).toEqual(harness.originalTarget);
    expect(harness.state.temp).toBeNull();
    expect(harness.fileSystem.replaceAtomically).not.toHaveBeenCalled();
    expect(markSaved).not.toHaveBeenCalled();
  });

  it('leaves the original target unchanged when replacement fails after flush and close', async () => {
    const error = new Error('rename interrupted');
    const harness = createByteStateHarness({ replaceError: error });
    const markSaved = vi.fn();

    await expect(
      saveProjectContainerAtomically(
        new Uint8Array([9, 8, 7, 6]),
        '/projects/Studio.studio',
        harness.fileSystem,
        markSaved,
      ),
    ).rejects.toBe(error);

    const flushIndex = harness.events.indexOf('flush');
    const closeIndex = harness.events.indexOf('close');
    const replaceIndex = harness.events.findIndex((event) => event.startsWith('replace:'));
    expect(flushIndex).toBeGreaterThanOrEqual(0);
    expect(closeIndex).toBeGreaterThan(flushIndex);
    expect(replaceIndex).toBeGreaterThan(closeIndex);
    expect(harness.events.some((event) => event.startsWith('remove:'))).toBe(true);
    expect(harness.state.target).toEqual(harness.originalTarget);
    expect(harness.state.temp).toBeNull();
    expect(markSaved).not.toHaveBeenCalled();
  });
  it('writes, flushes, closes, replaces, and only then marks the container saved', async () => {
    const harness = createHarness();
    const markSaved = vi.fn();

    await saveProjectContainerAtomically(
      new Uint8Array([80, 75, 3, 4]),
      '/projects/Poster.studio',
      harness.fileSystem,
      markSaved,
    );

    expect(harness.events).toEqual([
      'create:/projects/Poster.studio',
      'write:80,75,3,4',
      'flush',
      'close',
      'replace:/projects/.Untitled.studio.tmp-1->/projects/Poster.studio',
    ]);
    expect(markSaved).toHaveBeenCalledOnce();
    expect(harness.fileSystem.remove).not.toHaveBeenCalled();
  });

  it('cleans up a failed write and preserves the original error without marking saved', async () => {
    const error = new Error('disk full');
    const harness = createHarness({ writeError: error, withAbort: true });
    const markSaved = vi.fn();

    await expect(
      saveProjectContainerAtomically(
        new Uint8Array([1, 2]),
        '/projects/Poster.studio',
        harness.fileSystem,
        markSaved,
      ),
    ).rejects.toBe(error);

    expect(harness.events).toEqual([
      'create:/projects/Poster.studio',
      'write:1,2',
      'abort',
      'remove:/projects/.Untitled.studio.tmp-1',
    ]);
    expect(harness.fileSystem.replaceAtomically).not.toHaveBeenCalled();
    expect(markSaved).not.toHaveBeenCalled();
  });

  it('does not replace the target when flush fails and still removes the sibling temp file', async () => {
    const error = new Error('flush failed');
    const harness = createHarness({ flushError: error, withAbort: true });

    await expect(
      saveProjectContainerAtomically(
        new Blob([new Uint8Array([9, 8, 7])]),
        '/projects/Poster.studio',
        harness.fileSystem,
      ),
    ).rejects.toBe(error);

    expect(harness.events).toEqual([
      'create:/projects/Poster.studio',
      'write:9,8,7',
      'flush',
      'abort',
      'remove:/projects/.Untitled.studio.tmp-1',
    ]);
    expect(harness.fileSystem.replaceAtomically).not.toHaveBeenCalled();
  });

  it('keeps the close error authoritative and removes the temp path', async () => {
    const error = new Error('close failed');
    const harness = createHarness({ closeError: error, withAbort: true });

    await expect(
      saveProjectContainerAtomically(
        new Uint8Array([4]),
        '/projects/Poster.studio',
        harness.fileSystem,
      ),
    ).rejects.toBe(error);

    expect(harness.events).toEqual([
      'create:/projects/Poster.studio',
      'write:4',
      'flush',
      'close',
      'abort',
      'remove:/projects/.Untitled.studio.tmp-1',
    ]);
    expect(harness.fileSystem.replaceAtomically).not.toHaveBeenCalled();
  });

  it('removes a closed temp file if atomic replacement fails and preserves that error', async () => {
    const error = new Error('replace failed');
    const harness = createHarness({ replaceError: error, withAbort: true });
    const markSaved = vi.fn();

    await expect(
      saveProjectContainerAtomically(
        new Uint8Array([6, 6]),
        '/projects/Poster.studio',
        harness.fileSystem,
        markSaved,
      ),
    ).rejects.toBe(error);

    expect(harness.events).toEqual([
      'create:/projects/Poster.studio',
      'write:6,6',
      'flush',
      'close',
      'replace:/projects/.Untitled.studio.tmp-1->/projects/Poster.studio',
      'remove:/projects/.Untitled.studio.tmp-1',
    ]);
    expect(harness.fileSystem.replaceAtomically).toHaveBeenCalledOnce();
    expect(markSaved).not.toHaveBeenCalled();
  });
});

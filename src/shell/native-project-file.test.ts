// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { autosaveBridge } from './autosave';
import {
  formatInvokeError,
  nativeExportBridge,
  nativeProjectFileBridge,
} from './native-project-file';

interface RuntimeGlobals {
  __TAURI_INTERNALS__?: {
    invoke: (cmd: string, args?: unknown, options?: { headers?: unknown }) => Promise<unknown>;
  };
}

const globals = globalThis as unknown as RuntimeGlobals;
let previousInternals: RuntimeGlobals['__TAURI_INTERNALS__'];

function decodeFrame(frame: unknown): { meta: Record<string, unknown>; payload: number[] } {
  expect(frame).toBeInstanceOf(Uint8Array);
  const bytes = frame as Uint8Array;
  expect(bytes.byteOffset).toBe(0);
  expect(bytes.byteLength).toBe(bytes.buffer.byteLength);
  expect(bytes.byteLength).toBeGreaterThanOrEqual(4);
  const metaLen = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);
  const metaBytes = bytes.subarray(4, 4 + metaLen);
  const meta = JSON.parse(new TextDecoder().decode(metaBytes)) as Record<string, unknown>;
  const payload = Array.from(bytes.subarray(4 + metaLen));
  return { meta, payload };
}

afterEach(() => {
  if (previousInternals === undefined) {
    delete globals.__TAURI_INTERNALS__;
  } else {
    globals.__TAURI_INTERNALS__ = previousInternals;
  }
});

describe('native Tauri save IPC contract', () => {
  it('uses headerless framed binary bodies and JSON args for streamed writes', async () => {
    previousInternals = globals.__TAURI_INTERNALS__;
    const calls: Array<{ cmd: string; args: unknown; options?: { headers?: unknown } }> = [];
    globals.__TAURI_INTERNALS__ = {
      invoke: vi.fn(async (cmd: string, args?: unknown, options?: { headers?: unknown }) => {
        calls.push({ cmd, args, ...(options !== undefined ? { options } : {}) });
        if (cmd === 'native_begin_streamed_write') {
          return { sessionId: 'stream-42' };
        }
        return {
          file: { token: 'tok-1', fileName: 'Design.studio' },
          fileName: 'Design.studio',
        };
      }),
    };

    const backing = new Uint8Array([9, 1, 2, 3, 9]);
    const sliceView = backing.subarray(1, 4);

    const sessionId = await nativeProjectFileBridge.beginStreamedWrite(
      { token: 'tok-1', fileName: 'Design.studio' },
      { writeMode: 'existing', finalSize: 3, traceId: 't-1' },
    );
    expect(sessionId).toBe('stream-42');

    await nativeProjectFileBridge.writeStreamedChunk(sessionId, sliceView);
    await nativeProjectFileBridge.commitStreamedWrite(sessionId, 3);
    await nativeProjectFileBridge.abortStreamedWrite(sessionId);

    expect(calls[0]).toEqual({
      cmd: 'native_begin_streamed_write',
      args: { token: 'tok-1', writeMode: 'existing', finalSize: 3, traceId: 't-1' },
    });
    expect(calls[2]).toEqual({
      cmd: 'native_commit_streamed_write',
      args: { sessionId: 'stream-42', finalSize: 3 },
    });
    expect(calls[3]).toEqual({
      cmd: 'native_abort_streamed_write',
      args: { sessionId: 'stream-42' },
    });

    const chunkCall = calls[1]!;
    expect(chunkCall.cmd).toBe('native_write_streamed_chunk');
    expect(chunkCall.options).toBeUndefined();
    expect(decodeFrame(chunkCall.args)).toEqual({
      meta: { sessionId: 'stream-42' },
      payload: [1, 2, 3],
    });
  });

  it('uses headerless framed binary bodies for save, export, tail, and autosave tail commands', async () => {
    previousInternals = globals.__TAURI_INTERNALS__;
    const calls: Array<{ cmd: string; args: unknown; options?: { headers?: unknown } }> = [];
    globals.__TAURI_INTERNALS__ = {
      invoke: vi.fn(async (cmd: string, args?: unknown, options?: { headers?: unknown }) => {
        calls.push({ cmd, args, ...(options !== undefined ? { options } : {}) });
        return {
          file: { token: 'tok-2', fileName: 'App.studio' },
          fileName: 'App.studio',
        };
      }),
    };

    const backing = new Uint8Array([0, 4, 5, 6, 0]);
    const view = backing.subarray(1, 4);

    await nativeProjectFileBridge.saveProject(
      { token: 'tok-2', fileName: 'App.studio' },
      view,
      'trace-a',
    );
    await nativeProjectFileBridge.saveProjectTail(
      { token: 'tok-2', fileName: 'App.studio' },
      { startPosition: 100, finalSize: 103, expectedSourceSize: 102 },
      view,
      'trace-b',
    );
    await autosaveBridge.writePayloadTail(
      { startPosition: 50, finalSize: 53, expectedSourceSize: 52 },
      view,
    );
    await nativeExportBridge.writeTarget({ token: 'tok-exp', fileName: 'Card.png' }, view);

    for (const call of calls) {
      expect(call.options).toBeUndefined();
    }
    expect(decodeFrame(calls[0]?.args)).toEqual({
      meta: { token: 'tok-2', writeMode: 'existing', traceId: 'trace-a' },
      payload: [4, 5, 6],
    });
    expect(decodeFrame(calls[1]?.args)).toEqual({
      meta: {
        token: 'tok-2',
        startPosition: 100,
        finalSize: 103,
        expectedSourceSize: 102,
        traceId: 'trace-b',
      },
      payload: [4, 5, 6],
    });
    expect(decodeFrame(calls[2]?.args)).toEqual({
      meta: { startPosition: 50, finalSize: 53, expectedSourceSize: 52 },
      payload: [4, 5, 6],
    });
    expect(decodeFrame(calls[3]?.args)).toEqual({
      meta: { token: 'tok-exp', writeMode: 'create' },
      payload: [4, 5, 6],
    });
  });

  it('preserves Tauri Rust string rejections with stage labels', async () => {
    previousInternals = globals.__TAURI_INTERNALS__;
    globals.__TAURI_INTERNALS__ = {
      invoke: vi.fn(async () => {
        throw 'Access is denied. (os error 5)';
      }),
    };

    const file = { token: 'tok-3', fileName: 'Locked.studio' };
    await expect(
      nativeProjectFileBridge.beginStreamedWrite(file, { writeMode: 'create', finalSize: 10 }),
    ).rejects.toThrow('[stream-begin] Access is denied. (os error 5)');
    await expect(
      nativeProjectFileBridge.writeStreamedChunk('stream-1', new Uint8Array([1, 2])),
    ).rejects.toThrow('[stream-chunk] Access is denied. (os error 5)');
    await expect(
      nativeProjectFileBridge.commitStreamedWrite('stream-1', 10),
    ).rejects.toThrow('[stream-commit] Access is denied. (os error 5)');
    await expect(
      nativeProjectFileBridge.saveProjectTail(
        file,
        { startPosition: 0, finalSize: 2, expectedSourceSize: 2 },
        new Uint8Array([1, 2]),
      ),
    ).rejects.toThrow('[tail-write] Access is denied. (os error 5)');
    await expect(
      nativeProjectFileBridge.saveProject(file, new Uint8Array([1, 2])),
    ).rejects.toThrow('[write-project] Access is denied. (os error 5)');

    expect(formatInvokeError('Rust error')).toBe('Rust error');
    expect(formatInvokeError('   ')).toBe('Unknown error');
    expect(formatInvokeError(new Error('JS error'))).toBe('JS error');
    expect(formatInvokeError(404)).toBe('404');
  });
});

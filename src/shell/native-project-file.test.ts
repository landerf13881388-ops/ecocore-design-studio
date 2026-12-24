// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { autosaveBridge } from './autosave';
import { nativeProjectFileBridge } from './native-project-file';

interface RuntimeGlobals {
  __TAURI_INTERNALS__?: {
    invoke: (cmd: string, args?: unknown, options?: { headers?: unknown }) => Promise<unknown>;
  };
}

const globals = globalThis as unknown as RuntimeGlobals;
let previousInternals: RuntimeGlobals['__TAURI_INTERNALS__'];

afterEach(() => {
  if (previousInternals === undefined) {
    delete globals.__TAURI_INTERNALS__;
  } else {
    globals.__TAURI_INTERNALS__ = previousInternals;
  }
});

describe('native Tauri save IPC contract', () => {
  it('uses plain lowercase header objects, standalone Uint8Array views, and JSON args for streamed writes', async () => {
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
    const chunkBytes = chunkCall.args as Uint8Array;
    expect(chunkBytes).toBeInstanceOf(Uint8Array);
    expect(chunkBytes.byteOffset).toBe(0);
    expect(chunkBytes.byteLength).toBe(3);
    expect(Array.from(chunkBytes)).toEqual([1, 2, 3]);
    expect(chunkCall.options?.headers).not.toBeInstanceOf(Headers);
    expect(chunkCall.options?.headers).toEqual({ 'x-studio-session-id': 'stream-42' });
  });

  it('uses plain lowercase header objects for native_write_project, native_write_project_tail, and autosave_write_payload_tail', async () => {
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

    for (const call of calls) {
      expect(call.options?.headers).not.toBeInstanceOf(Headers);
      const sent = call.args as Uint8Array;
      expect(sent.byteOffset).toBe(0);
      expect(sent.byteLength).toBe(3);
      expect(Array.from(sent)).toEqual([4, 5, 6]);
    }
    expect(calls[0]?.options?.headers).toEqual({
      'x-studio-file-token': 'tok-2',
      'x-studio-write-mode': 'existing',
      'x-studio-trace-id': 'trace-a',
    });
    expect(calls[1]?.options?.headers).toEqual({
      'x-studio-file-token': 'tok-2',
      'x-studio-start-position': '100',
      'x-studio-final-size': '103',
      'x-studio-expected-source-size': '102',
      'x-studio-trace-id': 'trace-b',
    });
    expect(calls[2]?.options?.headers).toEqual({
      'x-studio-start-position': '50',
      'x-studio-final-size': '53',
      'x-studio-expected-source-size': '52',
    });
  });
});

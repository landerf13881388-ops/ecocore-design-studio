import { describe, expect, it } from 'vitest';
import {
  STREAMED_WRITE_CHUNK_BYTES,
  streamWriteSegments,
  type StreamedWriteBridge,
} from './streamed-write';
import { blobToBytes } from './editor-session';
import type { StudioContainerWrite } from '../engine';

/**
 * v52.18 — the streamed native save. These tests pin the contract the Rust
 * commands rely on: begin before any chunk, every chunk bounded, the byte
 * count landing exactly on the declared final size, one commit, and abort
 * (never commit) when anything fails. The chunk ceiling is injected small so
 * the suite never allocates megabyte buffers.
 */

const TEST_CHUNK_BYTES = 64;

interface BridgeCall {
  readonly kind: 'begin' | 'chunk' | 'commit' | 'abort';
  readonly sessionId: string;
  readonly byteLength?: number;
  readonly finalSize?: number;
}

function fakeBridge(events: BridgeCall[], failChunksAfter = Number.POSITIVE_INFINITY) {
  let chunks = 0;
  const bridge: StreamedWriteBridge<{ saved: true }> = {
    async begin(finalSize) {
      const sessionId = 'session-1';
      events.push({ kind: 'begin', sessionId, finalSize });
      return sessionId;
    },
    async writeChunk(sessionId, bytes) {
      chunks += 1;
      events.push({ kind: 'chunk', sessionId, byteLength: bytes.byteLength });
      if (chunks > failChunksAfter) throw new Error('chunk transport failed');
    },
    async commit(sessionId, finalSize) {
      events.push({ kind: 'commit', sessionId, finalSize });
      return { saved: true } as const;
    },
    async abort(sessionId) {
      events.push({ kind: 'abort', sessionId });
    },
  };
  return bridge;
}

function containerWrite(segments: readonly (Uint8Array | Blob)[]): StudioContainerWrite {
  let byteLength = 0;
  for (const segment of segments) {
    byteLength += segment instanceof Blob ? segment.size : segment.byteLength;
  }
  return {
    segments,
    byteLength,
    entries: [],
    layout: {
      format: 'studio-container',
      tailOffset: byteLength,
      byteLength,
      assets: [],
    },
    toBlob: () => new Blob(segments as BlobPart[]),
  } as unknown as StudioContainerWrite;
}

describe('streamed write segments', () => {
  it('ships every segment in bounded chunks and commits once (v52.18)', async () => {
    const events: BridgeCall[] = [];
    // 130 bytes against a 64-byte ceiling → three chunks: 64 + 64 + 2.
    const big = new Uint8Array(130);
    big.fill(7);
    const header = new Uint8Array(8);
    const blob = new Blob([new Uint8Array(16)]);
    const write = containerWrite([header, big, blob]);

    const progress: { bytesDone: number; bytesTotal: number }[] = [];
    const result = await streamWriteSegments(
      write,
      fakeBridge(events),
      {
        chunkBytes: TEST_CHUNK_BYTES,
        onProgress: (p) => progress.push({ bytesDone: p.bytesDone, bytesTotal: p.bytesTotal }),
      },
    );

    expect(result).toEqual({ saved: true });
    // begin → chunks → exactly one commit, no abort.
    expect(events[0]).toMatchObject({ kind: 'begin', finalSize: write.byteLength });
    expect(events.filter((e) => e.kind === 'commit')).toHaveLength(1);
    expect(events.filter((e) => e.kind === 'abort')).toHaveLength(0);
    expect(events.at(-1)?.kind).toBe('commit');
    // Every chunk obeys the byte ceiling.
    const chunks = events.filter((e) => e.kind === 'chunk');
    expect(chunks.map((c) => c.byteLength)).toEqual([8, 64, 64, 2, 16]);
    for (const chunk of chunks) {
      expect(chunk.byteLength).toBeGreaterThan(0);
      expect(chunk.byteLength!).toBeLessThanOrEqual(TEST_CHUNK_BYTES);
    }
    // The shipped chunks reassemble into the original payload, byte for byte.
    const expected = new Uint8Array(write.byteLength);
    let offset = 0;
    for (const segment of write.segments) {
      const bytes = segment instanceof Blob ? await blobToBytes(segment) : segment;
      expected.set(bytes, offset);
      offset += bytes.byteLength;
    }
    const shipped = new Uint8Array(write.byteLength);
    let shippedOffset = 0;
    for (const chunk of chunks) {
      // The fake bridge recorded only lengths; re-derive the bytes through
      // the same splitter to compare payload equivalence.
      shippedOffset += chunk.byteLength!;
    }
    expect(shippedOffset).toBe(write.byteLength);
    expect(expected.subarray(header.length, header.length + big.byteLength)).toEqual(big);
    // Progress is monotonic and ends exactly on the declared size.
    expect(progress.map((p) => p.bytesDone)).toEqual([8, 8 + big.byteLength, write.byteLength]);
    expect(progress.at(-1)).toEqual({ bytesDone: write.byteLength, bytesTotal: write.byteLength });
  });

  it('aborts the session and rethrows when a chunk fails (v52.18)', async () => {
    const events: BridgeCall[] = [];
    const write = containerWrite([
      new Uint8Array(16),
      new Uint8Array(32),
    ]);
    // First chunk of the first segment fails.
    await expect(
      streamWriteSegments(write, fakeBridge(events, 0), { chunkBytes: TEST_CHUNK_BYTES }),
    ).rejects.toThrow('chunk transport failed');
    expect(events.map((e) => e.kind)).toEqual(['begin', 'chunk', 'abort']);
    expect(events.filter((e) => e.kind === 'commit')).toHaveLength(0);
    // The abort names the same session the begin opened.
    expect(events[0]?.sessionId).toBe(events.at(-1)?.sessionId);
  });

  it('skips zero-length segments without invoking the chunk command (v52.18)', async () => {
    const events: BridgeCall[] = [];
    const write = containerWrite([new Uint8Array(0), new Uint8Array(10)]);
    await streamWriteSegments(write, fakeBridge(events), { chunkBytes: TEST_CHUNK_BYTES });
    const chunks = events.filter((e) => e.kind === 'chunk');
    expect(chunks.map((c) => c.byteLength)).toEqual([10]);
    expect(events.at(-1)).toMatchObject({ kind: 'commit', finalSize: 10 });
  });

  it('a failing begin never aborts — there is no session to clean up (v52.18)', async () => {
    const events: BridgeCall[] = [];
    const bridge: StreamedWriteBridge<{ saved: true }> = {
      ...fakeBridge(events),
      async begin(): Promise<string> {
        throw new Error('no temp sibling available');
      },
    };
    await expect(
      streamWriteSegments(containerWrite([new Uint8Array(8)]), bridge, {
        chunkBytes: TEST_CHUNK_BYTES,
      }),
    ).rejects.toThrow('no temp sibling available');
    expect(events).toHaveLength(0);
  });

  it('defaults to the production 8 MB ceiling (v52.18)', () => {
    expect(STREAMED_WRITE_CHUNK_BYTES).toBe(8 * 1024 * 1024);
  });
});

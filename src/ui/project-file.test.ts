import { describe, expect, it } from 'vitest';
import {
  describeProjectFileAdapter,
  flattenTailRun,
  flattenWriteSegments,
  openProjectFile,
  saveProjectBlob,
  saveProjectWrite,
  type ProjectFileHandle,
  type ProjectWritableFile,
  type ProjectWritableOp,
} from './project-file';
import { blobToBytes } from './editor-session';
import {
  planIncrementalContainerWrite,
  type StudioContainerEntry,
  type StudioContainerLayout,
  type StudioContainerWrite,
} from '../engine';

function fakeHandle(name: string, events: string[], failOn: 'write' | 'close' | null = null): ProjectFileHandle {
  const writable: ProjectWritableFile = {
    async write(data) {
      const size =
        data instanceof Blob ? data.size : data instanceof Uint8Array ? data.byteLength : -1;
      events.push(`write:${size}`);
      if (failOn === 'write') throw new Error('write failed');
    },
    async close() {
      events.push('close');
      if (failOn === 'close') throw new Error('close failed');
    },
    async abort() {
      events.push('abort');
    },
  };
  return {
    kind: 'file',
    name,
    async createWritable() {
      events.push('createWritable');
      return writable;
    },
  };
}

describe('project save adapter', () => {
  it('describes picker capabilities without selecting a native adapter', () => {
    expect(
      describeProjectFileAdapter({
        picker: {
          showOpenFilePicker: async () => [],
          showSaveFilePicker: async () => fakeHandle('Picked.studio', []),
        },
      }),
    ).toEqual({ open: 'showOpenFilePicker', save: 'showSaveFilePicker' });
    expect(describeProjectFileAdapter({ picker: {} })).toEqual({
      open: 'hidden-input-fallback',
      save: 'download-fallback',
    });
  });

  it('writes through an existing file handle and preserves the chosen name', async () => {
    const events: string[] = [];
    const handle = fakeHandle('Brand.studio', events);
    const result = await saveProjectBlob(new Blob(['project']), 'Ignored', { handle });

    expect(result).toMatchObject({ fileName: 'Brand.studio', mode: 'file-system', handle });
    expect(events).toEqual(['createWritable', 'write:7', 'close']);
  });

  it('uses the picker with a normalized extension and commits after close', async () => {
    const events: string[] = [];
    const handle = fakeHandle('Canvas.studio', events);
    let pickerOptions: unknown;
    const result = await saveProjectBlob(new Blob(['zip']), 'Canvas', {
      picker: {
        async showSaveFilePicker(options) {
          pickerOptions = options;
          return handle;
        },
      },
    });

    expect(result.mode).toBe('file-system');
    expect((pickerOptions as { suggestedName: string }).suggestedName).toBe('Canvas.studio');
    expect(events).toEqual(['createWritable', 'write:3', 'close']);
  });

  it('aborts a failed write and does not hide the original error', async () => {
    const events: string[] = [];
    await expect(
      saveProjectBlob(new Blob(['zip']), 'Broken', {
        handle: fakeHandle('Broken.studio', events, 'close'),
      }),
    ).rejects.toThrow('close failed');
    expect(events).toEqual(['createWritable', 'write:3', 'close', 'abort']);
  });

  it('falls back to a download copy when the picker is unavailable', async () => {
    const downloaded: { blob: Blob; name: string }[] = [];
    const result = await saveProjectBlob(new Blob(['zip']), 'Fallback', {
      picker: {},
      download: (blob, name) => downloaded.push({ blob, name }),
    });

    expect(result).toMatchObject({ fileName: 'Fallback.studio', mode: 'download', handle: null });
    expect(downloaded).toHaveLength(1);
    expect(downloaded[0]?.name).toBe('Fallback.studio');
    expect(await downloaded[0]?.blob.text()).toBe('zip');
  });

  it('opens a project through the file picker and returns its handle', async () => {
    const handle = {
      ...fakeHandle('Opened.studio', []),
      getFile: async () => new Blob(['container bytes'], { type: 'application/zip' }),
    };
    const opened = await openProjectFile({
      picker: {
        async showOpenFilePicker() {
          return [handle];
        },
      },
    });

    expect(opened?.fileName).toBe('Opened.studio');
    expect(opened?.handle).toBe(handle);
    expect(await opened?.file.text()).toBe('container bytes');
  });

  it('falls back gracefully when showOpenFilePicker or showSaveFilePicker throws a cross-origin SecurityError', async () => {
    const crossOriginErr = new DOMException(
      "Failed to execute 'showOpenFilePicker' on 'Window': Cross origin sub frames aren't allowed to show a file picker.",
      'SecurityError',
    );
    const opened = await openProjectFile({
      picker: {
        async showOpenFilePicker() {
          throw crossOriginErr;
        },
      },
    });
    expect(opened).toBeNull();

    const downloaded: string[] = [];
    const saved = await saveProjectBlob(new Blob(['zip']), 'IframeSave', {
      picker: {
        async showSaveFilePicker() {
          throw crossOriginErr;
        },
      },
      download: (_blob, name) => downloaded.push(name),
    });
    expect(saved.mode).toBe('download');
    expect(downloaded).toEqual(['IframeSave.studio']);
  });
});

// ---------------------------------------------------------------------------
// v50 — incremental tail saves
// ---------------------------------------------------------------------------

/**
 * A faithful-enough FileSystemFileHandle: `createWritable` returns a stream
 * that honours `keepExistingData`, sequential writes, positional writes, and
 * truncation against a byte buffer that stands in for the file on disk.
 */
interface FakeDiskFile {
  readonly handle: ProjectFileHandle;
  bytes(): Uint8Array;
  size(): number;
}

function diskFile(name: string): FakeDiskFile {
  let bytes = new Uint8Array(0);
  const file = {
    get size(): number {
      return bytes.length;
    },
  };
  const handle: ProjectFileHandle = {
    kind: 'file',
    name,
    async createWritable(options?: { readonly keepExistingData?: boolean }) {
      // keepExistingData:false starts from scratch, exactly like the spec.
      let buffer = options?.keepExistingData === true ? bytes.slice() : new Uint8Array(0);
      let cursor = 0;
      let closed = false;
      const ensure = (length: number): Uint8Array => {
        if (buffer.length >= length) return buffer;
        const grown = new Uint8Array(length);
        grown.set(buffer);
        buffer = grown;
        return buffer;
      };
      const writable: ProjectWritableFile = {
        async write(data) {
          if (closed) throw new Error('stream is closed');
          if (typeof data === 'object' && !(data instanceof Blob) && !(data instanceof Uint8Array)) {
            const op = data as ProjectWritableOp;
            if (op.type === 'truncate') {
              buffer = buffer.slice(0, op.size);
              cursor = Math.min(cursor, op.size);
              return;
            }
            cursor = op.position;
            data = op.data;
          }
          const chunk =
            data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : (data as Uint8Array);
          ensure(cursor + chunk.byteLength);
          buffer.set(chunk, cursor);
          cursor += chunk.byteLength;
        },
        async close() {
          closed = true;
          bytes = buffer.slice();
        },
        async abort() {
          closed = true;
        },
      };
      return writable;
    },
    async getFile() {
      return new Blob([bytes]);
    },
  };
  return {
    handle,
    bytes: () => bytes,
    size: () => file.size,
  };
}

const encoder = new TextEncoder();

/** Minimal but self-consistent container write built from named chunks. */
function fakeContainerWrite(
  parts: readonly {
    readonly key: string;
    readonly assetId: string | null;
    readonly bytes: Uint8Array<ArrayBuffer>;
  }[],
): StudioContainerWrite {
  const entries: StudioContainerEntry[] = [];
  const segments: (Uint8Array<ArrayBuffer> | Blob)[] = [];
  const assets: { assetId: string; offset: number; byteLength: number }[] = [];
  let offset = 0;
  let tailOffset = 0;
  for (const part of parts) {
    const header = encoder.encode(`hdr:${part.key}`);
    if (part.assetId !== null) {
      assets.push({ assetId: part.assetId, offset, byteLength: part.bytes.byteLength });
    } else if (tailOffset === 0) {
      tailOffset = offset;
    }
    entries.push({
      assetId: part.assetId,
      name: encoder.encode(part.key),
      header,
      data: part.bytes,
      dataLength: part.bytes.byteLength,
      checksum: 4,
    });
    segments.push(header, part.bytes);
    offset += header.byteLength + part.bytes.byteLength;
  }
  const central = encoder.encode('central-directory');
  const end = encoder.encode('end-record');
  segments.push(central, end);
  const byteLength = offset + central.byteLength + end.byteLength;
  const layout: StudioContainerLayout = { assets, tailOffset, byteLength };
  return {
    segments,
    byteLength,
    entries,
    layout,
    toBlob: () => new Blob(segments, { type: 'application/zip' }),
  };
}

const payload = (text: string): Uint8Array<ArrayBuffer> => encoder.encode(text) as Uint8Array<ArrayBuffer>;

describe('v50 incremental container saves', () => {
  it('rewrites only the tail when the previous layout still matches', async () => {
    const first = fakeContainerWrite([
      { key: 'assets/a.bin', assetId: 'sha256:a', bytes: payload('A'.repeat(500)) },
      { key: 'document.json', assetId: null, bytes: payload('{"doc":1}') },
      { key: 'manifest.json', assetId: null, bytes: payload('{"manifest":1}') },
    ]);
    const disk = diskFile('Big.studio');

    const firstResult = await saveProjectWrite(first, 'Big', { handle: disk.handle });
    expect(firstResult.layout).toBe(first.layout);
    const firstBytes = disk.bytes().slice();

    // Second save: same assets, edited document — only the tail may move.
    // (The fake container's flat directory differs from the real planner's
    // central headers, so the expected size comes from the planner itself.)
    const second = fakeContainerWrite([
      { key: 'assets/a.bin', assetId: 'sha256:a', bytes: payload('A'.repeat(500)) },
      { key: 'document.json', assetId: null, bytes: payload('{"doc":2,"more":"data"}') },
      { key: 'manifest.json', assetId: null, bytes: payload('{"manifest":2}') },
    ]);
    const plannedTail = planIncrementalContainerWrite(second, first.layout);
    expect(plannedTail).not.toBeNull();
    const secondResult = await saveProjectWrite(second, 'Big', {
      handle: disk.handle,
      previousLayout: firstResult.layout,
    });
    expect(secondResult.mode).toBe('file-system');
    // v50: the result carries the tail's REALIZED layout (survivors keep
    // their on-disk offsets), not the full rewrite's plan.
    expect(secondResult.layout).toEqual(plannedTail!.layout);

    // The untouched asset region is byte-identical to the first save.
    const after = disk.bytes();
    expect(after.subarray(0, first.layout.tailOffset)).toEqual(
      firstBytes.subarray(0, first.layout.tailOffset),
    );
    expect(after.byteLength).toBe(plannedTail!.byteLength);
    // The tail really was rewritten: document.json's new bytes are on disk.
    expect(new TextDecoder().decode(after)).toContain('{"doc":2,"more":"data"}');
  });

  it('appends newly added assets after the previous tail', async () => {
    const first = fakeContainerWrite([
      { key: 'assets/a.bin', assetId: 'sha256:a', bytes: payload('A'.repeat(500)) },
      { key: 'document.json', assetId: null, bytes: payload('doc1') },
      { key: 'manifest.json', assetId: null, bytes: payload('man1') },
    ]);
    const disk = diskFile('Growth.studio');
    const firstResult = await saveProjectWrite(first, 'Growth', { handle: disk.handle });

    const second = fakeContainerWrite([
      { key: 'assets/a.bin', assetId: 'sha256:a', bytes: payload('A'.repeat(500)) },
      { key: 'assets/b.bin', assetId: 'sha256:b', bytes: payload('B'.repeat(50)) },
      { key: 'document.json', assetId: null, bytes: payload('doc2') },
      { key: 'manifest.json', assetId: null, bytes: payload('man2') },
    ]);
    const plannedTail = planIncrementalContainerWrite(second, firstResult.layout!);
    expect(plannedTail).not.toBeNull();
    await saveProjectWrite(second, 'Growth', {
      handle: disk.handle,
      previousLayout: firstResult.layout,
    });

    const text = new TextDecoder().decode(disk.bytes());
    expect(text).toContain('B'.repeat(50));
    expect(disk.size()).toBe(plannedTail!.byteLength);
    // The pre-existing asset region was left exactly where it was.
    expect(text.startsWith('hdr:assets/a.bin')).toBe(true);
    expect(text.indexOf('B'.repeat(50))).toBeGreaterThan(first.layout.tailOffset);
  });

  it('falls back to a full write when an asset was removed', async () => {
    const first = fakeContainerWrite([
      { key: 'assets/a.bin', assetId: 'sha256:a', bytes: payload('A'.repeat(100)) },
      { key: 'assets/b.bin', assetId: 'sha256:b', bytes: payload('B'.repeat(100)) },
      { key: 'document.json', assetId: null, bytes: payload('doc1') },
      { key: 'manifest.json', assetId: null, bytes: payload('man1') },
    ]);
    const disk = diskFile('Shrink.studio');
    const firstResult = await saveProjectWrite(first, 'Shrink', { handle: disk.handle });
    const fullSize = disk.size();

    // b is gone: no safe tail-only update exists.
    const second = fakeContainerWrite([
      { key: 'assets/a.bin', assetId: 'sha256:a', bytes: payload('A'.repeat(100)) },
      { key: 'document.json', assetId: null, bytes: payload('doc2') },
      { key: 'manifest.json', assetId: null, bytes: payload('man2') },
    ]);
    const result = await saveProjectWrite(second, 'Shrink', {
      handle: disk.handle,
      previousLayout: firstResult.layout,
    });
    expect(result.mode).toBe('file-system');
    expect(result.layout).toBe(second.layout);
    // The whole file was rebuilt, not tail-patched: the removed asset's bytes
    // are gone from disk.
    expect(new TextDecoder().decode(disk.bytes())).not.toContain('B'.repeat(100));
    expect(disk.size()).toBe(second.layout.byteLength);
    expect(disk.size()).toBeLessThan(fullSize);
  });

  it('falls back to a full write when the on-disk size no longer matches', async () => {
    const first = fakeContainerWrite([
      { key: 'assets/a.bin', assetId: 'sha256:a', bytes: payload('A'.repeat(100)) },
      { key: 'document.json', assetId: null, bytes: payload('doc1') },
      { key: 'manifest.json', assetId: null, bytes: payload('man1') },
    ]);
    const disk = diskFile('Touched.studio');
    const firstResult = await saveProjectWrite(first, 'Touched', { handle: disk.handle });

    const second = fakeContainerWrite([
      { key: 'assets/a.bin', assetId: 'sha256:a', bytes: payload('A'.repeat(100)) },
      { key: 'document.json', assetId: null, bytes: payload('doc2') },
      { key: 'manifest.json', assetId: null, bytes: payload('man2') },
    ]);
    // A stale layout claiming a different size than the disk file must be
    // rejected before any tail write happens — the file was touched outside
    // this flow (edited, replaced, or restored from a backup).
    const staleLayout: StudioContainerLayout = {
      ...firstResult.layout!,
      byteLength: firstResult.layout!.byteLength + 12345,
    };
    const result = await saveProjectWrite(second, 'Touched', {
      handle: disk.handle,
      previousLayout: staleLayout,
    });
    expect(result.mode).toBe('file-system');
    expect(disk.size()).toBe(second.layout.byteLength);
    expect(new TextDecoder().decode(disk.bytes())).toContain('doc2');
  });

  it('falls back to a full write when a tail write fails mid-stream', async () => {
    const asset = payload('A'.repeat(4000));
    const first = fakeContainerWrite([
      { key: 'assets/a.bin', assetId: 'sha256:a', bytes: asset },
      { key: 'document.json', assetId: null, bytes: payload('doc1') },
      { key: 'manifest.json', assetId: null, bytes: payload('man1') },
    ]);
    const disk = diskFile('Broken.studio');
    const firstResult = await saveProjectWrite(first, 'Broken', { handle: disk.handle });
    expect(firstResult.layout).not.toBeNull();

    const second = fakeContainerWrite([
      { key: 'assets/a.bin', assetId: 'sha256:a', bytes: asset },
      { key: 'document.json', assetId: null, bytes: payload('doc2') },
      { key: 'manifest.json', assetId: null, bytes: payload('man2') },
    ]);

    // First createWritable returns a stream whose writes always throw (the
    // incremental attempt); the second returns the healthy stream so the
    // fallback full write can succeed.
    let streams = 0;
    const failingHandle: ProjectFileHandle = {
      kind: 'file',
      name: 'Broken.studio',
      async createWritable(options) {
        streams += 1;
        if (streams === 1) {
          return {
            write: async () => {
              throw new Error('tail write exploded');
            },
            close: async () => {},
            abort: async () => {},
          };
        }
        return disk.handle.createWritable(options);
      },
      getFile: async () => disk.handle.getFile?.() ?? new Blob([]),
    };

    const result = await saveProjectWrite(second, 'Broken', {
      handle: failingHandle,
      previousLayout: firstResult.layout,
    });
    expect(result.mode).toBe('file-system');
    // The fallback rewrote the whole file through the healthy stream.
    expect(streams).toBe(2);
    expect(new TextDecoder().decode(disk.bytes())).toContain('doc2');
    expect(disk.size()).toBe(second.layout.byteLength);
  });

  it('returns no layout for download saves', async () => {
    const write = fakeContainerWrite([
      { key: 'document.json', assetId: null, bytes: payload('doc') },
      { key: 'manifest.json', assetId: null, bytes: payload('man') },
    ]);
    const downloaded: { blob: Blob; name: string }[] = [];
    const result = await saveProjectWrite(write, 'Down', {
      picker: {},
      download: (blob, name) => downloaded.push({ blob, name }),
    });
    expect(result.mode).toBe('download');
    expect(result.layout).toBeNull();
    expect(downloaded).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// v50.1 — save progress reporting + write-mode disclosure
// ---------------------------------------------------------------------------

describe('v50.1 save progress and write mode', () => {
  it('reports cumulative byte progress and writeMode "full" on a first save', async () => {
    const write = fakeContainerWrite([
      { key: 'assets/a.bin', assetId: 'sha256:a', bytes: payload('A'.repeat(500)) },
      { key: 'document.json', assetId: null, bytes: payload('doc1') },
      { key: 'manifest.json', assetId: null, bytes: payload('man1') },
    ]);
    const disk = diskFile('Progress.studio');
    const ticks: { bytesDone: number; bytesTotal: number }[] = [];

    const result = await saveProjectWrite(write, 'Progress', {
      handle: disk.handle,
      onProgress: (tick) => ticks.push(tick),
    });

    expect(result.writeMode).toBe('full');
    expect(ticks.length).toBeGreaterThan(0);
    // Every tick is monotonic and bounded by the plan's total byte length.
    for (let index = 0; index < ticks.length; index += 1) {
      expect(ticks[index]!.bytesTotal).toBe(write.byteLength);
      expect(ticks[index]!.bytesDone).toBeGreaterThan(index === 0 ? 0 : ticks[index - 1]!.bytesDone);
      expect(ticks[index]!.bytesDone).toBeLessThanOrEqual(write.byteLength);
    }
    // The final tick accounts for every byte the write streams.
    expect(ticks[ticks.length - 1]!.bytesDone).toBe(write.byteLength);
  });

  it('reports a tiny total on an incremental save and writeMode "tail"', async () => {
    const first = fakeContainerWrite([
      { key: 'assets/a.bin', assetId: 'sha256:a', bytes: payload('A'.repeat(2000)) },
      { key: 'document.json', assetId: null, bytes: payload('doc1') },
      { key: 'manifest.json', assetId: null, bytes: payload('man1') },
    ]);
    const disk = diskFile('TailProgress.studio');
    const firstResult = await saveProjectWrite(first, 'TailProgress', { handle: disk.handle });
    expect(firstResult.writeMode).toBe('full');

    const second = fakeContainerWrite([
      { key: 'assets/a.bin', assetId: 'sha256:a', bytes: payload('A'.repeat(2000)) },
      { key: 'document.json', assetId: null, bytes: payload('doc2 with a bit more data') },
      { key: 'manifest.json', assetId: null, bytes: payload('man2') },
    ]);
    const plannedTail = planIncrementalContainerWrite(second, firstResult.layout!);
    expect(plannedTail).not.toBeNull();
    const ticks: { bytesDone: number; bytesTotal: number }[] = [];
    const result = await saveProjectWrite(second, 'TailProgress', {
      handle: disk.handle,
      previousLayout: firstResult.layout,
      onProgress: (tick) => ticks.push(tick),
    });

    expect(result.writeMode).toBe('tail');
    expect(ticks.length).toBeGreaterThan(0);
    // bytesTotal is how many bytes the tail MOVES — a fraction of the file —
    // which is exactly the number the overlay's percentage should be against.
    const finalTick = ticks[ticks.length - 1]!;
    expect(finalTick.bytesTotal).toBeLessThan(second.byteLength / 2);
    expect(finalTick.bytesDone).toBe(finalTick.bytesTotal);
  });

  it('falls back with writeMode "full" when the tail write fails', async () => {
    const first = fakeContainerWrite([
      { key: 'assets/a.bin', assetId: 'sha256:a', bytes: payload('A'.repeat(400)) },
      { key: 'document.json', assetId: null, bytes: payload('doc1') },
      { key: 'manifest.json', assetId: null, bytes: payload('man1') },
    ]);
    const disk = diskFile('FallbackMode.studio');
    const firstResult = await saveProjectWrite(first, 'FallbackMode', { handle: disk.handle });

    let streams = 0;
    const failingHandle: ProjectFileHandle = {
      kind: 'file',
      name: 'FallbackMode.studio',
      async createWritable(options) {
        streams += 1;
        if (streams === 1) {
          return {
            write: async () => {
              throw new Error('tail write exploded');
            },
            close: async () => {},
            abort: async () => {},
          };
        }
        return disk.handle.createWritable(options);
      },
      getFile: async () => disk.handle.getFile?.() ?? new Blob([]),
    };

    const second = fakeContainerWrite([
      { key: 'assets/a.bin', assetId: 'sha256:a', bytes: payload('A'.repeat(400)) },
      { key: 'document.json', assetId: null, bytes: payload('doc2') },
      { key: 'manifest.json', assetId: null, bytes: payload('man2') },
    ]);
    const result = await saveProjectWrite(second, 'FallbackMode', {
      handle: failingHandle,
      previousLayout: firstResult.layout,
    });
    expect(streams).toBe(2);
    expect(result.writeMode).toBe('full');
  });

  it('reports writeMode null for download saves', async () => {
    const write = fakeContainerWrite([
      { key: 'document.json', assetId: null, bytes: payload('doc') },
      { key: 'manifest.json', assetId: null, bytes: payload('man') },
    ]);
    const result = await saveProjectWrite(write, 'DownMode', {
      picker: {},
      download: () => undefined,
    });
    expect(result.writeMode).toBeNull();
  });
});

describe('v51 native flatten helpers', () => {
  it('flattenTailRun joins the contiguous positional ops into one run', async () => {
    const write = fakeContainerWrite([
      { key: 'assets/sha256:a.bin', assetId: 'sha256:a', bytes: payload('A'.repeat(300)) },
      { key: 'document.json', assetId: null, bytes: payload('doc') },
      { key: 'manifest.json', assetId: null, bytes: payload('man') },
    ]);
    const tail = planIncrementalContainerWrite(write, write.layout);
    expect(tail).not.toBeNull();
    if (tail === null) throw new Error('tail plan missing');
    const run = await flattenTailRun(tail);
    expect(run).not.toBeNull();
    if (run === null) throw new Error('run missing');
    // The run covers the mutable tail region: from the first op's position
    // (the old tail offset) to the final file size.
    const tailStart = tail.writes[0]?.position ?? 0;
    expect(tailStart).toBe(write.layout.tailOffset);
    expect(run.byteLength).toBe(tail.byteLength - tailStart);
    // The run's head is the first non-asset entry's local header.
    expect(new TextDecoder().decode(run.subarray(0, 4))).toBe('hdr:');
  });

  it('flattenTailRun rejects non-contiguous op sequences', async () => {
    const gap = {
      writes: [
        { position: 10, data: payload('ab') },
        { position: 14, data: payload('cd') }, // two-byte hole — must refuse
      ],
      byteLength: 16,
      layout: { assets: [], tailOffset: 10, byteLength: 16 },
    } as const;
    expect(await flattenTailRun(gap)).toBeNull();
  });

  it('flattenWriteSegments reassembles the exact container bytes in one buffer', async () => {
    const parts = [
      { key: 'assets/sha256:a.bin', assetId: 'sha256:a', bytes: payload('A'.repeat(64)) },
      { key: 'document.json', assetId: null, bytes: payload('doc') },
      { key: 'manifest.json', assetId: null, bytes: payload('man') },
    ];
    const write = fakeContainerWrite(parts);
    const flat = await flattenWriteSegments(write);
    expect(flat.byteLength).toBe(write.byteLength);
    const fromSegments = new Uint8Array(write.byteLength);
    let offset = 0;
    for (const segment of write.segments) {
      const bytes = segment instanceof Blob ? new Uint8Array(await blobToBytes(segment)) : segment;
      fromSegments.set(bytes, offset);
      offset += bytes.byteLength;
    }
    expect([...flat]).toEqual([...fromSegments]);
  });
});

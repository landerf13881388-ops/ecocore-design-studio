import {
  PROJECT_FILE_DESCRIPTION,
  PROJECT_FILE_MIME,
  PROJECT_FILE_SUFFIX,
  ensureFileName,
  ensureProjectFileName,
} from '../app/product';
import {
  planIncrementalContainerWrite,
  type StudioContainerLayout,
  type StudioContainerTailOp,
  type StudioContainerTailWrite,
  type StudioContainerWrite,
} from '../engine';
import { blobToBytes } from './editor-session';

/**
 * v50: the write operations `FileSystemWritableFileStream.write` accepts.
 * Positional writes and truncation are what let a save rewrite only the
 * container's mutable tail instead of streaming every asset byte again.
 */
export type ProjectWritableOp =
  | { readonly type: 'write'; readonly position: number; readonly data: Blob | Uint8Array }
  | { readonly type: 'truncate'; readonly size: number };

export interface ProjectWritableFile {
  write(data: Blob | Uint8Array | ProjectWritableOp): Promise<void>;
  close(): Promise<void>;
  abort?: () => Promise<void>;
}

export interface ProjectFileHandle {
  readonly kind: 'file';
  readonly name: string;
  createWritable(options?: { readonly keepExistingData?: boolean }): Promise<ProjectWritableFile>;
  getFile?: () => Promise<Blob>;
}

export interface ProjectFileType {
  readonly description: string;
  readonly mime: string;
  readonly suffix: string;
}

export interface ProjectFilePicker {
  showSaveFilePicker?: (options: {
    readonly suggestedName: string;
    readonly types: readonly {
      readonly description: string;
      readonly accept: Readonly<Record<string, readonly string[]>>;
    }[];
  }) => Promise<ProjectFileHandle>;
  showOpenFilePicker?: (options: {
    readonly multiple?: boolean;
    readonly types: readonly {
      readonly description: string;
      readonly accept: Readonly<Record<string, readonly string[]>>;
    }[];
  }) => Promise<readonly ProjectFileHandle[]>;
}

export interface ProjectSaveOptions {
  readonly handle?: ProjectFileHandle | null;
  readonly picker?: ProjectFilePicker;
  /** Test/native adapters can observe a browser download without touching DOM. */
  readonly download?: (blob: Blob, fileName: string) => void;
  /**
   * v50: the on-disk layout left by the previous successful save THROUGH THE
   * SAME handle. When present and still compatible, the save rewrites only the
   * container's mutable tail (new assets + document + manifest + directory)
   * instead of streaming every asset byte to disk again.
   */
  readonly previousLayout?: StudioContainerLayout | null;
  /**
   * v50.1: streaming progress for the save overlay. Emitted as bytes move to
   * disk — `bytesTotal` is how many bytes THIS save plans to move (the full
   * container on a full write, just the tail ops on an incremental one), not
   * the final file size. A first save of a large project is a full write and
   * legitimately takes a while; visible percentage is what turns a "stuck"
   * save into a predictable one.
   */
  readonly onProgress?: (progress: ProjectSaveProgress) => void;
}

export interface ProjectSaveProgress {
  readonly bytesDone: number;
  readonly bytesTotal: number;
}

export interface ProjectSaveResult {
  readonly fileName: string;
  readonly mode: 'file-system' | 'download';
  readonly handle: ProjectFileHandle | null;
  /**
   * v50: the layout of the file now on disk (file-system saves only). Feed it
   * back through `previousLayout` on the next save to the same handle.
   */
  readonly layout: StudioContainerLayout | null;
  /**
   * v50.1: how the bytes reached disk — 'tail' rewrites only the container's
   * mutable tail (the fast path), 'full' streams the whole container, null
   * for download fallbacks and legacy JSON saves. Surfaced so the shell can
   * tell a "first full write" from an incremental one in its save notice.
   */
  readonly writeMode: 'tail' | 'full' | null;
}

export interface ProjectOpenResult {
  readonly file: Blob;
  readonly fileName: string;
  readonly handle: ProjectFileHandle;
}

export const PROJECT_CONTAINER_FILE_TYPE: ProjectFileType = {
  description: PROJECT_FILE_DESCRIPTION,
  mime: PROJECT_FILE_MIME,
  suffix: PROJECT_FILE_SUFFIX,
};

export const PROJECT_JSON_FILE_TYPE: ProjectFileType = {
  description: 'Studio JSON project',
  mime: 'application/json',
  suffix: '.json',
};

function defaultPicker(): ProjectFilePicker {
  return globalThis as unknown as ProjectFilePicker;
}

export interface ProjectFileAdapterDiagnostics {
  readonly open: 'showOpenFilePicker' | 'hidden-input-fallback';
  readonly save: 'showSaveFilePicker' | 'download-fallback';
}

/**
 * Reports the default browser-facing file path without selecting a native
 * adapter. This is intentionally capability-based because the same React UI
 * runs in a browser and inside the Tauri WebView.
 */
export function describeProjectFileAdapter(
  options: { readonly picker?: ProjectFilePicker } = {},
): ProjectFileAdapterDiagnostics {
  const picker = options.picker ?? defaultPicker();
  return {
    open:
      typeof picker.showOpenFilePicker === 'function'
        ? 'showOpenFilePicker'
        : 'hidden-input-fallback',
    save:
      typeof picker.showSaveFilePicker === 'function' ? 'showSaveFilePicker' : 'download-fallback',
  };
}

function pickerTypes(fileType: ProjectFileType) {
  return [
    {
      description: fileType.description,
      accept: { [fileType.mime]: [fileType.suffix] },
    },
  ] as const;
}

function downloadBlob(blob: Blob, fileName: string): void {
  if (typeof document === 'undefined') {
    throw new Error('Project download is unavailable outside a browser');
  }
  if (typeof URL.createObjectURL !== 'function') {
    throw new Error('Project download is unavailable in this browser');
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  anchor.click();
  globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function writeToHandle(handle: ProjectFileHandle, blob: Blob): Promise<void> {
  const writable = await handle.createWritable();
  try {
    await writable.write(blob);
    await writable.close();
  } catch (error) {
    try {
      await writable.abort?.();
    } catch {
      // Preserve the original write/close error; abort is best effort.
    }
    throw error;
  }
}

/** Bytes a single write op moves — Blob payloads report their size, bytes their length. */
function segmentBytes(segment: Blob | Uint8Array): number {
  return segment instanceof Blob ? segment.size : segment.byteLength;
}

/**
 * v49: streams the container's ZIP segments through the writable in file
 * order. The archive is never assembled in the JS heap — each asset Blob
 * goes to the file stream as-is, which removes a full-payload copy and keeps
 * the Save's memory peak at roughly one payload instead of three.
 *
 * v50.1: emits streaming progress after each segment (each asset is two
 * segments, so a 160-image save reports ~320 steps — honest, per-asset
 * granularity with no timers).
 */
async function writeToHandleSegments(
  handle: ProjectFileHandle,
  write: StudioContainerWrite,
  onProgress?: (progress: ProjectSaveProgress) => void,
): Promise<void> {
  const writable = await handle.createWritable();
  try {
    let bytesDone = 0;
    for (const segment of write.segments) {
      await writable.write(segment);
      bytesDone += segmentBytes(segment);
      onProgress?.({ bytesDone, bytesTotal: write.byteLength });
    }
    await writable.close();
  } catch (error) {
    try {
      await writable.abort?.();
    } catch {
      // Preserve the original write/close error; abort is best effort.
    }
    throw error;
  }
}

/** Generic file writer used by both container conversion and legacy JSON Save. */
export async function saveFileBlob(
  blob: Blob,
  suggestedName: string,
  fileType: ProjectFileType,
  options: ProjectSaveOptions = {},
): Promise<ProjectSaveResult> {
  const fileName = ensureFileName(suggestedName, fileType.suffix);
  if (options.handle !== undefined && options.handle !== null) {
    await writeToHandle(options.handle, blob);
    return { fileName: options.handle.name, mode: 'file-system', handle: options.handle, layout: null, writeMode: null };
  }

  const picker = options.picker ?? defaultPicker();
  if (typeof picker.showSaveFilePicker === 'function') {
    try {
      const handle = await picker.showSaveFilePicker({
        suggestedName: fileName,
        types: pickerTypes(fileType),
      });
      await writeToHandle(handle, blob);
      return { fileName: handle.name, mode: 'file-system', handle, layout: null, writeMode: null };
    } catch (err) {
      if (!isCrossOriginPickerBlocked(err)) throw err;
    }
  }

  (options.download ?? downloadBlob)(blob, fileName);
  return { fileName, mode: 'download', handle: null, layout: null, writeMode: null };
}

/** Writes a container project, always using the current `.studio` format. */
export function saveProjectBlob(
  blob: Blob,
  suggestedName: string,
  options: ProjectSaveOptions = {},
): Promise<ProjectSaveResult> {
  return saveFileBlob(blob, ensureProjectFileName(suggestedName), PROJECT_CONTAINER_FILE_TYPE, options);
}

/**
 * v50: rewrites only the container's mutable tail through a
 * keep-existing-data writable. Old asset bytes already on disk are left where
 * the previous layout recorded them; the positional writes append new assets,
 * a fresh document.json + manifest.json, the central directory, and the end
 * record, and the final truncate clips leftovers. Any failure aborts the
 * writable (the stream's swap semantics leave the previous file untouched)
 * and the caller falls back to a full rewrite.
 */
async function writeToHandleTail(
  handle: ProjectFileHandle,
  ops: readonly StudioContainerTailOp[],
  byteLength: number,
  bytesTotal: number,
  onProgress?: (progress: ProjectSaveProgress) => void,
): Promise<void> {
  const writable = await handle.createWritable({ keepExistingData: true });
  try {
    let bytesDone = 0;
    for (const op of ops) {
      await writable.write({ type: 'write', position: op.position, data: op.data });
      bytesDone += segmentBytes(op.data);
      onProgress?.({ bytesDone, bytesTotal });
    }
    await writable.write({ type: 'truncate', size: byteLength });
    await writable.close();
  } catch (error) {
    try {
      await writable.abort?.();
    } catch {
      // Preserve the original write/close error; abort is best effort.
    }
    throw error;
  }
}

/**
 * v50: a cheap post-write guard — the file on disk must now be exactly as
 * long as the layout claims. A mismatch means the incremental update did not
 * land where expected, so the caller rewrites the file in full.
 */
async function handleSizeMatches(
  handle: ProjectFileHandle,
  expectedBytes: number,
): Promise<boolean> {
  if (typeof handle.getFile !== 'function') return true;
  try {
    return (await handle.getFile()).size === expectedBytes;
  } catch {
    return false;
  }
}

/** Bytes a tail write actually moves, vs. a full rewrite's byteLength. */
export function tailWriteBytes(tail: {
  readonly writes: readonly StudioContainerTailOp[];
}): number {
  let bytes = 0;
  for (const op of tail.writes) {
    bytes += segmentBytes(op.data);
  }
  return bytes;
}

/**
 * v51: the native (Tauri) tail write ships ONE contiguous byte run through
 * the raw IPC body — the Rust side copies the file's untouched prefix and
 * appends this run. `planIncrementalContainerWrite` emits positional ops that
 * are contiguous by construction (every asset byte precedes the mutable
 * tail, new entries append from the old tail offset onward); this helper
 * verifies that invariant instead of trusting it, and returns `null` when it
 * does not hold so the caller falls back to a full write.
 */
export async function flattenTailRun(
  tail: StudioContainerTailWrite,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const ops = tail.writes;
  if (ops.length === 0) return null;
  let position = ops[0]!.position;
  const parts: (Uint8Array | Blob)[] = [];
  let hasBlobParts = false;
  let total = 0;
  for (const op of ops) {
    if (op.position !== position) return null;
    parts.push(op.data);
    if (op.data instanceof Blob) hasBlobParts = true;
    else total += op.data.byteLength;
    position += segmentBytes(op.data);
  }
  if (position !== tail.byteLength) return null;
  // The common tail (document + manifest + directory only) is pure typed
  // arrays — a direct concatenation avoids the Blob round trip entirely.
  if (!hasBlobParts) {
    const out = new Uint8Array(total) as Uint8Array<ArrayBuffer>;
    let offset = 0;
    for (const part of parts) {
      if (part instanceof Blob) continue;
      out.set(part, offset);
      offset += part.byteLength;
    }
    return out;
  }
  return new Uint8Array(await blobToBytes(new Blob(parts as BlobPart[]))) as Uint8Array<ArrayBuffer>;
}

/**
 * v51: assembles a full container write into ONE buffer for the native raw
 * IPC body. The previous Save-As/full-write path did `toBlob()` followed by
 * `arrayBuffer()` — two complete copies of a multi-hundred-MB archive (one
 * into blob storage, one back into the JS heap). Segments here are written
 * straight into their final positions: asset Blobs decode off the main
 * thread and each transient buffer is only ever one payload, never the
 * archive.
 */
export async function flattenWriteSegments(
  write: StudioContainerWrite,
): Promise<Uint8Array<ArrayBuffer>> {
  const out = new Uint8Array(write.byteLength) as Uint8Array<ArrayBuffer>;
  let position = 0;
  for (const segment of write.segments) {
    if (segment instanceof Blob) {
      // blobToBytes (not raw arrayBuffer): runtimes without Blob.arrayBuffer
      // (jsdom) fall back to FileReader, mirroring every other blob read.
      out.set(await blobToBytes(segment), position);
    } else {
      out.set(segment, position);
    }
    position += segment instanceof Blob ? segment.size : segment.byteLength;
  }
  if (position !== write.byteLength) {
    throw new Error('Container segments do not add up to the planned byte length');
  }
  return out;
}

/**
 * v50: container Save from the segment payload. With a file handle (or the
 * File System Access picker) the ZIP segments stream straight to disk; the
 * download fallback assembles them once inside the Blob constructor.
 *
 * When `previousLayout` describes the file the handle already holds and the
 * asset set has not shrunk, the save writes ONLY the tail (new assets +
 * document + manifest + directory) — on a 300 MB project that is kilobytes
 * of I/O instead of a full rewrite. Anything incompatible (removed assets,
 * first save, layout mismatch, write error) falls back to the full stream.
 */
export async function saveProjectWrite(
  write: StudioContainerWrite,
  suggestedName: string,
  options: ProjectSaveOptions = {},
): Promise<ProjectSaveResult> {
  const fileName = ensureProjectFileName(suggestedName);
  const { onProgress } = options;
  if (options.handle !== undefined && options.handle !== null) {
    const previous = options.previousLayout ?? null;
    if (
      previous !== null &&
      // The file must still be exactly the size the previous save left it;
      // anything else means it was touched outside this flow.
      (await handleSizeMatches(options.handle, previous.byteLength))
    ) {
      const tail = planIncrementalContainerWrite(write, previous);
      // Only take the tail path when it actually moves fewer bytes than a
      // full rewrite (the tail's final size alone can equal the full size —
      // e.g. an unchanged asset set — while writing a fraction of it).
      const tailBytes = tail === null ? Number.POSITIVE_INFINITY : tailWriteBytes(tail);
      if (
        tail !== null &&
        tailBytes < write.byteLength &&
        (await tryIncrementalSave(options.handle, tail, tailBytes, onProgress))
      ) {
        return {
          fileName: options.handle.name,
          mode: 'file-system',
          handle: options.handle,
          // The tail's REALIZED layout (survivors keep their on-disk offsets,
          // removals leave dead bytes) — not the full rewrite's layout.
          layout: tail.layout,
          writeMode: 'tail',
        };
      }
    }
    await writeToHandleSegments(options.handle, write, onProgress);
    return {
      fileName: options.handle.name,
      mode: 'file-system',
      handle: options.handle,
      layout: write.layout,
      writeMode: 'full',
    };
  }

  const picker = options.picker ?? defaultPicker();
  if (typeof picker.showSaveFilePicker === 'function') {
    try {
      const handle = await picker.showSaveFilePicker({
        suggestedName: fileName,
        types: pickerTypes(PROJECT_CONTAINER_FILE_TYPE),
      });
      await writeToHandleSegments(handle, write, onProgress);
      return { fileName: handle.name, mode: 'file-system', handle, layout: write.layout, writeMode: 'full' };
    } catch (err) {
      if (!isCrossOriginPickerBlocked(err)) throw err;
    }
  }

  (options.download ?? downloadBlob)(write.toBlob(), fileName);
  return { fileName, mode: 'download', handle: null, layout: null, writeMode: null };
}

/** Runs the tail write + size verification; false = caller must fully rewrite. */
async function tryIncrementalSave(
  handle: ProjectFileHandle,
  tail: { readonly writes: readonly StudioContainerTailOp[]; readonly byteLength: number },
  bytesTotal: number,
  onProgress?: (progress: ProjectSaveProgress) => void,
): Promise<boolean> {
  try {
    await writeToHandleTail(handle, tail.writes, tail.byteLength, bytesTotal, onProgress);
  } catch {
    return false;
  }
  return handleSizeMatches(handle, tail.byteLength);
}

function isCrossOriginPickerBlocked(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const name = 'name' in err ? String((err as { name?: unknown }).name) : '';
  const message = 'message' in err ? String((err as { message?: unknown }).message) : '';
  return (
    name === 'SecurityError' ||
    /cross[- ]origin/i.test(message) ||
    /sub frames? aren'?t allowed/i.test(message)
  );
}

/**
 * Opens a project through the browser's file picker when available. The hidden
 * input fallback lives in App because it needs to be triggered by a button.
 */
export async function openProjectFile(
  options: { readonly picker?: ProjectFilePicker } = {},
): Promise<ProjectOpenResult | null> {
  const picker = options.picker ?? defaultPicker();
  if (typeof picker.showOpenFilePicker !== 'function') return null;
  let handles: readonly ProjectFileHandle[];
  try {
    handles = await picker.showOpenFilePicker({
      multiple: false,
      types: [
        {
          description: 'Studio project',
          accept: {
            [PROJECT_FILE_MIME]: [PROJECT_FILE_SUFFIX],
            'application/json': ['.json'],
          },
        },
      ],
    });
  } catch (err) {
    if (isCrossOriginPickerBlocked(err)) return null;
    throw err;
  }
  const handle = handles[0];
  if (handle === undefined || typeof handle.getFile !== 'function') {
    throw new Error('The selected project file could not be read');
  }
  return { file: await handle.getFile(), fileName: handle.name, handle };
}

import { invoke } from '@tauri-apps/api/core';
import type { StudioContainerWrite } from '../engine';
import { streamWriteSegments } from '../ui/streamed-write';

export interface NativeProjectFileRef {
  readonly token: string;
  readonly fileName: string;
}

export interface NativeOpenProjectResult {
  readonly file: NativeProjectFileRef;
  readonly bytes: Uint8Array;
}

export interface NativeSavedProjectResult {
  readonly file: NativeProjectFileRef;
  readonly fileName: string;
  readonly nativeWriteMs?: number;
}

/**
 * v51: parameters of a tail-only container update. The Rust side copies the
 * file's untouched prefix (start_position bytes), appends the shipped tail
 * run, and atomically replaces the target. `expectedSourceSize` guards
 * against the file having changed on disk since the layout was recorded.
 */
export interface NativeTailWritePlan {
  readonly startPosition: number;
  readonly finalSize: number;
  readonly expectedSourceSize: number;
}

export type NativeRecentProjectState = 'available' | 'missing';
export type NativeRecentProjectEvent = 'opened' | 'saved';

export interface NativeRecentProject {
  readonly recordId: string;
  readonly displayName: string;
  readonly fileName: string;
  readonly lastOpenedAt: number;
  readonly lastSavedAt: number | null;
  readonly state: NativeRecentProjectState;
}

export interface NativeProjectFileBridge {
  /** Consumes a `.studio`/`.json` project file passed via OS launch arguments. */
  takeLaunchProject(): Promise<NativeProjectFileRef | null>;
  /**
   * v51: the Open dialog + path registration only — no bytes read. Split
   * from `openProject` so the shell can hold the loading overlay across the
   * (potentially multi-hundred-MB) read instead of only the parse.
   */
  beginOpenProject(): Promise<NativeProjectFileRef | null>;
  /** Reads the project bytes for an already-registered native file reference. */
  readProject(file: NativeProjectFileRef, traceId?: string): Promise<Uint8Array>;
  /** v51.6: byte length of a registered project file — the ranged open's first call. */
  projectFileSize(file: NativeProjectFileRef): Promise<number>;
  /**
   * v51.6: one bounded byte range of a registered project file, shipped
   * through the raw binary IPC body. The ranged container open reads the
   * directory + JSON entries through this instead of pulling the whole
   * multi-hundred-MB archive over the WebView bridge.
   *
   * v51.8: `expectedCrc` — the hydration pump's checksum hint. When given,
   * the Rust side verifies the range's CRC32 inside its blocking read task
   * and rejects the invoke on a mismatch, keeping the verification (and the
   * bytes it guards) off the JS main thread entirely.
   */
  readProjectRange(
    file: NativeProjectFileRef,
    offset: number,
    length: number,
    traceId?: string,
    expectedCrc?: number,
  ): Promise<Uint8Array>;
  openProject(): Promise<NativeOpenProjectResult | null>;
  /**
   * v52.18: streamed (chunked) Save As — the dialog resolves first, then the
   * container ships in bounded chunks (never one giant IPC body). `null` =
   * the user cancelled the dialog. See `saveProjectStreamed`.
   */
  saveProjectAsStreamed(
    suggestedName: string,
    write: StudioContainerWrite,
    options?: NativeStreamedSaveOptions,
  ): Promise<NativeSavedProjectResult | null>;
  /**
   * v52.18: streamed (chunked) Save into the already-registered file — the
   * full-rewrite counterpart of `saveProjectTail`. The payload never exists
   * as one buffer: segments decode one at a time and every IPC body is at
   * most STREAMED_WRITE_CHUNK_BYTES.
   */
  saveProjectStreamed(
    file: NativeProjectFileRef,
    write: StudioContainerWrite,
    options?: NativeStreamedSaveOptions,
  ): Promise<NativeSavedProjectResult>;
  /** v52.18 primitives: opens a streamed write session (headers carry the
   * file token, write mode, and declared final size); resolves with the
   * session id the chunk/commit/abort commands share. */
  beginStreamedWrite(
    file: NativeProjectFileRef,
    plan: { writeMode: 'create' | 'existing'; finalSize: number; traceId?: string | undefined },
  ): Promise<string>;
  /** v52.18 primitive: ships one bounded chunk as the raw invoke body. */
  writeStreamedChunk(sessionId: string, bytes: Uint8Array): Promise<void>;
  /** v52.18 primitive: verifies the byte count and lands the atomic replace. */
  commitStreamedWrite(sessionId: string, finalSize: number): Promise<NativeSavedProjectResult>;
  /** v52.18 primitive: discards a broken stream's session and temp file. */
  abortStreamedWrite(sessionId: string): Promise<void>;
  saveProjectAs(
    suggestedName: string,
    bytes: Uint8Array,
    traceId?: string,
  ): Promise<NativeSavedProjectResult | null>;
  saveProject(
    file: NativeProjectFileRef,
    bytes: Uint8Array,
    traceId?: string,
  ): Promise<NativeSavedProjectResult>;
  /**
   * v51: atomic tail-only container update (see `NativeTailWritePlan`).
   * Errors (file gone, size mismatch, bad plan) reject — the caller falls
   * back to a full `saveProject` write.
   */
  saveProjectTail(
    file: NativeProjectFileRef,
    tail: NativeTailWritePlan,
    bytes: Uint8Array,
    traceId?: string,
  ): Promise<NativeSavedProjectResult>;
  listRecentProjects(): Promise<NativeRecentProject[]>;
  recordRecentProject(
    file: NativeProjectFileRef,
    displayName: string,
    event: NativeRecentProjectEvent,
  ): Promise<NativeRecentProject[]>;
  /** Recent open split in two: registration first, bytes under the overlay. */
  beginOpenRecentProject(recordId: string): Promise<NativeProjectFileRef>;
  openRecentProject(recordId: string): Promise<NativeOpenProjectResult>;
  forgetRecentProject(recordId: string): Promise<NativeRecentProject[]>;
  /** Renames the project file on disk and its Recent entry. */
  renameRecentProject(recordId: string, newName: string): Promise<NativeRecentProject[]>;
  /** v51.5: echoes one trace line into the launcher terminal (fire-and-forget). */
  echoLine(line: string): void;
  /** Opens a folder picker, moves the file; `null` = the picker was cancelled. */
  moveRecentProject(recordId: string): Promise<NativeRecentProject[] | null>;
  /** Recycles the project file (Windows Recycle Bin) and forgets the entry. */
  deleteRecentProject(recordId: string): Promise<NativeRecentProject[]>;
}

interface NativeInvokeFileRef {
  readonly token: string;
  readonly fileName: string;
}

interface NativeInvokeSavedProjectResult {
  readonly file: NativeInvokeFileRef;
  readonly fileName: string;
  readonly nativeWriteMs?: number;
}

interface NativeInvokeStreamedBegin {
  readonly sessionId: string;
}

interface NativeInvokeRecentProject {
  readonly recordId: string;
  readonly displayName: string;
  readonly fileName: string;
  readonly lastOpenedAt: number;
  readonly lastSavedAt: number | null;
  readonly state: NativeRecentProjectState;
}

/**
 * v52.18: options shared by the streamed native saves. `onProgress` receives
 * the same byte progress the browser save path reports, so the saving overlay
 * shows "47% — 334 MB / 710 MB" on native saves too instead of a bare
 * spinner that looks hung for a gigabyte-sized write.
 */
export interface NativeStreamedSaveOptions {
  readonly traceId?: string;
  readonly onProgress?: (progress: { bytesDone: number; bytesTotal: number }) => void;
}

interface TauriRuntimeGlobals {
  readonly __TAURI_INTERNALS__?: {
    readonly invoke?: unknown;
  };
}

const WRITE_MODE_CREATE = 'create' as const;
const WRITE_MODE_EXISTING = 'existing' as const;

const FRAME_TEXT_ENCODER = new TextEncoder();

/**
 * Packs JSON metadata and raw bytes into a single standalone binary IPC body:
 * `[u32_le metaLen][utf8 JSON meta][raw payload bytes]`.
 *
 * Avoids all custom `x-studio-*` HTTP headers on Windows WebView2's IPC origin
 * boundary (`http://tauri.localhost` -> `http://ipc.localhost`).
 */
export function encodeFramedPayload(meta: Readonly<Record<string, unknown>>, bytes: Uint8Array): Uint8Array {
  const metaBytes = FRAME_TEXT_ENCODER.encode(JSON.stringify(meta));
  const frame = new Uint8Array(4 + metaBytes.byteLength + bytes.byteLength);
  new DataView(frame.buffer).setUint32(0, metaBytes.byteLength, true);
  frame.set(metaBytes, 4);
  frame.set(bytes, 4 + metaBytes.byteLength);
  return frame;
}

/** Extracts a readable message from Error instances and Tauri Rust string rejections. */
export function formatInvokeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message.trim().length > 0 ? error.message : error.name;
  }
  if (typeof error === 'string') {
    return error.trim().length > 0 ? error : 'Unknown error';
  }
  return String(error);
}

function wrapNativeStageError(stage: string, error: unknown): Error {
  return new Error(`[${stage}] ${formatInvokeError(error)}`);
}

/** Capability check only; importing this module does not select a native path. */
export function isTauriRuntime(): boolean {
  const globals = globalThis as unknown as TauriRuntimeGlobals;
  return typeof globals.__TAURI_INTERNALS__?.invoke === 'function';
}

function toFileRef(file: NativeInvokeFileRef): NativeProjectFileRef {
  return { token: file.token, fileName: file.fileName };
}

function toRecentProject(project: NativeInvokeRecentProject): NativeRecentProject {
  return {
    recordId: project.recordId,
    displayName: project.displayName,
    fileName: project.fileName,
    lastOpenedAt: project.lastOpenedAt,
    lastSavedAt: project.lastSavedAt,
    state: project.state,
  };
}

function toRecentProjects(projects: readonly NativeInvokeRecentProject[]): NativeRecentProject[] {
  return projects.map(toRecentProject);
}

/**
 * Reads the project bytes for an already-registered native file reference.
 * The Rust command returns `tauri::ipc::Response`, so the invoke promise
 * resolves directly with an `ArrayBuffer` — no per-byte JSON round trip.
 * v51.5: an optional trace id makes the Rust side print its own disk-read
 * timing line, splitting the JS read stage into disk vs IPC transfer.
 */
async function readProjectBytes(file: NativeInvokeFileRef, traceId?: string): Promise<Uint8Array> {
  const buffer = await invoke<ArrayBuffer>(
    'native_read_project',
    traceId === undefined ? { file } : { file, traceId },
  );
  return new Uint8Array(buffer);
}

/**
 * v51.6: one bounded byte range of a registered project file. Same raw
 * binary response body as `readProjectBytes`; the range is clamped to the
 * file length on the Rust side, so past-EOF reads resolve empty instead of
 * rejecting. v51.8: `expectedCrc` makes the Rust task verify the range's
 * CRC32 before the body ships — a mismatch rejects the invoke.
 */
async function readProjectRangeBytes(
  file: NativeInvokeFileRef,
  offset: number,
  length: number,
  traceId?: string,
  expectedCrc?: number,
): Promise<Uint8Array> {
  const args: Record<string, unknown> = { file, offset, length };
  if (traceId !== undefined) args.traceId = traceId;
  if (expectedCrc !== undefined) args.expectedCrc = expectedCrc;
  const buffer = await invoke<ArrayBuffer>('native_read_project_range', args);
  return new Uint8Array(buffer);
}

/**
 * Writes raw project bytes through a framed binary IPC body (no custom headers).
 */
async function writeProjectBytes(
  file: NativeInvokeFileRef,
  bytes: Uint8Array,
  writeMode: typeof WRITE_MODE_CREATE | typeof WRITE_MODE_EXISTING,
  traceId?: string,
): Promise<NativeSavedProjectResult> {
  const meta: Record<string, unknown> = {
    token: file.token,
    writeMode,
  };
  if (traceId !== undefined) meta.traceId = traceId;
  try {
    const result = await invoke<NativeInvokeSavedProjectResult>(
      'native_write_project',
      encodeFramedPayload(meta, bytes),
    );
    return toSavedProjectResult(result);
  } catch (error) {
    throw wrapNativeStageError('write-project', error);
  }
}

/** v52.18: converts one native save result off the wire shape. */
function toSavedProjectResult(result: NativeInvokeSavedProjectResult): NativeSavedProjectResult {
  return {
    file: toFileRef(result.file),
    fileName: result.fileName,
    ...(result.nativeWriteMs === undefined ? {} : { nativeWriteMs: result.nativeWriteMs }),
  };
}

export const nativeProjectFileBridge: NativeProjectFileBridge = {
  async takeLaunchProject(): Promise<NativeProjectFileRef | null> {
    const file = await invoke<NativeInvokeFileRef | null>('native_take_launch_project');
    return file === null || file === undefined ? null : toFileRef(file);
  },

  async beginOpenProject(): Promise<NativeProjectFileRef | null> {
    const file = await invoke<NativeInvokeFileRef | null>('native_open_project');
    return file === null ? null : toFileRef(file);
  },

  async readProject(file: NativeInvokeFileRef, traceId?: string): Promise<Uint8Array> {
    return readProjectBytes(file, traceId);
  },

  async projectFileSize(file: NativeInvokeFileRef): Promise<number> {
    return invoke<number>('native_project_file_size', { file });
  },

  async readProjectRange(
    file: NativeInvokeFileRef,
    offset: number,
    length: number,
    traceId?: string,
    expectedCrc?: number,
  ): Promise<Uint8Array> {
    return readProjectRangeBytes(file, offset, length, traceId, expectedCrc);
  },

  /**
   * v51.5: fire-and-forget terminal echo of a JS-side trace report. Failures
   * are swallowed — the echo is diagnostics, never control flow.
   */
  echoLine(line: string): void {
    if (!isTauriRuntime()) return;
    void invoke('native_log', { line }).catch(() => {});
  },

  async openProject(): Promise<NativeOpenProjectResult | null> {
    const file = await invoke<NativeInvokeFileRef | null>('native_open_project');
    if (file === null) return null;
    return { file: toFileRef(file), bytes: await readProjectBytes(file) };
  },

  async beginStreamedWrite(
    file: NativeProjectFileRef,
    plan: { writeMode: 'create' | 'existing'; finalSize: number; traceId?: string | undefined },
  ): Promise<string> {
    const args: Record<string, unknown> = {
      token: file.token,
      writeMode: plan.writeMode,
      finalSize: plan.finalSize,
    };
    if (plan.traceId !== undefined) args.traceId = plan.traceId;
    try {
      const result = await invoke<NativeInvokeStreamedBegin>('native_begin_streamed_write', args);
      return result.sessionId;
    } catch (error) {
      throw wrapNativeStageError('stream-begin', error);
    }
  },

  async writeStreamedChunk(sessionId: string, bytes: Uint8Array): Promise<void> {
    try {
      await invoke<unknown>(
        'native_write_streamed_chunk',
        encodeFramedPayload({ sessionId }, bytes),
      );
    } catch (error) {
      throw wrapNativeStageError('stream-chunk', error);
    }
  },

  async commitStreamedWrite(sessionId: string, finalSize: number): Promise<NativeSavedProjectResult> {
    try {
      const result = await invoke<NativeInvokeSavedProjectResult>('native_commit_streamed_write', {
        sessionId,
        finalSize,
      });
      return toSavedProjectResult(result);
    } catch (error) {
      throw wrapNativeStageError('stream-commit', error);
    }
  },

  async abortStreamedWrite(sessionId: string): Promise<void> {
    await invoke<unknown>('native_abort_streamed_write', { sessionId });
  },

  async saveProjectAsStreamed(
    suggestedName: string,
    write: StudioContainerWrite,
    options: NativeStreamedSaveOptions = {},
  ): Promise<NativeSavedProjectResult | null> {
    let picked: NativeInvokeFileRef | null;
    try {
      picked = await invoke<NativeInvokeFileRef | null>('native_begin_save_as', {
        suggestedName,
      });
    } catch (error) {
      throw wrapNativeStageError('save-as-dialog', error);
    }
    if (picked === null) return null;
    const file = toFileRef(picked);
    const { traceId, onProgress } = options;
    return streamWriteSegments(write, {
      begin: (finalSize) => this.beginStreamedWrite(file, { writeMode: 'create', finalSize, traceId }),
      writeChunk: (sessionId, bytes) => this.writeStreamedChunk(sessionId, bytes),
      commit: (sessionId, finalSize) => this.commitStreamedWrite(sessionId, finalSize),
      abort: (sessionId) => this.abortStreamedWrite(sessionId),
    }, onProgress === undefined ? {} : { onProgress });
  },

  async saveProjectStreamed(
    file: NativeProjectFileRef,
    write: StudioContainerWrite,
    options: NativeStreamedSaveOptions = {},
  ): Promise<NativeSavedProjectResult> {
    const { traceId, onProgress } = options;
    return streamWriteSegments(write, {
      begin: (finalSize) => this.beginStreamedWrite(file, { writeMode: 'existing', finalSize, traceId }),
      writeChunk: (sessionId, bytes) => this.writeStreamedChunk(sessionId, bytes),
      commit: (sessionId, finalSize) => this.commitStreamedWrite(sessionId, finalSize),
      abort: (sessionId) => this.abortStreamedWrite(sessionId),
    }, onProgress === undefined ? {} : { onProgress });
  },

  async saveProjectAs(
    suggestedName: string,
    bytes: Uint8Array,
    traceId?: string,
  ): Promise<NativeSavedProjectResult | null> {
    let picked: NativeInvokeFileRef | null;
    try {
      picked = await invoke<NativeInvokeFileRef | null>('native_begin_save_as', {
        suggestedName,
      });
    } catch (error) {
      throw wrapNativeStageError('save-as-dialog', error);
    }
    if (picked === null) return null;
    return writeProjectBytes(picked, bytes, WRITE_MODE_CREATE, traceId);
  },

  async saveProject(
    file: NativeProjectFileRef,
    bytes: Uint8Array,
    traceId?: string,
  ): Promise<NativeSavedProjectResult> {
    return writeProjectBytes(toFileRef(file), bytes, WRITE_MODE_EXISTING, traceId);
  },

  async saveProjectTail(
    file: NativeProjectFileRef,
    tail: NativeTailWritePlan,
    bytes: Uint8Array,
    traceId?: string,
  ): Promise<NativeSavedProjectResult> {
    const meta: Record<string, unknown> = {
      token: file.token,
      startPosition: tail.startPosition,
      finalSize: tail.finalSize,
      expectedSourceSize: tail.expectedSourceSize,
    };
    if (traceId !== undefined) meta.traceId = traceId;
    try {
      const result = await invoke<NativeInvokeSavedProjectResult>(
        'native_write_project_tail',
        encodeFramedPayload(meta, bytes),
      );
      return toSavedProjectResult(result);
    } catch (error) {
      throw wrapNativeStageError('tail-write', error);
    }
  },

  async listRecentProjects(): Promise<NativeRecentProject[]> {
    const result = await invoke<NativeInvokeRecentProject[]>('native_list_recent_projects');
    return toRecentProjects(result);
  },

  async recordRecentProject(
    file: NativeProjectFileRef,
    displayName: string,
    event: NativeRecentProjectEvent,
  ): Promise<NativeRecentProject[]> {
    const result = await invoke<NativeInvokeRecentProject[]>('native_record_recent_project', {
      file,
      displayName,
      event,
    });
    return toRecentProjects(result);
  },

  /** Recent open split in two: registration first, bytes under the overlay. */
  async beginOpenRecentProject(recordId: string): Promise<NativeProjectFileRef> {
    const file = await invoke<NativeInvokeFileRef>('native_open_recent_project', { recordId });
    return toFileRef(file);
  },

  async openRecentProject(recordId: string): Promise<NativeOpenProjectResult> {
    const file = await invoke<NativeInvokeFileRef>('native_open_recent_project', { recordId });
    return { file: toFileRef(file), bytes: await readProjectBytes(file) };
  },

  async forgetRecentProject(recordId: string): Promise<NativeRecentProject[]> {
    const result = await invoke<NativeInvokeRecentProject[]>('native_forget_recent_project', {
      recordId,
    });
    return toRecentProjects(result);
  },

  async renameRecentProject(recordId: string, newName: string): Promise<NativeRecentProject[]> {
    const result = await invoke<NativeInvokeRecentProject[]>('native_rename_recent_project', {
      recordId,
      newName,
    });
    return toRecentProjects(result);
  },

  async moveRecentProject(recordId: string): Promise<NativeRecentProject[] | null> {
    const result = await invoke<NativeInvokeRecentProject[] | null>('native_move_recent_project', {
      recordId,
    });
    return result === null ? null : toRecentProjects(result);
  },

  async deleteRecentProject(recordId: string): Promise<NativeRecentProject[]> {
    const result = await invoke<NativeInvokeRecentProject[]>('native_delete_recent_project', {
      recordId,
    });
    return toRecentProjects(result);
  },
};

export interface NativeExportTarget {
  readonly token: string;
  readonly fileName: string;
}

/**
 * Native export plumbing: the dialog picks a target path (format-filtered on
 * the Rust side), then the payload travels as the raw IPC body through the
 * generic atomic write used by Save As — exports get the same crash-safe
 * replacement semantics as project saves.
 *
 * Batch exports (Figma-style, one output per layer × setting) pick a folder
 * once and stage each planned file against that folder token; the staged
 * ref then flows through the same atomic write.
 */
export const nativeExportBridge = {
  async pickTarget(
    suggestedName: string,
    format: 'png' | 'jpeg' | 'svg' | 'pdf',
  ): Promise<NativeExportTarget | null> {
    const picked = await invoke<NativeInvokeFileRef | null>('native_begin_export_as', {
      suggestedName,
      format,
    });
    if (picked === null) return null;
    return { token: picked.token, fileName: picked.fileName };
  },

  async writeTarget(target: NativeExportTarget, bytes: Uint8Array): Promise<void> {
    const meta = {
      token: target.token,
      writeMode: WRITE_MODE_CREATE,
    };
    try {
      await invoke<unknown>('native_write_project', encodeFramedPayload(meta, bytes));
    } catch (error) {
      throw wrapNativeStageError('export-write', error);
    }
  },

  /** Opens the folder picker for a multi-file batch. `null` = cancelled. */
  async pickFolder(): Promise<NativeExportTarget | null> {
    const picked = await invoke<NativeInvokeFileRef | null>('native_begin_export_batch');
    if (picked === null) return null;
    return { token: picked.token, fileName: picked.fileName };
  },

  /** Validates/creates a specific folder path on disk for direct export (no picker). */
  async beginFolder(directoryPath: string): Promise<NativeExportTarget> {
    const target = await invoke<NativeInvokeFileRef>('native_begin_export_folder', {
      directoryPath,
    });
    return { token: target.token, fileName: target.fileName };
  },

  /** Registers `folder/<fileName>` (sanitized on the Rust side) for writing. */
  async stageFile(batch: NativeExportTarget, fileName: string): Promise<NativeExportTarget> {
    const staged = await invoke<NativeInvokeFileRef>('native_stage_export_file', {
      batch: { token: batch.token, fileName: batch.fileName },
      fileName,
    });
    return { token: staged.token, fileName: staged.fileName };
  },
};

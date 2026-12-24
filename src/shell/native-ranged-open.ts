import type { ContainerByteReader } from '../engine/document/container';
import type { NativeProjectFileBridge, NativeProjectFileRef } from './native-project-file';

/**
 * v51.6: byte-window reader over a registered native project file.
 *
 * Two Rust commands back it: `native_project_file_size` (the window math's
 * first input) and `native_read_project_range` (seek + bounded read, raw
 * binary IPC body). The ranged container open pulls only the end record,
 * central directory, and JSON entries through it — the v51.5 trace showed
 * the WebView bridge moving a 206 MB whole-file body ~15× slower than the
 * disk underneath it, so the payload region now stays on disk until an
 * asset's bytes are actually needed.
 *
 * v51.7: the open reader and its silent sibling, sharing ONE size round
 * trip. The open-time reader carries the trace id (one native-range line
 * per open-time read); the hydration reader omits it, so the background
 * pump's ~2 invoke lines per asset never flood the launcher terminal — the
 * pump's story is the single aggregate `stage=hydrate` line instead.
 */
export interface RangedReaderPair {
  readonly open: ContainerByteReader;
  readonly hydration: ContainerByteReader;
}

export async function createRangedReaderPair(
  bridge: Pick<NativeProjectFileBridge, 'projectFileSize' | 'readProjectRange'>,
  file: NativeProjectFileRef,
  traceId?: string,
): Promise<RangedReaderPair> {
  const size = await bridge.projectFileSize(file);
  return {
    open: {
      size,
      read: (offset, length) => bridge.readProjectRange(file, offset, length, traceId),
    },
    // v51.8: the hydration reader forwards the pump's expected-CRC hint so
    // the Rust task verifies each payload inside its blocking read — the JS
    // main thread never sees (or re-checks) a payload byte.
    hydration: {
      size,
      read: (offset, length, expectedCrc) =>
        bridge.readProjectRange(file, offset, length, undefined, expectedCrc),
    },
  };
}

/**
 * v51.6: the marker the shell's open callbacks return instead of bytes when
 * the native file should open through the ranged reader. v51.7: the input
 * also carries the pump's silent sibling when one was created.
 */
export interface RangedNativeInput {
  readonly kind: 'ranged-native';
  readonly reader: ContainerByteReader;
  /** v51.7: no trace id — the background pump never prints per-asset lines. */
  readonly hydrationReader?: ContainerByteReader;
}

export function createRangedNativeInput(
  reader: ContainerByteReader,
  hydrationReader?: ContainerByteReader,
): RangedNativeInput {
  return hydrationReader === undefined
    ? { kind: 'ranged-native', reader }
    : { kind: 'ranged-native', reader, hydrationReader };
}

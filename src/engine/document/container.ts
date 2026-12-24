import { AssetStore, type AssetMetadata } from '../assets/asset-store';
import {
  cacheAssetChecksum,
  crc32,
  peekAssetChecksum,
  primeAssetChecksum,
} from '../assets/asset-crc';
import type { ImageNode } from '../scene/node';
import type { DesignDocument, LibraryEntry } from './document';
import { loadDocument, saveDocument } from './persistence';
import type { SaveTrace } from './save-trace';

export const STUDIO_CONTAINER_FORMAT = 'studio-container' as const;
export const STUDIO_CONTAINER_VERSION = 1 as const;

export interface StudioContainerAssetManifest {
  readonly path: string;
  readonly mime: string;
  readonly byteLength: number;
  readonly width: number;
  readonly height: number;
}

export interface StudioContainerManifest {
  readonly format: typeof STUDIO_CONTAINER_FORMAT;
  readonly formatVersion: typeof STUDIO_CONTAINER_VERSION;
  readonly document: 'document.json';
  readonly assets: Readonly<Record<string, StudioContainerAssetManifest>>;
}

export interface OpenedStudioContainer {
  readonly document: DesignDocument;
  readonly manifest: StudioContainerManifest;
  readonly assetIds: readonly string[];
  /**
   * v50: the on-disk layout of the container this was opened from — asset
   * offsets, the mutable-tail start, and the file size. Present only for Blob
   * reads (the browser path); it lets the shell prime the incremental-save
   * machinery so even the FIRST save after an Open is tail-only.
   */
  readonly layout: StudioContainerLayout | null;
}

const ZIP_LOCAL_FILE = 0x04034b50;
const ZIP_CENTRAL_FILE = 0x02014b50;
const ZIP_END = 0x06054b50;
const ZIP_STORE = 0;
const ZIP_VERSION = 20;
const ZIP_END_MIN = 22;
const ZIP_MAX_COMMENT = 0xffff;

function fail(message: string): never {
  throw new Error(`Invalid Studio container: ${message}`);
}

function u16(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 2 > bytes.length) fail('unexpected end of archive');
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

function u32(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 4 > bytes.length) fail('unexpected end of archive');
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>> 0
  );
}

function putU16(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
}

function putU32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

/**
 * v50.1 — CRC32 and the per-asset checksum memo live in
 * `../assets/asset-crc` so the AssetStore can seed the memo at import time
 * (the bytes are already in hand there for the SHA-256 content id). The
 * container re-exports the public surface to keep existing imports stable.
 */
export { crc32, primeAssetChecksum } from '../assets/asset-crc';

interface ZipPart {
  readonly name: Uint8Array;
  readonly dataLength: number;
  readonly checksum: number;
}

function zipLocalHeader(part: ZipPart): Uint8Array<ArrayBuffer> {
  const header = new Uint8Array(30 + part.name.length);
  putU32(header, 0, ZIP_LOCAL_FILE);
  putU16(header, 4, ZIP_VERSION);
  putU16(header, 6, 0);
  putU16(header, 8, ZIP_STORE);
  putU16(header, 10, 0);
  putU16(header, 12, 0);
  putU32(header, 14, part.checksum);
  putU32(header, 18, part.dataLength);
  putU32(header, 22, part.dataLength);
  putU16(header, 26, part.name.length);
  putU16(header, 28, 0);
  header.set(part.name, 30);
  return header;
}

function zipCentralHeader(part: ZipPart, localOffset: number): Uint8Array<ArrayBuffer> {
  const header = new Uint8Array(46 + part.name.length);
  putU32(header, 0, ZIP_CENTRAL_FILE);
  putU16(header, 4, ZIP_VERSION);
  putU16(header, 6, ZIP_VERSION);
  putU16(header, 8, 0);
  putU16(header, 10, ZIP_STORE);
  putU16(header, 12, 0);
  putU16(header, 14, 0);
  putU32(header, 16, part.checksum);
  putU32(header, 20, part.dataLength);
  putU32(header, 24, part.dataLength);
  putU16(header, 28, part.name.length);
  putU16(header, 30, 0);
  putU16(header, 32, 0);
  putU16(header, 34, 0);
  putU16(header, 36, 0);
  putU32(header, 38, 0);
  putU32(header, 42, localOffset);
  header.set(part.name, 46);
  return header;
}

function zipEndRecord(entryCount: number, centralSize: number, centralOffset: number): Uint8Array<ArrayBuffer> {
  const end = new Uint8Array(ZIP_END_MIN);
  putU32(end, 0, ZIP_END);
  putU16(end, 8, entryCount);
  putU16(end, 10, entryCount);
  putU32(end, 12, centralSize);
  putU32(end, 16, centralOffset);
  return end;
}

/**
 * The save-time checksum: memoised when possible, otherwise one byte read
 * (and cache fill) over the payload. v50.1 keeps this path alive for assets
 * registered outside the normal flows, but import-time seeding and the Open
 * harvest mean a well-fed cache makes it a no-op.
 */
function cachedAssetChecksum(assetId: string, source: Blob, expectedLength: number): Promise<number> {
  const cached = peekAssetChecksum(assetId);
  if (cached !== undefined) return Promise.resolve(cached);
  return readBlobBytes(source).then((bytes) => {
    if (bytes.byteLength !== expectedLength) {
      throw new Error(`Cannot save asset ${assetId}: source length does not match metadata`);
    }
    return cacheAssetChecksum(assetId, bytes);
  });
}

/** Blob.arrayBuffer with the same Response fallback the AssetStore uses. */
function readBlobBytes(source: Blob): Promise<Uint8Array> {
  const candidate = source as unknown as { arrayBuffer?: () => Promise<ArrayBuffer> };
  if (typeof candidate.arrayBuffer === 'function') {
    return candidate.arrayBuffer().then((buffer) => new Uint8Array(buffer));
  }
  return new Response(source as unknown as BodyInit).arrayBuffer().then((buffer) => new Uint8Array(buffer));
}

/**
 * A `.studio` payload as ordered ZIP segments: one local header + one payload
 * per entry, then the central directory and the end record. Two sinks exist:
 * a FileSystemWritableFileStream can stream the segments to disk one by one
 * (no intermediate archive buffer), and `toBlob` hands the same segments to
 * the Blob constructor, which assembles them inside blob storage instead of
 * the JS heap. Both remove the two full-payload copies the previous
 * single-allocation `makeZip` + `new Blob([zipped])` pipeline performed
 * (~300 ms per 300 MB combined, plus the same again in heap peak).
 *
 * v50: entries are ordered ASSETS FIRST and the write exposes its entry plan
 * plus on-disk layout, which is what makes incremental saves possible — the
 * mutable entries (document.json, manifest.json) live at the tail, so a save
 * whose asset set did not shrink can reuse the asset region already on disk
 * and rewrite only that tail (see planIncrementalContainerWrite).
 */
export interface StudioContainerWrite {
  /** Local headers, payloads, central directory, end record — in file order. */
  readonly segments: readonly (Uint8Array<ArrayBuffer> | Blob)[];
  readonly byteLength: number;
  /** v50: every entry (assets first, then document.json, then manifest.json). */
  readonly entries: readonly StudioContainerEntry[];
  /** v50: where each asset lands in a full write, plus the mutable-tail start. */
  readonly layout: StudioContainerLayout;
  toBlob(): Blob;
}

/** One planned ZIP entry: local header, payload, and CRC32. */
export interface StudioContainerEntry {
  /** Content-addressed id for asset entries; null for manifest/document. */
  readonly assetId: string | null;
  readonly name: Uint8Array;
  /** The 30+name-length local file header that precedes the payload. */
  readonly header: Uint8Array<ArrayBuffer>;
  readonly data: Uint8Array<ArrayBuffer> | Blob;
  readonly dataLength: number;
  readonly checksum: number;
}

/** Where each entry of a full write lands in the produced file. */
export interface StudioContainerLayout {
  /** Asset entries in file order, each with its local-header offset. */
  readonly assets: readonly {
    readonly assetId: string;
    readonly offset: number;
    readonly byteLength: number;
  }[];
  /** Offset of document.json's local header — the mutable region starts here. */
  readonly tailOffset: number;
  /** Total byte length a full write of this plan produces. */
  readonly byteLength: number;
}

/** A positional write the incremental tail writer must perform. */
export interface StudioContainerTailOp {
  readonly position: number;
  readonly data: Uint8Array<ArrayBuffer> | Blob;
}

/** The tail-only rewrite of an incremental save. */
export interface StudioContainerTailWrite {
  /** Positional writes: new assets + document + manifest + central dir + EOCD. */
  readonly writes: readonly StudioContainerTailOp[];
  /** The final file size; the writer must truncate the file to this. */
  readonly byteLength: number;
  /**
   * v50: the layout the file will ACTUALLY have after this tail write —
   * surviving assets keep their previous offsets (removed assets leave dead
   * bytes behind), new assets land at the append positions. The shell must
   * feed THIS layout (not the full write's layout) into the next save.
   */
  readonly layout: StudioContainerLayout;
}

const MAX_TAIL_DEAD_BYTES = 64 * 1024 * 1024;

/**
 * v50: computes the tail-only rewrite that turns the file described by
 * `previous` into the file described by `write`.
 *
 * Every asset previously written must still exist with the same byte length
 * (content addressing makes the bytes themselves immutable), otherwise there
 * is no safe tail-only update and the caller falls back to a full write.
 * Surviving assets keep their existing offsets — their bytes are already
 * correct on disk. Assets REMOVED since the last save leave their bytes in
 * place as unreachable dead weight: the fresh central directory simply omits
 * them, which keeps the archive valid while saving the cost of a full
 * rewrite (a compaction threshold below hands very sparse files back to the
 * full path so dead bytes cannot accumulate forever). Assets that are new
 * since the last save are appended where the old mutable tail began,
 * followed by a fresh document.json, manifest.json, central directory, and
 * end record, and the final truncate clips any leftover bytes.
 *
 * When the new plan lists the previous assets as a prefix (the common case —
 * imports append), the resulting file is byte-identical to a full rewrite.
 */
export function planIncrementalContainerWrite(
  write: StudioContainerWrite,
  previous: StudioContainerLayout,
): StudioContainerTailWrite | null {
  const newAssets = new Map(write.layout.assets.map((asset) => [asset.assetId, asset]));
  const survivors = new Map<string, { offset: number; byteLength: number }>();
  let deadBytes = 0;
  for (const prev of previous.assets) {
    const next = newAssets.get(prev.assetId);
    if (next === undefined) {
      // Removed: its header + payload become dead bytes we are willing to
      // leave behind (the local header is 30 bytes + the fixed-form name).
      deadBytes += 30 + assetPath(prev.assetId).length + prev.byteLength;
      continue;
    }
    if (next.byteLength !== prev.byteLength) return null;
    survivors.set(prev.assetId, { offset: prev.offset, byteLength: prev.byteLength });
  }
  // Compaction: once dead weight dominates the file (or grows past an
  // absolute cap), a full rewrite reclaims the space and the next save
  // resumes from a tight layout.
  if (
    deadBytes > MAX_TAIL_DEAD_BYTES ||
    (deadBytes > 0 && deadBytes * 4 > previous.byteLength)
  ) {
    return null;
  }

  const writes: StudioContainerTailOp[] = [];
  const placed: { readonly entry: StudioContainerEntry; readonly offset: number }[] = [];
  const appended: { assetId: string; offset: number; byteLength: number }[] = [];
  let position = previous.tailOffset;
  let tailOffset = -1;
  for (const entry of write.entries) {
    if (entry.assetId !== null && survivors.has(entry.assetId)) {
      placed.push({ entry, offset: survivors.get(entry.assetId)!.offset });
      continue;
    }
    if (entry.assetId === null && tailOffset < 0) tailOffset = position;
    placed.push({ entry, offset: position });
    if (entry.assetId !== null) {
      appended.push({ assetId: entry.assetId, offset: position, byteLength: entry.dataLength });
    }
    writes.push({ position, data: entry.header });
    position += entry.header.length;
    writes.push({ position, data: entry.data });
    position += entry.dataLength;
  }
  if (tailOffset < 0) tailOffset = position;

  const centralRecords = placed.map(({ entry, offset }) =>
    zipCentralHeader(
      { name: entry.name, dataLength: entry.dataLength, checksum: entry.checksum },
      offset,
    ),
  );
  const centralOffset = position;
  let centralSize = 0;
  for (const record of centralRecords) {
    writes.push({ position, data: record });
    position += record.length;
    centralSize += record.length;
  }
  const end = zipEndRecord(placed.length, centralSize, centralOffset);
  writes.push({ position, data: end });
  position += end.length;

  const layoutAssets = [
    ...previous.assets
      .filter((asset) => survivors.has(asset.assetId))
      .map((asset) => ({
        assetId: asset.assetId,
        offset: asset.offset,
        byteLength: asset.byteLength,
      })),
    ...appended,
  ];
  return {
    writes,
    byteLength: position,
    layout: { assets: layoutAssets, tailOffset, byteLength: position },
  };
}

/** One central-directory entry plus the data view the byte reader needs. */
interface ZipByteEntry {
  readonly name: string;
  /** Data bytes as a view into the container buffer — never a copy. */
  readonly data: Uint8Array<ArrayBuffer>;
  /** Offset of the entry's LOCAL header in the container. */
  readonly localOffset: number;
  /** Payload CRC32 as stamped by the writer into the central directory. */
  readonly crc: number;
}

function readZipEntries(bytes: Uint8Array<ArrayBuffer>): Map<string, ZipByteEntry> {
  const lowerBound = Math.max(0, bytes.length - ZIP_END_MIN - ZIP_MAX_COMMENT);
  let endOffset = -1;
  for (let offset = bytes.length - ZIP_END_MIN; offset >= lowerBound; offset -= 1) {
    if (offset >= 0 && u32(bytes, offset) === ZIP_END) {
      endOffset = offset;
      break;
    }
  }
  if (endOffset < 0) fail('end-of-central-directory record is missing');

  const entryCount = u16(bytes, endOffset + 10);
  const centralSize = u32(bytes, endOffset + 12);
  const centralOffset = u32(bytes, endOffset + 16);
  if (centralOffset + centralSize > bytes.length) fail('central directory is truncated');

  const decoder = new TextDecoder();
  const entries = new Map<string, ZipByteEntry>();
  let offset = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (u32(bytes, offset) !== ZIP_CENTRAL_FILE) fail('central directory entry is malformed');
    const method = u16(bytes, offset + 10);
    const compressedSize = u32(bytes, offset + 20);
    const uncompressedSize = u32(bytes, offset + 24);
    const nameLength = u16(bytes, offset + 28);
    const extraLength = u16(bytes, offset + 30);
    const commentLength = u16(bytes, offset + 32);
    const localOffset = u32(bytes, offset + 42);
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLength;
    const name = decoder.decode(bytes.slice(nameStart, nameEnd));
    if (entries.has(name)) fail(`duplicate entry ${name}`);
    if (method !== ZIP_STORE) fail(`entry ${name} uses unsupported compression`);
    if (u32(bytes, localOffset) !== ZIP_LOCAL_FILE) fail(`entry ${name} has no local header`);
    const localNameLength = u16(bytes, localOffset + 26);
    const localExtraLength = u16(bytes, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.length || uncompressedSize !== compressedSize) fail(`entry ${name} is truncated`);
    // A view (not a slice) avoids copying each entry out of the container.
    // The assertion documents that the parent buffer is never shared-memory.
    const data = bytes.subarray(dataStart, dataEnd) as Uint8Array<ArrayBuffer>;
    // v49: per-entry CRC32 verification is gone. v51: asset entries are
    // proven by their manifest identity (see openStudioContainer); the JSON
    // entries are proven by JSON.parse. Walking every byte with CRC32 here
    // measured ~0.75 s per 300 MB on the Open critical path for no
    // additional guarantees.
    entries.set(name, { name, data, localOffset, crc: u32(bytes, offset + 16) });
    offset = nameEnd + extraLength + commentLength;
  }
  return entries;
}

function dataUrlMime(source: string): string {
  const match = /^data:([^;,]+)/i.exec(source);
  return match?.[1] ?? 'application/octet-stream';
}

function assetPath(assetId: string): string {
  return `assets/${assetId.replace(/^sha256:/, 'sha256-')}.bin`;
}

function imageAssets(document: DesignDocument): Map<string, ImageNode> {
  const images = new Map<string, ImageNode>();
  for (const node of Object.values(document.nodes)) {
    if (node.type !== 'image') continue;
    if (node.assetId === undefined) {
      if (node.src !== undefined && node.src.length > 0) {
        throw new Error(`Cannot save container: image ${node.id} has not been hydrated into AssetStore`);
      }
      continue;
    }
    if (!images.has(node.assetId)) images.set(node.assetId, node);
  }
  return images;
}

/**
 * v47: library-only assets — entries whose assetId no placed image node
 * already contributes. They must be embedded exactly like node assets or a
 * bulk import parked in the Assets panel would lose its bytes on save.
 */
function libraryOnlyAssets(document: DesignDocument, nodeAssets: Map<string, ImageNode>): LibraryEntry[] {
  const seen = new Set<string>();
  const entries: LibraryEntry[] = [];
  for (const entry of document.library) {
    if (nodeAssets.has(entry.assetId) || seen.has(entry.assetId)) continue;
    seen.add(entry.assetId);
    entries.push(entry);
  }
  return entries;
}

function manifestMetadata(
  assetId: string,
  node: ImageNode,
  metadata: AssetMetadata | null,
): StudioContainerAssetManifest {
  const fallback = node.assetMetadata;
  const mime = metadata?.mime ?? fallback?.mime ?? dataUrlMime(node.src ?? '');
  const byteLength = metadata?.byteLength ?? fallback?.byteLength ?? 0;
  const width = metadata?.width || fallback?.width || node.size.width;
  const height = metadata?.height || fallback?.height || node.size.height;
  if (byteLength < 0 || width <= 0 || height <= 0) {
    throw new Error(`Cannot save asset ${assetId}: metadata is incomplete`);
  }
  return { path: assetPath(assetId), mime, byteLength, width, height };
}

function parseManifest(value: unknown): StudioContainerManifest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail('manifest is not an object');
  const raw = value as Record<string, unknown>;
  if (raw.format !== STUDIO_CONTAINER_FORMAT) fail('unsupported format');
  if (raw.formatVersion !== STUDIO_CONTAINER_VERSION) fail('unsupported format version');
  if (raw.document !== 'document.json') fail('document entry is invalid');
  if (typeof raw.assets !== 'object' || raw.assets === null || Array.isArray(raw.assets)) {
    fail('assets manifest is invalid');
  }
  const assets: Record<string, StudioContainerAssetManifest> = {};
  for (const [assetId, valueForAsset] of Object.entries(raw.assets as Record<string, unknown>)) {
    if (typeof valueForAsset !== 'object' || valueForAsset === null || Array.isArray(valueForAsset)) {
      fail(`asset ${assetId} metadata is invalid`);
    }
    const item = valueForAsset as Record<string, unknown>;
    if (
      typeof item.path !== 'string' ||
      typeof item.mime !== 'string' ||
      typeof item.byteLength !== 'number' ||
      typeof item.width !== 'number' ||
      typeof item.height !== 'number'
    ) {
      fail(`asset ${assetId} metadata is incomplete`);
    }
    if (
      item.byteLength < 0 ||
      !Number.isFinite(item.byteLength) ||
      item.width <= 0 ||
      !Number.isFinite(item.width) ||
      item.height <= 0 ||
      !Number.isFinite(item.height)
    ) {
      fail(`asset ${assetId} metadata has invalid dimensions`);
    }
    assets[assetId] = {
      path: item.path,
      mime: item.mime,
      byteLength: item.byteLength,
      width: item.width,
      height: item.height,
    };
  }
  return {
    format: STUDIO_CONTAINER_FORMAT,
    formatVersion: STUDIO_CONTAINER_VERSION,
    document: 'document.json',
    assets,
  };
}

/**
 * Builds the `.studio` payload as ordered ZIP segments without re-encoding
 * asset bytes. Asset payloads stay Blobs right up to the sink (file stream or
 * Blob constructor), so no stage ever materialises a second full copy of the
 * archive; CRC32 values come from the per-asset cache after the first Save.
 *
 * v50: the entry plan is ASSETS FIRST, then document.json, then manifest.json.
 * The two JSON entries are the only bytes that change between saves, so they
 * live at the tail where an incremental save can rewrite them alone; the
 * returned `layout` records where every asset landed for that path.
 */
export async function buildStudioContainerWrite(
  document: DesignDocument,
  assets: AssetStore,
  trace?: SaveTrace,
): Promise<StudioContainerWrite> {
  const imageMap = imageAssets(document);
  const encoder = new TextEncoder();
  const manifestAssets: Record<string, StudioContainerAssetManifest> = {};
  const assetEntries: StudioContainerEntry[] = [];

  const pushEntry = (assetId: string, source: Blob, metadata: StudioContainerAssetManifest): void => {
    // Cheap structural guard (no byte reads): the manifest length must match
    // the actual payload length or the written ZIP offsets would corrupt.
    if (source.size !== metadata.byteLength) {
      throw new Error(`Cannot save asset ${assetId}: source length does not match metadata`);
    }
    manifestAssets[assetId] = metadata;
    const name = encoder.encode(metadata.path);
    assetEntries.push({
      assetId,
      name,
      header: zipLocalHeader({ name, dataLength: metadata.byteLength, checksum: -1 }),
      data: source,
      dataLength: metadata.byteLength,
      checksum: -1,
    });
  };

  for (const [assetId, node] of imageMap) {
    const source = await assets.getSource(assetId);
    if (source === null) throw new Error(`Cannot save asset ${assetId}: source is unavailable`);
    pushEntry(assetId, source, manifestMetadata(assetId, node, assets.getMetadata(assetId)));
  }

  // v47: assets parked in the document library ride in the same manifest —
  // identical content-addressed layout, so reopening an older file in a
  // pre-v47 build simply registers them as unknown spare bytes (harmless).
  for (const entry of libraryOnlyAssets(document, imageMap)) {
    const source = await assets.getSource(entry.assetId);
    if (source === null) {
      throw new Error(`Cannot save library asset ${entry.assetId}: source is unavailable`);
    }
    const stored = assets.getMetadata(entry.assetId);
    const metadata: StudioContainerAssetManifest = {
      path: assetPath(entry.assetId),
      mime: stored?.mime ?? entry.mime,
      byteLength: stored?.byteLength ?? entry.byteLength,
      width: stored?.width || entry.width,
      height: stored?.height || entry.height,
    };
    if (metadata.byteLength < 0 || metadata.width <= 0 || metadata.height <= 0) {
      throw new Error(`Cannot save asset ${entry.assetId}: metadata is incomplete`);
    }
    pushEntry(entry.assetId, source, metadata);
  }

  const manifest: StudioContainerManifest = {
    format: STUDIO_CONTAINER_FORMAT,
    formatVersion: STUDIO_CONTAINER_VERSION,
    document: 'document.json',
    assets: manifestAssets,
  };
  trace?.mark('serialize', 'start');
  const documentBytes = encoder.encode(saveDocument(document));
  const manifestBytes = encoder.encode(JSON.stringify(manifest, null, 2));
  trace?.mark('serialize', 'end');
  const documentName = encoder.encode('document.json');
  const manifestName = encoder.encode('manifest.json');
  const entries: StudioContainerEntry[] = [
    ...assetEntries,
    {
      assetId: null,
      name: documentName,
      header: zipLocalHeader({ name: documentName, dataLength: documentBytes.length, checksum: crc32(documentBytes) }),
      data: documentBytes,
      dataLength: documentBytes.length,
      checksum: crc32(documentBytes),
    },
    {
      assetId: null,
      name: manifestName,
      header: zipLocalHeader({ name: manifestName, dataLength: manifestBytes.length, checksum: crc32(manifestBytes) }),
      data: manifestBytes,
      dataLength: manifestBytes.length,
      checksum: crc32(manifestBytes),
    },
  ];

  trace?.mark('crc', 'start');
  for (const [index, entry] of entries.entries()) {
    if (entry.assetId === null) continue;
    // v49: the checksum reads the Blob bytes only the first time an asset is
    // saved; later Saves reuse the memoised value and never touch the bytes.
    // v50: the cached checksum also rebuilds the entry's local header, whose
    // only checksum-dependent field is the CRC word at offset 14.
    const checksum = await cachedAssetChecksum(entry.assetId, entry.data as Blob, entry.dataLength);
    const header = zipLocalHeader({ name: entry.name, dataLength: entry.dataLength, checksum });
    entries[index] = { ...entry, checksum, header };
  }
  trace?.mark('crc', 'end');

  trace?.mark('zip', 'start');
  const segments: (Uint8Array<ArrayBuffer> | Blob)[] = [];
  const centralRecords: Uint8Array<ArrayBuffer>[] = [];
  const layoutAssets: { assetId: string; offset: number; byteLength: number }[] = [];
  let offset = 0;
  let tailOffset = 0;
  for (const entry of entries) {
    if (entry.assetId !== null) {
      layoutAssets.push({ assetId: entry.assetId, offset, byteLength: entry.dataLength });
    } else if (tailOffset === 0) {
      tailOffset = offset;
    }
    segments.push(entry.header, entry.data);
    centralRecords.push(zipCentralHeader({ name: entry.name, dataLength: entry.dataLength, checksum: entry.checksum }, offset));
    offset += entry.header.length + entry.dataLength;
  }
  let centralSize = 0;
  for (const record of centralRecords) centralSize += record.length;
  const end = zipEndRecord(entries.length, centralSize, offset);
  segments.push(...centralRecords, end);
  trace?.mark('zip', 'end');

  const byteLength = offset + centralSize + end.length;
  return {
    segments,
    byteLength,
    entries,
    layout: { assets: layoutAssets, tailOffset, byteLength },
    toBlob: (): Blob => new Blob(segments, { type: 'application/zip' }),
  };
}

/** Creates a ZIP-based `.studio` container without re-encoding asset bytes. */
export async function saveStudioContainer(
  document: DesignDocument,
  assets: AssetStore,
  trace?: SaveTrace,
): Promise<Blob> {
  const write = await buildStudioContainerWrite(document, assets, trace);
  // The Blob constructor copies the segments into blob storage itself, so no
  // explicit buffer copy is needed before handing the container to the caller.
  return write.toBlob();
}

/** Document-level referential checks shared by both container readers. */
function validateOpenedReferences(
  document: DesignDocument,
  manifest: StudioContainerManifest,
  assets: AssetStore,
): void {
  for (const node of Object.values(document.nodes)) {
    if (node.type !== 'image' || node.assetId === undefined) continue;
    if (manifest.assets[node.assetId] === undefined) fail(`document references unlisted asset ${node.assetId}`);
    if (!assets.has(node.assetId)) fail(`document references missing asset ${node.assetId}`);
  }
  // v47: every library entry must resolve to bytes the manifest carries.
  for (const entry of document.library) {
    if (manifest.assets[entry.assetId] === undefined) {
      fail(`document library references unlisted asset ${entry.assetId}`);
    }
  }
}

/**
 * Opens a `.studio` container and registers its original asset bytes.
 *
 * v50: Blob inputs (the browser path — handle.getFile(), dropped files, and
 * the hidden input) are read SLICE-WISE: only the end record, the central
 * directory, the two JSON entries, and 30-byte local headers ever enter the
 * JS heap. Each asset becomes a lazy Blob slice of the container itself, so
 * a multi-GB project opens without a single payload copy and without the
 * full-file SHA-256 pass the old path performed (the ids come from this
 * app's own manifest; byte lengths are still verified).
 *
 * v51: byte-array inputs (the Tauri path — `native_read_project` ships the
 * whole file as one IPC ArrayBuffer) now take the SAME trust model instead
 * of the old hash-verified reader. The previous flow re-hashed every payload
 * (SHA-256 over the whole project), copied every payload twice more
 * (Blob-per-asset + the digest read) and ran a CRC32 pass — roughly a second
 * of CPU over a 115-image project, all of it under the open loader. The ids
 * arrive from this app's own manifest inside a file this app wrote; lengths
 * are still verified against the manifest, and the CRC the writer stamped
 * into the central directory primes the save-path cache for free. One parent
 * Blob wraps the buffer once; every asset is a lazy slice of it. The reader
 * also reconstructs the on-disk LAYOUT, so the first native Save after an
 * Open can be tail-only.
 */
export async function openStudioContainer(
  input: Blob | ArrayBuffer | Uint8Array,
  assets: AssetStore,
): Promise<OpenedStudioContainer> {
  if (input instanceof Blob) return openStudioContainerFromBlob(input, assets);

  // Studio callers never pass SharedArrayBuffer-backed views; the assertion
  // keeps the entry views `Uint8Array<ArrayBuffer>` so each asset Blob can be
  // built without copying the container again.
  const source = (input instanceof Uint8Array ? input : new Uint8Array(input)) as Uint8Array<ArrayBuffer>;
  if (source.length < 4 || u32(source, 0) !== ZIP_LOCAL_FILE) fail('ZIP magic is missing');
  const entries = readZipEntries(source);
  const manifestEntry = entries.get('manifest.json');
  const documentEntry = entries.get('document.json');
  if (manifestEntry === undefined || documentEntry === undefined) fail('manifest.json or document.json is missing');
  const decoder = new TextDecoder();
  let manifestValue: unknown;
  try {
    manifestValue = JSON.parse(decoder.decode(manifestEntry.data)) as unknown;
  } catch {
    fail('manifest.json is not valid JSON');
  }
  const manifest = parseManifest(manifestValue);
  const document = loadDocument(decoder.decode(documentEntry.data));

  // One Blob over the whole buffer: per-asset payloads become lazy slices
  // (Chromium blob slices are views over the parent), so the payload region
  // is copied into blob storage exactly once and never enters the JS heap
  // per asset again.
  const containerBlob = new Blob([source], { type: 'application/zip' });
  const registered: string[] = [];
  const layoutAssets: { assetId: string; offset: number; byteLength: number }[] = [];

  for (const [assetId, metadata] of Object.entries(manifest.assets)) {
    const entry = entries.get(metadata.path);
    if (entry === undefined) fail(`asset ${assetId} is missing`);
    if (entry.data.byteLength !== metadata.byteLength) fail(`asset ${assetId} has an unexpected length`);
    const slice = containerBlob.slice(
      entry.data.byteOffset,
      entry.data.byteOffset + entry.data.byteLength,
      metadata.mime,
    );
    const registeredMetadata = assets.registerKnown(assetId, slice, metadata);
    if (registeredMetadata.byteLength !== metadata.byteLength) {
      fail(`asset ${assetId} has an unexpected length`);
    }
    // The CRC the writer stamped in the central directory is the payload's
    // identity for archive purposes; seed the save-path cache with it.
    primeAssetChecksum(assetId, entry.crc);
    registered.push(assetId);
    layoutAssets.push({ assetId, offset: entry.localOffset, byteLength: entry.data.byteLength });
  }
  validateOpenedReferences(document, manifest, assets);

  // The incremental-save machinery may only reuse this file when every asset
  // physically precedes the mutable tail (the layout our writer produces).
  const tailOffset = Math.min(documentEntry.localOffset, manifestEntry.localOffset);
  const contiguous = layoutAssets.every((asset) => {
    const entry = entries.get(assetPath(asset.assetId));
    return entry !== undefined && entry.data.byteOffset + asset.byteLength <= tailOffset;
  });
  layoutAssets.sort((left, right) => left.offset - right.offset);
  const layout: StudioContainerLayout | null = contiguous
    ? { assets: layoutAssets, tailOffset, byteLength: source.length }
    : null;
  return { document, manifest, assetIds: registered, layout };
}

async function readBlobSlice(
  blob: Blob,
  start: number,
  end: number,
): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await blob.slice(start, end).arrayBuffer()) as Uint8Array<ArrayBuffer>;
}

interface ZipCentralEntry {
  readonly name: string;
  readonly crc: number;
  readonly dataLength: number;
  readonly localOffset: number;
}

/** Locates and parses the central directory without reading any payload. */
function parseCentralDirectory(
  window: Uint8Array<ArrayBuffer>,
  windowStart: number,
  fileLength: number,
): Map<string, ZipCentralEntry> {
  let endRel = -1;
  for (let offset = window.length - ZIP_END_MIN; offset >= 0; offset -= 1) {
    if (u32(window, offset) === ZIP_END) {
      endRel = offset;
      break;
    }
  }
  if (endRel < 0) fail('end-of-central-directory record is missing');

  const entryCount = u16(window, endRel + 10);
  const centralSize = u32(window, endRel + 12);
  const centralOffset = u32(window, endRel + 16);
  if (centralOffset + centralSize > fileLength) fail('central directory is truncated');

  const decoder = new TextDecoder();
  const entries = new Map<string, ZipCentralEntry>();
  let offset = centralOffset - windowStart;
  const centralEnd = centralOffset + centralSize - windowStart;
  if (centralEnd > window.length || offset < 0) fail('central directory is truncated');
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > window.length || u32(window, offset) !== ZIP_CENTRAL_FILE) {
      fail('central directory entry is malformed');
    }
    const method = u16(window, offset + 10);
    const compressedSize = u32(window, offset + 20);
    const dataLength = u32(window, offset + 24);
    const nameLength = u16(window, offset + 28);
    const extraLength = u16(window, offset + 30);
    const commentLength = u16(window, offset + 32);
    const localOffset = u32(window, offset + 42);
    if (method !== ZIP_STORE) fail('entry uses unsupported compression');
    if (compressedSize !== dataLength) fail('entry uses unsupported compression');
    const name = decoder.decode(window.subarray(offset + 46, offset + 46 + nameLength));
    if (entries.has(name)) fail(`duplicate entry ${name}`);
    entries.set(name, {
      name,
      crc: u32(window, offset + 16),
      dataLength,
      localOffset,
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Data start/end of an entry, read from its 30-byte local header. */
async function entryDataRange(
  blob: Blob,
  entry: ZipCentralEntry,
): Promise<{ start: number; end: number }> {
  const header = await readBlobSlice(blob, entry.localOffset, entry.localOffset + 30);
  if (header.length < 30 || u32(header, 0) !== ZIP_LOCAL_FILE) {
    fail(`entry ${entry.name} has no local header`);
  }
  const start = entry.localOffset + 30 + u16(header, 26) + u16(header, 28);
  const end = start + entry.dataLength;
  if (end > blob.size) fail(`entry ${entry.name} is truncated`);
  return { start, end };
}

async function openStudioContainerFromBlob(
  blob: Blob,
  assets: AssetStore,
): Promise<OpenedStudioContainer> {
  if (blob.size < ZIP_END_MIN) fail('ZIP magic is missing');
  const head = await readBlobSlice(blob, 0, 4);
  if (u32(head, 0) !== ZIP_LOCAL_FILE) fail('ZIP magic is missing');

  // The end record sits in the last 64 KB + 22 bytes (ZIP maximum comment).
  const windowStart = Math.max(0, blob.size - ZIP_END_MIN - ZIP_MAX_COMMENT);
  const window = await readBlobSlice(blob, windowStart, blob.size);
  // v52.19: hundreds of assets make the central directory itself larger
  // than the 64 KB tail window (~128 bytes per entry), so it STARTS before
  // the window and a tail-window-only parse refuses it with a bogus
  // "truncated" error — exactly what reopened the 1.44 GB / 629-image
  // project as unreadable. Locate the end record first; when the directory
  // reaches back past the window, fetch the whole directory region
  // (directory + end record) in one extra slice and parse that.
  const blobEndRel = findEndRecord(window);
  if (blobEndRel < 0) fail('end-of-central-directory record is missing');
  const blobCentralOffset = u32(window, blobEndRel + 16);
  let centralWindow: Uint8Array<ArrayBuffer> = window;
  let centralWindowStart = windowStart;
  if (blobCentralOffset < windowStart) {
    centralWindowStart = blobCentralOffset;
    centralWindow = await readBlobSlice(blob, blobCentralOffset, blob.size);
  }
  const central = parseCentralDirectory(centralWindow, centralWindowStart, blob.size);

  const documentEntry = central.get('document.json');
  const manifestEntry = central.get('manifest.json');
  if (documentEntry === undefined || manifestEntry === undefined) {
    fail('manifest.json or document.json is missing');
  }
  const decoder = new TextDecoder();
  const readEntryText = async (entry: ZipCentralEntry): Promise<string> => {
    const range = await entryDataRange(blob, entry);
    return decoder.decode(await blob.slice(range.start, range.end).arrayBuffer());
  };
  let manifestValue: unknown;
  try {
    manifestValue = JSON.parse(await readEntryText(manifestEntry)) as unknown;
  } catch {
    fail('manifest.json is not valid JSON');
  }
  const manifest = parseManifest(manifestValue);
  const document = loadDocument(await readEntryText(documentEntry));

  const registered: string[] = [];
  const layoutAssets: { assetId: string; offset: number; byteLength: number }[] = [];
  for (const [assetId, metadata] of Object.entries(manifest.assets)) {
    const entry = central.get(metadata.path);
    if (entry === undefined) fail(`asset ${assetId} is missing`);
    if (entry.dataLength !== metadata.byteLength) {
      fail(`asset ${assetId} has an unexpected length`);
    }
    const range = await entryDataRange(blob, entry);
    // A lazy slice: the payload bytes are handed to the store without ever
    // being copied into the JS heap.
    const source = blob.slice(range.start, range.end, metadata.mime);
    const registeredMetadata = assets.registerKnown(assetId, source, {
      mime: metadata.mime,
      width: metadata.width,
      height: metadata.height,
    });
    if (registeredMetadata.byteLength !== metadata.byteLength) {
      fail(`asset ${assetId} has an unexpected length`);
    }
    // The CRC the writer stamped in the central directory is the payload's
    // identity for archive purposes; seed the save-path cache with it.
    primeAssetChecksum(assetId, entry.crc);
    registered.push(assetId);
    layoutAssets.push({ assetId, offset: entry.localOffset, byteLength: entry.dataLength });
  }
  validateOpenedReferences(document, manifest, assets);

  // The incremental-save machinery may only reuse this file when every asset
  // physically precedes the mutable tail (the layout our writer produces).
  const tailOffset = Math.min(documentEntry.localOffset, manifestEntry.localOffset);
  const contiguous = layoutAssets.every((asset) => {
    const entry = central.get(assetPath(asset.assetId));
    return entry !== undefined && entry.localOffset + 30 + entry.name.length + asset.byteLength <= tailOffset;
  });
  layoutAssets.sort((left, right) => left.offset - right.offset);
  const layout: StudioContainerLayout | null = contiguous
    ? { assets: layoutAssets, tailOffset, byteLength: blob.size }
    : null;
  return { document, manifest, assetIds: registered, layout };
}


/** Fast signature check for callers that need to choose JSON vs container parsing. */
export function hasStudioContainerMagic(bytes: ArrayBuffer | Uint8Array): boolean {
  const source = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return source.length >= 2 && source[0] === 0x50 && source[1] === 0x4b;
}

/**
 * v51.6: byte-window accessor for the ranged container open. The native
 * (Tauri) open path implements this over `native_read_project_range`; tests
 * implement it over an in-memory buffer. `read` clamps at EOF — callers
 * verify the returned length against what they asked for.
 *
 * v51.8: `expectedCrc` is the deferred-hydration pump's checksum hint — the
 * CRC the central directory primed for the asset whose payload is being
 * read. Providers that can verify natively do (the Rust command runs the
 * checksum inside its blocking read task); in-memory readers verify against
 * the buffer they already hold. A mismatch rejects the read, so the entry
 * stays deferred for retry — the same contract the JS-side verifier had.
 */
export interface ContainerByteReader {
  /** Total byte length of the container file. */
  readonly size: number;
  /** Reads one bounded window starting at `offset`. */
  read(offset: number, length: number, expectedCrc?: number): Promise<Uint8Array>;
}

/** Data start/end of a central-directory entry, resolved through the reader. */
async function rangedEntryDataRange(
  reader: ContainerByteReader,
  entry: ZipCentralEntry,
): Promise<{ start: number; end: number }> {
  const header = await reader.read(entry.localOffset, 30);
  if (header.length < 30 || u32(header, 0) !== ZIP_LOCAL_FILE) {
    fail(`entry ${entry.name} has no local header`);
  }
  const start = entry.localOffset + 30 + u16(header, 26) + u16(header, 28);
  const end = start + entry.dataLength;
  if (end > reader.size) fail(`entry ${entry.name} is truncated`);
  return { start, end };
}

/** Options for the ranged open's deferred-asset plumbing. */
export interface RangedOpenOptions {
  /**
   * Reader used for deferred asset HYDRATION (defaults to `reader`). The
   * open-time reads go through the traced reader; the background pump reads
   * every asset payload, so it binds a silent reader — otherwise a large
   * open would print one trace line per image into the terminal.
   */
  readonly hydrationReader?: ContainerByteReader;
}

/**
 * v51.6: the Tauri open path — same trust model and the same outputs as the
 * Blob reader, but the archive's payload never crosses the IPC bridge.
 *
 * Why: the v51.5 trace split the open of a 206 MB project into 138.65 ms of
 * native disk read and 2126.5 ms of JS-side "read" — the WebView IPC bridge
 * transfers a body that size at a fraction of disk speed. This reader pulls
 * only the end record window, the central directory, and the two JSON
 * entries (a few megabytes); every asset is registered DEFERRED with its
 * on-disk location, and the AssetStore hydrates payloads in the background
 * right after mount. Open time becomes nearly independent of the project's
 * image payload — the open-side counterpart of the tail-only save.
 */
export async function openStudioContainerRanged(
  reader: ContainerByteReader,
  assets: AssetStore,
  options: RangedOpenOptions = {},
): Promise<OpenedStudioContainer> {
  if (reader.size < ZIP_END_MIN) fail('ZIP magic is missing');
  const head = await reader.read(0, 4);
  if (head.length < 4 || u32(head, 0) !== ZIP_LOCAL_FILE) fail('ZIP magic is missing');

  // The end record sits in the last 64 KB + 22 bytes (ZIP maximum comment).
  const tailWindowStart = Math.max(0, reader.size - ZIP_END_MIN - ZIP_MAX_COMMENT);
  const tailWindow = (await reader.read(tailWindowStart, reader.size - tailWindowStart)) as Uint8Array<ArrayBuffer>;
  // v52.19: a directory longer than the tail window (very many entries,
  // ~128 bytes each) starts BEFORE it. The previous inline retry could
  // never run — the first tail-window parse threw "central directory is
  // truncated" before the retry was reached, which is exactly how the
  // saved 1.44 GB / 629-image project refused to reopen. Locate the end
  // record first; when the directory reaches back past the window, fetch
  // the whole directory region (directory + end record) in one extra read
  // and parse that.
  const rangedEndRel = findEndRecord(tailWindow);
  if (rangedEndRel < 0) fail('end-of-central-directory record is missing');
  const rangedCentralOffset = u32(tailWindow, rangedEndRel + 16);
  let centralWindow: Uint8Array<ArrayBuffer> = tailWindow;
  let centralWindowStart = tailWindowStart;
  if (rangedCentralOffset < tailWindowStart) {
    centralWindowStart = rangedCentralOffset;
    centralWindow = (await reader.read(
      rangedCentralOffset,
      reader.size - rangedCentralOffset,
    )) as Uint8Array<ArrayBuffer>;
  }
  const central = parseCentralDirectory(centralWindow, centralWindowStart, reader.size);

  const documentEntry = central.get('document.json');
  const manifestEntry = central.get('manifest.json');
  if (documentEntry === undefined || manifestEntry === undefined) {
    fail('manifest.json or document.json is missing');
  }
  const decoder = new TextDecoder();
  const readEntryText = async (entry: ZipCentralEntry): Promise<string> => {
    const range = await rangedEntryDataRange(reader, entry);
    const bytes = await reader.read(range.start, range.end - range.start);
    if (bytes.byteLength !== range.end - range.start) fail(`entry ${entry.name} is truncated`);
    return decoder.decode(bytes);
  };
  let manifestValue: unknown;
  try {
    manifestValue = JSON.parse(await readEntryText(manifestEntry)) as unknown;
  } catch {
    fail('manifest.json is not valid JSON');
  }
  const manifest = parseManifest(manifestValue);
  const document = loadDocument(await readEntryText(documentEntry));

  // Deferred registration: location + identity now, bytes on demand. The
  // store binds the (silent) hydration reader as the byte provider before
  // the first registerDeferred call.
  const hydration = options.hydrationReader ?? reader;
  assets.bindDeferredSource((offset, length, expectedCrc) =>
    hydration.read(offset, length, expectedCrc),
  );
  const registered: string[] = [];
  const layoutAssets: { assetId: string; offset: number; byteLength: number }[] = [];
  for (const [assetId, metadata] of Object.entries(manifest.assets)) {
    const entry = central.get(metadata.path);
    if (entry === undefined) fail(`asset ${assetId} is missing`);
    if (entry.dataLength !== metadata.byteLength) {
      fail(`asset ${assetId} has an unexpected length`);
    }
    const registeredMetadata = assets.registerDeferred(
      assetId,
      {
        mime: metadata.mime,
        width: metadata.width,
        height: metadata.height,
        byteLength: metadata.byteLength,
      },
      entry.localOffset,
    );
    if (registeredMetadata.byteLength !== metadata.byteLength) {
      fail(`asset ${assetId} has an unexpected length`);
    }
    // The CRC the writer stamped in the central directory is the payload's
    // identity for archive purposes; seed the save-path cache with it. The
    // deferred hydration re-checks its reads against this value.
    primeAssetChecksum(assetId, entry.crc);
    registered.push(assetId);
    layoutAssets.push({ assetId, offset: entry.localOffset, byteLength: entry.dataLength });
  }
  validateOpenedReferences(document, manifest, assets);

  // The incremental-save machinery may only reuse this file when every asset
  // physically precedes the mutable tail (the layout our writer produces).
  const tailOffset = Math.min(documentEntry.localOffset, manifestEntry.localOffset);
  const contiguous = layoutAssets.every((asset) => {
    const entry = central.get(assetPath(asset.assetId));
    return entry !== undefined && entry.localOffset + 30 + entry.name.length + asset.byteLength <= tailOffset;
  });
  layoutAssets.sort((left, right) => left.offset - right.offset);
  const layout: StudioContainerLayout | null = contiguous
    ? { assets: layoutAssets, tailOffset, byteLength: reader.size }
    : null;
  return { document, manifest, assetIds: registered, layout };
}

/** Backward scan for the end-of-central-directory signature. */
function findEndRecord(window: Uint8Array): number {
  for (let offset = window.length - ZIP_END_MIN; offset >= 0; offset -= 1) {
    if (u32(window, offset) === ZIP_END) return offset;
  }
  return -1;
}

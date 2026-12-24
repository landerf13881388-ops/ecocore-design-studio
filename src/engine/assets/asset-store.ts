import { cacheAssetChecksum, peekAssetChecksum } from './asset-crc';

export interface AssetMetadata {
  readonly assetId: string;
  readonly mime: string;
  readonly byteLength: number;
  readonly width: number;
  readonly height: number;
}

export interface DecodedAsset<T = ImageBitmap> {
  readonly value: T;
  readonly width: number;
  readonly height: number;
  readonly decodedBytes: number;
  readonly close?: () => void;
}

export type AssetRetentionReason = 'document' | 'history' | 'pending-save';

export type AssetDecoder<T = ImageBitmap> = (
  source: Blob,
  metadata: AssetMetadata,
) => Promise<DecodedAsset<T>>;

export interface AssetStoreOptions<T = ImageBitmap> {
  readonly softBudgetBytes?: number;
  readonly targetBudgetBytes?: number;
  readonly decoder?: AssetDecoder<T>;
}

export interface AssetStoreStats {
  readonly compressedBytes: number;
  readonly decodedBytes: number;
  readonly entries: number;
}

/**
 * v51.7: what one `hydrateAllDeferred` run moved — the background pump's
 * whole story in one object. The per-asset terminal trace lines were
 * retired with the pump's silent sibling reader; this report is what the
 * single aggregate `[Studio][OpenTrace] stage=hydrate` line renders.
 *
 * v51.8: `priorityAssets`/`priorityMs` tell the priority story — how many
 * of the caller's first-in-line ids were deferred, and how long the pump
 * took to settle all of them (the "visible canvas ready" number).
 */
export interface DeferredHydrationReport {
  /** Deferred entries the run attempted. */
  readonly assets: number;
  /** Entries whose bytes passed the length + CRC verification. */
  readonly hydrated: number;
  /** Entries that stayed deferred (their bytes failed verification). */
  readonly failed: number;
  /** Payload bytes moved from disk into real Blobs. */
  readonly bytes: number;
  readonly durationMs: number;
  /** v51.8: priority ids the run attempted (0 when none were deferred). */
  readonly priorityAssets?: number;
  /** v51.8: pump time until every priority id settled, in ms. */
  readonly priorityMs?: number;
}

interface AssetEntry<T> {
  /**
   * v51.6: `null` while the entry is DEFERRED — registered from a ranged
   * open with its on-disk location known but its bytes not yet read. The
   * bytes hydrate through the bound byte provider on first real use (or via
   * the background pump) and then live here like any other source.
   */
  source: Blob | null;
  /** v51.6: present only for deferred entries — where the payload lives. */
  deferred: { readonly headerOffset: number; readonly byteLength: number } | undefined;
  /** v51.6: in-flight hydration; concurrent callers share one promise. */
  materializing: Promise<Blob> | undefined;
  metadata: AssetMetadata;
  readonly retains: Record<AssetRetentionReason, number>;
  readonly pins: Map<string, number>;
  decoded: DecodedAsset<T> | undefined;
  decoding: Promise<DecodedAsset<T>> | undefined;
  objectUrl: string | undefined;
  lastUsed: number;
}

/**
 * v51.6: a Blob that materializes its bytes only when they are consumed.
 *
 * The ranged container open registers every asset with its on-disk location
 * instead of its bytes, so Open stops pulling the whole multi-hundred-MB
 * archive through the WebView bridge. Most consumers either need only the
 * SIZE (the save planner's structural guard — the CRC memo from the central
 * directory covers the checksum without any read) or consume the bytes at a
 * controlled moment (full-write flattening, SVG placement). This subclass
 * serves both: `size`/`type` come from the manifest with zero byte reads,
 * while `arrayBuffer()`/`text()` hydrate through the byte provider exactly
 * where the payload is consumed. Decoding and object URLs go through the
 * store, which materializes the entry into a REAL Blob first.
 */
export class DeferredBlob extends Blob {
  private readonly load: () => Promise<Uint8Array>;
  private readonly deferredSize: number;

  constructor(load: () => Promise<Uint8Array>, byteLength: number, mime: string) {
    super([], { type: mime });
    this.load = load;
    this.deferredSize = byteLength;
  }

  override get size(): number {
    return this.deferredSize;
  }

  override async arrayBuffer(): Promise<ArrayBuffer> {
    const bytes = await this.load();
    // An owned buffer: the provider's view must not alias a larger transfer
    // buffer that the caller could then accidentally share.
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy.buffer as ArrayBuffer;
  }

  override async text(): Promise<string> {
    return new TextDecoder().decode(await this.load());
  }
}

const DEFAULT_SOFT_BUDGET = 128 * 1024 * 1024;
const DEFAULT_TARGET_BUDGET = 96 * 1024 * 1024;

/** ZIP local-file-header signature; checked before a deferred hydration read. */
const ZIP_LOCAL_FILE_MAGIC = 0x04034b50;

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>> 0
  );
}

function defaultMime(source: Blob): string {
  return source.type || 'application/octet-stream';
}

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
  0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
  0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
  0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
  0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
  0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
  0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
] as const;

function rotateRight(value: number, amount: number): number {
  return (value >>> amount) | (value << (32 - amount));
}

/** Synchronous SHA-256 used by the already-decoded browser import path. */
function sha256HexSync(input: Uint8Array<ArrayBuffer>): string {
  const paddedLength = Math.ceil((input.length + 9) / 64) * 64;
  const message = new Uint8Array(paddedLength);
  message.set(input);
  message[input.length] = 0x80;
  const view = new DataView(message.buffer);
  const bitLengthHigh = Math.floor(input.length / 0x20000000);
  const bitLengthLow = (input.length << 3) >>> 0;
  view.setUint32(paddedLength - 8, bitLengthHigh >>> 0);
  view.setUint32(paddedLength - 4, bitLengthLow);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const words = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      words[index] = view.getUint32(offset + index * 4);
    }
    for (let index = 16; index < 64; index += 1) {
      const previous = words[index - 15]!;
      const earlier = words[index - 2]!;
      const sigma0 = rotateRight(previous, 7) ^ rotateRight(previous, 18) ^ (previous >>> 3);
      const sigma1 = rotateRight(earlier, 17) ^ rotateRight(earlier, 19) ^ (earlier >>> 10);
      words[index] = (words[index - 16]! + sigma0 + words[index - 7]! + sigma1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let index = 0; index < 64; index += 1) {
      const sigma1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const choose = (e & f) ^ (~e & g);
      const temp1 = (h + sigma1 + choose + SHA256_K[index]! + words[index]!) >>> 0;
      const sigma0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (sigma0 + majority) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((value) => value.toString(16).padStart(8, '0'))
    .join('');
}

async function blobArrayBuffer(source: Blob): Promise<ArrayBuffer> {
  const candidate = source as unknown as { arrayBuffer?: () => Promise<ArrayBuffer> };
  if (typeof candidate.arrayBuffer === 'function') return candidate.arrayBuffer();
  if (typeof Response === 'function') {
    return new Response(source as unknown as BodyInit).arrayBuffer();
  }
  throw new Error('Blob source cannot be read as bytes');
}

function ownedBytes(value: ArrayBuffer): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(value.byteLength));
  bytes.set(new Uint8Array(value));
  return bytes;
}

async function normalizeSource(source: Blob): Promise<Blob> {
  const candidate = source as unknown as { arrayBuffer?: () => Promise<ArrayBuffer> };
  if (typeof candidate.arrayBuffer === 'function') return source;
  return new Blob([ownedBytes(await blobArrayBuffer(source))], { type: source.type });
}

async function sha256FromBuffer(buffer: ArrayBuffer): Promise<string> {
  const bytes = ownedBytes(buffer);
  const subtle = globalThis.crypto?.subtle;
  if (subtle !== undefined) {
    try {
      const digest = await subtle.digest('SHA-256', bytes);
      return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    } catch {
      return sha256HexSync(bytes);
    }
  }
  return sha256HexSync(bytes);
}

async function defaultDecoder(source: Blob): Promise<DecodedAsset<ImageBitmap>> {
  if (typeof createImageBitmap !== 'function') {
    throw new Error('createImageBitmap is unavailable; provide an AssetStore decoder');
  }
  const bitmap = await createImageBitmap(source);
  return {
    value: bitmap,
    width: bitmap.width,
    height: bitmap.height,
    decodedBytes: bitmap.width * bitmap.height * 4,
    close: () => bitmap.close(),
  };
}

/**
 * Runtime-only compressed source registry and decoded pixel LRU.
 *
 * The store owns original Blob bytes and decoded resources, while history keeps
 * only asset identity/metadata. Decoded eviction never deletes the compressed
 * source while document/history/pending-save references remain.
 */
export class AssetStore<T = ImageBitmap> {
  private readonly entriesById = new Map<string, AssetEntry<T>>();
  private readonly softBudgetBytes: number;
  private readonly targetBudgetBytes: number;
  private readonly decoder: AssetDecoder<T>;
  /** v51.6: byte provider for deferred entries (the ranged container reader). */
  private deferredRead:
    | ((offset: number, length: number, expectedCrc?: number) => Promise<Uint8Array>)
    | null = null;
  /** v51.6: fired after a deferred entry materializes (canvas repaints). */
  private readonly sourceReadyListeners = new Set<() => void>();
  private clock = 0;

  constructor(options: AssetStoreOptions<T> = {}) {
    this.softBudgetBytes = Math.max(0, options.softBudgetBytes ?? DEFAULT_SOFT_BUDGET);
    this.targetBudgetBytes = Math.min(
      this.softBudgetBytes,
      Math.max(0, options.targetBudgetBytes ?? DEFAULT_TARGET_BUDGET),
    );
    this.decoder =
      options.decoder ?? (defaultDecoder as unknown as AssetDecoder<T>);
  }

  /**
   * v50.1: seeds the container writer's checksum memo from bytes already in
   * hand. Import holds the payload for the SHA-256 content id anyway, and a
   * CRC32 pass over those bytes is an order of magnitude cheaper than the
   * hash — paying it here removes the LAST save-time byte read, so Save's
   * build phase for a 160-image project touches zero payload bytes.
   */
  private seedChecksum(assetId: string, buffer: ArrayBuffer): void {
    cacheAssetChecksum(assetId, new Uint8Array(buffer));
  }

  private registerOwned(
    source: Blob,
    assetId: string,
    metadata: Partial<Pick<AssetMetadata, 'mime' | 'width' | 'height'>>,
  ): AssetMetadata {
    const existing = this.entriesById.get(assetId);
    if (existing !== undefined) return existing.metadata;

    const entry: AssetEntry<T> = {
      source,
      deferred: undefined,
      materializing: undefined,
      metadata: {
        assetId,
        mime: metadata.mime ?? defaultMime(source),
        byteLength: source.size,
        width: metadata.width ?? 0,
        height: metadata.height ?? 0,
      },
      retains: { document: 0, history: 0, 'pending-save': 0 },
      pins: new Map(),
      decoded: undefined,
      decoding: undefined,
      objectUrl: undefined,
      lastUsed: ++this.clock,
    };
    this.entriesById.set(assetId, entry);
    return entry.metadata;
  }

  /**
   * v51.6: binds the byte provider deferred entries hydrate through — for
   * the native ranged open this is the container reader (a seek + bounded
   * read over the project file). One provider per store; a ranged open on a
   * fresh store binds exactly once.
   *
   * v51.8: the optional `expectedCrc` hint rides along with payload reads —
   * providers that can verify natively (the Rust command) refuse mismatched
   * bytes before they ever cross the IPC bridge.
   */
  bindDeferredSource(
    read: (offset: number, length: number, expectedCrc?: number) => Promise<Uint8Array>,
  ): void {
    this.deferredRead = read;
  }

  /**
   * v51.6: registers an asset whose BYTES are still on disk. The ranged
   * container open knows every asset's location from the central directory
   * and its length/CRC from the manifest; the payload itself hydrates on
   * first real use (decode, object URL, save-time flatten) or via the
   * background pump — never during the open critical path.
   */
  registerDeferred(
    assetId: string,
    metadata: {
      readonly mime: string;
      readonly width: number;
      readonly height: number;
      readonly byteLength: number;
    },
    headerOffset: number,
  ): AssetMetadata {
    if (!assetId.startsWith('sha256:') || assetId.length !== 'sha256:'.length + 64) {
      throw new Error(`Refusing to register unverified asset id ${assetId}`);
    }
    const existing = this.entriesById.get(assetId);
    if (existing !== undefined) return existing.metadata;
    const entry: AssetEntry<T> = {
      source: null,
      deferred: { headerOffset, byteLength: metadata.byteLength },
      materializing: undefined,
      metadata: {
        assetId,
        mime: metadata.mime,
        byteLength: metadata.byteLength,
        width: metadata.width,
        height: metadata.height,
      },
      retains: { document: 0, history: 0, 'pending-save': 0 },
      pins: new Map(),
      decoded: undefined,
      decoding: undefined,
      objectUrl: undefined,
      lastUsed: ++this.clock,
    };
    this.entriesById.set(assetId, entry);
    return entry.metadata;
  }

  async register(
    source: Blob,
    metadata: Partial<Pick<AssetMetadata, 'mime' | 'width' | 'height'>> = {},
  ): Promise<AssetMetadata> {
    const normalizedSource = await normalizeSource(source);
    // v50.1: one read serves both the content id and the checksum seed.
    const payload = await blobArrayBuffer(normalizedSource);
    const assetId = `sha256:${await sha256FromBuffer(payload)}`;
    this.seedChecksum(assetId, payload);
    return this.registerOwned(normalizedSource, assetId, metadata);
  }

  /** Registers bytes already available in memory without a Web Crypto task hop. */
  registerBytes(
    bytes: Uint8Array<ArrayBufferLike>,
    metadata: Partial<Pick<AssetMetadata, 'mime' | 'width' | 'height'>> = {},
  ): AssetMetadata {
    const owned = new Uint8Array(new ArrayBuffer(bytes.byteLength));
    owned.set(bytes);
    const source = new Blob([owned], { type: metadata.mime ?? 'application/octet-stream' });
    const assetId = `sha256:${sha256HexSync(owned)}`;
    this.seedChecksum(assetId, owned.buffer as ArrayBuffer);
    return this.registerOwned(source, assetId, metadata);
  }

  /**
   * v50: registers an asset whose content identity is already established —
   * the id came from this app's own manifest inside a container we just read.
   * Re-hashing every payload on Open cost one full SHA-256 pass over the whole
   * project (seconds on multi-hundred-MB files) for a guarantee the writer
   * already stamped into the manifest; the byte length is still checked
   * against the manifest by the container reader before this is called.
   */
  registerKnown(
    assetId: string,
    source: Blob,
    metadata: Partial<Pick<AssetMetadata, 'mime' | 'width' | 'height'>> = {},
  ): AssetMetadata {
    if (!assetId.startsWith('sha256:') || assetId.length !== 'sha256:'.length + 64) {
      throw new Error(`Refusing to register unverified asset id ${assetId}`);
    }
    return this.registerOwned(source, assetId, metadata);
  }

  /**
   * Imports a legacy data URL into the canonical byte store synchronously.
   * History capture uses this path so valid legacy sources share the same
   * content-addressed entry as normal hydration; callers can fall back when
   * the legacy payload is malformed.
   */
  registerDataUrl(
    source: string,
    metadata: Partial<Pick<AssetMetadata, 'mime' | 'width' | 'height'>> = {},
  ): AssetMetadata {
    const match = /^data:([^;,]*)(;base64)?,([\s\S]*)$/i.exec(source);
    if (match === null) throw new Error('legacy image source is not a valid data URL');
    const mime = metadata.mime ?? match[1] ?? 'application/octet-stream';
    const payload = match[3] ?? '';
    let bytes: Uint8Array<ArrayBufferLike>;
    if (match[2] !== undefined) {
      if (typeof globalThis.atob !== 'function') throw new Error('base64 decoder is unavailable');
      const binary = globalThis.atob(payload);
      bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    } else {
      bytes = new TextEncoder().encode(decodeURIComponent(payload));
    }
    return this.registerBytes(bytes, { ...metadata, mime });
  }

  has(assetId: string): boolean {
    return this.entriesById.has(assetId);
  }

  getMetadata(assetId: string): AssetMetadata | null {
    return this.entriesById.get(assetId)?.metadata ?? null;
  }

  /**
   * v51.6: deferred entries return their {@link DeferredBlob} — size/type
   * without byte reads; the payload hydrates only when the caller consumes
   * it (arrayBuffer/text). Callers that need a REAL Blob (object URLs,
   * decoders) go through {@link materialize} instead.
   */
  async getSource(assetId: string): Promise<Blob | null> {
    const entry = this.entriesById.get(assetId);
    if (entry === undefined) return null;
    if (entry.source === null) {
      if (entry.deferred === undefined) return null;
      const materialized = this.materializeDeferredEntry(entry);
      entry.lastUsed = ++this.clock;
      return materialized;
    }
    return entry.source;
  }

  /** Returns a stable browser URL for the compressed source, when supported. */
  getObjectUrl(assetId: string): string | null {
    const entry = this.entriesById.get(assetId);
    if (entry === undefined || typeof URL.createObjectURL !== 'function') return null;
    // v51.6: a deferred entry has no bytes yet — null now; the source-ready
    // listener tells the view to re-resolve once hydration lands.
    if (entry.source === null) return null;
    if (entry.objectUrl === undefined) entry.objectUrl = URL.createObjectURL(entry.source);
    entry.lastUsed = ++this.clock;
    return entry.objectUrl;
  }

  /**
   * v51.6: resolves a deferred entry into a REAL Blob (native range reads
   * through the bound provider), verifying length and — when the central
   * directory primed it — the payload CRC. Idempotent; concurrent callers
   * share one hydration. Already-materialized entries resolve immediately.
   */
  async materialize(assetId: string): Promise<Blob> {
    const entry = this.requireEntry(assetId);
    if (entry.source !== null) return entry.source;
    if (entry.deferred === undefined) {
      throw new Error(`Asset ${assetId} has no deferred byte source`);
    }
    entry.lastUsed = ++this.clock;
    return this.materializeDeferredEntry(entry);
  }

  /**
   * v51.6: like {@link getSource} but always resolves a REAL Blob — byte
   * consumers that hand the payload to browser APIs (createImageBitmap,
   * canvas draws) need materialized bytes, not the lazy DeferredBlob.
   */
  async materializedSource(assetId: string): Promise<Blob | null> {
    const entry = this.entriesById.get(assetId);
    if (entry === undefined) return null;
    if (entry.source === null && entry.deferred !== undefined) {
      entry.lastUsed = ++this.clock;
      return this.materializeDeferredEntry(entry);
    }
    return entry.source;
  }

  private materializeDeferredEntry(entry: AssetEntry<T>): Promise<Blob> {
    if (entry.source !== null) return Promise.resolve(entry.source);
    if (entry.materializing !== undefined) return entry.materializing;
    const deferred = entry.deferred;
    if (deferred === undefined) {
      return Promise.reject(new Error(`Asset ${entry.metadata.assetId} has no deferred byte source`));
    }
    const read = this.deferredRead;
    if (read === null) {
      return Promise.reject(new Error('Deferred asset bytes have no bound byte provider'));
    }
    const hydration = this.hydrateEntry(entry, deferred, read);
    entry.materializing = hydration;
    void hydration
      .then(() => {
        if (entry.source !== null) this.notifySourceReady();
      })
      .catch(() => {
        // Hydration failures leave the entry deferred: later on-demand calls
        // (decode, save flatten) retry against the still-bound provider.
      })
      .finally(() => {
        if (entry.materializing === hydration) entry.materializing = undefined;
      });
    return hydration;
  }

  private async hydrateEntry(
    entry: AssetEntry<T>,
    deferred: { readonly headerOffset: number; readonly byteLength: number },
    read: (offset: number, length: number, expectedCrc?: number) => Promise<Uint8Array>,
  ): Promise<Blob> {
    const assetId = entry.metadata.assetId;
    // The 30-byte local header holds the entry's real name/extra lengths —
    // the data start cannot be assumed from the central directory alone.
    const header = await read(deferred.headerOffset, 30);
    if (header.length < 30 || readU32LE(header, 0) !== ZIP_LOCAL_FILE_MAGIC) {
      throw new Error(`Asset ${assetId} has no local header on disk`);
    }
    const nameLength = header[26]! | (header[27]! << 8);
    const extraLength = header[28]! | (header[29]! << 8);
    const dataStart = deferred.headerOffset + 30 + nameLength + extraLength;
    // v51.8: the CRC primed from the central directory travels WITH the
    // payload read as a hint — the provider verifies at the read site (the
    // Rust command runs it inside its blocking disk task; in-memory readers
    // check the buffer they hold). A mismatch rejects the read and the entry
    // stays deferred for on-demand retry, exactly like the JS-side verifier
    // this replaces — minus the second 200 MB pass over the JS main thread.
    const expectedCrc = peekAssetChecksum(assetId);
    const bytes = await read(dataStart, deferred.byteLength, expectedCrc);
    if (bytes.byteLength !== deferred.byteLength) {
      throw new Error(`Asset ${assetId} payload is truncated on disk`);
    }
    if (expectedCrc === undefined) {
      // Unprimed entries still seed the save-path checksum memo from the
      // bytes in hand — their identity was never established elsewhere.
      cacheAssetChecksum(assetId, bytes);
    }
    const source = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: entry.metadata.mime });
    entry.source = source;
    entry.lastUsed = ++this.clock;
    return source;
  }

  /**
   * v51.6: hydrates every deferred entry in registration order with a small
   * worker pool. Fire-and-forget right after a ranged open — failures leave
   * entries deferred for on-demand retry, never break the session.
   * v51.7: resolves with the run's totals (see `DeferredHydrationReport`).
   * v51.8: `priority` — the open path passes the document's usage order —
   * hydrates first, so the images the open canvas is about to show
   * materialize in the pump's opening stretch instead of its tail; the rest
   * follow in registration order. `priorityMs` measures how long the whole
   * priority set took to settle — the trace line's "visible canvas ready"
   * number.
   * v52.16: `options.shouldYield` — while it returns true (a live camera
   * gesture, see editor-session) each lane parks BEFORE its next asset
   * instead of landing it into the decode/repaint storm the gesture is
   * already fighting. The ranged open's on-device screenshot measured the
   * first zoom after opening the real photo-heavy project at worst 387 ms /
   * LT 19 per 10 s — the decode burst riding the user's own zoom frames.
   * Yielding delays landings to BETWEEN gestures; nothing is dropped.
   */
  async hydrateAllDeferred(
    concurrency = 3,
    priority?: readonly string[],
    options?: {
      /** v52.16: park the pump while this returns true (gesture window). */
      readonly shouldYield?: (() => boolean) | undefined;
    },
  ): Promise<DeferredHydrationReport> {
    const startedAt = typeof performance === 'undefined' ? Date.now() : performance.now();
    const deferredIds: string[] = [];
    for (const entry of this.entriesById.values()) {
      if (entry.source === null && entry.deferred !== undefined) {
        deferredIds.push(entry.metadata.assetId);
      }
    }
    const deferredSet = new Set(deferredIds);
    const ordered: string[] = [];
    const seen = new Set<string>();
    let priorityCount = 0;
    if (priority !== undefined) {
      for (const id of priority) {
        if (!deferredSet.has(id) || seen.has(id)) continue;
        seen.add(id);
        ordered.push(id);
        priorityCount += 1;
      }
    }
    for (const id of deferredIds) {
      if (!seen.has(id)) {
        seen.add(id);
        ordered.push(id);
      }
    }
    let cursor = 0;
    let hydrated = 0;
    let failed = 0;
    let bytes = 0;
    let priorityRemaining = priorityCount;
    let priorityMs: number | undefined =
      priority !== undefined && priorityCount === 0 ? 0 : undefined;
    const shouldYield = options?.shouldYield;
    const worker = async (): Promise<void> => {
      while (cursor < ordered.length) {
        // v52.16: a live camera gesture parks the whole lane — the asset
        // stays deferred for a beat instead of landing into (and pinging a
        // repaint against) the gesture's frames. The 220 ms gesture window
        // always expires, so this can never strand the pump.
        if (shouldYield !== undefined && shouldYield()) {
          await new Promise<void>((resolve) => {
            const done = (): void => resolve();
            if (typeof setTimeout === 'function') setTimeout(done, 100);
            else done();
          });
          continue;
        }
        const index = cursor++;
        try {
          const source = await this.materialize(ordered[index]!);
          hydrated += 1;
          bytes += source.size;
        } catch {
          // Deferred stays deferred; on-demand consumers retry.
          failed += 1;
        }
        if (index < priorityCount) {
          priorityRemaining -= 1;
          if (priorityRemaining === 0 && priorityMs === undefined) {
            priorityMs =
              (typeof performance === 'undefined' ? Date.now() : performance.now()) - startedAt;
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, ordered.length) }, worker));
    const endedAt = typeof performance === 'undefined' ? Date.now() : performance.now();
    return {
      assets: ordered.length,
      hydrated,
      failed,
      bytes,
      durationMs: endedAt - startedAt,
      ...(priorityMs === undefined
        ? {}
        : { priorityAssets: priorityCount, priorityMs: Number(priorityMs.toFixed(2)) }),
    };
  }

  /**
   * v51.6: resolves when no deferred entry remains (best effort — entries
   * whose hydration failed resolve anyway). Export and other whole-project
   * consumers await this so late-hydrating images cannot render blank.
   */
  async whenAllSourcesReady(): Promise<void> {
    const pending = [...this.entriesById.values()].filter(
      (entry) => entry.source === null && entry.deferred !== undefined,
    );
    if (pending.length === 0) return;
    await Promise.all(pending.map((entry) => this.materialize(entry.metadata.assetId).catch(() => {})));
  }

  /** v51.6: repaint hook — fires once per deferred entry that materializes. */
  onSourceReady(listener: () => void): () => void {
    this.sourceReadyListeners.add(listener);
    return () => {
      this.sourceReadyListeners.delete(listener);
    };
  }

  private notifySourceReady(): void {
    for (const listener of [...this.sourceReadyListeners]) listener();
  }

  async acquireDecoded(assetId: string, reason: string): Promise<DecodedAsset<T>> {
    const entry = this.requireEntry(assetId);
    entry.pins.set(reason, (entry.pins.get(reason) ?? 0) + 1);
    entry.lastUsed = ++this.clock;

    // v51.6: decode needs real bytes — hydrate deferred entries first.
    if (entry.source === null) {
      if (entry.deferred === undefined) throw new Error(`Asset ${assetId} has no source to decode`);
      await this.materializeDeferredEntry(entry);
    }
    if (entry.decoded !== undefined) return entry.decoded;
    const decodeSource = entry.source;
    if (decodeSource === null) throw new Error(`Asset ${assetId} could not be hydrated for decoding`);
    if (entry.decoding === undefined) {
      entry.decoding = this.decoder(decodeSource, entry.metadata).then((decoded) => {
        entry.decoded = decoded;
        entry.metadata = {
          ...entry.metadata,
          width: entry.metadata.width || decoded.width,
          height: entry.metadata.height || decoded.height,
        };
        entry.lastUsed = ++this.clock;
        this.enforceBudget();
        return decoded;
      });
    }

    try {
      return await entry.decoding;
    } catch (error) {
      this.unpin(entry, reason);
      this.collectIfUnreferenced(assetId, entry);
      throw error;
    } finally {
      entry.decoding = undefined;
    }
  }

  releaseDecoded(assetId: string, reason: string): void {
    const entry = this.requireEntry(assetId);
    this.unpin(entry, reason);
    entry.lastUsed = ++this.clock;
    this.enforceBudget();
    this.collectIfUnreferenced(assetId, entry);
  }

  retain(assetId: string, reason: AssetRetentionReason): void {
    const entry = this.requireEntry(assetId);
    entry.retains[reason] += 1;
    entry.lastUsed = ++this.clock;
  }

  release(assetId: string, reason: AssetRetentionReason): void {
    const entry = this.requireEntry(assetId);
    if (entry.retains[reason] === 0) {
      throw new Error(`Asset ${assetId} has no ${reason} retention to release`);
    }
    entry.retains[reason] -= 1;
    entry.lastUsed = ++this.clock;
    this.collectIfUnreferenced(assetId, entry);
  }

  stats(): AssetStoreStats {
    let compressedBytes = 0;
    let decodedBytes = 0;
    for (const entry of this.entriesById.values()) {
      // v51.6: deferred entries hold no bytes yet — their manifest length is
      // what the budget accounting would have counted after hydration.
      compressedBytes += entry.source?.size ?? entry.metadata.byteLength;
      decodedBytes += entry.decoded?.decodedBytes ?? 0;
    }
    return { compressedBytes, decodedBytes, entries: this.entriesById.size };
  }

  private requireEntry(assetId: string): AssetEntry<T> {
    const entry = this.entriesById.get(assetId);
    if (entry === undefined) throw new Error(`Unknown asset ${assetId}`);
    return entry;
  }

  private unpin(entry: AssetEntry<T>, reason: string): void {
    const count = entry.pins.get(reason) ?? 0;
    if (count === 0) throw new Error(`Asset has no decoded pin for ${reason}`);
    if (count === 1) entry.pins.delete(reason);
    else entry.pins.set(reason, count - 1);
  }

  private isPinned(entry: AssetEntry<T>): boolean {
    return [...entry.pins.values()].some((count) => count > 0);
  }

  private isRetained(entry: AssetEntry<T>): boolean {
    return Object.values(entry.retains).some((count) => count > 0);
  }

  private closeDecoded(entry: AssetEntry<T>): void {
    entry.decoded?.close?.();
    entry.decoded = undefined;
  }

  private revokeObjectUrl(entry: AssetEntry<T>): void {
    if (entry.objectUrl === undefined || typeof URL.revokeObjectURL !== 'function') return;
    URL.revokeObjectURL(entry.objectUrl);
    entry.objectUrl = undefined;
  }

  private collectIfUnreferenced(assetId: string, entry: AssetEntry<T>): void {
    if (entry.decoding !== undefined || this.isPinned(entry) || this.isRetained(entry)) return;
    this.closeDecoded(entry);
    this.revokeObjectUrl(entry);
    this.entriesById.delete(assetId);
  }

  private enforceBudget(): void {
    let decodedBytes = this.stats().decodedBytes;
    if (decodedBytes <= this.softBudgetBytes) return;

    const candidates = [...this.entriesById.entries()]
      .filter(([, entry]) => entry.decoded !== undefined && !this.isPinned(entry))
      .sort(([, left], [, right]) => left.lastUsed - right.lastUsed);

    for (const [assetId, entry] of candidates) {
      if (decodedBytes <= this.targetBudgetBytes) break;
      const bytes = entry.decoded?.decodedBytes ?? 0;
      this.closeDecoded(entry);
      decodedBytes -= bytes;
      this.collectIfUnreferenced(assetId, entry);
    }
  }
}

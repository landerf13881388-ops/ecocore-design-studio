/**
 * v50.1 — the CRC32 used by the `.studio` container writer, plus the
 * per-asset checksum memo, moved here from the container module so the
 * AssetStore can seed it at import time.
 *
 * Why import time: `register`/`registerBytes` already hold the payload bytes
 * for the SHA-256 content id, and a CRC32 pass over bytes in hand costs a
 * fraction of that hash. Seeding the memo there means Save NEVER reads asset
 * bytes to checksum them — previously the first save of a freshly imported
 * asset re-read every payload byte (`readBlobBytes`), which for a
 * 160-image project meant hundreds of megabytes of allocations and GC churn
 * on the Save critical path, on top of the unavoidable disk write.
 */

/** One table per slicing phase; generated once per module load. */
const CRC32_TABLES = /* @__PURE__ */ (() => {
  const tables: Uint32Array[] = [];
  for (let table = 0; table < 8; table += 1) tables.push(new Uint32Array(256));
  for (let value = 0; value < 256; value += 1) {
    let entry = value;
    for (let bit = 0; bit < 8; bit += 1) {
      entry = entry & 1 ? 0xedb88320 ^ (entry >>> 1) : entry >>> 1;
    }
    tables[0]![value] = entry >>> 0;
  }
  for (let table = 1; table < 8; table += 1) {
    for (let value = 0; value < 256; value += 1) {
      const previous = tables[table - 1]![value]!;
      tables[table]![value] =
        (tables[0]![previous & 0xff]! ^ (previous >>> 8)) >>> 0;
    }
  }
  return tables;
})();

/**
 * CRC32 (IEEE, reflected). Exported for known-vector tests; the writer, the
 * Open-path checksum harvest, and the import-time seeding all go through
 * this single implementation.
 */
export function crc32(bytes: Uint8Array): number {
  const t0 = CRC32_TABLES[0]!;
  const t1 = CRC32_TABLES[1]!;
  const t2 = CRC32_TABLES[2]!;
  const t3 = CRC32_TABLES[3]!;
  const t4 = CRC32_TABLES[4]!;
  const t5 = CRC32_TABLES[5]!;
  const t6 = CRC32_TABLES[6]!;
  const t7 = CRC32_TABLES[7]!;
  let crc = 0xffffffff;
  const chunks = Math.floor(bytes.length / 8) * 8;
  for (let index = 0; index < chunks; index += 8) {
    crc ^= bytes[index]! | (bytes[index + 1]! << 8) | (bytes[index + 2]! << 16) | (bytes[index + 3]! << 24);
    crc =
      (t7[crc & 0xff]! ^
        t6[(crc >>> 8) & 0xff]! ^
        t5[(crc >>> 16) & 0xff]! ^
        t4[crc >>> 24]! ^
        t3[bytes[index + 4]!]! ^
        t2[bytes[index + 5]!]! ^
        t1[bytes[index + 6]!]! ^
        t0[bytes[index + 7]!]!) >>>
      0;
  }
  for (let index = chunks; index < bytes.length; index += 1) {
    crc = t0[(crc ^ bytes[index]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * v49 — CRC32 memoised per content-addressed asset id.
 *
 * Asset bytes are immutable (the AssetStore keys them by their SHA-256), so a
 * checksum computed once is valid for the lifetime of the session.
 */
const CRC_CACHE_LIMIT = 8192;
const crcByAssetId = new Map<string, number>();

function rememberChecksum(assetId: string, checksum: number): void {
  if (crcByAssetId.size >= CRC_CACHE_LIMIT) {
    const oldest = crcByAssetId.keys().next();
    if (!oldest.done) crcByAssetId.delete(oldest.value);
  }
  crcByAssetId.set(assetId, checksum >>> 0);
}

/** The memoised checksum for an asset, when one has been computed or primed. */
export function peekAssetChecksum(assetId: string): number | undefined {
  return crcByAssetId.get(assetId);
}

/** Computes and memoises the checksum for bytes already in hand. */
export function cacheAssetChecksum(assetId: string, bytes: Uint8Array): number {
  const checksum = crc32(bytes);
  rememberChecksum(assetId, checksum);
  return checksum;
}

/**
 * Seeds the checksum cache without reading bytes — used by the Open path,
 * which trusts the CRC the writer stamped beside the payload in the archive's
 * central directory, and by the import path, which computes it from the
 * bytes it already holds.
 */
export function primeAssetChecksum(assetId: string, checksum: number): void {
  if (crcByAssetId.has(assetId)) return;
  rememberChecksum(assetId, checksum);
}

import { crc32 } from '../assets/asset-crc';

const ZIP_LOCAL_FILE_SIG = 0x04034b50;
const ZIP_CENTRAL_DIR_SIG = 0x02014b50;
const ZIP_END_CENTRAL_SIG = 0x06054b50;
const ZIP_VERSION_NEEDED = 20;
const ZIP_METHOD_STORE = 0;
const UTF8_FLAG = 0x0800;

export interface ZipEntryInput {
  readonly path: string;
  readonly content: string | Uint8Array;
}

function writeU16(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = val & 0xff;
  buf[offset + 1] = (val >>> 8) & 0xff;
}

function writeU32(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = val & 0xff;
  buf[offset + 1] = (val >>> 8) & 0xff;
  buf[offset + 2] = (val >>> 16) & 0xff;
  buf[offset + 3] = (val >>> 24) & 0xff;
}

function sanitizeZipPath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\.\.\//g, '')
    .trim();
}

/**
 * Builds a deterministic, standards-compliant uncompressed ZIP archive
 * suitable for downloading generated React + Tailwind or HTML + CSS + JS projects.
 */
export function buildProjectZip(entries: readonly ZipEntryInput[]): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const prepared = entries
    .map((entry) => {
      const cleanPath = sanitizeZipPath(entry.path);
      const nameBytes = encoder.encode(cleanPath);
      const dataBytes =
        typeof entry.content === 'string' ? encoder.encode(entry.content) : entry.content;
      const checksum = crc32(dataBytes);
      return { nameBytes, dataBytes, checksum };
    })
    .filter((item) => item.nameBytes.length > 0);

  let localTotal = 0;
  let centralTotal = 0;
  for (const item of prepared) {
    localTotal += 30 + item.nameBytes.length + item.dataBytes.length;
    centralTotal += 46 + item.nameBytes.length;
  }

  const totalSize = localTotal + centralTotal + 22;
  const output = new Uint8Array(new ArrayBuffer(totalSize));

  const offsets: number[] = [];
  let cursor = 0;

  // Local file headers + file payloads
  for (const item of prepared) {
    offsets.push(cursor);
    writeU32(output, cursor, ZIP_LOCAL_FILE_SIG);
    writeU16(output, cursor + 4, ZIP_VERSION_NEEDED);
    writeU16(output, cursor + 6, UTF8_FLAG);
    writeU16(output, cursor + 8, ZIP_METHOD_STORE);
    writeU16(output, cursor + 10, 0);
    writeU16(output, cursor + 12, 0);
    writeU32(output, cursor + 14, item.checksum);
    writeU32(output, cursor + 18, item.dataBytes.length);
    writeU32(output, cursor + 22, item.dataBytes.length);
    writeU16(output, cursor + 26, item.nameBytes.length);
    writeU16(output, cursor + 28, 0);
    output.set(item.nameBytes, cursor + 30);
    cursor += 30 + item.nameBytes.length;
    output.set(item.dataBytes, cursor);
    cursor += item.dataBytes.length;
  }

  const centralDirOffset = cursor;

  // Central directory records
  for (let i = 0; i < prepared.length; i++) {
    const item = prepared[i]!;
    const localOffset = offsets[i]!;
    writeU32(output, cursor, ZIP_CENTRAL_DIR_SIG);
    writeU16(output, cursor + 4, ZIP_VERSION_NEEDED);
    writeU16(output, cursor + 6, ZIP_VERSION_NEEDED);
    writeU16(output, cursor + 8, UTF8_FLAG);
    writeU16(output, cursor + 10, ZIP_METHOD_STORE);
    writeU16(output, cursor + 12, 0);
    writeU16(output, cursor + 14, 0);
    writeU32(output, cursor + 16, item.checksum);
    writeU32(output, cursor + 20, item.dataBytes.length);
    writeU32(output, cursor + 24, item.dataBytes.length);
    writeU16(output, cursor + 28, item.nameBytes.length);
    writeU16(output, cursor + 30, 0);
    writeU16(output, cursor + 32, 0);
    writeU16(output, cursor + 34, 0);
    writeU16(output, cursor + 36, 0);
    writeU32(output, cursor + 38, 0);
    writeU32(output, cursor + 42, localOffset);
    output.set(item.nameBytes, cursor + 46);
    cursor += 46 + item.nameBytes.length;
  }

  const centralDirSize = cursor - centralDirOffset;

  // End of central directory record
  writeU32(output, cursor, ZIP_END_CENTRAL_SIG);
  writeU16(output, cursor + 4, 0);
  writeU16(output, cursor + 6, 0);
  writeU16(output, cursor + 8, prepared.length);
  writeU16(output, cursor + 10, prepared.length);
  writeU32(output, cursor + 12, centralDirSize);
  writeU32(output, cursor + 16, centralDirOffset);
  writeU16(output, cursor + 20, 0);

  return output;
}

export function buildProjectZipBlob(entries: readonly ZipEntryInput[]): Blob {
  return new Blob([buildProjectZip(entries)], { type: 'application/zip' });
}

import zlib from 'zlib';

export type ZipArchiveEntryInput = {
  name: string;
  data: Buffer | string;
  modifiedAt?: Date;
};

export type ZipArchiveEntry = {
  name: string;
  data: Buffer;
  uncompressedSize: number;
  compressedSize: number;
  crc32: number;
};

const CRC32_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table.fill(c >>> 0, i, i + 1);
  }
  return table;
})();

export function computeCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    const byte = buf.readUInt8(i);
    const tableVal = CRC32_TABLE.at(byte ^ (crc & 0xff)) ?? 0;
    crc = tableVal ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | seconds;
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | day;
  return { dosTime, dosDate };
}

/**
 * Builds a standard PKZIP (2.0, UTF-8 filenames, Deflate method 8) archive buffer.
 */
export function buildZipArchive(
  entries: readonly ZipArchiveEntryInput[],
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/^\/+/, ''), 'utf8');
    const rawBuf =
      typeof entry.data === 'string'
        ? Buffer.from(entry.data, 'utf8')
        : entry.data;
    const crc = computeCrc32(rawBuf);
    const compressed =
      rawBuf.length > 0 ? zlib.deflateRawSync(rawBuf) : Buffer.alloc(0);
    const method = rawBuf.length > 0 ? 8 : 0;
    const { dosTime, dosDate } = toDosDateTime(entry.modifiedAt ?? new Date());
    const flags = 0x0800; // UTF-8 filename bit 11

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
    localHeader.writeUInt16LE(20, 4); // Version needed to extract (2.0)
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // Extra field length

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory file header signature
    centralHeader.writeUInt16LE(20, 4); // Version made by
    centralHeader.writeUInt16LE(20, 6); // Version needed
    centralHeader.writeUInt16LE(flags, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // Extra length
    centralHeader.writeUInt16LE(0, 32); // File comment length
    centralHeader.writeUInt16LE(0, 34); // Disk number start
    centralHeader.writeUInt16LE(0, 36); // Internal file attributes
    centralHeader.writeUInt32LE(0, 38); // External file attributes
    centralHeader.writeUInt32LE(offset, 42); // Relative offset of local header

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // End of central directory signature
  eocd.writeUInt16LE(0, 4); // Number of this disk
  eocd.writeUInt16LE(0, 6); // Disk where central directory starts
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // Comment length

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

/**
 * Parses a standard PKZIP archive (Store 0 or Deflate 8) and verifies CRC-32 checksums.
 */
export function readZipArchive(archive: Buffer): ZipArchiveEntry[] {
  let eocdOffset = -1;
  for (let i = archive.length - 22; i >= 0; i--) {
    if (archive.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP archive: missing End of Central Directory');
  }

  const totalEntries = archive.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = archive.readUInt32LE(eocdOffset + 16);

  const results: ZipArchiveEntry[] = [];
  let cursor = centralDirOffset;
  for (let idx = 0; idx < totalEntries; idx++) {
    if (archive.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('Invalid ZIP archive: corrupt Central Directory entry');
    }
    const method = archive.readUInt16LE(cursor + 10);
    const expectedCrc = archive.readUInt32LE(cursor + 16);
    const compressedSize = archive.readUInt32LE(cursor + 20);
    const uncompressedSize = archive.readUInt32LE(cursor + 24);
    const nameLen = archive.readUInt16LE(cursor + 28);
    const extraLen = archive.readUInt16LE(cursor + 30);
    const commentLen = archive.readUInt16LE(cursor + 32);
    const localHeaderOffset = archive.readUInt32LE(cursor + 42);

    const name = archive
      .subarray(cursor + 46, cursor + 46 + nameLen)
      .toString('utf8');

    if (archive.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid ZIP local header for "${name}"`);
    }
    const localNameLen = archive.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = archive.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = archive.subarray(dataStart, dataStart + compressedSize);

    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(rawSlice);
    } else if (method === 8) {
      data = zlib.inflateRawSync(rawSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method: ${method}`);
    }

    if (data.length !== uncompressedSize) {
      throw new Error(`ZIP size mismatch for "${name}"`);
    }
    if (computeCrc32(data) !== expectedCrc) {
      throw new Error(`ZIP CRC-32 mismatch for "${name}"`);
    }

    results.push({
      name,
      data,
      uncompressedSize,
      compressedSize,
      crc32: expectedCrc,
    });

    cursor += 46 + nameLen + extraLen + commentLen;
  }

  return results;
}

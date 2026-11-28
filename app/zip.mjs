import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';

const ZIP_TAIL = 22;
const READ_AHEAD = 64 * 1024;
const MAX_METADATA_BYTES = 8 * 1024 * 1024;

export function withZip(input, inspect) {
  if (input instanceof Uint8Array) {
    const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
    return inspect(zipReader(bytes.length, (start, length) => bytes.subarray(start, start + length)));
  }
  if (typeof input !== 'string') throw new Error('核对输入必须是 3MF 字节或路径。');

  const fd = openSync(input, 'r');
  try {
    const size = fstatSync(fd).size;
    let cached = Buffer.alloc(0);
    let cachedStart = 0;
    return inspect(zipReader(size, (start, length) => {
      if (start >= cachedStart && start + length <= cachedStart + cached.length) {
        return cached.subarray(start - cachedStart, start - cachedStart + length);
      }
      const readLength = Math.min(size - start, Math.max(length, READ_AHEAD));
      const bytes = Buffer.allocUnsafe(readLength);
      let offset = 0;
      while (offset < readLength) {
        const read = readSync(fd, bytes, offset, readLength - offset, start + offset);
        if (!read) throw new Error('3MF 文件读取不完整。');
        offset += read;
      }
      if (readLength <= READ_AHEAD) {
        cached = bytes;
        cachedStart = start;
      }
      return bytes.subarray(0, length);
    }));
  } finally {
    closeSync(fd);
  }
}

function zipReader(length, read) {
  const tailStart = Math.max(0, length - 0xffff - ZIP_TAIL);
  const tail = read(tailStart, length - tailStart);
  let end = tail.length - ZIP_TAIL;
  while (end >= 0) {
    if (tail.readUInt32LE(end) === 0x06054b50 && end + ZIP_TAIL + tail.readUInt16LE(end + 20) === tail.length) break;
    end -= 1;
  }
  if (end < 0) throw new Error('无法读取 3MF 文件的 ZIP 目录。');

  const count = tail.readUInt16LE(end + 10);
  const size = tail.readUInt32LE(end + 12);
  let offset = tail.readUInt32LE(end + 16);
  const limit = offset + size;
  if (tail.readUInt16LE(end + 4) !== 0 || tail.readUInt16LE(end + 6) !== 0 || count === 0xffff || limit > tailStart + end) {
    throw new Error('此 3MF 使用了当前版本不支持的 ZIP 目录。');
  }

  const entries = new Map();
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > limit) throw new Error('3MF 文件目录已损坏。');
    const header = read(offset, 46);
    if (header.readUInt32LE(0) !== 0x02014b50) throw new Error('3MF 文件目录已损坏。');
    const nameLength = header.readUInt16LE(28);
    const next = offset + 46 + nameLength + header.readUInt16LE(30) + header.readUInt16LE(32);
    if (next > limit) throw new Error('3MF 文件目录已损坏。');
    const name = read(offset + 46, nameLength).toString('utf8').replace(/^\/+/, '').toLowerCase();
    entries.set(name, {
      encrypted: (header.readUInt16LE(8) & 1) !== 0,
      method: header.readUInt16LE(10),
      packed: header.readUInt32LE(20),
      unpacked: header.readUInt32LE(24),
      start: header.readUInt32LE(42),
    });
    offset = next;
  }

  function readEntry(entry) {
    if (!entry || entry.encrypted || entry.unpacked > MAX_METADATA_BYTES || entry.start + 30 > length) return null;
    const header = read(entry.start, 30);
    if (header.readUInt32LE(0) !== 0x04034b50) return null;
    const start = entry.start + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
    if (start + entry.packed > length) return null;
    if (entry.method === 0) return entry.packed === entry.unpacked ? read(start, entry.packed) : null;
    if (entry.method !== 8 || entry.packed > MAX_METADATA_BYTES + READ_AHEAD) return null;
    const stored = read(start, entry.packed);
    try {
      const result = inflateRawSync(stored, { maxOutputLength: MAX_METADATA_BYTES });
      return result.length === entry.unpacked ? result : null;
    } catch {
      return null;
    }
  }

  return { entries, readEntry };
}

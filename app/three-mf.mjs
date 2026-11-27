import { inflateRawSync } from 'node:zlib';

const ZIP_TAIL = 22;
const MAX_METADATA_BYTES = 8 * 1024 * 1024;
const PNG_START = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function inspectThreeMf(bytes) {
  const entries = readDirectory(bytes);
  if (!entries.has('[content_types].xml') || ![...entries.keys()].some((name) => /^3d\/[^/]+\.model$/.test(name))) {
    throw new Error('文件不是可识别的 3MF 模型。');
  }

  const plates = new Set();
  for (const name of entries.keys()) {
    const match = /^metadata\/(?:plate|plate_no_light)_(\d+)\.(?:json|png|gcode)$/.exec(name);
    if (match && Number(match[1]) > 0) plates.add(Number(match[1]));
  }
  const modelSettings = readEntry(bytes, entries.get('metadata/model_settings.config'));
  if (modelSettings) {
    for (const match of modelSettings.toString('utf8').matchAll(/<metadata\s+key=["']plater_id["']\s+value=["'](\d+)["']/g)) {
      if (Number(match[1]) > 0) plates.add(Number(match[1]));
    }
  }
  if (plates.size === 0) plates.add(1);

  const projectSettings = readEntry(bytes, entries.get('metadata/project_settings.config'));
  let settings;
  try {
    settings = projectSettings ? JSON.parse(projectSettings.toString('utf8').replace(/^\uFEFF/, '')) : null;
  } catch {
    settings = null;
  }
  const plateList = [...plates].sort((a, b) => a - b);
  const candidates = [
    ...plateList.map((plate) => 'metadata/plate_' + plate + '.png'),
    'auxiliaries/.thumbnails/thumbnail_3mf.png',
    'metadata/thumbnail.png',
  ];
  let thumbnail = null;
  for (const name of candidates) {
    const preview = readEntry(bytes, entries.get(name));
    if (preview?.subarray(0, 8).equals(PNG_START)) {
      thumbnail = preview;
      break;
    }
  }

  return {
    plates: plateList,
    thumbnail,
    embeddedModel: typeof settings?.printer_model === 'string' ? settings.printer_model : null,
    hasProjectSettings: !!settings && typeof settings === 'object' && !Array.isArray(settings) && Object.keys(settings).length > 0,
  };
}

function readDirectory(bytes) {
  let end = bytes.length - ZIP_TAIL;
  const begin = Math.max(0, end - 0xffff);
  while (end >= begin) {
    if (bytes.readUInt32LE(end) === 0x06054b50 && end + ZIP_TAIL + bytes.readUInt16LE(end + 20) === bytes.length) break;
    end -= 1;
  }
  if (end < begin) throw new Error('无法读取 3MF 文件的 ZIP 目录。');

  const count = bytes.readUInt16LE(end + 10);
  const size = bytes.readUInt32LE(end + 12);
  let offset = bytes.readUInt32LE(end + 16);
  if (bytes.readUInt16LE(end + 4) !== 0 || bytes.readUInt16LE(end + 6) !== 0 || count === 0xffff || offset + size > end) {
    throw new Error('此 3MF 使用了当前版本不支持的 ZIP 目录。');
  }
  const limit = offset + size;
  const entries = new Map();

  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > limit || bytes.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('3MF 文件目录已损坏。');
    }
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    const next = offset + 46 + nameLength + extraLength + commentLength;
    if (next > limit) throw new Error('3MF 文件目录已损坏。');
    const name = bytes.toString('utf8', offset + 46, offset + 46 + nameLength).replace(/^\/+/, '').toLowerCase();
    entries.set(name, {
      encrypted: (bytes.readUInt16LE(offset + 8) & 1) !== 0,
      method: bytes.readUInt16LE(offset + 10),
      packed: bytes.readUInt32LE(offset + 20),
      unpacked: bytes.readUInt32LE(offset + 24),
      start: bytes.readUInt32LE(offset + 42),
    });
    offset = next;
  }
  return entries;
}

function readEntry(bytes, entry) {
  if (!entry || entry.encrypted || entry.unpacked > MAX_METADATA_BYTES || entry.start + 30 > bytes.length) return null;
  if (bytes.readUInt32LE(entry.start) !== 0x04034b50) return null;
  const start = entry.start + 30 + bytes.readUInt16LE(entry.start + 26) + bytes.readUInt16LE(entry.start + 28);
  if (start + entry.packed > bytes.length) return null;
  const stored = bytes.subarray(start, start + entry.packed);
  if (entry.method === 0) return stored.length === entry.unpacked ? stored : null;
  if (entry.method !== 8) return null;
  try {
    const result = inflateRawSync(stored, { maxOutputLength: MAX_METADATA_BYTES });
    return result.length === entry.unpacked ? result : null;
  } catch {
    return null;
  }
}

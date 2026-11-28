import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';

const ZIP_TAIL = 22;
const MAX_METADATA_BYTES = 8 * 1024 * 1024;

// Compares the two 3MF packages. Missing machine or process settings fail.
// used_embedded_settings is not evidence that the packages match.
export function compareProjectSettings(source, sliced, options = {}) {
  const plateOption = options.plate ?? 1;
  const plate = Number(plateOption);
  const sourceInfo = readProject(asBytes(source));
  const slicedInfo = readProject(asBytes(sliced));
  const differences = [];

  if (!sourceInfo.hasSettings) differences.push({ field: 'project_settings', reason: 'missing', side: 'source' });
  if (!slicedInfo.hasSettings) differences.push({ field: 'project_settings', reason: 'missing', side: 'sliced' });
  compareValue(differences, 'printer_model', sourceInfo.printerModel, slicedInfo.printerModel);
  compareValue(differences, 'nozzle', sourceInfo.nozzle, slicedInfo.nozzle);
  compareValue(differences, 'process', sourceInfo.process, slicedInfo.process);
  if (!Number.isInteger(plate) || plate < 1) {
    differences.push({ field: 'plate', reason: 'missing', side: 'source', expected: plateOption, actual: null });
  } else {
    if (!sourceInfo.plates.has(plate)) {
      differences.push({ field: 'plate', reason: 'missing', side: 'source', expected: plate, actual: [...sourceInfo.plates] });
    }
    if (!slicedInfo.plates.has(plate)) {
      differences.push({ field: 'plate', reason: 'missing', side: 'sliced', expected: plate, actual: [...slicedInfo.plates] });
    }
  }

  if (options.expectSliceOutput && Number.isInteger(plate) && plate >= 1) {
    if (!slicedInfo.gcodePlates.has(plate)) {
      differences.push({ field: 'gcode', reason: 'missing', side: 'sliced', expected: plate });
    } else if (slicedInfo.gcodePlates.size !== 1) {
      differences.push({ field: 'gcode', reason: 'mismatch', expected: [plate], actual: [...slicedInfo.gcodePlates] });
    }
    if (!slicedInfo.thumbnails.has(plate)) {
      differences.push({ field: 'thumbnail', reason: 'missing', side: 'sliced', expected: plate });
    }
    if (!(slicedInfo.predictions.get(plate) > 0)) {
      differences.push({ field: 'estimate', reason: 'missing', side: 'sliced', expected: plate });
    }
  }

  const ok = differences.length === 0;
  return { ok, differences, ...(options.includeMaterials ? { materials: slicedInfo.materials(plate) } : {}), conclusion: ok ? '一致' : conclusionFor(differences) };
}

function compareValue(differences, field, expected, actual) {
  if (expected === null) differences.push({ field, reason: 'missing', side: 'source' });
  else if (actual === null) differences.push({ field, reason: 'missing', side: 'sliced', expected });
  else if (expected !== actual) differences.push({ field, reason: 'mismatch', expected, actual });
}

function conclusionFor(differences) {
  const labels = {
    project_settings: '项目设置', printer_model: '机型', nozzle: '喷嘴', process: '工艺', plate: '打印盘',
    gcode: '所选盘的 G-code', thumbnail: '缩略图', estimate: '预计时间',
  };
  const parts = differences.map((item) => {
    const label = labels[item.field] || item.field;
    if (item.reason === 'missing' && item.side === 'source') return '原文件缺少' + label;
    if (item.reason === 'missing') return '产物缺少' + label;
    return label + '不符';
  });
  return '不一致：' + parts.join('、');
}

function asBytes(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value === 'string') return readFileSync(value);
  throw new Error('核对输入必须是 3MF 字节或路径。');
}

function readProject(bytes) {
  const entries = readDirectory(bytes);
  const settings = readSettings(bytes, entries.get('metadata/project_settings.config'));
  const plates = new Set();
  const thumbnails = new Set();
  const gcodePlates = new Set();
  for (const [name, entry] of entries) {
    const match = /^metadata\/(?:plate|plate_no_light)_(\d+)\.(?:json|png|gcode)$/.exec(name);
    if (match && Number(match[1]) > 0) plates.add(Number(match[1]));
    const thumbnail = /^metadata\/(?:plate|plate_no_light)_(\d+)\.png$/.exec(name);
    if (thumbnail && Number(thumbnail[1]) > 0) thumbnails.add(Number(thumbnail[1]));
    const gcode = /^metadata\/plate_(\d+)\.gcode$/.exec(name);
    if (gcode && entry.unpacked > 0 && entry.packed > 0 && !entry.encrypted) gcodePlates.add(Number(gcode[1]));
  }
  collectPlateKey(bytes, entries, 'metadata/model_settings.config', 'plater_id', plates);
  collectPlateKey(bytes, entries, 'metadata/slice_info.config', 'index', plates);
  return {
    materials(plate) {
      const xml = readEntry(bytes, entries.get('metadata/slice_info.config'))?.toString('utf8') ?? '';
      const block = [...xml.matchAll(/<plate\b[^>]*>([\s\S]*?)<\/plate>/gi)]
        .map(match => match[1]).find(value => value.match(/key="index"\s+value="(\d+)"/)?.[1] === String(plate));
      const count = settings?.filament_type?.length ?? settings?.filament_settings_id?.length;
      if (!block || !Number.isInteger(count) || count < 1 || count > 256) return null;
      const used = [...block.matchAll(/<filament\s+([^>]+)>/gi)].map(match => {
        const attrs = Object.fromEntries([...match[1].matchAll(/([\w]+)="([^"]*)"/g)].map(a => [a[1], a[2]]));
        return { id: Number(attrs.id), type: attrs.type, color: attrs.color };
      });
      if (used.some(m => !Number.isInteger(m.id) || m.id < 1 || m.id > count)) return null;
      return { count, used };
    },
    hasSettings: settings !== null,
    printerModel: textSetting(settings, 'printer_model'),
    nozzle: nozzleSetting(settings),
    process: textSetting(settings, 'print_settings_id'),
    plates,
    thumbnails,
    gcodePlates,
    predictions: readPredictions(readEntry(bytes, entries.get('metadata/slice_info.config'))),
  };
}

function readPredictions(raw) {
  const predictions = new Map();
  if (!raw) return predictions;
  for (const block of raw.toString('utf8').split(/<plate\b/i).slice(1)) {
    const index = block.match(/key=["']index["']\s+value=["'](\d+)["']/);
    const prediction = block.match(/key=["']prediction["']\s+value=["'](\d+)["']/);
    if (index && prediction && Number(prediction[1]) > 0) predictions.set(Number(index[1]), Number(prediction[1]));
  }
  return predictions;
}

function collectPlateKey(bytes, entries, name, key, plates) {
  const text = readEntry(bytes, entries.get(name));
  if (!text) return;
  const pattern = new RegExp(String.raw`<metadata\s+key=["']${key}["']\s+value=["'](\d+)["']`, 'g');
  for (const match of text.toString('utf8').matchAll(pattern)) {
    if (Number(match[1]) > 0) plates.add(Number(match[1]));
  }
}

function textSetting(settings, key) {
  const value = settings?.[key];
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function nozzleSetting(settings) {
  if (!settings || typeof settings !== 'object') return null;
  if (Object.hasOwn(settings, 'nozzle_diameter')) return normalizeNozzles(settings.nozzle_diameter);
  if (Object.hasOwn(settings, 'printer_variant')) return normalizeNozzles(settings.printer_variant);
  return null;
}

function normalizeNozzles(value) {
  const values = Array.isArray(value) ? value : [value];
  if (values.length === 0) return null;
  const numbers = [];
  for (const item of values) {
    if (typeof item !== 'string' && typeof item !== 'number') return null;
    const text = String(item).trim();
    if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
    const number = Number(text);
    if (!Number.isFinite(number) || number <= 0) return null;
    numbers.push(String(number));
  }
  return numbers.join(',');
}

function readSettings(bytes, entry) {
  const raw = readEntry(bytes, entry);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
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

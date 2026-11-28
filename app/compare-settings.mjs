import { withZip } from './zip.mjs';

// Compares the two 3MF packages. Missing machine or process settings fail.
// used_embedded_settings is not evidence that the packages match.
export function compareProjectSettings(source, sliced, options = {}) {
  const plateOption = options.plate ?? 1;
  const plate = Number(plateOption);
  const sourceInfo = withZip(source, zip => readProject(zip));
  const slicedInfo = withZip(sliced, zip => readProject(zip, options.includeMaterials ? plate : null));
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
  return { ok, differences, ...(options.includeMaterials ? { materials: slicedInfo.materials } : {}), conclusion: ok ? '一致' : conclusionFor(differences) };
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

function readProject({ entries, readEntry }, materialPlate = null) {
  const settings = readSettings(readEntry(entries.get('metadata/project_settings.config')));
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
  const sliceInfo = readEntry(entries.get('metadata/slice_info.config'));
  collectPlateKey(readEntry(entries.get('metadata/model_settings.config')), 'plater_id', plates);
  collectPlateKey(sliceInfo, 'index', plates);
  return {
    materials: materialPlate === null ? null : readMaterials(sliceInfo, settings, materialPlate),
    hasSettings: settings !== null,
    printerModel: textSetting(settings, 'printer_model'),
    nozzle: nozzleSetting(settings),
    process: textSetting(settings, 'print_settings_id'),
    plates,
    thumbnails,
    gcodePlates,
    predictions: readPredictions(sliceInfo),
  };
}

function readMaterials(raw, settings, plate) {
  const xml = raw?.toString('utf8') ?? '';
  const block = [...xml.matchAll(/<plate\b[^>]*>([\s\S]*?)<\/plate>/gi)]
    .map(match => match[1]).find(value => value.match(/key=["']index["']\s+value=["'](\d+)["']/)?.[1] === String(plate));
  const declaredTypes = Array.isArray(settings?.filament_type)
    ? settings.filament_type.map(item => String(item ?? '').trim()).filter(Boolean)
    : [];
  const count = settings?.filament_type?.length ?? settings?.filament_settings_id?.length;
  if (!block || !Number.isInteger(count) || count < 1 || count > 256) {
    return declaredTypes.length ? { count: declaredTypes.length, used: [], declaredTypes } : null;
  }
  const used = [...block.matchAll(/<filament\s+([^>]+)>/gi)].map(match => {
    const attrs = Object.fromEntries([...match[1].matchAll(/([\w]+)=["']([^"']*)["']/g)].map(a => [a[1], a[2]]));
    return { id: Number(attrs.id), type: attrs.type, color: attrs.color };
  });
  if (used.some(m => !Number.isInteger(m.id) || m.id < 1 || m.id > count)) return null;
  return { count, used, ...(declaredTypes.length ? { declaredTypes } : {}) };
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

function collectPlateKey(text, key, plates) {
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

function readSettings(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

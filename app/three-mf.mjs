import { withZip } from './zip.mjs';

const PNG_START = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function inspectThreeMf(input) {
  return withZip(input, inspectProject);
}

function inspectProject({ entries, readEntry }) {
  if (!entries.has('[content_types].xml') || ![...entries.keys()].some((name) => /^3d\/[^/]+\.model$/.test(name))) {
    throw new Error('文件不是可识别的 3MF 模型。');
  }

  const plates = new Set();
  for (const name of entries.keys()) {
    const match = /^metadata\/(?:plate|plate_no_light)_(\d+)\.(?:json|png|gcode)$/.exec(name);
    if (match && Number(match[1]) > 0) plates.add(Number(match[1]));
  }
  const modelSettings = readEntry(entries.get('metadata/model_settings.config'));
  if (modelSettings) {
    for (const match of modelSettings.toString('utf8').matchAll(/<metadata\s+key=["']plater_id["']\s+value=["'](\d+)["']/g)) {
      if (Number(match[1]) > 0) plates.add(Number(match[1]));
    }
  }
  if (plates.size === 0) plates.add(1);

  const projectSettings = readEntry(entries.get('metadata/project_settings.config'));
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
    const preview = readEntry(entries.get(name));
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

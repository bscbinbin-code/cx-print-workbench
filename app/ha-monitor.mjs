const activeStates = new Set(['running', 'prepare', 'pause', 'slicing']);
const printableStates = new Set([...activeStates, 'idle', 'finish', 'failed', 'offline', 'init']);
const missingStates = new Set(['unknown', 'unavailable']);

function stateText(entity) {
  const value = typeof entity?.state === 'string' ? entity.state.trim() : '';
  return value && !missingStates.has(value.toLowerCase()) ? value : null;
}

function number(value) {
  if (value == null || !String(value).trim()) return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

export function percentage(value) {
  const amount = number(value);
  return amount !== null && amount >= 0 && amount <= 100 ? amount : null;
}

export function durationSeconds(value, unit) {
  const amount = number(value);
  const multiplier = { s: 1, min: 60, h: 3600 }[unit];
  const seconds = amount === null ? NaN : Math.round(amount * multiplier);
  return Number.isSafeInteger(seconds) && seconds >= 0 ? seconds : null;
}

function layer(entity) {
  const value = number(stateText(entity));
  return Number.isInteger(value) && value >= 0 ? value : null;
}

function temperature(entity) {
  const value = number(stateText(entity));
  const unit = entity?.attributes?.unit_of_measurement;
  return value !== null && ['°C', '°F', 'K'].includes(unit) ? { value, unit } : null;
}

function trayDetails(entity, label) {
  const attributes = entity?.attributes;
  if (!stateText(entity) || typeof attributes?.empty !== 'boolean') return { label, state: 'unavailable' };
  if (attributes.empty) return { label, state: 'empty' };
  const color = typeof attributes.color === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(attributes.color)
    ? attributes.color.slice(0, 7) : null;
  return { label, state: 'loaded', color, material: attributes.unknown === true ? null : attributes.type || null };
}

function readPrinter(binding, lookup) {
  const mode = stateText(lookup(binding?.connection))?.toLowerCase();
  if (!binding?.connection) return { status: 'missing_mode' };
  if (!mode) return { status: 'unavailable' };
  if (mode !== 'local') return { status: 'no_local' };
  if (binding.online) {
    const online = stateText(lookup(binding.online));
    if (online !== 'on') return { status: online === 'off' ? 'offline' : 'unavailable' };
  }
  const reported = stateText(lookup(binding.status))?.toLowerCase();
  const status = printableStates.has(reported) ? reported : 'unavailable';
  if (status === 'unavailable' || status === 'offline') return { status };
  const running = activeStates.has(status);
  const remaining = lookup(binding.remaining);
  const trays = Array.isArray(binding.trays) ? binding.trays : [];
  return {
    status,
    task: running ? stateText(lookup(binding.task)) : null,
    progress: running ? percentage(stateText(lookup(binding.progress))) : null,
    remainingSeconds: running ? durationSeconds(stateText(remaining), remaining?.attributes?.unit_of_measurement) : null,
    currentLayer: running ? layer(lookup(binding.currentLayer)) : null,
    totalLayers: running ? layer(lookup(binding.totalLayers)) : null,
    nozzle: temperature(lookup(binding.nozzle)),
    bed: temperature(lookup(binding.bed)),
    printError: stateText(lookup(binding.printError)) === 'on',
    trays: trays.map((tray, index) => trayDetails(lookup(tray?.entity), tray?.label || String(index + 1))),
  };
}

export async function readMonitor(env = process.env, request = fetch) {
  if (!env.HA_URL || !env.HA_TOKEN || !env.HA_PRINT_STATUS) {
    return { message: '尚未配置 Home Assistant', states: {}, details: {} };
  }
  let mapping;
  try {
    mapping = JSON.parse(env.HA_PRINT_STATUS);
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) throw new Error();
  } catch {
    return { message: '请检查 HA_PRINT_STATUS 的设备与实体映射', states: {}, details: {} };
  }

  try {
    const response = await request(new URL('/api/states', env.HA_URL), {
      headers: { Authorization: 'Bearer ' + env.HA_TOKEN },
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return { message: 'Home Assistant 状态读取失败（HTTP ' + response.status + '）', states: {}, details: {} };
    }
    const entities = await response.json();
    const byId = new Map(entities.map(entity => [entity.entity_id, entity]));
    const lookup = id => typeof id === 'string' && /^(sensor|binary_sensor)\.[a-z0-9_]+$/.test(id) ? byId.get(id) : null;
    const details = Object.entries(mapping).map(([id, binding]) => [id, readPrinter(binding, lookup)]);
    return {
      message: '',
      states: Object.fromEntries(details.map(([id, data]) => [id, data.status])),
      details: Object.fromEntries(details),
    };
  } catch {
    return { message: 'Home Assistant 状态暂时不可用', states: {}, details: {} };
  }
}

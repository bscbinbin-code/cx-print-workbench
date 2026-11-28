import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname, resolve } from 'node:path';
import { createLanTransport } from './lan-transport.mjs';
import { cameraTransport, captureLanCamera } from './lan-camera.mjs';

// Field mapping and packed temperature/HMS layouts follow ha-bambulab pybambu.
// See docs/third-party.md for attribution.
const validStates = new Set(['idle', 'running', 'pause', 'prepare', 'finish', 'failed', 'slicing', 'cancelled']);
const activeStates = new Set(['running', 'pause', 'prepare', 'slicing']);
const frameAgeMs = 8000;

function numeric(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

function field(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function hex(value) {
  const number = numeric(value);
  return Number.isInteger(number) && number > 0 && number <= 0xffffffff
    ? number.toString(16).toUpperCase().padStart(8, '0') : null;
}

function mergeStatus(previous, report) {
  const next = { ...previous };
  for (const [key, value] of Object.entries(report)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) continue;
    next[key] = value && typeof value === 'object' && !Array.isArray(value)
      ? mergeStatus(Object.hasOwn(previous, key) && previous[key] && typeof previous[key] === 'object' ? previous[key] : {}, value)
      : value;
  }
  return next;
}

function temperatures(data) {
  const temp = (legacy, packed) => {
    const encoded = numeric(packed);
    const value = encoded === null ? numeric(legacy) : encoded & 0xffff;
    return value === null ? null : { value, unit: '°C' };
  };
  const modules = data.device ?? {};
  const nozzles = (Array.isArray(modules.extruder?.info) ? modules.extruder.info : [])
    .filter(extruder => extruder?.id === 0 || extruder?.id === 1)
    .map(extruder => ({ id: extruder.id, temperature: temp(null, extruder.temp) }));
  const activeNozzle = numeric(modules.extruder?.state);
  return {
    nozzle: temp(data.nozzle_temper) ?? nozzles.find(item => item.id === (activeNozzle === null ? -1 : (activeNozzle >> 4) & 0xf))?.temperature ?? null,
    bed: temp(data.bed_temper, modules.bed?.temp),
    chamber: temp(data.chamber_temper, modules.ctc?.info?.temp),
    nozzles,
  };
}

function slots(data) {
  const units = Array.isArray(data.ams?.ams) ? data.ams.ams : [];
  const trays = units.flatMap(unit => (Array.isArray(unit?.tray) ? unit.tray : []).map((tray, index) => {
    const material = field(tray?.tray_type);
    const color = /^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(tray?.tray_color ?? '') ? '#' + tray.tray_color.slice(0, 6) : null;
    const hasSpool = material !== null || Boolean(tray?.tray_info_idx);
    return {
      label: 'AMS ' + (unit.id ?? '?') + ' · ' + (numeric(tray?.id) === null ? index + 1 : Number(tray.id) + 1),
      state: hasSpool ? 'loaded' : 'unavailable',
      material,
      color: hasSpool ? color : null,
      remainingPercent: hasSpool && numeric(tray?.remain) >= 0 ? numeric(tray?.remain) : null,
    };
  }));
  const external = (Array.isArray(data.vir_slot) ? data.vir_slot : data.vt_tray ? [data.vt_tray] : []);
  external.forEach((tray, index) => {
    const material = field(tray?.tray_type);
    if (!material) return;
    const color = /^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(tray.tray_color ?? '') ? '#' + tray.tray_color.slice(0, 6) : null;
    trays.push({ label: external.length > 1 ? '外置 ' + (index + 1) : '外置', state: 'loaded', material, color });
  });
  return trays;
}

function formatReport(data, observedAt) {
  const reported = data.gcode_state?.toString().toLowerCase();
  const status = validStates.has(reported) ? reported : 'unknown';
  const active = activeStates.has(status);
  const materialStage = numeric(data.stg_cur);
  const codes = (Array.isArray(data.hms) ? data.hms : []).flatMap(entry => {
    const attr = hex(entry?.attr);
    const code = hex(entry?.code);
    if (!attr || !code || attr + code === '0C0003000000000B') return [];
    return [{
      code: attr.slice(0, 4) + '_' + attr.slice(4) + '_' + code.slice(0, 4) + '_' + code.slice(4),
      source: attr.startsWith('07') ? 'ams' : 'hms',
    }];
  });
  const error = hex(data.print_error);
  if (error) codes.push({ code: error.slice(0, 4) + '_' + error.slice(4), source: 'print' });
  const percent = status === 'finish' || active ? numeric(data.mc_percent) : null;
  const remaining = active ? numeric(data.mc_remaining_time) : null;
  const taskId = [data.subtask_id, data.task_id].map(value => field(String(value ?? ''))).find(value => value && value !== '0') ?? null;
  return {
    status,
    online: true,
    observedAt,
    task: active ? field(data.subtask_name) ?? field(data.gcode_file) : null,
    taskName: field(data.subtask_name),
    file: field(data.gcode_file),
    taskId,
    progress: percent !== null && percent >= 0 && percent <= 100 ? percent : null,
    remainingSeconds: remaining !== null && remaining >= 0 ? Math.round(remaining * 60) : null,
    currentLayer: active ? numeric(data.layer_num) : null,
    totalLayers: active ? numeric(data.total_layer_num) : null,
    ...temperatures(data),
    trays: slots(data),
    fans: {
      part: numeric(data.cooling_fan_speed),
      aux: numeric(data.big_fan1_speed),
      chamber: numeric(data.big_fan2_speed),
      heatbreak: numeric(data.heatbreak_fan_speed),
      unit: 'printer_level',
    },
    stage: materialStage,
    errors: codes,
    printError: codes.length > 0,
  };
}

function config(env) {
  if (!env.CXPRINT_LAN_DEVICES) return { targets: {}, message: '尚未配置局域网监控设备' };
  try {
    const raw = JSON.parse(env.CXPRINT_LAN_DEVICES);
    if (!raw || Array.isArray(raw) || typeof raw !== 'object') throw new Error();
    const targets = Object.fromEntries(Object.entries(raw).map(([id, target]) => {
      if (!/^[\w-]+$/.test(id) || !isIP(target.host) || !/^[A-Z0-9]{6,32}$/i.test(target.serial)
          || !/^[!-~]{1,64}$/.test(target.accessCode) || typeof target.accessCode !== 'string') throw new Error();
      return [id, { host: target.host, serial: target.serial, accessCode: target.accessCode, camera: target.camera !== false }];
    }));
    if (new Set(Object.values(targets).map(target => target.serial.toUpperCase())).size !== Object.keys(targets).length) {
      return { targets: {}, message: '多个工作台 ID 指向同一打印机序列号' };
    }
    const caPath = env.CXPRINT_LAN_CA || (env.CXPRINT_SLICER
      ? resolve(dirname(env.CXPRINT_SLICER), 'resources', 'cert', 'printer.cer') : null);
    const ca = caPath && readFileSync(caPath);
    if (!ca) return { targets: {}, message: '请配置局域网监控的打印机信任证书' };
    return { targets, ca, caPath, ffmpegPath: env.CXPRINT_CAMERA_FFMPEG, message: '' };
  } catch {
    return { targets: {}, message: '无法读取局域网监控配置或打印机信任证书' };
  }
}

export function createLanMonitor({ env = process.env, transportFactory = createLanTransport, captureFrame = captureLanCamera, onObservation = () => {} } = {}) {
  const options = config(env);
  const records = new Map();
  const events = [];
  let sequence = 0;

  function emit(id, type, detail) {
    const { taskId, taskName, observedAt } = detail;
    events.push({ id: ++sequence, printerId: id, type, observedAt, taskId, taskName, errors: detail.errors ?? [] });
    if (events.length > 250) events.shift();
  }

  const transport = transportFactory({
    ca: options.ca,
    onReport(id, report) {
      const record = records.get(id);
      if (!record) return;
      const previous = record.detail;
      const newTask = (field(String(report.subtask_id ?? report.task_id ?? '')) ?? '0');
      const previousTask = previous?.taskId;
      if (newTask !== '0' && previousTask && newTask !== previousTask) {
        for (const key of ['subtask_name', 'gcode_file', 'mc_percent', 'mc_remaining_time', 'layer_num', 'total_layer_num']) {
          delete record.raw[key];
        }
      }
      record.raw = mergeStatus(record.raw, report);
      const detail = record.detail = formatReport(record.raw, new Date().toISOString());
      if (previous?.online && previous.status !== 'unknown') {
        const changedTask = previousTask && detail.taskId && previousTask !== detail.taskId;
        if (detail.status === 'running' && (!['running', 'pause'].includes(previous.status) || changedTask)) {
          emit(id, 'print_started', detail);
        }
        const terminal = { finish: 'print_finished', failed: 'print_failed', cancelled: 'print_cancelled' }[detail.status];
        if (terminal && activeStates.has(previous.status) && !changedTask) emit(id, terminal, detail);
      }
      if (detail.errors.length && JSON.stringify(previous?.errors) !== JSON.stringify(detail.errors)) {
        emit(id, detail.errors.some(error => error.source === 'ams') ? 'filament_alert' : 'printer_error', detail);
      }
      onObservation(id, detail);
    },
    onConnection(id, connection, reason) {
      const record = records.get(id);
      if (!record || connection === 'online') return;
      const wasOnline = record.detail.online;
      record.raw = {};
      record.detail = { status: connection === 'offline' ? 'offline' : 'unavailable', online: false, observedAt: new Date().toISOString(), ...(reason ? { reason } : {}) };
      if (connection === 'offline' && wasOnline) emit(id, 'device_offline', record.detail);
      onObservation(id, record.detail);
    },
  });

  function register(printers) {
    for (const printer of printers) {
      if (!Object.hasOwn(options.targets, printer.id)) continue;
      const existing = records.get(printer.id);
      if (existing) {
        existing.target.model = printer.model;
        continue;
      }
      const target = { ...options.targets[printer.id], model: printer.model };
      records.set(printer.id, { target, raw: {}, detail: { status: 'unavailable', online: false } });
      transport.attach(printer.id, target);
    }
  }

  function dashboard(printers) {
    register(printers);
    const details = Object.fromEntries(printers.map(p => [p.id, records.get(p.id)?.detail ?? { status: 'unconfigured', online: false }]));
    return {
      message: options.message,
      states: Object.fromEntries(Object.entries(details).map(([id, detail]) => [id, detail.status])),
      details,
      printers: printers.map(({ id, name, model }) => ({
        id, name, model, hasCamera: Boolean(records.get(id)?.target.camera && cameraTransport(String(model ?? ''))),
      })),
    };
  }

  return {
    register,
    dashboard,
    events(after = 0) { return events.filter(event => event.id > after); },
    async capture(id) {
      const target = records.get(id)?.target;
      if (!target?.camera) return null;
      const frame = await captureFrame(target, options);
      if (!frame) return null;
      const age = Date.now() - Date.parse(frame.capturedAt);
      return age >= 0 && age <= frameAgeMs ? frame : null;
    },
    close() { transport.close(); },
  };
}

import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname, resolve } from 'node:path';
import { createLanTransport, probeLanMqtt } from './lan-transport.mjs';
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

const stageLabels = {
  0: '打印中',
  1: '自动调平',
  2: '热床预热',
  3: '振动补偿校准',
  4: '更换耗材',
  5: 'M400 暂停',
  6: '耗材用尽暂停',
  7: '加热喷嘴',
  8: '流量动态校准',
  9: '扫描打印面',
  10: '首层检测',
  11: '识别打印板',
  12: '校准激光雷达',
  13: '归零中',
  14: '清理喷嘴',
  15: '挤出机校准',
  17: '热床回零',
  20: '散热降温',
  22: '耗材回抽',
  24: '冷却等待',
  255: '空闲',
};

const speedLabels = { 1: '静音', 2: '标准', 3: '运动', 4: '狂暴' };

function describeErrorCode(code, source) {
  if (source === 'ams' || code.startsWith('07')) {
    if (code.startsWith('0700_0100')) return 'AMS 槽位进退料或通信异常';
    if (code.startsWith('0700_2000') || code.startsWith('0700_4000')) return 'AMS 耗材耗尽或切刀异常';
    return 'AMS 供料系统告警';
  }
  if (code.startsWith('0300')) return '热床/运动或自动调平异常';
  if (code.startsWith('0500')) return '设备通信或相机异常';
  if (code.startsWith('0C00')) return '检测/激光雷达或前盖异常';
  if (source === 'print') return '打印任务异常中断';
  return '打印机 HMS 告警';
}

function normalizeColor(raw) {
  return /^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(raw ?? '') ? '#' + raw.slice(0, 6).toUpperCase() : null;
}

function fanPercent(level) {
  const value = numeric(level);
  if (value === null || value < 0) return null;
  if (value <= 15) return Math.round((value / 15) * 100);
  return Math.min(100, Math.round(value));
}

function temperatures(data) {
  const temp = (legacy, legacyTarget, packed) => {
    const encoded = numeric(packed);
    const value = encoded === null ? numeric(legacy) : encoded & 0xffff;
    const packedTarget = encoded === null ? null : (encoded >> 16) & 0xffff;
    const target = numeric(legacyTarget) ?? (packedTarget !== null && packedTarget > 0 ? packedTarget : null);
    if (value === null && target === null) return null;
    return { value, ...(target !== null ? { target } : {}), unit: '°C' };
  };
  const modules = data.device ?? {};
  const activeNozzleRaw = numeric(modules.extruder?.state);
  const activeNozzleId = activeNozzleRaw === null ? -1 : (activeNozzleRaw >> 4) & 0xf;
  const nozzles = (Array.isArray(modules.extruder?.info) ? modules.extruder.info : [])
    .filter(extruder => extruder?.id === 0 || extruder?.id === 1)
    .map(extruder => ({
      id: extruder.id,
      active: extruder.id === activeNozzleId,
      temperature: temp(null, null, extruder.temp),
    }));
  const activeNozzleTemp = nozzles.find(item => item.active)?.temperature ?? null;
  return {
    nozzle: temp(data.nozzle_temper, data.nozzle_target_temper) ?? activeNozzleTemp,
    bed: temp(data.bed_temper, data.bed_target_temper, modules.bed?.temp),
    chamber: temp(data.chamber_temper, data.chamber_target_temper, modules.ctc?.info?.temp),
    nozzles,
  };
}

function slots(data) {
  const trayNowRaw = field(String(data.ams?.tray_now ?? ''));
  const trayNowNum = trayNowRaw !== null && /^\d+$/.test(trayNowRaw) ? Number(trayNowRaw) : null;
  const units = Array.isArray(data.ams?.ams) ? data.ams.ams : [];
  const amsUnits = [];
  const trays = [];

  units.forEach((unit, unitIndex) => {
    const unitId = numeric(unit?.id) ?? unitIndex;
    const unitTrays = (Array.isArray(unit?.tray) ? unit.tray : []).map((tray, index) => {
      const trayIdx = numeric(tray?.id) ?? index;
      const material = field(tray?.tray_type);
      const color = normalizeColor(tray?.tray_color);
      const hasSpool = material !== null || Boolean(tray?.tray_info_idx);
      const globalSlot = unitId * 4 + trayIdx;
      const item = {
        label: 'AMS ' + (unit.id ?? '?') + ' · ' + (trayIdx + 1),
        unitId,
        trayIndex: trayIdx,
        state: hasSpool ? 'loaded' : 'empty',
        active: trayNowNum !== null && trayNowNum < 254 && trayNowNum === globalSlot,
        material,
        color: hasSpool ? color : null,
        remainingPercent: hasSpool && numeric(tray?.remain) >= 0 ? numeric(tray?.remain) : null,
      };
      trays.push(item);
      return item;
    });
    amsUnits.push({
      id: unitId,
      humidity: numeric(unit?.humidity),
      humidityRaw: numeric(unit?.humidity_raw),
      temp: numeric(unit?.temp),
      trays: unitTrays,
    });
  });

  const external = (Array.isArray(data.vir_slot) ? data.vir_slot : data.vt_tray ? [data.vt_tray] : []);
  const externalTrays = [];
  external.forEach((tray, index) => {
    const material = field(tray?.tray_type);
    if (!material) return;
    const color = normalizeColor(tray.tray_color);
    const item = {
      label: external.length > 1 ? '外置 ' + (index + 1) : '外置',
      state: 'loaded',
      active: trayNowNum === 254,
      material,
      color,
      remainingPercent: numeric(tray?.remain) >= 0 ? numeric(tray?.remain) : null,
    };
    trays.push(item);
    externalTrays.push(item);
  });
  return { trays, amsUnits, externalTrays };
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
    const formatted = attr.slice(0, 4) + '_' + attr.slice(4) + '_' + code.slice(0, 4) + '_' + code.slice(4);
    const source = attr.startsWith('07') ? 'ams' : 'hms';
    return [{ code: formatted, source, description: describeErrorCode(formatted, source) }];
  });
  const error = hex(data.print_error);
  if (error) {
    const formatted = error.slice(0, 4) + '_' + error.slice(4);
    codes.push({ code: formatted, source: 'print', description: describeErrorCode(formatted, 'print') });
  }
  const percent = status === 'finish' || active ? numeric(data.mc_percent) : null;
  const remaining = active ? numeric(data.mc_remaining_time) : null;
  const taskId = [data.subtask_id, data.task_id].map(value => field(String(value ?? ''))).find(value => value && value !== '0') ?? null;
  const slotInfo = slots(data);
  const speedLevel = numeric(data.spd_lvl);
  const speedPercent = numeric(data.spd_mag);
  const chamberLight = Array.isArray(data.lights_report)
    ? data.lights_report.find(item => item?.node === 'chamber_light')?.mode ?? null
    : null;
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
    trays: slotInfo.trays,
    amsUnits: slotInfo.amsUnits,
    externalTrays: slotInfo.externalTrays,
    fans: {
      part: numeric(data.cooling_fan_speed),
      aux: numeric(data.big_fan1_speed),
      chamber: numeric(data.big_fan2_speed),
      heatbreak: numeric(data.heatbreak_fan_speed),
      partPercent: fanPercent(data.cooling_fan_speed),
      auxPercent: fanPercent(data.big_fan1_speed),
      chamberPercent: fanPercent(data.big_fan2_speed),
      heatbreakPercent: fanPercent(data.heatbreak_fan_speed),
      unit: 'printer_level',
    },
    speed: speedLevel !== null || speedPercent !== null
      ? { level: speedLevel, percent: speedPercent, label: speedLabels[speedLevel] ?? null }
      : null,
    chamberLight,
    wifiSignal: field(data.wifi_signal),
    stage: materialStage,
    stageLabel: materialStage !== null ? (stageLabels[materialStage] ?? null) : null,
    errors: codes,
    printError: codes.length > 0,
  };
}

export function inspectLanConfig(env = process.env, storedTargets = {}) {
  let envRaw = {};
  let envError = '';
  if (env.CXPRINT_LAN_DEVICES) {
    try {
      const parsed = JSON.parse(env.CXPRINT_LAN_DEVICES);
      if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') {
        envError = '局域网监控配置 CXPRINT_LAN_DEVICES 必须为 JSON 对象。';
      } else {
        envRaw = parsed;
      }
    } catch {
      envError = '局域网监控配置 CXPRINT_LAN_DEVICES 不是有效的 JSON。';
    }
  }
  const stored = storedTargets && typeof storedTargets === 'object' && !Array.isArray(storedTargets) ? storedTargets : {};
  const merged = { ...stored, ...envRaw };
  const envShadowedIds = Object.keys(stored).filter(id => Object.hasOwn(envRaw, id));
  if (Object.keys(merged).length === 0) {
    return {
      targets: {},
      deviceErrors: {},
      envShadowedIds: [],
      ffmpegPath: env.CXPRINT_CAMERA_FFMPEG || 'ffmpeg',
      message: envError || '尚未配置局域网监控设备',
    };
  }
  const targets = {};
  const deviceErrors = {};
  const seenSerials = new Map();
  for (const [id, target] of Object.entries(merged)) {
    if (!/^[\w-]+$/.test(id)) {
      deviceErrors[id] = '局域网监控配置包含无效的工作台设备 ID。';
      continue;
    }
    if (!target || typeof target !== 'object' || Array.isArray(target)) {
      deviceErrors[id] = `设备「${id}」的监控配置格式无效。`;
      continue;
    }
    if (!isIP(target.host ?? '')) {
      deviceErrors[id] = `设备「${id}」的局域网 IP 地址格式无效。`;
      continue;
    }
    if (!/^[A-Z0-9]{6,32}$/i.test(target.serial ?? '')) {
      deviceErrors[id] = `设备「${id}」的序列号格式无效。`;
      continue;
    }
    if (typeof target.accessCode !== 'string' || !/^[!-~]{1,64}$/.test(target.accessCode)) {
      deviceErrors[id] = `设备「${id}」的 LAN 访问码缺失或格式无效。`;
      continue;
    }
    const upperSerial = target.serial.toUpperCase();
    if (seenSerials.has(upperSerial)) {
      deviceErrors[id] = '多个工作台 ID 指向同一打印机序列号';
      continue;
    }
    seenSerials.set(upperSerial, id);
    targets[id] = { host: target.host, serial: target.serial, accessCode: target.accessCode, camera: target.camera !== false };
  }
  const caPath = env.CXPRINT_LAN_CA || (env.CXPRINT_SLICER
    ? resolve(dirname(env.CXPRINT_SLICER), 'resources', 'cert', 'printer.cer') : null);
  let ca = null;
  let caError = '';
  if (!caPath) {
    caError = '请配置局域网监控的打印机信任证书 CXPRINT_LAN_CA。';
  } else {
    try {
      const bytes = readFileSync(caPath);
      if (!bytes.length) {
        caError = '局域网监控信任证书文件为空，请检查 CXPRINT_LAN_CA。';
      } else if (bytes[0] === 0x30 && !bytes.includes('BEGIN CERTIFICATE')) {
        caError = '局域网监控信任证书须为 PEM 格式（包含 BEGIN CERTIFICATE），当前文件疑似 DER 二进制格式。';
      } else {
        ca = bytes;
      }
    } catch {
      caError = '无法读取局域网监控信任证书文件，请检查 CXPRINT_LAN_CA 路径。';
    }
  }
  const firstDeviceError = Object.values(deviceErrors)[0] ?? '';
  const topMessage = envError || (Object.keys(targets).length === 0 ? firstDeviceError || caError : caError);
  return {
    targets: ca ? targets : {},
    deviceErrors,
    envShadowedIds,
    ca,
    caPath,
    ffmpegPath: env.CXPRINT_CAMERA_FFMPEG || 'ffmpeg',
    message: topMessage,
  };
}

function config(env, storedTargets) {
  return inspectLanConfig(env, storedTargets);
}

const probeReasonMessages = {
  mqtt_access_denied: 'LAN 访问码或认证被拒绝，请核对设备屏幕上的 LAN 访问码。',
  mqtt_tls_failed: 'TLS 证书或序列号校验失败，请核对序列号与 CA 证书。',
  mqtt_connection_refused: '8883 端口拒绝连接，请确认打印机已开启局域网模式且 IP 正确。',
  mqtt_timeout: '连接打印机超时，请确认与打印机处于同一局域网并检查设备地址。',
  mqtt_unreachable: '局域网不可达，请核对打印机 IP 地址。',
  mqtt_subscription_failed: 'MQTT 状态订阅被拒绝，请核对设备序列号。',
  mqtt_unavailable: '局域网 MQTT 连接暂不可用。',
};

export function createLanMonitor({ env = process.env, storedTargets = {}, transportFactory = createLanTransport, captureFrame = captureLanCamera, probeMqtt = probeLanMqtt, onObservation = () => {}, onEvent = () => {} } = {}) {
  let options = config(env, storedTargets);
  const records = new Map();
  const events = [];
  let sequence = 0;

  function emit(id, type, detail) {
    const { taskId, taskName, observedAt } = detail;
    const entry = { id: ++sequence, printerId: id, type, observedAt, taskId, taskName, errors: detail.errors ?? [] };
    events.push(entry);
    if (events.length > 250) events.shift();
    onEvent(entry);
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

  function sameTarget(left, right) {
    const sameCa = left.ca === right.ca || (Buffer.isBuffer(left.ca) && Buffer.isBuffer(right.ca) && left.ca.equals(right.ca));
    return left.host === right.host && left.serial === right.serial
      && left.accessCode === right.accessCode && left.camera === right.camera && sameCa;
  }

  function register(printers) {
    const activeIds = new Set();
    for (const printer of printers) {
      if (!Object.hasOwn(options.targets, printer.id)) continue;
      activeIds.add(printer.id);
      const nextTarget = { ...options.targets[printer.id], ca: options.ca, model: printer.model };
      const existing = records.get(printer.id);
      if (existing) {
        const changed = !sameTarget(existing.target, nextTarget);
        existing.target = nextTarget;
        if (changed) {
          existing.raw = {};
          existing.detail = { status: 'unavailable', online: false };
          if (typeof transport.replace === 'function') transport.replace(printer.id, nextTarget);
        }
        continue;
      }
      records.set(printer.id, { target: nextTarget, raw: {}, detail: { status: 'unavailable', online: false } });
      transport.attach(printer.id, nextTarget);
    }
    for (const id of [...records.keys()]) {
      if (!activeIds.has(id)) {
        records.delete(id);
        if (typeof transport.detach === 'function') transport.detach(id);
      }
    }
  }

  function reloadTargets(nextStoredTargets = {}, printers = []) {
    options = config(env, nextStoredTargets);
    register(printers);
    return { message: options.message, configuredIds: Object.keys(options.targets), envShadowedIds: options.envShadowedIds ?? [] };
  }

  function dashboard(printers) {
    register(printers);
    const details = Object.fromEntries(printers.map(p => {
      const liveDetail = records.get(p.id)?.detail;
      if (liveDetail) return [p.id, liveDetail];
      const invalidMessage = options.deviceErrors?.[p.id];
      if (invalidMessage) {
        return [p.id, { status: 'invalid_config', online: false, reason: 'config_invalid', message: invalidMessage }];
      }
      return [p.id, { status: 'unconfigured', online: false }];
    }));
    return {
      message: options.message,
      states: Object.fromEntries(Object.entries(details).map(([id, detail]) => [id, detail.status])),
      details,
      printers: printers.map(({ id, name, model }) => ({
        id, name, model, hasCamera: Boolean(records.get(id)?.target.camera && cameraTransport(String(model ?? ''))),
      })),
    };
  }

  async function testPrinter(printer) {
    const invalidMessage = options.deviceErrors?.[printer.id];
    if (invalidMessage) {
      return { ok: false, message: invalidMessage };
    }
    const nextTarget = options.targets[printer.id];
    if (!nextTarget) {
      return { ok: false, message: options.message || '该打印机尚未配置局域网监控参数。' };
    }
    const target = { ...nextTarget, model: printer.model };
    const mqtt = await probeMqtt({ ...target, ca: options.ca });
    const envShadowed = (options.envShadowedIds ?? []).includes(printer.id);
    const mqttSummary = mqtt.ok
      ? { ok: true, state: mqtt.state, latencyMs: mqtt.latencyMs, message: `MQTTS 连接成功（状态：${mqtt.state}，耗时 ${mqtt.latencyMs} ms）。` }
      : { ok: false, reason: mqtt.reason, latencyMs: mqtt.latencyMs, message: mqtt.message || probeReasonMessages[mqtt.reason] || 'MQTTS 连接失败。' };

    let camera = { ok: false, skipped: true, message: '已关闭相机监控或该机型不支持已知相机协议。' };
    if (target.camera && cameraTransport(String(printer.model ?? ''))) {
      try {
        const frame = await captureFrame(target, options);
        camera = frame
          ? { ok: true, capturedAt: frame.capturedAt, bytes: frame.bytes.length, message: `相机取帧成功（${frame.bytes.length} 字节）。` }
          : { ok: false, message: '未收到有效相机画面。' };
      } catch (error) {
        camera = { ok: false, code: error.code ?? null, message: error.message || '相机取帧失败。' };
      }
    }
    return {
      ok: mqttSummary.ok && (camera.skipped || camera.ok),
      envShadowed,
      mqtt: mqttSummary,
      camera,
    };
  }

  return {
    register,
    reloadTargets,
    testPrinter,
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

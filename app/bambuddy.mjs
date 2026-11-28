import { openAsBlob } from 'node:fs';

const modelAliases = {
  BLP001: 'X1C', BLP002: 'X1', C13: 'X1E', C11: 'P1P', C12: 'P1S',
  N1: 'A1MINI', N2S: 'A1', A04: 'A1MINI', A11: 'A1', A12: 'A1MINI',
  N7: 'P2S', N6: 'X2D', N9: 'A2L', N10: 'H3C', O1D: 'H2D',
  O1E: 'H2DPRO', O2D: 'H2DPRO', O1S: 'H2S', O1C: 'H2C', O1C2: 'H2C',
  X1CARBON: 'X1C', A1M: 'A1MINI',
};

const knownModels = new Set([
  'X1', 'X1C', 'X1E', 'X2D', 'P1P', 'P1S', 'P2S', 'A1', 'A1MINI', 'A2L',
  'H2D', 'H2DPRO', 'H2S', 'H2C', 'H3C',
]);

const presetSources = ['local', 'standard', 'cloud', 'orca_cloud'];

// Same-family models that share kinematics and build volume. A project sliced
// for one can still be printed on the other, but the machine profile differs
// (auxiliary/chamber fans, enclosure), so callers must warn instead of treating
// the file as prepared for the target machine.
const compatibleModelGroups = [['P1P', 'P1S']];

export function modelsCompatible(left, right) {
  return compatibleModelGroups.some((group) => group.includes(left) && group.includes(right));
}

function adapterError(message, statusCode, uncertain = false) {
  return Object.assign(new Error(message), { statusCode, uncertain });
}

function positiveId(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !/^[1-9]\d*$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function requiredId(value) {
  const id = positiveId(value);
  if (!id) throw adapterError('Bambuddy 标识或盘号无效。', 400);
  return id;
}

export function knownModel(name) {
  if (typeof name !== 'string') return null;
  const identifier = name.trim().replace(/^Bambu Lab\s+/i, '')
    .split(/\s+(?:\d+\.\d+|nozzle\b)/i)[0]
    .replace(/[^a-z0-9]/gi, '').toUpperCase();
  const model = modelAliases[identifier] || identifier;
  return knownModels.has(model) ? model : null;
}

function expectedDiameter(value) {
  const diameter = Number.parseFloat(value);
  return Number.isFinite(diameter) && diameter > 0 ? diameter : null;
}

function nozzleFromName(value) {
  const valuePart = typeof value === 'string' && value.match(/\b(\d+\.\d+)\s*(?:mm\s*)?nozzle\b/i)?.[1];
  return valuePart ? expectedDiameter(valuePart) : null;
}

function printerState(status) {
  if (status?.connected === false) return 'offline';
  if (status?.connected !== true) return 'unknown';
  const state = String(status.state || '').toUpperCase();
  if (state === 'RUNNING' || state === 'PRINTING') return 'printing';
  if (state === 'PAUSE' || state === 'PAUSED') return 'paused';
  if (status.awaiting_plate_clear || status.developer_mode === false ||
      ['PREPARE', 'SLICING', 'INIT', 'FAILED'].includes(state)) return 'busy';
  return ['IDLE', 'FINISH'].includes(state) ? 'idle' : 'unknown';
}

function printerView(row, status) {
  const state = row.is_active === false ? 'offline' : printerState(status);
  return {
    id: String(requiredId(row.id)),
    name: row.name,
    model: row.model || '',
    state,
    ipAddress: row.ip_address || '',
    serialNumber: row.serial_number || '',
  };
}

function upstreamMessage(payload) {
  const detail = payload?.detail;
  const candidate = typeof detail === 'string' ? detail
    : typeof detail?.message === 'string' ? detail.message
      : typeof payload?.message === 'string' ? payload.message : '';
  return candidate.slice(0, 300).replace(/[\u0000-\u001f]/g, ' ');
}

function validateTarget(file, model, embeddedPrinter, label) {
  const findings = [
    knownModel(file.sliced_for_model),
    knownModel(file.metadata?.sliced_for_model),
    knownModel(embeddedPrinter),
  ].filter(Boolean);
  if (!model) throw adapterError('Bambuddy 未识别目标打印机型号，请先配置设备型号。', 409);
  if (!findings.length) throw adapterError('无法核对' + label + '的机型，请在 Bambu Studio 中保存对应设备的完整 3MF 项目。', 409);
  if (findings.some((found) => found !== model && !modelsCompatible(found, model))) {
    throw adapterError(label + '的机型与目标打印机不匹配，请检查文件关联。', 409);
  }
}

function printDefaults(settings) {
  const defaults = {};
  for (const key of ['bed_levelling', 'flow_cali', 'nozzle_offset_cali']) {
    const value = settings['default_' + key];
    if (['on', 'off', 'auto'].includes(value)) defaults[key] = value;
  }
  for (const key of ['vibration_cali', 'layer_inspect', 'timelapse']) {
    const value = settings['default_' + key];
    if (typeof value === 'boolean') defaults[key] = value;
  }
  return defaults;
}

function findPreset(presets, slot, exact, compatible, configured) {
  if (configured !== undefined) {
    if (!presetSources.includes(configured?.source) || typeof configured?.id !== 'string' || !configured.id.trim()) {
      throw adapterError('切片预设引用无效，请检查 Bambuddy 连接配置。', 500);
    }
    return { source: configured.source, id: configured.id.trim() };
  }
  const options = presetSources.flatMap((source) => {
    const rows = presets?.[source]?.[slot];
    return (Array.isArray(rows) ? rows : []).map((row) => ({ ...row, source }));
  }).filter((row) => typeof row.id === 'string' && row.id);
  const matching = options.filter(compatible);
  const exactName = exact?.trim().toLowerCase();
  const result = matching.find((row) => row.name?.trim().toLowerCase() === exactName) ?? matching[0];
  if (!result) {
    const label = { printer: '机器', process: '工艺', filament: '耗材' }[slot];
    throw adapterError('Bambuddy 没有可用的' + label + '预设引用。请检查 Bambu Studio 切片服务是否在线，以及 Bambuddy 能否列出预设。', 503);
  }
  return { source: result.source, id: result.id };
}

export function createBambuddy({ baseUrl, apiKey, slicePresets = {}, fetchImpl = fetch }) {
  const upstream = new URL(baseUrl);
  if (!['http:', 'https:'].includes(upstream.protocol) || upstream.username || upstream.password ||
      upstream.search || upstream.hash) {
    throw new Error('Bambuddy 地址须为 HTTP(S) 服务地址。');
  }
  if (!upstream.pathname.endsWith('/')) upstream.pathname += '/';

  async function request(route, { method = 'GET', json, data, timeoutMs = 15_000, queueWrite = false } = {}) {
    const headers = new Headers({ Accept: 'application/json' });
    if (apiKey) headers.set('X-API-Key', apiKey);
    if (json !== undefined) headers.set('Content-Type', 'application/json');
    let response;
    try {
      response = await fetchImpl(new URL('api/v1/' + route, upstream), {
        method,
        headers,
        body: json === undefined ? data : JSON.stringify(json),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
    } catch {
      throw adapterError(
        queueWrite ? '未收到 Bambuddy 的发单回执，请先在其队列核对本次任务。' : '连接 Bambuddy 失败或超时，请确认服务地址和运行状态。',
        502,
        queueWrite,
      );
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        const message = route.startsWith('printers') && method !== 'GET'
          ? 'Bambuddy 拒绝修改设备。请从 Bambuddy 已登录的管理界面配置打印机，再回到本页刷新。'
          : 'Bambuddy 拒绝此操作，请核对 API 密钥及对应权限。';
        throw adapterError(message, response.status);
      }
      if (queueWrite && response.status >= 500) {
        throw adapterError('发单结果未确认。请在 Bambuddy 队列中核对该任务后再操作。', 502, true);
      }
      const detail = upstreamMessage(payload);
      throw adapterError('Bambuddy 请求失败（' + response.status + '）' + (detail ? '：' + detail : '。'),
        response.status >= 500 ? 502 : response.status);
    }
    if (payload === null) throw adapterError('Bambuddy 返回无法读取的响应。', 502, queueWrite);
    return payload;
  }

  async function listPrinters() {
    const printers = await request('printers/');
    if (!Array.isArray(printers)) throw adapterError('Bambuddy 返回的打印机清单无效。', 502);
    return Promise.all(printers.map(async (row) => {
      const status = row.is_active === false ? null
        : await request('printers/' + requiredId(row.id) + '/status').catch(() => null);
      return printerView(row, status);
    }));
  }

  async function savePrinter(input, id) {
    const json = {};
    for (const [key, value] of [
      ['name', input.name], ['model', input.model], ['ip_address', input.ipAddress],
      ['access_code', input.accessCode],
    ]) {
      if (typeof value === 'string' && value.trim()) json[key] = value.trim();
    }
    if (id === undefined) {
      if (typeof input.serialNumber === 'string' && input.serialNumber.trim()) {
        json.serial_number = input.serialNumber.trim();
      }
      if (!json.name || !json.ip_address || !json.access_code || !json.serial_number) {
        throw adapterError('添加打印机需要名称、局域网地址、序列号和访问码。', 400);
      }
    } else if (typeof input.serialNumber === 'string' && input.serialNumber.trim()) {
      const existing = await request('printers/' + requiredId(id));
      if (input.serialNumber.trim() !== existing.serial_number) {
        throw adapterError('已有设备的序列号不能通过编辑变更。若更换了设备，请登记为另一台打印机。', 409);
      }
    }
    const row = id === undefined
      ? await request('printers/', { method: 'POST', json, timeoutMs: 30_000 })
      : await request('printers/' + requiredId(id), { method: 'PATCH', json, timeoutMs: 30_000 });
    const status = await request('printers/' + requiredId(row.id) + '/status').catch(() => null);
    return printerView(row, status);
  }

  async function uploadFile({ path, name }) {
    const data = new FormData();
    data.set('file', await openAsBlob(path, { type: 'application/octet-stream' }), name);
    const response = await request('library/files', { method: 'POST', data, timeoutMs: 120_000 });
    const id = positiveId(response.id);
    if (id === null) throw adapterError('未能确认文件已上传到 Bambuddy。', 502);
    return { id: String(id) };
  }

  async function startSlice({ fileId, plate, printer }) {
    const fileRoute = 'library/files/' + requiredId(fileId);
    const sourcePlate = requiredId(plate);
    const [source, plateInfo, presets, settings] = await Promise.all([
      request(fileRoute), request(fileRoute + '/plates'), request('slicer/presets', { timeoutMs: 30_000 }),
      request('settings/'),
    ]);
    if (settings.preferred_slicer && settings.preferred_slicer !== 'bambu_studio') {
      throw adapterError('请先在 Bambuddy 的切片配置中选择 Bambu Studio 后台服务。', 409);
    }
    const model = knownModel(printer.model);
    if (!plateInfo.embedded_printer || !plateInfo.embedded_process) {
      throw adapterError('原 3MF 没有完整的内嵌机器和工艺预设，请用 Bambu Studio 保存完整项目后再导入。', 409);
    }
    validateTarget(source, model, plateInfo.embedded_printer, '原 3MF');
    if (Array.isArray(plateInfo.plates) && plateInfo.plates.length &&
        !plateInfo.plates.some((item) => item.index === sourcePlate)) {
      throw adapterError('Bambuddy 未找到所选打印盘，请检查文件关联。', 409);
    }

    const sourceNozzle = expectedDiameter(source.metadata?.nozzle_diameter) || nozzleFromName(plateInfo.embedded_printer);
    const printerPreset = findPreset(presets, 'printer', plateInfo.embedded_printer, (row) => {
      if (knownModel(row.name) !== model) return row.name === plateInfo.embedded_printer;
      return sourceNozzle === null || nozzleFromName(row.name) === sourceNozzle;
    }, slicePresets.printer);
    // Bambuddy resolves all three references before taking its embedded-settings path.
    // The auxiliary preset references below are not applied by that path.
    const compatibleAuxiliary = (row) => !row.compatible_printers?.length ||
      row.compatible_printers.some((name) => name === plateInfo.embedded_printer || knownModel(name) === model);
    const processPreset = findPreset(presets, 'process', plateInfo.embedded_process, (row) =>
      row.name === plateInfo.embedded_process || compatibleAuxiliary(row), slicePresets.process);
    const filamentPreset = findPreset(presets, 'filament', null, compatibleAuxiliary, slicePresets.filament);

    const response = await request(fileRoute + '/slice', {
      method: 'POST',
      json: {
        printer_preset: printerPreset, process_preset: processPreset, filament_preset: filamentPreset,
        use_embedded_settings: true, plate: sourcePlate, export_3mf: true,
      },
    });
    const id = positiveId(response.job_id);
    if (id === null) throw adapterError('Bambuddy 未返回切片任务标识。', 502);
    return { id: String(id) };
  }

  async function getSlice(id) {
    const response = await request('slice-jobs/' + requiredId(id));
    if (response.status === 'completed') {
      const result = response.result;
      const fileId = positiveId(result?.library_file_id);
      if (result?.used_embedded_settings !== true || fileId === null) {
        return { state: 'failed', message: '切片结果未确认使用原 3MF 的内嵌预设，因此没有发单。' };
      }
      return { state: 'completed', fileId: String(fileId), etaSeconds: result.print_time_seconds };
    }
    if (['failed', 'cancelled', 'canceled'].includes(response.status)) {
      const detail = response.error?.message || response.error?.detail || response.error_message || response.error;
      const message = typeof detail === 'string' ? detail.slice(0, 300) : 'Bambuddy 切片失败，请查看切片服务日志。';
      return { state: 'failed', message };
    }
    return { state: 'running' };
  }

  async function enqueue({ fileId, printerId, plate }) {
    const upstreamPrinterId = requiredId(printerId);
    const upstreamFileId = requiredId(fileId);
    const fileRoute = 'library/files/' + upstreamFileId;
    const printerRoute = 'printers/' + upstreamPrinterId;
    const [printer, output, plateInfo, settings] = await Promise.all([
      request(printerRoute), request(fileRoute), request(fileRoute + '/plates'), request('settings/'),
    ]);
    if (output.file_type !== 'gcode.3mf') {
      throw adapterError('局域网通道只发送已经切片的 gcode.3mf。', 409);
    }
    validateTarget(output, knownModel(printer.model), plateInfo.embedded_printer, '切片产物');
    // Single-plate slicing can renumber the output plate. Only enqueue a
    // one-plate artifact and use its actual plate index, never an assumed one.
    const outputPlate = Array.isArray(plateInfo.plates) && plateInfo.plates.length === 1
      ? positiveId(plateInfo.plates[0].index) : null;
    if (!outputPlate || (outputPlate !== requiredId(plate) && outputPlate !== 1)) {
      throw adapterError('切片产物没有可确认的单个打印盘，请核对切片结果。', 409);
    }

    const status = await request(printerRoute + '/status');
    if (status.awaiting_plate_clear) throw adapterError('设备仍等候 Bambuddy 的清盘确认。请确认设备已清盘后从 Bambuddy 处理。', 409);
    if (status.developer_mode === false) throw adapterError('Bambuddy 报告设备的 Developer Mode 未启用。请在设备现场核对官方设置。', 409);
    if (printer.is_active === false || printerState(status) !== 'idle') {
      throw adapterError('目标打印机当前无法确认空闲。请检查设备状态后再提交。', 409);
    }
    const outputNozzle = expectedDiameter(output.metadata?.nozzle_diameter);
    const installedNozzles = (Array.isArray(status.nozzles) ? status.nozzles : [])
      .map((nozzle) => expectedDiameter(nozzle.nozzle_diameter)).filter(Boolean);
    if (outputNozzle && installedNozzles.length === 1 && outputNozzle !== installedNozzles[0]) {
      throw adapterError('切片产物的喷嘴规格与打印机当前喷嘴不符。', 409);
    }

    const response = await request('queue/', {
      method: 'POST',
      json: {
        library_file_id: upstreamFileId, printer_id: upstreamPrinterId, plate_id: outputPlate, quantity: 1,
        ...printDefaults(settings),
      },
      queueWrite: true,
    });
    const id = positiveId(response.id);
    if (id === null) throw adapterError('未能确认 Bambuddy 队列标识，请在 Bambuddy 队列核对本次发单。', 502, true);
    if (response.printer_id != null && positiveId(response.printer_id) !== upstreamPrinterId) {
      throw adapterError('Bambuddy 队列回执的打印机与本次选择不符，请在其队列核对。', 502, true);
    }
    return { id: String(id), plate: outputPlate };
  }

  async function getJob(id, { printerId, fileId, plate } = {}) {
    const queueId = requiredId(id);
    const queue = await request('queue/' + queueId);
    if (positiveId(queue.id) !== queueId) throw adapterError('Bambuddy 队列返回的任务标识不匹配。', 502);
    if ((printerId != null && positiveId(queue.printer_id) !== requiredId(printerId)) ||
        (fileId != null && queue.library_file_id != null && positiveId(queue.library_file_id) !== requiredId(fileId)) ||
        (plate != null && queue.plate_id != null && positiveId(queue.plate_id) !== requiredId(plate))) {
      return { state: 'unknown', message: 'Bambuddy 队列所示设备、文件或打印盘与本次任务不一致。' };
    }
    const reason = typeof queue.waiting_reason === 'string' ? queue.waiting_reason.slice(0, 300) : undefined;
    if (queue.status === 'completed') return { state: 'completed', progress: 100 };
    if (queue.status === 'cancelled') return { state: 'cancelled' };
    if (queue.status === 'failed' || queue.status === 'skipped') {
      return { state: 'failed', message: queue.error_message || reason || 'Bambuddy 结束了本次打印任务。' };
    }
    if (queue.status === 'pending') {
      return {
        state: 'queued',
        etaSeconds: queue.print_time_seconds,
        message: queue.manual_start ? '该任务在 Bambuddy 等待人工审核或启动。' : reason,
      };
    }
    if (queue.status !== 'printing' || !positiveId(queue.printer_id)) return { state: 'unknown' };

    const printer = await request('printers/' + queue.printer_id + '/status');
    if (!printer.connected) return { state: 'unknown', message: '打印机暂时离线，尚无法确认本次打印状态。' };
    const state = printerState(printer);
    // Bambuddy marks the queue item "printing" before sending the device
    // command. The active archive ties the device confirmation to this job.
    if (!queue.archive_id || printer.current_archive_id !== queue.archive_id ||
        (state !== 'printing' && state !== 'paused')) {
      return { state: 'waiting_for_start', etaSeconds: queue.print_time_seconds, message: '等待目标打印机确认本次任务。' };
    }
    if (queue.plate_id && printer.current_plate_id && queue.plate_id !== printer.current_plate_id) {
      return { state: 'unknown', message: '目标打印机报告的打印盘与本次任务不一致。' };
    }
    return {
      state, progress: printer.progress,
      etaSeconds: Number.isFinite(printer.remaining_time) && printer.remaining_time > 0
        ? printer.remaining_time * 60 : queue.print_time_seconds,
    };
  }

  return { listPrinters, savePrinter, uploadFile, startSlice, getSlice, enqueue, getJob };
}

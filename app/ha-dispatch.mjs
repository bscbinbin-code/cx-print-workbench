import { readFile, stat } from 'node:fs/promises';
import { isIP } from 'node:net';
import { Client } from 'basic-ftp';
import { percentage, durationSeconds } from './ha-monitor.mjs';

const stopped = new Set(['idle', 'finish', 'failed']);
const refuse = (message) => { throw new Error(message); };

export async function uploadSlice({ path, filename, host, serial, accessCode, caPath }) {
  const ca = await readFile(caPath).catch(() => refuse('无法读取打印机 FTPS 信任证书。'));
  const local = await stat(path);
  const ftp = new Client(120000);
  try {
    await ftp.access({ host, port: 990, user: 'bblp', password: accessCode, secure: 'implicit',
      secureOptions: { ca, servername: serial, rejectUnauthorized: true } });
    await ftp.uploadFrom(path, filename);
    if (await ftp.size(filename) !== local.size) refuse('远端文件大小不一致');
  } catch (error) {
    throw new Error('FTPS 上传或大小核对失败（' + (String(error.code ?? '传输未确认').replace(/[^\w\u4e00-\u9fff-]/g, '')) + '），请核对存储卡、证书及访问码。');
  } finally {
    ftp.close();
  }
}

// Resolve the action target from the status entity. AMS entities belong to child devices.
const deviceTemplate = `
{% set target = device_id(status) %}
{% set ns = namespace(ok=target is not none, slots=[]) %}
{% for entity in [connection, task, serial, ip] + ([blocked] if blocked else []) + metrics %}
  {% if device_id(entity) != target %}{% set ns.ok = false %}{% endif %}
{% endfor %}
{% for entity in slots %}
  {% if device_id(entity) != target and device_attr(device_id(entity), 'via_device_id') != target %}
    {% set ns.ok = false %}
  {% endif %}
  {% set ns.slots = ns.slots + [dict(type=state_attr(entity,'type'), color=state_attr(entity,'color'),
      empty=state_attr(entity,'empty'), state=states(entity))] %}
{% endfor %}
{{ dict(valid=ns.ok, device=target, status=states(status), mode=states(connection),
        task=states(task), serial=states(serial), host=states(ip),
        blocked=states(blocked) if blocked else 'off', trays=ns.slots,
        progress=states(progress) if progress else none, remaining=states(remaining) if remaining else none,
        remainingUnit=state_attr(remaining, 'unit_of_measurement') if remaining else none) | to_json }}
`.trim();

function configMap(source) {
  try {
    return JSON.parse(source || '{}');
  } catch {
    refuse('请核对 HA 设备映射的 JSON 配置。');
  }
}

function rgb(color) {
  return /^#?[a-f\d]{6}([a-f\d]{2})?$/i.test(color) ? color.replace('#', '').slice(0, 6).toUpperCase() : null;
}

function materialOptions(materials, slots, readings) {
  if (!materials?.used.length) refuse('切片缺少该盘的用料信息。');
  const mapping = Array(materials.count).fill(-1);
  let external = false;
  for (const mat of materials.used) {
    const index = slots.findIndex((slot) => slot.filament === mat.id);
    const slot = slots[index];
    const tray = readings[index];
    if (!tray || tray.empty !== false || ['unknown', 'unavailable', '?'].includes(tray.state)
        || !mat.type || tray.type !== mat.type || !rgb(mat.color) || rgb(tray.color) !== rgb(mat.color)) {
      refuse('当前料槽与该盘切片的材质或颜色不匹配，请核对设备装料与映射。');
    }
    if (slot.slot === 'external' && materials.used.length === 1) external = true;
    else if (Number.isInteger(slot.slot) && slot.slot >= 0 && slot.slot <= 253) mapping[mat.id - 1] = slot.slot;
    else refuse('请核对该盘的 AMS 槽号或外置料盘配置。');
  }
  return external ? { use_ams: false } : { use_ams: true, ams_mapping: mapping.join(',') };
}

export function createHaDispatch({ env = process.env, request = fetch, upload = uploadSlice } = {}) {
  function target(id) {
    if (!env.HA_URL || !env.HA_TOKEN) refuse('请配置 HA_URL 和 HA_TOKEN。');
    const bindings = configMap(env.HA_PRINT_STATUS);
    const targets = configMap(env.HA_PRINT_TARGETS);
    if (!bindings?.[id] || !targets?.[id]) refuse('此打印机缺少 HA 状态或送印配置。');
    return { ...bindings[id], ...targets[id] };
  }
  async function post(route, data) {
    return request(new URL('/api/' + route, env.HA_URL), { method: 'POST', redirect: 'error',
      headers: { Authorization: 'Bearer ' + env.HA_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify(data), signal: AbortSignal.timeout(15000) });
  }
  async function snapshot(binding, slots = [], includeMetrics = false) {
    const { status, connection, task, serial, ip, blocked } = binding;
    if (![status, connection, task, serial, ip, ...slots.map(s => s.entity)].every(e => /^sensor\.[a-z0-9_]+$/.test(e))) refuse('请核对 HA 打印机和料槽的实体配置。');
    const progress = includeMetrics ? binding.progress || null : null;
    const remaining = includeMetrics ? binding.remaining || null : null;
    const metrics = [progress, remaining].filter(Boolean);
    if (!metrics.every(entity => /^sensor\.[a-z0-9_]+$/.test(entity))) refuse('请核对 HA 任务进度实体。');
    const variables = { status, connection, task, serial, ip, blocked: blocked || null, slots: slots.map(s => s.entity),
      progress, remaining, metrics };
    const response = await post('template', { template: deviceTemplate, variables });
    if (!response.ok) refuse('HA 无法读取目标机实体（HTTP ' + response.status + '）。');
    const data = await response.json();
    if (!data.valid || !data.device || data.mode?.toLowerCase() !== 'local') refuse('无法核实同一打印机的局域网连接和实体绑定。');
    return { ...data, status: String(data.status).toLowerCase() };
  }
  function idle(data) {
    if (data.blocked !== 'off') refuse('HA 报告控制受限或权限未知，请核对设备固件与网络模式。');
    if (!stopped.has(data.status)) refuse('目标机器未确认空闲。');
  }
  return {
    async readiness(id) {
      try {
        const data = await snapshot(target(id));
        idle(data);
        return { state: 'idle' };
      } catch (error) { return { state: 'unavailable', reason: error.message }; }
    },
    async send({ printerId, jobId, fileId, path, plate, materials }) {
      let actionAttempted = false;
      const filename = 'cx-' + jobId + '.gcode.3mf';
      try {
        const binding = target(printerId);
        const slots = binding.plates?.[fileId + '/' + plate];
        if (!Array.isArray(slots) || !slots.length || new Set(slots.map(s => s?.filament)).size !== slots.length || slots.some(s => !s?.entity)) refuse('请为这台设备绑定该源文件和打印盘的供料槽。');
        const before = await snapshot(binding, slots);
        idle(before);
        materialOptions(materials, slots, before.trays);
        if (!isIP(before.host) || !/^[A-Z0-9]{6,32}$/i.test(before.serial) || ['unknown','unavailable'].includes(before.serial.toLowerCase()) || !binding.accessCode || !env.HA_FTPS_CA) refuse('请核对 HA 报告的目标地址、序列号及本地 FTPS 配置。');
        await upload({ path, filename, serial: before.serial, host: before.host, accessCode: binding.accessCode, caPath: env.HA_FTPS_CA });
        const current = await snapshot(binding, slots);
        idle(current);
        if (current.device !== before.device || current.serial !== before.serial) refuse('上传后设备身份已变化，切片已保留。');
        const options = materialOptions(materials, slots, current.trays);
        actionAttempted = true;
        const response = await post('services/bambu_lab/print_project_file', { device_id: current.device,
          filepath: filename, plate, bed_leveling: true, flow_cali: true, vibration_cali: true,
          layer_inspect: true, ...options });
        if ([400, 401, 403, 404].includes(response.status)) actionAttempted = false;
        if (!response.ok) refuse('HA 开印动作返回 HTTP ' + response.status + '，请核对该机任务和 HA 修复提示。');
        return { status: 'queued', upstreamId: filename, plate, message: '切片已上传，HA 已接收开印请求，等待目标机报告本次文件。' };
      } catch (error) {
        return { status: actionAttempted ? 'unknown' : 'failed', message: error.message,
          ...(actionAttempted ? { upstreamId: filename } : {}) };
      }
    },
    async getJob(filename, { printerId }) {
      const data = await snapshot(target(printerId), [], true);
      if (data.task !== filename && data.task !== filename.replace(/\.gcode\.3mf$/, '')) {
        return { state: 'unknown', message: '等待目标机报告本次文件，请勿重复发单。' };
      }
      const states = { running: 'printing', pause: 'paused', paused: 'paused', finish: 'completed', failed: 'failed', prepare: 'waiting_for_start' };
      return { state: states[data.status] ?? 'unknown', progress: percentage(data.progress),
        etaSeconds: durationSeconds(data.remaining, data.remainingUnit) };
    },
  };
}

import { stat } from 'node:fs/promises';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createBambuddy } from './bambuddy.mjs';

const CONNECT_MESSAGE = 'Windows 已发出导入请求，尚未确认开印。请在 Connect 确认是否弹出本次文件，再核对打印机和盘号。如果没有弹窗，可下载切片后在 Connect 手动打开。';
const execFileAsync = promisify(execFile);
const CONNECT_HANDLER = 'HKEY_CLASSES_ROOT\\bambu-connect\\shell\\open\\command';

export async function checkConnectReadiness() {
  if (process.platform !== 'win32') {
    return { ready: false, message: '此送印入口需要在 Windows 上使用 Bambu Connect。' };
  }
  try {
    await execFileAsync('reg.exe', ['query', CONNECT_HANDLER, '/ve'], { windowsHide: true, timeout: 3000 });
    return { ready: true, message: 'Connect 导入入口已注册。实体打印机的实时状态由 Connect 显示。' };
  } catch {
    return { ready: false, message: '未检测到可用的 Bambu Connect 导入入口。请安装或打开 Bambu Connect，刷新页面后再提交。' };
  }
}

export function selectedChannel(env = process.env) {
  const raw = env.CXPRINT_CHANNEL ?? env.DDY_SEND_CHANNEL;
  if (raw === undefined) return 'connect';
  const value = String(raw).trim().toLowerCase();
  if (value === '') return 'unconfigured';
  if (value === 'connect' || value === 'bambu-connect') return 'connect';
  if (value === 'bambuddy' || value === 'lan') return 'bambuddy';
  return 'unconfigured';
}

export function connectImportUrl(filePath, name = path.basename(filePath)) {
  return 'bambu-connect://import-file?path=' + encodeURIComponent(path.resolve(filePath))
    + '&name=' + encodeURIComponent(name)
    + '&version=1.0.0';
}

export async function sendSlicedFile({
  channel,
  filePath,
  name,
  printerId,
  plate,
  openImpl = openConnectUrl,
  bambuddy,
  env = process.env,
}) {
  if (channel !== 'connect' && channel !== 'bambuddy') {
    return { ok: false, status: 'failed', label: '发单通道未配置', opened: false, message: '发单通道未配置，不能改用演示计时。' };
  }
  let fileStat = null;
  try {
    fileStat = await stat(filePath);
  } catch {
    fileStat = null;
  }
  if (!fileStat?.isFile() || fileStat.size === 0) {
    return { ok: false, status: 'failed', label: '切片产物不存在', opened: false, message: '找不到已切片文件，没有发单。' };
  }
  const fileName = typeof name === 'string' && name.trim() ? name.trim() : path.basename(filePath);
  if (channel === 'connect') {
    const url = connectImportUrl(filePath, fileName);
    try {
      await openImpl(url);
    } catch (error) {
      if (error.statusCode !== 503) throw error;
      return { ok: false, status: 'failed', label: '无法打开 Bambu Connect', opened: false, message: error.message };
    }
    return {
      ok: true,
      status: 'handed_to_connect',
      label: '已请求 Bambu Connect 导入',
      opened: true,
      link: url,
      message: CONNECT_MESSAGE,
    };
  }
  const client = bambuddy ?? (env.BAMBUDDY_URL
    ? createBambuddy({ baseUrl: env.BAMBUDDY_URL, apiKey: env.BAMBUDDY_API_KEY })
    : null);
  if (!client) {
    return { ok: false, status: 'failed', label: '局域网通道未配置', opened: false, message: '局域网通道未配置，没有发单。' };
  }
  if (printerId == null || plate == null) {
    return { ok: false, status: 'failed', label: '局域网通道未配置目标打印机', opened: false, message: '局域网发单需要打印机和打印盘，没有发单。' };
  }
  try {
    const uploaded = await client.uploadFile({ path: path.resolve(filePath), name: fileName });
    const queued = await client.enqueue({ fileId: uploaded.id, printerId, plate });
    if (!queued?.id) {
      return {
        ok: false,
        status: 'unknown',
        label: '发单结果未确认',
        opened: false,
        message: '未能确认 Bambuddy 队列标识，请在 Bambuddy 队列核对本次发单。',
      };
    }
    return {
      ok: true,
      status: 'queued',
      label: '已进入局域网队列',
      opened: false,
      upstreamId: String(queued.id),
      fileId: uploaded.id == null ? undefined : String(uploaded.id),
      plate: queued.plate,
      message: '已进入局域网队列，等待打印机确认开印。',
    };
  } catch (error) {
    if (error.uncertain) {
      return {
        ok: false,
        status: 'unknown',
        label: '发单结果未确认',
        opened: false,
        message: error.message || '发单结果未确认。请在 Bambuddy 队列中核对该任务后再操作。',
      };
    }
    return {
      ok: false,
      status: 'failed',
      label: error.message || '局域网发单失败',
      opened: false,
      message: error.message || '局域网发单失败。',
    };
  }
}

export function openConnectUrl(url) {
  if (process.env.CXPRINT_OPEN_LOG) {
    return import('node:fs').then(({ writeFileSync }) => {
      writeFileSync(process.env.CXPRINT_OPEN_LOG, url);
    });
  }
  if (process.platform !== 'win32') {
    throw connectUnavailable('当前发送入口需要在 Windows 上打开 Bambu Connect。切片产物已保留。');
  }
  // Pass the URI as data so Windows does not interpret its query separators.
  const script = [
    '$ErrorActionPreference = "Stop"',
    '$uri = $env:CXPRINT_CONNECT_IMPORT_URI',
    'if (-not (Test-Path -LiteralPath "Registry::HKEY_CLASSES_ROOT\\bambu-connect\\shell\\open\\command")) { exit 3 }',
    '$launch = New-Object System.Diagnostics.ProcessStartInfo',
    '$launch.FileName = $uri',
    '$launch.UseShellExecute = $true',
    '[void][System.Diagnostics.Process]::Start($launch)',
  ].join('\n');
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, CXPRINT_CONNECT_IMPORT_URI: url },
      windowsHide: true,
      stdio: 'ignore',
    });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) resolve();
      else if (code === 3) reject(connectUnavailable('本机没有注册 Bambu Connect。切片产物已保留，可在 Bambu Studio 中打开，或安装 Bambu Connect 后重新提交。'));
      else reject(new Error('无法打开 Bambu Connect。'));
    });
  });
}

function connectUnavailable(message) {
  return Object.assign(new Error(message), { statusCode: 503 });
}

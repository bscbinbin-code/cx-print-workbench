import { stat } from 'node:fs/promises';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createBambuddy } from './bambuddy.mjs';

const CONNECT_MESSAGE = 'Windows 已发出导入请求，尚未确认开印。请在 Connect 确认是否弹出本次文件，再核对打印机和盘号。如果没有弹窗，可下载切片后在 Connect 手动打开。';
const execFileAsync = promisify(execFile);
const CONNECT_HANDLER = 'HKEY_CLASSES_ROOT\\bambu-connect\\shell\\open\\command';
const CONNECT_SELECTOR = fileURLToPath(new URL('./connect-printer.cs', import.meta.url));

export async function checkConnectReadiness() {
  if (process.platform !== 'win32') {
    return { ready: false, message: '此送印入口需要在 Windows 上使用 Bambu Connect。' };
  }
  try {
    await execFileAsync('reg.exe', ['query', CONNECT_HANDLER, '/ve'], { windowsHide: true, timeout: 3000 });
    return { ready: true, message: 'Connect 导入入口已注册。请在 Connect 完成最终发送确认。' };
  } catch {
    return { ready: false, message: '未检测到可用的 Bambu Connect 导入入口。请安装或打开 Bambu Connect，刷新页面后再提交。' };
  }
}

export function selectedChannel(env = process.env) {
  const raw = env.CXPRINT_CHANNEL ?? env.DDY_SEND_CHANNEL;
  if (raw === undefined) return 'connect';
  const value = String(raw).trim().toLowerCase();
  if (value === '') return 'unconfigured';
  if (value === 'ha-bambulab') return value;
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
  jobId,
  printerId,
  printerName,
  plate,
  materials,
  printerTrays,
  openImpl = openConnectUrl,
  selectPrinterImpl = selectConnectPrinter,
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
    // Give repeated imports of the same model distinct labels in Connect's preview.
    const importName = jobId && printerName
      ? fileName.replace(/(?:\.gcode)?\.3mf$/i, '') + ' [' + jobId.slice(0, 13) + '].gcode.3mf'
      : fileName;
    const url = connectImportUrl(filePath, importName);
    try {
      await openImpl(url);
    } catch (error) {
      if (error.statusCode !== 503) throw error;
      return { ok: false, status: 'failed', label: '无法打开 Bambu Connect', opened: false, message: error.message };
    }
    const requiredMaterials = normalizeRequiredMaterials(materials);
    const selection = printerName
      ? await readConnectSelection({
        printerName,
        filePath: path.resolve(filePath),
        fileName: importName,
        materials: requiredMaterials,
        selectPrinterImpl,
      })
      : { status: 'not-requested' };
    return {
      ok: true,
      status: 'handed_to_connect',
      label: '已请求 Bambu Connect 导入',
      opened: true,
      link: url,
      importName,
      selection: selection.status,
      ...(selection.actualName ? { actualPrinterName: selection.actualName } : {}),
      ...(selection.sendState ? { sendButtonState: selection.sendState } : {}),
      ...(selection.supplySummary ? { supplySummary: selection.supplySummary } : {}),
      ...(selection.supplyState ? { supplyState: selection.supplyState } : {}),
      ...(selection.supplyChoices?.length ? { supplyChoices: selection.supplyChoices } : {}),
      ...(selection.devices?.length ? { deviceChoices: selection.devices } : {}),
      message: connectSelectionMessage(selection, printerName, requiredMaterials, printerTrays),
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

const selectionReasons = {
  'window-unavailable': '未找到 Connect 主窗口',
  'import-dialog-unavailable': '未找到文件导入窗口',
  'import-file-unconfirmed': '导入窗口未返回本次文件路径',
  'import-button-unavailable': '导入按钮不可用',
  'preview-file-unconfirmed': '预览未返回本次文件名',
  'preview-unavailable': '预览中的打印按钮不可用',
  'send-dialog-unavailable': '未找到发送窗口',
  'dropdown-unavailable': '发送窗口的设备选择控件不可用',
  'menu-unavailable': '未找到可核对的设备菜单',
  'device-unavailable': '设备菜单中未找到可选择的目标机',
  'window-minimized': 'Connect 窗口当前处于最小化状态',
  'foreground-unavailable': '无法将 Connect 窗口前置以切换设备菜单',
  'device-selection-unavailable': '设备已找到，但选择操作不可用',
  'selection-unconfirmed': '发送窗口未读回目标机',
  unavailable: '设备预选助手不可用',
};

const preparedSendReasons = {
  'send-button-unconfirmed': '未能唯一识别本次发送窗口的「发送」按钮。',
  'send-button-disabled': 'Connect 的「发送」按钮不可用。请检查目标机、实际装料和供料映射。',
  'send-action-unavailable': 'Connect 没有向 Windows 暴露可调用的「发送」操作。',
};

export async function inspectOrSendPreparedConnect({ fileName, printerName, confirmed = false }) {
  if (!fileName || !printerName) return { status: 'blocked', message: '缺少 Connect 的任务文件名或目标机。' };
  let result;
  try {
    result = await runConnectHelper(
      '[CxPrint.ConnectPrinter]::SendPrepared($env:CXPRINT_CONNECT_NAME, $env:CXPRINT_CONNECT_PRINTER, ($env:CXPRINT_CONNECT_CONFIRMED -eq "1"))',
      { fileName, printerName, confirmed },
    );
  } catch {
    result = confirmed ? 'uncertain' : 'unavailable';
  }
  if (result === 'ready') return { status: 'ready', message: '已核对当前文件、目标机和可用的「发送」按钮。' };
  if (confirmed && result === 'clicked') {
    return { status: 'clicked', message: '脚本已触发 Connect「发送」，发送窗口已关闭，等待目标机确认开印。' };
  }
  if (confirmed && result === 'uncertain') {
    return { status: 'uncertain', message: '无法确认 Connect 点击后的结果。请查看目标机和 Connect，避免重复发送。' };
  }
  const reason = preparedSendReasons[result] ?? selectionReasons[result];
  return { status: 'blocked', message: reason || '无法核对当前 Connect 发送窗口。' };
}

function normalizeRequiredMaterials(materials) {
  if (!materials) return [];
  const items = Array.isArray(materials)
    ? materials
    : Array.isArray(materials?.used) && materials.used.length > 0
      ? materials.used.map(item => item?.type)
      : Array.isArray(materials?.declaredTypes)
        ? materials.declaredTypes
        : [];
  return [...new Set(items.map(item => String(item ?? '').trim()).filter(Boolean))];
}

async function readConnectSelection({ printerName, filePath, fileName, materials = [], selectPrinterImpl }) {
  try {
    const result = await selectPrinterImpl({ printerName, filePath, fileName, materials });
    const [status, ...fields] = String(result ?? '').split('\u001f');
    if (status === 'selected') {
      const [actualName, sendState, supplySummary, supplyState, supplyChoicesRaw] = fields;
      const supplyChoices = String(supplyChoicesRaw ?? '')
        .split(' | ')
        .map(item => item.trim())
        .filter(Boolean);
      return {
        status,
        actualName: actualName || printerName,
        ...(sendState && ['ready', 'disabled', 'unknown'].includes(sendState) ? { sendState } : {}),
        ...(supplySummary?.trim() ? { supplySummary: supplySummary.trim() } : {}),
        ...(supplyState && ['matched', 'mismatch', 'ambiguous', 'unverified'].includes(supplyState) ? { supplyState } : {}),
        ...(supplyChoices.length ? { supplyChoices } : {}),
      };
    }
    if (status === 'device-unavailable') return { status, devices: [...new Set(fields.filter(name => name.trim()))] };
    if (status === 'ambiguous' || Object.hasOwn(selectionReasons, status)) return { status };
  } catch {
    return { status: 'unavailable' };
  }
  return { status: 'unavailable' };
}

function formatTrayHint(printerTrays) {
  if (!Array.isArray(printerTrays) || !printerTrays.length) return '';
  const loaded = printerTrays
    .filter(tray => tray?.state === 'loaded' && tray?.material)
    .map(tray => `${tray.label || '料槽'} ${tray.material}`);
  return loaded.length ? '实机当前装料：' + loaded.join('、') + '。' : '';
}

function connectSelectionMessage({ status: result, actualName, sendState, supplyState, supplyChoices, devices }, printerName, requiredMaterials = [], printerTrays = []) {
  if (result === 'not-requested') return CONNECT_MESSAGE;
  const target = '「' + printerName + '」';
  const trayHint = formatTrayHint(printerTrays);
  if (result === 'selected') {
    const needed = requiredMaterials.length ? requiredMaterials.join(' / ') : '';
    if (supplyState === 'mismatch') {
      const candidates = supplyChoices?.length ? '（候选：' + supplyChoices.join('、') + '）' : '';
      return 'Connect 已读回目标设备「' + actualName + '」，但供料与所需材质'
        + (needed ? '（' + needed + '）' : '') + '不匹配' + candidates + '，请核对实体机装料后再发送。' + trayHint + '尚未确认开印。';
    }
    if (supplyState === 'ambiguous') {
      const candidates = supplyChoices?.length ? '（候选：' + supplyChoices.join('、') + '）' : '';
      return 'Connect 已读回目标设备「' + actualName + '」，有多个匹配材质的料槽候选'
        + candidates + '，请在 Connect 确认所选料槽后发送。' + trayHint + '尚未确认开印。';
    }
    if (sendState === 'disabled') {
      return 'Connect 已读回目标设备「' + actualName + '」，但「发送」按钮当前不可用，请在 Connect 核对耗材与料槽映射后发送。' + trayHint + '尚未确认开印。';
    }
    if (sendState === 'ready') {
      return 'Connect 已读回目标设备「' + actualName + '」，发送按钮已就绪，请在 Connect 完成最终发送确认。尚未确认开印。';
    }
    return 'Connect 已读回目标设备「' + actualName + '」。请核对文件、打印盘和耗材后，在 Connect 确认发送。尚未确认开印。';
  }
  if (result === 'ambiguous') {
    return 'Connect 中有多台设备名为' + target + '。请在客户端核对实体机后再发送。';
  }
  if (result === 'device-unavailable' && devices?.length) {
    return 'Connect 未找到目标机' + target + '。请核对下列候选设备与所选实体机，确认后在工作台修正名称。';
  }
  return '已请求 Connect 导入，但未能确认自动选中' + target
    + '（' + selectionReasons[result] + '）。请在本次文件的发送窗口核对设备、打印盘和耗材后确认发送。';
}

function selectConnectPrinter(input) {
  return runConnectHelper(
    '[CxPrint.ConnectPrinter]::Select($env:CXPRINT_CONNECT_FILE, $env:CXPRINT_CONNECT_NAME, $env:CXPRINT_CONNECT_PRINTER, $env:CXPRINT_CONNECT_MATERIALS)', input,
  );
}

export async function dumpConnectDialog() {
  if (process.platform !== 'win32') return 'connect-inspect 仅支持 Windows。';
  const script = [
    '$ErrorActionPreference = "Stop"',
    '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
    'Add-Type -Path $env:CXPRINT_CONNECT_SELECTOR -ReferencedAssemblies Accessibility, System.Core',
    '[CxPrint.ConnectPrinter]::DumpDialog()',
  ].join('\n');
  const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-MTA', '-Command', script], {
    env: { ...process.env, CXPRINT_CONNECT_SELECTOR: CONNECT_SELECTOR },
    timeout: 15000,
    windowsHide: true,
  });
  return stdout.replace(/\r?\n$/, '');
}

async function runConnectHelper(command, { printerName, filePath = '', fileName, materials = [], confirmed = false }) {
  if (process.platform !== 'win32' || process.env.CXPRINT_OPEN_LOG) return 'unavailable';
  const script = [
    '$ErrorActionPreference = "Stop"',
    '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
    'Add-Type -Path $env:CXPRINT_CONNECT_SELECTOR -ReferencedAssemblies Accessibility, System.Core',
    command,
  ].join('\n');
  const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-MTA', '-Command', script], {
    env: {
      ...process.env,
      CXPRINT_CONNECT_SELECTOR: CONNECT_SELECTOR,
      CXPRINT_CONNECT_FILE: filePath,
      CXPRINT_CONNECT_NAME: fileName,
      CXPRINT_CONNECT_PRINTER: printerName,
      CXPRINT_CONNECT_MATERIALS: Array.isArray(materials) ? materials.join(',') : '',
      CXPRINT_CONNECT_CONFIRMED: confirmed ? '1' : '0',
    },
    timeout: 120000,
    windowsHide: true,
  });
  return stdout.replace(/\r?\n$/, '');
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

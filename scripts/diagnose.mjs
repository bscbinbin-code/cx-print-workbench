import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { redactPath, redactText } from '../app/field-run.mjs';
import { inspectLanConfig } from '../app/lan-monitor.mjs';
import { checkConnectReadiness, selectedChannel } from '../app/send-channel.mjs';
import { createStore } from '../app/store.mjs';

const execFileAsync = promisify(execFile);
const root = fileURLToPath(new URL('..', import.meta.url));

async function safeExec(file, args, timeout = 8000) {
  try {
    const { stdout, stderr } = await execFileAsync(file, args, { timeout, windowsHide: true });
    return { ok: true, stdout: stdout ?? '', stderr: stderr ?? '' };
  } catch (error) {
    return {
      ok: false,
      code: error.code ?? null,
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? '',
      message: error.message ?? '',
    };
  }
}

function checkDependencies() {
  const lockPath = join(root, 'package-lock.json');
  const stampPath = join(root, '.cxprint-runtime', 'dependencies.sha256');
  const mqttPkg = join(root, 'node_modules', 'mqtt', 'package.json');
  const hasModules = existsSync(mqttPkg);
  let lockHash = null;
  if (existsSync(lockPath)) {
    lockHash = createHash('sha256').update(readFileSync(lockPath)).digest('hex').toUpperCase();
  }
  const stamp = existsSync(stampPath) ? readFileSync(stampPath, 'utf8').trim().toUpperCase() : null;
  return {
    nodeVersion: process.version,
    nodeReady: Number(process.versions.node.split('.')[0]) >= 24,
    nodeModulesPresent: hasModules,
    setupStampPresent: Boolean(stamp),
    setupStampMatchesLock: Boolean(lockHash && stamp && lockHash === stamp),
  };
}

function checkSlicer() {
  const slicerPath = process.env.CXPRINT_SLICER?.trim() || null;
  const slicerExists = Boolean(slicerPath && existsSync(slicerPath));
  const defaultCaPath = slicerPath ? resolve(dirname(slicerPath), 'resources', 'cert', 'printer.cer') : null;
  const defaultCaExists = Boolean(defaultCaPath && existsSync(defaultCaPath));
  let defaultCaPem = false;
  if (defaultCaExists) {
    try {
      defaultCaPem = readFileSync(defaultCaPath, 'utf8').includes('BEGIN CERTIFICATE');
    } catch {
      defaultCaPem = false;
    }
  }
  return {
    configured: Boolean(slicerPath),
    path: slicerPath ? redactPath(slicerPath, root) : null,
    exists: slicerExists,
    defaultCaPath: defaultCaPath ? redactPath(defaultCaPath, root) : null,
    defaultCaExists,
    defaultCaPem,
  };
}

async function checkConnect() {
  const readiness = await checkConnectReadiness();
  let runningCount = null;
  let csCompiles = null;
  let exeExists = null;
  if (process.platform === 'win32') {
    const psScript = [
      '$ErrorActionPreference = "Stop"',
      '$h = Get-ItemProperty -LiteralPath "Registry::HKEY_CLASSES_ROOT\\bambu-connect\\shell\\open\\command" -ErrorAction SilentlyContinue',
      '$exe = $null',
      'if ($h -and ($h."(default)" -match \'"([^"]+\\.exe)"\' -or $h."(default)" -match \'^\\s*([^\\s"]+\\.exe)\')) { $exe = [Environment]::ExpandEnvironmentVariables($Matches[1]) }',
      '$exeOk = [bool]($exe -and (Test-Path -LiteralPath $exe -PathType Leaf))',
      '$procs = (Get-Process -Name "Bambu Connect" -ErrorAction SilentlyContinue | Measure-Object).Count',
      'Add-Type -Path $env:CXPRINT_CONNECT_SELECTOR -ReferencedAssemblies Accessibility, System.Core',
      '[CxPrint.ConnectPrinter] | Out-Null',
      '[ordered]@{ exeExists = $exeOk; runningCount = $procs; csCompiles = $true } | ConvertTo-Json -Compress',
    ].join('\n');
    const result = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      env: { ...process.env, CXPRINT_CONNECT_SELECTOR: join(root, 'app', 'connect-printer.cs') },
      timeout: 15000,
      windowsHide: true,
    }).then(r => ({ ok: true, stdout: r.stdout })).catch(e => ({ ok: false, message: e.message }));
    if (result.ok) {
      try {
        const parsed = JSON.parse(result.stdout.trim());
        exeExists = parsed.exeExists;
        runningCount = parsed.runningCount;
        csCompiles = parsed.csCompiles;
      } catch {
        csCompiles = false;
      }
    } else {
      csCompiles = false;
    }
  }
  return { ...readiness, exeExists, runningCount, csCompiles };
}

async function checkFfmpeg() {
  const configured = process.env.CXPRINT_CAMERA_FFMPEG?.trim() || null;
  const target = configured || 'ffmpeg';
  const result = await safeExec(target, ['-version'], 5000);
  if (!result.ok) {
    return {
      configured: Boolean(configured),
      available: false,
      suitableForRtsps: false,
      message: '未检测到可运行的 FFmpeg（X2D/H2D RTSPS 相机需要 FFmpeg 8.1+ GnuTLS 构建）。',
    };
  }
  const firstLine = result.stdout.split(/\r?\n/, 1)[0] ?? '';
  const match = /^ffmpeg version n?(\d+)\.(\d+)/im.exec(result.stdout);
  const versionOk = Boolean(match && Number(match[1]) * 100 + Number(match[2]) >= 801);
  const gnutls = /(?:^|\s)--enable-gnutls(?:\s|$)/m.test(result.stdout);
  return {
    configured: Boolean(configured),
    available: true,
    versionBanner: redactText(firstLine),
    versionOk,
    gnutls,
    suitableForRtsps: versionOk && gnutls,
  };
}

async function checkWorkbench() {
  const port = Number(process.env.DDY_PORT || process.env.PORT || 4173);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { running: false, error: 'DDY_PORT 无效' };
  const base = 'http://127.0.0.1:' + port;
  try {
    const healthRes = await fetch(base + '/api/health', { signal: AbortSignal.timeout(2000) });
    const health = await healthRes.json();
    const monitorRes = await fetch(base + '/api/monitor', { signal: AbortSignal.timeout(2000) });
    const monitor = monitorRes.ok ? await monitorRes.json() : null;
    return {
      running: true,
      port,
      health,
      monitorMessage: monitor?.message ?? null,
      printers: (monitor?.printers ?? []).map(p => ({
        id: p.id,
        name: p.name,
        model: p.model,
        hasCamera: p.hasCamera,
        status: monitor?.details?.[p.id]?.status ?? 'unknown',
        reason: monitor?.details?.[p.id]?.reason ?? null,
      })),
    };
  } catch {
    return { running: false, port };
  }
}

const dataDir = process.env.DDY_DATA_DIR
  ? resolve(process.env.DDY_DATA_DIR)
  : join(root, 'data', 'live');
const storedTargets = existsSync(join(dataDir, 'lan-targets.json'))
  ? createStore(dataDir).readLanTargets()
  : {};
const lan = inspectLanConfig(process.env, storedTargets);
const report = {
  checkedAt: new Date().toISOString(),
  platform: process.platform,
  channel: selectedChannel(process.env),
  dependencies: checkDependencies(),
  slicer: checkSlicer(),
  connect: await checkConnect(),
  lanMonitor: {
    configuredCount: Object.keys(lan.targets).length,
    configuredIds: Object.keys(lan.targets),
    storedTargetCount: Object.keys(storedTargets).length,
    caConfigured: Boolean(process.env.CXPRINT_LAN_CA),
    caResolved: Boolean(lan.ca),
    message: redactText(lan.message),
  },
  ffmpeg: await checkFfmpeg(),
  workbench: await checkWorkbench(),
};

console.log(JSON.stringify(report, null, 2));

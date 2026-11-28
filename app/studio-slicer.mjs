import { spawn } from 'node:child_process';
import { mkdir, readFile, stat, unlink } from 'node:fs/promises';
import path from 'node:path';

const FORBIDDEN = new Set(['--load-settings', '--load-filaments', '--uptodate']);
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

export function sliceArguments({ plate, outputName, outputDir, inputPath }) {
  const plateNumber = Number(plate);
  if (!Number.isInteger(plateNumber) || plateNumber < 1) {
    throw Object.assign(new Error('盘号必须是从 1 开始的整数。'), { code: 'BAD_PLATE' });
  }
  const args = [
    '--slice', String(plateNumber),
    '--export-3mf', outputName,
    '--outputdir', outputDir,
    '--debug', '2',
    inputPath,
  ];
  for (const arg of args) {
    if (FORBIDDEN.has(String(arg).toLowerCase())) {
      throw new Error('切片参数不得覆盖 3MF 内的原设置。');
    }
  }
  return args;
}

function launch(executable, args, env) {
  const lower = String(executable).toLowerCase();
  const batch = process.platform === 'win32' && (lower.endsWith('.cmd') || lower.endsWith('.bat'));
  if (!batch) return spawn(executable, args, { windowsHide: true, env });
  return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', executable, ...args], {
    windowsHide: true,
    env,
  });
}

export async function sliceWithStudio({
  executable,
  inputPath,
  plate,
  outputDir,
  outputName = 'sliced.gcode.3mf',
  timeoutMs = DEFAULT_TIMEOUT_MS,
  env = process.env,
  launchImpl = launch,
}) {
  const args = sliceArguments({ plate, outputName, outputDir, inputPath });
  await mkdir(outputDir, { recursive: true });
  const outputPath = path.join(outputDir, outputName);
  const command = [executable, ...args];
  let stdout = '';
  let stderr = '';
  let timedOut = false;
  let spawnError = null;

  const child = launchImpl(executable, args, env);
  const done = new Promise((resolve) => {
    child.stdout?.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr?.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.once('error', (error) => {
      spawnError = error;
      resolve({ code: null, signal: null });
    });
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, timeoutMs);
  const finished = await done;
  clearTimeout(timer);

  let outputStat = null;
  try {
    outputStat = await stat(outputPath);
  } catch {
    outputStat = null;
  }
  const fileOk = !!outputStat && outputStat.isFile() && outputStat.size > 0;
  const ok = !timedOut && !spawnError && finished.code === 0 && fileOk;
  if (!ok) await unlink(outputPath).catch(() => {});

  let resultJson = null;
  try {
    resultJson = JSON.parse(await readFile(path.join(outputDir, 'result.json'), 'utf8'));
  } catch {
    resultJson = null;
  }

  return {
    ok,
    exitCode: finished.code,
    signal: finished.signal,
    timedOut,
    spawnError: spawnError ? spawnError.message : null,
    command,
    args,
    executable,
    stdout,
    stderr,
    outputPath: ok ? outputPath : null,
    resultJson,
  };
}

export function createStudioSlice(executable) {
  const program = typeof executable === 'string' ? executable.trim() : '';
  if (!program) {
    return async () => ({
      ok: false,
      message: '没有配置 Bambu Studio 命令行，没有切片，也没有发单。请设置 CXPRINT_SLICER。',
    });
  }
  return async function sliceFile(input) {
    const result = await sliceWithStudio({
      executable: program,
      inputPath: input.inputPath,
      plate: input.plate,
      outputDir: input.outputDir,
      outputName: input.outputName,
    });
    if (result.ok) return { ok: true, outputPath: result.outputPath };
    const detail = result.timedOut
      ? '切片超时'
      : clip(result.stderr) || clip(result.resultJson?.error_string) || result.spawnError || ('退出码 ' + result.exitCode);
    return { ok: false, message: '切片失败，没有发单。' + detail };
  };
}

function clip(text) {
  const line = String(text || '').replace(/\s+/g, ' ').trim();
  return line ? line.slice(0, 180) : '';
}

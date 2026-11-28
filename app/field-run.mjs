import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareProjectSettings } from './compare-settings.mjs';
import { selectedChannel, sendSlicedFile } from './send-channel.mjs';
import { sliceWithStudio } from './studio-slicer.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

export function repositoryVersion() {
  return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
}

export function redactText(text) {
  let out = String(text ?? '');
  const home = process.env.USERPROFILE || process.env.HOME;
  if (home) {
    const escaped = path.resolve(home).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(escaped, 'ig'), '<private>');
  }
  // A field report can quote logs written by another account or platform, so
  // hide any user-profile prefix, not only this session's home directory.
  out = out.replace(/[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'<>]+/gi, '<private>');
  out = out.replace(/(?:\/Users|\/home)\/[^/\s"'<>]+/g, '<private>');
  out = out.replace(/\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3})\b/g, '<redacted-address>');
  out = out.replace(/(access[_ -]?code|访问码|序列号|serial(?:\s*number)?)\s*[:=：]\s*\S+/gi, '$1=<redacted>');
  out = out.replace(/\b\d{2}[A-Z]\d{2}[A-Z][A-Z0-9]{8,}\b/g, '<redacted-serial>');
  return out;
}

export function redactPath(filePath, workspace) {
  if (!filePath) return '无';
  const resolved = path.resolve(filePath);
  for (const base of [workspace, root]) {
    const rootBase = path.resolve(base);
    if (resolved.toLowerCase() === rootBase.toLowerCase()) return '.';
    if (resolved.toLowerCase().startsWith(rootBase.toLowerCase() + path.sep)) {
      return path.relative(rootBase, resolved).split(path.sep).join('/');
    }
  }
  const home = process.env.USERPROFILE || process.env.HOME;
  if (home && resolved.toLowerCase().startsWith(path.resolve(home).toLowerCase() + path.sep)) {
    return '<private>/' + path.basename(resolved);
  }
  return redactText(resolved.split(path.sep).join('/'));
}

function redactArgument(value, workspace) {
  const text = String(value);
  if (text.includes('\\') || text.includes('/') || text.endsWith('.3mf') || text.endsWith('.exe') || text.endsWith('.cmd')) {
    return redactPath(text, workspace);
  }
  return redactText(text);
}

function channelLabel(channel) {
  if (channel === 'ha-bambulab') return 'ha-bambulab 局域网';
  if (channel === 'connect') return 'Connect';
  if (channel === 'bambuddy') return 'Bambuddy 局域网';
  return '未配置';
}

export function presentReport(draft) {
  const report = {
    version: draft.version,
    slicerPath: redactPath(draft.executable, draft.workspace),
    arguments: (draft.args || []).map((arg) => redactArgument(arg, draft.workspace)),
    exitCode: draft.exitCode ?? null,
    outputPath: draft.outputPath ? redactPath(draft.outputPath, draft.workspace) : '无',
    verification: draft.verification || '未核对',
    channel: channelLabel(draft.channel),
    dispatchStatus: draft.dispatchStatus,
    firstFailure: draft.firstFailure || '无',
    printer: redactText(draft.printer),
    excerpt: draft.excerpt ? redactText(draft.excerpt).slice(0, 180) : '',
  };
  return report;
}

export function renderReport(report) {
  const lines = [
    '# cxprint 现场报告',
    '',
    '- 仓库版本：' + report.version,
    '- 切片程序路径：' + report.slicerPath,
    '- 实际参数：' + (report.arguments.length ? report.arguments.join(' ') : '无'),
    '- 退出码：' + (report.exitCode === null ? '无' : report.exitCode),
    '- 产物路径：' + report.outputPath,
    '- 核对结论：' + report.verification,
    '- 所选发单通道：' + report.channel,
    '- 发单状态：' + report.dispatchStatus,
    '- 第一个失败步骤：' + report.firstFailure,
    '- 打印机：' + report.printer,
  ];
  if (report.excerpt) lines.push('- 失败摘录：' + report.excerpt);
  lines.push('');
  return lines.join('\n');
}

function writeReport(workspace, draft) {
  mkdirSync(workspace, { recursive: true });
  const report = presentReport(draft);
  const text = renderReport(report);
  writeFileSync(path.join(workspace, 'report.md'), text);
  writeFileSync(path.join(workspace, 'report.json'), JSON.stringify(report, null, 2));
  return { report, text };
}

function finish(workspace, draft, code) {
  const written = writeReport(workspace, draft);
  return { code, ...written };
}

export async function runPrecheck({
  inputPath,
  plate = 1,
  executable,
  workspace,
  outputName = 'sliced.gcode.3mf',
  timeoutMs,
  env = process.env,
}) {
  const version = repositoryVersion();
  const channel = selectedChannel(env);
  const draft = {
    version,
    workspace,
    executable,
    args: [],
    exitCode: null,
    outputPath: null,
    verification: '未核对',
    channel,
    dispatchStatus: '未发单',
    firstFailure: '无',
    printer: '尚未开印。',
    excerpt: '',
  };
  mkdirSync(workspace, { recursive: true });
  rmSync(path.join(workspace, 'last-success.json'), { force: true });
  let slice;
  try {
    slice = await sliceWithStudio({
      executable, inputPath, plate, outputDir: workspace, outputName, timeoutMs, env,
    });
  } catch (error) {
    draft.firstFailure = '切片';
    draft.excerpt = error.message;
    draft.printer = '尚未开印。切片没有开始。';
    return finish(workspace, draft, 1);
  }
  draft.args = slice.args;
  draft.exitCode = slice.exitCode;
  if (!slice.ok) {
    draft.firstFailure = '切片';
    draft.excerpt = slice.stderr || slice.spawnError || '';
    draft.printer = '尚未开印。切片失败，没有发单。';
    return finish(workspace, draft, 1);
  }
  let compared;
  try {
    compared = compareProjectSettings(inputPath, slice.outputPath, { plate, expectSliceOutput: true });
  } catch (error) {
    draft.firstFailure = '核对';
    draft.outputPath = slice.outputPath;
    draft.excerpt = error.message;
    draft.printer = '尚未开印。核对没有完成，没有发单。';
    return finish(workspace, draft, 1);
  }
  draft.verification = compared.conclusion;
  draft.outputPath = slice.outputPath;
  if (!compared.ok) {
    draft.firstFailure = '核对';
    draft.printer = '尚未开印。切片产物与原设置不一致，没有发单。';
    return finish(workspace, draft, 1);
  }
  writeFileSync(path.join(workspace, 'last-success.json'), JSON.stringify({
    outputPath: slice.outputPath,
    inputPath,
    plate,
    executable,
    args: slice.args,
    exitCode: slice.exitCode,
    verification: compared.conclusion,
  }));
  draft.printer = '预检已核对机型、喷嘴、工艺预设、打印盘、缩略图和预计时间。尚未开印。';
  return finish(workspace, draft, 0);
}

export async function runSend({ workspace, printerId, env = process.env, openImpl, bambuddy } = {}) {
  const version = repositoryVersion();
  const channel = selectedChannel(env);
  let record = null;
  try {
    record = JSON.parse(readFileSync(path.join(workspace, 'last-success.json'), 'utf8'));
  } catch {
    record = null;
  }
  const draft = {
    version,
    workspace,
    executable: record?.executable,
    args: record?.args || [],
    exitCode: record?.exitCode ?? null,
    outputPath: record?.outputPath || null,
    verification: record?.verification || '未核对',
    channel,
    dispatchStatus: '未发单',
    firstFailure: '无',
    printer: '尚未开印。',
    excerpt: '',
  };
  if (!record?.outputPath) {
    draft.firstFailure = '读取产物';
    draft.dispatchStatus = '失败';
    draft.printer = '尚未开印。没有可发单的切片产物。';
    return finish(workspace, draft, 1);
  }
  let fileOk = false;
  try {
    const info = statSync(record.outputPath);
    fileOk = info.isFile() && info.size > 0;
  } catch {
    fileOk = false;
  }
  if (!fileOk) {
    draft.firstFailure = '读取产物';
    draft.dispatchStatus = '失败';
    draft.printer = '尚未开印。上次切片产物已缺失。';
    return finish(workspace, draft, 1);
  }
  if (channel === 'ha-bambulab') {
    draft.firstFailure = '缺少网页任务绑定';
    draft.dispatchStatus = '未发单';
    draft.printer = '请从模型卡片使用已绑定的设备、源文件与盘号提交 HA 打印任务。';
    return finish(workspace, draft, 1);
  }
  if (channel === 'unconfigured') {
    draft.firstFailure = '通道配置';
    draft.dispatchStatus = '失败';
    draft.printer = '尚未开印。发单通道未配置。';
    return finish(workspace, draft, 1);
  }
  if (channel === 'bambuddy' && (!/^\d+$/.test(String(printerId)) ||
      !Number.isSafeInteger(Number(printerId)) || Number(printerId) < 1)) {
    draft.firstFailure = '目标打印机';
    draft.dispatchStatus = '失败';
    draft.printer = '请用 --printer-id 指定 Bambuddy 中的打印机 ID。未发单。';
    return finish(workspace, draft, 1);
  }
  let sent;
  try {
    sent = await sendSlicedFile({
      channel, filePath: record.outputPath, printerId, plate: record.plate, openImpl, bambuddy, env,
    });
  } catch (error) {
    draft.firstFailure = '发单';
    draft.dispatchStatus = '失败';
    draft.excerpt = error.message;
    draft.printer = '尚未开印。发单没有完成。';
    return finish(workspace, draft, 1);
  }
  if (sent.status === 'unknown') {
    draft.firstFailure = '发单';
    draft.dispatchStatus = '结果不明';
    draft.excerpt = sent.message || sent.label;
    draft.printer = '尚未确认开印。回执不清楚，没有再次发送。';
    return finish(workspace, draft, 1);
  }
  if (!sent.ok) {
    draft.firstFailure = sent.label.includes('未配置') ? '通道配置' : '发单';
    draft.dispatchStatus = '失败';
    draft.excerpt = sent.label;
    draft.printer = '尚未开印。没有发单。';
    return finish(workspace, draft, 1);
  }
  draft.dispatchStatus = sent.label;
  draft.printer = sent.status === 'queued'
    ? '已进入局域网队列，等待打印机确认开印。'
    : '尚未确认开印。Windows 已发出导入请求。请在 Connect 确认文件已出现，核对打印盘与目标设备后发送。';
  return finish(workspace, draft, 0);
}

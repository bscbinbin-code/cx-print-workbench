import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareProjectSettings } from '../app/compare-settings.mjs';
import { presentReport, redactText, renderReport, runPrecheck, runSend } from '../app/field-run.mjs';
import { sliceArguments } from '../app/studio-slicer.mjs';
import { thumbnail } from './helpers.mjs';
import { project3mf, sampleSettings } from './project-3mf.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const script = fileURLToPath(new URL('./fake-slicer.mjs', import.meta.url));
const precheckCli = fileURLToPath(new URL('../scripts/field-precheck.mjs', import.meta.url));
const samplePath = path.join(root, 'field', 'samples', 'short-single-plate.3mf');
const sampleReport = path.join(root, 'docs', 'evidence', 'field-report.sample.md');
const forbidden = /192\.168\.|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.|访问码\s*[:=：]\s*\S+|access[_ -]?code\s*[:=：]\s*\S+|C:\\Users\\|\/Users\/|01P00C/i;

function workspace() {
  return mkdtempSync(path.join(tmpdir(), 'cxprint-field-'));
}

function writeSlicer(dir) {
  const cmd = path.join(dir, 'fake-slicer.cmd');
  writeFileSync(cmd, '@echo off\r\nnode "' + script + '" %*\r\nexit /b %ERRORLEVEL%\r\n');
  return cmd;
}

function writeInput(dir, settings = sampleSettings, plates = [1]) {
  const file = path.join(dir, 'input.3mf');
  writeFileSync(file, project3mf({ settings, plates }));
  return file;
}

function goodSliceEnv(dir, plate = 1) {
  const file = path.join(dir, 'fake-slice-output.3mf');
  writeFileSync(file, project3mf({
    settings: sampleSettings, plates: [plate], predictions: { [plate]: 95 }, thumbnail,
  }));
  return { ...process.env, FAKE_SLICER_MODE: 'copy-from', FAKE_SLICER_SOURCE: file };
}

test('slice arguments keep the settings stored in the 3MF', () => {
  const args = sliceArguments({
    plate: 1,
    outputName: 'sliced.gcode.3mf',
    outputDir: 'field/work',
    inputPath: 'field/samples/short-single-plate.3mf',
  });
  assert.deepEqual(args.slice(0, 8), [
    '--slice', '1', '--export-3mf', 'sliced.gcode.3mf', '--outputdir', 'field/work', '--debug', '2',
  ]);
  assert.equal(args.includes('--load-settings'), false);
  assert.equal(args.includes('--load-filaments'), false);
  assert.equal(args.includes('--uptodate'), false);
  assert.throws(() => sliceArguments({ plate: 0, outputName: 'a.3mf', outputDir: 'out', inputPath: 'in.3mf' }));
});

test('a failing slicer stops before verification or dispatch', async () => {
  const dir = workspace();
  const input = writeInput(dir);
  const openLog = path.join(dir, 'opened.txt');
  const result = await runPrecheck({
    inputPath: input,
    plate: 1,
    executable: writeSlicer(dir),
    workspace: dir,
    env: {
      ...process.env,
      FAKE_SLICER_MODE: 'fail',
      FAKE_SLICER_CODE: '7',
      FAKE_SLICER_STDERR: '访问码: abcdefgh 192.168.1.50',
      CXPRINT_OPEN_LOG: openLog,
    },
  });
  assert.equal(result.code, 1);
  assert.equal(result.report.firstFailure, '切片');
  assert.equal(result.report.exitCode, 7);
  assert.doesNotMatch(result.text, /abcdefgh|192\.168\.1\.50/);
  assert.equal(result.report.dispatchStatus, '未发单');
  assert.equal(result.report.verification, '未核对');
  assert.match(result.text, /尚未开印/);
  assert.doesNotMatch(result.text, /已开印|打印中|已完成/);
  assert.throws(() => statSync(path.join(dir, 'last-success.json')));
  assert.throws(() => statSync(openLog));
  rmSync(dir, { recursive: true, force: true });
});

test('a mismatched slice stops before dispatch', async () => {
  const dir = workspace();
  const input = writeInput(dir);
  const mismatch = path.join(dir, 'mismatch.3mf');
  writeFileSync(mismatch, project3mf({
    settings: { ...sampleSettings, nozzle_diameter: ['0.4'], print_settings_id: '0.20mm Standard @BBL P1S' },
  }));
  const result = await runPrecheck({
    inputPath: input,
    plate: 1,
    executable: writeSlicer(dir),
    workspace: dir,
    env: { ...process.env, FAKE_SLICER_MODE: 'copy-from', FAKE_SLICER_SOURCE: mismatch },
  });
  assert.equal(result.code, 1);
  assert.equal(result.report.firstFailure, '核对');
  assert.match(result.report.verification, /不一致/);
  assert.match(result.report.verification, /喷嘴/);
  assert.equal(result.report.dispatchStatus, '未发单');
  assert.match(result.text, /没有发单/);
  assert.throws(() => statSync(path.join(dir, 'last-success.json')));
  rmSync(dir, { recursive: true, force: true });
});

test('a successful precheck writes a report and does not dispatch', async () => {
  const dir = workspace();
  const input = writeInput(dir);
  const openLog = path.join(dir, 'opened.txt');
  const result = await runPrecheck({
    inputPath: input,
    plate: 1,
    executable: writeSlicer(dir),
    workspace: dir,
    env: {
      ...goodSliceEnv(dir),
      FAKE_SLICER_STDERR: '访问码: abcdefgh 序列号: 01P00C999999999 192.168.1.50',
      CXPRINT_OPEN_LOG: openLog,
    },
  });
  assert.equal(result.code, 0);
  assert.equal(result.report.verification, '一致');
  assert.equal(result.report.firstFailure, '无');
  assert.equal(result.report.dispatchStatus, '未发单');
  assert.equal(result.report.exitCode, 0);
  assert.match(result.text, /预检已核对机型、喷嘴、工艺预设、打印盘、缩略图和预计时间/);
  assert.doesNotMatch(result.text, /已开印|打印中|printing|completed/);
  assert.doesNotMatch(result.text, forbidden);
  assert.equal(statSync(path.join(dir, 'sliced.gcode.3mf')).size > 0, true);
  assert.throws(() => statSync(openLog));
  const saved = JSON.parse(readFileSync(path.join(dir, 'last-success.json'), 'utf8'));
  assert.equal(saved.outputPath.endsWith('sliced.gcode.3mf'), true);
  rmSync(dir, { recursive: true, force: true });
});

test('precheck rejects an output that only copies source settings without slice metadata', async t => {
  const dir = workspace();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const result = await runPrecheck({
    inputPath: writeInput(dir), plate: 1, executable: writeSlicer(dir), workspace: dir,
    env: { ...process.env, FAKE_SLICER_MODE: 'ok' },
  });
  assert.equal(result.code, 1);
  assert.equal(result.report.firstFailure, '核对');
  assert.match(result.report.verification, /缩略图.*预计时间/);
  assert.throws(() => statSync(path.join(dir, 'last-success.json')));
});

test('the field report redacts private paths and intranet addresses', () => {
  const home = process.env.USERPROFILE || process.env.HOME;
  const report = presentReport({
    version: '0.2.0-alpha.1',
    workspace: path.join(root, 'field', 'work'),
    executable: path.join(home, 'AppData', 'Local', 'bambu-studio.exe'),
    args: ['--slice', '1', path.join(home, 'secret.3mf'), '访问码: abcdefgh'],
    exitCode: 2,
    outputPath: path.join(home, 'out.gcode.3mf'),
    verification: '未核对',
    channel: 'connect',
    dispatchStatus: '未发单',
    firstFailure: '切片',
    printer: '尚未开印。日志里有 192.168.0.8 和序列号: 01P00C999999999',
    excerpt: 'C:\\Users\\BIN\\private\\printer.log',
  });
  const text = renderReport(report);
  assert.equal(report.slicerPath, '<private>/bambu-studio.exe');
  assert.doesNotMatch(text, /abcdefgh|01P00C999999999|192\.168\.0\.8|C:\\Users\\|\/Users\//);
  assert.match(text, /仓库版本/);
  assert.match(text, /第一个失败步骤：切片/);
});

test('redacts user-profile prefixes from other accounts and platforms', () => {
  for (const sample of [
    'C:\\Users\\Other\\private\\x.log',
    'c:/Users/Other/x.log',
    '/Users/other/x.log',
    '/home/other/x.log',
  ]) {
    const out = redactText(sample);
    assert.equal(out.includes('Users'), false, sample);
    assert.equal(out.includes('/home/'), false, sample);
    assert.equal(/other/i.test(out), false, sample);
    assert.match(out, /<private>/, sample);
  }
});

test('send uses the saved slice and reports Bambu Connect without calling it a started print', async () => {
  const dir = workspace();
  const input = writeInput(dir);
  const prepared = await runPrecheck({
    inputPath: input, plate: 1, executable: writeSlicer(dir), workspace: dir,
    env: goodSliceEnv(dir),
  });
  assert.equal(prepared.code, 0);
  const opened = [];
  const sent = await runSend({
    workspace: dir,
    env: { ...process.env, CXPRINT_CHANNEL: 'connect' },
    openImpl: (url) => { opened.push(url); },
  });
  assert.equal(sent.code, 0);
  assert.equal(opened.length, 1);
  assert.match(opened[0], /^bambu-connect:\/\/import-file\?path=/);
  assert.match(opened[0], /name=/);
  assert.match(opened[0], /version=1\.0\.0/);
  assert.equal(sent.report.dispatchStatus, '已请求 Bambu Connect 导入');
  assert.match(sent.text, /已请求 Bambu Connect 导入/);
  assert.match(sent.text, /尚未确认开印/);
  assert.doesNotMatch(sent.text, /已开印|打印中|已完成|printing|completed/);
  assert.doesNotMatch(sent.text, forbidden);
  rmSync(dir, { recursive: true, force: true });
});

test('Bambuddy field send requires a target and uses the plate saved by precheck', async t => {
  const dir = workspace();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const prepared = await runPrecheck({
    inputPath: writeInput(dir, sampleSettings, [1, 2]), plate: 2,
    executable: writeSlicer(dir), workspace: dir, env: goodSliceEnv(dir, 2),
  });
  assert.equal(prepared.code, 0);
  const operations = [];
  const bambuddy = {
    async uploadFile(input) {
      operations.push(input);
      return { id: '31' };
    },
    async enqueue(input) {
      operations.push(input);
      return { id: '42', plate: 2 };
    },
  };
  const options = { workspace: dir, env: { CXPRINT_CHANNEL: 'bambuddy' }, bambuddy };
  const missingTarget = await runSend(options);
  assert.equal(missingTarget.code, 1);
  assert.equal(missingTarget.report.firstFailure, '目标打印机');
  assert.deepEqual(operations, []);
  const sent = await runSend({ ...options, printerId: '7' });
  assert.equal(sent.code, 0);
  assert.deepEqual(operations[0], {
    path: path.join(dir, 'sliced.gcode.3mf'), name: 'sliced.gcode.3mf',
  });
  assert.deepEqual(operations[1], { fileId: '31', printerId: '7', plate: 2 });
  assert.match(sent.report.printer, /等待打印机确认开印/);
});

test('send fails when the slice file or channel is missing', async () => {
  const dir = workspace();
  const input = writeInput(dir);
  await runPrecheck({
    inputPath: input, plate: 1, executable: writeSlicer(dir), workspace: dir,
    env: goodSliceEnv(dir),
  });
  rmSync(path.join(dir, 'sliced.gcode.3mf'));
  const opened = [];
  const missing = await runSend({ workspace: dir, openImpl: (url) => opened.push(url) });
  assert.equal(missing.code, 1);
  assert.equal(missing.report.firstFailure, '读取产物');
  assert.equal(opened.length, 0);
  const unconfigured = await runSend({
    workspace: dir,
    env: { ...process.env, CXPRINT_CHANNEL: 'unconfigured' },
    openImpl: (url) => opened.push(url),
  });
  assert.equal(unconfigured.code, 1);
  assert.equal(unconfigured.report.firstFailure, '读取产物');
  writeFileSync(path.join(dir, 'sliced.gcode.3mf'), project3mf({ settings: sampleSettings }));
  const noChannel = await runSend({
    workspace: dir,
    env: { ...process.env, CXPRINT_CHANNEL: '' },
    openImpl: (url) => opened.push(url),
  });
  assert.equal(noChannel.code, 1);
  assert.equal(noChannel.report.firstFailure, '通道配置');
  assert.equal(noChannel.report.channel, '未配置');
  assert.equal(opened.length, 0);
  rmSync(dir, { recursive: true, force: true });
});

test('the committed sample is one short plate with non-default settings and a clean report', () => {
  const bytes = readFileSync(samplePath);
  assert.equal(bytes.length < 20_000, true);
  const text = bytes.toString('utf8');
  assert.match(text, /0\.28mm Draft @BBL P1S/);
  assert.match(text, /"nozzle_diameter":\["0\.6"\]/);
  assert.match(text, /plater_id" value="1"/);
  assert.doesNotMatch(text, /plater_id" value="2"/);
  assert.doesNotMatch(text, forbidden);
  const compared = compareProjectSettings(bytes, bytes, { plate: 1 });
  assert.equal(compared.ok, true);
  const report = readFileSync(sampleReport, 'utf8');
  for (const label of ['仓库版本', '切片程序路径', '实际参数', '退出码', '产物路径', '核对结论', '所选发单通道', '第一个失败步骤']) {
    assert.match(report, new RegExp(label));
  }
  assert.match(report, /尚未开印/);
  assert.doesNotMatch(report, /已开印|192\.168\.|10\.\d+\.\d+\.\d+|C:\\Users\\|访问码|序列号/);
  assert.equal(redactText('192.168.1.8').includes('192.168'), false);
});

test('the precheck command exits non-zero when slicing fails', async () => {
  const dir = workspace();
  const input = writeInput(dir);
  const child = spawn(process.execPath, [
    precheckCli, '--input', input, '--plate', '1', '--slicer', writeSlicer(dir), '--work', dir,
  ], {
    cwd: root,
    env: { ...process.env, FAKE_SLICER_MODE: 'fail' },
    windowsHide: true,
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const code = await new Promise((resolve) => child.once('close', resolve));
  assert.notEqual(code, 0);
  assert.match(readFileSync(path.join(dir, 'report.md'), 'utf8'), /第一个失败步骤：切片/);
  assert.match(output, /切片/);
  rmSync(dir, { recursive: true, force: true });
});

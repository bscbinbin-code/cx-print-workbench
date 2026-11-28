import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createJobRunner } from './jobs.mjs';
import { connectImportUrl, selectedChannel, sendSlicedFile } from './send-channel.mjs';
import { createStore } from './store.mjs';
import { project3mf, sampleSettings } from '../test/project-3mf.mjs';
import { thumbnail } from '../test/helpers.mjs';

const printable = project3mf({
  settings: sampleSettings,
  plates: [1],
  predictions: { 1: 95 },
  thumbnail,
});

async function copySlice({ inputPath, outputDir, outputName }) {
  await mkdir(outputDir, { recursive: true });
  const outputPath = path.join(outputDir, outputName);
  await copyFile(inputPath, outputPath);
  return { ok: true, outputPath };
}

async function slicedFile(dir, name = '板 件#1&.gcode.3mf') {
  const filePath = path.join(dir, 'stored.gcode.3mf');
  await writeFile(filePath, 'gcode');
  return { filePath, name };
}

test('the default channel is Connect and does not call Bambuddy or the demo timer', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cx-channel-'));
  try {
    assert.equal(selectedChannel({}), 'connect');
    assert.equal(selectedChannel({ CXPRINT_CHANNEL: '' }), 'unconfigured');
    assert.equal(selectedChannel({ CXPRINT_CHANNEL: 'demo' }), 'unconfigured');
    assert.equal(selectedChannel({ CXPRINT_CHANNEL: 'bambuddy' }), 'bambuddy');
    const { filePath, name } = await slicedFile(dir);
    let bambuddyCalls = 0;
    const opened = [];
    const sent = await sendSlicedFile({
      channel: selectedChannel({}),
      filePath,
      name,
      openImpl: async (url) => { opened.push(url); },
      bambuddy: {
        async uploadFile() { bambuddyCalls += 1; },
        async enqueue() { bambuddyCalls += 1; },
      },
    });
    assert.equal(bambuddyCalls, 0);
    assert.equal(sent.status, 'handed_to_connect');
    assert.equal(sent.importName, name);
    assert.equal(sent.selection, 'not-requested');
    assert.notEqual(sent.status, 'printing');
    assert.notEqual(sent.status, 'completed');
    assert.equal(opened[0], connectImportUrl(filePath, name));
    assert.equal(opened[0], 'bambu-connect://import-file?path=' + encodeURIComponent(path.resolve(filePath))
      + '&name=' + encodeURIComponent(name) + '&version=1.0.0');
    assert.match(sent.message, /尚未确认开印/);
    const ambiguous = await sendSlicedFile({
      channel: 'connect',
      filePath,
      name,
      printerName: '同名设备',
      openImpl: async () => {},
      selectPrinterImpl: async () => 'ambiguous',
    });
    assert.equal(ambiguous.status, 'handed_to_connect');
    assert.equal(ambiguous.selection, 'ambiguous');
    assert.match(ambiguous.message, /多台设备名为「同名设备」/);
    const missingTarget = await sendSlicedFile({
      channel: 'connect', filePath, name, printerName: '原目标机',
      openImpl: async () => {},
      selectPrinterImpl: async () => 'device-unavailable\u001f候选 1\u001f候选 2\u001f候选 1',
    });
    assert.equal(missingTarget.selection, 'device-unavailable');
    assert.deepEqual(missingTarget.deviceChoices, ['候选 1', '候选 2']);
    assert.equal(missingTarget.actualPrinterName, undefined);
    assert.match(missingTarget.message, /未找到目标机「原目标机」/);
    const wrongPreview = await sendSlicedFile({
      channel: 'connect',
      filePath,
      name,
      jobId: 'fixture-1',
      printerName: '目标设备',
      openImpl: async () => {},
      selectPrinterImpl: async () => 'preview-file-unconfirmed',
    });
    assert.equal(wrongPreview.status, 'handed_to_connect');
    assert.equal(wrongPreview.selection, 'preview-file-unconfirmed');
    assert.match(wrongPreview.importName, /\[fixture-1\]\.gcode\.3mf$/);
    assert.match(wrongPreview.message, /预览未返回本次文件名/);
    const unavailable = await sendSlicedFile({
      channel: 'connect',
      filePath,
      name,
      printerName: '目标设备',
      openImpl: async () => {},
      selectPrinterImpl: async () => { throw new Error('selector did not respond'); },
    });
    assert.equal(unavailable.status, 'handed_to_connect');
    assert.equal(unavailable.selection, 'unavailable');
    assert.match(unavailable.message, /未能确认自动选中「目标设备」/);
    const disabledSend = await sendSlicedFile({
      channel: 'connect',
      filePath,
      name,
      printerName: '目标设备',
      openImpl: async () => {},
      selectPrinterImpl: async () => 'selected\u001f目标设备\u001fdisabled\u001fPLA / Ext · ABS-GF',
    });
    assert.equal(disabledSend.selection, 'selected');
    assert.equal(disabledSend.sendButtonState, 'disabled');
    assert.equal(disabledSend.supplySummary, 'PLA / Ext · ABS-GF');
    assert.match(disabledSend.message, /「发送」按钮当前不可用/);
    const minimized = await sendSlicedFile({
      channel: 'connect',
      filePath,
      name,
      printerName: '目标设备',
      openImpl: async () => {},
      selectPrinterImpl: async () => 'window-minimized',
    });
    assert.equal(minimized.selection, 'window-minimized');
    assert.match(minimized.message, /最小化状态/);
    const supplyMismatch = await sendSlicedFile({
      channel: 'connect',
      filePath,
      name,
      printerName: '目标设备',
      materials: { used: [{ id: 1, type: 'PLA', color: '#FFFFFF' }] },
      printerTrays: [{ label: '外置', state: 'loaded', material: 'ABS-GF' }],
      openImpl: async () => {},
      selectPrinterImpl: async (opts) => {
        assert.deepEqual(opts.materials, ['PLA']);
        return 'selected\u001f目标设备\u001fdisabled\u001fPLA / ?\u001fmismatch\u001fExt · ABS-GF';
      },
    });
    assert.equal(supplyMismatch.supplyState, 'mismatch');
    assert.deepEqual(supplyMismatch.supplyChoices, ['Ext · ABS-GF']);
    assert.match(supplyMismatch.message, /所需材质（PLA）不匹配/);
    assert.match(supplyMismatch.message, /实机当前装料：外置 ABS-GF/);

    const declaredFallback = await sendSlicedFile({
      channel: 'connect',
      filePath,
      name,
      printerName: '目标设备',
      materials: { count: 1, used: [], declaredTypes: ['PETG'] },
      openImpl: async () => {},
      selectPrinterImpl: async (opts) => {
        assert.deepEqual(opts.materials, ['PETG']);
        return 'selected\u001f目标设备\u001fready\u001fPETG\u001fmatched\u001f';
      },
    });
    assert.equal(declaredFallback.sendButtonState, 'ready');
    assert.equal(declaredFallback.supplyState, 'matched');
    const missing = await sendSlicedFile({
      channel: 'connect',
      filePath: path.join(dir, 'missing.gcode.3mf'),
      openImpl: async () => { opened.push('should-not-open'); },
    });
    assert.equal(missing.status, 'failed');
    assert.equal(missing.opened, false);
    assert.equal(opened.length, 1);
    const blocked = await sendSlicedFile({
      channel: selectedChannel({ CXPRINT_CHANNEL: '' }),
      filePath,
      openImpl: async () => { opened.push('should-not-open'); },
    });
    assert.equal(blocked.status, 'failed');
    assert.match(blocked.message, /不能改用演示计时/);
    assert.equal(opened.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Connect handoff stays out of printing and completed', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cx-handoff-'));
  try {
    const store = createStore(path.join(dir, 'data'));
    const name = '支架 #1.3mf';
    await writeFile(store.originalPath('file-1'), printable);
    store.update((state) => {
      state.jobs.push({
        id: 'job-1', fileId: 'file-1', fileName: name, printerId: 'p', printerName: '试验设备二号', plate: 1,
        state: 'queued', progress: null, message: '', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      });
    });
    const opened = [];
    const sentPaths = [];
    const selections = [];
    const emittedEvents = [];
    let polls = 0;
    const runner = createJobRunner({
      store,
      device: { async getJob() { polls += 1; return { state: 'printing', progress: 80 }; } },
      dispatch: {
        async send(input) {
          sentPaths.push(input.path);
          return sendSlicedFile({
            channel: 'connect',
            filePath: input.path,
            name: input.name,
            jobId: input.jobId,
            printerName: input.printerName,
            materials: input.materials,
            openImpl: async (url) => { opened.push(url); },
            selectPrinterImpl: async (target) => {
              selections.push(target);
              return 'selected\u001f试验设备  二号';
            },
          });
        },
      },
      pollMs: 50,
      mode: 'live',
      channel: 'connect',
      sliceFile: copySlice,
      capture: async () => ({ bytes: Buffer.from('fake-jpeg'), type: 'image/jpeg', capturedAt: new Date().toISOString() }),
      onEvent: (type, payload) => emittedEvents.push({ type, payload }),
    });
    await runner.run(store.get().jobs[0]);
    const job = store.get().jobs[0];
    assert.equal(job.state, 'handed_to_connect');
    assert.notEqual(job.state, 'printing');
    assert.notEqual(job.state, 'completed');
    assert.equal(job.progress, null);
    assert.match(job.message, /尚未确认开印/);
    assert.equal(job.handoffPrinterName, '试验设备  二号');
    assert.match(job.message, /Connect 已读回目标设备「试验设备  二号」/);
    assert.equal(opened[0], connectImportUrl(sentPaths[0], '支架 #1 [job-1].gcode.3mf'));
    assert.equal(sentPaths[0].endsWith(path.join('slices', 'job-1', 'cx-job-1.gcode.3mf')), true);
    assert.deepEqual(selections, [{
      printerName: '试验设备二号',
      fileName: '支架 #1 [job-1].gcode.3mf',
      filePath: path.resolve(sentPaths[0]),
      materials: [],
    }]);
    assert.equal(polls, 0);
    const observedAt = new Date(Date.parse(job.handedOffAt) + 1000).toISOString();
    runner.observe('other-printer', { online: true, observedAt, status: 'running', file: job.sliceFilename });
    runner.observe('p', { online: true, observedAt, status: 'running', file: 'different-job.gcode.3mf' });
    assert.equal(store.get().jobs[0].state, 'handed_to_connect');
    runner.observe('p', { online: true, observedAt, status: 'prepare', file: job.sliceFilename, taskId: 'task-from-printer' });
    assert.equal(store.get().jobs[0].state, 'preparing');
    assert.equal(store.get().jobs[0].deviceTaskId, 'task-from-printer');
    assert.equal(store.get().jobs[0].startedAt, null);
    runner.observe('p', { online: true, observedAt, status: 'finish', taskId: 'task-from-printer' });
    assert.equal(store.get().jobs[0].state, 'preparing');
    runner.observe('p', { online: true, observedAt, status: 'running', file: job.sliceFilename, taskId: 'task-from-printer', progress: 28, remainingSeconds: 60 });
    assert.equal(store.get().jobs[0].state, 'printing');
    assert.equal(store.get().jobs[0].progress, 28);
    assert.equal(emittedEvents.some(e => e.type === 'job_started'), true);
    runner.observe('p', { online: false, observedAt });
    runner.observe('p', { online: true, observedAt, status: 'running', taskId: 'task-from-printer', progress: 28, remainingSeconds: 60 });
    assert.equal(emittedEvents.filter(e => e.type === 'job_started').length, 1);
    runner.checkOverdueConnectJobs(Date.parse(observedAt) + 120 * 1000);
    assert.equal(emittedEvents.some(e => e.type === 'job_overdue_check'), true);
    runner.observe('p', { online: true, observedAt: new Date(Date.parse(observedAt) + 130 * 1000).toISOString(), status: 'running', taskId: 'task-from-printer', progress: 99, remainingSeconds: 0 });
    assert.match(store.get().jobs[0].message, /每 5 分钟复查一次/);
    runner.observe('p', { online: true, observedAt, status: 'finish', file: job.sliceFilename, taskId: 'another-task' });
    assert.equal(store.get().jobs[0].state, 'printing');
    runner.observe('p', { online: true, observedAt, status: 'finish', taskId: 'task-from-printer' });
    assert.equal(store.get().jobs[0].state, 'completed');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(store.get().jobs[0].photoType, 'image/jpeg');
    assert.equal(emittedEvents.some(e => e.type === 'job_completed' && e.payload.photoAvailable === true), true);
    const blocked = [];
    const failing = createJobRunner({
      store,
      device: {},
      dispatch: { async send() { blocked.push('sent'); } },
      pollMs: 50,
      mode: 'live',
      channel: 'connect',
      sliceFile: async () => ({ ok: false, message: '切片失败，没有发单。样例无法解析' }),
    });
    store.update((state) => {
      state.jobs.push({
        id: 'job-2', fileId: 'file-1', fileName: name, printerId: 'p', plate: 1,
        state: 'queued', progress: null, message: '', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      });
    });
    await failing.run(store.get().jobs[1]);
    assert.equal(store.get().jobs[1].state, 'failed');
    assert.match(store.get().jobs[1].message, /没有发单/);
    assert.equal(blocked.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});


test('Bambuddy sends only when selected and does not retry an unclear receipt', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cx-lan-'));
  try {
    const { filePath } = await slicedFile(dir);
    let posts = 0;
    const client = {
      async uploadFile() { return { id: '42' }; },
      async enqueue() {
        posts += 1;
        throw Object.assign(new Error('回执不明'), { uncertain: true, statusCode: 502 });
      },
    };
    const ignored = await sendSlicedFile({
      channel: selectedChannel({}),
      filePath,
      openImpl: async () => {},
      bambuddy: client,
    });
    assert.equal(ignored.status, 'handed_to_connect');
    assert.equal(posts, 0);
    const unclear = await sendSlicedFile({
      channel: 'bambuddy',
      filePath,
      printerId: '7',
      plate: 1,
      bambuddy: client,
      env: {},
    });
    assert.equal(unclear.status, 'unknown');
    assert.match(unclear.message, /回执不明/);
    assert.equal(posts, 1);
    const queuedClient = {
      async uploadFile() { return { id: '42' }; },
      async enqueue() { return { id: '99', plate: 1 }; },
    };
    const queued = await sendSlicedFile({
      channel: selectedChannel({ DDY_SEND_CHANNEL: 'lan' }),
      filePath,
      name: 'already.gcode.3mf',
      printerId: '7',
      plate: 2,
      bambuddy: queuedClient,
      env: {},
    });
    assert.equal(queued.status, 'queued');
    assert.equal(queued.upstreamId, '99');
    assert.match(queued.message, /已进入局域网队列/);
    assert.notEqual(queued.status, 'printing');
    assert.notEqual(queued.status, 'completed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

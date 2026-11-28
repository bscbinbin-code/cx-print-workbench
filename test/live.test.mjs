import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { mkdtempDisposable } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { dashboard, expectInputError, expectStatus, request, startServer, thumbnail, waitForCompletion } from './helpers.mjs';
import { project3mf, sampleSettings } from './project-3mf.mjs';

const token = 'fixture-only-api-key';
const printers = [
  { id: 7, name: '现场替身 7', model: 'P1S', is_active: true },
  { id: 8, name: '现场替身 8', model: 'P1S', is_active: true },
];
const slicedId = 71;
const queueId = 81;
const archiveId = 91;
const available = {
  connected: true,
  state: 'IDLE',
  awaiting_plate_clear: false,
  developer_mode: true,
};
const embeddedPrinter = 'Bambu Lab P1S 0.4 nozzle';
const embeddedProcess = 'Custom P1S Process';

function json(response, status, payload) {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(payload));
}

async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function startFakeBambuddy() {
  const state = {
    uploads: [],
    queuePosts: [],
    queues: new Map(),
    printerStatuses: new Map(),
    ambiguous: false,
    errors: [],
  };

  async function handle(request, response) {
    assert.equal(request.headers['x-api-key'], token);
    const endpoint = new URL(request.url, 'http://127.0.0.1').pathname.replace(/\/$/, '');
    const method = request.method;

    if (method === 'GET' && endpoint === '/api/v1/printers') return json(response, 200, printers);
    if (method === 'GET' && /^\/api\/v1\/printers\/(7|8)$/.test(endpoint)) {
      return json(response, 200, printers.find(item => String(item.id) === endpoint.split('/').at(-1)));
    }
    if (method === 'GET' && /^\/api\/v1\/printers\/(7|8)\/status$/.test(endpoint)) {
      const id = Number(endpoint.split('/')[4]);
      const printer = printers.find(item => item.id === id);
      const details = state.printerStatuses.get(id) ?? available;
      return json(response, 200, { id, name: printer.name, ...details });
    }
    if (method === 'POST' && endpoint === '/api/v1/library/files') {
      const upload = new Request('http://127.0.0.1/', {
        method, headers: request.headers, body: Readable.toWeb(request), duplex: 'half',
      });
      const form = await upload.formData();
      const file = form.get('file');
      assert.ok(file instanceof File);
      const bytes = Buffer.from(await file.arrayBuffer());
      const id = slicedId + state.uploads.length;
      state.uploads.push({ id, name: file.name, bytes });
      return json(response, 200, {
        id, file_type: 'gcode.3mf', filename: file.name, file_size: file.size, thumbnail_path: null,
      });
    }
    const library = /^\/api\/v1\/library\/files\/(\d+)(\/plates)?$/.exec(endpoint);
    if (method === 'GET' && library) {
      const upload = state.uploads.find(file => file.id === Number(library[1]));
      assert.ok(upload);
      const index = upload.name === 'two-plates.gcode.3mf' ? 2 : 3;
      if (library[2]) {
        return json(response, 200, {
          embedded_printer: embeddedPrinter, embedded_process: embeddedProcess, plates: [{ index }],
        });
      }
      return json(response, 200, {
        file_type: 'gcode.3mf', sliced_for_model: 'P1S',
        metadata: { nozzle_diameter: 0.4 },
      });
    }
    if (method === 'GET' && endpoint === '/api/v1/settings') {
      return json(response, 200, {
        preferred_slicer: 'bambu_studio',
        default_bed_levelling: 'auto',
        default_flow_cali: 'on',
        default_nozzle_offset_cali: 'auto',
        default_vibration_cali: true,
        default_layer_inspect: true,
        default_timelapse: false,
      });
    }
    if (method === 'POST' && endpoint === '/api/v1/queue') {
      const submitted = await readJson(request);
      state.queuePosts.push(submitted);
      if (state.ambiguous) {
        return json(response, 503, { detail: 'fixture lost the dispatch acknowledgement' });
      }
      const id = queueId + state.queues.size;
      const { printer_id, library_file_id, plate_id } = submitted;
      const archive = archiveId + state.queues.size;
      state.queues.set(id, {
        reads: 0,
        item: { id, printer_id, library_file_id, plate_id, archive_id: archive, status: 'printing' },
      });
      state.printerStatuses.set(printer_id, {
        ...available,
        state: 'RUNNING',
        progress: printer_id === 7 ? 43 : 76,
        remaining_time: 2,
        current_archive_id: printer_id === 7 ? archive + 10 : archive,
        current_plate_id: plate_id,
      });
      return json(response, 200, { id, printer_id, status: 'pending' });
    }
    const queue = /^\/api\/v1\/queue\/(\d+)$/.exec(endpoint);
    if (method === 'GET' && queue) {
      const entry = state.queues.get(Number(queue[1]));
      assert.ok(entry);
      entry.reads += 1;
      return json(response, 200, {
        ...entry.item,
        started_at: '2026-11-27T00:00:00Z',
        print_time_seconds: 90,
        completed_at: entry.item.status === 'completed' ? '2026-11-27T00:01:30Z' : null,
      });
    }
    assert.fail(`Unexpected fake Bambuddy request: ${method} ${endpoint}`);
  }

  const server = createServer((request, response) => {
    void handle(request, response).catch(error => {
      state.errors.push(error.message);
      json(response, 500, { detail: 'fixture rejected an unexpected request' });
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    state,
    url: `http://127.0.0.1:${server.address().port}`,
    stop() {
      return new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
      });
    },
  };
}

async function poll(check, failureMessage) {
  const deadline = Date.now() + 7000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(100);
  }
  assert.fail(failureMessage);
}

async function readJob(base, id) {
  const job = (await dashboard(base)).jobs.find(candidate => candidate.id === id);
  assert.ok(job);
  return job;
}

test('live application uses each selected printer’s file and reads back only its own task', { timeout: 30000 }, async t => {
  const storage = await mkdtempDisposable(join(tmpdir(), 'ddy-live-mock-'));
  const servers = [];
  const fake = await startFakeBambuddy();
  t.after(async () => {
    await Promise.all(servers.map(server => server.stop()));
    await fake.stop();
    await storage.remove();
  });

  const slicer = join(storage.path, 'fake-slicer.cmd');
  const fakeSlicer = fileURLToPath(new URL('./fake-slicer.mjs', import.meta.url));
  writeFileSync(slicer, '@echo off\r\nnode "' + fakeSlicer + '" %*\r\nexit /b %ERRORLEVEL%\r\n');
  const { base } = await startServer(storage.path, servers, {
    DDY_MODE: 'live',
    CXPRINT_CHANNEL: 'bambuddy',
    CXPRINT_SLICER: slicer,
    BAMBUDDY_URL: fake.url,
    BAMBUDDY_API_KEY: token,
    DDY_SLICE_PRESETS_JSON: '',
  }, ['--import=data:text/javascript,globalThis.CxBambuddyFixture=true']);
  const initial = await dashboard(base);
  assert.equal(initial.mode, 'live');
  assert.equal(initial.channel, 'bambuddy');
  assert.equal(initial.connectionError, null);
  assert.deepEqual(initial.printers.map(printer => printer.id).sort(), ['7', '8']);
  assert.equal(initial.models.length, 0);

  const model = expectStatus(await request(base, '/api/models', 'POST', { name: '实机接口替身' }), 201);
  const original = project3mf({
    settings: sampleSettings,
    plates: [1, 2],
    predictions: { 1: 90, 2: 120 },
    gcodePlates: [2],
    thumbnail,
  });
  const filename = 'two-plates.3mf';
  const file = expectStatus(
    await request(base, `/api/models/${model.id}/files?name=${filename}`, 'POST', original), 201,
  );
  const otherOriginal = project3mf({
    settings: { ...sampleSettings, print_settings_id: 'Second printer preset' },
    plates: [3],
    predictions: { 3: 75 },
    thumbnail,
  });
  const otherFile = expectStatus(
    await request(base, `/api/models/${model.id}/files?name=second-printer.3mf`, 'POST', otherOriginal), 201,
  );
  expectStatus(await request(base, `/api/models/${model.id}/mappings/7`, 'PUT', { fileId: file.id, plate: 2 }), 200);
  expectStatus(await request(base, `/api/models/${model.id}/mappings/8`, 'PUT', { fileId: otherFile.id, plate: 3 }), 200);
  assert.equal(fake.state.queuePosts.length, 0);

  const submission = { modelId: model.id, printerId: '7', confirmed: true, requestId: randomUUID() };
  const job = expectStatus(await request(base, '/api/jobs', 'POST', submission), 201);
  assert.equal(job.fileId, file.id);
  assert.equal(job.plate, 2);
  await poll(() => fake.state.queues.get(queueId)?.reads >= 2, 'No print status request for submitted queue item');
  assert.deepEqual(fake.state.uploads, [{ id: slicedId, name: 'two-plates.gcode.3mf', bytes: original }]);
  assert.equal(fake.state.queuePosts.length, 1);
  const print = fake.state.queuePosts[0];
  assert.equal(print.printer_id, 7);
  assert.equal(print.library_file_id, slicedId);
  assert.equal(print.plate_id, 2, 'Queue uses the selected sliced plate');
  assert.equal(print.quantity, 1);
  assert.equal(print.bed_levelling, 'auto');
  assert.equal(print.flow_cali, 'on');
  assert.equal(print.layer_inspect, true);
  assert.notEqual(print.skip_filament_check, true);
  assert.notEqual(print.manual_start, true);

  const wrongArchiveJob = await readJob(base, job.id);
  assert.notEqual(wrongArchiveJob.progress, 43);
  assert.notEqual(wrongArchiveJob.state, 'completed');
  const firstPrinter = fake.state.printerStatuses.get(7);
  const firstQueue = fake.state.queues.get(queueId);
  firstPrinter.current_archive_id = archiveId;
  firstPrinter.current_plate_id = 1;
  const readsBeforePlateMismatch = firstQueue.reads;
  await poll(() => firstQueue.reads >= readsBeforePlateMismatch + 2, 'No queue refresh while the printer reports the wrong plate');
  assert.notEqual((await readJob(base, job.id)).progress, 43);

  firstPrinter.current_plate_id = 2;
  await poll(async () => {
    const observed = await readJob(base, job.id);
    return observed.state === 'printing' && observed.progress === 43;
  }, 'The app did not associate the matching printer, archive and plate');
  const otherSubmission = { ...submission, printerId: '8', requestId: randomUUID() };
  const otherJob = expectStatus(await request(base, '/api/jobs', 'POST', otherSubmission), 201);
  assert.equal(otherJob.fileId, otherFile.id);
  assert.equal(otherJob.plate, 3);
  await poll(async () => {
    const observed = await readJob(base, otherJob.id);
    return observed.state === 'printing' && observed.progress === 76;
  }, 'The second job never reported progress from the second printer');
  assert.deepEqual(fake.state.uploads[1], { id: slicedId + 1, name: 'second-printer.gcode.3mf', bytes: otherOriginal });
  assert.equal(fake.state.queuePosts.length, 2);
  const otherPrint = fake.state.queuePosts[1];
  assert.equal(otherPrint.printer_id, 8);
  assert.equal(otherPrint.library_file_id, slicedId + 1);
  assert.equal(otherPrint.plate_id, 3);

  fake.state.queues.get(queueId + 1).item.status = 'completed';
  fake.state.printerStatuses.set(8, available);
  const otherComplete = await waitForCompletion(base, otherJob.id);
  assert.equal(otherComplete.printerName, printers[1].name);
  assert.equal((await readJob(base, job.id)).state, 'printing', 'Completing the second job must leave the first job running');

  firstQueue.item.status = 'completed';
  fake.state.printerStatuses.set(7, available);
  firstQueue.item.printer_id = 8;
  await poll(async () => (await readJob(base, job.id)).state === 'unknown',
    'A reassigned queue entry must not complete a job intended for a different physical printer');
  firstQueue.item.printer_id = 7;
  const complete = await waitForCompletion(base, job.id);
  assert.equal(complete.printerName, printers[0].name);

  fake.state.ambiguous = true;
  const uncertainSubmission = { ...submission, printerId: '8', requestId: randomUUID() };
  const uncertain = expectStatus(await request(base, '/api/jobs', 'POST', uncertainSubmission), 201);
  await poll(async () => (await readJob(base, uncertain.id)).state === 'unknown',
    'An ambiguous upstream acknowledgement was not recorded as unresolved');
  const replay = expectStatus(await request(base, '/api/jobs', 'POST', uncertainSubmission), 200);
  assert.equal(replay.id, uncertain.id);
  expectInputError(await request(base, '/api/jobs', 'POST', { ...uncertainSubmission, requestId: randomUUID() }));
  assert.equal(fake.state.queuePosts.length, 3, 'An ambiguous upstream acknowledgement never causes a second write');
  assert.equal(fake.state.queuePosts[2].printer_id, 8);
  assert.deepEqual(fake.state.errors, []);
});

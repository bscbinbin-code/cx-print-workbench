import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempDisposable } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { dashboard, expectInputError, expectStatus, make3mf, request, startServer, waitForCompletion } from './helpers.mjs';

const token = 'fixture-only-api-key';
const printers = [
  { id: 7, name: '现场替身 7', model: 'P1S', is_active: true },
  { id: 8, name: '现场替身 8', model: 'P1S', is_active: true },
];
const originalId = 51;
const sliceId = 61;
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
    slices: [],
    queuePosts: [],
    queueReads: 0,
    queueStatus: null,
    queuePrinterId: 7,
    printerStatus: null,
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
      const details = id === 7 && state.printerStatus ? state.printerStatus : available;
      return json(response, 200, { id, name: printer.name, ...details });
    }
    if (method === 'POST' && endpoint === '/api/v1/library/files') {
      const upload = new Request('http://127.0.0.1/', {
        method, headers: request.headers, body: Readable.toWeb(request), duplex: 'half',
      });
      const form = await upload.formData();
      const file = form.get('file');
      assert.ok(file instanceof File);
      state.uploads.push({ name: file.name, bytes: Buffer.from(await file.arrayBuffer()) });
      return json(response, 200, {
        id: originalId, file_type: '3mf', filename: file.name, file_size: file.size, thumbnail_path: null,
      });
    }
    if (method === 'GET' && endpoint === '/api/v1/library/files/' + originalId) {
      return json(response, 200, { sliced_for_model: 'P1S', metadata: { nozzle_diameter: 0.4 } });
    }
    if (method === 'GET' && endpoint === '/api/v1/library/files/' + slicedId) {
      return json(response, 200, {
        file_type: 'gcode.3mf', sliced_for_model: 'P1S',
        metadata: { used_embedded_settings: true, nozzle_diameter: 0.4 },
      });
    }
    if (method === 'GET' && endpoint === '/api/v1/library/files/' + originalId + '/plates') {
      return json(response, 200, {
        embedded_printer: embeddedPrinter, embedded_process: embeddedProcess,
        plates: [{ index: 1 }, { index: 2 }],
      });
    }
    if (method === 'GET' && endpoint === '/api/v1/library/files/' + slicedId + '/plates') {
      return json(response, 200, {
        embedded_printer: embeddedPrinter, embedded_process: embeddedProcess, plates: [{ index: 1 }],
      });
    }
    if (method === 'GET' && endpoint === '/api/v1/slicer/presets') {
      return json(response, 200, { standard: {
        printer: [{ id: 'fixture-printer', name: embeddedPrinter }],
        process: [{ id: 'fixture-process', name: embeddedProcess }],
        filament: [{ id: 'fixture-filament', name: 'PLA' }],
      } });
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
    if (method === 'POST' && endpoint === '/api/v1/library/files/' + originalId + '/slice') {
      state.slices.push(await readJson(request));
      return json(response, 202, { job_id: sliceId });
    }
    if (method === 'GET' && endpoint === '/api/v1/slice-jobs/' + sliceId) {
      return json(response, 200, {
        id: sliceId,
        status: 'completed',
        result: { library_file_id: slicedId, used_embedded_settings: true, print_time_seconds: 90 },
      });
    }
    if (method === 'POST' && endpoint === '/api/v1/queue') {
      state.queuePosts.push(await readJson(request));
      if (state.ambiguous) {
        return json(response, 503, { detail: 'fixture lost the dispatch acknowledgement' });
      }
      state.queueStatus = 'printing';
      state.printerStatus = {
        ...available,
        state: 'RUNNING',
        progress: 43,
        remaining_time: 2,
        current_archive_id: archiveId + 10,
        current_plate_id: 1,
      };
      return json(response, 200, { id: queueId, printer_id: 7, status: 'pending' });
    }
    if (method === 'GET' && endpoint === '/api/v1/queue/' + queueId) {
      state.queueReads += 1;
      return json(response, 200, {
        id: queueId,
        printer_id: state.queuePrinterId,
        archive_id: archiveId,
        library_file_id: slicedId,
        plate_id: 1,
        status: state.queueStatus,
        started_at: '2026-11-27T00:00:00Z',
        print_time_seconds: 90,
        completed_at: state.queueStatus === 'completed' ? '2026-11-27T00:01:30Z' : null,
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

test('live application preserves source settings and does not retry ambiguous dispatch', { timeout: 30000 }, async t => {
  const storage = await mkdtempDisposable(join(tmpdir(), 'ddy-live-mock-'));
  const servers = [];
  const fake = await startFakeBambuddy();
  t.after(async () => {
    await Promise.all(servers.map(server => server.stop()));
    await fake.stop();
    await storage.remove();
  });

  const { base } = await startServer(storage.path, servers, {
    DDY_MODE: 'live',
    BAMBUDDY_URL: fake.url,
    BAMBUDDY_API_KEY: token,
    DDY_SLICE_PRESETS_JSON: '',
  });
  const initial = await dashboard(base);
  assert.equal(initial.mode, 'live');
  assert.equal(initial.connectionError, null);
  assert.deepEqual(initial.printers.map(printer => printer.id).sort(), ['7', '8']);
  assert.equal(initial.models.length, 0);

  const model = expectStatus(await request(base, '/api/models', 'POST', { name: '实机接口替身' }), 201);
  const original = make3mf('P1S');
  const filename = 'two-plates.3mf';
  const file = expectStatus(
    await request(base, `/api/models/${model.id}/files?name=${filename}`, 'POST', original), 201,
  );
  const mapping = { fileId: file.id, plate: 2 };
  expectStatus(await request(base, `/api/models/${model.id}/mappings/7`, 'PUT', mapping), 200);
  expectStatus(await request(base, `/api/models/${model.id}/mappings/8`, 'PUT', mapping), 200);
  assert.equal(fake.state.queuePosts.length, 0);

  const submission = { modelId: model.id, printerId: '7', confirmed: true, requestId: randomUUID() };
  const job = expectStatus(await request(base, '/api/jobs', 'POST', submission), 201);
  await poll(() => fake.state.queueReads >= 2, 'No print status request for submitted queue item');
  assert.deepEqual(fake.state.uploads, [{ name: filename, bytes: original }]);
  assert.equal(fake.state.slices.length, 1);
  assert.equal(fake.state.slices[0].use_embedded_settings, true);
  assert.equal(fake.state.slices[0].plate, 2);
  assert.equal(fake.state.queuePosts.length, 1);
  const print = fake.state.queuePosts[0];
  assert.equal(print.printer_id, 7);
  assert.equal(print.library_file_id, slicedId);
  assert.equal(print.plate_id, 1, 'Queue uses the output plate, which can be renumbered');
  assert.equal(print.quantity, 1);
  assert.equal(print.bed_levelling, 'auto');
  assert.equal(print.flow_cali, 'on');
  assert.equal(print.layer_inspect, true);
  assert.notEqual(print.skip_filament_check, true);
  assert.notEqual(print.manual_start, true);

  const wrongArchiveJob = await readJob(base, job.id);
  assert.notEqual(wrongArchiveJob.progress, 43);
  assert.notEqual(wrongArchiveJob.state, 'completed');
  fake.state.printerStatus.current_archive_id = archiveId;
  fake.state.printerStatus.current_plate_id = 2;
  const readsBeforePlateMismatch = fake.state.queueReads;
  await poll(() => fake.state.queueReads >= readsBeforePlateMismatch + 2, 'No queue refresh while the printer reports the wrong plate');
  assert.notEqual((await readJob(base, job.id)).progress, 43);

  fake.state.printerStatus.current_plate_id = 1;
  await poll(async () => {
    const observed = await readJob(base, job.id);
    return observed.state === 'printing' && observed.progress === 43;
  }, 'The app did not associate the matching printer, archive and plate');
  fake.state.queueStatus = 'completed';
  fake.state.printerStatus = available;
  fake.state.queuePrinterId = 8;
  await poll(async () => (await readJob(base, job.id)).state === 'unknown',
    'A reassigned queue entry must not complete a job intended for a different physical printer');
  fake.state.queuePrinterId = 7;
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
  assert.equal(fake.state.queuePosts.length, 2, 'An ambiguous upstream acknowledgement never causes a second write');
  assert.equal(fake.state.queuePosts[1].printer_id, 8);
  assert.deepEqual(fake.state.errors, []);
});

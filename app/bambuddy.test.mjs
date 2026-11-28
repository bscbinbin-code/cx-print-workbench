import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBambuddy, modelsCompatible } from './bambuddy.mjs';

const settings = {
  preferred_slicer: 'bambu_studio', default_vibration_cali: false, default_layer_inspect: true,
  default_bed_levelling: 'on', default_flow_cali: 'auto',
};
const printer = { id: 7, name: '工作台', model: 'C12', is_active: true, access_code: 'secret' };
const prepareStatus = { connected: true, state: 'IDLE', developer_mode: true };
const upstreamFile = {
  file_type: 'gcode.3mf', sliced_for_model: 'P1S',
  metadata: { used_embedded_settings: true, nozzle_diameter: 0.4 },
};
const filePlates = {
  embedded_printer: 'Bambu Lab P1S 0.4 nozzle',
  embedded_process: 'Special Quality',
  plates: [{ index: 1 }],
};

function fakeBambuddy(overrides) {
  const responses = {
    '/api/v1/settings/': settings,
    '/api/v1/printers/': [printer],
    '/api/v1/printers/7': printer,
    '/api/v1/printers/7/status': prepareStatus,
    '/api/v1/library/files/41': { sliced_for_model: 'P1S', metadata: { nozzle_diameter: 0.4 } },
    '/api/v1/library/files/41/plates': { ...filePlates, plates: [{ index: 2 }] },
    '/api/v1/library/files/42': upstreamFile,
    '/api/v1/library/files/42/plates': filePlates,
    '/api/v1/slicer/presets': {
      standard: {
        printer: [
          { id: 'x1c', name: 'Bambu Lab X1 Carbon 0.4 nozzle' },
          { id: 'p1s-06', name: 'Bambu Lab P1S 0.6 nozzle' },
          { id: 'p1s-04', name: filePlates.embedded_printer },
        ],
        process: [{ id: 'first', name: 'Different preset' }, { id: 'special', name: filePlates.embedded_process }],
        filament: [{ id: 'pla', name: 'Generic PLA' }],
      },
    },
    '/api/v1/library/files/41/slice': () => Response.json({ job_id: 50 }, { status: 202 }),
    '/api/v1/slice-jobs/50': {
      status: 'completed',
      result: { library_file_id: 42, used_embedded_settings: true, print_time_seconds: 4680 },
    },
    '/api/v1/queue/': { id: 99 },
    '/api/v1/queue/99': { id: 99, status: 'printing', printer_id: 7, archive_id: 5, plate_id: 1, print_time_seconds: 4680 },
    ...overrides,
  };
  const calls = [];
  const adapter = createBambuddy({
    baseUrl: 'http://bambuddy.example.local', apiKey: 'private',
    async fetchImpl(url, options) {
      assert.equal(url.origin, 'http://bambuddy.example.local');
      assert.equal(options.headers.get('X-API-Key'), 'private');
      assert.equal(options.redirect, 'error');
      calls.push({ path: url.pathname, method: options.method, body: options.body && JSON.parse(options.body) });
      const result = responses[url.pathname];
      assert.ok(result, url.pathname);
      return typeof result === 'function' ? result() : Response.json(result);
    },
  });
  return { adapter, calls };
}

test('exposes printer readiness and omits the upstream access code', async () => {
  const { adapter } = fakeBambuddy();
  const devices = await adapter.listPrinters();
  assert.equal(devices[0].id, '7');
  assert.equal(devices[0].state, 'idle');
  assert.equal(JSON.stringify(devices).includes('secret'), false);
});

test('sends selected source plate using the embedded-profile path', async () => {
  const { adapter, calls } = fakeBambuddy();
  assert.deepEqual(await adapter.startSlice({ fileId: '41', plate: 2, printer }), { id: '50' });
  assert.deepEqual(calls.at(-1), {
    path: '/api/v1/library/files/41/slice', method: 'POST',
    body: {
      printer_preset: { source: 'standard', id: 'p1s-04' },
      process_preset: { source: 'standard', id: 'special' },
      filament_preset: { source: 'standard', id: 'pla' },
      use_embedded_settings: true, plate: 2, export_3mf: true,
    },
  });
  assert.deepEqual(await adapter.getSlice('50'), { state: 'completed', fileId: '42', etaSeconds: 4680 });
});

test('rejects a source for the wrong printer before starting a slice', async () => {
  const { adapter, calls } = fakeBambuddy({ '/api/v1/library/files/41': { sliced_for_model: 'X1C' } });
  await assert.rejects(adapter.startSlice({ fileId: '41', plate: 2, printer }), { statusCode: 409 });
  assert.equal(calls.some((call) => call.method === 'POST'), false);
});

test('rejects a cut whose result did not use the embedded settings', async () => {
  const { adapter } = fakeBambuddy({
    '/api/v1/slice-jobs/50': { status: 'completed', result: { library_file_id: 42, used_embedded_settings: false } },
  });
  assert.equal((await adapter.getSlice('50')).state, 'failed');
});

test('enqueues a caller-supplied gcode.3mf that Bambuddy did not slice', async () => {
  const { adapter, calls } = fakeBambuddy({
    '/api/v1/library/files/42': {
      file_type: 'gcode.3mf', sliced_for_model: 'P1S', metadata: { nozzle_diameter: 0.4 },
    },
  });
  assert.equal((await adapter.enqueue({ fileId: '42', printerId: '7', plate: 2 })).id, '99');
  assert.equal(calls.some((call) => String(call.path).includes('/slice')), false);
});

test('enqueues the actual sole output plate and preserves administrator print defaults', async () => {
  const { adapter, calls } = fakeBambuddy();
  assert.deepEqual(await adapter.enqueue({ fileId: '42', printerId: '7', plate: 2 }), { id: '99', plate: 1 });
  assert.deepEqual(calls.filter((call) => call.method === 'POST'), [{
    path: '/api/v1/queue/', method: 'POST',
    body: {
      library_file_id: 42, printer_id: 7, plate_id: 1, quantity: 1,
      bed_levelling: 'on', flow_cali: 'auto', vibration_cali: false, layer_inspect: true,
    },
  }]);
});

test('will not override pending clear-plate or an incompatible physical nozzle', async () => {
  for (const status of [
    { ...prepareStatus, awaiting_plate_clear: true },
    { ...prepareStatus, nozzles: [{ nozzle_diameter: '0.6' }] },
  ]) {
    const { adapter, calls } = fakeBambuddy({ '/api/v1/printers/7/status': status });
    await assert.rejects(adapter.enqueue({ fileId: '42', printerId: '7', plate: 2 }), { statusCode: 409 });
    assert.equal(calls.some((call) => call.method === 'POST'), false);
  }
});

test('reports an uncertain queue write without retrying', async () => {
  const { adapter, calls } = fakeBambuddy({ '/api/v1/queue/': () => new Response(null, { status: 503 }) });
  await assert.rejects(adapter.enqueue({ fileId: '42', printerId: '7', plate: 2 }), { uncertain: true });
  assert.equal(calls.filter((call) => call.method === 'POST').length, 1);
});

test('uses the actual matching printer archive before reporting print in progress', async () => {
  const unconfirmed = fakeBambuddy();
  assert.equal((await unconfirmed.adapter.getJob('99')).state, 'waiting_for_start');

  const running = fakeBambuddy({
    '/api/v1/printers/7/status': {
      connected: true, state: 'RUNNING', current_archive_id: 5, current_plate_id: 1,
      progress: 24, remaining_time: 12,
    },
  });
  assert.deepEqual(await running.adapter.getJob('99'), { state: 'printing', progress: 24, etaSeconds: 720 });

  const unrelated = fakeBambuddy({
    '/api/v1/printers/7/status': {
      connected: true, state: 'RUNNING', current_archive_id: 8, progress: 90,
    },
  });
  assert.equal((await unrelated.adapter.getJob('99')).state, 'waiting_for_start');
});

test('checks the expected printer, file and printed plate before accepting completion', async () => {
  const { adapter } = fakeBambuddy({
    '/api/v1/queue/99': { id: 99, status: 'completed', printer_id: 7, library_file_id: 42, plate_id: 1 },
  });
  const expected = { printerId: '7', fileId: '42', plate: 1 };
  for (const mismatch of [{ printerId: '8' }, { fileId: '43' }, { plate: 2 }]) {
    assert.equal((await adapter.getJob('99', { ...expected, ...mismatch })).state, 'unknown');
  }
  assert.deepEqual(await adapter.getJob('99', expected), { state: 'completed', progress: 100 });
});

test('limits the interchangeable model groups to the P1 family', () => {
  assert.equal(modelsCompatible('P1P', 'P1S'), true);
  assert.equal(modelsCompatible('P1S', 'P1P'), true);
  assert.equal(modelsCompatible('P1P', 'P1P'), true);
  assert.equal(modelsCompatible('P1P', 'X1C'), false);
  assert.equal(modelsCompatible('A1', 'A1MINI'), false);
  assert.equal(modelsCompatible(null, 'P1P'), false);
});

test('accepts a P1S project on a P1P while still rejecting an unrelated model', async () => {
  const p1p = fakeBambuddy({ '/api/v1/printers/7': { ...printer, model: 'C11' } });
  assert.equal((await p1p.adapter.enqueue({ fileId: '42', printerId: '7', plate: 2 })).id, '99');

  const x1c = fakeBambuddy({ '/api/v1/printers/7': { ...printer, model: 'X1C' } });
  await assert.rejects(x1c.adapter.enqueue({ fileId: '42', printerId: '7', plate: 2 }), { statusCode: 409 });
});

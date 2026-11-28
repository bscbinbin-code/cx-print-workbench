import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHaDispatch } from '../app/ha-dispatch.mjs';
import { selectedChannel } from '../app/send-channel.mjs';

const job = { printerId: 'second', fileId: 'model', path: 'test.gcode.3mf', jobId: 'abc', plate: 2,
  materials: { count: 2, used: [{ id: 2, type: 'PLA', color: '#00FFFF' }] } };

function fixture({ afterUpload = {}, uploadFails = false, actionCode = 200 } = {}) {
  const events = [];
  const data = { valid: true, mode: 'Local', device: 'second-ha-device', serial: 'FIXTURE02', host: '127.0.0.1',
    blocked: 'off', task: 'different-file', status: 'idle', trays: [{ type: 'PLA', empty: false, color: '#00FFFFFF', state: 'PLA' }] };
  const binding = { ip: 'sensor.ip', task: 'sensor.task', serial: 'sensor.serial', accessCode: 'fixture',
    plates: { 'model/2': [{ filament: 2, slot: 3, entity: 'sensor.tray4' }] } };
  const env = { CXPRINT_CHANNEL: 'ha-bambulab', HA_URL: 'http://ha.invalid', HA_TOKEN: 'fixture', HA_FTPS_CA: 'test.pem',
    HA_PRINT_STATUS: JSON.stringify({ second: { status: 'sensor.second', connection: 'sensor.local' } }),
    HA_PRINT_TARGETS: JSON.stringify({ second: binding }) };
  const ha = createHaDispatch({ env, upload: async info => {
    events.push({ stage: 'upload', ...info });
    if (uploadFails) throw Error('上传失败');
    Object.assign(data, afterUpload);
  }, request: async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer fixture');
    const payload = JSON.parse(options.body);
    if (url.pathname === '/api/template') {
      assert.equal(payload.variables.status, 'sensor.second');
      assert.equal(payload.variables.accessCode, undefined);
      return Response.json(data);
    }
    assert.equal(url.pathname, '/api/services/bambu_lab/print_project_file');
    events.push({ stage: 'action', ...payload });
    return Response.json([], { status: actionCode });
  } });
  return { ha, data, events, env };
}

test('HA sends only the verified plate and follows its unique file on the selected device', async () => {
  const { ha, data, events, env } = fixture();
  assert.equal(selectedChannel(env), 'ha-bambulab');
  assert.equal((await ha.readiness('first')).state, 'unavailable');
  assert.equal((await ha.readiness('second')).state, 'idle');
  const sent = await ha.send(job);
  assert.equal(sent.status, 'queued');
  assert.deepEqual(events.map(e => e.stage), ['upload', 'action']);
  assert.equal(events[0].filename, sent.upstreamId);
  assert.equal(events[1].filepath, sent.upstreamId);
  assert.equal(events[1].plate, 2);
  assert.equal(events[1].device_id, data.device);
  assert.equal(events[1].ams_mapping, '-1,3');
  data.status = 'running';
  data.progress = '24';
  data.remaining = '6';
  data.remainingUnit = 'min';
  assert.deepEqual(await ha.getJob(sent.upstreamId, job), { state: 'unknown', message: '等待目标机报告本次文件，请勿重复发单。' });
  data.task = sent.upstreamId;
  assert.deepEqual(await ha.getJob(sent.upstreamId, job), { state: 'printing', progress: 24, etaSeconds: 360 });
  data.status = 'finish';
  assert.equal((await ha.getJob(sent.upstreamId, job)).state, 'completed');
});

test('HA checks upload, device identity, control permission and live spool before requesting start', async () => {
  for (const change of [{ device: 'other' }, { serial: 'OTHER' }, { status: 'running' }, { mode: 'cloud' },
    { blocked: 'on' }, { valid: false }, { trays: [{ empty: true }] }, { trays: [{ empty: false, type: 'PETG' }] }]) {
    const { ha, events } = fixture({ afterUpload: change });
    assert.equal((await ha.send(job)).status, 'failed');
    assert.deepEqual(events.map(e => e.stage), ['upload']);
  }
  const { ha, events } = fixture({ uploadFails: true });
  assert.equal((await ha.send(job)).status, 'failed');
  assert.equal(events.length, 1);
});

test('HA keeps the file identifier after an ambiguous action response without resending', async () => {
  const { ha, events } = fixture({ actionCode: 503 });
  const sent = await ha.send(job);
  assert.equal(sent.status, 'unknown');
  assert.equal(sent.upstreamId, events[0].filename);
  assert.equal(events.filter(e => e.stage === 'action').length, 1);
  assert.equal((await fixture({ actionCode: 403 }).ha.send(job)).status, 'failed');
});

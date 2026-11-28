import test from 'node:test';
import assert from 'node:assert/strict';
import { readMonitor } from '../app/ha-monitor.mjs';

const entity = (entity_id, state, attributes = {}) => ({ entity_id, state, attributes });
const env = { HA_URL: 'http://example.invalid', HA_TOKEN: 'fixture',
  HA_PRINT_STATUS: JSON.stringify({
    a: {
      connection: 'sensor.a_mode', status: 'sensor.a_status', online: 'binary_sensor.a_online',
      task: 'sensor.a_task', progress: 'sensor.a_progress', remaining: 'sensor.a_remaining',
      trays: [{ label: 'A1', entity: 'sensor.a_tray' }, { label: 'A2', entity: 'sensor.a_empty' }],
    },
    b: { connection: 'sensor.b_mode', status: 'sensor.b_status', progress: 'sensor.b_progress', bed: 'sensor.b_bed' },
    old: 'sensor.old_status',
  }),
};

test('uses one read-only HA snapshot and keeps per-printer metrics distinct', async () => {
  const entities = [
    entity('sensor.a_mode', 'Local'), entity('sensor.a_status', 'running'), entity('binary_sensor.a_online', 'on'),
    entity('sensor.a_task', 'Case-Sensitive.gcode.3mf'), entity('sensor.a_progress', '46'),
    entity('sensor.a_remaining', '80', { unit_of_measurement: 'min' }),
    entity('sensor.a_tray', 'PLA', { empty: false, color: '#2CC5ACFF', type: 'PLA' }),
    entity('sensor.a_empty', 'Empty', { empty: true }),
    entity('sensor.b_mode', 'Local'), entity('sensor.b_status', 'pause'), entity('sensor.b_progress', '12'),
    entity('sensor.b_bed', '59.5', { unit_of_measurement: '°C' }),
    entity('sensor.private', 'fixture-secret'),
  ];
  let calls = 0;
  const request = async (url, options) => {
    calls += 1;
    assert.equal(url.pathname, '/api/states');
    assert.equal(options.headers.Authorization, 'Bearer fixture');
    assert.equal(options.method ?? 'GET', 'GET');
    return Response.json(entities);
  };
  const first = await readMonitor(env, request);
  assert.equal(calls, 1);
  assert.deepEqual(first.states, { a: 'running', b: 'pause', old: 'missing_mode' });
  assert.equal(first.details.a.progress, 46);
  assert.equal(first.details.a.task, 'Case-Sensitive.gcode.3mf');
  assert.equal(first.details.a.remainingSeconds, 4800);
  assert.deepEqual(first.details.a.trays, [
    { label: 'A1', state: 'loaded', color: '#2CC5AC', material: 'PLA' },
    { label: 'A2', state: 'empty' },
  ]);
  assert.equal(first.details.b.progress, 12);
  assert.deepEqual(first.details.b.bed, { value: 59.5, unit: '°C' });
  assert.doesNotMatch(JSON.stringify(first), /fixture-secret/);
  entities.find(e => e.entity_id === 'sensor.a_status').state = 'idle';
  assert.equal((await readMonitor(env, request)).details.a.progress, null);
  entities.find(e => e.entity_id === 'binary_sensor.a_online').state = 'off';
  entities.find(e => e.entity_id === 'sensor.b_mode').state = 'Bambu Cloud';
  const offline = await readMonitor(env, request);
  assert.deepEqual(offline.details.a, { status: 'offline' });
  assert.deepEqual(offline.details.b, { status: 'no_local' });
});

test('reports an HA auth failure without forwarding upstream response data', async () => {
  const result = await readMonitor(env, async () => Response.json({ message: 'fixture-secret' }, { status: 401 }));
  assert.match(result.message, /401/);
  assert.deepEqual(result.details, {});
  assert.doesNotMatch(JSON.stringify(result), /fixture-secret/);
});

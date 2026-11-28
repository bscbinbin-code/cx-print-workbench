import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { createLanTransport, probeLanMqtt } from '../app/lan-transport.mjs';

const first = { host: '192.0.2.10', serial: 'FIXTURE01', accessCode: 'fixture-only' };
const second = { host: '192.0.2.11', serial: 'FIXTURE02', accessCode: 'fixture-only' };

class FakeMqtt extends EventEmitter {
  subscribed = [];
  published = [];

  connect() {
    this.connected = true;
    this.emit('connect');
  }

  subscribe(topic, options, callback) {
    this.subscribed.push(topic);
    callback(null, [{ topic, qos: options.qos }]);
  }

  publish(topic, payload, options, callback) {
    this.published.push({ topic, payload: JSON.parse(payload), options });
    callback();
  }

  report(topic, payload, packet) {
    this.emit('message', topic, Buffer.from(payload), packet);
  }

  end() {
    this.connected = false;
    this.emit('close');
  }
}

function fixture(options) {
  const clients = [];
  const states = [];
  const reports = [];
  const ca = Buffer.from('fixture CA');
  const transport = createLanTransport({
    ca,
    onConnection: (...args) => states.push(args),
    onReport: (...args) => reports.push(args),
    connectImpl(config) {
      const client = new FakeMqtt();
      clients.push({ client, config });
      return client;
    },
    ...options,
  });
  return { transport, clients, states, reports, ca };
}

test('subscribes by serial over verified LAN TLS and requests only a read-only report', t => {
  const { transport, clients, states, reports, ca } = fixture();
  t.after(() => transport.close());
  transport.attach('first', first);
  transport.attach('second', second);
  const { client, config } = clients[0];
  const topic = 'device/FIXTURE01/report';
  assert.equal(config.protocol, 'mqtts');
  assert.equal(config.host, first.host);
  assert.equal(config.port, 8883);
  assert.equal(config.servername, first.serial);
  assert.equal(config.ca, ca);
  assert.equal(config.rejectUnauthorized, true);
  assert.equal(config.minVersion, 'TLSv1.2');
  assert.equal(config.maxVersion, 'TLSv1.2');
  assert.equal(config.username, 'bblp');
  assert.notEqual(config.clientId, clients[1].config.clientId);
  assert.deepEqual(client.subscribed, [topic]);
  assert.deepEqual(client.published, [{
    topic: 'device/FIXTURE01/request',
    payload: { pushing: { sequence_id: '0', command: 'pushall' } },
    options: { qos: 0, retain: false },
  }]);
  assert.deepEqual(states.map(([id, value]) => [id, value]), [['first', 'connecting'], ['second', 'connecting']]);
  const print = { command: 'push_status', gcode_state: 'RUNNING', mc_percent: 43 };
  const envelope = JSON.stringify({ print });
  client.report('device/FIXTURE02/report', envelope);
  client.report(topic, envelope, { retain: true });
  client.report(topic, '{"print":{"command":"project_file","result":"SUCCESS"}}');
  client.report(topic, 'invalid-json');
  assert.deepEqual(reports, []);
  client.report(topic, envelope);
  clients[1].client.report('device/FIXTURE02/report', '{"print":{"gcode_state":"IDLE"}}');
  assert.deepEqual(reports, [['first', print], ['second', { gcode_state: 'IDLE' }]]);
  assert.deepEqual(states.slice(-2).map(([id, value]) => [id, value]), [['first', 'online'], ['second', 'online']]);
});

test('reports one redacted offline state, resubscribes on reconnect and supports passive monitoring', t => {
  const { transport, clients, states, reports } = fixture({ requestSnapshot: false });
  t.after(() => transport.close());
  transport.attach('first', first);
  const { client } = clients[0];
  const reportTopic = 'device/FIXTURE01/report';
  client.report(reportTopic, '{"print":{"gcode_state":"RUNNING"}}');
  client.emit('error', Object.assign(new Error('fixture-only'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }));
  client.end();
  client.connect();
  client.report(reportTopic, '{"print":{"gcode_state":"RUNNING","mc_percent":55}}');
  assert.deepEqual(client.subscribed, [reportTopic, reportTopic]);
  assert.deepEqual(client.published, []);
  assert.deepEqual(states, [
    ['first', 'connecting', undefined],
    ['first', 'online', undefined],
    ['first', 'offline', 'mqtt_tls_failed'],
    ['first', 'online', undefined],
  ]);
  assert.doesNotMatch(JSON.stringify(states), /fixture-only|FIXTURE01/);
  assert.equal(reports.at(-1)[1].mc_percent, 55);
  transport.close();
  client.report(reportTopic, '{"print":{"mc_percent":56}}');
  assert.equal(reports.length, 2);
});

test('malformed targets cannot become printer subscriptions', () => {
  const { transport, clients } = fixture();
  assert.throws(() => transport.attach('host', { ...first, host: 'https://example.net' }));
  assert.throws(() => transport.attach('topic', { ...first, serial: 'FIXTURE01/+' }));
  assert.throws(() => transport.attach('certificate', { ...first, ca: '' }));
  assert.deepEqual(clients, []);
});

test('maps network refusal, timeout and unreachable errors to redacted offline reasons', t => {
  const { transport, clients, states } = fixture();
  t.after(() => transport.close());
  transport.attach('first', first);
  clients[0].client.emit('error', Object.assign(new Error('connect ECONNREFUSED 192.0.2.10:8883'), { code: 'ECONNREFUSED' }));
  assert.deepEqual(states.at(-1), ['first', 'offline', 'mqtt_connection_refused']);
  transport.attach('second', second);
  clients[1].client.emit('error', Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
  assert.deepEqual(states.at(-1), ['second', 'offline', 'mqtt_timeout']);
});

test('supports hot replace/detach and one-shot probeLanMqtt verification', async t => {
  const { transport, clients, reports } = fixture();
  t.after(() => transport.close());
  transport.attach('first', first);
  transport.replace('first', { ...first, host: '192.0.2.55' });
  assert.equal(clients.length, 2);
  assert.equal(clients[1].config.host, '192.0.2.55');
  clients[0].client.report('device/FIXTURE01/report', '{"print":{"gcode_state":"IDLE"}}');
  assert.equal(reports.length, 0);
  clients[1].client.report('device/FIXTURE01/report', '{"print":{"gcode_state":"IDLE"}}');
  assert.equal(reports.length, 1);
  assert.equal(transport.detach('first'), true);
  assert.equal(transport.detach('first'), false);

  const probeOk = await probeLanMqtt({
    ...first,
    ca: Buffer.from('fixture CA'),
    connectImpl() {
      const client = new FakeMqtt();
      queueMicrotask(() => client.report('device/FIXTURE01/report', '{"print":{"gcode_state":"IDLE"}}'));
      return client;
    },
  });
  assert.equal(probeOk.ok, true);
  assert.equal(probeOk.state, 'idle');

  const probeDenied = await probeLanMqtt({
    ...first,
    ca: Buffer.from('fixture CA'),
    connectImpl() {
      const client = new FakeMqtt();
      queueMicrotask(() => client.emit('error', Object.assign(new Error('bad password'), { code: 5 })));
      return client;
    },
  });
  assert.equal(probeDenied.ok, false);
  assert.equal(probeDenied.reason, 'mqtt_access_denied');
});

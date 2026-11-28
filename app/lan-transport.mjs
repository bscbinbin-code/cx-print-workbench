import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { connect } from 'mqtt';

// Protocol reference: greghesp/ha-bambulab v2.4.1 pybambu (MIT, ha-bambulab contributors).
// A single pushall after SUBACK requests a status snapshot. There is no generic publish API.
const statusRequest = JSON.stringify({ pushing: { sequence_id: '0', command: 'pushall' } });
const REPORT_LIMIT = 1024 * 1024;

function printReport(bytes) {
  if (bytes.length > REPORT_LIMIT) return null;
  try {
    const report = JSON.parse(bytes.toString('utf8'))?.print;
    if (!report || typeof report !== 'object' || Array.isArray(report)) return null;
    if (report.command && report.command !== 'push_status') return null;
    return Object.keys(report).length ? report : null;
  } catch {
    return null;
  }
}

function connectionReason(error) {
  const code = error?.code;
  if (code === 4 || code === 5 || code === 134 || code === 135) return 'mqtt_access_denied';
  if (error?.reasonCode === 4 || error?.reasonCode === 5) return 'mqtt_access_denied';
  if (typeof code === 'string' && /CERT|TLS|SELF_SIGNED|VERIFY_LEAF|ISSUER/.test(code)) return 'mqtt_tls_failed';
  if (code === 'ECONNREFUSED') return 'mqtt_connection_refused';
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') return 'mqtt_timeout';
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return 'mqtt_unreachable';
  return 'mqtt_unavailable';
}

export function createLanTransport({ ca, onReport, onConnection, connectImpl = connect, requestSnapshot = true } = {}) {
  const clients = new Map();
  let closed = false;

  return {
    attach(id, { host, serial, accessCode, ca: deviceCa = ca }) {
      if (closed || clients.has(id)) throw new Error('监控连接已存在或已关闭。');
      // MQTT topics are bound to the serial, and TLS independently verifies the same identity.
      if (typeof id !== 'string' || !id || typeof host !== 'string' || !isIP(host)
          || typeof serial !== 'string' || !/^[A-Z0-9]{6,32}$/i.test(serial)
          || typeof accessCode !== 'string' || !accessCode || !deviceCa) {
        throw new Error('请核对 LAN 监控的设备 ID、IP、序列号、访问码和信任证书。');
      }
      const reportTopic = 'device/' + serial + '/report';
      const requestTopic = 'device/' + serial + '/request';
      let lastState;
      function state(value, reason) {
        if (closed || !clients.has(id) || lastState === value) return;
        lastState = value;
        onConnection?.(id, value, reason);
      }
      const client = connectImpl({
        protocol: 'mqtts', host, port: 8883, username: 'bblp', password: accessCode,
        ca: deviceCa, servername: serial, rejectUnauthorized: true,
        minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2',
        clientId: 'cxp-' + randomUUID().replaceAll('-', '').slice(0, 18),
        protocolVersion: 4, clean: true, manualConnect: true,
        reconnectPeriod: 5000, connectTimeout: 10000, keepalive: 30,
        resubscribe: false, queueQoSZero: false,
      });
      clients.set(id, client);
      state('connecting');

      client.on('connect', () => {
        if (closed || clients.get(id) !== client) return;
        client.subscribe(reportTopic, { qos: 0 }, (error, granted) => {
          if (closed || clients.get(id) !== client || !client.connected) return;
          if (error || !granted?.some(subscription => subscription.topic === reportTopic && subscription.qos === 0)) {
            state('offline', 'mqtt_subscription_failed');
            return;
          }
          if (requestSnapshot) {
            client.publish(requestTopic, statusRequest, { qos: 0, retain: false }, () => {});
          }
        });
      });
      client.on('message', (topic, bytes, packet) => {
        if (closed || clients.get(id) !== client || topic !== reportTopic || packet?.retain) return;
        const report = printReport(bytes);
        if (report) {
          state('online');
          onReport?.(id, report);
        }
      });
      client.on('error', error => {
        if (clients.get(id) !== client) return;
        state('offline', connectionReason(error));
      });
      client.on('close', () => {
        if (clients.get(id) !== client) return;
        state('offline', 'mqtt_disconnected');
      });
      client.connect();
    },
    detach(id) {
      const existing = clients.get(id);
      if (!existing) return false;
      clients.delete(id);
      existing.end(true);
      return true;
    },
    replace(id, target) {
      this.detach(id);
      if (!closed) this.attach(id, target);
    },
    close() {
      closed = true;
      for (const client of clients.values()) client.end(true);
      clients.clear();
    },
  };
}

/**
 * Perform a one-shot read-only MQTTS connection and pushall probe for a single printer.
 */
export function probeLanMqtt({ host, serial, accessCode, ca, timeoutMs = 6000, connectImpl = connect } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const started = Date.now();
    let timer;
    let transport;
    function finish(result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      transport?.close();
      resolve({ ...result, latencyMs: Date.now() - started });
    }
    try {
      transport = createLanTransport({
        ca,
        connectImpl,
        requestSnapshot: true,
        onReport(_id, report) {
          finish({ ok: true, state: String(report.gcode_state ?? 'unknown').toLowerCase() });
        },
        onConnection(_id, value, reason) {
          if (value === 'offline') finish({ ok: false, reason: reason || 'mqtt_unavailable' });
        },
      });
      timer = setTimeout(() => finish({ ok: false, reason: 'mqtt_timeout' }), timeoutMs);
      transport.attach('probe', { host, serial, accessCode, ca });
    } catch (error) {
      finish({ ok: false, reason: 'invalid_config', message: error.message });
    }
  });
}

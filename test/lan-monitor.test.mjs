import assert from 'node:assert/strict';
import { mkdtempDisposable, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLanMonitor, inspectLanConfig } from '../app/lan-monitor.mjs';

test('LAN reports retain partial fields, redact credentials and emit transitions per printer', async () => {
  const dir = await mkdtempDisposable(join(tmpdir(), 'cx-lan-monitor-'));
  try {
    const ca = join(dir.path, 'example.pem');
    await writeFile(ca, 'fixture only');
    const targets = {
      a: { host: '127.0.0.1', serial: 'FIXTURE01', accessCode: 'secret-a' },
      b: { host: '127.0.0.2', serial: 'FIXTURE02', accessCode: 'secret-b', camera: false },
    };
    const printers = [{ id: 'a', model: 'X2D' }, { id: 'b', model: 'P1S' }];
    let transport;
    let age = 0;
    const lan = createLanMonitor({
      env: { CXPRINT_LAN_CA: ca, CXPRINT_LAN_DEVICES: JSON.stringify(targets) },
      transportFactory(callbacks) {
        transport = callbacks;
        return { attach() {}, close() {} };
      },
      captureFrame: async () => ({ bytes: Buffer.from('sample'), type: 'image/jpeg', capturedAt: new Date(Date.now() - age).toISOString() }),
    });
    assert.equal(lan.dashboard(printers).details.a.online, false);
    transport.onReport('a', { gcode_state: 'IDLE' });
    transport.onReport('b', { gcode_state: 'IDLE' });
    transport.onReport('a', {
      gcode_state: 'RUNNING', subtask_name: 'target.3mf', subtask_id: 'job-a', mc_remaining_time: 3, mc_percent: 35,
      stg_cur: 1, spd_lvl: 2, spd_mag: 100, cooling_fan_speed: '15', wifi_signal: '-54dBm',
      lights_report: [{ node: 'chamber_light', mode: 'on' }],
      ams: { tray_now: '1', ams: [{ id: 0, humidity_raw: 24, tray: [
        { id: 0, tray_type: 'PETG', tray_color: 'FF0000FF', remain: 60 },
        { id: 1, tray_type: 'PLA', tray_color: 'FFFFFFFF', remain: 85 },
      ] }] },
      device: { ctc: { info: { temp: (55 << 16) | 41 } }, extruder: { state: 18,
        info: [{ id: 0, temp: 130 }, { id: 1, temp: (220 << 16) | 224 }] } },
    });
    transport.onReport('a', { layer_num: 18, total_layer_num: 80, hms: [{ attr: 0x07000100, code: 0x00010007 }] });
    const view = lan.dashboard(printers);
    assert.equal(view.details.a.task, 'target.3mf');
    assert.equal(view.details.a.progress, 35);
    assert.equal(view.details.a.remainingSeconds, 180);
    assert.equal(view.details.a.currentLayer, 18);
    assert.equal(view.details.a.chamber.value, 41);
    assert.equal(view.details.a.chamber.target, 55);
    assert.equal(view.details.a.nozzle.value, 224);
    assert.equal(view.details.a.nozzle.target, 220);
    assert.equal(view.details.a.nozzles[1].active, true);
    assert.equal(view.details.a.fans.partPercent, 100);
    assert.equal(view.details.a.speed.label, '标准');
    assert.equal(view.details.a.stageLabel, '自动调平');
    assert.equal(view.details.a.chamberLight, 'on');
    assert.equal(view.details.a.amsUnits[0].humidityRaw, 24);
    assert.equal(view.details.a.amsUnits[0].trays[1].active, true);
    assert.match(view.details.a.errors[0].description, /AMS/);
    assert.equal(view.details.b.status, 'idle');
    assert.doesNotMatch(JSON.stringify(view), /secret-|FIXTURE0/);
    assert.deepEqual(lan.events().map(event => event.type), ['print_started', 'filament_alert']);
    transport.onReport('a', { gcode_state: 'FINISH' });
    assert.equal(lan.events(2)[0].type, 'print_finished');
    transport.onConnection('a', 'offline', 'mqtt_disconnected');
    assert.equal(lan.events(3)[0].type, 'device_offline');
    assert.equal(lan.dashboard(printers).details.a.progress, undefined);
    assert.equal((await lan.capture('a')).type, 'image/jpeg');
    age = 9000;
    assert.equal(await lan.capture('a'), null);
    assert.equal(await lan.capture('b'), null);
    lan.close();
  } finally {
    await dir.remove();
  }
});

test('inspectLanConfig reports clear field diagnostics without leaking credentials', async () => {
  const dir = await mkdtempDisposable(join(tmpdir(), 'cx-lan-config-'));
  try {
    assert.match(inspectLanConfig({ CXPRINT_LAN_DEVICES: '{bad' }).message, /JSON/);
    assert.match(inspectLanConfig({
      CXPRINT_LAN_DEVICES: JSON.stringify({ p1: { host: 'not-an-ip', serial: 'FIXTURE01', accessCode: 'secret' } }),
    }).message, /设备「p1」的局域网 IP/);
    const badResult = inspectLanConfig({
      CXPRINT_LAN_DEVICES: JSON.stringify({ p1: { host: '192.0.2.99', serial: 'FIXTURE99', accessCode: 'secret-pass' } }),
      CXPRINT_LAN_CA: join(dir.path, 'missing.pem'),
    });
    assert.match(badResult.message, /无法读取局域网监控信任证书/);
    assert.doesNotMatch(badResult.message, /192\.0\.2\.99|FIXTURE99|secret-pass/);

    const derCa = join(dir.path, 'der.cer');
    await writeFile(derCa, Buffer.from([0x30, 0x82, 0x01, 0x00]));
    const derResult = inspectLanConfig({
      CXPRINT_LAN_DEVICES: JSON.stringify({ p1: { host: '192.0.2.99', serial: 'FIXTURE99', accessCode: 'secret-pass' } }),
      CXPRINT_LAN_CA: derCa,
    });
    assert.match(derResult.message, /PEM 格式/);
  } finally {
    await dir.remove();
  }
});

test('createLanMonitor supports reloadTargets and testPrinter diagnostics', async () => {
  const dir = await mkdtempDisposable(join(tmpdir(), 'cx-lan-reload-'));
  try {
    const ca = join(dir.path, 'ca.pem');
    await writeFile(ca, '-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----\n');
    const attached = [];
    const detached = [];
    const lan = createLanMonitor({
      env: { CXPRINT_LAN_CA: ca },
      transportFactory() {
        return {
          attach(id, target) { attached.push({ id, host: target.host, hasCa: Boolean(target.ca) }); },
          replace(id, target) { attached.push({ id, host: target.host, hasCa: Boolean(target.ca), replaced: true }); },
          detach(id) { detached.push(id); },
          close() {},
        };
      },
      probeMqtt: async () => ({ ok: true, state: 'idle', latencyMs: 12 }),
      captureFrame: async () => ({ bytes: Buffer.from('jpeg-bytes'), type: 'image/jpeg', capturedAt: new Date().toISOString() }),
    });
    const printerList = [{ id: 'p1', name: 'X2DOOM', model: 'X2D' }, { id: 'p2', name: 'BadIP', model: 'P1S' }];
    assert.equal(lan.dashboard(printerList).details.p1.status, 'unconfigured');
    lan.reloadTargets({
      p1: { host: '192.0.2.10', serial: 'FIXTURE10', accessCode: 'secret-10', camera: true },
      p2: { host: 'bad-ip', serial: 'FIXTURE20', accessCode: 'secret-20' },
    }, printerList);
    assert.deepEqual(attached, [{ id: 'p1', host: '192.0.2.10', hasCa: true }]);
    const view = lan.dashboard(printerList);
    assert.equal(view.details.p2.status, 'invalid_config');
    assert.match(view.details.p2.message, /设备「p2」/);
    assert.doesNotMatch(JSON.stringify(view), /secret-20|FIXTURE20/);

    const probeResult = await lan.testPrinter(printerList[0]);
    assert.equal(probeResult.ok, true);
    assert.equal(probeResult.mqtt.ok, true);
    assert.equal(probeResult.camera.ok, true);
    assert.doesNotMatch(JSON.stringify(probeResult), /secret-10|FIXTURE10|192\.0\.2\.10/);

    lan.reloadTargets({}, printerList);
    assert.deepEqual(detached, ['p1']);
    lan.close();
  } finally {
    await dir.remove();
  }
});

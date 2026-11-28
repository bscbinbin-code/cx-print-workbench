import assert from 'node:assert/strict';
import { mkdtempDisposable, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLanMonitor } from '../app/lan-monitor.mjs';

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
      device: { ctc: { info: { temp: (55 << 16) | 41 } }, extruder: { state: 18,
        info: [{ id: 0, temp: 130 }, { id: 1, temp: 224 }] } },
    });
    transport.onReport('a', { layer_num: 18, total_layer_num: 80, hms: [{ attr: 0x07000100, code: 0x00010007 }] });
    const view = lan.dashboard(printers);
    assert.equal(view.details.a.task, 'target.3mf');
    assert.equal(view.details.a.progress, 35);
    assert.equal(view.details.a.remainingSeconds, 180);
    assert.equal(view.details.a.currentLayer, 18);
    assert.equal(view.details.a.chamber.value, 41);
    assert.equal(view.details.a.nozzle.value, 224);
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

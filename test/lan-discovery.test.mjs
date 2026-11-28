import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { discoverLanPrinters, parseSsdpResponse } from '../app/lan-discovery.mjs';
import { createNotificationQueue } from '../app/notifications.mjs';

test('parseSsdpResponse parses Bambu printer announcements and ignores unrelated SSDP', () => {
  const sample = [
    'HTTP/1.1 200 OK',
    'Location: 192.0.2.42',
    'ST: urn:bambulab-com:device:3dprinter:1',
    'USN: 01P00A000000001',
    'DevName.bambu.com: Studio-P1S',
    'DevModel.bambu.com: C12',
    'DevVersion.bambu.com: 01.07.00.00',
    'DevConnect.bambu.com: lan',
  ].join('\r\n');
  const parsed = parseSsdpResponse(sample, '192.0.2.42');
  assert.deepEqual(parsed, {
    host: '192.0.2.42',
    serial: '01P00A000000001',
    name: 'Studio-P1S',
    model: 'P1S',
    version: '01.07.00.00',
    connectMode: 'lan',
  });

  const nonBambu = [
    'NOTIFY * HTTP/1.1',
    'NT: urn:schemas-upnp-org:device:MediaServer:1',
    'USN: uuid:1234',
  ].join('\r\n');
  assert.equal(parseSsdpResponse(nonBambu, '192.0.2.99'), null);
});

test('discoverLanPrinters sends SSDP probes and deduplicates devices by serial', async () => {
  const sent = [];
  const multicastIfaces = [];
  const fakeSocket = () => {
    const emitter = new EventEmitter();
    emitter.setBroadcast = () => {};
    emitter.setMulticastInterface = (addr) => multicastIfaces.push(addr);
    emitter.addMembership = () => {};
    emitter.close = () => {};
    emitter.bind = (port, addressOrCb, maybeCb) => {
      const cb = typeof addressOrCb === 'function' ? addressOrCb : maybeCb;
      queueMicrotask(() => {
        cb();
        if (port === 0) {
          emitter.emit('message', Buffer.from([
            'NOTIFY * HTTP/1.1',
            'Location: 192.0.2.77',
            'NT: urn:bambulab-com:device:3dprinter:1',
            'USN: 03W00A000000077',
            'DevName.bambu.com: X2DOOM',
            'DevModel.bambu.com: X2D',
          ].join('\r\n')), { address: '192.0.2.77' });
          emitter.emit('message', Buffer.from([
            'NOTIFY * HTTP/1.1',
            'Location: 192.0.2.77',
            'NT: urn:bambulab-com:device:3dprinter:1',
            'USN: 03W00A000000077',
            'DevName.bambu.com: X2DOOM',
            'DevModel.bambu.com: X2D',
          ].join('\r\n')), { address: '192.0.2.77' });
        }
      });
    };
    emitter.send = (buf, port, addr) => sent.push({ port, addr, text: buf.toString('ascii') });
    return emitter;
  };
  const devices = await discoverLanPrinters({
    timeoutMs: 25,
    createSocketImpl: fakeSocket,
    interfaces: ['192.0.2.10', '198.51.100.10'],
  });
  assert.equal(devices.length, 1);
  assert.equal(devices[0].name, 'X2DOOM');
  assert.equal(devices[0].model, 'X2D');
  assert.deepEqual(multicastIfaces, ['192.0.2.10', '198.51.100.10']);
  assert.equal(sent.some(item => item.port === 2021 && item.text.includes('M-SEARCH')), true);
});

test('notification queue maintains cursor ordering', () => {
  const queue = createNotificationQueue();
  const first = queue.push('job_started', { jobId: 'j1' });
  const second = queue.push('job_completed', { jobId: 'j1' });
  assert.equal(first.id, 1);
  assert.equal(second.id, 2);
  assert.deepEqual(queue.list(0).map(e => e.type), ['job_started', 'job_completed']);
  assert.deepEqual(queue.list(1).map(e => e.type), ['job_completed']);
});

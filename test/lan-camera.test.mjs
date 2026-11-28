import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { cameraTransport, captureLanCamera } from '../app/lan-camera.mjs';

const target = { model: 'Bambu Lab A1 mini', host: '192.0.2.2', serial: 'FIXTURECAM1', accessCode: 'fixture' };
const jpeg = value => Buffer.from([0xff, 0xd8, 0xff, 0xe0, value, 0xff, 0xd9]);
const pack = image => {
  const header = Buffer.alloc(16);
  header.writeUInt32LE(image.length);
  return Buffer.concat([header, image]);
};

function fixture(onWrite, authorized = true) {
  const socket = new EventEmitter();
  socket.authorized = authorized;
  socket.destroy = () => socket.emit('close');
  socket.write = onWrite;
  return {
    ca: 'test stub',
    connectTls(opts) {
      assert.equal(opts.port, 6000);
      assert.equal(opts.host, target.host);
      assert.equal(opts.servername, target.serial);
      assert.equal(opts.rejectUnauthorized, true);
      queueMicrotask(() => socket.emit('secureConnect'));
      return socket;
    },
    socket,
  };
}

test('selects the documented camera transport for a known model', () => {
  for (const model of ['A1', 'Bambu Lab A1 mini', 'P1P', 'P1S', 'C12'])
    assert.equal(cameraTransport(model), 'jpeg');
  for (const model of ['X2D', 'Bambu Lab X2D 0.4 nozzle', 'H2D', 'P2S', 'O1D', 'N6'])
    assert.equal(cameraTransport(model), 'rtsps');
  assert.equal(cameraTransport('unrecognized'), null);
});

test('uses verified printer identity, discards the buffered JPEG and records receive time', async () => {
  const first = pack(jpeg(1));
  const next = pack(jpeg(2));
  const transport = fixture(packet => {
    assert.equal(packet.length, 80);
    assert.equal(packet.subarray(16, 20).toString('ascii'), 'bblp');
    assert.equal(packet.subarray(48, 55).toString('ascii'), target.accessCode);
    transport.socket.emit('data', first.subarray(0, 11));
    transport.socket.emit('data', Buffer.concat([first.subarray(11), next]));
  });
  const started = Date.now();
  const frame = await captureLanCamera(target, transport);
  assert.deepEqual(frame.bytes, jpeg(2));
  assert.equal(frame.type, 'image/jpeg');
  assert(Date.parse(frame.capturedAt) >= started);
});

test('withholds authentication when TLS identity fails and rejects a stale-only connection', async () => {
  await assert.rejects(captureLanCamera(target, fixture(() => assert.fail('auth packet was sent'), false)),
    { code: 'CAMERA_IDENTITY' });
  const transport = fixture(() => {
    transport.socket.emit('data', pack(jpeg(1)));
    transport.socket.emit('close');
  });
  await assert.rejects(captureLanCamera(target, transport), { code: 'CAMERA_NO_FRESH_FRAME' });
});

test('RTSPS requires a suitable TLS build and config, and never exposes FFmpeg credential diagnostics', async () => {
  const x2d = { ...target, model: 'X2D' };
  await assert.rejects(captureLanCamera(x2d), { code: 'CAMERA_RTSPS_SETUP' });
  const options = { caPath: 'fixture.pem', ffmpegPath: 'fixture.exe' };
  let verified;
  await assert.rejects(captureLanCamera(x2d, { ...options, exec: async (path, args, execOpts) => {
    if (args[0] === '-version') return { stdout: 'ffmpeg version 8.1.1\nconfiguration: --enable-gnutls\n' };
    assert.equal(execOpts.env.FFREPORT, undefined);
    verified = args[args.indexOf('-verifyhost') + 1];
    assert.equal(args[args.indexOf('-tls_verify') + 1], '1');
    throw new Error(args.join(' '));
  }}), err => err.code === 'CAMERA_RTSPS_CAPTURE' && !err.message.includes(target.accessCode));
  assert.equal(verified, target.serial);
  await assert.rejects(captureLanCamera(x2d, { ...options, exec: async () => ({
    stdout: 'ffmpeg version 8.1\nconfiguration: --enable-openssl\n',
  }) }), { code: 'CAMERA_FFMPEG_TLS' });
});

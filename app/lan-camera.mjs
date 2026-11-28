import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { connect } from 'node:tls';
import { promisify } from 'node:util';
import { knownModel } from './models.mjs';

const runFile = promisify(execFile);
const jpegModels = new Set(['A1', 'A1MINI', 'A2L', 'P1P', 'P1S']);
const rtspsModels = new Set(['X1', 'X1C', 'X1E', 'P2S', 'X2D', 'H2D', 'H2DPRO', 'H2S', 'H2C', 'H3C']);
const maxJpegBytes = 5 * 1024 * 1024;
const ffmpegChecks = new Map();
const ffmpegEnvironment = () => Object.fromEntries(Object.entries(process.env)
  .filter(([key]) => /^(path|systemroot|windir|temp|tmp|lang)$/i.test(key)));

export function cameraTransport(model) {
  const canonical = knownModel(String(model ?? ''));
  if (canonical) {
    if (jpegModels.has(canonical)) return 'jpeg';
    if (rtspsModels.has(canonical)) return 'rtsps';
  }
  const name = String(model ?? '').toLowerCase().replace(/^bambu\s+lab\s+/, '').replace(/[^a-z0-9]/g, '').toUpperCase();
  if (jpegModels.has(name)) return 'jpeg';
  if (rtspsModels.has(name) || name === 'X1CARBON' || name === 'P3C') return 'rtsps';
  return null;
}

function cameraError(code, message) {
  return Object.assign(new Error(message), { code });
}

function jpegFrame(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 4 || bytes.length > maxJpegBytes ||
      bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) {
    throw cameraError('CAMERA_INVALID_FRAME', '打印机相机未返回完整 JPEG。');
  }
  return { bytes, type: 'image/jpeg', capturedAt: new Date().toISOString() };
}

// Adapted from ha-bambulab's MIT-licensed ChamberImageThread. See lan-camera.NOTICE.md.
function cameraLogin(accessCode) {
  const packet = Buffer.alloc(80);
  packet.writeUInt32LE(64, 0);
  packet.writeUInt32LE(0x3000, 4);
  packet.write('bblp', 16, 'ascii');
  packet.write(accessCode, 48, 'ascii');
  return packet;
}

function captureJpeg(target, { ca, timeoutMs, connectTls }) {
  return new Promise((resolve, reject) => {
    let socket;
    try {
      socket = connectTls({ host: target.host, port: 6000, servername: target.serial,
        ca, rejectUnauthorized: true });
    } catch {
      reject(cameraError('CAMERA_CONNECTION', '无法建立打印机相机的 TLS 连接。'));
      return;
    }
    let buffered = Buffer.alloc(0);
    let receivedInitial = false;
    let done = false;
    const timer = setTimeout(() => {
      finish(cameraError('CAMERA_TIMEOUT', '打印机未及时返回新画面。'));
    }, timeoutMs);

    function finish(error, frame) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(frame);
    }

    socket.once('secureConnect', () => {
      if (!socket.authorized) {
        finish(cameraError('CAMERA_IDENTITY', '打印机相机证书验证失败。'));
        return;
      }
      socket.write(cameraLogin(target.accessCode));
    });
    socket.on('error', () => finish(cameraError('CAMERA_CONNECTION', '打印机相机 TLS 连接失败。请核对设备地址、序列号和信任证书。')));
    socket.once('close', () => finish(cameraError('CAMERA_NO_FRESH_FRAME', '相机连接结束，未收到新画面。')));
    socket.on('data', chunk => {
      if (done) return;
      buffered = Buffer.concat([buffered, chunk]);
      while (buffered.length >= 16) {
        const bytes = buffered.readUInt32LE(0);
        if (bytes < 4 || bytes > maxJpegBytes) {
          finish(cameraError('CAMERA_INVALID_FRAME', '打印机相机帧长度无效。'));
          return;
        }
        if (buffered.length < 16 + bytes) return;
        try {
          const frame = jpegFrame(Buffer.from(buffered.subarray(16, 16 + bytes)));
          buffered = buffered.subarray(16 + bytes);
          // Some firmware sends a previously buffered frame when the socket opens.
          if (receivedInitial) {
            finish(null, frame);
            return;
          }
          receivedInitial = true;
        } catch (error) {
          finish(error);
          return;
        }
      }
    });
  });
}

async function verifyFfmpeg(ffmpegPath, exec) {
  let result;
  try {
    result = await exec(ffmpegPath, ['-version'], { timeout: 5000, windowsHide: true, env: ffmpegEnvironment() });
  } catch {
    throw cameraError('CAMERA_FFMPEG_UNAVAILABLE', '未找到可运行的 FFmpeg。');
  }
  const version = /^ffmpeg version n?(\d+)\.(\d+)/im.exec(result.stdout);
  if (!version || Number(version[1]) * 100 + Number(version[2]) < 801 ||
      !/(?:^|\s)--enable-gnutls(?:\s|$)/m.test(result.stdout)) {
    throw cameraError('CAMERA_FFMPEG_TLS', 'RTSPS 相机需要支持证书主机名验证的 FFmpeg 8.1+（GnuTLS 构建）。');
  }
}

async function captureRtsps(target, { caPath, ffmpegPath, timeoutMs, exec }) {
  if (!caPath || !ffmpegPath) {
    throw cameraError('CAMERA_RTSPS_SETUP', 'RTSPS 相机需要本地打印机 CA 文件和 FFmpeg 路径。');
  }
  if (exec === runFile) {
    if (!ffmpegChecks.has(ffmpegPath)) {
      ffmpegChecks.set(ffmpegPath, verifyFfmpeg(ffmpegPath, exec).catch(error => {
        ffmpegChecks.delete(ffmpegPath);
        throw error;
      }));
    }
    await ffmpegChecks.get(ffmpegPath);
  } else {
    await verifyFfmpeg(ffmpegPath, exec);
  }
  const host = isIP(target.host) === 6 ? '[' + target.host + ']' : target.host;
  const url = 'rtsps://bblp:' + encodeURIComponent(target.accessCode) + '@' + host + ':322/streaming/live/1';
  // The input URL contains local credentials. Discard process errors and never log the arguments.
  let stdout;
  try {
    ({ stdout } = await exec(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-nostdin',
      '-protocol_whitelist', 'tcp,tls,rtsp,rtsps,rtp', '-rtsp_transport', 'tcp',
      '-tls_verify', '1', '-ca_file', caPath, '-verifyhost', target.serial,
      '-i', url, '-map', '0:v:0', '-vf', 'select=gte(n\\,1)', '-frames:v', '1',
      '-c:v', 'mjpeg', '-f', 'image2pipe', 'pipe:1',
    ], { timeout: timeoutMs, encoding: 'buffer', maxBuffer: maxJpegBytes, windowsHide: true,
      env: ffmpegEnvironment() }));
  } catch {
    throw cameraError('CAMERA_RTSPS_CAPTURE', 'RTSPS 相机取帧失败。请核对实况设置、设备身份、信任证书及访问码。');
  }
  return jpegFrame(stdout);
}

export async function captureLanCamera(target, { ca, caPath, ffmpegPath, timeoutMs = 12000,
  connectTls = connect, exec = runFile } = {}) {
  const transport = cameraTransport(target?.model);
  if (!transport) throw cameraError('CAMERA_UNSUPPORTED', '该机型没有配置相机传输方式。');
  if (!isIP(target.host) || !/^[a-z\d]{1,64}$/i.test(target.serial ?? '') ||
      typeof target.accessCode !== 'string' || !/^[\x21-\x7e]{1,32}$/.test(target.accessCode)) {
    throw cameraError('CAMERA_CONFIG', '请核对打印机 IP、序列号和相机访问码。');
  }
  if (transport === 'rtsps') return captureRtsps(target, { caPath, ffmpegPath, timeoutMs, exec });
  if (!ca && caPath) {
    ca = await readFile(caPath).catch(() => {
      throw cameraError('CAMERA_CA_REQUIRED', '无法读取可信打印机 CA 文件。');
    });
  }
  if (!ca) throw cameraError('CAMERA_CA_REQUIRED', '请配置可信打印机 CA 证书。');
  return captureJpeg(target, { ca, timeoutMs, connectTls });
}

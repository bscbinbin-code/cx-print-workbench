// Reads the Bambu Connect login session from this machine instead of asking the
// operator for an account password.
//
// Bambu Connect is an Electron app: it keeps an AES-256-GCM key in its "Local
// State" (wrapped with Windows DPAPI for this user) and the session token in
// secure-config.json (v10 blob). Both are decrypted in memory here and used for
// one read-only device-list request. Nothing is written to disk or logged.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createDecipheriv } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const UNWRAP_SCRIPT = fileURLToPath(new URL('./connect-session.ps1', import.meta.url));
const HOSTS = ['https://api.bambulab.cn', 'https://api.bambulab.com'];

export class SessionError extends Error {
  constructor(message, statusCode = 502) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function connectProfileDir(appData = process.env.APPDATA) {
  return path.join(appData || '', 'Bambu Connect');
}

export function decryptSessionToken(storageKey, tokenBase64) {
  const blob = Buffer.from(tokenBase64, 'base64');
  if (blob.subarray(0, 3).toString() !== 'v10') throw new SessionError('Bambu Connect 的会话格式已变化，无法读取。', 409);
  const nonce = blob.subarray(3, 15);
  const tag = blob.subarray(blob.length - 16);
  const body = blob.subarray(15, blob.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', storageKey, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}

async function unwrapStorageKey(encryptedKeyBase64, { execImpl = run, platform = process.platform } = {}) {
  if (platform !== 'win32') throw new SessionError('读取 Bambu Connect 登录态需要 Windows。', 400);
  const { stdout } = await execImpl(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', UNWRAP_SCRIPT],
    { timeout: 20000, windowsHide: true, env: { ...process.env, CXPRINT_CONNECT_KEY: encryptedKeyBase64 } },
  );
  const key = Buffer.from(String(stdout).trim(), 'base64');
  if (key.length !== 32) throw new SessionError('Bambu Connect 的存储密钥读取失败。', 502);
  return key;
}

export async function readConnectToken({ dir = connectProfileDir(), execImpl, platform } = {}) {
  let state;
  let config;
  try {
    state = JSON.parse(readFileSync(path.join(dir, 'Local State'), 'utf8'));
    config = JSON.parse(readFileSync(path.join(dir, 'secure-config.json'), 'utf8'));
  } catch {
    throw new SessionError('没有找到 Bambu Connect 的登录数据，请先打开并登录 Bambu Connect。', 409);
  }
  const encryptedKey = state?.os_crypt?.encrypted_key;
  const token = config?.token;
  if (!encryptedKey || !token) throw new SessionError('Bambu Connect 还没有登录账号，请先在客户端登录一次。', 409);
  const key = await unwrapStorageKey(encryptedKey, { execImpl, platform });
  return decryptSessionToken(key, token);
}

export function mapDevices(payload) {
  const rows = Array.isArray(payload?.devices) ? payload.devices : [];
  const seen = new Set();
  const devices = [];
  for (const row of rows) {
    const name = String(row?.name ?? row?.dev_name ?? row?.device_name ?? '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const model = String(row?.dev_product_name ?? row?.dev_model_name ?? row?.dev_model ?? row?.model ?? '').trim();
    const online = typeof row?.online === 'boolean' ? row.online
      : typeof row?.dev_online === 'boolean' ? row.dev_online : null;
    devices.push({ name, model, online });
  }
  return devices;
}

export async function listConnectDevices({ token, fetchImpl = fetch, hosts = HOSTS } = {}) {
  let lastError = null;
  for (const host of hosts) {
    try {
      const response = await fetchImpl(host + '/v1/iot-service/api/user/bind', {
        headers: { Authorization: 'Bearer ' + token },
      });
      if (!response.ok) {
        lastError = new SessionError('拓竹云返回 HTTP ' + response.status + '，请重新打开 Bambu Connect 后再试。', 502);
        continue;
      }
      const payload = await response.json().catch(() => null);
      const devices = mapDevices(payload);
      if (!devices.length) throw new SessionError('这个账号下没有找到设备。', 404);
      return devices;
    } catch (error) {
      if (error instanceof SessionError && error.statusCode === 404) throw error;
      lastError = error instanceof SessionError ? error
        : new SessionError('无法连接拓竹云：' + (error?.message || '网络错误'), 502);
    }
  }
  throw lastError || new SessionError('无法读取拓竹账号设备。', 502);
}

export async function accountDevicesFromConnect(options = {}) {
  const token = await readConnectToken(options);
  return listConnectDevices({ ...options, token });
}

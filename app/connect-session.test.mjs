import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { SessionError, decryptSessionToken, listConnectDevices, mapDevices } from './connect-session.mjs';

function encryptToken(key, plaintext) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.from('v10'), nonce, body, cipher.getAuthTag()]).toString('base64');
}

const bind = {
  devices: [
    { dev_id: '01S00A2C0502533', name: ' A1 6号机 ', dev_model_name: 'C12', online: true },
    { dev_id: '0947BJ632800446', name: 'A1mini 五号机量产型', dev_product_name: 'H2D', online: false },
    { name: 'A1 6号机' },
  ],
};

test('decrypts the v10 session blob that Bambu Connect stores', () => {
  const key = randomBytes(32);
  const token = 'AQDl7iJC2TJ2SxIkerB_jJaSsRM9I6B7ItZINSVS';
  assert.equal(decryptSessionToken(key, encryptToken(key, token)), token);
});

test('rejects a session blob with the wrong storage key', () => {
  const token = 'session-token';
  const blob = encryptToken(randomBytes(32), token);
  assert.throws(() => decryptSessionToken(randomBytes(32), blob));
});

test('maps the account device list and trims duplicate names', () => {
  assert.deepEqual(mapDevices(bind), [
    { name: 'A1 6号机', model: 'C12', online: true },
    { name: 'A1mini 五号机量产型', model: 'H2D', online: false },
  ]);
});

test('reads devices with the session token and falls back to the second host', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, auth: options?.headers?.Authorization });
    if (String(url).includes('api.bambulab.cn')) return new Response('nope', { status: 401 });
    return Response.json(bind);
  };
  const devices = await listConnectDevices({ token: 'token-1', fetchImpl });
  assert.equal(devices.length, 2);
  assert.equal(calls[0].auth, 'Bearer token-1');
  assert.equal(calls.length, 2);
});

test('reports a readable error when the cloud rejects the session', async () => {
  const fetchImpl = async () => new Response('', { status: 401 });
  await assert.rejects(listConnectDevices({ token: 'expired', fetchImpl }), (error) => (
    error instanceof SessionError && error.statusCode === 502 && !error.message.includes('expired')
  ));
});

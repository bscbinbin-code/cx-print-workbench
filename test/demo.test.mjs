import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempDisposable, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { dashboard, expectInputError, expectStatus, make3mf, request, startServer, thumbnail } from './helpers.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const serverFile = fileURLToPath(new URL('../app/server.mjs', import.meta.url));
const forgedStates = new Set(['slicing', 'printing', 'completed']);

function childEnv(dataDir, extra = {}) {
  const env = {
    ...process.env,
    DDY_DATA_DIR: dataDir,
    DDY_POLL_MS: '100',
    DDY_PORT: '0',
    HOST: '127.0.0.1',
    PORT: '0',
    ...extra,
  };
  if (!Object.hasOwn(extra, 'DDY_MODE')) env.DDY_MODE = '';
  if (!Object.hasOwn(extra, 'CXPRINT_CHANNEL')) delete env.CXPRINT_CHANNEL;
  if (!Object.hasOwn(extra, 'DDY_SEND_CHANNEL')) delete env.DDY_SEND_CHANNEL;
  return env;
}

async function seedClockJob(dataDir) {
  await mkdir(join(dataDir, 'originals'), { recursive: true });
  await mkdir(join(dataDir, 'previews'), { recursive: true });
  const job = {
    id: 'job-clock',
    requestId: 'req-clock',
    modelId: 'model-clock',
    modelName: '不应完成',
    printerId: '7',
    printerName: '不会开印',
    fileId: 'file-clock',
    fileName: 'clock.3mf',
    plate: 1,
    upstreamId: String(Date.now() - 10_000),
    upstreamFileId: '71',
    upstreamPlate: 1,
    state: 'waiting_for_start',
    progress: 0,
    message: '已进入设备队列，等待打印机确认开印。',
    etaSeconds: 4,
    createdAt: '2026-11-27T00:00:00.000Z',
    updatedAt: '2026-11-27T00:00:00.000Z',
    startedAt: null,
    expectedAt: null,
  };
  await writeFile(join(dataDir, 'state.json'), JSON.stringify({
    initialized: true,
    mode: 'live',
    models: [],
    jobs: [job],
    demoPrinters: [{ id: 'demo-p1s', name: 'P1S-01', model: 'P1S', state: 'idle' }],
  }, null, 2));
}

async function readClockJob(dataDir) {
  const state = JSON.parse(await readFile(join(dataDir, 'state.json'), 'utf8'));
  const job = state.jobs.find(candidate => candidate.id === 'job-clock');
  assert.ok(job);
  return job;
}

function assertNotForged(job) {
  assert.equal(forgedStates.has(job.state), false, JSON.stringify(job));
  assert.notEqual(job.progress, 100);
  assert.equal(/已完成|打印完成/.test(job.message ?? ''), false, job.message);
}

async function startRejectingUpstream() {
  let hits = 0;
  const server = createServer((request, response) => {
    hits += 1;
    response.writeHead(500, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ detail: 'fixture upstream is offline' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    hits: () => hits,
    stop() {
      return new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections?.();
      });
    },
  };
}

function spawnServer(args, env) {
  const child = spawn(process.execPath, [serverFile, ...args], {
    cwd: root,
    env,
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const closed = new Promise(resolve => child.once('close', resolve));
  return { child, closed, text: () => `${stdout}\n${stderr}`, stdout: () => stdout };
}

async function stopProcess(child) {
  if (child.exitCode !== null) return;
  await new Promise(resolve => {
    const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    killer.once('close', resolve);
    killer.once('error', resolve);
  });
  await Promise.race([
    new Promise(resolve => child.once('close', resolve)),
    delay(3000),
  ]);
}

async function waitForUrl(handle) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const url = handle.stdout().match(/http:\/\/127\.0\.0\.1:[1-9][0-9]*/)?.[0];
    if (url) return url;
    if (handle.child.exitCode !== null) {
      throw new Error(`Server exited with code ${handle.child.exitCode}.\n${handle.text()}`);
    }
    await delay(50);
  }
  throw new Error(`Server did not report a loopback URL.\n${handle.text()}`);
}

test('--demo and DDY_MODE=demo exit before forging completion', async t => {
  const storage = await mkdtempDisposable(join(tmpdir(), 'ddy-demo-off-'));
  const children = [];
  t.after(async () => {
    await Promise.all(children.map(stopProcess));
    await storage.remove();
  });

  async function assertExit(args, env) {
    const directory = join(storage.path, randomUUID());
    await seedClockJob(directory);
    const handle = spawnServer(args, childEnv(directory, env));
    children.push(handle.child);
    const code = await Promise.race([
      handle.closed,
      delay(5000).then(() => 'timeout'),
    ]);
    assert.equal(code, 1, handle.text());
    assert.match(handle.text(), /演示已停用/);
    assert.match(handle.text(), /npm run start:live/);
    assert.match(handle.text(), /node app\/server\.mjs --live/);
    assert.doesNotMatch(handle.text(), /DDY demo/);
    assert.doesNotMatch(handle.text(), /http:\/\/127\.0\.0\.1:/);
    const job = await readClockJob(directory);
    assert.equal(job.state, 'waiting_for_start');
    assert.equal(job.progress, 0);
    assertNotForged(job);
  }

  await assertExit(['--demo'], {});
  await assertExit(['--demo', '--live'], { DDY_MODE: 'live' });
  await assertExit([], { DDY_MODE: 'demo' });
});

test('default startup and npm start do not forge completion', async t => {
  const storage = await mkdtempDisposable(join(tmpdir(), 'ddy-default-'));
  const upstream = await startRejectingUpstream();
  const children = [];
  t.after(async () => {
    await Promise.all(children.map(stopProcess));
    await upstream.stop();
    await storage.remove();
  });

  async function watch(start) {
    const directory = join(storage.path, randomUUID());
    await seedClockJob(directory);
    const handle = start(directory);
    children.push(handle.child);
    const base = await waitForUrl(handle);
    assert.match(handle.stdout(), /DDY live /);
    assert.doesNotMatch(handle.text(), /DDY demo/);
    const initial = await dashboard(base);
    assert.equal(initial.mode, 'live');
    assert.equal(initial.models.length, 0);
    assert.equal(initial.printers.some(printer => String(printer.id).startsWith('demo-')), false);
    const deadline = Date.now() + 4200;
    let job;
    while (Date.now() < deadline) {
      job = (await dashboard(base)).jobs.find(candidate => candidate.id === 'job-clock');
      assert.ok(job);
      assertNotForged(job);
      await delay(200);
    }
    assert.equal(job.state, 'unknown');
    await stopProcess(handle.child);
  }

  await watch(directory => spawnServer([], childEnv(directory, { BAMBUDDY_URL: upstream.url })));

  const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(packageJson.scripts.start.includes('--demo'), false);
  await watch(directory => {
    const child = spawn('npm start', {
      cwd: root,
      env: childEnv(directory, { BAMBUDDY_URL: upstream.url }),
      shell: true,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    return { child, closed: new Promise(resolve => child.once('close', resolve)), text: () => `${stdout}\n${stderr}`, stdout: () => stdout };
  });
});

test('default server stores original 3MF bytes without a demo device', async t => {
  const storage = await mkdtempDisposable(join(tmpdir(), 'ddy-library-'));
  const upstream = await startRejectingUpstream();
  const servers = [];
  t.after(async () => {
    await Promise.all(servers.map(server => server.stop()));
    await upstream.stop();
    await storage.remove();
  });

  const first = await startServer(storage.path, servers, { BAMBUDDY_URL: upstream.url });
  const page = await fetch(first.base, { signal: AbortSignal.timeout(5000) });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<title>[^<]+<\/title>/i);
  const initial = await dashboard(first.base);
  assert.equal(initial.mode, 'live');
  assert.equal(initial.models.length, 0);

  const created = expectStatus(await request(first.base, '/api/models', 'POST', { name: '验收集合' }), 201);
  const modelRoute = `/api/models/${encodeURIComponent(created.id)}`;
  const renamed = '验收模型 · 二号盘';
  expectStatus(await request(first.base, modelRoute, 'PATCH', { name: renamed }), 200);
  const fileName = '验收 件#2.3mf';
  const fileRoute = `${modelRoute}/files?name=${encodeURIComponent(fileName)}`;
  expectInputError(await request(first.base, fileRoute, 'POST', Buffer.from('not a ZIP')));
  const rejectedSize = await new Promise((resolve, reject) => {
    const upload = httpRequest(new URL(fileRoute, first.base), {
      method: 'POST',
      headers: { 'Content-Length': 512 * 1024 * 1024 + 1 },
      signal: AbortSignal.timeout(5000),
    }, async response => {
      try {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks)) });
      } catch (error) {
        reject(error);
      }
    });
    upload.once('error', reject);
    upload.end();
  });
  assert.match(expectStatus(rejectedSize, 413).error, /536870913 字节.*512 MiB/);
  assert.deepEqual(await readdir(join(storage.path, 'originals')), []);
  const original = make3mf('Bambu Lab P1S');
  const file = expectStatus(await request(first.base, fileRoute, 'POST', original), 201);
  assert.equal(file.name, fileName);
  assert.deepEqual(file.plates, [1, 2]);
  const diskPath = join(storage.path, 'originals', `${file.id}.3mf`);
  assert.deepEqual(await readFile(diskPath), original);
  const preview = await fetch(new URL(file.thumbnailUrl, first.base), { signal: AbortSignal.timeout(5000) });
  assert.equal(preview.status, 200);
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), thumbnail);

  const printer = expectStatus(await request(first.base, '/api/printers', 'POST', {
    name: '验收机', model: 'P1S',
  }), 201);
  const binding = `${modelRoute}/mappings/${printer.id}`;
  expectStatus(await request(first.base, binding, 'PUT', { fileId: file.id, plate: 2 }), 200);
  const p1p = expectStatus(await request(first.base, '/api/printers', 'POST', { name: 'P1P 验收机', model: 'P1P' }), 201);
  expectStatus(await request(first.base, modelRoute + '/mappings/' + p1p.id, 'PUT', { fileId: file.id, plate: 2 }), 409);
  assert.equal((await dashboard(first.base)).printers.find(({ id }) => id === printer.id)?.state, 'unknown');
  expectStatus(await request(first.base, `/api/printers/${printer.id}`, 'PATCH', {
    name: '验收机', model: 'A1',
  }), 200);
  expectStatus(await request(first.base, binding, 'PUT', { fileId: file.id, plate: 2 }), 409);
  expectStatus(await request(first.base, '/api/jobs', 'POST', {
    modelId: created.id, printerId: printer.id, confirmed: true, requestId: randomUUID(),
  }), 409);

  expectInputError(await request(first.base, '/api/jobs', 'POST', {
    modelId: created.id, printerId: 'demo-p1s', confirmed: false, requestId: randomUUID(),
  }));
  const rejected = await request(first.base, '/api/jobs', 'POST', {
    modelId: created.id, printerId: 'demo-p1s', confirmed: true, requestId: randomUUID(),
  });
  assert.ok(rejected.status >= 400, JSON.stringify(rejected));
  await delay(1200);
  assert.equal((await dashboard(first.base)).jobs.some(job => forgedStates.has(job.state)), false);
  await first.stop();

  const second = await startServer(storage.path, servers, { BAMBUDDY_URL: upstream.url });
  const restored = (await dashboard(second.base)).models.find(candidate => candidate.id === created.id);
  assert.equal(restored?.name, renamed);
  assert.ok(restored.files.some(candidate => candidate.id === file.id));
  const regrouped = expectStatus(await request(second.base, '/api/models', 'POST', { name: '归组后' }), 201);
  expectStatus(await request(second.base, `${modelRoute}/files/${file.id}`, 'PATCH', { targetModelId: regrouped.id }), 200);
  expectStatus(await request(second.base, modelRoute, 'DELETE'), 200);
  assert.deepEqual(await readFile(diskPath), original);
  expectStatus(await request(second.base, `/api/models/${regrouped.id}`, 'DELETE'), 200);
  assert.deepEqual(await readFile(diskPath), original);
});

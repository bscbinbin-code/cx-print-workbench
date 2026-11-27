import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempDisposable, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { dashboard, expectInputError, expectStatus, make3mf, request, startServer, thumbnail, waitForCompletion } from './helpers.mjs';

test('demo runs the full single-print flow and persists the original 3MF', { timeout: 30000 }, async t => {
  const storage = await mkdtempDisposable(join(tmpdir(), 'ddy-demo-test-'));
  const servers = [];
  t.after(async () => {
    await Promise.all(servers.map(server => server.stop()));
    await storage.remove();
  });
  const first = await startServer(storage.path, servers);
  const { base } = first;

  const page = await fetch(base, { signal: AbortSignal.timeout(5000) });
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type') ?? '', /text\/html/);
  assert.match(await page.text(), /<title>[^<]+<\/title>/i);

  const initial = await dashboard(base);
  assert.equal(initial.mode, 'demo');
  assert.ok(initial.models.length > 0, 'Demo includes a seeded model');
  const printer = initial.printers.find(candidate => candidate.state === 'idle');
  assert.ok(printer, 'Demo includes an idle printer');

  const created = expectStatus(await request(base, '/api/models', 'POST', { name: '验收集合' }), 201);
  const modelRoute = `/api/models/${encodeURIComponent(created.id)}`;
  const renamed = '验收模型 · 二号盘';
  expectStatus(await request(base, modelRoute, 'PATCH', { name: renamed }), 200);

  const fileName = '验收 件#2.3mf';
  const fileRoute = `${modelRoute}/files?name=${encodeURIComponent(fileName)}`;
  expectInputError(await request(base, fileRoute, 'POST', Buffer.from('not a ZIP')));
  const original = make3mf();
  const file = expectStatus(await request(base, fileRoute, 'POST', original), 201);
  assert.equal(file.name, fileName);
  assert.deepEqual(file.plates, [1, 2]);
  const diskPath = join(storage.path, 'originals', `${file.id}.3mf`);
  assert.deepEqual(await readFile(diskPath), original);
  assert.ok(file.thumbnailUrl, 'Imported 3MF thumbnail has a local route');
  const preview = await fetch(new URL(file.thumbnailUrl, base), { signal: AbortSignal.timeout(5000) });
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), thumbnail);

  const mappingRoute = `${modelRoute}/mappings/${encodeURIComponent(printer.id)}`;
  expectInputError(await request(base, mappingRoute, 'PUT', { fileId: file.id, plate: 999 }));
  const submission = { modelId: created.id, printerId: printer.id, requestId: randomUUID() };
  expectInputError(await request(base, '/api/jobs', 'POST', { ...submission, confirmed: true }));
  const selection = { fileId: file.id, plate: 2 };
  expectStatus(await request(base, mappingRoute, 'PUT', selection), 200);
  expectInputError(await request(base, '/api/jobs', 'POST', { ...submission, confirmed: false }));

  const initialJobs = initial.jobs.length;
  assert.equal((await dashboard(base)).jobs.length, initialJobs, 'Rejected requests create no jobs');
  const confirmed = { ...submission, confirmed: true };
  const results = await Promise.all([
    request(base, '/api/jobs', 'POST', confirmed),
    request(base, '/api/jobs', 'POST', confirmed),
  ]);
  for (const result of results) {
    assert.ok(result.status >= 200 && result.status < 300, JSON.stringify(result));
  }
  const job = results[0].body;
  assert.ok(job.id);
  assert.equal(results[1].body.id, job.id, 'A repeated request returns the same job');
  assert.equal((await dashboard(base)).jobs.length, initialJobs + 1);

  const complete = await waitForCompletion(base, job.id);
  assert.equal(complete.modelName, renamed);
  assert.equal(complete.printerName, printer.name);
  assert.equal(complete.fileName, fileName);
  assert.deepEqual(await readFile(diskPath), original, 'Printing leaves source bytes unchanged');
  await first.stop();

  const second = await startServer(storage.path, servers);
  const restored = await dashboard(second.base);
  const model = restored.models.find(candidate => candidate.id === created.id);
  assert.ok(model, 'Model remains available after restart');
  assert.equal(model.name, renamed);
  assert.ok(model.mappings.some(mapping =>
    mapping.printerId === printer.id && mapping.fileId === file.id && mapping.plate === selection.plate));
  assert.equal(restored.jobs.find(candidate => candidate.id === job.id)?.state, 'completed');
  const replay = await request(second.base, '/api/jobs', 'POST', confirmed);
  assert.ok(replay.status >= 200 && replay.status < 300, JSON.stringify(replay));
  assert.equal(replay.body.id, job.id);
  assert.equal((await dashboard(second.base)).jobs.length, initialJobs + 1);

  const removedMapping = await request(second.base, mappingRoute, 'DELETE');
  expectStatus(removedMapping, 200);
  const regrouped = expectStatus(await request(second.base, '/api/models', 'POST', { name: '归组后' }), 201);
  expectStatus(await request(second.base, `${modelRoute}/files/${file.id}`, 'PATCH', { targetModelId: regrouped.id }), 200);
  const modelsAfterMove = (await dashboard(second.base)).models;
  assert.ok(!modelsAfterMove.find(candidate => candidate.id === created.id).files.some(candidate => candidate.id === file.id));
  assert.ok(modelsAfterMove.find(candidate => candidate.id === regrouped.id).files.some(candidate => candidate.id === file.id));
  assert.deepEqual(await readFile(diskPath), original, 'Regrouping keeps the existing original bytes');
  const removedModel = await request(second.base, modelRoute, 'DELETE');
  expectStatus(removedModel, 200);
  assert.ok(!(await dashboard(second.base)).models.some(candidate => candidate.id === created.id));
  expectStatus(await request(second.base, `/api/models/${regrouped.id}`, 'DELETE'), 200);
  assert.deepEqual(await readFile(diskPath), original, 'Deleting the collection retains its original 3MF');
});

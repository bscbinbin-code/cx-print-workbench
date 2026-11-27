import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const jobCli = fileURLToPath(new URL('./job.mjs', import.meta.url));

test('CLI 走完两轮并拒绝覆盖未完成任务', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'qq-bambu-job-'));
  const file = path.join(dir, 'cube.gcode.3mf');
  const jobFile = path.join(dir, 'current-job.json');
  await writeFile(file, '');

  const run = (...args) => {
    const result = spawnSync(process.execPath, [jobCli, ...args], {
      env: { ...process.env, JOB_FILE: jobFile },
      encoding: 'utf8',
    });
    return result;
  };

  let result = run('create', '--file', file, '--printer', 'h2d', '--count', '2');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).state, 'ready');

  result = run('create', '--file', file, '--printer', 'h2d', '--count', '1');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /未完成任务/);

  for (const command of ['start', 'round-finished', 'confirm-clear', 'start', 'round-finished', 'confirm-clear']) {
    result = run(command);
    assert.equal(result.status, 0, `${command}: ${result.stderr}`);
  }
  assert.equal(JSON.parse(result.stdout).state, 'done');

  result = run('create', '--file', file, '--printer', 'h2d', '--count', '1');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).state, 'ready');
  assert.equal(JSON.parse(result.stdout).total, 1);
});

test('CLI 找不到文件时失败', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'qq-bambu-job-'));
  const result = spawnSync(
    process.execPath,
    [jobCli, 'create', '--file', path.join(dir, 'missing.gcode.3mf'), '--printer', 'h2d', '--count', '1'],
    { env: { ...process.env, JOB_FILE: path.join(dir, 'current-job.json') }, encoding: 'utf8' },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /找不到文件/);
});

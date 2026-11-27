import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, createJob } from './job-machine.mjs';

const filePath = 'C:\\prints\\cube.gcode.3mf';

function job(overrides = {}) {
  return createJob({ filePath, printer: 'h2d', count: 2, now: '2026-01-01T00:00:00.000Z', ...overrides });
}

test('create 两轮任务停在 ready', () => {
  const created = job();
  assert.equal(created.state, 'ready');
  assert.equal(created.remaining, 2);
  assert.equal(created.round, 0);
  assert.deepEqual(created.printer, { model: 'h2d' });
});

test('两轮：start → finished → confirm → start → finished → confirm → done', () => {
  let current = job();
  current = apply(current, { type: 'start' });
  assert.equal(current.state, 'printing');
  assert.equal(current.round, 1);
  current = apply(current, { type: 'round_finished' });
  assert.equal(current.state, 'awaiting_clear');
  current = apply(current, { type: 'confirm_clear' });
  assert.equal(current.state, 'ready');
  assert.equal(current.remaining, 1);
  current = apply(current, { type: 'start' });
  assert.equal(current.round, 2);
  current = apply(current, { type: 'round_finished' });
  current = apply(current, { type: 'confirm_clear' });
  assert.equal(current.state, 'done');
  assert.equal(current.remaining, 0);
});

test('收盘确认不自动 start', () => {
  let current = apply(job(), { type: 'start' });
  current = apply(current, { type: 'round_finished' });
  current = apply(current, { type: 'confirm_clear' });
  assert.equal(current.state, 'ready');
  assert.throws(() => apply(current, { type: 'round_finished' }), /printing/);
});

test('printing 时不能收盘，awaiting_clear 时不能 start', () => {
  const printing = apply(job(), { type: 'start' });
  assert.throws(() => apply(printing, { type: 'confirm_clear' }), /awaiting_clear/);
  const waiting = apply(printing, { type: 'round_finished' });
  assert.throws(() => apply(waiting, { type: 'start' }), /ready/);
});

test('fail 结束任务，之后拒绝其它事件', () => {
  const failed = apply(job(), { type: 'fail', reason: 'operator stopped' });
  assert.equal(failed.state, 'failed');
  assert.equal(failed.error, 'operator stopped');
  assert.throws(() => apply(failed, { type: 'start' }), /已结束/);
});

test('拒绝未切片扩展名、非法次数和空打印机', () => {
  assert.throws(() => createJob({ filePath: 'cube.3mf', printer: 'h2d', count: 1 }), /\.gcode\.3mf/);
  assert.throws(() => createJob({ filePath, printer: 'h2d', count: 0 }), /count/);
  assert.throws(() => createJob({ filePath, printer: '  ', count: 1 }), /printer/);
});

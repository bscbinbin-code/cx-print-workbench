import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { apply, createJob } from './job-machine.mjs';

const jobFile = process.env.JOB_FILE
  ? path.resolve(process.env.JOB_FILE)
  : path.resolve('data/current-job.json');

const [command, ...argv] = process.argv.slice(2);

try {
  const job = await run(command, argv);
  console.log(JSON.stringify(job, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

async function run(command, argv) {
  switch (command) {
    case 'create': {
      const filePath = path.resolve(flag(argv, 'file'));
      await assertFile(filePath);
      const existing = await loadOptional();
      if (existing && (existing.state === 'ready' || existing.state === 'printing' || existing.state === 'awaiting_clear')) {
        throw new Error(`已有未完成任务（${existing.state}），完成后才能 create`);
      }
      return save(createJob({
        filePath,
        printer: { model: flag(argv, 'printer') },
        count: flag(argv, 'count'),
      }));
    }
    case 'show':
      return load();
    case 'start':
      return save(apply(await load(), { type: 'start' }));
    case 'round-finished':
      return save(apply(await load(), { type: 'round_finished' }));
    case 'confirm-clear':
      return save(apply(await load(), { type: 'confirm_clear' }));
    case 'fail':
      return save(apply(await load(), { type: 'fail', reason: flag(argv, 'reason') }));
    default:
      throw new Error('用法: job create|show|start|round-finished|confirm-clear|fail');
  }
}

function flag(argv, name) {
  const index = argv.indexOf(`--${name}`);
  if (index < 0 || argv[index + 1] == null || argv[index + 1].startsWith('--')) {
    throw new Error(`缺少 --${name}`);
  }
  return argv[index + 1];
}

async function assertFile(filePath) {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error(`${filePath} 不是文件`);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`找不到文件: ${filePath}`);
    throw error;
  }
}

async function loadOptional() {
  try {
    return JSON.parse(await readFile(jobFile, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function load() {
  const job = await loadOptional();
  if (!job) throw new Error('没有当前任务，先 create');
  return job;
}

async function save(job) {
  await mkdir(path.dirname(jobFile), { recursive: true });
  await writeFile(jobFile, `${JSON.stringify(job, null, 2)}\n`);
  return job;
}

const STATES = Object.freeze(['ready', 'printing', 'awaiting_clear', 'done', 'failed']);
const EVENTS = Object.freeze(['start', 'round_finished', 'confirm_clear', 'fail']);

export { STATES, EVENTS };

export function createJob({ filePath, printer, count, now = new Date() }) {
  const path = requireText(filePath, 'filePath');
  if (!path.toLowerCase().endsWith('.gcode.3mf')) {
    throw illegal('filePath 必须是已切片的 .gcode.3mf');
  }
  const model = requireText(printer?.model ?? printer, 'printer');
  const total = requireCount(count);
  const at = iso(now);
  return {
    version: 1,
    state: 'ready',
    filePath: path,
    printer: { model },
    total,
    remaining: total,
    round: 0,
    error: null,
    createdAt: at,
    updatedAt: at,
    history: [{ at, event: 'create', from: null, to: 'ready' }],
  };
}

export function apply(job, event, now = new Date()) {
  if (!job || job.version !== 1) {
    throw illegal('无效任务');
  }
  const type = event?.type;
  if (!EVENTS.includes(type)) {
    throw illegal(`未知事件: ${type ?? ''}`);
  }
  if (job.state === 'done' || job.state === 'failed') {
    throw illegal(`任务已结束（${job.state}）`);
  }

  let next;
  switch (type) {
    case 'start':
      if (job.state !== 'ready') throw illegal('只有 ready 才能 start');
      if (job.remaining < 1) throw illegal('没有剩余次数');
      next = { ...job, state: 'printing', round: job.round + 1, error: null };
      break;
    case 'round_finished':
      if (job.state !== 'printing') throw illegal('只有 printing 才能 round-finished');
      next = { ...job, state: 'awaiting_clear', error: null };
      break;
    case 'confirm_clear':
      if (job.state !== 'awaiting_clear') throw illegal('只有 awaiting_clear 才能 confirm-clear');
      {
        const remaining = job.remaining - 1;
        next = {
          ...job,
          remaining,
          state: remaining > 0 ? 'ready' : 'done',
          error: null,
        };
      }
      break;
    case 'fail':
      next = {
        ...job,
        state: 'failed',
        error: requireText(event.reason, 'reason'),
      };
      break;
    default:
      throw illegal(`未知事件: ${type}`);
  }

  const at = iso(now);
  return {
    ...next,
    updatedAt: at,
    history: [...job.history, { at, event: type, from: job.state, to: next.state }],
  };
}

function requireCount(count) {
  const n = Number(count);
  if (!Number.isInteger(n) || n < 1) {
    throw illegal('count 必须是大于 0 的整数');
  }
  return n;
}

function requireText(value, name) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw illegal(`缺少 ${name}`);
  return text;
}

function iso(now) {
  return new Date(now).toISOString();
}

function illegal(message) {
  const error = new Error(message);
  error.code = 'JOB_ILLEGAL';
  return error;
}

import { compareProjectSettings } from './compare-settings.mjs';

const ACTIVE = new Set(['queued', 'slicing', 'handing_off', 'uploading', 'waiting_for_start', 'printing', 'paused', 'unknown']);
const FINAL = new Set(['completed', 'failed', 'cancelled']);
const RECHECK_AFTER_ETA = 5 * 60 * 1000;

export const isActiveJob = (job) => ACTIVE.has(job.state);

export function problem(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

export function createJobRunner({ store, device, dispatch = null, pollMs, mode, channel = mode, sliceFile }) {
  const inflight = new Set();
  const nextPoll = new Map();
  const now = () => new Date().toISOString();

  function change(id, delta) {
    return store.update((state) => {
      const job = state.jobs.find((item) => item.id === id);
      Object.assign(job, delta, { updatedAt: now() });
      return job;
    });
  }

  function resume() {
    const interrupted = store.get().jobs.filter((job) => isActiveJob(job) && !job.upstreamId);
    for (const job of interrupted) {
      if (job.state === 'unknown') continue;
      const attempted = job.state === 'uploading' || job.state === 'handing_off';
      change(job.id, {
        state: attempted ? 'unknown' : 'failed',
        message: attempted
          ? channel === 'connect'
            ? '提交期间服务停止。请先在 Bambu Connect 确认是否已经导入该文件。尚未确认开印，不要重复发送。'
            : '提交期间服务停止，请先在 Bambuddy 确认这台打印机的队列和设备状态。'
          : '后台处理在开印前中断。可以重新确认并提交。',
      });
    }
  }

  async function run(job) {
    let sending = false;
    try {
      if (!dispatch) {
        change(job.id, { state: 'failed', message: '发单通道未配置，没有改用演示计时。' });
        return;
      }
      if (typeof sliceFile !== 'function') {
        change(job.id, { state: 'failed', message: '没有配置 Bambu Studio 命令行，没有切片，也没有发单。' });
        return;
      }
      change(job.id, { state: 'slicing', message: '正在用原始 3MF 里的参数调用 Bambu Studio。' });
      const inputPath = store.originalPath(job.fileId);
      const outputName = 'sliced.gcode.3mf';
      const sliced = await sliceFile({
        inputPath,
        plate: job.plate,
        outputDir: store.sliceDir(job.id),
        outputName,
      });
      if (!sliced?.ok || !sliced.outputPath) {
        change(job.id, { state: 'failed', message: sliced?.message || '切片失败，没有发单。' });
        return;
      }
      let compared;
      try {
        compared = compareProjectSettings(inputPath, sliced.outputPath, {
          plate: job.plate,
          expectSliceOutput: true,
        });
      } catch (error) {
        change(job.id, { state: 'failed', message: '切片结果无法核对，没有发单。' + (error.message || '') });
        return;
      }
      if (!compared.ok) {
        change(job.id, { state: 'failed', message: '切片结果与原设置不一致，没有发单。' + compared.conclusion });
        return;
      }
      change(job.id, {
        state: channel === 'connect' ? 'handing_off' : 'uploading',
        sliceVerified: true,
        message: channel === 'connect' ? '切片已核对，正在打开 Bambu Connect。' : '切片已核对，正在把文件送入局域网队列。',
      });
      sending = true;
      const result = await dispatch.send({
        path: sliced.outputPath,
        name: slicedName(job.fileName),
        printerId: job.printerId,
        plate: job.plate,
      });
      const status = result?.status || result?.outcome;
      if (status === 'handed_to_connect') {
        change(job.id, {
          state: 'handed_to_connect',
          progress: null,
          etaSeconds: null,
          message: result.message || '已交给 Bambu Connect。尚未确认开印。',
        });
        return;
      }
      if (status === 'queued' && result.upstreamId) {
        change(job.id, {
          upstreamId: String(result.upstreamId),
          upstreamFileId: result.fileId ? String(result.fileId) : undefined,
          upstreamPlate: result.plate ?? job.plate,
          state: 'waiting_for_start',
          message: result.message || '已进入局域网队列，等待打印机确认开印。',
        });
        return;
      }
      const unknown = status === 'unknown';
      change(job.id, {
        state: unknown ? 'unknown' : 'failed',
        message: result?.message || (unknown ? '发单结果待确认。请先核对，不要重复发送。' : '发单失败。'),
      });
    } catch (error) {
      const uncertain = sending && (error.uncertain ?? (!error.statusCode || error.statusCode >= 500));
      change(job.id, {
        state: uncertain ? 'unknown' : 'failed',
        message: uncertain
          ? '发单结果待确认。请先核对，不要重复发送。'
          : error.message || '任务执行失败。',
      });
    }
  }

  async function refresh(job) {
    if (inflight.has(job.id) || (nextPoll.get(job.id) ?? 0) > Date.now()) return;
    inflight.add(job.id);
    try {
      if (typeof device.getJob !== 'function') {
        change(job.id, { state: 'unknown', message: '当前发单通道不能确认开印。' });
        nextPoll.set(job.id, Date.now() + pollMs);
        return;
      }
      const status = await device.getJob(job.upstreamId, {
        printerId: job.printerId,
        fileId: job.upstreamFileId,
        plate: job.upstreamPlate,
      });
      const actualStartedAt = job.startedAt ?? (status.state === 'printing' || status.state === 'paused' ? now() : null);
      let expectedAt = job.expectedAt;
      const eta = remainingSeconds(status.etaSeconds) ?? job.etaSeconds;
      if (!expectedAt && actualStartedAt && eta !== null) {
        expectedAt = new Date(Date.parse(actualStartedAt) + eta * 1000).toISOString();
      }
      change(job.id, {
        state: status.state,
        progress: status.progress ?? job.progress,
        etaSeconds: eta,
        startedAt: actualStartedAt,
        expectedAt,
        message: status.message ?? jobMessage(status.state),
      });
      if (FINAL.has(status.state)) {
        nextPoll.delete(job.id);
      } else if (mode === 'live' && status.state === 'printing' && expectedAt && Date.parse(expectedAt) <= Date.now()) {
        nextPoll.set(job.id, Date.now() + RECHECK_AFTER_ETA);
      }
    } catch {
      change(job.id, { state: 'unknown', message: '暂时无法查询本次打印，正在等待后台恢复。' });
      nextPoll.set(job.id, Date.now() + pollMs);
    } finally {
      inflight.delete(job.id);
    }
  }

  return {
    start() {
      resume();
      const timer = setInterval(() => {
        for (const job of store.get().jobs) {
          if (job.upstreamId && isActiveJob(job)) void refresh(job);
        }
      }, pollMs);
      timer.unref();
    },
    run,
  };
}

function slicedName(fileName) {
  const base = String(fileName || 'model.3mf').replace(/\.3mf$/i, '');
  return base + '.gcode.3mf';
}

function remainingSeconds(value) {
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function jobMessage(state) {
  const messages = {
    queued: '打印任务已入队。',
    uploading: '后台正在向目标设备传输文件。',
    waiting_for_start: '等待目标打印机确认开印。',
    printing: '目标设备正在执行本次任务。',
    completed: '打印完成，可以取件。',
    failed: '后台报告本次打印失败。',
    cancelled: '本次打印已取消。',
    paused: '打印已暂停，请查看设备状态。',
    unknown: '暂时无法确认本次任务的状态。',
  };
  return messages[state] ?? messages.unknown;
}

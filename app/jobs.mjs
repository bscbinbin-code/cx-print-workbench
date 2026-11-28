import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { compareProjectSettings } from './compare-settings.mjs';

const ACTIVE = new Set(['queued', 'slicing', 'handing_off', 'uploading', 'waiting_for_start', 'preparing', 'printing', 'paused', 'unknown']);
const FINAL = new Set(['completed', 'failed', 'cancelled']);
const RECHECK_AFTER_ETA = 5 * 60 * 1000;

export const connectTrackingFilename = id => 'cx-' + id + '.gcode.3mf';

export const isActiveJob = (job) => ACTIVE.has(job.state);

export function problem(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

export function createJobRunner({ store, device, dispatch = null, pollMs, mode, channel = mode, sliceFile, capture, onEvent = () => {} }) {
  const inflight = new Set();
  const nextPoll = new Map();
  const now = () => new Date().toISOString();

  function emitJobEvent(type, job, extra = {}) {
    if (!job) return;
    onEvent(type, {
      jobId: job.id,
      modelId: job.modelId,
      modelName: job.modelName,
      printerId: job.printerId,
      printerName: job.printerName,
      plate: job.plate,
      state: job.state,
      progress: job.progress ?? null,
      etaSeconds: job.etaSeconds ?? null,
      expectedAt: job.expectedAt ?? null,
      thumbnailUrl: job.fileId ? '/api/previews/' + job.fileId : null,
      ...extra,
    });
  }

  function change(id, delta) {
    return store.update((state) => {
      const job = state.jobs.find((item) => item.id === id);
      Object.assign(job, delta, { updatedAt: now() });
      return job;
    });
  }

  function resume() {
    for (const job of store.get().jobs) {
      if (job.upstreamId && isActiveJob(job) && (job.channel ?? 'bambuddy') !== channel) {
        change(job.id, { state: 'unknown', message: '历史通道任务，请到原客户端核对执行结果。' });
      }
    }
    const interrupted = store.get().jobs.filter((job) => isActiveJob(job) && !job.upstreamId && !job.handedOffAt);
    for (const job of interrupted) {
      if (job.state === 'unknown') continue;
      const attempted = job.state === 'uploading' || job.state === 'handing_off';
      change(job.id, {
        state: attempted ? 'unknown' : 'failed',
        message: attempted
          ? channel === 'connect'
            ? '提交期间服务停止。请先在 Bambu Connect 确认是否已经导入该文件。尚未确认开印，不要重复发送。'
            : '提交期间服务停止，请核对此打印机的文件和设备任务。'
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
      const outputName = channel === 'connect' ? connectTrackingFilename(job.id) : 'sliced.gcode.3mf';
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
          includeMaterials: channel === 'ha-bambulab' || channel === 'connect',
        });
      } catch (error) {
        change(job.id, { state: 'failed', message: '切片结果无法核对，没有发单。' + (error.message || '') });
        return;
      }
      if (!compared.ok) {
        change(job.id, { state: 'failed', message: '切片结果与原设置不一致，没有发单。' + compared.conclusion });
        return;
      }
      const usedTypes = (compared.materials?.used ?? []).map(item => String(item?.type ?? '').trim()).filter(Boolean);
      const declaredTypes = (compared.materials?.declaredTypes ?? []).map(item => String(item ?? '').trim()).filter(Boolean);
      const requiredMaterials = [...new Set(usedTypes.length ? usedTypes : declaredTypes)];
      change(job.id, {
        state: channel === 'connect' ? 'handing_off' : 'uploading',
        sliceVerified: true,
        sliceFilename: outputName,
        ...(requiredMaterials.length ? { requiredMaterials } : {}),
        message: channel === 'connect' ? '切片已核对，正在打开 Bambu Connect。' : '切片已核对，正在向所选打印机传输文件。',
      });
      sending = true;
      const result = await dispatch.send({
        jobId: job.id,
        path: sliced.outputPath,
        fileId: job.fileId,
        materials: compared.materials,
        ...(job.selectedMaterials?.length ? { selectedMaterials: job.selectedMaterials } : {}),
        name: slicedName(job.fileName),
        printerId: job.printerId,
        printerName: job.printerName,
        plate: job.plate,
      });
      const status = result?.status || result?.outcome;
      if (status === 'handed_to_connect') {
        change(job.id, {
          state: 'handed_to_connect',
          handoffName: result.importName ?? null,
          handoffSelection: result.selection ?? null,
          handoffPrinterName: result.actualPrinterName,
          ...(result.sendButtonState ? { handoffSendState: result.sendButtonState } : {}),
          ...(result.supplySummary ? { handoffSupplySummary: result.supplySummary } : {}),
          ...(result.supplyState ? { handoffSupplyStatus: result.supplyState } : {}),
          ...(result.supplyChoices?.length ? { supplyChoices: result.supplyChoices } : {}),
          deviceChoices: result.deviceChoices,
          handedOffAt: now(),
          progress: null,
          etaSeconds: null,
          message: result.message || '已交给 Bambu Connect。尚未确认开印。',
        });
        return;
      }
      if ((status === 'queued' || status === 'unknown') && result.upstreamId) {
        change(job.id, {
          upstreamId: String(result.upstreamId),
          upstreamFileId: result.fileId ? String(result.fileId) : undefined,
          upstreamPlate: result.plate ?? job.plate,
          state: status === 'unknown' ? 'unknown' : 'waiting_for_start',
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
      let photo = {};
      if (status.state === 'completed' && channel === 'ha-bambulab' && capture) {
        try {
          const frame = await capture(job.printerId);
          if (frame) {
            await writeFile(store.photoPath(job.id), frame.bytes);
            photo = { photoType: frame.type };
          } else photo = { photoUnavailable: true };
        } catch {
          photo = { photoUnavailable: true };
        }
      }
      change(job.id, {
        ...photo,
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

  function observe(printerId, detail) {
    if (channel !== 'connect') return;
    const when = Date.parse(detail.observedAt);
    if (!Number.isFinite(when)) return;
    const candidates = store.get().jobs.filter(item =>
      item.printerId === printerId && item.handedOffAt && !FINAL.has(item.state) && when >= Date.parse(item.handedOffAt),
    );
    let job = null;
    if (!detail.online) {
      job = candidates.findLast(item => item.state === 'preparing' || item.state === 'printing' || item.state === 'paused');
    } else {
      if (detail.taskId) {
        job = candidates.findLast(item => item.deviceTaskId === detail.taskId);
      }
      if (!job) {
        job = candidates.findLast(item => {
          if (item.deviceTaskId && detail.taskId && item.deviceTaskId !== detail.taskId) return false;
          const names = [item.handoffName, item.sliceFilename].filter(Boolean).map(printName);
          return [detail.taskName, detail.file].filter(Boolean).some(name => names.includes(printName(name)));
        });
      }
    }
    if (!job) return;
    if (!detail.online) {
      change(job.id, { state: 'unknown', message: '设备状态暂时不可用，当前任务待确认。' });
      return;
    }
    const state = {
      prepare: 'preparing',
      slicing: 'preparing',
      running: 'printing',
      pause: 'paused',
      finish: 'completed',
      failed: 'failed',
      cancelled: 'cancelled',
    }[detail.status];
    if (!state || (FINAL.has(state) && !job.startedAt)) return;
    const previousState = job.state;
    const startedAt = job.startedAt ?? (state === 'printing' ? detail.observedAt : null);
    const eta = remainingSeconds(detail.remainingSeconds);
    const expectedAt = eta !== null ? new Date(when + eta * 1000).toISOString() : job.expectedAt;
    const stillOverdue = state === 'printing' && Boolean(job.lastOverdueCheckAt) && expectedAt && Date.parse(expectedAt) <= when;
    const patch = {
      state, startedAt, expectedAt, deviceTaskId: job.deviceTaskId ?? detail.taskId,
      progress: detail.progress ?? job.progress, etaSeconds: eta,
      message: stillOverdue ? job.message : jobMessage(state),
      ...(job.lastOverdueCheckAt && expectedAt && Date.parse(expectedAt) > when ? { lastOverdueCheckAt: null } : {}),
    };
    const updated = Object.entries(patch).some(([key, value]) => job[key] !== value) ? change(job.id, patch) : job;
    if (state === 'printing' && !job.startedAt) {
      emitJobEvent('job_started', updated);
    } else if (state === 'failed' && previousState !== 'failed') {
      emitJobEvent('job_failed', updated);
    } else if (state === 'cancelled' && previousState !== 'cancelled') {
      emitJobEvent('job_cancelled', updated);
    }
    if (state === 'completed') {
      if (capture) {
        void (async () => {
          let captured = updated;
          try {
            const frame = await capture(printerId);
            if (!frame) {
              captured = change(job.id, { photoUnavailable: true });
            } else {
              const targetPhotoPath = store.photoPath(job.id);
              await mkdir(dirname(targetPhotoPath), { recursive: true });
              await writeFile(targetPhotoPath, frame.bytes);
              captured = change(job.id, { photoType: frame.type, photoCapturedAt: frame.capturedAt });
            }
          } catch {
            captured = change(job.id, { photoUnavailable: true });
          }
          if (previousState !== 'completed') {
            emitJobEvent('job_completed', captured, {
              photoAvailable: Boolean(captured.photoType),
              photoUrl: captured.photoType ? '/api/jobs/' + captured.id + '/photo' : null,
            });
          }
        })();
      } else if (previousState !== 'completed') {
        emitJobEvent('job_completed', updated, { photoAvailable: false, photoUrl: null });
      }
    }
  }

  function checkOverdueConnectJobs(currentTime = Date.now()) {
    if (channel !== 'connect') return;
    for (const job of store.get().jobs) {
      if ((job.channel ?? 'connect') !== 'connect' || job.state !== 'printing' || !job.expectedAt) continue;
      const expectedMs = Date.parse(job.expectedAt);
      if (!Number.isFinite(expectedMs) || currentTime < expectedMs) continue;
      const lastCheckMs = job.lastOverdueCheckAt ? Date.parse(job.lastOverdueCheckAt) : 0;
      if (lastCheckMs && currentTime - lastCheckMs < RECHECK_AFTER_ETA) continue;
      const updated = change(job.id, {
        lastOverdueCheckAt: new Date(currentTime).toISOString(),
        message: '已超过预计完工时间，设备仍在打印，将每 5 分钟复查一次。',
      });
      emitJobEvent('job_overdue_check', updated, {
        elapsedOverdueSeconds: Math.round((currentTime - expectedMs) / 1000),
      });
    }
  }

  return {
    observe,
    checkOverdueConnectJobs,
    start() {
      resume();
      const timer = setInterval(() => {
        checkOverdueConnectJobs();
        for (const job of store.get().jobs) {
          if ((job.channel ?? 'bambuddy') === channel && job.upstreamId && isActiveJob(job)) void refresh(job);
        }
      }, pollMs);
      timer.unref();
    },
    run,
  };
}

function printName(value) {
  return value.split(/[\\/]/).at(-1).toLowerCase().replace(/(?:\.gcode)?\.3mf$/, '');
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
    preparing: '目标设备已接收任务，正在执行开印前准备（升温/调平）。',
    printing: '目标设备正在执行本次任务。',
    completed: '打印完成，可以取件。',
    failed: '后台报告本次打印失败。',
    cancelled: '本次打印已取消。',
    paused: '打印已暂停，请查看设备状态。',
    unknown: '暂时无法确认本次任务的状态。',
  };
  return messages[state] ?? messages.unknown;
}

import {
  api,
  clearDialogError,
  closeDialog,
  currentDialogSession,
  el,
  formatElapsedSince,
  formatEta,
  jobStates,
  monitorBadges,
  normalizePlates,
  sameId,
  showDialog,
  showDialogError,
  showToast,
  statuses,
  toKey,
  trayColorCss,
  trayIsEmpty,
  trayLabel,
  trayMaterial,
  traySummaryLabel,
} from './ui-kit.js';
import {
  activeInlineCameraIds,
  fleetCardViewModel,
  printerCard,
  renderFleet as renderFleetCards,
  showCamera,
  stopCardCamera,
  syncHiddenCardCameras,
} from './fleet.js';

export {
  activeInlineCameraIds,
  fleetCardViewModel,
  formatEta,
  printerCard,
  showCamera,
  stopCardCamera,
  syncHiddenCardCameras,
};

export const state = {
  dashboard: {
    mode: 'live',
    channel: 'connect',
    connect: null,
    connectSendTest: false,
    connectionError: null,
    models: [],
    printers: [],
    jobs: [],
  },
  telemetry: { message: '', details: {}, printers: [], summary: null },
  fleetFilter: 'all',
  fleetSearch: '',
  modelSearch: '',
  showHistoryJobs: false,
};

export function __setTestState(patch = {}) {
  if (patch.dashboard) state.dashboard = { ...state.dashboard, ...patch.dashboard };
  if (patch.telemetry) state.telemetry = { ...state.telemetry, ...patch.telemetry };
  if (patch.fleetFilter !== undefined) state.fleetFilter = patch.fleetFilter;
  if (patch.fleetSearch !== undefined) state.fleetSearch = patch.fleetSearch;
  if (patch.modelSearch !== undefined) state.modelSearch = patch.modelSearch;
  if (patch.showHistoryJobs !== undefined) state.showHistoryJobs = patch.showHistoryJobs;
}

const activeRunningStates = new Set(['queued', 'slicing', 'handing_off', 'uploading', 'waiting_for_start', 'preparing', 'printing', 'paused', 'unknown']);
const handoffPendingStates = new Set(['handed_to_connect', 'awaiting_connect']);
const finishedStates = new Set(['completed', 'failed', 'cancelled']);
const STALE_HANDOFF_MS = 30 * 60 * 1000;
const seenNotificationIds = new Set();

function isStaleOrSupersededHandoff(job, allJobs) {
  if (!handoffPendingStates.has(toKey(job?.state))) return false;
  const firstForPrinter = allJobs.find((item) => sameId(item.printerId, job.printerId));
  if (firstForPrinter && !sameId(firstForPrinter.id, job.id)) return true;
  const ts = Date.parse(job.handedOffAt || job.createdAt || '');
  return !Number.isFinite(ts) || (Date.now() - ts) > STALE_HANDOFF_MS;
}
let reloadSequence = 0;
let pollTimer = null;

function knownModelCode(name) {
  const clean = String(name ?? '')
    .trim()
    .replace(/^Bambu Lab\s+/i, '')
    .split(/\s+(?:\d+\.\d+|nozzle\b)/i)[0]
    .replace(/[^a-z0-9]/gi, '')
    .toUpperCase();
  const aliases = {
    BLP001: 'X1C', BLP002: 'X1', C13: 'X1E', C11: 'P1P', C12: 'P1S',
    N1: 'A1MINI', N2S: 'A1', A04: 'A1MINI', A11: 'A1', A12: 'A1MINI',
    N7: 'P2S', N6: 'X2D', N9: 'A2L', N10: 'H3C',
    O1D: 'H2D', O1E: 'H2DPRO', O2D: 'H2DPRO', O1S: 'H2S', O1C: 'H2C', O1C2: 'H2C',
    X1CARBON: 'X1C', A1M: 'A1MINI',
  };
  return aliases[clean] || clean || null;
}

function compatiblePrinter(file, printer) {
  const fileModel = knownModelCode(file?.embeddedModel);
  const printerModel = knownModelCode(printer?.model);
  if (!fileModel || !printerModel) return true;
  return fileModel === printerModel;
}

function plateRequiredMaterials(file, plateNumber) {
  const plateList = file?.plateMaterials?.[plateNumber];
  if (Array.isArray(plateList) && plateList.length) return plateList;
  return [];
}

function normalizedHex(hex) {
  const clean = String(hex ?? '').replace(/^#/, '').trim().toLowerCase();
  return clean.length === 8 ? clean.slice(0, 6) : clean;
}

function colorClose(left, right) {
  const a = normalizedHex(left);
  const b = normalizedHex(right);
  if (!a || !b) return true;
  if (a === b) return true;
  if (a.length !== 6 || b.length !== 6) return false;
  const dist = [0, 2, 4].reduce((sum, idx) => {
    return sum + Math.abs(Number.parseInt(a.slice(idx, idx + 2), 16) - Number.parseInt(b.slice(idx, idx + 2), 16));
  }, 0);
  return dist <= 72;
}

export function evaluatePrinterMaterials(file, plateNumber, detail) {
  const required = plateRequiredMaterials(file, plateNumber);
  if (!required.length) {
    return { status: 'none', tone: 'neutral', summary: '本盘耗材待切片后确认', required: [], matches: [], missing: [], selectedMaterials: [] };
  }
  const trays = (detail?.trays ?? []).filter((tray) => !trayIsEmpty(tray) && trayMaterial(tray));
  if (!detail?.online || !trays.length) {
    return {
      status: 'unknown',
      tone: 'unknown',
      summary: `需材质：${required.map((r) => r.type || '未知').join(' / ')}（尚未读到实机装料）`,
      required,
      matches: [],
      missing: [],
      selectedMaterials: [],
    };
  }

  const matches = [];
  const missing = [];
  const selectedMaterials = [];
  let ambiguous = false;

  for (const req of required) {
    const reqType = toKey(req.type);
    const sameType = trays.filter((tray) => toKey(trayMaterial(tray)) === reqType);
    const exactColor = req.color ? sameType.filter((tray) => colorClose(req.color, tray.color)) : sameType;
    if (!sameType.length) {
      missing.push(req);
      matches.push({ req, candidates: [], selected: null });
      continue;
    }
    const pool = exactColor.length ? exactColor : sameType;
    if ((exactColor.length === 0 && req.color) || pool.length > 1) ambiguous = true;
    selectedMaterials.push(pool[0]);
    matches.push({ req, candidates: pool, selected: pool[0] });
  }

  if (missing.length) {
    return {
      status: 'mismatch',
      tone: 'offline',
      summary: `装料不匹配：切片需要 ${missing.map((m) => m.type).join('、')}`,
      required,
      matches,
      missing,
      selectedMaterials,
    };
  }
  if (ambiguous) {
    return {
      status: 'ambiguous',
      tone: 'busy',
      summary: '材质已覆盖，请在下方确认颜色或料槽',
      required,
      matches,
      missing: [],
      selectedMaterials,
    };
  }
  return {
    status: 'matched',
    tone: 'ready',
    summary: `已自动匹配实机料槽：${selectedMaterials.map(traySummaryLabel).join('、')}`,
    required,
    matches,
    missing: [],
    selectedMaterials,
  };
}

export function buildPrinterPayload({
  name,
  model,
  connectMode = state.dashboard.channel === 'connect',
  lanConfigured = false,
  clearLanRequested = false,
  ipAddress = '',
  serialNumber = '',
  accessCode = '',
  cameraEnabled = true,
} = {}) {
  const cleanName = String(name ?? '').trim();
  const cleanModel = String(model ?? '').trim();
  if (!cleanName) throw new Error('请填写打印机名称。');
  if (!cleanModel) throw new Error('请填写打印机型号。');
  const payload = { name: cleanName, model: cleanModel };
  if (!connectMode) return payload;
  if (clearLanRequested) return { ...payload, clearLan: true };

  const ip = String(ipAddress ?? '').trim();
  const sn = String(serialNumber ?? '').trim().toUpperCase();
  const code = String(accessCode ?? '').trim();
  const providedCount = [ip, sn, code].filter(Boolean).length;

  if (!lanConfigured && providedCount > 0 && providedCount < 3) {
    throw new Error('配置局域网监控需要同时填写局域网 IP、序列号和 LAN 访问码。');
  }
  if (lanConfigured || providedCount > 0) {
    if (ip) payload.ipAddress = ip;
    if (sn) payload.serialNumber = sn;
    if (code) payload.accessCode = code;
    payload.cameraEnabled = Boolean(cameraEnabled);
  }
  return payload;
}

export function createPrinterRows(
  printers = state.dashboard.printers,
  telemetry = state.telemetry,
  dashboard = state.dashboard,
) {
  const list = Array.isArray(printers) ? printers : [];
  if (!list.length) return [el('div', { className: 'empty', text: '暂无打印机，点击右上角「＋ 添加打印机」。' })];
  const details = telemetry?.details ?? {};
  const isConnect = (dashboard?.channel ?? 'connect') === 'connect';
  return list.map((printer) => {
    const detail = details[printer.id];
    const [baseText, baseTone] = statuses[printer.state] || statuses.unknown;
    const statusKey = detail?.status || (printer.lanConfigured ? 'connecting' : 'unconfigured');
    const [monLabel, monTone] = isConnect ? (monitorBadges[statusKey] || [baseText, baseTone]) : [baseText, baseTone];
    const reasonText = detail?.message ? `${monLabel} · ${detail.message}` : monLabel;
    return el(
      'div',
      { className: 'printer-row', role: 'button', tabIndex: 0, onClick: () => openPrinter(printer.id) },
      el('div', { className: 'printer-row-main' },
        el('strong', { text: printer.name }),
        el('span', { className: 'printer-row-sub', text: `${printer.model || '未识型'} · ${reasonText}` }),
      ),
      el('span', { className: `status-pill is-${monTone}`, text: monLabel }),
    );
  });
}

export function createPrepProgress(job) {
  const key = toKey(job?.state);
  if (!['queued', 'slicing', 'handing_off', 'uploading', 'sending'].includes(key)) return null;
  const label = key === 'slicing' ? '正在切片' : key === 'handing_off' ? '正在交给 Connect' : key === 'uploading' || key === 'sending' ? '正在发送' : '排队等待';
  const elapsed = job?.createdAt ? ` · 已用时 ${formatElapsedSince(job.createdAt)}` : '';
  const pct = Number.isFinite(Number(job.progress)) ? Math.max(8, Math.min(95, Math.round(job.progress))) : 45;
  return el(
    'div',
    { className: 'job-progress' },
    el('div', { className: 'job-progress-track' }, el('div', { className: 'job-progress-fill', style: { width: `${pct}%` } })),
    el('span', { className: 'job-progress-text', text: `${label}${elapsed}` }),
  );
}

export function createJobRows(jobs = state.dashboard.jobs, actions = {}) {
  const list = Array.isArray(jobs) ? jobs : [];
  if (!list.length) return [el('div', { className: 'empty', text: '当前没有打印或交接记录。' })];

  return list.map((job) => {
    const key = toKey(job.state);
    const [label, tone] = jobStates[key] || [job.state || '未知', 'unknown'];
    const plateTag = job.plate ? `第 ${job.plate} 盘` : '';
    const detailLine = [job.printerName || '未知打印机', job.fileName || ''].filter(Boolean).join(' · ');
    const materialLine = Array.isArray(job.requiredMaterials) && job.requiredMaterials.length
      ? `切片需要材质 · ${job.requiredMaterials.join(' / ')}`
      : '';
    const supplyLine = Array.isArray(job.supplyChoices) && job.supplyChoices.length
      ? `Connect 料槽候选 · ${job.supplyChoices.join(' / ')}`
      : job.handoffSupplySummary || '';
    const noteLine = key === 'handed_to_connect'
      ? (job.message || '已请求 Bambu Connect 导入，请核对窗口中的文件和设备。')
      : key === 'printing' && Number.isFinite(Number(job.progress))
        ? `${Math.round(job.progress)}% · 预计剩余 ${formatEta(job.etaSeconds ?? job.remainingMinutes, job.etaSeconds !== undefined ? { unit: 'seconds' } : {})}`
        : job.error || '';

    const buttons = [];
    if (job.sliceVerified) {
      buttons.push(
        el('a', {
          className: 'button button-small button-outline',
          href: `/api/jobs/${encodeURIComponent(job.id)}/slice`,
          text: '下载切片',
        }),
      );
    }
    if (handoffPendingStates.has(key) && state.dashboard.connectSendTest && !job.connectSendResult) {
      buttons.push(
        el('button', {
          type: 'button',
          className: 'button button-small button-primary',
          text: '检查并代点发送',
          onClick: () => actions.onConnectSend?.(job),
        }),
      );
    }
    if (handoffPendingStates.has(key) || key === 'unknown' || key === 'uncertain') {
      buttons.push(
        el('button', {
          type: 'button',
          className: 'button button-small button-outline',
          text: '标为已完成',
          onClick: () => actions.onResolve?.(job, 'completed'),
        }),
        el('button', {
          type: 'button',
          className: 'button button-small button-outline',
          text: '关闭/取消',
          onClick: () => actions.onResolve?.(job, 'cancelled'),
        }),
      );
    }
    if (finishedStates.has(key)) {
      if (job.photoType) {
        buttons.push(
          el('a', {
            className: 'button button-small button-outline',
            href: `/api/jobs/${encodeURIComponent(job.id)}/photo`,
            target: '_blank',
            text: '完工照片',
          }),
        );
      }
      buttons.push(
        el('button', {
          type: 'button',
          className: 'button button-small button-outline',
          text: '删除',
          onClick: () => actions.onDelete?.(job),
        }),
      );
    }

    return el(
      'div',
      { className: `job-row is-${tone}`, dataset: { jobId: String(job.id) } },
      el('div', { className: 'job-row-head' },
        el('div', { className: 'job-title-wrap' },
          el('strong', { text: job.modelName || '未命名任务' }),
          plateTag ? el('span', { className: 'job-plate-tag', text: plateTag }) : null,
        ),
        el('span', { className: `status-pill is-${tone}`, text: label }),
      ),
      detailLine ? el('p', { className: 'job-meta', text: detailLine }) : null,
      noteLine ? el('p', { className: 'job-meta', text: noteLine }) : null,
      materialLine ? el('p', { className: 'job-meta', text: materialLine }) : null,
      supplyLine ? el('p', { className: `job-meta ${job.handoffSupplyStatus === 'mismatch' ? 'is-danger' : ''}`, text: supplyLine }) : null,
      createPrepProgress(job),
      buttons.length ? el('div', { className: 'job-actions' }, ...buttons) : null,
    );
  });
}

export function renderPrinters() {
  const wrap = document.getElementById('printers');
  if (!wrap) return;
  wrap.replaceChildren(...createPrinterRows(state.dashboard.printers, state.telemetry, state.dashboard));
}

export function renderFleet() {
  return renderFleetCards(state, {
    onConfigure: (id, opts) => openPrinter(id, opts),
  });
}

function renderJobs() {
  const wrap = document.getElementById('jobs');
  const activeCount = document.getElementById('active-count');
  const clearBtn = document.getElementById('clear-finished-jobs');
  const historyToggle = document.getElementById('history-toggle-wrap');
  const jobs = state.dashboard.jobs ?? [];

  const runningJobs = jobs.filter((job) => activeRunningStates.has(toKey(job.state)) && toKey(job.state) !== 'unknown');
  const uncertainJobs = jobs.filter((job) => toKey(job.state) === 'unknown');
  const handoffJobs = jobs.filter((job) => handoffPendingStates.has(toKey(job.state)) && !isStaleOrSupersededHandoff(job, jobs));
  const archivedJobs = jobs.filter((job) => finishedStates.has(toKey(job.state)) || isStaleOrSupersededHandoff(job, jobs));

  if (activeCount) {
    const badges = [];
    if (runningJobs.length) badges.push(`${runningJobs.length} 执行中`);
    if (uncertainJobs.length) badges.push(`${uncertainJobs.length} 待确认`);
    if (handoffJobs.length) badges.push(`${handoffJobs.length} 待 Connect 确认`);
    activeCount.textContent = badges.join(' · ') || '空闲';
  }
  if (clearBtn) clearBtn.hidden = archivedJobs.length === 0;
  if (!wrap) return;

  const jobActions = {
    onConnectSend: async (job) => {
      try {
        await api(`/api/jobs/${encodeURIComponent(job.id)}/connect-send`, { method: 'POST', body: { confirmed: true } });
        showToast('已触发 Connect 代点发送');
        await reload(true);
      } catch (error) {
        showToast(error.message);
      }
    },
    onResolve: async (job, outcome) => {
      try {
        await api(`/api/jobs/${encodeURIComponent(job.id)}/resolve`, { method: 'POST', body: { outcome } });
        showToast(outcome === 'completed' ? '已标为完成' : '已关闭该记录');
        await reload(true);
      } catch (error) {
        showToast(error.message);
      }
    },
    onDelete: async (job) => {
      try {
        await api(`/api/jobs/${encodeURIComponent(job.id)}`, { method: 'DELETE' });
        showToast('已移除记录');
        await reload(true);
      } catch (error) {
        showToast(error.message);
      }
    },
  };

  const visibleJobs = [...runningJobs, ...uncertainJobs, ...handoffJobs];
  if (state.showHistoryJobs) {
    visibleJobs.push(...archivedJobs);
  }

  wrap.replaceChildren(...createJobRows(visibleJobs, jobActions));

  if (historyToggle) {
    historyToggle.hidden = archivedJobs.length === 0;
    if (archivedJobs.length > 0) {
      historyToggle.replaceChildren(
        el('button', {
          type: 'button',
          className: 'button button-small button-outline full-width',
          text: state.showHistoryJobs ? `收起历史记录 (${archivedJobs.length})` : `查看已结束记录 (${archivedJobs.length})`,
          onClick: () => {
            state.showHistoryJobs = !state.showHistoryJobs;
            renderJobs();
          },
        }),
      );
    } else {
      historyToggle.replaceChildren();
    }
  }
}

function renderHeaderAndNotices() {
  const envEl = document.getElementById('environment');
  const connEl = document.getElementById('connection');
  const connText = document.getElementById('connection-text');
  if (envEl) {
    const channelText = state.dashboard.channel === 'connect' ? 'Bambu Connect' : 'Bambuddy';
    envEl.textContent = `${state.dashboard.mode === 'live' ? '实机模式' : state.dashboard.mode} · ${channelText}`;
  }
  const errorText = state.dashboard.connectionError || (state.dashboard.connect?.issues?.[0] ?? '');
  if (connEl) connEl.hidden = !errorText;
  if (connText) connText.textContent = errorText;
}

function renderLibrary() {
  const grid = document.getElementById('model-grid');
  const count = document.getElementById('library-count');
  const allModels = state.dashboard.models ?? [];
  const q = toKey(state.modelSearch);
  const models = allModels.filter((model) => {
    if (!q) return true;
    return toKey(model.name).includes(q) || (model.files ?? []).some((f) => toKey(f.name).includes(q));
  });

  if (count) {
    count.textContent = allModels.length
      ? (models.length === allModels.length ? `共 ${allModels.length} 个模型集合` : `匹配 ${models.length} / ${allModels.length} 个模型`)
      : '暂无模型集合';
  }
  if (!grid) return;

  if (!models.length) {
    grid.replaceChildren(
      el('div', { className: 'empty', text: allModels.length ? '没有匹配搜索条件的模型。' : '模型库为空，点击右上角「＋ 导入 3MF」导入模型。' }),
    );
    return;
  }

  grid.replaceChildren(
    ...models.map((model) => {
      const files = model.files ?? [];
      const firstFile = files[0];
      const plateCount = files.reduce((sum, file) => sum + (file.plates?.length || 1), 0);
      const missingConfig = files.some((file) => file.hasProjectSettings === false);
      return el(
        'article',
        { className: 'model-card' },
        el('div', { className: 'model-thumb' },
          firstFile?.thumbnailUrl ? el('img', { src: firstFile.thumbnailUrl, alt: model.name }) : el('span', { className: 'model-thumb-empty', text: '3MF' }),
          firstFile?.embeddedModel ? el('span', { className: 'model-thumb-badge', text: knownModelCode(firstFile.embeddedModel) || firstFile.embeddedModel }) : null,
        ),
        el('div', { className: 'model-card-body' },
          el('strong', { text: model.name }),
          el('span', { className: 'model-card-meta', text: `${files.length} 个文件 · ${plateCount} 盘` }),
          missingConfig ? el('span', { className: 'model-warn-tag', text: '部分 3MF 缺少打印配置' }) : null,
          el('div', { className: 'model-card-actions' },
            firstFile
              ? el('button', { type: 'button', className: 'button button-small button-primary', text: '打印', onClick: () => openPrint(model.id, firstFile.id) })
              : null,
            el('button', { type: 'button', className: 'button button-small button-outline', text: '管理', onClick: () => openManage(model) }),
          ),
        ),
      );
    }),
  );
}

export function render() {
  renderHeaderAndNotices();
  renderLibrary();
  renderPrinters();
  renderJobs();
  renderFleet();
}

export function openManage(model) {
  const nameInput = el('input', { type: 'text', className: 'input', value: model.name });
  const uploadInput = el('input', { type: 'file', accept: '.3mf', className: 'input' });
  const deleteBar = el('div', { className: 'delete-confirm-bar', hidden: true });

  const fileRows = (model.files ?? []).map((file) =>
    el('div', { className: 'choice-row' },
      el('div', { className: 'choice-row-top' },
        el('div', {},
          el('strong', { text: file.name }),
          el('div', {
            className: 'muted',
            text: [
              file.embeddedModel || '未标机型',
              `${normalizePlates(file).length} 盘`,
              file.hasProjectSettings === false ? '⚠ 缺少切片配置' : '配置完整',
            ].join(' · '),
          }),
        ),
        el('div', { className: 'job-actions' },
          el('button', { type: 'button', className: 'button button-small button-primary', text: '打印', onClick: () => openPrint(model.id, file.id) }),
          el('button', { type: 'button', className: 'button button-small button-outline', text: '设默认机台', onClick: () => openMapping(model, file) }),
          el('button', {
            type: 'button',
            className: 'button button-small button-outline',
            text: '删除',
            onClick: async () => {
              try {
                await api(`/api/models/${encodeURIComponent(model.id)}/files/${encodeURIComponent(file.id)}`, { method: 'DELETE' });
                closeDialog();
                showToast('已删除文件');
                await reload(true);
              } catch (error) {
                showDialogError(error.message);
              }
            },
          }),
        ),
      ),
    ));

  const form = el(
    'form',
    {
      className: 'form-stack',
      onSubmit: async (event) => {
        event.preventDefault();
        try {
          await api(`/api/models/${encodeURIComponent(model.id)}`, { method: 'PATCH', body: { name: nameInput.value.trim() } });
          closeDialog();
          showToast('模型名称已保存');
          await reload(true);
        } catch (error) {
          showDialogError(error.message);
        }
      },
    },
    el('label', { className: 'field' }, el('span', { text: '模型集合名称' }), nameInput),
    el('div', { className: 'field' }, el('span', { text: '已导入 3MF 文件' }), ...(fileRows.length ? fileRows : [el('p', { className: 'muted', text: '暂无 3MF 文件' })])),
    el('label', { className: 'field' }, el('span', { text: '追加导入 .3mf' }), uploadInput),
    el('button', {
      type: 'button',
      className: 'button button-small button-outline',
      text: '上传所选 .3mf',
      onClick: async () => {
        const chosen = uploadInput.files?.[0];
        if (!chosen) return showDialogError('请先选择一个 .3mf 文件');
        try {
          const uploaded = await api(`/api/models/${encodeURIComponent(model.id)}/files?name=${encodeURIComponent(chosen.name)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: chosen,
          });
          closeDialog();
          if (uploaded?.hasProjectSettings === false) {
            showToast('已导入，但该 3MF 缺少切片配置，请先在 Studio 重新保存后再打印', 4500);
          } else {
            showToast(`已导入 ${chosen.name}`);
          }
          await reload(true);
        } catch (error) {
          showDialogError(error.message);
        }
      },
    }),
    deleteBar,
    el('div', { className: 'dialog-actions' },
      el('button', {
        type: 'button',
        className: 'button button-danger',
        text: '删除模型',
        onClick: () => {
          deleteBar.hidden = false;
          deleteBar.replaceChildren(
            el('span', { text: `确认删除「${model.name}」及其下文件？` }),
            el('button', {
              type: 'button',
              className: 'button button-small button-danger',
              text: '确认删除',
              onClick: async () => {
                try {
                  await api(`/api/models/${encodeURIComponent(model.id)}`, { method: 'DELETE' });
                  closeDialog();
                  showToast('已删除模型集合');
                  await reload(true);
                } catch (error) {
                  showDialogError(error.message);
                }
              },
            }),
          );
        },
      }),
      el('button', { type: 'submit', className: 'button button-primary', text: '保存名称' }),
    ),
  );
  showDialog(`管理模型 · ${model.name}`, form);
}

export function openMapping(model, file) {
  const compatible = (state.dashboard.printers ?? []).filter((printer) => compatiblePrinter(file, printer));
  const list = compatible.length ? compatible : (state.dashboard.printers ?? []);
  if (!list.length) return showToast('请先添加至少一台打印机');

  const printerSelect = el(
    'select',
    { className: 'input' },
    list.map((p) => el('option', { value: p.id, text: `${p.name} (${p.model})` })),
  );
  const plates = normalizePlates(file);
  const plateSelect = el(
    'select',
    { className: 'input' },
    plates.map((plate) => el('option', { value: String(plate.index), text: `第 ${plate.index} 盘${plate.name ? ` · ${plate.name}` : ''}` })),
  );
  showDialog(
    `设默认机台 · ${file.name}`,
    el('form', {
      className: 'form-stack',
      onSubmit: async (event) => {
        event.preventDefault();
        try {
          await api(`/api/models/${encodeURIComponent(model.id)}/mappings/${encodeURIComponent(printerSelect.value)}`, {
            method: 'PUT',
            body: { fileId: file.id, plate: Number(plateSelect.value) },
          });
          closeDialog();
          showToast('默认机台与打印盘已保存');
          await reload(true);
        } catch (error) {
          showDialogError(error.message);
        }
      },
    },
    el('label', { className: 'field' }, el('span', { text: '目标打印机' }), printerSelect),
    el('label', { className: 'field' }, el('span', { text: '默认打印盘' }), plateSelect),
    el('div', { className: 'dialog-actions' },
      el('button', { type: 'button', className: 'button button-outline', text: '取消', onClick: closeDialog }),
      el('button', { type: 'submit', className: 'button button-primary', text: '保存' }),
    )),
  );
}

export function openPrinter(printerIdOrObj = null, options = {}) {
  const existing = typeof printerIdOrObj === 'string'
    ? (state.dashboard.printers ?? []).find((p) => sameId(p.id, printerIdOrObj)) || null
    : printerIdOrObj;
  const isEditing = Boolean(existing);
  const nameInput = el('input', { type: 'text', className: 'input', value: existing?.name || '', placeholder: '例如：X2DOOM' });
  const modelInput = el('input', { type: 'text', className: 'input', value: existing?.model || '', placeholder: '例如：X2D / H2D / P1S' });
  const ipInput = el('input', { type: 'text', className: 'input', placeholder: existing?.lanConfigured ? '已配置（输入新 IP 将更新）' : '例如：192.168.1.50' });
  const serialInput = el('input', { type: 'text', className: 'input', placeholder: existing?.lanConfigured ? '已配置（留空沿用）' : '设备序列号 (SN)' });
  const accessInput = el('input', { type: 'password', className: 'input', placeholder: existing?.lanConfigured ? '已配置（留空沿用）' : 'LAN 访问码' });
  if (options.discovered) {
    ipInput.value = options.discovered.host || '';
    serialInput.value = options.discovered.serial || '';
  }
  const cameraCheck = el('input', { type: 'checkbox', checked: existing ? existing.cameraEnabled !== false : true });
  const discoveryBox = el('div', { className: 'discovery-results', hidden: true });
  const testResultBox = el('div', { className: 'discovery-results', hidden: true });
  const deleteBar = el('div', { className: 'delete-confirm-bar', hidden: true });
  let clearLanRequested = false;

  const resetClearLan = () => { clearLanRequested = false; };
  ipInput.addEventListener('input', resetClearLan);
  serialInput.addEventListener('input', resetClearLan);
  accessInput.addEventListener('input', resetClearLan);

  const isConnect = state.dashboard.channel === 'connect';
  const scanBtn = isConnect
    ? el('button', {
        type: 'button',
        className: 'button button-small button-outline',
        text: '扫描局域网设备',
        onClick: async () => {
          const openToken = currentDialogSession();
          discoveryBox.hidden = false;
          discoveryBox.replaceChildren(el('span', { className: 'muted', text: '正在扫描局域网 SSDP 设备...' }));
          try {
            const result = await api('/api/monitor/discover');
            const dialogEl = document.getElementById('dialog');
            if (!dialogEl?.open || openToken !== currentDialogSession()) return;
            const devices = result?.devices ?? [];
            if (!devices.length) {
            discoveryBox.replaceChildren(el('span', { className: 'muted', text: '未发现打印机。请检查设备与电脑是否处于同一局域网，也可以手动填写。' }));
              return;
            }
            discoveryBox.replaceChildren(
              ...devices.map((dev) =>
                el('button', {
                  type: 'button',
                  className: 'choice-chip',
                  text: `${dev.name || dev.model || 'Bambu'} · ${dev.host || dev.ipAddress || ''} (${dev.serial || ''})`,
                  onClick: async () => {
                    clearLanRequested = false;
                    if (isEditing && (!dev.name || dev.name.trim().toLowerCase() !== existing.name.trim().toLowerCase())) {
                      discoveryBox.replaceChildren(el('span', { className: 'error-text', text: '扫描设备名称与当前打印机不一致，请核对实体机和 Connect 名称。' }));
                      return;
                    }
                    if (isEditing && !existing.lanConfigured && devices.filter(item => item.name?.trim().toLowerCase() === dev.name.trim().toLowerCase()).length > 1) {
                      discoveryBox.replaceChildren(el('span', { className: 'error-text', text: '扫描到多台同名设备，请先区分实体机名称。' }));
                      return;
                    }
                    if (!isEditing && dev.name && dev.model) {
                      const matches = (state.dashboard.printers ?? []).filter(printer =>
                        printer.name.trim().toLowerCase() === dev.name.trim().toLowerCase());
                      if (matches.length) {
                        discoveryBox.replaceChildren(el('span', { className: 'error-text', text: '工作台已有同名设备，请在该设备的设置中核对并绑定。' }));
                        return;
                      }
                      try {
                        const created = await api('/api/printers', { method: 'POST', body: { name: dev.name, model: dev.model } });
                        await reload(true);
                        closeDialog();
                        openPrinter(created.id, { discovered: dev });
                        showToast('已添加设备，请填写 LAN 访问码以连接监控');
                      } catch (error) {
                        discoveryBox.replaceChildren(el('span', { className: 'error-text', text: error.message }));
                      }
                      return;
                    }
                    if (dev.name && !nameInput.value.trim()) nameInput.value = dev.name;
                    if (dev.model && !modelInput.value.trim()) modelInput.value = dev.model;
                    if (dev.host || dev.ipAddress) ipInput.value = dev.host || dev.ipAddress;
                    if (dev.serial) serialInput.value = dev.serial;
                    showToast('已回填发现的设备信息');
                  },
                })),
            );
          } catch (error) {
            const dialogEl = document.getElementById('dialog');
            if (!dialogEl?.open || openToken !== currentDialogSession()) return;
            discoveryBox.replaceChildren(el('span', { className: 'error-text', text: error.message }));
          }
        },
      })
    : null;

  const testLanBtn = isConnect && existing?.lanConfigured
    ? el('button', {
        type: 'button',
        className: 'button button-small button-outline',
        text: '测试连接与相机',
        onClick: async () => {
          const openToken = currentDialogSession();
          testResultBox.hidden = false;
          testResultBox.replaceChildren(el('span', { className: 'muted', text: '正在探测 MQTTS 8883 与摄像头...' }));
          try {
            const report = await api(`/api/printers/${encodeURIComponent(existing.id)}/test-lan`, { method: 'POST', body: {} });
            if (openToken !== currentDialogSession()) return;
            const mqttText = report?.mqtt?.ok ? 'MQTT 连通正常' : `MQTT 失败：${report?.mqtt?.message || report?.mqtt?.reason || '未连上'}`;
            const camText = report?.camera?.skipped ? '相机已关闭' : report?.camera?.ok ? '相机取帧正常' : `相机异常：${report?.camera?.message || '未取到画面'}`;
            testResultBox.replaceChildren(
              el('span', { className: report?.mqtt?.ok ? 'muted' : 'error-text', text: `${mqttText} · ${camText}` }),
            );
          } catch (error) {
            if (openToken !== currentDialogSession()) return;
            testResultBox.replaceChildren(el('span', { className: 'error-text', text: error.message }));
          }
        },
      })
    : null;

  const clearBtn = isConnect && existing?.lanConfigured
    ? el('button', {
        type: 'button',
        className: 'button button-small button-outline',
        text: '清除监控绑定',
        onClick: () => {
          clearLanRequested = true;
          ipInput.value = '';
          serialInput.value = '';
          accessInput.value = '';
          showToast('已标记清除监控绑定，点击保存后生效');
        },
      })
    : null;

  const form = el(
    'form',
    {
      className: 'form-stack',
      onSubmit: async (event) => {
        event.preventDefault();
        clearDialogError();
        try {
          const payload = buildPrinterPayload({
            name: nameInput.value,
            model: modelInput.value,
            connectMode: isConnect,
            lanConfigured: Boolean(existing?.lanConfigured),
            clearLanRequested,
            ipAddress: ipInput.value,
            serialNumber: serialInput.value,
            accessCode: accessInput.value,
            cameraEnabled: cameraCheck.checked,
          });
          const url = isEditing ? `/api/printers/${encodeURIComponent(existing.id)}` : '/api/printers';
          await api(url, { method: isEditing ? 'PATCH' : 'POST', body: payload });
          closeDialog();
          showToast(isEditing ? '已保存打印机配置' : '已添加打印机');
          await reload(true);
        } catch (error) {
          showDialogError(error.message);
        }
      },
    },
    el('label', { className: 'field' }, el('span', { text: '打印机名称（需与 Bambu Connect 名称一致）' }), nameInput),
    el('label', { className: 'field' }, el('span', { text: '打印机型号' }), modelInput),
    isConnect
      ? el('div', { className: 'lan-section' },
          el('div', { className: 'lan-section-head' },
            el('strong', { text: '局域网只读监控与相机' }),
            el('div', { className: 'job-actions' }, scanBtn, testLanBtn, clearBtn),
          ),
          discoveryBox,
          testResultBox,
          el('label', { className: 'field' }, el('span', { text: '局域网 IP' }), ipInput),
          el('label', { className: 'field' }, el('span', { text: '设备序列号 (SN)' }), serialInput),
          el('label', { className: 'field' }, el('span', { text: 'LAN 访问码' }), accessInput),
          el('label', { className: 'checkbox-field' }, cameraCheck, el('span', { text: '启用实时摄像头画面' })),
        )
      : null,
    deleteBar,
    el('div', { className: 'dialog-actions' },
      isEditing
        ? el('button', {
            type: 'button',
            className: 'button button-danger',
            text: '删除打印机',
            onClick: () => {
              deleteBar.hidden = false;
              deleteBar.replaceChildren(
                el('span', { text: `确认删除「${existing.name}」？将自动解绑模型映射（历史任务保留）。` }),
                el('button', {
                  type: 'button',
                  className: 'button button-small button-danger',
                  text: '确认删除',
                  onClick: async () => {
                    try {
                      await api(`/api/printers/${encodeURIComponent(existing.id)}`, { method: 'DELETE' });
                      stopCardCamera(existing.id);
                      closeDialog();
                      showToast(`已删除打印机「${existing.name}」`);
                      await reload(true);
                    } catch (error) {
                      showDialogError(error.message);
                    }
                  },
                }),
                el('button', {
                  type: 'button',
                  className: 'button button-small button-outline',
                  text: '取消',
                  onClick: () => {
                    deleteBar.hidden = true;
                    deleteBar.replaceChildren();
                  },
                }),
              );
            },
          })
        : null,
      el('button', { type: 'button', className: 'button button-outline', text: '取消', onClick: closeDialog }),
      el('button', { type: 'submit', className: 'button button-primary', text: isEditing ? '保存配置' : '添加打印机' }),
    ),
  );

  showDialog(isEditing ? `配置打印机 · ${existing.name}` : '添加打印机', form);
  if (options?.autoDiscover && scanBtn) {
    if (typeof scanBtn.click === 'function') scanBtn.click();
    else scanBtn.dispatchEvent?.({ type: 'click' });
  }
}

export function openPrint(modelOrId, preferredFileId = null, initialPlate = null) {
  const model = typeof modelOrId === 'string'
    ? (state.dashboard.models ?? []).find((item) => sameId(item.id, modelOrId))
    : modelOrId;
  if (!model) return showToast('找不到该模型集合');
  const files = model.files ?? [];
  if (!files.length) return showToast('该模型还没有可用的 3MF 文件');

  let selectedFile = (preferredFileId ? files.find((item) => sameId(item.id, preferredFileId)) : files[0]) || files[0];
  let plates = normalizePlates(selectedFile);
  let selectedPlate = Number(initialPlate) || plates[0].index;

  const printers = state.dashboard.printers ?? [];
  const details = state.telemetry?.details ?? {};
  const available = (printer) => details[printer.id]?.online === true
    && ['idle', 'finish'].includes(details[printer.id]?.status);
  const mapped = (model.mappings ?? []).find((m) => sameId(m.fileId, selectedFile.id));
  const initialEvalOk = printers.find((printer) => available(printer) && compatiblePrinter(selectedFile, printer) && evaluatePrinterMaterials(selectedFile, selectedPlate, details[printer.id]).status !== 'mismatch');
  let selectedPrinterId = mapped && printers.some(p => sameId(p.id, mapped.printerId) && available(p) && compatiblePrinter(selectedFile, p))
    ? mapped.printerId
    : initialEvalOk?.id || '';
  const manualOverrides = new Map();

  const fileSelect = el(
    'select',
    { className: 'input' },
    files.map((item) => el('option', { value: item.id, text: `${item.name}${item.embeddedModel ? ` (${item.embeddedModel})` : ''}`, selected: sameId(item.id, selectedFile.id) })),
  );
  const plateSelect = el('select', { className: 'input' });
  const fileConfigWarn = el('p', { className: 'form-warn', hidden: true });
  const printerWrap = el('div', { className: 'choice-list' });
  const materialWrap = el('div', { className: 'material-preview-box' });
  const bedConfirmedCheck = el('input', { type: 'checkbox', checked: false });
  const bedConfirmWrap = el('label', { className: 'checkbox-field' }, bedConfirmedCheck, el('span', { text: '我已确认打印机热床已清空且设备可以打印' }));

  function rebuildPlateSelect() {
    plates = normalizePlates(selectedFile);
    if (!plates.some((p) => p.index === selectedPlate)) selectedPlate = plates[0].index;
    plateSelect.replaceChildren(
      ...plates.map((plate) => el('option', {
        value: String(plate.index),
        text: `第 ${plate.index} 盘${plate.name ? ` · ${plate.name}` : ''}`,
        selected: plate.index === selectedPlate,
      })),
    );
  }

  function refreshView() {
    fileConfigWarn.hidden = selectedFile.hasProjectSettings !== false;
    if (selectedFile.hasProjectSettings === false) {
      fileConfigWarn.textContent = '⚠ 该 3MF 缺少 Bambu Studio 切片配置，实机提交会被拒绝；请用 Studio 重新保存后导入。';
    }

    printerWrap.replaceChildren(
      ...(printers.length
        ? printers.map((printer) => {
            const modelMismatch = !compatiblePrinter(selectedFile, printer);
            const evalRes = evaluatePrinterMaterials(selectedFile, selectedPlate, details[printer.id]);
            const ready = available(printer);
            const blocked = !ready || modelMismatch || evalRes.status === 'mismatch';
            if (sameId(printer.id, selectedPrinterId) && blocked) {
              selectedPrinterId = '';
              bedConfirmedCheck.checked = false;
            }
            const checked = sameId(printer.id, selectedPrinterId) && !blocked;
            const radio = el('input', {
              type: 'radio',
              name: 'printer',
              value: printer.id,
              checked,
              disabled: blocked,
              onChange: () => {
                selectedPrinterId = printer.id;
                bedConfirmedCheck.checked = false;
                manualOverrides.clear();
                refreshView();
              },
            });
            const trays = (details[printer.id]?.trays ?? []).filter((t) => !trayIsEmpty(t));
            const subMsg = !ready
              ? (details[printer.id]?.online ? '设备当前非空闲状态' : '尚未检测到设备在线，请先扫描并连接。')
              : modelMismatch
              ? `机型不兼容：文件为 ${selectedFile.embeddedModel}，机器为 ${printer.model}`
              : trays.length
                ? `${evalRes.summary} · 当前装料：${trays.slice(0, 4).map(traySummaryLabel).join(' / ')}`
                : evalRes.summary;
            return el(
              'label',
              { className: `choice-row ${checked ? 'is-selected' : ''} ${blocked ? 'is-disabled' : ''}` },
              el('div', { className: 'choice-row-top' },
                el('div', { className: 'checkbox-field' }, radio, el('strong', { text: `${printer.name} (${printer.model || '未知'})` })),
                el('span', {
                  className: `status-pill is-${modelMismatch ? 'offline' : evalRes.tone}`,
                  text: !ready ? '不可用' : modelMismatch ? '机型不符' : evalRes.status === 'matched' ? '耗材匹配' : evalRes.status === 'mismatch' ? '耗材不符' : evalRes.status === 'ambiguous' ? '请选料槽' : '可选',
                }),
              ),
              el('p', { className: `choice-row-sub ${blocked ? 'is-danger' : ''}`, text: subMsg }),
            );
          })
        : [el('div', { className: 'empty', text: '没有可用的打印机，请先点右上角「＋ 添加打印机」。' })]),
    );

    const activeEval = evaluatePrinterMaterials(selectedFile, selectedPlate, details[selectedPrinterId]);
    if (!activeEval.matches.length) {
      materialWrap.replaceChildren(el('p', { className: 'muted', text: activeEval.summary }));
      return;
    }
    materialWrap.replaceChildren(
      el('div', { className: 'material-title', text: '本次耗材匹配预览' }),
      ...activeEval.matches.map((item, idx) => {
        const picked = manualOverrides.get(idx) || item.selected;
        return el('div', { className: 'material-row' },
          el('span', { className: 'material-req', text: `需求 #${idx + 1}：${item.req.type || '未知'}` }),
          item.candidates.length
            ? el('div', { className: 'material-slots' },
                ...item.candidates.map((tray) => el('button', {
                  type: 'button',
                  className: `tray-pick ${picked && trayLabel(picked) === trayLabel(tray) ? 'is-selected' : ''}`,
                  onClick: () => {
                    manualOverrides.set(idx, tray);
                    refreshView();
                  },
                }, el('span', { className: 'tray-dot', style: { backgroundColor: trayColorCss(tray.color) } }), el('span', { text: traySummaryLabel(tray) }))),
              )
            : el('span', { className: 'error-text', text: '实机缺失此耗材' }),
        );
      }),
    );
  }

  fileSelect.addEventListener('change', () => {
    selectedFile = files.find((item) => sameId(item.id, fileSelect.value)) || files[0];
    bedConfirmedCheck.checked = false;
    manualOverrides.clear();
    rebuildPlateSelect();
    refreshView();
  });
  plateSelect.addEventListener('change', () => {
    selectedPlate = Number(plateSelect.value);
    bedConfirmedCheck.checked = false;
    manualOverrides.clear();
    refreshView();
  });
  rebuildPlateSelect();
  refreshView();

  showDialog(
    `发起打印 · ${model.name}`,
    el('div', { className: 'form-stack' },
      files.length > 1 ? el('label', { className: 'field' }, el('span', { text: '选择 3MF 文件' }), fileSelect) : null,
      fileConfigWarn,
      el('label', { className: 'field' }, el('span', { text: '选择打印盘' }), plateSelect),
      el('div', { className: 'field' }, el('span', { text: '选择打印机' }), printerWrap),
      materialWrap,
      bedConfirmWrap,
      el('div', { className: 'dialog-actions' },
        el('button', { type: 'button', className: 'button button-outline', text: '取消', onClick: closeDialog }),
        el('button', {
          type: 'button',
          className: 'button button-primary',
          text: '开始切片并提交到 Connect',
          onClick: async () => {
            clearDialogError();
            if (!selectedPrinterId) return showDialogError('没有可用的目标打印机，请先核对机型与装料或添加设备。');
            if (!bedConfirmedCheck.checked) return showDialogError('请先勾选确认打印盘已清空且设备可以打印。');
            const evalRes = evaluatePrinterMaterials(selectedFile, selectedPlate, details[selectedPrinterId]);
            if (evalRes.status === 'mismatch') return showDialogError(evalRes.summary);
            try {
              await api('/api/jobs', {
                method: 'POST',
                body: {
                  modelId: model.id,
                  fileId: selectedFile.id,
                  printerId: selectedPrinterId,
                  plate: selectedPlate,
                  confirmed: true,
                  requestId: globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`,
                  selectedMaterials: evalRes.matches.map((item, idx) => {
                    const slot = manualOverrides.get(idx) || item.selected;
                    return slot
                      ? { type: trayMaterial(slot) || item.req.type, color: slot.color || item.req.color, slotCode: trayLabel(slot) }
                      : item.req;
                  }),
                },
              });
              closeDialog();
              showToast('任务已提交，后台正在自动切片并交接给 Connect');
              await reload(true);
            } catch (error) {
              showDialogError(error.message);
            }
          },
        }),
      ),
    ),
  );
}

export function openImport() {
  const nameInput = el('input', { type: 'text', className: 'input', placeholder: '选填：留空将自动使用 3MF 文件名' });
  const fileInput = el('input', { type: 'file', accept: '.3mf', className: 'input' });
  let created = null;
  let uploadUncertain = false;
  fileInput.addEventListener('change', () => {
    const chosen = fileInput.files?.[0];
    if (chosen && !nameInput.value.trim()) {
      nameInput.value = chosen.name.replace(/\.3mf$/i, '');
    }
  });
  showDialog(
    '导入 3MF 模型',
    el('form', {
      className: 'form-stack',
      onSubmit: async (event) => {
        event.preventDefault();
        clearDialogError();
        const chosen = fileInput.files?.[0];
        const modelName = nameInput.value.trim() || chosen?.name?.replace(/\.3mf$/i, '') || '';
        if (!modelName) return showDialogError('请填写模型名称或选择一个 .3mf 文件。');
        if (uploadUncertain) return showDialogError('上传结果尚未确认，请刷新后在已保存的模型集合中核对文件。');
        try {
          if (!created) {
            created = await api('/api/models', { method: 'POST', body: { name: modelName } });
            nameInput.disabled = true;
          }
          if (chosen) {
            const uploaded = await api(`/api/models/${encodeURIComponent(created.id)}/files?name=${encodeURIComponent(chosen.name)}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/octet-stream' },
              body: chosen,
            }).catch((error) => {
              if (!error.status || error.status >= 500) uploadUncertain = true;
              throw error;
            });
            closeDialog();
            if (uploaded?.hasProjectSettings === false) {
              showToast('模型已导入，但缺少 Bambu Studio 打印配置，请用 Studio 保存后重传', 4500);
            } else {
              showToast('模型与切片配置已导入');
            }
          } else {
            closeDialog();
            showToast('已创建模型集合');
          }
          await reload(true);
        } catch (error) {
          showDialogError(created?.id ? '模型集合已保存，请刷新后在该集合中核对文件。' + error.message : error.message);
        }
      },
    },
    el('label', { className: 'field' }, el('span', { text: '选择 .3mf 文件（推荐从 Bambu Studio 保存）' }), fileInput),
    el('label', { className: 'field' }, el('span', { text: '模型集合名称' }), nameInput),
    el('div', { className: 'dialog-actions' },
      el('button', { type: 'button', className: 'button button-outline', text: '取消', onClick: closeDialog }),
      el('button', { type: 'submit', className: 'button button-primary', text: '导入并保存' }),
    )),
  );
}

export async function reload(force = false) {
  const seq = ++reloadSequence;
  const dashboard = await api('/api/dashboard');
  if (!force && seq !== reloadSequence) return;
  if (seq !== reloadSequence) return;
  state.dashboard = {
    mode: dashboard.mode ?? 'live',
    channel: dashboard.channel ?? 'connect',
    connect: dashboard.connect ?? null,
    connectSendTest: Boolean(dashboard.connectSendTest),
    connectionError: dashboard.connectionError ?? null,
    models: dashboard.models ?? [],
    printers: dashboard.printers ?? [],
    jobs: dashboard.jobs ?? [],
  };
  render();
  await pollTelemetry(false);
}

export async function pollTelemetry(includeNotifications = true) {
  try {
    const data = await api('/api/monitor');
    state.telemetry = {
      message: data.message ?? '',
      details: data.details ?? {},
      printers: data.printers ?? [],
      summary: data.summary ?? null,
    };
    if (includeNotifications) {
      const notes = await api('/api/notifications?after=0').catch(() => null);
      for (const item of notes?.events ?? []) {
        if (!item?.id || seenNotificationIds.has(item.id)) continue;
        seenNotificationIds.add(item.id);
        if (item.message) showToast(item.message, 4000);
      }
    }
    renderPrinters();
    renderFleet();
  } catch {
    // Keep existing telemetry snapshot on transient poll errors.
  }
}

export async function bootFrontend() {
  document.querySelector('[data-action="import"]')?.addEventListener('click', openImport);
  document.querySelector('[data-action="add-printer"]')?.addEventListener('click', () => openPrinter(null, { autoDiscover: true }));
  document.querySelector('[data-action="close"]')?.addEventListener('click', closeDialog);
  document.getElementById('retry')?.addEventListener('click', () => reload(true));
  document.getElementById('model-search')?.addEventListener('input', (event) => {
    state.modelSearch = event.target.value;
    renderLibrary();
  });
  document.getElementById('clear-finished-jobs')?.addEventListener('click', async () => {
    try {
      const res = await api('/api/jobs/clear-history', { method: 'POST', body: { includeStaleHandoffs: true } });
      showToast(`已清理 ${res.removed ?? 0} 条已结束或过期交接记录`);
      await reload(true);
    } catch (error) {
      showToast(error.message);
    }
  });
  document.getElementById('fleet-filter')?.addEventListener('change', (event) => {
    state.fleetFilter = event.target.value;
    renderFleet();
  });
  document.getElementById('fleet-search')?.addEventListener('input', (event) => {
    state.fleetSearch = event.target.value;
    renderFleet();
  });

  await reload(true);
  clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    await pollTelemetry(true);
    if ((state.dashboard.jobs ?? []).some((job) => activeRunningStates.has(toKey(job.state)))) {
      await reload(false).catch(() => null);
    }
  }, 3000);
}

if (!globalThis.__CX_TEST_NO_AUTOBOOT__ && typeof document !== 'undefined') {
  bootFrontend().catch((error) => showToast(error.message));
}

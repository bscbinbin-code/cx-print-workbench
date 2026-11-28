import {
  el,
  formatEta,
  getPath,
  monitorBadges,
  readResponsePayload,
  sameId,
  setDialogCleanup,
  showDialog,
  svgEl,
  toKey,
  trayColorCss,
  trayIsEmpty,
  trayLabel,
  trayMaterial,
  trayRemainPercent,
} from './ui-kit.js';

const inlineCameraTimers = new Map();

export function stopCardCamera(printerId) {
  const key = String(printerId ?? '');
  const entry = inlineCameraTimers.get(key);
  if (!entry) return false;
  clearInterval(entry.timer);
  entry.abort?.();
  if (entry.blobUrl && typeof URL?.revokeObjectURL === 'function') {
    URL.revokeObjectURL(entry.blobUrl);
  }
  inlineCameraTimers.delete(key);
  return true;
}

export function syncHiddenCardCameras(visiblePrinterIds) {
  const visible = visiblePrinterIds instanceof Set
    ? new Set(Array.from(visiblePrinterIds, (id) => String(id)))
    : new Set((visiblePrinterIds ?? []).map((id) => String(id)));
  for (const key of Array.from(inlineCameraTimers.keys())) {
    if (!visible.has(key)) stopCardCamera(key);
  }
}

export function activeInlineCameraIds() {
  return new Set(inlineCameraTimers.keys());
}

function normalizePercent(value) {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.max(0, Math.min(100, Math.round(num))) : null;
}

function formatTempPair(current, target, unit = '°C') {
  const cur = Number.isFinite(Number(current)) ? Math.round(Number(current)) : null;
  const tgt = Number.isFinite(Number(target)) ? Math.round(Number(target)) : null;
  if (cur === null && tgt === null) return '—';
  return `${cur !== null ? cur : '—'} / ${tgt !== null ? tgt : 0}${unit}`;
}

function normalizeNozzles(source) {
  if (Array.isArray(source.nozzles) && source.nozzles.length) {
    return source.nozzles.map((nozzle, index) => {
      const temp = nozzle.temperature || nozzle;
      const isLeft = (nozzle.id ?? index) === 0;
      const label = source.nozzles.length > 1 ? (isLeft ? '左喷嘴' : '右喷嘴') : '喷嘴';
      return {
        id: nozzle.id ?? index,
        label: nozzle.active ? `${label} ●` : label,
        active: Boolean(nozzle.active),
        heating: Number(temp?.target) > 0,
        text: formatTempPair(temp?.value ?? temp?.temp, temp?.target, temp?.unit || '°C'),
      };
    });
  }
  const value = source.nozzleTemp ?? source.nozzle?.value;
  const target = source.nozzleTargetTemp ?? source.nozzle?.target;
  if (value !== undefined || target !== undefined) {
    return [{ id: 0, label: '喷嘴', active: true, heating: Number(target) > 0, text: formatTempPair(value, target) }];
  }
  return [];
}

function normalizeAmsUnits(source) {
  if (Array.isArray(source.amsUnits) && source.amsUnits.length) {
    return source.amsUnits.map((unit, idx) => ({
      id: unit.id ?? idx,
      label: unit.label || `AMS ${unit.id ?? idx}`,
      humidityRaw: unit.humidityRaw ?? unit.humidity ?? null,
      temp: unit.temperature ?? unit.temp ?? null,
      trays: Array.isArray(unit.trays) ? unit.trays : [],
    }));
  }
  const trays = Array.isArray(source.trays) ? source.trays : [];
  const grouped = new Map();
  for (const tray of trays) {
    if (!tray || tray.external) continue;
    const unitKey = tray.amsIndex ?? tray.amsId ?? 0;
    if (!grouped.has(unitKey)) {
      grouped.set(unitKey, { id: unitKey, label: tray.amsLabel || `AMS ${unitKey}`, humidityRaw: tray.humidityRaw ?? null, temp: null, trays: [] });
    }
    grouped.get(unitKey).trays.push(tray);
  }
  return Array.from(grouped.values());
}

export function fleetCardViewModel(cardInput, detailOverride, state = {}) {
  const source = detailOverride && typeof detailOverride === 'object'
    ? { ...cardInput, ...detailOverride, id: cardInput?.id ?? detailOverride?.id, name: cardInput?.name ?? detailOverride?.name, model: cardInput?.model ?? detailOverride?.model }
    : (cardInput || {});
  const statusKey = toKey(source.status || source.gcodeState || source.state) || (source.lanConfigured ? 'connecting' : 'unconfigured');
  const [badgeLabel, badgeTone] = monitorBadges[statusKey] || [source.label || '未知状态', 'unknown'];
  const stateLabel = source.label || badgeLabel.replace(/^监控状态：/, '');
  const progress = normalizePercent(source.progress);
  const currentLayer = source.currentLayer ?? source.layerNum ?? null;
  const totalLayers = source.totalLayers ?? null;
  const layerText = currentLayer !== null && totalLayers ? `${currentLayer}/${totalLayers} 层` : currentLayer !== null ? `第 ${currentLayer} 层` : '—';
  const etaText = source.remainingSeconds !== undefined
    ? formatEta(source.remainingSeconds, { unit: 'seconds' })
    : formatEta(source.remainingMinutes);
  const bedObj = source.bed && typeof source.bed === 'object' ? source.bed : { value: source.bedTemp, target: source.bedTargetTemp };
  const chamberObj = source.chamber && typeof source.chamber === 'object' ? source.chamber : { value: source.chamberTemp, target: source.chamberTargetTemp };
  const nozzles = normalizeNozzles(source);
  const amsUnits = normalizeAmsUnits(source);
  const allTrays = Array.isArray(source.trays) ? source.trays : [];
  const externalSpool = source.externalSpool || allTrays.find((tray) => tray?.external) || null;
  const fans = source.fans || {
    partPercent: source.partFanSpeed ?? source.coolingFanSpeed ?? null,
    auxPercent: source.auxFanSpeed ?? null,
    chamberPercent: source.chamberFanSpeed ?? null,
    heatbreakPercent: source.heatbreakFanSpeed ?? null,
  };
  const activeJob = (getPath(state, 'dashboard', 'jobs') ?? state.jobs ?? []).find((job) =>
    sameId(job.printerId, source.id) && ['queued', 'slicing', 'handing_off', 'uploading', 'preparing', 'printing', 'paused'].includes(toKey(job.state)));
  const taskName = source.task || source.taskName || source.subtaskName || activeJob?.fileName || activeJob?.modelName || '';
  const stage = source.group === 'printing' || ['running', 'printing', 'preparing'].includes(statusKey)
    ? 'printing'
    : statusKey === 'paused'
      ? 'paused'
      : ['failed', 'auth_failed', 'invalid_config', 'unreachable'].includes(statusKey) || (source.errors?.length > 0)
        ? 'attention'
        : source.online
          ? 'idle'
          : 'offline';

  return {
    id: source.id,
    name: source.name || '未命名打印机',
    model: source.model || '未识别型号',
    lanConfigured: Boolean(source.lanConfigured || source.online || statusKey !== 'unconfigured'),
    statusKey,
    stateLabel,
    stateTone: badgeTone,
    stage,
    stageLabel: source.stageLabel || '',
    online: Boolean(source.online),
    message: source.message || '',
    speedText: source.speed?.label && source.speed?.percent ? `${source.speed.label} ${source.speed.percent}%` : source.speed?.level ? `速度 ${source.speed.level}` : '',
    wifiSignal: source.wifiSignal || '',
    chamberLightOn: source.chamberLight === 'on' || source.chamberLight === true,
    taskName,
    progress,
    layerText,
    etaText,
    nozzles,
    bedText: formatTempPair(bedObj?.value, bedObj?.target, bedObj?.unit || '°C'),
    chamberText: formatTempPair(chamberObj?.value, chamberObj?.target, chamberObj?.unit || '°C'),
    fans,
    amsUnits,
    externalSpool,
    errors: Array.isArray(source.errors) ? source.errors : [],
    hasCamera: Boolean(source.hasCamera ?? (source.lanConfigured && source.cameraEnabled !== false)),
  };
}

/**
 * Render an SVG printer illustration modeled after ha-bambulab's Graphic Print Status Card
 * (Enclosed CoreXY vs Open Cantilever/A1 frame, chamber glow, printhead, and print height on build plate).
 */
function createPrinterIllustrationSvg(vm) {
  const isOpenFrame = /\b(A1|A1MINI|A2L|P1P)\b/i.test(String(vm.model));
  const chassisStroke = '#4b5058';
  const chamberFill = vm.chamberLightOn ? '#2a2d34' : '#181a1f';
  const accent = vm.stage === 'printing' ? '#00ae42' : vm.stage === 'attention' ? '#e04f44' : '#58606d';
  const printHeight = vm.progress !== null ? Math.max(6, Math.round((vm.progress / 100) * 44)) : (vm.stage === 'printing' ? 18 : 0);
  const headX = vm.stage === 'printing' ? 104 : 62;
  const headY = vm.stage === 'printing' ? 124 - printHeight : 64;

  const children = isOpenFrame
    ? [
        svgEl('rect', { x: 48, y: 158, width: 124, height: 14, rx: 4, fill: '#2c3037', stroke: chassisStroke, 'stroke-width': 2 }),
        svgEl('rect', { x: 56, y: 34, width: 10, height: 124, rx: 2, fill: '#3a3f48' }),
        svgEl('rect', { x: 154, y: 34, width: 10, height: 124, rx: 2, fill: '#3a3f48' }),
        svgEl('rect', { x: 52, y: 32, width: 116, height: 12, rx: 4, fill: '#454b54' }),
        svgEl('rect', { x: 64, y: 144, width: 92, height: 8, rx: 2, fill: '#555b65' }),
      ]
    : [
        svgEl('rect', { x: 38, y: 20, width: 144, height: 154, rx: 10, fill: '#262930', stroke: chassisStroke, 'stroke-width': 2.5 }),
        svgEl('rect', { x: 46, y: 18, width: 128, height: 10, rx: 4, fill: '#373c45' }),
        svgEl('rect', { x: 48, y: 42, width: 124, height: 116, rx: 6, fill: chamberFill, stroke: '#3c424c', 'stroke-width': 1.5 }),
        ...(vm.chamberLightOn
          ? [svgEl('rect', { x: 64, y: 45, width: 92, height: 4, rx: 2, fill: '#ffd86b' })]
          : []),
        svgEl('rect', { x: 60, y: 142, width: 100, height: 9, rx: 2, fill: '#565c66' }),
        svgEl('rect', { x: 48, y: 162, width: 124, height: 7, rx: 2, fill: '#1c1f24' }),
        svgEl('circle', { cx: 160, cy: 31, r: 3.5, fill: accent }),
      ];

  children.push(svgEl('rect', { x: 62, y: headY - 8, width: 96, height: 4, rx: 2, fill: '#7c838f' }));
  if (printHeight > 0) {
    children.push(
      svgEl('rect', { x: 84, y: 142 - printHeight, width: 52, height: printHeight, rx: 3, fill: '#00ae42', opacity: '0.88' }),
    );
  }
  children.push(
    svgEl('rect', { x: headX - 13, y: headY - 14, width: 26, height: 22, rx: 4, fill: '#3c424c', stroke: '#9aa2af', 'stroke-width': 1.5 }),
    svgEl('polygon', { points: `${headX - 4},${headY + 8} ${headX + 4},${headY + 8} ${headX},${headY + 15}`, fill: vm.nozzles.some((n) => n.heating) ? '#ff7a2f' : '#c0c6cf' }),
  );

  return svgEl('svg', { viewBox: '0 0 220 186', className: 'ha-printer-svg', 'aria-hidden': 'true' }, ...children);
}

/**
 * Render an SVG 3D spool graphic modeled after ha-bambulab's AMS / Spool Card.
 */
function createSpoolSvg(tray) {
  const empty = trayIsEmpty(tray);
  const color = empty ? '#30343c' : trayColorCss(tray.color);
  const remain = trayRemainPercent(tray) ?? (empty ? 0 : 100);
  const fillHeight = Math.max(4, Math.round((remain / 100) * 38));
  const yBottom = 50;
  return svgEl(
    'svg',
    { viewBox: '0 0 64 64', className: 'ha-spool-svg', 'aria-hidden': 'true' },
    svgEl('ellipse', { cx: 32, cy: 14, rx: 22, ry: 7, fill: '#353942', stroke: tray?.active ? '#00ae42' : '#585e6a', 'stroke-width': 2 }),
    svgEl('rect', { x: 14, y: 15, width: 36, height: 35, rx: 4, fill: '#1e2127' }),
    ...(!empty
      ? [svgEl('rect', { x: 16, y: yBottom - fillHeight, width: 32, height: fillHeight, rx: 3, fill: color })]
      : []),
    svgEl('ellipse', { cx: 32, cy: 50, rx: 22, ry: 7, fill: '#2a2e36', stroke: tray?.active ? '#00ae42' : '#585e6a', 'stroke-width': 2 }),
    svgEl('circle', { cx: 32, cy: 32, r: 7, fill: '#14161a', stroke: '#4c525d', 'stroke-width': 1.5 }),
  );
}

function buildHaVisualStage(vm, inlineOpen, cameraToggleBtn, cameraBox, isReadOnly, onConfigure) {
  const hudTop = el(
    'div',
    { className: 'ha-stage-hud-top' },
    el('div', { className: 'ha-stage-chips' },
      vm.stageLabel ? el('span', { className: 'hud-chip is-stage', text: vm.stageLabel }) : null,
      vm.speedText ? el('span', { className: 'hud-chip', text: vm.speedText }) : null,
      vm.wifiSignal ? el('span', { className: 'hud-chip', text: vm.wifiSignal }) : null,
      vm.chamberLightOn ? el('span', { className: 'hud-chip is-lit', text: '腔灯开' }) : null,
    ),
    el('div', { className: 'ha-stage-controls' }, cameraToggleBtn),
  );

  const sensorStrip = el(
    'div',
    { className: 'ha-stage-sensors' },
    ...(vm.nozzles.length
      ? vm.nozzles.map((n) => el('span', { className: `sensor-tag ${n.active ? 'is-active' : ''}`, text: `${n.label} ${n.text}` }))
      : [el('span', { className: 'sensor-tag', text: '喷头 —' })]),
    el('span', { className: 'sensor-tag', text: `热床 ${vm.bedText}` }),
    vm.chamberText !== '—' ? el('span', { className: 'sensor-tag', text: `腔温 ${vm.chamberText}` }) : null,
  );

  const stageBody = inlineOpen
    ? cameraBox
    : el('div', { className: 'ha-stage-artwork' },
        el('img', {
          className: 'ha-printer-photo',
          src: '/api/printer-images/' + encodeURIComponent(vm.model || ''),
          alt: vm.model ? vm.model + ' 打印机' : '打印机',
          onError: (event) => { event.currentTarget.hidden = true; },
        }));

  const setupOverlay = !vm.lanConfigured && !isReadOnly
    ? el('div', { className: 'ha-unconfigured-bar' },
        el('span', { text: '未接入局域网实时监控（当前仅作 Connect 派单名）' }),
        el('div', { className: 'ha-stage-chips' },
          el('button', {
            type: 'button',
            className: 'button button-small button-primary',
            text: '扫描局域网接入',
            onClick: () => onConfigure?.(vm.id, { autoDiscover: true }),
          }),
          el('button', {
            type: 'button',
            className: 'button button-small button-outline',
            text: '手动填写',
            onClick: () => onConfigure?.(vm.id, { autoDiscover: false }),
          }),
        ),
      )
    : null;

  return el(
    'div',
    { className: `ha-stage-viewport is-${vm.stage}` },
    hudTop,
    stageBody,
    sensorStrip,
    setupOverlay,
  );
}

function renderAmsSlotCard(tray) {
  const empty = trayIsEmpty(tray);
  const slotText = trayLabel(tray);
  const mat = trayMaterial(tray) || '耗材';
  const pct = trayRemainPercent(tray);
  const metaParts = [];
  if (!empty && pct !== null) metaParts.push(`${pct}%`);
  if (!empty && tray.active) metaParts.push('供料中');
  if (!empty && tray.colorName) metaParts.push(tray.colorName);

  return el(
    'div',
    { className: `ha-ams-slot ${empty ? 'is-empty' : ''} ${tray?.active ? 'is-active' : ''}` },
    createSpoolSvg(tray),
    el('div', { className: 'ha-ams-slot-info' },
      el('span', { className: 'ha-spool-slot', text: slotText }),
      el('strong', { className: 'ha-spool-type', text: empty ? '空槽' : mat }),
      metaParts.length ? el('span', { className: 'ha-spool-color', text: metaParts.join(' · ') }) : null,
    ),
  );
}

export function showCamera(printerOrId, optionalName) {
  const printerId = typeof printerOrId === 'object' ? printerOrId.id : printerOrId;
  const printerName = typeof printerOrId === 'object' ? printerOrId.name : optionalName;
  const title = `${printerName || '打印机'} · 实时画面`;
  const status = el('p', { className: 'camera-status', text: '正在拉取局域网快照...' });
  const img = el('img', { className: 'camera-frame', alt: title, hidden: true });
  let closed = false;
  let activeController = null;
  let activeBlobUrl = null;
  let timer = null;

  async function pullFrame() {
    if (closed) return;
    if (activeController) activeController.abort();
    const controller = new AbortController();
    activeController = controller;
    try {
      const response = await globalThis.fetch(
        `/api/printers/${encodeURIComponent(printerId)}/camera?t=${Date.now()}`,
        { signal: controller.signal },
      );
      if (closed || controller.signal.aborted) return;
      if (!response.ok) {
        const data = await readResponsePayload(response);
        img.hidden = true;
        status.textContent = data?.error || data?.message || `摄像头请求失败 (${response.status})`;
        return;
      }
      if (typeof response.blob === 'function' && typeof URL?.createObjectURL === 'function') {
        const nextUrl = URL.createObjectURL(await response.blob());
        if (closed || controller.signal.aborted) return;
        if (activeBlobUrl) URL.revokeObjectURL(activeBlobUrl);
        activeBlobUrl = nextUrl;
        img.src = nextUrl;
      } else {
        img.src = `/api/printers/${encodeURIComponent(printerId)}/camera?t=${Date.now()}`;
      }
      img.hidden = false;
      status.textContent = `最近更新 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`;
    } catch (error) {
      if (closed || error?.name === 'AbortError') return;
      img.hidden = true;
      status.textContent = error?.message || '暂未获取到实时画面';
    }
  }

  function cleanup() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    if (activeController) activeController.abort();
    if (activeBlobUrl && typeof URL?.revokeObjectURL === 'function') {
      URL.revokeObjectURL(activeBlobUrl);
      activeBlobUrl = null;
    }
  }

  showDialog(
    title,
    el('div', { className: 'camera-modal' },
      img,
      el('div', { className: 'camera-toolbar' },
        status,
        el('button', { type: 'button', className: 'button button-small button-outline', text: '立即刷新', onClick: pullFrame }),
      ),
    ),
  );
  setDialogCleanup(cleanup);
  const dialog = document.getElementById('dialog');
  dialog?.addEventListener('close', cleanup, { once: true });

  pullFrame();
  timer = setInterval(pullFrame, 2500);
  return cleanup;
}

function startInlineCamera(printer, hostBox, toggleButton, onAfterToggle) {
  const key = String(printer.id);
  if (inlineCameraTimers.has(key)) {
    stopCardCamera(key);
    onAfterToggle?.();
    return;
  }
  const note = el('span', { className: 'ha-camera-note', text: '正在连接相机流...' });
  const img = el('img', { className: 'ha-camera-img', alt: `${printer.name} 实时快照`, hidden: true });
  let controller = null;
  let blobUrl = null;

  async function pullInline() {
    if (!inlineCameraTimers.has(key)) return;
    controller?.abort();
    controller = new AbortController();
    try {
      const response = await globalThis.fetch(`/api/printers/${encodeURIComponent(printer.id)}/camera?t=${Date.now()}`, { signal: controller.signal });
      if (!inlineCameraTimers.has(key) || controller.signal.aborted) return;
      if (!response.ok) {
        const data = await readResponsePayload(response);
        note.textContent = data?.error || data?.message || '暂无摄像头帧';
        return;
      }
      if (typeof response.blob === 'function' && typeof URL?.createObjectURL === 'function') {
        const nextUrl = URL.createObjectURL(await response.blob());
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        blobUrl = nextUrl;
        img.src = nextUrl;
      } else {
        img.src = `/api/printers/${encodeURIComponent(printer.id)}/camera?t=${Date.now()}`;
      }
      img.hidden = false;
      note.textContent = `实时快照 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`;
    } catch (error) {
      if (error?.name !== 'AbortError') note.textContent = error?.message || '连接摄像头失败';
    }
  }

  hostBox.replaceChildren(
    img,
    el('div', { className: 'ha-camera-bar' },
      note,
      el('button', {
        type: 'button',
        className: 'button button-small button-outline',
        text: '弹窗放大',
        onClick: () => showCamera({ id: printer.id, name: printer.name }),
      }),
    ),
  );
  const timer = setInterval(pullInline, 3000);
  inlineCameraTimers.set(key, {
    timer,
    abort: () => controller?.abort(),
    get blobUrl() { return blobUrl; },
    hostBox,
  });
  toggleButton.textContent = '收起画面';
  pullInline();
  onAfterToggle?.();
}

export function printerCard(cardInput, detailOrState, options = {}) {
  const hasSeparateState = detailOrState && (detailOrState.dashboard || detailOrState.telemetry);
  const state = hasSeparateState ? detailOrState : {};
  const detailOverride = hasSeparateState ? getPath(detailOrState, 'telemetry', 'details', cardInput.id) : detailOrState;
  const actions = typeof options === 'function' ? { onConfigure: options } : options;
  const isReadOnly = Boolean(actions.readOnly);
  const vm = fleetCardViewModel(cardInput, detailOverride, state);
  if (vm.statusKey === 'unconfigured') {
    return el('article', { className: 'ha-card is-offline', dataset: { printerId: String(vm.id) } },
      el('div', { className: 'ha-card-head' },
        el('div', { className: 'ha-card-title' },
          el('strong', { text: vm.name + ' · ' + vm.model }),
          el('p', { className: 'ha-card-sub', text: '已保存的设备，尚未检测到在线状态' })),
        !isReadOnly ? el('button', {
          type: 'button', className: 'button button-small button-outline',
          text: '扫描局域网接入',
          onClick: () => actions.onConfigure?.(vm.id, { autoDiscover: true }),
        }) : null));
  }
  const inlineEntry = inlineCameraTimers.get(String(vm.id));
  const inlineOpen = Boolean(inlineEntry);
  const cameraBox = inlineEntry?.hostBox || el('div', { className: 'ha-camera-inline' });

  const cameraButton = vm.hasCamera
    ? el('button', {
        type: 'button',
        className: 'hud-btn',
        text: inlineOpen ? '收起画面' : '实时画面',
        onClick: (event) => {
          event?.stopPropagation?.();
          startInlineCamera(vm, cameraBox, cameraButton, actions.onRefreshView);
        },
      })
    : null;

  const hasNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
  const fanItems = [];
  if (hasNum(vm.fans.partPercent)) fanItems.push(['部件风扇', `${Math.round(vm.fans.partPercent)}%`]);
  if (hasNum(vm.fans.auxPercent)) fanItems.push(['辅助风扇', `${Math.round(vm.fans.auxPercent)}%`]);
  if (hasNum(vm.fans.chamberPercent)) fanItems.push(['内循环', `${Math.round(vm.fans.chamberPercent)}%`]);
  if (hasNum(vm.fans.heatbreakPercent)) fanItems.push(['热端风扇', `${Math.round(vm.fans.heatbreakPercent)}%`]);

  const head = el(
    'div',
    { className: 'ha-card-head' },
    el('div', { className: 'ha-card-title' },
      el('div', { className: 'ha-card-title-row' },
        el('strong', { text: vm.name }),
        el('span', { className: 'model-chip', text: vm.model }),
        el('span', { className: `status-pill is-${vm.stateTone}`, text: vm.stateLabel }),
      ),
      vm.message ? el('p', { className: 'ha-card-sub', text: vm.message }) : null,
    ),
    !isReadOnly && actions.onConfigure
      ? el('button', {
          type: 'button',
          className: 'button button-small button-outline',
          text: '配置 / 删机',
          onClick: () => actions.onConfigure(vm.id),
        })
      : null,
  );

  const printBlock = el(
    'div',
    { className: 'ha-progress-block' },
    el('div', { className: 'ha-progress-meta' },
      el('strong', { className: 'ha-task-name', text: vm.taskName || (vm.online ? '待命中 · 无正在执行任务' : '尚未收到任务信息') }),
      el('span', { className: 'ha-pct', text: vm.progress !== null ? `${vm.progress}%` : '—' }),
    ),
    el('div', { className: 'ha-progress-track' },
      el('div', { className: 'ha-progress-fill', style: { width: `${vm.progress ?? 0}%` } }),
    ),
    el('div', { className: 'ha-metrics-row' },
      el('span', { text: `层数 ${vm.layerText}` }),
      el('span', { text: `剩余 ${vm.etaText}` }),
      ...fanItems.map(([k, v]) => el('span', { text: `${k.replace('风扇', '')} ${v}` })),
    ),
  );

  const alertBanner = vm.errors.length
    ? el('div', { className: 'ha-alert-banner', text: `⚠ ${vm.errors.map((err) => err.description || err.message || err.code || err).join('；')}` })
    : null;

  const amsNodes = [];
  for (const unit of vm.amsUnits) {
    const unitTitle = unit.humidityRaw !== null && unit.humidityRaw !== undefined
      ? `AMS ${unit.id} · 湿度 ${unit.humidityRaw}%`
      : `AMS ${unit.id}`;
    amsNodes.push(
      el('div', { className: 'ha-ams-box' },
        el('div', { className: 'ha-ams-box-head' },
          el('strong', { text: `AMS ${unit.id}` }),
          el('span', { className: 'ha-ams-humidity', text: unitTitle }),
        ),
        el('div', { className: 'ha-ams-slot-grid' }, unit.trays.map(renderAmsSlotCard)),
      ),
    );
  }
  if (vm.externalSpool) {
    amsNodes.push(
      el('div', { className: 'ha-ams-box is-external' },
        el('div', { className: 'ha-ams-box-head' }, el('strong', { text: '外置料卷' })),
        el('div', { className: 'ha-ams-slot-grid is-single' }, renderAmsSlotCard(vm.externalSpool)),
      ),
    );
  }

  const amsSection = amsNodes.length
    ? el('div', { className: 'ha-ams-stack' }, amsNodes)
    : el('div', {
        className: 'ha-ams-empty',
        text: vm.lanConfigured ? '设备待命或尚未推送耗材槽位数据' : '绑定局域网监控后自动识别 AMS 与外置耗材',
      });

  return el(
    'article',
    { className: `ha-card is-${vm.stage}`, dataset: { printerId: String(vm.id) } },
    head,
    alertBanner,
    el('div', { className: 'ha-card-grid' },
      buildHaVisualStage(vm, inlineOpen, cameraButton, cameraBox, isReadOnly, actions.onConfigure),
      el('div', { className: 'ha-card-right' }, printBlock, amsSection),
    ),
  );
}

export function renderFleet(state, actions = {}) {
  const container = document.getElementById('fleet-cards');
  if (!container) return;
  const noteEl = document.getElementById('fleet-note');
  const toolsEl = document.getElementById('fleet-tools');
  const emptyEl = document.getElementById('fleet-empty');
  const summaryEl = document.getElementById('fleet-summary');

  const dashboardPrinters = getPath(state, 'dashboard', 'printers') ?? [];
  const telemetryPrinters = getPath(state, 'telemetry', 'printers') ?? [];
  const details = getPath(state, 'telemetry', 'details') ?? {};

  const merged = (telemetryPrinters.length ? telemetryPrinters : dashboardPrinters).map((printer) => {
    const dashMatch = dashboardPrinters.find((d) => sameId(d.id, printer.id));
    const detail = details[printer.id];
    return { ...(dashMatch || {}), ...printer, ...(detail || {}), id: printer.id };
  });
  for (const dashPrinter of dashboardPrinters) {
    if (!merged.some((item) => sameId(item.id, dashPrinter.id))) {
      const detail = details[dashPrinter.id];
      merged.push({ ...dashPrinter, ...(detail || {}), id: dashPrinter.id });
    }
  }

  const filter = state.fleetFilter || document.getElementById('fleet-filter')?.value || 'all';
  const query = toKey(state.fleetSearch ?? document.getElementById('fleet-search')?.value);
  const filtered = merged.filter((item) => {
    const statusKey = toKey(item.status || item.state);
    if (filter === 'printing' && !['running', 'printing', 'preparing', 'paused'].includes(statusKey)) return false;
    if (filter === 'idle' && !['idle', 'finished'].includes(statusKey)) return false;
    if (filter === 'attention' && !['failed', 'auth_failed', 'invalid_config', 'unreachable'].includes(statusKey) && !(item.errors?.length)) return false;
    if (filter === 'offline' && item.online) return false;
    if (query) {
      const haystack = toKey(`${item.name} ${item.model} ${item.task || item.taskName} ${item.message}`);
      if (!haystack.includes(query)) return false;
    }
    return true;
  });

  syncHiddenCardCameras(new Set(filtered.map((item) => item.id)));

  if (noteEl) {
    noteEl.textContent = state.telemetry?.message || (merged.length ? `已管理 ${merged.length} 台打印机` : '尚未添加打印机');
  }
  if (toolsEl) toolsEl.hidden = merged.length === 0;
  if (emptyEl) emptyEl.hidden = filtered.length > 0 || merged.length === 0;
  if (summaryEl) {
    const onlineCount = merged.filter((p) => p.online).length;
    const printingCount = merged.filter((p) => ['running', 'printing', 'preparing'].includes(toKey(p.status))).length;
    summaryEl.replaceChildren(
      el('div', { className: 'summary-item' }, el('dt', { text: '设备总数' }), el('dd', { text: String(merged.length) })),
      el('div', { className: 'summary-item' }, el('dt', { text: '在线' }), el('dd', { text: String(onlineCount) })),
      el('div', { className: 'summary-item' }, el('dt', { text: '打印中' }), el('dd', { text: String(printingCount) })),
    );
  }

  const cardActions = {
    ...actions,
    onRefreshView: () => renderFleet(state, actions),
  };
  container.replaceChildren(...filtered.map((item) => printerCard(item, details[item.id], cardActions)));
}

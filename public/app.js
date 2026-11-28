const $ = (id) => document.getElementById(id);

const statuses = {
  idle: ['空闲', 'good'],
  ready: ['就绪', 'good'],
  available: ['可用', 'good'],
  online: ['在线，待确认', 'alert'],
  offline: ['离线', 'error'],
  busy: ['忙碌', 'active'],
  queued: ['等候中', 'active'],
  preparing: ['设备准备中', 'active'],
  slicing: ['切片中', 'active'],
  handing_off: ['正在交给 Connect', 'active'],
  handed_to_connect: ['已请求 Connect 导入', 'alert'],
  uploading: ['上传中', 'active'],
  waiting_for_start: ['等待开印', 'active'],
  printing: ['打印中', 'active'],
  running: ['打印中', 'active'],
  completed: ['已完成', 'good'],
  finished: ['已完成', 'good'],
  finish: ['已完成', 'good'],
  failed: ['失败', 'error'],
  error: ['错误', 'error'],
  cancelled: ['已取消', 'error'],
  canceled: ['已取消', 'error'],
  stopped: ['已停止', 'error'],
  paused: ['已暂停', 'alert'],
  awaiting_plate_clear: ['待清盘', 'alert'],
  unknown: ['状态待确认', 'alert'],
};
const finalStates = new Set(['completed', 'finished', 'finish', 'failed', 'cancelled', 'canceled', 'stopped', 'handed_to_connect']);
const canSelectPrinter = (printer) => Boolean(printer) &&
  (dashboard.channel === 'connect' || toKey(printer.state) === 'idle');

let dashboard = { mode: null, connectionError: null, models: [], printers: [], jobs: [] };
let connectionFailure = '';
let reloadSequence = 0;
let activeRefreshes = 0;
let formBusy = false;
let toastTimer;
let initialFocus;
const previousSections = new Map();

const toKey = (value) => String(value ?? '').trim().toLowerCase();
const sameId = (first, second) => String(first) === String(second);
const modelById = (id) => dashboard.models.find((model) => sameId(model.id, id));
const getPath = (...parts) => '/api/' + parts.map((part) => encodeURIComponent(part)).join('/');
const formatDate = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function button(text, className = 'button-outline', handleClick) {
  const element = node('button', 'button ' + className, text);
  element.type = 'button';
  if (handleClick) element.addEventListener('click', handleClick);
  return element;
}

function field(label, control) {
  const wrapper = node('label', 'field');
  wrapper.append(node('span', '', label), control);
  return wrapper;
}

function textInput(placeholder = '', value = '', settings = {}) {
  const element = node('input');
  element.type = settings.type || 'text';
  element.value = value;
  element.placeholder = placeholder;
  element.required = settings.required ?? false;
  element.maxLength = settings.maxLength ?? 180;
  element.autocomplete = 'off';
  return element;
}

function makeSelect(options, current = '') {
  const select = node('select');
  for (const { value, label } of options) {
    const item = node('option', '', label);
    item.value = value;
    select.append(item);
  }
  const values = Array.from(select.options, (option) => option.value);
  if (values.includes(String(current))) select.value = current;
  return select;
}

function statusPill(state) {
  const [label, tone] = statuses[toKey(state)] ?? statuses.unknown;
  return node('span', 'status tone-' + tone, label);
}

function uploadInput() {
  const upload = node('input');
  upload.type = 'file';
  upload.required = true;
  upload.accept = '.3mf';
  return upload;
}

function formActions(primary, onSecondary, secondaryText = '取消') {
  const actions = node('div', 'form-actions');
  actions.append(button(secondaryText, 'button-outline', onSecondary ?? closeDialog));
  if (primary) {
    const submit = button(primary, 'button-primary');
    submit.type = 'submit';
    actions.append(submit);
  }
  return actions;
}

function showToast(text) {
  const toast = $('toast');
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 4700);
}

function showDialog(title, content) {
  const dialog = $('dialog');
  $('dialog-title').textContent = title;
  $('dialog-body').replaceChildren(content);
  $('dialog-error').hidden = true;
  if (!dialog.open) {
    initialFocus = document.activeElement;
    dialog.showModal();
  }
  const first = content.querySelector('input:not([disabled]), select:not([disabled]), button:not([disabled])');
  first?.focus();
}

function closeDialog() {
  if (!formBusy && $('dialog').open) $('dialog').close();
}

function showDialogError(error) {
  const area = $('dialog-error');
  area.textContent = error instanceof Error ? error.message : String(error);
  area.hidden = false;
}

async function api(path, method = 'GET', body = undefined, raw = false) {
  const options = { method, cache: 'no-store' };
  if (body !== undefined) {
    options.headers = { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' };
    options.body = raw ? body : JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error('无法连接应用服务，请检查本地后台。');
  }
  if (response.status === 204 && response.ok) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || '请求失败（HTTP ' + response.status + '）。');
  if (data === null) throw new Error('应用服务返回了无法识别的结果。');
  return data;
}

async function reload(force = false) {
  if (activeRefreshes && !force) return;
  activeRefreshes += 1;
  const sequence = ++reloadSequence;
  try {
    const data = await api('/api/dashboard');
    if (sequence !== reloadSequence) return;
    dashboard = data;
    connectionFailure = '';
  } catch (error) {
    if (sequence !== reloadSequence) return;
    connectionFailure = error.message;
  } finally {
    activeRefreshes -= 1;
    if (sequence === reloadSequence) render();
  }
}

function mutate(action, finish = () => {}, toast = '') {
  return async (event) => {
    event.preventDefault();
    if (formBusy) return;
    formBusy = true;
    $('dialog-error').hidden = true;
    const controls = [...$('dialog').querySelectorAll('button, input, select')].filter((control) => !control.disabled);
    for (const control of controls) control.disabled = true;
    try {
      await action(event.currentTarget);
      await reload(true);
      formBusy = false;
      finish();
      if (toast) showToast(toast);
    } catch (error) {
      showDialogError(error);
    } finally {
      for (const control of controls) control.disabled = false;
      formBusy = false;
    }
  };
}

function renderWhenChanged(name, container, values, callback) {
  const signature = JSON.stringify(values);
  if (previousSections.get(name) === signature) return;
  previousSections.set(name, signature);
  container.replaceChildren(...callback(values));
}

const monitorOnly = location.pathname === '/monitor';
let telemetry = { message: '正在读取监控状态…', details: {} };
const fleetStates = {
  running: ['打印中', 'printing'],
  prepare: ['准备中', 'printing'],
  slicing: ['切片中', 'printing'],
  idle: ['空闲', 'idle'],
  finish: ['已完工', 'idle'],
  pause: ['已暂停', 'attention'],
  failed: ['打印失败', 'attention'],
  init: ['连接中', 'offline'],
  offline: ['离线', 'offline'],
  unavailable: ['状态不可用', 'offline'],
  no_local: ['未确认本地连接', 'offline'],
  missing_mode: ['缺少连接模式实体', 'offline'],
  unconfigured: ['未绑定监控', 'offline'],
};
const fleetGroups = [
  ['all', '全部设备'], ['printing', '执行中'], ['idle', '空闲或完工'],
  ['attention', '需关注'], ['offline', '无读数'],
];

async function pollTelemetry() {
  try {
    telemetry = await api('/api/monitor');
  } catch {
    telemetry = { ...telemetry, message: '监控服务不可用', details: {} };
  }
  renderFleet();
  setTimeout(pollTelemetry, 5000);
}

function renderFleet() {
  const devices = (telemetry.printers ?? dashboard.printers).map(printer => {
    const detail = telemetry.details[printer.id] ?? { status: 'unconfigured' };
    const [label, group] = fleetStates[detail.status] ?? fleetStates.unavailable;
    return { ...printer, ...detail, label, group: detail.printError ? 'attention' : group };
  });
  const filter = $('fleet-filter').value;
  const query = $('fleet-search').value.trim().toLowerCase();
  const shown = devices.filter(p => (filter === 'all' || filter === p.group)
    && [p.name, p.model, p.task].some(text => String(text ?? '').toLowerCase().includes(query)));
  $('fleet-note').textContent = telemetry.message || (devices.length ? '' : '请先在工作台登记打印机。');
  $('fleet-note').hidden = !$('fleet-note').textContent;
  $('fleet-empty').hidden = !devices.length || Boolean(shown.length);
  $('fleet-tools').hidden = !devices.length;

  const counts = new Map(fleetGroups.map(([key]) => [key, 0]));
  for (const p of devices) counts.set(p.group, counts.get(p.group) + 1);
  counts.set('all', devices.length);
  renderWhenChanged('fleet-summary', $('fleet-summary'), [...counts.values()], values => fleetGroups.map(([key, label], i) => {
    const item = node('div', 'fleet-stat');
    item.dataset.group = key;
    item.append(node('dt', '', label), node('dd', '', String(values[i])));
    return item;
  }));
  renderWhenChanged('fleet', $('fleet-cards'), shown, cards => cards.map(printerCard));
}

function printerCard(printer) {
  const card = node('article', 'fleet-card');
  card.dataset.group = printer.group;
  const header = node('header', 'fleet-card-head');
  const identity = node('div');
  identity.append(node('h3', '', printer.name));
  if (printer.model) identity.append(node('p', 'fleet-model', printer.model));
  header.append(identity, node('span', 'fleet-badge', printer.printError ? '设备报警' : printer.label));

  const printing = printer.status === 'running';
  const machine = node('span', 'machine' + (printing ? ' moving' : ''));
  machine.setAttribute('aria-hidden', 'true');
  const visual = node('div', 'fleet-machine-view');
  visual.append(machine);
  const data = node('div', 'fleet-data');
  if (printer.task) {
    const task = node('p', 'fleet-task', printer.task);
    task.title = printer.task;
    data.append(task);
  }
  if (printer.progress != null) {
    const line = node('div', 'fleet-progress');
    const bar = node('progress');
    bar.max = 100;
    bar.value = printer.progress;
    bar.setAttribute('aria-label', '打印进度');
    line.append(bar, node('strong', '', printer.progress + '%'));
    data.append(line);
  }
  const metrics = [];
  if (printer.remainingSeconds != null) metrics.push('剩余 ' + (printer.remainingSeconds ? formatEta(printer.remainingSeconds) : '0 分钟'));
  if (printer.currentLayer != null && printer.totalLayers > 0) metrics.push('层 ' + printer.currentLayer + ' / ' + printer.totalLayers);
  if (printer.nozzle) metrics.push('喷嘴 ' + printer.nozzle.value + ' ' + printer.nozzle.unit);
  if (printer.bed) metrics.push('热床 ' + printer.bed.value + ' ' + printer.bed.unit);
  if (printer.chamber) metrics.push('腔温 ' + printer.chamber.value + ' ' + printer.chamber.unit);
  if (printer.errors?.length) metrics.push('异常 ' + printer.errors.map(error => error.code).join('、'));
  const specs = node('ul', 'fleet-metrics');
  specs.append(...metrics.map(metric => node('li', '', metric)));
  if (metrics.length) data.append(specs);
  const body = node('div', 'fleet-card-body');
  if (printer.group !== 'offline') body.append(visual);
  if (data.childElementCount) body.append(data);
  card.append(header);
  if (body.childElementCount) card.append(body);

  const footer = node('footer', 'fleet-card-foot');
  if (printer.trays?.length) {
    const trays = node('ul', 'fleet-trays');
    for (const tray of printer.trays) {
      const description = tray.label + ' · ' + (tray.state === 'loaded' ? tray.material || '材质未知'
        : tray.state === 'empty' ? '空槽' : '读取不可用');
      const slot = node('li', 'fleet-slot', tray.label);
      slot.title = description;
      if (tray.color) slot.style.setProperty('--spool-color', tray.color);
      trays.append(slot);
    }
    footer.append(trays);
  }
  if (printer.hasCamera) {
    const camera = button('摄像头', 'button-small button-outline fleet-camera', () => showCamera(printer));
    camera.setAttribute('aria-label', '打开' + printer.name + '摄像头');
    footer.append(camera);
  }
  if (footer.childNodes.length) card.append(footer);
  return card;
}

function showCamera(printer) {
  const content = node('div', 'camera-panel');
  const image = node('img', 'camera-frame');
  image.alt = printer.name + ' 的摄像头画面';
  image.hidden = true;
  const status = node('p', 'muted', '正在读取摄像头…');
  content.append(status, image);
  showDialog(printer.name + ' · 摄像头', content);
  let currentUrl;
  async function refresh() {
    if (!$('dialog').open || !image.isConnected) {
      if (currentUrl) URL.revokeObjectURL(currentUrl);
      return;
    }
    try {
      const frame = await fetch(getPath('printers', printer.id, 'camera'), { cache: 'no-store' });
      if (!frame.ok) throw new Error();
      const next = URL.createObjectURL(await frame.blob());
      image.src = next;
      if (currentUrl) URL.revokeObjectURL(currentUrl);
      currentUrl = next;
      image.hidden = false;
      const captured = new Date(frame.headers.get('X-CX-Captured-At') ?? '');
      status.textContent = Number.isFinite(captured.getTime())
        ? '最近取帧 ' + captured.toLocaleTimeString() : '画面已更新';
    } catch {
      image.hidden = true;
      status.textContent = '摄像头画面不可用';
    }
    setTimeout(refresh, 1500);
  }
  void refresh();
}

function render() {
  renderFleet();
  const environment = $('environment');
  environment.dataset.mode = dashboard.mode ?? '';
  environment.textContent = dashboard.channel === 'connect'
    ? '送印方式 · Bambu Connect'
    : dashboard.channel === 'ha-bambulab' ? '送印方式 · 局域网 ha-bambulab'
    : dashboard.channel === 'bambuddy'
      ? '送印方式 · 局域网 Bambuddy'
      : dashboard.mode === 'demo'
        ? '演示模式'
        : connectionFailure ? '连接失败' : '连接中';
  const warning = connectionFailure || dashboard.connectionError;
  $('connection').hidden = !warning;
  $('connection-text').textContent = warning || '';
  const printerNote = $('printer-channel-note');
  printerNote.hidden = dashboard.channel !== 'connect';
  printerNote.textContent = dashboard.connect?.message ?? '正在检查 Connect 导入入口。';
  $('library-count').textContent = dashboard.models.length + ' 个模型集合';
  document.querySelector('[data-action="import"]').hidden = dashboard.models.length === 0;
  const activeJobs = dashboard.jobs.filter((job) => !finalStates.has(toKey(job.state))).length;
  $('active-count').textContent = activeJobs ? activeJobs + ' 项进行中' : '';
  renderWhenChanged('models', $('model-grid'), dashboard.models, createModelCards);
  renderWhenChanged('printers', $('printers'), dashboard.printers, createPrinterRows);
  renderWhenChanged('jobs', $('jobs'), dashboard.jobs, createJobRows);
}

function createModelCards(models) {
  if (!models.length) {
    const empty = node('div', 'empty');
    const artwork = node('div', 'empty-art');
    artwork.setAttribute('aria-hidden', 'true');
    artwork.append(node('span', 'orbit orbit-outer'), node('span', 'orbit orbit-inner'), node('span', 'orbit-core'));
    const content = node('div', 'empty-content');
    content.append(node('h2', '', '导入第一个模型'), node('p', '', '同一个模型可以收纳为不同打印机准备的 3MF。'), button('导入 3MF', 'button-primary', () => openImport()));
    empty.append(artwork, content);
    return [empty];
  }
  return models.map((model) => {
    const preview = node('span', 'preview');
    const fallback = node('span', 'preview-fallback');
    const icon = node('span', 'preview-icon');
    icon.setAttribute('aria-hidden', 'true');
    fallback.append(icon, node('span', '', '暂无预览'));
    preview.append(fallback);
    const thumbnail = model.files.find((file) => file.thumbnailUrl)?.thumbnailUrl;
    if (thumbnail) {
      const url = new URL(thumbnail, window.location.href);
      if (url.origin === window.location.origin) {
        const image = node('img');
        image.alt = '';
        image.loading = 'lazy';
        image.addEventListener('load', () => { fallback.hidden = true; }, { once: true });
        image.addEventListener('error', () => { image.remove(); }, { once: true });
        image.src = url.href;
        preview.append(image);
      }
    }
    const info = node('span', 'card-info');
    const deviceText = model.mappings.length ? '已关联 ' + model.mappings.length + ' 台' : '未关联设备';
    info.append(node('span', 'card-name', model.name), node('span', 'card-meta', model.files.length + ' 个适配文件 · ' + deviceText));
    const select = node('button', 'card-select');
    select.type = 'button';
    select.setAttribute('aria-label', '选择打印机：' + model.name);
    select.addEventListener('click', () => openPrint(model.id));
    select.append(preview, info);
    info.append(node('span', 'card-action', model.mappings.length ? '选择打印机 ↗' : '关联打印机 ↗'));

    const manage = button('管理', 'button-small button-quiet card-manage', () => openManage(model.id));
    manage.setAttribute('aria-label', '管理：' + model.name);
    const article = node('article', 'model-card');
    article.append(select, manage);
    return article;
  });
}

function createPrinterRows(printers) {
  if (!printers.length) return [node('p', 'panel-empty', '还没有打印机。')];
  return printers.map((printer) => {
    const row = node('article', 'printer-row');
    const details = node('div', 'printer-main');
    details.append(node('div', 'row-name', printer.name), node('div', 'printer-detail', printer.model || '未填写机型'));
    const state = statusPill(printer.state);
    state.classList.add('printer-state');
    if (dashboard.channel === 'connect') state.textContent = '实体机状态：无法读取';
    details.append(state);
    const edit = button('设置', 'button-small button-quiet', () => openPrinter(printer.id));
    edit.setAttribute('aria-label', '设置打印机：' + printer.name);
    row.append(details, edit);
    return row;
  });
}

function formatEta(seconds) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(minutes / 60);
  return hours ? hours + ' 小时 ' + minutes % 60 + ' 分钟' : minutes + ' 分钟';
}

const prepStages = [
  { state: 'queued', label: '排队，等待后台开始', percent: 8 },
  { state: 'slicing', label: '正在用 Bambu Studio 切片', percent: 40 },
  { state: 'uploading', label: '正在上传到打印机', percent: 70 },
  { state: 'handing_off', label: '正在交接 Bambu Connect', percent: 90 },
];

function elapsedText(since) {
  const start = Date.parse(since);
  if (!Number.isFinite(start)) return '';
  const seconds = Math.max(0, Math.round((Date.now() - start) / 1000));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return minutes ? minutes + ' 分 ' + rest + ' 秒' : rest + ' 秒';
}

// The preparation phases used to show only a line of text, so a slow slice was
// indistinguishable from a stuck task. Always draw a bar plus a ticking clock.
function createPrepProgress(job) {
  const key = toKey(job.state);
  if (finalStates.has(key)) return null;
  const stage = prepStages.find((item) => item.state === key);
  const wrap = node('div', 'prep-progress');
  const head = node('div', 'prep-head');
  head.append(node('span', 'prep-stage', stage ? stage.label : '等待后台回报'));
  head.append(node('span', 'prep-elapsed', '已用时 ' + elapsedText(job.createdAt)));
  wrap.append(head);
  const track = node('div', 'prep-track' + (stage ? '' : ' is-indeterminate'));
  const fill = node('div', 'prep-fill');
  if (stage) fill.style.width = stage.percent + '%';
  track.append(fill);
  wrap.append(track);
  return wrap;
}

function createHandoffHint() {
  const wrap = node('div', 'prep-progress is-waiting');
  const head = node('div', 'prep-head');
  head.append(node('span', 'prep-stage', '已交给 Bambu Connect，等待你确认发送'));
  wrap.append(head);
  const track = node('div', 'prep-track');
  const fill = node('div', 'prep-fill');
  fill.style.width = '100%';
  track.append(fill);
  wrap.append(track);
  return wrap;
}

function createDeviceChoices(job) {
  if (!Array.isArray(job.deviceChoices) || !job.deviceChoices.length) return null;
  const box = node('div', 'device-choices');
  const status = node('span', 'device-choices-status', 'Connect 中的设备：');
  box.append(status);
  for (const name of job.deviceChoices) {
    box.append(button(name, 'button-small button-outline', async () => {
      status.textContent = '正在改用「' + name + '」…';
      try {
        await api(getPath('printers', job.printerId), 'PATCH', { name });
        await reload(true);
      } catch (error) {
        status.textContent = error.message;
      }
    }));
  }
  return box;
}

function createJobRows(jobs) {
  if (!jobs.length) return [node('p', 'panel-empty', '还没有打印任务。')];
  return [...jobs]
    .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
    .map((job) => {
      const row = node('article', 'job-row');
      const heading = node('div', 'job-topline');
      const status = statusPill(job.state);
      if (toKey(job.state) === 'completed') status.textContent = '已完成 · 待取件';
      heading.append(node('h3', 'job-title', job.modelName), status);
      row.append(heading, node('div', 'job-detail', [job.printerName, job.fileName].filter(Boolean).join(' · ')));
      if (job.message) row.append(node('div', 'job-message', job.message));
      const prep = createPrepProgress(job);
      if (prep) row.append(prep);
      if (toKey(job.state) === 'handed_to_connect') row.append(createHandoffHint());
      const choices = createDeviceChoices(job);
      if (choices) row.append(choices);
      if (Number.isFinite(job.progress)) {
        const percent = Math.min(100, Math.max(0, Math.round(job.progress)));
        const line = node('div', 'progress-line');
        const bar = node('progress');
        bar.value = percent;
        bar.max = 100;
        bar.setAttribute('aria-label', '打印进度');
        line.append(bar, node('span', '', percent + '%'));
        row.append(line);
      }
      const meta = node('div', 'job-extra');
      if (job.sliceVerified) {
        const artifact = node('a', '', '下载切片文件');
        artifact.href = getPath('jobs', job.id, 'slice');
        artifact.download = 'sliced.gcode.3mf';
        meta.append(artifact);
      }
      if (dashboard.connectSendTest && job.channel === 'connect' && job.state === 'handed_to_connect' && job.sliceVerified
          && job.handoffName && !job.connectSendResult) {
        meta.append(button('测试代点发送', 'button-small button-outline', () => openConnectSendTest(job)));
      }
      if (job.photoType) {
        const photo = node('a', '', '查看完工照片');
        photo.href = getPath('jobs', job.id, 'photo');
        photo.target = '_blank';
        photo.rel = 'noopener';
        meta.append(photo);
      }
      if (job.photoUnavailable) meta.append(node('span', '', '完工照片不可用'));
      if (Number.isFinite(job.etaSeconds) && job.etaSeconds > 0 && !finalStates.has(toKey(job.state))) {
        meta.append(node('span', '', '预计 ' + formatEta(job.etaSeconds)));
      }
      const date = new Date(job.createdAt);
      if (Number.isFinite(date.getTime())) meta.append(node('time', '', formatDate.format(date)));
      if (meta.children.length) row.append(meta);
      return row;
    });
}

function openConnectSendTest(job) {
  const endpoint = getPath('jobs', job.id, 'connect-send');
  const form = node('form', 'form');
  const status = node('p', 'muted');
  status.setAttribute('role', 'status');
  const confirm = node('input');
  confirm.type = 'checkbox';
  confirm.required = true;
  const label = node('label', 'check-field');
  label.append(confirm, node('span', '', '我已核对 Connect 中的文件、目标机和料槽，确认打印盘为空，并授权脚本发送。'));
  form.append(
    node('p', '', [job.printerName, '盘 ' + job.plate, job.handoffName].join(' · ')),
    node('p', 'muted', '先在 Connect 保留本任务的发送窗口，核对并完成供料映射。'),
    status, button('重新核对 Connect', 'button-outline', check), label, formActions('确认并代点发送'),
  );
  const submit = form.querySelector('[type="submit"]');
  let ready = false;
  const updateButton = () => { submit.disabled = !ready || !confirm.checked; };
  confirm.addEventListener('change', updateButton);
  async function check() {
    ready = false;
    confirm.checked = false;
    updateButton();
    status.textContent = '正在读取 Connect 当前窗口。';
    try {
      const result = await api(endpoint);
      ready = result.status === 'ready';
      status.textContent = result.message;
    } catch (error) {
      status.textContent = error.message;
    }
    updateButton();
  }
  form.addEventListener('submit', mutate(async () => {
    const result = await api(endpoint, 'POST', { confirmed: confirm.checked });
    if (result.status === 'blocked') throw new Error(result.message);
  }, closeDialog));
  showDialog('Connect 代点发送测试', form);
  void check();
}

function openImport(modelId) {
  const modelOptions = dashboard.models.map(({ id, name }) => ({ value: id, label: name }));
  const selection = makeSelect([{ value: '', label: '新建模型集合' }, ...modelOptions], modelId);
  const name = textInput('例如：机械支架', '', { required: true });
  const nameField = field('模型名称', name);
  const fileInput = uploadInput();
  let createdModelId;
  let importedToModelId;
  let importedFileId;
  selection.addEventListener('change', updateTitle);
  fileInput.addEventListener('change', () => {
    if (!name.value && fileInput.files[0]) name.value = fileInput.files[0].name.replace(/\.3mf$/i, '');
  });
  function updateTitle() {
    nameField.hidden = Boolean(selection.value);
    name.required = !selection.value;
  }
  updateTitle();
  const form = node('form', 'form');
  form.append(field('模型集合', selection), nameField, field('3MF 文件', fileInput), formActions('导入'));
  form.addEventListener('submit', mutate(async () => {
    const file = fileInput.files[0];
    if (!file || !/\.3mf$/i.test(file.name)) throw new Error('请选择 3MF 文件。');
    if (!selection.value && !createdModelId && !name.value.trim()) throw new Error('请输入模型名称。');
    if (!selection.value && !createdModelId) {
      const model = await api('/api/models', 'POST', { name: name.value.trim() });
      createdModelId = model.id;
      const option = node('option', '', model.name);
      option.value = model.id;
      selection.append(option);
      selection.value = model.id;
      updateTitle();
    }
    importedToModelId = selection.value || createdModelId;
    const imported = await api(getPath('models', importedToModelId, 'files') + '?name=' + encodeURIComponent(file.name), 'POST', file, true);
    importedFileId = imported.id;
  }, () => openMapping(importedToModelId, importedFileId), '已导入 3MF，请关联打印机'));
  showDialog('导入 3MF', form);
}

function messageAndAction(message, actionText, action) {
  const block = node('div', 'stack');
  block.append(node('p', 'muted', message), button(actionText, 'button-outline', action));
  return block;
}

function stateForm(actionText, saveAction, onSave, cancelAction, cancelText) {
  const form = node('form', 'form');
  form.append(formActions(actionText, cancelAction, cancelText));
  form.addEventListener('submit', mutate(saveAction, onSave));
  return form;
}

function openManage(modelId) {
  const model = modelById(modelId);
  if (!model) return showDialog('模型管理', messageAndAction('该模型集合已不存在。', '关闭', closeDialog));
  const content = node('div', 'stack');
  const rename = textInput('模型名称', model.name, { required: true });
  const renameForm = node('form', 'form');
  renameForm.append(field('模型名称', rename), formActions('保存名称'));
  renameForm.addEventListener('submit', mutate(async () => {
    if (!rename.value.trim()) throw new Error('请输入模型名称。');
    await api(getPath('models', model.id), 'PATCH', { name: rename.value.trim() });
  }, () => openManage(model.id), '已保存名称'));
  content.append(renameForm);

  const files = node('section', 'form-block');
  const filesHeader = node('div', 'model-file-row');
  filesHeader.append(node('h3', '', '3MF 文件'), button('添加文件', 'button-small button-outline', () => openImport(model.id)));
  files.append(filesHeader);
  if (!model.files.length) files.append(node('p', 'muted', '导入 3MF 后可建立设备关联。'));
  for (const file of model.files) {
    const row = node('div', 'model-file-row');
    const actions = node('span', 'file-actions');
    if (dashboard.models.some(({ id }) => !sameId(id, model.id))) {
      const move = button('移到', 'button-small button-quiet', () => openMoveFile(model, file));
      move.setAttribute('aria-label', '移动文件：' + file.name);
      actions.append(move);
    }
    const remove = button('移除', 'button-small button-quiet', () => confirmRemoveFile(model, file));
    remove.setAttribute('aria-label', '移除文件：' + file.name);
    actions.append(remove);
    row.append(node('span', 'muted', file.name), actions);
    files.append(row);
  }
  content.append(files);

  const mappingHeader = node('div', 'model-file-row');
  mappingHeader.append(node('h3', '', '关联打印机'), button('配置关联', 'button-small button-outline', () => openMapping(model.id)));
  const mappings = node('section', 'form-block');
  mappings.append(mappingHeader);
  if (!model.mappings.length) mappings.append(node('p', 'muted', '当前无关联。'));
  for (const mapping of model.mappings) {
    const printer = dashboard.printers.find(({ id }) => sameId(id, mapping.printerId));
    const file = model.files.find(({ id }) => sameId(id, mapping.fileId));
    const row = node('div', 'model-file-row');
    const detail = node('span', 'muted', (printer?.name || '不可见设备（' + mapping.printerId + '）') + ' · ' + (file?.name ?? '缺少文件') + ' · 盘 ' + mapping.plate);
    const unbind = button('解除', 'button-small button-quiet', () => confirmUnbind(model, mapping, printer?.name));
    unbind.setAttribute('aria-label', '解除设备关联：' + (printer?.name ?? mapping.printerId));
    row.append(detail, unbind);
    mappings.append(row);
  }
  content.append(mappings);
  const footer = node('div', 'form-actions');
  footer.append(button('删除模型集合', 'button-danger push-start', () => confirmDeleteModel(model)), button('完成', 'button-outline', closeDialog));
  content.append(footer);
  showDialog('管理模型集合', content);
}

function openMapping(modelId, preferredFileId) {
  const model = modelById(modelId);
  if (!model?.files.length) {
    return showDialog('配置关联', messageAndAction('请先为这个集合导入 3MF。', '导入文件', () => openImport(modelId)));
  }
  if (!dashboard.printers.length) {
    return showDialog('配置关联', messageAndAction('请先添加打印机，保存后将返回文件关联。', '添加打印机', () => openPrinter(undefined, () => openMapping(modelId, preferredFileId))));
  }
  const printers = dashboard.printers.map((item) => ({ value: item.id, label: [item.name, item.model].filter(Boolean).join(' · ') }));
  const printer = makeSelect(printers.length > 1 ? [{ value: '', label: '请选择打印机' }, ...printers] : printers);
  printer.required = true;
  const fileOptions = model.files.map((item) => ({ value: item.id, label: [item.name, item.embeddedModel].filter(Boolean).join(' · ') }));
  const files = makeSelect([{ value: '', label: '请选择源文件' }, ...fileOptions]);
  files.required = true;
  const plateField = node('label', 'field');
  const info = node('p', 'muted');
  let plates;

  function chooseFile() {
    const file = model.files.find(({ id }) => sameId(id, files.value));
    const mapping = model.mappings.find(({ printerId }) => sameId(printerId, printer.value));
    const options = (file?.plates ?? []).map((number) => ({ value: number, label: '盘 ' + number }));
    plates = makeSelect(options, sameId(mapping?.fileId, files.value) ? mapping?.plate : '');
    plates.required = true;
    plateField.replaceChildren(node('span', '', '打印盘'), plates);
    info.textContent = mapping ? '保存会覆盖该打印机现有的文件与打印盘关联。' : '每台打印机可为此模型关联一份 3MF 和一个打印盘。';
  }
  function choosePrinter() {
    const mapping = model.mappings.find(({ printerId }) => sameId(printerId, printer.value));
    const file = model.files.find(({ id }) => sameId(id, preferredFileId ?? mapping?.fileId));
    files.value = file?.id ?? (model.files.length === 1 ? model.files[0].id : '');
    chooseFile();
  }
  printer.addEventListener('change', choosePrinter);
  files.addEventListener('change', chooseFile);
  choosePrinter();
  const form = node('form', 'form');
  const fileAndPlate = node('div', 'form-pair');
  fileAndPlate.append(field('源文件', files), plateField);
  form.append(field('打印机', printer), fileAndPlate, info, formActions('保存关联', () => openManage(model.id), '返回'));
  form.addEventListener('submit', mutate(async () => {
    if (!plates.value) throw new Error('该文件未识别出可用打印盘。');
    await api(getPath('models', model.id, 'mappings', printer.value), 'PUT', { fileId: files.value, plate: Number(plates.value) });
  }, () => openManage(model.id), '已保存设备关联'));
  showDialog('关联打印机 · ' + model.name, form);
}

function openMoveFile(model, file) {
  const choices = dashboard.models.filter(({ id }) => !sameId(id, model.id));
  if (!choices.length) return openManage(model.id);
  const target = makeSelect(choices.map(({ id, name }) => ({ value: id, label: name })));
  let targetModelId;
  const form = stateForm('移动文件', async () => {
    targetModelId = target.value;
    await api(getPath('models', model.id, 'files', file.id), 'PATCH', { targetModelId });
  }, () => {
    openManage(targetModelId);
    showToast('文件已移动，请在目标集合重新配置设备关联。');
  }, () => openManage(model.id), '返回');
  form.prepend(node('p', 'muted', '移动「' + file.name + '」会解除它原有的打印机关联，原始 3MF 保留。'), field('目标模型集合', target));
  showDialog('移动文件', form);
}

function showConfirmation(title, description, confirmText, perform, onSuccess, onBack) {
  const form = stateForm(confirmText, perform, onSuccess, onBack, '返回');
  form.prepend(node('p', 'muted', description));
  form.querySelector('[type="submit"]').className = 'button button-danger';
  showDialog(title, form);
}

function confirmRemoveFile(model, file) {
  showConfirmation('移除文件关联', '从「' + model.name + '」移除「' + file.name + '」及其设备关联。原始 3MF 保留。', '移除文件',
    () => api(getPath('models', model.id, 'files', file.id), 'DELETE'), () => openManage(model.id), () => openManage(model.id));
}

function confirmUnbind(model, mapping, printerName) {
  showConfirmation('解除设备关联', '解除模型与「' + (printerName || mapping.printerId) + '」的关联。', '解除关联',
    () => api(getPath('models', model.id, 'mappings', mapping.printerId), 'DELETE'), () => openManage(model.id), () => openManage(model.id));
}

function confirmDeleteModel(model) {
  showConfirmation('删除模型集合', '删除「' + model.name + '」的集合记录与设备关联。原始 3MF 保留。', '删除集合',
    () => api(getPath('models', model.id), 'DELETE'), closeDialog, () => openManage(model.id));
}

function accountDevicePicker({ name, model }) {
  const box = node('div', 'account-picker');
  const status = node('p', 'muted', '直接用 Bambu Connect 里已登录的账号读取，不需要再输密码。');
  const list = node('div', 'cloud-devices');
  const readButton = button('从 Bambu Connect 读取设备', 'button-outline', async () => {
    list.replaceChildren();
    readButton.disabled = true;
    status.textContent = '正在读取 Bambu Connect 的登录账号…';
    try {
      const data = await api('/api/bambu/devices', 'POST', {});
      status.textContent = '读取到 ' + data.devices.length + ' 台设备，点一台填进上面的名称和机型。';
      for (const device of data.devices) {
        const online = device.online === true ? '在线' : device.online === false ? '离线' : '状态未知';
        const item = button(
          device.name + ' · ' + (device.model || '机型未知') + ' · ' + online,
          'button-small button-outline',
          () => {
            name.value = device.name;
            if (device.model) model.value = device.model;
            status.textContent = '已填入「' + device.name + '」，确认后点保存。';
          },
        );
        list.append(item);
      }
    } catch (error) {
      status.textContent = error.message;
    } finally {
      readButton.disabled = false;
    }
  });
  box.append(
    node('p', 'muted', '从 Connect 已登录账号读取（可选）：列出账号下的设备，点选即可'),
    readButton,
    status,
    list,
  );
  return box;
}

function openPrinter(printerId, afterSave = closeDialog) {
  const printer = dashboard.printers.find(({ id }) => sameId(id, printerId));
  const live = dashboard.channel === 'bambuddy';
  const name = textInput('与 Connect 设备列表里的名称一致', printer?.name ?? '', { required: true });
  const nameOptions = [...new Set([
    ...(dashboard.printers ?? []).map((item) => item.name).filter(Boolean),
    ...(dashboard.jobs ?? []).flatMap((job) => job.deviceChoices ?? []),
  ])];
  let nameList = null;
  if (nameOptions.length) {
    const listId = 'printer-name-options';
    name.setAttribute('list', listId);
    nameList = node('datalist');
    nameList.id = listId;
    for (const option of nameOptions) {
      const item = node('option');
      item.value = option;
      nameList.append(item);
    }
  }
  const model = textInput('例如：P1S', printer?.model ?? '', { required: true });
  const ipAddress = textInput(printer ? '留空保留现有地址' : '打印机局域网地址', printer?.ipAddress ?? '', { required: live && !printer });
  const serialNumber = textInput(printer ? '留空保留现有序列号' : '打印机序列号', printer?.serialNumber ?? '', { required: live && !printer });
  const accessCode = textInput(printer ? '留空保留现有访问码' : '设备 LAN 访问码', '', { type: 'password', required: live && !printer });
  const form = node('form', 'form');
  form.append(field('打印机名称', name), field('机型', model));
  if (nameList) form.append(nameList);
  if (!live) form.append(accountDevicePicker({ name, model }));
  form.append(node('p', 'muted', '名称要和 Bambu Connect 里显示的一致；大小写和多余空格会自动忽略。提交后如果没匹配到，任务栏会列出 Connect 里的可选设备，点一下即可改用。'));
  if (live) form.append(field('局域网地址', ipAddress), field('设备序列号', serialNumber), field('LAN 访问码', accessCode));
  form.append(formActions('保存'));
  form.addEventListener('submit', mutate(async () => {
    if (!name.value.trim() || !model.value.trim()) throw new Error('请输入打印机名称和机型。');
    const details = { name: name.value.trim(), model: model.value.trim() };
    if (!printer || ipAddress.value.trim()) details.ipAddress = ipAddress.value.trim();
    if (!printer || serialNumber.value.trim()) details.serialNumber = serialNumber.value.trim();
    if (!printer || accessCode.value.trim()) details.accessCode = accessCode.value.trim();
    await api(printer ? getPath('printers', printer.id) : '/api/printers', printer ? 'PATCH' : 'POST', details);
  }, afterSave, '已保存打印机'));
  showDialog(printer ? '打印机设置' : '添加打印机', form);
}

function openPrint(modelId) {
  const model = modelById(modelId);
  if (!model) return showDialog('选择打印机', messageAndAction('该模型集合已不存在。', '关闭', closeDialog));
  if (!model.mappings.length) {
    return showDialog('选择打印机', messageAndAction('该模型还没有关联打印机。', '配置关联', () => openMapping(model.id)));
  }
  const viaConnect = dashboard.channel === 'connect';
  if (viaConnect && dashboard.connect?.ready !== true) {
    return showDialog('无法提交', messageAndAction(
      dashboard.connect?.message ?? '尚未确认 Connect 导入入口，请刷新页面后重试。',
      '关闭',
      closeDialog,
    ));
  }

  const choices = node('div', 'choice-list');
  let hasAvailablePrinter = false;
  for (const mapping of model.mappings) {
    const printer = dashboard.printers.find(({ id }) => sameId(id, mapping.printerId));
    const file = model.files.find(({ id }) => sameId(id, mapping.fileId));
    const selection = node('input');
    selection.type = 'radio';
    selection.name = 'printer';
    selection.value = mapping.printerId;
    selection.required = true;
    selection.disabled = Boolean(!file || dashboard.connectionError || connectionFailure || !canSelectPrinter(printer));
    if (!selection.disabled) hasAvailablePrinter = true;
    const line = node('label', 'choice-row');
    const text = node('span');
    text.append(node('strong', '', printer?.name ?? '不可见设备（' + mapping.printerId + '）'));
    text.append(node('span', 'printer-detail', (file?.name ?? '缺少文件') + ' · 盘 ' + mapping.plate));
    line.append(selection, text);
    if (printer?.reason) text.append(node('span', 'printer-detail', printer.reason));
    if (dashboard.channel !== 'connect') line.append(statusPill(printer?.state ?? 'offline'));
    choices.append(line);
  }

  const confirm = node('input');
  confirm.type = 'checkbox';
  confirm.required = true;
  const confirmField = node('label', 'check-field');
  confirmField.append(confirm, node('span', '', '我已确认打印盘已清空。'));
  let requestId = '';
  let requestPrinterId = '';
  const form = node('form', 'form');
  const submitHint = viaConnect
    ? '工作台会切片并在 Connect 中选择同名设备。请在 Connect 核对设备和耗材后确认发送。'
    : '仅空闲设备可提交新任务。';
  form.append(node('p', 'muted', submitHint), choices, confirmField, formActions(viaConnect ? '切片并打开 Connect' : '确认并提交'));
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  choices.addEventListener('change', () => {
    confirm.checked = false;
  });
  form.addEventListener('change', () => {
    submit.disabled = !choices.querySelector('input:checked') || !confirm.checked;
  });
  if (!hasAvailablePrinter) {
    confirm.disabled = true;
    form.prepend(node('p', 'muted', '当前没有可提交的关联设备。请检查设备状态或文件关联。'));
  }

  form.addEventListener('submit', mutate(async () => {
    const printerId = choices.querySelector('input:checked')?.value;
    if (!printerId || !confirm.checked) throw new Error('请选择打印机，并确认空盘及设备状态。');
    const printer = dashboard.printers.find(({ id }) => sameId(id, printerId));
    const retry = requestId && requestPrinterId === printerId;
    if (!retry && (dashboard.connectionError || connectionFailure || !canSelectPrinter(printer))) {
      throw new Error('设备状态已变化，请关闭窗口后重新选择。');
    }
    if (!retry) {
      requestId = globalThis.crypto?.randomUUID?.() ?? String(Date.now()) + '-' + Math.random().toString(36).slice(2);
      requestPrinterId = printerId;
    }
    await api('/api/jobs', 'POST', {
      modelId: model.id, printerId, confirmed: true, requestId,
    });
  }, closeDialog, '已提交打印任务'));
  showDialog('选择打印机 · ' + model.name, form);
}

document.querySelector('[data-action="import"]').addEventListener('click', () => openImport());
document.querySelector('[data-action="add-printer"]').addEventListener('click', () => openPrinter());
document.querySelector('[data-action="close"]').addEventListener('click', closeDialog);
$('retry').addEventListener('click', () => { void reload(true); });
$('dialog').addEventListener('cancel', (event) => {
  if (formBusy) event.preventDefault();
});
$('dialog').addEventListener('close', () => {
  if (initialFocus?.isConnected) initialFocus.focus();
});
$('fleet-search').addEventListener('input', renderFleet);
$('fleet-filter').addEventListener('change', renderFleet);
if (monitorOnly) {
  document.body.classList.add('monitor-page');
  document.title = 'CX Print · 打印机监控';
  document.querySelector('.stage').hidden = true;
  $('environment').textContent = '只读监控';
  $('monitor-link').hidden = true;
} else {
  void reload();
  setInterval(() => {
    if (!document.hidden && !formBusy) void reload();
  }, 1000);
}
void pollTelemetry();


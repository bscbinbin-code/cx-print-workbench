import { createLanMonitor } from './lan-monitor.mjs';
import { discoverLanPrinters } from './lan-discovery.mjs';
import { createNotificationQueue } from './notifications.mjs';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { isIP } from 'node:net';
import { readFileSync, writeFileSync, existsSync, renameSync, rmSync, writeSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createStore } from './store.mjs';
import { inspectThreeMf } from './three-mf.mjs';
import { demoDisabledMessage } from './demo.mjs';
import { knownModel } from './models.mjs';
import { checkConnectReadiness, inspectOrSendPreparedConnect, selectedChannel, sendSlicedFile } from './send-channel.mjs';
import { connectTrackingFilename, createJobRunner, isActiveJob, problem } from './jobs.mjs';
import { createStudioSlice } from './studio-slicer.mjs';

const demoDisabled = process.argv.includes('--demo')
  || (process.env.DDY_MODE === 'demo' && !process.argv.includes('--live'));
if (demoDisabled) {
  writeSync(2, demoDisabledMessage + '\n');
  process.exit(1);
}

const mode = process.argv.includes('--live') || !process.env.DDY_MODE || process.env.DDY_MODE === 'live'
  ? 'live'
  : process.env.DDY_MODE;
if (mode !== 'live') throw new Error('DDY_MODE 需为 live。演示模式已停用。验证模式请运行 npm run start:live。');

const port = Number(process.env.DDY_PORT || process.env.PORT || 4173);
const pollMs = Number(process.env.DDY_POLL_MS || 3000);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('DDY_PORT 无效。');
if (!Number.isInteger(pollMs) || pollMs < 100) throw new Error('DDY_POLL_MS 需至少为 100。');

const directory = process.env.DDY_DATA_DIR
  ? resolve(process.env.DDY_DATA_DIR)
  : fileURLToPath(new URL('../data/' + mode + '/', import.meta.url));
const store = createStore(directory);
if (store.get().mode && store.get().mode !== mode) {
  throw new Error('数据目录属于另一运行模式。请为 demo 和 live 使用不同目录。');
}
if (!store.get().mode) {
  store.update((current) => {
    current.mode = mode;
    current.initialized = true;
  });
}

const channel = selectedChannel(process.env);
const connectSendTest = channel === 'connect' && process.env.CXPRINT_CONNECT_SEND_TEST === '1';
if (channel !== 'connect' && !(globalThis.CxBambuddyFixture === true && channel === 'bambuddy')) {
  writeSync(2, '当前部署使用官方 Bambu Connect 发单。请设置 CXPRINT_CHANNEL=connect。\n');
  process.exit(1);
}
let connectReadiness;
let connectCheckedAt = 0;

function getConnectReadiness(refresh = false) {
  if (refresh || !connectReadiness || Date.now() - connectCheckedAt > 5000) {
    connectCheckedAt = Date.now();
    connectReadiness = checkConnectReadiness();
  }
  return connectReadiness;
}

let device;
let dispatch;
if (channel === 'connect') {
  device = createConnectPrinters(store);
  let handoff = Promise.resolve();
  function enqueueConnect(operation) {
    const next = handoff.then(operation);
    handoff = next.catch(() => {});
    return next;
  }
  dispatch = {
    send(input) {
      const monitored = monitor?.dashboard(store.get().connectPrinters ?? []);
      const rawTrays = monitored?.details?.[input.printerId]?.trays ?? [];
      const pickedSlots = new Set((input.selectedMaterials ?? []).map((item) => String(item?.slotCode ?? '').trim()).filter(Boolean));
      const printerTrays = pickedSlots.size
        ? [...rawTrays.filter((t) => pickedSlots.has(String(t?.label ?? t?.slotCode ?? '').trim())), ...rawTrays.filter((t) => !pickedSlots.has(String(t?.label ?? t?.slotCode ?? '').trim()))]
        : rawTrays;
      return enqueueConnect(() => sendSlicedFile({
        channel: 'connect',
        filePath: input.path,
        name: input.name,
        jobId: input.jobId,
        printerName: input.printerName,
        materials: input.materials,
        printerTrays,
      }));
    },
    inspectOrSend(input) { return enqueueConnect(() => inspectOrSendPreparedConnect(input)); },
  };
} else if (channel === 'bambuddy') {
  const { createBambuddy } = await import('./bambuddy.mjs');
  device = createBambuddy({
    baseUrl: process.env.BAMBUDDY_URL || 'http://127.0.0.1:8000',
    apiKey: process.env.BAMBUDDY_API_KEY,
    slicePresets: process.env.DDY_SLICE_PRESETS_JSON ? JSON.parse(process.env.DDY_SLICE_PRESETS_JSON) : undefined,
  });
  dispatch = {
    async send(input) {
      return sendSlicedFile({
        channel: 'bambuddy',
        filePath: input.path,
        name: input.name,
        printerId: input.printerId,
        plate: input.plate,
        bambuddy: device,
        env: process.env,
      });
    },
  };
} else {
  writeSync(2, '发单通道未配置，不能改用演示计时。\n');
  process.exit(1);
}
const notifications = createNotificationQueue();
const testingLan = new Map();
const monitor = createLanMonitor({
  storedTargets: store.readLanTargets(),
  onObservation: (id, detail) => runner.observe(id, detail),
  onEvent: (event) => {
    if (['filament_alert', 'printer_error', 'device_offline'].includes(event.type)) {
      const printer = (store.get().connectPrinters ?? []).find(item => item.id === event.printerId);
      notifications.push(event.type, {
        printerId: event.printerId,
        printerName: printer?.name ?? null,
        observedAt: event.observedAt,
        taskId: event.taskId,
        taskName: event.taskName,
        errors: event.errors,
      });
    }
  },
});
const runner = createJobRunner({
  store, device, dispatch, pollMs, mode, channel, capture: id => monitor.capture(id),
  sliceFile: createStudioSlice(process.env.CXPRINT_SLICER),
  onEvent: (type, payload) => notifications.push(type, payload),
});
const MAX_FILE_BYTES = 512 * 1024 * 1024;
const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/monitor': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/ui-kit.js': ['ui-kit.js', 'text/javascript; charset=utf-8'],
  '/fleet.js': ['fleet.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/brand-logo.png': ['brand-logo.png', 'image/png'],
};

const server = http.createServer(async (request, response) => {
  try {
    const site = new URL('http://' + request.headers.host);
    if (!['127.0.0.1', 'localhost'].includes(site.hostname)) throw problem(403, '此应用只接受本机访问。');
    const url = new URL(request.url, site);
    const method = request.method;
    const origin = request.headers.origin;
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(method) && origin && origin !== site.origin) {
      throw problem(403, '请从本机应用页面执行此操作。');
    }
    const path = url.pathname;
    const imageRoute = /^\/api\/printer-images\/([^/]+)$/.exec(path);
    if (method === 'GET' && imageRoute) {
      let imageModel;
      try { imageModel = decodeURIComponent(imageRoute[1]); } catch { throw problem(400, '机型名称无效。'); }
      const model = knownModel(imageModel);
      const filenames = {
        X1: 'X1', X1C: 'X1 Carbon', X1E: 'X1E', X2D: 'X2D', P1P: 'P1P', P1S: 'P1S',
        P2S: 'P2S', A1: 'A1', A1MINI: 'A1 mini', A2L: 'A2L',
        H2D: 'H2D', H2DPRO: 'H2D Pro', H2S: 'H2S', H2C: 'H2C', H3C: 'H3C',
      };
      const slicer = process.env.CXPRINT_SLICER;
      if (!model || !filenames[model] || !slicer) throw problem(404, '未找到该机型图片。');
      const imagePath = join(dirname(slicer), 'resources', 'profiles', 'BBL', 'Bambu Lab ' + filenames[model] + '_cover.png');
      if (!existsSync(imagePath)) throw problem(404, '本机 Bambu Studio 没有该机型图片。');
      return reply(response, 200, readFileSync(imagePath), 'image/png');
    }
    const staticFile = Object.hasOwn(STATIC_FILES, path) ? STATIC_FILES[path] : null;
    if (method === 'GET' && staticFile) {
      const [file, type] = staticFile;
      return reply(response, 200, readFileSync(new URL('../public/' + file, import.meta.url)), type);
    }

    if (method === 'GET' && path === '/api/health') return json(response, 200, { mode, channel });
    if (method === 'GET' && path === '/api/monitor') {
      return json(response, 200, monitor.dashboard(store.get().connectPrinters ?? []));
    }
    if (method === 'GET' && path === '/api/monitor/discover') {
      const devices = await discoverLanPrinters();
      return json(response, 200, { devices });
    }
    if (method === 'GET' && path === '/api/monitor/events') {
      const after = Number(url.searchParams.get('after') ?? 0);
      if (!Number.isSafeInteger(after) || after < 0) throw problem(400, '事件游标无效。');
      return json(response, 200, { events: monitor.events(after) });
    }
    if (method === 'GET' && path === '/api/notifications') {
      const after = Number(url.searchParams.get('after') ?? 0);
      if (!Number.isSafeInteger(after) || after < 0) throw problem(400, '通知游标无效。');
      return json(response, 200, { events: notifications.list(after) });
    }
    const testLanRoute = /^\/api\/printers\/([\w-]+)\/test-lan$/.exec(path);
    if (method === 'POST' && testLanRoute) {
      const printers = await upstream(() => device.listPrinters());
      const printer = printers.find(item => item.id === testLanRoute[1]);
      if (!printer) throw problem(404, '找不到该打印机。');
      let pending = testingLan.get(printer.id);
      if (!pending) {
        pending = monitor.testPrinter(printer).finally(() => testingLan.delete(printer.id));
        testingLan.set(printer.id, pending);
      }
      return json(response, 200, await pending);
    }
    const statusRoute = /^\/api\/printers\/([\w-]+)\/status$/.exec(path);
    if (method === 'GET' && statusRoute) {
      const view = monitor.dashboard(store.get().connectPrinters ?? []);
      const printer = view.printers.find(item => item.id === statusRoute[1]);
      if (!printer) throw problem(404, '找不到该打印机。');
      return json(response, 200, { ...printer, ...view.details[printer.id] });
    }
    const cameraRoute = /^\/api\/printers\/([\w-]+)\/camera$/.exec(path);
    if (method === 'GET' && cameraRoute) {
      const registered = store.get().connectPrinters ?? [];
      if (!registered.some(printer => printer.id === cameraRoute[1])) throw problem(404, '找不到该打印机。');
      const frame = await monitor.capture(cameraRoute[1]).catch((error) => {
        if (typeof error?.code === 'string' && error.code.startsWith('CAMERA_')) {
          throw problem(503, error.message);
        }
        return null;
      });
      if (!frame) throw problem(503, '未取得新鲜摄像头画面，请检查相机配置和本地连接。');
      response.setHeader('X-CX-Captured-At', frame.capturedAt);
      return reply(response, 200, frame.bytes, frame.type);
    }
    const photoRoute = /^\/api\/jobs\/([\w-]+)\/photo$/.exec(path);
    if (method === 'GET' && photoRoute) {
      const job = store.get().jobs.find(item => item.id === photoRoute[1] && item.photoType);
      if (!job) throw problem(404, '没有完工照片。');
      return reply(response, 200, readFileSync(store.photoPath(job.id)), job.photoType);
    }
    if (method === 'GET' && path === '/api/dashboard') return json(response, 200, await getDashboard());
    if (method === 'POST' && path === '/api/jobs') return submitJob(request, response).catch((error) => sendError(response, error));
    if (method === 'POST' && path === '/api/jobs/clear-history') {
      const payload = request.headers['content-type'] ? await readJson(request).catch(() => ({})) : {};
      const includeStaleHandoffs = Boolean(payload?.includeStaleHandoffs);
      const staleCutoff = Date.now() - 30 * 60 * 1000;
      const removable = new Set(['completed', 'failed', 'cancelled']);
      const removed = store.update((state) => {
        const latestPerPrinter = new Map();
        for (const item of state.jobs) {
          latestPerPrinter.set(item.printerId, item.id);
        }
        const before = state.jobs.length;
        state.jobs = state.jobs.filter((job) => {
          if (removable.has(job.state)) return false;
          if (includeStaleHandoffs && ['handed_to_connect', 'awaiting_connect'].includes(job.state)) {
            const ts = Date.parse(job.handedOffAt || job.createdAt || '');
            const superseded = latestPerPrinter.get(job.printerId) !== job.id;
            if (superseded || !Number.isFinite(ts) || ts < staleCutoff) return false;
          }
          return true;
        });
        return before - state.jobs.length;
      });
      return json(response, 200, { ok: true, removed });
    }
    const resolveJobRoute = /^\/api\/jobs\/([\w-]+)\/resolve$/.exec(path);
    if (method === 'POST' && resolveJobRoute) {
      const { outcome } = await readJson(request);
      if (outcome !== 'completed' && outcome !== 'cancelled') {
        throw problem(400, '处理结果只能为 completed 或 cancelled。');
      }
      const updated = store.update((state) => {
        const job = state.jobs.find((item) => item.id === resolveJobRoute[1]);
        if (!job) throw problem(404, '找不到该打印任务。');
        if (['queued', 'slicing', 'handing_off', 'uploading'].includes(job.state)) {
          throw problem(409, '任务正在后台处理中，请稍候再操作。');
        }
        job.state = outcome;
        job.resolvedManually = true;
        job.updatedAt = new Date().toISOString();
        job.message = outcome === 'completed' ? '已由用户手动确认完成。' : '已由用户取消或归档该记录。';
        return job;
      });
      return json(response, 200, updated);
    }
    const singleJobRoute = /^\/api\/jobs\/([\w-]+)$/.exec(path);
    if (method === 'DELETE' && singleJobRoute) {
      store.update((state) => {
        const job = state.jobs.find((item) => item.id === singleJobRoute[1]);
        if (!job) throw problem(404, '找不到该打印任务。');
        if (['queued', 'slicing', 'handing_off', 'uploading'].includes(job.state)) {
          throw problem(409, '任务正在后台执行中，不能直接删除记录。');
        }
        state.jobs = state.jobs.filter((item) => item.id !== singleJobRoute[1]);
      });
      return json(response, 200, { ok: true });
    }
    const connectSendRoute = /^\/api\/jobs\/([\w-]+)\/connect-send$/.exec(path);
    if (connectSendRoute && (method === 'GET' || method === 'POST')) {
      return await preparedConnectSend(request, response, connectSendRoute[1]);
    }
    const sliceRoute = /^\/api\/jobs\/([\w-]+)\/slice$/.exec(path);
    if (method === 'GET' && sliceRoute) {
      const job = store.get().jobs.find((item) => item.id === sliceRoute[1] && item.sliceVerified);
      if (!job) throw problem(404, '没有可下载的已核对切片文件。');
      const artifact = join(store.sliceDir(job.id), job.sliceFilename === connectTrackingFilename(job.id) ? job.sliceFilename : 'sliced.gcode.3mf');
      const file = await open(artifact).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        throw problem(404, '切片文件已不存在。');
      });
      response.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="sliced.gcode.3mf"',
        'Cache-Control': 'no-store',
      });
      await pipeline(file.createReadStream(), response).catch(() => response.destroy());
      return;
    }

    if (method === 'POST' && path === '/api/models') {
      const input = await readJson(request);
      const model = { id: randomUUID(), name: required(input.name, '模型名称', 80), files: [], mappings: [] };
      store.update((state) => state.models.push(model));
      return json(response, 201, model);
    }

    const modelRoute = /^\/api\/models\/([\w-]+)(?:\/(files|mappings)(?:\/([\w-]+))?)?$/.exec(path);
    if (modelRoute) {
      const [, id, section, subId] = modelRoute;
      return await handleModel(request, response, url, { id, section, subId });
    }

    const printerRoute = /^\/api\/printers(?:\/([\w-]+))?$/.exec(path);
    if (printerRoute && (method === 'POST' && !printerRoute[1] || method === 'PATCH' && printerRoute[1])) {
      const input = await readJson(request);
      const id = printerRoute[1];
      const printer = await upstream(() => device.savePrinter(printerInput(input, !!id), id));
      if (channel === 'connect') {
        monitor.reloadTargets(store.readLanTargets(), store.get().connectPrinters ?? []);
      } else {
        monitor.register(store.get().connectPrinters ?? []);
      }
      return json(response, id ? 200 : 201, printer);
    }
    if (printerRoute && method === 'DELETE' && printerRoute[1]) {
      const id = printerRoute[1];
      if (typeof device.deletePrinter !== 'function') {
        throw problem(400, '当前发单通道不支持从工作台删除打印机。');
      }
      await upstream(() => device.deletePrinter(id));
      monitor.reloadTargets(store.readLanTargets(), store.get().connectPrinters ?? []);
      return json(response, 200, { ok: true });
    }

    const previewRoute = /^\/api\/previews\/([\w-]+)$/.exec(path);
    if (method === 'GET' && previewRoute) {
      const image = store.previewPath(previewRoute[1]);
      if (!existsSync(image)) throw problem(404, '没有可用的预览图。');
      return reply(response, 200, readFileSync(image), 'image/png');
    }

    throw problem(404, '找不到该页面或接口。');
  } catch (error) {
    sendError(response, error);
  }
});

backfillFileMaterials(store);
runner.start();
monitor.register(store.get().connectPrinters ?? []);
server.on('close', () => monitor.close());
server.listen(port, '127.0.0.1', () => {
  const address = 'http://127.0.0.1:' + server.address().port;
  console.log('DDY ' + mode + ' · ' + channel + ' · ' + address);
  if (process.platform === 'win32' && process.argv.includes('--open')) {
    const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', address], {
      detached: true, stdio: 'ignore', windowsHide: true,
    });
    browser.on('error', () => console.log('请在浏览器打开 ' + address));
    browser.unref();
  }
});

async function getDashboard() {
  const connect = channel === 'connect' ? await getConnectReadiness() : null;
  let printers = [];
  let connectionError = null;
  try {
    printers = await device.listPrinters();
  } catch (error) {
    connectionError = error.message || '暂时无法连接 Bambuddy。';
  }
  const state = store.get();
  const jobs = state.jobs.map(({ requestId, upstreamId, ...job }) => job).reverse();
  return { mode, channel, connect, connectSendTest, connectionError, printers, models: state.models, jobs };
}

async function handleModel(request, response, url, { id, section, subId }) {
  const method = request.method;
  if (!section && method === 'PATCH') {
    const input = await readJson(request);
    const name = required(input.name, '模型名称', 80);
    const model = store.update((state) => {
      const current = getModel(state, id);
      current.name = name;
      return current;
    });
    return json(response, 200, model);
  }

  if (!section && method === 'DELETE') {
    store.update((state) => {
      getModel(state, id);
      state.models = state.models.filter((model) => model.id !== id);
    });
    return json(response, 200, { ok: true });
  }

  if (section === 'files' && !subId && method === 'POST') {
    const name = safeFileName(url.searchParams.get('name'));
    getModel(store.get(), id);
    const declared = Number(request.headers['content-length']);
    if (declared > MAX_FILE_BYTES) throw uploadTooLarge(declared);
    const fileId = randomUUID();
    const original = store.originalPath(fileId);
    const incoming = original + '.upload';
    const upload = await open(incoming, 'wx');
    let savedOriginal = false;
    let savedPreview = false;
    let file;
    try {
      try {
        let received = 0;
        for await (const chunk of request.iterator({ destroyOnReturn: false })) {
          received += chunk.length;
          if (received > MAX_FILE_BYTES) throw uploadTooLarge(received);
          await upload.writeFile(chunk);
        }
      } finally {
        await upload.close();
      }
      let metadata;
      try {
        metadata = inspectThreeMf(incoming);
      } catch (error) {
        throw problem(400, error.message);
      }
      getModel(store.get(), id);
      const { thumbnail, ...details } = metadata;
      file = { id: fileId, name, ...details, materialsChecked: true, thumbnailUrl: thumbnail ? '/api/previews/' + fileId : null };
      renameSync(incoming, original);
      savedOriginal = true;
      if (thumbnail) {
        writeFileSync(store.previewPath(fileId), thumbnail, { flag: 'wx' });
        savedPreview = true;
      }
      store.update((state) => getModel(state, id).files.push(file));
    } catch (error) {
      if (savedPreview) rmSync(store.previewPath(fileId), { force: true });
      rmSync(savedOriginal ? original : incoming, { force: true });
      throw error;
    }
    return json(response, 201, file);
  }

  if (section === 'files' && subId && method === 'DELETE') {
    store.update((state) => {
      const model = getModel(state, id);
      if (!model.files.some((file) => file.id === subId)) throw problem(404, '找不到该文件。');
      model.files = model.files.filter((file) => file.id !== subId);
      model.mappings = model.mappings.filter((mapping) => mapping.fileId !== subId);
    });
    return json(response, 200, { ok: true });
  }

  if (section === 'files' && subId && method === 'PATCH') {
    const { targetModelId } = await readJson(request);
    const file = store.update((state) => {
      const source = getModel(state, id);
      const target = getModel(state, targetModelId);
      const current = source.files.find((item) => item.id === subId);
      if (!current) throw problem(404, '找不到该文件。');
      if (source.id === target.id) return current;
      source.files = source.files.filter((item) => item.id !== subId);
      source.mappings = source.mappings.filter((mapping) => mapping.fileId !== subId);
      target.files.push(current);
      return current;
    });
    return json(response, 200, file);
  }

  if (section === 'mappings' && subId && method === 'PUT') {
    const { fileId, plate } = await readJson(request);
    const printers = await upstream(() => device.listPrinters());
    const printer = printers.find((item) => item.id === subId);
    if (!printer) throw problem(404, '找不到该打印机。');
    const mapping = store.update((state) => {
      const model = getModel(state, id);
      const file = model.files.find((item) => item.id === fileId);
      if (!file || !file.plates.includes(plate)) throw problem(400, '请为这个模型选择有效的 3MF 文件和打印盘。');
      assertMatchingPrinterModel(file, printer);
      const next = { printerId: subId, fileId, plate };
      model.mappings = model.mappings.filter((item) => item.printerId !== subId);
      model.mappings.push(next);
      return next;
    });
    return json(response, 200, mapping);
  }

  if (section === 'mappings' && subId && method === 'DELETE') {
    store.update((state) => {
      const model = getModel(state, id);
      model.mappings = model.mappings.filter((mapping) => mapping.printerId !== subId);
    });
    return json(response, 200, { ok: true });
  }
  throw problem(404, '找不到该模型操作。');
}

async function submitJob(request, response) {
  const {
    modelId,
    printerId,
    fileId: requestedFileId,
    plate: requestedPlate,
    confirmed,
    requestId,
    selectedMaterials,
  } = await readJson(request);
  if (confirmed !== true) throw problem(400, '请先确认打印盘已清空且设备可以打印。');
  required(requestId, '提交编号', 100);
  required(printerId, '打印机', 100);
  required(modelId, '模型', 100);
  const previous = matchingJob(store.get(), requestId, modelId, printerId);
  if (previous) return json(response, 200, previous);

  const initialModel = getModel(store.get(), modelId);
  if (!requestedFileId && !initialModel.mappings.some((item) => item.printerId === printerId)) {
    throw problem(400, '当前模型没有关联这台打印机。');
  }
  const printers = await upstream(() => device.listPrinters());
  const printer = printers.find((item) => item.id === printerId);
  if (!printer) throw problem(404, '找不到该打印机。');
  if (channel === 'connect') {
    const detail = monitor.dashboard(store.get().connectPrinters ?? []).details[printerId];
    if (!detail?.online) throw problem(409, '尚未确认该打印机在线。请先扫描设备并配置局域网监控。');
    if (!['idle', 'finish'].includes(detail.status)) {
      throw problem(409, '打印机当前并非空闲状态，请先确认设备状态。');
    }
  }
  const connect = channel === 'connect' ? await getConnectReadiness(true) : null;

  const cleanMaterials = Array.isArray(selectedMaterials)
    ? selectedMaterials.slice(0, 16).map((item) => ({
        type: typeof item?.type === 'string' ? item.type.trim().slice(0, 40) : '',
        ...(typeof item?.color === 'string' && item.color.trim() ? { color: item.color.trim().slice(0, 20) } : {}),
        ...(typeof item?.slotCode === 'string' && item.slotCode.trim() ? { slotCode: item.slotCode.trim().slice(0, 40) } : {}),
      })).filter((item) => item.type || item.slotCode)
    : [];

  const result = store.update((state) => {
    const existing = matchingJob(state, requestId, modelId, printerId);
    if (existing) return { job: existing, isNew: false };
    const model = getModel(state, modelId);
    const existingMapping = model.mappings.find((item) => item.printerId === printerId);
    const file = requestedFileId
      ? model.files.find((item) => item.id === requestedFileId)
      : model.files.find((item) => item.id === existingMapping?.fileId);
    if (!file) throw problem(400, requestedFileId ? '所选 3MF 文件不存在。' : '当前模型没有关联这台打印机。');
    const chosenPlate = requestedPlate !== undefined && requestedPlate !== null
      ? Number(requestedPlate)
      : (existingMapping?.fileId === file.id ? existingMapping.plate : file.plates[0]);
    if (!Number.isInteger(chosenPlate) || !file.plates.includes(chosenPlate)) {
      throw problem(400, '请选择有效的打印盘。');
    }
    assertMatchingPrinterModel(file, printer);
    if (mode === 'live' && !file.hasProjectSettings) {
      throw problem(400, '实机打印需要从 Bambu Studio 保存的项目 3MF，其中应包含打印配置。');
    }
    if (state.jobs.some((job) => job.printerId === printerId && isActiveJob(job))) {
      throw problem(409, '这台打印机已有进行中或待确认的任务，请先查看任务状态。');
    }
    if (channel !== 'connect' && printer.state !== 'idle') {
      throw problem(409, printer.reason || '该打印机当前不可用，请确认设备空闲后再提交。');
    }
    if (connect && !connect.ready) throw problem(503, connect.message);

    if (requestedFileId) {
      model.mappings = model.mappings.filter((item) => item.printerId !== printerId);
      model.mappings.push({ printerId, fileId: file.id, plate: chosenPlate });
    }

    const timestamp = new Date().toISOString();
    const job = {
      id: randomUUID(), channel, requestId, modelId, modelName: model.name, printerId, printerName: printer.name,
      fileId: file.id, fileName: file.name, plate: chosenPlate, state: 'queued',
      ...(cleanMaterials.length ? { selectedMaterials: cleanMaterials } : {}),
      progress: null, etaSeconds: null,
      message: '任务已创建，准备按原始 3MF 里的参数切片。',
      createdAt: timestamp, updatedAt: timestamp, startedAt: null, expectedAt: null,
    };
    state.jobs.push(job);
    return { job, isNew: true };
  });
  json(response, result.isNew ? 201 : 200, result.job);
  if (result.isNew) {
    void runner.run(result.job, printer).catch(() => console.error('无法保存任务状态：' + result.job.id));
  }
}

async function preparedConnectSend(request, response, id) {
  if (!connectSendTest) throw problem(404, 'Connect 代点发送试验未开启。');
  const confirmed = request.method === 'POST';
  if (confirmed && (await readJson(request)).confirmed !== true) {
    throw problem(400, '请先核对文件、实体机和装料，确认空盘后授权发送。');
  }
  function eligibleJob(state) {
    const job = state.jobs.find(item => item.id === id);
    if (!job) throw problem(404, '找不到该打印任务。');
    if (job.channel !== 'connect' || !job.sliceVerified || !job.handoffName || job.state !== 'handed_to_connect' || job.connectSendResult) {
      throw problem(409, '该任务无法代点发送。已尝试发送的任务请先在 Connect 和目标机核对。');
    }
    if (state.jobs.some(item => item.id !== id && item.printerId === job.printerId && isActiveJob(item))) {
      throw problem(409, '同一打印机已有正在处理的任务，请先核对目标机。');
    }
    return job;
  }
  const job = confirmed ? store.update(state => {
    const item = eligibleJob(state);
    item.connectSendResult = 'pending';
    item.message = '正在尝试 Connect 发送。结果未确认前请勿重复发送。';
    return item;
  }) : eligibleJob(store.get());
  const result = await dispatch.inspectOrSend({
    fileName: job.handoffName,
    printerName: job.handoffPrinterName ?? job.printerName,
    confirmed,
  });
  if (confirmed) {
    store.update(state => {
      const item = state.jobs.find(task => task.id === id);
      item.connectSendResult = result.status === 'blocked' ? null : result.status;
      if (item.state === 'handed_to_connect') item.message = result.message;
      item.updatedAt = new Date().toISOString();
    });
  }
  return json(response, 200, result);
}

function assertMatchingPrinterModel(file, printer) {
  const sourceModel = knownModel(file.embeddedModel);
  const targetModel = knownModel(printer.model);
  if (sourceModel && targetModel && sourceModel !== targetModel) {
    throw problem(409, `该 3MF 的机型是 ${sourceModel}，所选打印机是 ${targetModel}。请选择为这台机器准备的项目文件。`);
  }
}

function matchingJob(state, requestId, modelId, printerId) {
  const existing = state.jobs.find((job) => job.requestId === requestId);
  if (existing && (existing.modelId !== modelId || existing.printerId !== printerId)) {
    throw problem(409, '此提交编号已用于另一个打印任务。');
  }
  return existing;
}

function getModel(state, id) {
  const model = state.models.find((item) => item.id === id);
  if (!model) throw problem(404, '找不到该模型集合。');
  return model;
}

function createConnectPrinters(store) {
  function sanitizePrinter(printer, targets) {
    const target = targets[printer.id];
    return {
      ...printer,
      state: 'unknown',
      lanConfigured: Boolean(target),
      cameraEnabled: target ? target.camera !== false : true,
    };
  }

  return {
    async listPrinters() {
      const targets = store.readLanTargets();
      return (store.get().connectPrinters ?? []).map((printer) => sanitizePrinter(printer, targets));
    },
    async savePrinter(input, id) {
      const targets = { ...store.readLanTargets() };
      if (input.clearLan && id) {
        delete targets[id];
      }
      let nextLan = null;
      if (input.lan) {
        const existingTarget = id ? targets[id] : null;
        if (existingTarget && input.lan.serial && input.lan.serial.toUpperCase() !== existingTarget.serial.toUpperCase()) {
          throw problem(409, '扫描设备的序列号与已绑定的打印机不一致，请核对实体机。');
        }
        const host = input.lan.host ?? existingTarget?.host;
        const serial = input.lan.serial ?? existingTarget?.serial;
        const accessCode = input.lan.accessCode ?? existingTarget?.accessCode;
        const camera = input.lan.camera ?? (existingTarget ? existingTarget.camera !== false : true);
        if (!host || !serial || !accessCode) {
          throw problem(400, '配置局域网监控需要同时提供局域网 IP、序列号和 LAN 访问码。');
        }
        if (!isIP(host)) throw problem(400, '局域网 IP 地址格式无效。');
        if (!/^[A-Z0-9]{6,32}$/i.test(serial)) throw problem(400, '打印机序列号格式无效（6~32 位字母或数字）。');
        if (!/^[!-~]{1,64}$/.test(accessCode)) throw problem(400, 'LAN 访问码格式无效。');
        const duplicate = Object.entries(targets).find(([otherId, item]) =>
          otherId !== id && item.serial.toUpperCase() === serial.toUpperCase());
        if (duplicate) throw problem(409, '该打印机序列号已绑定到另一台工作台设备。');
        nextLan = { host, serial: serial.toUpperCase(), accessCode, camera: Boolean(camera) };
      }
      const saved = store.update((state) => {
        state.connectPrinters ??= [];
        const existing = state.connectPrinters.find((printer) => printer.id === id);
        if (id && !existing) throw problem(404, '找不到该打印机。');
        const printer = { id: id ?? randomUUID(), name: input.name, model: input.model };
        if (existing) Object.assign(existing, printer);
        else state.connectPrinters.push(printer);
        return printer;
      });
      if (nextLan) targets[saved.id] = nextLan;
      if (nextLan || input.clearLan) store.writeLanTargets(targets);
      return sanitizePrinter(saved, targets);
    },
    async deletePrinter(id) {
      store.update((state) => {
        const list = state.connectPrinters ?? [];
        if (!list.some((printer) => printer.id === id)) throw problem(404, '找不到该打印机。');
        if ((state.jobs ?? []).some((job) => job.printerId === id && isActiveJob(job))) {
          throw problem(409, '该打印机当前仍有进行中的打印任务，请等待完成或取消后再删除。');
        }
        state.connectPrinters = list.filter((printer) => printer.id !== id);
        for (const model of state.models ?? []) {
          model.mappings = (model.mappings ?? []).filter((mapping) => mapping.printerId !== id);
        }
      });
      const targets = { ...store.readLanTargets() };
      if (Object.hasOwn(targets, id)) {
        delete targets[id];
        store.writeLanTargets(targets);
      }
      return { ok: true };
    },
  };
}

function backfillFileMaterials(targetStore) {
  const models = targetStore.get().models ?? [];
  const pending = [];
  for (const model of models) {
    for (const file of model.files ?? []) {
      if (file.materialsChecked) continue;
      const original = targetStore.originalPath(file.id);
      if (!existsSync(original)) continue;
      try {
        const metadata = inspectThreeMf(original);
        pending.push({
          modelId: model.id,
          fileId: file.id,
          embeddedModel: metadata.embeddedModel,
          declaredMaterials: metadata.declaredMaterials,
          plateMaterials: metadata.plateMaterials,
        });
      } catch {
        pending.push({ modelId: model.id, fileId: file.id });
      }
    }
  }
  if (!pending.length) return;
  targetStore.update((state) => {
    for (const item of pending) {
      const model = (state.models ?? []).find((entry) => entry.id === item.modelId);
      const file = model?.files?.find((entry) => entry.id === item.fileId);
      if (!file) continue;
      if (item.declaredMaterials) file.declaredMaterials = item.declaredMaterials;
      if (item.plateMaterials) file.plateMaterials = item.plateMaterials;
      if (!file.embeddedModel && item.embeddedModel) file.embeddedModel = item.embeddedModel;
      file.materialsChecked = true;
    }
  });
}

function printerInput(input, updating) {
  const result = {
    name: required(input.name, '打印机名称', 80),
    model: required(input.model, '打印机型号', 80),
  };
  if (channel === 'connect') {
    if (input.clearLan === true) {
      result.clearLan = true;
      return result;
    }
    const hasIp = typeof input.ipAddress === 'string' && input.ipAddress.trim() !== '';
    const rawSerial = typeof input.serialNumber === 'string' && input.serialNumber.trim() !== ''
      ? input.serialNumber.trim()
      : typeof input.serial === 'string' && input.serial.trim() !== ''
        ? input.serial.trim()
        : '';
    const hasSerial = rawSerial !== '';
    const hasAccess = typeof input.accessCode === 'string' && input.accessCode.trim() !== '';
    const hasCamera = typeof input.cameraEnabled === 'boolean';
    if (hasIp || hasSerial || hasAccess || (updating && hasCamera)) {
      result.lan = {
        ...(hasIp ? { host: input.ipAddress.trim() } : {}),
        ...(hasSerial ? { serial: rawSerial } : {}),
        ...(hasAccess ? { accessCode: input.accessCode.trim() } : {}),
        ...(hasCamera ? { camera: input.cameraEnabled } : {}),
      };
    }
    return result;
  }
  if (channel !== 'bambuddy') return result;
  if (input.ipAddress || !updating) result.ipAddress = required(input.ipAddress, '局域网地址', 255);
  if (input.serialNumber || !updating) result.serialNumber = required(input.serialNumber, '序列号', 80);
  if (input.accessCode || !updating) result.accessCode = required(input.accessCode, '局域网访问码', 80);
  return result;
}

function safeFileName(value) {
  const name = required(value, '文件名', 200);
  if (name !== basename(name) || /[\u0000-\u001f<>:"/\\|?*]/.test(name) || !/\.3mf$/i.test(name)) {
    throw problem(400, '请上传文件名有效的 .3mf 文件。');
  }
  return name;
}

function required(value, label, maxLength) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    throw problem(400, label + '不能为空，长度最多 ' + maxLength + ' 个字符。');
  }
  return value.trim();
}

function uploadTooLarge(bytes) {
  const size = (bytes / 1048576).toFixed(1);
  return problem(413, `该 3MF 已达 ${size} MiB（${bytes} 字节），超过单文件 ${MAX_FILE_BYTES / 1048576} MiB 的上限。`);
}

async function readBytes(request, maxBytes) {
  if (Number(request.headers['content-length']) > maxBytes) throw problem(413, '文件或请求超过允许大小。');
  const chunks = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > maxBytes) throw problem(413, '文件或请求超过允许大小。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

async function readJson(request) {
  if (!/^application\/json(\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
    throw problem(415, '请提交 JSON 格式的表单。');
  }
  const bytes = await readBytes(request, 16 * 1024);
  try {
    const result = JSON.parse(bytes.toString('utf8'));
    if (!result || Array.isArray(result) || typeof result !== 'object') throw new Error('Expected object');
    return result;
  } catch {
    throw problem(400, '无法读取提交内容。');
  }
}

async function upstream(action) {
  try {
    return await action();
  } catch (error) {
    if (error.statusCode) throw error;
    throw problem(502, error.message || '无法连接 Bambuddy。');
  }
}

function sendError(response, error) {
  const code = Number(error.statusCode);
  if (Number.isInteger(code) && code >= 400 && code <= 599) return json(response, code, { error: error.message });
  console.error(error);
  return json(response, 500, { error: '本地服务执行失败，请查看启动终端。' });
}

function json(response, status, value) {
  return reply(response, status, JSON.stringify(value), 'application/json; charset=utf-8');
}

function reply(response, status, body, type) {
  response.writeHead(status, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(body);
}

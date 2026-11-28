import assert from 'node:assert/strict';
import { test } from 'node:test';

function createDomStub() {
  class FakeElement {
    constructor(tagName = 'div') {
      this.tagName = tagName.toUpperCase();
      this.id = '';
      this.className = '';
      this.children = [];
      this.parentNode = null;
      this.attributes = {};
      this.dataset = {};
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.required = false;
      this.value = '';
      this.type = '';
      this.open = false;
      this.options = [];
      this.files = [];
      this.listeners = new Map();
      this._text = '';
      this.style = {
        vars: {},
        setProperty: (k, v) => { this.style.vars[k] = v; },
      };
      this.classList = {
        add: (...names) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const n of names) set.add(n);
          this.className = [...set].join(' ');
        },
        contains: (name) => this.className.split(/\s+/).includes(name),
      };
    }

    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === root) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    get childNodes() { return this.children; }
    get childElementCount() { return this.children.length; }

    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map(c => c.textContent).join('');
    }
    set textContent(value) {
      this.children = [];
      this._text = String(value ?? '');
    }

    setAttribute(name, value) {
      this.attributes[name] = String(value);
      if (name === 'data-action') this.dataset.action = String(value);
    }

    getAttribute(name) { return this.attributes[name] ?? null; }

    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        n.parentNode = this;
        this.children.push(n);
        if (this.tagName === 'SELECT' && n.tagName === 'OPTION') this.options.push(n);
      }
    }

    prepend(...nodes) {
      for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i];
        if (!n) continue;
        n.parentNode = this;
        this.children.unshift(n);
      }
    }

    replaceChildren(...nodes) {
      for (const child of this.children) child.parentNode = null;
      this.children = [];
      this.options = [];
      this._text = '';
      this.append(...nodes);
    }

    remove() {
      if (!this.parentNode) return;
      this.parentNode.children = this.parentNode.children.filter(c => c !== this);
      this.parentNode = null;
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }

    dispatchEvent(event) {
      event.target = event.target ?? this;
      event.currentTarget = this;
      for (const fn of [...(this.listeners.get(event.type) ?? [])]) {
        fn(event);
      }
    }

    focus() {}
    showModal() { this.open = true; }
    close() {
      this.open = false;
      this.dispatchEvent({ type: 'close', preventDefault() {} });
    }

    matchesSelector(selector) {
      if (selector === '[type="submit"]') return this.type === 'submit';
      if (selector === 'input:checked') return this.tagName === 'INPUT' && this.checked;
      if (selector.startsWith('[data-action="')) {
        const val = selector.slice(14, -2);
        return this.attributes['data-action'] === val;
      }
      if (selector.startsWith('.')) return this.className.split(/\s+/).includes(selector.slice(1));
      return this.tagName === selector.toUpperCase();
    }

    querySelectorAll(selector) {
      const parts = selector.split(',').map(s => s.trim());
      const out = [];
      const walk = (el) => {
        for (const child of el.children) {
          if (parts.some(p => p.includes(':not(') ? !p.includes('disabled') || !child.disabled : child.matchesSelector(p))) {
            out.push(child);
          }
          walk(child);
        }
      };
      walk(this);
      return out;
    }

    querySelector(selector) {
      const walk = (el) => {
        for (const child of el.children) {
          if (child.matchesSelector(selector)) return child;
          const nested = walk(child);
          if (nested) return nested;
        }
        return null;
      };
      return walk(this);
    }
  }

  const root = new FakeElement('body');
  const byId = new Map();
  const ids = [
    'environment', 'connection', 'connection-text', 'retry', 'printer-channel-note',
    'library-count', 'active-count', 'model-search', 'model-grid', 'printers', 'jobs',
    'clear-finished-jobs', 'history-toggle-wrap', 'workspace-top',
    'fleet-filter', 'fleet-search', 'fleet-note', 'fleet-empty', 'fleet-tools',
    'fleet-summary', 'fleet-cards', 'dialog', 'dialog-title', 'dialog-body',
    'dialog-error', 'toast', 'monitor-link',
  ];
  for (const id of ids) {
    const tag = id === 'dialog' ? 'dialog' : id === 'fleet-filter' ? 'select' : (id === 'fleet-search' || id === 'model-search') ? 'input' : id === 'monitor-link' ? 'a' : 'div';
    const el = new FakeElement(tag);
    el.id = id;
    if (id === 'fleet-filter') el.value = 'all';
    byId.set(id, el);
    root.append(el);
  }
  const importBtn = new FakeElement('button');
  importBtn.setAttribute('data-action', 'import');
  root.append(importBtn);

  const documentStub = {
    body: root,
    hidden: false,
    title: '',
    activeElement: null,
    createElement: (tag) => new FakeElement(tag),
    getElementById: (id) => byId.get(id) ?? null,
    querySelector: (sel) => root.querySelector(sel),
  };

  return { documentStub, byId };
}

const nativeFetch = globalThis.fetch;
const { documentStub, byId } = createDomStub();
globalThis.__CX_TEST_NO_AUTOBOOT__ = true;
globalThis.document = documentStub;
globalThis.window = { location: { href: 'http://127.0.0.1:4173/' } };
globalThis.location = { pathname: '/' };
const revoked = [];
URL.createObjectURL = () => 'blob:fake-frame-' + Math.random().toString(36).slice(2);
URL.revokeObjectURL = (url) => revoked.push(url);

const ui = await import('../public/app.js');

test('failed import retries in the saved collection and stops on an uncertain upload', async t => {
  t.after(() => { globalThis.fetch = nativeFetch; });
  let collections = 0;
  let uploads = 0;
  globalThis.fetch = async (url) => {
    if (url === '/api/models') {
      collections += 1;
      return { ok: true, status: 201, json: async () => ({ id: 'saved-model' }) };
    }
    if (url.includes('/files?')) {
      uploads += 1;
      if (uploads === 2) throw new Error('connection lost');
      return { ok: false, status: 400, json: async () => ({ error: 'invalid file' }) };
    }
    throw new Error(`unexpected request ${url}`);
  };
  ui.openImport();
  const body = byId.get('dialog-body');
  body.querySelectorAll('input').find(input => input.type === 'file').files = [new File(['bad'], 'bad.3mf')];
  const submit = body.querySelector('form').listeners.get('submit')[0];
  await submit({ preventDefault() {} });
  await submit({ preventDefault() {} });
  await submit({ preventDefault() {} });
  assert.equal(collections, 1);
  assert.equal(uploads, 2);
  assert.match(byId.get('dialog-error').textContent, /尚未确认/);
});

test('buildPrinterPayload rejects partial LAN credentials and handles clearLan cleanly', () => {
  assert.throws(() => ui.buildPrinterPayload({
    name: 'X2DOOM', model: 'X2D', connectMode: true, lanConfigured: false,
    ipAddress: '192.0.2.10', serialNumber: '', accessCode: '',
  }), /同时填写/);

  const cleared = ui.buildPrinterPayload({
    name: 'X2DOOM', model: 'X2D', connectMode: true, lanConfigured: true,
    clearLanRequested: true, ipAddress: '', serialNumber: '', accessCode: '',
  });
  assert.deepEqual(cleared, { name: 'X2DOOM', model: 'X2D', clearLan: true });

  const updatedIpOnly = ui.buildPrinterPayload({
    name: 'X2DOOM', model: 'X2D', connectMode: true, lanConfigured: true,
    clearLanRequested: false, ipAddress: '192.0.2.20', cameraEnabled: false,
  });
  assert.deepEqual(updatedIpOnly, {
    name: 'X2DOOM', model: 'X2D', ipAddress: '192.0.2.20', cameraEnabled: false,
  });

  const firstLan = ui.buildPrinterPayload({
    name: 'X2DOOM', model: 'X2D', connectMode: true, lanConfigured: false,
    ipAddress: '192.0.2.20', serialNumber: 'SN000123', accessCode: 'pass1234',
  });
  assert.equal(firstLan.serialNumber, 'SN000123');
  assert.equal(firstLan.serial, undefined);
});

test('sidebar printer rows re-render when telemetry transitions without dashboard changes', async () => {
  const printer = { id: 'p1', name: 'X2DOOM', model: 'X2D', state: 'unknown', lanConfigured: true };
  ui.__setTestState({
    dashboard: { mode: 'live', channel: 'connect', connect: { ready: true }, models: [], printers: [printer], jobs: [] },
    telemetry: { message: '尚未配置局域网监控设备', details: { p1: { status: 'unconfigured' } } },
  });
  ui.render();
  assert.match(byId.get('printers').textContent, /未绑定监控/);

  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      message: '',
      details: { p1: { status: 'running', online: true, progress: 42 } },
      printers: [{ id: 'p1', name: 'X2DOOM', model: 'X2D', hasCamera: true }],
    }),
  });
  await ui.pollTelemetry(false);
  assert.match(byId.get('printers').textContent, /监控状态：打印中/);

  ui.__setTestState({
    telemetry: {
      message: '设备「p1」的局域网 IP 地址格式无效。',
      details: { p1: { status: 'invalid_config', online: false, message: '设备「p1」的局域网 IP 地址格式无效。' } },
      printers: [{ id: 'p1', name: 'X2DOOM', model: 'X2D', hasCamera: false }],
    },
  });
  ui.renderFleet();
  ui.renderPrinters();
  assert.match(byId.get('printers').textContent, /监控配置无效/);
  assert.match(byId.get('fleet-cards').textContent, /局域网 IP 地址格式无效/);
});

test('createPrepProgress and createJobRows safely handle uppercase states, XSS strings and mismatch info', () => {
  const prep = ui.createPrepProgress({ state: 'SLICING', createdAt: new Date(Date.now() - 5000).toISOString() });
  assert.ok(prep);
  assert.match(prep.textContent, /已用时/);
  assert.equal(ui.createPrepProgress({ state: 'UNKNOWN_X', createdAt: new Date().toISOString() }), null);

  const rows = ui.createJobRows([{
    id: 'j1',
    modelName: '<script>alert(1)</script>',
    printerName: 'X2DOOM',
    fileName: 'part.3mf',
    state: 'handed_to_connect',
    sliceVerified: true,
    requiredMaterials: ['PLA'],
    handoffSupplySummary: 'Ext · ABS-GF',
    handoffSupplyStatus: 'mismatch',
    supplyChoices: ['Ext · ABS-GF'],
    createdAt: new Date().toISOString(),
  }]);
  const text = rows[0].textContent;
  assert.match(text, /<script>alert\(1\)<\/script>/);
  assert.match(text, /切片需要材质 · PLA/);
  assert.match(text, /Connect 料槽候选 · Ext · ABS-GF/);
});

test('showCamera aborts in-flight fetch when dialog closes and displays server 503 error', async () => {
  let seenSignal = null;
  globalThis.fetch = async (_url, opts) => {
    seenSignal = opts.signal;
    return {
      ok: false,
      status: 503,
      json: async () => ({ error: 'RTSPS 相机需要支持证书主机名验证的 FFmpeg 8.1+（GnuTLS 构建）。' }),
    };
  };
  const cleanup = ui.showCamera({ id: 'p1', name: 'X2DOOM' });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.match(byId.get('dialog-body').textContent, /FFmpeg 8\.1\+/);
  byId.get('dialog').close();
  assert.equal(seenSignal?.aborted, true);
  cleanup();
});

test('openPrinter clearLanRequested resets if user types a new IP and ignores stale scan after dialog close', async () => {
  let resolveDiscover;
  globalThis.fetch = async (url) => {
    if (url === '/api/monitor/discover') {
      return await new Promise(resolve => { resolveDiscover = resolve; });
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  ui.__setTestState({
    dashboard: {
      mode: 'live',
      channel: 'connect',
      connect: { ready: true },
      models: [],
      printers: [{ id: 'p1', name: 'X2DOOM', model: 'X2D', lanConfigured: true, cameraEnabled: true }],
      jobs: [],
    },
  });
  ui.openPrinter('p1');
  const body = byId.get('dialog-body');
  const buttons = body.querySelectorAll('button');
  const scanBtn = buttons.find(b => b.textContent.includes('扫描局域网设备'));
  const clearBtn = buttons.find(b => b.textContent.includes('清除监控绑定'));
  assert.ok(scanBtn && clearBtn);

  clearBtn.dispatchEvent({ type: 'click' });
  const inputs = body.querySelectorAll('input');
  const ipInput = inputs[2];
  ipInput.value = '192.0.2.50';
  ipInput.dispatchEvent({ type: 'input' });

  let submittedPayload = null;
  globalThis.fetch = async (url, opts) => {
    if (url.startsWith('/api/printers/p1')) submittedPayload = JSON.parse(opts.body);
    return { ok: true, status: 200, json: async () => ({ mode: 'live', channel: 'connect', models: [], printers: [], jobs: [] }) };
  };
  const form = body.querySelector('form');
  await form.listeners.get('submit')[0]({ preventDefault() {}, currentTarget: form });
  assert.equal(submittedPayload.clearLan, undefined);
  assert.equal(submittedPayload.ipAddress, '192.0.2.50');

  ui.openPrinter('p1');
  const scanBtn2 = byId.get('dialog-body').querySelectorAll('button').find(b => b.textContent.includes('扫描局域网设备'));
  globalThis.fetch = async () => await new Promise(resolve => { resolveDiscover = resolve; });
  scanBtn2.dispatchEvent({ type: 'click' });
  byId.get('dialog').close();
  resolveDiscover({ ok: true, status: 200, json: async () => ({ devices: [{ name: 'Late', host: '192.0.2.99', serial: 'LATE0001' }] }) });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.doesNotMatch(byId.get('dialog-body').textContent, /Late/);
});

test('editing a printer rejects a discovered device with a different name', async () => {
  ui.__setTestState({ dashboard: { channel: 'connect', printers: [{ id: 'p1', name: 'Printer A', model: 'P1S', lanConfigured: true }], models: [], jobs: [] } });
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ devices: [{ name: 'Printer B', model: 'P1S', host: '192.0.2.20', serial: 'SERIALB1' }] }) });
  ui.openPrinter('p1');
  const body = byId.get('dialog-body');
  await body.querySelectorAll('button').find(button => button.textContent.includes('扫描局域网设备')).listeners.get('click')[0]();
  await body.querySelectorAll('button').find(button => button.textContent.includes('Printer B')).listeners.get('click')[0]();
  assert.match(body.textContent, /名称与当前打印机不一致/);
  assert.equal(body.querySelectorAll('input')[3].value, '');
});

test('editing an unbound printer blocks ambiguous same-name discovery', async () => {
  ui.__setTestState({ dashboard: { channel: 'connect', printers: [{ id: 'p1', name: 'Printer', model: 'P1S', lanConfigured: false }], models: [], jobs: [] } });
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ devices: [
    { name: 'Printer', model: 'P1S', host: '192.0.2.20', serial: 'SERIALA1' },
    { name: 'Printer', model: 'P1S', host: '192.0.2.21', serial: 'SERIALB1' },
  ] }) });
  ui.openPrinter('p1');
  const body = byId.get('dialog-body');
  await body.querySelectorAll('button').find(button => button.textContent.includes('扫描局域网设备')).listeners.get('click')[0]();
  await body.querySelectorAll('button').find(button => button.textContent.includes('192.0.2.20')).listeners.get('click')[0]();
  assert.match(body.textContent, /多台同名设备/);
  assert.equal(body.querySelectorAll('input')[3].value, '');
});

test('reload drops out-of-order stale responses using reloadSequence', async () => {
  let resolveSlow;
  let call = 0;
  globalThis.fetch = async () => {
    call += 1;
    if (call === 1) {
      return await new Promise(resolve => { resolveSlow = resolve; });
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ mode: 'live', channel: 'connect', models: [{ id: 'm-new', name: '最新模型', files: [], mappings: [] }], printers: [], jobs: [] }),
    };
  };
  const first = ui.reload(true);
  const second = ui.reload(true);
  await second;
  assert.match(byId.get('model-grid').textContent, /最新模型/);
  resolveSlow({
    ok: true,
    status: 200,
    json: async () => ({ mode: 'live', channel: 'connect', models: [{ id: 'm-old', name: '过时模型', files: [], mappings: [] }], printers: [], jobs: [] }),
  });
  await first;
  assert.match(byId.get('model-grid').textContent, /最新模型/);
  assert.doesNotMatch(byId.get('model-grid').textContent, /过时模型/);
});

test('openPrint blocks mismatched and unconfigured printers', () => {
  const file = {
    id: 'f1',
    name: 'demo.3mf',
    plateMaterials: { 1: [{ id: 1, type: 'PLA', color: '#FFFFFF' }] },
  };
  const onlineMismatch = {
    status: 'idle',
    online: true,
    trays: [{ label: '外置', state: 'loaded', material: 'ABS-GF', color: '#000000' }],
  };
  const onlineMatched = {
    status: 'idle',
    online: true,
    trays: [
      { label: 'AMS 0 · 1', state: 'loaded', material: 'PLA', color: '#FFFFFF', remainingPercent: 75 },
      { label: 'AMS 0 · 2', state: 'loaded', material: 'PETG', color: '#000000', remainingPercent: 50 },
    ],
  };
  const onlineAmbiguous = {
    status: 'idle',
    online: true,
    trays: [
      { label: 'AMS 0 · 1', state: 'loaded', material: 'PLA', color: '#FF0000' },
      { label: 'AMS 0 · 2', state: 'loaded', material: 'PLA', color: '#0000FF' },
    ],
  };

  assert.equal(ui.evaluatePrinterMaterials(file, 1, onlineMismatch).status, 'mismatch');
  assert.equal(ui.evaluatePrinterMaterials(file, 1, onlineMatched).status, 'matched');
  assert.equal(ui.evaluatePrinterMaterials(file, 1, onlineAmbiguous).status, 'ambiguous');
  assert.equal(ui.evaluatePrinterMaterials(file, 1, { status: 'unconfigured', online: false }).status, 'unknown');
  const unsliced = { declaredMaterials: [{ id: 1, type: 'PLA' }, { id: 2, type: 'ABS' }] };
  assert.equal(ui.evaluatePrinterMaterials(unsliced, 1, onlineMatched).status, 'none');

  ui.__setTestState({
    dashboard: {
      mode: 'live',
      channel: 'connect',
      connect: { ready: true },
      printers: [
        { id: 'p-bad', name: 'X2DOOM', model: 'X2D', state: 'unknown' },
        { id: 'p-off', name: 'P1S-Backup', model: 'P1S', state: 'unknown' },
      ],
      models: [{
        id: 'm1',
        name: '支架',
        files: [file],
        mappings: [
          { printerId: 'p-bad', fileId: 'f1', plate: 1 },
          { printerId: 'p-off', fileId: 'f1', plate: 1 },
        ],
      }],
      jobs: [],
    },
    telemetry: {
      message: '',
      details: {
        'p-bad': onlineMismatch,
        'p-off': { status: 'unconfigured', online: false },
      },
    },
  });
  ui.openPrint('m1');
  const radios = byId.get('dialog-body').querySelectorAll('input').filter(i => i.type === 'radio');
  assert.equal(radios.length, 2);
  assert.equal(radios[0].disabled, true);
  assert.equal(radios[1].disabled, true);
  assert.match(byId.get('dialog-body').textContent, /尚未检测到设备在线/);
  assert.match(byId.get('dialog-body').textContent, /装料不匹配：切片需要 PLA/);
});

test('changing plates never redirects the confirmed job to another printer', async () => {
  const file = { id: 'f1', name: 'two.3mf', embeddedModel: 'P1S', plates: [1, 2], hasProjectSettings: true,
    plateMaterials: { 1: [{ type: 'PLA' }], 2: [{ type: 'PETG' }] } };
  ui.__setTestState({
    dashboard: { mode: 'live', channel: 'connect', printers: [
      { id: 'b', name: 'B', model: 'P1S' }, { id: 'a', name: 'A', model: 'P1S' },
    ], models: [{ id: 'm', name: 'Model', files: [file], mappings: [] }], jobs: [] },
    telemetry: { details: {
      a: { online: true, status: 'idle', trays: [{ label: 'A1', material: 'PLA', state: 'loaded' }] },
      b: { online: true, status: 'idle', trays: [{ label: 'B1', material: 'PETG', state: 'loaded' }] },
    } },
  });
  ui.openPrint('m');
  const body = byId.get('dialog-body');
  const checkbox = body.querySelectorAll('input').find(input => input.type === 'checkbox');
  assert.equal(body.querySelectorAll('input').find(input => input.type === 'radio' && input.checked).value, 'a');
  checkbox.checked = true;
  const plate = body.querySelectorAll('select')[0];
  plate.value = '2';
  plate.listeners.get('change')[0]();
  assert.equal(checkbox.checked, false);
  assert.equal(body.querySelectorAll('input').some(input => input.type === 'radio' && input.checked), false);
  let sent = false;
  globalThis.fetch = async () => { sent = true; throw new Error('unexpected request'); };
  await body.querySelectorAll('button').find(button => button.textContent.includes('开始切片')).listeners.get('click')[0]();
  assert.equal(sent, false);
  const radioB = body.querySelectorAll('input').find(input => input.type === 'radio' && input.value === 'b');
  radioB.listeners.get('change')[0]();
  assert.equal(checkbox.checked, false);
  globalThis.fetch = nativeFetch;
});

test('printerCard renders ha-bambulab style dual nozzles, fans, stage, AMS spools and setup shortcut', () => {
  const richCard = ui.printerCard({
    id: 'p1',
    name: 'X2DOOM',
    model: 'X2D',
    group: 'printing',
    status: 'running',
    online: true,
    label: '打印中',
    stageLabel: '加热喷嘴',
    speed: { level: 3, percent: 124, label: '运动' },
    wifiSignal: '-52dBm',
    chamberLight: 'on',
    task: 'bracket.3mf',
    progress: 64,
    remainingSeconds: 600,
    currentLayer: 42,
    totalLayers: 100,
    nozzles: [
      { id: 0, active: false, temperature: { value: 38, target: 0, unit: '°C' } },
      { id: 1, active: true, temperature: { value: 220, target: 220, unit: '°C' } },
    ],
    bed: { value: 60, target: 60, unit: '°C' },
    chamber: { value: 42, target: 50, unit: '°C' },
    fans: { partPercent: 100, auxPercent: 70, chamberPercent: 40, heatbreakPercent: 100 },
    amsUnits: [{
      id: 0,
      humidityRaw: 22,
      trays: [
        { label: 'AMS 0 · 1', state: 'loaded', active: true, material: 'PLA', color: '#FFFFFF', remainingPercent: 80 },
        { label: 'AMS 0 · 2', state: 'empty', active: false },
      ],
    }],
    errors: [{ code: '0700_0100_0001_0007', source: 'ams', description: 'AMS 槽位进退料或通信异常' }],
    hasCamera: true,
  });
  const text = richCard.textContent;
  assert.match(text, /加热喷嘴/);
  assert.match(text, /运动 124%/);
  assert.match(text, /左喷嘴.*38 \/ 0°C/);
  assert.match(text, /右喷嘴 ●.*220 \/ 220°C/);
  assert.match(text, /部件 100%/);
  assert.match(text, /AMS 0.*湿度 22%/);
  assert.match(text, /PLA.*80% · 供料中/);
  assert.match(text, /AMS 槽位进退料或通信异常/);
  assert.match(text, /实时画面/);

  const unconfiguredCard = ui.printerCard({
    id: 'p2', name: 'P1S-New', model: 'P1S', group: 'offline', status: 'unconfigured', online: false, label: '未绑定监控',
  });
  assert.match(unconfiguredCard.textContent, /扫描局域网接入/);
});

test('renderFleet stops hidden inline camera polling when cards are filtered out', async () => {
  globalThis.fetch = async () => ({
    ok: false,
    status: 503,
    json: async () => ({ error: 'offline' }),
  });
  ui.__setTestState({
    dashboard: {
      mode: 'live',
      channel: 'connect',
      printers: [
        { id: 'cam-1', name: 'CamPrinter', model: 'X2D', lanConfigured: true, cameraEnabled: true },
        { id: 'cam-2', name: 'OtherPrinter', model: 'P1S', lanConfigured: false },
      ],
      models: [],
      jobs: [],
    },
    telemetry: {
      message: '',
      details: {
        'cam-1': { status: 'running', online: true, hasCamera: true },
        'cam-2': { status: 'idle', online: true, hasCamera: false },
      },
      printers: [],
    },
    fleetFilter: 'all',
    fleetSearch: '',
  });
  ui.renderFleet();
  const camBtn = byId.get('fleet-cards').querySelectorAll('button').find(b => b.textContent === '实时画面');
  assert.ok(camBtn);
  camBtn.dispatchEvent({ type: 'click' });
  assert.equal(ui.activeInlineCameraIds().has('cam-1'), true);

  ui.__setTestState({ fleetFilter: 'idle' });
  ui.renderFleet();
  assert.equal(ui.activeInlineCameraIds().has('cam-1'), false);
});

test('openPrinter supports deleting an existing printer with confirmation', async () => {
  ui.__setTestState({
    dashboard: {
      mode: 'live',
      channel: 'connect',
      printers: [{ id: 'p-del', name: 'ToDelete', model: 'P1S', lanConfigured: false }],
      models: [],
      jobs: [],
    },
    telemetry: { message: '', details: {}, printers: [] },
  });
  ui.openPrinter('p-del');
  const body = byId.get('dialog-body');
  const delBtn = body.querySelectorAll('button').find(b => b.textContent === '删除打印机');
  assert.ok(delBtn);
  delBtn.dispatchEvent({ type: 'click' });

  const confirmBtn = body.querySelectorAll('button').find(b => b.textContent === '确认删除');
  assert.ok(confirmBtn);
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, method: opts?.method });
    return {
      ok: true,
      status: 200,
      json: async () => ({ mode: 'live', channel: 'connect', printers: [], models: [], jobs: [] }),
    };
  };
  await confirmBtn.listeners.get('click')[0]();
  assert.equal(calls.some(c => c.url === '/api/printers/p-del' && c.method === 'DELETE'), true);
});

test('handed_to_connect cards omit bogus send button unless connectSendTest is enabled, and openPrint handles integer plates and confirmed gate', async () => {
  ui.__setTestState({
    dashboard: {
      mode: 'live',
      channel: 'connect',
      connectSendTest: false,
      printers: [{ id: 'p1', name: 'X2DOOM', model: 'X2D' }],
      models: [{
        id: 'm1',
        name: '支架套件',
        files: [{ id: 'f1', name: 'bracket.3mf', embeddedModel: 'X2D', plates: [1, 2], hasProjectSettings: false }],
        mappings: [],
      }],
      jobs: [],
    },
    telemetry: { details: { p1: { status: 'idle', online: true } }, printers: [] },
  });

  const [handoffCard] = ui.createJobRows([{
    id: 'j-handoff',
    modelName: 'X2DOOM',
    printerName: 'X2DOOM',
    fileName: 'X2DOOM.3mf',
    plate: 1,
    state: 'handed_to_connect',
    sliceVerified: true,
    createdAt: new Date().toISOString(),
  }]);
  assert.doesNotMatch(handoffCard.textContent, /发送到 Connect/);
  assert.match(handoffCard.textContent, /标为已完成/);
  assert.match(handoffCard.textContent, /关闭\/取消/);

  ui.openPrint('m1', 'f1');
  const body = byId.get('dialog-body');
  assert.match(body.textContent, /第 1 盘/);
  assert.match(body.textContent, /第 2 盘/);
  assert.doesNotMatch(body.textContent, /undefined/);
  assert.match(body.textContent, /缺少 Bambu Studio 切片配置/);

  let postedBody = null;
  globalThis.fetch = async (url, opts) => {
    if (url === '/api/jobs' && opts?.method === 'POST') postedBody = JSON.parse(opts.body);
    return { ok: true, status: 200, json: async () => ({ mode: 'live', channel: 'connect', printers: [], models: [], jobs: [] }) };
  };
  const submitBtn = body.querySelectorAll('button').find(b => b.textContent.includes('开始切片并提交'));
  await submitBtn.listeners.get('click')[0]();
  assert.equal(postedBody, null);
  assert.match(byId.get('dialog-error').textContent, /清空/);

  const bedCheckbox = body.querySelectorAll('input').find(i => i.type === 'checkbox');
  bedCheckbox.checked = true;
  await submitBtn.listeners.get('click')[0]();
  assert.equal(postedBody?.confirmed, true);
  assert.equal(postedBody?.fileId, 'f1');
  assert.equal(postedBody?.plate, 1);
});

test('UI dialogs communicate successfully with real loopback server for printer config, mapping, job resolve and clear-history', async t => {
  const { mkdtempDisposable, mkdir, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { startServer, make3mf } = await import('./helpers.mjs');
  const storage = await mkdtempDisposable(join(tmpdir(), 'ddy-ui-e2e-'));
  const servers = [];
  t.after(() => Promise.all([...servers.map(s => s.stop()), storage.remove()]));

  await mkdir(join(storage.path, 'originals'), { recursive: true });
  await mkdir(join(storage.path, 'previews'), { recursive: true });
  await writeFile(join(storage.path, 'state.json'), JSON.stringify({
    initialized: true,
    mode: 'live',
    connectPrinters: [],
    models: [{ id: 'm1', name: '实联模型', files: [{ id: 'f1', name: 'part.3mf', embeddedModel: 'Bambu Lab P1S', plates: [1, 2], hasProjectSettings: true }], mappings: [] }],
    jobs: [{
      id: 'j-old',
      modelId: 'm1',
      modelName: '实联模型',
      printerId: 'p-none',
      printerName: 'P1S',
      fileId: 'f1',
      fileName: 'part.3mf',
      plate: 1,
      state: 'handed_to_connect',
      handedOffAt: '2026-11-28T00:00:00.000Z',
      createdAt: '2026-11-28T00:00:00.000Z',
      updatedAt: '2026-11-28T00:00:00.000Z',
    }],
  }, null, 2));
  await writeFile(join(storage.path, 'originals', 'f1.3mf'), make3mf('Bambu Lab P1S'));

  t.after(() => { globalThis.fetch = nativeFetch; });
  const server = await startServer(storage.path, servers, { CXPRINT_CHANNEL: 'connect', DDY_POLL_MS: '5000' });
  globalThis.fetch = (url, opts) => nativeFetch(new URL(url, server.base), opts);

  await ui.reload(true);
  ui.openPrinter(null);
  const pBody = byId.get('dialog-body');
  const pInputs = pBody.querySelectorAll('input');
  pInputs[0].value = 'P1S-Real';
  pInputs[1].value = 'P1S';
  pInputs[2].value = '192.0.2.99';
  pInputs[3].value = '01P00A000000099';
  pInputs[4].value = 'code9999';
  const pForm = pBody.querySelector('form');
  await pForm.listeners.get('submit')[0]({ preventDefault() {}, currentTarget: pForm });

  const addedPrinter = ui.state.dashboard.printers.find(p => p.name === 'P1S-Real');
  assert.ok(addedPrinter, `Expected P1S-Real to be saved; dialogError=${byId.get('dialog-error').textContent}`);
  assert.equal(addedPrinter.lanConfigured, true);
  const wrongSerial = await nativeFetch(new URL(`/api/printers/${addedPrinter.id}`, server.base), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'P1S-Real', model: 'P1S', ipAddress: '192.0.2.98', serialNumber: '01P00A000000098' }),
  });
  assert.equal(wrongSerial.status, 409);

  ui.openMapping(ui.state.dashboard.models[0], ui.state.dashboard.models[0].files[0]);
  const mBody = byId.get('dialog-body');
  const mSelects = mBody.querySelectorAll('select');
  mSelects[0].value = addedPrinter.id;
  mSelects[1].value = '2';
  const mForm = mBody.querySelector('form');
  await mForm.listeners.get('submit')[0]({ preventDefault() {}, currentTarget: mForm });
  assert.equal(ui.state.dashboard.models[0].mappings.find(m => m.printerId === addedPrinter.id)?.plate, 2);

  const resolveResp = await nativeFetch(new URL('/api/jobs/j-old/resolve', server.base), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'completed' }),
  });
  assert.equal(resolveResp.status, 200);
  const clearResp = await nativeFetch(new URL('/api/jobs/clear-history', server.base), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const clearJson = await clearResp.json();
  assert.equal(clearJson.removed, 1);

  ui.__setTestState({
    dashboard: {
      mode: 'live',
      channel: 'connect',
      printers: [],
      models: [],
      jobs: [{
        id: 'j-stale',
        printerId: 'p1',
        printerName: 'X2DOOM',
        modelName: 'X2DOOM',
        fileName: 'X2DOOM.3mf',
        plate: 1,
        state: 'handed_to_connect',
        handedOffAt: '2026-11-27T00:00:00.000Z',
        createdAt: '2026-11-27T00:00:00.000Z',
      }],
    },
    showHistoryJobs: false,
  });
  ui.render();
  assert.equal(byId.get('active-count').textContent, '空闲');
  assert.match(byId.get('history-toggle-wrap').textContent, /查看已结束记录 \(1\)/);
});

export const statuses = {
  ready: ['空闲可用', 'ready'],
  busy: ['打印中', 'busy'],
  offline: ['离线', 'offline'],
  unknown: ['未知', 'unknown'],
};

export const monitorBadges = {
  running: ['监控状态：打印中', 'busy'],
  paused: ['监控状态：已暂停', 'busy'],
  idle: ['监控状态：空闲', 'ready'],
  finished: ['监控状态：已完工', 'ready'],
  failed: ['监控状态：异常停止', 'offline'],
  offline: ['监控状态：离线', 'offline'],
  connecting: ['连接中', 'unknown'],
  waiting_pushall: ['等待回传', 'unknown'],
  auth_failed: ['访问码错误', 'offline'],
  invalid_config: ['监控配置无效', 'offline'],
  unreachable: ['网络不可达', 'offline'],
  unconfigured: ['未绑定监控', 'unknown'],
  paused_monitor: ['监控已暂停', 'unknown'],
};

export const jobStates = {
  queued: ['排队中', 'ready'],
  slicing: ['切片中', 'busy'],
  handing_off: ['正在交接', 'busy'],
  uploading: ['传输中', 'busy'],
  sending: ['发送中', 'busy'],
  waiting_for_start: ['等待开印', 'busy'],
  preparing: ['开印准备', 'busy'],
  handed_to_connect: ['待在 Connect 发送', 'handoff'],
  awaiting_connect: ['待在 Connect 发送', 'handoff'],
  printing: ['打印中', 'busy'],
  paused: ['已暂停', 'busy'],
  completed: ['已完成', 'ready'],
  failed: ['失败', 'offline'],
  cancelled: ['已取消', 'unknown'],
  unknown: ['待确认', 'offline'],
  uncertain: ['待确认', 'offline'],
};

export function toKey(value) {
  return String(value ?? '').trim().toLowerCase();
}

export function sameId(left, right) {
  return left !== null && left !== undefined && right !== null && right !== undefined && String(left) === String(right);
}

export function getPath(root, ...keys) {
  let current = root;
  for (const key of keys) {
    if (current === null || current === undefined) return undefined;
    current = current[key];
  }
  return current;
}

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  applyAttrs(node, attrs);
  appendChildren(node, children);
  return node;
}

export function svgEl(tag, attrs = {}, ...children) {
  const node = typeof document.createElementNS === 'function'
    ? document.createElementNS('http://www.w3.org/2000/svg', tag)
    : document.createElement(tag);
  if (attrs && typeof attrs === 'object') {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'className' || key === 'class') {
        if (typeof node.setAttribute === 'function') node.setAttribute('class', value);
        else node.className = value;
      } else if (key === 'text') {
        node.textContent = String(value);
      } else if (key === 'style' && typeof value === 'object') {
        Object.assign(node.style, value);
      } else if (typeof node.setAttribute === 'function') {
        node.setAttribute(key, String(value));
      }
    }
  }
  appendChildren(node, children);
  return node;
}

function applyAttrs(node, attrs) {
  if (!attrs || typeof attrs !== 'object') return;
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'className' || key === 'class') {
      node.className = value;
    } else if (key === 'text') {
      node.textContent = String(value);
    } else if (key === 'dataset' && typeof value === 'object') {
      for (const [dataKey, dataValue] of Object.entries(value)) {
        if (dataValue !== null && dataValue !== undefined) node.dataset[dataKey] = String(dataValue);
      }
    } else if (key === 'style' && typeof value === 'object') {
      Object.assign(node.style, value);
    } else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'disabled' || key === 'checked' || key === 'selected' || key === 'hidden' || key === 'open') {
      node[key] = Boolean(value);
      if (value && typeof node.setAttribute === 'function') node.setAttribute(key, '');
    } else if (value === true) {
      if (typeof node.setAttribute === 'function') node.setAttribute(key, '');
      node[key] = true;
    } else {
      if (typeof node.setAttribute === 'function') node.setAttribute(key, String(value));
      if (['value', 'type', 'name', 'placeholder', 'src', 'alt', 'title', 'href', 'htmlFor', 'accept'].includes(key)) {
        node[key] = String(value);
      }
    }
  }
}

function appendChildren(parent, items) {
  for (const item of items) {
    if (item === null || item === undefined || item === false) continue;
    if (Array.isArray(item)) {
      appendChildren(parent, item);
    } else if (typeof item === 'string' || typeof item === 'number') {
      parent.append(document.createTextNode(String(item)));
    } else {
      parent.append(item);
    }
  }
}

export function normalizePlates(file) {
  const raw = Array.isArray(file?.plates) && file.plates.length ? file.plates : [1];
  return raw.map((item, idx) => {
    if (typeof item === 'number' || typeof item === 'string') {
      const n = Number(item);
      return { index: Number.isInteger(n) && n > 0 ? n : idx + 1, name: '', empty: false };
    }
    const index = Number(item?.index ?? item?.id ?? idx + 1);
    return { index: Number.isInteger(index) && index > 0 ? index : idx + 1, name: item?.name || '', empty: Boolean(item?.empty) };
  });
}

export function formatEta(secondsOrMinutes, options = {}) {
  const numeric = Number(secondsOrMinutes);
  if (secondsOrMinutes === null || secondsOrMinutes === undefined || !Number.isFinite(numeric) || numeric < 0) {
    return '—';
  }
  const totalMinutes = options.unit === 'seconds' ? Math.round(numeric / 60) : Math.round(numeric);
  if (totalMinutes < 60) return `${totalMinutes} 分钟`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins ? `${hours} 小时 ${mins} 分钟` : `${hours} 小时`;
}

export function formatElapsedSince(isoString) {
  const started = Date.parse(isoString || '');
  if (!Number.isFinite(started)) return '0 秒';
  const seconds = Math.max(0, Math.round((Date.now() - started) / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem ? `${mins} 分 ${rem} 秒` : `${mins} 分钟`;
}

export function trayColorCss(color) {
  const clean = String(color ?? '').replace(/^#/, '').trim();
  if (/^[0-9a-f]{8}$/i.test(clean)) return '#' + clean.slice(0, 6);
  if (/^[0-9a-f]{6}$/i.test(clean) || /^[0-9a-f]{3}$/i.test(clean)) return '#' + clean;
  return '#8a8d93';
}

export function trayMaterial(tray) {
  return tray?.material || tray?.type || '';
}

export function trayLabel(tray) {
  return tray?.label || tray?.slotCode || (tray?.external ? '外置' : tray?.id !== undefined ? `槽 ${Number(tray.id) + 1}` : '料槽');
}

export function trayRemainPercent(tray) {
  const val = tray?.remainingPercent ?? tray?.remain;
  const num = Number(val);
  return Number.isFinite(num) && num >= 0 ? Math.max(0, Math.min(100, Math.round(num))) : null;
}

export function trayIsEmpty(tray) {
  if (!tray) return true;
  if (tray.state === 'empty' || tray.empty === true) return true;
  return !trayMaterial(tray) && !tray.colorName;
}

export function traySummaryLabel(tray) {
  if (!tray || trayIsEmpty(tray)) return '空槽';
  const mat = trayMaterial(tray) || '未知';
  const color = tray.colorName ? ` ${tray.colorName}` : '';
  return `${trayLabel(tray)} · ${mat}${color}`;
}

export function showToast(text, duration = 2600) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => {
    toast.hidden = true;
  }, duration);
  showToast.timer?.unref?.();
}

let activeDialogCleanup = null;
let dialogSessionId = 0;

export function currentDialogSession() {
  return dialogSessionId;
}

export function setDialogCleanup(fn) {
  if (typeof activeDialogCleanup === 'function') {
    try { activeDialogCleanup(); } catch {}
  }
  activeDialogCleanup = typeof fn === 'function' ? fn : null;
}

export function closeDialog() {
  dialogSessionId += 1;
  setDialogCleanup(null);
  const dialog = document.getElementById('dialog');
  const errorBox = document.getElementById('dialog-error');
  const body = document.getElementById('dialog-body');
  if (errorBox) {
    errorBox.hidden = true;
    errorBox.textContent = '';
  }
  if (body) body.replaceChildren();
  if (!dialog) return;
  if (dialog.open && typeof dialog.close === 'function') {
    try { dialog.close(); } catch { dialog.open = false; dialog.removeAttribute?.('open'); }
  } else {
    dialog.open = false;
    dialog.removeAttribute?.('open');
  }
}

export function showDialog(title, ...nodes) {
  dialogSessionId += 1;
  setDialogCleanup(null);
  const dialog = document.getElementById('dialog');
  const titleEl = document.getElementById('dialog-title');
  const body = document.getElementById('dialog-body');
  const errorBox = document.getElementById('dialog-error');
  if (!dialog || !body) return null;
  if (titleEl) titleEl.textContent = title;
  if (errorBox) {
    errorBox.hidden = true;
    errorBox.textContent = '';
  }
  body.replaceChildren(...nodes);
  const sessionId = dialogSessionId;
  dialog.addEventListener?.('close', () => {
    if (dialogSessionId === sessionId) {
      dialogSessionId += 1;
      setDialogCleanup(null);
    }
  }, { once: true });
  if (typeof dialog.showModal === 'function') {
    try { if (!dialog.open) dialog.showModal(); } catch { dialog.open = true; dialog.setAttribute?.('open', ''); }
  } else {
    dialog.open = true;
    dialog.setAttribute?.('open', '');
  }
  return { dialog, sessionId };
}

export function showDialogError(message) {
  const box = document.getElementById('dialog-error');
  if (!box) return showToast(message || '操作失败');
  box.textContent = message || '操作失败';
  box.hidden = false;
}

export function clearDialogError() {
  const box = document.getElementById('dialog-error');
  if (!box) return;
  box.textContent = '';
  box.hidden = true;
}

export async function readResponsePayload(response) {
  if (typeof response.text === 'function') {
    const raw = await response.text();
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return { raw }; }
  }
  if (typeof response.json === 'function') {
    try { return await response.json(); } catch { return null; }
  }
  return null;
}

export async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  let body = options.body;
  if (body && typeof body === 'object' && !(body instanceof ArrayBuffer) && !(body instanceof Uint8Array)
      && !(typeof Blob !== 'undefined' && body instanceof Blob)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const response = await globalThis.fetch(path, { ...options, headers, body });
  const data = await readResponsePayload(response);
  if (!response.ok) {
    const error = new Error(data?.error || data?.message || `请求失败 (${response.status})`);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

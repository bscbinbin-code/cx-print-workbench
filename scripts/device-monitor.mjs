import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

try {
  const [command = 'list', id, flag, output] = process.argv.slice(2);
  const port = Number(process.env.DDY_PORT || 4173);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('DDY_PORT 无效。');
  const root = 'http://127.0.0.1:' + port;
  let route;
  if (command === 'list' && !id) route = '/api/monitor';
  if (command === 'discover' && !id) route = '/api/monitor/discover';
  if (command === 'events' && (id === undefined || /^\d+$/.test(id))) route = '/api/monitor/events?after=' + (id ?? '0');
  if (command === 'notifications' && (id === undefined || /^\d+$/.test(id))) route = '/api/notifications?after=' + (id ?? '0');
  if (id && /^[\w-]+$/.test(id)) {
    if (command === 'status' && !flag) route = '/api/printers/' + id + '/status';
    if (command === 'snapshot' && flag === '--out' && output) route = '/api/printers/' + id + '/camera';
  }
  if (!route) throw new Error('用法：list | discover | status <设备ID> | events [游标] | notifications [游标] | snapshot <设备ID> --out <目标文件>');
  const response = await fetch(root + route, { signal: AbortSignal.timeout(16000) });
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    throw new Error(failure?.error ?? '工作台返回 HTTP ' + response.status);
  }
  if (command === 'snapshot') {
    const capturedAt = response.headers.get('x-cx-captured-at');
    const age = Date.now() - Date.parse(capturedAt);
    if (!(age >= 0 && age <= 8000)) throw new Error('截图时间不可确认或已过期。');
    const path = resolve(output);
    await writeFile(path, Buffer.from(await response.arrayBuffer()), { flag: 'wx' });
    console.log(JSON.stringify({ path, capturedAt }));
  } else {
    console.log(JSON.stringify(await response.json(), null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

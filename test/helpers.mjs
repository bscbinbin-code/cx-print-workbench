import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';

const root = fileURLToPath(new URL('../', import.meta.url));
const serverFile = fileURLToPath(new URL('../app/server.mjs', import.meta.url));
export const thumbnail = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Yb3sAAAAASUVORK5CYII=',
  'base64',
);

export function make3mf(printerModel) {
  // Stored ZIP entries keep this fixture independent of system archivers.
  const entries = [
    ['[Content_Types].xml',
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="config" ContentType="application/xml"/></Types>'],
    ['_rels/.rels',
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rel0" Target="/3D/3dmodel.model" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'],
    ['3D/3dmodel.model', [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">',
      '<resources><object id="1" type="model"><mesh><vertices>',
      '<vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/>',
      '<vertex x="0" y="10" z="0"/><vertex x="0" y="0" z="10"/>',
      '</vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/>',
      '<triangle v1="0" v2="3" v3="2"/><triangle v1="1" v2="2" v3="3"/>',
      '</triangles></mesh></object></resources><build><item objectid="1"/></build></model>',
    ].join('')],
    ['Metadata/project_settings.config', JSON.stringify({
      ...(printerModel ? { printer_model: printerModel } : {}),
      layer_height: '0.18',
      sparse_infill_density: '21%',
      wall_loops: '3',
    })],
    ['Metadata/model_settings.config',
      '<?xml version="1.0" encoding="UTF-8"?><config><plate><metadata key="plater_id" value="1"/></plate><plate><metadata key="plater_id" value="2"/></plate></config>'],
    ['Metadata/plate_1.png', thumbnail],
    ['Metadata/plate_2.png', thumbnail],
  ];

  const fileRecords = [];
  const directoryRecords = [];
  let offset = 0;

  for (const [entryName, value] of entries) {
    const name = Buffer.from(entryName);
    const content = Buffer.from(value);
    const checksum = crc32(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(content.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(name.length, 26);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(content.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);

    fileRecords.push(local, name, content);
    directoryRecords.push(central, name);
    offset += local.length + name.length + content.length;
  }

  const directory = Buffer.concat(directoryRecords);
  const footer = Buffer.alloc(22);
  footer.writeUInt32LE(0x06054b50, 0);
  footer.writeUInt16LE(entries.length, 8);
  footer.writeUInt16LE(entries.length, 10);
  footer.writeUInt32LE(directory.length, 12);
  footer.writeUInt32LE(offset, 16);
  return Buffer.concat([...fileRecords, directory, footer]);
}

export async function startServer(dataDir, servers, environment = {}, nodeArgs = []) {
  const env = {
    ...process.env,
    DDY_DATA_DIR: dataDir,
    DDY_POLL_MS: '100',
    DDY_PORT: '0',
    HOST: '127.0.0.1',
    PORT: '0',
    ...environment,
  };
  if (!Object.hasOwn(environment, 'DDY_MODE')) env.DDY_MODE = '';
  if (!Object.hasOwn(environment, 'CXPRINT_CHANNEL')) delete env.CXPRINT_CHANNEL;
  if (!Object.hasOwn(environment, 'DDY_SEND_CHANNEL')) delete env.DDY_SEND_CHANNEL;
  const processHandle = spawn(process.execPath, [...nodeArgs, serverFile], {
    cwd: root,
    env,
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  const stopped = new Promise(resolve => processHandle.once('close', resolve));
  const stop = async () => {
    if (processHandle.exitCode === null && processHandle.signalCode === null) {
      processHandle.kill();
    }
    await stopped;
  };
  servers.push({ stop });
  processHandle.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  processHandle.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });

  const base = await new Promise((resolve, reject) => {
    const startupTimer = setTimeout(() => reject(new Error(
      `Server did not report a loopback URL.\n${stdout}\n${stderr}`,
    )), 5000);
    function finish(error, url) {
      clearTimeout(startupTimer);
      if (error) reject(error);
      else resolve(url);
    }
    function findUrl() {
      const url = stdout.match(/http:\/\/127\.0\.0\.1:[1-9][0-9]*(?=\/|\s)/)?.[0];
      if (url) {
        processHandle.stdout.removeListener('data', findUrl);
        finish(null, url);
      }
    }
    processHandle.stdout.on('data', findUrl);
    processHandle.once('error', error => finish(error));
    processHandle.once('close', code => finish(new Error(
      `Server exited with code ${code}.\n${stdout}\n${stderr}`,
    )));
  });
  return { base, stop };
}

export async function request(base, path, method = 'GET', body) {
  const raw = Buffer.isBuffer(body);
  const response = await fetch(new URL(path, base), {
    method,
    headers: body === undefined ? undefined : {
      'Content-Type': raw ? 'application/octet-stream' : 'application/json',
    },
    body: body === undefined || raw ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  const text = await response.text();
  assert.match(response.headers.get('content-type') ?? '', /application\/json/i);
  return { status: response.status, body: JSON.parse(text) };
}

export function expectStatus(result, expected) {
  assert.equal(result.status, expected, JSON.stringify(result.body));
  return result.body;
}

export function expectInputError(result) {
  assert.ok(result.status >= 400 && result.status < 500, JSON.stringify(result));
  assert.equal(typeof result.body.error, 'string');
  assert.ok(result.body.error.length > 0);
}

export async function dashboard(base) {
  return expectStatus(await request(base, '/api/dashboard'), 200);
}

export async function waitForCompletion(base, id) {
  const deadline = Date.now() + 12000;
  let job;
  while (Date.now() < deadline) {
    job = (await dashboard(base)).jobs.find(candidate => candidate.id === id);
    assert.ok(job, 'Submitted job is present in the dashboard');
    if (job.state === 'completed') return job;
    assert.notEqual(job.state, 'failed', job.message);
    assert.notEqual(job.state, 'cancelled', job.message);
    await delay(200);
  }
  assert.fail(`Job did not complete: ${JSON.stringify(job)}`);
}


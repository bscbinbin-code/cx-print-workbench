import { readFileSync, writeFileSync } from 'node:fs';
import { inspectThreeMf } from './three-mf.mjs';

export const demoDisabledMessage = [
  '演示已停用。服务器不再用计时把任务标成切片中、打印中或已完成。',
  '验证模式请运行：npm run start:live',
  '或：node app/server.mjs --live',
  '也可以双击 start-live.cmd。',
].join('\n');

const SAMPLES = [
  { id: 'sample-bracket', title: '直角支架', name: 'bracket.3mf', printers: ['demo-p1s', 'demo-a1'] },
  { id: 'sample-tray', title: '桌面收纳盘', name: 'tray.3mf', printers: ['demo-p1s'] },
];

export function initializeDemo(store) {
  store.update((state) => {
    state.demoPrinters = [
      { id: 'demo-p1s', name: 'P1S-01', model: 'P1S', state: 'idle' },
      { id: 'demo-a1', name: 'A1 Mini-02', model: 'A1 mini', state: 'idle' },
    ];
    for (const sample of SAMPLES) {
      const fileId = sample.id + '-file';
      const source = readFileSync(new URL('./demo-assets/' + sample.name, import.meta.url));
      const { plates, thumbnail } = inspectThreeMf(source);
      writeFileSync(store.originalPath(fileId), source);
      if (thumbnail) writeFileSync(store.previewPath(fileId), thumbnail);
      state.models.push({
        id: sample.id,
        name: sample.title,
        files: [{ id: fileId, name: sample.name, plates, thumbnailUrl: thumbnail ? '/api/previews/' + fileId : null }],
        mappings: sample.printers.map((printerId) => ({ printerId, fileId, plate: 1 })),
      });
    }
    state.initialized = true;
  });
}

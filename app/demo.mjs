import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { inspectThreeMf } from './three-mf.mjs';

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

export function createDemoDevice(store) {
  return {
    async listPrinters() {
      return store.get().demoPrinters.map((printer) => {
        const running = store.get().jobs.some((job) => job.printerId === printer.id && ['uploading', 'waiting_for_start', 'printing'].includes(job.state));
        return running ? { ...printer, state: 'printing' } : { ...printer };
      });
    },
    async savePrinter(input, id) {
      return store.update((state) => {
        const existing = state.demoPrinters.find((printer) => printer.id === id);
        if (id && !existing) {
          throw Object.assign(new Error('找不到该打印机。'), { statusCode: 404 });
        }
        const printer = { id: id ?? randomUUID(), name: input.name, model: input.model, state: 'idle' };
        if (existing) Object.assign(existing, printer);
        else state.demoPrinters.push(printer);
        return printer;
      });
    },
    async uploadFile() {
      return { id: randomUUID() };
    },
    async startSlice() {
      await new Promise((resolve) => setTimeout(resolve, 450));
      return { fileId: randomUUID(), etaSeconds: 4 };
    },
    async enqueue() {
      return { id: String(Date.now()) };
    },
    async getJob(id) {
      const elapsed = Date.now() - Number(id);
      if (elapsed < 550) return { state: 'waiting_for_start', progress: 0, etaSeconds: 4 };
      if (elapsed >= 3700) return { state: 'completed', progress: 100, etaSeconds: 0 };
      return {
        state: 'printing',
        progress: Math.round((elapsed - 550) / 3150 * 100),
        etaSeconds: Math.ceil((3700 - elapsed) / 1000),
      };
    },
  };
}

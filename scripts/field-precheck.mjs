import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPrecheck } from '../app/field-run.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const options = parseArgs(process.argv.slice(2));
const executable = options.slicer || process.env.CXPRINT_SLICER;
if (!executable) {
  console.error('缺少切片程序路径。请传入 --slicer，或设置 CXPRINT_SLICER。');
  process.exitCode = 2;
} else {
  const result = await runPrecheck({
    inputPath: path.resolve(options.input || path.join(root, 'field', 'samples', 'short-single-plate.3mf')),
    plate: options.plate || 1,
    executable,
    workspace: path.resolve(options.work || path.join(root, 'field', 'work')),
    timeoutMs: options.timeout ? Number(options.timeout) : undefined,
  });
  console.log(result.text.trim());
  process.exitCode = result.code;
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if (!name.startsWith('--')) continue;
    options[name.slice(2)] = argv[index + 1];
    index += 1;
  }
  return options;
}

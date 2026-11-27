import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const flags = new Map();
const positionals = [];
for (let index = 0; index < args.length; index += 1) {
  if (args[index].startsWith('--')) {
    flags.set(args[index], args[index + 1]);
    index += 1;
  } else {
    positionals.push(args[index]);
  }
}

if (process.env.FAKE_SLICER_STDERR) process.stderr.write(process.env.FAKE_SLICER_STDERR);
const mode = process.env.FAKE_SLICER_MODE || 'ok';
if (mode === 'fail') process.exit(Number(process.env.FAKE_SLICER_CODE || 2));
if (mode === 'hang') setInterval(() => {}, 1000);

const outputDir = flags.get('--outputdir');
const outputName = flags.get('--export-3mf');
if (!outputDir || !outputName) process.exit(2);
mkdirSync(outputDir, { recursive: true });
const outputPath = path.join(outputDir, outputName);
if (mode === 'nofile') process.exit(0);
if (mode === 'empty') {
  writeFileSync(outputPath, Buffer.alloc(0));
  process.exit(0);
}
const source = mode === 'copy-from' ? process.env.FAKE_SLICER_SOURCE : positionals.at(-1);
if (!source) process.exit(2);
copyFileSync(source, outputPath);
writeFileSync(path.join(outputDir, 'result.json'), '{"return_code":"success"}\n');

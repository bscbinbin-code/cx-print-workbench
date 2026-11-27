import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSend } from '../app/field-run.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const options = {};
for (let index = 2; index < process.argv.length; index += 1) {
  const name = process.argv[index];
  if (!name.startsWith('--')) continue;
  options[name.slice(2)] = process.argv[index + 1];
  index += 1;
}
const result = await runSend({
  workspace: path.resolve(options.work || path.join(root, 'field', 'work')),
  printerId: options['printer-id'],
});
console.log(result.text.trim());
process.exitCode = result.code;

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function createStore(directory) {
  mkdirSync(join(directory, 'originals'), { recursive: true });
  mkdirSync(join(directory, 'previews'), { recursive: true });
  const statePath = join(directory, 'state.json');
  let state;
  try {
    state = JSON.parse(readFileSync(statePath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    state = { initialized: false, models: [], jobs: [], demoPrinters: [] };
  }

  function update(edit) {
    const next = structuredClone(state);
    const result = edit(next);
    const temporary = statePath + '.tmp';
    writeFileSync(temporary, JSON.stringify(next, null, 2) + '\n');
    renameSync(temporary, statePath);
    state = next;
    return result;
  }

  const lanTargetsPath = join(directory, 'lan-targets.json');

  function readLanTargets() {
    try {
      const parsed = JSON.parse(readFileSync(lanTargetsPath, 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
  }

  function writeLanTargets(targets) {
    const temporary = lanTargetsPath + '.tmp';
    writeFileSync(temporary, JSON.stringify(targets, null, 2) + '\n');
    renameSync(temporary, lanTargetsPath);
    return targets;
  }

  return {
    get: () => state,
    update,
    readLanTargets,
    writeLanTargets,
    originalPath: (id) => join(directory, 'originals', id + '.3mf'),
    previewPath: (id) => join(directory, 'previews', id + '.png'),
    photoPath: (id) => join(directory, 'slices', id, 'completed-photo'),
    sliceDir: (id) => join(directory, 'slices', id),
  };
}

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareProjectSettings } from '../app/compare-settings.mjs';
import { inspectThreeMf } from '../app/three-mf.mjs';
import { project3mf, sampleSettings } from './project-3mf.mjs';
import { storedZip } from './stored-zip.mjs';

test('imports 3MF archives with a nested model path', () => {
  const bytes = storedZip([
    ['[Content_Types].xml', '<Types/>'],
    ['3D/Objects/model.model', '<model/>'],
  ]);
  assert.deepEqual(inspectThreeMf(bytes).plates, [1]);
});

function project(settings = sampleSettings, plates = [1], sliceIndexes = []) {
  return project3mf({ settings, plates, sliceIndexes });
}

function compared(source, sliced, plate = 1) {
  return compareProjectSettings(source, sliced, { plate });
}

test('matches model, nozzle, process and the designated plate', () => {
  const original = project();
  const sliced = project({ ...sampleSettings, nozzle_diameter: 0.6 });
  assert.deepEqual(compared(original, sliced), { ok: true, differences: [], conclusion: '一致' });
});

test('reports a printer model mismatch', () => {
  const sliced = project({ ...sampleSettings, printer_model: 'Bambu Lab X1 Carbon' });
  assert.deepEqual(compared(project(), sliced), {
    ok: false,
    differences: [{
      field: 'printer_model', reason: 'mismatch',
      expected: 'Bambu Lab P1S', actual: 'Bambu Lab X1 Carbon',
    }],
    conclusion: '不一致：机型不符',
  });
});

test('reports a nozzle mismatch', () => {
  const sliced = project({ ...sampleSettings, nozzle_diameter: ['0.4'] });
  assert.deepEqual(compared(project(), sliced), {
    ok: false,
    differences: [{ field: 'nozzle', reason: 'mismatch', expected: '0.6', actual: '0.4' }],
    conclusion: '不一致：喷嘴不符',
  });
});

test('reports a process preset mismatch', () => {
  const sliced = project({ ...sampleSettings, print_settings_id: '0.20mm Standard @BBL P1S' });
  assert.deepEqual(compared(project(), sliced), {
    ok: false,
    differences: [{
      field: 'process', reason: 'mismatch',
      expected: sampleSettings.print_settings_id, actual: '0.20mm Standard @BBL P1S',
    }],
    conclusion: '不一致：工艺不符',
  });
});

test('fails when the designated plate does not exist', () => {
  assert.deepEqual(compared(project(), project(), 2), {
    ok: false,
    differences: [
      { field: 'plate', reason: 'missing', side: 'source', expected: 2, actual: [1] },
      { field: 'plate', reason: 'missing', side: 'sliced', expected: 2, actual: [1] },
    ],
    conclusion: '不一致：原文件缺少打印盘、产物缺少打印盘',
  });
  const sliced = project(sampleSettings, []);
  assert.deepEqual(compared(project(), sliced).differences, [
    { field: 'plate', reason: 'missing', side: 'sliced', expected: 1, actual: [] },
  ]);
});

test('fails when the original file has no project settings', () => {
  const result = compared(project(null), project());
  assert.equal(result.ok, false);
  assert.deepEqual(result.differences.filter((item) => item.field === 'project_settings'), [
    { field: 'project_settings', reason: 'missing', side: 'source' },
  ]);
  assert.deepEqual(result.differences.filter((item) => item.side === 'source' && item.reason === 'missing').map((item) => item.field), [
    'project_settings', 'printer_model', 'nozzle', 'process',
  ]);
});

test('fails when the original omits the machine or the process', () => {
  const withoutModel = { ...sampleSettings };
  delete withoutModel.printer_model;
  const withoutNozzle = { ...sampleSettings };
  delete withoutNozzle.nozzle_diameter;
  delete withoutNozzle.printer_variant;
  const withoutProcess = { ...sampleSettings };
  delete withoutProcess.print_settings_id;
  for (const [settings, field] of [[withoutModel, 'printer_model'], [withoutNozzle, 'nozzle'], [withoutProcess, 'process']]) {
    assert.deepEqual(compared(project(settings), project()).differences, [
      { field, reason: 'missing', side: 'source' },
    ]);
  }
});

test('fails when the sliced file omits a corresponding setting', () => {
  const withoutNozzle = { ...sampleSettings };
  delete withoutNozzle.nozzle_diameter;
  delete withoutNozzle.printer_variant;
  assert.deepEqual(compared(project(), project(withoutNozzle)).differences, [
    { field: 'nozzle', reason: 'missing', side: 'sliced', expected: '0.6' },
  ]);
  const removed = compared(project(), project(null));
  assert.equal(removed.ok, false);
  assert.ok(removed.differences.some((item) => item.field === 'project_settings' && item.side === 'sliced'));
});

test('does not treat used_embedded_settings as a match', () => {
  const original = project({ ...sampleSettings, used_embedded_settings: true });
  const sliced = project({ ...sampleSettings, used_embedded_settings: true, nozzle_diameter: ['0.4'] });
  const result = compared(original, sliced);
  assert.equal(result.ok, false);
  assert.deepEqual(result.differences, [
    { field: 'nozzle', reason: 'mismatch', expected: '0.6', actual: '0.4' },
  ]);
  const flagged = project({ used_embedded_settings: true });
  assert.equal(compared(flagged, flagged).ok, false);
});

test('reads repository samples and temporary files with different settings', (t) => {
  const saved = fileURLToPath(new URL('../field/samples/short-single-plate.3mf', import.meta.url));
  assert.equal(compared(saved, saved).conclusion, '一致');
  for (const name of ['bracket.3mf', 'tray.3mf']) {
    const sample = fileURLToPath(new URL('../app/demo-assets/' + name, import.meta.url));
    const result = compared(sample, sample);
    assert.equal(result.ok, false, name);
    assert.equal(result.differences.some((item) => item.field === 'plate'), false, name);
    assert.ok(result.differences.some((item) => item.field === 'project_settings' && item.side === 'source'), name);
  }

  const directory = mkdtempSync(join(tmpdir(), 'cxprint-3mf-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const original = project();
  const sliced = project({ ...sampleSettings, printer_model: 'Bambu Lab A1' });
  const originalPath = join(directory, 'original.3mf');
  const slicedPath = join(directory, 'sliced.3mf');
  writeFileSync(originalPath, original);
  writeFileSync(slicedPath, sliced);
  assert.deepEqual(compared(originalPath, slicedPath), compared(original, sliced));
  assert.equal(compared(originalPath, slicedPath).ok, false);
});

test('a sliced package must keep a thumbnail and a positive time estimate', () => {
  const thumbnail = Buffer.from('not-a-real-png');
  const source = project();
  const missing = project();
  assert.equal(compared(source, missing, 1).ok, true);
  const required = compareProjectSettings(source, missing, { plate: 1, expectSliceOutput: true });
  assert.equal(required.ok, false);
  assert.match(required.conclusion, /缩略图/);
  assert.match(required.conclusion, /预计时间/);
  const ready = project3mf({
    settings: sampleSettings,
    plates: [1],
    predictions: { 1: 95 },
    thumbnail,
  });
  assert.deepEqual(compareProjectSettings(source, ready, { plate: 1, expectSliceOutput: true }), {
    ok: true, differences: [], conclusion: '一致',
  });
});

test('counts a plate recorded only in slice info', () => {
  const sliced = project(sampleSettings, [], [1]);
  assert.deepEqual(compared(project(), sliced), { ok: true, differences: [], conclusion: '一致' });
});

test('rejects slice metadata without exactly one selected plate of G-code', () => {
  const source = project();
  for (const gcodePlates of [[], [2], [1, 2]]) {
    const artifact = project3mf({
      settings: sampleSettings, predictions: { 1: 95 }, thumbnail: Buffer.from('fixture'), gcodePlates,
    });
    const result = compareProjectSettings(source, artifact, { plate: 1, expectSliceOutput: true });
    assert.equal(result.ok, false);
    assert.equal(result.differences[0].field, 'gcode');
  }
});

test('inspectThreeMf extracts declaredMaterials and per-plate slice materials', () => {
  const bytes = project3mf({
    settings: { ...sampleSettings, filament_type: ['PLA', 'PETG'], filament_colour: ['#FFFFFF', '#112233'] },
    plates: [1, 2],
    predictions: { 1: 60, 2: 90 },
    filaments: {
      1: '<filament id="1" type="PLA" color="#FFFFFF"/>',
      2: '<filament id="2" type="PETG" color="#112233"/>',
    },
  });
  const info = inspectThreeMf(bytes);
  assert.deepEqual(info.declaredMaterials, [
    { id: 1, type: 'PLA', color: '#FFFFFF' },
    { id: 2, type: 'PETG', color: '#112233' },
  ]);
  assert.deepEqual(info.plateMaterials, {
    1: [{ id: 1, type: 'PLA', color: '#FFFFFF' }],
    2: [{ id: 2, type: 'PETG', color: '#112233' }],
  });
});

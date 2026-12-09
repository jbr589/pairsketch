// Judge X7: src/export is pure. Every module loads in a bare vm context (no process, Buffer,
// require, fetch) and imports nothing but relative specifiers; exportFlat runs there and gives
// the same bytes as in Node. Same technique as the S16 judge (test/unit/scene/purity.test.mjs).

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import { flat } from '../../fixtures/export/export-kit.mjs';

const exportDir = fileURLToPath(new URL('../../../src/export/', import.meta.url));
const runner = fileURLToPath(new URL('../../fixtures/export/purity-runner.mjs', import.meta.url));

function probe() {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ['--experimental-vm-modules', '--no-warnings', runner, exportDir],
      { timeout: 30_000, maxBuffer: 1 << 20 },
      (error, stdout, stderr) => resolve({ error, stdout, stderr }),
    );
  });
}

const sources = () => {
  assert.ok(existsSync(`${exportDir}index.mjs`), 'src/export/index.mjs not implemented');
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return /\.(mjs|js)$/.test(entry.name) ? [full] : [];
  });
  return walk(exportDir).map((file) => ({ file: path.relative(exportDir, file), text: readFileSync(file, 'utf8') }));
};

describe('X7 purity of src/export', () => {
  test('every export module evaluates in a bare context and exportFlat runs there', async () => {
    assert.ok(existsSync(`${exportDir}index.mjs`), 'src/export/index.mjs not implemented');
    const { stdout, stderr } = await probe();
    let report;
    try {
      report = JSON.parse(stdout.trim().split('\n').pop());
    } catch {
      assert.fail(`purity probe produced no report: ${stderr || stdout}`);
    }
    assert.ok(report.ok, `export core is not pure: ${report.error}`);
    assert.ok(report.modules.includes('index.mjs'));
    assert.equal(report.globals, 'undefined,undefined,undefined,undefined');
    assert.ok(report.svg.startsWith('<svg '));
    assert.deepEqual(report.warnings, []);
    const sample = JSON.parse(readFileSync(new URL('../../fixtures/export/probe-scene.json', import.meta.url), 'utf8'));
    const here = await flat(sample, {});
    assert.equal(report.svg, here.svg, 'the bare context and Node give the same bytes');
  });

  test('no module of src/export imports anything but a relative specifier', () => {
    const modules = sources();
    assert.ok(modules.length >= 1);
    for (const { file, text } of modules) {
      const specifiers = [
        ...[...text.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g)].map((match) => match[1]),
        ...[...text.matchAll(/\bimport\s*['"]([^'"]+)['"]/g)].map((match) => match[1]),
        ...[...text.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]/g)].map((match) => match[1]),
        ...[...text.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]/g)].map((match) => match[1]),
      ];
      for (const specifier of specifiers) {
        assert.ok(specifier.startsWith('./') || specifier.startsWith('../'), `${file} imports ${specifier}`);
      }
      assert.ok(!/\bimport\s*\(\s*[^'"\s)]/.test(text), `${file} has a dynamic import with a computed specifier`);
    }
  });
});

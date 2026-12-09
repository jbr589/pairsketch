// Judge S16: the scene core is pure. Every module loads in a bare vm context
// (no process, Buffer, require, fetch), following relative imports inside the
// scene directory only, and serializeScene(emptyScene()) runs there.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';

const sceneDir = fileURLToPath(new URL('../../../src/scene/', import.meta.url));
const runner = fileURLToPath(new URL('../../fixtures/unit/purity-runner.mjs', import.meta.url));

function probe() {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ['--experimental-vm-modules', '--no-warnings', runner, sceneDir],
      { timeout: 30_000, maxBuffer: 1 << 20 },
      (error, stdout, stderr) => resolve({ error, stdout, stderr }),
    );
  });
}

describe('S16 purity of src/scene', () => {
  test('every scene module evaluates in a bare context and serializeScene(emptyScene()) runs', async () => {
    assert.ok(existsSync(`${sceneDir}index.mjs`), 'src/scene/index.mjs not implemented');
    const { stdout, stderr } = await probe();
    let report;
    try {
      report = JSON.parse(stdout.trim().split('\n').pop());
    } catch {
      assert.fail(`purity probe produced no report: ${stderr || stdout}`);
    }
    assert.ok(report.ok, `scene core is not pure: ${report.error}`);
    assert.ok(report.modules.includes('index.mjs'));
    assert.equal(report.globals, 'undefined,undefined,undefined,undefined');
    const parsed = JSON.parse(report.serialized);
    assert.equal(parsed.type, 'excalidraw');
    assert.equal(parsed.source, 'pairsketch');
    assert.deepEqual(parsed.elements, []);
    assert.ok(report.serialized.endsWith('}\n'));
  });
});

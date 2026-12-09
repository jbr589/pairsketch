// Judge for the archive `npm pack` builds (ADR-015 section 2): every `types` and `default` target
// of every `exports` subpath, and the `bin` target, is a file of the archive. The lifecycle runs
// as in a release (so `prepack` builds the declarations that `.gitignore` keeps out of the tree).

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { before, describe, test } from 'node:test';
import { PACKAGE_ROOT } from '../fixtures/unit/builders.mjs';

const normalize = (target) => target.replace(/^\.\//, '');

/** The JSON array `npm pack --json` prints, after any lifecycle banner (the array opens a line). */
function parsePackOutput(stdout) {
  const opening = /^\[/m.exec(stdout);
  if (opening === null) return null;
  try {
    return JSON.parse(stdout.slice(opening.index));
  } catch {
    return null;
  }
}

let archive = null;
let failure = null;

before(async () => {
  const run = await new Promise((resolve) => {
    execFile('npm', ['pack', '--dry-run', '--json'], { cwd: PACKAGE_ROOT, timeout: 180_000, maxBuffer: 1 << 26 }, (error, stdout, stderr) => {
      resolve({ error, stdout, stderr });
    });
  });
  const parsed = parsePackOutput(run.stdout);
  if (parsed === null || !Array.isArray(parsed) || parsed.length !== 1 || !Array.isArray(parsed[0].files)) {
    failure = `npm pack --dry-run --json gave no archive listing (${run.error ? run.error.message : 'unparsable output'}): ${run.stderr.slice(-400)}`;
    return;
  }
  archive = new Set(parsed[0].files.map((file) => file.path));
});

const needArchive = () => assert.ok(archive !== null, failure ?? 'the archive listing is missing');

describe('npm pack --dry-run --json: exports and bin', () => {
  test('every exports subpath has a types and a default target, and both are in the archive', async () => {
    needArchive();
    const manifest = JSON.parse(await readFile(new URL('package.json', `file://${PACKAGE_ROOT}`), 'utf8'));
    const subpaths = Object.entries(manifest.exports ?? {});
    assert.ok(subpaths.length >= 3, 'the manifest declares no exports');
    const missing = [];
    for (const [subpath, conditions] of subpaths) {
      for (const condition of ['types', 'default']) {
        const target = conditions?.[condition];
        if (typeof target !== 'string') {
          missing.push(`${subpath}: no "${condition}" condition`);
        } else if (!archive.has(normalize(target))) {
          missing.push(`${subpath}: ${condition} target ${target} is not in the archive`);
        }
      }
    }
    assert.deepEqual(missing, []);
  });

  test('every bin target is in the archive', async () => {
    needArchive();
    const manifest = JSON.parse(await readFile(new URL('package.json', `file://${PACKAGE_ROOT}`), 'utf8'));
    const bins = Object.entries(manifest.bin ?? {});
    assert.ok(bins.length >= 1, 'the manifest declares no bin');
    const missing = bins.filter(([, target]) => !archive.has(normalize(target))).map(([name, target]) => `${name}: ${target}`);
    assert.deepEqual(missing, []);
  });

  test('the archive carries the licence files (LICENSE and NOTICE)', () => {
    needArchive();
    assert.ok(archive.has('LICENSE'), 'LICENSE is not in the archive');
    assert.ok(archive.has('NOTICE'), 'NOTICE is not in the archive');
  });
});

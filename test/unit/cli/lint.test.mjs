// Judge C4: `pairsketch lint`.

import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import {
  findEl, idx, loadScene, rect, sceneOf, textEl,
} from '../../fixtures/unit/builders.mjs';
import { idOf } from '../../fixtures/unit/builders.mjs';
import {
  readJson, readText, runCli, seedBoard, withDir,
} from '../../fixtures/unit/cli-harness.mjs';

const clean = () => ({ elements: [rect('box-api', { index: idx(0) }), rect('box-db', { index: idx(1) })] });
// Error: duplicate index (index/duplicate is an error).
const withError = () => ({ elements: [rect('box-api', { index: 'a1' }), rect('box-db', { index: 'a1' })] });
// Warning only: lower-case text far too narrow for its font size.
const withWarnOnly = () => ({
  elements: [rect('box-api', { index: idx(0) }), textEl('note-1', 'this text is far too long for its box', { index: idx(1), width: 30 })],
});

describe('C4 lint: reporting', () => {
  test('without options it reports and exits 0, even on errors', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'broken', withError());
      const result = await runCli(['lint', file]);
      assert.equal(result.code, 0, result.output);
      assert.ok(result.output.includes('index/duplicate'));
    });
  });

  test('--check exits 1 on a scene with an error, 0 on a clean one, 0 on warnings alone (still printed)', async () => {
    await withDir(async ({ dir }) => {
      const bad = await seedBoard(dir, 'broken', withError());
      const good = await seedBoard(dir, 'good', clean());
      const soft = await seedBoard(dir, 'soft', withWarnOnly());
      assert.equal((await runCli(['lint', '--check', bad])).code, 1);
      assert.equal((await runCli(['lint', '--check', good])).code, 0);
      const warned = await runCli(['lint', '--check', soft]);
      assert.equal(warned.code, 0, warned.output);
      assert.ok(warned.output.includes('text/width-underflow'), warned.output);
    });
  });

  test('--check over several files fails when any of them has an error', async () => {
    await withDir(async ({ dir }) => {
      const bad = await seedBoard(dir, 'broken', withError());
      const good = await seedBoard(dir, 'good', clean());
      assert.equal((await runCli(['lint', '--check', good, bad])).code, 1);
      assert.equal((await runCli(['lint', '--check', good])).code, 0);
    });
  });

  test('a directory argument lints every board in it', async () => {
    await withDir(async ({ dir }) => {
      await seedBoard(dir, 'good', clean());
      assert.equal((await runCli(['lint', '--check', dir])).code, 0);
      await seedBoard(dir, 'broken', withError());
      assert.equal((await runCli(['lint', '--check', dir])).code, 1);
    });
  });

  test('an unreadable file is reported as scene/unparseable, and fails --check', async () => {
    await withDir(async ({ dir }) => {
      const file = path.join(dir, 'garbage.excalidraw');
      await writeFile(file, 'definitely not json');
      const plain = await runCli(['lint', file]);
      assert.equal(plain.code, 0, plain.output);
      assert.ok(plain.output.includes('scene/unparseable'));
      assert.equal((await runCli(['lint', '--check', file])).code, 1);
    });
  });

  test('a scene with a javascript: link fails --check', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'linked', { elements: [rect('box-api', { index: idx(0), link: 'javascript:alert(1)' })] });
      const result = await runCli(['lint', '--check', file]);
      assert.equal(result.code, 1);
      assert.ok(result.output.includes('link/unsafe-scheme'));
    });
  });
});

describe('C4 lint --fix', () => {
  const broken = () => ({
    elements: [
      rect('box-a', { index: 'a0', version: 3, versionNonce: 11 }),
      rect('box-b', { index: 'a1', version: 3, versionNonce: 12 }),
      rect('box-c', { index: 'a1', version: 3, versionNonce: 13 }),
      rect('box-d', { index: 'b0', version: 3, versionNonce: 14 }),
    ],
  });

  test('repairs the index rules, bumps only what changed, and is idempotent', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'broken', broken());
      await runCli(['lint', '--fix', file]);
      const fixed = await readJson(file);
      const { lintScene } = await loadScene();
      assert.deepEqual(lintScene(sceneOf(fixed.elements)).filter((d) => d.rule.startsWith('index/')), []);
      assert.deepEqual(fixed.elements.map((e) => idOf(e)), ['box-a', 'box-b', 'box-c', 'box-d']);
      for (const element of fixed.elements) {
        const original = findEl(broken().elements, idOf(element));
        const moved = element.index !== original.index;
        assert.equal(element.version, moved ? original.version + 1 : original.version, idOf(element));
        if (moved) assert.notEqual(element.versionNonce, original.versionNonce, idOf(element));
      }
      const once = await readText(file);
      await runCli(['lint', '--fix', file]);
      assert.equal(await readText(file), once, 'a second --fix must change nothing');
      assert.equal((await runCli(['lint', '--check', file])).code, 0);
    });
  });

  test('does not touch what is not an index rule', async () => {
    await withDir(async ({ dir }) => {
      const badArrow = rect('arr', { type: 'arrow', index: 'a1', points: [[5, 5], [80, 5]], width: 75, height: 0 });
      const file = await seedBoard(dir, 'mixed', { elements: [rect('box-a', { index: 'a0' }), badArrow, rect('box-d', { index: 'a1', version: 2 })] });
      await runCli(['lint', '--fix', file]);
      const after = await readJson(file);
      const arrow = findEl(after.elements, 'arr');
      assert.deepEqual(arrow.points, [[5, 5], [80, 5]]);
      assert.equal(arrow.width, 75);
      const { lintScene } = await loadScene();
      assert.ok(lintScene(sceneOf(after.elements)).some((d) => d.rule === 'geometry/first-point-nonzero'));
      assert.equal((await runCli(['lint', '--check', file])).code, 1);
    });
  });

  test('leaves a file without index problems byte for byte as it was', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'good', clean());
      const before = await readText(file);
      const result = await runCli(['lint', '--fix', file]);
      assert.equal(result.code, 0, result.output);
      assert.equal(await readText(file), before);
    });
  });
});

// Review fixes of the export commands (plan T2, phase 5): each judge below was red before its fix.
//   - `export --flat X --out X` never overwrites the scene it reads;
//   - `export --frames` publishes no edit time, link or custom data of an element;
//   - the flat exporter survives a very long text or line;
//   - a warning is one line on stderr, whatever the scene holds.

import assert from 'node:assert/strict';
import { readFile, readlink, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { canonicalText, idx } from '../../fixtures/unit/builders.mjs';
import { makeRepo, runCliIn } from '../../fixtures/export/git-kit.mjs';
import { box, drawn, flat, sceneWith, shape, stroke, words } from '../../fixtures/export/export-kit.mjs';
import { runCli, seedBoard, withDir } from '../../fixtures/unit/cli-harness.mjs';

const PREFIX = 'pairsketch: export:';
const lines = (text) => text.split('\n').filter((line) => line.trim() !== '');

describe('export --flat: --out never overwrites the scene', () => {
  const scene = () => sceneWith([box('r1', { x: 10, y: 10, width: 100, height: 50 })], { name: 'Guarded' });

  test('the same path: exit 2, one export line, the scene is intact', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'guarded', scene());
      const before = await readFile(file, 'utf8');
      const result = await runCli(['export', '--flat', file, '--out', file]);
      assert.equal(result.code, 2, result.output);
      assert.ok(result.stderr.includes(PREFIX), result.stderr);
      assert.equal(await readFile(file, 'utf8'), before);
    });
  });

  test('a spelling of the same path (dot segments): exit 2, the scene is intact', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'guarded', scene());
      const before = await readFile(file, 'utf8');
      const result = await runCli(['export', '--flat', file, '--out', path.join(dir, '..', path.basename(dir), 'guarded.excalidraw')]);
      assert.equal(result.code, 2, result.output);
      assert.equal(await readFile(file, 'utf8'), before);
    });
  });

  test('a symbolic link to the scene: exit 2, the scene and the link are intact', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'guarded', scene());
      const link = path.join(dir, 'figure.svg');
      await symlink(file, link);
      const before = await readFile(file, 'utf8');
      const result = await runCli(['export', '--flat', file, '--out', link]);
      assert.equal(result.code, 2, result.output);
      assert.equal(await readFile(file, 'utf8'), before);
      assert.equal(await readlink(link), file);
    });
  });

  test('another path still works', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'guarded', scene());
      const out = path.join(dir, 'figure.svg');
      const result = await runCli(['export', '--flat', file, '--out', out]);
      assert.equal(result.code, 0, result.output);
      assert.ok((await readFile(out, 'utf8')).startsWith('<svg '));
    });
  });
});

describe('export --frames: no edit time, link or custom data', () => {
  const repos = [];
  afterEach(async () => {
    await Promise.all(repos.splice(0).map((repo) => repo.cleanup()));
  });

  const walk = (value, visit) => {
    visit(value);
    if (value !== null && typeof value === 'object') for (const item of Object.values(value)) walk(item, visit);
  };

  test('frames.json holds none of `updated`, `link`, `customData`, nor a millisecond timestamp', async () => {
    const repo = await makeRepo();
    repos.push(repo);
    const stamped = (id, n) => box(id, {
      index: idx(n), x: 100 * n, y: 50 * n, seed: 1234, version: 7, versionNonce: 98765,
      updated: 1_767_225_600_000 + n, link: 'https://example.invalid/page', customData: { editedAt: 1_767_225_600_123, note: 'private' },
      boundElements: [{ id: 'b', type: 'arrow' }],
    });
    await repo.commit('board.excalidraw', canonicalText(sceneWith([stamped('a', 0)], { name: 'Stamped' })), 'one');
    await repo.commit('board.excalidraw', canonicalText(sceneWith([stamped('a', 0), stamped('b', 1)], { name: 'Stamped' })), 'two');
    const out = path.join(repo.root, 'frames.json');
    const result = await runCliIn(repo.root, ['export', '--frames', path.join(repo.root, 'board.excalidraw'), '--out', out]);
    assert.equal(result.code, 0, result.output);
    const text = await readFile(out, 'utf8');
    const parsed = JSON.parse(text);
    assert.equal(parsed.frames.length, 2);
    let elements = 0;
    walk(parsed, (value) => {
      if (typeof value === 'number') assert.ok(!/^\d{13}$/.test(String(Math.trunc(Math.abs(value)))), `a timestamp-like number: ${value}`);
    });
    for (const frame of parsed.frames) {
      for (const element of frame.elements) {
        elements += 1;
        for (const key of ['updated', 'link', 'customData']) assert.ok(!(key in element), `${element.id} keeps ${key}`);
        assert.equal(element.seed, 1234);
        assert.equal(element.version, 7);
        assert.equal(element.versionNonce, 98765);
        assert.deepEqual(element.boundElements, [{ id: 'b', type: 'arrow' }]);
        assert.equal(element.width, 100);
      }
    }
    assert.equal(elements, 3);
    for (const secret of ['example.invalid', 'private', 'editedAt', '1767225600']) assert.ok(!text.includes(secret), `the output contains ${secret}`);
  });
});

describe('flat exporter: a very long text or line', () => {
  test('a text of 200 000 lines exports to an SVG, no exception', async () => {
    const body = Array.from({ length: 200_000 }, (_, n) => `l${n}`).join('\n');
    const { svg } = await flat(sceneWith([words('t', body)]));
    assert.ok(svg.startsWith('<svg ') && svg.trimEnd().endsWith('</svg>'));
    assert.ok(drawn(svg).length > 0);
  });

  test('a line of 150 000 points exports to an SVG with its box, no exception', async () => {
    const points = Array.from({ length: 150_000 }, (_, n) => [n, n % 7]);
    const { svg } = await flat(sceneWith([shape('line', 'l', { points, width: 150_000, height: 6, startBinding: null, endBinding: null })]));
    assert.ok(svg.startsWith('<svg ') && svg.trimEnd().endsWith('</svg>'));
    assert.equal(drawn(svg).length, 1);
  });
});

describe('export --flat: a warning is one line', () => {
  test('control characters in a colour, a style, an alignment, an arrowhead or an id never split or colour the output', async () => {
    const evil = 'red\nFORGED \u001b[31m';
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'evil', sceneWith([
        box('r1', { strokeColor: evil, strokeStyle: evil }),
        words('t1', 'hello', { textAlign: evil }),
        stroke('arrow', 'a\nFORGED-ID\u001b[0m', [[0, 0], [50, 50]], { endArrowhead: evil }),
      ], { name: 'Evil' }));
      const result = await runCli(['export', '--flat', file]);
      assert.equal(result.code, 0, result.output);
      assert.ok(!result.stderr.includes('\u001b'), JSON.stringify(result.stderr));
      assert.ok(!result.stderr.includes('\r'));
      const printed = lines(result.stderr);
      assert.ok(printed.length >= 4, result.stderr);
      assert.ok(printed.every((line) => line.startsWith(PREFIX)), JSON.stringify(result.stderr));
      assert.equal(printed.filter((line) => line.includes('color/unknown')).length, 1, result.stderr);
    });
  });
});

// Judge X8 (and the CLI half of X1): `pairsketch export --flat <file> [--out <file>] [--title <text>]`.
// Exit codes: 0 ok, 1 unreadable scene or refusal, 2 usage. Warnings go to stderr, never to stdout.

import assert from 'node:assert/strict';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import { loadScene } from '../../fixtures/unit/builders.mjs';
import { runCli, seedBoard, withDir } from '../../fixtures/unit/cli-harness.mjs';
import {
  box, drawn, flat, sceneWith, shape, titleOf, words,
} from '../../fixtures/export/export-kit.mjs';

const PREFIX = 'pairsketch: export:';
const clean = () => sceneWith([box('r1', { x: 100, y: 50, width: 200, height: 100 }), words('t1', 'hello', { x: 120, y: 70 })], { name: 'Clean board' });
const noisy = () => sceneWith([
  box('r1', { strokeColor: '#123456' }),
  shape('freedraw', 'scribble'),
], { name: 'Noisy board' });
const lines = (text) => text.split('\n').filter((line) => line.trim() !== '');

describe('X8 export --flat: output', () => {
  test('without --out the SVG goes to stdout, stderr stays empty, exit 0', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'clean', clean());
      const result = await runCli(['export', '--flat', file]);
      assert.equal(result.code, 0, result.output);
      assert.ok(result.stdout.startsWith('<svg '), result.stdout.slice(0, 60));
      assert.ok(result.stdout.trimEnd().endsWith('</svg>'));
      assert.equal(result.stderr, '');
      assert.equal(titleOf(result.stdout), 'Clean board');
      assert.equal(drawn(result.stdout).length, 2);
    });
  });

  test('the CLI output is what exportFlat gives for the parsed file, with and without --title', async () => {
    await withDir(async ({ dir }) => {
      const scene = clean();
      const file = await seedBoard(dir, 'clean', scene);
      const { parseScene } = await loadScene();
      const parsed = parseScene(await readFile(file, 'utf8')).scene;
      const plain = await runCli(['export', '--flat', file]);
      const titled = await runCli(['export', '--flat', file, '--title', 'Given title']);
      assert.equal(plain.stdout, (await flat(parsed, {})).svg);
      assert.equal(titled.stdout, (await flat(parsed, { title: 'Given title' })).svg);
      assert.equal(titleOf(titled.stdout), 'Given title');
    });
  });

  test('--out writes the file, prints nothing on stdout, and leaves no stray file next to it', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'clean', clean());
      const out = path.join(dir, 'figure.svg');
      const toStdout = await runCli(['export', '--flat', file]);
      const result = await runCli(['export', '--flat', file, '--out', out]);
      assert.equal(result.code, 0, result.output);
      assert.equal(result.stdout, '');
      assert.equal(await readFile(out, 'utf8'), toStdout.stdout);
      assert.deepEqual((await readdir(dir)).sort(), ['clean.excalidraw', 'figure.svg']);
    });
  });

  test('X1: two runs give byte-identical files, and --out replaces whatever was there', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'clean', clean());
      const first = path.join(dir, 'first.svg');
      const second = path.join(dir, 'second.svg');
      await writeFile(second, 'previous content that is much longer than the export would ever be '.repeat(400));
      assert.equal((await runCli(['export', '--flat', file, '--out', first])).code, 0);
      assert.equal((await runCli(['export', '--flat', file, '--out', second])).code, 0);
      const a = await readFile(first);
      const b = await readFile(second);
      assert.ok(a.length > 0);
      assert.ok(a.equals(b), 'two exports differ');
    });
  });
});

describe('X8 export --flat: warnings and failures', () => {
  test('warnings go to stderr, one prefixed line each, and never to stdout; exit stays 0', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'noisy', noisy());
      const result = await runCli(['export', '--flat', file]);
      assert.equal(result.code, 0, result.output);
      const found = lines(result.stderr);
      assert.equal(found.length, 2, result.stderr);
      for (const line of found) assert.ok(line.startsWith(PREFIX), line);
      assert.ok(found.some((line) => line.includes('color/unknown')));
      assert.ok(found.some((line) => line.includes('element/not-exported') && line.includes('scribble')));
      assert.ok(!result.stdout.includes('color/unknown') && !result.stdout.includes('not-exported'));
      assert.ok(result.stdout.startsWith('<svg '));
    });
  });

  test('with --out the warnings are still on stderr', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'noisy', noisy());
      const result = await runCli(['export', '--flat', file, '--out', path.join(dir, 'out.svg')]);
      assert.equal(result.code, 0, result.output);
      assert.equal(result.stdout, '');
      assert.ok(lines(result.stderr).every((line) => line.startsWith(PREFIX)), result.stderr);
      assert.ok(result.stderr.includes('element/not-exported'));
    });
  });

  test('an empty scene exports with a scene/empty warning', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'empty', sceneWith([], { name: 'Empty' }));
      const result = await runCli(['export', '--flat', file]);
      assert.equal(result.code, 0, result.output);
      assert.ok(result.stdout.startsWith('<svg '));
      assert.ok(result.stderr.startsWith(PREFIX) && result.stderr.includes('scene/empty'), result.stderr);
    });
  });

  test('an unreadable scene exits 1 with a prefixed diagnostic, and writes nothing', async () => {
    await withDir(async ({ dir }) => {
      const file = path.join(dir, 'garbage.excalidraw');
      await writeFile(file, 'definitely not json');
      const out = path.join(dir, 'out.svg');
      const result = await runCli(['export', '--flat', file, '--out', out]);
      assert.equal(result.code, 1, result.output);
      assert.equal(result.stdout, '');
      assert.ok(result.stderr.startsWith(PREFIX), result.stderr);
      assert.deepEqual((await readdir(dir)).sort(), ['garbage.excalidraw']);
      const bare = await runCli(['export', '--flat', file]);
      assert.equal(bare.code, 1);
      assert.equal(bare.stdout, '');
    });
  });

  test('a failed export leaves an existing --out file untouched', async () => {
    await withDir(async ({ dir }) => {
      const file = path.join(dir, 'garbage.excalidraw');
      await writeFile(file, '{ "type": "not excalidraw" }');
      const out = path.join(dir, 'out.svg');
      await writeFile(out, 'keep me');
      const result = await runCli(['export', '--flat', file, '--out', out]);
      assert.equal(result.code, 1, result.output);
      assert.ok(result.stderr.startsWith(PREFIX), result.stderr);
      assert.equal(await readFile(out, 'utf8'), 'keep me');
    });
  });

  test('a missing file exits 1', async () => {
    await withDir(async ({ dir }) => {
      const result = await runCli(['export', '--flat', path.join(dir, 'nope.excalidraw')]);
      assert.equal(result.code, 1, result.output);
      assert.equal(result.stdout, '');
      assert.ok(result.stderr.startsWith(PREFIX), result.stderr);
    });
  });

  test('an --out in a directory that does not exist exits 1 and prints no SVG', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'clean', clean());
      const result = await runCli(['export', '--flat', file, '--out', path.join(dir, 'missing', 'out.svg')]);
      assert.equal(result.code, 1, result.output);
      assert.equal(result.stdout, '');
      assert.ok(result.stderr.startsWith(PREFIX), result.stderr);
    });
  });
});

describe('X8 export --flat: usage (exit 2)', () => {
  test('no mode, or both modes, is a usage error', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'clean', clean());
      const none = await runCli(['export', file]);
      const both = await runCli(['export', '--flat', file, '--frames', file, '--out', path.join(dir, 'x.json')]);
      assert.equal(none.code, 2, none.output);
      assert.equal(both.code, 2, both.output);
      assert.equal(none.stdout, '');
      assert.equal(both.stdout, '');
    });
  });

  test('--flat without a file, an unknown option, and --title without a value are usage errors', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'clean', clean());
      assert.equal((await runCli(['export', '--flat'])).code, 2);
      assert.equal((await runCli(['export', '--flat', file, '--bogus'])).code, 2);
      assert.equal((await runCli(['export', '--flat', file, '--title'])).code, 2);
      assert.equal((await runCli(['export', '--flat', file, '--out'])).code, 2);
    });
  });
});

// Judges C2 (`new`) and C3 (`add`).
//
// The `add` option syntax is pinned here, since the specification leaves it open:
//   pairsketch add <slug> --dir <d> <rect|ellipse|diamond> [--id <id>] [--x N] [--y N]
//     [--width N] [--height N] [--label <text>]
//   pairsketch add <slug> --dir <d> text --text <t> [--id <id>] [--x N] [--y N]
//   pairsketch add <slug> --dir <d> arrow --from <id> --to <id> [--id <id>]

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  findEl, idx, loadScene, rect, sceneOf,
} from '../../fixtures/unit/builders.mjs';
import { idOf } from '../../fixtures/unit/builders.mjs';
import { readJson, readText, runCli, seedBoard, withDir } from '../../fixtures/unit/cli-harness.mjs';

const BASE_ELEMENTS = () => [
  rect('box-api', { index: idx(0), customData: { keep: 'me' } }),
  rect('box-db', { index: idx(1), x: 400 }),
];
const baseScene = (appState = { name: 'Base', pairsketchRevision: 4 }) => ({ elements: BASE_ELEMENTS(), appState });

describe('C2 new', () => {
  test('creates a canonical empty scene titled as asked', async () => {
    await withDir(async ({ dir }) => {
      const result = await runCli(['new', 'my-board', '--dir', dir, '--title', 'My Board']);
      assert.equal(result.code, 0, result.output);
      const file = `${dir}/my-board.excalidraw`;
      const text = await readText(file);
      const parsed = JSON.parse(text);
      assert.equal(text, `${JSON.stringify(parsed, null, 2)}\n`);
      assert.equal(parsed.type, 'excalidraw');
      assert.equal(parsed.source, 'pairsketch');
      assert.deepEqual(parsed.elements, []);
      assert.equal(parsed.appState['name'], 'My Board');
    });
  });

  test('exits 1 and leaves the file alone when the slug already exists', async () => {
    await withDir(async ({ dir }) => {
      assert.equal((await runCli(['new', 'taken', '--dir', dir, '--title', 'First'])).code, 0);
      const file = `${dir}/taken.excalidraw`;
      const before = await readText(file);
      const result = await runCli(['new', 'taken', '--dir', dir, '--title', 'Second']);
      assert.equal(result.code, 1, result.output);
      assert.equal(await readText(file), before);
      assert.equal(JSON.parse(before).appState['name'], 'First');
    });
  });

  test('exits 2 for an invalid slug or a missing --dir, and creates nothing', async () => {
    await withDir(async ({ dir }) => {
      for (const slug of ['Bad_Slug', '../x', 'a b', 'UPPER']) {
        assert.equal((await runCli(['new', slug, '--dir', dir])).code, 2, slug);
      }
      assert.equal((await runCli(['new', 'fine'])).code, 2);
      const { readdir } = await import('node:fs/promises');
      assert.deepEqual(await readdir(dir), []);
    });
  });
});

describe('C3 add', () => {
  const add = (dir, ...rest) => runCli(['add', 'alpha', '--dir', dir, ...rest]);

  test('a labelled rectangle is lint-clean, bound on both sides, indexed after the last element', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'alpha', baseScene());
      const result = await add(dir, 'rect', '--id', 'box-cache', '--x', '800', '--y', '0', '--label', 'DATABASE');
      assert.equal(result.code, 0, result.output);
      const { elements } = await readJson(file);
      const box = findEl(elements, 'box-cache');
      assert.ok(box && box.type === 'rectangle');
      const label = elements.find((e) => e.type === 'text' && e.containerId === 'box-cache');
      assert.ok(label, 'a text bound to the new box');
      assert.ok(box.boundElements.some((b) => idOf(b) === idOf(label) && b.type === 'text'));
      assert.equal(label.text, 'DATABASE');
      // Generation factors 0.72 (upper case) and 0.64 (lower case).
      assert.ok(label.width >= label.text.length * label.fontSize * 0.72, `label width ${label.width}`);
      assert.ok(box.width >= label.width, 'the box is at least as wide as its label');
      const lastOld = BASE_ELEMENTS()[1].index;
      for (const added of [box, label]) assert.ok(added.index > lastOld, `${idOf(added)} index ${added.index} must follow ${lastOld}`);
      const { lintScene } = await loadScene();
      assert.deepEqual(lintScene(sceneOf(elements)), []);
    });
  });

  test('a lower-case label is sized with the 0.64 factor', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'alpha', baseScene());
      assert.equal((await add(dir, 'ellipse', '--id', 'node-x', '--label', 'storage layer')).code, 0);
      const { elements } = await readJson(file);
      const label = elements.find((e) => e.type === 'text' && e.containerId === 'node-x');
      assert.ok(label.width >= 'storage layer'.length * label.fontSize * 0.64, `label width ${label.width}`);
    });
  });

  test('a free text is wide enough and lint-clean', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'alpha', baseScene());
      assert.equal((await add(dir, 'text', '--id', 'note-1', '--text', 'READ ONLY MIRROR', '--x', '10', '--y', '300')).code, 0);
      const { elements } = await readJson(file);
      const note = findEl(elements, 'note-1');
      assert.equal(note.type, 'text');
      assert.ok(note.width >= note.text.length * note.fontSize * 0.72, `width ${note.width}`);
      const { lintScene } = await loadScene();
      assert.deepEqual(lintScene(sceneOf(elements)), []);
    });
  });

  test('an arrow between two elements is bound on both sides and has delta geometry', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'alpha', baseScene());
      const result = await add(dir, 'arrow', '--id', 'arrow-api-db', '--from', 'box-api', '--to', 'box-db');
      assert.equal(result.code, 0, result.output);
      const { elements } = await readJson(file);
      const arrow = findEl(elements, 'arrow-api-db');
      assert.equal(arrow.type, 'arrow');
      assert.equal(arrow.startBinding.elementId, 'box-api');
      assert.equal(arrow.endBinding.elementId, 'box-db');
      assert.deepEqual(arrow.points[0], [0, 0]);
      for (const end of ['box-api', 'box-db']) {
        assert.ok(findEl(elements, end).boundElements.some((b) => idOf(b) === 'arrow-api-db' && b.type === 'arrow'), end);
      }
      const { lintScene } = await loadScene();
      assert.deepEqual(lintScene(sceneOf(elements)), []);
    });
  });

  test('without --id the new ids are fresh, readable and unique', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'alpha', baseScene());
      assert.equal((await add(dir, 'rect', '--label', 'One')).code, 0);
      assert.equal((await add(dir, 'rect', '--label', 'Two')).code, 0);
      const { elements } = await readJson(file);
      const ids = elements.map((e) => idOf(e));
      assert.equal(new Set(ids).size, ids.length);
      assert.ok(ids.every((id) => /^[a-z0-9][a-z0-9-]*$/.test(id)), ids.join(','));
      assert.equal(elements.length, 2 + 4);
    });
  });

  test('existing elements, unknown fields, the revision and the title are preserved byte for byte in meaning', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'alpha', baseScene());
      const result = await add(dir, 'rect', '--id', 'box-new');
      assert.equal(result.code, 0, result.output);
      const parsed = await readJson(file);
      assert.ok(findEl(parsed.elements, 'box-new'));
      assert.deepEqual(parsed.elements.slice(0, 2), BASE_ELEMENTS());
      assert.equal(parsed.appState.pairsketchRevision, 4);
      assert.equal(parsed.appState['name'], 'Base');
      const text = await readText(file);
      assert.equal(text, `${JSON.stringify(parsed, null, 2)}\n`);
    });
  });

  test('refuses an id that exists (exit 1), an unknown kind (exit 2) and an unknown slug (exit 1), changing nothing', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'alpha', baseScene());
      const before = await readText(file);
      assert.equal((await add(dir, 'rect', '--id', 'box-api')).code, 1);
      assert.equal((await add(dir, 'hexagon')).code, 2);
      assert.equal((await runCli(['add', 'ghost', '--dir', dir, 'rect'])).code, 1);
      assert.equal((await add(dir, 'arrow', '--from', 'box-api', '--to', 'nowhere')).code, 1);
      assert.equal(await readText(file), before);
    });
  });
});


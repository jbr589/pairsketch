// Judge V14: an invalid or partial file is never broadcast, never overwritten.

import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { describe, test } from 'node:test';
import { idx, rect } from '../../fixtures/unit/builders.mjs';
import { idOf } from '../../fixtures/unit/builders.mjs';
import {
  boardPath, liveIds, readBoard, readBoardJson, sceneText, sleep, subscribe, until, withServer, writeBoard,
} from '../../fixtures/unit/server-harness.mjs';

const start = () => sceneText([rect('box-a', { index: idx(0) })]);

describe('V14 invalid file', () => {
  test('a truncated file is warned about once, not broadcast, and left alone', async () => {
    await withServer({ boards: { alpha: start() } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      const broken = '{"type":"excalidraw","version":2,"elem';
      const before = env.lines.length;
      await writeFile(boardPath(env, 'alpha'), broken);
      await until(() => env.lines.length > before, { label: 'a WARN for the invalid file' });
      const scenes = await client.quiet(1500);
      assert.deepEqual(scenes, []);
      assert.equal(await readBoard(env, 'alpha'), broken);
      assert.equal(env.lines.slice(before).filter((line) => line.includes('alpha')).length, 1, 'one WARN per content');
      assert.equal(env.metrics.writes, 0);
    });
  });

  test('a client update meanwhile gets disk-invalid and the file bytes do not change', async () => {
    await withServer({ boards: { alpha: start() } }, async (env) => {
      const { client, first } = await subscribe(env, 'alpha');
      const broken = '{"type":"excalidraw","version":2,"elements":[{"id":"x"';
      await writeFile(boardPath(env, 'alpha'), broken);
      await sleep(600);
      client.send({ type: 'update', slug: 'alpha', appState: {}, elements: [...first.elements, rect('box-c', { index: idx(1) })] });
      const error = await client.waitFor((m) => m.type === 'error' && m.code === 'disk-invalid');
      assert.equal(error.code, 'disk-invalid');
      await sleep(500);
      assert.equal(await readBoard(env, 'alpha'), broken);
    });
  });

  test('once the file is valid again the disk change is broadcast and the pending update is merged and written', async () => {
    await withServer({ boards: { alpha: start() } }, async (env) => {
      const { client, first } = await subscribe(env, 'alpha');
      await writeFile(boardPath(env, 'alpha'), '{"type":"excalidraw","vers');
      await sleep(500);
      client.send({ type: 'update', slug: 'alpha', appState: {}, elements: [...first.elements, rect('box-client', { index: idx(1) })] });
      await client.waitFor((m) => m.type === 'error' && m.code === 'disk-invalid');
      const mark = client.mark();
      await writeBoard(env, 'alpha', sceneText([rect('box-a', { index: idx(0) }), rect('box-agent', { index: idx(2) })]));
      await client.waitScene((m) => m.elements.some((e) => idOf(e) === 'box-agent'), { since: mark, ms: 6000 });
      await until(async () => {
        const ids = liveIds((await readBoardJson(env, 'alpha')).elements);
        return ids.includes('box-client') && ids.includes('box-agent');
      }, { ms: 6000, label: 'both contents merged on disk' });
      assert.deepEqual(liveIds((await readBoardJson(env, 'alpha')).elements), ['box-a', 'box-agent', 'box-client']);
    });
  });

  test('a file of the wrong type is treated as invalid too', async () => {
    await withServer({ boards: { alpha: start() } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      const before = env.lines.length;
      const wrong = JSON.stringify({ type: 'not-excalidraw', version: 2, elements: [] });
      await writeFile(boardPath(env, 'alpha'), wrong);
      await until(() => env.lines.length > before, { label: 'a WARN' });
      assert.deepEqual(await client.quiet(1200), []);
      assert.equal(await readFile(boardPath(env, 'alpha'), 'utf8'), wrong);
    });
  });

  test('a vanished file gives board-missing and is never recreated', async () => {
    await withServer({ boards: { alpha: start() } }, async (env) => {
      const { client, first } = await subscribe(env, 'alpha');
      await rm(boardPath(env, 'alpha'));
      await sleep(500);
      client.send({ type: 'update', slug: 'alpha', appState: {}, elements: [...first.elements, rect('box-c', { index: idx(1) })] });
      await client.waitFor((m) => m.type === 'error' && m.code === 'board-missing');
      await sleep(500);
      await assert.rejects(readFile(boardPath(env, 'alpha')), { code: 'ENOENT' });
    });
  });
});

// Judges V11 (merge on write), V12 and V12b (implicit bump).

import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { describe, test } from 'node:test';
import { idx, rect, textEl } from '../../fixtures/unit/builders.mjs';
import { idOf } from '../../fixtures/unit/builders.mjs';
import {
  boardPath, elementOf, liveIds, readBoardJson, reconcileSim, sceneText, sleep, subscribe, until,
  withServer, writeBoard,
} from '../../fixtures/unit/server-harness.mjs';

const DISK_FILES = { f1: { id: 'f1', mimeType: 'image/png', dataURL: 'data:image/png;base64,AAAA' } };

describe('V11 merge on write', () => {
  test('a concurrent disk edit and a client update both survive; disk files and name are kept', async () => {
    const start = [rect('box-a', { index: idx(0) })];
    await withServer({ boards: { alpha: sceneText(start, { name: 'Disk Title' }, DISK_FILES) } }, async (env) => {
      const { client, first } = await subscribe(env, 'alpha');
      await writeBoard(env, 'alpha', sceneText([...start, rect('box-disk', { index: idx(1) })], { name: 'Disk Title' }, DISK_FILES));
      client.send({
        type: 'update', slug: 'alpha', appState: { name: 'Untitled-9999', viewBackgroundColor: '#eeeeee' },
        elements: [...first.elements, rect('box-client', { index: idx(1) })],
      });
      await until(async () => {
        const ids = liveIds((await readBoardJson(env, 'alpha')).elements);
        return ids.includes('box-client') && ids.includes('box-disk');
      }, { label: 'both edits on disk' });
      const written = await readBoardJson(env, 'alpha');
      assert.deepEqual(liveIds(written.elements), ['box-a', 'box-client', 'box-disk']);
      assert.equal(written.appState['name'], 'Disk Title');
      assert.equal(written.appState.viewBackgroundColor, '#eeeeee');
      assert.deepEqual(written.files, DISK_FILES);
      assert.equal(written.source, 'pairsketch');
      await client.waitScene((m) => m.elements.some((e) => idOf(e) === 'box-disk'));
    });
  });

  test('a dangling binding is pruned and a broken index is repaired in what gets written', async () => {
    const start = [rect('box-a', { index: idx(0) })];
    await withServer({ boards: { alpha: sceneText(start) } }, async (env) => {
      const { client, first } = await subscribe(env, 'alpha');
      client.send({
        type: 'update', slug: 'alpha', appState: {},
        elements: [
          ...first.elements,
          rect('box-b', { index: 'b0', boundElements: [{ id: 'ghost-label', type: 'text' }] }),
          rect('box-c', { index: idx(1) }),
        ],
      });
      await until(async () => liveIds((await readBoardJson(env, 'alpha')).elements).includes('box-b'), { label: 'write' });
      const { elements } = await readBoardJson(env, 'alpha');
      assert.ok(!(elementOf(elements, 'box-b').boundElements ?? []).some((b) => idOf(b) === 'ghost-label'));
      const keys = elements.map((e) => e.index);
      assert.equal(new Set(keys).size, keys.length);
      assert.ok(keys.every((k, i) => i === 0 || keys[i - 1] < k), `indices not sorted: ${keys.join(',')}`);
      assert.notEqual(elementOf(elements, 'box-b').index, 'b0');
    });
  });

  test('a label bound on both sides survives the merge', async () => {
    await withServer({ boards: { alpha: sceneText([]) } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      client.send({
        type: 'update', slug: 'alpha', appState: {},
        elements: [
          rect('box-api', { index: idx(0), boundElements: [{ id: 'label-api', type: 'text' }] }),
          textEl('label-api', 'API', { container: 'box-api', index: idx(1), width: 60 }),
        ],
      });
      await until(async () => liveIds((await readBoardJson(env, 'alpha')).elements).length === 2, { label: 'write' });
      const { elements } = await readBoardJson(env, 'alpha');
      assert.deepEqual(elementOf(elements, 'box-api').boundElements, [{ id: 'label-api', type: 'text' }]);
      assert.equal(elementOf(elements, 'label-api').containerId, 'box-api');
    });
  });

  test('every write is atomic: a reader never sees a partial file and no temporary file is left', async () => {
    await withServer({ boards: { alpha: sceneText([rect('box-a', { index: idx(0) })]) } }, async (env) => {
      const { client, first } = await subscribe(env, 'alpha');
      let failures = 0;
      let reads = 0;
      let running = true;
      const reader = (async () => {
        while (running) {
          try { JSON.parse(await readFile(boardPath(env, 'alpha'), 'utf8')); } catch { failures += 1; }
          reads += 1;
          await sleep(2);
        }
      })();
      const elements = [...first.elements];
      for (let n = 0; n < 10; n += 1) {
        elements.push(rect(`box-${n}`, { index: idx(n + 1) }));
        client.send({ type: 'update', slug: 'alpha', elements: [...elements], appState: {} });
        await sleep(200);
      }
      await until(async () => liveIds((await readBoardJson(env, 'alpha')).elements).length === 11, { label: 'all updates written' });
      running = false;
      await reader;
      assert.ok(reads > 20);
      assert.equal(failures, 0, 'a partial file was observed');
      assert.deepEqual(await readdir(env.dir), ['alpha.excalidraw']);
    });
  });

  test('the written file is canonical text', async () => {
    await withServer({ boards: { alpha: sceneText([]) } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      client.send({ type: 'update', slug: 'alpha', elements: [rect('box-a', { index: idx(0) })], appState: { viewBackgroundColor: '#ffffff' } });
      await until(async () => liveIds((await readBoardJson(env, 'alpha')).elements).length === 1, { label: 'write' });
      const text = await readFile(boardPath(env, 'alpha'), 'utf8');
      assert.equal(text, `${JSON.stringify(JSON.parse(text), null, 2)}\n`);
      assert.equal(JSON.parse(text).source, 'pairsketch');
    });
  });
});

describe('V12 implicit bump', () => {
  test('an element edited on disk without a version bump reaches the client with a higher version', async () => {
    const initial = [rect('box-api', { index: idx(0), version: 3, versionNonce: 7, x: 0 })];
    await withServer({ boards: { alpha: sceneText(initial) } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      await writeBoard(env, 'alpha', sceneText([{ ...initial[0], x: 250 }]));
      const remote = await client.waitScene((m) => m.source === 'remote');
      const moved = elementOf(remote.elements, 'box-api');
      assert.equal(moved.x, 250);
      assert.ok(moved.version > 3, `version ${moved.version} must exceed 3`);
      const stored = elementOf((await readBoardJson(env, 'alpha')).elements, 'box-api');
      assert.equal(stored.x, 250, 'the server never rewrote the agent file');
    });
  });
});

describe('V12b successive edits without bump', () => {
  test('20 successive edits of one element all reach a reconciling client, versions strictly increasing', async () => {
    const initial = rect('box-api', { index: idx(0), version: 3, versionNonce: 7, x: 0 });
    await withServer({ boards: { alpha: sceneText([initial]) }, pollIntervalMs: 100 }, async (env) => {
      const { client, first } = await subscribe(env, 'alpha');
      let local = reconcileSim([], first.elements);
      const versions = [elementOf(local, 'box-api').version];
      for (let n = 1; n <= 20; n += 1) {
        const mark = client.mark();
        // The agent never touches version or versionNonce: the file always says 3 / 7.
        await writeBoard(env, 'alpha', sceneText([{ ...initial, x: n * 10 + 1 }]));
        const scene = await client.waitScene((m) => elementOf(m.elements, 'box-api')?.x === n * 10 + 1, { since: mark, ms: 6000, label: `edit ${n}` });
        local = reconcileSim(local, scene.elements);
        assert.equal(elementOf(local, 'box-api').x, n * 10 + 1, `edit ${n} was lost by reconciliation`);
        versions.push(elementOf(scene.elements, 'box-api').version);
      }
      assert.ok(versions.every((v, i) => i === 0 || v > versions[i - 1]), `versions not strictly increasing: ${versions.join(',')}`);
    });
  });
});

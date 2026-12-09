// Judges V8 (showing never writes), V9 (echo), V10 (detection latency), V13 (protocol).

import assert from 'node:assert/strict';
import { readdir, utimes } from 'node:fs/promises';
import { describe, test } from 'node:test';
import { idx, rect } from '../../fixtures/unit/builders.mjs';
import { idOf } from '../../fixtures/unit/builders.mjs';
import {
  boardPath, connectWs, liveIds, readBoard, readBoardJson, sceneText, sleep, statBoard, subscribe,
  until, withServer, writeBoard,
} from '../../fixtures/unit/server-harness.mjs';

const base = () => [rect('box-api', { index: idx(0) })];
const sceneWith = (...ids) => sceneText(ids.map((id, n) => rect(id, { index: idx(n) })));

describe('V8 showing a board never rewrites it', () => {
  test('subscribing without any update leaves bytes and mtime untouched for 3 s', async () => {
    await withServer({ boards: { alpha: sceneText(base(), { name: 'Alpha' }) } }, async (env) => {
      const past = new Date('2020-01-01T00:00:00Z');
      await utimes(boardPath(env, 'alpha'), past, past);
      const bytes = await readBoard(env, 'alpha');
      const stamp = (await statBoard(env, 'alpha')).mtimeMs;
      const { client } = await subscribe(env, 'alpha');
      await sleep(3000);
      assert.equal(await readBoard(env, 'alpha'), bytes);
      assert.equal((await statBoard(env, 'alpha')).mtimeMs, stamp);
      assert.deepEqual(await readdir(env.dir), ['alpha.excalidraw']);
      assert.equal(env.metrics.writes, 0);
      client.close();
    });
  });

  test('an external write is broadcast as remote and still costs the server zero writes', async () => {
    await withServer({ boards: { alpha: sceneWith('box-api') } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      const external = sceneWith('box-api', 'box-db');
      await writeBoard(env, 'alpha', external);
      const remote = await client.waitScene((m) => m.source === 'remote' && m.elements.some((e) => idOf(e) === 'box-db'));
      assert.equal(remote.slug, 'alpha');
      await sleep(600);
      assert.equal(await readBoard(env, 'alpha'), external);
      assert.equal(env.metrics.writes, 0);
    });
  });

  test('the first scene of a subscription is marked connect', async () => {
    await withServer({ boards: { alpha: sceneWith('box-api') } }, async (env) => {
      const { first } = await subscribe(env, 'alpha');
      assert.equal(first.source, 'connect');
    });
  });
});

describe('V9 echo', () => {
  test('a write made for one client reaches the others once, never returns to its sender, and does not loop', async () => {
    await withServer({ boards: { alpha: sceneWith('box-api') } }, async (env) => {
      const { client: author, first } = await subscribe(env, 'alpha');
      const { client: viewer } = await subscribe(env, 'alpha');
      const mark = viewer.mark();
      const authorMark = author.mark();
      author.send({ type: 'update', slug: 'alpha', elements: [...first.elements, rect('box-new', { index: idx(1) })], appState: {} });
      await viewer.waitScene((m) => m.elements.some((e) => idOf(e) === 'box-new'), { since: mark });
      await sleep(1500);
      assert.equal(env.metrics.writes, 1);
      const received = viewer.messages.slice(mark).filter((m) => m.type === 'scene' && m.elements.some((e) => idOf(e) === 'box-new'));
      assert.equal(received.length, 1, 'the other client receives the change exactly once');
      assert.deepEqual(author.messages.slice(authorMark).filter((m) => m.type === 'scene'), [], 'the sender gets no echo');
    });
  });
});

describe('V10 detection', () => {
  async function measure(env, count) {
    const { client } = await subscribe(env, 'alpha');
    const latencies = [];
    const ids = ['box-api'];
    for (let n = 1; n <= count; n += 1) {
      ids.push(`box-${n}`);
      const mark = client.mark();
      const start = performance.now();
      await writeBoard(env, 'alpha', sceneWith(...ids));
      await client.waitScene((m) => m.elements.some((e) => idOf(e) === `box-${n}`), { since: mark, ms: 6000, label: `write ${n}` });
      latencies.push(performance.now() - start);
    }
    latencies.sort((a, b) => a - b);
    return latencies[Math.ceil(latencies.length * 0.95) - 1];
  }

  test('with watch, 20 successive rename writes are all seen, p95 within 1500 ms', async () => {
    await withServer({ boards: { alpha: sceneWith('box-api') }, pollIntervalMs: 1000 }, async (env) => {
      const p95 = await measure(env, 20);
      assert.ok(p95 <= 1500, `p95 ${Math.round(p95)} ms`);
    });
  });

  test('with watch false, polling alone sees 20 writes, p95 within poll interval + 1000 ms', async () => {
    await withServer({ boards: { alpha: sceneWith('box-api') }, watch: false, pollIntervalMs: 200 }, async (env) => {
      const p95 = await measure(env, 20);
      assert.ok(p95 <= 200 + 1000, `p95 ${Math.round(p95)} ms`);
    });
  });
});

describe('V13 protocol', () => {
  test('an unknown message type is warned about and ignored, the connection stays usable', async () => {
    await withServer({ boards: { alpha: sceneWith('box-api') } }, async (env) => {
      const client = await connectWs(env);
      const before = env.lines.length;
      client.send({ type: 'frobnicate', slug: 'alpha' });
      await until(() => env.lines.length > before, { label: 'a WARN line for the unknown type' });
      assert.ok(env.lines.slice(before).some((line) => /warn|frobnicate/i.test(line)));
      assert.equal(client.state.closed, null);
      client.send({ type: 'subscribe', slug: 'alpha' });
      await client.waitScene((m) => m.slug === 'alpha');
    });
  });

  test('a message that is not JSON does not drop the connection', async () => {
    await withServer({ boards: { alpha: sceneWith('box-api') } }, async (env) => {
      const client = await connectWs(env);
      client.sendRaw('this is not json');
      await sleep(300);
      assert.equal(client.state.closed, null);
      client.send({ type: 'subscribe', slug: 'alpha' });
      await client.waitScene((m) => m.slug === 'alpha');
    });
  });

  test('a scene sent to a client never carries files, on connect or after a remote write', async () => {
    const files = { f1: { id: 'f1', mimeType: 'image/png', dataURL: 'data:image/png;base64,AAAA' } };
    await withServer({ boards: { alpha: sceneText(base(), {}, files) } }, async (env) => {
      const { client, first } = await subscribe(env, 'alpha');
      assert.ok(!('files' in first));
      await writeBoard(env, 'alpha', sceneText([...base(), rect('box-db', { index: idx(1) })], {}, files));
      const remote = await client.waitScene((m) => m.source === 'remote');
      assert.ok(!('files' in remote));
      assert.deepEqual((await readBoardJson(env, 'alpha')).files, files);
    });
  });

  test('a files key inside an update is ignored: the disk files stay as they were', async () => {
    const files = { f1: { id: 'f1', mimeType: 'image/png', dataURL: 'data:image/png;base64,AAAA' } };
    await withServer({ boards: { alpha: sceneText(base(), {}, files) } }, async (env) => {
      const { client, first } = await subscribe(env, 'alpha');
      client.send({
        type: 'update', slug: 'alpha', elements: [...first.elements, rect('box-new', { index: idx(1) })], appState: {},
        files: { evil: { id: 'evil', mimeType: 'image/png', dataURL: 'data:image/png;base64,BBBB' } },
      });
      await until(async () => liveIds((await readBoardJson(env, 'alpha')).elements).includes('box-new'), { label: 'update written' });
      assert.deepEqual((await readBoardJson(env, 'alpha')).files, files);
    });
  });
});

// Judges V5 (paths), V6 (size limits), V7 (board creation).

import assert from 'node:assert/strict';
import {
  mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { idx, rect } from '../../fixtures/unit/builders.mjs';
import {
  boardPath, boardsOf, connectWs, dirEntries, getJson, postJson, readBoard, readBoardJson, sceneText,
  sleep, statBoard, subscribe, withServer,
} from '../../fixtures/unit/server-harness.mjs';

const seed = (extra = {}) => ({ alpha: sceneText([rect('box-api', { index: idx(0) })]), ...extra });
const origin = (env) => `http://127.0.0.1:${env.port}`;

describe('V5 paths', () => {
  for (const slug of ['../x', 'a/b', 'A', 'x.y', 'a'.repeat(65), '', '-lead', '..']) {
    test(`subscribe to slug ${JSON.stringify(slug.length > 20 ? `${slug.slice(0, 8)}...(${slug.length})` : slug)} gives error bad-slug`, async () => {
      await withServer({ boards: seed() }, async (env) => {
        const client = await connectWs(env);
        client.send({ type: 'subscribe', slug });
        const error = await client.waitFor((m) => m.type === 'error');
        assert.equal(error.code, 'bad-slug');
        assert.deepEqual(client.scenes(), []);
      });
    });
  }

  test('a slug that is valid but has no file gives not-found', async () => {
    await withServer({ boards: seed() }, async (env) => {
      const client = await connectWs(env);
      client.send({ type: 'subscribe', slug: 'nothing-here' });
      assert.equal((await client.waitFor((m) => m.type === 'error')).code, 'not-found');
    });
  });

  test('a file whose name is outside the slug form is absent from the list and warned about once', async () => {
    await withServer({ boards: seed({}) }, async (env) => {
      await writeFile(path.join(env.dir, 'Bad Name.excalidraw'), sceneText([]));
      const first = await getJson(env, '/api/boards');
      await sleep(500);
      const second = await getJson(env, '/api/boards');
      for (const listing of [first, second]) {
        assert.deepEqual(boardsOf(listing.json).map((b) => b.slug), ['alpha']);
      }
      assert.equal(env.lines.filter((line) => line.includes('Bad Name.excalidraw')).length, 1);
    });
  });

  test('a symlinked board file pointing outside the root is refused for reading', async () => {
    await withServer({ boards: seed() }, async (env) => {
      const outside = await mkdtemp(path.join(os.tmpdir(), 'pairsketch-outside-'));
      try {
        const target = path.join(outside, 'secret.excalidraw');
        await writeFile(target, sceneText([rect('box-secret', { index: idx(0) })]));
        await symlink(target, boardPath(env, 'sneaky'));
        await mkdir(path.join(outside, 'folder'));
        await symlink(path.join(outside, 'folder'), boardPath(env, 'folderlink'));
        for (const slug of ['sneaky', 'folderlink']) {
          const client = await connectWs(env);
          client.send({ type: 'subscribe', slug });
          await client.waitFor((m) => m.type === 'error');
          assert.deepEqual(client.scenes(), [], slug);
        }
        const listing = boardsOf((await getJson(env, '/api/boards')).json).map((b) => b.slug);
        assert.ok(!listing.includes('sneaky'));
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    });
  });

  test('a board swapped for a symlink after subscribing is never written through', async () => {
    await withServer({ boards: seed() }, async (env) => {
      const outside = await mkdtemp(path.join(os.tmpdir(), 'pairsketch-outside-'));
      try {
        const target = path.join(outside, 'victim.excalidraw');
        const original = sceneText([rect('box-victim', { index: idx(0) })]);
        await writeFile(target, original);
        const { client, first } = await subscribe(env, 'alpha');
        await unlink(boardPath(env, 'alpha'));
        await symlink(target, boardPath(env, 'alpha'));
        client.send({ type: 'update', slug: 'alpha', elements: [...first.elements, rect('box-new', { index: idx(1) })], appState: {} });
        await sleep(1200);
        assert.equal(await readFile(target, 'utf8'), original, 'the file behind the link must stay untouched');
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    });
  });
});

describe('V6 size limits', () => {
  test('a WebSocket frame over 4 MiB closes the socket with 1009 and writes nothing', async () => {
    await withServer({ boards: seed() }, async (env) => {
      const before = await readBoard(env, 'alpha');
      const { client } = await subscribe(env, 'alpha');
      client.sendRaw(JSON.stringify({ type: 'update', slug: 'alpha', elements: [], appState: {}, pad: 'x'.repeat(4.5 * 1024 * 1024) }));
      assert.equal((await client.waitClosed(8000)).code, 1009);
      await sleep(400);
      assert.equal(await readBoard(env, 'alpha'), before);
      assert.equal(env.metrics.writes, 0);
    });
  });

  test('an HTTP body over 16 KiB gets 413 and creates nothing; a small one passes', async () => {
    await withServer({ boards: seed() }, async (env) => {
      const big = await postJson(env, '/api/boards', { slug: 'huge', title: 'x'.repeat(17 * 1024) }, { origin: origin(env) });
      assert.equal(big.status, 413);
      assert.ok(!(await dirEntries(env)).includes('huge.excalidraw'));
      const small = await postJson(env, '/api/boards', { slug: 'small', title: 'ok' }, { origin: origin(env) });
      assert.ok([200, 201].includes(small.status));
    });
  });
});

describe('V7 POST /api/boards', () => {
  test('creates a canonical empty board titled as asked, then 409 when the slug exists', async () => {
    await withServer({ boards: seed() }, async (env) => {
      const created = await postJson(env, '/api/boards', { slug: 'new-board', title: 'My Board' }, { origin: origin(env) });
      assert.ok([200, 201].includes(created.status), `status ${created.status}`);
      const text = await readBoard(env, 'new-board');
      const parsed = JSON.parse(text);
      assert.equal(text, `${JSON.stringify(parsed, null, 2)}\n`);
      assert.equal(parsed.type, 'excalidraw');
      assert.equal(parsed.source, 'pairsketch');
      assert.deepEqual(parsed.elements, []);
      assert.equal(parsed.appState['name'], 'My Board');
      const stamp = (await statBoard(env, 'new-board')).mtimeMs;
      const again = await postJson(env, '/api/boards', { slug: 'new-board', title: 'Other' }, { origin: origin(env) });
      assert.equal(again.status, 409);
      assert.equal((await readBoardJson(env, 'new-board')).appState['name'], 'My Board');
      assert.equal((await statBoard(env, 'new-board')).mtimeMs, stamp);
    });
  });

  test('an invalid slug or a body that is not JSON is a client error and creates nothing', async () => {
    await withServer({ boards: seed() }, async (env) => {
      for (const payload of [{ slug: '../x', title: 't' }, { slug: 'A', title: 't' }, { slug: 'a b', title: 't' }, {}]) {
        const response = await postJson(env, '/api/boards', payload, { origin: origin(env) });
        assert.ok(response.status >= 400 && response.status < 500, `${JSON.stringify(payload)} -> ${response.status}`);
      }
      const garbage = await postJson(env, '/api/boards', null, { origin: origin(env), rawBody: '{not json' });
      assert.ok(garbage.status >= 400 && garbage.status < 500);
      assert.deepEqual(await dirEntries(env), ['alpha.excalidraw']);
    });
  });

  test('the new board shows up in GET /api/boards with its title', async () => {
    await withServer({ boards: seed() }, async (env) => {
      await postJson(env, '/api/boards', { slug: 'listed', title: 'Listed Board' }, { origin: origin(env) });
      const entries = boardsOf((await getJson(env, '/api/boards')).json);
      const found = entries.find((b) => b.slug === 'listed');
      assert.ok(found, 'created board must be listed');
      assert.equal(found.title, 'Listed Board');
    });
  });

  test('GET /api/boards uses the title stored under the name key of appState, falling back to something for untitled boards', async () => {
    await withServer({ boards: { titled: sceneText([], { name: 'A Fine Title' }), plain: sceneText([]) } }, async (env) => {
      const entries = boardsOf((await getJson(env, '/api/boards')).json);
      assert.equal(entries.find((b) => b.slug === 'titled').title, 'A Fine Title');
      assert.ok(entries.find((b) => b.slug === 'plain'));
    });
  });
});


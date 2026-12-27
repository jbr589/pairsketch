// The way from `pairsketch mcp` to the tabs, on the server: the file is read first, every tab is
// asked, the first good answer is used, and the route of the picture has the guards of `/api/*`.

import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { describe, test } from 'node:test';
import { MAX_VIEW_BYTES } from '../../../src/scene/images.mjs';
import { parseViewHeader, parseViewRoute } from '../../../src/server/guards.mjs';
import { idsOf, idx, rect, textEl } from '../../fixtures/unit/builders.mjs';
import { JPEG, pngOfSize } from '../../fixtures/unit/pictures.mjs';
import {
  boardPath, readBoard, sceneText, sleep, statBoard, subscribe, TOKEN, until, writeBoard,
} from '../../fixtures/unit/server-harness.mjs';
import {
  askSocket, nextView, PICTURE, postPicture, SAID, viewHeader, withViews,
} from '../../fixtures/unit/view-kit.mjs';

const box = (id, n, over = {}) => rect(id, { index: idx(n), ...over });
const image = (id, n, fileId) => box(id, n, { type: 'image', fileId, status: 'saved', scale: [1, 1] });
const boards = { alpha: sceneText([box('box-a', 0), box('box-b', 1)]) };
const VIEW = { x: SAID.x, y: SAID.y, scale: SAID.scale, width: 40, height: 30, png: PICTURE.toString('base64'), missing: [], missingCount: 0 };
/** Neither the watcher nor the polling sees a change. */
const BLIND = { watch: false, pollIntervalMs: 60_000 };

describe('asking for a picture', () => {
  test('the tab gets one message, with an id of its own each time, and its picture comes back', async () => {
    await withViews({ boards }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      const answers = [env.ask('alpha'), env.ask('alpha', ['box-b'])];
      await until(() => client.messages.filter((message) => message.type === 'view').length === 2, { label: 'two requests' });
      const asked = client.messages.filter((message) => message.type === 'view');
      const [whole, part] = [asked.find((message) => !('around' in message)), asked.find((message) => 'around' in message)];
      assert.deepEqual(whole, { type: 'view', slug: 'alpha', id: whole.id });
      assert.deepEqual(part, { type: 'view', slug: 'alpha', id: part.id, around: ['box-b'] });
      assert.match(whole.id, /^[A-Za-z0-9_-]{22}$/);
      assert.notEqual(whole.id, part.id);
      const answer = await postPicture(env, part.id, { said: { ...SAID, x: 7 } });
      assert.equal(answer.status, 200);
      assert.equal((await postPicture(env, whole.id)).status, 200);
      assert.deepEqual(await answers[0], { view: VIEW });
      assert.deepEqual(await answers[1], { view: { ...VIEW, x: 7 } });
    });
  });

  test('a change of the file goes to the tab before the request, when neither the watcher nor the polling saw it', async () => {
    await withViews({ boards, ...BLIND }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      await writeBoard(env, 'alpha', sceneText([box('box-a', 0), box('box-b', 1), box('box-new', 2)]));
      const text = await readBoard(env, 'alpha');
      const before = await statBoard(env, 'alpha');
      const mark = client.mark();
      const answer = env.ask('alpha', ['box-new']);
      const { id } = await nextView(client);
      const [scene, view] = client.messages.slice(mark);
      assert.deepEqual([scene.type, view.type], ['scene', 'view']);
      assert.deepEqual(idsOf(scene.elements), ['box-a', 'box-b', 'box-new']);
      await postPicture(env, id);
      assert.deepEqual(await answer, { view: VIEW });
      assert.equal(await readBoard(env, 'alpha'), text);
      assert.equal((await statBoard(env, 'alpha')).mtimeMs, before.mtimeMs, 'nothing was written');
      assert.equal(env.metrics.writes, 0);
    });
  });

  test('while a tab draws, the edits of the board go on', async () => {
    await withViews({ boards }, async (env) => {
      const { client, first } = await subscribe(env, 'alpha');
      const answer = env.ask('alpha');
      const { id } = await nextView(client);
      client.send({ type: 'update', slug: 'alpha', appState: {}, elements: [{ ...first.elements[0], x: 500, version: 2 }], seq: 1 });
      await client.waitFor((message) => message.type === 'saved', { label: 'the edit in the file' });
      await postPicture(env, id);
      assert.deepEqual(await answer, { view: VIEW });
    });
  });

  test('images without their picture are named with their fileId, and only images of the board', async () => {
    const elements = [box('box-a', 0), image('shot', 1, 'shot.png'), image('bare', 2, null)];
    await withViews({ boards: { alpha: sceneText(elements) } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      const answer = env.ask('alpha');
      const { id } = await nextView(client);
      await postPicture(env, id, { said: { ...SAID, missing: ['shot', 'box-a', 'bare', 'invented'], missingCount: 9 } });
      const { view } = await answer;
      assert.deepEqual(view.missing, [{ id: 'shot', fileId: 'shot.png' }, { id: 'bare', fileId: null }]);
      assert.equal(view.missingCount, 9);
    });
  });
});

describe('several tabs', () => {
  test('all are asked; one that cannot draw does not end the wait; the first good answer is used, the next one gets 404', async () => {
    await withViews({ boards }, async (env) => {
      const tabs = [await subscribe(env, 'alpha'), await subscribe(env, 'alpha'), await subscribe(env, 'alpha')].map(({ client }) => client);
      const answer = env.ask('alpha');
      const ids = await Promise.all(tabs.map(async (tab) => (await nextView(tab)).id));
      assert.equal(new Set(ids).size, 1);
      tabs[0].send({ type: 'view-failed', id: ids[0] });
      await sleep(100);
      assert.equal((await postPicture(env, ids[1], { said: { ...SAID, x: 1 } })).status, 200);
      assert.equal((await postPicture(env, ids[2], { said: { ...SAID, x: 2 } })).status, 404);
      assert.equal((await answer).view.x, 1);
    });
  });

  test('two pictures that arrive together: one is used, the other gets 404', async () => {
    await withViews({ boards }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      const answer = env.ask('alpha');
      const { id } = await nextView(client);
      const posts = await Promise.all([1, 2].map(async (x) => ({ x, status: (await postPicture(env, id, { said: { ...SAID, x }, bytes: pngOfSize(MAX_VIEW_BYTES) })).status })));
      assert.deepEqual(posts.map(({ status }) => status).sort(), [200, 404]);
      assert.equal((await answer).view.x, posts.find(({ status }) => status === 200).x);
    });
  });

  test('when every tab has said that it cannot, or is gone, the wait ends at once', async () => {
    await withViews({ boards }, async (env) => {
      const [one, two] = [(await subscribe(env, 'alpha')).client, (await subscribe(env, 'alpha')).client];
      const failed = env.ask('alpha');
      const { id } = await nextView(one);
      await nextView(two);
      one.send({ type: 'view-failed', id });
      two.terminate();
      assert.deepEqual(await failed, { refusal: 'failed' });
      assert.equal((await postPicture(env, id)).status, 404);
      const mark = one.mark();
      const left = env.ask('alpha');
      await nextView(one, mark);
      one.terminate();
      assert.deepEqual(await left, { refusal: 'no-tab' });
    });
  });

  test('a tab that was not asked cannot end the wait', async () => {
    await withViews({ boards: { ...boards, beta: sceneText([box('b', 0)]) } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      const { client: other } = await subscribe(env, 'beta');
      const answer = env.ask('alpha');
      const { id } = await nextView(client);
      other.send({ type: 'view-failed', id });
      client.send({ type: 'view-failed', id: 'unknown' });
      client.send({ type: 'view-failed' });
      await sleep(200);
      assert.deepEqual(other.messages.filter((message) => message.type === 'view'), []);
      assert.equal((await postPicture(env, id)).status, 200);
      assert.deepEqual(await answer, { view: VIEW });
      const mark = client.mark();
      const again = env.ask('alpha');
      other.send({ type: 'view-failed', id: (await nextView(client, mark)).id });
      await sleep(200);
      client.terminate();
      assert.deepEqual(await again, { refusal: 'no-tab' }, 'the word of a tab that was not asked counts for nothing');
    });
  });
});

describe('when no picture can come', () => {
  test('no tab: never opened, or closed since; the file is judged all the same', async () => {
    await withViews({ boards }, async (env) => {
      assert.deepEqual(await env.ask('alpha'), { refusal: 'no-tab' });
      const { client } = await subscribe(env, 'alpha');
      client.close();
      await client.waitClosed();
      assert.deepEqual(await env.ask('alpha'), { refusal: 'no-tab' });
      assert.deepEqual(await env.ask('nowhere'), { refusal: 'missing' });
      assert.deepEqual(await env.ask('../alpha'), { refusal: 'missing' });
      await writeFile(boardPath(env, 'alpha'), '{"type":');
      assert.deepEqual(await env.ask('alpha'), { refusal: 'invalid' });
    });
  });

  test('a board open in a tab whose file is gone, or is not a scene: no tab is asked', async () => {
    await withViews({ boards }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      await writeFile(boardPath(env, 'alpha'), '{"type":');
      assert.deepEqual(await env.ask('alpha'), { refusal: 'invalid' });
      await rm(boardPath(env, 'alpha'));
      assert.deepEqual(await env.ask('alpha'), { refusal: 'missing' });
      assert.deepEqual(client.messages.filter((message) => message.type === 'view'), []);
    });
  });

  test('an empty board: no element, only deleted ones, or only an iframe', async () => {
    const empty = { none: [], gone: [box('a', 0, { isDeleted: true })], frame: [box('f', 0, { type: 'iframe' })] };
    await withViews({ boards: Object.fromEntries(Object.entries(empty).map(([slug, elements]) => [slug, sceneText(elements)])) }, async (env) => {
      for (const slug of Object.keys(empty)) {
        await subscribe(env, slug);
        assert.deepEqual(await env.ask(slug), { refusal: 'empty' }, slug);
      }
    });
  });

  test('ids that are not live elements are named, a deleted one and an iframe too', async () => {
    const elements = [box('box-a', 0), box('gone', 1, { isDeleted: true }), box('frame', 2, { type: 'iframe' }), textEl('note', 'x', { index: idx(3) })];
    await withViews({ boards: { alpha: sceneText(elements) } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      assert.deepEqual(await env.ask('alpha', ['box-a', 'gone', 'nope', 'frame', 'note']), { refusal: 'unknown-ids', ids: ['gone', 'nope', 'frame'] });
      assert.deepEqual(client.messages.filter((message) => message.type === 'view'), []);
    });
  });

  test('a tab that never answers: 15 seconds, then a late answer gets 404', async () => {
    await withViews({ boards }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      const start = performance.now();
      const answer = env.ask('alpha');
      const { id } = await nextView(client);
      assert.deepEqual(await answer, { refusal: 'no-answer' });
      const took = performance.now() - start;
      assert.ok(took >= 14_900 && took < 16_500, `${took} ms`);
      assert.equal((await postPicture(env, id)).status, 404);
    });
  });

  test('a server that stops, or an agent that no longer waits, ends the wait', async () => {
    await withViews({ boards }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      const given = new AbortController();
      const dropped = env.ask('alpha', undefined, { signal: given.signal });
      const { id } = await nextView(client);
      given.abort();
      assert.equal(await dropped, undefined);
      // No bytes: 415 while the picture is awaited, so that this question does not answer it.
      await until(async () => (await postPicture(env, id, { bytes: Buffer.alloc(0) })).status === 404, { label: 'the end of the wait' });
      const mark = client.mark();
      const stopped = askSocket(env.socketPath, { slug: 'alpha' });
      await nextView(client, mark);
      const start = performance.now();
      await env.server.close();
      const outcome = await stopped;
      assert.ok(outcome.error === 'ECONNRESET' || outcome.json?.refusal === 'stopped', JSON.stringify(outcome));
      assert.ok(performance.now() - start < 2000);
      await env.server.listen();
    });
  });
});

describe('the socket takes one request', () => {
  test('POST /view with a slug and a list of texts, and nothing else', async () => {
    await withViews({ boards }, async (env) => {
      assert.equal((await askSocket(env.socketPath, { slug: 'alpha' }, { target: '/api/boards' })).status, 404);
      assert.equal((await askSocket(env.socketPath, '', { method: 'GET' })).status, 404);
      for (const payload of ['', 'x', 'null', '[]', {}, { slug: 1 }, { slug: 'alpha', around: 'box-a' }, { slug: 'alpha', around: [1] }, { slug: 'a'.repeat(1024 * 1024) }]) {
        assert.equal((await askSocket(env.socketPath, payload)).status, 400, JSON.stringify(payload).slice(0, 60));
      }
    });
  });
});

describe('POST /api/views/<id>: the guards', () => {
  /** A server with a token, a tab that was asked, and the id it was given. */
  const withAsked = (fn) => withViews({ boards, token: TOKEN }, async (env) => {
    const { client } = await subscribe(env, 'alpha', { token: TOKEN });
    const answer = env.ask('alpha');
    const { id } = await nextView(client);
    await fn(env, id);
    // Whatever was refused changed nothing: the picture is still awaited.
    assert.equal((await postPicture(env, id, { token: TOKEN })).status, 200);
    assert.deepEqual(await answer, { view: VIEW });
  });

  test('Host, then Origin, then the token, each before the next and before the id', async () => {
    await withAsked(async (env, id) => {
      const host = `evil.example:${env.port}`;
      const origin = 'http://evil.example';
      for (const known of [id, 'unknown']) {
        assert.equal((await postPicture(env, known, { host, origin })).status, 421);
        assert.equal((await postPicture(env, known, { host, token: TOKEN })).status, 421);
        assert.equal((await postPicture(env, known, { origin })).status, 403);
        assert.equal((await postPicture(env, known, { origin, token: TOKEN })).status, 403);
        assert.equal((await postPicture(env, known, { origin: null, token: TOKEN })).status, 403);
        assert.equal((await postPicture(env, known)).status, 401);
        assert.equal((await postPicture(env, known, { token: `${TOKEN}x` })).status, 401);
      }
    });
  });

  test('another method gets 405, with the one that exists', async () => {
    await withAsked(async (env, id) => {
      for (const method of ['GET', 'PUT', 'DELETE']) {
        const answer = await postPicture(env, id, { method, token: TOKEN });
        assert.equal(answer.status, 405, method);
        assert.equal(answer.headers.allow, 'POST');
      }
    });
  });

  test('an unknown id gets 404, whatever comes with it, and a used one too', async () => {
    await withAsked(async (env, id) => {
      assert.equal((await postPicture(env, `${id}x`, { token: TOKEN })).status, 404);
      assert.equal((await postPicture(env, 'unknown', { token: TOKEN, bytes: pngOfSize(MAX_VIEW_BYTES + 1), header: null })).status, 404);
      assert.equal((await postPicture(env, '', { token: TOKEN })).status, 404);
      assert.equal((await postPicture(env, `${id}/x`, { token: TOKEN })).status, 404);
    });
    await withViews({ boards }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      const answer = env.ask('alpha');
      const { id } = await nextView(client);
      await postPicture(env, id);
      await answer;
      assert.equal((await postPicture(env, id)).status, 404);
    });
  });

  test('above 3 MiB: 413; exactly 3 MiB is taken', async () => {
    await withAsked(async (env, id) => {
      assert.equal((await postPicture(env, id, { token: TOKEN, bytes: pngOfSize(MAX_VIEW_BYTES + 1) })).status, 413);
    });
    await withViews({ boards }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      const answer = env.ask('alpha');
      const { id } = await nextView(client);
      const bytes = pngOfSize(3 * 1024 * 1024);
      assert.equal((await postPicture(env, id, { bytes })).status, 200);
      assert.equal((await answer).view.png, bytes.toString('base64'));
    });
  });

  test('bytes that are not a whole PNG: 415', async () => {
    await withAsked(async (env, id) => {
      for (const bytes of [Buffer.alloc(0), Buffer.from('not a picture'), JPEG, PICTURE.subarray(0, PICTURE.length - 1)]) {
        assert.equal((await postPicture(env, id, { token: TOKEN, bytes })).status, 415);
      }
    });
  });

  test('a header that does not say where the picture is: 400', async () => {
    await withAsked(async (env, id) => {
      for (const header of [null, 'x', '%', viewHeader(null), viewHeader({ ...SAID, scale: 0 })]) {
        assert.equal((await postPicture(env, id, { token: TOKEN, header })).status, 400, String(header));
      }
    });
  });

  test('the header and the path, each in one form', () => {
    assert.deepEqual(parseViewHeader(viewHeader({ ...SAID, missing: ['é "x"'], missingCount: 3, more: 1 })), { ...SAID, missing: ['é "x"'], missingCount: 3 });
    for (const wrong of [{ x: null }, { y: '1' }, { scale: -1 }, { scale: null }, { missing: 'a' }, { missing: [1], missingCount: 1 }, { missing: ['a', 'b'], missingCount: 1 }, { missingCount: 0.5 }]) {
      assert.equal(parseViewHeader(viewHeader({ ...SAID, ...wrong })), null, JSON.stringify(wrong));
    }
    assert.equal(parseViewHeader(encodeURIComponent('{"x":1e999,"y":0,"scale":1,"missing":[],"missingCount":0}')), null);
    assert.equal(parseViewHeader(undefined), null);
    assert.equal(parseViewRoute('/api/views/aB-_9'), 'aB-_9');
    for (const other of ['/api/views', '/api/views/', '/api/views/a/b', '/api/views/a%20b', '/x/api/views/a']) assert.equal(parseViewRoute(other), null, other);
  });
});

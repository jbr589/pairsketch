// The pictures of a board on the server: the two routes and their guards, the folder, the place of
// a late element in the stack, and what a stale copy leaves out.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, utimes, writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { imagesFolderOf, parseImageRoute } from '../../../src/server/guards.mjs';
import { createHub } from '../../../src/server/hub.mjs';
import { idsOf, idx, rect } from '../../fixtures/unit/builders.mjs';
import { runCli } from '../../fixtures/unit/cli-harness.mjs';
import {
  BLUE, fileEntry, gif, JPEG, png, pngOfSize, RED, SVG, WEBP,
} from '../../fixtures/unit/pictures.mjs';
import {
  boardPath, postJson, rawHttp, readBoard, readBoardJson, sceneText, sleep, statBoard, subscribe, TOKEN, until, withServer, writeBoard,
} from '../../fixtures/unit/server-harness.mjs';

const MIB = 1024 * 1024;
const red = png(40, 30, RED);
const blue = png(40, 30, BLUE);
const image = (id, n, fileId, over = {}) => rect(id, { type: 'image', index: idx(n), fileId, status: 'saved', scale: [1, 1], ...over });
const box = (id, n, over = {}) => rect(id, { index: idx(n), ...over });

const folder = (env, slug = 'alpha') => path.join(env.dir, `${slug}.images`);
const names = (env, slug) => readdir(folder(env, slug)).then((list) => list.sort(), () => null);
const target = (name, slug = 'alpha') => `/api/boards/${slug}/images/${name}`;
const post = (env, name, body, { slug, origin = `http://127.0.0.1:${env.port}`, token, ...rest } = {}) => rawHttp(env.port, {
  method: 'POST',
  target: target(name, slug),
  headers: { ...(origin === null ? {} : { Origin: origin }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body,
  ...rest,
});
const get = (env, name, { slug, token, ...rest } = {}) => rawHttp(env.port, {
  target: target(name, slug), headers: token ? { Authorization: `Bearer ${token}` } : {}, ...rest,
});
const put = async (env, name, bytes) => {
  await mkdir(folder(env), { recursive: true });
  await writeFile(path.join(folder(env), name), bytes);
};
const boards = { alpha: sceneText([box('box-api', 0)]) };

describe('D6 guards of the picture routes', () => {
  test('a foreign Host gets 421, for a read and for a write, before the token', async () => {
    await withServer({ boards, token: TOKEN }, async (env) => {
      await put(env, 'shot.png', red);
      const host = `evil.example:${env.port}`;
      assert.equal((await get(env, 'shot.png', { host, token: TOKEN })).status, 421);
      assert.equal((await post(env, 'new.png', red, { host, token: TOKEN })).status, 421);
      assert.equal((await post(env, 'new.png', red, { host, origin: 'http://evil.example' })).status, 421);
      assert.deepEqual(await names(env), ['shot.png']);
    });
  });

  test('a write with a foreign or absent Origin gets 403, before the token, and stores nothing; a read needs none', async () => {
    await withServer({ boards, token: TOKEN }, async (env) => {
      for (const origin of ['http://evil.example', `http://127.0.0.1:${env.port + 1}`, 'null', null]) {
        assert.equal((await post(env, 'new.png', red, { origin, token: TOKEN })).status, 403, String(origin));
        assert.equal((await post(env, 'new.png', red, { origin })).status, 403, String(origin));
      }
      assert.equal(await names(env), null);
      await put(env, 'shot.png', red);
      assert.equal((await get(env, 'shot.png', { token: TOKEN })).status, 200);
    });
  });

  test('without the token, or with a wrong one: 401 before the name, the bytes and the board are looked at', async () => {
    await withServer({ boards, token: TOKEN }, async (env) => {
      await put(env, 'shot.png', red);
      for (const token of [undefined, `${TOKEN}x`]) {
        assert.equal((await get(env, 'shot.png', { token })).status, 401);
        assert.equal((await get(env, 'missing.png', { token, slug: 'nowhere' })).status, 401);
        assert.equal((await post(env, 'new.png', red, { token })).status, 401);
        assert.equal((await post(env, 'BAD', Buffer.from('x'), { token, slug: 'nowhere' })).status, 401);
      }
      assert.deepEqual(await names(env), ['shot.png']);
    });
  });

  test('the request is judged before the disk: a deleted directory changes no answer but the last', async () => {
    await withServer({ boards, token: TOKEN }, async (env) => {
      await rm(env.dir, { recursive: true, force: true });
      assert.equal((await post(env, 'a.png', red, { token: TOKEN, host: 'evil.example' })).status, 421);
      assert.equal((await post(env, 'a.png', red, { token: TOKEN, origin: 'http://evil.example' })).status, 403);
      assert.equal((await post(env, 'a.png', red)).status, 401);
      assert.equal((await post(env, 'a.svg', red, { token: TOKEN })).status, 400);
      assert.equal((await post(env, 'a.png', pngOfSize(4 * MIB + 1), { token: TOKEN })).status, 413);
      assert.equal((await post(env, 'a.png', JPEG, { token: TOKEN })).status, 415);
      assert.equal((await post(env, 'a.png', red, { token: TOKEN })).status, 404);
      assert.equal((await get(env, 'a.png', { token: TOKEN })).status, 404);
    });
  });

  test('another method gets 405 with the two that exist', async () => {
    await withServer({ boards }, async (env) => {
      await put(env, 'shot.png', red);
      for (const method of ['PUT', 'DELETE', 'PATCH']) {
        const answer = await post(env, 'shot.png', undefined, { method });
        assert.equal(answer.status, 405, method);
        assert.equal(answer.headers.allow, 'GET, POST');
      }
      assert.deepEqual(await names(env), ['shot.png']);
    });
  });

  test('the raw path names one board and one picture, and nothing else', () => {
    assert.deepEqual(parseImageRoute('/api/boards/alpha/images/a.png'), { slug: 'alpha', id: 'a.png' });
    assert.deepEqual(parseImageRoute('/api/boards/alpha/images/a%2Fb%20%C3%A9'), { slug: 'alpha', id: 'a/b é' });
    assert.deepEqual(parseImageRoute('/api/boards/alpha/images/%E9'), { slug: 'alpha', id: '' });
    for (const other of ['/api/boards', '/api/boards/alpha', '/api/boards/alpha/images', '/api/boards/alpha/images/a/b.png', '/api/boards/a/b/images/c.png', '/x/api/boards/alpha/images/a.png']) {
      assert.equal(parseImageRoute(other), null, other);
    }
    assert.equal(imagesFolderOf('/boards/alpha.excalidraw'), '/boards/alpha.images');
  });
});

describe('D6 POST', () => {
  test('201 creates the folder and the file with the raw bytes, for the four types', async () => {
    await withServer({ boards }, async (env) => {
      const before = await readBoard(env, 'alpha');
      const pictures = { 'a.png': red, 'b.jpg': JPEG, 'b2.jpeg': JPEG, 'c.webp': WEBP, 'd.gif': gif(8, 8, [RED]) };
      for (const [name, bytes] of Object.entries(pictures)) {
        assert.equal((await post(env, name, bytes)).status, 201, name);
        assert.deepEqual(await readFile(path.join(folder(env), name)), bytes);
      }
      assert.deepEqual(await names(env), Object.keys(pictures).sort(), 'no temporary file is left');
      assert.equal(await readBoard(env, 'alpha'), before, 'the drawing is untouched');
      assert.ok((await stat(folder(env))).isDirectory());
    });
  });

  test('200 for the same bytes, and the file counts as changed then', async () => {
    await withServer({ boards }, async (env) => {
      await put(env, 'shot.png', red);
      await utimes(path.join(folder(env), 'shot.png'), 1000, 1000);
      assert.equal((await post(env, 'shot.png', red)).status, 200);
      const { mtimeMs } = await stat(path.join(folder(env), 'shot.png'));
      assert.ok(Math.abs(Date.now() - mtimeMs) < 60_000, String(mtimeMs));
    });
  });

  test('409 when anything else has the name, which is left as it is', async () => {
    const inside = { 'inner.png': fileEntry('inner.png', 'image/png', blue), 'odd.png': { id: 'odd.png', mimeType: 'image/png', dataURL: 'data:,x' } };
    await withServer({ boards: { alpha: sceneText([box('box-api', 0)], {}, inside) } }, async (env) => {
      const outside = path.join(env.root, 'outside.png');
      await writeFile(outside, red);
      await put(env, 'other.png', blue);
      await mkdir(path.join(folder(env), 'folder.png'));
      await symlink(outside, path.join(folder(env), 'link.png'));
      await symlink(path.join(env.root, 'nothing'), path.join(folder(env), 'dangling.png'));
      execFileSync('mkfifo', [path.join(folder(env), 'pipe.png')]);
      const before = await names(env);
      for (const name of ['other.png', 'folder.png', 'link.png', 'dangling.png', 'pipe.png', 'inner.png', 'odd.png']) {
        assert.equal((await post(env, name, red)).status, 409, name);
      }
      assert.deepEqual(await names(env), before);
      assert.deepEqual(await readFile(path.join(folder(env), 'other.png')), blue);
      assert.deepEqual(await readFile(outside), red);
      await assert.rejects(stat(path.join(env.root, 'nothing')), { code: 'ENOENT' });
    });
  });

  test('a picture of `files` with the same bytes does not take the name; it is judged on the present file', async () => {
    const withFile = (bytes) => sceneText([box('box-api', 0)], {}, { 'inner.png': fileEntry('inner.png', 'image/png', bytes) });
    await withServer({ boards: { alpha: withFile(red) }, pollIntervalMs: 60_000, watch: false }, async (env) => {
      await subscribe(env, 'alpha');
      await writeBoard(env, 'alpha', withFile(blue));
      assert.equal((await post(env, 'inner.png', red)).status, 409, 'the board is open and its file has just changed');
      assert.equal((await post(env, 'inner.png', blue)).status, 201);
    });
  });

  test('400 for a bad name, 404 for a board that is not there or is a link, nothing is stored', async () => {
    await withServer({ boards }, async (env) => {
      for (const name of ['', 'a', 'a.svg', 'a.PNG', '.png', '-a.png', '..%2Fa.png', '%2E%2E%2Fa.png', '..%2F..%2Fa.png', '%zz.png', 'a%00.png', `${'a'.repeat(101)}.png`]) {
        assert.equal((await post(env, name, red)).status, 400, JSON.stringify(name));
      }
      await symlink(boardPath(env, 'alpha'), boardPath(env, 'linked'));
      for (const slug of ['nowhere', 'linked', 'Bad_Slug', '..']) assert.equal((await post(env, 'a.png', red, { slug })).status, 404, slug);
      assert.deepEqual((await readdir(env.dir)).sort(), ['alpha.excalidraw', 'linked.excalidraw']);
      assert.deepEqual((await readdir(env.root)).sort(), ['app', 'boards']);
    });
  });

  test('a picture just under and of exactly 4 MiB is accepted, one byte more gets 413, as does a photograph far above', async () => {
    await withServer({ boards }, async (env) => {
      assert.equal((await post(env, 'under.png', pngOfSize(4 * MIB - 1))).status, 201);
      assert.equal((await post(env, 'exact.png', pngOfSize(4 * MIB))).status, 201);
      assert.equal((await get(env, 'exact.png')).body.length, 4 * MIB);
      assert.equal((await post(env, 'over.png', pngOfSize(4 * MIB + 1))).status, 413);
      assert.equal((await post(env, 'photo.png', pngOfSize(12 * MIB))).status, 413);
      assert.deepEqual(await names(env), ['exact.png', 'under.png']);
    });
  });

  test('the whole of a photograph is read before it is refused, so that the answer is not lost; there is a cap', async () => {
    await withServer({ boards }, async (env) => {
      const { connect } = await import('node:net');
      const answerTo = async (sizes, check) => {
        let answer = '';
        const socket = connect(env.port, '127.0.0.1');
        socket.on('data', (data) => { answer += data; });
        socket.on('error', () => {});
        socket.write(`POST ${target('photo.png')} HTTP/1.1\r\nHost: 127.0.0.1:${env.port}\r\nOrigin: http://127.0.0.1:${env.port}\r\nContent-Length: ${40 * MIB}\r\n\r\n`);
        for (const size of sizes) await new Promise((done) => { socket.write(Buffer.alloc(size * MIB), done); });
        await sleep(300);
        check(answer);
        socket.destroy();
      };
      await answerTo([30], (answer) => assert.equal(answer, '', 'no answer yet at 30 MiB'));
      await answerTo([30, 8], (answer) => assert.match(answer, /^HTTP\/1\.1 413 /));
    });
  });

  test('the limit of 16 KiB stays on the creation of a board', async () => {
    await withServer({ boards }, async (env) => {
      const origin = `http://127.0.0.1:${env.port}`;
      const body = (size) => { const start = '{"slug":"beta","title":"'; return `${start}${'a'.repeat(size - start.length - 2)}"}`; };
      assert.equal((await postJson(env, '/api/boards', null, { origin, rawBody: body(16 * 1024 + 1) })).status, 413);
      assert.deepEqual(await readdir(env.dir), ['alpha.excalidraw']);
      assert.notEqual((await postJson(env, '/api/boards', null, { origin, rawBody: body(16 * 1024) })).status, 413);
    });
  });

  test('415 when the bytes are not of the type of the extension, or of none of the four', async () => {
    await withServer({ boards }, async (env) => {
      for (const [name, bytes] of [['a.png', JPEG], ['a.jpg', red], ['a.webp', red], ['a.gif', WEBP], ['a.png', Buffer.from(SVG)], ['a.png', Buffer.alloc(0)]]) {
        assert.equal((await post(env, name, bytes)).status, 415, name);
      }
      assert.equal(await names(env), null);
    });
  });

  test('a folder that is a link is never written through, nor read', async () => {
    await withServer({ boards }, async (env) => {
      const outside = path.join(env.root, 'outside');
      await mkdir(outside);
      await writeFile(path.join(outside, 'secret.png'), red);
      await symlink(outside, folder(env));
      assert.equal((await post(env, 'a.png', red)).status, 409);
      assert.equal((await get(env, 'secret.png')).status, 404);
      assert.deepEqual(await readdir(outside), ['secret.png']);
    });
  });

  test('the same picture sent several times at once makes one file; a write that is cut leaves nothing', async () => {
    await withServer({ boards }, async (env) => {
      const bytes = pngOfSize(2 * MIB);
      const statuses = (await Promise.all(Array.from({ length: 6 }, () => post(env, 'one.png', bytes)))).map(({ status }) => status).sort();
      assert.deepEqual(statuses, [200, 200, 200, 200, 200, 201]);
      const others = await Promise.all([post(env, 'two.png', red), post(env, 'two.png', blue)]);
      assert.deepEqual(others.map(({ status }) => status).sort(), [201, 409]);
      assert.deepEqual(await names(env), ['one.png', 'two.png'], 'no temporary file is left');

      const { connect } = await import('node:net');
      await new Promise((done) => {
        const socket = connect(env.port, '127.0.0.1', () => {
          socket.write(`POST ${target('cut.png')} HTTP/1.1\r\nHost: 127.0.0.1:${env.port}\r\nOrigin: http://127.0.0.1:${env.port}\r\nContent-Length: ${bytes.length}\r\n\r\n`);
          socket.write(bytes.subarray(0, MIB), () => socket.destroy());
        });
        socket.on('close', done);
        socket.on('error', () => {});
      });
      await sleep(200);
      assert.deepEqual(await names(env), ['one.png', 'two.png']);
      assert.equal((await get(env, 'one.png')).status, 200, 'the server goes on');
    });
  });

  test('a drawing that cannot be read gives 503, which is tried again, and stores nothing', async () => {
    await withServer({ boards: { alpha: '{ "type": "excalid' } }, async (env) => {
      assert.equal((await post(env, 'a.png', red)).status, 503);
      assert.equal(await names(env), null);
    });
  });

  test('a folder that cannot be written gives 500, nothing is stored and the server goes on', { skip: process.getuid?.() === 0 }, async () => {
    await withServer({ boards }, async (env) => {
      await put(env, 'shot.png', red);
      await chmod(folder(env), 0o500);
      assert.equal((await post(env, 'a.png', red)).status, 500);
      await chmod(folder(env), 0o700);
      assert.deepEqual(await names(env), ['shot.png']);
      assert.equal((await post(env, 'a.png', red)).status, 201);
    });
  });
});

describe('D6 GET', () => {
  test('looks in the folder, then in `files`, and answers with the type found in the bytes', async () => {
    const files = {
      'shot.png': fileEntry('shot.png', 'image/png', blue),
      'a/b é': fileEntry('a/b é', 'image/png', JPEG),
      sha: fileEntry('sha', 'image/webp', WEBP),
    };
    await withServer({ boards: { alpha: sceneText([box('box-api', 0)], {}, files) } }, async (env) => {
      const read = async (name) => { const { status, headers, body } = await get(env, name); return [status, headers['content-type'], body]; };
      assert.deepEqual(await read('shot.png'), [200, 'image/png', blue], 'inside the drawing');
      await put(env, 'shot.png', red);
      assert.deepEqual(await read('shot.png'), [200, 'image/png', red], 'the folder comes first');
      assert.deepEqual(await read('a%2Fb%20%C3%A9'), [200, 'image/jpeg', JPEG], 'the announced type is not trusted');
      assert.deepEqual(await read('sha'), [200, 'image/webp', WEBP]);
      const { headers } = await get(env, 'shot.png');
      assert.equal(headers['cache-control'], 'no-store');
      assert.equal(headers['x-content-type-options'], 'nosniff');
    });
  });

  test('404 for what is missing, a link, not a file, too large or of another type; the drawing is not a way around', async () => {
    const files = {
      svg: { id: 'svg', mimeType: 'image/svg+xml', dataURL: `data:image/svg+xml;base64,${Buffer.from(SVG).toString('base64')}` },
      large: fileEntry('large', 'image/png', pngOfSize(4 * MIB + 1)),
      'link.png': fileEntry('link.png', 'image/png', blue),
      'text.png': fileEntry('text.png', 'image/png', blue),
    };
    await withServer({ boards: { alpha: sceneText([box('box-api', 0)], {}, files) } }, async (env) => {
      await put(env, 'large.png', pngOfSize(4 * MIB + 1));
      await put(env, 'text.png', Buffer.from('hello'));
      await mkdir(path.join(folder(env), 'folder.png'));
      const outside = path.join(env.root, 'outside.png');
      await writeFile(outside, red);
      await writeFile(path.join(env.dir, 'beside.png'), red);
      await writeFile(path.join(folder(env), 'UPPER.PNG'), red);
      await symlink(outside, path.join(folder(env), 'link.png'));
      execFileSync('mkfifo', [path.join(folder(env), 'pipe.png')]);
      for (const name of ['..%2Fbeside.png', 'UPPER.PNG', 'missing.png', 'large.png', 'text.png', 'folder.png', 'link.png', 'pipe.png', 'svg', 'large', 'constructor', '__proto__', '', '..%2Falpha.excalidraw', '%zz']) {
        assert.equal((await get(env, name)).status, 404, name);
      }
      assert.equal((await get(env, 'link.png', { slug: 'nowhere' })).status, 404);
      await symlink(boardPath(env, 'alpha'), boardPath(env, 'linked'));
      assert.equal((await get(env, 'text.png', { slug: 'linked' })).status, 404);
    });
  });

  test('reading writes nothing, and makes no folder', async () => {
    await withServer({ boards }, async (env) => {
      const before = await statBoard(env, 'alpha');
      await get(env, 'missing.png');
      assert.equal((await statBoard(env, 'alpha')).mtimeMs, before.mtimeMs);
      assert.deepEqual(await readdir(env.dir), ['alpha.excalidraw']);
    });
  });
});

describe('D4 the stack, and the answer to an update', () => {
  const update = (client, elements, extra = {}) => client.send({ type: 'update', slug: 'alpha', appState: {}, elements, ...extra });
  const order = async (env) => idsOf((await readBoardJson(env, 'alpha')).elements);
  const start = { alpha: sceneText([box('a', 0), box('b', 1)]) };

  test('an element that arrives late goes under what was drawn over it, and the sender gets `saved` with its number', async () => {
    await withServer({ boards: start }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      update(client, [box('over', 3)], { order: ['a', 'b', 'shot', 'over'], seq: 1 });
      await client.waitFor((message) => message.type === 'saved' && message.seq === 1);
      assert.deepEqual(await order(env), ['a', 'b', 'over']);
      update(client, [image('shot', 2, 'shot.png')], { order: ['a', 'b', 'shot', 'over'], seq: 2 });
      assert.deepEqual(await client.waitFor((message) => message.type === 'saved' && message.seq === 2), { type: 'saved', slug: 'alpha', seq: 2 });
      const { elements } = await readBoardJson(env, 'alpha');
      assert.deepEqual(idsOf(elements), ['a', 'b', 'shot', 'over']);
      assert.deepEqual(elements.map(({ index }) => index), elements.map(({ index }) => index).sort(), 'the keys say the same');
      assert.equal(new Set(elements.map(({ index }) => index)).size, 4);
    });
  });

  test('an element that the human moved in the stack goes where the page has it; the others stay', async () => {
    await withServer({ boards: { alpha: sceneText([box('a', 0), box('b', 1), box('c', 2)]) } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      update(client, [box('a', 3, { version: 2 }), box('b', 1, { version: 2, x: 9 })], { order: ['b', 'c', 'a'], seq: 1 });
      await client.waitFor((message) => message.type === 'saved');
      assert.deepEqual(await order(env), ['b', 'c', 'a']);
    });
  });

  test('an element that was edited in place stays under what the agent has just put over it', async () => {
    await withServer({ boards: start, pollIntervalMs: 60_000, watch: false }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      await writeBoard(env, 'alpha', sceneText([box('a', 0), box('b', 1), box('agent', 2)]));
      update(client, [box('b', 1, { version: 2, x: 9 }), box('new', 0, { index: 'a0V' })], { order: ['a', 'new', 'b'], seq: 1 });
      await client.waitFor((message) => message.type === 'saved');
      assert.deepEqual(await order(env), ['a', 'new', 'b', 'agent']);
    });
  });

  test('without an order, new elements go last, as before; an odd order or number is ignored', async () => {
    await withServer({ boards: start }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      update(client, [box('new', 0, { index: 'Zz' })]);
      await until(async () => (await order(env)).length === 3);
      assert.deepEqual(await order(env), ['a', 'b', 'new']);
      update(client, [box('newer', 5)], { order: [null, 5, {}, 'newer', 'a'], seq: 'x' });
      await until(async () => (await order(env)).length === 4);
      assert.deepEqual(await order(env), ['newer', 'a', 'b', 'new']);
      update(client, [box('last', 6)], { order: 'last' });
      await until(async () => (await order(env)).length === 5);
      assert.deepEqual(await order(env), ['newer', 'a', 'b', 'new', 'last']);
      assert.deepEqual(client.messages.filter(({ type }) => type === 'saved' || type === 'error'), []);
    });
  });

  test('two clients at once: each keeps its own order and gets its own number', async () => {
    await withServer({ boards: start }, async (env) => {
      const { client: one } = await subscribe(env, 'alpha');
      const { client: two } = await subscribe(env, 'alpha');
      update(one, [box('one', 0, { index: 'a0V' })], { order: ['a', 'one', 'b'], seq: 7 });
      update(two, [box('two', 0, { index: 'Zz' })], { order: ['two', 'a', 'b'], seq: 3 });
      await one.waitFor((message) => message.type === 'saved' && message.seq === 7);
      await two.waitFor((message) => message.type === 'saved' && message.seq === 3);
      assert.deepEqual(await order(env), ['two', 'a', 'one', 'b']);
      assert.deepEqual(one.messages.filter(({ type }) => type === 'saved').map(({ seq }) => seq), [7]);
    });
  });

  test('an update that cannot be written gets an error, never `saved`', async () => {
    await withServer({ boards: start }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      await rm(boardPath(env, 'alpha'));
      update(client, [box('new', 3)], { seq: 1 });
      await client.waitFor((message) => message.type === 'error');
      await sleep(300);
      assert.equal(client.messages.some(({ type }) => type === 'saved'), false);
    });
  });
});

describe('D4 an update that the file cannot take is kept, and written once it can be', () => {
  const root = process.getuid?.() === 0;
  const before = [box('a', 0), box('b', 1)];
  // What the agent writes meanwhile: another box, and a change of `a`.
  const after = sceneText([box('a', 0, { version: 9, x: 77 }), box('b', 1), box('agent', 2)]);
  const update = (elements, seq) => ({
    type: 'update', slug: 'alpha', appState: {}, elements, order: ['a', 'shot', 'b', 'late'], seq,
  });
  const kept = 'the update is kept and applied once it';
  /** Each way to break the board, what the page is told, and the way back. */
  const failures = [
    ['the file is away', (file) => rm(file), (file) => writeFile(file, after), 'board-missing', `the board file no longer exists; ${kept} is back`],
    ['the file is not a valid scene', (file) => writeFile(file, '{"type":"exc'), (file) => writeFile(file, after),
      'disk-invalid', `the file on disk is not a valid scene; ${kept} is valid again`],
    ['the file is a link', async (file) => {
      await rename(file, `${file}.aside`);
      await symlink(`${file}.aside`, file);
    }, async (file) => {
      await rm(file);
      await writeFile(file, after);
    }, 'not-found', `the board file cannot be used; ${kept} can be`],
    ['the file cannot be read', (file) => chmod(file, 0o000), async (file) => {
      await chmod(file, 0o600);
      await writeFile(file, after);
    }, 'not-found', `the board file cannot be used; ${kept} can be`],
    ['the directory cannot be written', (file) => chmod(path.dirname(file), 0o500), async (file) => {
      await chmod(path.dirname(file), 0o700);
      await writeFile(file, after);
    }, 'disk-invalid', 'the board file could not be written; the update is kept and tried again'],
  ];

  for (const [what, spoil, repair, code, message] of failures) {
    test(what, { skip: root && what.includes('cannot') }, async () => {
      // Without the watcher and with a rare polling, only the server's own next try can write.
      await withServer({ boards: { alpha: sceneText(before) }, watch: false, pollIntervalMs: 60_000 }, async (env) => {
        const { client } = await subscribe(env, 'alpha');
        const file = boardPath(env, 'alpha');
        await spoil(file);
        const lines = env.lines.length;
        client.send(update([image('shot', 0, 'shot.png', { index: 'a0V' }), box('a', 0, { version: 2, x: 5 })], 1));
        assert.deepEqual(await client.waitFor(({ type }) => type === 'error'), {
          type: 'error', slug: 'alpha', code, message,
        });
        client.send(update([box('late', 3)], 2));
        await until(() => client.errors().length === 2, { label: 'the second update is answered too' });
        await sleep(1_000);
        assert.equal(client.errors().length, 2, 'no tight loop');
        await until(() => client.errors().length === 3, { label: 'another try by itself' });
        await sleep(500);
        assert.equal(client.errors().length, 3, 'one try for the two updates');
        assert.equal(env.lines.slice(lines).length, 1, 'one line in the log, whatever the number of tries');
        assert.equal(client.messages.some(({ type }) => type === 'saved'), false);
        assert.equal(env.metrics.writes, 0);

        await repair(file);
        await client.waitFor(({ type }) => type === 'saved');
        const { elements } = await readBoardJson(env, 'alpha');
        assert.deepEqual(idsOf(elements), ['a', 'shot', 'b', 'agent', 'late']);
        assert.equal(elements[0].x, 77, 'the newer edit of the agent wins');
        assert.equal(env.metrics.writes, 1);
        await sleep(2_300);
        assert.deepEqual(client.messages.filter(({ type }) => type === 'saved').map(({ seq }) => seq), [2]);
        assert.equal(client.errors().length, 3, 'no try is left once it is written');
        assert.equal(env.metrics.writes, 1);
      });
    });
  }

  test('two clients: each is told, and gets its own number once both updates are written', async () => {
    await withServer({ boards: { alpha: sceneText(before) } }, async (env) => {
      const { client: one } = await subscribe(env, 'alpha');
      const { client: two } = await subscribe(env, 'alpha');
      await rm(boardPath(env, 'alpha'));
      one.send(update([box('one', 3)], 7));
      two.send(update([box('two', 4)], 3));
      for (const client of [one, two]) await client.waitFor(({ code }) => code === 'board-missing');
      await writeBoard(env, 'alpha', after);
      for (const [client, seq] of [[one, 7], [two, 3]]) {
        assert.equal((await client.waitFor(({ type }) => type === 'saved')).seq, seq);
      }
      assert.deepEqual(idsOf((await readBoardJson(env, 'alpha')).elements).sort(), ['a', 'agent', 'b', 'one', 'two']);
    });
  });

  test('the sender is told the order keys that had to change, once its update is saved, and wins over them', async () => {
    await withServer({ boards: { alpha: sceneText(before) } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      const mark = client.mark();
      await rm(boardPath(env, 'alpha'));
      // The human and the agent take the same key.
      const mine = ['one', 'two', 'three'].map((id, n) => box(id, 2 + n, { version: 4, versionNonce: 5 }));
      client.send({ ...update(mine, 1), order: ['a', 'b', 'one', 'two', 'three'] });
      await client.waitFor(({ code }) => code === 'board-missing');
      await writeBoard(env, 'alpha', sceneText([...before, box('agent', 2), box('agent-2', 4)]));
      const told = await client.waitScene(({ elements }) => elements.some(({ id }) => id === 'one'), { since: mark });
      const saved = client.messages.findIndex(({ type }) => type === 'saved');
      assert.ok(saved > 0 && saved < client.messages.indexOf(told), '`saved` first');
      const { elements } = await readBoardJson(env, 'alpha');
      const keys = (list) => list.map(({ id, index, version }) => `${id} ${index} ${version}`);
      assert.deepEqual(idsOf(elements), ['a', 'b', 'agent', 'agent-2', 'one', 'two', 'three']);
      assert.deepEqual(keys(told.elements), keys(elements));
      for (const { id, index } of mine) assert.notEqual(elements.find((element) => element.id === id).index, index, 'its key was changed');

      // The human changed them before that scene arrived: one step from what the page sent, with a
      // nonce that would lose against most.
      client.send({ ...update(mine.map((element) => ({ ...element, x: 55, version: 5, versionNonce: 2_140_000_000 })), 2), order: undefined });
      await client.waitFor(({ type, seq }) => type === 'saved' && seq === 2);
      const { elements: edited } = await readBoardJson(env, 'alpha');
      assert.deepEqual(idsOf(edited), ['a', 'b', 'agent', 'agent-2', 'one', 'two', 'three']);
      assert.deepEqual(edited.slice(4).map(({ x }) => x), [55, 55, 55]);
    });
  });

  test('the pictures of an update that waits count as changed at each try, and prune keeps them', { skip: root }, async () => {
    await withServer({ boards: { alpha: sceneText(before) } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      const all = ['locked.png', 'shot.png', 'second.png', 'gone.png', 'other.png'];
      for (const name of all) await put(env, name, red);
      const age = () => Promise.all(all.map((name) => utimes(path.join(folder(env), name), 1000, 1000)));
      const recent = async () => {
        const times = await Promise.all(all.map((name) => stat(path.join(folder(env), name))));
        return all.filter((_name, at) => times[at].mtimeMs > 1_000_000);
      };
      await chmod(path.join(folder(env), 'locked.png'), 0o000);
      await chmod(env.dir, 0o500);
      try {
        const pictures = [['missing', 'missing.png'], ['locked', 'locked.png'], ['none', null], ['shot', 'shot.png'], ['second', 'second.png']];
        await age();
        client.send(update([
          ...pictures.map(([id, fileId], n) => image(id, 10 + n, fileId)), image('gone', 20, 'gone.png', { isDeleted: true }),
        ], 1));
        // The first try, then the next one.
        for (const _ of [1, 2]) {
          await until(async () => (await recent()).length === 2, { label: 'the pictures of the live images count as changed' });
          assert.deepEqual(await recent(), ['shot.png', 'second.png']);
          await age();
        }
        await until(async () => (await recent()).length === 2, { label: 'and again' });
        assert.equal(env.lines.filter((line) => line.includes('not marked as used (EACCES)')).length, 1, 'one line for the picture that cannot be opened');
        const pruned = await runCli(['prune', 'alpha', '--dir', env.dir]);
        assert.equal(pruned.code, 0, pruned.output);
        assert.deepEqual(await names(env), ['second.png', 'shot.png']);
      } finally {
        await chmod(env.dir, 0o700);
      }
      await client.waitFor(({ type }) => type === 'saved');
      assert.ok(idsOf((await readBoardJson(env, 'alpha')).elements).includes('shot'));
      const shot = path.join(folder(env), 'shot.png');
      await utimes(shot, 1000, 1000);
      await sleep(2_300);
      assert.equal((await stat(shot)).mtimeMs, 1_000_000, 'nothing is marked once it is written');
    });
  });

  /** A hub without a server: its log, called in the middle of a failed write, can act at that very moment. */
  async function withHub(run) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'pairsketch-hub-'));
    const file = path.join(dir, 'alpha.excalidraw');
    await writeFile(file, sceneText(before));
    const sent = [];
    const client = { closed: false, subscriptions: new Set(), send: (message) => sent.push(message) };
    const lines = [];
    let onFailure = () => {};
    const hub = createHub({
      pollIntervalMs: 60_000,
      watch: false,
      log: (line) => {
        lines.push(line);
        if (line.includes('write failed')) onFailure();
      },
    });
    hub.start(dir);
    try {
      assert.equal(await hub.subscribe(client, 'alpha'), null);
      await run({
        hub, client, sent, lines, dir, file, atFailure: (act) => { onFailure = act; },
      });
    } finally {
      hub.stop();
      await chmod(dir, 0o700);
      await rm(dir, { recursive: true, force: true });
    }
  }
  const saved = (sent) => sent.filter(({ type }) => type === 'saved');

  test('an update that comes during the failed write is joined to the one that is kept', { skip: root }, async () => {
    await withHub(async ({
      hub, client, sent, lines, dir, file, atFailure,
    }) => {
      await chmod(dir, 0o500);
      atFailure(() => hub.update(client, 'alpha', [image('shot', 0, 'shot.png', { index: 'a0V', version: 2, x: 8 }), box('late', 3)], { viewBackgroundColor: '#222222' }, {
        order: ['a', 'shot', 'under', 'b', 'late'], seq: 2,
      }));
      hub.update(client, 'alpha', [image('shot', 0, 'shot.png', { index: 'a0V' }), box('under', 0, { index: 'a0W' })], { viewBackgroundColor: '#111111', gridSize: 20 }, {
        order: ['a', 'shot', 'under', 'b'], seq: 1,
      });
      await until(() => sent.some(({ type }) => type === 'error'), { label: 'the write failed' });
      atFailure(() => {});
      await chmod(dir, 0o700);
      await until(() => saved(sent).length > 0, { label: 'both are written' });
      assert.deepEqual(saved(sent), [{ type: 'saved', slug: 'alpha', seq: 2 }]);
      const { elements, appState } = JSON.parse(await readFile(file, 'utf8'));
      assert.deepEqual(idsOf(elements), ['a', 'shot', 'under', 'b', 'late']);
      assert.equal(elements[1].x, 8);
      assert.deepEqual([appState.viewBackgroundColor, appState.gridSize], ['#222222', 20]);

      // A failure that comes back later is told in the log again.
      await chmod(dir, 0o500);
      hub.update(client, 'alpha', [box('last', 4)], {}, { seq: 3 });
      await until(() => lines.filter((line) => line.includes('write failed')).length === 2, { label: 'a second line' });
    });
  });

  for (const moment of ['while an update is kept', 'during the failed write']) {
    test(`a server stopped ${moment} writes nothing afterwards`, { skip: root }, async () => {
      await withHub(async ({
        hub, client, sent, dir, file, atFailure,
      }) => {
        const { mtimeMs } = await stat(file);
        await chmod(dir, 0o500);
        if (moment === 'during the failed write') atFailure(() => hub.stop());
        hub.update(client, 'alpha', [box('late', 3)], {}, { seq: 1 });
        await until(() => sent.some(({ type }) => type === 'error'), { label: 'the write failed' });
        hub.stop();
        await chmod(dir, 0o700);
        await sleep(2_300);
        assert.equal((await stat(file)).mtimeMs, mtimeMs);
        assert.deepEqual(saved(sent), []);
      });
    });
  }
});

describe('D10 a stale copy that leaves live images out', () => {
  const human = async (env, client) => {
    client.send({ type: 'update', slug: 'alpha', appState: {}, elements: [box('human', 5)], seq: 1 });
    await client.waitFor((message) => message.type === 'saved');
  };
  const prune = (env) => runCli(['prune', 'alpha', '--dir', env.dir]);

  test('the image is written back at once, and prune keeps its old picture', async () => {
    const stale = sceneText([box('box-api', 0)], { pairsketchRevision: 4 });
    await withServer({ boards: { alpha: sceneText([box('box-api', 0), image('shot', 1, 'shot.png')], { pairsketchRevision: 4 }) } }, async (env) => {
      await put(env, 'shot.png', red);
      await put(env, 'unused.png', blue);
      for (const name of ['shot.png', 'unused.png']) await utimes(path.join(folder(env), name), 1000, 1000);
      const { client } = await subscribe(env, 'alpha');
      await human(env, client);
      const { writes } = env.metrics;
      await writeBoard(env, 'alpha', stale);
      await until(async () => idsOf((await readBoardJson(env, 'alpha')).elements).includes('shot'), { ms: 3000, label: 'the image is back in the file' });
      assert.equal(env.metrics.writes, writes + 1, 'one write, not a loop');
      assert.ok(env.lines.some((line) => line.includes('still shown: written back')));
      const result = await prune(env);
      assert.equal(result.code, 0, result.output);
      assert.deepEqual(await names(env), ['shot.png']);
      await sleep(500);
      assert.equal(env.metrics.writes, writes + 1);
      const scene = client.scenes('alpha').at(-1);
      assert.equal(scene.appState.pairsketchRevision, (await readBoardJson(env, 'alpha')).appState.pairsketchRevision, 'the page knows the revision of the file');
    });
  });

  test('a stale copy with the former picture of the image is completed too', async () => {
    const former = [box('box-api', 0), image('shot', 1, 'former.png')];
    await withServer({ boards: { alpha: sceneText(former, { pairsketchRevision: 4 }) } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      client.send({ type: 'update', slug: 'alpha', appState: {}, elements: [image('shot', 1, 'present.png', { version: 2 })], seq: 1 });
      await client.waitFor((message) => message.type === 'saved');
      await writeBoard(env, 'alpha', sceneText(former, { pairsketchRevision: 4 }));
      const present = async () => (await readBoardJson(env, 'alpha')).elements[1].fileId;
      await until(async () => (await present()) === 'present.png', { ms: 3000, label: 'the present picture is back in the file' });
    });
  });

  test('a current copy that takes a picture out of `files` is followed', async () => {
    const live = [box('box-api', 0), image('shot', 1, 'inner')];
    await withServer({ boards: { alpha: sceneText(live, { pairsketchRevision: 4 }, { inner: fileEntry('inner', 'image/png', red) }) } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      await writeBoard(env, 'alpha', sceneText([...live, box('new', 2)], { pairsketchRevision: 4 }));
      await client.waitScene((message) => message.source === 'remote');
      await sleep(300);
      assert.equal(env.metrics.writes, 0);
      assert.deepEqual((await readBoardJson(env, 'alpha')).files, {});
    });
  });

  test('a stale copy without the picture of `files` that a live image uses is completed too', async () => {
    const files = { inner: fileEntry('inner', 'image/png', red) };
    const live = [box('box-api', 0), image('shot', 1, 'inner')];
    await withServer({ boards: { alpha: sceneText(live, { pairsketchRevision: 4 }, files) } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      await human(env, client);
      await writeBoard(env, 'alpha', sceneText(live, { pairsketchRevision: 4 }));
      await until(async () => (await readBoardJson(env, 'alpha')).files.inner !== undefined, { ms: 3000, label: 'the picture is back' });
      assert.deepEqual((await readBoardJson(env, 'alpha')).files, files);
    });
  });

  test('a stale copy that leaves out something else, or a current copy that removes the image, writes nothing', async () => {
    const both = [box('box-api', 0), box('box-db', 1), image('shot', 2, 'shot.png')];
    await withServer({ boards: { alpha: sceneText(both, { pairsketchRevision: 4 }) } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      await human(env, client);
      const { writes } = env.metrics;
      const { elements, appState } = await readBoardJson(env, 'alpha');
      await writeBoard(env, 'alpha', sceneText(elements.filter(({ id }) => id !== 'box-db'), { pairsketchRevision: 4 }));
      await client.waitScene((message) => message.source === 'remote');
      await sleep(300);
      assert.equal(env.metrics.writes, writes);
      const mark = client.mark();
      await writeBoard(env, 'alpha', sceneText(elements.filter(({ id }) => id !== 'shot'), { pairsketchRevision: appState.pairsketchRevision }));
      const removed = await client.waitScene((message) => message.source === 'remote', { since: mark });
      assert.equal(removed.elements.find(({ id }) => id === 'shot').isDeleted, true);
      await sleep(300);
      assert.equal(env.metrics.writes, writes);
    });
  });
});

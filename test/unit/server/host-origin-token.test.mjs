// Judges V2 (Host), V3 (exact Origin), V4 (token) over real sockets.

import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { describe, test } from 'node:test';
import { idx, loadServer, rect } from '../../fixtures/unit/builders.mjs';
import {
  TOKEN, boardsOf, connectWs, dirEntries, getJson, postJson, rawHttp, rawUpgrade, sceneText, sleep,
  startServer, subscribe, withServer, wsRefused,
} from '../../fixtures/unit/server-harness.mjs';

const seed = { alpha: sceneText([rect('box-api', { index: idx(0) })]) };

describe('V2 Host guard', () => {
  test('a foreign, rebinding, wrong-port or absent Host gets 421 on every HTTP route', async () => {
    await withServer({ boards: seed }, async (env) => {
      const bad = [
        { host: `evil.example:${env.port}` },
        { host: `127.0.0.1.evil.example:${env.port}` },
        { host: `localhost:${env.port + 1}` },
        { omitHost: true },
      ];
      for (const variant of bad) {
        for (const target of ['/', '/api/boards', '/assets/app-x.js']) {
          const response = await rawHttp(env.port, { target, ...variant });
          assert.equal(response.status, 421, `${target} with ${JSON.stringify(variant)}`);
        }
      }
    });
  });

  test('a foreign Host is refused at the WebSocket upgrade with 421', async () => {
    await withServer({ boards: seed }, async (env) => {
      assert.equal(await rawUpgrade(env.port, { host: `evil.example:${env.port}`, origin: `http://127.0.0.1:${env.port}` }), 421);
      assert.equal(await rawUpgrade(env.port, { omitHost: true, origin: `http://127.0.0.1:${env.port}` }), 421);
      assert.equal(await rawUpgrade(env.port, { origin: `http://127.0.0.1:${env.port}` }), 101);
    });
  });

  test('an upper-case LOCALHOST Host is admitted', async () => {
    await withServer({ boards: seed }, async (env) => {
      const response = await rawHttp(env.port, { host: `LOCALHOST:${env.port}` });
      assert.equal(response.status, 200);
    });
  });

  test('a Host derived from allowedOrigins is admitted, and only that one', async () => {
    await withServer({ boards: seed, allowedOrigins: ['http://127.0.0.1:9000'] }, async (env) => {
      assert.equal((await rawHttp(env.port, { host: '127.0.0.1:9000' })).status, 200);
      assert.equal((await rawHttp(env.port, { host: '127.0.0.1:9001' })).status, 421);
    });
  });

  test('the Host check runs before any disk access: a deleted dir still answers 421, not 404 or 500', async () => {
    await withServer({ boards: seed }, async (env) => {
      await rm(env.dir, { recursive: true, force: true });
      for (const target of ['/api/boards', '/']) {
        const response = await rawHttp(env.port, { target, host: `evil.example:${env.port}` });
        assert.equal(response.status, 421, target);
      }
    });
  });
});

describe('V3 exact Origin', () => {
  test('a write request with a wrong Origin is refused with 403 and creates nothing', async () => {
    await withServer({ boards: seed }, async (env) => {
      const wrong = [
        `http://127.0.0.1:${env.port + 1}`, `https://127.0.0.1:${env.port}`, 'null', 'http://evil.example', `http://127.0.0.1.evil.example:${env.port}`, undefined,
      ];
      for (const origin of wrong) {
        const response = await postJson(env, '/api/boards', { slug: 'sneaky', title: 'x' }, { origin });
        assert.equal(response.status, 403, `Origin ${String(origin)}`);
      }
      assert.deepEqual(await dirEntries(env), ['alpha.excalidraw']);
    });
  });

  test('a WebSocket upgrade with a wrong or absent Origin never becomes usable', async () => {
    await withServer({ boards: seed }, async (env) => {
      for (const origin of [`http://127.0.0.1:${env.port + 1}`, `https://127.0.0.1:${env.port}`, 'null', 'http://evil.example', false]) {
        assert.equal(await wsRefused(env, { origin }), true, `Origin ${String(origin)}`);
      }
      assert.equal(await wsRefused(env, {}), false);
    });
  });

  test('the loopback origins of the bound port are admitted', async () => {
    await withServer({ boards: seed }, async (env) => {
      for (const [n, origin] of [`http://127.0.0.1:${env.port}`, `http://localhost:${env.port}`].entries()) {
        const response = await postJson(env, '/api/boards', { slug: `loop-${n}`, title: 'x' }, { origin });
        assert.ok([200, 201].includes(response.status), `Origin ${origin} -> ${response.status}`);
      }
    });
  });

  test('an origin from allowedOrigins is admitted, with case normalized, over HTTP and WebSocket', async () => {
    await withServer({ boards: seed, allowedOrigins: ['http://My-Host.test:9000'] }, async (env) => {
      for (const [n, origin] of ['http://my-host.test:9000', 'HTTP://MY-HOST.TEST:9000'].entries()) {
        const response = await postJson(env, '/api/boards', { slug: `extra-${n}`, title: 'x' }, { origin, host: 'my-host.test:9000' });
        assert.ok([200, 201].includes(response.status), `${origin} -> ${response.status}`);
      }
      assert.equal(await wsRefused(env, { origin: 'http://my-host.test:9000', host: 'my-host.test:9000' }), false);
      assert.equal(await wsRefused(env, { origin: 'http://my-host.test:9001', host: 'my-host.test:9000' }), true);
    });
  });

  test('createServer rejects an invalid allowed origin', async () => {
    await loadServer();
    for (const bad of ['*', 'http://host.example/path', 'http://user:pw@host.example']) {
      await assert.rejects(async () => {
        const env = await startServer({ allowedOrigins: [bad] });
        await env.close();
      }, undefined, bad);
    }
  });
});

describe('V4 token', () => {
  test('without a hello within 5 s, or with a wrong token, the socket closes with 4401', async () => {
    await withServer({ boards: seed, token: TOKEN }, async (env) => {
      const silent = await connectWs(env, {});
      assert.equal((await silent.waitClosed(8000)).code, 4401);
      const wrong = await connectWs(env, { token: `${TOKEN}x` });
      assert.equal((await wrong.waitClosed(3000)).code, 4401);
    });
  });

  test('a good hello unlocks subscribe: the scene arrives', async () => {
    await withServer({ boards: seed, token: TOKEN }, async (env) => {
      const { first } = await subscribe(env, 'alpha', { token: TOKEN });
      assert.equal(first.slug, 'alpha');
      assert.equal(first.elements[0].id, 'box-api');
    });
  });

  test('/api/* wants a Bearer token: none or wrong gives 401, the right one 200', async () => {
    await withServer({ boards: seed, token: TOKEN }, async (env) => {
      assert.equal((await getJson(env, '/api/boards')).status, 401);
      assert.equal((await getJson(env, '/api/boards', { token: `${TOKEN}x` })).status, 401);
      assert.equal((await getJson(env, '/api/boards', { headers: { Authorization: TOKEN } })).status, 401);
      const ok = await getJson(env, '/api/boards', { token: TOKEN });
      assert.equal(ok.status, 200);
      assert.equal(boardsOf(ok.json).length, 1);
      const create = await postJson(env, '/api/boards', { slug: 'beta', title: 'B' }, { origin: `http://127.0.0.1:${env.port}` });
      assert.equal(create.status, 401);
    });
  });

  test('the application itself is served without a token', async () => {
    await withServer({ boards: seed, token: TOKEN }, async (env) => {
      for (const target of ['/', '/assets/app-x.js', '/fonts/F/f.woff2']) {
        assert.equal((await rawHttp(env.port, { target })).status, 200, target);
      }
    });
  });

  test('the token appears in no log line, wrong attempts and API calls included', async () => {
    await withServer({ boards: seed, token: TOKEN }, async (env) => {
      await getJson(env, '/api/boards', { token: TOKEN });
      await getJson(env, '/api/boards', { token: 'wrong' });
      const wrong = await connectWs(env, { token: 'wrong-token-value-xyz' });
      await wrong.waitClosed(3000);
      const { client } = await subscribe(env, 'alpha', { token: TOKEN });
      client.send({ type: 'hello', token: TOKEN });
      await sleep(300);
      assert.ok(env.lines.every((line) => !line.includes(TOKEN)), 'the token leaked into a log line');
      assert.ok(env.lines.every((line) => !line.includes('wrong-token-value-xyz')));
    });
  });

  test('token null means no hello is required', async () => {
    await withServer({ boards: seed, token: null }, async (env) => {
      const { first } = await subscribe(env, 'alpha');
      assert.equal(first.slug, 'alpha');
      assert.equal((await getJson(env, '/api/boards')).status, 200);
    });
  });
});


// Judges V15 (static files), V16 (headers and CSP).

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { idx, rect } from '../../fixtures/unit/builders.mjs';
import {
  getJson, rawHttp, sceneText, withServer, connectWs,
} from '../../fixtures/unit/server-harness.mjs';

const seed = { alpha: sceneText([rect('box-api', { index: idx(0) })]) };

describe('V15 static files', () => {
  test('listed files are served with their type; "/" is index.html', async () => {
    await withServer({ boards: seed }, async (env) => {
      const index = await rawHttp(env.port, { target: '/' });
      assert.equal(index.status, 200);
      assert.match(index.headers['content-type'], /text\/html/);
      assert.ok(index.text.includes('pairsketch-root'));
      const script = await rawHttp(env.port, { target: '/assets/app-x.js' });
      assert.equal(script.status, 200);
      assert.match(script.headers['content-type'], /javascript/);
      assert.equal(script.text, 'export const fixture = true;\n');
      const font = await rawHttp(env.port, { target: '/fonts/F/f.woff2' });
      assert.equal(font.status, 200);
      assert.match(font.headers['content-type'], /woff2/);
      assert.deepEqual([...font.body], [0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4]);
    });
  });

  for (const target of [
    '/assets/..%2fpackage.json', '/%2e%2e/x', '/assets/..\\x', '/assets/a%00.js', '/%252e%252e/x', '//etc/passwd',
    '/assets/missing.js', '/assets/../index.html', '/./index.html', '/assets/', '/package.json', '/alpha.excalidraw',
    '/boards/alpha.excalidraw', '/assets/%61pp-x.js',
  ]) {
    test(`${JSON.stringify(target)} is a 404`, async () => {
      await withServer({ boards: seed }, async (env) => {
        const response = await rawHttp(env.port, { target });
        assert.equal(response.status, 404);
        assert.ok(!response.text.includes('box-api'));
        assert.ok(!response.text.includes('fixture'));
      });
    });
  }

  test('an absent app directory answers / with 503 "app not built" while the API and the socket stay alive', async () => {
    await withServer({ boards: seed, appDir: null }, async (env) => {
      const page = await rawHttp(env.port, { target: '/' });
      assert.equal(page.status, 503);
      assert.ok(page.text.includes('app not built'));
      assert.equal((await getJson(env, '/api/boards')).status, 200);
      const client = await connectWs(env);
      client.send({ type: 'subscribe', slug: 'alpha' });
      await client.waitScene((m) => m.slug === 'alpha');
    });
  });
});

const directives = (csp) => csp.split(';').map((d) => d.trim().replace(/\s+/g, ' ')).filter(Boolean).sort();
const expectedCsp = (connect) => [
  "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:", "font-src 'self' data:", `connect-src 'self' ${connect}`,
  "worker-src 'self' blob:", "manifest-src 'self'", "frame-src 'none'", "object-src 'none'",
  "base-uri 'none'", "form-action 'none'", 'frame-ancestors \'none\'',
].sort();

describe('V16 headers and CSP', () => {
  test('index.html carries exactly the specified CSP, with the request Host substituted', async () => {
    await withServer({ boards: seed }, async (env) => {
      const csp = (await rawHttp(env.port, { target: '/' })).headers['content-security-policy'];
      assert.ok(csp, 'Content-Security-Policy header missing');
      assert.deepEqual(directives(csp), expectedCsp(`ws://127.0.0.1:${env.port}`));
      const viaName = (await rawHttp(env.port, { target: '/', host: `localhost:${env.port}` })).headers['content-security-policy'];
      assert.deepEqual(directives(viaName), expectedCsp(`ws://localhost:${env.port}`));
    });
  });

  test('an https allowed origin switches connect-src to wss', async () => {
    await withServer({ boards: seed, allowedOrigins: ['https://127.0.0.1:9000'] }, async (env) => {
      const csp = (await rawHttp(env.port, { target: '/', host: '127.0.0.1:9000' })).headers['content-security-policy'];
      assert.deepEqual(directives(csp), expectedCsp('wss://127.0.0.1:9000'));
    });
  });

  test('the CSP never allows unsafe-eval, a wildcard or a scheme-only network source', async () => {
    await withServer({ boards: seed }, async (env) => {
      const csp = (await rawHttp(env.port, { target: '/' })).headers['content-security-policy'] ?? '';
      const tokens = csp.split(/[\s;]+/);
      assert.ok(csp.length > 0);
      for (const forbidden of ["'unsafe-eval'", '*', 'http:', 'https:', 'ws:', 'wss:']) assert.ok(!tokens.includes(forbidden), forbidden);
    });
  });

  test('every response carries the fixed security headers and no Access-Control header', async () => {
    await withServer({ boards: seed }, async (env) => {
      const origin = `http://127.0.0.1:${env.port}`;
      const responses = [
        await rawHttp(env.port, { target: '/' }),
        await rawHttp(env.port, { target: '/assets/app-x.js' }),
        await rawHttp(env.port, { target: '/missing' }),
        await rawHttp(env.port, { target: '/api/boards', headers: { Origin: origin } }),
        await rawHttp(env.port, { target: '/', host: `evil.example:${env.port}` }),
        await rawHttp(env.port, { method: 'OPTIONS', target: '/api/boards', headers: { Origin: origin } }),
        await rawHttp(env.port, { method: 'POST', target: '/api/boards', headers: { Origin: 'http://evil.example' }, body: '{}' }),
      ];
      for (const response of responses) {
        assert.equal(response.headers['x-content-type-options'], 'nosniff');
        assert.equal(response.headers['referrer-policy'], 'no-referrer');
        assert.equal(response.headers['cross-origin-opener-policy'], 'same-origin');
        assert.equal(response.headers['cross-origin-resource-policy'], 'same-origin');
        assert.deepEqual(Object.keys(response.headers).filter((name) => name.startsWith('access-control-')), []);
      }
    });
  });

  test('API responses are not cacheable', async () => {
    await withServer({ boards: seed }, async (env) => {
      assert.equal((await rawHttp(env.port, { target: '/api/boards' })).headers['cache-control'], 'no-store');
    });
  });

  test('OPTIONS is a 405 everywhere', async () => {
    await withServer({ boards: seed }, async (env) => {
      for (const target of ['/', '/api/boards', '/assets/app-x.js']) {
        const response = await rawHttp(env.port, { method: 'OPTIONS', target, headers: { Origin: `http://127.0.0.1:${env.port}` } });
        assert.equal(response.status, 405, target);
      }
    });
  });
});

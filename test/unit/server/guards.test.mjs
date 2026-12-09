// Judges for the pure guards exported by the server module (no network),
// plus V1 (listen host) and V16's buildCsp.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { loadServer } from '../../fixtures/unit/builders.mjs';
import { startServer } from '../../fixtures/unit/server-harness.mjs';

describe('normalizeOrigin', () => {
  test('lower-cases scheme and host and drops the default port', async () => {
    const { normalizeOrigin } = await loadServer();
    assert.equal(normalizeOrigin('HTTP://Example.ORG:80'), 'http://example.org');
    assert.equal(normalizeOrigin('https://Example.org:443/'), 'https://example.org');
    assert.equal(normalizeOrigin('http://127.0.0.1:9000'), 'http://127.0.0.1:9000');
    assert.equal(normalizeOrigin('http://LOCALHOST:4747'), 'http://localhost:4747');
  });

  for (const bad of ['*', 'http://x.example/path/deeper', 'http://user:pw@host.example', 'http://host.example/?q=1', 'http://host.example/#frag', 'ftp://host.example', 'host.example', '', 'null']) {
    test(`rejects ${JSON.stringify(bad)}`, async () => {
      const { normalizeOrigin } = await loadServer();
      let outcome;
      try { outcome = normalizeOrigin(bad); } catch { outcome = null; }
      assert.ok(outcome === null || outcome === undefined || outcome === false, `got ${String(outcome)}`);
    });
  }
});

describe('allowedOriginsFor, allowedHostsFor', () => {
  test('the bound port yields the three loopback origins, extras are appended normalized', async () => {
    const { allowedOriginsFor } = await loadServer();
    const origins = allowedOriginsFor({ host: '127.0.0.1', port: 4000, allowedOrigins: ['HTTP://My-Host.test:9000'] });
    for (const expected of ['http://127.0.0.1:4000', 'http://localhost:4000', 'http://[::1]:4000', 'http://my-host.test:9000']) {
      assert.ok(origins.includes(expected), `missing ${expected}`);
    }
    assert.equal(origins.length, 4);
  });

  test('without extras only the three loopback origins remain', async () => {
    const { allowedOriginsFor } = await loadServer();
    assert.equal(allowedOriginsFor({ host: '127.0.0.1', port: 4000, allowedOrigins: [] }).length, 3);
  });

  test('hosts are the host[:port] of every origin', async () => {
    const { allowedHostsFor } = await loadServer();
    const hosts = allowedHostsFor(['http://127.0.0.1:4000', 'https://my-host.test:9000', 'http://other.test']);
    for (const expected of ['127.0.0.1:4000', 'my-host.test:9000', 'other.test']) assert.ok([...hosts].includes(expected), expected);
  });
});

describe('isAllowedHost and isAllowedOrigin', () => {
  test('Host: exact host[:port] match, case-insensitive; anything else refused', async () => {
    const { isAllowedHost, allowedHostsFor } = await loadServer();
    const hosts = allowedHostsFor(['http://127.0.0.1:4000', 'http://localhost:4000']);
    assert.equal(isAllowedHost('127.0.0.1:4000', hosts), true);
    assert.equal(isAllowedHost('LOCALHOST:4000', hosts), true);
    for (const bad of ['evil.example:4000', '127.0.0.1.evil.example:4000', 'localhost:4001', 'localhost', '', undefined, null]) {
      assert.equal(isAllowedHost(bad, hosts), false, String(bad));
    }
  });

  test('Origin: exact normalized match; absent, null, other port or scheme refused', async () => {
    const { isAllowedOrigin, allowedOriginsFor } = await loadServer();
    const origins = allowedOriginsFor({ host: '127.0.0.1', port: 4000, allowedOrigins: ['https://my-host.test'] });
    assert.equal(isAllowedOrigin('http://127.0.0.1:4000', origins), true);
    assert.equal(isAllowedOrigin('HTTP://127.0.0.1:4000', origins), true);
    assert.equal(isAllowedOrigin('https://MY-HOST.test:443', origins), true);
    for (const bad of ['http://127.0.0.1:4001', 'https://127.0.0.1:4000', 'null', '', undefined, null, 'http://evil.example', '*']) {
      assert.equal(isAllowedOrigin(bad, origins), false, String(bad));
    }
  });
});

describe('resolveBoardPath', () => {
  test('a valid slug resolves under the root, with no I/O', async () => {
    const { resolveBoardPath } = await loadServer();
    for (const slug of ['a', 'my-board', '0abc', 'a'.repeat(64)]) {
      assert.deepEqual(resolveBoardPath('/srv/boards', slug), { abs: `/srv/boards/${slug}.excalidraw` });
    }
  });

  test('anything outside ^[a-z0-9][a-z0-9-]{0,63}$ is an error', async () => {
    const { resolveBoardPath } = await loadServer();
    for (const slug of ['../x', 'a/b', 'A', 'x.y', 'a'.repeat(65), '', '-lead', 'with space', 'a\\b', 'a%2fb', 'a\u0000b', '..', '.hidden']) {
      const result = resolveBoardPath('/srv/boards', slug);
      assert.ok(result.error, `slug ${JSON.stringify(slug)} must be refused`);
      assert.equal(result.abs, undefined);
    }
  });
});

describe('resolveAssetPath', () => {
  const whitelist = new Map([
    ['index.html', '/app/index.html'],
    ['assets/app-x.js', '/app/assets/app-x.js'],
    ['fonts/F/f.woff2', '/app/fonts/F/f.woff2'],
  ]);

  test('listed files resolve; "/" is index.html', async () => {
    const { resolveAssetPath } = await loadServer();
    assert.deepEqual(resolveAssetPath('/', whitelist), { file: '/app/index.html' });
    assert.deepEqual(resolveAssetPath('/assets/app-x.js', whitelist), { file: '/app/assets/app-x.js' });
    assert.deepEqual(resolveAssetPath('/fonts/F/f.woff2', whitelist), { file: '/app/fonts/F/f.woff2' });
  });

  for (const raw of ['/assets/..%2fpackage.json', '/%2e%2e/x', '/assets/..\\x', '/assets/a%00.js', '/%252e%252e/x', '//etc/passwd', '/assets/missing.js', '/assets/../index.html', '/./index.html', '/assets/', '/assets/app-x.js/', '/package.json']) {
    test(`refuses ${JSON.stringify(raw)} with a status`, async () => {
      const { resolveAssetPath } = await loadServer();
      const result = resolveAssetPath(raw, whitelist);
      assert.equal(result.file, undefined);
      assert.equal(result.status, 404);
    });
  }
});

describe('tokenMatches', () => {
  test('true only for the same string', async () => {
    const { tokenMatches } = await loadServer();
    const token = 'a'.repeat(43);
    assert.equal(tokenMatches(token, token), true);
    assert.equal(tokenMatches(token, `${token}x`), false);
    assert.equal(tokenMatches(token, token.slice(1)), false);
    assert.equal(tokenMatches(token, 'b'.repeat(43)), false);
    for (const bad of [undefined, null, '', 42, {}]) assert.equal(tokenMatches(token, bad), false);
  });
});

describe('buildCsp', () => {
  const EXPECTED = (connect) => [
    "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:", "font-src 'self' data:", `connect-src 'self' ${connect}`,
    "worker-src 'self' blob:", "manifest-src 'self'", "frame-src 'none'", "object-src 'none'",
    "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ].sort();
  const directives = (csp) => csp.split(';').map((d) => d.trim().replace(/\s+/g, ' ')).filter(Boolean).sort();

  test('exactly the specified directives, ws for an http origin', async () => {
    const { buildCsp } = await loadServer();
    assert.deepEqual(directives(buildCsp('127.0.0.1:4000', ['http://127.0.0.1:4000'])), EXPECTED('ws://127.0.0.1:4000'));
  });

  test('wss when the origin the Host derives from is https', async () => {
    const { buildCsp } = await loadServer();
    const csp = buildCsp('my-host.test:9000', ['http://127.0.0.1:4000', 'https://my-host.test:9000']);
    assert.deepEqual(directives(csp), EXPECTED('wss://my-host.test:9000'));
  });

  test('never contains unsafe-eval, a wildcard or a scheme-only network source', async () => {
    const { buildCsp } = await loadServer();
    const tokens = buildCsp('127.0.0.1:4000', ['http://127.0.0.1:4000']).split(/[\s;]+/);
    for (const forbidden of ["'unsafe-eval'", '*', 'http:', 'https:', 'ws:', 'wss:']) assert.ok(!tokens.includes(forbidden), forbidden);
  });
});

describe('V1 listening host', () => {
  for (const host of ['0.0.0.0', '192.0.2.10', 'host.example', '::', '']) {
    test(`createServer refuses host ${JSON.stringify(host)}`, async () => {
      await loadServer();
      await assert.rejects(async () => {
        const env = await startServer({ host });
        await env.close();
      });
    });
  }

  for (const host of ['127.0.0.1', 'localhost']) {
    test(`createServer accepts ${host}`, async () => {
      const env = await startServer({ host });
      try {
        assert.ok(env.port > 0);
      } finally {
        await env.close();
      }
    });
  }

  test('a missing or non-existent dir is refused', async () => {
    const { createServer } = await loadServer();
    await assert.rejects(async () => {
      const server = createServer({ appDir: '/nonexistent-app', port: 0, token: null });
      await server.listen();
      await server.close();
    });
    await assert.rejects(async () => {
      const server = createServer({ dir: '/nonexistent/boards/dir', appDir: '/nonexistent-app', port: 0, token: null });
      await server.listen();
      await server.close();
    });
  });
});

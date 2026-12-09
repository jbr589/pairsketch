// Judge C1: `pairsketch serve`.

import assert from 'node:assert/strict';
import { realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import { idx, rect } from '../../fixtures/unit/builders.mjs';
import { runCli, seedBoard, startServe, withDir } from '../../fixtures/unit/cli-harness.mjs';
import { rawHttp } from '../../fixtures/unit/server-harness.mjs';

const URL_LINE = /^pairsketch: serving (.+) at http:\/\/127\.0\.0\.1:(\d+)\/#token=([A-Za-z0-9_-]{43})$/;
const URL_LINE_NO_TOKEN = /^pairsketch: serving (.+) at http:\/\/127\.0\.0\.1:(\d+)\/$/;

describe('C1 serve: usage errors exit 2', () => {
  test('without --dir', async () => {
    assert.equal((await runCli(['serve', '--port', '0'])).code, 2);
  });

  test('with a non-loopback --host', async () => {
    await withDir(async ({ dir }) => {
      for (const host of ['0.0.0.0', '192.0.2.10']) {
        assert.equal((await runCli(['serve', '--dir', dir, '--port', '0', '--host', host])).code, 2, host);
      }
    });
  });

  test('with a wildcard or malformed --allowed-origin', async () => {
    await withDir(async ({ dir }) => {
      for (const origin of ['*', 'http://host.example/path', 'not-an-origin']) {
        assert.equal((await runCli(['serve', '--dir', dir, '--port', '0', '--allowed-origin', origin])).code, 2, origin);
      }
    });
  });

  test('with --no-token and --token-file together', async () => {
    await withDir(async ({ root, dir }) => {
      const tokenFile = path.join(root, 'token.txt');
      await writeFile(tokenFile, 'k'.repeat(40));
      assert.equal((await runCli(['serve', '--dir', dir, '--port', '0', '--no-token', '--token-file', tokenFile])).code, 2);
    });
  });
});

describe('C1 serve: first line and behaviour', () => {
  test('by default the first line carries a 43-character base64url token in the URL fragment, and the API honours it', async () => {
    await withDir(async ({ dir }) => {
      await seedBoard(dir, 'alpha', { elements: [rect('box-api', { index: idx(0) })] });
      const served = await startServe(['--dir', dir, '--port', '0']);
      try {
        const match = URL_LINE.exec(served.firstLine);
        assert.ok(match, `unexpected first line: ${served.firstLine}`);
        assert.ok([dir, await realpath(dir)].includes(match[1]), `dir shown as ${match[1]}`);
        const port = Number(match[2]);
        const token = match[3];
        assert.equal((await rawHttp(port, { target: '/api/boards' })).status, 401);
        assert.equal((await rawHttp(port, { target: '/api/boards', headers: { Authorization: `Bearer ${token}` } })).status, 200);
        assert.equal((await rawHttp(port, { target: '/' })).status < 500, true);
      } finally {
        await served.stop();
      }
    });
  });

  test('two starts print two different tokens', async () => {
    await withDir(async ({ dir }) => {
      const first = await startServe(['--dir', dir, '--port', '0']);
      const second = await startServe(['--dir', dir, '--port', '0']);
      try {
        const [a, b] = [URL_LINE.exec(first.firstLine), URL_LINE.exec(second.firstLine)];
        assert.ok(a && b);
        assert.notEqual(a[3], b[3]);
      } finally {
        await first.stop();
        await second.stop();
      }
    });
  });

  test('--no-token prints a URL without fragment and the API needs no Bearer', async () => {
    await withDir(async ({ dir }) => {
      const served = await startServe(['--dir', dir, '--port', '0', '--no-token']);
      try {
        const match = URL_LINE_NO_TOKEN.exec(served.firstLine);
        assert.ok(match, `unexpected first line: ${served.firstLine}`);
        assert.equal((await rawHttp(Number(match[2]), { target: '/api/boards' })).status, 200);
      } finally {
        await served.stop();
      }
    });
  });

  test('--token-file fixes the token (surrounding whitespace trimmed) and wins over PAIRSKETCH_TOKEN', async () => {
    await withDir(async ({ root, dir }) => {
      const fixed = 'F'.repeat(20) + 'x'.repeat(24);
      const tokenFile = path.join(root, 'token.txt');
      await writeFile(tokenFile, `${fixed}\n`);
      const served = await startServe(['--dir', dir, '--port', '0', '--token-file', tokenFile], { env: { PAIRSKETCH_TOKEN: 'E'.repeat(40) } });
      try {
        const match = /#token=(\S+)$/.exec(served.firstLine);
        assert.ok(match, served.firstLine);
        assert.equal(match[1], fixed);
      } finally {
        await served.stop();
      }
    });
  });

  test('PAIRSKETCH_TOKEN fixes the token when no file is given', async () => {
    await withDir(async ({ dir }) => {
      const fromEnv = 'E'.repeat(40);
      const served = await startServe(['--dir', dir, '--port', '0'], { env: { PAIRSKETCH_TOKEN: fromEnv } });
      try {
        assert.ok(served.firstLine.endsWith(`#token=${fromEnv}`), served.firstLine);
      } finally {
        await served.stop();
      }
    });
  });
});

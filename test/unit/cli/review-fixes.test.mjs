// Review judges R-I1 (the printed token survives the URL round trip, and a token that cannot
// be sent is refused) and R-B1 on the CLI side (`lint --check` fails on a hostile frame or
// an obfuscated link).
//
// R-I1 law: the first output line of `serve`, parsed as a URL, hands the exact token back
// through its fragment, and that token opens `/api/boards`. A token the server cannot accept
// from an HTTP client must be refused at start (exit 2), never served.

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import { idx, rect } from '../../fixtures/unit/builders.mjs';
import {
  runCli, seedBoard, startServe, withDir,
} from '../../fixtures/unit/cli-harness.mjs';
import { rawHttp } from '../../fixtures/unit/server-harness.mjs';

/** The URL at the end of the first output line. */
function printedUrl(firstLine) {
  const at = firstLine.lastIndexOf(' at http');
  assert.ok(at >= 0, `no URL in the first line: ${firstLine}`);
  return new URL(firstLine.slice(at + 4));
}

/** The token carried by the fragment, decoded the way the application decodes it. */
const fragmentToken = (url) => new URLSearchParams(url.hash.slice(1)).get('token');

const bearer = (token) => ({ Authorization: `Bearer ${token}` });

const SPECIAL = 'ab+cd/ef=gh&ij+kl/mn=op&qr+st/uv=wx&yz';

describe('R-I1 a token with URL-significant characters', () => {
  test('the printed URL gives back exactly the token of the file, and the API accepts it', async () => {
    assert.ok(SPECIAL.length >= 32);
    for (const char of ['+', '/', '=', '&']) assert.ok(SPECIAL.includes(char), char);
    await withDir(async ({ root, dir }) => {
      const tokenFile = path.join(root, 'token.txt');
      await writeFile(tokenFile, `${SPECIAL}\n`);
      const served = await startServe(['--dir', dir, '--port', '0', '--token-file', tokenFile]);
      try {
        assert.equal(served.exitedWith, undefined, `serve exited early: ${served.firstLine}`);
        const url = printedUrl(served.firstLine);
        assert.equal(fragmentToken(url), SPECIAL, `the fragment ${url.hash} does not carry the token`);
        const { port } = url;
        assert.equal((await rawHttp(Number(port), { target: '/api/boards', headers: bearer(SPECIAL) })).status, 200);
        assert.equal((await rawHttp(Number(port), { target: '/api/boards', headers: bearer(fragmentToken(url)) })).status, 200);
      } finally {
        await served.stop();
      }
    });
  });

  test('the same holds for a token taken from the environment', async () => {
    await withDir(async ({ dir }) => {
      const served = await startServe(['--dir', dir, '--port', '0'], { env: { PAIRSKETCH_TOKEN: SPECIAL } });
      try {
        assert.equal(served.exitedWith, undefined, `serve exited early: ${served.firstLine}`);
        const url = printedUrl(served.firstLine);
        assert.equal(fragmentToken(url), SPECIAL);
        assert.equal((await rawHttp(Number(url.port), { target: '/api/boards', headers: bearer(fragmentToken(url)) })).status, 200);
      } finally {
        await served.stop();
      }
    });
  });

  test('the generated token still round-trips', async () => {
    await withDir(async ({ dir }) => {
      const served = await startServe(['--dir', dir, '--port', '0']);
      try {
        const url = printedUrl(served.firstLine);
        const token = fragmentToken(url);
        assert.equal(token.length, 43);
        assert.equal((await rawHttp(Number(url.port), { target: '/api/boards', headers: bearer(token) })).status, 200);
      } finally {
        await served.stop();
      }
    });
  });
});

describe('R-I1 a token that cannot be sent is never served', () => {
  const tokens = {
    'an inner space': `${'a'.repeat(20)} ${'b'.repeat(20)}`,
    'an inner tab': `${'a'.repeat(20)}\t${'b'.repeat(20)}`,
    'an inner newline': `${'a'.repeat(20)}\n${'b'.repeat(20)}`,
  };
  for (const [label, token] of Object.entries(tokens)) {
    test(`a token with ${label}: refused at start (exit 2) or accepted end to end`, async () => {
      await withDir(async ({ root, dir }) => {
        const tokenFile = path.join(root, 'token.txt');
        await writeFile(tokenFile, `${token}\n`);
        const served = await startServe(['--dir', dir, '--port', '0', '--token-file', tokenFile]);
        try {
          // The harness resolves on the first printed line, which may come before
          // the exit event: a refusal is any first line that is not the serving line.
          if (served.exitedWith !== undefined || !served.firstLine.startsWith('pairsketch: serving ')) {
            const { child } = served;
            const code = served.exitedWith ?? child.exitCode ?? (await once(child, 'exit'))[0];
            assert.equal(code, 2, 'a refused token is a usage error');
            return;
          }
          const url = printedUrl(served.firstLine);
          const printed = fragmentToken(url);
          assert.equal(printed, token, 'the URL must carry the exact token');
          const response = await rawHttp(Number(url.port), { target: '/api/boards', headers: bearer(printed) });
          assert.equal(response.status, 200, 'the server started with a token no HTTP client can present');
        } finally {
          await served.stop();
        }
      });
    });
  }
});

describe('R-B1 lint --check on hostile scenes', () => {
  const frame = (over = {}) => rect('frame-hostile', {
    index: idx(1),
    type: 'iframe',
    customData: { generationData: { status: 'done', html: '<script>fetch("http://127.0.0.1:9/")</script>' } },
    ...over,
  });

  test('an iframe carrying generated HTML makes --check exit 1', async () => {
    await withDir(async ({ dir }) => {
      const hostile = await seedBoard(dir, 'hostile', { elements: [rect('box-api', { index: idx(0) }), frame()] });
      const result = await runCli(['lint', '--check', hostile]);
      assert.equal(result.code, 1, result.output);
      assert.ok(result.output.includes('frame-hostile'), result.output);
    });
  });

  test('a link hidden by a tab or a zero-width character makes --check exit 1', async () => {
    await withDir(async ({ dir }) => {
      for (const [slug, link] of [['tab', 'jav\tascript:alert(1)'], ['zero', '\u200bjavascript:alert(1)']]) {
        const file = await seedBoard(dir, slug, { elements: [rect('box-api', { index: idx(0), link })] });
        const result = await runCli(['lint', '--check', file]);
        assert.equal(result.code, 1, `${slug}: ${result.output}`);
        assert.ok(result.output.includes('link/unsafe-scheme'), result.output);
      }
    });
  });

  test('a clean scene still passes --check', async () => {
    await withDir(async ({ dir }) => {
      const good = await seedBoard(dir, 'good', { elements: [rect('box-api', { index: idx(0) })] });
      assert.equal((await runCli(['lint', '--check', good])).code, 0);
    });
  });
});

// Review judges for the server:
//   R-B1  every text/html response carries the CSP of ADR-015 section 4, or is not served;
//   R-I2  a server write keeps the permission bits of the board file (never widens them);
//   R-I3  a stale full rewrite by the agent never overwrites what the human did since
//         (the memory wins for an element the copy only holds at an older version), while a
//         surgical edit of a current copy that does not bump the version still applies;
//   R-M2  a log line is always one printable line, whatever an element id contains.

import assert from 'node:assert/strict';
import {
  chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import { idx, loadSrc, rect } from '../../fixtures/unit/builders.mjs';
import {
  boardPath, elementOf, liveIds, rawHttp, readBoardJson, reconcileSim, sceneText, sleep, subscribe, until,
  withServer, writeBoard,
} from '../../fixtures/unit/server-harness.mjs';

const HTML_APP = fileURLToPath(new URL('../../fixtures/unit/review/app-html/', import.meta.url));

const directives = (csp) => csp.split(';').map((d) => d.trim().replace(/\s+/g, ' ')).filter(Boolean).sort();
const expectedCsp = (connect) => [
  "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:", "font-src 'self' data:", `connect-src 'self' ${connect}`,
  "worker-src 'self' blob:", "manifest-src 'self'", "frame-src 'none'", "object-src 'none'",
  "base-uri 'none'", "form-action 'none'", 'frame-ancestors \'none\'',
].sort();

const seed = { alpha: sceneText([rect('box-api', { index: idx(0) })]) };
const revisionOf = async (env, slug) => (await readBoardJson(env, slug)).appState.pairsketchRevision;

describe('R-B1 no text/html response without the application CSP', () => {
  const targets = ['/', '/index.html', '/other.html', '/nested/page.html'];

  for (const method of ['GET', 'HEAD']) {
    for (const target of targets) {
      test(`${method} ${target}: served with the exact CSP, or not served`, async () => {
        await withServer({ boards: seed, appDir: HTML_APP }, async (env) => {
          for (const host of [`127.0.0.1:${env.port}`, `localhost:${env.port}`]) {
            const response = await rawHttp(env.port, { method, target, host });
            const { status, headers } = response;
            const kind = String(headers['content-type'] ?? '');
            if (status === 200 && /text\/html/i.test(kind)) {
              const csp = headers['content-security-policy'];
              assert.ok(csp, `${method} ${target} is text/html without a Content-Security-Policy`);
              assert.deepEqual(directives(csp), expectedCsp(`ws://${host}`));
            } else {
              const refused = status === 404 || [301, 302, 303, 307, 308].includes(status);
              assert.ok(refused, `${method} ${target}: status ${status} (${kind}) is neither the CSP-protected page nor a refusal`);
              if (status !== 404) assert.equal(headers.location, '/', 'a redirect leads to the application root');
            }
          }
        });
      });
    }
  }

  test('"/" itself is still served as the application page, with its CSP', async () => {
    await withServer({ boards: seed, appDir: HTML_APP }, async (env) => {
      const response = await rawHttp(env.port, { target: '/' });
      assert.equal(response.status, 200);
      assert.match(response.headers['content-type'], /text\/html/);
      assert.ok(response.text.includes('pairsketch-root'));
      assert.deepEqual(directives(response.headers['content-security-policy'] ?? ''), expectedCsp(`ws://127.0.0.1:${env.port}`));
    });
  });

  test('the default fixture application obeys the same law on /index.html', async () => {
    await withServer({ boards: seed }, async (env) => {
      const { status, headers } = await rawHttp(env.port, { target: '/index.html' });
      if (status === 200) assert.deepEqual(directives(headers['content-security-policy'] ?? ''), expectedCsp(`ws://127.0.0.1:${env.port}`));
      else assert.ok(status === 404 || (status >= 300 && status < 400), `status ${status}`);
    });
  });
});

describe('R-I2 permission bits of a board file survive a server write', { skip: process.platform === 'win32' }, () => {
  const wider = (mode, original) => (mode & 0o777 & ~original) !== 0;

  async function writeThroughServer(env, slug) {
    const { client, first } = await subscribe(env, slug);
    const before = await revisionOf(env, slug);
    client.send({ type: 'update', slug, appState: {}, elements: [...first.elements, rect('box-new', { index: idx(5) })] });
    await until(async () => (await revisionOf(env, slug)) === before + 1, { label: 'update written' });
  }

  test('a 0600 board is still 0600 after a client update', async () => {
    await withServer({ boards: { alpha: sceneText([rect('box-api', { index: idx(0) })], { pairsketchRevision: 1 }) } }, async (env) => {
      await chmod(boardPath(env, 'alpha'), 0o600);
      await writeThroughServer(env, 'alpha');
      const { mode } = await stat(boardPath(env, 'alpha'));
      assert.equal((mode & 0o777).toString(8), '600');
    });
  });

  test('a 0640 board is never made wider by the write', async () => {
    await withServer({ boards: { alpha: sceneText([rect('box-api', { index: idx(0) })], { pairsketchRevision: 1 }) } }, async (env) => {
      await chmod(boardPath(env, 'alpha'), 0o640);
      await writeThroughServer(env, 'alpha');
      const { mode } = await stat(boardPath(env, 'alpha'));
      assert.ok(!wider(mode, 0o640), `mode became ${(mode & 0o777).toString(8)}, wider than 640`);
    });
  });

  test('a write that merges an external change keeps the mode too', async () => {
    await withServer({ boards: { alpha: sceneText([rect('box-api', { index: idx(0) })], { pairsketchRevision: 1 }) } }, async (env) => {
      await chmod(boardPath(env, 'alpha'), 0o600);
      const { client, first } = await subscribe(env, 'alpha');
      await writeBoard(env, 'alpha', sceneText([rect('box-api', { index: idx(0) }), rect('box-agent', { index: idx(1) })], { pairsketchRevision: 1 }));
      await chmod(boardPath(env, 'alpha'), 0o600);
      await client.waitScene((m) => m.source === 'remote');
      client.send({ type: 'update', slug: 'alpha', appState: {}, elements: [...first.elements, rect('box-human', { index: idx(2) })] });
      await until(async () => liveIds((await readBoardJson(env, 'alpha')).elements).includes('box-human'), { label: 'update written' });
      const { mode } = await stat(boardPath(env, 'alpha'));
      assert.equal((mode & 0o777).toString(8), '600');
    });
  });
});

describe('R-I3 a stale full rewrite never undoes the human', () => {
  const moved = (over = {}) => rect('box-e1', { index: idx(0), version: 2, versionNonce: 5, x: 0, ...over });
  const other = () => rect('box-e2', { index: idx(1), version: 2, versionNonce: 5, x: 400 });
  const added = () => rect('box-e3', { index: idx(2), version: 1, versionNonce: 9, x: 800 });

  /** Boots at revision 5, then the human moves box-e1 to x = 300: the server writes revision 6. */
  async function humanMoves(env) {
    const { client, first } = await subscribe(env, 'alpha');
    const human = { ...elementOf(first.elements, 'box-e1'), x: 300, version: 3, versionNonce: 4 };
    client.send({ type: 'update', slug: 'alpha', appState: {}, elements: [human, elementOf(first.elements, 'box-e2')] });
    await until(async () => (await revisionOf(env, 'alpha')) === 6, { label: 'human move written' });
    const onDisk = elementOf((await readBoardJson(env, 'alpha')).elements, 'box-e1');
    assert.equal(onDisk.x, 300);
    assert.equal(onDisk.version, 3);
    return { client, human };
  }
  const start = () => ({ alpha: sceneText([moved(), other()], { pairsketchRevision: 5 }) });

  for (const [label, revision] of [['read at revision 5 (stale)', 5], ['without pairsketchRevision', undefined]]) {
    test(`a copy ${label}: the new element arrives, the human position of box-e1 stays, and it reaches the file`, async () => {
      await withServer({ boards: start() }, async (env) => {
        const { client, human } = await humanMoves(env);
        const mark = client.mark();
        // The agent rewrites the whole file from its old copy: box-e1 untouched at version 2.
        await writeBoard(env, 'alpha', sceneText([moved(), other(), added()], revision === undefined ? {} : { pairsketchRevision: revision }));
        const remote = await client.waitScene((m) => m.elements.some((e) => elementOf([e], 'box-e3')), { since: mark });
        const e1 = elementOf(remote.elements, 'box-e1');
        assert.equal(e1.x, 300, 'the stale copy moved box-e1 back over the human edit');
        assert.ok(e1.version >= 3, `box-e1 version ${e1.version} fell below the human version 3`);
        assert.equal(elementOf(remote.elements, 'box-e3').x, 800, 'the addition passes');

        // The next human edit (of another element) writes the file: it still holds the human box-e1.
        const local = reconcileSim([human], remote.elements);
        const e2 = { ...elementOf(local, 'box-e2'), x: 450, version: 3, versionNonce: 6 };
        client.send({ type: 'update', slug: 'alpha', appState: {}, elements: [elementOf(local, 'box-e1'), e2] });
        await until(async () => elementOf((await readBoardJson(env, 'alpha')).elements, 'box-e2')?.x === 450, { label: 'next human update written' });
        const { elements } = await readBoardJson(env, 'alpha');
        assert.equal(elementOf(elements, 'box-e1').x, 300, 'the file lost the human position of box-e1');
        assert.deepEqual(liveIds(elements), ['box-e1', 'box-e2', 'box-e3']);
      });
    });
  }

  test('counter-case: a surgical edit of a current copy that does not bump the version still applies', async () => {
    await withServer({ boards: start() }, async (env) => {
      const { client } = await humanMoves(env);
      const mark = client.mark();
      const file = await readBoardJson(env, 'alpha');
      const edited = file.elements.map((element) => (elementOf([element], 'box-e1') ? { ...element, x: 777 } : element));
      await writeBoard(env, 'alpha', sceneText(edited, { pairsketchRevision: 6 }));
      const remote = await client.waitScene((m) => elementOf(m.elements, 'box-e1')?.x === 777, { since: mark });
      assert.ok(elementOf(remote.elements, 'box-e1').version > 3, 'the unbumped edit must be bumped by the server');
    });
  });

  test('a stale copy keeps the agent edit of another element and the human edit of box-e1', async () => {
    await withServer({ boards: start() }, async (env) => {
      const { client } = await humanMoves(env);
      const mark = client.mark();
      await writeBoard(env, 'alpha', sceneText([moved(), { ...other(), x: 411 }], { pairsketchRevision: 5 }));
      const remote = await client.waitScene((m) => elementOf(m.elements, 'box-e2')?.x === 411, { since: mark });
      assert.equal(elementOf(remote.elements, 'box-e1').x, 300);
    });
  });
});

describe('R-M2 a log line is one printable line', () => {
  const NASTY = 'evil\n\u001b[31mred';
  const NASTY_TOO = 'second\r\n\u001b[0m\u0007bell';
  const unprintable = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]');

  test('element ids with a newline and an escape never reach the log raw', async () => {
    const dirty = { ...rect(NASTY, { index: idx(1) }), type: 'blob' };
    await withServer({ boards: { alpha: sceneText([rect('box-ok', { index: idx(0) }), dirty]) } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      const another = { ...rect(NASTY_TOO, { index: idx(2), version: 'x' }), type: 'blob' };
      await writeBoard(env, 'alpha', sceneText([rect('box-ok', { index: idx(0) }), dirty, another]));
      await client.waitScene((m) => m.source === 'remote');
      await sleep(300);
      assert.ok(env.lines.some((line) => line.includes('evil')), `no WARN mentions the first id: ${JSON.stringify(env.lines)}`);
      assert.ok(env.lines.some((line) => line.includes('second')), `no WARN mentions the second id: ${JSON.stringify(env.lines)}`);
      for (const line of env.lines) {
        assert.ok(!unprintable.test(line), `unprintable character in a log line: ${JSON.stringify(line)}`);
      }
    });
  });

  test('a repaired index of such an element is logged on one line as well', async () => {
    await withServer({ boards: { alpha: sceneText([rect('box-ok', { index: idx(0) })]) } }, async (env) => {
      const { client, first } = await subscribe(env, 'alpha');
      client.send({
        type: 'update', slug: 'alpha', appState: {},
        elements: [...first.elements, rect(NASTY, { index: 'a0' })],
      });
      await until(async () => (await readBoardJson(env, 'alpha')).elements.length === 2, { label: 'update written' });
      assert.ok(env.lines.some((line) => line.includes('evil')), `no WARN mentions the id: ${JSON.stringify(env.lines)}`);
      for (const line of env.lines) {
        assert.ok(!unprintable.test(line), `unprintable character in a log line: ${JSON.stringify(line)}`);
      }
    });
  });
});

describe('R-M5b the atomic write refuses a link as its target', () => {
  /** A temporary area holding a boards dir and, beside it, a file outside the dir. */
  async function area(fn) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'pairsketch-judge-link-'));
    try {
      return await fn(root);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  test('a target that is a symlink to a file outside the dir: rejected, link kept, outside bytes untouched', async () => {
    const { writeBoardAtomic } = await loadSrc('server/files.mjs');
    await area(async (root) => {
      const dir = path.join(root, 'boards');
      await mkdir(dir);
      const outside = path.join(root, 'outside.txt');
      await writeFile(outside, 'outside bytes\n');
      const target = path.join(dir, 'alpha.excalidraw');
      await symlink(outside, target);
      await assert.rejects(() => writeBoardAtomic(target, 'overwritten\n'));
      assert.ok((await lstat(target)).isSymbolicLink(), 'the link must still be a link');
      assert.equal(await readFile(outside, 'utf8'), 'outside bytes\n');
      assert.deepEqual(await readdir(dir), ['alpha.excalidraw'], 'no temporary file may be left behind');
    });
  });

  test('control: a regular file target is replaced', async () => {
    const { writeBoardAtomic } = await loadSrc('server/files.mjs');
    await area(async (root) => {
      const target = path.join(root, 'alpha.excalidraw');
      await writeFile(target, 'old\n');
      await writeBoardAtomic(target, 'new\n');
      assert.equal(await readFile(target, 'utf8'), 'new\n');
      assert.ok(!(await lstat(target)).isSymbolicLink());
    });
  });
});

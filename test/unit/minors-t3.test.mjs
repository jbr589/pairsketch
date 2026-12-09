// Judges for the minor findings carried over from T2 (plan T3 phase 3b):
//   - a very long arrow is linted without a RangeError (`Math.max(...xs)` overflows the stack),
//   - the flat SVG of a degenerate scene holds no `Infinity` and no `NaN`,
//   - `export --flat --desc <text>` writes `<desc>` after `<title>`, and no `<desc>` without it,
//   - the access token: the two residuals of T2 are qualified against ADR-015 section 4 (H14).
//     Both behaviours observed follow the ADR, so the judges below pin the ADR, not a change.

import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import { WebSocket } from 'ws';
import { loadScene, rect } from '../fixtures/unit/builders.mjs';
import { runCli, seedBoard, startServe, withDir } from '../fixtures/unit/cli-harness.mjs';
import { rawHttp } from '../fixtures/unit/server-harness.mjs';
import { box, flat, sceneWith, shape, words } from '../fixtures/export/export-kit.mjs';

const LONG = 200_000;

/** A well-formed arrow or line of `count` points, one unit apart on the x axis. */
function longLinear(type, count, over = {}) {
  const points = Array.from({ length: count }, (_, n) => [n, 0]);
  return { ...rect('long', { index: 'a0', width: count - 1, height: 0, ...over }), type, points };
}

/** `lintScene`, turning any throw into an assertion failure. */
async function lintOrFail(elements) {
  const { lintScene } = await loadScene();
  try {
    return lintScene({ elements, appState: {}, files: {} });
  } catch (error) {
    return assert.fail(`lintScene threw ${error?.constructor?.name}: ${error?.message}`);
  }
}

describe('lint: a very long arrow', () => {
  for (const type of ['arrow', 'line']) {
    test(`${type === "arrow" ? "an" : "a"} ${type} of ${LONG} points is linted without a RangeError, and cleanly`, async () => {
      const diagnostics = await lintOrFail([longLinear(type, LONG)]);
      assert.deepEqual(diagnostics.filter((d) => d.rule.startsWith('geometry/')), []);
    });
  }

  test('the box of a very long arrow is really computed: a wrong width is reported with the true one', async () => {
    const diagnostics = await lintOrFail([longLinear('arrow', LONG, { width: 10 })]);
    const found = diagnostics.filter((d) => d.rule === 'geometry/bbox-mismatch');
    assert.equal(found.length, 1);
    assert.match(found[0].message, new RegExp(`\\(${LONG - 1}\\)`));
  });

  test('exporting a very long arrow neither throws nor loses its points', async () => {
    const svg = (await flat(sceneWith([shape('arrow', 'long', { points: longLinear('arrow', LONG).points })]), {})).svg;
    assert.match(svg, new RegExp(`${LONG - 1},0`));
  });
});

/** Scenes whose arithmetic leaves the finite numbers: sums that overflow, sizes beyond range. */
const DEGENERATE = {
  'two boxes at the two ends of the double range': () => [box('a', { x: -1e308, width: 1 }), box('b', { x: 1e308, width: 1 })],
  'a box wider than the range allows': () => [box('a', { x: 1e308, width: 1.7e308 })],
  'a two-line text whose line height overflows': () => [words('t', 'a\nb', { fontSize: 1e300, lineHeight: 1e300 })],
  'an arrow that starts far out and runs further': () => [shape('arrow', 'ar', { x: 1e308, y: 0, points: [[0, 0], [1e308, 1e308]] })],
  'a text with an absurd font size': () => [words('t', 'hi', { fontSize: 1e308 })],
  'a box whose geometry is not numeric': () => [box('a', { x: 'NaN', y: null, width: 'abc', height: {} })],
};

describe('export --flat: a degenerate scene', () => {
  for (const [name, build] of Object.entries(DEGENERATE)) {
    test(`${name}: no Infinity, no NaN in the SVG`, async () => {
      const { svg } = await flat(sceneWith(build()), {});
      assert.ok(svg.startsWith('<svg ') && svg.trimEnd().endsWith('</svg>'), svg.slice(0, 80));
      assert.doesNotMatch(svg, /Infinity|NaN/);
      const root = /<svg [^>]*>/.exec(svg)[0];
      for (const name of ['width', 'height']) {
        const value = Number(new RegExp(` ${name}="([^"]*)"`).exec(root)?.[1]);
        assert.ok(Number.isFinite(value), `${name} of the root is not a finite number: ${root}`);
      }
      const box4 = /viewBox="([^"]*)"/.exec(root)?.[1].split(' ').map(Number);
      assert.ok(box4?.length === 4 && box4.every(Number.isFinite), `viewBox is not four finite numbers: ${root}`);
    });
  }
});

describe('export --flat --desc', () => {
  const scene = () => sceneWith([box('r1', { x: 100, y: 50, width: 200, height: 100 })], { name: 'Described board' });

  test('--desc puts the text in a <desc> right after the <title>', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'described', scene());
      const result = await runCli(['export', '--flat', file, '--desc', 'A box that stands for the API.']);
      assert.equal(result.code, 0, result.output);
      assert.match(result.stdout, /<\/title>\s*<desc>A box that stands for the API\.<\/desc>/);
      assert.equal(result.stdout.match(/<desc[ >]/g)?.length, 1);
    });
  });

  test('the text of --desc is escaped like the title', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'described', scene());
      const result = await runCli(['export', '--flat', file, '--desc', 'a < b & "c" > d']);
      assert.equal(result.code, 0, result.output);
      assert.match(result.stdout, /<desc>a &lt; b &amp; ("c"|&quot;c&quot;) &gt; d<\/desc>/);
    });
  });

  test('without --desc there is no <desc> at all', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'described', scene());
      const result = await runCli(['export', '--flat', file]);
      assert.equal(result.code, 0, result.output);
      assert.equal(result.stdout.includes('<desc'), false);
    });
  });

  test('--desc leaves the rest of the figure alone: same bytes once the <desc> is cut', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'described', scene());
      const plain = await runCli(['export', '--flat', file]);
      const described = await runCli(['export', '--flat', file, '--desc', 'text']);
      assert.equal(described.stdout.replace(/<desc>[^<]*<\/desc>/, ''), plain.stdout);
    });
  });
});

const TOKEN_ARGS = (file) => ['--token-file', file];
const PORT_OF = /:(\d+)\//;
const status = async (port, headers = {}) => (await rawHttp(port, { target: '/api/boards', headers })).status;
const bearer = (token) => ({ Authorization: `Bearer ${token}` });

describe('token residuals of T2, qualified against ADR-015 section 4 (H14)', () => {
  test('the generated token changes at each start, and the previous one is refused', async () => {
    await withDir(async ({ dir }) => {
      const first = await startServe(['--dir', dir, '--port', '0']);
      const firstToken = /#token=(\S+)$/.exec(first.firstLine)[1];
      await first.stop();
      const second = await startServe(['--dir', dir, '--port', '0']);
      try {
        const secondToken = /#token=(\S+)$/.exec(second.firstLine)[1];
        const port = Number(PORT_OF.exec(second.firstLine)[1]);
        assert.notEqual(firstToken, secondToken);
        assert.equal(await status(port, bearer(firstToken)), 401, 'the token of a previous run must be refused');
        assert.equal(await status(port, bearer(secondToken)), 200);
      } finally {
        await second.stop();
      }
    });
  });

  test('--token-file fixes the value across restarts (the ADR: the file sets the token); any other bearer, or none, is 401', async () => {
    await withDir(async ({ root, dir }) => {
      const tokenFile = path.join(root, 'token.txt');
      const fixed = 'R'.repeat(43);
      await writeFile(tokenFile, `${fixed}\n`);
      for (const round of [1, 2]) {
        const served = await startServe(['--dir', dir, '--port', '0', ...TOKEN_ARGS(tokenFile)]);
        try {
          const port = Number(PORT_OF.exec(served.firstLine)[1]);
          assert.ok(served.firstLine.endsWith(`#token=${fixed}`), `round ${round}: ${served.firstLine}`);
          assert.equal(await status(port, bearer(fixed)), 200, `round ${round}: the fixed token`);
          assert.equal(await status(port), 401, `round ${round}: no bearer`);
          assert.equal(await status(port, bearer('S'.repeat(43))), 401, `round ${round}: another bearer`);
        } finally {
          await served.stop();
        }
      }
    });
  });

  test('--no-token switches the check off everywhere: no 401 on /api (a bogus bearer included), a WebSocket needs no hello', async () => {
    await withDir(async ({ dir }) => {
      await seedBoard(dir, 'alpha', sceneWith([box('r1')]));
      const served = await startServe(['--dir', dir, '--port', '0', '--no-token']);
      try {
        const port = Number(PORT_OF.exec(served.firstLine)[1]);
        assert.equal(served.firstLine.includes('#token='), false);
        assert.equal(await status(port), 200);
        assert.equal(await status(port, bearer('bogus')), 200, 'a bearer is not even looked at');
        const message = await new Promise((resolve, reject) => {
          const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Origin: `http://127.0.0.1:${port}` } });
          const timer = setTimeout(() => { socket.terminate(); reject(new Error('no answer to a subscribe without hello')); }, 6000);
          socket.on('open', () => socket.send(JSON.stringify({ type: 'subscribe', slug: 'alpha' })));
          socket.on('message', (data) => { clearTimeout(timer); socket.close(); resolve(JSON.parse(String(data))); });
          socket.on('close', (code) => { clearTimeout(timer); reject(new Error(`closed with ${code} before any message`)); });
          socket.on('error', reject);
        });
        assert.equal(message.type, 'scene');
      } finally {
        await served.stop();
      }
    });
  });
});

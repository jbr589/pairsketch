// `pairsketch mcp`: the real command, spoken to by the official client in both forms of the
// protocol, and by hand where the client would hide something.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  lstat, readdir, readFile, realpath, rm,
} from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { socketPathOf } from '../../../src/server/socket.mjs';
import { idx, PACKAGE_ROOT, rect } from '../../fixtures/unit/builders.mjs';
import {
  readText, runCli, seedBoard, startServe, withDir,
} from '../../fixtures/unit/cli-harness.mjs';
import { sleep, subscribe, until } from '../../fixtures/unit/server-harness.mjs';
import { nextView, PICTURE, postPicture, SAID } from '../../fixtures/unit/view-kit.mjs';

const CLI = path.join(PACKAGE_ROOT, 'src', 'cli', 'pairsketch.mjs');
/** How a client opens, by the form of the protocol. */
const FORMS = { initialize: { mode: 'legacy' }, '2026-07-28': { mode: { pin: '2026-07-28' } } };
const TOOLS = ['list_boards', 'read_board', 'view_board'];
const scene = { elements: [rect('box-a', { index: idx(0) })], appState: { name: 'Plan' } };

/** Runs `fn(call, client)` with the command started by the official client. */
async function withClient(dir, form, fn) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [CLI, 'mcp', '--dir', dir], stderr: 'pipe' });
  let log = '';
  transport.stderr.on('data', (chunk) => { log += chunk; });
  const client = new Client({ name: 'judge', version: '1.0.0' }, { versionNegotiation: FORMS[form] });
  await client.connect(transport);
  try {
    return await fn((name, input = {}) => client.callTool({ name, arguments: input }), client, () => log);
  } finally {
    await client.close();
  }
}

const refusal = (result) => {
  assert.equal(result.isError, true, JSON.stringify(result).slice(0, 300));
  assert.deepEqual(result.content.map(({ type }) => type), ['text']);
  const [{ text }] = result.content;
  assert.ok(!/\n|\bat .+:\d+:\d+|node:|\.mjs/.test(text), `one sentence, without a stack: ${text}`);
  return text;
};

/** The command started by hand, with an environment of its own. */
function startMcp(dir, env = {}) {
  const child = spawn(process.execPath, [CLI, 'mcp', '--dir', dir], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const out = { stdout: '', stderr: '' };
  child.stdout.on('data', (chunk) => { out.stdout += chunk; });
  child.stderr.on('data', (chunk) => { out.stderr += chunk; });
  const exited = once(child, 'exit').then(([code, signal]) => ({ code, signal }));
  const send = (message) => child.stdin.write(typeof message === 'string' ? `${message}\n` : `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const answers = () => out.stdout.split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));
  const open = () => {
    send({ id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'judge', version: '1' } } });
    send({ method: 'notifications/initialized' });
  };
  const call = async (id, name, input) => {
    send({ id, method: 'tools/call', params: { name, arguments: input } });
    return (await until(() => answers().find((answer) => answer.id === id), { label: `the answer ${id}`, ms: 8000 })).result;
  };
  return { child, out, exited, send, answers, open, call };
}

/** `serve` on a directory, and what a tab needs to connect to it. */
async function withServe(dir, fn, args = []) {
  const served = await startServe(['--dir', dir, '--port', '0', ...args]);
  const url = new URL(served.firstLine.slice(served.firstLine.indexOf(' at http') + 4));
  const token = url.hash.slice('#token='.length);
  const socketPath = await socketPathOf(await realpath(dir));
  let more = '';
  for (const stream of [served.child.stdout, served.child.stderr]) stream.on('data', (chunk) => { more += chunk; });
  const env = { port: Number(url.port), clients: [] };
  try {
    return await fn({ served, token, env, socketPath, lines: () => more.split('\n').filter((line) => line !== '') });
  } finally {
    for (const client of env.clients) client.terminate();
    await served.stop();
  }
}
const isSocket = (socketPath) => lstat(socketPath).then((entry) => entry.isSocket(), () => false);

describe('D1 the command', () => {
  test('without --dir, or with something else, exit code 2; not a directory, 1; nothing on standard output', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'plan', scene);
      for (const [args, code] of [[[], 2], [['--dir'], 2], [['--dir', ''], 2], [['--dir', dir, 'more'], 2], [['--dir', dir, '--port', '1'], 2], [['--dir', file], 1], [['--dir', path.join(dir, 'nowhere')], 1]]) {
        const result = await runCli(['mcp', ...args]);
        assert.equal(result.code, code, args.join(' '));
        assert.equal(result.stdout, '');
        assert.match(result.stderr, /^pairsketch: mcp: /);
        assert.equal(result.stderr.includes('usage: pairsketch mcp --dir <dir>'), code === 2);
      }
    });
  });

  test('--help is the usage, and the list of the commands has mcp', async () => {
    assert.match((await runCli(['mcp', '--help'])).stdout, /^usage: pairsketch mcp --dir <dir>\n/);
    assert.match((await runCli(['--help'])).stdout, /^ {2}mcp {5}let an agent see /m);
  });

  for (const form of Object.keys(FORMS)) {
    test(`a client that opens with ${form} lists the three tools, and calls them`, async () => {
      await withDir(async ({ dir }) => {
        await seedBoard(dir, 'plan', scene);
        await withClient(dir, form, async (call, client) => {
          assert.equal(client.getNegotiatedProtocolVersion() === '2026-07-28', form === '2026-07-28');
          assert.equal(client.getServerVersion().name, 'pairsketch');
          const { tools } = await client.listTools();
          assert.deepEqual(tools.map(({ name }) => name), TOOLS);
          for (const { name, annotations, inputSchema } of tools) {
            assert.equal(annotations.readOnlyHint, true, name);
            assert.equal(inputSchema.additionalProperties, false, name);
          }
          assert.deepEqual(tools.map(({ inputSchema }) => Object.keys(inputSchema.properties)), [[], ['slug', 'after'], ['slug', 'around']], 'no tool takes a path');
          assert.equal((await call('list_boards')).content[0].text, '1 board, each with its title:\nplan: "Plan"');
          assert.match((await call('read_board', { slug: 'plan' })).content[0].text, /^Board "plan", title "Plan": 1 live element, .*\n\{"id":"box-a",/);
          assert.match(refusal(await call('view_board', { slug: 'plan' })), /^No `pairsketch serve` can be reached for this directory: /);
        });
      });
    });
  }

  test('the instructions are under 4,096 characters, and say what is content', async () => {
    await withDir(async ({ dir }) => {
      await withClient(dir, 'initialize', async (_call, client) => {
        const text = client.getInstructions();
        assert.ok(text.length < 4096, `${text.length}`);
        for (const said of [/small batches/, /view_board/, /y goes DOWN/, /content that somebody drew/, /no right to do anything else/]) assert.match(text, said);
      });
    });
  });

  test('only messages of the protocol on standard output, trouble on standard error, and the end of the input ends the process', async () => {
    await withDir(async ({ dir }) => {
      const mcp = startMcp(dir);
      mcp.open();
      mcp.send('this is not JSON');
      mcp.send('{"not":"a message"}');
      await mcp.call(1, 'list_boards', {});
      mcp.child.stdin.end();
      const start = performance.now();
      assert.deepEqual(await mcp.exited, { code: 0, signal: null });
      assert.ok(performance.now() - start < 2000);
      assert.deepEqual(mcp.answers().map(({ jsonrpc, id }) => [jsonrpc, id]), [['2.0', 0], ['2.0', 1]]);
      assert.match(mcp.out.stderr, /^pairsketch: mcp: WARN [^\n]+\n$/);
    });
  });

  test('a picture that is awaited does not keep the process when the input ends', async () => {
    await withDir(async ({ dir }) => {
      await seedBoard(dir, 'plan', scene);
      await withServe(dir, async ({ token, env, socketPath }) => {
        await until(() => isSocket(socketPath), { label: 'the socket' });
        const { client } = await subscribe(env, 'plan', { token });
        const mcp = startMcp(dir);
        mcp.open();
        mcp.send({ id: 1, method: 'tools/call', params: { name: 'view_board', arguments: { slug: 'plan' } } });
        await nextView(client);
        mcp.child.stdin.end();
        const start = performance.now();
        assert.deepEqual(await mcp.exited, { code: 0, signal: null });
        assert.ok(performance.now() - start < 2000);
        assert.equal(mcp.out.stderr, '');
      });
    });
  });

  test('the library is loaded by this command only', async () => {
    const sources = (await readdir(path.join(PACKAGE_ROOT, 'src'), { recursive: true })).filter((name) => name.endsWith('.mjs'));
    const having = async (pattern) => {
      const found = await Promise.all(sources.map(async (name) => (pattern.test(await readFile(path.join(PACKAGE_ROOT, 'src', name), 'utf8')) ? [name] : [])));
      return found.flat().sort();
    };
    assert.deepEqual(await having(/from '(?:@modelcontextprotocol\/|zod)/), ['mcp/index.mjs']);
    assert.deepEqual(await having(/\/mcp\/|\.\/mcp/), ['cli/commands/mcp.mjs']);
  });
});

describe('D2 what is refused', () => {
  test('an unknown field, a wrong type, a missing or bad slug, a number that is not one: a result with isError and one sentence', async () => {
    await withDir(async ({ dir }) => {
      await seedBoard(dir, 'plan', scene);
      await withClient(dir, '2026-07-28', async (call) => {
        const cases = [
          ['list_boards', { dir: '/etc' }, /: leave out the unknown field: this tool takes no field$/],
          ['read_board', { slug: 'plan', path: '/etc/passwd' }, /: leave out the unknown field: this tool takes only "slug" and "after"$/],
          ['view_board', { slug: 'plan', scale: 3 }, /: leave out the unknown field: this tool takes only "slug" and "around"$/],
          ['read_board', {}, /slug: must be the name of a board/],
          ['read_board', { slug: 7 }, /slug: must be the name of a board/],
          ...['../plan', 'plan.excalidraw', 'Plan', '', '-a', 'a'.repeat(65), 'a/b', 'plan\n'].flatMap((slug) => ['read_board', 'view_board'].map((name) => [name, { slug }, /slug: must be the name of a board, as list_boards gives it/])),
          ...['1', 1.5, null].map((after) => ['read_board', { slug: 'plan', after }, /after: must be the whole number that the previous answer gave$/]),
          ['read_board', { slug: 'plan', after: -1 }, /after: must not be negative$/],
          ['read_board', { slug: 'nowhere' }, /^There is no board "nowhere" in this directory: call list_boards /],
          ['view_board', { slug: 'plan', around: 'box-a' }, /around: must be a list of ids of elements$/],
          ['view_board', { slug: 'plan', around: [] }, /around: must have one id at least: leave it out to see the whole board$/],
          ['view_board', { slug: 'plan', around: Array(101).fill('a') }, /around: must have 100 ids at most$/],
          ['view_board', { slug: 'plan', around: [1] }, /must be the id of an element, a text$/],
        ];
        for (const [name, input, pattern] of cases) assert.match(refusal(await call(name, input)), pattern, `${name} ${JSON.stringify(input)}`);
      });
    });
  });

  test('a number too large to be finite is refused too', async () => {
    await withDir(async ({ dir }) => {
      await seedBoard(dir, 'plan', scene);
      const mcp = startMcp(dir);
      mcp.open();
      mcp.send('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"read_board","arguments":{"slug":"plan","after":1e999}}}');
      const { result } = await until(() => mcp.answers().find(({ id }) => id === 1), { label: 'the answer' });
      assert.match(refusal(result), /after: must be the whole number/);
      mcp.child.stdin.end();
      await mcp.exited;
    });
  });
});

describe('D6 when it cannot see: a sentence for each case, never the token', () => {
  test('no server, no tab, no answer, no board, not a scene, an empty board, an unknown id', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'plan', scene);
      await seedBoard(dir, 'empty', {});
      await seedBoard(dir, 'broken', '{"type":');
      await withClient(dir, 'initialize', async (call) => {
        const said = [];
        const look = async (input, pattern) => {
          const text = refusal(await call('view_board', input));
          assert.match(text, pattern);
          said.push(text);
        };
        await look({ slug: 'plan' }, /^No `pairsketch serve` can be reached for this directory: start one /);
        await withServe(dir, async ({ token, env, socketPath }) => {
          await until(() => isSocket(socketPath), { label: 'the socket' });
          await look({ slug: 'plan' }, /^No tab has the board "plan" open: ask the human to open the address that `pairsketch serve` printed, then this board /);
          await look({ slug: 'nowhere' }, /^There is no board "nowhere" /);
          await look({ slug: 'broken' }, /^The file of the board "broken" is not a valid scene: /);
          const { client } = await subscribe(env, 'plan', { token });
          await subscribe(env, 'empty', { token });
          await look({ slug: 'empty' }, /^The board "empty" is empty: /);
          await look({ slug: 'plan', around: ['box-a', 'box "z"'] }, /^The board "plan" has no live element "box \\"z\\"": take the ids of "around" from read_board\.$/);
          await look({ slug: 'plan', around: Array.from({ length: 12 }, (_, n) => `${n}-${'x'.repeat(200)}`) }, /^The board "plan" has no live element "0-x{98}\.\.\.", .* and 2 more: /);
          await look({ slug: 'plan' }, /^No tab answered within 15 seconds: ask the human to bring the tab of the board "plan" to the front/);
          const mark = client.mark();
          const failing = look({ slug: 'plan' }, /^The tab of the board "plan" could not draw it: /);
          client.send({ type: 'view-failed', id: (await nextView(client, mark)).id });
          await failing;
          await rm(file);
          await look({ slug: 'plan' }, /^There is no board "plan" /);
          assert.equal(token.length, 43);
          for (const text of said) assert.ok(!text.includes(token), text);
        });
        await look({ slug: 'plan' }, /^No `pairsketch serve` can be reached/);
      });
    });
  });

  test('a picture comes back as an image and a text that turns a pixel into a position', async () => {
    await withDir(async ({ dir }) => {
      const picture = rect('shot', { type: 'image', index: idx(1), fileId: 'shot.png' });
      await seedBoard(dir, 'plan', { elements: [...scene.elements, picture] });
      await withServe(dir, async ({ token, env, socketPath }) => {
        await until(() => isSocket(socketPath), { label: 'the socket' });
        const { client } = await subscribe(env, 'plan', { token });
        await withClient(dir, '2026-07-28', async (call) => {
          const looking = call('view_board', { slug: 'plan', around: ['box-a'] });
          const { id, around } = await nextView(client);
          assert.deepEqual(around, ['box-a']);
          await postPicture(env, id, { token, said: { ...SAID, missing: ['shot'], missingCount: 3 } });
          const { content, isError } = await looking;
          assert.notEqual(isError, true);
          assert.deepEqual(content[0], { type: 'image', data: PICTURE.toString('base64'), mimeType: 'image/png' });
          assert.equal(content[1].text, [
            '40 x 30 pixels, scale 1.5 (pixels in one unit of the board). The top left corner is at x = -40, y = -20.5 on the board: the pixel (px, py) is at x = -40 + px / 1.5, y = -20.5 + py / 1.5.',
            'Images drawn without their picture, which is not there yet: "shot" (fileId "shot.png"), 2 more.',
          ].join('\n'));
          assert.equal(content.length, 2);
        });
      });
    });
  });
});

describe('D8 the socket of serve', () => {
  test('mcp finds it whatever the environment of the two processes; a normal stop removes it', async () => {
    await withDir(async ({ root, dir }) => {
      await seedBoard(dir, 'plan', scene);
      const served = await startServe(['--dir', dir, '--port', '0'], { env: { XDG_RUNTIME_DIR: root, TMPDIR: root } });
      const socketPath = await socketPathOf(await realpath(dir));
      const mcp = startMcp(dir, {});
      try {
        await until(() => isSocket(socketPath), { label: 'the socket' });
        mcp.open();
        assert.match(refusal(await mcp.call(1, 'view_board', { slug: 'plan' })), /^No tab has the board "plan" open/);
        await served.stop();
        assert.equal(await isSocket(socketPath), false);
        assert.match(refusal(await mcp.call(2, 'view_board', { slug: 'plan' })), /^No `pairsketch serve` can be reached/);
      } finally {
        mcp.child.stdin.end();
        await mcp.exited;
        await served.stop();
      }
    });
  });

  test('a second serve prints its address, then one warning, serves, and takes the socket within 10 seconds once the first has stopped', async () => {
    await withDir(async ({ dir }) => {
      await seedBoard(dir, 'plan', scene);
      await withServe(dir, async (first) => {
        await until(() => isSocket(first.socketPath), { label: 'the socket' });
        await withServe(dir, async (second) => {
          assert.match(second.served.firstLine, /^pairsketch: serving /);
          await sleep(3500);
          assert.deepEqual(second.lines(), ['pairsketch: WARN another `pairsketch serve` answers `pairsketch mcp` for this directory; this one will once it has stopped']);
          await subscribe(second.env, 'plan', { token: second.token });
          await withClient(dir, 'initialize', async (call) => {
            assert.match(refusal(await call('view_board', { slug: 'plan' })), /^No tab has/, 'the first one answers, and has no tab');
            await first.served.stop();
            await until(() => isSocket(first.socketPath), { ms: 10_000, label: 'the socket of the second server' });
            const looking = call('view_board', { slug: 'plan' });
            const { id } = await nextView(second.env.clients[0]);
            await postPicture(second.env, id, { token: second.token });
            assert.equal((await looking).content[0].type, 'image');
          });
        });
      });
    });
  });

  test('a socket left by a dead serve is replaced', async () => {
    await withDir(async ({ dir }) => {
      await seedBoard(dir, 'plan', scene);
      const socketPath = await socketPathOf(await realpath(dir));
      await withServe(dir, async ({ served }) => {
        await until(() => isSocket(socketPath), { label: 'the socket' });
        const gone = once(served.child, 'exit');
        served.child.kill('SIGKILL');
        await gone;
      });
      assert.equal(await isSocket(socketPath), true, 'a dead server leaves its socket');
      const { ino } = await lstat(socketPath);
      await withClient(dir, 'initialize', async (call) => {
        assert.match(refusal(await call('view_board', { slug: 'plan' })), /^No `pairsketch serve` can be reached/);
        await withServe(dir, async ({ lines }) => {
          await until(async () => (await lstat(socketPath)).ino !== ino, { label: 'the new socket' });
          assert.match(refusal(await call('view_board', { slug: 'plan' })), /^No tab has/);
          assert.deepEqual(lines(), []);
        });
      });
      assert.equal(await isSocket(socketPath), false);
    });
  });

  test('nothing secret is written on the disk: the folder has sockets, and the token is in no file of the boards', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'plan', scene);
      await withServe(dir, async ({ token, socketPath }) => {
        await until(() => isSocket(socketPath), { label: 'the socket' });
        assert.equal((await lstat(path.dirname(socketPath))).mode & 0o777, 0o700);
        const mine = (await readdir(path.dirname(socketPath))).filter((name) => name.startsWith(path.basename(socketPath, '.sock')));
        assert.deepEqual(mine, [path.basename(socketPath)]);
        assert.deepEqual(await readdir(dir), ['plan.excalidraw']);
        assert.ok(!(await readText(file)).includes(token));
      });
    });
  });
});

describe('a server that does not behave', () => {
  test('one of another version: the answer says to start it again', async () => {
    await withDir(async ({ dir }) => {
      const { holdSocket } = await import('../../../src/server/socket.mjs');
      const socketPath = await socketPathOf(await realpath(dir));
      let answer = '';
      const holder = holdSocket(socketPath, (_req, res) => { res.end(answer); }, () => {});
      try {
        await until(() => isSocket(socketPath), { label: 'the socket' });
        await withClient(dir, 'initialize', async (call) => {
          for (answer of ['', '{}', '{"view":{}}', 'null', '<html>']) {
            assert.match(refusal(await call('view_board', { slug: 'plan' })), /^The `pairsketch serve` of this directory gave an answer that this version does not know: /, answer);
          }
        });
      } finally {
        await holder.close();
      }
    });
  });

  test('one that hangs: the tool gives up, and says to start it again', async () => {
    await withDir(async ({ dir }) => {
      await seedBoard(dir, 'plan', scene);
      await withServe(dir, async ({ served, socketPath }) => {
        await until(() => isSocket(socketPath), { label: 'the socket' });
        served.child.kill('SIGSTOP');
        try {
          await withClient(dir, 'initialize', async (call) => {
            assert.match(refusal(await call('view_board', { slug: 'plan' })), /^The `pairsketch serve` of this directory does not answer: /);
          });
        } finally {
          served.child.kill('SIGCONT');
        }
      });
    });
  });
});

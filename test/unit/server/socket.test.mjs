// The Unix socket of `pairsketch mcp`: its place, its folder, and which server has it.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmod, lstat, mkdir, mkdtemp, readdir, rm, symlink, writeFile,
} from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { sha256 } from '../../../src/server/files.mjs';
import { folderProblem, holdSocket, socketPathOf } from '../../../src/server/socket.mjs';
import { sleep, until, withServer } from '../../fixtures/unit/server-harness.mjs';

async function withArea(fn) {
  const area = await mkdtemp(path.join(os.tmpdir(), 'pairsketch-socket-'));
  const held = [];
  const lines = [];
  /** A holder whose answer is `name`; its log lines go to `lines`, after its name. */
  const hold = (socketPath, name) => {
    const holder = holdSocket(socketPath, (_req, res) => res.end(name), (line) => lines.push(`${name}: ${line}`));
    held.push(holder);
    return holder;
  };
  try {
    return await fn({ area, folder: path.join(area, 'pairsketch'), socketPath: path.join(area, 'pairsketch', 'a.sock'), hold, lines });
  } finally {
    for (const holder of held) await holder.close();
    await rm(area, { recursive: true, force: true });
  }
}

/** Who answers at a socket, or the code of the error. */
const whoAnswers = (socketPath) => new Promise((resolve) => {
  http.get({ socketPath, path: '/', agent: false }, (response) => {
    let text = '';
    response.on('data', (chunk) => { text += chunk; });
    response.on('end', () => resolve(text));
  }).on('error', (error) => resolve(error.code));
});
const answeredBy = (socketPath, name, ms = 2000) => until(async () => await whoAnswers(socketPath) === name, { ms, label: `${name} at the socket` });

/** Leaves the socket of a process that died without closing it. */
async function leaveDeadSocket(socketPath) {
  const child = spawn(process.execPath, ['-e', `require('node:net').createServer().listen(${JSON.stringify(socketPath)}, () => console.log('up'))`], { stdio: ['ignore', 'pipe', 'inherit'] });
  await once(child.stdout, 'data');
  child.kill('SIGKILL');
  await once(child, 'exit');
  assert.equal(await whoAnswers(socketPath), 'ECONNREFUSED');
}

describe('the place of the socket', () => {
  test('the runtime folder of the user when there is one, else a folder of /tmp; the name is the digest of the directory', async () => {
    await withArea(async ({ area }) => {
      const uid = String(process.getuid());
      const name = `${sha256('/some/boards').slice(0, 32)}.sock`;
      const places = { runtime: path.join(area, 'run'), temporary: path.join(area, 'tmp') };
      const fallback = path.join(area, 'tmp', `pairsketch-${uid}`, name);
      assert.equal(await socketPathOf('/some/boards', places), fallback);
      await mkdir(path.join(area, 'run'));
      await writeFile(path.join(area, 'run', uid), '');
      assert.equal(await socketPathOf('/some/boards', places), fallback, 'a file is not a runtime folder');
      await rm(path.join(area, 'run', uid));
      await mkdir(path.join(area, 'run', uid));
      assert.equal(await socketPathOf('/some/boards', places), path.join(area, 'run', uid, 'pairsketch', name));
      assert.notEqual(await socketPathOf('/other/boards', places), await socketPathOf('/some/boards', places));
    });
  });

  test('the environment changes nothing', async () => {
    const before = await socketPathOf('/some/boards');
    const { XDG_RUNTIME_DIR: runtime, TMPDIR: temporary } = process.env;
    try {
      process.env.XDG_RUNTIME_DIR = '/elsewhere';
      process.env.TMPDIR = '/elsewhere';
      assert.equal(await socketPathOf('/some/boards'), before);
    } finally {
      for (const [name, value] of Object.entries({ XDG_RUNTIME_DIR: runtime, TMPDIR: temporary })) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  test('a folder is used when it is a real directory of the user with the mode 0700, and only then', async () => {
    await withArea(async ({ area, folder }) => {
      await mkdir(folder, { mode: 0o700 });
      assert.equal(await folderProblem(folder), null);
      for (const mode of [0o701, 0o710, 0o600]) {
        await chmod(folder, mode);
        assert.equal(await folderProblem(folder), 'does not have the mode 0700', mode.toString(8));
      }
      await chmod(folder, 0o700);
      await symlink(folder, path.join(area, 'link'));
      assert.equal(await folderProblem(path.join(area, 'link')), 'is not a real directory');
      if (process.getuid() !== 0) assert.equal(await folderProblem('/'), 'belongs to another user');
    });
  });
});

describe('the life of the socket', () => {
  test('the folder is made with the mode 0700, one socket is in it, and closing removes it', async () => {
    await withArea(async ({ folder, socketPath, hold, lines }) => {
      const holder = hold(socketPath, 'first');
      await answeredBy(socketPath, 'first');
      assert.equal((await lstat(folder)).mode & 0o777, 0o700);
      assert.deepEqual(await readdir(folder), ['a.sock']);
      await holder.close();
      assert.deepEqual(await readdir(folder), []);
      assert.deepEqual(lines, []);
    });
  });

  test('the socket of a dead server is replaced, without a word', async () => {
    await withArea(async ({ folder, socketPath, hold, lines }) => {
      await mkdir(folder, { mode: 0o700 });
      await leaveDeadSocket(socketPath);
      hold(socketPath, 'next');
      await answeredBy(socketPath, 'next');
      assert.deepEqual(lines, []);
      assert.deepEqual(await readdir(folder), ['a.sock']);
    });
  });

  test('a second server warns once, leaves the socket alone, and takes it within 10 seconds once the first has stopped', async () => {
    await withArea(async ({ socketPath, hold, lines }) => {
      const first = hold(socketPath, 'first');
      await answeredBy(socketPath, 'first');
      hold(socketPath, 'second');
      // Long enough for the second one to look again.
      await sleep(4000);
      assert.equal(await whoAnswers(socketPath), 'first');
      const warning = 'second: pairsketch: WARN another `pairsketch serve` answers `pairsketch mcp` for this directory; this one will once it has stopped';
      assert.deepEqual(lines, [warning]);
      await first.close();
      await answeredBy(socketPath, 'second', 10_000);
      await until(() => lines.length > 1, { label: 'the line of the second server' });
      assert.deepEqual(lines, [warning, 'second: pairsketch: this server now answers `pairsketch mcp`']);
    });
  });

  test('closing a server that never had the socket leaves the one of the other', async () => {
    await withArea(async ({ socketPath, hold }) => {
      hold(socketPath, 'first');
      await answeredBy(socketPath, 'first');
      const second = hold(socketPath, 'second');
      await sleep(200);
      await second.close();
      assert.equal(await whoAnswers(socketPath), 'first');
    });
  });

  test('of two servers that replace a dead one at once, one has the socket in the end, and closing the other leaves it', async () => {
    await withArea(async ({ folder, socketPath, hold }) => {
      await mkdir(folder, { mode: 0o700 });
      await leaveDeadSocket(socketPath);
      const holders = { one: hold(socketPath, 'one'), two: hold(socketPath, 'two') };
      await sleep(4000);
      const winner = await whoAnswers(socketPath);
      const loser = winner === 'one' ? 'two' : 'one';
      assert.ok(winner in holders, winner);
      await holders[loser].close();
      assert.equal(await whoAnswers(socketPath), winner);
      assert.deepEqual(await readdir(folder), ['a.sock']);
    });
  });

  test('closing a server whose socket was replaced meanwhile leaves the new one', async () => {
    await withArea(async ({ socketPath, hold }) => {
      const first = hold(socketPath, 'first');
      await answeredBy(socketPath, 'first');
      await rm(socketPath);
      hold(socketPath, 'second');
      await answeredBy(socketPath, 'second');
      await first.close();
      assert.equal(await whoAnswers(socketPath), 'second');
    });
  });

  test('a socket that something else removed is made again', async () => {
    await withArea(async ({ socketPath, hold, lines }) => {
      hold(socketPath, 'first');
      await answeredBy(socketPath, 'first');
      await rm(socketPath);
      await answeredBy(socketPath, 'first', 10_000);
      assert.deepEqual(lines, []);
    });
  });

  test('a folder that others can enter is not used: one warning, and the socket opens once it is right', async () => {
    await withArea(async ({ folder, socketPath, hold, lines }) => {
      await mkdir(folder);
      await chmod(folder, 0o755);
      hold(socketPath, 'first');
      await sleep(4000);
      assert.deepEqual(lines, [`first: pairsketch: WARN cannot open the socket of \`pairsketch mcp\`: ${folder} does not have the mode 0700`]);
      assert.deepEqual(await readdir(folder), []);
      await chmod(folder, 0o700);
      await answeredBy(socketPath, 'first', 10_000);
    });
  });

  test('a socket that cannot be opened is said with the code of the error', async () => {
    await withArea(async ({ folder, socketPath, hold, lines }) => {
      await mkdir(path.join(socketPath, 'inside'), { recursive: true });
      await chmod(folder, 0o700);
      hold(socketPath, 'first');
      await until(() => lines.length > 0, { label: 'the warning' });
      assert.match(lines[0], /^first: pairsketch: WARN cannot open the socket of `pairsketch mcp` \((EISDIR|ENOTEMPTY|EEXIST)\)$/);
      assert.deepEqual(await readdir(folder), ['a.sock'], 'nothing else is left there');
    });
  });
});

describe('createServer', () => {
  test('opens the socket it is given, and closing the server removes it', async () => {
    await withArea(async ({ socketPath }) => {
      await withServer({ socketPath }, async () => {
        await until(async () => await whoAnswers(socketPath) === '{"error":"not found"}\n', { label: 'the socket' });
      });
      assert.equal(await whoAnswers(socketPath), 'ENOENT');
    });
  });

  test('opens none without a path', async () => {
    await withServer({}, async (env) => {
      await sleep(300);
      assert.equal(await whoAnswers(await socketPathOf(env.dir)), 'ENOENT');
      assert.deepEqual(env.lines, []);
    });
  });
});

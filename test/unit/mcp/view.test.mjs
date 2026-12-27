// The way of `view_board` to the server: a socket that is not there, not safe, or cut short.

import assert from 'node:assert/strict';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { describe, test } from 'node:test';
import { Refusal } from '../../../src/mcp/refusal.mjs';
import { viewBoard } from '../../../src/mcp/view.mjs';
import { withDir } from '../../fixtures/unit/cli-harness.mjs';

/** Runs `fn(look, seen)` with a server whose answer is `handler`, in a folder of the given mode. */
const withSocket = (handler, fn, mode = 0o700) => withDir(async ({ root }) => {
  const folder = path.join(root, 'sockets');
  await mkdir(folder);
  await chmod(folder, mode);
  const socketPath = path.join(folder, 'a.sock');
  const seen = [];
  const server = http.createServer((req, res) => { seen.push(req.url); handler(req, res); });
  await new Promise((resolve) => { server.listen(socketPath, resolve); });
  try {
    await fn(() => viewBoard(socketPath, 'plan', undefined, new AbortController().signal), seen);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => { server.close(resolve); });
  }
});
const refused = (work, pattern) => assert.rejects(work, (error) => error instanceof Refusal && pattern.test(error.message));

describe('view_board and the socket', () => {
  test('no folder, or no socket in it: no serve can be reached', async () => {
    await withDir(async ({ root }) => {
      const socketPath = path.join(root, 'sockets', 'a.sock');
      const look = () => viewBoard(socketPath, 'plan', undefined, new AbortController().signal);
      await refused(look(), /^No `pairsketch serve` can be reached for this directory: /);
      await mkdir(path.dirname(socketPath), { mode: 0o700 });
      await refused(look(), /^No `pairsketch serve` can be reached for this directory: /);
    });
  });

  test('a folder that others can enter, or that is a file, is not used', async () => {
    await withSocket((_req, res) => res.end('{}'), async (look, seen) => {
      await refused(look(), /^The folder of the sockets is not safe to use \(.*sockets does not have the mode 0700\): ask the human to remove it, /);
      assert.deepEqual(seen, [], 'nothing is asked of it');
    }, 0o755);
    await withDir(async ({ root }) => {
      await writeFile(path.join(root, 'sockets'), '');
      await refused(viewBoard(path.join(root, 'sockets', 'a.sock'), 'plan', undefined, new AbortController().signal), /sockets is not a real directory\): /);
    });
  });

  test('a server that goes away before its answer, or in the middle of it: it stopped meanwhile', async () => {
    for (const handler of [
      (req) => req.socket.destroy(),
      (req, res) => { res.writeHead(200, { 'Content-Length': 100 }); res.write('{"view":'); setTimeout(() => req.socket.destroy(), 50); },
    ]) {
      await withSocket(handler, async (look, seen) => {
        await refused(look(), /^The `pairsketch serve` of this directory stopped meanwhile: /);
        assert.deepEqual(seen, ['/view']);
      });
    }
  });
});

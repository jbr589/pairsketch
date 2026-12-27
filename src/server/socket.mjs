// The Unix socket between `pairsketch serve` and `pairsketch mcp`: where it is, who may use it,
// and which server has it. One socket per directory of boards, in a folder that only the user can
// enter: whoever reaches it is the user, so it needs no token, and no web page can speak to it.

import { randomBytes } from 'node:crypto';
import { lstat, mkdir, rename, unlink } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { sha256 } from './files.mjs';

/** Hexadecimal digits of the digest that names a socket. */
const NAME_DIGITS = 32;
/** Between two looks at the socket: a server that waits for it takes it within that time. */
const CHECK_EVERY_MS = 3_000;
/** A server that does not even accept a connection within this time is busy, not dead. */
const PROBE_TIMEOUT_MS = 1_000;

/** @returns {number} -1 on a system without user ids, which owns nothing */
const userId = () => process.getuid?.() ?? -1;

/**
 * The socket of a directory of boards. Nothing is read from the environment: an MCP client starts
 * `pairsketch mcp` with a few variables only, and the two processes would look in two places.
 * @param {string} rootReal the real path of the directory
 * @param {{ runtime?: string, temporary?: string }} [places] for the tests
 * @returns {Promise<string>}
 */
export async function socketPathOf(rootReal, { runtime = '/run/user', temporary = '/tmp' } = {}) {
  const uid = userId();
  const own = path.join(runtime, String(uid));
  const entry = await lstat(own).catch(() => null);
  const folder = entry !== null && entry.isDirectory() && entry.uid === uid
    ? path.join(own, 'pairsketch')
    : path.join(temporary, `pairsketch-${uid}`);
  return path.join(folder, `${sha256(rootReal).slice(0, NAME_DIGITS)}.sock`);
}

/**
 * Why the folder of the sockets cannot be used, in words after its name, or null when it can: a
 * real directory of the user, that nobody else can enter. Both sides ask, before anything else.
 * @param {string} folder
 * @returns {Promise<string | null>}
 */
export async function folderProblem(folder) {
  const entry = await lstat(folder);
  if (!entry.isDirectory()) return 'is not a real directory';
  if (entry.uid !== userId()) return 'belongs to another user';
  return (entry.mode & 0o777) === 0o700 ? null : 'does not have the mode 0700';
}

/**
 * Whether a server answers at a socket. Only a refused connection says that it is dead.
 * @param {string} socketPath
 * @returns {Promise<boolean>}
 */
function isAnswered(socketPath) {
  return new Promise((resolve) => {
    const socket = net.connect(socketPath);
    /** @param {boolean} answered */
    const settle = (answered) => {
      socket.destroy();
      resolve(answered);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS, () => settle(true));
    socket.once('connect', () => settle(true));
    socket.once('error', (error) => settle(!['ECONNREFUSED', 'ENOENT'].includes(String(/** @type {any} */ (error).code))));
  });
}

/**
 * Serves HTTP on a socket for as long as this server lives, whatever happens to it: a socket that
 * another live server has is taken once that server has stopped, one left by a dead server is
 * replaced, and one that a cleaner removed is made again. Trouble is said in one line, once.
 * @param {string} socketPath
 * @param {import('node:http').RequestListener} handler
 * @param {(line: string) => void} log
 * @returns {{ close(): Promise<void> }}
 */
export function holdSocket(socketPath, handler, log) {
  /** @type {{ server: import('node:http').Server, ino: number } | null} */
  let held = null;
  let warned = false;
  let stopped = false;
  /** @type {any} */
  let timer = null;

  /** Whether the socket at the path is still the one of this server. @param {number} ino */
  const isOurs = async (ino) => (await lstat(socketPath).catch(() => null))?.ino === ino;

  /** @param {import('node:http').Server} server */
  const shut = (server) => new Promise((resolve) => {
    server.close(() => resolve(undefined));
    server.closeAllConnections();
  });

  /** @returns {Promise<string | null>} why this server does not have the socket, or null when it does */
  async function take() {
    const folder = path.dirname(socketPath);
    await mkdir(folder, { mode: 0o700 }).catch((error) => {
      if (error?.code !== 'EEXIST') throw error;
    });
    const problem = await folderProblem(folder);
    if (problem !== null) return `cannot open the socket of \`pairsketch mcp\`: ${folder} ${problem}`;
    if (await isAnswered(socketPath)) return 'another `pairsketch serve` answers `pairsketch mcp` for this directory; this one will once it has stopped';
    // Under a name of its own first: Node removes the name it listened on when it closes, which
    // must never be the one of a server that came after.
    const temporary = `${socketPath}.${randomBytes(4).toString('hex')}`;
    const server = http.createServer(handler);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(temporary, () => {
        server.off('error', reject);
        resolve(undefined);
      });
    });
    try {
      const { ino } = await lstat(temporary);
      await rename(temporary, socketPath);
      held = { server, ino };
    } catch (error) {
      await shut(server);
      throw error;
    }
    return null;
  }

  async function check() {
    if (held !== null) {
      if (await isOurs(held.ino)) return;
      const { server } = held;
      held = null;
      await shut(server);
    }
    const problem = await take().catch((error) => `cannot open the socket of \`pairsketch mcp\` (${error?.code ?? error})`);
    if (problem === null) {
      if (warned) log('pairsketch: this server now answers `pairsketch mcp`');
      warned = false;
    } else if (!warned) {
      warned = true;
      log(`pairsketch: WARN ${problem}`);
    }
  }

  /** @returns {Promise<void>} */
  const round = () => check().finally(() => {
    if (!stopped) timer = setTimeout(() => { work = round(); }, CHECK_EVERY_MS);
  });
  let work = round();

  return {
    async close() {
      stopped = true;
      clearTimeout(timer);
      await work;
      if (held === null) return;
      const { server, ino } = held;
      held = null;
      if (await isOurs(ino)) await unlink(socketPath).catch(() => {});
      await shut(server);
    },
  };
}

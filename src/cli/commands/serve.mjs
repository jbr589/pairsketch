// `pairsketch serve`: serves a directory of scenes to the browser.

import { randomBytes } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createServer, normalizeOrigin } from '../../server/index.mjs';
import { socketPathOf } from '../../server/socket.mjs';

/** @typedef {{ stdout: (text: string) => void, stderr: (text: string) => void }} CliIo */

const APP_DIR = fileURLToPath(new URL('../../../dist/app', import.meta.url));
const LISTEN_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const MIN_TOKEN_LENGTH = 32;

const USAGE = `usage: pairsketch serve --dir <dir> [options]

options:
  --dir <dir>             directory of .excalidraw scenes (required)
  --host <host>           127.0.0.1 (default), ::1 or localhost
  --port <port>           default 4747, 0 = any free port
  --allowed-origin <o>    one more allowed origin (repeatable)
  --no-token              do not require an access token
  --token-file <file>     read the access token from a file
  --poll-interval <ms>    polling interval, default 1000
  --no-watch              poll only, never watch the directory
  --locked                start with the boards locked (read only)

environment:
  PAIRSKETCH_TOKEN        access token (at least ${MIN_TOKEN_LENGTH} characters)
`;

/** A usage error: reported with the usage text, exit code 2. */
class UsageError extends Error {}

/**
 * @param {string | undefined} text
 * @param {string} flag
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function integerOption(text, flag, min, max) {
  if (text === undefined || !/^\d+$/.test(text)) throw new UsageError(`${flag} needs a whole number`);
  const value = Number(text);
  if (value < min || value > max) throw new UsageError(`${flag} must be between ${min} and ${max}`);
  return value;
}

/**
 * Settles the access token: `--token-file`, then the environment, then a random one.
 * @param {{ noToken: boolean, tokenFile?: string }} choice
 * @returns {Promise<string | null>}
 */
async function settleToken({ noToken, tokenFile }) {
  if (noToken) {
    if (tokenFile !== undefined) throw new UsageError('--no-token and --token-file exclude each other');
    return null;
  }
  /** @type {string | undefined} */
  let given;
  if (tokenFile !== undefined) {
    try {
      given = (await readFile(tokenFile, 'utf8')).trim();
    } catch {
      throw new Error(`cannot read the token file ${tokenFile}`);
    }
  } else if (process.env['PAIRSKETCH_TOKEN'] !== undefined && process.env['PAIRSKETCH_TOKEN'] !== '') {
    given = process.env['PAIRSKETCH_TOKEN'].trim();
  }
  if (given === undefined) return randomBytes(32).toString('base64url');
  if (given.length < MIN_TOKEN_LENGTH) {
    throw new UsageError(`the token must hold at least ${MIN_TOKEN_LENGTH} characters`);
  }
  // An HTTP client cannot present a token with white space or a control character.
  if (/[\s\u0000-\u001f\u007f-\u009f]/.test(given)) {
    throw new UsageError('the token must not contain white space or control characters');
  }
  return given;
}

/**
 * @param {string[]} argv
 * @param {CliIo} io
 * @returns {Promise<number>} exit code: 0 ok, 1 refusal, 2 usage
 */
export async function run(argv, io) {
  /** @type {ReturnType<typeof createServer> | null} */
  let server = null;
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        dir: { type: 'string' },
        host: { type: 'string' },
        port: { type: 'string' },
        'allowed-origin': { type: 'string', multiple: true },
        'no-token': { type: 'boolean' },
        'token-file': { type: 'string' },
        'poll-interval': { type: 'string' },
        'no-watch': { type: 'boolean' },
        locked: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
    if (values.help === true) {
      io.stdout(USAGE);
      return 0;
    }
    if (positionals.length > 0) throw new UsageError(`unexpected argument: ${positionals[0]}`);
    const { dir } = values;
    if (dir === undefined || dir === '') throw new UsageError('--dir is required');
    const { host: hostOption } = values;
    const host = hostOption ?? '127.0.0.1';
    if (!LISTEN_HOSTS.has(host)) throw new UsageError(`--host must be one of ${[...LISTEN_HOSTS].join(', ')}`);
    const port = values.port === undefined ? 4747 : integerOption(values.port, '--port', 0, 65535);
    const pollIntervalMs =
      values['poll-interval'] === undefined ? 1000 : integerOption(values['poll-interval'], '--poll-interval', 1, 3_600_000);
    const allowedOrigins = (values['allowed-origin'] ?? []).map((origin) => {
      const normalized = normalizeOrigin(origin);
      if (normalized === null) throw new UsageError(`invalid --allowed-origin: ${origin}`);
      return normalized;
    });
    const token = await settleToken({ noToken: values['no-token'] === true, tokenFile: values['token-file'] });

    const root = path.resolve(dir);
    let isDirectory = false;
    try {
      isDirectory = (await stat(root)).isDirectory();
    } catch {
      // reported below
    }
    if (!isDirectory) throw new Error(`not a directory: ${dir}`);

    server = createServer({
      dir: root,
      appDir: APP_DIR,
      host,
      port,
      token,
      allowedOrigins,
      pollIntervalMs,
      watch: values['no-watch'] !== true,
      locked: values.locked === true,
      socketPath: await socketPathOf(await realpath(root)),
      log: (line) => io.stderr(`${line}\n`),
    });
    const { url } = await server.listen();
    io.stdout(`pairsketch: serving ${root} at ${url}/${token === null ? '' : `#token=${encodeURIComponent(token)}`}\n`);

    await new Promise((resolve) => {
      const stop = () => resolve(undefined);
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
    await server.close();
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr(`pairsketch: serve: ${error.message}\n${USAGE}`);
      return 2;
    }
    const { code, message } = /** @type {{ code?: string, message?: string }} */ (error ?? {});
    // parseArgs reports an unknown or malformed option with an ERR_PARSE_ARGS code.
    if (typeof code === 'string' && code.startsWith('ERR_PARSE_ARGS')) {
      io.stderr(`pairsketch: serve: ${message}\n${USAGE}`);
      return 2;
    }
    io.stderr(`pairsketch: serve: ${message ?? String(error)}\n`);
    if (server !== null) await server.close().catch(() => {});
    return 1;
  }
}

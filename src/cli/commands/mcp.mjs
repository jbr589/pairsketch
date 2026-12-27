// `pairsketch mcp`: serves MCP over stdio, for an agent that sees and draws on the boards of a directory.

import { realpath, stat } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { serveMcp } from '../../mcp/index.mjs';

/** @typedef {{ stdout: (text: string) => void, stderr: (text: string) => void }} CliIo */

const USAGE = `usage: pairsketch mcp --dir <dir>

An MCP server over stdio, started by an MCP client: it lists, reads and shows the boards of the
directory, creates them and draws on them. To show one, it needs \`pairsketch serve\` on the same
directory, and the board open in a browser; the rest needs neither.

options:
  --dir <dir>   directory of .excalidraw scenes (required)
`;

/**
 * @param {string[]} argv
 * @param {CliIo} io
 * @returns {Promise<number>} exit code: 0 ok, 1 refusal, 2 usage
 */
export async function run(argv, io) {
  /** @param {string} message */
  const usageError = (message) => {
    io.stderr(`pairsketch: mcp: ${message}\n${USAGE}`);
    return 2;
  };
  /** @type {{ values: { dir?: string, help?: boolean }, positionals: string[] }} */
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { dir: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    });
  } catch (error) {
    return usageError(error instanceof Error ? error.message : String(error));
  }
  const { values: { dir, help }, positionals } = parsed;
  if (help === true) {
    io.stdout(USAGE);
    return 0;
  }
  if (positionals.length > 0) return usageError(`unexpected argument: ${positionals[0]}`);
  if (dir === undefined || dir === '') return usageError('--dir is required');
  const isDirectory = await stat(dir).then((entry) => entry.isDirectory(), () => false);
  if (!isDirectory) {
    io.stderr(`pairsketch: mcp: not a directory: ${dir}\n`);
    return 1;
  }
  await serveMcp({ root: await realpath(dir), log: (line) => io.stderr(`${line}\n`) });
  return 0;
}

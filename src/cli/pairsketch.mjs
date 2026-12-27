#!/usr/bin/env node
// Command dispatcher: a closed table of commands, each loaded lazily so that
// a missing or broken command module never breaks the others.

import { fileURLToPath } from 'node:url';

const COMMANDS = new Set(['serve', 'new', 'add', 'lint', 'prune', 'export', 'mcp']);

const USAGE = `usage: pairsketch <command> [options]

commands:
  serve   serve a directory of scenes to the browser
  new     create an empty scene file
  add     add a shape or an image to a scene file
  lint    check (or fix) scene files
  prune   remove the image files that a scene no longer uses
  export  export a scene as a flat SVG (--flat), its history as frames (--frames) or a complete copy (--full)
  mcp     let an agent see the boards of a directory, and draw on them (MCP server over stdio)
`;

/**
 * @typedef {object} CliIo
 * @property {(text: string) => void} stdout
 * @property {(text: string) => void} stderr
 */

/** @type {CliIo} */
const defaultIo = {
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
};

/**
 * Runs one CLI invocation and resolves to its exit code
 * (0 ok, 1 diagnostic or refusal, 2 usage).
 *
 * @param {string[]} argv arguments after the program name
 * @param {CliIo} [io]
 * @returns {Promise<number>}
 */
export async function main(argv, io = defaultIo) {
  const [name, ...rest] = argv;
  if (name === undefined || name === '--help' || name === '-h') {
    (name === undefined ? io.stderr : io.stdout)(USAGE);
    return name === undefined ? 2 : 0;
  }
  if (!COMMANDS.has(name)) {
    io.stderr(`pairsketch: unknown command: ${name}\n${USAGE}`);
    return 2;
  }
  /** @type {{ run: (argv: string[], io: CliIo) => number | Promise<number> }} */
  let command;
  const target = new URL(`./commands/${name}.mjs`, import.meta.url);
  try {
    command = await import(target.href);
  } catch (error) {
    const { code, message } = /** @type {{ code?: string, message?: string }} */ (error ?? {});
    // Only the command module itself being absent means "not implemented";
    // a missing dependency inside an existing module is a real error.
    if (code === 'ERR_MODULE_NOT_FOUND' && String(message).includes(`'${fileURLToPath(target)}'`)) {
      io.stderr(`pairsketch: ${name}: not implemented\n`);
      return 1;
    }
    throw error;
  }
  return command.run(rest, io);
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.filename === (await realPath(process.argv[1]));

if (invokedDirectly) {
  process.exitCode = await main(process.argv.slice(2));
}

/**
 * @param {string} path
 * @returns {Promise<string>}
 */
async function realPath(path) {
  const { realpath } = await import('node:fs/promises');
  try {
    return await realpath(path);
  } catch {
    return path;
  }
}

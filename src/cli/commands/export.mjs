// `pairsketch export --flat <file> [--out <file>] [--title <text>] [--desc <text>]`
// `pairsketch export --frames <file> --out <json>`
// `pairsketch export --full <file> [--out <file>]`
//
// A closed table of export modes, each loaded lazily: exactly one mode option is
// required. Exit codes: 0 ok, 1 diagnostic or refusal (or a mode not implemented), 2 usage.

import { fileURLToPath } from 'node:url';

/** @type {ReadonlyMap<string, string>} */
const MODES = new Map([
  ['--flat', './export-flat.mjs'],
  ['--frames', './export-frames.mjs'],
  ['--full', './export-full.mjs'],
]);

const USAGE = 'usage: pairsketch export (--flat <file> [--out <file>] [--title <text>] [--desc <text>] | --frames <file> --out <json> | --full <file> [--out <file>])\n';

/**
 * @param {string[]} argv
 * @param {{ stdout: (text: string) => void, stderr: (text: string) => void }} io
 * @returns {Promise<number>}
 */
export async function run(argv, io) {
  const modes = argv.filter((arg) => MODES.has(arg));
  if (modes.length !== 1) {
    io.stderr(`pairsketch: export: exactly one of ${[...MODES.keys()].join(', ')} is required\n${USAGE}`);
    return 2;
  }
  const [mode] = modes;
  const target = new URL(/** @type {string} */ (MODES.get(mode)), import.meta.url);
  /** @type {{ run: (argv: string[], io: { stdout: (text: string) => void, stderr: (text: string) => void }) => number | Promise<number> }} */
  let command;
  try {
    command = await import(target.href);
  } catch (error) {
    const { code, message } = /** @type {{ code?: string, message?: string }} */ (error ?? {});
    if (code === 'ERR_MODULE_NOT_FOUND' && String(message).includes(`'${fileURLToPath(target)}'`)) {
      io.stderr(`pairsketch: export ${mode}: not implemented\n`);
      return 1;
    }
    throw error;
  }
  return command.run(argv.filter((arg) => arg !== mode), io);
}

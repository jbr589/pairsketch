// `pairsketch new <slug> --dir <d> [--title <t>]`: creates an empty scene file.
// Exit codes: 0 created, 1 refused (directory missing, file exists), 2 usage.

import { realpath, stat } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { emptyScene, serializeScene } from '../../scene/index.mjs';
import { createBoardExclusive } from '../../server/files.mjs';
import { resolveBoardPath, SLUG_PATTERN } from '../../server/guards.mjs';

const USAGE = 'usage: pairsketch new <slug> --dir <dir> [--title <title>]\n';

/**
 * @param {string[]} argv
 * @param {import('../pairsketch.mjs').CliIo} io
 * @returns {Promise<number>}
 */
export async function run(argv, io) {
  /** @type {ReturnType<typeof parseArgs>} */
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: { dir: { type: 'string' }, title: { type: 'string' } },
    });
  } catch (error) {
    io.stderr(`pairsketch new: ${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  const dir = /** @type {string | undefined} */ (values['dir']);
  const title = /** @type {string | undefined} */ (values['title']);
  if (positionals.length !== 1 || dir === undefined || dir === '') {
    io.stderr(USAGE);
    return 2;
  }
  const slug = positionals[0];
  if (!SLUG_PATTERN.test(slug)) {
    io.stderr(`pairsketch new: invalid slug ${JSON.stringify(slug)} (lower-case letters, digits and dashes, 1 to 64 characters)\n`);
    return 2;
  }

  let root;
  try {
    root = await realpath(dir);
    if (!(await stat(root)).isDirectory()) throw new Error('not a directory');
  } catch {
    io.stderr(`pairsketch new: directory not found: ${dir}\n`);
    return 1;
  }
  const target = resolveBoardPath(root, slug);
  if ('error' in target) {
    io.stderr(`pairsketch new: ${target.error}\n`);
    return 2;
  }
  const text = serializeScene(emptyScene(title));
  let created;
  try {
    created = await createBoardExclusive(target.abs, text);
  } catch (error) {
    io.stderr(`pairsketch new: cannot write ${target.abs}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  if (!created) {
    io.stderr(`pairsketch new: ${slug} already exists in ${dir}\n`);
    return 1;
  }
  io.stdout(`pairsketch: created ${target.abs}\n`);
  return 0;
}

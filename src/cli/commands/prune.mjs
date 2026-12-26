// `pairsketch prune <slug> --dir <dir> [--dry-run]`: removes the pictures that a board no longer uses.
//
// Only a file of `<slug>.images/` whose name is a picture name and that no live element uses is
// removed. One changed in the last minutes is kept: its element may not be written yet.
// Exit codes: 0 ok, 1 refusal (nothing removed) or a file that could not be removed, 2 usage.

import { lstat, realpath, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isImageName, parseScene, usedImages } from '../../scene/index.mjs';
import { checkImagesFolder, listImages, readBoardText } from '../../server/files.mjs';
import { imagesFolderOf, resolveBoardPath } from '../../server/guards.mjs';

const USAGE = 'usage: pairsketch prune <slug> --dir <dir> [--dry-run]\n';
/** A file changed more recently than this is kept. */
const RECENT_MS = 10 * 60 * 1000;

/**
 * @param {string[]} argv
 * @param {import('../pairsketch.mjs').CliIo} io
 * @returns {Promise<number>}
 */
export async function run(argv, io) {
  /** @param {string} message */
  const usage = (message) => {
    io.stderr(`pairsketch prune: ${message}\n${USAGE}`);
    return 2;
  };
  /** @param {string} message */
  const refuse = (message) => {
    io.stderr(`pairsketch prune: ${message}; nothing removed\n`);
    return 1;
  };
  /** @type {ReturnType<typeof parseArgs>} */
  let parsed;
  try {
    parsed = parseArgs({
      args: argv, allowPositionals: true, strict: true, options: { dir: { type: 'string' }, 'dry-run': { type: 'boolean' } },
    });
  } catch (error) {
    return usage(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = parsed;
  const { dir } = values;
  const dryRun = values['dry-run'] === true;
  if (positionals.length !== 1) return usage('expected a slug');
  if (typeof dir !== 'string' || dir === '') return usage('--dir is required');
  const [slug] = positionals;

  let root;
  try {
    root = await realpath(dir);
    if (!(await stat(root)).isDirectory()) throw new Error('not a directory');
  } catch {
    return refuse(`directory not found: ${dir}`);
  }
  const target = resolveBoardPath(root, slug);
  if ('error' in target) return usage(`invalid slug ${JSON.stringify(slug)}`);
  const folder = imagesFolderOf(target.abs);

  // The folder is listed before the board is read: a file that arrives in between is not a candidate.
  const usable = await checkImagesFolder(folder);
  /** @type {Awaited<ReturnType<typeof listImages>>} */
  let entries = [];
  if (usable.ok) {
    try {
      entries = await listImages(folder);
    } catch (error) {
      return refuse(`cannot read ${path.basename(folder)} (${/** @type {any} */ (error)?.code ?? error})`);
    }
  } else if (usable.reason !== 'missing') {
    return refuse(`${path.basename(folder)}: ${usable.detail}`);
  }

  const read = await readBoardText(target.abs);
  if (!read.ok) return refuse(read.reason === 'missing' ? `no scene named ${slug} in ${dir}` : `cannot read ${slug}: ${read.reason} (${read.detail})`);
  const { scene, warnings } = parseScene(read.text);
  if (scene === null) return refuse(`${slug} is not a readable scene: ${warnings.map((warning) => warning.message).join('; ')}`);
  if (warnings.some((warning) => warning.rule === 'element/invalid' || warning.rule === 'element/duplicate-id')) {
    return refuse(`${slug} has elements that cannot be read (invalid or duplicate ids, see pairsketch lint), which may use an image`);
  }

  const used = usedImages(scene.elements);
  let removed = 0;
  let failures = 0;
  for (const { name, isFile } of entries) {
    if (used.has(name)) continue;
    const shown = `${path.basename(folder)}/${name}`;
    if (!isFile || !isImageName(name)) {
      io.stdout(`${JSON.stringify(shown)}: left alone (${isFile ? 'not a picture name' : 'not a regular file'})\n`);
      continue;
    }
    const file = path.join(folder, name);
    try {
      const { mtimeMs } = await lstat(file);
      if (Date.now() - mtimeMs < RECENT_MS) {
        io.stdout(`${shown}: kept (changed in the last 10 minutes)\n`);
        continue;
      }
      if (!dryRun) await unlink(file);
      removed += 1;
      io.stdout(`${shown}: ${dryRun ? 'would be removed' : 'removed'}\n`);
    } catch (error) {
      failures += 1;
      io.stderr(`pairsketch prune: cannot remove ${shown} (${/** @type {any} */ (error)?.code ?? error})\n`);
    }
  }
  io.stdout(`pairsketch: ${removed} image file(s) ${dryRun ? 'would be removed' : 'removed'} from ${slug}\n`);
  return failures > 0 ? 1 : 0;
}

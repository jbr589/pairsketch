// `pairsketch export --flat <file> [--out <file>] [--title <text>] [--desc <text>]`: a flat SVG of a scene.
// The SVG goes to stdout, or atomically to `--out`; every warning is one line on stderr.
// Exit codes: 0 ok, 1 unreadable scene or failed write, 2 usage.

import { randomBytes } from 'node:crypto';
import { open, realpath, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { exportFlat } from '../../export/index.mjs';
import { oneLine } from '../../export/xml.mjs';
import { parseScene } from '../../scene/index.mjs';
import { readBoardText } from '../../server/files.mjs';

const USAGE = 'usage: pairsketch export --flat <file> [--out <file>] [--title <text>] [--desc <text>]\n';
const PREFIX = 'pairsketch: export:';

/**
 * Writes `text` to `target` through a sibling temporary file, renamed over the target:
 * an existing target keeps its content when anything fails.
 * @param {string} target
 * @param {string} text
 * @returns {Promise<void>}
 */
export async function writeAtomic(target, text) {
  const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    const handle = await open(temporary, 'wx', 0o644);
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, target);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

/**
 * Whether `out` designates the scene file itself: same resolved path, or same real path
 * (a symbolic link) when both exist.
 * @param {string} file
 * @param {string} out
 * @returns {Promise<boolean>}
 */
export async function sameFile(file, out) {
  if (path.resolve(file) === path.resolve(out)) return true;
  try {
    return (await realpath(file)) === (await realpath(out));
  } catch {
    return false; // one of them does not exist: they are not the same file
  }
}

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
      options: { out: { type: 'string' }, title: { type: 'string' }, desc: { type: 'string' } },
    });
  } catch (error) {
    io.stderr(`${PREFIX} ${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (positionals.length !== 1) {
    io.stderr(`${PREFIX} --flat takes exactly one file\n${USAGE}`);
    return 2;
  }
  const [file] = positionals;
  const out = typeof values['out'] === 'string' ? values['out'] : undefined;
  const title = typeof values['title'] === 'string' ? values['title'] : undefined;
  const desc = typeof values['desc'] === 'string' ? values['desc'] : undefined;

  if (out !== undefined && (await sameFile(file, out))) {
    io.stderr(`${PREFIX} --out must not be the scene file itself\n${USAGE}`);
    return 2;
  }

  const read = await readBoardText(file);
  if (!read.ok) {
    io.stderr(`${PREFIX} cannot read ${file}: ${read.reason} (${read.detail})\n`);
    return 1;
  }
  const { scene, warnings: parseWarnings } = parseScene(read.text);
  if (scene === null) {
    for (const item of parseWarnings) io.stderr(`${PREFIX} ${file}: ${item.rule} ${item.message}\n`);
    return 1;
  }
  const { svg, warnings } = exportFlat(scene, { ...(title === undefined ? {} : { title }), ...(desc === undefined ? {} : { desc }) });
  // An unknown element type is reported once, by the exporter.
  const found = [
    ...parseWarnings.filter((item) => item.rule !== 'element/unknown-type').map((item) => ({ ...item, elementId: item.elementId ?? undefined })),
    ...warnings,
  ];
  for (const item of found) {
    // A warning is one line: an element id or a quoted value never carries a control character.
    const where = item.elementId === undefined ? '' : ` [${oneLine(item.elementId)}]`;
    io.stderr(`${PREFIX} ${item.rule}${where} ${oneLine(item.message)}\n`);
  }
  if (out === undefined) {
    io.stdout(svg);
    return 0;
  }
  try {
    await writeAtomic(out, svg);
  } catch (error) {
    io.stderr(`${PREFIX} cannot write ${out}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  return 0;
}

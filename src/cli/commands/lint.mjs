// `pairsketch lint [<path>…] [--fix | --check]`: reports problems in scene files.
//
//   (no option)  report; exit 0 whatever is found (1 only when a path cannot be read at all)
//   --check      exit 1 if and only if at least one diagnostic is an error (warnings are printed)
//   --fix        repair the index rules (index/*) and nothing else, atomically and idempotently
//
// The pictures are on the disk, beside the board: their rules (image/*) are here, not in `lintScene`.
// A path is a scene file or a directory (its `.excalidraw` files, not recursively).
// Exit codes: 0 ok, 1 diagnostic or refusal, 2 usage.

import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  decodeDataUrl, embeddedFile, imageProblem, isImageName, lintScene, liveImages, parseScene, repairIndices, serializeScene, usedImages,
} from '../../scene/index.mjs';
import {
  changeBoard, checkImagesFolder, findImage, listImages, readBoardText,
} from '../../server/files.mjs';
import { BOARD_EXTENSION, imagesFolderOf } from '../../server/guards.mjs';

const USAGE = 'usage: pairsketch lint <file-or-directory>… [--fix | --check]\n';

/**
 * @typedef {import('../../scene/scene.mjs').Diagnostic} Diagnostic
 * @typedef {{ file: string, diagnostics: Diagnostic[], note?: string, refused?: boolean }} Report
 */

/**
 * Files to lint for one path argument: the file itself, or the boards of a directory.
 * @param {string} given
 * @returns {Promise<string[] | null>} null when the path does not exist
 */
async function expand(given) {
  let entry;
  try {
    entry = await stat(given);
  } catch {
    return null;
  }
  if (!entry.isDirectory()) return [given];
  const names = await readdir(given);
  return names.filter((name) => name.endsWith(BOARD_EXTENSION)).sort().map((name) => path.join(given, name));
}

/**
 * The images of a scene against its folder and its own `files`.
 * @param {string} file the board
 * @param {import('../../scene/scene.mjs').Scene} scene
 * @returns {Promise<Diagnostic[]>}
 */
export async function lintImages(file, { elements, files }) {
  /** @type {Diagnostic[]} */
  const out = [];
  const folder = imagesFolderOf(file);
  const folderName = path.basename(folder);
  /** @param {string} rule @param {'error' | 'warn'} severity @param {string | null} elementId @param {string} message */
  const report = (rule, severity, elementId, message) => out.push({
    rule, severity, elementId, message,
  });

  for (const { id, fileId } of liveImages(elements)) {
    if (typeof fileId !== 'string' || fileId === '') {
      report('image/missing', 'error', id, 'the image has no fileId');
      continue;
    }
    const shown = JSON.stringify(fileId);
    const found = await findImage(folder, files, fileId);
    if (found.where === 'unusable') report('image/unusable', 'error', id, `${shown} in ${folderName}: ${found.why}`);
    if (found.where === 'nowhere') {
      report('image/missing', 'error', id, `no picture ${shown} in ${folderName} or in the drawing${isImageName(fileId) ? '' : ' (this fileId is not a picture name)'}`);
    }
  }

  const used = usedImages(elements);
  for (const id of Object.keys(files)) {
    const entry = embeddedFile(files, id);
    if (entry === null) continue;
    const bytes = decodeDataUrl(entry['dataURL']);
    const why = bytes === null ? 'its data cannot be read' : imageProblem(bytes);
    if (why === null) continue;
    const user = liveImages(elements).find((element) => element['fileId'] === id);
    report('image/not-shown', 'warn', user?.id ?? null, `the page does not show the embedded picture ${JSON.stringify(id)}: ${why}`);
  }

  const usable = await checkImagesFolder(folder);
  if (!usable.ok) return out;
  try {
    for (const { name } of await listImages(folder)) {
      if (!used.has(name)) report('image/unused', 'warn', null, `no live element uses ${JSON.stringify(name)} in ${folderName}`);
    }
  } catch (error) {
    report('image/unusable', 'error', null, `${folderName} cannot be read (${/** @type {any} */ (error)?.code ?? error})`);
  }
  return out;
}

/**
 * Parse warnings plus lint findings, without the unknown-type finding reported twice.
 * @param {string} file
 * @param {string} text
 * @returns {Promise<{ scene: import('../../scene/scene.mjs').Scene | null, diagnostics: Diagnostic[] }>}
 */
async function analyse(file, text) {
  const { scene, warnings } = parseScene(text);
  if (scene === null) return { scene, diagnostics: warnings };
  const seen = new Set(warnings.filter((warning) => warning.rule === 'element/unknown-type').map((warning) => warning.elementId));
  const found = lintScene(scene).filter((item) => !(item.rule === 'element/unknown-type' && seen.has(item.elementId)));
  return { scene, diagnostics: [...warnings, ...found, ...await lintImages(file, scene)] };
}

/**
 * The index rules of a scene file repaired.
 * @param {string} text
 * @returns {{ text: string | null, result: { fixed: number } | { refusal: string } }} the text to write, or null
 */
function repair(text) {
  const { scene, warnings } = parseScene(text);
  if (scene === null) return { text: null, result: { refusal: 'not a readable scene, nothing to fix' } };
  if (warnings.some((warning) => warning.rule === 'element/invalid' || warning.rule === 'element/duplicate-id')) {
    return { text: null, result: { refusal: 'has elements that cannot be kept (invalid or duplicate ids), not rewriting it' } };
  }
  const { elements, changes } = repairIndices(scene.elements);
  if (changes.length === 0) return { text: null, result: { fixed: 0 } };
  return { text: serializeScene({ elements, appState: scene.appState, files: scene.files }), result: { fixed: changes.length } };
}

/**
 * Repairs the index rules of one file. Returns the number of elements re-indexed.
 * @param {string} file
 * @param {string} text
 * @returns {Promise<{ fixed: number } | { refusal: string }>}
 */
async function fixIndices(file, text) {
  const first = repair(text);
  // Only a write needs a turn.
  if (first.text === null) return first.result;
  try {
    return await changeBoard(file, (read) => (read.ok ? repair(read.text)
      : { text: null, result: { refusal: `cannot read the file: ${read.reason} (${read.detail})` } }));
  } catch (error) {
    return { refusal: `cannot write: ${error instanceof Error ? error.message : String(error)}` };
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
      options: { fix: { type: 'boolean' }, check: { type: 'boolean' } },
    });
  } catch (error) {
    io.stderr(`pairsketch lint: ${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  const fix = values['fix'] === true;
  const check = values['check'] === true;
  if (fix && check) {
    io.stderr(`pairsketch lint: --fix and --check cannot be combined\n${USAGE}`);
    return 2;
  }
  if (positionals.length === 0) {
    io.stderr(USAGE);
    return 2;
  }

  /** @type {Report[]} */
  const reports = [];
  /** @type {string[]} */
  const files = [];
  for (const given of positionals) {
    const expanded = await expand(given);
    if (expanded === null) {
      reports.push({ file: given, diagnostics: [], note: 'no such file or directory', refused: true });
    } else {
      files.push(...expanded);
    }
  }

  for (const file of files) {
    const read = await readBoardText(file);
    if (!read.ok) {
      const rule = 'scene/unparseable';
      reports.push({ file, diagnostics: [{ rule, severity: 'error', elementId: null, message: `cannot read the file: ${read.reason} (${read.detail})` }] });
      continue;
    }
    /** @type {Report} */
    const report = { file, diagnostics: [] };
    let { diagnostics } = await analyse(file, read.text);
    if (fix) {
      const outcome = await fixIndices(file, read.text);
      if ('refusal' in outcome) {
        report.note = outcome.refusal;
        report.refused = true;
      } else if (outcome.fixed > 0) {
        report.note = `fixed ${outcome.fixed} index(es)`;
        const after = await readBoardText(file);
        if (after.ok) ({ diagnostics } = await analyse(file, after.text));
      }
    }
    report.diagnostics = diagnostics;
    reports.push(report);
  }

  let errors = 0;
  let warnings = 0;
  let refusals = 0;
  for (const { file, diagnostics, note, refused } of reports) {
    if (refused) refusals += 1;
    if (note !== undefined) io.stdout(`${file}: ${note}\n`);
    if (diagnostics.length === 0 && note === undefined) io.stdout(`${file}: ok\n`);
    for (const item of diagnostics) {
      if (item.severity === 'error') errors += 1;
      else warnings += 1;
      const where = item.elementId === null ? '' : ` [${item.elementId}]`;
      io.stdout(`${file}: ${item.severity} ${item.rule}${where} ${item.message}\n`);
    }
  }
  io.stdout(`pairsketch: ${reports.length} path(s), ${errors} error(s), ${warnings} warning(s)\n`);
  if (refusals > 0) return 1;
  return check && errors > 0 ? 1 : 0;
}

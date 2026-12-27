// `pairsketch add <slug> --dir <d> <kind> [options]`: adds one shape, text, arrow or image to a scene file.
//
//   add <slug> --dir <d> rect|ellipse|diamond [--id <id>] [--x N] [--y N] [--width N] [--height N] [--label <text>]
//   add <slug> --dir <d> text --text <t> [--id <id>] [--x N] [--y N]
//   add <slug> --dir <d> arrow --from <id> --to <id> [--id <id>]
//   add <slug> --dir <d> image --file <path> [--id <id>] [--x N] [--y N] [--width N] [--height N]
//
// New ids are readable, the new index follows the last one, a label is bound on both sides, and
// text widths use the generation factors (0.72 upper case, 0.64 otherwise). Existing elements
// are left alone, except the two ends of an arrow, which gain a binding (and a version bump).
// The picture of an image is copied to `<slug>.images/`, bytes unchanged, before the element is written.
// The element is built by `src/draw/`, as those of the MCP tools are.
// Exit codes: 0 added, 1 refused, 2 usage.

import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { addElement, ID_PATTERN } from '../../draw/build.mjs';
import { DrawRefusal } from '../../draw/refusal.mjs';
import {
  bumpEditedElements, extensionOfType, imageProblem, inspectImage, MAX_IMAGE_BYTES, parseScene, serializeScene,
} from '../../scene/index.mjs';
import {
  changeBoard, checkImagesFolder, readBoardText, storeImage,
} from '../../server/files.mjs';
import { imagesFolderOf, resolveBoardPath, SLUG_PATTERN } from '../../server/guards.mjs';

const USAGE = `usage: pairsketch add <slug> --dir <dir> <kind> [options]
  rect|ellipse|diamond  [--id <id>] [--x N] [--y N] [--width N] [--height N] [--label <text>]
  text                  --text <text> [--id <id>] [--x N] [--y N]
  arrow                 --from <id> --to <id> [--id <id>]
  image                 --file <path> [--id <id>] [--x N] [--y N] [--width N] [--height N]
`;

const SHAPE_KINDS = new Map([
  ['rect', 'rectangle'],
  ['rectangle', 'rectangle'],
  ['ellipse', 'ellipse'],
  ['diamond', 'diamond'],
]);
const OPTIONS_BY_KIND = new Map([
  ['shape', ['id', 'x', 'y', 'width', 'height', 'label']],
  ['text', ['id', 'x', 'y', 'text']],
  ['arrow', ['id', 'from', 'to']],
  ['image', ['id', 'x', 'y', 'width', 'height', 'file']],
]);

/** Characters of the source kept in a picture name: leaves room for a suffix within the rule. */
const IMAGE_STEM_LENGTH = 90;

/**
 * `--x -80` is ambiguous for the argument parser; rewrite a negative number after a numeric
 * option as `--x=-80`.
 * @param {string[]} argv
 * @returns {string[]}
 */
function joinNegativeNumbers(argv) {
  /** @type {string[]} */
  const out = [];
  for (let at = 0; at < argv.length; at += 1) {
    const arg = argv[at];
    const next = argv[at + 1];
    if ((arg === '--x' || arg === '--y') && next !== undefined && /^-\d/.test(next)) {
      out.push(`${arg}=${next}`);
      at += 1;
    } else {
      out.push(arg);
    }
  }
  return out;
}

/** Reports a usage error (exit 2). */
class UsageError extends Error {}
/** Reports a refusal (exit 1). */
class Refusal extends Error {}

/**
 * @param {string} name
 * @param {string | undefined} raw
 * @param {{ positive?: boolean }} [rule]
 * @returns {number | undefined}
 */
function numberOption(name, raw, { positive = false } = {}) {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(value) || (positive && value <= 0)) {
    throw new UsageError(`--${name} must be ${positive ? 'a positive' : 'a'} number, got ${JSON.stringify(raw)}`);
  }
  return value;
}

/**
 * Reads the picture to add. A link is followed here: the source is a file the user names.
 * @param {string} source
 * @returns {Promise<{ bytes: Buffer, stem: string, extension: string, width: number, height: number }>}
 */
async function readSource(source) {
  let bytes;
  try {
    const stats = await stat(source);
    if (!stats.isFile()) throw new Error('not a regular file');
    if (stats.size > MAX_IMAGE_BYTES) throw new Error('it is larger than 4 MiB');
    bytes = await readFile(source);
  } catch (error) {
    throw new Refusal(`cannot read ${source}: ${/** @type {any} */ (error)?.code ?? (error instanceof Error ? error.message : String(error))}`);
  }
  const problem = imageProblem(bytes);
  if (problem !== null) throw new Refusal(`${source} cannot be added: ${problem}`);
  const { mimeType, width, height } = /** @type {import('../../scene/images.mjs').Picture} */ (inspectImage(bytes));
  const stem = path.parse(source).name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^[-_]+/, '').slice(0, IMAGE_STEM_LENGTH).replace(/-+$/, '');
  return {
    bytes, stem: stem === '' ? 'image' : stem, extension: /** @type {string} */ (extensionOfType(mimeType)), width, height,
  };
}

/**
 * Copies the picture to the folder, under the name of the source or, when other bytes have it,
 * under the first free name of the form `<stem>-2`, `<stem>-3`, ...
 * @param {string} folder
 * @param {{ bytes: Buffer, stem: string, extension: string }} source
 * @param {any} files `files` of the drawing
 * @returns {Promise<string>} the name
 */
async function copyPicture(folder, { bytes, stem, extension }, files) {
  const usable = await checkImagesFolder(folder);
  if (!usable.ok && usable.reason !== 'missing') throw new Refusal(`cannot use ${path.basename(folder)}: ${usable.detail}`);
  for (let n = 1; ; n += 1) {
    const name = `${stem}${n === 1 ? '' : `-${n}`}.${extension}`;
    try {
      if (await storeImage(folder, name, bytes, files) !== 'taken') return name;
    } catch (error) {
      throw new Refusal(`cannot write ${name} in ${path.basename(folder)}: ${/** @type {any} */ (error)?.code ?? String(error)}`);
    }
  }
}

/**
 * @param {string[]} argv
 * @param {import('../pairsketch.mjs').CliIo} io
 * @returns {Promise<number>}
 */
export async function run(argv, io) {
  try {
    return await execute(argv, io);
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr(`pairsketch add: ${error.message}\n${USAGE}`);
      return 2;
    }
    if (error instanceof Refusal) {
      io.stderr(`pairsketch add: ${error.message}\n`);
      return 1;
    }
    if (error instanceof DrawRefusal) {
      io.stderr(`pairsketch add: ${error.field === undefined ? '' : `--${error.field}: `}${error.message}\n`);
      return 1;
    }
    throw error;
  }
}

/**
 * @param {string[]} argv
 * @param {import('../pairsketch.mjs').CliIo} io
 * @returns {Promise<number>}
 */
async function execute(argv, io) {
  /** @type {ReturnType<typeof parseArgs>} */
  let parsed;
  try {
    parsed = parseArgs({
      args: joinNegativeNumbers(argv),
      allowPositionals: true,
      strict: true,
      options: {
        dir: { type: 'string' },
        id: { type: 'string' },
        x: { type: 'string' },
        y: { type: 'string' },
        width: { type: 'string' },
        height: { type: 'string' },
        label: { type: 'string' },
        text: { type: 'string' },
        from: { type: 'string' },
        to: { type: 'string' },
        file: { type: 'string' },
      },
    });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const { positionals } = parsed;
  const values = /** @type {Record<string, string | undefined>} */ (parsed.values);
  const { dir } = values;
  if (positionals.length !== 2) throw new UsageError('expected a slug and a kind');
  if (dir === undefined || dir === '') throw new UsageError('--dir is required');
  const [slug, rawKind] = positionals;
  const shape = SHAPE_KINDS.get(rawKind);
  const family = shape !== undefined ? 'shape' : rawKind;
  if (!OPTIONS_BY_KIND.has(family)) throw new UsageError(`unknown kind ${JSON.stringify(rawKind)} (rect, ellipse, diamond, text, arrow or image)`);
  if (!SLUG_PATTERN.test(slug)) throw new UsageError(`invalid slug ${JSON.stringify(slug)}`);
  const allowed = new Set(['dir', ...(OPTIONS_BY_KIND.get(family) ?? [])]);
  for (const name of Object.keys(values)) {
    if (!allowed.has(name)) throw new UsageError(`--${name} does not apply to ${rawKind}`);
  }
  if (family === 'text' && (values['text'] === undefined || values['text'] === '')) throw new UsageError('text needs --text <text>');
  if (family === 'image' && (values['file'] === undefined || values['file'] === '')) throw new UsageError('image needs --file <path>');
  if (family === 'arrow') {
    if (values['from'] === undefined || values['to'] === undefined) throw new UsageError('arrow needs --from <id> and --to <id>');
    if (values['from'] === values['to']) throw new UsageError('--from and --to must differ');
  }
  if (values['id'] !== undefined && !ID_PATTERN.test(values['id'])) {
    throw new UsageError(`invalid --id ${JSON.stringify(values['id'])} (letters, digits, dashes and underscores)`);
  }
  if (values['label'] === '') throw new UsageError('--label must not be empty');
  const numbers = {
    x: numberOption('x', values['x']),
    y: numberOption('y', values['y']),
    width: numberOption('width', values['width'], { positive: true }),
    height: numberOption('height', values['height'], { positive: true }),
  };

  let root;
  try {
    root = await realpath(dir);
    if (!(await stat(root)).isDirectory()) throw new Error('not a directory');
  } catch {
    throw new Refusal(`directory not found: ${dir}`);
  }
  const target = resolveBoardPath(root, slug);
  if ('error' in target) throw new UsageError(target.error);
  /** @param {import('../../server/files.mjs').ReadResult} read @returns {import('../../scene/scene.mjs').Scene} */
  const sceneOf = (read) => {
    if (!read.ok) {
      throw new Refusal(read.reason === 'missing' ? `no scene named ${slug} in ${dir} (create it with: pairsketch new)` : `cannot read ${slug}: ${read.reason} (${read.detail})`);
    }
    const { scene, warnings } = parseScene(read.text);
    if (scene === null) throw new Refusal(`${slug} is not a readable scene: ${warnings.map((warning) => warning.message).join('; ')}`);
    if (warnings.some((warning) => warning.rule === 'element/invalid' || warning.rule === 'element/duplicate-id')) {
      throw new Refusal(`${slug} has elements that cannot be kept (run: pairsketch lint ${target.abs}); not rewriting it`);
    }
    return scene;
  };

  const picture = family === 'image' ? await readSource(/** @type {string} */ (values['file'])) : undefined;
  /** @type {import('../../draw/build.mjs').NewElement} */
  const wanted = {
    ...numbers, kind: /** @type {any} */ (shape ?? family), id: values['id'], label: values['label'], text: values['text'], from: values['from'], to: values['to'], picture,
  };
  if (picture !== undefined) {
    // Every refusal comes before the copy; the board is read again after it, as it may have changed.
    const scene = sceneOf(await readBoardText(target.abs));
    addElement(scene.elements, wanted);
    wanted.fileId = await copyPicture(imagesFolderOf(target.abs), picture, scene.files);
  }
  const { fileId } = wanted;
  const added = await changeBoard(target.abs, (read) => {
    const scene = sceneOf(read);
    const drawn = addElement(scene.elements, wanted);
    const { elements } = bumpEditedElements(scene.elements, drawn.elements);
    return { text: serializeScene({ elements, appState: scene.appState, files: scene.files }), result: drawn.added };
  }).catch((error) => {
    if (['LOCKED', 'LOCK_LOST', 'CHANGED'].includes(error?.code)) throw new Refusal(`cannot write ${slug}: ${error.message}; nothing was added, try again`);
    throw error;
  });
  io.stdout(`pairsketch: added ${added.join(', ')} to ${slug}${fileId === undefined ? '' : ` (${path.basename(imagesFolderOf(target.abs))}/${fileId})`}\n`);
  return 0;
}

// `pairsketch export --full <file> [--out <file>]`: a complete copy of a drawing, its images inside.
// The copy goes to stdout, or atomically to `--out`; problems and warnings go to stderr.
// Exit codes: 0 ok, 1 unreadable scene, image without a usable picture or failed write, 2 usage.

import { parseArgs } from 'node:util';
import { oneLine } from '../../export/xml.mjs';
import {
  decodeDataUrl, embeddedFile, imageTypeOfName, liveImages, parseScene, serializeScene,
} from '../../scene/index.mjs';
import { findImage, MAX_BOARD_BYTES, readBoardText } from '../../server/files.mjs';
import { imagesFolderOf } from '../../server/guards.mjs';
import { sameFile, writeAtomic } from './export-flat.mjs';

const USAGE = 'usage: pairsketch export --full <file> [--out <file>]\n';
const PREFIX = 'pairsketch: export:';

/**
 * `files` of the copy: what the drawing holds, then each picture of the folder that a live image
 * uses, in the order of the elements. `created` is constant, so that two copies are the same.
 * @param {string} file
 * @param {import('../../scene/scene.mjs').Scene} scene
 * @returns {Promise<{ files: Record<string, any>, problems: string[] }>}
 */
async function collect(file, scene) {
  const files = { ...scene.files };
  /** @type {string[]} */
  const problems = [];
  for (const { id, fileId } of liveImages(scene.elements)) {
    const found = await findImage(imagesFolderOf(file), scene.files, fileId);
    const shown = `image ${JSON.stringify(id)}: ${typeof fileId === 'string' ? JSON.stringify(fileId) : 'no fileId'}`;
    if (found.where === 'nowhere') {
      problems.push(`${shown}: no picture, in the folder or in the drawing`);
    } else if (found.where === 'unusable') {
      problems.push(`${shown}: ${found.why}`);
    } else if (found.where === 'folder') {
      const inside = embeddedFile(scene.files, fileId);
      if (inside === null) {
        const mimeType = imageTypeOfName(fileId);
        files[fileId] = {
          mimeType, id: fileId, dataURL: `data:${mimeType};base64,${found.bytes.toString('base64')}`, created: 0,
        };
      } else if (!found.bytes.equals(decodeDataUrl(inside['dataURL']) ?? new Uint8Array())) {
        problems.push(`${shown}: the folder and the drawing hold two different pictures under this name`);
      }
    }
  }
  return { files, problems };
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
      args: argv, allowPositionals: true, strict: true, options: { out: { type: 'string' } },
    });
  } catch (error) {
    io.stderr(`${PREFIX} ${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (positionals.length !== 1) {
    io.stderr(`${PREFIX} --full takes exactly one file\n${USAGE}`);
    return 2;
  }
  const [file] = positionals;
  const out = typeof values['out'] === 'string' ? values['out'] : undefined;
  if (out !== undefined && (await sameFile(file, out))) {
    io.stderr(`${PREFIX} --out must not be the scene file itself\n${USAGE}`);
    return 2;
  }

  const read = await readBoardText(file);
  if (!read.ok) {
    io.stderr(`${PREFIX} cannot read ${file}: ${oneLine(read.detail)}\n`);
    return 1;
  }
  const { scene, warnings } = parseScene(read.text);
  if (scene === null) {
    io.stderr(`${PREFIX} ${file} is not a readable scene: ${oneLine(warnings.map((warning) => warning.message).join('; '))}\n`);
    return 1;
  }
  if (warnings.some((warning) => warning.rule === 'element/invalid' || warning.rule === 'element/duplicate-id')) {
    io.stderr(`${PREFIX} ${file} has elements that cannot be kept (invalid or duplicate ids, see pairsketch lint): the copy would not be complete\n`);
    return 1;
  }
  const { files, problems } = await collect(file, scene);
  if (problems.length > 0) {
    for (const problem of problems) io.stderr(`${PREFIX} ${oneLine(problem)}\n`);
    io.stderr(`${PREFIX} nothing written\n`);
    return 1;
  }

  // The elements and the appState come from the file as they are, not as `parseScene` mends them.
  const { elements, appState } = JSON.parse(read.text);
  const text = serializeScene({ elements: elements ?? [], appState, files });
  if (Buffer.byteLength(text) > MAX_BOARD_BYTES) {
    io.stderr(`${PREFIX} WARN the copy is larger than 32 MiB: pairsketch cannot open it\n`);
  }
  if (out === undefined) {
    io.stdout(text);
    return 0;
  }
  try {
    await writeAtomic(out, text);
  } catch (error) {
    io.stderr(`${PREFIX} cannot write ${out}: ${oneLine(error instanceof Error ? error.message : String(error))}\n`);
    return 1;
  }
  return 0;
}

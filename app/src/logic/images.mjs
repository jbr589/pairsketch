// Pure decisions of the page about images (no DOM, no Excalidraw, no network): what waits, what
// goes to the server, what a paste keeps, and what the page says.

import { decodeDataUrl, embeddedFile, imageNameOf, imageProblem, isImageName } from '../../../src/scene/index.mjs';

/** @typedef {import('./edits.mjs').SceneElement} SceneElement */

/**
 * What to do with an element that the user changed:
 *
 * - `send`: it may go to the server now;
 * - `wait`: an image that cannot go yet: deleted before it was ever sent, still treated by the
 *   editor, not placed yet, or whose picture is still being read;
 * - `store`: an image to hold back until the server has its picture;
 * - `lost`: an image whose picture this page does not have, and that the server never had.
 *
 * @param {SceneElement} element
 * @param {{
 *   known: ReadonlySet<string>, busy: ReadonlySet<unknown>, stored: ReadonlySet<string>,
 *   served: ReadonlySet<string>, loading: ReadonlySet<string>, files: Record<string, unknown>,
 * }} state `known`: ids the server holds; `busy`: ids the user is placing; `stored`: pictures just
 *   put on the server; `served`: pictures that came from it; `files`: pictures of the editor
 * @returns {'send' | 'wait' | 'store' | 'lost'}
 */
export function imageStep(element, { known, busy, stored, served, loading, files }) {
  if (element.type !== 'image' || known.has(element.id)) return 'send';
  const { fileId, width, height } = element;
  if (element.isDeleted === true || typeof fileId !== 'string' || busy.has(element.id) || width === 0 || height === 0) return 'wait';
  // The picture of a drawing that came with its images has an id outside the rule: it is never pruned.
  if (stored.has(fileId) || (served.has(fileId) && !isImageName(fileId))) return 'send';
  if (loading.has(fileId)) return 'wait';
  return isImageName(fileId) && Object.hasOwn(files, fileId) ? 'store' : 'lost';
}

/**
 * What the answer to an upload means. A refusal is final; anything about the connection, or a
 * board that cannot be read right now, is tried again.
 *
 * @param {number} status
 * @returns {'stored' | 'refused' | 'retry'}
 */
export function uploadOutcome(status) {
  if (status === 200 || status === 201) return 'stored';
  return status === 401 || status === 408 || status === 429 || (status >= 502 && status <= 504) ? 'retry' : 'refused';
}

/** @type {ReadonlyMap<number, string>} */
const REFUSALS = new Map([
  [400, 'its name is not accepted'],
  [404, 'the board file is not there any more'],
  [409, 'another file has its name in the folder of the board'],
  [413, 'it is larger than 4 MiB'],
  [415, 'it is not a PNG, JPEG, WebP or GIF picture'],
]);

/**
 * @param {number} status
 * @returns {string} why the server refused a picture, in words
 */
export const refusalText = (status) => REFUSALS.get(status) ?? `the server could not store it (error ${status})`;

/**
 * @param {number} count images on the page that the file does not have
 * @returns {string} empty when there is none
 */
export function unsavedText(count) {
  if (count === 0) return '';
  return count === 1 ? '1 image not saved yet' : `${count} images not saved yet`;
}

/**
 * The fields to change in an element, an arrow, that is bound to images about to go away.
 *
 * @param {SceneElement} element
 * @param {ReadonlySet<string>} gone ids of the images
 * @returns {Record<string, null> | null} null when there is nothing to change
 */
export function unbindFrom(element, gone) {
  const ends = ['startBinding', 'endBinding'].filter((end) => gone.has(element[end]?.elementId));
  return ends.length === 0 ? null : Object.fromEntries(ends.map((end) => [end, null]));
}

/**
 * The pictures of a paste, by the `fileId` its images have: each one gets the name of its bytes,
 * so that it never meets another picture of this board, unless this board already shows these
 * bytes under this very id.
 *
 * @param {readonly SceneElement[]} elements
 * @param {unknown} files what came with the paste
 * @param {{ files: Record<string, any>, served: ReadonlySet<string> }} board pictures of the editor, and those that the server gave
 * @returns {Map<unknown, { name: string, bytes: Uint8Array } | { problem: string }>}
 */
export function pastedPictures(elements, files, board) {
  const pictures = new Map();
  for (const { type, fileId } of elements) {
    if (type !== 'image' || pictures.has(fileId)) continue;
    const entry = typeof fileId === 'string' ? embeddedFile(files, fileId) : null;
    const bytes = decodeDataUrl(entry?.['dataURL']);
    const problem = bytes === null ? 'its picture did not come with it' : imageProblem(bytes);
    if (bytes === null || problem !== null) {
      pictures.set(fileId, { problem });
    } else {
      const mine = embeddedFile(board.files, fileId);
      const same = mine !== null && mine['dataURL'] === entry?.['dataURL'] && (isImageName(fileId) || board.served.has(fileId));
      pictures.set(fileId, { name: same ? fileId : imageNameOf(bytes), bytes });
    }
  }
  return pictures;
}

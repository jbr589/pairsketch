// The tools that draw: each reads the file of the board, changes the list of its elements and writes
// it once, in its turn among the writers of pairsketch. No server is needed for them, and one that
// runs takes the change like any other edit of the file.

import { lintImages } from '../cli/commands/lint.mjs';
import { addElement } from '../draw/build.mjs';
import { changeElement, followWithArrows, isMoved, liveElement } from '../draw/change.mjs';
import { eraseElements } from '../draw/erase.mjs';
import { besideFrames } from '../draw/frames.mjs';
import { DrawRefusal } from '../draw/refusal.mjs';
import {
  bumpEditedElements, emptyScene, lintScene, parseScene, serializeScene,
} from '../scene/index.mjs';
import { changeBoard, createExclusive, MAX_BOARD_BYTES } from '../server/files.mjs';
import { resolveBoardPath } from '../server/guards.mjs';
import { fileRefusal, MAX_ANSWER } from './read.mjs';
import { Refusal } from './refusal.mjs';

/** Ids named in one line, and characters shown of each: one drawn elsewhere has any length. */
const MAX_NAMED = 200;
const MAX_ID = 100;
/** Diagnostics given in an answer. */
const MAX_DIAGNOSTICS = 50;

/**
 * @typedef {{ elements: any[], said: string[], about: Iterable<string> }} Drawn the new list, what to tell of
 *   it, and the ids that the call names
 */

/** @param {string} id */
const quote = (id) => JSON.stringify(id.length > MAX_ID ? `${id.slice(0, MAX_ID)}...` : id);

/** @param {string[]} ids */
const named = (ids) => `${ids.slice(0, MAX_NAMED).map(quote).join(', ')}${ids.length > MAX_NAMED ? ` and ${ids.length - MAX_NAMED} more` : ''}`;

/** A line about some ids, when there are any. @param {string} what @param {string[]} ids */
const line = (what, ids) => (ids.length === 0 ? [] : [`${what}: ${named(ids)}.`]);

/**
 * The refusal of a write that failed.
 * @param {string} slug
 * @param {any} error
 */
function writeRefusal(slug, error) {
  if (error?.code === 'LOCKED' || error?.code === 'LOCK_LOST' || error?.code === 'CHANGED') {
    return new Refusal(`Other programs keep writing the board "${slug}", so nothing was written: call this tool again in a few seconds.`);
  }
  // Only an error of the file system is told; any other is a fault of this program, and goes to the log.
  if (typeof error?.syscall !== 'string') return error;
  return new Refusal(`The board "${slug}" could not be written (${error.code}), so nothing was: ask the human to check that this user can write in the directory of the boards, and that the disk is not full, then call this tool again.`);
}

/**
 * Works on each item of a call. One that is refused is named, by its place in the call.
 * @template T
 * @param {string} field
 * @param {T[]} items
 * @param {(item: T) => string | undefined} idOf
 * @param {(item: T) => void} work
 */
function forEachItem(field, items, idOf, work) {
  for (const [at, item] of items.entries()) {
    try {
      work(item);
    } catch (error) {
      if (!(error instanceof DrawRefusal)) throw error;
      const id = idOf(item);
      const where = `${field}.${at}${id === undefined ? '' : ` (id ${quote(id)})`}`;
      const advice = error.advice === undefined ? '' : ` (${error.advice})`;
      throw new Refusal(`Nothing was written, because of ${where}: ${error.field === undefined ? '' : `"${error.field}": `}${error.message}${advice}.`);
    }
  }
}

/** What lies badly in the frames. @param {any[]} elements @param {Iterable<string>} items @param {string[]} followed */
function framesSaid(elements, items, followed) {
  const { outside, cut, strangers } = besideFrames(elements, items);
  const arrows = besideFrames(elements, followed);
  return [
    ...line('No longer inside their frame, though still members of it', [...outside, ...arrows.outside]),
    ...line('Cut by the edge of their frame', [...cut, ...arrows.cut]),
    ...line('Inside a frame without being members of it, so they will not follow when it is moved', strangers),
  ];
}

/**
 * Refuses a new element that would lie above another in the list and below it by its order key: the
 * greatest key that is well formed does not sort after one that is malformed, like "b1".
 * @param {string} slug
 * @param {any[]} before
 * @param {any[]} after
 */
function checkNewKeys(slug, before, after) {
  const old = new Set(before.map(({ id }) => id));
  /** @type {any} */
  let below = null;
  for (const element of after) {
    if (typeof element.index !== 'string' || element.index === '') continue;
    if (below !== null && !old.has(element.id) && !(below.index < element.index)) {
      throw new Refusal(`The board "${slug}" has a malformed order key (${quote(below.index)}, the "index" of ${quote(below.id)}) that a new element cannot sort after, so nothing was written: run \`pairsketch lint --fix\` on its file, or ask the human to, then call this tool again.`);
    }
    below = element;
  }
}

/**
 * Draws on a board: one reading, one write, or a refusal and no write at all.
 * @param {string} root
 * @param {string} slug
 * @param {(elements: any[]) => Drawn} draw may be called again, on what the file holds then
 * @param {AbortSignal} signal
 * @returns {Promise<string>}
 */
async function drawOn(root, slug, draw, signal) {
  const resolved = resolveBoardPath(root, slug);
  if (!('abs' in resolved)) throw fileRefusal(slug, 'missing');
  const { abs } = resolved;
  const { scene, said, touched } = await changeBoard(abs, (read) => {
    if (!read.ok) throw fileRefusal(slug, read.reason);
    const { scene: before, warnings } = parseScene(read.text);
    if (before === null) throw fileRefusal(slug, 'invalid');
    if (warnings.some(({ rule }) => rule === 'element/invalid' || rule === 'element/duplicate-id')) {
      throw new Refusal(`The board "${slug}" has elements that a write would lose (without an id, or with the id of another), so nothing was written: run \`pairsketch lint\` on its file, correct them there, then call this tool again.`);
    }
    const drawn = draw(before.elements);
    checkNewKeys(slug, before.elements, drawn.elements);
    const { elements, bumped } = bumpEditedElements(before.elements, drawn.elements);
    const after = { ...before, elements };
    const text = serializeScene(after);
    if (Buffer.byteLength(text) > MAX_BOARD_BYTES) {
      throw new Refusal(`The board "${slug}" would be larger than 32 MiB, which pairsketch does not open, so nothing was written: draw on another board (create_board makes one).`);
    }
    return { text, result: { scene: after, said: drawn.said, touched: new Set([...drawn.about, ...bumped]) } };
  }, signal).catch((error) => {
    throw writeRefusal(slug, error);
  });

  const concerned = scene.elements.filter((element) => touched.has(element.id));
  const diagnostics = [...lintScene(scene), ...await lintImages(abs, { ...scene, elements: concerned })]
    .filter(({ elementId }) => elementId !== null && touched.has(elementId));
  const more = diagnostics.length - MAX_DIAGNOSTICS;
  const lines = [
    ...said,
    ...(diagnostics.length === 0 ? [] : ['`pairsketch lint` says of these elements:']),
    ...diagnostics.slice(0, MAX_DIAGNOSTICS).map(({ severity, rule, elementId, message }) => `${severity} ${rule} ${quote(/** @type {string} */ (elementId))}: ${message.slice(0, 300)}`),
    ...(more > 0 ? [`and ${more} more.`] : []),
  ].join('\n');
  return lines.length > MAX_ANSWER ? `${lines.slice(0, MAX_ANSWER - 3)}...` : lines;
}

/**
 * @param {string} root
 * @param {string} slug
 * @param {string | undefined} title
 * @returns {Promise<string>}
 */
export async function createBoard(root, slug, title) {
  const resolved = resolveBoardPath(root, slug);
  if (!('abs' in resolved)) throw fileRefusal(slug, 'missing');
  const created = await createExclusive(resolved.abs, serializeScene(emptyScene(title))).catch((error) => {
    throw writeRefusal(slug, error);
  });
  if (!created) throw new Refusal(`There is already a board "${slug}": choose another name, or draw on that one after a look at it with read_board.`);
  return `Created the empty board "${slug}". The human finds it in the list of the boards.`;
}

/**
 * @param {string} root
 * @param {string} slug
 * @param {import('../draw/build.mjs').NewElement[]} items
 * @param {AbortSignal} signal
 * @returns {Promise<string>}
 */
export const addElements = (root, slug, items, signal) => drawOn(root, slug, (before) => {
  let elements = before;
  /** @type {string[]} */
  const added = [];
  forEachItem('elements', items, ({ id }) => id, (item) => {
    const drawn = addElement(elements, item);
    elements = drawn.elements;
    added.push(...drawn.added);
  });
  const labels = new Set(elements.filter(({ containerId }) => containerId != null).map(({ id }) => id));
  return {
    elements,
    about: added,
    said: [...line(`Added to "${slug}"`, added), ...framesSaid(elements, added.filter((id) => !labels.has(id)), [])],
  };
}, signal);

/**
 * @param {string} root
 * @param {string} slug
 * @param {Array<{ id: string } & import('../draw/change.mjs').Values>} items
 * @param {AbortSignal} signal
 * @returns {Promise<string>}
 */
export const changeElements = (root, slug, items, signal) => drawOn(root, slug, (before) => {
  let changed = before;
  forEachItem('changes', items, ({ id }) => id, ({ id, ...values }) => {
    changed = changeElement(changed, id, values);
  });
  const { elements, followed, left } = followWithArrows(before, changed);
  const ids = [...new Set(items.map(({ id }) => id))];
  const old = new Map(before.map((element) => [element.id, element]));
  // Not only those that the call names: the text of a label makes its shape larger.
  const moved = elements.filter((element) => element.containerId == null && isMoved(old.get(element.id), element) && !followed.includes(element.id)).map(({ id }) => id);
  return {
    elements,
    about: ids,
    said: [
      ...line(`Changed on "${slug}"`, ids),
      ...line('Arrows that followed', followed),
      ...line('Arrows that could not follow (with corners, turned, or between shapes too close) and stay as they were', left),
      ...framesSaid(elements, moved, followed),
    ],
  };
}, signal);

/**
 * @param {string} root
 * @param {string} slug
 * @param {string[]} ids
 * @param {AbortSignal} signal
 * @returns {Promise<string>}
 */
export const eraseFrom = (root, slug, ids, signal) => drawOn(root, slug, (before) => {
  forEachItem('ids', ids, (id) => id, (id) => { liveElement(before, id); });
  const {
    elements, erased, unbound, unframed,
  } = eraseElements(before, ids);
  return {
    elements,
    about: erased,
    said: [
      ...line(`Erased from "${slug}"`, erased),
      ...line('Arrows that stay, no longer bound to what was erased', unbound),
      ...line('Elements that stay, out of the erased frame', unframed),
    ],
  };
}, signal);

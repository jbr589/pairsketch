// `list_boards` and `read_board`: what the files say, in words. No server is needed for them.

import { BOARD_EXTENSION, resolveBoardPath } from '../server/guards.mjs';
import { listBoards, readBoardText, titleOf } from '../server/files.mjs';
import { isAllowedLink, parseScene } from '../scene/index.mjs';
import { Refusal } from './refusal.mjs';

/** Longest answer, in characters: a client cuts, or puts in a file, a longer one. */
export const MAX_ANSWER = 40_000;
/** Room kept for the last line of an answer. */
const LAST_LINE = 200;
const MAX_TITLE = 200;
/** Lengths tried, one after the other, for each text of an element that does not fit in an answer. */
const CUTS = [20_000, 4_000, 100];

/** The refusals about the file of a board, by the reason it cannot be used. @param {string} slug @param {string} reason */
export function fileRefusal(slug, reason) {
  if (reason === 'missing') return new Refusal(`There is no board "${slug}" in this directory: call list_boards for the names of those that are.`);
  if (reason === 'invalid') return new Refusal(`The file of the board "${slug}" is not a valid scene: run \`pairsketch lint\` on it, correct it, then call this tool again.`);
  return new Refusal(`The file of the board "${slug}" cannot be read: check that ${slug}${BOARD_EXTENSION} is a regular file (not a link) that you may read, of 32 MiB at most.`);
}

/** @param {unknown} value */
const isFrame = (value) => value === 'frame' || value === 'magicframe';

/** @param {string} text */
const shortTitle = (text) => JSON.stringify(text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE)}...` : text);

/** A number of the file, to the hundredth; null for anything else. @param {unknown} value */
const round = (value) => (typeof value === 'number' && Number.isFinite(value) ? Number(value.toFixed(2)) : null);

/**
 * One end of an arrow or a line: where it is, and the element it is bound to.
 * @param {any} element
 * @param {number} at
 * @param {string} binding
 */
function endOf(element, at, binding) {
  const point = Array.isArray(element['points']) ? element['points'].at(at) : undefined;
  const [dx, dy] = Array.isArray(point) ? point : [null, null];
  const to = element[binding]?.elementId;
  return {
    x: typeof dx === 'number' ? round(element['x'] + dx) : null,
    y: typeof dy === 'number' ? round(element['y'] + dy) : null,
    ...(typeof to === 'string' ? { elementId: to } : {}),
  };
}

/**
 * What an agent is told of an element. The names are those of the file, which it edits.
 * @param {any} element
 * @returns {Record<string, any>}
 */
function describe(element) {
  const { type } = element;
  const linear = type === 'arrow' || type === 'line';
  /** The value of a field, when it is a string. @param {string} key */
  const field = (key) => (typeof element[key] === 'string' ? { [key]: element[key] } : {});
  return {
    ...field('id'),
    ...field('type'),
    x: round(element['x']),
    y: round(element['y']),
    width: round(element['width']),
    height: round(element['height']),
    ...field('strokeColor'),
    ...field('backgroundColor'),
    ...(type === 'text' ? { ...field('text'), ...field('containerId') } : {}),
    ...(isFrame(type) ? field('name') : {}),
    ...(linear ? { start: endOf(element, 0, 'startBinding'), end: endOf(element, -1, 'endBinding') } : {}),
    ...(type === 'image' ? { fileId: typeof element['fileId'] === 'string' ? element['fileId'] : null } : {}),
    ...(typeof element['link'] === 'string' && isAllowedLink(element['link']) ? { link: element['link'] } : {}),
  };
}

/** Cuts every text of a value. @param {any} value @param {number} length @returns {any} */
function cut(value, length) {
  if (typeof value === 'string') return value.slice(0, length);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inside]) => [key, cut(inside, length)]));
}

/**
 * The line of an element, of `room` characters at most.
 * @param {any} element
 * @param {number} room
 * @returns {string}
 */
function lineOf(element, room) {
  const told = describe(element);
  let line = JSON.stringify(told);
  for (const length of CUTS) {
    if (line.length <= room) break;
    line = JSON.stringify({ ...cut(told, length), cut: `this element is too long for one answer: its texts are cut at ${length} characters, the file has them whole` });
  }
  return line;
}

/**
 * As many lines as fit in an answer.
 * @param {string[]} lines
 * @param {number} room
 */
function fill(lines, room) {
  let count = 0;
  let length = 0;
  while (count < lines.length && length + lines[count].length + 1 <= room) {
    length += lines[count].length + 1;
    count += 1;
  }
  return lines.slice(0, count);
}

/** @param {number} count @param {string} one @param {string} many */
const counted = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/**
 * @param {string} root
 * @returns {Promise<string>}
 */
export async function describeBoards(root) {
  const { boards, skipped } = await listBoards(root).catch(() => {
    throw new Refusal('The directory of the boards cannot be read: check that the one given to `pairsketch mcp --dir` is still there.');
  });
  const lines = [
    ...boards.map(({ slug, title }) => `${slug}: ${shortTitle(title)}`),
    ...skipped.map(({ name, why }) => `not a board: ${JSON.stringify(name)} (${why})`),
  ];
  const head = boards.length === 0
    ? 'No board in this directory: `pairsketch new <slug> --dir <dir>` makes one.'
    : `${counted(boards.length, 'board', 'boards')}, each with its title:`;
  const shown = fill(lines, MAX_ANSWER - head.length - LAST_LINE);
  const left = lines.length - shown.length;
  return [head, ...shown, ...(left > 0 ? [`${left} more are not listed: list the directory itself.`] : [])].join('\n');
}

/**
 * The live elements of a board, in the order of the stack, as many as fit in one answer.
 * @param {string} root
 * @param {string} slug
 * @param {number} after how many elements the answers before gave
 * @returns {Promise<string>}
 */
export async function describeBoard(root, slug, after) {
  const resolved = resolveBoardPath(root, slug);
  if (!('abs' in resolved)) throw fileRefusal(slug, 'missing');
  const read = await readBoardText(resolved.abs);
  if (!read.ok) throw fileRefusal(slug, read.reason);
  const { scene } = parseScene(read.text);
  if (scene === null) throw fileRefusal(slug, 'invalid');

  const live = scene.elements.filter((element) => element['isDeleted'] !== true);
  const elements = live.filter((element) => element['type'] !== 'iframe');
  if (after > 0 && after >= elements.length) {
    throw new Refusal(`The board "${slug}" has ${counted(elements.length, 'element', 'elements')} now, so none comes after ${after}: call read_board again without "after".`);
  }
  const iframes = live.length - elements.length;
  const head = [
    `Board "${slug}", title ${shortTitle(titleOf(slug, scene))}: ${counted(elements.length, 'live element', 'live elements')}, from the bottom of the stack to the top.`,
    ...(iframes > 0 ? [`${counted(iframes, 'iframe element is', 'iframe elements are')} left out: pairsketch never shows one.`] : []),
    ...(after > 0 ? [`The first ${after} are left out, as asked.`] : []),
  ].join('\n');
  const room = MAX_ANSWER - head.length - LAST_LINE;
  const shown = fill(elements.slice(after).map((element) => lineOf(element, room - 1)), room);
  const next = after + shown.length;
  const left = elements.length - next;
  return [head, ...shown, ...(left > 0 ? [`${counted(left, 'element is', 'elements are')} left: call read_board again with "after": ${next}.`] : [])].join('\n');
}

// The one place that builds an element, for `pairsketch add` and for the MCP tools. It works on a
// list of elements and never touches the disk.

import { randomInt } from 'node:crypto';
import { fractionalIndexError, generateKeyBetween } from '../scene/index.mjs';
import { DrawRefusal } from './refusal.mjs';

/** What an id given by hand looks like. */
export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const FONT_SIZE = 20;
const LINE_HEIGHT = 1.25;
/** Excalidraw font family number of the default hand-drawn font. */
const FONT_FAMILY = 5;
const UPPER_CASE_FACTOR = 0.72;
const LOWER_CASE_FACTOR = 0.64;
const WIDE_CHAR_FACTOR = 1;
const LABEL_PADDING = 24;
const DEFAULT_SHAPE_SIZE = { width: 160, height: 60 };
const NEW_ELEMENT_GAP = 60;
export const ARROW_GAP = 4;
/** Longest side given to an image without a size; a smaller picture keeps its own. */
const IMAGE_SIDE = 600;
const ARROW_ENDS = new Set(['rectangle', 'ellipse', 'diamond', 'text', 'image', 'frame', 'magicframe', 'embeddable', 'iframe']);

/**
 * @typedef {{ x: number, y: number, width: number, height: number }} Box
 * @typedef {{
 *   kind: 'rectangle' | 'ellipse' | 'diamond' | 'text' | 'arrow' | 'image', id?: string,
 *   x?: number, y?: number, width?: number, height?: number, label?: string, text?: string,
 *   from?: string, to?: string, stroke?: string, background?: string,
 *   picture?: { stem: string, width: number, height: number }, fileId?: string,
 * }} NewElement `picture` and `fileId` (its name in the folder) go with an image
 */

/** @param {unknown} value @returns {value is number} */
export const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);

/** Whether an element has a position and a size to calculate with. @param {any} element */
export const isPlaced = ({ x, y, width, height }) => [x, y, width, height].every(isNumber);

/** @param {number} value */
export const toHundredth = (value) => Math.round(value * 100) / 100;

/**
 * Rendered size of a text, estimated with the generation factors: 0.72 per character when the
 * text has no lower-case letter, 0.64 otherwise, one em for wide (East Asian) characters.
 * @param {string} text
 * @param {{ fontSize?: unknown, lineHeight?: unknown }} [font] of a text that is there already
 * @returns {{ width: number, height: number }}
 */
export function measureText(text, font = {}) {
  const fontSize = isNumber(font.fontSize) && font.fontSize > 0 ? font.fontSize : FONT_SIZE;
  const lineHeight = isNumber(font.lineHeight) && font.lineHeight > 0 ? font.lineHeight : LINE_HEIGHT;
  const lines = text.split('\n');
  const factor = text === text.toUpperCase() ? UPPER_CASE_FACTOR : LOWER_CASE_FACTOR;
  let widest = 0;
  for (const line of lines) {
    let width = 0;
    for (const char of line) {
      width += (char.codePointAt(0) ?? 0) >= 0x2e80 ? WIDE_CHAR_FACTOR : factor;
    }
    widest = Math.max(widest, width);
  }
  return { width: Math.ceil(widest * fontSize), height: Math.ceil(lines.length * fontSize * lineHeight) };
}

/**
 * The size of a shape that has a label: the one given, or the one that the label needs when it is larger.
 * @param {string} type
 * @param {{ width: number, height: number }} size
 * @param {{ width: number, height: number }} measured the label
 */
export function sizeForLabel(type, size, measured) {
  // A diamond only shows about half of its box width to a centred text.
  const room = type === 'diamond' ? 2 : 1;
  return {
    width: Math.max(size.width, (measured.width + LABEL_PADDING) * room),
    height: Math.max(size.height, (measured.height + LABEL_PADDING) * room),
  };
}

/**
 * Where a label goes in its shape.
 * @param {Box} shape
 * @param {{ width: number, height: number }} label
 */
export const centredIn = (shape, label) => ({
  x: Math.round(shape.x + (shape.width - label.width) / 2),
  y: Math.round(shape.y + (shape.height - label.height) / 2),
});

/** @param {string} text @returns {string} */
const slugify = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '');

/**
 * First free id of the form `<base>`, `<base>-2`, `<base>-3`, ...
 * @param {Set<string>} taken
 * @param {string} base
 */
export function freshId(taken, base) {
  let candidate = base;
  for (let n = 2; taken.has(candidate); n += 1) candidate = `${base}-${n}`;
  return candidate;
}

/** @param {any[]} elements @returns {string | null} greatest well-formed index in use */
export function lastIndex(elements) {
  /** @type {string | null} */
  let last = null;
  for (const element of elements) {
    const key = element['index'];
    if (typeof key === 'string' && fractionalIndexError(key) === null && (last === null || last < key)) last = key;
  }
  return last;
}

/**
 * Where a new element goes when no position is given: right of what exists, at its top edge.
 * @param {any[]} elements
 * @returns {{ x: number, y: number }}
 */
function defaultOrigin(elements) {
  let right = -Infinity;
  let top = Infinity;
  for (const element of elements) {
    const { x, y, width, isDeleted } = element;
    if (isDeleted === true || element['containerId'] != null) continue;
    if (![x, y, width].every(isNumber)) continue;
    right = Math.max(right, x + width);
    top = Math.min(top, y);
  }
  return Number.isFinite(right) ? { x: Math.round(right + NEW_ELEMENT_GAP), y: Math.round(top) } : { x: 0, y: 0 };
}

/** The fields every element carries. */
function baseElement(/** @type {string} */ id, /** @type {string} */ type, /** @type {string} */ index, stroke = '#1e1e1e') {
  return {
    id,
    type,
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    angle: 0,
    strokeColor: stroke,
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
    groupIds: /** @type {string[]} */ ([]),
    frameId: null,
    index,
    roundness: /** @type {any} */ (null),
    seed: randomInt(1, 2 ** 31 - 1),
    version: 1,
    versionNonce: randomInt(1, 2 ** 31 - 1),
    isDeleted: false,
    boundElements: /** @type {any} */ (null),
    updated: Date.now(),
    link: null,
    locked: false,
  };
}

/**
 * A text element: free (`container` null) or the label of a shape.
 * @param {{ id: string, index: string, text: string, x: number, y: number, container: string | null, stroke?: string }} spec
 */
function textElement({
  id, index, text, x, y, container, stroke,
}) {
  const { width, height } = measureText(text);
  return {
    ...baseElement(id, 'text', index, stroke),
    x,
    y,
    width,
    height,
    text,
    originalText: text,
    fontSize: FONT_SIZE,
    fontFamily: FONT_FAMILY,
    textAlign: container === null ? 'left' : 'center',
    verticalAlign: container === null ? 'top' : 'middle',
    containerId: container,
    autoResize: true,
    lineHeight: LINE_HEIGHT,
  };
}

/**
 * The label of a shape, centred in it.
 * @param {{ id: string, index: string, text: string }} spec
 * @param {Box & { id: string }} shape
 */
export const labelElement = (spec, shape) => textElement({ ...spec, ...centredIn(shape, measureText(spec.text)), container: shape.id });

/** @param {any} element @param {{ id: string, type: 'arrow' | 'text' }} bound */
export const withBound = (element, bound) => ({
  ...element,
  boundElements: [...(Array.isArray(element.boundElements) ? element.boundElements : []), bound],
});

/** Whether an arrow can end at an element. @param {any} element */
export const canCarryArrow = (element) => ARROW_ENDS.has(element.type) && element.containerId == null
  && isPlaced(element) && element.width > 0 && element.height > 0;

/**
 * Points of an arrow between two elements: from the border of each, along the line of centres.
 * @param {any} from
 * @param {any} to
 * @returns {{ start: [number, number], end: [number, number] }}
 */
function arrowEnds(from, to) {
  const advice = 'move them apart first';
  const centre = (/** @type {any} */ element) => [element.x + element.width / 2, element.y + element.height / 2];
  const [fromX, fromY] = centre(from);
  const [toX, toY] = centre(to);
  const dx = toX - fromX;
  const dy = toY - fromY;
  const length = Math.hypot(dx, dy);
  if (length === 0) throw new DrawRefusal('the two elements have the same centre', { advice });
  /** Fraction of the centre-to-centre segment that lies inside the element. */
  const inside = (/** @type {any} */ element) => {
    const halfWidth = element.width / 2;
    const halfHeight = element.height / 2;
    const ax = Math.abs(dx) / halfWidth;
    const ay = Math.abs(dy) / halfHeight;
    if (element.type === 'ellipse') return 1 / Math.hypot(ax, ay);
    if (element.type === 'diamond') return 1 / (ax + ay);
    return 1 / Math.max(ax, ay);
  };
  const along = (/** @type {number} */ fraction, /** @type {number} */ extra) => (fraction * length + extra) / length;
  const startFraction = along(inside(from), ARROW_GAP);
  const endFraction = 1 - along(inside(to), ARROW_GAP);
  if (!(startFraction < endFraction)) throw new DrawRefusal(`the two elements are too close or overlap; ${advice}`);
  return {
    start: [toHundredth(fromX + dx * startFraction), toHundredth(fromY + dy * startFraction)],
    end: [toHundredth(fromX + dx * endFraction), toHundredth(fromY + dy * endFraction)],
  };
}

/**
 * The fields of a straight arrow that its two ends decide.
 * @param {any} from
 * @param {any} to
 */
export function straightArrow(from, to) {
  const { start, end } = arrowEnds(from, to);
  const dx = toHundredth(end[0] - start[0]);
  const dy = toHundredth(end[1] - start[1]);
  return {
    x: start[0],
    y: start[1],
    width: Math.abs(dx),
    height: Math.abs(dy),
    points: [[0, 0], [dx, dy]],
  };
}

/**
 * @param {any[]} elements
 * @param {'from' | 'to'} field
 * @param {string} id
 */
function arrowEnd(elements, field, id) {
  const element = elements.find((candidate) => candidate.id === id);
  if (element === undefined || element.isDeleted === true) {
    throw new DrawRefusal(`no element with id ${JSON.stringify(id)}`, { field, advice: 'take an id from read_board, or of an element that comes before the arrow in this call' });
  }
  if (!canCarryArrow(element)) {
    throw new DrawRefusal(`element ${JSON.stringify(id)} cannot carry an arrow`, { field, advice: 'take a shape, a free text, an image or a frame' });
  }
  return element;
}

/**
 * Size of an image: the one asked for, the ratio of the picture kept when only one side is given.
 * @param {{ width: number, height: number }} picture
 * @param {number | undefined} width
 * @param {number | undefined} height
 * @returns {{ width: number, height: number }}
 */
export function imageSize(picture, width, height) {
  const round = (/** @type {number} */ value) => Math.max(0.01, toHundredth(value));
  if (width !== undefined) return { width, height: height ?? round((width * picture.height) / picture.width) };
  if (height !== undefined) return { width: round((height * picture.width) / picture.height), height };
  const scale = Math.min(1, IMAGE_SIDE / Math.max(picture.width, picture.height));
  return { width: round(picture.width * scale), height: round(picture.height * scale) };
}

/**
 * Adds one element, with its label, on top of the others. The others are left alone, except the
 * two ends of an arrow, which gain a binding.
 * @param {any[]} elements
 * @param {NewElement} spec
 * @returns {{ elements: any[], added: string[] }} the new list, and the ids that are new in it
 */
export function addElement(elements, spec) {
  const { kind, id: explicitId, label } = spec;
  const taken = new Set(elements.map((element) => element.id));
  const refuseTaken = (/** @type {string} */ id) => new DrawRefusal(`id ${JSON.stringify(id)} already exists`, { advice: 'give another id, or leave it out' });
  if (explicitId !== undefined && taken.has(explicitId)) throw refuseTaken(explicitId);

  const first = generateKeyBetween(lastIndex(elements), null);

  if (kind === 'arrow') {
    const fromId = /** @type {string} */ (spec.from);
    const toId = /** @type {string} */ (spec.to);
    const from = arrowEnd(elements, 'from', fromId);
    const to = arrowEnd(elements, 'to', toId);
    if (from === to) throw new DrawRefusal('"from" and "to" are the same element', { advice: 'give two' });
    const id = explicitId ?? freshId(taken, `arrow-${slugify(fromId)}-${slugify(toId)}`);
    const {
      x, y, width, height, points,
    } = straightArrow(from, to);
    const arrow = {
      ...baseElement(id, 'arrow', first, spec.stroke),
      x,
      y,
      width,
      height,
      roundness: { type: 2 },
      points,
      lastCommittedPoint: null,
      startBinding: { elementId: fromId, focus: 0, gap: ARROW_GAP },
      endBinding: { elementId: toId, focus: 0, gap: ARROW_GAP },
      startArrowhead: null,
      endArrowhead: 'arrow',
      elbowed: false,
    };
    const next = elements.map((element) => (element === from || element === to ? withBound(element, { id, type: 'arrow' }) : element));
    return { elements: [...next, arrow], added: [id] };
  }

  const origin = defaultOrigin(elements);
  const x = spec.x ?? origin.x;
  const y = spec.y ?? origin.y;

  if (kind === 'text') {
    const text = /** @type {string} */ (spec.text);
    const id = explicitId ?? freshId(taken, `text-${slugify(text) || 'note'}`);
    return {
      elements: [...elements, textElement({
        id, index: first, text, x, y, container: null, stroke: spec.stroke,
      })],
      added: [id],
    };
  }

  if (kind === 'image') {
    const picture = /** @type {{ stem: string, width: number, height: number }} */ (spec.picture);
    const id = explicitId ?? freshId(taken, `image-${slugify(picture.stem) || 'picture'}`);
    const image = {
      ...baseElement(id, 'image', first, 'transparent'), x, y, ...imageSize(picture, spec.width, spec.height), fileId: spec.fileId, status: 'saved', scale: [1, 1], crop: null,
    };
    return { elements: [...elements, image], added: [id] };
  }

  const id = explicitId ?? freshId(taken, `${kind === 'rectangle' ? 'rect' : kind}-${(label && slugify(label)) || 'shape'}`);
  const box = {
    ...baseElement(id, kind, first, spec.stroke),
    x,
    y,
    width: spec.width ?? DEFAULT_SHAPE_SIZE.width,
    height: spec.height ?? DEFAULT_SHAPE_SIZE.height,
  };
  if (spec.background !== undefined) box.backgroundColor = spec.background;
  if (kind !== 'ellipse') box.roundness = { type: kind === 'diamond' ? 2 : 3 };
  if (label === undefined) return { elements: [...elements, box], added: [id] };

  if (explicitId !== undefined && taken.has(`${id}-label`)) throw refuseTaken(`${id}-label`);
  const labelId = freshId(taken, `${id}-label`);
  Object.assign(box, sizeForLabel(kind, box, measureText(label)));
  const text = labelElement({ id: labelId, index: generateKeyBetween(first, null), text: label }, box);
  return { elements: [...elements, withBound(box, { id: labelId, type: 'text' }), text], added: [id, labelId] };
}

// Changes one element, with what is bound to it: its label, then the arrows that end at it.

import { fractionalIndexError, generateKeyBetween } from '../scene/index.mjs';
import {
  ARROW_GAP, canCarryArrow, centredIn, freshId, imageSize, isNumber, isPlaced, labelElement, lastIndex, measureText, sizeForLabel, straightArrow,
  toHundredth, withBound,
} from './build.mjs';
import { DrawRefusal } from './refusal.mjs';

/**
 * @typedef {{
 *   x?: number, y?: number, width?: number, height?: number, label?: string, text?: string, stroke?: string, background?: string,
 * }} Values
 */

const SHAPE_VALUES = ['x', 'y', 'width', 'height', 'label', 'stroke', 'background'];
/** The values that each kind of element takes; any other kind takes none. @type {Map<string, string[]>} */
const VALUES = new Map([
  ['rectangle', SHAPE_VALUES],
  ['ellipse', SHAPE_VALUES],
  ['diamond', SHAPE_VALUES],
  ['text', ['x', 'y', 'text', 'stroke']],
  ['label', ['text', 'stroke']],
  ['image', ['x', 'y', 'width', 'height']],
  ['freedraw', ['x', 'y', 'stroke']],
  ['arrow', ['stroke']],
  ['line', ['stroke']],
]);

/** @param {any} element */
const isLive = (element) => element !== undefined && element.isDeleted !== true;

/** @param {any} element @param {string} container */
const isLabelOf = (element, container) => isLive(element) && element.type === 'text' && element.containerId === container;

/**
 * The live element with this id.
 * @param {any[]} elements
 * @param {string} id
 */
export function liveElement(elements, id) {
  const element = elements.find((candidate) => candidate.id === id);
  if (!isLive(element)) throw new DrawRefusal('the board has no live element with this id', { advice: 'take the ids from read_board' });
  return element;
}

/**
 * The live labels of an element: one at most in a board that is right, two when the human and the
 * agent label a shape at the same moment.
 * @param {any[]} elements
 * @param {string} id
 */
export const labelsOf = (elements, id) => elements.filter((element) => isLabelOf(element, id));

/** @param {string[]} names */
const listed = (names) => names.map((name) => `"${name}"`).join(', ');

/**
 * Refuses the values that the element does not take.
 * @param {any[]} elements
 * @param {any} element
 * @param {string[]} given
 */
function checkValues(elements, element, given) {
  const { type } = element;
  const isLabel = type === 'text' && typeof element.containerId === 'string' && elements.some((owner) => owner.id === element.containerId && isLive(owner));
  const kind = isLabel ? 'label' : type;
  const takes = VALUES.get(kind);
  if (takes === undefined) {
    throw new DrawRefusal(`an element of the type ${JSON.stringify(type)} takes no value here`, { advice: 'edit it in the file, or ask the human to change it in the browser' });
  }
  const what = isLabel ? 'the label of another element' : `an element of the type "${type}"`;
  const others = given.filter((name) => !takes.includes(name));
  if (others.length > 0) throw new DrawRefusal(`${what} does not take ${listed(others)}`, { advice: `give only ${listed(takes)}` });
  if (given.length === 0) throw new DrawRefusal('there is no value to change', { advice: `${what} takes ${listed(takes)}` });
}

/** @param {any} element @param {string} what */
function checkPlaced(element, what) {
  if (!isPlaced(element)) throw new DrawRefusal(`the position or the size of ${what} is not a number in the file`, { advice: 'correct it in the file first' });
}

/** A text element with another text, measured with its own font. @param {any} element @param {string} text */
const withText = (element, text) => ({
  ...element, text, originalText: text, ...measureText(text, element),
});

/**
 * Puts a new label right above its shape in the stack, or on top of all when the keys leave no room there.
 * @param {any[]} elements
 * @param {any} shape
 * @param {string} text
 */
function insertLabel(elements, shape, text) {
  const id = freshId(new Set(elements.map((element) => element.id)), `${shape.id}-label`);
  const at = elements.findIndex((element) => element.id === shape.id) + 1;
  const [low, high] = [shape.index, elements[at]?.index ?? null];
  const valid = fractionalIndexError(low) === null && (high === null ? at === elements.length : fractionalIndexError(high) === null && low < high);
  const between = valid ? generateKeyBetween(low, high) : null;
  const fits = between !== null && elements.every((element) => element.index !== between);
  const label = {
    ...labelElement({ id, index: fits ? between : generateKeyBetween(lastIndex(elements), null), text }, shape),
    angle: shape.angle ?? 0,
    groupIds: shape.groupIds ?? [],
    frameId: shape.frameId ?? null,
  };
  const place = fits ? at : elements.length;
  return { elements: [...elements.slice(0, place), label, ...elements.slice(place)], id };
}

/**
 * The label that a shape shows: the first one that it lists, else the first of the board.
 * @param {any} shape
 * @param {any[]} labels
 */
function labelShown({ boundElements }, labels) {
  const bound = Array.isArray(boundElements) ? boundElements : [];
  return bound.map((entry) => labels.find(({ id }) => id === entry?.id)).find((label) => label !== undefined) ?? labels[0];
}

/**
 * Changes a shape, and has all its live labels follow. Only one of them takes the new text.
 * @param {any[]} elements
 * @param {any} shape
 * @param {Values} values
 * @param {any} [named] the label that `values.label` is for, when the call names it; else the one that the
 *   shape shows, or all of them when they are erased
 * @returns {any[]}
 */
function changeShape(elements, shape, values, named) {
  const labels = labelsOf(elements, shape.id);
  const label = named ?? labelShown(shape, labels);
  const { label: text } = values;
  let next = {
    ...shape,
    x: values.x ?? shape.x,
    y: values.y ?? shape.y,
    width: values.width ?? shape.width,
    height: values.height ?? shape.height,
    ...(values.background === undefined ? {} : { backgroundColor: values.background }),
  };
  const moves = [values.x, values.y, values.width, values.height, text].some((value) => value !== undefined);
  if (moves) checkPlaced(shape, 'the element');
  /** @param {(label: any) => any} [changed] */
  const replaced = (changed = (other) => other) => elements.map((element) => (element === shape ? next : labels.includes(element) ? changed(element) : element));

  if (label === undefined) {
    if (text === undefined || text === '') return replaced();
    Object.assign(next, sizeForLabel(shape.type, next, measureText(text)));
    const added = insertLabel(replaced(), next, text);
    return added.elements.map((element) => (element === next ? withBound(next, { id: added.id, type: 'text' }) : element));
  }
  if (text === '') {
    const gone = named === undefined ? labels : [named];
    if (Array.isArray(next.boundElements)) next = { ...next, boundElements: next.boundElements.filter((/** @type {any} */ bound) => !gone.some(({ id }) => id === bound?.id)) };
    return replaced((other) => (gone.includes(other) ? { ...other, isDeleted: true } : other));
  }
  if (!moves) return replaced();
  if (text === undefined && values.width === undefined && values.height === undefined) {
    return replaced((other) => {
      checkPlaced(other, 'its label');
      return { ...other, x: toHundredth(other.x + next.x - shape.x), y: toHundredth(other.y + next.y - shape.y) };
    });
  }
  const written = (/** @type {any} */ other) => (other === label && text !== undefined ? withText(label, text) : other);
  // Large enough for each of them, before any is centred.
  for (const other of labels.map(written)) Object.assign(next, sizeForLabel(shape.type, next, measureText(String(other.text), other)));
  return replaced((other) => {
    const centred = { ...written(other), ...centredIn(next, written(other)) };
    checkPlaced(centred, 'its label');
    return centred;
  });
}

/**
 * Changes one element, and its labels with it. The arrows that end at it are left as they are: see
 * `followWithArrows`. Neither the version nor the frame of an element changes here.
 * @param {any[]} elements
 * @param {string} id
 * @param {Values} values
 * @returns {any[]}
 */
export function changeElement(elements, id, values) {
  const element = liveElement(elements, id);
  checkValues(elements, element, Object.entries(values).filter(([, value]) => value !== undefined).map(([name]) => name));
  const {
    x, y, width, height, text, stroke,
  } = values;
  if (stroke !== undefined) {
    const { stroke: _, ...rest } = values;
    const drawn = elements.map((other) => (other === element ? { ...element, strokeColor: stroke } : other));
    return Object.values(rest).every((value) => value === undefined) ? drawn : changeElement(drawn, id, rest);
  }
  if (SHAPE_VALUES === VALUES.get(element.type)) return changeShape(elements, element, values);

  checkPlaced(element, 'the element');
  let next = { ...element, x: x ?? element.x, y: y ?? element.y };
  if (width !== undefined || height !== undefined) {
    if (element.width <= 0 || element.height <= 0) checkRatio(width, height);
    Object.assign(next, imageSize(element, width, height));
  }
  if (text !== undefined) {
    next = withText(next, text);
    const container = elements.find((other) => other.id === element.containerId && isLive(other));
    if (container !== undefined && SHAPE_VALUES === VALUES.get(container.type)) return changeShape(elements, container, { label: text }, element);
    // The label of an arrow stays where its middle was.
    if (container !== undefined) Object.assign(next, centredIn(element, next));
  }
  return elements.map((other) => (other === element ? next : other));
}

/** An image without a size has no ratio to keep. @param {number | undefined} width @param {number | undefined} height */
function checkRatio(width, height) {
  if (width === undefined || height === undefined) throw new DrawRefusal('the image has no size, so no ratio to keep', { advice: 'give both "width" and "height"' });
}

/**
 * Where a point goes when the element it is at moves or changes size: what is inside keeps its
 * place in proportion, what is past an edge keeps its distance to it.
 * @param {number} at
 * @param {number} start @param {number} size of the element before
 * @param {number} newStart @param {number} newSize
 */
function carried(at, start, size, newStart, newSize) {
  if (at <= start) return newStart - (start - at);
  if (at >= start + size) return newStart + newSize + (at - start - size);
  return newStart + ((at - start) / size) * newSize;
}

/** The middle of an arrow, where its label is. @param {any} arrow @returns {[number, number]} */
function middleOf({ x, y, points }) {
  const half = (points.length - 1) / 2;
  const [a, b] = [points[Math.floor(half)], points[Math.ceil(half)]];
  return [x + (a[0] + b[0]) / 2, y + (a[1] + b[1]) / 2];
}

/**
 * The arrow with its ends at the elements it is bound to, or null when it cannot follow them.
 * @param {any} arrow
 * @param {[any, any]} was the elements at its two ends before, undefined for an end that is free
 * @param {[any, any]} now the same after
 */
function follow(arrow, was, now) {
  const { x, y, points } = arrow;
  const usable = isNumber(x) && isNumber(y) && Array.isArray(points) && points.length >= 2
    && points.every((/** @type {any} */ point) => Array.isArray(point) && isNumber(point[0]) && isNumber(point[1]));
  if (arrow.elbowed === true || !usable) return null;
  if (points.length === 2 && now[0] !== undefined && now[1] !== undefined && now[0] !== now[1]) {
    if (!now.every(canCarryArrow)) return null;
    try {
      const bound = (/** @type {any} */ binding) => ({ ...binding, focus: 0, gap: ARROW_GAP });
      return {
        ...arrow, ...straightArrow(now[0], now[1]), angle: 0, startBinding: bound(arrow.startBinding), endBinding: bound(arrow.endBinding),
      };
    } catch (error) {
      if (error instanceof DrawRefusal) return null;
      throw error;
    }
  }
  // Its points turn with its angle, so that an end is not where they say.
  if ((arrow.angle ?? 0) !== 0) return null;
  /** How far each end goes. */
  const shifts = [[0, points[0]], [1, points[points.length - 1]]].map(([side, [dx, dy]]) => {
    const [before, after] = [was[side], now[side]];
    if (before === undefined || after === undefined || !isMoved(before, after)) return [0, 0];
    return [
      toHundredth(carried(x + dx, before.x, before.width, after.x, after.width) - x - dx),
      toHundredth(carried(y + dy, before.y, before.height, after.y, after.height) - y - dy),
    ];
  });
  const [[startX, startY], [endX, endY]] = shifts;
  // Its corners stay where they are, unless the whole arrow goes one way.
  const [cornerX, cornerY] = startX === endX && startY === endY ? [startX, startY] : [0, 0];
  const next = points.map((/** @type {number[]} */ [dx, dy], /** @type {number} */ at) => {
    if (at === 0) return [dx, dy];
    return at === points.length - 1 ? [dx - startX + endX, dy - startY + endY] : [dx - startX + cornerX, dy - startY + cornerY];
  });
  const span = (/** @type {number} */ axis) => {
    let [least, most] = [Infinity, -Infinity];
    for (const point of next) [least, most] = [Math.min(least, point[axis]), Math.max(most, point[axis])];
    return most - least;
  };
  const [width, height] = [span(0), span(1)];
  // An arrow without a length is one that the editor drops.
  if (width === 0 && height === 0) return null;
  return {
    ...arrow, x: x + startX, y: y + startY, width, height, points: next,
  };
}

/** Whether an element is not where, or not of the size, that it was. @param {any} before @param {any} after */
export const isMoved = (before, after) => ['x', 'y', 'width', 'height'].some((key) => before[key] !== after[key]);

/**
 * Has the arrows follow the elements that moved between two lists.
 * @param {any[]} before
 * @param {any[]} after
 * @returns {{ elements: any[], followed: string[], left: string[] }} `left`: arrows that cannot follow, as they were
 */
export function followWithArrows(before, after) {
  const old = new Map(before.map((element) => [element.id, element]));
  const present = new Map(after.map((element) => [element.id, element]));
  const moved = new Set(after.filter((element) => old.has(element.id) && isMoved(old.get(element.id), element)).map((element) => element.id));
  /** @type {string[]} */
  const followed = [];
  /** @type {string[]} */
  const left = [];
  for (const arrow of after) {
    if (arrow.type !== 'arrow' || !isLive(arrow)) continue;
    const ends = [arrow.startBinding?.elementId, arrow.endBinding?.elementId].map((id) => (isLive(present.get(id)) ? id : undefined));
    if (!ends.some((id) => moved.has(id))) continue;
    const next = follow(arrow, [old.get(ends[0]), old.get(ends[1])], [present.get(ends[0]), present.get(ends[1])]);
    if (next === null) {
      left.push(arrow.id);
      continue;
    }
    followed.push(arrow.id);
    present.set(arrow.id, next);
    const [from, to] = [middleOf(arrow), middleOf(next)];
    for (const label of labelsOf(after, arrow.id)) {
      if (isNumber(label.x) && isNumber(label.y)) present.set(label.id, { ...label, x: toHundredth(label.x + to[0] - from[0]), y: toHundredth(label.y + to[1] - from[1]) });
    }
  }
  return { elements: after.map((element) => present.get(element.id)), followed, left };
}

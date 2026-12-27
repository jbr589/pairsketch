// Pure decisions about the picture of a board that an agent asks for (no DOM, no Excalidraw):
// which part of the board, at which scale, and what to do when the file is too heavy.

/** Room around what is shown, in units of the board: the name of a frame, above it, fits in. */
const MARGIN = 40;
/** Longest side of the picture, in pixels. */
export const MAX_SIDE = 1568;
/** Pixels in one unit of the board, at most. */
const MAX_SCALE = 2;

/**
 * @typedef {readonly [number, number, number, number]} Box left, top, right, bottom
 * @typedef {{ x: number, y: number, width: number, height: number }} Region
 */

/** @param {Box} a @param {Box} b */
const overlap = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/**
 * The part of the board to show: these boxes and a margin.
 * @param {readonly Box[]} boxes at least one
 * @returns {Region}
 */
export function regionOf(boxes) {
  const x = Math.min(...boxes.map((box) => box[0])) - MARGIN;
  const y = Math.min(...boxes.map((box) => box[1])) - MARGIN;
  const region = {
    x,
    y,
    width: Math.max(...boxes.map((box) => box[2])) + MARGIN - x,
    height: Math.max(...boxes.map((box) => box[3])) + MARGIN - y,
  };
  if (!Object.values(region).every(Number.isFinite)) throw new RangeError('an element has no finite position');
  return region;
}

/**
 * The boxes that say how far a whole board goes. What is in a frame is cut at its edge, so its box
 * counts only when it is all outside, where the editor shows it.
 * @param {readonly { box: Box, frame: Box | null }[]} elements
 * @returns {Box[]}
 */
export const visibleBoxes = (elements) => elements.filter(({ box, frame }) => frame === null || !overlap(box, frame)).map(({ box }) => box);

/** @param {Region} region @param {Box} box */
export const isInside = ({ x, y, width, height }, box) => overlap([x, y, x + width, y + height], box);

/** @param {Region} region @returns {number} pixels in one unit of the board */
export const scaleOf = ({ width, height }) => Math.min(MAX_SCALE, MAX_SIDE / Math.max(width, height));

/** @param {Region} region @param {number} scale */
export function sizeOf({ width, height }, scale) {
  const pixels = (/** @type {number} */ length) => Math.min(MAX_SIDE, Math.max(1, Math.ceil(length * scale)));
  return { width: pixels(width), height: pixels(height) };
}

/**
 * The scale to try after a picture that is too heavy: the weight follows the surface.
 * @param {number} scale
 * @param {number} bytes
 * @param {number} limit
 */
export const lighterScale = (scale, bytes, limit) => scale * Math.min(0.9, 0.95 * Math.sqrt(limit / bytes));

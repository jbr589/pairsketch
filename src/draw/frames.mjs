// What an element that was drawn or moved is to the frames of the board. Nothing changes the frame
// of an element here: it is only told.

import { isNumber, isPlaced } from './build.mjs';

/**
 * The rectangle that an element takes on the board, or null when the file does not say.
 * @param {any} element
 * @returns {{ left: number, top: number, right: number, bottom: number } | null}
 */
function boundsOf(element) {
  if (!isPlaced(element)) return null;
  let { x: left, y: top } = element;
  if (Array.isArray(element.points)) {
    // The box of a line starts at its first point, which is not always its corner.
    for (const point of element.points) {
      left = Math.min(left, element.x + (isNumber(point?.[0]) ? point[0] : 0));
      top = Math.min(top, element.y + (isNumber(point?.[1]) ? point[1] : 0));
    }
  }
  const angle = isNumber(element.angle) ? element.angle : 0;
  const [cos, sin] = [Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle))];
  const [middleX, middleY] = [left + element.width / 2, top + element.height / 2];
  const halfWidth = (element.width * cos + element.height * sin) / 2;
  const halfHeight = (element.width * sin + element.height * cos) / 2;
  return {
    left: middleX - halfWidth, top: middleY - halfHeight, right: middleX + halfWidth, bottom: middleY + halfHeight,
  };
}

/**
 * How some elements lie to the frames: a member of a frame that is out of it, one that its edge
 * cuts, and an element that is inside a frame without being a member of it.
 * @param {any[]} elements
 * @param {Iterable<string>} ids
 * @returns {{ outside: string[], cut: string[], strangers: string[] }}
 */
export function besideFrames(elements, ids) {
  const wanted = new Set(ids);
  const frames = elements.filter((element) => element.isDeleted !== true && (element.type === 'frame' || element.type === 'magicframe'))
    .flatMap((element) => {
      const bounds = boundsOf(element);
      return bounds === null ? [] : [{ id: element.id, bounds }];
    });
  /** @type {{ outside: string[], cut: string[], strangers: string[] }} */
  const said = { outside: [], cut: [], strangers: [] };
  if (frames.length === 0) return said;
  for (const element of elements) {
    if (!wanted.has(element.id) || element.isDeleted === true) continue;
    const box = boundsOf(element);
    if (box === null) continue;
    const isIn = (/** @type {typeof box} */ frame) => box.left >= frame.left && box.top >= frame.top && box.right <= frame.right && box.bottom <= frame.bottom;
    const own = frames.find(({ id }) => id === element.frameId);
    if (own === undefined) {
      if (frames.some(({ bounds }) => isIn(bounds))) said.strangers.push(element.id);
    } else if (!isIn(own.bounds)) {
      const { bounds } = own;
      const apart = box.right <= bounds.left || box.left >= bounds.right || box.bottom <= bounds.top || box.top >= bounds.bottom;
      said[apart ? 'outside' : 'cut'].push(element.id);
    }
  }
  return said;
}

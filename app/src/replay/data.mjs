// Pure helpers of the replay page (no DOM, no Excalidraw, no network): reading `frames.json`
// and `labels.json`, the elements a frame may show, the viewport that fits them.

/** @typedef {Record<string, any>} SceneElement */
/** @typedef {{ lang: string, title: string, intro: string, play: string, pause: string, frame: string }} Labels */

export const DEFAULT_INTERVAL_MS = 800;
const MIN_INTERVAL_MS = 10;
const MAX_INTERVAL_MS = 60_000;
const MAX_TEXT = 500;
const PADDING = 0.85;

/** English labels, used when `labels.json` is absent or does not give a field. */
export const DEFAULT_LABELS = Object.freeze({ lang: 'en', title: '', intro: '', play: 'Play', pause: 'Pause', frame: 'Frame' });

/** @param {unknown} value @returns {value is Record<string, any>} */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Reads the body of `frames.json`: `{ version: 1, title, intervalMs?, frames: [{ elements }] }`.
 * @param {unknown} value
 * @returns {{ title: string, intervalMs: number, frames: SceneElement[][] }}
 */
export function parseFrames(value) {
  if (!isObject(value) || value['version'] !== 1) throw new Error('frames.json: "version" must be 1');
  if (!Array.isArray(value['frames']) || value['frames'].length === 0) throw new Error('frames.json: "frames" must be a non-empty list');
  const frames = value['frames'].map((frame, position) => {
    if (!isObject(frame) || !Array.isArray(frame['elements'])) throw new Error(`frames.json: frame ${position + 1} has no "elements" list`);
    return frame['elements'].filter((element) => isObject(element) && typeof element['id'] === 'string');
  });
  const given = value['intervalMs'];
  const intervalMs = typeof given === 'number' && Number.isFinite(given)
    ? Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, given))
    : DEFAULT_INTERVAL_MS;
  const title = typeof value['title'] === 'string' ? value['title'].slice(0, MAX_TEXT) : '';
  return { title, intervalMs, frames };
}

/**
 * Reads the body of `labels.json` (every field optional); a missing or malformed field keeps its
 * English default. `lang` must look like a language tag.
 * @param {unknown} value
 * @returns {Labels}
 */
export function parseLabels(value) {
  const labels = { ...DEFAULT_LABELS };
  if (!isObject(value)) return labels;
  for (const key of /** @type {const} */ (['title', 'intro', 'play', 'pause', 'frame'])) {
    const given = value[key];
    if (typeof given === 'string' && given.trim() !== '' && given.length <= MAX_TEXT) labels[key] = given;
  }
  const lang = value['lang'];
  if (typeof lang === 'string' && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(lang)) labels.lang = lang;
  return labels;
}

/**
 * What a frame may show: live elements only, without `iframe` (never rendered) and `image`
 * (the files do not travel).
 * @param {readonly SceneElement[]} elements
 * @returns {SceneElement[]}
 */
export function visibleElements(elements) {
  return elements.filter((element) => element['isDeleted'] !== true && element['type'] !== 'iframe' && element['type'] !== 'image');
}

/**
 * Every element seen in any frame, in its last version: the extent the whole replay needs.
 * @param {readonly (readonly SceneElement[])[]} frames
 * @returns {SceneElement[]}
 */
export function allElements(frames) {
  /** @type {Map<string, SceneElement>} */
  const last = new Map();
  for (const frame of frames) for (const element of visibleElements(frame)) last.set(element['id'], element);
  return [...last.values()];
}

/**
 * A viewport (scroll and zoom, the editor's own units) that centres the elements in a view of
 * `width` x `height` pixels, never zoomed in past 1.
 * @param {readonly SceneElement[]} elements
 * @param {number} width
 * @param {number} height
 * @returns {{ scrollX: number, scrollY: number, zoom: number }}
 */
export function fitViewport(elements, width, height) {
  const finite = (/** @type {unknown} */ n) => (typeof n === 'number' && Number.isFinite(n) ? n : 0);
  if (elements.length === 0 || !(width > 0) || !(height > 0)) return { scrollX: 0, scrollY: 0, zoom: 1 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const element of elements) {
    const x = finite(element['x']);
    const y = finite(element['y']);
    minX = Math.min(minX, x, x + finite(element['width']));
    maxX = Math.max(maxX, x, x + finite(element['width']));
    minY = Math.min(minY, y, y + finite(element['height']));
    maxY = Math.max(maxY, y, y + finite(element['height']));
  }
  const boxWidth = Math.max(1, maxX - minX);
  const boxHeight = Math.max(1, maxY - minY);
  const zoom = Math.min(1, (PADDING * width) / boxWidth, (PADDING * height) / boxHeight);
  return {
    scrollX: (width / zoom - boxWidth) / 2 - minX,
    scrollY: (height / zoom - boxHeight) / 2 - minY,
    zoom,
  };
}

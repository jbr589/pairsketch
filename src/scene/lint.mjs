// Scene lint: mechanical checks on a parsed scene, as diagnostics.
// Pure module: no I/O, no host globals.

import { diagnostic, ELEMENT_TYPES, serializeScene } from './scene.mjs';
import { fractionalIndexError } from './fractional-index.mjs';

/** @typedef {import('./scene.mjs').Diagnostic} Diagnostic */

/** Size above which a scene file is reported (canonical text, UTF-8 bytes). */
const SIZE_LIMIT = 2 * 1024 * 1024;
/** Slack, in pixels, when comparing a line or arrow box with its points. */
const GEOMETRY_TOLERANCE = 1;
/** Estimated glyph width as a fraction of the font size. */
const UPPER_CASE_FACTOR = 0.6;
const LOWER_CASE_FACTOR = 0.53;

/** @param {unknown} value @returns {value is Record<string, any>} */
const isObject = (value) => typeof value === 'object' && value !== null;

/** @param {any} element @returns {string | null} */
const idOf = (element) => (isObject(element) && typeof element['id'] === 'string' ? element['id'] : null);

/** @param {any} element */
const isLive = (element) => isObject(element) && element['isDeleted'] !== true;

/**
 * UTF-8 size of a string without any encoder global.
 * @param {string} text
 */
function utf8Length(text) {
  let bytes = 0;
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      at += 1;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * Order keys: present, well formed, unique, strictly increasing along the array.
 * @param {any[]} elements
 * @param {Diagnostic[]} out
 */
function lintIndices(elements, out) {
  /** @type {Map<string, string | null>} */
  const firstHolder = new Map();
  /** @type {string | null} */
  let previousKey = null;
  for (const element of elements) {
    const key = isObject(element) ? element['index'] : undefined;
    const id = idOf(element);
    if (typeof key !== 'string' || key.length === 0) {
      out.push(diagnostic('index/missing', 'error', id, 'element has no index'));
      continue;
    }
    const reason = fractionalIndexError(key);
    if (reason) out.push(diagnostic('index/malformed', 'error', id, `malformed index ${JSON.stringify(key)}: ${reason}`));
    if (firstHolder.has(key)) {
      out.push(diagnostic('index/duplicate', 'error', id, `index ${JSON.stringify(key)} already used by ${JSON.stringify(firstHolder.get(key))}`));
    } else {
      firstHolder.set(key, id);
    }
    if (previousKey !== null && !(previousKey < key)) {
      out.push(diagnostic('index/unsorted', 'error', id, `index ${JSON.stringify(key)} does not sort after ${JSON.stringify(previousKey)}`));
    }
    previousKey = key;
  }
}

/**
 * Arrows and lines: points are deltas from the start, the box matches the points.
 * @param {any} element
 * @param {Diagnostic[]} out
 */
function lintLinear(element, out) {
  const id = idOf(element);
  const points = element['points'];
  const wellFormed = Array.isArray(points) && points.length >= 2
    && points.every((/** @type {any} */ point) => Array.isArray(point) && point.length >= 2
      && typeof point[0] === 'number' && typeof point[1] === 'number');
  if (!wellFormed) {
    out.push(diagnostic('geometry/bad-points', 'error', id, 'points are missing or malformed (expected at least two [x, y] pairs)'));
    return;
  }
  const [firstX, firstY] = points[0];
  if (firstX !== 0 || firstY !== 0) {
    out.push(diagnostic('geometry/first-point-nonzero', 'error', id, `first point is [${firstX}, ${firstY}] instead of [0, 0] (points are deltas)`));
  }
  // Loops, not `Math.max(...list)`: a spread of a very long list overflows the stack.
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of /** @type {number[][]} */ (points)) {
    if (point[0] < minX) minX = point[0];
    if (point[0] > maxX) maxX = point[0];
    if (point[1] < minY) minY = point[1];
    if (point[1] > maxY) maxY = point[1];
  }
  const boxWidth = maxX - minX;
  const boxHeight = maxY - minY;
  const { width, height } = element;
  if (!(Math.abs(boxWidth - (typeof width === 'number' ? width : NaN)) <= GEOMETRY_TOLERANCE)) {
    out.push(diagnostic('geometry/bbox-mismatch', 'error', id, `width ${width} does not match the points (${boxWidth})`));
  }
  if (!(Math.abs(boxHeight - (typeof height === 'number' ? height : NaN)) <= GEOMETRY_TOLERANCE)) {
    out.push(diagnostic('geometry/bbox-mismatch', 'error', id, `height ${height} does not match the points (${boxHeight})`));
  }
}

/**
 * Text and container must reference each other; arrows only need an existing target.
 * @param {any[]} elements
 * @param {Diagnostic[]} out
 */
function lintBindings(elements, out) {
  /** @type {Map<string, any>} */
  const byId = new Map();
  for (const element of elements) {
    const id = idOf(element);
    if (id !== null) byId.set(id, element);
  }
  for (const element of elements) {
    if (!isLive(element)) continue;
    const id = idOf(element);
    if (Array.isArray(element['boundElements'])) {
      for (const bound of element['boundElements']) {
        const targetId = isObject(bound) && typeof bound['id'] === 'string' ? bound['id'] : null;
        if (targetId === null) {
          out.push(diagnostic('binding/malformed', 'error', id, 'a boundElements entry has no usable id'));
          continue;
        }
        const target = byId.get(targetId);
        if (!isLive(target)) {
          out.push(diagnostic('binding/dangling', 'error', id, `boundElements references ${JSON.stringify(targetId)} (${target === undefined ? 'absent' : 'deleted'})`));
        } else if (bound['type'] === 'text' && target['containerId'] !== id) {
          out.push(diagnostic('binding/asymmetric', 'error', id,
            `one-sided binding: lists text ${JSON.stringify(targetId)} whose containerId is ${JSON.stringify(target['containerId'] ?? null)}; set both sides or neither`));
        }
      }
    }
    if (typeof element['containerId'] === 'string') {
      const container = byId.get(element['containerId']);
      if (!isLive(container)) {
        out.push(diagnostic('binding/dangling', 'error', id, `containerId references ${JSON.stringify(element['containerId'])} (${container === undefined ? 'absent' : 'deleted'})`));
      } else if (!(Array.isArray(container['boundElements'])
        && container['boundElements'].some((/** @type {any} */ bound) => isObject(bound) && bound['type'] === 'text' && bound['id'] === id))) {
        out.push(diagnostic('binding/asymmetric', 'error', id,
          `one-sided binding: containerId is ${JSON.stringify(element['containerId'])} but that container does not list this text; set both sides or neither`));
      }
    }
  }
}

/**
 * Estimated rendered width of a text, from its longest line.
 * @param {string} text
 * @param {number} fontSize
 */
function estimateWidth(text, fontSize) {
  let widest = 0;
  for (const line of text.split('\n')) {
    let width = 0;
    for (const char of line) width += (char !== char.toLowerCase() ? UPPER_CASE_FACTOR : LOWER_CASE_FACTOR) * fontSize;
    if (width > widest) widest = width;
  }
  return widest;
}

/**
 * A text wider than its box, by a per-character estimate; a bound text is compared with its container.
 * @param {any} element
 * @param {Map<string, any>} byId
 * @param {Diagnostic[]} out
 */
function lintTextWidth(element, byId, out) {
  const { text, fontSize, width } = element;
  if (typeof text !== 'string' || typeof fontSize !== 'number') return;
  const container = typeof element['containerId'] === 'string' ? byId.get(element['containerId']) : undefined;
  const limit = isObject(container) && typeof container['width'] === 'number' ? container['width'] : width;
  if (typeof limit !== 'number') return;
  const needed = estimateWidth(text, fontSize);
  if (limit < needed) {
    out.push(diagnostic('text/width-underflow', 'warn', idOf(element),
      `text needs about ${Math.round(needed)}px but its ${isObject(container) ? 'container' : 'box'} is ${limit}px wide`));
  }
}

/**
 * Characters a browser drops or ignores while it reads the scheme of a link: control and
 * white space characters, zero-width and invisible format characters.
 */
const SCHEME_NOISE = /[\s\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/g;
const UNSAFE_LINK = /^(javascript|data|vbscript):/i;

/** @param {string} link */
const hasUnsafeScheme = (link) => UNSAFE_LINK.test(link.replace(SCHEME_NOISE, ''));

/**
 * Lint a scene. Severities: `error` for what breaks rendering or safety, `warn` for the rest.
 * @param {{ elements?: any[], appState?: any, files?: any }} scene
 * @returns {Diagnostic[]}
 */
export function lintScene(scene) {
  /** @type {Diagnostic[]} */
  const out = [];
  const elements = scene && Array.isArray(scene.elements) ? scene.elements : [];

  lintIndices(elements, out);

  for (const element of elements) {
    if (isLive(element) && (element['type'] === 'arrow' || element['type'] === 'line')) lintLinear(element, out);
  }
  lintBindings(elements, out);

  /** @type {Map<string, any>} */
  const byId = new Map();
  for (const element of elements) {
    const id = idOf(element);
    if (id !== null) byId.set(id, element);
  }
  for (const element of elements) {
    if (!isObject(element)) continue;
    const id = idOf(element);
    if (typeof element['link'] === 'string' && hasUnsafeScheme(element['link'])) {
      out.push(diagnostic('link/unsafe-scheme', 'error', id, `link uses an unsafe scheme: ${JSON.stringify(element['link'].slice(0, 40))}`));
    }
    if (isLive(element) && element['type'] === 'iframe') {
      out.push(diagnostic('element/unsafe-frame', 'error', id, 'iframe elements are not supported: the server and the browser application drop them'));
    }
    if (typeof element['type'] !== 'string' || !ELEMENT_TYPES.has(element['type'])) {
      out.push(diagnostic('element/unknown-type', 'warn', id, `unknown element type ${JSON.stringify(element['type'] ?? null)}`));
    }
    if (isLive(element) && element['type'] === 'text') lintTextWidth(element, byId, out);
  }

  const files = scene && isObject(scene.files) ? scene.files : {};
  if (Object.keys(files).length > 0) {
    out.push(diagnostic('scene/files-present', 'warn', null, 'the scene embeds files; the server never sends them to the browser and never rewrites them'));
  }
  const text = serializeScene({
    elements,
    appState: scene && isObject(scene.appState) ? scene.appState : {},
    files,
  });
  const bytes = utf8Length(text);
  if (bytes > SIZE_LIMIT) {
    out.push(diagnostic('scene/size', 'warn', null, `canonical text is ${bytes} bytes, above ${SIZE_LIMIT}`));
  }
  return out;
}

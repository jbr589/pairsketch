// One SVG fragment per Excalidraw element of the flat exporter, plus its bounding box.
// Geometry is rounded to integers; an attribute is written only when it differs from what the
// root group (or the SVG default) already gives. Pure: no I/O, no host globals.

import { INK_VALUE } from './colors.mjs';
import { escapeXml, oneLine, stripForbidden } from './xml.mjs';

/**
 * @typedef {{ minX: number, minY: number, maxX: number, maxY: number }} Bounds
 * @typedef {{ markup: string, bounds: Bounds | null }} Piece  `bounds` is null when nothing is drawn
 * @typedef {import('./colors.mjs').Palette} Palette
 * @typedef {{
 *   palette: Palette,
 *   warn: import('./colors.mjs').Warn,
 *   warnOnce: (rule: string, key: string, elementId: string, message: string) => void,
 * }} Context
 * @typedef {Record<string, any>} Element
 */

/** The types that are drawn; every other type is reported and left out. */
export const DRAWN_TYPES = new Set(['rectangle', 'ellipse', 'diamond', 'line', 'arrow', 'text']);

const DASHES = new Map([['solid', undefined], ['dashed', '8 8'], ['dotted', '2 6']]);
const ANCHORS = new Map([['left', undefined], ['center', 'middle'], ['right', 'end']]);
const DEFAULT_STROKE_WIDTH = 2;
const DEFAULT_LINE_HEIGHT = 1.25;
/** The baseline of a first line, as a share of the font size under its line box top. */
const BASELINE_SHARE = 0.9;

/** @param {unknown} value @returns {string} a raw value, cut and made safe to quote in a one-line warning */
const shown = (value) => oneLine(String(value).slice(0, 40));
/** @param {unknown} value @param {number} fallback @returns {number} */
const num = (value, fallback) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
/** Beyond this, a coordinate or a size is cut: sums of finite numbers stay finite in the SVG. */
const LIMIT = 2 ** 50;
/** @param {number} value @returns {number} the value, held within plus or minus `LIMIT` */
const clamp = (value) => Math.max(-LIMIT, Math.min(LIMIT, value));
/** @param {unknown} value @param {number} fallback @returns {number} */
const int = (value, fallback = 0) => clamp(Math.round(num(value, fallback)));

/**
 * Attributes in order; an undefined value is left out. Values are numbers or fixed strings of
 * this module, never user text (user text only goes through `escapeXml` in element bodies).
 * @param {Array<[string, string | number | undefined]>} pairs
 * @returns {string}
 */
const attrs = (pairs) => pairs.filter(([, value]) => value !== undefined).map(([name, value]) => ` ${name}="${value}"`).join('');

/** @param {number} value @returns {string} a number with at most two decimals, no trailing zeros */
const compact = (value) => String(Number(value.toFixed(2)));

/** @param {Element} element @returns {string | undefined} the `opacity` attribute, absent at full opacity */
function opacityAttr(element) {
  const opacity = Math.min(100, Math.max(0, num(element['opacity'], 100)));
  return opacity === 100 ? undefined : compact(opacity / 100);
}

/**
 * The attributes shared by every stroked shape that differ from the defaults.
 * @param {Element} element
 * @param {Context} context
 * @returns {Array<[string, string | undefined]>}
 */
function strokeExtras(element, context) {
  const width = num(element['strokeWidth'], DEFAULT_STROKE_WIDTH);
  let dash;
  const style = element['strokeStyle'];
  if (style !== undefined && style !== null) {
    if (DASHES.has(style)) dash = DASHES.get(style);
    else context.warnOnce('style/unknown', `stroke:${String(style).slice(0, 40)}`, element['id'], `stroke style "${shown(style)}" is not solid, dashed or dotted, using solid`);
  }
  return [
    ['stroke-width', width !== DEFAULT_STROKE_WIDTH && width > 0 ? compact(width) : undefined],
    ['stroke-dasharray', dash],
    ['opacity', opacityAttr(element)],
  ];
}

/** @param {Element} element @returns {{ left: number, top: number, width: number, height: number }} */
function box(element) {
  let left = int(element['x']);
  let top = int(element['y']);
  let width = int(element['width']);
  let height = int(element['height']);
  if (width < 0) {
    left += width;
    width = -width;
  }
  if (height < 0) {
    top += height;
    height = -height;
  }
  return { left, top, width, height };
}

/** @param {{ left: number, top: number, width: number, height: number }} frame @returns {Bounds} */
const boundsOf = ({ left, top, width, height }) => ({ minX: left, minY: top, maxX: left + width, maxY: top + height });

/**
 * @param {Element} element
 * @param {Context} context
 * @returns {Piece}
 */
function rectangle(element, context) {
  const frame = box(element);
  const { left, top, width, height } = frame;
  const { id } = element;
  const radius = element['roundness'] ? Math.max(1, Math.min(32, Math.round(Math.min(frame.width, frame.height) * 0.25))) : undefined;
  const markup = `<rect${attrs([
    ['x', left], ['y', top], ['width', width], ['height', height], ['rx', radius],
    ['fill', context.palette.fill(element['backgroundColor'], id)],
    ['stroke', context.palette.stroke(element['strokeColor'], id)],
    ...strokeExtras(element, context),
  ])}/>`;
  return { markup, bounds: boundsOf(frame) };
}

/**
 * @param {Element} element
 * @param {Context} context
 * @returns {Piece}
 */
function ellipse(element, context) {
  const frame = box(element);
  const { left, top } = frame;
  const { id } = element;
  const rx = Math.round(frame.width / 2);
  const ry = Math.round(frame.height / 2);
  const markup = `<ellipse${attrs([
    ['cx', left + rx], ['cy', top + ry], ['rx', rx], ['ry', ry],
    ['fill', context.palette.fill(element['backgroundColor'], id)],
    ['stroke', context.palette.stroke(element['strokeColor'], id)],
    ...strokeExtras(element, context),
  ])}/>`;
  return { markup, bounds: boundsOf(frame) };
}

/**
 * @param {Element} element
 * @param {Context} context
 * @returns {Piece}
 */
function diamond(element, context) {
  const frame = box(element);
  const { id } = element;
  const midX = frame.left + Math.round(frame.width / 2);
  const midY = frame.top + Math.round(frame.height / 2);
  const right = frame.left + frame.width;
  const bottom = frame.top + frame.height;
  const markup = `<polygon${attrs([
    ['points', `${midX},${frame.top} ${right},${midY} ${midX},${bottom} ${frame.left},${midY}`],
    ['fill', context.palette.fill(element['backgroundColor'], id)],
    ['stroke', context.palette.stroke(element['strokeColor'], id)],
    ...strokeExtras(element, context),
  ])}/>`;
  return { markup, bounds: boundsOf(frame) };
}

/** @typedef {[number, number]} Point */

/**
 * The absolute, rounded points of a line or an arrow, or null when it has fewer than two.
 * @param {Element} element
 * @returns {Point[] | null}
 */
function pointsOf(element) {
  const raw = element['points'];
  if (!Array.isArray(raw)) return null;
  /** @type {Point[]} */
  const points = [];
  for (const item of raw) {
    if (!Array.isArray(item)) return null;
    points.push([int(element['x']) + int(item[0]), int(element['y']) + int(item[1])]);
  }
  return points.length >= 2 ? points : null;
}

/**
 * A filled triangle ending on `tip`, pointing away from `from`.
 * @param {Point} tip
 * @param {Point} from
 * @param {number} strokeWidth
 * @returns {string} the `points` attribute value
 */
function head(tip, from, strokeWidth) {
  const dx = tip[0] - from[0];
  const dy = tip[1] - from[1];
  const norm = Math.hypot(dx, dy) || 1;
  const ux = dx / norm;
  const uy = dy / norm;
  const length = 12 + strokeWidth;
  const half = length * 0.4;
  const baseX = tip[0] - ux * length;
  const baseY = tip[1] - uy * length;
  const corners = [
    [Math.round(baseX - uy * half), Math.round(baseY + ux * half)],
    [Math.round(baseX + uy * half), Math.round(baseY - ux * half)],
  ];
  return [tip, ...corners].map(([px, py]) => `${px},${py}`).join(' ');
}

/** The head shapes drawn as a triangle; any other head is drawn as one too, with a warning. */
const TRIANGLE_HEADS = new Set(['arrow', 'triangle']);

/**
 * @param {Element} element
 * @param {Context} context
 * @param {boolean} arrow
 * @returns {Piece | null} null when the element has no usable points
 */
function stroked(element, context, arrow) {
  const points = pointsOf(element);
  if (points === null) return null;
  const { id } = element;
  const color = context.palette.stroke(element['strokeColor'], id);
  const extras = strokeExtras(element, context);
  let markup = `<polyline${attrs([
    ['points', points.map(([px, py]) => `${px},${py}`).join(' ')],
    ['fill', 'none'],
    ['stroke', color],
    ...extras,
  ])}/>`;
  if (arrow) {
    const width = num(element['strokeWidth'], DEFAULT_STROKE_WIDTH);
    const fill = color === INK_VALUE ? undefined : color;
    const ends = [
      ['endArrowhead', points[points.length - 1], points[points.length - 2]],
      ['startArrowhead', points[0], points[1]],
    ];
    for (const [key, tip, from] of /** @type {Array<[string, Point, Point]>} */ (ends)) {
      const kind = element[key];
      if (kind === undefined || kind === null) continue;
      if (!TRIANGLE_HEADS.has(kind)) {
        context.warnOnce('arrowhead/unknown', String(kind).slice(0, 40), id, `arrowhead "${shown(kind)}" is not drawn, using a triangle`);
      }
      markup += `<polygon${attrs([['points', head(tip, from, width)], ['fill', fill], ['opacity', opacityAttr(element)]])}/>`;
    }
  }
  // Loops, not `Math.min(...list)`: a spread of a very long list overflows the stack.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [px, py] of points) {
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  return { markup, bounds: { minX, minY, maxX, maxY } };
}

/**
 * One `<text>` per non-blank line; control characters are removed and reported.
 * @param {Element} element
 * @param {Context} context
 * @returns {Piece}
 */
function text(element, context) {
  const { id } = element;
  const raw = typeof element['text'] === 'string' ? element['text'] : '';
  const { text: clean, removed } = stripForbidden(raw);
  if (removed > 0) context.warn('text/control-char', id, `${removed} control character(s) removed from the text`);
  const lines = clean.split('\n');
  const fontSize = Math.max(1, int(element['fontSize'], 20));
  const lineHeight = clamp(fontSize * num(element['lineHeight'], DEFAULT_LINE_HEIGHT));
  const left = int(element['x']);
  const top = int(element['y']);
  let longest = 0;
  for (const line of lines) if (line.length > longest) longest = line.length;
  const width = Math.max(int(element['width']) > 0 ? int(element['width']) : Math.round(longest * fontSize * 0.6), 1);
  const height = Math.max(int(element['height']), Math.round(lines.length * lineHeight));

  let anchor;
  const align = element['textAlign'];
  if (align !== undefined && align !== null) {
    if (ANCHORS.has(align)) anchor = ANCHORS.get(align);
    else context.warnOnce('text/unknown-align', String(align).slice(0, 40), id, `text alignment "${shown(align)}" is not left, center or right, using left`);
  }
  const x = anchor === 'middle' ? left + Math.round(width / 2) : anchor === 'end' ? left + width : left;
  const ink = context.palette.stroke(element['strokeColor'], id);
  const opacity = Math.min(100, Math.max(0, num(element['opacity'], 100)));
  const common = /** @type {Array<[string, string | number | undefined]>} */ ([
    ['font-size', fontSize],
    ['font-family', element['fontFamily'] === 3 ? 'var(--font-mono)' : undefined],
    ['text-anchor', anchor],
    ['fill', ink === INK_VALUE ? undefined : ink],
    ['opacity', opacity === 100 ? undefined : compact(opacity / 100)],
  ]);
  let markup = '';
  lines.forEach((line, index) => {
    if (line.trim() === '') return;
    const baseline = Math.round(top + index * lineHeight + fontSize * BASELINE_SHARE);
    markup += `<text${attrs([['x', x], ['y', baseline], ...common])}>${escapeXml(line)}</text>`;
  });
  if (markup === '') return { markup, bounds: null };
  return { markup, bounds: boundsOf({ left, top, width, height }) };
}

/**
 * Renders one drawn element. Returns null when its geometry is unusable.
 * @param {Element} element a non-deleted element whose type is in DRAWN_TYPES
 * @param {Context} context
 * @returns {Piece | null}
 */
export function renderElement(element, context) {
  switch (element['type']) {
    case 'rectangle': return rectangle(element, context);
    case 'ellipse': return ellipse(element, context);
    case 'diamond': return diamond(element, context);
    case 'line': return stroked(element, context, false);
    case 'arrow': return stroked(element, context, true);
    case 'text': return text(element, context);
    default: return null;
  }
}

// Shared kit for the export judges: guarded loading, element builders, a tiny
// tag tokenizer for the SVG text, an XML entity decoder. No application code.

import assert from 'node:assert/strict';
import { loadSrc } from '../unit/builders.mjs';

export const loadExport = () => loadSrc('export/index.mjs');

/** Runs `exportFlat` through the guarded import; a missing module is an assertion failure. */
export async function flat(scene, options) {
  const { exportFlat } = await loadExport();
  assert.equal(typeof exportFlat, 'function', 'exportFlat is not exported by src/export/index.mjs');
  return exportFlat(scene, options);
}

const BASE = {
  x: 0,
  y: 0,
  width: 100,
  height: 60,
  angle: 0,
  strokeColor: '#1e1e1e',
  backgroundColor: 'transparent',
  fillStyle: 'solid',
  strokeWidth: 2,
  strokeStyle: 'solid',
  roughness: 1,
  opacity: 100,
  groupIds: [],
  frameId: null,
  roundness: null,
  seed: 1,
  version: 1,
  versionNonce: 1,
  isDeleted: false,
  boundElements: null,
  updated: 1,
  link: null,
  locked: false,
};

let counter = 0;
const nextIndex = () => `a${String.fromCharCode(48 + (counter++ % 10))}`;

/** A fully styled element of any geometric type (rectangle, ellipse, diamond, freedraw, ...). */
export function shape(type, id, over = {}) {
  return { ...BASE, type, id, index: nextIndex(), ...over };
}

export const box = (id, over = {}) => shape('rectangle', id, over);

/** A text element; `text` may hold several lines. */
export function words(id, text, over = {}) {
  return shape('text', id, {
    text,
    originalText: text,
    fontSize: 20,
    fontFamily: 5,
    textAlign: 'left',
    verticalAlign: 'top',
    containerId: null,
    lineHeight: 1.25,
    autoResize: true,
    width: 120,
    height: 25 * text.split('\n').length,
    ...over,
  });
}

/** An arrow or a line from its relative points. */
export function stroke(type, id, points, over = {}) {
  const xs = points.map(([px]) => px);
  const ys = points.map(([, py]) => py);
  return shape(type, id, {
    points,
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
    startBinding: null,
    endBinding: null,
    startArrowhead: null,
    endArrowhead: type === 'arrow' ? 'arrow' : null,
    ...over,
  });
}

export const sceneWith = (elements, appState = {}) => ({ elements, appState, files: {} });

// ---------------------------------------------------------------- SVG text helpers

const TAG = /<([A-Za-z][\w:-]*)((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>/g;
const ATTR = /([\w:-]+)="([^"]*)"/g;

/** Every start tag of the document, in order: `{ name, attrs, selfClosing }`. */
export function tagsOf(svg) {
  const tags = [];
  for (const match of svg.matchAll(TAG)) {
    const attrs = {};
    for (const attr of match[2].matchAll(ATTR)) attrs[attr[1]] = attr[2];
    tags.push({ name: match[1], attrs, selfClosing: match[3] === '/' });
  }
  const opened = (svg.match(/<[A-Za-z]/g) ?? []).length;
  assert.equal(tags.length, opened, 'the SVG has a start tag the judges cannot tokenize (single quotes, stray "<" ...)');
  return tags;
}

/** The drawn elements: every tag but `svg`, `title` and the root `g`. */
export const drawn = (svg) => tagsOf(svg).filter((tag) => !['svg', 'title', 'g'].includes(tag.name));
export const drawnOf = (svg, name) => drawn(svg).filter((tag) => tag.name === name);
export const rootOf = (svg) => tagsOf(svg).find((tag) => tag.name === 'svg');

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Decodes the five predefined entities and numeric references; anything else is a failure. */
export function decodeXml(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z]+);/g, (whole, name) => {
    if (name.startsWith('#x')) return String.fromCodePoint(parseInt(name.slice(2), 16));
    if (name.startsWith('#')) return String.fromCodePoint(parseInt(name.slice(1), 10));
    assert.ok(name in ENTITIES, `undefined XML entity ${whole}`);
    return ENTITIES[name];
  });
}

/** The raw (still escaped) text of every `<text>` element, in order. */
export const rawTexts = (svg) => [...svg.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)].map((match) => match[1]);
/** The decoded text of every `<text>` element, in order. */
export const textsOf = (svg) => rawTexts(svg).map(decodeXml);
export const titleOf = (svg) => {
  const match = svg.match(/<title>([^<]*)<\/title>/);
  assert.ok(match, 'the SVG has no <title>');
  return decodeXml(match[1]);
};

/** `viewBox` as four integers `{ x, y, w, h }`. */
export function viewBoxOf(svg) {
  const raw = rootOf(svg).attrs.viewBox;
  assert.ok(raw, 'the root <svg> has no viewBox');
  const [x, y, w, h] = raw.trim().split(/\s+/).map(Number);
  return { x, y, w, h };
}

/** Every integer of a `points` attribute, in order, regardless of the separators. */
export const numbersIn = (value) => (value.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
/** The `points` attribute as `[x, y]` pairs. */
export function pairsOf(value) {
  const numbers = numbersIn(value);
  const pairs = [];
  for (let i = 0; i + 1 < numbers.length; i += 2) pairs.push([numbers[i], numbers[i + 1]]);
  return pairs;
}
export const warnRules = (warnings) => warnings.map((warning) => warning.rule);

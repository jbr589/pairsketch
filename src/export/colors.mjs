// The closed colour table of the flat exporter: every Excalidraw palette colour maps to one of
// the five theme variables (or `none`). A value outside the table is never copied: it warns
// once and falls back (a stroke or a text on the ink, a background on `none`).
// Pure: no I/O, no host globals.

import { oneLine } from './xml.mjs';

const INK = ['#1e1e1e', '#343a40', '#495057'];
const GREY = ['#868e96', '#adb5bd', '#ced4da'];
const LIGHT = ['#f8f9fa', '#f1f3f5', '#e9ecef', '#dee2e6'];
const PASTEL = [
  '#ffc9c9', '#ffe3e3', '#fff5f5', '#fcc2d7', '#eebefa', '#f3d9fa', '#d0bfff', '#e5dbff', '#f3f0ff', '#a5d8ff', '#d0ebff',
  '#e7f5ff', '#99e9f2', '#c5f6fa', '#b2f2bb', '#d3f9d8', '#ffec99', '#fff3bf', '#ffd8a8', '#ffe8cc', '#fff4e6',
];
const SATURATED = [
  '#e03131', '#c2255c', '#9c36b5', '#6741d9', '#3b5bdb', '#1971c2', '#0c8599', '#099268', '#2f9e44', '#66a80f', '#f08c00',
  '#e8590c', '#c92a2a', '#d9480f',
];

/** The ink: the root group's fill, so an ink text writes no attribute at all. */
export const INK_VALUE = 'var(--text)';

/** @typedef {{ stroke: string, fill: string }} Mapped  how a colour reads as a trait or a text, and as a background */

/** @type {ReadonlyMap<string, Mapped>} */
const TABLE = new Map([
  ...INK.map((hex) => /** @type {[string, Mapped]} */ ([hex, { stroke: INK_VALUE, fill: 'var(--surface)' }])),
  // Light colours and pastels as a trait are barely visible: they read as the muted tone.
  ...[...GREY, ...LIGHT, ...PASTEL].map((hex) => /** @type {[string, Mapped]} */ ([hex, { stroke: 'var(--muted)', fill: 'var(--surface)' }])),
  ...SATURATED.map((hex) => /** @type {[string, Mapped]} */ ([hex, { stroke: 'var(--accent)', fill: 'var(--surface)' }])),
  ['#ffffff', { stroke: 'var(--bg)', fill: 'var(--bg)' }],
  ['transparent', { stroke: 'none', fill: 'none' }],
]);

/**
 * @typedef {(rule: string, elementId: string | null, message: string) => void} Warn
 * @typedef {{ stroke: (value: unknown, elementId: string) => string, fill: (value: unknown, elementId: string) => string }} Palette
 */

/**
 * A palette resolver that reports each unknown value once, in order of appearance.
 * An absent value (undefined or null) is the default, never a warning.
 * @param {Warn} warn
 * @returns {Palette}
 */
export function createPalette(warn) {
  const reported = new Set();
  /**
   * @param {unknown} value
   * @param {string} elementId
   * @param {'stroke' | 'fill'} role
   * @param {string} fallback
   * @returns {string}
   */
  const resolve = (value, elementId, role, fallback) => {
    if (value === undefined || value === null) return role === 'stroke' ? INK_VALUE : 'none';
    const found = typeof value === 'string' ? TABLE.get(value.trim().toLowerCase()) : undefined;
    if (found !== undefined) return found[role];
    const shown = oneLine(String(value).slice(0, 40));
    if (!reported.has(shown)) {
      reported.add(shown);
      warn('color/unknown', elementId, `colour "${shown}" is not in the export table, using ${fallback}`);
    }
    return fallback;
  };
  return {
    stroke: (value, elementId) => resolve(value, elementId, 'stroke', INK_VALUE),
    fill: (value, elementId) => resolve(value, elementId, 'fill', 'none'),
  };
}

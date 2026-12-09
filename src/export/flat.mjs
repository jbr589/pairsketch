// The flat exporter: a scene object in, one self-contained SVG text and its warnings out.
// Deterministic (same scene, same bytes), input never mutated. Pure: no I/O, no host globals.

import { createPalette } from './colors.mjs';
import { DRAWN_TYPES, renderElement } from './shapes.mjs';
import { escapeXml, stripForbidden } from './xml.mjs';

/**
 * @typedef {{ rule: string, severity: 'warn', elementId?: string, message: string }} ExportWarning
 * @typedef {{ elements?: readonly Record<string, any>[], appState?: Record<string, any>, files?: Record<string, any> }} SceneLike
 */

const MARGIN = 16;
const NAMESPACE = 'http://www.w3.org/2000/svg';
const UNTITLED = 'Untitled board';
/** Attributes every drawn element inherits; an element repeats only what differs. */
const ROOT_GROUP = 'font-family="var(--font-sans)" fill="var(--text)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';

/**
 * Exports a scene as a flat SVG (theme variables, no script, no style, no image).
 * @param {SceneLike} scene
 * @param {{ title?: string, desc?: string }} [options] `desc`: a longer description, written as a `<desc>` after the `<title>`
 * @returns {{ svg: string, warnings: ExportWarning[] }}
 */
export function exportFlat(scene, options = {}) {
  /** @type {ExportWarning[]} */
  const warnings = [];
  /** @type {import('./colors.mjs').Warn} */
  const warn = (rule, elementId, message) => {
    warnings.push(elementId === null ? { rule, severity: 'warn', message } : { rule, severity: 'warn', elementId, message });
  };
  const seen = new Set();
  /** @type {import('./shapes.mjs').Context['warnOnce']} */
  const warnOnce = (rule, key, elementId, message) => {
    if (seen.has(`${rule}\u0000${key}`)) return;
    seen.add(`${rule}\u0000${key}`);
    warn(rule, elementId, message);
  };
  const context = { palette: createPalette(warn), warn, warnOnce };

  const elements = Array.isArray(scene?.elements) ? scene.elements : [];
  let pieces = '';
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let drawn = 0;
  for (const element of elements) {
    if (element === null || typeof element !== 'object' || element['isDeleted'] === true) continue;
    const id = typeof element['id'] === 'string' ? element['id'] : '';
    if (!DRAWN_TYPES.has(element['type'])) {
      warn('element/not-exported', id, `${typeof element['type'] === 'string' ? `a ${JSON.stringify(element['type'])} element` : 'an element of unknown type'} is not exported`);
      continue;
    }
    const piece = renderElement(element, context);
    if (piece === null) {
      warn('element/not-exported', id, `the ${element['type']} has no usable geometry and is not exported`);
      continue;
    }
    if (piece.bounds === null) continue;
    pieces += piece.markup;
    drawn += 1;
    minX = Math.min(minX, piece.bounds.minX);
    minY = Math.min(minY, piece.bounds.minY);
    maxX = Math.max(maxX, piece.bounds.maxX);
    maxY = Math.max(maxY, piece.bounds.maxY);
  }
  if (drawn === 0) {
    if (elements.every((element) => element === null || typeof element !== 'object' || element['isDeleted'] === true)) {
      warn('scene/empty', null, 'the scene has no element to export');
    }
    minX = 0;
    minY = 0;
    maxX = 0;
    maxY = 0;
  }

  const given = options.title ?? scene?.appState?.['name'];
  const cleaned = stripForbidden(typeof given === 'string' ? given : '');
  if (cleaned.removed > 0) warn('text/control-char', null, `${cleaned.removed} control character(s) removed from the title`);
  const title = cleaned.text.trim() === '' ? UNTITLED : cleaned.text;

  let description = '';
  if (typeof options.desc === 'string') {
    const described = stripForbidden(options.desc);
    if (described.removed > 0) warn('text/control-char', null, `${described.removed} control character(s) removed from the description`);
    if (described.text.trim() !== '') description = `<desc>${escapeXml(described.text)}</desc>`;
  }

  const width = maxX - minX + 2 * MARGIN;
  const height = maxY - minY + 2 * MARGIN;
  const body = drawn === 0 ? '' : `<g ${ROOT_GROUP}>${pieces}</g>`;
  const svg = `<svg xmlns="${NAMESPACE}" viewBox="${minX - MARGIN} ${minY - MARGIN} ${width} ${height}" width="${width}" height="${height}" role="img"><title>${escapeXml(title)}</title>${description}${body}</svg>\n`;
  return { svg, warnings };
}

// Shared builders for the unit judges: element factories, canonical scene text,
// guarded module loading. No application code lives here.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const PACKAGE_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const FIXTURES_DIR = fileURLToPath(new URL('./', import.meta.url));

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** Fractional index of the nth element in a dense sequence (a0, a1, ..., az). */
export function idx(n) {
  assert.ok(n >= 0 && n < DIGITS.length, 'idx() helper covers 0..61 only');
  return `a${DIGITS[n]}`;
}

const cache = new Map();

/**
 * Guarded dynamic import of a module under `src/`. A missing or broken module
 * makes the calling judge fail on an assertion, never with a load crash.
 */
export async function loadSrc(relativePath) {
  if (!cache.has(relativePath)) {
    const file = new URL(`../../../src/${relativePath}`, import.meta.url);
    let failure = null;
    const mod = await import(file.href).catch((error) => {
      failure = error;
      return null;
    });
    cache.set(relativePath, { mod, failure, present: existsSync(fileURLToPath(file)) });
  }
  const { mod, failure, present } = cache.get(relativePath);
  const detail = present && failure ? ` (module fails to load: ${failure.message})` : '';
  assert.ok(mod, `src/${relativePath} not implemented${detail}`);
  return mod;
}

export const loadScene = () => loadSrc('scene/index.mjs');
export const loadServer = () => loadSrc('server/index.mjs');

/** A rectangle with all the fields the judges rely on. */
export function rect(id, over = {}) {
  return {
    id,
    type: 'rectangle',
    x: 0,
    y: 0,
    width: 160,
    height: 60,
    angle: 0,
    index: 'a0',
    version: 1,
    versionNonce: 1,
    isDeleted: false,
    boundElements: null,
    groupIds: [],
    link: null,
    ...over,
  };
}

/** A text element; `container` makes it a label bound to a shape. */
export function textEl(id, text, over = {}) {
  const { container = null, fontSize = 20, ...rest } = over;
  return {
    id,
    type: 'text',
    x: 0,
    y: 0,
    width: 400,
    height: 25,
    angle: 0,
    text,
    originalText: text,
    fontSize,
    containerId: container,
    index: 'a1',
    version: 1,
    versionNonce: 1,
    isDeleted: false,
    boundElements: null,
    groupIds: [],
    link: null,
    ...rest,
  };
}

/** A scene object as `serializeScene` and `lintScene` consume it. */
export const sceneOf = (elements = [], appState = {}, files = {}) => ({ elements, appState, files });

/** Canonical on-disk text, built from the specification (not from the code under test). */
export function canonicalText({ elements = [], appState = {}, files = {} } = {}) {
  return `${JSON.stringify({ type: 'excalidraw', version: 2, source: 'pairsketch', elements, appState, files }, null, 2)}\n`;
}

/** Same bytes as `canonicalText`, from a scene object. */
export const canonicalOf = (scene) => canonicalText(scene);

export const byRule = (diagnostics, rule) => diagnostics.filter((d) => d.rule === rule);
export const rulesOf = (diagnostics) => diagnostics.map((d) => d.rule);
/** Id of an element, spelled without a dotted property access. */
export const idOf = ({ id }) => id;
export const idsOf = (elements) => elements.map((e) => idOf(e));
export const findEl = (elements, id) => elements.find((e) => idOf(e) === id);

/** Deep clone through JSON (inputs of the judges are plain JSON). */
export const clone = (value) => JSON.parse(JSON.stringify(value));

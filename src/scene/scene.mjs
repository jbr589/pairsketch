// Scene text: canonical serialization, structural validation, appState filters.
// Pure module: no I/O, no host globals.

/**
 * @typedef {{ rule: string, severity: 'error' | 'warn', elementId: string | null, message: string }} Diagnostic
 * @typedef {{ elements: any[], appState: Record<string, any>, files: Record<string, any> }} Scene
 */

/** Element types known to Excalidraw 0.18. Any other type is kept, with a warning. */
export const ELEMENT_TYPES = new Set([
  'rectangle', 'diamond', 'ellipse', 'arrow', 'line', 'freedraw', 'text', 'image', 'frame',
  'magicframe', 'embeddable', 'iframe', 'selection',
]);

/** Root keys of a scene file; anything else is dropped with a warning. */
const ROOT_KEYS = new Set(['type', 'version', 'source', 'elements', 'appState', 'files']);

/** Key of the server revision stored in `appState`. */
const REVISION_KEY = 'pairsketchRevision';

/** appState keys a client may persist. */
const CLIENT_APPSTATE_KEYS = ['viewBackgroundColor', 'gridSize'];

/** @param {unknown} value @returns {value is Record<string, any>} */
const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * @param {string} rule
 * @param {'error' | 'warn'} severity
 * @param {string | null} elementId
 * @param {string} message
 * @returns {Diagnostic}
 */
export function diagnostic(rule, severity, elementId, message) {
  return { rule, severity, elementId, message };
}

/**
 * Canonical JSON text of a scene: two-space indentation, final newline, fixed key order,
 * `source` always "pairsketch". The server revision, when present, is the last `appState` key.
 * @param {{ elements: any[], appState?: Record<string, any>, files?: Record<string, any> }} scene
 * @returns {string}
 */
export function serializeScene({ elements, appState, files }) {
  /** @type {Record<string, any>} */
  const state = {};
  const source = isPlainObject(appState) ? appState : {};
  for (const key of Object.keys(source)) {
    if (key !== REVISION_KEY) state[key] = source[key];
  }
  if (REVISION_KEY in source) state[REVISION_KEY] = source[REVISION_KEY];
  const root = {
    type: 'excalidraw',
    version: 2,
    source: 'pairsketch',
    elements,
    appState: state,
    files: files ?? {},
  };
  return `${JSON.stringify(root, null, 2)}\n`;
}

/**
 * A scene with no element; `title`, when given, is stored under the `name` key of `appState`.
 * @param {string} [title]
 * @returns {Scene}
 */
export function emptyScene(title) {
  return { elements: [], appState: title ? { name: title } : {}, files: {} };
}

/**
 * appState keys a client may send: background colour and grid size, never the name.
 * @param {unknown} appState
 * @returns {Record<string, any>}
 */
export function filterClientAppState(appState) {
  /** @type {Record<string, any>} */
  const out = {};
  if (!isPlainObject(appState)) return out;
  for (const key of CLIENT_APPSTATE_KEYS) {
    if (key in appState) out[key] = appState[key];
  }
  return out;
}

/**
 * appState as read from disk: the client keys plus the title already written, first in key
 * order, so the disk never loses a title. A blank or non-string title is dropped.
 * @param {unknown} appState
 * @returns {Record<string, any>}
 */
export function filterDiskAppState(appState) {
  const persistent = filterClientAppState(appState);
  const title = isPlainObject(appState) ? appState['name'] : undefined;
  if (typeof title !== 'string' || title.trim().length === 0) return persistent;
  return { name: title, ...persistent };
}

/** @param {unknown} value */
const isPositiveInteger = (value) => typeof value === 'number' && Number.isInteger(value) && value >= 1;

/**
 * Validates one element. Returns the element to keep (null = dropped), pushing diagnostics.
 * Fields outside the table pass through untouched.
 * @param {unknown} raw
 * @param {Set<string>} seen
 * @param {Diagnostic[]} warnings
 * @returns {Record<string, any> | null}
 */
function checkElement(raw, seen, warnings) {
  if (!isPlainObject(raw) || typeof raw['id'] !== 'string' || raw['id'].length === 0) {
    warnings.push(diagnostic('element/invalid', 'error', null, 'element without a usable string id, dropped'));
    return null;
  }
  const { id } = raw;
  if (seen.has(id)) {
    warnings.push(diagnostic('element/duplicate-id', 'error', id, `duplicate id ${JSON.stringify(id)}, later element dropped`));
    return null;
  }
  seen.add(id);
  /** @type {Record<string, any>} */
  let element = raw;
  /** @param {string} key @param {any} value @param {string} why */
  const fallback = (key, value, why) => {
    if (element === raw) element = { ...raw };
    element[key] = value;
    warnings.push(diagnostic('element/bad-field', 'warn', id, `${key} ${why}, using ${JSON.stringify(value)}`));
  };
  if (typeof element['type'] !== 'string' || !ELEMENT_TYPES.has(element['type'])) {
    const shown = typeof element['type'] === 'string' ? JSON.stringify(element['type']) : 'a non-string type';
    warnings.push(diagnostic('element/unknown-type', 'warn', id, `unknown element type (${shown}), kept as is`));
  }
  if (!isPositiveInteger(element['version'])) fallback('version', 1, 'is not an integer >= 1');
  if (!Number.isInteger(element['versionNonce'])) fallback('versionNonce', 0, 'is not an integer');
  if (typeof element['isDeleted'] !== 'boolean') fallback('isDeleted', false, 'is not a boolean');
  return element;
}

/**
 * Parses and structurally validates a scene file. This is not a full Excalidraw schema: only
 * the fields listed in the validation table are checked, everything else passes through.
 * `scene` is null on a blocking error (see `scene/unparseable` in `warnings`).
 * @param {string} text
 * @returns {{ scene: Scene | null, warnings: Diagnostic[] }}
 */
export function parseScene(text) {
  /** @type {Diagnostic[]} */
  const warnings = [];
  /** @param {string} message */
  const blocked = (message) => {
    warnings.push(diagnostic('scene/unparseable', 'error', null, message));
    return { scene: null, warnings };
  };
  /** @type {unknown} */
  let root;
  try {
    root = JSON.parse(text);
  } catch (error) {
    return blocked(`not valid JSON (${error instanceof Error ? error.message : 'parse error'})`);
  }
  if (!isPlainObject(root)) return blocked('the root is not a JSON object');
  if (root['type'] !== 'excalidraw') return blocked('"type" is not "excalidraw"');

  if (!isPositiveInteger(root['version'])) {
    warnings.push(diagnostic('scene/bad-field', 'warn', null, 'version is not an integer >= 1, using 2'));
  }
  for (const key of Object.keys(root)) {
    if (!ROOT_KEYS.has(key)) {
      warnings.push(diagnostic('scene/unknown-key', 'warn', null, `unknown root key ${JSON.stringify(key)}, dropped`));
    }
  }

  /** @type {any[]} */
  let rawElements = [];
  if (root['elements'] === undefined) {
    warnings.push(diagnostic('scene/bad-field', 'warn', null, 'elements is missing, using an empty list'));
  } else if (Array.isArray(root['elements'])) {
    rawElements = root['elements'];
  } else {
    return blocked('"elements" is not an array');
  }
  const seen = new Set();
  /** @type {any[]} */
  const elements = [];
  for (const raw of rawElements) {
    const kept = checkElement(raw, seen, warnings);
    if (kept) elements.push(kept);
  }

  /** @type {Record<string, any>} */
  let appState = {};
  if (isPlainObject(root['appState'])) {
    appState = root['appState'];
    if (REVISION_KEY in appState) {
      const revision = appState[REVISION_KEY];
      if (!(typeof revision === 'number' && Number.isInteger(revision) && revision >= 0)) {
        appState = { ...appState };
        delete appState[REVISION_KEY];
        warnings.push(diagnostic('scene/bad-revision', 'warn', null, 'pairsketchRevision is not an integer >= 0, ignored'));
      }
    }
  } else {
    warnings.push(diagnostic('scene/bad-field', 'warn', null, 'appState is missing or not an object, using {}'));
  }

  /** @type {Record<string, any>} */
  let files = {};
  if (isPlainObject(root['files'])) {
    files = root['files'];
  } else {
    warnings.push(diagnostic('scene/bad-field', 'warn', null, 'files is missing or not an object, using {}'));
  }

  return { scene: { elements, appState, files }, warnings };
}

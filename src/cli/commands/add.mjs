// `pairsketch add <slug> --dir <d> <kind> [options]`: adds one shape, text or arrow to a scene file.
//
//   add <slug> --dir <d> rect|ellipse|diamond [--id <id>] [--x N] [--y N] [--width N] [--height N] [--label <text>]
//   add <slug> --dir <d> text --text <t> [--id <id>] [--x N] [--y N]
//   add <slug> --dir <d> arrow --from <id> --to <id> [--id <id>]
//
// New ids are readable, the new index follows the last one, a label is bound on both sides, and
// text widths use the generation factors (0.72 upper case, 0.64 otherwise). Existing elements
// are left alone, except the two ends of an arrow, which gain a binding (and a version bump).
// Exit codes: 0 added, 1 refused, 2 usage.

import { randomInt } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import {
  bumpEditedElements, fractionalIndexError, generateKeyBetween, parseScene, serializeScene,
} from '../../scene/index.mjs';
import { readBoardText, writeBoardAtomic } from '../../server/files.mjs';
import { resolveBoardPath, SLUG_PATTERN } from '../../server/guards.mjs';

const USAGE = `usage: pairsketch add <slug> --dir <dir> <kind> [options]
  rect|ellipse|diamond  [--id <id>] [--x N] [--y N] [--width N] [--height N] [--label <text>]
  text                  --text <text> [--id <id>] [--x N] [--y N]
  arrow                 --from <id> --to <id> [--id <id>]
`;

const SHAPE_KINDS = new Map([
  ['rect', 'rectangle'],
  ['rectangle', 'rectangle'],
  ['ellipse', 'ellipse'],
  ['diamond', 'diamond'],
]);
const OPTIONS_BY_KIND = new Map([
  ['shape', ['id', 'x', 'y', 'width', 'height', 'label']],
  ['text', ['id', 'x', 'y', 'text']],
  ['arrow', ['id', 'from', 'to']],
]);

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const FONT_SIZE = 20;
const LINE_HEIGHT = 1.25;
/** Excalidraw font family number of the default hand-drawn font. */
const FONT_FAMILY = 5;
const UPPER_CASE_FACTOR = 0.72;
const LOWER_CASE_FACTOR = 0.64;
const WIDE_CHAR_FACTOR = 1;
const LABEL_PADDING = 24;
const DEFAULT_SHAPE_SIZE = { width: 160, height: 60 };
const NEW_ELEMENT_GAP = 60;
const ARROW_GAP = 4;
const ARROW_ENDS = new Set(['rectangle', 'ellipse', 'diamond', 'text', 'image', 'frame', 'magicframe', 'embeddable', 'iframe']);

/**
 * `--x -80` is ambiguous for the argument parser; rewrite a negative number after a numeric
 * option as `--x=-80`.
 * @param {string[]} argv
 * @returns {string[]}
 */
function joinNegativeNumbers(argv) {
  /** @type {string[]} */
  const out = [];
  for (let at = 0; at < argv.length; at += 1) {
    const arg = argv[at];
    const next = argv[at + 1];
    if ((arg === '--x' || arg === '--y') && next !== undefined && /^-\d/.test(next)) {
      out.push(`${arg}=${next}`);
      at += 1;
    } else {
      out.push(arg);
    }
  }
  return out;
}

/** Reports a usage error (exit 2). */
class UsageError extends Error {}
/** Reports a refusal (exit 1). */
class Refusal extends Error {}

/**
 * Rendered size of a text, estimated with the generation factors: 0.72 per character when the
 * text has no lower-case letter, 0.64 otherwise, one em for wide (East Asian) characters.
 * @param {string} text
 * @returns {{ width: number, height: number }}
 */
export function measureText(text) {
  const lines = text.split('\n');
  const factor = text === text.toUpperCase() ? UPPER_CASE_FACTOR : LOWER_CASE_FACTOR;
  let widest = 0;
  for (const line of lines) {
    let width = 0;
    for (const char of line) {
      width += (char.codePointAt(0) ?? 0) >= 0x2e80 ? WIDE_CHAR_FACTOR : factor;
    }
    widest = Math.max(widest, width);
  }
  return { width: Math.ceil(widest * FONT_SIZE), height: Math.ceil(lines.length * FONT_SIZE * LINE_HEIGHT) };
}

/**
 * @param {string} name
 * @param {string | undefined} raw
 * @param {{ positive?: boolean }} [rule]
 * @returns {number | undefined}
 */
function numberOption(name, raw, { positive = false } = {}) {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(value) || (positive && value <= 0)) {
    throw new UsageError(`--${name} must be ${positive ? 'a positive' : 'a'} number, got ${JSON.stringify(raw)}`);
  }
  return value;
}

/** @param {string} text @returns {string} */
const slugify = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '');

/**
 * First free id of the form `<base>`, `<base>-2`, `<base>-3`, ...
 * @param {Set<string>} taken
 * @param {string} base
 */
function freshId(taken, base) {
  let candidate = base;
  for (let n = 2; taken.has(candidate); n += 1) candidate = `${base}-${n}`;
  return candidate;
}

/** @param {any[]} elements @returns {string | null} greatest well-formed index in use */
function lastIndex(elements) {
  /** @type {string | null} */
  let last = null;
  for (const element of elements) {
    const key = element['index'];
    if (typeof key === 'string' && fractionalIndexError(key) === null && (last === null || last < key)) last = key;
  }
  return last;
}

/**
 * Where a new element goes when no position is given: right of what exists, at its top edge.
 * @param {any[]} elements
 * @returns {{ x: number, y: number }}
 */
function defaultOrigin(elements) {
  let right = -Infinity;
  let top = Infinity;
  for (const element of elements) {
    const { x, y, width, isDeleted } = element;
    if (isDeleted === true || element['containerId'] != null) continue;
    if (![x, y, width].every((value) => typeof value === 'number' && Number.isFinite(value))) continue;
    right = Math.max(right, x + width);
    top = Math.min(top, y);
  }
  return Number.isFinite(right) ? { x: Math.round(right + NEW_ELEMENT_GAP), y: Math.round(top) } : { x: 0, y: 0 };
}

/** The fields every element carries. */
function baseElement(/** @type {string} */ id, /** @type {string} */ type, /** @type {string} */ index) {
  return {
    id,
    type,
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    angle: 0,
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
    groupIds: /** @type {string[]} */ ([]),
    frameId: null,
    index,
    roundness: /** @type {any} */ (null),
    seed: randomInt(1, 2 ** 31 - 1),
    version: 1,
    versionNonce: randomInt(1, 2 ** 31 - 1),
    isDeleted: false,
    boundElements: /** @type {any} */ (null),
    updated: Date.now(),
    link: null,
    locked: false,
  };
}

/**
 * A text element: free (`container` null) or the label of a shape.
 * @param {{ id: string, index: string, text: string, x: number, y: number, container: string | null }} spec
 */
function textElement({ id, index, text, x, y, container }) {
  const { width, height } = measureText(text);
  return {
    ...baseElement(id, 'text', index),
    x,
    y,
    width,
    height,
    text,
    originalText: text,
    fontSize: FONT_SIZE,
    fontFamily: FONT_FAMILY,
    textAlign: container === null ? 'left' : 'center',
    verticalAlign: container === null ? 'top' : 'middle',
    containerId: container,
    autoResize: true,
    lineHeight: LINE_HEIGHT,
  };
}

/**
 * Points of an arrow between two elements: from the border of each, along the line of centres.
 * @param {any} from
 * @param {any} to
 * @returns {{ start: [number, number], end: [number, number] }}
 */
function arrowEnds(from, to) {
  const centre = (/** @type {any} */ element) => [element.x + element.width / 2, element.y + element.height / 2];
  const [fromX, fromY] = centre(from);
  const [toX, toY] = centre(to);
  const dx = toX - fromX;
  const dy = toY - fromY;
  const length = Math.hypot(dx, dy);
  if (length === 0) throw new Refusal('the two elements have the same centre');
  /** Fraction of the centre-to-centre segment that lies inside the element. */
  const inside = (/** @type {any} */ element) => {
    const halfWidth = element.width / 2;
    const halfHeight = element.height / 2;
    const ax = Math.abs(dx) / halfWidth;
    const ay = Math.abs(dy) / halfHeight;
    if (element.type === 'ellipse') return 1 / Math.hypot(ax, ay);
    if (element.type === 'diamond') return 1 / (ax + ay);
    return 1 / Math.max(ax, ay);
  };
  const along = (/** @type {number} */ fraction, /** @type {number} */ extra) => (fraction * length + extra) / length;
  const startFraction = along(inside(from), ARROW_GAP);
  const endFraction = 1 - along(inside(to), ARROW_GAP);
  if (!(startFraction < endFraction)) throw new Refusal('the two elements are too close or overlap; move them apart first');
  const round = (/** @type {number} */ value) => Math.round(value * 100) / 100;
  return {
    start: [round(fromX + dx * startFraction), round(fromY + dy * startFraction)],
    end: [round(fromX + dx * endFraction), round(fromY + dy * endFraction)],
  };
}

/**
 * @param {Map<string, any>} byId
 * @param {string} role
 * @param {string} id
 */
function arrowEnd(byId, role, id) {
  const element = byId.get(id);
  if (element === undefined || element.isDeleted === true) throw new Refusal(`--${role}: no element with id ${JSON.stringify(id)}`);
  const numeric = [element.x, element.y, element.width, element.height].every((value) => typeof value === 'number' && Number.isFinite(value));
  if (!ARROW_ENDS.has(element.type) || element.containerId != null || !numeric || element.width <= 0 || element.height <= 0) {
    throw new Refusal(`--${role}: element ${JSON.stringify(id)} cannot carry an arrow`);
  }
  return element;
}

/**
 * Builds the new elements and returns the scene elements with them appended.
 * @param {any[]} elements
 * @param {{ kind: string, values: Record<string, string | undefined> }} request
 * @returns {{ elements: any[], added: string[] }}
 */
function build(elements, { kind, values }) {
  /** @type {Map<string, any>} */
  const byId = new Map();
  for (const element of elements) byId.set(element.id, element);
  const taken = new Set(byId.keys());
  const explicitId = values['id'];
  if (explicitId !== undefined && taken.has(explicitId)) throw new Refusal(`id ${JSON.stringify(explicitId)} already exists`);

  const first = generateKeyBetween(lastIndex(elements), null);
  const second = generateKeyBetween(first, null);

  if (kind === 'arrow') {
    const fromId = /** @type {string} */ (values['from']);
    const toId = /** @type {string} */ (values['to']);
    const from = arrowEnd(byId, 'from', fromId);
    const to = arrowEnd(byId, 'to', toId);
    const id = explicitId ?? freshId(taken, `arrow-${slugify(fromId)}-${slugify(toId)}`);
    const { start, end } = arrowEnds(from, to);
    const dx = Math.round((end[0] - start[0]) * 100) / 100;
    const dy = Math.round((end[1] - start[1]) * 100) / 100;
    const arrow = {
      ...baseElement(id, 'arrow', first),
      x: start[0],
      y: start[1],
      width: Math.abs(dx),
      height: Math.abs(dy),
      roundness: { type: 2 },
      points: [[0, 0], [dx, dy]],
      lastCommittedPoint: null,
      startBinding: { elementId: fromId, focus: 0, gap: ARROW_GAP },
      endBinding: { elementId: toId, focus: 0, gap: ARROW_GAP },
      startArrowhead: null,
      endArrowhead: 'arrow',
      elbowed: false,
    };
    const bind = (/** @type {any} */ element) => ({
      ...element,
      boundElements: [...(Array.isArray(element.boundElements) ? element.boundElements : []), { id, type: 'arrow' }],
    });
    const next = elements.map((element) => (element.id === fromId || element.id === toId ? bind(element) : element));
    return { elements: [...next, arrow], added: [id] };
  }

  const origin = defaultOrigin(elements);
  const x = numberOption('x', values['x']) ?? origin.x;
  const y = numberOption('y', values['y']) ?? origin.y;

  if (kind === 'text') {
    const text = /** @type {string} */ (values['text']);
    const id = explicitId ?? freshId(taken, `text-${slugify(text) || 'note'}`);
    return { elements: [...elements, textElement({ id, index: first, text, x, y, container: null })], added: [id] };
  }

  const label = values['label'];
  const id = explicitId ?? freshId(taken, `${kind === 'rectangle' ? 'rect' : kind}-${(label && slugify(label)) || 'shape'}`);
  taken.add(id);
  /** @type {string | null} */
  let labelId = null;
  if (label !== undefined) {
    if (explicitId !== undefined && taken.has(`${id}-label`)) throw new Refusal(`id ${JSON.stringify(`${id}-label`)} already exists`);
    labelId = freshId(taken, `${id}-label`);
  }
  let width = numberOption('width', values['width'], { positive: true }) ?? DEFAULT_SHAPE_SIZE.width;
  let height = numberOption('height', values['height'], { positive: true }) ?? DEFAULT_SHAPE_SIZE.height;
  const box = { ...baseElement(id, kind, first), x, y };
  if (kind !== 'ellipse') box.roundness = { type: kind === 'diamond' ? 2 : 3 };
  /** @type {any[]} */
  const created = [box];
  if (label !== undefined && labelId !== null) {
    const measured = measureText(label);
    // A diamond only shows about half of its box width to a centred text.
    const room = kind === 'diamond' ? 2 : 1;
    width = Math.max(width, (measured.width + LABEL_PADDING) * room);
    height = Math.max(height, (measured.height + LABEL_PADDING) * room);
    const text = textElement({
      id: labelId,
      index: second,
      text: label,
      x: Math.round(x + (width - measured.width) / 2),
      y: Math.round(y + (height - measured.height) / 2),
      container: id,
    });
    box.boundElements = [{ id: labelId, type: 'text' }];
    created.push(text);
  }
  box.width = width;
  box.height = height;
  return { elements: [...elements, ...created], added: created.map((element) => element.id) };
}

/**
 * @param {string[]} argv
 * @param {import('../pairsketch.mjs').CliIo} io
 * @returns {Promise<number>}
 */
export async function run(argv, io) {
  try {
    return await execute(argv, io);
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr(`pairsketch add: ${error.message}\n${USAGE}`);
      return 2;
    }
    if (error instanceof Refusal) {
      io.stderr(`pairsketch add: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
}

/**
 * @param {string[]} argv
 * @param {import('../pairsketch.mjs').CliIo} io
 * @returns {Promise<number>}
 */
async function execute(argv, io) {
  /** @type {ReturnType<typeof parseArgs>} */
  let parsed;
  try {
    parsed = parseArgs({
      args: joinNegativeNumbers(argv),
      allowPositionals: true,
      strict: true,
      options: {
        dir: { type: 'string' },
        id: { type: 'string' },
        x: { type: 'string' },
        y: { type: 'string' },
        width: { type: 'string' },
        height: { type: 'string' },
        label: { type: 'string' },
        text: { type: 'string' },
        from: { type: 'string' },
        to: { type: 'string' },
      },
    });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const { positionals } = parsed;
  const values = /** @type {Record<string, string | undefined>} */ (parsed.values);
  const { dir } = values;
  if (positionals.length !== 2) throw new UsageError('expected a slug and a kind');
  if (dir === undefined || dir === '') throw new UsageError('--dir is required');
  const [slug, rawKind] = positionals;
  const shape = SHAPE_KINDS.get(rawKind);
  const family = shape !== undefined ? 'shape' : rawKind;
  if (!OPTIONS_BY_KIND.has(family)) throw new UsageError(`unknown kind ${JSON.stringify(rawKind)} (rect, ellipse, diamond, text or arrow)`);
  if (!SLUG_PATTERN.test(slug)) throw new UsageError(`invalid slug ${JSON.stringify(slug)}`);
  const allowed = new Set(['dir', ...(OPTIONS_BY_KIND.get(family) ?? [])]);
  for (const name of Object.keys(values)) {
    if (!allowed.has(name)) throw new UsageError(`--${name} does not apply to ${rawKind}`);
  }
  if (family === 'text' && (values['text'] === undefined || values['text'] === '')) throw new UsageError('text needs --text <text>');
  if (family === 'arrow') {
    if (values['from'] === undefined || values['to'] === undefined) throw new UsageError('arrow needs --from <id> and --to <id>');
    if (values['from'] === values['to']) throw new UsageError('--from and --to must differ');
  }
  if (values['id'] !== undefined && !ID_PATTERN.test(values['id'])) {
    throw new UsageError(`invalid --id ${JSON.stringify(values['id'])} (letters, digits, dashes and underscores)`);
  }
  if (values['label'] === '') throw new UsageError('--label must not be empty');
  numberOption('x', values['x']);
  numberOption('y', values['y']);
  numberOption('width', values['width'], { positive: true });
  numberOption('height', values['height'], { positive: true });

  let root;
  try {
    root = await realpath(dir);
    if (!(await stat(root)).isDirectory()) throw new Error('not a directory');
  } catch {
    throw new Refusal(`directory not found: ${dir}`);
  }
  const target = resolveBoardPath(root, slug);
  if ('error' in target) throw new UsageError(target.error);
  const read = await readBoardText(target.abs);
  if (!read.ok) {
    throw new Refusal(read.reason === 'missing' ? `no scene named ${slug} in ${dir} (create it with: pairsketch new)` : `cannot read ${slug}: ${read.reason} (${read.detail})`);
  }
  const { scene, warnings } = parseScene(read.text);
  if (scene === null) throw new Refusal(`${slug} is not a readable scene: ${warnings.map((warning) => warning.message).join('; ')}`);
  if (warnings.some((warning) => warning.rule === 'element/invalid' || warning.rule === 'element/duplicate-id')) {
    throw new Refusal(`${slug} has elements that cannot be kept (run: pairsketch lint ${target.abs}); not rewriting it`);
  }

  const { elements: appended, added } = build(scene.elements, { kind: shape ?? family, values });
  const { elements } = bumpEditedElements(scene.elements, appended);
  await writeBoardAtomic(target.abs, serializeScene({ elements, appState: scene.appState, files: scene.files }));
  io.stdout(`pairsketch: added ${added.join(', ')} to ${slug}\n`);
  return 0;
}

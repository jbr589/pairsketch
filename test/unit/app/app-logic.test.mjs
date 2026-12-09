// Judges for the pure application logic (ADR-015 section 7): no browser, no
// server. The logic modules live under app/src/logic/; every judge fails on an
// assertion (never on a load crash) while a function is not implemented.

import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { describe, it } from 'node:test';

const LOGIC_DIR = new URL('../../../app/src/logic/', import.meta.url);

/**
 * Finds the named export among the logic modules, wherever it lives.
 *
 * @param {string} exportName
 * @returns {Promise<Function | null>}
 */
async function loadLogic(exportName) {
  /** @type {string[]} */
  let files;
  try {
    files = (await readdir(LOGIC_DIR)).filter((file) => file.endsWith('.mjs')).sort();
  } catch {
    return null;
  }
  for (const file of files) {
    const mod = await import(new URL(file, LOGIC_DIR).href).catch(() => null);
    if (mod && typeof mod[exportName] === 'function') return mod[exportName];
  }
  return null;
}

/**
 * @param {Function | null} fn
 * @param {string} exportName
 * @returns {Function}
 */
function required(fn, exportName) {
  assert.ok(fn, `${exportName} is not implemented (expected an export under app/src/logic/)`);
  return /** @type {Function} */ (fn);
}

/** A stroke element reduced to what the logic looks at. */
function stroke(id, version, versionNonce, extra = {}) {
  return { id, type: 'freedraw', version, versionNonce, isDeleted: false, x: 10, y: 20, ...extra };
}

const clone = (value) => structuredClone(value);

/** Accepts either a bare element list or an `{ elements }` result. */
function elementsOf(result) {
  const list = Array.isArray(result) ? result : result?.elements;
  assert.ok(Array.isArray(list), 'prepareIncoming must return the element list (or an object carrying `elements`)');
  return list;
}

const liveIds = (elements) =>
  elements
    .filter((element) => !element.isDeleted)
    .map((element) => element.id)
    .sort();

const findById = (elements, targetId) => elements.find((element) => element.id === targetId);

describe('hasUserEdits(lastApplied, current)', () => {
  it('is false for identical element lists', async () => {
    const hasUserEdits = required(await loadLogic('hasUserEdits'), 'hasUserEdits');
    const applied = [stroke('stroke-a', 3, 11), stroke('stroke-b', 1, 22)];
    assert.equal(hasUserEdits(applied, clone(applied)), false);
  });

  it('is false when only the order or the object identity differs', async () => {
    const hasUserEdits = required(await loadLogic('hasUserEdits'), 'hasUserEdits');
    const applied = [stroke('stroke-a', 3, 11), stroke('stroke-b', 1, 22)];
    const reordered = [clone(applied[1]), clone(applied[0])];
    assert.equal(hasUserEdits(applied, reordered), false);
  });

  it('is true when an element version increased', async () => {
    const hasUserEdits = required(await loadLogic('hasUserEdits'), 'hasUserEdits');
    const applied = [stroke('stroke-a', 3, 11), stroke('stroke-b', 1, 22)];
    const current = [stroke('stroke-a', 4, 11), stroke('stroke-b', 1, 22)];
    assert.equal(hasUserEdits(applied, current), true);
  });

  it('is true when only the versionNonce differs', async () => {
    const hasUserEdits = required(await loadLogic('hasUserEdits'), 'hasUserEdits');
    const applied = [stroke('stroke-a', 3, 11)];
    const current = [stroke('stroke-a', 3, 12)];
    assert.equal(hasUserEdits(applied, current), true);
  });

  it('is true when the user added an element', async () => {
    const hasUserEdits = required(await loadLogic('hasUserEdits'), 'hasUserEdits');
    const applied = [stroke('stroke-a', 3, 11)];
    const current = [stroke('stroke-a', 3, 11), stroke('stroke-new', 1, 33)];
    assert.equal(hasUserEdits(applied, current), true);
  });

  it('ignores everything but version and versionNonce (a view change is not an edit)', async () => {
    const hasUserEdits = required(await loadLogic('hasUserEdits'), 'hasUserEdits');
    const applied = [stroke('stroke-a', 3, 11, { x: 10, updated: 1 })];
    const current = [stroke('stroke-a', 3, 11, { x: 999, updated: 2 })];
    assert.equal(hasUserEdits(applied, current), false);
  });

  it('is false for two empty scenes and does not mutate its inputs', async () => {
    const hasUserEdits = required(await loadLogic('hasUserEdits'), 'hasUserEdits');
    assert.equal(hasUserEdits([], []), false);
    const applied = [stroke('stroke-a', 3, 11)];
    const current = [stroke('stroke-a', 4, 12)];
    const appliedBefore = clone(applied);
    const currentBefore = clone(current);
    hasUserEdits(applied, current);
    assert.deepEqual(applied, appliedBefore);
    assert.deepEqual(current, currentBefore);
  });
});

describe('prepareIncoming(local, incoming)', () => {
  it('remote: keeps a local stroke that is newer than the incoming copy', async () => {
    const prepareIncoming = required(await loadLogic('prepareIncoming'), 'prepareIncoming');
    const local = [stroke('stroke-a', 5, 1)];
    const incoming = { source: 'remote', elements: [stroke('stroke-a', 3, 2), stroke('stroke-b', 1, 3)] };
    const result = elementsOf(prepareIncoming(local, incoming));
    assert.equal(findById(result, 'stroke-a')?.version, 5);
    assert.ok(findById(result, 'stroke-b'), 'a new remote element must be added');
  });

  it('remote: an incoming element with a higher version wins', async () => {
    const prepareIncoming = required(await loadLogic('prepareIncoming'), 'prepareIncoming');
    const local = [stroke('stroke-c', 2, 1, { x: 1 })];
    const incoming = { source: 'remote', elements: [stroke('stroke-c', 4, 2, { x: 500 })] };
    const winner = findById(elementsOf(prepareIncoming(local, incoming)), 'stroke-c');
    assert.equal(winner?.version, 4);
    assert.equal(winner?.x, 500);
  });

  it('remote: on equal versions the lower versionNonce wins', async () => {
    const prepareIncoming = required(await loadLogic('prepareIncoming'), 'prepareIncoming');
    const lowIncoming = prepareIncoming([stroke('stroke-d', 3, 900)], {
      source: 'remote',
      elements: [stroke('stroke-d', 3, 100, { x: 111 })],
    });
    assert.equal(findById(elementsOf(lowIncoming), 'stroke-d')?.x, 111);
    const lowLocal = prepareIncoming([stroke('stroke-d', 3, 50, { x: 222 })], {
      source: 'remote',
      elements: [stroke('stroke-d', 3, 100, { x: 111 })],
    });
    assert.equal(findById(elementsOf(lowLocal), 'stroke-d')?.x, 222);
  });

  it('remote: keeps a local element the server has not seen yet', async () => {
    const prepareIncoming = required(await loadLogic('prepareIncoming'), 'prepareIncoming');
    const local = [stroke('stroke-a', 1, 1), stroke('stroke-unsent', 1, 7)];
    const incoming = { source: 'remote', elements: [stroke('stroke-a', 1, 1), stroke('stroke-b', 1, 2)] };
    assert.deepEqual(liveIds(elementsOf(prepareIncoming(local, incoming))), [
      'stroke-a',
      'stroke-b',
      'stroke-unsent',
    ]);
  });

  it('remote: an incoming deletion with a higher version removes the stroke from the live set', async () => {
    const prepareIncoming = required(await loadLogic('prepareIncoming'), 'prepareIncoming');
    const local = [stroke('stroke-a', 1, 1), stroke('stroke-gone', 3, 5)];
    const incoming = {
      source: 'remote',
      elements: [stroke('stroke-a', 1, 1), stroke('stroke-gone', 4, 6, { isDeleted: true })],
    };
    assert.deepEqual(liveIds(elementsOf(prepareIncoming(local, incoming))), ['stroke-a']);
  });

  it('connect: replaces the local scene, even over newer local strokes', async () => {
    const prepareIncoming = required(await loadLogic('prepareIncoming'), 'prepareIncoming');
    const local = [stroke('stroke-a', 9, 1), stroke('stroke-local-only', 2, 4)];
    const incoming = { source: 'connect', elements: [stroke('stroke-a', 1, 2), stroke('stroke-b', 1, 3)] };
    const result = elementsOf(prepareIncoming(local, incoming));
    assert.deepEqual(liveIds(result), ['stroke-a', 'stroke-b']);
    assert.equal(findById(result, 'stroke-a')?.version, 1);
    assert.equal(findById(result, 'stroke-local-only')?.isDeleted ?? true, true);
  });

  it('does not mutate its inputs', async () => {
    const prepareIncoming = required(await loadLogic('prepareIncoming'), 'prepareIncoming');
    for (const source of ['remote', 'connect']) {
      const local = [stroke('stroke-a', 5, 1)];
      const incoming = { source, elements: [stroke('stroke-a', 3, 2), stroke('stroke-b', 1, 3)] };
      const localBefore = clone(local);
      const incomingBefore = clone(incoming);
      prepareIncoming(local, incoming);
      assert.deepEqual(local, localBefore, `${source}: local scene was mutated`);
      assert.deepEqual(incoming, incomingBefore, `${source}: incoming message was mutated`);
    }
  });
});

describe('shouldSendUpdate({ locked, hasUserEdits })', () => {
  it('is true only when unlocked and the user really edited', async () => {
    const shouldSendUpdate = required(await loadLogic('shouldSendUpdate'), 'shouldSendUpdate');
    const truthTable = [
      { locked: false, hasUserEdits: true, expected: true },
      { locked: false, hasUserEdits: false, expected: false },
      { locked: true, hasUserEdits: true, expected: false },
      { locked: true, hasUserEdits: false, expected: false },
    ];
    for (const { locked, hasUserEdits, expected } of truthTable) {
      assert.equal(
        shouldSendUpdate({ locked, hasUserEdits }),
        expected,
        `locked=${locked} hasUserEdits=${hasUserEdits}`,
      );
    }
  });
});

describe('filterOutgoing(elements, knownIds)', () => {
  const image = (id, extra = {}) => ({ id, type: 'image', version: 1, versionNonce: 1, isDeleted: false, ...extra });

  it('drops an image element whose id the server does not know', async () => {
    const filterOutgoing = required(await loadLogic('filterOutgoing'), 'filterOutgoing');
    const result = filterOutgoing([stroke('stroke-a', 1, 1), image('image-unknown')], new Set(['stroke-a']));
    assert.deepEqual(
      result.map((element) => element.id),
      ['stroke-a'],
    );
  });

  it('keeps an image element that is already known', async () => {
    const filterOutgoing = required(await loadLogic('filterOutgoing'), 'filterOutgoing');
    const result = filterOutgoing([image('image-known'), image('image-unknown')], new Set(['image-known']));
    assert.deepEqual(
      result.map((element) => element.id),
      ['image-known'],
    );
  });

  it('drops an unknown image even when it is marked deleted', async () => {
    const filterOutgoing = required(await loadLogic('filterOutgoing'), 'filterOutgoing');
    const result = filterOutgoing([image('image-unknown', { isDeleted: true })], new Set());
    assert.deepEqual(result, []);
  });

  it('keeps every non-image element, known or not, in order', async () => {
    const filterOutgoing = required(await loadLogic('filterOutgoing'), 'filterOutgoing');
    const input = [stroke('stroke-new', 1, 1), image('image-unknown'), stroke('stroke-old', 2, 2)];
    const result = filterOutgoing(input, new Set(['stroke-old']));
    assert.deepEqual(
      result.map((element) => element.id),
      ['stroke-new', 'stroke-old'],
    );
  });

  it('does not mutate its input', async () => {
    const filterOutgoing = required(await loadLogic('filterOutgoing'), 'filterOutgoing');
    const input = [stroke('stroke-a', 1, 1), image('image-unknown')];
    const before = clone(input);
    filterOutgoing(input, new Set());
    assert.deepEqual(input, before);
  });
});

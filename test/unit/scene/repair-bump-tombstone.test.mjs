// Judges S11 (repairIndices), S12 (bumpEditedElements), S13 (tombstoneMissing).

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  byRule, clone, findEl, idsOf, loadScene, rect, sceneOf,
} from '../../fixtures/unit/builders.mjs';
import { idOf } from '../../fixtures/unit/builders.mjs';

const el = (id, index, over = {}) => rect(id, { index, version: 3, versionNonce: 77, ...over });

describe('S11 repairIndices', () => {
  test('valid indices, sparse ones included, are a no-op', async () => {
    const { repairIndices } = await loadScene();
    const input = [el('a', 'a0'), el('ins', 'a0V', { version: 5 }), el('b', 'a1')];
    const { elements, changes } = repairIndices(input);
    assert.deepEqual(elements, input);
    assert.equal(changes.length, 0);
  });

  test('an isolated broken index is repaired alone: valid neighbours are left exactly as they were', async () => {
    const { repairIndices } = await loadScene();
    const input = [el('e0', 'a0'), el('ins', 'a0V', { version: 5 }), el('e2', 'a1'), el('bad', 'b0', { version: 7 }), el('e4', 'a2')];
    const { elements, changes } = repairIndices(input);
    assert.equal(changes.length, 1);
    for (const id of ['e0', 'ins', 'e2', 'e4']) assert.deepEqual(findEl(elements, id), findEl(input, id), id);
    const fixed = findEl(elements, 'bad');
    assert.ok(fixed.index > 'a1' && fixed.index < 'a2', `repaired index ${fixed.index} must sit between its anchors`);
  });

  test('a repaired element gets version + 1 and a new versionNonce', async () => {
    const { repairIndices } = await loadScene();
    const input = [el('a', 'a0'), el('bad', 'b0', { version: 7, versionNonce: 123 })];
    const { elements } = repairIndices(input);
    const fixed = findEl(elements, 'bad');
    assert.equal(fixed.version, 8);
    assert.ok(Number.isInteger(fixed.versionNonce));
    assert.notEqual(fixed.versionNonce, 123);
  });

  for (const [label, input, expectChanged] of [
    ['malformed', [el('x', 'a0'), el('y', 'b2f0')], ['y']],
    ['duplicated (the later holder moves)', [el('x', 'a1'), el('y', 'a1')], ['y']],
    ['unsorted (the offender moves)', [el('x', 'a5'), el('y', 'a2')], ['y']],
    ['missing', [el('x', 'a0'), el('y', undefined)], ['y']],
  ]) {
    test(`${label}: lands valid, ordered and unique, only the offender is bumped`, async () => {
      const { repairIndices, lintScene } = await loadScene();
      const { elements, changes } = repairIndices(input);
      assert.ok(changes.length > 0);
      assert.deepEqual(byRule(lintScene(sceneOf(elements)), 'index/missing'), []);
      assert.deepEqual(lintScene(sceneOf(elements)).filter((d) => d.rule.startsWith('index/')), []);
      assert.deepEqual(idsOf(elements), idsOf(input));
      for (const element of elements) {
        const before = findEl(input, idOf(element));
        const changed = expectChanged.includes(idOf(element));
        assert.equal(element.version, changed ? before.version + 1 : before.version, idOf(element));
      }
    });
  }

  test('a very broken scene comes out valid, unique, strictly sorted, in the same array order', async () => {
    const { repairIndices } = await loadScene();
    const input = [el('z0', 'b0'), el('z1', 'a3'), el('z2', 'a3'), el('z3', 'a1'), el('z4', undefined), el('z5', 'a9')];
    const { elements } = repairIndices(input);
    const keys = elements.map((e) => e.index);
    assert.deepEqual(idsOf(elements), idsOf(input));
    assert.equal(new Set(keys).size, keys.length);
    assert.ok(keys.every((k, i) => i === 0 || keys[i - 1] < k));
  });

  test('the input elements are never mutated', async () => {
    const { repairIndices } = await loadScene();
    const input = [el('x', 'a1'), el('y', 'a1')];
    const snapshot = clone(input);
    repairIndices(input);
    assert.deepEqual(input, snapshot);
  });

  test('an empty list gives an empty result', async () => {
    const { repairIndices } = await loadScene();
    const { elements, changes } = repairIndices([]);
    assert.deepEqual(elements, []);
    assert.equal(changes.length, 0);
  });
});

describe('S12 bumpEditedElements', () => {
  const base = () => [rect('box-api', { version: 3, versionNonce: 7, x: 0 }), rect('box-db', { version: 1, versionNonce: 2, index: 'a1' })];

  test('changed content with the same version gets max + 1 and a new nonce', async () => {
    const { bumpEditedElements } = await loadScene();
    const previous = base();
    const current = [{ ...previous[0], x: 50 }, previous[1]];
    const { elements, bumped } = bumpEditedElements(previous, current);
    const out = findEl(elements, 'box-api');
    assert.equal(out.version, 4);
    assert.equal(out.x, 50);
    assert.ok(out.versionNonce !== 7 && Number.isInteger(out.versionNonce));
    assert.equal(bumped.length, 1);
    assert.deepEqual(findEl(elements, 'box-db'), previous[1]);
  });

  test('a lower version than the previous one is lifted above it', async () => {
    const { bumpEditedElements } = await loadScene();
    const previous = [rect('box-api', { version: 5, versionNonce: 7 })];
    const current = [rect('box-api', { version: 3, versionNonce: 7, x: 9 })];
    assert.equal(findEl(bumpEditedElements(previous, current).elements, 'box-api').version, 6);
  });

  test('an unchanged element is intact', async () => {
    const { bumpEditedElements } = await loadScene();
    const previous = base();
    const { elements, bumped } = bumpEditedElements(previous, clone(previous));
    assert.deepEqual(elements, previous);
    assert.equal(bumped.length, 0);
  });

  test('an element already above the previous version is intact', async () => {
    const { bumpEditedElements } = await loadScene();
    const previous = base();
    const current = [{ ...previous[0], x: 50, version: 4, versionNonce: 99 }, previous[1]];
    const { elements, bumped } = bumpEditedElements(previous, current);
    assert.deepEqual(findEl(elements, 'box-api'), current[0]);
    assert.equal(bumped.length, 0);
  });

  test('a change of the updated timestamp alone is not an edit', async () => {
    const { bumpEditedElements } = await loadScene();
    const previous = [rect('box-api', { updated: 1000 })];
    const current = [rect('box-api', { updated: 2000 })];
    const { elements, bumped } = bumpEditedElements(previous, current);
    assert.deepEqual(elements, current);
    assert.equal(bumped.length, 0);
  });

  test('a change of version and versionNonce alone is not an edit', async () => {
    const { bumpEditedElements } = await loadScene();
    const previous = [rect('box-api', { version: 2, versionNonce: 5 })];
    const current = [rect('box-api', { version: 2, versionNonce: 6 })];
    assert.deepEqual(bumpEditedElements(previous, current).elements, current);
  });

  test('content is compared canonically: key order does not make an edit', async () => {
    const { bumpEditedElements } = await loadScene();
    const previous = [{ id: 'k', index: 'a0', version: 1, versionNonce: 1, x: 1, y: 2, customData: { p: 1, q: 2 } }];
    const current = [{ customData: { q: 2, p: 1 }, y: 2, x: 1, versionNonce: 1, version: 1, index: 'a0', id: 'k' }];
    assert.equal(bumpEditedElements(previous, current).bumped.length, 0);
  });

  test('a brand new element is intact; a missing one is not resurrected', async () => {
    const { bumpEditedElements } = await loadScene();
    const previous = base();
    const fresh = rect('box-new', { index: 'a2' });
    const { elements } = bumpEditedElements(previous, [previous[0], fresh]);
    assert.deepEqual(idsOf(elements), ['box-api', 'box-new']);
    assert.deepEqual(findEl(elements, 'box-new'), fresh);
  });

  test('two successive applications on the memory state give N + 1 then N + 2', async () => {
    const { bumpEditedElements } = await loadScene();
    const memory0 = [rect('box-api', { version: 3, versionNonce: 7, x: 0 })];
    const firstEdit = [rect('box-api', { version: 3, versionNonce: 7, x: 10 })];
    const step1 = bumpEditedElements(memory0, firstEdit).elements;
    assert.equal(findEl(step1, 'box-api').version, 4);
    // The agent edits again; its file still says version 3. The previous state is now the output of step 1.
    const secondEdit = [rect('box-api', { version: 3, versionNonce: 7, x: 20 })];
    const step2 = bumpEditedElements(step1, secondEdit).elements;
    assert.equal(findEl(step2, 'box-api').version, 5);
    assert.equal(findEl(step2, 'box-api').x, 20);
  });

  test('the inputs are not mutated', async () => {
    const { bumpEditedElements } = await loadScene();
    const previous = base();
    const current = [{ ...previous[0], x: 50 }, previous[1]];
    const snapshot = clone({ previous, current });
    bumpEditedElements(previous, current);
    assert.deepEqual({ previous, current }, snapshot);
  });
});

describe('S13 tombstoneMissing', () => {
  const live = (id, index, over = {}) => rect(id, { index, version: 4, versionNonce: 9, ...over });

  test('an id live in previous and absent from current comes back deleted, bumped, with a new nonce', async () => {
    const { tombstoneMissing } = await loadScene();
    const previous = [live('box-a', 'a0'), live('box-b', 'a1', { x: 33 })];
    const current = [previous[0]];
    const { elements, tombstoned } = tombstoneMissing(previous, current);
    assert.deepEqual(tombstoned, ['box-b']);
    const dead = findEl(elements, 'box-b');
    assert.equal(dead.isDeleted, true);
    assert.equal(dead.version, 5);
    assert.ok(Number.isInteger(dead.versionNonce) && dead.versionNonce !== 9);
    assert.deepEqual({ ...dead, isDeleted: false, version: 4, versionNonce: 9 }, previous[1]);
    assert.deepEqual(findEl(elements, 'box-a'), previous[0]);
    assert.equal(elements.length, 2);
  });

  test('an id already deleted in previous is re-added as it was, without bump, and not reported', async () => {
    const { tombstoneMissing } = await loadScene();
    const gone = live('box-gone', 'a1', { isDeleted: true });
    const { elements, tombstoned } = tombstoneMissing([live('box-a', 'a0'), gone], [live('box-a', 'a0')]);
    assert.deepEqual(findEl(elements, 'box-gone'), gone);
    assert.deepEqual(tombstoned, []);
  });

  test('nothing missing means nothing changes', async () => {
    const { tombstoneMissing } = await loadScene();
    const previous = [live('box-a', 'a0')];
    const { elements, tombstoned } = tombstoneMissing(previous, clone(previous));
    assert.deepEqual(elements, previous);
    assert.deepEqual(tombstoned, []);
  });

  test('an element new in current is kept as is', async () => {
    const { tombstoneMissing } = await loadScene();
    const added = live('box-new', 'a1');
    const { elements } = tombstoneMissing([live('box-a', 'a0')], [live('box-a', 'a0'), added]);
    assert.deepEqual(findEl(elements, 'box-new'), added);
  });

  test('several missing ids are all reported', async () => {
    const { tombstoneMissing } = await loadScene();
    const previous = [live('a', 'a0'), live('b', 'a1'), live('c', 'a2')];
    const { tombstoned } = tombstoneMissing(previous, []);
    assert.deepEqual([...tombstoned].sort(), ['a', 'b', 'c']);
  });

  test('the inputs are not mutated', async () => {
    const { tombstoneMissing } = await loadScene();
    const previous = [live('a', 'a0'), live('b', 'a1')];
    const current = [previous[0]];
    const snapshot = clone({ previous, current });
    tombstoneMissing(previous, current);
    assert.deepEqual({ previous, current }, snapshot);
  });
});

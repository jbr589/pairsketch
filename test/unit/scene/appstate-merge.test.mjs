// Judges S3 (appState filters), S4 (version arbitration), S5 (binding pruning),
// S6 (fractional indices).

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { clone, findEl, idsOf, loadScene, rect, textEl } from '../../fixtures/unit/builders.mjs';

const el = (id, version, versionNonce, over = {}) => rect(id, { version, versionNonce, ...over });

describe('S3 appState filters', () => {
  test('filterClientAppState keeps only viewBackgroundColor and gridSize, never name', async () => {
    const { filterClientAppState } = await loadScene();
    const out = filterClientAppState({
      name: 'Untitled-2026', viewBackgroundColor: '#000', gridSize: 20, scrollX: 5, scrollY: 6,
      zoom: { value: 2 }, selectedElementIds: { a: true }, pairsketchRevision: 9,
    });
    assert.deepEqual(out, { viewBackgroundColor: '#000', gridSize: 20 });
    assert.ok(!('name' in out) && !('pairsketchRevision' in out));
  });

  test('two appStates differing only by name filter to the same value', async () => {
    const { filterClientAppState } = await loadScene();
    const base = { viewBackgroundColor: '#fff', gridSize: 20 };
    assert.deepEqual(
      filterClientAppState({ ...base, name: 'Untitled-1200' }),
      filterClientAppState({ ...base, name: 'Untitled-1305' }),
    );
  });

  test('both filters tolerate absent and non-object input', async () => {
    const { filterClientAppState, filterDiskAppState } = await loadScene();
    for (const filter of [filterClientAppState, filterDiskAppState]) {
      for (const bad of [undefined, null, 'text', 42]) assert.deepEqual(filter(bad), {});
    }
  });

  test('filterDiskAppState keeps the name already on disk, first in key order', async () => {
    const { filterDiskAppState } = await loadScene();
    const out = filterDiskAppState({ viewBackgroundColor: '#fff', name: 'Title', gridSize: 20 });
    assert.deepEqual(Object.keys(out), ['name', 'viewBackgroundColor', 'gridSize']);
    assert.equal(out['name'], 'Title');
  });

  test('filterDiskAppState drops an empty or non-string name and everything outside the vocabulary', async () => {
    const { filterDiskAppState } = await loadScene();
    assert.deepEqual(filterDiskAppState({ name: '   ', gridSize: null }), { gridSize: null });
    assert.deepEqual(filterDiskAppState({ name: 42, gridSize: null }), { gridSize: null });
    assert.deepEqual(
      filterDiskAppState({ name: 'T', scrollX: 12, selectedElementIds: { a: true }, pairsketchRevision: 4, gridSize: 20 }),
      { name: 'T', gridSize: 20 },
    );
  });

  test('emptyScene gives an empty scene and carries the title in the name key of appState', async () => {
    const { emptyScene } = await loadScene();
    const titled = emptyScene('My Product Vision!');
    assert.deepEqual(titled.elements, []);
    assert.deepEqual(titled.files, {});
    assert.equal(titled.appState['name'], 'My Product Vision!');
    const bare = emptyScene();
    assert.deepEqual(bare.elements, []);
    assert.equal(bare.appState['name'], undefined);
  });
});

describe('S4 pickWinner and reconcileElements', () => {
  test('the higher version wins whatever the argument order', async () => {
    const { pickWinner } = await loadScene();
    const a = el('x', 2, 9);
    const b = el('x', 3, 1);
    assert.equal(pickWinner(a, b), b);
    assert.equal(pickWinner(b, a), b);
  });

  test('on equal versions the lower versionNonce wins', async () => {
    const { pickWinner } = await loadScene();
    const a = el('x', 2, 9);
    const b = el('x', 2, 4);
    assert.equal(pickWinner(a, b), b);
    assert.equal(pickWinner(b, a), b);
  });

  test('on a full tie the first argument wins', async () => {
    const { pickWinner } = await loadScene();
    const a = el('x', 2, 4, { tag: 'a' });
    const b = el('x', 2, 4, { tag: 'b' });
    assert.equal(pickWinner(a, b), a);
    assert.equal(pickWinner(b, a), b);
  });

  test('reconcile keeps the base order, then appends the new incoming ids', async () => {
    const { reconcileElements } = await loadScene();
    const out = reconcileElements(
      [el('d1', 1, 1), el('d2', 1, 1)],
      [el('n1', 1, 1), el('d1', 2, 1), el('n2', 1, 1)],
    );
    assert.deepEqual(idsOf(out), ['d1', 'd2', 'n1', 'n2']);
    assert.equal(out[0].version, 2);
  });

  test('an older incoming element is ignored', async () => {
    const { reconcileElements } = await loadScene();
    const base = el('a', 5, 1, { x: 100 });
    const out = reconcileElements([base], [el('a', 4, 0, { x: 7 })]);
    assert.deepEqual(out, [base]);
  });

  test('absence is not deletion: a base element missing from incoming stays, deleted ones too', async () => {
    const { reconcileElements } = await loadScene();
    const out = reconcileElements([el('a', 2, 1, { isDeleted: true }), el('b', 1, 1)], [el('b', 1, 1)]);
    assert.deepEqual(idsOf(out), ['a', 'b']);
    assert.equal(findEl(out, 'a').isDeleted, true);
  });

  test('a deleted incoming element with a higher version wins over the live base one', async () => {
    const { reconcileElements } = await loadScene();
    const out = reconcileElements([el('a', 1, 1)], [el('a', 2, 1, { isDeleted: true })]);
    assert.equal(findEl(out, 'a').isDeleted, true);
  });

  test('inputs are not mutated', async () => {
    const { reconcileElements } = await loadScene();
    const base = [el('a', 1, 1)];
    const incoming = [el('a', 2, 1), el('b', 1, 1)];
    const snapshot = clone({ base, incoming });
    reconcileElements(base, incoming);
    assert.deepEqual({ base, incoming }, snapshot);
  });
});

describe('S5 pruneDanglingBindings', () => {
  test('a boundElements entry pointing to a deleted text is removed, with a warning', async () => {
    const { pruneDanglingBindings } = await loadScene();
    const { elements, warnings } = pruneDanglingBindings([
      el('box', 1, 1, { boundElements: [{ id: 't', type: 'text' }] }),
      textEl('t', 'x', { container: 'box', isDeleted: true, version: 2 }),
    ]);
    assert.deepEqual(findEl(elements, 'box').boundElements, []);
    assert.ok(warnings.length >= 1);
  });

  test('a boundElements entry pointing to an absent element is removed', async () => {
    const { pruneDanglingBindings } = await loadScene();
    const { elements, warnings } = pruneDanglingBindings([
      el('box', 1, 1, { boundElements: [{ id: 'ghost', type: 'text' }, { id: 'arrow-1', type: 'arrow' }] }),
      el('arrow-1', 1, 1, { type: 'arrow', index: 'a1' }),
    ]);
    assert.deepEqual(findEl(elements, 'box').boundElements, [{ id: 'arrow-1', type: 'arrow' }]);
    assert.ok(warnings.length >= 1);
  });

  test('a text claimed by a container that does not own it is removed from that container only', async () => {
    const { pruneDanglingBindings } = await loadScene();
    const { elements, warnings } = pruneDanglingBindings([
      el('box-a', 1, 1, { boundElements: [{ id: 't', type: 'text' }] }),
      el('box-b', 1, 1, { boundElements: [{ id: 't', type: 'text' }], index: 'a1' }),
      textEl('t', 'x', { container: 'box-b', index: 'a2' }),
    ]);
    assert.deepEqual(findEl(elements, 'box-a').boundElements, []);
    assert.deepEqual(findEl(elements, 'box-b').boundElements, [{ id: 't', type: 'text' }]);
    assert.ok(warnings.length >= 1);
  });

  test('a text whose container is absent loses its containerId', async () => {
    const { pruneDanglingBindings } = await loadScene();
    const { elements } = pruneDanglingBindings([textEl('t', 'x', { container: 'gone' })]);
    assert.ok(!findEl(elements, 't').containerId);
  });

  test('a healthy pair is returned unchanged with no warning', async () => {
    const { pruneDanglingBindings } = await loadScene();
    const input = [
      el('box', 1, 1, { boundElements: [{ id: 't', type: 'text' }] }),
      textEl('t', 'x', { container: 'box' }),
    ];
    const { elements, warnings } = pruneDanglingBindings(input);
    assert.deepEqual(elements, input);
    assert.deepEqual(warnings, []);
  });

  test('inputs are not mutated', async () => {
    const { pruneDanglingBindings } = await loadScene();
    const input = [el('box', 1, 1, { boundElements: [{ id: 'ghost', type: 'text' }] })];
    const snapshot = clone(input);
    pruneDanglingBindings(input);
    assert.deepEqual(input, snapshot);
  });
});

describe('S6 fractional indices', () => {
  for (const key of ['a0', 'a1', 'aA', 'az', 'a0V', 'b2f', 'b2fV', 'b2g', 'Zz', 'ZZ']) {
    test(`valid key ${key}: fractionalIndexError returns null`, async () => {
      const { fractionalIndexError } = await loadScene();
      assert.equal(fractionalIndexError(key), null);
    });
  }

  for (const [key, label] of [
    ['', 'empty'],
    ['a', 'truncated: head a needs a 2-char integer part'],
    ['b0', 'truncated: head b needs 3 chars'],
    ['c0', 'truncated: head c needs 4 chars'],
    ['zz', 'truncated: head z needs 27 chars'],
    ['b2f0', 'trailing zero in the fractional part'],
    ['a0!', 'character outside base62'],
    ['a0-1', 'character outside base62 (dash)'],
    ['50', 'head is not a letter'],
    [42, 'not a string'],
    [null, 'null'],
  ]) {
    test(`invalid key ${JSON.stringify(key)} (${label}): a reason string is returned`, async () => {
      const { fractionalIndexError } = await loadScene();
      const reason = fractionalIndexError(key);
      assert.equal(typeof reason, 'string');
      assert.ok(reason.length > 0);
    });
  }

  test('generateNKeysBetween: n=0 gives [], n=5 gives the dense run a0..a4', async () => {
    const { generateNKeysBetween } = await loadScene();
    assert.deepEqual(generateNKeysBetween(null, null, 0), []);
    assert.deepEqual(generateNKeysBetween(null, null, 5), ['a0', 'a1', 'a2', 'a3', 'a4']);
  });

  test('the integer part grows at the 63rd key: az, b00, b01', async () => {
    const { generateNKeysBetween } = await loadScene();
    const keys = generateNKeysBetween(null, null, 64);
    assert.equal(keys.length, 64);
    assert.deepEqual([keys[61], keys[62], keys[63]], ['az', 'b00', 'b01']);
  });

  test('every generated key is valid and the run is strictly increasing', async () => {
    const { generateNKeysBetween, fractionalIndexError } = await loadScene();
    const keys = generateNKeysBetween(null, null, 70);
    assert.ok(keys.every((k) => fractionalIndexError(k) === null));
    assert.ok(keys.every((k, i) => i === 0 || keys[i - 1] < k));
  });

  test('generateKeyBetween lands strictly between its bounds', async () => {
    const { generateKeyBetween, fractionalIndexError } = await loadScene();
    assert.equal(generateKeyBetween(null, null), 'a0');
    for (const [lo, hi] of [['a0', 'a1'], ['a0', 'a0V'], ['a1', null], [null, 'a0'], ['Zz', 'a0'], ['a0V', 'a1']]) {
      const key = generateKeyBetween(lo, hi);
      assert.equal(fractionalIndexError(key), null, `${lo}..${hi} -> ${key}`);
      if (lo !== null) assert.ok(lo < key, `${key} must follow ${lo}`);
      if (hi !== null) assert.ok(key < hi, `${key} must precede ${hi}`);
    }
  });

  test('generateKeyBetween refuses bounds that are not in increasing order', async () => {
    const { generateKeyBetween } = await loadScene();
    assert.throws(() => generateKeyBetween('a1', 'a0'));
    assert.throws(() => generateKeyBetween('a1', 'a1'));
  });
});

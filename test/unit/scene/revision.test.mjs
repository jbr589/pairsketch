// Judges S14 (revision guard, logic) and S15 (revision guard, field).

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  byRule, canonicalText, clone, findEl, loadScene, rect, sceneOf,
} from '../../fixtures/unit/builders.mjs';

describe('S14 revisionStatus', () => {
  test('equal revisions are current', async () => {
    const { revisionStatus } = await loadScene();
    assert.equal(revisionStatus(5, 5), 'current');
    assert.equal(revisionStatus(0, 0), 'current');
  });

  test('a lower or absent read revision is stale', async () => {
    const { revisionStatus } = await loadScene();
    assert.equal(revisionStatus(4, 5), 'stale');
    assert.equal(revisionStatus(0, 5), 'stale');
    assert.equal(revisionStatus(undefined, 5), 'stale');
    assert.equal(revisionStatus(undefined, 0), 'stale');
  });

  test('a higher read revision is ahead', async () => {
    const { revisionStatus } = await loadScene();
    assert.equal(revisionStatus(6, 5), 'ahead');
    assert.equal(revisionStatus(1, 0), 'ahead');
  });
});

describe('S14 keepMissing', () => {
  const live = (id, index, over = {}) => rect(id, { index, version: 4, versionNonce: 9, ...over });

  test('a missing id is re-added identically: no isDeleted, no bump', async () => {
    const { keepMissing } = await loadScene();
    const previous = [live('box-a', 'a0'), live('box-human', 'a1', { x: 42 })];
    const { elements, kept } = keepMissing(previous, [previous[0]]);
    assert.deepEqual(findEl(elements, 'box-human'), previous[1]);
    assert.deepEqual(kept, ['box-human']);
    assert.equal(elements.length, 2);
  });

  test('kept lists only the ids that were live in previous', async () => {
    const { keepMissing } = await loadScene();
    const dead = live('box-dead', 'a1', { isDeleted: true });
    const previous = [live('box-a', 'a0'), dead, live('box-b', 'a2')];
    const { elements, kept } = keepMissing(previous, [previous[0]]);
    assert.deepEqual([...kept], ['box-b']);
    assert.deepEqual(findEl(elements, 'box-dead'), dead);
    assert.equal(findEl(elements, 'box-b').isDeleted, false);
  });

  test('elements present in current, added or modified, are untouched', async () => {
    const { keepMissing } = await loadScene();
    const previous = [live('box-a', 'a0')];
    const modified = { ...previous[0], x: 77 };
    const added = live('box-new', 'a1');
    const { elements, kept } = keepMissing(previous, [modified, added]);
    assert.deepEqual(findEl(elements, 'box-a'), modified);
    assert.deepEqual(findEl(elements, 'box-new'), added);
    assert.deepEqual(kept, []);
  });

  test('an explicit isDeleted in current passes as an ordinary modification', async () => {
    const { keepMissing } = await loadScene();
    const previous = [live('box-a', 'a0')];
    const explicit = { ...previous[0], isDeleted: true };
    assert.equal(findEl(keepMissing(previous, [explicit]).elements, 'box-a').isDeleted, true);
  });

  test('the inputs are not mutated', async () => {
    const { keepMissing } = await loadScene();
    const previous = [live('a', 'a0'), live('b', 'a1')];
    const current = [previous[0]];
    const snapshot = clone({ previous, current });
    keepMissing(previous, current);
    assert.deepEqual({ previous, current }, snapshot);
  });
});

describe('S15 appState.pairsketchRevision', () => {
  const withRevision = (revision) => canonicalText({
    elements: [rect('box-api')],
    appState: { viewBackgroundColor: '#ffffff', pairsketchRevision: revision },
  });

  test('a valid revision is kept by parseScene and written back, last, byte for byte', async () => {
    const { parseScene, serializeScene } = await loadScene();
    for (const revision of [0, 1, 17, 123456]) {
      const text = withRevision(revision);
      const { scene, warnings } = parseScene(text);
      assert.equal(scene.appState.pairsketchRevision, revision);
      assert.deepEqual(byRule(warnings, 'scene/bad-revision'), []);
      assert.equal(serializeScene(scene), text);
      const keys = Object.keys(JSON.parse(serializeScene(scene)).appState);
      assert.equal(keys[keys.length - 1], 'pairsketchRevision');
    }
  });

  for (const bad of [1.5, -1, '3', null, true, [], {}]) {
    test(`a revision of ${JSON.stringify(bad)} is discarded with scene/bad-revision (warn)`, async () => {
      const { parseScene, serializeScene } = await loadScene();
      const { scene, warnings } = parseScene(withRevision(bad));
      assert.ok(scene);
      assert.ok(!('pairsketchRevision' in scene.appState));
      const [found] = byRule(warnings, 'scene/bad-revision');
      assert.ok(found, 'expected scene/bad-revision');
      assert.equal(found.severity, 'warn');
      assert.ok(!('pairsketchRevision' in JSON.parse(serializeScene(scene)).appState));
    });
  }

  test('an absent revision is not an error: no diagnostic, none written', async () => {
    const { parseScene, serializeScene } = await loadScene();
    const text = canonicalText({ elements: [], appState: { viewBackgroundColor: '#ffffff' } });
    const { scene, warnings } = parseScene(text);
    assert.deepEqual(byRule(warnings, 'scene/bad-revision'), []);
    assert.equal(serializeScene(scene), text);
  });

  test('lintScene never reports a valid pairsketchRevision', async () => {
    const { lintScene } = await loadScene();
    for (const revision of [0, 3, 99]) {
      const diagnostics = lintScene(sceneOf([rect('box-api')], { pairsketchRevision: revision }));
      assert.deepEqual(diagnostics, []);
    }
  });

  test('neither appState filter keeps the revision', async () => {
    const { filterClientAppState, filterDiskAppState } = await loadScene();
    const input = { viewBackgroundColor: '#fff', gridSize: 20, pairsketchRevision: 7 };
    assert.ok(!('pairsketchRevision' in filterClientAppState(input)));
    assert.ok(!('pairsketchRevision' in filterDiskAppState(input)));
  });
});

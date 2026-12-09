// Judges S1, S2: canonical serialization and the validation table of parseScene.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, test } from 'node:test';
import {
  FIXTURES_DIR, byRule, canonicalText, clone, findEl, loadScene, rect,
} from '../../fixtures/unit/builders.mjs';
import { idOf } from '../../fixtures/unit/builders.mjs';

const fixtureText = await readFile(`${FIXTURES_DIR}scene-canonical.excalidraw`, 'utf8');
const fixture = JSON.parse(fixtureText);

/** A syntactically valid root with the given overrides, serialized as plain JSON. */
const rawRoot = (over = {}) =>
  JSON.stringify({ type: 'excalidraw', version: 2, source: 'someone', elements: [], appState: {}, files: {}, ...over });

const parse = async (text) => (await loadScene()).parseScene(text);

describe('S1 serializeScene', () => {
  test('writes the exact canonical bytes of the fixture', async () => {
    const { serializeScene } = await loadScene();
    // The revision sits in the middle of the input appState: it must come out last.
    const { name, viewBackgroundColor, gridSize, pairsketchRevision } = fixture.appState;
    const out = serializeScene({
      elements: clone(fixture.elements),
      appState: { name, pairsketchRevision, viewBackgroundColor, gridSize },
      files: {},
    });
    assert.equal(out, fixtureText);
  });

  test('ends with exactly one newline, indents by two spaces and never uses CRLF', async () => {
    const { serializeScene } = await loadScene();
    const out = serializeScene({ elements: [rect('box-api')], appState: {}, files: {} });
    assert.ok(out.endsWith('}\n') && !out.endsWith('\n\n'));
    assert.ok(!out.includes('\r'));
    assert.ok(out.split('\n').some((line) => line.startsWith('  "elements"')));
    assert.equal(out, canonicalText({ elements: [rect('box-api')] }));
  });

  test('fixes the source to "pairsketch" whatever the input says', async () => {
    const { serializeScene } = await loadScene();
    const out = serializeScene({ elements: [], appState: {}, files: {}, source: 'something-else' });
    assert.equal(JSON.parse(out).source, 'pairsketch');
    assert.deepEqual(Object.keys(JSON.parse(out)), ['type', 'version', 'source', 'elements', 'appState', 'files']);
  });

  test('is deterministic: serializing twice gives the same bytes', async () => {
    const { serializeScene } = await loadScene();
    const input = { elements: clone(fixture.elements), appState: clone(fixture.appState), files: {} };
    assert.equal(serializeScene(input), serializeScene(clone(input)));
  });
});

describe('S2 parseScene: structure and non-loss', () => {
  test('a canonical scene round-trips byte for byte, unknown type and unknown fields included', async () => {
    const { parseScene, serializeScene } = await loadScene();
    const { scene } = parseScene(fixtureText);
    assert.ok(scene, 'canonical fixture must parse');
    assert.equal(serializeScene(scene), fixtureText);
    const sticky = findEl(scene.elements, 'sticky-1');
    assert.deepEqual(sticky.futureField, { deep: [1, 2, 3] });
    assert.equal(findEl(scene.elements, 'box-api').customData.note, 'kept');
  });

  test('the unknown element type is kept and reported as element/unknown-type (warn)', async () => {
    const { scene, warnings } = await parse(fixtureText);
    assert.ok(scene);
    const [found] = byRule(warnings, 'element/unknown-type');
    assert.ok(found, 'expected an element/unknown-type diagnostic');
    assert.equal(found.severity, 'warn');
    assert.equal(found.elementId, 'sticky-1');
  });

  test('a clean canonical scene produces no diagnostic at all', async () => {
    const { scene, warnings } = await parse(canonicalText({ elements: [rect('box-api')] }));
    assert.ok(scene);
    assert.deepEqual(warnings, []);
  });

  test('every table-listed element type is accepted without diagnostic', async () => {
    const types = ['rectangle', 'diamond', 'ellipse', 'arrow', 'line', 'freedraw', 'text', 'image', 'frame', 'magicframe', 'embeddable', 'iframe', 'selection'];
    const elements = types.map((type, n) => rect(`el-${n}`, { type }));
    const { scene, warnings } = await parse(canonicalText({ elements }));
    assert.equal(scene.elements.length, types.length);
    assert.deepEqual(byRule(warnings, 'element/unknown-type'), []);
  });

  for (const [label, text] of [
    ['text that is not JSON', 'not json at all'],
    ['truncated JSON', '{"type":"excalidraw","ver'],
    ['empty text', ''],
    ['a JSON array', '[]'],
    ['a JSON string', '"excalidraw"'],
    ['JSON null', 'null'],
    ['a wrong "type"', rawRoot({ type: 'something-else' })],
    ['a missing "type"', rawRoot({ type: undefined })],
  ]) {
    test(`blocking: ${label} gives scene null and scene/unparseable (error)`, async () => {
      const { scene, warnings } = await parse(text);
      assert.equal(scene, null);
      const [found] = byRule(warnings, 'scene/unparseable');
      assert.ok(found, 'expected a scene/unparseable diagnostic');
      assert.equal(found.severity, 'error');
    });
  }

  test('blocking: "elements" of another type than an array gives scene null', async () => {
    assert.equal((await parse(rawRoot({ elements: { a: 1 } }))).scene, null);
    assert.equal((await parse(rawRoot({ elements: 'x' }))).scene, null);
  });
});

describe('S2 parseScene: fallbacks and discards', () => {
  for (const bad of [0, -3, 1.5, '2', null]) {
    test(`root version ${JSON.stringify(bad)} falls back to 2 with a warning`, async () => {
      const { parseScene, serializeScene } = await loadScene();
      const { scene, warnings } = parseScene(rawRoot({ version: bad }));
      assert.ok(scene);
      assert.ok(warnings.length >= 1);
      assert.ok(warnings.every((w) => w.severity === 'warn' || w.severity === 'error'));
      assert.equal(JSON.parse(serializeScene(scene)).version, 2);
    });
  }

  test('missing "elements" gives [] and a warning', async () => {
    const { scene, warnings } = await parse(rawRoot({ elements: undefined }));
    assert.deepEqual(scene.elements, []);
    assert.ok(warnings.length >= 1);
  });

  for (const key of ['appState', 'files']) {
    test(`missing or non-object "${key}" gives {} and a warning`, async () => {
      for (const value of [undefined, 'text', 42]) {
        const { scene, warnings } = await parse(rawRoot({ [key]: value }));
        assert.ok(scene);
        assert.deepEqual(scene[key], {});
        assert.ok(warnings.length >= 1, `${key}=${String(value)} must warn`);
      }
    });
  }

  test('an unknown root key is discarded with scene/unknown-key (warn)', async () => {
    const { parseScene, serializeScene } = await loadScene();
    const { scene, warnings } = parseScene(rawRoot({ surprise: { a: 1 } }));
    const [found] = byRule(warnings, 'scene/unknown-key');
    assert.ok(found);
    assert.equal(found.severity, 'warn');
    assert.ok(!('surprise' in JSON.parse(serializeScene(scene))));
  });

  test('an element without a usable id is discarded with element/invalid (error)', async () => {
    const elements = [rect('keep-me'), { type: 'rectangle' }, { id: '', type: 'rectangle' }, { id: 42 }, 'text', null];
    const { scene, warnings } = await parse(rawRoot({ elements }));
    assert.deepEqual(scene.elements.map((e) => idOf(e)), ['keep-me']);
    const found = byRule(warnings, 'element/invalid');
    assert.ok(found.length >= 1);
    assert.ok(found.every((w) => w.severity === 'error'));
  });

  test('a duplicate id keeps the first element and discards the later ones (error)', async () => {
    const elements = [rect('dup', { x: 1 }), rect('other', { index: 'a1' }), rect('dup', { x: 2, index: 'a2' })];
    const { scene, warnings } = await parse(rawRoot({ elements }));
    assert.deepEqual(scene.elements.map((e) => idOf(e)), ['dup', 'other']);
    assert.equal(findEl(scene.elements, 'dup').x, 1);
    const [found] = byRule(warnings, 'element/duplicate-id');
    assert.ok(found);
    assert.equal(found.severity, 'error');
    assert.equal(found.elementId, 'dup');
  });

  test('wrong element version, versionNonce and isDeleted fall back with a warning each', async () => {
    const elements = [
      rect('v-bad', { version: 0 }),
      rect('v-frac', { version: 1.5, index: 'a1' }),
      rect('n-bad', { versionNonce: 'abc', index: 'a2' }),
      rect('d-bad', { isDeleted: 'yes', index: 'a3' }),
    ];
    const { scene, warnings } = await parse(rawRoot({ elements }));
    assert.equal(findEl(scene.elements, 'v-bad').version, 1);
    assert.equal(findEl(scene.elements, 'v-frac').version, 1);
    assert.equal(findEl(scene.elements, 'n-bad').versionNonce, 0);
    assert.equal(findEl(scene.elements, 'd-bad').isDeleted, false);
    assert.ok(warnings.length >= 4);
  });

  test('every other field passes through untouched', async () => {
    const exotic = rect('box-api', { customData: { a: [1, { b: null }] }, strokeColor: '#1e1e1e', roundness: { type: 3 } });
    const { scene } = await parse(canonicalText({ elements: [exotic] }));
    assert.deepEqual(scene.elements[0], exotic);
  });
});

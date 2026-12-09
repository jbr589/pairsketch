// Iframe-ban judges for the linter (owner decision: pairsketch forbids every element of
// type "iframe", whatever its content).
//
// The law: `lintScene` reports exactly one `error` with the rule `element/unsafe-frame`
// per non-deleted iframe element, whether it has no customData, an html string, an html
// array, an error status carrying an html message, or a pending status. Elements of other
// types get nothing from that rule.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  byRule, idx, loadScene, rect, sceneOf,
} from '../../fixtures/unit/builders.mjs';
import { IFRAME_CUSTOM_DATA, iframeEl } from '../../fixtures/unit/iframe/variants.mjs';

const RULE = 'element/unsafe-frame';
const lint = async (elements) => (await loadScene()).lintScene(sceneOf(elements));

describe('iframe ban: lint', () => {
  for (const [name, customData] of Object.entries(IFRAME_CUSTOM_DATA)) {
    test(`one unsafe-frame error for an iframe with ${name}`, async () => {
      const found = byRule(await lint([iframeEl('frame-a', 0, customData)]), RULE);
      assert.equal(found.length, 1, `expected exactly one ${RULE} diagnostic`);
      assert.equal(found[0].severity, 'error');
      assert.equal(found[0].elementId, 'frame-a');
      assert.ok(typeof found[0].message === 'string' && found[0].message.length > 0);
    });
  }

  test('every iframe among innocent elements is reported once, and only the iframes', async () => {
    const elements = [rect('box-api', { index: idx(0) })];
    const names = Object.keys(IFRAME_CUSTOM_DATA);
    names.forEach((name, i) => elements.push(iframeEl(`frame-${i}`, i + 1, IFRAME_CUSTOM_DATA[name])));
    elements.push(rect('box-db', { index: idx(names.length + 1) }));
    elements.push(rect('embed-a', { index: idx(names.length + 2), type: 'embeddable', link: null }));
    const found = byRule(await lint(elements), RULE);
    assert.deepEqual(
      found.map((d) => d.elementId).sort(),
      names.map((_, i) => `frame-${i}`).sort(),
    );
    assert.ok(found.every((d) => d.severity === 'error'));
  });

  test('a scene without any iframe gets no unsafe-frame diagnostic', async () => {
    const found = byRule(await lint([rect('box-api', { index: idx(0) }), rect('box-db', { index: idx(1) })]), RULE);
    assert.deepEqual(found, []);
  });

  test('an iframe-like customData on another element type is not reported', async () => {
    const carrier = rect('box-api', { index: idx(0), customData: IFRAME_CUSTOM_DATA['html as an array'] });
    assert.deepEqual(byRule(await lint([carrier]), RULE), []);
  });
});

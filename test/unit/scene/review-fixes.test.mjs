// Review judges R-B1 (hostile frames in a scene) and R-M1 (obfuscated unsafe links).
//
// R-B1 pick: an `iframe` element whose `customData.generationData` carries an `html` string
// is reported by `lintScene` as an `error` with a rule under `element/` (the rule name is
// free, the prefix and the severity are the law). The editor renders that HTML in a frame,
// so a scene holding it is as dangerous as an unsafe link. R-M1: the unsafe-scheme check
// strips control, whitespace and zero-width characters before it compares the scheme, the
// way a browser does when it parses a link.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  byRule, idx, loadScene, rect, sceneOf,
} from '../../fixtures/unit/builders.mjs';

const lint = async (elements) => {
  const { lintScene } = await loadScene();
  return lintScene(sceneOf(elements));
};

const PAYLOAD = '<img src=http://127.0.0.1:9/img><script>fetch("http://127.0.0.1:9/script")</script>';

const hostileFrame = (id, over = {}) => rect(id, {
  index: idx(0),
  type: 'iframe',
  customData: { generationData: { status: 'done', html: PAYLOAD } },
  ...over,
});

describe('R-B1 an iframe carrying generated HTML is an error', () => {
  test('lintScene reports an element/* error on the iframe element', async () => {
    const found = (await lint([hostileFrame('frame-hostile')])).filter((d) => d.rule.startsWith('element/') && d.severity === 'error');
    assert.equal(found.length, 1, 'exactly one element/* error for the one hostile frame');
    const [{ elementId, message }] = found;
    assert.equal(elementId, 'frame-hostile');
    assert.equal(typeof message, 'string');
    assert.ok(message.length > 0);
  });

  test('the hostile frame is reported among innocent elements, and only it', async () => {
    const elements = [
      rect('box-api', { index: idx(0) }),
      hostileFrame('frame-hostile', { index: idx(1) }),
      rect('box-db', { index: idx(2) }),
    ];
    const errors = (await lint(elements)).filter((d) => d.rule.startsWith('element/') && d.severity === 'error');
    assert.deepEqual(errors.map((d) => d.elementId), ['frame-hostile']);
  });

  test('a scene without any frame has no element/* error', async () => {
    const errors = (await lint([rect('box-api', { index: idx(0) })])).filter((d) => d.rule.startsWith('element/') && d.severity === 'error');
    assert.deepEqual(errors, []);
  });
});

describe('R-M1 unsafe links hidden by control, whitespace or zero-width characters', () => {
  const linked = (link) => rect('linked', { index: idx(0), link });

  for (const link of [
    'jav\tascript:alert(1)',
    'java\nscript:alert(1)',
    'java\r\nscript:alert(1)',
    '\u200bjavascript:alert(1)',
    'java\u200bscript:alert(1)',
    ' JaVaScRiPt:alert(1)',
    '\u0001\u0002javascript:alert(1)',
    'da\tta:text/html,<b>x</b>',
    'vb\nscript:msgbox(1)',
    '\ufeffjavascript:alert(1)',
  ]) {
    test(`flags ${JSON.stringify(link)}`, async () => {
      const found = byRule(await lint([linked(link)]), 'link/unsafe-scheme');
      assert.equal(found.length, 1, `no link/unsafe-scheme for ${JSON.stringify(link)}`);
      const [{ severity, elementId }] = found;
      assert.equal(severity, 'error');
      assert.equal(elementId, 'linked');
    });
  }

  for (const link of [
    'https://example.org/jav\tascript:x',
    'https://example.org/page',
    '#javascript:section',
    '/docs/data:notes',
    'mailto:someone',
  ]) {
    test(`still accepts ${JSON.stringify(link)}`, async () => {
      assert.deepEqual(byRule(await lint([linked(link)]), 'link/unsafe-scheme'), []);
    });
  }
});

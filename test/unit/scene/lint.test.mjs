// Judges S7-S10: lintScene rules, severities and thresholds.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  byRule, idx, loadScene, rect, rulesOf, sceneOf, textEl,
} from '../../fixtures/unit/builders.mjs';

const lint = async (elements, extra = {}) => {
  const { lintScene } = await loadScene();
  return lintScene({ ...sceneOf(elements), ...extra });
};
const withPrefix = (diagnostics, prefix) => diagnostics.filter((d) => d.rule.startsWith(prefix));

/** A freshly indexed run of rectangles, so index rules stay quiet. */
const run = (...ids) => ids.map((id, n) => rect(id, { index: idx(n) }));

describe('lintScene: output shape', () => {
  test('a clean scene gives no diagnostic', async () => {
    const box = rect('box-api', { index: idx(0), boundElements: [{ id: 'label-api', type: 'text' }] });
    const label = textEl('label-api', 'API', { container: 'box-api', index: idx(1), width: 60 });
    assert.deepEqual(await lint([box, label]), []);
    assert.deepEqual(await lint([]), []);
  });

  test('every diagnostic has a string rule and message and a severity in {error, warn}', async () => {
    const diagnostics = await lint([
      rect('a', { index: 'b0' }),
      rect('b', { index: 'a1', link: 'javascript:alert(1)' }),
      { ...rect('c', { index: 'a2' }), type: 'widget' },
    ]);
    assert.ok(diagnostics.length >= 3);
    for (const d of diagnostics) {
      assert.equal(typeof d.rule, 'string');
      assert.equal(typeof d.message, 'string');
      assert.ok(['error', 'warn'].includes(d.severity), `bad severity ${d.severity}`);
    }
  });
});

describe('S7 index rules (error)', () => {
  test('valid indices, sparse ones included, give nothing', async () => {
    assert.deepEqual(withPrefix(await lint(['a0', 'a0V', 'a1', 'b2f', 'b2fV', 'b2g'].map((index, n) => rect(`e${n}`, { index }))), 'index/'), []);
  });

  test('index/malformed: trailing zero in the fractional part', async () => {
    const found = byRule(await lint([rect('x0', { index: 'a0' }), rect('x1', { index: 'b2f0' })]), 'index/malformed');
    assert.equal(found.length, 1);
    assert.equal(found[0].elementId, 'x1');
    assert.equal(found[0].severity, 'error');
  });

  test('index/malformed: truncated integer part', async () => {
    assert.ok(rulesOf(await lint([rect('x', { index: 'b0' })])).includes('index/malformed'));
  });

  test('index/unsorted flags the element that sorts before its predecessor', async () => {
    const found = byRule(await lint(['a0', 'a2', 'a1'].map((index, n) => rect(`e${n}`, { index }))), 'index/unsorted');
    assert.equal(found.length, 1);
    assert.equal(found[0].elementId, 'e2');
    assert.equal(found[0].severity, 'error');
  });

  test('index/duplicate flags the later holder of a repeated index', async () => {
    const found = byRule(await lint([rect('first', { index: 'a1' }), rect('second', { index: 'a1' })]), 'index/duplicate');
    assert.equal(found.length, 1);
    assert.equal(found[0].elementId, 'second');
    assert.equal(found[0].severity, 'error');
  });

  test('index/missing flags an element without index', async () => {
    const noIndex = rect('x');
    delete noIndex.index;
    const found = byRule(await lint([noIndex]), 'index/missing');
    assert.equal(found.length, 1);
    assert.equal(found[0].severity, 'error');
  });

  test('a broken index on a deleted element is still reported', async () => {
    assert.equal(byRule(await lint([rect('x', { index: 'b0', isDeleted: true })]), 'index/malformed').length, 1);
  });
});

describe('S7 geometry rules (error, points are deltas)', () => {
  const arrow = (over = {}) => rect('arr', {
    type: 'arrow', index: 'a0', points: [[0, 0], [75, 0]], width: 75, height: 0, ...over,
  });

  test('a consistent arrow and a consistent multi-segment line give no geometry diagnostic', async () => {
    assert.deepEqual(withPrefix(await lint([arrow()]), 'geometry/'), []);
    const bent = arrow({ type: 'line', points: [[0, 0], [10, 20], [10, -5]], width: 10, height: 25 });
    assert.deepEqual(withPrefix(await lint([bent]), 'geometry/'), []);
  });

  test('geometry/first-point-nonzero when the first delta is not [0, 0]', async () => {
    const found = byRule(await lint([arrow({ points: [[5, 5], [80, 5]] })]), 'geometry/first-point-nonzero');
    assert.equal(found.length, 1);
    assert.equal(found[0].severity, 'error');
    assert.equal(found[0].elementId, 'arr');
  });

  test('geometry/bbox-mismatch when width does not match the points', async () => {
    const found = byRule(await lint([arrow({ width: 999 })]), 'geometry/bbox-mismatch');
    assert.equal(found.length, 1);
    assert.equal(found[0].severity, 'error');
  });

  test('geometry/bbox-mismatch when height does not match the points', async () => {
    assert.equal(byRule(await lint([arrow({ height: 40 })]), 'geometry/bbox-mismatch').length, 1);
  });

  test('geometry/bad-points when points are absent or malformed', async () => {
    const noPoints = arrow();
    delete noPoints.points;
    assert.equal(byRule(await lint([noPoints]), 'geometry/bad-points').length, 1);
    assert.equal(byRule(await lint([arrow({ points: [[0, 0], 'x'] })]), 'geometry/bad-points').length, 1);
    assert.equal(byRule(await lint([arrow({ points: [[0, 0]] })]), 'geometry/bad-points').length, 1);
  });

  test('a deleted linear element is skipped', async () => {
    const dead = arrow({ points: [[9, 9], [1, 1]], width: 1, height: 1, isDeleted: true });
    assert.deepEqual(withPrefix(await lint([dead]), 'geometry/'), []);
  });
});

describe('S7 binding rules (error)', () => {
  const box = (over = {}) => rect('box', { index: 'a0', ...over });
  const label = (over = {}) => textEl('box-label', 'x', { index: 'a1', width: 20, ...over });
  const binding = async (elements) => withPrefix(await lint(elements), 'binding/');

  test('a binding set on both sides gives nothing; free text gives nothing', async () => {
    assert.deepEqual(await binding([box({ boundElements: [{ type: 'text', id: 'box-label' }] }), label({ containerId: 'box' })]), []);
    assert.deepEqual(await binding([box(), label()]), []);
  });

  test('container to text only is binding/asymmetric on the container', async () => {
    const found = await binding([box({ boundElements: [{ type: 'text', id: 'box-label' }] }), label({ containerId: null })]);
    assert.deepEqual(rulesOf(found), ['binding/asymmetric']);
    assert.equal(found[0].elementId, 'box');
    assert.equal(found[0].severity, 'error');
  });

  test('text to container only is binding/asymmetric on the text', async () => {
    const found = await binding([box(), label({ containerId: 'box' })]);
    assert.deepEqual(rulesOf(found), ['binding/asymmetric']);
    assert.equal(found[0].elementId, 'box-label');
  });

  test('a text claimed by one container but owned by another is flagged on the claimant', async () => {
    const found = await binding([
      box({ boundElements: [{ type: 'text', id: 'box-label' }] }),
      rect('box-two', { index: 'a2', boundElements: [{ type: 'text', id: 'box-label' }] }),
      label({ containerId: 'box-two' }),
    ]);
    assert.deepEqual(found.map((d) => d.elementId), ['box']);
    assert.equal(found[0].rule, 'binding/asymmetric');
  });

  test('binding/dangling: target absent, target deleted, container absent', async () => {
    const absent = await binding([box({ boundElements: [{ type: 'text', id: 'ghost' }] })]);
    assert.deepEqual(rulesOf(absent), ['binding/dangling']);
    const deleted = await binding([
      box({ boundElements: [{ type: 'text', id: 'box-label' }] }),
      label({ containerId: 'box', isDeleted: true }),
    ]);
    assert.deepEqual(rulesOf(deleted), ['binding/dangling']);
    const orphan = await binding([label({ containerId: 'never-seen' })]);
    assert.deepEqual(rulesOf(orphan), ['binding/dangling']);
    assert.ok([absent, deleted, orphan].every(([d]) => d.severity === 'error'));
  });

  test('binding/malformed when a boundElements entry has no id', async () => {
    const found = await binding([box({ boundElements: [{ type: 'text' }] })]);
    assert.ok(rulesOf(found).includes('binding/malformed'));
    assert.ok(found.every((d) => d.severity === 'error'));
  });

  test('an arrow listed by both of its ends is never judged against containerId', async () => {
    const found = await binding([
      rect('from', { index: 'a0', boundElements: [{ type: 'arrow', id: 'edge' }] }),
      rect('dest', { index: 'a1', boundElements: [{ type: 'arrow', id: 'edge' }] }),
      rect('edge', { type: 'arrow', index: 'a2', points: [[0, 0], [10, 0]], width: 10, height: 0 }),
    ]);
    assert.deepEqual(found, []);
  });

  test('a deleted element carries no binding diagnostic', async () => {
    const found = await binding([
      box({ isDeleted: true, boundElements: [{ type: 'text', id: 'box-label' }] }),
      label({ containerId: null }),
    ]);
    assert.deepEqual(found, []);
  });
});

describe('S8 text/width-underflow (warn)', () => {
  const free = (text, width, fontSize = 20) => textEl('t', text, { width, fontSize, index: 'a0' });
  const underflow = async (elements) => byRule(await lint(elements), 'text/width-underflow');

  test('upper case text is measured at 0.60 of the font size per character', async () => {
    // 10 characters at font size 20: need 120. 0.53 would give 106 and let 110 through.
    const [found] = await underflow([free('ABCDEFGHIJ', 110)]);
    assert.ok(found, 'width 110 < 120 must be flagged');
    assert.equal(found.severity, 'warn');
    assert.equal(found.elementId, 't');
    assert.deepEqual(await underflow([free('ABCDEFGHIJ', 130)]), []);
  });

  test('lower case text is measured at 0.53 of the font size per character', async () => {
    // 10 characters at font size 20: need 106. 0.60 would give 120 and flag 110.
    assert.deepEqual(await underflow([free('abcdefghij', 110)]), []);
    assert.equal((await underflow([free('abcdefghij', 100)])).length, 1);
  });

  test('the estimate scales with the font size', async () => {
    assert.equal((await underflow([free('abcdefghij', 110, 40)])).length, 1);
    assert.deepEqual(await underflow([free('abcdefghij', 110, 10)]), []);
  });

  test('a text bound to a container is compared with the container width', async () => {
    const wide = 'ALL CAPS LABEL'; // 14 chars at 20: about 168
    const narrow = [
      rect('box', { index: 'a0', width: 80, boundElements: [{ id: 'lbl', type: 'text' }] }),
      textEl('lbl', wide, { container: 'box', width: 168, index: 'a1' }),
    ];
    const [found] = await underflow(narrow);
    assert.ok(found, 'label wider than its 80px container must be flagged');
    assert.equal(found.severity, 'warn');
    assert.ok(['lbl', 'box'].includes(found.elementId));

    const roomy = [
      rect('box', { index: 'a0', width: 400, boundElements: [{ id: 'lbl', type: 'text' }] }),
      textEl('lbl', wide, { container: 'box', width: 168, index: 'a1' }),
    ];
    assert.deepEqual(await underflow(roomy), []);
  });

  test('a deleted text is not measured', async () => {
    assert.deepEqual(await underflow([textEl('t', 'ABCDEFGHIJ', { width: 10, index: 'a0', isDeleted: true })]), []);
  });
});

describe('S9 link/unsafe-scheme (error)', () => {
  const linked = (link) => rect('linked', { index: 'a0', link });
  const unsafe = async (link) => byRule(await lint([linked(link)]), 'link/unsafe-scheme');

  for (const link of [
    'javascript:alert(1)', 'JavaScript:alert(1)', 'JAVASCRIPT:void(0)', '  javascript:alert(1)',
    'data:text/html,<b>x</b>', 'DATA:text/html;base64,AAAA', 'vbscript:msgbox(1)', '\tVbScript:x',
  ]) {
    test(`flags ${JSON.stringify(link)}`, async () => {
      const found = await unsafe(link);
      assert.equal(found.length, 1);
      assert.equal(found[0].severity, 'error');
      assert.equal(found[0].elementId, 'linked');
    });
  }

  for (const link of ['https://example.org/page', 'http://localhost:3000/', '#section', '/relative/path', 'tel:+123456789', null, '']) {
    test(`accepts ${JSON.stringify(link)}`, async () => {
      assert.deepEqual(await unsafe(link), []);
    });
  }
});

describe('S10 scene-level and type diagnostics (warn)', () => {
  test('scene/files-present is a warning when files is not empty, absent otherwise', async () => {
    const files = { f1: { id: 'f1', mimeType: 'image/png', dataURL: 'data:image/png;base64,AAAA' } };
    const [found] = byRule(await lint([rect('box', { index: 'a0' })], { files }), 'scene/files-present');
    assert.ok(found);
    assert.equal(found.severity, 'warn');
    assert.deepEqual(byRule(await lint([rect('box', { index: 'a0' })]), 'scene/files-present'), []);
  });

  test('scene/size is a warning past 2 MiB of canonical text, absent well below', async () => {
    const huge = rect('big', { index: 'a0', customData: { blob: 'x'.repeat(2.2 * 1024 * 1024) } });
    const [found] = byRule(await lint([huge]), 'scene/size');
    assert.ok(found);
    assert.equal(found.severity, 'warn');
    const modest = rect('big', { index: 'a0', customData: { blob: 'x'.repeat(100 * 1024) } });
    assert.deepEqual(byRule(await lint([modest]), 'scene/size'), []);
  });

  test('element/unknown-type is a warning carrying the element id, known types are quiet', async () => {
    const odd = { ...rect('odd', { index: 'a1' }), type: 'hologram' };
    const diagnostics = await lint([rect('ok', { index: 'a0' }), odd]);
    const found = byRule(diagnostics, 'element/unknown-type');
    assert.equal(found.length, 1);
    assert.equal(found[0].elementId, 'odd');
    assert.equal(found[0].severity, 'warn');
  });
});

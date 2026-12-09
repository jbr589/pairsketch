// Judges X5 (what is dropped and what warns) and X6 (escaping) of `exportFlat`.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  box, decodeXml, drawn, flat, rawTexts, sceneWith, shape, tagsOf, textsOf, titleOf, viewBoxOf, warnRules, words,
} from '../../fixtures/export/export-kit.mjs';

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const SAFE_CONTENT = /^[^<>&"]*(?:&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);[^<>&"]*)*$/i;

describe('X5 deleted and unsupported elements', () => {
  test('a deleted element is dropped silently, whatever its type', async () => {
    const { svg, warnings } = await flat(sceneWith([
      box('live', { x: 0, y: 0 }),
      box('gone', { x: 900, y: 900, isDeleted: true }),
      shape('freedraw', 'gone-free', { isDeleted: true }),
      shape('image', 'gone-image', { isDeleted: true }),
      shape('zigzag', 'gone-odd', { isDeleted: true }),
      words('gone-text', 'invisible', { isDeleted: true }),
    ]));
    assert.deepEqual(warnings, []);
    assert.equal(drawn(svg).length, 1);
    assert.ok(!svg.includes('invisible'));
  });

  for (const type of ['freedraw', 'image', 'frame', 'magicframe', 'embeddable', 'iframe', 'zigzag']) {
    test(`a ${type} is dropped with one element/not-exported warning naming its id`, async () => {
      const { svg, warnings } = await flat(sceneWith([
        box('kept', { x: 0, y: 0 }),
        shape(type, `odd-${type}`, { x: 500, y: 500, width: 100, height: 100 }),
      ]));
      assert.deepEqual(warnRules(warnings), ['element/not-exported']);
      assert.equal(warnings[0].severity, 'warn');
      assert.equal(warnings[0].elementId, `odd-${type}`);
      assert.equal(typeof warnings[0].message, 'string');
      assert.deepEqual(drawn(svg).map(({ name }) => name), ['rect']);
      assert.deepEqual(viewBoxOf(svg), { x: -16, y: -16, w: 132, h: 92 }, 'the dropped element leaves no empty space');
    });
  }

  test('one warning per dropped element, in scene order', async () => {
    const { warnings } = await flat(sceneWith([
      box('kept'),
      shape('freedraw', 'first'),
      shape('iframe', 'second'),
      shape('image', 'third'),
    ]));
    assert.deepEqual(warnings.map(({ elementId }) => elementId), ['first', 'second', 'third']);
  });
});

describe('X5 empty scene and control characters', () => {
  test('a scene without elements is a minimal valid SVG and one scene/empty warning', async () => {
    const { svg, warnings } = await flat({ elements: [], appState: { name: 'Nothing' } });
    assert.deepEqual(warnRules(warnings), ['scene/empty']);
    assert.equal(warnings[0].severity, 'warn');
    assert.ok(svg.startsWith('<svg '));
    assert.ok(svg.trimEnd().endsWith('</svg>'));
    assert.equal(tagsOf(svg)[0].attrs.role, 'img');
    assert.equal(titleOf(svg), 'Nothing');
    assert.equal(drawn(svg).length, 0);
  });

  test('control characters are removed from a text and reported once or more as text/control-char', async () => {
    const { svg, warnings } = await flat(sceneWith([words('t', 'a\u0001b\u0007c\u001fd')]));
    assert.deepEqual(textsOf(svg), ['abcd']);
    assert.ok(warnings.length >= 1);
    assert.ok(warnings.every(({ rule }) => rule === 'text/control-char'), warnRules(warnings).join());
    assert.ok(!CONTROL.test(svg));
  });

  test('a text without control characters raises none', async () => {
    const { warnings } = await flat(sceneWith([words('t', 'plain\ttab and é')]));
    assert.deepEqual(warnings, []);
  });

  test('a control character in the scene name never reaches the output', async () => {
    const { svg } = await flat(sceneWith([box('r')], { name: 'Bo\u0002ard' }));
    assert.ok(!CONTROL.test(svg));
    assert.equal(titleOf(svg), 'Board');
  });
});

describe('X6 escaping', () => {
  const roundTrip = async (text) => {
    const { svg } = await flat(sceneWith([words('t', text)]));
    const raw = rawTexts(svg);
    assert.equal(raw.length, 1, `one <text> for ${JSON.stringify(text)}`);
    assert.match(raw[0], SAFE_CONTENT);
    assert.equal(decodeXml(raw[0]), text);
    return { svg, raw: raw[0] };
  };

  test('& < > and " are escaped and read back unchanged', async () => {
    const { raw } = await roundTrip('a & b < c > d "q"');
    assert.ok(raw.includes('&amp;') && raw.includes('&lt;') && raw.includes('&gt;'));
  });

  test('text that already looks like an entity is escaped, not interpreted', async () => {
    const { raw } = await roundTrip('&lt;b&gt; &amp; &#65;');
    assert.ok(raw.startsWith('&amp;lt;'));
  });

  test('non-ASCII characters survive: accents, CJK and an astral symbol', async () => {
    await roundTrip('héllo wörld 日本語 \u{1F600} naïve');
  });

  test('the sequence ]]> is never written as is', async () => {
    const { svg } = await roundTrip('end ]]> of data');
    assert.ok(!svg.includes(']]>'));
  });

  test('markup in a text cannot add an element', async () => {
    const { svg } = await flat(sceneWith([words('t', '</text><script>alert(1)</script><text>')]));
    assert.deepEqual(tagsOf(svg).map(({ name }) => name), ['svg', 'title', 'g', 'text']);
    assert.ok(!svg.includes('<script'));
  });

  test('the title is escaped the same way, in the scene name and in the option', async () => {
    for (const [scene, options] of [
      [sceneWith([box('r')], { name: 'A & B <c> "d" ]]> é' }), undefined],
      [sceneWith([box('r')], { name: 'ignored' }), { title: 'A & B <c> "d" ]]> é' }],
    ]) {
      const { svg } = await flat(scene, options);
      assert.equal(titleOf(svg), 'A & B <c> "d" ]]> é');
      assert.match(svg.match(/<title>([^<]*)<\/title>/)[1], SAFE_CONTENT);
      assert.ok(!svg.includes(']]>'));
    }
  });

  test('a title that closes the title element cannot add an element', async () => {
    const { svg } = await flat(sceneWith([box('r')], { name: '</title><script>alert(1)</script>' }));
    assert.deepEqual(tagsOf(svg).map(({ name }) => name), ['svg', 'title', 'g', 'rect']);
    assert.ok(!svg.includes('<script'));
  });
});

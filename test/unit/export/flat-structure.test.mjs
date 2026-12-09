// Judges X1 (determinism), X2 (one element per type, integer geometry, common attributes on
// the root group only) and X3 (root, title, forbidden constructs) of `exportFlat`.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { rect } from '../../fixtures/unit/builders.mjs';
import {
  box, drawn, drawnOf, flat, pairsOf, rootOf, sceneWith, shape, stroke, tagsOf, textsOf, titleOf,
  viewBoxOf, words,
} from '../../fixtures/export/export-kit.mjs';

const INTEGER = /^-?\d+$/;
const GEOMETRY = ['x', 'y', 'width', 'height', 'cx', 'cy', 'rx', 'ry'];
const MARGIN = 16;

/** A scene whose only member sits at (100, 50): the viewBox origin is then (84, 34). */
const alone = (element) => sceneWith([element]);

describe('X1 determinism', () => {
  const rich = () => sceneWith([
    box('a', { x: 10, y: 20, backgroundColor: '#ffc9c9', strokeColor: '#e03131', roundness: { type: 3 } }),
    words('t', 'one\ntwo', { x: 30, y: 40 }),
    stroke('arrow', 'ar', [[0, 0], [90, 40]], { x: 50, y: 80, strokeStyle: 'dashed' }),
    shape('freedraw', 'free'),
    box('odd', { strokeColor: '#123456' }),
  ], { name: 'Rich' });

  test('two exports of the same scene are byte-identical, warnings included', async () => {
    const first = await flat(rich());
    const second = await flat(rich());
    assert.equal(typeof first.svg, 'string');
    assert.ok(first.svg.length > 0);
    assert.equal(first.svg, second.svg);
    assert.deepEqual(first.warnings, second.warnings);
    assert.ok(first.warnings.length >= 2, 'the scene was built to produce warnings');
  });

  test('exportFlat does not mutate its input', async () => {
    const scene = rich();
    const before = JSON.stringify(scene);
    await flat(scene, { title: 'T' });
    assert.equal(JSON.stringify(scene), before);
  });
});

describe('X2 one SVG element per type', () => {
  test('a rectangle is a <rect> with integer geometry, no rx without roundness, default colours', async () => {
    const { svg, warnings } = await flat(alone(box('r1', { x: 100, y: 50, width: 200, height: 100 })));
    const rects = drawnOf(svg, 'rect');
    assert.equal(rects.length, 1);
    assert.equal(drawn(svg).length, 1);
    const [{ attrs }] = rects;
    const view = viewBoxOf(svg);
    assert.deepEqual([view.w, view.h], [200 + 2 * MARGIN, 100 + 2 * MARGIN]);
    assert.equal(Number(attrs.x), view.x + MARGIN);
    assert.equal(Number(attrs.y), view.y + MARGIN);
    assert.equal(attrs.width, '200');
    assert.equal(attrs.height, '100');
    assert.equal('rx' in attrs, false, 'no roundness, no rx');
    assert.equal(attrs.fill, 'none');
    assert.equal(attrs.stroke, 'var(--text)');
    assert.deepEqual(warnings, []);
  });

  test('roundness type 3 gives an integer rx', async () => {
    const { svg } = await flat(alone(box('r1', { x: 100, y: 50, width: 200, height: 100, roundness: { type: 3 } })));
    const [{ attrs }] = drawnOf(svg, 'rect');
    assert.match(attrs.rx ?? '', /^[1-9]\d*$/);
  });

  test('an ellipse is an <ellipse> with centre and radii', async () => {
    const { svg } = await flat(alone(shape('ellipse', 'e1', { x: 100, y: 50, width: 80, height: 40 })));
    const [{ attrs }] = drawnOf(svg, 'ellipse');
    assert.equal(drawn(svg).length, 1);
    const view = viewBoxOf(svg);
    assert.equal(Number(attrs.cx), view.x + MARGIN + 40);
    assert.equal(Number(attrs.cy), view.y + MARGIN + 20);
    assert.equal(attrs.rx, '40');
    assert.equal(attrs.ry, '20');
  });

  test('a diamond is a <polygon> through the four edge midpoints', async () => {
    const { svg } = await flat(alone(shape('diamond', 'd1', { x: 100, y: 50, width: 80, height: 40 })));
    const [{ attrs }] = drawnOf(svg, 'polygon');
    assert.equal(drawn(svg).length, 1);
    const view = viewBoxOf(svg);
    const ox = view.x + MARGIN;
    const oy = view.y + MARGIN;
    const got = pairsOf(attrs.points).map(([px, py]) => `${px - ox},${py - oy}`).sort();
    assert.deepEqual(got, ['0,20', '40,0', '40,40', '80,20']);
  });

  test('a line is an unfilled <polyline> through its points', async () => {
    const { svg } = await flat(alone(stroke('line', 'l1', [[0, 0], [50, 30], [100, 0]], { x: 100, y: 50 })));
    const [{ attrs }] = drawnOf(svg, 'polyline');
    assert.equal(drawn(svg).length, 1);
    assert.equal(attrs.fill, 'none');
    assert.equal(attrs.stroke, 'var(--text)');
    const view = viewBoxOf(svg);
    const got = pairsOf(attrs.points).map(([px, py]) => [px - view.x - MARGIN, py - view.y - MARGIN]);
    assert.deepEqual(got, [[0, 0], [50, 30], [100, 0]]);
  });

  test('an arrow is an unfilled <polyline> plus a <polygon> head that ends on the last point', async () => {
    const colored = stroke('arrow', 'a1', [[0, 0], [120, 40]], { x: 100, y: 50, strokeColor: '#c92a2a' });
    const { svg } = await flat(alone(colored));
    const [line] = drawnOf(svg, 'polyline');
    const heads = drawnOf(svg, 'polygon');
    assert.equal(drawn(svg).length, 2);
    assert.equal(heads.length, 1);
    assert.equal(line.attrs.fill, 'none');
    assert.equal(line.attrs.stroke, 'var(--accent)');
    assert.equal(heads[0].attrs.fill, 'var(--accent)');
    const view = viewBoxOf(svg);
    const tip = [view.x + MARGIN + 120, view.y + MARGIN + 40];
    assert.ok(pairsOf(heads[0].attrs.points).some(([px, py]) => px === tip[0] && py === tip[1]), 'the head has a vertex on the arrow end');
  });

  test('an arrow without any arrowhead has no <polygon>', async () => {
    const bare = stroke('arrow', 'a1', [[0, 0], [120, 40]], { x: 100, y: 50, endArrowhead: null, startArrowhead: null });
    const { svg } = await flat(alone(bare));
    assert.equal(drawnOf(svg, 'polyline').length, 1);
    assert.equal(drawnOf(svg, 'polygon').length, 0);
  });

  test('a text is one <text> per line, with an integer baseline and a font size', async () => {
    const { svg } = await flat(alone(words('t1', 'first line\nsecond\nthird', { x: 100, y: 50, width: 160, height: 75, fontSize: 20 })));
    assert.deepEqual(textsOf(svg), ['first line', 'second', 'third']);
    const lines = drawnOf(svg, 'text');
    assert.equal(lines.length, 3);
    assert.equal(drawn(svg).length, 3);
    const view = viewBoxOf(svg);
    const baselines = lines.map(({ attrs }) => Number(attrs.y) - view.y);
    for (const { attrs } of lines) {
      assert.match(attrs.x, INTEGER);
      assert.match(attrs.y, INTEGER);
      assert.equal(attrs['font-size'], '20');
      assert.equal(Number(attrs.x), view.x + MARGIN);
      assert.equal('text-anchor' in attrs, false, 'start is the default anchor');
    }
    assert.ok(baselines[0] >= MARGIN && baselines[2] <= MARGIN + 75, `baselines ${baselines} fall inside the text box`);
    assert.ok(baselines[0] < baselines[1] && baselines[1] < baselines[2], `baselines ${baselines} increase line by line`);
  });

  test('textAlign center and right set text-anchor and move x to the matching edge', async () => {
    const centred = await flat(alone(words('t1', 'mid', { x: 100, y: 50, width: 160, textAlign: 'center' })));
    const right = await flat(alone(words('t2', 'end', { x: 100, y: 50, width: 160, textAlign: 'right' })));
    const [mid] = drawnOf(centred.svg, 'text');
    const [end] = drawnOf(right.svg, 'text');
    assert.equal(mid.attrs['text-anchor'], 'middle');
    assert.equal(Number(mid.attrs.x), viewBoxOf(centred.svg).x + MARGIN + 80);
    assert.equal(end.attrs['text-anchor'], 'end');
    assert.equal(Number(end.attrs.x), viewBoxOf(right.svg).x + MARGIN + 160);
  });

  test('only the monospace family is written on an element, and only on the texts that use it', async () => {
    const { svg } = await flat(sceneWith([
      words('mono', 'mono', { fontFamily: 3, y: 0 }),
      words('hand', 'hand', { fontFamily: 5, y: 50 }),
      words('sans', 'sans', { fontFamily: 2, y: 100 }),
    ]));
    const families = drawnOf(svg, 'text').map(({ attrs }) => attrs['font-family']);
    assert.deepEqual(families, ['var(--font-mono)', undefined, undefined]);
  });

  test('a text colour other than the ink is a fill attribute, the ink writes none', async () => {
    const { svg } = await flat(sceneWith([
      words('ink', 'ink', { strokeColor: '#1e1e1e', y: 0 }),
      words('grey', 'grey', { strokeColor: '#868e96', y: 50 }),
      words('hot', 'hot', { strokeColor: '#e03131', y: 100 }),
    ]));
    assert.deepEqual(drawnOf(svg, 'text').map(({ attrs }) => attrs.fill), [undefined, 'var(--muted)', 'var(--accent)']);
  });

  test('dash, stroke width and opacity are written only when they differ from the defaults', async () => {
    const { svg } = await flat(sceneWith([
      box('plain', { y: 0 }),
      box('dashed', { y: 100, strokeStyle: 'dashed' }),
      box('dotted', { y: 200, strokeStyle: 'dotted' }),
      box('thick', { y: 300, strokeWidth: 4 }),
      box('faint', { y: 400, opacity: 50 }),
    ]));
    const [plain, dashed, dotted, thick, faint] = drawnOf(svg, 'rect').map(({ attrs }) => attrs);
    assert.equal('stroke-dasharray' in plain, false);
    assert.equal('stroke-width' in plain, false);
    assert.equal('opacity' in plain, false);
    assert.equal(dashed['stroke-dasharray'], '8 8');
    assert.equal(dotted['stroke-dasharray'], '2 6');
    assert.equal(thick['stroke-width'], '4');
    assert.equal(Number(faint.opacity), 0.5);
  });

  test('geometry stays integer when the scene has fractional coordinates', async () => {
    const { svg } = await flat(sceneWith([
      box('r', { x: 10.6, y: 20.4, width: 100.5, height: 50.5, roundness: { type: 3 } }),
      shape('ellipse', 'e', { x: 200.3, y: 20.7, width: 81.3, height: 41.9 }),
      shape('diamond', 'd', { x: 300.5, y: 20.5, width: 81.7, height: 41.1 }),
      stroke('arrow', 'a', [[0, 0], [33.3, 77.7]], { x: 10.2, y: 200.8 }),
      words('t', 'a\nb', { x: 100.4, y: 300.6, fontSize: 18.5, width: 70.2, height: 46.9 }),
    ]));
    const view = viewBoxOf(svg);
    for (const key of ['x', 'y', 'w', 'h']) assert.ok(Number.isInteger(view[key]), `viewBox ${key}`);
    const root = rootOf(svg).attrs;
    assert.match(root.width, INTEGER);
    assert.match(root.height, INTEGER);
    for (const { name, attrs } of drawn(svg)) {
      for (const key of GEOMETRY) if (key in attrs) assert.match(attrs[key], INTEGER, `<${name} ${key}="${attrs[key]}">`);
      if ('points' in attrs) for (const value of attrs.points.match(/-?[\d.]+/g)) assert.match(value, INTEGER, `<${name} points="${attrs.points}">`);
    }
  });

  test('bare elements (no colour, width or style fields) export with the defaults and no colour warning', async () => {
    const { svg, warnings } = await flat(sceneWith([rect('bare', { x: 100, y: 50 })]));
    const [{ attrs }] = drawnOf(svg, 'rect');
    assert.equal(attrs.stroke, 'var(--text)');
    assert.equal(attrs.fill, 'none');
    assert.deepEqual(warnings, []);
  });
});

describe('X2 common attributes live on the root group only', () => {
  const crowded = () => sceneWith([
    box('r', { x: 0, y: 0, backgroundColor: '#a5d8ff', strokeColor: '#1971c2', roundness: { type: 3 } }),
    box('r2', { x: 200, y: 0 }),
    shape('ellipse', 'e', { x: 0, y: 100, width: 80, height: 40 }),
    shape('diamond', 'd', { x: 200, y: 100, width: 80, height: 40 }),
    stroke('line', 'l', [[0, 0], [60, 20]], { x: 0, y: 200 }),
    stroke('arrow', 'a', [[0, 0], [60, 20]], { x: 200, y: 200 }),
    words('t1', 'ink text', { x: 0, y: 300 }),
    words('t2', 'mono text', { x: 200, y: 300, fontFamily: 3 }),
    words('t3', 'centred', { x: 400, y: 300, textAlign: 'center' }),
  ]);

  test('the single <g> carries the five common attributes', async () => {
    const { svg } = await flat(crowded());
    const groups = tagsOf(svg).filter((tag) => tag.name === 'g');
    assert.equal(groups.length, 1);
    assert.equal((svg.match(/<\/g>/g) ?? []).length, 1);
    assert.deepEqual(groups[0].attrs, {
      'font-family': 'var(--font-sans)',
      fill: 'var(--text)',
      'stroke-width': '2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    });
  });

  test('no drawn element repeats an inherited attribute', async () => {
    const { svg } = await flat(crowded());
    const elements = drawn(svg);
    assert.ok(elements.length >= 9);
    for (const { name, attrs } of elements) {
      assert.equal('stroke-linecap' in attrs, false, `<${name}> repeats stroke-linecap`);
      assert.equal('stroke-linejoin' in attrs, false, `<${name}> repeats stroke-linejoin`);
      assert.notEqual(attrs['font-family'], 'var(--font-sans)', `<${name}> repeats the sans family`);
      assert.ok(!('font-family' in attrs) || attrs['font-family'] === 'var(--font-mono)', `<${name}> font-family ${attrs['font-family']}`);
      assert.notEqual(attrs.fill, 'var(--text)', `<${name}> repeats the root fill`);
      assert.notEqual(attrs['stroke-width'], '2', `<${name}> repeats the root stroke width`);
    }
  });

  test('every drawn element is a child of the root group, after the title', async () => {
    const { svg } = await flat(crowded());
    assert.match(svg, /^<svg\b[^>]*><title>[^<]*<\/title>\s*<g\b[^>]*>[\s\S]*<\/g>\s*<\/svg>\s*$/);
  });
});

describe('X3 root element and forbidden constructs', () => {
  const sample = () => sceneWith([
    box('r', { x: 100, y: 50, width: 200, height: 100, link: 'javascript:alert(1)' }),
    words('t', 'label', { x: 120, y: 70 }),
  ], { name: 'My board' });

  test('the root has xmlns, an integer viewBox, matching width and height, and role="img"', async () => {
    const { svg } = await flat(sceneWith([box('r', { x: 100, y: 50, width: 200, height: 100 })], { name: 'B' }));
    assert.ok(svg.startsWith('<svg '), svg.slice(0, 40));
    const { attrs } = rootOf(svg);
    assert.equal(attrs.xmlns, 'http://www.w3.org/2000/svg');
    assert.equal(attrs.role, 'img');
    assert.match(attrs.viewBox, /^-?\d+ -?\d+ \d+ \d+$/);
    assert.deepEqual(viewBoxOf(svg), { x: 84, y: 34, w: 232, h: 132 });
    assert.equal(attrs.width, '232');
    assert.equal(attrs.height, '132');
  });

  test('the title is the escaped appState name, first child of the root', async () => {
    const { svg } = await flat(sceneWith([box('r')], { name: 'Q&A <draft> "v2"' }));
    assert.equal(titleOf(svg), 'Q&A <draft> "v2"');
    assert.match(svg, /^<svg\b[^>]*><title>/);
    assert.equal((svg.match(/<title>/g) ?? []).length, 1);
  });

  test('the title option wins over the scene name', async () => {
    const { svg } = await flat(sceneWith([box('r')], { name: 'Scene name' }), { title: 'Forced title' });
    assert.equal(titleOf(svg), 'Forced title');
    assert.ok(!svg.includes('Scene name'));
  });

  test('a scene without a name is titled "Untitled board"', async () => {
    assert.equal(titleOf((await flat(sceneWith([box('r')], {}))).svg), 'Untitled board');
    assert.equal(titleOf((await flat({ elements: [box('r')] })).svg), 'Untitled board');
  });

  test('no style, class, id, script, image, foreignObject, link or event handler is written', async () => {
    const { svg } = await flat(sample());
    for (const { name, attrs } of tagsOf(svg)) {
      assert.ok(!['script', 'image', 'foreignObject', 'style', 'a', 'use'].includes(name), `<${name}>`);
      for (const key of Object.keys(attrs)) {
        assert.ok(!['style', 'class', 'id', 'href', 'xlink:href'].includes(key) && !key.startsWith('on'), `<${name} ${key}>`);
      }
    }
    assert.ok(!svg.includes('<!'), 'no comment, doctype or CDATA');
    assert.ok(!svg.includes('alert'), 'element links are not exported');
  });

  test('the output is plain text without a byte-order mark and without a processing instruction', async () => {
    const { svg } = await flat(sample());
    assert.ok(!svg.startsWith('﻿'));
    assert.ok(!svg.startsWith('<?xml'));
  });
});

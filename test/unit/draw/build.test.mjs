// The one place that builds an element: every field of each kind, for `pairsketch add` and the tools.

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import { addElement, measureText } from '../../../src/draw/build.mjs';
import { DrawRefusal } from '../../../src/draw/refusal.mjs';
import { lintScene } from '../../../src/scene/index.mjs';
import { idx, PACKAGE_ROOT, rect, textEl } from '../../fixtures/unit/builders.mjs';

/** The element without what is random or a date, each checked to be a number that fits. */
function settled({ seed, versionNonce, updated, ...rest }) {
  for (const value of [seed, versionNonce]) assert.ok(Number.isInteger(value) && value > 0 && value < 2 ** 31);
  assert.ok(Math.abs(Date.now() - updated) < 60_000);
  return rest;
}
const common = {
  angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null, version: 1, isDeleted: false, boundElements: null, link: null, locked: false,
};
const font = { fontSize: 20, fontFamily: 5, autoResize: true, lineHeight: 1.25 };
const refused = (elements, spec, wanted) => assert.throws(() => addElement(elements, spec), (error) => {
  assert.ok(error instanceof DrawRefusal, String(error));
  assert.deepEqual([error.field, error.message], wanted);
  return true;
});

describe('D10 one place builds an element', () => {
  test('every field of a labelled shape: larger than its label, bound on both sides', () => {
    const { elements, added } = addElement([], { kind: 'rectangle', id: 'box', x: 10, y: 20, label: 'An API gateway' });
    assert.deepEqual(added, ['box', 'box-label']);
    assert.deepEqual(elements.map(settled), [
      { ...common, id: 'box', type: 'rectangle', x: 10, y: 20, width: 204, height: 60, index: 'a0', roundness: { type: 3 }, boundElements: [{ id: 'box-label', type: 'text' }] },
      { ...common, ...font, id: 'box-label', type: 'text', x: 22, y: 38, width: 180, height: 25, index: 'a1', text: 'An API gateway', originalText: 'An API gateway', textAlign: 'center', verticalAlign: 'middle', containerId: 'box' },
    ]);
  });

  test('a diamond gives its label twice the room, an ellipse once; a size that is large enough is kept', () => {
    const sizes = (spec) => addElement([], spec).elements.map(({ width, height, x, y }) => [width, height, x, y]);
    assert.deepEqual(sizes({ kind: 'diamond', label: 'ABCDEFGHIJ' }), [[336, 98, 0, 0], [144, 25, 96, 37]]);
    assert.deepEqual(sizes({ kind: 'ellipse', label: 'ABCDEFGHIJ' }), [[168, 60, 0, 0], [144, 25, 12, 18]]);
    assert.deepEqual(sizes({ kind: 'ellipse', label: 'ABCDEFGHIJ', width: 400, height: 30 }), [[400, 49, 0, 0], [144, 25, 128, 12]]);
    assert.deepEqual(['rectangle', 'ellipse', 'diamond'].map((kind) => addElement([], { kind }).elements[0].roundness), [{ type: 3 }, null, { type: 2 }]);
  });

  test('every field of a free text, an image and an arrow', () => {
    const boxes = [rect('a', { index: idx(0), boundElements: [{ id: 'x', type: 'text' }] }), rect('b', { index: idx(1), x: 300 })];
    const text = addElement(boxes, { kind: 'text', text: 'Draft\nnote', x: -5, y: 2.5 });
    assert.equal(text.elements[0], boxes[0], 'the others are left alone');
    assert.deepEqual(settled(text.elements[2]), {
      ...common, ...font, id: 'text-draft-note', type: 'text', x: -5, y: 2.5, width: 64, height: 50, index: 'a2', text: 'Draft\nnote', originalText: 'Draft\nnote', textAlign: 'left', verticalAlign: 'top', containerId: null,
    });
    const image = addElement([], { kind: 'image', picture: { stem: 'Shot', width: 1200, height: 300 }, fileId: 'Shot.png', height: 30 });
    assert.deepEqual(settled(image.elements[0]), {
      ...common, id: 'image-shot', type: 'image', x: 0, y: 0, width: 120, height: 30, index: 'a0', strokeColor: 'transparent', fileId: 'Shot.png', status: 'saved', scale: [1, 1], crop: null,
    });
    const { elements, added } = addElement(boxes, { kind: 'arrow', from: 'a', to: 'b' });
    assert.deepEqual(added, ['arrow-a-b']);
    assert.deepEqual(settled(elements[2]), {
      ...common, id: 'arrow-a-b', type: 'arrow', x: 164, y: 30, width: 132, height: 0, index: 'a2', roundness: { type: 2 }, points: [[0, 0], [132, 0]], lastCommittedPoint: null, startBinding: { elementId: 'a', focus: 0, gap: 4 }, endBinding: { elementId: 'b', focus: 0, gap: 4 }, startArrowhead: null, endArrowhead: 'arrow', elbowed: false,
    });
    assert.deepEqual(elements.slice(0, 2).map(({ boundElements }) => boundElements), [[{ id: 'x', type: 'text' }, { id: 'arrow-a-b', type: 'arrow' }], [{ id: 'arrow-a-b', type: 'arrow' }]]);
  });

  test('an arrow ends on the border of each shape', () => {
    const start = (kind) => {
      const { elements: [from, to] } = addElement([rect('to', { x: 300, y: 300, width: 100, height: 100 })], { kind, id: 'from', x: 0, y: 0, width: 100, height: 100 });
      return addElement([from, to], { kind: 'arrow', from: 'from', to: 'to' }).elements[2];
    };
    const at = (kind) => [start(kind).x, start(kind).y];
    const gap = 4 / Math.SQRT2;
    const hundredth = (value) => Math.round(value * 100) / 100;
    assert.deepEqual(at('rectangle'), [hundredth(100 + gap), hundredth(100 + gap)]);
    assert.deepEqual(at('ellipse'), [hundredth(50 + 50 / Math.SQRT2 + gap), hundredth(50 + 50 / Math.SQRT2 + gap)]);
    assert.deepEqual(at('diamond'), [hundredth(75 + gap), hundredth(75 + gap)]);
  });

  test('the colours given are on the element, never on its label', () => {
    const colours = { stroke: '#e03131', background: '#ffc9c9' };
    const shape = addElement([], { kind: 'ellipse', label: 'x', ...colours }).elements;
    assert.deepEqual(shape.map(({ strokeColor, backgroundColor }) => [strokeColor, backgroundColor]), [['#e03131', '#ffc9c9'], ['#1e1e1e', 'transparent']]);
    assert.equal(addElement([], { kind: 'text', text: 'x', stroke: '#e03131' }).elements[0].strokeColor, '#e03131');
    assert.equal(addElement([rect('a'), rect('b', { x: 300, index: 'a1' })], { kind: 'arrow', from: 'a', to: 'b', stroke: '#e03131' }).elements[2].strokeColor, '#e03131');
  });

  test('without a position: right of what is live and no label, at the top edge; the key follows the greatest', () => {
    const board = [rect('low', { index: 'a5', y: 40 }), rect('high', { index: 'a2', x: 100, y: -7 }), rect('gone', { index: 'a3', x: 9000, y: -900, isDeleted: true }), textEl('label', 'x', { index: 'a4', x: 5000, container: 'low' })];
    const { x, y, index } = addElement(board, { kind: 'rectangle' }).elements[4];
    assert.deepEqual([x, y, index], [320, -7, 'a6']);
    assert.equal(addElement([...board, rect('odd', { index: 'zz!' })], { kind: 'rectangle' }).elements[5].index, 'a6', 'a key that is not one does not count');
  });

  test('ids: made from what is written, never one that is taken, a deleted one included', () => {
    const board = [rect('rect-api', { index: idx(0), isDeleted: true }), rect('rect-api-2-label', { index: idx(1) })];
    assert.deepEqual(addElement(board, { kind: 'rectangle', label: 'API' }).added, ['rect-api-2', 'rect-api-2-label-2']);
    assert.deepEqual(addElement(board, { kind: 'ellipse' }).added, ['ellipse-shape']);
    assert.deepEqual(addElement(board, { kind: 'text', text: '!!' }).added, ['text-note']);
    refused(board, { kind: 'text', id: 'rect-api', text: 'x' }, [undefined, 'id "rect-api" already exists']);
    refused(board, { kind: 'rectangle', id: 'rect-api-2', label: 'x' }, [undefined, 'id "rect-api-2-label" already exists']);
  });

  test('an arrow that cannot be drawn is refused, with the end that is wrong', () => {
    const board = [rect('a', { index: idx(0) }), rect('over', { index: idx(1), width: 200, height: 90 }), rect('gone', { index: idx(2), isDeleted: true }), textEl('label', 'x', { index: idx(3), container: 'a' }), rect('free', { index: idx(4), type: 'freedraw', x: 900 }), rect('flat', { index: idx(5), x: 900, height: 0 }), rect('close', { index: idx(6), x: 165 })];
    const arrow = (from, to) => ({ kind: 'arrow', from, to });
    refused(board, arrow('nope', 'a'), ['from', 'no element with id "nope"']);
    refused(board, arrow('a', 'gone'), ['to', 'no element with id "gone"']);
    for (const id of ['label', 'free', 'flat']) refused(board, arrow('a', id), ['to', `element "${id}" cannot carry an arrow`]);
    refused(board, arrow('a', 'a'), [undefined, '"from" and "to" are the same element']);
    refused([board[0], rect('same', { index: idx(1), type: 'ellipse' })], arrow('a', 'same'), [undefined, 'the two elements have the same centre']);
    refused(board, arrow('a', 'close'), [undefined, 'the two elements are too close or overlap; move them apart first']);
  });

  test('a text is measured line by line, a wide character counts as one em, with the font it has', () => {
    assert.deepEqual(measureText('ABCDE'), { width: 72, height: 25 });
    assert.deepEqual(measureText('AbCDE'), { width: 64, height: 25 });
    assert.deepEqual(measureText('ab\nabcde\n'), { width: 64, height: 75 });
    assert.deepEqual(measureText('図a'), { width: 33, height: 25 });
    assert.deepEqual(measureText('ABCDE', { fontSize: 40, lineHeight: 1.5 }), { width: 144, height: 60 });
    for (const font of [{ fontSize: 'big', lineHeight: -1 }, { fontSize: 0, lineHeight: 0 }, { fontSize: -20, lineHeight: null }]) assert.deepEqual(measureText('ABCDE', font), { width: 72, height: 25 }, 'an odd font counts as the usual one');
  });

  test('everything that it builds passes the lint, on a board whose keys are in no order too', () => {
    let board = [rect('a', { index: 'a7' }), rect('b', { index: 'a3', x: 400 })];
    const before = lintScene({ elements: board }).length;
    for (const spec of [{ kind: 'rectangle', label: 'One' }, { kind: 'diamond', label: 'TWO' }, { kind: 'ellipse' }, { kind: 'text', text: 'Three' }, { kind: 'arrow', from: 'a', to: 'b' }]) board = addElement(board, spec).elements;
    assert.equal(lintScene({ elements: board }).length, before);
  });

  test('no other source makes an element, and the drawing code never touches the disk', async () => {
    const root = path.join(PACKAGE_ROOT, 'src');
    const sources = (await readdir(root, { recursive: true })).filter((name) => name.endsWith('.mjs'));
    const having = async (pattern) => (await Promise.all(sources.map(async (name) => (pattern.test(await readFile(path.join(root, name), 'utf8')) ? [name] : [])))).flat().sort();
    assert.deepEqual(await having(/\bseed:/), ['draw/build.mjs']);
    assert.deepEqual((await having(/node:fs|server\/files/)).filter((name) => name.startsWith('draw/')), []);
    assert.deepEqual(await having(/\baddElement\(/), ['cli/commands/add.mjs', 'draw/build.mjs', 'mcp/draw.mjs']);
  });
});

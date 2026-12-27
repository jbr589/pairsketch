// Changing an element, what follows it, erasing, and what is told of the frames.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { addElement } from '../../../src/draw/build.mjs';
import { changeElement, followWithArrows } from '../../../src/draw/change.mjs';
import { eraseElements } from '../../../src/draw/erase.mjs';
import { besideFrames } from '../../../src/draw/frames.mjs';
import { DrawRefusal } from '../../../src/draw/refusal.mjs';
import { lintScene } from '../../../src/scene/index.mjs';
import { clone, findEl, idsOf, idx, rect, textEl } from '../../fixtures/unit/builders.mjs';

const draw = (...specs) => specs.reduce((elements, spec) => addElement(elements, spec).elements, []);
const box = ({ x, y, width, height }) => [x, y, width, height];
const refused = (work, pattern, advice) => assert.throws(work, (error) => {
  assert.ok(error instanceof DrawRefusal, String(error.stack));
  assert.match(error.message, pattern);
  if (advice !== undefined) assert.equal(error.advice, advice);
  return true;
});
/** Runs a change that must leave its input alone, and add no error to the lint. */
function pure(before, work) {
  const copy = clone(before);
  const result = work(before);
  assert.deepEqual(before, copy, 'the given list is left alone');
  const errors = (elements) => lintScene({ elements }).filter(({ severity }) => severity === 'error').length;
  assert.ok(errors(result.elements ?? result) <= errors(before), 'no new error');
  return result;
}
const change = (elements, id, values) => pure(elements, () => changeElement(elements, id, values));
const erase = (elements, ...ids) => pure(elements, () => eraseElements(elements, ids));
/** Changes, then lets the arrows follow. */
const move = (elements, ...changes) => pure(elements, () => followWithArrows(elements, changes.reduce((list, [id, values]) => changeElement(list, id, values), elements)));

describe('D3 the values that each type takes', () => {
  const SHAPE = ['x', 'y', 'width', 'height', 'label', 'stroke', 'background'];
  const table = {
    rectangle: SHAPE, ellipse: SHAPE, diamond: SHAPE,
    text: ['x', 'y', 'text', 'stroke'],
    image: ['x', 'y', 'width', 'height'],
    freedraw: ['x', 'y', 'stroke'],
    arrow: ['stroke'], line: ['stroke'],
    frame: [], magicframe: [], embeddable: [], iframe: [], selection: [], hexagon: [],
  };
  const values = { x: 7, y: 8, width: 90, height: 91, label: 'L', text: 'T', stroke: '#111111', background: '#222222' };
  const fields = { x: 'x', y: 'y', width: 'width', height: 'height', text: 'text', stroke: 'strokeColor', background: 'backgroundColor' };
  const element = (type) => (type === 'text' ? textEl('it', 'old', { index: idx(0), angle: 0 }) : rect('it', { type, index: idx(0), ...(['arrow', 'line', 'freedraw'].includes(type) ? { points: [[0, 0], [160, 60]] } : {}) }));

  for (const [type, takes] of Object.entries(table)) {
    test(`${type}: ${takes.join(', ') || 'none'}`, () => {
      const board = [element(type)];
      for (const [name, value] of Object.entries(values)) {
        if (takes.includes(name)) {
          const after = change(board, 'it', { [name]: value });
          if (name === 'label') assert.equal(after[1].text, 'L');
          else assert.equal(after[0][fields[name]], value, name);
        } else if (takes.length === 0) {
          refused(() => changeElement(board, 'it', { [name]: value }), new RegExp(`^an element of the type "${type}" takes no value here$`));
        } else {
          refused(() => changeElement(board, 'it', { stroke: '#111111', x: undefined, [name]: value }), new RegExp(`^an element of the type "${type}" does not take .*"${name}"`), `give only ${takes.map((take) => `"${take}"`).join(', ')}`);
        }
      }
    });
  }

  test('a label takes its text and its colour; one whose shape is gone is a free text', () => {
    const board = draw({ kind: 'rectangle', id: 'a', label: 'Old' });
    refused(() => changeElement(board, 'a-label', { x: 4, text: 'New' }), /^the label of another element does not take "x"$/, 'give only "text", "stroke"');
    assert.equal(findEl(change(board, 'a-label', { stroke: '#e03131' }), 'a-label').strokeColor, '#e03131');
    for (const orphan of [[board[1]], [{ ...board[0], isDeleted: true }, board[1]]]) assert.equal(findEl(changeElement(orphan, 'a-label', { x: 4 }), 'a-label').x, 4);
  });

  test('no value, an id that is not there, a deleted one', () => {
    const board = [rect('a', { index: idx(0) }), rect('gone', { index: idx(1), isDeleted: true })];
    refused(() => changeElement(board, 'a', {}), /^there is no value to change$/);
    refused(() => changeElement(board, 'a', { x: undefined }), /^there is no value to change$/);
    for (const id of ['gone', 'nope']) refused(() => changeElement(board, id, { x: 1 }), /^the board has no live element with this id$/, 'take the ids from read_board');
  });

  test('only what was asked changes, several values at once included', () => {
    const board = [rect('a', { index: idx(0), frameId: 'f', customData: { k: 1 }, version: 7 }), rect('b', { index: idx(1) })];
    const after = change(board, 'a', { x: 1, background: 'transparent', stroke: '#111111' });
    assert.deepEqual(after[0], { ...board[0], x: 1, backgroundColor: 'transparent', strokeColor: '#111111' });
    assert.equal(after[1], board[1]);
  });

  test('a position that is not a number in the file is refused when it is needed, and only then', () => {
    const board = [rect('a', { index: idx(0), x: null }), textEl('l', 'x', { container: 'b', y: 'low' }), rect('b', { index: idx(2) })];
    refused(() => changeElement(board, 'a', { y: 3 }), /^the position or the size of the element is not a number in the file$/);
    refused(() => changeElement(board, 'b', { y: 3 }), /^the position or the size of its label is not a number/);
    assert.equal(changeElement(board, 'a', { stroke: '#111111' })[0].strokeColor, '#111111');
    assert.equal(changeElement(board, 'a', { background: '#111111' })[0].backgroundColor, '#111111');
    assert.equal(findEl(changeElement(board, 'b', { label: 'y' }), 'l').y, 18);
    assert.equal(findEl(changeElement(board, 'b', { background: '#111111' }), 'l').y, 'low', 'a colour moves nothing');
    const wide = board.map((element) => (element.id === 'l' ? { ...element, y: 0, width: 'wide' } : element));
    refused(() => changeElement(wide, 'b', { width: 300 }), /^the position or the size of its label is not a number/);
    for (const type of ['image', 'text', 'freedraw']) refused(() => changeElement([textEl('t', 'x', { type, x: null })], 't', { y: 3 }), /^the position or the size of the element is not a number/);
  });
});

describe('D3 a shape and its label', () => {
  const labelled = () => draw({ kind: 'rectangle', id: 'a', x: 0, y: 0, label: 'API' });

  test('a label follows its shape, by the same distance', () => {
    const board = labelled();
    board[1] = { ...board[1], x: 50.5, y: 3 };
    const [shape, label] = change(board, 'a', { x: 30.25, y: -10 });
    assert.deepEqual([box(shape), box(label)], [[30.25, -10, 160, 60], [80.75, -7, 44, 25]]);
  });

  test('it stays centred when the size changes, or both at once', () => {
    assert.deepEqual(change(labelled(), 'a', { width: 300 }).map(box), [[0, 0, 300, 60], [128, 18, 44, 25]]);
    assert.deepEqual(change(labelled(), 'a', { x: 100, height: 101 }).map(box), [[100, 0, 160, 101], [158, 38, 44, 25]]);
  });

  test('a shape is never smaller than its label needs, whether the size or the label changes, and else keeps its size', () => {
    const shape = (type, values, board = draw({ kind: type, id: 'a', x: 0, y: 0, label: 'API' })) => box(change(board, 'a', values)[0]).slice(2);
    assert.deepEqual(shape('rectangle', { width: 10, height: 10 }), [68, 49]);
    assert.deepEqual(shape('rectangle', { width: 10 }), [68, 60]);
    assert.deepEqual(shape('ellipse', { width: 70, height: 10 }), [70, 49]);
    assert.deepEqual(shape('diamond', { width: 10, height: 10 }), [136, 98]);
    assert.deepEqual(shape('rectangle', { label: 'A label much longer' }), [268, 60]);
    assert.deepEqual(shape('rectangle', { label: 'one\ntwo\nthree' }), [160, 99]);
    assert.deepEqual(shape('rectangle', { label: 'x' }), [160, 60], 'it never shrinks by itself');
    assert.deepEqual(shape('rectangle', { label: 'A label much longer', width: 500 }), [500, 60]);
    assert.deepEqual(shape('rectangle', { label: 'A label much longer', width: 100 }), [268, 60]);
    // The human made it smaller than that: moving or colouring it does not make it grow.
    const tight = labelled();
    tight[0] = { ...tight[0], width: 40 };
    assert.deepEqual(shape('rectangle', { x: 9, stroke: '#111111' }, tight), [40, 60]);
  });

  test('the text of a label, by the shape or by the label: both fields, measured with its own font, centred', () => {
    const human = labelled();
    human[1] = { ...human[1], text: 'API\nold', originalText: 'API old', fontSize: 40, lineHeight: 1.5, width: 90, height: 120, fontFamily: 2 };
    for (const [id, values] of [['a', { label: 'NEW\nONE' }], ['a-label', { text: 'NEW\nONE' }]]) {
      const [shape, label] = change(human, id, values);
      assert.deepEqual([label.text, label.originalText, label.fontSize, label.fontFamily], ['NEW\nONE', 'NEW\nONE', 40, 2]);
      assert.deepEqual([box(shape), box(label)], [[0, 0, 160, 144], [37, 12, 87, 120]], id);
    }
    const [shape] = change(human, 'a', { height: 20 });
    assert.equal(shape.height, 144, 'the size is judged on its lines and its font too');
  });

  test('a label is added to a shape without one: bound on both sides, right above it, in its frame, its group and its angle', () => {
    const board = [rect('a', { index: 'a1', frameId: 'f', groupIds: ['g'], angle: 1, boundElements: [{ id: 'arr', type: 'arrow' }], width: 20 }), rect('over', { index: 'a2' }), rect('a-label', { index: 'a3', isDeleted: true }), rect('arr', { index: 'a4', type: 'arrow', points: [[0, 0], [160, 60]] })];
    const after = change(board, 'a', { label: 'NEW', x: 100 });
    assert.deepEqual(idsOf(after), ['a', 'a-label-2', 'over', 'a-label', 'arr']);
    const [shape, label] = after;
    assert.deepEqual(shape.boundElements, [{ id: 'arr', type: 'arrow' }, { id: 'a-label-2', type: 'text' }]);
    assert.deepEqual([label.containerId, label.frameId, label.groupIds, label.angle, label.text], ['a', 'f', ['g'], 1, 'NEW']);
    assert.ok(label.index > 'a1' && label.index < 'a2');
    assert.deepEqual([box(shape), box(label)], [[100, 0, 68, 60], [112, 18, 44, 25]]);
  });

  test('a new label goes on top of all when the keys leave no place above its shape', () => {
    const last = (...keys) => idsOf(change(keys.map((index, n) => rect(`e${n}`, { index })), 'e0', { label: 'x' }));
    assert.deepEqual(last('a1'), ['e0', 'e0-label']);
    assert.deepEqual(last('a1', 'a3'), ['e0', 'e0-label', 'e1']);
    assert.deepEqual(last('a1', 'a1'), ['e0', 'e1', 'e0-label']);
    assert.deepEqual(last('a2', 'a1'), ['e0', 'e1', 'e0-label']);
    assert.deepEqual(last(null, 'a1'), ['e0', 'e1', 'e0-label']);
    assert.deepEqual(last('!', 'a1'), ['e0', 'e1', 'e0-label']);
    assert.deepEqual(last('a1', null), ['e0', 'e1', 'e0-label']);
    assert.deepEqual(last('a0', 'a2', 'a1'), ['e0', 'e1', 'e2', 'e0-label'], 'the key between the two is taken further on');
  });

  test('an empty label erases it, and the shape keeps its size and its other bindings', () => {
    const board = draw({ kind: 'rectangle', id: 'a', x: 0, y: 0, label: 'A label much longer' }, { kind: 'rectangle', id: 'b', x: 600 }, { kind: 'arrow', id: 'arr', from: 'a', to: 'b' });
    const after = change(board, 'a', { label: '', x: 10 });
    assert.deepEqual([box(after[0]), after[0].boundElements, after[1].isDeleted], [[10, 0, 268, 60], [{ id: 'arr', type: 'arrow' }], true]);
    assert.deepEqual(change(after, 'a', { label: '' }), after, 'there is none any more');
    assert.deepEqual(idsOf(change(after, 'a', { label: 'again' })), ['a', 'a-label-2', 'a-label', 'b', 'arr']);
  });
});

describe('D3 a shape that the human and the agent labelled at once', () => {
  /** Two live labels, `lone` before `known` in the list; the shape lists only `known`, unless told otherwise. */
  const twice = (bounds = ['known'], type = 'rectangle') => [
    rect('s', { type, index: idx(0), boundElements: [{ id: 'arr', type: 'arrow' }, ...bounds.map((id) => ({ id, type: 'text' }))] }),
    textEl('lone', 'agent', { index: idx(1), container: 's', x: 48, y: 18, width: 65, height: 25 }),
    textEl('known', 'human text', { index: idx(2), container: 's', x: 44, y: 5, width: 72, height: 50, fontSize: 40 }),
    rect('arr', { type: 'arrow', index: idx(3), points: [[0, 0], [160, 60]] }),
  ];
  const texts = (elements) => ['lone', 'known'].map((id) => { const { text, originalText, isDeleted } = findEl(elements, id); return [text, originalText, isDeleted]; });
  const middle = ({ x, y, width, height }) => [x + width / 2, y + height / 2];
  /** Each label is around the middle of the shape, to the rounding of its position. */
  const centred = (elements) => {
    const [x, y] = middle(elements[0]);
    for (const id of ['lone', 'known']) {
      const [labelX, labelY] = middle(findEl(elements, id));
      assert.ok(Math.abs(labelX - x) <= 0.5 && Math.abs(labelY - y) <= 0.5, `${id} at ${labelX},${labelY} in a shape around ${x},${y}`);
    }
  };

  test('the id of a label changes that text and no other, whichever the shape lists, and both stay centred', () => {
    for (const bounds of [['known'], ['lone'], []]) {
      const lone = change(twice(bounds), 'lone', { text: 'NEW and much, much longer', stroke: '#e03131' });
      assert.deepEqual(texts(lone), [['NEW and much, much longer', 'NEW and much, much longer', false], ['human text', 'human text', false]]);
      assert.deepEqual([findEl(lone, 'lone').strokeColor, findEl(lone, 'known').strokeColor], ['#e03131', undefined]);
      centred(lone);
      const known = change(twice(bounds), 'known', { text: 'NEW and longer' });
      assert.deepEqual(texts(known), [['agent', 'agent', false], ['NEW and longer', 'NEW and longer', false]]);
      centred(known);
    }
    assert.deepEqual(texts(change(twice(), 'lone', { text: '' })), [['agent', 'agent', true], ['human text', 'human text', false]]);
  });

  test('a label given on the shape is the one that the shape lists, in its order, else the first; the other keeps its text', () => {
    const [agent, human, fresh] = ['agent', 'human text', 'NEW'].map((text) => [text, text, false]);
    for (const [bounds, wanted] of [[['known'], [agent, fresh]], [['lone'], [fresh, human]], [['known', 'lone'], [agent, fresh]], [['gone', 'known'], [agent, fresh]], [[], [fresh, human]]]) {
      const after = changeElement(twice(bounds), 's', { label: 'NEW' });
      assert.deepEqual(texts(after), wanted, String(bounds));
      centred(after);
    }
    assert.deepEqual(texts(changeElement([{ ...twice()[0], boundElements: null }, ...twice().slice(1)], 's', { label: 'NEW' })), [fresh, human]);
  });

  test('both follow the shape when it moves, by the same distance', () => {
    const after = change(twice(), 's', { x: 30.25, y: -10 });
    assert.deepEqual(after.slice(0, 3).map(box), [[30.25, -10, 160, 60], [78.25, 8, 65, 25], [74.25, -5, 72, 50]]);
  });

  test('both stay centred when its size changes, and it is never smaller than either needs', () => {
    assert.deepEqual(change(twice(), 's', { x: 100, width: 500, height: 200 }).slice(0, 3).map(box), [[100, 0, 500, 200], [318, 88, 65, 25], [314, 75, 72, 50]]);
    const size = (elements, id, values) => { const after = change(elements, id, values); centred(after); return box(after[0]).slice(2); };
    const needs = (type, text, fontSize) => { const [shape] = change([twice([], type)[0], textEl('l', text, { index: idx(1), container: 's', fontSize })], 's', { width: 1, height: 1 }); return box(shape).slice(2); };
    for (const type of ['rectangle', 'diamond']) {
      const long = 'agent, with a text that needs more room than the other';
      const board = twice(['known'], type);
      board[1] = { ...board[1], text: long };
      const [wide, high] = [needs(type, long, 20), needs(type, 'human text', 40)];
      assert.ok(wide[0] > high[0] && wide[1] < high[1], 'one needs the width, the other the height');
      assert.deepEqual(size(board, 's', { width: 1, height: 1 }), [wide[0], high[1]]);
      assert.deepEqual(size(twice(['known'], type).map((element) => (element.id === 's' ? { ...element, width: 1, height: 1 } : element)), 'lone', { text: long }), [wide[0], high[1]]);
    }
  });

  test('an empty label leaves it without a live one, and with its other bindings', () => {
    for (const bounds of [['known'], ['lone', 'known'], []]) {
      const after = change(twice(bounds), 's', { label: '', x: 10 });
      assert.deepEqual(texts(after), [['agent', 'agent', true], ['human text', 'human text', true]]);
      assert.deepEqual([box(after[0]), after[0].boundElements], [[10, 0, 160, 60], [{ id: 'arr', type: 'arrow' }]]);
    }
  });

  test('either label without a usable place refuses the move that needs it', () => {
    for (const at of [1, 2]) {
      const board = twice();
      board[at] = { ...board[at], x: null };
      refused(() => changeElement(board, 's', { x: 3 }), /^the position or the size of its label is not a number/);
      centred(changeElement(board, 's', { width: 300 }));
    }
  });

  test('erasing takes both with the shape, and one alone leaves the other', () => {
    assert.deepEqual(erase(twice(), 's').erased, ['s', 'lone', 'known']);
    const { elements, erased } = erase(twice(), 'known');
    assert.deepEqual([erased, texts(elements).map(([, , gone]) => gone)], [['known'], [false, true]]);
  });

  test('both labels of an arrow go with its middle', () => {
    const board = draw({ kind: 'rectangle', id: 'a', x: 0, y: 0 }, { kind: 'rectangle', id: 'b', x: 300, y: 0 }, { kind: 'arrow', id: 'ab', from: 'a', to: 'b' });
    const labels = ['one', 'two'].map((id, n) => textEl(id, id, { index: idx(8 + n), container: 'ab', x: 210 + n, y: 18, width: 40, height: 25 }));
    const { elements } = move([...board, ...labels], ['a', { y: 100 }], ['b', { y: 100 }]);
    assert.deepEqual(['one', 'two'].map((id) => box(findEl(elements, id))), [[210, 118, 40, 25], [211, 118, 40, 25]]);
  });
});

describe('D3 the other types', () => {
  test('a free text is measured again with its own font', () => {
    const [text] = change([textEl('t', 'old', { index: idx(0), fontSize: 10, lineHeight: 2, x: 5 })], 't', { text: 'ab\ncde' });
    assert.deepEqual([text.text, text.originalText, box(text)], ['ab\ncde', 'ab\ncde', [5, 0, 20, 40]]);
  });

  test('one side of an image keeps its ratio, both are taken as they are', () => {
    const board = [rect('i', { type: 'image', index: idx(0), width: 200, height: 50 })];
    const size = (values) => box(change(board, 'i', values)[0]);
    assert.deepEqual(size({ width: 100 }), [0, 0, 100, 25]);
    assert.deepEqual(size({ height: 100 }), [0, 0, 400, 100]);
    assert.deepEqual(size({ width: 10, height: 100, x: 3 }), [3, 0, 10, 100]);
    assert.deepEqual(size({ y: 3 }), [0, 3, 200, 50]);
    const flat = [{ ...board[0], height: 0 }];
    refused(() => changeElement(flat, 'i', { width: 10 }), /no ratio to keep$/, 'give both "width" and "height"');
    assert.deepEqual(box(changeElement(flat, 'i', { width: 10, height: 20 })[0]), [0, 0, 10, 20]);
  });

  test('the label of an arrow keeps its middle, and the arrow is left alone', () => {
    const arrow = rect('arr', { type: 'arrow', index: idx(0), points: [[0, 0], [160, 60]], boundElements: [{ id: 'l', type: 'text' }] });
    const board = [arrow, textEl('l', 'ab', { index: idx(1), container: 'arr', x: 60, y: 20, width: 40, height: 20 })];
    const after = change(board, 'l', { text: 'ABCDE' });
    assert.equal(after[0], arrow);
    assert.deepEqual([box(after[1]), after[1].originalText], [[44, 18, 72, 25], 'ABCDE']);
  });
});

describe('D4 the arrows follow', () => {
  const pair = () => draw({ kind: 'rectangle', id: 'a', x: 0, y: 0 }, { kind: 'rectangle', id: 'b', x: 300, y: 0 }, { kind: 'arrow', id: 'arr', from: 'a', to: 'b' });
  const ends = ({ x, y, points }) => [[x, y], [x + points.at(-1)[0], y + points.at(-1)[1]]];
  /** `pair` with other fields on its arrow. */
  const withArrow = (fields) => pair().map((element) => (element.id === 'arr' ? { ...element, ...fields } : element));

  test('a straight arrow bound at both ends is drawn again between its shapes, as `add` draws it', () => {
    // The human drew it off centre.
    const board = withArrow({ y: 10, points: [[0, 0], [132, 11]], height: 11, startBinding: { elementId: 'a', focus: 0.4, gap: 9 }, strokeColor: '#e03131' });
    const { elements, followed, left } = move(board, ['b', { x: 0, y: 300, width: 160, height: 100 }]);
    assert.deepEqual([followed, left], [['arr'], []]);
    const arrow = findEl(elements, 'arr');
    const { x, y, width, height, points } = addElement(elements.slice(0, 2), { kind: 'arrow', from: 'a', to: 'b' }).elements[2];
    assert.deepEqual([arrow.x, arrow.y, arrow.width, arrow.height, arrow.points], [x, y, width, height, points]);
    assert.deepEqual([box(arrow), arrow.startBinding, arrow.strokeColor], [[80, 64, 0, 232], { elementId: 'a', focus: 0, gap: 4 }, '#e03131']);
  });

  test('also when both move, when a label makes its shape larger, and once when several changes touch it', () => {
    const both = move(pair(), ['a', { y: 100 }], ['b', { y: 200 }], ['b', { y: 100 }]);
    assert.deepEqual([both.followed, ends(findEl(both.elements, 'arr'))], [['arr'], [[164, 130], [296, 130]]]);
    const grown = move(pair(), ['a', { label: 'A label much longer' }]);
    assert.deepEqual(ends(findEl(grown.elements, 'arr')), [[272, 30], [296, 30]]);
  });

  test('what does not move leaves the arrows alone', () => {
    const board = withArrow({ y: 10 });
    for (const values of [{ stroke: '#111111' }, { x: 300 }, { label: 'x' }]) {
      const { elements, followed, left } = move(board, ['b', values]);
      assert.deepEqual([findEl(elements, 'arr'), followed, left], [findEl(board, 'arr'), [], []]);
    }
    const elsewhere = move([...board, rect('c', { index: 'a9' })], ['c', { x: 50 }]);
    assert.deepEqual([findEl(elsewhere.elements, 'arr'), elsewhere.followed], [findEl(board, 'arr'), []]);
  });

  test('another arrow has only its bound end moved: with corners, or free at one end', () => {
    const corners = withArrow({ x: 160.5, y: 31, points: [[0, 0], [50, 80], [139.5, 0]], width: 139.5, height: 80 });
    const start = findEl(move(corners, ['a', { x: 10, y: 5 }]).elements, 'arr');
    assert.deepEqual([start.x, start.y, start.points, start.width, start.height], [170.5, 36, [[0, 0], [40, 75], [129.5, -5]], 129.5, 80]);
    const end = findEl(move(corners, ['b', { x: 310, y: -5 }]).elements, 'arr');
    assert.deepEqual([end.x, end.y, end.points, end.width, end.height], [160.5, 31, [[0, 0], [50, 80], [149.5, -5]], 149.5, 85]);
    for (const [free, moved, wanted] of [['endBinding', 'a', [[174, 30], [296, 30]]], ['startBinding', 'b', [[164, 30], [306, 30]]]]) {
      const board = withArrow({ [free]: null });
      const x = moved === 'a' ? 10 : 310;
      assert.deepEqual(ends(findEl(move(board, [moved, { x }]).elements, 'arr')), wanted, free);
    }
    // The element at the other end was erased by hand: that end is free.
    const lost = pair().map((element) => (element.id === 'b' ? { ...element, isDeleted: true } : element));
    assert.deepEqual(ends(findEl(followWithArrows(lost, changeElement(lost, 'a', { y: 10 })).elements, 'arr')), [[164, 40], [296, 30]]);
  });

  test('a bound end keeps its place on a shape whose size changes', () => {
    const board = withArrow({ startBinding: null, x: 0, y: 200, points: [[0, 0], [340, -136]], width: 340, height: 136 });
    const { elements } = move(board, ['b', { width: 320, height: 120 }]);
    assert.deepEqual(ends(findEl(elements, 'arr')), [[0, 200], [380, 124]], 'a quarter of the width, 4 below the lower edge');
  });

  test('an end past the left or the upper edge keeps its distance to it, whatever the size', () => {
    const board = withArrow({ endBinding: null, startBinding: { elementId: 'b', focus: 0, gap: 4 }, x: 290, y: -8, points: [[0, 0], [-90, -92]], width: 90, height: 92 });
    assert.deepEqual(ends(findEl(move(board, ['b', { width: 320, height: 120 }]).elements, 'arr')), [[290, -8], [200, -100]]);
  });

  test('the end that stays may be at an element whose position is not a number', () => {
    const board = withArrow({ points: [[0, 0], [50, 80], [132, 0]] }).map((element) => (element.id === 'a' ? { ...element, x: undefined } : element));
    const { elements, followed } = followWithArrows(board, changeElement(board, 'b', { x: 310 }));
    assert.deepEqual([followed, ends(findEl(elements, 'arr'))], [['arr'], [[164, 30], [306, 30]]]);
  });

  test('an arrow from a shape to itself goes with it', () => {
    const loop = { elementId: 'a', focus: 0, gap: 4 };
    const board = withArrow({ startBinding: loop, endBinding: loop, x: 164, y: 10, points: [[0, 0], [40, 20], [0, 40]], width: 40, height: 40 });
    const arrow = findEl(move(board, ['a', { x: 7, y: 9 }]).elements, 'arr');
    assert.deepEqual([box(arrow), arrow.points], [[171, 19, 40, 40], [[0, 0], [40, 20], [0, 40]]]);
    const straight = board.map((element) => (element.id === 'arr' ? { ...element, points: [[0, 0], [0, 40]], width: 0 } : element));
    assert.deepEqual(box(findEl(move(straight, ['a', { x: 7, y: 9 }]).elements, 'arr')), [171, 19, 0, 40]);
  });

  test('one with corners goes whole when both its shapes go the same way, else its corners stay', () => {
    const board = withArrow({ points: [[0, 0], [50, 80], [132, 0]], height: 80 });
    const points = (...changes) => { const { x, y, points: list } = findEl(move(board, ...changes).elements, 'arr'); return list.map(([dx, dy]) => [x + dx, y + dy]); };
    assert.deepEqual(points(['a', { x: 10, y: 5 }], ['b', { x: 310, y: 5 }]), [[174, 35], [224, 115], [306, 35]]);
    assert.deepEqual(points(['a', { x: 10, y: 5 }], ['b', { x: 310, y: 6 }]), [[174, 35], [214, 110], [306, 36]]);
    assert.deepEqual(points(['a', { x: 10, y: 5 }], ['b', { x: 311, y: 5 }]), [[174, 35], [214, 110], [307, 35]]);
  });

  test('its label goes with its middle', () => {
    const label = textEl('l', 'x', { index: 'a8', container: 'arr', x: 220, y: 18, width: 20, height: 24 });
    const { elements } = move([...withArrow({ boundElements: [{ id: 'l', type: 'text' }] }), label], ['b', { y: 100 }]);
    const arrow = findEl(elements, 'arr');
    const [[fromX, fromY], [toX, toY]] = ends(arrow);
    const [x, y] = box(findEl(elements, 'l'));
    assert.deepEqual([x, y], [220 + (fromX + toX) / 2 - 230, 18 + (fromY + toY) / 2 - 30].map((value) => Math.round(value * 100) / 100));
    assert.notEqual(y, 18);
    const odd = [...withArrow({}), { ...label, x: null }];
    assert.equal(findEl(followWithArrows(odd, changeElement(odd, 'b', { y: 100 })).elements, 'l').x, null, 'one without a position is left alone');
  });

  test('one that cannot follow stays as it is, and is named: elbowed, turned, shapes too close, points that are not numbers', () => {
    const stays = (board, values = { x: 320 }) => {
      const { elements, followed, left } = followWithArrows(board, changeElement(board, 'b', values));
      assert.deepEqual([findEl(elements, 'arr'), followed, left], [findEl(board, 'arr'), [], ['arr']]);
    };
    stays(withArrow({ elbowed: true }));
    stays(withArrow({ angle: 1, startBinding: null }));
    stays(pair(), { x: 165 });
    stays(pair(), { x: 0 });
    stays(withArrow({ points: [[0, 0], [null, 1]] }));
    stays(withArrow({ points: [[0, 0]] }));
    stays(withArrow({ points: 'x' }));
    stays(withArrow({ x: null }));
    stays(withArrow({ startBinding: null, points: [[0, 0], [-20, 0]] }), { x: 320 });
    stays(pair().map((element) => (element.id === 'a' ? { ...element, width: 0 } : element)));
    assert.equal(findEl(move(withArrow({ angle: 1 }), ['b', { x: 320 }]).elements, 'arr').angle, 0, 'one that is drawn again is straight');
  });

  test('a deleted arrow, and a line, are left alone', () => {
    for (const fields of [{ isDeleted: true }, { type: 'line' }]) {
      const board = withArrow(fields);
      const { elements, followed, left } = followWithArrows(board, changeElement(board, 'b', { x: 900 }));
      assert.deepEqual([findEl(elements, 'arr'), followed, left], [findEl(board, 'arr'), [], []]);
    }
  });
});

describe('D4 what is told of the frames', () => {
  const frame = (id, over) => rect(id, { type: 'frame', width: 300, height: 200, ...over });
  const lies = (over, frames = [frame('f')]) => besideFrames([...frames, rect('it', { width: 100, height: 50, ...over })], ['it']);
  const [none, outside, cut, stranger] = [[[], [], []], [['it'], [], []], [[], ['it'], []], [[], [], ['it']]].map(([out, edge, in_]) => ({ outside: out, cut: edge, strangers: in_ }));

  test('a member: inside, cut by an edge, or outside', () => {
    const member = (x, y, more) => lies({ frameId: 'f', x, y, ...more });
    for (const at of [[0, 0], [200, 150]]) assert.deepEqual(member(...at), none);
    for (const at of [[-1, 0], [201, 0], [0, -1], [0, 151], [-99, 0], [299, 0]]) assert.deepEqual(member(...at), cut, String(at));
    for (const at of [[-100, 0], [300, 0], [0, -50], [0, 200]]) assert.deepEqual(member(...at), outside, String(at));
    assert.deepEqual(member(200, 150, { angle: Math.PI / 2 }), cut, 'an element that is turned');
    assert.deepEqual(member(-100, 0, { width: 500 }), cut, 'wider than the frame');
  });

  test('not a member: told only when it is whole inside a live frame', () => {
    assert.deepEqual(lies({ x: 10 }), stranger);
    assert.deepEqual(lies({ x: 250 }), none);
    assert.deepEqual(lies({ x: 10 }, [frame('f', { isDeleted: true })]), none);
    assert.deepEqual(lies({ x: 10 }, [frame('f', { x: null })]), none);
    assert.deepEqual(lies({ x: 10 }, [rect('f', { width: 300, height: 200 })]), none);
    assert.deepEqual(lies({ x: 10, frameId: 'gone' }, [frame('f', { type: 'magicframe' })]), stranger);
    assert.deepEqual(lies({ x: 510, frameId: 'f' }, [frame('f'), frame('g', { x: 500 })]), outside, 'inside another frame, still a member of its own');
    assert.deepEqual(lies({ x: 10, isDeleted: true }), none);
    assert.deepEqual(lies({ x: null }), none);
    assert.deepEqual(besideFrames([frame('f'), rect('it', { width: 10, height: 10 })], []), none, 'only those that are asked about');
  });

  test('an arrow is where its points are', () => {
    const arrow = (x, points) => lies({ type: 'arrow', x, y: 100, width: 100, height: 0, points, frameId: 'f' });
    assert.deepEqual(arrow(100, [[0, 0], [-100, 0]]), none);
    assert.deepEqual(arrow(50, [[0, 0], [-100, 0]]), cut);
  });
});

describe('D5 erasing', () => {
  const board = () => draw({ kind: 'rectangle', id: 'a', x: 0, y: 0, label: 'A' }, { kind: 'rectangle', id: 'b', x: 300, y: 0, label: 'B' }, { kind: 'arrow', id: 'ab', from: 'a', to: 'b' }, { kind: 'arrow', id: 'ba', from: 'b', to: 'a' });

  test('a shape and its label are deleted, its arrows stay, unbound on both sides, the other end still bound', () => {
    const { elements, erased, unbound, unframed } = erase(board(), 'a');
    assert.deepEqual([erased, unbound, unframed], [['a', 'a-label'], ['ab', 'ba'], []]);
    assert.deepEqual(elements.filter(({ isDeleted }) => isDeleted).map(({ id }) => id), ['a', 'a-label']);
    assert.deepEqual(findEl(elements, 'a').boundElements, [{ id: 'a-label', type: 'text' }]);
    assert.deepEqual(['ab', 'ba'].map((id) => [findEl(elements, id).startBinding?.elementId, findEl(elements, id).endBinding?.elementId]), [[undefined, 'b'], ['b', undefined]]);
    assert.equal(findEl(elements, 'ab').startBinding, null);
    assert.deepEqual(findEl(elements, 'b'), findEl(board(), 'b') && { ...findEl(elements, 'b') });
    assert.deepEqual(findEl(elements, 'b').boundElements.map(({ id }) => id), ['b-label', 'ab', 'ba']);
    assert.deepEqual(findEl(elements, 'ab').points, findEl(board(), 'ab').points);
  });

  test('an arrow, with its label: its shapes forget it', () => {
    const labelled = [...board().map((element) => (element.id === 'ab' ? { ...element, boundElements: [{ id: 'l', type: 'text' }] } : element)), textEl('l', 'x', { index: 'a9', container: 'ab' })];
    const { elements, erased, unbound } = erase(labelled, 'ab');
    assert.deepEqual([erased, unbound], [['ab', 'l'], []]);
    for (const id of ['a', 'b']) assert.deepEqual(findEl(elements, id).boundElements.map((bound) => bound.id), [`${id}-label`, 'ba']);
  });

  test('a label alone, or named with its shape, or with its arrow', () => {
    const alone = erase(board(), 'a-label');
    assert.deepEqual([alone.erased, findEl(alone.elements, 'a').boundElements.map(({ id }) => id), findEl(alone.elements, 'a').isDeleted], [['a-label'], ['ab', 'ba'], false]);
    const both = erase(board(), 'a-label', 'a', 'ab');
    assert.deepEqual([both.erased, both.unbound], [['a-label', 'a', 'ab'], ['ba']], 'an arrow that is erased too does not stay');
  });

  test('what was in an erased frame stays, out of it', () => {
    const framed = [rect('f', { type: 'frame', index: idx(0) }), rect('in', { index: idx(1), frameId: 'f' }), rect('other', { index: idx(2), frameId: 'g' }), rect('old', { index: idx(3), frameId: 'f', isDeleted: true })];
    const { elements, erased, unframed } = erase(framed, 'f');
    assert.deepEqual([erased, unframed], [['f'], ['in']]);
    assert.deepEqual(elements, [{ ...framed[0], isDeleted: true }, { ...framed[1], frameId: null }, framed[2], framed[3]]);
  });

  test('a text that says it is the label of a shape that does not know it goes with the shape', () => {
    const oneSided = [rect('a', { index: idx(0) }), textEl('l', 'x', { index: idx(1), container: 'a' })];
    assert.deepEqual(erase(oneSided, 'a').erased, ['a', 'l']);
    assert.deepEqual(eraseElements([oneSided[0], { ...oneSided[1], type: 'ellipse' }], ['a']).erased, ['a'], 'only a text is a label');
  });
});

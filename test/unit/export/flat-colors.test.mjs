// Judge X4: the closed colour table of `exportFlat`. Every colour of the table is its own test
// (a table entry removed turns exactly its tests red); unknown values warn once and fall back.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  box, drawnOf, flat, sceneWith, words,
} from '../../fixtures/export/export-kit.mjs';

// The table of the contract, written out from the specification (never read from the code).
const INK = ['#1e1e1e', '#343a40', '#495057'];
const GREY = ['#868e96', '#adb5bd', '#ced4da'];
const LIGHT = ['#f8f9fa', '#f1f3f5', '#e9ecef', '#dee2e6'];
const PASTEL = [
  '#ffc9c9', '#ffe3e3', '#fff5f5', '#fcc2d7', '#eebefa', '#f3d9fa', '#d0bfff', '#e5dbff', '#f3f0ff', '#a5d8ff', '#d0ebff',
  '#e7f5ff', '#99e9f2', '#c5f6fa', '#b2f2bb', '#d3f9d8', '#ffec99', '#fff3bf', '#ffd8a8', '#ffe8cc', '#fff4e6',
];
const SATURATED = [
  '#e03131', '#c2255c', '#9c36b5', '#6741d9', '#3b5bdb', '#1971c2', '#0c8599', '#099268', '#2f9e44', '#66a80f', '#f08c00',
  '#e8590c', '#c92a2a', '#d9480f',
];

const strokeOf = async (color) => {
  const { svg, warnings } = await flat(sceneWith([box('b', { strokeColor: color })]));
  return { value: drawnOf(svg, 'rect')[0].attrs.stroke, warnings, svg };
};
const fillOf = async (color) => {
  const { svg, warnings } = await flat(sceneWith([box('b', { backgroundColor: color })]));
  return { value: drawnOf(svg, 'rect')[0].attrs.fill, warnings, svg };
};
const textFillOf = async (color) => {
  const { svg, warnings } = await flat(sceneWith([words('t', 'text', { strokeColor: color })]));
  return { value: drawnOf(svg, 'text')[0].attrs.fill, warnings, svg };
};

function expectColor(label, color, read, expected) {
  test(`${label} ${color} -> ${expected}`, async () => {
    const { value, warnings } = await read(color);
    assert.equal(value, expected);
    assert.deepEqual(warnings, [], `${color} is in the table: no warning`);
  });
}

describe('X4 stroke colours of shapes', () => {
  for (const color of INK) expectColor('stroke', color, strokeOf, 'var(--text)');
  for (const color of GREY) expectColor('stroke', color, strokeOf, 'var(--muted)');
  expectColor('stroke', '#f1f3f5', strokeOf, 'var(--muted)');
  expectColor('stroke', '#ffffff', strokeOf, 'var(--bg)');
  expectColor('stroke', 'transparent', strokeOf, 'none');
  for (const color of SATURATED) expectColor('stroke', color, strokeOf, 'var(--accent)');
});

describe('X4 background colours of shapes', () => {
  for (const color of [...LIGHT, ...PASTEL, ...SATURATED]) expectColor('background', color, fillOf, 'var(--surface)');
  expectColor('background', '#ffffff', fillOf, 'var(--bg)');
  expectColor('background', 'transparent', fillOf, 'none');
});

describe('X4 text colours', () => {
  // The ink is the inherited root fill: a text in ink writes no fill attribute at all.
  for (const color of INK) expectColor('text', color, textFillOf, undefined);
  for (const color of GREY) expectColor('text', color, textFillOf, 'var(--muted)');
  expectColor('text', '#f1f3f5', textFillOf, 'var(--muted)');
  expectColor('text', '#ffffff', textFillOf, 'var(--bg)');
  for (const color of SATURATED) expectColor('text', color, textFillOf, 'var(--accent)');
});

describe('X4 colours outside the table', () => {
  const UNKNOWN = ['#123456', 'red', 'rgb(1,2,3)'];

  for (const value of UNKNOWN) {
    test(`${value}: one color/unknown warning, a fallback, and the value never reaches the SVG`, async () => {
      const { svg, warnings } = await flat(sceneWith([
        box('s', { y: 0, strokeColor: value }),
        box('b', { y: 100, backgroundColor: value }),
        words('t', 'text', { y: 200, strokeColor: value }),
      ]));
      const [stroked, filled] = drawnOf(svg, 'rect').map(({ attrs }) => attrs);
      assert.equal(stroked.stroke, 'var(--text)');
      assert.equal(filled.fill, 'none');
      assert.equal(drawnOf(svg, 'text')[0].attrs.fill, undefined, 'a text falls back on the inherited ink');
      assert.equal(warnings.length, 1, 'three uses of the same value, one warning');
      assert.equal(warnings[0].rule, 'color/unknown');
      assert.equal(warnings[0].severity, 'warn');
      assert.ok(warnings[0].message.includes(value), `the message names ${value}: ${warnings[0].message}`);
      assert.ok(!svg.includes(value), `${value} is not copied into the SVG`);
    });
  }

  test('one warning per distinct value, in order of appearance', async () => {
    const { warnings } = await flat(sceneWith([
      box('a', { y: 0, strokeColor: 'rgb(1,2,3)' }),
      box('b', { y: 100, strokeColor: '#123456' }),
      box('c', { y: 200, backgroundColor: 'rgb(1,2,3)' }),
      box('d', { y: 300, strokeColor: 'red' }),
      box('e', { y: 400, strokeColor: '#123456' }),
    ]));
    assert.deepEqual(warnings.map(({ rule }) => rule), ['color/unknown', 'color/unknown', 'color/unknown']);
    assert.deepEqual(
      warnings.map(({ message }) => ['rgb(1,2,3)', '#123456', 'red'].findIndex((value) => message.includes(value))),
      [0, 1, 2],
    );
  });

  test('a scene of table colours only writes variables and none, never a literal colour', async () => {
    const { svg, warnings } = await flat(sceneWith([
      box('a', { y: 0, strokeColor: '#1971c2', backgroundColor: '#a5d8ff' }),
      box('b', { y: 100, strokeColor: '#868e96', backgroundColor: 'transparent' }),
      box('c', { y: 200, strokeColor: '#f1f3f5', backgroundColor: '#ffffff' }),
      words('d', 'text', { y: 300, strokeColor: '#e03131' }),
    ]));
    assert.deepEqual(warnings, []);
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(svg), 'no hex colour in the output');
    assert.ok(!/\brgb\(|\bhsl\(/.test(svg));
  });
});

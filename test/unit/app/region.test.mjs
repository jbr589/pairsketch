// Which part of a board a picture shows, and at which scale.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  isInside, lighterScale, regionOf, scaleOf, sizeOf, visibleBoxes,
} from '../../../app/src/logic/region.mjs';

describe('the part to show', () => {
  test('all the boxes, and 40 units around them', () => {
    assert.deepEqual(regionOf([[0, 10, 100, 60], [-50, 20, 30, 200]]), { x: -90, y: -30, width: 230, height: 270 });
    assert.deepEqual(regionOf([[5, 5, 5, 5]]), { x: -35, y: -35, width: 80, height: 80 });
  });

  test('a position that is not finite is refused', () => {
    for (const box of [[NaN, 0, 1, 1], [0, 0, Infinity, 1], [0, -Infinity, 1, 1]]) assert.throws(() => regionOf([box]), RangeError);
  });

  test('what a frame cuts does not count; what is all outside its frame does', () => {
    const frame = [0, 0, 100, 100];
    const across = { box: [50, 50, 9000, 60], frame };
    const outside = { box: [300, 0, 400, 50], frame };
    const beside = { box: [100, 0, 150, 50], frame };
    const free = { box: [50, 50, 500, 60], frame: null };
    assert.deepEqual(visibleBoxes([across, outside, beside, free, { box: frame, frame: null }]), [outside.box, beside.box, free.box, frame]);
  });

  test('an element is inside when some of it is', () => {
    const region = { x: 0, y: 0, width: 100, height: 50 };
    for (const box of [[10, 10, 20, 20], [-10, -10, 1, 1], [99, 49, 200, 200], [-10, -10, 200, 200]]) assert.equal(isInside(region, box), true, String(box));
    for (const box of [[100, 0, 110, 10], [-10, 0, 0, 10], [0, 50, 10, 60], [0, -10, 10, 0]]) assert.equal(isInside(region, box), false, String(box));
  });
});

describe('the scale', () => {
  test('2 at most, and 1568 pixels at most for the longest side, wide or high', () => {
    assert.equal(scaleOf({ x: 0, y: 0, width: 100, height: 80 }), 2);
    assert.equal(scaleOf({ x: 0, y: 0, width: 784, height: 80 }), 2);
    assert.equal(scaleOf({ x: 0, y: 0, width: 3136, height: 80 }), 0.5);
    assert.equal(scaleOf({ x: 0, y: 0, width: 80, height: 3136 }), 0.5);
  });

  test('the size in pixels is whole, never past the limit and never zero', () => {
    assert.deepEqual(sizeOf({ x: 0, y: 0, width: 100.2, height: 80 }, 2), { width: 201, height: 160 });
    for (let width = 785; width < 9000; width += 7) {
      const region = { x: 0, y: 0, width, height: 1e-9 };
      assert.deepEqual(sizeOf(region, scaleOf(region)), { width: 1568, height: 1 }, String(width));
    }
  });

  test('a picture too heavy is made again smaller, in proportion, and by a tenth at least', () => {
    assert.equal(lighterScale(2, 400, 100), 0.95);
    assert.equal(lighterScale(2, 101, 100), 1.8);
  });
});

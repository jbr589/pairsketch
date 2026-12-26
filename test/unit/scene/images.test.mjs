// The rule on pictures: their names, what their bytes say, and their place in the stack.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';
import {
  decodeDataUrl, embeddedFile, imageNameOf, imageProblem, imageTypeOfName, inspectImage, isImageName, liveImages, MAX_IMAGE_BYTES, placeByOrder, usedImages,
} from '../../../src/scene/index.mjs';
import { sha256Hex } from '../../../src/scene/sha256.mjs';
import {
  BLUE, brokenPng, dataUrl, gif, JPEG, orientation, png, pngOfSize, RED, SVG, turnedJpeg, WEBP, WEBP_LOSSLESS,
} from '../../fixtures/unit/pictures.mjs';

const FOUR = {
  png: [png(40, 30, RED), 'image/png', 40, 30],
  gif: [gif(31, 20, [RED, BLUE]), 'image/gif', 31, 20],
  jpg: [JPEG, 'image/jpeg', 48, 32],
  webp: [WEBP, 'image/webp', 48, 32],
};

describe('names', () => {
  test('a name is 1 to 100 characters of the rule and one of the five extensions, in lower case', () => {
    const longest = 'a'.repeat(100);
    for (const name of ['a.png', '0.jpg', 'login-screen.jpeg', 'A_b-9.webp', 'x.gif', `${longest}.png`]) assert.equal(isImageName(name), true, name);
    for (const name of [
      '.png', '-a.png', '_a.png', `${longest}a.png`, 'a.PNG', 'a.svg', 'a', 'a.b.png', 'a b.png', '../a.png', 'a/b.png', 'é.png', 'a.png\n', 'a.png.', '', null, 5,
    ]) assert.equal(isImageName(name), false, JSON.stringify(name));
  });

  test('the extension announces the type', () => {
    assert.deepEqual(['a.png', 'a.jpg', 'a.jpeg', 'a.webp', 'a.gif', 'a.svg', undefined].map(imageTypeOfName), [
      'image/png', 'image/jpeg', 'image/jpeg', 'image/webp', 'image/gif', null, null,
    ]);
  });

  test('a name made from the bytes is their digest and their extension', () => {
    for (const [extension, [bytes]] of Object.entries(FOUR)) {
      const name = imageNameOf(bytes);
      assert.equal(name, `${createHash('sha256').update(bytes).digest('hex').slice(0, 24)}.${extension}`);
      assert.equal(isImageName(name), true);
    }
    assert.notEqual(imageNameOf(png(40, 30, RED)), imageNameOf(png(40, 30, BLUE)));
    assert.throws(() => imageNameOf(Buffer.from(SVG)), /not a picture/);
  });

  test('the digest is SHA-256, at every length around its blocks', () => {
    const bytes = Buffer.from(Array.from({ length: 200 }, (_, i) => (i * 37) & 255));
    for (let length = 0; length <= 200; length += 1) {
      const part = bytes.subarray(0, length);
      assert.equal(sha256Hex(part), createHash('sha256').update(part).digest('hex'), `${length} bytes`);
    }
  });
});

describe('bytes', () => {
  test('type and size come from the bytes, for the four types', () => {
    for (const [bytes, mimeType, width, height] of [...Object.values(FOUR), [WEBP_LOSSLESS, 'image/webp', 48, 32]]) {
      assert.deepEqual(inspectImage(bytes), { mimeType, width, height, whole: true });
    }
  });

  test('the size is the one a browser shows: the orientation tag turns a JPEG and a PNG', () => {
    const size = (bytes) => { const { width, height, whole } = inspectImage(bytes); return [width, height, whole]; };
    for (let value = 1; value <= 8; value += 1) {
      const turned = value >= 5;
      assert.deepEqual(size(turnedJpeg(JPEG, value)), turned ? [32, 48, true] : [48, 32, true], `JPEG, orientation ${value}`);
      assert.deepEqual(size(png(40, 30, RED, { extra: [['eXIf', orientation(value)]] })), turned ? [30, 40, true] : [40, 30, true], `PNG, orientation ${value}`);
    }
  });

  test('a picture cut anywhere is not whole', () => {
    for (const [extension, [bytes]] of Object.entries({ ...FOUR, lossless: [WEBP_LOSSLESS], turned: [turnedJpeg(JPEG, 6)] })) {
      for (let length = 12; length < bytes.length; length += 1) {
        assert.equal(inspectImage(bytes.subarray(0, length))?.whole, false, `${extension} cut at ${length}`);
      }
    }
  });

  test('anything else is no picture', () => {
    for (const bytes of [Buffer.alloc(0), Buffer.from('hello'), Buffer.from(SVG), Buffer.from('RIFF\0\0\0\0WAVEfmt ', 'latin1'), Buffer.from('BM123456789012345')]) {
      assert.equal(inspectImage(bytes), null);
    }
  });

  test('odd bytes after a signature end in an answer, not in a loop or an error', () => {
    for (const [bytes] of Object.values(FOUR)) {
      for (const filler of [0, 0xff, 0x21, 0x2c]) {
        const odd = Buffer.concat([bytes.subarray(0, 12), Buffer.alloc(5000, filler)]);
        assert.equal(inspectImage(odd).whole, false);
      }
    }
  });

  test('the reason of a refusal is in words; exactly 4 MiB is accepted, one byte more is not', () => {
    assert.equal(imageProblem(pngOfSize(MAX_IMAGE_BYTES)), null);
    assert.equal(imageProblem(pngOfSize(MAX_IMAGE_BYTES + 1)), 'it is larger than 4 MiB');
    assert.equal(imageProblem(Buffer.from(SVG)), 'it is not a PNG, JPEG, WebP or GIF picture');
    assert.equal(imageProblem(JPEG, 'a.jpeg'), null);
    assert.equal(imageProblem(JPEG, 'a.png'), 'its bytes are image/jpeg, which its extension does not say');
    assert.equal(imageProblem(JPEG.subarray(0, 600), 'a.jpg'), 'it is cut: the end of the picture is missing');
    assert.equal(imageProblem(brokenPng()), null, 'no pixel is decoded here');
  });
});

describe('pictures of a drawing', () => {
  test('a data URL gives its bytes back, whatever their length; anything else gives null', () => {
    for (let length = 0; length <= 9; length += 1) {
      const bytes = Buffer.from([250, 1, 63, 64, 127, 128, 255, 0, 9]).subarray(0, length);
      assert.deepEqual(Buffer.from(decodeDataUrl(dataUrl('image/png', bytes))), bytes);
    }
    for (const value of [undefined, null, 5, '', 'hello', 'data:image/png,abc', 'data:image/png;base64', 'data:image/png;base64,a', 'data:image/png;base64,ab*d', 'data:image/png;base64,abéd']) {
      assert.equal(decodeDataUrl(value), null, String(value));
    }
  });

  test('only an own entry with data counts', () => {
    const entry = { dataURL: 'data:image/png;base64,AA==' };
    assert.equal(embeddedFile({ a: entry }, 'a'), entry);
    for (const [files, id] of [[{ a: entry }, 'b'], [{}, 'constructor'], [{ a: null }, 'a'], [{ a: {} }, 'a'], [{ a: { dataURL: '' } }, 'a'], [null, 'a'], [[entry], '0']]) {
      assert.equal(embeddedFile(files, id), null);
    }
  });

  test('live images are the ones not deleted; a name is used by any live element', () => {
    const elements = [
      { id: 'a', type: 'image', fileId: 'a.png' }, { id: 'b', type: 'image', fileId: 'b.png', isDeleted: true },
      { id: 'c', type: 'rectangle', fileId: 'c.png' }, { id: 'd', type: 'image', fileId: null }, null,
    ];
    assert.deepEqual(liveImages(elements).map(({ id }) => id), ['a', 'd']);
    assert.deepEqual([...usedImages(elements)], ['a.png', 'c.png']);
  });
});

describe('placeByOrder', () => {
  const list = (text) => [...text].map((id) => ({ id }));
  const placed = (elements, moved, order) => placeByOrder(list(elements), list(moved), [...order]).map(({ id }) => id).join('');

  test('an element goes right under the first one that follows it on the page', () => {
    assert.equal(placed('abc', 'x', 'axbc'), 'axbc');
    assert.equal(placed('abc', 'x', 'xabc'), 'xabc');
    assert.equal(placed('abc', 'x', 'abcx'), 'abcx');
    assert.equal(placed('acb', 'x', 'axbc'), 'acxb', 'the list keeps its own order');
  });

  test('several keep their order; what the list lacks is skipped; what the page does not name goes last', () => {
    assert.equal(placed('ab', 'xy', 'axyb'), 'axyb');
    assert.equal(placed('ab', 'yx', 'axyb'), 'axyb');
    assert.equal(placed('ab', 'x', 'ax?b'), 'axb');
    assert.equal(placed('abz', 'x', 'axb'), 'axbz');
    assert.equal(placed('ab', 'x', 'ab'), 'abx');
    assert.equal(placed('ab', '', 'ba'), 'ab');
    assert.equal(placed('', 'xy', 'yx'), 'yx');
  });
});

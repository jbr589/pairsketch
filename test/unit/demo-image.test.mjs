// Judges for the demo image of the README (plan T3, phase 4c): referenced by a relative path
// (`docs/demo.gif` or `docs/demo.png`), at most 1 MiB, and free of anything that can carry text
// or metadata (a GIF comment, a foreign application extension; a PNG text or EXIF chunk).
// The walkers are checked against synthetic images first, so a green result is not vacuous.

import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import { PACKAGE_ROOT } from '../fixtures/unit/builders.mjs';
import {
  NETSCAPE_LOOP, chunk, extension, gifProblems, gifWith, pngProblems, pngWith,
} from '../fixtures/t3/image-blocks.mjs';

const MAX_BYTES = 1024 * 1024;
const REFERENCE = /(?:!\[[^\]]*\]\(|<img\b[^>]*\bsrc=")(docs\/demo\.(?:gif|png))(?:[)"\s])/;

/** The image the README shows, by its relative path; fails when there is none. */
async function demo() {
  const readme = await readFile(path.join(PACKAGE_ROOT, 'README.md'), 'utf8');
  const match = REFERENCE.exec(readme);
  assert.ok(match, 'README.md does not reference docs/demo.gif or docs/demo.png by a relative path (![alt](docs/demo.gif))');
  const file = path.join(PACKAGE_ROOT, match[1]);
  const info = await stat(file).catch(() => null);
  assert.ok(info?.isFile(), `${match[1]} is referenced by the README but is not a file`);
  return { relative: match[1], file, size: info.size, bytes: await readFile(file) };
}

describe('the demo image of the README', () => {
  test('is referenced by a relative path (docs/demo.gif or docs/demo.png) and exists', async () => {
    const { relative } = await demo();
    assert.match(relative, /^docs\/demo\.(gif|png)$/);
  });

  test('weighs at most 1 MiB', async () => {
    const { relative, size } = await demo();
    assert.ok(size <= MAX_BYTES, `${relative} is ${size} bytes, over ${MAX_BYTES}`);
  });

  test('carries no comment, no foreign application block, no textual or EXIF chunk', async () => {
    const { relative, bytes } = await demo();
    const problems = relative.endsWith('.gif') ? gifProblems(bytes) : pngProblems(bytes);
    assert.deepEqual(problems, [], `${relative}: ${problems.join('; ')}`);
  });
});

describe('the walkers behind those judges (synthetic images)', () => {
  test('a plain GIF, and one with the single NETSCAPE2.0 loop block, are clean', () => {
    assert.deepEqual(gifProblems(gifWith()), []);
    assert.deepEqual(gifProblems(gifWith(NETSCAPE_LOOP)), []);
  });

  test('a GIF comment extension (0x21 0xFE) is reported', () => {
    assert.equal(gifProblems(gifWith(extension(0xfe, Buffer.from('made on a laptop')))).length, 1);
  });

  test('any application extension but the NETSCAPE2.0 loop block is reported', () => {
    assert.equal(gifProblems(gifWith(extension(0xff, Buffer.from('XMP DataXMP'), Buffer.from('<x:xmpmeta/>')))).length, 1);
    assert.equal(gifProblems(gifWith(extension(0xff, Buffer.from('ICCRGBG1012'), Buffer.from('profile')))).length, 1);
    assert.equal(gifProblems(gifWith(extension(0xff, Buffer.from('NETSCAPE2.0'), Buffer.from([1, 0, 0, 7])))).length, 1, 'a loop block with a 4-byte sub-block');
  });

  test('a second application extension, even a loop block, is reported', () => {
    assert.ok(gifProblems(gifWith(NETSCAPE_LOOP, NETSCAPE_LOOP)).length >= 1);
  });

  test('a plain-text extension, a wrong signature and bytes after the trailer are reported', () => {
    assert.equal(gifProblems(gifWith(extension(0x01, Buffer.alloc(12), Buffer.from('text')))).length, 1);
    assert.deepEqual(gifProblems(Buffer.concat([Buffer.from('GIF87a'), gifWith().subarray(6)])), ['signature is not GIF89a']);
    assert.equal(gifProblems(Buffer.concat([gifWith(), Buffer.from('tail')])).length, 1);
  });

  test('a PNG (or APNG) without text chunks is clean; tEXt, iTXt, zTXt and eXIf are reported', () => {
    assert.deepEqual(pngProblems(pngWith()), []);
    assert.deepEqual(pngProblems(pngWith(chunk('acTL', Buffer.alloc(8)), chunk('fcTL', Buffer.alloc(26)))), []);
    for (const type of ['tEXt', 'iTXt', 'zTXt', 'eXIf']) {
      assert.equal(pngProblems(pngWith(chunk(type, Buffer.from('Comment\0made on a laptop')))).length, 1, type);
    }
    assert.deepEqual(pngProblems(Buffer.from('GIF89a')), ['signature is not a PNG signature']);
  });
});

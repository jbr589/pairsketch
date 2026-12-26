// The decisions of the page about images, without a browser: what is held back, what an answer of
// the server means, what a paste keeps, and what stays when a scene arrives.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { changedIds, keptIds, prepareIncoming } from '../../../app/src/logic/edits.mjs';
import {
  imageStep, pastedPictures, refusalText, unbindFrom, unsavedText, uploadOutcome,
} from '../../../app/src/logic/images.mjs';
import { imageNameOf } from '../../../src/scene/index.mjs';
import {
  BLUE, fileEntry, png, pngOfSize, RED, SVG,
} from '../../fixtures/unit/pictures.mjs';

const image = (over = {}) => ({ id: 'shot', type: 'image', fileId: 'shot.png', width: 60, height: 40, isDeleted: false, version: 1, versionNonce: 1, ...over });
const box = (id, over = {}) => ({ id, type: 'rectangle', version: 1, versionNonce: 1, isDeleted: false, ...over });

describe('imageStep(element, state)', () => {
  const state = (over = {}) => ({
    known: new Set(), busy: new Set(), stored: new Set(), served: new Set(), loading: new Set(), files: {}, ...over,
  });

  it('holds a new image back until its picture is stored, then sends it', () => {
    const files = { 'shot.png': {} };
    assert.equal(imageStep(image(), state({ files })), 'store');
    assert.equal(imageStep(image(), state({ files, stored: new Set(['other.png']) })), 'store');
    assert.equal(imageStep(image(), state({ files, stored: new Set(['shot.png']) })), 'send');
  });

  it('sends every other element, and an image the server knows, deleted or not', () => {
    assert.equal(imageStep(box('box'), state()), 'send');
    for (const isDeleted of [false, true]) assert.equal(imageStep(image({ isDeleted }), state({ known: new Set(['shot']) })), 'send');
  });

  it('waits for an image being placed or treated, deleted before it went, or without a fileId', () => {
    const ready = { files: { 'shot.png': {} }, stored: new Set(['shot.png']) };
    assert.equal(imageStep(image(), state({ ...ready, busy: new Set(['shot']) })), 'wait');
    for (const over of [{ width: 0 }, { height: 0 }, { isDeleted: true }, { fileId: null }]) {
      assert.equal(imageStep(image(over), state(ready)), 'wait', JSON.stringify(over));
    }
  });

  it('sends a copy of an image whose picture is inside the drawing, and posts again one of the folder', () => {
    const served = new Set(['inner', 'shot.png']);
    assert.equal(imageStep(image({ fileId: 'inner' }), state({ served, files: { inner: {} } })), 'send');
    assert.equal(imageStep(image(), state({ served, files: { 'shot.png': {} } })), 'store');
  });

  it('waits for a picture being read, and gives up one that is nowhere', () => {
    assert.equal(imageStep(image(), state({ loading: new Set(['shot.png']) })), 'wait');
    assert.equal(imageStep(image(), state()), 'lost');
    assert.equal(imageStep(image({ fileId: 'inner' }), state({ files: { inner: {} } })), 'lost');
    assert.equal(imageStep(image({ fileId: 'constructor' }), state()), 'lost');
  });
});

describe('answers and words', () => {
  it('tells what is stored, refused for good, or to try again', () => {
    const outcomes = { stored: [200, 201], refused: [400, 403, 404, 409, 413, 415, 421, 500], retry: [401, 408, 429, 502, 503, 504] };
    for (const [outcome, statuses] of Object.entries(outcomes)) {
      for (const status of statuses) assert.equal(uploadOutcome(status), outcome, String(status));
    }
  });

  it('says why in words, whatever the status', () => {
    assert.equal(refusalText(409), 'another file has its name in the folder of the board');
    assert.equal(refusalText(413), 'it is larger than 4 MiB');
    assert.equal(refusalText(415), 'it is not a PNG, JPEG, WebP or GIF picture');
    assert.equal(refusalText(404), 'the board file is not there any more');
    assert.equal(refusalText(400), 'its name is not accepted');
    assert.equal(refusalText(500), 'the server could not store it (error 500)');
  });

  it('counts the images that are not saved', () => {
    assert.deepEqual([0, 1, 2].map(unsavedText), ['', '1 image not saved yet', '2 images not saved yet']);
  });

  it('unbinds only the ends that are on an image that goes', () => {
    const arrow = { ...box('arrow'), startBinding: { elementId: 'a' }, endBinding: { elementId: 'b' } };
    assert.deepEqual(unbindFrom(arrow, new Set(['a'])), { startBinding: null });
    assert.deepEqual(unbindFrom(arrow, new Set(['b'])), { endBinding: null });
    assert.deepEqual(unbindFrom(arrow, new Set(['a', 'b'])), { startBinding: null, endBinding: null });
    assert.equal(unbindFrom(arrow, new Set(['c'])), null);
    assert.equal(unbindFrom(box('box'), new Set(['a'])), null);
  });
});

describe('pastedPictures(elements, files, board)', () => {
  const red = png(40, 30, RED);
  const blue = png(40, 30, BLUE);
  const none = { files: {}, served: new Set() };
  const pasted = (fileId, entry, board = none) => pastedPictures([box('box'), image({ fileId })], entry === undefined ? undefined : { [fileId]: entry }, board).get(fileId);

  it('gives a picture the name of its bytes, never the one it had', () => {
    assert.deepEqual(pasted('shot.png', fileEntry('shot.png', 'image/png', red)), { name: imageNameOf(red), bytes: new Uint8Array(red) });
    const board = { files: { 'shot.png': fileEntry('shot.png', 'image/png', blue) }, served: new Set(['shot.png']) };
    assert.equal(pasted('shot.png', fileEntry('shot.png', 'image/png', red), board).name, imageNameOf(red));
  });

  it('keeps the name when this very board has these bytes under it', () => {
    for (const fileId of ['shot.png', 'inner']) {
      const entry = fileEntry(fileId, 'image/png', red);
      assert.equal(pasted(fileId, entry, { files: { [fileId]: entry }, served: new Set([fileId]) }).name, fileId);
    }
    const entry = fileEntry('inner', 'image/png', red);
    assert.equal(pasted('inner', entry, { files: { inner: entry }, served: new Set() }).name, imageNameOf(red), 'an id outside the rule that the server does not have');
  });

  it('says why a picture is left out', () => {
    assert.deepEqual(pasted('a', fileEntry('a', 'image/svg+xml', Buffer.from(SVG))), { problem: 'it is not a PNG, JPEG, WebP or GIF picture' });
    assert.deepEqual(pasted('a', fileEntry('a', 'image/png', pngOfSize(4 * 1024 * 1024 + 1))), { problem: 'it is larger than 4 MiB' });
    assert.deepEqual(pasted('a', fileEntry('a', 'image/png', red.subarray(0, 60))), { problem: 'it is cut: the end of the picture is missing' });
    assert.deepEqual(pasted('a', undefined), { problem: 'its picture did not come with it' });
    assert.deepEqual(pasted(null, undefined), { problem: 'its picture did not come with it' });
  });
});

describe('a scene that arrives while images are held back', () => {
  const stampOf = (elements) => new Map(elements.map((element) => [element.id, element]));
  const text = (elements) => elements.map(({ id, version }) => `${id}${version}`).join(' ');
  const at = (id, index, version = 1) => box(id, { index, version });

  it('changedIds: new elements and other versions, never those only gone from the page', () => {
    const before = stampOf([box('a'), box('b'), box('c'), box('gone')]);
    const now = [box('a'), box('b', { version: 2 }), box('c', { versionNonce: 9 }), box('new')];
    assert.deepEqual([...changedIds(before, now)], ['b', 'c', 'new']);
  });

  it('connect: the unsaved edits stay, everything else is what the server says', () => {
    const local = [at('a', 'a0', 5), at('shot', 'a1'), at('over', 'a2'), at('b', 'a3', 2), at('dropped', 'a4')];
    const incoming = { source: 'connect', elements: [at('a', 'a0', 1), at('b', 'a3', 1), at('agent', 'a4')] };
    const unsaved = new Set(['shot', 'over', 'b']);
    assert.deepEqual([...keptIds(local, incoming, unsaved)], ['shot', 'over', 'b']);
    assert.equal(text(prepareIncoming(local, incoming, unsaved)), 'a1 shot1 over1 b2 agent1');
    assert.equal(text(prepareIncoming(local, incoming)), 'a1 b1 agent1');
  });

  it('connect: an unsaved edit older than what the server has gives way', () => {
    const incoming = { source: 'connect', elements: [at('a', 'a0', 3)] };
    assert.equal(text(prepareIncoming([at('a', 'a0', 2)], incoming, new Set(['a']))), 'a3');
  });

  it('connect: an unsaved move in the stack keeps the place of the page', () => {
    const local = [at('b', 'a1'), at('c', 'a2'), at('a', 'a3', 2)];
    const incoming = { source: 'connect', elements: [at('a', 'a0'), at('b', 'a1'), at('c', 'a2')] };
    assert.equal(text(prepareIncoming(local, incoming, new Set(['a']))), 'b1 c1 a2');
  });

  it('remote: a held image keeps its place under what was drawn over it, whatever the keys the server gave', () => {
    const local = [at('a', 'a0'), at('shot', 'a1'), at('over', 'a2')];
    const incoming = { source: 'remote', elements: [at('a', 'a0'), at('over', 'a0V', 2), at('agent', 'a3')] };
    assert.equal(text(prepareIncoming(local, incoming)), 'a1 shot1 over2 agent1');
  });

  it('remote: only the unsaved edits stay; what the editor alone changed follows the server, back to a lower version', () => {
    const local = [at('a', 'a0'), at('mine', 'a3', 4), at('keyed', 'a4', 4), at('new', 'a5')];
    const incoming = { source: 'remote', elements: [at('a', 'a0'), at('keyed', 'a1', 3), at('agent', 'a2'), at('mine', 'a2V', 3)] };
    const unsaved = new Set(['mine']);
    assert.deepEqual([...keptIds(local, incoming, unsaved)], ['mine', 'new']);
    const merged = prepareIncoming(local, incoming, unsaved);
    assert.equal(text(merged), 'a1 keyed3 agent1 mine4 new1');
    assert.equal(merged[1].index, 'a1');
    assert.equal(text(prepareIncoming(local, incoming)), 'a1 agent1 mine4 keyed4 new1');
  });

  it('remote: an unsaved edit older than what the server has gives way', () => {
    const incoming = { source: 'remote', elements: [at('a', 'a0', 3)] };
    assert.equal(text(prepareIncoming([at('a', 'a0', 2)], incoming, new Set(['a']))), 'a3');
  });
});

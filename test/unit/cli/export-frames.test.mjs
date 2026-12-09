// Judge X10: `pairsketch export --frames <file> --out <json>` reads the git history of one
// scene file and writes `{ version: 1, title, frames: [{ elements }] }`: one frame per readable
// version, oldest first, non-deleted elements only, no iframe, no image, and nothing that
// identifies a commit (author, date, message, hash).

import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { canonicalText, idx } from '../../fixtures/unit/builders.mjs';
import { AUTHOR, makeRepo, runCliIn } from '../../fixtures/export/git-kit.mjs';
import { box, sceneWith, shape } from '../../fixtures/export/export-kit.mjs';

const BOARD = 'board.excalidraw';
const at = (id, n, over = {}) => box(id, { index: idx(n), x: 100 * n, y: 50 * n, ...over });
const board = (...elements) => canonicalText(sceneWith(elements, { name: 'History board' }));

const repos = [];
const newRepo = async (options) => {
  const repo = await makeRepo(options);
  repos.push(repo);
  return repo;
};
afterEach(async () => {
  await Promise.all(repos.splice(0).map((repo) => repo.cleanup()));
});

/** Six commits on the board (four plain versions, one unreadable, one with an iframe) and an unrelated one. */
async function history() {
  const repo = await newRepo();
  const hashes = [];
  hashes.push(await repo.commit(BOARD, board(at('a', 0)), 'zebra subject one'));
  hashes.push(await repo.commit(BOARD, board(at('a', 0), at('b', 1)), 'zebra subject two'));
  hashes.push(await repo.commit(BOARD, 'this version is not json at all', 'zebra subject broken'));
  hashes.push(await repo.commit('notes.txt', 'unrelated file\n', 'zebra subject unrelated'));
  hashes.push(await repo.commit(BOARD, board(at('a', 0, { isDeleted: true }), at('b', 1), at('c', 2)), 'zebra subject three'));
  hashes.push(await repo.commit(BOARD, board(at('b', 1), at('c', 2), shape('iframe', 'frame-x', { index: idx(3) }), at('d', 4)), 'zebra subject iframe'));
  hashes.push(await repo.commit(BOARD, board(at('b', 1), at('c', 2), at('d', 4), at('e', 5)), 'zebra subject four'));
  return { repo, hashes, file: path.join(repo.root, BOARD) };
}

const idsOf = (frame) => frame.elements.map(({ id }) => id);

describe('X10 export --frames', () => {
  test('one frame per readable version, oldest first, with the non-deleted elements only', async () => {
    const { repo, file } = await history();
    const out = path.join(repo.root, 'frames.json');
    const result = await runCliIn(repo.root, ['export', '--frames', file, '--out', out]);
    assert.equal(result.code, 0, result.output);
    const frames = JSON.parse(await readFile(out, 'utf8'));
    assert.equal(frames.version, 1);
    assert.equal(typeof frames.title, 'string');
    assert.deepEqual(frames.frames.map(idsOf), [['a'], ['a', 'b'], ['b', 'c'], ['b', 'c', 'd'], ['b', 'c', 'd', 'e']]);
    for (const frame of frames.frames) {
      for (const element of frame.elements) {
        assert.notEqual(element.isDeleted, true);
        assert.ok(element.type === 'rectangle', `${element.id} is a ${element.type}`);
      }
    }
    const [first] = frames.frames;
    assert.equal(first.elements[0].x, 0);
    assert.equal(frames.frames[4].elements[3].x, 500);
  });

  test('the dropped iframe and the unreadable version are reported on stderr, not as an error', async () => {
    const { repo, file } = await history();
    const result = await runCliIn(repo.root, ['export', '--frames', file, '--out', path.join(repo.root, 'frames.json')]);
    assert.equal(result.code, 0, result.output);
    assert.ok(result.stderr.includes('element/not-exported') && result.stderr.includes('frame-x'), result.stderr);
    assert.ok(lines(result.stderr).every((line) => line.startsWith('pairsketch: export:')), result.stderr);
  });

  test('nothing that identifies a commit reaches the output: no author, date, message or hash', async () => {
    const { repo, hashes, file } = await history();
    const out = path.join(repo.root, 'frames.json');
    const result = await runCliIn(repo.root, ['export', '--frames', file, '--out', out]);
    assert.equal(result.code, 0, result.output);
    const text = await readFile(out, 'utf8');
    for (const secret of [AUTHOR.name, 'Quibble', AUTHOR.email, 'zebra', AUTHOR.date, '2001-02-03', AUTHOR.epoch]) {
      assert.ok(!text.includes(secret), `the output contains ${secret}`);
      assert.ok(!result.stdout.includes(secret), `stdout contains ${secret}`);
    }
    for (const hash of hashes) {
      assert.ok(!text.includes(hash) && !text.includes(hash.slice(0, 7)), `the output contains the hash ${hash}`);
    }
  });

  test('two runs give byte-identical files', async () => {
    const { repo, file } = await history();
    const first = path.join(repo.root, 'one.json');
    const second = path.join(repo.root, 'two.json');
    assert.equal((await runCliIn(repo.root, ['export', '--frames', file, '--out', first])).code, 0);
    assert.equal((await runCliIn(repo.root, ['export', '--frames', file, '--out', second])).code, 0);
    assert.ok((await readFile(first)).equals(await readFile(second)));
  });

  test('a relative file name works from inside the repository', async () => {
    const { repo } = await history();
    const result = await runCliIn(repo.root, ['export', '--frames', BOARD, '--out', 'relative.json']);
    assert.equal(result.code, 0, result.output);
    const frames = JSON.parse(await readFile(path.join(repo.root, 'relative.json'), 'utf8'));
    assert.equal(frames.frames.length, 5);
  });

  test('the history is the file\'s own: a commit that leaves the board alone adds no frame', async () => {
    const repo = await newRepo();
    await repo.commit(BOARD, board(at('a', 0)), 'only version');
    await repo.commit('notes.txt', 'other file\n', 'other file');
    const out = path.join(repo.root, 'frames.json');
    const result = await runCliIn(repo.root, ['export', '--frames', path.join(repo.root, BOARD), '--out', out]);
    assert.equal(result.code, 0, result.output);
    assert.deepEqual(JSON.parse(await readFile(out, 'utf8')).frames.map(idsOf), [['a']]);
  });
});

describe('X10 export --frames: refusals', () => {
  test('a file outside any git repository exits 1 and writes nothing', async () => {
    const repo = await newRepo({ init: false });
    const file = path.join(repo.root, BOARD);
    await writeFile(file, board(at('a', 0)));
    const out = path.join(repo.root, 'frames.json');
    const result = await runCliIn(repo.root, ['export', '--frames', file, '--out', out]);
    assert.equal(result.code, 1, result.output);
    assert.ok(result.stderr.startsWith('pairsketch: export:'), result.stderr);
    await assert.rejects(readFile(out), { code: 'ENOENT' });
  });

  test('a file the repository does not track exits 1 and writes nothing', async () => {
    const repo = await newRepo();
    await repo.commit('notes.txt', 'tracked\n', 'first');
    const file = path.join(repo.root, BOARD);
    await writeFile(file, board(at('a', 0)));
    const out = path.join(repo.root, 'frames.json');
    const result = await runCliIn(repo.root, ['export', '--frames', file, '--out', out]);
    assert.equal(result.code, 1, result.output);
    assert.ok(result.stderr.startsWith('pairsketch: export:'), result.stderr);
    await assert.rejects(readFile(out), { code: 'ENOENT' });
  });

  test('a missing file exits 1', async () => {
    const repo = await newRepo();
    await repo.commit('notes.txt', 'tracked\n', 'first');
    const result = await runCliIn(repo.root, ['export', '--frames', path.join(repo.root, 'nope.excalidraw'), '--out', path.join(repo.root, 'f.json')]);
    assert.equal(result.code, 1, result.output);
    assert.ok(result.stderr.startsWith('pairsketch: export:'), result.stderr);
  });

  test('--frames without --out is a usage error (exit 2)', async () => {
    const { repo, file } = await history();
    const result = await runCliIn(repo.root, ['export', '--frames', file]);
    assert.equal(result.code, 2, result.output);
  });
});

function lines(text) {
  return text.split('\n').filter((line) => line.trim() !== '');
}

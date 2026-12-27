// The tools that draw, called without the protocol: what is written, what is told, and what is refused.

import assert from 'node:assert/strict';
import {
  chmod, mkdir, readFile, rm, stat, symlink, writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import {
  addElements, changeElements, createBoard, eraseFrom,
} from '../../../src/mcp/draw.mjs';
import { MAX_ANSWER } from '../../../src/mcp/read.mjs';
import { Refusal } from '../../../src/mcp/refusal.mjs';
import { lintScene } from '../../../src/scene/index.mjs';
import { findEl, idsOf, idx, rect, textEl } from '../../fixtures/unit/builders.mjs';
import {
  readJson, runCli, seedBoard, withDir,
} from '../../fixtures/unit/cli-harness.mjs';
import { leftovers } from '../../fixtures/unit/lock-kit.mjs';

const root = process.getuid?.() === 0;
const { signal } = new AbortController();
/** A board of the directory, and the tools on it. */
const withBoard = (scene, fn) => withDir(async ({ dir }) => {
  const file = await seedBoard(dir, 'plan', scene);
  const tools = Object.fromEntries(Object.entries({ add: addElements, change: changeElements, erase: eraseFrom }).map(([name, tool]) => [name, (...items) => tool(dir, 'plan', items, signal)]));
  return fn({ ...tools, dir, file, elements: async () => (await readJson(file)).elements });
});
const refused = (work, pattern) => assert.rejects(work, (error) => {
  assert.ok(error instanceof Refusal, String(error.stack));
  assert.match(error.message, pattern);
  assert.ok(!error.message.includes('\n'));
  return true;
});
const box = (id, n, over) => rect(id, { index: idx(n), ...over });

describe('what is written', () => {
  test('a new board, with its title or not; one that exists is left alone', async () => {
    await withDir(async ({ dir }) => {
      assert.equal(await createBoard(dir, 'plan', 'Release plan'), 'Created the empty board "plan". The human finds it in the list of the boards.');
      await createBoard(dir, 'bare', undefined);
      assert.deepEqual(await readJson(path.join(dir, 'plan.excalidraw')), {
        type: 'excalidraw', version: 2, source: 'pairsketch', elements: [], appState: { name: 'Release plan' }, files: {},
      });
      assert.deepEqual((await readJson(path.join(dir, 'bare.excalidraw'))).appState, {});
      await symlink('nowhere', path.join(dir, 'link.excalidraw'));
      for (const slug of ['plan', 'link']) await refused(createBoard(dir, slug, 'Other'), new RegExp(`^There is already a board "${slug}": choose another name, or draw on that one `));
      assert.equal((await readJson(path.join(dir, 'plan.excalidraw'))).appState.name, 'Release plan');
    });
  });

  test('a call makes one write, raises the version of what it changes, and keeps the rest of the file', async () => {
    const files = { inner: { id: 'inner' } };
    const appState = { name: 'Plan', pairsketchRevision: 4, viewBackgroundColor: '#fff9db' };
    await withBoard({ elements: [box('a', 0, { version: 5, odd: { k: 1 } }), box('b', 1, { version: 8, x: 300 })], appState, files }, async ({ add, change, erase, file, dir }) => {
      const inodes = new Set([(await stat(file)).ino]);
      const versions = async (id) => findEl((await readJson(file)).elements, id)?.version;
      await add({ kind: 'rectangle', id: 'c', x: 0, y: 300 }, { kind: 'arrow', id: 'arr', from: 'a', to: 'c' });
      inodes.add((await stat(file)).ino);
      assert.deepEqual([await versions('a'), await versions('b'), await versions('c'), await versions('arr')], [6, 8, 1, 1]);
      assert.match(await change({ id: 'a', x: 5 }, { id: 'a', y: 6 }, { id: 'c', stroke: '#111111' }), /^Changed on "plan": "a", "c"\.\n/);
      assert.deepEqual([await versions('a'), await versions('b'), await versions('c'), await versions('arr')], [7, 8, 2, 2]);
      await erase('c');
      const scene = await readJson(file);
      assert.deepEqual([await versions('a'), await versions('b'), await versions('c'), await versions('arr')], [7, 8, 3, 3]);
      assert.deepEqual([scene.appState, scene.files, scene.elements[0].odd], [appState, files, { k: 1 }]);
      assert.deepEqual(await leftovers(dir), []);
    });
  });
});

describe('D6 whole or not at all', () => {
  test('one bad item, first, in the middle or last: nothing is written, and it is named', async () => {
    await withBoard({ elements: [box('a', 0), box('b', 1, { x: 300 }), box('f', 2, { type: 'frame', y: 900 })] }, async ({ add, change, erase, file }) => {
      const [before, { ino, mtimeMs }] = [await readFile(file, 'utf8'), await stat(file)];
      const good = (n) => ({ kind: 'rectangle', id: `new-${n}` });
      const cases = [
        [() => add(good(0), { kind: 'rectangle', id: 'a' }, good(1)), /^Nothing was written, because of elements\.1 \(id "a"\): id "a" already exists \(give another id, or leave it out\)\.$/],
        [() => add(good(0), good(0)), /elements\.1 \(id "new-0"\): id "new-0" already exists/],
        [() => add({ kind: 'arrow', from: 'a', to: 'new-0' }, good(0)), /^Nothing was written, because of elements\.0: "to": no element with id "new-0" \(take an id from read_board, or of an element that comes before the arrow in this call\)\.$/],
        [() => add(good(0), good(1), { kind: 'arrow', id: 'x', from: 'a', to: 'a' }), /elements\.2 \(id "x"\): "from" and "to" are the same element/],
        [() => change({ id: 'a', x: 1 }, { id: 'b', text: 'T' }), /changes\.1 \(id "b"\): an element of the type "rectangle" does not take "text" \(give only "x", "y", "width", "height", "label", "stroke", "background"\)\.$/],
        [() => change({ id: 'a', x: 1 }, { id: 'f', x: 1 }), /changes\.1 \(id "f"\): an element of the type "frame" takes no value here/],
        [() => change({ id: 'z'.repeat(300), x: 1 }, { id: 'a', x: 1 }), /changes\.0 \(id "z{100}\.\.\."\): the board has no live element with this id \(take the ids from read_board\)\.$/],
        [() => erase('a', 'nope'), /ids\.1 \(id "nope"\): the board has no live element/],
      ];
      for (const [work, pattern] of cases) await refused(work(), pattern);
      const after = await stat(file);
      assert.deepEqual([await readFile(file, 'utf8'), after.ino, after.mtimeMs], [before, ino, mtimeMs]);
    });
  });

  test('a board that cannot be used: missing, not a scene, a link, elements that a write would lose', async () => {
    await withDir(async ({ dir }) => {
      const texts = { broken: '{"type":', double: { elements: [box('a', 0), box('a', 1)] }, nameless: { elements: [{ type: 'rectangle' }] } };
      for (const [slug, scene] of Object.entries(texts)) await seedBoard(dir, slug, scene);
      await symlink('broken.excalidraw', path.join(dir, 'link.excalidraw'));
      const wanted = {
        nowhere: /^There is no board "nowhere" in this directory: /, broken: /^The file of the board "broken" is not a valid scene: /, link: /^The file of the board "link" cannot be read: /, double: /^The board "double" has elements that a write would lose .* run `pairsketch lint` /, nameless: /^The board "nameless" has elements that a write would lose /,
      };
      for (const [slug, pattern] of Object.entries(wanted)) {
        const before = await readFile(path.join(dir, `${slug}.excalidraw`), 'utf8').catch(() => null);
        for (const [tool, item] of [[addElements, { kind: 'text', text: 'x' }], [changeElements, { id: 'a', x: 1 }], [eraseFrom, 'a']]) await refused(tool(dir, slug, [item], signal), pattern);
        assert.equal(await readFile(path.join(dir, `${slug}.excalidraw`), 'utf8').catch(() => null), before);
      }
      assert.deepEqual(await leftovers(dir), []);
    });
  });

  test('a directory that cannot be written, or is gone: the code of the error and what to do, no path', { skip: root }, async () => {
    await withBoard({ elements: [box('a', 0)] }, async ({ add, dir }) => {
      await chmod(dir, 0o500);
      try {
        for (const [slug, work] of [['plan', () => add({ kind: 'rectangle' })], ['new', () => createBoard(dir, 'new')]]) await refused(work(), new RegExp(`^The board "${slug}" could not be written \\(EACCES\\), so nothing was: ask the human to check that this user can write `));
        await refused(add({ kind: 'arrow', from: 'a', to: 'b' }), /no element with id "b"/);
      } finally {
        await chmod(dir, 0o700);
      }
      await rm(dir, { recursive: true });
      await refused(add({ kind: 'rectangle' }), /^There is no board "plan"/);
      await refused(createBoard(dir, 'new'), /^The board "new" could not be written \(ENOENT\)/);
      await mkdir(dir);
    });
  });

  test('a board that would be larger than what pairsketch opens is refused', async () => {
    await withBoard({ elements: [box('a', 0, { customData: 'x'.repeat(32 * 1024 * 1024 - 1500) })] }, async ({ add, file }) => {
      const before = (await stat(file)).size;
      await refused(add({ kind: 'text', text: 'x'.repeat(4000) }), /^The board "plan" would be larger than 32 MiB, which pairsketch does not open, so nothing was written: /);
      assert.equal((await stat(file)).size, before);
    });
  });

  test('no error of the lint that was not there before, on a board that has every kind of trouble', async () => {
    const elements = [
      box('a', 3, { boundElements: [{ id: 'nobody', type: 'arrow' }, { id: 'l', type: 'text' }, 7] }), textEl('l', 'x', { index: idx(3), container: 'a' }), textEl('one-sided', 'x', { index: 'zzz', container: 'b' }),
      box('b', 1, { x: 400 }), box('arr', 0, { type: 'arrow', points: [[5, 5], [80, 5]], startBinding: { elementId: 'a' }, endBinding: { elementId: 'ghost' } }), box('i', 9, { type: 'image', y: 400 }), box('f', 8, { type: 'frame', index: undefined, y: 800, width: 900, height: 900 }), box('in', 7, { y: 900, frameId: 'f' }),
    ];
    await withBoard({ elements }, async ({ add, change, erase, dir }) => {
      const errors = async () => {
        const { stdout } = await runCli(['lint', '--check', dir]);
        return stdout.split('\n').filter((line) => line.includes(': error ')).map((line) => line.replace(/ [^ ]*$/, ''));
      };
      let before = await errors();
      assert.ok(before.length > 5);
      for (const work of [
        () => add({ kind: 'rectangle', id: 'n', label: 'new', x: 900 }, { kind: 'arrow', id: 'n-b', from: 'n', to: 'b' }, { kind: 'text', text: 'free' }),
        () => change({ id: 'a', x: 50, label: 'longer label' }, { id: 'b', y: 70, label: 'B' }, { id: 'n', label: '' }, { id: 'in', label: 'framed' }, { id: 'i', width: 20 }),
        () => erase('b', 'f', 'n-b'),
        () => erase('a', 'arr'),
      ]) {
        await work();
        const after = await errors();
        assert.deepEqual(after.filter((line) => !before.includes(line)), []);
        assert.ok(after.length <= before.length);
        before = after;
      }
    });
  });

  test('a malformed order key that sorts high, on the last element: a new element is refused, until `lint --fix`', async () => {
    const unsorted = async (file) => lintScene(await readJson(file)).filter(({ rule }) => rule !== 'index/malformed');
    for (const key of ['b1', 'z1', 'zzz', 'a1x0']) {
      await withBoard({ elements: [box('a', 0), rect('b', { index: key, x: 300 }), box('none', 0, { index: undefined, x: 600 }), box('blank', 0, { index: '', x: 900 })] }, async ({ add, change, erase, file, dir, elements }) => {
        const before = await readFile(file, 'utf8');
        const said = new RegExp(`^The board "plan" has a malformed order key \\("${key}", the "index" of "b"\\) that a new element cannot sort after, so nothing was written: run \`pairsketch lint --fix\` on its file, or ask the human to, then call this tool again\\.$`);
        await refused(add({ kind: 'rectangle', id: 'n' }), said);
        await refused(change({ id: 'a', x: 5 }, { id: 'b', label: 'L' }), said);
        assert.equal(await readFile(file, 'utf8'), before);
        // What makes no element needs no key.
        await change({ id: 'a', x: 5 });
        await erase('none');
        assert.deepEqual((await unsorted(file)).map(({ rule }) => rule), ['index/missing', 'index/missing']);

        assert.equal((await runCli(['lint', '--fix', path.join(dir, 'plan.excalidraw')])).code, 0);
        await add({ kind: 'rectangle', id: 'n' });
        await change({ id: 'b', label: 'L' });
        assert.deepEqual([idsOf(await elements()), lintScene(await readJson(file))], [['a', 'b', 'b-label', 'none', 'blank', 'n'], []]);
      });
    }
  });

  test('a malformed order key that a new element sorts after, or that is not below it, refuses nothing', async () => {
    for (const elements of [
      [box('a', 3), rect('b', { index: 'a1x0' })],
      [rect('b', { index: 'zzz' }), box('a', 3)],
      [box('a', 3), rect('b', { index: '' })],
    ]) {
      await withBoard({ elements }, async ({ add, file }) => {
        const before = lintScene({ elements });
        await add({ kind: 'rectangle', id: 'n', label: 'L' });
        assert.deepEqual([lintScene(await readJson(file)), (await readJson(file)).elements.slice(2).map(({ index }) => index)], [before, ['a4', 'a5']]);
      });
    }
  });
});

describe('what the answer tells', () => {
  test('the ids that were added, labels included, and who is inside a frame without being in it', async () => {
    await withBoard({ elements: [box('f', 0, { type: 'frame', width: 500, height: 300 })] }, async ({ add }) => {
      assert.equal(await add({ kind: 'rectangle', id: 'in', x: 10, y: 10, label: 'API' }, { kind: 'rectangle', id: 'out', x: 900, y: 10 }, { kind: 'arrow', from: 'in', to: 'out' }, { kind: 'text', text: 'note', x: 10, y: 200 }), [
        'Added to "plan": "in", "in-label", "out", "arrow-in-out", "text-note".',
        'Inside a frame without being members of it, so they will not follow when it is moved: "in", "text-note".',
      ].join('\n'));
    });
  });

  test('what was changed, the arrows that followed or could not, and what leaves its frame or is cut by it', async () => {
    const framed = { frameId: 'f' };
    const arrow = (id, n, from, to, over) => box(id, n, { type: 'arrow', x: 164, y: 30, width: 32, height: 0, points: [[0, 0], [32, 0]], startBinding: { elementId: from, focus: 0, gap: 4 }, endBinding: { elementId: to, focus: 0, gap: 4 }, ...over });
    await withBoard({ elements: [box('f', 0, { type: 'frame', width: 500, height: 300 }), box('a', 1, framed), box('b', 2, { x: 200, ...framed }), box('c', 3, { x: 900 }), arrow('ab', 4, 'a', 'b', framed), arrow('elbow', 5, 'b', 'c', { elbowed: true })] }, async ({ change, elements }) => {
      assert.equal(await change({ id: 'b', x: 450 }, { id: 'a', stroke: '#111111' }), [
        'Changed on "plan": "b", "a".',
        'Arrows that followed: "ab".',
        'Arrows that could not follow (with corners, turned, or between shapes too close) and stay as they were: "elbow".',
        'Cut by the edge of their frame: "b".',
      ].join('\n'));
      assert.equal(await change({ id: 'b', x: 600 }, { id: 'c', x: 10, y: 200 }, { id: 'ab', stroke: '#333333' }), [
        'Changed on "plan": "b", "c", "ab".',
        'Arrows that followed: "ab".',
        'Arrows that could not follow (with corners, turned, or between shapes too close) and stay as they were: "elbow".',
        'No longer inside their frame, though still members of it: "b".',
        'Cut by the edge of their frame: "ab".',
        'Inside a frame without being members of it, so they will not follow when it is moved: "c".',
      ].join('\n'));
      assert.equal(findEl(await elements(), 'b').frameId, 'f');
      assert.equal(await change({ id: 'b', stroke: '#222222' }, { id: 'elbow', stroke: '#222222' }), 'Changed on "plan": "b", "elbow".', 'the frames are told of when something moved');
    });
  });

  test('a label is told of with its shape, not by itself', async () => {
    await withBoard({ elements: [box('f', 0, { type: 'frame', width: 500, height: 300 }), box('a', 1, { x: 10, y: 10, boundElements: [{ id: 'l', type: 'text' }] }), textEl('l', 'x', { index: idx(2), container: 'a', x: 20, y: 20 })] }, async ({ change }) => {
      assert.equal(await change({ id: 'l', text: 'longer' }), 'Changed on "plan": "l".');
    });
  });

  test('with two live labels on a shape, the one that was named is changed and told of, and the other is told of when it moved', async () => {
    const shape = box('s', 0, { boundElements: [{ id: 'human', type: 'text' }] });
    const boards = [['agent', 'human'], ['human', 'agent']].map((ids) => [shape, ...ids.map((id, n) => textEl(id, id, { index: idx(n + 1), container: 's', x: 48, y: 18, width: 65, height: 25 }))]);
    const oneSided = ['`pairsketch lint` says of these elements:', 'error binding/asymmetric "agent": one-sided binding: containerId is "s" but that container does not list this text; set both sides or neither'];
    for (const [item, wanted, labels] of [
      [{ id: 'human', text: 'HUMAN' }, ['Changed on "plan": "human".'], { human: ['HUMAN', 44], agent: ['agent', 48] }],
      [{ id: 'agent', text: 'AGENT' }, ['Changed on "plan": "agent".', ...oneSided], { human: ['human', 48], agent: ['AGENT', 44] }],
      [{ id: 's', label: 'HUMAN' }, ['Changed on "plan": "s".'], { human: ['HUMAN', 44], agent: ['agent', 48] }],
      [{ id: 's', x: 100 }, ['Changed on "plan": "s".', ...oneSided], { human: ['human', 148], agent: ['agent', 148] }],
      [{ id: 's', label: '' }, ['Changed on "plan": "s".'], {}],
    ]) {
      for (const elements of boards) {
        await withBoard({ elements }, async (board) => {
          const about = `${JSON.stringify(item)}, ${idsOf(elements)}`;
          assert.equal(await board.change(item), wanted.join('\n'), about);
          const live = (await board.elements()).filter(({ containerId, isDeleted }) => containerId === 's' && !isDeleted);
          assert.deepEqual(Object.fromEntries(live.map(({ id, text, x }) => [id, [text, x]])), labels, about);
        });
      }
    }
  });

  test('a text that makes its shape larger is told of in the same words, by the id of the label as by its shape', async () => {
    const text = 'a very long label that grows its shape';
    const arrow = (id, n, over) => box(id, n, { type: 'arrow', x: 264, y: 30, width: 732, height: 0, points: [[0, 0], [732, 0]], startBinding: { elementId: 's', focus: 0, gap: 4 }, endBinding: { elementId: 'far', focus: 0, gap: 4 }, ...over });
    const follow = ['Arrows that followed: "ab".', 'Arrows that could not follow (with corners, turned, or between shapes too close) and stay as they were: "elbow".'];
    const lint = ['`pairsketch lint` says of these elements:', 'error binding/dangling "s": boundElements references "ghost" (absent)'];
    for (const [shape, frame, told] of [
      [{ frameId: 'f' }, { width: 300 }, 'Cut by the edge of their frame: "s".'],
      [{ frameId: 'f' }, { x: 5000 }, 'No longer inside their frame, though still members of it: "s".'],
      [{}, { width: 900 }, 'Inside a frame without being members of it, so they will not follow when it is moved: "s".'],
    ]) {
      const elements = [
        box('f', 0, { type: 'frame', height: 200, ...frame }), box('s', 1, { x: 100, boundElements: [{ id: 'l', type: 'text' }, { id: 'ghost', type: 'arrow' }], ...shape }), textEl('l', 'x', { index: idx(2), container: 's' }),
        box('far', 3, { x: 1000 }), arrow('ab', 4), arrow('elbow', 5, { elbowed: true }), box('still', 6, { x: 10, y: 10, width: 5, height: 5 }),
      ];
      for (const [id, change] of [['s', { id: 's', label: text }], ['l', { id: 'l', text }]]) {
        await withBoard({ elements }, async (board) => {
          assert.equal(await board.change(change), [`Changed on "plan": "${id}".`, ...follow, told, ...lint].join('\n'));
          assert.equal(findEl(await board.elements(), 's').width, 511);
        });
      }
    }
  });

  test('what was erased, the arrows that stay, and what is out of its frame', async () => {
    await withBoard({ elements: [box('f', 0, { type: 'frame' }), box('a', 1, { frameId: 'f' }), box('b', 2, { x: 300 })] }, async ({ add, erase }) => {
      await add({ kind: 'arrow', id: 'ab', from: 'a', to: 'b' });
      assert.equal(await erase('b', 'f'), 'Erased from "plan": "b", "f".\nArrows that stay, no longer bound to what was erased: "ab".\nElements that stay, out of the erased frame: "a".');
    });
  });

  test('the diagnostics of the elements that the call touched, and of no other', async () => {
    const narrow = (id, n, over) => textEl(id, 'a very long text', { index: idx(n), width: 10, ...over });
    await withBoard({ elements: [narrow('mine', 0), narrow('other', 1), box('shot', 2, { type: 'image', fileId: 'shot.png' }), box('else', 3, { type: 'image', fileId: 'else.png' })] }, async ({ change, dir }) => {
      assert.equal(await change({ id: 'mine', stroke: '#111111' }, { id: 'shot', width: 90 }), [
        'Changed on "plan": "mine", "shot".',
        '`pairsketch lint` says of these elements:',
        'warn text/width-underflow "mine": text needs about 170px but its box is 10px wide',
        'error image/missing "shot": no picture "shot.png" in plan.images or in the drawing',
      ].join('\n'));
      const { stdout } = await runCli(['lint', path.join(dir, 'plan.excalidraw')]);
      assert.ok(stdout.includes('error image/missing [shot] no picture "shot.png" in plan.images or in the drawing'), 'the words of the command');
    });
  });

  test('an answer has a limit, whatever the ids and the number of diagnostics', async () => {
    const long = (n) => `${n}-${'x'.repeat(5000)}`;
    const elements = Array.from({ length: 60 }, (_, n) => textEl(long(n), 'a very long text', { index: idx(n), width: 10 }));
    await withBoard({ elements }, async ({ change }) => {
      const text = await change(...elements.map(({ id }) => ({ id, stroke: '#111111' })));
      assert.ok(text.length <= MAX_ANSWER, `${text.length}`);
      assert.equal(text.split('\n').filter((line) => line.startsWith('warn ')).length, 50);
      assert.match(text, /\nand 10 more\.$/);
    });
  });

  test('a line names 200 ids at most, and the whole is cut at the limit', async () => {
    const long = (kind, n) => `${kind}-${n}-${'x'.repeat(200)}`;
    const many = (count, make) => Array.from({ length: count }, (_, n) => make(n));
    const elements = [box('f', 0, { type: 'frame', width: 9000, height: 9000 }), box('a', 1, { x: 9900 }), ...many(203, (n) => box(long('in', n), 2, { index: `c${100 + n}`, frameId: 'f' })), ...many(203, (n) => box(long('arrow', n), 3, { index: `c${400 + n}`, type: 'arrow', points: [[0, 0], [160, 60]], startBinding: { elementId: 'a', focus: 0, gap: 4 } }))];
    await withBoard({ elements }, async ({ erase }) => {
      const text = await erase('a');
      assert.match(text, /"arrow-199-x+\.\.\." and 3 more\.$/);
      assert.equal(text.split('"arrow-').length - 1, 200);
    });
    await withBoard({ elements }, async ({ erase }) => {
      const text = await erase('a', 'f');
      assert.equal(text.length, MAX_ANSWER);
      assert.ok(text.endsWith('...'));
    });
  });

  test('an arrow may name an element that comes before it, by the id that was given', async () => {
    await withBoard({ elements: [] }, async ({ add, elements }) => {
      await add({ kind: 'rectangle', id: 'a' }, { kind: 'rectangle', id: 'b' }, { kind: 'arrow', id: 'ab', from: 'a', to: 'b' });
      const [a, b, ab] = await elements();
      assert.deepEqual(idsOf([a, b, ab]), ['a', 'b', 'ab']);
      assert.deepEqual([b.x, ab.points], [220, [[0, 0], [52, 0]]]);
      assert.deepEqual([a, b].map(({ boundElements }) => boundElements), [[{ id: 'ab', type: 'arrow' }], [{ id: 'ab', type: 'arrow' }]]);
    });
  });
});

test('the error of a fault of this program is not told as a trouble of the disk', async () => {
  await withBoard({ elements: [] }, async ({ dir }) => {
    await assert.rejects(addElements(dir, 'plan', null, signal), TypeError);
    await writeFile(path.join(dir, 'x'), '');
    assert.deepEqual(await leftovers(dir), []);
  });
});

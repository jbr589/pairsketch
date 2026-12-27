// `read_board` and `list_boards`: what an agent is told of the files.

import assert from 'node:assert/strict';
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import { describeBoard, describeBoards, MAX_ANSWER } from '../../../src/mcp/read.mjs';
import { Refusal } from '../../../src/mcp/refusal.mjs';
import { rect, textEl } from '../../fixtures/unit/builders.mjs';
import { seedBoard, withDir } from '../../fixtures/unit/cli-harness.mjs';

const box = (id, over = {}) => rect(id, { strokeColor: '#1e1e1e', backgroundColor: '#ffd8a8', ...over });
const parse = (answer) => answer.split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line));
const withBoard = (elements, fn, appState = {}) => withDir(async ({ dir }) => {
  await seedBoard(dir, 'plan', { elements, appState });
  return fn(dir);
});
const refused = (work, pattern) => assert.rejects(work, (error) => error instanceof Refusal && pattern.test(error.message));

describe('read_board', () => {
  test('the title, then each live element in the order of the stack, with the fields of its type', async () => {
    const elements = [
      box('box-api', { x: 10.126, y: -5, boundElements: [{ id: 'label', type: 'text' }] }),
      textEl('label', 'API\n"v2"', { container: 'box-api', strokeColor: '#e03131', backgroundColor: 'transparent' }),
      box('gone', { isDeleted: true }),
      box('arrow', { type: 'arrow', x: 100, y: 50, width: 80, height: 20, points: [[0, 0], [40, 5], [80, -20]], startBinding: { elementId: 'box-api', focus: 0, gap: 1 }, endBinding: null }),
      box('line', { type: 'line', x: 1, y: 2, points: [[0, 0], [3, 4]] }),
      box('shot', { type: 'image', fileId: 'shot.png' }),
      box('bare', { type: 'image', fileId: null }),
      box('frame', { type: 'frame', name: 'Part 1' }),
    ];
    await withBoard(elements, async (dir) => {
      const answer = await describeBoard(dir, 'plan', 0);
      assert.equal(answer.split('\n')[0], 'Board "plan", title "Release \\"plan\\"": 7 live elements, from the bottom of the stack to the top.');
      const common = { width: 160, height: 60, strokeColor: '#1e1e1e', backgroundColor: '#ffd8a8' };
      assert.deepEqual(parse(answer), [
        { id: 'box-api', type: 'rectangle', x: 10.13, y: -5, ...common },
        { id: 'label', type: 'text', x: 0, y: 0, width: 400, height: 25, strokeColor: '#e03131', backgroundColor: 'transparent', text: 'API\n"v2"', containerId: 'box-api' },
        { id: 'arrow', type: 'arrow', x: 100, y: 50, ...common, width: 80, height: 20, start: { x: 100, y: 50, elementId: 'box-api' }, end: { x: 180, y: 30 } },
        { id: 'line', type: 'line', x: 1, y: 2, ...common, start: { x: 1, y: 2 }, end: { x: 4, y: 6 } },
        { id: 'shot', type: 'image', x: 0, y: 0, ...common, fileId: 'shot.png' },
        { id: 'bare', type: 'image', x: 0, y: 0, ...common, fileId: null },
        { id: 'frame', type: 'frame', x: 0, y: 0, ...common, name: 'Part 1' },
      ]);
      assert.equal(answer.split('\n').length, 8, 'nothing else is said');
    }, { name: 'Release "plan"' });
  });

  test('an iframe is only counted, a deleted one not even that', async () => {
    const frame = (id, over) => box(id, { type: 'iframe', link: 'https://hidden.example', customData: { generationData: { html: '<b>secret</b>' } }, ...over });
    await withBoard([box('a'), frame('f1'), frame('f2'), frame('f3', { isDeleted: true })], async (dir) => {
      const answer = await describeBoard(dir, 'plan', 0);
      assert.deepEqual(answer.split('\n').slice(0, 2), [
        'Board "plan", title "plan": 1 live element, from the bottom of the stack to the top.',
        '2 iframe elements are left out: pairsketch never shows one.',
      ]);
      assert.deepEqual(parse(answer).map(({ id }) => id), ['a']);
      assert.ok(!/f1|hidden|secret/.test(answer), answer);
    });
  });

  test('a link is given when a browser may follow it, and only then', async () => {
    await withBoard([
      box('good', { link: 'https://example.org/a' }), box('bad', { link: 'java\u200bscript:alert(1)' }), box('odd', { link: 3 }),
    ], async (dir) => {
      const answer = await describeBoard(dir, 'plan', 0);
      assert.deepEqual(parse(answer).map((element) => element.link), ['https://example.org/a', undefined, undefined]);
      assert.ok(!answer.includes('alert'), answer);
    });
  });

  test('fields of the wrong type do not break the answer', async () => {
    await withBoard([
      box('odd', { type: 'arrow', x: '1', y: null, width: {}, strokeColor: 7, points: 'none', startBinding: 'x' }),
      box('short', { type: 'arrow', points: [] }), textEl('t', 5), box('i', { type: 'image', fileId: {} }),
    ], async (dir) => {
      const [odd, short, text, image] = parse(await describeBoard(dir, 'plan', 0));
      assert.deepEqual(odd, { id: 'odd', type: 'arrow', x: null, y: null, width: null, height: 60, backgroundColor: '#ffd8a8', start: { x: null, y: null }, end: { x: null, y: null } });
      assert.deepEqual([short.start, 'text' in text, image.fileId], [{ x: null, y: null }, false, null]);
    }, { name: 12 });
  });

  test('a long board comes in answers of 40,000 characters at most; following "after" gives every element once', async () => {
    const elements = Array.from({ length: 900 }, (_, n) => box(`box-${n}`, { index: `a${n}`, link: `https://example.org/${'x'.repeat(n % 60)}` }));
    await withBoard(elements, async (dir) => {
      const seen = [];
      let after = 0;
      let answers = 0;
      for (;;) {
        const answer = await describeBoard(dir, 'plan', after);
        answers += 1;
        assert.ok(answer.length <= 40_000, `${answer.length}`);
        const given = parse(answer);
        seen.push(...given.map(({ id }) => id));
        const last = answer.split('\n').at(-1);
        const next = /^(\d+) elements? (?:is|are) left: call read_board again with "after": (\d+)\.$/.exec(last);
        if (next === null) {
          assert.equal(last, JSON.stringify(given.at(-1)));
          break;
        }
        assert.ok(answer.length > 39_000, `an answer that is not the last is full: ${answer.length}`);
        assert.equal(Number(next[1]), 900 - seen.length);
        assert.equal(Number(next[2]), seen.length);
        after = Number(next[2]);
      }
      assert.ok(answers >= 4);
      assert.deepEqual(seen, elements.map(({ id }) => id));
    });
  });

  test('an element too long by itself is cut and says so; the others are whole', async () => {
    const quotes = '"'.repeat(60_000);
    await withBoard([box('a'), textEl('long', 'x'.repeat(60_000)), textEl('quoted', quotes), box('b'), box('i'.repeat(50_000))], async (dir) => {
      const all = [];
      for (let after = 0; after < 5;) {
        const answer = await describeBoard(dir, 'plan', after);
        assert.ok(answer.length <= MAX_ANSWER, `${answer.length}`);
        const given = parse(answer);
        assert.ok(given.length > 0);
        all.push(...given);
        after += given.length;
      }
      assert.equal(all.length, 5);
      assert.deepEqual(all.map((element) => element.cut?.replace(/\d+/, 'N')), [
        undefined, ...Array(2).fill('this element is too long for one answer: its texts are cut at N characters, the file has them whole'), undefined,
        'this element is too long for one answer: its texts are cut at N characters, the file has them whole',
      ]);
      assert.equal(all[1].text, 'x'.repeat(20_000));
      assert.equal(all[2].text, quotes.slice(0, 4000));
    });
  });

  test('an element whose texts are all too long is cut shorter still, so that the next ones can be reached', async () => {
    const quotes = '"'.repeat(9_000);
    const long = textEl('long', quotes, { strokeColor: quotes, backgroundColor: quotes, containerId: quotes, link: `https://example.com/${quotes}` });
    await withBoard([{ ...long, id: quotes }, box('b')], async (dir) => {
      const [first] = parse(await describeBoard(dir, 'plan', 0));
      assert.equal(first.text, quotes.slice(0, 100));
      assert.match(first.cut, /cut at 100 characters/);
      assert.deepEqual(parse(await describeBoard(dir, 'plan', 1)).map(({ id }) => id), ['b']);
    });
  });

  test('an element that just fits an answer of its own is not cut', async () => {
    await withBoard([box('a'), textEl('long', 'x'.repeat(39_000))], async (dir) => {
      const [whole] = parse(await describeBoard(dir, 'plan', 1));
      assert.equal(whole.text.length, 39_000);
      assert.equal('cut' in whole, false);
    });
  });

  test('a very long title is cut, on both tools', async () => {
    await withBoard([], async (dir) => {
      const cut = `"${'t'.repeat(200)}..."`;
      assert.equal(await describeBoard(dir, 'plan', 0), `Board "plan", title ${cut}: 0 live elements, from the bottom of the stack to the top.`);
      assert.equal((await describeBoards(dir)).split('\n')[1], `plan: ${cut}`);
    }, { name: 't'.repeat(50_000) });
  });

  test('an "after" that is past the end is refused, the last element is not', async () => {
    await withBoard([box('a'), box('b')], async (dir) => {
      const answer = await describeBoard(dir, 'plan', 1);
      assert.equal(answer.split('\n')[1], 'The first 1 are left out, as asked.');
      assert.deepEqual(parse(answer).map(({ id }) => id), ['b']);
      await refused(describeBoard(dir, 'plan', 2), /^The board "plan" has 2 elements now, so none comes after 2: call read_board again without "after"\.$/);
    });
  });

  test('a board that is missing, not a scene, or not a file: three sentences', async () => {
    await withDir(async ({ dir, root }) => {
      await seedBoard(dir, 'broken', '{"type":');
      await seedBoard(root, 'secret', { elements: [box('hidden')] });
      await symlink(path.join(root, 'secret.excalidraw'), path.join(dir, 'link.excalidraw'));
      await mkdir(path.join(dir, 'folder.excalidraw'));
      await refused(describeBoard(dir, 'nowhere', 0), /^There is no board "nowhere" in this directory: call list_boards /);
      await refused(describeBoard(dir, 'broken', 0), /^The file of the board "broken" is not a valid scene: run `pairsketch lint` on it, /);
      for (const slug of ['link', 'folder']) await refused(describeBoard(dir, slug, 0), new RegExp(`^The file of the board "${slug}" cannot be read: check that ${slug}\\.excalidraw is a regular file`));
    });
  });
});

describe('list_boards', () => {
  test('each board with its title, or its slug when it has none or cannot be read; what is not a board says why', async () => {
    await withDir(async ({ dir }) => {
      await seedBoard(dir, 'plan', { appState: { name: 'Release\nplan' } });
      await seedBoard(dir, 'blank', { appState: { name: '  ' } });
      await seedBoard(dir, 'broken', '{');
      await seedBoard(dir, 'Bad Name', {});
      await writeFile(path.join(dir, 'notes.txt'), 'x');
      assert.equal(await describeBoards(dir), [
        '3 boards, each with its title:', 'blank: "blank"', 'broken: "broken"', 'plan: "Release\\nplan"',
        'not a board: "Bad Name.excalidraw" (file name is not a valid slug)',
      ].join('\n'));
    });
  });

  test('an empty directory says how to make a board; one that is gone is refused', async () => {
    await withDir(async ({ dir }) => {
      assert.equal(await describeBoards(dir), 'No board in this directory: `pairsketch new <slug> --dir <dir>` makes one.');
      await rm(dir, { recursive: true });
      await refused(describeBoards(dir), /^The directory of the boards cannot be read: check /);
    });
  });

  test('a very long list is cut, and says how many are left', async () => {
    await withDir(async ({ dir }) => {
      const name = 't'.repeat(200);
      await Promise.all(Array.from({ length: 300 }, (_, n) => seedBoard(dir, `b${String(n).padStart(3, '0')}`, { appState: { name } })));
      const answer = await describeBoards(dir);
      const lines = answer.split('\n');
      assert.ok(answer.length <= 40_000 && answer.length > 39_000, `${answer.length}`);
      assert.equal(lines.at(-1), `${300 - (lines.length - 2)} more are not listed: list the directory itself.`);
    });
  });
});

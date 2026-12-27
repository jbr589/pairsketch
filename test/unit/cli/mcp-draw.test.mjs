// The tools that draw through the real command, and the turns of the real writers of a board:
// `pairsketch mcp`, `add`, `lint --fix` and `serve`.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  readdir, readFile, unlink, writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { lockPathOf } from '../../../src/server/files.mjs';
import { findEl, idsOf, idx, PACKAGE_ROOT, rect } from '../../fixtures/unit/builders.mjs';
import {
  readJson, readText, runCli, seedBoard, withDir,
} from '../../fixtures/unit/cli-harness.mjs';
import { keepBusy, leaveLock, leftovers } from '../../fixtures/unit/lock-kit.mjs';
import {
  FORMS, isSocket, refusal, startMcp, withClient, withServe,
} from '../../fixtures/unit/mcp-kit.mjs';
import { sceneText, sleep, subscribe, until } from '../../fixtures/unit/server-harness.mjs';
import { nextView, postPicture } from '../../fixtures/unit/view-kit.mjs';

const box = (id, n, over = {}) => rect(id, { index: idx(n), ...over });
const scene = { elements: [box('box-a', 0)], appState: { name: 'Plan' } };
const liveIds = async (file) => idsOf((await readJson(file)).elements.filter(({ isDeleted }) => !isDeleted)).sort();
const said = (result) => {
  assert.notEqual(result.isError, true, JSON.stringify(result));
  assert.deepEqual(result.content.map(({ type }) => type), ['text']);
  return result.content[0].text;
};
const update = (client, elements, seq) => client.send({ type: 'update', slug: 'plan', appState: {}, elements, seq });
const saved = (client, seq, ms) => client.waitFor((message) => message.type === 'saved' && message.seq >= seq, { ms });

describe('D1 D2 D3 D5 the tools that draw', () => {
  for (const form of Object.keys(FORMS)) {
    test(`a client that opens with ${form} creates, draws, changes and erases, without \`serve\` and with it`, async () => {
      await withDir(async ({ dir }) => {
        const file = path.join(dir, 'plan.excalidraw');
        const work = async (call) => {
          assert.equal(said(await call('add_elements', {
            slug: 'plan',
            elements: [
              { type: 'rect', id: 'api', x: 0, y: 0, label: 'API', stroke: '#1971c2', background: '#A5D8FF' }, { type: 'rectangle', id: 'plain', x: 0, y: 200, background: 'transparent' },
              { type: 'ellipse', id: 'cache', x: 400, y: 0, width: 200, height: 100 }, { type: 'diamond', id: 'ok', x: 400, y: 300 },
              { type: 'text', id: 'note', text: 'Draft', stroke: '#e03131' }, { type: 'arrow', id: 'link', from: 'api', to: 'cache', stroke: '#2f9e44' },
            ],
          })), 'Added to "plan": "api", "api-label", "plain", "cache", "ok", "note", "link".');
          const { elements } = await readJson(file);
          assert.deepEqual(elements.map(({ type }) => type), ['rectangle', 'text', 'rectangle', 'ellipse', 'diamond', 'text', 'arrow']);
          assert.deepEqual(['api', 'note', 'link', 'ok'].map((id) => findEl(elements, id).strokeColor), ['#1971c2', '#e03131', '#2f9e44', '#1e1e1e']);
          assert.deepEqual(['api', 'plain'].map((id) => findEl(elements, id).backgroundColor), ['#A5D8FF', 'transparent']);
          assert.equal(said(await call('change_elements', { slug: 'plan', changes: [{ id: 'api', y: 100, label: 'Gateway' }, { id: 'note', text: 'Final', x: 5 }] })), 'Changed on "plan": "api", "note".\nArrows that followed: "link".');
          const after = (await readJson(file)).elements;
          assert.deepEqual([findEl(after, 'api').y, findEl(after, 'api-label').text, findEl(after, 'note').text, findEl(after, 'note').x], [100, 'Gateway', 'Final', 5]);
          assert.equal(said(await call('erase_elements', { slug: 'plan', ids: ['api', 'note', 'plain', 'ok'] })), 'Erased from "plan": "api", "api-label", "note", "plain", "ok".\nArrows that stay, no longer bound to what was erased: "link".');
          assert.deepEqual(await liveIds(file), ['cache', 'link']);
          assert.equal((await runCli(['lint', '--check', dir])).code, 0);
          said(await call('erase_elements', { slug: 'plan', ids: ['cache', 'link'] }));
        };
        await withClient(dir, form, async (call) => {
          assert.equal(said(await call('create_board', { slug: 'plan', title: 'Plan' })), 'Created the empty board "plan". The human finds it in the list of the boards.');
          assert.match(refusal(await call('create_board', { slug: 'plan' })), /^There is already a board "plan": /);
          said(await call('create_board', { slug: 'blank', title: '  ' }));
          assert.deepEqual((await readJson(path.join(dir, 'blank.excalidraw'))).appState, {});
          await work(call);
          // The ids that were erased stay taken: a board of its own for the second round.
          await writeFile(file, sceneText([]));
          await withServe(dir, async ({ token, env }) => {
            const { client } = await subscribe(env, 'plan', { token });
            await work(call);
            await client.waitScene(({ elements }) => elements.length === 7 && elements.every(({ isDeleted }) => isDeleted), { label: 'the page has it all' });
          });
        });
        assert.deepEqual(await leftovers(dir), []);
      });
    });
  }

  test('an unknown field, a wrong type, a bad slug, a list too short or too long: refused, named, and nothing is written', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'plan', scene);
      const before = await readText(file);
      await withServe(dir, async ({ token }) => {
        await withClient(dir, '2026-07-28', async (call) => {
          const add = (...elements) => ['add_elements', { slug: 'plan', elements }];
          const change = (...changes) => ['change_elements', { slug: 'plan', changes }];
          const good = { type: 'rect' };
          const cases = [
            ...['add_elements', 'change_elements', 'erase_elements', 'create_board'].flatMap((name) => [undefined, 7, '../plan', 'Plan', 'plan.excalidraw', 'a'.repeat(65)].map((slug) => [name, { slug, elements: [good], changes: [{ id: 'box-a', x: 1 }], ids: ['box-a'] }, /slug: must be the name of a board/])),
            ['create_board', { slug: 'new', path: '/tmp' }, /: leave out the unknown field: this tool takes only "slug" and "title"$/],
            ['create_board', { slug: 'new', title: 7 }, /title: must be a text$/],
            ['create_board', { slug: 'new', title: 'x'.repeat(201) }, /title: must have 200 characters at most$/],
            ['add_elements', { slug: 'plan', elements: [good], dir: '/' }, /this tool takes only "slug" and "elements"$/],
            ['change_elements', { slug: 'plan', changes: [{ id: 'box-a', x: 1 }], dir: '/' }, /this tool takes only "slug" and "changes"$/],
            ['erase_elements', { slug: 'plan', ids: ['box-a'], dir: '/' }, /this tool takes only "slug" and "ids"$/],
            ...[['add_elements', 'elements', good], ['change_elements', 'changes', { id: 'box-a', x: 1 }], ['erase_elements', 'ids', 'box-a']].flatMap(([name, field, item]) => [
              [name, { slug: 'plan' }, new RegExp(`${field}: must be a list of `)],
              [name, { slug: 'plan', [field]: item }, new RegExp(`${field}: must be a list of `)],
              [name, { slug: 'plan', [field]: [] }, new RegExp(`${field}: must have one of the .* at least$`)],
              [name, { slug: 'plan', [field]: Array(101).fill(item) }, new RegExp(`${field}: must have 100 items at most: make several calls$`)],
            ]),
            [...add(good, { type: 'hexagon' }), /elements\.1\.type: must be "rect", "ellipse", "diamond", "text" or "arrow"$/],
            [...add({}), /elements\.0\.type: must be "rect", /],
            [...add('rect'), /elements\.0: must be an object whose "type" must be "rect"/],
            [...add({ type: 'image', file: 'x.png' }), /elements\.0\.type: must be /],
            [...add({ ...good, text: 'x', points: [] }), /elements\.0: leave out "text", "points": it takes only "type", "id", "x", "y", "width", "height", "label", "stroke", "background"$/],
            [...add({ type: 'text', text: 'x', label: 'x' }), /elements\.0: leave out "label": it takes only "type", "id", "x", "y", "text", "stroke"$/],
            [...add({ type: 'arrow', from: 'a', to: 'b', x: 1 }), /elements\.0: leave out "x": it takes only "type", "id", "from", "to", "stroke"$/],
            [...add(good, { ...good, x: '1' }), /elements\.1\.x: must be a finite number$/],
            [...add({ ...good, y: null }), /elements\.0\.y: must be a finite number$/],
            [...add({ ...good, x: 1e300 }), /elements\.0\.x: must be 10000000 at most$/],
            [...add({ ...good, y: -1e300 }), /elements\.0\.y: must be -10000000 at least$/],
            [...add({ ...good, width: 0 }), /elements\.0\.width: must be more than 0$/],
            [...add({ ...good, height: 1e300 }), /elements\.0\.height: must be 10000000 at most$/],
            [...add({ ...good, label: '' }), /elements\.0\.label: must not be empty$/],
            [...add({ type: 'text', text: '' }), /elements\.0\.text: must not be empty$/],
            [...add({ type: 'text' }), /elements\.0\.text: must be a text$/],
            [...add({ type: 'arrow', from: 'box-a' }), /elements\.0\.to: must be the id of an element, a text$/],
            ...['', 'a b', '-a', 'a'.repeat(65), 7].map((id) => [...add({ ...good, id }), /elements\.0\.id: must be /]),
            ...['red', '#fff', '#12345g', 'transparent', 7].map((stroke) => [...add({ ...good, stroke }), /elements\.0\.stroke: must be a colour like "#1e1e1e"$/]),
            ...['none', '#a5d8ff80', 7].map((background) => [...add({ ...good, background }), /elements\.0\.background: must be a colour like "#a5d8ff", or "transparent"$/]),
            [...change({ x: 1 }), /changes\.0\.id: must be the id of an element, a text$/],
            [...change({ id: 'box-a', x: 1 }, { id: 'box-a', opacity: 50 }), /changes\.1: leave out "opacity": it takes only "id", "x", /],
            [...change({ id: 'box-a', x: 1 }, { id: 'box-a' }), /changes\.1 \(id "box-a"\): there is no value to change /],
            [...change({ id: 'box-a', text: '' }), /changes\.0\.text: must not be empty$/],
            [...change({ id: 'box-a', width: -1 }), /changes\.0\.width: must be more than 0$/],
            ['erase_elements', { slug: 'plan', ids: ['box-a', 7] }, /ids\.1: must be the id of an element, a text$/],
            ['erase_elements', { slug: 'plan', ids: [''] }, /ids\.0: must be the id of an element$/],
          ];
          for (const [name, input, pattern] of cases) {
            const text = refusal(await call(name, input));
            assert.match(text, pattern, `${name} ${JSON.stringify(input).slice(0, 200)}`);
            assert.ok(!text.includes(token));
          }
          assert.equal(await readText(file), before);
          assert.deepEqual(await readdir(dir), ['plan.excalidraw']);
          assert.match(said(await call('add_elements', { slug: 'plan', elements: Array(100).fill(good) })), /^Added to "plan": "rect-shape", "rect-shape-2", /, '100 is taken');
        });
      });
    });
  });

  test('a number too large to be finite is refused', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'plan', scene);
      const before = await readText(file);
      const mcp = startMcp(dir);
      mcp.open();
      const inputs = { add_elements: '"elements":[{"type":"rect","width":1e999}]', change_elements: '"changes":[{"id":"box-a","x":-1e999}]' };
      for (const [at, [name, input]] of Object.entries(inputs).entries()) {
        mcp.send(`{"jsonrpc":"2.0","id":${at + 1},"method":"tools/call","params":{"name":"${name}","arguments":{"slug":"plan",${input}}}}`);
        const { result } = await until(() => mcp.answers().find(({ id }) => id === at + 1), { label: 'the answer' });
        assert.match(refusal(result), /\.0\.(?:width|x): must be a finite number$/);
      }
      assert.equal(await readText(file), before);
      mcp.child.stdin.end();
      await mcp.exited;
    });
  });

  test('D10 `add_elements` and `pairsketch add` write the same elements', async () => {
    await withDir(async ({ dir }) => {
      const files = await Promise.all(['by-tool', 'by-hand'].map((slug) => seedBoard(dir, slug, scene)));
      const elements = [{ type: 'rect', id: 'one', x: -4, y: 2.5, label: 'API' }, { type: 'diamond', label: 'Is it so?', width: 20 }, { type: 'ellipse' }, { type: 'text', text: 'a note' }, { type: 'arrow', from: 'one', to: 'ellipse-shape' }];
      await withClient(dir, 'initialize', async (call) => said(await call('add_elements', { slug: 'by-tool', elements })));
      for (const { type, ...values } of elements) {
        const result = await runCli(['add', 'by-hand', '--dir', dir, type, ...Object.entries(values).map(([name, value]) => `--${name}=${value}`)]);
        assert.equal(result.code, 0, result.output);
      }
      const [tool, hand] = (await Promise.all(files.map(readJson))).map((given) => given.elements.map(({ seed, versionNonce, updated, version, ...rest }) => rest));
      assert.equal(tool.length, 8);
      assert.deepEqual(tool, hand);
    });
  });
});

describe('D7 seeing what was just drawn', () => {
  test('the tab has the change before it is asked for a picture, after each tool, when nothing watches the file', async () => {
    await withDir(async ({ dir }) => {
      await seedBoard(dir, 'plan', scene);
      await withServe(dir, async ({ token, env, socketPath }) => {
        await until(() => isSocket(socketPath), { label: 'the socket' });
        const { client } = await subscribe(env, 'plan', { token });
        await withClient(dir, '2026-07-28', async (call) => {
          const steps = [
            ['add_elements', { elements: [{ type: 'rect', id: 'new', x: 300, y: 0 }] }, (elements) => findEl(elements, 'new').x === 300],
            ['change_elements', { changes: [{ id: 'new', x: 500 }] }, (elements) => findEl(elements, 'new').x === 500],
            ['erase_elements', { ids: ['new'] }, (elements) => findEl(elements, 'new').isDeleted],
          ];
          for (const [name, input, isShown] of steps) {
            const mark = client.mark();
            said(await call(name, { slug: 'plan', ...input }));
            const looking = call('view_board', { slug: 'plan' });
            const { id } = await nextView(client, mark);
            const before = client.messages.slice(mark, client.messages.findIndex((message) => message.id === id));
            assert.ok(before.some((message) => message.type === 'scene' && isShown(message.elements)), `${name}: ${JSON.stringify(before.map(({ type }) => type))}`);
            await postPicture(env, id, { token });
            assert.equal((await looking).content[0].type, 'image');
          }
        });
      }, ['--no-watch', '--poll-interval', '60000']);
    });
  });
});

describe('D8 nothing is lost', { concurrency: 2 }, () => {
  const draw = (call, id, n) => call('add_elements', { slug: 'plan', elements: [{ type: 'rect', id, x: 200 * n, y: 200, label: id }] });

  test('ten writing calls sent at once to one server are all in the file', async () => {
    await withDir(async ({ dir }) => {
      const olds = ['old-1', 'old-2', 'old-3'];
      const file = await seedBoard(dir, 'plan', { elements: olds.map((id, n) => box(id, n)) });
      await withClient(dir, '2026-07-28', async (call) => {
        const answers = await Promise.all([
          ...Array.from({ length: 6 }, (_, n) => draw(call, `n${n}`, n)),
          call('change_elements', { slug: 'plan', changes: [{ id: 'old-1', x: 77 }] }), call('change_elements', { slug: 'plan', changes: [{ id: 'old-2', y: 78 }] }),
          call('erase_elements', { slug: 'plan', ids: ['old-3'] }), call('change_elements', { slug: 'plan', changes: [{ id: 'old-1', y: 79 }] }),
        ]);
        answers.forEach(said);
      });
      const { elements } = await readJson(file);
      assert.equal(elements.length, 15);
      assert.deepEqual([findEl(elements, 'old-1').x, findEl(elements, 'old-1').y, findEl(elements, 'old-2').y, findEl(elements, 'old-3').isDeleted], [77, 79, 78, true]);
      assert.deepEqual(await leftovers(dir), []);
    });
  });

  test('shared between two servers, with `add`, `lint --fix` and the human at the same time, and still there when the tab is opened again', async () => {
    await withDir(async ({ dir }) => {
      // The two last keys are the same: something to repair.
      const file = await seedBoard(dir, 'plan', { elements: [box('a', 0), box('b', 1), box('c', 1)] });
      await withServe(dir, async ({ token, env }) => {
        const { client } = await subscribe(env, 'plan', { token });
        await withClient(dir, 'initialize', (one) => withClient(dir, '2026-07-28', async (two) => {
          let seq = 0;
          const human = (async () => {
            for (seq = 1; seq <= 12; seq += 1) {
              update(client, [box(`human-${seq}`, 10 + seq)], seq);
              await sleep(40);
            }
          })();
          const [cli, answers] = await Promise.all([
            Promise.all([runCli(['lint', '--fix', file]), ...[1, 2, 3, 4].map((n) => runCli(['add', 'plan', '--dir', dir, 'rect', '--id', `cli-${n}`]))]),
            Promise.all(Array.from({ length: 10 }, (_, n) => draw(n % 2 === 0 ? one : two, `tool-${n}`, n))),
            human,
          ]);
          for (const { code, output } of cli) assert.equal(code, 0, output);
          answers.forEach(said);
        }));
        await saved(client, 12, 10_000);
        const wanted = ['a', 'b', 'c', ...[1, 2, 3, 4].map((n) => `cli-${n}`), ...Array.from({ length: 12 }, (_, n) => `human-${n + 1}`), ...Array.from({ length: 10 }, (_, n) => [`tool-${n}`, `tool-${n}-label`]).flat()].sort();
        assert.deepEqual(await liveIds(file), wanted);
        client.close();
        await client.waitClosed();
        const { first } = await subscribe(env, 'plan', { token });
        assert.deepEqual(idsOf(first.elements).sort(), wanted);
        assert.deepEqual(await liveIds(file), wanted);
        assert.deepEqual(await leftovers(dir), []);
      });
    });
  });

  for (const [what, args] of [['add', (dir) => ['add', 'plan', '--dir', dir, 'rect', '--id', 'mine']], ['add ... image', (dir) => ['add', 'plan', '--dir', dir, 'image', '--id', 'mine', '--file', path.join(PACKAGE_ROOT, 'docs', 'demo.gif')]], ['lint --fix', (dir) => ['lint', '--fix', path.join(dir, 'plan.excalidraw')]], ['a tool', null]]) {
    test(`${what} started while another writer is at work reads what that one wrote`, async () => {
      await withDir(async ({ root, dir }) => {
        const before = [box('a', 0), box('b', 1), box('c', 1)];
        const file = await seedBoard(dir, 'plan', { elements: before });
        await leaveLock(file, '1 alive\n');
        let done = false;
        const isDone = () => { done = true; };
        const small = path.join(root, 'shot.png');
        await writeFile(small, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
        const working = args === null
          ? withClient(dir, 'initialize', (call) => draw(call, 'mine', 1)).then(said).then(isDone)
          : runCli(args(dir).map((arg) => (arg.endsWith('demo.gif') ? small : arg))).then(({ code, output }) => { assert.equal(code, 0, output); }).then(isDone);
        await sleep(1500);
        assert.equal(done, false, 'it waits for its turn');
        const written = sceneText([...before, box('human', 5)]);
        await writeFile(file, written);
        await unlink(lockPathOf(file));
        await working;
        const { elements } = await readJson(file);
        assert.ok(findEl(elements, 'human'), 'the edit of the other is there');
        assert.ok(what === 'lint --fix' ? findEl(elements, 'c').index !== idx(1) : findEl(elements, 'mine'), 'and its own');
        assert.deepEqual(await leftovers(dir), []);
      });
    });
  }
});

describe('D9 the lock of the real writers', { concurrency: true }, () => {
  test('one that was killed holds a tool, `add`, `lint --fix` and `serve` for less than 15 seconds', async () => {
    await withDir(async ({ dir }) => {
      const slugs = ['by-tool', 'by-add', 'by-lint', 'plan'];
      const files = await Promise.all(slugs.map((slug) => seedBoard(dir, slug, { elements: [box('a', 1), box('b', 1)] })));
      const source = `import { takeTurn } from ${JSON.stringify(pathToFileURL(path.join(PACKAGE_ROOT, 'src/server/files.mjs')).href)};
        for (const file of ${JSON.stringify(files)}) await takeTurn(file);
        console.log('held'); setInterval(() => {}, 1000);`;
      const child = spawn(process.execPath, ['--input-type=module', '-e', source], { stdio: ['ignore', 'pipe', 'inherit'] });
      await once(child.stdout, 'data');
      child.kill('SIGKILL');
      await once(child, 'exit');
      assert.equal((await leftovers(dir)).length, 4);
      await withServe(dir, async ({ token, env }) => {
        const { client } = await subscribe(env, 'plan', { token });
        const start = performance.now();
        update(client, [box('human', 5)], 1);
        await Promise.all([
          saved(client, 1, 15_000),
          withClient(dir, 'initialize', async (call) => said(await call('erase_elements', { slug: 'by-tool', ids: ['a'] }))),
          ...[['add', 'by-add', '--dir', dir, 'rect'], ['lint', '--fix', files[2]]].map(async (args) => {
            const { code, output } = await runCli(args);
            assert.equal(code, 0, output);
          }),
        ]);
        const took = performance.now() - start;
        assert.ok(took > 4_000 && took < 15_000, `${took} ms`);
      });
      const [tool, added, linted, served] = await Promise.all(files.map(readJson));
      assert.deepEqual([tool.elements[0].isDeleted, added.elements.length, linted.elements[1].index !== 'a1', served.elements.length], [true, 3, true, 3]);
      assert.deepEqual(await leftovers(dir), []);
    });
  });

  test('when the turn does not come: the tools refuse, `add` and `lint --fix` exit with 1, and nothing is written', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'plan', { elements: [box('a', 1), box('b', 1)] });
      const before = await readText(file);
      const free = await keepBusy(file);
      await withClient(dir, 'initialize', async (call) => {
        const [added, linted, broken, ...refusals] = await Promise.all([
          runCli(['add', 'plan', '--dir', dir, 'rect']), runCli(['lint', '--fix', file]), runCli(['add', 'plan', '--dir', dir, 'rect', '--id', 'a']),
          call('add_elements', { slug: 'plan', elements: [{ type: 'rect' }] }), call('change_elements', { slug: 'plan', changes: [{ id: 'a', x: 1 }] }), call('erase_elements', { slug: 'plan', ids: ['a'] }),
        ]);
        assert.deepEqual([added.code, added.stdout, added.stderr], [1, '', 'pairsketch add: cannot write plan: another program has kept .plan.excalidraw.lock for 15 seconds; nothing was added, try again\n']);
        assert.equal(linted.code, 1);
        assert.ok(linted.stdout.startsWith(`${file}: cannot write: another program has kept .plan.excalidraw.lock for 15 seconds\n`), linted.stdout);
        assert.deepEqual([broken.code, broken.stderr], [1, 'pairsketch add: id "a" already exists\n']);
        for (const result of refusals) assert.equal(refusal(result), 'Other programs keep writing the board "plan", so nothing was written: call this tool again in a few seconds.');
        // Reading needs no turn.
        assert.equal((await runCli(['lint', file])).code, 0);
        assert.match(said(await call('read_board', { slug: 'plan' })), /^Board "plan"/);
      });
      assert.equal(await readFile(file, 'utf8'), before);
      await free();
      assert.equal((await runCli(['add', 'plan', '--dir', dir, 'rect'])).code, 0);
    });
  });

  test('`lint --fix` with nothing to repair waits for nobody', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'plan', scene);
      await leaveLock(file);
      const start = performance.now();
      assert.equal((await runCli(['lint', '--fix', file])).code, 0);
      assert.ok(performance.now() - start < 3000);
      assert.deepEqual(await leftovers(dir), ['.plan.excalidraw.lock']);
    });
  });

  test('a normal end leaves no lock: a server that is stopped, or an agent that leaves, while they wait or just after a write', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'plan', scene);
      const before = await readText(file);
      const erase = (id) => ({ id, method: 'tools/call', params: { name: 'erase_elements', arguments: { slug: 'plan', ids: ['box-a'] } } });
      await leaveLock(file, '1 alive\n');
      await withServe(dir, async ({ served, token, env }) => {
        const { client } = await subscribe(env, 'plan', { token });
        const mcp = startMcp(dir);
        mcp.open();
        await until(() => mcp.answers().length === 1, { label: 'the opening' });
        mcp.send(erase(1));
        update(client, [box('human', 5)], 1);
        await sleep(600);
        const start = performance.now();
        mcp.child.stdin.end();
        await Promise.all([mcp.exited, served.stop()]);
        assert.ok(performance.now() - start < 2000);
        assert.equal(mcp.out.stderr, '');
        assert.equal(await readText(file), before);
        assert.deepEqual(await leftovers(dir), ['.plan.excalidraw.lock'], 'the one of the other');
      });
      await unlink(lockPathOf(file));
      const mcp = startMcp(dir);
      mcp.open();
      await until(() => mcp.answers().length === 1, { label: 'the opening' });
      mcp.send(erase(1));
      mcp.child.stdin.end();
      assert.deepEqual(await mcp.exited, { code: 0, signal: null });
      assert.deepEqual(await leftovers(dir), []);
    });
  });
});

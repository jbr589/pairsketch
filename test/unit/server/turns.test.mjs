// The turns of the writers of a board: the lock, a change of the file in one turn, and `serve`,
// which waits for its own without losing an edit.

import assert from 'node:assert/strict';
import { unlinkSync, writeFileSync } from 'node:fs';
import {
  chmod, mkdir, readFile, rename, rm, unlink, utimes, writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import {
  changeBoard, LOCK_DEAD_MS, lockPathOf, takeTurn, TURN_WAIT_MS,
} from '../../../src/server/files.mjs';
import { idsOf, idx, rect } from '../../fixtures/unit/builders.mjs';
import { withDir } from '../../fixtures/unit/cli-harness.mjs';
import { keepBusy, leaveLock, leftovers } from '../../fixtures/unit/lock-kit.mjs';
import {
  boardPath, readBoardJson, sceneText, sleep, statBoard, subscribe, until, writeBoard,
} from '../../fixtures/unit/server-harness.mjs';
import { withViews } from '../../fixtures/unit/view-kit.mjs';

const root = process.getuid?.() === 0;
const box = (id, n, over = {}) => rect(id, { index: idx(n), ...over });
/** Runs `fn(file, dir)` with one board, a text like any other. */
const withFile = (fn) => withDir(async ({ dir }) => {
  const file = path.join(dir, 'plan.excalidraw');
  await writeFile(file, 'start');
  await fn(file, dir);
});
const timed = async (work) => {
  const start = performance.now();
  await work;
  return performance.now() - start;
};
const add = (letter) => (read) => ({ text: `${read.text}${letter}`, result: letter });

describe('D9 the lock', { concurrency: true }, () => {
  test('the longest wait is clearly longer than the age of a dead lock, itself under 15 seconds', () => {
    assert.ok(LOCK_DEAD_MS >= 1_000 && LOCK_DEAD_MS * 2 <= TURN_WAIT_MS && TURN_WAIT_MS <= 15_000);
  });

  test('a hidden file beside the board, with the process id and a value of its own; none is left at the end of a turn', async () => {
    await withFile(async (file, dir) => {
      const texts = [];
      for (let n = 0; n < 2; n += 1) {
        const turn = await takeTurn(file);
        assert.deepEqual(await leftovers(dir), ['.plan.excalidraw.lock']);
        texts.push(await readFile(path.join(dir, '.plan.excalidraw.lock'), 'utf8'));
        await turn.check();
        await turn.end();
        assert.deepEqual(await leftovers(dir), []);
      }
      for (const text of texts) assert.match(text, new RegExp(`^${process.pid} [0-9a-f]{32}\\n$`));
      assert.notEqual(texts[0], texts[1]);
    });
  });

  test('one writer at a time, and all have their turn', async () => {
    await withFile(async (file, dir) => {
      let inside = 0;
      let most = 0;
      await Promise.all(Array.from({ length: 12 }, async () => {
        const turn = await takeTurn(file);
        inside += 1;
        most = Math.max(most, inside);
        await sleep(15);
        inside -= 1;
        await turn.end();
      }));
      assert.equal(most, 1);
      assert.deepEqual(await leftovers(dir), []);
    });
  });

  for (const [what, text, more] of [['the lock of a dead process', '1 dead\n'], ['one that died before it wrote in it', ''], ['one that died while it removed a dead lock', '1 dead\n', '1 dead too\n']]) {
    test(`${what} holds nobody for more than 15 seconds, and lets in one writer at a time`, async () => {
      await withFile(async (file, dir) => {
        await leaveLock(file, text);
        if (more !== undefined) await writeFile(`${lockPathOf(file)}.takeover`, more);
        // The clock of the disk says nothing: this lock looks very old from the start.
        await utimes(lockPathOf(file), 1000, 1000);
        let inside = 0;
        const start = performance.now();
        const waits = await Promise.all(Array.from({ length: 30 }, async () => {
          const turn = await takeTurn(file);
          const waited = performance.now() - start;
          inside += 1;
          assert.equal(inside, 1, 'alone');
          await sleep(5);
          await turn.check();
          inside -= 1;
          await turn.end();
          return waited;
        }));
        assert.ok(Math.min(...waits) >= LOCK_DEAD_MS, `not before its age: ${Math.min(...waits)}`);
        assert.ok(Math.max(...waits) < 15_000, `${Math.max(...waits)} ms`);
        assert.deepEqual(await leftovers(dir), []);
      });
    });
  }

  test('a turn that does not come within the longest wait is refused; the wait ends sooner when it is told to', async () => {
    await withFile(async (file) => {
      const free = await keepBusy(file);
      const given = new AbortController();
      setTimeout(() => given.abort(), 200);
      const [waited, stopped] = await Promise.all([
        timed(assert.rejects(takeTurn(file), { code: 'LOCKED' })),
        timed(assert.rejects(takeTurn(file, given.signal), { name: 'AbortError' })),
      ]);
      assert.ok(waited >= TURN_WAIT_MS && waited < TURN_WAIT_MS + 1500, `${waited} ms`);
      assert.ok(stopped < 1500, `${stopped} ms`);
      assert.match(await readFile(lockPathOf(file), 'utf8'), /busy/, 'the lock of the others is left alone');
      await free();
    });
  });

  test('what is no lock at all, and cannot be removed, is an error and not a wait without end', async () => {
    await withFile(async (file, dir) => {
      await mkdir(lockPathOf(file));
      const waited = await timed(assert.rejects(takeTurn(file), (error) => typeof error.syscall === 'string'));
      assert.ok(waited < TURN_WAIT_MS, `${waited} ms`);
      assert.deepEqual(await leftovers(dir), ['.plan.excalidraw.lock']);
    });
  });

  test('a writer whose lock was taken over writes nothing over the other, and starts again', async () => {
    await withFile(async (file, dir) => {
      let asked = 0;
      await changeBoard(file, async (read) => {
        asked += 1;
        if (asked === 1) {
          // Another found it dead, and is at work.
          await writeFile(lockPathOf(file), '1 other\n');
          setTimeout(async () => {
            assert.equal(await readFile(file, 'utf8'), 'start');
            await writeFile(file, 'start-other');
            await unlink(lockPathOf(file));
          }, 300);
        }
        return add('+')(read);
      });
      assert.deepEqual([asked, await readFile(file, 'utf8'), await leftovers(dir)], [2, 'start-other+', []]);
    });
  });
});

// It stops the clock of this file: not beside the timed ones.
test('D9 a process that slept while the lock passed to another does not take the new one for the old one, even when neither has its text yet', async () => {
  await withFile(async (plan, dir) => {
    const locks = [[plan, '1 first\n', '1 second\n'], [path.join(dir, 'other.excalidraw'), '', '']];
    for (const [file, text] of locks) await leaveLock(file, text);
    const waiting = locks.map(([file]) => takeTurn(file));
    await sleep(LOCK_DEAD_MS - 1000);
    for (const [file, , text] of locks) {
      unlinkSync(lockPathOf(file));
      writeFileSync(lockPathOf(file), text);
    }
    const end = performance.now() + 1500;
    while (performance.now() < end); // The whole process stands still.
    await sleep(500);
    for (const [file, , text] of locks) assert.equal(await readFile(lockPathOf(file), 'utf8'), text);
    await Promise.all(locks.map(([file]) => unlink(lockPathOf(file))));
    await Promise.all(waiting.map(async (turn) => (await turn).end()));
  });
});

describe('a change of the file in one turn', () => {
  test('a program that takes no turn and writes meanwhile is not overwritten: the change is made again, 5 times at most', async () => {
    await withFile(async (file, dir) => {
      let asked = 0;
      const change = (times) => async (read) => {
        asked += 1;
        if (asked <= times) await writeFile(file, `${read.text}${asked}`);
        return add('+')(read);
      };
      assert.equal(await changeBoard(file, change(4)), '+');
      assert.deepEqual([asked, await readFile(file, 'utf8')], [5, 'start1234+']);
      asked = 0;
      await assert.rejects(changeBoard(file, change(99)), { code: 'CHANGED' });
      assert.deepEqual([asked, await readFile(file, 'utf8')], [5, 'start1234+12345']);
      asked = 0;
      await assert.rejects(changeBoard(file, async (read) => { await rm(file); return add('+')(read); }), { code: 'ENOENT' });
      assert.deepEqual(await leftovers(dir), []);
    });
  });

  test('nothing is written, and no lock is left, when there is nothing to write or the change is refused', async () => {
    await withFile(async (file, dir) => {
      assert.equal(await changeBoard(file, () => ({ text: null, result: 'nothing' })), 'nothing');
      await assert.rejects(changeBoard(file, () => { throw new Error('refused'); }), /refused/);
      assert.equal(await changeBoard(path.join(dir, 'none'), (read) => ({ text: null, result: read.reason })), 'missing');
      assert.deepEqual([await readFile(file, 'utf8'), await leftovers(dir)], ['start', []]);
    });
  });

  test('a lock that cannot be created is a write that failed, and stops no reading', { skip: root }, async () => {
    await withFile(async (file, dir) => {
      await chmod(dir, 0o500);
      try {
        await assert.rejects(changeBoard(file, add('+')), { code: 'EACCES', syscall: 'open' });
        assert.equal(await changeBoard(file, (read) => ({ text: null, result: read.text })), 'start');
        await assert.rejects(changeBoard(file, (read) => { throw new Error(`bad ${read.text}`); }), /bad start/, 'what is wrong with the board is said first');
      } finally {
        await chmod(dir, 0o700);
      }
      assert.equal(await readFile(file, 'utf8'), 'start');
    });
  });
});

describe('D8 D9 serve takes its turn', { concurrency: true }, () => {
  const boards = { alpha: sceneText([box('a', 0)]) };
  const update = (client, elements, seq) => client.send({ type: 'update', slug: 'alpha', appState: {}, elements, seq });
  const ids = async (env) => idsOf((await readBoardJson(env, 'alpha')).elements);
  const saved = (client, seq, ms) => client.waitFor((message) => message.type === 'saved' && message.seq === seq, { ms });
  const slow = { boards, watch: false, pollIntervalMs: 60_000 };
  const close = async (client) => {
    client.close();
    await client.waitClosed();
  };

  test('an edit of the human that is saved while another writer is between its reading and its writing stays, also once the tab is opened again', async () => {
    await withViews({ boards }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      const file = boardPath(env, 'alpha');
      await changeBoard(file, async (read) => {
        update(client, [box('human', 1)], 1);
        await sleep(700);
        assert.equal(await readFile(file, 'utf8'), read.text, '`serve` waits for its turn');
        const scene = JSON.parse(read.text);
        return { text: sceneText([...scene.elements, box('agent', 2)], scene.appState), result: null };
      });
      await saved(client, 1);
      assert.deepEqual((await ids(env)).sort(), ['a', 'agent', 'human']);
      await close(client);
      const { first } = await subscribe(env, 'alpha');
      assert.deepEqual(idsOf(first.elements).sort(), ['a', 'agent', 'human']);
      assert.deepEqual((await ids(env)).sort(), ['a', 'agent', 'human']);
      assert.deepEqual(await leftovers(env.dir), []);
    });
  });

  test('while an update waits, the tabs go on getting what the file holds, and one that opens gets it at once', async () => {
    await withViews(slow, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      await leaveLock(boardPath(env, 'alpha'));
      update(client, [box('human', 1)], 1);
      await sleep(300);
      await writeBoard(env, 'alpha', sceneText([box('a', 0), box('agent', 2)]));
      const start = performance.now();
      const { first } = await subscribe(env, 'alpha');
      assert.ok(performance.now() - start < 1000);
      assert.deepEqual(idsOf(first.elements), ['a', 'agent']);
      await client.waitScene(({ source, elements }) => source === 'remote' && elements.length === 2, { ms: 1000 });
      await saved(client, 1, 7000);
      assert.deepEqual((await ids(env)).sort(), ['a', 'agent', 'human']);
    });
  });

  test('an update that waits when the last tab closes is written, by then no tab has the board open, and the memory is dropped after', async () => {
    await withViews(slow, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      await leaveLock(boardPath(env, 'alpha'));
      update(client, [box('human', 1)], 1);
      await sleep(300);
      update(client, [box('last', 2)], 2);
      await sleep(20);
      await close(client);
      const start = performance.now();
      assert.deepEqual(await env.ask('alpha'), { refusal: 'no-tab' });
      assert.ok(performance.now() - start < 1000, 'said at once');
      assert.deepEqual(await ids(env), ['a']);
      await until(async () => (await ids(env)).length === 3, { ms: 7000, label: 'the update is written' });
      assert.equal(env.metrics.writes, 1);
      // A memory that stayed would still have what the file no longer has.
      await until(async () => (await leftovers(env.dir)).length === 0);
      await sleep(100);
      await writeBoard(env, 'alpha', sceneText([box('fresh', 0)]));
      assert.deepEqual(idsOf((await subscribe(env, 'alpha')).first.elements), ['fresh']);
    });
  });

  for (const closes of [false, true]) {
    test(`when the turn does not come in time the page is told, and the update is written later${closes ? ', although the last tab closed' : ''}`, async () => {
      await withViews(slow, async (env) => {
        const { client } = await subscribe(env, 'alpha');
        const free = await keepBusy(boardPath(env, 'alpha'));
        const start = performance.now();
        update(client, [box('human', 1)], 1);
        if (closes) await close(client);
        const failures = () => env.lines.filter((line) => line.includes('write failed'));
        await until(() => failures().length > 0, { ms: 17_000, label: 'the end of the wait' });
        assert.ok(performance.now() - start >= TURN_WAIT_MS);
        assert.deepEqual(failures(), ['pairsketch: alpha: write failed (LOCKED)']);
        await sleep(300);
        if (closes) assert.deepEqual(await env.ask('alpha'), { refusal: 'no-tab' });
        assert.deepEqual(client.errors(), closes ? [] : [{ type: 'error', slug: 'alpha', code: 'disk-invalid', message: 'the board file could not be written; the update is kept and tried again' }]);
        assert.deepEqual(await ids(env), ['a']);
        await free();
        await until(async () => (await ids(env)).includes('human'), { ms: 4000, label: 'the update is written' });
        if (!closes) await saved(client, 1);
        await until(async () => (await leftovers(env.dir)).length === 0);
      });
    });
  }

  test('a write whose lock is taken over is tried again, although the last tab closed', async () => {
    await withViews(slow, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      const lock = lockPathOf(boardPath(env, 'alpha'));
      // Another takes the lock over as soon as it is there.
      let taken = false;
      const other = path.join(env.root, 'other');
      await writeFile(other, '1 other\n');
      const watching = (async () => {
        while (!taken) taken = await readFile(lock).then(async () => { await rename(other, lock); return true; }, () => new Promise((resolve) => { setImmediate(() => resolve(false)); }));
      })();
      const many = Array.from({ length: 4000 }, (_, n) => box(`e${n}`, 1));
      update(client, many, 1);
      await close(client);
      await watching;
      await until(() => env.lines.some((line) => line.includes('write failed')), { ms: 8000, label: 'the write that fails' });
      await sleep(300);
      assert.deepEqual(env.lines.filter((line) => line.includes('write failed')), ['pairsketch: alpha: write failed (LOCK_LOST)']);
      assert.deepEqual(await ids(env), ['a']);
      await unlink(lock);
      await until(async () => (await ids(env)).length === 4001, { ms: 6000, label: 'the update is written' });
    });
  });

  test('an image that a stale copy left out is written back in its turn, without holding the reading that found it', async () => {
    const shot = box('shot', 1, { type: 'image', fileId: 'shot.png' });
    await withViews({ ...slow, boards: { alpha: sceneText([box('a', 0), shot], { pairsketchRevision: 4 }) } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      update(client, [box('human', 2)], 1);
      await saved(client, 1);
      const stale = sceneText([box('a', 0)], { pairsketchRevision: 4 });
      await writeBoard(env, 'alpha', stale);
      await leaveLock(boardPath(env, 'alpha'));
      const { writes } = env.metrics;
      const start = performance.now();
      await subscribe(env, 'alpha');
      assert.ok(performance.now() - start < 1000);
      await sleep(500);
      assert.equal(await readFile(boardPath(env, 'alpha'), 'utf8'), stale);
      await until(async () => (await ids(env)).includes('shot'), { ms: 7000, label: 'the image is back' });
      await sleep(300);
      await subscribe(env, 'alpha');
      await sleep(300);
      assert.equal(env.metrics.writes, writes + 1, 'once');
      const { appState } = await readBoardJson(env, 'alpha');
      assert.equal(client.scenes('alpha').at(-1).appState.pairsketchRevision, appState.pairsketchRevision, 'the pages know the revision of the file');
    });
  });

  test('one that cannot be written back at first is, without another edit', { skip: root }, async () => {
    const shot = box('shot', 1, { type: 'image', fileId: 'shot.png' });
    await withViews({ ...slow, boards: { alpha: sceneText([box('a', 0), shot], { pairsketchRevision: 4 }) } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      update(client, [box('human', 2)], 1);
      await saved(client, 1);
      await writeBoard(env, 'alpha', sceneText([box('a', 0)], { pairsketchRevision: 4 }));
      await chmod(env.dir, 0o500);
      try {
        await subscribe(env, 'alpha');
        await sleep(300);
        assert.equal(env.lines.filter((line) => line.includes('write failed (EACCES)')).length, 1);
        assert.deepEqual(client.errors(), [], 'no page waits for it');
      } finally {
        await chmod(env.dir, 0o700);
      }
      await until(async () => (await ids(env)).includes('shot'), { ms: 4000, label: 'the image is back' });
    });
  });

  test('a server that stops while an update waits for its turn writes nothing afterwards', async () => {
    await withViews(slow, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      await leaveLock(boardPath(env, 'alpha'));
      update(client, [box('human', 1)], 1);
      await sleep(300);
      const { mtimeMs } = await statBoard(env, 'alpha');
      await env.server.close();
      await sleep(LOCK_DEAD_MS + 1000);
      assert.equal((await statBoard(env, 'alpha')).mtimeMs, mtimeMs);
      assert.deepEqual(await leftovers(env.dir), ['.alpha.excalidraw.lock'], 'the lock of the dead one is not touched any more');
    });
  });
});

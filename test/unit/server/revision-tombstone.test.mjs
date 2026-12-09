// Judges V17 (tombstone from a current copy), V18 (revision counter),
// V19 (stale copy: removals ignored, additions and edits kept).

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { idx, rect } from '../../fixtures/unit/builders.mjs';
import { idOf } from '../../fixtures/unit/builders.mjs';
import {
  elementOf, liveIds, readBoard, readBoardJson, sceneText, sleep, subscribe, until, withServer, writeBoard,
} from '../../fixtures/unit/server-harness.mjs';

const live = (id, n, over = {}) => rect(id, { index: idx(n), version: 2, versionNonce: 5, ...over });
const revisionOf = async (env, slug) => (await readBoardJson(env, slug)).appState.pairsketchRevision;

describe('V17 tombstone from a current copy', () => {
  test('an element removed from the file is sent as deleted with a higher version, with a counting WARN', async () => {
    const both = [live('box-a', 0), live('box-b', 1)];
    await withServer({ boards: { alpha: sceneText(both, { pairsketchRevision: 4 }) } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      await writeBoard(env, 'alpha', sceneText([both[0]], { pairsketchRevision: 4 }));
      const remote = await client.waitScene((m) => m.source === 'remote');
      const gone = elementOf(remote.elements, 'box-b');
      assert.equal(gone.isDeleted, true);
      assert.ok(gone.version > 2);
      assert.equal(elementOf(remote.elements, 'box-a').isDeleted, false);
      assert.ok(env.lines.some((line) => line.includes('1 element(s) removed from disk, kept as deleted')));
      assert.equal(env.metrics.tombstoned, 1);
    });
  });

  test('after a human update the file carries the tombstone, not the resurrected element', async () => {
    const both = [live('box-a', 0), live('box-b', 1)];
    await withServer({ boards: { alpha: sceneText(both, { pairsketchRevision: 4 }) } }, async (env) => {
      const { client, first } = await subscribe(env, 'alpha');
      await writeBoard(env, 'alpha', sceneText([both[0]], { pairsketchRevision: 4 }));
      await client.waitScene((m) => m.source === 'remote');
      // A client that never saw the removal still holds box-b alive at its old version.
      const moved = { ...elementOf(first.elements, 'box-a'), x: 99, version: 3, versionNonce: 4 };
      client.send({ type: 'update', slug: 'alpha', appState: {}, elements: [moved, elementOf(first.elements, 'box-b')] });
      await until(async () => elementOf((await readBoardJson(env, 'alpha')).elements, 'box-a')?.x === 99, { label: 'update written' });
      const { elements } = await readBoardJson(env, 'alpha');
      assert.equal(elementOf(elements, 'box-b').isDeleted, true);
      assert.deepEqual(liveIds(elements), ['box-a']);
    });
  });
});

describe('V18 revision counter', () => {
  test('every scene sent carries the memory revision; every server write adds exactly one', async () => {
    await withServer({ boards: { alpha: sceneText([live('box-a', 0)], { pairsketchRevision: 2 }) } }, async (env) => {
      const { client, first } = await subscribe(env, 'alpha');
      const { client: viewer } = await subscribe(env, 'alpha');
      assert.equal(first.appState.pairsketchRevision, 2);
      const mark = viewer.mark();
      client.send({ type: 'update', slug: 'alpha', appState: {}, elements: [...first.elements, live('box-b', 1)] });
      const seen = await viewer.waitScene((m) => m.elements.some((e) => idOf(e) === 'box-b'), { since: mark });
      assert.equal(seen.appState.pairsketchRevision, 3);
      assert.equal(await revisionOf(env, 'alpha'), 3);
      client.send({ type: 'update', slug: 'alpha', appState: {}, elements: [...first.elements, live('box-b', 1), live('box-c', 2)] });
      await until(async () => (await revisionOf(env, 'alpha')) === 4, { label: 'revision 4' });
    });
  });

  test('a board without a revision starts at 0 and the first write makes it 1', async () => {
    await withServer({ boards: { alpha: sceneText([live('box-a', 0)]) } }, async (env) => {
      const { client, first } = await subscribe(env, 'alpha');
      assert.equal(first.appState.pairsketchRevision, 0);
      client.send({ type: 'update', slug: 'alpha', appState: {}, elements: [...first.elements, live('box-b', 1)] });
      await until(async () => (await revisionOf(env, 'alpha')) === 1, { label: 'revision 1' });
    });
  });

  test('an external write does not change the revision, in the broadcast or in the file', async () => {
    await withServer({ boards: { alpha: sceneText([live('box-a', 0)], { pairsketchRevision: 6 }) } }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      const external = sceneText([live('box-a', 0), live('box-agent', 1)], { pairsketchRevision: 6 });
      await writeBoard(env, 'alpha', external);
      const remote = await client.waitScene((m) => m.source === 'remote');
      assert.equal(remote.appState.pairsketchRevision, 6);
      await sleep(400);
      assert.equal(await readBoard(env, 'alpha'), external);
      assert.equal(env.metrics.writes, 0);
    });
  });

  test('a revision sent by a client is ignored', async () => {
    await withServer({ boards: { alpha: sceneText([live('box-a', 0)], { pairsketchRevision: 6 }) } }, async (env) => {
      const { client, first } = await subscribe(env, 'alpha');
      client.send({ type: 'update', slug: 'alpha', appState: { pairsketchRevision: 999 }, elements: [...first.elements, live('box-b', 1)] });
      await until(async () => liveIds((await readBoardJson(env, 'alpha')).elements).includes('box-b'), { label: 'write' });
      assert.equal(await revisionOf(env, 'alpha'), 7);
    });
  });
});

describe('V19 stale copy', () => {
  /** Boots at revision 5, lets a human add box-human (revision 6), and returns the pieces. */
  async function humanAdds(env) {
    const { client, first } = await subscribe(env, 'alpha');
    const human = live('box-human', 2, { x: 500 });
    client.send({ type: 'update', slug: 'alpha', appState: {}, elements: [...first.elements, human] });
    await until(async () => (await revisionOf(env, 'alpha')) === 6, { label: 'human update written' });
    return { client, first };
  }
  const startScene = () => sceneText([live('box-a', 0), live('box-b', 1)], { pairsketchRevision: 5 });
  const agentCopy = (revision, extra = []) => sceneText(
    [live('box-a', 0, { x: 77 }), live('box-b', 1), live('box-agent', 3), ...extra],
    revision === undefined ? {} : { pairsketchRevision: revision },
  );

  async function staleScenario(revisionRead, expectedWarning) {
    await withServer({ boards: { alpha: startScene() } }, async (env) => {
      const { client, first } = await humanAdds(env);
      const tombstonedBefore = env.metrics.tombstoned;
      const mark = client.mark();
      await writeBoard(env, 'alpha', agentCopy(revisionRead));
      const remote = await client.waitScene((m) => m.elements.some((e) => idOf(e) === 'box-agent'), { since: mark });
      const human = elementOf(remote.elements, 'box-human');
      assert.ok(human && !human.isDeleted, 'the human element must survive the stale copy');
      assert.equal(elementOf(remote.elements, 'box-a').x, 77, 'the agent modification passes');
      assert.ok(env.lines.some((line) => line.includes(expectedWarning)), `expected WARN containing: ${expectedWarning}`);
      assert.equal(env.metrics.tombstoned, tombstonedBefore);
      assert.equal(env.metrics.removalsIgnored, 1);
      client.send({ type: 'update', slug: 'alpha', appState: {}, elements: [...first.elements, elementOf(remote.elements, 'box-human')] });
      await until(async () => (await revisionOf(env, 'alpha')) === 7, { label: 'next human update written' });
      const { elements } = await readBoardJson(env, 'alpha');
      assert.deepEqual(liveIds(elements), ['box-a', 'box-agent', 'box-b', 'box-human']);
      assert.equal(elementOf(elements, 'box-a').x, 77);
    });
  }

  test('a copy read at revision 5 while the server is at 6 loses no human element; the removal is ignored with a WARN', async () => {
    await staleScenario(5, '1 removal(s) ignored (stale copy, revision 5 read / 6 current)');
  });

  test('a copy without any revision behaves the same, reported as none read', async () => {
    await staleScenario(undefined, '1 removal(s) ignored (stale copy, revision none read / 6 current)');
  });

  test('a copy at a higher revision loses no human element either, and warns', async () => {
    await staleScenario(9, '1 removal(s) ignored (stale copy, revision 9 read / 6 current)');
  });

  test('an explicit isDeleted true inside a stale copy passes', async () => {
    await withServer({ boards: { alpha: startScene() } }, async (env) => {
      const { client } = await humanAdds(env);
      const mark = client.mark();
      const kill = live('box-b', 1, { isDeleted: true });
      await writeBoard(env, 'alpha', sceneText([live('box-a', 0), kill, live('box-human', 2, { x: 500 })], { pairsketchRevision: 5 }));
      const remote = await client.waitScene((m) => elementOf(m.elements, 'box-b')?.isDeleted === true, { since: mark });
      assert.equal(elementOf(remote.elements, 'box-b').isDeleted, true);
      assert.equal(elementOf(remote.elements, 'box-human').isDeleted, false);
    });
  });
});

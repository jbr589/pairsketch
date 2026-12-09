// Iframe-ban judges for the server (owner decision: pairsketch forbids every element of
// type "iframe", whatever its content).
//
// The law:
//   - an `update` from a client that contains an iframe element, next to a normal
//     rectangle, leaves a file with the rectangle and no iframe; the other subscribers
//     never receive the iframe; one WARN line (printable) is logged;
//   - an iframe already present in the file (written by an agent) is never sent to a
//     client, in the connect scene or in a later remote scene, and the server stays up.
//     Whether such an iframe stays in the file is not pinned.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { idx, rect } from '../../fixtures/unit/builders.mjs';
import { IFRAME_CUSTOM_DATA, iframeEl } from '../../fixtures/unit/iframe/variants.mjs';
import {
  getJson, readBoardJson, sceneText, sleep, subscribe, until, withServer, writeBoard,
} from '../../fixtures/unit/server-harness.mjs';

const seed = { alpha: sceneText([rect('box-api', { index: idx(0) })]) };
const unprintable = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]');
const typesOf = (elements) => elements.map((e) => e.type);
const hasIframe = (elements) => elements.some((e) => e.type === 'iframe');
const sceneHasIframe = (message) => hasIframe(message.elements ?? []);

describe('iframe ban: client update', () => {
  for (const [name, customData] of Object.entries(IFRAME_CUSTOM_DATA)) {
    test(`an update with an iframe (${name}) is written without it and never relayed`, async () => {
      await withServer({ boards: seed }, async (env) => {
        const { client: sender, first } = await subscribe(env, 'alpha');
        const { client: watcher } = await subscribe(env, 'alpha');
        sender.send({
          type: 'update', slug: 'alpha', appState: {},
          elements: [
            ...first.elements,
            rect('box-new', { index: idx(1) }),
            iframeEl('frame-new', 2, customData),
          ],
        });
        await until(async () => (await readBoardJson(env, 'alpha')).elements.some((e) => e.id === 'box-new'), { label: 'rectangle written' });
        const written = (await readBoardJson(env, 'alpha')).elements;
        assert.deepEqual(typesOf(written).filter((t) => t === 'iframe'), [], `an iframe reached the file: ${JSON.stringify(typesOf(written))}`);
        assert.ok(written.some((e) => e.id === 'box-api'), 'the existing rectangle stays');
        await watcher.waitScene((m) => (m.elements ?? []).some((e) => e.id === 'box-new'), { label: 'rectangle relayed' });
        await sleep(300);
        for (const client of [sender, watcher]) {
          const offending = client.scenes('alpha').filter(sceneHasIframe);
          assert.deepEqual(offending, [], 'a subscriber received a scene with an iframe');
        }
        assert.ok(
          env.lines.some((line) => /WARN/.test(line) && /frame/i.test(line)),
          `no WARN line mentions the dropped frame: ${JSON.stringify(env.lines)}`,
        );
      });
    });
  }

  test('the WARN line stays one printable line when the iframe id holds control characters', async () => {
    await withServer({ boards: seed }, async (env) => {
      const { client, first } = await subscribe(env, 'alpha');
      client.send({
        type: 'update', slug: 'alpha', appState: {},
        elements: [
          ...first.elements,
          rect('box-new', { index: idx(1) }),
          iframeEl('evil\n\u001b[31mframe', 2, IFRAME_CUSTOM_DATA['html as a string']),
        ],
      });
      await until(async () => (await readBoardJson(env, 'alpha')).elements.some((e) => e.id === 'box-new'), { label: 'rectangle written' });
      assert.ok(!hasIframe((await readBoardJson(env, 'alpha')).elements));
      assert.ok(env.lines.some((line) => /WARN/.test(line) && /frame/i.test(line)), `no WARN line: ${JSON.stringify(env.lines)}`);
      for (const line of env.lines) assert.ok(!unprintable.test(line), `unprintable character in a log line: ${JSON.stringify(line)}`);
    });
  });
});

describe('iframe ban: iframe already in the file', () => {
  const variants = Object.entries(IFRAME_CUSTOM_DATA);
  const diskElements = () => [
    rect('box-api', { index: idx(0) }),
    ...variants.map(([, data], i) => iframeEl(`frame-${i}`, i + 1, data)),
  ];

  test('the connect scene carries the rectangle and no iframe, and the server answers', async () => {
    await withServer({ boards: { alpha: sceneText(diskElements()) } }, async (env) => {
      const { client, first } = await subscribe(env, 'alpha');
      assert.ok(first.elements.some((e) => e.id === 'box-api'), 'the rectangle is sent');
      assert.ok(!hasIframe(first.elements), `an iframe was sent: ${JSON.stringify(typesOf(first.elements))}`);
      await sleep(300);
      assert.deepEqual(client.scenes('alpha').filter(sceneHasIframe), []);
      assert.equal((await getJson(env, '/api/boards')).status, 200, 'the server is still up');
    });
  });

  test('an agent write that adds an iframe never reaches a subscriber', async () => {
    await withServer({ boards: seed }, async (env) => {
      const { client } = await subscribe(env, 'alpha');
      await writeBoard(env, 'alpha', sceneText([
        rect('box-api', { index: idx(0) }),
        rect('box-agent', { index: idx(1) }),
        ...variants.map(([, data], i) => iframeEl(`frame-${i}`, i + 2, data)),
      ]));
      const remote = await client.waitScene((m) => m.source === 'remote' && (m.elements ?? []).some((e) => e['id'] === 'box-agent'), { label: 'remote scene' });
      assert.ok(!hasIframe(remote.elements), `an iframe was sent: ${JSON.stringify(typesOf(remote.elements))}`);
      await sleep(300);
      assert.deepEqual(client.scenes('alpha').filter(sceneHasIframe), []);
      assert.equal((await getJson(env, '/api/boards')).status, 200, 'the server is still up');
    });
  });

  test('a client update on a board whose file holds an iframe still works and relays no iframe', async () => {
    await withServer({ boards: { alpha: sceneText(diskElements()) } }, async (env) => {
      const { client: sender, first } = await subscribe(env, 'alpha');
      const { client: watcher } = await subscribe(env, 'alpha');
      sender.send({
        type: 'update', slug: 'alpha', appState: {},
        elements: [...first.elements, rect('box-new', { index: idx(9) })],
      });
      await until(async () => (await readBoardJson(env, 'alpha')).elements.some((e) => e.id === 'box-new'), { label: 'rectangle written' });
      await watcher.waitScene((m) => (m.elements ?? []).some((e) => e.id === 'box-new'), { label: 'rectangle relayed' });
      await sleep(300);
      for (const client of [sender, watcher]) assert.deepEqual(client.scenes('alpha').filter(sceneHasIframe), []);
    });
  });
});

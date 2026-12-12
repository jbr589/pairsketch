// Link allow-list for the server (owner decision: only http, https and mailto links, or
// scheme-less ones, may reach a browser or the file from a browser).
//
// The law:
//   - an `update` from a client whose element carries a disallowed link leaves a file with the
//     rectangle and `link: null`; the other subscribers receive it with `link: null`; one WARN
//     line (printable) is logged;
//   - an allowed `https://` link from a client is written and relayed unchanged;
//   - a disallowed link already present in the file (written by an agent) is sent to a new
//     subscriber with `link: null`, and the file on disk still holds the original link.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { idx, rect } from '../../fixtures/unit/builders.mjs';
import {
  readBoardJson, sceneText, sleep, subscribe, until, withServer,
} from '../../fixtures/unit/server-harness.mjs';

const seed = { alpha: sceneText([rect('box-api', { index: idx(0) })]) };
const unprintable = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]');
const linkOf = (elements, id) => (elements.find((e) => e.id === id) ?? {}).link;
const hasLinkWarn = (lines) => lines.some((line) => /WARN/.test(line) && /link/i.test(line));

describe('link allow-list: client update', () => {
  test('an update with a javascript: link is written and relayed with link null', async () => {
    await withServer({ boards: seed }, async (env) => {
      const { client: sender, first } = await subscribe(env, 'alpha');
      const { client: watcher } = await subscribe(env, 'alpha');
      sender.send({
        type: 'update', slug: 'alpha', appState: {},
        elements: [...first.elements, rect('box-new', { index: idx(1), link: 'javascript:alert(1)' })],
      });
      await until(async () => (await readBoardJson(env, 'alpha')).elements.some((e) => e.id === 'box-new'), { label: 'rectangle written' });
      const written = (await readBoardJson(env, 'alpha')).elements;
      assert.equal(linkOf(written, 'box-new'), null, 'the javascript: link reached the file');
      const relayed = await watcher.waitScene((m) => (m.elements ?? []).some((e) => e.id === 'box-new'), { label: 'rectangle relayed' });
      assert.equal(linkOf(relayed.elements, 'box-new'), null, 'the watcher received the javascript: link');
      assert.ok(hasLinkWarn(env.lines), `no WARN line mentions the link: ${JSON.stringify(env.lines)}`);
    });
  });

  test('an https: link from a client is written and relayed unchanged', async () => {
    await withServer({ boards: seed }, async (env) => {
      const { client: sender, first } = await subscribe(env, 'alpha');
      const { client: watcher } = await subscribe(env, 'alpha');
      sender.send({
        type: 'update', slug: 'alpha', appState: {},
        elements: [...first.elements, rect('box-new', { index: idx(1), link: 'https://x.test/a' })],
      });
      await until(async () => (await readBoardJson(env, 'alpha')).elements.some((e) => e.id === 'box-new'), { label: 'rectangle written' });
      assert.equal(linkOf((await readBoardJson(env, 'alpha')).elements, 'box-new'), 'https://x.test/a', 'the https: link was not written unchanged');
      const relayed = await watcher.waitScene((m) => (m.elements ?? []).some((e) => e.id === 'box-new'), { label: 'rectangle relayed' });
      assert.equal(linkOf(relayed.elements, 'box-new'), 'https://x.test/a', 'the https: link was not relayed unchanged');
    });
  });

  test('the WARN line stays one printable line when the link holds control characters', async () => {
    await withServer({ boards: seed }, async (env) => {
      const { client, first } = await subscribe(env, 'alpha');
      client.send({
        type: 'update', slug: 'alpha', appState: {},
        elements: [...first.elements, rect('box-new', { index: idx(1), link: 'java\u0000script:alert(1)' })],
      });
      await until(async () => (await readBoardJson(env, 'alpha')).elements.some((e) => e.id === 'box-new'), { label: 'rectangle written' });
      assert.ok(hasLinkWarn(env.lines), `no WARN line: ${JSON.stringify(env.lines)}`);
      for (const line of env.lines) assert.ok(!unprintable.test(line), `unprintable character in a log line: ${JSON.stringify(line)}`);
    });
  });
});

describe('link allow-list: a disallowed link already in the file', () => {
  test('the connect scene carries link null, and the file keeps the original link', async () => {
    await withServer({ boards: { alpha: sceneText([rect('box-file', { index: idx(0), link: 'file:///etc/passwd' })]) } }, async (env) => {
      const { client, first } = await subscribe(env, 'alpha');
      assert.equal(linkOf(first.elements, 'box-file'), null, 'the file: link was sent');
      await sleep(300);
      assert.deepEqual(
        client.scenes('alpha').filter((m) => linkOf(m.elements ?? [], 'box-file') !== null),
        [],
        'a scene carried the file: link',
      );
      assert.equal(linkOf((await readBoardJson(env, 'alpha')).elements, 'box-file'), 'file:///etc/passwd', 'the file was rewritten without its link');
      assert.ok(hasLinkWarn(env.lines), `no WARN line mentions the link: ${JSON.stringify(env.lines)}`);
    });
  });
});

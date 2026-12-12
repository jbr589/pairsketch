// Link allow-list for the scene core: the one set of schemes an element link may carry, and
// the characters a browser drops while it reads a scheme.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { loadScene } from '../../fixtures/unit/builders.mjs';

const isAllowedLink = async (link) => (await loadScene()).isAllowedLink(link);

describe('isAllowedLink', () => {
  for (const link of ['https://x.test/a', 'HTTP://x.test', 'mailto:a@x.test', 'relative/path', '#anchor']) {
    test(`allows ${JSON.stringify(link)}`, async () => {
      assert.equal(await isAllowedLink(link), true);
    });
  }

  for (const link of [
    'javascript:alert(1)',
    'java\u0000script:alert(1)',
    ' \u200bjavascript:x',
    'data:text/html,x',
    'vbscript:x',
    'file:///etc/passwd',
    'blob:x',
    'ftp://x.test',
  ]) {
    test(`refuses ${JSON.stringify(link)}`, async () => {
      assert.equal(await isAllowedLink(link), false);
    });
  }
});

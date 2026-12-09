// Judge for the access token choice (ADR-015 section 4): `chooseToken(fragment, stored)`
// in app/src/logic/token.mjs. The fragment (the token read from the address) wins and is
// to be persisted; without it the stored token is used (and not written again); without
// either there is no token. Every judge fails on an assertion, never on a load crash,
// while the module is missing.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';

const MODULE = new URL('../../../app/src/logic/token.mjs', import.meta.url);

const FRESH = 'F'.repeat(43);
const OLD = 'o'.repeat(43);

/** The exported function, or null when the module (or the export) is missing. */
async function loadChooseToken() {
  const mod = await import(MODULE.href).catch(() => null);
  return mod && typeof mod.chooseToken === 'function' ? mod.chooseToken : null;
}

/** @returns {Promise<Function>} */
async function chooseToken() {
  const fn = await loadChooseToken();
  assert.ok(fn, 'chooseToken is not implemented (expected an export of app/src/logic/token.mjs)');
  return fn;
}

describe('chooseToken(fragment, stored)', () => {
  it('T1 a fragment alone wins and is to be persisted', async () => {
    const choose = await chooseToken();
    assert.deepEqual(choose(FRESH, null), { token: FRESH, persist: true });
  });

  it('T2 a fragment replaces the stored token and is to be persisted', async () => {
    const choose = await chooseToken();
    assert.deepEqual(choose(FRESH, OLD), { token: FRESH, persist: true });
  });

  it('T3 without a fragment the stored token is used and is not written again', async () => {
    const choose = await chooseToken();
    assert.deepEqual(choose(null, OLD), { token: OLD, persist: false });
  });

  it('T4 without a fragment nor a stored token there is no token and nothing to persist', async () => {
    const choose = await chooseToken();
    assert.deepEqual(choose(null, null), { token: null, persist: false });
  });

  it('T5 a missing value (undefined) or an empty string counts as absent', async () => {
    const choose = await chooseToken();
    assert.deepEqual(choose(undefined, OLD), { token: OLD, persist: false });
    assert.deepEqual(choose('', OLD), { token: OLD, persist: false });
    assert.deepEqual(choose(null, ''), { token: null, persist: false });
    assert.deepEqual(choose(undefined, undefined), { token: null, persist: false });
    assert.deepEqual(choose('', ''), { token: null, persist: false });
  });

  it('T6 the result is a fresh plain object with exactly the keys token and persist', async () => {
    const choose = await chooseToken();
    const first = choose(FRESH, OLD);
    const second = choose(FRESH, OLD);
    assert.deepEqual(Object.keys(first).sort(), ['persist', 'token']);
    assert.notEqual(first, second, 'each call must return its own object');
    first.token = 'changed';
    assert.equal(choose(FRESH, OLD).token, FRESH, 'a caller mutating a result must not affect the next call');
  });

  it('T7 the module is pure: it never touches the storage, the window or the network', async () => {
    const text = await readFile(MODULE, 'utf8').catch(() => null);
    assert.notEqual(text, null, 'app/src/logic/token.mjs is not implemented');
    // Comments may name anything; only the code is judged.
    const code = /** @type {string} */ (text).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    for (const forbidden of ['sessionStorage', 'localStorage', 'window', 'document', 'fetch(', 'history']) {
      assert.ok(!code.includes(forbidden), `token.mjs must not reference ${forbidden}`);
    }
  });
});

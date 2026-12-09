// Judge X9: the package subpath `@jbr589/pairsketch/export` resolves and exposes exportFlat.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

describe('X9 package subpath', () => {
  test('@jbr589/pairsketch/export resolves to src/export/index.mjs', () => {
    let resolved = null;
    try {
      resolved = import.meta.resolve('@jbr589/pairsketch/export');
    } catch {
      assert.fail('@jbr589/pairsketch/export does not resolve');
    }
    assert.ok(resolved.endsWith('/src/export/index.mjs'), resolved);
  });

  test('importing it exposes exportFlat, which returns { svg, warnings }', async () => {
    const mod = await import('@jbr589/pairsketch/export').catch((error) => assert.fail(`cannot import the subpath: ${error.message}`));
    assert.equal(typeof mod.exportFlat, 'function');
    const result = mod.exportFlat({ elements: [], appState: {} });
    assert.equal(typeof result.svg, 'string');
    assert.ok(Array.isArray(result.warnings));
  });
});

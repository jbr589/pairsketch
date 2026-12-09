// Judge for the "Normal" text font (plan T3 phase 6b, finding m2).
//
// Excalidraw's "Normal" family is "Liberation Sans" (family 9). The licence of the 1.x version it
// ships is not an open font licence, so the build does not embed it: the plugin `systemNormalFont()`
// of `app/build/plugins.ts` rewrites the metadata of "Liberation Sans" from `serverSide:!0` to
// `serverSide:!0,local:!0`, so that the text is drawn with a system font and no file is requested.
// This judge reads the built bundles:
//
//  - the `vendor-*.js` of `dist/app/assets` and of `dist/replay/assets` holds exactly one metadata
//    entry of "Liberation Sans" and it carries `local:!0`;
//  - no Liberation font file (any name containing "liberation", and any `.woff2` whose path does)
//    is in `dist/`.
//
// A missing `dist/app` or `dist/replay` is a failure, never a skip: run `npm run build`
// (and `npm run build:replay`) first.

import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import { PACKAGE_ROOT } from '../fixtures/unit/builders.mjs';
import { isLocal, normalFontEntries } from '../fixtures/t3/normal-font-metadata.mjs';

const ENTRY_LOCAL = 'metrics:{unitsPerEm:2048,ascender:1854,descender:-434,lineHeight:1.15}';
const bundle = (flags) => `x={[a[\`Liberation Sans\`]]:{${ENTRY_LOCAL}${flags}},[b.Xiaolai]:{metrics:{unitsPerEm:1e3},serverSide:!0}}`;

async function walk(directory) {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...(await walk(full)));
    else found.push(full);
  }
  return found;
}

describe('the reader of the "Liberation Sans" metadata (synthetic bundles)', () => {
  test('an entry rewritten with local:!0 is local', () => {
    const { found, flags } = normalFontEntries(bundle(',serverSide:!0,local:!0'));
    assert.equal(found, 1);
    assert.ok(isLocal(flags[0]));
  });

  test('an entry without local:!0 is reported not local', () => {
    const { found, flags } = normalFontEntries(bundle(',serverSide:!0'));
    assert.equal(found, 1);
    assert.equal(isLocal(flags[0]), false);
  });

  test('the flag of another family does not count for "Liberation Sans"', () => {
    const source = `x={[a[\`Liberation Sans\`]]:{${ENTRY_LOCAL},serverSide:!0},[b.Other]:{metrics:{unitsPerEm:1e3},local:!0}}`;
    const { flags } = normalFontEntries(source);
    assert.equal(isLocal(flags[0]), false);
  });
});

describe('the built pages draw "Normal" text with a system font', () => {
  for (const target of ['app', 'replay']) {
    test(`dist/${target}: the metadata of "Liberation Sans" carries local:!0`, async () => {
      const assets = path.join(PACKAGE_ROOT, 'dist', target, 'assets');
      let names;
      try {
        names = await readdir(assets);
      } catch {
        assert.fail(`dist/${target}/assets is missing: run npm run build (and npm run build:replay)`);
      }
      const vendors = names.filter((name) => /^vendor-.*\.js$/.test(name));
      assert.equal(vendors.length, 1, `dist/${target}/assets: expected one vendor-*.js, found ${vendors.length}`);
      const { found, flags } = normalFontEntries(await readFile(path.join(assets, vendors[0]), 'utf8'));
      assert.equal(found, 1, `dist/${target}/assets/${vendors[0]}: expected one metadata entry of "Liberation Sans", found ${found}`);
      assert.ok(isLocal(flags[0]), `dist/${target}/assets/${vendors[0]}: "Liberation Sans" lacks local:!0 (flags: ${flags[0]})`);
    });
  }

  test('no Liberation font file is in dist/', async () => {
    const files = [];
    for (const target of ['app', 'replay']) {
      let list;
      try {
        list = await walk(path.join(PACKAGE_ROOT, 'dist', target));
      } catch {
        assert.fail(`dist/${target} is missing: run npm run build (and npm run build:replay)`);
      }
      files.push(...list);
    }
    assert.ok(files.length > 0, 'dist/ holds no file');
    const liberation = files.filter((file) => /liberation/i.test(path.relative(PACKAGE_ROOT, file)));
    assert.deepEqual(liberation.map((file) => path.relative(PACKAGE_ROOT, file)), []);
  });
});

// Judge of the digests of the third-party chunks (ADR-011, "Contrat du juge de digests de
// pairsketch", QH7). `app/vendor-digests.sha256` lists, in the canonical `sha256sum` form, every
// file of `dist/app/assets/vendor-*`; this judge fails when the built files differ from the list.
//   - the digests file is absent or malformed: failure;
//   - `dist/app` is absent: failure with an explicit message, never skipped;
//   - the set of built `vendor-*` files equals the listed set (a same-radical pair is reported as
//     "expected ..., found ...");
//   - the SHA-256 of each file equals its line;
//   - nothing outside `dist/app/assets/vendor-*` is read (`dist/replay` is never opened).
// Check by hand: `cd dist/app && sha256sum -c ../../app/vendor-digests.sha256`.
// The second part runs the same checks on synthetic trees: the judge itself is exercised.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { PACKAGE_ROOT } from '../fixtures/unit/builders.mjs';
import {
  MISSING_DIST, builtVendorFiles, digestProblems, readDigests, setProblems,
} from '../fixtures/t3/vendor-digests-check.mjs';

const DIGESTS = path.join(PACKAGE_ROOT, 'app', 'vendor-digests.sha256');
const DIST_APP = path.join(PACKAGE_ROOT, 'dist', 'app');

describe('app/vendor-digests.sha256 against dist/app/assets/vendor-*', () => {
  test('the digests file exists and is in the canonical sha256sum form (sorted, LF, final LF, no blank line)', async () => {
    const { problems, entries } = await readDigests(DIGESTS);
    assert.deepEqual(problems, []);
    assert.ok(entries.size >= 1, 'the digests file lists no file');
  });

  test('dist/app has been built (a missing build is a failure, never a skip)', async () => {
    assert.ok((await builtVendorFiles(DIST_APP)) !== null, MISSING_DIST);
  });

  test('the built vendor-* files are exactly the listed ones', async () => {
    const { entries } = await readDigests(DIGESTS);
    const built = await builtVendorFiles(DIST_APP);
    assert.ok(built !== null, MISSING_DIST);
    assert.ok(entries.size >= 1, 'the digests file is absent or lists no file');
    assert.deepEqual(setProblems(entries, built), []);
  });

  test('the SHA-256 of each built vendor-* file is the listed one', async () => {
    const { entries } = await readDigests(DIGESTS);
    const built = await builtVendorFiles(DIST_APP);
    assert.ok(built !== null, MISSING_DIST);
    assert.ok(entries.size >= 1, 'the digests file is absent or lists no file');
    assert.deepEqual(digestProblems(entries, built), []);
  });
});

const sha = (text) => createHash('sha256').update(text).digest('hex');
const JS = 'assets/vendor-AAAA1111.js';
const CSS = 'assets/vendor-BBBB2222.css';

/** A synthetic `dist/app` and digests file; `files` and `listing` are name -> text. */
async function tree({ files, listing, raw }) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pairsketch-digests-'));
  await mkdir(path.join(root, 'dist', 'app', 'assets'), { recursive: true });
  for (const [name, text] of Object.entries(files)) await writeFile(path.join(root, 'dist', 'app', name), text);
  const digests = path.join(root, 'vendor-digests.sha256');
  if (raw !== undefined) await writeFile(digests, raw);
  else if (listing !== undefined) await writeFile(digests, Object.entries(listing).map(([name, text]) => `${sha(text)}  ${name}\n`).join(''));
  return { root, digests, distApp: path.join(root, 'dist', 'app') };
}

/** Every problem the three checks find on a synthetic tree. */
async function allProblems(spec) {
  const area = await tree(spec);
  try {
    const { problems, entries } = await readDigests(area.digests);
    const built = await builtVendorFiles(area.distApp);
    if (built === null) return [...problems, MISSING_DIST];
    return [...problems, ...setProblems(entries, built), ...digestProblems(entries, built)];
  } finally {
    await rm(area.root, { recursive: true, force: true });
  }
}

describe('the checks behind the judge, on synthetic trees', () => {
  const good = { files: { [JS]: 'js', [CSS]: 'css', 'assets/app-CCCC3333.js': 'own code' }, listing: { [JS]: 'js', [CSS]: 'css' } };

  test('a consistent tree gives no problem (own files are not vendor files)', async () => {
    assert.deepEqual(await allProblems(good), []);
  });

  test('a missing or malformed digests file is a failure', async () => {
    assert.notDeepEqual(await allProblems({ ...good, listing: undefined }), []);
    for (const raw of [
      '',
      `${sha('js')} ${JS}\n`,
      `${sha('js')}  ${JS}`,
      `${sha('js')}  ${JS}\r\n`,
      `${sha('js').toUpperCase()}  ${JS}\n`,
      `# comment\n${sha('js')}  ${JS}\n`,
      `${sha('js')}  ${JS}\n\n`,
      `${sha('css')}  ${CSS}\n${sha('js')}  ${JS}\n`,
      `${sha('js')}  ${JS}\n${sha('js')}  ${JS}\n`,
      `${sha('js')}  dist/app/${JS}\n`,
    ]) {
      assert.notDeepEqual(await allProblems({ files: good.files, raw }), [], JSON.stringify(raw));
    }
  });

  test('a missing dist/app is a failure with the explicit message', async () => {
    const area = await tree(good);
    try {
      assert.equal(await builtVendorFiles(path.join(area.root, 'nowhere')), null);
    } finally {
      await rm(area.root, { recursive: true, force: true });
    }
    assert.match(MISSING_DIST, /^dist\/app is missing: run npm run build before npm test$/);
  });

  test('a vendor file built but not listed, or listed but not built, is a failure', async () => {
    assert.match((await allProblems({ ...good, files: { ...good.files, 'assets/vendor-DDDD4444.css': 'more' } })).join('\n'), /vendor-DDDD4444\.css is built but not listed/);
    assert.match((await allProblems({ files: { [JS]: 'js' }, listing: good.listing })).join('\n'), /vendor-BBBB2222\.css is listed but not built/);
  });

  test('a rebuilt chunk (same radical, new hash in its name) says "expected ..., found ..."', async () => {
    const problems = await allProblems({ files: { [CSS]: 'css', 'assets/vendor-ZZZZ9999.js': 'js v2' }, listing: good.listing });
    const text = problems.join('\n');
    assert.match(text, new RegExp(`expected ${JS} ${sha('js')}, found assets/vendor-ZZZZ9999\\.js ${sha('js v2')}`));
  });

  test('a changed content under the same name is a failure (the digest is compared, not only the name)', async () => {
    const problems = await allProblems({ files: { ...good.files, [JS]: 'tampered' }, listing: good.listing });
    assert.deepEqual(problems, [`${JS}: expected ${sha('js')}, found ${sha('tampered')}`]);
  });

  test('is bounded to dist/app/assets/vendor-*: a bad file beside it, or in dist/replay, is not read', async () => {
    const area = await tree({ files: { ...good.files, 'index.html': 'x', 'fonts-note.txt': 'y' }, listing: good.listing });
    try {
      await mkdir(path.join(area.root, 'dist', 'replay', 'assets'), { recursive: true });
      await writeFile(path.join(area.root, 'dist', 'replay', 'assets', 'vendor-REPLAY99.js'), 'another build');
      const { entries } = await readDigests(area.digests);
      const built = await builtVendorFiles(area.distApp);
      assert.deepEqual([...built.keys()].sort(), [JS, CSS]);
      assert.deepEqual(setProblems(entries, built), []);
      assert.deepEqual(digestProblems(entries, built), []);
    } finally {
      await rm(area.root, { recursive: true, force: true });
    }
  });
});

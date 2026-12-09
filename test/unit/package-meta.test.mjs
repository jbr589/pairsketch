// Judges for the manifest of the published package (ADR-015 sections 2 and 9, plan T3 phase 3b):
// public (no `private`), the release version named by the first section of the changelog, repository and
// licence fields, the `files` list plus NOTICE, `exports` and `bin` unchanged, and a `prepack`
// that produces the declarations (`types/` is gitignored, so a fresh clone has none).

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, test } from 'node:test';
import { PACKAGE_ROOT } from '../fixtures/unit/builders.mjs';

const readPackage = async () => JSON.parse(await readFile(new URL('package.json', `file://${PACKAGE_ROOT}`), 'utf8'));
const readChangelog = () => readFile(new URL('CHANGELOG.md', `file://${PACKAGE_ROOT}`), 'utf8');

/** The `exports` map of the 0.0.0 manifest: the subpaths are part of the public interface. */
const EXPORTS = {
  './scene': { types: './types/scene/index.d.mts', default: './src/scene/index.mjs' },
  './server': { types: './types/server/index.d.mts', default: './src/server/index.mjs' },
  './export': { types: './types/export/index.d.mts', default: './src/export/index.mjs' },
};
const BIN = { pairsketch: 'src/cli/pairsketch.mjs' };
/** The `files` list of the 0.0.0 manifest, plus NOTICE (the Apache-2.0 notice file). */
const FILES = ['src/', 'dist/app/', 'skill/', 'types/', 'README.md', 'CHANGELOG.md', 'NOTICE'];

describe('package.json: identity', () => {
  test('the package is public: no "private" field at all', async () => {
    const manifest = await readPackage();
    assert.equal(Object.hasOwn(manifest, 'private'), false, `"private": ${JSON.stringify(manifest['private'])} must be removed`);
  });

  test('the name is @jbr589/pairsketch and the version is 0.1.1', async () => {
    const manifest = await readPackage();
    assert.equal(manifest.name, '@jbr589/pairsketch');
    assert.equal(manifest.version, '0.1.1');
  });

  test('the first section of the changelog is the version of the manifest, dated', async () => {
    const manifest = await readPackage();
    const first = /^## \[([^\]]+)\](.*)$/m.exec(await readChangelog());
    assert.ok(first, 'CHANGELOG.md has no "## [version]" section');
    assert.equal(first[1], '0.1.1', `the first section is [${first[1]}], not the release`);
    assert.equal(first[1], manifest.version);
    assert.match(first[2], /^ - \d{4}-\d{2}-\d{2}$/, `the first section heading must carry the release date, found "${first[2]}"`);
  });

  test('repository.url is the public repository, exactly', async () => {
    const manifest = await readPackage();
    assert.equal(manifest.repository?.url, 'https://github.com/jbr589/pairsketch');
  });

  test('the licence is Apache-2.0', async () => {
    assert.equal((await readPackage()).license, 'Apache-2.0');
  });

  test('provenance is the business of the CI: no publishConfig.provenance, and an npm test script', async () => {
    const manifest = await readPackage();
    assert.equal(manifest.publishConfig?.provenance, undefined);
    assert.equal(typeof manifest.scripts?.test, 'string');
  });
});

describe('package.json: what the archive carries', () => {
  test('files is the current list plus NOTICE, nothing else', async () => {
    const { files } = await readPackage();
    assert.ok(Array.isArray(files), 'files must be an array');
    assert.deepEqual([...files].sort(), [...FILES].sort());
  });

  test('exports are unchanged (three subpaths, each with types and default)', async () => {
    assert.deepEqual((await readPackage()).exports, EXPORTS);
  });

  test('bin is unchanged', async () => {
    assert.deepEqual((await readPackage()).bin, BIN);
  });
});

describe('package.json: declarations', () => {
  test('scripts.prepack produces the declarations (tsc, or npm run typecheck)', async () => {
    const { scripts } = await readPackage();
    assert.equal(typeof scripts?.prepack, 'string', 'scripts.prepack is missing: types/ is gitignored, the archive would ship none');
    assert.match(scripts.prepack, /(^|[\s&;|(])(tsc|npm run typecheck)(\s|$|[&;|)])/, `prepack does not run the type build: "${scripts.prepack}"`);
  });

  test('the typecheck script it relies on still emits into types/', async () => {
    const { scripts } = await readPackage();
    assert.equal(scripts?.typecheck, 'tsc -p tsconfig.json');
    const tsconfig = JSON.parse(await readFile(new URL('tsconfig.json', `file://${PACKAGE_ROOT}`), 'utf8'));
    assert.equal(tsconfig.compilerOptions?.declarationDir, 'types');
    assert.equal(tsconfig.compilerOptions?.emitDeclarationOnly, true);
  });
});

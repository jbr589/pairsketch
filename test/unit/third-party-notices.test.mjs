// Judge for the notices of the embedded modules (plan T3 phase 6b, finding I1).
//
// `dist/app/THIRD_PARTY_LICENSES.md` and `dist/replay/THIRD_PARTY_LICENSES.md` carry one section
// `## <name> <version>` per embedded module (the font families have their own judge,
// `font-licences`). Each module section must hold a copyright line with a year and a non-empty
// licence text; a section reduced to "License: MIT" does not satisfy the notice obligation of the
// licence. The failure message lists the faulty modules.
//
// A missing `dist/app` or `dist/replay` is a failure, never a skip: run `npm run build`
// (and `npm run build:replay`) first.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import { PACKAGE_ROOT } from '../fixtures/unit/builders.mjs';
import { faultyModules, moduleSections } from '../fixtures/t3/licence-sections.mjs';

const MIT_TEXT =
  'Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation ' +
  'files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, ' +
  'modify, merge, publish, distribute, sublicense, and/or sell copies of the Software.';
const section = (name, body) => `## ${name} 1.0.0\n\n${body}\n\n`;
const complete = (name) => section(name, `License: MIT\n\n\`\`\`text\nMIT License\n\nCopyright (c) 2019 Someone\n\n${MIT_TEXT}\n\`\`\``);
const reduced = (name) => section(name, 'License: MIT');
const noYear = (name) => section(name, `License: MIT\n\n\`\`\`text\nMIT License\n\nCopyright (c) Someone\n\n${MIT_TEXT}\n\`\`\``);
const fonts = '---\n\n## Fonts\n\nnot a module section\n\n### Assistant\n\nno year here\n';

describe('the reader of module notices (synthetic files)', () => {
  test('a complete section is accepted; fonts after "## Fonts" are not module sections', () => {
    const markdown = `# Third-party licenses\n\n${complete('a')}${complete('b')}${fonts}`;
    assert.deepEqual(moduleSections(markdown).map((entry) => entry.title), ['a 1.0.0', 'b 1.0.0']);
    assert.deepEqual(faultyModules(markdown), []);
  });

  test('a section reduced to "License: MIT" is reported', () => {
    const faulty = faultyModules(`# T\n\n${complete('a')}${reduced('b')}${fonts}`);
    assert.deepEqual(faulty.map((entry) => entry.title), ['b 1.0.0']);
    assert.ok(faulty[0].defects.includes('no licence text block'));
  });

  test('a section with licence text but no year is reported', () => {
    const faulty = faultyModules(`# T\n\n${noYear('c')}${complete('a')}${fonts}`);
    assert.deepEqual(faulty.map((entry) => entry.title), ['c 1.0.0']);
    assert.deepEqual(faulty[0].defects, ['no copyright line with a year']);
  });

  test('a copyright line alone is not a licence text', () => {
    const faulty = faultyModules(`# T\n\n${section('d', 'License: MIT\n\n```text\nCopyright (c) 2019 Someone\n```')}${fonts}`);
    assert.deepEqual(faulty.map((entry) => entry.title), ['d 1.0.0']);
    assert.ok(faulty[0].defects.includes('no licence text block'));
  });
});

describe('the waivers are exact (name and version)', () => {
  const upstream = (name, version, copyright) =>
    `## ${name} ${version}\n\nLicense: MIT\n\n\`\`\`text\nMIT License\n\n${copyright}\n\n${MIT_TEXT}\n\`\`\`\n\n`;
  const META = 'Copyright (c) Meta Platforms, Inc. and affiliates.';

  test('a year-less copyright line of a waived name and version is accepted', () => {
    assert.deepEqual(faultyModules(`# T\n\n${upstream('react', '19.3.1', META)}${fonts}`), []);
  });

  test('a waived module whose section lost its copyright line is reported', () => {
    const faulty = faultyModules(`# T\n\n${upstream('react', '19.3.1', '')}${fonts}`);
    assert.deepEqual(faulty.map((entry) => `${entry.title}: ${entry.defects.join(', ')}`), ['react 19.3.1: no copyright line']);
  });

  test('a waived name at another version is back under the full rule', () => {
    const faulty = faultyModules(`# T\n\n${upstream('react', '99.0.0', META)}${fonts}`);
    assert.deepEqual(faulty.map((entry) => entry.title), ['react 99.0.0']);
    assert.deepEqual(faulty[0].defects, ['no copyright line with a year']);
  });

  test('a module without a copyright line by design is accepted at its version only', () => {
    const bare = (version) => `## fractional-indexing ${version}\n\nLicense: CC0-1.0\n\n\`\`\`text\n${MIT_TEXT}\n\`\`\`\n\n`;
    assert.deepEqual(faultyModules(`# T\n\n${bare('3.2.0')}${fonts}`), []);
    assert.deepEqual(faultyModules(`# T\n\n${bare('9.9.9')}${fonts}`).map((entry) => entry.title), ['fractional-indexing 9.9.9']);
  });
});

describe('THIRD_PARTY_LICENSES.md of the built pages', () => {
  for (const target of ['app', 'replay']) {
    test(`dist/${target}: every module section has a copyright line with a year and a licence text`, async () => {
      const file = path.join(PACKAGE_ROOT, 'dist', target, 'THIRD_PARTY_LICENSES.md');
      let markdown;
      try {
        markdown = await readFile(file, 'utf8');
      } catch {
        assert.fail(`dist/${target}/THIRD_PARTY_LICENSES.md is missing: run npm run build (and npm run build:replay)`);
      }
      assert.ok(moduleSections(markdown).length > 0, `dist/${target}: no module section found`);
      const faulty = faultyModules(markdown);
      assert.deepEqual(
        faulty.map(({ title, defects }) => `${title}: ${defects.join(', ')}`),
        [],
        `dist/${target}: ${faulty.length} module(s) without a complete notice:\n${faulty.map(({ title }) => `  - ${title}`).join('\n')}`,
      );
    });
  }
});

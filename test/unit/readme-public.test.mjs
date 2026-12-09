// Judges for the README of the public repository (plan T3, gabarit of the wave): the language
// statement, the mirror statement, the non-affiliation sentence, and an npm install.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { before, describe, test } from 'node:test';
import { PACKAGE_ROOT } from '../fixtures/unit/builders.mjs';

let readme = '';

before(async () => {
  readme = await readFile(path.join(PACKAGE_ROOT, 'README.md'), 'utf8');
});

/** The text of the `## <title>` section, up to the next `## ` heading. */
function section(title) {
  const lines = readme.split('\n');
  const start = lines.findIndex((line) => line === `## ${title}`);
  if (start === -1) return null;
  const end = lines.findIndex((line, n) => n > start && line.startsWith('## '));
  return lines.slice(start + 1, end === -1 ? undefined : end).join('\n');
}

describe('README.md of the public repository', () => {
  test('says that everything in the repository is in English', () => {
    assert.ok(readme.includes('Everything in this repository is in English'), 'the sentence "Everything in this repository is in English" is missing');
  });

  test('says that this is a mirror repository, contributions ported by hand', () => {
    assert.ok(
      readme.includes('This is a mirror repository: contributions are reviewed and ported by hand'),
      'the sentence "This is a mirror repository: contributions are reviewed and ported by hand" is missing',
    );
  });

  test('keeps the non-affiliation sentence about Excalidraw', () => {
    assert.match(readme, /pairsketch is an independent project[^.]*not affiliated with (it|Excalidraw)\./);
  });

  test('has an Install section with an npm install of the package in a code block', () => {
    const install = section('Install');
    assert.ok(install !== null, 'README.md has no "## Install" section');
    const blocks = [...install.matchAll(/```[a-z]*\n([\s\S]*?)```/g)].map((match) => match[1]);
    assert.ok(blocks.some((block) => /^\s*npm (install|i)\b[^\n]*@jbr589\/pairsketch\b/m.test(block)), 'no "npm install ... @jbr589/pairsketch" line in a code block of ## Install');
  });

  test('the language and contributions section follows the statements above', () => {
    const language = section('Language and contributions');
    assert.ok(language !== null, 'README.md has no "## Language and contributions" section');
    assert.ok(language.includes('Everything in this repository is in English'));
    assert.ok(language.includes('This is a mirror repository: contributions are reviewed and ported by hand'));
  });
});

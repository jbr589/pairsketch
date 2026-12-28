// Judges for the README of the public repository (plan T3, gabarit of the wave): the language
// statement, the mirror statement, the non-affiliation sentence, and an npm install.
// And two facts of the code that it states: which tools take a list, and what is pure.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { before, describe, test } from 'node:test';
import { PACKAGE_ROOT } from '../fixtures/unit/builders.mjs';
import { withDir } from '../fixtures/unit/cli-harness.mjs';
import { withClient } from '../fixtures/unit/mcp-kit.mjs';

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

/** The paragraphs of a text, code blocks left out, each on one line. */
function paragraphs(text) {
  return text.replace(/^ *```[\s\S]*?^ *```$/gm, '').split(/\n\s*\n/).map((paragraph) => paragraph.replace(/\s+/g, ' '));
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

  test('names its section on the limits after the major and minor version of package.json', async () => {
    const { version } = JSON.parse(await readFile(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'));
    const [major, minor] = version.split('.');
    const headings = readme.split('\n').filter((line) => line.startsWith('## Limits'));
    assert.deepEqual(headings, [`## Limits (version ${major}.${minor})`]);
  });

  test('the language and contributions section follows the statements above', () => {
    const language = section('Language and contributions');
    assert.ok(language !== null, 'README.md has no "## Language and contributions" section');
    assert.ok(language.includes('Everything in this repository is in English'));
    assert.ok(language.includes('This is a mirror repository: contributions are reviewed and ported by hand'));
  });

  test('names, where it gives the 1 to 100 items, the tools that write a list and no other', async () => {
    let tools = [];
    await withDir(async ({ dir }) => {
      await withClient(dir, '2026-07-28', async (_call, client) => ({ tools } = await client.listTools()));
    });
    const takesAList = ({ inputSchema }) => Object.values(inputSchema.properties ?? {}).some(({ type }) => type === 'array');
    const writingLists = tools.filter((tool) => tool.annotations?.readOnlyHint === false && takesAList(tool)).map(({ name }) => name);
    assert.ok(writingLists.length > 0, 'no writing tool takes a list: the listing is not read as expected');
    const limits = paragraphs(section('A second way in (MCP)') ?? '').filter((paragraph) => paragraph.includes('1 to 100'));
    assert.equal(limits.length, 1, 'one paragraph of the MCP section gives the "1 to 100" items');
    const named = tools.map(({ name }) => name).filter((name) => limits[0].includes(`\`${name}\``));
    assert.deepEqual(named.sort(), writingLists.sort());
  });

  test('calls nothing pure in a sentence that names /server', () => {
    const naming = paragraphs(readme).flatMap((paragraph) => paragraph.split(/(?<=[.!?]) /)).filter((sentence) => /\/server\b/.test(sentence));
    assert.ok(naming.length > 0, 'no sentence names /server');
    assert.deepEqual(naming.filter((sentence) => /\bpure\b/i.test(sentence)), []);
  });
});

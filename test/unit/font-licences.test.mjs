// Judges for the licence of every embedded font (ADR-015 section 9, plan T3 phase 3b, gate J-LIC).
//
//  - every `.woff2` of `dist/app` and `dist/replay` has its `name` table read (WOFF2: header,
//    directory, Brotli stream) and the entries 0 (copyright), 13 (licence) and 14 (licence URL)
//    are compared to the family and the licence `app/FONT-LICENSES.md` declares for it;
//  - the exact text of those entries is printed per family (the primary piece of the gate);
//  - `dist/app/THIRD_PARTY_LICENSES.md` and `dist/replay/THIRD_PARTY_LICENSES.md` carry, for each
//    family embedded there, its copyright line and the FULL text of its licence. The contract the
//    judge reads: a markdown heading names the family, and the section under it (up to the next
//    heading of the same or a shallower level) holds a copyright line (it opens with "Copyright", "(c)" or
//    the copyright sign and carries a year; the "Copyright Holder" of the licence text is not one),
//    then the licence text (SIL OFL 1.1 for the OFL families, MIT for Comic Shanns).
//
// A missing `dist/app` or `dist/replay` is a failure, never a skip: run the builds first
// (`npm run build`, `npm run build:replay`).

import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import { PACKAGE_ROOT } from '../fixtures/unit/builders.mjs';
import { NAME_ID, entriesOf, nameRecords } from '../fixtures/t3/woff2-name.mjs';

/**
 * Families whose `name` table does not state their licence but whose licence was established
 * from the upstream licence file at the J-LIC gate. Only the author of the judges adds a family
 * here, after that gate; the implementer never does.
 * @type {string[]}
 */
// J-LIC gate (2026-12-09): the name tables of the Excalifont subsets carry only a copyright line (entries 13 and 14 were
// dropped by the subsetter). The licence is established on the upstream source file instead: excalidraw/excalidraw at
// tag v0.18.1 (a2ec2889babf7d2295469c6d90ebe77fae57df84), packages/excalidraw/fonts/Excalifont/index.ts, which records the
// name table of the original font file with the SIL Open Font License 1.1 in full.
const TABLE_EVIDENCE_WAIVED = ['Excalifont'];

/** Directory of `fonts/` -> family name of FONT-LICENSES.md (others keep their directory name). */
const FAMILY_OF_DIRECTORY = { Cascadia: 'Cascadia Code', ComicShanns: 'Comic Shanns', Liberation: 'Liberation Sans', Lilita: 'Lilita One' };

const squash = (text) => text.replace(/\s+/g, ' ').trim();
const flatten = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

const OFL_ANCHORS = [
  'SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007',
  'PREAMBLE',
  'DEFINITIONS',
  'PERMISSION & CONDITIONS',
  'Permission is hereby granted, free of charge, to any person obtaining a copy of the Font Software',
  'TERMINATION',
  'DISCLAIMER',
  'THE FONT SOFTWARE IS PROVIDED "AS IS"',
  'OTHER DEALINGS IN THE FONT SOFTWARE.',
];
const MIT_ANCHORS = [
  'Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software")',
  'The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.',
  'THE SOFTWARE IS PROVIDED "AS IS"',
  'OTHER DEALINGS IN THE SOFTWARE.',
];

async function walk(directory) {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...(await walk(full)));
    else found.push(full);
  }
  return found.sort();
}

/** The licence table of FONT-LICENSES.md: family -> { kind: 'OFL' | 'MIT' | other, cell, upstream }. */
async function declaredFamilies() {
  const text = await readFile(path.join(PACKAGE_ROOT, 'app', 'FONT-LICENSES.md'), 'utf8');
  const declared = new Map();
  for (const line of text.split('\n').filter((row) => row.startsWith('|')).slice(2)) {
    const [, family, , licence, upstream] = line.split('|').map((cell) => cell.trim());
    const kind = licence.startsWith('SIL Open Font License 1.1') ? 'OFL' : licence.startsWith('MIT') ? 'MIT' : 'other';
    declared.set(family, { kind, cell: licence, upstream });
  }
  return declared;
}

/** The embedded `.woff2` files of one build, by family: Map(family -> [{ file, records }]). */
async function embeddedFonts(site) {
  const root = path.join(PACKAGE_ROOT, 'dist', site);
  const present = await readdir(root).then(() => true, () => false);
  assert.ok(present, `dist/${site} is missing: run ${site === 'app' ? 'npm run build' : 'npm run build:replay'} before npm test`);
  const families = new Map();
  for (const file of (await walk(root)).filter((name) => name.endsWith('.woff2'))) {
    const relative = path.relative(root, file).split(path.sep);
    const family = relative[0] === 'fonts' ? FAMILY_OF_DIRECTORY[relative[1]] ?? relative[1] : path.basename(file).split('-')[0];
    const records = nameRecords(await readFile(file));
    if (!families.has(family)) families.set(family, []);
    families.get(family).push({ file: relative.join('/'), records });
  }
  assert.ok(families.size > 0, `dist/${site} embeds no .woff2 file`);
  return families;
}

/** Whether the entries 0, 13 and 14 of a font state the licence `kind`. */
function statesLicence(records, kind) {
  const text = [NAME_ID.copyright, NAME_ID.license, NAME_ID.licenseUrl].flatMap((id) => entriesOf(records, id)).join('\n');
  if (kind === 'OFL') return /SIL Open Font License|scripts\W+sil\W+org\W+OFL|openfontlicense/i.test(text);
  if (kind === 'MIT') return /MIT License/i.test(text) && /Permission is hereby granted/.test(text);
  return false;
}

describe('J-LIC: the name table of every embedded font', () => {
  test('every embedded family has a row in FONT-LICENSES.md, under the OFL 1.1 or the MIT licence; Xiaolai is not embedded', async () => {
    const declared = await declaredFamilies();
    const families = new Set([...(await embeddedFonts('app')).keys(), ...(await embeddedFonts('replay').catch(() => new Map())).keys()]);
    assert.equal(families.has('Xiaolai'), false, 'Xiaolai has no established licence and must not be embedded');
    const problems = [];
    for (const family of families) {
      const row = declared.get(family);
      if (row === undefined) problems.push(`${family}: no row in app/FONT-LICENSES.md`);
      else if (row.kind === 'other') problems.push(`${family}: licence "${row.cell}" is neither the OFL 1.1 nor MIT`);
    }
    assert.deepEqual(problems, []);
  });

  test('each file names its family (entry 1) and carries a copyright entry (entry 0)', async () => {
    const problems = [];
    for (const site of ['app', 'replay']) {
      const families = await embeddedFonts(site).catch(() => new Map());
      for (const [family, files] of families) {
        for (const { file, records } of files) {
          const names = entriesOf(records, NAME_ID.family);
          if (!names.some((name) => flatten(name).startsWith(flatten(family)))) problems.push(`${site}/${file}: family entry ${JSON.stringify(names)} does not start with ${family}`);
          if (!entriesOf(records, NAME_ID.copyright).some((text) => text.trim() !== '')) problems.push(`${site}/${file}: no copyright entry`);
        }
      }
    }
    assert.ok((await embeddedFonts('app')).size > 0);
    assert.deepEqual(problems, []);
  });

  test('the entries 0, 13 and 14 of every family establish the licence FONT-LICENSES.md declares', async () => {
    const declared = await declaredFamilies();
    const problems = [];
    for (const site of ['app', 'replay']) {
      const families = await embeddedFonts(site).catch(() => new Map());
      for (const [family, files] of families) {
        if (TABLE_EVIDENCE_WAIVED.includes(family)) continue;
        const kind = declared.get(family)?.kind ?? 'other';
        const silent = files.filter(({ records }) => !statesLicence(records, kind));
        if (silent.length > 0) {
          problems.push(`${site}: ${family}: ${silent.length} of ${files.length} file(s) have a name table (entries 0, 13, 14) that does not state the ${kind === 'MIT' ? 'MIT licence' : 'SIL Open Font License'} declared for the family`);
        }
      }
    }
    assert.ok((await embeddedFonts('app')).size > 0);
    assert.deepEqual(problems, []);
  });

  test('prints, per family, the exact text of the entries 0, 13 and 14 (the primary piece of J-LIC)', async () => {
    const lines = [];
    for (const site of ['app', 'replay']) {
      const families = await embeddedFonts(site).catch(() => new Map());
      for (const [family, files] of families) {
        const declared = await declaredFamilies();
        lines.push(`=== ${site}: ${family} (${files.length} file(s); declared: ${declared.get(family)?.cell ?? 'no row'}) ===`);
        const seen = new Map();
        for (const { file, records } of files) {
          const key = JSON.stringify([NAME_ID.copyright, NAME_ID.license, NAME_ID.licenseUrl].map((id) => entriesOf(records, id)));
          if (!seen.has(key)) seen.set(key, []);
          seen.get(key).push(file);
        }
        for (const [key, names] of seen) {
          const [copyright, licence, url] = JSON.parse(key);
          lines.push(`-- files: ${names.join(', ')}`);
          lines.push(`   entry 0 (copyright): ${copyright.length === 0 ? '(absent)' : JSON.stringify(copyright)}`);
          lines.push(`   entry 13 (licence): ${licence.length === 0 ? '(absent)' : JSON.stringify(licence)}`);
          lines.push(`   entry 14 (licence URL): ${url.length === 0 ? '(absent)' : JSON.stringify(url)}`);
        }
      }
    }
    assert.ok((await embeddedFonts('app')).size > 0, 'nothing to print');
    console.log(lines.join('\n'));
  });
});

/** The section of a markdown text under the first heading that names `family`, or null. */
function sectionOf(markdown, family) {
  const lines = markdown.split('\n');
  const start = lines.findIndex((line) => /^#{1,6}\s/.test(line) && line.toLowerCase().includes(family.toLowerCase()));
  if (start === -1) return null;
  const depth = /^(#+)/.exec(lines[start])[1].length;
  let end = lines.length;
  for (let n = start + 1; n < lines.length; n += 1) {
    const heading = /^(#+)\s/.exec(lines[n]);
    if (heading !== null && heading[1].length <= depth) {
      end = n;
      break;
    }
  }
  return lines.slice(start + 1, end).join('\n');
}

/** Problems of one `THIRD_PARTY_LICENSES.md` against the families embedded alongside it. */
async function noticeProblems(site) {
  const families = await embeddedFonts(site);
  const declared = await declaredFamilies();
  const notice = await readFile(path.join(PACKAGE_ROOT, 'dist', site, 'THIRD_PARTY_LICENSES.md'), 'utf8').catch(() => null);
  assert.ok(notice !== null, `dist/${site}/THIRD_PARTY_LICENSES.md is missing`);
  const problems = [];
  for (const family of families.keys()) {
    const section = sectionOf(notice, family);
    if (section === null) {
      problems.push(`${site}: no heading names the family ${family}`);
      continue;
    }
    if (!/^\s*(?:[*>-]\s*)?(?:Copyright\b[^\n]*?|\(c\)\s*|\u00a9\s*)\b(?:19|20)\d\d\b/im.test(section)) problems.push(`${site}: ${family}: no copyright line`);
    const kind = declared.get(family)?.kind;
    const anchors = kind === 'MIT' ? MIT_ANCHORS : OFL_ANCHORS;
    const flat = squash(section);
    let from = 0;
    for (const anchor of anchors) {
      const at = flat.indexOf(squash(anchor), from);
      if (at === -1) {
        problems.push(`${site}: ${family}: the full ${kind === 'MIT' ? 'MIT' : 'SIL OFL 1.1'} text is not there (missing, or out of order: "${anchor.slice(0, 50)}")`);
        break;
      }
      from = at + anchor.length;
    }
  }
  return problems;
}

describe('J-LIC: the notice of each build carries the licence text of every embedded family', () => {
  test('dist/app/THIRD_PARTY_LICENSES.md: copyright line and full licence text per family', async () => {
    assert.deepEqual(await noticeProblems('app'), []);
  });

  test('dist/replay/THIRD_PARTY_LICENSES.md: copyright line and full licence text per family', async () => {
    assert.deepEqual(await noticeProblems('replay'), []);
  });
});

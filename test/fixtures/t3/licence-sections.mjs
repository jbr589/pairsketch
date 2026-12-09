// Reader for the module sections of a `THIRD_PARTY_LICENSES.md` file (judge helper, no application code).
//
// Format read from the built files: a title, an introduction, then one section per module,
//
//   ## <name> <version>
//
//   License: <spdx>
//
//   ```text
//   <copyright line(s) and licence text>
//   ```
//
// up to the line `---` and the `## Fonts` heading, after which come the font families (they have
// their own judge, `font-licences`). A module section is any `## ` heading before that point.

/**
 * Modules whose upstream licence text, copied verbatim, has a copyright line without a year. The
 * text is the upstream one and must not be altered, so only the year requirement is waived: the
 * copyright line itself stays required. Keys are `<name>@<version>`: a version bump brings the
 * module back under the full rule until its text is read again. Established at the 6b gate
 * (2026-12-09) by reading the built `THIRD_PARTY_LICENSES.md`; only the author of the judges adds
 * a module here, after reading its text; the implementer never does.
 * @type {Record<string, string>}
 */
export const YEAR_WAIVED = {
  'clsx@1.1.1': 'MIT, "Copyright (c) Luke Edwards", no year upstream',
  'lodash.debounce@4.0.8': 'MIT, "Copyright jQuery Foundation and other contributors", no year upstream',
  'lodash.throttle@4.1.1': 'MIT, "Copyright jQuery Foundation and other contributors", no year upstream',
  'react@19.3.1': 'MIT, "Copyright (c) Meta Platforms, Inc. and affiliates.", no year upstream',
  'react-dom@19.3.1': 'MIT, "Copyright (c) Meta Platforms, Inc. and affiliates.", no year upstream',
  'scheduler@0.28.0': 'MIT, "Copyright (c) Meta Platforms, Inc. and affiliates.", no year upstream',
  'tslib@2.9.1': '0BSD, "Copyright (c) Microsoft Corporation.", no year upstream',
  'use-sync-external-store@1.7.0': 'MIT, "Copyright (c) Meta Platforms, Inc. and affiliates.", no year upstream',
};

/**
 * Modules whose upstream text has no copyright line at all (same `<name>@<version>` keys): the
 * line requirement is waived for them, the licence text block stays required.
 * @type {Record<string, string>}
 */
export const LINE_WAIVED = {
  'browser-fs-access@0.29.1': 'Apache-2.0 text: a licence without a copyright line of its own',
  'fractional-indexing@3.2.0': 'CC0-1.0 dedication: no copyright line by design',
};

const COPYRIGHT_WITH_YEAR = /(?:copyright|\(c\)|©)[^\n]*\b(?:19|20)\d{2}\b/i;
// A line that opens with the copyright mark (the licence body says "the above copyright notice" mid-line).
const COPYRIGHT_LINE = /^\s*(?:copyright|\(c\)|©)/im;
const MIN_LICENCE_TEXT = 200;

/** The `<name>@<version>` key of a section title `<name> <version>`. @param {string} title */
function moduleKey(title) {
  return title.replace(/\s+(\S+)$/, '@$1');
}

/** @param {string} markdown @returns {{ title: string, body: string }[]} */
export function moduleSections(markdown) {
  const lines = markdown.split('\n');
  const sections = [];
  let current = null;
  for (const line of lines) {
    if (/^## /.test(line)) {
      if (/^## Fonts\s*$/.test(line)) break;
      current = { title: line.slice(3).trim(), lines: [] };
      sections.push(current);
    } else if (current) {
      current.lines.push(line);
    }
  }
  return sections.map(({ title, lines: body }) => ({ title, body: body.join('\n') }));
}

/**
 * Defects of one section body: no copyright line carrying a year (`yearWaived`: no copyright line
 * at all inside the text block; `lineWaived`: no copyright line required), no licence text block,
 * or a licence text block too short to be a licence (the copyright line alone is not one).
 * @param {string} body @returns {string[]}
 */
export function sectionDefects(body, { yearWaived = false, lineWaived = false } = {}) {
  const defects = [];
  const fenced = /```[a-z]*\n([\s\S]*?)\n```/.exec(body);
  const block = fenced ? fenced[1] : '';
  if (lineWaived) {
    // no copyright line required
  } else if (yearWaived) {
    if (!COPYRIGHT_LINE.test(block)) defects.push('no copyright line');
  } else if (!COPYRIGHT_WITH_YEAR.test(body)) defects.push('no copyright line with a year');
  const licenceText = block
    .split('\n')
    .filter((line) => !COPYRIGHT_WITH_YEAR.test(line))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (licenceText === '') defects.push('no licence text block');
  else if (licenceText.length < MIN_LICENCE_TEXT) defects.push('licence text block too short');
  return defects;
}

/** @param {string} markdown @returns {{ title: string, defects: string[] }[]} the faulty module sections */
export function faultyModules(markdown) {
  return moduleSections(markdown)
    .map(({ title, body }) => ({
      title,
      defects: sectionDefects(body, {
        yearWaived: Object.hasOwn(YEAR_WAIVED, moduleKey(title)),
        lineWaived: Object.hasOwn(LINE_WAIVED, moduleKey(title)),
      }),
    }))
    .filter(({ defects }) => defects.length > 0);
}

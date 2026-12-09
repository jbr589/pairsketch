// The checks behind `test/unit/vendor-digests.test.mjs`, parameterised on the two locations so the
// judge can also be run against synthetic trees. Contract: ADR-011, "Contrat du juge de digests".
// No application code lives here.

import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

const LINE = /^([0-9a-f]{64}) {2}(assets\/vendor-[A-Za-z0-9_-]+\.(?:js|css))$/;
export const MISSING_DIST = 'dist/app is missing: run npm run build before npm test';

/** @param {string} name @returns {string} `vendor.js` for `vendor-<hash>.js`: the name without its hash */
const radical = (name) => name.replace(/^(assets\/vendor)-[A-Za-z0-9_-]+(\.(?:js|css))$/, '$1$2');

/**
 * Problems of the digests file: absent, or not in the canonical `sha256sum` form (a line that does
 * not match, a path out of order or repeated, a CR, no final LF, an empty line, no entry at all).
 * @param {string} file
 * @returns {Promise<{ problems: string[], entries: Map<string, string> }>}
 */
export async function readDigests(file) {
  const entries = new Map();
  const text = await readFile(file, 'utf8').catch(() => null);
  if (text === null) return { problems: [`${path.basename(file)} is missing`], entries };
  const problems = [];
  if (text === '') problems.push('the digests file is empty');
  else if (!text.endsWith('\n')) problems.push('the digests file does not end with a line feed');
  if (text.includes('\r')) problems.push('the digests file has a carriage return (LF only)');
  const lines = text.endsWith('\n') ? text.slice(0, -1).split('\n') : text.split('\n');
  let previous = null;
  for (const [n, line] of lines.entries()) {
    const match = LINE.exec(line);
    if (match === null) {
      problems.push(`line ${n + 1} is not "<sha256 in lower-case hex>  assets/vendor-<name>.(js|css)": ${JSON.stringify(line.slice(0, 100))}`);
      continue;
    }
    const [, sha, name] = match;
    if (entries.has(name)) problems.push(`line ${n + 1}: ${name} is listed twice`);
    if (previous !== null && Buffer.compare(Buffer.from(previous), Buffer.from(name)) >= 0 && previous !== name) {
      problems.push(`line ${n + 1}: ${name} is out of order (the list is sorted by bytes)`);
    }
    previous = name;
    entries.set(name, sha);
  }
  return { problems, entries };
}

/**
 * The `vendor-*` regular files of `<distApp>/assets`, as `assets/<name>` -> sha256, or `null` when
 * `<distApp>/assets` is absent. Reads nothing else.
 * @param {string} distApp
 * @returns {Promise<Map<string, string> | null>}
 */
export async function builtVendorFiles(distApp) {
  const assets = path.join(distApp, 'assets');
  const names = await readdir(assets).catch(() => null);
  if (names === null) return null;
  const found = new Map();
  for (const name of names.filter((entry) => entry.startsWith('vendor-')).sort()) {
    const info = await stat(path.join(assets, name));
    if (info.isFile()) found.set(`assets/${name}`, createHash('sha256').update(await readFile(path.join(assets, name))).digest('hex'));
  }
  return found;
}

/**
 * The set of built files against the listed ones: a file missing or in excess is reported with the
 * listed or built file of the same radical when there is one (`expected ..., found ...`).
 * @param {Map<string, string>} listed
 * @param {Map<string, string>} built
 * @returns {string[]}
 */
export function setProblems(listed, built) {
  const problems = [];
  const missing = [...listed.keys()].filter((name) => !built.has(name));
  const extra = [...built.keys()].filter((name) => !listed.has(name));
  for (const name of missing) {
    const twin = extra.find((other) => radical(other) === radical(name));
    problems.push(twin === undefined
      ? `${name} is listed but not built`
      : `expected ${name} ${listed.get(name)}, found ${twin} ${built.get(twin)}`);
  }
  for (const name of extra) {
    if (missing.some((other) => radical(other) === radical(name))) continue;
    problems.push(`${name} is built but not listed`);
  }
  return problems;
}

/**
 * The digest of each file listed and built under the same name must be equal.
 * @param {Map<string, string>} listed
 * @param {Map<string, string>} built
 * @returns {string[]}
 */
export function digestProblems(listed, built) {
  const problems = [];
  for (const [name, sha] of listed) {
    const found = built.get(name);
    if (found !== undefined && found !== sha) problems.push(`${name}: expected ${sha}, found ${found}`);
  }
  return problems;
}

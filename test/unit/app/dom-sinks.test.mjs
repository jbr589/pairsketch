// Static judge for the DOM sinks of the browser application. It walks the client sources
// under app/ (every .ts, .tsx, .js, .jsx, .mjs and .html file, skipping node_modules, dist
// and hidden folders) and fails on any use of a dangerous DOM sink that is not listed in
// EXCEPTIONS below. The rules are the classic sinks: innerHTML, outerHTML, insertAdjacentHTML,
// document.write/writeln, eval(...), new Function, srcdoc, javascript: URLs, and
// setTimeout/setInterval whose first argument is a string (a function, arrow or identifier
// argument is legitimate). Comments are stripped before the scan while keeping line numbers,
// so a commented-out example is not a false positive. Every exception is checked to still be
// used, so the list never goes stale.

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

const ROOT_DIR = fileURLToPath(new URL('../../../', import.meta.url));
const APP_DIR = fileURLToPath(new URL('../../../app/', import.meta.url));

/** File extensions scanned as client source. */
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.html']);

/** Directory names never entered. */
const SKIPPED_DIRS = new Set(['node_modules', 'dist']);

/**
 * One tolerated use of a DOM sink. `file` is the exact path from the repo root, `rule` one of
 * the rule names below, `pattern` a substring of the offending line, `why` a one-line reason.
 * @typedef {{ file: string, rule: string, pattern: string, why: string }} Exception
 */

// No legitimate DOM-sink use was found. To tolerate one, add an entry here:
// { file: 'app/src/X.tsx', rule: 'innerHTML', pattern: 'el.innerHTML = ', why: 'one concrete line' }.
/** @type {Exception[]} */
const EXCEPTIONS = [];

/** The DOM-sink rules: a named regular expression run against the comment-stripped source. */
const RULES = [
  { name: 'innerHTML', re: /innerHTML/g },
  { name: 'outerHTML', re: /outerHTML/g },
  { name: 'insertAdjacentHTML', re: /insertAdjacentHTML/g },
  { name: 'document.write', re: /document\.write(?:ln)?\b/g },
  { name: 'eval', re: /\beval\s*\(/g },
  { name: 'new Function', re: /\bnew\s+Function\b/g },
  { name: 'setTimeout/setInterval', re: /\b(?:setTimeout|setInterval)\s*\(\s*['"`]/g },
  { name: 'srcdoc', re: /\bsrcdoc\b/gi },
  { name: 'javascript:', re: /\b(?:href|src)\b\s*=\s*['"`]?[\t ]*javascript\s*:/gi },
];

/**
 * Removes `//` line comments and block comments, replacing every removed character by a space
 * (newlines are kept), so the result keeps the exact line numbering of the source.
 *
 * @param {string} text
 * @returns {string}
 */
export function stripComments(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === '/' && text[i + 1] === '/') {
      let end = i;
      while (end < text.length && text[end] !== '\n') end += 1;
      out += ' '.repeat(end - i);
      i = end;
    } else if (text[i] === '/' && text[i + 1] === '*') {
      let end = i + 2;
      while (end < text.length && !(text[end] === '*' && text[end + 1] === '/')) end += 1;
      end = end < text.length ? end + 2 : end;
      out += text.slice(i, end).replace(/[^\n]/g, ' ');
      i = end;
    } else {
      out += text[i];
      i += 1;
    }
  }
  return out;
}

/** Start offset of every line of `text`. */
function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) if (text[i] === '\n') starts.push(i + 1);
  return starts;
}

/** 1-based line number of the character at `index`. */
function lineNumberAt(starts, index) {
  let line = 1;
  for (let i = 1; i < starts.length && starts[i] <= index; i += 1) line += 1;
  return line;
}

/** The trimmed text of line `line` (1-based). */
function lineText(text, starts, line) {
  const start = starts[line - 1];
  const end = text.indexOf('\n', start);
  return text.slice(start, end === -1 ? text.length : end).trim();
}

/**
 * Every DOM-sink use in `clean` (the comment-stripped source): one record per match.
 *
 * @param {string} clean
 * @returns {Array<{ line: number, rule: string, text: string }>}
 */
export function findViolations(clean) {
  const starts = lineStarts(clean);
  /** @type {Array<{ line: number, rule: string, text: string }>} */
  const violations = [];
  for (const { name, re } of RULES) {
    for (const match of clean.matchAll(re)) {
      const line = lineNumberAt(starts, match.index);
      violations.push({ line, rule: name, text: lineText(clean, starts, line) });
    }
  }
  return violations;
}

/** Collects every client source file under `dir`, skipping the ignored folders. */
async function collectSourceFiles(dir) {
  /** @type {string[]} */
  let files = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const name = entry.name;
    if (name.startsWith('.') || SKIPPED_DIRS.has(name)) continue;
    const full = path.join(dir, name);
    if (entry.isDirectory()) files = files.concat(await collectSourceFiles(full));
    else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(name))) files.push(full);
  }
  return files;
}

/** Scans app/ and returns every violation with its file (path from the repo root). */
async function scan() {
  const files = (await collectSourceFiles(APP_DIR)).sort();
  /** @type {Array<{ file: string, line: number, rule: string, text: string }>} */
  const violations = [];
  for (const full of files) {
    const file = path.relative(ROOT_DIR, full).split(path.sep).join('/');
    const clean = stripComments(await readFile(full, 'utf8'));
    for (const violation of findViolations(clean)) violations.push({ file, ...violation });
  }
  violations.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file.localeCompare(b.file)));
  return { files, violations };
}

/** A short, single-line excerpt of the offending line for the report. */
function excerpt(line) {
  const text = line.trim();
  return text.length <= 100 ? text : `${text.slice(0, 97)}...`;
}

/**
 * @param {{ file: string, line: number, rule: string, text: string }} violation
 * @returns {string}
 */
function formatViolation(violation) {
  return `${violation.file}:${violation.line}  ${violation.rule}  ${excerpt(violation.text)}`;
}

/** Format problems in EXCEPTIONS: unknown rule, wildcard file, empty pattern, bad reason. */
function exceptionProblems(exceptions) {
  const names = new Set(RULES.map((rule) => rule.name));
  /** @type {string[]} */
  const problems = [];
  for (const entry of exceptions) {
    if (typeof entry.file !== 'string' || entry.file === '') problems.push('an exception has an empty file');
    if (entry.file.endsWith('*')) problems.push(`exception file must not be a wildcard: ${entry.file}`);
    if (!names.has(entry.rule)) problems.push(`exception rule is not one of the rules: ${entry.rule}`);
    if (typeof entry.pattern !== 'string' || entry.pattern === '') problems.push(`exception pattern must not be empty (${entry.file} ${entry.rule})`);
    if (typeof entry.why !== 'string' || entry.why.trim() === '') problems.push(`exception why must not be empty (${entry.file} ${entry.rule})`);
    if (entry.why.includes('\n')) problems.push(`exception why must be a single line (${entry.file} ${entry.rule})`);
  }
  return problems;
}

describe('DOM sinks in the client sources', () => {
  it('allows only the sinks listed in EXCEPTIONS', async () => {
    const { files, violations } = await scan();
    /** @type {string[]} */
    const problems = [];
    if (files.length === 0) problems.push('no client source file found under app/');
    problems.push(...exceptionProblems(EXCEPTIONS));

    /** @type {Array<{ file: string, line: number, rule: string, text: string }>} */
    const uncovered = [];
    const used = new Set();
    for (const violation of violations) {
      let covered = false;
      for (let i = 0; i < EXCEPTIONS.length; i += 1) {
        const entry = EXCEPTIONS[i];
        if (entry.file === violation.file && entry.rule === violation.rule && violation.text.includes(entry.pattern)) {
          covered = true;
          used.add(i);
        }
      }
      if (!covered) uncovered.push(violation);
    }
    if (uncovered.length > 0) {
      problems.push(`unapproved DOM sinks:\n${uncovered.map(formatViolation).join('\n')}`);
    }
    const stale = EXCEPTIONS.filter((entry, i) => !used.has(i));
    if (stale.length > 0) {
      problems.push(`stale exceptions:\n${stale.map((entry) => `${entry.file}  ${entry.rule}  ${entry.pattern}`).join('\n')}`);
    }
    assert.ok(problems.length === 0, problems.join('\n\n'));
  });
});

/** The violations of one rule found in a snippet of source. */
function detected(text, rule) {
  return findViolations(stripComments(text)).filter((violation) => violation.rule === rule);
}

describe('judge self-test', () => {
  it('innerHTML', () => {
    assert.ok(detected('el.innerHTML = x', 'innerHTML').length > 0, 'an innerHTML assignment must be detected');
    assert.equal(detected('// el.innerHTML = x', 'innerHTML').length, 0, 'a commented innerHTML must not be detected');
    assert.equal(detected('el.textContent = x', 'innerHTML').length, 0, 'textContent must not be detected');
  });

  it('outerHTML', () => {
    assert.ok(detected('el.outerHTML = "<i>y</i>"', 'outerHTML').length > 0, 'an outerHTML assignment must be detected');
    assert.equal(detected('el.textContent = "y"', 'outerHTML').length, 0, 'textContent must not be detected');
  });

  it('insertAdjacentHTML', () => {
    assert.ok(detected("el.insertAdjacentHTML('beforeend', x)", 'insertAdjacentHTML').length > 0, 'an insertAdjacentHTML call must be detected');
    assert.equal(detected('el.appendChild(x)', 'insertAdjacentHTML').length, 0, 'appendChild must not be detected');
  });

  it('document.write', () => {
    assert.ok(detected('document.write(x)', 'document.write').length > 0, 'document.write must be detected');
    assert.ok(detected('document.writeln(x)', 'document.write').length > 0, 'document.writeln must be detected');
    assert.equal(detected("document.createElement('div')", 'document.write').length, 0, 'createElement must not be detected');
  });

  it('eval', () => {
    assert.ok(detected('eval(code)', 'eval').length > 0, 'eval(code) must be detected');
    assert.equal(detected('retrieval(code)', 'eval').length, 0, 'retrieval must not be detected');
  });

  it('new Function', () => {
    assert.ok(detected("new Function('a', 'return a')", 'new Function').length > 0, 'new Function must be detected');
    assert.equal(detected('new Map()', 'new Function').length, 0, 'new Map must not be detected');
  });

  it('setTimeout/setInterval', () => {
    assert.ok(detected('setTimeout("go()", 5)', 'setTimeout/setInterval').length > 0, 'a string first argument must be detected');
    assert.ok(detected('setInterval(`go()`, 5)', 'setTimeout/setInterval').length > 0, 'a template first argument must be detected');
    assert.equal(detected('setTimeout(() => x(), 5)', 'setTimeout/setInterval').length, 0, 'an arrow first argument must not be detected');
    assert.equal(detected('window.setTimeout(fn, 5)', 'setTimeout/setInterval').length, 0, 'an identifier first argument must not be detected');
  });

  it('srcdoc', () => {
    assert.ok(detected('<iframe srcdoc="<b>x</b>"></iframe>', 'srcdoc').length > 0, 'the srcdoc attribute must be detected');
    assert.equal(detected('<iframe src="frame.html"></iframe>', 'srcdoc').length, 0, 'a plain src must not be detected');
  });

  it('javascript: in href/src', () => {
    assert.ok(detected('<a href="javascript:alert(1)">', 'javascript:').length > 0, 'a javascript: href must be detected');
    assert.equal(detected('<a href="#/board/1">', 'javascript:').length, 0, 'a fragment href must not be detected');
  });
});

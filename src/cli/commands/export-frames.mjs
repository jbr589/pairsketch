// `pairsketch export --frames <file> --out <json>`: the git history of one scene file as the
// frames of a replay (`{ version: 1, title, frames: [{ elements }] }`, oldest first).
//
// One frame per readable version of the file in `git log --follow`: its live elements, without
// `iframe` and `image` elements (reported as `element/not-exported`). A version that does not
// parse is skipped (reported). Nothing that identifies a commit is read into the output: no
// author, date, message or hash, and no edit timestamp (`updated`), link or custom data of an
// element. This module owns the I/O and the `git` calls (the pure
// code lives elsewhere); it is loaded lazily by the `export` dispatcher.
//
// Exit codes: 0 written, 1 refusal (not a git repository, file untracked or unreadable), 2 usage.

import { execFile } from 'node:child_process';
import { rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { parseScene } from '../../scene/index.mjs';

const USAGE = 'usage: pairsketch export --frames <file> --out <json>\n';
const PREFIX = 'pairsketch: export:';
const GIT_TIMEOUT_MS = 30_000;
const GIT_MAX_BUFFER = 64 * 1024 * 1024;
/** Element types a replay never shows: they stay out of the frames. */
const NOT_EXPORTED = new Set(['iframe', 'image']);
const BOARD_EXTENSION = '.excalidraw';

/** Element keys that stay out of the frames: an edit time, a link, free-form data. */
const NOT_PUBLISHED = new Set(['updated', 'link', 'customData']);

/**
 * The element as a replay needs it: everything but the keys of `NOT_PUBLISHED`.
 * @param {Record<string, any>} element
 * @returns {Record<string, any>}
 */
function publishable(element) {
  return Object.fromEntries(Object.entries(element).filter(([key]) => !NOT_PUBLISHED.has(key)));
}

/** A refusal (exit 1) with the text to report. */
class Refusal extends Error {}

/**
 * Runs git in `cwd`; resolves its stdout, rejects with git's own message.
 * @param {string} cwd
 * @param {string[]} args
 * @returns {Promise<string>}
 */
function git(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-c', 'core.quotepath=off', '-c', 'log.showSignature=false', ...args],
      { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error === null) resolve(stdout);
        else reject(new Error(String(stderr).trim() || error.message));
      },
    );
  });
}

/**
 * The versions of the file, oldest first, as `{ commit, name }` where `name` is the path of
 * the file inside the repository at that commit (it follows renames).
 * @param {string} directory
 * @param {string} base file name, relative to `directory`
 * @returns {Promise<{ commit: string, name: string }[]>}
 */
async function versionsOf(directory, base) {
  let tracked;
  try {
    tracked = await git(directory, ['ls-files', '--error-unmatch', '--', base]);
  } catch {
    throw new Refusal('the file is not tracked by the git repository');
  }
  if (tracked.trim() === '') throw new Refusal('the file is not tracked by the git repository');
  const log = await git(directory, ['log', '--follow', '--reverse', '--name-only', '--format=@@%H', '--', base]);
  /** @type {{ commit: string, name: string }[]} */
  const versions = [];
  /** @type {string | null} */
  let commit = null;
  for (const line of log.split('\n')) {
    if (line.startsWith('@@')) commit = line.slice(2);
    else if (line !== '' && commit !== null) {
      versions.push({ commit, name: line });
      commit = null;
    }
  }
  return versions;
}

/**
 * @param {string[]} argv
 * @param {import('../pairsketch.mjs').CliIo} io
 * @returns {Promise<number>}
 */
export async function run(argv, io) {
  /** @type {ReturnType<typeof parseArgs>} */
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: { out: { type: 'string' } } });
  } catch (error) {
    io.stderr(`${PREFIX} ${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return 2;
  }
  const out = /** @type {string | undefined} */ (parsed.values['out']);
  if (parsed.positionals.length !== 1 || out === undefined || out === '') {
    io.stderr(`${PREFIX} --frames takes one file and needs --out\n${USAGE}`);
    return 2;
  }
  const file = path.resolve(parsed.positionals[0]);
  const target = path.resolve(out);
  if (target === file) {
    io.stderr(`${PREFIX} --out must not be the scene file itself\n${USAGE}`);
    return 2;
  }

  try {
    const entry = await stat(file);
    if (!entry.isFile()) throw new Error('not a regular file');
  } catch {
    io.stderr(`${PREFIX} cannot read ${parsed.positionals[0]}\n`);
    return 1;
  }

  const directory = path.dirname(file);
  /** @type {{ commit: string, name: string }[]} */
  let versions;
  try {
    try {
      await git(directory, ['rev-parse', '--show-toplevel']);
    } catch {
      throw new Refusal('the file is not inside a git repository');
    }
    versions = await versionsOf(directory, path.basename(file));
  } catch (error) {
    if (!(error instanceof Refusal)) {
      io.stderr(`${PREFIX} git failed: ${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
    io.stderr(`${PREFIX} ${error.message}\n`);
    return 1;
  }

  /** @type {{ elements: Record<string, any>[] }[]} */
  const frames = [];
  const reported = new Set();
  let title = '';
  let skipped = 0;
  for (const [position, { commit, name }] of versions.entries()) {
    let text;
    try {
      text = await git(directory, ['show', `${commit}:${name}`]);
    } catch {
      continue; // the file was removed in this commit: no version to show
    }
    const { scene } = parseScene(text);
    if (scene === null) {
      skipped += 1;
      io.stderr(`${PREFIX} warn scene/unparseable: version ${position + 1} of ${versions.length} is not a readable scene, skipped\n`);
      continue;
    }
    if (typeof scene.appState['name'] === 'string' && scene.appState['name'].trim() !== '') title = scene.appState['name'];
    const elements = [];
    for (const element of scene.elements) {
      if (element['isDeleted'] === true) continue;
      if (NOT_EXPORTED.has(element['type'])) {
        if (!reported.has(element['id'])) {
          reported.add(element['id']);
          io.stderr(`${PREFIX} warn element/not-exported [${element['id']}]: a ${element['type']} element is not part of a replay, dropped\n`);
        }
        continue;
      }
      elements.push(publishable(element));
    }
    const last = frames.at(-1);
    if (last !== undefined && JSON.stringify(last.elements) === JSON.stringify(elements)) continue;
    frames.push({ elements });
  }

  if (title === '') title = path.basename(file, BOARD_EXTENSION);
  const body = `${JSON.stringify({ version: 1, title, frames })}\n`;
  const temporary = `${target}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, body, { flag: 'wx' });
    await rename(temporary, target);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    io.stderr(`${PREFIX} cannot write ${out}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  io.stdout(`pairsketch: wrote ${frames.length} frame(s) to ${out}${skipped > 0 ? ` (${skipped} unreadable version(s) skipped)` : ''}\n`);
  return 0;
}

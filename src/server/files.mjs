// Disk access of the local server: link-safe reads, atomic writes, directory listings,
// static whitelist. Everything that touches the file system lives here.

import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import {
  link, lstat, open, readdir, rename, unlink,
} from 'node:fs/promises';
import path from 'node:path';
import { BOARD_EXTENSION, SLUG_PATTERN } from './guards.mjs';

/** A board file larger than this is refused (it could not travel over the socket anyway). */
export const MAX_BOARD_BYTES = 32 * 1024 * 1024;

/** Closed table of served file types, by extension. */
export const MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.woff2', 'font/woff2'],
  ['.wasm', 'application/wasm'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.ico', 'image/x-icon'],
]);

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

/** @param {string} text */
export const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/**
 * @param {any} stats
 * @returns {string} cheap change signature of a file
 */
export const signatureOf = (stats) => `${stats.ino}:${stats.size}:${stats.mtimeMs}`;

/**
 * @typedef {{ ok: true, text: string, signature: string, mode: number }
 *   | { ok: false, reason: 'missing' | 'refused' | 'too-large' | 'error', detail: string }} ReadResult
 */

/**
 * Reads a board file without ever following a link: `lstat` first, then `O_NOFOLLOW`.
 * @param {string} abs
 * @returns {Promise<ReadResult>}
 */
export async function readBoardText(abs) {
  try {
    const entry = await lstat(abs);
    if (entry.isSymbolicLink() || !entry.isFile()) return { ok: false, reason: 'refused', detail: 'not a regular file' };
  } catch (error) {
    return failure(error);
  }
  /** @type {import('node:fs/promises').FileHandle | undefined} */
  let handle;
  try {
    handle = await open(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stats = await handle.stat();
    if (!stats.isFile()) return { ok: false, reason: 'refused', detail: 'not a regular file' };
    if (stats.size > MAX_BOARD_BYTES) return { ok: false, reason: 'too-large', detail: `${stats.size} bytes` };
    const text = await handle.readFile('utf8');
    return { ok: true, text, signature: signatureOf(stats), mode: stats.mode & 0o777 };
  } catch (error) {
    return failure(error);
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * @param {unknown} error
 * @returns {{ ok: false, reason: 'missing' | 'refused' | 'error', detail: string }}
 */
function failure(error) {
  const code = /** @type {any} */ (error)?.code;
  if (code === 'ENOENT' || code === 'ENOTDIR') return { ok: false, reason: 'missing', detail: String(code) };
  if (code === 'ELOOP' || code === 'EMLINK') return { ok: false, reason: 'refused', detail: 'symbolic link' };
  return { ok: false, reason: 'error', detail: String(code ?? error) };
}

/**
 * Change signature of a path without following links, or "missing".
 * @param {string} abs
 * @returns {Promise<string>}
 */
export async function probeSignature(abs) {
  try {
    const entry = await lstat(abs);
    return entry.isSymbolicLink() ? `link:${signatureOf(entry)}` : signatureOf(entry);
  } catch {
    return 'missing';
  }
}

/** @param {string} abs */
const temporaryPathFor = (abs) => path.join(path.dirname(abs), `.${path.basename(abs)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);

/**
 * Atomic replace: a sibling temporary file created exclusively, flushed, then renamed over the
 * target (the rename replaces the directory entry and never follows a link). A target that is
 * a link is refused. The permission bits of the existing target are kept: the temporary file
 * is created with them (never wider than the target, the umask can only narrow it) and then
 * set to exactly them. Returns the
 * change signature of what was written, taken before the rename so that an external write
 * racing with it is never mistaken for ours.
 * @param {string} abs
 * @param {string} text
 * @returns {Promise<string>}
 */
export async function writeBoardAtomic(abs, text) {
  const before = await lstat(abs);
  if (before.isSymbolicLink() || !before.isFile()) throw Object.assign(new Error('target is not a regular file'), { code: 'EREFUSED' });
  const keep = before.mode & 0o777;
  const temporary = temporaryPathFor(abs);
  try {
    const handle = await open(temporary, 'wx', keep);
    let signature;
    try {
      await handle.chmod(keep);
      await handle.writeFile(text);
      await handle.sync();
      signature = signatureOf(await handle.stat());
    } finally {
      await handle.close();
    }
    const current = await lstat(abs);
    if (current.isSymbolicLink() || !current.isFile()) throw Object.assign(new Error('target is not a regular file'), { code: 'EREFUSED' });
    await rename(temporary, abs);
    return signature;
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

/**
 * Creates a board file that must not exist yet. Returns false when it exists.
 * @param {string} abs
 * @param {string} text
 * @returns {Promise<boolean>}
 */
export async function createBoardExclusive(abs, text) {
  const temporary = temporaryPathFor(abs);
  try {
    const handle = await open(temporary, 'wx', 0o644);
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(temporary, abs);
      return true;
    } catch (error) {
      const code = /** @type {any} */ (error)?.code;
      if (code === 'EEXIST') return false;
      if (code !== 'EPERM' && code !== 'ENOSYS' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP' && code !== 'EXDEV') throw error;
    }
    // The file system has no hard links: fall back to an exclusive direct create.
    try {
      const direct = await open(abs, 'wx', 0o644);
      try {
        await direct.writeFile(text);
        await direct.sync();
      } finally {
        await direct.close();
      }
      return true;
    } catch (error) {
      if (/** @type {any} */ (error)?.code === 'EEXIST') return false;
      throw error;
    }
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

/**
 * Board files of the root: regular files named `<slug>.excalidraw`. Entries that look like a
 * board but do not fit (bad name, link) are reported as `skipped` with the reason.
 * @param {string} rootReal
 * @returns {Promise<{ slugs: string[], skipped: Array<{ name: string, why: string }> }>}
 */
export async function listBoardFiles(rootReal) {
  const entries = await readdir(rootReal, { withFileTypes: true });
  /** @type {string[]} */
  const slugs = [];
  /** @type {Array<{ name: string, why: string }>} */
  const skipped = [];
  for (const entry of entries) {
    const { name } = entry;
    if (!name.endsWith(BOARD_EXTENSION)) continue;
    const slug = name.slice(0, -BOARD_EXTENSION.length);
    if (!SLUG_PATTERN.test(slug)) {
      skipped.push({ name, why: 'file name is not a valid slug' });
    } else if (entry.isSymbolicLink()) {
      skipped.push({ name, why: 'symbolic links are refused' });
    } else if (entry.isFile()) {
      slugs.push(slug);
    }
  }
  slugs.sort();
  return { slugs, skipped };
}

/**
 * Static whitelist: the regular files of the application directory, by relative path. Links
 * are ignored, as is any file whose name or type is outside the closed tables.
 * A missing or empty directory gives an empty map.
 * @param {string} appDir
 * @returns {Promise<Map<string, string>>}
 */
export async function buildAssetWhitelist(appDir) {
  /** @type {Map<string, string>} */
  const whitelist = new Map();
  /** @param {string} directory @param {string} prefix */
  async function walk(directory, prefix) {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const { name } = entry;
      if (!SAFE_SEGMENT.test(name) || name === '.' || name === '..') continue;
      const relative = prefix === '' ? name : `${prefix}/${name}`;
      const absolute = path.join(directory, name);
      if (entry.isDirectory()) {
        await walk(absolute, relative);
      } else if (entry.isFile() && MIME_TYPES.has(path.extname(name).toLowerCase())) {
        whitelist.set(relative, absolute);
      }
    }
  }
  await walk(appDir, '');
  return whitelist;
}

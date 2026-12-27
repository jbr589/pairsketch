// Disk access of the local server: link-safe reads, atomic writes, directory listings,
// static whitelist. Everything that touches the file system lives here.

import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import {
  link, lstat, mkdir, open, readdir, rename, unlink,
} from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  decodeDataUrl, embeddedFile, imageProblem, isImageName, MAX_IMAGE_BYTES, parseScene,
} from '../scene/index.mjs';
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

/**
 * Whether a board is there: a regular file, not a link.
 * @param {string} abs
 * @returns {Promise<boolean>}
 */
export const isBoardFile = (abs) => lstat(abs).then((entry) => entry.isFile(), () => false);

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
 * @param {() => Promise<void>} [beforeRename] what is checked last: when it throws, nothing is written
 * @returns {Promise<string>}
 */
export async function writeBoardAtomic(abs, text, beforeRename) {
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
    await beforeRename?.();
    await rename(temporary, abs);
    return signature;
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

/** A lock seen unchanged for this long is the one of a writer that died: a write takes a few milliseconds. */
export const LOCK_DEAD_MS = 5_000;
/** Longest wait for a turn: well above the age of a dead lock, so that nobody gives up just before it is free. */
export const TURN_WAIT_MS = 15_000;
/** Times a change is made again because the file, or the lock, changed under it. */
const CHANGE_TRIES = 5;
/** What is read of a lock: more than any of ours has. */
const LOCK_BYTES = 200;

/** @param {string} abs a board file @returns {string} */
export const lockPathOf = (abs) => path.join(path.dirname(abs), `.${path.basename(abs)}.lock`);

/** @param {string} code @param {string} message */
const coded = (code, message) => Object.assign(new Error(message), { code });

/**
 * Creates a lock. False when there is one already.
 * @param {string} lock
 * @param {string} text
 * @returns {Promise<boolean>}
 */
async function createLock(lock, text) {
  let handle;
  try {
    handle = await open(lock, 'wx', 0o644);
  } catch (error) {
    if (/** @type {any} */ (error)?.code === 'EEXIST') return false;
    throw error;
  }
  try {
    await handle.writeFile(text);
  } catch (error) {
    await unlink(lock).catch(() => {});
    throw error;
  } finally {
    await handle.close();
  }
  return true;
}

/**
 * What tells a lock from any other: its text, and its signature for one whose writer died before
 * it wrote the text. Null when there is no lock.
 * @param {string} lock
 * @returns {Promise<{ text: string, identity: string } | null>}
 */
async function readLock(lock) {
  /** @type {string} */
  let signature;
  try {
    signature = signatureOf(await lstat(lock));
  } catch (error) {
    if (/** @type {any} */ (error)?.code === 'ENOENT') return null;
    throw error;
  }
  /** @type {import('node:fs/promises').FileHandle | undefined} */
  let handle;
  let text = '';
  try {
    handle = await open(lock, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(LOCK_BYTES), 0, LOCK_BYTES, 0);
    text = buffer.toString('latin1', 0, bytesRead);
  } catch {
    // Not one of ours, or gone: its signature is enough.
  } finally {
    await handle?.close().catch(() => {});
  }
  return { text, identity: `${signature} ${text}` };
}

/**
 * @typedef {{ check(): Promise<void>, end(): Promise<void> }} Turn `check` throws when the lock is no longer the one of this turn
 */

/**
 * Creates a lock, or waits until it can. The age of the lock in the way is counted here, on the
 * clock of this process, from the moment it was first seen: the clock of the disk may be another.
 * @param {string} lock
 * @param {number} deadline on the clock of `performance.now()`
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<Turn>}
 */
async function hold(lock, deadline, signal) {
  // The process id is for a human who finds the file: in a container it may name another process.
  const mine = `${process.pid} ${randomBytes(16).toString('hex')}\n`;
  signal?.throwIfAborted();
  /** @type {string | null} */
  let seen = null;
  let since = 0;
  while (!(await createLock(lock, mine))) {
    const now = performance.now();
    const identity = (await readLock(lock))?.identity ?? null;
    if (identity !== null && identity === seen && now - since >= LOCK_DEAD_MS) {
      // Those who wait may all find it dead at once: one at a time looks again and removes it, so
      // that none removes the new lock of another.
      const alone = await hold(`${lock}.takeover`, deadline, signal);
      try {
        if ((await readLock(lock))?.identity === identity) {
          await unlink(lock).catch((error) => {
            if (error?.code !== 'ENOENT') throw error;
          });
        }
      } finally {
        await alone.end();
      }
      continue;
    }
    if (identity !== seen) {
      seen = identity;
      since = performance.now();
    }
    if (now >= deadline) throw coded('LOCKED', `another program has kept ${path.basename(lock)} for ${TURN_WAIT_MS / 1000} seconds`);
    await delay(5 + Math.random() * 15, undefined, { signal });
  }
  const isMine = async () => (await readLock(lock))?.text === mine;
  return {
    async check() {
      if (!(await isMine())) throw coded('LOCK_LOST', `${path.basename(lock)} was taken over by another program`);
    },
    async end() {
      // One that cannot be removed holds the others for LOCK_DEAD_MS, no more.
      if (await isMine().catch(() => false)) await unlink(lock).catch(() => {});
    },
  };
}

/**
 * The turn of this writer on a board. Every writer of pairsketch takes one, from its reading of
 * the board to its rename, so that it never replaces a write that it did not read. Rejects when the
 * lock cannot be created, and with the code `LOCKED` when the turn does not come in time.
 * @param {string} abs the board file
 * @param {AbortSignal} [signal] ends the wait
 * @returns {Promise<Turn>}
 */
export const takeTurn = (abs, signal) => hold(lockPathOf(abs), performance.now() + TURN_WAIT_MS, signal);

/**
 * Changes a board file in one turn: `change` gets what the file holds and says what to write, or
 * null for nothing. It is called again when the file changed before the write, by a program that
 * takes no turn. When there is no turn, `change` is still asked, so that what is wrong with the
 * board itself is said first.
 * @template T
 * @param {string} abs
 * @param {(read: ReadResult) => { text: string | null, result: T } | Promise<{ text: string | null, result: T }>} change
 * @param {AbortSignal} [signal] ends the wait for the turn
 * @returns {Promise<T>}
 */
export async function changeBoard(abs, change, signal) {
  for (let left = CHANGE_TRIES - 1; ; left -= 1) {
    /** @type {Turn} */
    let turn;
    try {
      turn = await takeTurn(abs, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      const { text, result } = await change(await readBoardText(abs));
      if (text === null) return result;
      throw error;
    }
    try {
      const read = await readBoardText(abs);
      const { text, result } = await change(read);
      if (text !== null) {
        await writeBoardAtomic(abs, text, async () => {
          if (!read.ok || await probeSignature(abs) !== read.signature) throw coded('CHANGED', `${path.basename(abs)} changes all the time`);
          await turn.check();
        });
      }
      return result;
    } catch (error) {
      if (left === 0 || !['CHANGED', 'LOCK_LOST'].includes(/** @type {any} */ (error)?.code)) throw error;
    } finally {
      await turn.end();
    }
  }
}

/**
 * Creates a file (a board, a picture) that must not exist yet, whole or not at all. Returns
 * false when it exists.
 * @param {string} abs
 * @param {string | Uint8Array} text
 * @returns {Promise<boolean>}
 */
export async function createExclusive(abs, text) {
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
 * @typedef {{ ok: true, bytes: Buffer }
 *   | { ok: false, reason: 'missing' | 'refused' | 'too-large' | 'error', detail: string }} ImageRead
 */

/**
 * Whether the folder of the pictures of a board can be used: a real directory, never a link.
 * @param {string} folder
 * @returns {Promise<{ ok: true } | { ok: false, reason: 'missing' | 'refused' | 'error', detail: string }>}
 */
export async function checkImagesFolder(folder) {
  try {
    const entry = await lstat(folder);
    if (entry.isDirectory()) return { ok: true };
    return { ok: false, reason: 'refused', detail: entry.isSymbolicLink() ? 'the folder is a symbolic link' : 'the folder is not a directory' };
  } catch (error) {
    return failure(error);
  }
}

/**
 * Opens a picture of the folder without ever following a link, neither the folder nor the file.
 * `O_NONBLOCK` keeps a named pipe from hanging the reader.
 * @param {string} folder
 * @param {string} name a name inside the rule
 * @returns {Promise<{ ok: true, handle: import('node:fs/promises').FileHandle, size: number }
 *   | { ok: false, reason: 'missing' | 'refused' | 'error', detail: string }>}
 */
async function openImage(folder, name) {
  if (!isImageName(name)) return { ok: false, reason: 'missing', detail: 'not a picture name' };
  const usable = await checkImagesFolder(folder);
  if (!usable.ok) return usable;
  /** @type {import('node:fs/promises').FileHandle | undefined} */
  let handle;
  try {
    handle = await open(path.join(folder, name), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const stats = await handle.stat();
    if (stats.isFile()) return { ok: true, handle, size: stats.size };
    await handle.close();
    return { ok: false, reason: 'refused', detail: 'not a regular file' };
  } catch (error) {
    await handle?.close().catch(() => {});
    // A socket cannot be opened at all.
    if (/** @type {any} */ (error)?.code === 'ENXIO') return { ok: false, reason: 'refused', detail: 'not a regular file' };
    return failure(error);
  }
}

/**
 * Bytes of a picture of the folder, whatever they are: `imageProblem` judges them.
 * @param {string} folder
 * @param {string} name
 * @returns {Promise<ImageRead>}
 */
export async function readImage(folder, name) {
  const opened = await openImage(folder, name);
  if (!opened.ok) return opened;
  try {
    if (opened.size > MAX_IMAGE_BYTES) return { ok: false, reason: 'too-large', detail: 'larger than 4 MiB' };
    return { ok: true, bytes: await opened.handle.readFile() };
  } catch (error) {
    return failure(error);
  } finally {
    await opened.handle.close().catch(() => {});
  }
}

/**
 * Where the picture of a `fileId` is, for the commands: the folder first, then the drawing.
 * `unusable` is a picture of the folder that pairsketch does not show, with the reason.
 * @param {string} folder
 * @param {any} files `files` of the drawing
 * @param {unknown} fileId
 * @returns {Promise<{ where: 'folder', bytes: Buffer } | { where: 'inside', entry: Record<string, any> }
 *   | { where: 'unusable', why: string } | { where: 'nowhere' }>}
 */
export async function findImage(folder, files, fileId) {
  if (typeof fileId !== 'string') return { where: 'nowhere' };
  const read = await readImage(folder, fileId);
  if (read.ok) {
    const why = imageProblem(read.bytes, fileId);
    return why === null ? { where: 'folder', bytes: read.bytes } : { where: 'unusable', why };
  }
  if (read.reason !== 'missing') return { where: 'unusable', why: read.detail };
  const entry = embeddedFile(files, fileId);
  return entry === null ? { where: 'nowhere' } : { where: 'inside', entry };
}

/**
 * Makes a picture of the folder count as changed now, so that `prune` leaves it to the element
 * about to use it.
 * @param {string} folder
 * @param {string} name
 * @returns {Promise<boolean>} false when there is no such picture
 */
export async function touchImage(folder, name) {
  const opened = await openImage(folder, name);
  if (!opened.ok) {
    if (opened.reason !== 'error') return false;
    throw Object.assign(new Error(`cannot open the picture (${opened.detail})`), { code: opened.detail });
  }
  const now = new Date();
  await opened.handle.utimes(now, now).finally(() => opened.handle.close());
  return true;
}

/**
 * Puts a picture in the folder, which is created when needed. `same` when the name already has
 * these bytes: the file then counts as changed now (see `touchImage`). `taken` when anything else
 * has the name, a picture of `files` included.
 * @param {string} folder
 * @param {string} name a name inside the rule
 * @param {Uint8Array} bytes
 * @param {any} files `files` of the drawing
 * @returns {Promise<'created' | 'same' | 'taken'>}
 */
export async function storeImage(folder, name, bytes, files) {
  if (!isImageName(name)) throw new TypeError('not a picture name');
  const inside = embeddedFile(files, name);
  for (;;) {
    const read = await readImage(folder, name);
    if (read.ok) {
      if (!read.bytes.equals(bytes)) return 'taken';
      if (await touchImage(folder, name)) return 'same';
    } else if (read.reason === 'error') {
      throw Object.assign(new Error(`cannot read the picture (${read.detail})`), { code: read.detail });
    } else if (read.reason !== 'missing') {
      return 'taken';
    } else {
      if (inside !== null && !Buffer.from(bytes).equals(decodeDataUrl(inside['dataURL']) ?? new Uint8Array())) return 'taken';
      await mkdir(folder).catch((error) => {
        if (error?.code !== 'EEXIST') throw error;
      });
      if ((await checkImagesFolder(folder)).ok && await createExclusive(path.join(folder, name), bytes)) return 'created';
    }
  }
}

/**
 * What the folder of the pictures holds: every entry but the hidden ones (temporary files).
 * @param {string} folder a folder that `checkImagesFolder` accepts
 * @returns {Promise<Array<{ name: string, isFile: boolean }>>}
 */
export async function listImages(folder) {
  const entries = await readdir(folder, { withFileTypes: true });
  return entries
    .filter((entry) => !entry.name.startsWith('.'))
    .map((entry) => ({ name: entry.name, isFile: entry.isFile() }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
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
 * The title of a board: the name written in its file, else its slug.
 * @param {string} slug
 * @param {import('../scene/scene.mjs').Scene | null} scene
 * @returns {string}
 */
export function titleOf(slug, scene) {
  const name = scene?.appState['name'];
  return typeof name === 'string' && name.trim().length > 0 ? name : slug;
}

/**
 * The boards of the root with their titles, and the entries left out (see `listBoardFiles`).
 * @param {string} rootReal
 * @returns {Promise<{ boards: Array<{ slug: string, title: string }>, skipped: Array<{ name: string, why: string }> }>}
 */
export async function listBoards(rootReal) {
  const { slugs, skipped } = await listBoardFiles(rootReal);
  const boards = await Promise.all(slugs.map(async (slug) => {
    const read = await readBoardText(path.join(rootReal, `${slug}${BOARD_EXTENSION}`));
    return { slug, title: titleOf(slug, read.ok ? parseScene(read.text).scene : null) };
  }));
  return { boards, skipped };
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

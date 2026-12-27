// Another writer of a board, played by hand: its lock, alive or left by a dead process.

import { readdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { lockPathOf } from '../../../src/server/files.mjs';

/** The hidden files beside the boards: locks, and temporary files of a write. */
export const leftovers = async (dir) => (await readdir(dir)).filter((name) => name.startsWith('.'));

/** Takes the lock as a process that is dead since. */
export const leaveLock = (file, text = '1 dead\n') => writeFile(lockPathOf(file), text, { flag: 'wx' });

/**
 * Keeps the lock as writers that follow one another do, so that it never looks dead. Resolves to
 * the function that frees the board.
 */
export async function keepBusy(file) {
  const lock = lockPathOf(file);
  let n = 0;
  const next = `${path.join(path.dirname(path.dirname(file)), 'busy')}-${path.basename(file)}`;
  const take = async () => {
    n += 1;
    await writeFile(next, `1 busy-${n}\n`);
    await rename(next, lock);
  };
  await leaveLock(file, '1 busy\n');
  let last = Promise.resolve();
  const timer = setInterval(() => { last = take(); }, 1000);
  return async () => {
    clearInterval(timer);
    await last;
    await unlink(lock);
  };
}

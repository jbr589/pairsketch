// Helpers for the history judges: a throwaway git repository with a known author, date and
// messages (so that a judge can prove none of them leaks), and a CLI runner with a cwd.

import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../../../src/cli/pairsketch.mjs', import.meta.url));

export const AUTHOR = { name: 'Zed Quibble', email: 'quibble@localhost', date: '2001-02-03T04:05:06Z', epoch: '981173106' };

const run = (file, args, options) => new Promise((resolve, reject) => {
  execFile(file, args, { maxBuffer: 1 << 22, timeout: 30_000, ...options }, (error, stdout, stderr) => {
    if (error) reject(new Error(`${file} ${args.join(' ')} failed: ${stderr || error.message}`));
    else resolve({ stdout, stderr });
  });
});

const gitEnv = (extra = {}) => {
  const env = { ...process.env, ...extra };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_') && !key.startsWith('GIT_TRACE')) delete env[key];
  return {
    ...env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_NAME: AUTHOR.name,
    GIT_AUTHOR_EMAIL: AUTHOR.email,
    GIT_AUTHOR_DATE: AUTHOR.date,
    GIT_COMMITTER_NAME: AUTHOR.name,
    GIT_COMMITTER_EMAIL: AUTHOR.email,
    GIT_COMMITTER_DATE: AUTHOR.date,
  };
};

/** A temporary directory; `git()` runs git in it with a fixed identity and no user config. */
export async function makeRepo({ init = true } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pairsketch-hist-'));
  const git = async (...args) => (await run('git', ['-c', 'commit.gpgsign=false', '-C', root, ...args], { env: gitEnv() })).stdout.trim();
  if (init) await git('init', '-q', '-b', 'main');
  /** Writes `content` to `name` and commits it (with the given message); returns the commit hash. */
  const commit = async (name, content, message) => {
    await writeFile(path.join(root, name), content);
    await git('add', '--', name);
    await git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  return { root, git, commit, cleanup: () => rm(root, { recursive: true, force: true }) };
}

/** Runs the CLI with a given working directory; resolves { code, stdout, stderr, output }. */
export function runCliIn(cwd, args) {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], {
      cwd,
      env: { ...gitEnv(), GIT_CEILING_DIRECTORIES: os.tmpdir() },
      timeout: 30_000,
      maxBuffer: 1 << 22,
    }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr, output: `${stdout}${stderr}` });
    });
  });
}

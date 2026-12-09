#!/usr/bin/env node
// `node scripts/demo-history.mjs <directory>`: builds a throwaway git repository whose history
// is a small generic board (an API, a database, a queue, a worker...) grown one element per
// commit with the real command line, then exports that history as `frames.json` with
// `pairsketch export --frames`. See app/REPLAY.md.
//
// The directory must not exist or must be empty. The author and the committer are fixed, no
// user configuration is read, and the commits are not signed. The element seeds are drawn at
// random by the command line, so `frames.json` is not reproducible byte for byte.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../src/cli/pairsketch.mjs', import.meta.url));
const SLUG = 'demo';
const IDENTITY = { name: 'Demo', mail: ['demo', 'localhost'].join('@'), date: '2000-01-01T00:00:00Z' };

/** One `add` per commit: the arguments after `add demo --dir <d>`. */
const STEPS = [
  ['rect', '--id', 'api', '--x', '0', '--y', '0', '--label', 'API'],
  ['rect', '--id', 'db', '--x', '0', '--y', '240', '--label', 'DB'],
  ['rect', '--id', 'queue', '--x', '300', '--y', '0', '--label', 'Queue'],
  ['rect', '--id', 'worker', '--x', '300', '--y', '240', '--label', 'Worker'],
  ['arrow', '--id', 'api-db', '--from', 'api', '--to', 'db'],
  ['arrow', '--id', 'api-queue', '--from', 'api', '--to', 'queue'],
  ['arrow', '--id', 'queue-worker', '--from', 'queue', '--to', 'worker'],
  ['arrow', '--id', 'worker-db', '--from', 'worker', '--to', 'db'],
  ['ellipse', '--id', 'cache', '--x', '-300', '--y', '240', '--label', 'Cache'],
  ['arrow', '--id', 'api-cache', '--from', 'api', '--to', 'cache'],
  ['diamond', '--id', 'gate', '--x', '0', '--y', '-160', '--label', 'Auth'],
  ['arrow', '--id', 'gate-api', '--from', 'gate', '--to', 'api'],
];

const environment = () => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  return {
    ...env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_NAME: IDENTITY.name,
    GIT_AUTHOR_EMAIL: IDENTITY.mail,
    GIT_AUTHOR_DATE: IDENTITY.date,
    GIT_COMMITTER_NAME: IDENTITY.name,
    GIT_COMMITTER_EMAIL: IDENTITY.mail,
    GIT_COMMITTER_DATE: IDENTITY.date,
  };
};

function main(argv) {
  if (argv.length !== 1) {
    process.stderr.write('usage: node scripts/demo-history.mjs <directory>\n');
    return 2;
  }
  const root = path.resolve(argv[0]);
  if (existsSync(root) && readdirSync(root).length > 0) {
    process.stderr.write(`demo-history: ${argv[0]} is not empty\n`);
    return 2;
  }
  mkdirSync(root, { recursive: true });
  const env = environment();
  const git = (...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-C', root, ...args], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  const cli = (...args) => execFileSync(process.execPath, [CLI, ...args], { cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'] });

  git('init', '-q', '-b', 'main');
  cli('new', SLUG, '--dir', root, '--title', 'Service overview');
  const file = `${SLUG}.excalidraw`;
  for (const [position, step] of STEPS.entries()) {
    cli('add', SLUG, '--dir', root, ...step);
    git('add', '--', file);
    git('commit', '-q', '-m', `step ${position + 1}`);
  }
  cli('export', '--frames', path.join(root, file), '--out', path.join(root, 'frames.json'));
  const { frames } = JSON.parse(readFileSync(path.join(root, 'frames.json'), 'utf8'));
  process.stdout.write(`demo-history: ${STEPS.length} commits, ${frames.length} frames in ${path.join(root, 'frames.json')}\n`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));

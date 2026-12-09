// Harness for the CLI judges: child processes running `node src/cli/pairsketch.mjs`.

import { execFile, spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalText } from './builders.mjs';

const CLI = fileURLToPath(new URL('../../../src/cli/pairsketch.mjs', import.meta.url));
const cleanEnv = () => {
  const env = { ...process.env };
  delete env.PAIRSKETCH_TOKEN;
  return env;
};

/** Runs one invocation to completion. */
export function runCli(args, { env = {}, timeoutMs = 20000 } = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { env: { ...cleanEnv(), ...env }, timeout: timeoutMs, maxBuffer: 1 << 22 }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr, output: `${stdout}${stderr}` });
    });
  });
}

/** Starts `serve`, resolves with the first output line and the child; the caller must stop() it. */
export function startServe(args, { env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, 'serve', ...args], { env: { ...cleanEnv(), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let buffer = '';
    let settled = false;
    const finish = (fn, value) => { if (!settled) { settled = true; clearTimeout(timer); fn(value); } };
    const onData = (chunk) => {
      buffer += chunk.toString('utf8');
      const eol = buffer.indexOf('\n');
      if (eol >= 0) finish(resolve, { child, firstLine: buffer.slice(0, eol), stop });
    };
    const stop = () => new Promise((done) => {
      if (child.exitCode !== null || child.signalCode !== null) return done();
      child.once('exit', () => done());
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 3000).unref();
      return undefined;
    });
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => finish(resolve, { child, firstLine: buffer.split('\n')[0], exitedWith: code, stop }));
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish(reject, new Error(`serve printed nothing: ${buffer}`)); }, 10000);
  });
}

export async function makeDir() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pairsketch-cli-'));
  const dir = path.join(root, 'boards');
  await mkdir(dir);
  return { root, dir, cleanup: () => rm(root, { recursive: true, force: true }) };
}

export async function withDir(fn) {
  const area = await makeDir();
  try {
    return await fn(area);
  } finally {
    await area.cleanup();
  }
}

export async function seedBoard(dir, slug, scene) {
  const file = path.join(dir, `${slug}.excalidraw`);
  await writeFile(file, typeof scene === 'string' ? scene : canonicalText(scene));
  return file;
}

export const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));
export const readText = (file) => readFile(file, 'utf8');

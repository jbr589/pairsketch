// Shared helpers for the end-to-end judges (ADR-015 sections 4-7).
//
// UI contract the judges rely on (everything else is Excalidraw's own UI):
//   - the page served at the printed URL lists the boards as links whose
//     accessible name contains the board slug; following one opens the board;
//   - `#pairsketch-root` carries data-board, data-element-count (live
//     elements), data-scene-revision (+1 per received scene applied),
//     data-locked ("true" | "false") and data-viewport ("scrollX,scrollY,zoom");
//   - the lock toggle is a button named "Lock board" (when unlocked) or
//     "Unlock board" (when locked);
//   - the creation form has textboxes named "Slug" and "Title" and a button
//     named "Create".
// No hook reserved for tests: the judges read only what a user could see.

import { test as base, expect, type Locator, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const CLI = join(ROOT, 'src', 'cli', 'pairsketch.mjs');
export const APP_INDEX = join(ROOT, 'dist', 'app', 'index.html');

/** A 1x1 transparent PNG. */
export const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// ---------------------------------------------------------------------------
// Scene building (independent of the code under test)
// ---------------------------------------------------------------------------

export type Elem = Record<string, any>;

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** Valid fractional index for the n-th element of a small scene (n < 62). */
function indexFor(slot: number): string {
  return `a${BASE62[slot]}`;
}

function baseElement(id: string, type: string, slot: number, x: number, y: number): Elem {
  return {
    id,
    type,
    x,
    y,
    width: 140,
    height: 70,
    angle: 0,
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    index: indexFor(slot),
    roundness: type === 'rectangle' ? { type: 3 } : null,
    seed: 1000 + slot,
    version: 1,
    versionNonce: 5000 + slot,
    isDeleted: false,
    boundElements: null,
    updated: 1700000000000,
    link: null,
    locked: false,
  };
}

export function rectangle(id: string, slot: number, x: number, y: number, extra: Elem = {}): Elem {
  return { ...baseElement(id, 'rectangle', slot, x, y), ...extra };
}

export function textElement(
  id: string,
  slot: number,
  x: number,
  y: number,
  text: string,
  extra: Elem = {},
): Elem {
  return {
    ...baseElement(id, 'text', slot, x, y),
    width: Math.max(40, text.length * 11),
    height: 25,
    text,
    originalText: text,
    fontSize: 20,
    fontFamily: 5,
    textAlign: 'left',
    verticalAlign: 'top',
    containerId: null,
    autoResize: true,
    lineHeight: 1.25,
    ...extra,
  };
}

export function imageElement(id: string, slot: number, x: number, y: number, fileId: string): Elem {
  return {
    ...baseElement(id, 'image', slot, x, y),
    width: 60,
    height: 60,
    fileId,
    status: 'saved',
    scale: [1, 1],
    crop: null,
  };
}

export function imageFile(fileId: string): Elem {
  return {
    mimeType: 'image/png',
    id: fileId,
    dataURL: `data:image/png;base64,${PNG_BASE64}`,
    created: 1700000000000,
    lastRetrieved: 1700000000000,
  };
}

/** Canonical scene text: indentation 2, final newline, fixed key order. */
export function canonical(elements: Elem[], appState: Elem = {}, files: Elem = {}): string {
  const scene = { type: 'excalidraw', version: 2, source: 'pairsketch', elements, appState, files };
  return `${JSON.stringify(scene, null, 2)}\n`;
}

export const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

export const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

// ---------------------------------------------------------------------------
// Board files
// ---------------------------------------------------------------------------

export interface Fingerprint {
  sha: string;
  mtimeMs: number;
  ino: number;
  size: number;
}

export class BoardFile {
  readonly path: string;
  constructor(
    readonly dir: string,
    readonly slug: string,
  ) {
    this.path = join(dir, `${slug}.excalidraw`);
  }

  /** Writes a fresh canonical board (the "human setup" of a test). */
  seed(elements: Elem[], files: Elem = {}): string {
    const text = canonical(elements, { name: `Board ${this.slug}` }, files);
    writeFileSync(this.path, text);
    return text;
  }

  exists(): boolean {
    return existsSync(this.path);
  }

  load(): { elements: Elem[]; appState: Elem; files: Elem } {
    return JSON.parse(readFileSync(this.path, 'utf8'));
  }

  fingerprint(): Fingerprint {
    const bytes = readFileSync(this.path);
    const { mtimeMs, ino, size } = statSync(this.path);
    return { sha: sha256(bytes), mtimeMs, ino, size };
  }

  /** The agent replaces the file bytes, atomically (rename) or in place. */
  writeBytes(text: string, mode: 'rename' | 'direct' = 'rename'): string {
    if (mode === 'rename') {
      const temp = join(this.dir, '.agent-write.tmp');
      writeFileSync(temp, text);
      renameSync(temp, this.path);
    } else {
      writeFileSync(this.path, text);
    }
    return text;
  }

  /**
   * The agent reads the file, edits the element list and writes it back,
   * keeping appState (revision included) and files untouched.
   */
  edit(change: (elements: Elem[]) => Elem[], mode: 'rename' | 'direct' = 'rename'): string {
    const { elements, appState, files } = this.load();
    return this.writeBytes(canonical(change(elements), appState, files), mode);
  }
}

/**
 * Waits until the board file stops changing for `stableMs` in a row, polling its
 * fingerprint (bytes, mtime, size and inode). It returns as soon as the file is
 * quiescent instead of sleeping a fixed amount: every observed change restarts the
 * window, so it never outlives the actual writes.
 */
export async function waitForStableFile(
  board: BoardFile,
  stableMs: number,
  timeoutMs = 8_000,
): Promise<void> {
  const started = Date.now();
  let last = board.fingerprint();
  let lastChangeAt = started;
  while (Date.now() - started < timeoutMs) {
    await sleep(50);
    const current = board.fingerprint();
    const same =
      current.sha === last.sha &&
      current.mtimeMs === last.mtimeMs &&
      current.ino === last.ino &&
      current.size === last.size;
    if (!same) {
      last = current;
      lastChangeAt = Date.now();
      continue;
    }
    if (Date.now() - lastChangeAt >= stableMs) return;
  }
  throw new Error(`the board file never stayed unchanged for ${stableMs} ms within ${timeoutMs} ms`);
}

// ---------------------------------------------------------------------------
// Server process
// ---------------------------------------------------------------------------

export interface Server {
  /** Printed URL, token fragment included (first output line). */
  url: string;
  origin: string;
  token: string | null;
  /** Everything the process printed after its first line (stdout and stderr). */
  logsAfterFirstLine: () => string;
  stop: () => Promise<void>;
}

/** Spawns the CLI and returns once its first output line is printed. */
export async function startServer(dir: string, extraArgs: string[] = []): Promise<Server> {
  const child = spawn(process.execPath, [CLI, 'serve', '--dir', dir, '--port', '0', ...extraArgs], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const firstLine = await new Promise<string | null>((done) => {
    const timer = setTimeout(() => done(null), 10_000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      const end = stdout.indexOf('\n');
      if (end >= 0) {
        clearTimeout(timer);
        done(stdout.slice(0, end));
      }
    });
    child.on('exit', () => {
      clearTimeout(timer);
      done(stdout.includes('\n') ? stdout.slice(0, stdout.indexOf('\n')) : null);
    });
  });
  const stop = async (): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<void>((done) => child.once('exit', () => done()));
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 3_000);
    await exited;
    clearTimeout(timer);
  };
  if (firstLine === null) {
    await stop();
  }
  expect(
    firstLine,
    `the server did not start (pairsketch serve printed no first line). stderr: ${stderr.trim() || '(empty)'}`,
  ).not.toBeNull();
  const match = /^pairsketch: serving .* at (http:\/\/\S+)$/.exec(firstLine as string);
  if (match === null) await stop();
  expect(match, `unexpected first output line: ${firstLine}`).not.toBeNull();
  const printed = new URL((match as RegExpExecArray)[1]);
  const token = printed.hash.startsWith('#token=') ? printed.hash.slice('#token='.length) : null;
  const first = (firstLine as string).length + 1;
  const server: Server = {
    url: printed.href,
    origin: printed.origin,
    token,
    logsAfterFirstLine: () => `${stdout.slice(first)}${stderr}`,
    stop,
  };
  if (!existsSync(APP_INDEX)) await stop();
  expect(existsSync(APP_INDEX), 'the application is not built: dist/app/index.html is missing (run npm run build)').toBe(
    true,
  );
  return server;
}

type Fixtures = {
  /** A fresh empty temporary boards directory. */
  dir: string;
  /** Creates another temporary boards directory. */
  makeDir: () => string;
  /** Starts a server (default: on `dir`); stopped by PID at teardown. */
  launch: (extraArgs?: string[], boardsDir?: string) => Promise<Server>;
};

export const test = base.extend<Fixtures>({
  makeDir: async ({}, use) => {
    const made: string[] = [];
    await use(() => {
      const created = mkdtempSync(join(tmpdir(), 'pairsketch-e2e-'));
      made.push(created);
      return created;
    });
    for (const path of made) rmSync(path, { recursive: true, force: true });
  },
  dir: async ({ makeDir }, use) => {
    await use(makeDir());
  },
  launch: async ({ dir }, use) => {
    const started: Server[] = [];
    await use(async (extraArgs = [], boardsDir = dir) => {
      const server = await startServer(boardsDir, extraArgs);
      started.push(server);
      return server;
    });
    for (const server of started) await server.stop();
  },
});

export { expect };

// ---------------------------------------------------------------------------
// Browser helpers
// ---------------------------------------------------------------------------

export const rootOf = (page: Page): Locator => page.locator('#pairsketch-root');

export async function numericAttribute(root: Locator, name: string): Promise<number> {
  return Number(await root.getAttribute(name));
}

/** Opens the board list at the printed URL, then the board through its link. */
export async function openBoard(page: Page, server: Server, slug: string): Promise<Locator> {
  await page.goto(server.url);
  const link = page.getByRole('link', { name: slug }).first();
  await expect(link, `the board list has no link for ${slug}`).toBeVisible({ timeout: 15_000 });
  await link.click();
  const root = rootOf(page);
  await expect(root, `opening ${slug} did not mount #pairsketch-root`).toHaveAttribute('data-board', slug, {
    timeout: 15_000,
  });
  return root;
}

export async function expectElementCount(root: Locator, count: number, timeout = 10_000): Promise<void> {
  await expect(root, `expected data-element-count=${count}`).toHaveAttribute(
    'data-element-count',
    String(count),
    { timeout },
  );
}

/** Draws a rectangle with the mouse; coordinates are relative to the canvas. */
export async function drawRectangle(
  page: Page,
  from: [number, number],
  to: [number, number],
): Promise<void> {
  const box = await page.locator('canvas.interactive').boundingBox();
  expect(box, 'the Excalidraw canvas is not on the page').not.toBeNull();
  const { x, y } = box as { x: number; y: number };
  await page.getByTestId('toolbar-rectangle').click();
  await page.mouse.move(x + from[0], y + from[1]);
  await page.mouse.down();
  await page.mouse.move(x + (from[0] + to[0]) / 2, y + (from[1] + to[1]) / 2, { steps: 6 });
  await page.mouse.move(x + to[0], y + to[1], { steps: 6 });
  await page.mouse.up();
}

/** Clicks an empty part of the canvas so that keyboard shortcuts reach it. */
export async function focusCanvas(page: Page): Promise<void> {
  const box = await page.locator('canvas.interactive').boundingBox();
  expect(box, 'the Excalidraw canvas is not on the page').not.toBeNull();
  const { x, y, width, height } = box as { x: number; y: number; width: number; height: number };
  await page.mouse.click(x + width - 40, y + height - 40);
}

export async function waitFor(
  description: string,
  probe: () => boolean | Promise<boolean>,
  timeoutMs = 8_000,
): Promise<void> {
  await expect.poll(async () => probe(), { message: description, timeout: timeoutMs, intervals: [50, 100, 200] }).toBe(true);
}

// ---------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------

export function median(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Nearest-rank 95th percentile. */
export function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(0.95 * sorted.length) - 1];
}

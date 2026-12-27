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

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { test as base, expect, type Locator, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { socketPathOf } from '../../src/server/socket.mjs';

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
  /** Kills the process at once, without letting it finish anything. */
  kill: () => void;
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
    kill: () => child.kill('SIGKILL'),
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
    const sockets = new Set<string>();
    await use(async (extraArgs = [], boardsDir = dir) => {
      const server = await startServer(boardsDir, extraArgs);
      started.push(server);
      sockets.add(await socketPathOf(realpathSync(boardsDir)));
      return server;
    });
    for (const server of started) await server.stop();
    // A server that a test killed left its socket.
    for (const socket of sockets) rmSync(socket, { force: true });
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

/** Draws a rectangle (or an element of another tool) with the mouse; coordinates are relative to the canvas. */
export async function drawRectangle(
  page: Page,
  from: [number, number],
  to: [number, number],
  tool = 'rectangle',
): Promise<void> {
  const box = await page.locator('canvas.interactive').boundingBox();
  expect(box, 'the Excalidraw canvas is not on the page').not.toBeNull();
  const { x, y } = box as { x: number; y: number };
  await page.getByTestId(`toolbar-${tool}`).click();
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

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

export type Colour = readonly number[];

/** The folder that holds the pictures of a board. */
export const imagesFolder = (board: BoardFile): string => join(board.dir, `${board.slug}.images`);

/** Names of the pictures of a board, or null when it has no folder. */
export const imageNames = (board: BoardFile): string[] | null =>
  existsSync(imagesFolder(board)) ? readdirSync(imagesFolder(board)).sort() : null;

export function putImage(board: BoardFile, name: string, bytes: Buffer): void {
  mkdirSync(imagesFolder(board), { recursive: true });
  writeFileSync(join(imagesFolder(board), name), bytes);
}

export const readImageFile = (board: BoardFile, name: string): Buffer => readFileSync(join(imagesFolder(board), name));

/** The live images of the board file. */
export const liveImagesOf = (board: BoardFile): Elem[] =>
  board.load().elements.filter((element) => element.type === 'image' && element.isDeleted !== true);

/** Pixels of the drawing (not of the cursor or the selection) that have this colour, to a small tolerance. */
export async function pixelsOf(page: Page, colour: Colour): Promise<number> {
  return page.evaluate((wanted) => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas.static');
    if (canvas === null) return 0;
    const { data } = (canvas.getContext('2d') as CanvasRenderingContext2D).getImageData(0, 0, canvas.width, canvas.height);
    let count = 0;
    for (let at = 0; at < data.length; at += 4) {
      if (wanted.every((value, channel) => Math.abs(data[at + channel] - value) <= 12)) count += 1;
    }
    return count;
  }, colour);
}

/** Waits until the drawing shows at least `least` pixels of a colour. */
export async function expectShown(page: Page, colour: Colour, least = 400, timeout = 10_000): Promise<void> {
  await expect
    .poll(() => pixelsOf(page, colour), { message: `at least ${least} pixels of ${colour} on the canvas`, timeout })
    .toBeGreaterThanOrEqual(least);
}

/** The colour of the drawing at the centre of a box of the scene. */
export async function colourAtCentre(page: Page, box: Elem): Promise<number[]> {
  const [scrollX, scrollY, zoom] = String(await rootOf(page).getAttribute('data-viewport')).split(',').map(Number);
  const at = [(box.x + box.width / 2 + scrollX) * zoom, (box.y + box.height / 2 + scrollY) * zoom];
  return page.evaluate(([x, y]) => {
    const canvas = document.querySelector('canvas.static') as HTMLCanvasElement;
    return Array.from((canvas.getContext('2d') as CanvasRenderingContext2D).getImageData(Math.round(x), Math.round(y), 1, 1).data.slice(0, 3));
  }, at);
}

export interface Pixels {
  width: number;
  height: number;
  /** Red, green, blue and alpha of a pixel. */
  at: (x: number, y: number) => number[];
}

/** Reads a PNG as a browser writes it: 8 bits, RGB or RGBA, not interlaced. */
export function decodePng(bytes: Buffer): Pixels {
  const [width, height] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  const channels = bytes[25] === 6 ? 4 : 3;
  expect([bytes[24], bytes[28], [2, 6].includes(bytes[25])], 'an 8-bit RGB or RGBA picture, not interlaced').toEqual([8, 0, true]);
  const parts: Buffer[] = [];
  for (let at = 8; at < bytes.length; at += 12 + bytes.readUInt32BE(at)) {
    if (bytes.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)));
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i += 1) {
      const left = i >= channels ? out[y * stride + i - channels] : 0;
      const up = y > 0 ? out[(y - 1) * stride + i] : 0;
      const corner = i >= channels && y > 0 ? out[(y - 1) * stride + i - channels] : 0;
      const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
      const paeth = a <= b && a <= c ? left : b <= c ? up : corner;
      out[y * stride + i] = raw[y * (stride + 1) + 1 + i] + [0, left, up, (left + up) >> 1, paeth][filter];
    }
  }
  return {
    width,
    height,
    at: (x, y) => {
      const from = (y * width + x) * channels;
      return [...out.subarray(from, from + 3), channels === 4 ? out[from + 3] : 255];
    },
  };
}

export interface Given {
  name: string;
  type: string;
  bytes: Buffer;
}

/**
 * Pastes, or drops, files and texts at a point of the canvas, as the browser does: one event on
 * the document or on the canvas. The mouse goes there first, because the editor pastes under it.
 */
export async function give(
  page: Page,
  how: 'paste' | 'drop',
  { files = [], texts = {}, at = [600, 350] }: { files?: Given[]; texts?: Record<string, string>; at?: [number, number] },
): Promise<void> {
  const box = await page.locator('canvas.interactive').boundingBox();
  const { x, y } = box as { x: number; y: number };
  await page.mouse.move(x + at[0], y + at[1]);
  await page.evaluate(
    ([kind, given, strings, clientX, clientY]) => {
      const transfer = new DataTransfer();
      for (const { name, type, data } of given) {
        const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
        transfer.items.add(new File([bytes], name, { type }));
      }
      for (const [type, text] of Object.entries(strings)) transfer.setData(type, text);
      const canvas = document.querySelector('canvas.interactive') as HTMLElement;
      if (kind === 'paste') {
        canvas.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
        return;
      }
      const position = { clientX, clientY, dataTransfer: transfer, bubbles: true, cancelable: true };
      canvas.dispatchEvent(new DragEvent('dragover', position));
      canvas.dispatchEvent(new DragEvent('drop', position));
    },
    [how, files.map(({ name, type, bytes }) => ({ name, type, data: bytes.toString('base64') })), texts, x + at[0], y + at[1]] as const,
  );
}

/** Chooses a file with the image tool. Call `placeImage` to put it on the board. */
export async function chooseImage(page: Page, file: Given, beforeChoice: () => Promise<void> = async () => {}): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('toolbar-image').click();
  const dialog = await chooser;
  await beforeChoice();
  await dialog.setFiles({ name: file.name, mimeType: file.type, buffer: file.bytes });
}

export async function clickCanvas(page: Page, at: [number, number]): Promise<void> {
  const box = await page.locator('canvas.interactive').boundingBox();
  const { x, y } = box as { x: number; y: number };
  await page.mouse.click(x + at[0], y + at[1]);
}

/** Without this function in the page, the image tool uses a file input, which Playwright can fill. */
export const withoutFilePicker = (page: Page): Promise<void> =>
  page.addInitScript(() => {
    delete (window as any).showOpenFilePicker;
  }) as Promise<void>;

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

// ---------------------------------------------------------------------------
// An agent beside the page
// ---------------------------------------------------------------------------

export type Look = { slug?: string; around?: string[] };
/** A picture of a board, read through the position that goes with it. */
export interface Seen extends Pixels {
  bytes: number;
  text: string;
  scale: number;
  left: number;
  top: number;
  /** The colour at a position of the board. */
  on: (x: number, y: number) => number[];
  /** The colours along a segment of the board, one per pixel. */
  along: (from: [number, number], to: [number, number]) => number[][];
}

/** `test`, with an agent: the real `pairsketch mcp`, spoken to by the official client. */
export const agentTest = test.extend<{ call: (name: string, input: Elem) => Promise<any>; look: (input?: Look) => Promise<Seen>; refused: (input?: Look) => Promise<string> }>({
  call: async ({ dir }, use) => {
    const client = new Client({ name: 'judge', version: '1.0.0' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, 'mcp', '--dir', dir] }));
    await use((name, input) => client.callTool({ name, arguments: input }));
    await client.close();
  },
  look: async ({ call }, use) => {
    await use(async (input = {}) => {
      const { content, isError } = await call('view_board', { slug: 'alpha', ...input });
      expect(isError, JSON.stringify(content).slice(0, 400)).not.toBe(true);
      expect(content.map(({ type }: Elem) => type)).toEqual(['image', 'text']);
      expect(content[0].mimeType).toBe('image/png');
      const { text } = content[1];
      const match = /^(\d+) x (\d+) pixels, scale (\S+) .* corner is at x = (\S+), y = (\S+) on the board/.exec(text) as RegExpExecArray;
      expect(match, text).not.toBeNull();
      const [width, height, scale, left, top] = match.slice(1).map(Number);
      const bytes = Buffer.from(content[0].data, 'base64');
      const pixels = decodePng(bytes);
      expect([pixels.width, pixels.height]).toEqual([width, height]);
      expect(Math.max(width, height)).toBeLessThanOrEqual(1568);
      expect(scale).toBeLessThanOrEqual(2);
      expect(bytes.length).toBeLessThanOrEqual(3 * 1024 * 1024);
      const on = (x: number, y: number) => pixels.at(Math.round((x - left) * scale), Math.round((y - top) * scale));
      const along = (from: [number, number], to: [number, number]) => {
        const steps = Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) * scale);
        return Array.from({ length: steps }, (_, n) => on(from[0] + ((to[0] - from[0]) * n) / steps, from[1] + ((to[1] - from[1]) * n) / steps));
      };
      return { ...pixels, bytes: bytes.length, text, scale, left, top, on, along };
    });
  },
  refused: async ({ call }, use) => {
    await use(async (input = {}) => {
      const { content, isError } = await call('view_board', { slug: 'alpha', ...input });
      expect(isError, JSON.stringify(content).slice(0, 200)).toBe(true);
      expect(content.map(({ type }: Elem) => type)).toEqual(['text']);
      return content[0].text;
    });
  },
});

/** Opens a board and waits for its scene: before it, the server does not have this tab yet. */
export const openShown = async (page: Page, server: Server, slug: string) => {
  const root = await openBoard(page, server, slug);
  await expect(root).not.toHaveAttribute('data-scene-revision', '0');
  return root;
};

export const WHITE = [255, 255, 255];
const isColour = (pixel: number[], colour: readonly number[], tolerance = 2) => colour.every((value, channel) => Math.abs(pixel[channel] - value) <= tolerance);
export const expectColour = (pixel: number[], colour: readonly number[], what: string) =>
  expect(isColour(pixel, colour), `${what}: ${pixel} instead of ${colour}`).toBe(true);

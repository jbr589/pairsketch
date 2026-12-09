#!/usr/bin/env node
// `node scripts/demo-gif.mjs [--out docs/demo.gif]`: records the animated image of the README.
//
// What it shows, on a copy of examples/human-and-agent.excalidraw served by a real
// `pairsketch serve --port 0`: the board in the browser, an agent adding shapes by editing the
// file (the browser follows), then a human dragging one of them (the server writes the file).
//
// Needs the built app (`npm run build`) and a Chromium: PAIRSKETCH_BROWSER=<path to a Chromium
// executable> (unset = Playwright's own). Exact command, from the repository root:
//
//   npm run build && PAIRSKETCH_BROWSER=<chromium> node scripts/demo-gif.mjs
//
// Deterministic as far as a browser allows: fixed window (880x480), fixed script, fixed number
// of frames, element seeds pinned (the command line draws them at random), one global palette
// of 256 colours quantized from all the frames. The GIF is written by `gifenc`, which emits only
// graphic control blocks and the one NETSCAPE2.0 loop block: no comment, no other extension.
// The window has no address bar, and the board is the one of examples/ (nothing personal).

import { spawn, execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { chromium } from '@playwright/test';
import gifenc from 'gifenc';

const { GIFEncoder, applyPalette, quantize } = gifenc;
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = path.join(ROOT, 'src/cli/pairsketch.mjs');
const SLUG = 'human-and-agent';
const SOURCE = path.join(ROOT, 'examples', `${SLUG}.excalidraw`);
const VIEWPORT = { width: 880, height: 480 };
const MAX_BYTES = 1024 * 1024;
/** Settling time after the agent writes the file: the server polls every second and watches the directory. */
const SETTLE_MS = 1600;
/** Offset between a point of the scene and the same point in the window (page header height). */
const SCENE_TO_WINDOW = { x: 0, y: 50 };

/** The agent's edits: one `pairsketch add` each, in order. Seeds are pinned afterwards. */
const AGENT_STEPS = [
  ['rect', '--id', 'review', '--x', '260', '--y', '270', '--width', '120', '--height', '60', '--label', 'Review'],
  ['arrow', '--id', 'file-review', '--from', 'file-page', '--to', 'review'],
  ['ellipse', '--id', 'tests', '--x', '540', '--y', '270', '--width', '120', '--height', '60', '--label', 'Tests'],
  ['arrow', '--id', 'review-tests', '--from', 'review', '--to', 'tests'],
];
/** Frame delays, in hundredths of a second. */
const HOLD_FIRST = 150;
const HOLD_STEP = 90;
const HOLD_DRAG = 10;
const HOLD_LAST = 250;
const DRAG_STEPS = 7;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Decodes an 8-bit, non-interlaced RGB or RGBA PNG (what a Chromium screenshot is) to RGBA. */
function decodePng(png) {
  let at = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const parts = [];
  while (at < png.length) {
    const length = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      if (body[8] !== 8 || body[12] !== 0 || (body[9] !== 2 && body[9] !== 6)) throw new Error('unsupported PNG layout');
      channels = body[9] === 6 ? 4 : 3;
    } else if (type === 'IDAT') parts.push(body);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? pixels[y * stride + x - channels] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const upLeft = y > 0 && x >= channels ? pixels[(y - 1) * stride + x - channels] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = (left + up) >> 1;
      else if (filter === 4) {
        const estimate = left + up - upLeft;
        const dLeft = Math.abs(estimate - left);
        const dUp = Math.abs(estimate - up);
        const dUpLeft = Math.abs(estimate - upLeft);
        predictor = dLeft <= dUp && dLeft <= dUpLeft ? left : dUp <= dUpLeft ? up : upLeft;
      }
      pixels[y * stride + x] = (line[x] + predictor) & 255;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4] = pixels[i * channels];
    rgba[i * 4 + 1] = pixels[i * channels + 1];
    rgba[i * 4 + 2] = pixels[i * channels + 2];
    rgba[i * 4 + 3] = 255;
  }
  return { width, height, rgba };
}

/** Starts `pairsketch serve --port 0` on a directory; resolves with the child and the URL to open. */
function startServer(dir) {
  const child = spawn(process.execPath, [CLI, 'serve', '--dir', dir, '--host', '127.0.0.1', '--port', '0'], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return new Promise((resolve, reject) => {
    let output = '';
    child.once('error', reject);
    child.once('exit', () => reject(new Error('the server exited before listening')));
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const match = /at (http:\/\/127\.0\.0\.1:\d+\/\S*)/.exec(output);
      if (match) resolve({ child, url: match[1] });
    });
  });
}

/**
 * One edit of the agent, on the file: the command line works on a staged copy, the seeds of the
 * new elements are pinned, then the staged file replaces the board in one rename (one change for
 * the server to see).
 */
function agentEdit(boards, stage, step, seeds) {
  const board = path.join(boards, `${SLUG}.excalidraw`);
  const staged = path.join(stage, `${SLUG}.excalidraw`);
  copyFileSync(board, staged);
  execFileSync(process.execPath, [CLI, 'add', SLUG, '--dir', stage, ...step], { stdio: ['ignore', 'ignore', 'inherit'] });
  const scene = JSON.parse(readFileSync(staged, 'utf8'));
  for (const element of scene.elements) {
    if (!seeds.has(element.id)) seeds.set(element.id, 7000 + seeds.size);
    element.seed = seeds.get(element.id);
  }
  writeFileSync(staged, `${JSON.stringify(scene, null, 2)}\n`);
  renameSync(staged, board);
}

async function main(argv) {
  const outIndex = argv.indexOf('--out');
  const out = path.resolve(ROOT, outIndex >= 0 ? argv[outIndex + 1] : 'docs/demo.gif');
  const work = mkdtempSync(path.join(tmpdir(), 'pairsketch-demo-'));
  const boards = path.join(work, 'boards');
  const stage = path.join(work, 'stage');
  mkdirSync(boards);
  mkdirSync(stage);
  copyFileSync(SOURCE, path.join(boards, `${SLUG}.excalidraw`));
  // The source board pins its own seeds: keep them, pin only the elements the agent adds.
  const seeds = new Map(JSON.parse(readFileSync(SOURCE, 'utf8')).elements.map((element) => [element.id, element.seed]));

  const { child, url } = await startServer(boards);
  const browser = await chromium.launch({ executablePath: process.env.PAIRSKETCH_BROWSER || undefined });
  const frames = [];
  try {
    const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
    await page.goto(url);
    await page.getByRole('link', { name: /human-and-agent/ }).click();
    await page.getByText('Connected').waitFor();
    await page.locator('canvas.interactive').waitFor();
    await sleep(SETTLE_MS);
    const shoot = async (delay) => {
      const png = await page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide' });
      frames.push({ ...decodePng(png), delay });
    };

    await shoot(HOLD_FIRST);
    for (const step of AGENT_STEPS) {
      agentEdit(boards, stage, step, seeds);
      await sleep(SETTLE_MS);
      await shoot(HOLD_STEP);
    }

    // The human: drag the "Review" box to the right; the server writes the file back.
    const grab = { x: 320 + SCENE_TO_WINDOW.x, y: 300 + SCENE_TO_WINDOW.y };
    await page.mouse.move(grab.x - 30, grab.y);
    await page.mouse.down();
    for (let i = 1; i <= DRAG_STEPS; i += 1) {
      await page.mouse.move(grab.x - 30 + i * 16, grab.y, { steps: 4 });
      await sleep(250);
      await shoot(HOLD_DRAG);
    }
    await page.mouse.up();
    await page.mouse.click(760, 400); // empty canvas: deselect
    await sleep(SETTLE_MS);
    await shoot(HOLD_LAST);
  } finally {
    await browser.close();
    child.kill('SIGTERM');
    rmSync(work, { recursive: true, force: true });
  }

  // One global palette for every frame: a fixed input gives a fixed palette.
  const { width, height } = frames[0];
  const all = new Uint8Array(frames.length * width * height * 4);
  frames.forEach((frame, index) => all.set(frame.rgba, index * width * height * 4));
  const palette = quantize(all, 256);
  const encoder = GIFEncoder();
  frames.forEach((frame, index) => {
    const pixels = applyPalette(frame.rgba, palette);
    encoder.writeFrame(pixels, width, height, index === 0 ? { palette, delay: frame.delay * 10, repeat: 0 } : { delay: frame.delay * 10 });
  });
  encoder.finish();
  const bytes = Buffer.from(encoder.bytes());
  if (bytes.length > MAX_BYTES) throw new Error(`the image is ${bytes.length} bytes, over ${MAX_BYTES}`);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, bytes);
  process.stdout.write(`demo-gif: ${frames.length} frames, ${width}x${height}, ${bytes.length} bytes in ${path.relative(ROOT, out)}\n`);
}

main(process.argv.slice(2)).catch((error) => {
  process.stderr.write(`demo-gif: ${error.stack ?? error}\n`);
  process.exitCode = 1;
});

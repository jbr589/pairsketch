// Iframe-ban judges (ADR-015 section 4, threat M5; owner decision: pairsketch forbids
// every element of type "iframe", whatever its content).
//
// The law pinned here: no iframe element is ever rendered by the page and none reaches the
// file. The editor renders a frame document for generation data shaped as `html: "..."`
// (the string case, covered by hostile-embeds.spec.ts), but also for `html: ["..."]` (an
// array coerced to a string) and for `status: "error"` with an html `message` (interpolated
// unescaped), and a human can paste or drop an iframe element.
//
// Paste: a synthetic `ClipboardEvent('paste')` on the canvas whose clipboard data holds,
// as `text/plain`, the JSON `{ "type": "excalidraw/clipboard", "elements": [...] }`. This
// is what the editor writes on copy and reads on paste (its parser takes the plain text
// and checks the `type` member), so it is the same path as a real paste.
// Drop: a `drop` DragEvent carrying a `.excalidraw` File. The page refuses every dropped
// file today (no image in this version), so that judge is already green: it pins the law
// against a future change of that refusal. (A drop of the same JSON as `text/plain` adds
// nothing in the editor, so it is not judged.)

import { createServer, type Server as HttpServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import {
  BoardFile,
  expect,
  expectElementCount,
  openBoard,
  rectangle,
  ROOT,
  sleep,
  test,
  waitFor,
  type Elem,
} from './helpers';

interface Canary {
  port: number;
  hits: string[];
  close: () => Promise<void>;
}

async function startCanary(): Promise<Canary> {
  const hits: string[] = [];
  const listener: HttpServer = createServer((request, response) => {
    hits.push(String(request.url));
    response.statusCode = 200;
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.setHeader('Content-Type', 'text/html');
    response.end('<!doctype html><title>canary</title>');
  });
  await new Promise<void>((done) => listener.listen(0, '127.0.0.1', () => done()));
  const address = listener.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    port,
    hits,
    close: () =>
      new Promise<void>((done) => {
        listener.closeAllConnections();
        listener.close(() => done());
      }),
  };
}

function frame(id: string, slot: number, x: number, y: number, customData?: Elem): Elem {
  const extra: Elem = { type: 'iframe', roundness: null, width: 320, height: 200 };
  if (customData !== undefined) extra.customData = customData;
  return rectangle(id, slot, x, y, extra);
}

/** The iframe shapes the editor would render, plus the harmless-looking ones. */
function bypassFrames(canaryPort: number, firstSlot: number): Elem[] {
  const payload = `<img src=http://127.0.0.1:${canaryPort}/probe>`;
  return [
    frame('frame-array', firstSlot, 60, 260, { generationData: { status: 'done', html: [payload] } }),
    frame('frame-error', firstSlot + 1, 420, 260, { generationData: { status: 'error', message: payload } }),
    frame('frame-bare', firstSlot + 2, 780, 260),
    frame('frame-pending', firstSlot + 3, 60, 500, { generationData: { status: 'pending' } }),
  ];
}

const frameCount = (page: Page): Promise<number> => page.locator('iframe').count();

async function expectNoFrameRendered(page: Page, canary: Canary | null, what: string): Promise<void> {
  await expect.poll(() => frameCount(page), { message: `${what}: the page must hold no iframe element`, timeout: 2_000 }).toBe(0);
  const carrying = await page.evaluate(
    () => Array.from(document.querySelectorAll('iframe')).map((node) => node.getAttribute('srcdoc') ?? ''),
  );
  expect(carrying, `${what}: no srcdoc may be present`).toEqual([]);
  if (canary !== null) expect(canary.hits, `${what}: the canary was reached`).toEqual([]);
}

function iframeIn(board: BoardFile): Elem[] {
  return board.load().elements.filter((element) => element.type === 'iframe');
}

/** Clipboard JSON with a fresh rectangle and an iframe, as the editor writes on copy. */
function clipboardJson(): string {
  const box = rectangle('pasted-box', 0, 420, 300);
  const pasted = frame('pasted-frame', 1, 600, 300, { generationData: { status: 'done', html: ['<p>pasted frame</p>'] } });
  return JSON.stringify({ type: 'excalidraw/clipboard', elements: [box, pasted], files: {} });
}

async function dispatchPaste(page: Page, text: string): Promise<void> {
  // The editor ignores a paste unless focus is inside it and the pointer was seen over it.
  // (the bottom-right corner of the canvas holds the help button: click elsewhere)
  await page.mouse.click(700, 500);
  await page.mouse.move(600, 400);
  await page.evaluate((data) => {
    const transfer = new DataTransfer();
    transfer.setData('text/plain', data);
    const canvas = document.querySelector('canvas.interactive') as HTMLElement;
    canvas.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, text);
}

async function dispatchDrop(page: Page, text: string): Promise<void> {
  await page.evaluate(
    (data) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([data], 'dropped.excalidraw', { type: '' }));
      const canvas = document.querySelector('canvas.interactive') as HTMLElement;
      const { left, top } = canvas.getBoundingClientRect();
      const position = { clientX: left + 500, clientY: top + 400, dataTransfer: transfer, bubbles: true, cancelable: true };
      canvas.dispatchEvent(new DragEvent('dragover', position));
      canvas.dispatchEvent(new DragEvent('drop', position));
    },
    text,
  );
}

test.describe('iframe ban', () => {
  test('a scene on disk with iframe variants that bypass the string filter renders no frame', async ({ page, dir, launch }) => {
    const canary = await startCanary();
    try {
      const board = new BoardFile(dir, 'board-iframes');
      board.seed([rectangle('box-api', 0, 60, 80), ...bypassFrames(canary.port, 1)]);
      const server = await launch();
      const root = await openBoard(page, server, 'board-iframes');
      await expect
        .poll(async () => Number(await root.getAttribute('data-scene-revision')), { message: 'the first scene must be applied', timeout: 15_000 })
        .toBeGreaterThan(0);
      await page.mouse.move(200, 380);
      await sleep(500);
      await page.mouse.move(600, 380);
      await sleep(1_500);
      await expectNoFrameRendered(page, canary, 'initial load');
      await sleep(500);
      expect(canary.hits, 'the canary was reached').toEqual([]);
    } finally {
      await canary.close();
    }
  });

  test('an agent write adding those iframe variants to an open board renders no frame', async ({ page, dir, launch }) => {
    const canary = await startCanary();
    try {
      const board = new BoardFile(dir, 'board-iframes');
      board.seed([rectangle('box-api', 0, 60, 80)]);
      const server = await launch();
      const root = await openBoard(page, server, 'board-iframes');
      await expectElementCount(root, 1);
      const before = Number(await root.getAttribute('data-scene-revision'));
      board.edit((elements) => [...elements, rectangle('box-agent', 9, 300, 80), ...bypassFrames(canary.port, 1)]);
      await expect
        .poll(async () => Number(await root.getAttribute('data-scene-revision')), { message: 'the agent scene must be applied', timeout: 15_000 })
        .toBeGreaterThan(before);
      await page.mouse.move(200, 380);
      await sleep(500);
      await page.mouse.move(600, 380);
      await sleep(1_500);
      await expectNoFrameRendered(page, canary, 'agent write');
    } finally {
      await canary.close();
    }
  });

  test('pasting clipboard JSON with an iframe and a rectangle writes the rectangle only and renders no frame', async ({ page, dir, launch }) => {
    const board = new BoardFile(dir, 'board-paste');
    board.seed([rectangle('box-api', 0, 60, 80)]);
    const server = await launch();
    const root = await openBoard(page, server, 'board-paste');
    await expectElementCount(root, 1);

    await dispatchPaste(page, clipboardJson());
    await waitFor('the pasted rectangle reaches the file', () => board.load().elements.filter((e) => e.type === 'rectangle').length === 2);
    await sleep(1_500); // let the debounce flush whatever else was pending
    expect(iframeIn(board), 'no iframe element may reach the file').toEqual([]);
    await expectNoFrameRendered(page, null, 'paste');
  });

  test('dropping a .excalidraw file holding an iframe writes no iframe and renders no frame', async ({ page, dir, launch }) => {
    const board = new BoardFile(dir, 'board-drop');
    board.seed([rectangle('box-api', 0, 60, 80)]);
    const server = await launch();
    const root = await openBoard(page, server, 'board-drop');
    await expectElementCount(root, 1);
    const dropped = readFileSync(join(ROOT, 'test', 'fixtures', 'e2e', 'iframe', 'dropped-iframe.excalidraw'), 'utf8');

    await dispatchDrop(page, dropped);
    await sleep(2_500); // debounce + server write
    expect(iframeIn(board), 'no iframe element may reach the file').toEqual([]);
    await expectNoFrameRendered(page, null, 'drop of a file');
  });
});

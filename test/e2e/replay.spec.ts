// Judges for the replay page (plan T2, contract RC9): `dist/replay/` (output of
// `npm run build:replay`) served under `/play/pairsketch/` with a `frames.json` of five
// frames (one of them carries an `iframe` element), `intervalMs: 50`.
//
// Contract the judges rely on (the page serves the files below relative to itself):
//   - root `#pairsketch-replay` with data-frame (1-based), data-frame-count,
//     data-element-count (live elements of the shown frame, `iframe` elements excluded)
//     and data-playing ("true" | "false");
//   - one button whose aria-label is the `play` label ("Play") when stopped and the
//     `pause` label ("Pause") when playing; one `<input type="range">` of aria-label
//     the `frame` label ("Frame");
//   - `./frames.json` (required) and `./labels.json` (optional: absent = English);
//   - view only, no `<iframe>` at any instant, no WebSocket, no `/api`, no foreign origin.
//
// Fixtures: test/fixtures/e2e/replay/{frames,labels-fr,labels-two}.json. Counts of live elements per
// frame in frames.json: 2, 3, 4, 5, 7 (frame 3, 4 and 5 hold an `iframe`, frame 4 also holds
// a deleted rectangle).

import { createServer, type Server as HttpServer } from 'node:http';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import type { Page } from '@playwright/test';
import { test as base } from '@playwright/test';
import { expect, ROOT } from './helpers';

const PREFIX = '/play/pairsketch/';
const REPLAY_DIR = join(ROOT, 'dist', 'replay');
const FIXTURES = join(ROOT, 'test', 'fixtures', 'e2e', 'replay');
const EXPECTED_COUNTS = [2, 3, 4, 5, 7];

const CSP =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; " +
  "manifest-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.md': 'text/markdown; charset=utf-8',
};

const readJson = (name: string): any => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'));

// ---------------------------------------------------------------------------
// A static server that mounts dist/replay under the sub-path, plus the fixtures
// ---------------------------------------------------------------------------

interface ReplayServer {
  origin: string;
  /** Every path the server was asked for (all of them, including the refused ones). */
  paths: string[];
  close: () => Promise<void>;
}

interface ReplayOptions {
  frames?: unknown;
  /** The labels.json body, or null for a missing file (404). */
  labels?: unknown | null;
}

function requireBuild(): void {
  expect(
    existsSync(join(REPLAY_DIR, 'index.html')),
    'the replay page is not built: dist/replay/index.html is missing (run npm run build:replay)',
  ).toBe(true);
}

async function startReplayServer(options: ReplayOptions): Promise<ReplayServer> {
  requireBuild();
  const frames = options.frames ?? readJson('frames.json');
  const labels = options.labels ?? null;
  const paths: string[] = [];
  const listener: HttpServer = createServer((request, response) => {
    const { pathname } = new URL(String(request.url), 'http://localhost');
    paths.push(pathname);
    const send = (status: number, type: string, body: string | Buffer): void => {
      response.statusCode = status;
      response.setHeader('Content-Type', type);
      response.setHeader('Cache-Control', 'no-store');
      response.end(body);
    };
    if (!pathname.startsWith(PREFIX)) return send(404, 'text/plain', 'outside the sub-path\n');
    const rest = pathname.slice(PREFIX.length);
    const name = rest === '' ? 'index.html' : rest;
    if (name.split('/').some((part) => part === '..' || part === '')) return send(404, 'text/plain', 'bad path\n');
    if (name === 'frames.json') return send(200, MIME['.json'], JSON.stringify(frames));
    if (name === 'labels.json') {
      return labels === null ? send(404, 'text/plain', 'no labels\n') : send(200, MIME['.json'], JSON.stringify(labels));
    }
    const file = join(REPLAY_DIR, name);
    if (!existsSync(file) || !statSync(file).isFile()) return send(404, 'text/plain', 'not found\n');
    return send(200, MIME[extname(file)] ?? 'application/octet-stream', readFileSync(file));
  });
  await new Promise<void>((done) => listener.listen(0, '127.0.0.1', () => done()));
  const address = listener.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    origin: `http://127.0.0.1:${port}`,
    paths,
    close: () =>
      new Promise<void>((done) => {
        listener.closeAllConnections();
        listener.close(() => done());
      }),
  };
}

const test = base.extend<{ replay: (options?: ReplayOptions) => Promise<ReplayServer> }>({
  replay: async ({}, use) => {
    const started: ReplayServer[] = [];
    await use(async (options = {}) => {
      const server = await startReplayServer(options);
      started.push(server);
      return server;
    });
    for (const server of started) await server.close();
  },
});

// ---------------------------------------------------------------------------
// Page helpers
// ---------------------------------------------------------------------------

const rootOf = (page: Page) => page.locator('#pairsketch-replay');
const playButton = (page: Page, name = 'Play') => page.getByRole('button', { name, exact: true });
const cursor = (page: Page, name = 'Frame') => page.getByRole('slider', { name, exact: true });

/** Records, from the very start of the document, every `<iframe>` that enters the DOM. */
async function watchIframes(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as any;
    w.__iframesSeen = [];
    w.__violations = [];
    const look = (node: Node): void => {
      if (node.nodeType !== 1) return;
      const element = node as Element;
      if (element.tagName === 'IFRAME') w.__iframesSeen.push(element.outerHTML.slice(0, 120));
      element.querySelectorAll('iframe').forEach((inner) => w.__iframesSeen.push(inner.outerHTML.slice(0, 120)));
    };
    new MutationObserver((records) => {
      for (const record of records) record.addedNodes.forEach(look);
    }).observe(document, { childList: true, subtree: true });
    document.addEventListener('securitypolicyviolation', (event) => {
      w.__violations.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
}

async function open(page: Page, server: ReplayServer, count = 5): Promise<void> {
  await page.goto(`${server.origin}${PREFIX}`);
  await expect(rootOf(page), 'the replay root #pairsketch-replay did not load its frames').toHaveAttribute(
    'data-frame-count',
    String(count),
    { timeout: 30_000 },
  );
}

/** From now on, the successive values of data-frame (the starting one first). */
async function recordFrames(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as any;
    const root = document.querySelector('#pairsketch-replay') as HTMLElement;
    w.__frameOlds = [];
    new MutationObserver((records) => {
      for (const record of records) w.__frameOlds.push(record.oldValue);
    }).observe(root, { attributes: true, attributeFilter: ['data-frame'], attributeOldValue: true });
  });
}

async function visitedFrames(page: Page): Promise<number[]> {
  const raw = await page.evaluate(() => {
    const w = window as any;
    const root = document.querySelector('#pairsketch-replay') as HTMLElement;
    return [...w.__frameOlds, root.getAttribute('data-frame')] as string[];
  });
  const numbers = raw.map(Number);
  return numbers.filter((value, index) => index === 0 || value !== numbers[index - 1]);
}

const attribute = (page: Page, name: string): Promise<string | null> => rootOf(page).getAttribute(name);

async function iframesSeen(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as any).__iframesSeen as string[]);
}

/** Walks the cursor over every frame, checking the live count of each. */
async function walkFrames(page: Page): Promise<void> {
  await cursor(page).focus();
  await page.keyboard.press('Home');
  for (let index = 0; index < EXPECTED_COUNTS.length; index += 1) {
    await expect(rootOf(page), `frame ${index + 1}: data-frame`).toHaveAttribute('data-frame', String(index + 1));
    await expect(rootOf(page), `frame ${index + 1}: live elements`).toHaveAttribute(
      'data-element-count',
      String(EXPECTED_COUNTS[index]),
    );
    await page.waitForTimeout(120);
    await page.keyboard.press('ArrowRight');
  }
}

// ---------------------------------------------------------------------------
// Judges
// ---------------------------------------------------------------------------

test.describe('replay page: behaviour', () => {
  test('R1 loads on frame 1; the cursor reaches the last frame; the counters are exact', async ({ page, replay }) => {
    const server = await replay();
    await open(page, server);
    const root = rootOf(page);
    await expect(root).toHaveAttribute('data-frame', '1');
    await expect(root).toHaveAttribute('data-frame-count', '5');
    await expect(root, 'frame 1 holds two live elements').toHaveAttribute('data-element-count', '2');
    await expect(root).toHaveAttribute('data-playing', 'false');
    await expect(cursor(page), 'the page needs a range input labelled "Frame"').toBeVisible();
    expect(await cursor(page).getAttribute('type')).toBe('range');

    await cursor(page).focus();
    await page.keyboard.press('End');
    await expect(root, 'the cursor at its end must show the last frame').toHaveAttribute('data-frame', '5');
    await expect(root, 'frame 5: seven live elements (the iframe is dropped)').toHaveAttribute('data-element-count', '7');
    await expect(root).toHaveAttribute('data-playing', 'false');

    await walkFrames(page);
    await page.keyboard.press('Home');
    await expect(root).toHaveAttribute('data-frame', '1');
    await expect(root).toHaveAttribute('data-element-count', '2');
  });

  test('R1b the canvas actually draws the shown frame', async ({ page, replay }) => {
    const server = await replay();
    await open(page, server);
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const canvases = Array.from(document.querySelectorAll('canvas')) as HTMLCanvasElement[];
            let best = 0;
            for (const canvas of canvases) {
              const context = canvas.getContext('2d');
              if (context === null || canvas.width === 0 || canvas.height === 0) continue;
              const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
              const colours = new Set<number>();
              for (let offset = 0; offset < data.length; offset += 4 * 7) {
                colours.add((data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3]);
                if (colours.size > 1) break;
              }
              best = Math.max(best, colours.size);
            }
            return best;
          }),
        { message: 'no canvas holds more than one colour: nothing is drawn', timeout: 15_000 },
      )
      .toBeGreaterThan(1);
  });

  test('R2 Play advances frame by frame then stops; Play at the end restarts from 1', async ({ page, replay }) => {
    const server = await replay();
    await open(page, server);
    const root = rootOf(page);
    await recordFrames(page);

    await playButton(page).click();
    await expect(root, 'Play must set data-playing').toHaveAttribute('data-playing', 'true', { timeout: 2_000 });
    await expect(root, 'playing must stop on the last frame').toHaveAttribute('data-frame', '5', { timeout: 10_000 });
    await expect(root, 'reaching the last frame must clear data-playing').toHaveAttribute('data-playing', 'false', {
      timeout: 5_000,
    });
    expect(await visitedFrames(page), 'playing must show the frames one by one, in order').toEqual([1, 2, 3, 4, 5]);
    await page.waitForTimeout(400);
    await expect(root, 'a stopped replay stays on its last frame').toHaveAttribute('data-frame', '5');
    await expect(playButton(page), 'once stopped, the button offers Play again').toBeVisible();

    // Play at the end starts over from frame 1.
    await recordFrames(page);
    await playButton(page).click();
    await expect(root).toHaveAttribute('data-frame', '5', { timeout: 10_000 });
    await expect(root).toHaveAttribute('data-playing', 'false', { timeout: 5_000 });
    expect(await visitedFrames(page), 'Play on the last frame must restart from frame 1').toEqual([5, 1, 2, 3, 4, 5]);
  });

  test('R2b Pause freezes the replay on the shown frame', async ({ page, replay }) => {
    const slow = { ...readJson('frames.json'), intervalMs: 600 };
    const server = await replay({ frames: slow });
    await open(page, server);
    const root = rootOf(page);

    await playButton(page).click();
    await expect(root).toHaveAttribute('data-playing', 'true', { timeout: 2_000 });
    await expect(root, 'a slow replay must reach frame 2').toHaveAttribute('data-frame', '2', { timeout: 5_000 });
    await expect(playButton(page, 'Pause'), 'while playing, the button is labelled Pause').toBeVisible();
    await playButton(page, 'Pause').click();
    await expect(root, 'Pause must clear data-playing').toHaveAttribute('data-playing', 'false', { timeout: 2_000 });
    const frozen = await attribute(page, 'data-frame');
    expect(Number(frozen), 'the replay must be paused before its end').toBeLessThan(5);
    await page.waitForTimeout(1_800);
    expect(await attribute(page, 'data-frame'), 'a paused replay must not advance').toBe(frozen);
    await expect(root).toHaveAttribute('data-playing', 'false');
    await expect(playButton(page), 'once paused, the button offers Play').toBeVisible();
  });

  test('R5 view only: double-click, drag and keys change nothing; no WebSocket, no /api', async ({ page, replay }) => {
    const sockets: string[] = [];
    const requests: string[] = [];
    page.on('websocket', (socket) => sockets.push(socket.url()));
    page.on('request', (request) => requests.push(request.url()));
    const server = await replay();
    await open(page, server);
    const root = rootOf(page);
    await expect(root).toHaveAttribute('data-element-count', '2');
    const canvas = page.locator('canvas.interactive');
    await expect(canvas, 'the page must render the Excalidraw view canvas').toHaveCount(1);
    const box = await canvas.boundingBox();
    expect(box, 'the Excalidraw canvas has no box').not.toBeNull();
    const { x, y, width, height } = box as { x: number; y: number; width: number; height: number };

    await page.mouse.dblclick(x + width / 2, y + height / 2);
    await page.mouse.move(x + 100, y + 120);
    await page.mouse.down();
    await page.mouse.move(x + 260, y + 220, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.type('hello');
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Delete');
    await page.waitForTimeout(500);

    await expect(root, 'a view-only replay must not gain or lose an element').toHaveAttribute('data-element-count', '2');
    await expect(root).toHaveAttribute('data-frame', '1');
    expect(await page.getByTestId('toolbar-rectangle').count(), 'no drawing tool may be on the page').toBe(0);
    expect(await page.locator('textarea.excalidraw-wysiwyg').count(), 'no text editor may open').toBe(0);

    await walkFrames(page);
    expect(sockets, 'a replay opens no WebSocket').toEqual([]);
    const api = [...requests, ...server.paths].filter((url) => /\/api(\/|$|\?)/.test(url));
    expect(api, 'a replay calls no /api').toEqual([]);
  });

  test('R4 no <iframe> in the DOM, at any instant, whatever the frame (even the one holding an iframe element)', async ({
    page,
    replay,
  }) => {
    await watchIframes(page);
    const server = await replay();
    await open(page, server);
    const root = rootOf(page);

    // Step through every frame (frame 3, 4 and 5 hold an `iframe` element), giving the editor
    // time to render each one, then play it all. The counts are judged by R1, not here.
    await cursor(page).focus();
    await page.keyboard.press('Home');
    for (let index = 1; index <= EXPECTED_COUNTS.length; index += 1) {
      await expect(root).toHaveAttribute('data-frame', String(index));
      await page.waitForTimeout(400);
      await page.keyboard.press('ArrowRight');
    }
    await cursor(page).focus();
    await page.keyboard.press('Home');
    await expect(root).toHaveAttribute('data-frame', '1');
    await playButton(page).click();
    await expect(root).toHaveAttribute('data-frame', '5', { timeout: 10_000 });
    await expect(root).toHaveAttribute('data-playing', 'false', { timeout: 5_000 });
    await page.waitForTimeout(500);

    expect(await page.locator('iframe').count(), 'the DOM holds an <iframe> now').toBe(0);
    expect(await iframesSeen(page), 'an <iframe> entered the DOM at some instant').toEqual([]);
    expect(page.frames().length, 'the page must have no child frame').toBe(1);
    // The frame holding an iframe element is still shown, without it.
    await cursor(page).focus();
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(root).toHaveAttribute('data-frame', '3');
    await expect(root, 'the iframe element is dropped from the count').toHaveAttribute('data-element-count', '4');
  });
});

test.describe('replay page: network and policy', () => {
  test('R3 no foreign request; scripts and fonts under the sub-path; fonts only from fonts/Excalifont/', async ({
    page,
    replay,
  }) => {
    const seen: { url: string; type: string }[] = [];
    page.on('request', (request) => seen.push({ url: request.url(), type: request.resourceType() }));
    const server = await replay();
    await open(page, server);
    await walkFrames(page);
    await page.waitForTimeout(1_000);

    const http = seen.filter(({ url }) => /^https?:/i.test(url));
    expect(http.length, 'the judge saw no request: it is blind').toBeGreaterThan(3);
    const foreign = http.filter(({ url }) => new URL(url).origin !== server.origin).map(({ url }) => url);
    expect(foreign, 'requests leaving the origin').toEqual([]);
    const outside = http.filter(({ url }) => !new URL(url).pathname.startsWith(PREFIX)).map(({ url }) => url);
    expect(outside, `requests outside ${PREFIX}`).toEqual([]);
    expect(
      server.paths.filter((path) => !path.startsWith(PREFIX)),
      `the server was asked for paths outside ${PREFIX}`,
    ).toEqual([]);

    const scripts = http.filter(({ type }) => type === 'script');
    expect(scripts.length, 'the page loaded no script').toBeGreaterThan(0);
    for (const { url } of scripts) expect(new URL(url).pathname.startsWith(PREFIX), `script ${url}`).toBe(true);

    const isFont = ({ url, type }: { url: string; type: string }): boolean =>
      type === 'font' || /\.(woff2?|ttf|otf)(\?|$)/i.test(url);
    await expect
      .poll(() => seen.filter(isFont).length, {
        message: 'the fixture holds text in family 5: Excalifont must have been requested',
        timeout: 10_000,
      })
      .toBeGreaterThan(0);
    const wrongFonts = seen
      .filter(isFont)
      .map(({ url }) => new URL(url).pathname)
      .filter((path) => !path.startsWith(`${PREFIX}fonts/Excalifont/`));
    expect(wrongFonts, 'fonts requested outside fonts/Excalifont/').toEqual([]);
  });

  test('R6 the CSP of the contract, exactly, without unsafe-eval; nothing is blocked while playing', async ({
    page,
    replay,
  }) => {
    requireBuild();
    const html = readFileSync(join(REPLAY_DIR, 'index.html'), 'utf8');
    const tags = html.match(/<meta\b[^>]*>/gi) ?? [];
    const policies = tags.filter((tag) => /http-equiv\s*=\s*["']?content-security-policy["']?/i.test(tag));
    expect(policies.length, 'index.html must hold exactly one CSP <meta>').toBe(1);
    const content = /\bcontent\s*=\s*"([^"]*)"|\bcontent\s*=\s*'([^']*)'/i.exec(policies[0]);
    expect(content, 'the CSP <meta> has no content attribute').not.toBeNull();
    const policy = String((content as RegExpExecArray)[1] ?? (content as RegExpExecArray)[2]).replace(/\s+/g, ' ').trim();
    expect(policy, 'the CSP of index.html differs from the contract').toBe(CSP);
    expect(policy.split(/[\s;]+/), 'unsafe-eval is forbidden (wasm-unsafe-eval is the only eval-like source)').not.toContain("'unsafe-eval'");
    expect(policy).not.toContain('*');

    await watchIframes(page);
    const server = await replay();
    await open(page, server);
    const inDom = await page.evaluate(
      () => document.querySelector('meta[http-equiv="Content-Security-Policy" i]')?.getAttribute('content') ?? null,
    );
    expect(inDom?.replace(/\s+/g, ' ').trim(), 'the CSP <meta> of the loaded page').toBe(CSP);
    await playButton(page).click();
    await expect(rootOf(page)).toHaveAttribute('data-frame', '5', { timeout: 10_000 });
    expect(
      await page.evaluate(() => (window as any).__violations as string[]),
      'the page tripped its own policy',
    ).toEqual([]);
  });
});

test.describe('replay page: labels', () => {
  test('R8 labels.json in French gives a French title, aria-labels and intro', async ({ page, replay }) => {
    const labels = readJson('labels-fr.json');
    const { play } = labels;
    const server = await replay({ labels });
    await open(page, server);
    await expect(page, 'the document title must come from labels.title').toHaveTitle(labels.title);
    expect(await page.evaluate(() => document.documentElement.lang), 'labels.lang must set <html lang>').toBe('fr');
    await expect(playButton(page, play), 'the button must be labelled with the play label').toBeVisible();
    await expect(cursor(page, labels.frame), 'the cursor must be labelled with labels.frame').toBeVisible();
    await expect(page.getByText(labels.intro).first(), 'labels.intro must be shown').toBeVisible();
    await expect(playButton(page, 'Play'), 'no English label may remain').toHaveCount(0);
    await expect(cursor(page, 'Frame')).toHaveCount(0);
    await playButton(page, play).click();
    await expect(playButton(page, labels.pause), 'while playing, the button is labelled with labels.pause').toBeVisible({
      timeout: 2_000,
    });
  });

  test('R8b no labels.json (404): English labels', async ({ page, replay }) => {
    const server = await replay({ labels: null });
    await open(page, server);
    await expect(playButton(page, 'Play')).toBeVisible();
    await expect(cursor(page, 'Frame')).toBeVisible();
    const title = await page.title();
    expect(title.trim(), 'the page must have a title without labels.json').not.toBe('');
    expect(title).not.toBe(readJson('labels-fr.json').title);
    await playButton(page, 'Play').click();
    await expect(playButton(page, 'Pause')).toBeVisible({ timeout: 2_000 });
  });
});

// ---------------------------------------------------------------------------
// Languages, the link back, dark mode, the buttons, no JavaScript, phone width
// ---------------------------------------------------------------------------

const PHONE = { width: 390, height: 800 };
const DESKTOP = { width: 1280, height: 800 };
const SENTENCES = {
  en: 'This page plays a drawing back step by step and needs JavaScript.',
  fr: 'Cette page rejoue un dessin pas à pas et a besoin de JavaScript.',
};

const htmlLang = (page: Page): Promise<string> => page.evaluate(() => document.documentElement.lang);
const link = (page: Page) => page.locator('#pairsketch-replay a');
const editor = (page: Page) => page.locator('.excalidraw.excalidraw-container');

/** What a screen reader meets among buttons, links and inputs, as `role:name`, sorted. */
async function controls(page: Page): Promise<string[]> {
  const session = await page.context().newCDPSession(page);
  const { nodes } = await session.send('Accessibility.getFullAXTree');
  await session.detach();
  const roles = ['button', 'link', 'textbox', 'searchbox', 'slider', 'checkbox', 'radio', 'combobox', 'spinbutton', 'switch', 'menuitem', 'tab'];
  return nodes
    .filter((node) => !node.ignored && roles.includes(String(node.role?.value)))
    .map((node) => `${node.role?.value}:${String(node.name?.value ?? '')}`)
    .sort();
}

/** Drags the drawing far out of the view. */
async function dragAway(page: Page): Promise<void> {
  const box = (await page.locator('canvas.interactive').boundingBox()) as { x: number; y: number; width: number; height: number };
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 3000, y + 3000, { steps: 10 });
  await page.mouse.up();
}

/** The colour of one pixel of what is on screen (the dark theme of the editor is a CSS filter). */
async function screenPixel(page: Page, x: number, y: number): Promise<number[]> {
  const shot = await page.screenshot({ clip: { x, y, width: 1, height: 1 } });
  const reader = await page.context().browser()!.newPage();
  const pixel = await reader.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const context = document.createElement('canvas').getContext('2d')!;
    context.drawImage(image, 0, 0);
    return Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3));
  }, shot.toString('base64'));
  await reader.close();
  return pixel;
}

/** A point of the drawing area where the fixture draws nothing. */
const EMPTY_POINT = { x: 1270, y: 300 };

/** The WCAG contrast of each element matched with the first background behind it. */
async function contrasts(page: Page, selector: string): Promise<number[]> {
  return page.locator(selector).evaluateAll((elements) =>
    elements.map((element) => {
      const parse = (colour: string): number[] => (colour.match(/[\d.]+/g) ?? []).map(Number);
      const luminance = (colour: number[]): number => {
        const [r, g, b] = colour.slice(0, 3).map((value) => {
          const c = value / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      let behind: Element | null = element;
      let background = [255, 255, 255];
      while (behind !== null) {
        const colour = parse(getComputedStyle(behind).backgroundColor);
        if (colour.length === 3 || colour[3] === 1) {
          background = colour;
          break;
        }
        behind = behind.parentElement;
      }
      const [high, low] = [luminance(parse(getComputedStyle(element).color)), luminance(background)].sort((a, b) => b - a);
      return (high + 0.05) / (low + 0.05);
    }),
  );
}

async function expectReadable(page: Page, selector: string, count: number): Promise<void> {
  const ratios = await contrasts(page, selector);
  expect(ratios.length, `${selector}: elements judged`).toBe(count);
  for (const ratio of ratios) expect(ratio, `${selector}: contrast`).toBeGreaterThanOrEqual(4.5);
}

test.describe('replay page: languages', () => {
  const french = {
    query: '',
    lang: 'fr',
    title: 'Relecture en deux langues',
    intro: 'La fixture, rejouée pas à pas.',
    names: ['button:Dézoomer', 'button:Lire', 'button:Réinitialiser le zoom', 'button:Zoomer', 'link:Retour au projet', 'slider:Image'],
    pause: 'Mettre en pause',
    target: '/projets/',
  };
  const english = {
    query: '?lang=en',
    lang: 'en',
    title: 'Replay in two languages',
    intro: 'The fixture, played back step by step.',
    names: ['button:Play it', 'button:Reset zoom', 'button:Zoom in', 'button:Zoom out', 'link:Back to the project', 'slider:Step'],
    pause: 'Hold',
    target: '/projects/',
  };

  for (const [name, locale, wanted] of [
    ['the top level for a French browser', 'fr-FR', french],
    ['the translation for an English browser', 'en-GB', { ...english, query: '' }],
    ['?lang=en over a French browser', 'fr-FR', english],
    ['?lang=fr over an English browser', 'en-GB', { ...french, query: '?lang=fr' }],
    ['the top level for a browser of another language', 'de-DE', french],
  ] as const) {
    test(`the whole page follows ${name}`, async ({ browser, replay }) => {
      const context = await browser.newContext({ locale });
      const page = await context.newPage();
      const server = await replay({ labels: readJson('labels-two.json') });
      await page.goto(`${server.origin}${PREFIX}${wanted.query}`);
      await expect(page.getByRole('button', { name: wanted.names[0].slice('button:'.length), exact: true })).toBeVisible();
      await expect.poll(() => controls(page)).toEqual([...wanted.names]);
      await expect(page).toHaveTitle(wanted.title);
      await expect.poll(() => htmlLang(page)).toBe(wanted.lang);
      await expect(page.locator('.replay-intro')).toHaveText(wanted.intro);
      expect(await link(page).getAttribute('href')).toBe(`${server.origin}${wanted.target}`);
      await page.locator('.replay-bar button').click();
      await expect(page.locator('.replay-bar button')).toHaveAccessibleName(wanted.pause);
      await context.close();
    });
  }

  test('each language of the browser is tried in its order', async ({ page, replay }) => {
    // `language` is the first of `languages`, and the file has nothing for it.
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'language', { get: () => 'de-DE' });
      Object.defineProperty(Navigator.prototype, 'languages', { get: () => ['de-DE', 'en-US'] });
    });
    const server = await replay({ labels: readJson('labels-two.json') });
    await open(page, server);
    await expect(page).toHaveTitle(english.title);
  });

  test('a language the editor has no locale for leaves its buttons in English', async ({ page, replay }) => {
    const server = await replay({ labels: { lang: 'br', play: 'Lenn' } });
    await open(page, server);
    await expect(page.getByRole('button', { name: 'Zoom out', exact: true })).toBeVisible();
    await expect.poll(() => htmlLang(page)).toBe('br');
  });
});

test.describe('replay page: the way back', () => {
  test('the link is before everything else and opens in the same tab', async ({ page, replay }) => {
    const server = await replay({ labels: readJson('labels-two.json') });
    await open(page, server);
    await expect(page.locator('#pairsketch-replay > :first-child')).toHaveText('Back to the project');
    await expect(page.locator('#pairsketch-replay > :first-child')).toHaveJSProperty('tagName', 'A');
    const back = (await link(page).boundingBox())!;
    const intro = (await page.locator('.replay-intro').boundingBox())!;
    expect(back.y + back.height).toBeLessThanOrEqual(intro.y);
    await page.keyboard.press('Tab');
    await expect(link(page)).toBeFocused();
    await link(page).click();
    await expect(page).toHaveURL(`${server.origin}/projects/`);
    expect(page.context().pages().length).toBe(1);
  });

  for (const href of ['javascript:alert(1)', 'data:text/html,x', '//other.example/', 'https://other.example/']) {
    test(`no link for ${href}`, async ({ page, replay }) => {
      const server = await replay({ labels: { intro: 'Read', back: { href, text: 'Back' } } });
      await open(page, server);
      await expect(page.locator('.replay-intro')).toHaveText('Read');
      await expect(page.locator('a')).toHaveCount(0);
    });
  }

  test('the link and the language stay beside the message when frames.json cannot be read', async ({ page, replay }) => {
    const server = await replay({ frames: { version: 2 }, labels: readJson('labels-two.json') });
    await page.goto(`${server.origin}${PREFIX}?lang=fr`);
    await expect(page.getByRole('alert')).toHaveText('frames.json: "version" must be 1');
    await expect(page.getByRole('alert')).toHaveAttribute('lang', 'en');
    await expect(page.locator('#pairsketch-replay > :first-child')).toHaveText('Retour au projet');
    await expect(link(page)).toHaveAttribute('href', `${server.origin}/projets/`);
    await expect(page).toHaveTitle(readJson('labels-two.json').title);
    expect(await htmlLang(page)).toBe('fr');
    await expect(page.getByRole('slider')).toHaveCount(0);
    await expect(rootOf(page)).not.toHaveAttribute('data-frame-count');
  });
});

test.describe('replay page: dark mode', () => {
  const texts: [string, number][] = [
    ['.replay-back', 1],
    ['.replay-intro', 1],
    ['.replay-bar button', 1],
    ['.replay-count', 1],
    ['.reset-zoom-button', 1],
    ['.scroll-back-to-content', 1],
  ];

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`every text of the page is readable in ${colorScheme} mode`, async ({ page, replay }) => {
      await page.emulateMedia({ colorScheme });
      const server = await replay({ labels: readJson('labels-two.json') });
      await open(page, server);
      await dragAway(page);
      await expect(page.locator('.scroll-back-to-content')).toBeVisible();
      for (const [selector, count] of texts) await expectReadable(page, selector, count);
    });

    test(`the problem message is readable in ${colorScheme} mode`, async ({ page, replay }) => {
      await page.emulateMedia({ colorScheme });
      const server = await replay({ frames: { version: 2 } });
      await page.goto(`${server.origin}${PREFIX}`);
      await expect(page.getByRole('alert')).toBeVisible();
      await expectReadable(page, '.replay-problem', 1);
    });
  }

  test('light is as before', async ({ page, replay }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    const server = await replay();
    await open(page, server);
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(page.locator('body')).toHaveCSS('color', 'rgb(27, 27, 31)');
    await expect(page.locator('.replay-bar button')).toHaveCSS('color', 'rgb(59, 59, 209)');
    await expect(page.locator('.replay-count')).toHaveCSS('color', 'rgb(107, 107, 118)');
    await expect(editor(page)).not.toHaveClass(/theme--dark/);
    await expect.poll(() => screenPixel(page, EMPTY_POINT.x, EMPTY_POINT.y)).toEqual([255, 255, 255]);
  });

  test('a change of the setting is followed, on the frame shown', async ({ page, replay }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    const server = await replay();
    await open(page, server);
    await cursor(page).focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    const brightness = async () => Math.max(...(await screenPixel(page, EMPTY_POINT.x, EMPTY_POINT.y)));
    const drawing = () => page.locator('.replay-canvas').screenshot();
    await expect(rootOf(page)).toHaveAttribute('data-element-count', '4');
    await page.waitForTimeout(500);
    const before = await drawing();
    for (const [colorScheme, dark] of [['dark', true], ['light', false]] as const) {
      await page.emulateMedia({ colorScheme });
      if (dark) await expect(editor(page)).toHaveClass(/theme--dark/);
      else await expect(editor(page)).not.toHaveClass(/theme--dark/);
      await expect.poll(brightness).toBe(dark ? 18 : 255);
      await expect(page.locator('body')).toHaveCSS('background-color', dark ? 'rgb(18, 18, 18)' : 'rgb(255, 255, 255)');
      await expect(page.locator('.replay-bar button')).toHaveCSS('background-color', dark ? 'rgb(18, 18, 18)' : 'rgb(255, 255, 255)');
      await expect(page.locator('.replay-bar')).toHaveCSS('border-bottom-color', dark ? 'rgb(58, 58, 66)' : 'rgb(216, 216, 222)');
      await expect(rootOf(page)).toHaveAttribute('data-frame', '3');
      await expect(rootOf(page)).toHaveAttribute('data-element-count', '4');
    }
    await expect.poll(async () => (await drawing()).equals(before), { message: 'the drawing of frame 3 is back as it was' }).toBe(true);
  });

  test('a page opened in dark mode has a dark drawing', async ({ page, replay }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    const server = await replay();
    await open(page, server);
    await expect(editor(page)).toHaveClass(/theme--dark/);
    await expect.poll(() => screenPixel(page, EMPTY_POINT.x, EMPTY_POINT.y)).toEqual([18, 18, 18]);
  });

  test('dark from the first paint: before the script, and before the style sheet', async ({ page, replay }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    const server = await replay();
    await page.route('**/*.js', (route) => route.abort());
    await page.goto(`${server.origin}${PREFIX}`);
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(18, 18, 18)');
    await page.route('**/*.css', (route) => route.abort());
    await page.goto(`${server.origin}${PREFIX}`);
    expect(Math.max(...(await screenPixel(page, 600, 400)))).toBeLessThan(40);
  });
});

test.describe('replay page: buttons', () => {
  for (const viewport of [DESKTOP, PHONE]) {
    const wide = viewport.width === DESKTOP.width;
    test(`only named buttons, and the way back to the drawing, at ${viewport.width} px`, async ({ page, replay }) => {
      await page.setViewportSize(viewport);
      const slow = { ...readJson('frames.json'), intervalMs: 60_000 };
      const server = await replay({ frames: slow, labels: readJson('labels-two.json') });
      await page.goto(`${server.origin}${PREFIX}?lang=fr`);
      await expect(rootOf(page)).toHaveAttribute('data-frame-count', '5');
      await expect(page.locator('canvas.interactive')).toHaveCount(1);
      const zoom = wide ? ['button:Dézoomer', 'button:Réinitialiser le zoom', 'button:Zoomer'] : [];
      const expected = (...more: string[]) => [...zoom, 'link:Retour au projet', 'slider:Image', ...more].sort();

      await expect.poll(() => controls(page), { message: 'stopped' }).toEqual(expected('button:Lire'));
      await expect(page.locator('.main-menu-trigger')).toBeHidden();
      await expect(page.locator('.help-icon')).toBeHidden();
      if (wide) {
        const places = [];
        for (const name of ['zoom-out-button', 'reset-zoom-button', 'zoom-in-button']) {
          const { x, y } = (await page.locator(`.${name}`).boundingBox())!;
          places.push([x, y]);
        }
        expect(places).toEqual([[16, 748], [52, 748], [112, 748]]);
      }
      const focused: string[] = [];
      for (let step = 0; step < 12; step += 1) {
        await page.keyboard.press('Tab');
        focused.push(await page.evaluate(() => document.activeElement?.className ?? ''));
      }
      expect(focused.filter((name) => /main-menu-trigger|help-icon/.test(String(name)))).toEqual([]);

      await page.locator('.replay-bar button').click();
      await expect.poll(() => controls(page), { message: 'playing' }).toEqual(expected('button:Mettre en pause'));

      await dragAway(page);
      const way = page.getByRole('button', { name: 'Revenir au contenu', exact: true });
      await expect(way).toBeVisible();
      await expect
        .poll(() => controls(page), { message: 'dragged' })
        .toEqual(expected('button:Mettre en pause', 'button:Revenir au contenu'));
      await way.click();
      await expect(way).toHaveCount(0);
    });
  }

  test('at 390 px the bar of the menu button leaves no look and takes no pointer', async ({ page, replay }) => {
    await page.setViewportSize(PHONE);
    const server = await replay();
    await open(page, server);
    const bar = page.locator('.App-bottom-bar > .Island');
    await expect(bar).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(bar).toHaveCSS('box-shadow', 'none');
    const box = (await bar.boundingBox())!;
    const under = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, {
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
    });
    expect(under).toBe('CANVAS');
  });
});

test.describe('replay page: without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  for (const viewport of [DESKTOP, PHONE]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`both sentences are inside the first screen at ${viewport.width} px, ${colorScheme}`, async ({ page, replay }) => {
        await page.setViewportSize(viewport);
        await page.emulateMedia({ colorScheme });
        const server = await replay();
        await page.goto(`${server.origin}${PREFIX}`);
        for (const [lang, sentence] of Object.entries(SENTENCES)) {
          const paragraph = page.locator(`noscript p[lang="${lang}"]`);
          await expect(paragraph).toHaveText(sentence);
          const box = (await paragraph.boundingBox())!;
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.y).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
          expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
        }
        const size = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight]);
        expect(size, 'nothing to scroll to').toEqual([viewport.width, viewport.height]);
        await expectReadable(page, '.replay-noscript', 2);
      });
    }
  }
});

test.describe('replay page: with JavaScript', () => {
  test('the sentences are not shown', async ({ page, replay }) => {
    const server = await replay();
    await open(page, server);
    for (const sentence of Object.values(SENTENCES)) await expect(page.getByText(sentence)).not.toBeVisible();
    expect(await page.evaluate(() => document.body.innerText)).not.toContain('JavaScript');
  });
});

test.describe('replay page: phone width', () => {
  const long = 'x'.repeat(200);
  for (const [name, labels] of [
    ['ordinary', readJson('labels-two.json')],
    ['long unbroken', { intro: long, back: { href: '/', text: long } }],
  ] as const) {
    test(`no sideways scroll at 390 px with ${name} link back and intro`, async ({ page, replay }) => {
      await page.setViewportSize(PHONE);
      const server = await replay({ labels });
      await open(page, server);
      await expect(link(page)).toBeVisible();
      await expect(page.locator('.replay-intro')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    });
  }
});

// ---------------------------------------------------------------------------
// Static contract of the build output (no browser)
// ---------------------------------------------------------------------------

function filesUnder(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...filesUnder(path));
    else found.push(path);
  }
  return found.sort();
}

/** Accepts a relative reference, a `data:` URI or a bare fragment; refuses everything absolute. */
function absoluteReference(value: string): boolean {
  const reference = value.trim();
  if (reference === '' || reference.startsWith('#') || /^data:/i.test(reference)) return false;
  return reference.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(reference);
}

function cssReferences(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/url\(\s*(["']?)([^"')]*)\1\s*\)/gi)) found.push(match[2]);
  for (const match of text.matchAll(/@import\s+(?:url\(\s*)?["']([^"']+)["']/gi)) found.push(match[1]);
  return found;
}

test.describe('replay build output', () => {
  test('R7 index.html and the stylesheets hold only relative references; no source map anywhere', async () => {
    requireBuild();
    const index = readFileSync(join(REPLAY_DIR, 'index.html'), 'utf8');
    const attributes = [...index.matchAll(/\s(?:src|href|action|poster|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map(
      (match) => match[1] ?? match[2],
    );
    expect(attributes.length, 'index.html references no script or stylesheet: the judge is blind').toBeGreaterThan(0);
    const absolute = attributes.filter(absoluteReference);
    expect(absolute, 'index.html holds absolute URLs (the page lives under a sub-path)').toEqual([]);
    expect(cssReferences(index).filter(absoluteReference), 'inline CSS of index.html holds absolute URLs').toEqual([]);

    const all = filesUnder(REPLAY_DIR);
    const stylesheets = all.filter((file) => file.endsWith('.css'));
    expect(stylesheets.length, 'the build emitted no stylesheet: the judge is blind').toBeGreaterThan(0);
    for (const file of stylesheets) {
      const found = cssReferences(readFileSync(file, 'utf8')).filter(absoluteReference);
      expect(found, `${relative(REPLAY_DIR, file)} holds absolute url()/@import`).toEqual([]);
    }

    expect(
      all.filter((file) => file.endsWith('.map')).map((file) => relative(REPLAY_DIR, file)),
      'dist/replay must hold no source map file',
    ).toEqual([]);
    const textual = all.filter((file) => /\.(html|js|mjs|css|json|md)$/.test(file));
    const mapped = textual.filter((file) => readFileSync(file, 'utf8').includes('sourceMappingURL'));
    expect(
      mapped.map((file) => relative(REPLAY_DIR, file)),
      'sourceMappingURL found in the build output',
    ).toEqual([]);
    const leaking = textual.filter((file) => /\/home\/|\/Users\/|[A-Z]:\\\\Users/.test(readFileSync(file, 'utf8')));
    expect(
      leaking.map((file) => relative(REPLAY_DIR, file)),
      'a build machine path leaked into dist/replay',
    ).toEqual([]);
  });

  test('R7b layout: index.html, assets, fonts/Excalifont only, third-party licences', () => {
    requireBuild();
    expect(existsSync(join(REPLAY_DIR, 'assets')), 'dist/replay/assets is missing').toBe(true);
    expect(
      existsSync(join(REPLAY_DIR, 'THIRD_PARTY_LICENSES.md')),
      'dist/replay/THIRD_PARTY_LICENSES.md is missing',
    ).toBe(true);
    const families = existsSync(join(REPLAY_DIR, 'fonts')) ? readdirSync(join(REPLAY_DIR, 'fonts')).sort() : [];
    expect(families, 'only the families the replay really uses may be embedded').toEqual(['Excalifont']);
    const faces = readdirSync(join(REPLAY_DIR, 'fonts', 'Excalifont')).filter((file) => file.endsWith('.woff2'));
    expect(faces.length, 'no Excalifont .woff2 file in dist/replay/fonts/Excalifont/').toBeGreaterThan(0);
  });
});

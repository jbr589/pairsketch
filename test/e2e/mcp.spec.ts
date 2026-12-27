// An agent sees a board: the real `pairsketch mcp`, spoken to by the official client, `serve`, and
// a real tab. The picture is judged on its pixels, found through the position that goes with it.

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import {
  BoardFile, canonical, CLI, decodePng, drawRectangle, type Elem, expect, expectElementCount, focusCanvas, imageElement, openBoard, putImage,
  rectangle, rootOf, sleep, test as base, textElement, waitFor, waitForStableFile, type Pixels, type Server,
} from './helpers';
import { BLUE, GREEN, noisePng, png, RED } from '../fixtures/unit/pictures.mjs';

type Look = { slug?: string; around?: string[] };
interface Seen extends Pixels {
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

const test = base.extend<{ call: (name: string, input: Elem) => Promise<any>; look: (input?: Look) => Promise<Seen>; refused: (input?: Look) => Promise<string> }>({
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
const openShown = async (page: Page, server: Server, slug: string) => {
  const root = await openBoard(page, server, slug);
  await expect(root).not.toHaveAttribute('data-scene-revision', '0');
  return root;
};

const WHITE = [255, 255, 255];
const isColour = (pixel: number[], colour: readonly number[], tolerance = 2) => colour.every((value, channel) => Math.abs(pixel[channel] - value) <= tolerance);
const expectColour = (pixel: number[], colour: readonly number[], what: string) =>
  expect(isColour(pixel, colour), `${what}: ${pixel} instead of ${colour}`).toBe(true);
const hex = (colour: readonly number[]) => `#${colour.map((value) => value.toString(16).padStart(2, '0')).join('')}`;
/** A shape filled with one colour, its edge included. */
const block = (id: string, slot: number, x: number, y: number, colour: readonly number[], extra: Elem = {}) =>
  rectangle(id, slot, x, y, { backgroundColor: hex(colour), strokeColor: hex(colour), roughness: 0, roundness: null, ...extra });
const frame = (id: string, slot: number, x: number, y: number, extra: Elem = {}) =>
  rectangle(id, slot, x, y, { type: 'frame', name: 'Login flow', width: 300, height: 200, roundness: null, strokeColor: '#bbbbbb', roughness: 0, ...extra });

/** Everything a look must leave as it was. */
const pageState = async (page: Page) => {
  const root = rootOf(page);
  const attributes = await Promise.all(['data-element-count', 'data-viewport', 'data-scene-revision', 'data-locked'].map((name) => root.getAttribute(name)));
  const drawn = await page.evaluate(() => ['canvas.static', 'canvas.interactive'].map((name) => (document.querySelector(name) as HTMLCanvasElement).toDataURL()));
  return { attributes, drawn };
};

test.describe('D4 the picture', () => {
  test('the whole board: each colour where the text says, a hand-drawn edge, a text in its font, the background of the board', async ({ page, dir, launch, look }) => {
    const board = new BoardFile(dir, 'alpha');
    const elements = [
      block('red', 0, 100, 200, RED),
      block('blue', 1, -300, -120, BLUE),
      rectangle('rough', 2, 100, 0, { width: 300, height: 120, roughness: 2, strokeWidth: 1, roundness: null }),
      textElement('note', 3, -300, 100, 'MMMM', { width: 80 }),
      textElement('mono', 4, -300, 200, 'MMMM', { width: 80, fontFamily: 3 }),
    ];
    board.writeBytes(canonical(elements, { viewBackgroundColor: '#fff9db' }));
    await openShown(page, await launch(), 'alpha');
    const seen = await look();
    expect([seen.scale, seen.left, seen.top, seen.width, seen.height]).toEqual([2, -340, -160, 1560, 940]);
    expectColour(seen.on(170, 235), RED, 'the middle of the red block');
    expectColour(seen.on(-230, -85), BLUE, 'the middle of the blue block');
    for (const [x, y] of [[104, 204], [236, 266]]) expectColour(seen.on(x, y), RED, 'a corner of the red block');
    for (const [x, y] of [[96, 196], [244, 274], [-335, -155], [0, 0]]) expectColour(seen.on(x, y), [255, 249, 219], 'beside the blocks');
    // To the pixel: the stroke goes one unit past the shape.
    for (const [inside, beside] of [[[99.5, 235], [98.5, 235]], [[240.5, 235], [241.5, 235]], [[170, 199.5], [170, 198.5]], [[170, 270.5], [170, 271.5]]]) {
      expectColour(seen.on(inside[0], inside[1]), RED, `the edge of the red block at ${inside}`);
      expectColour(seen.on(beside[0], beside[1]), [255, 249, 219], `past the edge of the red block at ${beside}`);
    }
    // A straight line would cross each row at the same place.
    const edge = Array.from({ length: 60 }, (_, n) => seen.along([90, 20 + n], [110, 20 + n]).findIndex((pixel) => pixel[0] < 160));
    expect(new Set(edge.filter((at) => at >= 0)).size, `the left edge is not a straight line: ${edge}`).toBeGreaterThan(2);
    const ink = (y: number) => Array.from({ length: 25 }, (_, n) => seen.along([-300, y + n], [-215, y + n]).map((pixel) => (pixel[0] < 128 ? '#' : '.')).join('')).join('\n');
    expect(ink(100)).toContain('#');
    expect(ink(200)).toContain('#');
    expect(ink(100), 'two fonts do not draw the same letters').not.toBe(ink(200));
  });

  test('around some elements: these, a margin, and what else is in that rectangle; the rest is left out', async ({ page, dir, launch, look }) => {
    const board = new BoardFile(dir, 'alpha');
    board.seed([block('red', 0, 0, 0, RED), block('blue', 1, 160, 0, BLUE), block('green', 2, 3000, 2000, GREEN), block('far', 3, -9000, -9000, RED)]);
    await openShown(page, await launch(), 'alpha');
    const one = await look({ around: ['red'] });
    expect([one.scale, one.left, one.top, one.width, one.height]).toEqual([2, -40, -40, 440, 300]);
    expectColour(one.on(70, 35), RED, 'the element that was asked for');
    expectColour(one.on(170, 35), BLUE, 'its neighbour, up to the edge of the picture');
    expectColour(one.on(150, 35), WHITE, 'between them');
    const two = await look({ around: ['green', 'blue'] });
    expect([two.left, two.top]).toEqual([120, -40]);
    expect(two.width).toBe(1568);
    expectColour(two.on(3070, 2035), GREEN, 'the far element');
    expectColour(two.on(230, 35), BLUE, 'the near element');
  });

  test('a board far larger than a canvas can be: whole, and any part of it at full scale, a long labelled arrow included', async ({ page, dir, launch, look }) => {
    const board = new BoardFile(dir, 'alpha');
    board.seed([
      block('red', 0, 0, 0, RED, { width: 3000, height: 3000 }),
      block('end', 1, 60_000, 30_000, BLUE, { width: 3000, height: 3000 }),
      rectangle('arrow', 2, 3000, 1500, { type: 'arrow', width: 57_000, height: 0, strokeWidth: 4, roughness: 0, roundness: null, points: [[0, 0], [57_000, 0]], startBinding: null, endBinding: null, startArrowhead: null, endArrowhead: null, boundElements: [{ id: 'label', type: 'text' }] }),
      textElement('label', 3, 31_460, 1487, 'label', { containerId: 'arrow', width: 80, textAlign: 'center', verticalAlign: 'middle' }),
      block('small', 4, 59_000, 29_000, GREEN),
    ]);
    await openShown(page, await launch(), 'alpha');
    const whole = await look();
    expect(whole.width).toBe(1568);
    expectColour(whole.on(1500, 1500), RED, 'one end of the board');
    expectColour(whole.on(61_500, 31_500), BLUE, 'the other end');
    const part = await look({ around: ['small'] });
    expect([part.scale, part.left, part.top]).toEqual([2, 58_960, 28_960]);
    expectColour(part.on(59_070, 29_035), GREEN, 'the small block');
    expectColour(part.on(58_970, 29_035), WHITE, 'beside it');
    const label = await look({ around: ['label'] });
    const inked = label.along([31_425, 1480], [31_425, 1520]).filter((pixel) => pixel[0] < 200);
    expect(inked.length, 'the arrow, beside its label').toBeGreaterThan(2);
  });

  test('a picture too heavy is made again, smaller, and the position is still right', async ({ page, dir, launch, look }) => {
    const board = new BoardFile(dir, 'alpha');
    putImage(board, 'noise.png', noisePng(1100, 1100));
    board.seed([{ ...imageElement('noise', 0, 0, 0, 'noise.png'), width: 640, height: 640 }, block('red', 1, 700, 0, RED, { width: 60, height: 60 })]);
    await openShown(page, await launch(), 'alpha');
    const seen = await look();
    expect(seen.scale).toBeLessThan(1568 / 840);
    expect(seen.bytes, 'not smaller than it has to be').toBeGreaterThan(1024 * 1024);
    expect([seen.left, seen.top]).toEqual([-40, -40]);
    expectColour(seen.on(730, 30), RED, 'the red block');
    expectColour(seen.on(670, 30), WHITE, 'between the two');
    expect(new Set(seen.along([10, 300], [600, 300]).map(String)).size, 'the pasted picture is there').toBeGreaterThan(200);
  });

  test('a frame: its outline, its name, and what is in it cut at its edge, whole and around, at the right place', async ({ page, dir, launch, look }) => {
    const board = new BoardFile(dir, 'alpha');
    board.seed([
      block('inside', 0, 200, 80, RED, { width: 700, height: 60, frameId: 'frame' }),
      block('away', 1, 500, 300, BLUE, { frameId: 'frame' }),
      frame('frame', 2, 0, 0),
      block('free', 3, 700, 0, GREEN),
    ]);
    await openShown(page, await launch(), 'alpha');
    for (const input of [{}, { around: ['frame'] }, { around: ['inside'] }]) {
      const what = JSON.stringify(input);
      const seen = await look(input);
      expect(seen.scale, what).toBeGreaterThan(1.5);
      if (seen.left <= 0) {
        expect([seen.left, seen.top], what).toEqual([-40, -40]);
        expect(seen.along([-6, 60], [6, 60]).some((pixel) => pixel[0] < 220), `${what}: the outline`).toBe(true);
        const name = Array.from({ length: 16 }, (_, n) => seen.along([0, -20 + n], [80, -20 + n]).filter((pixel) => pixel[0] < 200).length);
        expect(name.reduce((sum, count) => sum + count, 0), `${what}: the name`).toBeGreaterThan(50);
      }
      expectColour(seen.on(250, 110), RED, `${what}: in the frame`);
      expectColour(seen.on(294, 110), RED, `${what}: in the frame, near its edge`);
      expectColour(seen.on(306, 110), WHITE, `${what}: past its edge`);
      expectColour(seen.on(195, 110), WHITE, `${what}: beside the block`);
    }
    const whole = await look();
    expectColour(whole.on(570, 335), BLUE, 'the editor shows what is all outside its frame');
    expectColour(whole.on(770, 35), GREEN, 'the free block');
    expect(whole.scale, 'what is cut does not widen the picture').toBeCloseTo(1568 / (840 + 2 * 40), 4);
  });

  test('an image whose picture is not there yet is named after a wait of 5 seconds; once it is there, it is shown', async ({ page, dir, launch, look }) => {
    const board = new BoardFile(dir, 'alpha');
    board.seed([imageElement('shot', 0, 0, 0, 'shot.png'), block('blue', 1, 200, 0, BLUE), imageElement('far', 2, 5000, 0, 'far.png')]);
    await openShown(page, await launch(), 'alpha');
    const start = performance.now();
    const before = await look({ around: ['shot', 'blue'] });
    const took = performance.now() - start;
    expect(took).toBeGreaterThan(4900);
    expect(took).toBeLessThan(9000);
    expect(before.text).toContain('Images drawn without their picture, which is not there yet: "shot" (fileId "shot.png").');
    expectColour(before.on(270, 35), BLUE, 'the rest of the board');
    const looking = look({ around: ['shot', 'blue'] });
    await sleep(700);
    putImage(board, 'shot.png', png(60, 60, RED));
    const there = performance.now();
    const after = await looking;
    expect(performance.now() - there, 'it is drawn as soon as it is there').toBeLessThan(1200);
    expect(after.text).not.toContain('Images drawn');
    expectColour(after.on(30, 30), RED, 'the picture that came during the wait');
    expect((await look({ around: ['blue'] })).text, 'an image out of the picture is not waited for').not.toContain('Images drawn');
  });

  test('the light theme, whatever the tab shows, and white under a background that is transparent', async ({ page, dir, launch, look }) => {
    const board = new BoardFile(dir, 'alpha');
    board.writeBytes(canonical([block('red', 0, 0, 0, RED)], { viewBackgroundColor: 'transparent' }));
    await openShown(page, await launch(), 'alpha');
    await expectElementCount(rootOf(page), 1);
    await focusCanvas(page);
    await page.keyboard.press('Alt+Shift+D');
    await expect(page.locator('.excalidraw.theme--dark').first()).toBeVisible();
    const seen = await look();
    expectColour(seen.on(70, 35), RED, 'the colour of the file');
    expect(seen.on(-20, -20)).toEqual([...WHITE, 255]);
  });
});

test.describe('D5 what was just drawn', () => {
  test('a change of the file, by hand and with `pairsketch add`, is in the next picture, when nothing watches the file', async ({ page, dir, launch, look }) => {
    const board = new BoardFile(dir, 'alpha');
    board.seed([block('red', 0, 0, 0, RED)]);
    await openShown(page, await launch(['--no-watch', '--poll-interval', '60000']), 'alpha');
    await look();
    board.edit((elements) => [...elements, block('blue', 1, 200, 0, BLUE)]);
    const written = board.fingerprint();
    const seen = await look();
    expectColour(seen.on(270, 35), BLUE, 'the element written by hand');
    expect(board.fingerprint(), 'looking writes nothing').toEqual(written);
    board.edit((elements) => elements.map((element) => (element.id === 'blue' ? { ...element, backgroundColor: hex(GREEN), strokeColor: hex(GREEN) } : element)));
    expectColour((await look({ around: ['blue'] })).on(270, 35), GREEN, 'the colour changed by hand');
    execFileSync(process.execPath, [CLI, 'add', 'alpha', '--dir', dir, 'rect', '--id', 'box-new', '--x', '400', '--y', '0', '--width', '100', '--height', '60']);
    const added = board.fingerprint();
    const after = await look({ around: ['box-new'] });
    expect([after.left, after.top]).toEqual([360, -40]);
    expect(after.along([395, 30], [405, 30]).some((pixel) => pixel[0] < 128), 'the edge of the new shape').toBe(true);
    expect(board.fingerprint()).toEqual(added);
  });

  test('the background too, which the page shows only at its next render, however late that is', async ({ page, dir, launch, look }) => {
    // React asks for its renders through a message channel.
    await page.addInitScript(() => {
      const { postMessage } = MessagePort.prototype;
      MessagePort.prototype.postMessage = function late(this: MessagePort, ...given: any[]) {
        setTimeout(() => (postMessage as any).apply(this, given), 100);
      };
    });
    const board = new BoardFile(dir, 'alpha');
    const elements = [block('red', 0, 0, 0, RED)];
    board.seed(elements);
    await openShown(page, await launch(['--no-watch', '--poll-interval', '60000']), 'alpha');
    for (const colour of [[255, 249, 219], [200, 240, 250]]) {
      board.writeBytes(canonical(elements, { viewBackgroundColor: hex(colour) }));
      expectColour((await look()).on(-20, -20), colour, 'the background that was just written');
    }
  });

  test('looking changes neither the drawing, the view, the selection nor the undo history of the page', async ({ page, dir, launch, look }) => {
    const board = new BoardFile(dir, 'alpha');
    board.seed([block('red', 0, 0, 0, RED), frame('frame', 1, 300, 0)]);
    const root = await openShown(page, await launch(), 'alpha');
    await expectElementCount(root, 2);
    await drawRectangle(page, [500, 400], [620, 480]);
    await waitFor('the shape in the file', () => board.load().elements.length === 3);
    await waitForStableFile(board, 600);
    await page.mouse.wheel(30, 60);
    await sleep(300);
    const drawn = () => board.load().elements.find((element) => !['red', 'frame'].includes(element.id)) as Elem;
    const [file, state] = [board.fingerprint(), await pageState(page)];
    expect(state.attributes[1], 'the view was moved').not.toBe('0.00,0.00,1.00');
    await look();
    await look({ around: ['frame'] });
    expect(await pageState(page), 'the drawing, the selection around the shape, and the view').toEqual(state);
    await waitForStableFile(board, 600);
    expect(board.fingerprint()).toEqual(file);
    await page.keyboard.press('Control+z');
    await expectElementCount(root, 2);
    await look();
    await page.keyboard.press('Control+Shift+z');
    await expectElementCount(root, 3);
    await look();
    await page.keyboard.press('Control+z');
    await expectElementCount(root, 2);
    await page.keyboard.press('Control+Shift+z');
    await expectElementCount(root, 3);
    await waitForStableFile(board, 600);
    await look();
    // The redo brought the shape back selected: it is what the arrow key moves.
    const { x } = drawn();
    await page.keyboard.press('ArrowRight');
    await waitFor('the selected shape moved', () => drawn().x > x);
  });
});

test.describe('D6 when it cannot see', () => {
  test('each case has its own sentence, and none has the token', async ({ page, dir, launch, refused, look }) => {
    test.setTimeout(120_000);
    const board = new BoardFile(dir, 'alpha');
    board.seed([block('red', 0, 0, 0, RED)]);
    new BoardFile(dir, 'empty').seed([]);
    const said: string[] = [];
    const expectRefusal = async (start: string, input?: Look) => {
      const text = await refused(input);
      expect(text.startsWith(start), text).toBe(true);
      said.push(text);
    };
    await expectRefusal('No `pairsketch serve` can be reached for this directory: ');
    const server = await launch();
    await page.goto(server.url);
    await expect(page.getByRole('link', { name: 'alpha' })).toBeVisible();
    await expectRefusal('No tab has the board "alpha" open: ask the human to open the address that `pairsketch serve` printed, then this board ');
    await openShown(page, server, 'empty');
    await expectRefusal('The board "empty" is empty: ', { slug: 'empty' });
    await openShown(page, server, 'alpha');
    await expectRefusal('The board "alpha" has no live element "nope": ', { around: ['red', 'nope'] });
    await look();

    // A tab that is asked and never answers.
    await page.route('**/api/views/**', () => {});
    const start = performance.now();
    await expectRefusal('No tab answered within 15 seconds: ask the human to bring the tab of the board "alpha" to the front');
    expect(performance.now() - start).toBeGreaterThan(14_900);
    expect(performance.now() - start).toBeLessThan(18_000);
    // One that says that it cannot.
    await page.unroute('**/api/views/**');
    await page.route('**/api/views/**', (route) => route.abort());
    await expectRefusal('The tab of the board "alpha" could not draw it: ');
    await page.unroute('**/api/views/**');
    await page.route('**/api/views/**', (route) => route.fulfill({ status: 500 }));
    await expectRefusal('The tab of the board "alpha" could not draw it: ');
    await page.unroute('**/api/views/**');
    await look();

    writeFileSync(board.path, '{"type":');
    await expectRefusal('The file of the board "alpha" is not a valid scene: ');
    rmSync(board.path);
    await expectRefusal('There is no board "alpha" in this directory: ');
    board.seed([block('red', 0, 0, 0, RED)]);
    await look();
    await page.goto('about:blank');
    await expectRefusal('No tab has the board "alpha" open: ');
    await server.stop();
    await expectRefusal('No `pairsketch serve` can be reached for this directory: ');
    expect((server.token as string).length).toBe(43);
    for (const text of said) expect(text).not.toContain(server.token);
  });

  test('with several tabs, one that cannot and one that hangs do not keep the good answer of the third', async ({ page, context, dir, launch, look }) => {
    const board = new BoardFile(dir, 'alpha');
    board.seed([block('red', 0, 0, 0, RED)]);
    const server = await launch();
    const [hung, broken] = [await context.newPage(), await context.newPage()];
    await hung.route('**/api/views/**', () => {});
    await broken.route('**/api/views/**', (route) => route.abort());
    for (const tab of [hung, broken, page]) await openShown(tab, server, 'alpha');
    const start = performance.now();
    expectColour((await look()).on(70, 35), RED, 'the red block');
    expect(performance.now() - start).toBeLessThan(5000);
  });
});

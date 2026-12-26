// The images of a board: real files in a folder beside it. Every claim that an image is shown is
// judged on the pixels of the canvas, every claim about the files on the disk.

import { execFileSync } from 'node:child_process';
import {
  chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import {
  BLUE, brokenPng, fileEntry, gif, GREEN, JPEG, noisePng, png, pngOfSize, RED, SVG, turnedJpeg, WEBP,
} from '../fixtures/unit/pictures.mjs';
import { generateKeyBetween } from '../../src/scene/index.mjs';
import {
  BoardFile,
  canonical,
  chooseImage,
  CLI,
  clickCanvas,
  colourAtCentre,
  drawRectangle,
  expect,
  expectElementCount,
  expectShown,
  give,
  type Given,
  imageElement,
  imageNames,
  imagesFolder,
  liveImagesOf,
  openBoard,
  pixelsOf,
  putImage,
  readImageFile,
  rectangle,
  rootOf,
  type Server,
  sha256,
  sleep,
  startServer,
  test,
  waitFor,
  waitForStableFile,
  withoutFilePicker,
} from './helpers';

const file = (bytes: Buffer, type = 'image/png', name = 'image.png'): Given => ({ name, type, bytes });
const PICTURE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}\.(png|jpg|jpeg|webp|gif)$/;
const notice = (page: Page) => page.getByRole('alert');
const unsaved = (page: Page) => page.getByRole('status').filter({ hasText: /not saved yet/ });
const link = (page: Page) => page.getByRole('status').last();
const near = (colour: number[], wanted: readonly number[]) => colour.every((value, i) => Math.abs(value - wanted[i]) <= 12);

/** An image element of the size of its picture, or of the given one. */
const image = (id: string, slot: number, x: number, y: number, fileId: string, width = 60, height = 60) => ({
  ...imageElement(id, slot, x, y, fileId), width, height,
});

/** True when `key` appears as an object key anywhere in the JSON value. */
function hasKey(value: unknown, key: string): boolean {
  if (Array.isArray(value)) return value.some((item) => hasKey(item, key));
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).some(([name, inner]) => name === key || hasKey(inner, key));
  }
  return false;
}

/** The three ways to add a picture, each up to the element on the board. */
const WAYS: Record<string, (page: Page, given: Given) => Promise<void>> = {
  paste: (page, given) => give(page, 'paste', { files: [given] }),
  drop: (page, given) => give(page, 'drop', { files: [given] }),
  'the image tool': async (page, given) => {
    await chooseImage(page, given);
    await expect.poll(() => rootOf(page).getAttribute('data-element-count')).not.toBe('1');
    await clickCanvas(page, [600, 350]);
  },
};

test.beforeEach(async ({ page }) => withoutFilePicker(page));

// ---------------------------------------------------------------------------
// D1: adding on the page
// ---------------------------------------------------------------------------

for (const [way, add] of Object.entries(WAYS)) {
  test(`D1 ${way}: a PNG is shown, its file is in the folder before the drawing names it, files stays as it was`, async ({ page, dir, launch }) => {
    const board = new BoardFile(dir, 'board-add');
    const files = { 'old-picture': fileEntry('old-picture', 'image/png', png(4, 4, BLUE)) };
    board.seed([rectangle('box-api', 0, 60, 80)], files);
    const server = await launch();
    /** For each update that carries an image: its name, and the names on the disk at that moment. */
    const sent: Array<{ fileId: string; status: string; onDisk: string[] | null }> = [];
    page.on('websocket', (socket) => socket.on('framesent', ({ payload }) => {
      const message = JSON.parse(String(payload));
      for (const element of message.elements ?? []) {
        if (element.type === 'image') sent.push({ fileId: element.fileId, status: element.status, onDisk: imageNames(board) });
      }
    }));
    const root = await openBoard(page, server, 'board-add');
    await expectElementCount(root, 1);
    expect(imageNames(board), 'no folder before the first image').toBeNull();

    await add(page, file(png(60, 40, RED)));
    await expectShown(page, RED, 60 * 40 * 0.9);
    await waitFor('the image reaches the file', () => liveImagesOf(board).length === 1);
    const [written] = liveImagesOf(board);
    expect(written.status).toBe('saved');
    expect(written.width / written.height, 'the image has the shape of its picture').toBeCloseTo(1.5, 2);
    expect(written.fileId).toMatch(PICTURE_NAME);
    expect(imageNames(board)).toEqual([written.fileId]);
    expect(written.fileId, 'the name comes from the stored bytes').toBe(`${sha256(readImageFile(board, written.fileId)).slice(0, 24)}.png`);
    expect(board.load().files).toEqual(files);
    expect(sent.length).toBeGreaterThan(0);
    for (const { fileId, status, onDisk } of sent) {
      expect(status).toBe('saved');
      expect(onDisk, 'the picture is on the disk before the drawing names it').toContain(fileId);
    }
    await expect(unsaved(page)).toHaveCount(0);
  });
}

test('D1 a picture of the clipboard is added by the Paste of the context menu', async ({ page, context, dir, launch }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const board = new BoardFile(dir, 'board-menu');
  board.seed([]);
  await expectElementCount(await openBoard(page, await launch(), 'board-menu'), 0);
  await page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })]);
  }, png(60, 40, RED).toString('base64'));
  await page.locator('canvas.interactive').click({ button: 'right', position: { x: 600, y: 350 } });
  await page.locator('.context-menu').getByText('Paste', { exact: true }).click();
  await expectShown(page, RED, 60 * 40 * 0.9);
  await waitFor('the image reaches the file', () => liveImagesOf(board).length === 1);
  const [{ fileId }] = liveImagesOf(board);
  expect(fileId).toBe(`${sha256(readImageFile(board, fileId)).slice(0, 24)}.png`);
});

test('D1 the same picture twice makes one file, two pictures of the same name make two', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-names');
  board.seed([]);
  const root = await openBoard(page, await launch(), 'board-names');
  await expectElementCount(root, 0);
  await give(page, 'paste', { files: [file(png(60, 40, RED))], at: [200, 200] });
  await waitFor('the first image', () => liveImagesOf(board).length === 1);
  await give(page, 'drop', { files: [file(png(60, 40, RED), 'image/png', 'other-name.png')], at: [400, 200] });
  await waitFor('the second image', () => liveImagesOf(board).length === 2);
  expect(imageNames(board), 'one file for the same picture').toHaveLength(1);
  await give(page, 'paste', { files: [file(png(60, 40, BLUE))], at: [600, 200] });
  await waitFor('the third image', () => liveImagesOf(board).length === 3);
  expect(imageNames(board), 'another picture, also called image.png').toHaveLength(2);
  expect(new Set(liveImagesOf(board).map(({ fileId }) => fileId))).toEqual(new Set(imageNames(board)));
  await expectShown(page, RED, 2 * 60 * 40 * 0.9);
  await expectShown(page, BLUE, 60 * 40 * 0.9);
});

for (const [kind, type, bytes, extension, colour] of [
  ['JPEG', 'image/jpeg', JPEG, 'jpg', BLUE],
  ['WebP', 'image/webp', WEBP, 'webp', BLUE],
  ['GIF', 'image/gif', gif(48, 32, [RED, BLUE]), 'png', RED],
] as const) {
  test(`D1 a ${kind} is added as .${extension}, its first picture shown`, async ({ page, dir, launch }) => {
    const board = new BoardFile(dir, 'board-types');
    board.seed([]);
    await expectElementCount(await openBoard(page, await launch(), 'board-types'), 0);
    await give(page, 'paste', { files: [file(bytes, type, `picture.${type.slice(6)}`)] });
    await expectShown(page, colour, 600);
    await waitFor('the image', () => liveImagesOf(board).length === 1);
    const [{ fileId }] = liveImagesOf(board);
    expect(fileId.split('.')[1]).toBe(extension);
    const signature = { jpg: 'ffd8ff', webp: '52494646', png: '89504e47' }[extension];
    expect(readImageFile(board, fileId).toString('hex'), 'the bytes are what the extension says').toMatch(new RegExp(`^${signature}`));
  });
}

test('D1 a JPEG turned by its orientation tag is added as it is seen', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-turned');
  board.seed([]);
  await expectElementCount(await openBoard(page, await launch(), 'board-turned'), 0);
  await give(page, 'drop', { files: [file(turnedJpeg(JPEG, 6), 'image/jpeg', 'photo.jpg')] });
  await waitFor('the image', () => liveImagesOf(board).length === 1);
  const [{ width, height }] = liveImagesOf(board);
  expect(width / height).toBeCloseTo(32 / 48, 2);
});

test('D1 several files at once: the first is added and the page says so', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-several');
  board.seed([]);
  await expectElementCount(await openBoard(page, await launch(), 'board-several'), 0);
  await give(page, 'drop', { files: [file(png(60, 40, RED)), file(png(60, 40, BLUE))] });
  await expect(notice(page)).toContainText('Only the first of the 2 files was added');
  await waitFor('the image', () => liveImagesOf(board).length === 1);
  await expectShown(page, RED);
  expect(await pixelsOf(page, BLUE)).toBe(0);
});

// ---------------------------------------------------------------------------
// D2: showing
// ---------------------------------------------------------------------------

test('D2 images are shown on opening, in a second tab, after a reload and when an agent adds one; the server sends no files', async ({
  page, context, dir, launch,
}) => {
  const board = new BoardFile(dir, 'board-show');
  putImage(board, 'login-screen.png', png(60, 60, RED));
  board.seed([image('shot', 0, 60, 80, 'login-screen.png')]);
  const received: string[] = [];
  page.on('websocket', (socket) => socket.on('framereceived', ({ payload }) => received.push(String(payload))));
  const server = await launch();
  await openBoard(page, server, 'board-show');
  await expectShown(page, RED, 3000);

  const second = await context.newPage();
  await openBoard(second, server, 'board-show');
  await expectShown(second, RED, 3000);

  await page.reload();
  await expectShown(page, RED, 3000);

  // What one tab adds is shown in the other.
  await give(page, 'paste', { files: [file(png(60, 40, GREEN))] });
  for (const tab of [page, second]) await expectShown(tab, GREEN, 60 * 40 * 0.9);

  putImage(board, 'agent_shot.webp', WEBP);
  board.edit((elements) => [...elements, image('agent-shot', 1, 200, 80, 'agent_shot.webp', 48, 32)]);
  for (const tab of [page, second]) await expectShown(tab, BLUE, 600);
  const scenes = received.map((payload) => JSON.parse(payload)).filter(({ type }) => type === 'scene');
  expect(scenes.length).toBeGreaterThan(1);
  expect(scenes.filter((scene) => hasKey(scene, 'files')), 'no scene message carries files').toEqual([]);
});

test('D2 a picture that arrives after its element, first cut in the middle of its pixels, is shown once it is whole', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-late');
  const red = png(300, 300, (x: number, y: number) => ((x * y) % 7 === 0 ? BLUE : RED));
  // Chrome also decodes a GIF that is cut after its first picture.
  const moving = gif(120, 120, [GREEN, BLUE]);
  board.seed([image('late', 0, 60, 80, 'late.png', 300, 300), image('moving', 1, 400, 80, 'moving.gif', 120, 120)]);
  const asked: number[] = [];
  page.on('response', async (response) => {
    if (response.url().endsWith('/images/late.png')) asked.push(response.status());
  });
  await openBoard(page, await launch(), 'board-late');
  await waitFor('the page asks for the picture', () => asked.includes(404));

  putImage(board, 'moving.gif', moving.subarray(0, Math.floor(moving.length * 0.7)));
  putImage(board, 'late.png', red.subarray(0, Math.floor(red.length / 2)));
  await waitFor('the page reads the picture while it is cut', () => asked.includes(200), 12_000);
  await sleep(1_000);
  expect(await pixelsOf(page, RED), 'the first part of a cut picture is not shown').toBe(0);
  expect(await pixelsOf(page, GREEN), 'nor is a cut GIF').toBe(0);

  putImage(board, 'late.png', red);
  putImage(board, 'moving.gif', moving);
  await expectShown(page, RED, 300 * 300 * 0.5, 10_000);
  await expectShown(page, GREEN, 120 * 120 * 0.8, 1_000);
  expect(board.load().elements[0].version, 'waiting for a picture is not an edit').toBe(1);
});

test('D2 opening a board writes nothing, even with a picture that cannot be decoded', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-broken');
  putImage(board, 'broken.png', brokenPng());
  putImage(board, 'garbage.png', Buffer.concat([png(4, 4, RED).subarray(0, 8), Buffer.alloc(300, 7)]));
  putImage(board, 'good.png', png(60, 60, RED));
  board.seed([image('b', 0, 60, 80, 'broken.png'), image('g', 1, 160, 80, 'garbage.png'), image('ok', 2, 260, 80, 'good.png'), image('m', 3, 360, 80, 'missing.png')]);
  const before = board.fingerprint();
  const names = imageNames(board);
  await openBoard(page, await launch(), 'board-broken');
  await expectShown(page, RED, 3000);
  await sleep(5_000);
  expect(board.fingerprint()).toEqual(before);
  expect(imageNames(board)).toEqual(names);
});

test('D2 a board without images gets no folder by being opened', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-plain');
  board.seed([rectangle('box-api', 0, 60, 80)]);
  await expectElementCount(await openBoard(page, await launch(), 'board-plain'), 1);
  await sleep(500);
  expect(imageNames(board)).toBeNull();
});

// ---------------------------------------------------------------------------
// D3: images from elsewhere
// ---------------------------------------------------------------------------

test('D3 the pictures inside a drawing are shown, and files is unchanged after an edit by the human', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-inside');
  const sha1 = 'da39a3ee5e6b4b0d3255bfef95601890afd80709';
  const files = {
    [sha1]: fileEntry(sha1, 'image/png', png(60, 60, GREEN)),
    'a/b é': fileEntry('a/b é', 'image/jpeg', JPEG),
    webp: fileEntry('webp', 'image/webp', WEBP),
    gif: fileEntry('gif', 'image/gif', gif(48, 32, [[240, 140, 0]])),
    vector: { mimeType: 'image/svg+xml', id: 'vector', dataURL: `data:image/svg+xml;base64,${Buffer.from(SVG).toString('base64')}`, created: 1 },
  };
  board.seed([
    image('one', 0, 700, 200, sha1), image('two', 1, 160, 80, 'a/b é', 48, 32), image('three', 2, 260, 80, 'webp', 48, 32),
    image('four', 3, 360, 80, 'gif', 48, 32), image('five', 4, 460, 80, 'vector', 40, 30),
  ], files);
  const root = await openBoard(page, await launch(), 'board-inside');
  await expectShown(page, GREEN, 3000);
  await expectShown(page, BLUE, 2 * 24 * 32 * 0.8);
  await expectShown(page, [240, 140, 0], 48 * 32 * 0.8);
  await drawRectangle(page, [600, 400], [720, 480]);
  await waitFor('the human rectangle reaches the file', () => board.load().elements.length === 6);
  expect(board.load().files).toEqual(files);
  expect(imageNames(board)).toBeNull();

  // A copy of such an image on its own board goes out as well, under the same id.
  await page.getByTestId('toolbar-selection').click();
  const [scrollX, scrollY] = String(await root.getAttribute('data-viewport')).split(',').map(Number);
  await clickCanvas(page, [730 + scrollX, 230 + scrollY]);
  await page.keyboard.press('Control+d');
  await waitFor('the copy reaches the file', () => liveImagesOf(board).filter(({ fileId }) => fileId === sha1).length === 2);
  expect(board.load().files).toEqual(files);
});

test('D3 an image copied from a board and pasted on another, which has another picture of that name, keeps both', async ({
  page, context, dir, launch,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const from = new BoardFile(dir, 'board-from');
  const inside = fileEntry('inner', 'image/png', png(60, 60, GREEN));
  putImage(from, 'shot.png', png(60, 60, RED));
  from.seed([image('shot', 0, 60, 80, 'shot.png'), image('inner', 1, 160, 80, 'inner')], { inner: inside });
  const to = new BoardFile(dir, 'board-to');
  putImage(to, 'shot.png', png(60, 60, BLUE));
  to.seed([image('shot', 0, 60, 80, 'shot.png')]);
  const server = await launch();
  await openBoard(page, server, 'board-from');
  await expectShown(page, RED, 3000);
  await expectShown(page, GREEN, 3000);
  await clickCanvas(page, [900, 600]);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+c');

  await openBoard(page, server, 'board-to');
  await expectShown(page, BLUE, 3000);
  await clickCanvas(page, [900, 600]);
  await page.mouse.move(700, 400);
  await page.keyboard.press('Control+v');
  await waitFor('the pasted images reach the file', () => liveImagesOf(to).length === 3);
  await expectShown(page, RED, 3000);
  await expectShown(page, GREEN, 3000);
  await expectShown(page, BLUE, 3000);
  expect(readImageFile(to, 'shot.png')).toEqual(png(60, 60, BLUE));
  expect(imageNames(to)).toHaveLength(3);
  const pasted = liveImagesOf(to).filter(({ id }) => id !== 'shot').map(({ fileId }) => readImageFile(to, fileId).toString('hex')).sort();
  expect(pasted).toEqual([png(60, 60, RED), png(60, 60, GREEN)].map((bytes) => bytes.toString('hex')).sort());
  expect(liveImagesOf(to).every(({ status }) => status === 'saved')).toBe(true);
  expect(to.load().files).toEqual({});
  await page.reload();
  await expectShown(page, RED, 3000);
});

test('D3 a pasted image of another type, too large, cut or without its bytes is left out, and the rest goes through', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-paste');
  board.seed([]);
  await expectElementCount(await openBoard(page, await launch(), 'board-paste'), 0);
  const whole = png(60, 60, RED);
  const refused: Array<[string, unknown, RegExp]> = [
    ['svg', { ...fileEntry('svg', 'image/svg+xml', Buffer.from(SVG)) }, /not a PNG, JPEG, WebP or GIF picture/],
    ['large', fileEntry('large', 'image/png', pngOfSize(4 * 1024 * 1024 + 1)), /larger than 4 MiB/],
    ['cut', fileEntry('cut', 'image/png', whole.subarray(0, whole.length - 30)), /it is cut/],
    ['nothing', undefined, /did not come with it/],
  ];
  let count = 0;
  for (const [id, entry, reason] of refused) {
    const arrow = {
      ...rectangle(`arrow-${id}`, 3, 0, 100), type: 'arrow', points: [[0, 0], [140, 70]], startBinding: { elementId: 'bad', focus: 0, gap: 4 }, endBinding: null,
      startArrowhead: null, endArrowhead: 'arrow', lastCommittedPoint: null, elbowed: false, boundElements: null,
    };
    const clipboard = {
      type: 'excalidraw/clipboard',
      elements: [image('good', 0, 0, 0, 'good'), { ...image('bad', 1, 100, 0, id), boundElements: [{ id: `arrow-${id}`, type: 'arrow' }] }, rectangle('box', 2, 200, 0), arrow],
      files: { good: fileEntry('good', 'image/png', whole), ...(entry === undefined ? {} : { [id]: entry }) },
    };
    await give(page, 'paste', { texts: { 'text/plain': JSON.stringify(clipboard) } });
    await expect(notice(page)).toContainText(reason);
    await expect(notice(page)).toContainText('An image of the paste left out');
    count += 1;
    await waitFor(`the rest of the paste (${id})`, () => board.load().elements.length === count * 3);
    const { elements } = board.load();
    expect(elements.map(({ type }) => type).sort()).toEqual(Array.from({ length: count }, () => ['arrow', 'image', 'rectangle']).flat().sort());
    expect(elements.filter(({ type }) => type === 'arrow').every(({ startBinding }) => startBinding === null)).toBe(true);
  }
  expect(imageNames(board), 'the good picture only').toHaveLength(1);
  await expectShown(page, RED, 3000);
});

// ---------------------------------------------------------------------------
// D4: nothing is lost on the way
// ---------------------------------------------------------------------------

/** Holds every upload back until `release` is called. */
async function holdUploads(page: Page): Promise<{ release: () => void; seen: () => number }> {
  let release = () => {};
  let seen = 0;
  const gate = new Promise<void>((done) => { release = done; });
  await page.route('**/images/*', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    seen += 1;
    await gate;
    return route.continue().catch(() => {});
  });
  return { release: () => release(), seen: () => seen };
}

/** An opaque green rectangle drawn by hand. */
async function drawFilled(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  await drawRectangle(page, from, to);
  await page.getByTestId('element-background').or(page.locator('[data-testid="color-top-pick-#b2f2bb"]')).first().click();
}

test('D4 while an upload is slow, what is drawn over the image, an arrow bound to it and an edit of the agent all arrive, in the order of the page', async ({
  page, dir, launch,
}) => {
  const board = new BoardFile(dir, 'board-slow');
  board.seed([rectangle('box-api', 0, 60, 80)]);
  const root = await openBoard(page, await launch(), 'board-slow');
  await expectElementCount(root, 1);
  const uploads = await holdUploads(page);
  await give(page, 'paste', { files: [file(png(200, 120, RED))], at: [600, 300] });
  await expectShown(page, RED, 200 * 120 * 0.8);
  await expect(unsaved(page)).toHaveText('1 image not saved yet');
  await waitFor('the upload has started', () => uploads.seen() === 1);

  // Over the image, then an arrow whose end is on it, then the agent.
  await drawFilled(page, [580, 280], [620, 320]);
  await drawRectangle(page, [300, 300], [510, 300], 'arrow');
  await waitFor('the other edits go through without the image', () => board.load().elements.length === 3);
  board.edit((elements) => [...elements, rectangle('box-agent', 20, 60, 300)]);
  await expectElementCount(root, 5);
  await expectShown(page, RED, 200 * 120 * 0.7);
  expect(liveImagesOf(board), 'the image is held back').toEqual([]);
  expect(imageNames(board)).toBeNull();

  uploads.release();
  await waitFor('the image arrives', () => liveImagesOf(board).length === 1);
  await expect(unsaved(page)).toHaveCount(0);
  await waitForStableFile(board, 500);
  const { elements } = board.load();
  const ids = elements.map(({ id }) => id);
  const [picture] = liveImagesOf(board);
  const over = elements.find(({ type, backgroundColor }) => type === 'rectangle' && backgroundColor === '#b2f2bb') as Record<string, any>;
  const arrow = elements.find(({ type }) => type === 'arrow') as Record<string, any>;
  expect(ids).toEqual(['box-api', picture.id, over.id, arrow.id, 'box-agent']);
  expect([...elements].sort((a, b) => (a.index < b.index ? -1 : 1)).map(({ id }) => id), 'the order keys say the same').toEqual(ids);
  expect(arrow.endBinding.elementId).toBe(picture.id);
  expect(picture.boundElements).toEqual([{ id: arrow.id, type: 'arrow' }]);

  await page.reload();
  await expectElementCount(root, 5);
  await expectShown(page, RED, 200 * 120 * 0.7);
  expect(near(await colourAtCentre(page, picture), [178, 242, 187]), 'what was drawn over the image is still over it').toBe(true);
});

/** A server that can be stopped and started again at the same address, with the same token. */
async function restartable(dir: string, tokenDir: string): Promise<{ server: Server; restart: () => Promise<Server> }> {
  const tokenFile = join(tokenDir, 'token');
  writeFileSync(tokenFile, 'a-token-for-the-tests-0123456789-abcdef');
  const server = await startServer(dir, ['--token-file', tokenFile]);
  const args = ['--token-file', tokenFile, '--port', new URL(server.origin).port];
  // The last `--port` wins.
  return { server, restart: () => startServer(dir, args) };
}

test('D4 the connection cut during the upload: the image and what is drawn meanwhile stay, and are saved when it is back', async ({ page, dir, makeDir }) => {
  const board = new BoardFile(dir, 'board-cut');
  board.seed([rectangle('box-api', 0, 60, 80)]);
  const { server, restart } = await restartable(dir, makeDir());
  let again: Server | null = null;
  try {
    const root = await openBoard(page, server, 'board-cut');
    await expectElementCount(root, 1);
    // The upload that runs when the connection is cut never ends; the next one goes through.
    let uploads = 0;
    await page.route('**/images/*', async (route) => {
      if (route.request().method() === 'POST') uploads += 1;
      if (uploads !== 1) await route.continue();
    });
    await give(page, 'paste', { files: [file(png(200, 120, RED))], at: [600, 300] });
    await waitFor('the upload has started', () => uploads === 1);
    await server.stop();
    await expect(page.getByRole('status').filter({ hasText: 'Offline' })).toBeVisible();
    await expect(unsaved(page)).toHaveText('1 image not saved yet');
    await drawFilled(page, [580, 280], [620, 320]);
    await drawRectangle(page, [300, 300], [510, 300], 'arrow');
    await sleep(300);
    // The agent goes on meanwhile.
    board.edit((elements) => [...elements, rectangle('box-agent', 1, 60, 300)]);
    await expectShown(page, RED, 200 * 120 * 0.7);
    await expect(unsaved(page)).toHaveText('1 image not saved yet');
    expect(imageNames(board)).toBeNull();

    again = await restart();
    await waitFor('the image is saved', () => liveImagesOf(board).length === 1, 15_000);
    await waitFor('everything is saved', () => board.load().elements.length === 5);
    await expect(unsaved(page)).toHaveCount(0);
    await expectElementCount(root, 5);
    const { elements } = board.load();
    const [picture] = liveImagesOf(board);
    const arrow = elements.find(({ type }) => type === 'arrow') as Record<string, any>;
    expect(arrow.endBinding.elementId).toBe(picture.id);
    expect(picture.boundElements).toEqual([{ id: arrow.id, type: 'arrow' }]);
    const place = (id: string) => elements.findIndex((element) => element.id === id);
    const over = elements.find(({ backgroundColor }) => backgroundColor === '#b2f2bb') as Record<string, any>;
    expect(place(picture.id)).toBeLessThan(place(over.id));
    expect(place(over.id)).toBeLessThan(place(arrow.id));
    expect(imageNames(board)).toEqual([picture.fileId]);
    await page.reload();
    await expectShown(page, RED, 200 * 120 * 0.7);
  } finally {
    await server.stop();
    await again?.stop();
  }
});

test('D4 a server killed as the image is sent to it: the image stays, not saved, and is saved by the next one', async ({ page, dir, makeDir }) => {
  const board = new BoardFile(dir, 'board-killed');
  board.seed([rectangle('box-api', 0, 60, 80)]);
  const { server, restart } = await restartable(dir, makeDir());
  let again: Server | null = null;
  let killed = false;
  page.on('websocket', (socket) => socket.on('framesent', ({ payload }) => {
    const { elements = [] } = JSON.parse(String(payload));
    if (killed || !elements.some(({ type }: { type: string }) => type === 'image')) return;
    killed = true;
    server.kill();
  }));
  try {
    const root = await openBoard(page, server, 'board-killed');
    await expectElementCount(root, 1);
    await give(page, 'paste', { files: [file(png(200, 120, RED))] });
    await expect(page.getByRole('status').filter({ hasText: 'Offline' })).toBeVisible();
    expect(killed).toBe(true);
    expect(liveImagesOf(board), 'the server died before it wrote').toEqual([]);
    await expect(unsaved(page)).toHaveText('1 image not saved yet');
    again = await restart();
    await waitFor('the image is saved', () => liveImagesOf(board).length === 1, 15_000);
    await expect(unsaved(page)).toHaveCount(0);
    await expectShown(page, RED, 200 * 120 * 0.8);
  } finally {
    await server.stop();
    await again?.stop();
  }
});

/** Calls `act` once, as the page sends the first update that has an image. */
function asImageGoes(page: Page, act: () => void): void {
  let done = false;
  page.on('websocket', (socket) => socket.on('framesent', ({ payload }) => {
    const { elements = [] } = JSON.parse(String(payload));
    if (done || !elements.some(({ type }: { type: string }) => type === 'image')) return;
    done = true;
    act();
  }));
}

/** Two boxes of the agent. */
const twoBoxes = () => [rectangle('box-api', 0, 60, 80), rectangle('box-db', 1, 60, 400)];

test('D4 the board file is away as the image goes to it: the image stays, not saved, and is saved by itself once the file is back', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-away');
  board.seed(twoBoxes());
  const { elements: before, appState } = board.load();
  asImageGoes(page, () => rmSync(board.path));
  const root = await openBoard(page, await launch(), 'board-away');
  await expectElementCount(root, 2);
  await give(page, 'paste', { files: [file(png(200, 120, RED))], at: [600, 300] });
  await expect(link(page)).toHaveText('board-missing: the board file no longer exists; the update is kept and applied once it is back');
  await drawFilled(page, [580, 280], [620, 320]);
  await sleep(500);
  await expect(unsaved(page)).toHaveText('1 image not saved yet');
  expect(board.exists(), 'the server never makes the file again').toBe(false);

  // The tool of the agent writes it again, with its own edits.
  before[1].x = 90;
  before[1].version = 2;
  board.writeBytes(JSON.stringify({
    type: 'excalidraw', version: 2, source: 'agent', elements: [...before, rectangle('box-agent', 5, 60, 250)], appState, files: {},
  }), 'direct');
  await waitFor('the image is saved without any act of the human', () => liveImagesOf(board).length === 1);
  await expect(unsaved(page)).toHaveCount(0);
  await expect(link(page)).toHaveText('Connected');
  await expectElementCount(root, 5);
  const { elements } = board.load();
  const [picture] = liveImagesOf(board);
  const over = elements.find(({ backgroundColor }) => backgroundColor === '#b2f2bb') as Record<string, any>;
  expect(elements.map(({ id }) => id).sort()).toEqual(['box-api', 'box-db', 'box-agent', picture.id, over.id].sort());
  expect(elements.indexOf(over)).toBeGreaterThan(elements.findIndex(({ id }) => id === picture.id));
  expect(elements.find(({ id }) => id === 'box-db')?.x).toBe(90);
  await page.reload();
  await expectElementCount(root, 5);
  await expectShown(page, RED, 200 * 120 * 0.7);
});

test('D4 a directory that cannot be written for a moment: the page never says that the image is saved, then it is, with the other edits', async ({ page, dir, launch }) => {
  test.skip(process.getuid?.() === 0, 'root writes everywhere');
  const board = new BoardFile(dir, 'board-unwritable');
  board.seed(twoBoxes());
  mkdirSync(imagesFolder(board));
  const root = await openBoard(page, await launch(), 'board-unwritable');
  await expectElementCount(root, 2);
  chmodSync(dir, 0o500);
  try {
    await give(page, 'paste', { files: [file(png(200, 120, RED))], at: [600, 300] });
    const problem = 'disk-invalid: the board file could not be written; the update is kept and tried again';
    await expect(link(page)).toHaveText(problem);
    await drawRectangle(page, [700, 450], [800, 520]);
    // Longer than the time between two tries.
    await sleep(2_500);
    await expect(unsaved(page)).toHaveText('1 image not saved yet');
    await expect(link(page)).toHaveText(problem);
    expect(board.load().elements).toHaveLength(2);
  } finally {
    chmodSync(dir, 0o700);
  }
  await waitFor('the image is saved without any act of the human', () => liveImagesOf(board).length === 1);
  expect(board.load().elements.map(({ type }) => type)).toEqual(['rectangle', 'rectangle', 'image', 'rectangle']);
  await expect(unsaved(page)).toHaveCount(0);
  await expect(link(page), 'the file was not changed by another: only `saved` tells it').toHaveText('Connected');
  await page.reload();
  await expectShown(page, RED, 200 * 120 * 0.8);
});

test('D4 the human and the agent take the same place in the stack while the board cannot be written: page and file agree afterwards', async ({ page, dir, launch }) => {
  test.skip(process.getuid?.() === 0, 'root writes everywhere');
  const board = new BoardFile(dir, 'board-stack');
  board.seed(twoBoxes());
  mkdirSync(imagesFolder(board));
  const root = await openBoard(page, await launch(), 'board-stack');
  await expectElementCount(root, 2);
  const { elements: before, appState } = board.load();
  chmodSync(dir, 0o500);
  try {
    await drawRectangle(page, [300, 450], [400, 520]);
    await give(page, 'paste', { files: [file(png(200, 120, RED))], at: [600, 300] });
    await expect(link(page)).toContainText('disk-invalid');
    await expect(unsaved(page)).toHaveText('1 image not saved yet');
    board.writeBytes(canonical([...before, rectangle('box-agent', 2, 60, 250)], appState), 'direct');
  } finally {
    chmodSync(dir, 0o700);
  }
  await waitFor('the image is saved', () => liveImagesOf(board).length === 1);
  await expect(unsaved(page)).toHaveCount(0);
  await waitForStableFile(board, 500);

  // The agent works from the keys of the file: one box on top, then a note just over the image.
  const key = (low: string, high: string | null = null) => generateKeyBetween(low, high) as string;
  board.edit((elements) => [...elements, rectangle('box-top', 0, 60, 550, { index: key(elements[elements.length - 1].index) })]);
  await expectElementCount(root, 6);
  const [picture] = liveImagesOf(board);
  const note = rectangle('note', 0, picture.x + 30, picture.y + 30, { backgroundColor: '#b2f2bb' });
  board.edit((elements) => {
    const at = elements.findIndex(({ id }) => id === picture.id);
    return [...elements.slice(0, at + 1), { ...note, index: key(elements[at].index, elements[at + 1].index) }, ...elements.slice(at + 1)];
  });
  await expectElementCount(root, 7);
  const green = [0xb2, 0xf2, 0xbb];
  await expect.poll(async () => near(await colourAtCentre(page, note), green), { message: 'the note is over the image on the page' }).toBe(true);
  await page.reload();
  await expectShown(page, RED, 2_000);
  expect(near(await colourAtCentre(page, note), green), 'and after a reload').toBe(true);
});

test('D4 an edit that waits for the board to be writable is not undone by what the agent writes meanwhile', async ({ page, dir, launch }) => {
  test.skip(process.getuid?.() === 0, 'root writes everywhere');
  const board = new BoardFile(dir, 'board-waits');
  board.seed(twoBoxes());
  let asked = 0;
  page.on('websocket', (socket) => socket.on('framesent', ({ payload }) => {
    if (JSON.parse(String(payload)).type === 'subscribe') asked += 1;
  }));
  const root = await openBoard(page, await launch(), 'board-waits');
  await expectElementCount(root, 2);
  const { elements: before, appState } = board.load();
  chmodSync(dir, 0o500);
  try {
    // The left side of `box-db`.
    await clickCanvas(page, [60, 435]);
    await page.keyboard.press('Delete');
    await expectElementCount(root, 1);
    await expect(link(page)).toContainText('disk-invalid');
    board.writeBytes(canonical([...before, rectangle('box-agent', 2, 60, 250)], appState), 'direct');
    await expectElementCount(root, 2);
    // Longer than the time between two tries.
    await sleep(2_500);
    await expectElementCount(root, 2);
    await expect(link(page)).toContainText('the update is kept');
  } finally {
    chmodSync(dir, 0o700);
  }
  const live = () => board.load().elements.filter(({ isDeleted }) => isDeleted !== true).map(({ id }) => id);
  await expect.poll(live).toEqual(['box-api', 'box-agent']);
  await expect(link(page)).toHaveText('Connected');
  await expectElementCount(root, 2);
  expect(asked, 'the page never lost the board').toBe(1);
});

test('D4 the agent writes a stack whose keys say the opposite: once the human edits, page and file agree', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-keys');
  board.seed(twoBoxes());
  const root = await openBoard(page, await launch(), 'board-keys');
  await expectElementCount(root, 2);
  const under = rectangle('under', 9, 500, 250, { backgroundColor: '#b2f2bb' });
  const over = rectangle('over', 5, 500, 250, { backgroundColor: '#ffc9c9' });
  board.edit((elements) => [...elements, under, over]);
  await expectElementCount(root, 4);
  await drawRectangle(page, [700, 450], [800, 520]);
  await waitFor('the edit is written', () => board.load().elements.length === 5);
  expect(board.load().elements.map(({ id }) => id).slice(0, 4)).toEqual(['box-api', 'box-db', 'under', 'over']);
  const red = [0xff, 0xc9, 0xc9];
  await expect.poll(async () => near(await colourAtCentre(page, over), red), { message: 'the page has the stack of the file' }).toBe(true);
  await page.reload();
  await expectElementCount(root, 5);
  await expect.poll(async () => near(await colourAtCentre(page, over), red), { message: 'as after a reload' }).toBe(true);
});

const agentChanges = (board: BoardFile) => {
  board.edit((elements) => elements.map((element) => (element.id.startsWith('box-') ? element : { ...element, version: 60, opacity: 50 })));
};
/** What reaches the page in the middle of a gesture, and whether the gesture goes on after it. */
const MEANWHILE: Array<{ what: string; waits: boolean; goesOn: boolean; act: (board: BoardFile) => void }> = [
  {
    what: 'the update that waited is written under another key',
    waits: true,
    goesOn: true,
    act: (board) => {
      const { elements, appState } = board.load();
      board.writeBytes(canonical([...elements, rectangle('box-agent', 2, 60, 250)], appState), 'direct');
      chmodSync(board.dir, 0o700);
    },
  },
  { what: 'the agent changes that very shape', waits: false, goesOn: true, act: agentChanges },
  { what: 'the agent changes that very shape just before its end', waits: false, goesOn: false, act: agentChanges },
];

for (const { what, waits, goesOn, act } of MEANWHILE) {
  test(`D4 a shape is drawn to its end although ${what}`, async ({ page, dir, launch }) => {
    test.skip(waits && process.getuid?.() === 0, 'root writes everywhere');
    const board = new BoardFile(dir, 'board-gesture');
    board.seed(twoBoxes());
    const root = await openBoard(page, await launch(), 'board-gesture');
    await expectElementCount(root, 2);
    const { x, y } = await page.locator('canvas.interactive').boundingBox() as { x: number; y: number };
    if (waits) chmodSync(dir, 0o500);
    try {
      await page.getByTestId('toolbar-rectangle').click();
      await page.mouse.move(x + 400, y + 200);
      await page.mouse.down();
      await page.mouse.move(x + 430, y + 220, { steps: 3 });
      if (waits) await expect(link(page)).toContainText('disk-invalid');
      else await waitFor('the first part is written', () => board.load().elements.length === 3);
      const revision = Number(await root.getAttribute('data-scene-revision'));
      act(board);
      await expect.poll(async () => Number(await root.getAttribute('data-scene-revision'))).toBeGreaterThan(revision);
      if (waits) await waitFor('the update is written', () => board.load().elements.length === 4);
      await waitForStableFile(board, 500);
    } finally {
      chmodSync(dir, 0o700);
    }
    if (goesOn) await page.mouse.move(x + 600, y + 350, { steps: 4 });
    await page.mouse.up();
    // The page keeps its own shape: the file must have the same.
    const wanted = [[...(goesOn ? [200, 150] : [30, 20]), 100]];
    const drawn = () => board.load().elements.filter(({ id }) => !id.startsWith('box-')).map(({ width, height, opacity }) => [width, height, opacity]);
    await expect.poll(drawn).toEqual(wanted);
    await waitForStableFile(board, 500);
    expect(drawn()).toEqual(wanted);
    await expect(link(page)).toHaveText('Connected');
  });
}

/** Dark pixels of the drawing in a box of the scene. */
async function inkIn(page: Page, box: { x: number; y: number; width: number; height: number }): Promise<number> {
  const [scrollX, scrollY, zoom] = String(await rootOf(page).getAttribute('data-viewport')).split(',').map(Number);
  return page.evaluate(([x, y, width, height]) => {
    const canvas = document.querySelector('canvas.static') as HTMLCanvasElement;
    const { data } = (canvas.getContext('2d') as CanvasRenderingContext2D).getImageData(x, y, width, height);
    return Array.from({ length: data.length / 4 }, (_, at) => data[at * 4]).filter((red) => red < 128).length;
  }, [(box.x + scrollX) * zoom, (box.y + scrollY) * zoom, box.width * zoom, box.height * zoom].map(Math.round));
}

const withoutKey = ({ index: _index, ...rest }: Record<string, any>) => rest;
/** The boards on which a scene reaches the page in the middle of a gesture, by itself or because of the agent. */
const KEYS: Array<{ keys: string; seed: (elements: Array<Record<string, any>>) => Array<Record<string, any>>; agent: boolean }> = [
  { keys: 'a board without order keys', seed: (elements) => elements.map(withoutKey), agent: false },
  { keys: 'a board where two elements share a key', seed: (elements) => elements.map((element, at) => (at === 1 ? { ...element, index: elements[0].index } : element)), agent: false },
  { keys: 'a board that the agent edits meanwhile', seed: (elements) => elements, agent: true },
];
const STARTS: Record<string, Record<string, any>> = {
  'a shape': rectangle('start', 1, 400, 200),
  'an image': image('start', 1, 400, 200, 'red.png', 140, 70),
};

for (const [from, start] of Object.entries(STARTS)) {
  for (const { keys, seed, agent } of KEYS) {
    test(`D4 an arrow drawn slowly from ${from}, on ${keys}, is bound at both ends and follows`, async ({ page, dir, launch }) => {
      const board = new BoardFile(dir, 'board-bound');
      putImage(board, 'red.png', png(140, 70, RED));
      board.seed(seed([rectangle('other', 0, 600, 500), start, rectangle('end', 2, 800, 200)]));
      const root = await openBoard(page, await launch(), 'board-bound');
      await expectElementCount(root, 3);
      const { x, y } = await page.locator('canvas.interactive').boundingBox() as { x: number; y: number };
      const revision = async () => Number(await root.getAttribute('data-scene-revision'));
      const before = await revision();

      await page.getByTestId('toolbar-arrow').click();
      await page.mouse.move(x + 545, y + 235);
      await page.mouse.down();
      await page.mouse.move(x + 650, y + 235, { steps: 4 });
      await waitFor('the first part is written', () => board.load().elements.length === 4);
      if (agent) {
        expect(await revision(), 'nothing has come back yet').toBe(before);
        board.edit((elements) => elements.map((element) => (['other', 'start'].includes(element.id) ? { ...element, opacity: 90 } : element)));
      }
      await expect.poll(revision, { message: 'a scene reaches the page before the end of the gesture' }).toBe(before + 1);
      await page.mouse.move(x + 795, y + 235, { steps: 4 });
      await page.mouse.up();
      await waitForStableFile(board, 500);

      const byId = (id: string) => board.load().elements.find((element) => element.id === id) as Record<string, any>;
      const arrow = () => board.load().elements.find(({ type }) => type === 'arrow') as Record<string, any>;
      const drawn = arrow();
      const bound = [{ id: drawn.id, type: 'arrow' }];
      expect([drawn.startBinding?.elementId, drawn.endBinding?.elementId]).toEqual(['start', 'end']);
      expect([byId('start').boundElements, byId('end').boundElements]).toEqual([bound, bound]);
      expect([Math.round(drawn.x), Math.round(drawn.y)]).toEqual([545, 235]);
      const beside = (element: Record<string, any>) => ({ x: element.x + 5, y: element.y - 20, width: 25, height: 25 });
      expect(await inkIn(page, beside(drawn))).toBeGreaterThan(20);

      // The shape is taken by its left side, 100 to the left and 150 down.
      await page.keyboard.press('Escape');
      await page.mouse.move(x + 401, y + 235);
      await page.mouse.down();
      await page.mouse.move(x + 301, y + 385, { steps: 8 });
      await page.mouse.up();
      await waitFor('the shape has moved', () => byId('start').x === 300 && byId('start').y === 350);
      await waitForStableFile(board, 500);
      const followed = arrow();
      expect(Math.abs(followed.x - drawn.x + 100), 'the start of the arrow went with the shape').toBeLessThan(5);
      expect(followed.y - drawn.y, 'and down').toBeGreaterThan(100);
      const end = (element: Record<string, any>) => element.x + element.points[element.points.length - 1][0];
      expect(Math.abs(end(followed) - end(drawn)), 'its end stays').toBeLessThan(5);
      expect(await inkIn(page, beside(followed)), 'the arrow is there on the page').toBeGreaterThan(20);
      expect(await inkIn(page, beside(drawn)), 'and no more where it was').toBe(0);
      await expect(link(page)).toHaveText('Connected');
    });
  }
}

test('D4 what the agent changes in an element is shown whole, what it takes away included, and an undo leaves it', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-agent');
  const plain = rectangle('box', 0, 300, 200, { customData: { by: 'agent' } });
  const scribble = { ...rectangle('scribble', 1, 60, 500), type: 'freedraw', points: [[0, 0], [30, 20]], pressures: [], simulatePressure: true };
  board.seed([plain, scribble]);
  const root = await openBoard(page, await launch(), 'board-agent');
  await expectElementCount(root, 2);
  // Deleted by hand, with points that are none: this keeps nothing else from being shown.
  board.edit((elements) => elements.map((element) => (element.id === 'scribble' ? { ...element, isDeleted: true, points: [null, null] } : element)));
  await expectElementCount(root, 1);
  const wide = { ...plain, customData: undefined, width: 240, backgroundColor: '#b2f2bb' };
  board.edit((elements) => elements.map((element) => (element.id === 'box' ? wide : element)));
  await expect(root, 'the two scenes are applied to their end').toHaveAttribute('data-scene-revision', '3');
  const green = [0xb2, 0xf2, 0xbb];
  await expect.poll(async () => near(await colourAtCentre(page, wide), green)).toBe(true);
  const { x, width } = wide;
  expect(near(await colourAtCentre(page, { ...wide, x: x + width - 30, width: 20 }), green), 'over its new width').toBe(true);

  await drawRectangle(page, [700, 450], [800, 520]);
  await expectElementCount(root, 2);
  await page.keyboard.press('Control+z');
  await expectElementCount(root, 1);
  expect(near(await colourAtCentre(page, wide), green), 'only the edit of the human is undone').toBe(true);
  // Taken in its middle, which is filled now.
  await page.keyboard.press('Escape');
  await clickCanvas(page, [420, 235]);
  await page.keyboard.press('ArrowRight');
  const box = () => board.load().elements.find(({ id }) => id === 'box') as Record<string, any>;
  await waitFor('the box has moved', () => box().x > 300);
  await waitForStableFile(board, 500);
  expect([box().width, box().backgroundColor]).toEqual([240, '#b2f2bb']);
  expect(box()).not.toHaveProperty('customData');
});

test('D4 the agent and the human move an element to the same version while the connection is cut: it is found where it is shown', async ({ page, dir, makeDir }) => {
  const board = new BoardFile(dir, 'board-tie');
  board.seed([rectangle('box', 0, 300, 200, { backgroundColor: '#b2f2bb' })]);
  const { server, restart } = await restartable(dir, makeDir());
  let again: Server | null = null;
  try {
    const root = await openBoard(page, server, 'board-tie');
    await expectElementCount(root, 1);
    const revision = Number(await root.getAttribute('data-scene-revision'));
    await server.stop();
    await expect(link(page)).toHaveText('Offline, retrying');
    await clickCanvas(page, [370, 235]);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Escape');
    // The lower nonce wins.
    board.edit((elements) => elements.map((element) => ({ ...element, x: 700, version: 2, versionNonce: 0 })));
    again = await restart();
    await expect.poll(async () => Number(await root.getAttribute('data-scene-revision')), { timeout: 15_000 }).toBeGreaterThan(revision);
    await expect.poll(async () => near(await colourAtCentre(page, { x: 700, y: 200, width: 140, height: 70 }), [0xb2, 0xf2, 0xbb])).toBe(true);
    expect(board.load().elements[0].x).toBe(700);
    // A frame drawn around it selects it.
    const { x, y } = await page.locator('canvas.interactive').boundingBox() as { x: number; y: number };
    await page.mouse.move(x + 650, y + 150);
    await page.mouse.down();
    await page.mouse.move(x + 900, y + 320, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.press('Delete');
    await expectElementCount(root, 0);
    await waitFor('the file has it deleted', () => board.load().elements[0].isDeleted === true);
  } finally {
    await server.stop();
    await again?.stop();
  }
});

/** The two ways for a board not to open, what the page says of it, and whether the server runs when the file is back. */
const CLOSED: Record<string, { spoil: (path: string) => void; text: RegExp; runs: boolean }> = {
  away: { spoil: (path) => unlinkSync(path), text: /^not-found: no such board$/, runs: true },
  'not a scene': { spoil: (path) => writeFileSync(path, '{"type":"exc'), text: /^disk-invalid: the file on disk is not a valid scene \(/, runs: false },
};

for (const [what, { spoil, text, runs }] of Object.entries(CLOSED)) {
  test(`D4 the page connects again while the board file is ${what}: all is saved once the file is back`, async ({ page, dir, makeDir }) => {
    const board = new BoardFile(dir, 'board-closed');
    board.seed(twoBoxes());
    const whole = readFileSync(board.path, 'utf8');
    const { server, restart } = await restartable(dir, makeDir());
    const servers = [server];
    /** For each connection, the moments when the page asked for the board. */
    const asked: number[][] = [];
    page.on('websocket', (socket) => {
      const times: number[] = [];
      asked.push(times);
      socket.on('framesent', ({ payload }) => {
        if (JSON.parse(String(payload)).type === 'subscribe') times.push(performance.now());
      });
    });
    try {
      asImageGoes(page, () => spoil(board.path));
      const root = await openBoard(page, server, 'board-closed');
      await expectElementCount(root, 2);
      await give(page, 'paste', { files: [file(png(200, 120, RED))], at: [600, 300] });
      await expect(unsaved(page)).toHaveText('1 image not saved yet');
      await expect(link(page)).toContainText('the update is kept');
      await server.stop();
      servers.push(await restart());
      await expect(link(page)).toHaveText(text, { timeout: 15_000 });
      // The connection is cut once more, just after the page has asked again.
      const connections = asked.length;
      await waitFor('the page asks again', () => asked[connections - 1].length >= 2);
      await servers[1].stop();
      servers.push(await restart());
      await waitFor('the page asks again on the new connection', () => asked.length > connections && asked[asked.length - 1].length >= 3, 15_000);
      for (const times of asked) for (let at = 1; at < times.length; at += 1) expect(times[at] - times[at - 1]).toBeGreaterThan(1_800);
      await drawFilled(page, [580, 280], [620, 320]);
      await sleep(500);
      await expect(link(page)).toHaveText(text);
      await expect(unsaved(page)).toHaveText('1 image not saved yet');

      if (!runs) {
        const { length: already } = asked[asked.length - 1];
        await waitFor('the page has just asked', () => asked[asked.length - 1].length > already);
        await servers[2].stop();
      }
      writeFileSync(board.path, whole);
      if (!runs) servers.push(await restart());
      await waitFor('the image is saved without any act of the human', () => liveImagesOf(board).length === 1);
      await expect(unsaved(page)).toHaveCount(0);
      await expect(link(page)).toHaveText('Connected');
      expect(board.load().elements.map(({ type, backgroundColor }) => [type, backgroundColor])).toEqual([
        ['rectangle', 'transparent'], ['rectangle', 'transparent'], ['image', 'transparent'], ['rectangle', '#b2f2bb'],
      ]);
      const { length } = asked[asked.length - 1];
      if (!runs) expect(length, 'the new connection has the board at once').toBe(1);
      await sleep(2_500);
      expect(asked[asked.length - 1], 'the page asks no more').toHaveLength(length);
      await page.reload();
      await expectShown(page, RED, 200 * 120 * 0.7);
    } finally {
      for (const each of servers) await each.stop();
    }
  });
}

test('D2 a board opened while its file is not a scene is shown once it is one', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-later');
  board.seed(twoBoxes());
  const whole = readFileSync(board.path, 'utf8');
  writeFileSync(board.path, whole.slice(0, 200));
  const root = await openBoard(page, await launch(), 'board-later');
  await expect(link(page)).toContainText('disk-invalid');
  writeFileSync(board.path, whole);
  await expectElementCount(root, 2);
  await expect(link(page)).toHaveText('Connected');
  expect(readFileSync(board.path, 'utf8'), 'and nothing is written').toBe(whole);
});

test('D4 `saved` for an earlier edit does not say that the image is saved', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-earlier');
  board.seed([]);
  // In the page, the answer to the first edit waits, and so does the update that has the image.
  await page.addInitScript(() => {
    const held = { answers: [] as Array<() => void>, images: [] as Array<() => void> };
    (window as any).held = held;
    const { prototype } = WebSocket;
    const { send } = prototype;
    prototype.send = function hold(message) {
      const { elements = [] } = JSON.parse(String(message));
      if (elements.some(({ type }: { type: string }) => type === 'image')) held.images.push(() => send.call(this, message));
      else send.call(this, message);
    };
    const { set } = Object.getOwnPropertyDescriptor(prototype, 'onmessage') as PropertyDescriptor;
    Object.defineProperty(prototype, 'onmessage', {
      set(this: WebSocket, handler: (event: MessageEvent) => void) {
        set?.call(this, (event: MessageEvent) => {
          if (held.images.length === 0 && JSON.parse(event.data).type === 'saved') held.answers.push(() => handler(event));
          else handler(event);
        });
      },
    });
  });
  const count = (what: string) => page.evaluate((key) => (window as any).held[key].length as number, what);
  const release = (what: string) => page.evaluate((key) => { for (const go of (window as any).held[key]) go(); }, what);

  const root = await openBoard(page, await launch(), 'board-earlier');
  await expect(root).toHaveAttribute('data-scene-revision', '1');
  await drawRectangle(page, [800, 450], [900, 520]);
  await waitFor('the first edit is written', async () => await count('answers') > 0);
  await waitForStableFile(board, 500);
  await give(page, 'paste', { files: [file(png(200, 120, RED))] });
  await waitFor('the image is sent', async () => await count('images') > 0);
  await expect(unsaved(page)).toHaveText('1 image not saved yet');
  await release('answers');
  await sleep(500);
  await expect(unsaved(page)).toHaveText('1 image not saved yet');
  expect(liveImagesOf(board)).toEqual([]);
  await release('images');
  await waitFor('the image is saved', () => liveImagesOf(board).length === 1);
  await expect(unsaved(page)).toHaveCount(0);
});

test('D4 an image chosen with the tool and not placed yet is not sent, and an edit of the agent does not lose it', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-tool');
  board.seed([rectangle('box-api', 0, 60, 80)]);
  const root = await openBoard(page, await launch(), 'board-tool');
  await expectElementCount(root, 1);
  await chooseImage(page, file(png(200, 120, RED)));
  await expectElementCount(root, 2);
  board.edit((elements) => [...elements, rectangle('box-agent', 1, 60, 300)]);
  await expectElementCount(root, 3);
  await sleep(500);
  expect(board.load().elements.map(({ id }) => id), 'nothing was sent').toEqual(['box-api', 'box-agent']);
  expect(imageNames(board)).toBeNull();
  await expect(unsaved(page), 'there is nothing to save before it is placed').toHaveCount(0);

  await clickCanvas(page, [600, 350]);
  await expectShown(page, RED, 200 * 120 * 0.8);
  await waitFor('the image reaches the file', () => liveImagesOf(board).length === 1);
  await waitForStableFile(board, 400);
  const [{ width, height }] = liveImagesOf(board);
  expect([width, height]).toEqual([200, 120]);
});

test('D4 the agent edits the board while the editor still treats the picture: the image has its size and arrives', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-treated');
  board.seed([rectangle('box-api', 0, 60, 80)]);
  // The browser takes its time to decode.
  await page.addInitScript(() => {
    const decode = window.createImageBitmap.bind(window) as (...args: unknown[]) => Promise<ImageBitmap>;
    (window as any).createImageBitmap = async (...args: unknown[]) => {
      await new Promise((done) => { setTimeout(done, 1_500); });
      return decode(...args);
    };
  });
  const root = await openBoard(page, await launch(), 'board-treated');
  await expectElementCount(root, 1);
  await chooseImage(page, file(png(200, 120, RED)));
  await expectElementCount(root, 2);
  await clickCanvas(page, [600, 350]);
  board.edit((elements) => [...elements, rectangle('box-agent', 1, 60, 300)]);
  await expectElementCount(root, 3);
  await waitFor('the image reaches the file', () => liveImagesOf(board).length === 1);
  await expectShown(page, RED, 200 * 120 * 0.8);
  await waitForStableFile(board, 400);
  const [{ width, height }] = liveImagesOf(board);
  expect([width, height]).toEqual([200, 120]);
});

test('D4 an upload that fails is tried again, without a word but "not saved yet"', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-retry');
  board.seed([]);
  await expectElementCount(await openBoard(page, await launch(), 'board-retry'), 0);
  let tries = 0;
  await page.route('**/images/*', async (route) => {
    tries += 1;
    if (tries === 1) return route.abort();
    if (tries === 2) return route.fulfill({ status: 503, body: '{}' });
    return route.continue();
  });
  await give(page, 'paste', { files: [file(png(60, 40, RED))] });
  await expect(unsaved(page)).toHaveText('1 image not saved yet');
  await waitFor('the image reaches the file', () => liveImagesOf(board).length === 1);
  expect(tries).toBe(3);
  await expect(unsaved(page)).toHaveCount(0);
  await expect(notice(page)).toHaveCount(0);
});

test('D4 a board locked during the upload keeps the image unsaved; it goes once unlocked, its picture posted again', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-lock-late');
  board.seed([rectangle('box-api', 0, 60, 80)]);
  const root = await openBoard(page, await launch(), 'board-lock-late');
  await expectElementCount(root, 1);
  const uploads = await holdUploads(page);
  await give(page, 'paste', { files: [file(png(200, 120, RED))] });
  await waitFor('the upload has started', () => uploads.seen() === 1);
  await page.getByRole('button', { name: 'Lock board' }).click();
  await expect(root).toHaveAttribute('data-locked', 'true');
  uploads.release();
  await waitFor('the picture is stored', () => imageNames(board)?.length === 1);
  await sleep(500);
  expect(board.load().elements, 'nothing is written on a locked board').toHaveLength(1);
  await expect(unsaved(page)).toHaveText('1 image not saved yet');
  const [name] = imageNames(board) as string[];
  utimesSync(join(imagesFolder(board), name), 1_000_000, 1_000_000);

  await page.getByRole('button', { name: 'Unlock board' }).click();
  await waitFor('the image reaches the file', () => liveImagesOf(board).length === 1);
  expect(Date.now() - statSync(join(imagesFolder(board), name)).mtimeMs, 'the picture counts as changed').toBeLessThan(60_000);
  await expect(unsaved(page)).toHaveCount(0);
});

test('D4 an image deleted while its upload runs never reaches the drawing', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-deleted');
  board.seed([rectangle('box-api', 0, 60, 80)]);
  const root = await openBoard(page, await launch(), 'board-deleted');
  await expectElementCount(root, 1);
  const uploads = await holdUploads(page);
  await give(page, 'paste', { files: [file(png(200, 120, RED))] });
  await waitFor('the upload has started', () => uploads.seen() === 1);
  await page.keyboard.press('Delete');
  await expectElementCount(root, 1);
  await expect(unsaved(page)).toHaveCount(0);
  uploads.release();
  await waitFor('the picture is stored', () => imageNames(board)?.length === 1);
  await drawRectangle(page, [600, 400], [720, 480]);
  await waitFor('the next edit reaches the file', () => board.load().elements.length === 2);
  expect(board.load().elements.map(({ type }) => type)).toEqual(['rectangle', 'rectangle']);
});

// ---------------------------------------------------------------------------
// D5: refusals on the page
// ---------------------------------------------------------------------------

const REFUSED: Array<[string, Given, RegExp]> = [
  ['an SVG file', file(Buffer.from(SVG), 'image/svg+xml', 'drawing.svg'), /not a PNG, JPEG, WebP or GIF picture/],
  ['a picture above 4 MiB once treated', file(noisePng(1300, 1200)), /larger than 4 MiB/],
  ['a text file', file(Buffer.from('hello'), 'text/plain', 'notes.txt'), /not a PNG, JPEG, WebP or GIF picture/],
  ['a text that says it is a PNG', file(Buffer.from('hello')), /not a PNG, JPEG, WebP or GIF picture/],
  ['a scene file', file(Buffer.from('{"type":"excalidraw","elements":[]}'), '', 'other.excalidraw'), /not a PNG, JPEG, WebP or GIF picture/],
  ['a PNG that cannot be decoded', file(brokenPng()), /cannot be read as a picture/],
];

/** The board, its folder and the page are as before: one rectangle, no image. */
async function expectUntouched(page: Page, board: BoardFile, before: unknown): Promise<void> {
  await sleep(700);
  expect(board.fingerprint(), 'the drawing is untouched').toEqual(before);
  expect(imageNames(board), 'no file in the folder').toBeNull();
  await expectElementCount(rootOf(page), 1);
  expect(await pixelsOf(page, RED)).toBe(0);
  await expect(unsaved(page)).toHaveCount(0);
}

for (const [what, given, reason] of REFUSED) {
  test(`D5 ${what} is refused in words, pasted, dropped or chosen`, async ({ page, dir, launch }) => {
    const board = new BoardFile(dir, 'board-refuse');
    board.seed([rectangle('box-api', 0, 60, 80)]);
    await expectElementCount(await openBoard(page, await launch(), 'board-refuse'), 1);
    const before = board.fingerprint();
    for (const how of ['paste', 'drop'] as const) {
      await give(page, how, { files: [given] });
      await expect(notice(page)).toContainText('The picture was not added');
      await expect(notice(page)).toContainText(reason);
      await page.getByRole('button', { name: 'Dismiss' }).click();
      await expect(notice(page)).toHaveCount(0);
      await expectUntouched(page, board, before);
    }
    await chooseImage(page, given);
    const dialog = page.locator('.excalidraw .Modal');
    await expect(dialog).toBeVisible();
    // The editor itself refuses, in its words, a file whose type is not one of a picture.
    await expect(dialog).toContainText(given.type.startsWith('image/') ? reason : /Unsupported file type|not a PNG/);
    await page.keyboard.press('Escape');
    await expectUntouched(page, board, before);
  });
}

test('D5 an SVG pasted as text is refused in words', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-svg');
  board.seed([rectangle('box-api', 0, 60, 80)]);
  await expectElementCount(await openBoard(page, await launch(), 'board-svg'), 1);
  const before = board.fingerprint();
  await give(page, 'paste', { texts: { 'text/plain': SVG } });
  await expect(page.locator('.excalidraw .Modal')).toContainText(/not a PNG, JPEG, WebP or GIF picture/);
  await page.keyboard.press('Escape');
  await expectUntouched(page, board, before);
});

test('D5 an upload that the server refuses leaves no image, no file and an arrow without a dangling end; the page says why', async ({ page, dir, makeDir, launch }) => {
  const board = new BoardFile(dir, 'board-server');
  board.seed([rectangle('box-api', 0, 60, 80)]);
  const elsewhere = makeDir();
  symlinkSync(elsewhere, imagesFolder(board));
  const root = await openBoard(page, await launch(), 'board-server');
  await expectElementCount(root, 1);
  const uploads = await holdUploads(page);
  await give(page, 'paste', { files: [file(png(200, 120, RED))], at: [600, 300] });
  await waitFor('the upload has started', () => uploads.seen() === 1);
  await drawRectangle(page, [300, 300], [510, 300], 'arrow');
  await waitFor('the arrow arrives, bound to the image', () => typeof board.load().elements[1]?.endBinding?.elementId === 'string');
  uploads.release();
  await expect(notice(page)).toContainText('The picture was not added: another file has its name in the folder of the board.');
  await expectElementCount(root, 2);
  await waitFor('the arrow is unbound', () => board.load().elements[1].endBinding === null);
  await sleep(500);
  expect(liveImagesOf(board)).toEqual([]);
  expect(board.load().elements).toHaveLength(2);
  expect(await pixelsOf(page, RED)).toBe(0);
  await expect(unsaved(page)).toHaveCount(0);

  // Nothing is stuck: once the folder is a real one, the same picture is added.
  unlinkSync(imagesFolder(board));
  await give(page, 'paste', { files: [file(png(200, 120, RED))], at: [600, 300] });
  await waitFor('the image reaches the file', () => liveImagesOf(board).length === 1);
  await expect(notice(page)).toHaveCount(0);
});

test('D5 a locked board takes no image, pasted, dropped or chosen', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-locked');
  board.seed([rectangle('box-api', 0, 60, 80)]);
  const root = await openBoard(page, await launch(), 'board-locked');
  await expectElementCount(root, 1);
  const before = board.fingerprint();
  const given = file(png(60, 40, RED));
  // The tool is taken, and the board locked while the file is being chosen.
  await chooseImage(page, given, async () => {
    await page.getByRole('button', { name: 'Lock board' }).click();
    await expect(root).toHaveAttribute('data-locked', 'true');
  });
  await expect(page.locator('.excalidraw .Modal')).toContainText('the board is locked');
  await page.mouse.click(300, 600);
  await expect(page.locator('.excalidraw .Modal')).toHaveCount(0);
  await expectUntouched(page, board, before);
  // The image tool is still the current one: this is when the editor takes a drop.
  for (const how of ['drop', 'paste'] as const) {
    await give(page, how, { files: [given] });
    await expect(notice(page)).toContainText('the board is locked');
    await page.getByRole('button', { name: 'Dismiss' }).click();
    await expectUntouched(page, board, before);
  }
  await page.getByRole('button', { name: 'Unlock board' }).click();
  await expectUntouched(page, board, before);
});

test('D5 a dropped PNG that carries a scene is added as a picture, and the board keeps everything', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-scene');
  board.seed([rectangle('box-api', 0, 60, 80), rectangle('box-db', 1, 60, 220)]);
  const root = await openBoard(page, await launch(), 'board-scene');
  await expectElementCount(root, 2);
  const scene = JSON.stringify({ type: 'excalidraw', version: 2, elements: [rectangle('intruder', 0, 0, 0)], appState: {}, files: {} });
  const carrier = png(200, 120, RED, { extra: [['tEXt', Buffer.from(`application/vnd.excalidraw+json\0${scene}`, 'latin1')]] });
  await give(page, 'drop', { files: [file(carrier)] });
  await expectShown(page, RED, 200 * 120 * 0.8);
  await expectElementCount(root, 3);
  await waitFor('the image reaches the file', () => liveImagesOf(board).length === 1);
  const { elements } = board.load();
  expect(elements.map(({ type }) => type)).toEqual(['rectangle', 'rectangle', 'image']);
  expect(elements.slice(0, 2).map(({ id, isDeleted }) => [id, isDeleted])).toEqual([['box-api', false], ['box-db', false]]);
  expect(readImageFile(board, liveImagesOf(board)[0].fileId).includes('excalidraw'), 'the scene is not in the stored picture').toBe(false);
});

for (const menu of [false, true]) {
  test(`D5 text and an image address pasted from a web page${menu ? ' with the context menu' : ''} give the text, without the image`, async ({
    page, context, dir, launch,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const board = new BoardFile(dir, 'board-web');
    board.seed([rectangle('box-api', 0, 60, 80)]);
    const server = await launch();
    const root = await openBoard(page, server, 'board-web');
    await expectElementCount(root, 1);
    const foreign: string[] = [];
    page.on('request', (request) => { if (!request.url().startsWith(server.origin) && !/^(data|blob):/.test(request.url())) foreign.push(request.url()); });
    await page.evaluate(async () => {
      const html = '<h1>A title</h1><p><img src="https://example.com/a.png">Some words</p>';
      await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob(['A title Some words'], { type: 'text/plain' }) })]);
    });
    await clickCanvas(page, [900, 600]);
    if (menu) {
      await page.locator('canvas.interactive').click({ button: 'right', position: { x: 600, y: 350 } });
      await page.locator('.context-menu').getByText('Paste', { exact: true }).click();
    } else {
      await page.mouse.move(600, 400);
      await page.keyboard.press('Control+v');
    }
    await waitFor('the text reaches the file', () => board.load().elements.length === 3);
    await expect(notice(page)).toContainText('The address of an image was left out');
    await sleep(500);
    const { elements } = board.load();
    // The editor makes one text of each block, as it did before there were images.
    expect(elements.map(({ type, originalText }) => [type, originalText])).toEqual([['rectangle', undefined], ['text', 'A title'], ['text', 'Some words']]);
    expect(imageNames(board)).toBeNull();
    expect(foreign, 'the page never asks for the address').toEqual([]);
  });
}

// ---------------------------------------------------------------------------
// D10: the picture and its element, against `prune`
// ---------------------------------------------------------------------------

test('D10 an old picture that is added again counts as changed when its element goes out', async ({ page, dir, launch }) => {
  const board = new BoardFile(dir, 'board-old');
  board.seed([]);
  await expectElementCount(await openBoard(page, await launch(), 'board-old'), 0);
  await give(page, 'paste', { files: [file(png(60, 40, RED))] });
  await waitFor('the first image', () => liveImagesOf(board).length === 1);
  const [name] = imageNames(board) as string[];
  utimesSync(join(imagesFolder(board), name), 1_000_000, 1_000_000);
  await give(page, 'paste', { files: [file(png(60, 40, RED))] });
  await waitFor('the second image', () => liveImagesOf(board).length === 2);
  expect(Date.now() - statSync(join(imagesFolder(board), name)).mtimeMs).toBeLessThan(60_000);
});

// ---------------------------------------------------------------------------
// D7: the complete copy
// ---------------------------------------------------------------------------

test('D7 the complete copy, alone in another directory, opens with its images', async ({ page, dir, makeDir, launch }) => {
  const board = new BoardFile(dir, 'board-full');
  putImage(board, 'shot.png', png(60, 60, RED));
  board.seed([image('shot', 0, 300, 80, 'shot.png'), image('inner', 1, 400, 80, 'inner')], { inner: fileEntry('inner', 'image/png', png(60, 60, GREEN)) });
  const elsewhere = makeDir();
  execFileSync(process.execPath, [CLI, 'export', '--full', board.path, '--out', join(elsewhere, 'the-copy.excalidraw')]);
  await openBoard(page, await launch([], elsewhere), 'the-copy');
  await expectShown(page, RED, 3000);
  await expectShown(page, GREEN, 3000);
  expect(readdirSync(elsewhere)).toEqual(['the-copy.excalidraw']);
});

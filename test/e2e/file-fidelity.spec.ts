// E3, E12, E13: the file is the truth. Displaying never rewrites it, an agent
// edit without a version bump is still shown, and a removal is tombstoned.

import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import {
  BoardFile,
  drawRectangle,
  expect,
  expectElementCount,
  numericAttribute,
  openBoard,
  rectangle,
  ROOT,
  sha256,
  sleep,
  test,
  textElement,
  waitFor,
} from './helpers';

const FIXTURE = join(ROOT, 'test', 'fixtures', 'e2e', 'non-canonical.excalidraw');

test.describe('the file is the truth', () => {
  test('E3 displaying does not rewrite a non-canonical file; an agent write is kept byte for byte', async ({
    page,
    dir,
    launch,
  }) => {
    const board = new BoardFile(dir, 'board-raw');
    copyFileSync(FIXTURE, board.path);
    // Sanity of the fixture: it really is non-canonical.
    const original = readFileSync(board.path, 'utf8');
    expect(original.endsWith('\n'), 'fixture must lack a final newline').toBe(false);
    expect(original.startsWith('{\n    "elements"'), 'fixture must use 4-space indentation').toBe(true);
    const before = board.fingerprint();

    const server = await launch();
    const root = await openBoard(page, server, 'board-raw');
    await expectElementCount(root, 2);
    await page.waitForTimeout(5_000);
    expect(board.fingerprint(), 'opening a board for 5 s must not touch the file').toEqual(before);

    // The agent writes its own bytes (still non-canonical, one more element).
    const parsed = JSON.parse(original);
    parsed.elements.push(rectangle('box-cache', 2, 300, 80));
    const agentText = JSON.stringify(parsed, null, 4);
    board.writeBytes(agentText, 'direct');
    await expectElementCount(root, 3);
    await page.waitForTimeout(1_500);
    expect(board.fingerprint().sha, 'the server must not rewrite what the agent wrote').toBe(sha256(agentText));
  });

  test('E12 an agent edit of an existing element without a version bump is shown, twice in a row', async ({
    page,
    dir,
    makeDir,
    launch,
  }) => {
    const slug = 'board-text';
    const board = new BoardFile(dir, slug);
    const original = [textElement('text-title', 0, 80, 100, 'alpha'), rectangle('box-api', 1, 80, 260)];
    board.seed(original);
    const server = await launch();
    const root = await openBoard(page, server, slug);
    await expectElementCount(root, 2);

    /** What a fresh browser shows for the same bytes, served by an independent server. */
    async function reference(bytes: string): Promise<string> {
      const refDir = makeDir();
      new BoardFile(refDir, slug).writeBytes(bytes, 'direct');
      const refServer = await launch([], refDir);
      const refPage = await page.context().newPage();
      const refRoot = await openBoard(refPage, refServer, slug);
      await expectElementCount(refRoot, 2);
      const shot = await canvasShot(refPage);
      await refPage.close();
      await refServer.stop();
      return shot;
    }

    const shotAlpha = await canvasShot(page);

    // Edit 1: same version, same versionNonce, new text.
    let revision = await numericAttribute(root, 'data-scene-revision');
    const bytesBravo = board.edit((elements) =>
      elements.map((element) => (element.id === 'text-title' ? { ...element, text: 'bravo bravo', originalText: 'bravo bravo' } : element)),
    );
    await expect(root).not.toHaveAttribute('data-scene-revision', String(revision), { timeout: 8_000 });
    const referenceBravo = await reference(bytesBravo);
    expect(referenceBravo, 'the reference render must differ from the original text').not.toBe(shotAlpha);
    await waitFor('the live page shows the first edited text', async () => (await canvasShot(page)) === referenceBravo, 8_000);

    // Edit 2: again without any version bump; it must also show, and stay.
    revision = await numericAttribute(root, 'data-scene-revision');
    const bytesCharlie = board.edit((elements) =>
      elements.map((element) =>
        element.id === 'text-title' ? { ...element, text: 'charlie', originalText: 'charlie' } : element,
      ),
    );
    await expect(root).not.toHaveAttribute('data-scene-revision', String(revision), { timeout: 8_000 });
    const referenceCharlie = await reference(bytesCharlie);
    expect(referenceCharlie, 'the second reference render must differ from the first').not.toBe(referenceBravo);
    await waitFor('the live page shows the second edited text', async () => (await canvasShot(page)) === referenceCharlie, 8_000);
    await sleep(2_000);
    expect(await canvasShot(page), 'the second edit must remain shown').toBe(referenceCharlie);
    expect(board.fingerprint().sha, 'showing agent edits must not rewrite the file').toBe(sha256(bytesCharlie));
  });

  test('E13 an element removed by the agent disappears, and is tombstoned on the next human write', async ({
    page,
    dir,
    launch,
  }) => {
    const board = new BoardFile(dir, 'board-tombstone');
    board.seed([rectangle('box-keep', 0, 60, 80), rectangle('box-old', 1, 60, 220), rectangle('box-other', 2, 60, 360)]);
    const server = await launch();
    const root = await openBoard(page, server, 'board-tombstone');
    await expectElementCount(root, 3);

    // A first human edit makes the server write: the file now carries the current revision.
    await drawRectangle(page, [600, 120], [720, 200]);
    await waitFor('the human rectangle reaches the file', () => board.load().elements.length === 4);
    const revisionRead = board.load().appState.pairsketchRevision;
    expect(typeof revisionRead, 'the server must record appState.pairsketchRevision on its writes').toBe('number');
    await expectElementCount(root, 4);

    // The agent re-reads the file (revision kept as read) and removes one element from the array.
    board.edit((elements) => elements.filter((element) => element.id !== 'box-old'));
    await expectElementCount(root, 3, 8_000);

    // The next human edit persists the removal as a tombstone.
    await drawRectangle(page, [800, 120], [920, 200]);
    // Four elements again in the browser; five entries in the file (the tombstone is one).
    await waitFor('the second human rectangle reaches the file', () => board.load().elements.length === 5);
    const removed = board.load().elements.find((element) => element.id === 'box-old');
    expect(removed, 'the removed element must remain in the file').toBeDefined();
    expect(removed?.isDeleted, 'the removed element must be written as deleted').toBe(true);
    await expectElementCount(root, 4);
  });
});

/** Pixels of the Excalidraw canvas area, as a comparable string. */
async function canvasShot(page: Page): Promise<string> {
  const png = await page.locator('canvas.interactive').screenshot({ animations: 'disabled', caret: 'hide' });
  return png.toString('base64');
}

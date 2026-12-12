// E4, E7: human and agent edit the same board; the lock toggle stops all writes.

import type { Page } from '@playwright/test';
import {
  BoardFile,
  drawRectangle,
  expect,
  expectElementCount,
  openBoard,
  rectangle,
  rootOf,
  sha256,
  test,
  waitFor,
  waitForStableFile,
} from './helpers';

const lockButton = (page: Page) => page.getByRole('button', { name: /^lock board$/i });
const unlockButton = (page: Page) => page.getByRole('button', { name: /^unlock board$/i });

test.describe('merge and lock', () => {
  test('E4 the file ends up with both the agent element and the human rectangle', async ({ page, dir, launch }) => {
    const board = new BoardFile(dir, 'board-merge');
    board.seed([rectangle('box-api', 0, 60, 80), rectangle('box-db', 1, 60, 220)]);
    const server = await launch();
    const root = await openBoard(page, server, 'board-merge');
    await expectElementCount(root, 2);

    // The agent writes and, at once, the human draws: the server must merge on write.
    board.edit((elements) => [...elements, rectangle('box-agent', 2, 300, 80)]);
    await drawRectangle(page, [600, 300], [720, 380]);

    await waitFor(
      'the file holds the agent element and the human rectangle',
      () => {
        const { elements } = board.load();
        const live = elements.filter((element) => element.isDeleted !== true);
        return live.length === 4 && live.some((element) => element.id === 'box-agent');
      },
      8_000,
    );
    const ids = board.load().elements.map((element) => element.id);
    expect(ids).toEqual(expect.arrayContaining(['box-api', 'box-db', 'box-agent']));
    await expectElementCount(root, 4);
  });

  test('E7 the lock toggle: locked means no write from the server, unlocked writes again', async ({
    page,
    dir,
    launch,
  }) => {
    const board = new BoardFile(dir, 'board-lock');
    board.seed([rectangle('box-api', 0, 60, 80), rectangle('box-db', 1, 60, 220)]);
    const server = await launch();
    const root = await openBoard(page, server, 'board-lock');
    await expectElementCount(root, 2);
    await expect(root).toHaveAttribute('data-locked', 'false');

    // Unlocked: a human drawing reaches the file.
    await drawRectangle(page, [600, 300], [720, 380]);
    await waitFor('the first human rectangle reaches the file', () => board.load().elements.length === 3);
    await expectElementCount(root, 3);

    // A drawing fires several onChange events; the client debounces them (SEND_DELAY_MS=100)
    // so a later copy of the same rectangle can leave after the first one was already written
    // (the server writes each burst 120 ms after it arrives). Locking only stops *future*
    // sends, so wait for the file to settle before locking: otherwise that in-flight update
    // is merged with the agent's edit below and the server rewrites the file while locked.
    await waitForStableFile(board, 500);

    // Lock through the interface.
    await lockButton(page).click();
    await expect(root, 'the lock toggle must flip data-locked').toHaveAttribute('data-locked', 'true');

    // Locked: the agent writes, the browser shows it, the server writes nothing.
    const agentBytes = board.edit((elements) => [...elements, rectangle('box-agent', 3, 300, 80)]);
    await expectElementCount(root, 4, 8_000);
    await page.waitForTimeout(1_500);
    expect(board.fingerprint().sha, 'a locked board must never be rewritten by the server').toBe(sha256(agentBytes));

    // Unlock: the next drawing is written again.
    await unlockButton(page).click();
    await expect(root).toHaveAttribute('data-locked', 'false');
    await drawRectangle(page, [800, 300], [920, 380]);
    await waitFor(
      'the human rectangle drawn after unlocking reaches the file',
      () => board.load().elements.length === 5,
      8_000,
    );
    expect(board.load().elements.map((element) => element.id)).toContain('box-agent');
    await expectElementCount(root, 5);
  });

  test('E7 serve --locked starts a locked board that writes nothing', async ({ page, dir, launch }) => {
    const board = new BoardFile(dir, 'board-start-locked');
    const seeded = board.seed([rectangle('box-api', 0, 60, 80)]);
    const server = await launch(['--locked']);
    const root = await openBoard(page, server, 'board-start-locked');
    await expect(rootOf(page)).toHaveAttribute('data-locked', 'true');
    await expectElementCount(root, 1);
    await page.waitForTimeout(1_500);
    expect(board.fingerprint().sha).toBe(sha256(seeded));
  });
});

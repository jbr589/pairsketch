// E11: the board list and the creation form.

import { BoardFile, expect, openBoard, rectangle, rootOf, test, waitFor } from './helpers';

test('E11 the list shows the boards and the form creates a new one', async ({ page, dir, launch }) => {
  new BoardFile(dir, 'board-first').seed([rectangle('box-api', 0, 60, 80)]);
  new BoardFile(dir, 'board-second').seed([rectangle('box-db', 0, 60, 80)]);
  const server = await launch();

  await page.goto(server.url);
  await expect(page.getByRole('link', { name: 'board-first' }).first(), 'first board listed').toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole('link', { name: 'board-second' }).first(), 'second board listed').toBeVisible();

  // Create a board through the form.
  await page.getByRole('textbox', { name: /slug/i }).fill('board-created');
  await page.getByRole('textbox', { name: /title/i }).fill('Created from the form');
  await page.getByRole('button', { name: /create/i }).click();

  const created = new BoardFile(dir, 'board-created');
  await waitFor('the created board exists on disk', () => created.exists(), 8_000);
  const scene = created.load();
  expect(scene.elements, 'a new board starts empty').toEqual([]);
  expect(scene.appState.name, 'the title is stored in the scene appState (name key)').toBe('Created from the form');

  // The new board is reachable: either opened already, or listed.
  await waitFor(
    'the created board is opened or listed',
    async () =>
      (await rootOf(page).getAttribute('data-board')) === 'board-created' ||
      (await page.getByRole('link', { name: 'board-created' }).count()) > 0,
    8_000,
  );

  // A fresh visit lists it, and it opens empty.
  const root = await openBoard(page, server, 'board-created');
  await expect(root).toHaveAttribute('data-element-count', '0');
});

// E5, E6: a loaded or remote scene never enters the undo history, and a remote
// scene never moves the viewport (nor does the viewport reach the file).

import {
  BoardFile,
  drawRectangle,
  expect,
  expectElementCount,
  focusCanvas,
  openBoard,
  rectangle,
  sha256,
  test,
  waitFor,
} from './helpers';

test.describe('undo history and viewport', () => {
  test('E5 undo removes no loaded or remote element and never touches the file', async ({ page, dir, launch }) => {
    const board = new BoardFile(dir, 'board-undo');
    board.seed([rectangle('box-api', 0, 60, 80), rectangle('box-db', 1, 60, 220), rectangle('box-cache', 2, 300, 80)]);
    const server = await launch();
    const root = await openBoard(page, server, 'board-undo');
    await expectElementCount(root, 3);
    const loaded = board.fingerprint();

    // After loading: undo with ctrl and with cmd.
    await focusCanvas(page);
    for (const chord of ['Control+z', 'Meta+z', 'Control+z']) {
      await page.keyboard.press(chord);
      await page.waitForTimeout(250);
    }
    await expectElementCount(root, 3, 2_000);
    expect(board.fingerprint(), 'undo on a loaded scene must not write the file').toEqual(loaded);

    // After a remote scene: the same.
    const agentBytes = board.edit((elements) => [...elements, rectangle('box-agent', 3, 300, 220)]);
    await expectElementCount(root, 4, 8_000);
    await focusCanvas(page);
    for (const chord of ['Control+z', 'Meta+z', 'Control+z']) {
      await page.keyboard.press(chord);
      await page.waitForTimeout(250);
    }
    await expectElementCount(root, 4, 2_000);
    await page.waitForTimeout(1_000);
    expect(board.fingerprint().sha, 'undo on a remote scene must not write the file').toBe(sha256(agentBytes));
  });

  test('E6 a remote scene leaves the viewport alone; the viewport is never persisted', async ({
    page,
    dir,
    launch,
  }) => {
    const board = new BoardFile(dir, 'board-viewport');
    board.seed([rectangle('box-api', 0, 60, 80), rectangle('box-db', 1, 60, 220)]);
    const server = await launch();
    const root = await openBoard(page, server, 'board-viewport');
    await expectElementCount(root, 2);
    const initialViewport = await root.getAttribute('data-viewport');
    expect(initialViewport, 'the root must expose data-viewport').toMatch(/^-?[\d.]+,-?[\d.]+,[\d.]+$/);

    // Scroll, then zoom.
    await page.mouse.move(640, 500);
    await page.mouse.wheel(0, 240);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -300);
    await page.keyboard.up('Control');
    await expect(root, 'scrolling and zooming must change data-viewport').not.toHaveAttribute(
      'data-viewport',
      initialViewport as string,
      { timeout: 5_000 },
    );
    await page.waitForTimeout(500);
    const placed = await root.getAttribute('data-viewport');

    // A remote scene arrives.
    const revision = await root.getAttribute('data-scene-revision');
    board.edit((elements) => [...elements, rectangle('box-agent', 2, 300, 80)]);
    await expectElementCount(root, 3, 8_000);
    await expect(root, 'the remote scene must be applied').not.toHaveAttribute('data-scene-revision', revision as string);
    await page.waitForTimeout(500);
    expect(await root.getAttribute('data-viewport'), 'a remote scene must not move the viewport').toBe(placed);

    // A human edit is written without any view state.
    await drawRectangle(page, [600, 300], [720, 380]);
    await waitFor('the human rectangle reaches the file', () => board.load().elements.length === 4);
    const keys = Object.keys(board.load().appState);
    for (const forbidden of ['scrollX', 'scrollY', 'zoom']) {
      expect(keys, `appState must not persist ${forbidden}`).not.toContain(forbidden);
    }
  });
});

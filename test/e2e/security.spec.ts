// E8, E10: nothing leaves the server origin, the CSP holds, and the token gates the data.

import {
  BoardFile,
  drawRectangle,
  expect,
  expectElementCount,
  openBoard,
  rectangle,
  rootOf,
  sleep,
  test,
  textElement,
  waitFor,
} from './helpers';

// One text element per bundled font family, so every font file is requested.
const FONT_FAMILIES = [1, 2, 3, 5, 6, 7, 8, 9];

test.describe('origin, CSP and token', () => {
  test('E8 no request leaves the server origin, no CSP violation, no console error', async ({ page, dir, launch }) => {
    const board = new BoardFile(dir, 'board-fonts');
    board.seed([
      rectangle('box-api', 0, 60, 80),
      ...FONT_FAMILIES.map((family, slot) =>
        textElement(`text-font-${family}`, slot + 1, 300 + (slot % 4) * 220, 80 + Math.floor(slot / 4) * 90, `Sample ${family}`, {
          fontFamily: family,
        }),
      ),
    ]);
    const server = await launch();

    const foreign: string[] = [];
    page.context().on('request', (request) => {
      const { protocol, origin } = new URL(request.url());
      if (protocol === 'data:' || protocol === 'blob:') return;
      if (origin !== server.origin) foreign.push(request.url());
    });
    const sockets: string[] = [];
    page.on('websocket', (socket) => sockets.push(socket.url()));
    const consoleErrors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('pageerror', (error) => consoleErrors.push(String(error)));
    await page.addInitScript(() => {
      const violations: string[] = [];
      (window as unknown as { __cspViolations: string[] }).__cspViolations = violations;
      document.addEventListener('securitypolicyviolation', (event) => {
        violations.push(`${event.violatedDirective} ${event.blockedURI}`);
      });
    });

    const response = await page.goto(server.url);
    const policy = response?.headers()['content-security-policy'] ?? '';
    expect(policy, 'the application document must carry a CSP').toContain("default-src 'none'");
    expect(policy, 'the CSP must not allow unsafe-eval').not.toContain("'unsafe-eval'");

    // Exercise the app: board list, board, a human edit, an agent edit, lock and unlock.
    const root = await openBoard(page, server, 'board-fonts');
    await expectElementCount(root, 1 + FONT_FAMILIES.length);
    await drawRectangle(page, [600, 400], [720, 480]);
    await waitFor('the human rectangle reaches the file', () => board.load().elements.length === 2 + FONT_FAMILIES.length);
    board.edit((elements) => [...elements, rectangle('box-agent', 12, 60, 400)]);
    await expectElementCount(root, 2 + FONT_FAMILIES.length + 1, 8_000);
    await page.getByRole('button', { name: /^lock board$/i }).click();
    await expect(rootOf(page)).toHaveAttribute('data-locked', 'true');
    await page.getByRole('button', { name: /^unlock board$/i }).click();
    await page.evaluate(() => document.fonts.ready);
    await sleep(1_000);

    const loadedFaces = await page.evaluate(() => [...document.fonts].filter((face) => face.status === 'loaded').length);
    expect(loadedFaces, 'the board uses bundled fonts: at least one must have been loaded locally').toBeGreaterThan(0);
    expect(foreign, 'requests outside the server origin').toEqual([]);
    const serverHost = new URL(server.url).host;
    expect(
      sockets.map((socket) => new URL(socket).host),
      'WebSocket connections must target the server only',
    ).toEqual(sockets.map(() => serverHost));
    expect(sockets.length, 'the app must open a WebSocket to the server').toBeGreaterThan(0);
    const violations = await page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations);
    expect(violations, 'CSP violations').toEqual([]);
    // Chromium deprecates `unload`; the bundled Excalidraw library registers an `unload`
    // listener, so a recent headless shell logs this Permissions-Policy violation against the
    // document. It is not an error from pairsketch: drop exactly this message and keep failing
    // on any other console error. Foreign requests and CSP violations stay strict above.
    const unexpectedConsoleErrors = consoleErrors.filter(
      (message) => message !== 'Permissions policy violation: unload is not allowed in this document.',
    );
    expect(unexpectedConsoleErrors, 'console errors').toEqual([]);
  });

  test('E10 the token in the URL fragment opens the board and is removed from the URL; a wrong token shows nothing', async ({
    page,
    dir,
    launch,
  }) => {
    const board = new BoardFile(dir, 'board-secret');
    board.seed([rectangle('box-api', 0, 60, 80)]);
    const server = await launch();
    expect(server.token, 'a token is active by default (first line carries #token=)').not.toBeNull();
    expect((server.token as string).length, 'a base64url token of 32 random bytes').toBe(43);

    // Right token.
    await page.goto(server.url);
    await expect.poll(() => new URL(page.url()).hash, { message: 'the token fragment must be removed from the URL' }).not.toContain('token');
    const link = page.getByRole('link', { name: 'board-secret' }).first();
    await expect(link, 'the right token lists the boards').toBeVisible({ timeout: 10_000 });
    await link.click();
    const root = rootOf(page);
    await expect(root).toHaveAttribute('data-board', 'board-secret', { timeout: 10_000 });
    await expectElementCount(root, 1);

    // Wrong token, and no token at all: no board data is shown.
    const wrongToken = 'x'.repeat(43);
    for (const url of [`${server.origin}/#token=${wrongToken}`, `${server.origin}/`]) {
      const stranger = await page.context().newPage();
      await stranger.goto(url);
      await stranger.waitForTimeout(2_000);
      await expect(stranger.getByText('board-secret'), `no board name must be shown for ${url.slice(-12)}`).toHaveCount(0);
      await expect(stranger.locator('#pairsketch-root[data-board]')).toHaveCount(0);
      await stranger.close();
    }

    // The token never appears in the server logs after the first line.
    expect(server.logsAfterFirstLine()).not.toContain(server.token as string);
  });
});

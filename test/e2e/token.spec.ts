// Judges for the access token kept in sessionStorage (ADR-015 section 4, plan T2 RC9 sibling):
//   K1 a reload keeps the connection (the fragment is gone from the URL, the list stays),
//   K2 another tab or context has no token (and no board),
//   K3 a stale token (server restarted on the same port with another token) is dropped
//      from the storage and flagged `data-auth="rejected"`,
//   K4 `--no-token` stores nothing,
//   K5 a fresh fragment replaces the stored token,
//   K6 a `sessionStorage` that throws leaves the application working from memory,
//   K7 the token appears in no URL, no server log and no console line.
//
// Contract: the root `#pairsketch-root` of EVERY view (list and board) carries
// `data-auth="ok|missing|rejected"`; the storage key is `pairsketch.token`.
//   ok       = a token is held and the server accepted it,
//   missing  = no token is held and none was accepted (a 401 without a token),
//   rejected = a token was held and the server refused it (it is then removed).

import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { BoardFile, expect, rectangle, rootOf, test, type Server } from './helpers';

const KEY = 'pairsketch.token';
const SLUG = 'board-alpha';

const freshToken = (): string => randomBytes(32).toString('base64url');

const stored = (page: Page): Promise<string | null> => page.evaluate((key) => window.sessionStorage.getItem(key), KEY);

/** The board list must show the seeded board: proof that the authenticated call went through. */
async function expectList(page: Page, why: string): Promise<void> {
  await expect(page.getByRole('link', { name: SLUG }).first(), `${why}: the board list is not shown`).toBeVisible({
    timeout: 15_000,
  });
}

async function expectAuth(page: Page, value: 'ok' | 'missing' | 'rejected', why: string): Promise<void> {
  await expect(rootOf(page), `${why}: #pairsketch-root must carry data-auth="${value}"`).toHaveAttribute(
    'data-auth',
    value,
    { timeout: 15_000 },
  );
}

/** Everything the page lets out that could carry the token (never the Authorization header). */
function watchLeaks(page: Page): { urls: string[]; console: string[] } {
  const urls: string[] = [];
  const consoleLines: string[] = [];
  page.on('request', (request) => urls.push(request.url()));
  page.on('websocket', (socket) => urls.push(socket.url()));
  page.on('framenavigated', (frame) => urls.push(frame.url()));
  page.on('console', (message) => consoleLines.push(message.text()));
  page.on('pageerror', (error) => consoleLines.push(String(error.message)));
  return { urls, console: consoleLines };
}

test.describe('access token in sessionStorage', () => {
  test('K1 a reload keeps the connection: no fragment in the URL, the list and the board stay', async ({
    page,
    dir,
    launch,
  }) => {
    new BoardFile(dir, SLUG).seed([rectangle('box-api', 0, 60, 80)]);
    const server = await launch();
    expect(server.token, 'the server must print a token by default').not.toBeNull();
    await page.goto(server.url);
    await expectList(page, 'first load');
    await expectAuth(page, 'ok', 'first load');
    expect(page.url(), 'the token fragment must be removed from the address bar').not.toContain('token');
    expect(await stored(page), 'the token must be kept in sessionStorage').toBe(server.token);

    await page.reload();
    await expectList(page, 'after F5');
    await expectAuth(page, 'ok', 'after F5');
    expect(page.url(), 'no fragment after a reload').not.toContain('token');

    // The same on a board view (the live connection needs the token too).
    await page.getByRole('link', { name: SLUG }).first().click();
    const root = rootOf(page);
    await expect(root).toHaveAttribute('data-board', SLUG, { timeout: 15_000 });
    await expectAuth(page, 'ok', 'board view');
    await page.reload();
    await expect(root, 'F5 on a board must reopen it').toHaveAttribute('data-board', SLUG, { timeout: 15_000 });
    await expect(root, 'F5 on a board must reconnect with the stored token').toHaveAttribute(
      'data-element-count',
      '1',
      { timeout: 15_000 },
    );
    await expectAuth(page, 'ok', 'board view after F5');
  });

  test('K2 another tab or another context has no token and sees no board', async ({ page, browser, dir, launch }) => {
    new BoardFile(dir, SLUG).seed([rectangle('box-api', 0, 60, 80)]);
    const server = await launch();
    await page.goto(server.url);
    await expectList(page, 'first tab');

    const sameContext = await page.context().newPage();
    await sameContext.goto(`${server.origin}/`);
    await expectAuth(sameContext, 'missing', 'second tab');
    expect(await stored(sameContext), 'a second tab must not inherit the token').toBeNull();
    await expect(sameContext.getByRole('link', { name: SLUG }), 'a second tab must not list the boards').toHaveCount(0);

    const other = await browser.newContext();
    try {
      const otherPage = await other.newPage();
      await otherPage.goto(`${server.origin}/`);
      await expectAuth(otherPage, 'missing', 'second context');
      expect(await stored(otherPage), 'another context must not have the token').toBeNull();
      await expect(otherPage.getByRole('link', { name: SLUG }), 'another context must not list the boards').toHaveCount(0);
    } finally {
      await other.close();
    }
    await sameContext.close();
  });

  test('K3 a stale token (server restarted on the same port with another token) is dropped and flagged rejected', async ({
    page,
    dir,
    makeDir,
    launch,
  }) => {
    new BoardFile(dir, SLUG).seed([rectangle('box-api', 0, 60, 80)]);
    const tokenDir = makeDir();
    const first = freshToken();
    const second = freshToken();
    writeFileSync(join(tokenDir, 'first'), first);
    writeFileSync(join(tokenDir, 'second'), second);

    const before = await launch(['--token-file', join(tokenDir, 'first')]);
    expect(before.token).toBe(first);
    await page.goto(before.url);
    await expectList(page, 'first server');
    await expectAuth(page, 'ok', 'first server');
    expect(await stored(page)).toBe(first);

    const port = new URL(before.origin).port;
    await before.stop();
    const after = await launch(['--token-file', join(tokenDir, 'second'), '--port', port]);
    expect(after.origin, 'the restarted server must reuse the port').toBe(before.origin);
    expect(after.token).toBe(second);

    await page.reload();
    await expectAuth(page, 'rejected', 'stale token');
    expect(await stored(page), 'a rejected token must be removed from the storage').toBeNull();
    await expect(page.getByRole('link', { name: SLUG }), 'a rejected token lists no board').toHaveCount(0);

    // With nothing stored any more, the next load is simply "missing" (never rejected again).
    await page.reload();
    await expectAuth(page, 'missing', 'after the storage was emptied');
  });

  test('K4 --no-token stores nothing', async ({ page, dir, launch }) => {
    new BoardFile(dir, SLUG).seed([rectangle('box-api', 0, 60, 80)]);
    const server = await launch(['--no-token']);
    expect(server.token, '--no-token must print no token fragment').toBeNull();
    await page.goto(server.url);
    await expectList(page, '--no-token');
    await expect(rootOf(page), 'no token and no refusal: never "rejected"').not.toHaveAttribute('data-auth', 'rejected');
    await expect(rootOf(page)).toHaveAttribute('data-auth', /^(ok|missing)$/);
    const lengths = await page.evaluate(() => ({ session: window.sessionStorage.length, local: window.localStorage.length }));
    expect(lengths, '--no-token must write nothing to the storage').toEqual({ session: 0, local: 0 });
    await page.reload();
    await expectList(page, '--no-token after F5');
    expect(await stored(page)).toBeNull();
  });

  test('K5 a fresh fragment replaces the stored token', async ({ page, dir, makeDir, launch }) => {
    new BoardFile(dir, SLUG).seed([rectangle('box-api', 0, 60, 80)]);
    const tokenDir = makeDir();
    const first = freshToken();
    const second = freshToken();
    writeFileSync(join(tokenDir, 'first'), first);
    writeFileSync(join(tokenDir, 'second'), second);

    const before = await launch(['--token-file', join(tokenDir, 'first')]);
    await page.goto(before.url);
    await expectList(page, 'first server');
    expect(await stored(page)).toBe(first);

    const port = new URL(before.origin).port;
    await before.stop();
    const after = await launch(['--token-file', join(tokenDir, 'second'), '--port', port]);
    expect(after.origin).toBe(before.origin);

    // Leave the page (same tab, same storage), then come back with the new fragment.
    await page.goto('about:blank');
    await page.goto(after.url);
    await expectList(page, 'fresh fragment');
    await expectAuth(page, 'ok', 'fresh fragment over a stale stored token');
    expect(await stored(page), 'the fresh fragment must replace the stored token').toBe(second);
    expect(page.url()).not.toContain('token');
  });

  test('K6 a sessionStorage that throws: the application works from memory', async ({ page, dir, launch }) => {
    new BoardFile(dir, SLUG).seed([rectangle('box-api', 0, 60, 80), rectangle('box-db', 1, 60, 220)]);
    const failures: string[] = [];
    page.on('pageerror', (error) => failures.push(error.message));
    await page.addInitScript(() => {
      Object.defineProperty(window, 'sessionStorage', {
        configurable: true,
        get() {
          throw new DOMException('storage denied', 'SecurityError');
        },
      });
    });
    const server = await launch();
    await page.goto(server.url);
    await expectList(page, 'storage denied');
    await expectAuth(page, 'ok', 'storage denied');

    // Moving inside the page keeps the in-memory token: the live connection works.
    await page.getByRole('link', { name: SLUG }).first().click();
    const root = rootOf(page);
    await expect(root).toHaveAttribute('data-board', SLUG, { timeout: 15_000 });
    await expect(root, 'the board must load with an in-memory token').toHaveAttribute('data-element-count', '2', {
      timeout: 15_000,
    });
    await expectAuth(page, 'ok', 'board view, storage denied');
    expect(failures, 'a throwing storage must not raise an uncaught error').toEqual([]);
  });

  test('K7 the token appears in no URL, no server log and no console line', async ({ page, dir, launch }) => {
    new BoardFile(dir, SLUG).seed([rectangle('box-api', 0, 60, 80)]);
    const server: Server = await launch();
    const token = server.token as string;
    expect(token, 'the server must print a token by default').toBeTruthy();
    const seen = watchLeaks(page);
    const visited: string[] = [];
    const note = () => visited.push(page.url());

    await page.goto(server.url);
    await expectList(page, 'first load');
    note();
    await page.getByRole('link', { name: SLUG }).first().click();
    await expect(rootOf(page)).toHaveAttribute('data-board', SLUG, { timeout: 15_000 });
    await expect(rootOf(page)).toHaveAttribute('data-element-count', '1', { timeout: 15_000 });
    note();
    await page.reload();
    await expect(rootOf(page)).toHaveAttribute('data-element-count', '1', { timeout: 15_000 });
    note();
    await page.goto(`${server.origin}/#/`);
    await expectList(page, 'back on the list');
    note();

    const leaks = await page.evaluate(() => ({
      resources: performance.getEntriesByType('resource').map((entry) => entry.name),
      links: Array.from(document.querySelectorAll('a[href]')).map((anchor) => (anchor as HTMLAnchorElement).href),
      location: window.location.href,
      referrer: document.referrer,
      localStorage: Object.entries(window.localStorage).flat(),
      cookie: document.cookie,
    }));
    const everything = {
      visited,
      // The printed address itself carries the fragment by design: it is the one URL left out.
      requests: seen.urls.filter((url) => url !== server.url),
      resources: leaks.resources,
      links: leaks.links,
      location: leaks.location,
      referrer: leaks.referrer,
      console: seen.console,
      localStorage: leaks.localStorage,
      cookie: leaks.cookie,
      serverLog: server.logsAfterFirstLine(),
    };
    const hits = Object.entries(everything)
      .filter(([, value]) => JSON.stringify(value).includes(token))
      .map(([name]) => name);
    expect(hits, 'the token leaked into: ' + hits.join(', ')).toEqual([]);
    expect(seen.urls.length, 'the watch saw no request: the judge is blind').toBeGreaterThan(3);
  });
});

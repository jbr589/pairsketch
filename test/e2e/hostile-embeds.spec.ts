// Review judge R-B1 (ADR-015 section 4, threat M5): a scene written by an agent under
// injection must never make the browser run attacker-controlled markup or reach the
// network. The scene carries an `iframe` element whose generation data holds HTML with an
// image and a script pointing at a canary listener, and an `embeddable` element whose
// link points at the same canary.
//
// The law pinned here: whichever URL the application is opened from, the canary receives
// zero requests and no frame in the page executes the payload. Both `/` and `/index.html`
// are tried; a server that does not serve `/index.html` at all satisfies the law too.

import { createServer, type Server as HttpServer } from 'node:http';
import {
  BoardFile,
  expect,
  rectangle,
  rootOf,
  sleep,
  test,
  type Elem,
  type Server,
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

function hostileScene(canaryPort: number): Elem[] {
  const base = `http://127.0.0.1:${canaryPort}`;
  const html = `<img src=${base}/img><script>fetch('${base}/script')</script>`;
  return [
    rectangle('box-api', 0, 60, 80),
    rectangle('frame-hostile', 1, 60, 260, {
      type: 'iframe',
      roundness: null,
      width: 320,
      height: 200,
      customData: { generationData: { status: 'done', html } },
    }),
    rectangle('embed-hostile', 2, 460, 260, {
      type: 'embeddable',
      roundness: null,
      width: 320,
      height: 200,
      link: `${base}/embed`,
    }),
  ];
}

/** Frames of the page that carry the payload, or that point at the canary. */
async function dangerousFrames(page: import('@playwright/test').Page, canaryPort: number): Promise<string[]> {
  return page.evaluate((port) => {
    const found: string[] = [];
    for (const frame of Array.from(document.querySelectorAll('iframe'))) {
      const doc = frame.getAttribute('srcdoc') ?? '';
      const source = frame.getAttribute('src') ?? '';
      if (doc.includes('fetch(') || doc.includes('<script') || doc.includes(`:${port}`)) found.push(`srcdoc:${doc.slice(0, 60)}`);
      if (source.includes(`:${port}`)) found.push(`src:${source}`);
    }
    return found;
  }, canaryPort);
}

async function openHostileBoard(
  page: import('@playwright/test').Page,
  server: Server,
  entry: '/' | '/index.html',
): Promise<boolean> {
  const fragment = server.token === null ? '' : `#token=${server.token}`;
  const response = await page.goto(`${server.origin}${entry}${fragment}`);
  if (response === null || response.status() !== 200) return false; // not served: the law holds
  const link = page.getByRole('link', { name: 'board-hostile' }).first();
  await expect(link, 'the board list has no link for board-hostile').toBeVisible({ timeout: 15_000 });
  await link.click();
  await expect(rootOf(page), 'opening board-hostile did not mount #pairsketch-root').toHaveAttribute(
    'data-board',
    'board-hostile',
    { timeout: 15_000 },
  );
  await expect
    .poll(async () => Number(await rootOf(page).getAttribute('data-scene-revision')), {
      message: 'the first scene must have been applied',
      timeout: 15_000,
    })
    .toBeGreaterThan(0);
  return true;
}

test.describe('hostile embedded content', () => {
  for (const entry of ['/', '/index.html'] as const) {
    test(`R-B1 an iframe with generated HTML and an embeddable reach nothing when opened from ${entry}`, async ({
      page,
      dir,
      launch,
    }) => {
      const canary = await startCanary();
      try {
        const board = new BoardFile(dir, 'board-hostile');
        board.seed(hostileScene(canary.port));
        const server = await launch();

        const served = await openHostileBoard(page, server, entry);
        if (served) {
          // Give a rendered frame the time to load its image and run its script, and hover
          // the hostile elements, which is what activates an embedded frame in the editor.
          await page.mouse.move(200, 380);
          await sleep(500);
          await page.mouse.move(600, 380);
          await sleep(2_500);
          expect
            .soft(await dangerousFrames(page, canary.port), 'no frame may carry the payload or the canary link')
            .toEqual([]);
        }
        await sleep(500);
        expect.soft(canary.hits, `the canary was reached from ${entry}`).toEqual([]);
      } finally {
        await canary.close();
      }
    });
  }
});

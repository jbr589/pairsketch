// E1, E2: latency from "the agent writes the file" to "the element is visible".
// Durations use the monotonic clock (see the timing calls below), never the wall clock.

import type { Locator, Page } from '@playwright/test';
import {
  BoardFile,
  canonical,
  expect,
  median,
  numericAttribute,
  openBoard,
  p95,
  rectangle,
  test,
} from './helpers';

const WRITES = 20;

/** 20 agent writes, one element each, alternating rename and in-place writes. */
async function measureLatencies(page: Page, board: BoardFile, root: Locator): Promise<number[]> {
  const { elements: initial, appState, files } = board.load();
  const elements = [...initial];
  let visible = elements.length;
  let revision = await numericAttribute(root, 'data-scene-revision');
  const samples: number[] = [];
  for (let i = 0; i < WRITES; i += 1) {
    elements.push(rectangle(`box-latency-${i}`, initial.length + i, 300 + (i % 5) * 160, 60 + Math.floor(i / 5) * 100));
    const text = canonical(elements, appState, files);
    const started = performance.now();
    board.writeBytes(text, i % 2 === 0 ? 'rename' : 'direct');
    visible += 1;
    await page.waitForFunction(
      ({ count, after }) => {
        const root = document.querySelector('#pairsketch-root');
        return (
          root !== null &&
          Number(root.getAttribute('data-element-count')) === count &&
          Number(root.getAttribute('data-scene-revision')) > after
        );
      },
      { count: visible, after: revision },
      { polling: 10, timeout: 15_000 },
    );
    samples.push(performance.now() - started);
    revision = await numericAttribute(root, 'data-scene-revision');
  }
  return samples;
}

test.describe('latency, agent write to visible element', () => {
  test('E1 with the native watch: p95 <= 1500 ms over 20 writes', async ({ page, dir, launch }) => {
    const board = new BoardFile(dir, 'board-latency');
    board.seed([rectangle('box-api', 0, 60, 80), rectangle('box-db', 1, 60, 220)]);
    const server = await launch();
    const root = await openBoard(page, server, 'board-latency');
    await expect(root).toHaveAttribute('data-element-count', '2');

    const samples = await measureLatencies(page, board, root);
    console.log(`E1 watch: median=${median(samples).toFixed(0)} ms, p95=${p95(samples).toFixed(0)} ms (n=${samples.length})`);
    expect(p95(samples), 'p95 of the 20 write-to-visible latencies (ms)').toBeLessThanOrEqual(1500);
  });

  test('E2 with --no-watch --poll-interval 1000: p95 <= 2000 ms over 20 writes', async ({ page, dir, launch }) => {
    const board = new BoardFile(dir, 'board-polling');
    board.seed([rectangle('box-api', 0, 60, 80), rectangle('box-db', 1, 60, 220)]);
    const server = await launch(['--no-watch', '--poll-interval', '1000']);
    const root = await openBoard(page, server, 'board-polling');
    await expect(root).toHaveAttribute('data-element-count', '2');

    const samples = await measureLatencies(page, board, root);
    console.log(`E2 polling: median=${median(samples).toFixed(0)} ms, p95=${p95(samples).toFixed(0)} ms (n=${samples.length})`);
    expect(p95(samples), 'p95 of the 20 write-to-visible latencies (ms)').toBeLessThanOrEqual(2000);
  });
});

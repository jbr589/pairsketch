// An agent draws on a board and sees what it drew: the real `pairsketch mcp`, `serve` and a real
// tab, when nothing watches the file.

import {
  agentTest, BoardFile, drawRectangle, type Elem, expect, expectColour, expectElementCount, openShown, rootOf, waitFor, waitForStableFile, WHITE,
} from './helpers';
import { BLUE, GREEN, RED } from '../fixtures/unit/pictures.mjs';

const BLIND = ['--no-watch', '--poll-interval', '60000'];
const hex = (colour: readonly number[]) => `#${colour.map((value) => value.toString(16).padStart(2, '0')).join('')}`;
const filled = (colour: readonly number[]) => ({ stroke: hex(colour), background: hex(colour) });

/** Calls a tool that writes on the board "alpha", and gives what it says. */
const test = agentTest.extend<{ draw: (name: string, input: Elem) => Promise<string> }>({
  draw: async ({ call }, use) => {
    await use(async (name, input) => {
      const { content, isError } = await call(name, { slug: 'alpha', ...input });
      expect(isError, JSON.stringify(content)).not.toBe(true);
      return content[0].text;
    });
  },
});

test('D7 what a tool just added, changed or erased is in the next picture', async ({ page, dir, launch, draw, look }) => {
  await draw('create_board', { title: 'Plan' });
  const root = await openShown(page, await launch(BLIND), 'alpha');
  await draw('add_elements', {
    elements: [
      { type: 'rect', id: 'red', x: 0, y: 0, width: 140, height: 70, ...filled(RED) }, { type: 'ellipse', id: 'blue', x: 300, y: 0, width: 140, height: 70, ...filled(BLUE) },
      { type: 'arrow', id: 'link', from: 'red', to: 'blue', stroke: hex(GREEN) },
    ],
  });
  const isGreen = ([red, green, blue]: number[]) => green - Math.max(red, blue) > 60;
  const added = await look();
  expect([added.left, added.top, added.scale]).toEqual([-40, -40, 2]);
  expectColour(added.on(70, 35), RED, 'the rectangle');
  expectColour(added.on(370, 35), BLUE, 'the ellipse');
  expectColour(added.on(302, 3), WHITE, 'the corner of the ellipse');
  expect(added.along([220, 20], [220, 50]).some(isGreen), 'the arrow between them').toBe(true);
  await expectElementCount(root, 3);

  expect(await draw('change_elements', { changes: [{ id: 'blue', y: 400, ...filled(GREEN) }, { id: 'red', width: 200 }] })).toContain('Arrows that followed: "link".');
  const changed = await look();
  expectColour(changed.on(370, 435), GREEN, 'the ellipse, where it went, with its new colour');
  expectColour(changed.on(370, 35), WHITE, 'where it was');
  expectColour(changed.on(180, 35), RED, 'the rectangle, wider');
  expect(changed.along([200, 235], [270, 235]).some(isGreen), 'the arrow goes to where the ellipse is').toBe(true);
  expect(changed.along([220, 20], [220, 50]).some(isGreen), 'and no more to where it was').toBe(false);

  await draw('erase_elements', { ids: ['red', 'link'] });
  const erased = await look();
  expect([erased.left, erased.top], 'only the ellipse is left').toEqual([260, 360]);
  expectColour(erased.on(370, 435), GREEN, 'the ellipse');
  await expectElementCount(root, 1);
});

test('D3 a label that is changed is drawn inside its shape, which grew for it', async ({ page, dir, launch, draw, look }) => {
  await draw('create_board', {});
  await openShown(page, await launch(BLIND), 'alpha');
  // The outline is drawn by hand from a random seed, and its corners may reach the columns read below:
  // a red one is not taken for the text, which stays dark.
  await draw('add_elements', { elements: [{ type: 'rect', id: 'box', x: 0, y: 0, label: 'API', stroke: hex(RED) }] });
  await draw('change_elements', { changes: [{ id: 'box', label: 'A MUCH WIDER LABEL\nON TWO LINES' }] });
  const { width, height } = new BoardFile(dir, 'alpha').load().elements[0];
  expect(width).toBeGreaterThan(160);
  const seen = await look();
  const inked = (x: number) => seen.along([x, 6], [x, height - 6]).some((pixel) => pixel[0] < 128);
  const columns = Array.from({ length: Math.round(width) - 12 }, (_, n) => n + 6).filter(inked);
  expect(columns.length, 'the text is there').toBeGreaterThan(100);
  expect(columns[0], 'a margin on the left').toBeGreaterThan(8);
  expect(columns.at(-1), 'a margin on the right').toBeLessThan(width - 8);
  expect(Math.abs((columns[0] + (columns.at(-1) as number)) / 2 - width / 2), 'centred').toBeLessThan(6);
});

test('D8 what the human draws in the page while the agent draws is in the file, and still there once the tab is opened again', async ({ page, dir, launch, draw }) => {
  await draw('create_board', {});
  const server = await launch(BLIND);
  await openShown(page, server, 'alpha');
  const board = new BoardFile(dir, 'alpha');
  const agent = (async () => {
    for (let n = 0; n < 20; n += 1) await draw('add_elements', { elements: [{ type: 'rect', id: `agent-${n}`, x: 200 * n, y: 900 }] });
  })();
  await drawRectangle(page, [300, 300], [420, 380]);
  await agent;
  const drawn = () => board.load().elements.filter(({ id }) => !id.startsWith('agent-'));
  await waitFor('the shape of the human in the file', () => drawn().length === 1);
  await waitForStableFile(board, 600);
  const [{ id }] = drawn();
  expect(board.load().elements.length).toBe(21);
  await page.goto('about:blank');
  await openShown(page, server, 'alpha');
  await expectElementCount(rootOf(page), 21);
  await waitForStableFile(board, 600);
  const { elements } = board.load();
  expect(elements.length).toBe(21);
  expect(elements.find((element) => element.id === id)?.isDeleted).toBe(false);
});

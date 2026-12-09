#!/usr/bin/env node
// `node scripts/demo-record.mjs <run-dir>`: records the user side of the README demo, in real
// time, and nothing else. The agent side is a separate, real agent session.
//
// 1. Serves an empty board with the real `pairsketch serve` and opens it in Chromium.
// 2. Playwright performs real gestures: draws a rectangle, writes "draw me something" in it.
// 3. Once the request is in the file, writes <run-dir>/prompt-ready-1.json and only watches:
//    start an agent session then, giving it only the board file path and the documentation
//    (skill/SKILL.md, README.md). This script never writes the board during an agent round.
// 4. When that session ends, create <run-dir>/agent-done-1. Then either write
//    <run-dir>/request-2.json ({ "text": "line one\\nline two", "x": ..., "y": ... }, canvas
//    coordinates) to have the scripted user leave a note in the margin with the text tool, and
//    run a second fresh agent session (prompt-ready-2.json, agent-done-2), and so on; or create
//    <run-dir>/finish. The script then saves capture.webm, events.json (seconds since the start
//    of the recording) and frame-check.json.
//
// Then `scripts/demo-encode.mjs` builds the video and the GIF with honest speed labels.
// Needs the built app (`npm run build`) and Playwright's Chromium.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';

const repo = fileURLToPath(new URL('..', import.meta.url));
const run = process.argv[2] && path.resolve(process.argv[2]);
if (!run) throw new Error('usage: node scripts/demo-record.mjs <run-dir>');
const boards = `${run}/boards`;
mkdirSync(boards, { recursive: true });
const slug = 'sketch';
const file = `${boards}/${slug}.excalidraw`;
const cli = path.join(repo, 'src/cli/pairsketch.mjs');
const load = () => JSON.parse(readFileSync(file, 'utf8'));
const live = () => load().elements.filter(e => !e.isDeleted);
const events = [];
let t0 = 0;
const mark = (name, extra = {}) => {
  const event = { name, t: (Date.now() - t0) / 1000, ...extra };
  events.push(event);
  console.log(JSON.stringify(event));
};

execFileSync(process.execPath, [cli, 'new', slug, '--dir', boards, '--title', 'Sketch']);
const server = spawn(process.execPath, [cli, 'serve', '--dir', boards, '--port', '0'], { cwd: repo });
const url = await new Promise((resolve, reject) => {
  createInterface({ input: server.stdout }).once('line', line => resolve(line.match(/http:\/\/\S+$/)?.[0]));
  server.once('exit', code => reject(new Error(`pairsketch serve exited: ${code}`)));
});

const css = `
body { margin:0; background:#101f2a; }
#root { position:fixed; left:40px; top:70px; width:1200px; height:580px; border-radius:14px; overflow:hidden; }
#pairsketch-root { height:100%; min-height:0; }
#film { position:fixed; inset:0; z-index:2000; pointer-events:none; font-family:Ubuntu Sans,Ubuntu,sans-serif; color:#f8f2de; }
#film .brand { position:absolute; top:20px; left:40px; display:flex; align-items:center; gap:12px; font-size:24px; font-weight:700; letter-spacing:-.4px; }
#film .mark { display:grid; place-items:center; width:30px; height:30px; background:#ffd184; color:#101f2a; border-radius:9px; font-size:19px; }
#film .clock { position:absolute; top:24px; right:40px; font-size:15px; color:#b8e4d7; font-variant-numeric:tabular-nums; letter-spacing:.5px; }
#film .caption { position:absolute; left:40px; bottom:22px; color:#f4ead3; font-size:22px; font-weight:600; display:flex; align-items:center; gap:13px; }
#film .actor { color:#ffd184; border:1px solid #6c6045; border-radius:5px; font-size:12px; letter-spacing:1.6px; padding:5px 8px; }
#film .cursor { position:absolute; height:23px; width:19px; transform:translate(-3px,-2px); filter:drop-shadow(0 1px 2px #101f2a90); }
#film .cover { position:absolute; inset:0; display:grid; align-content:center; padding:0 115px; background:radial-gradient(ellipse at 80% 45%,#294c58,#101f2a 64%); transition:opacity .3s; }
#film .cover.hide { opacity:0; }
#film h1 { margin:0; font-size:96px; line-height:1; letter-spacing:-4px; color:#ffd184; }
#film .cover p { margin:22px 0 0; font-size:30px; }
`;
const html = `
<div class="brand"><span class="mark">✦</span> pairsketch</div>
<div class="clock"></div>
<div class="caption"><span class="actor"></span><span class="message"></span></div>
<svg class="cursor" viewBox="0 0 21 25" hidden><path fill="#f3a55e" stroke="#122330" stroke-width="1.5" d="M2 1L19 15L12 16L10 23Z"/></svg>
<div class="cover"><h1>pairsketch</h1><p>A human in the browser, an agent in the file.</p></div>`;

let browser;
try {
  browser = await chromium.launch();
  const size = { width: 1280, height: 720 };
  const context = await browser.newContext({ viewport: size, recordVideo: { dir: run, size }, bypassCSP: true });
  const page = await context.newPage();
  t0 = Date.now();
  const video = page.video();
  await page.goto(url);
  await page.getByRole('link', { name: /Sketch/ }).click();
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.addStyleTag({ content: css });
  await page.evaluate(({ markup, start }) => {
    const film = document.createElement('div');
    film.id = 'film';
    film.innerHTML = markup;
    document.body.append(film);
    // Wall-clock time since the recording started: it speeds up with the video, so it shows any speed-up.
    const clock = film.querySelector('.clock');
    const tick = () => {
      const s = Math.floor((Date.now() - start) / 1000);
      clock.textContent = `real time ${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    };
    tick();
    setInterval(tick, 200);
    addEventListener('pointermove', ({ clientX, clientY }) => {
      const cursor = film.querySelector('.cursor');
      cursor.style.left = `${clientX}px`;
      cursor.style.top = `${clientY}px`;
      cursor.hidden = false;
    });
  }, { markup: html, start: t0 });
  const caption = (actor, message) => page.evaluate(({ actor, message }) => {
    document.querySelector('#film .actor').textContent = actor;
    document.querySelector('#film .message').textContent = message;
  }, { actor, message });
  mark('cover');
  await caption('YOU', 'Draw a rectangle on the canvas.');
  await wait(2200);
  await page.locator('.cover').evaluate(el => el.classList.add('hide'));
  mark('user-start');
  await wait(600);

  const box = await page.locator('canvas.interactive').boundingBox();
  const move = (x, y) => page.mouse.move(box.x + x, box.y + y, { steps: 12 });
  const click = (x, y) => page.mouse.click(box.x + x, box.y + y);
  await page.getByTestId('toolbar-rectangle').hover();
  await wait(300);
  await page.getByTestId('toolbar-rectangle').click();
  await move(920, 110);
  await page.mouse.down();
  await move(720, 220);
  await move(500, 330);
  await move(280, 470);
  await page.mouse.up();
  await expect.poll(() => live()[0]?.width ?? 0).toBeGreaterThan(600);
  await click(1080, 240);
  await wait(800);

  await caption('YOU', 'Write a request inside it.');
  await move(600, 290);
  await page.mouse.dblclick(box.x + 600, box.y + 290);
  await expect(page.locator('textarea.excalidraw-wysiwyg')).toBeFocused();
  const words = 'draw me something';
  await page.keyboard.type(words, { delay: 90 });
  await click(1080, 240);
  await expect.poll(() => live().some(e => e.text === words)).toBe(true);
  const hideCursor = () => page.locator('#film .cursor').evaluate(el => { el.style.display = 'none'; });
  const showCursor = () => page.locator('#film .cursor').evaluate(el => { el.style.display = ''; });
  await hideCursor();
  const rectangle = load().elements.find(e => e.type === 'rectangle');
  writeFileSync(`${run}/rectangle-before.json`, JSON.stringify(rectangle, null, 2));

  // One agent round: from here until <run>/agent-done-<round>, this script only reads the file.
  const agentRound = async (round, promptId) => {
    const before = load();
    // What a viewer can see of an element: an edit that keeps `version` still counts.
    const look = e => JSON.stringify([e.type, e.x, e.y, e.width, e.height, e.angle, e.points, e.strokeColor,
      e.backgroundColor, e.fillStyle, e.strokeWidth, e.text, e.isDeleted]);
    const seen = new Map(before.elements.map(e => [e.id, look(e)]));
    mark(`prompt-ready-${round}`, { file });
    writeFileSync(`${run}/prompt-ready-${round}.json`, JSON.stringify({ file, t: events.at(-1).t }));
    await caption('AGENT', round === 1
      ? 'A fresh agent session is given only the path of this file.'
      : 'Another fresh agent session gets the same file path, nothing else.');
    let erased = false;
    let count = 0;
    while (!existsSync(`${run}/agent-done-${round}`)) {
      await wait(250);
      let scene;
      try { scene = load(); } catch { continue; }
      const note = scene.elements.find(e => e.id === promptId);
      if (!erased && (!note || note.isDeleted)) {
        erased = true;
        mark(`erased-${round}`);
        await caption('AGENT', `It read the ${round === 1 ? 'request' : 'note'} in the file, and erased it.`);
      }
      const touched = scene.elements.filter(e => e.id !== promptId && e.id !== rectangle.id
        && (seen.has(e.id) ? seen.get(e.id) !== look(e) : !e.isDeleted));
      if (touched.length !== count) {
        count = touched.length;
        mark(`changes-${round}`, { count, ids: touched.map(e => e.id) });
        const named = touched.slice(0, 3).map(e => `"${e.id}"`).join(', ');
        await caption('AGENT', round === 1
          ? `Now it draws, element by element: ${count} so far.`
          : `Now it edits the drawing: ${named}${count > 3 ? '…' : ''}.`);
      }
    }
    mark(`agent-done-${round}`, { count });
  };

  const first = load().elements.find(e => e.text === words);
  await agentRound(1, first.id);

  // Further rounds: <run>/request-<n>.json ({ "text", "x", "y" }, canvas coordinates) asks the
  // scripted user for a note in the margin; <run>/finish ends the recording.
  for (let round = 2; ; round++) {
    await caption('YOU', 'You look at the drawing.');
    const request = `${run}/request-${round}.json`;
    while (!existsSync(request) && !existsSync(`${run}/finish`)) await wait(250);
    if (!existsSync(request)) break;
    const { text, x, y } = JSON.parse(readFileSync(request, 'utf8'));
    mark(`request-${round}`);
    await caption('YOU', 'Ask for a change, with a note in the margin.');
    await showCursor();
    await page.getByTestId('toolbar-text').hover();
    await wait(300);
    await page.getByTestId('toolbar-text').click();
    await move(x, y);
    await click(x, y);
    await expect(page.locator('textarea.excalidraw-wysiwyg')).toBeFocused();
    const lines = text.split('\n');
    for (const [i, line] of lines.entries()) {
      if (i > 0) await page.keyboard.press('Enter');
      await page.keyboard.type(line, { delay: 90 });
    }
    await page.keyboard.press('Escape');
    await click(1100, 420);
    await expect(page.getByRole('dialog'), 'no dialog may cover the board').toHaveCount(0);
    await expect.poll(() => live().find(e => e.type === 'text' && e.text === text)?.id ?? null).not.toBeNull();
    await hideCursor();
    const note = live().find(e => e.type === 'text' && e.text === text);
    await agentRound(round, note.id);
  }

  await wait(1500);
  const after = live();
  const frame = after.find(e => e.id === rectangle.id);
  const changed = ['x', 'y', 'width', 'height', 'angle', 'strokeColor', 'backgroundColor', 'strokeWidth', 'strokeStyle', 'roughness', 'fillStyle']
    .filter(key => frame?.[key] !== rectangle[key]);
  const frames = after.filter(e => e.id !== rectangle.id && e.type === 'rectangle'
    && e.width >= rectangle.width * 0.9 && e.height >= rectangle.height * 0.9);
  const check = { frameKept: !!frame && changed.length === 0, changed, extraFrames: frames.map(e => e.id), elements: after.length };
  writeFileSync(`${run}/frame-check.json`, JSON.stringify(check, null, 2));
  await caption('', 'Same canvas: you draw in the browser, the agent edits the file.');
  await page.locator('#film .actor').evaluate(el => { el.hidden = true; });
  mark('outro');
  await wait(3500);
  mark('end');
  await page.screenshot({ path: `${run}/final.png` });
  await context.close();
  await video.saveAs(`${run}/capture.webm`);
  writeFileSync(`${run}/events.json`, JSON.stringify(events, null, 2));
  execFileSync(process.execPath, [cli, 'lint', '--check', file], { stdio: 'inherit' });
} finally {
  await browser?.close();
  server.kill();
}

#!/usr/bin/env node
// `FFMPEG=<ffmpeg> node scripts/demo-encode.mjs <run-dir> [--target <seconds>]`: turns a
// recording made by `scripts/demo-record.mjs` into the demo video and the README image.
//
// Segments end to end, never a cut: the cover and each user gesture in real time; each agent
// session (from the end of its request to its end) and each pause before a further request sped
// up by one whole factor N, so that together they last about --target seconds (30 by default);
// the outro in real time. Each segment
// carries a badge that says its speed; the in-page clock keeps showing the real elapsed time.
// Writes <run-dir>/demo.mp4, <run-dir>/demo.gif (no comment, only the loop block) and
// <run-dir>/speed.json (the factor and the real durations, to quote under the image).
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const run = process.argv[2] && path.resolve(process.argv[2]);
if (!run) throw new Error('usage: node scripts/demo-encode.mjs <run-dir> [--target <seconds>]');
const targetIndex = process.argv.indexOf('--target');
const target = targetIndex > 0 ? Number(process.argv[targetIndex + 1]) : 30;
const ffmpeg = process.env.FFMPEG ?? 'ffmpeg';
const events = JSON.parse(readFileSync(`${run}/events.json`, 'utf8'));
const at = name => events.find(e => e.name === name)?.t;

// Segments, end to end (no cut): kind 'real' plays at 1x, 'agent' and 'pause' at N x.
// The title card is static: it is shown for at most 2.5 s (a slow page can hold it longer).
const start = Math.max(at('cover'), at('user-start') - 2.5);
const segments = [{ kind: 'real', from: start, to: at('prompt-ready-1') + 0.8 }];
for (let round = 1; at(`agent-done-${round}`) !== undefined; round++) {
  segments.push({ kind: 'agent', from: segments.at(-1).to, to: at(`agent-done-${round}`) });
  const next = at(`request-${round + 1}`);
  if (next === undefined) break;
  segments.push({ kind: 'pause', from: at(`agent-done-${round}`), to: next });
  segments.push({ kind: 'real', from: next, to: at(`prompt-ready-${round + 1}`) + 0.8 });
}
segments.push({ kind: 'outro', from: segments.at(-1).to, to: at('end') });
const fast = segments.filter(s => s.kind === 'agent' || s.kind === 'pause').reduce((sum, s) => sum + s.to - s.from, 0);
const factor = Math.max(2, Math.round(fast / target));
const coverEnd = at('user-start') - start;
const labels = {
  real: 'user side · real time',
  agent: `agent side · sped up ${factor}×`,
  pause: `between two requests · sped up ${factor}×`,
  outro: 'real time',
};

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const [kind, text] of Object.entries(labels)) {
  await page.setContent(`<body style="margin:0;background:transparent">
    <div id="b" style="display:inline-block;padding:6px 12px;border-radius:7px;background:#ffd184;color:#101f2a;
      font:700 15px Ubuntu Sans,Ubuntu,sans-serif;letter-spacing:.3px">${text}</div></body>`);
  await page.locator('#b').screenshot({ path: `${run}/badge-${kind}.png`, omitBackground: true });
}
await browser.close();

const kinds = Object.keys(labels);
const x = '(main_w-overlay_w)/2';
const filter = [
  ...segments.map((s, i) => {
    const speed = s.kind === 'agent' || s.kind === 'pause' ? `(PTS-STARTPTS)/${factor}` : 'PTS-STARTPTS';
    const enable = i === 0 ? `:enable='gte(t,${coverEnd})'` : '';
    return `[0:v]trim=start=${s.from}:end=${s.to},setpts=${speed}[s${i}];[s${i}][${1 + kinds.indexOf(s.kind)}:v]overlay=${x}:18${enable}[o${i}]`;
  }),
  `${segments.map((_, i) => `[o${i}]`).join('')}concat=n=${segments.length}:v=1:a=0,fps=25,format=yuv420p[v]`,
].join(';');
const mp4 = `${run}/demo.mp4`;
execFileSync(ffmpeg, ['-v', 'error', '-y', '-i', `${run}/capture.webm`,
  ...kinds.flatMap(kind => ['-i', `${run}/badge-${kind}.png`]),
  '-filter_complex', filter, '-map', '[v]', '-c:v', 'libx264', '-preset', 'slow', '-crf', '22',
  '-movflags', '+faststart', '-map_metadata', '-1', '-an', mp4]);

const gif = `${run}/demo.gif`;
const width = Number(process.env.GIF_WIDTH ?? 800);
const fps = Number(process.env.GIF_FPS ?? 10);
const colors = Number(process.env.GIF_COLORS ?? 64);
execFileSync(ffmpeg, ['-v', 'error', '-y', '-i', mp4, '-filter_complex',
  `fps=${fps},scale=${width}:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=${colors}:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`,
  '-map_metadata', '-1', '-loop', '0', gif]);

const speed = {
  factor,
  segments: segments.map(s => ({ kind: s.kind, realSeconds: +(s.to - s.from).toFixed(1),
    videoSeconds: +((s.to - s.from) / (s.kind === 'agent' || s.kind === 'pause' ? factor : 1)).toFixed(1) })),
  mp4Bytes: statSync(mp4).size, gifBytes: statSync(gif).size,
};
writeFileSync(`${run}/speed.json`, JSON.stringify(speed, null, 2));
console.log(JSON.stringify(speed));

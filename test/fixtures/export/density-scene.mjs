// A synthetic board shaped like the real ones the flat export must hold under its size budget:
// 320 text lines of about 45 characters, 124 rectangles, 16 arrows, coordinates of 3-4 digits,
// colours varied across the closed table. Deterministic (seeded generator), pure data.

import { box, sceneWith, stroke, words } from './export-kit.mjs';

export const DENSITY = { lines: 320, rectangles: 124, arrows: 16 };

const WORDS = [
  'queue', 'worker', 'ledger', 'gateway', 'cache', 'index', 'schema', 'router', 'planner', 'reader', 'writer', 'parser',
  'builder', 'driver', 'handler', 'broker', 'session', 'token', 'budget', 'policy', 'record', 'stream', 'bucket', 'filter',
];
const INK = ['#1e1e1e', '#343a40', '#495057'];
const GREY = ['#868e96', '#adb5bd'];
const SATURATED = ['#e03131', '#2f9e44', '#1971c2', '#f08c00', '#6741d9', '#0c8599'];
const PASTEL = ['#ffc9c9', '#b2f2bb', '#a5d8ff', '#ffec99', '#d0bfff', '#99e9f2', '#ffd8a8', '#f1f3f5', '#e9ecef'];

export function densityScene() {
  let state = 20260612;
  const next = (n) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return state % n;
  };
  const pick = (list) => list[next(list.length)];
  const sentence = () => {
    const target = 40 + next(10);
    let text = pick(WORDS);
    while (text.length <= target) text += ` ${pick(WORDS)}`;
    return text.slice(0, target).replace(/ $/, 'e');
  };

  const elements = [];
  for (let i = 0; i < DENSITY.rectangles; i += 1) {
    elements.push(box(`rect-${i}`, {
      x: 100 + next(2800),
      y: 100 + next(3300),
      width: 80 + next(320),
      height: 40 + next(160),
      strokeColor: pick([...INK, ...GREY, ...SATURATED]),
      backgroundColor: next(2) === 0 ? 'transparent' : pick(PASTEL),
      roundness: next(3) === 0 ? { type: 3 } : null,
      strokeStyle: next(8) === 0 ? 'dashed' : 'solid',
    }));
  }
  // 100 one-line texts and 110 two-line texts: 320 lines in 210 elements.
  for (let i = 0; i < 210; i += 1) {
    const lineCount = i < 100 ? 1 : 2;
    const text = Array.from({ length: lineCount }, sentence).join('\n');
    const roll = next(100);
    elements.push(words(`text-${i}`, text, {
      x: 100 + next(2800),
      y: 100 + next(3300),
      width: 320,
      strokeColor: roll < 70 ? pick(INK) : roll < 85 ? pick(GREY) : pick(SATURATED),
      fontSize: pick([16, 20, 28]),
      fontFamily: next(10) === 0 ? 3 : 5,
    }));
  }
  for (let i = 0; i < DENSITY.arrows; i += 1) {
    elements.push(stroke('arrow', `arrow-${i}`, [[0, 0], [60 + next(300), next(200) - 100], [200 + next(300), next(300)]], {
      x: 100 + next(2800),
      y: 400 + next(3000),
      strokeColor: pick([...INK, ...SATURATED]),
    }));
  }
  return sceneWith(elements, { name: 'Density board' });
}

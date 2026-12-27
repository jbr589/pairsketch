// `view_board`: asks the `pairsketch serve` of the directory, over its Unix socket, for a picture
// that a tab makes.

import http from 'node:http';
import path from 'node:path';
import { folderProblem } from '../server/socket.mjs';
import { fileRefusal } from './read.mjs';
import { Refusal } from './refusal.mjs';

/** The server itself gives up after 15 seconds; this is for one that does not answer at all. */
const ANSWER_TIMEOUT_MS = 25_000;
/** Ids named in a refusal. */
const MAX_NAMED = 10;
const MAX_ID = 100;

/** @typedef {import('../server/views.mjs').View} View */

/** @param {string} text */
const quote = (text) => JSON.stringify(text.length > MAX_ID ? `${text.slice(0, MAX_ID)}...` : text);

/**
 * One exchange with the server of the socket.
 * @param {string} socketPath
 * @param {unknown} payload
 * @param {AbortSignal} signal
 * @returns {Promise<{ status: number, body: string }>}
 */
function post(socketPath, payload, signal) {
  return new Promise((resolve, reject) => {
    const request = http.request({ socketPath, path: '/view', method: 'POST', signal, agent: false }, (response) => {
      /** @type {Buffer[]} */
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    request.on('error', reject);
    request.end(JSON.stringify(payload));
  });
}

/**
 * The sentence of each refusal of the server.
 * @param {string} slug
 * @param {string} refusal
 * @param {string[]} ids
 * @returns {Refusal}
 */
function refusalOf(slug, refusal, ids) {
  if (refusal === 'no-tab') {
    return new Refusal(`No tab has the board "${slug}" open: ask the human to open the address that \`pairsketch serve\` printed, then this board (a new tab has no access without that address), and call view_board again.`);
  }
  if (refusal === 'no-answer') {
    return new Refusal(`No tab answered within 15 seconds: ask the human to bring the tab of the board "${slug}" to the front, since a browser puts the others to sleep, or to reload it, and call view_board again.`);
  }
  if (refusal === 'failed') {
    return new Refusal(`The tab of the board "${slug}" could not draw it: ask for a smaller part with "around", or run \`pairsketch lint\` on the file and correct it.`);
  }
  if (refusal === 'empty') return new Refusal(`The board "${slug}" is empty: draw something in its file, then call view_board again.`);
  if (refusal === 'unknown-ids') {
    const more = ids.length > MAX_NAMED ? ` and ${ids.length - MAX_NAMED} more` : '';
    return new Refusal(`The board "${slug}" has no live element ${ids.slice(0, MAX_NAMED).map(quote).join(', ')}${more}: take the ids of "around" from read_board.`);
  }
  if (refusal === 'stopped') return new Refusal('The `pairsketch serve` of this directory stopped meanwhile: start it again, have the board open in a browser, and call view_board again.');
  return fileRefusal(slug, refusal);
}

/** @param {View} view */
function describe({ x, y, scale, width, height, missing, missingCount }) {
  const [left, top] = [x, y].map((value) => Number(value.toFixed(2)));
  const ratio = Number(scale.toPrecision(6));
  const lines = [
    `${width} x ${height} pixels, scale ${ratio} (pixels in one unit of the board). The top left corner is at x = ${left}, y = ${top} on the board: the pixel (px, py) is at x = ${left} + px / ${ratio}, y = ${top} + py / ${ratio}.`,
  ];
  if (missingCount > 0) {
    const names = missing.map(({ id, fileId }) => (fileId === null ? `${quote(id)} (no fileId)` : `${quote(id)} (fileId ${quote(fileId)})`));
    const unnamed = missingCount - missing.length;
    if (unnamed > 0) names.push(`${unnamed} more`);
    lines.push(`Images drawn without their picture, which is not there yet: ${names.join(', ')}.`);
  }
  return lines.join('\n');
}

/**
 * @param {string} socketPath the socket of the directory of the boards
 * @param {string} slug
 * @param {string[] | undefined} around
 * @param {AbortSignal} signal
 * @returns {Promise<{ png: string, text: string }>} the picture in base64, and what goes with it
 */
export async function viewBoard(socketPath, slug, around, signal) {
  const folder = path.dirname(socketPath);
  const notServed = () => new Refusal(`No \`pairsketch serve\` can be reached for this directory: start one with \`pairsketch serve --dir\` and the directory of this server (or read the warning of the one that runs), have the board open in a browser, and call view_board again.`);
  const problem = await folderProblem(folder).catch((error) => {
    if (error?.code === 'ENOENT') throw notServed();
    throw error;
  });
  if (problem !== null) throw new Refusal(`The folder of the sockets is not safe to use (${folder} ${problem}): ask the human to remove it, then to start \`pairsketch serve\` again.`);

  const silence = AbortSignal.timeout(ANSWER_TIMEOUT_MS);
  const { status, body } = await post(socketPath, { slug, around }, AbortSignal.any([signal, silence])).catch((error) => {
    if (['ENOENT', 'ECONNREFUSED'].includes(error?.code)) throw notServed();
    if (error?.code === 'ECONNRESET') throw refusalOf(slug, 'stopped', []);
    if (silence.aborted) throw new Refusal('The `pairsketch serve` of this directory does not answer: ask the human to stop it and start it again, then call view_board again.');
    throw error;
  });
  /** @type {any} */
  let answer = null;
  try {
    answer = JSON.parse(body);
  } catch {
    // refused below
  }
  if (typeof answer?.refusal === 'string') throw refusalOf(slug, answer.refusal, Array.isArray(answer.ids) ? answer.ids : []);
  if (status !== 200 || typeof answer?.view?.png !== 'string') {
    throw new Refusal('The `pairsketch serve` of this directory gave an answer that this version does not know: ask the human to start it again with the same version of pairsketch, then call view_board again.');
  }
  return { png: answer.view.png, text: describe(answer.view) };
}

// What the judges of `view_board` share: a server with its socket, and tabs played by a WebSocket.

import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { png, RED } from './pictures.mjs';
import { rawHttp, until, withServer } from './server-harness.mjs';

export const PICTURE = png(40, 30, RED);
export const SAID = { x: -40, y: -20.5, scale: 1.5, missing: [], missingCount: 0 };
export const viewHeader = (said) => encodeURIComponent(JSON.stringify(said));

/** One request on a Unix socket; resolves to the status and the parsed body, or to the code of the error. */
export const askSocket = (socketPath, payload, { method = 'POST', target = '/view', signal } = {}) => new Promise((resolve) => {
  const request = http.request({ socketPath, path: target, method, agent: false, signal }, (response) => {
    let text = '';
    response.setEncoding('utf8');
    response.on('data', (chunk) => { text += chunk; });
    response.on('end', () => resolve({ status: response.statusCode, json: JSON.parse(text) }));
  });
  request.on('error', (error) => resolve({ error: error.code ?? error.name }));
  request.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
});

/** Runs `fn` with a server that also answers on a socket; `ask(slug, around)` asks it for a picture. */
export async function withViews(options, fn) {
  const area = await mkdtemp(path.join(os.tmpdir(), 'pairsketch-view-'));
  const socketPath = path.join(area, 'sockets', 'a.sock');
  try {
    return await withServer({ ...options, socketPath }, async (env) => {
      await until(async () => (await askSocket(socketPath, {}, { target: '/' })).status === 404, { label: 'the socket' });
      const ask = async (slug, around, more) => (await askSocket(socketPath, { slug, around }, more)).json;
      return fn({ ...env, socketPath, ask });
    });
  } finally {
    await rm(area, { recursive: true, force: true });
  }
}

/** The next request for a picture that a tab gets. */
export const nextView = (client, since = 0) => client.waitFor((message) => message.type === 'view', { since, label: 'a request for a picture' });

/** The answer of a tab to one request, over HTTP. */
export const postPicture = (env, id, { bytes = PICTURE, said = SAID, origin = `http://127.0.0.1:${env.port}`, token, header = viewHeader(said), ...rest } = {}) => rawHttp(env.port, {
  method: 'POST',
  target: `/api/views/${id}`,
  headers: {
    ...(origin === null ? {} : { Origin: origin }),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(header === null ? {} : { 'X-Pairsketch-View': header }),
  },
  body: bytes,
  ...rest,
});

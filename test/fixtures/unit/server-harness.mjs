// Harness for the server judges: temporary boards, raw HTTP and WebSocket clients.
// Raw sockets are used on purpose, so Host, Origin and request paths are sent
// exactly as written. Tests use port 0 and the monotonic clock only.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import {
  mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { canonicalText, idOf, loadServer } from './builders.mjs';

/** The WebSocket endpoint path the judges connect to. */
export const WS_PATH = '/ws';
export const TOKEN = 'T0ken-for-tests-0123456789-abcdefghijklmnopqrstuvwxyz';

export const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Polls `fn` until it returns a truthy value or the budget runs out. */
export async function until(fn, { ms = 4000, every = 25, label = 'condition' } = {}) {
  const start = performance.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (performance.now() - start > ms) assert.fail(`timed out after ${ms} ms waiting for ${label}`);
    await sleep(every);
  }
}

async function makeAppDir(root) {
  const appDir = path.join(root, 'app');
  await mkdir(path.join(appDir, 'assets'), { recursive: true });
  await mkdir(path.join(appDir, 'fonts', 'F'), { recursive: true });
  await writeFile(path.join(appDir, 'index.html'), '<!doctype html><html><head><title>fixture</title></head><body><div id="pairsketch-root"></div></body></html>\n');
  await writeFile(path.join(appDir, 'assets', 'app-x.js'), 'export const fixture = true;\n');
  await writeFile(path.join(appDir, 'fonts', 'F', 'f.woff2'), Buffer.from([0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4]));
  return appDir;
}

/**
 * Starts a server on an ephemeral port over a fresh temporary dir.
 * `boards` maps slug -> scene text. `appDir: null` points at a missing app.
 */
export async function startServer({ boards = {}, appDir, ...options } = {}) {
  const { createServer } = await loadServer();
  const root = await mkdtemp(path.join(os.tmpdir(), 'pairsketch-judge-'));
  const dir = path.join(root, 'boards');
  await mkdir(dir);
  for (const [slug, text] of Object.entries(boards)) await writeFile(path.join(dir, `${slug}.excalidraw`), text);
  const resolvedApp = appDir === null ? path.join(root, 'no-app') : appDir ?? await makeAppDir(root);
  const lines = [];
  const server = createServer({
    dir, appDir: resolvedApp, host: '127.0.0.1', port: 0, token: null, pollIntervalMs: 100,
    log: (line) => { lines.push(String(line)); }, ...options,
  });
  let started;
  try {
    started = await server.listen();
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
  const clients = [];
  return {
    server, dir, root, lines, port: started.port, url: started.url, metrics: server.metrics, clients,
    async close() {
      for (const client of clients) client.terminate();
      await server.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

export async function withServer(options, fn) {
  const env = await startServer(options);
  try {
    return await fn(env);
  } finally {
    await env.close();
  }
}

export const boardPath = (env, slug) => path.join(env.dir, `${slug}.excalidraw`);
export const readBoard = (env, slug) => readFile(boardPath(env, slug), 'utf8');
export const readBoardJson = async (env, slug) => JSON.parse(await readBoard(env, slug));
export const dirEntries = async (env) => (await readdir(env.dir)).sort();
export const statBoard = (env, slug) => stat(boardPath(env, slug));

/** Atomic external write, as a careful agent would do (temp file outside the boards dir). */
export async function writeBoard(env, slug, text) {
  const tmp = path.join(env.root, `ext-${slug}-${Math.random().toString(36).slice(2)}.tmp`);
  await writeFile(tmp, text);
  await rename(tmp, boardPath(env, slug));
}

/** Canonical text with a revision, ready to hand to writeBoard. */
export const sceneText = (elements, appState = {}, files = {}) => canonicalText({ elements, appState, files });

// ---- raw HTTP ----------------------------------------------------------------------------

function decodeChunked(buffer) {
  const parts = [];
  let offset = 0;
  while (offset < buffer.length) {
    const eol = buffer.indexOf('\r\n', offset);
    if (eol < 0) break;
    const size = Number.parseInt(buffer.toString('latin1', offset, eol), 16);
    if (!size) break;
    parts.push(buffer.subarray(eol + 2, eol + 2 + size));
    offset = eol + 2 + size + 2;
  }
  return Buffer.concat(parts);
}

/** One HTTP/1.1 exchange over a raw socket. `omitHost` drops the Host header. */
export function rawHttp(port, { method = 'GET', target = '/', headers = {}, host, omitHost = false, body } = {}) {
  return new Promise((resolve) => {
    const sent = [`${method} ${target} HTTP/1.1`];
    if (!omitHost) sent.push(`Host: ${host ?? `127.0.0.1:${port}`}`);
    for (const [name, value] of Object.entries(headers)) sent.push(`${name}: ${value}`);
    const payload = body === undefined ? null : Buffer.from(body);
    if (payload) sent.push(`Content-Length: ${payload.length}`);
    sent.push('Connection: close', '', '');
    const chunks = [];
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(sent.join('\r\n'));
      if (payload) socket.write(payload);
    });
    const finish = () => {
      const raw = Buffer.concat(chunks);
      const split = raw.indexOf('\r\n\r\n');
      if (split < 0) return resolve({ status: 0, headers: {}, body: Buffer.alloc(0), text: '' });
      const [statusLine, ...headerLines] = raw.toString('latin1', 0, split).split('\r\n');
      const parsed = {};
      for (const line of headerLines) {
        const colon = line.indexOf(':');
        const name = line.slice(0, colon).toLowerCase();
        parsed[name] = parsed[name] === undefined ? line.slice(colon + 1).trim() : `${parsed[name]}, ${line.slice(colon + 1).trim()}`;
      }
      let content = raw.subarray(split + 4);
      if ((parsed['transfer-encoding'] ?? '').includes('chunked')) content = decodeChunked(content);
      return resolve({ status: Number(statusLine.split(' ')[1]), headers: parsed, body: content, text: content.toString('utf8') });
    };
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', finish);
    socket.on('close', finish);
    socket.on('error', () => {});
    socket.setTimeout(8000, () => socket.destroy());
  });
}

export const getJson = async (env, target, { token, host, headers = {} } = {}) => {
  const auth = token ? { Authorization: `Bearer ${token}` } : {};
  const response = await rawHttp(env.port, { target, host, headers: { ...auth, ...headers } });
  let json = null;
  try { json = JSON.parse(response.text); } catch { /* not JSON */ }
  return { ...response, json };
};

export const postJson = (env, target, payload, { origin, token, host, rawBody } = {}) => rawHttp(env.port, {
  method: 'POST',
  target,
  host,
  headers: {
    'Content-Type': 'application/json',
    ...(origin === undefined ? {} : { Origin: origin }),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  },
  body: rawBody ?? JSON.stringify(payload),
});

/** Board list entries, whether the body is an array or { boards: [...] }. */
export const boardsOf = (json) => (Array.isArray(json) ? json : json?.boards ?? []);

/** Raw upgrade request; resolves to the status line code (101 when accepted). */
export function rawUpgrade(port, { host, origin, omitHost = false } = {}) {
  return new Promise((resolve) => {
    const lines = [`GET ${WS_PATH} HTTP/1.1`];
    if (!omitHost) lines.push(`Host: ${host ?? `127.0.0.1:${port}`}`);
    if (origin !== undefined) lines.push(`Origin: ${origin}`);
    lines.push('Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}`, 'Sec-WebSocket-Version: 13', '', '');
    let data = '';
    const socket = net.connect(port, '127.0.0.1', () => socket.write(lines.join('\r\n')));
    const finish = () => { socket.destroy(); resolve(Number(data.split(' ')[1] ?? 0)); };
    socket.on('data', (chunk) => { data += chunk.toString('latin1'); if (data.includes('\r\n')) finish(); });
    socket.on('close', finish);
    socket.on('error', () => {});
    socket.setTimeout(5000, finish);
  });
}

// ---- WebSocket client ----------------------------------------------------------------------

/**
 * Connects and records every message. `token` (when given) is sent as the first message.
 * `origin: undefined` sends the default admitted origin; `origin: false` sends none.
 */
export function connectWs(env, { origin, host, token, path: wsPath = WS_PATH } = {}) {
  const headers = {};
  if (origin !== false) headers.Origin = origin ?? `http://127.0.0.1:${env.port}`;
  if (host) headers.Host = host;
  const ws = new WebSocket(`ws://127.0.0.1:${env.port}${wsPath}`, { headers });
  const messages = [];
  const state = { closed: null };
  ws.on('message', (data) => {
    try { messages.push(JSON.parse(String(data))); } catch { messages.push({ type: '<unparseable>' }); }
  });
  ws.on('close', (code) => { state.closed = { code }; });
  const client = {
    ws, messages, state,
    send: (message) => ws.send(JSON.stringify(message)),
    sendRaw: (data) => ws.send(data),
    mark: () => messages.length,
    scenes: (slug) => messages.filter((m) => m.type === 'scene' && (slug === undefined || m.slug === slug)),
    errors: () => messages.filter((m) => m.type === 'error'),
    terminate: () => ws.terminate(),
    close: () => ws.close(),
    async waitFor(predicate, { since = 0, ms = 4000, label = 'message' } = {}) {
      return until(() => messages.slice(since).find(predicate), { ms, every: 10, label });
    },
    waitScene: (predicate = () => true, options = {}) => client.waitFor((m) => m.type === 'scene' && predicate(m), { label: 'scene', ...options }),
    async quiet(ms, predicate = (m) => m.type === 'scene') {
      const since = messages.length;
      await sleep(ms);
      return messages.slice(since).filter(predicate);
    },
    waitClosed: (ms = 7000) => until(() => state.closed, { ms, every: 10, label: 'socket close' }),
  };
  env.clients?.push(client);
  return new Promise((resolve, reject) => {
    ws.once('open', () => {
      if (token) client.send({ type: 'hello', token });
      resolve(client);
    });
    ws.once('unexpected-response', (_req, res) => reject(Object.assign(new Error(`upgrade refused: ${res.statusCode}`), { status: res.statusCode })));
    ws.once('error', (error) => reject(error));
  });
}

/** True when a WebSocket attempt never becomes usable (HTTP refusal, error, or immediate close). */
export async function wsRefused(env, options = {}) {
  let client;
  try {
    client = await connectWs(env, options);
  } catch {
    return true;
  }
  client.send({ type: 'subscribe', slug: 'probe' });
  await sleep(600);
  const closed = client.state.closed !== null;
  client.terminate();
  return closed;
}

/** Connect, subscribe and wait for the connect scene. */
export async function subscribe(env, slug, options = {}) {
  const client = await connectWs(env, options);
  client.send({ type: 'subscribe', slug });
  const first = await client.waitScene((m) => m.slug === slug, { label: `connect scene of ${slug}` });
  return { client, first };
}

/** Mini client-side reconciliation (version, then lower nonce), independent of src/scene. */
export function reconcileSim(local, incoming) {
  const out = new Map(local.map((e) => [idOf(e), e]));
  for (const e of incoming) {
    const have = out.get(idOf(e));
    if (!have || e.version > have.version || (e.version === have.version && e.versionNonce < have.versionNonce)) out.set(idOf(e), e);
  }
  return [...out.values()];
}

export const liveIds = (elements) => elements.filter((e) => !e.isDeleted).map((e) => idOf(e)).sort();
export const elementOf = (elements, id) => elements.find((e) => idOf(e) === id);

// Local pairsketch server (`@jbr589/pairsketch/server`): static application, small HTTP API,
// WebSocket sync. Guards run in a fixed order: Host, Origin, token, route, then any I/O.

import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { MAX_VIEW_BYTES } from '../scene/images.mjs';
import { inspectImage, imageTypeOfName, MAX_IMAGE_BYTES } from '../scene/index.mjs';
import { buildAssetWhitelist, MIME_TYPES } from './files.mjs';
import {
  allowedHostsFor,
  allowedOriginsFor,
  buildCsp,
  isAllowedHost,
  isAllowedOrigin,
  normalizeOrigin,
  parseImageRoute,
  parseViewHeader,
  parseViewRoute,
  resolveAssetPath,
  resolveBoardPath,
  tokenMatches,
} from './guards.mjs';
import { createHub } from './hub.mjs';
import { holdSocket } from './socket.mjs';
import path from 'node:path';

export {
  allowedHostsFor,
  allowedOriginsFor,
  buildCsp,
  isAllowedHost,
  isAllowedOrigin,
  normalizeOrigin,
  resolveAssetPath,
  resolveBoardPath,
  tokenMatches,
};

/** Hosts the server may listen on: loopback only. */
const LISTEN_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
/** WebSocket frames above this size close the socket with 1009. */
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
/** HTTP request bodies above this size get a 413 (a picture has its own limit, `MAX_IMAGE_BYTES`). */
const MAX_BODY_BYTES = 16 * 1024;
/** The same on the Unix socket: ids of elements, which have any length. */
const MAX_ASK_BYTES = 1024 * 1024;
/** Request bytes read and discarded past the limit, so the 413 reaches the client. */
const MAX_DRAIN_BYTES = 1024 * 1024;
/** The same for a picture: the source of a photograph easily has this size. */
const MAX_IMAGE_DRAIN_BYTES = 32 * 1024 * 1024;
/** Time a WebSocket client has to send its hello when a token is required. */
const HELLO_TIMEOUT_MS = 5000;
const WS_PATH = '/ws';
const TITLE_MAX_LENGTH = 200;

/** @param {import('node:http').ServerResponse} res */
function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {string} body
 * @param {string} [type]
 */
function sendText(res, status, body, type = 'text/plain; charset=utf-8') {
  res.statusCode = status;
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(body);
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} payload
 */
function sendJson(res, status, payload) {
  res.setHeader('Cache-Control', 'no-store');
  sendText(res, status, `${JSON.stringify(payload)}\n`, 'application/json; charset=utf-8');
}

/**
 * Reads a request body up to `limit` bytes. Past the limit the rest is read and discarded (up
 * to a cap) so that the 413 answer is not lost to a connection reset.
 * @param {import('node:http').IncomingMessage} req
 * @param {number} limit
 * @param {number} drain
 * @returns {Promise<{ bytes: Buffer } | { tooLarge: true }>}
 */
async function readBody(req, limit, drain) {
  /** @type {Buffer[]} */
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) tooLarge = true;
    else chunks.push(chunk);
    if (size > limit + drain) break;
  }
  return tooLarge ? { tooLarge: true } : { bytes: Buffer.concat(chunks) };
}

const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/**
 * Makes a text safe to print on one line: control characters and line separators become
 * visible escapes (`\n`, `\x1b`, `\u2028`), the rest of the text stays readable.
 * @param {string} text
 * @returns {string}
 */
export function printable(text) {
  return text.replace(UNPRINTABLE, (char) => {
    const code = /** @type {number} */ (char.codePointAt(0));
    if (code === 0x0a) return '\\n';
    if (code === 0x0d) return '\\r';
    if (code === 0x09) return '\\t';
    return code <= 0xff ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`;
  });
}

/**
 * Creates the local server. With a `socketPath` it also answers `pairsketch mcp` there (see `socket.mjs`).
 * @param {{
 *   dir: string, appDir?: string, host?: string, port?: number, token: string | null,
 *   allowedOrigins?: string[], pollIntervalMs?: number, watch?: boolean, locked?: boolean, socketPath?: string,
 *   log?: (line: string) => void,
 * }} options
 */
export function createServer(options) {
  const {
    dir,
    appDir,
    host = '127.0.0.1',
    port = 4747,
    token,
    allowedOrigins = [],
    pollIntervalMs = 1000,
    watch = true,
    locked = false,
    socketPath,
    log: sink = () => {},
  } = options ?? /** @type {any} */ ({});
  if (typeof dir !== 'string' || dir.length === 0) throw new TypeError('createServer: "dir" is required');
  if (!LISTEN_HOSTS.has(host)) throw new RangeError(`createServer: host must be one of ${[...LISTEN_HOSTS].join(', ')}`);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RangeError('createServer: invalid port');
  if (token !== null && !(typeof token === 'string' && token.length >= 32)) {
    throw new TypeError('createServer: "token" must be a string of at least 32 characters, or null');
  }
  for (const extra of allowedOrigins) {
    if (normalizeOrigin(extra) === null) throw new RangeError(`createServer: invalid allowed origin ${JSON.stringify(extra)}`);
  }

  /** Every log line is one printable line: file-derived text (ids...) never carries a control character. */
  const log = (/** @type {string} */ line) => sink(printable(String(line)));
  const hub = createHub({ log, pollIntervalMs, watch, locked: locked === true });
  const metrics = Object.freeze(Object.defineProperties({}, {
    writes: { get: () => hub.metrics.writes, enumerable: true },
    broadcasts: { get: () => hub.metrics.broadcasts, enumerable: true },
    echoSkipped: { get: () => hub.metrics.echoSkipped, enumerable: true },
    tombstoned: { get: () => hub.metrics.tombstoned, enumerable: true },
    removalsIgnored: { get: () => hub.metrics.removalsIgnored, enumerable: true },
  }));

  /** @type {string[]} */
  let origins = [];
  /** @type {Set<string>} */
  let hosts = new Set();
  /** @type {Map<string, string>} */
  let whitelist = new Map();
  /** @type {Set<any>} */
  const sockets = new Set();
  let listening = false;
  /** @type {ReturnType<typeof holdSocket> | null} */
  let agentSocket = null;

  /**
   * Host and, for writes, Origin: the guards that run before anything else.
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @returns {boolean} true when the request may go on
   */
  function admit(req, res) {
    if (!isAllowedHost(req.headers.host, hosts)) {
      sendText(res, 421, 'misdirected request\n');
      return false;
    }
    if (req.method === 'POST' && !isAllowedOrigin(req.headers.origin, origins)) {
      sendText(res, 403, 'forbidden origin\n');
      return false;
    }
    return true;
  }

  /** @param {import('node:http').IncomingMessage} req */
  function bearerOk(req) {
    if (token === null) return true;
    const header = req.headers.authorization;
    const match = typeof header === 'string' ? /^Bearer (\S+)$/.exec(header) : null;
    return match !== null && tokenMatches(token, match[1]);
  }

  /**
   * `GET` and `POST` of a picture. Every check on the request runs before the disk is read.
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {string} pathname
   * @returns {Promise<boolean>} false when the path is not the one of a picture
   */
  async function handleImage(req, res, pathname) {
    const route = parseImageRoute(pathname);
    if (route === null) return false;
    const { slug, id } = route;
    if (req.method === 'GET') {
      const found = await hub.readImage(slug, id);
      if (found === null) {
        sendJson(res, 404, { error: 'no such picture' });
        return true;
      }
      res.statusCode = 200;
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', found.mimeType);
      res.setHeader('Content-Length', found.bytes.length);
      res.end(found.bytes);
      return true;
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      sendJson(res, 405, { error: 'method not allowed' });
      return true;
    }
    const announced = imageTypeOfName(id);
    if (announced === null) {
      sendJson(res, 400, { error: 'invalid picture name' });
      return true;
    }
    const body = await readBody(req, MAX_IMAGE_BYTES, MAX_IMAGE_DRAIN_BYTES);
    if ('tooLarge' in body) {
      res.setHeader('Connection', 'close');
      sendJson(res, 413, { error: 'the picture is larger than 4 MiB' });
      return true;
    }
    if (inspectImage(body.bytes)?.mimeType !== announced) {
      sendJson(res, 415, { error: 'the bytes are not a picture of the type of the extension' });
      return true;
    }
    const outcome = await hub.storeImage(slug, id, body.bytes);
    const [status, payload] = /** @type {const} */ ({
      created: [201, { name: id }],
      same: [200, { name: id }],
      taken: [409, { error: 'the name is taken by something else' }],
      'no-board': [404, { error: 'no such board' }],
      unreadable: [503, { error: 'the board file cannot be read' }],
    })[outcome];
    sendJson(res, status, payload);
    return true;
  }

  /**
   * `POST` of the picture of a board, made by a tab that was asked for it.
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {string} pathname
   * @returns {Promise<boolean>} false when the path is not the one of such a picture
   */
  async function handleView(req, res, pathname) {
    const id = parseViewRoute(pathname);
    if (id === null) return false;
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { error: 'method not allowed' });
      return true;
    }
    const unknown = { error: 'no picture is awaited under this id' };
    if (!hub.awaitsView(id)) {
      sendJson(res, 404, unknown);
      return true;
    }
    const said = parseViewHeader(req.headers['x-pairsketch-view']);
    if (said === null) {
      sendJson(res, 400, { error: 'invalid X-Pairsketch-View header' });
      return true;
    }
    const body = await readBody(req, MAX_VIEW_BYTES, MAX_IMAGE_DRAIN_BYTES);
    if ('tooLarge' in body) {
      res.setHeader('Connection', 'close');
      sendJson(res, 413, { error: 'the picture is larger than 3 MiB' });
      return true;
    }
    const found = inspectImage(body.bytes);
    if (found === null || found.mimeType !== 'image/png' || !found.whole) {
      sendJson(res, 415, { error: 'the bytes are not a whole PNG picture' });
      return true;
    }
    const { width, height } = found;
    // Another tab may have answered while the bytes came.
    if (hub.answerView(id, { ...said, width, height, png: body.bytes.toString('base64') })) sendJson(res, 200, {});
    else sendJson(res, 404, unknown);
    return true;
  }

  /**
   * The Unix socket: `POST /view` with `{ slug, around? }`, answered by a picture or by the code of
   * a refusal. Its folder is the guard.
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   */
  async function onSocketRequest(req, res) {
    try {
      if (req.method !== 'POST' || req.url !== '/view') {
        sendJson(res, 404, { error: 'not found' });
        return;
      }
      const gone = new AbortController();
      res.on('close', () => gone.abort());
      const body = await readBody(req, MAX_ASK_BYTES, MAX_DRAIN_BYTES);
      /** @type {any} */
      let asked = null;
      try {
        if ('bytes' in body) asked = JSON.parse(body.bytes.toString('utf8'));
      } catch {
        // refused below
      }
      const { slug, around } = asked ?? {};
      if (typeof slug !== 'string' || !(around === undefined || (Array.isArray(around) && around.every((id) => typeof id === 'string')))) {
        sendJson(res, 400, { error: 'the body must be { slug, around? }' });
        return;
      }
      sendJson(res, 200, await hub.view(slug, around, gone.signal));
    } catch {
      if (res.destroyed) return;
      log('pairsketch: WARN a request of `pairsketch mcp` failed with an internal error');
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
      else res.destroy();
    }
  }

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {string} pathname
   */
  async function handleApi(req, res, pathname) {
    if (await handleImage(req, res, pathname)) return;
    if (await handleView(req, res, pathname)) return;
    if (pathname !== '/api/boards') {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    if (req.method === 'GET') {
      sendJson(res, 200, { boards: await hub.list() });
      return;
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      sendJson(res, 405, { error: 'method not allowed' });
      return;
    }
    const body = await readBody(req, MAX_BODY_BYTES, MAX_DRAIN_BYTES);
    if ('tooLarge' in body) {
      res.setHeader('Connection', 'close');
      sendJson(res, 413, { error: 'request body too large' });
      return;
    }
    /** @type {any} */
    let payload;
    try {
      payload = JSON.parse(body.bytes.toString('utf8'));
    } catch {
      sendJson(res, 400, { error: 'body is not valid JSON' });
      return;
    }
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      sendJson(res, 400, { error: 'body must be a JSON object' });
      return;
    }
    const { slug, title } = payload;
    if (!('abs' in resolveBoardPath('/', slug))) {
      sendJson(res, 400, { error: 'invalid slug' });
      return;
    }
    if (title !== undefined && (typeof title !== 'string' || title.length > TITLE_MAX_LENGTH)) {
      sendJson(res, 400, { error: `title must be a string of at most ${TITLE_MAX_LENGTH} characters` });
      return;
    }
    const cleanTitle = typeof title === 'string' && title.trim().length > 0 ? title : undefined;
    const outcome = await hub.create(slug, cleanTitle);
    if (outcome === 'exists') {
      sendJson(res, 409, { error: 'a board with this slug already exists' });
      return;
    }
    sendJson(res, 201, { slug, title: cleanTitle ?? slug });
  }

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {string} pathname
   */
  async function handleStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD, POST');
      sendText(res, 405, 'method not allowed\n');
      return;
    }
    if (pathname === '/' && !whitelist.has('index.html')) {
      sendText(res, 503, 'app not built\n');
      return;
    }
    const resolved = resolveAssetPath(pathname, whitelist);
    if (!('file' in resolved)) {
      sendText(res, 404, 'not found\n');
      return;
    }
    let size;
    try {
      ({ size } = await stat(resolved.file));
    } catch {
      sendText(res, 404, 'not found\n');
      return;
    }
    res.statusCode = 200;
    const kind = MIME_TYPES.get(path.extname(resolved.file).toLowerCase()) ?? 'application/octet-stream';
    res.setHeader('Content-Type', kind);
    res.setHeader('Content-Length', size);
    // Every HTML document carries the policy, whatever path it is served at.
    if (kind.startsWith('text/html')) {
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Content-Security-Policy', buildCsp(String(req.headers.host).toLowerCase(), origins));
    }
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = createReadStream(resolved.file);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   */
  async function onRequest(req, res) {
    setSecurityHeaders(res);
    try {
      if (!admit(req, res)) return;
      if (req.method === 'OPTIONS') {
        res.setHeader('Allow', 'GET, HEAD, POST');
        sendText(res, 405, 'method not allowed\n');
        return;
      }
      const rawUrl = req.url ?? '/';
      const cut = rawUrl.indexOf('?');
      const pathname = cut === -1 ? rawUrl : rawUrl.slice(0, cut);
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        if (!bearerOk(req)) {
          res.setHeader('WWW-Authenticate', 'Bearer');
          sendJson(res, 401, { error: 'unauthorized' });
          return;
        }
        await handleApi(req, res, pathname);
        return;
      }
      await handleStatic(req, res, pathname);
    } catch {
      log('pairsketch: WARN a request failed with an internal error');
      if (!res.headersSent) sendText(res, 500, 'internal error\n');
      else res.destroy();
    }
  }

  const server = http.createServer({ requireHostHeader: false }, (req, res) => { void onRequest(req, res); });
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });

  /**
   * @param {import('node:stream').Duplex} socket
   * @param {number} status
   * @param {string} reason
   */
  function refuseUpgrade(socket, status, reason) {
    socket.end([
      `HTTP/1.1 ${status} ${reason}`,
      'Connection: close',
      'Content-Length: 0',
      'X-Content-Type-Options: nosniff',
      'Referrer-Policy: no-referrer',
      'Cross-Origin-Opener-Policy: same-origin',
      'Cross-Origin-Resource-Policy: same-origin',
      '', '',
    ].join('\r\n'));
  }

  server.on('upgrade', (req, socket, head) => {
    if (!isAllowedHost(req.headers.host, hosts)) return refuseUpgrade(socket, 421, 'Misdirected Request');
    if (!isAllowedOrigin(req.headers.origin, origins)) return refuseUpgrade(socket, 403, 'Forbidden');
    const rawUrl = req.url ?? '/';
    const cut = rawUrl.indexOf('?');
    if ((cut === -1 ? rawUrl : rawUrl.slice(0, cut)) !== WS_PATH) return refuseUpgrade(socket, 404, 'Not Found');
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws));
    return undefined;
  });

  /** @param {import('ws').WebSocket} ws */
  function onConnection(ws) {
    /** @type {{ send(message: Record<string, any>): void, closed: boolean, subscriptions: Set<string> }} */
    const client = {
      closed: false,
      subscriptions: new Set(),
      send(message) {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
      },
    };
    let authenticated = token === null;
    /** @type {any} */
    let helloTimer = null;
    /** @param {number} code @param {string} reason */
    const closeWith = (code, reason) => {
      clearTimeout(helloTimer);
      if (ws.readyState === ws.OPEN) ws.close(code, reason);
    };
    if (!authenticated) helloTimer = setTimeout(() => closeWith(4401, 'unauthorized'), HELLO_TIMEOUT_MS);

    ws.on('error', () => {});
    ws.on('close', () => {
      client.closed = true;
      clearTimeout(helloTimer);
      sockets.delete(ws);
      hub.release(client);
    });
    sockets.add(ws);

    /** @param {string} code @param {string} message @param {string} [slug] */
    const sendError = (code, message, slug) => client.send({ type: 'error', ...(slug === undefined ? {} : { slug }), code, message });

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        // Before a successful hello nothing is logged: an unauthenticated peer must not write to the log.
        if (!authenticated) closeWith(4401, 'unauthorized');
        else log('pairsketch: WARN binary message ignored');
        return;
      }
      /** @type {any} */
      let message;
      try {
        message = JSON.parse(String(data));
      } catch {
        if (authenticated) log('pairsketch: WARN message is not JSON, ignored');
        else closeWith(4401, 'unauthorized');
        return;
      }
      const type = typeof message === 'object' && message !== null ? message.type : undefined;
      if (!authenticated) {
        if (type === 'hello' && tokenMatches(token, message.token)) {
          authenticated = true;
          clearTimeout(helloTimer);
        } else {
          sendError('unauthorized', 'a valid hello with the token is required first');
          closeWith(4401, 'unauthorized');
        }
        return;
      }
      if (type === 'hello') return;
      if (type === 'subscribe') {
        const { slug } = message;
        if (typeof slug !== 'string') {
          sendError('bad-slug', 'subscribe needs a slug');
          return;
        }
        void hub.subscribe(client, slug).then((problem) => {
          if (problem) sendError(problem.code, problem.message, slug);
        });
        return;
      }
      if (type === 'update') {
        const {
          slug, elements, appState, order, seq,
        } = message;
        if (typeof slug !== 'string' || !('abs' in resolveBoardPath('/', slug))) {
          sendError('bad-slug', 'update needs a valid slug');
          return;
        }
        if (!Array.isArray(elements)) {
          log('pairsketch: WARN update without an elements array, ignored');
          sendError('bad-message', 'update needs an elements array', slug);
          return;
        }
        const problem = hub.update(client, slug, elements, typeof appState === 'object' && appState !== null ? appState : {}, { order, seq });
        if (problem) sendError(problem.code, problem.message, slug);
        return;
      }
      if (type === 'view-failed') {
        hub.failView(client, message.id);
        return;
      }
      log(`pairsketch: WARN unknown message type ${JSON.stringify(String(type).slice(0, 40))}, ignored`);
    });
  }

  return {
    metrics,

    /** @returns {Promise<{ url: string, port: number }>} */
    async listen() {
      if (listening) throw new Error('server already listening');
      const root = await realpath(dir);
      if (!(await stat(root)).isDirectory()) throw new Error(`not a directory: ${dir}`);
      whitelist = typeof appDir === 'string' ? await buildAssetWhitelist(appDir) : new Map();
      const bindHost = host === 'localhost' ? '127.0.0.1' : host;
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, bindHost, () => {
          server.off('error', reject);
          resolve(undefined);
        });
      });
      const address = /** @type {import('node:net').AddressInfo} */ (server.address());
      origins = allowedOriginsFor({ host, port: address.port, allowedOrigins });
      hosts = allowedHostsFor(origins);
      hub.start(root);
      listening = true;
      // Not awaited: what it has to say comes after the address, which never waits for it.
      if (socketPath !== undefined) agentSocket = holdSocket(socketPath, (req, res) => { void onSocketRequest(req, res); }, log);
      const shown = host === '::1' ? '[::1]' : host;
      return { url: `http://${shown}:${address.port}`, port: address.port };
    },

    async close() {
      hub.stop();
      await agentSocket?.close();
      agentSocket = null;
      for (const ws of sockets) ws.terminate();
      sockets.clear();
      await new Promise((resolve) => { wss.close(() => resolve(undefined)); });
      await new Promise((resolve) => {
        server.close(() => resolve(undefined));
        server.closeAllConnections();
      });
      listening = false;
    },
  };
}

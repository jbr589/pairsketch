// Pure guards of the local server: origins, hosts, slugs, static paths, CSP, token comparison.
// No network and no disk access here; the judges call these functions directly.

import { createHash, timingSafeEqual } from 'node:crypto';
import path from 'node:path';

/** Board slug: lower-case letters, digits and dashes, 1 to 64 characters, no leading dash. */
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** File extension of a board. */
export const BOARD_EXTENSION = '.excalidraw';
/** Extension of the folder that holds the pictures of a board, beside its file. */
export const IMAGES_EXTENSION = '.images';
/** A raw static path: plain segments of safe characters only, no decoding ever. */
const RAW_ASSET_PATH = /^\/([A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/;
const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|\[[0-9a-f:.]+\])$/;

/**
 * Canonical form of an origin (`scheme://host[:port]`, lower case, default port removed), or
 * null when the value is not a plain http(s) origin. A path other than "/", a query, a fragment
 * or credentials make it invalid.
 * @param {unknown} origin
 * @returns {string | null}
 */
export function normalizeOrigin(origin) {
  if (typeof origin !== 'string') return null;
  const shape = /^(https?):\/\/([^/?#@\s\\]+)\/?$/i.exec(origin);
  if (shape === null) return null;
  let parsed;
  try {
    parsed = new URL(`${shape[1].toLowerCase()}://${shape[2]}`);
  } catch {
    return null;
  }
  if (!HOSTNAME.test(parsed.hostname)) return null;
  return `${parsed.protocol}//${parsed.host}`;
}

/**
 * The origins the server admits: the three loopback spellings of the bound port, plus the
 * extra origins, normalized. Throws on an invalid extra origin.
 * @param {{ host?: string, port: number, allowedOrigins?: string[] }} options
 * @returns {string[]}
 */
export function allowedOriginsFor({ port, allowedOrigins = [] }) {
  const origins = [`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://[::1]:${port}`];
  for (const extra of allowedOrigins) {
    const normalized = normalizeOrigin(extra);
    if (normalized === null) throw new Error(`invalid allowed origin: ${JSON.stringify(extra)}`);
    if (!origins.includes(normalized)) origins.push(normalized);
  }
  return origins;
}

/**
 * The `Host` values (host[:port]) that go with a list of origins.
 * @param {string[]} origins
 * @returns {Set<string>}
 */
export function allowedHostsFor(origins) {
  return new Set(origins.map((origin) => new URL(origin).host));
}

/**
 * Exact, case-insensitive match of a Host header; a missing or foreign value is refused.
 * @param {unknown} hostHeader
 * @param {Set<string> | string[]} hosts
 * @returns {boolean}
 */
export function isAllowedHost(hostHeader, hosts) {
  if (typeof hostHeader !== 'string' || hostHeader.length === 0) return false;
  return new Set(hosts).has(hostHeader.toLowerCase());
}

/**
 * Exact match of an Origin header against the admitted origins, after normalization.
 * @param {unknown} originHeader
 * @param {string[]} origins
 * @returns {boolean}
 */
export function isAllowedOrigin(originHeader, origins) {
  const normalized = normalizeOrigin(originHeader);
  return normalized !== null && origins.includes(normalized);
}

/**
 * Path of a board file under the (already resolved) root, or an error. No disk access.
 * @param {string} rootReal
 * @param {unknown} slug
 * @returns {{ abs: string } | { error: string }}
 */
export function resolveBoardPath(rootReal, slug) {
  if (typeof slug !== 'string' || !SLUG_PATTERN.test(slug)) return { error: 'invalid slug' };
  return { abs: path.join(rootReal, `${slug}${BOARD_EXTENSION}`) };
}

/** `/api/boards/<slug>/images/<name>`, each part in one segment. */
const IMAGE_ROUTE = /^\/api\/boards\/([^/]+)\/images\/([^/]*)$/;

/**
 * The board and the picture that a raw request path names, or null when it is another path. The
 * id is decoded, because the drawings of others have ids of any form: it is only a key, and
 * reaches the disk when it follows the rule on names, which has no separator.
 * @param {string} rawPath
 * @returns {{ slug: string, id: string } | null}
 */
export function parseImageRoute(rawPath) {
  const match = IMAGE_ROUTE.exec(rawPath);
  if (match === null) return null;
  try {
    return { slug: match[1], id: decodeURIComponent(match[2]) };
  } catch {
    return { slug: match[1], id: '' };
  }
}

/** `/api/views/<id>`: the picture of a board that a tab was asked for. */
const VIEW_ROUTE = /^\/api\/views\/([A-Za-z0-9_-]+)$/;

/**
 * The id that a raw request path names, or null when it is another path.
 * @param {string} rawPath
 * @returns {string | null}
 */
export const parseViewRoute = (rawPath) => VIEW_ROUTE.exec(rawPath)?.[1] ?? null;

/** @param {unknown} value @returns {value is number} */
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);

/**
 * What a tab says of the picture it made, from the header that goes with it: JSON, percent-encoded.
 * @param {unknown} header
 * @returns {{ x: number, y: number, scale: number, missing: string[], missingCount: number } | null}
 *   null when it is not in that form
 */
export function parseViewHeader(header) {
  if (typeof header !== 'string') return null;
  /** @type {any} */
  let given;
  try {
    given = JSON.parse(decodeURIComponent(header));
  } catch {
    return null;
  }
  const { x, y, scale, missing, missingCount } = given ?? {};
  if (![x, y, scale].every(isFiniteNumber) || scale <= 0) return null;
  if (!Array.isArray(missing) || !missing.every((id) => typeof id === 'string')) return null;
  if (!Number.isSafeInteger(missingCount) || missingCount < missing.length) return null;
  return { x, y, scale, missing, missingCount };
}

/**
 * Folder of the pictures of a board, from the path of its file. No disk access.
 * @param {string} boardPath
 * @returns {string}
 */
export function imagesFolderOf(boardPath) {
  return `${boardPath.endsWith(BOARD_EXTENSION) ? boardPath.slice(0, -BOARD_EXTENSION.length) : boardPath}${IMAGES_EXTENSION}`;
}

/**
 * File behind a raw request path, or a status. The path is never decoded: anything outside
 * the plain-segment form, any dot segment and anything not in the whitelist is a 404.
 * @param {unknown} rawPath
 * @param {Map<string, string>} whitelist relative path to absolute file
 * @returns {{ file: string } | { status: number }}
 */
export function resolveAssetPath(rawPath, whitelist) {
  if (typeof rawPath !== 'string') return { status: 404 };
  let key = 'index.html';
  if (rawPath !== '/') {
    if (!RAW_ASSET_PATH.test(rawPath)) return { status: 404 };
    key = rawPath.slice(1);
    if (key.split('/').some((segment) => segment === '.' || segment === '..')) return { status: 404 };
  }
  const file = whitelist.get(key);
  return file === undefined ? { status: 404 } : { file };
}

/**
 * Content-Security-Policy of the application page. `hostHeader` is the admitted Host of the
 * request; the WebSocket scheme follows the scheme of the origin it derives from.
 * @param {string} hostHeader
 * @param {string[]} origins
 * @returns {string}
 */
export function buildCsp(hostHeader, origins) {
  const wanted = String(hostHeader).toLowerCase();
  const source = origins.find((origin) => new URL(origin).host === wanted);
  const scheme = source !== undefined && source.startsWith('https:') ? 'wss' : 'ws';
  return [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${scheme}://${wanted}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/**
 * Constant-time comparison of two tokens, through their SHA-256 digests.
 * @param {unknown} expected
 * @param {unknown} given
 * @returns {boolean}
 */
export function tokenMatches(expected, given) {
  if (typeof expected !== 'string' || typeof given !== 'string' || expected.length === 0 || given.length === 0) return false;
  const digest = (/** @type {string} */ value) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(expected), digest(given));
}

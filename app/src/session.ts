// Access token handling and the small authenticated HTTP client of the application.
//
// The token read from the address is kept in sessionStorage for the tab session: a reload
// keeps the connection, a new tab needs the printed address, a stale token is discarded.
// When the storage refuses (throws), the token stays in memory only.

import { chooseToken } from './logic/token.mjs';

const FRAGMENT_KEY = 'token';
const STORAGE_KEY = 'pairsketch.token';

export type AuthState = 'ok' | 'missing' | 'rejected';

function readStored(): string | null {
  try {
    return window.sessionStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStored(value: string): void {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, value);
  } catch {
    // The storage is not available: the token lives in memory only.
  }
}

function clearStored(): void {
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to clear.
  }
}

let token: string | null = chooseToken(null, readStored()).token;

/**
 * Looks for an access token in the URL fragment. When there is one, it replaces any token
 * kept before, is stored for the tab session, and is removed from the address bar, so it is
 * never copied by accident. Returns true when a token fragment was consumed.
 */
export function consumeTokenFragment(): boolean {
  const { hash, pathname, search } = window.location;
  if (hash.length < 2) return false;
  const params = new URLSearchParams(hash.slice(1));
  const given = params.get(FRAGMENT_KEY);
  if (given === null) return false;
  const choice = chooseToken(given, readStored());
  token = choice.token;
  if (choice.persist && choice.token !== null) writeStored(choice.token);
  window.history.replaceState(null, '', `${pathname}${search}`);
  return true;
}

export const getToken = (): string | null => token;

/**
 * The server refused (or never got) the token: forget it everywhere.
 * 'rejected' when a token was held, 'missing' when there was none.
 */
export function rejectToken(): AuthState {
  const held = token !== null;
  token = null;
  clearStored();
  return held ? 'rejected' : 'missing';
}

function authHeaders(): Record<string, string> {
  return token === null ? {} : { Authorization: `Bearer ${token}` };
}

export interface BoardEntry {
  slug: string;
  title: string;
}

export class HttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

export async function listBoards(): Promise<BoardEntry[]> {
  const response = await fetch('/api/boards', { headers: authHeaders(), cache: 'no-store' });
  if (!response.ok) throw new HttpError(response.status);
  const body = (await response.json()) as { boards?: BoardEntry[] };
  return Array.isArray(body.boards) ? body.boards : [];
}

export async function createBoard(slug: string, title: string): Promise<BoardEntry> {
  const response = await fetch('/api/boards', {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(title.trim() === '' ? { slug } : { slug, title }),
  });
  if (!response.ok) throw new HttpError(response.status);
  return (await response.json()) as BoardEntry;
}

const imageUrl = (slug: string, fileId: string): string => `/api/boards/${slug}/images/${encodeURIComponent(fileId)}`;

/** The bytes that the server has for a `fileId`, or null when it has none it can show. */
export async function fetchImage(slug: string, fileId: string, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer> | null> {
  const response = await fetch(imageUrl(slug, fileId), { headers: authHeaders(), cache: 'no-store', signal });
  return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
}

/** Puts a picture in the folder of a board. Resolves to the status of the answer. */
export async function postImage(slug: string, fileId: string, bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<number> {
  const response = await fetch(imageUrl(slug, fileId), {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': 'application/octet-stream' },
    body: bytes,
    signal,
  });
  return response.status;
}

/**
 * Gives the server the picture of a board that it asked for. What goes with it is in a header:
 * where the corner is, the scale, and the images drawn without their picture.
 * Resolves to the status of the answer.
 */
export async function postView(id: string, said: Record<string, unknown>, bytes: Blob, signal: AbortSignal): Promise<number> {
  const response = await fetch(`/api/views/${id}`, {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': 'image/png', 'X-Pairsketch-View': encodeURIComponent(JSON.stringify(said)) },
    body: bytes,
    signal,
  });
  return response.status;
}

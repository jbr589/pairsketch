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

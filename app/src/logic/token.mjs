// Which access token the application uses (no DOM, no storage, no network): the one read from
// the address (the fragment) wins and is to be kept for the tab session; without it the token
// kept earlier is used and is not written again; without either there is none.

/**
 * @param {string | null | undefined} fragment the token read from the address
 * @param {string | null | undefined} stored the token kept for the tab session
 * @returns {{ token: string | null, persist: boolean }}
 */
export function chooseToken(fragment, stored) {
  if (typeof fragment === 'string' && fragment !== '') return { token: fragment, persist: true };
  if (typeof stored === 'string' && stored !== '') return { token: stored, persist: false };
  return { token: null, persist: false };
}

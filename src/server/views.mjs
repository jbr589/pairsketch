// The pictures of a board that were asked of its tabs and are not there yet.

import { randomBytes } from 'node:crypto';

/** Time the tabs have to answer. */
export const VIEW_TIMEOUT_MS = 15_000;

/**
 * @typedef {import('./hub.mjs').Client} Client
 * @typedef {{ x: number, y: number, scale: number }} Placement where the top left corner is on the
 *   board, and the pixels in one unit of it
 * @typedef {Placement & { width: number, height: number, png: string, missing: Array<{ id: string, fileId: string | null }>, missingCount: number }} View
 *   `png` in base64; `missing` names images drawn without their picture, `missingCount` counts them all
 * @typedef {{ view: View } | { refusal: string, ids?: string[] }} ViewOutcome
 * @typedef {{ asked: Set<Client>, failed: boolean, images: ReadonlyMap<string, string | null>, settle: (outcome: ViewOutcome) => void }} Waiting
 */

export function createViews() {
  /** @type {Map<string, Waiting>} */
  const waiting = new Map();

  /** One tab less to wait for. @param {Waiting} entry @param {Client} client */
  function drop(entry, client) {
    if (entry.asked.delete(client) && entry.asked.size === 0) entry.settle({ refusal: entry.failed ? 'failed' : 'no-tab' });
  }

  return {
    /**
     * Asks every tab; the first good answer is used.
     * @param {Client[]} clients
     * @param {{ slug: string, around?: string[] }} what
     * @param {ReadonlyMap<string, string | null>} images `fileId` of the live images of the board, by element
     * @param {AbortSignal} signal
     * @returns {Promise<ViewOutcome>}
     */
    ask(clients, { slug, around }, images, signal) {
      return new Promise((resolve) => {
        const id = randomBytes(16).toString('base64url');
        /** @param {ViewOutcome} outcome */
        const settle = (outcome) => {
          waiting.delete(id);
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          resolve(outcome);
        };
        const onAbort = () => settle({ refusal: 'stopped' });
        const timer = setTimeout(() => settle({ refusal: 'no-answer' }), VIEW_TIMEOUT_MS);
        signal.addEventListener('abort', onAbort);
        waiting.set(id, { asked: new Set(clients), failed: false, images, settle });
        for (const client of clients) client.send({ type: 'view', slug, id, ...(around === undefined ? {} : { around }) });
      });
    },

    /** Whether a picture is still awaited under this id. @param {string} id */
    awaits: (id) => waiting.has(id),

    /**
     * @param {string} id
     * @param {Omit<View, 'missing'> & { missing: string[] }} picture `missing`: ids of elements
     * @returns {boolean} false when nothing is awaited under this id
     */
    answer(id, picture) {
      const entry = waiting.get(id);
      if (entry === undefined) return false;
      const { images } = entry;
      const missing = picture.missing.filter((image) => images.has(image)).map((image) => ({ id: image, fileId: images.get(image) ?? null }));
      entry.settle({ view: { ...picture, missing } });
      return true;
    },

    /** This tab cannot make the picture. @param {Client} client @param {unknown} id */
    fail(client, id) {
      const entry = typeof id === 'string' ? waiting.get(id) : undefined;
      if (entry === undefined || !entry.asked.has(client)) return;
      entry.failed = true;
      drop(entry, client);
    },

    /** This tab is gone. @param {Client} client */
    release(client) {
      for (const entry of [...waiting.values()]) drop(entry, client);
    },
  };
}

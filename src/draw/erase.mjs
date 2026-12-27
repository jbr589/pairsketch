// Erases elements: they stay in the list, as deleted, and nothing that stays refers to them.

import { labelsOf } from './change.mjs';

/**
 * Erases some elements and their labels.
 * @param {any[]} elements
 * @param {string[]} ids of live elements
 * @returns {{ elements: any[], erased: string[], unbound: string[], unframed: string[] }} `unbound`: the
 *   arrows that stay, and ended at one of them; `unframed`: what stays, and was in a frame among them
 */
export function eraseElements(elements, ids) {
  const gone = new Set(ids.flatMap((id) => [id, ...labelsOf(elements, id).map((label) => label.id)]));
  /** @type {string[]} */
  const unbound = [];
  /** @type {string[]} */
  const unframed = [];
  const next = elements.map((element) => {
    const erased = gone.has(element.id);
    if (element.isDeleted === true) return element;
    const change = /** @type {Record<string, any>} */ (erased ? { isDeleted: true } : {});
    if (Array.isArray(element.boundElements)) {
      // Both sides: what stays forgets what goes, and what goes forgets what stays.
      const kept = element.boundElements.filter((/** @type {any} */ bound) => gone.has(bound?.id) === erased);
      if (kept.length < element.boundElements.length) change.boundElements = kept;
    }
    if (!erased) {
      for (const side of ['startBinding', 'endBinding']) if (gone.has(element[side]?.elementId)) change[side] = null;
      if ('startBinding' in change || 'endBinding' in change) unbound.push(element.id);
      if (gone.has(element.frameId)) {
        change.frameId = null;
        unframed.push(element.id);
      }
    }
    return Object.keys(change).length === 0 ? element : { ...element, ...change };
  });
  return {
    elements: next, erased: [...gone], unbound, unframed,
  };
}

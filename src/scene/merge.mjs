// Element arbitration and repair: version races, binding hygiene, tombstones, revision guard,
// implicit version bump, index repair. Every function is pure and leaves its inputs untouched.

import { diagnostic } from './scene.mjs';
import { fractionalIndexError, generateNKeysBetween } from './fractional-index.mjs';

/** @typedef {import('./scene.mjs').Diagnostic} Diagnostic */

/** @param {unknown} value @returns {value is Record<string, any>} */
const isObject = (value) => typeof value === 'object' && value !== null;

/** @param {unknown} value @returns {number} */
const numberOr0 = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

/**
 * A fresh random nonce, different from `old`.
 * @param {unknown} [old]
 * @returns {number}
 */
function freshNonce(old) {
  let nonce = old;
  while (nonce === old) nonce = Math.floor(Math.random() * 2147483646) + 1;
  return /** @type {number} */ (nonce);
}

/**
 * A nonce for a change of the server itself, different from `old`. It is above any that a human's
 * edit is likely to have: an edit made at the same time, from the same version, wins over it.
 * @param {unknown} old
 * @returns {number}
 */
function yieldingNonce(old) {
  let nonce = old;
  while (nonce === old) nonce = 2147483647 - Math.floor(Math.random() * 65536);
  return /** @type {number} */ (nonce);
}

/**
 * The element that wins a race: higher version, then lower versionNonce; on a full tie, `a`.
 * @param {any} a
 * @param {any} b
 * @returns {any}
 */
export function pickWinner(a, b) {
  const versionA = numberOr0(a['version']);
  const versionB = numberOr0(b['version']);
  if (versionA !== versionB) return versionA > versionB ? a : b;
  return numberOr0(a['versionNonce']) <= numberOr0(b['versionNonce']) ? a : b;
}

/**
 * Union of two element lists by id: the base order first, then the new ids in incoming order.
 * Absence is never deletion; a deleted element stays in the list with `isDeleted: true`.
 * @param {any[]} base
 * @param {any[]} incoming
 * @returns {any[]}
 */
export function reconcileElements(base, incoming) {
  /** @type {Map<string, any>} */
  const byId = new Map();
  for (const element of [...base, ...incoming]) {
    if (!isObject(element) || typeof element['id'] !== 'string') continue;
    const known = byId.get(element['id']);
    byId.set(element['id'], known === undefined ? element : pickWinner(known, element));
  }
  return [...byId.values()];
}

/**
 * Puts elements in a list where the page that drew them has them: each one goes right before the
 * first element that follows it in `order` and is in the list, and at the end when none is. So
 * an element that arrives late stays under what was drawn over it meanwhile.
 * @param {readonly any[]} elements the list, without the elements to place
 * @param {readonly any[]} placed the elements to place; one that `order` does not name goes last
 * @param {readonly string[]} order ids of the whole page, from the bottom to the top
 * @returns {any[]}
 */
export function placeByOrder(elements, placed, order) {
  const present = new Set(elements.map((element) => element['id']));
  const toPlace = new Map(placed.map((element) => [element['id'], element]));
  /** @type {Map<string | null, any[]>} elements to insert before each id, or at the end (null), top first */
  const before = new Map([[null, []]]);
  /** @type {string | null} */
  let follower = null;
  for (let at = order.length - 1; at >= 0; at -= 1) {
    const id = order[at];
    if (toPlace.has(id)) {
      const list = before.get(follower) ?? [];
      list.push(toPlace.get(id));
      before.set(follower, list);
      toPlace.delete(id);
    } else if (present.has(id)) {
      follower = id;
    }
  }
  const bottomUp = (/** @type {string | null} */ id) => (before.get(id) ?? []).reverse();
  return [...elements.flatMap((element) => [...bottomUp(element['id']), element]), ...bottomUp(null), ...toPlace.values()];
}

/**
 * Drops binding references that point nowhere or to the wrong owner, after arbitration.
 * No version bump: the cleanup is re-derived on every merge.
 *  - a `boundElements` entry whose target is absent or deleted is removed;
 *  - a text entry whose target belongs to another container is removed;
 *  - a text whose container is absent or deleted loses its `containerId`.
 * @param {any[]} elements
 * @returns {{ elements: any[], warnings: Diagnostic[] }}
 */
export function pruneDanglingBindings(elements) {
  /** @type {Map<string, any>} */
  const byId = new Map();
  for (const element of elements) {
    if (isObject(element) && typeof element['id'] === 'string') byId.set(element['id'], element);
  }
  /** @type {Diagnostic[]} */
  const warnings = [];

  const withBound = elements.map((element) => {
    if (!isObject(element) || !Array.isArray(element['boundElements']) || element['boundElements'].length === 0) return element;
    const { id: ownerId } = element;
    const kept = element['boundElements'].filter((/** @type {any} */ bound) => {
      const targetId = isObject(bound) && typeof bound['id'] === 'string' ? bound['id'] : undefined;
      const target = targetId === undefined ? undefined : byId.get(targetId);
      if (target === undefined || target['isDeleted'] === true) {
        warnings.push(diagnostic('binding/dangling', 'warn', ownerId,
          `dropped binding to ${JSON.stringify(targetId)} (${target === undefined ? 'absent' : 'deleted'})`));
        return false;
      }
      if (bound['type'] === 'text' && target['containerId'] !== ownerId) {
        warnings.push(diagnostic('binding/asymmetric', 'warn', ownerId,
          `dropped text binding to ${JSON.stringify(targetId)}, which belongs to another container`));
        return false;
      }
      return true;
    });
    return kept.length === element['boundElements'].length ? element : { ...element, boundElements: kept };
  });

  /** @type {Map<string, any>} */
  const cleanedById = new Map();
  for (const element of withBound) {
    if (isObject(element) && typeof element['id'] === 'string') cleanedById.set(element['id'], element);
  }
  const cleaned = withBound.map((element) => {
    if (!isObject(element) || element['isDeleted'] === true || typeof element['containerId'] !== 'string') return element;
    const container = cleanedById.get(element['containerId']);
    if (container !== undefined && container['isDeleted'] !== true) return element;
    warnings.push(diagnostic('binding/dangling', 'warn', element['id'],
      `dropped containerId ${JSON.stringify(element['containerId'])} (${container === undefined ? 'absent' : 'deleted'})`));
    return { ...element, containerId: null };
  });
  return { elements: cleaned, warnings };
}

/**
 * Re-inserts, next to their old neighbours, the elements of `previous` that `current` lacks.
 * @param {any[]} previous
 * @param {any[]} current
 * @param {(element: any) => any} revive how a missing element comes back
 * @returns {{ elements: any[], missing: any[] }}
 */
function reinsertMissing(previous, current, revive) {
  const present = new Set(current.filter(isObject).map((element) => element['id']));
  /** @type {Map<string | null, any[]>} */
  const after = new Map();
  /** @type {any[]} */
  const missing = [];
  /** @type {string | null} */
  let anchor = null;
  for (const element of previous) {
    if (!isObject(element) || typeof element['id'] !== 'string') continue;
    if (present.has(element['id'])) {
      anchor = element['id'];
    } else {
      missing.push(element);
      const list = after.get(anchor) ?? [];
      list.push(revive(element));
      after.set(anchor, list);
    }
  }
  /** @type {any[]} */
  const elements = [...(after.get(null) ?? [])];
  for (const element of current) {
    elements.push(element);
    if (isObject(element) && typeof element['id'] === 'string') elements.push(...(after.get(element['id']) ?? []));
  }
  return { elements, missing };
}

/**
 * An element that vanished from the file the server just read stays, as deleted: its version
 * goes up by one with a fresh nonce, so that clients holding it alive converge on the removal.
 * An element already deleted is brought back as it was.
 * @param {any[]} previous authoritative state
 * @param {any[]} current elements read from disk
 * @returns {{ elements: any[], tombstoned: string[] }}
 */
export function tombstoneMissing(previous, current) {
  const { elements, missing } = reinsertMissing(previous, current, (element) => {
    if (element['isDeleted'] === true) return element;
    return {
      ...element,
      isDeleted: true,
      version: numberOr0(element['version']) + 1,
      versionNonce: freshNonce(element['versionNonce']),
    };
  });
  return {
    elements,
    tombstoned: missing.filter((element) => element['isDeleted'] !== true).map((element) => element['id']),
  };
}

/**
 * Counterpart of `tombstoneMissing` for a stale copy: missing elements come back unchanged.
 * `kept` lists the ones that were alive, that is the removals that were ignored.
 * @param {any[]} previous authoritative state
 * @param {any[]} current elements read from disk
 * @returns {{ elements: any[], kept: string[] }}
 */
export function keepMissing(previous, current) {
  const { elements, missing } = reinsertMissing(previous, current, (element) => element);
  return {
    elements,
    kept: missing.filter((element) => element['isDeleted'] !== true).map((element) => element['id']),
  };
}

/**
 * Position of a file copy against the server revision.
 * @param {number | undefined} read revision stored in the file, if any
 * @param {number} current revision held by the server
 * @returns {'current' | 'stale' | 'ahead'}
 */
export function revisionStatus(read, current) {
  if (typeof read !== 'number') return 'stale';
  if (read === current) return 'current';
  return read < current ? 'stale' : 'ahead';
}

/**
 * JSON text with object keys sorted, so that key order never makes a difference.
 * @param {any} value
 * @returns {string}
 */
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.filter((key) => value[key] !== undefined).map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * The element without its bookkeeping fields, as canonical text.
 * @param {any} element
 */
function contentOf(element) {
  const { version, versionNonce, updated, ...content } = element;
  void version; void versionNonce; void updated;
  return canonicalJson(content);
}

/**
 * Gives a higher version to every element whose content changed without a version bump (an
 * agent editing the file by hand). `previous` is the server's authoritative state, never the
 * last disk read, so that successive edits get N + 1, N + 2, ...
 * An element whose content did not change is intact, except that it never comes back with a
 * version lower than the one clients already hold.
 * With `diskFloor` (the version each element had in the file as last read or written, used when
 * the copy may be stale), an element whose content differs AND whose version is strictly lower
 * than that floor is not an edit but an old copy: the authoritative element is kept as it is, with
 * no bump. A version equal to the floor with a changed content is an unbumped edit and is bumped
 * (successive hand edits that never touch the version keep working).
 * @param {any[]} previous authoritative state
 * @param {any[]} current elements to check
 * @param {{ diskFloor?: ReadonlyMap<string, number> }} [options]
 * @returns {{ elements: any[], bumped: string[] }}
 */
export function bumpEditedElements(previous, current, options = {}) {
  const { diskFloor } = options;
  /** @type {Map<string, any>} */
  const known = new Map();
  for (const element of previous) {
    if (isObject(element) && typeof element['id'] === 'string') known.set(element['id'], element);
  }
  /** @type {string[]} */
  const bumped = [];
  const elements = current.map((element) => {
    if (!isObject(element) || typeof element['id'] !== 'string') return element;
    const before = known.get(element['id']);
    if (before === undefined) return element;
    const versionBefore = numberOr0(before['version']);
    const versionNow = numberOr0(element['version']);
    if (contentOf(before) === contentOf(element)) return versionNow < versionBefore ? before : element;
    if (versionNow > versionBefore) return element;
    if (diskFloor !== undefined && versionNow < (diskFloor.get(element['id']) ?? versionBefore)) return before;
    bumped.push(element['id']);
    return {
      ...element,
      version: Math.max(versionBefore, versionNow) + 1,
      versionNonce: freshNonce(element['versionNonce']),
    };
  });
  return { elements, bumped };
}

/**
 * Local repair of the order keys: elements whose key is valid and above the last kept key keep
 * it; every other element gets a key strictly between its nearest kept neighbours. Array order
 * is never changed. A changed element gets version + 1, so that a client reconciling by version
 * adopts the repair, and a fresh nonce that gives way to an edit made at the same time.
 * @param {any[]} elements
 * @returns {{ elements: any[], changes: Array<{ id: string | null, position: number, from: string | null, to: string }> }}
 */
export function repairIndices(elements) {
  const count = elements.length;
  /** @type {Array<string | null>} */
  const keys = new Array(count).fill(null);
  /** @type {string | null} */
  let lastKept = null;
  for (let position = 0; position < count; position += 1) {
    const key = isObject(elements[position]) ? elements[position]['index'] : undefined;
    if (typeof key === 'string' && fractionalIndexError(key) === null && (lastKept === null || lastKept < key)) {
      keys[position] = key;
      lastKept = key;
    }
  }
  let position = 0;
  while (position < count) {
    if (keys[position] !== null) {
      position += 1;
      continue;
    }
    let end = position;
    while (end < count && keys[end] === null) end += 1;
    const low = position > 0 ? keys[position - 1] : null;
    const high = end < count ? keys[end] : null;
    const fill = generateNKeysBetween(low, high, end - position);
    for (let offset = 0; offset < fill.length; offset += 1) keys[position + offset] = fill[offset];
    position = end;
  }
  /** @type {Array<{ id: string | null, position: number, from: string | null, to: string }>} */
  const changes = [];
  const repaired = elements.map((element, at) => {
    const to = /** @type {string} */ (keys[at]);
    const from = isObject(element) && typeof element['index'] === 'string' ? element['index'] : null;
    if (from === to) return element;
    changes.push({ id: isObject(element) && typeof element['id'] === 'string' ? element['id'] : null, position: at, from, to });
    const base = isObject(element) ? element : {};
    return {
      ...base,
      index: to,
      version: numberOr0(base['version']) + 1,
      versionNonce: yieldingNonce(base['versionNonce']),
    };
  });
  return { elements: repaired, changes };
}

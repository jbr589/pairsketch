// Pure decisions of the browser application (no DOM, no Excalidraw, no network).

import { placeByOrder } from '../../../src/scene/index.mjs';

/**
 * @typedef {{ id: string, type?: string, version?: number, versionNonce?: number,
 *   isDeleted?: boolean, index?: string | null } & Record<string, any>} SceneElement
 */

/**
 * True when at least one element differs from the scene last applied or sent by
 * its `version` or `versionNonce`, or is absent from it. Order and object identity
 * do not matter, and neither does any other field: a pan or a zoom is not an edit.
 *
 * @param {readonly SceneElement[]} lastApplied
 * @param {readonly SceneElement[]} current
 * @returns {boolean}
 */
export function hasUserEdits(lastApplied, current) {
  return changedIds(new Map(lastApplied.map((element) => [element.id, element])), current).size > 0;
}

/**
 * Does `incoming` replace `local`? The higher version wins; on equal versions the
 * lower `versionNonce` wins (the rule Excalidraw reconciles with).
 *
 * @param {SceneElement} local
 * @param {SceneElement} incoming
 * @returns {boolean}
 */
function incomingWins(local, incoming) {
  const localVersion = local.version ?? 0;
  const incomingVersion = incoming.version ?? 0;
  if (incomingVersion !== localVersion) return incomingVersion > localVersion;
  return (incoming.versionNonce ?? 0) <= (local.versionNonce ?? 0);
}

/**
 * Ids of the elements that the user changed since the scene last applied or sent.
 *
 * @param {ReadonlyMap<string, SceneElement>} baseline version stamps of that scene, by id
 * @param {readonly SceneElement[]} current
 * @returns {Set<string>}
 */
export function changedIds(baseline, current) {
  return new Set(current.filter((element) => {
    const before = baseline.get(element.id);
    return before === undefined || before.version !== element.version || before.versionNonce !== element.versionNonce;
  }).map((element) => element.id));
}

/**
 * Ids of the local elements that stay as they are when a scene arrives: those the scene lacks, on
 * a `connect` scene only among the edits in `unsaved`, and the edits in `unsaved` that it holds in an
 * older version. Anything else is what the server says, whatever its version: the editor may have
 * given other order keys to elements that the user never touched.
 *
 * @param {readonly SceneElement[]} local
 * @param {{ source: string, elements: readonly SceneElement[] }} incoming
 * @param {ReadonlySet<string>} [unsaved] by default none on a `connect` scene, all of them on another
 * @returns {Set<string>}
 */
export function keptIds(local, incoming, unsaved) {
  const remote = incoming.source === 'remote';
  const edited = unsaved ?? new Set(remote ? local.map(({ id }) => id) : []);
  const incomingById = new Map(incoming.elements.map((element) => [element.id, element]));
  return new Set(local.filter((element) => {
    const theirs = incomingById.get(element.id);
    if (theirs === undefined) return remote || edited.has(element.id);
    return edited.has(element.id) && !incomingWins(element, theirs);
  }).map((element) => element.id));
}

/**
 * Elements to show once a scene message has arrived.
 *
 * - `connect` (first scene, reconnection): the incoming list replaces the local one, except for
 *   the edits in `unsaved`, which the file never got.
 * - `remote` (the file changed): reconcile element by element; a local element the
 *   server has not seen yet is kept, and so is an edit in `unsaved` newer than the incoming copy.
 *
 * What the scene does not know, or has elsewhere in the stack, keeps its place in the local one:
 * an image that is held back stays under what was drawn over it.
 *
 * The inputs are never mutated; the result holds copies of the incoming elements.
 *
 * @param {readonly SceneElement[]} local
 * @param {{ source: string, elements: readonly SceneElement[] }} incoming
 * @param {ReadonlySet<string>} [unsaved] ids of the local edits that are not in the file (see `keptIds`)
 * @returns {SceneElement[]}
 */
export function prepareIncoming(local, incoming, unsaved) {
  const kept = keptIds(local, incoming, unsaved);
  /** @type {Map<string, SceneElement>} */
  const mine = new Map();
  for (const element of local) if (kept.has(element.id)) mine.set(element.id, structuredClone(element));

  /** @type {SceneElement[]} */
  const merged = [];
  for (const element of incoming.elements) {
    const ours = mine.get(element.id);
    if (ours === undefined) {
      merged.push(structuredClone(element));
    } else if (incoming.source === 'remote' || ours.index === element.index) {
      merged.push(ours);
      mine.delete(element.id);
    }
  }
  return placeByOrder(incoming.source === 'remote' ? sortByIndex(merged) : merged, [...mine.values()], local.map(({ id }) => id));
}

/**
 * Fractional indices order the stack; sorted only when every element carries one.
 *
 * @param {SceneElement[]} elements
 * @returns {SceneElement[]}
 */
function sortByIndex(elements) {
  if (!elements.every((element) => typeof element.index === 'string')) return elements;
  return elements
    .map((element, position) => ({ element, position }))
    .sort((a, b) => {
      const left = /** @type {string} */ (a.element.index);
      const right = /** @type {string} */ (b.element.index);
      if (left === right) return a.position - b.position;
      return left < right ? -1 : 1;
    })
    .map(({ element }) => element);
}

/**
 * An update leaves the browser only when the board is unlocked and the user
 * really edited something.
 *
 * @param {{ locked: boolean, hasUserEdits: boolean }} state
 * @returns {boolean}
 */
export function shouldSendUpdate({ locked, hasUserEdits: edited }) {
  return locked === false && edited === true;
}

/**
 * Drops from an outgoing update every image element that may not go yet (see `imageStep`) and
 * every iframe element (never sent, whatever its content).
 *
 * @param {readonly SceneElement[]} elements
 * @param {ReadonlySet<string>} knownIds ids the server already holds, or whose picture it has
 * @returns {SceneElement[]}
 */
export function filterOutgoing(elements, knownIds) {
  return elements.filter((element) => !isFrame(element) && (element.type !== 'image' || knownIds.has(element.id)));
}

/**
 * True for an `iframe` element, whatever its content: pairsketch does not support them. The
 * editor would render a frame document for several shapes of generation data, so the only
 * safe rule is by type.
 *
 * @param {SceneElement} element
 * @returns {boolean}
 */
export function isFrame(element) {
  return element['type'] === 'iframe';
}

/**
 * The elements the page may hold: every `iframe` element is dropped, from a received scene
 * as from a paste.
 *
 * @param {readonly SceneElement[]} elements
 * @returns {SceneElement[]}
 */
export function dropFrames(elements) {
  return elements.filter((element) => !isFrame(element));
}

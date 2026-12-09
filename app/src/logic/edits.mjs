// Pure decisions of the browser application (no DOM, no Excalidraw, no network).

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
  /** @type {Map<string, SceneElement>} */
  const known = new Map();
  for (const element of lastApplied) known.set(element.id, element);
  for (const element of current) {
    const before = known.get(element.id);
    if (before === undefined) return true;
    if (before.version !== element.version || before.versionNonce !== element.versionNonce) return true;
  }
  return false;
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
 * Elements to show once a scene message has arrived.
 *
 * - `connect` (first scene, reconnection): the incoming list replaces the local one.
 * - `remote` (the file changed): reconcile element by element; a local element the
 *   server has not seen yet is kept, and so is a local copy newer than the incoming one.
 *
 * The inputs are never mutated; the result holds copies of the incoming elements.
 *
 * @param {readonly SceneElement[]} local
 * @param {{ source: string, elements: readonly SceneElement[] }} incoming
 * @returns {SceneElement[]}
 */
export function prepareIncoming(local, incoming) {
  if (incoming.source !== 'remote') return incoming.elements.map((element) => structuredClone(element));

  /** @type {Map<string, SceneElement>} */
  const localById = new Map();
  for (const element of local) localById.set(element.id, element);

  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {SceneElement[]} */
  const merged = [];
  for (const element of incoming.elements) {
    seen.add(element.id);
    const mine = localById.get(element.id);
    merged.push(structuredClone(mine !== undefined && !incomingWins(mine, element) ? mine : element));
  }
  for (const element of local) {
    if (!seen.has(element.id)) merged.push(structuredClone(element));
  }
  return sortByIndex(merged);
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
 * Drops from an outgoing update every image element the server did not announce (images do
 * not travel in this version) and every iframe element (never sent, whatever its content).
 *
 * @param {readonly SceneElement[]} elements
 * @param {ReadonlySet<string>} knownIds ids the server already holds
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

// Board hub: the authoritative in-memory state of every board that has a subscriber, the
// detection of disk changes (watch and polling), the merge on write and the broadcast.
//
// One serial queue per board keeps disk reads, merges and writes from interleaving. A write also
// needs the turn of the board among the programs that write it (`takeTurn`): it is waited for
// outside the queue, so that the tabs go on getting what the file holds.

import { watch as watchDirectory } from 'node:fs';
import {
  bumpEditedElements,
  decodeDataUrl,
  embeddedFile,
  emptyScene,
  filterClientAppState,
  filterDiskAppState,
  inspectImage,
  isAllowedLink,
  keepMissing,
  liveImages,
  MAX_IMAGE_BYTES,
  parseScene,
  placeByOrder,
  pruneDanglingBindings,
  reconcileElements,
  repairIndices,
  revisionStatus,
  serializeScene,
  tombstoneMissing,
} from '../scene/index.mjs';
import {
  BOARD_EXTENSION, imagesFolderOf, resolveBoardPath,
} from './guards.mjs';
import {
  createExclusive, isBoardFile, listBoards, probeSignature, readBoardText, readImage, sha256, storeImage, takeTurn, touchImage,
  writeBoardAtomic,
} from './files.mjs';
import { createViews } from './views.mjs';

/** True for an `iframe` element, whatever its content: pairsketch forbids them all. @param {any} element */
const isFrame = (element) => isObject(element) && element['type'] === 'iframe';

/** True when an element `link` is a string whose scheme is not http, https or mailto. @param {any} element */
const hasDisallowedLink = (element) => typeof element['link'] === 'string' && !isAllowedLink(element['link']);

/** Throttle between the first `update` of a burst and the write. */
const WRITE_DELAY_MS = 120;
/** Delay that groups the events of one change before the file is read. */
const WATCH_DELAY_MS = 30;
/** Between two tries to write an update that the file could not take. */
const RETRY_DELAY_MS = 2_000;

/**
 * @typedef {{ send(message: Record<string, any>): void, closed: boolean, subscriptions: Set<string> }} Client
 * @typedef {{ elements: any[], appState: Record<string, any>, files: Record<string, any>, hash: string, revision: number }} Memory
 * @typedef {{ ids: Set<string>, order: string[] }} Placement ids to place, and the order of the page they come from
 * @typedef {{
 *   elements: any[], appState: Record<string, any>, senders: Set<Client>,
 *   placements: Map<Client, Placement>, sequences: Map<Client, number>,
 * }} Pending
 * @typedef {{
 *   slug: string, abs: string, subscribers: Set<Client>, memory: Memory | null, signature: string | null,
 *   queue: Promise<unknown>, saving: Promise<void>, nextSave: Promise<void> | null, waitsForTurn: boolean,
 *   pending: Pending | null, incomplete: boolean, flushTimer: any, retryTimer: any, checkTimer: any,
 *   invalidHash: string | null, lastWrittenHash: string | null, seen: Set<string>,
 *   diskVersions: Map<string, number>,
 * }} Board `nextSave`: the one that has not read the file yet; `waitsForTurn`: another writer kept the
 *   last one from the file; `incomplete`: the file lacks an image that the memory still shows
 */

/**
 * @typedef {{ kind: 'ok', hash: string, signature: string, scene: import('../scene/scene.mjs').Scene, warnings: import('../scene/scene.mjs').Diagnostic[] }
 *   | { kind: 'invalid', hash: string, signature: string | null, reason: string }
 *   | { kind: 'missing', detail: string }
 *   | { kind: 'refused', detail: string }
 *   | { kind: 'error', detail: string }} DiskRead
 */

/** @param {unknown} value @returns {value is Record<string, any>} */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Stacks as on the page the elements of a client that are new, or that it moved in the stack.
 * An element for which the memory won stays where it is.
 * @param {any[]} before the memory, before the merge
 * @param {any[]} merged
 * @param {any[]} sent
 * @param {Set<string>} ids elements of that client
 * @param {string[]} order
 * @returns {any[]}
 */
function placeMoved(before, merged, sent, ids, order) {
  const known = new Map(before.map((element) => [element['id'], element]));
  const moved = new Set(sent.filter((element) => ids.has(element['id'])
    && (!known.has(element['id']) || known.get(element['id'])['index'] !== element['index'])));
  if (moved.size === 0) return merged;
  return placeByOrder(merged.filter((element) => !moved.has(element)), merged.filter((element) => moved.has(element)), order);
}

/**
 * Two updates as one. The newer one wins, except on an element of a lower version.
 * @param {Pending} older
 * @param {Pending} newer
 * @returns {Pending}
 */
function joinPending(older, newer) {
  const placements = new Map(older.placements);
  for (const [client, { ids, order }] of newer.placements) {
    placements.set(client, { ids: new Set([...placements.get(client)?.ids ?? [], ...ids]), order });
  }
  return {
    elements: reconcileElements(older.elements, newer.elements),
    appState: { ...older.appState, ...newer.appState },
    senders: new Set([...older.senders, ...newer.senders]),
    placements,
    sequences: new Map([...older.sequences, ...newer.sequences]),
  };
}

/**
 * @param {{ log: (line: string) => void, pollIntervalMs: number, watch: boolean, locked?: boolean }} options
 */
export function createHub({ log, pollIntervalMs, watch, locked = false }) {
  const counters = {
    writes: 0, broadcasts: 0, echoSkipped: 0, tombstoned: 0, removalsIgnored: 0,
  };
  /** @type {Map<string, Board>} */
  const boards = new Map();
  /** @type {Set<string>} */
  const reportedFiles = new Set();
  const views = createViews();
  /** @type {string} */
  let root = '';
  /** @type {import('node:fs').FSWatcher | null} */
  let watcher = null;
  /** @type {any} */
  let pollTimer = null;
  let polling = false;
  let stopped = false;
  /** Ends the waits for a turn when the hub stops. */
  const stopping = new AbortController();

  /** @param {Board} board @param {string} message */
  const warn = (board, message) => log(`pairsketch: ${board.slug}: ${message}`);

  /** @param {Board} board @param {string} message */
  function warnOnce(board, message) {
    if (board.seen.has(message)) return;
    board.seen.add(message);
    warn(board, message);
  }

  /**
   * Runs `task` after the previous one of the board; never rejects.
   * @template T
   * @param {Board} board
   * @param {() => Promise<T>} task
   * @returns {Promise<T | undefined>}
   */
  function enqueue(board, task) {
    const run = board.queue.then(task).catch((error) => {
      warn(board, `internal error: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    });
    board.queue = run;
    return /** @type {Promise<T | undefined>} */ (run);
  }

  /**
   * The persistent client keys of an appState, each checked against its expected type; a
   * value of the wrong type is dropped with a warning, never cast.
   * @param {Board} board
   * @param {unknown} appState
   * @returns {Record<string, any>}
   */
  function cleanClientAppState(board, appState) {
    const filtered = filterClientAppState(appState);
    /** @type {Record<string, any>} */
    const clean = {};
    for (const [key, value] of Object.entries(filtered)) {
      const fits = key === 'viewBackgroundColor'
        ? typeof value === 'string' && value.length <= 64
        : value === null || (typeof value === 'number' && Number.isFinite(value));
      if (fits) clean[key] = value;
      else warnOnce(board, `client appState ${key} has an unexpected value, ignored`);
    }
    return clean;
  }

  /** @param {string} slug @returns {Board | null} */
  function boardFor(slug) {
    const known = boards.get(slug);
    if (known) return known;
    const resolved = resolveBoardPath(root, slug);
    if (!('abs' in resolved)) return null;
    /** @type {Board} */
    const board = {
      slug,
      abs: resolved.abs,
      subscribers: new Set(),
      memory: null,
      signature: null,
      queue: Promise.resolve(),
      saving: Promise.resolve(),
      nextSave: null,
      waitsForTurn: false,
      pending: null,
      incomplete: false,
      flushTimer: null,
      retryTimer: null,
      checkTimer: null,
      invalidHash: null,
      lastWrittenHash: null,
      seen: new Set(),
      diskVersions: new Map(),
    };
    boards.set(slug, board);
    return board;
  }

  /**
   * Every scene sent to a client goes through here: `iframe` elements are not supported, so
   * none is ever sent, and a link whose scheme is not allowed is sent with `link: null`,
   * whatever the file holds. The file itself is never rewritten for either: an iframe or a
   * disallowed link an agent wrote stays in it, untouched, until its author removes it.
   * @param {Board} board
   * @param {any[]} elements
   */
  function forClients(board, elements) {
    /** @type {any[]} */
    const shown = [];
    let linkCleared = false;
    for (const element of elements) {
      if (isFrame(element)) continue;
      if (hasDisallowedLink(element)) {
        linkCleared = true;
        shown.push({ ...element, link: null });
      } else {
        shown.push(element);
      }
    }
    if (shown.length !== elements.length) {
      warnOnce(board, 'WARN iframe elements are not supported: the frame element(s) in the file are never sent to clients');
    }
    if (linkCleared) {
      warnOnce(board, 'WARN element link(s) in the file cleared: only http, https and mailto links are sent to clients');
    }
    return shown;
  }

  /** @param {Board} board @returns {Record<string, any>} */
  function sceneMessage(board, source = 'remote') {
    const memory = /** @type {Memory} */ (board.memory);
    return {
      type: 'scene',
      slug: board.slug,
      source,
      elements: forClients(board, memory.elements),
      appState: { ...memory.appState, pairsketchRevision: memory.revision },
      // The initial state of the lock rides on the scene a client gets when it connects.
      ...(source === 'connect' ? { locked } : {}),
    };
  }

  /**
   * @param {Board} board
   * @param {Record<string, any>} message
   * @param {Set<Client>} [except]
   */
  function broadcast(board, message, except) {
    for (const client of board.subscribers) {
      if (except?.has(client) || client.closed) continue;
      client.send(message);
      counters.broadcasts += 1;
    }
  }

  /**
   * One disk read, parsed. Kinds: ok, invalid, missing, refused, error.
   * @param {{ abs: string }} board
   * @returns {Promise<DiskRead>}
   */
  async function readDisk(board) {
    const result = await readBoardText(board.abs);
    if (!result.ok) {
      if (result.reason === 'too-large') {
        return { kind: 'invalid', hash: `too-large:${result.detail}`, signature: null, reason: `file too large (${result.detail})` };
      }
      return { kind: result.reason, detail: result.detail };
    }
    const hash = sha256(result.text);
    const { scene, warnings } = parseScene(result.text);
    if (scene === null) {
      const reason = warnings.find((entry) => entry.rule === 'scene/unparseable')?.message ?? 'unparseable';
      return { kind: 'invalid', hash, signature: result.signature, reason };
    }
    return {
      kind: 'ok', hash, signature: result.signature, scene, warnings,
    };
  }

  /** @param {Board} board @param {Array<{ rule: string, elementId: string | null, message: string }>} warnings */
  function logParseWarnings(board, warnings) {
    for (const entry of warnings) {
      warnOnce(board, `${entry.rule}${entry.elementId ? ` ${entry.elementId}` : ''}: ${entry.message}`);
    }
  }

  /**
   * Remembers the version each element has in the file (as read or as written): a later copy
   * holding a lower one is an old copy. Without `replace`, a lower version never lowers the record.
   * @param {Board} board
   * @param {any[]} elements
   * @param {boolean} replace
   */
  function noteDiskVersions(board, elements, replace) {
    if (replace) board.diskVersions = new Map();
    for (const element of elements) {
      if (!isObject(element) || typeof element['id'] !== 'string') continue;
      const version = typeof element['version'] === 'number' ? element['version'] : 0;
      const known = board.diskVersions.get(element['id']);
      if (known === undefined || version > known) board.diskVersions.set(element['id'], version);
    }
  }

  /** @param {any} disk @returns {Memory} */
  function memoryFromDisk(disk) {
    const { elements, appState, files } = disk.scene;
    return {
      elements,
      appState: filterDiskAppState(appState),
      files,
      hash: disk.hash,
      revision: typeof appState['pairsketchRevision'] === 'number' ? appState['pairsketchRevision'] : 0,
    };
  }

  /**
   * Folds a changed file into the memory: tombstones or kept removals depending on the
   * revision guard, implicit version bump, then a `remote` broadcast. Never writes.
   * @param {Board} board
   * @param {any} disk
   * @returns {boolean} true when the file lacks an image that the memory still shows
   */
  function applyDisk(board, disk) {
    const memory = /** @type {Memory} */ (board.memory);
    const revision = memory.revision;
    const read = disk.scene.appState['pairsketchRevision'];
    const status = revisionStatus(read, revision);
    /** @type {any[]} */
    let elements;
    if (status === 'current') {
      const result = tombstoneMissing(memory.elements, disk.scene.elements);
      elements = result.elements;
      if (result.tombstoned.length > 0) {
        counters.tombstoned += result.tombstoned.length;
        warn(board, `${result.tombstoned.length} element(s) removed from disk, kept as deleted`);
      }
    } else {
      const result = keepMissing(memory.elements, disk.scene.elements);
      elements = result.elements;
      counters.removalsIgnored += result.kept.length;
      if (result.kept.length > 0 || status === 'ahead') {
        warn(board, `${result.kept.length} removal(s) ignored (stale copy, revision ${read ?? 'none'} read / ${revision} current)`);
      }
    }
    const { elements: bumped } = bumpEditedElements(memory.elements, elements, status === 'current' ? {} : { diskFloor: board.diskVersions });
    noteDiskVersions(board, disk.scene.elements, false);
    const images = liveImages(bumped);
    /** @type {Record<string, any>} pictures of the drawing that a stale copy left out, while an image uses them */
    const kept = {};
    if (status !== 'current') {
      for (const { fileId } of images) {
        const entry = typeof fileId === 'string' && embeddedFile(disk.scene.files, fileId) === null ? embeddedFile(memory.files, fileId) : null;
        if (entry !== null) kept[fileId] = entry;
      }
    }
    board.memory = {
      elements: bumped,
      appState: filterDiskAppState(disk.scene.appState),
      files: { ...disk.scene.files, ...kept },
      hash: disk.hash,
      revision,
    };
    broadcast(board, sceneMessage(board));
    const written = new Map(liveImages(disk.scene.elements).map((element) => [element['id'], element['fileId']]));
    return Object.keys(kept).length > 0 || images.some(({ id, fileId }) => !written.has(id) || written.get(id) !== fileId);
  }

  /**
   * Reads the file and folds it into the memory when it changed. Runs inside the queue. Never writes.
   * @param {Board} board
   * @returns {Promise<'same' | 'changed' | 'invalid' | 'missing' | 'refused' | 'error'>}
   */
  async function syncFromDisk(board) {
    const disk = await readDisk(board);
    if (disk.kind === 'missing') {
      board.signature = 'missing';
      warnOnce(board, 'board file is missing');
      return 'missing';
    }
    if (disk.kind === 'refused' || disk.kind === 'error') {
      board.signature = await probeSignature(board.abs);
      warnOnce(board, `board file cannot be read (${disk.detail})`);
      return disk.kind;
    }
    if (disk.kind === 'invalid') {
      board.signature = disk.signature ?? await probeSignature(board.abs);
      if (disk.hash !== board.invalidHash) {
        board.invalidHash = disk.hash;
        warn(board, `invalid board file (${disk.reason}); not broadcast, not overwritten`);
      }
      return 'invalid';
    }
    board.invalidHash = null;
    board.seen.delete('board file is missing');
    board.signature = disk.signature;
    logParseWarnings(board, disk.warnings);
    const memory = /** @type {Memory} */ (board.memory);
    if (disk.hash === memory.hash) {
      if (disk.hash === board.lastWrittenHash) counters.echoSkipped += 1;
      return 'same';
    }
    board.incomplete = applyDisk(board, disk);
    if (board.incomplete) warn(board, 'a stale copy left out image(s) that are still shown: written back to the file');
    return 'changed';
  }

  /**
   * Reads the file for those who only look, and has it completed when it lacks an image that is
   * shown: `prune` reads it, and must not wait for the next edit of the human. Runs inside the queue.
   * @param {Board} board
   */
  async function follow(board) {
    const status = await syncFromDisk(board);
    if (board.incomplete) void save(board);
    return status;
  }

  /** Says once that a write failed. @param {Board} board @param {unknown} error @returns {string} its code */
  function writeFailed(board, error) {
    const code = String(/** @type {any} */ (error)?.code ?? 'error');
    warnOnce(board, `write failed (${code})`);
    board.waitsForTurn = code === 'LOCKED' || code === 'LOCK_LOST';
    return code;
  }

  /**
   * Writes these elements to the file, cleaned and with the next revision; they then are the
   * memory. Runs inside the queue, on a memory in step with the file. Never broadcasts.
   * @param {Board} board
   * @param {any[]} elements
   * @param {Record<string, any>} appState
   * @param {import('./files.mjs').Turn} turn
   * @returns {Promise<{ failure: string } | { repaired: boolean }>} the code of the error that kept it
   *   from writing, or whether order keys had to be changed
   */
  async function writeMemory(board, elements, appState, turn) {
    const memory = /** @type {Memory} */ (board.memory);
    const pruned = pruneDanglingBindings(elements);
    for (const entry of pruned.warnings) warnOnce(board, `${entry.rule} ${entry.elementId ?? ''}: ${entry.message}`);
    const repaired = repairIndices(pruned.elements);
    for (const change of repaired.changes) {
      warnOnce(board, `index of ${change.id} repaired (${change.from ?? 'none'} -> ${change.to})`);
    }
    const revision = memory.revision + 1;
    const text = serializeScene({
      elements: repaired.elements,
      appState: { ...appState, pairsketchRevision: revision },
      files: memory.files,
    });
    const hash = sha256(text);
    const previousHash = memory.hash;
    memory.hash = hash;
    board.lastWrittenHash = hash;
    /** @type {string} */
    let writtenSignature;
    try {
      writtenSignature = await writeBoardAtomic(board.abs, text, turn.check);
    } catch (error) {
      memory.hash = previousHash;
      return { failure: writeFailed(board, error) };
    }
    board.incomplete = false;
    for (const line of board.seen) if (line.startsWith('write failed')) board.seen.delete(line);
    counters.writes += 1;
    noteDiskVersions(board, repaired.elements, true);
    board.memory = {
      elements: repaired.elements,
      appState,
      files: memory.files,
      hash,
      revision,
    };
    board.signature = writtenSignature;
    return { repaired: repaired.changes.length > 0 };
  }

  /**
   * The pictures of an update that is kept count as changed now: `prune` reads the file, which
   * does not have their elements yet.
   * @param {Board} board
   * @param {Pending} pending
   */
  async function touchPictures(board, pending) {
    for (const { fileId } of liveImages(pending.elements)) {
      if (typeof fileId !== 'string') continue;
      try {
        await touchImage(imagesFolderOf(board.abs), fileId);
      } catch (error) {
        warnOnce(board, `WARN picture(s) of an update that waits not marked as used (${/** @type {any} */ (error)?.code ?? 'error'})`);
      }
    }
  }

  /**
   * Merges the pending client update into the memory and writes it. Runs inside the queue. An
   * update that the file cannot take is kept, whatever the reason, and tried again: so `saved`
   * always covers every update that the client sent before.
   * @param {Board} board
   * @param {{ turn: import('./files.mjs').Turn } | { error: unknown }} given the turn, or why there is none
   */
  async function flushPending(board, given) {
    // Reading needs no turn: the tabs get what the file holds, and what is wrong with it is said first.
    const status = await syncFromDisk(board);
    const { pending } = board;
    if (pending === null && !board.incomplete) return;
    /** @param {string} code @param {string} message */
    const keep = async (code, message) => {
      for (const sender of pending?.senders ?? []) if (!sender.closed) sender.send({ type: 'error', slug: board.slug, code, message });
      if (board.retryTimer !== null || stopped) return;
      board.retryTimer = setTimeout(() => {
        board.retryTimer = null;
        void save(board);
      }, RETRY_DELAY_MS);
      if (pending !== null) await touchPictures(board, pending);
    };
    if (status === 'invalid') {
      await keep('disk-invalid', 'the file on disk is not a valid scene; the update is kept and applied once it is valid again');
      return;
    }
    if (status === 'missing') {
      await keep('board-missing', 'the board file no longer exists; the update is kept and applied once it is back');
      return;
    }
    if (status === 'refused' || status === 'error') {
      await keep('not-found', 'the board file cannot be used; the update is kept and applied once it can be');
      return;
    }
    /** @param {string} failure */
    const keepUnwritten = (failure) => keep(failure === 'EREFUSED' ? 'not-found' : 'disk-invalid', 'the board file could not be written; the update is kept and tried again');
    if ('error' in given) {
      await keepUnwritten(writeFailed(board, given.error));
      return;
    }
    board.pending = null;
    const memory = /** @type {Memory} */ (board.memory);
    let merged = memory.elements;
    let visibleState = memory.appState;
    if (pending !== null) {
      merged = reconcileElements(memory.elements, pending.elements);
      for (const { ids, order } of pending.placements.values()) merged = placeMoved(memory.elements, merged, pending.elements, ids, order);
      visibleState = { ...filterDiskAppState(memory.appState), ...filterClientAppState(pending.appState) };
    }
    const outcome = await writeMemory(board, merged, visibleState, given.turn);
    if ('failure' in outcome) {
      // Another update may have come during the write.
      if (pending !== null) board.pending = board.pending === null ? pending : joinPending(pending, board.pending);
      await keepUnwritten(outcome.failure);
      return;
    }
    // `saved` goes first: the scene then finds a page that waits for nothing, and is followed.
    for (const [client, seq] of pending?.sequences ?? []) {
      if (!client.closed) client.send({ type: 'saved', slug: board.slug, seq });
    }
    // A sender that is alone has it all, but for the order keys that were changed: without them the
    // next element of the agent would not go to the same place on its page as in the file.
    broadcast(board, sceneMessage(board), pending?.senders.size === 1 && !outcome.repaired ? pending.senders : undefined);
  }

  /**
   * Writes what the file lacks, if anything, in the turn of this server. It never rejects, and must
   * not be awaited inside the queue, which it needs. A save that waits for its turn takes all that
   * comes meanwhile, so a second one is not started.
   * @param {Board} board
   * @returns {Promise<void>}
   */
  function save(board) {
    if (board.nextSave !== null) return board.nextSave;
    const run = board.saving.then(() => saveInTurn(board));
    board.nextSave = run;
    board.saving = run;
    return run;
  }

  /** @param {Board} board */
  async function saveInTurn(board) {
    const { signal } = stopping;
    const needed = () => !signal.aborted && board.memory !== null && (board.pending !== null || board.incomplete);
    if (needed()) {
      const given = await takeTurn(board.abs, signal).then((turn) => ({ turn }), (error) => ({ error }));
      await enqueue(board, async () => {
        board.nextSave = null;
        board.waitsForTurn = false;
        if (needed()) await flushPending(board, given);
      });
      if ('turn' in given) await given.turn.end();
    } else {
      board.nextSave = null;
    }
    if (board.subscribers.size === 0) await forget(board);
  }

  /**
   * Drops the memory of a board that no tab has open, but not an edit that another writer keeps
   * from the file: the next try writes it, then comes here again.
   * @param {Board} board
   */
  function forget(board) {
    return enqueue(board, async () => {
      if (board.subscribers.size > 0) return;
      if (board.waitsForTurn && (board.pending !== null || board.incomplete)) return;
      clearTimeout(board.checkTimer);
      board.checkTimer = null;
      clearTimeout(board.retryTimer);
      board.retryTimer = null;
      board.memory = null;
      board.pending = null;
      board.incomplete = false;
      if (boards.get(board.slug) === board) boards.delete(board.slug);
    });
  }

  /**
   * The path of a board whose file is there, not behind a link; null otherwise.
   * @param {string} slug
   * @returns {Promise<{ slug: string, abs: string } | null>}
   */
  async function locate(slug) {
    const resolved = resolveBoardPath(root, slug);
    return 'abs' in resolved && await isBoardFile(resolved.abs) ? { slug, abs: resolved.abs } : null;
  }

  /**
   * `files` of a drawing: from the memory, brought up to date, when the board is open; else from
   * the disk. Null when the drawing cannot be read.
   * @param {{ slug: string, abs: string }} located
   * @returns {Promise<Record<string, any> | null>}
   */
  async function embeddedFiles({ slug, abs }) {
    const board = boards.get(slug);
    if (board !== undefined && board.memory !== null) {
      const files = await enqueue(board, async () => {
        if (board.memory !== null && await probeSignature(abs) !== board.signature) await follow(board);
        return board.memory?.files;
      });
      if (files !== undefined) return files;
    }
    const read = await readBoardText(abs);
    return read.ok ? parseScene(read.text).scene?.files ?? null : null;
  }

  /** @param {Board} board @param {number} delay */
  function scheduleCheck(board, delay) {
    if (board.checkTimer !== null || stopped) return;
    board.checkTimer = setTimeout(() => {
      board.checkTimer = null;
      void enqueue(board, async () => {
        if (board.memory === null) return;
        const status = await follow(board);
        if (board.pending !== null && (status === 'same' || status === 'changed')) void save(board);
      });
    }, delay);
  }

  /** @param {string | null} filename */
  function onWatchEvent(filename) {
    if (typeof filename !== 'string' || filename.length === 0) {
      for (const board of boards.values()) if (board.memory !== null) scheduleCheck(board, WATCH_DELAY_MS);
      return;
    }
    if (!filename.endsWith(BOARD_EXTENSION)) return;
    const board = boards.get(filename.slice(0, -BOARD_EXTENSION.length));
    if (board && board.memory !== null) scheduleCheck(board, WATCH_DELAY_MS);
  }

  async function pollOnce() {
    if (polling || stopped) return;
    polling = true;
    try {
      for (const board of [...boards.values()]) {
        if (board.memory === null) continue;
        const signature = await probeSignature(board.abs);
        if (signature !== board.signature) scheduleCheck(board, 0);
      }
    } finally {
      polling = false;
    }
  }

  return {
    metrics: counters,

    /** @param {string} rootReal */
    start(rootReal) {
      root = rootReal;
      stopped = false;
      if (watch) {
        try {
          watcher = watchDirectory(rootReal, { persistent: true }, (_event, filename) => onWatchEvent(filename ?? null));
          watcher.on('error', (error) => {
            log(`pairsketch: WARN directory watch failed (${error.message}); polling only`);
            watcher?.close();
            watcher = null;
          });
        } catch (error) {
          log(`pairsketch: WARN directory watch unavailable (${error instanceof Error ? error.message : String(error)}); polling only`);
        }
      }
      pollTimer = setInterval(() => { void pollOnce(); }, pollIntervalMs);
    },

    stop() {
      stopped = true;
      stopping.abort();
      if (pollTimer !== null) clearInterval(pollTimer);
      pollTimer = null;
      watcher?.close();
      watcher = null;
      for (const board of boards.values()) {
        clearTimeout(board.flushTimer);
        clearTimeout(board.retryTimer);
        clearTimeout(board.checkTimer);
      }
      boards.clear();
    },

    /**
     * @param {Client} client
     * @param {string} slug
     * @returns {Promise<{ code: string, message: string } | null>} an error to report, or null
     */
    async subscribe(client, slug) {
      for (;;) {
        const board = boardFor(slug);
        if (board === null) return { code: 'bad-slug', message: 'slug must match ^[a-z0-9][a-z0-9-]{0,63}$' };
        const outcome = await enqueue(board, async () => {
          const current = boards.get(slug);
          if (current === undefined) boards.set(slug, board);
          else if (current !== board) return 'retry';
          if (client.closed) return null;
          if (board.memory === null) {
            const disk = await readDisk(board);
            if (disk.kind === 'missing' || disk.kind === 'refused' || disk.kind === 'error') {
              if (board.subscribers.size === 0) boards.delete(slug);
              return { code: 'not-found', message: 'no such board' };
            }
            if (disk.kind === 'invalid') {
              if (board.subscribers.size === 0) boards.delete(slug);
              return { code: 'disk-invalid', message: `the file on disk is not a valid scene (${disk.reason})` };
            }
            logParseWarnings(board, disk.warnings);
            board.memory = memoryFromDisk(disk);
            noteDiskVersions(board, disk.scene.elements, true);
            board.signature = disk.signature;
            board.invalidHash = null;
          } else {
            await follow(board);
          }
          board.subscribers.add(client);
          client.subscriptions.add(slug);
          client.send(sceneMessage(board, 'connect'));
          return null;
        });
        if (outcome === 'retry') continue;
        return outcome ?? null;
      }
    },

    /**
     * `order` is the stack of the whole page, given when an element is new or moved in it; `seq`
     * comes back in a `saved` message once the update, and those before it, are in the file.
     * @param {Client} client
     * @param {string} slug
     * @param {any[]} elements
     * @param {Record<string, any>} appState
     * @param {{ order?: unknown, seq?: unknown }} [extra]
     * @returns {{ code: string, message: string } | null}
     */
    update(client, slug, elements, appState, { order, seq } = {}) {
      const board = boards.get(slug);
      if (!board || !client.subscriptions.has(slug)) return { code: 'bad-message', message: 'not subscribed to this board' };
      const identified = elements.filter((element) => isObject(element) && typeof element['id'] === 'string' && element['id'].length > 0);
      if (identified.length !== elements.length) warnOnce(board, `${elements.length - identified.length} client element(s) without an id ignored`);
      /** @type {any[]} */
      const usable = [];
      let linkCleared = false;
      for (const element of identified) {
        if (isFrame(element)) continue;
        if (hasDisallowedLink(element)) {
          linkCleared = true;
          usable.push({ ...element, link: null });
        } else {
          usable.push(element);
        }
      }
      // One fixed line per board: the ids are client-controlled, so they are neither
      // logged nor remembered (the once-only set would otherwise grow without bound).
      if (usable.length !== identified.length) warnOnce(board, 'WARN frame element(s) from a client ignored: iframe elements are not supported');
      // One fixed line per board: the link is client-controlled, so it is neither logged nor
      // remembered.
      if (linkCleared) warnOnce(board, 'WARN element link(s) from a client cleared: only http, https and mailto links are allowed');
      /** @type {Pending} */
      const pending = {
        elements: usable,
        appState: cleanClientAppState(board, appState),
        senders: new Set([client]),
        placements: new Map(Array.isArray(order) ? [[client, { ids: new Set(usable.map((element) => element['id'])), order }]] : []),
        sequences: new Map(Number.isSafeInteger(seq) ? [[client, /** @type {number} */ (seq)]] : []),
      };
      board.pending = board.pending === null ? pending : joinPending(board.pending, pending);
      if (board.flushTimer === null) {
        board.flushTimer = setTimeout(() => {
          board.flushTimer = null;
          void save(board);
        }, WRITE_DELAY_MS);
      }
      return null;
    },

    /**
     * The picture that an image shows: the one of the folder, else the one of the drawing.
     * @param {string} slug
     * @param {string} id
     * @returns {Promise<{ bytes: Uint8Array, mimeType: string } | null>}
     */
    async readImage(slug, id) {
      const board = await locate(slug);
      if (board === null) return null;
      const read = await readImage(imagesFolderOf(board.abs), id);
      /** @type {Uint8Array | null} */
      let bytes = null;
      if (read.ok) ({ bytes } = read);
      else if (read.reason === 'missing') bytes = decodeDataUrl(embeddedFile(await embeddedFiles(board), id)?.['dataURL']);
      if (bytes === null || bytes.length > MAX_IMAGE_BYTES) return null;
      const mimeType = inspectImage(bytes)?.mimeType;
      return mimeType === undefined ? null : { bytes, mimeType };
    },

    /**
     * Puts a picture in the folder of a board.
     * @param {string} slug
     * @param {string} name a name inside the rule
     * @param {Uint8Array} bytes
     * @returns {Promise<'created' | 'same' | 'taken' | 'no-board' | 'unreadable'>}
     */
    async storeImage(slug, name, bytes) {
      const board = await locate(slug);
      if (board === null) return 'no-board';
      const files = await embeddedFiles(board);
      if (files === null) return 'unreadable';
      return storeImage(imagesFolderOf(board.abs), name, bytes, files);
    },

    /**
     * The picture of a board, made by a tab that has it open. The file is read first, inside the
     * queue, so that the tabs have what it holds now; the wait for them is outside the queue, and
     * holds back no edit.
     * @param {string} slug
     * @param {string[] | undefined} around ids of the elements to show, or nothing for the whole board
     * @param {AbortSignal} signal
     * @returns {Promise<import('./views.mjs').ViewOutcome>}
     */
    async view(slug, around, signal) {
      const board = boards.get(slug);
      if (board !== undefined && board.subscribers.size > 0) {
        const asked = await enqueue(board, async () => {
          // The last tab left while this waited for its turn.
          if (board.subscribers.size === 0) return { outcome: null };
          const status = await follow(board);
          if (status !== 'same' && status !== 'changed') return { outcome: { refusal: status } };
          const clients = [...board.subscribers];
          if (clients.length === 0) return { outcome: null };
          const live = /** @type {Memory} */ (board.memory).elements.filter((element) => element['isDeleted'] !== true && !isFrame(element));
          if (live.length === 0) return { outcome: { refusal: 'empty' } };
          const known = new Set(live.map((element) => element['id']));
          const unknown = (around ?? []).filter((id) => !known.has(id));
          if (unknown.length > 0) return { outcome: { refusal: 'unknown-ids', ids: unknown } };
          const images = new Map(liveImages(live).map(({ id, fileId }) => [id, typeof fileId === 'string' ? fileId : null]));
          return { outcome: views.ask(clients, { slug, around }, images, signal) };
        });
        if (asked === undefined) return { refusal: 'error' };
        const outcome = await asked.outcome;
        if (outcome !== null) return outcome;
      }
      const resolved = resolveBoardPath(root, slug);
      const { kind } = 'abs' in resolved ? await readDisk(resolved) : { kind: 'missing' };
      return { refusal: kind === 'ok' ? 'no-tab' : kind };
    },

    awaitsView: views.awaits,
    answerView: views.answer,
    failView: views.fail,

    /** @param {Client} client */
    release(client) {
      views.release(client);
      for (const slug of client.subscriptions) {
        const board = boards.get(slug);
        if (!board) continue;
        board.subscribers.delete(client);
        if (board.subscribers.size > 0) continue;
        clearTimeout(board.flushTimer);
        board.flushTimer = null;
        void save(board);
      }
      client.subscriptions.clear();
    },

    /** @returns {Promise<Array<{ slug: string, title: string }>>} */
    async list() {
      const { boards: found, skipped } = await listBoards(root);
      for (const { name, why } of skipped) {
        if (reportedFiles.has(name)) continue;
        reportedFiles.add(name);
        log(`pairsketch: WARN skipped ${JSON.stringify(name)}: ${why}`);
      }
      return found;
    },

    /**
     * @param {string} slug
     * @param {string | undefined} title
     * @returns {Promise<'created' | 'exists' | 'bad-slug'>}
     */
    async create(slug, title) {
      const resolved = resolveBoardPath(root, slug);
      if (!('abs' in resolved)) return 'bad-slug';
      const text = serializeScene(emptyScene(title));
      return (await createExclusive(resolved.abs, text)) ? 'created' : 'exists';
    },
  };
}

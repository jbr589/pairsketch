// Board hub: the authoritative in-memory state of every board that has a subscriber, the
// detection of disk changes (watch and polling), the merge on write and the broadcast.
//
// One serial queue per board keeps disk reads, merges and writes from interleaving.

import { watch as watchDirectory } from 'node:fs';
import {
  bumpEditedElements,
  emptyScene,
  filterClientAppState,
  filterDiskAppState,
  isAllowedLink,
  keepMissing,
  parseScene,
  pruneDanglingBindings,
  reconcileElements,
  repairIndices,
  revisionStatus,
  serializeScene,
  tombstoneMissing,
} from '../scene/index.mjs';
import {
  BOARD_EXTENSION, resolveBoardPath,
} from './guards.mjs';
import {
  createBoardExclusive, listBoardFiles, probeSignature, readBoardText, sha256, writeBoardAtomic,
} from './files.mjs';

/** True for an `iframe` element, whatever its content: pairsketch forbids them all. @param {any} element */
const isFrame = (element) => isObject(element) && element['type'] === 'iframe';

/** True when an element `link` is a string whose scheme is not http, https or mailto. @param {any} element */
const hasDisallowedLink = (element) => typeof element['link'] === 'string' && !isAllowedLink(element['link']);

/** Throttle between the first `update` of a burst and the write. */
const WRITE_DELAY_MS = 120;
/** Delay that groups the events of one change before the file is read. */
const WATCH_DELAY_MS = 30;

/**
 * @typedef {{ send(message: Record<string, any>): void, closed: boolean, subscriptions: Set<string> }} Client
 * @typedef {{ elements: any[], appState: Record<string, any>, files: Record<string, any>, hash: string, revision: number }} Memory
 * @typedef {{ elements: any[], appState: Record<string, any>, senders: Set<Client> }} Pending
 * @typedef {{
 *   slug: string, abs: string, subscribers: Set<Client>, memory: Memory | null, signature: string | null,
 *   queue: Promise<unknown>, pending: Pending | null, flushTimer: any, checkTimer: any,
 *   invalidHash: string | null, lastWrittenHash: string | null, seen: Set<string>,
 *   diskVersions: Map<string, number>,
 * }} Board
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
  /** @type {string} */
  let root = '';
  /** @type {import('node:fs').FSWatcher | null} */
  let watcher = null;
  /** @type {any} */
  let pollTimer = null;
  let polling = false;
  let stopped = false;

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
      pending: null,
      flushTimer: null,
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
   * @param {Board} board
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
    board.memory = {
      elements: bumped,
      appState: filterDiskAppState(disk.scene.appState),
      files: disk.scene.files,
      hash: disk.hash,
      revision,
    };
    broadcast(board, sceneMessage(board));
  }

  /**
   * Reads the file and folds it into the memory when it changed. Runs inside the queue.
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
    applyDisk(board, disk);
    return 'changed';
  }

  /**
   * Merges the pending client update into the memory and writes it. Runs inside the queue.
   * @param {Board} board
   */
  async function flushPending(board) {
    if (board.pending === null) return;
    if (board.memory === null) {
      board.pending = null;
      return;
    }
    const status = await syncFromDisk(board);
    const { pending: seen } = board;
    if (seen === null) return;
    /** @param {string} code @param {string} message */
    const tell = (code, message) => {
      for (const sender of seen.senders) if (!sender.closed) sender.send({ type: 'error', slug: board.slug, code, message });
    };
    if (status === 'invalid') {
      tell('disk-invalid', 'the file on disk is not a valid scene; the update is kept and applied once it is valid again');
      return;
    }
    if (status === 'missing') {
      board.pending = null;
      tell('board-missing', 'the board file no longer exists');
      return;
    }
    if (status === 'refused' || status === 'error') {
      board.pending = null;
      tell('not-found', 'the board file cannot be used');
      return;
    }
    const pending = seen;
    board.pending = null;
    const memory = /** @type {Memory} */ (board.memory);
    const merged = reconcileElements(memory.elements, pending.elements);
    const pruned = pruneDanglingBindings(merged);
    for (const entry of pruned.warnings) warnOnce(board, `${entry.rule} ${entry.elementId ?? ''}: ${entry.message}`);
    const repaired = repairIndices(pruned.elements);
    for (const change of repaired.changes) {
      warnOnce(board, `index of ${change.id} repaired (${change.from ?? 'none'} -> ${change.to})`);
    }
    const revision = memory.revision + 1;
    const visibleState = { ...filterDiskAppState(memory.appState), ...filterClientAppState(pending.appState) };
    const text = serializeScene({
      elements: repaired.elements,
      appState: { ...visibleState, pairsketchRevision: revision },
      files: memory.files,
    });
    const hash = sha256(text);
    const previousHash = memory.hash;
    memory.hash = hash;
    board.lastWrittenHash = hash;
    /** @type {string} */
    let writtenSignature;
    try {
      writtenSignature = await writeBoardAtomic(board.abs, text);
    } catch (error) {
      memory.hash = previousHash;
      const code = /** @type {any} */ (error)?.code;
      warn(board, `write failed (${code ?? 'error'})`);
      tell(code === 'EREFUSED' ? 'not-found' : 'disk-invalid', 'the board file could not be written');
      return;
    }
    counters.writes += 1;
    noteDiskVersions(board, repaired.elements, true);
    board.memory = {
      elements: repaired.elements,
      appState: visibleState,
      files: memory.files,
      hash,
      revision,
    };
    board.signature = writtenSignature;
    broadcast(board, sceneMessage(board), pending.senders.size === 1 ? pending.senders : undefined);
  }

  /** @param {Board} board @param {number} delay */
  function scheduleCheck(board, delay) {
    if (board.checkTimer !== null || stopped) return;
    board.checkTimer = setTimeout(() => {
      board.checkTimer = null;
      void enqueue(board, async () => {
        if (board.memory === null) return;
        const status = await syncFromDisk(board);
        if (board.pending !== null && (status === 'same' || status === 'changed')) await flushPending(board);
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
      if (pollTimer !== null) clearInterval(pollTimer);
      pollTimer = null;
      watcher?.close();
      watcher = null;
      for (const board of boards.values()) {
        clearTimeout(board.flushTimer);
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
            await syncFromDisk(board);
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
     * @param {Client} client
     * @param {string} slug
     * @param {any[]} elements
     * @param {Record<string, any>} appState
     * @returns {{ code: string, message: string } | null}
     */
    update(client, slug, elements, appState) {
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
      const pending = board.pending ?? { elements: [], appState: {}, senders: new Set() };
      pending.elements = reconcileElements(pending.elements, usable);
      pending.appState = { ...pending.appState, ...cleanClientAppState(board, appState) };
      pending.senders.add(client);
      board.pending = pending;
      if (board.flushTimer === null) {
        board.flushTimer = setTimeout(() => {
          board.flushTimer = null;
          void enqueue(board, () => flushPending(board));
        }, WRITE_DELAY_MS);
      }
      return null;
    },

    /** @param {Client} client */
    release(client) {
      for (const slug of client.subscriptions) {
        const board = boards.get(slug);
        if (!board) continue;
        board.subscribers.delete(client);
        if (board.subscribers.size > 0) continue;
        void enqueue(board, async () => {
          if (board.subscribers.size > 0) return;
          clearTimeout(board.flushTimer);
          board.flushTimer = null;
          if (board.pending !== null) await flushPending(board);
          if (board.subscribers.size > 0) return;
          clearTimeout(board.checkTimer);
          board.checkTimer = null;
          board.memory = null;
          board.pending = null;
          if (boards.get(slug) === board) boards.delete(slug);
        });
      }
      client.subscriptions.clear();
    },

    /** @returns {Promise<Array<{ slug: string, title: string }>>} */
    async list() {
      const { slugs, skipped } = await listBoardFiles(root);
      for (const { name, why } of skipped) {
        if (reportedFiles.has(name)) continue;
        reportedFiles.add(name);
        log(`pairsketch: WARN skipped ${JSON.stringify(name)}: ${why}`);
      }
      return Promise.all(slugs.map(async (slug) => {
        const resolved = resolveBoardPath(root, slug);
        if (!('abs' in resolved)) return { slug, title: slug };
        const result = await readBoardText(resolved.abs);
        if (!result.ok) return { slug, title: slug };
        const { scene } = parseScene(result.text);
        const name = scene?.appState['name'];
        return { slug, title: typeof name === 'string' && name.trim().length > 0 ? name : slug };
      }));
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
      return (await createBoardExclusive(resolved.abs, text)) ? 'created' : 'exists';
    },
  };
}

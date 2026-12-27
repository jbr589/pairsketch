import {
  bumpVersion, CaptureUpdateAction, Excalidraw, getCommonBounds, MainMenu, mutateElement, newElementWith, restoreElements,
} from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { useCallback, useEffect, useRef, useState } from 'react';
import { decodeDataUrl, imageNameOf, inspectImage, liveImages } from '../../src/scene/index.mjs';
import { drawBoard, imagesIn, regionToShow } from './logic/board-picture';
import { changedIds, dropFrames, filterOutgoing, keptIds, prepareIncoming, shouldSendUpdate } from './logic/edits.mjs';
import { imageStep, pastedPictures, refusalText, unbindFrom, unsavedText, uploadOutcome } from './logic/images.mjs';
import { isShowable, PictureRefusal, textBesideImages, toDataUrl, treatPicture, type Bytes } from './logic/pictures';
import { fetchImage, getToken, postImage, postView, rejectToken, type AuthState } from './session';

// Destructured once, so the JSX below stays short and free of member chains.
const { OPEN: SOCKET_OPEN } = WebSocket;
const { SearchMenu, Help: HelpItem, ChangeCanvasBackground } = MainMenu.DefaultItems;

type Elem = { id: string } & Record<string, any>;
type Link = 'connecting' | 'live' | 'offline' | 'denied';

interface SceneMessage {
  type: 'scene';
  slug: string;
  source: 'connect' | 'remote';
  elements: Elem[];
  appState?: Record<string, any>;
  locked?: boolean;
}

/** An agent wants to see the board: all of it, or what is around these elements. */
interface ViewMessage {
  type: 'view';
  slug: string;
  id: string;
  around?: string[];
}

/** What the page keeps between renders without ever rendering it. */
interface Mutable {
  api: ExcalidrawImperativeAPI | null;
  /** True once the Excalidraw API is there and one tick has passed. */
  ready: boolean;
  queue: Array<SceneMessage | ViewMessage>;
  /** Requests for a picture of the board, until the next render. */
  asked: ViewMessage[];
  /** Version stamps of the scene as last applied or sent, by id; never live element objects. */
  baseline: Map<string, Elem>;
  /** Ids of the elements that the server has in the file. */
  known: Set<string>;
  /** Elements sent and not yet in the file, with the number of the last update that has them. */
  inFlight: Map<string, number>;
  sequence: number;
  /** Uploads that are running, by `fileId`. */
  uploads: Map<string, AbortController>;
  /**
   * Pictures that the server has just stored, only while their elements are being sent: an element
   * that goes later has its picture posted again, so that `pairsketch prune` finds a recent file.
   */
  stored: Set<string>;
  /** Pictures that came from the server, and those being asked for. */
  served: Set<string>;
  loading: Map<string, Promise<void>>;
  /** Names of the pictures already treated: the editor may be given them as they are. */
  treated: Set<string>;
  /** Persistent appState keys as last applied or sent. */
  knownState: { viewBackgroundColor?: string; gridSize?: number };
  locked: boolean;
  lockSeeded: boolean;
  /** True once a `connect` scene has been applied on the current socket: no update goes out before. */
  synced: boolean;
  socket: WebSocket | null;
  sendTimer: number | null;
}

const SEND_DELAY_MS = 100;
/** Between two tries for the pictures that are not there yet, or not whole. */
const PICTURE_RETRY_MS = 4_000;
const PICTURE_TIMEOUT_MS = 30_000;
const UPLOAD_RETRY_MS = 2_000;
const UPLOAD_TIMEOUT_MS = 120_000;
/** For the picture of the board that an agent asks for: the wait for the images, and between two tries for them. */
const VIEW_IMAGES_MS = 5_000;
const VIEW_RETRY_MS = 500;
const VIEW_TIMEOUT_MS = 15_000;
/** Longest list, in characters, of the images that are drawn without their picture: it goes in a header. */
const VIEW_MISSING_LENGTH = 1_000;
/** Between two tries to open a board whose file is away, or is not a scene. */
const SUBSCRIBE_RETRY_MS = 2_000;

const LOCKED_TEXT = 'The picture was not added: the board is locked.';
const ADDRESS_TEXT = 'The address of an image was left out of the paste: copy the picture itself to add it.';
const notAdded = (reason: string) => `The picture was not added: ${reason}.`;

const pause = (ms: number): Promise<void> => new Promise((done) => window.setTimeout(done, ms));

const stamp = ({ id, version, versionNonce, index }: Elem): Elem => ({ id, version, versionNonce, index });

const carriesFile = (transfer: DataTransfer | null): transfer is DataTransfer =>
  transfer !== null && (transfer.files.length > 0 || Array.from(transfer.items).some((item) => item.kind === 'file'));

/** True when a paste goes to a text field, which takes the text and nothing else. */
function isTyping(): boolean {
  const { activeElement } = document;
  return activeElement instanceof HTMLTextAreaElement
    || (activeElement instanceof HTMLInputElement && !['radio', 'checkbox', 'button', 'range', 'color'].includes(activeElement.type))
    || (activeElement instanceof HTMLElement && activeElement.isContentEditable);
}

/**
 * A paste never adds an iframe element: the pasted elements are stripped of them before the
 * editor inserts anything (the rest of the paste goes through).
 */
function refuseFrames(data: { elements?: readonly Elem[] }): boolean {
  if (data.elements !== undefined) data.elements = dropFrames(data.elements) as any;
  return true;
}

/** Gives `mine`, an object of the editor, everything that `element` has, and nothing else. */
function become(mine: Elem, element: Elem): Elem {
  for (const key of Object.keys(mine)) if (!(key in element)) delete mine[key];
  // The editor remembers how an object is drawn until it changes it itself, and its bounds until
  // the object has another version, but the same version may come with another content. Both are
  // forgotten here, on values that suit every element, however odd its own are; NaN is always a change.
  mutateElement(mine as any, { width: NaN }, false);
  getCommonBounds([Object.assign(mine, { type: 'rectangle', version: 0 }) as any]);
  return Object.assign(mine, element);
}

/**
 * Shows these elements, out of the undo history, in the objects that the editor already has. In
 * the middle of a gesture it holds some of them (the shape an arrow starts from, what is under the
 * pointer, what is resized) and changes them later: a copy in their place would miss that change.
 */
function showElements(excalidraw: ExcalidrawImperativeAPI, elements: readonly unknown[], appState: Record<string, unknown>): void {
  const held = new Map<string, Elem>(excalidraw.getSceneElementsIncludingDeleted().map((element) => [element.id, element as any]));
  excalidraw.updateScene({ elements, appState, captureUpdate: CaptureUpdateAction.NEVER } as any);
  // Only now: to tell the edits of the user from this change, the editor compared the two scenes.
  const shown = (excalidraw.getSceneElementsIncludingDeleted() as readonly Elem[]).map((element) => {
    const mine = held.get(element['id']);
    return mine === undefined || mine === element ? element : become(mine, element);
  });
  excalidraw.updateScene({ elements: shown } as any);
}

function formatViewport(scrollX: number, scrollY: number, zoom: number): string {
  return `${scrollX.toFixed(2)},${scrollY.toFixed(2)},${zoom.toFixed(2)}`;
}

export function BoardView({ slug }: { slug: string }) {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [locked, setLocked] = useState(false);
  const [revision, setRevision] = useState(0);
  const [count, setCount] = useState(0);
  const [viewport, setViewport] = useState('0.00,0.00,1.00');
  const [link, setLink] = useState<Link>('connecting');
  const [problem, setProblem] = useState<string | null>(null);
  const [title, setTitle] = useState(slug);
  const [auth, setAuth] = useState<AuthState | undefined>(undefined);
  /** Images on the page that are not in the file. */
  const [unsaved, setUnsaved] = useState(0);
  /** Why a picture was not added, until the user dismisses it or adds another one. */
  const [notice, setNotice] = useState<string | null>(null);
  /** Requests for a picture received so far: each one makes a render, after which it is answered. */
  const [asks, setAsks] = useState(0);

  const state = useRef<Mutable>({
    api: null,
    ready: false,
    queue: [],
    asked: [],
    baseline: new Map(),
    known: new Set(),
    inFlight: new Map(),
    sequence: 0,
    uploads: new Map(),
    stored: new Set(),
    served: new Set(),
    loading: new Map(),
    treated: new Set(),
    knownState: {},
    locked: false,
    lockSeeded: false,
    synced: false,
    socket: null,
    sendTimer: null,
  });

  /** What to do with an image of the page, now. */
  const stepOf = useCallback((element: Elem) => {
    const { api: excalidraw, known, inFlight, stored, served, loading } = state.current;
    // Sent already: a further edit follows it.
    if (inFlight.has(element['id'])) return 'send';
    const { pendingImageElementId, newElement } = (excalidraw as ExcalidrawImperativeAPI).getAppState();
    return imageStep(element, {
      known,
      busy: new Set([pendingImageElementId, newElement?.id]),
      stored,
      served,
      loading: new Set(loading.keys()),
      files: (excalidraw as ExcalidrawImperativeAPI).getFiles(),
    });
  }, []);

  const countUnsaved = useCallback(() => {
    const { api: excalidraw, known } = state.current;
    if (excalidraw === null) return;
    const images = liveImages(excalidraw.getSceneElementsIncludingDeleted()) as Elem[];
    setUnsaved(images.filter((image) => !known.has(image['id']) && ['store', 'send'].includes(stepOf(image))).length);
  }, [stepOf]);

  /** Takes off the page the images that cannot be kept; the arrows bound to them stay, unbound. */
  const removeImages = useCallback((gone: ReadonlySet<string>) => {
    const { api: excalidraw } = state.current;
    if (excalidraw === null || gone.size === 0) return;
    const elements = excalidraw.getSceneElementsIncludingDeleted().map((element) => {
      const change = gone.has(element.id) ? { isDeleted: true } : unbindFrom(element as any, gone);
      return change === null ? element : newElementWith(element, change as any);
    });
    excalidraw.updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER });
  }, []);

  /**
   * Sends what the user changed since the baseline, when the board is unlocked. An image that is
   * new to the server is held back: its picture goes first, then this runs again.
   */
  const flushUpdate = useCallback(() => {
    const m = state.current;
    if (m.sendTimer !== null) {
      window.clearTimeout(m.sendTimer);
      m.sendTimer = null;
    }
    const { api: excalidraw, socket } = m;
    if (excalidraw === null || !m.ready) return;
    countUnsaved();
    if (!m.synced) return;
    const current = excalidraw.getSceneElementsIncludingDeleted() as readonly Elem[];
    const persistent = excalidraw.getAppState();
    const stateChange: Record<string, unknown> = {};
    if (persistent.viewBackgroundColor !== m.knownState.viewBackgroundColor) {
      stateChange['viewBackgroundColor'] = persistent.viewBackgroundColor;
    }
    if (persistent.gridSize !== m.knownState.gridSize) stateChange['gridSize'] = persistent.gridSize;
    const changed = changedIds(m.baseline, current);
    const edited = changed.size > 0 || Object.keys(stateChange).length > 0;
    if (!shouldSendUpdate({ locked: m.locked, hasUserEdits: edited })) return;
    if (socket === null || socket.readyState !== SOCKET_OPEN) return;

    const upload = async (fileId: string) => {
      if (m.uploads.has(fileId)) return;
      const bytes = decodeDataUrl(excalidraw.getFiles()[fileId]?.dataURL) as Bytes | null;
      if (bytes === null) return;
      const controller = new AbortController();
      m.uploads.set(fileId, controller);
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(UPLOAD_TIMEOUT_MS)]);
      const status = await postImage(slug, fileId, bytes, signal).catch(() => 0);
      // The connection was closed meanwhile: the next one starts again.
      if (controller.signal.aborted) return;
      m.uploads.delete(fileId);
      const outcome = status === 0 ? 'retry' : uploadOutcome(status);
      if (outcome === 'stored') {
        m.stored.add(fileId);
        flushUpdate();
        m.stored.delete(fileId);
      } else if (outcome === 'retry') {
        window.setTimeout(flushUpdate, UPLOAD_RETRY_MS);
      } else {
        const images = liveImages(excalidraw.getSceneElementsIncludingDeleted()) as Elem[];
        const refused = images.filter((image) => image['fileId'] === fileId && !m.known.has(image['id']) && !m.inFlight.has(image['id']));
        removeImages(new Set(refused.map((image) => image['id'])));
        setNotice(notAdded(refusalText(status)));
      }
    };

    const ready = new Set<string>();
    const lost = new Set<string>();
    for (const element of current) {
      if (!changed.has(element['id'])) continue;
      const step = stepOf(element);
      if (step === 'send') ready.add(element['id']);
      else if (step === 'store') void upload(element['fileId']);
      else if (step === 'lost') lost.add(element['id']);
    }
    const elements = filterOutgoing(current.filter((element) => ready.has(element['id'])), new Set([...m.known, ...ready]));
    if (elements.length > 0 || Object.keys(stateChange).length > 0) {
      m.sequence += 1;
      const moved = elements.some((element) => !m.known.has(element.id) || m.baseline.get(element.id)?.['index'] !== element.index);
      socket.send(
        JSON.stringify({
          type: 'update',
          slug,
          // Nothing in the editor ever sets the status of an image to `saved`.
          elements: elements.map((element) => (element.type === 'image' ? { ...element, status: 'saved' } : element)),
          appState: stateChange,
          seq: m.sequence,
          ...(moved ? { order: current.map((element) => element['id']) } : {}),
        }),
      );
      for (const { id } of elements) m.inFlight.set(id, m.sequence);
      m.knownState = {
        viewBackgroundColor: persistent.viewBackgroundColor,
        gridSize: persistent.gridSize,
      };
    }
    // What is held back is not stamped: it is still to be sent.
    for (const element of current) if (ready.has(element['id'])) m.baseline.set(element['id'], stamp(element));
    countUnsaved();
    if (lost.size > 0) {
      removeImages(lost);
      setNotice(notAdded('its picture is not on this page'));
    }
  }, [slug, countUnsaved, removeImages, stepOf]);

  const scheduleUpdate = useCallback(() => {
    const m = state.current;
    if (m.sendTimer === null) m.sendTimer = window.setTimeout(flushUpdate, SEND_DELAY_MS);
  }, [flushUpdate]);

  /**
   * Asks the server for the pictures that the page does not have. The editor keeps the first
   * data it gets for an id, and marks an image it cannot draw, which looks like an edit: it is
   * given a picture only when it is whole and can be drawn.
   */
  const loadPictures = useCallback(() => {
    const m = state.current;
    const { api: excalidraw } = m;
    if (excalidraw === null || !m.ready) return;
    const load = async (fileId: string) => {
      const bytes = await fetchImage(slug, fileId, AbortSignal.timeout(PICTURE_TIMEOUT_MS));
      const mimeType = bytes === null ? undefined : inspectImage(bytes)?.mimeType;
      if (bytes === null || mimeType === undefined || !(await isShowable(bytes))) return;
      const dataURL = await toDataUrl(bytes, mimeType);
      if (m.api !== excalidraw) return;
      m.served.add(fileId);
      excalidraw.addFiles([{ id: fileId, mimeType, dataURL, created: Date.now() } as any]);
    };
    const files = excalidraw.getFiles();
    for (const { id, fileId } of liveImages(excalidraw.getSceneElements()) as Elem[]) {
      if (typeof fileId !== 'string' || Object.hasOwn(files, fileId) || m.loading.has(fileId) || !m.known.has(id)) continue;
      // A failure is not told: the next round tries again.
      m.loading.set(fileId, load(fileId).catch(() => {}).finally(() => m.loading.delete(fileId)));
    }
  }, [slug]);

  useEffect(() => {
    const timer = window.setInterval(loadPictures, PICTURE_RETRY_MS);
    // The timers of a hidden tab are slowed down.
    document.addEventListener('visibilitychange', loadPictures);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', loadPictures);
    };
  }, [loadPictures]);

  /**
   * Makes the picture of the board that an agent asked for, and gives it to the server. Waits a
   * little for the images that the page does not have yet, then draws without them and names them.
   */
  const answerView = useCallback(
    async ({ id, around }: ViewMessage) => {
      const m = state.current;
      const { api: excalidraw, socket } = m;
      if (excalidraw === null) return;
      const look = () => {
        const elements = structuredClone(excalidraw.getSceneElements()) as unknown as Elem[];
        const region = regionToShow(elements, around);
        const files = excalidraw.getFiles();
        const missing = imagesIn(elements, region).filter(({ fileId }) => typeof fileId !== 'string' || !Object.hasOwn(files, fileId));
        return { elements, region, files, missing };
      };
      try {
        const deadline = performance.now() + VIEW_IMAGES_MS;
        const left = () => Math.max(0, deadline - performance.now());
        const isComing = () => look().missing.some(({ fileId }) => typeof fileId === 'string');
        while (left() > 0 && isComing()) {
          loadPictures();
          await Promise.race([Promise.all(m.loading.values()), pause(left())]);
          if (isComing()) await pause(Math.min(VIEW_RETRY_MS, left()));
        }
        const { elements, region, files, missing: images } = look();
        const { bytes, ...placement } = await drawBoard(elements, region, files, excalidraw.getAppState().viewBackgroundColor);
        const missing = images.map((image) => image['id']);
        let length = 0;
        const named = missing.filter((name) => (length += name.length) <= VIEW_MISSING_LENGTH);
        const status = await postView(id, { ...placement, missing: named, missingCount: missing.length }, bytes, AbortSignal.timeout(VIEW_TIMEOUT_MS));
        if (status === 200) return;
      } catch {
        // Told below, as an answer that was not taken: the server then waits for the other tabs only.
      }
      if (socket !== null && socket.readyState === SOCKET_OPEN) socket.send(JSON.stringify({ type: 'view-failed', id }));
    },
    [loadPictures],
  );

  /** Applies one received scene; never part of the undo history, never moves the viewport. */
  const applyScene = useCallback(
    (message: SceneMessage) => {
      const m = state.current;
      const { api: excalidraw } = m;
      if (excalidraw === null) return;
      if (message.source === 'connect') {
        if (m.sendTimer !== null) {
          window.clearTimeout(m.sendTimer);
          m.sendTimer = null;
        }
      } else {
        // Local edits not sent yet go out first: the reconciliation keeps newer local copies.
        flushUpdate();
      }
      if (!m.lockSeeded && message.source === 'connect' && typeof message.locked === 'boolean') {
        m.lockSeeded = true;
        m.locked = message.locked;
        setLocked(message.locked);
      }
      const local = excalidraw.getSceneElementsIncludingDeleted() as readonly Elem[];
      const shown = dropFrames(message.elements);
      const incomingScene = { source: message.source, elements: shown };
      const pending = changedIds(m.baseline, local);
      if (message.source === 'connect') {
        // What was on its way when the connection was cut never reached the file.
        for (const id of m.inFlight.keys()) pending.add(id);
        m.inFlight.clear();
        m.known.clear();
      }
      // The shape that the user is drawing goes on: it is an edit, whatever the scene has.
      const { newElement, multiElement } = excalidraw.getAppState();
      const drawn = new Set([newElement?.id, multiElement?.id]);
      for (const { id } of local) if (drawn.has(id)) pending.add(id);
      const unsavedIds = new Set([...pending, ...m.inFlight.keys()]);
      const merged = prepareIncoming(local, incomingScene, unsavedIds);
      const kept = keptIds(local, incomingScene, unsavedIds);
      // The editor goes on changing that shape, and treating or placing an image it was given: it
      // must find its own object in the scene, which `restoreElements` would copy, or drop while
      // the element has no size.
      const own = new Map<string, Elem>();
      for (const mine of local) if (mine['type'] === 'image' || drawn.has(mine['id'])) own.set(mine['id'], mine);
      for (const { id, version, versionNonce } of merged) {
        const mine = own.get(id);
        if (mine === undefined || (mine['version'] === version && mine['versionNonce'] === versionNonce)) continue;
        if (drawn.has(id)) bumpVersion(mine as any, version);
        else own.delete(id);
      }
      const restored = new Map(restoreElements(merged.filter(({ id }) => !own.has(id)) as any, null).map((element) => [element.id, element]));
      const next = merged.flatMap(({ id }) => own.get(id) ?? restored.get(id) ?? []);
      const incoming = message.appState ?? {};
      const appState: Record<string, unknown> = {};
      if (typeof incoming['viewBackgroundColor'] === 'string') appState['viewBackgroundColor'] = incoming['viewBackgroundColor'];
      if (typeof incoming['gridSize'] === 'number') appState['gridSize'] = incoming['gridSize'];
      showElements(excalidraw, next, appState);

      const applied = excalidraw.getSceneElementsIncludingDeleted() as readonly Elem[];
      // An edit that is still to be sent keeps the stamp of what the server has, if anything.
      const theirs = new Map(shown.map((element) => [element['id'], element]));
      const stillPending = (id: string) => pending.has(id) && (kept.has(id) || drawn.has(id));
      m.baseline = new Map(
        applied.flatMap((element) => {
          const known = stillPending(element['id']) ? theirs.get(element['id']) : element;
          return known === undefined ? [] : [[element['id'], stamp(known)] as const];
        }),
      );
      for (const element of shown) m.known.add(element['id']);
      const persistent = excalidraw.getAppState();
      m.knownState = { viewBackgroundColor: persistent.viewBackgroundColor, gridSize: persistent.gridSize };
      if (typeof incoming['name'] === 'string' && incoming['name'].trim() !== '') setTitle(incoming['name']);
      setCount(applied.filter((element) => element['isDeleted'] !== true).length);
      if (message.source === 'connect') m.synced = true;
      setProblem(null);
      setRevision((value) => value + 1);
      loadPictures();
      scheduleUpdate();
    },
    [flushUpdate, loadPictures, scheduleUpdate],
  );

  /** What the server says about the board, in the order it says it. */
  const receive = useCallback(
    (message: SceneMessage | ViewMessage) => {
      const m = state.current;
      if (!m.ready) m.queue.push(message);
      else if (message.type === 'scene') applyScene(message);
      else {
        m.asked.push(message);
        setAsks((count) => count + 1);
      }
    },
    [applyScene],
  );

  // The editor has the background of a scene at its next render only, not at once like the elements:
  // a picture is made after the render that has all that came before the request.
  useEffect(() => {
    for (const message of state.current.asked.splice(0)) void answerView(message);
  }, [asks, answerView]);

  // The API is there: let one tick pass before the first scene (the component is still mounting).
  useEffect(() => {
    if (api === null) return undefined;
    const m = state.current;
    m.api = api;
    const persistent = api.getAppState();
    m.knownState = { viewBackgroundColor: persistent.viewBackgroundColor, gridSize: persistent.gridSize };
    const timer = window.setTimeout(() => {
      m.ready = true;
      for (const message of m.queue.splice(0)) receive(message);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [api, receive]);

  // The connection to the server: hello, subscribe, scenes in, updates out.
  useEffect(() => {
    const m = state.current;
    let stopped = false;
    let attempt = 0;
    let retry: number | undefined;
    let subscribeAgain: number | undefined;

    const subscribe = () => m.socket?.send(JSON.stringify({ type: 'subscribe', slug }));

    const onMessage = (data: unknown) => {
      let message: Record<string, any>;
      try {
        message = JSON.parse(String(data));
      } catch {
        return;
      }
      if (message['type'] === 'scene' && message['slug'] === slug && Array.isArray(message['elements'])) {
        setAuth('ok');
        receive(message as SceneMessage);
      } else if (message['type'] === 'view' && message['slug'] === slug) {
        receive(message as ViewMessage);
      } else if (message['type'] === 'saved' && message['slug'] === slug) {
        for (const [id, sequence] of m.inFlight) {
          if (sequence > message['seq']) continue;
          m.inFlight.delete(id);
          m.known.add(id);
        }
        // What kept the board from being written is over.
        setProblem(null);
        countUnsaved();
      } else if (message['type'] === 'error' && message['code'] !== 'unauthorized') {
        setProblem(`${String(message['code'])}: ${String(message['message'])}`);
        // No scene came: the board file is away, or is not a scene. What the user does meanwhile
        // waits for the answer to `subscribe`.
        if (!m.synced && ['not-found', 'disk-invalid'].includes(message['code'])) {
          window.clearTimeout(subscribeAgain);
          subscribeAgain = window.setTimeout(subscribe, SUBSCRIBE_RETRY_MS);
        }
      }
    };

    const open = () => {
      const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const socket = new WebSocket(`${scheme}://${window.location.host}/ws`);
      m.socket = socket;
      m.synced = false;
      socket.onopen = () => {
        attempt = 0;
        const token = getToken();
        if (token !== null) socket.send(JSON.stringify({ type: 'hello', token }));
        subscribe();
        setLink('live');
      };
      socket.onmessage = ({ data }) => onMessage(data);
      socket.onclose = (event) => {
        if (m.socket === socket) m.socket = null;
        window.clearTimeout(subscribeAgain);
        for (const upload of m.uploads.values()) upload.abort();
        m.uploads.clear();
        if (stopped) return;
        if (event.code === 4401) {
          setAuth(rejectToken());
          setLink('denied');
          return;
        }
        setLink('offline');
        retry = window.setTimeout(open, Math.min(500 * 2 ** attempt, 8000));
        attempt += 1;
      };
    };
    open();

    return () => {
      stopped = true;
      window.clearTimeout(retry);
      window.clearTimeout(subscribeAgain);
      if (m.sendTimer !== null) window.clearTimeout(m.sendTimer);
      m.socket?.close();
      m.socket = null;
    };
  }, [slug, receive, countUnsaved]);

  /** Gives the editor a picture under the name of its bytes, and returns that name. */
  const giveToEditor = useCallback(async (bytes: Bytes): Promise<string> => {
    const mimeType = inspectImage(bytes)?.mimeType ?? '';
    const name = imageNameOf(bytes);
    const dataURL = await toDataUrl(bytes, mimeType);
    state.current.api?.addFiles([{ id: name, mimeType, dataURL, created: Date.now() } as any]);
    state.current.treated.add(name);
    return name;
  }, []);

  /**
   * The editor asks for the `fileId` of a picture before it treats it. The picture is treated
   * here and given to it under that very name: it then uses these bytes and leaves its own aside,
   * so the name always is the one of what is stored. An error is shown by the editor.
   */
  const generateIdForFile = useCallback(
    async (file: File): Promise<string> => {
      if (state.current.locked) throw new Error(LOCKED_TEXT);
      const source: Bytes = new Uint8Array(await file.arrayBuffer());
      if (inspectImage(source) !== null) {
        const name = imageNameOf(source);
        if (state.current.treated.has(name)) return name;
      }
      setNotice(null);
      try {
        return await giveToEditor(await treatPicture(source));
      } catch (error) {
        throw new Error(notAdded(error instanceof PictureRefusal ? error.message : 'the file cannot be read'));
      }
    },
    [giveToEditor],
  );

  /**
   * A pasted piece of a drawing: frames are refused, and each image comes with its own picture,
   * under the name of its bytes. An image without a picture that can be shown is left out.
   */
  const onPaste = useCallback(
    async (data: { elements?: readonly Elem[]; files?: Record<string, any> }): Promise<boolean> => {
      refuseFrames(data);
      const { elements } = data;
      const { api: excalidraw, served } = state.current;
      if (excalidraw === null || elements === undefined || !elements.some((element) => element['type'] === 'image')) return true;
      const pictures = pastedPictures(elements, data.files, { files: excalidraw.getFiles(), served });
      const names = new Map<unknown, string>();
      const problems = new Set<string>();
      for (const [fileId, picture] of pictures) {
        if ('problem' in picture) {
          problems.add(picture.problem);
        } else if (await isShowable(picture.bytes as Bytes)) {
          await giveToEditor(picture.bytes as Bytes);
          names.set(fileId, picture.name);
        } else {
          problems.add('its content cannot be read as a picture');
        }
      }
      const gone = new Set(elements.filter((element) => element['type'] === 'image' && !names.has(element['fileId'])).map((element) => element['id']));
      data.elements = elements
        .filter((element) => !gone.has(element['id']))
        .map((element) => ({ ...element, ...unbindFrom(element, gone), ...(element['type'] === 'image' ? { fileId: names.get(element['fileId']) } : {}) }));
      delete data.files;
      setNotice(gone.size === 0 ? null : `${gone.size === 1 ? 'An image' : `${gone.size} images`} of the paste left out: ${[...problems].join('; ')}.`);
      return data.elements.length > 0;
    },
    [giveToEditor],
  );

  // Files, and pieces of web pages, are seen here before the editor: it would open a scene file,
  // or a picture that carries a scene, in place of the board, and fetch the images of a page.
  useEffect(() => {
    /** Events sent again from here, which go through. */
    const ours = new WeakSet<Event>();
    let plainPaste = false;

    const sendAgain = (event: Event, target: EventTarget | null) => {
      ours.add(event);
      (target ?? document).dispatchEvent(event);
    };

    const admit = async (files: readonly File[], insert: (picture: File) => void) => {
      if (state.current.locked) {
        setNotice(LOCKED_TEXT);
        return;
      }
      setNotice(null);
      try {
        const [file] = files;
        if (file === undefined) throw new PictureRefusal('it is not a file');
        const bytes = await treatPicture(new Uint8Array(await file.arrayBuffer()));
        await giveToEditor(bytes);
        insert(new File([bytes], 'picture', { type: inspectImage(bytes)?.mimeType }));
        if (files.length > 1) setNotice(`Only the first of the ${files.length} files was added: add one picture at a time.`);
      } catch (error) {
        setNotice(notAdded(error instanceof PictureRefusal ? error.message : 'the file cannot be read'));
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') plainPaste = event.shiftKey;
    };

    const onPasteEvent = (event: ClipboardEvent) => {
      const { clipboardData, target } = event;
      const plain = plainPaste;
      plainPaste = false;
      if (ours.has(event) || clipboardData === null || isTyping()) return;
      const texts = ['text/plain', 'text/html'].map((type) => [type, clipboardData.getData(type)] as const);
      const paste = (fill: (transfer: DataTransfer) => void) => {
        const transfer = new DataTransfer();
        fill(transfer);
        sendAgain(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }), target);
      };
      if (carriesFile(clipboardData)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        void admit(Array.from(clipboardData.files), (picture) => paste((transfer) => {
          transfer.items.add(picture);
          for (const [type, text] of texts) if (text !== '') transfer.setData(type, text);
        }));
        return;
      }
      const beside = plain ? null : textBesideImages(texts[1][1]);
      if (beside === null || state.current.locked) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setNotice(ADDRESS_TEXT);
      if (beside !== '') paste((transfer) => transfer.setData('text/plain', beside));
    };

    const onDrag = (event: DragEvent) => {
      const { dataTransfer, target, clientX, clientY } = event;
      if (ours.has(event) || !carriesFile(dataTransfer)) return;
      const onCanvas = target instanceof Element && target.closest('.excalidraw') !== null;
      if (event.type === 'dragover' && onCanvas && !state.current.locked) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.type === 'dragover') {
        dataTransfer.dropEffect = 'none';
      } else if (onCanvas) {
        void admit(Array.from(dataTransfer.files), (picture) => {
          const transfer = new DataTransfer();
          transfer.items.add(picture);
          sendAgain(new DragEvent('drop', { dataTransfer: transfer, clientX, clientY, bubbles: true, cancelable: true }), target);
        });
      }
    };

    // The paste of the context menu reads the clipboard and calls the editor without any event.
    const { clipboard } = navigator;
    if (clipboard !== undefined && 'read' in clipboard) {
      const withoutAddresses = async (item: ClipboardItem) => {
        const html = item.types.includes('text/html') ? await (await item.getType('text/html')).text() : '';
        const beside = textBesideImages(html);
        if (beside === null) return item;
        const pictures = item.types.filter((type) => type.startsWith('image/'));
        if (pictures.length === 0) setNotice(ADDRESS_TEXT);
        return {
          types: beside === '' ? pictures : ['text/plain', ...pictures],
          getType: async (type: string) => (type === 'text/plain' ? new Blob([beside], { type }) : item.getType(type)),
        };
      };
      clipboard.read = async () => Promise.all((await Clipboard.prototype.read.call(clipboard)).map(withoutAddresses)) as Promise<ClipboardItems>;
    }

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('paste', onPasteEvent, true);
    document.addEventListener('dragover', onDrag, true);
    document.addEventListener('drop', onDrag, true);
    return () => {
      if (clipboard !== undefined) delete (clipboard as { read?: unknown }).read;
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('paste', onPasteEvent, true);
      document.removeEventListener('dragover', onDrag, true);
      document.removeEventListener('drop', onDrag, true);
    };
  }, [giveToEditor]);

  const onChange = useCallback(
    (elements: readonly Elem[], appState: { scrollX: number; scrollY: number; zoom: { value: number } }) => {
      setCount(elements.filter((element) => element['isDeleted'] !== true).length);
      setViewport(formatViewport(appState.scrollX, appState.scrollY, appState.zoom.value));
      if (state.current.ready) scheduleUpdate();
    },
    [scheduleUpdate],
  );

  const toggleLock = () => {
    const m = state.current;
    m.locked = !m.locked;
    setLocked(m.locked);
    if (m.locked) {
      // Locking stops every write at once. What the user changed in the last instants stays
      // against the baseline and goes out with the next update after unlocking.
      if (m.sendTimer !== null) window.clearTimeout(m.sendTimer);
      m.sendTimer = null;
    } else {
      scheduleUpdate();
    }
  };

  const status =
    link === 'denied'
      ? 'Access denied'
      : link === 'offline'
        ? 'Offline, retrying'
        : link === 'connecting'
          ? 'Connecting'
          : problem ?? 'Connected';

  return (
    <div
      id="pairsketch-root"
      className="board"
      data-board={slug}
      data-element-count={count}
      data-scene-revision={revision}
      data-locked={locked ? 'true' : 'false'}
      data-viewport={viewport}
      data-auth={auth}
    >
      <header className="bar">
        <a href="#/">All boards</a>
        <strong className="grow">
          {title}
          {title !== slug ? ` (${slug})` : ''}
        </strong>
        {unsaved > 0 ? (
          <span className="state bad" role="status">
            {unsavedText(unsaved)}
          </span>
        ) : null}
        <span className={link === 'live' && problem === null ? 'state' : 'state bad'} role="status">
          {status}
        </span>
        <button type="button" onClick={toggleLock}>
          {locked ? 'Unlock board' : 'Lock board'}
        </button>
      </header>
      {notice === null ? null : (
        <p className="notice" role="alert">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </p>
      )}
      <div className="canvas">
        <div className="excalidraw-host">
          <Excalidraw
            excalidrawAPI={setApi}
            onChange={onChange as any}
            viewModeEnabled={locked}
            validateEmbeddable={() => false}
            onPaste={onPaste as any}
            generateIdForFile={generateIdForFile}
            aiEnabled={false}
            langCode="en"
            autoFocus
            UIOptions={{
              canvasActions: { loadScene: false, saveToActiveFile: false, export: false, saveAsImage: false, clearCanvas: false },
            }}
          >
            <MainMenu>
              <SearchMenu />
              <HelpItem />
              <ChangeCanvasBackground />
            </MainMenu>
          </Excalidraw>
        </div>
      </div>
    </div>
  );
}

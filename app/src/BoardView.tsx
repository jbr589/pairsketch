import { CaptureUpdateAction, Excalidraw, MainMenu, restoreElements } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { useCallback, useEffect, useRef, useState } from 'react';
import { dropFrames, filterOutgoing, hasUserEdits, prepareIncoming, shouldSendUpdate } from './logic/edits.mjs';
import { getToken, rejectToken, type AuthState } from './session';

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

/** What the page keeps between renders without ever rendering it. */
interface Mutable {
  api: ExcalidrawImperativeAPI | null;
  /** True once the Excalidraw API is there and one tick has passed. */
  ready: boolean;
  queue: SceneMessage[];
  /** Version stamps of the scene as last applied or sent; never live element objects. */
  baseline: Elem[];
  /** Ids of the elements the server holds. */
  known: Set<string>;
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

const stamp = ({ id, type, version, versionNonce, isDeleted }: Elem): Elem => ({ id, type, version, versionNonce, isDeleted });

/**
 * A paste never adds an iframe element: the pasted elements are stripped of them before the
 * editor inserts anything (the rest of the paste goes through).
 */
function refuseFrames(data: { elements?: readonly Elem[] }): boolean {
  if (data.elements !== undefined) data.elements = dropFrames(data.elements) as any;
  return true;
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

  const state = useRef<Mutable>({
    api: null,
    ready: false,
    queue: [],
    baseline: [],
    known: new Set(),
    knownState: {},
    locked: false,
    lockSeeded: false,
    synced: false,
    socket: null,
    sendTimer: null,
  });

  /** Sends what the user changed since the baseline, when the board is unlocked. */
  const flushUpdate = useCallback(() => {
    const m = state.current;
    if (m.sendTimer !== null) {
      window.clearTimeout(m.sendTimer);
      m.sendTimer = null;
    }
    const { api: excalidraw, socket } = m;
    if (excalidraw === null || !m.ready || !m.synced) return;
    const current = excalidraw.getSceneElementsIncludingDeleted() as readonly Elem[];
    const persistent = excalidraw.getAppState();
    const stateChange: Record<string, unknown> = {};
    if (persistent.viewBackgroundColor !== m.knownState.viewBackgroundColor) {
      stateChange['viewBackgroundColor'] = persistent.viewBackgroundColor;
    }
    if (persistent.gridSize !== m.knownState.gridSize) stateChange['gridSize'] = persistent.gridSize;
    const edited = hasUserEdits(m.baseline, current) || Object.keys(stateChange).length > 0;
    if (!shouldSendUpdate({ locked: m.locked, hasUserEdits: edited })) return;
    if (socket === null || socket.readyState !== SOCKET_OPEN) return;

    const stamped = new Map<string, Elem>(m.baseline.map((element) => [element['id'], element]));
    const changed = current.filter((element) => {
      const before = stamped.get(element['id']);
      return before === undefined || before['version'] !== element['version'] || before['versionNonce'] !== element['versionNonce'];
    });
    socket.send(
      JSON.stringify({ type: 'update', slug, elements: filterOutgoing(changed, m.known), appState: stateChange }),
    );
    m.baseline = current.map(stamp);
    m.knownState = {
      viewBackgroundColor: persistent.viewBackgroundColor,
      gridSize: persistent.gridSize,
    };
  }, [slug]);

  const scheduleUpdate = useCallback(() => {
    const m = state.current;
    if (m.sendTimer === null) m.sendTimer = window.setTimeout(flushUpdate, SEND_DELAY_MS);
  }, [flushUpdate]);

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
      const next = restoreElements(prepareIncoming(local, { source: message.source, elements: shown }) as any, null);
      const incoming = message.appState ?? {};
      const appState: Record<string, unknown> = {};
      if (typeof incoming['viewBackgroundColor'] === 'string') appState['viewBackgroundColor'] = incoming['viewBackgroundColor'];
      if (typeof incoming['gridSize'] === 'number') appState['gridSize'] = incoming['gridSize'];
      excalidraw.updateScene({ elements: next, appState, captureUpdate: CaptureUpdateAction.NEVER } as any);

      const applied = excalidraw.getSceneElementsIncludingDeleted() as readonly Elem[];
      m.baseline = applied.map(stamp);
      for (const element of shown) m.known.add(element['id']);
      const persistent = excalidraw.getAppState();
      m.knownState = { viewBackgroundColor: persistent.viewBackgroundColor, gridSize: persistent.gridSize };
      if (typeof incoming['name'] === 'string' && incoming['name'].trim() !== '') setTitle(incoming['name']);
      setCount(applied.filter((element) => element['isDeleted'] !== true).length);
      if (message.source === 'connect') m.synced = true;
      setProblem(null);
      setRevision((value) => value + 1);
    },
    [flushUpdate],
  );

  // The API is there: let one tick pass before the first scene (the component is still mounting).
  useEffect(() => {
    if (api === null) return undefined;
    const m = state.current;
    m.api = api;
    const persistent = api.getAppState();
    m.knownState = { viewBackgroundColor: persistent.viewBackgroundColor, gridSize: persistent.gridSize };
    const timer = window.setTimeout(() => {
      m.ready = true;
      for (const message of m.queue.splice(0)) applyScene(message);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [api, applyScene]);

  // The connection to the server: hello, subscribe, scenes in, updates out.
  useEffect(() => {
    const m = state.current;
    let stopped = false;
    let attempt = 0;
    let retry: number | undefined;

    const onMessage = (data: unknown) => {
      let message: Record<string, any>;
      try {
        message = JSON.parse(String(data));
      } catch {
        return;
      }
      if (message['type'] === 'scene' && message['slug'] === slug && Array.isArray(message['elements'])) {
        setAuth('ok');
        if (m.ready) applyScene(message as SceneMessage);
        else m.queue.push(message as SceneMessage);
      } else if (message['type'] === 'error' && message['code'] !== 'unauthorized') {
        setProblem(`${String(message['code'])}: ${String(message['message'])}`);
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
        socket.send(JSON.stringify({ type: 'subscribe', slug }));
        setLink('live');
      };
      socket.onmessage = ({ data }) => onMessage(data);
      socket.onclose = (event) => {
        if (m.socket === socket) m.socket = null;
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
      if (m.sendTimer !== null) window.clearTimeout(m.sendTimer);
      m.socket?.close();
      m.socket = null;
    };
  }, [slug, applyScene]);

  // Images do not travel in this version: a pasted or dropped file never reaches Excalidraw.
  useEffect(() => {
    const carriesFile = (transfer: DataTransfer | null): boolean =>
      transfer !== null && (transfer.files.length > 0 || Array.from(transfer.items).some((item) => item.kind === 'file'));
    const refuse = (event: Event) => {
      const transfer = event instanceof ClipboardEvent ? event.clipboardData : event instanceof DragEvent ? event.dataTransfer : null;
      if (!carriesFile(transfer)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event instanceof DragEvent && event.dataTransfer !== null) event.dataTransfer.dropEffect = 'none';
    };
    const kinds = ['paste', 'dragover', 'drop'];
    for (const kind of kinds) document.addEventListener(kind, refuse, true);
    return () => {
      for (const kind of kinds) document.removeEventListener(kind, refuse, true);
    };
  }, []);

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
        <span className={link === 'live' && problem === null ? 'state' : 'state bad'} role="status">
          {status}
        </span>
        <button type="button" onClick={toggleLock}>
          {locked ? 'Unlock board' : 'Lock board'}
        </button>
      </header>
      <div className="canvas">
        <div className="excalidraw-host">
          <Excalidraw
            excalidrawAPI={setApi}
            onChange={onChange as any}
            viewModeEnabled={locked}
            validateEmbeddable={() => false}
            onPaste={refuseFrames}
            aiEnabled={false}
            langCode="en"
            autoFocus
            UIOptions={{
              tools: { image: false },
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

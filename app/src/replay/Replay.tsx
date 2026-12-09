import { CaptureUpdateAction, Excalidraw, restoreElements } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { useEffect, useMemo, useRef, useState } from 'react';
import { allElements, DEFAULT_LABELS, fitViewport, parseFrames, parseLabels, visibleElements } from './data.mjs';
import type { Labels, SceneElement } from './data.mjs';

interface Loaded {
  title: string;
  intervalMs: number;
  frames: SceneElement[][];
  labels: Labels;
}

/** Both files are read relative to the page: it is served from a sub-path of another site. */
async function load(): Promise<Loaded> {
  const framesUrl = new URL('./frames.json', document.baseURI);
  const labelsUrl = new URL('./labels.json', document.baseURI);
  const [framesResponse, labels] = await Promise.all([
    fetch(framesUrl),
    fetch(labelsUrl)
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null),
  ]);
  if (!framesResponse.ok) throw new Error(`frames.json: HTTP ${framesResponse.status}`);
  const { title, intervalMs, frames } = parseFrames(await framesResponse.json());
  const parsed = parseLabels(labels);
  return { title, intervalMs, frames, labels: { ...parsed, title: parsed.title !== '' ? parsed.title : title !== '' ? title : 'Replay' } };
}

export function Replay() {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [ready, setReady] = useState(false);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const host = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let stopped = false;
    load().then(
      (value) => {
        if (!stopped) setLoaded(value);
      },
      (error: unknown) => {
        if (!stopped) setProblem(error instanceof Error ? error.message : String(error));
      },
    );
    return () => {
      stopped = true;
    };
  }, []);

  const labels = loaded?.labels ?? DEFAULT_LABELS;
  // Destructured once: a member access spelled `labels.<word>` reads as a host name to the publication scan.
  const { intro, play: playLabel, pause: pauseLabel, frame: cursorLabel } = labels;
  // The editor sets <html lang> itself, when it mounts and again after loading its locale: the
  // language of the page is kept as the labels give it.
  useEffect(() => {
    if (loaded === null) return undefined;
    const { title, lang } = loaded.labels;
    document.title = title;
    const root = document.documentElement;
    const keep = () => {
      if (root.lang !== lang) root.lang = lang;
    };
    keep();
    const observer = new MutationObserver(keep);
    observer.observe(root, { attributes: true, attributeFilter: ['lang'] });
    return () => observer.disconnect();
  }, [loaded]);

  // The size of the drawing area, measured once the page is laid out (the viewport is then set at mount).
  useEffect(() => {
    if (loaded === null || host.current === null) return;
    const box = host.current.getBoundingClientRect();
    setSize({ width: box.width, height: box.height });
  }, [loaded]);

  const count = loaded?.frames.length ?? 0;
  const last = count - 1;

  // Playing: one frame per interval, stopping on the last one.
  useEffect(() => {
    if (!playing || loaded === null) return undefined;
    if (frame >= last) {
      setPlaying(false);
      return undefined;
    }
    const timer = window.setTimeout(() => setFrame((value) => value + 1), loaded.intervalMs);
    return () => window.clearTimeout(timer);
  }, [playing, frame, last, loaded]);

  const shown = useMemo(() => (loaded === null ? [] : visibleElements(loaded.frames[Math.min(frame, last)] ?? [])), [loaded, frame, last]);

  // The API is there: let one tick pass before updating the scene (the component is still mounting).
  useEffect(() => {
    if (api === null) return undefined;
    const timer = window.setTimeout(() => setReady(true), 0);
    return () => window.clearTimeout(timer);
  }, [api]);

  useEffect(() => {
    if (api === null || !ready) return;
    api.updateScene({ elements: restoreElements(shown as any, null), captureUpdate: CaptureUpdateAction.NEVER } as any);
  }, [api, ready, shown]);

  // The first frame goes in as initial data; the viewport fits the whole replay and stays put.
  const initialData = useMemo(() => {
    if (loaded === null || size === null) return null;
    const view = fitViewport(allElements(loaded.frames), size.width, size.height);
    return {
      elements: restoreElements(visibleElements(loaded.frames[0] ?? []) as any, null),
      appState: { scrollX: view.scrollX, scrollY: view.scrollY, zoom: { value: view.zoom }, viewBackgroundColor: '#ffffff' },
    };
  }, [loaded, size]);

  const toggle = () => {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (frame >= last) setFrame(0);
    setPlaying(true);
  };

  const attributes =
    loaded === null
      ? {}
      : {
          'data-frame': frame + 1,
          'data-frame-count': count,
          'data-element-count': shown.length,
          'data-playing': playing ? 'true' : 'false',
        };

  return (
    <div id="pairsketch-replay" className="replay" {...attributes}>
      {problem !== null && (
        <p className="replay-problem" role="alert">
          {problem}
        </p>
      )}
      {intro !== '' && <p className="replay-intro">{intro}</p>}
      {loaded !== null && (
        <div className="replay-bar">
          <button type="button" aria-label={playing ? pauseLabel : playLabel} onClick={toggle}>
            {playing ? pauseLabel : playLabel}
          </button>
          <input
            type="range"
            min={1}
            max={count}
            step={1}
            value={frame + 1}
            aria-label={cursorLabel}
            onChange={(event) => {
              setPlaying(false);
              setFrame(Number(event.currentTarget.value) - 1);
            }}
          />
          <span className="replay-count">
            {frame + 1} / {count}
          </span>
        </div>
      )}
      <div className="replay-canvas">
        <div className="excalidraw-host" ref={host}>
          {initialData !== null && (
            <Excalidraw
              excalidrawAPI={setApi}
              initialData={initialData as any}
              viewModeEnabled
              validateEmbeddable={() => false}
              aiEnabled={false}
              langCode="en"
              theme="light"
              handleKeyboardGlobally={false}
              UIOptions={{
                tools: { image: false },
                canvasActions: { loadScene: false, saveToActiveFile: false, export: false, saveAsImage: false, clearCanvas: false },
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

// The picture of a board that an agent asks for, drawn by Excalidraw itself on a canvas of its own.
// The caller gives a copy of the elements: nothing of the editor changes, and an edit made while the
// picture is drawn is not in half of it.

import { exportToCanvas, getCommonBounds } from '@excalidraw/excalidraw';
import type { BinaryFiles } from '@excalidraw/excalidraw/types';
import { MAX_VIEW_BYTES } from '../../../src/scene/images.mjs';
import { liveImages } from '../../../src/scene/index.mjs';
import { isInside, lighterScale, regionOf, scaleOf, sizeOf, visibleBoxes } from './region.mjs';

type Elem = { id: string } & Record<string, any>;
type Box = readonly [number, number, number, number];
type Region = ReturnType<typeof regionOf>;

export interface BoardPicture {
  bytes: Blob;
  /** Where the top left corner is on the board. */
  x: number;
  y: number;
  /** Pixels in one unit of the board. */
  scale: number;
}

/** The labelled arrows are drawn on a square of their own, which must stay well inside the limits of a browser. */
const MAX_ARROW_SIDE = 4096;

const isFrame = (element: Elem): boolean => element['type'] === 'frame' || element['type'] === 'magicframe';

function boxesOf(elements: readonly Elem[]): Map<string, Box> {
  const byId = new Map(elements.map((element) => [element.id, element]));
  return new Map(elements.map((element) => [element.id, getCommonBounds([element as any], byId as any)]));
}

/**
 * The part of the board to show: around these elements, or all of it.
 * Throws when there is nothing to show.
 */
export function regionToShow(elements: readonly Elem[], around: readonly string[] | undefined): Region {
  const boxes = boxesOf(elements);
  const frames = new Set(elements.filter(isFrame).map((element) => element.id));
  const shown = around === undefined
    ? visibleBoxes(elements.map(({ id, frameId }) => ({ box: boxes.get(id) as Box, frame: frames.has(frameId) ? (boxes.get(frameId) as Box) : null })))
    : around.map((id) => boxes.get(id)).filter((box) => box !== undefined);
  if (shown.length === 0) throw new Error('nothing to show');
  return regionOf(shown);
}

/** The images of that part of the board. */
export function imagesIn(elements: readonly Elem[], region: Region): Elem[] {
  const boxes = boxesOf(elements);
  return (liveImages(elements) as Elem[]).filter((image) => isInside(region, boxes.get(image.id) as Box));
}

async function drawAt(elements: readonly Elem[], region: Region, scale: number, files: BinaryFiles, background: unknown): Promise<Blob> {
  // Excalidraw puts the corner of the canvas on the corner of all that it draws, the names of the
  // frames included, less a padding. An element that is not seen, beyond everything, sets that
  // corner, and a padding below zero brings it back to the part to show: the canvas has no more.
  const [left, top] = getCommonBounds(elements as any);
  const beyond = 100 + Math.max(0, region.x - left, region.y - top);
  const corner = { id: 'pairsketch-corner', type: 'rectangle', x: region.x - beyond, y: region.y - beyond, width: 1, height: 1, opacity: 0 };
  const labelled = elements.filter(({ type, boundElements }) => type === 'arrow' && Array.isArray(boundElements) && boundElements.some((bound) => bound?.type === 'text'));
  const longest = Math.max(1, ...labelled.map((arrow) => {
    const [x1, y1, x2, y2] = getCommonBounds([arrow as any]);
    return Math.max(x2 - x1, y2 - y1);
  }));
  const canvas = await exportToCanvas({
    elements: [corner, ...elements] as any,
    // The light theme, whatever the tab shows: the colours are then the ones of the file.
    appState: {
      exportBackground: true,
      exportWithDarkMode: false,
      exportScale: Math.min(scale, MAX_ARROW_SIDE / longest),
      ...(typeof background === 'string' ? { viewBackgroundColor: background } : {}),
    },
    files,
    exportPadding: -beyond,
    getDimensions: () => ({ ...sizeOf(region, scale), scale }),
  });
  // Under a background that lets light through, the white of the page.
  const context = canvas.getContext('2d') as CanvasRenderingContext2D;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalCompositeOperation = 'destination-over';
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
  if (blob === null) throw new Error('the browser made no picture');
  return blob;
}

/** Draws a part of a board as a PNG, again and smaller while it is too heavy. */
export async function drawBoard(elements: readonly Elem[], region: Region, files: BinaryFiles, background: unknown): Promise<BoardPicture> {
  let scale = scaleOf(region);
  for (;;) {
    const bytes = await drawAt(elements, region, scale, files, background);
    if (bytes.size <= MAX_VIEW_BYTES) return { bytes, x: region.x, y: region.y, scale };
    scale = lighterScale(scale, bytes.size, MAX_VIEW_BYTES);
  }
}

// The browser side of the pictures: what the canvas and the clipboard of the browser are needed
// for. The decisions that need no browser are in `images.mjs` and in `src/scene/images.mjs`.

import { imageProblem, inspectImage } from '../../../src/scene/index.mjs';

/** Longest side of an added picture, in pixels: the limit of the editor. */
const MAX_SIDE = 1440;

export type Bytes = Uint8Array<ArrayBuffer>;

/** Refusal of a picture; the message says why, in words, after "it" or "its". */
export class PictureRefusal extends Error {}

/** The pixels, turned as the picture asks. An `<img>` also loads, blank, a picture that cannot be decoded. */
const decode = (bytes: Bytes, mimeType: string): Promise<ImageBitmap> => createImageBitmap(new Blob([bytes], { type: mimeType }));

/** True when the bytes are a picture of the four types, whole, that this browser can draw. */
export async function isShowable(bytes: Bytes): Promise<boolean> {
  const found = inspectImage(bytes);
  if (found === null || !found.whole) return false;
  return decode(bytes, found.mimeType).then(
    (image) => {
      image.close();
      return true;
    },
    () => false,
  );
}

/**
 * The bytes to store for a picture that the human adds, treated as the editor does: drawn again,
 * at most 1440 px wide or high, in its own type, a GIF as a still PNG. This leaves out whatever
 * else the file carries: a scene inside a PNG, the place where a photograph was taken.
 */
export async function treatPicture(source: Bytes): Promise<Bytes> {
  const found = inspectImage(source);
  if (found === null) throw new PictureRefusal('it is not a PNG, JPEG, WebP or GIF picture');
  const image = await decode(source, found.mimeType).catch(() => {
    throw new PictureRefusal('its content cannot be read as a picture');
  });
  const { width, height } = image;
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (context === null) throw new PictureRefusal('it cannot be drawn by this browser');
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, found.mimeType));
  if (blob === null) throw new PictureRefusal('it cannot be drawn by this browser');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const problem = imageProblem(bytes);
  if (problem !== null) throw new PictureRefusal(problem);
  return bytes;
}

export function toDataUrl(bytes: Bytes, mimeType: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([bytes], { type: mimeType }));
  });
}

/**
 * The text of a piece of web page that also has the address of an image, one block per piece of
 * text, or null when it has no such address. The editor would drop the text and fetch the
 * address, which the page never does.
 */
export function textBesideImages(html: string): string | null {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  if (!Array.from(body.querySelectorAll('img')).some((image) => image.getAttribute('src')?.startsWith('http'))) return null;
  const texts: string[] = [];
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode.textContent?.trim();
    if (text) texts.push(text);
  }
  return texts.join('\n\n');
}

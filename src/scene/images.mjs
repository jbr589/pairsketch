// Pictures of a board: the rule on their names, and what their bytes say (type, size, whole or cut).
// Pure module: no I/O, no host globals. The server, the commands and the page share these decisions.
//
// The `fileId` of an `image` element is the name of its file in `<slug>.images/`, extension included.
// A `fileId` that has no file there is looked up in `files`, inside the drawing.

import { sha256Hex } from './sha256.mjs';

/** The limit of the editor, and of pairsketch: a picture of exactly this size is accepted. */
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

/** The largest picture of a board that the page may make for an agent. */
export const MAX_VIEW_BYTES = 3 * 1024 * 1024;

/** Name of a picture: 1 to 100 letters, digits, `-` or `_`, then an extension in lower case. */
export const IMAGE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}\.(png|jpg|jpeg|webp|gif)$/;

/** Hexadecimal digits of the digest that a name made from the bytes carries. */
const NAME_DIGITS = 24;

/** @type {ReadonlyMap<string, string>} type of a picture, by extension */
const TYPE_BY_EXTENSION = new Map([
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['webp', 'image/webp'], ['gif', 'image/gif'],
]);
/** @type {ReadonlyMap<string, string>} extension given to a picture, by type */
const EXTENSION_BY_TYPE = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'], ['image/gif', 'gif'],
]);

/**
 * @typedef {{ mimeType: string, width: number, height: number, whole: boolean }} Picture
 * `width` and `height` are the ones a browser shows, orientation tag applied (0 when they are not
 * in the bytes); `whole` is false when the end of the picture is missing.
 */

/** @param {unknown} value @returns {value is Record<string, any>} */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** @param {unknown} name @returns {name is string} */
export const isImageName = (name) => typeof name === 'string' && IMAGE_NAME_PATTERN.test(name);

/**
 * The type that the extension of a picture name announces, or null outside the rule.
 * @param {unknown} name
 * @returns {string | null}
 */
export function imageTypeOfName(name) {
  const match = typeof name === 'string' ? IMAGE_NAME_PATTERN.exec(name) : null;
  return match === null ? null : TYPE_BY_EXTENSION.get(match[1]) ?? null;
}

/**
 * Extension of a type, without the dot, or null when pairsketch does not take that type.
 * @param {string} mimeType
 * @returns {string | null}
 */
export const extensionOfType = (mimeType) => EXTENSION_BY_TYPE.get(mimeType) ?? null;

/** @param {Uint8Array} bytes @param {number} at */
const u16be = (bytes, at) => bytes[at] * 0x100 + bytes[at + 1];
/** @param {Uint8Array} bytes @param {number} at */
const u32be = (bytes, at) => u16be(bytes, at) * 0x10000 + u16be(bytes, at + 2);
/** @param {Uint8Array} bytes @param {number} at */
const u16le = (bytes, at) => bytes[at] + bytes[at + 1] * 0x100;
/** @param {Uint8Array} bytes @param {number} at */
const u24le = (bytes, at) => u16le(bytes, at) + bytes[at + 2] * 0x10000;
/** @param {Uint8Array} bytes @param {number} at */
const u32le = (bytes, at) => u16le(bytes, at) + u16le(bytes, at + 2) * 0x10000;

/** True when `text` (Latin-1) is at `at`. @param {Uint8Array} bytes @param {number} at @param {string} text */
function has(bytes, at, text) {
  if (at + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i += 1) if (bytes[at + i] !== text.charCodeAt(i)) return false;
  return true;
}

/**
 * True when the orientation tag of a TIFF block (EXIF) turns the picture by a quarter.
 * @param {Uint8Array} bytes
 * @param {number} start first byte of the TIFF header
 * @param {number} end
 */
function isTurned(bytes, start, end) {
  const little = has(bytes, start, 'II*\0');
  if (end - start < 8 || !(little || has(bytes, start, 'MM\0*'))) return false;
  const u16 = little ? u16le : u16be;
  const directory = start + (little ? u32le : u32be)(bytes, start + 4);
  if (directory + 2 > end) return false;
  const count = u16(bytes, directory);
  for (let entry = directory + 2, left = count; left > 0 && entry + 12 <= end; entry += 12, left -= 1) {
    if (u16(bytes, entry) === 0x0112) {
      const orientation = u16(bytes, entry + 8);
      return orientation >= 5 && orientation <= 8;
    }
  }
  return false;
}

/** @param {string} mimeType @param {number} width @param {number} height @param {boolean} turned @param {boolean} ended */
const picture = (mimeType, width, height, turned, ended) => ({
  mimeType,
  width: turned ? height : width,
  height: turned ? width : height,
  whole: ended && width > 0 && height > 0,
});

/** Chunks up to `IEND`. @param {Uint8Array} bytes @returns {Picture} */
function inspectPng(bytes) {
  let width = 0;
  let height = 0;
  let turned = false;
  let pixels = false;
  let ended = false;
  for (let at = 8; at + 12 <= bytes.length;) {
    const length = u32be(bytes, at);
    const next = at + 12 + length;
    const data = at + 8;
    if (at === 8 && (!has(bytes, at + 4, 'IHDR') || length !== 13)) break;
    if (next > bytes.length) {
      break;
    } else if (has(bytes, at + 4, 'IHDR')) {
      width = u32be(bytes, data);
      height = u32be(bytes, data + 4);
    } else if (has(bytes, at + 4, 'eXIf')) {
      turned = isTurned(bytes, data, data + length);
    } else if (has(bytes, at + 4, 'IDAT')) {
      pixels = true;
    } else if (has(bytes, at + 4, 'IEND')) {
      ended = pixels;
      break;
    }
    at = next;
  }
  return picture('image/png', width, height, turned, ended);
}

/** Segments, and the coded data of each scan, up to the end marker. @param {Uint8Array} bytes @returns {Picture} */
function inspectJpeg(bytes) {
  let width = 0;
  let height = 0;
  let turned = false;
  let pixels = false;
  let ended = false;
  for (let at = 2; at + 2 <= bytes.length && bytes[at] === 0xff;) {
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0xd9) {
      ended = pixels;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    if (at + 4 > bytes.length) break;
    const next = at + 2 + u16be(bytes, at + 2);
    if (next < at + 4 || next > bytes.length) break;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc && next >= at + 9) {
      height = u16be(bytes, at + 5);
      width = u16be(bytes, at + 7);
    } else if (marker === 0xe1 && has(bytes, at + 4, 'Exif\0\0')) {
      turned = isTurned(bytes, at + 10, next);
    }
    at = next;
    if (marker !== 0xda) continue;
    pixels = true;
    // The coded data goes on until a marker that is neither a stuffed byte nor a restart.
    while (at + 1 < bytes.length && !(bytes[at] === 0xff && bytes[at + 1] !== 0 && !(bytes[at + 1] >= 0xd0 && bytes[at + 1] <= 0xd7))) at += 1;
  }
  return picture('image/jpeg', width, height, turned, ended);
}

/** Blocks up to the trailer. @param {Uint8Array} bytes @returns {Picture} */
function inspectGif(bytes) {
  const width = bytes.length >= 10 ? u16le(bytes, 6) : 0;
  const height = bytes.length >= 10 ? u16le(bytes, 8) : 0;
  /** Bytes of a colour table, from the flags that announce it. @param {number} flags */
  const table = (flags) => ((flags & 0x80) === 0 ? 0 : 3 * 2 ** ((flags & 7) + 1));
  let pixels = false;
  let ended = false;
  for (let at = 13 + table(bytes[10] ?? 0); at < bytes.length;) {
    if (bytes[at] === 0x3b) {
      ended = pixels;
      break;
    }
    if (bytes[at] === 0x21) at += 2;
    else if (bytes[at] === 0x2c && at + 10 <= bytes.length) {
      at += 10 + table(bytes[at + 9]) + 1;
      pixels = true;
    } else break;
    while (at < bytes.length && bytes[at] !== 0) at += bytes[at] + 1;
    at += 1;
  }
  return picture('image/gif', width, height, false, ended);
}

/** Chunks of the RIFF container, whose size is written at its start. @param {Uint8Array} bytes @returns {Picture} */
function inspectWebp(bytes) {
  const end = 8 + u32le(bytes, 4);
  let width = 0;
  let height = 0;
  let extended = false;
  let pixels = false;
  for (let at = 12; at + 8 <= Math.min(end, bytes.length);) {
    const length = u32le(bytes, at + 4);
    const data = at + 8;
    if (data + length > bytes.length) break;
    if (has(bytes, at, 'VP8X') && length >= 10) {
      extended = true;
      width = 1 + u24le(bytes, data + 4);
      height = 1 + u24le(bytes, data + 7);
    } else if (has(bytes, at, 'VP8 ') && length >= 10) {
      pixels = true;
      if (!extended) {
        width = u16le(bytes, data + 6) & 0x3fff;
        height = u16le(bytes, data + 8) & 0x3fff;
      }
    } else if (has(bytes, at, 'VP8L') && length >= 5) {
      pixels = true;
      if (!extended) {
        width = 1 + (u16le(bytes, data + 1) & 0x3fff);
        height = 1 + ((u24le(bytes, data + 2) >> 6) & 0x3fff);
      }
    } else if (has(bytes, at, 'ANMF')) {
      pixels = true;
    }
    at = data + length + (length % 2);
  }
  return picture('image/webp', width, height, false, pixels && end <= bytes.length);
}

/**
 * What the bytes of a picture say, whatever its name or announced type; null when they are not a
 * PNG, a JPEG, a WebP or a GIF. `whole` only follows the structure up to its end: a browser draws
 * the first part of a file that is cut, so decoding alone does not tell. No pixel is decoded here.
 * @param {Uint8Array} bytes
 * @returns {Picture | null}
 */
export function inspectImage(bytes) {
  if (has(bytes, 0, '\x89PNG\r\n\x1a\n')) return inspectPng(bytes);
  if (has(bytes, 0, '\xff\xd8\xff')) return inspectJpeg(bytes);
  if (has(bytes, 0, 'GIF87a') || has(bytes, 0, 'GIF89a')) return inspectGif(bytes);
  if (has(bytes, 0, 'RIFF') && has(bytes, 8, 'WEBP')) return inspectWebp(bytes);
  return null;
}

/**
 * Why pairsketch does not take these bytes as a picture, in words, or null when it does. With a
 * `name`, its extension must also say what the bytes are.
 * @param {Uint8Array} bytes
 * @param {string} [name]
 * @returns {string | null}
 */
export function imageProblem(bytes, name) {
  if (bytes.length > MAX_IMAGE_BYTES) return 'it is larger than 4 MiB';
  const found = inspectImage(bytes);
  if (found === null) return 'it is not a PNG, JPEG, WebP or GIF picture';
  if (name !== undefined && imageTypeOfName(name) !== found.mimeType) return `its bytes are ${found.mimeType}, which its extension does not say`;
  return found.whole ? null : 'it is cut: the end of the picture is missing';
}

/**
 * Name of a picture that has none: a digest of its bytes, then the extension of its type. The
 * same bytes always have the same name, and two different pictures have two.
 * @param {Uint8Array} bytes a picture of one of the four types
 * @returns {string}
 */
export function imageNameOf(bytes) {
  const extension = extensionOfType(inspectImage(bytes)?.mimeType ?? '');
  if (extension === null) throw new TypeError('not a picture');
  return `${sha256Hex(bytes).slice(0, NAME_DIGITS)}.${extension}`;
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_VALUES = new Uint8Array(128).fill(255);
for (let i = 0; i < BASE64.length; i += 1) BASE64_VALUES[BASE64.charCodeAt(i)] = i;

/**
 * The bytes of a base64 data URL, or null when it is not one.
 * @param {unknown} dataURL
 * @returns {Uint8Array | null}
 */
export function decodeDataUrl(dataURL) {
  if (typeof dataURL !== 'string' || !dataURL.startsWith('data:')) return null;
  const comma = dataURL.indexOf(',');
  if (comma === -1 || !/;base64$/i.test(dataURL.slice(0, comma))) return null;
  let end = dataURL.length;
  while (end > comma + 1 && dataURL.charCodeAt(end - 1) === 0x3d) end -= 1;
  const digits = end - comma - 1;
  if (digits % 4 === 1) return null;
  const bytes = new Uint8Array(Math.floor((digits * 3) / 4));
  let held = 0;
  let bits = 0;
  let out = 0;
  for (let at = comma + 1; at < end; at += 1) {
    const code = dataURL.charCodeAt(at);
    const value = code < 128 ? BASE64_VALUES[code] : 255;
    if (value === 255) return null;
    held = ((held << 6) | value) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[out] = (held >> bits) & 0xff;
      out += 1;
    }
  }
  return bytes;
}

/**
 * The entry that a drawing holds in its own `files` under an id, or null. Only an own key
 * counts, so that an id such as `constructor` finds nothing.
 * @param {unknown} files
 * @param {string} id
 * @returns {Record<string, any> | null}
 */
export function embeddedFile(files, id) {
  if (!isObject(files) || !Object.hasOwn(files, id)) return null;
  const entry = files[id];
  return isObject(entry) && typeof entry['dataURL'] === 'string' && entry['dataURL'].length > 0 ? entry : null;
}

/**
 * The live `image` elements, in order.
 * @param {readonly any[]} elements
 * @returns {any[]}
 */
export const liveImages = (elements) => elements.filter((element) => isObject(element) && element['type'] === 'image' && element['isDeleted'] !== true);

/**
 * The picture names that live elements use, whatever the type of the element.
 * @param {readonly any[]} elements
 * @returns {Set<string>}
 */
export function usedImages(elements) {
  /** @type {Set<string>} */
  const used = new Set();
  for (const element of elements) {
    if (isObject(element) && element['isDeleted'] !== true && typeof element['fileId'] === 'string') used.add(element['fileId']);
  }
  return used;
}

// Pictures for the judges, built from the specifications of the formats, not from the code under
// test. No image library: the PNG and the GIF are written here, the JPEG and the WebP come from
// the canvas of a browser.

import { randomBytes } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';

export const RED = [224, 49, 49];
export const BLUE = [25, 113, 194];
export const GREEN = [47, 158, 68];

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** An RGB PNG; `colour` is one colour or a function (x, y) => colour; `extra` holds [type, bytes] chunks before the pixels. */
export function png(width, height, colour, { extra = [], pixels } = {}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = typeof colour === 'function' ? colour(x, y) : colour;
      raw.set([r, g, b], y * (1 + width * 3) + 1 + x * 3);
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    ...extra.map(([type, data]) => chunk(type, data)),
    chunk('IDAT', pixels ?? deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A PNG of noise, which no encoder makes smaller: three bytes a pixel. */
export function noisePng(width, height) {
  const noise = randomBytes(width * height * 3);
  return png(width, height, (x, y) => noise.subarray((y * width + x) * 3, (y * width + x) * 3 + 3));
}

/** A whole PNG of exactly `size` bytes, padded by a private chunk. */
export function pngOfSize(size, colour = RED) {
  const bare = png(8, 8, colour).length;
  return png(8, 8, colour, { extra: [['prVt', Buffer.alloc(size - bare - 12, 7)]] });
}

/** The right signature and the right structure, with pixels that cannot be decoded. */
export const brokenPng = (width = 40, height = 30) => png(width, height, RED, { pixels: Buffer.alloc(400, 0x5a) });

/** A GIF with one frame per colour, played one after the other. */
export function gif(width, height, colours) {
  const palette = Buffer.alloc(12);
  colours.forEach((colour, i) => palette.set(colour, i * 3));
  const u16 = (value) => [value & 255, value >> 8];
  const parts = [Buffer.from('GIF89a', 'latin1'), Buffer.from([...u16(width), ...u16(height), 0x81, 0, 0]), palette];
  colours.forEach((_colour, index) => {
    parts.push(Buffer.from([0x21, 0xf9, 4, 0, 20, 0, 0, 0]), Buffer.from([0x2c, 0, 0, 0, 0, ...u16(width), ...u16(height), 0, 2]));
    // LZW with 3-bit codes, cleared before every pixel pair so that the code size never grows.
    const codes = [];
    for (let i = 0; i < width * height; i += 1) {
      if (i % 2 === 0) codes.push(4);
      codes.push(index);
    }
    codes.push(5);
    const packed = [];
    let held = 0;
    let bits = 0;
    for (const code of codes) {
      held |= code << bits;
      bits += 3;
      while (bits >= 8) {
        packed.push(held & 255);
        held >>= 8;
        bits -= 8;
      }
    }
    if (bits > 0) packed.push(held);
    for (let at = 0; at < packed.length; at += 255) {
      const block = packed.slice(at, at + 255);
      parts.push(Buffer.from([block.length, ...block]));
    }
    parts.push(Buffer.from([0]));
  });
  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
}

/** A TIFF block whose only tag is the orientation. */
export function orientation(value) {
  const block = Buffer.from('4d4d002a000000080001011200030000000100000000000000', 'hex').subarray(0, 26);
  const out = Buffer.concat([block, Buffer.alloc(26 - block.length)]);
  out.writeUInt16BE(value, 18);
  return out;
}

/** The same JPEG with an EXIF segment that carries an orientation. */
export function turnedJpeg(jpeg, value) {
  const data = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), orientation(value)]);
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, data.length + 2]), data, jpeg.subarray(2)]);
}

export const dataUrl = (mimeType, bytes) => `data:${mimeType};base64,${Buffer.from(bytes).toString('base64')}`;

/** An entry of `files`, in the form of Excalidraw. */
export const fileEntry = (id, mimeType, bytes) => ({ mimeType, id, dataURL: dataUrl(mimeType, bytes), created: 1700000000000 });

export const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="#e03131"/></svg>';

/** 48 x 32, the left half red and the right half blue. */
export const JPEG = Buffer.from([
  '/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAA',
  'ACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0',
  'AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAA',
  'AAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAM',
  'ZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4R',
  'DgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQU',
  'FBT/wAARCAAgADADASIAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAAAAQH/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/EABYBAQEBAAAAAAAAAAAAAAAAAAgH',
  'Cf/EABoRAQACAwEAAAAAAAAAAAAAAAAHg0RFwsP/2gAMAwEAAhEDEQA/AM3AS86BEtRLjGWZX2I8+6u7yAFyEdaADjXARLUS4xlmV9iPPuru8gBchHf/2Q==',
].join(''), 'base64');

/** The same picture, coded with loss. */
export const WEBP = Buffer.from([
  'UklGRj4CAABXRUJQVlA4WAoAAAAgAAAALwAAHwAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAA',
  'ACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0',
  'AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAA',
  'AAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAM',
  'ZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZWUDggUAAAAHAEAJ0BKjAAIAA+MRSJQyIhIRgKrAAgAwSgCVA/gH4AaYD8AP1V',
  'AFViggfwAP7v/bsHPU1Gu1l/oc5ec//T6ob5GE2bd+O0Ae/9X3JX4AAA',
].join(''), 'base64');

/** The same picture, coded without loss. */
export const WEBP_LOSSLESS = Buffer.from([
  'UklGRgwCAABXRUJQVlA4WAoAAAAgAAAALwAAHwAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAA',
  'ACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0',
  'AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAA',
  'AAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAM',
  'ZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZWUDhMHgAAAC8vwAcAD/A44Gcc/014/oMHYsFk/tIZdEf0PyqMAw==',
].join(''), 'base64');

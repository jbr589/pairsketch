// Block walkers for the demo image of the README: a GIF (`GIF89a`) and a PNG/APNG. They report
// the blocks that can carry text or metadata (comments, foreign application extensions, textual
// and EXIF chunks). No application code lives here.

const GIF_TRAILER = 0x3b;

/** @param {Buffer} bytes @param {number} at @returns {{ end: number, size: number } | null} end of a run of sub-blocks */
function skipSubBlocks(bytes, at) {
  let cursor = at;
  let size = 0;
  for (;;) {
    if (cursor >= bytes.length) return null;
    const length = bytes[cursor];
    if (length === 0) return { end: cursor + 1, size };
    size += length;
    cursor += 1 + length;
  }
}

/**
 * Problems of a GIF: bad signature, a comment extension, an application extension that is not the
 * one NETSCAPE2.0 loop block (a single 3-byte sub-block), any other extension but the graphic
 * control one, data after the trailer, a truncated structure.
 * @param {Buffer} bytes
 * @returns {string[]}
 */
export function gifProblems(bytes) {
  const problems = [];
  if (bytes.length < 13 || bytes.toString('latin1', 0, 6) !== 'GIF89a') return ['signature is not GIF89a'];
  let at = 13;
  if ((bytes[10] & 0x80) !== 0) at += 3 * 2 ** ((bytes[10] & 7) + 1);
  let applications = 0;
  for (;;) {
    if (at >= bytes.length) return [...problems, 'no trailer: the data ends inside the block stream'];
    const marker = bytes[at];
    if (marker === GIF_TRAILER) {
      if (at !== bytes.length - 1) problems.push(`${bytes.length - 1 - at} byte(s) after the trailer`);
      return problems;
    }
    if (marker === 0x21) {
      const label = bytes[at + 1];
      if (label === 0xf9) {
        const run = skipSubBlocks(bytes, at + 2);
        if (run === null) return [...problems, 'graphic control extension is truncated'];
        at = run.end;
      } else if (label === 0xfe) {
        problems.push(`comment extension (0x21 0xFE) at offset ${at}`);
        const run = skipSubBlocks(bytes, at + 2);
        if (run === null) return [...problems, 'comment extension is truncated'];
        at = run.end;
      } else if (label === 0xff) {
        applications += 1;
        const head = bytes[at + 2];
        const identifier = bytes.toString('latin1', at + 3, at + 3 + 11);
        const run = skipSubBlocks(bytes, at + 3 + head);
        if (run === null) return [...problems, 'application extension is truncated'];
        const loop = head === 11 && identifier === 'NETSCAPE2.0' && bytes[at + 14] === 3 && bytes[at + 15] === 1 && run.size === 3 && run.end === at + 14 + 1 + 3 + 1;
        if (!loop) problems.push(`application extension "${identifier.replace(/[^\x20-\x7e]/g, '?')}" at offset ${at} is not the NETSCAPE2.0 loop block`);
        at = run.end;
      } else {
        problems.push(`extension 0x21 0x${(label ?? 0).toString(16).toUpperCase()} at offset ${at}`);
        const run = skipSubBlocks(bytes, at + 2);
        if (run === null) return [...problems, 'extension is truncated'];
        at = run.end;
      }
    } else if (marker === 0x2c) {
      const packed = bytes[at + 9];
      let cursor = at + 10;
      if ((packed & 0x80) !== 0) cursor += 3 * 2 ** ((packed & 7) + 1);
      const run = skipSubBlocks(bytes, cursor + 1);
      if (run === null) return [...problems, 'image data is truncated'];
      at = run.end;
    } else {
      return [...problems, `unexpected byte 0x${marker.toString(16)} at offset ${at}`];
    }
    if (applications > 1 && !problems.some((text) => text.includes('more than one'))) problems.push('more than one application extension');
  }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TEXT_CHUNKS = new Set(['tEXt', 'iTXt', 'zTXt', 'eXIf']);

/**
 * Problems of a PNG or APNG: bad signature, a textual or EXIF chunk, a truncated chunk list.
 * @param {Buffer} bytes
 * @returns {string[]}
 */
export function pngProblems(bytes) {
  if (bytes.length < 8 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return ['signature is not a PNG signature'];
  const problems = [];
  let at = 8;
  let ended = false;
  while (at + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString('latin1', at + 4, at + 8);
    if (TEXT_CHUNKS.has(type)) problems.push(`${type} chunk at offset ${at}`);
    at += 12 + length;
    if (type === 'IEND') {
      ended = true;
      break;
    }
  }
  if (!ended) problems.push('no IEND chunk: the chunk list is truncated');
  else if (at !== bytes.length) problems.push(`${bytes.length - at} byte(s) after IEND`);
  return problems;
}

// ---- synthetic images for the judges' own checks ------------------------------------------------

const GIF_HEAD = Buffer.from('47494638396101000100800000000000ffffff', 'hex'); // 1x1, two colours
const GRAPHIC_CONTROL = Buffer.from('21f9040100000000', 'hex');
const FRAME = Buffer.from('2c00000000010001000002024401' + '00', 'hex');
export const NETSCAPE_LOOP = Buffer.concat([Buffer.from([0x21, 0xff, 0x0b]), Buffer.from('NETSCAPE2.0', 'latin1'), Buffer.from([0x03, 0x01, 0x00, 0x00, 0x00])]);

/** A one-frame GIF with the given extra blocks between the colour table and the first frame. */
export function gifWith(...blocks) {
  return Buffer.concat([GIF_HEAD, ...blocks, GRAPHIC_CONTROL, FRAME, Buffer.from([GIF_TRAILER])]);
}

/** An extension block: `label`, then the sub-blocks (each one a buffer), then the terminator. */
export function extension(label, ...subBlocks) {
  return Buffer.concat([Buffer.from([0x21, label]), ...subBlocks.flatMap((sub) => [Buffer.from([sub.length]), sub]), Buffer.from([0])]);
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (data) => {
  let c = 0xffffffff;
  for (const byte of data) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** A PNG chunk. */
export function chunk(type, data = Buffer.alloc(0)) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** A 1x1 PNG with the given chunks before IEND. */
export function pngWith(...extra) {
  const header = Buffer.from('0000000100000001080000000000', 'hex').subarray(0, 13);
  return Buffer.concat([PNG_SIGNATURE, chunk('IHDR', header), ...extra, chunk('IDAT', Buffer.from('789c6360000000020001', 'hex')), chunk('IEND')]);
}

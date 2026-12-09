// Reads the `name` table of a WOFF2 font file (W3C WOFF2 specification, section 5):
// the header, the table directory, then the Brotli stream that holds every table.
// No dependency beyond `node:zlib`. No application code lives here.

import { brotliDecompressSync } from 'node:zlib';

/** The 63 tags a table directory entry can name by index (WOFF2 specification, 5.1). */
const KNOWN_TAGS = [
  'cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG',
  'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC',
  'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc', 'bsln', 'cvar', 'fdsc',
  'feat', 'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat',
  'Gloc', 'Feat', 'Sill',
];

/** Name identifiers of the OpenType `name` table that matter for a licence. */
export const NAME_ID = { copyright: 0, family: 1, license: 13, licenseUrl: 14 };

/** @param {Buffer} bytes @param {{ at: number }} cursor @returns {number} a UIntBase128 */
function uintBase128(bytes, cursor) {
  let value = 0;
  for (let n = 0; n < 5; n += 1) {
    const byte = bytes[cursor.at];
    cursor.at += 1;
    if (byte === undefined) throw new Error('truncated UIntBase128');
    value = value * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) return value;
  }
  throw new Error('UIntBase128 longer than five bytes');
}

/** @param {Buffer} bytes @param {number} start @param {number} length @param {boolean} utf16 @returns {string} */
function decode(bytes, start, length, utf16) {
  const raw = bytes.subarray(start, start + length);
  if (utf16) {
    const swapped = Buffer.from(raw);
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  return raw.toString('latin1');
}

/**
 * The records of the `name` table of a WOFF2 file.
 * @param {Buffer} file
 * @returns {Array<{ platform: number, language: number, id: number, text: string }>}
 */
export function nameRecords(file) {
  if (file.length < 48 || file.toString('latin1', 0, 4) !== 'wOF2') throw new Error('not a WOFF2 file');
  const tableCount = file.readUInt16BE(12);
  const compressedSize = file.readUInt32BE(20);
  const cursor = { at: 48 };
  const tables = [];
  for (let n = 0; n < tableCount; n += 1) {
    const flags = file[cursor.at];
    cursor.at += 1;
    const index = flags & 0x3f;
    let tag;
    if (index === 63) {
      tag = file.toString('latin1', cursor.at, cursor.at + 4);
      cursor.at += 4;
    } else {
      tag = KNOWN_TAGS[index];
    }
    const transformVersion = flags >> 6;
    const length = uintBase128(file, cursor);
    // glyf and loca are transformed at version 0; every other table is transformed at a non-zero version.
    const transformed = tag === 'glyf' || tag === 'loca' ? transformVersion === 0 : transformVersion !== 0;
    const stored = transformed ? uintBase128(file, cursor) : length;
    tables.push({ tag, stored });
  }
  const stream = brotliDecompressSync(file.subarray(cursor.at, cursor.at + compressedSize));
  let offset = 0;
  let name = null;
  for (const table of tables) {
    if (table.tag === 'name') name = stream.subarray(offset, offset + table.stored);
    offset += table.stored;
  }
  if (name === null) throw new Error('the font has no name table');
  const count = name.readUInt16BE(2);
  const stringOffset = name.readUInt16BE(4);
  const records = [];
  for (let n = 0; n < count; n += 1) {
    const at = 6 + n * 12;
    const platform = name.readUInt16BE(at);
    const language = name.readUInt16BE(at + 4);
    const id = name.readUInt16BE(at + 6);
    const length = name.readUInt16BE(at + 8);
    const start = stringOffset + name.readUInt16BE(at + 10);
    records.push({ platform, language, id, text: decode(name, start, length, platform === 3 || platform === 0) });
  }
  return records;
}

/**
 * The distinct texts of one name identifier, in file order (the same string is often stored
 * once per platform).
 * @param {Array<{ id: number, text: string }>} records
 * @param {number} id
 * @returns {string[]}
 */
export function entriesOf(records, id) {
  return [...new Set(records.filter((record) => record.id === id).map((record) => record.text))];
}

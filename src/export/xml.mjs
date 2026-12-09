// XML text helpers of the flat exporter. Pure: no I/O, no host globals.

/**
 * Characters XML 1.0 cannot carry (C0 controls but tab and line feed, DEL, U+FFFE and U+FFFF,
 * lone surrogates). Carriage returns are normalised before this runs.
 */
const FORBIDDEN = new RegExp(
  '[\\u0000-\\u0008\\u000b-\\u001f\\u007f\\ufffe\\uffff]|[\\ud800-\\udbff](?![\\udc00-\\udfff])|(?<![\\ud800-\\udbff])[\\udc00-\\udfff]',
  'g',
);

/** @type {Readonly<Record<string, string>>} */
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

/**
 * Removes the characters XML cannot carry.
 * @param {string} text
 * @returns {{ text: string, removed: number }}
 */
export function stripForbidden(text) {
  let removed = 0;
  const kept = text.replace(/\r\n?/g, '\n').replace(FORBIDDEN, () => {
    removed += 1;
    return '';
  });
  return { text: kept, removed };
}

const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/**
 * Makes a value safe to quote in a one-line diagnostic: every control character (C0, DEL, C1)
 * and line separator becomes a space, so a message stays one line and carries no escape sequence.
 * @param {unknown} value
 * @returns {string}
 */
export const oneLine = (value) => String(value).replace(CONTROLS, ' ');

/**
 * Escapes text for an element body or a double-quoted attribute value.
 * @param {string} text
 * @returns {string}
 */
export const escapeXml = (text) => text.replace(/[&<>"]/g, (char) => ESCAPES[char]);

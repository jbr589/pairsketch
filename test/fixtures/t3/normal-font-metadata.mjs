// Reader for the font metadata table of a built Excalidraw vendor bundle (judge helper, no application code).
//
// The built bundle declares each family of the table as
//
//   [<ids>[`Liberation Sans`]]:{metrics:{...},serverSide:!0,local:!0}
//
// (minified, the family being reached through its name because it contains a space). The anchor
// is the computed key on the family name followed by the entry object; the flags after `metrics`
// are the ones the build plugin `systemNormalFont()` rewrites.

const ENTRY = /\[[\w$]+\[`Liberation Sans`\]\]:\{metrics:\{[^{}]*\}([^{}]*)\}/g;

/**
 * @param {string} source the text of a built `vendor-*.js`
 * @returns {{ found: number, flags: string[] }} the number of metadata entries of "Liberation Sans" and the flags after `metrics` of each
 */
export function normalFontEntries(source) {
  const flags = [...source.matchAll(ENTRY)].map((match) => match[1]);
  return { found: flags.length, flags };
}

/** @param {string} flags @returns {boolean} true when the entry asks the system font (`local:!0`) */
export const isLocal = (flags) => /(?:^|,)local:!0(?:,|$)/.test(flags);

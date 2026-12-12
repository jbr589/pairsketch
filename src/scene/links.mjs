// Element links: the one set of schemes a browser may follow, and the characters it drops
// while it reads a scheme. Pure module: no I/O, no host globals.

/**
 * Characters a browser drops or ignores while it reads the scheme of a link: control and
 * white space characters, zero-width and invisible format characters.
 */
export const SCHEME_NOISE = /[\s\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/g;

/** A scheme at the start of a link: a letter, then letters, digits, `+`, `.` or `-`, then `:`. */
const SCHEME = /^([a-z][a-z0-9+.-]*):/i;

/** The schemes a link may carry; a browser follows nothing else. */
const ALLOWED_SCHEMES = new Set(['http', 'https', 'mailto']);

/**
 * Whether an element link may reach a browser. After the characters a browser drops while it
 * reads the scheme are removed, a link is allowed when it has no scheme (a relative link or a
 * fragment) or its scheme is `http`, `https` or `mailto` (case-insensitive).
 * @param {string} link
 * @returns {boolean}
 */
export function isAllowedLink(link) {
  const cleaned = link.replace(SCHEME_NOISE, '');
  const match = SCHEME.exec(cleaned);
  return match === null || ALLOWED_SCHEMES.has(match[1].toLowerCase());
}

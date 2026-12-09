// Iframe variants shared by the iframe-ban judges (ADR-015 section 4, threat M5).
// The law: an element of type "iframe" is forbidden whatever its content. The variants
// below are the shapes the editor renders as a frame document, plus the shapes that look
// harmless (no data at all, a pending status).

import { idx, rect } from './../builders.mjs';

const PAYLOAD = '<img src=http://127.0.0.1:9/img onerror=fetch("http://127.0.0.1:9/err")>';

/** name -> customData (or undefined: the element has no customData field at all). */
export const IFRAME_CUSTOM_DATA = {
  'no customData': undefined,
  'html as a string': { generationData: { status: 'done', html: PAYLOAD } },
  'html as an array': { generationData: { status: 'done', html: [PAYLOAD] } },
  'error status with an html message': { generationData: { status: 'error', message: PAYLOAD } },
  'pending status': { generationData: { status: 'pending' } },
};

/** An element of type iframe at slot `slot`; `customData` is left out when undefined. */
export function iframeEl(id, slot, customData, over = {}) {
  const base = rect(id, { index: idx(slot), type: 'iframe', width: 320, height: 200, ...over });
  return customData === undefined ? base : { ...base, customData };
}

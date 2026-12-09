// Excalidraw builds its font addresses while its own module loads, so the base has to be set by
// a classic script that runs first. The page lives under a sub-path of whatever site embeds it:
// the base is the folder of the page itself, same origin, never a CDN.
window.EXCALIDRAW_ASSET_PATH = new URL('./', document.baseURI).href;

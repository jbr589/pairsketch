// The replay page: a view-only Excalidraw that plays the frames of a `frames.json`, built to
// `dist/replay/` with relative URLs only (it is served from a sub-path of another site).

import react from '@vitejs/plugin-react';
import license from 'rollup-plugin-license';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { fontNoticesFor, localFonts, noCdnFallback, noCollabConfig, systemNormalFont, thirdPartyNotice } from './build/plugins.ts';

const appDir = path.dirname(fileURLToPath(import.meta.url));
const packageDir = path.resolve(appDir, '..');
const outDir = path.join(packageDir, 'dist', 'replay');
const excalidrawCss = path.join('@excalidraw', 'excalidraw', 'dist', 'prod', 'index.css');

/**
 * The only family the replay embeds: the page shows the frames produced by the command line
 * (font family 5). Measured with a request log on the test frames: nothing else is asked for.
 */
const FONT_FAMILIES = ['Excalifont'];

/**
 * Excalidraw's stylesheet pulls the interface font (`Assistant`) from four files. The page has
 * no interface to speak of, so those faces are removed (the system font is used instead) and
 * the files are never emitted. The build fails if the stylesheet no longer has them.
 */
function noInterfaceFont(): Plugin {
  let removed = 0;
  return {
    name: 'pairsketch-no-interface-font',
    enforce: 'pre',
    transform(code, id) {
      if (!id.split('?')[0].endsWith(excalidrawCss)) return null;
      const stripped = code.replace(/@font-face\{font-family:Assistant;[^}]*\}/g, () => {
        removed += 1;
        return '';
      });
      return removed === 0 ? null : stripped;
    },
    buildEnd(error) {
      if (error === undefined && removed === 0) throw new Error('pairsketch: no-interface-font: the Assistant font faces were not found in the Excalidraw stylesheet');
    },
  };
}

/** The classic script that sets the base of Excalidraw's assets, emitted next to the page. */
function assetPathScript(): Plugin {
  return {
    name: 'pairsketch-replay-asset-path',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'replay-asset-path.js',
        source: readFileSync(path.join(appDir, 'build', 'replay-asset-path.js')),
      });
    },
  };
}

/** `replay.html` is the entry; the page is published as `index.html`. */
function indexName(): Plugin {
  return {
    name: 'pairsketch-replay-index-name',
    writeBundle(options) {
      const dir = options.dir ?? outDir;
      if (!existsSync(path.join(dir, 'replay.html'))) throw new Error('pairsketch: replay.html was not emitted');
      renameSync(path.join(dir, 'replay.html'), path.join(dir, 'index.html'));
    },
  };
}

export default defineConfig({
  root: appDir,
  base: './',
  publicDir: false,
  resolve: {
    alias: { '@excalidraw/mermaid-to-excalidraw': path.join(appDir, 'src', 'stubs', 'mermaid.ts') },
  },
  plugins: [
    react(),
    noInterfaceFont(),
    noCdnFallback("new URL('./', document.baseURI).href"),
    noCollabConfig(),
    systemNormalFont(),
    localFonts(FONT_FAMILIES),
    assetPathScript(),
    indexName(),
    license({
      thirdParty: {
        includePrivate: false,
        output: {
          file: path.join(outDir, 'THIRD_PARTY_LICENSES.md'),
          template: (dependencies) => thirdPartyNotice(dependencies, fontNoticesFor(FONT_FAMILIES)),
        },
      },
    }),
  ],
  build: {
    outDir,
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 4000,
    rolldownOptions: {
      input: path.join(appDir, 'replay.html'),
      output: {
        entryFileNames: 'assets/replay-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        codeSplitting: {
          groups: [{ name: 'vendor', test: /node_modules\/(?!@excalidraw\/excalidraw\/dist\/prod\/locales\/)/ }],
        },
      },
    },
  },
});

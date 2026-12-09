import react from '@vitejs/plugin-react';
import license from 'rollup-plugin-license';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { allFontFamiliesBut, allFontNotices, localFonts, noCdnFallback, noCollabConfig, systemNormalFont, thirdPartyNotice } from './build/plugins.ts';

const appDir = path.dirname(fileURLToPath(import.meta.url));
const packageDir = path.resolve(appDir, '..');
const outDir = path.join(packageDir, 'dist', 'app');

/**
 * Font families of the package that are not copied: Xiaolai has no established licence (and
 * weighs 13 MiB); Liberation is a 1.x release under the GNU General Public License version 2,
 * not the SIL Open Font License (see `FONT-LICENSES.md`); Assistant is the interface font,
 * already emitted from the stylesheet.
 */
const SKIPPED_FONT_FAMILIES = new Set(['Xiaolai', 'Liberation', 'Assistant']);

export default defineConfig({
  root: appDir,
  base: '/',
  resolve: {
    alias: { '@excalidraw/mermaid-to-excalidraw': path.join(appDir, 'src', 'stubs', 'mermaid.ts') },
  },
  plugins: [
    react(),
    noCdnFallback('window.location.origin + "/"'),
    noCollabConfig(),
    systemNormalFont(),
    localFonts(allFontFamiliesBut(SKIPPED_FONT_FAMILIES)),
    license({
      thirdParty: {
        includePrivate: false,
        output: {
          file: path.join(outDir, 'THIRD_PARTY_LICENSES.md'),
          template: (dependencies) => thirdPartyNotice(dependencies, allFontNotices()),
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
      output: {
        entryFileNames: 'assets/app-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        codeSplitting: {
          // Third-party code in one chunk; the lazily loaded language files stay apart.
          groups: [{ name: 'vendor', test: /node_modules\/(?!@excalidraw\/excalidraw\/dist\/prod\/locales\/)/ }],
        },
      },
    },
  },
});

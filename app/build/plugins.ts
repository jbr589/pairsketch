// Vite plugins shared by the two builds (the interactive application and the replay page).

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageDir = path.resolve(appDir, '..');
export const excalidrawFonts = path.join(packageDir, 'node_modules', '@excalidraw', 'excalidraw', 'dist', 'prod', 'fonts');

/**
 * A patch of third-party code that must apply exactly where expected: the build fails when the
 * code it aims at is not found at all (Excalidraw version bump), never silently.
 */
function requiredPatch(name: string, patch: (code: string, id: string) => string | null): Plugin {
  let applied = 0;
  return {
    name,
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('@excalidraw/excalidraw')) return null;
      const patched = patch(code, id);
      if (patched === null) return null;
      applied += 1;
      return patched;
    },
    buildEnd(error) {
      if (error === undefined && applied === 0) throw new Error(`pairsketch: ${name}: the code it patches was not found in the Excalidraw package`);
    },
  };
}

/**
 * Copies Excalidraw's font files next to the page, under `fonts/<family>/`, the layout it
 * expects below `EXCALIDRAW_ASSET_PATH`. `families` lists the ones to copy; a family that is not
 * in the package fails the build.
 */
export function localFonts(families: readonly string[]): Plugin {
  return {
    name: 'pairsketch-local-fonts',
    generateBundle() {
      for (const family of families) {
        const familyDir = path.join(excalidrawFonts, family);
        if (!statSync(familyDir, { throwIfNoEntry: false })?.isDirectory()) {
          throw new Error(`pairsketch: the font family ${family} is not in the Excalidraw package`);
        }
        for (const file of readdirSync(familyDir)) {
          this.emitFile({ type: 'asset', fileName: `fonts/${family}/${file}`, source: readFileSync(path.join(familyDir, file)) });
        }
      }
    },
  };
}

/** Every family of the package but the ones the interactive application leaves out. */
export function allFontFamiliesBut(skipped: ReadonlySet<string>): string[] {
  return readdirSync(excalidrawFonts)
    .filter((family) => !skipped.has(family) && statSync(path.join(excalidrawFonts, family)).isDirectory())
    .sort();
}

/**
 * Excalidraw lists a public CDN as the last source of every font face. The browser reports a
 * policy violation for that address even when the local file loads, so the fallback is pointed
 * at this server instead. `base` is the JavaScript expression of the address the fonts are
 * served under (a string ending in `/`).
 */
export function noCdnFallback(base: string): Plugin {
  const MARKER = 'ASSETS_FALLBACK_URL';
  const CLOSE = '/dist/prod/`';
  return requiredPatch('pairsketch-no-cdn-fallback', (code) => {
    if (!code.includes(MARKER)) return null;
    const marker = code.indexOf(MARKER);
    const open = code.indexOf('`https://', marker);
    const close = open === -1 ? -1 : code.indexOf(CLOSE, open);
    if (open === -1 || close === -1) throw new Error('pairsketch: the Excalidraw font fallback address was not found');
    return `${code.slice(0, open)}\`\${${base}}\`${code.slice(close + CLOSE.length)}`;
  });
}

/**
 * "Normal" text is the family `Liberation Sans`, which the application does not embed (see
 * `FONT-LICENSES.md`). Excalidraw would still request the font file for it, and fail. Its
 * metadata is marked `local` instead, as the one of `Helvetica` already is: the family is then
 * neither registered nor exported as a font face, and the text is drawn with the fonts of the
 * system (see the `Liberation Sans` face of the stylesheets). The build fails if the metadata
 * is not found.
 */
export function systemNormalFont(): Plugin {
  const PATTERN = /(\["Liberation Sans"\]\]:\{metrics:\{[^}]*\},serverSide:!0)\}/;
  return requiredPatch('pairsketch-system-normal-font', (code) => {
    if (!PATTERN.test(code)) return null;
    return code.replace(PATTERN, '$1,local:!0}');
  });
}

/**
 * The environment table baked into Excalidraw's code carries the public configuration of its
 * collaboration service (a Firebase key and project). Nothing here uses collaboration: the
 * configuration is replaced by an empty object. The build fails if the table is not found.
 */
export function noCollabConfig(): Plugin {
  const PATTERN = /VITE_APP_FIREBASE_CONFIG:(['"`])\{(?:(?!\1)[^])*\}\1/;
  return requiredPatch('pairsketch-no-collab-config', (code) => {
    if (!PATTERN.test(code)) return null;
    return code.replace(PATTERN, 'VITE_APP_FIREBASE_CONFIG:"{}"');
  });
}

/** One entry of `THIRD-PARTY-FALLBACK.json`: a licence text and the modules it stands for. */
interface FallbackEntry {
  modules: string[];
  source: string;
  text: string;
}

/**
 * The licence texts of the modules whose npm package ships none (`THIRD-PARTY-FALLBACK.json`,
 * copied from the upstream repositories). A module is listed by its exact name, never by scope:
 * a module that is not listed has no text and fails the build.
 */
function fallbackText(name: string): string {
  const table = JSON.parse(readFileSync(path.join(appDir, 'THIRD-PARTY-FALLBACK.json'), 'utf8')) as { entries: FallbackEntry[] };
  const entry = table.entries.find((candidate) => candidate.modules.includes(name));
  return entry === undefined ? '' : entry.text.trim();
}

/**
 * The notices of the embedded modules, followed by the section about the font families. A module
 * whose package has no licence text takes the one of the fallback table; the build fails when a
 * module is left without any text (the MIT licence requires the copyright line and the permission
 * notice to travel with the code).
 */
export function thirdPartyNotice(dependencies: ReadonlyArray<any>, fontSection: string): string {
  const missing: string[] = [];
  const sections = dependencies
    .map((dependency) => {
      const head = `## ${dependency.name} ${dependency.version}\n\nLicense: ${dependency.license ?? 'see below'}`;
      const own = typeof dependency.licenseText === 'string' ? dependency.licenseText.trim() : '';
      const text = own !== '' ? own : fallbackText(String(dependency.name));
      if (text === '') {
        missing.push(`${dependency.name} ${dependency.version}`);
        return head;
      }
      return `${head}\n\n\`\`\`text\n${text}\n\`\`\``;
    })
    .sort();
  if (missing.length > 0) {
    throw new Error(`pairsketch: no licence text for ${missing.join(', ')}; add it to app/THIRD-PARTY-FALLBACK.json`);
  }
  return `# Third-party licenses\n\nModules embedded in the application, then the font families it serves.\n\n${sections.join('\n\n')}\n\n---\n\n${fontSection.trim()}\n`;
}

/** The families of the table of `FONT-LICENSES.md`, in table order. */
function tableFamilies(): string[] {
  return readFileSync(path.join(appDir, 'FONT-LICENSES.md'), 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .slice(2)
    .map((row) => row.split('|')[1]?.trim() ?? '');
}

/**
 * The licence texts of `FONT-LICENSE-TEXTS.md`: the introduction (heading and sentences before
 * the first family) and, for each family, its section (copyright line and full licence text).
 */
function licenceTexts(): { intro: string; sections: Map<string, string> } {
  const lines = readFileSync(path.join(appDir, 'FONT-LICENSE-TEXTS.md'), 'utf8').split('\n');
  const sections = new Map<string, string>();
  const intro: string[] = [];
  let current: string | null = null;
  let body: string[] = [];
  const close = () => {
    if (current !== null) sections.set(current, body.join('\n').trim());
  };
  for (const line of lines) {
    const heading = /^### (.+)$/.exec(line);
    if (heading === null) {
      if (current === null) intro.push(line);
      else body.push(line);
      continue;
    }
    close();
    current = heading[1].trim();
    body = [line];
  }
  close();
  return { intro: intro.join('\n').trim(), sections };
}

/** The text part of the notice for the named families: the introduction, then one section each. */
function licenceTextsFor(labels: readonly string[]): string {
  const { intro, sections } = licenceTexts();
  const missing = labels.filter((label) => !sections.has(label));
  if (missing.length > 0) throw new Error(`pairsketch: FONT-LICENSE-TEXTS.md has no section for ${missing.join(', ')}`);
  return [intro, ...labels.map((label) => sections.get(label) as string)].join('\n\n');
}

/** The whole `FONT-LICENSES.md` (interactive application), then the licence text of each family. */
export function allFontNotices(): string {
  const families = tableFamilies();
  return `${readFileSync(path.join(appDir, 'FONT-LICENSES.md'), 'utf8').trim()}\n\n${licenceTextsFor(families)}`;
}

/**
 * The part of `FONT-LICENSES.md` that concerns the named families (table rows by family name),
 * then their licence texts, for a page that embeds only some of them.
 */
export function fontNoticesFor(labels: readonly string[]): string {
  const rows = readFileSync(path.join(appDir, 'FONT-LICENSES.md'), 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('|'));
  const [head, rule, ...body] = rows;
  const kept = body.filter((row) => labels.includes(row.split('|')[1]?.trim() ?? ''));
  if (kept.length !== labels.length) throw new Error(`pairsketch: FONT-LICENSES.md has no row for each of ${labels.join(', ')}`);
  return [
    '## Fonts',
    '',
    'The page serves the font files of Excalidraw 0.18.1 from its own origin. Each family below is embedded under the licence named here.',
    '',
    head,
    rule,
    ...kept,
    '',
    'The SIL Open Font License 1.1 allows using, embedding and redistributing the font files, bundled with software, provided the files keep their names and the licence travels with them; the full text follows.',
    '',
    licenceTextsFor(labels),
  ].join('\n');
}

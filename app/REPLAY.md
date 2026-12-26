# The replay page

A view-only page that plays a board back, frame by frame: the history of a scene file, as drawn
by the agent and the human, in the order the commits recorded it. It is a static page (no server
behind it, no connection to a running `pairsketch serve`), meant to be dropped under a path of
any web site.

## Build

```sh
npm run build:replay
```

The output is `dist/replay/`:

```
index.html                 the page (a Content-Security-Policy <meta>, relative URLs only)
replay-asset-path.js       sets the base of the editor's assets (the folder of the page)
assets/                    the page's script and style sheets
fonts/Excalifont/          the only font family the page uses
THIRD_PARTY_LICENSES.md    the notices of the embedded modules and of that family
```

`dist/replay/` is never part of the npm archive. Nothing is emitted that names the build
machine, and there is no source map.

What the page embeds is measured, not assumed: replaying a board whose text is in the default
hand-drawn family (what the command line writes) requests exactly one file of that family. If a
board asks for another family, the page does not have it and the text falls back to the system
font; adding a family is a build decision (`FONT_FAMILIES` in `app/vite.replay.config.ts`), and
its licence goes in `app/FONT-LICENSES.md`.

The interface font of the editor is not embedded: the page has hardly any interface.

## Serve

Put `dist/replay/` next to two files, in the same folder:

- `frames.json` (required): `{ "version": 1, "title": "...", "intervalMs": 800, "frames": [ { "elements": [ ... ] } ] }`.
  `title` and `intervalMs` are optional on read (800 ms between frames by default).
- `labels.json` (optional; absent = English): the texts of the page, in one language or more, and
  the link back to the site. See below.

Both are read relative to the page, so the folder can sit under any path. Apart from its own files
(among them the editor's locale for the language picked), the page requests nothing else, opens no
WebSocket and calls no `/api`; its policy forbids a request to another origin.

## `labels.json`

A whole example, French at the top and English as a translation:

```json
{
  "lang": "fr",
  "title": "Relecture d'un dessin",
  "intro": "Le dessin, rejoué pas à pas.",
  "play": "Lire",
  "pause": "Pause",
  "frame": "Image",
  "back": { "href": "../../projets/", "text": "Retour au projet" },
  "translations": {
    "en": {
      "title": "Replay of a drawing",
      "intro": "The drawing, played back step by step.",
      "play": "Play",
      "pause": "Pause",
      "frame": "Frame",
      "back": { "href": "../../projects/", "text": "Back to the project" }
    }
  }
}
```

`lang` is the language of the top level, `title` the title of the document, `intro` a line of text
above the controls; `play`, `pause` and `frame` are the accessible names of the button and of the
cursor. Any field may be left out, and one longer than 500 characters or blank counts as left out.

`translations` (optional) maps a language tag to the same fields, `lang` excepted. The page picks
its language in this order: `?lang=<tag>` in its address, then each language of the browser in its
order, then the top level. Each of these is looked for among the languages of the file (the top
level under its `lang`, then each key of `translations`): the whole tag first, else the first part
(`en-GB` finds `en`, `fr` finds `fr-CA`), without regard to case. When several match by the first
part, the first in the order of the file wins, the top level before `translations`. An unknown or
malformed `?lang`, a key that is not a language tag and a value that is not an object are ignored.

A field that a translation leaves out has its English default, never the text of another language:
without its own `back` it has no link back, and without its own `title` its title is "Replay". The
top level alone falls back to the `title` of `frames.json`.

The language picked is the one of the document (`<html lang>`) and of the editor's buttons, which
stay in English when the editor has no locale for it.

`back` (optional) is `{ "href": "...", "text": "..." }`: a link at the top of the page, which opens
in the same tab. `href` is read relative to the page. The link is there only when both fields are
given and the address is `http:` or `https:` on the origin of the page. It stays, with the other
texts, when `frames.json` cannot be read.

## Dark mode, buttons, no JavaScript

The page follows the visitor's `prefers-color-scheme`: in dark mode the page, its controls and the
drawing are dark, and a change of the setting is followed while the page is open.

Of the editor's buttons, the zoom stays (the editor shows none at phone widths), and so does "Scroll
back to content", shown once the drawing is out of view. The menu and help buttons are hidden.

Without JavaScript the page shows one sentence, in English and in French, saying that it plays a
drawing back step by step and needs JavaScript. It has no link back there: without JavaScript no
file is read.

## Produce `frames.json`

From the history of a scene file kept in a git repository:

```sh
pairsketch export --frames board.excalidraw --out frames.json
```

One frame per readable version of the file in `git log --follow`, oldest first. Each frame holds
the live elements of that version, without `iframe` and `image` elements (each one reported as
`element/not-exported` on the error output). A version that does not parse is skipped with a
warning. Nothing that identifies a commit is read into the output: no author, no date, no message,
no hash. Each element also loses its edit time (`updated`), its `link` and its `customData`;
the seed, version, geometry, style and bound elements a drawing needs stay. A file outside a git repository, or one the repository does not track, is refused
(exit 1, nothing written).

## A generic demonstration

`scripts/demo-history.mjs` builds a throwaway repository and exports it:

```sh
node scripts/demo-history.mjs /tmp/demo-history
```

It creates a board with the real command line (`new`, then one `add` per commit, readable ids), a
service diagram with an API, a database, a queue, a worker, a cache and an auth step, in twelve
commits, with a fixed author and committer and no user git configuration; then it runs
`export --frames` and writes `/tmp/demo-history/frames.json`. The directory must not exist or must
be empty.

`frames.json` is **not reproducible byte for byte**: the command line draws a random seed for each
element it adds, so two runs differ by those numbers (the structure, the ids, the order and the
number of frames are the same).

To play it: build the page, copy `dist/replay/` to a folder, put the generated `frames.json` in it
(and a `labels.json` if you want other labels or a link back), and serve that folder with any static server.

## What the build does to the editor

The editor is built from its npm package, with three changes, each of which makes the build fail if
the code it aims at is no longer found (after a version bump, for instance):

- the address its font faces fall back to (a public CDN) is replaced by the folder of the page;
- the public configuration of its collaboration service (a key and a project name, baked into its
  code) is replaced by an empty object, in this build and in the interactive application's;
- the four font faces of its interface font are removed from its style sheet.

The shared plugins live in `app/build/plugins.ts`.

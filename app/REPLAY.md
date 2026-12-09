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
- `labels.json` (optional; absent = English):
  `{ "lang": "fr", "title": "...", "intro": "...", "play": "Lire", "pause": "Pause", "frame": "Image" }`.
  `lang` sets the language of the document, `title` its title, `intro` is a line of text above
  the controls; `play`, `pause` and `frame` are the accessible names of the button and of the
  cursor. Any field may be left out.

Both are read relative to the page, so the folder can sit under any path. The page makes no other
request, opens no WebSocket and calls no `/api`; its policy forbids a request to another origin.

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
(and a `labels.json` if you want other labels), and serve that folder with any static server.

## What the build does to the editor

The editor is built from its npm package, with three changes, each of which makes the build fail if
the code it aims at is no longer found (after a version bump, for instance):

- the address its font faces fall back to (a public CDN) is replaced by the folder of the page;
- the public configuration of its collaboration service (a key and a project name, baked into its
  code) is replaced by an empty object, in this build and in the interactive application's;
- the four font faces of its interface font are removed from its style sheet.

The shared plugins live in `app/build/plugins.ts`.

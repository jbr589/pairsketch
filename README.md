# pairsketch

A shared [Excalidraw](https://github.com/excalidraw/excalidraw) canvas between a human in the
browser and an agent that edits a plain file.

pairsketch is an independent project, for Excalidraw, not affiliated with it.

The drawing is one `.excalidraw` file per board in a directory you choose. A small local server
shows it in the browser and writes the human's edits back to the same file. An agent (or you, in
a text editor) edits the file; the browser follows within a second. No plugin, no MCP server, no
protocol to learn: the file is the canvas.

![A user draws a rectangle and writes "draw me something" in it; an agent reads the request in the file, erases it and draws a scene inside the rectangle; the user then leaves a note, "make the roof a triangle", and a second agent session redraws the roof](docs/demo.gif)

*The user side is scripted in the browser (Playwright, real gestures, real time). The agent side
is two real agent sessions, each given only the board file path and this documentation: the
first draws, the second answers the user's note. Both, and the short pause between the two
requests, are sped up 2× (about 71 seconds shown in 35). Nothing is pre-drawn; the clock shows
the real elapsed time.*

## Install

Requires Node 22 or later. Add pairsketch to a project, or install it for your user:

```sh
npm install --save-dev @jbr589/pairsketch
npm install --global @jbr589/pairsketch
```

Nothing has to be cloned or built: the package carries the compiled browser application. To try
it without installing anything, `npx` downloads and runs it, as in the next section. The pure
scene and export functions are importable too (`@jbr589/pairsketch/scene`,
`@jbr589/pairsketch/server`, `@jbr589/pairsketch/export`).

## Quick start

```sh
mkdir boards
npx @jbr589/pairsketch serve --dir ./boards
```

The first line of output is the address to open, with the access token in the URL fragment (the
token stays valid until the server stops, and can be reused for any number of tabs):

```text
pairsketch: serving /path/to/boards at http://127.0.0.1:4747/#token=...
```

Open it, create a board from the list, and draw. In another terminal:

```sh
npx @jbr589/pairsketch new release-plan --dir ./boards --title "Release plan"
npx @jbr589/pairsketch add release-plan --dir ./boards rect --id box-api --label "API"
npx @jbr589/pairsketch add release-plan --dir ./boards rect --id box-db --x 320 --label "Database"
npx @jbr589/pairsketch add release-plan --dir ./boards arrow --from box-api --to box-db
```

The shapes appear in the browser while you watch. Drag one, and the file changes.

## Why file-first

Most ways of letting an agent draw on an Excalidraw canvas put a server between the agent and the
canvas, and the agent talks to it through a protocol. pairsketch goes the other way:

1. **The versioned file is the canvas.** The agent needs only its ordinary file tools, in any
   agent harness. A board is a diff in your repository, reviewed like any other file.
2. **Human and agent edit at the same time.** The server merges at write time and bumps the
   version of any element the agent changed by hand, so a hand edit is never silently ignored.
3. **Lint is a CI gate.** `pairsketch lint --check` fails on the mistakes that break rendering
   (missing or duplicate order keys, arrows with absolute points, one-sided bindings, unsafe
   links), so a bad board never reaches the main branch.

| Project | Licence | Approach |
|---|---|---|
| pairsketch (this project) | Apache-2.0 | File-first: the agent edits the scene file; a local server syncs it with the browser |
| [yctimlin/mcp_excalidraw](https://github.com/yctimlin/mcp_excalidraw) | MIT | MCP server between the agent and the canvas; also a Claude Code skill, WebSocket sync and headless rendering |
| [excalidraw/excalidraw-mcp](https://github.com/excalidraw/excalidraw-mcp) | MIT (`package.json`) | MCP app that shows an Excalidraw drawing as a widget in the chat; the repository is published by the `excalidraw` organization |

Both MCP projects are good at what they set out to do; pairsketch simply takes the other side of
the same problem. The facts above were checked on 2026-12-09 and may have changed since.

## Security model

The server is a local tool, and it is built as if a hostile web page were open in your browser.

- **Loopback only.** `--host` accepts `127.0.0.1`, `::1` or `localhost`; anything else exits with
  an error. The default is `127.0.0.1` on port 4747 (`--port 0` picks a free port).
- **`Host` check (DNS rebinding).** Every request, and every WebSocket upgrade, must carry a `Host`
  matching one of the allowed origins. Anything else gets `421` before any file is read.
- **`Origin` check.** WebSocket upgrades and every request that writes must carry an exact,
  allowed `Origin`. The browser does not apply the same-origin policy to WebSockets, so this is
  what stops another page from connecting. No CORS header is ever sent.
- **A token, on by default.** A random 32-byte token is generated at each start and printed in
  the URL fragment (`#token=...`, percent-encoded), which the browser never sends to a server; the app reads it
  and removes it from the address bar. The token is kept for the tab session (in the tab's
  session storage, never in a cookie or a log): a reload keeps you connected, a new tab needs the
  printed URL, a stale token (the server restarted with another one) is discarded. The WebSocket must say `hello` with the token within five
  seconds, and `/api/*` requires it as a bearer token. `--token-file <file>` or the
  `PAIRSKETCH_TOKEN` variable fix the value (at least 32 characters, no white space or control
  character: such a token is refused at start with exit code 2); `--no-token` turns it off.
  With `--no-token`, a tab can still hold the token of a previous session in its session storage:
  nothing reads it any more, so it has no effect.
- **Remote use.** Use an SSH tunnel and allow its origin explicitly:

  ```sh
  ssh -L 9000:127.0.0.1:4747 <remote-machine>
  npx @jbr589/pairsketch serve --dir ./boards --allowed-origin http://127.0.0.1:9000
  ```

  (run `serve` on the remote machine; open `http://127.0.0.1:9000/` locally). `--allowed-origin`
  is repeatable, accepts only plain `http(s)` origins, and never accepts `*`.
- **Files.** Board names are slugs (`a-z`, `0-9`, `-`); the directory is flat; symbolic links are
  refused for reading and writing; writes are atomic (temporary file, then rename).
- **Hostile content.** A scene written by an agent under prompt injection is data: links with
  `javascript:`, `data:` or `vbscript:` schemes (even disguised with control, white-space or
  zero-width characters) are a lint error, and the server only lets `http`, `https` and `mailto`
  links (or scheme-less ones) reach a browser or the file from a browser; any other link is
  cleared, with a WARN line. `iframe` elements are not supported at all, whatever
  their content: each live one is a lint error (`element/unsafe-frame`), the server drops it from every
  update it receives and never sends one to a browser, and the browser application drops it from
  every scene it receives and from every paste, and never sends one (a drop never adds one). An `iframe` an agent wrote straight into the
  file stays there, untouched, until its author removes it, but no browser ever receives it.
  Embedded content is refused,
  images are not supported in this version, and the page is served with a strict content
  security policy (no external host, no `eval`).
- **Limits.** WebSocket frames are capped at 4 MiB and request bodies at 16 KiB.

## Not a CRDT

pairsketch merges per element by version (the higher version wins, then the lower `versionNonce`),
with a tombstone for deletions. It is **not** a CRDT and does not pretend to be. In particular:

1. **Same element, two editors.** If the human and the agent both edit the *same* element
   between two writes, the higher version wins and the other edit is lost. Edits to different
   elements are never lost.
2. **A stale rewrite deletes nothing and overwrites nothing newer.** The server stamps a
   revision number into the file (`appState["pairsketchRevision"]`) at each write it makes. An
   agent that rewrites the whole file from a copy older than that revision (or from a file
   with no revision yet, such as a board the server has not written once) cannot remove
   anything: its additions and changes are kept, its removals by omission are ignored and
   counted in a warning in the server log. Nor can it undo what the human did since: an element
   the stale copy holds at a lower version than the one the server knows keeps the server's
   state, the memory wins. To delete an element, set `"isDeleted": true` on it, which always
   works; do not rely on leaving it out. The limits of this guard: the revision counts only the
   server's own writes, so two outside writers between two server writes cannot be told apart,
   and an edit that changes an element without raising its version is still taken as an edit
   when the version equals the one last seen.
3. **The remedy is discipline**: edit the file surgically from a copy you just read (a full
   rewrite from memory is the risky case), keep `pairsketchRevision` as it is, work in small
   batches, delete with `isDeleted`, and run `pairsketch lint` after each batch. The bundled
   [skill](#agent-skill) says exactly this.

Showing a board never rewrites it: opening a board, or leaving the page open, causes no write.
Only a real edit by the human does.

## Command line

Exit codes: `0` ok, `1` a diagnostic or a refusal, `2` usage error.

```text
pairsketch serve --dir <dir> [--host <host>] [--port <port>] [--allowed-origin <origin>]...
                 [--no-token | --token-file <file>] [--poll-interval <ms>] [--no-watch] [--locked]
pairsketch new   <slug> --dir <dir> [--title <title>]
pairsketch add   <slug> --dir <dir> rect|ellipse|diamond [--id <id>] [--x N] [--y N]
                 [--width N] [--height N] [--label <text>]
pairsketch add   <slug> --dir <dir> text --text <text> [--id <id>] [--x N] [--y N]
pairsketch add   <slug> --dir <dir> arrow --from <id> --to <id> [--id <id>]
pairsketch lint  <file-or-directory>... [--fix | --check]
pairsketch export --flat <file> [--out <file>] [--title <text>] [--desc <text>]
pairsketch export --frames <file> --out <json-file>
```

- `serve`: `--dir` is required (there is no default). Changes made to the files by other
  programs are detected by a file watcher plus a polling safety net (`--poll-interval`, 1000 ms by
  default); `--no-watch` keeps only the polling, for network shares and similar. `--locked`
  starts the browser in read-only mode (a toggle in the interface unlocks it).
- `add`: new ids are readable, the new element's order key follows the last one, a label is bound
  to its shape on both sides, and an arrow is bound to both ends. Text widths use the generation
  factors (0.72 per upper-case character, 0.64 otherwise, times the font size).
- `lint`: reports and exits 0 (a path that cannot be read exits 1); `--check` exits 1 if and only if some diagnostic is an `error`
  (warnings are printed); `--fix` repairs the order-key rules (`index/*`) only, atomically, and
  changes nothing when there is nothing to repair. A directory argument lints its `.excalidraw`
  files.

## Export

`pairsketch export --flat <file>` writes a flat SVG of a scene: the figure of a board, for a
document or a web page. The SVG goes to standard output, or atomically to `--out <file>`
(an existing file keeps its content when the export fails). Every warning is one line on
standard error, prefixed `pairsketch: export:`, and never changes the exit code. Two exports of the
same scene give the same bytes.

`pairsketch export --frames <file> --out <json-file>` writes the history of a board kept in
git as a list of frames, one per readable version, without author, date, message or hash, and without the edit time (`updated`), link or custom data of an element.

The same exporter is a pure function, `exportFlat(scene, { title?, desc? })`, returning
`{ svg, warnings }`, available as `@jbr589/pairsketch/export`.

What the SVG is:

- The root is `<svg xmlns viewBox width height role="img">` sized on the elements plus a margin
  of 16, with a `<title>` (the `--title` option, else the name of the board, else `Untitled board`),
  a `<desc>` right after it when `--desc` gives a text (and none otherwise), and a single `<g>`
  that holds the attributes shared by every element. Geometry is written in whole numbers, and
  a coordinate or a size beyond 2^50 is cut to that limit, so a degenerate scene still gives a
  finite figure.
- It carries no `style`, `class`, `id`, script, image or `foreignObject`. Colours are theme
  variables (`--text`, `--muted`, `--accent`, `--surface`, `--bg`, `--font-sans`, `--font-mono`),
  so the page that embeds the figure decides how it looks.
- Rectangles, ellipses, diamonds, lines, arrows (with a triangular head) and texts are exported
  (one `<text>` per line). Deleted elements are skipped silently. Other elements (free
  drawing, images, frames, embeds) are left out with one warning each, and so are the colours
  and styles outside the tables below.

The export is **lossy by design, and says so**: the meaning of the hues (green for good, red for
bad) is lost, because the figure only has a few tones.

| Excalidraw colour | As a stroke or a text | As a background |
| --- | --- | --- |
| ink (`#1e1e1e`, `#343a40`, `#495057`) | `--text` | `--surface` |
| greys (`#868e96`, `#adb5bd`, `#ced4da`) | `--muted` | `--surface` |
| light greys and pastels (very light colours) | `--muted` (a very light stroke would vanish) | `--surface` |
| saturated colours (red, pink, purple, blue, teal, green, yellow, orange) | `--accent` | `--surface` |
| `#ffffff` | `--bg` | `--bg` |
| `transparent` | none | none |

A colour outside the table warns once (`color/unknown`) and falls back on the ink (stroke, text)
or on no fill (background); an unknown stroke style, text alignment or arrowhead warns and falls
back the same way. Also lost: rotation, hand-drawn roughness, hatching and cross-hatching
(a filled shape is flat), and element links.

## Agent skill

[`skill/SKILL.md`](skill/SKILL.md) teaches an agent the rules above in a few paragraphs: re-read
before editing, edit surgically, never touch `version` or `pairsketchRevision`, delete with
`isDeleted`, arrows in deltas, bindings on both sides, text widths, `pairsketch add` to create and
`pairsketch lint` after each batch. It is written without reference to any particular agent
harness. [`skill/AGENTS.snippet.md`](skill/AGENTS.snippet.md) is a shorter version to paste into
an `AGENTS.md`.

## Examples

[`examples/`](examples/) holds four small boards, built with `pairsketch add` and touched up by
hand: a web application architecture, a code review flow, a task board, and a text-free picture
of a human and an agent sharing a file (the visual of the project). They pass
`pairsketch lint --check`, and so does your own `boards/` directory in CI:

```sh
npx @jbr589/pairsketch lint --check boards/
```

## Limits (version 0.1)

- No images: the image tool, paste and drop are disabled, and the server never sends embedded
  `files` to the browser (it keeps them untouched in the file).
- Text falls back to a system font in two cases: the "Normal" family (Liberation Sans) is not bundled, and
  neither is any font for Chinese, Japanese and Korean, which the bundled fonts do not cover.
- Only Linux is tested. The code avoids platform-specific calls, but nothing is claimed for
  macOS or Windows yet.
- A board is a flat file in a flat directory; there is no folder tree and no user accounts.
- The end-to-end tests (`npm run test:e2e`, in a real browser) are not run by the CI pipeline: run
  them locally before a release.
- Not a collaboration server: it is meant for one human working with an agent on one machine.

## Language and contributions

Everything in this repository is in English: the code, the comments, the documentation, the
commit messages and the issues.

This is a mirror repository: contributions are reviewed and ported by hand. Issues and pull
requests are welcome; an accepted change is applied to the development repository and shows up
here with the next release.

## Licence

The code is released under the Apache License 2.0. The precompiled browser application bundles
third-party code, mostly under the MIT licence (Excalidraw, React and their dependencies), and
fonts; their notices ship with the package in `dist/app/THIRD_PARTY_LICENSES.md`.

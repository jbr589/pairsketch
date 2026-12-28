# pairsketch

A shared [Excalidraw](https://github.com/excalidraw/excalidraw) canvas between a human in the
browser and an agent that edits a plain file.

pairsketch is an independent project, for Excalidraw, not affiliated with it.

The drawing is one `.excalidraw` file per board in a directory you choose. A small local server
shows it in the browser and writes the human's edits back to the same file. An agent (or you, in
a text editor) edits the file; the browser follows within a second. No plugin and no protocol to
learn: the file is the canvas, and an agent draws in the file. The images of a board are ordinary
image files in a folder beside it. An optional [MCP server](#a-second-way-in-mcp) is a second way in:
for an agent that has no file tools, and for any agent to see the board as a picture.

![A whale under a full moon, a lighthouse on its back, drawn shape by shape on a pairsketch board while the caption names each step](docs/demo.gif)

*An agent (GPT-6.3 Astra) composed this drawing beforehand, checking its own previews. Here its
steps are replayed into the board file, and the open page follows. Two touch-ups since: the title
is translated, and the waves stop at the edge of the picture.*

## Install

Requires Node 22 or later. Add pairsketch to a project, or install it for your user:

```sh
npm install --save-dev @jbr589/pairsketch
npm install --global @jbr589/pairsketch
```

Nothing has to be cloned or built: the package carries the compiled browser application. To try
it without installing anything, `npx` downloads and runs it, as in the next section. The pure
scene and export functions are importable too (`@jbr589/pairsketch/scene`,
`@jbr589/pairsketch/export`). So is the server of `serve` (`@jbr589/pairsketch/server`): once
started, it opens a port, and reads, writes and watches the board files.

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
canvas, and the agent draws through a protocol. pairsketch goes the other way:

1. **The versioned file is the canvas.** The agent needs only its ordinary file tools, in any
   agent harness. A board is a diff in your repository, reviewed like any other file.
2. **Human and agent edit at the same time.** The server merges at write time and bumps the
   version of any element the agent changed by hand, so a hand edit is never silently ignored.
3. **Lint is a CI gate.** `pairsketch lint --check` fails on the mistakes that break rendering
   (missing or duplicate order keys, arrows with absolute points, one-sided bindings, unsafe
   links), so a bad board never reaches the main branch.

| Project | Licence | Approach |
|---|---|---|
| pairsketch (this project) | Apache-2.0 | File-first: the agent edits the scene file; a local server syncs it with the browser; an optional MCP server shows the board, and draws in the same file |
| [yctimlin/mcp_excalidraw](https://github.com/yctimlin/mcp_excalidraw) | MIT | MCP server between the agent and the canvas; also a Claude Code skill, WebSocket sync and headless rendering |
| [excalidraw/excalidraw-mcp](https://github.com/excalidraw/excalidraw-mcp) | MIT (`package.json`) | MCP app that shows an Excalidraw drawing as a widget in the chat; the repository is published by the `excalidraw` organization |

The two other projects are good at what they set out to do; pairsketch simply takes the other side
of the same problem: the file is the canvas, for its MCP server too, which draws in that file and
keeps nothing of its own. The facts about the other two were checked on 2026-12-27 and may have
changed since.

## A second way in (MCP)

The file is the canvas, and an agent with file tools needs nothing else to draw. `pairsketch mcp` is an
[MCP](https://modelcontextprotocol.io) server over stdio, a second way in, for two cases:

- **To see a board.** An agent that edits the file does not see the result: a text that runs out of its
  box, or an arrow across a shape, goes unnoticed. The server gives it a picture.
- **An agent without file tools.** The server reads the board for it, and draws in the same file.

```sh
pairsketch mcp --dir ./boards
```

The agent's harness starts this command itself. In Claude Code, for you alone, in the project where you
run this command:

```sh
claude mcp add pairsketch -- npx -y @jbr589/pairsketch mcp --dir "$PWD/boards"
```

or for everyone who works on the project, in an `.mcp.json` at its root (put an absolute path when
Claude Code is not started from there):

```json
{
  "mcpServers": {
    "pairsketch": {
      "command": "npx",
      "args": ["-y", "@jbr589/pairsketch", "mcp", "--dir", "./boards"]
    }
  }
}
```

It has seven tools. None takes a path: the directory is the one of the command. Three only read:

- `list_boards`: the boards of the directory, with their titles.
- `read_board` (`slug`, `after`): the title of a board and its live elements, from the bottom of the
  stack to the top. An answer has 40,000 characters at most, and says how to ask for the next one.
- `view_board` (`slug`, `around`): a PNG picture of the board, drawn by Excalidraw itself, in the light
  theme. It shows the whole board, or what is around the elements whose ids are in `around`; its
  longest side is 1568 pixels at most. The text beside it says how to turn a pixel into a position,
  and names the images whose picture is not there yet. It shows the file as it is at that moment, and
  changes nothing on the page.

Four write in the file of a board, with `pairsketch serve` running or not:

- `create_board` (`slug`, `title`): a new, empty board. It never replaces one that exists.
- `add_elements` (`slug`, `elements`): draws rectangles, ellipses, diamonds, texts and arrows between
  two elements, as `pairsketch add` does, with a colour for the line and one for the inside.
- `change_elements` (`slug`, `changes`): the position, the size, the text, the label or the colours of
  elements. The label and the arrows of a shape follow it, and a shape stays large enough for its
  label. An arrow that cannot follow stays as it is, and the answer names it.
- `erase_elements` (`slug`, `ids`): erases elements, each with its label. The arrows that ended there
  stay, no longer bound, and so does what was in an erased frame.

A call of `add_elements`, `change_elements` or `erase_elements` takes 1 to 100 items and does all of
them, or none: when one is refused, the answer names it and nothing is written. The answer also says
what `pairsketch lint` finds on the elements that were touched. These tools add no image and draw no
frame and no free line: that is for [`pairsketch add ... image`](#command-line), the file, or the human.

All but `view_board` need nothing else. **`view_board` sees a board only while it is open in
a browser**: `pairsketch serve` must run on the same directory, and the open tab makes the picture.
There is no hidden browser. When it cannot see, the tool says why and what to do. A browser puts to
sleep a tab that is not in front, so bring it to the front when it does not answer.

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
- **A Unix socket for `pairsketch mcp`.** `serve` also listens on a Unix socket, one per directory, which
  `pairsketch mcp` uses to ask for a picture. It is in `/run/user/<uid>/pairsketch/`, or in
  `/tmp/pairsketch-<uid>/` on a system without that first folder. Both sides use the folder only when
  it is a real directory, owned by you, with the mode `0700`: another user cannot reach the socket, and
  neither can a web page. So it needs no token, and the token is written nowhere on the disk. Any
  program that runs as you can use it, to get a picture of a board that is open; it could read the
  files anyway. When the socket cannot be opened, or when another `serve` has it for the same
  directory, `serve` says so in one WARN line and goes on; it takes the socket once it can.
- **The picture made by the page.** `POST /api/views/<id>` is how the tab gives the picture that
  `view_board` asked for, behind the same checks as the rest of `/api/*` (`Host`, `Origin`, token). The
  id is random and good for one answer within 15 seconds: any other gets `404`. Only the bytes of a
  whole PNG are taken. The picture goes to the agent and is not written to the disk.
- **Remote use.** Use an SSH tunnel and allow its origin explicitly:

  ```sh
  ssh -L 9000:127.0.0.1:4747 <remote-machine>
  npx @jbr589/pairsketch serve --dir ./boards --allowed-origin http://127.0.0.1:9000
  ```

  (run `serve` on the remote machine; open `http://127.0.0.1:9000/` locally). `--allowed-origin`
  is repeatable, accepts only plain `http(s)` origins, and never accepts `*`.
- **Files.** Board names are slugs (`a-z`, `0-9`, `-`); the directory is flat, with one folder of
  images beside a board that has some; symbolic links are
  refused for reading and writing; writes are atomic (temporary file, then rename). The writers of
  pairsketch [take turns](#not-a-crdt) with a hidden file beside the board.
- **Images.** `/api/boards/<slug>/images/<name>` reads and stores the pictures, behind the same
  checks as the rest of `/api/*` (`Host`, `Origin` for a write, token), made before the disk is
  touched. A name follows [one strict rule](#images), so it cannot leave the folder; neither the
  folder nor a file in it is reached through a symbolic link. The type comes from the bytes, never
  from the name or from what the sender says: only PNG, JPEG, WebP and GIF are stored or served,
  never SVG, which can carry scripts. A stored picture is never replaced by another. A picture
  that the human adds is drawn again by the browser first, so what else the file carried (the
  place where a photograph was taken, a scene inside a PNG) does not reach the disk; a piece of
  drawing pasted with its images, and `pairsketch add ... image`, keep the bytes as they are. The
  page never fetches an image from another site: an image address in a paste is left out.
- **Hostile content.** A scene written by an agent under prompt injection is data: links with
  `javascript:`, `data:` or `vbscript:` schemes (even disguised with control, white-space or
  zero-width characters) are a lint error, and the server only lets `http`, `https` and `mailto`
  links (or scheme-less ones) reach a browser or the file from a browser; any other link is
  cleared, with a WARN line. `iframe` elements are not supported at all, whatever their content:
  each live one is a lint error (`element/unsafe-frame`), the server drops it from every update it
  receives and never sends one to a browser, and the browser application drops it from every scene
  it receives and from every paste, and never sends one (a drop never adds one). An `iframe` an
  agent wrote straight into the file stays there, untouched, until its author removes it, but no
  browser ever receives it. Embedded content is refused, and the page is served with a strict
  content security policy (no external host, no `eval`).
- **An agent that reads a board.** What is written on a board is content that somebody drew. The MCP
  server tells the agent so, gives no link that a browser may not follow, and only counts `iframe`
  elements. That is advice to the agent, not a barrier. The tools that draw write only in the boards of
  the directory given to the command, and set no link; an MCP client is told which of them change or
  erase what is there, so that it can ask you first.
- **Limits.** WebSocket frames are capped at 4 MiB, a picture at 4 MiB, the picture of a board made by
  the page at 3 MiB, and any other request body at 16 KiB (1 MiB on the Unix socket).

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

**The writers of pairsketch take turns.** `serve`, `mcp`, `add` and `lint --fix` each hold a lock,
`.<slug>.excalidraw.lock` beside the board, from the reading of the file to its writing: several calls
at once, or an edit of the human on another element meanwhile, are all kept. A lock that a killed
process left is removed by the next writer after 5 seconds. A writer whose turn has not come after 15
seconds gives up: a tool refuses, `add` and `lint --fix` exit with 1, and `serve` keeps the edit of the
human, says so on the page, and tries again. A program that edits the file by itself takes no turn: for
it, the remedy above stays.

Showing a board never rewrites it: opening a board, leaving the page open, or looking at it with
`view_board`, causes no write. Two things do: a real edit by the human, and a stale copy, written by
another program while the board is open, that leaves out an image the board still shows. The server
then writes the image back at once, because `pairsketch prune` relies on the file to know which
pictures are used.

## Images

Paste a screenshot on a board, drop a file on it, or use the image tool. The picture becomes a
real file, which an agent opens like any other, and the drawing only holds its name:

```text
boards/release-plan.excalidraw          the drawing: "fileId": "login-screen.png"
boards/release-plan.images/             its images
boards/release-plan.images/login-screen.png
```

**The rule.** The images of `<slug>.excalidraw` are in `<slug>.images/`, and the `fileId` of an
`image` element **is** the name of its file there, extension included. A name is 1 to 100 letters,
digits, `-` or `_`, the first one a letter or a digit, then `.png`, `.jpg`, `.jpeg`, `.webp` or
`.gif` in lower case. The extension says what the bytes are. There is no other table to keep.

- **A file never changes under its name.** An open page keeps the picture it has for a name, so a
  changed picture takes a new name.
- **On the page**, a picture file is drawn again, at most 1440 px wide or high, and its name comes
  from its bytes: the same picture added twice makes one file. A GIF file becomes a still PNG,
  without its animation. Picture files are added one at a time; a pasted piece of drawing can bring
  several images at once, with their bytes unchanged.
- **While a picture is on its way**, the page says "1 image not saved yet"; the image goes to the
  drawing once its file is there, also after a cut connection. When the drawing cannot be written
  for a moment, the page says why, and what you did is kept and written once it can be. Do not
  close, reload or leave the board before that.
- **An image whose file is not there yet**, or is still being copied, shows as an empty frame, then
  as the picture a few seconds after the file is whole.
- **A board that comes from Excalidraw** with its images inside, in `files`, is shown with them
  (but not its SVG images), and `files` is left as it is.
- **Renaming a board means renaming its folder too**: `plan.excalidraw` and `plan.images/` go
  together, and so do a copy or a move.
- **A picture that nothing uses any more is kept**, so that an undo finds it. `pairsketch lint`
  reports it and `pairsketch prune` removes it when you ask; after that, an undo in an open tab
  no longer brings the image back.

Three commands go with them: [`add <slug> image`](#command-line) puts an image on a board, `prune`
removes the files that nothing uses, and `export --full` makes one file that opens in Excalidraw
with its images.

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
pairsketch add   <slug> --dir <dir> image --file <path> [--id <id>] [--x N] [--y N]
                 [--width N] [--height N]
pairsketch lint  <file-or-directory>... [--fix | --check]
pairsketch prune <slug> --dir <dir> [--dry-run]
pairsketch export --flat <file> [--out <file>] [--title <text>] [--desc <text>]
pairsketch export --frames <file> --out <json-file>
pairsketch export --full <file> [--out <file>]
pairsketch mcp   --dir <dir>
```

- `serve`: `--dir` is required (there is no default). Changes made to the files by other
  programs are detected by a file watcher plus a polling safety net (`--poll-interval`, 1000 ms by
  default); `--no-watch` keeps only the polling, for network shares and similar. `--locked`
  starts the browser in read-only mode (a toggle in the interface unlocks it).
- `add`: new ids are readable, the new element's order key follows the last one, a label is bound
  to its shape on both sides, and an arrow is bound to both ends. The width of a text is estimated
  from its widest line: each character counts 0.72 times the font size when the whole text has no
  lower-case letter, 0.64 otherwise, and a character from U+2E80 up (East Asian scripts, most emoji)
  counts one font size.
- `add ... image`: copies the picture to `<slug>.images/`, bytes unchanged, then adds the element.
  The name comes from the source file; when other bytes have it, it gets a suffix (`shot-2.png`),
  and the same bytes are reused. Without a size, the image has the one of the picture, its longest
  side brought down to 600; with one of `--width` and `--height`, the ratio is kept. Another type
  than PNG, JPEG, WebP or GIF, or more than 4 MiB, is refused.
- `lint`: reports and exits 0 (a path that cannot be read exits 1); `--check` exits 1 if and only
  if some diagnostic is an `error` (warnings are printed); `--fix` repairs the order-key rules
  (`index/*`) only, atomically, and changes nothing when there is nothing to repair. A directory
  argument lints its `.excalidraw` files. On images: `image/missing` (no `fileId`, or no picture)
  and `image/unusable` (a link, too large, cut, or bytes that are not what the extension says) are
  errors; `image/unused` (a file that no live element uses) and `image/not-shown` (a picture
  inside the drawing that the page does not show, such as an SVG) are warnings.
- `prune`: removes the files of `<slug>.images/` that no live element uses, and names each one;
  `--dry-run` only names them. A file changed in the last 10 minutes is kept, because its element
  may not be written yet; a link, or a file whose name is outside the rule, is never touched.
  Nothing is removed when the board cannot be read, or has invalid elements or duplicate ids.
- `mcp`: an [MCP server](#a-second-way-in-mcp) over stdio, started by the agent's harness.
  `--dir` is required. Its log goes to standard error, and it ends when its input is closed.

## Export

`pairsketch export --flat <file>` writes a flat SVG of a scene: the figure of a board, for a
document or a web page. The SVG goes to standard output, or atomically to `--out <file>`
(an existing file keeps its content when the export fails). Every warning is one line on
standard error, prefixed `pairsketch: export:`, and never changes the exit code. Two exports of the
same scene give the same bytes.

`pairsketch export --frames <file> --out <json-file>` writes the history of a board kept in
git as a list of frames, one per readable version that changes an exported element, without author, date, message or hash, and without the edit time (`updated`), link or custom data of an element.

`pairsketch export --full <file>` writes a complete copy of the drawing, with the pictures its
live images use inside, in `files`: one file, to send or to open in Excalidraw. It goes to
standard output, or to `--out <file>`, which cannot be the source. When an image has no usable
picture, or the board has invalid elements or duplicate ids, the reason is on standard error, the
exit code is 1 and nothing is written. pairsketch itself opens a board of up to 32 MiB: a larger
copy is written with a warning.

The flat exporter is a pure function, `exportFlat(scene, { title?, desc? })`, returning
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
`pairsketch lint` after each batch, then a look with `view_board` when the agent has it. It also says
when the MCP tools that draw are useful. It is written without reference to any particular agent
harness.
[`skill/AGENTS.snippet.md`](skill/AGENTS.snippet.md) is a shorter version to paste into an
`AGENTS.md`.

## Examples

[`examples/`](examples/) holds four small boards, built with `pairsketch add` and touched up by
hand: a web application architecture, a code review flow, a task board, and a text-free picture
of a human and an agent sharing a file (the visual of the project). They pass
`pairsketch lint --check`, and so does your own `boards/` directory in CI:

```sh
npx @jbr589/pairsketch lint --check boards/
```

## Limits (version 0.2)

- Images are PNG, JPEG, WebP or GIF, of 4 MiB at most; no SVG. `export --flat`, `export --frames`
  and the replay page leave them out.
- An agent sees a board (`view_board`) only while it is open in a browser. The MCP tools add no image.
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

# Changelog

All notable changes to this project are documented in this file. The format follows
Keep a Changelog, and the project follows Semantic Versioning.

## [0.2.0] - 2026-12-28

### Added

- Images on a board: paste one, drop it or use the image tool. Each is a file in `<slug>.images/`,
  and the `fileId` of its `image` element is the name of that file.
- Images are PNG, JPEG, WebP or GIF, of 4 MiB at most; SVG is refused. The page draws a picture
  file again, at most 1440 px wide or high; a GIF file becomes a still PNG.
- Picture files are added one at a time. A pasted piece of drawing can bring several images at
  once, with their bytes unchanged.
- An image address in a pasted piece of web page is left out, and its text is pasted.
- The page says how many images are not saved yet, and why a picture was not added.
- `pairsketch add <slug> --dir <dir> image --file <path>` puts an image on a board.
- `pairsketch prune <slug> --dir <dir> [--dry-run]` removes the image files that no live element
  uses; one changed in the last 10 minutes is kept.
- `pairsketch export --full <file> [--out <file>]` writes a copy of a drawing with its images
  inside, to open in Excalidraw.
- `lint` rules: `image/missing` and `image/unusable` (errors), `image/unused` and
  `image/not-shown` (warnings).
- Server routes `GET` and `POST /api/boards/<slug>/images/<name>`, behind the same checks as the
  rest of `/api/*`.
- `pairsketch mcp --dir <dir>`, an MCP server over stdio. `list_boards`, `read_board` and
  `view_board` read; `create_board`, `add_elements`, `change_elements` and `erase_elements` draw.
- `view_board` returns a PNG made by the browser tab where the board is open: it needs
  `pairsketch serve` on the same directory, and that tab.
- `serve` also listens on a Unix socket, for `pairsketch mcp`, in `/run/user/<uid>/pairsketch/`
  or else `/tmp/pairsketch-<uid>/`; the tab gives its picture to `POST /api/views/<id>`.
- `createServer` (`@jbr589/pairsketch/server`) takes a `socketPath` option.
- `@jbr589/pairsketch/scene` also exports `isAllowedLink`, `placeByOrder`, `MAX_IMAGE_BYTES`,
  `decodeDataUrl`, `embeddedFile`, `extensionOfType`, `imageNameOf`, `imageProblem`,
  `imageTypeOfName`, `inspectImage`, `isImageName`, `liveImages` and `usedImages`.
- The replay page (in the repository, not in the package): translations in `labels.json`, picked
  from `?lang=` then the browser; a link back to a page of the same origin; a dark mode; and a
  sentence in English and French for a browser without JavaScript.

### Changed

- To upgrade, restart a running `pairsketch serve`: one of 0.1.1 takes no turn with the other
  writers (see below) and does not answer `pairsketch mcp`. Then reload every tab already open on
  it: until you do, a tab keeps the page of 0.1.1, whether it reconnects by itself or you open the
  new address in it.
- `lint --check` can now fail on a board that passed: an `image` element without a usable picture
  is an error.
- The server sends a browser only `http`, `https` and `mailto` links, and links without a scheme.
  It clears any other, such as `file:`, with a `WARN` line, also in an edit that comes from a
  browser.
- PNG, JPEG, WebP and GIF pictures held inside a drawing, in `files`, are now shown.
- `serve`, `mcp`, `add` and `lint --fix` take turns on a board, with a lock file beside it,
  `.<slug>.excalidraw.lock`. `add` and `lint --fix` exit 1 when no turn comes within 15 seconds.
- The skill and the `AGENTS.md` snippet cover images and the MCP tools, and ask the agent to look
  at the board after each batch when it has `view_board`.
- The replay page hides the menu and help buttons of the editor, and its editor follows the
  language of the page.
- New runtime dependencies: `@modelcontextprotocol/server` and `zod`. For development:
  `@modelcontextprotocol/client`.
- The browser application is built with a corrected `nanoid` (3.3.20).
- The README demo is a new animation: a drawing of a whale, replayed into a board file.

### Fixed

- An edit made in the browser while the board file is away, cannot be used or cannot be written is
  kept and written later.
- A page that connects while the board file is away, or is not a scene, asks for it again.
- Edits that had not reached the file when the connection was cut are no longer dropped when the
  page reconnects.
- A change of the stacking order made in the browser, such as "Send to back" or "Bring to front",
  is kept in the file: before, the server undid it.
- A shape drawn while the board changes is drawn to its end, and an arrow drawn then stays bound
  to the shape it starts from.
- The page is told the order keys that the server repaired in its own edit.
- A repair of order keys by the server no longer wins over an edit of the human made at the same
  time.

### Removed

- `scripts/demo-record.mjs` and `scripts/demo-encode.mjs`, which made the former demo.

## [0.1.1] - 2026-12-09

### Changed

- The README demo is a new, honest recording: the user side is scripted in the browser (real
  gestures, real time); the agent side is two real agent sessions, one that reads the request in
  the board file, erases it and draws inside the user's rectangle, then one that answers the
  user's note ("make the roof a triangle") by redrawing the roof. Agent time is sped up 2× and
  labelled as such on screen and under the image.
- `scripts/demo-record.mjs` records the user side, round by round, and waits for each agent
  session; `scripts/demo-encode.mjs` builds the video and the GIF with a speed badge per segment.

### Removed

- `scripts/demo-gif.mjs` and its `gifenc` development dependency: the previous demo replayed
  scripted edits.

## [0.1.0] - 2026-12-09

### Added

- `pairsketch serve`: a local server that shows a directory of Excalidraw scene files in the
  browser, syncs both ways, and guards the port (loopback only, `Host` and `Origin` checks,
  token by default).
- `pairsketch new`, `pairsketch add`, `pairsketch lint` (`--check`, `--fix`).
- `@jbr589/pairsketch/scene`: the pure scene core (canonical serialization, validation, merge,
  lint, order-key repair).
- Agent skill (`skill/SKILL.md`) and an `AGENTS.md` snippet.
- Three example boards in `examples/`.
- `pairsketch export --flat`: a deterministic flat SVG of a scene (theme variables, no script, no
  style, a `<title>`, `role="img"`), with a closed colour table and one warning per element or
  value it cannot export; `@jbr589/pairsketch/export` exposes the pure `exportFlat`.
- `examples/human-and-agent.excalidraw`: a text-free picture of a human and an agent sharing a file.
- Replay page (`npm run build:replay` → `dist/replay/`): a static, view-only player for the frames
  of a board, with optional `labels.json`; `pairsketch export --frames <file> --out <json>` writes
  those frames from a scene file's git history (no author, date, message or hash).
- `pairsketch export --flat --desc <text>`: writes a `<desc>` after the `<title>`; without the option
  there is none.
- A `NOTICE` file, and the copyright line and full licence text of every embedded font in the
  `THIRD_PARTY_LICENSES.md` of both builds.

### Changed

- The access token read from the address is kept in the tab's session storage: a reload keeps the
  connection, a new tab needs the printed URL, and a token the server refuses is discarded. The
  page root now carries `data-auth` (`ok`, `missing` or `rejected`) on every view.
- The public collaboration configuration of the editor (a Firebase key) is removed from both
  browser builds.
- The `Liberation Sans` font is no longer embedded: the version shipped with Excalidraw is under
  the GNU General Public License version 2, so "Normal" text falls back to a system font.
- The package is public: `@jbr589/pairsketch` 0.1.0 declares its repository and ships the
  declarations (`types/`) built by `prepack`.

### Fixed

- `pairsketch lint` no longer throws a `RangeError` on an arrow or a line of a few hundred
  thousand points.
- `pairsketch export --flat` writes finite numbers for a degenerate scene (a coordinate or a size
  beyond 2^50 is cut), never `Infinity` or `NaN`.

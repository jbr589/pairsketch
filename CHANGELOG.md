# Changelog

All notable changes to this project are documented in this file. The format follows
Keep a Changelog, and the project follows Semantic Versioning.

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

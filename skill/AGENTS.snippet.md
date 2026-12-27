## Shared drawing boards (pairsketch)

Boards are Excalidraw files in `boards/<slug>.excalidraw`, shown live in the browser by
`pairsketch serve --dir ./boards`. The file is the canvas: edit it directly.

- Re-read the file right before editing it; edit surgically (never regenerate ids, never
  rewrite the whole file, never reorder `elements`).
- Do not touch `version` or `versionNonce` (the server bumps them). Keep
  `appState["pairsketchRevision"]` exactly as read: do not remove, invent or increment it.
- Delete by setting `"isDeleted": true` on the element: that is the way to delete. A removal
  by omission from a stale copy is ignored (the server logs a warning), and a board the server
  has not written yet has no revision, so its copies always count as stale. A full rewrite
  from an old copy never overwrites newer human edits either: edit surgically.
- Arrow `points` are deltas starting at `[0, 0]`. Bind both sides (`containerId` and the
  container's `boundElements`, `startBinding`/`endBinding` and the target's `boundElements`)
  or neither.
- Text is about 0.72 x `fontSize` px per upper-case character, 0.64 x per other character:
  size the shape to its label.
- An image is a file: the `fileId` of an `image` element is the name of its file in
  `boards/<slug>.images/`; open that file to see it. Add one with `pairsketch add <slug> --dir
  boards image --file <path>` (PNG, JPEG, WebP or GIF, 4 MiB at most). A changed picture takes a
  new file name, never the same one. `pairsketch lint` reports an image without its picture.
- Create shapes with `pairsketch add <slug> --dir boards rect|ellipse|diamond|text|arrow ...`
  and run `pairsketch lint --check boards` after every batch.
- If you have the `view_board` tool (MCP server `pairsketch mcp`), look at the board with it after
  every batch, correct what is wrong, and look again. The tools of the same server that draw
  (`create_board`, `add_elements`, `change_elements`, `erase_elements`) write in the same file, with
  these rules followed for you: use them when you cannot edit files, or to move a shape with its
  label and its arrows. They add no image. Re-read the file after them.

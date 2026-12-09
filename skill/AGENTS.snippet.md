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
  size the shape to its label. No images.
- Create shapes with `pairsketch add <slug> --dir boards rect|ellipse|diamond|text|arrow ...`
  and run `pairsketch lint --check boards` after every batch.

---
name: pairsketch
description: Draw and edit shared Excalidraw boards by editing the scene file directly. Use when asked to sketch, diagram, move, relabel or remove shapes on a pairsketch board (a `.excalidraw` file served by `pairsketch serve`) while a human watches and edits the same canvas in the browser.
---

# pairsketch: edit the scene file, the browser follows

A pairsketch board is one plain file, `<dir>/<slug>.excalidraw` (Excalidraw JSON). A local
server shows it in the browser and merges the human's edits into the same file. **The file is
the canvas**: you need no special tool, only a way to read and write files, plus the
`pairsketch` command for creating things and checking your work.

## The rules

1. **Re-read the file right before you edit it.** The human may have changed it a second ago.
   Never edit from a copy you read earlier in the conversation.
2. **Edit surgically.** Change only the elements you mean to change. Never regenerate ids,
   never rewrite the whole file from memory, never reorder the `elements` array.
3. **Do not manage `version` or `versionNonce`.** The server bumps them for any element whose
   content you changed. (`pairsketch add` and `pairsketch lint --fix` do it for you too.)
4. **Keep `appState["pairsketchRevision"]` exactly as you read it.** Do not remove it, invent it
   or increment it. It is how the server knows which copy of the file you started from.
5. **Delete with `isDeleted: true`, never by omission.** To remove an element, set
   `"isDeleted": true` on it and keep it in the array. That always works. Removing an element
   by leaving it out of the file is ignored whenever your copy is not known to be current (and
   a board the server has not written yet has no `pairsketchRevision`, so every copy of it
   counts as stale); the server logs a warning and keeps the element. Re-reading and redoing
   the omission does not help then: use `isDeleted`. Likewise, a full rewrite from an old copy
   never overwrites what the human changed since (the server keeps its newer version of each
   element); edit the elements you mean to change instead.
6. **Arrows use deltas.** `points` start at `[0, 0]` and every other point is relative to the
   arrow's `x` and `y`. `width` and `height` are the size of that box of points.
7. **Bindings go on both sides, or on neither.** A label is a `text` element with
   `containerId` set to its shape, and the shape lists it in `boundElements` as
   `{ "id": "<text id>", "type": "text" }`. An arrow bound to a shape has `startBinding` or
   `endBinding` with the shape's `elementId`, and the shape lists the arrow in
   `boundElements` as `{ "id": "<arrow id>", "type": "arrow" }`.
8. **Size text for its font.** A text is about 0.72 x `fontSize` pixels wide per upper-case
   character and 0.64 x `fontSize` per other character. A shape holding a label must be wider
   than the label.
9. **No images.** Do not add `image` elements or touch `files`.
10. **Create with the CLI, check with the linter.** Use `pairsketch add` to create shapes (it
    follows all the rules above) and run `pairsketch lint` after every batch of edits.

## Commands

```sh
pairsketch new <slug> --dir ./boards --title "Release plan"       # empty board

pairsketch add <slug> --dir ./boards rect --id box-api --x 0 --y 0 --label "API"
pairsketch add <slug> --dir ./boards ellipse --id box-cache --x 300 --y 0 --label "Cache"
pairsketch add <slug> --dir ./boards diamond --id check-ok --label "Healthy?"
pairsketch add <slug> --dir ./boards text --id note-1 --text "Draft" --x 0 --y 120
pairsketch add <slug> --dir ./boards arrow --id arrow-api-cache --from box-api --to box-cache

pairsketch lint ./boards                 # report (exits 0; 1 if a path cannot be read)
pairsketch lint --check ./boards         # exit 1 if any error
pairsketch lint --fix ./boards/plan.excalidraw   # repair the index rules only
```

Exit codes: 0 ok, 1 a diagnostic or a refusal (unknown slug or id, existing id), 2 usage.
Use readable ids (`box-api`, `arrow-api-db`): you will refer to them again.

## Example: a surgical edit

Rename the label of `box-api` and mark `box-old` as deleted. Re-read the file, then change
only these fields and leave everything else, including `appState`, untouched:

```json
{ "id": "box-api-label", "type": "text", "text": "API gateway", "originalText": "API gateway" }
```

```json
{ "id": "box-old", "type": "rectangle", "isDeleted": true }
```

(Shown without the other fields of each element; keep them all in the file.) Then:

```sh
pairsketch lint --check ./boards
```

Widen the shape if the new label is longer than the old one (rule 8).

## What lint tells you

`error` rules fail `--check`: `index/*` (order keys: missing, malformed, duplicate, unsorted;
`--fix` repairs them), `geometry/*` (arrow points), `binding/*` (one-sided or dangling
bindings), `element/invalid`, `element/duplicate-id`, `element/unsafe-frame` (any `iframe`
element: they are not supported, and the server and the browser application drop them),
`link/unsafe-scheme`,
`scene/unparseable`. `warn` rules are printed only: `text/width-underflow`,
`element/unknown-type`, `scene/*` (unknown key, bad field, embedded files, size).

## Limits to keep in mind

- The server is not a CRDT. If you and the human edit the *same* element between two writes,
  the higher version wins and the other edit is lost. Edits to different elements never
  conflict. Prefer small batches.
- Two outside writers between two server writes cannot be told apart.
- The server only shows what is on disk. A file that is not valid JSON is not shown until it
  is valid again (write whole files atomically, or edit in one step).

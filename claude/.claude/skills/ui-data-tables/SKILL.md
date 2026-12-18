---
name: ui-data-tables
description: The required style for data tables in UIs, with a ready-made component (datatable.js) that implements it. Covers user-configurable columns built from expressions + aggregations, an "Add a column" fuzzy finder, aggregation buttons, sort carets, column picking/drag/delete/undo, footer aggregates, localStorage persistence, copy-as-CSV, and an image preview for tables whose rows refer to images. Use whenever building or changing an HTML/JS (or other) UI that shows a table of data: stats, per-group aggregates, per-row listings, or a summary list of single statistics.
---

# Data tables in UIs

Every table of data in a UI follows the spec below. For HTML/JS, **use `datatable.js` from this folder instead of writing a table**. It already implements the whole spec.

## Files

| File | What it is |
|---|---|
| `datatable.js` | The component. No dependencies; injects its own CSS. Works as a `<script>` (global `DataTable`) or `require()` (logic only). |
| `demo.html` | All three table kinds on sample data, with an image preview on the Inspections table. Serve the folder (`python3 -m http.server`) and open it to try changes by hand. |
| `datatable.test.js` | Logic tests (parsing, slot rules, evaluation, formatting, preview column and marks). Run `node datatable.test.js` after changing the component. |

## Using it

- **Single-file tools:** paste the contents of `datatable.js` into a `<script>` in the page. Don't edit the pasted copy; fix bugs and add features here, then re-paste.
- **Projects with files:** copy `datatable.js` in next to the page and load it with `<script src>`.
- Keep domain logic in the host page: field definitions, filters, and what a row click does. Don't fork the component for it.

```js
const table = DataTable.create(element, {
  id: "inspections.bySite",      // localStorage key for the column choices (omit: not saved)
  kind: "groups",                // "rows" (one row per item, optional footer) | "groups" | "summary" (vertical stats list)
  title: "By site",              // optional heading in the table's header bar
  fields: [
    { key: "site", label: "Site", type: "text" },
    { key: "machine", label: "Machine", type: "num", dp: 0 },
    { key: "change", label: "Change since last week", short: "Δ week", type: "num", dp: 1, signed: true },
    { key: "passed", label: "Passed", type: "bool", get: r => r.status === "ok" },
  ],
  columns: ["COUNT(*)", "MEAN(machine)", "DIVIDE(SUM(machine), SUM(human))"],   // defaults, also used by "Restore default columns"
  group: "site",                 // "groups" only: default group column(s), see below
  rows,                          // the rows the current filter picks
  limit: 500,                    // "rows" only: rows rendered (footer and CSV still cover all of them)
  functions: { /* extra domain functions, see below */ },
  onRowClick: (rowOrGroupKey, event, groupRows) => {},
  rowClass: (rowOrGroupKey) => "",
  preview: { field: "photo", src: r => r.url, caption: r => "", marks: r => [] },   // "rows" only: image preview, see below
});
table.setRows(filteredRows);     // call whenever the filter changes
table.columns(); table.groups(); table.csv(); table.resetColumns(); table.closePreview(); table.previewRow(row, event, pin); table.destroy();
```

- **Group option** ("groups" tables): the default group columns, as text expressions. `"site"`, `["site", "BIN(machine, 10)"]`, or `{ by: [...], lock: true }` to keep users from changing them. Entries can be `{ expr, name }`. With none, the table has one row covering everything. The older `{ key: row => …, header, label: k => … }` form still works for grouping that can't be written as an expression, and is always locked. A group's key (for `onRowClick` and `rowClass`) is its value, or an array of values with several levels.

- **Field options:** `key`, `label`, `short` (heading form), `type` (`num` | `text` | `bool`), `dp` (decimals, default 2 for numbers), `signed` (show `+` and colour up or down; may be a function), `get(row)` (default `row[key]`), and `html(row)` (custom cell HTML in "rows" tables, for plain-field columns).
- **Default columns** are written in the full text form. Use field keys or labels, and `*` for the built-in Rows field of aggregating tables. A top-level aggregation becomes the column's own, e.g. `"MEAN(SUBTRACT(machine, human))"`. A bare field gets the default aggregation for its type: median for numbers, distinct for text, count true for yes/no, and none (footer off) in "rows" tables. `{ expr, agg }` objects also work.
- **Built-in BIN(x, width):** the start of the width-wide bin `x` falls in. With a number as the width, it shows as the bin's range (`20 – 30`). It is meant for grouping by numeric ranges.
- **Domain functions:** `functions: { CLAMP01: { args: [["num"]], out: "num", op: a => Math.min(1, Math.max(0, a)), short: ([a]) => `clamp(${a})` } }`. `args` gives the types each argument takes. `out` is the result type. `bin: true` makes the short form infix (it is parenthesised when nested). `signed` and `dp` are optional, and `dp` can be a function of the arguments' decimals. `span: true` shows the result as a range as wide as the second argument, when that is a number. `op` gets non-null values and returns `null` for no result.
- **Image preview** ("rows" tables whose rows refer to images): `preview: { field, src, caption?, marks? }`. `field` is the key of the field whose column opens the preview. `src(row)` gives the image's URL; null shows "No preview". `caption(row)` gives plain text under the image, with `\n` for line breaks. `marks(row)` gives annotations in 0..1 image coordinates: `{ type: "point", u, v, color }`, `{ type: "line", u1, v1, u2, v2 }` and `{ type: "box", u, v, w, h, color }`. `--dt-pv-width` (default 460px) and `--dt-pv-aspect` (default 4/3) size the panel. `table.previewRow(row, event, pin)` opens the same preview from elsewhere on the page, such as a chart's points: `pin` keeps it open (pinning the same row again unpins it) and `null` hides an unpinned one. A click on the preview column also reaches `onRowClick`, so the page can ignore clicks on `td.dt-pvcol`. Ship images as their own files, loaded only on hover: JPEGs about 720px wide with metadata stripped at quality about 72 (`magick in.heic -auto-orient -resize 720x -colorspace sRGB -strip -quality 72 out.jpg`), never inline `data:` URIs.
- **Theming:** set the CSS custom properties `--dt-surface`, `--dt-surface-2`, `--dt-ink`, `--dt-ink-2`, `--dt-ink-3`, `--dt-line`, `--dt-line-strong`, `--dt-accent`, `--dt-accent-soft`, `--dt-up`, `--dt-down`, `--dt-shadow`, `--dt-mono` and `--dt-sans` on `:root` or any ancestor. Light and dark defaults follow `prefers-color-scheme` and `:root[data-theme]`. `--dt-max-height` makes the body scroll, with a sticky header and footer.
- **Keyboard:** Delete, Cmd/Ctrl-Z, Esc and Enter/F2 (rename) act on the table last clicked in, never while focus is in an input. Esc closes a pinned image preview first, and stops there, so the page's own Esc handler doesn't also run.

## The spec (what the component does, and what any non-JS implementation must do)

### Columns are expressions
- A column is an **expression plus an aggregation**. An expression is a field, a number, or a function of expressions. Add domain functions where useful. A plain field is just the simplest expression. The built-in functions:
  - **Arithmetic:** SUBTRACT, ADD, MULTIPLY, DIVIDE, PERCENT OF, PERCENT CHANGE (from the second argument), ABS, LESSER OF, GREATER OF, ROUND TO (nearest multiple), BIN, SQRT, POWER, LOG10, LN. A result with no meaning, such as the square root of a negative number, is missing.
  - **Comparisons (yes/no):** GREATER THAN, LESS THAN, AT LEAST, AT MOST, BETWEEN (inclusive), EQUALS, NOT EQUAL.
  - **Logic:** AND, OR, NOT. Combined with COUNT TRUE or SHARE TRUE, these count rows that meet a condition, e.g. `SHARE TRUE(BETWEEN(Machine, 10, 20))`.
- **Aggregations.** Numbers: mean, median, mode, sum, SD, MAD (median absolute deviation), min, max, range (max − min), IQR (P75 − P25), P5, P10, P25, P75, P90, P95, mean ± SD, and the intervals P25 – P75, P5 – P95 and min – max. Text: distinct and mode. Yes/no: count true and share true. Every type also has count (non-missing values) and missing.
- Ship sensible default columns, and keep a "Restore default columns" entry at the end of the add-column list.
- **Aggregating tables** (groups, summary): an expression can also contain aggregations, e.g. `DIVIDE(SUM(Machine), SUM(Human))` as well as `MEAN(SUBTRACT(Machine, Human))`.
  - Outside any aggregation, an expression is either all row values or all totals, never a mix. Once one is chosen, the other isn't offered.
  - A column whose expression contains aggregations is computed on totals and has no aggregation button.
  - An aggregation at the very top, e.g. `MEAN(…)`, becomes the column's ordinary aggregation, so its button still works.
  - Only aggregations that give one number can sit inside an expression, e.g. `DIVIDE(RANGE(Machine), MEDIAN(Machine))`. Mode, mean ± SD and the three intervals can't.

### The "Add a column" finder
- A small fuzzy-finder box beside the table. In a summary it reads "Add a statistic", and its other wording says statistic instead of column too. It lists fields, functions (marked ƒ) and, where allowed, aggregations (marked with their symbol) together. It also lists the typed number when the slot takes a number. Search matches names only.
- Picking a function drills into its first empty slot. A line at the top of the list shows the expression so far, e.g. `DIVIDE(SUM(Machine), ▢)`, with the slot being filled highlighted. Only what fits that slot is listed: a number slot hides text fields, and a comparison yields yes/no.
- Filling the last slot finishes the expression. If the result is row-level and its type has more than one aggregation, the same box then lists those aggregations, filterable by typing (Enter takes the first). Skip this step for fields with only one option, and for tables where aggregation is optional ("rows").
- **Keys:** typing then Enter takes the first match at every step. Backspace in an empty box undoes the last fill (from the aggregation step, that goes back to the expression). Esc goes back to the start, then closes the box.

### Editing a column
- Double-clicking a heading opens the box on that column's expression, including its aggregation. The list then shows each part of the expression. Picking a part, or clicking it in the expression line, empties that slot so it can be refilled.
- Finishing replaces the column in place and keeps its aggregation if it still fits. Esc drops the edit.

### Headings
- A heading shows a short form (`Machine − Human`, `Σ Machine ÷ Σ Human`). Hovering it shows the full expression (`DIVIDE(SUM(Machine), SUM(Human))`).
- **Renaming:** Enter or F2 on a single picked column, or "Rename column" at the end of the double-click edit list, turns the heading into a text box. Enter (or leaving the box) keeps the name, and Esc drops it. Users' names show in italics, are used as the CSV header, and are saved with the column. They survive edits to the expression. An empty name goes back to the automatic short form. Default columns can carry one too: `{ expr: "…", name: "Bias" }`.
- Each heading has a compact **aggregation button** showing a symbol (x̄, x̃, σ, IQR, Σ, %, n, #…). Clicking it opens a menu of only the aggregations that fit the type (number, text, yes/no). With several columns picked, the choice applies to all of them.
- **Sort** with a ▲/▼ caret next to the heading. Clicking it picks that column, or flips the direction if it's already picked. The heading itself is for picking columns.

### Picking columns
Click picks one, Cmd/Ctrl-click toggles, Shift-click picks a range. Columns and group columns are picked separately, never together. Dragging moves the picked columns together. Delete removes them, Cmd/Ctrl-Z undoes, Esc clears the pick. New columns go after the picked ones, otherwise at the end.

### Grouping ("groups" tables)
- The leftmost columns are **group columns**: one table row per distinct combination of their values, ordered by those values until the user sorts. Each is a row-level expression (any field, function or `BIN`; no aggregations).
- **Adding a level:** in the finder, finish a row-level expression and pick "Group by" at the end of its aggregation list. It goes after the picked group columns, otherwise last.
- Group columns are picked, dragged (among themselves only), deleted, renamed, sorted and double-click edited like other columns. Their edit box offers only row-level parts. Deleting every one leaves a single row over everything.
- Group columns are saved with the columns, and "Restore default columns" restores them too. A locked grouping has plain headings that can't be picked or edited.
- Per-row tables never get group-by: a grouped view is its own "groups" table.

### Table variants
- **Summary of single statistics:** the same model as a vertical list, with one row per field + aggregation. Rows are draggable and use the same button and finder.
- **One row per item:** aggregations go in a footer row. The footer starts off and covers every row the current filter picks, not just the visible ones.

### Image preview
- When a table's rows refer to images, hovering a cell in the image column, and only that column, shows a floating preview beside the cursor: the image, with a short caption of the row's key facts under it. Hovering any other cell, or leaving the table, hides it.
- The image column is found by its expression (the plain field), not its position, so it still works after the user moves it. If the user removes the column, nothing opens a preview.
- The preview follows the cursor, flips to the other side at the window's edge and stays inside it vertically. It ignores the pointer unless pinned.
- Clicking an image cell pins the preview (this is also the touch path) and highlights the row. Clicking it again, or Esc, unpins. A pinned preview closes when its row leaves the table.
- Annotations the row carries (points, boxes, lines) are drawn as SVG over the image in image coordinates: coloured rings with a dark outline and a 1px centre dot, outlined boxes, and dashed white-on-dark lines, so they read on any photo.
- Each image loads only when hovered. If it fails to load, "No preview" shows in its place.

### Persistence and CSV
- Remember column choices per table in localStorage, expressions and group columns included.
- Each table has a copy-as-CSV button in its header, beside the "Add a column" box. Use a clipboard icon with a "Copy CSV" tooltip and aria-label.
  - It copies the columns as currently shown, in order, with a header row and every row the current filter picks (not just the visible ones). The footer row is included when it's on.
  - Numbers go out as plain values (no thousands separators or leading +). Empty cells go out as blanks.
  - The icon briefly gains a check mark to confirm the copy.

## Changing the component
- Keep it dependency-free and in one file. Comments describe what the code does, not its history.
- Add a test to `datatable.test.js` for any logic change, and check interaction changes in `demo.html`. Synthetic mouse drags don't fire HTML5 drag events in automated browsers, so test drag-and-drop by dispatching `DragEvent`s.
- If the spec changes, update this file and the component together.

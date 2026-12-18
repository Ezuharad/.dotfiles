---
name: ui-charts
description: An exploratory chart component (chart.js) for HTML/JS UIs that show a set of rows. One chart switches between a histogram of any numeric column, a scatter plot of any column against another (coloured by a category), and violin plots of a column by group. It has field menus, outlier handling, box and bar selection that can filter other views, hover hooks (e.g. to show a row's photo), and a copy-as-image button. Use when a UI needs to chart, plot or explore rows of data, distributions or one column against another, especially beside a data table.
---

# Exploratory charts in UIs

For a page that shows a set of rows and needs charts of them, **use `chart.js` from this folder instead of writing a chart**. One element gives users a histogram, scatter plot and violin plot of whichever columns they pick.

## Files

| File | What it is |
|---|---|
| `chart.js` | The component. No dependencies; injects its own CSS. Works as a `<script>` (global `DataChart`) or `require()` (logic only). |
| `demo.html` | All three charts on sample data, with box selection. Serve the folder (`python3 -m http.server`) and open it to try changes by hand. |
| `chart.test.js` | Logic tests (scales, outlier range, bins, density, categories, menus). Run `node chart.test.js` after changing the component. |

## Using it

- **Single-file tools:** paste the contents of `chart.js` into a `<script>` in the page. Don't edit the pasted copy; fix bugs and add features here, then re-paste.
- **Projects with files:** copy `chart.js` in next to the page and load it with `<script src>`.
- Keep domain logic in the host page: field definitions, filters, and what a hover or selection does.

```js
const chart = DataChart.create(element, {
  id: "inspections.chart",       // localStorage key for the chart settings (omit: not saved)
  fields,                        // { key, label, short?, type: "num" | "text" | "bool", dp?, get?(row) }, as in ui-data-tables
  rows,                          // the rows the current filter picks
  data: allRows,                 // every row (default: rows): sets the menus, category order and colours
  noun: "inspections",           // for titles and notes ("400 inspections"); nounOne for the singular if not noun minus "s"
  first: ["error", "abs_error"], // fields listed first in the numeric menus
  order: { shift: ["day", "swing", "night"] },   // category orders (default: numeric, then natural)
  catLabel: (key, value) => key === "waypoint" ? `WP${value}` : String(value),
  defaults: { chart: "hist", hist: "error", x: "human", y: "machine", group: "site", color: "site" },
  onSelect: sel => {},           // a bar click or a dragged box: { kind, text, test(row) }, or null when cleared
  onPointHover: (row, event) => {},   // row is null when the pointer leaves a point; without it, a tooltip shows
  onPointClick: (row, event) => {},
  pointLabel: row => "",         // the default tooltip's text (\n for line breaks)
  selectable: true,              // false: no bar or box selection
  fileName: "chart",             // for the PNG download where the clipboard refuses images
  save: async (blob, filename) => true,   // optional: saves the PNG where the clipboard refuses it; return null for a plain download
});
chart.setRows(filteredRows);     // call whenever the filter changes
chart.setData(allRows);          // when the data set itself changes (rebuilds menus, clears the selection)
chart.extra;                     // an element in the chart's header bar for the page's own controls (filter chips, say)
chart.selection(); chart.clearSelection(); chart.settings(); chart.set({ chart: "violin" });
chart.copyImage(); chart.imageBlob(); chart.imageSvg(); chart.redraw(); chart.destroy();
```

- **Selection:** the chart only reports it. The page filters its other views with `sel.test` and calls `chart.setRows` again (with the same rows: the chart dims the points the selection leaves out). Show the selection as a chip with `sel.text` and a ✕, and clear it on Esc: `chart.clearSelection()` calls `onSelect(null)`. Changing a chart setting also clears it.
- **With `ui-data-tables`:** pass `onPointHover: (r, e) => table.previewRow(r, e)` and `onPointClick: (r, e) => table.previewRow(r, e, true)`, so hovering a point shows the same image preview as the table's image column. Filter the table with the selection: `table.setRows(sel ? rows.filter(sel.test) : rows)`.
- **Theming:** set `--ch-surface`, `--ch-ink`, `--ch-ink-2` (axis text), `--ch-line` (grid), `--ch-mark` (bars, violins, uncoloured points), `--ch-over` (overflow bars), `--ch-accent` (selection), `--ch-c1` … `--ch-c5` (category colours) and `--ch-sans` on `:root` or an ancestor. Light and dark defaults follow `prefers-color-scheme` and `:root[data-theme]`. The component's own rules are low-specificity, so page styles for `select` and `.ch-title` win.

## The spec (what the component does, and what any non-JS implementation must do)

### One chart, three forms
- A header bar holds the title (a count of what's plotted), a **Chart** menu (Histogram, Scatter, Violin) and the menus that form needs, then the page's extra controls, then the copy button.
  - **Histogram** of any numeric field.
  - **Scatter** of a numeric **X** against a numeric **Y**, with an optional **Colour** by a category.
  - **Violin** of a numeric **Y** **by** a grouping field.
- Numeric menus list fields with more than one value (the page's `first` fields at the top). Grouping lists fields with 2–8 values. Colour lists fields with 2–5 values, plus None.
- Settings are remembered per chart in localStorage. A saved field that no longer exists falls back to the first option.

### Outliers
- Axes cover the values within 3 IQR of the quartiles, rounded out to nice ticks.
- In the histogram, values beyond that collect in grey overflow bars at either end, labelled `<` and `≥`. A note under the chart counts them and gives the largest value.
- In the scatter and violin, they're drawn hollow at the plot's edge, and a note counts them.
- A violin plot's range covers each group's own spread, so no group's shape is cut off even when one group is far wider than the rest.

### Marks
- Histogram bars have 4px rounded tops and a 2px gap. A dashed zero line shows when the range spans zero, on any axis.
- Scatter points are 9px dots with a 1px surface ring. A field with 12 values or fewer (waypoint, distance) gets a fixed jitter so its points don't stack. Coloured points get a legend above the plot.
- Violins are a kernel-density outline per group (shared width scale), with every row as a jittered dot inside, a thick bar over the middle half, and an open circle at the median.
- Category colours follow the category's place in the whole data set, never the filtered rows, so a filter never repaints the survivors. The five defaults are the dataviz skill's validated categorical slots 1–5 (light and dark steps).

### Interaction
- Hovering a histogram bar shows its count, share and range. Clicking it selects those rows; clicking it again clears the selection. The selected bar turns the accent colour.
- Hovering within 11px of a point rings it and calls `onPointHover` (or shows a tooltip). Clicking calls `onPointClick`.
- Hovering a violin away from its points shows its count, median and middle half.
- Dragging a box on the scatter selects the rows inside it. A side dragged to the plot's edge stays open, so it takes in the hollow outliers beyond it. The box stays drawn, and points outside it dim.

### Copy as image
- A clipboard icon button at the right of the header, with a "Copy chart as image" tooltip and aria-label, copies a PNG at twice the size on screen: title, legend, chart and note, on the chart's surface colour, without hover marks.
- Where the clipboard refuses images, it saves the PNG instead: through `opts.save` when the page gives one (a sandboxed host's download API, say), otherwise as a plain download. The icon briefly gains a check mark when either works.

## Changing the component
- Keep it dependency-free and in one file. Comments describe what the code does, not its history.
- Add a test to `chart.test.js` for any logic change, and check interaction changes in `demo.html`. Headless browsers can drive it with dispatched `PointerEvent`s on the `.ch-svg` element.
- If the spec changes, update this file and the component together.

# General preferences

## Interactive apps and UIs
- Support the common keybinds wherever they make sense: Ctrl+Z (undo), Ctrl+Y / Ctrl+Shift+Z (redo), Ctrl+C / Ctrl+X / Ctrl+V (copy, cut, paste), Ctrl+A (select all), Ctrl+S (save), Ctrl+P, Delete/Backspace (delete selection), Escape (cancel/deselect), Enter, arrows. Don't let them fire while the user is typing in a text field.
- Only use keyboard shortcuts where the key is conventional or obvious, like the ones above. Don't invent arbitrary letter shortcuts for features; give them a toolbar control instead.
- Keep UIs lean. Don't add a button for an action a keyboard shortcut already covers (e.g. delete a selected item with the Delete key, not an extra × or "delete" link).
- Where a familiar icon exists for an action (copy/clipboard, download, settings, search, close…), use an icon button rather than a text label. Give it a tooltip and an aria-label naming the action. Confirm a momentary action by briefly swapping the icon (e.g. clipboard → clipboard with a check), not with text.
- Don't put explanations of what things do on the page itself (no hint text, tips, or descriptive paragraphs). Explanations and usage notes belong in the documentation (README) or the chat reply. Warnings before something irreversible are fine.

## Data tables and charts
- Any table of data in a UI (stats, per-group aggregates, per-row listings) must follow the `ui-data-tables` skill: user-configurable expression + aggregation columns, an "Add a column" finder, copy-as-CSV, and so on. Load that skill before building or changing one.
- When a table's rows refer to images, give it an image cell preview: the `ui-data-tables` skill's `preview` option.
- Any chart of a set of rows in a UI (distributions, one column against another, comparisons by group) must use the `ui-charts` skill's component. Load that skill before building or changing one.

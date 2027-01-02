# UI rules

Rules for creating and changing the screen of this app (`app/` and `plugins/`).
To keep windows and editors from looking and working slightly differently, **the same thing is always built with one shared part**, and the rules are checked automatically.

- The numbers of the rules (W1 and so on) are the same as in the automatic check, `tools/check-ui.mjs`.
- When you add or change a rule, update both this file and `tools/check-ui.mjs`.
- If a line has a good reason not to follow a rule, write `// ui-rule-ok: reason` on the same line (the check then skips it).

## Automatic check

| When | What happens |
|---|---|
| Whenever a .js or .css file in `app/` or `plugins/` is saved | The core (`server/core/uicheck.js`) runs the check. Violations are recorded as `ui_rule_error` events and appear among the recent errors in the state attached for AI agents. When they are fixed, `ui_rule_ok` is recorded |
| After changing the program of the screen | AI agents confirm with the tool `check_ui` that there are no violations (by hand: `node tools/check-ui.mjs`) |

## W Windows

There are two kinds of windows. They look and work the same, and differ **only in where they open**.

| Kind | Where | How to build it | Examples |
|---|---|---|---|
| Center (`kind: 'dialog'`) | Center of the screen | `openDialog` (`app/dialog.js`) | Map manager, display rules, preset editor, sending comments, long text editor, plugin settings, choosing a node (`openNodePicker` in `app/nodepick.js`) |
| Beside (`kind: 'popover'`) | Beside the button or node that opened it | `openPopover` (`app/pickers.js`) or `openWindow` (`app/window.js`) | Tags, note, link, comments to AI, filtering descendants, color, table columns |

- **W1 Build windows with the shared parts**: always use `openWindow` (`app/window.js`), or `openDialog` and `openPopover`, which use it. Do not build your own frames (classes `popover` `modal` `win`).
- **W2 Shared heading**: from top to bottom, every window has a bar for moving, a heading (title, buttons of the window, buttons of plugins, ✕ Close (Esc)), a description, and the contents. Do not build your own heading, bar, or close button (`openWindow` does). Add buttons to the heading with `head`, or to all windows with `barItem({ where: 'window' })` of a plugin.
- **W3 Only one close button**: ✕ Close (Esc) at the right end of the heading. Esc closes the front window. A Cancel button below the contents is fine for canceling an operation.
- **W4 No floating elements of your own**: do not add elements that float over the screen directly to `document.body`. For windows, use the shared parts. Only the things listed below under "Not windows" may do so, in their own files.
- **Do not cover the background**: the toolbar, map, and panels stay usable while a window is open. Only confirmations that must be answered first (yes or no, opening files) cover the background (`modal: true`).
- **W10 Close with an outside click**: the shared part closes the front window. A click on the background of a confirmation counts as cancel and does not reach what is behind. Lists of suggestions, dragging, and work that continues in the same window do not count as outside clicks. If a window needs `closeOnAway: false`, write the reason on that line. Keys typed in the AI terminal beside such a window go to the AI, also Esc.
- If there is unfinished input, ask whether to keep editing or to discard it and close. Hold automatic saving while the focus moves to this question. Windows report unfinished input with `hasDraft` or `trackWindowDraft`, and use `isBusy` to wait until creating, saving, or starting has finished.
- **All windows can be moved** by dragging the bar or heading. A double-click on the bar returns the window to its first position.
- **The shared part decides the stacking order**: a pressed window comes to the front. Keys pressed in a window do not reach the shortcuts of the map behind it.
- **W5 Do not use the old window style**: do not write `.modal` in CSS (windows are `.win`).
- **W6 Ranges of the stacking order (z-index)**:

| Range | For |
|---|---|
| Up to 249 | Parts of the screen (full text on the map, frames while dragging, and so on) |
| 250 to 4000 | Windows (set by `app/window.js`; do not write these in CSS) |
| 5000 to 5500 | Menus, lists of suggestions, large images |
| 6000 | Tips, notices, comment mode |

- **W7 No native scroll containers in the map**: the map is zoomed as a whole (transform: scale). A native scroll container (overflow: auto / scroll) inside it makes Chrome draw it as a separate image and then scale it, which blurs the text. For anything that scrolls in the map (pinned full text and notes, expanded full text, fields being edited, Markdown in frames), use the shared part `clipScroll` (`app/clipscroll.js`), which combines overflow: hidden, wheel scrolling, and thin position marks. The check reports overflow: auto / scroll for elements in the map in app/style.css (.node, .view-map, .nembed, .canvas).

- **W8 Shared resize handles**: handles in the lower-right corner are .nembed-grip for frames (app/views/mapview.js) and `resizeGrip` (`app/resizegrip.js`) for text areas and others, with the same look (a small chip in the accent color on hover). Do not use the handles of the browser (CSS resize: both / horizontal). Vertical resizing of input fields (resize: vertical) is fine. Windows get the handle from `openWindow`, which also remembers the size: those with an `nm-body` by themselves, others with `resizable: true`.

- **W11 Show the value before it is chosen**: where the user picks one of several fixed values (period, maximum number, level of detail), use the buttons with values `choices` (`app/choices.js`). Do not use a slider without marks, because nobody can tell the result before moving it. If the result is hard to imagine (range, number of matches), show it on hover with `hintLine`. Continuous values such as px and intensity can use a slider with a number field.
- **W9 Confirm with Ctrl+Enter**: if a window has an action that completes it (create, save, send, confirm), wrap that one button in `confirmAction` (`app/window.js`). A Ctrl+Enter hint appears beside the button, and the keys press it while the user is typing in the front window. They do nothing during text conversion (IME), on key repeat, or while the button is disabled. If the input field has its own action for these keys (such as going from a comment to the confirmation for sending), that action comes first. Use the shared windows for confirmations (`askConfirm` / `askYesNo`).

- **Editing text on the map**: do not edit text directly inside the map, where zooming makes it hard to read. Edit node text in a field of normal text size placed over the map (`mapEditElement`).

## Contents of windows

- Use the existing classes for buttons (`mini add` for action buttons in headings; not `linklike`, which people do not recognize as a button).
- In the row of buttons at the bottom, helper actions go on the left, and Cancel and the main button (`primary`, such as Save) at the right end.
- Do not explain keys in the placeholder of a field. Show them below it with `keyHints([[key, description]…])` (`app/core.js`).
- Put helper features, such as comments to AI, in the editor window instead of adding buttons to the metadata panel.
- Write text in English with `t` and add the Japanese to the table (see AGENTS.md). Pass the result of `t` to `h`, `setText`, or `setAttr` without joining it to other strings (`h('button', {}, '＋ ', t('New map'))`), so that it follows a change of the language. For colors, use the color names of `app/style.css` (`var(--panel)` and so on) and do not write colors directly.

- **Show where scrolling contents are cut off**: put the scrolling part of a window in `nm-body` and the buttons in `nm-foot` directly after it (`app/style.css`). It has a line above and below over the full width, and the heading and the buttons become bands in a soft color. Long text written by an AI gets a frame of its own and is drawn as Markdown (`renderMarkdown` of `plugins/markdown/render.js`), apart from the question and the fields.

## Not windows (these have their own implementation)

Context menu (`app/actions.js`), lists of suggestions (`app/suggest.js` `app/selectmenu.js` `app/formula.js`), tips and notices (`app/core.js`), large images (`app/imageview.js`), full text (`app/clamp.js`), dragging on the map (`app/views/mapview.js`), and comment mode (`plugins/comments/pointmode.js`).

## Y Words in menus and commands

Users can find and run items of context menus, the toolbar, and plugins by typing in the command mode of Ctrl+P (`app/palette.js`). To match romaji (Hepburn or Kunrei) and English as well as Japanese, the dictionary `WORDS` in `app/yomi.js` has the reading and the English for each word.

- **Y1 Readings of menu words**: if the Japanese text (in the table) of an item in the context menu (`app/actions.js`), the toolbar (`btn` in `app/main.js`), or `menuItem` / `registerCommand` of a plugin contains kanji words, add `[word, reading in hiragana, English]` to `WORDS` (without inflected endings). Katakana words need no reading, and adding their English makes them searchable in English too.
- Write the items of the context menu only in `nodeMenuItems` (`app/actions.js`). The command mode uses the same list, and reads the toolbar from the buttons on the screen.

## T Tags

- **T1 Announce the tags of a plugin**: a plugin that gives certain tags a special meaning (such as `図/Markdown`, `図/種類`, `予定/開始日`, or `実行/プログラム`) announces their name, description, and type (flag / text / longtext / number / date / select) with `api.tagDef({ key, desc, type })`. They then appear under Extension tags in the tag window and among the suggestions, so that users can choose them without knowing the names (choosing one adds it, and opens the value field if it needs a value). The check reports plugins that use `longText` or `valueChoices` without `tagDef`.

- **T2 The display rules decide about chips**: plugins do not hide the chips of tags with `api.hideTags` (this also goes for settings tags such as `図/…`). Only to show another form that follows the display rules instead of the ordinary chip (a bar, a chip with ▶, and so on), use it with `// ui-rule-ok: T2 reason` on the same line.

## I Icons

- Icons of features (comments, AI Hearing, memory) are line drawings in `app/icons.js`, in one style: 16 × 16, lines of about 1.4, in the accent color of the theme. Draw new ones there, and compare them with the others at the size of a button (14px), in a light and a dark theme.
- In texts of the app, 💬 and 💤 are shown as these icons automatically (`app/textplace.js`). For an icon alone, use `icon(name)`. Emoji that users write in a map stay emoji.

## E Editors (to be decided)

Rules for a common design of the long text editor, the fields of the left and right panels, editing in place (text on the map, table cells, tag values), and plugin settings will be added here.

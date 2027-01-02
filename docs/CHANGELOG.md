# Changelog

## 0.2.6

- New: AI Hearing. When you have an idea but can’t put it into words yet, let your AI interview you about a node. It asks one question at a time with options to choose from, and you can always answer in your own words. At the end it sums up what you said and asks what to do with it. Nothing is applied before you decide, and you can go on with the hearing afterwards. Hover over a node and press the speech bubble with “?”, or use the context menu. Hearings are saved with the map, so you can continue or reread them later.
- Show every note at once with **Show all notes** in the toolbar. New notes now stay visible on the map (you can turn this off on the Display tab), and you can edit a note right where it is, in the map, the outline, and the table.
- Zoom now works in the outline and the table, too.
- The window for filtering a branch has buttons that collapse the branch or open it level by level.
- Windows such as AI Hearing and First setup can be resized at the lower-right corner, and remember their size.
- The icons for comments, archiving, and AI Hearing are now drawn in one style and follow the theme.
- While an AI asks you something in the AI panel, such as whether to trust the folder, the app no longer sends requests there. Before, a request could answer for you.
- The AI panel starts Codex with `--no-daemon`, because the app could not tell which AI was working with newer versions of Codex. If your Codex does not know this option, see “Connect an AI CLI” in the README.
- Tags with long Markdown, HTML, or diagrams no longer stretch their node.
- When two AIs work side by side, an AI that uses the command line instead of the map tools now gets the node you had selected when you asked it. Before, it could change a node you selected afterwards.
- Windows whose contents arrive a moment later, such as the Map manager, no longer reach below the edge of the screen.
- The gallery has a new video about AI Hearing, and its pictures and videos show the current design.

## 0.2.5

- You no longer have to ask for a personal map. In maps where the extension is on, your AI makes one as soon as it learns something worth keeping, and tells you. If you delete it, it stays deleted until you ask for a new one.
- AIs also note small observations there, even if they seem minor at the time. When several fit together, an AI combines them into one insight and keeps the notes below it as its originals. Observations have their own tag, so that AIs don’t mistake them for facts.
- However much the personal map holds, an AI starts with only its top levels. Claude Code also gets the few deeper entries that fit your message, and other AIs those that fit the selected nodes.
- Long tag values stay inside their node and end in “…”. Hover over a tag to see all of it. This also applies to the outline.
- Codex now reads the whole guide for AI agents (`AGENTS.md`), including how to use the personal map. Before, it stopped after the first half.
- AI agents that use the command line instead of the map tools also get the overview of the personal map.
- View-only windows show the number of originals in the personal map instead of long IDs.

## 0.2.4

- Personal map is now on by default for new installations. Your existing settings still take priority. Ask your AI to create a personal map when you want one.

## 0.2.3

- Turn on Personal map to let your AI assistants keep a shared record of your work. You can edit it like any other map and follow links back to the original notes. The extension is off by default.
- In Map manager, turn an extension on or off for several maps at once.
- The AI panel now catches up after a brief disconnection and shows when an assistant has stopped. You can also redraw the panel manually.
- The map deletion dialog shows the note on the central node. Long notes have more room, and the button for asking an AI to check a node now has a text label.

## 0.2.2

- Zoom while you hold a mouse button: press the left or right button on the background of the map and scroll. The map zooms around the pointer, and a hint beside the pointer shows the wheel and then the zoom level. The pointer also shows at once whether a drag moves the map (left button) or selects an area (right button), and an area selection can go on while you zoom.
- The screen no longer reloads by itself about once an hour when the app is in a cloud storage folder. The app now reloads for `config.json` only when its contents change.
- The Import from GitHub window no longer stays empty when the extension was updated while the app was running.

## 0.2.1

- Read descriptions of shared maps and skills in Import from GitHub. Preview a map’s main branches and sample entries before choosing it.
- The gallery opens with a movie built from map nodes and shows what you can create with an AI agent.

## 0.2.0

- Several AIs can work at the same time, on the same map or on different ones. The AI panel is now a list: ＋ AI starts another one of any kind, and each row shows whether it is working and on which map. An AI keeps to the map and the selected nodes of the moment you asked it, so you can go on meanwhile. You can assign a map to an AI, and move each one to its own window, where you can change its map too. AIs outside the app appear in the list too.
- Nodes and branches can be locked (🔒 in the context menu). AIs can read them, but only you and the AIs you allow can change them. AIs can lock nodes while they work, and those locks end when the AI ends or after 30 minutes without a change (you can choose another time). New tools: `lock_nodes`, `unlock_nodes`, `list_locks`, `set_lock_minutes`, `list_agents`, and `set_work_map`.
- Ctrl+Z tells you whose change it undid. An AI can undo only its own last change.
- Reloading the page or moving an AI to another window no longer sends stray characters to the prompt of Codex, which could interrupt it.
- First setup opens at the first start: language, theme, AI to use, permission to open files, and all extensions, for all maps on this computer. It tells you when no AI is found, and can ask the AI to make your first map. Its text is in `guide/setup.en.md` and `guide/setup.ja.md`. First setup… on the Display tab opens it again.
- Import from GitHub (an extension, on after you accept it in the first setup) lists the maps and text-only skills of a public repository, checks them, and imports what you choose. A separate AI without tools can check them for hidden instructions, and the import can be taken back.
- References of an imported map lose the roles README, Skill, and Program and become Source, so that a map made by others cannot choose files that your AI has to follow.
- At the first start, the side panels are closed. Filter and Details in the toolbar open them.
- Restoring an earlier state shows which maps will change or disappear, and the buttons for restarting and for rebuilding knowledge explain what they do.
- Nodes edited while a filter is on no longer disappear at once because of their new date or text.
- Frames in nodes, such as a playing video of the HTML viewer, no longer start again when the node changes (in browsers that support it). `Diagram/HTML` accepts a path such as `html/name.html` without setting the type of the tag.

## 0.1.2

- Ctrl+Z after a change by an AI undoes that change at once. Showing or expanding nodes that were already open no longer adds empty steps to the undo history.
- Branch analysis shows "(None)" and other fixed values in the display language, and its Open buttons are no longer cut off.
- Restarting the app while it saves the history no longer blocks all later saves of the history. The app now waits for the save, and clears what a save that was cut off left behind.

## 0.1.1

- The README, the issue forms, and the other documents are now in English only. So are the messages of the start scripts and the automatic replies to issues, which stay off. The app still has its Japanese and English screens.
- The README explains how to register the app with Codex and Antigravity.
- Switching the display language no longer fails when another program holds the settings file for a moment on Windows.

## 0.1.0

- The terminal starts on macOS. Its component (node-pty) comes without the permission to run its helper there, so the app sets it at the start.
- An AI (Claude) can answer new issues on GitHub (.github/workflows/issue-reply.yml). It is off until the repository variable `ISSUE_REPLY` is `on`. Claude gets no tools and cannot write to GitHub, and a separate job posts only replies that pass the checks.
- Reading the state of the app (`get_state`, and the summary attached to messages for AI agents) is faster, because it starts Git once instead of three times. The app also remembers the open map when it restarts right after a map was opened.
- Nodes can be split and merged (`split_node`, `merge_nodes`). While editing, Alt+S splits at the cursor and Alt+J merges into the sibling above. Otherwise the same keys and the context menu open a window that shows the result first. Merging also moves children, tags, notes, comments, relations, and groups, and lists values that would be lost.
- The parent and siblings of the selected node are easier to see: siblings share a light shading, the parent has a frame, and nodes with different parents stand further apart. The Filter tab can dim everything outside the focus.
- Show buttons in the toolbar turns all buttons above nodes on or off. The Display tab lists each button, including the archive button.
- The app has a new name (formerly AI Mindmap). The name, short name, reading, tagline, and GitHub address are kept only in `shared/brand.json`, and `tools/rename-app.mjs` changes them in one step. The screen, the package, the download names, and the requests to AI agents no longer contain the name. Maps are unchanged.
- The guide site now explains how you and an AI agent work together, shows a change to the app itself, and compares it with other mind maps.
- The English screen now shows English names for the tags, values, templates, and formula words that are stored under Japanese names, and they can be typed in English too. Maps keep the stored names, and the Japanese screen is unchanged. Requests to AI agents use English type names in the English display.
- The guide site is one English page for now. Translations can be added in folders with a language code.
- The README and the guide site now introduce the app with screenshots, and docs/CONCEPT.md explains the ideas behind it. Suggestions, small fixes, and security reports have their own instructions.
- Fixed labels in diagrams that were cut off at the end in main branches, mostly in English.
- Fixed view-only windows that show another map than the main window: files, references, archived nodes, and other data were read from the map of the main window.
- Security review: the HTML viewer can no longer send map data to other sites (its policy always applies, and the frame cannot leave the app), other sites cannot show the app in a frame, only the page of the app can act as the user, links that would run code do not open, network locations in maps are not read until the user opens them, and `git_diff` no longer passes its commit to Git as an option.
- Added the Memory layers extension (plugins/memory/): unused branches are archived in the deep layer without being deleted, can be searched and returned, and can be combined into knowledge nodes that keep links to their originals. Knowledge can be merged, split, and rebuilt.
- Added the Files view (plugins/explorer/, Alt+4): all files related to the map in one list, with search, filters, and preview.
- Added Recall (nodes near an origin or around a date, also in the deep layer) and Arrange (nested groups by time, tag, or original branch) to the Filter tab. Filters, order, and selection are remembered for each map, and F3 / Shift+F3 steps through the matches.
- Added view-only windows, an AI-only window, and Widen the map (Alt+0).
- Added Ask AI to check (Ctrl+Shift+K). Requests now include times, ancestors, siblings, and children of the nodes.
- When a node was changed elsewhere during editing, the app asks which version to keep. A change that cannot be saved is canceled with a message.
- Filters, sorting, and analysis compare the results of formulas instead of their text.
- Added docs/EXTERNAL_AGENT.md for AI agents that work in other folders.
- Escape now closes the context menu and keeps the selection.
- Fixed the restart confirmation, which did not open after the text on the screen was rewritten.
- Switching the display language now also changes open windows, notices, and tooltips without redrawing them (app/textplace.js). The language selection is a plugin (plugins/language/), and `language` in config.json sets the first language. Comments on screen items tell the AI which text was clicked and which file shows it. Translations can depend on the part of the screen (`area`).
- Source comments and developer documents are now in English.
- The text on the screen is now written as English text with a translation table (locales/table.json). Japanese names stored in the data are in shared/reserved.js, and tools/check-text.mjs checks the text. Fixed plugin names, errors, and parts of requests that showed Japanese in the English display.
- Temporary copies for verification are removed automatically after the results and the logs of failures are saved.
- The guide site shows the checksums of a verified release. Release candidates are checked in a separate private repository.
- Added static pages in Japanese and English on downloading, installing, connecting an AI agent, stopping, and recovery.
- Added steps that build a ZIP and a tar.gz with the same contents and verify the included files, checksums, and third-party licenses.
- With Node.js 24.23.0 on Windows, starting, terminal input and output, restarting after a stop, and saving data are checked in Japanese and English. Added checks for 3 operating systems.
- Translated the remaining text of the display settings, diagrams, external programs, references, and others. Stored values are kept, and missing translations on the screen and in tool descriptions are checked.
- Translated messages on startup, recovery, and terminal errors, and named the first map in the language used when it is created. The start scripts now distinguish restarts from crashes.
- Requests to AI agents now include the language for the reply. Translated request types, messages of the command line, and MCP descriptions. The text of comments and the existing request format are kept.
- Added Japanese and English names and descriptions to the included plugins. Maps from elsewhere no longer inherit plugin permissions from their original environment.
- Translated the display of system tags, dates, and filters. Stored tag names, conditions, and formulas keep their values.
- Translated the toolbar, map manager, command search, editing, and the main views. When switching the language, users can save node drafts and continue, or return to editing.
- Added the display language setting (Japanese, English, or automatic). It is stored in the screen state of the computer and applies to several tabs and after restarts.

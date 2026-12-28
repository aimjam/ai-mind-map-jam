# Changelog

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

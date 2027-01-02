# Plugins

Additional features live in this folder, with **one folder per plugin**. They extend the app without changing `app/`, so new features should start here. On the screen, plugins are called extensions.

- **Each map** can turn a plugin on or off (Extensions for this map on the Display tab of the left panel, or `plugin_set` for AI agents). In maps where it is off, the plugin is not loaded and neither calculates nor draws anything. Its settings and data are kept.
- Saving a file reloads the browser, so changes apply at once.
- To remove a plugin, delete its folder (maps where it was on report that it was not found, and keep its settings).
- Plugins with a single file (`plugins/*.js`) are not loaded.

```
plugins/my-feature/
  plugin.json          name, description, required plugins, required permissions, on or off by default, recommended (checked at first in the first setup)
  client.js            screen part (a function as export default)
  server.js            server part (optional: tools for AI agents, additions to get_node; runs in the core, which handles the data)
  auto.js              automation (optional)
  locales/table.json   translations (optional)
```

## plugin.json

```json
{
  "id": "my-feature",
  "name": "My feature",
  "description": "What the plugin does (shown in the list on the Display tab)",
  "version": 1,
  "dataVersion": 1,
  "default": true,
  "requires": [],
  "permissions": []
}
```

- `id` is the same as the folder name (if they differ, the folder name is used).
- `default`: whether the plugin is on in maps that have not chosen (`plugins: { "<id>": true|false }` in `config.json` takes precedence).
- `requires`: IDs of other plugins that this one uses. When it is turned on while one of them is off, the user is asked whether to turn that on too.
- `permissions`: things the plugin does that need care: `map-write` (changes the map automatically), `network` (communicates with other computers), `file-write` (writes files), and `exec` (runs other programs). **Only the user can turn on, on the screen, a plugin that needs permissions** (`plugin_set` fails for AI agents). Permissions are recorded per map, and the user is asked again when a plugin needs more.
- `viewWindow`: with `false`, the plugin does not run in view-only windows (`app/windows.js`). Use it for plugins that mainly change the map or send requests to AI. Other plugins leave out the buttons that change things when `api.viewOnly` is true in `client.js` (tools that change the map are refused there anyway).
- `dataVersion`: version of the data the plugin stores in maps. When you change the format, increase it, and let the plugin convert the old format.

## client.js

The screen follows the same rules as the app itself (`docs/UI_RULES.md`). Always build windows with the shared parts (`openDialog` in `/app/dialog.js`, `openWindow` in `/app/window.js`), and do not build your own frames, close buttons, or floating elements (this is checked on every save; violations become `ui_rule_error` events; AI tool `check_ui`). To add a button to the heading of every window, use `api.barItem({ where: 'window', render })`.

```js
// plugins/my-feature/client.js
import { textFor } from '/shared/t.js';

const { t, tn } = textFor(import.meta.url);

export default function (api) {
  const { S, call, act, setUI, h, notify, select } = api;

  // 1) Add a layout (appears in the layout list of the toolbar)
  api.registerLayout({
    id: 'my-layout', name: t('My layout'),
    // root is the display tree. Each node v has { node, depth, w, h, children[] }.
    // Write x, y (upper-left corner) and dir ('right' | 'left' | 'down', direction of the line from the parent) into each v.
    // opts has the node spacing of the display settings { gapX: between parent and child, gapY: between siblings,
    // gapFamily: extra space beside siblings with visible children } (px).
    run(root, opts) { /* … */ },
  });

  // 2) Add a view (appears after Map / Outline / Table in the toolbar, such as Files of plugins/explorer/)
  api.registerView({
    id: 'my-view', name: t('My view'),
    mount(el) { this.el = el; },                      // called once at first
    render() { this.el.textContent = S.doc.title; },  // called whenever the data or display state changes
    unmount() { /* when the plugin is turned off */ },
    // optional: navigate(dir, extend, repeat) for arrow keys, onKey(e) for keys of the view (true skips the usual action)
  });
  // A view that lists something other than nodes (such as files) can add filterTarget. The Filter tab then shows its
  // numbers, dates, and previews, and hides the choices for showing nodes.
  //   filterTarget: {
  //     name: t('file'), note: t('What the filter looks at'), modes: { only: t('Tooltip of the display mode') },  // modes is optional
  //     dates: () => [times], stats: () => ({ matched, total }),
  //     matches: () => ({ active, count, pos }),  // whether a filter is on, number of matches, position of the selected one (0 if none)
  //     step: (dir) => {},                        // F3 / Shift+F3 and ◀ ▶: 1 = next, -1 = previous
  //   }
  //   Build other "◀ 3 / 12 ▶" controls with api.actions.stepper(st, step, { prev, next, unit }). If selecting does not
  //   redraw, call api.actions.refreshMatchStep(). To judge the conditions, use splitDates (shared/recall.js; separates
  //   dates from the rest) and matchedBranches (app/core.js; IDs of matching nodes and the branches below them).
  //   Call api.emit('filter-count') when the numbers change. Example: plugins/explorer/

  // 3) Add a button to the toolbar
  api.registerCommand({ id: 'hello', label: t('Greeting'), title: t('Shows a greeting'), run: () => notify(t('Hello')) });

  // 4) Add a section to the metadata panel
  api.registerInspectorSection({ id: 'len', title: t('Length'), render: (node, el) => { el.textContent = tn('{count} characters', node.text.length); } });

  // 5) Decorate nodes (only light things drawn at once; for heavy drawing, use frames, see 6)
  //    where: 'before-text' / 'chips' (after the chips) / 'marks' (after the chips, in the map and outline) / 'below' (below the node) /
  //    'bar' (place of the breakdown bar)
  //    key(node, v) returns the text that determines the appearance (if it is unchanged, the map reuses the node drawn before). If the
  //    appearance depends on anything besides the contents of the node, such as values of descendants, include it in key. A single
  //    decoration without key makes the map rebuild all nodes every time, which is slow
  api.decorate({ id: 'len-badge', where: 'chips', match: (n) => n.text.length > 50, render: (n) => h('span', { class: 'tag' }, String(n.text.length)), key: (n) => String(n.text.length) });

  // 6) Frames in nodes (heavy drawing done later: diagrams, charts, images, and so on)
  //    A frame of the given size is reserved first, and render is called for one frame at a time as they become visible. With the same
  //    key (fingerprint of the contents), the earlier result is reused. If the drawn size differs from the frame, the layout is updated
  //    after a short wait (and that size is reserved next time). Drawing stops after 15 seconds (signal), and errors appear in the frame
  //    resizable: true lets users drag the lower-right corner to change the width (stored in the tag EMBED_TAG.width of the node), which
  //    size and render receive as opts.width
  //    reflow: true wraps the contents at the new width while dragging instead of scaling them (changes the width of the data-reflow
  //    element; for text). With heightTag: EMBED_TAG.height, dragging diagonally also changes the maximum height of that element, stored
  //    in that tag. A double-click on the corner resets both
  api.embed({
    id: 'my-chart', match: (n) => n.meta.attrs['Chart/Kind'] === 'mine', resizable: true,
    key: (n) => n.text,                                   // include values of descendants if the chart uses them (the width is added automatically)
    size: (n, { width }) => ({ w: width || 240, h: 120 }),
    render: async (n, box, { signal, width }) => { box.append(h('div', {}, n.text)); },
  });

  // 7) Announce the tags of the plugin (rule T1 in docs/UI_RULES.md). They appear under Extension tags in the tag window and among its
  //    suggestions. Choosing one adds it, and opens the value field if it needs a value
  //    type: flag / text / longtext / number / date / select. flagOk: true = also useful without a value (added at once without one)
  //    pickerGroup (a heading) lists each of the valueChoices of the tag under Extension tags; choosing one adds the tag with that value
  api.tagDef([{ key: 'Chart/Kind', type: 'select', desc: t('Chooses the chart') }]);
  // 7.1) Edit a tag as long text (with line breaks), without changing the type of its definition
  api.longText({ id: 'my-text', match: (key) => key === 'Chart/Source' });
  // 7.2) Choices for the value of a tag, without changing the type of its definition. api.openSettings() opens the settings of the plugin
  api.valueChoices({ id: 'my-kind', match: (key) => key === 'Chart/Kind', options: () => [{ value: 'mine', title: t('My chart') }, 'other'] });
  // 7.3) Replace the ordinary chips of a tag with another form that follows the display rules (rule T2: never just hide chips)
  // api.hideTags({ id: 'my-bars', match: (key) => … }); // ui-rule-ok: T2 reason
  // 7.4) Calculated values (shown on chips with Σ like tags, and usable in filters and sorting), and help for value fields
  // api.compute({ id, formula?, usesFilter?(doc), run: (doc, { match }) => new Map([[nodeId, { tag: value }]]) });
  // api.inputAssist({ id, attach: (input, opts) => { /* show suggestions, for example */ } });

  // 8) Add a section to the filter panel on the left (below the button for filtering descendants)
  api.filterSection({ id: 'my-switch', render: () => h('span', {}, '…') });

  // 9) Replace the contents of the ▽ window for filtering descendants (used by branch analysis)
  //    target is a node ID or { sel: [node…] } (several selected). open is called when the target is set, close when the window closes
  // api.branchPanel({ id: 'my-panel', render: (target, { onChange }) => element, open: (target) => {}, close: () => {} });

  // 10) React to events: 'doc' (data changed), 'ui' (selection or display changed), 'events' (operation history), 'plugins' (plugins started or stopped)
  //    'doc' receives what changed: { rev (number of the change), full (another map was opened), added, removed, updated (IDs of nodes with
  //    changed contents), structure (IDs of nodes whose children changed), top (the map itself changed: definitions, settings, groups, …),
  //    actor, label }. Handling only what changed keeps it light
  api.on('doc', (ch) => { if (ch.full || ch.top) { /* do everything again */ } else { /* only ch.updated and so on */ } });

  // 11) Settings… button in the list on the Display tab (opens a window; settings = settings of this map, save(changes) stores them)
  // api.settingsPanel({ render: ({ settings, save, close, trackDraft }) => element });
  //    trackDraft(() => whether there are unsaved changes) asks before discarding them on an outside click
  // 11.1) Show a setting directly in the row of the plugin on the Display tab (store the value yourself, for example with setUI)
  // api.displayOption({ render: () => h('label', { class: 'ds-check' }, h('input', { type: 'checkbox' }), t('Do something')) });

  // 12) Add a tab to the left panel (after = ID of the tab before it; when the plugin is turned off, the filter tab opens instead)
  // api.leftTab({ id: 'my-tab', label: t('My tab'), after: 'groups', render: (redraw) => [h('p', {}, '…')] });

  // 13) Add to fixed places of the app (used by plugins/comments/)
  // api.nodeButton({ id, label, title, name: t('Do something'), run: (anchor, node) => {} }); // small button above nodes (label: text, an element such as an SVG icon, or a list of both)
  //   The Display tab lists it as name (title if omitted) with a switch. setting: 'btnX' chooses the key in ui.display.
  // api.targetAction({ id, button: (target) => element, below: (target) => element }); // rows of groups, tags, and references (target = { kind, id })
  // api.key({ id, keys: ['@'], run: (e) => {} });                // keys on the map
  // api.menuItem({ … });                                         // context menu
  // api.barItem({ id, where: 'toolbar' | 'toolbar-right' | 'terminal' | 'multi' | 'window', render: () => element }); // toolbar, heading of the AI terminal, panel for several selected nodes, window headings
  // api.editorAssist({ id, keys: 'c', label, render: ({ nodeId, key, saveNow, close }) => ({ button, panel, show }) }); // long text editor
  // api.registerInspectorSection({ id, title, before: 'groups', render(node, box) {} }); // before the groups section of the metadata panel
  // api.service('name', { … });                                  // functions for the app and other plugins, received with service('name')

  // 14) Send text to the AI in the terminal
  // api.sendToAI(agent, text, { submit }) / api.aiReady(agent)   agent: an AI in the list (ID such as claude-2) or a kind (claude)
  //    Free text is escaped and wrapped in the shared request format automatically (<mindmap-request … ><overall>…</overall>, see
  //    app/aimessage.js). For requests about certain nodes, build each <item> with composeRequest, tag, and textTag from
  //    '/app/aimessage.js'. Always pass map text and external output through textTag, esc, or attr, so that it cannot imitate the tags

  // 15) Settings per map (settings of plugin_set, stored in the map data, can be undone)
  const conf = api.settings();          // read
  // api.setSettings({ size: 3 });      // change (only the differences; null deletes)

  // The returned function is called when the plugin is turned off or another map opens (clean up elements, observers, and timers)
  const timer = setInterval(() => {}, 60000);
  return () => clearInterval(timer);
}
```

- **Everything registered with `api` (layouts, views, buttons, sections, decorations, `api.on` handlers) is removed automatically when the plugin is turned off.** Clean up elements added directly to `document`, `setInterval`, `ResizeObserver`, and so on in the returned function.
- `api.S.doc` is the current map, `api.S.ui` the screen state (`selection`, `view`, `filter`, and so on), and `api.S.index` a map from ID to `{node, parent, depth}`.
- Always change data with `call('tool name', args)` (`act` does the same and also shows a notice on failure). These are the MCP tools that AI agents use.
- Change the screen state with `setUI({ ... })`. AI agents see the changes too.
- `api.visibleTree()` returns the display tree with the filter, sorting, and collapsed nodes applied, and `api.visibleList()` the same as a flat list.
- You can also import parts of the app directly, as in `import { … } from '/app/core.js'` (see `plugins/analysis/client.js`).
- Errors in a plugin do not spread to the app. After 20 failures in a row, for example while drawing, the plugin stops on this screen, with a notice and an entry in `map.plugins.errors` of `get_state`. Saving a fixed version loads it again.
- To measure times, use `import { perfStart, perfAdd } from '/app/perf.js'` (AI agents read them with `get_perf`).

## Text in several languages

Write the text shown on the screen in English in the program, and the Japanese in the table `locales/table.json`.

```js
import { textFor } from '/shared/t.js'; // '../../shared/t.js' in server.js

const { t, tn } = textFor(import.meta.url);
notify(t('Saved “{name}”', { name }));
```

```json
[
  {"en":"Saved “{name}”","ja":"「{name}」を保存しました"},
  {"en":"{count} files","enOne":"{count} file","ja":"{count} 件のファイル"}
]
```

- Also write `name` and `description` in `plugin.json` in English, and add the Japanese to the same table.
- `api.h` remembers the texts it shows and changes them when the user switches the language. For an existing element, use `setText(el, t('…'))` or `setAttr(el, 'title', t('…'))` from `/app/textplace.js`. Text joined to other strings, as in `'📄 ' + t('…')`, changes only when it is drawn again.
- The result of `t` becomes text in the current language when it is shown. Do not compare or store it. Use fixed names for that.
- Afterwards, `node tools/check-text.mjs` reports text missing from the table, unused rows, and text written directly. A plugin without a table also works (its English text is shown).

## server.js (server part)

```js
// plugins/my-feature/server.js (the core loads it again after a change; the browser does not reload)
export default function (api) {
  const { walk, findNode } = api.model; // from shared/model.js
  // Tool for AI agents: they list it with plugin_tools and call it with plugin_call { plugin: "my-feature", tool: "count", args }.
  // The screen uses api.callTool('count', args)
  api.tool({ name: 'count', description: 'Count the nodes', params: { id: { type: 'string' } },
    run: (doc, args, ctx) => { let n = 0; walk(doc.root, () => { n++; }); return { nodes: n }; } });
  // Tools with mutates: true can change the map (can be undone; the history shows "plugin ID:tool name")
  // Information added to plugins.<plugin ID> in the result of get_node
  api.nodeInfo({ id: 'info', run: (doc, node, ctx) => ({ length: node.text.length }) });
  // Basic tools that AI agents always use can be called by their own names with expose: true (without plugin_call, like add_ref).
  // They enter the tool list of AI agents when the core starts (saving a file in server/core/ restarts it). In maps where the plugin
  // is off, they fail with an error that says so
  // api.tool({ name: 'my_basic_tool', expose: true, ... });
  // Add entries to map in get_state (keep them small, because AI agents read them every time)
  // api.stateInfo({ id: 'info', run: (doc, ctx) => ({ myItems: [] }) });
  // Add lines to the state attached for AI agents (<mindmap-state>, with every message). ctx.once(key, contents) is true only the first
  // time in an AI session and when the contents changed, so that the same text is not sent every time (true again after the
  // conversation was compacted)
  // api.context({ id: 'info', run: (doc, ctx) => ({ head: ctx.once('list', list) ? ['List…'] : ['List: unchanged'], tail: [] }) });
  //   everyAI: true also gives head to AIs without this attached state, with their first get_state (server/mcp.js)
  // Tools whose arguments must not be written down: private: true (with expose). The history of operations leaves their
  // arguments out, and batch does not run them. Return problems as a result instead of throwing
  // api.guard({ id, run: (doc, args, ctx) => { … } }): refuse a change by an AI to a map by throwing (doc is null for a new map)
  // Also available: api.files (resolving paths, file status, reading text; server/core/refs.js) and api.root (folder of the app)
  // Add branches kept outside the map to Recall (filter.deep), such as the deep layer of plugins/memory/.
  // On the screen, provide api.service('deepNodes', { load, restore })
  // api.extraNodes({ id: 'deep', run: (doc, ctx) => [{ id, node, parentId, parentPath, index }] });
  // api.core.openable(link): whether this map may open the place (references, links on nodes and what is inside, backups).
  //   Check it before passing the contents of a file to the screen
  // api.core.pluginState(id): reads the plugins once and returns map data → whether the plugin runs there. Use it for many maps
  // api.core.call(tool, args, actor, locale) / api.core.log(type, contents) / api.core.activeMap(): call tools of the app and record events
  // (get_events, api.on('events') on the screen) outside a tool, after asynchronous work has ended. runner/ writes its results this way
}
```

- All tools and information work only in maps where the plugin is on (elsewhere, plugin_tools does not list them and plugin_call fails).

## auto.js (automation)

Work triggered by data changes or times belongs in `plugins/<name>/auto.js`. It runs in a separate process from the core (`server/core/autohost.js`), so that saving and undo keep working even if it stops or hangs.

```js
// plugins/my-feature/auto.js (loaded again after a change)
export default function (ctx) {
  // When data changes (waits for a pause and combines the changes). ev = { map, ids: changed nodes, actors, top, chain }
  ctx.onChange({ wait: 400 }, async (ev, { call }) => { const doc = await call('get_map', {}); /* … */ });
  // At intervals (at least 10 seconds: "30s" "5m" "1h")
  ctx.every('5m', async ({ call }) => { /* … */ });
  // ctx.call(tool, args): tool of the app, for the open map. ctx.callOwn(tool, args): tool in server.js of this plugin
  // ctx.settings() / ctx.log('…') / ctx.fetch(url) / ctx.onDispose(fn)
}
```

- Only plugins that are on in the map open on the screen run. They stop when another map opens, and start again for that map.
- To change the map, list `map-write` in `permissions` of plugin.json, and let the user permit it on the screen (AI agents cannot). `ctx.fetch` needs `network`. The screen can show frames only from the app itself, so an iframe of another site stays empty. Permissions are a promise and do not confine the code of a plugin, so install only plugins you trust.
- Changes by a plugin have the actor "plugin:<plugin ID>" and are not in the undo history (Ctrl+Z). A plugin's own changes do not trigger its onChange, and chains of changes between plugins stop after 5. Each run is stopped after 15 seconds, and the plugin stops after 5 failures in a row (it starts again when auto.js, its settings, or its permissions change).
- A tool in server.js with `derived: true` writes only calculated values, such as formula results in meta.calc, and callOwn can use it without a permission (it must not change the user's data).
- Only tools for the map (get_map, set_meta, batch, and so on) and the plugin's own tools in server.js can be called, not undo / redo, turning plugins on or off, or the settings for opening files.

## Included plugins

| Folder | Name | Contents |
|---|---|---|
| `image/` | Pinned images | Shows the image below the text of a node whose image link is pinned (a sample for frames) |
| `mermaid/` | Mermaid diagrams | Draws diagrams in nodes with the tag `図/種類` (Mermaid source, templates, flowcharts, mind maps, pie charts, Gantt charts, timelines). The library is in `mermaid/vendor/` (MIT) |
| `formula/` | Formulas | Calculates formulas in tag values that start with "=" and shows the results with Σ on the chips (api.compute), suggests formula parts (api.inputAssist), and adds plugins.formula.calcTags to get_node (server.js). When off, formulas are plain text |
| `markdown/` | Markdown | Opens local Markdown and text files in a window for reading and copying, and shows them in the node when pinned under Link in the metadata panel. Local text files are recognized by their contents (UTF-8, UTF-16 with BOM, Shift_JIS, up to 1 MB). Markdown on the web needs a URL that the browser can read. Also draws the text of the tag `図/Markdown`. `図/幅` sets the width and `図/高さ` the maximum height |
| `comments/` | AI comments | Adds unsent comments to nodes, groups, tags, references, and screen items, and sends them to the AI together after a review. The field itself is the shared part app/commentbox.js. The plugin stores comments for each kind of target (storeFor in pickers.js) and provides the windows, 💬 buttons and marks, confirmation screen, sending at once, presets, the AI tools comment_node / remove_comment / clear_comments / list_comments / set_comment_presets (called by their own names), map.pendingComments of get_state, and the number of unsent comments in the attached state |
| `gauge/` | Value bars | Shows tags of the types percent (0 to 100) and bar (relative to the largest value in the map) as small bars with a number. Settings: limits and colors |
| `files/` | Map files | Manages the files in the data folder maps/<map name>.data/: value field for tags of the file type, list, create, edit, rename (asks whether to update the tags that use the file), and delete (with a backup). Supplies these functions to Internal files on the References tab with service("files"), and shows its own Files tab only in maps where the references plugin is off |
| `runner/` | External programs | Runs registered programs (EXE, PowerShell, Python, Node, batch) asynchronously in a separate process (host.js) and writes their JSON results to the map. Programs are registered as references with the program role, or for this computer (state/runner.json). Only the user can approve them on this computer, and changes to the file or settings need a new approval. Triggers: ▶ on a node (tag `実行/プログラム`), context menu, References tab, data changes and times (auto.js), and AI agents (run_program). Supplies its section on the References tab with service("runner"). Samples are in samples/, and runner/README.md explains how to write programs |
| `html/` | HTML viewer | Runs HTML from the tag `図/HTML` (or from a file in the data folder, if the tag has the file type) in an isolated frame inside the node (iframe without external loading). It uses window.mindmap (data, onData, call, select, theme), and can write only to this node and its descendants while the user acts inside the frame (can be undone) |
| `refs/` | References | Files and folders linked to the map: References tab in the left panel, the AI tools list_refs / read_ref / add_ref / update_ref / move_ref / remove_ref (called by their own names), map.refs of get_state, and the state attached for AI agents (list of references and contents of README references, left out after the first time in a session if unchanged) |
| `explorer/` | Files view | Lists the files related to the map (references, links on nodes, internal files), including subfolders, with search, filters, and preview. AI tool scan_files (server.js). Example of filterTarget |
| `share/` | Import from GitHub | Shows the maps and text-only skills shared in a public GitHub repository, and imports the ones the user chooses. logic.js makes them harmless (tests in test/unit/share.test.mjs), judge.js checks skills with an AI without tools, and server.js holds the state that the window and the AI in the terminal operate together. Off by default; needs permissions |
| `hearing/` | AI Hearing | An AI in the AI panel interviews the user about a node, with choices in a window, and applies the result with the ordinary tools. server.js keeps each conversation in the data folder (maps/<map name>.data/hearing/), logic.js limits what the AI receives (tests in test/unit/hearing.test.mjs), and window.js is the window |
| `memory/` | Memory layers | Moves unused branches to the deep layer (maps/<map name>.data/deep/) and keeps the surface light without deleting anything. Tag `記憶`, tidying, Memory tab, originals of knowledge, and the AI tools memory_status / memory_sink / memory_surface / memory_gather / deep_search / deep_read (server.js). Decisions shared by the screen and the server are in logic.js |
| `personal/` | Personal map | One ordinary map (settings.home) that AIs keep for each other about where the work stands. Gives every AI the part about its work map at the start (api.context with everyAI), tells which statements may be outdated, searches by several wordings (personal_read, called by its own name; logic.js), and stops AIs that copy it into another map (api.guard). On the screen: a button that asks AI to rearrange it, and buttons that open originals. On by default |
| `similar/` | Similar nodes | Finds nodes with similar contents (similar_nodes in server.js, a section in the metadata panel, and the context menu) |
| `analysis/` | Branch analysis | Shows the breakdown of tags in the ▽ window while filtering, and as bars on the map. In maps where it is off, ▽ only filters by text |
| `overview/` | Overview | Divides the map view and shows a small image of the whole map (Overview in the toolbar). Fast drawing (in its row on the Display tab, on by default) draws large maps on a canvas from layoutSnapshot of the map view |
| `language/` | Display language | Selection of the display language in the toolbar (`ui.language`). In maps where it is off, the language stays as it is. The first language comes from `language` in `config.json` |
| `layout-left/` | Left-facing tree | Layout that grows to the left |

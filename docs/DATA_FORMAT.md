# Data format

Each map is one file, `maps/<map name>.json` (UTF-8, indented by 2 spaces, so that Git differences are easy to read).

Some names in the data are Japanese words that do not depend on the display language, such as `重み` (weight) and system tags starting with `システム/`. `shared/reserved.js` lists all of them. The English screen shows them under English names, such as `Weight`, and the map tools accept these names too, but files always contain the Japanese ones. Your own tags and values can have any name in any language.

## Whole file

```json
{
  "format": "aimm/2",
  "id": "unique ID of the map",
  "title": "title of the map",
  "schema": { "attrs": {
    "Important": { "color": "#dc2626", "icon": "⭐" },
    "Plan/Priority": { "type": "number", "show": true },
    "Plan/Owner": { "type": "text", "show": false },
    "Status": { "type": "select", "options": ["To do", "In progress", "Done"] }
  } },
  "root": { …root node… },
  "groups": [ { "id": "…", "name": "Research phase", "kind": "boundary", "color": "#f59e0b", "nodeIds": ["…"] } ],
  "relations": [ { "id": "…", "from": "node ID", "to": "node ID", "label": "uses the results" } ],
  "views": [ { "id": "…", "name": "Important only", "view": "table", "layout": "mindmap", "filter": { "tags": ["Important"] }, "sort": { "by": "attr:Plan/Priority", "dir": "desc" } } ],
  "refs": [ { "id": "…", "path": "C:\\Users\\…\\spec.md", "kind": "file", "role": "readme", "title": "spec.md", "description": "Basis of this map", "addedAt": "…", "addedBy": "user" } ],
  "settings": {}
}
```

## References (`refs`)

Files and folders linked to the map (they stay where they are and are not copied; the entry is omitted in maps without any).

| Entry | Contents |
|---|---|
| `path` | Absolute path (a relative path written by hand is relative to the folder of the app) |
| `kind` | `file` or `folder` |
| `role` | `readme` (basis for the work, which AI agents always read) / `skill` (instructions that AI agents read and follow for matching work) / `source` (material to turn into a map or to change when asked) / `program` (program run by the external program plugin) |
| `title` / `description` | Displayed name / what it is and when to use it (helps AI agents decide; without one, the first heading of the file or similar is used) |
| `run` | (role `program`) Run settings `{ args: [argument…], input: "node"\|"branch"\|"map"\|"none", cwd: "program"\|"data", confirm, scope: "map"\|"branch"\|"none", timeout: seconds, button, ai, when: "Status=Done", every: "30m", daily: "09:00" }`. AI agents can change them with set_program, which cancels the approval on this computer |

By hand, just the paths are enough, as in `"refs": ["C:/docs/spec.md"]` (the rest is filled in when the file is read, with the role `source`).

Internal files (files in the data folder `maps/<map name>.data/` of the map) are listed from the folder each time and normally not recorded. Only those with a role, description, or comment are recorded as `{ "internal": true, "path": "html/progress.html", "id": "file:html/progress.html", "title": "html/progress.html", "role": "internal" | "readme" | "skill" | "source" | "program", "description": "…" }` (`path` is relative to the data folder and determines `id` and `title`; the record disappears when it returns to the defaults: role internal, no description, no comments).
Backups made before an AI agent changes a reference file are in `backups/` (not in Git), listed in `backups/index.json`.
Records of the external program plugin (`plugins/runner/`) for this computer are in `state/runner.json` (programs registered for this computer `programs`, approvals `approvals` with fingerprints of the program file and run settings, `maxParallel`, `python`) and `state/runner/` (records of runs `runs.json`; input, result, and output of each run `runs/<ID>/`). Neither is in Git.
The servers of network locations that the user has opened (`server/core/network-paths.js`) are in `state/network-hosts.json`. Links and references on other servers are not read until the user opens one.
The folder lists that the Files view (`plugins/explorer/`) has read (names, sizes, and modification times, without contents) are in `state/explorer.json` (the 30 most recent folders; if you delete it, it is made again).
The personal map (`plugins/personal/`) is an ordinary map with `plugins.personal.settings.home: true`. On its nodes, `根拠` has the originals, one per line (`map name#node ID`, for which the last six or more characters of the ID are enough, or `file:path`), and `根拠/本人の言葉` the words of the user. On a main branch, `根拠/見渡した日時` has the time until which an AI looked through a map for topics that are not in the personal map yet, one map per line (`map name#date`). `気づき` marks an observation of an AI, which is not a fact and not part of the overview (any value). The line with the name of the personal map itself in `根拠/見渡した日時` is the time until which an AI looked at the observations together. When a statement was last checked follows from the history of its node. `state/personal.json` remembers that this computer has had a personal map, so that AIs do not make a new one on their own after the user deleted it. `settings.overview` limits the characters that AIs get at the start (2000).

## Nodes

```json
{
  "id": "01JCXK…",
  "text": "displayed text",
  "note": "note",
  "notePinned": true,
  "textPinned": true,
  "link": "https://…",
  "linkPinned": true,
  "collapsed": false,
  "comments": [ { "id": "…", "text": "More detail, please", "at": "…", "by": "user" } ],
  "side": "left or right",
  "style": { "color": "#2563eb", "shape": "box or pill" },
  "meta": {
    "system": {
      "createdAt": "2026-11-17T03:16:27.968Z", "updatedAt": "…",
      "createdBy": "user", "updatedBy": "ai:claude",
      "revision": 3,
      "history": [ { "at": "…", "by": "user", "change": "text" } ]
    },
    "attrs": {
      "Important": true,
      "To check": 0.3,
      "Plan/Priority": 0.8,
      "Plan/Owner": "Alex",
      "重み": 0.7
    },
    "vector": { "model": "any model name", "values": [0.1, 0.2] }
  },
  "children": [ …child nodes… ]
}
```

- `id`: ULID, unique everywhere and sorted by creation.
- `note`, `link`, and `comments` are omitted when empty.
- `textPinned`: shows the full text on the map. `style.textW` / `style.textH` (px) hold its size if it was changed with the handle in the lower-right corner.
- `linkPinned`: shows the linked image, Markdown, or text file in the node.
- `side`: only for branches directly below the root node (automatic if omitted).

| Entry | Set by |
|---|---|
| `id`, `meta.system` (when and by whom it was created and updated, revision, latest 20 changes) | Recorded automatically |
| `meta.attrs` (including icons, which are tags whose name is only an emoji, such as `"⭐": true`) | Edited freely by users and AI agents |
| `meta.calc` / `meta.calcErrors` | Formula results and the reasons for errors, saved automatically |
| `meta.vector` | Calculated simply from the text if omitted (not saved). AI agents can set their own values |

Creators and editors are `user` (the screen), `ai:<name>` (an AI agent), `plugin:<plugin ID>` (automation of a plugin), `external` (the JSON file was edited directly), or `system`.

`comments` holds drafts of comments to AI (only while unsent; sending them removes them). Presets are stored in `settings.commentPresets` (array of strings; the standard presets if omitted).

Other things can have comments in the same form: groups in `groups[].comments`, references in `refs[].comments`, tags in `attrComments` (`{ "tag": [comment] }`, at the top level because tags also work without a definition; `rename_attr` / `remove_attr` move or delete them too), and screen items in `uiComments` (`{ "place": [comment] }`, places clicked in comment mode; each comment has `about`, the state when it was added `{ where, item, part, value, lines, tooltip, placeholder, windowNote, node: {id, text}, code, texts: [{en, file, area, role}] }`; `texts` is the English source of up to 3 clicked texts). Presets for these are in `settings.commentPresetsFor` (`{ "group": [...], "attr": [...], "ref": [...] }`).

## Attributes (one mechanism for tags, weights, and fields)

`meta.attrs` maps names to values. Tags and fields are the same thing and differ only in their values and display settings.

| Value | Meaning | On nodes by default |
|---|---|---|
| `true` | Tag without a value | Shown |
| Number | Weighted tag (each tag has its own weight) | Shown |
| Text, date, boolean, array | Field | Hidden |

- Names of the form `parent/child` make levels, such as `Plan/Priority`. Filtering with `tags: ["Plan"]` includes `Plan` itself and everything below it.
- The weight of the whole node is the attribute `重み` (`meta.weight` of the earlier format is moved there).
- Definitions (`schema.attrs`) are optional. They can have `type` (`number` `text` `longtext` `date` `boolean` `select` `list` `percent` `bar` `file`; automatic if omitted), `show` (`true` = always shown / `false` = always hidden / omitted = follows the display rules below), `color`, `icon` (label icon, one emoji; the chip becomes "⭐ Important"), `options`, `optionColors` (color of each value of a `select`, such as `{"Done": "#16a34a"}`, for the value part of the chip), `label`, and for numbers `step`, `min`, and `max`.
- **Icons are tags.** A tag whose name is only an emoji, such as `"⭐": true`, is an icon, and only the emoji appears before the node text (whatever the display rules; only `show: false` of its definition hides it).
- Formulas (like cells in Excel): a tag value of the form `"=…"` is a formula for that tag on that node, such as `"Hours": "=sum(desc, [Hours])"`. The value stays the formula, and the result is saved separately in `meta.calc`.
  - Functions: sum, avg, max, min, count, and ratio. Scopes: desc (descendants), children, filtered, and all. The four arithmetic operations work too. Japanese names (`合計`, `子孫`, and so on, see CALC_FUNC_NAMES and CALC_SCOPE_NAMES) are equivalent.
  - `[Tag]` is the value on this node. `[Tag@親]` (parent), `[Tag@Node name]`, `[Tag@中心]` (root), and `[Tag@#ID]` are values on other nodes, and `sum(desc, [Tag@Node name])` covers the descendants of that node. Missing values are 0.
  - desc, filtered, and all collect the nearest values on each branch: a node with a value (entered or calculated) contributes it and is not searched further, and a node without one is searched further down. Subtotals are therefore used where they exist, and nothing is counted twice at any number of levels. children collects only the values of direct children, including results.
- Display rules (whether chips appear on nodes, one set per map) are `settings.showRules` (array) and `settings.showFallback` (`"show"`; hidden if omitted). `show:false` in a tag definition always hides. Then the rules are checked from the top, and the first match decides. If none matches, `showFallback` applies. Tags with `show:true` are shown even if they would be hidden.
  One rule: `{ id, target, when, depth, branch, show, as, on, off, note }`. `target` is `{"kind":"all"}` / `{"kind":"type","type":"flag|valued|number|text|date|select|list|boolean"}` (`valued` = all with a value) / `{"kind":"tag","key":"Status","sub":false}` (`sub:false` excludes the levels below). `when` is an array of conditions that must all hold (`op`: `eq` `ne` `has` `nhas` `gte` `lte` `gt` `lt`, `empty` = no value, `filled` = has a value; `value` of `eq` `ne` `has` `nhas` can contain several values separated by ","). `depth` is `{min,max}` (root = 0), and `branch` limits the rule to a branch. `show:false` hides. `as` is the form (`value` `name` `dot`; name and value if omitted), `on` when it appears (`selected` `hover`; always if omitted), and `off:true` disables the rule for now.
  Maps without `settings.showRules` use rules made from the earlier form (`settings.attrAutoShow`, an array of types shown automatically; tags without a value and numbers if omitted). The tools are `get_show_rules` / `set_show_rules`.
- System tags follow from the position of the node and the automatic records (`meta.system`). They are not stored in the file but calculated when needed (`computeSystemAttrs` in shared/model.js), and `set_meta` and others cannot add or remove them. They work in filters (`attrs`, `tags`), sorting (such as `attr:システム/階層`), and display rules (target: system tags, or chosen by name).

  | Tag | Value |
  |---|---|
  | `システム/階層` | Level (root = 0) |
  | `システム/親` | Text of the parent. The filter `システム/親 = X` matches the parent node X itself |
  | `システム/子` | Number of children |
  | `システム/兄弟` | Number of siblings, including the node |
  | `システム/兄弟の順番` | Position among the siblings |
  | `システム/親子` | Array with the text of the parent and, if it has children, of the node itself. `= X` matches X and its children |
  | `システム/枝` | Array of the texts from the node up to the root, starting with the node. `= X` (node ID or text) matches X and all its descendants. With several `=` conditions, a node in any of the branches matches (condMode combines them with other conditions), and `ne` excludes a branch |
  | `システム/更新` | Array of all periods that apply, such as `["1時間以内","今日","今週","今月"]` (within an hour, today, this week, this month) |
  | `システム/更新日時` `システム/作成日時` | When it was updated and created, as "YYYY-MM-DD HH:MM" in local time (sorting uses the original time) |
  | `システム/更新者` `システム/作成者` | Who updated and created it, such as `ユーザー` (user) or `AI(claude)` |
  | `システム/ID` | ID of the node |

  For `システム/子` and `システム/兄弟`, a number in the condition is compared with the number, and a node text X matches the children of X (clicking a name filters by the node's own text for children, and by the text of the parent for siblings).
  Display rules for all tags or for types do not apply to system tags, and they are hidden if no rule matches. The standard rule that shows the update tag only on recently changed nodes is at the top of the list until the rules are first saved (after that, `settings.sysRulesInit: true` makes the list apply as it is).
- AI tools such as `set_meta` also accept nested objects like `{"Plan": {"Priority": 0.8, "Owner": "Alex"}}`. They are saved under flat names such as `Plan/Priority`. `"_"` stands for the value of the parent itself (`{"Plan": {"_": true, "Priority": 0.8}}`). `attrsTree` of `get_node` is the nested form.

## Short form for writing by hand or by AI

When you write a file directly, the minimum is enough. Missing parts (IDs, system information, and so on) are filled in when it is read.

```json
{ "title": "Travel plan", "root": { "text": "Travel plan", "children": [
  { "text": "Destination", "tags": ["✈️", "To discuss"], "children": [ { "text": "Kyoto" }, { "text": "Kanazawa", "attrs": { "Fit": 0.7 } } ] },
  { "text": "Budget", "attrs": { "Plan": { "Limit": 100000 } } }
] } }
```

`tags` / `attrs` directly on a node are moved to their proper place. Icons of the earlier form (`icon` / `icons` / `style.icon`) become icon tags, such as `"⭐": true`.
`meta.tags` / `meta.weight` / `meta.custom` / `style.icon` / `schema.fields` of the earlier format (`aimm/1`) are also converted when the file is read.

## Filters

`query_nodes`, `ui_set_filter`, and saved views share this form. Nodes that match all the given conditions are included.

```json
{
  "text": "text to find", "tags": ["Important", "Plan"], "tagMode": "any or all", "condMode": "all or any",
  "createdBy": "user", "updatedBy": "ai:claude",
  "createdAfter": "2026-11-01", "createdBefore": "…", "updatedAfter": "…", "updatedBefore": "…",
  "hasNote": true, "groups": ["group ID or name"],
  "facets": { "Status": ["Waiting", "To do"], "Area": ["Development"] },
  "attrs": [ { "key": "Plan/Priority", "op": "gte", "value": 0.5 }, { "key": "Plan/Owner", "op": "eq", "value": "Alex" } ],
  "deep": "true for surface and deep layer, only for the deep layer alone (surface only if omitted); deep branches appear at their original places",
  "near": { "id": "ID of the origin", "up": "levels up (0 or more, or all for the whole map)" },
  "when": "2026-11-28 or 2026-11-28T14:23", "span": "days (30), 15m, or 3h", "asOf": "2026-11-28T14:23 (when recent was chosen)",
  "dateBy": "updated (default), created, or either", "limit": 50,
  "mode": "only (matches only, without parents), hide (matches and parents, default), kids (also parents and descendants, dimmed), dim (everything, dimmed), or mark (everything as usual)",
  "hl": "true outlines the matches in color (with any mode; if omitted, only with mark)",
  "hlColor": "color of the outline, such as \"#f59e0b\" (yellow if omitted)"
}
```

`facets` are the conditions made by clicking values in branch analysis: values of the same tag match any, and different tags must all match (`"（なし）"` stands for nodes without a value, `"（あり）"` for tags without a value; system tags work too). `tags` matches nodes with an attribute of that name or below it. `attrs` compares values with `op` `eq` `ne` `gt` `gte` `lt` `lte` `contains` `exists` (a tag without a value counts as 1).

`near` `when` `span` `asOf` `dateBy` `limit` are the conditions of Recall (calculated in `shared/recall.js`):

- `near` is the origin, and `when` is the center of the period.
- `span` is the width around `when` or the origin. Without both, it counts back from `asOf`, or from now. With only `when`, it is 3 days either side. A number counts whole days (0.5 = that day only), and `"15m"` `"3h"` count minutes and hours (`"0m"` = that minute only).
- `dateBy` chooses the date that `when` and `span` use. `limit` is the number of nodes from the top of the order, not counting the origin.
- There is one date condition: with `updatedAfter` / `updatedBefore` (or `created…`, `either…`), `when` and `span` are not used. `YYYY-MM-DD` covers from the start to the end of that day, and `YYYY-MM-DDTHH:MM` that minute, in the time zone of the computer.
- A filter with only `deep` or `dateBy` counts as having no conditions.

## Filters for branches (screen state)

These are in the screen state (`ui` of `get_state`), not in the map file.

- `ui.filter`: filter for the whole map
- `ui.branchFilters`: `{ "node ID": filter }`, which applies only to the descendants of that node, in the same form as above
- `ui.recentFilters`: recent filters (newest first, at most 8)
- `ui.fileView`: display settings and selected file of the Files view (see Files view in AGENTS.md)

## Sorting

`{ "by": "text | createdAt | updatedAt | children | attr:<attribute>", "dir": "asc | desc" }`

With an origin, `"by": "near"` (strongest connection first) is also available.

Arrange (display only; `ui_set_sort` and saved views): with `levels` and `nest` added to the form above, nodes are shown in nested groups (calculated in `shared/struct.js`).

```json
{ "levels": [ { "by": "updatedAt", "scale": "week" }, { "by": "attr:Status" } ], "nest": true }
```

`by` is `updatedAt`, `createdAt`, `branch` (original branch), or `attr:<tag>`. `scale` is `year` `month` `week` `day` `hour` for times and date tags, `"1"` to `"6"` (level) for the original branch, and `"3"` `"5"` `"10"` `"all"` (number of ranges) for number tags. Collapsed groups are in the screen state `ui.structClosed`.

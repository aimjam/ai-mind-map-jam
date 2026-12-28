# External programs (plugins/runner/): how to write programs, and the rules

This plugin runs registered programs (EXE files and scripts) as separate processes, from nodes or the References tab, and writes their results to the map.
AI agents that create or change programs must follow this document.

## 1. Registration and approval

- There are two kinds of registration.
  - **For this map**: give a reference (an external file, or an internal file in the data folder `maps/<map name>.data/`) the program role (`program`). The run settings are stored in the map.
  - **For this computer**: register the program under This computer on the References tab (`state/runner.json`, not in Git). Only the user can add or remove these, on the screen.
- **Only the user can approve a program for this computer**, on the screen (AI agents cannot). An approval covers the contents of the program file together with the run settings, and **a change to either cancels it**. The user is then shown the contents and asked again at the next ▶.
  - So if an AI changes the contents or settings of a program, neither runs nor test runs work until the user approves it on the screen. Tell the user about it.
- Supported types and how they run:

| Extension | How it runs |
|---|---|
| `.exe` `.com` | Directly |
| `.ps1` | `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File` |
| `.py` | `python -X utf8` (Settings… in the list of runs sets the location of Python) |
| `.js` `.mjs` `.cjs` | Node of this app |
| `.bat` `.cmd` | `cmd /d /s /c` (arguments and paths cannot contain `& \| < > ^ % ! "` or line breaks) |

## 2. Run settings (`run` of `set_program`; AI agents can change them too, which cancels the approval)

| Setting | Meaning |
|---|---|
| `args` | Arguments (array, one per entry). Placeholders: `{{文字}}` text, `{{全文}}` full text, `{{ID}}`, `{{メモ}}` note, `{{リンク}}` link, `{{タグ:Name}}` tag value, `{{タグ:Name\|default}}`, `{{マップ}}` map, `{{置き場}}` data folder, `{{入力}}` input JSON file, `{{結果}}` file for the result, `{{実行ID}}` run ID |
| `input` | Input data: `node` = this node only (without children) / `branch` = node and descendants / `map` = also the whole map / `none` = nothing |
| `cwd` | Working folder: `program` = folder of the program / `data` = data folder of the map |
| `scope` | Where results can apply: `map` = whole map / `branch` = only in the branch of the calling node / `none` = nowhere (only recorded) |
| `timeout` | Time limit in seconds (5 to 3600, 300 by default) |
| `confirm` | Ask each time before a manual run (on by default). While it is on, automatic triggers and AI agents cannot run the program |
| `button` | Show it in the context menu of nodes |
| `ai` | AI agents may run it (only if `confirm` is off) |
| `when` / `every` / `daily` | Automatic triggers: a tag value newly matches a condition (such as `Status=Done`) / interval (`30m` `2h`) / time of day (`09:00`). Only for the map open on the screen |

The tag `実行/プログラム` on a node (value = short name of the program, several separated by `,`) shows a ▶ button on its chip.

## 3. What a program receives

- **Standard input** and the file named by the environment variable **`MINDMAP_INPUT`** (JSON in UTF-8, the same contents):

```json
{
  "version": 1, "runId": "…", "map": "map name", "trigger": "button | menu | card | ai | change | every | daily",
  "program": { "id": "…", "name": "…" },
  "dataDir": "absolute path of maps/<map name>.data",
  "resultFile": "file for the result (same as MINDMAP_RESULT)",
  "node": { "id": "…", "text": "…", "note": "…", "link": "…", "attrs": { "tag": "value" }, "calc": { }, "children": [ /* only if input is branch or map; nested in the same form */ ] },
  "root": { /* only if input is map: the whole map */ }
}
```

- Environment variables: `MINDMAP_MAP` `MINDMAP_NODE_ID` `MINDMAP_RUN_ID` `MINDMAP_INPUT` `MINDMAP_RESULT` `MINDMAP_DATA_DIR` `MINDMAP_TRIGGER` `MINDMAP_PROGRAM` (and `PYTHONIOENCODING=utf-8` `PYTHONUTF8=1` for Python)
- If `input` is `node`, `node.children` is **missing** (not an empty array). A program that uses the children should then end with a message that asks to set the input data to the node and its descendants (see the samples).

## 4. Returning results (to change the map)

Return JSON in one of the following ways. It is written to the map as a single change (manual runs can be undone with Ctrl+Z; automatic ones are not in the undo history).

1. Write it to the file named by the environment variable `MINDMAP_RESULT` (most reliable; use this for PowerShell)
2. Print lines that start with `@mindmap {…}` (any number; other output is only logged)
3. Make the whole output JSON

```json
{
  "node": { "text": "…", "note": "…", "link": "…", "attrs": { "Count": 3, "Tag to remove": null }, "addTags": ["⭐"], "removeTags": ["Old"] },
  "children": ["Child 1", { "text": "Child 2", "tags": ["⭐"], "attrs": { "Owner": "Alex" } }],
  "ops": [{ "tool": "set_meta", "args": { "id": "node ID", "attrs": { "Status": "Done" } } }],
  "notify": "message on the screen",
  "level": "info | success | warn | error"
}
```

- `node` changes the calling node, and `children` adds nodes below it (both only if the program was started from a node).
- Tools allowed in `ops`: `add_node` `add_outline` `update_node` `set_meta` `delete_node` `move_node` `sort_children` `set_collapsed` `add_relation` `create_group` `define_attr` (same arguments as the map tools, up to 500 entries).
- If the scope is the branch, each entry needs a node ID (`id` / `ids` / `parentId` / `from` / `to` / `nodeIds`), which must be the calling node or a descendant. `define_attr` is not allowed.
- An exit code other than 0 counts as a failure, and nothing is written to the map.

## 5. Encodings and limits

- **PowerShell 5.1**: save scripts as UTF-8 with BOM. Read the input with `Get-Content -Raw -Encoding UTF8 $env:MINDMAP_INPUT | ConvertFrom-Json`, and write the result with `[IO.File]::WriteAllText($env:MINDMAP_RESULT, $json, (New-Object Text.UTF8Encoding $false))`. `@($null).Count` is 1, so do not count something that is missing.
- **Batch files**: save them in the system code page, such as Shift_JIS for Japanese (Edit… on this screen opens only UTF-8, so use an editor such as Notepad).
- stdout and stderr are kept up to 1 MB each, and are read as UTF-8, or as Shift_JIS if that fails.
- By default, 3 programs run at the same time, and others wait. When the time limit is reached, the program is stopped together with its child processes.

## 6. Test runs

- Use `run_program { program, nodeId, test: true }`, or 🧪 Run test on the confirmation screen. The program really runs, but **nothing is written to the map**.
- `plugin_call { plugin: "runner", tool: "get_run", args: { id } }` returns `checks` (possible problems), `preview` (what would change), `result` (the returned instructions), and `stdout` / `stderr`.
- AI agents can start runs and test runs only for programs that are approved, with `confirm` off and `ai` on. Otherwise, ask the user to press 🧪 Run test on the confirmation screen.

## 7. Steps for AI agents that create or fix a program

1. Check the current settings with `list_programs`, and the latest runs and test runs (error output, checks) with `plugin_call` of `list_runs` and `get_run`.
2. Read the program file. Before changing it, call `backup_file` (automatic for Edit / Write of Claude Code).
3. Fix it. If the problem is a setting (input data, scope, arguments, and so on), change it with `set_program` (consider this before changing the program).
4. Check it with a test run (if you cannot start it, ask the user to press 🧪 Run test on the confirmation screen). Explain that changing the contents or settings cancels the approval.
5. Tell the user in their language what you changed and how the test went.

Samples in `plugins/runner/samples/`: count-children.ps1 (PowerShell, result file), count-chars.py (Python, `@mindmap` lines), and stamp.js (Node, whole output as JSON)

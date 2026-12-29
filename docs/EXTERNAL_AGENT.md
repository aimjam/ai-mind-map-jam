# Guide for AI agents in other folders

This document is for AI agents that work **outside the folder of the mind map app** (in the folder of another project) and read or change its maps.
If the user gives you this file and asks you to use the mind map, follow it. Reply in the user's language and avoid technical terms.

- **App folder** = the folder above the `docs` folder that contains this document, written `<app folder>` below. Replace it with the real path, and put it in quotes in commands because it may contain spaces.
- The app must be **running on the same computer** (`http://localhost:4518`, or the `port` in `<app folder>/config.json`). If a tool answers that it cannot connect, ask the user to start it with `start.bat` (Windows) or `./start.sh` (macOS and Linux) in the app folder.

## 1. Connect

### A: MCP (recommended)

If your MCP settings do not have `mindmap`, get the user's consent and register it once in the current folder (you or the user can run the command). Reopen the AI command-line tool to use the tools.

| AI | Command |
|---|---|
| Claude Code | `claude mcp add mindmap -- node "<app folder>/server/mcp.js"` |
| Codex CLI | `codex mcp add mindmap -- node "<app folder>/server/mcp.js"` |
| Antigravity CLI | `agy mcp add mindmap node "<app folder>/server/mcp.js"` |
| Others | Register `node "<app folder>/server/mcp.js"` as an MCP server over standard input and output |

It is normal to be asked for permission each time a tool runs (settings that skip this apply only inside the app folder).

### B: Commands (if MCP is not available)

The same tools can be called from the shell. Results are JSON.

```
node "<app folder>/server/cli.js" tools          (list of tools and arguments)
node "<app folder>/server/cli.js" state          (current state, same as get_state)
node "<app folder>/server/cli.js" call get_outline '{"map":"map name"}'
```

Quote the JSON as your shell requires (in the Windows command prompt: `"{\"map\":\"map name\"}"`).

### C: Reading files directly (reading only)

Maps are in `<app folder>/maps/<map name>.json` (format: `DATA_FORMAT.md` in this folder), and the current state of the screen is in `<app folder>/state/session.json`. **Make changes with the tools of A or B, not in the files**, so that the screen and the undo history stay in step.

## 2. First steps

1. Call `get_state` (with about `events: 10`) to learn the open map, the selected node, and what the user just did.
2. If you do not know which map to use, see `list_maps` and ask the user.
3. Call `get_outline` (with `map`; for large maps `nodeId` for one branch or `depth`) for the structure and node IDs.
4. If `list_refs` (with `map`) has references with the role `readme`, read and follow them before you work.

**Give `map`, or set your work map.** Without `map`, tools use your work map: the map that was on the screen when the user asked you (or, if the app cannot tell when that was, when you called `get_state`). If the user assigns a map to you, call `set_work_map` with `map` once, and calls without `map` go there from then on.

Other AIs can work in the app at the same time (`list_agents`). Nodes can be locked by the user or by another AI. If a change is refused because of a lock, do not work around it, and tell the user. Lock nodes yourself (`lock_nodes`, with a short `reason`) only while others must not change them, and unlock them when you finish. `undo` works only for your own last change.

## 3. Reading (keep it small)

| To get | Tool |
|---|---|
| Structure and IDs | `get_outline` |
| Nodes that match conditions | `query_nodes` (tags, text, dates, and more) |
| One node (note, tags, history, children) | `get_node` |
| What changed and how | `node_changes` |
| JSON of the whole map | `get_map` is very large, so avoid it |

## 4. Changing

- Add: `add_node` (whole branches with nested `children`), `add_outline` (Markdown list)
- Change: `update_node` (text, note, link, color, collapsed), `set_meta` (tags: `attrs: {"name": value}`, `null` removes), `move_node`, `delete_node`
- Combine many changes with `batch`, which also makes them one step to undo.
- Before large changes (deleting or rebuilding much), call `git_checkpoint` and say what you will do.
- Changes appear on the screen at once. The undo history is shared, so the user can undo them with Ctrl+Z. To undo them yourself, use `undo` with `map`.
- Afterwards, showing the nodes with `ui_select` (`ids`: node IDs) helps the user. It works only in the map open on the screen. For another map, tell the user the text of the changed nodes instead of switching maps with `open_map`. Because it moves the view, tell the user first if they are working.
- Changes are recorded under the name of the AI, so the user can see who made them.

## 5. Do not

- **Do not change the app itself** (`app/` `server/` `shared/` `plugins/` `config.json` and others in the app folder). That is for the AI agent inside the app folder; tell the user to ask the AI on the right side of the app window.
- Use `restart_server` (stops the whole app), `delete_map`, `rename_map`, `git_restore`, and `restore_map` only when the user clearly asks for them.
- Tools for the screen only (such as `set_launch_settings` and `launch_path`) and turning on plugins that need permission return an error. Do not work around it; ask the user to do it on the screen.
- Comments for AI on nodes are drafts until the user sends them. Do not act on them. (How to read a sent request is in `<app folder>/AGENTS.md`.)

## 6. More

Details on tag hierarchies, formulas, diagrams, memory layers, references, and more are in sections 1, 2, and 2.5 of `<app folder>/AGENTS.md`. It is long, so search for what you need. Section 3, on changing the app, does not concern outside agents.

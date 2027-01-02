# AI Mind Map Jam

<img src="docs/images/logo.png" alt="AI Mind Map Jam" width="420">

**The mind map you build with AI. One map. Two minds.**

AI Mind Map Jam (AimJam for short) is a free, open-source mind map that AI agents can run, and even rebuild. Your usual AI command-line tool, such as Claude Code or Codex, runs right beside the map. It lays out its thinking where you can grasp it at a glance. You point, comment, and correct, and it knows which part you mean.

![Asking the AI to expand the selected node in order of preparation, and the AI adding five nodes](docs/images/demo.en.gif)

This is the real app, with Claude Code running on the right. The time spent waiting for the AI is shortened.

- **Just say “expand this.”** The AI knows which node you selected and what you just did, so you do not have to describe where to look.
- **AI edits work like your own.** They appear on the same map, Ctrl+Z undoes them, and the history shows who changed what and when.
- **Comment, then send.** Leave comments on nodes, tags, files, or even buttons on the screen, mark each one Ask, Edit, or Check, and send them together. Your words are kept apart from the map’s contents.
- **Let the AI ask you.** If you have a wish but no words for it yet, AI Hearing interviews you about a node, one question at a time, with answers to choose from. You decide at the end what goes into the map.
- **Several AIs, one map.** Run Claude Code and Codex side by side, each with its own task. Lock the parts that must stay as they are.
- **The app can change, too.** Ask for “turn nodes red when the due date is near,” and the AI edits the app’s own code. If it does not work out, go back through the history.
- **Free in price, in limits, and in shape.** There is no paid tier, account, or AI credit. The MIT license lets you turn it into the mind map that fits you. Your AI service has its own charges.

Maps are saved on your computer. When you ask an AI for help, the content it needs is sent to that AI service. You can also use the app as an ordinary mind map without any AI.

![A map with diagrams, calculations, and a table inside its nodes](docs/images/features.en.png)

## See it at work

<table>
<tr>
<td colspan="2" valign="top"><img src="https://github.com/aimjam/ai-mind-map-jam/raw/main/docs/gallery/voice-talk.gif" alt="You talk with Codex in the AI panel. While it speaks, it takes a node off the map, moves another to a different branch, and rewrites two questions as suggestions"><br><b>Think out loud with your AI</b><br>Talk with Codex in the AI panel and watch the map while it works. Voice is a feature of Codex CLI. This conversation is re-enacted.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="https://github.com/aimjam/ai-mind-map-jam/raw/main/docs/gallery/ai-hearing.gif" alt="Claude asks what a grandmother enjoys most, one question at a time, and turns the answers into a gift and four new nodes"><br><b>Let your AI interview you</b><br>No words for it yet? The AI asks, you choose or write, and nothing goes into the map until you decide.</td>
<td width="50%" valign="top"><img src="https://github.com/aimjam/ai-mind-map-jam/raw/main/docs/gallery/comment-together.gif" alt="Three comments on a launch plan are sent together, and the AI edits two nodes and answers one question"><br><b>Comment on several nodes, send them together</b><br>The AI edits where you said Edit, and only answers where you said Ask.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="https://github.com/aimjam/ai-mind-map-jam/raw/main/docs/gallery/change-the-app.gif" alt="Claude Code is asked to show the days left on nodes, and labels such as 9 days left appear on the map"><br><b>Ask for a feature, and the app gets it</b><br>Claude Code writes the extension. There is no build step.</td>
<td width="50%" valign="top"><img src="https://github.com/aimjam/ai-mind-map-jam/raw/main/docs/gallery/notes-to-map.gif" alt="Notes about e-bikes are linked to an empty map, and the AI turns them into a map with four branches"><br><b>Turn your notes into a map</b><br>The AI follows your rules file, reads your notes, and builds the map.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="https://github.com/aimjam/ai-mind-map-jam/raw/main/docs/gallery/several-ais.gif" alt="Codex is added beside Claude, each gets a task, and new nodes appear in two branches of the same map"><br><b>Several AIs at the same time</b><br>Give each one its own task. There is no need to wait.</td>
<td width="50%" valign="top"><img src="https://github.com/aimjam/ai-mind-map-jam/raw/main/docs/gallery/live-diagram.gif" alt="A node is added beside a flowchart, and the flowchart gains a box"><br><b>Diagrams that follow your nodes</b><br>The flowchart is drawn from ordinary nodes and changes with them.</td>
</tr>
</table>

**[See the gallery: 16 videos and 22 pictures](https://github.com/aimjam/ai-mind-map-jam/blob/main/docs/GALLERY.md)** of undoing the AI’s edits, locking a branch, table and outline views, Gantt charts, formulas, themes, and more.

## Any AI can become your AI

<img src="https://github.com/aimjam/ai-mind-map-jam/raw/main/docs/gallery/personal-map.gif" alt="Claude notes small things in the personal map: a missing cable, missing screws, and solder that ran out. They move below one insight about missing supplies. Codex is then asked about a drop-off service, and its answer follows what the user values">

The more an AI knows about you, the less you have to explain, and the better its advice can fit you. Your **personal map** is where your AIs build up that knowledge. It belongs to you, and every AI you connect to the app can use it.

- **It starts by itself.** Work with your AI as usual. When it learns something worth keeping, such as your background, what matters to you, or a decision, it makes the map and tells you.
- **Small things add up.** Your AIs also note things that seem minor: a part was missing, you chose the shorter version again. One such note says little. When several fit together, an AI turns them into one insight and keeps the notes below it as its originals.
- **It can keep growing.** The top of the map holds what matters most now, and details go deeper. An AI starts with the top and gets or looks up the details that fit the task at hand. However many small notes there are, they don’t make the start any longer.
- **It isn’t an AI’s private memory or a shared document.** An AI’s own memory usually stays with that AI, and a document says the same to everyone. This map is about you, and it stays when you start a new conversation or switch from Claude to Codex.
- **You have the last word.** It’s an ordinary map. Read it, correct it, or undo what an AI wrote. Your own words are kept as you said them, and observations are marked, so that AIs don’t mistake them for facts. To stop it, delete the map or turn off the Personal map extension.

**What to expect.** An AI can overlook something or note it wrongly, so have a look at the map now and then. We tried the question in the video with Claude and Codex on an invented map. With the personal map, eight of nine answers followed what the user values. Without it, all nine suggested a limited drop-off service. That is one example, not a benchmark. The map is a file on your computer, and what an AI reads from it goes to that AI’s provider, like the rest of your conversation.

## Who it is for

- People who use AI command-line tools and lose sight of the whole in a long chat
- People who explore and organize ideas for planning, research, or writing
- Mind map fans who would rather ask their AI for a feature than wait for it

## About this project

This project explores a way of working in which people and AI use the same tools on equal terms. The mind map is its first subject. The design is open so that people building other systems can learn from it. Read [the ideas behind AimJam](docs/CONCEPT.md) for details.

## Requirements

Install Node.js 24.23.0 (LTS) and Git. Choose an AI command-line tool if you want AI assistance. You can edit maps without signing in to an AI service.

## Start and stop

1. Extract the archive into a folder you control.
2. On Windows, run `start.bat`. On macOS or Linux, run `./start.sh` from the app folder.
3. The first run installs the dependencies in the lockfile. Open `http://localhost:4518` if your browser does not open automatically.
4. **First setup** opens. Choose the language, the AI to use, and the features you want. Everything can be changed later.

Press Ctrl+C in the terminal that started the app to stop it. Start it again with the same script.

## Interface

Use the toolbar to switch maps, change the view or layout, undo changes, and export. Use the left panel for filters, groups, references, and history. The Details panel shows the selection. The AI button opens or hides the panel with your AIs.

## Shortcuts

| Action | Shortcut |
| --- | --- |
| Add a child or sibling node | Tab or Enter |
| Edit the selected node | F2 |
| Save an edit or cancel | Ctrl+Enter or Esc |
| Add a tag, icon, or AI comment | #, :, or @ |
| Collapse or expand a branch | Space |
| Undo or redo | Ctrl+Z or Ctrl+Y |
| Search the map or filter a branch | Ctrl+F or / |
| Open commands or keyboard help | Ctrl+P or ? |
| Switch between map, outline, table, and files | Alt+1, Alt+2, Alt+3, or Alt+4 |
| Widen the map or restore the side panels | Alt+0 |
| Fit the map | Home |

## Features

Apply tags, assist sorting with numbered tag values, and save filter combinations as views. Add boundaries, summaries, sets, and relationship lines. Use Map manager to import, rename, duplicate, recover, or delete a map. Import or export Markdown, OPML, FreeMind, or JSON. Export a visual as SVG or PNG.

Nodes can show flowcharts, Gantt charts, and pie charts (Mermaid), Markdown text, and interactive HTML. Diagrams made from child nodes change with them. Start a tag value with `=` to calculate, for example `=sum(children, [Hours])`, and show numbers as bars.

In the Filter tab, use **Recall** to find nodes near a chosen node or around a date. **Arrange** groups them by time, tag, or original branch without moving them in the map. You can combine what you find into a knowledge node. The Memory layers extension archives branches you no longer use without deleting them.

The Files view lists the files related to the map: references, links on nodes, and internal files.

**⧉ New window** in the toolbar opens a view-only window for looking at another map, place, or view side by side. Press **↗ Open in main** there to edit. Each AI can also move to its own window with ⧉ in its row of the AI panel.

**Import from GitHub** in the toolbar lists the maps and text-only skills that others share in a public repository, checks them, and imports the ones you choose. It needs your permission to use the network, which you give in First setup or on the Display tab. Our own examples are in [shared-ideas](https://github.com/aimjam/shared-ideas).

## Several AIs and locks

**＋ AI** in the AI panel starts another AI, of the same or another kind. The list shows who is working and on which map. An AI works on the map, and on the selected nodes, that were on the screen when you asked it. You can go on to other nodes or maps while it works, or assign it a map in the list. AIs that run outside the app, for example in an editor, appear in the list too.

Right-click a node and choose **🔒 Lock** to protect the node or its whole branch. AIs can still read it, but only you and the AIs you allow can change it. AIs can lock nodes while they work on them, and you can remove any lock. Locks work for changes made through the app. An AI that is allowed to edit files could still change the map file itself. The app then tells you, and Ctrl+Z undoes it.

Ctrl+Z undoes the last change to the map, whoever made it, and tells you whose it was.

## Comments for AI

Select a node and press @ to draft a comment. You can also draft comments on groups, tags, references, or individual controls. Review the drafts with **Send comments** and choose the recipient before sending. Use **Insert without sending** to review the request again in the AI prompt. Ctrl+Z restores sent drafts. The app preserves the text you wrote when you switch display languages.

## AI Hearing

Hover over a node and press the blue speech bubble with a question mark, or open the context menu. Your AI then interviews you in a window, one question at a time, with answers to choose from. You can always write your own, and you can add a theme before you start. At the end, the AI sums up what you said and asks what to do with it. Nothing goes into the map before you decide.

You can close the window and go on later, also with another AI. Each hearing is saved with the map, so you can read it again. The questions and answers go through your AI service and count toward its usage.

## Branch filters

Open ▽ beside a node to filter its descendants. With Branch analysis enabled, click a tag value to filter the branch and see matching counts. Press / with multiple nodes selected to filter their branches together.

## Example AI requests

- Break the selected branch into smaller steps.
- Show the nodes with the Important tag in table view.
- Add a concrete example to each step.
- Group related items, then show the changed nodes.
- Explain what you see in the selected reference.
- Turn nodes red when their due date is near. (This changes the app itself.)
- Undo that last change to the app.

## Recovery

Use Ctrl+Z for a recent change. Use History to restore data, app code, or both from a checkpoint. When the app screen fails to load, open `http://localhost:4518/recovery`. If the server cannot start, use `git log` in the app folder to find a checkpoint. Use `git restore --source=<commit> -- app server shared plugins` to restore those files after saving changes you want to keep.

## Connect an AI CLI

Choose your installed CLI with **＋ AI** in the AI panel. The first connection may ask whether you trust the app folder and the local mindmap MCP server. Review the folder and server before granting trust. In Claude Code, choose **Use this MCP server** when it asks about mindmap. **Continue without using this MCP server** is selected at first, and pressing Enter there leaves the AI without the map tools. The app includes folder-level configuration for Claude Code and Codex CLI.

| CLI | Settings in this folder | Notes |
| --- | --- | --- |
| Claude Code | `.mcp.json`, `.claude/settings.json`, `CLAUDE.md` | The current state is attached to every message |
| Codex CLI | `.codex/config.toml`, `AGENTS.md` | See below |
| Antigravity CLI | None | See below |
| Gemini CLI (optional) | `.gemini/settings.json`, `GEMINI.md` | Not available on the free personal plan |

Codex reads the settings of the folder only after you trust it. If mindmap is still missing (type `/mcp` in Codex to check), run this once in the app folder. Replace `<app folder>` with its full path.

```bash
codex mcp add mindmap -- node "<app folder>/server/mcp.js"
```

Codex works in the same way then, but the list of AIs shows it as an AI outside the app.

The AI panel starts Codex with `--no-daemon`, so that the app can tell which AI is working. If Codex stops with a message about an unexpected argument, update Codex, or remove `--no-daemon` from `config.json`.

Antigravity keeps its MCP settings for the whole user account, not for each folder. Run this once in the app folder, and check it with `agy mcp list`. `agy mcp remove mindmap` removes it again.

```bash
agy mcp add mindmap node "<app folder>/server/mcp.js"
```

Edit `config.json` to change the command of an agent or the agent that opens first.

To let an AI agent working in another folder use your maps, give it `docs/EXTERNAL_AGENT.md`.

## Files

Map documents are in `maps/`. A map’s internal files live under `maps/<map-name>.data/`. App code and extensions live under `app/`, `server/`, `shared/`, and `plugins/`. Per-computer settings are kept in `state/`.

## Trust and permissions

The app listens on the local computer. The AI CLI can use the permissions you grant to it, including reading or editing files. Review any script, external program, or linked file before granting permission in the app.

- The app cannot tell apart other programs on the same computer or other people signed in to it at the same time. Do not run it on a shared server or a computer that several people use at once.
- Open maps from other people only if you trust them. AI agents also read their text, and pinned web images load when the map opens.
- Network locations (`\\server\share`) are not read automatically until you have opened that server once from the app.
- The contents of your maps are saved automatically in the Git history of this folder. If you push the folder to a public place, the maps and their earlier versions become public too.

## Contact and development

AimJam is free to use. It grows at the maintainer’s own pace, with no promise of replies, fixes, or requested features. New versions come out when enough improvements are ready.

- **Bugs and suggestions:** Send them through [GitHub](https://github.com/aimjam/ai-mind-map-jam/issues/new/choose). For a bug, include your OS, app version, symptoms, and steps to reproduce.
- **Features you want:** Try asking your own AI to add them first. The app is made to be changed this way.
- **Pull requests:** Only small bug fixes and typo corrections are accepted. You are welcome to fork the project and change it freely.
- **Security problems:** Do not post them publicly. Use the [private form](https://github.com/aimjam/ai-mind-map-jam/security/advisories/new).
- **Contact:** Only through GitHub. Email, phone, and individual support are not available.

Posts are public. Leave out personal information, credentials, and real map data.

For help: [requirements and installation](#requirements), [connecting AI](#connect-an-ai-cli), [data locations](#files), and [recovery](#recovery).

## Verification

The local tests on Windows 11 x64 (build 26200) with Node.js 24.23.0 covered both display languages, saving and restoring maps, MCP responses, terminal input and output, and restart after shutdown. Automated tests on GitHub cover the same on Windows Server 2022 (x64), macOS 15 (Apple silicon), and Ubuntu 24.04 (x64), including a start from the release archive. On macOS and Linux, there are only these automated tests so far; nobody has used the app there by hand yet.

Windows `.lnk` shortcuts require Windows. Terminal tests use a test program. Each AI service requires its own connection settings.

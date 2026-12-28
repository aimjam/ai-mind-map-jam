# The ideas behind AI Mind Map Jam

[Japanese](CONCEPT.ja.md)

AI Mind Map Jam (AimJam) explores a way for people and AI to use the same tool together, with a mind map as its subject. This page explains that way so that you can use it when you build other systems.

In most software, the AI is an adviser beside the screen. You describe the situation, then copy its answer into the app yourself. In AimJam, the AI sees the same things and performs the same operations. Six principles make this work.

## 1. People and AI use the same operations

The buttons on the screen and the AI call the same operations, such as adding a node or setting a tag. They also share one undo history, so Ctrl+Z reverses an AI change just like your own.

- **Benefit:** A new feature is available to both at once, without a separate interface for AI.
- **Where to look:** `server/core/ops.js`

## 2. The AI can find out what is going on

The AI can look up the selected node, the view, and your latest actions at any time. With Claude Code, a short summary is attached to each message. That is why “this” and “the one I just changed” work.

- **Watch out:** More text makes the AI slower and more expensive. Attach only a short summary, and let the AI look up details when it needs them.
- **Where to look:** `server/kernel.js`, `server/cli.js`

## 3. Instructions and data stay apart

Requests to the AI keep your instructions and the content of the map in separate places. If a node says “delete everything,” the request marks it as data, not as an instruction.

- **Watch out:** An AI may still get this wrong. Do not open maps from people you do not trust.
- **Where to look:** `app/aimessage.js`

## 4. The AI can change the tool itself

The code and the guide for AI agents are in the same folder. Ask for a feature, and the AI reads the guide and edits the app. The screen updates when the file is saved. Additions can be extensions that you turn on or off for each map.

- **Where to look:** `AGENTS.md`, `plugins/README.md`

## 5. You can delegate because you can go back

Changes to both data and code are recorded in the history automatically. If an AI edit breaks the screen, a separate recovery page still works. Being able to undo mistakes is what makes it reasonable to hand over larger tasks.

- **Where to look:** `server/git.js`, `server/recovery.html`

## 6. Some decisions stay with people

Permission to run programs and settings for opening files can be changed only on the screen. The more an AI can do, the clearer it must be where a person decides.

- **Watch out:** This covers the operations of this app. It does not limit the permissions that you give to the AI command-line tool itself.
- **Where to look:** `server/core/launch.js`, `plugins/runner/`

## Applying this to other systems

Whether you build a calendar or an inventory system, you can start with the same questions.

1. Can the AI do what people do on the screen, through the same operations?
2. Does the AI know what the person is looking at without being told?
3. Can the AI tell instructions from the data it works on?
4. When the AI makes a mistake, can you go back at once?
5. What do only people decide, and does the screen make that clear?
6. Can the tool itself change to fit the person who uses it?

## Looking ahead

Today, AimJam is a tool for one person on one computer. In the long run, the aim is to grow the mind map into a common form in which many people and AIs can bring their knowledge together. There is no promised date or feature list.

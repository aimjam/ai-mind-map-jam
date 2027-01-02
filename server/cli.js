#!/usr/bin/env node
// Command line access, for AI agents without MCP and for checks
// node server/cli.js state: current state (JSON), with what every AI should know at the start in startLines
// node server/cli.js context: short summary of the current state (the Claude Code hook attaches it to every prompt)
// node server/cli.js context-reset: after the AI conversation was compacted (SessionStart hook), attach all plugin
// information again next time
// node server/cli.js tools: list of tools
// node server/cli.js call <tool> [JSON arguments], for example: call add_node "{\"text\":\"New branch\"}"
// node server/cli.js call <tool> @args.json: read the arguments from a file, which avoids quoting problems on Windows
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { callTool, getJSON, clientLocale, aboutOf, aiSession, startLines } from './client.js';
import { xmlText as esc, xmlAttr as attr, stripControls } from '../shared/model.js';
import { STATE_FORMAT } from '../shared/reserved.js';
import { textFor, setTextLocale } from '../shared/t.js';

const { t: localized } = textFor(import.meta.url);
setTextLocale(clientLocale);

// Format of the attached state (<mindmap-state>), following the same idea as requests (app/aimessage.js): only tags
// with English names delimit it,
// and map text, plugin lines, and events pass through esc (replaces < and &) or attr (also ") so that they cannot
// imitate tags.
// The explanation (<format>) is included only the first time in a session and after the conversation was compacted
// (formatNew of plugin_context).
const stateNote = () => '<format>' + esc(localized('Automatically attached reference information about the browser and map. Follow linked README instructions when they apply. XML entities represent literal text.')) + '</format>';
const flat = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const cut = (v, max) => { const t = flat(v); return t.length > max ? t.slice(0, max) + '…' : t; };
/** Tag for a node, on one line. Its tags are <tag name="…">value</tag>, or <tag name="…"/> without a value. */
function nodeTag(n) {
  const tags = Object.entries(n.attrs || {}).map(([k, v]) => (v === true ? `<tag name="${attr(k)}"/>` : `<tag name="${attr(k)}">${esc(cut(typeof v === 'object' ? JSON.stringify(v) : v, 60))}</tag>`)).join('');
  return `<node id="${attr(n.id)}"${n.path ? ` path="${attr(cut(n.path, 80))}"` : ''}><text>${esc(cut(n.text, 120))}</text>${tags}</node>`;
}

const [cmd, a1, a2] = process.argv.slice(2);
const actor = process.env.MINDMAP_ACTOR || 'ai:cli';
const hookActor = process.env.MINDMAP_ACTOR || 'ai:claude';
/** The AI whose hook runs, so that the app finds its seat (server/seats.js). */
const hookOf = (hook) => ({ hook: true, session: hook.session_id || aiSession.session, parent: aiSession.parent });
/** The state as the AI in this terminal or session has it: its work map, and the nodes selected when the user asked it */
const stateFor = ({ session, parent }, more = {}) => getJSON('/api/state?' + new URLSearchParams({ ...more, actor: process.env.MINDMAP_ACTOR || '', session: session || '', parent: parent || '' }));
const print = (v) => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The state for an AI without MCP, with the lines it would get there (such as the overview of the personal map) first */
async function printState(state, client) {
  const lines = await startLines(state, { session: aiSession.session || '', actor, client });
  print(lines.length ? { startLines: lines, ...state } : state);
}

/** Read the JSON that a hook passes on standard input. Do not read when run by hand in a terminal. */
async function readHookInput() {
  if (process.stdin.isTTY) return {};
  const chunks = [];
  const done = new Promise((r) => { process.stdin.on('data', (c) => chunks.push(c)); process.stdin.on('end', r); process.stdin.on('error', r); });
  await Promise.race([done, new Promise((r) => setTimeout(r, 800))]);
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return {}; }
}

async function context() {
  const hook = await readHookInput();
  const me = hookOf(hook);
  const s = await stateFor(me, { events: 12, ask: 1 });
  const L = [];
  if (s.map) L.push(esc(localized('Open map: {name} ({nodes} nodes, {groups} groups)', { name: s.map.name, nodes: s.map.nodeCount, groups: s.map.groups?.length || 0 })));
  // Only if this AI has an assigned map, or if others are at work. A single AI gets no extra lines
  if (s.you?.assignedMap) L.push(esc(localized('This is your assigned map. Calls without map go here.')));
  if (s.onScreen) L.push(esc(localized('The screen shows another map: {name}', { name: s.onScreen.map })));
  if (s.otherAgents?.length) L.push(esc(localized('Other AIs at work: {names}', { names: s.otherAgents.slice(0, 8).map((x) => `${x.name} (${x.map})`).join(', ') })));
  if (s.lockCount) L.push(esc(localized('Locked nodes: {count}. Only the owner can change them (list_locks).', { count: s.lockCount })));
  // Lines from plugins: references, README contents, number of unsent comments, and so on (api.context in
  // plugins/<name>/server.js). The same contents are left out after the first time in a session.
  // They are plain text, so escape each line here. Even tags written by a plugin then cannot imitate the structure.
  let extra = { head: [], tail: [] };
  if (s.map) { try { extra = await callTool('plugin_context', { map: s.map.name, session: hook.session_id || '', format: STATE_FORMAT[clientLocale()], about: aboutOf(s, hook.prompt) }, hookActor, me); } catch { /* Report the state even without plugin lines */ } }
  L.push(...(extra.head || []).map(esc));
  L.push(esc(localized('View: {view}', { view: s.ui.view === 'map' ? s.ui.view + '/' + s.ui.layout : s.ui.view })) + (s.ui.filter ? ' / ' + esc(localized('Filter: {filter}', { filter: JSON.stringify(s.ui.filter) })) : '') + (s.ui.sort ? ' / ' + esc(localized('Sort: {sort}', { sort: JSON.stringify(s.ui.sort) })) : ''));
  const bf = Object.values(s.ui.branchFilters || {}).length;
  if (bf) L.push(esc(localized('Branch filters: {count} (ui.branchFilters)', { count: bf })));
  if (s.selection.length) {
    L.push(esc(localized('Selected nodes:')));
    for (const n of s.selection.slice(0, 8)) L.push('  ' + nodeTag(n));
  if (s.ui.view === 'files' && s.ui.fileView?.sel) L.push(esc(localized('Selected in the Files view: {file}', { file: cut(s.ui.fileView.sel, 300) })));
    if (s.selection.length > 8) L.push(esc(localized('  …{count} more', { count: s.selection.length - 8 })));
  } else L.push(esc(localized('No selected nodes')));
  if (s.ui.editing) L.push(`${esc(localized('User is editing:'))} <node id="${attr(s.ui.editing.nodeId)}"><text>${esc(cut(s.ui.editing.text ?? '', 200))}</text></node>`);
  // Report only browser errors after the latest reload (browser_connected).
  // Earlier ones are resolved by the reload, such as brief errors while a program was being saved.
  const loadAt = (list) => list.filter((e) => e.type === 'browser_connected').map((e) => e.at).sort().pop() || '';
  let lastLoad = loadAt(s.recentEvents);
  if (!lastLoad && s.tool.clientErrors?.length) { // If recent events contain no reload, look further back
    try { lastLoad = loadAt(await callTool('get_events', { limit: 500 }, hookActor, me)); } catch { /* If none is found, report all errors */ }
  }
  const liveError = (at) => !lastLoad || at >= lastLoad;
  const ev = s.recentEvents.filter((e) => e.actor === 'user' || (e.type === 'client_error' ? liveError(e.at) : e.type.includes('error')) || e.type === 'core_crash' || e.type === 'ui_rule_ok').slice(-8);
  if (ev.length) {
    L.push(esc(localized('Recent user actions and errors:')));
    for (const e of ev) L.push(`  - ${e.at.slice(11, 19)} ${esc(e.type)} ${esc(JSON.stringify(e.detail).slice(0, 160))}`);
  }
  if (s.tool.core !== 'ok') L.push(esc(localized('⚠ Core stopped: {error}', { error: String(s.tool.coreError).slice(0, 400) })));
  const liveErrors = (s.tool.clientErrors || []).filter((e) => liveError(e.at));
  if (liveErrors.length) L.push(esc(localized('⚠ Browser error: {error}', { error: liveErrors.at(-1).message })));
  if (!s.tool.browserConnected) L.push(esc(localized('The browser is closed.')));
  L.push(...(extra.tail || []).map(esc));
  L.push(esc(localized('Use get_state or get_outline for more detail.')));
  // Explain the format only the first time in a session (formatNew). If the plugin lines are unavailable, always
  // explain it.
  const head = [`<mindmap-state format="${STATE_FORMAT[clientLocale()]}">`, extra.formatNew === false ? '' : stateNote(), '<language>' + esc(localized('Use English when replying to the user about this context.')) + '</language>'].filter(Boolean);
  console.log(stripControls([...head, ...L, '</mindmap-state>'].join('\n')));
}

/** Claude Code hook just before a file is changed: back it up if it is a reference. A failure does not stop the work. */
async function backupHook() {
  const hook = await readHookInput();
  const ti = hook.tool_input || {};
  const file = ti.file_path || ti.notebook_path || ti.path;
  if (!file) return;
  const r = await callTool('backup_file', { path: path.resolve(hook.cwd || process.cwd(), file), onlyRefs: true, reason: localized('Before the AI edit ({value1})', { value1: (hook.tool_name || localized('automatic')) }) }, hookActor, hookOf(hook));
  if (r?.backedUp) console.log(String(localized('Saved a backup of the reference: {value1}', { value1: (r.backupPath) })));
}

try {
  if (cmd === 'state') await printState(await stateFor(aiSession), null);
  else if (cmd === 'context') await context();
  else if (cmd === 'context-reset') { const hook = await readHookInput(); if (hook.session_id) await callTool('plugin_context', { session: hook.session_id, reset: true }, hookActor, hookOf(hook)); }
  else if (cmd === 'backup-hook') await backupHook();
  else if (cmd === 'tools') for (const t of await getJSON('/api/tools')) console.log(`${t.name}\n    ${t.description}\n    ${localized('Arguments')}: ${Object.keys(t.inputSchema.properties).join(', ') || localized('None')}`);
  else if (cmd === 'call' && a1) {
    let args = {};
    if (a2) args = JSON.parse(a2.startsWith('@') ? fs.readFileSync(a2.slice(1), 'utf8') : a2);
    const client = process.env.MINDMAP_ACTOR ? null : aiSession, result = await callTool(a1, args, actor, client);
    if (a1 === 'get_state') await printState(result, client); else print(result);
  } else {
    console.log(String(localized('Usage: node server/cli.js state | context | tools | call <tool> [JSON arguments or @file]')));
  }
} catch (err) {
  if (cmd === 'context' || cmd === 'context-reset' || cmd === 'backup-hook') process.exit(0); // In a hook, do not get in the way if the app is not running
  console.error(String(localized('Error: {error}', { error: err.message })));
  process.exit(1);
}

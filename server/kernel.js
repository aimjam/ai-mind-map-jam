// Kernel: the resident base process.
// - Serves the screen (app/), the WebSocket for browsers, and the HTTP API for AI agents
// - Starts and restarts the core (server/core/), and reloads the screen automatically
// - Runs the built-in terminal and Git (automatic checkpoints, restoring), and records the state and operation
// history
// The AI agents run on top of this process, so changes here need a restart (restart_server).
// Add features in server/core/, app/, and plugins/ instead.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fork, exec } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { createGit } from './git.js';
import { createPtyManager } from './pty.js';
import { createSeats } from './seats.js';
import { resolveLocale, validLanguage } from '../shared/i18n.js';
import { textFor, setTextLocale, localizedError, textIn, errorIn, packText } from '../shared/t.js';
import { switchView, renameView, routePatch } from './mapviews.js';

const { t: localized } = textFor(import.meta.url);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');
fs.mkdirSync(STATE, { recursive: true });
fs.mkdirSync(path.join(ROOT, 'maps'), { recursive: true });
fs.mkdirSync(path.join(ROOT, 'plugins'), { recursive: true });

const readJSON = (p, def) => { try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^﻿/, '')); } catch { return def; } };
let config = readJSON(path.join(ROOT, 'config.json'), {});
const getConfig = () => config;
const PORT = Number(process.env.MINDMAP_PORT || config.port || 4517);
const VERSION = readJSON(path.join(ROOT, 'package.json'), {}).version || '0';

// ---------- State ----------
const DEFAULT_UI = {
  map: null, view: 'map', layout: 'mindmap', selection: [], editing: null, language: validLanguage(config.language) ? config.language : 'auto',
  viewport: { x: 0, y: 0, zoom: 1 }, filter: null, sort: null,
  leftTab: 'filter', leftOpen: true, inspectorOpen: true, agent: config.defaultAgent || 'claude',
};
const saved = readJSON(path.join(STATE, 'session.json'), {});
const ui = { ...DEFAULT_UI, ...(saved.ui || {}), editing: null };
if (!validLanguage(ui.language)) ui.language = DEFAULT_UI.language;
const systemLocale = Intl.DateTimeFormat().resolvedOptions().locale;
const localize = (candidate) => resolveLocale(ui.language, [...(Array.isArray(candidate) ? candidate : [candidate]), systemLocale]);
setTextLocale(() => localize());
const httpLanguages = (req) => (req.headers['accept-language'] || '').split(',').map((tag) => tag.split(';')[0].trim());
// Core errors arrive already translated, with the packed text for the browser (packed)
const errorFields = (err) => ({ error: err.message, text: err.packed ?? packText(err.text) });
const mapViews = saved.mapViews || {}; // Filters and others remembered for each map (server/mapviews.js)
const events = [];
let seq = 0;
const clientErrors = [];
let lastToolChange = 0; // Time of the last change to the program (app/ plugins/ shared/ server/core/)
/**
 * Browser errors reported to the AI: only those after the last program change, or within 10 minutes, so that fixed
 * errors do not mislead it.
 * Errors with the same message are merged into one, with a count and the time of the latest
 */
function recentClientErrors() {
  const since = Math.min(lastToolChange, Date.now() - 10 * 60 * 1000);
  const byMsg = new Map();
  for (const e of clientErrors) {
    if (Date.parse(e.at) < since) continue;
    const g = byMsg.get(e.message);
    if (g) { g.count++; g.at = e.at; g.stack = e.stack; } else byMsg.set(e.message, { ...e, count: 1 });
  }
  return [...byMsg.values()].slice(-5);
}
let restartNeeded = false;
const browsers = new Set();
const debounced = new Map();
function debounce(key, ms, fn) { clearTimeout(debounced.get(key)); debounced.set(key, setTimeout(fn, ms)); }

function log(type, detail = {}, actor = 'system') {
  const e = { seq: ++seq, at: new Date().toISOString(), actor, type, detail };
  events.push(e);
  if (events.length > 500) events.shift();
  broadcast({ type: 'event', event: e });
  scheduleStateWrite();
  return e;
}
function broadcast(msg) {
  const s = JSON.stringify(msg);
  for (const b of browsers) if (b.readyState === 1) b.send(s);
}
async function applyUI(patch, { from = null } = {}) {
  if (!Object.hasOwn(patch, 'language')) {
    setUI(patch, { from });
    return;
  }
  if (!validLanguage(patch.language)) throw localizedError(localized('Invalid language preference'));
  await queueSession(async () => {
    try {
      await writeSession(patch);
    } catch (err) {
      console.error('Session write failed:', err.code || err.message);
      throw localizedError(localized('Could not save the language setting. Try again.'));
    }
    setUI(patch);
  });
}

function setUI(patch, { from = null, cmd = null } = {}) {
  Object.assign(ui, patch);
  const s = JSON.stringify({ type: 'ui', ui, cmd });
  for (const b of browsers) if (b !== from && b.readyState === 1) b.send(s);
  scheduleStateWrite();
}

// ---------- Seats: the AIs at work (server/seats.js) ----------
let lockState = { locks: [], minutes: 0 }; // Locks on nodes, as the core announced them (server/core/locks.js)
const seats = createSeats({
  labelOf: (kind) => config.agents?.[kind]?.label,
  screenMap: () => ui.map, hasMap: (name) => mapsList.includes(name), selected: () => ui.selection || [],
  onChange: () => debounce('seats', 60, tellSeats),
  onEnd: (s) => { rawCore('__release_locks', { by: [s.actor] }, 'system').catch(() => {}); },
});
/** Call it directly before the screen state refers to a new seat, so that the screen knows the seat. */
function tellSeats() { broadcast({ type: 'seats', seats: seats.list() }); scheduleStateWrite(); }
const kindOf = (id) => (config.agents?.[id] ? id : String(id || '').replace(/-\d+$/, ''));
/** Open the first seat when the server starts. The program itself starts when the screen shows it. */
function firstSeat() {
  const kinds = Object.keys(config.agents || {});
  const kind = [kindOf(ui.agent), config.defaultAgent, kinds[0]].find((k) => kinds.includes(k));
  if (kind) ui.agent = seats.open(kind).id;
}
/** Close the seat of a built-in terminal. The screen moves on to another AI. */
function closeSeat(id) {
  const s = seats.get(id);
  if (!s || s.external) return;
  pty.kill(id);
  seats.close(id);
  tellSeats();
  if (ui.agent === id) setUI({ agent: seats.list().find((x) => !x.external)?.id || null });
}
const showNote = localized('The user is looking at another map, so the screen did not change. The user got a notice.');
/** Tell the user about work on a map that is not on the screen, without moving the screen. */
function announceElsewhere(seat, map, ids = []) {
  broadcast({ type: 'ai-elsewhere', seat: seat.id, name: seats.nameOf(seat), map, ids });
  return { shown: false, map, screenMap: ui.map };
}
/** Screen state that belongs to the map on the screen. An AI that works on another map must not change it. */
const MAP_UI = new Set(['map', 'view', 'layout', 'selection', 'editing', 'viewport', 'filter', 'sort', 'branchFilters', 'branchFocus', 'selFilter', 'analysis', 'focusDim', 'fileView', 'recentFilters', 'wide']);
const VIEW_TOOLS = new Set(['ui_set_view', 'ui_set_filter', 'ui_set_sort', 'ui_apply_view', 'ui_fit']);
/** Calls that would change the screen, from an AI that works on another map. Returns undefined for all other calls. */
async function callElsewhere(seat, tool, args, locale) {
  const work = seats.workMap(seat);
  if (tool === 'open_map') {
    if (!mapsList.includes(args.name)) return undefined; // The tool itself reports that it is missing
    if (seat.map && seat.map !== args.name && !args.show) return { map: seat.map, shown: false, note: localized('The user assigned the map “{map}” to you, so it stays your map. Pass map to read another one. Pass show:true only if the user asked to open this map on the screen.', { map: seat.map }).in(locale) };
    if (!seat.map) seats.follow(seat, args.name);
    if (work === ui.map || args.show || args.name === ui.map) return undefined;
    return { ...announceElsewhere(seat, args.name), map: args.name, note: showNote.in(locale) };
  }
  if (work === ui.map) return undefined;
  if (tool === 'ui_select') return { selection: args.ids, ...announceElsewhere(seat, work, args.ids || []), note: showNote.in(locale) };
  if (VIEW_TOOLS.has(tool)) return { shown: false, screenMap: ui.map, note: localized('The user is looking at another map, so the screen did not change.').in(locale) };
  if (tool === 'ui_set') {
    const dropped = Object.keys(args.patch || {}).filter((k) => MAP_UI.has(k));
    if (!dropped.length) return undefined;
    const patch = Object.fromEntries(Object.entries(args.patch).filter(([k]) => !MAP_UI.has(k)));
    if (Object.keys(patch).length) await applyUI(patch);
    return { shown: false, notChanged: dropped, screenMap: ui.map, note: localized('The user is looking at another map, so the screen did not change.').in(locale) };
  }
  return undefined;
}

// ---------- Core (child process) ----------
let core = null, coreStatus = 'starting', coreError = '', coreTools = [], mapsList = [];
let callId = 0;
const pending = new Map();
let readyWaiters = [], lockOwnersChecked = false;

function startCore() {
  coreStatus = 'starting';
  let stderr = '';
  const child = fork(path.join(ROOT, 'server/core/main.js'), [], { cwd: ROOT, stdio: ['ignore', 'inherit', 'pipe', 'ipc'] });
  core = child;
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
  child.on('message', (m) => {
    if (child !== core) return;
    if (m.id !== undefined) {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.error !== undefined) p.reject(Object.assign(new Error(m.error), { packed: m.text, private: !!m.private }));
      else p.resolve(m.result);
    } else if (m.event === 'ready') {
      coreStatus = 'ok'; coreError = ''; mapsList = m.maps;
      rawCore('__list_tools', {}).then((t) => { coreTools = t; }).catch(() => {});
      if (!lockOwnersChecked) { lockOwnersChecked = true; rawCore('__release_locks', { keep: seats.list().map((s) => s.id) }, 'system').catch(() => {}); } // After a restart, the AIs of the built-in terminals are gone
      ensureMap().finally(() => { readyWaiters.forEach((f) => f()); readyWaiters = []; broadcast({ type: 'core', status: 'ok', maps: mapsList }); });
    } else if (m.event === 'doc') {
      broadcast({ type: 'doc', map: m.map, doc: m.doc, actor: m.actor, label: m.label });
      if (m.actor === 'external') log('file_edit', { map: m.map, note: localized('The app loaded an external change to the map JSON file').in(localize()) }, 'external');
      scheduleCommit('data');
    } else if (m.event === 'maps') { mapsList = m.maps; broadcast({ type: 'maps', maps: mapsList }); debounce('seatmaps', 500, () => seats.mapsChanged()); }
    else if (m.event === 'locks') { lockState = { locks: m.locks, minutes: m.minutes }; broadcast({ type: 'locks', ...lockState }); }
    else if (m.event === 'log') { if (m.type === 'map_renamed') { renameView(mapViews, ui, m.detail.from, m.detail.to); seats.renamed(m.detail.from, m.detail.to); } log(m.type, m.detail, 'core'); }
  });
  child.on('exit', (code) => {
    if (child !== core) return;
    for (const p of pending.values()) p.reject(localizedError(localized('The core server stopped')));
    pending.clear();
    if (coreStatus !== 'restarting') {
      coreStatus = 'error';
      coreError = stderr || localized('The application core exited (code {value1})', { value1: (code) }).in(localize());
      log('core_crash', { error: coreError });
      broadcast({ type: 'core', status: 'error', error: coreError });
      readyWaiters.forEach((f) => f()); readyWaiters = [];
    }
  });
}
function restartCore(reason) {
  log('core_restart', { reason });
  coreStatus = 'restarting';
  const old = core;
  core = null;
  try { old?.kill(); } catch { /* Already stopped */ }
  startCore();
}
function rawCore(tool, args, actor, locale = localize()) {
  return new Promise((resolve, reject) => {
    const id = ++callId;
    pending.set(id, { resolve, reject });
    const seat = seats.find(actor);
    try { core.send({ id, tool, args, actor, locale, ...(seat ? { who: seats.nameOf(seat) } : {}) }); } catch (err) { pending.delete(id); reject(err); }
  });
}
async function callCore(tool, args, actor, locale = localize()) {
  if (coreStatus === 'starting' || coreStatus === 'restarting') {
    await Promise.race([new Promise((r) => readyWaiters.push(r)), new Promise((r) => setTimeout(r, 8000))]);
  }
  if (coreStatus !== 'ok') throw localizedError(localized('The core server (server/core) is not running. Check the last code change:\n{value1}', { value1: coreError }));
  return rawCore(tool, args, actor, locale);
}
async function ensureMap() {
  if (ui.map && mapsList.includes(ui.map)) return;
  if (!mapsList.length) {
    const title = localized('First map').in(localize());
    await rawCore('create_map', { name: title, title }, 'system');
    mapsList = await rawCore('list_maps', {});
  }
  setUI({ ...switchView(mapViews, ui, mapsList[0], mapsList), map: mapsList[0], selection: [] });
}

// ---------- Git and automatic checkpoints ----------
const git = createGit(ROOT);
let commitTimer = null, commitDue = 0;
// Automatic commits can be paused while an AI rearranges commits itself (squash, rebase, and so on).
// They resume automatically even if forgotten (seconds of git_pause, 300 by default and at most 1800).
let gitPausedUntil = 0;
const gitPaused = () => Date.now() < gitPausedUntil;
function scheduleCommit(kind) {
  const ac = config.autoCommit || {};
  if (ac.enabled === false || !git.available) return;
  const delay = (kind === 'tool' ? ac.toolIdleSec ?? 20 : ac.dataIdleSec ?? 120) * 1000;
  const due = Date.now() + delay;
  if (commitTimer && commitDue <= due && kind !== 'tool') return; // Data changes are saved together some time after the first one
  clearTimeout(commitTimer);
  commitDue = due;
  commitTimer = setTimeout(async () => {
    commitTimer = null;
    if (gitPaused()) { scheduleCommit(kind); return; } // While paused, save again after the pause ends
    try { const r = await git.checkpoint('', localized('Automatic: ').in(localize()), localize()); if (r.committed) log('git_checkpoint', { hash: r.hash, message: r.message }); }
    catch (err) { log('git_error', { error: err.message }); }
  }, delay);
}

// ---------- Tools of the kernel ----------
const S = { type: 'string' }, N = { type: 'number' }, O = { type: 'object' }, B = { type: 'boolean' };
const kernelTools = [
  {
    name: 'get_state',
    description: localized('Read the active map, selected nodes, display settings, filters, current edit, application health, and recent events. Pass events:0 to omit events.'),
    params: { events: N },
    run: (a, actor, locale) => getState(a.events ?? 25, locale, seats.find(actor)),
  },
  {
    name: 'get_events', description: localized('Read recent events. Use sinceSeq to continue after a sequence number, or actor to filter by source.'),
    params: { sinceSeq: N, limit: N, actor: S },
    run: (a) => events.filter((e) => e.seq > (a.sinceSeq || 0) && (!a.actor || e.actor === a.actor)).slice(-(a.limit || 50)),
  },
  {
    name: 'open_map', description: localized('Open a map by name in the browser. Filters and arrangement are remembered for each map, and a map opened for the first time has no filter.'), params: { name: S, show: B }, required: ['name'],
    run: async (a) => { await callCore('map_summary', { map: a.name }); setUI({ ...switchView(mapViews, ui, a.name, mapsList), map: a.name, selection: [], editing: null }, { cmd: { name: 'fit' } }); return { map: a.name }; },
  },
  {
    name: 'ui_select', description: localized('Select node IDs in the browser. By default reveals the first node and opens collapsed ancestors. Pass reveal:false to keep the current viewport and collapsed state.'),
    params: { ids: { type: 'array', items: S }, reveal: B }, required: ['ids'],
    run: async (a, actor) => {
      if (a.reveal !== false) for (const id of a.ids) await callCore('reveal_node', { map: ui.map, id }, actor);
      setUI({ selection: a.ids }, { cmd: a.reveal !== false && a.ids.length ? { name: 'focus', id: a.ids[0] } : null });
      return { selection: a.ids };
    },
  },
  {
    name: 'ui_set_view', description: localized('Set the active view or layout. Built-in views are map, outline, and table. Layouts are mindmap, right, and org. Installed extensions may add more.'),
    params: { view: S, layout: S },
    run: (a) => { const p = {}; if (a.view) p.view = a.view; if (a.layout) p.layout = a.layout; setUI(p, { cmd: { name: 'fit' } }); return p; },
  },
  {
    name: 'ui_set_filter', description: localized('Set the active display filter, or pass null to clear it. The filter uses the same shape as query_nodes.'),
    params: { filter: { type: ['object', 'null'] } },
    run: (a) => { setUI({ filter: a.filter || null }); return { filter: ui.filter }; },
  },
  {
    name: 'ui_set_sort', description: localized('Set display sort, or pass null to clear it. use {by,dir}. To change the saved order, use sort_children.'),
    params: { sort: { type: ['object', 'null'] } },
    run: (a) => { setUI({ sort: a.sort || null }); return { sort: ui.sort }; },
  },
  {
    name: 'ui_apply_view', description: localized('Apply a saved view by name or ID.'), params: { name: S }, required: ['name'],
    run: async (a) => {
      const sum = await callCore('get_map', { map: ui.map });
      const v = sum.views.find((x) => x.name === a.name || x.id === a.name);
      if (!v) throw localizedError(localized('Saved view not found: {value1}', { value1: a.name }));
      const p = { filter: v.filter || null, sort: v.sort || null };
      if (v.view) p.view = v.view;
      if (v.layout) p.layout = v.layout;
      setUI(p, { cmd: { name: 'fit' } });
      return p;
    },
  },
  { name: 'ui_fit', description: localized('Fit the map into the viewport.'), params: {}, run: () => { setUI({}, { cmd: { name: 'fit' } }); return { ok: true }; } },
  {
    name: 'ui_set', description: localized('Apply a patch to browser state, such as viewport, leftTab, inspectorOpen, or language (auto, ja, or en).'),
    params: { patch: O }, required: ['patch'],
    run: async (a) => { await applyUI(a.patch || {}); return { ...ui }; },
  },
  {
    name: 'ui_notify', description: localized('Show a browser notification with a message and optional severity (info, success, warn, error).'),
    params: { message: S, level: S }, required: ['message'],
    run: (a) => { broadcast({ type: 'notify', message: a.message, level: a.level || 'info' }); return { ok: true }; },
  },
  {
    name: 'git_checkpoint', description: localized('Save a Git checkpoint of the current map and app files. Specify a message before changing app code.'),
    params: { message: S },
    run: async (a, actor, locale) => { const r = await git.checkpoint(a.message || localized('Checkpoint').in(locale), actor === 'user' ? '' : `[${actor}] `, locale); if (r.committed) log('git_checkpoint', { hash: r.hash, message: r.message }, actor); return r; },
  },
  {
    name: 'git_pause', description: localized('Pause automatic checkpoints temporarily while reorganizing the repository.'),
    params: { seconds: N },
    run: (a) => { const s = Math.max(10, Math.min(1800, Number(a.seconds) || 300)); gitPausedUntil = Date.now() + s * 1000; return { paused: true, resumesAt: new Date(gitPausedUntil).toISOString() }; },
  },
  { name: 'git_resume', description: localized('Resume automatic Git checkpoints.'), params: {}, run: () => { gitPausedUntil = 0; return { paused: false }; } },
  { name: 'git_status', description: localized('Read the branch, last checkpoint, and changed paths.'), params: {}, run: () => git.status() },
  { name: 'git_history', description: localized('Read Git checkpoint history, optionally by file path and with a limit.'), params: { limit: N, path: S }, run: (a) => git.history(a) },
  { name: 'git_diff', description: localized('Show a summary of current changes or the changes in a given commit. A path filter is optional.'), params: { commit: S, path: S }, run: (a) => git.diff(a) },
  {
    name: 'git_restore', description: localized('Restore a checkpoint. Scope data restores maps, tool restores the program, and all restores both. The restoration adds a checkpoint.'),
    params: { commit: S, scope: S, force: B }, required: ['commit'],
    run: async (a, actor, locale) => {
      if (a.scope !== 'tool' && !(actor === 'user' && a.force)) {
        const others = lockState.locks.filter((l) => l.by !== actor);
        if (others.length) throw localizedError(localized('Nodes are locked in: {maps}. Restoring would change them. The user can remove the locks or confirm the restoration on the screen.', { maps: [...new Set(others.map((l) => l.map))].join(', ') }));
      }
      await git.checkpoint(localized('Automatic save before restore').in(locale), localized('Automatic: ').in(locale), locale).catch(() => {});
      const r = await git.restore({ commit: a.commit, scope: a.scope || 'all' }, locale);
      log('git_restore', r, actor);
      return r;
    },
  },
  {
    name: 'set_work_map', description: localized('Set the map assigned to you, so that calls without map always go there, whatever map is on the screen. Use it when the user assigns a map to you. Pass map:null to work again on the map that is open when the user asks.'),
    params: { map: { type: ['string', 'null'] } }, required: ['map'],
    run: (a, actor) => {
      const seat = seats.find(actor);
      if (!seat) throw localizedError(localized('Only an AI has an assigned map'));
      if (a.map && !mapsList.includes(a.map)) throw localizedError(localized('Map not found: {value1}. Use list_maps to see available maps.', { value1: a.map }));
      seats.assign(seat, a.map);
      return { assignedMap: seat.map, workMap: seats.workMap(seat), screenMap: ui.map };
    },
  },
  {
    name: 'list_agents', description: localized('List the AI agents at work now, with the map of each one and the number of its locks.'), params: {},
    run: (_a, actor) => { const me = seats.find(actor); return seats.list().map((s) => ({ id: s.id, name: s.name, ...(me?.id === s.id ? { you: true } : {}), map: s.work, ...(s.map ? { assigned: true } : {}), working: s.busy, ...(s.external ? { outsideApp: true } : {}), locks: lockState.locks.filter((l) => l.by === 'ai:' + s.id).length })); },
  },
  { name: 'reload_app', description: localized('Reload the browser application.'), params: {}, run: () => { broadcast({ type: 'reload' }); return { ok: true }; } },
  {
    name: 'restart_server', description: localized('Restart the server. This closes embedded AI terminals. Obtain the user\'s agreement before restarting.'),
    params: {},
    run: (_args, _actor, locale) => { setTimeout(() => shutdown(75), 300); return { ok: true, note: localized('The launcher will start the server again.').in(locale) }; },
  },
];
const kernelMap = new Map(kernelTools.map((t) => [t.name, t]));
const READ_ONLY = new Set(['get_state', 'list_agents', 'get_events', 'git_status', 'git_history', 'git_diff']);

async function listTools(locale) {
  const definitions = coreStatus === 'ok' ? await callCore('__list_tools', {}, 'system', locale) : coreTools;
  return [
    ...kernelTools.map((t) => ({ name: t.name, description: textIn(t.description, locale), inputSchema: { type: 'object', properties: t.params, required: t.required || [] } })),
    ...definitions.map(({ mutates, private: _private, ...t }) => t),
  ];
}

const brief = (v) => { const s = JSON.stringify(v ?? {}); return s.length > 300 ? s.slice(0, 300) + '…' : s; };
/** Arguments for the history of operations. Those of private tools are left out (private in server/core/plugins.js) */
const shownArgs = (tool, args, err) => {
  const isPrivate = (name) => coreTools.some((t) => t.private && t.name === name);
  return err?.private || isPrivate(tool) || isPrivate(args?.tool) || Array.isArray(args?.ops) && args.ops.some((op) => isPrivate(op?.tool)) ? '(not recorded)' : brief(args);
};

/** seat: the AI that calls (server/seats.js). null: the user, or a hook of an AI without a seat. */
async function callTool(tool, args = {}, actor = 'unknown', locale = localize(), seat = null) {
  const k = kernelMap.get(tool);
  try {
    let result;
    if (seat) seats.beforeCall(seat, tool);
    if (k) {
      result = seat ? await callElsewhere(seat, tool, args || {}, locale) : undefined;
      if (result === undefined) result = await k.run(args || {}, actor, locale);
      if (!READ_ONLY.has(tool) && !tool.startsWith('git_')) log('tool', { tool, args: brief(args) }, actor);
    } else {
      const a = { ...(args || {}) };
      if (a.map === undefined || a.map === null || a.map === '') a.map = seats.workMap(seat);
      result = await callCore(tool, a, actor, locale);
      const def = coreTools.find((t) => t.name === tool);
      if (!def || def.mutates || ['undo', 'redo', 'batch', 'import_data', 'export_data', 'create_map'].includes(tool)) log('tool', { tool, args: shownArgs(tool, args) }, actor);
    }
    return result;
  } catch (err) {
    log('tool_error', { tool, args: shownArgs(tool, args, err), error: err.message }, actor);
    throw err;
  }
}

/** seat: the AI that asks. It gets the map on which it works, which can differ from the one on the screen. */
async function getState(nEvents = 25, locale = localize(), seat = null) {
  let map = null;
  const work = seats.workMap(seat), here = work === ui.map, now = here ? ui.selection || [] : [];
  // "This" in a request means the nodes selected when the user asked, also if the user selects others for another AI meanwhile
  const asked = seats.askedNodes(seat, work) || now, moved = here && String(asked) !== String(now);
  if (work && coreStatus === 'ok') {
    try { map = { name: work, ...(await callCore('map_summary', { map: work, ids: asked })) }; } catch (err) { map = { name: work, error: err.message }; }
  }
  const selection = map?.nodes || [];
  if (map) delete map.nodes;
  const locks = lockState.locks.filter((l) => l.map === work);
  const others = seat ? seats.list().filter((s) => s.id !== seat.id) : [];
  return {
    tool: {
      name: readJSON(path.join(ROOT, 'shared/brand.json'), {}).name, version: VERSION, url: `http://localhost:${PORT}`, root: ROOT,
      browserConnected: browsers.size > 0, core: coreStatus, ...(coreError ? { coreError } : {}),
      ...(restartNeeded ? { restartNeeded: localized('Files under server/ changed. Use restart_server to apply them.').in(locale) } : {}),
      runningAgents: pty.running(), clientErrors: recentClientErrors(),
    },
    ...(seat ? { you: { id: seat.id, name: seats.nameOf(seat), ...(seat.map ? { assignedMap: seat.map } : {}) } } : {}),
    ...(others.length ? { otherAgents: others.map((s) => ({ id: s.id, name: s.name, map: s.work, working: s.busy })) } : {}),
    maps: mapsList,
    map,
    ...(here ? {} : { onScreen: { map: ui.map, note: localized('You work on another map than the one on the screen. ui and events describe the screen.').in(locale) } }),
    ...(locks.length ? { locks: locks.slice(0, 20).map(({ id, by, name, branch, reason }) => ({ id, by: by === 'user' ? 'user' : name, branch, ...(reason ? { reason } : {}), ...(by === seat?.actor ? { yours: true } : {}) })), lockCount: locks.length } : {}),
    ui: { ...ui },
    selection,
    ...(moved ? { selectionNote: localized('selection has the nodes that were selected when the user asked you. The user or an AI has selected others since then (ui.selection).').in(locale) } : {}),
    recentEvents: nEvents > 0 ? events.slice(-nEvents) : [], // 0 gives no history (handled separately, because slice(-0) would return everything)
    git: { ...(await git.status().catch((e) => ({ error: e.message }))), ...(gitPaused() ? { autoCommitPausedUntil: new Date(gitPausedUntil).toISOString() } : {}) },
  };
}

const sessionPath = path.join(STATE, 'session.json');
const sessionTemp = path.join(STATE, 'session-' + process.pid + '.tmp');
let sessionQueue = Promise.resolve();
let stateTimer = null;
function queueSession(operation) {
  const next = sessionQueue.then(operation);
  sessionQueue = next.catch(() => {});
  return next;
}
/** Replace a file. Another program, such as antivirus software, can hold it for a moment, so try a few times (as for maps in core/main.js). */
async function replaceFile(from, to) {
  for (let i = 0; ; i++) {
    try { return await fs.promises.rename(from, to); } catch (err) {
      if (i >= 4 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
      await new Promise((resolve) => setTimeout(resolve, 40 * 2 ** i));
    }
  }
}
async function writeSession(patch) {
  const snapshot = await getState(50);
  if (patch) Object.assign(snapshot.ui, patch);
  try {
    await fs.promises.writeFile(sessionTemp, JSON.stringify({ updatedAt: new Date().toISOString(), ...snapshot, mapViews, seats: seats.saved() }, null, 2));
    await replaceFile(sessionTemp, sessionPath);
  } catch (err) {
    await fs.promises.rm(sessionTemp, { force: true }).catch(() => {});
    throw err;
  }
}
/** Before the process ends: keep the open map and the view, which are otherwise written a moment later. */
function saveViewNow() {
  const temp = path.join(STATE, 'session-exit.tmp');
  fs.writeFileSync(temp, JSON.stringify({ ...readJSON(sessionPath, {}), updatedAt: new Date().toISOString(), ui, mapViews, seats: seats.saved() }, null, 2));
  fs.renameSync(temp, sessionPath);
}
function scheduleStateWrite() {
  if (stateTimer) return;
  stateTimer = setTimeout(() => {
    stateTimer = null;
    queueSession(() => writeSession()).catch(() => {});
  }, 400);
}

// ---------- Built-in terminal ----------
const pty = createPtyManager({
  ROOT, getConfig, port: PORT, log: (t, d) => log(t, d),
  onData: (agent, data) => { seats.output(agent); broadcast({ type: 'pty', op: 'data', agent, data }); },
  // A program that ends normally leaves its seat. After an error, the seat stays, so that the user can read the message.
  onExit: (agent, code, hint, text, killed) => {
    broadcast({ type: 'pty', op: 'exit', agent, code, hint, text });
    if (killed) return;
    if (code === 0) closeSeat(agent); else seats.ended(agent, true);
  },
});
seats.restore(saved.seats);
firstSeat();
setInterval(() => seats.sweep(), 1000).unref();

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.map': 'application/json' };
const STATIC = [
  ['/app/', path.join(ROOT, 'app')], ['/shared/', path.join(ROOT, 'shared')], ['/plugins/', path.join(ROOT, 'plugins')],
  ['/vendor/xterm/', path.join(ROOT, 'node_modules/@xterm/xterm')], ['/vendor/xterm-fit/', path.join(ROOT, 'node_modules/@xterm/addon-fit')],
  ['/vendor/xterm-unicode11/', path.join(ROOT, 'node_modules/@xterm/addon-unicode11')],
];
const okHost = (h) => [`localhost:${PORT}`, `127.0.0.1:${PORT}`].includes(h);
const isPage = (o) => [`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`].includes(o); // Browsers always send Origin with POST and WebSocket
const okOrigin = (o) => !o || isPage(o);
/**
 * Name to record for an HTTP call. Some operations are only for the user (approving programs, opening files), so only
 * the page of the app may call as the user. Others are AI agents, whatever name they give.
 */
const callerOf = (actor, origin) => (actor === 'user' && isPage(origin) ? 'user' : /^ai(:[^\s:]{1,60})?$/.test(actor) ? actor : 'ai');
/** What an AI outside the app says about its process, checked (server/seats.js). */
const clientOf = (c) => ({ token: typeof c?.token === 'string' ? c.token.slice(0, 80) : null, session: typeof c?.session === 'string' ? c.session.slice(0, 80) : null, parent: Number(c?.parent) || null, pid: Number.isSafeInteger(c?.pid) && c.pid > 0 ? c.pid : null });
/**
 * Headers of every response: other sites cannot show the app in a frame (clicks could be stolen) or read its files, and
 * frames inside the app, such as the HTML viewer, cannot go to other sites with the data of the map.
 */
const SECURITY_HEADERS = {
  'Content-Security-Policy': "frame-ancestors 'none'; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'",
  'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin',
};

function sendFile(res, file, locale) {
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(localized('Not found').in(locale)); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
}
/** GET /api/state. The prompt hook of an AI names its session, and ask=1 marks a new request of the user. */
function stateFor(q, locale) {
  const actor = q.get('actor') || '', client = { session: q.get('session') || null, parent: Number(q.get('parent')) || null };
  const own = seats.find(actor), seat = own && !own.external ? own : seats.bySession(client);
  if (q.get('ask')) { if (seat) seats.ask(seat, { signal: true }); else if (client.session || client.parent) seats.askFrom(client); }
  return getState(Number(q.get('events')) || 25, locale, seat);
}
const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };

const server = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  // Refuse calls from other sites, because this server has a terminal
  if (!okHost(req.headers.host) || !okOrigin(req.headers.origin)) { res.writeHead(403); res.end('forbidden'); return; }
  const locale = localize(httpLanguages(req));
  let url, p;
  try { url = new URL(req.url, 'http://localhost'); p = decodeURIComponent(url.pathname); } catch { res.writeHead(400); res.end('bad request'); return; }
  try {
    if (req.method === 'GET') {
      if (p === '/') return sendFile(res, path.join(ROOT, 'app/index.html'), locale);
      if (p === '/recovery') return sendFile(res, path.join(ROOT, 'server/recovery.html'), locale);
      if (p === '/api/state') return json(res, 200, await stateFor(url.searchParams, locale));
      if (p === '/api/tools') return json(res, 200, await listTools(locale));
      if (p === '/api/plugins') return json(res, 200, fs.readdirSync(path.join(ROOT, 'plugins')).filter((f) => f.endsWith('.js')).sort());
      for (const [prefix, dir] of STATIC) {
        if (p.startsWith(prefix)) {
          const file = path.normalize(path.join(dir, p.slice(prefix.length)));
          if (!file.startsWith(dir + path.sep)) break;
          return sendFile(res, file, locale);
        }
      }
      res.writeHead(404); res.end(localized('Not found').in(locale)); return;
    }
    if (req.method === 'POST' && p === '/api/call') {
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 50e6) throw localizedError(localized('Request is too large')); }
      const { tool, args, actor, client } = JSON.parse(body || '{}');
      const by = callerOf(actor, req.headers.origin);
      // Hooks run beside an AI. They get its seat if it has one, but never a seat of their own
      const seat = by === 'user' ? null : client?.hook ? seats.bySession(client) || seats.find(by) : seats.caller(by, clientOf(client));
      try { return json(res, 200, { ok: true, result: await callTool(tool, args, seat?.actor || by, locale, seat) }); }
      catch (err) { return json(res, 200, { ok: false, ...errorFields(err), error: errorIn(err, locale) }); }
    }
    res.writeHead(405); res.end();
  } catch (err) { json(res, 500, { ok: false, ...errorFields(err), error: errorIn(err, locale) }); }
});

// ---------- WebSocket (browser) ----------
const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  // Only the page of the app, because everything over this connection counts as done by the user
  if (!okHost(req.headers.host) || !isPage(req.headers.origin) || !/^\/ws(\?|$)/.test(req.url)) { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
});
wss.on('connection', (ws) => {
  browsers.add(ws);
  ws.send(JSON.stringify({ type: 'hello', ui, maps: mapsList, config: { agents: config.agents, defaultAgent: config.defaultAgent }, core: { status: coreStatus, error: coreError }, events: events.slice(-100), restartNeeded, ptyAvailable: pty.available, runningAgents: pty.running(), seats: seats.list(), ...lockState, version: VERSION, platform: process.platform, osBuild: Number(os.release().split('.')[2]) || 0 }));
  log('browser_connected', { count: browsers.size });
  ws.on('close', () => { browsers.delete(ws); });
  ws.on('message', async (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.type === 'call') {
      try { ws.send(JSON.stringify({ type: 'result', id: m.id, result: await callTool(m.tool, m.args, 'user', localize(m.locale)) })); }
      catch (err) { ws.send(JSON.stringify({ type: 'result', id: m.id, ...errorFields(err) })); }
    } else if (m.type === 'ui') {
      const patch = m.patch || {};
      try {
        await applyUI(routePatch(mapViews, ui, patch, m.map), { from: ws });
        if (m.event) log('ui', m.event, 'user');
        if (Number.isSafeInteger(m.requestId)) {
          ws.send(JSON.stringify({ type: 'ui-saved', requestId: m.requestId, language: ui.language }));
        }
      } catch (err) {
        ws.send(JSON.stringify({ type: 'ui-saved', requestId: m.requestId, language: ui.language, ...errorFields(err) }));
      }
    } else if (m.type === 'client_error') {
      const e = { at: new Date().toISOString(), message: String(m.message).slice(0, 500), stack: String(m.stack || '').slice(0, 1500) };
      clientErrors.push(e); if (clientErrors.length > 20) clientErrors.shift();
      log('client_error', e, 'browser');
    } else if (m.type === 'seat') {
      const s = seats.get(m.id);
      if (m.op === 'open' && config.agents?.[m.kind]) { const x = seats.open(m.kind, { map: mapsList.includes(m.map) ? m.map : null }); tellSeats(); setUI({ agent: x.id }); }
      else if (m.op === 'close') closeSeat(m.id);
      else if (m.op === 'map' && s) seats.assign(s, mapsList.includes(m.map) ? m.map : null);
      log('seat', { op: m.op, id: m.id, kind: m.kind, map: m.map }, 'user');
    } else if (m.type === 'pty') {
      try {
        if (m.op === 'start') {
          const existing = pty.running().includes(m.agent);
          if (existing) ws.send(JSON.stringify({ type: 'pty', op: 'replay', agent: m.agent, data: pty.buffer(m.agent) }));
          else {
            const seat = seats.get(m.agent);
            if (!seat || seat.external) return;
            pty.start(m.agent, seat.kind, m.cols, m.rows, localize(m.locale));
            seats.ended(m.agent, false);
          }
          seats.resized(m.agent);
          pty.resize(m.agent, m.cols, m.rows);
        } else if (m.op === 'input') { seats.typed(m.agent, String(m.data)); pty.input(m.agent, m.data); }
        else if (m.op === 'resize') { seats.resized(m.agent); pty.resize(m.agent, m.cols, m.rows); }
        else if (m.op === 'kill') { pty.kill(m.agent); seats.ended(m.agent, true); }
      } catch (err) { ws.send(JSON.stringify({ type: 'pty', op: 'data', agent: m.agent, data: `\r\n\x1b[31m${err.message}\x1b[0m\r\n` })); }
    }
  });
});

// ---------- Watching files: apply program changes automatically ----------
const changedFiles = new Set();
// Windows can report a change even if the contents are the same, for example after cloud storage syncs or an attribute
// changes.
// To avoid needless reloads and restart notices, compare fingerprints of the contents and react only to real changes.
const fileSig = new Map(); // Relative path to fingerprint of the contents (null if the file is missing)
const sigOf = (rel) => { try { const st = fs.statSync(path.join(ROOT, rel)); return st.isFile() ? crypto.createHash('sha1').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex') : 'dir'; } catch { return null; } };
function watch(dir, handler) {
  try {
    for (const f of fs.readdirSync(path.join(ROOT, dir), { recursive: true })) { const rel = dir + '/' + String(f).replace(/\\/g, '/'); fileSig.set(rel, sigOf(rel)); }
    fs.watch(path.join(ROOT, dir), { recursive: true }, (_e, f) => {
      if (!f || /(~|\.tmp|\.swp)$/.test(f)) return;
      const rel = dir + '/' + String(f).replace(/\\/g, '/');
      const sig = sigOf(rel);
      if (sig === 'dir' || (fileSig.has(rel) ? fileSig.get(rel) : null) === sig) return; // Same contents
      fileSig.set(rel, sig);
      handler(rel);
    });
  } catch (err) { console.error(localized('Could not watch:').in(localize()), dir, err.message); }
}
function toolChanged(file, action) {
  changedFiles.add(file);
  lastToolChange = Date.now();
  scheduleCommit('tool');
  debounce('toolchange', 300, () => {
    const files = [...changedFiles]; changedFiles.clear();
    log('tool_changed', { files, note: localized('The app loaded an external change to the program').in(localize()) }, 'external');
  });
  action();
}
for (const dir of ['app', 'plugins']) watch(dir, (f) => toolChanged(f, () => debounce('reload', 300, () => broadcast({ type: 'reload' }))));
watch('shared', (f) => toolChanged(f, () => { debounce('core', 300, () => restartCore(localized('Change in shared/').in(localize()))); debounce('reload', 500, () => broadcast({ type: 'reload' })); }));
watch('server', (f) => toolChanged(f, () => {
  if (f.startsWith('server/core/')) debounce('core', 300, () => restartCore(f + localized(' changed').in(localize())));
  // The CLI of an AI agent loads mcp.js, cli.js, and client.js in a new process each time, so they need no restart
  else if (f.endsWith('.js') && !['server/mcp.js', 'server/cli.js', 'server/client.js'].includes(f)) { restartNeeded = true; broadcast({ type: 'restart_needed' }); }
}));
watch('maps', () => scheduleCommit('data'));
// watchFile also reports changes of attributes only. In a cloud storage folder, merely reading the file can cause one
let configSig = sigOf('config.json');
fs.watchFile(path.join(ROOT, 'config.json'), { interval: 1000 }, () => {
  const sig = sigOf('config.json');
  if (sig === configSig) return; // Same contents
  configSig = sig;
  config = readJSON(path.join(ROOT, 'config.json'), config); scheduleCommit('tool'); broadcast({ type: 'reload' });
});

// ---------- Start and shutdown ----------
let stopping = false;
/** Waits for a save by Git, because the lock of a save that is cut off would block all later ones. A second Ctrl+C stops at once. */
async function shutdown(code = 0) {
  if (!stopping) { stopping = true; await git.idle(10_000).catch(() => {}); }
  try { saveViewNow(); } catch { /* Ignore */ }
  try { pty.killAll(); } catch { /* Ignore */ }
  try { core?.kill(); } catch { /* Ignore */ }
  try { fs.unlinkSync(path.join(STATE, 'server.json')); } catch { /* Ignore */ }
  process.exit(code);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('uncaughtException', (err) => { console.error(err); log('kernel_error', { error: err.stack || String(err) }); });
process.on('unhandledRejection', (err) => { console.error(err); log('kernel_error', { error: err?.stack || String(err) }); });

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') console.error(localized('Port {port} is in use. Check for an existing instance or select another port in config.json.', { port: PORT }).in(localize()));
  else console.error(err);
  process.exit(1);
});

const gitProblem = await git.init(localize());
if (gitProblem) console.warn(localized('Git warning: {error}', { error: gitProblem }).in(localize()));
server.listen(PORT, '127.0.0.1', async () => {
  fs.writeFileSync(path.join(STATE, 'server.json'), JSON.stringify({ port: PORT, pid: process.pid, startedAt: new Date().toISOString() }));
  startCore();
  const url = `http://localhost:${PORT}`;
  console.log(localized('The app is running at {url}', { url }).in(localize()));
  console.log(localized('Press Ctrl+C in this window to stop the app.').in(localize()));
  try { const r = await git.checkpoint(localized('Startup state').in(localize()), localized('Automatic: ').in(localize()), localize()); if (r.committed) log('git_checkpoint', { hash: r.hash, message: r.message }); } catch (err) { console.warn('Git:', err.message); }
  if (config.openBrowser !== false && !process.argv.includes('--no-open')) {
    const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
    exec(cmd, () => {});
  }
});

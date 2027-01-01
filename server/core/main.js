// Core process: holds the map documents and runs tool calls.
// kernel.js starts it as a child process, and restarts it when this folder or shared/ changes.
// Messages: parent to child {id, tool, args, actor}; child to parent {id, result|error} and {event, ...}
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { normalizeDoc, newDoc, applyNewMapDefaults, nowISO, findNode, ulid, commentedTargets, commentTarget, syncTitle, oneLine, walk, isLocalLink } from '../../shared/model.js';
import { tools as docTools, toolMap } from './ops.js';
import { parseAny, exportAny, guessFormat, countNodes } from './io.js';
import { browse, openInOS, backupFile, listBackups, restoreBackup, resolvePath, isInside, resetImportedRefRoles } from './refs.js';
import { allowNetworkPath, checkNetworkPath } from './network-paths.js';
import { touchFolder, pinFolder, hideFolder, listFolders } from './folders.js';
import { launchSettings, setLaunchSettings, shortcutTarget, launchFile } from './launch.js';
import { reportPerf, getPerf } from './perf.js';
import { isReadCall } from '../../shared/viewonly.js';
import { startUICheck, checkNow } from './uicheck.js';
import { snapshot, diffSnap, applyPatch, buildDoc, isPluginActor } from './history.js';
import { createLocks, brokenLock, contentOf, isAI } from './locks.js';
import { loadServerParts, pluginTools, findPluginTool, exposedTools, findExposedTool, guardChange, pluginContext, autoPlan, approvedOf, pluginSetup, setPluginSetup, pluginState, forgetPlugins, reportPlugins, setCoreHooks, removeImportedPluginApprovals } from './plugins.js';
import { fork } from 'node:child_process';
import { clientLocale } from '../client.js';
import { SCOPES } from '../git.js';
import { DELETE_REASON } from '../../shared/reserved.js';
import { textFor, setTextLocale, localizedError, textIn, errorIn, packText } from '../../shared/t.js';

const { t: localized } = textFor(import.meta.url);
setTextLocale(clientLocale);
const historyLabels = {
  text: localized('Text'),
  note: localized('Note'),
  link: localized('Link'),
  color: localized('Color'),
  parent: localized('Position (parent)'),
  root: localized('(root)'),
  flag: localized('(present)'),
  tag: localized('Tag “{key}”'),
  limit: localized('Showing up to {limit} checkpoints. Increase limit to see more. '),
  autosave: localized('Automatic Git checkpoints group changes made within about two minutes.'),
};
// State of the host for automatic processing (see below). Defined here so that file watchers and early tool calls can
// use it.
let autoHost = null, activeMap = null, chainNow = 0, hostFails = 0, planSig = '';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MAPS = path.join(ROOT, 'maps');
fs.mkdirSync(MAPS, { recursive: true });

const docs = new Map(); // name to { doc, text (file contents last read or written), undo[], redo[], snap (current snapshot, server/core/history.js) }
// An undo or redo entry is { patch (earlier form of changed nodes), actor, label }. Changes by plugins (actor
// "plugin:name") are not recorded.
/** Current snapshot, created if missing. Call it before changing the map, so that it holds the state at that time. */
const snapOf = (e) => (e.snap || (e.snap = snapshot(e.doc)));
const send = (m) => { if (process.send) process.send(m); };
const names = new Map(); // Actor of an AI -> name on the screen, as the kernel tells it with each call
const locks = createLocks({ file: path.join(ROOT, 'state', 'locks.json'), changed: (info) => send({ event: 'locks', ...info }) });
const fileOf = (name) => path.join(MAPS, name + '.json');
const safeName = (name) => {
  const s = String(name || '').trim().replace(/\.json$/i, '').replace(/[\\/:*?"<>|\s]+/g, '-');
  if (!s || s.startsWith('.')) throw localizedError(localized('Invalid map name'));
  return s;
};
const listMaps = () => fs.readdirSync(MAPS).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
const serialize = (doc) => JSON.stringify(doc, null, 2) + '\n';

/**
 * Errors while a file is held for a moment, for example by cloud storage or antivirus software. Waiting a little
 * usually helps.
 */
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/**
 * Save a map to its file. Writes under another name and then replaces the file, and only then updates entry.text (the
 * saved contents).
 * Throws if it fails. The caller then restores the document and the history, so that the screen, history, and file
 * never differ.
 */
function persist(name, entry) {
  syncTitle(entry.doc); // The title always equals the root text
  const text = serialize(entry.doc), tmp = fileOf(name) + '.tmp';
  try {
    fs.writeFileSync(tmp, text);
    for (let i = 0; ; i++) {
      try { fs.renameSync(tmp, fileOf(name)); break; } catch (err) { if (i >= 4 || !BUSY.has(err.code)) throw err; pause(40 * 2 ** i); }
    }
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* If it remains, the next save overwrites it */ }
    throw localizedError(localized('This change was canceled because the map “{name}” could not be saved ({error}). Wait a moment and try again.', { name, error: err.code || err.message }));
  }
  entry.text = text;
}
/** Announce a finished save. An error here does not undo the save. */
function announce(name, e, actor, label, patch) {
  try { send({ event: 'doc', map: name, doc: e.doc, actor, label }); notifyAuto(name, actor, label, patch); }
  catch (err) { console.error(err); }
}

function load(name) {
  name = safeName(name);
  let e = docs.get(name);
  if (e) { snapOf(e); return e; } // Every tool comes through here first, so a snapshot always exists before any change
  if (!fs.existsSync(fileOf(name))) throw localizedError(localized('Map not found: {value1}. Use list_maps to see available maps.', { value1: name }));
  const text = fs.readFileSync(fileOf(name), 'utf8');
  const doc = JSON.parse(text.replace(/^﻿/, ''));
  e = { doc, text, undo: [], redo: [] };
  if (normalizeDoc(doc, 'system')) persist(name, e);
  e.snap = snapshot(e.doc);
  docs.set(name, e);
  return e;
}

function commit(name, e, _before, actor, label) {
  syncTitle(e.doc); // The title equals the root text. Set it before taking the snapshot.
  const prev = snapOf(e), next = snapshot(e.doc);
  const patch = diffSnap(prev, next);
  if (!patch) return false;
  name = safeName(name);
  locks.check(name, prev, next, patch, actor); // Stops here if the change breaks a lock of someone else
  persist(name, e); // A failure stops here, and the snapshot and history stay as they are. The caller restores the document
  e.snap = next;
  if (!isPluginActor(actor)) {
    e.undo.push({ patch, actor, label });
    if (e.undo.length > 200) e.undo.shift();
    e.redo = [];
  }
  locks.used(actor);
  announce(name, e, actor, label, patch);
  return true;
}

/**
 * Undo (from = 'undo', to = 'redo') or redo (the reverse). The history changes only after the save succeeded.
 * The user undoes the last change of anyone, and the result says whose it was. An AI undoes only its own.
 */
function stepHistory(name, from, to, actor) {
  const e = load(name), ent = e[from].at(-1);
  if (!ent) return null;
  if (isAI(actor) && ent.actor !== actor) throw localizedError(localized('The last change was not made by you, so you cannot undo it. Change the nodes back instead, or ask the user to press Ctrl+Z.'));
  const prev = snapOf(e), { snap, inverse } = applyPatch(prev, ent.patch), doc = e.doc;
  locks.check(name, prev, snap, inverse, actor);
  e.doc = buildDoc(snap);
  try { persist(name, e); } catch (err) { e.doc = doc; throw err; }
  e.snap = snap;
  e[from].pop();
  e[to].push({ patch: inverse, actor: ent.actor, label: ent.label });
  announce(name, e, actor, from, inverse);
  // Nodes that really changed. Their parents are in the patch too if only the list of children differs
  const real = inverse.nodes.filter(([id, was]) => { const now = snap.nodes.get(id) ?? null; return was === null || now === null || contentOf(was) !== contentOf(now); });
  const [id, was] = real[0] || inverse.nodes[0] || [];
  return { left: e[from].length, by: ent.actor, nodes: real.length || inverse.nodes.length, ...(id ? { text: oneLine(JSON.parse(was ?? snap.nodes.get(id)).text, 30) } : {}) };
}

function runDocTool(name, toolName, args, actor, locale) {
  const e = load(name);
  // An app tool, or a plugin tool called by its own name (expose; an error if the plugin is off in this map)
  const t = toolMap.get(toolName) || findExposedTool(e.doc, toolName)?.def;
  const ctx = { actor, ts: nowISO(), map: name, locale };
  if (!t.mutates) return t.run(e.doc, args, ctx);
  snapOf(e); // Snapshot before the change, for calculating the undo entry
  const before = JSON.stringify(e.doc);
  try {
    const result = t.run(e.doc, args, ctx);
    commit(name, e, before, actor, toolName);
    return result;
  } catch (err) {
    e.doc = JSON.parse(before); // Restore after a failure
    throw err;
  }
}

// ---------- Tools for several documents ----------
const S = { type: 'string' }, B = { type: 'boolean' };
/** Overview of one map, for the management window and list_maps with detail. */
function mapInfo(name, runs) {
  const st = fs.statSync(fileOf(name), { throwIfNoEntry: false });
  try {
    const d = load(name).doc;
    let nodes = 0; (function rec(n) { nodes++; (n.children || []).forEach(rec); })(d.root);
    const comments = commentedTargets(d).reduce((s, x) => s + x.comments.length, 0);
    return { name, title: d.root.text ?? '', rootNote: d.root.note || '', nodes, groups: d.groups.length, refs: (d.refs || []).filter((r) => !r.internal).length, dataFiles: countDataFiles(name), comments, ...(runs ? { extensionOn: runs(d) } : {}), createdAt: d.root.meta?.system?.createdAt || null, updatedAt: st ? new Date(st.mtimeMs).toISOString() : null, size: st?.size ?? null };
  } catch (err) { return { name, error: err.message, updatedAt: st ? new Date(st.mtimeMs).toISOString() : null, size: st?.size ?? null }; }
}
/**
 * Data folder of a map (maps/<map name>.data/), used by the files plugin, internal files on the references tab, and
 * the HTML viewer.
 */
const dataDirOf = (name) => path.join(MAPS, name + '.data');
/** Number of files in the data folder (0 if missing). */
function countDataFiles(name) {
  let n = 0;
  (function rec(d) { let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of ents) { if (e.isDirectory()) rec(path.join(d, e.name)); else n++; } })(dataDirOf(name));
  return n;
}
/** If a data folder exists, throw unless the caller chose true or false for including it. The user must be asked first. */
function needDataChoice(name, choice, param) {
  const n = countDataFiles(name);
  if (n && typeof choice !== 'boolean') throw localizedError(localized('Map “{name}” has a data folder, maps/{name}.data/, containing {count} files. Specify whether to include it ({param}: true or false). AI must ask the user before choosing.', { name, count: n, param }));
  return n > 0 && choice === true;
}
/** The map title is the root text. Changing either one changes both. */
const setMapTitle = (doc, title) => { doc.root.text = String(title); syncTitle(doc); };
/** Root text (title) in the backup of a deleted map, or empty if unreadable. */
const backupTitle = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^﻿/, '')).root?.text ?? ''; } catch { return ''; } };
/** Whether a map with the name exists. Compares names, because Windows ignores letter case. */
const mapExists = (name) => listMaps().some((m) => m.toLowerCase() === name.toLowerCase());
/** Find a free name by adding -2, -3, and so on. */
const uniqueName = (base) => { if (!mapExists(base)) return base; for (let i = 2; ; i++) { const c = `${base}-${i}`; if (!mapExists(c)) return c; } };

const extraTools = [
  {
    name: 'list_maps', description: localized('List map names. Use detail:true for titles, node counts, and other details. With detail, plugin: extension ID adds extensionOn, whether it is on in each map.'),
    params: { detail: { type: 'boolean' }, plugin: { type: 'string' } },
    run: (a) => { if (!a.detail) return listMaps(); const runs = a.plugin ? pluginState(a.plugin) : null; return listMaps().map((name) => mapInfo(name, runs)); },
  },
  // ---------- Server part of plugins (server/core/plugins.js, plugins/<name>/server.js) ----------
  {
    name: 'plugin_tools', description: localized('List the tools exposed by extensions enabled for this map.'),
    params: { map: S },
    run: (a, _actor, locale) => pluginTools(load(a.map).doc, locale),
  },
  {
    name: 'plugin_context', description: localized('Read extension context for AI, including map-linked instructions and other relevant material.'),
    params: { map: S, session: S, reset: B, format: S, everyAI: B, about: S },
    run: (a, actor, locale) => { const name = safeName(a.map); return pluginContext(load(name).doc, { map: name, session: a.session || '', reset: !!a.reset, everyAI: !!a.everyAI, format: a.format || '', about: a.about || '', actor, locale }); },
  },
  {
    name: 'plugin_call', description: localized('Invoke a tool provided by the named extension. Pass plugin, tool, and args.'),
    params: { map: S, plugin: S, tool: S, args: { type: 'object' } }, required: ['plugin', 'tool'],
    run: (a, actor, locale) => {
      const name = safeName(a.map), e = load(name);
      const def = findPluginTool(e.doc, a.plugin, a.tool);
      const ctx = { actor, ts: nowISO(), map: name, plugin: a.plugin, locale };
      if (!def.mutates) return def.run(e.doc, a.args || {}, ctx);
      const before = JSON.stringify(e.doc);
      try { const r = def.run(e.doc, a.args || {}, ctx); commit(name, e, before, actor, a.plugin + ':' + a.tool); return r; }
      catch (err) { e.doc = JSON.parse(before); throw err; }
    },
  },
  // ---------- Performance records (server/core/perf.js) ----------
  {
    name: 'report_perf', description: localized('Record performance measurements from the browser.'),
    params: { stats: { type: 'object' }, map: S, nodes: { type: 'number' }, view: S },
    run: (a) => reportPerf(a),
  },
  {
    name: 'get_perf', description: localized('Read browser timing and performance measurements. Use reset:true to clear them.'),
    params: { minutes: { type: 'number' }, map: S, reset: B },
    run: (a, _actor, locale) => getPerf(a, locale),
  },
  {
    name: 'check_ui', description: localized('Check application source code against the application\'s user interface rules.'),
    params: {},
    run: () => checkNow(ROOT),
  },
  {
    name: 'rename_map', mutates: true, description: localized('Rename a map or update its title. If the map has an internal data folder, set moveData to the user\'s choice before renaming it.'),
    params: { name: S, to: S, title: S, moveData: B }, required: ['name', 'to'],
    run: (a, actor, locale) => {
      const from = safeName(a.name);
      let to = safeName(a.to);
      // Allow a change of letter case only. If another map has the name, choose a free one.
      if (from !== to && from.toLowerCase() !== to.toLowerCase()) to = uniqueName(to);
      const e = load(from);
      let movedData = false;
      if (from !== to) {
        const moveData = needDataChoice(from, a.moveData, 'moveData');
        const sameDir = from.toLowerCase() === to.toLowerCase();
        if (moveData && !sameDir && fs.existsSync(dataDirOf(to))) throw localizedError(localized('The data folder maps/{value1}.data/ already exists. Clear it first or use moveData: false.', { value1: to }));
        if (a.title) setMapTitle(e.doc, a.title);
        docs.delete(from);
        locks.renameMap(from, to);
        const tmp = path.join(MAPS, to + '.renaming.tmp');
        fs.renameSync(fileOf(from), tmp);
        fs.renameSync(tmp, fileOf(to)); // Go through a temporary name, so that a change of letter case only also takes effect
        if (moveData) {
          const dtmp = path.join(MAPS, to + '.renaming.data.tmp');
          fs.renameSync(dataDirOf(from), dtmp);
          fs.renameSync(dtmp, dataDirOf(to));
          movedData = true;
        }
        docs.set(to, e);
        persist(to, e);
        e.snap = snapshot(e.doc); // The title changed, so take a new snapshot to keep it out of the next undo
      } else if (a.title) { const before = JSON.stringify(e.doc); setMapTitle(e.doc, a.title); try { commit(to, e, before, actor, 'rename_map'); } catch (err) { e.doc = JSON.parse(before); throw err; } }
      send({ event: 'maps', maps: listMaps() });
      if (from !== to) send({ event: 'log', type: 'map_renamed', detail: { from, to } });
      return { from, to, title: e.doc.title, ...(movedData ? { movedData: true } : {}) };
    },
  },
  {
    name: 'duplicate_map', mutates: true, description: localized('Copy a map to a new name. Use copyData to specify whether to copy its internal files when the user has chosen.'),
    params: { name: S, to: S, title: S, copyData: B }, required: ['name'],
    run: (a, actor, locale) => {
      const from = safeName(a.name);
      let to = a.to ? safeName(a.to) : localized('{value1}-Copy', { value1: (from) }).in(locale);
      if (!a.to) for (let i = 2; mapExists(to); i++) to = localized('{value1}-Copy{value2}', { value1: (from), value2: (i) }).in(locale);
      if (mapExists(to)) throw localizedError(localized('A map with this name already exists: {value1}', { value1: to }));
      const copyData = needDataChoice(from, a.copyData, 'copyData');
      if (copyData && fs.existsSync(dataDirOf(to))) throw localizedError(localized('The data folder maps/{value1}.data/ already exists. Clear it first or use copyData: false.', { value1: to }));
      const doc = JSON.parse(JSON.stringify(load(from).doc));
      doc.id = ulid();
      setMapTitle(doc, a.title || (doc.title ? doc.title + localized(' (Copy)').in(locale) : to));
      // Unsent comments are drafts of the original map, so do not copy them
      for (const t of commentedTargets(doc)) commentTarget(doc, t.kind, t.id)?.set([]);
      normalizeDoc(doc, actor);
      const e = { doc, undo: [], redo: [] };
      if (copyData) fs.cpSync(dataDirOf(from), dataDirOf(to), { recursive: true });
      else if (Array.isArray(doc.refs)) { doc.refs = doc.refs.filter((r) => !r.internal); if (!doc.refs.length) delete doc.refs; } // Without copying the data folder, leave out the records of internal files too
      persist(to, e); docs.set(to, e);
      send({ event: 'maps', maps: listMaps() });
      return { from, name: to, title: doc.title, ...(copyData ? { copiedData: true } : {}) };
    },
  },
  {
    name: 'delete_map', mutates: true, description: localized('Back up and delete a map, leaving internal files. Ask the user before deleting.'),
    params: { name: S }, required: ['name'],
    run: (a, actor, locale) => {
      const name = safeName(a.name);
      if (!mapExists(name)) throw localizedError(localized('Map not found: {value1}', { value1: name }));
      if (locks.others(name, actor).length) throw localizedError(localized('The map “{map}” has nodes locked by others. Remove the locks before deleting it.', { map: name }));
      if (listMaps().length <= 1) throw localizedError(localized('Create another map before deleting the last one'));
      const b = backupFile(fileOf(name), { by: actor, reason: DELETE_REASON, locale });
      if (!b.backedUp && !b.id) throw localizedError(localized('Deletion stopped because the map could not be backed up: {value1}', { value1: (b.skipped || '') }));
      docs.delete(name);
      locks.dropMap(name);
      fs.unlinkSync(fileOf(name));
      const maps = listMaps();
      send({ event: 'maps', maps });
      send({ event: 'log', type: 'map_deleted', detail: { name, next: maps[0] } });
      return { deleted: name, backupId: b.id, note: localized('Use restore_map to restore the map').in(locale) };
    },
  },
  {
    name: 'list_deleted_maps', description: localized('List deleted maps that can be restored from backup.'),
    params: { limit: { type: 'number' } },
    run: (a) => listBackups(MAPS, 500).filter((b) => b.reason === DELETE_REASON).slice(0, a.limit || 50)
      .map((b) => ({ id: b.id, name: path.basename(b.original).replace(/\.json$/i, ''), title: backupTitle(b.backupPath), deletedAt: b.savedAt, by: b.by, size: b.size, exists: mapExists(path.basename(b.original).replace(/\.json$/i, '')) })),
  },
  {
    name: 'restore_map', mutates: true, description: localized('Restore a deleted map by its backup ID. You can provide a new name.'),
    params: { id: S, name: S }, required: ['id'],
    run: (a) => {
      const b = listBackups(MAPS, 500).find((x) => x.id === a.id && x.reason === DELETE_REASON);
      if (!b) throw localizedError(localized('Backup of the deleted map was not found: {value1}', { value1: a.id }));
      const original = safeName(path.basename(b.original).replace(/\.json$/i, ''));
      const name = a.name ? safeName(a.name) : uniqueName(original);
      if (a.name && mapExists(name)) throw localizedError(localized('A map named “{value1}” already exists. Specify another name with name.', { value1: name }));
      fs.copyFileSync(b.backupPath, fileOf(name));
      send({ event: 'maps', maps: listMaps() });
      return { restored: name };
    },
  },
  {
    name: 'create_map', description: localized('Create a map. name is the filename without its extension. title is the root node text.'),
    params: { name: S, title: S }, required: ['name'],
    run: (a, actor) => {
      const name = safeName(a.name);
      if (fs.existsSync(fileOf(name))) throw localizedError(localized('A map with this name already exists: {value1}', { value1: name }));
      const e = { doc: newDoc(a.title || name, actor), undo: [], redo: [] };
      persist(name, e); docs.set(name, e);
      send({ event: 'maps', maps: listMaps() });
      return { name, rootId: e.doc.root.id };
    },
  },
  // ---------- Locks (server/core/locks.js) ----------
  {
    name: 'lock_nodes', mutates: true, description: localized('Lock nodes so that only you can change them, while others can still read them. branch:true locks the whole branch, including new nodes. Give a short reason. Unlock as soon as you finish. A lock ends by itself when you make no change for a while.'),
    params: { map: S, ids: { type: 'array', items: S }, branch: B, reason: S, allow: { type: 'array', items: S } }, required: ['ids'],
    run: (a, actor) => { const map = safeName(a.map); return { locked: locks.lock(map, snapOf(load(map)), a, actor, names.get(actor)).map(({ id, branch }) => ({ id, branch })), ...(isAI(actor) ? { endsAfterMinutesWithoutChange: locks.minutes } : {}) }; },
  },
  {
    name: 'unlock_nodes', mutates: true, description: localized('Remove locks from nodes. Omit ids to remove all your locks in the map. Only the user can remove the locks of others.'),
    params: { map: S, ids: { type: 'array', items: S } },
    run: (a, actor) => ({ unlocked: locks.unlock(safeName(a.map), a.ids, actor) }),
  },
  {
    name: 'list_locks', description: localized('List the locked nodes of the map, with the owner, reason, and time of the last change.'),
    params: { map: S },
    run: (a, actor) => {
      const map = safeName(a.map), snap = snapOf(load(map));
      locks.prune(map, snap);
      return { minutes: locks.minutes, locks: locks.list(map).map((l) => ({ ...l, text: oneLine(JSON.parse(snap.nodes.get(l.id)).text, 60), at: new Date(l.at).toISOString(), since: new Date(l.since).toISOString(), ...(l.by === actor || l.allow?.includes(actor) ? { youMayChange: true } : {}) })) };
    },
  },
  {
    name: 'set_lock_minutes', mutates: true, description: localized('Set after how many minutes without a change the lock of an AI ends (0 = no limit). This operation is available in the browser only.'),
    params: { minutes: { type: 'number' } }, required: ['minutes'],
    run: (a, actor) => { if (actor !== 'user') throw localizedError(localized('Only the user can change this on the screen')); return { minutes: locks.setMinutes(a.minutes) }; },
  },
  {
    name: 'undo', description: localized('Undo the latest map change.'), params: { map: S },
    run: (a, actor, locale) => {
      const done = stepHistory(safeName(a.map), 'undo', 'redo', actor);
      return done === null ? { ok: false, message: localized('There are no changes to undo').in(locale) } : { ok: true, undoLeft: done.left, by: done.by, nodes: done.nodes, text: done.text };
    },
  },
  {
    name: 'redo', description: localized('Redo the latest undone map change.'), params: { map: S },
    run: (a, actor, locale) => {
      const done = stepHistory(safeName(a.map), 'redo', 'undo', actor);
      return done === null ? { ok: false, message: localized('There are no changes to redo').in(locale) } : { ok: true, redoLeft: done.left, by: done.by, nodes: done.nodes, text: done.text };
    },
  },
  {
    name: 'batch', description: localized('Apply several map operations as one change. Specify ops as {tool,args} entries. An error rolls back the batch.'),
    params: { map: S, ops: { type: 'array', items: { type: 'object' } } }, required: ['ops'],
    run: (a, actor) => {
      const e = load(a.map);
      snapOf(e); // Snapshot before the change
      const before = JSON.stringify(e.doc);
      const ctx = { actor, ts: nowISO(), map: a.map };
      const results = [];
      try {
        for (const op of a.ops) {
          const t = toolMap.get(op.tool) || findExposedTool(e.doc, op.tool)?.def;
          if (!t || t.private) throw localizedError(localized('Tool not available in batch: {value1}', { value1: op.tool }));
          results.push(t.run(e.doc, op.args || {}, ctx));
        }
        commit(a.map, e, before, actor, 'batch');
      } catch (err) { e.doc = JSON.parse(before); throw err; }
      return { results };
    },
  },
  {
    name: 'import_data',
    description: localized('Import Markdown, OPML, FreeMind, or JSON from content or a path. Select mode new, append, or replace. New maps require a name. Append supports parentId.'),
    params: { format: S, content: S, path: S, mode: S, name: S, map: S, parentId: S },
    run: (a, actor, locale) => {
      const content = a.content ?? fs.readFileSync(path.resolve(ROOT, a.path), 'utf8');
      const format = a.format || (a.path ? guessFormat(a.path) : 'markdown');
      const trees = parseAny(format, content);
      if (!trees.length) throw localizedError(localized('No content to import'));
      const mode = a.mode || (a.name ? 'new' : 'append');
      const rootSpec = trees.length === 1 ? trees[0] : { text: a.name || localized('Import').in(locale), children: trees };
      if (mode === 'new') {
        const name = safeName(a.name || rootSpec.text.slice(0, 30));
        if (fs.existsSync(fileOf(name))) throw localizedError(localized('A map with this name already exists: {value1}', { value1: name }));
        const doc = format === 'json' && JSON.parse(content).root ? JSON.parse(content) : applyNewMapDefaults({ title: rootSpec.text, root: rootSpec }); // A map JSON keeps its own settings. Other imports get the display rules of new maps.
        normalizeDoc(doc, actor);
        removeImportedPluginApprovals(doc);
        const resetRoles = resetImportedRefRoles(doc);
        const e = { doc, undo: [], redo: [] };
        persist(name, e); docs.set(name, e);
        send({ event: 'maps', maps: listMaps() });
        return { map: name, rootId: doc.root.id, nodes: countNodes([doc.root]), ...(resetRoles ? { resetRoles } : {}) };
      }
      const e = load(a.map);
      const before = JSON.stringify(e.doc);
      try {
        if (mode === 'replace') {
          e.doc.root = rootSpec; e.doc.groups = []; e.doc.relations = [];
          normalizeDoc(e.doc, actor);
        } else {
          const p = findNode(e.doc, a.parentId || e.doc.root.id);
          if (!p) throw localizedError(localized('The parentId was not found'));
          p.node.children.push(...trees);
          normalizeDoc(e.doc, actor);
        }
        commit(a.map, e, before, actor, 'import');
      } catch (err) { e.doc = JSON.parse(before); throw err; }
      return { map: a.map, nodes: countNodes(trees) };
    },
  },
  {
    name: 'export_data', description: localized('Export a map as Markdown, OPML, FreeMind, or JSON. Pass path to write a file, or omit it to receive the content.'),
    params: { format: S, path: S, map: S }, required: ['format'],
    run: (a) => {
      const text = exportAny(a.format, load(a.map).doc);
      if (!a.path) return text;
      const p = path.resolve(ROOT, a.path);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, text);
      return { saved: path.relative(ROOT, p), bytes: Buffer.byteLength(text) };
    },
  },

  {
    name: 'node_changes', description: localized('Compare the history of a node\'s text, tags, link, note, color, or position across Git checkpoints.'),
    params: { id: S, map: S, limit: { type: 'number' } }, required: ['id'],
    run: (a, _actor, locale) => nodeChanges(safeName(a.map), a.id, Math.min(Math.max(Number(a.limit) || 80, 1), 400), locale),
  },

  {
    name: 'restore_preview', description: localized('List the maps that git_restore would change, remove, or bring back. Changes nothing.'),
    params: { commit: S, scope: S }, required: ['commit'],
    run: (a) => restorePreview(a.commit, a.scope || 'all'),
  },

  // ---------- File operations of references, across maps ----------
  {
    name: 'browse_files', description: localized('List a directory\'s files and folders for the file picker.'),
    params: { path: S },
    run: (a, _actor, locale) => browse(a.path, locale),
  },
  {
    name: 'resolve_path', description: localized('Resolve a file or folder path relative to the application folder and report whether it exists.'),
    params: { path: S, base: S }, required: ['path'],
    run: (a) => {
      const raw = String(a.path ?? '').trim().replace(/^["']+|["']+$/g, '').trim();
      if (!raw) throw localizedError(localized('Enter a file or folder path'));
      const isAbs = /^([A-Za-z]:|[\\/]|~|file:)/i.test(raw);
      const p = a.base && !isAbs ? path.resolve(a.base, raw) : resolvePath(raw);
      const st = fs.statSync(p, { throwIfNoEntry: false });
      if (!st) return { path: p, exists: false };
      return { path: p, exists: true, kind: st.isDirectory() ? 'folder' : 'file', name: path.basename(p) || p, parent: path.dirname(p) };
    },
  },
  {
    name: 'list_folders', description: localized('List pinned folders, frequently used folders, and the last folder used.'),
    params: {}, run: () => listFolders(),
  },
  {
    name: 'touch_folder', description: localized('Record that a folder was used by the file picker.'),
    params: { path: S }, required: ['path'],
    run: (a) => touchFolder(resolvePath(a.path)),
  },
  {
    name: 'pin_folder', description: localized('Pin or unpin a folder in the file picker.'),
    params: { path: S, on: B }, required: ['path'],
    run: (a) => pinFolder(resolvePath(a.path), a.on !== false),
  },
  {
    name: 'hide_folder', description: localized('Hide a frequently used folder from the picker.'),
    params: { path: S }, required: ['path'],
    run: (a) => hideFolder(resolvePath(a.path)),
  },
  {
    name: 'get_launch_settings', description: localized('Read the local file types that can be opened from the browser.'),
    params: {}, run: () => launchSettings(),
  },
  {
    name: 'set_launch_settings', description: localized('Set the allowed types for opening local files. This operation is available in the browser only.'),
    params: { enabled: B, confirm: B, exts: { type: 'array', items: S } },
    run: (a, actor) => setLaunchSettings(a, actor),
  },
  {
    name: 'get_plugin_setup', description: localized('Read which extensions are on for all maps on this computer (first setup). guide: true adds the guide text and which AI agents were found.'),
    params: { guide: B }, run: (a, _actor, locale) => pluginSetup(locale, a),
  },
  {
    name: 'set_plugin_setup', description: localized('Answer the first setup. This operation is available in the browser only.'),
    params: { on: { type: 'array', items: S }, enable: { type: 'array', items: S }, disable: { type: 'array', items: S } },
    run: (a, actor, locale) => setPluginSetup(a, actor, locale),
  },
  {
    name: 'shortcut_target', description: localized('Read the destination of a Windows .lnk shortcut.'),
    params: { path: S }, required: ['path'],
    run: (a) => {
      const p = resolvePath(a.path);
      if (!refContaining(p) && !linkContaining(p)) throw localizedError(localized('Only reference files and files linked from nodes can be inspected: {value1}', { value1: p }));
      return shortcutTarget(p);
    },
  },
  {
    name: 'launch_path', description: localized('Open an allowed local file from the browser after the configured confirmation. Browser-only operation.'),
    params: { path: S }, required: ['path'],
    run: (a, actor, locale) => {
      const p = resolvePath(a.path);
      if (!openablePath(p)) throw localizedError(localized('You can open only references, files linked from nodes, or backups: {value1}', { value1: p }));
      return launchFile(p, actor, locale);
    },
  },
  {
    name: 'read_image', description: localized('Read a local image for display. Supported formats are listed by the tool.'),
    params: { path: S }, required: ['path'],
    run: (a) => {
      const p = resolvePath(a.path);
      if (!refContaining(p) && !linkContaining(p)) throw localizedError(localized('You can load only images linked as references or from nodes: {value1}', { value1: p }));
      const ext = path.extname(p).slice(1).toLowerCase();
      const mime = IMAGE_MIME[ext];
      if (!mime) throw localizedError(localized('This file type cannot be displayed as an image: {value1}', { value1: p }));
      const st = fs.statSync(p, { throwIfNoEntry: false });
      if (!st || !st.isFile()) throw localizedError(localized('Image file not found: {value1}', { value1: p }));
      if (st.size > 30e6) throw localizedError(localized('Image exceeds the 30 MB display limit: {value1}', { value1: p }));
      return { dataUrl: `data:${mime};base64,` + fs.readFileSync(p).toString('base64'), mime, size: st.size, mtime: st.mtime.toISOString() };
    },
  },
  {
    name: 'open_path', description: localized('Show a local file in its containing folder or open a folder. With folder:true, a missing file opens its parent folder if that exists. This tool does not launch local files.'),
    params: { path: S, folder: { type: 'boolean' } }, required: ['path'],
    run: (a, _actor, locale) => {
      const p = resolvePath(a.path);
      if (!openablePath(p)) throw localizedError(localized('You can reveal only files or folders linked as references or from nodes: {value1}', { value1: p }));
      const st = fs.statSync(p, { throwIfNoEntry: false });
      if (a.folder && !st) {
        const dir = path.dirname(p);
        if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw localizedError(localized('Folder not found: {folder}', { folder: dir }));
        return { ...openInOS(dir), note: localized('The link target was not found, so its containing folder was opened') };
      }
      const isFile = !!st && !st.isDirectory();
      const r = openInOS(p, { folder: !!a.folder || isFile, locale });
      return isFile && !a.folder ? { ...r, note: localized('Revealed the file in its folder. To open an allowed file type, click its link in the app.').in(locale) } : r;
    },
  },
  {
    name: 'backup_file',
    description: localized('Back up a linked reference file before editing it.'),
    params: { path: S, reason: S, onlyRefs: { type: 'boolean' } }, required: ['path'],
    run: (a, actor, locale) => {
      const p = resolvePath(a.path);
      if (a.onlyRefs && !refContaining(p)) return { skipped: localized('The file is not a reference').in(locale), path: p };
      return backupFile(p, { by: actor, reason: a.reason || '', locale });
    },
  },
  {
    name: 'list_backups', description: localized('List backed-up versions of linked files.'),
    params: { path: S, limit: { type: 'number' } },
    run: (a) => listBackups(a.path, a.limit || 50),
  },
  {
    name: 'restore_backup', description: localized('Restore a backed-up reference file.'),
    params: { id: S }, required: ['id'],
    run: (a, actor, locale) => restoreBackup(a.id, actor),
  },
];
const extraMap = new Map(extraTools.map((t) => [t.name, t]));

// ---------- Changes of a node, before and after, by comparing earlier Git versions ----------
const gitOut = (args) => new Promise((resolve, reject) => {
  execFile('git', ['-c', 'core.quotepath=false', ...args], { cwd: ROOT, maxBuffer: 20 * 1024 * 1024, windowsHide: true }, (err, out, se) => (err ? reject(new Error((se || err.message).trim())) : resolve(out)));
});
/** Read the contents of several "commit:path" entries at once with git cat-file --batch. Missing ones give null. */
const gitBlobs = (specs) => new Promise((resolve, reject) => {
  const p = spawn('git', ['cat-file', '--batch'], { cwd: ROOT, windowsHide: true });
  const chunks = [];
  p.stdout.on('data', (c) => chunks.push(c));
  p.on('error', reject);
  p.on('close', () => {
    const buf = Buffer.concat(chunks), out = [];
    let i = 0;
    for (let k = 0; k < specs.length && i < buf.length; k++) {
      const nl = buf.indexOf(10, i);
      const head = buf.toString('utf8', i, nl);
      i = nl + 1;
      if (/ missing$/.test(head)) { out.push(null); continue; }
      const size = Number(head.split(' ')[2]);
      out.push(buf.toString('utf8', i, i + size));
      i += size + 1;
    }
    resolve(out);
  });
  p.stdin.end(specs.join('\n') + '\n');
});

/** What git_restore would do: maps that change, disappear (made after that checkpoint), or come back, and other files. */
async function restorePreview(commit, scope) {
  const paths = SCOPES[scope];
  if (!paths) throw localizedError(localized('scope must be all, data, or tool'));
  const full = (await gitOut(['rev-parse', '--verify', commit + '^{commit}'])).trim();
  const [diff, fresh] = await Promise.all([
    gitOut(['diff', '--no-renames', '--name-status', '-z', full, '--', ...paths]),
    gitOut(['ls-files', '--others', '--exclude-standard', '-z', '--', ...paths]), // Saved automatically before restoring, so these disappear too
  ]);
  const out = { change: [], remove: [], back: [], others: 0 }, d = diff.split('\0');
  const put = (state, file) => {
    const map = /^maps\/([^/]+)\.json$/.exec(file)?.[1];
    if (map) out[state === 'A' ? 'remove' : state === 'D' ? 'back' : 'change'].push(map); else out.others++;
  };
  for (let i = 0; i + 1 < d.length; i += 2) put(d[i], d[i + 1]);
  for (const f of fresh.split('\0').filter(Boolean)) put('A', f);
  return out;
}

const CHANGE_FIELDS = ['text', 'note', 'link', 'color', 'parent'];
function nodeSnap(doc, id, locale) {
  const f = findNode(doc, id);
  if (!f) return null;
  const n = f.node, sys = n.meta?.system || {};
  return {
    text: n.text || '', note: n.note || '', link: n.link || '', color: n.style?.color || '',
    parentId: f.parent?.id || null, parent: f.parent ? oneLine(f.parent.text) : localized('(root)').in(locale),
    attrs: n.meta?.attrs || {}, at: sys.updatedAt || null, by: sys.updatedBy || null,
  };
}
const attrText = (v, locale) => (v === undefined ? null : v === true ? localized('(present)').in(locale) : typeof v === 'string' ? v : JSON.stringify(v));
function snapDiff(a, b, locale) {
  const items = [];
  for (const k of CHANGE_FIELDS) {
    if (k === 'parent' ? a.parentId === b.parentId : a[k] === b[k]) continue;
    items.push({ field: k, label: historyLabels[k].in(locale), before: a[k] || null, after: b[k] || null });
  }
  for (const k of [...new Set([...Object.keys(a.attrs), ...Object.keys(b.attrs)])]) {
    if (JSON.stringify(a.attrs[k]) === JSON.stringify(b.attrs[k])) continue;
    items.push({ field: 'attr:' + k, label: localized('Tag “{key}”', { key: k }).in(locale), before: attrText(a.attrs[k], locale), after: attrText(b.attrs[k], locale) });
  }
  return items;
}

async function nodeChanges(name, id, limit, locale = 'ja') {
  const rel = 'maps/' + name + '.json';
  const log = (await gitOut(['log', '-n', String(limit + 1), '--format=%H%x1f%cI', '--', rel]).catch(() => '')).split('\n').filter(Boolean).map((l) => { const [hash, at] = l.split('\x1f'); return { hash, at }; });
  const more = log.length > limit;
  const commits = log.slice(0, limit).reverse(); // Oldest first
  const texts = commits.length ? await gitBlobs(commits.map((c) => `${c.hash}:${rel}`)) : [];
  const steps = commits.map((c, i) => {
    let snap = null;
    try { const doc = JSON.parse(String(texts[i] || '').replace(/^﻿/, '')); normalizeDoc(doc, 'system'); snap = nodeSnap(doc, id, locale); } catch { /* Skip unreadable versions */ }
    return { commit: c.hash.slice(0, 7), savedAt: c.at, snap };
  });
  steps.push({ commit: null, savedAt: null, snap: nodeSnap(load(name).doc, id, locale) }); // Current state, including changes not yet in Git
  let prev = null, base = null;
  const changes = [];
  for (const s of steps) {
    if (!s.snap) continue;
    if (!prev) { base = { commit: s.commit, savedAt: s.savedAt, at: s.snap.at, by: s.snap.by, text: s.snap.text }; prev = s.snap; continue; }
    const items = snapDiff(prev, s.snap, locale);
    if (items.length) changes.push({ at: s.snap.at || s.savedAt, by: s.snap.by, commit: s.commit, savedAt: s.savedAt, items });
    prev = s.snap;
  }
  if (!base) throw localizedError(localized('Node not found in the current map or its history: {value1}', { value1: id }));
  return {
    id, base, changes: changes.reverse(), scanned: commits.length, more,
    note: (more ? localized('Showing up to {limit} checkpoints. Increase limit to see more. ', { limit }).in(locale) : '') + localized('Automatic Git checkpoints group changes made within about two minutes.').in(locale),
  };
}

/** Whether the path may be opened: a reference, node link, or backup. */
const openablePath = (p) => !!(refContaining(p) || linkContaining(p) || isInside(p, path.join(ROOT, 'backups')));
/** Image extension to type (read_image). */
const IMAGE_MIME = { png: 'image/png', apng: 'image/apng', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif', ico: 'image/x-icon' };
/**
 * Whether the path is, or is inside, the link of a node in any map. Checked before opening the file or folder of a
 * node link.
 */
function linkContaining(p) {
  for (const name of listMaps()) {
    let doc;
    try { doc = load(name).doc; } catch { continue; }
    let hit = null;
    walk(doc.root, (n) => { if (hit || !n.link || !isLocalLink(n.link)) return; try { const lp = resolvePath(n.link); if (isInside(p, lp)) hit = { map: name, id: n.id }; } catch { /* Skip unreadable paths */ } });
    if (hit) return hit;
  }
  return null;
}
/** Reference of any map that is, or contains, the path. */
function refContaining(p) {
  // File in maps/<map name>.data/ (internal files on the references tab)
  const rel = path.relative(MAPS, p), top = rel.split(/[\\/]/)[0];
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && top !== rel && /\.data$/i.test(top) && mapExists(top.slice(0, -5))) return { map: top.slice(0, -5), ref: null, internal: true };
  for (const name of listMaps()) {
    let doc;
    try { doc = load(name).doc; } catch { continue; }
    for (const r of doc.refs || []) if (r.path && !r.internal && isInside(p, r.path)) return { map: name, ref: r };
  }
  return null;
}

function toolList(locale) {
  const mapParam = { map: { type: 'string', description: localized('Target map name. Omit to use your work map: the one on the screen when the user asked, or the one assigned to you.').in(locale) } };
  const fmt = (t, withMap) => ({
    name: t.name, description: textIn(t.description, locale), mutates: !!t.mutates, ...(t.private ? { private: true } : {}),
    inputSchema: { type: 'object', properties: { ...(withMap ? mapParam : {}), ...t.params }, required: t.required || [] },
  });
  const own = new Set([...docTools, ...extraTools].map((t) => t.name));
  const exposed = exposedTools().filter((x) => !own.has(x.def.name)).map(({ def }) => fmt(def, true)); // Plugin tools called by their own name
  return [...docTools.map((t) => fmt(t, true)), ...exposed, ...extraTools.map((t) => fmt(t, false))];
}

// Tools that touch a path on this computer. Those that the user calls by a click or by entering a path also allow its
// server (network-paths.js). The others run by themselves, for example when the map shows an image.
const OPENING = new Set(['browse_files', 'resolve_path', 'open_path', 'launch_path', 'add_ref', 'update_ref']);
const READING = new Set(['read_image', 'shortcut_target', 'backup_file', 'touch_folder', 'pin_folder']);
function guardPath(tool, a, actor) {
  if (tool === 'plugin_call') return guardPath(a?.tool, a?.args, actor);
  if (tool === 'batch') { for (const op of Array.isArray(a?.ops) ? a.ops : []) guardPath(op?.tool, op?.args, actor); return; }
  if (!a?.path || !(OPENING.has(tool) || READING.has(tool))) return;
  const raw = String(a.path).trim().replace(/^["']+|["']+$/g, '').trim();
  if (!raw) return;
  const p = a.base && !/^([A-Za-z]:|[\\/]|~|file:)/i.test(raw) ? path.resolve(a.base, raw) : resolvePath(raw);
  if (actor === 'user' && OPENING.has(tool)) allowNetworkPath(p); else checkNetworkPath(p);
}

/** A change by an AI can be refused by a plugin (api.guard). The refused text is not written into the history of operations. */
function guardAI(tool, a, actor) {
  if (!isAI(actor) || tool.startsWith('__') || tool === 'plugin_context' || isReadCall(tool, a)) return;
  const name = tool === 'plugin_call' ? a.tool : tool;
  if (exposedTools().some((x) => x.def.private && x.def.name === name)) return;
  const docOf = (m) => { try { return m ? load(safeName(m)).doc : null; } catch { return null; } };
  const into = ['create_map', 'import_data'].includes(tool) && (tool === 'create_map' || a.mode === 'new' || a.name) ? null : docOf(a.map);
  const used = into ? [into, ...[...docs.values()].map((e) => e.doc)] : listMaps().map(docOf).filter(Boolean);
  try { guardChange(into, used, a, { actor, map: a.map }); } catch (err) { err.private = true; throw err; }
}

function call(tool, args, actor, locale) {
  args = args || {};
  guardPath(tool, args, actor);
  guardAI(tool, args, actor);
  if (tool === 'plugin_report' && args.map) { const m = safeName(args.map); if (m !== activeMap) { activeMap = m; syncAuto(); } }
  if (tool === '__list_tools') return toolList(locale);
  if (tool === '__release_locks') return locks.release(args).length;
  if (extraMap.has(tool)) return extraMap.get(tool).run(args, actor, locale);
  if (toolMap.has(tool) || exposedTools().some((x) => x.def.name === tool)) {
    const { map, ...rest } = args;
    return runDocTool(map, tool, rest, actor, locale);
  }
  throw localizedError(localized('Unknown tool: {value1}', { value1: tool }));
}

process.on('message', (m) => {
  if (!m || m.id === undefined) return;
  const done = (r) => send({ id: m.id, result: r ?? null });
  if (m.who) names.set(m.actor, m.who);
  const fail = (err) => send({ id: m.id, error: err?.message ? errorIn(err, m.locale) : String(err), text: packText(err?.text), ...(err?.private ? { private: true } : {}) });
  try {
    const r = call(m.tool, m.args, m.actor || 'unknown', m.locale);
    // Tools that wait for the user, such as the system file dialog, return a Promise
    if (r && typeof r.then === 'function') r.then(done, fail);
    else done(r);
  } catch (err) { fail(err); }
});

// ---------- Changes made directly to files in maps/ by AI agents or people ----------
const timers = new Map();
function onFileChange(file) {
  if (!file || !file.endsWith('.json')) return;
  const name = file.slice(0, -5);
  clearTimeout(timers.get(name));
  timers.set(name, setTimeout(() => {
    send({ event: 'maps', maps: listMaps() });
    const e = docs.get(name);
    if (!fs.existsSync(fileOf(name))) { docs.delete(name); return; }
    if (!e) return; // A map not loaded yet is read when opened
    let text;
    try { text = fs.readFileSync(fileOf(name), 'utf8'); } catch { return; }
    if (text === e.text) return; // Written by this program
    try {
      const doc = JSON.parse(text.replace(/^﻿/, ''));
      const prev = snapOf(e); // Snapshot before the external change
      e.doc = doc; e.text = text;
      if (normalizeDoc(doc, 'external')) { try { persist(name, e); } catch { /* Added missing fields are saved with the next change */ } }
      e.snap = snapshot(doc);
      const patch = diffSnap(prev, e.snap);
      if (patch) {
        const broken = brokenLock(locks.list(name), prev, e.snap, patch); // Too late to stop it, so tell the user
        if (broken) send({ event: 'log', type: 'lock_bypassed', detail: { map: name, id: broken.id, by: broken.lock.by, name: broken.lock.name } });
        locks.prune(name, e.snap);
        e.undo.push({ patch, actor: 'external', label: 'file-edit' }); if (e.undo.length > 200) e.undo.shift(); e.redo = [];
        send({ event: 'doc', map: name, doc, actor: 'external', label: 'file-edit' });
        notifyAuto(name, 'external', 'file-edit', patch);
      }
    } catch (err) {
      send({ event: 'log', type: 'map_file_error', detail: { map: name, error: localized('Could not read JSON: ') + err.message + localized(' (the app retains the last valid version)') } });
    }
  }, 150));
}
try { fs.watch(MAPS, (_ev, file) => onFileChange(file)); } catch (err) { send({ event: 'log', type: 'watch_error', detail: { error: err.message } }); }

process.on('uncaughtException', (err) => { send({ event: 'log', type: 'core_error', detail: { error: err.stack || String(err) } }); });
// Report ready only after loading the server parts of plugins. Reload them when server.js changes.
const reportParts = (list) => { for (const x of list) if (x.error) send({ event: 'log', type: 'plugin_server_error', detail: x }); };
// Interface (api.core) through which server parts call app tools and record events outside a tool call, for example
// after a program ends
setCoreHooks({ call: (tool, args, actor, locale) => call(tool, args, actor, locale), log: (type, detail) => send({ event: 'log', type, detail }), activeMap: () => activeMap, openable: (link) => openablePath(resolvePath(link)) });
startUICheck(ROOT, (type, detail) => send({ event: 'log', type, detail })); // Check the UI rules automatically after each save
try { reportParts(await loadServerParts()); } catch (err) { send({ event: 'log', type: 'plugin_server_error', detail: { error: err.message } }); }
let partsTimer = null;
try {
  fs.watch(path.join(ROOT, 'plugins'), { recursive: true }, (_ev, f) => {
    forgetPlugins();
    if (!f || !/server\.js$|plugin\.json$|auto\.js$/.test(String(f))) return;
    clearTimeout(partsTimer);
    partsTimer = setTimeout(() => { loadServerParts().then(reportParts, (err) => send({ event: 'log', type: 'plugin_server_error', detail: { error: err.message } })); syncAuto(); }, 300); // Reload automatic processing when auto.js changes
  });
} catch (err) { send({ event: 'log', type: 'watch_error', detail: { error: err.message } }); }
// ---------- Automatic processing: auto.js of plugins, run in a separate thread by server/core/autohost.js ----------
// Runs only plugins that are on and approved in the map open in the browser (activeMap, learned from plugin_report).
// Their changes have the actor "plugin:<plugin ID>" (not in the undo history), need the map-write permission, and
// apply only to the open map.
const AUTO_TOOLS_DENY = new Set(['undo', 'redo', 'plugin_set', 'plugin_call', 'set_launch_settings', 'set_plugin_setup', 'launch_path']); // Tools that automatic processing must not call
function startAutoHost() {
  const child = fork(path.join(ROOT, 'server/core/autohost.js'), [], { cwd: ROOT, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  autoHost = child;
  child.on('message', (m) => onAutoMessage(child, m));
  child.on('exit', (code) => {
    if (autoHost !== child) return;
    autoHost = null; planSig = '';
    if (++hostFails <= 5) setTimeout(startAutoHost, 2000 * hostFails); // Restart after a crash, with growing delays, and give up at the sixth
    send({ event: 'log', type: 'plugin_auto_error', detail: { error: localized('The background task worker exited (code {value1})', { value1: (code) }) + (hostFails > 5 ? localized('. Repeated failures stopped the worker. Restart the application core to resume.') : localized('. Restarting the worker.')) } });
  });
}
/** Send the plan for the open map to the host, if it changed. */
function syncAuto() {
  if (!autoHost) return;
  let plugins = [];
  if (activeMap) { try { plugins = autoPlan(load(activeMap).doc, activeMap); } catch { plugins = []; } }
  const sig = activeMap + JSON.stringify(plugins);
  if (sig === planSig) return;
  planSig = sig;
  autoHost.send({ type: 'plan', map: activeMap, plugins });
}
/** Tell the host that the map changed (open map only). Update the plan too if plugin settings changed. */
function notifyAuto(name, actor, label, patch) {
  if (!autoHost || !patch) return;
  try { name = safeName(name); } catch { return; }
  if (name !== activeMap) return;
  if (patch.top !== undefined) syncAuto();
  try { autoHost.send({ type: 'change', map: name, actor, label, ids: patch.nodes.map(([id]) => id), top: patch.top !== undefined, chain: chainNow }); } catch { /* The host has ended */ }
}
function onAutoMessage(child, m) {
  if (!m) return;
  if (m.type === 'ready') { hostFails = 0; planSig = ''; syncAuto(); return; }
  if (m.type === 'log') { send({ event: 'log', type: 'plugin_auto', detail: { plugin: m.plugin, message: m.message } }); return; }
  if (m.type === 'status') { if (activeMap && m.plugin) reportPlugins(activeMap, [{ id: m.plugin, state: m.state, ...(m.error ? { error: m.error } : {}), ...(m.errors ? { errors: m.errors } : {}) }]); return; }
  if (m.type !== 'call') return;
  const reply = (r) => { try { child.send({ type: 'result', id: m.id, ...r }); } catch { /* The host has ended */ } };
  try {
    if (!activeMap) throw localizedError(localized('No map is open'));
    if (!m.own && (AUTO_TOOLS_DENY.has(m.tool) || !(toolMap.has(m.tool) || m.tool === 'batch' || exposedTools().some((x) => x.def.name === m.tool)))) throw localizedError(localized('Tool unavailable to automatic extensions: {value1}', { value1: m.tool }));
    if ((m.chain || 1) > 5) throw localizedError(localized('Stopped the extension update chain after five steps'));
    if (m.map && m.map !== activeMap) throw localizedError(localized('This operation was canceled because the map “{name}” was closed', { name: m.map })); // Another map was opened meanwhile. Do not write to it
    const doc = load(activeMap).doc;
    if (!autoPlan(doc, activeMap).some((d) => d.id === m.plugin)) throw localizedError(localized('Extension “{value1}” is disabled or lacks permission in this map', { value1: m.plugin }));
    // own: a tool in the plugin's own server.js, like plugin_call. derived: true writes only calculated values and
    // needs no permission.
    const def = m.own ? findPluginTool(doc, m.plugin, m.tool) : toolMap.get(m.tool) || exposedTools().find((x) => x.def.name === m.tool)?.def;
    const writes = m.tool === 'batch' || (!!def?.mutates && !(m.own && def.derived));
    if (writes && !approvedOf(doc, m.plugin).includes('map-write')) throw localizedError(localized('Extension “{value1}” lacks map-write permission', { value1: m.plugin }));
    chainNow = m.chain || 1;
    let r;
    try { r = m.own ? call('plugin_call', { map: activeMap, plugin: m.plugin, tool: m.tool, args: m.args || {} }, 'plugin:' + m.plugin) : call(m.tool, { ...(m.args || {}), map: activeMap }, 'plugin:' + m.plugin); } finally { chainNow = 0; }
    if (r && typeof r.then === 'function') r.then((x) => reply({ result: x ?? null }), (err) => reply({ error: err.message }));
    else reply({ result: r ?? null });
  } catch (err) { reply({ error: err.message }); }
}
startAutoHost();

for (const m of new Set(locks.info().locks.map((l) => l.map))) if (!mapExists(m)) locks.dropMap(m); // Maps removed while the app was not running
setInterval(() => { for (const l of locks.expire()) send({ event: 'log', type: 'lock_expired', detail: { map: l.map, id: l.id, by: l.by, name: l.name } }); }, 15e3).unref();
send({ event: 'locks', ...locks.info() });
send({ event: 'ready', maps: listMaps() });

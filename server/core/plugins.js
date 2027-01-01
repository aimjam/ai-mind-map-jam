// Plugin list, on/off state per map, and status.
// A plugin is one folder, plugins/<name>/. Its plugin.json holds the name, description, required plugins, required
// permissions, and default state:
// { "id": "analysis", "name": "Branch analysis", "description": "…", "version": 1, "dataVersion": 1,
// "default": true, "requires": [], "permissions": [], "client": "client.js" }
// Each map stores its state and settings in doc.plugins = { <id>: { on: true|false, settings: {…}, approved:
// [permission…] } }.
// For plugins not listed there, the first setup of this computer (setup.js) decides, then plugins in config.json ({ <id>: true|false }) decides, then default in plugin.json
// (true if missing).
// The browser (app/plugins.js) gets the list with plugin_list and loads client.js of the plugins that are on.
// It reports their status (running or error) with plugin_report, which is kept here in memory only.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as files from './refs.js';
import { readAgents, readGuide, readSetup, writeSetup, changeSetup } from './setup.js';
import { textFor, localizedError, textIn, storedText, registerTable } from '../../shared/t.js';

const { t: localized } = textFor(import.meta.url);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIR = path.join(ROOT, 'plugins');

/** Permissions: name in plugin.json to displayed name. */
export const PERMISSIONS = { 'map-write': localized('automatic map edits'), network: localized('network access'), 'file-write': localized('writing files'), exec: localized('running external programs') };
const ID_RE = /^[a-z0-9][a-z0-9_-]*$/i;

const scans = new Map(); // Language → { at, list }
/** Forget what was read, because a file in plugins/ changed (main.js) */
export const forgetPlugins = () => scans.clear();
/** The plugins in plugins/. One request asks for them many times, so what was read is used again for two seconds */
export function scanPlugins(locale) {
  const known = scans.get(locale);
  if (known && Date.now() - known.at < 2000) return known.list;
  const list = readPlugins(locale);
  scans.set(locale, { at: Date.now(), list });
  return list;
}
/** Read all plugins in plugins/ from disk. A broken plugin.json is returned with error. */
function readPlugins(locale) {
  let names = [];
  try { names = fs.readdirSync(DIR, { withFileTypes: true }).filter((d) => d.isDirectory() && ID_RE.test(d.name)).map((d) => d.name).sort(); } catch { return []; }
  const out = [];
  for (const name of names) {
    const file = path.join(DIR, name, 'plugin.json');
    if (!fs.existsSync(file)) continue; // A folder without plugin.json is not a plugin, for example shared files
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
      const manifestText = (text) => storedText(String(text), 'plugins/' + name + '/plugin.json').in(locale);
      const perms = (Array.isArray(j.permissions) ? j.permissions : []).map(String);
      const bad = perms.filter((p) => !PERMISSIONS[p]);
      out.push({
        id: name, name: manifestText(j.name || name), description: manifestText(j.description || ''),
        version: Number(j.version) || 1, dataVersion: Number(j.dataVersion) || 1,
        default: j.default !== false, requires: (Array.isArray(j.requires) ? j.requires : []).map(String),
        permissions: perms.filter((p) => PERMISSIONS[p]),
        ...(j.recommended === true ? { recommended: true } : {}), // Checked at first in the first setup (app/setup.js)
        hasTable: fs.existsSync(path.join(DIR, name, 'locales', 'table.json')),
        client: j.client === undefined ? (fs.existsSync(path.join(DIR, name, 'client.js')) ? 'client.js' : null) : j.client ? String(j.client) : null,
        ...(j.id && j.id !== name ? { warning: localized('plugin.json declares ID {value1}. The app uses the folder name, {value2}.', { value1: (j.id), value2: (name) }).in(locale) } : {}),
        ...(bad.length ? { warning: localized('Unknown permissions: {value1}. Available permissions: {value2}.', { value1: (bad.join(', ')), value2: (Object.keys(PERMISSIONS).join(' / ')) }).in(locale) } : {}),
        ...(j.viewWindow === false ? { viewWindow: false } : {}), // Does not run in view-only windows (app/windows.js)
      });
    } catch (err) {
      out.push({ id: name, name, error: localized('Could not read plugin.json: ').in(locale) + err.message, requires: [], permissions: [], default: false, client: null });
    }
  }
  return out;
}

function configDefaults() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')).plugins || {}; } catch { return {}; }
}

/** Whether the plugin is on in the map: map setting, then first setup of this computer, then config.json, then default in plugin.json. */
function isOn(doc, m, cfg, answers = readSetup().on) {
  const s = doc.plugins?.[m.id];
  if (s && typeof s.on === 'boolean') return s.on;
  const setup = answers[m.id];
  if (typeof setup === 'boolean') return setup && !m.error && (m.requires || []).every((id) => doc.plugins?.[id]?.on ?? answers[id] ?? true);
  if (typeof cfg[m.id] === 'boolean') return cfg[m.id];
  return m.default !== false && !m.error;
}

/** Whether the plugin with this ID is on in the map (false if it does not exist). */
export const pluginOn = (doc, id) => onIds(doc).has(id);

/** Reads the plugins once and returns a function: map data to whether the plugin runs there (on and permitted). */
export function pluginState(id) {
  const m = scanPlugins().find((x) => x.id === id), cfg = configDefaults(), answers = readSetup().on;
  return (doc) => !!m && isOn(doc, m, cfg, answers) && m.permissions.every((p) => approvedOf(doc, id).includes(p));
}

// Status reported by the browser: "map|plugin ID" to { state, error, errors, at }
const statuses = new Map();

/** Plugins with their state in this map. A plugin that is on but has no folder is returned with missing: true. */
export function listPlugins(doc, mapName, locale = 'ja') {
  const list = scanPlugins(locale), cfg = configDefaults(), answers = readSetup().on;
  const out = list.map((m) => {
    const s = doc.plugins?.[m.id] || {};
    const st = statuses.get(mapName + '|' + m.id);
    const need = m.permissions.filter((p) => !approvedOf(doc, m.id).includes(p));
    return { ...m, on: isOn(doc, m, cfg, answers), settings: s.settings || {}, needApproval: need, ...(st ? { status: st } : {}) };
  });
  for (const [id, s] of Object.entries(doc.plugins || {})) {
    if (!out.some((m) => m.id === id)) out.push({ id, name: id, missing: true, on: !!s.on, settings: s.settings || {}, requires: [], permissions: [], description: localized('Plugin folder plugins/{id}/ is absent. Its settings are still saved.', { id }).in(locale) });
  }
  return out;
}

export function removeImportedPluginApprovals(doc) {
  const privileged = new Set(scanPlugins().filter((m) => m.permissions.length).map((m) => m.id));
  for (const [id, entry] of Object.entries(doc.plugins || {})) {
    if (!entry || typeof entry !== 'object') continue;
    if (privileged.has(id) || Array.isArray(entry.approved) && entry.approved.length) entry.on = false;
    delete entry.approved;
  }
}

/**
 * Change the state or settings of a plugin. This changes the map data, so it can be undone.
 * on: true or false. settings: only the entries to change (null removes one). withRequires: true also turns on
 * required plugins. withDependents: true also turns off plugins that need this one.
 * Only the browser (actor user) with approve: true can turn on a plugin that needs permissions. AI agents cannot
 * approve.
 */
export function setPlugin(doc, a, actor) {
  const list = scanPlugins(), cfg = configDefaults();
  const m = list.find((x) => x.id === a.id);
  const cur = doc.plugins?.[a.id];
  if (!m && !cur) throw localizedError(localized('Extension not found: {value1}. Use plugin_list to see available extensions.', { value1: a.id }));
  if (m?.error && a.on === true) throw localizedError(localized('Could not enable extension “{value1}” because it could not be read: {value2}', { value1: m.name, value2: m.error }));
  doc.plugins = doc.plugins || {};
  const entry = (id) => (doc.plugins[id] = doc.plugins[id] || {});
  const changed = [];
  if (a.on === true && m) {
    // Required plugins
    const off = m.requires.filter((r) => { const rm = list.find((x) => x.id === r); return !rm || !isOn(doc, rm, cfg); });
    const missing = off.filter((r) => !list.some((x) => x.id === r));
    if (missing.length) throw localizedError(localized('Extension “{value1}” is missing dependencies: {value2}', { value1: m.name, value2: (missing.join(', ')) }));
    if (off.length && !a.withRequires) throw localizedError(localized('Extension “{value1}” depends on disabled extensions: {value2}. Set withRequires: true to enable them together.', { value1: m.name, value2: off.map((r) => `${list.find((x) => x.id === r).name} (${r})`).join(', ') }));
    // Permissions
    const e = entry(m.id);
    // The first setup does not let an AI turn on a plugin that this map keeps off
    const granted = actor === 'user' ? approvedOf(doc, m.id) : approvedInMap(doc, m.id);
    const need = m.permissions.filter((p) => !granted.includes(p));
    if (need.length) {
      if (actor !== 'user' || a.approve !== true) throw localizedError(localized('Extension “{value1}” requires permission “{value2}”. The user can grant it under Display → Extensions.', { value1: m.name, value2: need.map((p) => PERMISSIONS[p]).join(localized('”, “')) }));
      e.approved = [...new Set([...approvedInMap(doc, m.id), ...need])];
    }
    for (const r of off) { entry(r).on = true; changed.push(r); }
  }
  if (a.on === false) {
    const dependents = list.filter((x) => x.id !== a.id && x.requires.includes(a.id) && isOn(doc, x, cfg));
    if (dependents.length && !a.withDependents) throw localizedError(localized('These enabled extensions depend on this extension: {value1}. Use withDependents: true to disable them together.', { value1: dependents.map((x) => `${x.name} (${x.id})`).join(', ') }));
    for (const x of dependents) { entry(x.id).on = false; changed.push(x.id); }
  }
  const e = entry(a.id);
  if (typeof a.on === 'boolean') e.on = a.on;
  if (a.settings && typeof a.settings === 'object') {
    const s = { ...(e.settings || {}) };
    for (const [k, v] of Object.entries(a.settings)) { if (v === null || v === undefined) delete s[k]; else s[k] = v; }
    if (Object.keys(s).length) e.settings = s; else delete e.settings;
  }
  if (m) e.dataVersion = m.dataVersion;
  return { id: a.id, on: isOn(doc, m || { id: a.id, default: false }, cfg), settings: e.settings || {}, alsoChanged: changed };
}

/** Status report from the browser: reports = [{ id, state: 'on'|'error'|'off', error?, errors? }]. */
export function reportPlugins(mapName, reports = []) {
  for (const r of reports || []) {
    if (!r?.id) continue;
    const key = mapName + '|' + r.id;
    if (r.state === 'off') { statuses.delete(key); continue; }
    statuses.set(key, { state: String(r.state || 'on'), ...(r.error ? { error: String(r.error).slice(0, 500) } : {}), ...(r.errors ? { errors: Number(r.errors) } : {}), at: new Date().toISOString() });
  }
  return { ok: true };
}

// ---------- Server part of plugins (plugins/<name>/server.js) ----------
// server.js exports a default function that receives api and registers tools for AI agents, additions to get_node,
// and more:
// api.tool({ name, description, params, required, mutates, expose?, run(doc, args, ctx) }): called with plugin_call
// (ctx = { actor, ts, map, plugin }).
// expose: true is for basic tools that AI agents use often. They are called by their own name, such as add_ref,
// without plugin_call. The tool list is read when the core starts.
// api.nodeInfo({ id, run(doc, node, ctx) returns an object }): added to plugins.<plugin ID> of get_node.
// api.stateInfo({ id, run(doc, ctx) returns an object }): added to map in get_state, such as refs. Keep it small,
// because AI agents read it every time.
// api.context({ id, run(doc, ctx) returns { head?: [lines], tail?: [lines] } }): adds lines to the state attached for
// AI agents (<mindmap-state>, added to every message by the Claude Code hook). everyAI: true also gives
// head to AIs without this hook, with their first get_state (server/mcp.js).
// ctx.once(key, contents) is true only the first time in an AI session or when the contents change, so that the same
// text is not sent every time.
// api.guard({ id, run(doc, args, ctx) throws }): refuses a change by an AI to a map. doc is the map, or null for a new one.
// private: true on a tool (with expose) is for contents that must not be written down: the history of operations leaves out
// its arguments, and batch does not run it.
// api.model, api.files, api.root: shared/model.js, file helpers (server/core/refs.js), and the folder of this app.
// api.core.call(tool, args, actor, locale), api.core.log(type, detail), api.core.activeMap(), api.core.openable(link): call app
// tools, record events, get the open map, and check whether a path may be opened, at any later time.
// plugins/runner/ uses them to write results to the map after a program ends. The core (main.js) supplies them
// through setCoreHooks.
// Everything works only in maps where the plugin is on. Otherwise plugin_tools leaves it out and plugin_call fails.
// The core reloads a changed server.js (see the watcher in server/core/main.js).
const serverParts = new Map(); // Plugin ID to { tools: Map(name to definition), nodeInfo: [], error }
let coreHooks = {};
/** Supply core functions to the server parts of plugins. main.js calls this at startup. */
export function setCoreHooks(h) { coreHooks = h || {}; }
const coreApi = {
  call: (tool, args, actor) => { if (!coreHooks.call) throw localizedError(localized('The core server is not ready')); return coreHooks.call(tool, args, actor); },
  log: (type, detail) => coreHooks.log?.(type, detail),
  activeMap: () => coreHooks.activeMap?.() || null,
  openable: (link) => !!coreHooks.openable?.(link),
  pluginState, // For many maps: reads the plugins once, while plugin_list reads them for each map
};
export async function loadServerParts() {
  const model = await import('../../shared/model.js');
  const next = new Map();
  for (const m of scanPlugins()) {
    const file = path.join(DIR, m.id, 'server.js');
    const table = path.join(DIR, m.id, 'locales', 'table.json');
    if (!fs.existsSync(table) && !fs.existsSync(file)) continue;
    const reg = { tools: new Map(), nodeInfo: [], stateInfo: [], context: [], extraNodes: [], guard: [], error: null };
    try {
      if (fs.existsSync(table)) registerTable(m.id, JSON.parse(fs.readFileSync(table, 'utf8')));
      if (!fs.existsSync(file)) continue;
      const mod = await import(pathToFileURL(file).href + '?v=' + fs.statSync(file).mtimeMs);
      if (typeof mod.default !== 'function') throw localizedError(localized('server.js must export a default function'));
      await mod.default({ model, files, root: ROOT, core: coreApi, tool: (def) => reg.tools.set(def.name, def), nodeInfo: (def) => reg.nodeInfo.push(def), stateInfo: (def) => reg.stateInfo.push(def), extraNodes: (def) => reg.extraNodes.push(def), context: (def) => reg.context.push(def), guard: (def) => reg.guard.push(def) });
    } catch (err) { reg.error = err.message; }
    next.set(m.id, reg);
  }
  serverParts.clear();
  for (const [k, v] of next) serverParts.set(k, v);
  return [...serverParts].map(([id, r]) => ({ id, tools: [...r.tools.keys()], ...(r.error ? { error: r.error } : {}) }));
}
const onIds = (doc, list = scanPlugins()) => {
  const cfg = configDefaults(), answers = readSetup().on;
  return new Set(list
    .filter((m) => !m.error && isOn(doc, m, cfg, answers) && m.permissions.every((permission) => approvedOf(doc, m.id).includes(permission)))
    .map((m) => m.id));
};
/** Plugin tools available in this map. */
export function pluginTools(doc, locale) {
  const on = onIds(doc), out = [];
  for (const [id, r] of serverParts) {
    if (!on.has(id)) continue;
    for (const t of r.tools.values()) out.push({ plugin: id, tool: t.name, description: textIn(t.description, locale), params: t.params || {}, required: t.required || [], mutates: !!t.mutates, ...(t.expose ? { exposed: true } : {}) });
  }
  return out;
}
/** Definition of a plugin tool. Throws if it does not exist or the plugin is off. */
export function findPluginTool(doc, plugin, name) {
  const r = serverParts.get(plugin);
  if (!r) throw localizedError(localized('Extension “{value1}” has no server.js. See plugin_tools for available tools.', { value1: plugin }));
  if (r.error) throw localizedError(localized('Could not read server.js for “{value1}”: {value2}', { value1: plugin, value2: r.error }));
  if (!onIds(doc).has(plugin)) throw localizedError(localized('Extension “{value1}” is disabled in this map. Enable it with plugin_set or under Display → Extensions for this map.', { value1: plugin }));
  const t = r.tools.get(name);
  if (!t) throw localizedError(localized('Extension “{value1}” has no tool named “{value2}”. See plugin_tools for the list.', { value1: plugin, value2: name }));
  return t;
}
/**
 * Tools with expose: true, called by their own name [{ plugin, def }]. Includes all loaded plugins, whatever the map.
 * The state is checked when called.
 */
export function exposedTools() {
  const out = [];
  for (const [id, r] of serverParts) if (!r.error) for (const t of r.tools.values()) if (t.expose) out.push({ plugin: id, def: t });
  return out;
}
/** Find such a tool by name, or null. Throws if the plugin is off in this map, telling the AI how to turn it on. */
export function findExposedTool(doc, name) {
  const hit = exposedTools().find((x) => x.def.name === name);
  if (!hit) return null;
  if (!onIds(doc).has(hit.plugin)) {
    const m = scanPlugins().find((x) => x.id === hit.plugin);
    throw localizedError(localized('Tool {value3} needs extension “{value1}” ({value2}), which is disabled. Ask the user to enable it under Display → Extensions for this map, or use plugin_set.', { value1: (m?.name || hit.plugin), value2: hit.plugin, value3: name }));
  }
  return hit;
}
/**
 * Branches of nodes stored outside the map, such as the deep layer of the memory plugin, from
 * api.extraNodes({ id, run(doc, ctx) returns [{ id, node, parentId, parentPath, index }] }).
 */
export function pluginExtraNodes(doc, ctx) {
  const on = onIds(doc), out = [];
  for (const [id, r] of serverParts) if (on.has(id) && !r.error) for (const d of r.extraNodes) out.push(...(d.run(doc, { ...ctx, plugin: id }) || []));
  return out;
}
/**
 * Let plugins refuse a change by an AI (api.guard) by throwing. docs: the maps in use, the changed one first. A plugin
 * that is on in any of them is asked, because an AI can carry text from one map to another.
 */
export function guardChange(doc, docs, args, ctx) {
  const guards = [...serverParts].filter(([, r]) => !r.error && r.guard.length);
  if (!guards.length) return;
  const list = scanPlugins();
  for (const [id, r] of guards) if (docs.some((d) => onIds(d, list).has(id))) for (const g of r.guard) g.run(doc, args, { ...ctx, plugin: id });
}
/** Information from active plugins for get_state (map_summary), combining the results of api.stateInfo. */
export function pluginStateInfo(doc, ctx) {
  const on = onIds(doc), out = {};
  for (const [id, r] of serverParts) {
    if (!on.has(id) || r.error) continue;
    for (const d of r.stateInfo) { try { Object.assign(out, d.run(doc, { ...ctx, plugin: id }) || {}); } catch (err) { out['pluginError:' + id] = err.message; } }
  }
  return out;
}
// Remembers what each AI session has already received (state/context-seen.json): a fingerprint of the contents per
// session and key
const SEEN_FILE = path.join(ROOT, 'state', 'context-seen.json');
const hashOf = (s) => { let h = 2166136261; const t = typeof s === 'string' ? s : JSON.stringify(s); for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36) + t.length.toString(36); };
/**
 * Lines added to the state attached for AI agents { head: [], tail: [] }. session is the AI session ID. Without it,
 * everything is sent every time. everyAI: only the lines for AIs to which no state is attached (server/mcp.js).
 * about: the message of the user and the texts of the selected nodes, for plugins that look for what is close to them. It is not kept.
 */
export function pluginContext(doc, ctx = {}) {
  const on = onIds(doc), head = [], tail = [];
  let seen = {};
  try { seen = JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8')); } catch { /* First time */ }
  const sid = ctx.session || '';
  if (ctx.reset) { // The AI conversation was compacted: forget what this session received, so that the next message includes everything again
    if (sid && seen[sid]) { delete seen[sid]; try { fs.writeFileSync(SEEN_FILE, JSON.stringify(seen)); } catch { /* Ignore */ } }
    return { head: [], tail: [] };
  }
  const mine = (sid && seen[sid]) || {};
  let dirty = false;
  const once = (key, content) => {
    if (!sid) return true;
    const k = ctx.map + '|' + key, h = hashOf(content);
    if (mine[k] === h) return false;
    mine[k] = h; dirty = true;
    return true;
  };
  // Explain the format of the attached state (<format>) only the first time in a session (server/cli.js). A new
  // version is explained again.
  const formatNew = ctx.everyAI ? false : once('_format', ctx.format || 'v1');
  for (const [id, r] of serverParts) {
    if (!on.has(id) || r.error) continue;
    for (const d of r.context) {
      if (ctx.everyAI && !d.everyAI) continue;
      try { const x = d.run(doc, { ...ctx, plugin: id, once }) || {}; head.push(...(x.head || [])); tail.push(...(x.tail || [])); }
      catch (err) { head.push(localized('(Could not retrieve status for plugin {value1}: {value2})', { value1: (id), value2: (err.message) }).in(ctx.locale)); }
    }
  }
  if (dirty) {
    seen[sid] = { ...mine, _at: Date.now() };
    const keep = Object.entries(seen).sort((x, y) => (y[1]._at || 0) - (x[1]._at || 0)).slice(0, 30); // Remember only the latest 30 sessions
    try { fs.mkdirSync(path.dirname(SEEN_FILE), { recursive: true }); fs.writeFileSync(SEEN_FILE, JSON.stringify(Object.fromEntries(keep))); } catch { /* If this fails, everything is simply sent again next time */ }
  }
  return { head, tail, formatNew };
}
/** Plugin information for a node, added to get_node { plugin ID: {...} }, or null. */
export function pluginNodeInfo(doc, node, ctx) {
  const on = onIds(doc), out = {};
  for (const [id, r] of serverParts) {
    if (!on.has(id) || r.error) continue;
    for (const d of r.nodeInfo) { try { const v = d.run(doc, node, { ...ctx, plugin: id }); if (v !== undefined && v !== null) out[id] = { ...(out[id] || {}), ...v }; } catch (err) { out[id] = { ...(out[id] || {}), error: err.message }; } }
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Plan for automatic processing (plugins/<name>/auto.js, run separately by server/core/autohost.js): plugins that are
 * on in the map, have all permissions, and have auto.js.
 * Returns [{ id, file, mtime, settings, approved }]. Plugins without the needed permissions do not run.
 */
export function autoPlan(doc, mapName) {
  const out = [];
  for (const m of listPlugins(doc, mapName)) {
    if (!m.on || m.missing || m.error || m.needApproval?.length) continue;
    const file = path.join(DIR, m.id, 'auto.js');
    const st = fs.statSync(file, { throwIfNoEntry: false });
    if (!st) continue;
    out.push({ id: m.id, file, mtime: st.mtimeMs, settings: m.settings || {}, approved: approvedOf(doc, m.id) });
  }
  return out;
}
const approvedInMap = (doc, id) => { const list = doc.plugins?.[id]?.approved; return Array.isArray(list) ? list : []; };
/** Permissions granted to the plugin: in this map, or for all maps of this computer in the first setup. */
export const approvedOf = (doc, id) => [...new Set([...approvedInMap(doc, id), ...(readSetup().approved[id] || [])])];

/** First setup: all plugins with the present answer for all maps, and the guide if asked for. */
export function pluginSetup(locale, { guide = false } = {}) {
  const s = readSetup(), cfg = configDefaults();
  const features = scanPlugins(locale).filter((m) => !m.error).map((m) => {
    const standard = cfg[m.id] ?? (m.default || !!m.recommended);
    const usual = s.at ? cfg[m.id] ?? m.default : standard; // A plugin added after the answer is not turned on by itself if it needs permissions
    return { id: m.id, name: m.name, description: m.description, requires: m.requires, permissions: m.permissions, standard, on: s.on[m.id] ?? usual };
  });
  return { at: s.at, features, ...(guide ? { guide: readGuide(locale), agents: readAgents() } : {}) };
}
/**
 * Only the user can answer, because this grants permissions. on = IDs to turn on, all others are turned off. enable and
 * disable change only the given plugins (Map manager).
 */
export function setPluginSetup(a, actor, locale) {
  if (actor !== 'user') throw localizedError(localized('Only the user can answer the first setup, in the browser.'));
  const list = scanPlugins().filter((m) => !m.error);
  if (a.enable || a.disable) for (const [ids, value] of [[a.enable, true], [a.disable, false]]) changeSetup(list.filter((m) => (ids || []).includes(m.id)), value);
  else writeSetup((a.on || []).map(String), list);
  return pluginSetup(locale);
}

/** Short summary for get_state (map_summary): plugins that are on and plugins with errors. */
export function pluginSummary(doc, mapName) {
  try {
    const list = listPlugins(doc, mapName);
    return {
      on: list.filter((m) => m.on && !m.missing).map((m) => m.id),
      off: list.filter((m) => !m.on).map((m) => m.id),
      ...(list.some((m) => m.missing) ? { missing: list.filter((m) => m.missing).map((m) => m.id) } : {}),
      ...(list.some((m) => m.status?.state === 'error' || m.error) ? { errors: list.filter((m) => m.status?.state === 'error' || m.error).map((m) => ({ id: m.id, error: m.error || m.status.error })) } : {}),
    };
  } catch (err) { return { error: err.message }; }
}

// Core of the browser app: state (S), communication with the server, and extension points.
// All data changes go to the server through call('tool name', args), the same tools that AI agents use.
import { matchFilter, isEmptyFilter, DATE_BYS, comparator, walk, oneLine, attrDecision, isIconKey, attrValueText, commentedTargets, commentTarget, computeSystemAttrs, updateSystemAttrs, SYSTEM_TAGS, isSystemKey, actorName, BRANCH_KEY, DEEP, sysValueText, sysNodeName, isFormulaValue, FACET_NONE, FACET_FLAG, parseIntent, withIntent, attachCalcs, CALC } from '/shared/model.js';
import { STATUS_COLORS, SYSTEM_TAG } from '/shared/reserved.js';
import { perfAdd, perfTime } from '/app/perf.js';
import { IS_VIEW, viewUI, keepViewUI, applyFolds, setFolds } from '/app/subwindow.js';
import { isReadCall, withMap, SILENT_TOOLS, foldChanges, otherMapUI } from '/shared/viewonly.js';
import { graftDeep, applyNear, filterTest, matchAsOf, editedNodes, updateRecord, nearRoot, hasDateRange, dateBasis, spanMinutes, WHEN_SPAN } from '/shared/recall.js';
import { structLevels, structTree } from '/shared/struct.js';
import { resolveLocale } from '/shared/i18n.js';
import { systemTagName, systemTagDescription, systemValueLabel, facetLabel, canonicalTag } from '/shared/system-i18n.js';
import { textFor, setTextLocale, unpackText, localizedError, DisplayText } from '/shared/t.js';
import { retranslate, setAttr, setText, textNode } from '/app/textplace.js';

const { t: localized, tn } = textFor(import.meta.url);
const panelLabels = {
  filter: localized('Filter'),
  groups: localized('Groups'),
  display: localized('Display'),
  history: localized('History'),
  events: localized('AI activity'),
};
const toolbarLabels = {
  tags: localized('Show tags'),
  notes: localized('Show notes'),
  links: localized('Show links'),
};
const filterModeHelpLabels = {
  only: localized('Show matching nodes only, without their parents.'),
  hide: localized('Show matches and dimmed ancestors.'),
  kids: localized('Show matches and dimmed ancestors and descendants. Hide unrelated branches.'),
  dim: localized('Show all nodes and dim those that do not match.'),
  mark: localized('Show all nodes normally. Use Highlight to outline the matches.'),
};
const filterModeLabelLabels = {
  only: localized('Matches only'),
  hide: localized('+ Parents'),
  kids: localized('+ Family'),
  dim: localized('Dim others'),
  mark: localized('Show all'),
};
const filterModeLabels = {
  only: localized(' (matches only)'),
  kids: localized(' (dim parents and children)'),
  dim: localized(' (dim other nodes)'),
  mark: localized(' (show all)'),
};
const actorLabels = {
  user: localized('User'),
  external: localized('File edit'),
  system: localized('System'),
};

export const S = {
  locale: resolveLocale('auto', navigator.languages),
  doc: null, // The map on the screen. While the filter covers "deep only" or "both", a copy with the deep branches inserted (shared/recall.js)
  base: null, // The map as received from the server (surface only). Formulas, cleanup counts, and unsent comments use this
  deepIds: new Set(), deepRoots: new Map(), deepEntries: null, // IDs of inserted deep nodes, the roots of their branches, and the loaded branches { map, list }
  index: new Map(), ui: {}, maps: [], config: {}, events: [],
  seats: [], locks: [], lockMap: new Map(), lockMinutes: 30, // AIs at work (app/seats.js) and locked nodes of all maps (app/locks.js)
  core: { status: 'ok' }, connected: false, restartNeeded: false, ptyAvailable: true, version: '',
};

function setLocks({ locks = [], minutes = 30 }) {
  Object.assign(S, { locks, lockMinutes: minutes, lockMap: new Map() });
  for (const l of locks) { if (!S.lockMap.has(l.map)) S.lockMap.set(l.map, new Map()); S.lockMap.get(l.map).set(l.id, l); }
}
/** Lock on this node itself, and the lock that covers it (its own, or that of a locked branch above it), or null. */
export const lockOn = (id) => S.lockMap.get(S.ui.map)?.get(id) || null;
export function lockOver(id) {
  const m = S.lockMap.get(S.ui.map);
  if (!m) return null;
  if (m.has(id)) return m.get(id);
  for (let p = S.index.get(id)?.parent; p; p = S.index.get(p.id)?.parent) if (m.get(p.id)?.branch) return m.get(p.id);
  return null;
}
export const systemLabel = (key, options) => systemTagName(S.locale, key, options);
/** Displayed name of any tag in the display language, with its icon or the name set in its definition. */
export const tagText = (key) => {
  const def = S.doc?.schema?.attrs?.[key];
  return (def?.icon && !isIconKey(key) ? def.icon + ' ' : '') + (def?.label || systemLabel(key));
};
/** Displayed name with all levels, and only the levels above the last one (with their "/"). */
export const tagPath = (key) => systemLabel(key, { full: true });
export const tagPrefix = (key) => { const path = tagPath(key); return path.slice(0, path.lastIndexOf('/') + 1); };
/** Stored name of a tag typed by the user, who can also use the English names. */
export const enteredTag = (key) => canonicalTag(S.doc, key);
export const systemDescription = (key) => systemTagDescription(S.locale, key);
export const systemValue = (key, value) => systemValueLabel(S.locale, key, value);
/** Displayed text of a tag value. System tags with fixed values, such as Updated and Layer, are translated. */
export const tagValueText = (key, value) => systemValue(key, sysValueText(key, value) ?? attrValueText(value));
function refreshLocale() {
  S.locale = resolveLocale(S.ui.language, navigator.languages);
  document.documentElement.lang = S.locale;
  setTextLocale(S.locale);
}
refreshLocale();

const serverError = (message) => message.text ? localizedError(unpackText(message.text)) : new Error(message.error);

// ---------- Events ----------
const listeners = new Map();
export function on(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, new Set()); listeners.get(ev).add(fn); return () => listeners.get(ev).delete(fn); }
export function emit(ev, data) {
  for (const fn of listeners.get(ev) || []) {
    try { fn(data); } catch (err) { console.error(err); reportError(err); }
  }
}

// ---------- Extension points, used by plugins/<name>/client.js through ctx in app/plugins.js ----------
// Each registration returns a function that removes it. app/plugins.js calls them all when a plugin is turned off.
export const layouts = new Map();   // id -> { id, name, run(rootVNode, opts) }
export const views = new Map();     // id -> { id, name, mount(el), render(), unmount?() }
export const commands = [];         // { id, label, title, run(), when?, toolbar? }. toolbar: false shows it only in the command palette.
export const inspectorSections = []; // { id, title, render(node, el) }
export const decorators = [];       // Node decorations { id, where: 'before-text'|'chips'|'below'|'bar', match?(node), render(node, v) returns an element or null, plugin }
export const filterSections = [];   // Sections added below the branch filter in the left filter panel { id, render() returns an element or null, plugin }
export const branchPanels = [];     // Replaces the contents of the ▽ (branch filter) window { id, render(target, {onChange}), open?(target), close?(), plugin }. The last one registered is used.
// Frames inside nodes, drawn later { id, match(node), key(node) returns a fingerprint of the source (the earlier
// result is reused if equal),
// size?(node) returns { w, h } for the initial box, render(node, box, { signal }) returns a Promise (draws in box;
// signal aborts), maxWidth?, plugin }.
// The map view (app/views/mapview.js) draws visible frames one by one.
export const embeds = [];
// Hides chips on nodes, such as plugin settings tags { id, match(key) returns true to hide, plugin }. The chips
// return when the plugin is off.
export const chipFilters = [];
// Tags edited as long text with line breaks { id, match(key) returns true, plugin }, even if their defined type is
// not long text
export const longTextRules = [];
// Value choices supplied by a plugin { id, match(key), options() returns [value | { value, label?, title? }…], plugin
// }, even if the defined type is not select
export const valueChoiceRules = [];
// Items in the node context menu { id, label, when?(node) returns whether to show it, run(node), plugin }, placed
// above Delete
export const menuItems = [];
// Calculated values, shown like tags { id, formula?: true for the plugin that calculates "=" formulas,
// usesFilter?(doc) returns whether filters affect the result,
// run(doc, { match }) returns Map(node ID to { tag: value }), optionally with .errors as Map(node ID to { tag: error
// text }), plugin }
export const computeRules = [];
let computeVersion = 0; // Incremented when calculating plugins change, to discard cached results
// Input assistance { id, attach(input, opts) }, such as suggestions for "=" formulas. Applies to value fields in the
// right panel, tag window, and table view.
export const inputAssists = [];
// Tabs of the left panel. Plugins add { id, label, after?: ID of the tab before it, render(redraw) returns an array
// of elements, title?, plugin }.
export const leftTabs = [];
const BASE_LEFT_TABS = ['filter', 'groups', 'display', 'history', 'events'];
/**
 * Current tabs of the left panel [[ID, name, plugin definition?]]. Plugin tabs follow their `after` tab, or come
 * before the Display tab.
 */
export function leftTabList() {
  const out = BASE_LEFT_TABS.map((id) => [id, panelLabels[id], null]);
  for (const t of leftTabs) {
    if (out.some(([id]) => id === t.id)) continue;
    const i = out.findIndex(([id]) => id === (t.after || 'groups'));
    out.splice(i >= 0 ? i + 1 : out.length, 0, [t.id, t.label, t]);
  }
  if (IS_VIEW) return out.filter(([id]) => ['filter', 'display'].includes(id)); // A view-only window has only the tabs that change how the map looks
  return out;
}
// ---------- Items that plugins such as plugins/comments/ add at fixed places of the main screen ----------
// Small buttons above a node, shown on hover and selection after the add-tag button
// { id, label: text or an array of elements, title, name?: name in the list on the Display tab (title if omitted),
// setting?: key of ui.display that hides it with false (made from the plugin and id if omitted), show?(display
// settings) returns whether to show it, run(anchor: node element, node), plugin }
export const nodeButtons = [];
/** Key of ui.display that hides a plugin button above nodes with false */
export const nodeButtonKey = (b) => b.setting || `btn:${b.plugin}:${b.id}`;
// Additions to the rows of groups, tags (tag definitions of the map), and references. target = { kind: 'group' |
// 'attr' | 'ref', id }
// { id, button?(target) returns an element among the row's buttons, below?(target) returns an element under the row,
// plugin }
export const targetActions = [];
// Keys pressed on the map, except while typing or in a window { id, keys: ['@'], run(e), plugin }
export const keyBindings = [];
// Buttons at fixed places { id, where: 'toolbar' (left part) | 'toolbar-right' | 'terminal' (header of the AI
// terminal), render() returns an element or null, plugin }
export const barItems = [];
// Panels added to the long text window while editing a tag value of a node
// { id, render({ nodeId, key, saveNow, close }) returns { button, panel, show() } or null, keys?: 'c' (Alt and this
// key call show), label?: key hint, plugin }
export const editorAssists = [];
const services = new Map(); // Functions that plugins offer to the app: name to object, such as 'comments' to { openSend, editPresets }
export function registerNodeButton(def) { nodeButtons.push(def); emit('registry'); return removeFrom(nodeButtons, def); }
export function registerTargetAction(def) { targetActions.push(def); emit('registry'); return removeFrom(targetActions, def); }
export function registerKeyBinding(def) { keyBindings.push(def); return removeFrom(keyBindings, def); }
export function registerBarItem(def) { barItems.push(def); emit('registry'); return removeFrom(barItems, def); }
export function registerEditorAssist(def) { editorAssists.push(def); return removeFrom(editorAssists, def); }
// Tags defined by plugins, such as those for diagrams and schedules. Listed in the tag window and suggested while
// typing (app/pickers.js).
// { key, desc (purpose), type?, flagOk?, pickerGroup? (heading for candidates that set a value directly), plugin }
export const knownTags = [];
export function registerKnownTag(def) { knownTags.push(def); emit('registry'); return removeFrom(knownTags, def); }
/** Plugin tags sorted by name. A name used by several plugins appears once with their descriptions joined. */
export function knownTagList() {
  const by = new Map();
  for (const d of knownTags) {
    const x = by.get(d.key);
    if (!x) by.set(d.key, { key: d.key, desc: d.desc || '', type: d.type || 'text', flagOk: !!d.flagOk, pickerGroup: d.pickerGroup, plugins: [d.plugin].filter(Boolean) });
    else {
      if (d.flagOk) x.flagOk = true;
      if (!x.pickerGroup && d.pickerGroup) x.pickerGroup = d.pickerGroup;
      if (d.desc && !x.desc.includes(d.desc)) x.desc += ' / ' + d.desc;
      if (d.plugin && !x.plugins.includes(d.plugin)) x.plugins.push(d.plugin);
    }
  }
  return [...by.values()].sort((a, b) => a.key.localeCompare(b.key, 'ja'));
}
export function registerService(name, obj) {
  services.set(name, obj); emit('registry');
  return () => { if (services.get(name) === obj) { services.delete(name); emit('registry'); } };
}
/** Functions offered by a plugin, or null if the plugin is off in this map. */
export const service = (name) => services.get(name) || null;
/**
 * Plugin additions to a group, tag, or reference row { buttons: [elements], below: [elements] }. Plugin errors stay
 * contained.
 */
export function targetActionParts(target) {
  const buttons = [], below = [];
  for (const d of targetActions) {
    try { const b = d.button?.(target); if (b) buttons.push(b); const x = d.below?.(target); if (x) below.push(x); } catch (err) { pluginErrors.report(d.plugin, err); }
  }
  return { buttons, below };
}
/** Buttons for one fixed place. */
export function barItemsFor(where) {
  const out = [];
  for (const d of barItems) { if (d.where !== where) continue; try { const el = d.render(); if (el) out.push(el); } catch (err) { pluginErrors.report(d.plugin, err); } }
  return out;
}
/** Run a plugin key binding. Returns true if one matched. */
export function runKeyBinding(k, e) {
  const d = keyBindings.find((x) => (x.keys || []).includes(k));
  if (!d) return false;
  try { d.run(e); } catch (err) { pluginErrors.report(d.plugin, err); }
  return true;
}
export function registerLeftTab(def) { leftTabs.push(def); emit('registry'); return removeFrom(leftTabs, def); }
const removeFrom = (arr, def) => () => { const i = arr.indexOf(def); if (i >= 0) { arr.splice(i, 1); emit('registry'); } };
export function registerLayout(def) { layouts.set(def.id, def); emit('registry'); return () => { if (layouts.get(def.id) === def) { layouts.delete(def.id); emit('registry'); } }; }
export function registerView(def) { views.set(def.id, def); emit('registry'); return () => { if (views.get(def.id) === def) { try { def.unmount?.(); } catch (err) { console.error(err); } views.delete(def.id); emit('registry'); } }; }
export function registerCommand(def) { commands.push(def); emit('registry'); return removeFrom(commands, def); }
export function registerInspectorSection(def) { inspectorSections.push(def); emit('registry'); return removeFrom(inspectorSections, def); }
export function registerDecorator(def) { decorators.push(def); emit('registry'); return removeFrom(decorators, def); }
export function registerFilterSection(def) { filterSections.push(def); emit('registry'); return removeFrom(filterSections, def); }
export function registerBranchPanel(def) { branchPanels.push(def); emit('registry'); return removeFrom(branchPanels, def); }
export function registerEmbed(def) { embeds.push(def); emit('registry'); return removeFrom(embeds, def); }
export function registerChipFilter(def) { chipFilters.push(def); emit('registry'); return removeFrom(chipFilters, def); }
export function registerLongTextRule(def) { longTextRules.push(def); emit('registry'); return removeFrom(longTextRules, def); }
export function registerCompute(def) {
  const changed = () => { computeVersion++; if (S.base) markNear(); emit('registry'); };
  computeRules.push(def); changed();
  return () => { const i = computeRules.indexOf(def); if (i >= 0) { computeRules.splice(i, 1); changed(); } };
}
export function registerInputAssist(def) { inputAssists.push(def); emit('registry'); return removeFrom(inputAssists, def); }
/** Whether a plugin that calculates "=" formulas is active. Otherwise formulas are plain text. */
export const formulasOn = () => computeRules.some((r) => r.formula);
/** Whether the value is treated as a formula: the formula plugin is active and the value starts with "=". */
export const isLiveFormula = (v) => formulasOn() && isFormulaValue(v);
/** Attach plugin assistance, such as formula suggestions, to an input. Returns the input. */
export function attachInputAssists(input, opts) {
  for (const a of inputAssists) { try { a.attach(input, opts); } catch (err) { pluginErrors.report(a.plugin, err); } }
  return input;
}
export function registerMenuItem(def) { menuItems.push(def); emit('registry'); return removeFrom(menuItems, def); }
export function registerValueChoices(def) { valueChoiceRules.push(def); emit('registry'); return removeFrom(valueChoiceRules, def); }
/** Value choices supplied by a plugin for the tag [{ value, label, title }], or null. */
export function pluginChoicesFor(k) {
  for (const r of valueChoiceRules) {
    try { if (r.match(k)) return (r.options() || []).map((o) => (typeof o === 'object' ? { value: String(o.value), label: String(o.label || systemValue(k, String(o.value))), title: o.title || '' } : { value: String(o), label: String(o), title: '' })); }
    catch (err) { pluginErrors.report(r.plugin, err); }
  }
  return null;
}
/** Whether a plugin defines the tag as long text. */
export const longTextByPlugin = (k) => longTextRules.some((r) => { try { return r.match(k); } catch (err) { pluginErrors.report(r.plugin, err); return false; } });
const chipHidden = (k) => { for (const f of chipFilters) { try { if (f.match(k)) return true; } catch (err) { pluginErrors.report(f.plugin, err); } } return false; };
/** Row of key hints, for example below an input. list: [[key, action]…], skipping null. */
export function keyHints(list) {
  return h('div', { class: 'key-hint' }, list.filter(Boolean).map(([k, t]) => h('span', { class: 'key-hint-item' }, h('kbd', {}, k), t)));
}
/** Contain each plugin drawing error. app/plugins.js counts them and stops a plugin that keeps failing. */
export const pluginErrors = { report: (plugin, err) => { console.error(err); } };
export function safeRender(def, ...args) {
  try { return def.render(...args); } catch (err) { pluginErrors.report(def.plugin, err); return null; }
}
/** Create the node decorations for one place, leaving out those that do not match or fail. */
export function decorationsFor(where, node, v) {
  const out = [];
  for (const d of decorators) {
    if ((d.where || 'bar') !== where) continue;
    try { if (d.match && !d.match(node)) continue; } catch (err) { pluginErrors.report(d.plugin, err); continue; }
    const el = safeRender(d, node, v);
    if (el) out.push(el);
  }
  return out;
}

// ---------- Communication ----------
let ws = null, callSeq = 0, everConnected = false;
// Highest event number received. The server restarts from 0, so a lower number after reconnecting means that it was
// restarted.
let lastEventSeq = 0;
const pending = new Map();
const pendingUI = new Map();
// A view-only window does not send screen state or terminal input to the server, so it cannot affect the main window or
// AI
const sendRaw = (m) => { if (IS_VIEW && (m.type === 'ui' || m.type === 'pty')) return true; if (ws && ws.readyState === 1) { ws.send(JSON.stringify(m)); return true; } return false; };
export const send = sendRaw;

// Checks a change first while deep nodes are displayed (app/recall.js). { args } continues, and { result } returns
// without sending to the server
let callGuard = null;
export const setCallGuard = (fn) => { callGuard = fn; };
export function call(tool, args = {}) {
  if (!callGuard || !S.deepIds.size) return callServer(tool, args);
  return callGuard(tool, args).then((r) => ('result' in r ? r.result : callServer(tool, r.args)));
}
/** Tell the user that changes are not possible in a view-only window */
export const VIEW_NOTE = localized('This window is view-only. To make changes, use “Open in main” at the top to show it in the main window.');
/**
 * Calls from a view-only window. null for read-only tools, which go to the server. Switching maps, saved views, and
 * collapsing stay inside this window. Other calls are refused
 */
function viewCall(tool, args = {}) {
  if (isReadCall(tool, args)) return null;
  if (SILENT_TOOLS.has(tool)) return Promise.resolve({});
  if (tool === 'open_map') {
    if (args.name !== S.ui.map) { setUI(otherMapUI(S.ui, args.name)); loadDoc().then((ok) => ok && emit('cmd', { name: 'fit' })); }
    return Promise.resolve({ map: args.name });
  }
  if (tool === 'ui_apply_view') {
    const v = S.doc?.views?.find((x) => x.name === args.name || x.id === args.name);
    if (v) { setUI({ filter: v.filter || null, sort: v.sort || null, ...(v.view ? { view: v.view } : {}), ...(v.layout ? { layout: v.layout } : {}) }); emit('cmd', { name: 'fit' }); return Promise.resolve({}); }
  }
  const list = S.base && (!args.map || args.map === S.ui.map) ? foldChanges(S.base.root, tool, args) : null;
  if (list) { setFolds(S.ui.map, list); applyFolds(S.ui.map, S.base.root); regraft(); return Promise.resolve({ changed: list.length }); }
  return Promise.reject(Object.assign(new Error(VIEW_NOTE), { canceled: true, viewOnly: true }));
}
/** Used only when a view-only window moves the main window (open_map and ui_select; "Open in main" in app/windows.js) */
export const callMain = (tool, args) => callServer(tool, args, true);
function callServer(tool, args, toMain = false) {
  const own = IS_VIEW && !toMain ? viewCall(tool, args) : null;
  if (own) return own;
  return new Promise((resolve, reject) => {
    const id = ++callSeq;
    args = withMap(args, { view: IS_VIEW && !toMain, shown: S.docMapName, open: S.ui.map });
    const takeBack = IS_VIEW ? null : keepEdited(tool, args);
    pending.set(id, { resolve, reject: (err) => { takeBack?.(); reject(err); } });
    // While disconnected, fail at once instead of waiting, so that windows such as app/conflict.js can offer to keep
    // the text
    if (!sendRaw({ type: 'call', id, tool, args, locale: S.locale })) { pending.delete(id); takeBack?.(); reject(localizedError(localized('Disconnected from the server. Wait until it reconnects.'))); }
  });
}
/** Like call, but shows errors as notifications. */
export async function act(tool, args) {
  let r;
  try { r = await call(tool, args); } catch (err) { notify(err.message, err.canceled ? 'info' : 'error'); return null; }
  try { hintHiddenDisplay(tool, args); } catch (err) { console.error(err); } // If the change is hidden by a display toggle, say so next to its toolbar button
  return r;
}

// ---------- Hints for hidden changes ----------
// With tags, notes, or links turned off in the toolbar, such changes made in panels do not appear on the map.
// The change is still made, and a short hint appears below the button for a few seconds.
function hiddenKinds(tool, a = {}) {
  if (tool === 'batch') return (a.ops || []).flatMap((o) => hiddenKinds(o.tool, o.args));
  const out = [];
  if (tool === 'update_node') {
    if (a.notePinned === true || (typeof a.note === 'string' && a.note.trim())) out.push('notes');
    if (typeof a.link === 'string' && a.link.trim()) out.push('links');
  } else if (tool === 'set_meta') {
    const vals = Object.values(a.attrs || {});
    if ((a.addTags || []).length || (a.tags || []).length || vals.some((v) => v !== null && v !== undefined)) out.push('tags');
  } else if (tool === 'define_attr') {
    if (('show' in a && a.show !== false) || a.icon) out.push('tags');
  } else if (tool === 'set_show_rules') out.push('tags');
  return out;
}
const hintTimers = new Map();
export function hintHiddenDisplay(tool, args) {
  const ds = displaySettings();
  for (const k of new Set(hiddenKinds(tool, args))) {
    if (S.ui.view === 'table' && k !== 'notes') continue;
    if (ds[k] === false) showHiddenHint(k);
  }
}
function showHiddenHint(kind) {
  const msg = localized('Enable {name} in the toolbar to show them on the map.', { name: toolbarLabels[kind] });
  const btn = document.querySelector(`#toolbar [data-disp="${kind}"]`);
  if (!btn || !btn.getClientRects().length) { notify(msg, 'info'); return; } // Use an ordinary notification if the button is not visible
  let tip = document.querySelector(`.disp-hint[data-kind="${kind}"]`);
  if (!tip) { tip = h('div', { class: 'disp-hint', 'data-kind': kind, role: 'status' }); document.body.append(tip); }
  tip.textContent = msg;
  const r = btn.getBoundingClientRect();
  tip.style.top = r.bottom + 8 + 'px';
  tip.style.left = Math.max(8, Math.min(innerWidth - tip.offsetWidth - 8, r.left + r.width / 2 - tip.offsetWidth / 2)) + 'px';
  tip.style.setProperty('--arrow-x', Math.round(r.left + r.width / 2 - parseFloat(tip.style.left)) + 'px');
  btn.classList.remove('disp-pulse'); void btn.offsetWidth; btn.classList.add('disp-pulse'); // Briefly highlight the button
  clearTimeout(hintTimers.get(kind));
  hintTimers.set(kind, setTimeout(() => { tip.classList.add('out'); setTimeout(() => tip.remove(), 300); document.querySelector(`#toolbar [data-disp="${kind}"]`)?.classList.remove('disp-pulse'); hintTimers.delete(kind); }, 4000));
  tip.classList.remove('out');
}

/** Change the screen state and send it to the server, and so to AI agents. With event, it is also recorded in the history. */
export function setUI(patch, event) {
  if (Object.hasOwn(patch, 'language')) {
    if (ws?.readyState !== WebSocket.OPEN) return Promise.reject(localizedError(localized('The server connection was closed')));
    return new Promise((resolve, reject) => {
      const requestId = ++callSeq;
      pendingUI.set(requestId, { resolve, reject });
      sendRaw({ type: 'ui', patch, event, requestId });
    });
  }
  Object.assign(S.ui, patch);
  if (IS_VIEW) keepViewUI();
  sendRaw({ type: 'ui', patch, event, map: S.ui.map }); // map: the map that was displayed at the time of the change, so that a change made just before switching does not affect the next map
  emit('ui', patch);
}

export function reportError(err) {
  if (err?.viewOnly) return; // A change refused in a view-only window (not a defect)
  sendRaw({ type: 'client_error', message: err?.message || String(err), stack: err?.stack || '' });
}
window.addEventListener('error', (e) => reportError(e.error || e.message));
window.addEventListener('unhandledrejection', (e) => reportError(e.reason));

// ---------- Changes between documents ----------
// Each received map is compared with the previous one to find changed, added, and removed nodes (S.changes, also
// passed to 'doc' events).
// { rev: change number, map, actor, label, full: true for the first map or a different one,
// added: [ID…], removed: [ID…], updated: [ID…] (contents of the node itself), structure: [ID…] (order of children),
// top: true if definitions, settings, groups, or other map-level data changed }
// S.nodeSigs maps node ID to a fingerprint: JSON of the node without its children. The map view uses it to redraw
// only changed nodes.
let docRev = 0;
function diffDoc(doc, sigs, kids, top) {
  const changes = { rev: ++docRev, map: S.ui.map, actor: S.lastChange?.actor || null, label: S.lastChange?.label || null };
  const prev = S.nodeSigs, prevKids = S.nodeKids;
  if (!prev || S.docMapName !== S.ui.map) return { ...changes, full: true };
  const added = [], removed = [], updated = [], structure = [];
  for (const [id, sig] of sigs) {
    const p = prev.get(id);
    if (p === undefined) added.push(id);
    else { if (p !== sig) updated.push(id); if (prevKids.get(id) !== kids.get(id)) structure.push(id); }
  }
  for (const id of prev.keys()) if (!sigs.has(id)) removed.push(id);
  return { ...changes, added, removed, updated, structure, top: S.docTop !== top };
}
function setDoc(base) {
  const t0 = performance.now();
  const g = S.ui.filter?.deep && S.deepEntries?.map === S.ui.map ? graftDeep(base, S.deepEntries.list) : null;
  const doc = g ? g.doc : base;
  S.base = base; S.doc = doc;
  S.deepIds = g?.ids || new Set(); S.deepRoots = g?.roots || new Map();
  S.index = new Map();
  const sigs = new Map(), kids = new Map();
  walk(doc.root, (n, parent, depth) => {
    S.index.set(n.id, { node: n, parent, depth });
    sigs.set(n.id, JSON.stringify({ ...n, children: undefined }));
    kids.set(n.id, n.children.map((c) => c.id).join(','));
  });
  const top = JSON.stringify({ ...doc, root: undefined });
  S.changes = diffDoc(doc, sigs, kids, top);
  S.nodeSigs = sigs; S.nodeKids = kids; S.docTop = top; S.docMapName = S.ui.map;
  const tDiff = performance.now();
  // System tags are not saved. If nodes only changed their contents, recalculate just those nodes, which is faster on
  // large maps.
  const ch = S.changes, prevSys = S.sysBase;
  S.sysBase = prevSys && ch && !ch.full && !ch.added?.length && !ch.removed?.length && !ch.structure?.length
    ? (ch.updated?.length ? updateSystemAttrs(prevSys, S.index, ch.updated) : prevSys)
    : computeSystemAttrs(doc);
  markNear();
  perfAdd('doc.prepare', performance.now() - t0); perfAdd('doc.diff', tDiff - t0);
  const sel = (S.ui.selection || []).filter((id) => S.index.has(id));
  if (sel.length !== (S.ui.selection || []).length) setUI({ selection: sel });
  emit('doc', S.changes);
  const tH = performance.now();
  perfAdd('doc.handlers', tH - t0); // Preparation and redrawing of all views, panels, and plugins
  requestAnimationFrame(() => {
    const tA = performance.now();
    perfAdd('doc.toPaint', tA - t0); // Time until it appears on the screen
    requestAnimationFrame(() => perfAdd('frame.paint', performance.now() - tA)); // Time until the next frame, as an estimate of the painting cost
  });
}

// ---------- Recall (deep and near in the filter; shared/recall.js) ----------
/**
 * Recalculate the connection to the origin (the system tag "connection") for the current origin. S.sysBase leaves it
 * out
 */
function markNear() { S.sys = attachCalcs(applyNear(S.doc, S.sysBase, S.ui.filter?.near?.id), S.doc, baseCalcs()); S.nearId = S.ui.filter?.near?.id || null; }
/** Insert the deep branches again for the current filter */
export function regraft() { if (S.base) setDoc(S.base); }
let deepSeq = 0;
/** Load the deep branches and insert them again if they changed. Removes them if the memory plugin is off */
async function loadDeep() {
  const map = S.ui.map, seq = ++deepSeq, svc = service('deepNodes');
  let list = [];
  if (svc) { try { list = await svc.load(); } catch (err) { notify(localized('Could not load the deep layer: {error}', { error: err.message }), 'error'); return; } }
  if (seq !== deepSeq || map !== S.ui.map || S.docMapName !== map) return;
  if (S.deepEntries?.map === map && JSON.stringify(S.deepEntries.list) === JSON.stringify(list)) return;
  S.deepEntries = { map, list };
  if (S.ui.filter?.deep) regraft();
}
/**
 * A map arrived from the server. If nodes were added or removed (archived, surfaced, or undone), load the deep layer
 * again too
 */
function receiveDoc(doc) {
  if (IS_VIEW) applyFolds(S.ui.map, doc.root);
  setDoc(doc);
  const c = S.changes;
  if (c.full) deepShown = !!S.ui.filter?.deep; // Filters differ between maps
  if (S.ui.filter?.deep && (S.deepEntries?.map !== S.ui.map || c.full || c.added?.length || c.removed?.length)) loadDeep();
}
let deepShown = false;
/** Nodes added while filtering. They stay visible until the filter changes, even if they do not match */
S.shown = new Set();
export function showAdded(id) { S.shown.add(id); emit('doc'); }
/**
 * An edit updates the node, so a filter by date or by who updated it could hide the node at once. Until the filter
 * changes, matching nodes edited on the screen are therefore judged by their update record from before the edit
 * (S.former). Those whose contents are edited also stay visible like added ones, even if the new text does not match.
 * Tags still count, so that a node leaves a list such as "not done" when it is marked as done.
 * Returns a function that takes it back, for an edit that fails.
 */
S.former = new Map();
function keepEdited(tool, args) {
  const { contents, others } = editedNodes(tool, args), ids = new Set([...contents, ...others]);
  if (!ids.size || !S.doc || (args.map && args.map !== S.ui.map)) return null;
  const root = filteredTree(S.ui.filter), undo = [];
  if (!root.stats.active) return null;
  (function rec(v) {
    const { id } = v.node;
    if (v.match && ids.has(id)) {
      if (!S.former.has(id)) { S.former.set(id, updateRecord(v.node, S.sys?.get(id))); undo.push(() => S.former.delete(id)); }
      if (contents.has(id) && !S.shown.has(id)) { S.shown.add(id); undo.push(() => S.shown.delete(id)); }
    }
    (v.folded || v.children).forEach(rec);
  })(root);
  return () => undo.forEach((f) => f());
}
// Registered here to run before the other listeners that redraw the map and panels
on('ui', (p) => {
  if (p && ['filter', 'branchFilters', 'branchFocus', 'selFilter', 'map'].some((k) => k in p)) { S.shown.clear(); S.former.clear(); }
  if (!S.base || S.docMapName !== S.ui.map || (p && !('filter' in p))) return;
  const deep = !!S.ui.filter?.deep;
  if (deep !== deepShown) {
    deepShown = deep;
    if (deep) loadDeep(); // Show what was loaded before right away, and load again in the background
    if (!deep || S.deepEntries?.map === S.ui.map) { regraft(); return; }
  }
  if ((S.ui.filter?.near?.id || null) !== S.nearId) markNear();
});
on('plugins', () => { if (S.base && S.ui.filter?.deep) loadDeep(); });

// The updated system tag changes with time (today becomes yesterday). Check every minute and redraw only on a change.
setInterval(() => {
  if (!S.doc || !S.sys) return;
  const next = computeSystemAttrs(S.doc);
  const key = SYSTEM_TAG.updated;
  for (const [id, a] of next) if (String(a[key]) !== String(S.sys.get(id)?.[key])) { S.sysBase = next; markNear(); emit('doc'); return; }
}, 60000);
/**
 * Values of calculated tags: Map(node ID to { tag: number }). Cached until the map changes, or the filter if a
 * formula uses it.
 */
let calcCache = null;
// Whether any formula uses the filtered scope. Checking the whole map is costly, so do it once per map change rather
// than for each chip.
let usesFiltered = { doc: null, ver: -1, v: false };
const NO_CALC = Object.assign(new Map(), { errors: new Map() }); // Shared result when no plugin calculates values. Always the same object, so that caches stay valid.
export function calcMap() {
  if (!S.doc || !computeRules.length) return NO_CALC;
  if (usesFiltered.doc !== S.doc || usesFiltered.ver !== computeVersion) usesFiltered = { doc: S.doc, ver: computeVersion, v: computeRules.some((r) => { try { return !!r.usesFilter?.(S.doc); } catch { return false; } }) };
  const fkey = usesFiltered.v ? JSON.stringify(S.ui.filter || null) : '';
  if (calcCache && calcCache.doc === S.doc && calcCache.sys === S.sys && calcCache.fkey === fkey && calcCache.ver === computeVersion && calcCache.locale === S.locale) return calcCache.map;
  const f = S.ui.filter;
  const match = fkey && !isEmptyFilter(f) ? (n) => matchFilter(n, f, S.doc, S.sys?.get(n.id)) : null;
  const map = match ? runCompute(match) : baseCalcs();
  calcCache = { doc: S.doc, sys: S.sys, fkey, ver: computeVersion, locale: S.locale, map };
  return map;
}
let baseCache = { base: null, ver: -1, map: null };
/**
 * Results without filters (filters and sorting compare these values; attachCalcs in shared/model.js). null without
 * calculating plugins
 */
function baseCalcs() {
  if (!S.base || !computeRules.length) return null;
  if (baseCache.base !== S.base || baseCache.ver !== computeVersion || baseCache.locale !== S.locale) baseCache = { base: S.base, ver: computeVersion, locale: S.locale, map: runCompute(null) };
  return baseCache.map;
}
/**
 * Combine the results of calculating plugins (such as formulas; api.compute in app/plugins.js). Plugin errors stay
 * contained
 */
function runCompute(match) {
  const map = Object.assign(new Map(), { errors: new Map() });
  for (const r of computeRules) {
    try {
      const m = perfTime('calc', () => r.run(S.base, { match }));
      for (const [id, v] of m || []) map.set(id, { ...(map.get(id) || {}), ...v });
      for (const [id, e] of m?.errors || []) map.errors.set(id, { ...(map.errors.get(id) || {}), ...e });
    } catch (err) { pluginErrors.report(r.plugin, err); }
  }
  return map;
}
/** Whether the tag of the node has a calculated value. */
export const isCalcValue = (id, key) => calcMap().get(id)?.[key] !== undefined;
/**
 * Attributes of the node plus calculated values and system tags, for display and tables. Not saved. Calculated values
 * take priority over entered ones.
 */
export const nodeAttrs = (node) => ({ ...node.meta.attrs, ...(calcMap().get(node.id) || {}), ...(S.sys?.get(node.id) || {}) });
/** System tags and the number of nodes that have them [[name, count]]. */
export function systemKeys() {
  return SYSTEM_TAGS.map((k) => [k, [...(S.sys?.values() || [])].filter((a) => a[k] !== undefined).length]);
}

let loadSeq = 0;
/** Load the open map. If another map was opened or a newer load started meanwhile, drop the old result and return false */
export async function loadDoc() {
  const map = S.ui.map, seq = ++loadSeq;
  if (!map) return false;
  const stale = () => seq !== loadSeq || map !== S.ui.map;
  try {
    const doc = await call('get_map', { map });
    if (stale()) return false;
    receiveDoc(doc);
    return true;
  } catch (err) { if (!stale()) notify(err.message, 'error'); return false; }
}

export function connect() {
  ws = new WebSocket(`ws://${location.host}/ws`);
  ws.onopen = () => { S.connected = true; emit('status'); };
  ws.onclose = () => {
    S.connected = false; emit('status');
    const error = localizedError(localized('The server connection was closed'));
    for (const queue of [pending, pendingUI]) {
      for (const p of queue.values()) p.reject(error);
      queue.clear();
    }
    setTimeout(connect, 1000);
  };
  ws.onmessage = (ev) => {
    const tp = performance.now();
    const m = JSON.parse(ev.data);
    if (m.type === 'doc') perfAdd('doc.parse', performance.now() - tp); // Time to parse the received text, which contains the whole map
    switch (m.type) {
      case 'hello': {
        // After reconnecting: if the server restarted (its event numbers went back), reload the page to use the new
        // program.
        // If it is the same server, for example after the browser was hidden, only update the state, so that the
        // screen does not flicker.
        const helloSeq = Math.max(0, ...(m.events || []).map((e) => e.seq || 0));
        if (everConnected && helloSeq < lastEventSeq) { location.reload(); return; }
        lastEventSeq = Math.max(lastEventSeq, helloSeq);
        everConnected = true;
        const own = IS_VIEW ? viewUI(m.ui) : null; // A view-only window keeps using its own state
        S.mainUi = m.ui; // State of the main window (held by the server)
        Object.assign(S, { ui: own ? own.ui : m.ui, maps: m.maps, config: m.config, events: m.events, core: m.core, restartNeeded: m.restartNeeded, ptyAvailable: m.ptyAvailable, runningAgents: m.runningAgents, seats: m.seats || [], version: m.version, platform: m.platform, osBuild: m.osBuild });
        setLocks(m);
        refreshLocale();
        emit('hello'); emit('status'); emit('ui', S.ui); emit('events');
        loadDoc().then((ok) => { if (ok && own?.focus) call('reveal_node', { id: own.focus }).then(() => emit('cmd', { name: 'focus', id: own.focus })); });
        break;
      }
      case 'result': {
        const p = pending.get(m.id);
        if (!p) break;
        pending.delete(m.id);
        if (m.error !== undefined) p.reject(serverError(m)); else p.resolve(m.result);
        break;
      }
      case 'ui-saved': {
        const p = pendingUI.get(m.requestId);
        if (!p) break;
        pendingUI.delete(m.requestId);
        if (m.error !== undefined) p.reject(serverError(m));
        else p.resolve(m.language);
        break;
      }
      case 'doc': if (m.map === S.ui.map) { S.lastChange = { actor: m.actor, label: m.label }; receiveDoc(m.doc); } break;
      case 'ui': {
        S.mainUi = m.ui;
        if (IS_VIEW) break; // Do not follow the main window
        const mapChanged = m.ui.map !== S.ui.map;
        // The server sends the whole screen state. Announce only the items that really changed.
        // Otherwise a mere pan in another window would count as a filter change, and windows would redraw and
        // recenter
        // each other endlessly, which breaks clicks and shifts pop-up windows.
        const patch = {};
        for (const k of new Set([...Object.keys(S.ui), ...Object.keys(m.ui)])) if (JSON.stringify(S.ui[k]) !== JSON.stringify(m.ui[k])) patch[k] = m.ui[k];
        S.ui = m.ui;
        if ('language' in patch) { refreshLocale(); retranslate(); }
        if (Object.keys(patch).length) emit('ui', patch);
        if (mapChanged) loadDoc().then((ok) => ok && m.cmd && emit('cmd', m.cmd));
        else if (m.cmd) emit('cmd', m.cmd);
        break;
      }
      case 'seats': S.seats = m.seats; emit('seats'); break;
      case 'locks': setLocks(m); emit('locks'); break;
      case 'ai-elsewhere': if (!IS_VIEW) emit('ai-elsewhere', m); break;
      case 'maps': S.maps = m.maps; emit('maps'); break;
      case 'event': lastEventSeq = Math.max(lastEventSeq, m.event?.seq || 0); S.events.push(m.event); if (S.events.length > 300) S.events.shift(); emit('events', m.event); break;
      case 'core': S.core = { status: m.status, error: m.error }; if (m.maps) S.maps = m.maps; emit('status'); if (m.status === 'ok') loadDoc(); break;
      case 'restart_needed': S.restartNeeded = true; emit('status'); break;
      case 'notify': if (!IS_VIEW) notify(m.message, m.level); break;
      case 'reload': location.reload(); break;
      case 'pty': emit('pty', m); break;
    }
  };
}

// ---------- Selection ----------
// lazy: selection while an arrow key is held down. Only the view changes at first ('sel-preview').
// Panels and AI agents are updated once, when the key is released or pauses.
let lazyPending = false, lazyTimer = null;
const selectEvent = (ids) => ({ type: 'select', nodes: ids.slice(0, 5).map((id) => ({ id, text: oneLine(S.index.get(id).node.text, 40) })), count: ids.length });
export function select(ids, { quiet = false, lazy = false } = {}) {
  ids = [...new Set(ids)].filter((id) => S.index.has(id));
  if (lazy) {
    S.ui.selection = ids; lazyPending = true;
    emit('sel-preview', ids);
    clearTimeout(lazyTimer); lazyTimer = setTimeout(commitSelection, 250);
    return;
  }
  const wasLazy = lazyPending; // Save any pending selection here
  if (wasLazy) { lazyPending = false; clearTimeout(lazyTimer); }
  const same = ids.length === (S.ui.selection || []).length && ids.every((x, i) => x === S.ui.selection[i]);
  if (same && !wasLazy) return;
  setUI({ selection: ids }, quiet ? undefined : selectEvent(ids));
}
/** Save the selection made while a key was held down. Does nothing if there is none. */
export function commitSelection() {
  if (!lazyPending) return;
  lazyPending = false; clearTimeout(lazyTimer);
  const ids = (S.ui.selection || []).filter((id) => S.index.has(id));
  setUI({ selection: ids }, selectEvent(ids));
}
addEventListener('keyup', (e) => { if (e.key.startsWith('Arrow') || e.key === 'Tab') commitSelection(); });
addEventListener('blur', () => commitSelection());
export const selectedNodes = () => (S.ui.selection || []).map((id) => S.index.get(id)?.node).filter(Boolean);
export const firstSelected = () => selectedNodes()[0] || null;

// ---------- Displayed tree, after filters, branch filters, sorting, and collapsing ----------
// S.ui.filter: applies to the whole map (left panel).
// S.ui.branchFilters: { node ID: filter }, each applying only to the descendants of that node (▽ beside the node).
// A node must pass the map filter and the branch filters of all its ancestors.
// Branch filters use the display mode and highlight settings of the map filter.
// Nodes outside a branch do not match, so the same display mode hides or dims them (withinFilter; no exceptions).
export const branchFilterOf = (id) => {
  const f = S.ui.branchFilters?.[id];
  if (isEmptyFilter(f)) return null;
  const { mode, hl, hlColor, ...conds } = f;
  return { ...conds, ...filterSettings(), condMode: conds.condMode };
};
/** Conditions of a branch filter without display settings, for editing. */
export const branchFilterRaw = (id) => S.ui.branchFilters?.[id] || null;
export const branchFocusId = () => S.index?.has(S.ui.branchFocus) ? S.ui.branchFocus : null;
export function toggleBranchFocus(id) {
  const next = branchFocusId() === id ? null : id;
  setUI({ branchFocus: next }, { type: 'branch_filter', id, branchFocus: next });
}
// S.ui.selFilter: { ids: [node ID…], ...filter }, applying to the selected nodes (ids) and their descendants.
// Like branch filters, it uses the display settings of the map filter.
/** Nodes covered by the selection filter that still exist. */
export const selFilterIds = () => (S.ui.selFilter?.ids || []).filter((id) => S.index?.has(id));
/** Conditions of the selection filter, without ids and display settings. */
export const selFilterRaw = () => { const { ids, ...f } = S.ui.selFilter || {}; return f; };
/** Active selection filter { f, ids: Set }, or null without conditions. */
export const selFilterOf = () => {
  const ids = selFilterIds();
  const { mode, hl, hlColor, ...conds } = selFilterRaw();
  if (!ids.length || isEmptyFilter(conds)) return null;
  return { f: { ...conds, ...filterSettings(), condMode: conds.condMode }, ids: new Set(ids) };
};
// Display modes (filter.mode):
// 'only': matches only. Parents are hidden, and matches appear under their nearest visible ancestor.
// 'hide': matches and their ancestors (dimmed). The default.
// 'kids': also the descendants of matches (dimmed). Unrelated branches are hidden.
// 'dim': everything, with other nodes dimmed.
// 'mark': everything as usual. Choosing it also turns highlighting on.
// Highlighting (filter.hl and filter.hlColor) is separate and works with every mode.
// If hl is missing, only 'mark' highlights, for compatibility with earlier filters.
// passed: 'kids' filters matched by the node or an ancestor
export const FILTER_MODES = ['only', 'hide', 'kids', 'dim', 'mark'];
/** Turn a filter without conditions into null, but remember its display mode and combination for the next condition. */
export function settleFilter(f) {
  if (!isEmptyFilter(f)) return f;
  const keep = {};
  if (f?.mode && f.mode !== 'hide') keep.mode = f.mode;
  if (f?.condMode) keep.condMode = f.condMode;
  if (f?.hl !== undefined) keep.hl = f.hl;
  if (f?.hlColor) keep.hlColor = f.hlColor;
  if (f?.deep) keep.deep = f.deep;
  if (f?.dateBy) keep.dateBy = f.dateBy;
  return Object.keys(keep).length ? keep : null;
}
/** Change the display mode and keep the conditions. */
export function setFilterMode(mode) {
  const f = { ...(S.ui.filter || {}) };
  if (!mode || mode === 'hide') delete f.mode; else f.mode = mode;
  if (mode === 'mark') f.hl = true; // Showing everything alone makes no visible difference, so also highlight
  const nf = settleFilter(f);
  setUI({ filter: nf }, { type: 'filter', filter: nf });
}
/** Display mode buttons, shared by the node panel and the filter tab. */
export function filterModeSwitch(f = S.ui.filter) {
  const m = filterModeOf(f);
  return h('span', { class: 'seg cond-mode fmode', title: localized('Filter display mode') },
    FILTER_MODES.map((value) => h('button', { class: 'mini' + (m === value ? ' on' : ''), title: filterTarget()?.modes?.[value] || filterModeHelpLabels[value], onclick: () => setFilterMode(value) }, filterModeLabelLabels[value])));
}
/** Default highlight color. */
export const HL_COLOR = '#f59e0b';
/** Whether the filter highlights its matches. */
export const hlOf = (f) => (f?.hl !== undefined ? !!f.hl : f?.mode === 'mark');
/** Change highlighting or its color for the map filter. */
export function setHighlight(patch) {
  const f = { ...(S.ui.filter || {}), ...patch };
  if (f.hlColor === null) delete f.hlColor;
  const nf = settleFilter(f);
  setUI({ filter: nf }, { type: 'filter', filter: nf });
}
/**
 * Highlight button and color dot, shared by the node panel, filter tab, and branch filters.
 * set changes another filter instead of the map filter.
 */
export function highlightSwitch(f = S.ui.filter, set = setHighlight) {
  const on = hlOf(f), color = f?.hlColor || HL_COLOR;
  const openColor = (e) => {
    e.preventDefault(); e.stopPropagation();
    const anchor = e.currentTarget;
    import('/app/colorpick.js').then((m) => m.openColorPicker(anchor, { color, title: localized('Highlight color for this filter'),
      onPick: (c) => set({ hlColor: c, hl: true }), onReset: f?.hlColor ? () => set({ hlColor: null }) : null }));
  };
  return h('span', { class: 'hl-switch' },
    h('button', { class: 'mini hl-toggle' + (on ? ' on' : ''), style: { '--hl': color }, title: on ? localized('Matching nodes are highlighted. Click to turn off.') : localized('Click to outline matching nodes with color.'), onclick: () => set({ hl: !on }) }, on ? '✓ ON' : 'OFF'),
    h('span', { class: 'cpick', role: 'button', tabindex: 0, style: { background: color }, title: localized('Click to choose a highlight color'), onclick: openColor, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') openColor(e); } }));
}
export const filterModeOf = (f) => (FILTER_MODES.includes(f?.mode) ? f.mode : 'hide');
const branchFocusFilter = (id) => id ? {
  ...filterSettings(), attrs: [{ key: BRANCH_KEY, op: 'eq', value: id }],
} : null;
/**
 * Marks the range of branch and selection filters. Nodes outside do not match, so the display mode of the map filter
 * hides or dims them (no exceptions)
 */
const withinFilter = (sf) => (sf || Object.keys(S.ui.branchFilters || {}).some((id) => S.index.has(id) && branchFilterOf(id)))
  ? { ...filterSettings(), __within: true } : null;
// within: whether the node is in the range of a branch filter or the selection filter.
// A node outside does not match the range filter (__within), so it is hidden or dimmed like any other node
const judge = (n, scope, passed = new Set(), within = false) => {
  if (S.shown.has(n.id)) scope = scope.filter((f) => f.mode === 'mark'); // Nodes added while filtering stay visible until the filter changes
  let failHide = false, failDim = false, failOnly = false, failMark = false, hlColor = null;
  const mine = new Set(passed);
  for (const f of scope) {
    if (hlOf(f)) hlColor = f.hlColor || HL_COLOR; // Inner (branch) filters take priority for the color
    if (f.__within ? within : f.__test ? f.__test(n) : matchAsOf(n, f, S.doc, S.sys, S.former)) { if (f.mode === 'kids') mine.add(f); continue; }
    if (f.mode === 'mark') failMark = true;
    else if (f.mode === 'dim' || (f.mode === 'kids' && passed.has(f))) failDim = true;
    else { failHide = true; if (f.mode === 'only') failOnly = true; }
  }
  const match = !failHide && !failDim && !failMark;
  return { failHide, failOnly, match, dim: failHide || failDim, hit: !!hlColor && match, hitColor: match ? hlColor : null, passed: mine };
};

/** Map filter with its test (__test) for the origin, period, and limit. null without conditions */
const mapFilter = (f = S.ui.filter) => (isEmptyFilter(f) ? null : { ...f, __test: filterTest(f, S.doc, S.sys, S.ui.sort, undefined, S.former) });

export function visibleTree() {
  if (!S.doc) return null;
  return structOn() ? structView() : filteredTree(S.ui.filter);
}
/** The map tree with filters applied (the map filter, branch filters, selection filter, and focused branch) */
function filteredTree(filter) {
  const g = mapFilter(filter);
  const cmp = comparator(S.ui.sort, S.sys, S.locale);
  const sf = selFilterOf();
  const focus = branchFocusId();
  const focusFilter = branchFocusFilter(focus);
  const onlyBranch = filterModeOf(focusFilter) === 'only' ? focus : null;
  const scopeFilter = withinFilter(sf);
  let focusedRoot;
  let matched = 0, total = 0;
  // inFocus: inside the focused branch (branchFocus). All nodes there match, so this filter does not force them open
  const rec = (n, depth, scope, passed0, inside, within, inFocus) => {
    const focused = n.id === onlyBranch;
    if (focused) { depth = 0; inside = true; }
    if (n.id === focus) inFocus = true;
    if (sf && sf.ids.has(n.id)) { within = true; if (!scope.includes(sf.f)) scope = [...scope, sf.f]; } // The selection filter also applies to the selected nodes themselves
    total++;
    const { failHide, failOnly, match, dim, hit, hitColor, passed } = judge(n, scope, passed0, within);
    if (match && inside) matched++;
    const bf = branchFilterOf(n.id); // Also applies to the root, when branch analysis targets it
    const kidScope = bf ? [...scope, bf] : scope;
    const kidWithin = within || !!bf; // Branch filters apply to the descendants of the node
    const sub = { matched: 0, total: 0 }; // Matching descendants and all descendants
    let kids = [];
    for (const c of n.children) {
      const r = rec(c, depth + 1, kidScope, passed, inside, kidWithin, inFocus);
      sub.total += 1 + r.sub.total; sub.matched += (r.match ? 1 : 0) + r.sub.matched;
      if (r.splice) kids.push(...r.children); // A parent hidden in matches-only mode: move its children up
      else if (!r.removed) kids.push(r);
    }
    if (cmp) kids = kids.slice().sort((x, y) => cmp(x.node, y.node));
    const removed = failHide && !kids.length && depth > 0;
    // Within filters that hide nodes, ignore the collapsed state so that matches are visible.
    // Nodes below a match in 'kids' mode, all nodes in 'dim' and 'mark' modes, and nodes inside the focused branch
    // can be collapsed as usual.
    const forced = scope.some((f) => f.mode !== 'dim' && f.mode !== 'mark' && !(f.mode === 'kids' && passed.has(f)) && !(f === focusFilter && inFocus));
    const expanded = !n.collapsed || forced;
    let hidden = 0;
    if (!expanded) walk(n, () => { hidden++; }), hidden--;
    const view = { node: n, depth, match, removed, splice: failOnly && depth > 0 && !removed, sub, bfilter: bf, dim, hit, hitColor, children: expanded ? kids : [], folded: expanded ? null : kids, hasKids: n.children.length > 0, collapsed: !expanded, hidden }; // folded: children hidden by collapsing. Matches in them count when stepping with F3
    if (focused) focusedRoot = view;
    return view;
  };
  const wholeTree = rec(S.doc.root, 0, [g, focusFilter, scopeFilter].filter(Boolean), undefined, !onlyBranch, false);
  const root = focusedRoot || wholeTree;
  // Recalculate the displayed depth, since some nodes moved up
  (function fix(v, d) { v.depth = d; for (const c of v.children) fix(c, d + 1); })(root, 0);
  const branches = Object.keys(S.ui.branchFilters || {}).filter((id) => S.index.has(id) && branchFilterOf(id)).length;
  root.stats = { matched, total, active: !!g || branches > 0 || !!sf || !!focus, branches, sel: !!sf, focus };
  return root;
}

/** IDs of the matching nodes and of all nodes below them. null without filters */
export function matchedBranches(filter = S.ui.filter) {
  const root = S.doc && filteredTree(filter), out = new Set();
  if (!root?.stats.active) return null;
  (function rec(v) { if (v.match) walk(v.node, (n) => { out.add(n.id); }); else (v.folded || v.children).forEach(rec); })(root);
  return out;
}
/**
 * If the current view lists something other than nodes (such as files), how it applies filters: { name, note, modes,
 * dates(), stats() } (filterTarget of registerView). null for ordinary views
 */
export const filterTarget = () => views.get(S.ui.view)?.filterTarget || null;
/** Filter counts { matched, total, active, … } for what the view lists */
export function filterStats() {
  const s = visibleTree()?.stats;
  return s && { ...s, ...filterTarget()?.stats() };
}

/** Flat list of matching nodes, for the table view. */
export function visibleList() {
  if (!S.doc) return [];
  const out = [];
  const g = mapFilter();
  const sf = selFilterOf();
  const focus = branchFocusId();
  const focusFilter = branchFocusFilter(focus);
  const onlyBranch = filterModeOf(focusFilter) === 'only' ? focus : null;
  (function rec(n, parent, depth, scope, inside, within) {
    const focused = n.id === onlyBranch;
    if (focused) { inside = true; parent = null; depth = 0; }
    if (sf && sf.ids.has(n.id)) { within = true; if (!scope.includes(sf.f)) scope = [...scope, sf.f]; }
    const j = judge(n, scope, undefined, within);
    if (inside && (focused || j.match || (!j.dim && !j.failHide))) out.push({ node: n, parent, depth, match: j.match, hit: j.hit, hitColor: j.hitColor }); // Matches only, except in 'mark' and 'dim' modes
    const bf = branchFilterOf(n.id);
    const kidScope = bf ? [...scope, bf] : scope;
    for (const c of n.children) rec(c, n, depth + 1, kidScope, inside, within || !!bf);
  })(S.doc.root, null, 0, [g, focusFilter, withinFilter(sf)].filter(Boolean), !onlyBranch, false);
  const cmp = comparator(S.ui.sort, S.sys, S.locale);
  if (cmp) out.sort((x, y) => cmp(x.node, y.node));
  return out;
}

/**
 * Matching nodes in the order shown on the screen (F3 and Shift+F3 step through them).
 * Returns { active: whether a filter is active, ids: matching nodes, all: order of all nodes (to find the next match
 * from
 * a selected node that does not match), folded: Map<ID, { nodes: nodes to open, groups: groups to open }> (matches in
 * collapsed branches) }.
 * Maps and outlines use tree order (group order while arranging), and tables use row order.
 *
 */
export function matchOrder() {
  const out = { active: false, ids: [], all: [], folded: new Map() };
  if (!S.doc) return out;
  if (S.ui.view === 'table' && !structOn()) {
    const list = visibleList();
    out.active = !!visibleTree()?.stats.active;
    for (const x of list) { out.all.push(x.node.id); if (x.match) out.ids.push(x.node.id); }
    return out;
  }
  const root = visibleTree();
  out.active = !!root?.stats.active;
  if (!out.active) return out;
  const struct = structOn(), hits = struct ? new Set(visibleList().filter((x) => x.match).map((x) => x.node.id)) : null;
  (function rec(v, nodes, groups) {
    const id = v.node.id, real = !v.group && S.index.has(id);
    if (real) {
      out.all.push(id);
      if (struct ? hits.has(id) : v.match) { out.ids.push(id); if (nodes.length || groups.length) out.folded.set(id, { nodes, groups }); }
    }
    for (const c of v.children) rec(c, nodes, groups);
    if (v.folded) {
      const open = struct ? [nodes, [...groups, id]] : [[...nodes, id], groups];
      for (const c of v.folded) rec(c, ...open);
    }
  })(root, [], []);
  return out;
}

// ---------- Arrange (levels of the sort order; shared/struct.js) ----------
/** Whether nodes are arranged into groups by the chosen elements and scales */
export const structOn = () => structLevels(S.ui.sort).length > 0;
/** Change the sort order and keep the arrangement */
export function setSort(by, dir = 'asc') {
  const { by: _b, dir: _d, ...rest } = S.ui.sort || {};
  const next = { ...rest, ...(by ? { by, dir } : {}) };
  setUI({ sort: Object.keys(next).length ? next : null }, { type: 'sort', by, dir });
}
/** Collapsing while arranged, on this screen only (map data does not change). ids: group and node IDs */
export function setStructClosed(ids, closed) {
  const all = new Set(S.ui.structClosed || []);
  for (const id of ids) if (closed) all.add(id); else all.delete(id);
  setUI({ structClosed: [...all] });
}
let structCtxCache = null;
/** Input for arranging, reused while the map, system tags, and calculated values stay the same */
export function structCtx() {
  const calc = calcMap();
  if (structCtxCache?.doc === S.doc && structCtxCache.sysMap === S.sys && structCtxCache.calc === calc) return structCtxCache;
  const attrs = new Map(), order = new Map(), all = [];
  for (const [id, { node }] of S.index) { order.set(id, all.length); all.push(node); }
  const attrsOf = (n) => { if (!attrs.has(n.id)) attrs.set(n.id, { ...nodeAttrs(n), ...(S.sys?.get(n.id)?.[CALC] || {}) }); return attrs.get(n.id); }; // Group formulas by the same values that filters compare
  return (structCtxCache = { doc: S.doc, sysMap: S.sys, calc, all, attrsOf, textOf: (id) => S.index.get(id)?.node.text || '', orderOf: (id) => order.get(id) ?? null, parentOf: (id) => S.index.get(id)?.parent?.id || null, tagName: (key) => systemLabel(key), valueName: systemValue });
}
/** The arranged tree. The center is the origin if set, then the focused branch, then the root of the map */
function structView() {
  const items = visibleList(), sf = selFilterOf(), focus = branchFocusId();
  const center = S.index.get(S.ui.filter?.near?.id)?.node || S.index.get(focus)?.node || S.doc.root;
  const root = { node: center, depth: 0, match: true, dim: false, hit: false, hitColor: null, bfilter: null, hasKids: true, collapsed: false, hidden: 0 };
  root.children = structTree(items.filter((x) => x.node.id !== center.id), S.ui.sort, { ...structCtx(), closed: new Set(S.ui.structClosed || []) });
  (function fix(v, d) { v.depth = d; for (const c of v.children) fix(c, d + 1); })(root, 0);
  const matched = items.filter((x) => x.match).length, total = S.index.size;
  root.sub = { matched, total };
  const branches = Object.keys(S.ui.branchFilters || {}).filter((id) => S.index.has(id) && branchFilterOf(id)).length;
  root.stats = { matched, total, active: !isEmptyFilter(S.ui.filter) || branches > 0 || !!sf || !!focus, branches, sel: !!sf, focus };
  return root;
}

// ---------- Filter names, recent filters, and branch filters ----------
const OPS = { eq: '＝', ne: '≠', gt: '＞', gte: '≧', lt: '＜', lte: '≦', contains: '∋' };
/** Name a number of minutes, such as "15 min", "3 h", or "1 h 30 min". */
export const minutesText = (n) => {
  const hours = Math.floor(n / 60), rest = n % 60;
  if (!hours) return localized('{count} min', { count: n });
  return rest ? localized('{hours} h {minutes} min', { hours, minutes: rest }) : localized('{count} h', { count: hours });
};
/** Name a period (days, '15m', or '3h'). around: centered on the origin or time, or up to the chosen time. */
export const spanText = (d, around) => {
  const minutes = spanMinutes(d);
  if (minutes === 0) return around ? localized('That minute only') : localized('This minute only');
  if (minutes === null && d < 1) return around ? localized('That day only') : localized('Today only');
  const span = minutes === null ? tn('{count} days', d) : minutesText(minutes);
  return around ? localized('Within {span}', { span }) : localized('Last {span}', { span });
};
/**
 * Active conditions, one by one: [{ text, head (name shown in front in lists), drop (values to merge into the filter to
 * remove the condition), chip (a tag or value condition, which follows the "all" or "any" setting) }].
 * Used by the list at the top of the Filter tab (× removes one) and filterLabel.
 */
export function filterConds(f) {
  if (!f) return [];
  const out = [], add = (text, drop, more) => out.push({ text, drop, ...more });
  const nodeName = (id) => oneLine(S.index?.get(id)?.node.text || '', 12), at = (s) => s.replace(/-/g, '/').replace('T', ' ');
  if (f.text) add(localized('“{value}”', { value: f.text }), { text: null }, { head: localized('Text') });
  for (const key of f.tags || []) add(localized('Tag: {name}', { name: systemLabel(key, { full: true }) }), { tags: f.tags.filter((x) => x !== key) }, { chip: true });
  const vals = [...(f.attrs || []), ...(f.custom || [])].filter((c) => c?.key);
  for (const c of vals) add(`${systemLabel(c.key, { full: true })}${c.op === 'exists' ? ' ' + localized('Exists') : (OPS[c.op || 'eq'] || c.op) + condValueText(c)}`, { custom: null, attrs: vals.filter((x) => x !== c) }, { chip: true });
  for (const [k, vs] of Object.entries(f.facets || {})) if (vs?.length) add(`${systemLabel(k)}: ${vs.map((v) => facetLabel(S.locale, k, v)).join(' / ')}`, { facets: Object.fromEntries(Object.entries(f.facets).filter(([x]) => x !== k)) });
  if (f.icons?.length) add(f.icons.join(''), { icons: null });
  for (const by of Object.keys(DATE_BYS)) {
    const from = f[by + 'After'], to = f[by + 'Before'];
    if (from || to) add(localized('{basis} {start}–{end}', { basis: DATE_BYS[by], start: (from || '').replace('T', ' '), end: (to || '').replace('T', ' ') }), { [by + 'After']: null, [by + 'Before']: null }, { head: localized('When') });
  }
  if (f.updatedBy) add(localized('Updated by: {name}', { name: actorLabel(f.updatedBy) }), { updatedBy: null });
  if (f.createdBy) add(localized('Created by: {name}', { name: actorLabel(f.createdBy) }), { createdBy: null });
  const gs = filterGroups(f);
  if (gs.length) add(localized('Groups: {name}', { name: gs.map((id) => (S.doc?.groups || []).find((x) => x.id === id || x.name === id)?.name || id).join(' / ') }), { groups: null, groupId: null });
  if (f.hasNote) add(localized('Has a note'), { hasNote: null });
  if (f.near?.id) {
    const range = nearRoot(f.near, S.sys), origin = nodeName(f.near.id) || localized('(deleted node)');
    add(range ? localized('From “{origin}” in the branch “{branch}”', { origin, branch: nodeName(range) }) : localized('From “{origin}” in the whole map', { origin }), { near: null });
  }
  if (!hasDateRange(f) && (f.when || f.span)) {
    const near = !!f.near?.id, basis = DATE_BYS[dateBasis(f)];
    const text = f.when ? localized('{basis}: around {time} ({span})', { basis, time: at(f.when), span: spanText(f.span || WHEN_SPAN, true) })
      : f.asOf && !near ? localized('{basis}: {span} (until {time})', { basis, span: spanText(f.span, near), time: at(f.asOf) })
        : localized('{basis}: {span}', { basis, span: spanText(f.span, near) });
    add(text, { when: null, span: null, asOf: null }, { head: localized('When') });
  }
  if (f.limit) add(localized('Top {count}', { count: f.limit }), { limit: null });
  if (f.deep) add(f.deep === 'only' ? localized('Deep layer only') : localized('Surface and deep layers'), { deep: null });
  if (f.weightMin !== undefined || f.weightMax !== undefined) add(localized('Weight {min}–{max}', { min: f.weightMin ?? '', max: f.weightMax ?? '' }), { weightMin: null, weightMax: null });
  return out;
}
/** Describe the filter conditions briefly, for lists and the ▽ button. */
export function filterLabel(f) {
  if (isEmptyFilter(f)) return localized('None');
  const conds = filterConds(f), chips = conds.filter((c) => c.chip), p = [];
  for (const c of conds) if (!c.chip) p.push(c.text); else if (c === chips[0]) p.push(chips.map((x) => x.text).join(condModeOf(f) === 'any' ? localized(' or ') : localized(' and ')));
  const ml = ['only', 'kids', 'dim', 'mark'].includes(f.mode) ? filterModeLabels[f.mode] : '';
  return (p.join(' · ') || localized('Filter active')) + ml + (hlOf(f) ? localized(' · Highlighted') : '');
}
/** Group IDs in the filter, from groups and the earlier groupId. */
export const filterGroups = (f) => [...new Set([...(f?.groups || []), ...(f?.groupId ? [f.groupId] : [])])];
/** Add or remove one group in the map filter (buttons on the groups tab). */
export function toggleGroupFilter(id, on) {
  const f = { ...(S.ui.filter || {}) };
  const cur = filterGroups(f);
  delete f.groupId;
  const next = on === undefined ? (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]) : on ? [...new Set([...cur, id])] : cur.filter((x) => x !== id);
  if (next.length) f.groups = next; else delete f.groups;
  const nf = settleFilter(f);
  setUI({ filter: nf }, { type: 'filter', filter: nf });
  if (nf) rememberFilter(nf);
}
/** Add or remove one tag in the map filter (clicking a name in the metadata panel). Returns true if added. */
export function toggleTagFilter(key) {
  const f = fixCondMode({ ...(S.ui.filter || {}) });
  const cur = f.tags || [];
  const on = !cur.includes(key);
  const next = on ? [...cur, key] : cur.filter((x) => x !== key);
  if (next.length) f.tags = next; else delete f.tags;
  const nf = settleFilter(f);
  setUI({ filter: nf }, { type: 'filter', filter: nf });
  if (nf) rememberFilter(nf);
  return on;
}
/**
 * Value used to filter by a system tag. For an array, the first one: the narrowest period, or the parent's text for
 * the family tag.
 */
export const sysPick = (v) => (Array.isArray(v) ? v[0] : v);
/**
 * Value used when a system tag name is clicked, or null if it cannot filter.
 * Children: the node's own text, which matches its children (null without children). Siblings: the parent's text.
 * Others: the value on the chip.
 */
export function sysFilterValue(node, key, raw) {
  if (key === SYSTEM_TAG.children) return node?.children?.length ? sysNodeName(node) : null;
  if (key === BRANCH_KEY) return node ? node.id : null; // Branch: this node and its descendants, by ID
  if (key === SYSTEM_TAG.siblings) return raw === undefined ? null : S.sys?.get(node.id)?.[SYSTEM_TAG.parent] ?? null; // Siblings: children of the parent
  return raw === undefined ? null : sysPick(raw);
}
/** Displayed value of a condition. A branch shows the node's text instead of its ID. */
export function condValueText(c) {
  if (c?.key === BRANCH_KEY && S.index?.has(String(c.value))) return oneLine(S.index.get(String(c.value)).node.text, 24);
  return systemValue(c?.key, c?.value ?? '');
}
/** Describes the filter set by clicking a system tag name, for the notification. */
export function sysFilterWhat(key, v) {
  if (key === SYSTEM_TAG.children) return localized('Children of {name}', { name: v });
  if (key === SYSTEM_TAG.siblings) return localized('Siblings under {name}', { name: v });
  if (key === BRANCH_KEY) return localized('{name} and its descendants', { name: condValueText({ key, value: v }) });
  return localized('Nodes with {key}: {value}', { key: systemLabel(key), value: systemValue(key, v) });
}
/** Add or remove one value condition, such as a system tag, and keep the others. Returns true if added. */
export function toggleValueFilter(key, value) {
  const f = fixCondMode({ ...(S.ui.filter || {}) });
  const same = (c) => c && c.key === key && (c.op || 'eq') === 'eq' && String(c.value) === String(value);
  const cur = [...(f.attrs || []), ...(f.custom || [])];
  const on = !cur.some(same);
  delete f.custom;
  const next = on ? [...cur, { key, op: 'eq', value: String(value) }] : cur.filter((c) => !same(c));
  if (next.length) f.attrs = next; else delete f.attrs;
  const nf = settleFilter(f);
  setUI({ filter: nf }, { type: 'filter', filter: nf });
  if (nf) rememberFilter(nf);
  return on;
}
export const valueFiltered = (key, value) => [...(S.ui.filter?.attrs || []), ...(S.ui.filter?.custom || [])].some((c) => c && c.key === key && (c.op || 'eq') === 'eq' && String(c.value) === String(value));
/** Number of tag and value conditions, which the all/any switch combines. */
export const chipCondCount = (f) => (f?.tags?.length || 0) + [...(f?.attrs || []), ...(f?.custom || [])].filter((c) => c?.key).length;
/** For a filter without a stored combination, store the one that currently applies, or all if it has no conditions yet. */
export function fixCondMode(f) {
  if (!f.condMode) { f.condMode = chipCondCount(f) ? condModeOf(f) : 'all'; delete f.tagMode; }
  return f;
}
/**
 * Combination of conditions: 'all' or 'any'. Earlier filters without one use all if they have value conditions,
 * otherwise tagMode.
 */
export const condModeOf = (f) => f?.condMode || ([...(f?.attrs || []), ...(f?.custom || [])].some((c) => c?.key) ? 'all' : f?.tagMode === 'all' ? 'all' : 'any');
export function setCondMode(mode) {
  const f = { ...(S.ui.filter || {}), condMode: mode === 'any' ? 'any' : 'all' };
  delete f.tagMode;
  const nf = settleFilter(f);
  setUI({ filter: nf }, { type: 'filter', filter: nf });
  if (nf) rememberFilter(nf);
}
/** All/any buttons, shared by the node panel and the filter tab. */
export function condModeSwitch(f = S.ui.filter) {
  const m = condModeOf(f), off = chipCondCount(f) < 2; // Disabled with fewer than two conditions, but always shown so that the layout does not shift
  return h('span', { class: 'seg cond-mode' + (off ? ' off' : ''), title: off ? localized('Available with two or more conditions') : localized('Combine tag and value conditions') },
    h('button', { class: 'mini' + (!off && m === 'all' ? ' on' : ''), disabled: off, title: localized('Show nodes that match all selected conditions (AND)'), onclick: () => setCondMode('all') }, localized('All (AND)')),
    h('button', { class: 'mini' + (!off && m === 'any' ? ' on' : ''), disabled: off, title: localized('Show nodes that match any selected condition (OR)'), onclick: () => setCondMode('any') }, localized('Any (OR)')));
}
/** Whether the map filter contains the tag or group. */
export const tagFiltered = (key) => (S.ui.filter?.tags || []).includes(key);
export const groupFiltered = (id) => filterGroups(S.ui.filter).includes(id);
/** Remove only the group conditions from the map filter. */
export function clearGroupFilter() {
  const f = { ...(S.ui.filter || {}) };
  delete f.groups; delete f.groupId;
  const nf = settleFilter(f);
  setUI({ filter: nf }, { type: 'filter', filter: nf });
}
/** Display, highlight, and combination settings, kept when the filter is cleared or replaced. */
export function filterSettings(f = S.ui.filter) {
  const out = {};
  for (const k of ['mode', 'condMode', 'hl', 'hlColor']) if (f?.[k] !== undefined) out[k] = f[k];
  return out;
}
/** Replace only the conditions and keep the settings, for example when using a recent filter. */
export function applyFilterConds(x) {
  const nf = settleFilter({ ...(x || {}), ...filterSettings() });
  setUI({ filter: nf }, { type: 'filter', filter: nf });
}
/** Clear all filters of the map and its branches, keeping the display and highlight settings. */
export function clearAllFilters() { const nf = settleFilter(filterSettings()); setUI({ filter: nf, branchFilters: {}, branchFocus: null, selFilter: null }, { type: 'filter', filter: null }); }

/** Remember a used filter in the recent filters: newest first, no duplicates, up to 8. */
export function rememberFilter(f) {
  if (isEmptyFilter(f)) return;
  const key = JSON.stringify(f);
  const list = [f, ...(S.ui.recentFilters || []).filter((x) => JSON.stringify(x) !== key)].slice(0, 8);
  setUI({ recentFilters: list });
}
/** Set a branch filter. null or empty conditions remove it. */
export function setBranchFilter(id, f) {
  const all = { ...(S.ui.branchFilters || {}) };
  for (const k of Object.keys(all)) if (isEmptyFilter(all[k])) delete all[k];
  if (f) { f = { ...f }; for (const [k, v] of Object.entries(f)) if (v === '' || v === null || v === undefined || v === false || (Array.isArray(v) && !v.length)) delete f[k]; }
  if (isEmptyFilter(f)) delete all[id]; else all[id] = f;
  const node = S.index.get(id)?.node;
  setUI({ branchFilters: all }, { type: 'branch_filter', id, text: oneLine(node?.text, 40), filter: all[id] || null });
}
/**
 * Set the selection filter. ids are the nodes covered. Without conditions only the nodes are kept, and without ids it
 * is removed.
 */
export function setSelFilter(f, ids = selFilterIds()) {
  if (f) { f = { ...f }; delete f.ids; for (const [k, v] of Object.entries(f)) if (v === '' || v === null || v === undefined || v === false || (Array.isArray(v) && !v.length)) delete f[k]; }
  const empty = isEmptyFilter(f);
  const next = empty ? (ids.length ? { ids } : null) : { ...f, ids };
  setUI({ selFilter: next }, { type: 'sel_filter', count: ids.length, filter: empty ? null : f });
}

// ---------- Comments to AI (unsent drafts) ----------
/** Display settings of the map (ui.display), such as shortening of long text, node width, and size of full text. */
// tags, notes, links: whether nodes show tag chips (including icon tags), notes (📝 and pinned notes), and links
// (🔗); toolbar toggles.
// btnAll: whether to show buttons above a node on selection and hover at all. btnTag, btnCheck (Ask AI to check),
// btnChild, btnSibling: each of them. Plugin buttons use their own keys (nodeButtonKey), such as btnComment and btnMemory.
// tableNodeWidth: width of the node column in the table (px, 0 = automatic; drag the right end of the heading).
// tableHidden: IDs of hidden table columns ('text' 'parent' 'attr:<name>' 'updatedAt' 'updatedBy' 'createdAt'
// 'children').
// bgColor, dotColor, dots: background and dot colors (empty = theme color), and whether to show the dots.
// theme: light, dark, sepia, blue, green, or auto (follows the computer's setting).
// imgWidth, imgHeight: maximum size of pinned images (px). imgHover: show a small preview when hovering over 🖼 (off
// by default).
// gapX, gapY: space between parent and child, and between siblings (px). gapFamily: extra space before and after
// siblings with visible children, so that nodes with different parents stand apart (px). All are passed to
// run(root, { gapX, gapY, gapFamily }) of the layout.
// family, familyTint: frame the parent and shade the siblings of the selected node, and strength of the shading (%).
// awayOpacity: strength of nodes outside focus (%), used while ui.focusDim is 'family' or 'branch' (Filter tab).
export const DISPLAY_DEFAULTS = { editFontSize: 13, editMaxWidth: 900, clampLines: 3, nodeWidth: 300, expandWidth: 520, expandHeight: 360, gapX: 64, gapY: 12, gapFamily: 14, family: true, familyTint: 12, awayOpacity: 30, tags: true, notes: true, notesAll: false, autoPinNote: true, links: true, btnAll: true, btnTag: true, btnComment: true, btnCheck: true, btnChild: true, btnSibling: true, tableNodeWidth: 0, tableHidden: [], bgColor: '', dotColor: '', dots: true, theme: 'light', grayText: true, textColors: {}, edgeOpacity: 85, borderOpacity: 100, barOpacity: 100, nodeBgOpacity: 100, nodeTint: 0, d1Tint: 14, rootTint: 100, selColor: '', selOpacity: 45, selWidth: 3, imgWidth: 240, imgHeight: 240, imgHover: false };
export const THEMES = ['light', 'dark', 'sepia', 'blue', 'green', 'auto'];
/** Current theme. auto follows the light or dark setting of the computer. */
export function currentTheme() {
  const t = displaySettings().theme;
  if (t === 'auto') return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  return THEMES.includes(t) ? t : 'light';
}
export const displaySettings = () => ({ ...DISPLAY_DEFAULTS, ...(S.ui?.display || {}) });

/** First preset [type, text] of most kinds, and the request sent by "Ask AI to check" (askAICheck in app/actions.js). */
export const CHECK_PRESET = ['check', localized('Check this')];
const CHECK_CONTENT_PRESET = ['check', localized('Check this content')];
// Default presets [type, text]. On the screen and when saved, each is one line that starts with its type mark (INTENT
// in shared/reserved.js). Without a mark, the AI decides.
// Include only requests that are useful for an AI. Leave out what users can do in one step (delete, set importance)
// and what needs no action.
// The order gives Alt+1 to Alt+0, and later ones have no key. ui: screen items (comment mode). value: a tag value in
// the long text window.
const DEFAULT_PRESETS = {
  node: [
    CHECK_PRESET,
    ['ask', localized('❓ Explain what this means')],
    ['edit', localized('🔍 Add details as child nodes')],
    ['edit', localized('📝 Add a concrete example')],
    ['edit', localized('🧩 Look for and add missing items')],
    ['edit', localized('✏️ Rephrase this')],
    ['edit', localized('🗂 Reorganize the child nodes')],
    ['edit', localized('➡️ Add suggested next steps as child nodes')],
    ['check', localized('⚠️ Check this against the references and facts')],
    ['edit', localized('🔗 Find related nodes and connect them')],
    ['edit', localized('🏷 Apply relevant existing tags')],
    ['edit', localized('🔀 Split this node')],
  ],
  group: [
    CHECK_PRESET,
    ['ask', localized('❓ Explain this group')],
    ['ask', localized('🔍 Summarize the group')],
    ['edit', localized('✏️ Rename the group')],
    ['edit', localized('➕ Add relevant nodes to this group')],
    ['edit', localized('➖ Remove unrelated nodes from this group')],
    ['edit', localized('🔀 Split this group')],
    ['edit', localized('🔗 Organize its relationships to other groups')],
    ['check', localized('⚠️ Check how the nodes are grouped')],
  ],
  attr: [
    CHECK_PRESET,
    ['ask', localized('❓ Explain this tag')],
    ['ask', localized('🔍 Summarize the tagged nodes')],
    ['edit', localized('➕ Apply this tag to relevant nodes')],
    ['edit', localized('➖ Remove this tag from unrelated nodes')],
    ['edit', localized('✏️ Rename this tag')],
    ['edit', localized('🌳 Organize the tags into a hierarchy')],
    ['edit', localized('🧹 Consolidate similar tags')],
    ['check', localized('⚠️ Check how this tag is applied')],
  ],
  ref: [
    CHECK_PRESET,
    ['ask', localized('💬 Briefly explain this reference')],
    ['edit', localized('🌿 Read it and create a branch in a suitable part of the map')],
    ['edit', localized('🗺 Summarize it in a new map and link the same reference')],
    ['check', localized('🔍 Find differences between the map and the reference')],
    ['edit', localized('↩ Update the reference from the map after confirming the approach with me')],
    ['edit', localized('✏️ Fix typos and wording')],
    ['edit', localized('🧰 Follow the steps in this skill')],
  ],
  ui: [
    CHECK_PRESET,
    ['ask', localized('❓ Explain what this control does')],
    ['ask', localized('💡 Explain when to use this control')],
    ['edit', localized('🎚 Set a value that suits this map')],
    ['check', localized('⚠️ Check whether the current settings are suitable')],
    ['edit', localized('🛠 Fix this screen or feature')],
  ],
  value: [
    CHECK_CONTENT_PRESET,
    ['ask', localized('Explain this content')],
    ['edit', localized('Draft or rewrite text using this content')],
    ['edit', localized('Improve and organize this content')],
    ['edit', localized('Convert this content to Mermaid source')],
  ],
};
// Earlier saved presets have no mark. If the text equals a default preset, use its type.
const DEFAULT_INTENT_OF = new Map(Object.values(DEFAULT_PRESETS).flat().flatMap(([intent, text]) => ['ja', 'en'].map((locale) => [text.in(locale), intent])));
// Older unmarked check presets included an eye icon in the saved text.
for (const [intent, text] of [CHECK_PRESET, CHECK_CONTENT_PRESET]) {
  for (const locale of ['ja', 'en']) DEFAULT_INTENT_OF.set('👀 ' + text.in(locale), intent);
}
/** One preset line to { text for the button and comment, intent }. */
export const presetOf = (line) => { const p = parseIntent(line); return p.intent ? p : { text: p.text, intent: DEFAULT_INTENT_OF.get(p.text) || '' }; };
/** Presets of one kind (node, group, attr, or ref), saved per map, or the defaults. */
export const commentPresets = (kind = 'node') => {
  const st = S.doc?.settings || {};
  const own = kind === 'node' ? st.commentPresets : st.commentPresetsFor?.[kind];
  return own?.length ? own : defaultPresets(kind);
};
export const defaultPresets = (kind = 'node') => (DEFAULT_PRESETS[kind] || []).map(([intent, text]) => withIntent(text.in(S.locale), intent, S.locale));
/** Nodes with comments, in map order [{node, parent, depth}]. */
export function commentedNodes() {
  const out = [];
  if (S.base) walk(S.base.root, (n, parent, depth) => { if (n.comments?.length) out.push({ node: n, parent, depth }); });
  return out;
}
/** All targets with comments: nodes, groups, tags, and references [{kind, id, name, comments, obj}]. */
export const commentedAll = () => commentedTargets(S.base);
/** Comments of one target, or an empty array. */
export const commentsOf = (kind, id) => (S.doc ? commentTarget(S.doc, kind, id)?.get() || [] : []);
export const commentCount = () => commentedAll().reduce((s, x) => s + x.comments.length, 0);

// ---------- Notifications ----------
/** Copy text to the clipboard and notify the user. Falls back to the older copy method where needed. */
export async function copyText(text, what = '') {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.append(ta); ta.select();
    const ok = document.execCommand('copy'); ta.remove();
    if (!ok) { notify(localized('Could not copy'), 'error'); return false; }
  }
  notify(localized('Copied {name}', { name: what || text.slice(0, 60) }));
  return true;
}
/**
 * Notification that stays, in the usual style at the bottom of the screen. One per id, removed with clearSticky(id).
 * For lasting states such as a lost connection. Unlike a bar at the top, it does not shift the screen.
 */
export function notifySticky(id, message, level = 'warn') {
  const box = document.getElementById('toasts');
  if (!box) return;
  let el = box.querySelector(`.toast[data-sticky="${id}"]`);
  if (!el) { el = document.createElement('div'); el.dataset.sticky = id; box.appendChild(el); }
  el.className = 'toast sticky ' + level;
  setText(el, message, 'message');
}
export function clearSticky(id) { document.getElementById('toasts')?.querySelector(`.toast[data-sticky="${id}"]`)?.remove(); }

/** action: { label, run } adds a button. With key, a new notice replaces the earlier one with the same key. */
export function notify(message, level = 'info', { key, label, run } = {}) {
  const box = document.getElementById('toasts');
  if (!box) return;
  const el = document.createElement('div');
  el.className = 'toast ' + level;
  setText(el, message, 'message');
  if (key) { box.querySelector(`.toast[data-key="${CSS.escape(key)}"]`)?.remove(); el.dataset.key = key; }
  if (run) { el.classList.add('sticky'); el.append(h('button', { class: 'toast-btn', onclick: () => { el.remove(); run(); } }, label)); }
  box.appendChild(el);
  setTimeout(() => el.remove(), level === 'error' || run ? 8000 : 4000);
}

// ---------- Utilities ----------
const ATTR_ROLES = new Map([['title', 'tooltip'], ['placeholder', 'placeholder']]); // Where translated text appears (shared/locales/table.json "when")
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') { for (const [p, x] of Object.entries(v)) { if (p.startsWith('--')) el.style.setProperty(p, x); else el.style[p] = x; } } // Variables such as --c need setProperty
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value' || k === 'checked' || k === 'selected' || k === 'disabled') el[k] = v;
    else setAttr(el, k, v === true ? '' : v, ATTR_ROLES.get(k));
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof DisplayText ? textNode(c, tag === 'button' ? 'button' : 'label') : c);
  return el;
}
export const PALETTE = ['#2563eb', '#059669', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#be185d', '#4d7c0f'];
/** Colors for values without a defined color. Common status names get fitting colors. */
/**
 * Color of a tag value: defined color, then common status color, then a color by order. FACET_NONE is light gray.
 * Shared by the table and branch analysis.
 */
export function valueColor(key, v, i = 0) {
  if (v === FACET_NONE) return '#d5dbe3';
  if (v === FACET_FLAG) return S.doc.schema.attrs[key]?.color || '#7c3aed';
  return S.doc.schema.attrs[key]?.optionColors?.[v] || STATUS_COLORS[v] || PALETTE[i % PALETTE.length];
}
/** Selected nodes that are not below another selected node, in map order. */
let posCache = { doc: null, pos: null }; // Node order, rebuilt when the document changes
export function selTops(nodes) {
  const ids = new Set(nodes.map((n) => n.id));
  const under = (id) => { for (let p = S.index.get(id)?.parent; p; p = S.index.get(p.id)?.parent) if (ids.has(p.id)) return true; return false; };
  if (posCache.doc !== S.doc) { let i = 0; posCache = { doc: S.doc, pos: new Map([...S.index.keys()].map((k) => [k, i++])) }; }
  const pos = posCache.pos;
  return nodes.filter((n) => !under(n.id)).sort((a, b) => pos.get(a.id) - pos.get(b.id));
}
/**
 * Number of a main branch (a direct child of the root), used for branch colors. Inserting deep branches does not change
 * the numbers of other branches. -1 for other nodes
 */
export function topIndex(node) {
  const i = S.base.root.children.findIndex((c) => c.id === node.id);
  return i >= 0 || !S.doc.root.children.includes(node) ? i : node[DEEP]?.index ?? -1;
}
/**
 * Branch color of a node, as in the map, for the color bar in the table and outline.
 * Uses the nearest colored node among itself and its ancestors, so colors pass down to descendants.
 * If none has a color, uses the color of its main branch below the root.
 */
export function branchColor(n) {
  if (n === S.doc.root) return 'var(--line-strong)';
  let cur = n;
  for (;;) {
    if (cur.style?.color) return cur.style.color;
    const p = S.index.get(cur.id)?.parent;
    if (!p || p === S.doc.root) break;
    cur = p;
  }
  const i = topIndex(cur);
  return i < 0 ? 'var(--line-strong)' : PALETTE[i % PALETTE.length];
}
/** Color of tags without a defined color, shared by chips and list dots. Also the default group color. */
export const TAG_COLOR = '#6366f1';
export const GROUP_COLOR = '#f59e0b';
export const tagColor = (key) => S.doc?.schema?.attrs?.[key]?.color || TAG_COLOR;
/** Color defined for a value of a select tag, or null. */
export function optionColor(key, value) {
  const def = S.doc?.schema?.attrs?.[key];
  if (def?.type !== 'select' || !def.optionColors || value === true || value == null) return null;
  return def.optionColors[String(value)] || null;
}
export const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString(S.locale === 'ja' ? 'ja-JP' : 'en-US', { dateStyle: 'short', timeStyle: 'short' }) : '');
export const actorLabel = (actor) => ['user', 'external', 'system'].includes(actor) ? actorLabels[actor] : actorName(actor);
/**
 * Statistics of the whole map, collected in one pass and reused until the map or system tags change.
 * keys: ordinary tag to number of nodes.
 * values: tag (including system tags) to Map(value text to count). Tags without a value are not counted.
 * decide: how chips are decided { total, shown, byReason: Map(reason to count), perKey: Map(tag to Map(reason to {n,
 * shown})) }.
 * A reason is a rule ID, 'tag-hide' (always hidden), 'tag-show' (always shown), or 'fallback' (no rule matched).
 * Used by the display rules window, tag definitions, value suggestions, and tag lists.
 */
let statsCache = null;
// Contribution of each node to the statistics, reused while its contents, system tags, calculated values, tag
// definitions, and display rules are unchanged.
// Only changed nodes are recalculated before adding up, which keeps the overview in the right panel fast on large
// maps.
let contribCache = { gkey: null, map: new Map() };
function nodeContrib(node, calc) {
  const sig = S.nodeSigs?.get(node.id), sys = S.sys?.get(node.id), cv = calc.get(node.id), cstr = cv ? JSON.stringify(cv) : '';
  const c = contribCache.map.get(node.id);
  if (c && sig !== undefined && c.sig === sig && c.sys === sys && c.cstr === cstr) return c;
  const own = Object.keys(node.meta.attrs), vals = [], dec = [];
  const ctx = nodeCtx(node.id);
  for (const [k, v] of Object.entries(nodeAttrs(node))) {
    if (v !== true) for (const x of Array.isArray(v) ? v : [v]) vals.push(k, String(x));
    const d = attrDecision(S.doc, k, v, ctx);
    dec.push(k, d.by === 'tag-hide' || d.by === 'tag-show' ? d.by : d.rule ? d.rule.id : 'fallback', d.display ? 1 : 0);
  }
  const out = { sig, sys, cstr, own, vals, dec };
  contribCache.map.set(node.id, out);
  return out;
}
export function docStats() {
  if (statsCache && statsCache.doc === S.doc && statsCache.sys === S.sys && statsCache.calc === calcMap()) return statsCache;
  const keys = new Map(), values = new Map(), byReason = new Map(), perKey = new Map();
  const inc = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  let total = 0, shown = 0;
  // Recalculate everything when tag definitions or display rules change
  const gkey = JSON.stringify([S.doc?.schema, S.doc?.settings]);
  if (contribCache.gkey !== gkey) contribCache = { gkey, map: new Map() };
  const calc = calcMap(), seen = new Set();
  for (const { node } of S.index?.values() || []) {
    seen.add(node.id);
    const c = nodeContrib(node, calc);
    for (const k of c.own) inc(keys, k);
    for (let i = 0; i < c.vals.length; i += 2) { const k = c.vals[i]; if (!values.has(k)) values.set(k, new Map()); inc(values.get(k), c.vals[i + 1]); }
    for (let i = 0; i < c.dec.length; i += 3) {
      const k = c.dec[i], reason = c.dec[i + 1], disp = c.dec[i + 2];
      total++; shown += disp;
      inc(byReason, reason);
      if (!perKey.has(k)) perKey.set(k, new Map());
      const p = perKey.get(k).get(reason) || { n: 0, shown: 0 };
      p.n++; p.shown += disp;
      perKey.get(k).set(reason, p);
    }
  }
  for (const id of contribCache.map.keys()) if (!seen.has(id)) contribCache.map.delete(id); // Drop contributions of deleted nodes
  statsCache = { doc: S.doc, sys: S.sys, calc: calcMap(), keys, values, decide: { total, shown, byReason, perKey } };
  return statsCache;
}
/** Values used for the tag in this map, sorted by name. */
export const valuesOf = (key) => [...(docStats().values.get(key)?.keys() || [])].sort((a, b) => a.localeCompare(b, 'ja', { numeric: true }));
/**
 * Tag names [[name, count]], including defined but unused ones, without system tags. Sorted by name so that levels
 * stay together.
 */
export function allAttrKeys() {
  const t = new Map(Object.keys(S.doc?.schema?.attrs || {}).filter((k) => !isSystemKey(k)).map((k) => [k, 0]));
  for (const [k, n] of docStats().keys) t.set(k, n);
  return [...t.entries()].sort((a, b) => a[0].localeCompare(b[0], 'ja'));
}
/**
 * Chips shown on a node. The definition and display rules decide whether, how, and when (attrDecision in
 * shared/model.js).
 * Chips shown only on selection or hover are marked peek. The view hides them otherwise, and they do not count toward
 * max.
 */
/** Place of a node (level and branches), for place conditions in display rules. */
export function nodeCtx(id) {
  const info = S.index.get(id);
  return {
    depth: info?.depth,
    inBranch: (bid) => { for (let e = info; e; e = e.parent ? S.index.get(e.parent.id) : null) if (e.node.id === bid) return true; return false; },
  };
}
/**
 * How to show the chip, or null to hide it. Long text that a plugin defines (Markdown, HTML, diagram source) is drawn
 * in the node, so its chip has just the name, unless a display rule chooses the form.
 */
function chipForm(key, value, ctx) {
  const { display, by } = attrDecision(S.doc, key, value, ctx);
  return display?.as === 'both' && by !== 'rule' && longTextByPlugin(key) ? { ...display, as: 'name' } : display;
}
export function attrChips(node, max = 4) {
  if (displaySettings().tags === false) return []; // Turning tags off in the toolbar hides all chips
  const ctx = nodeCtx(node.id);
  const shown = [];
  for (const [k, v] of Object.entries(nodeAttrs(node))) { if (chipFilters.length && chipHidden(k)) continue; const d = chipForm(k, v, ctx); if (d) shown.push([k, v, d]); }
  // Icon tag (named with emoji): just the emoji, placed before the text by the view and not counted toward max
  const iconChip = ([k]) => h('span', { class: 'tag icon-tag', 'data-key': k, title: k + localized(' (icon tag)') }, systemLabel(k));
  const chip = ([k, v, d]) => {
    const calc = isCalcValue(node.id, k); // Calculated value, shown with a small Σ in front
    const bad = !calc && isLiveFormula(v) ? calcMap().errors?.get(node.id)?.[k] || localized('Cannot calculate without a referenced value') : null; // Without the formula plugin, a formula is plain text. Otherwise this one could not be calculated.
    const def = S.doc.schema.attrs[k], full = bad ? localized('⚠ Formula') : v === true ? '' : tagValueText(k, v);
    const val = typeof full === 'string' && full.includes('\n') ? full.split('\n')[0] + ' …' : full; // Long text with line breaks: only the first line
    const formula = isLiveFormula(node.meta.attrs[k]) ? node.meta.attrs[k] : null;
    const vc = optionColor(k, v); // Color of the select value, used only for the value part
    // Chips that show only a value or dot use the value color for the whole chip
    const color = vc && (d.as === 'value' || d.as === 'dot') ? vc : def?.color;
    const cls = 'tag' + (val ? ' valued' : '') + (isSystemKey(k) ? ' tag-sys' : '') + (d.as === 'dot' ? ' dot' : '') + (d.on !== 'always' ? ' peek peek-' + d.on : '');
    const name = tagText(k); // Put the label icon, if any, in front, such as "⭐ Important"
    const text = (...parts) => h('span', { class: 'tag-t' }, ...parts); // An element of its own, so that long text can end in "…"
    const body = d.as === 'dot' ? [] : d.as === 'name' || !val ? [text(name)] : d.as === 'value' ? [text(def?.icon ? def.icon + ' ' : null, calc ? h('i', { class: 'calc-mark' }, 'Σ') : null, val)] : [text(name), h('b', { class: vc ? 'vc' : null, style: vc ? { '--vc': vc } : null }, calc ? h('i', { class: 'calc-mark' }, 'Σ') : null, val)];
    return h('span', { class: cls + (calc ? ' calc' : ''), 'data-key': k, title: systemLabel(k, { full: true }) + (val ? ' = ' + val : '') + (calc ? localized('\nResult: {value1}', { value1: (formula) }) : '') + (bad ? localized('\nFormula: {value1}\n{value2}', { value1: (node.meta.attrs[k]), value2: (bad) }) : ''), style: color ? { '--tc': color } : null }, ...body);
  };
  const iconTags = shown.filter((x) => x[2].as === 'icon');
  const always = shown.filter((x) => x[2].as !== 'icon' && x[2].on === 'always'), peek = shown.filter((x) => x[2].as !== 'icon' && x[2].on !== 'always');
  const chips = [...iconTags.map(iconChip), ...always.slice(0, max).map(chip)];
  if (always.length > max) chips.push(h('span', { class: 'tag more', title: always.slice(max).map(([k]) => k).join(', ') }, '+' + (always.length - max)));
  return chips.concat(peek.map(chip));
}

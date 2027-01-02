// Runs plugins in the browser. A plugin is one folder, plugins/<name>/, with plugin.json and client.js.
// - For each plugin that is on in the open map, load client.js and call its default export with ctx, the plugin's own
// interface.
// - When the map changes or the plugin is turned off, stop it and clean up. Everything registered through ctx (views,
// buttons, decorations, events) is
// removed automatically. If client.js returned a function, it is also called, for example to remove elements the
// plugin added.
// - If a plugin keeps failing, stop it on this screen and tell the user, without affecting the app.
// - plugin_list and plugin_set on the server (server/core/plugins.js) hold the list and on/off state. plugin_report
// sends the status shown in map.plugins of get_state.
// See plugins/README.md for how to write a plugin.
import * as core from '/app/core.js';
import { withIcons } from '/app/icons.js';
import { S, on, call, act, setUI, h, notify, select, emit, reportError, registerLayout, registerView, registerCommand, registerInspectorSection, registerDecorator, registerFilterSection, registerBranchPanel, registerEmbed, registerChipFilter, registerLongTextRule, registerValueChoices, registerMenuItem, registerCompute, registerInputAssist, registerLeftTab, registerNodeButton, registerTargetAction, registerKeyBinding, registerBarItem, registerEditorAssist, registerService, pluginErrors } from '/app/core.js';
import { pasteToAgent, agentReady } from '/app/panels/terminal.js';
import * as actions from '/app/actions.js';
import { openDialog } from '/app/dialog.js';
import { confirmAction } from '/app/window.js';
import { wrapFree } from '/app/aimessage.js';
import { IS_VIEW } from '/app/subwindow.js';
import { textFor, registerTable, localizedError } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);
const permissionLabels = {
  'map-write': localized('automatic map edits'),
  network: localized('network access'),
  'file-write': localized('writing files'),
  exec: localized('running external programs'),
};

const STAMP = Date.now(); // Reload plugin files each time the page opens. Changed files reload the whole page.
const ERROR_LIMIT = 20;   // Stop a plugin on this screen after this many errors

/** Plugin list (result of plugin_list), active plugins, and plugins stopped on this screen. */
export const P = { list: [], active: new Map(), stopped: new Map() };
const errorCount = new Map(), lastError = new Map();
const settingsPanels = new Map(); // Plugin ID to { render({ settings, save, close, trackDraft }) returns an element }
const displayOptions = new Map(); // Plugin ID to { render() returns an element }: screen settings, such as check boxes, in the plugin row on the Display tab
const tableLoads = new Map();
const nameOf = (id) => P.list.find((m) => m.id === id)?.name ?? id;
const localeJoin = (values) => values.join(S.locale === 'ja' ? '、' : ', ');

/** Load an extension's translations (locales/table.json). Extensions without them show their own text. */
function loadTable({ id, hasTable }) {
  if (!hasTable) return;
  if (!tableLoads.has(id)) {
    tableLoads.set(id, fetch('/plugins/' + encodeURIComponent(id) + '/locales/table.json?v=' + STAMP)
      .then((response) => response.json()).then((rows) => registerTable(id, rows))
      .catch((err) => console.error('Extension translations:', id, err.message)));
  }
  return tableLoads.get(id);
}

// ---------- Error handling ----------
pluginErrors.report = (id, err) => {
  console.error(err);
  if (!id) return;
  const msg = err?.message || String(err);
  const n = (errorCount.get(id) || 0) + 1;
  errorCount.set(id, n); lastError.set(id, msg);
  if (n === 1) { reportError(localizedError(localized('Extension {value1}: {value2}', { value1: (id), value2: (msg) }))); queueReport(); }
  if (n === ERROR_LIMIT) {
    // Stop it later, not during drawing, for example while looping over decorations
    setTimeout(() => {
      P.stopped.set(id, msg);
      deactivate(id);
      notify(localized('Extension “{value1}” stopped in this window after repeated errors: {value2}. It reloads when you save a fix.', { value1: (nameOf(id)), value2: (msg) }), 'error');
      queueReport(); emit('plugins');
    }, 0);
  }
};
const guard = (id, fn) => (...args) => { try { return fn(...args); } catch (err) { pluginErrors.report(id, err); return undefined; } };

// ---------- ctx: the plugin's own interface ----------
function makeCtx(m) {
  const disposers = [];
  const own = (off) => { if (typeof off === 'function') disposers.push(off); return off; };
  const tag = (def) => ({ ...def, plugin: m.id });
  const ctx = {
    // Parts of the app, the same as the earlier api, including visibleTree, visibleList, and attrChips
    ...core, actions, S, call, act, setUI, h, notify, select,
    id: m.id, manifest: m, ...textFor(new URL('/plugins/' + m.id + '/' + m.client, location.href).href),
    /** Receive events such as 'doc', 'ui', 'events', 'registry', and 'plugins'. Removed automatically when off. */
    on: (ev, fn) => own(on(ev, guard(m.id, fn))),
    registerLayout: (def) => own(registerLayout(def)),
    registerView: (def) => own(registerView(def)),
    registerCommand: (def) => own(registerCommand({ ...def, run: guard(m.id, def.run) })),
    registerInspectorSection: (def) => own(registerInspectorSection(tag(def))),
    /**
     * Node decoration { id, where: 'before-text'|'chips'|'below'|'bar', match?(node), render(node, v) returns an
     * element or null }. Only for light drawing done at once.
     */
    decorate: (def) => own(registerDecorator(tag(def))),
    /** Section in the left filter panel, below the branch filter button { id, render() returns an element or null }. */
    filterSection: (def) => own(registerFilterSection(tag(def))),
    /**
     * Replaces the contents of the ▽ (branch filter) window { id, render(target, {onChange}), open?(target), close?()
     * }. target is a node ID or { sel: [ID…] }.
     */
    branchPanel: (def) => own(registerBranchPanel(tag(def))),
    /**
     * Frame inside a node, for heavy drawing done later { id, match(node), key(node), size?(node) returns {w,h},
     * render(node, box, { signal }) returns a Promise, maxWidth? }.
     * Visible frames are drawn one by one, and the earlier result is reused while key is equal. If the drawn size
     * differs from the box, the map is laid out again.
     */
    embed: (def) => own(registerEmbed(tag(def))),
    /**
     * Hide chips on nodes { id, match(tag) returns true to hide }, such as plugin settings tags. The right panel
     * still shows them. Ends when off.
     */
    hideTags: (def) => own(registerChipFilter(tag(def))),
    /**
     * Edit tags as long text with line breaks { id, match(tag) returns true }, without changing their definitions.
     * Ends when off.
     */
    longText: (def) => own(registerLongTextRule(tag(def))),
    /**
     * Supply the choices for a tag { id, match(tag), options() returns [value | { value, label, title }] }, without
     * changing its definition. Ends when off.
     */
    valueChoices: (def) => own(registerValueChoices(tag(def))),
    /**
     * Small button above a node { id, label, title, name?, setting?, show?(display settings), run(anchor, node) },
     * after the add-tag button. The Display tab lists it as name (title if omitted) with a switch, saved in ui.display
     * under setting (made from the plugin and id if omitted).
     */
    nodeButton: (def) => own(registerNodeButton(tag({ ...def, run: guard(m.id, def.run) }))),
    /**
     * Additions to group, tag, and reference rows { id, button?(target), below?(target) }. target = { kind:
     * 'group'|'attr'|'ref', id }.
     */
    targetAction: (def) => own(registerTargetAction(tag(def))),
    /** Keys on the map { id, keys: ['@'], run(e) }, except while typing or in a window. */
    key: (def) => own(registerKeyBinding(tag(def))),
    /**
     * Button at a fixed place { id, where: 'toolbar' | 'toolbar-right' | 'terminal', render() returns an element or
     * null }.
     */
    barItem: (def) => own(registerBarItem(tag(def))),
    /**
     * Panel in the long text window { id, keys?: 'c', label?, render({ nodeId, key, saveNow, close }) returns {
     * button, panel, show() } }.
     */
    editorAssist: (def) => own(registerEditorAssist(tag(def))),
    /**
     * Announce tags defined by the plugin, one or an array { key, desc, type?:
     * 'flag'|'text'|'longtext'|'number'|'date'|'select' }. They appear in the tag window and as suggestions until the
     * plugin is off.
     */
    // flagOk: true means the tag is useful without a value, so a click adds it at once
    tagDef: (defs) => { const offs = [].concat(defs).map((d) => core.registerKnownTag(tag(d))); return own(() => offs.forEach((f) => f())); },
    /** Offer functions to the app, such as the new map screen, which gets them with service(name). */
    service: (name, obj) => own(registerService(name, obj)),
    /**
     * Send text to the AI in the terminal (agent: AI ID, submit: false only fills in the input). Returns { ok,
     * reason? }.
     * The text gets the header of the shared format (app/aimessage.js) unless composeRequest built it. Use
     * api.composeRequest for a full request.
     */
    sendToAI: (agent, text, opts) => pasteToAgent(agent, wrapFree(localized('Extension “{value1}”', { value1: (m.name || m.id) }), text), opts),
    /** Whether the AI can receive text. */
    aiReady: (agent) => agentReady(agent),
    /**
     * Tab in the left panel { id, label, after?: ID of the tab before it, such as 'groups', title?, render(redraw)
     * returns an array of elements }. When off, it disappears, and the filter tab opens if it was active.
     */
    leftTab: (def) => own(registerLeftTab(tag(def))),
    /**
     * Calculated values { id, formula?, usesFilter?(doc), run(doc, { match }) returns Map(node ID to { tag: value })
     * }. Shown on chips with Σ, and usable for filtering and sorting.
     */
    compute: (def) => own(registerCompute(tag(def))),
    /** Input assistance { id, attach(input, opts) }, for value fields in the right panel, tag window, and table. */
    inputAssist: (def) => own(registerInputAssist(tag(def))),
    /**
     * Item in the node context menu { id, label, when?(node), run(node) }, above Delete.
     * With sub(node) returning [{ label, run }…] instead of run, the item shows ▸ and opens the next menu on hover.
     */
    menuItem: (def) => own(registerMenuItem(tag(def))),
    /** Call a tool in the plugin's server.js, like plugin_call for AI agents. */
    callTool: (tool, args = {}) => call('plugin_call', { plugin: m.id, tool, args }),
    /** Open the settings window that the plugin registered with settingsPanel. */
    openSettings: () => openPluginSettings(m),
    /** Settings of the plugin in this map (settings of plugin_set). */
    settings: () => S.doc?.plugins?.[m.id]?.settings || {},
    /** Change settings. Only the given entries change, and null removes one. It is a map change, so it can be undone. */
    setSettings: (patch) => act('plugin_set', { id: m.id, settings: patch }),
    /** Settings window. render({ settings, save(changes), close(), trackDraft(check function) }) returns an element. */
    settingsPanel: (def) => { settingsPanels.set(m.id, def); emit('plugins'); return own(() => { if (settingsPanels.get(m.id) === def) { settingsPanels.delete(m.id); emit('plugins'); } }); },
    /**
     * Screen settings, such as check boxes, in the plugin row on the Display tab { render() returns an element }. For
     * the screen, not the map, so the plugin saves them itself, for example with setUI.
     */
    displayOption: (def) => { displayOptions.set(m.id, def); emit('plugins'); return own(() => { if (displayOptions.get(m.id) === def) { displayOptions.delete(m.id); emit('plugins'); } }); },
    /**
     * Whether this is a view-only window (app/windows.js). If true, do not show buttons or windows that change the map
     * (tools that make changes are refused anyway)
     */
    viewOnly: IS_VIEW,
    /** Add a function to call when the plugin stops. */
    onDispose: (fn) => own(fn),
  };
  return { ctx, disposers };
}

// ---------- Start and stop ----------
async function activate(m) {
  if (P.active.has(m.id) || !m.client) return;
  const { ctx, disposers } = makeCtx(m);
  P.active.set(m.id, { m, disposers });
  try {
    const mod = await import(`/plugins/${encodeURIComponent(m.id)}/${m.client}?v=${STAMP}`);
    if (typeof mod.default !== 'function') throw localizedError(localized('{value1} has no default export function', { value1: (m.client) }));
    const r = await mod.default(ctx);
    if (typeof r === 'function') disposers.push(r);
  } catch (err) {
    deactivate(m.id);
    const msg = err?.message || String(err);
    P.stopped.set(m.id, msg); lastError.set(m.id, msg);
    console.error(err);
    notify(localized('Could not start extension “{value1}”: {value2}', { value1: (m.name), value2: (msg) }), 'error');
    reportError(localizedError(localized('Could not start extension {value1}: {value2}', { value1: (m.id), value2: (msg) })));
  }
}
function deactivate(id) {
  const a = P.active.get(id);
  if (!a) return;
  P.active.delete(id);
  for (const d of a.disposers.reverse()) { try { d(); } catch (err) { console.error(err); } }
}
/** Order that starts required plugins (requires) first. */
function ordered(list) {
  const byId = new Map(list.map((m) => [m.id, m])), out = [], seen = new Set();
  const visit = (m) => { if (seen.has(m.id)) return; seen.add(m.id); for (const r of m.requires || []) if (byId.has(r)) visit(byId.get(r)); out.push(m); };
  list.forEach(visit);
  return out;
}

// ---------- Follow the open map ----------
let running = null, again = false, lastKey = null;
export async function syncPlugins() {
  if (running) { again = true; return running; }
  running = (async () => {
    do {
      again = false;
      try { P.list = (await call('plugin_list', { map: S.ui.map })) || []; } catch (err) { console.error(err); }
      await Promise.all(P.list.map(loadTable));
      const want = new Set(P.list.filter((m) => m.on && !m.needApproval?.length && !m.missing && !m.error && m.client && !P.stopped.has(m.id) && !(IS_VIEW && m.viewWindow === false)).map((m) => m.id));
      for (const id of [...P.active.keys()]) if (!want.has(id)) deactivate(id);
      for (const m of ordered(P.list.filter((x) => want.has(x.id)))) await activate(m);
      emit('plugins');
      queueReport();
    } while (again);
  })();
  try { await running; } finally { running = null; }
}
// Update only when the map or its plugins entry (on/off) changes
on('doc', () => {
  if (!S.doc) return;
  const key = S.ui.map + '|' + JSON.stringify(S.doc.plugins || {});
  if (key === lastKey) return;
  lastKey = key;
  syncPlugins();
});

on('ui', (patch) => { if (patch && 'language' in patch) syncPlugins(); }); // Names come from the server in the current language

// ---------- Status sent to the server (map.plugins of get_state, status of plugin_list) ----------
let reportTimer = null;
// After the core restarts, report the open map and plugin status again. Automatic processing in the core learns the
// open map from this.
on('status', () => { if (S.core?.status === 'ok') queueReport(); });
function queueReport() {
  clearTimeout(reportTimer);
  reportTimer = setTimeout(() => {
    if (!S.ui.map || !P.list.length) return;
    const reports = P.list.map((m) => {
      const err = P.stopped.get(m.id) || (P.active.has(m.id) ? lastError.get(m.id) : null);
      return { id: m.id, state: P.stopped.has(m.id) ? 'error' : P.active.has(m.id) ? (err ? 'error' : 'on') : 'off', ...(err ? { error: err, errors: errorCount.get(m.id) || 1 } : {}) };
    });
    call('plugin_report', { map: S.ui.map, reports }).catch(() => {});
  }, 500);
}

// ---------- Plugins of this map, on the Display tab ----------
function confirmBox(title, lines, okLabel) {
  return new Promise((resolve) => {
    let ok = false;
    const d = openDialog({ title, modal: true, onClose: () => resolve(ok), content: h('div', {},
      lines.map((t) => h('p', {}, t)),
      h('div', { class: 'btns' },
        h('button', { onclick: () => d.close() }, localized('Cancel')),
        confirmAction(h('button', { onclick: () => { ok = true; d.close(); } }, okLabel)))) });
    if (!d) resolve(false);
  });
}
async function toggle(m, onFlag) {
  const args = { id: m.id, on: onFlag };
  if (onFlag) {
    P.stopped.delete(m.id); errorCount.delete(m.id); lastError.delete(m.id);
    const offReq = (m.requires || []).filter((r) => !P.list.find((x) => x.id === r)?.on);
    if (offReq.length) {
      if (!(await confirmBox(localized('Enable required extensions'), [localized('{name} requires: {dependencies}', { name: nameOf(m.id), dependencies: localeJoin(offReq.map(nameOf)) }), localized('Enable them together?')], localized('Enable together')))) { emit('plugins'); return; }
      args.withRequires = true;
    }
    if (m.needApproval?.length) {
      if (!(await confirmBox(localized('Grant extension permissions'), [localized('{name} requests these permissions: {permissions}', { name: nameOf(m.id), permissions: localeJoin(m.needApproval.map(permissionLabel)) }), localized('Enable this extension for the current map? You can disable it later.')], localized('Allow and enable')))) { emit('plugins'); return; }
      args.approve = true;
    }
  } else {
    const deps = P.list.filter((x) => x.on && x.id !== m.id && (x.requires || []).includes(m.id));
    if (deps.length) {
      if (!(await confirmBox(localized('Disable dependent extensions'), [localized('These extensions require {name}: {dependents}', { name: nameOf(m.id), dependents: localeJoin(deps.map((item) => nameOf(item.id))) }), localized('Disable them together?')], localized('Disable together')))) { emit('plugins'); return; }
      args.withDependents = true;
    }
  }
  await act('plugin_set', args);
  syncPlugins();
}
/** Settings window of a plugin for this map. Saving is a map change, so it can be undone. */
function openPluginSettings(m) {
  const def = settingsPanels.get(m.id);
  if (!def) return;
  let dlg = null;
  let pending = 0, hasDraft = () => true;
  const body = h('div', { class: 'pl-settings' });
  const save = async (patch) => {
    pending++;
    try { return await act('plugin_set', { id: m.id, settings: patch }); } finally { pending--; }
  };
  const draw = () => {
    let el = null;
    try { el = def.render({ settings: S.doc?.plugins?.[m.id]?.settings || {}, save, close: () => dlg?.close(), trackDraft: (fn) => { hasDraft = fn; } }); }
    catch (err) { pluginErrors.report(m.id, err); el = h('p', { class: 'muted' }, localized('Could not open settings: ') + err.message); }
    if (!el) hasDraft = () => false;
    body.replaceChildren(el || h('p', { class: 'muted' }, localized('No settings available.')));
  };
  dlg = openDialog({ title: localized('{name} settings', { name: nameOf(m.id) }), cls: 'pl-settings-modal', content: body, hasDraft: () => hasDraft(), isBusy: () => pending > 0 });
  if (dlg) draw();
}
const permissionLabel = (permission) => permissionLabels[permission];
export const permissionNames = (list) => localeJoin(list.map(permissionLabel));
export function pluginGroup() {
  const rows = P.list.map((m) => {
    const running = P.active.has(m.id), stopped = P.stopped.get(m.id), err = m.error || stopped || (running ? lastError.get(m.id) : null);
    const state = (m.missing ? localized('Missing') : m.error ? localized('Could not load') : stopped ? localized('Stopped after an error') : running ? (err ? localized('Running with errors') : localized('Running')) : m.on ? localized('Loading') : localized('OFF'));
    return h('div', { class: 'pl-row' + (m.on ? ' on' : '') + (err ? ' err' : '') },
      h('label', { class: 'ds-check' },
        h('input', { type: 'checkbox', checked: !!m.on, disabled: !!m.error && !m.on, 'data-key': 'pl:' + m.id, onchange: (e) => toggle(m, e.target.checked) }),
        ' ', h('b', {}, nameOf(m.id)), h('span', { class: 'pl-state muted small' }, '　' + state)),
      m.description ? h('div', { class: 'ds-help' }, withIcons(m.description)) : null,
      running && displayOptions.has(m.id) ? (() => { try { return h('div', { class: 'pl-opts' }, displayOptions.get(m.id).render()); } catch (err) { pluginErrors.report(m.id, err); return null; } })() : null,
      running && settingsPanels.has(m.id) ? h('button', { class: 'mini', onclick: () => openPluginSettings(m) }, localized('Settings…')) : null,
      m.requires?.length ? h('div', { class: 'ds-help' }, localized('Requires: {names}', { names: localeJoin(m.requires.map(nameOf)) })) : null,
      m.permissions?.length ? h('div', { class: 'ds-help' }, localized('Permissions: {permissions} ({status})', { permissions: localeJoin(m.permissions.map(permissionLabel)), status: (m.needApproval?.length ? localized('approval required') : localized('approved')) })) : null,
      err ? h('div', { class: 'ds-help pl-err' }, err) : null,
      m.warning ? h('div', { class: 'ds-help pl-err' }, m.warning) : null);
  });
  return h('div', { class: 'ds-group' }, h('div', { class: 'ds-title' }, localized('Extensions for this map')),
    rows.length ? rows : h('p', { class: 'ds-help' }, localized('No extensions found in plugins.')),
    h('p', { class: 'ds-help' }, localized('Enable extensions for this map. Disabling an extension retains its settings and data. Use Undo to reverse a change.')));
}

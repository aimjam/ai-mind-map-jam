// Builds the screen: toolbar, views, panels, and plugins
import * as core from '/app/core.js';
import { foldAll } from '/app/struct.js';
import { S, on, act, call, setUI, views, layouts, commands, h, notify, notifySticky, clearSticky, connect, select } from '/app/core.js';
import * as actions from '/app/actions.js';
import '/app/selectmenu.js'; // Lists of select fields in the app's own style, everywhere
import '/app/layouts/tree.js';
import { exportSVG, MAP_MIN_ZOOM, MAP_MAX_ZOOM, setMapZoom } from '/app/views/mapview.js';
import { shownZoom } from '/app/viewzoom.js';
import { openTagPicker } from '/app/pickers.js';
import '/app/views/outline.js';
import '/app/views/table.js';
import { mountInspector } from '/app/panels/inspector.js';
import { mountLeft } from '/app/panels/left.js';
import { mountTerminal } from '/app/panels/terminal.js';
import { openMapManager } from '/app/maps.js';
import { seatName } from '/app/seats.js';
import '/app/plugins.js'; // Runs the plugins (plugins/<name>/)
import { askOnce } from '/app/setup.js';
import { openPalette } from '/app/palette.js';
import { IS_VIEW, IS_AI, SEAT } from '/app/subwindow.js';
import { openViewWindow, openInMain } from '/app/windows.js';
import { askConfirm } from '/app/dialog.js';
import { textFor } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);
const toolbarLabels = {
  tags: localized('Show tags'),
  notes: localized('Show notes'),
  notesAll: localized('Show all notes'),
  links: localized('Show links'),
  btnAll: localized('Show buttons'),
};
const toolbarWhatLabels = {
  tags: localized('tags and icon tags'),
  notes: localized('note icons and pinned notes'),
  links: localized('links'),
  btnAll: localized('buttons (on selection and hover)'),
};
const themeLabels = {
  light: localized('Light'),
  dark: localized('Dark'),
  sepia: localized('Sepia'),
  blue: localized('Blue'),
  green: localized('Green'),
  auto: localized('Automatic'),
};

const $ = (id) => document.getElementById(id);
const mounted = new Map(); // view id -> { el, def }

// ---------- Switching views ----------
const viewIdNow = () => (views.has(S.ui.view) ? S.ui.view : 'map');
function showView() {
  if (IS_AI) return; // The AI-only window does not draw the map
  const id = viewIdNow();
  const stage = $('stage');
  if (mounted.get(id)?.def !== views.get(id)) { // First time, or a plugin registered the view again
    mounted.get(id)?.el.remove();
    const el = h('div', { class: 'view view-' + id, 'data-area': id });
    stage.append(el);
    mounted.set(id, { el, def: views.get(id) });
    views.get(id).mount(el);
  }
  for (const [k, { el }] of mounted) el.classList.toggle('on', k === id);
  if (S.doc) views.get(id).render();
}
on('doc', () => { if (S.doc && !IS_AI) views.get(viewIdNow())?.render(); });

// ---------- Importing and exporting files ----------
function download(name, content, type = 'text/plain') {
  const a = h('a', { href: URL.createObjectURL(content instanceof Blob ? content : new Blob([content], { type })), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function exportAs(format) {
  const base = S.ui.map;
  if (format === 'svg' || format === 'png') {
    if (S.ui.view !== 'map') { notify(localized('Switch to the map view to export an image'), 'warn'); return; }
    const svg = exportSVG();
    if (format === 'svg') return download(base + '.svg', svg, 'image/svg+xml');
    const img = new Image();
    img.onload = () => {
      const c = h('canvas', { width: img.width * 2, height: img.height * 2 });
      const ctx = c.getContext('2d'); ctx.scale(2, 2); ctx.drawImage(img, 0, 0);
      c.toBlob((b) => download(base + '.png', b));
    };
    img.onerror = () => notify(localized('Could not create a PNG. Export as SVG.'), 'error');
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    return;
  }
  const text = await act('export_data', { format });
  if (text !== null) download(`${base}.${{ markdown: 'md', opml: 'opml', freemind: 'mm', json: 'json' }[format]}`, text);
}
// ---------- Color themes (<html data-theme="…">, with colors in :root[data-theme] of app/style.css) ----------
function applyTheme() {
  const t = core.currentTheme();
  if (t === 'light') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  // Text color, remembered per theme: ui.display.textColors = {theme: color}. Empty uses the theme color.
  const tc = core.displaySettings().textColors?.[t];
  if (tc) document.documentElement.style.setProperty('--text', tc); else document.documentElement.style.removeProperty('--text');
  // Avoid colored fringes on text with grayscale smoothing (html.gray-text in app/style.css)
  document.documentElement.classList.toggle('gray-text', core.displaySettings().grayText !== false);
}
// With the automatic theme, follow changes of the light or dark setting of the computer at once
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (core.displaySettings().theme === 'auto') applyTheme(); });

// ---------- Toolbar ----------
const ZOOM_FACTOR = 1.1;
let toolbarZoomInput = null;
function updateToolbarZoom(zoom) {
  if (toolbarZoomInput && !toolbarZoomInput.hasAttribute('data-draft')) {
    toolbarZoomInput.value = String(Math.round(shownZoom(zoom) * 1000) / 10);
  }
}
on('map-zoom', updateToolbarZoom);

function applyToolbarZoom(percent) {
  if (!toolbarZoomInput) return;
  delete toolbarZoomInput.dataset.draft;
  if (percent !== undefined) setMapZoom(percent / 100);
  updateToolbarZoom();
}

function stepToolbarZoom(direction) {
  if (!toolbarZoomInput) return;
  const draft = toolbarZoomInput.hasAttribute('data-draft') ? toolbarZoomInput.valueAsNumber : NaN;
  const percent = Number.isFinite(draft) ? draft : shownZoom() * 100;
  applyToolbarZoom(direction > 0 ? percent * ZOOM_FACTOR : percent / ZOOM_FACTOR);
}

for (const command of [
  { id: 'zoom-set', label: localized('Set zoom'), run: () => { toolbarZoomInput?.focus(); toolbarZoomInput?.select(); } },
  { id: 'zoom-in', label: localized('Zoom in (×{factor})'), run: () => stepToolbarZoom(1) },
  { id: 'zoom-out', label: localized('Zoom out (÷{factor})'), run: () => stepToolbarZoom(-1) },
  { id: 'zoom-reset', label: localized('Reset zoom to 100%'), run: () => applyToolbarZoom(100) },
]) core.registerCommand({ ...command, get label() { return command.label.with({ factor: ZOOM_FACTOR }); }, toolbar: false, when: () => Boolean(toolbarZoomInput) });

function toolbarZoomControl() {
  const min = MAP_MIN_ZOOM * 100, max = MAP_MAX_ZOOM * 100;
  const finish = (apply) => {
    if (toolbarZoomInput !== input) return;
    applyToolbarZoom(apply ? input.valueAsNumber : undefined);
  };
  const input = h('input', {
    type: 'number', min, max, step: 0.1,
    'aria-label': localized('Zoom (%)'),
    oninput: () => { input.dataset.draft = ''; },
    onchange: () => finish(true),
    onblur: () => { if (input.hasAttribute('data-draft')) finish(true); },
    onkeydown: (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        stepToolbarZoom(e.key === 'ArrowUp' ? 1 : -1);
      } else if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        finish(e.key === 'Enter');
      }
    },
  });
  const control = h('label', { class: 'map-zoom',
    title: localized('Hold Ctrl and scroll over the view to zoom.\nOn the map background, you can also hold either mouse button and scroll.\nIn this field, use ↑, ↓ or scroll to change zoom by a factor of {factor}.\nEnter a number between {min}% and {max}% and press Enter.', { factor: ZOOM_FACTOR, min, max }),
  }, localized('Zoom'), input, '%');
  control.addEventListener('wheel', (e) => {
    if (!e.deltaY) return;
    e.preventDefault();
    stepToolbarZoom(e.deltaY < 0 ? 1 : -1);
  }, { passive: false });
  toolbarZoomInput = input;
  updateToolbarZoom();
  return control;
}

/** Map selector of a view-only window (named by map titles) */
const mapTitles = new Map();
function mapSelect() {
  if (!mapTitles.size) { mapTitles.set('', ''); call('list_maps', { detail: true }).then((l) => { for (const m of l) mapTitles.set(m.name, String(m.title || '').split('\n')[0]); renderToolbar(); }, () => {}); } // Only once
  return h('select', { class: 'map-pick', title: localized('Map in this window'), onchange: (e) => act('open_map', { name: e.target.value }) },
    S.maps.map((n) => h('option', { value: n, selected: n === S.ui.map }, (mapTitles.get(n) || n).slice(0, 40))));
}
function renderToolbar() {
  if (IS_AI) return;
  const bar = $('toolbar');
  // key adds a small shortcut hint to the button
  const btn = (label, title, run, cls = '', key = '', commandLabel) => {
    const button = h('button', { class: cls, title: key ? localized('{title} ({key})', { title, key }) : title, onclick: run }, label, key ? h('kbd', {}, key) : null);
    button.commandLabel = commandLabel; // The command palette searches this in both languages
    return button;
  };
  const viewId = viewIdNow();
  toolbarZoomInput = null;
  // The list contains null and arrays, so flatten and drop them first. Otherwise null would appear as text.
  bar.replaceChildren(...[
    IS_VIEW ? h('span', { class: 'view-only' }, localized('View only')) : null,
    IS_VIEW ? mapSelect() : btn(['⚙ ', localized('Map manager')], localized('Map manager (current map: {name}). Open, rename, duplicate, delete, import, or create maps.', { name: S.ui.map ?? '' }), () => openMapManager(), 'map-manager-trigger', '', localized('Map manager')),
    h('span', { class: 'seg' }, [...views.values()].map((v, i) => {
      const b = btn(v.name, localized('{view} view', { view: v.name }), () => setUI({ view: v.id }, { type: 'view', view: v.id }), v.id === viewId ? 'on' : '', 'Alt+' + (i + 1));
      b.dataset.viewId = v.id;
      return b;
    })),
    viewId === 'map' ? h('select', { title: localized('Layout'), onchange: (e) => { setUI({ layout: e.target.value }, { type: 'view', layout: e.target.value }); views.get('map').fit(); } }, [...layouts.values()].map((l) => h('option', { value: l.id, selected: l.id === S.ui.layout }, l.name))) : null,
    IS_VIEW ? null : [h('span', { class: 'sep' }),
    btn('↶', localized('Undo'), actions.undo, '', 'Ctrl+Z', localized('Undo')), btn('↷', localized('Redo'), actions.redo, '', 'Ctrl+Y', localized('Redo')),
    h('span', { class: 'sep' }),
    btn(localized('+ Child'), localized('Add child node'), actions.addChild, '', 'Tab'), btn(localized('+ Sibling'), localized('Add sibling node'), actions.addSibling, '', 'Enter'), btn(localized('Delete'), localized('Delete'), actions.deleteSelected, '', 'Del', localized('Delete')),
    // Cut, copy, and paste. Their keys are well known, so they are only in the tooltip, to keep the toolbar on one
    // line.
    btn(localized('Cut'), localized('Cut selected branches. Paste with Ctrl+V or undo with Ctrl+Z.'), actions.cutFromButton),
    btn(localized('Copy'), localized('Copy selected branches with their text, notes, and tags (Ctrl+C). Paste into another app as a list. Alt+C copies text.'), actions.copyFromButton),
    btn(localized('Paste'), localized('Paste after the selected node or under the root if no branch is selected. Use Ctrl+Shift+V to paste as children. You can also paste lists from other apps.'), () => actions.pasteFromButton('sibling')),
    btn(localized('Edit tags'), localized('Edit tags, attributes, and icons on the selected node'), () => openTagPicker(), '', 'Ctrl+Shift+3'),
    core.barItemsFor('toolbar')], // Plugin buttons, such as 💬 for comments to AI
    h('span', { class: 'sep' }),
    btn(localized('Expand'), localized('Expand all branches'), () => foldAll(false)),
    btn(localized('Collapse'), localized('Collapse branches below level 2'), () => foldAll(true)),
    viewId === 'map' ? btn(localized('Fit'), localized('Zoom to fit the entire map'), () => views.get('map').fit(), '', 'Home') : null,
    ['map', 'outline', 'table'].includes(viewId) ? toolbarZoomControl() : null,
    viewId === 'map' && !IS_VIEW ? btn(localized('Balance'), localized('Balance branches on both sides and fit the map'), async () => { await act('balance_sides'); views.get('map').fit(); }) : null,
    // Display settings are on the Display tab of the left panel (app/panels/display.js). This button opens and closes
    // it.
    viewId === 'map' ? btn(localized('Display'), localized('Open display settings for text, node width, node buttons, and background'), () => setUI(S.ui.leftOpen && S.ui.leftTab === 'display' ? { leftOpen: false } : { leftOpen: true, leftTab: 'display' }), S.ui.leftOpen && S.ui.leftTab === 'display' ? 'on' : '') : null,
    // Show or hide tags (including icon tags), notes, all notes, links, and the buttons above nodes (map only). Lit means shown.
    ['map', 'outline', 'table'].includes(viewId) ? (viewId === 'table' ? ['notes', 'notesAll'] : ['tags', 'notes', 'notesAll', 'links', ...(viewId === 'map' ? ['btnAll'] : [])]).map((k) => {
      const ds = core.displaySettings();
      if (k === 'notesAll') {
        const on = ds.notes !== false && !!ds.notesAll;
        const b = btn(toolbarLabels[k], on ? localized('Return to showing only pinned notes') : localized('Show all notes without changing pin settings'),
          () => {
            const cur = core.displaySettings();
            const next = !(cur.notes !== false && !!cur.notesAll);
            document.querySelector('.disp-hint[data-kind="notes"]')?.remove();
            const patch = { ...cur, notesAll: next, ...(next && cur.notes === false ? { notes: true } : {}) };
            setUI({ display: patch }, { type: 'display', notesAll: next, ...(next && cur.notes === false ? { notes: true } : {}) });
          }, on ? 'on' : '');
        b.dataset.disp = k;
        return b;
      }
      const off = ds[k] === false;
      const b = btn(toolbarLabels[k], (off ? localized('Show {items} on nodes') : localized('Hide {items} on nodes')).with({ items: toolbarWhatLabels[k] }),
        () => { document.querySelector(`.disp-hint[data-kind="${k}"]`)?.remove(); setUI({ display: { ...core.displaySettings(), [k]: off } }, { type: 'display', [k]: off }); }, off ? '' : 'on');
      b.dataset.disp = k; // The hint for hidden changes (showHiddenHint in app/core.js) appears beside this button
      return b;
    }) : null,
    h('select', { 'data-testid': 'export', title: localized('Export'), onchange: (e) => { const v = e.target.value; e.target.value = ''; if (v) exportAs(v); } },
      h('option', { value: '' }, localized('Export…')), [['markdown', 'Markdown'], ['opml', 'OPML'], ['freemind', 'FreeMind (.mm)'], ['json', 'JSON'], ['svg', localized('Image (SVG)')], ['png', localized('Image (PNG)')]].map(([v, l]) => h('option', { value: v }, l))),
    IS_VIEW ? null : commands.filter((c) => c.toolbar !== false && (!c.when || c.when())).map((c) => btn(c.label, c.title || c.label, () => { try { c.run(); } catch (err) { notify(err.message, 'error'); core.reportError(err); } }, 'plugin')),
    h('span', { class: 'grow' }),
    h('select', { class: 'theme-sel', title: localized('Color theme'), onchange: (e) => setUI({ display: { ...core.displaySettings(), theme: e.target.value } }, { type: 'display', theme: e.target.value }) },
      core.THEMES.map((id) => h('option', { value: id, selected: id === (core.displaySettings().theme || 'light') }, '🎨 ' + themeLabels[id]))),
    btn(localized('Commands'), localized('Open the command palette'), openPalette, 'cmdp-trigger', 'Ctrl+P'),
    btn('？', localized('Keyboard shortcuts'), actions.showShortcuts, '', 'Shift+/'),
    // Open the filter tab of the left panel, also when another tab is open. If it is already open, close the panel.
    btn(localized('Filter'), localized('Toggle the filter panel (Ctrl+F to search)'), () => setUI(S.ui.leftOpen && (S.ui.leftTab || 'filter') === 'filter' ? { leftOpen: false } : { leftOpen: true, leftTab: 'filter' }), S.ui.leftOpen && (S.ui.leftTab || 'filter') === 'filter' ? 'on' : ''),
    IS_VIEW ? btn(localized('↗ Open in main'), localized('Open this map in the main window and select the same nodes there. Edit and ask AI in the main window.'), openInMain, 'primary') : [
    btn(localized('Details'), localized('Toggle the details panel'), () => setUI({ inspectorOpen: !S.ui.inspectorOpen }), S.ui.inspectorOpen ? 'on' : ''),
    btn(actions.isWide() ? localized('⛶ Restore') : localized('⛶ Widen'), actions.isWide() ? localized('Restore the side panels as they were') : localized('Hide both side panels for a wider map. Click again to restore them. The AI terminal, zoom, and selection stay as they are.'), actions.toggleWide, actions.isWide() ? 'on' : '', 'Alt+0'),
    btn(localized('⧉ New window'), localized('Open this map in another window that is view-only, to see another map, place, or view side by side. Edit in this window.'), () => openViewWindow()),
    core.barItemsFor('toolbar-right'), // Plugin marks
    btn('AI', localized('Toggle the AI terminal. The AI keeps running while the terminal is hidden.'), () => setUI({ aiOpen: S.ui.aiOpen === false }), S.ui.aiOpen === false ? '' : 'on')],
  ].flat(Infinity).filter(Boolean));
  fitToolbar();
}
/** If the toolbar wraps, hide the key hints, then tighten it if needed. With enough room, show everything. */
function fitToolbar() {
  const bar = $('toolbar');
  const wraps = () => { const kids = [...bar.children]; return kids.length && kids.some((c) => c.offsetTop > kids[0].offsetTop + 12); };
  bar.classList.remove('compact', 'tight');
  if (!wraps()) return;
  bar.classList.add('compact');
  if (wraps()) bar.classList.add('tight');
}
let fitTimer = null;
addEventListener('resize', () => { clearTimeout(fitTimer); fitTimer = setTimeout(fitToolbar, 100); });

/**
 * Notification of a lost connection, small at the bottom like others, so that the screen does not shift.
 * Brief interruptions, for example when the browser was hidden, are ignored: it appears after 3 seconds and
 * disappears on reconnecting.
 */
let offlineTimer = null;
function offlineNotice() {
  if (S.connected) { clearTimeout(offlineTimer); offlineTimer = null; clearSticky('offline'); return; }
  if (offlineTimer) return;
  offlineTimer = setTimeout(() => {
    offlineTimer = null;
    if (!S.connected) notifySticky('offline', localized('Disconnected. Reconnecting… Check that the launcher is still running.'), 'warn');
  }, 3000);
}
function renderStatus() {
  const el = $('banner');
  const msgs = [];
  offlineNotice(); // Lost connection: a small notification at the bottom
  if (S.core.status === 'error') msgs.push(h('div', { class: 'bn err' }, localized('A server error prevents access to the map. Ask AI to help, or use the '),
    h('a', { href: '/recovery', target: '_blank' }, localized('recovery page')), localized(' to restore an earlier version.'), h('pre', {}, String(S.core.error || '').slice(-600))));
  if (S.restartNeeded) msgs.push(h('div', { class: 'bn warn' }, localized('Restart to load changes to the server.'),
    h('button', { onclick: async () => {
      if (await askConfirm(localized('Restart server'), localized('What happens: the AI session in the terminal ends, and the screen disconnects and reconnects by itself. With Claude, /resume reopens the conversation.\n\nWhat does not happen: maps and settings are not deleted or changed.'), localized('Restart'))) act('restart_server');
    } }, localized('Restart'))));
  el.replaceChildren(...msgs);
}

function applyPanels() {
  if (IS_AI) return; // Show only the AI terminal (html.win-ai in app/style.css)
  $('left').classList.toggle('hidden', !S.ui.leftOpen);
  $('inspector').classList.toggle('hidden', IS_VIEW || !S.ui.inspectorOpen);
  // Only hides the AI terminal. The AI keeps running, so sending comments and its changes still work.
  $('ai').classList.toggle('hidden', IS_VIEW || S.ui.aiOpen === false);
}

// ---------- Dragging panel widths ----------
function splitter(id, cssVar, sign, min, max) {
  const saved = localStorage.getItem(cssVar);
  if (saved) document.documentElement.style.setProperty(cssVar, saved);
  $(id).addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const start = e.clientX, w0 = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(cssVar));
    document.body.classList.add('resizing');
    const move = (ev) => { const w = Math.max(min, Math.min(max, w0 + (ev.clientX - start) * sign)) + 'px'; document.documentElement.style.setProperty(cssVar, w); localStorage.setItem(cssVar, w); };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); document.body.classList.remove('resizing'); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  });
}

// ---------- Plugins ----------
// app/plugins.js loads the plugins in plugins/<name>/ that are on in the open map, and adjusts them when the map
// changes.
// When one starts or stops, redraw the toolbar and the current view, which may come from a plugin.
window.mindmap = { ...core, actions, S, call, act, setUI, on, notify, h, select };
on('plugins', () => { if (S.doc) { renderToolbar(); showView(); } });

if (!IS_VIEW && !IS_AI) askOnce();

// ---------- Startup ----------
if (!IS_AI) mountLeft($('left'));
if (!IS_AI && !IS_VIEW) mountInspector($('inspector'));
if (!IS_VIEW) mountTerminal($('ai'));
splitter('split-left', '--left-w', 1, 200, 480);
splitter('split-insp', '--insp-w', -1, 220, 520);
splitter('split-ai', '--ai-w', -1, 280, 1100);
if (!IS_AI) { actions.installKeys(); actions.installClipboard(); } // The AI-only window does not move a map that nobody sees

// ---------- Showing where keyboard input goes ----------
// Color the border of the side that receives keys: kb-map for the map (#stage), kb-ai for the terminal in the AI
// panel, which also shows a label.
function updateKeyTarget() {
  const a = document.activeElement;
  const ai = !!a?.closest?.('#ai .term-stack'), map = !ai && !!a?.closest?.('#stage');
  document.body.classList.toggle('kb-ai', ai);
  document.body.classList.toggle('kb-map', map);
}
document.addEventListener('focusin', updateKeyTarget);
document.addEventListener('focusout', () => setTimeout(updateKeyTarget, 0)); // Check after the next focus is settled
updateKeyTarget();

const setTitle = () => { document.title = IS_AI ? seatName(SEAT) || localized('AI terminal') : (IS_VIEW ? localized('View only') + ' · ' : '') + (S.ui.map || localized('Mind map')); };
on('hello', () => { applyTheme(); renderToolbar(); applyPanels(); showView(); setTitle(); });
on('ui', (p) => {
  if (!IS_AI && S.ui.wide && (S.ui.leftOpen || S.ui.inspectorOpen)) setUI({ wide: null }); // A panel was opened by hand while the map was wide: keep that and forget the earlier state
  if (!p || ['map', 'view', 'layout', 'leftOpen', 'leftTab', 'inspectorOpen', 'aiOpen', 'language'].some((k) => k in p)) { renderToolbar(); applyPanels(); }
  else if ('display' in p) renderToolbar(); // Toggles for tags, notes, links, and buttons, and the theme
  if (!p || 'display' in p) applyTheme();
  if (!p || 'viewport' in p || 'view' in p) updateToolbarZoom();
  if (!p || 'view' in p || 'language' in p) showView();
  if (!p || 'language' in p) renderStatus();
  if (!p || 'map' in p || 'language' in p) setTitle();
});
on('maps', renderToolbar);
// If the open map was renamed or deleted, also by an AI or in another window, go to its new name or another map
let followTimer = null;
const followMap = () => {
  if (IS_AI) return;
  clearTimeout(followTimer);
  followTimer = setTimeout(() => {
    if (!S.ui.map || !S.maps.length || S.maps.includes(S.ui.map)) return;
    const ren = [...S.events].reverse().find((e) => e.type === 'map_renamed' && e.detail?.from === S.ui.map && S.maps.includes(e.detail.to));
    act('open_map', { name: ren ? ren.detail.to : S.maps[0] });
  }, 400); // Wait, because map_renamed can arrive slightly after the updated list
};
on('maps', followMap);
on('hello', followMap);
on('events', (e) => { if (e?.type === 'map_renamed' && e.detail?.from === S.ui.map) followMap(); });
on('registry', () => { if (S.doc) { renderToolbar(); const m = mounted.get(viewIdNow()); if (m?.def !== views.get(viewIdNow()) || !m.el.classList.contains('on')) showView(); } });
on('status', renderStatus);

let first = true;
on('doc', () => { if (first && !IS_AI) { first = false; if (!S.ui.viewport || S.ui.viewport.map !== S.ui.map) views.get('map').fit(); /* If the viewport belongs to another map, fit the map again */ } });

connect();

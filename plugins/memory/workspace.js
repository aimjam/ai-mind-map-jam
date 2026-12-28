// Chips of originals, the Memory tab, and the history all use this window. Entered contents are kept when the action is
// switched.
import { openWindow, confirmAction } from '/app/window.js';
import { filterFields, openRetrieval } from './retrieval-panel.js';
import { retrievalFilters, sourcesOf, isKnowledge } from './logic.js';
import { organizationPane } from './organization-panel.js';
import { setText } from '/app/textplace.js';
import { textFor } from '/shared/t.js';

const { t, tn } = textFor(import.meta.url);

export function memoryWindow(api, options, hooks) {
  const { h, S } = api;
  const { node, ids } = options;
  const known = node && isKnowledge(node);
  const sources = node && sourcesOf(node).length;
  const modes = { read: node ? t('Read originals') : t('Search the deep layer'),
    ...(sources ? { ai: t('Rebuild with AI') } : {}), ...(known ? { merge: t('Merge') } : {}),
    ...(sources ? { split: t('Split') } : {}), history: t('Tidying history'), settings: t('Shared retrieval filters') };
  const mode = h('select', { 'aria-label': t('Memory action') }, Object.entries(modes).map(([value, label]) => h('option', { value }, label)));
  mode.value = modes[options.mode] ? options.mode : 'read';
  const header = h('div', { class: 'list-row mem-command' }, mode,
    h('strong', { class: 'grow', title: node?.text || S.ui.map }, node?.text || S.ui.map));
  const host = h('div', { class: 'mem-deep-content' });
  const panes = new Map();
  let active, removeGrip;
  const win = openWindow({ id: 'mem-deep', kind: 'dialog', cls: 'mem-deep-win', title: t('Deep originals'), note: t('Loading…'),
    content: [header, host],
    hasDraft: () => [...panes.values()].some((p) => p.hasDraft?.()),
    isBusy: () => !!active?.isBusy?.(),
    onClose: () => { for (const p of panes.values()) p.onClose?.(); removeGrip?.(); hooks.closed(); },
  });
  const note = win.w.querySelector('.win-note');
  function change() {
    if (active?.isBusy?.()) { mode.value = active.mode; return; }
    if (active && active.mode === mode.value) return;
    active?.leave?.();
    const key = mode.value;
    if (!panes.has(key)) {
      const pane = { mode: key, view: h('div', { class: 'mem-deep-content' }), note: '' };
      panes.set(key, pane);
      const mount = (spec) => {
        Object.assign(pane, spec);
        pane.view.replaceChildren(...spec.content.filter(Boolean));
        return win;
      };
      if (key === 'ai' || key === 'settings') openRetrieval(api, key === 'ai' ? S.index.get(node.id)?.node : null, mount);
      else if (key === 'merge' || key === 'split') organizationPane(api, node, key, mount, hooks);
      else browserPane(api, pane, win, node, ids, hooks);
    }
    active = panes.get(key);
    host.replaceChildren(active.view);
    setText(note, active.note);
    active.enter?.();
  }
  mode.addEventListener('change', change);
  // Draw the contents after the caller has registered the window.
  queueMicrotask(() => { if (win.w.isConnected) change(); });
  removeGrip = hooks.resize(win);
  return win;
}

function browserPane(api, pane, win, node, ids, hooks) {
  const { h, S } = api;
  const history = pane.mode === 'history';
  const linked = !!(ids || node);
  const defaults = retrievalFilters({ order: 'sunk', limit: 30 });
  let filters = defaults, linkOrder = linked && !history, page, index = 0, run = 0, disconnect;
  const body = h('div', { class: 'mem-deep-content' });
  const list = h('select', { class: 'grow', 'aria-label': t('Choose an original'), onchange: () => display(list.selectedIndex) });
  const prev = h('button', { class: 'mini', onclick: () => step(-1) }, t('Previous'));
  const next = h('button', { class: 'mini', onclick: () => step(1) }, t('Next'));
  const jump = h('select', { 'aria-label': t('Choose a page'), onchange: () => load(Number(jump.value)) });
  const controls = h('div', { class: 'list-row' }, list, jump, prev, next);
  const summary = h('summary', {}, t('Filter and sort'));
  const fields = filterFields(api, defaults, () => {}, true, history, !!node);
  const all = h('input', { type: 'checkbox' });
  const err = h('span', { class: 'muted small' });
  const applyButton = confirmAction(h('button', { onclick: () => apply(false) }, t('Apply')));
  const panel = h('details', { class: 'mem-browser-filter' }, summary, fields.form,
    !linked && !history ? h('label', { class: 'ds-check' }, all, ' ', t('All maps')) : null,
    h('div', { class: 'btns' },
      node ? h('button', { onclick: () => fields.set(retrievalFilters(api.settings().retrieval, node.meta.memory?.filters)) }, t('Load saved filters')) : null,
      h('button', { onclick: () => { fields.set(defaults); all.checked = false; apply(true); } }, t('Clear')),
      applyButton, err));
  const result = h('div', { class: 'mem-deep-content' }, controls, body);
  const syncPanel = () => {
    applyButton.classList.toggle('win-confirm', panel.open);
    result.classList.toggle('hidden', panel.open);
  };
  panel.ontoggle = syncPanel;
  syncPanel();
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.target.tagName === 'INPUT') { e.preventDefault(); apply(false); }
  });
  pane.view.append(panel, result);
  const message = (text) => body.replaceChildren(h('p', { class: 'muted' }, text));
  const note = (text) => { pane.note = text; if (pane.view.isConnected) setText(win.w.querySelector('.win-note'), text); };
  function apply(clear) {
    try { filters = fields.read(); } catch (e) { err.textContent = e.message; return; }
    err.textContent = '';
    linkOrder = clear && linked && !history;
    panel.open = false;
    syncPanel();
    setText(summary, clear ? t('Filter and sort') : t('Filtered · change conditions'));
    load(0);
  }
  function step(delta) {
    const i = index + delta;
    if (i < 0) load(Math.max(0, page.offset - page.size), true);
    else if (i >= page.items.length) load(page.offset + page.size);
    else display(i);
  }
  const clean = () => { disconnect?.(); disconnect = null; };
  async function load(offset, last = false) {
    const token = ++run;
    clean();
    controls.classList.add('hidden');
    note(t('Searching…'));
    message(t('Loading…'));
    try {
      const response = await api.callTool('browse_originals', { ...(ids ? { ids } : node ? { id: node.id } : {}),
        all: all.checked, history, filters, offset, linked: linkOrder });
      if (run !== token || !pane.view.isConnected) return;
      page = response;
      if (!page.items.length) {
        note(t('No matching originals'));
        message(t('Change the conditions, or open originals on the surface in the map.'));
        return;
      }
      const count = Math.ceil(page.total / page.size);
      jump.classList.toggle('hidden', count < 2);
      jump.replaceChildren(...Array.from({ length: count }, (_, i) => h('option',
        { value: i * page.size, selected: i === Math.floor(page.offset / page.size) }, t('Page {page} of {count}', { page: i + 1, count }))));
      list.replaceChildren(...page.items.map((x, i) => h('option', { value: x.id, title: x.path },
        [(page.offset + i + 1) + ' / ' + page.total, ...(history ? [hooks.date(x.at), x.surface ? t('Surface') : t('Deep')] : []), x.map !== S.ui.map ? x.map : '', x.text].filter(Boolean).join(' · '))));
      controls.classList.remove('hidden');
      await display(last ? page.items.length - 1 : 0);
    } catch (e) { if (run === token) { note(t('Could not load')); message(e.message); } }
  }
  async function display(i) {
    const x = page.items[i], token = ++run;
    clean();
    index = i;
    list.selectedIndex = i;
    prev.disabled = page.offset + i === 0;
    next.disabled = page.offset + i + 1 >= page.total;
    if (x.surface) {
      note(tn('Original on the surface ({count} nodes)', x.nodes));
      body.replaceChildren(h('p', {}, x.path), h('button', { onclick: () => { win.close(); hooks.focus(x.id); } }, t('Open in the map')));
      return;
    }
    message(t('Loading…'));
    try {
      const r = await api.callTool('deep_read', { id: x.id, full: true, ...(x.map !== S.ui.map ? { map: x.map } : {}) });
      if (run !== token || !pane.view.isConnected) return;
      disconnect = hooks.render(win, body, r, node?.id);
    } catch (e) { if (run === token) message(e.message); }
  }
  pane.enter = () => {
    if (page && page.items[index]) display(index);
    else load(0);
  };
  pane.leave = pane.onClose = () => { ++run; clean(); };
}

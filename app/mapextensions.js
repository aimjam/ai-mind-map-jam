// Turning one extension on or off for several maps, in the Map manager (app/maps.js).
// "All maps" uses the setting for all maps on this computer (the same as in the first setup) and writes only into maps
// that keep a different setting of their own. Otherwise, every map would count as changed today.
import { S, act, call, h, notify } from '/app/core.js';
import { permissionNames, syncPlugins } from '/app/plugins.js';
import { askConfirm } from '/app/dialog.js';
import { textFor } from '/shared/t.js';

const { t } = textFor(import.meta.url);
const KEY = 'mindmap.mapManager.extension'; // The chosen extension, remembered in this browser

/** run(fn) shows that the window is busy and reloads the list afterwards. redraw() loads the list again. */
export function mapExtensions({ run, redraw }) {
  let features = [], id = '';
  try { id = localStorage.getItem(KEY) || ''; } catch { /* Works even if it cannot be remembered */ }
  const current = () => features.find((m) => m.id === id);
  const names = (ids) => ids.map((x) => features.find((m) => m.id === x)?.name ?? x).join(S.locale === 'ja' ? '、' : ', ');
  /** All extensions that this one needs, or that need this one */
  const related = (next) => { const out = new Set(), visit = (x) => { for (const y of next(x)) if (y !== id && !out.has(y)) { out.add(y); visit(y); } }; visit(id); return [...out]; };
  const needs = () => related((x) => features.find((m) => m.id === x)?.requires || []);
  const neededBy = () => related((x) => features.filter((m) => m.requires.includes(x)).map((m) => m.id));
  const lines = (list) => list.filter(Boolean).map(String).join('\n');
  const permits = (ids) => { const list = [...new Set(ids.flatMap((x) => features.find((m) => m.id === x)?.permissions || []))]; return list.length ? t('You permit: {permissions}', { permissions: permissionNames(list) }) : null; };
  const write = (map, on) => act('plugin_set', { map, id, on, ...(on ? { approve: true, withRequires: true } : { withDependents: true }) });

  async function setOne(m, on) {
    const list = await call('plugin_list', { map: m.name }), isOn = (x) => list.some((y) => y.id === x && y.on), also = (on ? needs() : neededBy()).filter((x) => isOn(x) !== on);
    const ask = also.length || on && list.find((x) => x.id === id)?.needApproval?.length;
    if (ask && !(await askConfirm(on ? t('Turn on') : t('Turn off'), lines([
      on ? t('Turn on “{name}” in this map?', { name: current().name }) : t('Turn off “{name}” in this map?', { name: current().name }),
      t('Map: {name}', { name: (m.title || m.name).split('\n')[0] }),
      on ? permits([id, ...also]) : null,
      also.length ? (on ? t('Also turned on, because it needs them: {list}', { list: names(also) }) : t('Also turned off, because they need it: {list}', { list: names(also) })) : null,
      t('What does not happen: the contents of your maps and the saved data of the extension do not change.'),
      t('Undo: change it back here at any time.')]), on ? t('Turn on') : t('Turn off')))) return;
    await write(m.name, on);
  }
  async function setAll(on) {
    const also = on ? needs() : neededBy(), name = current().name;
    if (!(await askConfirm(on ? t('Turn on') : t('Turn off'), lines([
      on ? t('Turn on “{name}” in all maps?', { name }) : t('Turn off “{name}” in all maps?', { name }),
      on ? t('What happens: all maps on this computer use it, also maps you create later.') : t('What happens: no map on this computer uses it, also maps you create later.'),
      on ? permits([id, ...also]) : null,
      also.length ? (on ? t('Also turned on, because it needs them: {list}', { list: names(also) }) : t('Also turned off, because they need it: {list}', { list: names(also) })) : null,
      t('What does not happen: the contents of your maps and the saved data of the extension do not change.'),
      t('Undo: change it back here at any time.')]), on ? t('Turn on') : t('Turn off')))) return;
    if (!(await act('set_plugin_setup', { [on ? 'enable' : 'disable']: [id, ...also] }))) return;
    const read = () => call('list_maps', { detail: true, plugin: id });
    for (const m of await read()) if (!m.error && m.extensionOn !== on) await write(m.name, on);
    await syncPlugins();
    const now = (await read()).filter((m) => !m.error);
    notify(t('“{name}” is now on in {on} of {total} maps', { name, on: now.filter((m) => m.extensionOn).length, total: now.length }), 'success');
  }

  return {
    /** Arguments of list_maps, so that the list has the state of the chosen extension */
    args: () => (id ? { plugin: id } : {}),
    async load() { features = (await call('get_plugin_setup')).features; if (id && !current()) id = ''; },
    /** Row above the list */
    bar(maps) {
      const known = (maps || []).filter((m) => 'extensionOn' in m), on = known.filter((m) => m.extensionOn).length;
      return h('div', { class: 'list-row wrap mm-ext' },
        h('label', {}, t('Extension: '), h('select', { title: t('Choose an extension to turn it on or off for each map'), 'data-key': 'mm-extension', onchange: (e) => { id = e.target.value; try { localStorage.setItem(KEY, id); } catch { /* See above */ } redraw(); } },
          h('option', { value: '', selected: !id }, t('(Not chosen)')), features.map((m) => h('option', { value: m.id, selected: m.id === id }, m.name)))),
        current() ? [h('span', { class: 'muted' }, t('On in {on} of {total} maps', { on, total: known.length })),
          h('button', { class: 'mini', disabled: on === known.length, onclick: () => run(() => setAll(true)) }, t('Turn on in all maps…')),
          h('button', { class: 'mini', disabled: !on, onclick: () => run(() => setAll(false)) }, t('Turn off in all maps…'))]
          : h('span', { class: 'muted' }, t('Choose an extension to turn it on or off for each map')));
    },
    /** Check box in the row of a map */
    check(m) {
      if (!current() || !('extensionOn' in m)) return null;
      return h('label', { class: 'mm-ext-check', title: t('Turn {name} on or off in this map', { name: current().name }) },
        h('input', { type: 'checkbox', checked: m.extensionOn, 'data-key': 'mm-ext:' + m.name, onchange: (e) => { const on = e.target.checked; run(() => setOne(m, on)); } }), current().name);
    },
  };
}

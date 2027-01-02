// First setup: one window with a guide to the settings and the features for all maps on this computer. The guide is
// text in guide/setup.<language>.md; a line such as [[features]] there shows the controls of that setting, and
// [[ask: label | request]] a button that asks the AI.
// The window opens by itself until the user has answered once, and later from the Display tab.
import { S, h, on, call, setUI, notify, displaySettings, THEMES } from '/app/core.js';
import { icon, useIcons, withIcons } from '/app/icons.js';
import { openDialog } from '/app/dialog.js';
import { confirmAction } from '/app/window.js';
import { permissionNames, syncPlugins } from '/app/plugins.js';
import { askAI } from '/app/askai.js';
import { choices } from '/app/choices.js';
import { chooseAgent, defaultAgent } from '/app/panels/terminal.js';
import { seatOf } from '/app/seats.js';
import { launchSettings, saveLaunchSettings } from '/app/launch.js';
import { renderMarkdown, MD_CSS } from '/plugins/markdown/render.js';
import { languagePreferences } from '/shared/i18n.js';
import { textFor } from '/shared/t.js';

const { t, tn } = textFor(import.meta.url);
const LANGUAGE = { auto: t('Automatic'), ja: t('日本語'), en: t('English') };
const THEME = { light: t('Light'), dark: t('Dark'), sepia: t('Sepia'), blue: t('Blue'), green: t('Green'), auto: t('Automatic') };
let dlg = null, redraw = null;

export async function openSetup() {
  if (dlg) { dlg.raise(); return; }
  let s, saving = false, touched = false;
  const load = async () => { s = await call('get_plugin_setup', { guide: true }); };
  try { await load(); } catch (err) { notify(err.message, 'error'); return; }
  const chosen = new Set(s.features.filter((m) => m.on).map((m) => m.id));
  const usable = (id) => chosen.has(id) && (s.features.find((m) => m.id === id)?.requires || []).every(usable);
  const body = h('div', { class: 'nm-body su-body' }), count = h('span', { class: 'muted grow', role: 'status' }), go = h('button', { onclick: save });
  const label = () => {
    const n = s.features.filter((m) => usable(m.id)).length;
    count.replaceChildren(t('Features: {on} on, {off} off', { on: n, off: s.features.length - n }));
    go.replaceChildren(t('Use these features'));
  };
  async function save() {
    if (saving) return;
    saving = true;
    try { await call('set_plugin_setup', { on: [...chosen] }); await syncPlugins(); saving = false; touched = false; dlg?.close(); notify(t('Saved. You can change this on the Display tab.'), 'success'); }
    catch (err) { saving = false; notify(err.message, 'error'); }
  }

  // ---------- Controls that the guide can show ----------
  function feature(m) {
    const missing = m.requires.filter((id) => !usable(id)).map((id) => s.features.find((x) => x.id === id)?.name ?? id);
    return h('label', { class: 'su-feature' + (missing.length ? ' muted' : ''), title: m.description },
      h('input', { type: 'checkbox', checked: usable(m.id), disabled: !!missing.length, 'data-key': 'setup:' + m.id, onchange: (e) => { chosen[e.target.checked ? 'add' : 'delete'](m.id); touched = true; draw(); } }),
      h('span', {}, h('b', {}, m.name), h('span', { class: 'su-about muted' }, withIcons(m.description || '')),
        m.permissions.length ? h('span', { class: 'su-note' }, t('Permissions: {list}', { list: permissionNames(m.permissions) })) : null,
        missing.length ? h('span', { class: 'su-note' }, t('Needs: {list}', { list: missing.join(S.locale === 'ja' ? '、' : ', ') })) : null));
  }
  const check = (key, text, disabled = false) => h('label', { class: 'list-row' }, h('input', { type: 'checkbox', checked: launchSettings()[key], disabled, onchange: async (e) => { await saveLaunchSettings({ [key]: e.target.checked }); draw(); } }), text);
  const agentNames = (found) => Object.keys(s.agents).filter((id) => s.agents[id] === found).map((id) => S.config.agents?.[id]?.label || id).join(S.locale === 'ja' ? '、' : ', ');
  const all = (ids) => { chosen.clear(); ids.forEach((id) => chosen.add(id)); touched = true; draw(); };
  const controls = {
    language: () => h('div', { class: 'list-row wrap' }, h('span', { class: 'su-label' }, t('Language')), choices('setup-language', languagePreferences.map((v) => [v, LANGUAGE[v]]), S.ui.language || 'auto', (language) => setUI({ language }, { type: 'language' }))),
    theme: () => h('div', { class: 'list-row wrap' }, h('span', { class: 'su-label' }, t('Colors')), choices('setup-theme', THEMES.map((v) => [v, THEME[v]]), displaySettings().theme || 'light', (theme) => setUI({ display: { ...displaySettings(), theme } }, { type: 'display', theme }))),
    ai: () => h('div', { class: 'list-row wrap' }, h('span', { class: 'su-label' }, t('AI to use')), choices('setup-ai', Object.entries(S.config.agents || {}).filter(([id]) => id !== 'shell').map(([id, a]) => [id, a.label || id, t('Opens the AI panel and starts this AI')]), seatOf(S.ui.agent)?.kind, chooseAgent),
      Object.values(s.agents).some((x) => !x) ? h('p', { class: 'nm-help su-found' + (Object.values(s.agents).some(Boolean) ? ' muted' : ' gi-warn') }, Object.values(s.agents).some(Boolean) ? t('Not found on this computer: {list}', { list: agentNames(false) }) : t('No AI was found on this computer yet.')) : null),
    features: () => {
      const need = s.features.filter((m) => m.permissions.length), rest = s.features.filter((m) => !m.permissions.length);
      return h('div', { class: 'nm-sec' },
        h('div', { class: 'list-row' }, h('b', { class: 'grow' }, t('Need your permission')), h('button', { class: 'mini', onclick: () => all(s.features.map((m) => m.id)) }, t('Select all')), h('button', { class: 'mini', title: t('Checks the features that a new installation starts with'), onclick: () => all(s.features.filter((m) => m.standard).map((m) => m.id)) }, t('Standard selection'))),
        h('div', { class: 'su-features' }, need.map(feature)), h('b', {}, t('Need no permission')), h('div', { class: 'su-features' }, rest.map(feature)));
    },
    'open-files': () => h('div', {}, check('enabled', t('Open linked files')), check('confirm', t('Ask before opening'), !launchSettings().enabled)),
  };

  // ---------- 💬 ----------
  /** Look again, because the user may have just installed the AI */
  async function aiFound() {
    try { s.agents = (await call('get_plugin_setup', { guide: true })).agents; } catch (err) { console.error(err); }
    if (s.agents[seatOf(defaultAgent())?.kind] !== false) return true;
    draw(); notify(t('This AI was not found on this computer. See “AI to use” in this window.'), 'warn');
    return false;
  }
  const firstMap = async (label, request) => await aiFound() && askAI({
    id: 'setup-ask', from: t('First setup'), title: label, task: request, placeholder: t('Example: It is about a trip in spring.'),
    note: t('AI asks a few short questions in the terminal, and then builds a small map on the left. Ctrl+Z takes it back. If the AI on the right is still asking its first questions (such as whether to trust the folder), answer them first. This uses some of your AI plan.'),
    rules: [
      t('Before you build anything, ask at most three short questions, one at a time, in easy words, and with choices where possible.'),
      t('Then build a small map (about 10 to 20 nodes) under the root of the open map, with a fitting title, and show it with ui_select. If the open map already has other contents, first ask whether to add to it or to make a new map.'),
      t('At the end, say in one or two sentences how to take it back (Ctrl+Z) and what the user could ask for next.'),
    ],
  });
  const ask = async (section = '') => await aiFound() && askAI({
    id: 'setup-ask', from: t('First setup'), placeholder: t('Example: I am new to this. Which features do I need?'),
    title: section ? t('Ask AI about “{name}”', { name: section }) : t('Set up with AI'),
    note: t('AI explains the settings in the terminal and asks you one thing at a time. It changes language, colors, and the like after your answer. Features and permissions are always turned on by you, with the button in the window. If the AI on the right is still asking its first questions (such as whether to trust the folder), answer them first. This uses some of your AI plan.'),
    task: section ? t('Explain the section “{name}” of the First setup window, and help me decide.', { name: section }) : t('Guide me through the First setup window to the end, one section at a time.'),
    rules: [
      t('The guide the user sees is the file {file}. Read it first. get_plugin_setup lists the features and what is on.', { file: s.guide.file }),
      t('Ask one thing at a time, with choices and in easy words. After the answer, you can change language and display.theme with ui_set. The user chooses the AI in the window.'),
      t('Only the user can turn on features, grant permissions, and allow opening files. Say what to check and which button to press in the window, and wait. Do not try to work around this.'),
      t('Do not change the map.'),
    ],
  });

  // ---------- Guide ----------
  function draw() {
    if (!dlg) return;
    const top = body.scrollTop, key = document.activeElement?.dataset?.key;
    const [intro, ...sections] = s.guide.text.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '').split(/^## +/m);
    const control = (name, rest) => {
      const [label, request] = (rest || '').split('|').map((x) => x.trim());
      if (name === 'ask' && label) return h('div', {}, h('button', { class: 'mini su-ask', title: request || label, onclick: () => firstMap(label, request || label) }, icon('comment'), ' ', label));
      return controls[name]?.() ?? h('p', { class: 'gi-warn' }, t('The guide names an unknown setting: {name}', { name }));
    };
    const parts = (text) => text.split(/^(\[\[[a-z-]+(?::.*)?\]\])[ \t]*$/m).map((part, i) => {
      if (i % 2) return control(...part.slice(2, -2).split(/:(.*)/s));
      return part.trim() ? useIcons(renderMarkdown(h, part)) : null;
    });
    body.replaceChildren(h('style', {}, MD_CSS), ...[parts(intro.replace(/^# .*$/m, '')), sections.map((text) => {
      const [name, ...rest] = text.split('\n');
      return h('section', { class: 'nm-sec su-sec' }, h('div', { class: 'list-row' }, h('b', { class: 'su-head grow' }, name.trim()),
        h('button', { class: 'mini', title: t('Ask AI about this section'), onclick: () => ask(name.trim()) }, icon('comment'))), parts(rest.join('\n')));
    }), h('p', { class: 'muted nm-help' }, t('This guide is the text file {file}. You can change it, or ask AI to.', { file: s.guide.file }))].flat(3).filter(Boolean));
    label();
    body.scrollTop = top;
    if (key) body.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  }
  dlg = openDialog({
    id: 'setup', cls: 'fb-dialog su-dialog', title: t('First setup'),
    closeOnAway: false, // ui-rule-ok: W10 the user answers the AI in the terminal while this window stays open
    hasDraft: () => touched, isBusy: () => saving, onClose: () => { dlg = redraw = null; },
    content: [body, h('div', { class: 'list-row nm-foot' }, count, h('button', { title: t('AI guides you in the terminal, one step at a time. A confirmation window opens first.'), onclick: () => ask() }, t('💬 Set up with AI')),
      h('button', { onclick: () => dlg.requestClose() }, s.at ? t('Cancel') : t('Later')), confirmAction(go))],
  });
  redraw = async (reload) => { if (reload) { try { await load(); } catch (err) { console.error(err); } } draw(); };
  draw();
  // Beside the AI panel, where the AI asks its first questions, as long as there is room
  const ai = document.getElementById('ai')?.getBoundingClientRect(), own = dlg?.w.getBoundingClientRect();
  if (ai?.width && own.right > ai.left) dlg.w.style.left = parseFloat(getComputedStyle(dlg.w).left) - Math.min(own.left - 8, own.right - ai.left + 12) + 'px';
}
on('ui', (patch) => { if (redraw && patch && ('language' in patch || 'display' in patch || 'agent' in patch)) redraw('language' in patch); });
on('launch', () => redraw?.(false));

/** Entry on the Display tab, above the extensions of the map */
export const setupGroup = () => h('div', { class: 'ds-group' }, h('div', { class: 'ds-title' }, t('Settings for all maps')),
  h('button', { class: 'mini', onclick: openSetup }, t('First setup…')),
  h('p', { class: 'ds-help' }, t('A guide to language, AI, and features for all maps on this computer. You can also ask AI there.')));

/** Nothing has been done yet: one map with only its root. The side panels then stay out of the way. */
const untouched = () => S.maps.length === 1 && !S.doc.root.children?.length;

/** Ask as soon as the first map is on the screen, once in each browser tab until it is answered */
export function askOnce() {
  let asked = false;
  on('plugins', async () => {
    if (asked || !S.doc || sessionStorage.getItem('setup-asked')) return;
    asked = true;
    try { if (!(await call('get_plugin_setup')).at) { sessionStorage.setItem('setup-asked', '1'); if (untouched()) setUI({ leftOpen: false, inspectorOpen: false }); openSetup(); } } catch (err) { console.error(err); }
  });
}

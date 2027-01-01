// Personal map (screen part): the personal map is an ordinary map, so the map view, search, history, and comments to AI
// all work as usual. This part only adds
// - a button in the toolbar of that map that asks the AI to rearrange it
// - buttons on its nodes that open the originals of a statement (BASIS_TAG.source), in place of the ordinary chip
// - a button in the toolbar that says that AIs update this map and opens the note of its title
// - the choice of the map, under Settings… of the extension
import { askAI } from '/app/askai.js';
import { closePicker, openNoteEditor, openPopover } from '/app/pickers.js';
import { linkName } from '/shared/model.js';
import { BASIS_TAG } from '/shared/reserved.js';
import { textFor } from '/shared/t.js';
import { isHome, sourcesOf } from './logic.js';

const { t, tn } = textFor(import.meta.url);

export default function (api) {
  const { S, h, act, setUI, select, notify, actions } = api;
  const here = () => isHome(S.doc);
  const stop = (e) => e.stopPropagation();

  // ---------- Number of originals, in place of the ordinary chip ----------
  api.hideTags({ id: 'personal-source', match: (k) => k === BASIS_TAG.source && here() }); // ui-rule-ok: T2 Shows a button that opens the originals in place of the ordinary chip
  api.decorate({
    id: 'personal-source', where: 'chips',
    match: (n) => here() && sourcesOf(n).length > 0,
    key: (n) => sourcesOf(n).join('\n'),
    render: (n) => {
      const list = sourcesOf(n);
      const open = api.viewOnly ? { title: list.join('\n') } : { role: 'button', title: [...list, t('Click to open the originals')].join('\n'), onpointerdown: stop, onmousedown: stop, ondblclick: stop, onclick: (e) => { e.stopPropagation(); openOriginals(e.currentTarget, n); } };
      return h('span', { class: 'tag valued pm-basis', 'data-key': BASIS_TAG.source, ...open }, '🔗 ', tn('{count} originals', list.length));
    },
  });
  document.head.append(h('style', { id: 'personal-style' }, '.pm-basis { cursor: pointer; } .pm-src { max-width: 380px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }'));
  const cleanup = () => document.getElementById('personal-style')?.remove();
  if (api.viewOnly) return cleanup; // View-only windows show the chip, but nothing that opens another map, asks the AI, or changes settings

  // ---------- 💬 Ask the AI ----------
  const NOTE = t('What happens: AI reads the originals and changes only the personal map. You can undo it with Ctrl+Z. What does not happen: your other maps do not change. This uses some of your AI plan.');
  const RULES = [
    t('The structure of the personal map is yours to decide: ask which one serves best now, and change it with the ordinary tools. Change no other map.'),
    t('Check statements against their originals before you change them (personal_read with review). Keep what the user said or wrote. Ask the user with choices only if the records do not decide it.'),
  ];
  const ask = (title, task, placeholder) => askAI({ id: 'personal-ask', from: t('Personal map'), title, note: NOTE, rules: RULES, task, placeholder });
  const askArrange = () => ask(t('Rearrange the personal map'), t('Review the personal map “{map}” and rearrange it: correct what is outdated, merge what says the same, and put what matters most now in the first levels.', { map: S.ui.map }), t('Example: show what waits for me first'));
  const askMake = () => ask(t('Make a personal map'), t('Make a new map as the personal map (personal_read says how). Read my maps in which this extension is on and write down what an AI needs to know at the start of its work: where things stand, what waits for what, what is decided, and what is easily confused. Explain the map to me in the note of its title.'), t('Example: start with the map that is open now'));
  const button = h('button', { 'data-key': 'personal-arrange', title: t('Ask AI to review and rearrange this personal map. You can add instructions before it is sent.'), onclick: askArrange }, t('💬 Rearrange personal map…'));

  // ---------- What this map is ----------
  // The explanation is the note of the title, written in the map like any note, so the user can change it
  const info = h('button', { 'data-key': 'personal-about', title: t('Opens the note of the title: what AIs use this map for and when they change it. You can edit it.'), onclick: () => { select([S.doc.root.id]); openNoteEditor(info); } }, t('🤖 AIs update this map on their own ⓘ'));
  const show = () => { for (const b of [info, button]) b.style.display = here() ? '' : 'none'; };
  show();
  api.barItem({ id: 'about', where: 'toolbar', render: () => info });
  api.barItem({ id: 'arrange', where: 'toolbar', render: () => button });
  api.on('doc', (ch) => { if (ch?.full || ch?.top) show(); });

  // ---------- Originals ----------
  async function openOriginal(x) {
    if (x.gone) { notify(t('This original was not found: {source}', { source: x.source }), 'warn'); return; }
    if (x.file) { actions.openLinkFile({ text: linkName(x.file), link: x.file }); return; }
    if (x.map && x.map !== S.ui.map) { await act('open_map', { name: x.map }); for (let k = 0; k < 40 && S.ui.map !== x.map; k++) await new Promise((ok) => { setTimeout(ok, 50); }); }
    if (!x.id) return; // The map must not be read for the personal map, or the node is in the deep layer
    for (let k = 0; k < 40 && !S.index.has(x.id); k++) await new Promise((ok) => { setTimeout(ok, 50); });
    setUI({ view: 'map' });
    await act('reveal_node', { id: x.id });
    select([x.id]);
  }
  async function openOriginals(anchor, n) {
    let list;
    try { list = await api.callTool('originals', { id: n.id }); } catch (err) { notify(err.message, 'error'); return; }
    if (list.length === 1) { openOriginal(list[0]); return; }
    openPopover(anchor, t('Originals'), (body) => {
      body.append(...list.map((x) => h('div', { class: 'list-row' }, h('button', { class: 'mini pm-src', title: x.source, onclick: () => { closePicker(); openOriginal(x); } }, x.gone ? '⚠ ' + x.source : x.file ? '📄 ' + linkName(x.file) : '🔗 ' + (x.text || x.source), x.file || x.gone ? null : h('span', { class: 'muted' }, ' ' + x.map)))));
      return () => {};
    }, { free: true });
  }

  // ---------- Which map it is ----------
  api.settingsPanel({
    render: ({ save, close }) => {
      const box = h('div', {});
      const draw = async () => {
        const name = (await api.callTool('where')).map, mine = name === S.ui.map;
        const use = async () => { if (name) await act('plugin_set', { map: name, id: 'personal', settings: { home: null } }); await save({ home: true }); close(); };
        box.replaceChildren(...[
          h('p', {}, mine ? t('This map is the personal map.') : name ? t('The personal map is “{map}”.', { map: name }) : t('There is no personal map yet. AIs make one on their own when they learn something worth keeping.')),
          h('p', { class: 'muted' }, t('Every AI gets the first levels of the personal map at the start of its work, in all maps where this extension is on. AIs add to it and rearrange it.')),
          h('div', { class: 'btns' }, ...[
            name && !mine ? h('button', { onclick: () => { close(); act('open_map', { name }); } }, t('Open it')) : null,
            mine ? null : h('button', { title: t('AIs will then read and change this map as the personal map. The contents of the maps do not change now, and you can choose another map again.'), onclick: use }, t('Use this map as the personal map')),
            name ? null : h('button', { onclick: () => { close(); askMake(); } }, t('💬 Ask AI to make one…')),
          ].filter(Boolean)),
        ].filter(Boolean));
      };
      draw().catch((err) => box.replaceChildren(h('p', { class: 'muted' }, err.message)));
      return box;
    },
  });

  return cleanup;
}

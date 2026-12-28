// Command mode (Ctrl+P): find and run context menu items, toolbar operations, and panels by typing.
// - The items are collected from the real ones, so that menus are not written twice:
// context menu of the selected node (nodeMenuItems in app/actions.js, with plugin items and submenus), panels
// (panelMenuItems),
// toolbar buttons and select fields (read from #toolbar on the screen, with plugin buttons), and items registered
// only for the command palette
// - app/yomi.js does the matching: Japanese text, romaji (Hepburn or Kunrei), and English all work (sakujo and delete
// both find the delete item)
// - Uses the common window (app/window.js). ↑↓ selects, Enter runs, Esc closes. Ctrl+P inside the terminal goes to
// the terminal
import { S, commands, h, keyHints } from '/app/core.js';
import { openWindow } from '/app/window.js';
import { nodeMenuItems, panelMenuItems } from '/app/actions.js';
import { searchKey, matchScore } from '/app/yomi.js';
import { textFor } from '/shared/t.js';

const { t } = textFor(import.meta.url);

const clean = (s) => String(s || '').replace(/^[✓　\s]+/, '').replace(/\s*▸$/, '').trim();
/**
 * Name of a button. If it is only a symbol or 1 to 2 characters, use the first phrase of its description, such as
 * "Undo" for "↶"
 */
function buttonName(el) {
  const text = clean([...el.childNodes].filter((n) => n.nodeName !== 'KBD').map((n) => n.textContent).join(''));
  const words = text.replace(/[^\p{L}\p{N}]/gu, '');
  const head = clean(String(el.title || '').split(/[（(。:：]/)[0]).slice(0, 40);
  return words.length <= 2 && head ? head : text || head;
}

function searchTermsTitle({ roma, eng }) {
  const romaji = roma.match(/[a-z0-9]+/g)?.join(' ') || t('None');
  const english = [...new Set(eng.split(' ').filter(Boolean))].join(' / ') || t('None');
  return t('Romaji {romaji}\nEnglish {english}', { romaji, english });
}

/** Collect the items available now → [{ group, label, key, on, run, sk, title }] */
function collect() {
  const out = [], seen = new Set();
  const push = (group, label, key, run, extra = '', on = false, aliases = []) => {
    if (!label || !run || seen.has(group + label)) return;
    seen.add(group + label);
    const sk = searchKey(label, extra, aliases);
    out.push({ group, label, key: key || '', on, run, sk, title: searchTermsTitle(sk) });
  };
  const addMenu = (group, it, prefix = '') => {
    if (!it || it === '-') return;
    if (it.sub) { let list = []; try { list = (it.sub() || []).filter(Boolean); } catch (err) { console.error(err); } for (const x of list) addMenu(group, x, prefix + clean(it.label) + ' › '); return; }
    push(group, prefix + clean(it.label), it.key, it.run, '', /^✓/.test(String(it.label)));
  };
  const id = (S.ui.selection || [])[0];
  if (id && S.index.has(id)) for (const it of nodeMenuItems(id)) addMenu(t('Node'), it);
  for (const it of panelMenuItems()) addMenu(t('Panels'), it);
  for (const c of commands) {
    if (c.toolbar === false && (!c.when || c.when())) push(t('Display'), c.label, '', c.run, c.title);
  }
  // Toolbar: read the buttons and select fields on the screen (same as pressing them)
  for (const el of document.querySelectorAll('#toolbar button:not(.cmdp-trigger), #toolbar select')) {
    if (el.disabled || !el.getClientRects().length) continue;
    if (el.tagName === 'SELECT') {
      const name = clean(el.title || el.options[0]?.textContent || '').replace(/…$/, '');
      for (const o of el.options) {
        if (!o.value) continue;
        push(t('Toolbar'), `${name}: ${clean(o.textContent)}`, '', () => { el.value = o.value; el.dispatchEvent(new Event('change', { bubbles: true })); }, '', o.selected && el.options[0]?.value !== '');
      }
      continue;
    }
    const aliases = el.commandLabel ? ['ja', 'en'].map((locale) => el.commandLabel.in(locale)) : [];
    push(t('Toolbar'), buttonName(el), el.querySelector('kbd')?.textContent || '', () => el.click(), el.title, el.classList.contains('on'), aliases);
  }
  return out;
}

let win = null;
export function openPalette() {
  if (win) { win.close(); return; } // Ctrl+P again closes it
  const items = collect();
  let shown = [], active = 0;
  const input = h('input', { type: 'text', class: 'cmdp-input', 'data-key': 'cmdp', placeholder: t('Search commands (e.g. delete, export)'), spellcheck: 'false', autocomplete: 'off',
    role: 'combobox', 'aria-label': t('Search commands'), 'aria-autocomplete': 'list', 'aria-controls': 'cmdp-results', 'aria-expanded': 'true' });
  const list = h('div', { class: 'cmdp-list', id: 'cmdp-results', role: 'listbox', 'aria-label': t('Matching commands') });
  const run = (it) => { win?.close(); try { it.run(); } catch (err) { console.error(err); } };
  const mark = () => {
    if (!shown.length) { input.removeAttribute('aria-activedescendant'); return; }
    const row = list.children[active];
    for (const [i, el] of [...list.children].entries()) {
      const selected = i === active;
      el.classList.toggle('active', selected);
      el.setAttribute('aria-selected', String(selected));
    }
    input.setAttribute('aria-activedescendant', row.id);
    row.scrollIntoView({ block: 'nearest' });
  };
  const draw = () => {
    const q = input.value.trim();
    shown = items.map((it, i) => ({ it, i, s: matchScore(it.sk, q) })).filter((x) => x.s >= 0).sort((a, b) => a.s - b.s || a.i - b.i).map((x) => x.it);
    active = Math.min(active, Math.max(0, shown.length - 1));
    list.replaceChildren(...(shown.length ? shown.map((it, i) => h('div', { class: 'cmdp-item', id: `cmdp-option-${i}`, title: it.title, role: 'option', onmousemove: () => { if (active !== i) { active = i; mark(); } }, onclick: () => run(it) },
      h('span', { class: 'cmdp-group' }, it.group), h('span', { class: 'cmdp-label' }, it.label),
      it.on ? h('span', { class: 'cmdp-on' }, 'ON') : null, it.key ? h('kbd', {}, it.key) : null))
      : [h('div', { class: 'muted cmdp-none' }, t('No matching commands'))]));
    mark();
  };
  input.addEventListener('input', () => { active = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); if (shown.length) { active = (active + 1) % shown.length; mark(); } }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (shown.length) { active = (active - 1 + shown.length) % shown.length; mark(); } }
    else if (e.key === 'Enter') { e.preventDefault(); if (shown[active]) run(shown[active]); }
  });
  const me = openWindow({ kind: 'dialog', cls: 'cmdp', title: t('Commands (Ctrl+P)'), awayTrigger: '.cmdp-trigger',
    content: [input, keyHints([['↑ ↓', t('Select')], ['Enter', t('Run')], ['Esc', t('Close')], [t('Search'), t('Search with Japanese, romaji, or English')]]), list],
    onClose: () => { if (win === me) win = null; } });
  win = me;
  draw();
  setTimeout(() => input.focus(), 0);
}

// Ctrl+P works everywhere, replacing print. In the terminal, it goes to the terminal, for example for the shell
// history
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'p') return;
  if (e.target instanceof Element && e.target.closest('.xterm')) return;
  e.preventDefault(); e.stopPropagation();
  openPalette();
}, true);

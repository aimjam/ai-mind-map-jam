// Replaces the browser's list of select fields (<select>) with one in the style of this app, everywhere on the
// screen.
// The <select> itself stays in use (value, onchange, optgroup, and disabled work as usual). Only on opening does
// our own list appear instead (.suggest.smenu, in the same style as the suggestions of app/suggest.js).
// Mouse: press the field to open and press again to close. Clicking an item chooses it
// Keys: Space, F4, or Alt+↓ opens. While open, ↑↓, Home, and End move, Enter chooses, Esc and Tab close, and a letter
// goes to an item that starts with it
// Fields with multiple or size are not included.
import { h } from '/app/core.js';

let cur = null; // { sel, list, items: [{opt, el}], active }

const target = (el) => (el instanceof HTMLSelectElement && !el.multiple && !(el.size > 1) && !el.disabled ? el : null);

/** Open the list of a select field from other code (instead of showPicker of the browser) */
export function openSelectMenu(sel) { if (target(sel)) { sel.focus(); open(sel); } }
function open(sel) {
  close();
  const items = [];
  const list = h('div', { class: 'suggest smenu', role: 'listbox' });
  const addOpt = (opt) => {
    if (opt.hidden) return;
    const i = items.length;
    const el = h('div', { class: 'suggest-item' + (opt.selected ? ' on' : '') + (opt.disabled ? ' disabled' : ''), role: 'option', title: opt.title || '',
      onmousedown: (e) => e.preventDefault(), // Keep the focus in the field
      onmousemove: () => { if (cur && cur.active !== i && !opt.disabled) setActive(i, false); },
      onclick: () => { if (!opt.disabled) pick(opt); } },
    h('span', { class: 'sg-check' }, opt.selected ? '✓' : ''), h('span', { class: 'sg-text' }, opt.textContent));
    items.push({ opt, el });
    list.append(el);
  };
  for (const c of sel.children) {
    if (c.tagName === 'OPTGROUP') { list.append(h('div', { class: 'smenu-group' }, c.label)); for (const o of c.children) if (o.tagName === 'OPTION') addOpt(o); }
    else if (c.tagName === 'OPTION') addOpt(c);
  }
  if (!items.length) return;
  document.body.append(list);
  cur = { sel, list, items, active: -1 };
  sel.classList.add('smenu-open');
  place();
  const si = items.findIndex((x) => x.opt.selected);
  setActive(si >= 0 ? si : 0, true);
}
function place() {
  const { sel, list } = cur;
  const r = sel.getBoundingClientRect();
  list.style.minWidth = Math.max(120, r.width) + 'px';
  list.style.maxHeight = '320px';
  const below = r.bottom + 4, hgt = list.offsetHeight;
  const up = below + hgt > innerHeight - 8 && r.top - hgt - 4 > 8;
  list.style.top = (up ? r.top - hgt - 4 : Math.max(8, Math.min(below, innerHeight - hgt - 8))) + 'px';
  list.style.left = Math.max(8, Math.min(innerWidth - list.offsetWidth - 8, r.left)) + 'px';
}
function setActive(i, scroll = true) {
  if (!cur) return;
  cur.items[cur.active]?.el.classList.remove('active');
  cur.active = i;
  const it = cur.items[i];
  if (!it) return;
  it.el.classList.add('active');
  if (scroll) it.el.scrollIntoView({ block: 'nearest' });
}
function move(d) {
  const n = cur.items.length;
  for (let k = 1, i = cur.active; k <= n; k++) { i = (i + d + n) % n; if (!cur.items[i].opt.disabled) { setActive(i); return; } }
}
function pick(opt) {
  const sel = cur.sel;
  close();
  sel.focus();
  if (opt.selected) return;
  opt.selected = true;
  sel.dispatchEvent(new Event('input', { bubbles: true }));
  sel.dispatchEvent(new Event('change', { bubbles: true }));
}
function close() {
  if (!cur) return;
  cur.list.remove();
  cur.sel.classList.remove('smenu-open');
  cur = null;
}

// Handle it in the capture phase of window: this runs before popovers close on an outside press, and keeps them open
// during work in the list
addEventListener('pointerdown', (e) => {
  if (e.target.closest?.('.smenu, .suggest')) { e.stopPropagation(); return; }
  if (cur && e.target !== cur.sel) close();
}, true);
addEventListener('mousedown', (e) => {
  const sel = target(e.target);
  if (!sel || e.button !== 0) return;
  e.preventDefault(); // Do not open the browser's list
  if (cur?.sel === sel) { close(); return; }
  sel.focus();
  open(sel);
}, true);
addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (cur) {
    if (!cur.sel.isConnected) { close(); return; }
    const k = e.key;
    const done = () => { e.preventDefault(); e.stopPropagation(); };
    if (k === 'ArrowDown') { done(); move(1); }
    else if (k === 'ArrowUp') { done(); move(-1); }
    else if (k === 'Home') { done(); setActive(0); }
    else if (k === 'End') { done(); setActive(cur.items.length - 1); }
    else if (k === 'Enter' || k === ' ') { done(); const it = cur.items[cur.active]; if (it && !it.opt.disabled) pick(it.opt); else close(); }
    else if (k === 'Escape') { done(); close(); }
    else if (k === 'Tab') close();
    else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      done();
      const n = cur.items.length, q = k.toLowerCase();
      for (let j = 1; j <= n; j++) { const i = (cur.active + j) % n; if (cur.items[i].opt.textContent.trim().toLowerCase().startsWith(q)) { setActive(i); break; } }
    }
    return;
  }
  const sel = target(e.target);
  if (!sel) return;
  if (e.key === ' ' || e.key === 'F4' || (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp'))) { e.preventDefault(); e.stopPropagation(); open(sel); }
}, true);
addEventListener('resize', close);
addEventListener('blur', close);
document.addEventListener('scroll', (e) => { if (cur && !cur.list.contains(e.target)) close(); }, true);

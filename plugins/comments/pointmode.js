// Comments to AI (plugins/comments/): comment mode, for commenting on any part of the screen.
// 💬 in the toolbar or Ctrl+@ turns it on. The cursor changes, and a click opens the usual comment window for the
// clicked part. Esc or the button ends it.
// The target depends on what was clicked. A known target is preferred, so that the AI cannot mistake it:
// a node (map, outline, table); the group, tag, or reference of a row that has a 💬 button;
// or, for any other part (display settings, buttons, panels, windows), a screen item (kind 'ui', id = place, about =
// its state when the comment was added).
// In this mode, clicks do not press buttons, enter fields, or start drags, except in the comment window, on the
// button that ends the mode, and in the terminal.
import { S, h, select } from '/app/core.js';
import { pickerOpen } from '/app/pickers.js';
import { icon } from '/app/icons.js';
import { textSources } from '/app/textplace.js';
import { oneLine } from '/shared/model.js';
import { openComments } from './pickers.js';
import { textFor } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);

const PASS = '.comment-picker, .cm-point-bar, .cm-point-toggle, .cm-send-btn, #cm-send, .xterm, .menu, .color-pop'; // Parts that work as usual even in this mode: comment window, mode buttons, terminal, and others
const VIEW_NAMES = { map: localized('Map'), outline: localized('Outline'), table: localized('Table') };
const viewName = (view) => Object.hasOwn(VIEW_NAMES, view) ? VIEW_NAMES[view] : view;
const txt = (el, n = 60) => oneLine((el?.innerText ?? el?.textContent ?? '').replace(/\s+/g, ' ').trim(), n);

let on = false, hover = null, tip = null, bar = null, raf = 0;
const listeners = [];
export const pointing = () => on;

/** Turn the mode on or off. onChange redraws the button. */
let onChange = () => {};
export function setPointModeListener(fn) { onChange = fn; }
export function togglePointMode(force) {
  const next = force === undefined ? !on : !!force;
  if (next === on) return;
  on = next;
  if (on) start(); else stop();
  onChange(on);
  document.querySelectorAll('.cm-point-toggle').forEach((b) => b.classList.toggle('on', on)); // 💬 in the toolbar and window headings
}

function start() {
  document.body.classList.add('cm-pointing');
  tip = h('div', { class: 'cm-point-tip hidden' });
  bar = h('div', { class: 'cm-point-bar' }, localized('💬 Comment mode: Click an item to comment'),
    h('span', { class: 'muted' }, localized('Click a node, tag, reference, control, or panel')),
    h('button', { class: 'mini', onclick: () => togglePointMode(false) }, localized('Exit (Esc)')));
  document.body.append(tip, bar);
  const add = (type, fn) => { document.addEventListener(type, fn, true); listeners.push([type, fn]); };
  add('pointerdown', block); add('mousedown', block); add('dblclick', block); add('click', onClick);
  add('pointermove', onMove); add('keydown', onKey);
}
function stop() {
  for (const [type, fn] of listeners.splice(0)) document.removeEventListener(type, fn, true);
  document.body.classList.remove('cm-pointing');
  setHover(null);
  tip?.remove(); bar?.remove(); tip = bar = null;
}

const passes = (e) => !(e.target instanceof Element) || !!e.target.closest(PASS);
// Prevent the usual effect of the click, including other handlers on the document
function block(e) { if (passes(e)) return; e.preventDefault(); e.stopImmediatePropagation(); }
function onClick(e) {
  if (passes(e)) return;
  block(e);
  const t = resolve(e.target);
  if (!t) return;
  setHover(null);
  if (t.kind === 'node') {
    if (!(S.ui.selection || []).includes(t.id) || S.ui.selection.length > 1) select([t.id]);
    openComments(t.el, { kind: 'node' });
  } else openComments(t.el, t.kind === 'ui' ? { kind: 'ui', id: t.id, label: t.label, about: t.about } : { kind: t.kind, id: t.id });
}
function onKey(e) {
  if (e.key !== 'Escape' || e.isComposing || pickerOpen()) return; // If a window is open, close it first
  e.preventDefault(); e.stopImmediatePropagation();
  togglePointMode(false);
}
function onMove(e) {
  if (raf) return;
  const target = e.target, x = e.clientX, y = e.clientY;
  raf = requestAnimationFrame(() => {
    raf = 0;
    if (!on) return;
    const t = target instanceof Element && !target.closest(PASS) ? resolve(target) : null;
    setHover(t?.el || null);
    if (!t) { tip.classList.add('hidden'); return; }
    tip.replaceChildren(icon('comment'), ' ' + (t.kind === 'node' ? localized('Node “{name}”', { name: oneLine(S.index.get(t.id)?.node.text || '', 24) }) : t.kind === 'ui' ? t.id : t.name));
    tip.classList.remove('hidden');
    tip.style.left = Math.min(x + 14, innerWidth - tip.offsetWidth - 8) + 'px';
    tip.style.top = Math.min(y + 18, innerHeight - tip.offsetHeight - 8) + 'px';
  });
}
function setHover(el) {
  if (hover === el) return;
  hover?.classList.remove('cm-hover');
  hover = el;
  el?.classList.add('cm-hover');
}

// ---------- From the clicked place to the target ----------
const KIND_NAME = { group: localized('Group'), attr: localized('Tag'), ref: localized('Reference') };
export function resolve(el) {
  if (!el || !document.body.contains(el)) return null;
  // Node (map, outline, table)
  const n = el.closest('#stage [data-id]');
  if (n && S.index.has(n.dataset.id)) return { kind: 'node', id: n.dataset.id, el: n };
  // Row of a group, tag, or reference: the innermost element that contains exactly one 💬 button (data-cm-kind)
  for (let a = el; a && a !== document.body; a = a.parentElement) {
    const list = a.querySelectorAll('[data-cm-kind]');
    if (!list.length) continue;
    if (list.length === 1 && a.getBoundingClientRect().height <= 160) {
      const b = list[0];
      return { kind: b.dataset.cmKind, id: b.dataset.cmId, el: a, name: localized('{kind} “{name}”', { kind: KIND_NAME[b.dataset.cmKind] ?? '', name: oneLine(b.dataset.cmName || b.dataset.cmId, 30) }) };
    }
    break; // Clicked outside the row, for example on a heading
  }
  return screenItem(el);
}

/**
 * Screen item: place (id), name (label), and its state when the comment was added (about, with clues for finding the
 * code).
 */
function screenItem(el) {
  const control = el.closest('input, select, textarea, button, a, summary');
  const row = (control || el).closest('label, .list-row, .tag-row, .attr-row, .def-row, .sc-row, tr, li');
  const item = row && row.getBoundingClientRect().height <= 120 ? row : control || el;
  const where = placeOf(item);
  const label = itemLabel(item, control, el, where);
  const id = (where ? where + ' > ' : '') + label;
  // State when the comment was added, kept separately for each item. send.js sends each as a tag inside
  // <screen-item>.
  const note = item.closest('.win')?.querySelector(':scope > .win-note');
  const selId = item.closest('#inspector') && (S.ui.selection || []).length === 1 ? S.ui.selection[0] : null;
  const about = {
    where: where || localized('Screen'), item: label,
    part: control ? kindOf(control) : partName(el) || '',
    ...(control ? valueOf(control) : {}),
    tooltip: oneLine(control?.title || item.title || '', 200),
    placeholder: oneLine(control?.placeholder || '', 120),
    windowNote: note ? txt(note, 200) : '',
    ...(selId ? { node: { id: selId, text: oneLine(S.index.get(selId)?.node.text || '', 60) } } : {}),
    code: clues(el),
    texts: textSources(control || el),
  };
  return { kind: 'ui', id: oneLine(id, 280), label, about, el: item };
}
function kindOf(c) {
  if (c.tagName === 'BUTTON' || c.tagName === 'A' || c.tagName === 'SUMMARY') return localized('Button');
  if (c.tagName === 'SELECT') return localized('Select field');
  if (c.type === 'checkbox') return localized('Checkbox');
  return localized('Input field');
}
/**
 * Current value { value, lines }, or {} without one. Line breaks stay, since they can matter in lists with one entry
 * per line. Up to 20 lines.
 */
function valueOf(c) {
  if (c.tagName === 'SELECT') return { value: c.selectedOptions[0]?.textContent || c.value || '' };
  if (c.type === 'checkbox' || c.type === 'radio') return { value: c.checked ? 'ON' : 'OFF' };
  if (c.tagName === 'INPUT' || c.tagName === 'TEXTAREA') {
    const lines = String(c.value || '').split(/\r?\n/);
    return lines.length > 1 ? { value: lines.slice(0, 20).map((l) => oneLine(l, 120)).join('\n'), lines: lines.length } : { value: oneLine(c.value || '', 300) };
  }
  return {};
}
const INPUT_NAMES = {
  checkbox: localized('Checkbox'),
  radio: localized('Radio button'),
  color: localized('Color field'),
  range: localized('Slider'),
  number: localized('Number field'),
  date: localized('Date field'),
  file: localized('File field'),
};
/** Kind of an element without text, such as an input, color sample, or image. */
function partName(x) {
  if (!x?.tagName) return '';
  const t = x.tagName.toUpperCase();
  if (t === 'TEXTAREA') return localized('Multiline field');
  if (t === 'INPUT') return INPUT_NAMES[x.type] ?? localized('Input field');
  if (t === 'SELECT') return localized('Select field');
  if (x.classList.contains('swatch')) return localized('Color swatch') + (x.title ? ' ' + x.title : '');
  if (x.classList.contains('cpick')) return localized('Color dot');
  if (t === 'BUTTON' || t === 'A' || t === 'SUMMARY' || x.getAttribute('role') === 'button') return localized('Button');
  if (t === 'IMG') return localized('Image');
  if (t === 'CANVAS' || t === 'SVG' || x.closest?.('svg')) return localized('Diagram');
  return '';
}
/**
 * Sources for the name, in order: the item's text; a label, heading, or name before it plus the kind of element; then
 * aria-label, label, title, or placeholder;
 * then the empty area of a named place, without text or elements. An item always gets some name.
 */
function itemLabel(item, control, el, where) {
  const isField = (x) => /^(TEXTAREA|INPUT|SELECT)$/.test(x?.tagName);
  const t = !isField(item) ? txt(item) : '';
  if (t) return t;
  const c = control || el;
  if (c.closest('#stage') && !control) return localized('{view} background', { view: viewName(S.ui.view) || localized('Screen') });
  const named = oneLine(c.getAttribute?.('aria-label') || (c.labels?.[0] ? txt(c.labels[0], 40) : '') || c.title || c.placeholder || '', 50);
  const near = headingNear(c);
  const kind = partName(el) || partName(c);
  if (kind) return oneLine(near || named ? localized('{name} {kind}', { name: near || named, kind }) : kind, 60) + (named && near && named !== near ? localized(' ({name})', { name: named }) : '');
  if (named) return named;
  return localized('Empty area in {where}', { where: where.split(' > ').pop() || localized('Screen') });
}
/** Label or name just before the element: a heading such as h3 before it or an ancestor, or earlier text on the same row. */
function headingNear(el) {
  for (let a = el, i = 0; a && a !== document.body && i < 4; a = a.parentElement, i++) {
    if (a !== el && a.matches('.win, #left, #inspector, #toolbar, #stage, #ai')) break; // Do not use text outside the window or panel as a name
    const hd = headingBefore(a);
    if (hd) return hd;
    for (let p = a.previousElementSibling, j = 0; p && j < 3; p = p.previousElementSibling, j++) {
      if (p.matches('input, select, textarea, button')) continue;
      if (p.matches('p, .win-note, .pop-grip, .pop-head, .key-hint') || p.classList.contains('muted')) continue; // Descriptions are not names. They go to the window note in about.
      const s2 = txt(p, 40);
      if (s2 && s2.length <= 24) return s2; // Only short text that looks like a name
    }
  }
  return '';
}
/**
 * Clues for finding the code: tag name, id, class, and data-key from the clicked element outward, up to 4 levels,
 * such as div.cm-preset-guide > textarea[data-key="note"].
 */
function clues(el) {
  const SKIP = new Set(['cm-hover', 'on', 'selected', 'hidden', 'moved', 'dragging', 'grow', 'muted']);
  const desc = (x) => {
    const cls = [...x.classList].filter((c) => !SKIP.has(c)).slice(0, 4).join('.');
    const key = x.dataset?.key ? `[data-key="${x.dataset.key}"]` : '';
    const nm = x.getAttribute('name') ? `[name="${x.getAttribute('name')}"]` : '';
    return x.tagName.toLowerCase() + (x.id ? '#' + x.id : '') + (cls ? '.' + cls : '') + key + nm;
  };
  const chain = [];
  for (let a = el, i = 0; a && a !== document.body && chain.length < 4 && i < 10; a = a.parentElement, i++) {
    if (a === el || a.id || a.dataset?.key || [...a.classList].some((c) => !SKIP.has(c))) chain.push(desc(a));
  }
  return chain.reverse().join(' > ');
}
/** Place as text: panel, tab, window, and heading, from the outside in. */
function placeOf(el) {
  const parts = [];
  for (let a = el; a && a !== document.body; a = a.parentElement) {
    const head = headingBefore(a);
    if (head) parts.push(head);
    if (a.tagName === 'DETAILS') { const s = a.querySelector(':scope > summary'); if (s && !s.contains(el)) parts.push(txt(s, 30)); }
    if (a.classList.contains('win')) parts.push(localized('“{name}” dialog', { name: txt(a.querySelector(':scope > .pop-head .win-title'), 40) })); // Common window (app/window.js)
    if (a.id === 'left') parts.push(localized('Left panel, “{name}” tab', { name: txt(a.querySelector('.tab.on'), 20) }));
    else if (a.id === 'inspector') parts.push(localized('Right panel'));
    else if (a.id === 'toolbar') parts.push(localized('Toolbar'));
    else if (a.id === 'stage') parts.push(localized('{name} view', { name: viewName(S.ui.view) }));
    else if (a.id === 'ai') parts.push(localized('AI panel'));
    else if (a.id === 'banner') parts.push(localized('Notification bar'));
  }
  return [...new Set(parts.reverse())].join(' > ');
}
/** Heading before a section (h3 and others), found by going back within the same parent. */
function headingBefore(a) {
  for (let p = a.previousElementSibling, i = 0; p && i < 30; p = p.previousElementSibling, i++) {
    if (/^H[1-4]$/.test(p.tagName) || p.classList.contains('pop-label')) return txt(p, 30);
  }
  return '';
}

// Shared control for choosing one of several buttons that show their values ("Recall" and "Arrange" in the Filter tab).
// Sliders without marks do not show the result until they are moved, so they are not used (W11 in docs/UI_RULES.md)
import { h, filterStats, S } from '/app/core.js';
import { setText } from '/app/textplace.js';
import { textFor } from '/shared/t.js';

const { tn } = textFor(import.meta.url);

/**
 * Row of buttons. list: [[value, button text, description]], cur: current value (undefined if none), pick(value).
 * over(value | undefined): the pointer entered a button (undefined when it leaves). key: start of data-key.
 *
 */
export function choices(key, list, cur, pick, over = null) {
  return h('span', { class: 'rc-choices' }, list.map(([v, text, title]) => h('button', { class: 'mini' + (v === cur ? ' on' : ''), 'aria-pressed': String(v === cur), 'data-key': `${key}-${v}`, title: title || '', onclick: () => pick(v),
    ...(over ? { onpointerenter: () => over(v), onpointerleave: () => over() } : {}) }, text)));
}
/** One named row (name on the left, contents on the right) */
export const pickRow = (name, body, title = '') => h('div', { class: 'rc-pick', title }, h('span', { class: 'rc-name' }, name), body);

/** Number of results with that filter, counted like the actual display, including branch filters */
function countWith(filter) {
  const { filter: f } = S.ui, { shown, former } = S;
  S.ui.filter = filter; S.shown = new Set(); S.former = new Map(); // Replaced only while counting (nothing is drawn meanwhile)
  try { return filterStats()?.matched ?? 0; } finally { S.ui.filter = f; S.shown = shown; S.former = former; }
}
/**
 * One line that shows the result before pressing. set(text, filter) shows "text → N results", and set() restores the
 * original text
 */
export function hintLine(idle) {
  const el = h('div', { class: 'rc-hint', role: 'status' }, idle);
  let turn = 0;
  const set = (text, filter) => {
    const now = ++turn;
    el.classList.toggle('on', !!text);
    setText(el, text || idle);
    if (text) requestAnimationFrame(() => { if (now === turn && el.isConnected) setText(el, tn('{choice} → {count} results', countWith(filter), { choice: text })); });
  };
  return { el, set };
}

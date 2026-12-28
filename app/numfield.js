// Makes numeric inputs convenient. While focused:
// - The mouse wheel and ↑↓ change the value (10 times as much with Shift)
// - − and ＋ buttons appear to the right
// Works only if the value is a number, or the defined type is a number. Text values are left alone.
// The wheel affects only the focused field, so that scrolling a list does not change values by mistake.
import { h } from '/app/core.js';
import { textFor } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);

export const isNumText = (s) => /^-?\d+(\.\d+)?$/.test(String(s ?? '').trim());
const decimals = (x) => { const s = String(x); const i = s.indexOf('.'); return i < 0 ? 0 : s.length - i - 1; };

/**
 * Step: step of the definition first, otherwise by the decimal places (0.8 → 0.1, 0.25 → 0.01). Integers use 1, but
 * values from 0 to 1 count as weights and use 0.1
 */
export function stepOf(text, def) {
  if (Number(def?.step) > 0) return Number(def.step);
  const t = String(text ?? '').trim(), d = decimals(t);
  if (d > 0) return Number((10 ** -d).toFixed(d));
  return Math.abs(Number(t) || 0) <= 1 ? 0.1 : 1;
}

/**
 * Returns an element that wraps the input.
 * @param {HTMLInputElement} input
 * @param {{def?: object, onStep?: (value:number)=>void}} opt onStep is called on every change (the caller saves)
 */
export function numField(input, { def = {}, onStep } = {}) {
  let step = null; // Keep the same step while focused, so that it does not jump at 1.9 → 2
  const numeric = () => isNumText(input.value) || (['number', 'percent', 'bar'].includes(def.type) && input.value.trim() === '');
  const bump = (dir, big) => {
    if (!numeric()) return false;
    if (step === null) step = stepOf(input.value, def);
    const st = step * (big ? 10 : 1);
    const d = Math.max(decimals(step), decimals(input.value.trim()));
    let next = Number(((Number(input.value) || 0) + dir * st).toFixed(d));
    if (typeof def.min === 'number') next = Math.max(def.min, next);
    if (typeof def.max === 'number') next = Math.min(def.max, next);
    input.value = String(next);
    onStep?.(next);
    return true;
  };
  const btn = (label, dir, title) => h('button', {
    type: 'button', class: 'nf-btn', tabindex: -1, title,
    onpointerdown: (e) => e.preventDefault(), // Keep the focus in the field
    onclick: (e) => { e.stopPropagation(); input.focus(); bump(dir, e.shiftKey); },
  }, label);
  const wrap = h('span', { class: 'numfield' }, input, h('span', { class: 'nf-btns' }, btn('−', -1, localized('Decrease (↓ / scroll wheel)')), btn('＋', 1, localized('Increase (↑ / scroll wheel)'))));
  const mark = () => wrap.classList.toggle('is-num', numeric());
  input.addEventListener('input', () => { step = null; mark(); });
  input.addEventListener('blur', () => { step = null; });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229 || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    if (bump(e.key === 'ArrowUp' ? 1 : -1, e.shiftKey)) { e.preventDefault(); e.stopPropagation(); }
  });
  input.addEventListener('wheel', (e) => {
    if (document.activeElement !== input || !e.deltaY) return;
    if (bump(e.deltaY < 0 ? 1 : -1, e.shiftKey)) { e.preventDefault(); e.stopPropagation(); }
  }, { passive: false });
  input.autocomplete = 'off';
  mark();
  return wrap;
}

/** Save together after a pause, because saving every step would fragment the undo history */
export function debounced(fn, ms = 350) {
  let timer = null, last = null;
  const run = () => { if (timer) { clearTimeout(timer); timer = null; fn(...last); } };
  const f = (...args) => { last = args; clearTimeout(timer); timer = setTimeout(run, ms); };
  f.flush = run;                                         // Run now without waiting
  f.cancel = () => { clearTimeout(timer); timer = null; }; // Cancel the pending call
  return f;
}

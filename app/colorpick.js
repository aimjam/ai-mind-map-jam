// Small window for choosing a color, opened from ● on the chips of tags, attributes, and groups.
// Clicking a common color chooses it, and another field allows any color. Tags can also return to the default color.
// The frame, heading, moving, Esc, and closing on an outside click come from app/window.js, shared by all windows
import { h, PALETTE, S, act, TAG_COLOR, systemLabel, systemValue } from '/app/core.js';
import { openWindow, placeNear } from '/app/window.js';
import { isSystemKey } from '/shared/model.js';
import { textFor } from '/shared/t.js';

const { t } = textFor(import.meta.url);
/** Default color of system tags (the same as the gray --text-sub of chips on nodes) */
export const SYS_TAG_COLOR = '#64748b';

let win = null;
const COLORS = [...PALETTE, '#64748b', '#334155'];
const norm = (c) => String(c || '').toLowerCase();

/**
 * @param {HTMLElement} anchor shown below this element
 * @param {{color?:string, title?:string, onPick:(c:string)=>void, onReset?:()=>void}} opt
 */
export function openColorPicker(anchor, { color, title = t('Choose a color'), onPick, onReset }) {
  closeColorPicker();
  const pick = (c) => { closeColorPicker(); onPick(c); };
  const content = h('div', { class: 'pop-body' },
    h('div', { class: 'swatches' }, COLORS.map((c) => h('button', { class: 'swatch' + (norm(c) === norm(color) ? ' on' : ''), style: { background: c }, title: c, onclick: () => pick(c) }))),
    h('div', { class: 'list-row' },
      h('label', { class: 'muted cp-other' }, t('More colors'), h('input', { type: 'color', value: color || '#6366f1', onchange: (e) => pick(e.target.value) })),
      onReset ? h('button', { class: 'mini', onclick: () => { closeColorPicker(); onReset(); } }, t('Reset to default color')) : null));
  const me = openWindow({ kind: 'popover', cls: 'color-pop', title, content, closeOnAway: true, onClose: () => { if (win === me) win = null; }, onReset: () => placeNear(me.w, anchor) });
  win = me;
  placeNear(me.w, anchor);
}
/**
 * Square color button that opens the window above. All color settings use this form
 * @param {{color?:string, title?:string, onPick:(c:string)=>void, onReset?:()=>void, cls?:string, content?:any[]}}
 * opt
 */
export function colorButton({ color, title = t('Color'), onPick, onReset, cls = '', content = [] }) {
  return h('button', { type: 'button', class: 'color-btn ' + cls, style: color ? { '--sw': color } : null, title: title + t(' (click to choose)'),
    onclick: (e) => { e.stopPropagation(); openColorPicker(e.currentTarget, { color, title, onPick, onReset }); } }, ...content);
}
/**
 * Round color dot that opens the color window, placed to the left of tag names and choice values.
 * It is a span, so that it can be inside a button, and does not pass its click to the outside.
 * Without color, it is an empty dashed circle (no color chosen yet).
 * @param {{color?:string, fallback?:string, title?:string, onPick:(c:string)=>void, onReset?:()=>void, cls?:string}}
 * opt
 */
export function colorDot({ color, fallback, title = t('Color'), onPick, onReset, cls = '' }) {
  const open = (e) => { e.preventDefault(); e.stopPropagation(); openColorPicker(e.currentTarget, { color: color || fallback, title, onPick, onReset }); };
  return h('span', { class: 'cpick ' + (color ? '' : 'empty ') + cls, role: 'button', tabindex: 0, style: color ? { background: color } : null,
    title: title + (onReset ? t(' (click to choose or reset to default)') : t(' (click to choose)')),
    onpointerdown: (e) => e.stopPropagation(), onclick: open,
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') open(e); } });
}
/** Color dot of a tag (its color in the whole map) */
export function tagColorDot(key, cls = '') {
  const def = S.doc?.schema?.attrs?.[key] || {};
  return colorDot({ color: def.color || (isSystemKey(key) ? SYS_TAG_COLOR : TAG_COLOR), title: t('Color of {value1} across the map', { value1: systemLabel(key) }), cls,
    onPick: (c) => act('define_attr', { key, color: c }), onReset: def.color ? () => act('define_attr', { key, color: null }) : null });
}
/**
 * Color dot of a choice value, to the left of its field, or null if the tag has no choices.
 * Without a value yet, an invisible dot keeps the position.
 */
export function valueColorDot(key, value) {
  const def = S.doc?.schema?.attrs?.[key];
  if (def?.type !== 'select') return null;
  if (value == null || value === true || value === '' || Array.isArray(value)) return h('span', { class: 'cpick spacer' });
  const v = String(value), c = def.optionColors?.[v];
  const set = (x) => act('define_attr', { key, optionColors: { [v]: x } });
  return colorDot({ color: c, fallback: def.color || TAG_COLOR, title: t('Color when {value1} is {value2}', { value1: systemLabel(key), value2: systemValue(key, v) }), onPick: set, onReset: c ? () => set(null) : null });
}
export function closeColorPicker() { win?.close(); }

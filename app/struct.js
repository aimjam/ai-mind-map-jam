// Arrange (screen part): the Arrange section of the left panel, and the buttons and context menu of groups on the map.
// Uses levels and nest of the sort order (S.ui.sort). shared/struct.js does the calculations, and visibleTree in
// app/core.js builds the tree. Map data does not change
import { S, h, act, service, select, setUI, settleFilter, rememberFilter, allAttrKeys, structCtx, structOn, setStructClosed, systemDescription, systemLabel, visibleTree, tagPath } from '/app/core.js';
import { SYSTEM_TAGS, BRANCH_KEY } from '/shared/model.js';
import { structLevels, scalesOf, mergeConds } from '/shared/struct.js';
import { hasDateRange, withDateRange } from '/shared/recall.js';
import { choices, pickRow } from '/app/choices.js';
import { textFor } from '/shared/t.js';

const { t, tn } = textFor(import.meta.url);

const MAX_LEVELS = 5;
const BASE = [['updatedAt', t('Time updated')], ['createdAt', t('Time created')], ['branch', t('Original branch')]];
const levels = () => structLevels(S.ui.sort);

// ---------- Return to the previous display (remembered only while this page is open) ----------
const past = [];
const keep = () => { past.push({ map: S.ui.map, filter: S.ui.filter || null, sort: S.ui.sort || null }); if (past.length > 30) past.shift(); };
function back() {
  while (past.length && past[past.length - 1].map !== S.ui.map) past.pop(); // Do not return to the display of another map
  const p = past.pop();
  if (p) setUI({ filter: p.filter, sort: p.sort }, { type: 'sort', levels: p.sort?.levels || null });
}

function setLevels(list, patch = {}) {
  keep();
  const { levels: _l, ...rest } = { ...(S.ui.sort || {}), ...patch };
  const next = list.length ? { ...rest, levels: list } : rest;
  if (!list.length) delete next.nest;
  setUI({ sort: Object.keys(next).length ? next : null, ...(list.length ? {} : { structClosed: [] }) }, { type: 'sort', levels: list });
}
const setLevel = (i, p) => setLevels(levels().map((l, j) => (j === i ? { ...l, ...p } : l)));
const info = (l) => { const c = structCtx(); return scalesOf(l, c.all, c.attrsOf); };
/** The level with another scale (null at the end of the list). step: +1 = finer, -1 = coarser */
function shifted(i, step) {
  const l = levels()[i], s = l && info(l), to = s?.list[s.pos + step];
  return to ? { i, scale: to[0], name: to[1] } : null;
}
/**
 * Show only this group (together with the conditions of the outer groups). For a time, also switch to the next finer
 * scale
 */
function narrow(v) {
  const finer = info(levels()[v.group.level]).kind === 'time' ? shifted(v.group.level, 1) : null;
  keep();
  const f = S.ui.filter || {}, dated = hasDateRange(v.group.conds); // For a time group, use the overlap with the current "When" condition (there is only one date condition)
  const next = settleFilter(mergeConds(dated ? withDateRange(f, S.index.get(f.near?.id)?.node) : f, v.group.conds));
  const sort = finer ? { ...S.ui.sort, levels: S.ui.sort.levels.map((l, j) => (j === finer.i ? { ...l, scale: finer.scale } : l)) } : S.ui.sort;
  setUI({ filter: next, sort }, { type: 'filter', filter: next });
  rememberFilter(next);
}

// ---------- Groups on the map ----------
/** Buttons that appear when hovering over a group */
export function groupActions(v) {
  const coarse = shifted(v.group.level, -1), fine = shifted(v.group.level, 1), scaled = info(levels()[v.group.level] || {}).list?.length;
  return [
    scaled ? { label: t('Coarser'), menu: coarse && t('Use a coarser scale ({scale})', { scale: coarse.name }), title: coarse ? t('Group this level by {scale}', { scale: coarse.name }) : t('This is the coarsest scale'), disabled: !coarse, run: () => setLevel(coarse.i, { scale: coarse.scale }) } : null,
    scaled ? { label: t('Finer'), menu: fine && t('Use a finer scale ({scale})', { scale: fine.name }), title: fine ? t('Group this level by {scale}', { scale: fine.name }) : t('This is the finest scale'), disabled: !fine, run: () => setLevel(fine.i, { scale: fine.scale }) } : null,
    { label: t('Only this'), menu: t('Show only this group'), title: t('Show only this group (a time group also switches to the next finer scale). Return with Back in the left panel.'), run: () => narrow(v) },
  ].filter(Boolean);
}
const groupNodes = (v) => v.group.ids.map((id) => S.index.get(id)?.node).filter(Boolean);
export const groupMenuItems = (v) => [
  { label: tn('Select {count} nodes in this group', v.group.ids.length), run: () => select(v.group.ids) },
  service('knowledge') ? { label: tn('Combine {count} nodes in this group into knowledge…', v.group.ids.length), run: () => service('knowledge').make(groupNodes(v)) } : null,
  ...groupActions(v).filter((a) => !a.disabled).map((a) => ({ label: a.menu, run: a.run })),
  '-',
  { label: v.collapsed ? t('Expand') : t('Collapse'), run: () => setStructClosed([v.node.id], !v.collapsed) },
  { label: t('Stop arranging (return to the original branches)'), run: () => setLevels([]) },
];
/** Expand and Collapse in the toolbar. While arranged, they open and close the innermost groups (this screen only) */
export function foldAll(closed) {
  if (!structOn()) return act('set_collapsed', closed ? { depth: 1 } : { collapsed: false });
  const ids = [];
  if (closed) (function rec(v) { if (v.group?.level === levels().length - 1) ids.push(v.node.id); v.children.forEach(rec); })(visibleTree());
  return closed ? setStructClosed(ids, true) : setUI({ structClosed: [] });
}

// ---------- Arrange section of the left panel ----------
function byOptions(cur) {
  const keys = allAttrKeys().map(([k]) => k), opt = (v, l, title) => h('option', { value: v, selected: v === cur, title: title || '' }, l);
  return [
    BASE.map(([v, l]) => opt(v, l)),
    keys.length ? h('optgroup', { label: t('Tags and attributes') }, keys.map((k) => opt('attr:' + k, tagPath(k)))) : null,
    h('optgroup', { label: t('System (automatic)') }, SYSTEM_TAGS.filter((k) => k !== BRANCH_KEY).map((k) => opt('attr:' + k, systemLabel(k), systemDescription(k)))),
  ];
}
function levelRow(l, i, all) {
  const s = info(l);
  const desc = l.dir ? l.dir === 'desc' : s.kind === 'time';
  const swap = (j) => setLevels(all.map((x, k) => (k === i ? all[j] : k === j ? all[i] : x)));
  return h('div', { class: 'st-level', style: { marginLeft: i * 8 + 'px' } },
    h('select', { 'aria-label': t('Level {level}', { level: i + 1 }), 'data-key': 'st-by-' + i, onchange: (e) => setLevels(all.map((x, k) => (k === i ? { by: e.target.value } : x))) }, byOptions(l.by)),
    h('div', { class: 'list-row' }, h('span', { class: 'muted small grow' }, t('Level {level}', { level: i + 1 })),
      h('button', { class: 'mini', disabled: i === 0, title: t('Swap with the outer level'), onclick: () => swap(i - 1) }, '↑'),
      h('button', { class: 'mini', disabled: i === all.length - 1, title: t('Swap with the inner level'), onclick: () => swap(i + 1) }, '↓'),
      h('button', { class: 'mini', title: t('Reverse the order of the groups'), onclick: () => setLevel(i, { dir: desc ? 'asc' : 'desc' }) }, s.kind === 'time' ? (desc ? t('Newest first') : t('Oldest first')) : '⇅'),
      h('button', { class: 'mini', title: t('Remove this level'), onclick: () => setLevels(all.filter((_, k) => k !== i)) }, '×')),
    s.list.length ? pickRow(t('Scale'), choices('st-scale-' + i, s.list, s.list[s.pos][0], (v) => setLevel(i, { scale: v }))) : null);
}
/** Candidate for the next level that is not used yet: time, then the most common tag, then the original branch */
function nextLevel(all) {
  const used = new Set(all.map((l) => l.by));
  const tags = allAttrKeys().slice().sort((a, b) => b[1] - a[1]).map(([k]) => 'attr:' + k);
  return { by: ['updatedAt', ...tags, 'branch'].find((b) => !used.has(b)) || 'branch' };
}
export function structSection() {
  const all = levels(), canBack = past.some((p) => p.map === S.ui.map);
  return h('div', { class: 'field rc-box' },
    h('div', { class: 'list-row' }, h('span', { class: 'flabel grow', title: t('Shows the nodes arranged by the chosen elements and scales (map data does not change)') }, t('Arrange')),
      canBack ? h('button', { class: 'mini', title: t('Return to the previous filter and arrangement'), onclick: back }, t('← Back')) : null,
      all.length ? h('button', { class: 'mini', title: t('Return to the original branches'), onclick: () => setLevels([]) }, t('Stop')) : null),
    all.length ? null : h('p', { class: 'muted small' }, t('Example: time → tag, or tag → time. Upper levels become the outer groups.')),
    all.map((l, i) => levelRow(l, i, all)),
    h('div', { class: 'btns' }, h('button', { class: 'mini', 'data-key': 'st-add', disabled: all.length >= MAX_LEVELS, onclick: () => setLevels([...all, nextLevel(all)]) }, all.length ? t('+ Add level') : t('+ Start arranging'))),
    all.length ? h('label', { class: 'check', title: t('Within a group, use the original parents and children (or the closest ancestor if some are missing)') },
      h('input', { type: 'checkbox', checked: S.ui.sort?.nest !== false, onchange: (e) => setLevels(all, { nest: e.target.checked ? undefined : false }) }), t('Keep parents and children together within groups')) : null);
}

// Recall (screen part): the Recall section of the left panel, the check before changing deep nodes (return them to the
// surface), and "Recall from here" in the context menu.
// Uses deep, near, and limit of the filter (S.ui.filter) and its date condition (when and span, or a start and end).
// shared/recall.js does the calculations, and setDoc in app/core.js inserts deep branches.
// The memory plugin provides deep branches through service('deepNodes'): { load() → [branches], restore(branch ID,
// parent ID) }. Maps with the plugin off have no deep layer
import { S, h, on, setUI, service, selectedNodes, spanText, minutesText, settleFilter, rememberFilter, firstSelected, setCallGuard, regraft, filterTarget } from '/app/core.js';
import { askConfirm } from '/app/dialog.js';
import { debounced } from '/app/numfield.js';
import { choices, pickRow, hintLine } from '/app/choices.js';
import { oneLine, BRANCH_IDS } from '/shared/model.js';
import { textFor, localizedError } from '/shared/t.js';
import { WHEN_SPAN, ymd, minuteOf, hasTime, addMinutes, minutesBetween, spanMinutes, dateBasis, dateWindow, hasDateRange, daysBetween, midDay } from '/shared/recall.js';

const { t: localized, tn } = textFor(import.meta.url);

// ---------- Changing deep nodes ----------
// Deep nodes are copies inserted for display and cannot be changed as they are. After a confirmation, their branch
// returns to its original place (the surface), and then the change continues
const CHANGES = new Set(['add_node', 'add_outline', 'update_node', 'move_node', 'split_node', 'merge_nodes', 'set_meta', 'sort_children', 'balance_sides', 'create_group', 'update_group', 'add_relation', 'comment_node', 'remove_comment', 'delete_node', 'set_collapsed', 'reveal_node', 'batch']);
const SKIP = new Set(['attrs', 'text', 'note', 'link', 'value', 'vector', 'style', 'children']); // Skip contents (values can contain IDs of originals)
function deepIn(v, out = new Set()) {
  if (typeof v === 'string') { if (S.deepIds.has(v)) out.add(v); }
  else if (Array.isArray(v)) v.forEach((x) => deepIn(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (!SKIP.has(k)) deepIn(x, out);
  return out;
}
/** Wait until the nodes are back on the surface (arrived in the map) */
const waitLive = (ids) => new Promise((resolve) => {
  const done = () => ids.every((id) => S.index.has(id) && !S.deepIds.has(id));
  if (done()) { resolve(true); return; }
  const off = on('doc', () => { if (done()) { off(); clearTimeout(t); resolve(true); } });
  const t = setTimeout(() => { off(); resolve(done()); }, 5000);
});
/** After a confirmation, return the branches of deep nodes to their original places. Returns true if they were returned */
export async function restoreDeep(ids) {
  const roots = [];
  const need = (id) => { // If the parent branch is deep too, return it first
    const root = S.deepRoots.get(id);
    if (!root || roots.includes(root)) return;
    const p = S.index.get(root)?.parent;
    if (p && S.deepIds.has(p.id)) need(p.id);
    roots.push(root);
  };
  ids.forEach(need);
  if (!roots.length) return true;
  const count = [...S.deepRoots.values()].filter((r) => roots.includes(r)).length, first = S.index.get(roots[0]).node;
  const name = oneLine(first.text, 40);
  const message = roots.length > 1 ? localized('“{name}” and others ({branches} branches, {count} nodes) are in the deep layer.\nReturn them to their original places on the surface and continue?', { name, branches: roots.length, count })
    : tn('The branch “{name}” ({count} nodes) is in the deep layer.\nReturn it to its original place on the surface and continue?', count, { name });
  if (!await askConfirm(localized('Return deep nodes to the surface'), message, localized('Return and continue'))) return false;
  for (const root of roots) {
    const svc = service('deepNodes');
    if (!svc) throw localizedError(localized('The Memory layers extension is off, so nodes cannot return to the surface'));
    await svc.restore(root, S.index.get(root)?.parent?.id);
    if (!await waitLive([root])) throw localizedError(localized('Could not confirm that the nodes returned to the surface. Try again.'));
  }
  return true;
}
/**
 * Convert a position to the real order without the inserted deep branches (index for adding and moving counts the order
 * shown on the screen)
 */
function fixIndex(tool, a) {
  if (!['add_node', 'move_node'].includes(tool) || typeof a?.index !== 'number' || !a.parentId) return a;
  const kids = S.index.get(a.parentId)?.node.children || [];
  const n = kids.slice(0, a.index).filter((c) => S.deepIds.has(c.id)).length;
  return n ? { ...a, index: a.index - n } : a;
}
setCallGuard(async (tool, args) => {
  if (!CHANGES.has(tool)) return { args };
  const ops = tool === 'batch' ? args.ops || [] : [{ tool, args }];
  if (ops.some((o) => o.tool === 'delete_node' && deepIn(o.args).size)) throw localizedError(localized('Deep nodes cannot be deleted here. The deep layer keeps nodes instead of deleting them.'));
  if (tool === 'reveal_node' && S.deepIds.has(args.id)) return { result: {} };
  if (tool === 'update_node' && S.deepIds.has(args.id) && Object.keys(args).every((k) => ['id', 'map', 'collapsed'].includes(k))) { tool = 'set_collapsed'; args = { map: args.map, ids: [args.id], collapsed: args.collapsed }; } // − / ＋ beside a node
  if (tool === 'set_collapsed' && args.ids?.some((id) => S.deepIds.has(id))) { // Collapsing only affects how the map looks, so switch it on this screen without returning the nodes
    const all = new Map();
    const visit = (n) => { all.set(n.id, n); (n.children || []).forEach(visit); };
    S.deepEntries.list.forEach((e) => visit(e.node));
    for (const id of args.ids) if (S.deepIds.has(id)) all.get(id).collapsed = !!args.collapsed;
    const ids = args.ids.filter((id) => !S.deepIds.has(id));
    regraft();
    return ids.length ? { args: { ...args, ids } } : { result: { changed: args.ids.length } };
  }
  const deep = [...deepIn(args)];
  if (deep.length && !await restoreDeep(deep)) { throw Object.assign(localizedError(localized('The change was canceled')), { canceled: true }); }
  if (tool === 'batch') return { args: { ...args, ops: ops.map((o) => ({ ...o, args: fixIndex(o.tool, o.args) })) } };
  return { args: fixIndex(tool, args) };
});

// ---------- Changing the filter ----------
const remember = debounced((f) => rememberFilter(f), 1500);
const cleaned = (f) => { for (const k of ['deep', 'near', 'limit', 'dateBy', ...Object.keys(noDates)]) if (!f[k]) delete f[k]; return f; };
function patch(p) {
  const next = settleFilter(cleaned({ ...(S.ui.filter || {}), ...p }));
  setUI({ filter: next }, { type: 'filter', filter: next });
  remember(next);
}
/**
 * Recall from that node (surface and deep layers, or "deep only" if chosen): the 30 strongest connections within the
 * branch one level up
 */
export function recallFrom(id) {
  const f = S.ui.filter || {};
  patch({ near: { id, up: f.near?.up ?? 1 }, limit: f.limit || 30, ...(service('deepNodes') ? { deep: f.deep || true } : {}) });
  setUI({ leftOpen: true, leftTab: 'filter' });
}

// ---------- Recall section of the left panel ----------
const LAYERS = [[null, localized('Surface only')], ['only', localized('Deep only')], [true, localized('Both')]];
const LIMITS = [10, 20, 30, 50, 100, 200, 0];
// ---------- When (date condition) ----------
// There is only one date condition. It can be set by a time (press or drag the bars) and a period (buttons), or by the
// date fields (start and end). Whichever is used, the others follow.
// For the rules and calculations, see dateWindow in shared/recall.js (a start and end take priority over a time and
// period).
// A period shorter than one day switches to minutes, and the bars show the minutes of that day with changes.
// Hovering over a bar or button shows the range and count before pressing
const BASES = [['updated', localized('Updated')], ['created', localized('Created')], ['either', localized('Either')]];
const SPANS = [[localized('Minutes'), ['0m', '1m', '5m', '15m', '30m']], [localized('Hours'), ['1h', '3h', '12h']], [localized('Days'), [0.5, 1, 3, 7, 14, 30, 90, 180, 365, 0]]];
const noDates = { when: null, span: null, asOf: null, ...Object.fromEntries(BASES.flatMap(([k]) => [[k + 'After', null], [k + 'Before', null]])) };
const dayText = (d) => { const y = d.slice(0, 10); return y.replace(/^(\d+)-0?(\d+)-0?(\d+)$/, y.slice(0, 4) === ymd(Date.now()).slice(0, 4) ? '$2/$3' : '$1/$2/$3'); }; // Only month/day for this year (the field is narrow)
const md = (d) => (d ? dayText(d) + (hasTime(d) ? ' ' + d.slice(11, 16) : '') : '');
/** Describe a range (such as 12/20 14:08–14:38, 12/7–12/13, or 12/20) */
const rangeText = (w) => (!w ? localized('Any time') : w.from === w.to ? md(w.from) : localized('{start}–{end}', { start: md(w.from), end: w.from && w.to && hasTime(w.to) && w.from.slice(0, 10) === w.to.slice(0, 10) ? w.to.slice(11, 16) : md(w.to) }));
const same = (a, b) => { const n = Math.min(a.length, b.length); return a.slice(0, n).localeCompare(b.slice(0, n)); }; // Compare dates and times to the minute (at the precision of the coarser one)
const BARS = 24, LABELS = 6;
let withTime = false; // Whether the date fields also show the time (the Time button; always shown if the condition has a time)
function whenSection(origin) {
  const top = h('div'), tail = h('div'), input = (side, label) => h('input', { 'aria-label': label, 'data-key': 'rc-' + side });
  const parts = { top, tail, fromIn: input('from', localized('Start')), toIn: input('to', localized('End')) };
  parts.range = h('div', { class: 'rc-range', title: localized('Set the dates directly. You can fill in only one of them.') }, parts.fromIn, h('span', { class: 'muted' }, localized('–')), parts.toIn);
  drawWhen(origin, parts);
  return h('div', { class: 'rc-dates' }, top, parts.range, tail);
}
/**
 * Fill in "When" from the current condition. This also runs while typing in the date fields (fromIn, toIn), so they are
 * reused instead of rebuilt
 */
function drawWhen(origin, parts) {
  const { top, tail, range: rangeRow, fromIn, toIn } = parts;
  const f = S.ui.filter || {}, by = dateBasis(f), win = dateWindow(f, origin), range = hasDateRange(f), span = range ? null : f.span || (f.when ? WHEN_SPAN : 0);
  const timed = hasTime(win?.from || win?.to), showTime = timed || withTime;
  const width = win?.from && win?.to ? Math.abs(timed ? minutesBetween(win.from, win.to) : daysBetween(win.from, win.to)) : null; // Difference between start and end (minutes or days)
  const fine = timed && width !== null && width < 1440; // Whether to show minutes
  const center = !range ? f.when || null // Center of the current condition, or null if there is none
    : width === null ? win.to || win.from : timed ? addMinutes(win.from < win.to ? win.from : win.to, Math.floor(width / 2)) : midDay(win.from, win.to);

  // Minutes (fine) or days with changes. Each is one bar (combined if there are many), and the height is the number of
  // nodes
  const stamps = [], count = new Map(), target = filterTarget(), name = target?.name || localized('node');
  const dates = target ? target.dates().map((d) => [d]) : [...S.index.values()].map(({ node: { meta: { system: s } } }) => (by === 'either' ? [s.updatedAt, s.createdAt] : [by === 'created' ? s.createdAt : s.updatedAt]));
  for (const at of dates) {
    const ms = at.filter(Boolean).map(minuteOf);
    stamps.push(...ms);
    for (const k of new Set(ms.map((m) => (fine ? m : m.slice(0, 10))))) count.set(k, (count.get(k) || 0) + 1);
  }
  const all = [...count.keys()].sort(), day = fine ? (center || win.to).slice(0, 10) : null;
  const keys = fine ? all.filter((k) => k.startsWith(day)) : all, bars = [], per = Math.max(1, Math.ceil(keys.length / BARS));
  for (let i = 0; i < keys.length; i += per) { const part = keys.slice(i, i + per); bars.push({ from: part[0], to: part[part.length - 1], part, n: part.reduce((s, k) => s + count.get(k), 0) }); }

  // ---------- Conditions when pressed ----------
  const byWhen = (k) => ({ ...noDates, when: k, span: span || (fine ? '0m' : 0.5) }); // The chosen period as the width, or only the pressed place
  const byBars = (i, j) => { const a = bars[Math.min(i, j)].from, b = bars[Math.max(i, j)].to; return a === b ? byWhen(a) : { ...noDates, [by + 'After']: a, [by + 'Before']: b }; };
  const bySpan = (v) => {
    if (!v) return noDates;
    let when = center;
    if (when && spanMinutes(v) !== null && !hasTime(when)) { // When narrowing from days to minutes: use the time of the latest change in the current range as the center
      const inside = stamps.filter((m) => (!win?.from || same(m, win.from) >= 0) && (!win?.to || same(m, win.to) <= 0));
      when = inside.length ? inside.reduce((a, b) => (b > a ? b : a)) : when + 'T12:00';
    }
    return { ...noDates, when, span: v, ...(when || origin ? {} : { asOf: minuteOf(Date.now()) }) }; // "Last" is fixed to the time when it was chosen ("↻ Search again" moves it to now)
  };

  // ---------- Preview before pressing ----------
  const hint = hintLine(localized('Hover to see the range and count'));
  const inside = (b, w) => !!w && b.part.some((d) => (!w.from || same(d, w.from) >= 0) && (!w.to || same(d, w.to) <= 0));
  const preview = (p, label) => { // p: condition when pressed (none restores the display)
    const next = p && cleaned({ ...f, ...p }), w = p && dateWindow(next, origin);
    cols.forEach((el, i) => el.classList.toggle('pre', !!p && inside(bars[i], w)));
    if (p) hint.set(label ? localized('{label}: {range}', { label, range: rangeText(w) }) : rangeText(w), next); else hint.set();
  };

  // ---------- Bars for the time (press = that time, drag = that range) ----------
  const max = Math.max(...bars.map((b) => b.n)), step = Math.ceil(bars.length / LABELS);
  const short = (k) => (fine ? k.slice(11) : dayText(k));
  const cols = bars.map((b, i) => h('div', { class: 'rc-bar' + (inside(b, win) ? ' on' : '') }, h('span', {}, h('i', { style: { height: Math.max(8, Math.round(Math.sqrt(b.n / max) * 100)) + '%' } })), h('small', {}, i % step ? '' : short(b.from))));
  let start = null, last = null;
  const at = (e) => { const r = barBox.getBoundingClientRect(), s = getComputedStyle(barBox), l = parseFloat(s.paddingLeft); return Math.max(0, Math.min(bars.length - 1, Math.floor(((e.clientX - r.left - l) / (r.width - l * 2)) * bars.length))); };
  const barBox = h('div', { class: 'rc-bars', role: 'group', 'aria-label': fine ? localized('Number of {name}s by time on {day}', { name, day: dayText(day) }) : localized('Number of {name}s by day', { name }), 'data-drag': '',
    onpointerdown: (e) => { if (e.button) return; barBox.setPointerCapture(e.pointerId); start = last = at(e); preview(byBars(start, last)); },
    onpointermove: (e) => { const i = at(e); if (i === last) return; last = i; preview(byBars(start ?? i, i)); },
    onpointerup: () => { if (start === null) return; const p = byBars(start, last); start = last = null; preview(); patch(p); },
    onpointercancel: () => { start = last = null; preview(); },
    onpointerleave: () => { if (start !== null) return; last = null; preview(); } }, cols);
  // ‹ ›: go to the previous or next change (in minutes, this can move to another day)
  const from = center || win?.to;
  const prev = all.findLast((k) => !from || (center ? same(k, from) < 0 : same(k, from) <= 0)), next = from && all.find((k) => same(k, from) > 0);
  const jump = (k, mark, key, label, none) => h('button', { class: 'mini', disabled: !k, 'data-key': 'rc-' + key, 'aria-label': label, title: k ? '' : none,
    onpointerenter: () => k && preview(byWhen(k), label), onpointerleave: () => preview(), onclick: () => patch(byWhen(k)) }, mark);

  // ---------- Date fields (ignore values while a year is being typed), with minutes if the time is shown ----------
  const fit = (s, side) => (!s ? '' : !showTime ? s.slice(0, 10) : hasTime(s) ? s : s + (side === 'from' ? 'T00:00' : 'T23:59'));
  const setRange = (a, b) => { withTime = showTime; patch({ ...noDates, [by + 'After']: a || null, [by + 'Before']: b || null }); drawWhen(origin, parts); };
  for (const [el, side] of [[fromIn, 'from'], [toIn, 'to']]) {
    const type = showTime ? 'datetime-local' : 'date';
    if (el.type !== type) { el.type = type; el.max = showTime ? '9999-12-31T23:59' : '9999-12-31'; } // Writing the same value again would erase digits that are being typed
    if (el !== document.activeElement) el.value = fit(win?.[side], side);
    el.onchange = () => { const v = el.value; if (v && v < '1900') return; setRange(side === 'from' ? v : fit(win?.from, 'from'), side === 'to' ? v : fit(win?.to, 'to')); };
    el.onblur = () => { if (win?.from && win?.to && win.from > win.to) setRange(win.to, win.from); }; // Swap them if the order is reversed
  }
  rangeRow.classList.toggle('time', showTime);
  const toggleTime = () => {
    withTime = !showTime;
    if (timed && !withTime) patch({ ...noDates, [by + 'After']: win.from?.slice(0, 10) || null, [by + 'Before']: win.to?.slice(0, 10) || null }); // Back to days
    else setUI({ filter: S.ui.filter || null }); // Only the shape of the fields changes
  };

  // ---------- Layout ----------
  const around = !!(center || origin), recent = !!win && !around;
  const whenText = range ? (timed ? localized('Set by date and time') : localized('Set by date')) : f.when ? md(timed ? f.when : f.when.slice(0, 10)) : !span ? localized('Not set') : origin ? localized('Around the origin') : localized('Until {date}', { date: md(win.to) });
  const spanNow = range ? (width === null ? (win.from ? localized('Since {date}', { date: md(win.from) }) : localized('Up to {date}', { date: md(win.to) })) : timed ? minutesText(width + 1) : width ? localized('{count}-day range', { count: width + 1 }) : localized('That day only')) : span ? spanText(span, around) : localized('All time');
  const spanName = (v) => (!v ? localized('All time') : v === '0m' ? localized('1 minute only') : v === 0.5 ? (around ? localized('That day') : localized('Today')) : String(parseInt(v, 10)));
  const others = BASES.filter(([k]) => k !== by && (f[k + 'After'] || f[k + 'Before'])), action = !target && by === 'either' ? localized('created or updated') : !target && by === 'created' ? localized('created') : localized('updated');
  top.replaceChildren(h('div', {},
    h('div', { class: 'list-row' }, h('span', { class: 'rc-name grow' }, localized('When')),
      h('button', { class: 'mini' + (showTime ? ' on' : ''), 'data-key': 'rc-time', title: showTime ? localized('Return to date-only fields (switches to days)') : localized('Also set the time (to the minute) in the date fields'), onclick: toggleTime }, localized('Time')),
      target ? h('span', { class: 'muted', title: localized('Uses the time when each {name} was updated', { name }) }, localized('Basis: updated time')) : h('select', { class: 'rc-base', 'aria-label': localized('Date basis'), 'data-key': 'rc-base', title: localized('Which date to use. Either matches if the created date or the updated date is in the period.'),
        onchange: (e) => { const k = e.target.value; patch({ ...(range ? { ...noDates, [k + 'After']: f[by + 'After'], [k + 'Before']: f[by + 'Before'] } : {}), dateBy: k === 'updated' ? null : k }); } },
        BASES.map(([k, l]) => h('option', { value: k, selected: k === by }, localized('Basis: {basis}', { basis: l })))),
      win ? h('button', { class: 'mini', title: localized('Clear the date condition'), onclick: () => patch(noDates) }, '×') : null),
    h('div', { class: 'list-row rc-line' }, h('span', { class: 'rc-name' }, localized('Around')), h('span', { class: 'rc-val grow' }, whenText), jump(prev, '‹', 'prev', localized('Previous change'), localized('There is no earlier change')), jump(next, '›', 'next', localized('Next change'), localized('There is no later change'))),
    bars.length ? barBox : h('p', { class: 'muted small' }, day ? localized('No {name} was {action} on {day}', { name, action, day: dayText(day) }) : localized('No {name} was {action}', { name, action })),
    hint.el,
    h('div', { class: 'list-row rc-line' }, h('span', { class: 'rc-name', title: localized('Width before and after the time. Without a time, the width around the origin, or the length back from when it was chosen.') }, localized('Period')), h('span', { class: 'rc-val grow' }, spanNow),
      recent ? h('button', { class: 'mini', 'data-key': 'rc-again', title: localized('Count back from the current time again'), onclick: () => patch({ asOf: minuteOf(Date.now()) }) }, localized('↻ Search again')) : null),
    SPANS.map(([unit, vs]) => pickRow(unit, choices('rc-span', vs.map((v) => [v, spanName(v), v ? spanText(v, around) : localized('Clear the date condition')]), range ? undefined : span, (v) => patch(bySpan(v)), (v) => preview(v === undefined ? undefined : bySpan(v)))))));
  tail.replaceChildren(h('div', {}, // When "Only this group" of Arrange combined date conditions with different bases
    others.map(([k, l]) => h('div', { class: 'list-row' }, h('span', { class: 'grow' }, localized('Also {basis} {start}–{end}', { basis: l, start: md(f[k + 'After']), end: md(f[k + 'Before']) })),
      h('button', { class: 'mini', title: localized('Remove this condition'), onclick: () => patch({ [k + 'After']: null, [k + 'Before']: null }) }, '×')))));
}
/** Range of the connection: choose from the names of the branches above the origin */
function nearRow(origin, f) {
  const chain = S.sys?.get(origin.id)?.[BRANCH_IDS] || [origin.id], end = chain.length - 1, up = f.near.up;
  const cur = up === 'all' || up === undefined || Number(up) >= end ? 'all' : Number(up) || 0;
  const name = (i) => oneLine(S.index.get(chain[i])?.node.text || '', 60) || localized('(no text)'), hint = hintLine(localized('Hover to see the count'));
  const list = [...chain.slice(0, end).map((_, i) => [i, i ? localized('{count} up: {name}', { count: i, name: oneLine(name(i), 14) }) : localized('Below only'), name(i)]), ['all', localized('Entire map')]];
  const to = (v) => ({ near: { id: origin.id, up: v } });
  return [pickRow(localized('Range'), choices('rc-near', list, cur, (v) => patch(to(v)), (v) => (v === undefined ? hint.set() : hint.set(localized('This range'), cleaned({ ...f, ...to(v) })))), localized('How far up from the origin to search. Lower choices cover more of the map.')), hint.el];
}
export function recallSection() {
  const f = S.ui.filter || {}, origin = f.near?.id ? S.index.get(f.near.id)?.node : null, sel = firstSelected();
  const target = filterTarget(), svc = target ? null : service('deepNodes'), loaded = S.deepEntries?.map === S.ui.map ? S.deepEntries.list.length : null;
  return h('div', { class: 'field rc-box' },
    h('span', { class: 'flabel' }, localized('Recall')),
    svc ? h('div', { class: 'list-row wrap', title: localized('The deep layer holds archived nodes. They appear in their original places for viewing only, and the map data does not change. Their system tag Layer is Deep.') },
      h('span', { class: 'rc-name' }, localized('Layers')),
      h('span', { class: 'seg cond-mode' }, LAYERS.map(([v, l]) => h('button', { class: 'mini' + ((f.deep || null) === v ? ' on' : ''), 'data-key': 'rc-layer-' + (v || 'surface'), onclick: () => patch({ deep: v }) }, l))),
      f.deep && loaded !== null ? h('small', { class: 'muted' }, tn('{count} branches', loaded)) : null) : null,
    h('div', { class: 'list-row' },
      h('span', { class: 'grow rc-origin', title: origin?.text || '' }, origin ? localized('Origin: {name}', { name: oneLine(origin.text, 22) }) : h('span', { class: 'muted' }, localized('No origin'))),
      h('button', { class: 'mini', disabled: !sel || sel.id === origin?.id, title: localized('Use the selected node as the origin (any node works)'), onclick: () => recallFrom(sel.id) }, origin ? localized('Use selection as origin') : localized('Recall from selection')),
      origin ? h('button', { class: 'mini', title: localized('Clear the origin'), onclick: () => patch({ near: null }) }, '×') : null),
    origin ? nearRow(origin, f) : null,
    whenSection(origin),
    pickRow(localized('Limit'), choices('rc-limit', LIMITS.map((n) => [n, n ? String(n) : localized('No limit')]), Number(f.limit) || 0, (n) => patch({ limit: n })), target ? localized('How many results to show from the top of the list order') : localized('How many results to show from the top of the sort order below. In manual order, the strongest connections come first if there is an origin, and otherwise the most recently updated nodes.')),
    target ? null : makeRow());
}
/**
 * Create or extend knowledge from the selected nodes (window of the memory plugin; not shown in maps with the plugin
 * off)
 */
function makeRow() {
  const svc = service('knowledge'), nodes = selectedNodes().filter((n) => n !== S.doc.root);
  if (!svc) return null;
  return h('div', { class: 'list-row rc-make' }, h('span', { class: 'grow muted' }, nodes.length ? tn('From {count} selected nodes', nodes.length) : localized('Select nodes first')),
    h('button', { class: 'mini add', disabled: !nodes.length, title: localized('Create new knowledge from the selected nodes, or add them to an existing node'), onclick: () => svc.make(nodes) }, localized('Combine…')),
    h('button', { class: 'mini add', disabled: !nodes.length, title: localized('Do the same with suggestions from AI (a confirmation window opens)'), onclick: () => svc.make(nodes, { ai: true }) }, localized('Combine with AI…')));
}
/** Context menu item */
export const recallMenuItem = (id) => ({ label: localized('Recall from here'), run: () => recallFrom(id) });

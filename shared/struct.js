// Arrange, shared by the browser and the server: rearrange nodes into virtual groups by the chosen criteria and scales,
// in order. The map does not change.
// sort.levels = [{ by, scale, dir }]: levels from the top, such as time (week) then a progress tag, or a tag then time.
// by = 'updatedAt', 'createdAt', 'branch' (original branch), or 'attr:<tag name>' (also system tags).
// scale = for times and date tags: year, month, week, day, or hour; for branches: level of the branch (1 to 6); for
// number tags: number of parts (3, 5, 10, or all for each value).
// dir = 'desc' reverses the order. Times start with the latest if omitted.
// sort.nest = false lists the nodes of a group flat instead of keeping parents and children.
import { BRANCH_IDS, BRANCH_KEY, FACET_NONE, FACET_FLAG, facetValues, condAttrs, attrLeaf, attrValueText, oneLine } from './model.js';
import { textFor } from './t.js';

const { t } = textFor(import.meta.url);

export const GROUP_MARK = '§'; // Start of a group ID. Never the same as a node ID (ULID)
export const isGroupId = (id) => typeof id === 'string' && id.startsWith(GROUP_MARK);
export const structLevels = (sort) => (Array.isArray(sort?.levels) ? sort.levels.filter((l) => l?.by) : []);

const NONE = FACET_NONE, FLAG = FACET_FLAG;
const TIME = [['year', t('Year')], ['month', t('Month')], ['week', t('Week')], ['day', t('Day')], ['hour', t('Hour')]];
const PARTS = [['3', t('3 parts')], ['5', t('5 parts')], ['10', t('10 parts')], ['all', t('Each value')]];
const WEEKDAYS = [t('Sun'), t('Mon'), t('Tue'), t('Wed'), t('Thu'), t('Fri'), t('Sat')];
const DATE_RE = /^\d{4}-\d{2}-\d{2}/;
const p2 = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;

/**
 * Kind of a criterion: time, branch (original branch), number, or value (anything else). values returns the values of
 * the tag.
 */
function kindOf(by, values) {
  if (by === 'updatedAt' || by === 'createdAt') return 'time';
  if (by === 'branch') return 'branch';
  const vs = values().filter((v) => v !== undefined && v !== null && v !== '' && v !== true);
  if (!vs.length) return 'value';
  if (vs.every((v) => typeof v === 'string' && DATE_RE.test(v))) return 'time';
  if (new Set(vs).size > 3 && vs.every((v) => typeof v !== 'object' && !Number.isNaN(Number(v)))) return 'number';
  return 'value';
}
const SCALES = { time: TIME, branch: [1, 2, 3, 4, 5, 6].map((i) => [String(i), t('Level {level}', { level: i })]), number: PARTS, value: [] };
const DEFAULT_SCALE = { time: 'week', branch: '1', number: '5' };
const keyOf = (by) => by.slice(5);
const rawOf = (by, attrsOf) => (by === 'updatedAt' || by === 'createdAt' ? (n) => n.meta?.system?.[by] : (n) => attrsOf(n)[keyOf(by)]);

/** Scales for a level [[value, name]], and the current scale and kind. Used by the controls. */
export function scalesOf(level, nodes, attrsOf) {
  const raw = rawOf(level.by, attrsOf);
  const kind = kindOf(level.by, () => nodes.map(raw));
  const list = SCALES[kind], cur = String(level.scale ?? DEFAULT_SCALE[kind] ?? '');
  return { kind, list, pos: Math.max(0, list.findIndex(([v]) => v === cur) < 0 ? list.findIndex(([v]) => v === DEFAULT_SCALE[kind]) : list.findIndex(([v]) => v === cur)) };
}

// ---------- Grouping of one level: node to { key, label, order, conds (conditions for only this group) } ----------
function timeSlot(raw, scale, by) {
  const day = typeof raw === 'string' && raw.length === 10; // A date without a time
  const d = new Date(day ? raw + 'T00:00:00' : raw ?? '');
  if (Number.isNaN(d.getTime())) return { key: NONE, label: t('(No date)'), order: null };
  const y = d.getFullYear(), m = d.getMonth(), wd = (d.getDay() + 6) % 7; // Weeks start on Monday
  const [from, to] = scale === 'year' ? [new Date(y, 0, 1), new Date(y, 11, 31)] : scale === 'month' ? [new Date(y, m, 1), new Date(y, m + 1, 0)]
    : scale === 'week' ? [new Date(y, m, d.getDate() - wd), new Date(y, m, d.getDate() - wd + 6)] : [new Date(y, m, d.getDate()), new Date(y, m, d.getDate())];
  const md = (x) => `${x.getMonth() + 1}/${x.getDate()}`, yo = WEEKDAYS[d.getDay()];
  const label = scale === 'year' ? t('{year}', { year: y }) : scale === 'month' ? t('{month}/{year}', { year: y, month: m + 1 }) : scale === 'week' ? t('Week of {from} to {to}', { from: md(from), to: md(to) }) : t('{date} ({weekday}){hour}', { date: md(d), weekday: yo, hour: scale === 'hour' && !day ? t(', {hour}:00–{hour}:59', { hour: d.getHours() }) : '' });
  const [c0, c1] = scale === 'hour' && !day ? [`${ymd(d)}T${p2(d.getHours())}:00`, `${ymd(d)}T${p2(d.getHours())}:59`] : [ymd(from), ymd(to)];
  const conds = by === 'updatedAt' ? { updatedAfter: c0, updatedBefore: c1 } : by === 'createdAt' ? { createdAfter: c0, createdBefore: c1 } : null;
  return { key: ymd(from) + (scale === 'hour' && !day ? 'T' + p2(d.getHours()) : ''), label, order: from.getTime() + (scale === 'hour' && !day ? d.getHours() * 36e5 : 0), conds };
}
/** A round width for the parts: 1, 2, or 5 times a power of 10 */
function niceStep(span, parts) {
  const raw = span / parts, base = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((x) => x * base).find((x) => x >= raw * 0.999) || raw;
}
function grouper(level, ctx) {
  const { attrsOf, sysMap, textOf, doc, tagName = attrLeaf, valueName = (_, v) => v } = ctx, by = level.by, raw = rawOf(by, attrsOf);
  const { kind, list, pos } = scalesOf(level, ctx.all, attrsOf), scale = list[pos]?.[0];
  if (kind === 'time') return { kind, of: (n) => timeSlot(raw(n), scale, by) };
  if (kind === 'branch') {
    return { kind, of: (n) => { // BRANCH_IDS goes from the node to the root. Take the branch at the level given by scale, or the node itself if it is not that deep
      const ids = sysMap?.get(n.id)?.[BRANCH_IDS] || [n.id], i = Math.max(0, ids.length - 1 - Number(scale)), id = ids[i];
      return { key: id, label: oneLine(textOf(id), 40) || t('(no text)'), order: ctx.orderOf(id), conds: { facets: { [BRANCH_KEY]: [id] } } };
    } };
  }
  const key = keyOf(by), none = { key: NONE, label: t('No {tag}', { tag: tagName(key) }), order: null };
  const empty = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
  if (kind === 'number' && scale !== 'all') {
    const nums = ctx.all.map(raw).filter((v) => !empty(v) && v !== true).map(Number), min = Math.min(...nums), max = Math.max(...nums);
    const step = niceStep(max - min || 1, Number(scale)), fix = (x) => Number(x.toFixed(6));
    const top = Math.max(0, Math.ceil(fix((max - Math.floor(min / step) * step) / step)) - 1); // Include the largest value in the last part
    const lo0 = Math.floor(min / step) * step;
    return { kind, of: (n) => {
      const v = raw(n);
      if (empty(v) || v === true) return none;
      const i = Math.min(top, Math.floor(fix((Number(v) - lo0) / step))), lo = fix(lo0 + i * step), hi = fix(lo + step);
      return { key: String(lo), label: t('{tag} {from}–{to}', { tag: tagName(key), from: lo, to: hi }), order: lo };
    } };
  }
  const options = (doc?.schema?.attrs?.[key]?.options || []).map(String);
  return { kind, of: (n) => {
    const v = raw(n);
    if (empty(v)) return none;
    if (v === true) return { key: FLAG, label: tagName(key), order: 0 };
    const vs = (Array.isArray(v) ? v : [v]).map(String), text = oneLine(Array.isArray(v) ? v.map((x) => valueName(key, x)).join(' · ') : valueName(key, attrValueText(v)), 40);
    const i = options.indexOf(vs[0]);
    return { key: vs.join('\u0001'), label: text, value: vs[0], order: i >= 0 ? i : kind === 'number' ? Number(v) : undefined };
  } };
}

/**
 * Conditions for only the nodes of a group. For a tag, any of the values in the group (facets), because these always
 * combine with the other conditions, whether all or any of those must match.
 * The values are the ones that filters compare (matchFilter): stored values, results of formulas, and system tags.
 */
const condsOf = (s, by, sysMap) => s.conds || (by.startsWith('attr:') ? { facets: { [keyOf(by)]: [...new Set(s.list.flatMap((x) => facetValues(condAttrs(x.node, sysMap?.get(x.node.id))[keyOf(by)])))] } } : null);
/**
 * Combine two conditions, from the outer group to the inner one. For the same tag, the inner one is part of the outer
 * one.
 */
export function mergeConds(a, b) {
  if (!a || !b) return a || b || {};
  const later = (x, y) => (!x ? y : !y ? x : x > y ? x : y), end = (x) => (x.length > 10 ? x : x + 'T23:59'), sooner = (x, y) => (!x ? y : !y ? x : end(x) < end(y) ? x : y); // A date alone lasts until the end of the day
  const out = { ...a, ...b };
  if (a.facets || b.facets) out.facets = { ...(a.facets || {}), ...(b.facets || {}) };
  for (const k of ['updatedAfter', 'createdAfter']) if (a[k] || b[k]) out[k] = later(a[k], b[k]);
  for (const k of ['updatedBefore', 'createdBefore']) if (a[k] || b[k]) out[k] = sooner(a[k], b[k]);
  return out;
}

/**
 * Make the children of the root for the arranged tree, in the form of visibleTree in app/core.js.
 * items: [{ node, hit, hitColor }]: nodes that match the filter, in order. ctx: { doc, all, attrsOf(n), sysMap,
 * textOf(id), orderOf(id), parentOf(id), closed: Set, tagName(key), valueName(key, value) }
 * tagName and valueName give the names for the display language. Without them, the stored names appear.
 * A group has { node: virtual node, group: { level, label, conds, ids, count } }. Each node appears in one place only.
 */
export function structTree(items, sort, ctx) {
  const levels = structLevels(sort), nest = sort.nest !== false;
  const finish = (v, kids) => {
    const closed = ctx.closed.has(v.node.id);
    const n = kids.reduce((s, k) => s + k.count, 0);
    return Object.assign(v, { match: true, dim: false, bfilter: null, sub: { matched: n, total: n }, hasKids: kids.length > 0, collapsed: closed && kids.length > 0, hidden: closed ? n : 0, children: closed ? [] : kids, folded: closed && kids.length ? kids : null, count:n + (v.group ? 0 : 1) });
  };
  const leaves = (list) => { // Inside a group, keep parents and children, using the nearest remaining ancestor if some are missing
    const in1 = new Map(list.map((x) => [x.node.id, { ...x, kids: [] }])), top = [];
    for (const x of in1.values()) {
      let p = nest ? ctx.parentOf(x.node.id) : null;
      while (p && !in1.has(p)) p = ctx.parentOf(p);
      (p ? in1.get(p).kids : top).push(x);
    }
    const view = (x) => finish({ node: x.node, hit: x.hit, hitColor: x.hitColor }, x.kids.map(view));
    return top.map(view);
  };
  const build = (list, i, path, conds) => {
    if (i >= levels.length) return leaves(list);
    const level = levels[i], g = groupers[i], groups = new Map();
    for (const x of list) {
      const s = g.of(x.node);
      if (!groups.has(s.key)) groups.set(s.key, { ...s, list: [] });
      groups.get(s.key).list.push(x);
    }
    const desc = level.dir ? level.dir === 'desc' : g.kind === 'time', sign = desc ? -1 : 1;
    const arr = [...groups.values()].sort((a, b) => {
      if ((a.key === NONE) !== (b.key === NONE)) return a.key === NONE ? 1 : -1; // No value comes last
      if (a.order != null && b.order != null) return (a.order - b.order) * sign;
      if ((a.order != null) !== (b.order != null)) return a.order != null ? -1 : 1; // Values that are not among the options come after them
      return (b.list.length - a.list.length || String(a.label).localeCompare(String(b.label), 'ja')) * sign; // Without an order, larger groups first
    });
    return arr.map((s) => {
      const id = `${path}/${level.by}=${s.key}`, c = mergeConds(conds, condsOf(s, level.by, ctx.sysMap));
      const v = { node: { id, text: String(s.label), note: '', meta: { attrs: {}, system: {} }, children: [] }, group: { level: i, by: level.by, value: s.value, label: s.label, conds: c, ids: s.list.map((x) => x.node.id) } };
      return finish(v, build(s.list, i + 1, id, c));
    });
  };
  const groupers = levels.map((l) => grouper(l, ctx));
  return build(items, 0, GROUP_MARK, null);
}

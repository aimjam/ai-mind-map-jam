// Recall, shared by the browser and the server: the layers, origin and range of connections, period, and limit of a
// filter.
// filter.deep = true or 'only': insert branches of the deep layer at the places where they were before they were
// stored, and include them. Only for viewing, without writing to the map. true: both layers, 'only': only the deep
// layer, omitted: only the surface.
// filter.near = { id, up }: origin node and range of connections. up: number of levels above whose branch is included
// (0: only the branch below the origin, 'all': the whole map).
// There is one date condition, given in one of two ways. With a range, when and span are not used, so that they never
// overlap to nothing:
// filter.<basis>After, filter.<basis>Before: a range (basis: updated, created, or either; tested by matchFilter in
// model.js).
// filter.when = 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM': the center of the period, before the origin. Without a span, 3 days
// before and after.
// filter.span = a number of days, or '15m' or '3h': before and after when (or the origin). Without both, back from
// asOf, or from now.
// Days count by whole days, and less than 1 means that day only. Minutes and hours count by whole minutes, and '0m'
// means that minute only.
// filter.asOf = 'YYYY-MM-DDTHH:MM': time when the user chose a recent period. The browser fixes it at that time.
// filter.dateBy = 'updated' (default), 'created', or 'either': dates that when and span compare.
// filter.limit = number: only the first N in the sort order. With manual order, the strongest connections if there is
// an origin, otherwise the latest updates.
// The layer and the connection to the origin become system tags (SYSTEM_TAG.layer and SYSTEM_TAG.near), for filters,
// highlighting, and display rules.
import { walk, matchFilter, comparator, inDates, DATE_BYS, BRANCH_IDS, DEEP, NEAR } from './model.js';
import { NEAR_REASON, SYSTEM_TAG } from './reserved.js';

const DAY = 864e5;

/**
 * Make a copy with branches of the deep layer inserted at their former places. The original doc does not change, and
 * unchanged branches are reused.
 * entries: [{ id, node, parentId, parentPath: [{ id }], index }]. Returns null if there is nothing to insert, otherwise
 * { doc, ids: Set of deep node IDs, roots: Map(node ID to the ID of the root of the inserted branch) }
 */
export function graftDeep(doc, entries = []) {
  const live = new Set(), ids = new Set(), roots = new Map(), adds = new Map();
  walk(doc.root, (n) => { live.add(n.id); });
  const has = (id) => live.has(id) || ids.has(id);
  const copy = (n, e) => {
    ids.add(n.id); roots.set(n.id, e.id);
    const c = { ...n, children: (n.children || []).filter((k) => !has(k.id)).map((k) => copy(k, e)) };
    c[DEEP] = { id: e.id, index: e.index || 0 };
    return c;
  };
  const put = (e, parentId) => {
    if (!adds.has(parentId)) adds.set(parentId, []);
    adds.get(parentId).push({ index: e.index || 0, node: copy(e.node, e) });
  };
  // Insert first the branches whose former parent exists, which can itself be deep. If the parent is gone, use the
  // nearest remaining ancestor
  let rest = entries.filter((e) => e?.node && !live.has(e.id));
  while (rest.length) {
    const ready = rest.filter((e) => has(e.parentId));
    if (ready.length) { ready.forEach((e) => { if (!has(e.id)) put(e, e.parentId); }); rest = rest.filter((e) => !ready.includes(e)); continue; }
    const e = rest.shift();
    if (!has(e.id)) put(e, [...(e.parentPath || [])].reverse().find((p) => has(p.id))?.id || doc.root.id);
  }
  if (!ids.size) return null;
  const build = (n) => {
    const kids = (n.children || []).map(build), more = adds.get(n.id);
    if (!more && kids.every((k, i) => k === n.children[i])) return n;
    for (const a of (more || []).sort((x, y) => x.index - y.index)) kids.splice(Math.min(kids.length, a.index), 0, build(a.node));
    return { ...n, children: kids };
  };
  return { doc: { ...doc, root: build(doc.root) }, ids, roots };
}

// ---------- Connection to the origin ----------
const gramCache = new WeakMap(); // Node to its set of two-character pieces, for similar words
function grams(n) {
  let s = gramCache.get(n);
  if (!s) {
    const t = `${n.text || ''}\n${n.note || ''}`.slice(0, 400).toLowerCase().replace(/[\s、。・，．,.()（）「」『』［］[\]：:；;！!？?\-_/＝=→]/g, '');
    s = new Set();
    for (let i = 0; i < t.length - 1; i++) s.add(t.slice(i, i + 2));
    gramCache.set(n, s);
  }
  return s;
}
function similarity(a, b) {
  if (a.size < 3 || b.size < 3) return 0;
  const [x, y] = a.size < b.size ? [a, b] : [b, a];
  let c = 0;
  for (const g of x) if (y.has(g)) c++;
  return c / Math.sqrt(a.size * b.size);
}
export const WHEN_SPAN = 3; // Days before and after when only the time is set
export const timeOf = (n) => Date.parse(n.meta?.system?.updatedAt || n.meta?.system?.createdAt || '') || 0;

// ---------- Date condition (when) ----------
const p2 = (n) => String(n).padStart(2, '0');
export const ymd = (t) => { const d = new Date(t); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
export const minuteOf = (t) => { const d = new Date(t); return `${ymd(t)}T${p2(d.getHours())}:${p2(d.getMinutes())}`; };
export const hasTime = (s) => String(s || '').length > 10;
/** Number of minutes if the period is in minutes or hours ('15m', '3h'), or null for days */
export const spanMinutes = (span) => { const m = /^(\d+)([mh])$/.exec(span ?? ''); return m ? m[1] * (m[2] === 'h' ? 60 : 1) : null; };
export const addMinutes = (s, n) => minuteOf(Date.parse(s) + n * 6e4);
export const minutesBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 6e4);
/**
 * Convert to a date or a date and time in minutes. Values with seconds or a time zone become minutes in the time zone
 * of the computer. Returns null if unreadable.
 */
const local = (s) => { if (!s) return null; s = String(s); const t = Date.parse(s.length > 10 ? s : s + 'T12:00:00'); return Number.isNaN(t) ? null : s.length === 10 ? s : minuteOf(t); };
const addDays = (day, n) => { const d = new Date(day + 'T12:00:00'); d.setDate(d.getDate() + n); return ymd(d); };
export const daysBetween = (a, b) => Math.round((Date.parse(b + 'T12:00:00') - Date.parse(a + 'T12:00:00')) / DAY);
export const midDay = (a, b) => addDays(a, Math.floor(daysBetween(a, b) / 2));
const ranged = (f, by) => !!(f?.[by + 'After'] || f?.[by + 'Before']);
export const hasDateRange = (f) => Object.keys(DATE_BYS).some((by) => ranged(f, by));
/** Basis of the date condition. If there is a range, the basis of the range. */
export const dateBasis = (f) => [f?.dateBy, ...Object.keys(DATE_BYS)].find((by) => by && ranged(f, by)) || (DATE_BYS[f?.dateBy] ? f.dateBy : 'updated');
/**
 * The active date condition as { by, from, to } (YYYY-MM-DD or YYYY-MM-DDTHH:MM, including that day or minute; null for
 * an open end), or null without one. origin: the origin node.
 */
export function dateWindow(f, origin = null, now = Date.now()) {
  const by = dateBasis(f);
  if (hasDateRange(f)) return { by, from: local(f[by + 'After']), to: local(f[by + 'Before']) };
  const when = local(f?.when), mins = spanMinutes(f?.span);
  const span = Number(f?.span) || (when ? WHEN_SPAN : 0), n = Math.floor(span);
  if (!span && mins === null) return null;
  const s = origin?.meta?.system, from = origin && (by === 'created' ? s?.createdAt : timeOf(origin)), last = local(f.asOf) || minuteOf(now);
  if (mins !== null) {
    const c = when ? (hasTime(when) ? when : when + 'T12:00') : origin ? minuteOf(from) : null, end = hasTime(last) ? last : last + 'T23:59';
    return c ? { by, from: addMinutes(c, -mins), to: addMinutes(c, mins) } : { by, from: addMinutes(end, -mins), to: end };
  }
  const center = when?.slice(0, 10) || (origin ? ymd(from) : null), today = last.slice(0, 10);
  return center ? { by, from: addDays(center, -n), to: addDays(center, n) } : { by, from: addDays(today, -n), to: today };
}
/** The filter with when and span converted to a range, for combining it with other date ranges */
export function withDateRange(f, origin = null) {
  const w = hasDateRange(f) ? null : dateWindow(f, origin);
  if (!w) return f;
  const { when, span, asOf, ...rest } = f;
  return { ...rest, [w.by + 'After']: w.from, [w.by + 'Before']: w.to };
}
const DATE_KEYS = ['when', 'span', 'asOf', 'dateBy', ...Object.keys(DATE_BYS).flatMap((by) => [by + 'After', by + 'Before'])];
/**
 * Split a filter into the date condition (dates, as a range) and the rest, for views that compare dates of something
 * else
 */
export function splitDates(f, origin = null) {
  const parts = [{}, {}];
  for (const [k, v] of Object.entries(withDateRange(f || {}, origin))) parts[DATE_KEYS.includes(k) ? 0 : 1][k] = v;
  return { dates: parts[0], rest: parts[1] };
}
const CONTENTS = ['text', 'note', 'link', 'style'];
/**
 * Existing nodes that a call from the screen edits, as sets of IDs: contents (text, note, link, or look) and others
 * (tags and position). Collapsing is not an edit.
 */
export function editedNodes(tool, args, out = { contents: new Set(), others: new Set() }) {
  const a = args || {}, ids = [...(Array.isArray(a.ids) ? a.ids : []), ...(a.id ? [a.id] : [])];
  if (tool === 'batch') for (const o of a.ops || []) editedNodes(o?.tool, o?.args, out);
  else if (tool === 'update_node' && CONTENTS.some((k) => a[k] !== undefined)) for (const id of ids) out.contents.add(id);
  else if (tool === 'set_meta' || tool === 'move_node') for (const id of ids) out.others.add(id);
  return out;
}
const tagPairs = (n) => Object.entries(n.meta?.attrs || {}).filter(([, v]) => v !== null && String(v).length <= 60).map(([k, v]) => k + '\u0001' + v);

/**
 * Add the strength of the connection to the origin and its reason to a copy of the system tags (SYSTEM_TAG.near, and
 * NEAR for sorting).
 * Strength = closeness of branches + links (relationships and originals of memories) + similar words + shared rare tags
 * + closeness in time.
 * Tags found everywhere, such as progress = done, do not count (those on more than a tenth of the nodes). Without an
 * origin, returns sysMap itself.
 */
export function applyNear(doc, sysMap, id) {
  const from = id && sysMap?.get(id);
  if (!from) return sysMap;
  const nodes = [], tagCount = new Map();
  let origin = null;
  walk(doc.root, (n) => { nodes.push(n); if (n.id === id) origin = n; for (const p of tagPairs(n)) tagCount.set(p, (tagCount.get(p) || 0) + 1); });
  if (!origin) return sysMap;
  const A = from[BRANCH_IDS], g0 = grams(origin), t0 = timeOf(origin), mine = new Set(tagPairs(origin));
  // Linked nodes: relationships, and tags of the memory type (value = ID of the original), in both directions
  const defs = doc.schema?.attrs || {}, memKeys = Object.keys(defs).filter((k) => defs[k]?.type === 'memory');
  const srcs = (n) => memKeys.flatMap((k) => String(n.meta?.attrs?.[k] ?? '').split(/[\s,、，]+/)).filter(Boolean);
  const linked = new Set(srcs(origin));
  for (const r of doc.relations || []) { if (r.from === id) linked.add(r.to); if (r.to === id) linked.add(r.from); }
  const out = new Map();
  for (const n of nodes) {
    const a = sysMap.get(n.id);
    if (n.id === id) { out.set(n.id, { ...a, [SYSTEM_TAG.near]: NEAR_REASON.origin, [NEAR]: 1e9 }); continue; }
    const B = a[BRANCH_IDS];
    let same = 0;
    while (same < A.length && same < B.length && A[A.length - 1 - same] === B[B.length - 1 - same]) same++;
    const up = A.length - same, down = B.length - same;
    const treeWhy = up === 0 ? NEAR_REASON.below : down === 0 ? NEAR_REASON.above : up === 1 && down === 1 ? NEAR_REASON.sibling : same > 1 ? NEAR_REASON.sameBranch : '';
    const days = Math.abs(timeOf(n) - t0) / DAY;
    const tag = Math.min(0.5, tagPairs(n).filter((p) => mine.has(p) && tagCount.get(p) <= Math.max(2, nodes.length / 10)).length * 0.25);
    const parts = [
      [NEAR_REASON.linked, linked.has(n.id) || srcs(n).includes(id) ? 1.2 : 0],
      [treeWhy, treeWhy ? 1 / (1 + 0.35 * (up + down)) : 0],
      [NEAR_REASON.words, similarity(g0, grams(n)) * 1.6],
      [NEAR_REASON.sameTag, tag],
      [NEAR_REASON.sameTime, 0.3 / (1 + days)],
    ];
    const best = parts[0][1] ? parts[0] : parts.reduce((x, y) => (y[1] > x[1] ? y : x)); // A linked node shows this before any other reason
    out.set(n.id, { ...a, [SYSTEM_TAG.near]: best[1] >= 0.12 ? best[0] : NEAR_REASON.apart, [NEAR]: parts.reduce((s, p) => s + p[1], 0) });
  }
  return out;
}

/**
 * ID of the root node of the branch in the range of connections (near.up), or null for the whole map or without an
 * origin
 */
export function nearRoot(near, sysMap) {
  const ids = near?.id && sysMap?.get(near.id)?.[BRANCH_IDS];
  if (!ids || near.up === 'all' || near.up === undefined || near.up === null) return null;
  return ids[Math.max(0, Math.min(ids.length - 1, Number(near.up) || 0))];
}

/** When and by whom a node was last updated: in its data (system) and as system tags (tags) */
export function updateRecord(n, sysAttrs) {
  const { updatedAt, updatedBy } = n.meta?.system || {};
  return { system: { updatedAt, updatedBy }, tags: Object.fromEntries([SYSTEM_TAG.updated, SYSTEM_TAG.updatedAt, SYSTEM_TAG.updatedBy].map((k) => [k, sysAttrs?.[k]])) };
}
const withRecord = (n, r) => (r ? { ...n, meta: { ...n.meta, system: { ...n.meta?.system, ...r.system } } } : n);
/** matchFilter with the earlier update records in former: Map(node ID to updateRecord), or null */
export function matchAsOf(n, f, doc, sysMap, former = null) {
  const r = former?.get(n.id), sys = sysMap?.get(n.id);
  return matchFilter(withRecord(n, r), f, doc, r && sys ? { ...sys, ...r.tags } : sys);
}
/**
 * Turn a filter into a function that tests a node, including the origin, period, and limit. sysMap must have gone
 * through applyNear. former: Map(node ID to its earlier update record, from updateRecord), for nodes to judge as if
 * they had not been updated since.
 */
export function filterTest(f, doc, sysMap, sort = null, now = Date.now(), former = null) {
  const asWas = (n) => withRecord(n, former?.get(n.id));
  const base = (n) => matchAsOf(n, f, doc, sysMap, former);
  const limit = Math.floor(Number(f?.limit) || 0), nodes = [];
  const origin = f?.near?.id && sysMap?.has(f.near.id) ? f.near.id : null;
  let from = null;
  walk(doc.root, (n) => { nodes.push(n); if (n.id === origin) from = n; });
  const win = hasDateRange(f) ? null : dateWindow(f, from, now); // matchFilter tests a range
  const deepOnly = f?.deep === 'only';
  if (!origin && !win && !limit && !deepOnly) return base;
  const root = nearRoot(f.near, sysMap);
  const ok = (n) => (!deepOnly || !!n[DEEP]) && (!root || sysMap.get(n.id)[BRANCH_IDS].includes(root)) && (!win || inDates(asWas(n).meta?.system || {}, win.by, win.from, win.to)) && base(n);
  let hits = nodes.filter((n) => n.id !== origin && ok(n));
  if (limit > 0 && hits.length > limit) {
    const by = sort?.by && sort.by !== 'manual' && (sort.by !== 'near' || origin) ? sort : origin ? { by: 'near' } : { by: 'updatedAt', dir: 'desc' };
    hits = hits.map(asWas).sort(comparator(by, sysMap)).slice(0, limit);
  }
  const pass = new Set(hits.map((n) => n.id));
  if (origin) pass.add(origin); // The origin always appears and does not count toward the limit
  return (n) => pass.has(n.id);
}

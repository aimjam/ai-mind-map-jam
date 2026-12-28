// Memory layers (shared by the screen and the server. Loaded by both the browser and Node, so it uses only features
// available in both)
// - Layers are values of the memory tag (MEMORY_TAG.state): knowledge = established by the user / keep = never archived
// / temporary = becomes a candidate when no longer needed / candidate = suggested for tidying / archive = moved by the
// next archiving
// - Whether a branch is finished depends on the map's settings (doneTag, doneValues)
import { DONE_VALUES, MEMORY_STATE, MEMORY_TAG, PROGRESS_TAG, SCHEDULE_TAGS } from '../../shared/reserved.js';
import { defaultTag } from '../../shared/system-i18n.js';
import { localizedError, textFor } from '../../shared/t.js';

const { t } = textFor(import.meta.url);

export const TAG = MEMORY_TAG.state;
export const SRC = MEMORY_TAG.originals; // IDs of the original branches of a knowledge node (separated by spaces)
export const V = { KNOW: MEMORY_STATE.knowledge, KEEP: MEMORY_STATE.keep, TEMP: MEMORY_STATE.temporary, CAND: MEMORY_STATE.candidate, SINK: MEMORY_STATE.archive };
export const VALUES = [
  { value: V.KNOW, label: t('Established'), title: t('Knowledge you use again and again (set it yourself; tidying with AI never sets it)') },
  { value: V.KEEP, label: t('In regular use'), title: t('Used often. Never suggested for tidying') },
  { value: V.TEMP, label: t('Temporary'), title: t('Temporary. Becomes a candidate when it has not been updated for a while or its due date has passed') },
  { value: V.CAND, label: t('Candidate'), title: t('Candidate for tidying (set by AI or by you). Decide whether to archive it') },
  { value: V.SINK, label: t('To archive'), title: t('Moves to the deep layer the next time you archive (only a mark; it has not moved yet)') },
];
/** Name of a state on the screen (the saved value stays as it is) */
export const stateName = (value) => VALUES.find((v) => v.value === value)?.label ?? value;
/** States removed from archived originals (when they return to the surface) */
export const TRANSIENT = [V.CAND, V.SINK];
export const DEFAULTS = { doneTag: PROGRESS_TAG, doneValues: DONE_VALUES, tempDays: 7, dueTag: SCHEDULE_TAGS.due, splitNodes: 2000, splitBytes: 1000000 };

/** Settings of a map with the defaults. has(key): whether the map has a tag, for the English name of the progress tag. */
export function conf(settings = {}, has = () => false, locale) {
  const c = { ...DEFAULTS, doneTag: defaultTag(has, DEFAULTS.doneTag, locale), ...(settings || {}) };
  if (typeof c.doneValues === 'string') c.doneValues = c.doneValues.split(/[,、，]\s*/).map((s) => s.trim()).filter(Boolean);
  return c;
}

const attrsOf = (n) => n?.meta?.attrs || {};
export const memOf = (n) => { const v = attrsOf(n)[TAG]; return typeof v === 'string' ? v : ''; };
export const isPinned = (n) => !!(n.notePinned || n.textPinned || n.linkPinned);
/** Value of a memory-type tag (IDs of deep originals, separated by spaces or commas, or a list) → array of IDs */
export const idsOf = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,、，]+/) : []).map(String).filter(Boolean);
export const sourcesOf = (n) => idsOf(attrsOf(n)[SRC]);

// Filters for retrieving originals for AI. Later layers win: map defaults → filters saved with the knowledge → this
// request
export const retrievalDefaults = {
  order: 'updated', limit: 30, maxChars: 30000, since: '', until: '', days: 0,
  query: '', exclude: '', tags: [], author: 'all', changesOnly: false,
};
export function retrievalFilters(...layers) {
  const f = { ...retrievalDefaults };
  for (const layer of layers) {
    if (layer == null) continue;
    if (layer.days) { f.since = ''; f.until = ''; }
    if (layer.since || layer.until) f.days = 0;
    for (const key of Object.keys(layer)) {
      if (!Object.hasOwn(f, key)) throw localizedError(t('Unknown filter for originals: {key}', { key }));
      f[key] = layer[key];
    }
  }
  for (const [key, label, min] of [['limit', t('The maximum number'), 1], ['maxChars', t('The maximum length'), 1], ['days', t('The number of recent days'), 0]]) {
    if (!Number.isSafeInteger(f[key]) || f[key] < min) throw localizedError(t('{name} must be a whole number of at least {min}', { name: label, min }));
  }
  for (const day of [f.since, f.until]) {
    if (day === '') continue;
    const date = new Date(day);
    if (typeof day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== day) throw localizedError(t('Enter dates as YYYY-MM-DD'));
  }
  if (f.since && f.until && f.since > f.until) throw localizedError(t('The start date must not be after the end date'));
  if (f.days > 3652059) throw localizedError(t('The number of recent days is too large'));
  if (f.days && (f.since || f.until)) throw localizedError(t('Choose either recent days or a date range'));
  if (!['updated', 'created', 'sunk'].includes(f.order) || !['all', 'user', 'ai'].includes(f.author)
    || typeof f.changesOnly !== 'boolean' || typeof f.query !== 'string' || typeof f.exclude !== 'string') throw localizedError(t('Check the filters for originals'));
  if (!Array.isArray(f.tags) || f.tags.some((c) => !c || typeof c.key !== 'string' || !c.key.trim()
    || (c.value != null && !['string', 'number', 'boolean'].includes(typeof c.value))
    || (c.exclude !== undefined && typeof c.exclude !== 'boolean'))) throw localizedError(t('Check the tag names and conditions'));
  // Fix the order of the keys so that the same conditions compare equal even if their order changes in the JSON of a
  // request
  f.tags = f.tags.map((c) => ({ key: c.key.trim(), ...(c.value != null ? { value: c.value } : {}), exclude: !!c.exclude }));
  return f;
}
/** Nodes never suggested (keep, knowledge, ⭐, and pinned) */
export const keepOut = (n) => [V.KEEP, V.KNOW].includes(memOf(n)) || attrsOf(n)['⭐'] !== undefined || isPinned(n) || sourcesOf(n).length > 0;
/** Knowledge node = has originals (MEMORY_TAG.originals) or was marked as knowledge by the user */
export const isKnowledge = (n) => sourcesOf(n).length > 0 || memOf(n) === V.KNOW;
export const countNodes = (n) => { let c = 0; (function rec(x) { c++; for (const k of x.children || []) rec(k); })(n); return c; };
const walkAll = (n, fn, parent = null) => { fn(n, parent); for (const c of n.children || []) walkAll(c, fn, n); };

/**
 * Decide whether nodes are finished. true = finished / false = not finished / null = unknown (no progress tag)
 * Leaf: only its own tag. Node with children: finished if at least one child is known and all known children are
 * finished. If it has a tag of its own, that must also be finished
 */
export function doneMap(doc, c) {
  const done = new Map(), vals = new Set(c.doneValues.map(String));
  (function rec(n) {
    const own = attrsOf(n)[c.doneTag];
    const hasOwn = own !== undefined && own !== null && own !== '';
    const ownDone = hasOwn ? vals.has(String(own)) : null;
    let r;
    if (!(n.children || []).length) r = ownDone;
    else {
      const ks = n.children.map(rec).filter((x) => x !== null);
      const kidsDone = ks.length ? ks.every(Boolean) : null;
      if (ownDone === false || kidsDone === false) r = false;
      else if (ownDone === true || kidsDone === true) r = true;
      else r = null;
    }
    done.set(n.id, r);
    return r;
  })(doc.root);
  return done;
}

/**
 * Finished branches (only the topmost ones that have children, are finished, and are not the root; without those never
 * suggested or already having a state) → array of nodes
 */
export function doneBranches(doc, c) {
  const done = doneMap(doc, c), out = [];
  (function rec(n, isRoot) {
    if (!isRoot && done.get(n.id) === true && (n.children || []).length) {
      if (!keepOut(n) && !memOf(n)) out.push(n);
      return; // Do not look below (only the topmost branch)
    }
    for (const k of n.children || []) rec(k, false);
  })(doc.root, true);
  return out;
}

/** Time of the last update in the branch (ms) */
export function lastTouched(n) {
  let last = 0;
  walkAll(n, (x) => { const s = x.meta?.system || {}; last = Math.max(last, Date.parse(s.updatedAt || s.createdAt || 0) || 0); });
  return last;
}

/** Temporary nodes no longer needed (not updated for a while, or past their due date) */
export function tempExpired(doc, c, now = Date.now()) {
  const out = [], days = Number(c.tempDays) || DEFAULTS.tempDays, today = new Date(now).toISOString().slice(0, 10);
  walkAll(doc.root, (n, parent) => {
    if (!parent || memOf(n) !== V.TEMP) return;
    const due = attrsOf(n)[c.dueTag];
    if ((typeof due === 'string' && /^\d{4}-\d{2}-\d{2}/.test(due) && due.slice(0, 10) < today) || now - lastTouched(n) > days * 864e5) out.push(n);
  });
  return out;
}

/** Nodes with the value v (except the root) */
export function withValue(doc, v) {
  const out = [];
  walkAll(doc.root, (n, parent) => { if (parent && memOf(n) === v) out.push(n); });
  return out;
}

/** Topmost nodes marked to archive (only the ancestor if an ancestor is also marked) */
export function sinkTargets(doc) {
  const out = [];
  (function rec(n, isRoot) {
    if (!isRoot && memOf(n) === V.SINK) { out.push(n); return; }
    for (const k of n.children || []) rec(k, false);
  })(doc.root, true);
  return out;
}

/** State of tidying (used by the Memory tab and the information attached for AI) */
export function summary(doc, c, now = Date.now()) {
  let surface = 0;
  walkAll(doc.root, () => { surface++; });
  return {
    surface,
    sink: sinkTargets(doc),
    cand: withValue(doc, V.CAND),
    done: doneBranches(doc, c),
    temp: tempExpired(doc, c, now),
    know: (() => { const out = []; walkAll(doc.root, (n, parent) => { if (parent && isKnowledge(n)) out.push(n); }); return out; })(),
  };
}

/** Search words (separated by spaces, all must match) */
export function matcher(query) {
  const terms = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return null;
  return (n) => {
    const hay = [n.text, n.note, n.link, ...Object.entries(attrsOf(n)).map(([k, v]) => k + ' ' + (v === true ? '' : v))].join('\n').toLowerCase();
    return terms.every((term) => hay.includes(term));
  };
}

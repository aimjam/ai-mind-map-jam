import { attrLeaf, attrKeys, flattenAttrs } from './model.js';
import { ACTOR_NAME, PLACEHOLDER, PLACEHOLDER_ENGLISH, ENGLISH_GROUP, ENGLISH_TAG, ENGLISH_VALUE, ORDINARY_ENGLISH, FACET_FLAG, FACET_NONE, LAYER, NEAR_REASON, SYS, SYSTEM_TAG, UPDATE_BUCKET } from './reserved.js';
import { textFor } from './t.js';

const { t } = textFor(import.meta.url);
const tagLabels = {
  depth: t('Depth'),
  parent: t('Parent'),
  children: t('Children'),
  siblings: t('Siblings'),
  position: t('Sibling position'),
  family: t('Parent and children'),
  branch: t('Branch'),
  updated: t('Updated'),
  updatedAt: t('Updated at'),
  updatedBy: t('Updated by'),
  createdAt: t('Created at'),
  createdBy: t('Created by'),
  id: t('ID'),
  layer: t('Layer'),
  near: t('Connection'),
};
const descriptionLabels = {
  depth: t('Number of levels from the root (depth 0)'),
  parent: t('Parent node text. Filtering by this value selects the named parent.'),
  children: t('Number of children. Click the tag name to filter to this node\'s children.'),
  siblings: t('Number of siblings, including this node. Click to filter to nodes that share the same parent.'),
  position: t('Position among siblings (for example, 3/7 is third of seven)'),
  family: t('Parent and child group. Filtering by a parent\'s text selects the parent and its children.'),
  branch: t('This node and its ancestors. Match a branch by its node ID or text to select it and its descendants. Multiple equals conditions match any branch. Use ≠ to exclude a branch.'),
  updated: t('Time ranges that include the last update, such as Today and This week'),
  updatedAt: t('Date and time of the last update. To filter to one day, use Contains with a date such as 2026-11-21.'),
  updatedBy: t('Who last changed the node'),
  createdAt: t('Date and time the node was created'),
  createdBy: t('Who created the node'),
  id: t('Permanent, unique node ID'),
  layer: t('Surface (nodes in the map) or deep (stored nodes, shown only while Recall includes the deep layer)'),
  near: t('How a node is connected to the origin while you recall from a node'),
};
const bucketLabels = {
  hour: t('Within an hour'),
  today: t('Today'),
  yesterday: t('Yesterday'),
  week: t('This week'),
  month: t('This month'),
  earlier: t('Earlier'),
};

const layerLabels = { surface: t('Surface'), deep: t('Deep') };
const nearLabels = {
  origin: t('Origin'), below: t('Below'), above: t('Above'), sibling: t('Sibling'), sameBranch: t('Same main branch'),
  linked: t('Linked'), words: t('Similar words'), sameTag: t('Same tag'), sameTime: t('Same time'), apart: t('Distant'),
};
const actorLabels = { user: t('User'), external: t('File edit'), system: t('System') };
/** System tags with fixed values, and the labels of these values. */
const FIXED_VALUES = {
  [SYSTEM_TAG.updated]: [UPDATE_BUCKET, bucketLabels], [SYSTEM_TAG.layer]: [LAYER, layerLabels], [SYSTEM_TAG.near]: [NEAR_REASON, nearLabels],
  [SYSTEM_TAG.updatedBy]: [ACTOR_NAME, actorLabels], [SYSTEM_TAG.createdBy]: [ACTOR_NAME, actorLabels],
};

const keyOf = (names, value) => Object.keys(names).find((key) => names[key] === value) ?? null;

/** Displayed name of a tag: only the last part, or with full, all levels. Tags without a name of their own keep the stored one. */
export function systemTagName(locale, key, { full = false } = {}) {
  const id = keyOf(SYSTEM_TAG, key);
  if (!id) { const name = locale === 'ja' ? key : ENGLISH_TAG[key] ?? ENGLISH_GROUP[key] ?? key; return full ? name : attrLeaf(name); }
  return (full ? (locale === 'ja' ? SYS : 'System/') : '') + tagLabels[id].in(locale);
}

export function systemTagDescription(locale, key) {
  const id = keyOf(SYSTEM_TAG, key);
  return id ? descriptionLabels[id].in(locale) : '';
}

export function systemValueLabel(locale, key, value) {
  if (ENGLISH_VALUE[key]) return locale === 'ja' ? value : ENGLISH_VALUE[key][value] ?? value;
  const [names, labels] = FIXED_VALUES[key] ?? [];
  const id = names ? keyOf(names, value) : null;
  return id ? labels[id].in(locale) : value;
}

export function canonicalSystemValue(key, value) {
  if (typeof value !== 'string') return value;
  const normalized = value.trim().toLowerCase();
  if (ENGLISH_VALUE[key]) return Object.keys(ENGLISH_VALUE[key]).find((name) => ENGLISH_VALUE[key][name].toLowerCase() === normalized) ?? value;
  if (!FIXED_VALUES[key]) return value;
  return Object.values(FIXED_VALUES[key][0]).find((name) =>
    ['ja', 'en'].some((locale) => systemValueLabel(locale, key, name).toLowerCase() === normalized)) ?? value;
}

export function facetLabel(locale, key, value) {
  if (value === FACET_NONE) return t('(None)').in(locale);
  if (value === FACET_FLAG) return t('(Present)').in(locale);
  return systemValueLabel(locale, key, value);
}

const byEnglishName = new Map([
  ...Object.values(SYSTEM_TAG).map((key) => [systemTagName('en', key, { full: true }).toLowerCase(), key]),
  ...Object.entries(ENGLISH_TAG).map(([key, name]) => [name.toLowerCase(), key]),
]);
/**
 * Stored name for a tag entered by its English name, such as Diagram/Type. Other names stay as they are, and so does a
 * tag that this map already has under exactly that name.
 */
export function canonicalTag(doc, key) {
  const stored = typeof key === 'string' ? byEnglishName.get(key.trim().toLowerCase()) : undefined;
  return stored && !(doc?.root && attrKeys(doc).has(key)) ? stored : key;
}
/** Attributes with the stored names and values. They stay unchanged, also nested, if none has an English name. */
export function canonicalAttrs(doc, attrs) {
  if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) return attrs;
  const flat = Object.entries(flattenAttrs(attrs)), out = flat.map(([key, value]) => { const k = canonicalTag(doc, key); return [k, canonicalSystemValue(k, value)]; });
  return out.some(([k, v], i) => k !== flat[i][0] || v !== flat[i][1]) ? Object.fromEntries(out) : attrs;
}
const canonicalBy = (doc, by) => (typeof by === 'string' && by.startsWith('attr:') ? 'attr:' + canonicalTag(doc, by.slice(5)) : by);
/** A filter with the stored names and values. */
export function canonicalFilter(doc, f) {
  if (!f || typeof f !== 'object') return f;
  const out = { ...f };
  if (Array.isArray(f.tags)) out.tags = f.tags.map((key) => canonicalTag(doc, key));
  for (const list of ['attrs', 'custom']) {
    if (Array.isArray(f[list])) out[list] = f[list].map((c) => { if (!c?.key) return c; const key = canonicalTag(doc, c.key); return { ...c, key, ...(c.value === undefined ? {} : { value: canonicalSystemValue(key, c.value) }) }; });
  }
  if (f.facets && typeof f.facets === 'object') {
    out.facets = Object.fromEntries(Object.entries(f.facets).map(([k, vs]) => { const key = canonicalTag(doc, k); return [key, Array.isArray(vs) ? vs.map((v) => canonicalSystemValue(key, v)) : vs]; }));
  }
  return out;
}
/** Arguments of a map tool with the stored names and values. */
export function canonicalArgs(doc, a) {
  if (!a || typeof a !== 'object') return a;
  const out = { ...a };
  for (const name of ['attrs', 'custom']) if (a[name]) out[name] = canonicalAttrs(doc, a[name]);
  for (const name of ['tags', 'addTags', 'removeTags']) if (Array.isArray(a[name])) out[name] = a[name].map((key) => canonicalTag(doc, key));
  for (const name of ['key', 'from', 'to']) if (typeof a[name] === 'string') out[name] = canonicalTag(doc, a[name]);
  if (Array.isArray(a.children)) out.children = a.children.map((child) => canonicalArgs(doc, child));
  if (a.filter) out.filter = canonicalFilter(doc, a.filter);
  if (a.sort?.by) out.sort = { ...a.sort, by: canonicalBy(doc, a.sort.by) };
  if (Array.isArray(a.sort?.levels)) out.sort = { ...out.sort, ...a.sort, ...(a.sort.by ? { by: canonicalBy(doc, a.sort.by) } : {}), levels: a.sort.levels.map((level) => ({ ...level, by: canonicalBy(doc, level.by) })) };
  return out;
}
/**
 * The ordinary tag a feature uses by default, such as Progress. has(key): whether the map has the tag. The English one is
 * used if only that is in the map, or if neither is and the screen is English.
 */
export function defaultTag(has, key, locale = 'ja') {
  const english = ORDINARY_ENGLISH[key];
  return !english || has(key) || (!has(english) && locale === 'ja') ? key : english;
}

/** Stored word for one that may be English: names and english are matching tables of shared/reserved.js. */
export function canonicalWord(names, english, word) {
  const normalized = word.trim().toLowerCase(), id = Object.keys(names).find((k) => names[k] === word.trim() || english[k]?.toLowerCase() === normalized);
  return id ? names[id] : word;
}
const PREFIXES = ['parentTag', 'tag'];
/** Placeholder of a template or argument with the stored words: {{tag:Owner}}, {{parent.text}}. */
export function canonicalPlaceholder(key) {
  const prefix = PREFIXES.find((k) => key.toLowerCase().startsWith(PLACEHOLDER_ENGLISH[k]));
  return prefix ? PLACEHOLDER[prefix] + key.slice(PLACEHOLDER_ENGLISH[prefix].length) : canonicalWord(PLACEHOLDER, PLACEHOLDER_ENGLISH, key);
}

// Data model shared by the server and the browser.
// See docs/DATA_FORMAT.md for the map document.

import { textFor, localizedError, errorIn } from './t.js';
import {
  ACTOR_NAME, CALC_FILTERED_ALIAS, CALC_FUNC_NAMES, CALC_NODE, CALC_NODE_ENGLISH, CALC_SCOPE_NAMES, CONDITION_JOIN, DEFAULT_ROOT_TEXT, DEFAULT_TITLE,
  FACET_FLAG, FACET_NONE, INTENT, INTENT_ENGLISH, INTENT_MARK, LAYER, RULE_NOTE, SYS, SYSTEM_TAG, UNTITLED_NODE, UPDATE_BUCKET, WEIGHT_KEY, YES,
} from './reserved.js';

export { FACET_FLAG, FACET_NONE, SYS, WEIGHT_KEY };

const { t: localized } = textFor(import.meta.url);
export const ruleTargetLabels = {
  system: localized('System tags (automatic)'),
  flag: localized('Tags without values (markers such as Important)'),
  valued: localized('Any attribute with a value'),
  number: localized('Number attributes'),
  text: localized('Text attributes'),
  date: localized('Date attributes'),
  select: localized('Choice attributes'),
  list: localized('List attributes'),
  boolean: localized('Yes/no attributes'),
};
const ruleConditionLabels = {
  empty: localized('The value is missing'),
  filled: localized('A value is present'),
  eq: localized('The value is any of {values}'),
  ne: localized('The value matches none of {values}'),
  has: localized('The value contains any of {values}'),
  nhas: localized('The value contains none of {values}'),
  gte: localized('Value ≥ {value}'),
  lte: localized('Value ≤ {value}'),
  gt: localized('Value > {value}'),
  lt: localized('Value < {value}'),
};
const ruleWhenLabels = {
  selected: localized(', only when the node is selected'),
  hover: localized(', only when hovering'),
  always: localized('Always'),
};
export const ruleFormatLabels = {
  flag: localized('tag name'),
  both: localized('tag name and value'),
  value: localized('value only'),
  name: localized('tag name only'),
  dot: localized('colored dot only'),
};
const ruleRangeLabels = {
  'gte lte': localized('{lower} ≤ value ≤ {upper}'),
  'gte lt': localized('{lower} ≤ value < {upper}'),
  'gt lte': localized('{lower} < value ≤ {upper}'),
  'gt lt': localized('{lower} < value < {upper}'),
};

export const FORMAT = 'aimm/2';
const ENC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Globally unique ID (ULID: 26 characters that sort by time). */
export function ulid(t = Date.now()) {
  let s = '';
  for (let i = 0; i < 10; i++) { s = ENC[t % 32] + s; t = Math.floor(t / 32); }
  const r = new Uint8Array(16);
  globalThis.crypto.getRandomValues(r);
  for (const b of r) s += ENC[b % 32];
  return s;
}

export const nowISO = () => new Date().toISOString();

// ---------- Attributes: tags, tags with values, and fields in one system ----------
// meta.attrs of a node is a flat table of { "name": value }. A name such as "parent/child" forms a hierarchy.
// true: a tag without a value.
// Number: a weighted tag.
// Text, date, boolean, or array: a field.
// The definition is doc.schema.attrs["name"] = { type, show, color, options, label }.
export const ATTR_TYPES = ['auto', 'number', 'percent', 'bar', 'text', 'longtext', 'file', 'memory', 'date', 'boolean', 'select', 'list'];

export const splitAttrOptions = (text) => [...new Set(text.split(/[,、，]\s*/).map((item) => item.trim()).filter(Boolean))];

/** Nested {a:{b:1}} to flat {"a/b":1}. "_" holds the value of the parent itself. */
export function flattenAttrs(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj || {})) {
    const key = k === '_' && prefix ? prefix : prefix ? prefix + '/' + k : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flattenAttrs(v, key, out); else out[key] = v;
  }
  return out;
}
/** All tags of a map: on nodes, defined, or with comments. */
export function attrKeys(doc) {
  const keys = new Set([...Object.keys(doc.schema?.attrs || {}), ...Object.keys(doc.attrComments || {})]);
  walk(doc.root, (node) => { for (const key of Object.keys(node.meta.attrs)) keys.add(key); });
  return keys;
}
/** Flat {"a/b":1} to nested {a:{b:1}}, for results returned to AI agents. */
export function nestAttrs(attrs) {
  const out = {};
  for (const key of Object.keys(attrs || {}).sort()) {
    const parts = key.split('/');
    let o = out;
    parts.forEach((p, i) => {
      const last = i === parts.length - 1;
      const cur = o[p];
      const isObj = cur && typeof cur === 'object' && !Array.isArray(cur);
      if (last) { if (isObj) cur._ = attrs[key]; else o[p] = attrs[key]; }
      else { if (!isObj) o[p] = cur === undefined ? {} : { _: cur }; o = o[p]; }
    });
  }
  return out;
}
export const attrLeaf = (key) => String(key).split('/').pop();
// ---------- Node links to local files and folders ----------
// A link can be a URL or a path such as C:\…, \\server\…, file:///…, or /…. Browsers cannot open paths, so the server
// opens them with open_path in the default app. Quotes around a link are removed.
/** Remove surrounding spaces and quotes. "Copy as path" in Explorer adds quotes. */
export const cleanLink = (link) => String(link ?? '').trim().replace(/^["']+|["']+$/g, '').trim();
/** Whether the link is a local path rather than a URL. */
export const isLocalLink = (link) => { const s = cleanLink(link); return /^[a-zA-Z]:[\\/]/.test(s) || /^\\\\[^\\]/.test(s) || /^file:\/\//i.test(s) || /^\/(?!\/)/.test(s) || /^~[\\/]/.test(s); };
/**
 * Web link to open in a new tab, or null for a kind that would run code or show made-up contents (javascript:, data:, and
 * others). Browsers ignore control characters and spaces in the name of the kind, so they are ignored here too.
 */
export const webLink = (link) => { const s = cleanLink(link); return !s || /^(javascript|vbscript|data|blob|filesystem):/i.test(s.replace(/[\u0000-\u0020]/g, '')) ? null : s; };
/** Last part of the path: the file or folder name. */
export const linkName = (link) => { const s = cleanLink(link).replace(/[\\/]+$/, ''); try { return decodeURIComponent(s.split(/[\\/]/).pop() || s); } catch { return s.split(/[\\/]/).pop() || s; } };
/**
 * Treat a name with an extension as a file, otherwise as a folder. Only for choosing an icon: the server checks
 * before opening.
 */
export const linkLooksFile = (link) => /\.[A-Za-z0-9]{1,8}$/.test(linkName(link));
/**
 * Extensions of files that can run programs. By default, clicking such a link only shows the file in its folder.
 * Opening requires the setting on the Display tab and an allowed file type (server/core/launch.js).
 */
export const EXEC_EXTS = ['.exe', '.bat', '.cmd', '.com', '.ps1', '.psm1', '.psd1', '.vbs', '.vbe', '.js', '.jse', '.mjs', '.wsf', '.wsh', '.ws', '.hta', '.msi', '.msp', '.mst',
  '.lnk', '.url', '.pif', '.scf', '.appref-ms', '.application', '.settingcontent-ms', '.reg', '.inf', '.cpl', '.msc', '.scr', '.gadget', '.chm', '.jar', '.sh', '.py', '.pyw',
  // Office files that can hold macros. Formats without macros (.xlsx, .docx, .pptx) open normally and are not listed.
  '.xlsm', '.xlsb', '.xls', '.xltm', '.xlt', '.xlam', '.xla', '.docm', '.dotm', '.doc', '.dot', '.pptm', '.potm', '.ppsm', '.ppam', '.ppa', '.ppt', '.pot', '.pps', '.sldm',
  '.accdb', '.accde', '.mdb', '.mde'];
/** File types allowed from the start: common documents, images, shortcuts, and batch files. See server/core/launch.js. */
export const COMMON_DOC_EXTS = ['.xlsx', '.docx', '.pptx', '.pdf', '.txt', '.csv', '.md', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'];
export const DEFAULT_OPEN_EXTS = ['.lnk', '.bat', '.cmd', ...COMMON_DOC_EXTS];
/** Extensions of Office files that can hold macros, used to choose the guidance text. */
export const MACRO_EXTS = ['.xlsm', '.xlsb', '.xls', '.xltm', '.xlt', '.xlam', '.xla', '.docm', '.dotm', '.doc', '.dot', '.pptm', '.potm', '.ppsm', '.ppam', '.ppa', '.ppt', '.pot', '.pps', '.sldm', '.accdb', '.accde', '.mdb', '.mde'];
/** Extension of the link in lowercase with the leading ".", or an empty string. */
export const linkExt = (link) => { const m = /\.([A-Za-z0-9-]{1,24})$/.exec(linkName(link)); return m ? '.' + m[1].toLowerCase() : ''; };
/** Whether the link points to a file that can run, such as a shortcut or batch file. */
export const linkIsExec = (link) => !!link && isLocalLink(link) && EXEC_EXTS.includes(linkExt(link));
/** Extensions that browsers can display as images, for image preview and pinning. */
export const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'ico', 'apng', 'jfif'];
/** Whether the link is an image, judged by extension. Ignores ? and # in URLs. data:image/… also counts. */
export const linkIsImage = (link) => {
  const s = cleanLink(link);
  if (!s) return false;
  if (/^data:image\//i.test(s)) return true;
  const name = isLocalLink(s) ? linkName(s) : linkName(s.replace(/[?#].*$/, ''));
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(name);
  return !!m && IMAGE_EXTS.includes(m[1].toLowerCase());
};
/** Whether the link points to a local or web Markdown file. */
export function linkIsMarkdown(link) {
  const s = cleanLink(link);
  if (isLocalLink(s)) return /^(\.md|\.markdown)$/.test(linkExt(s));
  if (!/^https?:\/\//i.test(s)) return false;
  try { return /^(\.md|\.markdown)$/.test(linkExt(new URL(s).pathname)); } catch { return false; }
}
export const linkCanPin = (link) => linkIsImage(link) || linkIsMarkdown(link);
// ---------- Icons, which are a kind of tag ----------
// - A tag named only with emoji, such as "⭐", is an icon tag. A node shows just the emoji before its text, whatever
// the
// display rules say. Only show:false in the definition hides it.
// - Other tags can have an icon as a label through the definition, such as {icon:"⭐"}. The chip then starts with the
// icon.
const EMOJI_PART = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u;
/**
 * Whether the tag is an icon tag, judged by the last part of its name. Results are cached because every render checks
 * every attribute.
 */
const iconKeyMemo = new Map();
export function isIconKey(key) {
  const k = String(key);
  let r = iconKeyMemo.get(k);
  if (r === undefined) { r = iconKeyTest(k); if (iconKeyMemo.size > 5000) iconKeyMemo.clear(); iconKeyMemo.set(k, r); }
  return r;
}
function iconKeyTest(key) {
  const leaf = attrLeaf(key);
  return !!leaf && leaf.length <= 16 && EMOJI_PART.test(leaf) && /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\p{Emoji_Modifier}|⃣|️|‍)+$/u.test(leaf) && !/^[0-9#*]+$/.test(leaf);
}
/** Displayed tag name, with its label icon in front. */
export const tagLabel = (doc, key) => {
  const def = doc?.schema?.attrs?.[key];
  const icon = isIconKey(key) ? '' : def?.icon;
  return (icon ? icon + ' ' : '') + (def?.label || attrLeaf(key));
};
export const attrDepth = (key) => String(key).split('/').length - 1;
/** Whether the node has the tag itself or any tag below it ("tag/…"). */
// ---------- System tags: calculated from position and history, never saved, read-only ----------
export const isSystemKey = (k) => String(k).startsWith(SYS);
/** All system tags. Their displayed names and descriptions are in shared/system-i18n.js. */
export const SYSTEM_TAGS = Object.values(SYSTEM_TAG);
/**
 * Name of the branch system tag, and the key of the ancestor IDs, which computeSystemAttrs adds as a hidden unnamed
 * entry.
 */
export const BRANCH_KEY = SYSTEM_TAG.branch;
export const BRANCH_IDS = Symbol('branchIds');
/** Hidden unnamed entries for recalling (shared/recall.js). DEEP marks a node of the deep layer that was inserted for display (on the node), and NEAR is the strength of the connection to the origin (on the system tags). */
export const DEEP = Symbol('deep');
export const NEAR = Symbol('near');
/** Results of the tags with a formula { tag: number | undefined (cannot be calculated) }, added by attachCalcs. Filters and sorting compare these values. */
export const CALC = Symbol('calc');
/**
 * Add the calculated results to the system tags of nodes with formulas, and remove those of formulas that are gone.
 * calcs are the results without a filter (computeCalcs(doc)). With filtered values, the test would change the values
 * and the values the test, endlessly.
 */
export function attachCalcs(sysMap, doc, calcs) {
  if (!sysMap || !doc?.root) return sysMap;
  walk(doc.root, (n) => {
    const a = sysMap.get(n.id);
    if (!a) return;
    const keys = calcs ? Object.keys(n.meta?.attrs || {}).filter((k) => isFormulaValue(n.meta.attrs[k])) : [];
    if (keys.length) a[CALC] = Object.fromEntries(keys.map((k) => [k, calcs.get(n.id)?.[k]]));
    else if (a[CALC]) delete a[CALC];
  });
  return sysMap;
}
/** Values that filters, sorting, and analysis compare: tags and system tags, with formulas as their results. */
export const condAttrs = (node, sysAttrs = null) => ({ ...(node.meta?.attrs || {}), ...(sysAttrs || {}), ...(sysAttrs?.[CALC] || {}) });
const conflictText = localized('The {field} changed after you started editing. Read the current contents again before changing it.');
/** The same part was changed elsewhere after editing started (expect of update_node). The app then asks which text to keep. */
export const conflictError = (field) => localizedError(conflictText.with({ field }));
export const isConflict = (err) => err?.text?.source?.en === conflictText.source.en;
/** Whether a node with these system tags is in the branch of X (a node ID or text): X itself or a descendant. */
export const inBranch = (sysAttrs, x) => !!sysAttrs && !!(sysAttrs[BRANCH_IDS]?.includes(String(x)) || sysAttrs[BRANCH_KEY]?.includes(String(x)));
/** Displayed name of who made a change, as on the screen: user, ai:claude, and so on. */
export const actorName = (a) => (!a ? '' : Object.hasOwn(ACTOR_NAME, a) ? ACTOR_NAME[a] : a.startsWith('ai') ? 'AI' + (a.includes(':') ? '(' + a.split(':')[1] + ')' : '') : a);
/** Date and time of system tags in local time, "YYYY-MM-DD HH:MM". Text order equals time order. */
export function sysDateText(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return undefined;
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
export const UPDATE_BUCKETS = Object.values(UPDATE_BUCKET);
/**
 * Periods that contain the update time, narrowest first. 30 minutes ago gives the last hour, today, this week, and
 * this month.
 */
export function updateBuckets(iso, now = Date.now()) {
  const t = Date.parse(iso);
  if (!t) return [UPDATE_BUCKET.earlier];
  const out = [];
  if (now - t <= 3600e3 && now >= t) out.push(UPDATE_BUCKET.hour);
  const d0 = new Date(now); d0.setHours(0, 0, 0, 0);
  const y0 = new Date(d0); y0.setDate(y0.getDate() - 1);
  if (t >= d0.getTime()) out.push(UPDATE_BUCKET.today); else if (t >= y0.getTime()) out.push(UPDATE_BUCKET.yesterday);
  const w0 = new Date(d0); w0.setDate(w0.getDate() - ((w0.getDay() + 6) % 7)); // Weeks start on Monday
  if (t >= w0.getTime()) out.push(UPDATE_BUCKET.week);
  const m0 = new Date(d0); m0.setDate(1);
  if (t >= m0.getTime()) out.push(UPDATE_BUCKET.month);
  if (!out.length) out.push(UPDATE_BUCKET.earlier);
  return out;
}
/** Calculate the system tags of the whole map: node ID to { system tag: value }. */
/** Node name used in system tags: values for parent and family, and filters for children and siblings. */
export const sysNodeName = (n) => oneLine(n.text || '', 30) || UNTITLED_NODE;
/** System tags of one node. up: the parent's system tags (null for the root). index: position among siblings, from 0. */
function sysAttrsOf(n, parent, depth, up, index, now) {
  const name = sysNodeName;
  const a = { [SYSTEM_TAG.depth]: depth, [SYSTEM_TAG.children]: (n.children || []).length };
  a[BRANCH_KEY] = [name(n), ...(up?.[BRANCH_KEY] || [])];
  a[BRANCH_IDS] = [n.id, ...(up?.[BRANCH_IDS] || [])];
  if (parent) {
    a[SYSTEM_TAG.parent] = name(parent);
    a[SYSTEM_TAG.siblings] = parent.children.length;
    a[SYSTEM_TAG.position] = `${index + 1}/${parent.children.length}`;
  }
  const fam = [...(parent ? [name(parent)] : []), ...((n.children || []).length ? [name(n)] : [])];
  if (fam.length) a[SYSTEM_TAG.family] = fam;
  const sys = n.meta?.system || {};
  a[SYSTEM_TAG.updated] = updateBuckets(sys.updatedAt, now);
  const put = (k, v) => { if (v !== undefined && v !== '') a[k] = v; };
  put(SYSTEM_TAG.updatedAt, sysDateText(sys.updatedAt));
  put(SYSTEM_TAG.updatedBy, actorName(sys.updatedBy));
  put(SYSTEM_TAG.createdAt, sysDateText(sys.createdAt));
  put(SYSTEM_TAG.createdBy, actorName(sys.createdBy));
  put(SYSTEM_TAG.id, n.id);
  put(SYSTEM_TAG.layer, n[DEEP] ? LAYER.deep : LAYER.surface);
  return a;
}
export function computeSystemAttrs(doc, now = Date.now()) {
  const map = new Map();
  (function rec(n, parent, depth, index) {
    map.set(n.id, sysAttrsOf(n, parent, depth, parent ? map.get(parent.id) : null, index, now)); // The parent is already calculated
    (n.children || []).forEach((c, i) => rec(c, n, depth + 1, i));
  })(doc.root, null, 0, 0);
  return map;
}
/**
 * Recalculate system tags only for changed nodes, when contents changed but no node was added, removed, or moved.
 * prev: the previous result. index: ID to { node, parent, depth }. ids: nodes with changed contents.
 * A renamed node also changes the branch, parent, and family tags of its descendants, so they are recalculated too.
 * Other nodes keep the same result objects.
 */
export function updateSystemAttrs(prev, index, ids, now = Date.now()) {
  const map = new Map(prev);
  const redo = (n, parent, depth, deep) => {
    const pos = parent ? parent.children.indexOf(n) : 0;
    const before = map.get(n.id);
    const a = sysAttrsOf(n, parent, depth, parent ? map.get(parent.id) : null, pos, now);
    map.set(n.id, a);
    const renamed = before?.[BRANCH_KEY]?.[0] !== a[BRANCH_KEY][0];
    if (deep || renamed) for (const c of n.children || []) redo(c, n, depth + 1, true);
    else for (const c of n.children || []) { // Children use the parent's name, so skip them when the name is unchanged
      const ca = map.get(c.id);
      if (ca && ca[SYSTEM_TAG.parent] !== a[BRANCH_KEY][0]) redo(c, n, depth + 1, true);
    }
  };
  for (const id of ids) {
    const e = index.get(id);
    if (e) redo(e.node, e.parent || null, e.depth, false);
  }
  return map;
}
/** Value text for a chip. The updated tag shows only its narrowest period. */
export const sysValueText = (key, v) => ((key === SYSTEM_TAG.updated || key === BRANCH_KEY) && Array.isArray(v) ? v[0] : null); // The branch tag shows the node's own name

export function hasTag(node, tag, attrs = null) {
  const a = attrs || node.meta?.attrs || {};
  if (a[tag] !== undefined) return true;
  const pre = tag + '/';
  for (const k in a) if (k.startsWith(pre)) return true;
  return false;
}
// ---------- Parts of the display on nodes: value kinds, conditions, forms, and timing ----------
// Whether a tag is shown is decided by the display rules below (showRules and attrDecision).

/** Value kinds, used as targets of display rules. */
export const ATTR_KINDS = ['flag', 'number', 'text', 'date', 'select', 'list', 'boolean'];
export const SHOW_WHEN_OPS = ['eq', 'ne', 'has', 'nhas', 'gte', 'lte', 'gt', 'lt'];
export const SHOW_AS = ['both', 'value', 'name', 'dot'];
export const SHOW_ON = ['always', 'selected', 'hover'];

/**
 * Types treated as numbers. percent draws a bar from 0 to 100. bar fills relative to the largest value of the tag in
 * the map (plugins/gauge/).
 */
export const NUMBER_TYPES = ['number', 'percent', 'bar'];
export const isNumberType = (type) => NUMBER_TYPES.includes(type);
/** Kind of a value. No value (true) is always flag. Otherwise the defined type decides, then the form of the value. */
export function attrKind(value, def) {
  if (value === true) return 'flag';
  if (def?.type === 'longtext') return 'text'; // Display rules treat long text as text
  if (def?.type === 'percent' || def?.type === 'bar') return 'number'; // Display rules and filters treat percentages and bars as numbers
  if (def?.type === 'file') return 'text'; // Display rules treat a file (a path in the map's data folder) as text
  if (def?.type === 'memory') return 'text'; // Display rules treat a memory (the ID of an original in the deep layer, whose chip the memory plugin turns into a button) as text
  if (ATTR_KINDS.includes(def?.type)) return def.type;
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (Array.isArray(value)) return 'list';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return 'date';
  return 'text';
}
/**
 * Whether the value meets the condition. eq, ne, has, and nhas accept several values separated by commas. An empty
 * condition always matches.
 */
export function matchShowWhen(cond, value) {
  if (!cond || !SHOW_WHEN_OPS.includes(cond.op) || cond.value === undefined || String(cond.value).trim() === '') return true;
  const vals = Array.isArray(value) ? value.map(String) : [value === true ? '' : String(value)];
  const want = String(cond.value).split(/[,、]\s*/).map((s) => s.trim()).filter(Boolean);
  const isNum = (x) => x !== '' && !Number.isNaN(Number(x));
  const cmp = (a, b) => (isNum(a) && isNum(b) ? Number(a) - Number(b) : String(a).localeCompare(String(b), 'ja', { numeric: true }));
  switch (cond.op) {
    case 'eq': return vals.some((v) => want.includes(v));
    case 'ne': return !vals.some((v) => want.includes(v));
    case 'has': return vals.some((v) => want.some((w) => v.includes(w)));
    case 'nhas': return !vals.some((v) => want.some((w) => v.includes(w)));
    default: {
      const w = want[0];
      return vals.some((v) => { const c = cmp(v, w); return cond.op === 'gte' ? c >= 0 : cond.op === 'lte' ? c <= 0 : cond.op === 'gt' ? c > 0 : c < 0; });
    }
  }
}
// ---------- Display rules: one list per map in settings.showRules ----------
// 1. A tag defined with show:false is never shown.
// 2. The first matching rule, from the top, decides whether to show the tag, in which form, and when.
// 3. If no rule matches, settings.showFallback decides: 'hide' (default) or 'show'.
// A tag defined with show:true is shown even if steps 2 and 3 hide it. Its form still follows the rules.
// Rule: { id, target: { kind: 'all' } | { kind: 'type', type } | { kind: 'tag', key, sub }, when: [{op, value}] (all
// must match), depth: {min,max}, branch: node ID, show: true|false, as, on, off: true = disabled, note }
export const RULE_TYPES = ['system', 'flag', 'valued', 'number', 'text', 'date', 'select', 'list', 'boolean'];
export const COND_OPS = [...SHOW_WHEN_OPS, 'empty', 'filled'];
export const RULE_FALLBACK = ['hide', 'show'];

/** One value condition: without a value, with a value, or a comparison. */
export function matchCond(c, value) {
  if (c?.op === 'empty') return value === true;
  if (c?.op === 'filled') return value !== true;
  return matchShowWhen(c, value);
}
/** Normalize a rule: fill in defaults and drop invalid values. Used by both the tools and the screen. */
export function normalizeRule(r = {}) {
  const t = r.target || {};
  const target = t.kind === 'type' && RULE_TYPES.includes(t.type) ? { kind: 'type', type: t.type }
    : t.kind === 'tag' && String(t.key || '').trim() ? { kind: 'tag', key: String(t.key).trim(), ...(t.sub === false ? { sub: false } : {}) }
    : { kind: 'all' };
  const when = (Array.isArray(r.when) ? r.when : r.when ? [r.when] : [])
    .filter((c) => c && COND_OPS.includes(c.op) && (c.op === 'empty' || c.op === 'filled' || String(c.value ?? '').trim() !== ''))
    .map((c) => (c.op === 'empty' || c.op === 'filled' ? { op: c.op } : { op: c.op, value: String(c.value).trim() }));
  const n = (x) => (x === null || x === undefined || x === '' || !Number.isFinite(Number(x)) ? null : Math.max(0, Math.round(Number(x))));
  const min = n(r.depth?.min), max = n(r.depth?.max);
  const out = { id: r.id || ulid(), target };
  if (when.length) out.when = when;
  if (min !== null || max !== null) out.depth = { ...(min !== null ? { min } : {}), ...(max !== null ? { max } : {}) };
  if (r.branch) out.branch = String(r.branch);
  out.show = r.show !== false;
  if (out.show && SHOW_AS.includes(r.as) && r.as !== 'both') out.as = r.as;
  if (out.show && SHOW_ON.includes(r.on) && r.on !== 'always') out.on = r.on;
  if (r.off) out.off = true;
  if (r.note) out.note = String(r.note);
  return out;
}
/**
 * Default rule for system tags: show the update period only on recently changed nodes. It is an ordinary row that can
 * be changed or removed.
 */
export const SYSTEM_DEFAULT_RULES = () => [normalizeRule({
  id: 'sys-update', target: { kind: 'tag', key: SYSTEM_TAG.updated, sub: false }, when: [{ op: 'eq', value: [UPDATE_BUCKET.hour, UPDATE_BUCKET.today, UPDATE_BUCKET.yesterday].join(', ') }],
  note: RULE_NOTE.recentUpdates,
})];
/** Default rules of a map without settings: show flags and numbers. */
const STANDARD_RULES = () => ['flag', 'number'].map((t) => normalizeRule({ id: 'std-' + t, target: { kind: 'type', type: t } }));
/** Current rules in order. The default system tag rule comes first until the map saves its rules for the first time. */
export function showRules(doc) {
  const st = doc?.settings || {};
  const sysDefaults = st.sysRulesInit ? [] : SYSTEM_DEFAULT_RULES();
  return [...sysDefaults, ...(Array.isArray(st.showRules) ? st.showRules : STANDARD_RULES())];
}
/**
 * Convert earlier settings (settings.attrAutoShow, showWhen per tag, and others) to equivalent display rules.
 * Runs once on load, in normalizeDoc. Returns true if anything was converted.
 */
function migrateShowSettings(doc) {
  const st = doc.settings, defs = doc.schema.attrs;
  const OLD = ['showWhen', 'showAs', 'showOn', 'showDepth', 'showBranch'];
  const oldDefs = Object.entries(defs).filter(([, d]) => OLD.some((k) => d[k] !== undefined));
  if (st.attrAutoShow === undefined && !oldDefs.length) return false;
  const tagRules = oldDefs.map(([k, d]) => normalizeRule({ id: 'old-' + k, target: { kind: 'tag', key: k }, when: d.showWhen ? [d.showWhen] : [], depth: d.showDepth, branch: d.showBranch, as: d.showAs, on: d.showOn }));
  if (Array.isArray(st.showRules)) st.showRules = [...tagRules, ...st.showRules];
  else {
    const all = ATTR_KINDS, a = st.attrAutoShow;
    const kinds = Array.isArray(a) ? all.filter((k) => a.includes(k)) : a === 'all' ? all : a === 'none' ? [] : ['flag', 'number'];
    st.showRules = [...tagRules, ...kinds.map((k) => normalizeRule({ id: 'std-' + k, target: { kind: 'type', type: k } }))];
  }
  delete st.attrAutoShow;
  for (const [, d] of oldDefs) for (const k of OLD) delete d[k];
  return true;
}
export const showFallback = (doc) => (doc?.settings?.showFallback === 'show' ? 'show' : 'hide');
/** Whether the rule applies to the attribute: its name, value, and place. */
export function ruleMatches(r, key, value, def, ctx = {}) {
  const t = r.target || { kind: 'all' };
  const sys = isSystemKey(key);
  // Only rules for system tags, or rules that name the tag, apply to system tags. Rules for all tags or a value kind
  // would show too many.
  if (t.kind === 'type') {
    if (t.type === 'system') { if (!sys) return false; }
    else {
      if (sys) return false;
      const kind = attrKind(value, def);
      if (t.type === 'valued' ? kind === 'flag' : kind !== t.type) return false;
    }
  } else if (t.kind === 'tag') {
    if (!(key === t.key || (t.sub !== false && key.startsWith(t.key + '/')))) return false;
  } else if (sys) return false;
  for (const c of r.when || []) if (!matchCond(c, value)) return false;
  if (r.depth && typeof ctx.depth === 'number') {
    if (typeof r.depth.min === 'number' && ctx.depth < r.depth.min) return false;
    if (typeof r.depth.max === 'number' && ctx.depth > r.depth.max) return false;
  }
  if (r.branch && ctx.inBranch && !ctx.inBranch(r.branch)) return false;
  return true;
}
/**
 * Display decision and its reason: { display: null | {as, on}, by: 'tag-hide'|'tag-show'|'rule'|'fallback', rule }.
 * Optional ctx: { depth: level with root = 0, inBranch: (nodeId) => whether the node is in that branch }. Without
 * ctx, place conditions are ignored.
 */
export function attrDecision(doc, key, value, ctx = {}) {
  const def = doc?.schema?.attrs?.[key] || {};
  if (def.show === false) return { display: null, by: 'tag-hide' };
  // Icon tags show just the emoji before the text, whatever the rules say
  if (isIconKey(key)) return { display: { as: 'icon', on: 'always' }, by: 'tag-show' };
  const rule = showRules(doc).find((r) => !r.off && ruleMatches(r, key, value, def, ctx));
  // If no rule matches, system tags stay hidden. The fallback in step 3 applies only to other tags.
  const shown = rule ? rule.show !== false : !isSystemKey(key) && showFallback(doc) === 'show';
  const form = { as: SHOW_AS.includes(rule?.as) ? rule.as : 'both', on: SHOW_ON.includes(rule?.on) ? rule.on : 'always' };
  if (shown) return { display: form, by: rule ? 'rule' : 'fallback', rule };
  if (def.show === true) return { display: form, by: 'tag-show', rule };
  return { display: null, by: rule ? 'rule' : 'fallback', rule };
}
/** How to show the attribute on a node: { as, on }, or null to hide it. */
export function attrDisplay(doc, key, value, ctx = {}) { return attrDecision(doc, key, value, ctx).display; }
/** Whether the attribute is shown on a node, ignoring place conditions. */
export function attrShown(doc, key, value) { return !!attrDisplay(doc, key, value); }
/** Rules that target the tag, including rules that cover its lower levels. */
export const rulesForTag = (doc, key) => showRules(doc).filter((r) => r.target?.kind === 'tag' && (r.target.key === key || (r.target.sub !== false && key.startsWith(r.target.key + '/'))));
/** Text for a rule target, such as attributes with numbers or one named tag. */
export function ruleTargetText(target = {}, locale = 'ja') {
  if (target.kind === 'type') return RULE_TYPES.includes(target.type) ? ruleTargetLabels[target.type].in(locale) : target.type;
  if (target.kind === 'tag') return localized('Tag “{key}”', { key: target.key }).in(locale) + (target.sub === false ? '' : localized(' (including “{key}/…” tags)', { key: target.key }).in(locale));
  return localized('Any tag or attribute (excluding system tags)').in(locale);
}
/** Text for one value condition, such as "value is at least 2". */
export function condText(condition, locale = 'ja') {
  if (!COND_OPS.includes(condition.op)) return '';
  if (['filled', 'empty'].includes(condition.op)) return ruleConditionLabels[condition.op].in(locale);
  if (['eq', 'ne', 'has', 'nhas'].includes(condition.op)) {
    const values = String(condition.value ?? '').split(/[,、]\s*/).map((value) => value.trim()).filter(Boolean).map((value) => localized('“{value}”', { value }).in(locale));
    const join = locale === 'ja' ? CONDITION_JOIN[condition.op] : ', ';
    return ruleConditionLabels[condition.op].with({ values: values.join(join) }).in(locale);
  }
  return ruleConditionLabels[condition.op].with({ value: condition.value }).in(locale);
}
/** Text for a rule result, such as "show on node (name and value)" or "hide". */
export function ruleResultText(rule, locale = 'ja') {
  if (rule.show === false) return localized('Hide').in(locale);
  const flag = rule.target?.kind === 'type' && rule.target.type === 'flag';
  const format = flag && ['both', 'value'].includes(rule.as || 'both') ? 'flag' : rule.as || 'both';
  const time = ['selected', 'hover'].includes(rule.on) ? ruleWhenLabels[rule.on].in(locale) : '';
  return localized('Show ({format}{time})', { format: ruleFormatLabels[format].in(locale), time }).in(locale);
}
/** Describe a rule in one sentence: target, conditions, then result. */
export function ruleSummary(rule, nodeText = (id) => id, locale = 'ja') {
  let conditions = [...(rule.when || [])];
  const lower = conditions.filter((condition) => ['gte', 'gt'].includes(condition.op));
  const upper = conditions.filter((condition) => ['lte', 'lt'].includes(condition.op));
  const clauses = [];
  if (lower.length === 1 && upper.length === 1) {
    const [lo] = lower, [hi] = upper;
    clauses.push(ruleRangeLabels[lo.op + ' ' + hi.op].with({ lower: lo.value, upper: hi.value }).in(locale));
    conditions = conditions.filter((condition) => condition !== lo && condition !== hi);
  }
  clauses.push(...conditions.map((condition) => condText(condition, locale)));
  const depth = rule.depth;
  if (depth) clauses.push(depth.min != null && depth.max != null
    ? localized('Nodes at depth {min}–{max}', { min: depth.min, max: depth.max }).in(locale)
    : depth.min != null ? localized('Nodes at depth {min} or more', { min: depth.min }).in(locale) : localized('Nodes at depth {max} or less', { max: depth.max }).in(locale));
  if (rule.branch) clauses.push(localized('Inside branch “{name}”', { name: nodeText(rule.branch) }).in(locale));
  const all = !rule.target || rule.target.kind === 'all';
  const target = all ? '' : ruleTargetText(rule.target, locale);
  const joined = clauses.join(locale === 'ja' ? '、' : ', ');
  const condition = clauses.length ? (target ? localized('{target}, where {conditions}', { target, conditions: joined }).in(locale) : localized('When {conditions}', { conditions: joined }).in(locale))
    : all ? localized('All tags and attributes (excluding system tags)').in(locale) : localized('When the target is {target}', { target }).in(locale);
  return condition + ' → ' + ruleResultText(rule, locale);
}
export function attrValueText(value) {
  if (value === true) return '';
  if (Array.isArray(value)) return value.join(', ');
  return String(value);
}
export const attrLabel = (key, value) => attrLeaf(key) + (value === true ? '' : ' ' + attrValueText(value));
/**
 * Convert entered text to a value by the defined type, or by its form if undefined. Empty text gives true (a tag
 * without a value).
 */
export function parseAttrValue(raw, def) {
  if (typeof raw !== 'string') return raw;
  const t = raw.trim();
  const type = def?.type;
  if (t === '' || t === '✓') return true;
  // A value that starts with "=" is a formula for this node only. Every type except boolean and select accepts one.
  if (/^[=＝]/.test(t) && type !== 'boolean' && type !== 'select') return closeFormula('=' + t.slice(1).trim()); // Add missing closing parentheses at the end
  if (isNumberType(type)) return Number(t);
  if (type === 'boolean') return ['true', '1', YES, 'yes'].includes(t.toLowerCase());
  if (type === 'list') return t.split(/[,、]\s*/).filter(Boolean);
  if (type === 'longtext') return raw.replace(/\s+$/, ''); // Long text keeps line breaks and leading indentation. Only trailing spaces are removed.
  if (type === 'text' || type === 'date' || type === 'select') return t;
  if (type === 'file') return t.replace(/\\/g, '/').replace(/^\/+/, ''); // File: a path inside maps/<map name>.data/, separated by /
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  if (t === 'true') return true;
  if (t === 'false') return false;
  return t;
}

export function walk(node, fn, parent = null, depth = 0) {
  if (fn(node, parent, depth) === false) return;
  for (const c of node.children || []) walk(c, fn, node, depth + 1);
}

/** Find a node by ID. Returns {node, parent, index, path (array of ancestors)}. */
export function findNode(doc, id) {
  let found = null;
  (function rec(n, parent, index, path) {
    if (found) return;
    if (n.id === id) { found = { node: n, parent, index, path }; return; }
    (n.children || []).forEach((c, i) => rec(c, n, i, [...path, n]));
  })(doc.root, null, 0, []);
  return found;
}

export function allNodes(doc) {
  const out = [];
  walk(doc.root, (n) => { out.push(n); });
  return out;
}

export function pathText(found) {
  return found.path.map((p) => oneLine(p.text)).join(' > ');
}

export const oneLine = (s, max = 60) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
};

/** Record a change in the node's system metadata. */
export function touch(node, actor, change, ts = nowISO()) {
  const sys = node.meta.system;
  sys.updatedAt = ts;
  sys.updatedBy = actor;
  sys.revision = (sys.revision || 0) + 1;
  sys.history = sys.history || [];
  sys.history.push({ at: ts, by: actor, change });
  if (sys.history.length > 20) sys.history.splice(0, sys.history.length - 20);
}

/**
 * Normalize the comment list holder[key]: accept plain strings, and remove an empty list. Returns true if anything
 * changed.
 */
function normComments(holder, key, actor, ts) {
  if (holder[key] === undefined) return false;
  const src = holder[key];
  const list = [].concat(src || []).map((c) => (typeof c === 'string' ? { text: c } : c)).filter((c) => c && typeof c.text === 'string' && c.text.trim());
  const ok = Array.isArray(src) && list.length && list.length === src.length && list.every((c, i) => c === src[i] && c.id && c.at);
  if (ok) return false;
  for (const c of list) { if (!c.id) c.id = ulid(); if (!c.at) c.at = ts; if (!c.by) c.by = actor; }
  if (list.length) holder[key] = list; else delete holder[key];
  return true;
}

// ---------- Targets of comments to AI ----------
// Nodes, groups, tags, references, and screen items can have comments. All are unsent drafts [{id, text, at, by}]
// that the
// user sends to the AI together. Storage: node.comments, group.comments, ref.comments,
// doc.attrComments[tag] (separate because a tag can exist without a definition), and
// doc.uiComments[place] for screen items clicked in comment mode. The place is text such as "left panel > node
// spacing",
// and each comment has `about`: the place, item, and value when it was added.
export const COMMENT_KINDS = ['node', 'group', 'attr', 'ref', 'ui'];
// Request types (intent of a comment). Requests show the type, and AI agents act on it (app/aimessage.js).
// Presets hold the type as a mark at the start of the text. The same mark works in typed comments.
// ask: only answer. edit: change the map (or the reference it concerns) and show it with ui_select.
// check: investigate, report, and confirm before fixing. ok: change nothing. No mark: decide from the text.
export const COMMENT_INTENTS = ['ask', 'edit', 'check', 'ok'];
/** Read the mark at the start of the text: { text without the mark, intent: ask, edit, check, ok, or '' }. */
export function parseIntent(line) {
  const s = String(line ?? ''), m = INTENT_MARK.exec(s);
  if (!m) return { text: s.trim(), intent: '' };
  const mark = m[1].toLowerCase();
  return { text: s.slice(m[0].length).trim(), intent: COMMENT_INTENTS.find((k) => INTENT[k] === m[1] || INTENT_ENGLISH[k].toLowerCase() === mark) || '' };
}
/** Add the mark for a type to the text. The reverse of parseIntent. */
export const withIntent = (text, intent, locale = 'ja') => (COMMENT_INTENTS.includes(intent) ? `[${(locale === 'ja' ? INTENT : INTENT_ENGLISH)[intent]}] ${text}` : text);
/** Displayed comment text, with the type mark in front if there is one. */
export const commentLabel = (c) => withIntent(c.text, c.intent);

// ---------- Safe text for AI agents: requests (app/aimessage.js), attached state (server/cli.js), and terminal paste
// ----------
// Messages to AI agents are delimited with <name …>…</name>. Map and user text has < and & replaced so that it cannot
// imitate the tags.
/**
 * Remove control characters except line breaks and tabs, and invisible characters that change text direction.
 * This keeps characters such as ESC from ending a terminal paste early. Line breaks become \n.
 */
export const stripControls = (s) => String(s ?? '').replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '');
/** Text for the contents of a tag: < and & become &lt; and &amp;. Line breaks stay. */
export const xmlText = (s) => stripControls(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** Text for an attribute of a tag: like xmlText, with " as &quot; and line breaks as spaces. */
export const xmlAttr = (s) => xmlText(s).replace(/"/g, '&quot;').replace(/\s*\n\s*/g, ' ');

// ---------- Internal files: files in maps/<map name>.data/ treated as references ----------
// The list is read from the folder each time. doc.refs records { internal: true, path } only for files with a role,
// description, or comment.
// The ID is "file:" + path, so renaming a file changes its ID.
export const internalRefId = (rel) => 'file:' + rel;
/** Record of an internal file. If missing, creates it when create is true, otherwise returns null. */
export function internalRef(doc, rel, create = false) {
  const p = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!p) return null;
  let r = (doc.refs || []).find((x) => x.internal && x.path === p);
  if (!r && create) { r = { id: internalRefId(p), internal: true, path: p, title: p, role: 'internal' }; (doc.refs = Array.isArray(doc.refs) ? doc.refs : []).push(r); }
  return r || null;
}

/**
 * Find a comment target: { kind, id, name, obj, get(), set(list) }. id is an ID or name for groups, a name for tags,
 * and an ID or title for references.
 */
export function commentTarget(doc, kind = 'node', id) {
  const k = String(id ?? '');
  const on = (obj, key = 'comments') => ({ get: () => obj[key] || [], set: (l) => { if (l.length) obj[key] = l; else delete obj[key]; } });
  if (kind === 'node') { const f = findNode(doc, k); return f && { kind, id: f.node.id, name: oneLine(f.node.text, 80), obj: f.node, ...on(f.node) }; }
  if (kind === 'group') { const g = (doc.groups || []).find((x) => x.id === k || x.name === k); return g && { kind, id: g.id, name: g.name, obj: g, ...on(g) }; }
  if (kind === 'ref') {
    const r = (doc.refs || []).find((x) => x.id === k || x.title === k);
    if (r) return { kind, id: r.id, name: r.title, obj: r, ...on(r) };
    // An internal file without a record ("file:" + path) gets one when a comment is added
    if (!k.startsWith('file:') || k.length <= 5) return null;
    const rel = k.slice(5), tmp = { id: k, internal: true, path: rel, title: rel, role: 'internal' };
    return { kind, id: k, name: rel, obj: tmp, get: () => [], set: (l) => { if (l.length) internalRef(doc, rel, true).comments = l; } };
  }
  if (kind === 'attr') {
    if (!k) return null;
    const used = Object.prototype.hasOwnProperty.call(doc.schema?.attrs || {}, k) || doc.attrComments?.[k] || allNodes(doc).some((n) => Object.keys(n.meta?.attrs || {}).some((x) => x === k || x.startsWith(k + '/')));
    if (!used) return null;
    return { kind, id: k, name: k, obj: null, get: () => doc.attrComments?.[k] || [], set: (l) => { if (l.length) (doc.attrComments = doc.attrComments || {})[k] = l; else if (doc.attrComments) { delete doc.attrComments[k]; if (!Object.keys(doc.attrComments).length) delete doc.attrComments; } } };
  }
  if (kind === 'ui') {
    if (!k.trim() || k.length > 300) return null;
    return { kind, id: k, name: k, obj: null, get: () => doc.uiComments?.[k] || [], set: (l) => { if (l.length) (doc.uiComments = doc.uiComments || {})[k] = l; else if (doc.uiComments) { delete doc.uiComments[k]; if (!Object.keys(doc.uiComments).length) delete doc.uiComments; } } };
  }
  return null;
}

/**
 * Targets that have comments, in the order nodes (map order), groups, tags, references: [{kind, id, name, comments,
 * obj}].
 */
export function commentedTargets(doc) {
  const out = [];
  if (!doc?.root) return out;
  walk(doc.root, (n) => { if (n.comments?.length) out.push({ kind: 'node', id: n.id, name: oneLine(n.text, 80), comments: n.comments, obj: n }); });
  for (const g of doc.groups || []) if (g.comments?.length) out.push({ kind: 'group', id: g.id, name: g.name, comments: g.comments, obj: g });
  for (const [k, l] of Object.entries(doc.attrComments || {}).sort((a, b) => a[0].localeCompare(b[0], 'ja'))) if (l?.length) out.push({ kind: 'attr', id: k, name: k, comments: l, obj: null });
  for (const r of doc.refs || []) if (r.comments?.length) out.push({ kind: 'ref', id: r.id, name: r.title, comments: r.comments, obj: r });
  for (const [k, l] of Object.entries(doc.uiComments || {})) if (l?.length) out.push({ kind: 'ui', id: k, name: k, comments: l, obj: null });
  return out;
}

/** Fill in missing fields, so that minimal JSON such as {text, children} written by people or AI agents works. */
export function normalizeNode(node, actor, ts, seen) {
  let changed = false;
  const set = (o, k, v) => { o[k] = v; changed = true; };
  if (typeof node.id !== 'string' || !node.id || seen.has(node.id)) set(node, 'id', ulid());
  seen.add(node.id);
  if (typeof node.text !== 'string') set(node, 'text', node.text == null ? '' : String(node.text));
  if (!Array.isArray(node.children)) set(node, 'children', []);
  if (!node.style || typeof node.style !== 'object') set(node, 'style', {});
  if (!node.meta || typeof node.meta !== 'object') set(node, 'meta', {});
  const m = node.meta;
  if (!m.attrs || typeof m.attrs !== 'object' || Array.isArray(m.attrs)) set(m, 'attrs', {});
  // Accept shorthand and the earlier aimm/1 format: move tags, weight, custom, and attrs into meta.attrs
  for (const src of [node, m]) {
    if (src.tags !== undefined) { for (const t of [].concat(src.tags || [])) if (m.attrs[t] === undefined) m.attrs[String(t)] = true; delete src.tags; changed = true; }
    if (src.weight !== undefined) { if (typeof src.weight === 'number' && m.attrs[WEIGHT_KEY] === undefined) m.attrs[WEIGHT_KEY] = src.weight; delete src.weight; changed = true; }
    if (src.custom !== undefined) { m.attrs = { ...flattenAttrs(src.custom), ...m.attrs }; delete src.custom; changed = true; }
  }
  if (node.attrs !== undefined) { Object.assign(m.attrs, flattenAttrs(node.attrs)); delete node.attrs; changed = true; }
  if (Object.values(m.attrs).some((v) => v === null || (typeof v === 'object' && !Array.isArray(v)))) {
    const flat = flattenAttrs(m.attrs);
    for (const k of Object.keys(flat)) if (flat[k] === null || flat[k] === undefined) delete flat[k];
    set(m, 'attrs', flat);
  }
  // Icons are tags named with emoji. Move the earlier icons, icon, and style.icon to such tags.
  for (const [src, k] of [[node, 'icons'], [node, 'icon'], [node.style, 'icon']]) {
    if (src[k] === undefined) continue;
    for (const i of [].concat(src[k] || [])) { const t = String(i).trim(); if (t && m.attrs[t] === undefined) m.attrs[t] = true; }
    delete src[k]; changed = true;
  }
  // Unsent comments to AI: [{id, text, at, by}]. Plain strings are also accepted.
  if (normComments(node, 'comments', actor, ts)) changed = true;
  if (!m.system || typeof m.system !== 'object') {
    set(m, 'system', { createdAt: ts, updatedAt: ts, createdBy: actor, updatedBy: actor, revision: 1, history: [{ at: ts, by: actor, change: 'create' }] });
  }
  for (const c of node.children) if (normalizeNode(c, actor, ts, seen)) changed = true;
  return changed;
}

export function normalizeDoc(doc, actor = 'system') {
  const ts = nowISO();
  let changed = false;
  const def = (k, v) => { if (doc[k] === undefined || doc[k] === null) { doc[k] = v; changed = true; } };
  if (doc.format !== FORMAT) { doc.format = FORMAT; changed = true; }
  def('id', ulid());
  if (!doc.root || typeof doc.root !== 'object') { doc.root = { text: doc.title || DEFAULT_ROOT_TEXT }; changed = true; }
  def('title', doc.root.text || DEFAULT_TITLE);
  def('schema', { attrs: {} });
  if (!doc.schema.attrs) { doc.schema.attrs = {}; changed = true; }
  if (doc.schema.fields) { // Earlier format: custom field definitions become attribute definitions, hidden on nodes
    for (const [k, d] of Object.entries(doc.schema.fields)) if (!doc.schema.attrs[k]) doc.schema.attrs[k] = { ...d, show: false };
    delete doc.schema.fields; changed = true;
  }
  def('groups', []);
  def('relations', []);
  def('views', []);
  def('settings', {});
  if (migrateShowSettings(doc)) changed = true; // Convert earlier display settings to display rules
  if (normalizeNode(doc.root, actor, ts, new Set())) changed = true;
  if (syncTitle(doc)) changed = true;
  const ids = new Set(allNodes(doc).map((n) => n.id));
  for (const g of doc.groups) {
    if (!g.id) { g.id = ulid(); changed = true; }
    if (!Array.isArray(g.nodeIds)) { g.nodeIds = []; changed = true; }
    const kept = g.nodeIds.filter((i) => ids.has(i));
    if (kept.length !== g.nodeIds.length) { g.nodeIds = kept; changed = true; }
    if (!g.kind) { g.kind = 'set'; changed = true; }
    if (normComments(g, 'comments', actor, ts)) changed = true;
  }
  // Comments on tags: { tag: [comment] }
  if (doc.attrComments !== undefined) {
    if (!doc.attrComments || typeof doc.attrComments !== 'object' || Array.isArray(doc.attrComments)) { delete doc.attrComments; changed = true; }
    else {
      for (const k of Object.keys(doc.attrComments)) if (normComments(doc.attrComments, k, actor, ts)) changed = true;
      if (!Object.keys(doc.attrComments).length) { delete doc.attrComments; changed = true; }
    }
  }
  // Comments on screen items: { place: [comment] }
  if (doc.uiComments !== undefined) {
    if (!doc.uiComments || typeof doc.uiComments !== 'object' || Array.isArray(doc.uiComments)) { delete doc.uiComments; changed = true; }
    else {
      for (const k of Object.keys(doc.uiComments)) if (normComments(doc.uiComments, k, actor, ts)) changed = true;
      if (!Object.keys(doc.uiComments).length) { delete doc.uiComments; changed = true; }
    }
  }
  const rel = doc.relations.filter((r) => ids.has(r.from) && ids.has(r.to));
  if (rel.length !== doc.relations.length) { doc.relations = rel; changed = true; }
  for (const r of doc.relations) if (!r.id) { r.id = ulid(); changed = true; }
  for (const v of doc.views) if (!v.id) { v.id = ulid(); changed = true; }
  // References (linked files and folders). A plain "path" string is also accepted. Maps without references get no
  // field.
  if (doc.refs !== undefined && !Array.isArray(doc.refs)) { delete doc.refs; changed = true; }
  if (Array.isArray(doc.refs)) {
    const refs = doc.refs.map((r) => (typeof r === 'string' ? { path: r } : r)).filter((r) => r && typeof r.path === 'string' && r.path);
    if (refs.length !== doc.refs.length || refs.some((r, i) => r !== doc.refs[i])) { doc.refs = refs; changed = true; }
    for (const r of refs) {
      if (r.internal) { // Internal file in maps/<map name>.data/: path is relative to that folder, and determines id and title
        const rel = String(r.path).replace(/\\/g, '/').replace(/^\/+/, '');
        if (r.path !== rel) { r.path = rel; changed = true; }
        if (r.id !== internalRefId(rel)) { r.id = internalRefId(rel); changed = true; }
        if (r.title !== rel) { r.title = rel; changed = true; }
        if (!['internal', 'readme', 'skill', 'source', 'program'].includes(r.role)) { r.role = 'internal'; changed = true; }
        if (normComments(r, 'comments', actor, ts)) changed = true;
        continue;
      }
      if (!r.id) { r.id = ulid(); changed = true; }
      if (!['readme', 'skill', 'source', 'program'].includes(r.role)) { r.role = 'source'; changed = true; }
      if (!r.title) { r.title = r.path.split(/[\\/]/).filter(Boolean).pop() || r.path; changed = true; }
      if (normComments(r, 'comments', actor, ts)) changed = true;
    }
    // Drop internal file records that are still at their defaults: internal role, no description, no comments
    const kept = doc.refs.filter((r) => !(r.internal && r.role === 'internal' && !r.description && !r.comments?.length));
    if (kept.length !== doc.refs.length) { doc.refs = kept; changed = true; }
    if (!doc.refs.length) { delete doc.refs; changed = true; }
  }
  return changed;
}

/** Keep the map title equal to the root text so that they cannot differ. Returns true if it changed. */
export function syncTitle(doc) {
  const t = doc.root?.text ?? '';
  if (doc.title === t) return false;
  doc.title = t;
  return true;
}

/**
 * Initial display rules of new maps: hide system tags and show all other tags.
 * Existing maps are unchanged and keep STANDARD_RULES and SYSTEM_DEFAULT_RULES. Each map can change its rules.
 */
export const NEW_MAP_SHOW_RULES = () => [
  normalizeRule({ id: 'new-sys', target: { kind: 'type', type: 'system' }, show: false, note: RULE_NOTE.hideSystem }),
  normalizeRule({ id: 'new-all', target: { kind: 'all' }, note: RULE_NOTE.showAll }),
];
/** Add the initial display rules to a new map that has no rules yet. */
export function applyNewMapDefaults(doc) {
  doc.settings ||= {};
  if (Array.isArray(doc.settings.showRules)) return doc;
  doc.settings.showRules = NEW_MAP_SHOW_RULES();
  doc.settings.showFallback = 'show';
  doc.settings.sysRulesInit = true; // Leave out the default rule for the updated tag
  return doc;
}
export function newDoc(title, actor = 'system') {
  const doc = applyNewMapDefaults({ format: FORMAT, id: ulid(), title, root: { text: title } });
  normalizeDoc(doc, actor);
  return doc;
}

// ---------- Filters ----------
// filter = { text, tags[], tagMode:'any'|'all', createdBy, updatedBy,
// createdAfter, createdBefore, updatedAfter, updatedBefore (YYYY-MM-DD: from the start to the end of the day;
// YYYY-MM-DDTHH:MM: of the minute; in the time zone of the computer),
// eitherAfter, eitherBefore (the creation or the update is in the range),
// tags[] (has the tag or one below it; icons are tags too), hasNote,
// groups:[group ID or name] (in any of them; the earlier groupId also works),
// attrs:[{key, op:'eq|ne|gt|lt|gte|lte|contains|exists', value}]
// (the earlier weightMin, weightMax, and custom also work),
// condMode:'all'|'any' (whether all or any of tags and attrs must match; takes priority over tagMode. Without it,
// tags follow tagMode and all attrs must match),
// mode:'only'|'hide'|'kids'|'dim'|'mark' (matches only, with parents, with parents and children, dim the rest, show
// all),
// hl: highlight matches (by default only when mode is 'mark'), hlColor: highlight color }

// ---------- Analysis filters (facets) ----------
// facets = { tag: [value, ...] }. Any value within a tag and all tags must match. Clicking a value in branch analysis
// toggles it.
// A missing tag counts as FACET_NONE, and a tag without a value (true) as FACET_FLAG.
/** Values of a node for analysis, as an array. Array values, such as the updated tag, count once for each item. */
export function facetValues(v) {
  if (v === undefined || v === null || v === '') return [FACET_NONE];
  if (v === true) return [FACET_FLAG];
  return (Array.isArray(v) ? v : [v]).map(String);
}
export const facetsEmpty = (fc) => !fc || !Object.values(fc).some((a) => Array.isArray(a) && a.length);

// ---------- Date conditions ----------
/** Basis of the date conditions (<basis>After, <basis>Before, and dateBy of a filter) */
export const DATE_BYS = { updated: localized('Updated'), created: localized('Created'), either: localized('Created or updated') };
const dayEdges = new Map();
/**
 * Time of the start (or the end, with end) of a day (YYYY-MM-DD) or a minute (YYYY-MM-DDTHH:MM). Finer values stay as
 * they are.
 */
function dayEdge(s, end) {
  const key = s + (end ? '>' : '<');
  let t = dayEdges.get(key);
  if (t === undefined) {
    if (String(s).length > 10) t = Date.parse(s) + (end && String(s).length === 16 ? 59999 : 0);
    else { const d = new Date(s + 'T00:00:00'); if (end) d.setDate(d.getDate() + 1); t = d.getTime() - (end ? 1 : 0); }
    if (dayEdges.size > 500) dayEdges.clear();
    dayEdges.set(key, t);
  }
  return t;
}
/** Whether the creation or update time (meta.system) is in the range */
export function inDates(sys, by, after, before) {
  if (!after && !before) return true;
  const ok = (iso) => { const t = Date.parse(iso); return (!after || t >= dayEdge(after)) && (!before || t <= dayEdge(before, true)); };
  return by === 'either' ? ok(sys.updatedAt) || ok(sys.createdAt) : ok(by === 'created' ? sys.createdAt : sys.updatedAt);
}

export function isEmptyFilter(f) {
  if (!f) return true;
  if (!facetsEmpty(f.facets)) return false;
  if (f.deep === 'only') return false; // Only the deep layer is a condition, because it leaves out the surface. true (both layers) is not.
  return !Object.entries(f).some(([k, v]) => k !== 'facets' && k !== 'mode' && k !== 'tagMode' && k !== 'condMode' && k !== 'hl' && k !== 'hlColor' && k !== 'deep' && k !== 'dateBy' && k !== 'asOf' && v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0));
}

function cmp(op, a, b) {
  if (op === 'exists') return a !== undefined && a !== null && a !== '';
  if (a === undefined || a === null) return op === 'ne';
  const na = Number(a), nb = Number(b);
  const numeric = a !== '' && b !== '' && !Number.isNaN(na) && !Number.isNaN(nb);
  const x = numeric ? na : String(a), y = numeric ? nb : String(b);
  switch (op) {
    case 'eq': return Array.isArray(a) ? a.map(String).includes(String(b)) : x === y;
    case 'ne': return x !== y;
    case 'gt': return x > y;
    case 'lt': return x < y;
    case 'gte': return x >= y;
    case 'lte': return x <= y;
    case 'contains': return String(Array.isArray(a) ? a.join(' ') : a).toLowerCase().includes(String(b).toLowerCase());
    default: return false;
  }
}

/** sysAttrs: the node's system tags from computeSystemAttrs, for tag and value conditions. Text search does not use them. */
export function matchFilter(node, f, doc, sysAttrs = null) {
  if (isEmptyFilter(f)) return true;
  const m = node.meta, sys = m.system || {}, own = m.attrs || {}, A = sysAttrs ? { ...own, ...sysAttrs } : own;
  // The filter "parent = X" matches node X itself, by its own name, if it has children.
  // Comparing with the displayed value (the parent's name) would match siblings instead. To find the children of X,
  // use "children = X".
  if (sysAttrs) A[SYSTEM_TAG.parent] = node.children?.length ? sysNodeName(node) : undefined;
  if (f.text) {
    const q = String(f.text).toLowerCase();
    const hay = [node.text, node.note, Object.keys(own).join(' '), Object.values(own).map(attrValueText).join(' ')].join('\n').toLowerCase();
    if (!hay.includes(q)) return false;
  }
  const V = sysAttrs?.[CALC] ? { ...A, ...sysAttrs[CALC] } : A; // Compare formulas by their results. Whether a tag is present and text searches use the original value.
  const has = (t) => hasTag(node, t, A);
  // For "children = X" and "siblings = X", text X matches the children of X by comparing the parent's text.
  // A number compares the count. When a name is clicked, X is the node's own text for children and the parent's text
  // for siblings (sysFilterValue in app/core.js).
  const childOf = (c) => sysAttrs && (c.key === SYSTEM_TAG.children || c.key === SYSTEM_TAG.siblings) && c.value !== undefined && c.value !== '' && Number.isNaN(Number(c.value));
  // Branch conditions (eq and ne) test whether the node is in that branch, given as a node ID or text
  const branchCond = (c) => !!sysAttrs && c.key === BRANCH_KEY && ['eq', 'ne'].includes(c.op || 'eq');
  const attrOk = (c) => (branchCond(c) ? inBranch(sysAttrs, c.value) === ((c.op || 'eq') === 'eq')
    : (c.op || 'eq') === 'exists' ? hasTag(node, c.key, A)
    : childOf(c) ? cmp(c.op || 'eq', sysAttrs[SYSTEM_TAG.parent], c.value)
      : cmp(c.op || 'eq', V[c.key] === true ? 1 : V[c.key], c.value));
  const allConds = [...(f.attrs || []), ...(f.custom || [])].filter((c) => c && c.key);
  const isBranchEq = (c) => branchCond(c) && (c.op || 'eq') === 'eq';
  const branches = allConds.filter(isBranchEq), conds = allConds.filter((c) => !isBranchEq(c));
  const branchRes = branches.length ? [branches.some(attrOk)] : []; // A node only needs to be in one of the branches listed with eq
  if (f.condMode === 'all' || f.condMode === 'any') {
    // Combine tags and value conditions with all or any. All branch eq conditions count as one.
    const res = [...(f.tags || []).map(has), ...conds.map(attrOk), ...branchRes];
    if (res.length && (f.condMode === 'any' ? !res.some(Boolean) : !res.every(Boolean))) return false;
  } else {
    if (f.tags && f.tags.length && (f.tagMode === 'all' ? !f.tags.every(has) : !f.tags.some(has))) return false;
    if (!conds.every(attrOk) || branchRes.includes(false)) return false;
  }
  if (f.facets) for (const [k, vals] of Object.entries(f.facets)) {
    if (!Array.isArray(vals) || !vals.length) continue;
    // The branch tag tests membership (the node or its descendants) by node ID or text, as when a child is chosen in
    // branch analysis
    const have = k === BRANCH_KEY ? null : facetValues(V[k]);
    if (!vals.some((x) => (k === BRANCH_KEY ? inBranch(sysAttrs, x) : have.includes(String(x))))) return false;
  }
  if (f.icons && f.icons.length && !f.icons.some((i) => own[i] !== undefined)) return false; // Earlier icon filter. Icons are now tags and use tags[].
  if (f.createdBy && sys.createdBy !== f.createdBy) return false;
  if (f.updatedBy && sys.updatedBy !== f.updatedBy) return false;
  for (const by in DATE_BYS) if (!inDates(sys, by, f[by + 'After'], f[by + 'Before'])) return false;
  const num = (v) => v !== undefined && v !== null && v !== '';
  const w = V[WEIGHT_KEY];
  if (num(f.weightMin) && !(typeof w === 'number' && w >= Number(f.weightMin))) return false;
  if (num(f.weightMax) && !(typeof w === 'number' && w <= Number(f.weightMax))) return false;
  if (f.hasNote && !node.note) return false;
  // groups is an array of IDs or names, and one match is enough. The earlier single groupId also works.
  const gs = [...(f.groups || []), ...(f.groupId ? [f.groupId] : [])];
  if (gs.length) {
    const inAny = gs.some((gid) => { const g = (doc?.groups || []).find((x) => x.id === gid || x.name === gid); return g && g.nodeIds.includes(node.id); });
    if (!inAny) return false;
  }
  return true;
}

// ---------- Sorting ----------
// sort = { by:'text'|'createdAt'|'updatedAt'|'children'|'attr:<name>', dir:'asc'|'desc' }. The earlier weight, tags,
// icons, and custom:<key> also work.

export function sortValue(node, by, sysAttrs = null) {
  const m = node.meta, sys = m.system || {};
  if (by === 'text') return node.text;
  if (by === 'note') return (node.note || '').trim() || null;
  if (by === 'createdAt') return sys.createdAt;
  if (by === 'updatedAt') return sys.updatedAt;
  if (by === 'near') return sysAttrs?.[NEAR] === undefined ? null : -sysAttrs[NEAR]; // Strongest connection first in ascending order
  if (by && by.startsWith('attr:' + SYS) && sysAttrs) { // System tags sort by value, except that updated sorts by date and time
    if (by === 'attr:' + SYSTEM_TAG.updated || by === 'attr:' + SYSTEM_TAG.updatedAt) return sys.updatedAt;
    if (by === 'attr:' + SYSTEM_TAG.createdAt) return sys.createdAt;
    const v = sysAttrs[by.slice(5)];
    return v === undefined ? null : Array.isArray(v) ? v.join(',') : v;
  }
  const A = m.attrs || {};
  if (by === 'weight') by = 'attr:' + WEIGHT_KEY;
  if (by === 'tags') return Object.keys(A).filter((k) => A[k] === true).join(',') || null;
  if (by === 'icons') return Object.keys(A).filter(isIconKey).join('') || null; // Earlier icon order: sort by icon tags
  if (by === 'children') return (node.children || []).length;
  if (by && (by.startsWith('attr:') || by.startsWith('custom:'))) {
    const key = by.slice(by.indexOf(':') + 1), calc = sysAttrs?.[CALC];
    const v = calc && key in calc ? calc[key] : A[key]; // Sort formulas by their results. Those that cannot be calculated have no value and come last.
    return v === '' || v === undefined ? null : v === true ? 1 : Array.isArray(v) ? v.join(',') : v;
  }
  return null;
}

/** sysMap: node ID to system tags (computeSystemAttrs), for sorting by a system tag. */
export function comparator(sort, sysMap = null, locale = 'ja') {
  if (!sort || !sort.by || sort.by === 'manual') return null;
  const sign = sort.dir === 'desc' ? -1 : 1;
  const collator = new Intl.Collator(locale);
  return (a, b) => {
    const x = sortValue(a, sort.by, sysMap?.get(a.id)), y = sortValue(b, sort.by, sysMap?.get(b.id));
    if (x === null || x === undefined) return y === null || y === undefined ? 0 : 1; // Nodes without a value always come last
    if (y === null || y === undefined) return -1;
    if (typeof x === 'number' && typeof y === 'number') return (x - y) * sign;
    const nx = Number(x), ny = Number(y);
    if (x !== '' && y !== '' && !Number.isNaN(nx) && !Number.isNaN(ny)) return (nx - ny) * sign;
    return collator.compare(String(x), String(y)) * sign;
  };
}

// ---------- Simple vectors: count one- and two-character sequences. Also works for Japanese. ----------
export const VECTOR_MODEL = 'builtin-char-ngram-64';

export function textVector(text, dim = 64) {
  const s = String(text || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
  const v = new Array(dim).fill(0);
  const add = (g) => {
    let h = 2166136261;
    for (let i = 0; i < g.length; i++) { h ^= g.charCodeAt(i); h = Math.imul(h, 16777619); }
    v[(h >>> 0) % dim] += 1;
  };
  const chars = [...s];
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== ' ') add(chars[i]);
    if (i + 1 < chars.length) add(chars[i] + chars[i + 1]);
  }
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => +(x / norm).toFixed(4));
}

export function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** Vector of a node: meta.vector if an AI agent supplied it, otherwise the simple calculation. */
export function nodeVector(node) {
  const mv = node.meta?.vector;
  if (mv && Array.isArray(mv.values) && mv.values.length) return { model: mv.model || 'custom', values: mv.values };
  return { model: VECTOR_MODEL, values: textVector([node.text, node.note, Object.keys(node.meta?.attrs || {}).join(' ')].join(' ')) };
}

// ---------- Text form: an outline that is easy for AI agents to read ----------
export function outlineText(doc, { nodeId, depth = 99, meta = true, locale = 'ja' } = {}) {
  const start = nodeId ? findNode(doc, nodeId)?.node : doc.root;
  if (!start) return '';
  const lines = [];
  (function rec(n, d) {
    let s = '  '.repeat(d) + '- ' + oneLine(n.text, 200) + ` [${n.id}]`;
    if (meta) {
      const at = Object.entries(n.meta.attrs || {});
      const tags = at.filter(([, v]) => v === true), vals = at.filter(([, v]) => v !== true);
      if (tags.length) s += ' ' + tags.map(([k]) => '#' + k).join(' ');
      if (vals.length) s += ' {' + vals.map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('|') : v}`).join(', ') + '}';
      if (n.note) s += localized(' (has note)').in(locale);
    }
    if (n.collapsed && n.children.length) s += localized(' (collapsed)').in(locale);
    lines.push(s);
    if (d < depth) for (const c of n.children) rec(c, d + 1);
    else if (n.children.length) lines.push('  '.repeat(d + 1) + localized('… {count} children omitted', { count: n.children.length }).in(locale));
  })(start, 0);
  return lines.join('\n');
}

/** Summary of a node returned to AI agents. */
export function briefNode(doc, node, found) {
  const f = found || findNode(doc, node.id);
  const out = { id: node.id, text: node.text, path: f ? pathText(f) : '', parentId: f?.parent?.id || null, childCount: node.children.length };
  if (node.note) out.note = node.note;
  if (node.link) out.link = node.link;
  if (node.style?.color) out.color = node.style.color;
  const m = node.meta;
  if (Object.keys(m.attrs).length) out.attrs = m.attrs;
  out.createdAt = m.system.createdAt; out.updatedAt = m.system.updatedAt;
  out.createdBy = m.system.createdBy; out.updatedBy = m.system.updatedBy;
  const groups = (doc.groups || []).filter((g) => g.nodeIds.includes(node.id)).map((g) => g.name);
  if (groups.length) out.groups = groups;
  return out;
}

// ---------- Calculated tags ----------
// Like a spreadsheet cell, each pair of node and tag can hold a formula. A tag value that starts with "=" is a
// formula, such as "=sum(desc, [Effort])".
// Only the formula is stored in the tag. The result is calculated for display.
// Examples, without the leading "=":
// sum(desc, [Effort]): total for the descendants, using the nearest value in each branch, including subtotals.
// avg(children, [Progress]): average of the direct children, using their calculated values if any.
// count(filtered, [Effort]): number of matching descendants that have the tag.
// sum(all, [Effort]): total for the whole map, using the nearest value in each branch below the root.
// [Estimate] - [Actual]: two values of this node.
// [Effort@Phase 1]: value of the node named "Phase 1". CALC_NODE has the names for the parent and the root, and @#ID
// selects by ID.
// sum(desc, [Effort@Phase 1]): total for the descendants of "Phase 1".
// [Effort] / sum(all, [Effort]) * 100
// ratio(desc, [Status]=Done|Closed): percentage (0 to 100, one decimal) of descendants with the tag whose value is
// one of these.
// count(children, [Status]=Done) and count(desc, [Owner]!=Kim): number of nodes that meet the condition. = means any
// of the values, != none of them, separated by |.
// Functions: sum avg max min count ratio. Scopes: desc children filtered all. Operators: + - * / ( ). Japanese names
// are in shared/reserved.js.
// - With a condition, every node in the scope counts, not only the nearest value in each branch. ratio requires a
// condition.
// - A missing tag counts as 0, like an empty cell. With nothing to collect, sum and count give 0, and avg, max, and
// min fail.
// - desc, filtered, and all collect the nearest value in each branch: a node with a value is used and its descendants
// are skipped. Subtotals (formulas or entered values) are used where present, so any number of levels adds up without
// counting twice.
// - children collects only the values or results of direct children and skips children without one.
// - A formula that cannot be calculated (syntax error, missing node, reference to itself, division by 0) has its
// reason in errors.
const namesToIds = (names) => Object.fromEntries([...Object.entries(names).map(([id, name]) => [name, id]), ...Object.keys(names).map((id) => [id, id])]);
export const CALC_FUNCS = namesToIds(CALC_FUNC_NAMES);
export const CALC_SCOPES = { ...namesToIds(CALC_SCOPE_NAMES), [CALC_FILTERED_ALIAS]: 'filtered' };
const CALC_NORM = { '＋': '+', '－': '-', '−': '-', '×': '*', '＊': '*', '÷': '/', '／': '/', '（': '(', '）': ')', '，': ',', '、': ',', '［': '[', '］': ']', '．': '.', '　': ' ', '＠': '@', '＝': '=', '！': '!', '｜': '|' };
/**
 * Add missing closing "(" and "[" at the end, as spreadsheets do: "=sum(desc, [Effort" becomes "=sum(desc,
 * [Effort])".
 * Returns the text unchanged if that does not make a valid formula.
 */
export function closeFormula(text) {
  const s = String(text ?? '');
  const stack = [];
  for (const c of s) {
    const top = stack[stack.length - 1];
    if (top === '[') { if (c === ']' || c === '］') stack.pop(); continue; } // Text inside [ ] is a name, including any parentheses
    if (c === '(' || c === '（') stack.push('(');
    else if (c === '[' || c === '［') stack.push('[');
    else if ((c === ')' || c === '）') && top === '(') stack.pop();
  }
  if (!stack.length) return s;
  const fixed = s.replace(/\s+$/, '') + stack.reverse().map((c) => (c === '(' ? ')' : ']')).join('');
  try { parseCalc(fixed); return fixed; } catch { return s; }
}
/** Whether a tag value is a formula for its node (text that starts with "="). */
export const isFormulaValue = (v) => typeof v === 'string' && /^[=＝]/.test(v.trim());

/** Parse a formula. Throws an Error with a displayable message if it is invalid. The leading "=" is optional. */
export function parseCalc(src) {
  const s = String(src ?? '').trim().replace(/^[=＝]/, '').replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/./g, (c) => CALC_NORM[c] ?? c);
  const toks = [];
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) { let j = i; while (j < s.length && /[0-9.]/.test(s[j])) j++; const v = Number(s.slice(i, j)); if (!Number.isFinite(v)) throw localizedError(localized('Invalid number: “{value1}”', { value1: (s.slice(i, j)) })); toks.push({ t: 'num', v }); i = j; continue; }
    if (c === '[') {
      const j = s.indexOf(']', i); if (j < 0) throw localizedError(localized('Missing ] to close the tag reference'));
      const body = s.slice(i + 1, j), at = body.lastIndexOf('@');
      const key = (at < 0 ? body : body.slice(0, at)).trim().replace(/\s*\/\s*/g, '/');
      const node = at < 0 ? null : body.slice(at + 1).trim();
      if (!key) throw localizedError(localized('Enter a tag name between [ and ]'));
      if (node === '') throw localizedError(localized('Enter a node name after @ in [{value1}]', { value1: body }));
      toks.push({ t: 'ref', key, node }); i = j + 1; continue;
    }
    if (c === '=' || (c === '!' && s[i + 1] === '=')) { // Condition: [tag]=value|value or [tag]!=value. The value ends before ) or ,
      const op = c === '=' ? 'eq' : 'ne';
      let j = i + (op === 'eq' ? 1 : 2), k = j;
      while (k < s.length && s[k] !== ')' && s[k] !== ',') k++;
      const values = s.slice(j, k).split('|').map((x) => x.trim()).filter(Boolean);
      if (!values.length) throw localizedError(localized('Enter a value after =, for example [Progress]=Done|Complete'));
      toks.push({ t: 'cond', op, values }); i = k; continue;
    }
    if ('+-*/(),'.includes(c)) { toks.push({ t: c }); i++; continue; }
    let j = i; while (j < s.length && !/[\s+\-*/(),[\]0-9.]/.test(s[j])) j++;
    if (j === i) throw localizedError(localized('Invalid character “{value1}”', { value1: c }));
    toks.push({ t: 'word', w: s.slice(i, j) }); i = j;
  }
  let p = 0;
  const show = (k) => (k.t === 'cond' ? (k.op === 'eq' ? '=' : '!=') + k.values.join('|') : k.t === 'word' ? k.w : k.t === 'num' ? String(k.v) : k.t === 'ref' ? `[${k.key}${k.node ? '@' + k.node : ''}]` : k.t);
  const peek = () => toks[p], eat = (t) => { if (toks[p]?.t !== t) throw localizedError(localized('Expected “{value1}”', { value1: t })); return toks[p++]; };
  const expr = () => { let a = term(); while (peek()?.t === '+' || peek()?.t === '-') { const op = toks[p++].t; a = { t: 'op', op, a, b: term() }; } return a; };
  const term = () => { let a = factor(); while (peek()?.t === '*' || peek()?.t === '/') { const op = toks[p++].t; a = { t: 'op', op, a, b: factor() }; } return a; };
  const factor = () => {
    const k = peek();
    if (!k) throw localizedError(localized('The formula is incomplete'));
    if (k.t === 'num') { p++; return { t: 'num', v: k.v }; }
    if (k.t === 'ref') { p++; return { t: 'ref', key: k.key, node: k.node }; }
    if (k.t === '-') { p++; return { t: 'neg', a: factor() }; }
    if (k.t === '(') { p++; const e = expr(); eat(')'); return e; }
    if (k.t === 'cond') throw localizedError(localized('Use conditions inside count(scope, [Tag]=value) or ratio(scope, [Tag]=value)'));
    if (k.t === 'word') {
      const fn = CALC_FUNCS[k.w] || CALC_FUNCS[k.w.toLowerCase()];
      if (!fn) throw localizedError(localized('Unknown function “{value1}”. Use sum, avg, max, min, count, or ratio. Write tag references as [Name].', { value1: k.w }));
      p++; eat('(');
      const sw = peek(); if (sw?.t !== 'word' || !CALC_SCOPES[sw.w]) throw localizedError(localized('Enter a scope after {value1}(: desc, children, filtered, or all', { value1: CALC_FUNC_NAMES[fn] }));
      p++; eat(',');
      const r = peek(); if (r?.t !== 'ref') throw localizedError(localized('Enter [Tag name] after the scope')); p++;
      const cond = peek()?.t === 'cond' ? toks[p++] : null;
      if (cond && fn !== 'count' && fn !== 'ratio') throw localizedError(localized('Only count and ratio can take [Tag]=value conditions'));
      if (fn === 'ratio' && !cond) throw localizedError(localized('Enter a condition for ratio, for example ratio(desc, [Progress]=Done)'));
      eat(')');
      return { t: 'agg', fn, scope: CALC_SCOPES[sw.w], key: r.key, node: r.node, ...(cond ? { cond: { op: cond.op, values: cond.values } } : {}) };
    }
    throw localizedError(localized('Unexpected “{value1}”', { value1: show(k) }));
  };
  if (!toks.length) throw localizedError(localized('The formula is empty'));
  const ast = expr();
  if (p < toks.length) throw localizedError(localized('Unexpected text starting at “{value1}”', { value1: show(toks[p]) }));
  return ast;
}
/** Whether any formula uses the filtered scope, so that its value changes with the filter. */
export function calcUsesFiltered(doc) {
  const re = new RegExp([CALC_SCOPE_NAMES.filtered, CALC_FILTERED_ALIAS, 'filtered'].join('|'));
  let hit = false;
  if (doc?.root) walk(doc.root, (n) => { if (hit) return false; for (const v of Object.values(n.meta?.attrs || {})) if (isFormulaValue(v) && re.test(v)) { hit = true; return false; } });
  return hit;
}
/**
 * Maximum depth of formulas that refer to other formulas. Beyond this they are reported as errors so that the program
 * does not hang.
 */
const CALC_MAX_DEPTH = 500;
const calcNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && !isFormulaValue(v) && Number.isFinite(Number(v)) ? Number(v) : null);
/**
 * Calculated tag values of the whole map: Map(node ID to { tag: number }), containing only successful results.
 * .errors on the result is Map(node ID to { tag: reason }).
 * match(node): whether a node counts in the filtered scope. All nodes count by default.
 */
export function computeCalcs(doc, { match = null, locale = 'ja' } = {}) {
  const out = new Map(), errors = new Map();
  out.errors = errors;
  if (!doc?.root) return out;
  // Index nodes by parent and name, and check whether there are any formulas
  const parent = new Map(), byText = new Map(), byId = new Map();
  let nodeFormulas = false;
  walk(doc.root, (n, par) => {
    parent.set(n.id, par); byId.set(n.id, n);
    const t = String(n.text || '').trim(), first = t.split('\n')[0].trim();
    for (const name of new Set([t, first, t.replace(/\s+/g, ' ')])) if (name && !byText.has(name)) byText.set(name, n);
    if (!nodeFormulas && Object.values(n.meta?.attrs || {}).some(isFormulaValue)) nodeFormulas = true;
  });
  if (!nodeFormulas) return out;
  const astCache = new Map();
  const nodeAst = (src) => { if (!astCache.has(src)) { try { astCache.set(src, { ast: parseCalc(src) }); } catch (e) { astCache.set(src, { error: errorIn(e, locale) }); } } return astCache.get(src); };
  const fail = (n, key, msg) => { if (!errors.has(n.id)) errors.set(n.id, {}); errors.get(n.id)[key] ||= msg; };
  const memo = new Map(), busy = new Set(), chain = []; // chain: cells being calculated, in order, used to show the path of a circular reference
  let cur = null; // Node and tag being calculated, which receive the explanation if a reference fails
  const own = (n, key) => calcNum(n.meta?.attrs?.[key]);
  const resolve = (n, name) => {
    if (!name) return n;
    if (name === CALC_NODE.parent) return parent.get(n.id) || null;
    if (name === CALC_NODE.root) return doc.root;
    if (name.startsWith('#')) return byId.get(name.slice(1)) || null;
    const found = byText.get(name) || byText.get(name.replace(/\s+/g, ' '));
    if (found) return found;
    return name === CALC_NODE_ENGLISH.parent ? parent.get(n.id) || null : name === CALC_NODE_ENGLISH.root ? doc.root : null;
  };
  const target = (n, name) => { const t = resolve(n, name); if (!t && cur) fail(cur.n, cur.key, name === CALC_NODE.parent ? localized('This node has no parent').in(locale) : localized('Node “{name}” not found', { name }).in(locale)); return t; };
  const calcOf = (n, key) => {
    const stored = n.meta?.attrs?.[key];
    if (!isFormulaValue(stored)) return undefined; // Cell without a formula
    const pr = nodeAst(stored);
    if (pr.error) { fail(n, key, pr.error); return undefined; }
    const ast = pr.ast;
    const mk = n.id + ' ' + key;
    if (memo.has(mk)) return memo.get(mk);
    // Circular reference (back at a cell being calculated): report the loop on every cell in it and stop
    if (busy.has(mk)) {
      const i = chain.findIndex((c) => c.mk === mk);
      const loop = chain.slice(i);
      const path = [...loop, loop[0]].map((c) => localized('{node} [{key}]', { node: oneLine(String(c.n.text || ''), 12), key: c.key }).in(locale)).join(' → ');
      const msg = loop.length === 1 ? localized('This formula refers to itself (circular reference)').in(locale) : localized('Circular reference: {path}', { path }).in(locale);
      for (const c of loop) { if (!errors.has(c.n.id)) errors.set(c.n.id, {}); errors.get(c.n.id)[c.key] = msg; }
      return undefined;
    }
    // Stop when formulas are nested too deeply
    if (chain.length >= CALC_MAX_DEPTH) {
      const msg = localized('Formula dependencies exceed the {limit}-level limit', { limit: CALC_MAX_DEPTH }).in(locale);
      for (const c of [...chain, { n, key }]) { if (!errors.has(c.n.id)) errors.set(c.n.id, {}); errors.get(c.n.id)[c.key] = msg; }
      return undefined;
    }
    busy.add(mk); chain.push({ mk, n, key });
    const prev = cur; cur = { n, key };
    const r = ev(ast, n);
    cur = prev;
    busy.delete(mk); chain.pop();
    const v = Number.isFinite(r) ? Math.round(r * 1e6) / 1e6 : undefined;
    memo.set(mk, v);
    return v;
  };
  // Cell value: the formula result (ERR if it fails), otherwise the entered value (null if it is not a number)
  const ERR = Symbol('err');
  const eff = (n, key) => { if (isFormulaValue(n.meta?.attrs?.[key])) { const c = calcOf(n, key); return c === undefined ? ERR : c; } return own(n, key); };
  const collect = (base, scope, key) => {
    const vals = [];
    if (scope === 'children') { for (const c of base.children || []) { const v = eff(c, key); if (v === ERR) return ERR; if (v !== null) vals.push(v); } return vals; }
    // desc, filtered, and all use the nearest value in each branch, so subtotals can build up over any number of
    // levels.
    // - A node with an entered value or result is used, and its descendants are skipped because it already covers
    // them.
    // - For a node without a value, look below it. filtered ignores the values of nodes that do not match and looks
    // below them.
    // - The cell being calculated, when "all" reaches it again, counts as a node without a value.
    let bad = false;
    (function rec(x) {
      for (const c of x.children || []) {
        if (bad) return;
        // Only the cell being calculated itself is treated as a node without a value. Any other cell in progress is a
        // circular reference.
        const self = cur && c === cur.n && key === cur.key;
        if (!self && !(scope === 'filtered' && match && !match(c))) {
          const v = eff(c, key);
          if (v === ERR) { bad = true; return; }
          if (v !== null) { vals.push(v); continue; }
        }
        rec(c);
      }
    })(scope === 'all' ? doc.root : base);
    return bad ? ERR : vals;
  };
  // For conditions: the entered values of the tag on every node in the scope (only direct children for children, only
  // matches for filtered)
  const collectAll = (base, scope, key) => {
    const vals = [];
    (function rec(x) {
      for (const c of x.children || []) {
        if (!(scope === 'filtered' && match && !match(c))) { const v = c.meta?.attrs?.[key]; if (v !== undefined && v !== null && !isFormulaValue(v)) vals.push(v); }
        if (scope !== 'children') rec(c);
      }
    })(scope === 'all' ? doc.root : base);
    return vals;
  };
  const ev = (a, n) => {
    switch (a.t) {
      case 'num': return a.v;
      case 'ref': {
        const t = target(n, a.node); if (!t) return undefined;
        const v = eff(t, a.key);
        if (v === ERR) { if (cur) fail(cur.n, cur.key, localized('Could not calculate [{reference}]', { reference: a.key + (a.node ? '@' + a.node : '') }).in(locale)); return undefined; }
        return v === null ? 0 : v; // A cell without a value is 0
      }
      case 'neg': { const v = ev(a.a, n); return v === undefined ? undefined : -v; }
      case 'op': {
        const x = ev(a.a, n), y = ev(a.b, n);
        if (x === undefined || y === undefined) return undefined;
        if (a.op === '/' && y === 0) { if (cur) fail(cur.n, cur.key, localized('Division by zero').in(locale)); return undefined; }
        return a.op === '+' ? x + y : a.op === '-' ? x - y : a.op === '*' ? x * y : x / y;
      }
      case 'agg': {
        const base = target(n, a.node);
        if (!base) return undefined;
        if (a.cond) { // count and ratio with a condition
          const all = collectAll(base, a.scope, a.key);
          const hit = all.filter((v) => { const m = (Array.isArray(v) ? v : [v]).some((x) => a.cond.values.includes(String(x))); return a.cond.op === 'eq' ? m : !m; }).length;
          if (a.fn === 'count') return hit;
          if (!all.length) { if (cur) fail(cur.n, cur.key, localized('No nodes have a [{key}] value for this ratio', { key: a.key }).in(locale)); return undefined; }
          return Math.round((hit / all.length) * 1000) / 10;
        }
        const vals = collect(base, a.scope, a.key);
        if (vals === ERR) { if (cur) fail(cur.n, cur.key, localized('Some [{key}] values have formula errors', { key: a.key }).in(locale)); return undefined; }
        if (a.fn === 'count') return vals.length;
        if (a.fn === 'sum') return vals.reduce((s, v) => s + v, 0);
        if (!vals.length) { if (cur) fail(cur.n, cur.key, localized('No [{key}] values for {operation}', { operation: locale === 'ja' ? CALC_FUNC_NAMES[a.fn] : a.fn, key: a.key }).in(locale)); return undefined; }
        if (a.fn === 'avg') return vals.reduce((s, v) => s + v, 0) / vals.length;
        return a.fn === 'max' ? Math.max(...vals) : Math.min(...vals);
      }
    }
    return undefined;
  };
  // Calculate from the bottom up. Results of children are then ready, so deep trees need no deep recursion.
  (function post(n) {
    for (const c of n.children || []) post(c);
    let o = null;
    for (const [k, v] of Object.entries(n.meta?.attrs || {})) {
      if (!isFormulaValue(v)) continue;
      const r = calcOf(n, k);
      if (r !== undefined) (o ||= {})[k] = r;
      else if (!errors.get(n.id)?.[k]) fail(n, k, localized('Could not calculate the formula').in(locale));
    }
    if (o) out.set(n.id, o);
  })(doc.root);
  return out;
}

/**
 * Inspect the fold state of descendant branches relative to roots (relative depth 0 = each root).
 * Only nodes with children are considered. Hidden descendants under a collapsed ancestor are ignored
 * when determining the active preset.
 */
export function branchFoldState(roots, { allowZero = true } = {}) {
  let maxDepth = -1;
  const visible = [];
  const visit = (n, d, hidden) => {
    if (!n?.children?.length) return;
    if (d > maxDepth) maxDepth = d;
    const closed = !!n.collapsed;
    if (!hidden) visible.push([d, closed]);
    for (const c of n.children) visit(c, d + 1, hidden || closed);
  };
  for (const r of roots || []) visit(r, 0, false);
  const hasFoldable = maxDepth >= (allowZero ? 0 : 1);
  if (!hasFoldable) return { maxDepth, current: undefined, hasFoldable: false };
  const closedDepths = new Set(visible.filter(([, c]) => c).map(([d]) => d));
  let current;
  if (closedDepths.size === 0) current = 'all';
  else if (closedDepths.size === 1) {
    const [d] = closedDepths;
    if ((d > 0 || allowZero) && visible.filter(([x]) => x === d).every(([, c]) => c)) current = d;
  }
  return { maxDepth, current, hasFoldable: true };
}

/**
 * Build the minimal set_collapsed or batch tool call to fold/expand roots to the given relative level
 * (0 = collapse roots, n = show up to depth n, 'all' = expand all). Returns null when nothing changes.
 */
export function branchFoldOps(roots, level, { allowZero = true } = {}) {
  const openIds = [];
  const closeIds = [];
  const visit = (n, d) => {
    if (!n?.children?.length) return;
    const wantClosed = level !== 'all' && d >= level && (d > 0 || allowZero);
    if (!!n.collapsed !== wantClosed) {
      if (wantClosed) closeIds.push(n.id);
      else openIds.push(n.id);
    }
    for (const c of n.children) visit(c, d + 1);
  };
  for (const r of roots || []) visit(r, 0);
  if (!openIds.length && !closeIds.length) return null;
  if (openIds.length && closeIds.length) {
    return {
      tool: 'batch',
      args: {
        ops: [
          { tool: 'set_collapsed', args: { ids: openIds, collapsed: false } },
          { tool: 'set_collapsed', args: { ids: closeIds, collapsed: true } },
        ],
      },
    };
  }
  return openIds.length
    ? { tool: 'set_collapsed', args: { ids: openIds, collapsed: false } }
    : { tool: 'set_collapsed', args: { ids: closeIds, collapsed: true } };
}

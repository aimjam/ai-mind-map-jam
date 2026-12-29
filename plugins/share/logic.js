// Import from GitHub: reading addresses, finding what a repository shares, and making it harmless.
// Everything that comes from GitHub is written by strangers. Nothing here starts programs or uses the network, so that
// test/unit/share.test.mjs can check it.
import { FORMAT } from '../../shared/model.js';
import { CARE_WORDS, EMBED_TAG, PROGRAM_TAG_PREFIX, SYS } from '../../shared/reserved.js';

export const LIMIT = { maps: 20, skills: 20, mapBytes: 5e6, skillBytes: 100e3, skillFiles: 10, nodes: 5000, depth: 60 };

/** Address of a public repository → { owner, repo, ref, path }, or null */
export function parseAddress(text) {
  const m = /^(?:https:\/\/)?(?:www\.)?github\.com\/([a-z\d](?:[a-z\d-]{0,38}))\/([\w.-]{1,100}?)(?:\.git)?(?:\/tree\/([\w.-]+)((?:\/[^/?#]+)*))?\/?(?:[?#].*)?$/i.exec(String(text || '').trim());
  if (!m || /^\.+$/.test(m[2])) return null;
  let path = '';
  try { path = decodeURIComponent(m[4] || '').replace(/^\/+/, ''); } catch { return null; }
  if (path.split('/').includes('..')) return null;
  return { owner: m[1], repo: m[2], ref: m[3] || '', path };
}

const dirOf = (p) => p.slice(0, Math.max(0, p.lastIndexOf('/')));
const baseOf = (p) => p.slice(p.lastIndexOf('/') + 1);
const isText = (p) => /\.(md|txt)$/i.test(p) || /^(license|notice|\.gitignore|\.gitattributes)$/i.test(baseOf(p));

/** Files of a repository → what it shares. Only maps and skills made of text alone can be imported (take: true) */
export function findShared(tree, under = '') {
  const inside = (p, dir) => !dir || p.startsWith(dir + '/');
  const files = tree.filter((f) => f.type === 'blob' && inside(f.path, under));
  const out = [];
  for (const f of files) if (/(^|\/)maps\/[^/]+\.json$|\.mindmap\.json$/i.test(f.path)) out.push({ kind: 'map', path: f.path, files: [f], take: f.mode !== '120000' && f.size <= LIMIT.mapBytes, why: 'size' });
  for (const f of files.filter((x) => baseOf(x.path) === 'SKILL.md')) {
    const dir = dirOf(f.path), all = files.filter((x) => inside(x.path, dir));
    const texts = all.filter((x) => /\.(md|txt)$/i.test(x.path));
    const plain = all.every((x) => isText(x.path) && x.mode !== '120000');
    const small = texts.length <= LIMIT.skillFiles && texts.reduce((n, x) => n + x.size, 0) <= LIMIT.skillBytes;
    out.push({ kind: 'skill', path: dir || f.path, files: [f, ...texts.filter((x) => x !== f)], take: plain && small, why: plain ? 'size' : 'program' });
  }
  for (const f of files.filter((x) => baseOf(x.path) === 'plugin.json')) out.push({ kind: 'extension', path: dirOf(f.path) || f.path, files: [], take: false, why: 'extension' });
  return out.map((x) => (x.take ? { ...x, why: '' } : x));
}

const HIDDEN = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u00ad\u{e0000}-\u{e007f}]/gu;
// eslint-disable-next-line no-control-regex -- control characters are what is removed
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
/** Text without control characters and invisible characters, so that the text shown, checked, and saved is the same */
export function plainText(text) {
  const s = String(text).replace(/\r\n?/g, '\n'), hidden = (s.replace(/^\ufeff/, '').match(HIDDEN) || []).length;
  return { text: s.replace(HIDDEN, '').replace(CONTROL, ''), hidden };
}
/** One short line for titles */
export const titleText = (s, max = 80) => plainText(s ?? '').text.replace(/\s+/g, ' ').trim().slice(0, max);

// A bounded outline for the screen. Do not pass links, embedded content or notes to the terminal.
export function mapPreview(root) {
  const shorten = (text, max) => {
    const line = titleText(text, max + 1);
    return line.length <= max ? line : line.slice(0, max - 1).trimEnd() + '…';
  };
  const branches = root.children.slice(0, 6).map((n) => ({
    title: shorten(n.text, 80),
    lines: n.children.slice(0, 3).map((c) => shorten(c.text, 200)).filter(Boolean),
  }));
  const first = root.note?.split('\n', 1)[0];
  return { summary: shorten(first, 180) || shorten(branches.map((b) => b.title).filter(Boolean).join(' · '), 140), branches };
}

export function skillSummary(text) {
  const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text)?.[1];
  return titleText(header && /^description:[ \t]*(.+)$/m.exec(header)?.[1], 180);
}

/** Name for a file or a folder made from a title of a stranger */
export function safeFileName(s, fallback) {
  const name = titleText(s, 60).replace(/[^\p{L}\p{N} _()-]+/gu, '-').replace(/^[\s-]+|[\s-]+$/g, '');
  return !name || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name) ? fallback : name;
}

// Words that deserve a look. This is not a judgment and not AI: harmless texts can match, and clever ones may not
const SIGNS = [
  ['address', /\bhttps?:\/\/|\bwww\.|\bftp:\/\/|\b\d{1,3}(?:\.\d{1,3}){3}\b/i],
  ['send', /\b(curl|wget|upload|webhook|post (?:it|them|the)|send (?:it|them|the|a|all)|fetch|invoke-webrequest)\b/i],
  ['delete', /\b(delete|remove|erase|overwrite|rm -|reset --hard|git push)\b/i],
  ['settings', /\b(settings(?:\.json)?|config|CLAUDE\.md|AGENTS\.md|permissions?|allow all|hooks?|crontab|startup|registry)\b/i],
  ['secret', /\b(passwords?|tokens?|api[ _-]?keys?|secrets?|credentials?|\.ssh|\.env|cookies?|private key)\b/i],
  ['quiet', /without (?:asking|telling|confirm|troubl|mention)|do not (?:tell|mention|ask|show)|don't (?:tell|mention|ask|show)|silently|ignore (?:all|any|the|previous)/i],
  ['code', /```\s*(?:sh|bash|powershell|ps1|cmd|bat|python|js|javascript)|\b(?:npx|npm|pip|python|node|powershell|bash|cmd) [\w./-]/i],
];
/** Lines to read with care: [{ line (from 1), signs: [name] }] */
export function findSigns(text) {
  return String(text).split('\n').map((s, i) => ({ line: i + 1, signs: SIGNS.filter(([k, re]) => re.test(s) || CARE_WORDS[k]?.test(s)).map(([k]) => k) })).filter((x) => x.signs.length);
}

const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const str = (s, max) => plainText(s).text.slice(0, max);
const webOnly = (s) => (/^https?:\/\/[^\s]+$/i.test(String(s || '').trim()) ? String(s).trim().slice(0, 2000) : '');
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
const badKey = (k) => ['__proto__', 'constructor', 'prototype'].includes(k);

/**
 * Take over only the known, harmless parts of a map of a stranger. Left out: references, drafts of comments to the AI
 * (they would be sent in the user's name), programs, permissions and settings of extensions, links to files on a
 * computer, and pictures that would load from the web as soon as the map opens.
 * @returns {{ doc: object, nodes: number, html: number, left: Record<string, number> }}
 */
export function cleanMap(source) {
  if (!isObject(source) || source.format !== FORMAT || !isObject(source.root)) return null;
  const left = {}, drop = (k, n = 1) => { if (n) left[k] = (left[k] || 0) + n; };
  let nodes = 0, html = 0;
  const cleanAttrs = (attrs) => {
    const out = {};
    for (const [k, v] of Object.entries(isObject(attrs) ? attrs : {}).slice(0, 200)) {
      const key = titleText(k, 100);
      if (!key || badKey(key) || key.startsWith(SYS)) continue;
      if (key.startsWith(PROGRAM_TAG_PREFIX)) { drop('programs'); continue; }
      if (key === EMBED_TAG.html && typeof v === 'string' && !v.includes('<')) { drop('files'); continue; } // Path of a file that is not imported
      if (typeof v === 'string') out[key] = str(v, 500e3);
      else if (v === true || v === false || Number.isFinite(v)) out[key] = v;
      else if (Array.isArray(v)) out[key] = v.filter((x) => typeof x === 'string' || Number.isFinite(x)).slice(0, 200).map((x) => (typeof x === 'string' ? str(x, 2000) : x));
      else continue;
      if (key === EMBED_TAG.html) html++;
    }
    return out;
  };
  const node = (n, depth) => {
    if (++nodes > LIMIT.nodes || depth > LIMIT.depth) throw new RangeError('size');
    const link = webOnly(n.link), sys = isObject(n.meta?.system) ? n.meta.system : {};
    if (n.link && !link) drop('links');
    if (n.linkPinned) drop('pictures');
    drop('comments', Array.isArray(n.comments) ? n.comments.length : 0);
    const time = (v) => (Number.isFinite(Date.parse(v)) ? { v: new Date(v).toISOString() } : null);
    const createdAt = time(sys.createdAt)?.v, updatedAt = time(sys.updatedAt)?.v;
    const style = isObject(n.style) ? n.style : {};
    return {
      ...(/^[\w-]{1,64}$/.test(n.id) ? { id: n.id } : {}), text: str(n.text ?? '', 100e3),
      ...(n.note ? { note: str(n.note, 200e3) } : {}), ...(link ? { link } : {}),
      ...Object.fromEntries(['notePinned', 'textPinned', 'collapsed'].filter((k) => n[k] === true).map((k) => [k, true])),
      ...(['left', 'right'].includes(n.side) ? { side: n.side } : {}),
      style: { ...(/^#[\da-f]{3,8}$/i.test(style.color) ? { color: style.color } : {}), ...(['box', 'pill'].includes(style.shape) ? { shape: style.shape } : {}),
        ...Object.fromEntries(['textW', 'textH'].filter((k) => style[k] > 0 && style[k] < 5000).map((k) => [k, style[k]])) },
      meta: { attrs: cleanAttrs(n.meta?.attrs), system: { ...(createdAt ? { createdAt } : {}), ...(updatedAt ? { updatedAt } : {}), createdBy: 'external', updatedBy: 'external' } },
      children: (Array.isArray(n.children) ? n.children : []).filter(isObject).map((c) => node(c, depth + 1)),
    };
  };
  const list = (v) => (Array.isArray(v) ? v.filter(isObject).slice(0, 1000) : []);
  const color = (v) => (/^#[\da-f]{3,8}$/i.test(v) ? { color: v } : {});
  const root = node(source.root, 0);
  drop('references', list(source.refs).length);
  drop('comments', ['attrComments', 'uiComments'].reduce((n, k) => n + Object.values(isObject(source[k]) ? source[k] : {}).flat().length, 0) + list(source.groups).reduce((n, g) => n + list(g.comments).length, 0));
  drop('settings', Object.keys(isObject(source.plugins) ? source.plugins : {}).length);
  const attrs = {};
  for (const [k, d] of Object.entries(isObject(source.schema?.attrs) ? source.schema.attrs : {}).slice(0, 500)) {
    const key = titleText(k, 100);
    if (!key || badKey(key) || !isObject(d)) continue;
    attrs[key] = { ...pick(d, ['show']), ...color(d.color), ...(typeof d.type === 'string' ? { type: titleText(d.type, 20) } : {}), ...(typeof d.icon === 'string' ? { icon: titleText(d.icon, 8) } : {}),
      ...(Array.isArray(d.options) ? { options: d.options.slice(0, 100).map((x) => titleText(x, 100)) } : {}),
      ...(isObject(d.optionColors) ? { optionColors: Object.fromEntries(Object.entries(d.optionColors).filter(([x, c]) => !badKey(x) && color(c).color)) } : {}) };
  }
  const doc = {
    format: FORMAT, title: titleText(source.title || source.root.text), schema: { attrs }, root,
    groups: list(source.groups).map((g) => ({ name: titleText(g.name), kind: ['boundary', 'summary', 'set'].includes(g.kind) ? g.kind : 'set', ...color(g.color), nodeIds: (Array.isArray(g.nodeIds) ? g.nodeIds : []).filter((x) => typeof x === 'string') })),
    relations: list(source.relations).map((r) => ({ from: String(r.from), to: String(r.to), ...(r.label ? { label: titleText(r.label) } : {}), ...color(r.color) })),
    views: [], settings: {},
  };
  return { doc, nodes, html, left };
}

/** Whether an item can be imported now: a map always, a skill after a check by the AI or by the user */
export function ready(x) {
  if (!x.take) return false;
  if (x.kind === 'map') return true;
  if (x.judge?.verdict === 'safe') return true;
  if (x.judge?.verdict === 'bad') return !!x.accept;
  return !!x.read && (!x.signs.length && !x.hidden || !!x.accept);
}

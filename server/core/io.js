// Import and export (Markdown / OPML / FreeMind / JSON)
import { walk, isIconKey } from '../../shared/model.js';
import { textFor, localizedError } from '../../shared/t.js';

const { t: localized } = textFor(import.meta.url);

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\n/g, '&#10;');
const unesc = (s) => String(s ?? '')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

// ---------- Markdown ----------
/** Turn nested headings (#) and lists (-, *, +, 1.) into a tree [{text, children}] */
export function parseMarkdown(md) {
  const top = { children: [], level: -1 };
  const stack = [top];
  let headingDepth = 0;
  for (const raw of String(md).replace(/\r/g, '').split('\n')) {
    if (!raw.trim()) continue;
    let level, text;
    const h = raw.match(/^(#{1,6})\s+(.*)$/);
    const li = raw.match(/^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/);
    if (h) { headingDepth = h[1].length; level = headingDepth - 1; text = h[2]; }
    else if (li) { level = headingDepth + Math.floor(li[1].replace(/\t/g, '  ').length / 2); text = li[2]; }
    else {
      // Plain text goes to the note of the previous node
      const last = stack[stack.length - 1];
      if (last !== top) last.note = (last.note ? last.note + '\n' : '') + raw.trim();
      continue;
    }
    const tags = [];
    text = text.replace(/\s#([^\s#]+)/g, (_, t) => { tags.push(t); return ''; }).replace(/^\[[ xX]\]\s*/, '').trim();
    const node = { text, children: [], level };
    if (tags.length) node.tags = tags;
    while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
    stack[stack.length - 1].children.push(node);
    stack.push(node);
  }
  const clean = (n) => { delete n.level; n.children.forEach(clean); return n; };
  return top.children.map(clean);
}

export function toMarkdown(doc) {
  const lines = ['# ' + doc.root.text.replace(/\n/g, ' '), ''];
  const rec = (n, d) => {
    const keys = Object.keys(n.meta.attrs).filter((k) => n.meta.attrs[k] === true && !/\s/.test(k));
    const icons = keys.filter(isIconKey).join(''); // Icon tags (named by an emoji) go before the text, not as a #tag
    const plain = keys.filter((k) => !isIconKey(k));
    const tags = plain.length ? ' ' + plain.map((t) => '#' + t).join(' ') : '';
    lines.push('  '.repeat(d) + '- ' + (icons ? icons + ' ' : '') + n.text.replace(/\n/g, ' ') + tags);
    n.children.forEach((c) => rec(c, d + 1));
  };
  doc.root.children.forEach((c) => rec(c, 0));
  return lines.join('\n') + '\n';
}

// ---------- Minimal XML reader ----------
function parseXml(xml) {
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  let m;
  while ((m = re.exec(xml))) {
    if (m[1]) { if (stack.length > 1) stack.pop(); continue; }
    if (!m[2]) continue;
    const attrs = {};
    const ar = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let a;
    while ((a = ar.exec(m[3] || ''))) attrs[a[1]] = unesc(a[2] ?? a[3]);
    const el = { tag: m[2], attrs, children: [] };
    stack[stack.length - 1].children.push(el);
    if (!m[4]) stack.push(el);
  }
  return root;
}
const findAll = (el, tag) => el.children.filter((c) => c.tag.toLowerCase() === tag);
function findFirst(el, tag) {
  for (const c of el.children) { if (c.tag.toLowerCase() === tag) return c; const r = findFirst(c, tag); if (r) return r; }
  return null;
}

// ---------- OPML ----------
export function parseOpml(xml) {
  const body = findFirst(parseXml(xml), 'body');
  if (!body) throw localizedError(localized('The OPML document is missing <body>'));
  const conv = (o) => {
    const n = { text: o.attrs.text || o.attrs.title || '', children: findAll(o, 'outline').map(conv) };
    if (o.attrs._note) n.note = o.attrs._note;
    return n;
  };
  return findAll(body, 'outline').map(conv);
}

export function toOpml(doc) {
  const rec = (n, d) => {
    const pad = '  '.repeat(d + 2);
    const note = n.note ? ` _note="${esc(n.note)}"` : '';
    if (!n.children.length) return `${pad}<outline text="${esc(n.text)}"${note}/>`;
    return `${pad}<outline text="${esc(n.text)}"${note}>\n${n.children.map((c) => rec(c, d + 1)).join('\n')}\n${pad}</outline>`;
  };
  return `<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0">\n  <head><title>${esc(doc.title)}</title></head>\n  <body>\n${rec(doc.root, 0)}\n  </body>\n</opml>\n`;
}

// ---------- FreeMind (.mm) ----------
export function parseFreemind(xml) {
  const map = findFirst(parseXml(xml), 'map');
  if (!map) throw localizedError(localized('The FreeMind document is missing <map>'));
  const conv = (o) => {
    const n = { text: o.attrs.TEXT || '', children: findAll(o, 'node').map(conv) };
    if (o.attrs.FOLDED === 'true') n.collapsed = true;
    if (o.attrs.LINK) n.link = o.attrs.LINK;
    if (o.attrs.POSITION) n.side = o.attrs.POSITION;
    return n;
  };
  return findAll(map, 'node').map(conv);
}

export function toFreemind(doc) {
  const rec = (n, d) => {
    const pad = '  '.repeat(d);
    const attrs = `ID="${esc(n.id)}" TEXT="${esc(n.text)}"${n.collapsed ? ' FOLDED="true"' : ''}${n.link ? ` LINK="${esc(n.link)}"` : ''}`;
    if (!n.children.length) return `${pad}<node ${attrs}/>`;
    return `${pad}<node ${attrs}>\n${n.children.map((c) => rec(c, d + 1)).join('\n')}\n${pad}</node>`;
  };
  return `<map version="1.0.1">\n${rec(doc.root, 1)}\n</map>\n`;
}

/** Get an array of trees [{text, children, ...}] from the given format */
export function parseAny(format, content) {
  switch (format) {
    case 'markdown': case 'md': return parseMarkdown(content);
    case 'opml': return parseOpml(content);
    case 'freemind': case 'mm': return parseFreemind(content);
    case 'json': {
      const j = JSON.parse(content);
      if (j.root) return [j.root];
      return Array.isArray(j) ? j : [j];
    }
    default: throw localizedError(localized('Unsupported format: {format}. Use markdown, opml, freemind or json.', { format }));
  }
}

export function exportAny(format, doc) {
  switch (format) {
    case 'markdown': case 'md': return toMarkdown(doc);
    case 'opml': return toOpml(doc);
    case 'freemind': case 'mm': return toFreemind(doc);
    case 'json': return JSON.stringify(doc, null, 2) + '\n';
    default: throw localizedError(localized('Unsupported format: {value1}', { value1: format }));
  }
}

export function guessFormat(file) {
  const ext = String(file).toLowerCase().split('.').pop();
  return { md: 'markdown', markdown: 'markdown', txt: 'markdown', opml: 'opml', mm: 'freemind', json: 'json' }[ext] || 'markdown';
}

export function countNodes(trees) {
  let n = 0;
  for (const t of trees) walk(t, () => { n++; });
  return n;
}

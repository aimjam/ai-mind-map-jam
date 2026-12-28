// Turns Markdown into DOM elements (plugins/markdown/).
// For safety, nothing is read as HTML: text is always inserted as text, and h() builds each element, so that text
// from an AI or an imported map never becomes code.
// Supported: headings (# to ######), paragraphs, line breaks, bold (** __), italic (* _, but not _ inside a word),
// strikethrough (~~), code (` and ``` blocks),
// lists (- * + and 1., nested by indentation), check boxes (- [ ] / - [x]), links ([text](URL) and plain URLs, only
// http(s) and mailto),
// quotes (>), horizontal rules (--- *** ___), and tables (separated by |, with |---|:---:| as the second line).
// Images ![description](URL) appear as links, so that nothing external is loaded

import { textFor } from '/shared/t.js';

const { t } = textFor(import.meta.url);

const SAFE_URL = /^(https?:|mailto:)/i;

/** Inline formatting to an array of elements */
function inline(h, text) {
  const out = [];
  let s = String(text), buf = '';
  const flush = () => { if (buf) { out.push(buf); buf = ''; } };
  // raw: do not read formatting in the label (for plain URLs, whose URL would otherwise become a link again without
  // end)
  const link = (label, url, raw = false) => (SAFE_URL.test(url) ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', title: url }, ...(raw ? [label] : inline(h, label))) : h('span', { class: 'md-badlink', title: t('Unsupported link protocol. Use http, https, or mailto: ') + url }, label));
  while (s.length) {
    let m;
    if (s[0] === '\\' && s.length > 1 && /[\\`*_~[\]()#|>!-]/.test(s[1])) { buf += s[1]; s = s.slice(2); continue; } // \* and others stay as plain characters
    if ((m = /^(`+)([\s\S]*?[^`])\1(?!`)/.exec(s))) { flush(); out.push(h('code', {}, m[2].replace(/^ (.*) $/, '$1'))); s = s.slice(m[0].length); continue; }
    if ((m = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(s))) { flush(); out.push(link('🖼 ' + (m[1] || t('Image')), m[2])); s = s.slice(m[0].length); continue; }
    if ((m = /^\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(s))) { flush(); out.push(link(m[1], m[2])); s = s.slice(m[0].length); continue; }
    if ((m = /^https?:\/\/[^\s<>"）」]+[^\s<>"）」.,;:!?、。]/.exec(s)) && !/[\w/]$/.test(buf)) { flush(); out.push(link(m[0], m[0], true)); s = s.slice(m[0].length); continue; }
    if ((m = /^(\*\*|__)(?=\S)([\s\S]*?\S)\1/.exec(s)) && !(m[1] === '__' && /\w$/.test(buf))) { flush(); out.push(h('strong', {}, ...inline(h, m[2]))); s = s.slice(m[0].length); continue; }
    if ((m = /^~~(?=\S)([\s\S]*?\S)~~/.exec(s))) { flush(); out.push(h('del', {}, ...inline(h, m[1]))); s = s.slice(m[0].length); continue; }
    if ((m = /^\*(?=\S)([\s\S]*?\S)\*(?!\*)/.exec(s))) { flush(); out.push(h('em', {}, ...inline(h, m[1]))); s = s.slice(m[0].length); continue; }
    // _italic_ only at word boundaries, so that names such as SAMPLE_FILE_NAME stay intact
    if ((m = /^_(?=\S)([\s\S]*?\S)_(?![\p{L}\p{N}_])/u.exec(s)) && !/[\p{L}\p{N}_]$/u.test(buf)) { flush(); out.push(h('em', {}, ...inline(h, m[1]))); s = s.slice(m[0].length); continue; }
    buf += s[0]; s = s.slice(1);
  }
  flush();
  return out;
}

const RE = {
  fence: /^\s*(```+|~~~+)\s*([\w+-]*)\s*$/, heading: /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/, hr: /^\s{0,3}([-*_])(\s*\1){2,}\s*$/,
  quote: /^\s{0,3}>\s?(.*)$/, item: /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/, tableSep: /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/,
};
const cellsOf = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

/** Blocks (paragraphs, headings, lists, tables, and others) to an array of elements */
function blocks(h, lines) {
  const out = [];
  let i = 0;
  const para = [];
  const endPara = () => { if (para.length) { out.push(h('p', {}, ...para.flatMap((l, k) => [...(k ? [h('br')] : []), ...inline(h, l)]))); para.length = 0; } };
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (!line.trim()) { endPara(); i++; continue; }
    if ((m = RE.fence.exec(line))) { // ``` code block
      endPara();
      const fence = m[1], lang = m[2], code = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence); i++) code.push(lines[i]);
      i++;
      out.push(h('pre', { class: 'md-code', ...(lang ? { 'data-lang': lang } : {}) }, h('code', {}, code.join('\n'))));
      continue;
    }
    if ((m = RE.heading.exec(line))) { endPara(); out.push(h('h' + m[1].length, {}, ...inline(h, m[2]))); i++; continue; }
    if (RE.hr.test(line)) { endPara(); out.push(h('hr')); i++; continue; }
    if (RE.quote.test(line)) { // Quote, with Markdown inside
      endPara();
      const inner = [];
      for (; i < lines.length && RE.quote.test(lines[i]); i++) inner.push(RE.quote.exec(lines[i])[1]);
      out.push(h('blockquote', {}, ...blocks(h, inner)));
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && RE.tableSep.test(lines[i + 1])) { // Table
      endPara();
      const head = cellsOf(line), align = cellsOf(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-+:$/.test(c) ? 'right' : ''));
      const rows = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cellsOf(lines[i]));
      const cell = (tag, c, k) => h(tag, align[k] ? { style: { textAlign: align[k] } } : {}, ...inline(h, c));
      out.push(h('div', { class: 'md-table' }, h('table', {}, h('thead', {}, h('tr', {}, head.map((c, k) => cell('th', c, k)))),
        h('tbody', {}, rows.map((r) => h('tr', {}, head.map((_, k) => cell('td', r[k] ?? '', k))))))));
      continue;
    }
    if (RE.item.test(line)) { // List (nested by indentation)
      endPara();
      const base = RE.item.exec(line)[1].length, items = [];
      while (i < lines.length) {
        const l = lines[i], im = RE.item.exec(l);
        if (im && im[1].length <= base + 1 && items.length && /\d/.test(im[2]) !== items[0].ordered) break; // A change between "-" and "1." starts another list
        if (im && im[1].length <= base + 1) { items.push({ ordered: /\d/.test(im[2]), start: parseInt(im[2], 10), head: im[3], body: [] }); i++; continue; }
        if (items.length && (l.trim() === '' ? (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1])) : /^\s{2,}\S/.test(l) || (im && im[1].length > base))) { items[items.length - 1].body.push(l.replace(new RegExp('^\\s{0,' + (base + 2) + '}'), '')); i++; continue; }
        break;
      }
      const ordered = items[0].ordered;
      out.push(h(ordered ? 'ol' : 'ul', ordered && items[0].start > 1 ? { start: items[0].start } : {}, items.map((it) => {
        const task = /^\[([ xX])\]\s+(.*)$/.exec(it.head);
        const head = task ? [h('input', { type: 'checkbox', checked: task[1] !== ' ', disabled: true }), ' ', ...inline(h, task[2])] : inline(h, it.head);
        return h('li', task ? { class: 'md-task' } : {}, ...head, ...(it.body.length ? blocks(h, it.body) : []));
      })));
      continue;
    }
    para.push(line.trim());
    i++;
  }
  endPara();
  return out;
}

/** Markdown text to an element (div.md) */
export function renderMarkdown(h, text) {
  return h('div', { class: 'md' }, ...blocks(h, String(text || '').replace(/\r\n?/g, '\n').split('\n')));
}

/** Styles, using the color names of the theme */
export const MD_CSS = `
.md { font-size: 12.5px; line-height: 1.55; color: var(--text); overflow-wrap: anywhere; }
.md > :first-child { margin-top: 0; } .md > :last-child { margin-bottom: 0; }
.md h1, .md h2, .md h3, .md h4, .md h5, .md h6 { margin: .7em 0 .35em; line-height: 1.3; color: var(--text-strong, var(--text)); }
.md h1 { font-size: 1.45em; } .md h2 { font-size: 1.28em; border-bottom: 1px solid var(--line); padding-bottom: 2px; } .md h3 { font-size: 1.12em; } .md h4, .md h5, .md h6 { font-size: 1em; }
.md p { margin: .45em 0; } .md ul, .md ol { margin: .35em 0; padding-left: 1.5em; } .md li { margin: .1em 0; } .md li > p { margin: .2em 0; }
.md li.md-task { list-style: none; margin-left: -1.3em; } .md li.md-task input { margin: 0 4px 0 0; vertical-align: -2px; }
.md code { font-family: Consolas, "BIZ UDGothic", monospace; font-size: .92em; background: var(--bg-soft); border: 1px solid var(--line); border-radius: 4px; padding: 0 4px; }
.md pre.md-code { margin: .5em 0; padding: 8px 10px; background: var(--bg-soft); border: 1px solid var(--line); border-radius: 6px; overflow: auto; position: relative; }
.md pre.md-code code { background: none; border: none; padding: 0; white-space: pre; }
.md pre.md-code[data-lang]::before { content: attr(data-lang); position: absolute; top: 2px; right: 6px; font-size: 10px; color: var(--muted); }
.md blockquote { margin: .5em 0; padding: 2px 10px; border-left: 3px solid var(--line-strong, var(--line)); color: var(--muted); }
.md hr { border: none; border-top: 1px solid var(--line); margin: .8em 0; }
.md a { color: var(--accent); text-decoration: underline; } .md .md-badlink { text-decoration: underline dotted; color: var(--muted); }
.md .md-table { overflow-x: auto; margin: .5em 0; }
.md table { border-collapse: collapse; font-size: .95em; } .md th, .md td { border: 1px solid var(--line); padding: 3px 8px; vertical-align: top; }
.md th { background: var(--bg-soft); font-weight: 600; }
`;

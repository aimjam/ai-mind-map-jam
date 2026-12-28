// Mermaid diagrams, drawn inside nodes that have the diagram tags (frames through api.embed, drawn once visible).
// Tag names are in EMBED_TAG and values in DIAGRAM (shared/reserved.js). Values of EMBED_TAG.kind:
// mermaid: draws the Mermaid source in EMBED_TAG.source (long text, optionally inside ```mermaid … ```). Without that
// tag, uses the note as before.
// template: fills the template in EMBED_TAG.template (long text) with map values; see the template section below. A
// one-line name reuses the template of the node with that name.
// flowchart: draws the node and its descendants. EMBED_TAG.depth limits the levels, and EMBED_TAG.direction is right
// or down (automatic if missing: right with many branches). Values of the color tag (a setting) color the boxes.
// mindmap: draws the node and its descendants as a Mermaid mindmap (EMBED_TAG.depth).
// pie: counts the values of a tag among the descendants. EMBED_TAG.countTag chooses the tag, with a default in the
// settings.
// gantt: uses date tags of the descendants (names in the settings, dates such as 2026-12-01), with one section per
// child.
// timeline: orders the descendants by due or start date.
// EMBED_TAG.width: diagram width in px, also changed by dragging the lower-right corner. Double-click restores the
// original width.
// Settings per map (Display tab, plugins of this map, or settings of plugin_set for AI agents): color tag and colors,
// label length, node limit, default depth and width, date tag names, and default pie tag.
// Clicking a diagram opens a large view that works like the map.
// AI agents set the tags with set_meta.
// A change in the descendants changes the source, and so the fingerprint, and only that diagram is redrawn.
// Diagrams are drawn in a shadow DOM so that the names and styles of Mermaid do not mix with the app.
// The library is plugins/mermaid/vendor/mermaid.min.js (Mermaid 11.17.2, MIT license), which works offline.
import { oneLine, walk, facetValues, FACET_NONE } from '/shared/model.js';
import { openDialog } from '/app/dialog.js';
import { confirmAction, trackWindowDraft } from '/app/window.js';
import { openLongTextEditor } from '/app/valuefield.js';
import { S, valueColor, allAttrKeys, docStats, enteredTag, systemValue, tagPath } from '/app/core.js';
import { DIAGRAM, DIRECTION, EMBED_TAG, LEGACY_EMBED_TAG, PLACEHOLDER, PLACEHOLDER_ENGLISH, PROGRESS_TAG, SCHEDULE_TAGS, TEMPLATE_BLOCK, TEMPLATE_BLOCK_ENGLISH, TEMPLATE_CONDITION, TEMPLATE_CONDITION_ENGLISH } from '/shared/reserved.js';
import { canonicalPlaceholder, canonicalTag, canonicalWord, defaultTag } from '/shared/system-i18n.js';
import { textFor } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);

const { kind: KIND, depth: DEPTH, direction: DIR, countTag: TAG, template: TPL, source: SRC, width: WIDTH } = EMBED_TAG;
// Earlier tag names. Read only when the current one is missing. Changes in the right panel write the current name and
// remove the earlier one.
const LEGACY = Object.fromEntries(Object.entries(LEGACY_EMBED_TAG).map(([id, old]) => [EMBED_TAG[id], old]));
/** Diagram tags of a node: the current names, or the values of the earlier names if missing. */
function attrsOf(n) {
  const a = n?.meta?.attrs || {}, out = { ...a };
  for (const [k, old] of Object.entries(LEGACY)) if (out[k] === undefined && a[old] !== undefined) out[k] = a[old];
  return out;
}
const KINDS = Object.values(DIAGRAM);
const kindKeys = [localized('Mermaid'), localized('Template'), localized('Flowchart'), localized('Mind map'), localized('Pie chart'), localized('Gantt chart'), localized('Timeline')];
const kindLabel = (kind) => kindKeys[KINDS.indexOf(kind)] ? kindKeys[KINDS.indexOf(kind)] : kind;
const AUTO_W_BIG = 1400; // Large diagrams shrink to 80% at most, up to this width
const WIDE = 6;          // Automatically draw a flowchart to the right if a level has more boxes than this
/** Default settings per map, overridden by the settings of plugin_set. */
export const DEFAULTS = { colorTag: PROGRESS_TAG, colors: {}, labelLen: 40, maxNodes: 80, depth: 2, autoWidth: 900, dateStart: SCHEDULE_TAGS.start, dateEnd: SCHEDULE_TAGS.end, dateDue: SCHEDULE_TAGS.due, pieTag: PROGRESS_TAG, caption: true };

/** DEFAULTS for the open map. The progress tag can also have its English name. */
const defaults = () => { const tag = defaultTag((key) => docStats().keys.has(key), PROGRESS_TAG, S.locale); return { ...DEFAULTS, colorTag: tag, pieTag: tag }; };

let loading = null;
function loadMermaid() {
  if (window.mermaid) return Promise.resolve(window.mermaid);
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const sc = document.createElement('script');
      sc.src = '/plugins/mermaid/vendor/mermaid.min.js';
      sc.onload = () => (window.mermaid ? resolve(window.mermaid) : reject(new Error(localized('Could not load Mermaid'))));
      sc.onerror = () => reject(new Error(localized('Could not load plugins/mermaid/vendor/mermaid.min.js')));
      document.head.append(sc);
    });
    loading.catch(() => { loading = null; });
  }
  return loading;
}

const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim());
/**
 * Color of a value: the color in the settings, then the color defined for the choice, then the color of a common
 * status name, otherwise none.
 * Passing -1 as the third argument of valueColor leaves out colors chosen by order.
 */
function colorOf(cfg, v) {
  if (v === undefined || v === null || v === '' || v === true) return null;
  const s = String(v);
  if (cfg.colors?.[s]) return cfg.colors[s];
  try { return valueColor(cfg.colorTag, s, -1) || null; } catch { return null; }
}

// ---------- Templates (DIAGRAM.template): build Mermaid source from map values ----------
// The template is in EMBED_TAG.template. A one-line node name or ID uses the template of that node.
// The words below stand for the actual names in PLACEHOLDER, TEMPLATE_BLOCK, and TEMPLATE_CONDITION
// (shared/reserved.js).
// Values: {{text}} {{fullText}} {{number}} {{parentNumber}} {{parentText}} {{depth}} {{position}} {{childCount}}
// {{id}} {{note}},
// {{tag:Owner}} for a tag value, and {{tag:Owner|none}} with text for a missing tag.
// Repetition: {{#children}}…{{/children}} and {{#descendants}}…{{/descendants}}, with {{#descendants depth=3}} to
// limit the levels.
// Conditions: {{#if Status=Done}}…{{/if}}, {{#if Status!=Done}}, {{#if Due}} (has the tag), {{#if !Due}} (does not),
// {{#if hasChildren}}, and {{#if noChildren}}. Separate alternative values with commas: {{#if Status=Done,Closed}}.
// {{number}} is a name usable in Mermaid (n0, n1, …), the same for the same node. In inserted text, " becomes #quot;
// and line breaks become spaces.
const block = (name) => canonicalWord(TEMPLATE_BLOCK, TEMPLATE_BLOCK_ENGLISH, name);
/** Parse a template into a tree. Mistakes throw an Error that describes them. */
function parseTemplate(src) {
  const re = /\{\{\s*([#/]?)([^}]*?)\s*\}\}/g;
  const root = { name: '', body: [] }, stack = [root];
  let last = 0, m;
  while ((m = re.exec(src))) {
    if (m.index > last) stack[stack.length - 1].body.push({ text: src.slice(last, m.index) });
    last = re.lastIndex;
    const mark = m[1], inner = m[2].trim();
    if (mark === '#') {
      const sp = inner.search(/\s/), name = sp < 0 ? inner : inner.slice(0, sp), arg = sp < 0 ? '' : inner.slice(sp + 1).trim();
      if (!Object.values(TEMPLATE_BLOCK).includes(block(name))) throw new Error(localized('Unknown loop or condition {{#{value1}}}. Use {{#children}}, {{#descendants}}, or {{#if …}}.', { value1: (name) }));
      const blk = { name: block(name), typed: name, arg, body: [] };
      stack[stack.length - 1].body.push(blk); stack.push(blk);
    } else if (mark === '/') {
      if (stack.length < 2 || stack[stack.length - 1].name !== block(inner)) throw new Error(localized('{{/{value1}}} has no matching {{#{value2}}}.', { value1: (inner), value2: (inner) }));
      stack.pop();
    } else stack[stack.length - 1].body.push({ v: inner });
  }
  if (last < src.length) root.body.push({ text: src.slice(last) });
  if (stack.length > 1) throw new Error(localized('Missing {{/{value2}}} to close {{#{value1}}}.', { value1: (stack[stack.length - 1].typed), value2: (stack[stack.length - 1].typed) }));
  return root;
}
const DEPTH_ARGUMENT = new RegExp(`(?:${PLACEHOLDER.depth}|${PLACEHOLDER_ENGLISH.depth})\\s*=\\s*(\\d+)`, 'i');
/** Build the text from a template tree. ctx = { node, parent, depth, index }. */
function runTemplate(tree, n0, cfg) {
  const L = Math.max(8, Math.min(200, Number(cfg.labelLen) || 40)), MAX = Math.max(5, Math.min(2000, Number(cfg.maxNodes) || 80));
  const ids = new Map(), idOf = (x) => { if (!ids.has(x.id)) ids.set(x.id, 'n' + ids.size); return ids.get(x.id); };
  const clean = (t, cut) => { const s = String(t ?? '').replace(/\s*\n\s*/g, ' ').replace(/"/g, '#quot;'); return cut && s.length > L ? s.slice(0, L - 1) + '…' : s; };
  const tagText = (x, k) => { const attrs = x?.meta?.attrs || {}, v = attrs[k] ?? attrs[canonicalTag(null, k)]; return v === undefined ? undefined : v === true ? '✓' : Array.isArray(v) ? v.join(', ') : String(v); };
  let visits = 0;
  const value = (name, c) => {
    const [base, dflt] = name.split('|');
    const key = canonicalPlaceholder(base.trim());
    const p = c.parent;
    if (key.startsWith(PLACEHOLDER.tag)) { const t = tagText(c.node, key.slice(PLACEHOLDER.tag.length).trim()); return clean(t ?? dflt ?? '', true); }
    if (key.startsWith(PLACEHOLDER.parentTag)) { const t = tagText(p, key.slice(PLACEHOLDER.parentTag.length).trim()); return clean(t ?? dflt ?? '', true); }
    switch (key) {
      case PLACEHOLDER.text: return clean(c.node.text, true);
      case PLACEHOLDER.fullText: return clean(c.node.text, false);
      case PLACEHOLDER.number: return idOf(c.node);
      case PLACEHOLDER.id: return c.node.id;
      case PLACEHOLDER.parentNumber: return p ? idOf(p) : (dflt ?? '');
      case PLACEHOLDER.parentText: return p ? clean(p.text, true) : (dflt ?? '');
      case PLACEHOLDER.depth: return String(c.depth);
      case PLACEHOLDER.position: return String(c.index);
      case PLACEHOLDER.childCount: return String((c.node.children || []).length);
      case PLACEHOLDER.note: return clean(c.node.note || dflt || '', true);
      default: throw new Error(localized('Unknown placeholder {{{value1}}}. Use text, full text, number, parent.number, parent.text, depth, position, child count, ID, note, or tag:Name.', { value1: (name) }));
    }
  };
  const test = (arg, x) => {
    const a = canonicalWord(TEMPLATE_CONDITION, TEMPLATE_CONDITION_ENGLISH, arg);
    if (a === TEMPLATE_CONDITION.hasChildren) return (x.children || []).length > 0;
    if (a === TEMPLATE_CONDITION.noChildren) return !(x.children || []).length;
    let m;
    if ((m = /^(.+?)\s*(!=|=)\s*(.*)$/.exec(a))) {
      const v = tagText(x, m[1].trim()), list = m[3].split(/[,、]/).map((s) => s.trim()).filter(Boolean);
      const hit = v !== undefined && list.includes(v);
      return m[2] === '=' ? hit : !hit;
    }
    if (a.startsWith('!')) return tagText(x, a.slice(1).trim()) === undefined;
    return tagText(x, a) !== undefined;
  };
  const out = (body, c) => {
    let s = '';
    for (const p of body) {
      if (p.text !== undefined) s += p.text;
      else if (p.v !== undefined) s += value(p.v, c);
      else if (p.name === TEMPLATE_BLOCK.if) { if (test(p.arg, c.node)) s += out(p.body, c); }
      else if (p.name === TEMPLATE_BLOCK.children) {
        (c.node.children || []).forEach((k, i) => { if (++visits <= MAX) s += out(p.body, { node: k, parent: c.node, depth: c.depth + 1, index: i + 1 }); });
      } else if (p.name === TEMPLATE_BLOCK.descendants) {
        const m = DEPTH_ARGUMENT.exec(p.arg), maxD = m ? Number(m[1]) : Math.max(1, Number(cfg.depth) || 2);
        const rec = (x, d) => (x.children || []).forEach((k, i) => {
          if (++visits > MAX) return;
          s += out(p.body, { node: k, parent: x, depth: c.depth + d, index: i + 1 });
          if (d < maxD) rec(k, d + 1);
        });
        rec(c.node, 1);
      }
    }
    return s;
  };
  return out(tree.body, { node: n0, parent: null, depth: 0, index: 1 });
}
/** Template for a node: its EMBED_TAG.template, or that of the node named there (name or ID) if it is a single line. */
function templateOf(n, doc) {
  const v = attrsOf(n)[TPL];
  if (typeof v !== 'string' || !v.trim()) return { msg: localized('Set Diagram/Template to a template or the name of a node that contains one') };
  if (v.includes('\n') || v.includes('{{')) return { text: v };
  const name = v.trim();
  let hit = null;
  if (doc?.root) walk(doc.root, (x) => {
    if (hit !== null || x === n) return;
    if (x.id === name || String(x.text).trim() === name) { const t = attrsOf(x)[TPL]; if (typeof t === 'string' && (t.includes('\n') || t.includes('{{'))) hit = t; }
  });
  return hit !== null ? { text: hit } : { msg: localized('Template node “{value1}” was not found. Put the template in that node’s Diagram/Template tag.', { value1: (name) }) };
}

/** Build the diagram source. Returns { ok: true, text } or { ok: false, msg }. cfg: settings of the map. */
function sourceOf(n, cfg, doc) {
  const a = attrsOf(n), kind = String(a[KIND] ?? '');
  const L = Math.max(8, Math.min(200, Number(cfg.labelLen) || 40)), MAX = Math.max(5, Math.min(500, Number(cfg.maxNodes) || 80));
  const label = (t) => oneLine(String(t ?? ''), L);
  const esc = (t) => label(t).replace(/"/g, '#quot;').replace(/[<>]/g, ' ');
  const plain = (t) => label(t).replace(/[:#;"]/g, ' ').trim() || localized('(untitled)');
  const depthOf = () => Math.max(1, Math.min(8, Number(a[DEPTH]) || Number(cfg.depth) || 2));
  const dates = (x) => { const t = x.meta?.attrs || {}; return { s: t[cfg.dateStart], e: t[cfg.dateEnd], due: t[cfg.dateDue] }; };

  if (kind === 'mermaid') {
    let t = (typeof a[SRC] === 'string' && a[SRC].trim() ? a[SRC] : String(n.note || '')).trim(); // EMBED_TAG.source, or the note as before
    const m = /```(?:mermaid)?\s*\n([\s\S]*?)```/.exec(t);
    if (m) t = m[1].trim();
    return t ? { ok: true, text: t } : { ok: false, msg: localized('Enter Mermaid source in Diagram/Source, for example flowchart TD; A-->B') };
  }
  if (kind === DIAGRAM.template) {
    const t = templateOf(n, doc);
    if (t.text === undefined) return { ok: false, msg: t.msg };
    try { const text = runTemplate(parseTemplate(t.text), n, cfg).trim(); return text ? { ok: true, text } : { ok: false, msg: localized('The template generated empty source') }; }
    catch (err) { return { ok: false, msg: localized('Template syntax: ') + err.message }; }
  }
  if (kind === DIAGRAM.flowchart) {
    const maxD = depthOf(), body = [], ids = new Map(), perDepth = [], classes = new Map();
    let count = 0, more = 0;
    const id = (x) => { if (!ids.has(x.id)) ids.set(x.id, 'n' + ids.size); return ids.get(x.id); };
    const cls = (x) => {
      const v = x.meta?.attrs?.[cfg.colorTag], c = colorOf(cfg, v);
      if (!c) return '';
      if (!classes.has(c)) classes.set(c, 'c' + classes.size);
      return ':::' + classes.get(c);
    };
    (function rec(x, d) {
      count++;
      perDepth[d] = (perDepth[d] || 0) + 1;
      body.push(`  ${id(x)}["${esc(x.text)}"]` + cls(x));
      if (d >= maxD) return;
      for (const c of x.children || []) {
        if (count >= MAX) { more++; continue; }
        rec(c, d + 1);
        body.push(`  ${id(x)} --> ${id(c)}`);
      }
    })(n, 0);
    if (more) body.push(localized('  more["… {value1} more"]', { value1: (more) }));
    const dir = a[DIR] === DIRECTION.right ? 'LR' : a[DIR] === DIRECTION.down ? 'TD' : Math.max(...perDepth) > WIDE ? 'LR' : 'TD';
    const defs = [...classes].map(([c, k]) => `  classDef ${k} fill:${c}2e,stroke:${c},stroke-width:1.5px`);
    return { ok: true, text: [`flowchart ${dir}`, ...body, ...defs].join('\n') };
  }
  if (kind === DIAGRAM.mindmap) {
    const maxD = depthOf(), lines = ['mindmap'];
    let count = 0, k = 0, more = 0;
    const txt = (t) => label(t).replace(/[[\](){}<>"`]/g, ' ').trim() || localized('(untitled)');
    (function rec(x, d) {
      count++;
      lines.push('  '.repeat(d + 1) + (d === 0 ? `root((${txt(x.text)}))` : `m${k++}[${txt(x.text)}]`));
      if (d >= maxD) return;
      for (const c of x.children || []) { if (count >= MAX) { more++; continue; } rec(c, d + 1); }
    })(n, 0);
    if (more) lines.push(localized('    m{value1}[… {value2} more]', { value1: (k++), value2: (more) }));
    return { ok: true, text: lines.join('\n') };
  }
  if (kind === DIAGRAM.pie) {
    const key = String(a[TAG] || cfg.pieTag || PROGRESS_TAG), counts = new Map();
    for (const c of n.children || []) walk(c, (x) => { for (const v of facetValues(x.meta?.attrs?.[key])) if (v !== FACET_NONE) counts.set(v, (counts.get(v) || 0) + 1); });
    if (!counts.size) return { ok: false, msg: localized('No descendants have tag “{value1}”. Choose a tag with Diagram/Tag to count or set the default pie-chart tag in settings.', { value1: tagPath(key) }) };
    return { ok: true, text: [`pie title ${plain(n.text)} (${plain(tagPath(key))})`, ...[...counts].sort((x, y) => y[1] - x[1]).map(([v, c]) => `  "${esc(v)}" : ${c}`)].join('\n') };
  }
  if (kind === DIAGRAM.gantt) {
    const lines = ['gantt', '  dateFormat YYYY-MM-DD', `  title ${plain(n.text)}`];
    let tasks = 0, k = 0;
    const task = (x) => {
      const { s, e, due } = dates(x);
      if (isDate(s) && isDate(e)) { tasks++; return `  ${plain(x.text)} :t${k++}, ${s.trim()}, ${e.trim()}`; }
      if (isDate(s) && !e) { tasks++; return `  ${plain(x.text)} :t${k++}, ${s.trim()}, 1d`; }
      if (isDate(due)) { tasks++; return `  ${plain(x.text)} :milestone, t${k++}, ${due.trim()}, 0d`; }
      return null;
    };
    for (const c of n.children || []) {
      const rows = [];
      walk(c, (x) => { const r = task(x); if (r) rows.push(r); });
      if (rows.length) lines.push(`  section ${plain(c.text)}`, ...rows);
    }
    return tasks ? { ok: true, text: lines.join('\n') } : { ok: false, msg: localized('Set date tags “{value1}”, “{value2}”, or “{value3}” on descendants, for example 2026-12-01.', { value1: tagPath(cfg.dateStart), value2: tagPath(cfg.dateEnd), value3: tagPath(cfg.dateDue) }) };
  }
  if (kind === DIAGRAM.timeline) {
    const byDate = new Map();
    // Item text: Mermaid timelines wrap only at spaces, so add <br> after a fixed number of characters for Japanese
    const WRAP = 12, CUT = Math.min(L, 36);
    const wrapped = (t) => { const s0 = plain(t), s1 = s0.length > CUT ? s0.slice(0, CUT - 1) + '…' : s0; const parts = []; for (let i = 0; i < s1.length; i += WRAP) parts.push(s1.slice(i, i + WRAP)); return parts.join('<br>'); };
    for (const c of n.children || []) walk(c, (x) => { const { s, due } = dates(x); const d = isDate(due) ? due.trim() : isDate(s) ? s.trim() : null; if (d) byDate.set(d, [...(byDate.get(d) || []), wrapped(x.text)]); });
    if (!byDate.size) return { ok: false, msg: localized('Set date tag “{value1}” or “{value2}” on descendants, for example 2026-12-01.', { value1: tagPath(cfg.dateDue), value2: tagPath(cfg.dateStart) }) };
    return { ok: true, text: ['timeline', `  title ${plain(n.text)}`, ...[...byDate].sort((x, y) => x[0].localeCompare(y[0])).map(([d, list]) => `  ${d} : ${list.join(' : ')}`)].join('\n') };
  }
  return { ok: false, msg: localized('Choose one of these values for Diagram/Type: {value1}', { value1: (KINDS.map((k) => systemValue(KIND, k)).join(' / ')) }) };
}

let seq = 0;
/** Draw with Mermaid. Returns { svg (text), w0, h0 (original size) }. */
async function draw(text, dark) {
  const mm = await loadMermaid();
  mm.initialize({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, theme: dark ? 'dark' : 'default' });
  const { svg } = await mm.render('mmd-' + Date.now().toString(36) + '-' + (++seq), text);
  const tmp = document.createElement('div');
  tmp.innerHTML = svg;
  const vb = tmp.querySelector('svg')?.viewBox?.baseVal;
  return { svg, w0: vb?.width || 300, h0: vb?.height || 150 };
}
/** Create an element with the diagram in a shadow DOM at width w. */
function figure(h, svg, w0, h0, w, attrs = {}) {
  const wrap = h('div', attrs);
  const shadow = wrap.attachShadow({ mode: 'open' });
  // Mermaid sizes the labels in the ordinary text style. The bold text of main branches would pass into the shadow DOM
  // and cut off the ends of the labels
  shadow.innerHTML = '<style>:host { font-weight: 400; letter-spacing: normal; }</style>' + svg;
  const el = shadow.querySelector('svg');
  if (el) { el.setAttribute('width', String(Math.round(w))); el.setAttribute('height', String(Math.round(h0 * (w / w0)))); el.style.maxWidth = 'none'; el.style.display = 'block'; }
  return wrap;
}

/**
 * Large view of a diagram. Works like the map: the wheel zooms at the mouse, dragging moves, and double-click fits
 * the whole diagram.
 * The buttons (－ ＋ 100% and fit) do the same. Esc closes it.
 */
function openViewer(h, title, d) {
  let z = 1, x = 0, y = 0;
  const stage = h('div', { class: 'mmd-view-stage' }, figure(h, d.svg, d.w0, d.h0, d.w0)); // Draw at the original size and scale only visually
  const area = h('div', { class: 'mmd-view-area', title: localized('Scroll to zoom, drag to pan, or double-click to fit') }, stage);
  const label = h('span', { class: 'muted small mmd-view-zoom' });
  // Limits: at least M px of the diagram stay visible, as in the map
  const M = 60;
  const range = () => {
    const W = area.clientWidth, H = area.clientHeight, cw = d.w0 * z, ch = d.h0 * z;
    const xa = W - cw - M, xb = M, ya = H - ch - M, yb = M;
    return { W, H, x0: Math.min(xa, xb, (W - cw) / 2), x1: Math.max(xa, xb, (W - cw) / 2), y0: Math.min(ya, yb, (H - ch) / 2), y1: Math.max(ya, yb, (H - ch) / 2) };
  };
  const clamp = () => { const r = range(); x = Math.max(r.x0, Math.min(r.x1, x)); y = Math.max(r.y0, Math.min(r.y1, y)); };
  // ---------- Custom scrollbars like those of the map, on four sides (wheel, drag the thumb, or click the track)
  // ----------
  const bars = [['v', 'left'], ['v', 'right'], ['h', 'top'], ['h', 'bottom']].map(([axis, side]) => {
    const thumb = h('div', { class: 'thumb' });
    const lane = h('div', { class: `mscroll ${axis} ${side}`, title: axis === 'v' ? localized('Scroll or drag vertically') : localized('Scroll or drag horizontally') }, thumb);
    lane.addEventListener('wheel', (e) => {
      e.preventDefault(); e.stopPropagation();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? (axis === 'v' ? area.clientHeight : area.clientWidth) : 1;
      const dd = (axis === 'v' ? (e.deltaY || e.deltaX) : (e.deltaX || e.deltaY)) * unit;
      if (axis === 'v') y -= dd; else x -= dd;
      apply();
    }, { passive: false });
    lane.addEventListener('pointerdown', (e) => {
      e.stopPropagation(); e.preventDefault();
      if (e.button !== 0) return;
      const vert = axis === 'v', info = lane.info;
      if (!info || !info.span || info.len <= info.size) return;
      const p = (ev) => (vert ? ev.clientY : ev.clientX);
      const lr = lane.getBoundingClientRect(), tr = thumb.getBoundingClientRect(), start = vert ? lr.top : lr.left;
      const grab = e.target === thumb ? p(e) - (vert ? tr.top : tr.left) : info.size / 2;
      const set = (ev) => {
        const off = Math.max(0, Math.min(info.len - info.size, p(ev) - start - grab));
        const val = info.hi - (off / (info.len - info.size)) * info.span;
        if (vert) y = val; else x = val;
        apply();
      };
      if (e.target !== thumb) set(e);
      lane.setPointerCapture(e.pointerId); lane.classList.add('dragging');
      const up = () => { lane.removeEventListener('pointermove', set); lane.removeEventListener('pointerup', up); lane.removeEventListener('pointercancel', up); lane.classList.remove('dragging'); };
      lane.addEventListener('pointermove', set); lane.addEventListener('pointerup', up); lane.addEventListener('pointercancel', up);
    });
    lane.addEventListener('dblclick', (e) => e.stopPropagation());
    area.append(lane);
    return { axis, lane, thumb };
  });
  const updateBars = () => {
    const r = range();
    for (const { axis, lane, thumb } of bars) {
      const vert = axis === 'v', len = vert ? lane.clientHeight : lane.clientWidth;
      const view = vert ? r.H : r.W, lo = vert ? r.y0 : r.x0, hi = vert ? r.y1 : r.x1, cur = vert ? y : x;
      const span = Math.max(0, hi - lo);
      const size = Math.min(len, Math.max(24, len * view / (view + span)));
      const off = (span ? Math.max(0, Math.min(1, (hi - cur) / span)) : 0) * (len - size);
      if (vert) { thumb.style.top = off + 'px'; thumb.style.height = size + 'px'; } else { thumb.style.left = off + 'px'; thumb.style.width = size + 'px'; }
      lane.info = { len, size, span, hi };
    }
  };
  const apply = () => { clamp(); stage.style.transform = `translate(${x}px, ${y}px) scale(${z})`; label.textContent = Math.round(z * 100) + '%'; updateBars(); };
  const zoomAt = (nz, cx, cy) => { nz = Math.max(0.05, Math.min(10, nz)); x = cx - ((cx - x) / z) * nz; y = cy - ((cy - y) / z) * nz; z = nz; apply(); };
  const center = () => ({ cx: area.clientWidth / 2, cy: area.clientHeight / 2 });
  const fit = () => {
    const W = area.clientWidth, H = area.clientHeight;
    z = Math.min((W - 40) / d.w0, (H - 40) / d.h0) || 1;
    x = (W - d.w0 * z) / 2; y = (H - d.h0 * z) / 2; apply();
  };
  const actual = () => { const { cx, cy } = center(); x = cx - d.w0 / 2; y = cy - d.h0 / 2; z = 1; apply(); };
  area.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = area.getBoundingClientRect();
    zoomAt(z * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  area.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.button !== 1) return;
    e.preventDefault();
    const sx = e.clientX - x, sy = e.clientY - y;
    area.setPointerCapture(e.pointerId); area.classList.add('dragging');
    const move = (m) => { x = m.clientX - sx; y = m.clientY - sy; apply(); };
    const up = () => { area.removeEventListener('pointermove', move); area.removeEventListener('pointerup', up); area.removeEventListener('pointercancel', up); area.classList.remove('dragging'); };
    area.addEventListener('pointermove', move); area.addEventListener('pointerup', up); area.addEventListener('pointercancel', up);
  });
  area.addEventListener('dblclick', (e) => { e.preventDefault(); fit(); });
  const ro = new ResizeObserver(() => apply());
  const dlg = openDialog({ title: localized('Diagram: ') + oneLine(title, 40), cls: 'mmd-view-modal', closeOnAway: true, // View only, so a click outside closes it
    head: h('span', { class: 'btns mmd-view-btns' },
      h('button', { title: localized('Zoom out (or scroll)'), onclick: () => { const { cx, cy } = center(); zoomAt(z / 1.25, cx, cy); } }, '－'), label,
      h('button', { title: localized('Zoom in (or scroll)'), onclick: () => { const { cx, cy } = center(); zoomAt(z * 1.25, cx, cy); } }, '＋'),
      h('button', { title: localized('Actual size (100%)'), onclick: actual }, '100%'),
      h('button', { title: localized('Fit the entire diagram (or double-click)'), onclick: fit }, localized('Fit'))),
    content: area, onClose: () => ro.disconnect() });
  if (!dlg) return;
  ro.observe(area);
  requestAnimationFrame(fit); // Fit the whole diagram at first
}

// ---------- Explain what a diagram uses: right panel section, caption, and table in the settings ----------
/** Description of each kind of diagram. */
const KIND_INFO = {
  'mermaid': { desc: localized('Enter Mermaid source in Diagram/Source to draw sequence, state, entity-relationship, and other diagrams.') },
  [DIAGRAM.template]: { desc: localized('Put placeholders for node names and tag values in Diagram/Template. Reuse the same template on other nodes.') },
  [DIAGRAM.flowchart]: { desc: localized('Draw a flowchart from this node and its descendants. Set scope with Diagram/Depth, direction with Diagram/Direction, and colors with a tag.') },
  [DIAGRAM.mindmap]: { desc: localized('Draw a mind map branching from this node. Use Diagram/Depth to set the number of descendant levels.') },
  [DIAGRAM.pie]: { desc: localized('Count descendants by tag value and show a pie chart. Choose the tag with Diagram/Tag to count.') },
  [DIAGRAM.gantt]: { desc: localized('Draw bars from start and end dates on descendants. Due dates without a range appear as ◆ milestones.') },
  [DIAGRAM.timeline]: { desc: localized('Sort descendants by due or start date to see events in chronological order.') },
};
const kindDescription = (kind) => KIND_INFO[kind]?.desc ? KIND_INFO[kind].desc : '';

/** What each kind uses for what [role, source, how to change it]. */
function mappingRows(kind, cfg) {
  const d = localized('Diagram/Depth (default: {value1} levels)', { value1: (cfg.depth) });
  switch (kind) {
    case 'mermaid': return [[localized('Diagram source'), localized('Diagram/Source tag (long text)'), localized('Edit on this node')]];
    case DIAGRAM.template: return [[localized('Template'), localized('Diagram/Template tag (long text, or a template node name)'), localized('Edit on this node')], [localized('Inserted values'), localized('Placeholders in the template, such as {{text}} or {{tag:Owner}}'), localized('Set in the template')]];
    case DIAGRAM.flowchart: return [[localized('Included nodes'), localized('This node and descendants ({value1}, maximum {value2})', { value1: (d), value2: (cfg.maxNodes) }), localized('Diagram/Depth tag or settings')], [localized('Direction'), localized('Diagram/Direction (right for horizontal, down for vertical, or blank for automatic)'), localized('Diagram/Direction tag')], [localized('Color'), localized('Values of “{value1}” (colors set in settings)', { value1: tagPath(cfg.colorTag) }), localized('Color settings')], [localized('Label'), localized('Node text (up to {value1} characters)', { value1: (cfg.labelLen) }), localized('Settings')]];
    case DIAGRAM.mindmap: return [[localized('Included nodes'), localized('This node and descendants ({value1}, maximum {value2})', { value1: (d), value2: (cfg.maxNodes) }), localized('Diagram/Depth tag or settings')], [localized('Label'), localized('Node text (up to {value1} characters)', { value1: (cfg.labelLen) }), localized('Settings')]];
    case DIAGRAM.pie: return [[localized('Tag to count'), localized('Tag named in Diagram/Tag to count (default: “{value1}”)', { value1: tagPath(cfg.pieTag) }), localized('Diagram/Tag to count tag or settings')], [localized('Scope'), localized('All descendants'), '—']];
    case DIAGRAM.gantt: return [[localized('Duration'), localized('Descendant tags “{value1}” to “{value2}” (YYYY-MM-DD)', { value1: tagPath(cfg.dateStart), value2: tagPath(cfg.dateEnd) }), localized('Date tag settings')], [localized('Start only'), localized('One day when only “{value1}” is set', { value1: tagPath(cfg.dateStart) }), '—'], [localized('Milestone (◆)'), localized('Nodes with only “{value1}”', { value1: tagPath(cfg.dateDue) }), localized('Date tag settings')], [localized('Sections'), localized('By child'), '—']];
    case DIAGRAM.timeline: return [[localized('Date'), localized('Descendant tag “{value1}” (fallback: “{value2}”)', { value1: tagPath(cfg.dateDue), value2: tagPath(cfg.dateStart) }), localized('Date tag settings')], [localized('Order'), localized('Chronological, grouped by date'), '—']];
    default: return [];
  }
}
/**
 * Amount of data behind the diagram of a node, for the right panel and caption { text: short text, rows: [[name,
 * value]…] }.
 */
function statsOf(n, cfg, doc) {
  const a = attrsOf(n), kind = String(a[KIND] ?? '');
  const desc = []; (n.children || []).forEach((c) => walk(c, (x) => { desc.push(x); }));
  const maxD = Math.max(1, Math.min(8, Number(a[DEPTH]) || Number(cfg.depth) || 2));
  const within = () => { let c = 0; (function rec(x, d) { c++; if (d < maxD) (x.children || []).forEach((k) => rec(k, d + 1)); })(n, 0); return Math.min(c, Number(cfg.maxNodes) || 80); };
  const dt = (x, k) => isDate(x.meta?.attrs?.[k]);
  switch (kind) {
    case 'mermaid': { const t = typeof a[SRC] === 'string' && a[SRC].trim() ? a[SRC] : String(n.note || ''); const lines = t.trim() ? t.trim().split('\n').length : 0; return { text: lines ? localized('Source lines: {value1}', { value1: (lines) }) : localized('No source yet'), rows: [[localized('Diagram source'), lines ? localized('{value1} lines{value2}', { value1: (lines), value2: (typeof a[SRC] === 'string' && a[SRC].trim() ? '' : localized(' (from the note; move to Diagram/Source)')) }) : localized('None yet')]] }; }
    case DIAGRAM.template: { const v = a[TPL], own = typeof v === 'string' && (v.includes('\n') || v.includes('{{')); const from = !v ? localized('None yet') : own ? localized('this node') : localized('node “{value1}”', { value1: (String(v).trim()) }); return { text: localized('Template: {value1}', { value1: (from) }), rows: [[localized('Template location'), from]] }; }
    case DIAGRAM.flowchart: case DIAGRAM.mindmap: { const cnt = within(), colored = kind === DIAGRAM.flowchart ? desc.filter((x) => colorOf(cfg, x.meta?.attrs?.[cfg.colorTag])).length : 0; return { text: localized('{value1} nodes (up to {value2} levels)', { value1: (cnt), value2: (maxD) }), rows: [[localized('Included nodes'), localized('{value1} (up to {value2} levels)', { value1: (cnt), value2: (maxD) })], ...(kind === DIAGRAM.flowchart ? [[localized('Colored nodes'), localized('{value1} (“{value2}”)', { value1: (colored), value2: tagPath(cfg.colorTag) })]] : [])] }; }
    case DIAGRAM.pie: { const key = String(a[TAG] || cfg.pieTag), counts = new Map(); for (const x of desc) for (const v of facetValues(x.meta?.attrs?.[key])) if (v !== FACET_NONE) counts.set(v, (counts.get(v) || 0) + 1); const tot = [...counts.values()].reduce((p, q) => p + q, 0); return { text: localized('“{value1}”: {value2} values, {value3} nodes', { value1: tagPath(key), value2: (counts.size), value3: (tot) }), rows: [[localized('Tag to count'), localized('“{value}”', { value: tagPath(key) })], [localized('Value'), counts.size ? [...counts].map(([v, c]) => `${v} ${c}`).join(S.locale === 'ja' ? '・' : ', ') : localized('None')]] }; }
    case DIAGRAM.gantt: { const per = desc.filter((x) => dt(x, cfg.dateStart) && dt(x, cfg.dateEnd)).length, st = desc.filter((x) => dt(x, cfg.dateStart) && !x.meta?.attrs?.[cfg.dateEnd]).length, ms = desc.filter((x) => !dt(x, cfg.dateStart) && dt(x, cfg.dateDue)).length; const secs = (n.children || []).filter((c) => { let hit = false; walk(c, (x) => { if (dt(x, cfg.dateStart) || dt(x, cfg.dateDue)) hit = true; }); return hit; }).length; return { text: localized('Ranges: {value1} · Start only: {value2} · Milestones: {value3} · Sections: {value4}', { value1: (per), value2: (st), value3: (ms), value4: (secs) }), rows: [[localized('Duration (start to end)'), localized('Count: {value1}', { value1: (per) })], [localized('Start only'), localized('Count: {value1}', { value1: (st) })], [localized('Milestone (◆)'), localized('Count: {value1}', { value1: (ms) })], [localized('Sections (child nodes)'), `${secs} / ${(n.children || []).length}`], [localized('No date'), localized('{value1} (omitted from diagram)', { value1: (desc.length - per - st - ms) })]] }; }
    case DIAGRAM.timeline: { const xs = desc.filter((x) => dt(x, cfg.dateDue) || dt(x, cfg.dateStart)); const days = new Set(xs.map((x) => (dt(x, cfg.dateDue) ? x.meta.attrs[cfg.dateDue] : x.meta.attrs[cfg.dateStart]).trim())); return { text: localized('{value1} nodes across {value2} dates', { value1: (xs.length), value2: (days.size) }), rows: [[localized('Dated nodes'), localized('{value1} nodes ({value2} dates)', { value1: (xs.length), value2: (days.size) })], [localized('No date'), localized('{value1} (omitted from diagram)', { value1: (desc.length - xs.length) })]] }; }
    default: return { text: '', rows: [] };
  }
}
/** One-line caption below a diagram. */
function captionOf(n, cfg, doc) {
  const kind = String(attrsOf(n)[KIND] ?? '');
  const from = { 'mermaid': localized('the Diagram/Source tag'), [DIAGRAM.template]: localized('the Diagram/Template tag'), [DIAGRAM.flowchart]: localized('descendants, colored by “{value1}”', { value1: tagPath(cfg.colorTag) }), [DIAGRAM.mindmap]: localized('descendants'), [DIAGRAM.pie]: localized('descendant tag “{value1}”', { value1: (String(attrsOf(n)[TAG] || cfg.pieTag)) }), [DIAGRAM.gantt]: localized('descendant tags “{value1}”, “{value2}”, and “{value3}”', { value1: tagPath(cfg.dateStart), value2: tagPath(cfg.dateEnd), value3: tagPath(cfg.dateDue) }), [DIAGRAM.timeline]: localized('descendant tags “{value1}” and “{value2}”', { value1: tagPath(cfg.dateDue), value2: tagPath(cfg.dateStart) }) }[kind];
  if (!from) return '';
  return localized('{value1} from {value2} · {value3}', { value1: kindLabel(kind), value2: (from), value3: (statsOf(n, cfg, doc).text) });
}

/** Diagram section in the right panel. */
function inspectorSection(api, n, el, cfg) {
  const { h, act } = api;
  const a = attrsOf(n), kind = a[KIND] === undefined ? '' : String(a[KIND]);
  const raw = n.meta?.attrs || {};
  const withLegacyOff = (attrs) => { for (const k of Object.keys(attrs)) if (LEGACY[k] && raw[LEGACY[k]] !== undefined) attrs[LEGACY[k]] = null; return attrs; };
  const setAttr = (k, v) => act('set_meta', { id: n.id, attrs: withLegacyOff({ [k]: v }) });
  const kindSel = h('select', { title: localized('Diagram type (Diagram/Type tag)'), onchange: (e) => setAttr(KIND, e.target.value || null) },
    h('option', { value: '', selected: !kind }, kind ? localized('— Remove diagram') : localized('— No diagram')),
    KINDS.map((k) => h('option', { value: k, selected: k === kind, title: kindDescription(k) }, kindLabel(k))));
  if (!kind) {
    el.append(h('div', { class: 'mmd-insp' }, h('div', { class: 'mmd-insp-row' }, h('span', { class: 'muted' }, localized('Add a diagram to this node:')), kindSel),
      h('p', { class: 'muted small' }, localized('Choose a type to show a diagram inside this node. The required tags appear here.'))));
    return;
  }
  const st = statsOf(n, cfg, api.S.doc), src = sourceOf(n, cfg, api.S.doc);
  const editText = (k, title) => openLongTextEditor({ title, value: typeof a[k] === 'string' ? a[k] : '', onSave: (t) => setAttr(k, t || null) });
  const rows = mappingRows(kind, cfg);
  // Button for the settings that apply to the whole map: date tag names, color tag and colors, label length, and
  // others
  const setBtn = (label) => h('button', { class: 'mini add mmd-set-btn', title: localized('Set diagram tags, colors, label lengths, and limits for this map'), onclick: () => api.openSettings() }, label);
  el.append(h('div', { class: 'mmd-insp' },
    h('div', { class: 'mmd-insp-row' }, h('b', {}, localized('Type')), kindSel),
    h('p', { class: 'muted small' }, kindDescription(kind)),
    h('div', { class: 'mmd-insp-sub mmd-insp-head' }, h('span', {}, localized('Inputs')), setBtn(localized('⚙ Configure…'))),
    h('table', { class: 'mmd-map' }, h('tbody', {}, rows.map(([r, u, how]) => h('tr', {}, h('th', {}, r), h('td', {}, u, how && how !== '—' ? h('div', { class: 'muted small' }, localized('Change with: ') + how) : null))))),
    h('div', { class: 'mmd-insp-sub' }, localized('For this node')),
    h('table', { class: 'mmd-map' }, h('tbody', {}, st.rows.map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, v))))),
    !src.ok ? h('p', { class: 'mmd-msg' }, src.msg) : null,
    // Adjustments for each kind
    kind === 'mermaid' ? h('div', { class: 'btns' }, h('button', { class: 'mini', onclick: () => editText(SRC, localized('Diagram source (Diagram/Source)')) }, localized('Edit diagram source…'))) : null,
    kind === DIAGRAM.template ? h('div', { class: 'btns' }, h('button', { class: 'mini', onclick: () => editText(TPL, localized('Template (Diagram/Template)')) }, localized('Edit template…')),
      h('details', { class: 'mmd-help' }, h('summary', {}, localized('Template syntax')), h('pre', {}, templateHelp()))) : null,
    [DIAGRAM.flowchart, DIAGRAM.mindmap].includes(kind) ? h('div', { class: 'mmd-insp-row' }, h('span', {}, localized('Depth')),
      h('input', { type: 'number', min: 1, max: 8, value: a[DEPTH] ?? '', placeholder: String(cfg.depth), title: localized('Descendant levels to include. Leave blank for the default.'), onchange: (e) => setAttr(DEPTH, e.target.value ? Number(e.target.value) : null) })) : null,
    kind === DIAGRAM.flowchart ? h('div', { class: 'mmd-insp-row' }, h('span', {}, localized('Direction')),
      h('select', { onchange: (e) => setAttr(DIR, e.target.value || null) }, [['', localized('Automatic (horizontal for many branches)')], [DIRECTION.right, localized('Horizontal (left to right)')], [DIRECTION.down, localized('Vertical (top to bottom)')]].map(([v, l]) => h('option', { value: v, selected: String(a[DIR] ?? '') === v }, l)))) : null,
    kind === DIAGRAM.pie ? h('div', { class: 'mmd-insp-row' }, h('span', {}, localized('Tag to count')),
      h('select', { onchange: (e) => setAttr(TAG, e.target.value || null) }, h('option', { value: '' }, localized(' (default: {value1})', { value1: tagPath(cfg.pieTag) })), allAttrKeys().map(([k]) => h('option', { value: k, selected: k === a[TAG] }, tagPath(k))))) : null,
    h('div', { class: 'mmd-insp-row' }, h('span', {}, localized('Width')),
      h('input', { type: 'number', min: 80, max: 2000, value: a[WIDTH] ?? '', placeholder: localized('Automatic'), title: localized('Diagram width in pixels. You can also drag the lower-right corner.'), onchange: (e) => setAttr(WIDTH, e.target.value ? Number(e.target.value) : null) }),
      a[WIDTH] ? h('button', { class: 'mini', onclick: () => setAttr(WIDTH, null) }, localized('Reset width')) : null),
    src.ok ? h('details', { class: 'mmd-help' }, h('summary', {}, localized('View generated Mermaid source')), h('pre', {}, src.text),
      kind !== 'mermaid' ? h('button', { class: 'mini', title: localized('Switch to the Mermaid source type and copy this text to Diagram/Source for editing. You can undo this change.'), onclick: () => act('set_meta', { id: n.id, attrs: withLegacyOff({ [KIND]: 'mermaid', [SRC]: src.text }) }) }, localized('Use as editable source')) : null) : null,
    h('div', { class: 'btns' }, setBtn(localized('⚙ Configure diagrams for this map…')))));
}
const templateHelp = () => localized('Placeholders  {{text}} {{full text}} {{number}} {{parent.number}} {{parent.text}}\n          {{depth}} {{position}} {{child count}} {{ID}} {{note}}\n          {{tag:Owner}}  {{tag:Owner|none}} (fallback)\nLoops  {{#children}}…{{/children}}\n          {{#descendants depth=2}}…{{/descendants}}\nConditions  {{#if Progress=Done,Closed}}…{{/if}}\n          {{#if Progress!=Done}} {{#if Due}} {{#if !Due}}\n          {{#if has children}} {{#if no children}}\nExample:\nflowchart LR\n  {{number}}(("{{text}}"))\n{{#descendants depth=2}}\n  {{parent.number}} --> {{number}}["{{text}}"]\n{{/descendants}}');

/** Values used for a tag in the map, for choosing colors in the settings. */
function valuesOfTag(doc, key) {
  const vals = new Set();
  if (doc?.root) walk(doc.root, (x) => { for (const v of facetValues(x.meta?.attrs?.[key])) if (v !== FACET_NONE) vals.add(v); });
  return [...vals];
}

/** Settings window, opened from the plugins of this map on the Display tab. */
function settingsUI(api, { settings, save, close, trackDraft }) {
  const { h, S } = api;
  const base = defaults(), cur = { ...base, ...settings, colors: { ...(settings.colors || {}) } };
  const snapshot = () => JSON.stringify({ ...cur, colors: Object.entries(cur.colors).sort(([a], [b]) => a.localeCompare(b)) });
  const initial = snapshot();
  trackDraft?.(() => snapshot() !== initial);
  const trackInput = (input) => {
    const initialValue = input.value;
    return trackWindowDraft(input, () => input.value !== initialValue);
  };
  const num = (k, label, help, min, max) => h('label', { class: 'mmd-set-row' }, h('span', {}, label),
    trackInput(h('input', { type: 'number', min, max, value: cur[k], oninput: (e) => { cur[k] = Number(e.target.value) || DEFAULTS[k]; } })), h('span', { class: 'muted small' }, help));
  const txt = (k, label, help) => h('label', { class: 'mmd-set-row' }, h('span', {}, label),
    trackInput(h('input', { type: 'text', value: tagPath(cur[k]), list: 'mmd-tag-list', oninput: (e) => { cur[k] = enteredTag(e.target.value.trim()) || base[k]; if (k === 'colorTag') drawColors(); } })), h('span', { class: 'muted small' }, help));
  const colorBox = h('div', { class: 'mmd-set-colors' });
  const drawColors = () => {
    const vals = [...new Set([...valuesOfTag(S.doc, cur.colorTag), ...Object.keys(cur.colors)])];
    colorBox.replaceChildren(...(vals.length ? vals.map((v) => {
      const own = cur.colors[v], c = own || colorOf({ ...cur, colors: {} }, v);
      return h('div', { class: 'mmd-set-color' },
        h('input', { type: 'color', value: c || '#94a3b8', title: localized('Choose a color'), oninput: (e) => { cur.colors[v] = e.target.value; drawColors(); } }),
        h('span', { class: own ? '' : 'muted' }, v),
        h('span', { class: 'muted small' }, own ? localized(' (custom color)') : c ? localized(' (tag color or default)') : localized(' (no color)')),
        own ? h('button', { class: 'mini', title: localized('Remove custom color'), onclick: () => { delete cur.colors[v]; drawColors(); } }, '×') : null);
    }) : [h('p', { class: 'muted small' }, localized('This map has no values for tag “{value1}” yet.', { value1: tagPath(cur.colorTag) }))]));
  };
  drawColors();
  return h('div', { class: 'mmd-settings' },
    h('datalist', { id: 'mmd-tag-list' }, allAttrKeys().map(([k]) => h('option', { value: tagPath(k) }))),
    h('p', { class: 'muted small' }, localized('Set how this map builds Mermaid diagrams. Changes redraw diagrams immediately and can be undone. Choose a diagram type in the node’s Diagram/Type tag.')),
    h('details', { class: 'mmd-help', open: true }, h('summary', {}, localized('Inputs for each diagram type')),
      h('table', { class: 'mmd-map' }, h('tbody', {}, KINDS.map((k) => h('tr', {}, h('th', {}, kindLabel(k)), h('td', {}, h('div', { class: 'muted small' }, kindDescription(k)), mappingRows(k, cur).map(([r, u]) => h('div', {}, h('b', {}, r + '：'), u)))))))),
    h('label', { class: 'ds-check' }, h('input', { type: 'checkbox', checked: cur.caption !== false, onchange: (e) => { cur.caption = e.target.checked; } }), localized(' Show a caption with sources and counts')),
    h('div', { class: 'ds-title' }, localized('Flowchart colors')),
    txt('colorTag', localized('Color by tag'), localized('Color flowchart nodes by this tag’s values')),
    colorBox,
    h('div', { class: 'ds-title' }, localized('Size and limits')),
    num('labelLen', localized('Label length (characters)'), localized('Truncate longer labels'), 8, 200),
    num('maxNodes', localized('Maximum nodes'), localized('Number of nodes to include in flowcharts and mind maps'), 5, 500),
    num('depth', localized('Default depth (levels)'), localized('Used without the Diagram/Depth tag'), 1, 8),
    num('autoWidth', localized('Default width (px)'), localized('Maximum width without the Diagram/Width tag'), 200, 2000),
    h('div', { class: 'ds-title' }, localized('Tags for dates and counts')),
    txt('dateStart', localized('Start date tag'), localized('Gantt chart')),
    txt('dateEnd', localized('End date tag'), localized('Gantt chart')),
    txt('dateDue', localized('Due date tag'), localized('Gantt milestones (◆) and timelines')),
    txt('pieTag', localized('Default tag for pie charts'), localized('Used without the Diagram/Tag to count tag')),
    h('div', { class: 'btns' },
      h('button', { title: localized('Save default values for all settings'), onclick: async () => { await save(Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, null]))); close(); } }, localized('Restore defaults')),
      h('button', { onclick: close }, localized('Cancel')),
      confirmAction(h('button', { onclick: async () => { const patch = {}; for (const k of Object.keys(DEFAULTS)) patch[k] = JSON.stringify(cur[k]) === JSON.stringify(base[k]) ? null : cur[k]; await save(patch); close(); } }, localized('Save')))));
}

export default function (api) {
  const { h, select, S } = api;
  const dark = () => api.currentTheme() === 'dark';
  const cfg = () => ({ ...defaults(), ...api.settings() });
  /**
   * Width when none is set: the original width, up to the default in the settings. Large diagrams shrink to 80% at
   * most, up to 1400px.
   */
  const autoWidth = (w0) => { const A = Math.max(200, Number(cfg().autoWidth) || DEFAULTS.autoWidth); return w0 <= A ? w0 : Math.min(Math.max(A, w0 * 0.8), Math.max(A, AUTO_W_BIG)); };
  api.embed({
    id: 'diagram',
    resizable: true, // Dragging the lower-right corner changes the width (EMBED_TAG.width)
    match: (n) => attrsOf(n)[KIND] !== undefined,
    // Fingerprint: source, theme, and default width. The source changes with descendants and settings. The frame adds
    // the chosen width.
    key: (n) => { const c = cfg(), s = sourceOf(n, c, S.doc); return (dark() ? 'd|' : 'l|') + c.autoWidth + '|' + (c.caption !== false ? captionOf(n, c, S.doc) : '') + '|' + (s.ok ? s.text : '!' + s.msg); },
    size: (n, { width } = {}) => ({ w: width || 360, h: width ? Math.round(width * 0.55) : 200 }),
    render: async (n, box, { signal, width }) => {
      const c = cfg(), src = sourceOf(n, c, S.doc);
      if (!src.ok) { box.append(h('div', { class: 'mmd-msg' }, src.msg)); return; }
      const d = await draw(src.text, dark());
      if (signal.aborted) return;
      const w = width || autoWidth(d.w0);
      box.append(figure(h, d.svg, d.w0, d.h0, w, {
        class: 'mmd', title: localized('Click to enlarge the diagram. Drag its lower-right corner to resize.'),
        onclick: (e) => { e.stopPropagation(); if (!(S.ui.selection || []).includes(n.id)) select([n.id]); openViewer(h, n.text, d); },
      }));
      // Caption: source and count. The settings can hide it.
      if (c.caption !== false) { const cap = captionOf(n, c, S.doc); if (cap) box.append(h('div', { class: 'mmd-cap', title: localized('See the tags and detailed counts in the Diagram section of the right panel.') }, cap)); }
    },
  });
  // Plugin tags, listed in the tag window and suggested while typing. Date tag names follow the settings of the map.
  { const c = cfg();
    api.tagDef([
      { key: KIND, type: 'select', desc: localized('Show a Mermaid diagram within a node'), pickerGroup: localized('Mermaid diagrams') },
      { key: SRC, type: 'longtext', desc: localized('Mermaid source when Diagram/Type is mermaid') },
      { key: TPL, type: 'longtext', desc: localized('Template using map values when Diagram/Type is template') },
      { key: DEPTH, type: 'number', desc: localized('Descendant levels in flowcharts and mind maps (default: 2)') },
      { key: DIR, type: 'text', desc: localized('Flowchart direction (right for horizontal)') },
      { key: TAG, type: 'text', desc: localized('Tag to count in a pie chart') },
      { key: WIDTH, type: 'number', desc: localized('Diagram width in pixels. Drag the lower-right corner to resize.') },
      { key: c.dateStart, type: 'date', desc: localized('Start date for Gantt ranges') },
      { key: c.dateEnd, type: 'date', desc: localized('End date for Gantt ranges') },
      { key: c.dateDue, type: 'date', desc: localized('Due date for Gantt milestones (◆) and timelines') },
    ]); }
  // Display rules decide whether chips of diagram tags appear on nodes, as for other tags (rule T2 in
  // docs/UI_RULES.md).
  // Template and source are edited as long text, without changing the tag definitions.
  api.longText({ id: 'diagram-text', match: (k) => [TPL, SRC, LEGACY[TPL], LEGACY[SRC]].includes(k) });
  // Settings per map, opened from the plugin list on the Display tab
  api.settingsPanel({ render: (o) => settingsUI(api, o) });
  // Diagram section in the right panel: kind, tags and counts, adjustments, and generated source
  api.registerInspectorSection({ id: 'diagram', title: localized('Diagram (Mermaid)'), render: (node, el) => inspectorSection(api, node, el, cfg()) });
  // Choose the kind from a list (tag window, right panel, and table)
  api.valueChoices({ id: 'diagram-kind', match: (k) => k === KIND || k === LEGACY[KIND],
    options: () => KINDS.map((k) => ({ value: k, label: k === 'mermaid' ? localized('Mermaid (enter diagram source)') : kindLabel(k), title: kindDescription(k) })) });
}

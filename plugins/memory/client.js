// Memory layers (screen part)
// - Choices for the memory tag (MEMORY_TAG.state) and its registration as a tag of this extension
// - Chips of memory-type tags (such as MEMORY_TAG.originals; values = IDs of deep originals) are buttons that open the
// window of deep originals, which shows them as a tree of nodes that look like those on the map
// - 🧹 Tidy up in the toolbar and the Memory tab in the left panel (archive, candidates, organize knowledge, search the
// deep layer)
// - 💤 above nodes (marks or unmarks a node to archive; switched on the row of this extension on the Display tab) and
// Memory ▸ in the context menu
// Archiving, returning, and searching use the tools in server.js (AI uses the same tools)
import * as L from './logic.js';
import { DONE_VALUES_ENGLISH } from '/shared/reserved.js';
import { setAttr, setText } from '/app/textplace.js';
import { textFor } from '/shared/t.js';
import { memoryWindow } from './workspace.js';
import { openMake } from './make-panel.js';
import { openWindow, confirmAction } from '/app/window.js';
import { wheelViewport } from '/app/mapwheel.js';
import { resizeGrip } from '/app/resizegrip.js';
import { askConfirm } from '/app/dialog.js';
import { composeRequest, tag, textTag, nodeRef, intentName } from '/app/aimessage.js';
import { pasteToAgent, defaultAgent } from '/app/panels/terminal.js';
import { attrChips, branchColor, PALETTE, nodeCtx, settleFilter, filterSettings, keyHints, setUI as setUIWith, tagText, tagPath, docStats, enteredTag } from '/app/core.js';
import { attrDisplay } from '/shared/model.js';

const { t, tn } = textFor(import.meta.url);

/** Lines of a request or a tooltip, without empty ones */
const lines = (...list) => list.filter(Boolean).join('\n');

export default function (api) {
  const { S, h, notify, select, setUI, act, emit, displaySettings } = api;
  const conf = (settings = api.settings()) => L.conf(settings, (key) => docStats().keys.has(key), S.locale);
  const textOf = (n, max = 40) => { const text = String(n?.text || '').replace(/\s+/g, ' ').trim(); return text.length > max ? text.slice(0, max) + '…' : text || String(t('(no text)')); };
  const focus = (id) => { select([id]); emit('cmd', { name: 'focus', id }); };
  const fmt = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString(S.locale === 'ja' ? 'ja-JP' : 'en-US'); };

  // ---------- Recall (range of Recall in the Filter tab. app/recall.js, shared/recall.js) ----------
  /** Whether a node is on the surface (deep nodes inserted for display do not count) */
  const onSurface = (id) => S.index.has(id) && !S.deepIds.has(id);
  api.service('deepNodes', {
    load: () => api.callTool('deep_entries'),
    restore: (id, parentId) => api.callTool('memory_surface', { id, ...(parentId ? { parentId } : {}) }),
  });

  // ---------- State of tidying (calculated once per change. S.nodeSigs is rebuilt whenever the map changes) ----------
  const memo = new WeakMap();
  const sum = () => {
    if (!S.doc) return null;
    const k = S.nodeSigs || S.doc;
    let s = memo.get(k);
    if (!s) { s = L.summary(S.base, conf()); // Surface only (deep nodes are not counted even while shown)
      s.doneIds = new Set(s.done.map((n) => n.id)); memo.set(k, s); }
    return s;
  };
  // The number of nodes to tidy up counts only real memory tags (archive, candidate, and temporary ones no longer
  // needed). Finished branches have no mark and are not counted (they appear as suggestions on the Memory tab)
  const todo = (s) => (s ? s.sink.length + s.cand.length + s.temp.length : 0);

  // ---------- Tags ----------
  api.tagDef([
    { key: L.TAG, type: 'select', desc: t('State in the memory layers: established (established knowledge), in use (in regular use), temporary (temporary), candidate (candidate), or archive (moves to the deep layer the next time you archive)') },
    { key: L.SRC, type: 'text', desc: t('Originals of a knowledge node (IDs of deep branches, added when archiving). With the memory type, its chip is a button that opens the originals') },
  ]);
  api.valueChoices({ id: 'memory', match: (k) => k === L.TAG, options: () => L.VALUES.map((v) => ({ value: v.value, title: t('{name}: {description}', { name: v.label, description: v.title }) })) });

  /** Change the memory state of the selected nodes (or the right-clicked node if none). v=null removes it */
  const setMem = (node, v) => {
    const sel = S.ui.selection || [];
    const ids = node && !sel.includes(node.id) ? [node.id] : sel.length ? sel : node ? [node.id] : [];
    if (!ids.length) return;
    if (ids.includes(S.doc.root.id)) { notify(t('This cannot be set on the root node'), 'warn'); return; }
    act('batch', { ops: ids.map((id) => ({ tool: 'set_meta', args: { id, attrs: { [L.TAG]: v } } })) });
  };

  // ---------- Requests to AI ----------
  const RULE = t('Follow “Memory layers” in AGENTS.md (tools memory_status / memory_sink / memory_surface / deep_search / deep_read)');
  function ask(from, nodes, text) {
    const items = nodes.length
      ? [tag('item', { n: 1 }, [tag('nodes', { about: t('The same request applies to each of them') }, nodes.map((n) => nodeRef(n, 60))), textTag('comment', { intent: intentName('edit') }, text)])]
      : [tag('item', { n: 1 }, textTag('comment', { intent: intentName('edit') }, text))];
    const msg = composeRequest({ from: t('Memory layers: {task}', { task: from }), count: nodes.length ? tn('{count} nodes', nodes.length) : '', intents: ['edit'], rules: [RULE], items });
    const r = pasteToAgent(defaultAgent(), msg, { submit: true });
    if (!r.ok) { notify(r.reason, 'warn'); return false; }
    notify(t('🧹 Asked AI: {task}', { task: from }), 'success');
    return true;
  }
  const extraText = (extra) => (extra ? t('Additional instructions: {text}', { text: extra }) : '');
  // What happens to the originals (chosen each time in the confirmation window): keep = stay on the surface
  // (memory_gather) / sink = archived in the deep layer (knowledge of memory_sink)
  const HOW = {
    keep: t('Keep the originals on the surface, create the knowledge node with memory_gather (ids = nodes to combine, text, note), and link them with Memory/Originals.'),
    sink: t('Archive the originals in the deep layer with memory_sink (with knowledge).'),
  };
  const sendTidy = (nodes, extra, mode = 'sink') => ask(mode === 'keep' ? t('Combine into knowledge') : t('Tidy up branches'), nodes,
    lines(t('Read the given nodes and branches, propose a short knowledge node with the key points, decisions, and lessons, and create it only after the user has chosen to accept, revise, or drop it.'), HOW[mode],
      t('Place it near the originals (suggest another place if it fits better). If there is similar knowledge nearby (nodes with Memory/Originals or Memory = established), also propose merging or revising it.'), extraText(extra)));
  const sendFindGather = (_n, extra, mode = 'keep') => ask(t('Find and combine knowledge'), [],
    lines(t('On the surface of this map, look for scattered nodes on the same topic, decisions, and lessons, and propose combining them into knowledge nodes. Create them only after the user has chosen to accept, revise, or drop each one.'), HOW[mode],
      t('Place them near the originals. If one overlaps existing knowledge, propose merging or revising that knowledge instead.'), extraText(extra)));
  const SPLIT = t('Read the originals with plugin_call memory / retrieve_originals and its filters, only as needed. If you suggest splitting, propose either splitting into children, or splitting into siblings and archiving the earlier knowledge. Check the text and note of each part and the assignment of all originals with memory / plan_knowledge, and after the user has confirmed by choosing an option, call organize_knowledge with the same arguments and the token.');
  const propose = (nodes, merging, placement) => ask(merging ? t('Merge knowledge') : t('Split knowledge'), nodes, merging
    ? t('Propose how to merge the other branches into the first knowledge node. Retrieve the originals with plugin_call memory / retrieve_originals and its filters. Check the number of originals and the branches to archive with memory / plan_knowledge (mode=merge, id = the first node, ids = the others, text, note), and after the user has confirmed by choosing an option, call organize_knowledge with the same arguments and the token.')
    : lines(SPLIT, placement === 'siblings' ? t('The user wants to split it into siblings.') : t('The user wants to split it into children.')));
  const sendFindSplit = (_n, extra) => ask(t('Find knowledge to split'), [],
    lines(t('Among the knowledge nodes of this map (with Memory/Originals or Memory = established), look for those that cover too much and should be split (many originals, a long note, or several topics).'), SPLIT, extraText(extra)));
  const sendSink = (nodes, extra) => ask(t('Archive the marked branches'), nodes,
    lines(t('Archive only the branches given in this request (pass them as ids). For each branch, propose a knowledge node (key points, decisions, lessons), and archive it with memory_sink (with knowledge) after the user has chosen to accept, revise, or drop it.'), extraText(extra)));

  // ---------- Confirmation window before asking AI (all requests of this extension go through it) ----------
  // items: [{ node, kind }] (kind = a word such as finished, candidate, temporary, or to archive). Unchecked ones are
  // not included.
  // items: null means no list of nodes (a request about the whole map). min = smallest number to choose
  let tidyWin = null;
  function confirmTidy({ job, title, note, items, send, min = 1, choose = null }) {
    const list = !!items;
    items = items || [];
    if (list && items.length < min) { notify(t('There are no matching nodes for this'), 'warn'); return; }
    if (tidyWin) tidyWin.close();
    const pageSize = Math.max(min, Math.min(100, api.settings().retrieval?.limit || 30));
    const key = 'memory-tidy:' + S.doc.id + ':' + job;
    const mark = (node) => node.id + '/' + node.meta.system.revision;
    let sent = new Set();
    try { sent = new Set(JSON.parse(localStorage.getItem(key) || '[]')); } catch {}
    const usePages = items.length > pageSize || (items.length > 1 && items.some((x) => sent.has(mark(x.node))));
    let page = 0, checks = [];
    if (usePages) {
      const remaining = items.filter((x) => !sent.has(mark(x.node)));
      if (remaining.length >= min) items = [...remaining, ...items.filter((x) => sent.has(mark(x.node)))];
      else sent.clear();
    }
    const pager = h('div', { class: 'list-row' });
    const choices = h('div', { class: 'mem-tidy-list' });
    function showPage() {
      const start = page * pageSize;
      checks = items.slice(start, start + pageSize).map(({ node, kind }) => ({
        node, kind, box: h('input', { type: 'checkbox', checked: !usePages || !sent.has(mark(node)), onchange: draw }),
      }));
      choices.replaceChildren(...checks.map((c) => h('label', { class: 'ds-check list-row', title: textOf(c.node, 300) },
        c.box, h('span', { style: TITLE_STYLE }, textOf(c.node, 60)),
        h('span', { class: 'muted small' }, [usePages && sent.has(mark(c.node)) && t('Already asked'), c.kind, tn('{count} nodes', L.countNodes(c.node))].filter(Boolean).join(' · ')))));
      if (usePages) pager.replaceChildren(h('span', { class: 'grow' }, t('Only this page is sent: {from}–{to} of {total}', { from: start + 1, to: start + checks.length, total: items.length })),
        h('button', { disabled: !page, onclick: () => { page--; showPage(); } }, t('Previous')),
        h('button', { disabled: start + pageSize >= items.length, onclick: () => { page++; showPage(); } }, t('Next')));
      draw();
    }
    const extra = h('textarea', { rows: 2, placeholder: t('Example: keep only decisions, keep the numbers (may be empty)'), style: { width: '100%' } });
    // choose: show the choice of what happens to the originals (the value is the initial choice, keep or sink)
    const howPick = choose ? howChoice(choose) : null;
    const okBtn = h('button', { onclick: () => {
      const nodes = checks.filter((c) => c.box.checked).map((c) => c.node);
      if (list && nodes.length < min) return;
      if (send(nodes, extra.value.trim(), choose ? howPick.querySelector('input:checked')?.value || choose : undefined) === false) return;
      if (usePages) {
        for (const node of nodes) sent.add(mark(node));
        try { localStorage.setItem(key, JSON.stringify(items.map((x) => mark(x.node)).filter((id) => sent.has(id)))); } catch {}
      }
      tidyWin?.close();
    } });
    const draw = () => { const n = checks.filter((c) => c.box.checked).length; setText(okBtn, list ? tn('Ask AI ({count} nodes)', n) : t('Ask AI')); okBtn.disabled = list && n < min; };
    const setAll = (v) => { for (const c of checks) c.box.checked = v; draw(); };
    showPage();
    tidyWin = openWindow({
      id: 'mem-tidy', kind: 'dialog', title,
      note: note || t('AI reads the selected branches and proposes knowledge nodes with the key points, decisions, and lessons. The branches are archived after you accept, revise, or drop each proposal (you can still undo with Ctrl+Z or return them to the surface)'),
      content: h('div', { class: 'mem-retrieval-body' },
        items.length > 1 ? h('div', { class: 'btns' }, h('button', { class: 'mini', onclick: () => setAll(true) }, t('Select all')), h('button', { class: 'mini', onclick: () => setAll(false) }, t('Clear all'))) : null,
        usePages ? pager : null, list ? choices : null,
        howPick ? [h('div', { class: 'flabel' }, t('Originals afterwards')), howPick] : null,
        h('div', { class: 'flabel' }, t('Additional instructions for AI (optional)')), extra,
        h('div', { class: 'btns' }, h('button', { onclick: () => tidyWin?.close() }, t('Cancel')), confirmAction(okBtn))),
      onClose: () => { tidyWin = null; },
    });
  }
  /** Choice of what happens to the originals (stay on the surface, or archived in the deep layer) */
  let howSeq = 0;
  function howChoice(def) {
    const name = 'mem-how-' + ++howSeq;
    const opt = (v, label, help) => h('label', { class: 'ds-check mem-how' }, h('input', { type: 'radio', name, value: v, checked: def === v }), ' ', h('b', {}, label), h('span', { class: 'muted small' }, help));
    return h('div', { class: 'mem-hows' },
      opt('keep', t('Keep on the surface'), t('Adds a knowledge node linked to the originals with the tag Memory/Originals (you can archive them later)')),
      opt('sink', t('Archive in the deep layer'), t('Leaves the knowledge node and moves the originals to the deep layer (undo with Ctrl+Z or return them to the surface)')));
  }
  const askTidy = (nodes, kind = '') => confirmTidy({ job: 'tidy', title: t('Ask AI to tidy up'), items: nodes.map((node) => ({ node, kind })), send: sendTidy, choose: 'sink' });
  const askFindGather = () => confirmTidy({ job: 'gather', title: t('Ask AI to find and combine knowledge'), items: null, send: sendFindGather, choose: 'keep',
    note: t('AI looks for scattered nodes on the same topic, decisions, and lessons on the surface of this map, and proposes combining them into knowledge nodes. They are created after you check the proposals') });
  const askFindSplit = () => confirmTidy({ job: 'split', title: t('Ask AI to find knowledge to split'), items: null, send: sendFindSplit,
    note: t('AI looks for knowledge nodes in this map with many originals, a long note, or several topics, and proposes how to split them. They are split after you check the proposals') });
  /** Size of a knowledge node (number of originals, length of the note, number of children) */
  const sizeOf = (n) => ({ src: L.sourcesOf(n).length, note: String(n.note || '').length, kids: (n.children || []).length });
  const sizeText = (n) => { const z = sizeOf(n); return [tn('{count} originals', z.src), z.note ? tn('{count}-character note', z.note) : '', z.kids ? tn('{count} children', z.kids) : ''].filter(Boolean).join(' · '); };
  const askSink = (nodes) => confirmTidy({ job: 'archive', title: t('Combine into knowledge and archive (AI)'), items: nodes.map((node) => ({ node, kind: L.stateName(L.V.SINK) })), send: sendSink });
  const askCand = () => confirmTidy({
    job: 'candidates', title: t('Ask AI to choose candidates'), items: null,
    note: t('AI looks at the surface of this map and marks candidates for tidying with the tag Memory = candidate (only a mark; nothing is archived). It considers finished branches, temporary nodes no longer needed, and contents (done, unnecessary, or old notes covered by newer knowledge). Nodes in regular use, established knowledge, ⭐, and pinned nodes are never chosen'),
    send: (_n, extra) => ask(t('Choose candidates'), [], lines(
      t('Look at the surface of this map and mark candidates for tidying with the tag Memory = candidate. Consider finished branches, temporary nodes (Memory = temporary) no longer needed, and contents (done, no longer necessary, or old notes covered by newer knowledge). Never choose in use, established, ⭐, or pinned nodes. Show the list when done.'), extraText(extra))),
  });
  async function sinkBranches(ids) {
    try { const x = await api.callTool('memory_sink', { ids }); notify(t('Archived {branches} ({nodes})', { branches: tn('{count} branches', x.sunk.length), nodes: tn('{count} nodes', x.nodes) }), 'success'); }
    catch (err) { notify(err.message, 'error'); }
  }

  // ---------- Combine into knowledge (make-panel.js). Also opened through service('knowledge') from Recall and the
  // groups of Arrange ----------
  const make = (nodes, opts) => openMake(api, nodes, opts, { textOf, focus, ask });
  if (!api.viewOnly) api.service('knowledge', { make }); // View-only windows do not show the button for combining

  // ---------- Window for reading deep originals (a tree growing to the right, with nodes that look like those on the
  // map) ----------
  let deepWin = null;
  const NS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs = {}) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  /**
   * Color of the branch at the time: that of the nearest ancestor still on the surface (as on the map). If the whole
   * main branch is deep, the color of its position at the time
   */
  function colorOf(r) {
    const anc = r.ancestors || [];
    for (let i = anc.length - 1; i >= 1; i--) { const a = S.index.get(anc[i].id)?.node; if (a) return branchColor(a); }
    return r.rootDepth === 1 ? PALETTE[(r.index || 0) % PALETTE.length] : 'var(--line-strong)';
  }
  /** One deep node (looks like .node on the map, with the same chips, icons, and marks for notes and links) */
  function mmNode(n, depth, color, onPick) {
    let all = [];
    try { all = attrChips(n); } catch { /* Show the text even if the chips cannot be made */ }
    const icons = all.filter((c) => c.classList.contains('icon-tag')), chips = [...all.filter((c) => !c.classList.contains('icon-tag')), ...memChips(n)];
    const ds = displaySettings(), note = ds.notes !== false ? n.note : '';
    const el = h('div', { class: `node d${Math.min(depth, 3)}${note ? ' has-note' : ''}`, style: { '--c': n.style?.color || color }, title: t('Click to show details below'), onclick: (e) => { if (!e.target.closest('.mem-btn')) onPick(n, el); } },
      icons.length ? h('span', { class: 'icons' }, icons) : null,
      h('span', { class: 'text' }, n.text || t('(no text)')),
      chips.length ? h('span', { class: 'tags' }, chips) : null,
      note ? h('span', { class: 'mark note', title: t('Note:\n{note}', { note: n.note }) }, '📝') : null,
      ds.links !== false && n.link ? h('span', { class: 'mark', title: n.link }, '🔗') : null,
      note && n.notePinned ? h('span', { class: 'npin' }, n.note) : null);
    return el;
  }
  /** Selected node at the bottom of the window: full text, note, tags (full values), link */
  function mmDetail(n) {
    const tags = Object.entries(n.meta?.attrs || {});
    return [
      h('div', { style: { whiteSpace: 'pre-wrap', fontWeight: 600 } }, n.text || t('(no text)')),
      tags.length ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '3px', marginTop: '4px' } }, tags.map(([k, v]) => {
        const val = v === true ? '' : Array.isArray(v) ? v.join(', ') : String(v);
        return h('span', { class: 'tag' + (val ? ' valued' : ''), title: k + (val ? ' = ' + val : ''), style: { '--tc': api.optionColor?.(k, v) || api.tagColor(k) } }, k, val ? h('b', {}, val.split('\n')[0].slice(0, 80)) : null);
      })) : null,
      n.note ? h('div', { class: 'mem-mm-note' }, n.note) : null,
      n.link ? h('div', { class: 'muted small' }, '🔗 ' + n.link) : null,
    ];
  }
  function updateDeepBackground() {
    const mm = deepWin?.w.querySelector('.mem-mm');
    if (!mm) return;
    const { bgColor, dotColor, dots } = displaySettings();
    mm.style.setProperty('--map-bg', bgColor || '');
    mm.style.setProperty('--map-dot', dotColor || '');
    mm.classList.toggle('no-dots', dots === false);
  }
  function resizeDeepWindow(win) {
    const { w } = win;
    return resizeGrip(w, {
      inside: true, minW: 360, minH: 230,
      title: t('Drag to resize the window (double-click to restore the size)'),
      onStart: () => {
        win.raise();
        const { left, top, width, height } = w.getBoundingClientRect();
        const x = Math.max(8, Math.min(left, innerWidth - width - 8));
        const y = Math.max(8, Math.min(top, innerHeight - height - 8));
        w.classList.add('moved');
        w.dataset.moved = '1';
        w.style.left = `${x}px`;
        w.style.top = `${y}px`;
        w.style.setProperty('--mem-deep-max-w', `calc(100vw - ${x + 8}px)`);
        w.style.setProperty('--mem-deep-max-h', `calc(100vh - ${y + 8}px)`);
      },
      onEnd: () => {
        w.style.width = `${w.offsetWidth}px`;
        w.style.height = `${w.offsetHeight}px`;
        w.style.removeProperty('--mem-deep-max-w');
        w.style.removeProperty('--mem-deep-max-h');
      },
      onReset: () => {
        delete w.dataset.moved;
        w.classList.remove('moved');
        w.style.width = w.style.height = w.style.left = w.style.top = '';
      },
    });
  }
  function dragDeepMap(frame, moveViewport) {
    let drag = null;
    frame.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !e.isPrimary || e.ctrlKey || e.shiftKey || e.metaKey || e.target.closest('.node, a, button')) return;
      e.preventDefault();
      frame.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dy: 0, moved: false };
    });
    const finish = (e) => {
      if (drag?.id !== e.pointerId) return;
      drag = null;
      frame.classList.remove('panning');
      if (frame.hasPointerCapture(e.pointerId)) frame.releasePointerCapture(e.pointerId);
    };
    frame.addEventListener('pointermove', (e) => {
      if (drag?.id !== e.pointerId) return;
      if (!(e.buttons & 1)) { finish(e); return; }
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) <= 3) return;
      drag.moved = true;
      frame.classList.add('panning');
      moveViewport(dx - drag.dx, dy - drag.dy);
      drag.dx = dx;
      drag.dy = dy;
    });
    frame.addEventListener('pointerup', finish);
    frame.addEventListener('pointercancel', finish);
    frame.addEventListener('lostpointercapture', finish);
  }
  function openMemory(node = null, mode = 'read', ids = null) {
    if (deepWin) { deepWin.raise(); return; }
    deepWin = memoryWindow(api, { node, mode, ids }, {
      focus, propose, date: fmt, resize: resizeDeepWindow, render: renderDeep, closed: () => { deepWin = null; },
    });
  }
  function renderDeep(win, body, r, owner) {
    const here = !r.map || r.map === S.ui.map;
    const color = colorOf(r), depth0 = (r.ancestors || []).length;
    const detail = h('div', { class: 'mem-mm-detail' });
    let picked = null;
    const pick = (n, el) => { picked?.classList.remove('picked'); picked = el; el.classList.add('picked'); detail.replaceChildren(...mmDetail(n).filter(Boolean)); };
    // Tree: branch (.mem-mm-b) = node + column of children (.mem-mm-k). Lines are drawn in SVG after measuring the
    // positions (same curves, widths, and colors as on the map)
    const edges = [];
    let firstEl = null;
    const branch = (n, depth, c) => {
      const col = n.style?.color || c, el = mmNode(n, depth, col, pick);
      if (!firstEl) firstEl = [n, el];
      const kids = (n.children || []).map((k) => { const b = branch(k, depth + 1, col); edges.push([el, b.el, k.style?.color || col, depth + 1, false]); return b.box; });
      return { el, box: h('div', { class: 'mem-mm-b' }, el, kids.length ? h('div', { class: 'mem-mm-k' }, kids) : null) };
    };
    const top = branch(r.node, depth0, color);
    // Former parent (dim node with a dotted border. If it is still on the surface, clicking goes to that node on the
    // map)
    const par = (r.ancestors || []).at(-1), parLive = par && onSurface(par.id);
    const parEl = par ? h('div', { class: 'node mem-mm-parent', style: { '--c': color },
      title: lines(t('Former parent: {path}', { path: (r.ancestors || []).map((a) => a.text).join(' > ') }), parLive ? t('Click to select this node on the map') : t('(not on the surface now)')),
      onclick: () => { if (parLive) { deepWin?.close(); focus(par.id); } } }, h('span', { class: 'text' }, par.text || t('(no text)'))) : null;
    if (parEl) edges.push([parEl, top.el, color, depth0, true]);
    const svg = svgEl('svg', { class: 'mem-mm-edges' });
    const tree = parEl ? h('div', { class: 'mem-mm-b' }, parEl, h('div', { class: 'mem-mm-k' }, top.box)) : top.box;
    const canvas = h('div', { class: 'mem-mm-canvas' }, svg, tree);
    const mm = h('div', { class: 'mem-mm' }, canvas);
    const edgeOp = (displaySettings().edgeOpacity ?? 85) / 100;
    let viewport = { x: 0, y: 0, zoom: 1 };
    const clampPan = (position, frameSize, contentSize) => {
      const visible = Math.min(frameSize / 3, contentSize);
      return Math.max(visible - contentSize, Math.min(position, frameSize - visible));
    };
    const showViewport = ({ x, y, zoom }) => {
      viewport = {
        x: clampPan(x, mm.clientWidth, canvas.offsetWidth * zoom),
        y: clampPan(y, mm.clientHeight, canvas.offsetHeight * zoom),
        zoom,
      };
      canvas.style.transform = `translate(${viewport.x}px, ${viewport.y}px) scale(${zoom})`;
    };
    const drawEdges = () => {
      if (!mm.isConnected) return;
      const { zoom } = viewport;
      const box = canvas.getBoundingClientRect();
      svg.replaceChildren(...edges.map(([p, c, col, d, dashed]) => {
        const a = p.getBoundingClientRect(), b = c.getBoundingClientRect();
        const x1 = (a.right - box.left) / zoom, y1 = (a.top + a.height / 2 - box.top) / zoom;
        const x2 = (b.left - box.left) / zoom, y2 = (b.top + b.height / 2 - box.top) / zoom, mx = (x1 + x2) / 2;
        return svgEl('path', { d: `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`, stroke: col, 'stroke-width': d === 1 ? 2.5 : 1.6, fill: 'none', opacity: edgeOp, ...(dashed ? { 'stroke-dasharray': '4 3' } : {}) });
      }));
    };
    mm.addEventListener('wheel', (e) => {
      e.preventDefault();
      e.stopPropagation();
      showViewport(wheelViewport(e, mm, viewport, 0.1, 5));
    }, { capture: true, passive: false });
    dragDeepMap(mm, (dx, dy) => showViewport({ ...viewport, x: viewport.x + dx, y: viewport.y + dy }));
    const ro = new ResizeObserver((entries) => {
      if (entries.some(({ target }) => target === tree)) {
        mm.style.height = `${canvas.offsetHeight}px`;
        drawEdges();
      }
      showViewport(viewport);
    });
    const surface = async () => {
      try {
        const x = await api.callTool('memory_surface', { id: r.branch, ...(owner && L.sourcesOf(S.index.get(owner)?.node).includes(r.branch) ? { parentId: owner } : {}) });
        notify(t('Returned to the surface {place} ({nodes})', { place: x.where, nodes: tn('{count} nodes', x.surfaced.nodes) }), 'success');
        deepWin?.close();
        focus(x.surfaced.id);
      } catch (err) { notify(err.message, 'error'); }
    };
    win.w.querySelector('.win-note').textContent = [r.map && !here ? t('Map “{name}”', { name: r.map }) : '', r.sunkBy ? t('Archived {date} by {who}', { date: fmt(r.sunkAt), who: who(r.sunkBy) }) : t('Archived {date}', { date: fmt(r.sunkAt) }), tn('{count} nodes', r.nodes.length), r.versions ? tn('{count} earlier versions', r.versions) : ''].filter(Boolean).join(' · ');
    body.replaceChildren(mm, detail, h('div', { class: 'btns' },
      keyHints([[t('Drag the background'), t('Move')], [t('Ctrl+scroll'), t('Zoom in or out')]]),
      here ? confirmAction(h('button', { title: t('Returns the whole branch to the surface (below its knowledge node if there is one, otherwise below its former parent). Undo with Ctrl+Z'), onclick: surface }, t('Return to the surface')))
        : h('span', { class: 'muted small' }, t('To return it to the surface, open that map'))));
    if (r.knowledge?.length) body.prepend(h('p', { class: 'muted small' }, t('Combined into:'), ' ', r.knowledge.map((k) => k.live ? h('button', { class: 'mini', onclick: () => { win.close(); focus(k.id); } }, k.text) : h('span', {}, t('(not on the surface)')))));
    updateDeepBackground();
    if (firstEl) pick(...firstEl);
    // When opened, center the root of the original vertically (with many descendants it would be hidden further down)
    mm.style.height = `${canvas.offsetHeight}px`;
    const rootBox = top.el.getBoundingClientRect(), canvasBox = canvas.getBoundingClientRect();
    const center = rootBox.top + rootBox.height / 2 - canvasBox.top;
    showViewport({ ...viewport, y: Math.min(0, mm.clientHeight / 2 - center) });
    drawEdges();
    ro.observe(mm);
    ro.observe(tree);
    return () => ro.disconnect();
  }

  // ---------- Memory-type tags: their chips on nodes become buttons that open the deep originals ----------
  // The value of a tag whose type is memory (type: 'memory' in its definition) is one or more IDs of deep originals.
  // Only where the display rules show the tag, the button replaces its ordinary chip
  const stop = (e) => e.stopPropagation();
  const keyMemo = new WeakMap();
  const memKeys = () => {
    const defs = S.doc?.schema?.attrs;
    if (!defs) return [];
    let ks = keyMemo.get(defs);
    if (!ks) { ks = Object.keys(defs).filter((k) => defs[k]?.type === 'memory'); keyMemo.set(defs, ks); }
    return ks;
  };
  const memIdsOf = (n) => [...new Set(memKeys().flatMap((k) => L.idsOf(n.meta?.attrs?.[k])))];
  function memChips(n) {
    if (displaySettings().tags === false) return [];
    const out = [];
    for (const k of memKeys()) {
      const v = n.meta?.attrs?.[k];
      if (v === undefined) continue;
      let d;
      try { d = attrDisplay(S.doc, k, v, nodeCtx(n.id)); } catch { d = { as: 'both' }; }
      if (!d) continue;
      const ids = L.idsOf(v), up = ids.filter(onSurface).length, label = tagText(k);
      if (!ids.length) { out.push(h('span', { class: 'tag', 'data-key': k, style: { '--tc': api.tagColor(k) }, title: t('{tag} (no IDs of originals)', { tag: tagPath(k) }) }, label)); continue; }
      const state = ids.length > 1 ? tn('{count} items', ids.length) : up ? t('Surface') : t('Deep');
      out.push(h('span', { class: 'tag valued mem-btn', role: 'button', 'data-key': k, style: { '--tc': api.tagColor(k) },
        title: lines(up ? t('{tag}: {originals} ({count} of them now on the surface)', { tag: tagPath(k), originals: tn('{count} originals', ids.length), count: up }) : `${tagPath(k)}: ${tn('{count} originals', ids.length)}`, t('Click to open the originals')),
        onpointerdown: stop, onmousedown: stop, ondblclick: stop, onclick: (e) => { e.stopPropagation(); openOriginals(ids, k === L.SRC ? n : null); } },
        label, d.as === 'name' || d.as === 'dot' ? null : h('b', {}, state)));
    }
    return out;
  }
  api.hideTags({ id: 'memory-type', match: (k) => S.doc?.schema?.attrs?.[k]?.type === 'memory' }); // ui-rule-ok: T2 Shows a chip that opens the originals in place of the ordinary one (follows the display rules)
  api.decorate({
    id: 'memory-btn', where: 'chips',
    match: (n) => memKeys().some((k) => n.meta?.attrs?.[k] !== undefined),
    key: (n) => memKeys().map((k) => { const v = n.meta?.attrs?.[k]; return v === undefined ? '' : `${k}=${v}:${L.idsOf(v).map((id) => (onSurface(id) ? 1 : 0)).join('')}:${api.tagColor(k)}:${tagText(k)}`; }).join('|'),
    render: (n) => { const c = memChips(n); return c.length ? c : null; },
  });

  /** Open originals (IDs of deep branches). For originals returned to the surface, select the node instead */
  function openOriginals(src, owner) {
    const up = src.filter(onSurface);
    if (up.length === src.length) { if (up.length) focus(up[0]); notify(t('The originals are on the surface'), 'info'); return; }
    if (up.length) notify(tn('{count} of the originals are on the surface', up.length), 'info');
    const node = owner && S.index.get(owner.id)?.node;
    openMemory(node || null, 'read', node ? null : src);
  }

  // ---------- 💤 above nodes and the context menu ----------
  api.nodeButton({
    id: 'sink', label: '💤', title: t('Memory: mark or unmark this node to archive (it moves to the deep layer the next time you archive)'),
    name: t('💤 Memory: To archive'), setting: 'btnMemory',
    run: (_a, n) => setMem(n, L.memOf(n) === L.V.SINK ? null : L.V.SINK),
  });
  api.menuItem({
    id: 'mem', label: t('Memory'),
    sub: (n) => [
      ...L.VALUES.map((v) => ({ label: L.memOf(n) === v.value ? t('✓ {name}', { name: v.label }) : v.label, run: () => setMem(n, v.value) })),
      L.memOf(n) ? { label: t('Remove the memory state'), run: () => setMem(n, null) } : null,
    ].filter(Boolean),
  });
  /** The selection including the right-clicked node (only that node if it is not selected), without the root */
  const pickedFor = (n) => { const sel = (S.ui.selection || []).map((id) => S.index.get(id)?.node).filter(Boolean); return (sel.length && sel.some((x) => x.id === n.id) ? sel : [n]).filter((x) => x.id !== S.doc.root.id); };
  api.menuItem({ id: 'gather', label: t('Combine into knowledge…'), when: (n) => n.id !== S.doc.root.id, run: (n) => make(pickedFor(n)) });
  api.menuItem({ id: 'tidy', label: t('Combine into knowledge (AI)…'), when: (n) => n.id !== S.doc.root.id, run: (n) => make(pickedFor(n), { ai: true }) });
  api.menuItem({ id: 'orig', label: t('Originals and knowledge…'), when: (n) => L.isKnowledge(n) || memIdsOf(n).length > 0,
    run: (n) => L.isKnowledge(n) ? openMemory(n, L.sourcesOf(n).length ? 'read' : 'merge') : openOriginals(memIdsOf(n)) });

  // ---------- 🧹 Tidy up in the toolbar ----------
  const tidyBtn = h('button', { 'data-key': 'mem-tidy', onclick: () => setUI({ leftOpen: true, leftTab: 'memory' }) });
  const drawBtn = () => {
    const n = todo(sum());
    setText(tidyBtn, n ? t('🧹 Tidy up {count}', { count: n }) : t('🧹 Tidy up'));
    setAttr(tidyBtn, 'title', n ? t('Nodes to tidy up: {count} (marked to archive, candidates, and temporary ones no longer needed). Opens the Memory tab in the left panel', { count: n }) : t('Opens the Memory tab in the left panel (archive, candidates, organize knowledge, search the deep layer)'));
  };
  drawBtn();
  api.barItem({ id: 'tidy', where: 'toolbar', render: () => tidyBtn });

  // ---------- Memory tab in the left panel ----------
  let redrawTab = () => {};
  let deepInfo = null;
  const loadInfo = () => api.callTool('memory_status', {}).then((r) => { deepInfo = r.deep; redrawTab(); }).catch(() => {});
  const TITLE_STYLE = { textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, flex: '1 1 auto' };
  // ---------- Filter switches (candidates or knowledge only). Display and highlight follow the Filter tab. Turning one
  // off restores the previous filter ----------
  const CAND_FACET = { [L.TAG]: [L.V.CAND, L.V.TEMP] };
  const FILTERS = {
    cand: { label: t('Filter'), what: t('candidates for tidying (Memory = candidate or temporary)'), cond: { facets: CAND_FACET } },
    // Knowledge node = has MEMORY_TAG.originals or is established (either of the two conditions; only the way
    // conditions combine is set to “any” meanwhile)
    know: { label: t('Knowledge only'), what: t('knowledge nodes (with Memory/Originals or Memory = established)'), cond: { attrs: [{ key: L.SRC, op: 'exists' }, { key: L.TAG, op: 'eq', value: L.V.KNOW }], condMode: 'any' } },
  };
  let filterBefore = null, filterOwner = null; // Filter before turning a switch on (restored when off), and which switch is on
  const filterOn = (id) => {
    const f = S.ui.filter || {}, c = FILTERS[id].cond;
    return JSON.stringify(f.facets || null) === JSON.stringify(c.facets || null) && JSON.stringify(f.attrs || null) === JSON.stringify(c.attrs || null) && (!c.condMode || f.condMode === c.condMode);
  };
  const setFilter = (nf) => setUIWith({ filter: nf }, { type: 'filter', filter: nf });
  const toggleFilter = (id) => {
    if (!filterOn(id)) {
      if (!(filterOwner && filterOn(filterOwner))) filterBefore = S.ui.filter || null; // When changing between these switches, keep the first filter
      filterOwner = id;
      setFilter(settleFilter({ ...FILTERS[id].cond, ...filterSettings(), ...(FILTERS[id].cond.condMode ? { condMode: FILTERS[id].cond.condMode } : {}) }));
      return;
    }
    const prev = filterBefore; filterBefore = null; filterOwner = null;
    setFilter(prev ? settleFilter(prev) : settleFilter({ ...filterSettings(), condMode: undefined }));
  };
  const filterSwitch = (id) => {
    const on = filterOn(id), F = FILTERS[id];
    return h('span', { class: 'an-switch' },
      h('span', { title: t('Filters to {what}. How they are shown and highlighted follows the Filter tab', { what: F.what }) }, F.label),
      h('button', { class: 'an-toggle' + (on ? ' on' : ''), role: 'switch', 'aria-checked': String(on),
        title: on ? t('On: showing {what} (press to turn off and restore the previous filter)', { what: F.what }) : t('Off: press to filter to {what}', { what: F.what }),
        onclick: () => toggleFilter(id) }, h('i'), on ? 'ON' : 'OFF'));
  };

  // ---------- Parts of the Memory tab (same form as the References tab: h3 headings and cards with a color bar on the
  // left) ----------
  // Clicking a heading collapses it (remembered on this computer). The description is at the start of the section
  const FOLD_KEY = 'memory-tab-fold';
  let folds = (() => { try { return JSON.parse(localStorage.getItem(FOLD_KEY) || '{}'); } catch { return {}; } })();
  const toggleFold = (id) => { folds = { ...folds, [id]: !folds[id] }; localStorage.setItem(FOLD_KEY, JSON.stringify(folds)); redrawTab(); };
  function sec(id, title, { count = null, help = '', tip = '', head = null, body = [], empty = '', btns = [] } = {}) {
    const closed = !!folds[id], items = [body].flat().filter(Boolean), bs = btns.filter(Boolean);
    const helpLines = [help].flat().filter(Boolean);
    return [
      h('h3', { class: 'mem-h', 'data-mem-section': id, title: tip || helpLines.join('\n') },
        h('button', { class: 'mem-fold', 'aria-expanded': String(!closed), title: closed ? t('Expand') : t('Collapse'), onclick: () => toggleFold(id) },
          h('span', { class: 'mem-caret' + (closed ? ' closed' : '') }), title, count === null ? null : h('span', { class: 'mem-count' + (count ? '' : ' zero') }, String(count))),
        head ? h('span', { class: 'h3-btns' }, head) : null),
      closed ? null : h('div', { class: 'mem-sec' },
        ...helpLines.map((line) => h('p', { class: 'muted small mem-help' }, line)),
        ...(items.length ? items : empty ? [h('p', { class: 'muted small mem-empty' }, empty)] : []),
        bs.length ? h('div', { class: 'btns' }, ...bs) : null),
    ];
  }
  /** Chip of the kind (color of the memory state, same as the tag value) */
  const kindColor = (v) => api.optionColor?.(L.TAG, v) || api.tagColor(L.TAG);
  const pill = (text, color, title = '') => h('span', { class: 'tag mem-pill', style: { '--tc': color }, title }, text);
  /**
   * One card: line 1 = title (up to 2 lines; click to select or read), line 2 = chips, details, and buttons (wraps if
   * too long)
   */
  const card = ({ color, title, tip, onOpen, pills = [], meta = '', actions = [], extra = null, cls = '' }) =>
    h('div', { class: 'mem-card' + (cls ? ' ' + cls : ''), style: color ? { '--mc': color } : null },
      h('button', { class: 'mem-title', title: tip, onclick: onOpen }, title || t('(no text)')),
      h('div', { class: 'mem-line' }, ...pills, meta ? h('span', { class: 'muted mem-meta' }, meta) : null, actions.some(Boolean) ? h('span', { class: 'mem-acts' }, ...actions.filter(Boolean)) : null),
      extra);
  const act1 = (label, title, run) => h('button', { class: 'mini', title, onclick: run }, label);
  const valBtn = (n, v, label, title) => act1(label, title, () => setMem(n, v));
  /** Card of a surface node (click to select it on the map) */
  const nodeCard = (n, kindText, color, actions, cls = '') => card({ color, cls, title: textOf(n, 120), tip: lines(textOf(n, 300), t('Click to select this node on the map')), onOpen: () => focus(n.id),
    pills: [pill(kindText, color)], meta: tn('{count} nodes', L.countNodes(n)), actions });

  // ---------- List of knowledge (largest first, with the number of originals, length of the note, and number of
  // children, so that overly large ones stand out) ----------
  const pages = new Map();
  function pageOf(key, items, render) {
    const size = 20;
    const page = Math.max(0, Math.min(pages.get(key) || 0, Math.ceil(items.length / size) - 1));
    const go = (p) => { pages.set(key, p); redrawTab(); };
    const rows = items.slice(size * page, size * (page+1)).map(render);
    if (items.length > size) rows.unshift(h('div', { class: 'list-row' },
      h('span', { class: 'grow muted small' }, t('Page {page} of {count}', { page: page + 1, count: Math.ceil(items.length / size) })),
      h('button', { class: 'mini', disabled: !page, onclick: () => go(page-1) }, t('Previous')),
      h('button', { class: 'mini', disabled: (page+1)*size >= items.length, onclick: () => go(page+1) }, t('Next'))));
    return rows;
  }
  function knowledgeActions(nodes) {
    const options = [[t('Find and combine knowledge'), askFindGather]];
    if (nodes.length) options.push([t('Find knowledge that should be split'), askFindSplit]);
    if (nodes.length >= 2) options.push([t('Find knowledge to merge or revise'), () => confirmTidy({
      job: 'merge', title: t('Merge or revise knowledge'), min: 2, items: nodes.map((node) => ({ node, kind: sizeText(node) })),
      note: t('AI looks for duplicates and outdated information in the selected knowledge, and proposes what to merge and update.'),
      send: (picked, extra) => ask(t('Merge or revise knowledge'), picked, lines(t('Propose how to merge or revise overlapping knowledge, and let the user check the target, the originals, and the changes. To merge, use plugin_call memory / plan_knowledge, then organize_knowledge after confirmation.'), extraText(extra))),
    })]);
    const pick = h('select', { class: 'grow', 'aria-label': t('How to organize knowledge') }, options.map(([label]) => h('option', {}, label)));
    return h('div', { class: 'list-row grow' }, pick, act1(t('Ask AI…'), t('Check the nodes and the request first'), () => options[pick.selectedIndex][1]()));
  }
  function knowCards(list) {
    const score = (n) => { const z = sizeOf(n); return z.src * 3 + z.kids * 2 + z.note / 100; };
    const sorted = list.map((n) => [n, score(n)]).sort((a, b) => b[1] - a[1]);
    return pageOf('knowledge', sorted, ([n]) => {
      const fixed = L.memOf(n) === L.V.KNOW, color = fixed ? kindColor(L.V.KNOW) : api.tagColor(L.SRC);
      return card({ color, title: textOf(n, 120), tip: lines(textOf(n, 300), t('Click to select this node on the map')), onOpen: () => focus(n.id),
        pills: [pill(fixed ? L.stateName(L.V.KNOW) : t('Knowledge'), color, fixed ? t('Memory = established (knowledge you established yourself)') : t('Knowledge node with Memory/Originals'))], meta: sizeText(n),
        actions: [manage(n)] });
    });
  }

  const who = (by) => (by === 'user' ? t('User') : String(by || '').startsWith('ai') ? 'AI' : by || '');
  const manage = (node) => act1(t('Open'), t('Read, rebuild, merge, or split'), () => openMemory(node, L.sourcesOf(node).length ? 'read' : 'merge'));
  api.leftTab({
    id: 'memory', label: t('Memory'), after: 'groups', title: t('Memory layers: archive, candidates for tidying, organize knowledge, search the deep layer'),
    render: (redraw) => {
      redrawTab = () => { if (S.ui.leftTab === 'memory') redraw(); };
      const s = sum();
      if (!s) return [];
      if (!deepInfo) loadInfo();
      const sinkNow = async () => {
        const ok = await askConfirm(t('Archive'), lines(tn('Moves {count} marked branches to the deep layer without making knowledge nodes.', s.sink.length), t('You can search and read them in the deep layer and return them to the surface (Ctrl+Z also undoes this).')), t('Archive'));
        if (!ok) return;
        try { const r = await api.callTool('memory_sink', {}); notify(t('Archived {branches} ({nodes})', { branches: tn('{count} branches', r.sunk.length), nodes: tn('{count} nodes', r.nodes) }), 'success'); deepInfo = null; } catch (err) { notify(err.message, 'error'); }
      };
      const AI_TIDY = t('Ask AI to tidy up (combine the key points into a knowledge node and archive the branch). A confirmation window opens');
      const tidyAct = (n, kind) => act1(t('Tidy with AI…'), AI_TIDY, () => askTidy([n], kind));
      const sinkAct = (n) => valBtn(n, L.V.SINK, L.stateName(L.V.SINK), t('Mark to archive (moves to the deep layer the next time you archive)'));
      const clearMemAct = (n) => act1(t('Remove'), t('Remove the memory tag of this node'), () => act('set_meta', { id: n.id, attrs: { [L.TAG]: null } }));
      const keepAct = (n) => valBtn(n, L.V.KEEP, L.stateName(L.V.KEEP), t('Mark as in regular use (never suggested for tidying)'));
      const memorySettings = conf();
      const tempDays = Number(memorySettings.tempDays) || L.DEFAULTS.tempDays;
      // Color of the Done chip: that of a finished value with a color in this map (such as a progress value), otherwise
      // the color of the progress tag
      const doneDef = S.doc.schema?.attrs?.[memorySettings.doneTag], doneVal = memorySettings.doneValues.find((v) => doneDef?.optionColors?.[v]);
      const doneColor = doneVal ? doneDef.optionColors[doneVal] : api.tagColor(memorySettings.doneTag);

      // Originals of the selected knowledge node
      const selNode = (S.ui.selection || []).length === 1 ? S.index.get(S.ui.selection[0])?.node : null;
      const selSrc = selNode ? L.sourcesOf(selNode) : [];
      const selDeep = selSrc.filter((id) => !onSurface(id));
      const selPart = selNode && L.isKnowledge(selNode) ? sec('selected', t('Selected knowledge'), {
        count: selSrc.length, help: t('“Open” lets you read the originals, or rebuild, merge, or split the knowledge.'),
        body: card({ cls: 'mem-sel', color: 'var(--accent)', title: textOf(selNode, 120), tip: textOf(selNode, 300), onOpen: () => focus(selNode.id),
          meta: t('Deep {deep} · Surface {surface}', { deep: selDeep.length, surface: selSrc.length - selDeep.length }), actions: [manage(selNode)] }),
      }) : [];

      return [
        // Overview (numbers of surface nodes, deep branches, and knowledge) and settings
        h('h3', { class: 'mem-h' }, t('Memory layers'), h('span', { class: 'h3-btns' },
          act1(t('Originals and history'), t('Search the deep layer, tidying history, and shared retrieval filters'), () => openMemory()),
          h('button', { class: 'mini add', title: t('What counts as finished, days for temporary nodes, and when to split the deep files'), onclick: () => api.openSettings() }, t('Settings…')))),
        h('div', { class: 'mem-stats' },
          h('div', { class: 'mem-stat', title: t('Number of nodes now in the map') }, h('b', {}, String(s.surface)), h('span', {}, t('surface nodes'))),
          h('div', { class: 'mem-stat', title: deepInfo ? t('In the deep layer: {branches} ({nodes})', { branches: tn('{count} branches', deepInfo.branches), nodes: tn('{count} nodes', deepInfo.nodes) }) : '' }, h('b', {}, deepInfo ? String(deepInfo.branches) : '…'), h('span', {}, t('deep branches'))),
          h('div', { class: 'mem-stat', title: t('Knowledge nodes (with Memory/Originals or Memory = established)') }, h('b', {}, String(s.know.length)), h('span', {}, t('knowledge')))),
        ...selPart,
        ...sec('sink', t('Archive'), {
          count: s.sink.length,
          help: [
            t('Lists the branches marked to archive. “Archive as is” stores the originals unchanged in the deep layer.'),
            t('Read them with “Originals and history”. You can return them to the map at any time.'),
          ],
          tip: t('Mark nodes with 💤 above the node or Memory in the context menu. With AI, you check proposed knowledge nodes while archiving'),
          empty: t('Mark nodes with 💤 above the node or Memory in the context menu'),
          body: pageOf('sink', s.sink, (n) => nodeCard(n, L.stateName(L.V.SINK), kindColor(L.V.SINK), [
            act1(t('Archive'), t('Move only this branch to the deep layer without making a knowledge node (undo with Ctrl+Z)'), () => sinkBranches([n.id])),
            valBtn(n, null, t('Remove'), t('Remove the mark (stay on the surface)'))])),
          btns: s.sink.length ? [act1(t('Combine and archive with AI…'), t('Archives while you check proposed knowledge nodes (a confirmation window opens)'), () => askSink(s.sink)), act1(t('Archive as is'), t('Moves all of them to the deep layer without making knowledge nodes'), sinkNow)] : [],
        }),
        ...sec('cand', t('Candidates for tidying'), {
          count: s.cand.length + s.temp.length, head: filterSwitch('cand'),
          help: [
            t('Lists candidates and temporary nodes that are no longer needed.'),
            t('A temporary node is no longer needed when nothing in its branch has been updated for more than {days} days, or the date in its “{tag}” tag has passed.', { days: tempDays, tag: tagPath(memorySettings.dueTag) }),
            t('“To archive” marks a node to be archived.'),
            t('With “Tidy with AI…”, AI proposes how to sum up the branch, and accepting the proposal makes a knowledge node. You choose whether the originals stay on the map or move to the deep layer. “Tidy all with AI…” archives the originals of the branches whose proposals you accept.'),
          ],
          tip: t('Candidates are marked by you, or by AI when you ask'),
          empty: t('None now'),
          body: pageOf('candidates', [...s.cand, ...s.temp], (n) => {
            const temp = L.memOf(n) === L.V.TEMP;
            return nodeCard(n, temp ? t('Temporary, no longer needed') : L.stateName(L.V.CAND), kindColor(temp ? L.V.TEMP : L.V.CAND),
              [tidyAct(n, temp ? t('Temporary, no longer needed') : L.stateName(L.V.CAND)), sinkAct(n), clearMemAct(n)]);
          }),
          btns: [s.cand.length + s.temp.length ? act1(t('Tidy all with AI ({count})…', { count: s.cand.length + s.temp.length }), t('Asks AI to tidy up all candidates and temporary nodes no longer needed (choose them in the confirmation window)'),
            () => confirmTidy({ job: 'tidy-candidates', title: t('Tidy up all'), items: [...s.cand.map((node) => ({ node, kind: L.stateName(L.V.CAND) })), ...s.temp.map((node) => ({ node, kind: t('Temporary, no longer needed') }))], send: sendTidy })) : null,
          act1(t('Ask AI to choose candidates…'), t('AI marks candidates based on finished branches, temporary nodes, and contents (a confirmation window opens)'), askCand)],
        }),
        ...sec('done', t('Finished branches'), {
          count: s.done.length, help: t('Branches whose children are all finished according to the progress tag (not marked yet)'),
          tip: t('Only suggestions; nothing is marked automatically. To tidy up, use “Make candidate” or “Tidy with AI…”'),
          empty: t('None now'),
          body: pageOf('done', s.done, (n) => nodeCard(n, t('Done'), doneColor, [valBtn(n, L.V.CAND, t('Make candidate'), t('Mark as a candidate (Memory = candidate)')), tidyAct(n, t('Done')), sinkAct(n), keepAct(n)])),
          btns: s.done.length ? [act1(t('Make all candidates ({count})', { count: s.done.length }), t('Marks all branches listed here as candidates (Memory = candidate)'), () => act('batch', { ops: s.done.map((n) => ({ tool: 'set_meta', args: { id: n.id, attrs: { [L.TAG]: L.V.CAND } } })) })),
            act1(t('Tidy all with AI ({count})…', { count: s.done.length }), t('Asks AI to tidy up all finished branches (choose them in the confirmation window)'), () => confirmTidy({ job: 'tidy-finished', title: t('Tidy up finished branches'), items: s.done.map((node) => ({ node, kind: t('Done') })), send: sendTidy }))] : [],
        }),
        ...sec('know', t('Organize knowledge'), {
          count: s.know.length, head: filterSwitch('know'), help: t('Knowledge nodes (with Memory/Originals or Memory = established), largest first (many originals, a long note, or many children)'),
          tip: t('To combine by hand, select nodes and choose “Combine into knowledge…” in the context menu. Merge or split with “Open” of the knowledge'),
          empty: t('There is no knowledge yet. Make it with “Ask AI…” below or “Combine into knowledge…” in the context menu'),
          body: knowCards(s.know),
          btns: [knowledgeActions(s.know)],
        }),
      ];
    },
  });

  // ---------- Settings (what counts as finished, days for temporary nodes, when to split the deep files) ----------
  api.settingsPanel({
    render: ({ settings, save }) => {
      const c = conf(settings), done = S.locale === 'ja' ? L.DEFAULTS.doneValues : DONE_VALUES_ENGLISH;
      if (!settings.doneValues) c.doneValues = done;
      c.doneTag = tagPath(c.doneTag); c.dueTag = tagPath(c.dueTag);
      const field = (k, label, help, type = 'text', get = (v) => v) => h('label', { class: 'field' }, h('span', { class: 'flabel' }, label),
        h('input', { type, value: Array.isArray(c[k]) ? c[k].join(', ') : String(c[k]), onchange: (e) => save({ [k]: e.target.value === '' ? null : get(e.target.value) }) }),
        help ? h('span', { class: 'muted small' }, help) : null);
      const num = (v) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? x : null; };
      return h('div', {},
        h('div', { class: 'ds-title' }, t('Finished')),
        field('doneTag', t('Tag that shows progress'), t('Example: {example}', { example: tagPath(conf({}).doneTag) }), 'text', enteredTag),
        field('doneValues', t('Values that mean finished'), t('Separate with commas. Example: {example}', { example: done.join(', ') }), 'text', (v) => v.split(/[,、，]\s*/).map((x) => x.trim()).filter(Boolean)),
        h('div', { class: 'ds-title' }, t('Temporary nodes')),
        field('tempDays', t('Days until no longer needed'), t('Becomes a candidate if nothing in the branch is updated for this many days (or its due date passes)'), 'number', num),
        field('dueTag', t('Due date tag'), t('Example: {example} (YYYY-MM-DD)', { example: tagPath(L.DEFAULTS.dueTag) }), 'text', enteredTag),
        h('div', { class: 'ds-title' }, t('Files of the deep layer')),
        field('splitNodes', t('Split above (nodes)'), t('Beyond this, the records archived earliest are moved to another file'), 'number', num),
        field('splitBytes', t('Split above (bytes)'), t('Example: 1000000 (about 1 MB)'), 'number', num));
    },
  });

  api.on('doc', () => { deepInfo = null; drawBtn(); redrawTab(); });
  api.on('ui', (p) => {
    if (p && 'map' in p) {
      deepWin?.close();
      pages.clear(); deepInfo = null; filterBefore = null;
    }
    if (p && 'display' in p) updateDeepBackground();
    if (p && ('filter' in p || 'selection' in p)) redrawTab();
  });
  return () => deepWin?.close();
}

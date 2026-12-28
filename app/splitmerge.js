// Windows for splitting a node into several and for merging nodes into one. Both show the result before the button is
// pressed, calculated with the same functions as the tools split_node and merge_nodes (shared/splitmerge.js).
// While text is being edited, Alt+S and Alt+J split and join without a window (beginEdit in app/actions.js).
import { S, on, act, h, select, notify, tagText, tagValueText } from '/app/core.js';
import { choices, pickRow } from '/app/choices.js';
import { openDialog } from '/app/dialog.js';
import { setText } from '/app/textplace.js';
import { confirmAction } from '/app/window.js';
import { oneLine } from '/shared/model.js';
import { splitText, marksIn, joinTexts, mergeContents } from '/shared/splitmerge.js';
import { textFor } from '/shared/t.js';

const { t, tn } = textFor(import.meta.url);

const CUSTOM = 'custom', MARK = 'mark:';
const JOINERS = [['\n', t('Line break')], ['', t('Nothing')], [' ', t('Space')], [CUSTOM, t('Other characters…'), t('Insert characters that you enter')]];
// The characters entered for merging are kept in this browser, because they are often the same next time
const LAST_JOINER = 'mindmap.joiner';
const lastJoiner = () => { try { return localStorage.getItem(LAST_JOINER) || ''; } catch { return ''; } };
const keepJoiner = (v) => { try { localStorage.setItem(LAST_JOINER, v); } catch { /* The window works without it */ } };
const nameOf = (node) => oneLine(node.text, 40) || t('(no text)');

/** Window that follows changes of the map. nodes(): current nodes, or null if one is gone. draw(nodes) fills it in. */
function openLive({ nodes, draw, ...options }) {
  const off = on('doc', () => { const list = nodes(); if (list) draw(list); else dlg.close(); });
  const dlg = openDialog({ ...options, cls: 'sm-dialog', onClose: off });
  if (!dlg) { off(); return null; }
  draw(nodes());
  return dlg;
}
/** Replace the row of buttons and keep the focus on the pressed one */
function putChoices(holder, row) {
  const key = holder.contains(document.activeElement) ? document.activeElement.dataset.key : '';
  holder.replaceChildren(row);
  if (key) holder.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus();
}

export function openSplit(id) {
  const nodes = () => { const n = S.index.get(id)?.node; return n ? [n] : null; };
  const [first] = nodes(), map = S.ui.map;
  /** Ways to split this text: [value, name, description, pieces] */
  const ways = (text) => [
    ['line', t('Line breaks'), t('Each line becomes a node'), splitText(text, 'line')],
    ['sentence', t('Sentences'), t('Split at the end of each sentence, following the rules of the language. The marks stay.'), splitText(text, 'sentence')],
    ...marksIn(text).map((m) => [MARK + m, t('“{mark}”', { mark: m }), t('Split at this mark, which is removed'), splitText(text, 'mark', m)]),
  ];
  let by = ways(first.text).find((w) => w[3].length > 1)?.[0] || CUSTOM, parts = [];
  const row = h('div'), list = h('ol', { class: 'sm-list' }), count = h('b', { role: 'status' });
  const mark = h('input', { 'aria-label': t('Characters to split at'), placeholder: t('Example: /'), oninput: () => draw(nodes()) });
  const markRow = pickRow(t('Split at'), mark);
  const ok = h('button', { onclick: run });
  const dlg = openLive({
    id: 'split-node', title: t('Split node'), nodes, draw,
    note: S.index.get(id).parent ? t('The first part stays in this node with its tags, note, link, and children. The others become siblings below it.')
      : t('The first part stays in the root node with its tags, note, and link. The others become its first children.'),
    content: [row, markRow, count, list, h('div', { class: 'btns' }, h('button', { onclick: () => dlg.close() }, t('Cancel')), confirmAction(ok))],
  });
  if (dlg && by === CUSTOM) mark.focus();
  function draw([node]) {
    const found = ways(node.text);
    parts = by === CUSTOM ? splitText(node.text, CUSTOM, mark.value) : found.find((w) => w[0] === by)?.[3] || [];
    putChoices(row, pickRow(t('Separator'), choices('split', [
      ...found.map(([k, label, title, pieces]) => [k, t('{separator} → {count}', { separator: label, count: pieces.length }), title]),
      [CUSTOM, t('Other characters…'), t('Split at characters that you enter, which are removed')],
    ], by, (k) => { by = k; draw(nodes()); if (k === CUSTOM) mark.focus(); })));
    markRow.hidden = by !== CUSTOM;
    const many = parts.length > 1;
    setText(count, many ? tn('Result: {count} nodes', parts.length) : t('The text does not contain this separator'));
    list.replaceChildren(...(many ? parts : []).map((p, i) => h('li', {}, p, i ? null : h('span', { class: 'muted' }, t(' (this node)')))));
    setText(ok, many ? tn('Split into {count} nodes', parts.length) : t('Split'));
    ok.disabled = !many;
  }
  async function run() {
    const node = nodes()?.[0];
    if (!node || parts.length < 2) return;
    const r = await act('split_node', { map, id, parts, expect: { text: node.text } });
    if (!r) return;
    dlg.close();
    if (S.ui.map === map) select(r.ids);
  }
}

/** What moves to the remaining node, and what disappears */
function mergeReport({ moved, lost, linesLost }) {
  const parts = [
    moved.children && tn('{count} children', moved.children),
    moved.tags.length && t('tags: {names}', { names: moved.tags.map((k) => String(tagText(k))).join(', ') }),
    moved.notes && tn('{count} notes', moved.notes),
    moved.comments && tn('{count} comments to AI', moved.comments),
  ].filter(Boolean);
  const label = (x) => (x.kind === 'tag' ? tagText(x.key) : x.kind === 'link' ? t('Link') : t('Node color'));
  const show = (x, v) => oneLine(String(x.kind === 'tag' ? tagValueText(x.key, v) : v), 60);
  return [
    parts.length ? h('div', {}, t('Also moved: '), parts.map((p, i) => [i ? ' · ' : '', p])) : null,
    lost.length || linesLost ? h('div', { class: 'sm-lost' },
      h('b', {}, t('⚠ These values disappear')),
      h('ul', {}, lost.map((x) => h('li', {}, t('{name}: “{lost}” (keeps “{kept}”)', { name: String(label(x)), lost: x.drop.map((v) => show(x, v)).join('” “'), kept: show(x, x.keep) }))),
        linesLost ? h('li', {}, tn('{count} relation lines between these nodes', linesLost)) : null)) : null,
  ].filter(Boolean);
}

/** ids: nodes to merge. The uppermost one in the map remains */
export function openMerge(ids) {
  const wanted = new Set(ids), order = [...S.index.keys()].filter((id) => wanted.has(id));
  if (order.length < 2) { notify(t('Select two or more nodes to merge'), 'info'); return; }
  const nodes = () => { const list = order.map((id) => S.index.get(id)?.node); return list.every(Boolean) ? list : null; };
  const map = S.ui.map;
  let joiner = '\n';
  const own = h('input', { 'aria-label': t('Characters to insert'), value: lastJoiner(), placeholder: t('Example: /'), oninput: () => draw(nodes()) });
  const ownRow = pickRow(t('Insert'), own), between = () => (joiner === CUSTOM ? own.value : joiner);
  const row = h('div'), result = h('div', { class: 'sm-text' }), report = h('div', { class: 'sm-report' });
  const dlg = openLive({
    id: 'merge-nodes', title: tn('Merge {count} nodes', order.length), nodes, draw,
    note: t('Everything moves to the uppermost node, “{node}”.', { node: String(nameOf(nodes()[0])) }),
    content: [row, ownRow, h('b', {}, t('Result')), result, report,
      h('div', { class: 'btns' }, h('button', { onclick: () => dlg.close() }, t('Cancel')), confirmAction(h('button', { onclick: run }, t('Merge'))))],
  });
  function draw(list) {
    putChoices(row, pickRow(t('Between texts'), choices('merge', JOINERS, joiner, (v) => { joiner = v; draw(nodes()); if (v === CUSTOM) own.focus(); })));
    ownRow.hidden = joiner !== CUSTOM;
    result.textContent = joinTexts(list.map((n) => n.text), between());
    report.replaceChildren(...mergeReport(mergeContents(list, S.doc.relations)));
  }
  async function run() {
    const list = nodes();
    if (!list) return;
    const r = await act('merge_nodes', { map, ids: order, separator: between(), expect: Object.fromEntries(list.map((n) => [n.id, n.text])) });
    if (!r) return;
    if (joiner === CUSTOM) keepJoiner(own.value);
    dlg.close();
    if (S.ui.map === map) select([r.id]);
  }
}

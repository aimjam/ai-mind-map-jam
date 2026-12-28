// Comments to AI (plugins/comments/): send dialog, sending at once, and preset editor.
// Adding a comment does not send it. Comments collect as unsent drafts.
// The send dialog prevents accidental sending:
// - One key is not enough. Only its button or Ctrl+Enter sends, not Enter alone.
// - It shows the exact text, and the receiving AI can be changed.
// - The button is disabled for a moment after opening, so that a double-click does not send.
// - Sent comments disappear, and Ctrl+Z restores them.
// Exception: Ctrl+Shift+Enter in the comment field sends at once without the dialog. This is always available.
import { S, on, act, select, setUI, emit, h, keyHints, notify, commentedAll, commentCount, commentPresets, defaultPresets, toggleTagFilter, service } from '/app/core.js';
import { oneLine, walk, COMMENT_KINDS, attrValueText } from '/shared/model.js';
import { composeRequest, tag, textTag, nodeRefs, intentName, localizedCommentLabel, nodeTag, pathOf, messageWord, NODE_RULE } from '/app/aimessage.js';
import { pasteToAgent, agentReady, defaultAgent } from '/app/panels/terminal.js';
import { askConfirm, openDialog } from '/app/dialog.js';
import { confirmAction } from '/app/window.js';
import { togglePointMode } from './pointmode.js';
import { REQUEST_FROM_COMMENTS, PART_PREFIX } from '/shared/reserved.js';
import { textFor } from '/shared/t.js';

const { t: localized, tn } = textFor(import.meta.url);
const commentsSendGroupKindLabels = {
  boundary: localized('boundary'),
  summary: localized('summary'),
  set: localized('set'),
};
const commentsSendRoleLabels = {
  readme: localized('README'),
  skill: localized('skill'),
  source: localized('source material'),
  internal: localized('internal file'),
  program: localized('external program'),
};
const presetTargetLabels = {
  node: localized('nodes'),
  group: localized('groups'),
  attr: localized('tags and attributes'),
  ref: localized('references'),
  ui: localized('screen controls'),
  value: localized('tag values'),
};



/** Nodes that have the tag or one below it ("name/…"). */
export function nodesWithAttr(key) {
  const out = [];
  if (S.doc) walk(S.doc.root, (n) => { if (Object.keys(n.meta.attrs).some((k) => k === key || k.startsWith(key + '/'))) out.push(n); });
  return out;
}

/** Heading of a target, shared by the send dialog and pop-up windows. */
export function targetLabel(t) {
  if (t.kind === 'node') return { icon: '🔹', name: oneLine(t.name, 50), sub: pathOf(t.id) };
  if (t.kind === 'group') return { icon: '🟧', name: t.name, sub: localized('Group ({kind}, {count} nodes)', { kind: commentsSendGroupKindLabels[(t.obj?.kind || 'set')], count: t.obj?.nodeIds?.length ?? 0 }) };
  if (t.kind === 'attr') return { icon: '🏷', name: t.name, sub: localized('Tag or attribute ({count} nodes)', { count: nodesWithAttr(t.id).length }) };
  if (t.kind === 'ui') return { icon: '🖱', name: oneLine(t.name, 60), sub: localized('Screen control') };
  return { icon: t.obj?.kind === 'folder' ? '📁' : '📄', name: t.name, sub: (t.obj?.internal ? localized('Internal file ({role})') : localized('Reference ({role})')).with({ role: t.obj?.role ? commentsSendRoleLabels[t.obj.role] : '' }) };
}

/** Describe a target with tags, including what the AI needs to identify it. Always pass map text through esc or attr. */
function describe(t, seen) {
  if (t.kind === 'node') return nodeTag(t.obj, seen);
  if (t.kind === 'group') {
    const g = t.obj, nodes = g.nodeIds.map((id) => S.index.get(id)?.node).filter(Boolean);
    return tag('group', { id: g.id, name: g.name, kind: commentsSendGroupKindLabels[g.kind] || g.kind, nodes: nodes.length }, [
      g.note ? textTag('note', {}, oneLine(g.note, 120)) : '',
      nodes.length ? tag('members', {}, [nodeRefs(nodes)]) : '',
    ]);
  }
  if (t.kind === 'attr') {
    const nodes = nodesWithAttr(t.id), def = S.doc.schema.attrs[t.id] || {};
    const vals = [...new Set(nodes.map((n) => n.meta.attrs[t.id]).filter((v) => v !== undefined && v !== true).map(attrValueText))];
    return tag('tag-target', { name: t.id, type: def.type, nodes: nodes.length, about: localized('Request for all nodes carrying this tag. To list them, use filter tags with query_nodes.') }, [
      vals.length ? vals.slice(0, 10).map((v) => textTag('value', {}, oneLine(v, 40))).join(' ') : '',
      nodes.length ? tag('members', {}, [nodeRefs(nodes)]) : '',
    ]);
  }
  if (t.kind === 'ui') {
    // Screen item (part of the app, not map data): describe its place, name, and value when the comment was added.
    // Comment mode records these for each item, and each becomes its own tag.
    const a = [...t.comments].reverse().find((c) => c.about)?.about;
    if (!a || typeof a !== 'object') return tag('screen-item', { where: t.id });
    return tag('screen-item', { where: a.where, item: a.item }, [
      a.part ? textTag('part', {}, a.part) : '',
      'value' in a ? textTag('value', { lines: a.lines > 1 ? a.lines : '', shown: a.lines > 20 ? 20 : '' }, a.value) : '',
      a.tooltip ? textTag('tooltip', {}, a.tooltip) : '',
      a.placeholder ? textTag('placeholder', {}, a.placeholder) : '',
      a.windowNote ? textTag('window-note', {}, a.windowNote) : '',
      a.node ? textTag('selected-node', { id: a.node.id }, a.node.text) : '',
      a.code ? textTag('code-hint', {}, a.code) : '',
      ...(a.texts || []).map(({ en, ...place }) => textTag('display-text', place, en)),
    ]);
  }
  const r = t.obj;
  // Program: add the run settings, the latest result, and the location of the guide, from the runner plugin. Its
  // error text comes from an external program, so pass it through esc.
  let brief = [];
  if (r.role === 'program') { try { brief = service('runner')?.aiBrief?.(r.id) || []; } catch { /* Send even if these are unavailable */ } }
  const sel = (S.ui.selection || []).map((id) => S.index.get(id)?.node).filter(Boolean);
  return tag('ref', { id: r.id, title: r.title, role: commentsSendRoleLabels[r.role] || r.role, kind: r.internal ? localized('internal file') : r.kind === 'folder' ? localized('folder') : localized('file'), path: r.internal ? `maps/${S.ui.map}.data/${r.path}` : r.path, read: localized('Read with read_ref (id) or directly. Run backup_file before making changes.') }, [
    r.description ? textTag('description', {}, oneLine(r.description, 200)) : '',
    brief.length ? textTag('status', {}, brief.join('\n')) : '',
    sel.length ? tag('selected', { about: localized('Nodes selected by the user when sending this request (for reference)') }, [nodeRefs(sel, 5)]) : '',
  ]);
}

/**
 * Tag for a comment. A comment on a tag value gets a value-of attribute, and one on a file in a folder gets a file
 * attribute (partPrefix in shared/reserved.js).
 */
function commentTag(c) {
  const m = PART_PREFIX.exec(c.text);
  return textTag('comment', { intent: intentName(c.intent), file: m?.[1] || '', 'value-of': m?.[2] || '' }, m ? c.text.slice(m[0].length) : c.text);
}

/**
 * Build the text for the AI in the shared request format (app/aimessage.js).
 * Nodes with the same comment (text and type) are combined into one request.
 */
export function composeComments(overall = '', items = commentedAll()) {
  const n = items.reduce((s, x) => s + x.comments.length, 0);
  const kinds = COMMENT_KINDS.map((k) => [k, items.filter((x) => x.kind === k).length]).filter(([, c]) => c).map(([k, c]) => `${presetTargetLabels[k]} ${c}`).join(' · ');
  const blocks = [], byKey = new Map(), seen = new Set();
  for (const t of items) {
    const key = t.kind === 'node' ? JSON.stringify(t.comments.map((c) => [c.intent || '', c.text])) : null;
    if (key !== null && byKey.has(key)) { byKey.get(key).targets.push(t); continue; }
    const b = { targets: [t], comments: t.comments };
    blocks.push(b);
    if (key !== null) byKey.set(key, b);
  }
  return composeRequest({
    from: messageWord(REQUEST_FROM_COMMENTS), count: localized('{value1} · {value2} comments', { value1: (kinds), value2: (n) }),
    intents: items.flatMap((t) => t.comments.map((c) => c.intent || '')),
    rules: [localized('Sending clears drafts from list_comments. Use get_node with an ID to read node details.'),
      ...(items.some((t) => t.kind === 'node') ? [NODE_RULE] : []),
      ...(items.some((t) => t.kind === 'ui') ? [localized('screen-item identifies a browser control. Its attributes and children describe the location, label, control type, value, and source hints. Consult AGENTS.md and the UI source. Use ui_set for settings. Ask with options before changing the program.')] : [])],
    overall,
    items: blocks.map((b, i) => tag('item', { n: i + 1 }, [
      b.targets.length === 1 ? describe(b.targets[0], seen) : tag('nodes', { about: localized('The request applies to each of these nodes') }, b.targets.map((t) => nodeTag(t.obj, seen))),
      ...b.comments.map(commentTag),
    ])),
  });
}

/** Show a target on the screen: select a node or the members of a group, filter by a tag, or open the references tab. */
export function showTarget(t) {
  if (t.kind === 'node') { select([t.id]); emit('cmd', { name: 'focus', id: t.id }); }
  else if (t.kind === 'group') { setUI({ leftOpen: true, leftTab: 'groups' }); if (t.obj?.nodeIds?.length) { select(t.obj.nodeIds); emit('cmd', { name: 'focus', id: t.obj.nodeIds[0] }); } }
  else if (t.kind === 'attr') { if (!(S.ui.filter?.tags || []).includes(t.id)) toggleTagFilter(t.id); setUI({ selection: [] }); }
  else if (t.kind === 'ui') notify(localized('Screen item: ') + t.id, 'info');
  else setUI({ leftOpen: true, leftTab: 'refs' });
}

/**
 * Copy of what is sent, taken when the button is pressed. The text to send and the comments to remove afterwards both
 * come
 * from this copy (comments added meanwhile, by the user, AI, or another window, were not sent and stay).
 *
 */
function snapshot() {
  const items = commentedAll().map((x) => ({ ...x, comments: [...x.comments] }));
  return { map: S.docMapName || S.ui.map, items, n: items.reduce((s, x) => s + x.comments.length, 0) };
}
let sending = false; // Sending is in progress (prevents sending twice)
/** Send the copy and remove only what was sent (one undo). { ok, reason, cleared } */
async function sendSnapshot({ map, items }, agent, overall, submit) {
  if (sending) return { ok: false, reason: localized('Sending is still in progress') };
  sending = true;
  try {
    const r = pasteToAgent(agent, composeComments(overall, items), { submit });
    if (!r.ok) return r;
    const done = await act('clear_comments', { map, targets: items.map((x) => ({ kind: x.kind, id: x.id, commentIds: x.comments.map((c) => c.id) })) });
    if (!done) notify(localized('The comments were sent to AI but could not be removed. Sending again would send them twice, so remove the sent ones with ×.'), 'warn');
    return { ok: true, cleared: !!done };
  } finally { sending = false; }
}
// ---------- Sending at once, without the dialog (Ctrl+Shift+Enter in the comment field, always available) ----------
/** Whether sending at once is available (always). Used for the hints and keys of app/commentbox.js. */
export const quickSendOn = () => true;
/**
 * Send all comments without the dialog. Opens the dialog if sending is impossible, for example because the AI is not
 * running.
 */
export async function quickSend() {
  togglePointMode(false); // Sending means that commenting is finished, so end comment mode
  if (sending) return;
  const snap = snapshot(), { items, n } = snap;
  if (!n) { notify(localized('There are no comments to send'), 'info'); return; }
  const agent = defaultAgent(), noEnter = localStorage.getItem('cmNoEnter') === '1';
  const r = await sendSnapshot(snap, agent, '', !noEnter);
  if (!r.ok) { notify(r.reason + localized(' (opening review)'), 'warn'); openSendDialog(); return; }
  setUI({}, { type: 'comments_sent', count: n, nodes: items.filter((x) => x.kind === 'node').length, targets: items.length, agent, quick: true });
  if (r.cleared) notify(localized('⚡ {value1} comments {value2}. Press Ctrl+Z to restore the drafts.', { value1: (n), value2: (noEnter ? localized('inserted in the AI prompt') : localized('sent')) }), 'success');
}

export function openSendDialog({ overall: presetOverall = '' } = {}) {
  togglePointMode(false); // End comment mode, so that the dialog can be used
  if (document.getElementById('cm-send')) return;
  if (!commentCount()) { notify(localized('There are no comments to send. Add a draft with 💬+ or @ on a node, or 💬 on a group, tag, or reference.'), 'info'); return; }
  const agents = Object.entries(S.config.agents || {});
  const isShell = (id) => id === 'shell';
  let agent = !isShell(S.ui.agent) && S.config.agents?.[S.ui.agent] ? S.ui.agent : (agents.find(([id]) => !isShell(id)) || agents[0])?.[0];
  const initialAgent = agent;
  let noEnter = localStorage.getItem('cmNoEnter') === '1';
  const overall = h('textarea', { rows: 2, value: presetOverall, placeholder: localized('Overall instructions (optional)') , oninput: () => drawPreview() });
  const initialOverall = overall.value;
  const list = h('div', { class: 'cm-review' });
  const preview = h('pre', { class: 'cm-preview' });
  const status = h('span', { class: 'muted grow' });
  const sendBtn = h('button', { disabled: true, onclick: () => doSend() });
  let d = null; // Common dialog (app/dialog.js)
  const close = () => d?.close();
  const drawPreview = () => { preview.textContent = composeComments(overall.value); };
  function draw() {
    const items = commentedAll(), n = commentCount();
    if (!n) { close(); return; }
    list.replaceChildren(...items.map((t) => {
      const lb = targetLabel(t);
      return h('div', { class: 'cm-node kind-' + t.kind },
        h('button', { class: 'linklike cm-title', title: localized('Show this item in the map'), onclick: () => showTarget(t) }, h('span', { class: 'cm-kind' }, lb.icon), h('b', {}, lb.name), h('span', { class: 'muted' }, '　' + lb.sub)),
        t.comments.map((c) => h('div', { class: 'cm-row' }, h('span', { class: 'cm-text' }, localizedCommentLabel(c)), h('button', { class: 'mini', title: localized('Remove this comment'), onclick: () => act('remove_comment', { kind: t.kind, id: t.id, commentId: c.id }) }, '×'))));
    }));
    const ready = agentReady(agent);
    sendBtn.textContent = noEnter ? tn('Insert {count} comments', n) : tn('Send to AI ({count} comments)', n);
    status.textContent = ready ? '' : localized('Open the AI\'s terminal tab to start it before sending.');
    status.classList.toggle('warn', !ready);
    drawPreview();
  }
  async function doSend() {
    if (sendBtn.disabled || sending) return;
    const snap = snapshot(), { items, n } = snap;
    if (!n) return;
    const sent = sendSnapshot(snap, agent, overall.value, !noEnter); // Pasting happens here at once. If it fails, stay open. Otherwise close, and then wait for the cleanup
    sendBtn.disabled = true;
    const r = await sent;
    sendBtn.disabled = false;
    if (!r.ok) { notify(r.reason, 'warn'); draw(); return; }
    close();
    setUI({}, { type: 'comments_sent', count: n, nodes: items.filter((x) => x.kind === 'node').length, targets: items.length, agent });
    if (r.cleared) notify(noEnter ? localized('Inserted {value1} comments in the AI prompt. Review the message and press Enter to send. Ctrl+Z restores the drafts.', { value1: (n) }) : localized('Sent {value1} comments to AI. Press Ctrl+Z to restore the drafts.', { value1: (n) }), 'success');
  }
  d = openDialog({ id: 'cm-send', cls: 'cm-dialog', title: localized('Review comments before sending'), modal: true,
    hasDraft: () => overall.value !== initialOverall || agent !== initialAgent,
    note: localized('Review the comments and remove any you don\'t want to send. Use Ctrl+Z to restore the drafts after sending.'),
    onClose: () => off(),
    content: [
      list,
      overall,
      h('details', {}, h('summary', {}, localized('Preview the message')), preview),
      h('div', { class: 'list-row cm-opts' },
        h('label', { class: 'check' }, localized('Send to'),
          h('select', { onchange: (e) => { agent = e.target.value; draw(); } }, agents.map(([id, def]) => h('option', { value: id, selected: id === agent }, def.label || id)))),
        h('label', { class: 'check', title: localized('Insert the message in the terminal. Press Enter to send it.') },
          h('input', { type: 'checkbox', checked: noEnter, onchange: (e) => { noEnter = e.target.checked; localStorage.setItem('cmNoEnter', noEnter ? '1' : '0'); draw(); } }), localized('Insert without sending (press Enter yourself)'))),
      h('div', { class: 'list-row' },
        h('button', { class: 'danger', title: localized('Delete all drafts without sending'), onclick: async () => {
          const map = S.ui.map;
          if (await askConfirm(localized('Delete all comments'), localized('Delete all drafts without sending? Press Ctrl+Z to restore them.'), localized('Delete all'))) act('clear_comments', { map });
        } }, localized('Delete all')),
        status,
        h('button', { onclick: close }, localized('Cancel')), confirmAction(sendBtn))] });
  const off = on('doc', draw);
  draw();
  overall.focus();
  setTimeout(() => { sendBtn.disabled = false; }, 700); // Keep the click that opened the dialog from sending
}

const linesOf = (s) => String(s).split('\n').map((x) => x.trim()).filter(Boolean);

/** Preset editor, one per line. */
export function editPresets(kind = 'node') {
  if (document.getElementById('cm-presets')) return;
  const ta = h('textarea', { rows: 12 }, commentPresets(kind).join('\n'));
  const initial = ta.value;
  let saving = false;
  let d = null; // Common dialog (app/dialog.js)
  const close = () => d?.close();
  const save = async (list) => {
    if (saving) return;
    saving = true;
    try {
      const r = await act('set_comment_presets', { kind, presets: list });
      if (r) { close(); notify(localized('Saved comment presets'), 'success'); }
    } finally { saving = false; }
  };
  // Explanation of the format. The types mean the same as in COMMENT_INTENTS (shared/model.js) and for the AI.
  const guide = h('div', { class: 'cm-preset-guide' },
    h('div', {}, localized('Format: '), h('b', {}, localized('[intent marker] emoji request text')), h('span', { class: 'muted' }, localized(' · Example: [Edit] 🧩 Find and add missing items'))),
    keyHints([[`[${intentName('ask')}]`, localized('Answer the question without editing the map')], [`[${intentName('edit')}]`, localized('Edit the map and show the change')], [`[${intentName('check')}]`, localized('Inspect and report. Ask before changing anything.')], [`[${intentName('ok')}]`, localized('Acknowledgment with no action')], [localized('No marker'), localized('Infer the intent from the request')]]),
    h('div', { class: 'muted' }, localized('Say what you want changed, where, and how. For example, “Add child nodes for the missing items.” Emoji help distinguish the buttons and are optional.')));
  d = openDialog({ id: 'cm-presets', cls: 'cm-dialog', title: localized('Comment presets for {value1}', { value1: presetTargetLabels[kind] }),
    hasDraft: () => ta.value !== initial, isBusy: () => saving,
    note: localized('Enter one preset per line. Buttons follow this order, and Alt+1 through Alt+0 toggle the first ten. Presets are saved with the map.'),
    content: [
      ta,
      guide,
      h('div', { class: 'list-row' },
        h('button', { title: localized('Restore the built-in presets'), onclick: () => { ta.value = defaultPresets(kind).join('\n'); } }, localized('Restore defaults')),
        h('span', { class: 'grow' }),
        h('button', { onclick: close }, localized('Cancel')),
        confirmAction(h('button', { onclick: () => save(linesOf(ta.value)) }, localized('Save'))))] });
  ta.focus();
}

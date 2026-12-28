// Comments to AI (plugins/comments/): how comments are stored for each kind of target, and the window or editor
// section that holds the field.
// The field itself (input, keys, guidance, presets, existing comments) is only in the shared part app/commentbox.js.
// This file only decides what a comment is attached to. Targets:
// { kind: 'node' }: all selected nodes. Selecting other nodes changes the target. Arrow keys in an empty field go to
// the next node
// { kind: 'group' | 'attr' | 'ref', id }: a group, a tag (all nodes with it), or a reference (file, program, internal
// file)
// { kind: 'value', nodeId, key }: a tag value of a node (long text editor). partPrefix.value is put before the text
// sent to the AI
// { kind: 'file', base, name }: a file in a folder (Files view). Stored on base (the reference or linking node of the
// folder) with partPrefix.file in front
// { kind: 'ui', id, label, about }: a screen item clicked in comment mode (pointmode.js). id = its place, about = its
// state when the comment was added
import { S, h, act, views, selectedNodes, notify, commentCount, tagPath } from '/app/core.js';
import { openPopover, closePicker } from '/app/pickers.js';
import { commentBox } from '/app/commentbox.js';
import { oneLine, commentTarget, linkName } from '/shared/model.js';
import { openSendDialog, editPresets, quickSend, quickSendOn } from './send.js';
import { partPrefix } from '/shared/reserved.js';
import { textFor } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);
/** Text in front of a comment on a part of its target, so that AI knows which tag value or file it is about. */
const PREFIX = { value: (t) => partPrefix.value(t.key), file: (t) => partPrefix.file(t.name) };
/**
 * Where the comment is stored (the node for a tag value; the reference or linking node of the folder for a file in a
 * folder)
 */
const baseOf = (t) => (t.kind === 'value' ? { kind: 'node', id: t.nodeId } : t.kind === 'file' ? t.base : t);

const ROLE_NAME = { program: localized('Program'), internal: localized('Internal file') };
/** Text put before comments on a tag value, which tells the AI which value is meant (see AGENTS.md) */

/** Name of the target, for window headings and lists of comments */
export function targetName(t) {
  if (t.kind === 'node') { const nodes = selectedNodes(); return nodes.length > 1 ? localized('Selected nodes ({value1})', { value1: (nodes.length) }) : localized('“{value}”', { value: oneLine(nodes[0]?.text || '', 22) }); }
  if (t.kind === 'value') { const n = S.index.get(t.nodeId)?.node; return localized('Value of “{value2}” on “{value1}”', { value1: (oneLine(n?.text || '', 16)), value2: tagPath(t.key) }); }
  if (t.kind === 'file') return localized('File “{name}”', { name: oneLine(linkName(t.name), 30) });
  if (t.kind === 'ui') return localized('Screen item “{value1}”', { value1: (oneLine(t.label || t.id, 30)) });
  const x = S.doc ? commentTarget(S.doc, t.kind, t.id) : null;
  const name = oneLine(x?.name || t.id, 22);
  if (t.kind === 'group') return localized('Group “{name}”', { name });
  if (t.kind === 'attr') return localized('Tag “{name}”', { name });
  return localized('{kind} “{name}”', { kind: ROLE_NAME[x?.obj?.role] || (x?.obj?.internal ? localized('Internal file') : localized('Reference')), name });
}
/** Placeholder of the field. Keep it short, since the guidance is below the field */
function placeholderOf(t) {
  if (t.kind === 'node') return localized('Write a comment');
  if (t.kind === 'value') return localized('Request about this value, for example Explain this');
  if (t.kind === 'group') return localized('Request about this group');
  if (t.kind === 'attr') return localized('Request about all nodes with this tag');
  if (t.kind === 'ui') return localized('Request about this control, for example What does this do?');
  const role = S.doc ? commentTarget(S.doc, 'ref', t.id)?.obj?.role : null;
  return role === 'program' ? localized('Request about this program, for example Fix the error') : localized('Request about this reference, for example Map chapter 2');
}
const presetsKindOf = (t) => (t.kind === 'file' ? 'ref' : t.kind);
/** Whether the target of the comment still exists */
const alive = (t) => t.kind === 'node' || t.kind === 'value' || !!(S.doc && commentTarget(S.doc, baseOf(t).kind, baseOf(t).id));

/** Storage for each kind of target (store of commentBox) */
export function storeFor(t) {
  if (t.kind === 'node') {
    const ids = () => S.ui.selection || [];
    return {
      items: () => {
        const nodes = selectedNodes(), by = new Map();
        for (const n of nodes) for (const c of n.comments || []) { if (!by.has(c.text)) by.set(c.text, { intent: c.intent, refs: [] }); by.get(c.text).refs.push({ id: n.id, commentId: c.id }); }
        return [...by.entries()].map(([text, { intent, refs }]) => ({ text, intent, note: nodes.length > 1 ? localized('Count: {value1}', { value1: (refs.length) }) : '', remove: () => act('batch', { ops: refs.map((r) => ({ tool: 'remove_comment', args: r })) }) }));
      },
      add: (text, intent) => act('comment_node', { ids: ids(), text, intent }),
      toggle: (text, intent) => act('comment_node', { ids: ids(), text, intent, toggle: true }),
      has: (text) => { const nodes = selectedNodes(); return nodes.length > 0 && nodes.every((n) => (n.comments || []).some((c) => c.text === text)); },
    };
  }
  const base = baseOf(t), pre = PREFIX[t.kind]?.(t) || '', to = { kind: base.kind, id: base.id };
  const get = () => (S.doc ? commentTarget(S.doc, base.kind, base.id)?.get() || [] : []).filter((c) => c.text.startsWith(pre));
  return {
    items: () => get().map((c) => ({ text: c.text.slice(pre.length), intent: c.intent, remove: () => act('remove_comment', { ...to, commentId: c.id }) })),
    add: (text, intent) => act('comment_node', { ...to, text: pre + text, intent, about: t.about }),
    toggle: (text, intent) => act('comment_node', { ...to, text: pre + text, intent, about: t.about, toggle: true }),
    has: (text) => get().some((c) => c.text === pre + text),
  };
}

/**
 * Build the comment field for a target, used in both the window and editor sections.
 * close: closes the container before moving on to sending. before: called before adding, to save unfinished text in
 * an editor
 */
export function composerFor(t, { close = () => {}, before = null } = {}) {
  const total = () => commentCount();
  return commentBox(storeFor(t), {
    presetsKind: presetsKindOf(t),
    editPresets,
    placeholder: placeholderOf(t),
    listLabel: () => localized('Comments on {value1}', { value1: (targetName(t)) }),
    before,
    onSend: () => { close(); openSendDialog(); },
    onQuickSend: () => { close(); quickSend(); },
    quickOn: quickSendOn,
    quickCount: total, // Number of drafts that are sent together when sending at once (including those of this target)
    onNavigate: t.kind === 'node' ? (dir) => views.get(S.ui.view)?.navigate?.(dir, false) : null,
    foot: () => [
      h('span', { class: 'muted grow' }, total() ? localized('Drafts: {value1} total. Send them together to AI.', { value1: (total()) }) : t.kind === 'node' ? localized('Click another node to comment on it') : localized('Send this with the other drafts')),
      total() ? h('button', { class: 'mini send', title: localized('Review the comments before sending them together'), onclick: () => { close(); openSendDialog(); } }, localized('Review and send…')) : null,
    ],
  });
}

/**
 * Comment window, the same for every target. For nodes, it is near the selected node, and the target follows the
 * selection
 */
export function openComments(anchor, t = { kind: 'node' }) {
  if (!alive(t)) { notify(localized('The comment target could not be found'), 'warn'); return; }
  openPopover(anchor, t.kind === 'node' ? localized('Comments for AI') : localized('Comments for AI ({value1})', { value1: (targetName(t)) }), (body) => {
    const box = composerFor(t, { close: () => closePicker() });
    body.append(box.el);
    setTimeout(() => box.focus(), 0);
    return () => { if (!alive(t)) { closePicker(); return; } box.refresh(); };
  }, t.kind === 'node' ? { cls: 'comment-picker' } : { cls: 'comment-picker', free: true });
}
/** Earlier names (comments on nodes; comments on groups, tags, and references). Both open the same window */
export const openCommentPicker = (anchor) => openComments(anchor, { kind: 'node' });
export const openTargetComments = (anchor, target) => openComments(anchor, target);

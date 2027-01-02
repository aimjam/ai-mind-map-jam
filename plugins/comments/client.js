// Comments to AI (browser part): add unsent comments to nodes, groups, tags, and references, and send them together
// after checking.
// They are added to fixed places of the app through its extension points (app/core.js). In maps where the plugin is
// off, none appear, but the data stays:
// the 💬N mark and the button above nodes, the section in the right panel, the button for several nodes,
// 💬 on rows of groups, tags, and references, the @ key, the context menu, 💬 in the toolbar, the send button in the
// terminal header,
// the comment button in the long text window, the send dialog for the new map screen (api.service('comments')),
// and comment mode (💬 in the toolbar or Ctrl+@), which adds a comment to the clicked part of the screen
// (pointmode.js).
// send.js has the send dialog, sending at once, and the preset editor. pickers.js has the comment window. server.js
// has the tools for AI agents.
import { openSendDialog, editPresets, quickSend } from './send.js';
import { openCommentPicker, openComments, openTargetComments, composerFor } from './pickers.js';
import { localizedCommentLabel as label } from '/app/aimessage.js';
import { togglePointMode, setPointModeListener, pointing } from './pointmode.js';
import { tagPath } from '/app/core.js';
import { setAttr, setText } from '/app/textplace.js';
import { icon } from '/app/icons.js';
import { textFor } from '/shared/t.js';

const { t: localized, tn } = textFor(import.meta.url);

export default function (api) {
  const { S, h, act, select, commentsOf, commentCount, keyHints } = api; // commentsOf(kind, id): comments of the target (app/core.js)
  const stop = (e) => e.stopPropagation();
  /** Select the node, unless it is among several selected ones, and open the comment window beside it. */
  const openFor = (e, id) => {
    e.stopPropagation();
    const anchor = e.currentTarget.closest('[data-id]') || e.currentTarget;
    if (!(S.ui.selection || []).includes(id) || S.ui.selection.length > 1) select([id]);
    openCommentPicker(anchor);
  };

  // ---------- 💬N on nodes (map and outline, after the chips and before 📝) ----------
  api.decorate({
    id: 'cmark', where: 'marks',
    match: (n) => !!n.comments?.length,
    key: (n) => (n.comments?.length ? n.comments.map((c) => c.id).join(',') + ':' + n.comments.map((c) => c.text).join('\u0002') : ''),
    render: (n) => h('span', { class: 'cmark', title: localized('Draft comments for AI:\n') + n.comments.map((c) => '• ' + label(c)).join('\n') + localized('\nClick to edit'), onpointerdown: stop, onclick: (e) => openFor(e, n.id) }, icon('comment'), h('b', {}, n.comments.length)),
  });
  // ---------- Button above a node, shown or hidden with the node buttons on the Display tab ----------
  api.nodeButton({ id: 'comment', label: icon('commentAdd'), title: localized('Draft a comment for AI (@) to send later'), name: localized('+ 💬 Comment'), setting: 'btnComment', run: (anchor) => openCommentPicker(anchor) });
  // ---------- @ key and context menu ----------
  api.key({ id: 'comment', keys: ['@', '＠'], run: () => openCommentPicker() });
  api.menuItem({ id: 'comment', label: localized('Draft a comment for AI… (@)'), run: () => openCommentPicker() });
  api.menuItem({ id: 'send', label: localized('Send draft comments to AI…'), when: () => commentCount() > 0, run: () => openSendDialog() });

  // ---------- Right panel: comments of the selected node, before the groups ----------
  api.registerInspectorSection({
    id: 'comments', before: 'groups',
    title: [localized('Draft comments for AI'), h('button', { class: 'mini add', 'data-key': 'cm-add', title: localized('Draft a comment for AI (@) to send later'), onclick: (e) => openCommentPicker(e.currentTarget) }, localized('+ 💬 Add'))],
    render: (n, box) => box.append(...(n.comments?.length
      ? n.comments.map((c) => h('div', { class: 'cm-row' }, h('span', { class: 'cm-text' }, label(c)), h('button', { class: 'mini', title: localized('Delete'), onclick: () => act('remove_comment', { id: n.id, commentId: c.id }) }, '×')))
      : [h('p', { class: 'muted' }, localized('No drafts yet. Use 💬 Send comments to send them together.'))])),
  });
  // Button in the right panel for several nodes
  api.barItem({ id: 'multi', where: 'multi', render: () => h('button', { 'data-key': 'cm-add', onclick: (e) => openCommentPicker(e.currentTarget) }, localized('+ 💬 Comment')) });

  // ---------- 💬 and existing comments on rows of groups, tags, and references ----------
  const TITLE = {
    group: localized('Draft an AI request about this group. Use 💬 Send comments to send it with the other drafts.'),
    ref: localized('Draft an AI request about this reference. Use 💬 Send comments to send it with the other drafts.'),
  };
  api.targetAction({
    id: 'comments',
    button: (t) => {
      const list = commentsOf(t.kind, t.id), n = list.length;
      const title = TITLE[t.kind] || localized('Draft an AI request about all nodes with “{value1}”{value2}. Use 💬 Send comments to send it.', { value1: tagPath(t.id), value2: (String(t.id).includes('/') ? '' : localized(' (including nested tags)')) });
      // data-cm-*: lets comment mode (pointmode.js) recognize the target of this row
      return h('button', { class: 'mini add' + (n ? ' has-cm' : ''), 'data-cm-kind': t.kind, 'data-cm-id': t.id, 'data-cm-name': t.kind === 'group' ? (S.doc?.groups || []).find((g) => g.id === t.id)?.name || t.id : t.kind === 'ref' ? (S.doc?.refs || []).find((r) => r.id === t.id)?.title || t.id : t.id, title, onclick: (e) => openTargetComments(e.currentTarget, t) }, t.kind === 'ref' ? localized('💬 Ask AI') : icon('comment'), n ? h('b', {}, t.kind === 'ref' ? ' ' + n : n) : null);
    },
    below: (t) => {
      const list = commentsOf(t.kind, t.id);
      if (!list.length) return null;
      return h('div', { class: 'cm-mini' }, list.map((c) => h('div', { class: 'cm-row' }, h('span', { class: 'cm-text' }, label(c)), h('button', { class: 'mini', title: localized('Delete this comment'), onclick: () => act('remove_comment', { kind: t.kind, id: t.id, commentId: c.id }) }, '×'))));
    },
  });

  // ---------- 💬 in the toolbar: comment mode (Ctrl+@). For the selected node, use the @ key, the button above it,
  // or the context menu. ----------
  // Sending at once is always available (Ctrl+Shift+Enter in the comment field), so it has no on/off mark.
  const modeBtn = h('button', { class: 'cm-point-toggle', title: localized('Comment mode (Ctrl+@). Click a node, tag, reference, or control to draft a comment for AI. Press Esc to exit, or use @ to comment on the selected node.'), onclick: () => togglePointMode() }, icon('comment'), h('kbd', {}, 'Ctrl+@'));
  setPointModeListener((on) => modeBtn.classList.toggle('on', on));
  modeBtn.classList.toggle('on', pointing());
  api.barItem({ id: 'add', where: 'toolbar', render: () => modeBtn });
  // Windows also have 💬 in their heading, because the toolbar cannot be reached while some windows are open
  const smallToggle = () => h('button', { class: 'mini cm-point-toggle' + (pointing() ? ' on' : ''), title: localized('Comment mode (Ctrl+@). Click to draft a comment for AI. Press Esc to exit.'), onclick: () => togglePointMode() }, icon('comment'));
  api.barItem({ id: 'window', where: 'window', render: smallToggle }); // Heading of every window (app/window.js)
  // Ctrl+@ works everywhere, also while typing
  const modeKey = (e) => { if ((e.key === '@' || e.key === '＠' || (e.code === 'BracketLeft' && !e.shiftKey && e.key !== '[')) && e.ctrlKey && !e.altKey && !e.metaKey) { e.preventDefault(); e.stopPropagation(); togglePointMode(); } };
  document.addEventListener('keydown', modeKey, true);
  api.onDispose(() => { document.removeEventListener('keydown', modeKey, true); togglePointMode(false); });

  // ---------- Send button in the terminal header, with the number of comments. Opens the send dialog. ----------
  const cmBtn = h('button', { class: 'mini cm-send-btn', onclick: () => openSendDialog() });
  const drawCm = () => { const n = S.doc ? commentCount() : 0; setText(cmBtn, n ? localized('💬 Send comments ({value1})', { value1: (n) }) : localized('💬 Comments'), 'button'); cmBtn.classList.toggle('has', n > 0); setAttr(cmBtn, 'title', n ? tn('Review and send {count} draft comments to AI', n) : localized('Use 💬+ or @ to draft comments, then send them together here.'), 'tooltip'); };
  api.on('doc', drawCm); drawCm();
  api.barItem({ id: 'send', where: 'terminal', render: () => cmBtn });

  // ---------- Comment to AI in the long text and file editors (Alt+C) ----------
  // The field is the same as in the comment window (composerFor in pickers.js, app/commentbox.js). Only its place,
  // inside the editor, differs.
  // The target is either a tag value of a node (nodeId and key, sent with partPrefix) or a reference such as a file
  // (kind: 'ref' and id).
  api.editorAssist({
    id: 'comment', keys: 'c', label: localized('Comment for AI'),
    render: ({ nodeId, key, kind, id, saveNow, close }) => {
      const target = kind === 'ref' && id ? { kind: 'ref', id } : { kind: 'value', nodeId, key };
      // before: save unfinished edits first, so that the AI can read the current contents
      const box = composerFor(target, { close, before: saveNow });
      const panel = h('div', { class: 'longtext-ai hidden' }, box.el);
      // Redraw when comments change. Stop listening when the editor closes.
      const off = api.on('doc', () => { if (!panel.isConnected) { off?.(); return; } box.refresh(); });
      const show = () => { panel.classList.remove('hidden'); box.refresh(); box.focus(); };
      const button = h('button', { class: 'mini add', title: (target.kind === 'ref' ? localized('Comment on this file for AI (Alt+C)') : localized('Comment on this value for AI (Alt+C)')), onclick: show }, localized('💬 Comment for AI'));
      return { button, panel, show };
    },
  });

  // ---------- Functions offered to the app (new map screen and Files view) ----------
  api.service('comments', { open: openComments, openSend: openSendDialog, editPresets, quickSend });
}

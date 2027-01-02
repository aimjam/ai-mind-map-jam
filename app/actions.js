// Shared actions called by user input: keyboard, buttons, and menus
import { S, on, act, visibleTree, matchOrder, filterTarget, call, showAdded, structOn, setStructClosed, select, commitSelection, setUI, firstSelected, selectedNodes, views, emit, notify, send, h, copyText, menuItems, pluginErrors, leftTabList, runKeyBinding, displaySettings, registerKnownTag, CHECK_PRESET, service } from '/app/core.js';
import { restoreDeep, recallMenuItem } from '/app/recall.js';
import { oneLine, walk, isLocalLink, cleanLink, linkIsImage, linkIsExec, linkExt } from '/shared/model.js';
import { openImageViewer } from '/app/imageview.js';
import { clipScroll } from '/app/clipscroll.js';
import { openLocalLink, openWebLink, canLaunch } from '/app/launch.js';
import { openTagPicker, openBranchFilter, openLinkEditor, openGroupPicker, pickerOpen } from '/app/pickers.js';
import { askConfirm, openDialog } from '/app/dialog.js';
import { openWindow, placeNear } from '/app/window.js';
import { saveField } from '/app/conflict.js';
import { openSplit, openMerge } from '/app/splitmerge.js';
import { glue, mergeContents } from '/shared/splitmerge.js';
import { IS_VIEW } from '/app/subwindow.js';
import { blockEdit, openInMain, openViewWindow, openAIWindow, bringAIBack, aiAway } from '/app/windows.js';
import { blockLocked, lockMenuItem, whoLabel } from '/app/locks.js';
import { nodeRefs, attr, stripControls, composeRequest, tag, textTag, nodeTag, intentName, messageWord, NODE_RULE } from '/app/aimessage.js';
import { pasteToAgent, defaultAgent, agentReady } from '/app/panels/terminal.js';
import { LONG_TEXT_TAG, REQUEST_FROM_CHECK } from '/shared/reserved.js';
import { handleLineEditKey } from '/app/editkeys.js';
import { textFor } from '/shared/t.js';

const { t: localized, tn } = textFor(import.meta.url);
const groupLabels = {
  boundary: localized('Boundary'),
  summary: localized('Summary'),
  set: localized('Group'),
};

export let editing = null; // { id, el, dirty, finish, pauseBlur }
let composing = false;

/**
 * Character index of the pressed position in a text element, for placing the cursor there, or null if unknown.
 * The element contains only text, so the position inside it is the character index.
 */
export function caretOffsetAt(textEl, x, y) {
  let node = null, off = 0;
  if (document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(x, y); if (p) { node = p.offsetNode; off = p.offset; } }
  else if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(x, y); if (r) { node = r.startContainer; off = r.startOffset; } }
  if (!node || !textEl.contains(node)) return null;
  if (node === textEl) return off ? textEl.textContent.length : 0;
  let total = 0; // If the text is split into several nodes, add the lengths of the earlier ones
  const walker = document.createTreeWalker(textEl, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) { if (t === node) return total + off; total += t.data.length; }
  return null;
}
/** Place the cursor at character n of a text element, without selecting the text. */
function placeCaret(el, n) {
  const sel = getSelection(), range = document.createRange();
  let left = Math.max(0, n), target = null;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) { if (left <= t.data.length) { target = t; break; } left -= t.data.length; }
  if (target) range.setStart(target, left); else { range.selectNodeContents(el); range.collapse(false); } // No text or out of range: place it at the end
  range.collapse(true);
  sel.removeAllRanges(); sel.addRange(range);
}
/** Texts before and after the cursor (or the start of the selected text) without the spaces at the cut, or null if one is empty. */
function cutAtCaret(el) {
  const sel = getSelection();
  if (!sel.rangeCount || !el.contains(sel.getRangeAt(0).startContainer)) return null;
  const { startContainer, startOffset } = sel.getRangeAt(0);
  const read = (side) => { // Line breaks can be <br> after pasting, which toString() would leave out
    const r = document.createRange();
    r.selectNodeContents(el); r[side](startContainer, startOffset);
    const part = r.cloneContents();
    part.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
    return part.textContent;
  };
  const parts = [read('setEnd').trimEnd(), read('setStart').trim()];
  return parts[0].trim() && parts[1] ? parts : null;
}
/** The sibling shown right before the node (surface nodes only), or null */
function siblingAbove(id) {
  const parent = S.index.get(id)?.parent;
  let found = null;
  (function rec(v) {
    let last = null;
    for (const c of v.children) {
      if (c.node.id === id) found = last;
      else if (S.index.get(c.node.id)?.parent === parent && !S.deepIds.has(c.node.id)) last = c.node;
      rec(c);
    }
  })(visibleTree());
  return found;
}
/**
 * Edit the node text in place in the current view.
 * caret: cursor position as a character index (where the user clicked). By default the end, as with F2 or typing. The
 * text is never selected as a whole.
 */
export function beginEdit(id, { isNew = false, caret = null, from = null } = {}) {
  if (editing) return;
  if (IS_VIEW) { if (!caret) blockEdit(); return; } // View-only window (clicking text only selects; F2 and double-click show a hint)
  if (S.deepIds.has(id)) { // Confirm and return a deep node to the surface before editing (app/recall.js)
    restoreDeep([id]).then((ok) => { if (ok) requestAnimationFrame(() => beginEdit(id, { isNew, caret, from })); }, (err) => notify(err.message, 'error'));
    return;
  }
  if (!isNew && blockLocked(id)) return;
  const el = views.get(S.ui.view)?.textElement?.(id);
  if (!el) { if (isNew) notify(localized('The filter hides the new node'), 'warn'); return; }
  const map = S.ui.map;
  const node = S.index.get(id).node;
  const original = node.text;
  editing = { id, el, dirty: () => el.innerText.replace(/\n+$/, '') !== original, pauseBlur: false };
  el.contentEditable = 'plaintext-only';
  if (el.closest('.view-map')) clipScroll(el); // Long text in the editor scrolls without blur when zoomed too (app/clipscroll.js)
  el.classList.add('editing');
  el.style.fontSize = (displaySettings().editFontSize || 13) + 'px'; // Text size while editing (Display tab)
  el.focus({ preventScroll: true });
  placeCaret(el, caret ?? el.textContent.length); // Cursor where the user clicked, otherwise at the end, without selecting all text
  setUI({ editing: { nodeId: id, text: original } }, { type: 'edit_start', id, text: oneLine(original, 40) });
  // Long text mode, for nodes with the long text tag or line breaks: Enter adds a line, Tab a tab character, and
  // Ctrl+Enter or a click outside saves.
  // Otherwise Enter saves, Shift or Alt+Enter adds a line, and Tab saves and adds a child. Adding or pasting a line
  // break switches to long text mode at once.
  // Saving adds the long text tag if there are line breaks and removes it if not (LONG_TAG).
  let longMode = node.meta?.attrs?.[LONG_TAG] !== undefined || original.includes('\n');
  const setLong = (on) => { if (longMode === on) return; longMode = on; if (el._onLongMode) el._onLongMode(on, true); else if (on) notify(localized('The text now has a line break, so this is long text. Press Ctrl+Enter to save.'), 'info'); }; // true: switched while editing (point out the key that saves)
  el._onLongMode?.(longMode); // Key hints of the map editor
  let timer = null;
  const onInput = () => { if (!longMode && el.innerText.replace(/\n+$/, '').includes('\n')) setLong(true); clearTimeout(timer); timer = setTimeout(() => setUI({ editing: { nodeId: id, text: el.innerText } }), 400); };
  let done = false;
  // Long text tag: add it if there are line breaks, otherwise remove it. Combined with the text into one change
  // and one undo.
  const tagOps = (value, attrs) => {
    const hasTag = attrs?.[LONG_TAG] !== undefined, wantTag = value.includes('\n');
    return wantTag === hasTag ? [] : [{ tool: 'set_meta', args: { id, attrs: { [LONG_TAG]: wantTag ? true : null } } }];
  };
  // save: saves the text instead of the usual way (splitting and joining), and returns whether it was saved.
  // keepEmpty: keep a new node with empty text, when a button for a tag, comment, or child is pressed while editing.
  // Such a node is provisional, and is removed on moving to another node if nothing was added (watchPendingEmpty).
  const finish = async (commit, then, { keepEmpty = false, moveFocus = true, save = null } = {}) => {
    if (done) return; done = true;
    clearTimeout(timer);
    el.removeEventListener('input', onInput); el.removeEventListener('keydown', onKey); el.removeEventListener('blur', onBlur);
    const text = el.innerText.replace(/\n+$/, '');
    el.contentEditable = 'false'; el.classList.remove('editing'); el.style.removeProperty('font-size');
    el._onEditEnd?.(); // Clean up the editor shown for this edit, such as the box over the map
    editing = null;
    setUI({ editing: null });
    let saved = true; // false: the text was not saved, and a window asks what to do (app/conflict.js)
    const cur = S.index.get(id)?.node;
    if (save) saved = await save(text);
    else if (isNew && keepEmpty && text.trim() === '') { pendingEmpty = { id, map: S.ui.map }; emit('doc'); }
    // Remove a new node left empty or canceled, unless it has tags, comments, a note, or children
    else if (isNew && (!commit || text.trim() === '') && !(cur && (hasContent(cur) || (cur.text || '').trim()))) { // Keep it if text arrived from elsewhere
      const removed = await act('delete_node', { map, id });
      saved = removed !== null;
      // Creation canceled: select the nodes that were selected before, where Enter or Tab was pressed
      if (removed && !then && S.ui.map === map && !S.ui.selection?.length) {
        const back = (from || []).filter((x) => S.index.has(x));
        if (back.length) {
          select(back);
          views.get(S.ui.view)?.reveal?.(back[0]);
        }
      }
    }
    else if (commit) {
      const ops = tagOps(text === original ? cur?.text ?? text : text, cur?.meta?.attrs);
      if (text !== original) { saved = await saveField({ map, id, field: 'text', value: text, original, extra: tagOps }); if (!saved) emit('doc'); }
      else if (ops.length) await act(ops[0].tool, { map, ...ops[0].args });
      else emit('doc');
    }
    if (!saved) return; // Do not take focus from that window, and do not continue with the next action (such as adding a child)
    else emit('doc'); // Do the redraw that was postponed during editing
    if (moveFocus) document.getElementById('stage')?.focus({ preventScroll: true }); // Leave focus alone if it moved to another field, for example in the right panel
    if (then) then();
    return saved;
  };
  // Save the edit together with a split or join (one change, one undo), and then continue editing at the cut. If that
  // fails, for example because the text changed meanwhile, save just the text, so that nothing typed is lost.
  const finishWith = (tool, args, failed, next) => {
    let r = null;
    finish(true, () => { if (r) next(r); }, { save: async (text) => {
      try { r = await call(tool, { map, ...args }); return true; } catch (err) {
        notify(err.canceled ? err.message : failed(err), err.canceled ? 'info' : 'warn');
        return text === original ? true : saveField({ map, id, field: 'text', value: text, original, extra: tagOps });
      }
    } });
  };
  /** Alt+S: split at the cursor, and go on at the start of the second node */
  const splitHere = () => {
    const parts = cutAtCaret(el);
    if (!parts) { notify(localized('Place the cursor inside the text, where you want to split it'), 'info'); return; }
    finishWith('split_node', { id, parts, expect: { text: original } }, (err) => localized('Not split: {reason}', { reason: err.message }), (r) => showAndEdit(map, r.ids[1], { caret: 0 }));
  };
  /** Alt+J: join to the end of the sibling above, and go on at the joint. If values would disappear, the window shows them first */
  const joinAbove = () => {
    const above = siblingAbove(id), now = S.index.get(id)?.node;
    if (!above || !now) { notify(localized('There is no sibling above to join'), 'info'); return; }
    const plan = mergeContents([above, now], S.doc.relations);
    if (plan.lost.length || plan.linesLost) { finish(true, () => openMerge([above.id, id]), { keepEmpty: true }); return; }
    const tail = el.innerText.trim(), head = above.text + (tail ? glue(above.text, tail) : '');
    finishWith('merge_nodes', { ids: [above.id, id], text: head + tail, expect: { [above.id]: above.text, [id]: original } }, (err) => localized('Not joined: {reason}', { reason: err.message }), () => showAndEdit(map, above.id, { caret: head.length }));
  };
  const onKey = (e) => {
    e.stopPropagation();
    if (composing || e.isComposing || e.keyCode === 229) return; // Enter during Japanese conversion only confirms the conversion
    if (handleLineEditKey(e, {
      longMode,
      setLong,
      composing,
      stop: false,
      onConfirm: () => finish(true),
      onCancel: () => { el.innerText = original; finish(false); },
      onTab: () => finish(true, () => addChild()),
    })) return;
    // Ctrl+Shift+3 opens the tag window during editing too, since a click on text already starts editing. Save the
    // edit first, keeping a new node even if empty.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === '#' || e.key === '＃' || (e.shiftKey && e.code === 'Digit3'))) { e.preventDefault(); finish(true, () => openTagPicker(), { keepEmpty: true }); }
    else if (isAltKey(e, 'KeyS')) { e.preventDefault(); if (!e.repeat) splitHere(); }
    else if (isAltKey(e, 'KeyJ')) { e.preventDefault(); if (!e.repeat) joinAbove(); }
  };
  // On losing focus, for example to the right panel or a window, keep a new node provisionally even if empty.
  // It stays selected, so a link, note, or tags can be added in the right panel. It is removed on moving to another
  // node if nothing was added (watchPendingEmpty). A control with data-keep-draft takes care of the draft itself.
  const onBlur = (e) => {
    if (editing?.pauseBlur || e.relatedTarget?.matches?.('[data-keep-draft]')) return;
    finish(true, null, { keepEmpty: true, moveFocus: !e.relatedTarget });
  };
  el.addEventListener('input', onInput); el.addEventListener('keydown', onKey); el.addEventListener('blur', onBlur);
  editing.finish = finish;
}

/**
 * Marks nodes whose text has line breaks. While editing them, Enter adds a line and Tab a tab character. Added and
 * removed automatically on save.
 */
export const LONG_TAG = LONG_TEXT_TAG;
registerKnownTag({ key: LONG_TAG, type: 'flag', flagOk: true, get desc() { return localized('Added automatically for multiline text. While editing, Enter inserts a line break, Tab inserts a tab, and Ctrl+Enter saves.'); }, plugin: '' });

const editKeys = () => ({
  normal: [['Enter', localized('Confirm')], ['Shift+Enter / Alt+Enter', localized('Insert a line break and switch to multiline editing')], ['Tab / Shift+Tab', localized('Save and add a child')]],
  long: [['Enter / Shift+Enter / Alt+Enter', localized('Insert a line break')], ['Tab / Shift+Tab', localized('Insert a tab')]],
  common: [[localized('Ctrl+Enter / click outside'), localized('Confirm')], ['Esc', localized('Cancel')], ['Alt+S', localized('Split here')], ['Alt+J', localized('Join to the sibling above')], ['Ctrl+Shift+3', localized('Save and open tags')]],
});
export function editKeyHints(long) {
  const keys = editKeys();
  return [...keys[long ? 'long' : 'normal'], ...keys.common];
}

const noteEditKeys = () => ({
  normal: [['Enter', localized('Confirm')], ['Shift+Enter / Alt+Enter', localized('Insert a line break and switch to multiline editing')]],
  long: [['Enter / Shift+Enter / Alt+Enter', localized('Insert a line break')], ['Tab', localized('Insert a tab')]],
  common: [[localized('Ctrl+Enter / click outside'), localized('Confirm')], ['Esc', localized('Cancel')]],
});
export function noteEditKeyHints(long) {
  const keys = noteEditKeys();
  return [...keys[long ? 'long' : 'normal'], ...keys.common];
}

/**
 * Extra fields to save along with a note so that newly added notes are pinned automatically when enabled,
 * while manually unpinned notes stay unpinned on subsequent edits, and clearing a note removes the pin.
 */
export function noteSavePatch(id, original, value, pinOverride = null) {
  const hadNote = !!(original || '').trim();
  const hasNote = !!(value || '').trim();
  const curPinned = !!S.index.get(id)?.node?.notePinned;
  if (!hasNote) return curPinned ? { notePinned: false } : null;
  if (pinOverride !== null) return pinOverride !== curPinned ? { notePinned: pinOverride } : null;
  if (!hadNote && displaySettings().autoPinNote !== false && !curPinned) return { notePinned: true };
  return null;
}

/**
 * Edit the note of a node directly in the current view (or open a read-only viewer in view-only windows).
 * Uses the same single-line / multiline switching as node text editing (without adding the long-text tag).
 */
export function beginEditNote(id, { caret = null, initial = null, onDone = null } = {}) {
  const targetId = id || firstSelected()?.id;
  if (!targetId) return;
  const info = S.index.get(targetId);
  if (!info) return;
  if (editing) {
    if (editing.id === targetId && editing.kind === 'note') return;
    const prev = editing;
    if (prev.finish) {
      prev.finish(true, () => requestAnimationFrame(() => beginEditNote(targetId, { caret, initial, onDone })), { keepEmpty: true });
    }
    return;
  }
  const node = info.node;
  if (IS_VIEW) {
    if (!(node.note || '').trim()) { notify(localized('This node has no note'), 'info'); return; }
    const view = views.get(S.ui.view);
    const el = view?.noteElement?.(targetId, { readOnly: true, onCopy: () => copyText(node.note || '', localized('Note')) });
    if (!el) notify(node.note, 'info');
    return;
  }
  if (S.deepIds.has(targetId)) {
    restoreDeep([targetId]).then((ok) => { if (ok) requestAnimationFrame(() => beginEditNote(targetId, { caret, initial, onDone })); }, (err) => notify(err.message, 'error'));
    return;
  }
  if (blockLocked(targetId)) return;
  const original = node.note || '';
  const map = S.ui.map;
  let pinOverride = null;
  const curRaw = (el) => el.innerText.replace(/\n+$/, '');
  const effectivePinned = (curText) => (pinOverride !== null ? pinOverride : (original.trim() ? !!node.notePinned : (displaySettings().autoPinNote !== false && !!curText.trim())));
  let el = null;
  const onPinToggle = () => {
    if (!el) return;
    const curText = curRaw(el);
    if (!curText.trim()) { notify(localized('Add a note before pinning it'), 'warn'); return; }
    pinOverride = !effectivePinned(curText);
    el._setPinUI?.(effectivePinned(curText), true);
  };
  const onCopy = () => { if (el) copyText(curRaw(el), localized('Note')); };
  el = views.get(S.ui.view)?.noteElement?.(targetId, { readOnly: false, initial, onPinToggle, onCopy });
  if (!el) {
    setUI({ inspectorOpen: true });
    notify(localized('Edit the note in the Details panel'), 'info');
    return;
  }
  const startText = initial !== null ? initial : original;
  el.textContent = startText;
  editing = { id: targetId, kind: 'note', el, dirty: () => curRaw(el) !== original, pauseBlur: false };
  el.contentEditable = 'plaintext-only';
  if (el.closest('.view-map') || el.classList.contains('map-edit')) clipScroll(el);
  el.classList.add('editing');
  el.style.fontSize = (displaySettings().editFontSize || 13) + 'px';
  el.focus({ preventScroll: true });
  placeCaret(el, initial !== null ? startText.length : (caret ?? startText.length));
  setUI({ editing: { nodeId: targetId, field: 'note', text: original } }, { type: 'edit_start', id: targetId, text: oneLine(original, 40) });
  let longMode = startText.includes('\n');
  const setLong = (on) => {
    if (longMode === on) return;
    longMode = on;
    if (el._onLongMode) el._onLongMode(on, true);
    else if (on) notify(localized('The note now has a line break. Press Ctrl+Enter to save.'), 'info');
  };
  el._onLongMode?.(longMode, false);
  el._setPinUI?.(effectivePinned(startText), !!startText.trim());
  let timer = null;
  const onInput = () => {
    const curText = curRaw(el);
    if (!longMode && curText.includes('\n')) setLong(true);
    el._setPinUI?.(effectivePinned(curText), !!curText.trim());
    clearTimeout(timer);
    timer = setTimeout(() => setUI({ editing: { nodeId: targetId, field: 'note', text: curText } }), 400);
  };
  let done = false;
  const finish = async (commit, then, { moveFocus = true } = {}) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    el.removeEventListener('input', onInput);
    el.removeEventListener('keydown', onKey);
    el.removeEventListener('blur', onBlur);
    const raw = curRaw(el);
    el.contentEditable = 'false';
    el.classList.remove('editing');
    el.style.removeProperty('font-size');
    el._onEditEnd?.();
    editing = null;
    setUI({ editing: null });
    let saved = true;
    if (commit) {
      const value = raw.replace(/\s+$/, '');
      const patch = noteSavePatch(targetId, original, value, pinOverride);
      if (value !== original) {
        saved = await saveField({ map, id: targetId, field: 'note', value, original, patch });
        if (!saved) emit('doc');
      } else if (patch) {
        saved = (await act('update_node', { map, id: targetId, ...patch })) !== null;
        if (!saved) emit('doc');
      } else {
        emit('doc');
      }
    } else {
      emit('doc');
    }
    if (!saved) return;
    if (moveFocus) document.getElementById('stage')?.focus({ preventScroll: true });
    if (then) then();
    return saved;
  };
  const onKey = (e) => {
    handleLineEditKey(e, {
      longMode,
      setLong,
      composing,
      onConfirm: () => finish(true),
      onCancel: () => { el.innerText = original; finish(false); },
      onTab: (shift) => finish(true, onDone ? () => onDone('tab', shift) : null),
    });
  };
  const onBlur = (e) => {
    if (editing?.pauseBlur || e.relatedTarget?.closest?.('[data-keep-draft]')) return;
    finish(true, null, { moveFocus: !e.relatedTarget });
  };
  el.addEventListener('input', onInput);
  el.addEventListener('keydown', onKey);
  el.addEventListener('blur', onBlur);
  editing.finish = finish;
}

/**
 * Whether the node has anything besides text: tags, comments to AI, a note, a link, or children. Such a node is kept
 * even with empty text.
 */
export const hasContent = (n) => Object.keys(n.meta?.attrs || {}).length > 0 || (n.comments || []).length > 0 || !!(n.note || '').trim() || !!(n.link || '').trim() || (n.children || []).length > 0;

/**
 * Buttons above a node being edited (tag, comment, child): save the edit, keeping a new node even if empty, and then
 * call run.
 * If not editing, just call run.
 */
export function finishEditKeep(id, run) {
  if (editing?.id === id && editing.finish) editing.finish(true, run, { keepEmpty: true });
  else run();
}

// New node kept provisionally with empty text. It becomes an ordinary node once it has text, tags, comments, a note,
// or children.
// If the selection moves to another node before that, it is removed.
let pendingEmpty = null; // { id, map }
function watchPendingEmpty() {
  if (!pendingEmpty || editing?.id === pendingEmpty.id) return;
  if (S.ui.map === pendingEmpty.map && (S.ui.selection || []).includes(pendingEmpty.id)) return; // The node is still selected
  const { id, map } = pendingEmpty;
  pendingEmpty = null;
  if (S.ui.map !== map) return; // After switching maps, keep the node, because its map is no longer open
  const n = S.index.get(id)?.node;
  if (n && !(n.text || '').trim() && !hasContent(n)) act('delete_node', { map, id });
}
on('ui', (p) => { if (p && ('selection' in p || 'map' in p)) watchPendingEmpty(); });

async function addAndEdit(args) {
  const map = S.ui.map;
  const from = [...(S.ui.selection || [])]; // Nodes selected before creation, to return to if it is canceled
  const r = await act('add_node', { ...args, map, text: '' });
  if (r) showAndEdit(map, r.id, { isNew: true, from });
}
/** Select a node that was just added or changed, and edit its text (options of beginEdit) */
function showAndEdit(map, id, options) {
  if (S.ui.map !== map) return;
  select([id], { quiet: true });
  if (visibleTree()?.stats.active) showAdded(id); // Show the added node for editing even while filtering
  requestAnimationFrame(() => {
    if (editing || S.ui.map !== map || !S.ui.selection?.includes(id)) return;
    views.get(S.ui.view)?.reveal?.(id);
    beginEdit(id, options);
  });
}
/** Split the text of the first selected node, or merge the selected nodes (windows of app/splitmerge.js) */
export function splitSelected() {
  if (blockEdit()) return;
  const n = firstSelected();
  if (n) openSplit(n.id); else notify(localized('Select a node to split'), 'info');
}
export function mergeSelected() {
  if (!blockEdit()) openMerge(S.ui.selection || []);
}
export function addChild() {
  const p = firstSelected() || S.doc.root;
  return addAndEdit({ parentId: p.id });
}
export function addSibling() {
  const n = firstSelected();
  if (!n) return addChild();
  const info = S.index.get(n.id);
  if (!info.parent) return addChild();
  return addAndEdit({ parentId: info.parent.id, index: info.parent.children.indexOf(n) + 1 });
}
export async function deleteSelected({ ask = true } = {}) {
  if (blockEdit()) return;
  const nodes = topSelected((S.ui.selection || []).filter((id) => id !== S.doc.root.id)); // Count each branch once, even if a parent and its children are both selected
  if (!nodes.length) return;
  const map = S.ui.map;
  const count = nodes.reduce((s, n) => s + countDesc(n), 0);
  const first = S.index.get(nodes[0].id);
  const sibs = first.parent.children, i = sibs.indexOf(nodes[0]);
  const gone = new Set(nodes.map((n) => n.id));
  const next = sibs.slice(i + 1).find((n) => !gone.has(n.id)) || sibs.slice(0, i).reverse().find((n) => !gone.has(n.id)) || first.parent; // Next, select a node that will remain
  if (ask && count > 5 && !(await askConfirm(localized('Delete nodes'), localized('Delete {count} nodes?\nPress Ctrl+Z to undo.', { count }), localized('Delete')))) return;
  await act('delete_node', { map, ids: nodes.map((n) => n.id) });
  if (S.ui.map === map && S.index.has(next.id)) select([next.id], { quiet: true });
}
const countDesc = (n) => 1 + n.children.reduce((s, c) => s + countDesc(c), 0);

// ---------- Copy, cut, and paste ----------
// Remember the copied branches (text, notes, links, icons, tags, colors, descendants) and paste them near the
// selected node.
// They also go to the system clipboard as an outline for use in other apps.
// Text copied in other apps is read as an outline and becomes a branch. Pasting into another map also works.
let clip = null; // { text, specs, count }
/**
 * Selected nodes that are not below another selected node, in map order. Whole branches are copied, so this avoids
 * duplicates.
 */
function topSelected(ids = S.ui.selection || []) {
  const sel = new Set(ids);
  const out = [];
  (function rec(n, inside) { const hit = sel.has(n.id) && !inside; if (hit) out.push(n); n.children.forEach((c) => rec(c, inside || hit)); })(S.doc.root, false);
  return out;
}
const specOf = (n) => {
  const s = { text: n.text, children: n.children.map(specOf) };
  if (n.note) s.note = n.note;
  if (n.link) s.link = n.link;
  if (Object.keys(n.meta?.attrs || {}).length) s.attrs = JSON.parse(JSON.stringify(n.meta.attrs));
  if (n.style && Object.keys(n.style).length) s.style = { ...n.style };
  return s;
};
const mdOf = (n, depth = 0) => ['  '.repeat(depth) + '- ' + String(n.text).replace(/\s*\n\s*/g, ' '), ...n.children.map((c) => mdOf(c, depth + 1))].join('\n');

/** Copy (Ctrl+C). Returns the text for the system clipboard. */
export function copySelected({ quiet = false } = {}) {
  const nodes = topSelected();
  if (!nodes.length) { notify(localized('Select a node first'), 'warn'); return null; }
  const count = nodes.reduce((s, n) => s + countDesc(n), 0);
  clip = { text: nodes.map((n) => mdOf(n)).join('\n'), specs: nodes.map(specOf), count };
  if (!quiet) notify(localized('Copied {count} nodes. Press Ctrl+V to paste.', { count }));
  return clip.text;
}
/** Cut (Ctrl+X): copy, then delete. Ctrl+Z restores. */
export async function cutSelected({ quiet = false } = {}) {
  if (blockEdit()) return null;
  if (topSelected().some((n) => n.id === S.doc.root.id)) { notify(localized('You can copy the root node'), 'warn'); return null; }
  const text = copySelected({ quiet: true });
  if (text === null) return null;
  await deleteSelected({ ask: false });
  if (!quiet) notify(localized('Cut {count} nodes. Press Ctrl+V to paste.', { count: clip.count }));
  return text;
}
/**
 * Convert text from other apps to branches for add_node. One line is one node, and indentation (tabs or spaces) gives
 * the level.
 * List marks (- * + 1.) and heading marks (#) are removed.
 */
function specsFromText(text) {
  const roots = [], stack = [];
  for (const raw of text.replace(/\r/g, '').replace(/\t/g, '  ').split('\n')) {
    if (!raw.trim()) continue;
    const indent = raw.match(/^\s*/)[0].length;
    const t = raw.trim().replace(/^(?:[-*+]|\d+[.)]|#{1,6})\s+/, '').replace(/^\[[ xX]\]\s+/, '');
    if (!t) continue;
    const spec = { text: t, children: [] };
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    (stack.length ? stack[stack.length - 1].spec.children : roots).push(spec);
    stack.push({ indent, spec });
  }
  return roots;
}
const countSpecs = (list) => list.reduce((s, x) => s + 1 + countSpecs(x.children || []), 0);
/**
 * Paste as='sibling' (Ctrl+V) right after the selected node, or as='child' (Ctrl+Shift+V) as its last child.
 * If the root or nothing is selected, paste below the root.
 * One undo restores the map. Given text that is not what was just copied here, it is imported as text from another
 * app.
 */
export async function pasteNodes(text, { as = 'sibling' } = {}) {
  if (blockEdit()) return;
  if (!S.doc) return;
  const sel = firstSelected() || S.doc.root;
  const external = typeof text === 'string' && text.trim() && (!clip || text.replace(/\r/g, '').trim() !== clip.text.trim());
  const specs = external ? specsFromText(text) : clip?.specs;
  if (!specs?.length) { notify(localized('There is nothing to paste. Use Ctrl+C to copy a node.'), 'info'); return; }
  let parentId = sel.id, index = null, where = localized('under {name}', { name: oneLine(sel.text, 16) });
  if (as === 'sibling') {
    const info = S.index.get(sel.id);
    if (info?.parent) { parentId = info.parent.id; index = info.parent.children.indexOf(sel) + 1; where = localized('after {name}', { name: oneLine(sel.text, 16) }); }
    else where = localized('As a child of the root node');
  }
  const r = await act('batch', { ops: specs.map((s, i) => ({ tool: 'add_node', args: { parentId, ...s, ...(index === null ? {} : { index: index + i }) } })) });
  if (!r) return;
  const ids = (r.results || []).map((x) => x?.id).filter(Boolean);
  notify(localized('Pasted {count} nodes {where}{external}', { count: external ? countSpecs(specs) : clip.count, where, external: external ? localized(' (from clipboard text)') : '' }));
  if (ids.length) select(ids);
}
/** Paste from the toolbar or menu: use what was copied in the app, otherwise the text on the system clipboard. */
export async function pasteFromButton(as = 'sibling') {
  if (clip) return pasteNodes(undefined, { as });
  try { const t = await navigator.clipboard.readText(); return pasteNodes(t, { as }); } catch { notify(localized('Could not read the clipboard. Press {key} to paste.', { key: as === 'child' ? 'Ctrl+Shift+V' : 'Ctrl+V' }), 'warn'); }
}
let pasteAs = 'sibling'; // Target of the latest Ctrl+V (sibling) or Ctrl+Shift+V (child)
// Handle copy, cut, and paste events of the system (Ctrl+C, X, V, and menus), except in inputs, in the terminal, and
// with selected text
const clipboardTarget = (e) => {
  if (editing || !S.doc || pickerOpen()) return false;
  const t = e.target;
  if (t.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable="plaintext-only"], .xterm, #ai, .popover, .modal, .fulltext, .node.expanded .text')) return false;
  const s = getSelection();
  return !(s && !s.isCollapsed && String(s).trim()); // With text selected on the screen, copy that text
};
export function installClipboard() {
  document.addEventListener('copy', (e) => { if (!clipboardTarget(e) || !(S.ui.selection || []).length) return; const t = copySelected(); if (t !== null) { e.preventDefault(); e.clipboardData.setData('text/plain', t); } });
  document.addEventListener('cut', async (e) => { if (!clipboardTarget(e) || !(S.ui.selection || []).length) return; e.preventDefault(); const t = copySelected({ quiet: true }); if (t === null) return; e.clipboardData.setData('text/plain', t); await cutSelected(); });
  // Ctrl+V pastes a sibling and Ctrl+Shift+V a child, judged by the key pressed just before the paste event
  document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') pasteAs = e.shiftKey ? 'child' : 'sibling'; }, true);
  document.addEventListener('paste', (e) => { if (!clipboardTarget(e)) return; e.preventDefault(); const as = pasteAs; pasteAs = 'sibling'; pasteNodes(e.clipboardData.getData('text/plain'), { as }); });
}
/** Copy the text or notes of the selected nodes, in map order, separated by blank lines. */
function copySelectedField(field, label, skipEmpty = false) {
  const sel = new Set(S.ui.selection || []);
  if (!S.doc || !sel.size) { notify(localized('Select a node first'), 'warn'); return; }
  const texts = [];
  walk(S.doc.root, (n) => {
    if (!sel.has(n.id)) return;
    const value = n[field] || '';
    if (!skipEmpty || value.trim()) texts.push(value);
  });
  if (skipEmpty && !texts.length) { notify(localized('No {label} to copy', { label }), 'warn'); return; }
  return copyText(texts.join('\n\n'), texts.length > 1 ? localized('{label} from {count} nodes', { count: texts.length, label }) : label);
}
export const copyNodeText = () => copySelectedField('text', localized('Text'));
export const copyNodeNotes = () => copySelectedField('note', localized('Note'), true);
/** Copy and cut from the toolbar or menu, also to the system clipboard. */
export function copyFromButton() { const t = copySelected(); if (t !== null) navigator.clipboard?.writeText(t).catch(() => {}); }
export async function cutFromButton() { const t = await cutSelected(); if (t !== null) navigator.clipboard?.writeText(t).catch(() => {}); }

export function toggleCollapse(id) {
  if (structOn()) { // While arranged, open and close only on this screen (collapsing in the map does not change)
    const key = id || (S.ui.selection || [])[0];
    if (key) setStructClosed([key], !(S.ui.structClosed || []).includes(key));
    return;
  }
  const n = id ? S.index.get(id)?.node : firstSelected();
  if (!n || !n.children.length) return;
  act('update_node', { id: n.id, collapsed: !n.collapsed });
}
/** Move among siblings (Alt+↑↓). Earlier name. */
export const moveSibling = (delta) => reorder(delta < 0 ? 'up' : 'down');

/**
 * Operations that change the order or level of nodes, shared by keys, the context menu, and buttons in the metadata
 * panel.
 */
export const REORDER = [
  ['first', '⤒', localized('Move first'), 'Ctrl+↑'],
  ['up', '↑', localized('Move up'), 'Alt+↑'],
  ['down', '↓', localized('Move down'), 'Alt+↓'],
  ['last', '⤓', localized('Move last'), 'Ctrl+↓'],
  ['outdent', '⇤', localized('Outdent (move after parent)'), 'Ctrl+← / Shift+Tab'],
  ['indent', '⇥', localized('Indent (make a child of the previous node)'), 'Ctrl+→'],
];
/** Reason the operation is unavailable for the selected node, or null if it is available. */
export function reorderBlocked(where, n = firstSelected()) {
  const info = n && S.index.get(n.id);
  if (!info) return localized('Select a node');
  if (!info.parent) return localized('The root node stays in place');
  const i = info.parent.children.indexOf(n), last = info.parent.children.length - 1;
  if ((where === 'up' || where === 'first') && i === 0) return localized('Already first');
  if ((where === 'down' || where === 'last') && i === last) return localized('Already last');
  if (where === 'outdent' && !S.index.get(info.parent.id).parent) return localized('Nodes directly under the root are already at the highest level');
  if (where === 'indent' && i === 0) return localized('Indent requires a preceding sibling');
  return null;
}
/**
 * Change the order or level of a node. where: first | up | down | last | outdent | indent.
 * Descendants move with it, and Ctrl+Z restores.
 */
export async function reorder(where) {
  const n = firstSelected();
  const why = reorderBlocked(where, n);
  if (why) { notify(why, 'info'); return; }
  const info = S.index.get(n.id), sibs = info.parent.children, i = sibs.indexOf(n), pid = info.parent.id;
  let to;
  if (where === 'up') to = { parentId: pid, index: i - 1 };
  else if (where === 'down') to = { parentId: pid, index: i + 2 }; // Within the same parent, removing the node shifts the index
  else if (where === 'first') to = { parentId: pid, index: 0 };
  else if (where === 'last') to = { parentId: pid };
  else if (where === 'outdent') { const pp = S.index.get(pid).parent; to = { parentId: pp.id, index: pp.children.indexOf(info.parent) + 1 }; }
  else if (where === 'indent') to = { parentId: sibs[i - 1].id };
  else return;
  const move = { id: n.id, ...to };
  // Expand the new parent if collapsed. One undo restores both.
  const r = where === 'indent' && sibs[i - 1].collapsed
    ? await act('batch', { ops: [{ tool: 'update_node', args: { id: sibs[i - 1].id, collapsed: false } }, { tool: 'move_node', args: move }] })
    : await act('move_node', move);
  if (r && S.ui.sort?.by) notify(localized('The saved order changed. Clear the display sort to see it.'), 'info');
}
/** Sort the children in the data itself. */
export function sortChildren(by, dir = 'asc') {
  const n = firstSelected();
  if (!n || n.children.length < 2) { notify(localized('Select a node with at least two children'), 'info'); return; }
  act('sort_children', { id: n.id, by, dir });
}
export const CHILD_SORTS = [['text:asc', localized('Name (A–Z)')], ['text:desc', localized('Name (Z–A)')], ['createdAt:asc', localized('Creation order')], ['updatedAt:desc', localized('Recently updated')], ['children:desc', localized('Most children')]];
/** Ctrl+Z undoes the last change of anyone. If it was not the user's own, say whose it was. */
async function step(tool) {
  const r = await act(tool);
  if (!r) return;
  if (!r.ok) { notify(r.message); return; }
  if (!r.by || r.by === 'user') return;
  const vars = { name: whoLabel(r.by), node: r.text || '…', count: r.nodes };
  notify(tool === 'undo' ? localized('Undid a change by {name}: “{node}” ({count} nodes). Ctrl+Y brings it back.', vars) : localized('Redid a change by {name}: “{node}” ({count} nodes)', vars), 'info', { key: 'undo' });
}
export const undo = () => step('undo');
export const redo = () => step('redo');

export async function groupSelection(kind = 'boundary') {
  const ids = S.ui.selection || [];
  if (!ids.length) { notify(localized('Select a node first'), 'warn'); return; }
  // Create it with a temporary name and start editing in place, instead of asking for the name in a dialog
  const base = String(groupLabels[kind]);
  const used = new Set((S.doc.groups || []).map((g) => g.name));
  let name = base, i = 2;
  while (used.has(name)) name = base + ' ' + i++;
  const n = (S.doc.groups || []).length;
  const g = await act('create_group', { name, kind, nodeIds: ids, color: ['#f59e0b', '#10b981', '#6366f1', '#ef4444', '#06b6d4'][n % 5] });
  if (g) requestEdit('group', g.id);
}

/**
 * Start editing the name of a new group or relation in place.
 * Edit on the map if the label is visible there, otherwise on the groups tab (free groups, other views).
 */
export function requestEdit(kind, id) {
  let tries = 0;
  const go = () => {
    const ready = kind === 'group' ? (S.doc.groups || []).some((g) => g.id === id) : (S.doc.relations || []).some((r) => r.id === id);
    if (!ready && tries++ < 20) { setTimeout(go, 50); return; }
    const req = { kind, id, done: false };
    emit('edit-label', req);
  };
  setTimeout(go, 0);
}

/** Write a reference to the selected nodes into the AI input. */
export function sendSelectionToAI() {
  if (blockEdit()) return;
  const nodes = selectedNodes();
  if (!nodes.length) { notify(localized('Select a node first'), 'warn'); return; }
  // Insert it in the shared format (app/aimessage.js) within the text being typed. The user adds the instruction, so
  // no rules are included.
  // It is sent as typed keys, not as a paste, so keep it on one line without control characters. A line break would
  // submit it.
  const text = stripControls(`<mindmap-selection map="${attr(S.ui.map)}" nodes="${nodes.length}">${nodeRefs(nodes, 10).replace(/\n/g, ' ')}</mindmap-selection> `).replace(/\n/g, ' ');
  if (!agentReady(S.ui.agent)) { notify(localized('Start an AI in the AI panel before sending.'), 'warn'); return; }
  send({ type: 'pty', op: 'input', agent: S.ui.agent, data: text });
  emit('focus-terminal');
}

/**
 * Ask AI to check: send the selected nodes to AI with the request "Check this" (type: check). Available from
 * Ctrl+Shift+K, the context menu, and the AI check button above a node.
 * The text uses the same request format as comments and describes the nodes with their parents, siblings, children, and
 * times (nodeTag in app/aimessage.js). The instruction stays short, and AI decides what to check from that context.
 * To prevent sending by mistake, a small window counts three seconds. Moving the mouse, pressing a key, clicking, or
 * scrolling cancels it.
 *
 */
const CHECK_WAIT_MS = 3000, CHECK_MOVE_PX = 4;
let lastPointer = null, checkWait = null;
document.addEventListener('pointermove', (e) => { lastPointer = { x: e.clientX, y: e.clientY }; }, true);
export function askAICheck() {
  if (blockEdit()) return;
  const nodes = selectedNodes();
  if (!nodes.length) { notify(localized('Select a node first'), 'warn'); return; }
  if (checkWait) return; // Already counting (keys cancel it, so this comes from a menu or button)
  const ids = nodes.map((n) => n.id);
  const num = h('b', { class: 'aiwait-num' }, String(CHECK_WAIT_MS / 1000)), bar = h('i');
  let base = lastPointer && { ...lastPointer }, timer = 0, done = false;
  const win = openWindow({ id: 'ai-check-wait', kind: 'popover', cls: 'aiwait-pop', title: localized('Ask AI to check'),
    content: h('div', { class: 'aiwait' },
      h('div', { class: 'aiwait-row' }, num, h('span', {}, tn('seconds until this is sent ({count} nodes)', nodes.length))),
      h('div', { class: 'aiwait-bar' }, bar),
      h('div', { class: 'aiwait-target', title: nodes.map((n) => oneLine(n.text, 80)).join('\n') }, nodes.length > 1 ? localized('{name} and {count} more', { name: oneLine(nodes[0].text, 40), count: nodes.length - 1 }) : oneLine(nodes[0].text, 40)),
      h('p', { class: 'aiwait-help' }, localized('Move the mouse, press a key, or click to cancel'))),
    onClose: () => finish(false) });
  if (!win) return;
  const anchor = document.querySelector(`.node[data-id="${CSS.escape(ids[0])}"]`);
  placeNear(win.w, anchor);
  const onMove = (e) => {
    if (!base) { base = { x: e.clientX, y: e.clientY }; return; }
    if (Math.hypot(e.clientX - base.x, e.clientY - base.y) > CHECK_MOVE_PX) finish(false, localized('the mouse moved'));
  };
  const onKey = (e) => { if (e.repeat) { e.preventDefault(); e.stopImmediatePropagation(); return; } e.preventDefault(); e.stopImmediatePropagation(); finish(false, localized('a key was pressed')); };
  const onPress = () => finish(false, localized('the mouse was clicked'));
  const onWheel = () => finish(false, localized('the view was scrolled'));
  const onHide = () => { if (document.hidden) finish(false, localized('the page was hidden')); };
  const listen = (on) => {
    const m = on ? 'addEventListener' : 'removeEventListener';
    window[m]('pointermove', onMove, true); window[m]('keydown', onKey, true); window[m]('pointerdown', onPress, true);
    window[m]('wheel', onWheel, true); document[m]('visibilitychange', onHide);
  };
  function finish(send, why = '') {
    if (done) return;
    done = true; checkWait = null;
    clearInterval(timer); listen(false); win.close();
    if (send) { sendAICheck(ids); return; }
    setUI({}, { type: 'ai_check_canceled', nodes: ids, reason: String(why || localized('the window was closed')) });
    notify(why ? localized('Canceled the AI check because {reason}', { reason: why }) : localized('Canceled the AI check'), 'info');
  }
  checkWait = { cancel: () => finish(false) };
  listen(true);
  const start = performance.now();
  requestAnimationFrame(() => { bar.style.transitionDuration = CHECK_WAIT_MS + 'ms'; bar.style.width = '0%'; });
  timer = setInterval(() => {
    const left = CHECK_WAIT_MS - (performance.now() - start);
    if (left <= 0) finish(true);
    else num.textContent = String(Math.ceil(left / 1000));
  }, 100);
}
/** Send when the count ends (nodes selected at the start, except those removed meanwhile) */
function sendAICheck(ids) {
  const nodes = ids.map((id) => S.index.get(id)?.node).filter(Boolean);
  if (!nodes.length) { notify(localized('The nodes to send no longer exist'), 'warn'); return; }
  const seen = new Set(), [intent, request] = CHECK_PRESET;
  const text = composeRequest({
    from: messageWord(REQUEST_FROM_CHECK), count: tn('{count} nodes', nodes.length), intents: [intent], rules: [NODE_RULE],
    items: [tag('item', { n: 1 }, [
      nodes.length === 1 ? nodeTag(nodes[0], seen) : tag('nodes', { about: localized('The request applies to each of these nodes') }, nodes.map((n) => nodeTag(n, seen))),
      textTag('comment', { intent: intentName(intent) }, request),
    ])],
  });
  let noEnter = false;
  try { noEnter = localStorage.getItem('cmNoEnter') === '1'; } catch { /*  Send if it cannot be read */ }
  const agent = defaultAgent(), r = pasteToAgent(agent, text, { submit: !noEnter });
  if (!r.ok) { notify(r.reason, 'warn'); return; }
  setUI({}, { type: 'ai_check_sent', nodes: nodes.map((n) => n.id), agent });
  if (S.ui.aiOpen !== false || noEnter) notify(noEnter ? tn('Inserted a request to check {count} nodes in the AI prompt', nodes.length) : tn('Asked AI to check {count} nodes', nodes.length), 'success');
}

// ---------- Context menu ----------
// items: [{ label, key?, run() } | { label, sub: () => [items…] } | '-'].
// An item with sub (▸) opens the next menu beside it on hover or click, while the first menu stays open.
// Its first item is level with the hovered item, to the right of the menu, or to the left if there is no room.
// Moving to another item closes the next menu. Choosing an item closes all menus and then runs it. Plugin items (sub
// of menuItem) work the same way.
const placeMenu = (el, x, y) => {
  const r = el.getBoundingClientRect();
  el.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
  el.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
};
function buildMenu(items, attrs) {
  const menu = h('div', attrs);
  let openFor = null; // Item whose next menu is open
  const closeSub = () => { menu._sub?._close?.(); menu._sub?.remove(); menu._sub = null; openFor?.classList.remove('sub-open'); openFor = null; };
  menu._close = closeSub;
  const openSub = (btn, it) => {
    if (openFor === btn) return;
    closeSub();
    let list = [];
    try { list = (it.sub() || []).filter(Boolean); } catch (err) { console.error(err); }
    if (!list.length) return;
    const sub = buildMenu(list, { class: 'menu submenu ctx-sub', 'data-area': 'menu' });
    // Append to the document, since positions inside the first menu would be relative to it. Closing and outside
    // clicks also consider .ctx-sub.
    document.body.append(sub);
    const mr = menu.getBoundingClientRect(), br = btn.getBoundingClientRect(), sr = sub.getBoundingClientRect();
    const cs = getComputedStyle(sub), padTop = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.borderTopWidth) || 0);
    let x = mr.right - 2;
    if (x + sr.width > innerWidth - 8) x = mr.left - sr.width + 2; // Place it on the left if there is no room on the right
    placeMenu(sub, x, br.top - padTop);
    menu._sub = sub; openFor = btn; btn.classList.add('sub-open');
  };
  for (const it of items) {
    if (it === '-') { menu.append(h('hr')); continue; }
    if (it.sub) {
      const btn = h('button', { class: 'has-sub', onmouseenter: () => openSub(btn, it), onclick: (e) => { e.stopPropagation(); openSub(btn, it); } },
        String(it.label).replace(/\s*▸$/, ''), h('span', { class: 'sub-arrow' }, '▸'));
      menu.append(btn);
    } else {
      menu.append(h('button', { onmouseenter: closeSub, onclick: () => { closeMenu(); it.run(); } }, it.label, it.key ? h('kbd', {}, it.key) : null));
    }
  }
  return menu;
}
export function showMenu(x, y, items) {
  closeMenu();
  document.addEventListener('keydown', onMenuKey, true);
  const menu = buildMenu(items.filter(Boolean), { class: 'menu', id: 'ctxmenu', 'data-area': 'menu' });
  // Hint that Ctrl+P (app/palette.js) finds and runs the same items by text
  menu.append(h('div', { class: 'menu-foot' }, h('kbd', {}, 'Ctrl+P'), localized(' Find commands by typing in Japanese, romaji, or English')));
  document.body.appendChild(menu);
  placeMenu(menu, x, y);
  setTimeout(() => document.addEventListener('pointerdown', onAway, { once: true }), 0);
}
const onAway = (e) => { if (!e.target.closest('#ctxmenu, .ctx-sub')) closeMenu(); else document.addEventListener('pointerdown', onAway, { once: true }); };
// Escape closes only the menu and keeps the selection
const onMenuKey = (e) => { if (e.key !== 'Escape') return; e.preventDefault(); e.stopPropagation(); closeMenu(); };
export function closeMenu() { document.removeEventListener('keydown', onMenuKey, true); document.getElementById('ctxmenu')?.remove(); document.querySelectorAll('.ctx-sub').forEach((x) => x.remove()); }

/** Context menu items from plugins that apply to the node. Plugin errors stay contained. */
function pluginMenu(n) {
  const out = [];
  for (const d of menuItems) {
    try { if (d.when && !d.when(n)) continue; } catch (err) { pluginErrors.report(d.plugin, err); continue; }
    // Items with sub(node), which returns a list of items, show ▸ and open the next menu on hover
    if (d.sub) out.push({ label: d.label, sub: () => { try { return d.sub(n); } catch (err) { pluginErrors.report(d.plugin, err); return []; } } });
    else out.push({ label: d.label, run: () => { try { return d.run(n); } catch (err) { pluginErrors.report(d.plugin, err); } } });
  }
  return out;
}
/**
 * Contents of the panels submenu: show or hide each tab of the left panel, the metadata panel, and the AI terminal (✓
 * = shown).
 */
export function panelMenuItems() {
  const leftTab = S.ui.leftTab || 'filter', mark = (on) => (on ? '✓ ' : '　');
  return [
    ...leftTabList().map(([tab, label]) => { // Built-in and plugin tabs (app/core.js)
      const on = !!S.ui.leftOpen && leftTab === tab;
      return { label: mark(on) + localized('Left panel: {name}', { name: label }), run: () => setUI(on ? { leftOpen: false } : { leftOpen: true, leftTab: tab }) };
    }),
    S.ui.leftOpen ? { label: '　' + localized('Close left panel'), run: () => setUI({ leftOpen: false }) } : null,
    '-',
    ...(IS_VIEW ? [] : [
      { label: mark(isWide()) + (isWide() ? localized('Widen the map (restore side panels)') : localized('Widen the map (hide side panels)')), key: 'Alt+0', run: toggleWide },
      { label: mark(!!S.ui.inspectorOpen) + localized('Details panel (right)'), run: () => setUI({ inspectorOpen: !S.ui.inspectorOpen }) },
      { label: mark(S.ui.aiOpen !== false) + localized('AI terminal'), run: () => setUI({ aiOpen: S.ui.aiOpen === false }) },
      !S.ui.agent ? null : aiAway(S.ui.agent) ? { label: mark(false) + localized('Return AI to this window'), run: () => bringAIBack(S.ui.agent) } : { label: mark(false) + localized('Move AI to its own window'), run: () => openAIWindow(S.ui.agent) },
    ]),
  ].filter(Boolean);
}
/**
 * Widen the map (⛶ in the toolbar, Alt+0): hide both side panels, or show them again. The left tab, AI terminal, zoom,
 * and selection stay as they are.
 * ui.wide remembers which panels were open. Opening a panel by hand meanwhile takes priority and clears it
 * (app/main.js).
 *
 */
export const isWide = () => !IS_VIEW && !!S.ui.wide && !S.ui.leftOpen && !S.ui.inspectorOpen;
export function toggleWide() {
  if (IS_VIEW) { setUI({ leftOpen: false }); return; }
  const { leftOpen, inspectorOpen, wide } = S.ui, back = isWide();
  if (!back && !leftOpen && !inspectorOpen) { notify(localized('The side panels are already hidden'), 'info'); return; }
  const patch = back ? { leftOpen: !!wide.leftOpen, inspectorOpen: !!wide.inspectorOpen, wide: null }
    : { leftOpen: false, inspectorOpen: false, wide: { leftOpen: !!leftOpen, inspectorOpen: !!inspectorOpen } };
  views.get('map').keepPlace(() => setUI(patch));
}
/** Open the panels menu on its own at a position. */
export function panelMenu(x, y) { showMenu(x, y, panelMenuItems()); }
/** Panels item of the context menu, used on nodes and on the empty map. Opens beside it on hover. */
export const panelMenuItem = () => ({ label: localized('Toggle panels'), sub: panelMenuItems });
export function nodeMenu(e, id) {
  e.preventDefault();
  if (!(S.ui.selection || []).includes(id)) select([id]);
  showMenu(e.clientX, e.clientY, nodeMenuItems(id));
}
/** Context menu items of a link. n = { text, link } (shared by nodes and by files in the Files view, plugins/explorer/) */
export const linkMenuItems = (n) => [
  // An image link can open in a large view
  n.link && linkIsImage(n.link) ? { label: localized('View full-size image'), run: () => openImageViewer(n.link, { title: n.text }) } : null,
  // For a local file or folder: open it in the default app, open its folder, or copy its path.
  // Files open according to the permissions, or a dialog explains why not. Folders open in the file manager
  // (app/launch.js)
  ...(n.link && isLocalLink(n.link) ? [
    { label: !linkExt(n.link) ? localized('Open link') : canLaunch(n.link) && linkIsExec(n.link) ? localized('Run…') : localized('Open file…'), run: () => openLocalLink(n.link, { title: n.text }) },
    { label: localized('Open containing folder'), run: () => act('open_path', { path: cleanLink(n.link), folder: true }) },
    { label: localized('Copy path'), run: () => copyText(cleanLink(n.link), localized('Path')) },
  ] : n.link ? [
    { label: localized('Open link'), run: () => openWebLink(n.link) },
    { label: localized('Copy link'), run: () => copyText(n.link, localized('Link')) },
  ] : []),
].filter(Boolean);
/**
 * Open a local link when clicked (📄 on a node, and the Files view). Images open in a large view, and others after a
 * dialog
 */
export function openLinkFile(n) {
  if (linkIsImage(n.link)) return openImageViewer(n.link, { title: n.text });
  const viewer = service('markdownLink'); // Plugin that shows the contents of text and Markdown files
  return viewer ? viewer.openLocalFile(n) : openLocalLink(n.link, { title: n.text });
}
/** Context menu of a node in a view-only window (without items that make changes) */
function viewMenuItems(id, n) {
  return [
    { label: localized('↗ Open in main'), run: openInMain },
    '-',
    { label: localized('Copy branch'), key: 'Ctrl+C', run: copyFromButton },
    { label: localized('Copy text'), key: 'Alt+C', run: copyNodeText },
    n.note ? { label: localized('Read note'), run: () => beginEditNote(id) } : null,
    n.note ? { label: localized('Copy note'), key: 'Alt+Shift+C', run: copyNodeNotes } : null,
    ...linkMenuItems(n),
    '-',
    n.children.length ? { label: n.collapsed ? localized('Expand') : localized('Collapse'), key: 'Space', run: () => toggleCollapse(id) } : null,
    n.children.length ? { label: localized('Filter descendants…'), key: '/', run: () => openBranchFilter() } : null,
    recallMenuItem(id),
    '-',
    panelMenuItem(),
  ].filter(Boolean);
}
/** Context menu items of a node, shared by right-click and the command palette (app/palette.js). Add new items only here. */
export function nodeMenuItems(id) {
  const n = S.index.get(id).node;
  if (IS_VIEW) return viewMenuItems(id, n);
  return [
    { label: localized('Add child node'), key: 'Tab', run: addChild },
    { label: localized('Add sibling node'), key: 'Enter', run: addSibling },
    { label: localized('Edit text'), key: 'F2', run: () => beginEdit(id) },
    { label: localized('Split…'), key: 'Alt+S', run: () => openSplit(id) },
    (S.ui.selection || []).length > 1 ? { label: tn('Merge {count} nodes…', S.ui.selection.length), key: 'Alt+J', run: mergeSelected } : null,
    '-',
    S.index.get(id).parent ? { label: localized('Cut'), key: 'Ctrl+X', run: cutFromButton } : null,
    { label: localized('Copy branch'), key: 'Ctrl+C', run: copyFromButton },
    { label: localized('Copy text'), key: 'Alt+C', run: copyNodeText },
    S.index.get(id).parent ? { label: localized('Paste as next sibling'), key: 'Ctrl+V', run: () => pasteFromButton('sibling') } : null,
    { label: localized('Paste as child'), key: 'Ctrl+Shift+V', run: () => pasteFromButton('child') },
    '-',
    { label: localized('Edit tags, attributes, and icons…'), key: 'Ctrl+Shift+3', run: () => openTagPicker() },
    { label: n.note ? localized('Edit note') : localized('Add note'), key: 'Alt+M', run: () => beginEditNote(id) },
    selectedNodes().some((x) => (x.note || '').trim()) ? { label: localized('Copy note'), key: 'Alt+Shift+C', run: copyNodeNotes } : null,
    { label: n.link ? localized('Edit link…') : localized('Add link…'), run: () => openLinkEditor() },
    ...linkMenuItems(n),
    // Pin or unpin notes of the selected nodes, including the clicked one, that have notes
    (() => {
      const targets = selectedNodes();
      const withNote = targets.filter((x) => (x.note || '').trim() !== '');
      const allPinned = withNote.length > 0 && withNote.every((x) => x.notePinned);
      return { label: allPinned ? localized('Unpin note') : localized('Pin note'), run: () => toggleNotePins(targets) };
    })(),
    // Pin images of the selected nodes that link to images. Hidden if there are none.
    (() => {
      const withImg = selectedNodes().filter((x) => x.link && linkIsImage(x.link));
      if (!withImg.length) return null;
      return { label: withImg.every((x) => x.linkPinned) ? localized('Unpin image') : localized('Pin image'), run: () => toggleImagePins(withImg) };
    })(),
    (() => {
      const targets = selectedNodes(), allPinned = targets.every((x) => x.textPinned);
      return { label: allPinned ? localized('Unpin full text') : localized('Pin full text'), run: () => toggleTextPins(targets) };
    })(),
    n.children.length ? { label: n.collapsed ? localized('Expand') : localized('Collapse'), key: 'Space', run: () => toggleCollapse(id) } : null,
    (S.ui.selection || []).length > 1 ? { label: localized('Filter selection ({count})…', { count: S.ui.selection.length }), key: '/', run: () => openBranchFilter() }
      : n.children.length ? { label: localized('Filter descendants…'), key: '/', run: () => openBranchFilter() } : null,
    recallMenuItem(id),
    { label: localized('View in another window (view-only)'), run: () => openViewWindow({ node: id }) },
    S.index.get(id).parent || n.children.length > 1 ? { label: localized('Change order and hierarchy'), sub: () => reorderItems(n) } : null,
    '-',
    { label: localized('Edit group membership…'), run: () => openGroupPicker() },
    { label: localized('Add boundary'), run: () => groupSelection('boundary') },
    { label: localized('Add summary'), run: () => groupSelection('summary') },
    { label: localized('Add to a group'), run: () => groupSelection('set') },
    lockMenuItem(id),
    '-',
    { label: localized('Ask AI to check (sends after 3 seconds)'), key: 'Ctrl+Shift+K', run: askAICheck },
    { label: localized('📎 Insert a reference in the AI prompt (you write the rest)'), run: sendSelectionToAI },
    // Items from plugins (menuItems in app/core.js), such as finding similar nodes
    ...pluginMenu(n),
    '-',
    panelMenuItem(),
    '-',
    { label: localized('Delete'), key: 'Del', run: deleteSelected },
  ].filter(Boolean);
}

/**
 * Pin or unpin notes, which keeps them visible on the map. Applies only to nodes with notes.
 * Pins all if any is unpinned, otherwise unpins all. One change and one undo.
 */
export function toggleNotePins(nodes) {
  const withNote = nodes.filter((n) => (n.note || '').trim() !== '');
  if (!withNote.length) { notify(localized('Add a note before pinning it'), 'warn'); return; }
  const on = !withNote.every((n) => n.notePinned);
  const ids = withNote.filter((n) => !!n.notePinned !== on).map((n) => n.id);
  if (ids.length) act('batch', { ops: ids.map((id) => ({ tool: 'update_node', args: { id, notePinned: on } })) });
}

/**
 * Pin or unpin linked images, which keeps them visible on the map. Applies only to nodes that link to images.
 * Pins all if any is unpinned, otherwise unpins all. One change and one undo.
 */
export function toggleImagePins(nodes) {
  const withImg = nodes.filter((n) => n.link && linkIsImage(n.link));
  if (!withImg.length) { notify(localized('Add an image link before pinning it, such as PNG, JPG, GIF, WebP, or SVG'), 'warn'); return; }
  return toggleLinkPins(withImg);
}

/** Pin or unpin the links of nodes already limited to types that can be previewed. */
export function toggleLinkPins(nodes) {
  const on = !nodes.every((n) => n.linkPinned);
  const ops = nodes.filter((n) => !!n.linkPinned !== on).map((n) => ({ tool: 'update_node', args: { id: n.id, linkPinned: on } }));
  if (ops.length) return act('batch', { ops });
}

/**
 * Pin or unpin full text, which keeps long text on the map without shortening it and affects the layout.
 * Pins all if any is unpinned, otherwise unpins all. One change and one undo.
 */
export function toggleTextPins(nodes) {
  if (!nodes.length) { notify(localized('Select a node first'), 'warn'); return; }
  const on = !nodes.every((n) => n.textPinned);
  const ids = nodes.filter((n) => !!n.textPinned !== on).map((n) => n.id);
  if (ids.length) act('batch', { ops: ids.map((id) => ({ tool: 'update_node', args: { id, textPinned: on } })) });
  notify(on ? localized('Full text pinned. Repeat the action to unpin it.') : localized('Full text unpinned'));
}

/** Contents of the submenu for order and level, with only the available operations. */
function reorderItems(n) {
  const movable = !!S.index.get(n.id).parent, many = n.children.length > 1;
  return [
    ...(movable ? REORDER.filter(([w]) => !reorderBlocked(w, n)).map(([w, sym, label, key]) => ({ label: sym + '　' + label, key: key.split(' / ')[0], run: () => reorder(w) })) : []),
    movable && many ? '-' : null,
    ...(many ? CHILD_SORTS.map(([v, label]) => ({ label: localized('Sort children: {order}', { order: label }), run: () => { const [by, dir] = v.split(':'); sortChildren(by, dir); } })) : []),
  ].filter(Boolean);
}

/**
 * The / key analyzes and filters the selected branch (also the root), or the selection if several nodes are selected.
 * Without a selection, or on a root without children, it goes to the search field.
 */
function branchFilterKey() {
  const n = firstSelected();
  if ((S.ui.selection || []).length > 1 || (n && n.children.length)) { openBranchFilter(); return; }
  if (n && n.children.length === 0 && S.index.get(n.id).parent) { notify(localized('Select a node with children to filter its branch'), 'info'); return; }
  setUI({ leftOpen: true, leftTab: 'filter' }); setTimeout(() => document.getElementById('f-text')?.focus(), 50);
}

// ---------- Keyboard ----------
const isAltKey = (e, code) => e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === code;
function isShortcutsKey(e) {
  return !e.ctrlKey && !e.metaKey && !e.altKey &&
    (e.key === '?' || e.key === '？' || (e.shiftKey && e.code === 'Slash'));
}

export function installKeys() {
  document.addEventListener('compositionstart', () => { composing = true; }, true);
  document.addEventListener('compositionend', () => { composing = false; }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (composing || e.isComposing || e.keyCode === 229)) return;
    if (!(e.key.startsWith('Arrow') || e.key === 'Tab')) commitSelection(); // Save the selection made while an arrow key was held down before any other operation
    if (editing || !S.doc || pickerOpen()) return;
    const t = e.target;
    // F3 and Shift+F3 step through the nodes that match the filter, also while typing in the search field but not in
    // the terminal
    if (e.key === 'F3' && !e.ctrlKey && !e.metaKey && !e.altKey && !t.closest?.('.xterm, #ai')) { e.preventDefault(); stepMatch(e.shiftKey ? -1 : 1); return; }
    if (t.closest && t.closest('input, textarea, select, [contenteditable="true"], [contenteditable="plaintext-only"], .xterm, #ai, .popover, .modal, .win')) return;
    // Use the physical key, so that it works during Japanese input, and handle it before a table cell starts editing
    if (isShortcutsKey(e)) {
      e.preventDefault();
      if (!e.repeat) showShortcuts();
      return;
    }
    const ctrl = e.ctrlKey || e.metaKey;
    const view = views.get(S.ui.view);
    const k = e.key;
    let handled = true;
    // Keys of the current view, such as moving and editing cells in the table. Stop here if it returns true.
    if (!ctrl && !e.altKey && view?.onKey?.(e)) { e.preventDefault(); return; }
    if (ctrl && k.toLowerCase() === 'z' && !e.shiftKey) undo();
    else if (ctrl && (k.toLowerCase() === 'y' || (k.toLowerCase() === 'z' && e.shiftKey))) redo();
    else if (ctrl && k.toLowerCase() === 'f') { setUI({ leftOpen: true, leftTab: 'filter' }); setTimeout(() => document.getElementById('f-text')?.focus(), 50); }
    else if (ctrl && k.toLowerCase() === 'a') select([...S.index.keys()]);
    else if (ctrl && !e.altKey && !e.shiftKey && k.startsWith('Arrow')) reorder({ ArrowUp: 'first', ArrowDown: 'last', ArrowLeft: 'outdent', ArrowRight: 'indent' }[k]);
    // Ctrl+Shift+3 opens the tag window. "#" alone would conflict with typing "#" to start editing.
    else if (ctrl && !e.altKey && (k === '#' || k === '＃' || (e.shiftKey && e.code === 'Digit3'))) openTagPicker();
    else if (ctrl && e.shiftKey && !e.altKey && e.code === 'KeyK') { if (!e.repeat) askAICheck(); }
    else if (ctrl) handled = false;
    else if (e.altKey && (k === 'ArrowUp' || k === 'ArrowDown')) reorder(k === 'ArrowUp' ? 'up' : 'down');
    else if (e.altKey && e.code === 'KeyC') { if (e.shiftKey) copyNodeNotes(); else copyNodeText(); }
    else if (isAltKey(e, 'KeyM')) { if (!e.repeat) { const n = firstSelected(); if (n) beginEditNote(n.id); } }
    else if (isAltKey(e, 'KeyS')) { if (!e.repeat) splitSelected(); }
    else if (isAltKey(e, 'KeyJ')) { if (!e.repeat) mergeSelected(); }
    else if (e.altKey && !e.shiftKey && k === '0') { if (!e.repeat) toggleWide(); }
    else if (e.altKey && /^[1-9]$/.test(k)) { const v = [...views.values()][Number(k) - 1]; if (v) setUI({ view: v.id }, { type: 'view', view: v.id }); else handled = false; }
    else if (e.altKey) handled = false;
    else if (k === ':' || k === '：' || k === ';') openTagPicker(undefined, { icons: true }); // Icons are tags too. Open the tag window with the icon list expanded.
    else if (runKeyBinding(k, e)) { /* Plugin keys (keyBindings in app/core.js), such as @ for a comment to AI */ }
    else if (k === '/' || k === '／') branchFilterKey();
    else if (k === 'Home') views.get(S.ui.view)?.fit?.();
    else if (k === 'Tab' && e.shiftKey) reorder('outdent');
    else if (k === 'Tab' || k === 'Insert') addChild();
    else if (k === 'Enter') addSibling();
    else if (k === 'F2') { const n = firstSelected(); if (n) beginEdit(n.id); }
    else if (k === 'Delete' || k === 'Backspace') deleteSelected();
    else if (k === ' ') toggleCollapse();
    else if (k === 'Escape') select([]);
    else if (k.startsWith('Arrow') && view?.navigate) view.navigate(k.slice(5).toLowerCase(), e.shiftKey, e.repeat); // Delay saving the selection while the key is held down, for speed
    else if (k.length === 1 && !e.altKey && firstSelected() && /\S/.test(k)) { handled = false; /* Typing a character starts editing */ beginEdit(firstSelected().id); }
    else handled = false;
    if (handled) e.preventDefault();
  });
}

// ---------- Stepping through the matching nodes (F3, Shift+F3, and ◀ ▶ in the filter panel) ----------
/**
 * Current state { active: whether a filter is active, count: number of matches, pos: number of the selected match (0 if
 * it does not match) }. Views that list something other than nodes use matches() of filterTarget
 */
function matchState() {
  const own = filterTarget()?.matches?.();
  if (own) return own;
  const m = matchOrder();
  return { active: m.active, count: m.ids.length, pos: m.ids.indexOf((S.ui.selection || []).slice(-1)[0]) + 1 };
}
/** dir: 1 = next, -1 = previous. If the selected node does not match, go to the next (previous) match in screen order */
export async function stepMatch(dir = 1) {
  const target = filterTarget(), st = matchState(), name = target?.name || localized('node');
  if (!st.active) { notify(localized('No filter is active. Enter search text or add a condition to step through each matching {name}.', { name }), 'info'); return; }
  if (!st.count) { notify(localized('No matching {name} was found', { name }), 'info'); return; }
  if (target?.step) { target.step(dir); return; }
  const m = matchOrder();
  const cur = (S.ui.selection || []).slice(-1)[0];
  let i = m.ids.indexOf(cur);
  if (i >= 0) i = (i + dir + m.ids.length) % m.ids.length;
  else {
    const at = m.all.indexOf(cur), hitAt = new Set(m.ids);
    const after = at < 0 ? [] : dir > 0 ? m.all.slice(at + 1) : m.all.slice(0, at).reverse();
    const next = after.find((id) => hitAt.has(id));
    i = next ? m.ids.indexOf(next) : dir > 0 ? 0 : m.ids.length - 1;
  }
  const id = m.ids[i], map = S.ui.map, fold = m.folded.get(id);
  if (fold?.groups.length) setStructClosed(fold.groups, false); // Open the collapsed groups of the arrangement (this screen only)
  if (fold?.nodes.length) { await act('reveal_node', { map, id }); if (S.ui.map !== map) return; } // Open the collapsed branches
  select([id]);
  requestAnimationFrame(() => requestAnimationFrame(() => views.get(S.ui.view)?.reveal?.(id, 60)));
}
/**
 * The control "◀ 3 / 12 ▶". st: same shape as matchState. step(1 | -1): next or previous. prev, next: button
 * descriptions. unit: text after the numbers. keys: keys for previous and next
 */
export function stepper(st, step, { prev, next, unit = '', keys = ['', ''] }) {
  const btn = (dir, mark, label, key) => h('button', { class: 'mini', disabled: !st.active || !st.count, title: key ? localized('{label} ({key})', { label, key }) : label, onclick: () => step(dir) }, mark);
  return h('span', { class: 'match-step' }, btn(-1, '◀', prev, keys[0]),
    h('span', { class: 'match-pos', style: { minWidth: String(st.count).length * 2 + 3 + unit.length * 2 + 'ch' }, title: localized('Position of the selection (“–” if it does not match)') }, stepText(st) + unit),
    btn(1, '▶', next, keys[1]));
}
const stepText = (st) => (st.active ? `${st.pos || '–'} / ${st.count}` : '–');
/** "◀ 3 / 12 ▶" for matches (filter panel and Files view) */
export function matchStepper() {
  const name = filterTarget()?.name || localized('node');
  const el = stepper(matchState(), stepMatch, { prev: localized('Previous matching {name}', { name }), next: localized('Next matching {name}', { name }), keys: ['Shift+F3', 'F3'] });
  el.classList.add('hits');
  return el;
}
/**
 * Update only the number and the enabled state of the matchSteppers on the screen, without rebuilding the field (while
 * typing, or when only the selection changed)
 */
export function refreshMatchStep() {
  const els = document.querySelectorAll('.match-step.hits');
  if (!els.length) return;
  const st = matchState();
  for (const el of els) { el.querySelector('.match-pos').textContent = stepText(st); el.querySelectorAll('button').forEach((b) => { b.disabled = !st.active || !st.count; }); }
}

// ---------- List of shortcuts, used for both the toolbar hints and the "?" window ----------
const shortcuts = () => [
  [localized('Create and edit nodes'), [['Tab', localized('Add child node')], ['Enter', localized('Add sibling node')], [localized('Click text / F2 / type'), localized('Edit text. Click a position to place the cursor, or click the border to select the node.')], ['Alt+M', localized('Add or edit the note of the selected node')], ['Delete', localized('Delete')], ['Alt+S', localized('Split the selected node into several')], ['Alt+J', localized('Merge the selected nodes')], ['Ctrl+C / Ctrl+X', localized('Copy / cut branches, including text, notes, and tags')], ['Alt+C', localized('Copy text from the selected nodes')], ['Alt+Shift+C', localized('Copy selected nodes\' notes, separated by blank lines')], ['Ctrl+V', localized('Paste after the selected node as siblings. Lists from other apps are supported.')], ['Ctrl+Shift+V', localized('Paste as child')], ['Ctrl+Shift+3', localized('Edit tags, attributes, and icons. Press Ctrl with the # key.')], [':', localized('Show icon tags')], ['@', localized('Add an AI comment to send later')], ['Ctrl+Shift+K', localized('Ask AI to check the selected nodes. The request includes their parents, siblings, and children and is sent after 3 seconds. Move the mouse or press a key to cancel.')], ['Ctrl+@', localized('Enter comment mode. Click a node or screen control to comment. Press Esc to leave.')], [localized('Drag'), localized('Move selected nodes under another node')]]],
  [localized('While editing a single line'), editKeys().normal],
  [localized('While editing multiline text'), editKeys().long],
  [localized('While editing any text'), editKeys().common],
  [localized('Change branch order and hierarchy'), [['Alt+↑ / Alt+↓', localized('Move up / down')], ['Ctrl+↑ / Ctrl+↓', localized('Move first / last')], ['Ctrl+← / Shift+Tab', localized('Outdent (move after parent)')], ['Ctrl+→', localized('Indent (make a child of the previous node)')], [localized('Right-click'), localized('Use Change order and hierarchy to reorder children')]]],
  [localized('Navigation and selection'), [['↑ / ↓', localized('Move between siblings and nearby branches (← / → in the organization chart)')], ['← / →', localized('Move toward the parent or children (↑ / ↓ in the organization chart)')], [localized('Shift+arrow'), localized('Extend selection')], [localized('Ctrl+click'), localized('Select multiple nodes')], [localized('Right-drag background / Shift+drag background'), localized('Select nodes in a rectangle. Hold Ctrl to add to the selection.')], ['Ctrl+A', localized('Select all')], ['Esc', localized('Clear selection')], ['Space', localized('Collapse / expand')]]],
  [localized('Display'), [['Ctrl+P', localized('Search the toolbar and context-menu commands in Japanese, romaji, or English')], () => { const list = [...views.values()].slice(0, 9); return [list.map((_, i) => 'Alt+' + (i + 1)).join(' / '), localized('Switch to {views}', { views: list.map((v) => v.name).join(' / ') })]; }, ['Alt+0', localized('Widen the map: hide both side panels, or show them again')], ['Home', localized('Fit the map')], [localized('Ctrl+scroll'), localized('Zoom the map, outline, table, or overview')], [localized('Scroll wheel'), localized('Pan the map vertically. Also moves the viewport in the overview.')], [localized('Shift+scroll'), localized('Pan horizontally in the map or overview')], [localized('Drag background'), localized('Pan the map')], [localized('Hold left or right button on background + scroll'), localized('Zoom the map around the pointer')], ['Ctrl+F', localized('Search or filter the whole map')], ['F3 / Shift+F3', localized('Select the next / previous node that matches the filter or search. Also works while typing in the search field.')], ['/', localized('Filter the selected branch')], ['Shift+/ (?)', localized('Keyboard shortcuts')]]],
  [localized('Numeric tag and attribute fields'), [['↑ / ↓', localized('Change the value. Hold Shift for a step ten times larger.')], [localized('Scroll wheel'), localized('Focus the field before scrolling to change its value')], ['＋ / −', localized('Use the buttons that appear next to the active field')]]],
  [localized('Cancel'), [['Ctrl+Z', localized('Undo a change, including AI edits')], ['Ctrl+Y', localized('Redo')]]],
];
export function showShortcuts() {
  const d = openDialog({ id: 'shortcuts', title: localized('Keyboard shortcuts'), closeOnAway: true,
    onKey: (e) => {
      if (!d.w.contains(e.target) || !isShortcutsKey(e)) return false;
      e.preventDefault(); e.stopPropagation();
      if (!e.repeat) d.close();
      return true;
    },
    content: [
      h('div', { class: 'shortcuts' }, shortcuts().map(([title, list]) => h('section', {}, h('h3', {}, title), list.map((row) => (typeof row === 'function' ? row() : row)).map(([key, label]) => h('div', { class: 'sc-row' }, h('span', { class: 'sc-keys' }, key.split(' / ').map((k, i) => [i ? ' / ' : '', h('kbd', {}, k)])), h('span', {}, label)))))),
      h('p', { class: 'muted' }, localized('Click the map before using a shortcut. Japanese input can intercept : # @ /.'))] });
}

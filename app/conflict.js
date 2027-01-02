// Saves node text and notes, and shows a window if saving fails (choose which text to keep, or keep yours and save
// again).
// Sends the text from the start of editing (expect of update_node). If someone else, such as AI, changed the same field
// meanwhile, asks instead of overwriting.
// If only another node or field (such as tags) changed, saves without asking.
import { S, on, call, h, copyText, notify, fmtDate, actorLabel, hintHiddenDisplay } from '/app/core.js';
import { openDialog } from '/app/dialog.js';
import { confirmAction } from '/app/window.js';
import { isConflict, oneLine } from '/shared/model.js';
import { textFor } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);

const LABEL = { text: localized('text'), note: localized('note') };
const same = (a, b) => String(a ?? '').replace(/\r\n?/g, '\n') === String(b ?? '').replace(/\r\n?/g, '\n');

/**
 * Save the text or note of a node. Returns true if saved. Otherwise opens a window and returns false (the window
 * continues).
 * @param {{map:string, id:string, field:'text'|'note', value:string, original:string, extra?:(value:string,
 * attrs:object)=>object[]}} o
 * original: text at the start of editing. extra: operations to run together (ops of batch, undone in one step). attrs:
 * current tags
 *
 */
export async function saveField(o) {
  const attrs = o.attrs || S.index.get(o.id)?.node.meta?.attrs || {};
  const patch = o.patch && o.field === 'note' && !String(o.value ?? '').trim()
    ? Object.fromEntries(Object.entries(o.patch).filter(([k, v]) => !(k === 'notePinned' && v)))
    : o.patch;
  const update = { id: o.id, [o.field]: o.value, ...(patch || {}), expect: { [o.field]: o.original } };
  const extra = o.extra?.(o.value, attrs) || [];
  const [tool, args] = extra.length ? ['batch', { map: o.map, ops: [{ tool: 'update_node', args: update }, ...extra] }] : ['update_node', { map: o.map, ...update }];
  try { await call(tool, args); } catch (err) {
    if (err.canceled) { notify(err.message, 'info'); return false; } // The user decided not to return a deep node to the surface
    const clash = isConflict(err);
    let now = null;
    if (clash) { try { now = await call('get_node', { map: o.map, id: o.id }); } catch { /*  If it cannot be read, show the "could not save" window */ } }
    if (now) askWhich(o, now); else askRetry(o, err.text || err.message);
    return false;
  }
  try { hintHiddenDisplay(tool, args); } catch (err) { console.error(err); }
  return true;
}

// Text in an open window is also kept in this browser tab, so that it survives a reload (after a server restart or a
// program change)
const KEEP = 'mindmap.unsaved', open = new Map();
let seq = 0;
const keep = () => { try { if (open.size) sessionStorage.setItem(KEEP, JSON.stringify([...open.values()])); else sessionStorage.removeItem(KEEP); } catch { /*  The window works without it */ } };
function remember({ map, id, field, value, original }, clash) {
  const k = ++seq, set = (v) => { open.set(k, { map, id, field, value: v, original, clash }); keep(); };
  set(value);
  return { set, done: () => { open.delete(k); keep(); } };
}
const offFirst = on('doc', () => {
  offFirst();
  let left = [];
  try { left = JSON.parse(sessionStorage.getItem(KEEP) || '[]'); } catch { /*  Nothing if it cannot be read */ }
  for (const { clash, ...o } of left) if (clash) saveField(o); else askRetry(o, localized('The page was reloaded. Your text is not saved yet.'));
});

const box = (value, label, more = {}) => h('textarea', { class: 'cf-text', rows: 6, readonly: true, 'aria-label': label, ...more }, value);
const head = (title, sub, value) => h('div', { class: 'cf-head' }, h('b', {}, title), sub ? h('span', { class: 'muted' }, sub) : null,
  h('button', { class: 'mini', title: localized('Copy this text to the clipboard'), onclick: () => copyText(value(), localized('Text')) }, localized('⧉ Copy')));

/** Someone else changed it first: choose which text to keep */
function askWhich(o, now) {
  const theirs = now[o.field] || '', sys = now.meta?.system || {}, who = actorLabel(sys.updatedBy) || localized('Someone else');
  const what = LABEL[o.field];
  let chosen = false;
  const kept = remember(o, true);
  const dlg = openDialog({
    cls: 'cf-dialog', title: localized('The {field} changed while you were editing', { field: what }), confirmOnClose: true, hasDraft: () => !chosen, onClose: kept.done,
    note: localized('While you were writing the {field} of “{node}”, the same field was changed. Changed by: {who}. Your text is not saved yet. Which text do you want to keep?', { node: oneLine(now.text, 40) || localized('(no text)'), field: what, who }),
    content: [
      h('div', { class: 'cf-cols' },
        h('div', {}, head(localized('Current text'), [who, ' · ', fmtDate(sys.updatedAt)], () => theirs), box(theirs, localized('Current text'))),
        h('div', {}, head(localized('Your text'), localized('Not saved yet'), () => o.value), box(o.value, localized('Your text')))),
      h('div', { class: 'btns' },
        h('button', { title: localized('Your text will not be saved'), onclick: () => pick(null) }, localized('Keep current text')),
        h('button', { title: localized('Add your text after the current text'), onclick: () => pick(theirs + (o.field === 'note' ? '\n\n' : '\n') + o.value) }, localized('Keep both')),
        confirmAction(h('button', { title: localized('Replace the current text with yours (undo with Ctrl+Z)'), onclick: () => pick(o.value) }, localized('Use your text'))))],
  });
  function pick(value) {
    chosen = true;
    dlg.close();
    // If it changed again meanwhile, ask again (compare with the text shown in the window)
    if (value !== null && !same(value, theirs)) saveField({ ...o, value, original: theirs, attrs: now.meta?.attrs });
  }
}

/** Saving failed: keep the text so that it can be saved again */
function askRetry(o, reason) {
  let done = false;
  const kept = remember(o, false), ta = box(o.value, localized('Text you wrote'), { readonly: false, oninput: () => kept.set(ta.value) });
  const dlg = openDialog({
    cls: 'cf-dialog', title: localized('Could not save the {field}', { field: LABEL[o.field] }), confirmOnClose: true, hasDraft: () => !done, onClose: kept.done,
    note: localized('{reason}\nYour text is still here.', { reason }),
    content: [head(localized('Text you wrote'), '', () => ta.value), ta,
      h('div', { class: 'btns' }, confirmAction(h('button', { onclick: () => { done = true; dlg.close(); saveField({ ...o, value: ta.value }); } }, localized('Save again'))))],
  });
}

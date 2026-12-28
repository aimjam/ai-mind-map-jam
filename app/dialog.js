// Windows in the center of the screen: map management, display rules, choosing files, sending comments, list of
// shortcuts, and others.
// They look and work like all windows of app/window.js (moved by the bar, closed with "✕ Esc", no cover over the
// background).
// See docs/UI_RULES.md for the rules.
import { h } from '/app/core.js';
import { confirmAction, openWindow } from '/app/window.js';
import { showAs, textFor } from '/shared/t.js';

const { t } = textFor(import.meta.url);

/**
 * Open a window (openWindow in app/window.js with kind: 'dialog').
 * @param {{id?:string, cls?:string, title?:string, head?:any, note?:string, content?:any, modal?:boolean,
 * closeOnAway?:boolean, awayTrigger?:string, hasDraft?:()=>boolean, isBusy?:()=>boolean, confirmOnClose?:boolean,
 * onClose?:(reason:string)=>void, onKey?:(e:KeyboardEvent)=>boolean}} opt
 * id: if a window with the same id is open, return null instead of opening another.
 * cls: class added to the window, for example for its width.
 * head: elements in the heading before "✕".
 * note: description below the heading.
 * modal: true covers the background. Only for confirmations that must be answered.
 * closeOnAway: close on an outside click (true by default). hasDraft and isBusy protect input and running work.
 * onClose: called once after closing in any way, for cleanup or returning a result.
 * onKey: keys while the window is in front. Return true if handled, which also skips the default for Esc.
 * @returns {{w:HTMLElement, body:HTMLElement, close:()=>void, requestClose:()=>void, raise:()=>void}|null}
 */
export function openDialog(options = {}) {
  return openWindow({ ...options, kind: 'dialog' });
}

/**
 * Ask yes, no, or cancel, covering the background. Yes gives true, no gives false, and cancel, Esc, or ✕ gives null.
 * With no: null, the no button is left out.
 * Used, for example, to ask whether renaming a map also moves its data folder, or renaming a file also updates tag
 * values.
 */
export function askYesNo(title, message, { yes = t('Yes'), no = t('No') } = {}) {
  return new Promise((resolve) => {
    let answer = null;
    const pick = (v) => { answer = v; dlg.close(); };
    const dlg = openDialog({
      cls: 'fb-dialog', area: 'confirm', title, modal: true, onClose: () => resolve(answer),
      content: h('div', {},
        h('p', { style: { whiteSpace: 'pre-wrap' } }, showAs(message, 'confirm')),
        h('div', { class: 'btns' }, no ? h('button', { onclick: () => pick(false) }, no) : null,
          h('button', { onclick: () => pick(null) }, t('Cancel')), confirmAction(h('button', { onclick: () => pick(true) }, yes)))),
    });
  });
}

/** Ask whether to run an operation or cancel. */
export function askConfirm(title, message, yes) {
  return askYesNo(title, message, { yes, no: null });
}

/**
 * Open a window with just a heading, description, and contents, and return a function that closes it. A shortcut for
 * openDialog, used for backups and the new map screen.
 */
export function openModal(title, note, ...content) {
  return openDialog({ cls: 'fb-dialog', title, note, content }).close;
}

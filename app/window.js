// Common window. Every pop-up window is made with it (rules in docs/UI_RULES.md, checked by tools/check-ui.mjs).
// All windows look and work the same:
// - Bar at the top and a heading (title, buttons of the window, plugin buttons from barItemsFor('window'), and "✕
// Esc" to close).
// - Drag the bar or heading to move. Double-click the bar to restore the position.
// - Esc closes the front window, except during Japanese conversion or in an input in place (.inline-edit).
// - A clicked window comes to the front. Keys inside a window do not reach the shortcuts of the map.
// - The background is not covered, so the toolbar, map, and panels stay usable. Only confirmations that must be
// answered (modal: true) cover it.
// kind differs only in placement: 'dialog' opens in the center, and 'popover' near its caller, which positions it.
import { h, barItemsFor, keyHints } from '/app/core.js';
import { resizeGrip } from '/app/resizegrip.js';
import { showAs, textFor } from '/shared/t.js';

const { t } = textFor(import.meta.url);

const stack = []; // Open windows, the front one last
const draftFields = new WeakMap();
let zTop = 250;
/** Whether a window is open, optionally of one kind. */
export const windowOpen = (kind) => stack.some((x) => !kind || x.kind === kind);

/** Protect an input from outside clicks. hasDraft is checked against its current value. */
export function trackWindowDraft(field, hasDraft) {
  draftFields.set(field, hasDraft);
  return field;
}

export function awayConfirmationPending(field) {
  return stack.some((entry) => entry.confirmingAway && entry.w.contains(field));
}

/**
 * Input that saves when it loses focus. After returning from the question about discarding, it still saves the next
 * time it loses focus.
 */
export function autoSaveWindowField(field, save) {
  let committed = field.value;
  const hasDraft = () => field.value !== committed;
  const commit = () => {
    if (!hasDraft() || awayConfirmationPending(field)) return;
    committed = field.value;
    save(committed);
  };
  field.addEventListener('change', commit);
  field.addEventListener('blur', commit);
  return trackWindowDraft(field, hasDraft);
}

/** Main button of a window with its key hint beside it. Only one per window. */
export function confirmAction(button) {
  button.classList.add('primary');
  button.setAttribute('aria-keyshortcuts', 'Control+Enter');
  return h('div', { class: 'win-confirm' }, keyHints([['Ctrl+Enter', t('to confirm')]]), button);
}

/**
 * Open a window.
 * @param {{id?:string, kind?:'dialog'|'popover', cls?:string, area?:string, title?:any, head?:any, note?:string, content?:any,
 * modal?:boolean, closeOnAway?:boolean, awayIgnore?:string, awayTrigger?:string,
 * hasDraft?:()=>boolean, isBusy?:()=>boolean, confirmOnClose?:boolean, onClose?:(reason:string)=>void,
 * onKey?:(e:KeyboardEvent)=>boolean, onReset?:()=>void}} opt
 * id: if a window with the same id is open, return null instead of opening another.
 * cls: class added to the window, for example for its width.
 * area: name of the window in translation tables (data-area). By default, the id or the first class.
 * head: elements between the title and "✕".
 * note: description below the heading.
 * content: contents, placed directly in the window.
 * modal: true covers the background. Only for confirmations that must be answered.
 * closeOnAway: close on an outside click (true by default). awayIgnore lists exceptions, and awayTrigger elements
 * whose click only closes.
 * hasDraft, isBusy: ask before discarding input, and hold outside clicks while busy.
 * confirmOnClose: also protect input and running work on Esc and the close button.
 * onClose: receives 'explicit' (ordinary closing), 'away' (outside click), or 'discard' (confirmed).
 * onKey: keys while this window is in front. Return true if handled, which also skips the default for Esc.
 * onReset: double-click on the bar. Centers the window by default.
 * resizable: the user can change the size with a handle in the lower-right corner, and the size is remembered for the
 * next time (by area). By default, windows in the center whose contents scroll in an nm-body (app/style.css).
 * @returns {{w:HTMLElement, body:HTMLElement, close:()=>void, requestClose:()=>void, raise:()=>void}|null}
 */
export function openWindow({ id, kind = 'dialog', cls = '', area = id || cls.split(' ')[0] || kind, title = '', head = null, note = '', content = null, modal = false,
  closeOnAway = true, awayIgnore = '', awayTrigger = '', hasDraft, isBusy, confirmOnClose = false, onClose, onKey, onReset, resizable } = {}) {
  if (id && document.getElementById(id)) return null;
  let closed = false;
  const previousFocus = document.activeElement;
  const me = { kind, onKey, modal, closeOnAway, awayIgnore, awayTrigger, hasDraft, isBusy, w: null };
  const drag = (e) => startDrag(e, w);
  const reset = () => { delete w.dataset.moved; w.classList.remove('moved'); w.style.left = w.style.top = w.style.bottom = ''; if (onReset) onReset(); else if (kind === 'dialog') centerDialog(w); };
  const w = h('div', { class: `win win-${kind} ${kind === 'dialog' ? 'modal-body' : 'popover'}${cls ? ' ' + cls : ''}`, id, 'data-area': area, tabindex: -1,
    onkeydown: (e) => {
      e.stopPropagation(); // Keys inside the window do not reach the shortcuts of the map
      if (stack.at(-1) !== me || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      const button = w.querySelector('.win-confirm > button');
      if (!button) return;
      e.preventDefault();
      if (!e.repeat && !button.matches(':disabled') && button.getClientRects().length) button.click();
    },
    onclick: () => {
      // Keep keys going to this window after a click on something that cannot take focus, such as a list row
      if (stack.at(-1) === me && document.activeElement === document.body) w.focus({ preventScroll: true });
    },
    onpointerdown: () => raise() },
  h('div', { class: 'pop-grip', title: t('Drag to move the window. Double-click to reset its position.'), onpointerdown: drag, ondblclick: reset }),
  h('div', { class: 'pop-head', title: t('Drag to move the window'), onpointerdown: drag, ondblclick: reset },
    h('b', { class: 'win-title' }, showAs(title, 'title')),
    h('span', { class: 'pop-head-r' }, head, barItemsFor('window'), h('button', { class: 'pop-close', title: t('Close (Esc)'), onclick: () => requestClose() }, t('✕ Close (Esc)')))),
  note ? h('p', { class: 'muted win-note' }, showAs(note, 'message')) : null,
  content);
  me.w = w;
  const cover = modal ? h('div', { class: 'win-cover', onpointerdown: (e) => { e.preventDefault(); w.focus(); } }) : null;
  function raise() {
    // Never above a confirmation that is open, which would be hidden while it still covers the background
    if (!modal && stack.slice(stack.indexOf(me) + 1).some((x) => x.modal) && stack.includes(me)) return;
    if (!stack.length || stack.every((x) => x === me)) zTop = 250; // With no other window open, reset the stacking order, so that it never exceeds 5000 (menus and tips)
    zTop = Math.min(zTop + 2, 4000);
    if (cover) cover.style.zIndex = zTop - 1;
    w.style.zIndex = zTop;
    const i = stack.indexOf(me);
    if (i >= 0 && i !== stack.length - 1) { stack.splice(i, 1); stack.push(me); }
  }
  function close(reason = 'explicit') {
    if (closed) return;
    closed = true;
    me.awayPrompt?.close();
    const hadFocus = w.contains(document.activeElement);
    const i = stack.indexOf(me); if (i >= 0) stack.splice(i, 1);
    sizes.disconnect(); cover?.remove(); w.remove();
    onClose?.(reason);
    // If the focus is lost, return it to the window below or to where this was opened (or to the current view if that
    // is gone). Never take it from a new input field or from what was clicked outside
    if (!hadFocus || document.activeElement !== document.body) return;
    const next = stack.at(-1)?.w, from = previousFocus !== document.body && previousFocus?.isConnected && previousFocus.getClientRects().length ? previousFocus : null;
    (next ? (next.contains(from) ? from : next) : from || document.getElementById('stage'))?.focus({ preventScroll: true });
  }
  const closeExplicitly = () => close();
  function requestClose() {
    const state = confirmOnClose ? awayState(me) : 'close';
    if (state === 'close') close();
    else if (state === 'confirm' && !me.awayPrompt) confirmAway(me);
  }
  me.close = requestClose;
  me.dismiss = close;
  if (cover) document.body.append(cover);
  document.body.append(w);
  if (resizable ?? (kind === 'dialog' && !modal && !!w.querySelector(':scope > .nm-body'))) makeResizable(w, area, raise, reset);
  // Contents can arrive later, such as the list of maps. Until the user does something in the window, it stays centered.
  // After that it only moves if it would leave the screen
  let used = false;
  const sizes = new ResizeObserver(() => { if (!w.dataset.moved) (used ? keepInView : centerDialog)(w); });
  if (kind === 'dialog') {
    for (const type of ['pointerdown', 'keydown']) w.addEventListener(type, () => { used = true; }, { capture: true, once: true });
    centerDialog(w);
    sizes.observe(w);
  }
  stack.push(me);
  raise();
  if (kind === 'dialog' || modal) w.focus();
  return { w, body: w, close: closeExplicitly, requestClose, raise };
}

function awayState(entry) {
  if (entry.isBusy?.()) return 'wait';
  if (entry.hasDraft?.() || [...entry.w.querySelectorAll('input, textarea, select')].some((el) => draftFields.get(el)?.())) return 'confirm';
  return 'close';
}

function confirmAway(entry) {
  let discard = false;
  entry.confirmingAway = true; // Hold automatic saving of inputs while focus moves to the confirmation
  const dlg = openWindow({ title: t('Discard your draft?'), modal: true,
    note: t('Choose Keep editing to keep your draft.'),
    content: h('div', { class: 'btns' },
      h('button', { onclick: () => dlg.close() }, t('Keep editing')),
      confirmAction(h('button', { onclick: () => { discard = true; dlg.close(); } }, t('Discard and close')))),
    onClose: () => {
      entry.awayPrompt = null;
      if (discard) entry.dismiss('discard');
      entry.confirmingAway = false;
    },
  });
  entry.awayPrompt = dlg;
}

// Remember the front window and its input when pressed, and close only if it becomes a click, not a drag.
const outside = (entry, target) => !entry.w.contains(target) &&
  !target.closest?.('.suggest, .iv, #ctxmenu, .ctx-sub') && !(entry.awayIgnore && target.closest?.(entry.awayIgnore));
const consumePointer = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
let awayPress = null;
document.addEventListener('pointerdown', (e) => {
  awayPress = null;
  const entry = stack.at(-1);
  if (e.button !== 0 || !e.isPrimary || !entry?.closeOnAway || !outside(entry, e.target)) return;
  const state = awayState(entry);
  const consume = entry.modal || state !== 'close' || !!(entry.awayTrigger && e.target.closest?.(entry.awayTrigger));
  awayPress = { entry, state, consume, x: e.clientX, y: e.clientY, id: e.pointerId, moved: false };
  if (consume) consumePointer(e); // Keep focus in an input with unsaved text until the confirmation appears
}, true);
document.addEventListener('pointermove', (e) => {
  const p = awayPress;
  if (p?.id === e.pointerId && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 5) p.moved = true;
}, true);
document.addEventListener('pointercancel', (e) => { if (awayPress?.id === e.pointerId) awayPress = null; }, true);
document.addEventListener('click', (e) => {
  if (!e.detail) return; // Buttons pressed with the keyboard are handled separately
  const p = awayPress;
  awayPress = null;
  if (!p || (e instanceof PointerEvent && e.pointerId !== p.id)) return;
  if (p.consume) consumePointer(e);
  if (p.moved || !stack.includes(p.entry) || !outside(p.entry, e.target)) return;
  const top = stack.at(-1);
  if (p.entry !== top && !top?.w.contains(e.target)) return;
  const state = p.state === 'close' ? awayState(p.entry) : p.state;
  if (state === 'close') p.entry.dismiss('away');
  else {
    consumePointer(e);
    if (state === 'confirm') confirmAway(p.entry);
  }
}, true);

// Send Esc and other keys to the front window. Listening on the document lets Esc work even if a redraw removed the
// focused button.
document.addEventListener('keydown', (e) => {
  const top = stack[stack.length - 1];
  if (!top) return;
  // A window that stays open beside the AI must not take the keys typed in its terminal, such as Esc, which stops the AI
  if (!top.closeOnAway && !top.modal && e.target.closest?.('.term')) return;
  if (top.onKey?.(e)) return;
  if (e.key === 'Escape' && !e.isComposing && !e.target.classList?.contains('inline-edit')) { e.preventDefault(); e.stopImmediatePropagation(); top.close(); } // Do not pass it to other Esc handlers, such as comment mode
}, true);

// ---------- Moving: drag the bar or heading ----------
// The position lasts while the window is open. Part of it may leave the screen, but the place to grab stays visible.
export function clampWindow(w, left, top) {
  const ww = w.offsetWidth;
  return { left: Math.max(8 - ww + 80, Math.min(innerWidth - 80, left)), top: Math.max(0, Math.min(innerHeight - 32, top)) };
}
function startDrag(e, w) {
  if (e.button !== 0 || e.target.closest('button, input, select, a, textarea')) return;
  e.preventDefault();
  const r = w.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top, el = e.currentTarget;
  // A centered window is placed with transform, so fix its current position before moving it
  w.style.left = r.left + 'px'; w.style.top = r.top + 'px'; w.style.bottom = 'auto'; w.classList.add('moved');
  try { el.setPointerCapture(e.pointerId); } catch { /* Works even without pointer capture */ }
  w.classList.add('dragging');
  const move = (ev) => {
    const p = clampWindow(w, ev.clientX - dx, ev.clientY - dy);
    w.style.left = p.left + 'px'; w.style.top = p.top + 'px';
    w.dataset.moved = '1';
  };
  const up = () => { w.classList.remove('dragging'); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
  el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
}

// ---------- Resizing: drag the handle in the lower-right corner ----------
const sizeKey = (area) => 'winSize:' + area;
function savedSize(area) {
  try { const s = JSON.parse(localStorage.getItem(sizeKey(area))); return s?.w > 0 && s.h > 0 ? s : null; } catch { return null; }
}
/** The size stays within the screen (.win.resizable in app/style.css), also if it was remembered on a larger one. */
function makeResizable(w, area, raise, reset) {
  const saved = savedSize(area), setMax = (x, y) => { w.style.setProperty('--win-max-w', x); w.style.setProperty('--win-max-h', y); };
  w.classList.add('resizable');
  if (saved) { w.style.width = saved.w + 'px'; w.style.height = saved.h + 'px'; }
  resizeGrip(w, { inside: true, minW: 360, minH: 280, title: t('Drag to resize the window (double-click to restore the size)'),
    onStart: () => {
      raise();
      // Keep the upper-left corner where it is, and the lower-right corner on the screen
      const r = w.getBoundingClientRect(), x = Math.max(8, Math.min(r.left, innerWidth - r.width - 8)), y = Math.max(8, Math.min(r.top, innerHeight - r.height - 8));
      w.classList.add('moved'); w.dataset.moved = '1';
      w.style.left = x + 'px'; w.style.top = y + 'px'; w.style.bottom = 'auto';
      setMax(`calc(100vw - ${x + 8}px)`, `calc(100vh - ${y + 8}px)`);
    },
    onEnd: (width, height) => {
      if (width && height) { // Not after a click without dragging
        const size = { w: w.offsetWidth, h: w.offsetHeight };
        w.style.width = size.w + 'px'; w.style.height = size.h + 'px';
        try { localStorage.setItem(sizeKey(area), JSON.stringify(size)); } catch { /* Works even if it cannot be remembered */ }
      }
      setMax('', '');
    },
    onReset: () => {
      w.style.width = w.style.height = '';
      try { localStorage.removeItem(sizeKey(area)); } catch { /* Nothing was remembered */ }
      reset();
    } });
}

/**
 * Center a dialog on integer pixel coordinates so text avoids subpixel blur from translate(-50%, -50%).
 * Leaves dataset.moved unset, which marks a window that the user has moved.
 */
export function centerDialog(w) {
  if (!w?.isConnected || w.dataset.moved) return;
  const ww = w.offsetWidth || 0, wh = w.offsetHeight || 0;
  w.classList.add('moved');
  w.style.bottom = 'auto';
  w.style.left = Math.max(8, Math.round((innerWidth - ww) / 2)) + 'px';
  const top = w.classList.contains('cmdp') ? Math.round(innerHeight * 0.12) : Math.round((innerHeight - wh) / 2);
  w.style.top = Math.max(8, top) + 'px';
}
addEventListener('resize', () => {
  for (const entry of stack) if (entry.kind === 'dialog' && !entry.w.dataset.moved) centerDialog(entry.w);
});

/** If the contents grow below the screen, move the window up as far as it fits. Centered windows need no adjustment. */
export function keepInView(w) {
  if (!w?.isConnected || w.classList.contains('win-dialog') && !w.classList.contains('moved')) return;
  const r = w.getBoundingClientRect();
  if (r.bottom > innerHeight - 8) { w.style.top = Math.max(8, innerHeight - 8 - r.height) + 'px'; w.style.bottom = 'auto'; }
}
/**
 * Place the window just below its anchor, or above if there is no room (for 'popover'). A window moved by hand stays
 * where it is.
 */
export function placeNear(w, anchor) {
  if (w.dataset.moved) { const p = clampWindow(w, parseFloat(w.style.left) || 0, parseFloat(w.style.top) || 0); w.style.left = p.left + 'px'; w.style.top = p.top + 'px'; return; }
  const el = anchor && anchor.isConnected ? anchor : document.getElementById('stage');
  const r = el.getBoundingClientRect(), ww = w.offsetWidth, ph = w.offsetHeight || 400;
  w.style.left = Math.max(8, Math.min(innerWidth - ww - 8, r.left)) + 'px';
  const below = r.bottom + 6, above = r.top - ph - 6;
  w.style.top = (below + ph > innerHeight - 8 && above >= 8 ? above : Math.max(8, Math.min(below, innerHeight - ph - 8))) + 'px';
}

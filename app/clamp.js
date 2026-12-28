// Shortened long text and full text for the outline and table. views/mapview.js does the same for the map.
// Text beyond the line limit (ui.display.clampLines) ends with "…", with a "…" button to its right.
// Full text opens in a window over the text without changing the list.
// Text beyond the maximum size (expandWidth, expandHeight) scrolls, and dragging the lower-right corner enlarges the
// window.
// It closes on a click elsewhere, on selecting another node, on scrolling the list, and with Esc.
import { S, on, h, displaySettings } from '/app/core.js';
import { resizeGrip } from '/app/resizegrip.js';
import { textFor } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);

/** Class for text elements, or empty if text is not shortened. */
export const clampClass = () => (displaySettings().clampLines > 0 ? ' clamp' : '');

/** Set the line limit and width as CSS variables on the view. */
export function setClampVars(el) {
  const ds = displaySettings();
  el.style.setProperty('--clamp', String(ds.clampLines));
  el.style.setProperty('--node-w', ds.nodeWidth + 'px');
}

const fullTextTitle = () => localized('Show full text. Click elsewhere to close.');
// ---------- Tip that shows more text when hovering over "…" (map, outline, and table) ----------
// After a short wait, show more of the node text, up to half the screen height. The wheel over "…" scrolls the tip.
// Leaving, pressing, or using the wheel elsewhere closes it. The tip is only for viewing.
let peek = null, peekBtn = null, peekTimer = 0;
export function hideTextPeek() { clearTimeout(peekTimer); peek?.remove(); peek = null; peekBtn = null; }
/** Blur the edges where text continues (more = below, back = above). */
const markPeek = (body) => { peek?.classList.toggle('more', body.scrollTop + body.clientHeight < body.scrollHeight - 2); peek?.classList.toggle('back', body.scrollTop > 2); };
export function attachTextPeek(btn, id) {
  btn.removeAttribute('title'); btn.setAttribute('aria-label', localized('Show full text')); // No browser tooltip, because it would overlap the tip
  btn.addEventListener('mouseenter', () => {
    clearTimeout(peekTimer);
    peekTimer = setTimeout(() => {
      const n = S.index.get(id)?.node;
      if (!n || !btn.isConnected || popId === id || btn.closest('.node.expanded')) return;
      hideTextPeek();
      const body = h('div', { class: 'tp-body' }, n.text.length > 6000 ? n.text.slice(0, 6000) + '…' : n.text);
      const foot = h('div', { class: 'tp-foot' }, localized('Click to show, pin, or edit full text'));
      peek = h('div', { class: 'text-peek', role: 'tooltip' }, body, foot);
      peekBtn = btn;
      document.body.append(peek);
      if (body.scrollHeight > body.clientHeight + 2) foot.textContent = localized('Use the wheel to scroll. Click to show, pin, or edit full text.');
      markPeek(body);
      const r = btn.getBoundingClientRect(), pw = peek.offsetWidth, ph = peek.offsetHeight;
      peek.style.left = Math.max(8, Math.min(innerWidth - pw - 8, r.left)) + 'px';
      peek.style.top = (r.bottom + 6 + ph <= innerHeight - 8 ? r.bottom + 6 : Math.max(8, r.top - ph - 6)) + 'px';
    }, 350);
  });
  // Wheel over "…": scroll the tip instead of zooming the map or scrolling the list
  btn.addEventListener('wheel', (e) => {
    if (!peek || peekBtn !== btn) return;
    const body = peek.firstChild;
    if (body.scrollHeight <= body.clientHeight + 1) return;
    e.preventDefault(); e.stopPropagation();
    body.scrollTop += e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? body.clientHeight : 1);
    markPeek(body);
  }, { passive: false });
  btn.addEventListener('mouseleave', hideTextPeek);
  btn.addEventListener('pointerdown', hideTextPeek);
}
// Close the tip when the wheel is used elsewhere. Over its "…", the handler above scrolls it.
addEventListener('wheel', (e) => { if (peek && !(peekBtn && e.target instanceof Node && peekBtn.contains(e.target))) hideTextPeek(); }, { passive: true, capture: true });

/**
 * Call after rendering. Adds the "…" button only to text that was actually shortened.
 * @param {HTMLElement} container the view
 * @param {(textEl:HTMLElement)=>string} idOf returns the node ID of a text element
 * @param {(id:string)=>void} selectNode selects the node when its button is pressed
 */
export function markClamped(container, idOf, selectNode) {
  if (displaySettings().clampLines <= 0) return;
  // Read all sizes before writing, to reduce layout work
  const cut = [...container.querySelectorAll('.text.clamp')].filter((t) => t.scrollHeight > t.clientHeight + 2);
  for (const t of cut) {
    const id = idOf(t);
    t.after(h('button', { class: 'nexp', title: fullTextTitle(), onpointerdown: (e) => e.stopPropagation(), ondblclick: (e) => e.stopPropagation(),
      // Selecting redraws the list and removes the element, so read its position first
      onclick: (e) => { e.stopPropagation(); if (popId === id) { closeFullText(); return; } const r = t.getBoundingClientRect(); selectNode(id); openFullText(r, id); } }, '…'));
    attachTextPeek(t.nextElementSibling, id); // Hover to see more of the text
  }
}

let pop = null, popId = null;
/** Open the full text over the position of the text (an element or a screen rectangle). */
export function openFullText(at, id) {
  closeFullText();
  const n = S.index.get(id)?.node;
  if (!n) return;
  const ds = displaySettings(), r = at.getBoundingClientRect ? at.getBoundingClientRect() : at;
  const body = h('div', { class: 'ft-body' }, n.text);
  pop = h('div', { class: 'fulltext', onkeydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeFullText(); } } },
    body, h('button', { class: 'nexp ft-close', title: localized('Close full text'), onclick: closeFullText }, '⤡'));
  popId = id;
  pop.dataset.view = S.ui.view; pop.dataset.map = S.ui.map;
  document.body.append(pop);
  // Find the size that fits all text within the limit, then remove the limit so that the corner can be dragged freely
  Object.assign(body.style, { width: 'max-content', minWidth: Math.min(ds.expandWidth, Math.max(160, r.width)) + 'px', maxWidth: ds.expandWidth + 'px', maxHeight: ds.expandHeight + 'px' });
  const w = body.offsetWidth, hh = body.offsetHeight;
  Object.assign(body.style, { width: w + 'px', height: hh + 'px', minWidth: '120px', maxWidth: 'none', maxHeight: 'none' });
  pop._rsOff = resizeGrip(body, { title: localized('Drag to resize the full-text box') }); // Lower-right handle, the same as on frames in the map (app/resizegrip.js)
  // Place it over the text, moved inside if it would leave the screen
  const pw = pop.offsetWidth, ph = pop.offsetHeight;
  pop.style.left = Math.max(8, Math.min(innerWidth - pw - 8, r.left - 7)) + 'px';
  pop.style.top = Math.max(8, Math.min(innerHeight - ph - 8, r.top - 5)) + 'px';
  setTimeout(() => { document.addEventListener('pointerdown', onAway, true); addEventListener('scroll', onScroll, true); }, 0);
}
export function closeFullText() {
  if (!pop) return;
  pop._rsOff?.(); pop.remove(); pop = null; popId = null;
  document.removeEventListener('pointerdown', onAway, true);
  removeEventListener('scroll', onScroll, true);
}
const onAway = (e) => { if (pop && !pop.contains(e.target) && !e.target.closest?.('.nexp')) closeFullText(); };
// Close when the list scrolls, since the position no longer matches, but not when scrolling inside the window
const onScroll = (e) => { if (pop && !pop.contains(e.target)) closeFullText(); };

// Close when the node is no longer selected, or the view or map changes.
// The whole screen state can arrive at once, so compare values instead of checking which items are present
on('ui', () => {
  if (!pop) return;
  if (S.ui.view !== pop.dataset.view || S.ui.map !== pop.dataset.map || !(S.ui.selection || []).includes(popId)) closeFullText();
});

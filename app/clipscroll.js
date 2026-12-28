// Shared part for scrolling contents inside the map (see W7 in docs/UI_RULES.md).
// The map is zoomed as a whole (transform: scale). A native scroll container (overflow: auto / scroll) inside it
// makes Chrome
// draw it as a separate image and then scale it, which blurs the text. Inside the map, therefore:
// - Scrollable areas use overflow: hidden (CSS class .cs-clip)
// - This part handles the wheel (Shift+wheel sideways), only when the contents do not fit, and without zooming the
// map
// - Thin marks show the position (right edge for vertical, bottom edge for horizontal). With verticalOutside: true,
// the vertical bar is outside the frame and can be dragged or clicked.
// The bar is placed in the outer element, so that it does not mix with editing or copying the text.
// Usage: clipScroll(element). It can be called any number of times (later calls only redraw the marks). Call it again
// with the new element after a rebuild
import { h } from '/app/core.js';
import { wheelScroll } from '/app/mapwheel.js';

const SIZE = 4, PAD = 4;
function onWheel(e, v = e.currentTarget) {
  const canY = v.scrollHeight > v.clientHeight + 1, canX = v.scrollWidth > v.clientWidth + 1;
  if (!canY && !canX) return; // Everything fits: scroll the map
  e.preventDefault(); e.stopPropagation();
  const { dx, dy } = wheelScroll(e, v, e.shiftKey || !canY); // Shift+wheel, or no vertical overflow: scroll sideways
  v.scrollTop += dy; v.scrollLeft += dx;
}
/** Drag or click the vertical bar. Scrolls by the share the handle moved, whatever the zoom. */
function dragVertical(e, el) {
  e.stopPropagation();
  if (!e.isPrimary || e.button !== 0) return;
  e.preventDefault();
  const bar = e.currentTarget, thumb = bar.firstElementChild;
  const track = bar.getBoundingClientRect(), handle = thumb.getBoundingClientRect();
  const travel = track.height - handle.height;
  if (travel <= 0) return;
  const onThumb = e.target === thumb;
  const grab = onThumb ? e.clientY - handle.top : handle.height / 2;
  const move = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    const fraction = (ev.clientY - track.top - grab) / travel;
    el.scrollTop = fraction * (el.scrollHeight - el.clientHeight);
  };
  bar.setPointerCapture(e.pointerId);
  bar.addEventListener('pointermove', move);
  bar.addEventListener('lostpointercapture', () => bar.removeEventListener('pointermove', move), { once: true });
  if (!onThumb) move(e);
}
/** Redraw the position marks, only for directions that overflow */
function update(el) {
  const st = el._cs, p = el.offsetParent;
  if (!st || !p || !el.isConnected) return;
  const ch = el.clientHeight, sh = el.scrollHeight, cw = el.clientWidth, sw = el.scrollWidth;
  const bx = el.offsetLeft + el.clientLeft, by = el.offsetTop + el.clientTop; // Upper-left corner of the content area, within the positioning element
  for (const axis of ['v', 'h']) {
    const need = axis === 'v' ? sh > ch + 1 : sw > cw + 1;
    if (!need) { st[axis]?.remove(); st[axis] = null; continue; }
    if (!st[axis] || st[axis].parentNode !== p) {
      st[axis]?.remove();
      const interactive = axis === 'v' && st.verticalOutside;
      const bar = h('div', { class: 'cs-bar ' + axis + (interactive ? ' interactive' : '') }, h('i'));
      if (interactive) {
        bar.addEventListener('pointerdown', (e) => dragVertical(e, el));
        bar.addEventListener('wheel', (e) => onWheel(e, el), { passive: false });
        bar.addEventListener('dblclick', (e) => e.stopPropagation());
        bar.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); });
      }
      st[axis] = bar;
      p.append(bar);
    }
    const bar = st[axis], thumb = bar.firstChild;
    if (axis === 'v') {
      const L = Math.max(8, ch - PAD * 2), len = Math.max(16, L * ch / sh);
      // Normally at the outer frame, because a text area can be narrower than its node. When placed outside, right
      // next to the right border of the area.
      const left = st.verticalOutside ? el.offsetLeft + el.offsetWidth : Math.max(bx + cw, p.clientWidth - 1) - SIZE - 3;
      Object.assign(bar.style, { left: left + 'px', top: by + PAD + 'px', width: SIZE + 'px', height: L + 'px' });
      Object.assign(thumb.style, { height: len + 'px', top: (el.scrollTop / (sh - ch)) * (L - len) + 'px' });
    } else {
      const L = Math.max(8, cw - PAD * 2), len = Math.max(16, L * cw / sw);
      Object.assign(bar.style, { left: bx + PAD + 'px', top: by + ch - SIZE - 2 + 'px', width: L + 'px', height: SIZE + 'px' });
      Object.assign(thumb.style, { width: len + 'px', left: (el.scrollLeft / (sw - cw)) * (L - len) + 'px' });
    }
  }
}
/**
 * Attach the scroll marks again after contents moved elsewhere, since the marks are in the outer element and would
 * stay in the old place.
 * On each rendering, frames in the map move earlier results into the new frame (app/views/mapview.js). Call this
 * afterwards
 */
export function refreshClipScrolls(root) {
  if (!root) return;
  requestAnimationFrame(() => {
    const list = root.classList?.contains('cs-clip') ? [root] : [];
    list.push(...(root.querySelectorAll?.('.cs-clip') || []));
    for (const el of list) if (el._cs) update(el);
  });
}
/** Remove the scroll marks, before rebuilding the element or when it no longer scrolls */
export function unclipScroll(el) {
  const st = el?._cs;
  if (!st) return;
  st.v?.remove(); st.h?.remove(); st.ro.disconnect();
  el.removeEventListener('wheel', onWheel); el.removeEventListener('scroll', st.onScroll);
  el.classList.remove('cs-clip');
  delete el._cs;
}
export function clipScroll(el, { verticalOutside = false } = {}) {
  if (!el) return;
  if (el._cs) { update(el); return; }
  const onScroll = () => update(el);
  const ro = new ResizeObserver(() => update(el)); // After rendering and on size changes (dragging the corner, enlarging full text)
  el._cs = { v: null, h: null, ro, onScroll, verticalOutside };
  el.classList.add('cs-clip');
  el.addEventListener('wheel', onWheel, { passive: false });
  el.addEventListener('scroll', onScroll);
  ro.observe(el);
  requestAnimationFrame(() => update(el));
}

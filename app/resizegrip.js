// Shared resize handle for the lower-right corner. It looks like the one on frames (.nembed-grip; .rs-grip in
// app/style.css).
// The handle of the browser (CSS resize) cannot be styled and is hard to see, so text areas that can be resized use
// this one.
// For text areas it is placed outside the area, so that it does not mix with editing or copying the text. For windows,
// inside: true places it inside the frame.
// Usage: const off = resizeGrip(area, { zoom: () => scale, onEnd: (w, h) => {…}, onReset: () => {…} }) … off()
// removes it
import { h } from '/app/core.js';
import { textFor } from '/shared/t.js';

const { t } = textFor(import.meta.url);

export function resizeGrip(target, { zoom = () => 1, minW = 120, minH = 32, inside = false, onStart = null, onEnd = null, onReset = null, title = t('Drag to resize') } = {}) {
  // For windows, place it inside the frame and keep the limit set by the screen size
  const parent = inside ? target : target.offsetParent || target.parentElement;
  if (!parent) return () => {};
  const g = h('span', { class: 'rs-grip', title, style: inside ? { right: '2px', bottom: '2px' } : null });
  let shown = false; // It may not be on the screen yet when created (map nodes are built before they are placed)
  const place = () => {
    if (!target.isConnected) { if (shown) off(); return; } // Clean up when it leaves the screen, for example after a rebuild
    shown = true;
    g.style.left = target.offsetLeft + target.offsetWidth - 20 + 'px';
    g.style.top = target.offsetTop + target.offsetHeight - 20 + 'px';
  };
  g.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.stopPropagation(); ev.preventDefault();
    onStart?.();
    // Something that is already smaller than the limits must not jump to them
    const z = zoom() || 1, x0 = ev.clientX, y0 = ev.clientY, w0 = target.offsetWidth, h0 = target.offsetHeight;
    try { g.setPointerCapture(ev.pointerId); } catch { /* Works even without the capture */ }
    g.classList.add('on');
    const move = (m) => {
      target.style.width = Math.max(Math.min(minW, w0), Math.round(w0 + (m.clientX - x0) / z)) + 'px';
      target.style.height = Math.max(Math.min(minH, h0), Math.round(h0 + (m.clientY - y0) / z)) + 'px';
      if (!inside) {
        target.style.maxWidth = target.style.maxHeight = 'none';
        place();
      }
    };
    const up = () => {
      g.removeEventListener('pointermove', move); g.removeEventListener('pointerup', up); g.removeEventListener('pointercancel', up);
      g.classList.remove('on');
      onEnd?.(target.style.width, target.style.height);
    };
    g.addEventListener('pointermove', move); g.addEventListener('pointerup', up); g.addEventListener('pointercancel', up);
  });
  g.addEventListener('click', (ev) => ev.stopPropagation());
  g.addEventListener('dblclick', (ev) => { ev.stopPropagation(); onReset?.(); }); // A double-click restores the original size (if there is an onReset)
  const ro = inside ? null : new ResizeObserver(place);
  function off() { ro?.disconnect(); g.remove(); }
  parent.append(g);
  if (ro) {
    ro.observe(target);
    requestAnimationFrame(place);
  }
  return off;
}

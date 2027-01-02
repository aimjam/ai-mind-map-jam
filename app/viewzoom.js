// Shared CSS zoom controller for list-based views (outline and table) sharing S.ui.viewport.zoom.
import { S } from '/app/core.js';
import { MAP_MAX_ZOOM, setMapZoom } from '/app/views/mapview.js';
import { wheelZoomNext } from '/app/mapwheel.js';

// A map fitted to the screen can be very small, but a list would be unreadable at that size
const LIST_MIN_ZOOM = 0.7;
export const clampCssZoom = (z) => Math.max(LIST_MIN_ZOOM, Math.min(10, Number.isFinite(z) ? z : 1));
/** The zoom that the current view really uses */
export const shownZoom = (z = S.ui.viewport?.zoom ?? 1) => (['outline', 'table'].includes(S.ui.view) ? clampCssZoom(z) : z);

/** Row at a point of the host: { el, y: the point on the screen, part: how far down in the row (0 to 1) } */
function rowAt(host, mx, my) {
  const box = host.getBoundingClientRect(), y = box.top + my;
  for (const hit of document.elementsFromPoint(box.left + mx, y)) { // A window can be in front of the list
    const el = host.contains(hit) && hit.closest('.orow, .onote-row, tbody tr');
    if (!el) continue;
    const { top, height } = el.getBoundingClientRect();
    return { el, y, part: (y - top) / height };
  }
  return null;
}

/**
 * Create a zoom controller bound to a view's scrollable host element.
 * getTargets(host): returns an iterable of elements whose style.zoom should follow viewport.zoom.
 */
export function createViewZoom(getHost, viewId, getTargets) {
  let appliedZoom = 1;
  let pendingAnchor = null;

  function apply(zoom = S.ui.viewport?.zoom ?? 1) {
    const host = getHost();
    if (!host) return;
    const targets = [...(getTargets(host) || [])];
    const next = clampCssZoom(zoom);
    if (!targets.length) { appliedZoom = next; return; }
    const prev = appliedZoom || 1;
    const anchor = pendingAnchor;
    pendingAnchor = null;
    const moves = S.ui.view === viewId && Math.abs(next - prev) > 1e-6 && host.clientWidth;
    const mx = anchor ? anchor.mx : host.clientWidth / 2;
    const my = anchor ? anchor.my : host.clientHeight / 2;
    const row = moves && rowAt(host, mx, my);
    for (const el of targets) {
      if (el.style.zoom !== String(next)) el.style.zoom = String(next);
    }
    if (moves) {
      const ratio = next / prev;
      host.scrollLeft = Math.max(0, (host.scrollLeft + mx) * ratio - mx);
      if (row) {
        // The browser rounds the height of each row, which adds up in long lists. So measure where the row is now
        const now = row.el.getBoundingClientRect();
        host.scrollTop += now.top + now.height * row.part - row.y;
      } else host.scrollTop = Math.max(0, (host.scrollTop + my) * ratio - my);
    }
    appliedZoom = next;
  }

  function attach(host) {
    host.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const cur = shownZoom();
      const next = wheelZoomNext(e, host, cur, LIST_MIN_ZOOM, MAP_MAX_ZOOM);
      if (next === cur) return;
      const rect = host.getBoundingClientRect();
      pendingAnchor = { mx: e.clientX - rect.left, my: e.clientY - rect.top };
      setMapZoom(next);
    }, { passive: false });
  }

  /** Apply current zoom to newly rendered target elements and record it as applied. */
  function syncRender(...targets) {
    const z = clampCssZoom(S.ui.viewport?.zoom ?? 1);
    for (const el of targets) if (el) el.style.zoom = String(z);
    appliedZoom = z;
  }

  return { attach, apply, syncRender };
}

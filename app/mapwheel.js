const pixels = (delta, mode, pageSize) => delta * (mode === 1 ? 16 : mode === 2 ? pageSize : 1);

export function wheelScroll(e, surface, horizontal = e.shiftKey) {
  const { deltaMode, deltaX, deltaY } = e;
  return {
    dx: pixels(horizontal ? deltaX || deltaY : deltaX, deltaMode, surface.clientWidth),
    dy: horizontal ? 0 : pixels(deltaY, deltaMode, surface.clientHeight),
  };
}

export function zoomViewportAt({ x, y, zoom }, nextZoom, mx, my) {
  const scale = nextZoom / zoom;
  return { x: mx - (mx - x) * scale, y: my - (my - y) * scale, zoom: nextZoom };
}

export function wheelZoomNext(e, surface, zoom, minZoom, maxZoom) {
  const { dx, dy } = wheelScroll(e, surface, false);
  const delta = dy || dx;
  if (!delta) return zoom;
  return Math.max(minZoom, Math.min(maxZoom, zoom * Math.exp(-delta * 0.0015)));
}

// Shares the wheel distance and the zoom around the pointer between the map and the overview.
export function wheelViewport(e, surface, viewport, minZoom, maxZoom, horizontal = e.shiftKey, zooming = e.ctrlKey) {
  const { x, y, zoom } = viewport;
  if (!zooming) {
    const { dx, dy } = wheelScroll(e, surface, horizontal);
    return { x: x - dx, y: y - dy, zoom };
  }

  const nextZoom = wheelZoomNext(e, surface, zoom, minZoom, maxZoom);
  if (nextZoom === zoom) return viewport;
  const rect = surface.getBoundingClientRect();
  return zoomViewportAt(viewport, nextZoom, e.clientX - rect.left, e.clientY - rect.top);
}
